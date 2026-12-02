import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest';
import { Hono } from 'hono';
import { generateAccount } from 'algosdk';
import type { SupabaseClient } from '@supabase/supabase-js';
import { KarmaService } from '../src/services/karma.js';
import {
  clearAuditLog,
  configureAuditStore,
  getAuditLog,
  logScreeningAsync,
  queryAuditLog,
  queryAuditSummary,
} from '../src/services/audit.js';
import {
  clearWalletIdentities,
  configureResolutionStore,
  registerWalletIdentityAsync,
  resolveWalletIdentity,
  resolveWalletIdentityAsync,
} from '../src/services/resolution.js';
import {
  configureX402ReceiptStore,
  resetX402Receipts,
  x402PaymentGate,
} from '../src/middleware/x402.js';
import { app } from '../src/app.js';

const UUID_REGEX =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[1-5][0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;
const TEST_WALLET = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';

describe('Supabase Persistence & Karma Schema Alignment (#317)', () => {
  let consoleErrorSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    clearAuditLog();
    clearWalletIdentities();
    resetX402Receipts();
    configureAuditStore(undefined);
    configureResolutionStore(undefined);
    configureX402ReceiptStore(undefined);
    consoleErrorSpy = vi.spyOn(console, 'error').mockImplementation(() => {});
  });

  afterEach(() => {
    configureAuditStore(undefined);
    configureResolutionStore(undefined);
    configureX402ReceiptStore(undefined);
    consoleErrorSpy.mockRestore();
  });

  describe('KarmaService schema mapping and FK ordering', () => {
    it('upserts agent_profiles with integer tier & BIGINT timestamps BEFORE inserting UUID karma_events', async () => {
      const callOrder: string[] = [];
      let persistedProfile: any = null;
      const persistedEvents: any[] = [];

      const mockSupabase = {
        from: vi.fn((table: string) => {
          if (table === 'agent_profiles') {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => {
                    callOrder.push('select:agent_profiles');
                    if (!persistedProfile) {
                      return { data: null, error: { code: 'PGRST116', message: 'No rows' } };
                    }
                    return { data: persistedProfile, error: null };
                  },
                }),
              }),
              upsert: async (payload: any) => {
                callOrder.push('upsert:agent_profiles:start');
                await Promise.resolve();
                persistedProfile = { ...payload, risk_flags: 0 };
                callOrder.push('upsert:agent_profiles:end');
                return { data: persistedProfile, error: null };
              },
            };
          }
          if (table === 'karma_events') {
            return {
              select: () => ({
                eq: () => ({
                  order: async () => {
                    callOrder.push('select:karma_events');
                    return { data: [...persistedEvents], error: null };
                  },
                }),
              }),
              insert: async (payload: any) => {
                callOrder.push('insert:karma_events:start');
                // FK invariant: parent agent_profiles upsert must already have finished
                expect(callOrder).toContain('upsert:agent_profiles:end');
                persistedEvents.push(payload);
                callOrder.push('insert:karma_events:end');
                return { data: payload, error: null };
              },
            };
          }
          throw new Error(`Unexpected table: ${table}`);
        }),
      } as unknown as SupabaseClient;

      const service = new KarmaService(undefined, undefined, mockSupabase);
      const record = await service.recordEvent({
        agentAddress: TEST_WALLET,
        eventType: 'credit',
        amount: 550,
        reason: 'Completed verified task',
        txid: 'tx_karma_schema_1',
      });

      // Verify sequential FK order
      const upsertEndIdx = callOrder.indexOf('upsert:agent_profiles:end');
      const insertStartIdx = callOrder.indexOf('insert:karma_events:start');
      expect(upsertEndIdx).toBeGreaterThan(-1);
      expect(insertStartIdx).toBeGreaterThan(upsertEndIdx);

      // Verify agent_profiles payload matches db/migrations/002_karma_ledger.sql
      expect(persistedProfile).toMatchObject({
        agent_address: TEST_WALLET,
        karma_score: 650,
        tier: 2,
      });
      expect(typeof persistedProfile.registered_at).toBe('number');
      expect(Number.isInteger(persistedProfile.registered_at)).toBe(true);
      expect(typeof persistedProfile.last_updated).toBe('number');
      expect(Number.isInteger(persistedProfile.last_updated)).toBe(true);

      // Verify karma_events payload matches db/migrations/002_karma_ledger.sql
      expect(persistedEvents).toHaveLength(1);
      expect(persistedEvents[0].id).toMatch(UUID_REGEX);
      expect(typeof persistedEvents[0].timestamp).toBe('number');
      expect(Number.isInteger(persistedEvents[0].timestamp)).toBe(true);
      expect(persistedEvents[0].txid).toBe('tx_karma_schema_1');

      // Verify normalized API return values
      expect(record.score).toBe(650);
      expect(record.tier).toBe('Tier 2 (Established)');
      expect(record.riskFlags).toEqual([]);
      expect(Number.isNaN(Date.parse(record.lastUpdated))).toBe(false);
      expect(Number.isNaN(Date.parse(record.registeredAt!))).toBe(false);
      expect(record.events[0].id).toMatch(UUID_REGEX);
      expect(Number.isNaN(Date.parse(record.events[0].timestamp))).toBe(false);
    });

    it('surfaces Supabase upsert and insert errors instead of swallowing them silently', async () => {
      const upsertFailingClient = {
        from: vi.fn((table: string) => {
          if (table === 'agent_profiles') {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: null,
                    error: { code: 'PGRST116', message: 'Not found' },
                  }),
                }),
              }),
              upsert: async () => ({
                data: null,
                error: { code: '22P02', message: 'invalid input syntax for type integer' },
              }),
            };
          }
          throw new Error(`Unexpected call to ${table}`);
        }),
      } as unknown as SupabaseClient;

      const service1 = new KarmaService(undefined, undefined, upsertFailingClient);
      await expect(
        service1.recordEvent({
          agentAddress: TEST_WALLET,
          eventType: 'credit',
          amount: 10,
          reason: 'Should surface error',
        }),
      ).rejects.toThrow(/Failed to persist agent profile/);
      expect(consoleErrorSpy).toHaveBeenCalled();

      const insertFailingClient = {
        from: vi.fn((table: string) => {
          if (table === 'agent_profiles') {
            return {
              select: () => ({
                eq: () => ({
                  single: async () => ({
                    data: null,
                    error: { code: 'PGRST116', message: 'Not found' },
                  }),
                }),
              }),
              upsert: async () => ({ data: {}, error: null }),
            };
          }
          if (table === 'karma_events') {
            return {
              insert: async () => ({
                data: null,
                error: { code: '23503', message: 'foreign key violation' },
              }),
            };
          }
          throw new Error(`Unexpected call to ${table}`);
        }),
      } as unknown as SupabaseClient;

      const service2 = new KarmaService(undefined, undefined, insertFailingClient);
      await expect(
        service2.recordEvent({
          agentAddress: TEST_WALLET,
          eventType: 'credit',
          amount: 10,
          reason: 'Should surface insert error',
        }),
      ).rejects.toThrow(/Failed to persist karma event/);
    });
  });

  describe('Audit log Supabase persistence', () => {
    it('persists, queries, and summarizes screening_audit_logs with BIGINT timestamps', async () => {
      const insertedRows: any[] = [];
      const mockClient = {
        from: vi.fn((table: string) => {
          expect(table).toBe('screening_audit_logs');
          return {
            insert: async (row: any) => {
              insertedRows.push(row);
              return { data: row, error: null };
            },
            select: (cols: string) => {
              if (cols === 'event_type, result, timestamp') {
                return Promise.resolve({
                  data: insertedRows.map((r) => ({
                    event_type: r.event_type,
                    result: r.result,
                    timestamp: r.timestamp,
                  })),
                  error: null,
                });
              }
              const state: { resultFilter?: string; after?: number; before?: number; limit?: number } = {};
              const builder: any = {
                order: () => builder,
                limit: (n: number) => {
                  state.limit = n;
                  return builder;
                },
                gte: (_col: string, val: number) => {
                  state.after = val;
                  return builder;
                },
                lte: (_col: string, val: number) => {
                  state.before = val;
                  return builder;
                },
                eq: (_col: string, val: string) => {
                  state.resultFilter = val;
                  return builder;
                },
                then: (resolve: any) => {
                  const filtered = insertedRows
                    .filter((r) => (state.resultFilter ? r.result === state.resultFilter : true))
                    .filter((r) => (state.after !== undefined ? r.timestamp >= state.after : true))
                    .filter((r) => (state.before !== undefined ? r.timestamp <= state.before : true))
                    .slice(0, state.limit ?? 100);
                  resolve({ data: filtered, error: null });
                },
              };
              return builder;
            },
          };
        }),
      } as unknown as SupabaseClient;

      configureAuditStore(mockClient);

      const entry = await logScreeningAsync({
        screened: TEST_WALLET,
        status: 'NO_MATCH_FOUND',
        confidence: 0,
        matchedEntries: [],
        matchedListNames: [],
        details: 'No sanctions matches found',
        timestamp: new Date().toISOString(),
        walletAddress: TEST_WALLET,
        beneficialOwner: 'Alice Example',
      });

      expect(entry.id).toMatch(UUID_REGEX);
      expect(insertedRows).toHaveLength(1);
      expect(typeof insertedRows[0].timestamp).toBe('number');
      expect(insertedRows[0].wallet_address).toBe(TEST_WALLET);
      expect(insertedRows[0].beneficial_owner).toBe('Alice Example');

      const queried = await queryAuditLog({ limit: 10, result: 'NO_MATCH_FOUND' });
      expect(queried).toHaveLength(1);
      expect(queried[0].id).toBe(entry.id);
      expect(queried[0].screenableTarget).toBe(TEST_WALLET);
      expect(Number.isNaN(Date.parse(queried[0].timestamp))).toBe(false);

      const summary = await queryAuditSummary();
      expect(summary.total).toBe(1);
      expect(summary.noMatchFound).toBe(1);
      expect(summary.recentScreenings).toBe(1);
    });

    it('surfaces Supabase audit insert errors', async () => {
      const failingClient = {
        from: vi.fn(() => ({
          insert: async () => ({
            data: null,
            error: { code: '42P01', message: 'relation screening_audit_logs does not exist' },
          }),
        })),
      } as unknown as SupabaseClient;

      configureAuditStore(failingClient);

      await expect(
        logScreeningAsync({
          screened: TEST_WALLET,
          status: 'NO_MATCH_FOUND',
          confidence: 0,
          matchedEntries: [],
          matchedListNames: [],
          details: 'No matches',
          timestamp: new Date().toISOString(),
        }),
      ).rejects.toThrow(/Failed to persist screening audit log/);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('Wallet identity Supabase persistence', () => {
    it('upserts wallet_identities and resolves from Supabase after in-memory cache clear', async () => {
      const rows = new Map<string, any>();
      const mockClient = {
        from: vi.fn((table: string) => {
          expect(table).toBe('wallet_identities');
          return {
            upsert: async (payload: any, opts: any) => {
              expect(opts).toEqual({ onConflict: 'wallet_address' });
              rows.set(payload.wallet_address, payload);
              return { data: payload, error: null };
            },
            select: () => ({
              eq: (_col: string, addr: string) => ({
                maybeSingle: async () => ({ data: rows.get(addr) ?? null, error: null }),
              }),
            }),
          };
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(mockClient);

      const registered = await registerWalletIdentityAsync(TEST_WALLET, 'Jane Doe', {
        nationality: 'US',
        verificationMethod: 'email',
      });
      expect(registered.verifiedOwner?.name).toBe('Jane Doe');
      expect(rows.has(TEST_WALLET)).toBe(true);
      expect(typeof rows.get(TEST_WALLET).verified_at).toBe('number');
      expect(typeof rows.get(TEST_WALLET).updated_at).toBe('number');

      // Simulate process restart by clearing in-memory cache
      clearWalletIdentities();

      const resolved = await resolveWalletIdentityAsync(TEST_WALLET);
      expect(resolved).not.toBeNull();
      expect(resolved?.walletAddress).toBe(TEST_WALLET);
      expect(resolved?.verifiedOwner?.name).toBe('Jane Doe');
      expect(resolved?.verifiedOwner?.nationality).toBe('US');
      expect(Number.isNaN(Date.parse(resolved!.verifiedOwner!.verifiedAt))).toBe(false);
    });

    it('surfaces Supabase wallet_identities upsert errors', async () => {
      const failingClient = {
        from: vi.fn(() => ({
          upsert: async () => ({
            data: null,
            error: { code: '42501', message: 'permission denied' },
          }),
        })),
      } as unknown as SupabaseClient;

      configureResolutionStore(failingClient);

      await expect(
        registerWalletIdentityAsync(TEST_WALLET, 'Jane Doe'),
      ).rejects.toThrow(/Failed to persist wallet identity/);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('x402 replay protection Supabase persistence', () => {
    it('persists redeemed receipts to x402_receipts and blocks replay across cache resets', async () => {
      const storedReceipts = new Map<string, any>();
      const mockClient = {
        from: vi.fn((table: string) => {
          expect(table).toBe('x402_receipts');
          return {
            select: () => ({
              eq: (_col: string, txid: string) => ({
                maybeSingle: async () => ({
                  data: storedReceipts.get(txid) ?? null,
                  error: null,
                }),
              }),
            }),
            insert: async (payload: any) => {
              if (storedReceipts.has(payload.txid)) {
                return { data: null, error: { code: '23505', message: 'duplicate key value' } };
              }
              storedReceipts.set(payload.txid, payload);
              return { data: payload, error: null };
            },
          };
        }),
      } as unknown as SupabaseClient;

      const gatedApp = new Hono();
      gatedApp.use(
        '/api/*',
        x402PaymentGate({
          priceMicroAlgo: 1000,
          skipOnChainVerification: true,
          supabaseClient: mockClient,
        }),
      );
      gatedApp.get('/api/ping', (c) => c.json({ ok: true }));

      const res1 = await gatedApp.request('/api/ping', {
        headers: { 'X-Payment': 'tx_persistent_replay_1' },
      });
      expect(res1.status).toBe(200);
      expect(res1.headers.get('X-Payment-Receipt')).toContain('receipt_tx_persistent_replay_1');
      const saved = storedReceipts.get('tx_persistent_replay_1');
      expect(saved).toBeDefined();
      expect(saved.receipt_id).toMatch(UUID_REGEX);
      expect(typeof saved.timestamp).toBe('number');
      expect(saved.payer_address).toBe('unknown');

      // Simulate container restart by clearing in-memory LRU cache
      resetX402Receipts();

      const resReplay = await gatedApp.request('/api/ping', {
        headers: { 'X-Payment': 'tx_persistent_replay_1' },
      });
      expect(resReplay.status).toBe(400);
      const bodyReplay = await resReplay.json();
      expect(bodyReplay.message).toContain('already redeemed');
    });

    it('fails closed with HTTP 503 when x402_receipts lookup errors', async () => {
      const failingClient = {
        from: vi.fn(() => ({
          select: () => ({
            eq: () => ({
              maybeSingle: async () => ({
                data: null,
                error: { code: '08006', message: 'connection failure' },
              }),
            }),
          }),
        })),
      } as unknown as SupabaseClient;

      const gatedApp = new Hono();
      gatedApp.use(
        '/api/*',
        x402PaymentGate({
          skipOnChainVerification: true,
          supabaseClient: failingClient,
        }),
      );
      gatedApp.get('/api/ping', (c) => c.json({ ok: true }));

      const res = await gatedApp.request('/api/ping', {
        headers: { 'X-Payment': 'tx_db_down_1' },
      });
      expect(res.status).toBe(503);
      expect(consoleErrorSpy).toHaveBeenCalled();
    });
  });

  describe('Screening route end-to-end persistence wiring', () => {
    const prevAdminKey = process.env.KYA_ADMIN_API_KEY;

    beforeEach(() => {
      process.env.KYA_ADMIN_API_KEY = 'test-persistence-admin-key';
    });

    afterEach(() => {
      if (prevAdminKey === undefined) {
        delete process.env.KYA_ADMIN_API_KEY;
      } else {
        process.env.KYA_ADMIN_API_KEY = prevAdminKey;
      }
    });

    it('routes /register, /screen, /audit, and /audit/summary through Supabase stores', async () => {
      const identityRows = new Map<string, any>();
      const auditRows: any[] = [];

      const mockSupabase = {
        from: vi.fn((table: string) => {
          if (table === 'wallet_identities') {
            return {
              upsert: async (payload: any) => {
                identityRows.set(payload.wallet_address, payload);
                return { data: payload, error: null };
              },
              select: () => ({
                eq: (_col: string, addr: string) => ({
                  maybeSingle: async () => ({
                    data: identityRows.get(addr) ?? null,
                    error: null,
                  }),
                }),
              }),
            };
          }
          if (table === 'screening_audit_logs') {
            return {
              insert: async (row: any) => {
                auditRows.push(row);
                return { data: row, error: null };
              },
              select: (cols: string) => {
                if (cols === 'event_type, result, timestamp') {
                  return Promise.resolve({
                    data: auditRows.map((r) => ({
                      event_type: r.event_type,
                      result: r.result,
                      timestamp: r.timestamp,
                    })),
                    error: null,
                  });
                }
                const builder: any = {
                  order: () => builder,
                  limit: (n: number) => {
                    return Promise.resolve({ data: auditRows.slice(0, n), error: null });
                  },
                };
                return builder;
              },
            };
          }
          throw new Error(`Unexpected table ${table}`);
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(mockSupabase);
      configureAuditStore(mockSupabase);

      const regRes = await app.request('/api/v1/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_route_reg_1',
          Authorization: 'Bearer test-persistence-admin-key',
        },
        body: JSON.stringify({
          address: TEST_WALLET,
          ownerName: 'Clean Verified Entity',
          nationality: 'US',
        }),
      });
      expect(regRes.status).toBe(200);

      // Clear local cache to force resolution from Supabase
      clearWalletIdentities();

      const screenRes = await app.request('/api/v1/screen', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_route_screen_1',
        },
        body: JSON.stringify({ address: TEST_WALLET }),
      });
      expect(screenRes.status).toBe(200);
      const screenJson = await screenRes.json();
      expect(screenJson.hasVerifiedOwner).toBe(true);
      expect(auditRows).toHaveLength(1);
      expect(auditRows[0].beneficial_owner).toBe('Clean Verified Entity');

      const auditRes = await app.request('/api/v1/audit', {
        headers: {
          'X-Payment': 'tx_route_audit_1',
          Authorization: 'Bearer test-persistence-admin-key',
        },
      });
      expect(auditRes.status).toBe(200);
      const auditJson = await auditRes.json();
      expect(auditJson.entries).toHaveLength(1);
      expect(auditJson.entries[0].walletAddress).toBe(TEST_WALLET);

      const summaryRes = await app.request('/api/v1/audit/summary', {
        headers: {
          'X-Payment': 'tx_route_summary_1',
          Authorization: 'Bearer test-persistence-admin-key',
        },
      });
      expect(summaryRes.status).toBe(200);
      const summaryJson = await summaryRes.json();
      expect(summaryJson.total).toBe(1);
      expect(summaryJson.recentScreenings).toBe(1);
    });

    it('returns 200 on POST /api/v1/register during Supabase outage and retains in-memory identity (#325)', async () => {
      const outageClient = {
        from: vi.fn((table: string) => {
          if (table === 'wallet_identities') {
            return {
              upsert: async () => ({
                data: null,
                error: { code: '08006', message: 'connection failure' },
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(outageClient);

      const res = await app.request('/api/v1/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_outage_reg_err_1',
          Authorization: 'Bearer test-persistence-admin-key',
        },
        body: JSON.stringify({
          address: TEST_WALLET,
          ownerName: 'Outage Resilient Entity',
          nationality: 'US',
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.identity.walletAddress).toBe(TEST_WALLET);
      expect(json.identity.verifiedOwner?.name).toBe('Outage Resilient Entity');
      expect(resolveWalletIdentity(TEST_WALLET)?.verifiedOwner?.name).toBe(
        'Outage Resilient Entity',
      );
      expect(consoleErrorSpy).toHaveBeenCalled();

      // Also verify rejected-promise outage on wallet_identities upsert
      const secondWallet = generateAccount().addr.toString();
      const rejectingClient = {
        from: vi.fn(() => ({
          upsert: async () => {
            throw new Error('Supabase ECONNREFUSED');
          },
        })),
      } as unknown as SupabaseClient;

      configureResolutionStore(rejectingClient);
      consoleErrorSpy.mockClear();

      const resReject = await app.request('/api/v1/register', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_outage_reg_reject_1',
          Authorization: 'Bearer test-persistence-admin-key',
        },
        body: JSON.stringify({
          address: secondWallet,
          ownerName: 'Second Outage Entity',
        }),
      });

      expect(resReject.status).toBe(200);
      const jsonReject = await resReject.json();
      expect(jsonReject.success).toBe(true);
      expect(jsonReject.identity.walletAddress).toBe(secondWallet);
      expect(jsonReject.identity.verifiedOwner?.name).toBe('Second Outage Entity');
      expect(consoleErrorSpy).toHaveBeenCalled();
    });

    it('returns 200 on POST /api/v1/screen during Supabase outage without duplicating audit entries (#325)', async () => {
      const outageClient = {
        from: vi.fn((table: string) => {
          if (table === 'wallet_identities') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => ({
                    data: null,
                    error: { code: '08006', message: 'connection failure' },
                  }),
                }),
              }),
            };
          }
          if (table === 'screening_audit_logs') {
            return {
              insert: async () => ({
                data: null,
                error: { code: '08006', message: 'connection failure' },
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(outageClient);
      configureAuditStore(outageClient);

      const res = await app.request('/api/v1/screen', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_outage_screen_1',
        },
        body: JSON.stringify({ address: TEST_WALLET }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.result).toBeDefined();
      expect(json.result.status).toBe('NO_MATCH_FOUND');
      expect(json.screeningResult).toMatchObject({
        status: 'NO_MATCH_FOUND',
        recommendation: 'NO_ACTION_REQUIRED',
      });
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(getAuditLog()).toHaveLength(1);

      // Also verify rejected-promise outage on both resolution select and audit insert
      const rejectingClient = {
        from: vi.fn((table: string) => {
          if (table === 'wallet_identities') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    throw new Error('Supabase timeout');
                  },
                }),
              }),
            };
          }
          if (table === 'screening_audit_logs') {
            return {
              insert: async () => {
                throw new Error('Supabase timeout');
              },
            };
          }
          throw new Error(`Unexpected table ${table}`);
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(rejectingClient);
      configureAuditStore(rejectingClient);
      consoleErrorSpy.mockClear();

      const resReject = await app.request('/api/v1/screen', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_outage_screen_reject_1',
        },
        body: JSON.stringify({ address: TEST_WALLET }),
      });

      expect(resReject.status).toBe(200);
      const jsonReject = await resReject.json();
      expect(jsonReject.success).toBe(true);
      expect(jsonReject.result).toBeDefined();
      expect(jsonReject.screeningResult).toBeDefined();
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(getAuditLog()).toHaveLength(2);
    });

    it('returns 200 on POST /api/v1/screen/bulk during Supabase outage (#325)', async () => {
      const secondWallet = generateAccount().addr.toString();
      const outageClient = {
        from: vi.fn((table: string) => {
          if (table === 'wallet_identities') {
            return {
              select: () => ({
                eq: () => ({
                  maybeSingle: async () => {
                    throw new Error('Supabase connection reset');
                  },
                }),
              }),
            };
          }
          if (table === 'screening_audit_logs') {
            return {
              insert: async () => ({
                data: null,
                error: { code: '57P01', message: 'admin shutdown' },
              }),
            };
          }
          throw new Error(`Unexpected table ${table}`);
        }),
      } as unknown as SupabaseClient;

      configureResolutionStore(outageClient);
      configureAuditStore(outageClient);

      const res = await app.request('/api/v1/screen/bulk', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_outage_bulk_1',
        },
        body: JSON.stringify({
          targets: [{ address: TEST_WALLET }, { address: secondWallet }],
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.results).toHaveLength(2);
      expect(json.summary).toMatchObject({
        total: 2,
        noMatchFound: 2,
        potentialMatch: 0,
        requiresReview: 0,
      });
      expect(consoleErrorSpy).toHaveBeenCalled();
      expect(getAuditLog()).toHaveLength(2);
    });
  });
});
