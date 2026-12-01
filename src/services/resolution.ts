/**
 * Beneficial Owner Resolution Service
 *
 * Resolves wallet addresses to beneficial owners using identity attestation/verification data.
 * If a human is verified, use that identity; otherwise fall back to address associations.
 *
 * In production, this would connect to:
 * - Supabase (identity attestation/verification database)
 * - Algorand blockchain (wallet ownership, on-chain identity)
 * - External identity attestation providers
 *
 * This implementation provides the interface with in-memory/fallback data for dev/testing.
 */

import { randomUUID } from 'node:crypto';
import type { SupabaseClient } from '@supabase/supabase-js';
import {
  createConfiguredSupabaseClient,
  isNotFoundError,
  isTestEnvironment,
  normalizeTimestampToIso,
  toEpochMs,
  withSupabaseTimeout,
} from '../db/supabase.js';

export interface WalletIdentity {
  walletAddress: string;
  verifiedOwner?: {
    name: string;
    nationality?: string;
    dateOfBirth?: string;
    verifiedAt: string;
    verificationMethod: string; // 'email', 'document', 'biometric', 'blockchain', 'third-party'
    verificationId: string;
  };
  altAddresses?: string[]; // sibling/associated wallets
  lastSeen?: string;
}

export interface ResolutionResult {
  walletAddress: string;
  resolved: boolean;
  beneficialOwner?: {
    name: string;
    nationality?: string;
    dateOfBirth?: string;
    verified: boolean;
    verificationMethod?: string;
  };
  associatedWallets: string[];
  confidence: number; // 0.0-1.0
  notes: string;
  timestamp: string;
}

/**
 * In-memory wallet identity store (dev/testing only).
 * Maximum capacity bounded to prevent memory exhaustion and DoS from unauthenticated registration requests.
 */
export const MAX_WALLET_IDENTITIES_CAP = 10000;
const walletIdentities: Map<string, WalletIdentity> = new Map();
let configuredResolutionSupabaseClient: SupabaseClient | null | undefined = undefined;

/**
 * Configure the Supabase client used by wallet identity resolution.
 * Pass `null` to disable Supabase persistence or `undefined` to reset to env auto-detection.
 */
export function configureResolutionStore(
  client: SupabaseClient | null | undefined,
): void {
  configuredResolutionSupabaseClient = client;
}

/**
 * Return true when Supabase persistence is active for wallet identity resolution.
 */
export function hasResolutionSupabaseStore(): boolean {
  return getResolutionSupabaseClient() !== null;
}

function getResolutionSupabaseClient(): SupabaseClient | null {
  if (configuredResolutionSupabaseClient !== undefined) {
    return configuredResolutionSupabaseClient;
  }
  if (isTestEnvironment()) {
    return null;
  }
  configuredResolutionSupabaseClient = createConfiguredSupabaseClient();
  return configuredResolutionSupabaseClient;
}

function cacheWalletIdentity(identity: WalletIdentity): void {
  // Security: Evict oldest entry if capacity is reached to prevent memory exhaustion (DoS)
  if (
    walletIdentities.size >= MAX_WALLET_IDENTITIES_CAP &&
    !walletIdentities.has(identity.walletAddress)
  ) {
    const oldestKey = walletIdentities.keys().next().value;
    if (oldestKey !== undefined) {
      walletIdentities.delete(oldestKey);
    }
  }
  walletIdentities.set(identity.walletAddress, identity);
}

/**
 * Clear wallet identities (for testing).
 */
export function clearWalletIdentities(): void {
  walletIdentities.clear();
}

/**
 * Register a wallet-to-owner mapping in the bounded in-memory cache.
 */
export function registerWalletIdentity(
  walletAddress: string,
  ownerName: string,
  options: {
    nationality?: string;
    dateOfBirth?: string;
    verificationMethod?: string;
    altAddresses?: string[];
  } = {},
): WalletIdentity {
  const nowIso = new Date().toISOString();
  const identity: WalletIdentity = {
    walletAddress,
    verifiedOwner: {
      name: ownerName,
      nationality: options.nationality,
      dateOfBirth: options.dateOfBirth,
      verifiedAt: nowIso,
      verificationMethod: options.verificationMethod || 'email',
      verificationId: randomUUID(),
    },
    altAddresses: options.altAddresses,
    lastSeen: nowIso,
  };

  cacheWalletIdentity(identity);
  return identity;
}

/**
 * Persist a wallet identity mapping to Supabase `wallet_identities` when configured.
 */
export async function persistWalletIdentity(identity: WalletIdentity): Promise<void> {
  const client = getResolutionSupabaseClient();
  if (!client) return;

  const nowMs = Date.now();
  const res = await withSupabaseTimeout<any>(
    client.from('wallet_identities').upsert(
      {
        wallet_address: identity.walletAddress,
        owner_name: identity.verifiedOwner?.name ?? '',
        nationality: identity.verifiedOwner?.nationality ?? null,
        date_of_birth: identity.verifiedOwner?.dateOfBirth ?? null,
        verification_method: identity.verifiedOwner?.verificationMethod ?? 'email',
        verification_id: identity.verifiedOwner?.verificationId ?? randomUUID(),
        alt_addresses: identity.altAddresses ?? [],
        verified_at: toEpochMs(identity.verifiedOwner?.verifiedAt, nowMs),
        updated_at: toEpochMs(identity.lastSeen, nowMs),
      },
      { onConflict: 'wallet_address' },
    ),
    2000,
  );

  if (res?.error) {
    console.error('[Resolution] Supabase wallet_identities upsert failed:', res.error);
    throw new Error(
      `Failed to persist wallet identity: ${res.error.message || 'Unknown error'}`,
    );
  }
}

/**
 * Register a wallet-to-owner mapping in memory and persist to Supabase when configured.
 */
export async function registerWalletIdentityAsync(
  walletAddress: string,
  ownerName: string,
  options: {
    nationality?: string;
    dateOfBirth?: string;
    verificationMethod?: string;
    altAddresses?: string[];
  } = {},
): Promise<WalletIdentity> {
  const identity = registerWalletIdentity(walletAddress, ownerName, options);
  await persistWalletIdentity(identity);
  return identity;
}

/**
 * Query wallet identity by address (in-memory cache only).
 */
export function resolveWalletIdentity(walletAddress: string): WalletIdentity | null {
  return walletIdentities.get(walletAddress) || null;
}

/**
 * Query wallet identity by address, checking the bounded in-memory cache first
 * and falling back to Supabase `wallet_identities` when configured.
 */
export async function resolveWalletIdentityAsync(
  walletAddress: string,
): Promise<WalletIdentity | null> {
  const cached = walletIdentities.get(walletAddress);
  if (cached) {
    return cached;
  }

  const client = getResolutionSupabaseClient();
  if (!client) {
    return null;
  }

  const res = await withSupabaseTimeout<any>(
    client
      .from('wallet_identities')
      .select('*')
      .eq('wallet_address', walletAddress)
      .maybeSingle(),
    2000,
  );

  if (res?.error && !isNotFoundError(res.error)) {
    console.error('[Resolution] Supabase wallet_identities query failed:', res.error);
    throw new Error(
      `Failed to resolve wallet identity: ${res.error.message || 'Unknown error'}`,
    );
  }

  const row = res?.data;
  if (!row) {
    return null;
  }

  const verifiedAt = normalizeTimestampToIso(row.verified_at);
  const lastSeen = normalizeTimestampToIso(row.updated_at, verifiedAt);
  const altAddresses = Array.isArray(row.alt_addresses) && row.alt_addresses.length > 0
    ? row.alt_addresses
    : undefined;

  const identity: WalletIdentity = {
    walletAddress: row.wallet_address,
    verifiedOwner: row.owner_name
      ? {
          name: row.owner_name,
          nationality: row.nationality ?? undefined,
          dateOfBirth: row.date_of_birth ?? undefined,
          verifiedAt,
          verificationMethod: row.verification_method || 'email',
          verificationId: row.verification_id || randomUUID(),
        }
      : undefined,
    altAddresses,
    lastSeen,
  };

  cacheWalletIdentity(identity);
  return identity;
}

/**
 * Check if a wallet has a verified beneficial owner.
 */
export function hasVerifiedOwner(walletAddress: string): boolean {
  const identity = walletIdentities.get(walletAddress);
  return !!identity?.verifiedOwner;
}

/**
 * Full resolution: wallet → beneficial owner for screening.
 *
 * Priority:
 * 1. If identity-verified identity exists → use that
 * 2. If known address associations exist → check those too
 * 3. Fall back to address itself
 *
 * Returns a ResolutionResult suitable for screening.
 */
export function resolveForScreening(walletAddress: string): ResolutionResult {
  const identity = walletIdentities.get(walletAddress);

  if (!identity) {
    return {
      walletAddress,
      resolved: false,
      associatedWallets: [],
      confidence: 0.0,
      notes: 'No identity data found for this wallet. Screening will use address-only matching.',
      timestamp: new Date().toISOString(),
    };
  }

  // Performance optimization: Avoid dead beneficiaries array allocation and redundant Map lookups
  // for associated wallets when building ResolutionResult.
  const associatedWallets = identity.altAddresses ? [...identity.altAddresses] : [];
  const confidence = identity.verifiedOwner ? 1.0 : 0.0;

  return {
    walletAddress,
    resolved: true,
    beneficialOwner: identity.verifiedOwner
      ? {
          name: identity.verifiedOwner.name,
          nationality: identity.verifiedOwner.nationality,
          dateOfBirth: identity.verifiedOwner.dateOfBirth,
          verified: true,
          verificationMethod: identity.verifiedOwner.verificationMethod,
        }
      : undefined,
    associatedWallets,
    confidence,
    notes: identity.verifiedOwner
      ? `Verified owner: ${identity.verifiedOwner.name} (${identity.verifiedOwner.verificationMethod})`
      : 'Wallet exists but has no verified owner. Use address-based screening.',
    timestamp: new Date().toISOString(),
  };
}

/**
 * Seed development/test data.
 * Includes some known sanctioned patterns for testing.
 */
export function seedTestData(): void {
  registerWalletIdentity(
    'AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA',
    'John Doe',
    {
      nationality: 'US',
      dateOfBirth: '1990-01-01',
      verificationMethod: 'email',
    },
  );

  // Wallet that maps to a "sanctioned" identity for testing
  registerWalletIdentity(
    'SANCXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    'SANC-WALLET-01 (Test Entry)',
    {
      nationality: 'IR',
      dateOfBirth: '1970-03-15',
      verificationMethod: 'document',
    },
  );

  // Wallet with no verification
  registerWalletIdentity(
    'XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX',
    'Unknown Owner',
    { verificationMethod: 'none' },
  );

  console.log('[Resolution] Test data seeded.');
}
