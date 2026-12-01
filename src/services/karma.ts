import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createConfiguredSupabaseClient,
  isNotFoundError,
  normalizeTimestampToIso,
  toEpochMs,
  withSupabaseTimeout,
} from '../db/supabase.js';

export interface AgentProfile {
  agentAddress: string;
  karmaScore: number;
  tier: string;
  riskFlags?: string[];
  verificationLevel?: string;
  registeredAt: string;
  lastUpdated: string;
  ownerHash?: string;
  totalQueriesPaid?: number;
}

export interface KarmaEvent {
  id: string;
  agentAddress: string;
  eventType: 'credit' | 'debit' | 'emit' | 'CREDIT' | 'DEBIT' | 'EMIT';
  amount: number;
  reason: string;
  timestamp: string;
  txid?: string;
}

export interface KarmaRecord {
  agentAddress: string;
  score: number;
  tier: string;
  totalEvents: number;
  lastUpdated: string;
  events: KarmaEvent[];
  riskFlags?: string[];
  registeredAt?: string;
}

/**
 * Security: Bound maximum size of in-memory karma store to prevent memory exhaustion (DoS).
 */
export const MAX_PROFILES_CAP = 10000;
export const MAX_EVENTS_PER_AGENT_CAP = 1000;

export class InMemoryKarmaStore {
  private profiles: Map<string, AgentProfile> = new Map();
  private events: Map<string, KarmaEvent[]> = new Map();

  public getProfile(address: string): AgentProfile | null {
    return this.profiles.get(address) || null;
  }

  public saveProfile(profile: AgentProfile): void {
    // Security: FIFO eviction on profiles Map when capacity is reached
    if (
      this.profiles.size >= MAX_PROFILES_CAP &&
      !this.profiles.has(profile.agentAddress)
    ) {
      const oldestKey = this.profiles.keys().next().value;
      if (oldestKey !== undefined) {
        this.profiles.delete(oldestKey);
        this.events.delete(oldestKey);
      }
    }
    this.profiles.set(profile.agentAddress, profile);
  }

  public getEvents(address: string): KarmaEvent[] {
    return this.events.get(address) || [];
  }

  public addEvent(event: KarmaEvent): void {
    let list = this.events.get(event.agentAddress);
    if (!list) {
      list = [];
      this.events.set(event.agentAddress, list);
    }
    // Security: Cap per-agent event history to prevent unbounded array growth
    if (list.length >= MAX_EVENTS_PER_AGENT_CAP) {
      list.shift();
    }
    list.push(event);
  }

  public clear(): void {
    this.profiles.clear();
    this.events.clear();
  }
}

export class KarmaService {
  private inMemoryStore: InMemoryKarmaStore;
  private supabase: SupabaseClient | null = null;

  constructor(
    supabaseUrl?: string,
    supabaseKey?: string,
    supabaseClient?: SupabaseClient | null,
  ) {
    this.inMemoryStore = new InMemoryKarmaStore();
    if (supabaseClient !== undefined) {
      this.supabase = supabaseClient;
    } else {
      this.supabase = createConfiguredSupabaseClient(supabaseUrl, supabaseKey);
    }
  }

  public calculateTierNumber(score: number): number {
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 300) return 0;
    if (score < 600) return 1;
    if (score < 850) return 2;
    return 3;
  }

  public tierNumberToLabel(tier: unknown, score: number): string {
    if (tier === 0 || tier === '0') return 'Tier 0 (Unscored)';
    if (tier === 1 || tier === '1') return 'Tier 1 (Emerging)';
    if (tier === 2 || tier === '2') return 'Tier 2 (Established)';
    if (tier === 3 || tier === '3') return 'Tier 3 (Seasoned)';
    if (typeof tier === 'string' && tier.trim().length > 0) return tier;
    return this.calculateTier(score);
  }

  public calculateTier(score: number): string {
    // Security: Validate that score is a finite number.
    // In JavaScript, relational comparisons with NaN (e.g. NaN < 300) evaluate to false,
    // which previously allowed NaN/undefined scores to fall through and receive 'Tier 3 (Seasoned)'.
    if (typeof score !== 'number' || !Number.isFinite(score) || score < 300) return 'Tier 0 (Unscored)';
    if (score < 600) return 'Tier 1 (Emerging)';
    if (score < 850) return 'Tier 2 (Established)';
    return 'Tier 3 (Seasoned)';
  }

  public async getProfile(address: string): Promise<KarmaRecord> {
    if (this.supabase) {
      const [profileRes, eventsRes] = await Promise.all([
        withSupabaseTimeout<any>(
          this.supabase
            .from('agent_profiles')
            .select('*')
            .eq('agent_address', address)
            .single(),
          2000
        ),
        withSupabaseTimeout<any>(
          this.supabase
            .from('karma_events')
            .select('*')
            .eq('agent_address', address)
            .order('timestamp', { ascending: true }),
          2000
        ),
      ]);

      if (profileRes?.error && !isNotFoundError(profileRes.error)) {
        console.error('[Karma] Supabase agent_profiles query failed:', profileRes.error);
        throw new Error(
          `Failed to load agent profile from Supabase: ${profileRes.error.message || 'Unknown error'}`
        );
      }

      if (eventsRes?.error) {
        console.error('[Karma] Supabase karma_events query failed:', eventsRes.error);
        throw new Error(
          `Failed to load karma events from Supabase: ${eventsRes.error.message || 'Unknown error'}`
        );
      }

      const profile = profileRes?.data;
      const events = eventsRes?.data;

      if (profile) {
        const mappedEvents: KarmaEvent[] = (events || []).map((e: any) => ({
          id: e.id,
          agentAddress: e.agent_address,
          eventType: e.event_type,
          amount: Number(e.amount),
          reason: e.reason,
          timestamp: normalizeTimestampToIso(e.timestamp),
          txid: e.txid ?? undefined,
        }));

        const rawScore = Number(profile.karma_score);
        const score = Number.isFinite(rawScore) ? rawScore : 100;
        const lastUpdated = normalizeTimestampToIso(profile.last_updated);
        const registeredAt = normalizeTimestampToIso(profile.registered_at, lastUpdated);
        return {
          agentAddress: address,
          score,
          tier: this.tierNumberToLabel(profile.tier, score),
          totalEvents: mappedEvents.length,
          lastUpdated,
          events: mappedEvents,
          riskFlags: Array.isArray(profile.risk_flags) ? profile.risk_flags : [],
          registeredAt,
        };
      }
    }

    // In-memory store logic
    let profile = this.inMemoryStore.getProfile(address);
    const events = this.inMemoryStore.getEvents(address);

    if (!profile) {
      const now = new Date().toISOString();
      profile = {
        agentAddress: address,
        karmaScore: 100,
        tier: 'Tier 0 (Unscored)',
        registeredAt: now,
        lastUpdated: now,
      };
      this.inMemoryStore.saveProfile(profile);
    }

    return {
      agentAddress: address,
      score: profile.karmaScore,
      tier: profile.tier || this.calculateTier(profile.karmaScore),
      totalEvents: events.length,
      lastUpdated: profile.lastUpdated,
      events: [...events],
      registeredAt: profile.registeredAt,
    };
  }

  public async recordEvent(params: {
    agentAddress: string;
    eventType: 'credit' | 'debit' | 'emit' | 'CREDIT' | 'DEBIT' | 'EMIT';
    amount: number;
    reason: string;
    txid?: string;
  }): Promise<KarmaRecord> {
    const { agentAddress, eventType, amount, reason, txid } = params;

    // Security: Validate required parameters to prevent NaN score corruption and type confusion attacks
    if (
      !agentAddress ||
      typeof agentAddress !== 'string' ||
      !eventType ||
      typeof eventType !== 'string' ||
      typeof amount !== 'number' ||
      !Number.isFinite(amount) ||
      !Number.isInteger(amount) ||
      amount <= 0
    ) {
      throw new Error('Invalid karma event parameters');
    }

    const normalizedType = eventType.toLowerCase() as 'credit' | 'debit' | 'emit';

    let delta = 0;
    if (normalizedType === 'credit') {
      delta = amount;
    } else if (normalizedType === 'debit') {
      delta = -amount;
    }

    const nowMs = Date.now();
    const now = new Date(nowMs).toISOString();

    // Performance optimization: Retrieve scalar profile data directly from in-memory store or target DB table
    // instead of calling getProfile() which executes full events query and array cloning prior to event insertion.
    let currentScore = 100;
    let registeredAtMs = nowMs;

    const existingProfile = this.inMemoryStore.getProfile(agentAddress);
    if (existingProfile) {
      currentScore = existingProfile.karmaScore;
      registeredAtMs = toEpochMs(existingProfile.registeredAt, nowMs);
    } else if (this.supabase) {
      const profileRes = await withSupabaseTimeout<any>(
        this.supabase
          .from('agent_profiles')
          .select('karma_score, registered_at')
          .eq('agent_address', agentAddress)
          .single(),
        2000
      );
      if (profileRes?.error && !isNotFoundError(profileRes.error)) {
        console.error('[Karma] Supabase agent_profiles lookup failed:', profileRes.error);
        throw new Error(
          `Failed to load agent profile before recording event: ${profileRes.error.message || 'Unknown error'}`
        );
      }
      if (profileRes?.data) {
        const parsedScore = Number(profileRes.data.karma_score);
        currentScore = Number.isFinite(parsedScore) ? parsedScore : 100;
        registeredAtMs = toEpochMs(profileRes.data.registered_at, nowMs);
      }
    }

    const registeredAt = normalizeTimestampToIso(registeredAtMs, now);
    const newScore = Math.max(0, currentScore + delta);
    const newTier = this.calculateTier(newScore);
    const newTierNumber = this.calculateTierNumber(newScore);

    const event: KarmaEvent = {
      // Match db/migrations/002_karma_ledger.sql karma_events.id UUID PRIMARY KEY
      id: randomUUID(),
      agentAddress,
      eventType: normalizedType,
      amount,
      reason: reason || 'Karma event',
      timestamp: now,
      txid,
    };

    if (this.supabase) {
      // Sequential FK order: agent_profiles must exist before karma_events references agent_address
      const profileUpsertRes = await withSupabaseTimeout<any>(
        this.supabase.from('agent_profiles').upsert({
          agent_address: agentAddress,
          karma_score: newScore,
          tier: newTierNumber,
          registered_at: registeredAtMs,
          last_updated: nowMs,
        }),
        2000
      );
      if (profileUpsertRes?.error) {
        console.error('[Karma] Supabase agent_profiles upsert failed:', profileUpsertRes.error);
        throw new Error(
          `Failed to persist agent profile: ${profileUpsertRes.error.message || 'Unknown error'}`
        );
      }

      const eventInsertRes = await withSupabaseTimeout<any>(
        this.supabase.from('karma_events').insert({
          id: event.id,
          agent_address: agentAddress,
          event_type: normalizedType,
          amount,
          reason: event.reason,
          txid: txid ?? null,
          timestamp: nowMs,
        }),
        2000
      );
      if (eventInsertRes?.error) {
        console.error('[Karma] Supabase karma_events insert failed:', eventInsertRes.error);
        throw new Error(
          `Failed to persist karma event: ${eventInsertRes.error.message || 'Unknown error'}`
        );
      }
    }

    // Always update in-memory store as primary/fallback
    const updatedProfile: AgentProfile = {
      agentAddress,
      karmaScore: newScore,
      tier: newTier,
      registeredAt,
      lastUpdated: now,
    };

    this.inMemoryStore.saveProfile(updatedProfile);
    this.inMemoryStore.addEvent(event);

    if (!this.supabase) {
      const events = this.inMemoryStore.getEvents(agentAddress);
      return {
        agentAddress,
        score: newScore,
        tier: newTier,
        totalEvents: events.length,
        lastUpdated: now,
        events: [...events],
        registeredAt,
      };
    }

    return this.getProfile(agentAddress);
  }

  public async getHistory(address: string): Promise<KarmaEvent[]> {
    const profile = await this.getProfile(address);
    return profile.events;
  }

  public clearInMemory(): void {
    this.inMemoryStore.clear();
  }
}

export const defaultKarmaService = new KarmaService();
