/**
 * Audit Logging Service
 *
 * Records all screening operations for screening audit traceability.
 * Logs include: who was screened, result, confidence, matched entries, timestamp.
 *
 * In production: Write to Supabase/PostgreSQL with structured audit table.
 * Development: In-memory store with disk persistence.
 */

import fs from 'node:fs';
import path from 'node:path';
import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createConfiguredSupabaseClient,
  isTestEnvironment,
  normalizeTimestampToIso,
  toEpochMs,
  withSupabaseTimeout,
} from '../db/supabase.js';

export interface AuditEntry {
  id: string;
  timestamp: string;
  eventType: 'screening' | 'update' | 'error' | 'config_change';
  walletAddress?: string;
  beneficialOwner?: string;
  result: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW' | 'ERROR';
  confidence: number;
  matchedEntries: string[];
  matchedListNames: string[];
  screenableTarget: string;
  details?: string;
  metadata?: Record<string, unknown>;
}

/**
 * In-memory audit log store.
 * Bounded by MAX_AUDIT_LOG_CAP to prevent unbounded memory growth and DoS attacks.
 */
export const MAX_AUDIT_LOG_CAP = 100000;
const auditLog: AuditEntry[] = [];

// Performance optimization: Incremental scalar counters for O(1) status breakdown lookups.
let summaryNoMatchFound = 0;
let summaryPotentialMatch = 0;
let summaryRequiresReview = 0;
let summaryErrors = 0;

let configuredAuditSupabaseClient: SupabaseClient | null | undefined = undefined;

/**
 * Configure the Supabase client used by the audit log store.
 * Pass `null` to disable Supabase persistence or `undefined` to reset to env auto-detection.
 */
export function configureAuditStore(
  client: SupabaseClient | null | undefined,
): void {
  configuredAuditSupabaseClient = client;
}

/**
 * Return true when Supabase persistence is active for audit logging.
 */
export function hasAuditSupabaseStore(): boolean {
  return getAuditSupabaseClient() !== null;
}

function getAuditSupabaseClient(): SupabaseClient | null {
  if (configuredAuditSupabaseClient !== undefined) {
    return configuredAuditSupabaseClient;
  }
  if (isTestEnvironment()) {
    return null;
  }
  configuredAuditSupabaseClient = createConfiguredSupabaseClient();
  return configuredAuditSupabaseClient;
}

function mapSupabaseAuditRow(row: any): AuditEntry {
  return {
    id: row.id,
    timestamp: normalizeTimestampToIso(row.timestamp),
    eventType: row.event_type,
    walletAddress: row.wallet_address ?? undefined,
    beneficialOwner: row.beneficial_owner ?? undefined,
    result: row.result,
    confidence: Number(row.confidence ?? 0),
    matchedEntries: Array.isArray(row.matched_entries) ? row.matched_entries : [],
    matchedListNames: Array.isArray(row.matched_list_names) ? row.matched_list_names : [],
    screenableTarget: row.screenable_target,
    details: row.details ?? undefined,
    metadata: row.metadata ?? undefined,
  };
}

/**
 * Persist an AuditEntry to Supabase `screening_audit_logs` when configured.
 */
export async function persistAuditEntry(entry: AuditEntry): Promise<void> {
  const client = getAuditSupabaseClient();
  if (!client) return;

  const res = await withSupabaseTimeout<any>(
    client.from('screening_audit_logs').insert({
      id: entry.id,
      timestamp: toEpochMs(entry.timestamp),
      event_type: entry.eventType,
      wallet_address: entry.walletAddress ?? null,
      beneficial_owner: entry.beneficialOwner ?? null,
      result: entry.result,
      confidence: entry.confidence,
      matched_entries: entry.matchedEntries,
      matched_list_names: entry.matchedListNames,
      screenable_target: entry.screenableTarget,
      details: entry.details ?? null,
      metadata: entry.metadata ?? null,
    }),
    2000,
  );

  if (res?.error) {
    console.error('[Audit] Supabase screening_audit_logs insert failed:', res.error);
    throw new Error(
      `Failed to persist screening audit log: ${res.error.message || 'Unknown error'}`,
    );
  }
}

function incrementSummaryCounters(entry: AuditEntry): void {
  if (entry.result === 'NO_MATCH_FOUND') summaryNoMatchFound++;
  else if (entry.result === 'POTENTIAL_MATCH') summaryPotentialMatch++;
  else if (entry.result === 'MATCH_REQUIRES_REVIEW') summaryRequiresReview++;
  else if (entry.result === 'ERROR') summaryErrors++;
}

function decrementSummaryCounters(entry: AuditEntry): void {
  if (entry.result === 'NO_MATCH_FOUND') summaryNoMatchFound--;
  else if (entry.result === 'POTENTIAL_MATCH') summaryPotentialMatch--;
  else if (entry.result === 'MATCH_REQUIRES_REVIEW') summaryRequiresReview--;
  else if (entry.result === 'ERROR') summaryErrors--;
}

function insertAuditEntryChronological(entry: AuditEntry): void {
  const len = auditLog.length;
  // Fast path (production common case): entries arrive in ascending chronological order
  if (len === 0 || entry.timestamp >= auditLog[len - 1].timestamp) {
    auditLog.push(entry);
    return;
  }

  // Fallback path: out-of-order entry (e.g. test setups or clock-skewed caller timestamps).
  // Perform binary search to find insertion position and maintain ascending chronological order.
  let low = 0;
  let high = len - 1;
  while (low <= high) {
    const mid = (low + high) >>> 1;
    if (auditLog[mid].timestamp <= entry.timestamp) {
      low = mid + 1;
    } else {
      high = mid - 1;
    }
  }
  auditLog.splice(low, 0, entry);
}

function pushAuditEntry(
  entry: AuditEntry,
  options: { skipSupabase?: boolean } = {},
): void {
  insertAuditEntryChronological(entry);
  if (auditLog.length > MAX_AUDIT_LOG_CAP) {
    const evictedCount = auditLog.length - MAX_AUDIT_LOG_CAP;
    for (let i = 0; i < evictedCount; i++) {
      decrementSummaryCounters(auditLog[i]);
    }
    auditLog.splice(0, evictedCount);
  }
  incrementSummaryCounters(entry);
  persistAuditLog();

  if (!options.skipSupabase && getAuditSupabaseClient()) {
    persistAuditEntry(entry).catch((err) => {
      console.error('[Audit] Background Supabase persist failed:', err);
    });
  }
}

const AUDIT_LOG_PATH = path.join(
  process.env.KYA_DATA_DIR || process.cwd(),
  'data',
  'audit-log.json',
);

function buildScreeningAuditEntry(result: {
  screened: string;
  status: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW';
  confidence: number;
  matchedEntries: { name: string }[];
  matchedListNames: string[];
  details: string;
  timestamp: string;
  walletAddress?: string;
  beneficialOwner?: string;
}): AuditEntry {
  return {
    id: randomUUID(),
    timestamp: result.timestamp,
    eventType: 'screening',
    walletAddress: result.walletAddress,
    beneficialOwner: result.beneficialOwner,
    screenableTarget: result.screened,
    result: result.status,
    confidence: result.confidence,
    matchedEntries: result.matchedEntries.map(e => e.name),
    matchedListNames: result.matchedListNames,
    details: result.details,
  };
}

/**
 * Log a screening operation (synchronously updates bounded ring + debounced disk log,
 * and triggers background Supabase write when configured).
 */
export function logScreening(result: {
  screened: string;
  status: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW';
  confidence: number;
  matchedEntries: { name: string }[];
  matchedListNames: string[];
  details: string;
  timestamp: string;
  walletAddress?: string;
  beneficialOwner?: string;
}): AuditEntry {
  const entry = buildScreeningAuditEntry(result);
  pushAuditEntry(entry);
  return entry;
}

/**
 * Log a screening operation and await Supabase persistence when configured so
 * persistence failures surface cleanly to callers/tests.
 */
export async function logScreeningAsync(result: {
  screened: string;
  status: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW';
  confidence: number;
  matchedEntries: { name: string }[];
  matchedListNames: string[];
  details: string;
  timestamp: string;
  walletAddress?: string;
  beneficialOwner?: string;
}): Promise<AuditEntry> {
  const entry = buildScreeningAuditEntry(result);
  pushAuditEntry(entry, { skipSupabase: true });
  await persistAuditEntry(entry);
  return entry;
}

/**
 * Log a watchlist update.
 */
export function logUpdate(details: {
  source: string;
  entriesAdded: number;
  entriesRemoved: number;
  success: boolean;
  error?: string;
}): AuditEntry {
  const entry: AuditEntry = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    eventType: 'update',
    result: details.success ? 'NO_MATCH_FOUND' : 'ERROR',
    confidence: details.success ? 1.0 : 0.0,
    matchedEntries: [],
    matchedListNames: [details.source],
    screenableTarget: details.source,
    details: `${details.entriesAdded} added, ${details.entriesRemoved} removed${details.error ? ` | Error: ${details.error}` : ''}`,
  };

  pushAuditEntry(entry);
  return entry;
}

/**
 * Log an error.
 */
export function logError(message: string, metadata?: Record<string, unknown>): AuditEntry {
  const entry: AuditEntry = {
    id: randomUUID(),
    timestamp: new Date().toISOString(),
    eventType: 'error',
    result: 'ERROR',
    confidence: 0,
    matchedEntries: [],
    matchedListNames: [],
    screenableTarget: 'system',
    details: message,
    metadata,
  };

  pushAuditEntry(entry);
  return entry;
}

/**
 * Get all audit entries, optionally filtered.
 *
 * Performance optimization:
 * Since auditLog is appended in chronological order, reverse iteration from newest (end) to oldest (start)
 * allows collecting matching entries directly with an early exit once `limit` items are gathered.
 * This turns query operations over large audit histories from $O(N \log N)$ sorting and $O(N)$ full-array copying
 * down to $O(\text{limit})$ time complexity in common cases, eliminating massive array allocations.
 */
export function getAuditLog(
  options: {
    limit?: number;
    after?: string; // ISO timestamp
    before?: string; // ISO timestamp
    result?: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW' | 'ERROR';
  } = {},
): AuditEntry[] {
  const limit = options.limit || 100;
  const entries: AuditEntry[] = [];

  const { after, before, result } = options;

  // Performance optimization:
  // 1. Because auditLog is maintained in strict ascending chronological order (via insertAuditEntryChronological),
  //    reverse iteration from newest (end) to oldest (0) naturally visits entries in descending chronological order.
  // 2. Early-exit on `after`: As soon as entry.timestamp < after, all remaining preceding entries (0 to i) also have
  //    timestamp < after due to chronological ordering. Breaking early eliminates scanning up to 100,000 entries.
  // 3. Eliminates redundant `entries.sort(...)` post-pass, saving O(K log K) CPU overhead on every query.
  for (let i = auditLog.length - 1; i >= 0; i--) {
    const entry = auditLog[i];

    if (after && entry.timestamp < after) break;
    if (before && entry.timestamp > before) continue;
    if (result && entry.result !== result) continue;

    entries.push(entry);

    if (entries.length >= limit) {
      break;
    }
  }

  return entries;
}

/**
 * Get audit summary stats.
 *
 * Performance optimization:
 * Uses scalar counters for overall status counts ($O(1)$) and a single linear pass over auditLog
 * to count recent 24h screenings without intermediate array allocations or string sorting.
 */
export function getAuditSummary(): {
  total: number;
  noMatchFound: number;
  potentialMatch: number;
  requiresReview: number;
  errors: number;
  recentScreenings: number;
} {
  const cutoff = new Date(Date.now() - 24 * 60 * 60 * 1000).toISOString();
  let recentScreenings = 0;

  // Performance optimization:
  // Because auditLog maintains strict ascending chronological order via sorted insertion,
  // iterating backwards from the newest entry (auditLog.length - 1 down to 0) allows
  // breaking early as soon as entry.timestamp < cutoff. Avoids scanning up to 100,000 entries.
  for (let i = auditLog.length - 1; i >= 0; i--) {
    const entry = auditLog[i];
    if (entry.timestamp < cutoff) {
      break;
    }
    if (entry.eventType === 'screening') {
      recentScreenings++;
    }
  }

  return {
    total: auditLog.length,
    noMatchFound: summaryNoMatchFound,
    potentialMatch: summaryPotentialMatch,
    requiresReview: summaryRequiresReview,
    errors: summaryErrors,
    recentScreenings,
  };
}

/**
 * Query audit log entries from Supabase when configured, falling back to the
 * bounded in-memory ring when Supabase is unconfigured.
 */
export async function queryAuditLog(
  options: {
    limit?: number;
    after?: string;
    before?: string;
    result?: 'NO_MATCH_FOUND' | 'POTENTIAL_MATCH' | 'MATCH_REQUIRES_REVIEW' | 'ERROR';
  } = {},
): Promise<AuditEntry[]> {
  const client = getAuditSupabaseClient();
  if (!client) {
    return getAuditLog(options);
  }

  const limit = options.limit || 100;
  let query: any = client
    .from('screening_audit_logs')
    .select('*')
    .order('timestamp', { ascending: false })
    .limit(limit);

  if (options.after) {
    query = query.gte('timestamp', toEpochMs(options.after));
  }
  if (options.before) {
    query = query.lte('timestamp', toEpochMs(options.before));
  }
  if (options.result) {
    query = query.eq('result', options.result);
  }

  const res = await withSupabaseTimeout<any>(query, 2000);
  if (res?.error) {
    console.error('[Audit] Supabase screening_audit_logs query failed:', res.error);
    throw new Error(
      `Failed to query screening audit logs: ${res.error.message || 'Unknown error'}`,
    );
  }

  return Array.isArray(res?.data) ? res.data.map(mapSupabaseAuditRow) : [];
}

/**
 * Compute audit summary statistics from Supabase when configured, falling back
 * to in-memory summary counters when Supabase is unconfigured.
 */
export async function queryAuditSummary(): Promise<{
  total: number;
  noMatchFound: number;
  potentialMatch: number;
  requiresReview: number;
  errors: number;
  recentScreenings: number;
}> {
  const client = getAuditSupabaseClient();
  if (!client) {
    return getAuditSummary();
  }

  const res = await withSupabaseTimeout<any>(
    client.from('screening_audit_logs').select('event_type, result, timestamp'),
    2000,
  );
  if (res?.error) {
    console.error('[Audit] Supabase audit summary query failed:', res.error);
    throw new Error(
      `Failed to query screening audit summary: ${res.error.message || 'Unknown error'}`,
    );
  }

  const rows: any[] = Array.isArray(res?.data) ? res.data : [];
  const cutoffMs = Date.now() - 24 * 60 * 60 * 1000;
  let noMatchFound = 0;
  let potentialMatch = 0;
  let requiresReview = 0;
  let errors = 0;
  let recentScreenings = 0;

  for (let i = 0; i < rows.length; i++) {
    const row = rows[i];
    if (row.result === 'NO_MATCH_FOUND') noMatchFound++;
    else if (row.result === 'POTENTIAL_MATCH') potentialMatch++;
    else if (row.result === 'MATCH_REQUIRES_REVIEW') requiresReview++;
    else if (row.result === 'ERROR') errors++;

    if (row.event_type === 'screening' && toEpochMs(row.timestamp, 0) >= cutoffMs) {
      recentScreenings++;
    }
  }

  return {
    total: rows.length,
    noMatchFound,
    potentialMatch,
    requiresReview,
    errors,
    recentScreenings,
  };
}

/**
 * Hydrate the bounded in-memory audit cache from Supabase on service startup.
 */
export async function hydrateAuditLogFromSupabase(limit: number = 500): Promise<number> {
  const client = getAuditSupabaseClient();
  if (!client) return 0;

  const entries = await queryAuditLog({ limit });
  for (let i = entries.length - 1; i >= 0; i--) {
    const entry = entries[i];
    if (!auditLog.some((existing) => existing.id === entry.id)) {
      insertAuditEntryChronological(entry);
      if (auditLog.length > MAX_AUDIT_LOG_CAP) {
        const evicted = auditLog.shift();
        if (evicted) decrementSummaryCounters(evicted);
      }
      incrementSummaryCounters(entry);
    }
  }
  return entries.length;
}

let persistTimer: NodeJS.Timeout | null = null;

/**
 * Persist audit log to disk (debounced).
 *
 * Performance optimization:
 * Debounces disk persistence using a timer (100ms) to coalesce rapid log entries
 * (such as bulk screening) into a single disk write operation. Avoids executing synchronous
 * $O(N^2)$ JSON serialization and blocking disk I/O on every single screening event.
 */
function persistAuditLog(): void {
  if (persistTimer) return;
  persistTimer = setTimeout(() => {
    persistTimer = null;
    flushAuditLog();
  }, 100);
}

/**
 * Synchronously flush audit log to disk.
 */
export function flushAuditLog(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  try {
    const dir = path.dirname(AUDIT_LOG_PATH);
    fs.mkdirSync(dir, { recursive: true });
    fs.writeFileSync(AUDIT_LOG_PATH, JSON.stringify(auditLog, null, 2), 'utf-8');
  } catch (err) {
    console.error('[Audit] Failed to persist audit log:', err);
  }
}

// Ensure pending debounced audit log entries are synchronously written to disk before process exit
if (typeof process !== 'undefined' && process.on) {
  process.on('beforeExit', () => {
    flushAuditLog();
  });
}

/**
 * Load audit log from disk.
 */
export function loadAuditLog(): void {
  if (!fs.existsSync(AUDIT_LOG_PATH)) return;
  try {
    const data = JSON.parse(fs.readFileSync(AUDIT_LOG_PATH, 'utf-8'));
    if (Array.isArray(data)) {
      clearAuditLog();
      const startIdx = Math.max(0, data.length - MAX_AUDIT_LOG_CAP);
      for (let i = startIdx; i < data.length; i++) {
        const entry = data[i];
        auditLog.push(entry);
        incrementSummaryCounters(entry);
      }
      console.log(`[Audit] Loaded ${auditLog.length} audit entries from disk.`);
    }
  } catch (err) {
    console.error('[Audit] Failed to load audit log:', err);
  }
}

/**
 * Clear audit log (for testing).
 */
export function clearAuditLog(): void {
  if (persistTimer) {
    clearTimeout(persistTimer);
    persistTimer = null;
  }
  auditLog.length = 0;
  summaryNoMatchFound = 0;
  summaryPotentialMatch = 0;
  summaryRequiresReview = 0;
  summaryErrors = 0;
  try {
    fs.unlinkSync(AUDIT_LOG_PATH);
  } catch {
    // ignore
  }
}
