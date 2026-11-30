import { describe, it, expect, beforeEach, afterEach } from 'vitest';
import { KarmaService, InMemoryKarmaStore, MAX_PROFILES_CAP, MAX_EVENTS_PER_AGENT_CAP } from '../src/services/karma.js';
import { app } from '../src/app.js';
import { resetX402Receipts } from '../src/middleware/x402.js';

describe('Karma Ledger & KarmaService', () => {
  let karmaService: KarmaService;

  beforeEach(() => {
    karmaService = new KarmaService();
    karmaService.clearInMemory();
    resetX402Receipts();
  });

  describe('Tier Calculations', () => {
    it('should assign Tier 0 for scores < 300', () => {
      expect(karmaService.calculateTier(0)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(100)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(299)).toBe('Tier 0 (Unscored)');
    });

    it('should assign Tier 1 for scores 300 - 599', () => {
      expect(karmaService.calculateTier(300)).toBe('Tier 1 (Emerging)');
      expect(karmaService.calculateTier(450)).toBe('Tier 1 (Emerging)');
      expect(karmaService.calculateTier(599)).toBe('Tier 1 (Emerging)');
    });

    it('should assign Tier 2 for scores 600 - 849', () => {
      expect(karmaService.calculateTier(600)).toBe('Tier 2 (Established)');
      expect(karmaService.calculateTier(750)).toBe('Tier 2 (Established)');
      expect(karmaService.calculateTier(849)).toBe('Tier 2 (Established)');
    });

    it('should assign Tier 3 for scores >= 850', () => {
      expect(karmaService.calculateTier(850)).toBe('Tier 3 (Seasoned)');
      expect(karmaService.calculateTier(1000)).toBe('Tier 3 (Seasoned)');
    });

    it('should assign Tier 0 for NaN, undefined, non-finite, or non-numeric inputs without defaulting to Tier 3', () => {
      expect(karmaService.calculateTier(NaN)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(undefined as any)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(null as any)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(Infinity)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier(-Infinity)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier('850' as any)).toBe('Tier 0 (Unscored)');
      expect(karmaService.calculateTier({} as any)).toBe('Tier 0 (Unscored)');
    });
  });

  describe('Profile & Score Management', () => {
    it('should reject invalid parameters in recordEvent to prevent NaN score corruption', async () => {
      await expect(
        karmaService.recordEvent({
          agentAddress: 'TEST_AGENT',
          eventType: 'credit',
          amount: NaN,
          reason: 'Corrupted amount',
        })
      ).rejects.toThrow('Invalid karma event parameters');

      await expect(
        karmaService.recordEvent({
          agentAddress: 'TEST_AGENT',
          eventType: 'credit',
          amount: -50,
          reason: 'Negative amount',
        })
      ).rejects.toThrow('Invalid karma event parameters');

      await expect(
        karmaService.recordEvent({
          agentAddress: 'TEST_AGENT',
          eventType: 'credit',
          amount: 1.5,
          reason: 'Float amount',
        })
      ).rejects.toThrow('Invalid karma event parameters');

      await expect(
        karmaService.recordEvent({
          agentAddress: '',
          eventType: 'credit',
          amount: 100,
          reason: 'Empty address',
        })
      ).rejects.toThrow('Invalid karma event parameters');
    });
    it('should return initial profile for new agent address', async () => {
      const profile = await karmaService.getProfile('TEST_AGENT_ADDRESS_1');
      expect(profile.agentAddress).toBe('TEST_AGENT_ADDRESS_1');
      expect(profile.score).toBe(100);
      expect(profile.tier).toBe('Tier 0 (Unscored)');
      expect(profile.totalEvents).toBe(0);
      expect(profile.events).toEqual([]);
    });

    it('should credit agent score and record event', async () => {
      const record = await karmaService.recordEvent({
        agentAddress: 'TEST_AGENT_ADDRESS_1',
        eventType: 'credit',
        amount: 250,
        reason: 'Completed transaction SLA',
      });

      expect(record.score).toBe(350);
      expect(record.tier).toBe('Tier 1 (Emerging)');
      expect(record.totalEvents).toBe(1);
      expect(record.events.length).toBe(1);
      expect(record.events[0].amount).toBe(250);
      expect(record.events[0].eventType).toBe('credit');
      expect(record.events[0].reason).toBe('Completed transaction SLA');
    });

    it('should debit agent score and enforce non-negative floor', async () => {
      await karmaService.recordEvent({
        agentAddress: 'TEST_AGENT_ADDRESS_2',
        eventType: 'credit',
        amount: 50,
        reason: 'Initial boost',
      });

      const afterDebit = await karmaService.recordEvent({
        agentAddress: 'TEST_AGENT_ADDRESS_2',
        eventType: 'debit',
        amount: 200,
        reason: 'SLA violation',
      });

      expect(afterDebit.score).toBe(0);
      expect(afterDebit.tier).toBe('Tier 0 (Unscored)');
      expect(afterDebit.totalEvents).toBe(2);
    });

    it('should query chronological event history', async () => {
      await karmaService.recordEvent({
        agentAddress: 'AGENT_HISTORY_1',
        eventType: 'credit',
        amount: 100,
        reason: 'Event 1',
      });
      await karmaService.recordEvent({
        agentAddress: 'AGENT_HISTORY_1',
        eventType: 'debit',
        amount: 50,
        reason: 'Event 2',
      });

      const history = await karmaService.getHistory('AGENT_HISTORY_1');
      expect(history.length).toBe(2);
      expect(history[0].reason).toBe('Event 1');
      expect(history[1].reason).toBe('Event 2');
    });

    it('should fallback gracefully to InMemoryKarmaStore when Supabase missing', async () => {
      const service = new KarmaService('https://invalid.supabase.co', 'invalid-key');
      const profile = await service.getProfile('FALLBACK_AGENT');
      expect(profile.score).toBe(100);
      expect(profile.agentAddress).toBe('FALLBACK_AGENT');
    });
  });

  describe('Karma REST Endpoints', () => {
    const originalAdminKey = process.env.KYA_ADMIN_API_KEY;

    beforeEach(() => {
      process.env.KYA_ADMIN_API_KEY = 'test-karma-admin-key';
    });

    afterEach(() => {
      if (originalAdminKey === undefined) {
        delete process.env.KYA_ADMIN_API_KEY;
      } else {
        process.env.KYA_ADMIN_API_KEY = originalAdminKey;
      }
    });

    it('should return HTTP 402 on GET /api/v1/karma/:address when X-Payment is missing', async () => {
      const res = await app.request('/api/v1/karma/TEST_AGENT_REST_1');
      expect(res.status).toBe(402);
      const json = await res.json();
      expect(json.error).toBe('Payment Required');
    });

    it('should retrieve profile on GET /api/v1/karma/:address with valid X-Payment header', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';
      const res = await app.request(`/api/v1/karma/${validAddress}`, {
        headers: {
          'X-Payment': 'tx_karma_get_123',
        },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.karma.agentAddress).toBe(validAddress);
      expect(json.score).toBe(100);
    });

    it('should return HTTP 400 on GET /api/v1/karma/:address for invalid address format', async () => {
      const res = await app.request('/api/v1/karma/INVALID_ALGORAND_ADDRESS', {
        headers: {
          'X-Payment': 'tx_karma_get_invalid',
        },
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid Algorand address format');
    });

    it('should record event on POST /api/v1/karma/event with valid X-Payment header', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';
      const res = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_post_123',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: JSON.stringify({
          agentAddress: validAddress,
          eventType: 'credit',
          amount: 500,
          reason: 'Rest event test',
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.success).toBe(true);
      expect(json.score).toBe(600);
      expect(json.tier).toBe('Tier 2 (Established)');
    });

    it('should reject invalid payload on POST /api/v1/karma/event', async () => {
      const res = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_invalid_payload_123',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: JSON.stringify({
          agentAddress: 'TEST_AGENT_REST_POST',
        }),
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe('Invalid parameters');
    });

    it('should reject non-positive, non-finite, non-integer, or oversized amount on POST /api/v1/karma/event', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';

      const invalidAmounts = [-100, 0, 1.5, 1_000_001, 1e20, NaN, Infinity];
      for (let i = 0; i < invalidAmounts.length; i++) {
        const amount = invalidAmounts[i];
        const res = await app.request('/api/v1/karma/event', {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            'X-Payment': `tx_karma_invalid_amount_${i}`,
            'Authorization': 'Bearer test-karma-admin-key',
          },
          body: JSON.stringify({
            agentAddress: validAddress,
            eventType: 'credit',
            amount,
          }),
        });

        expect(res.status).toBe(400);
        const json = await res.json();
        expect(json.error).toBe('Invalid parameters');
      }
    });

    it('should reject oversized or non-string reason/txid on POST /api/v1/karma/event', async () => {
      const validAddress = 'KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E';

      // Oversized reason
      const resOversizedReason = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_oversized_reason',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: JSON.stringify({
          agentAddress: validAddress,
          eventType: 'credit',
          amount: 100,
          reason: 'a'.repeat(256),
        }),
      });
      expect(resOversizedReason.status).toBe(400);

      // Non-string txid
      const resBadTxid = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_bad_txid',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: JSON.stringify({
          agentAddress: validAddress,
          eventType: 'credit',
          amount: 100,
          txid: 12345,
        }),
      });
      expect(resBadTxid.status).toBe(400);
    });

    it('should reject non-string agentAddress on POST /api/v1/karma/event with HTTP 400', async () => {
      const resBadAgentAddr = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_non_string_agent_addr',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: JSON.stringify({
          agentAddress: { malformed: true },
          eventType: 'credit',
          amount: 100,
        }),
      });
      expect(resBadAgentAddr.status).toBe(400);
      const json = await resBadAgentAddr.json();
      expect(json.error).toBe('Invalid parameters');
    });

    it('should safely handle JSON null payload on POST /api/v1/karma/event with HTTP 400', async () => {
      const resNullBody = await app.request('/api/v1/karma/event', {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          'X-Payment': 'tx_karma_null_body',
          'Authorization': 'Bearer test-karma-admin-key',
        },
        body: 'null',
      });
      expect(resNullBody.status).toBe(400);
      const json = await resNullBody.json();
      expect(json.error).toBe('Invalid parameters');
    });
  });

  describe('InMemoryKarmaStore Bounding & FIFO Eviction', () => {
    it('should evict oldest profile when exceeding MAX_PROFILES_CAP', () => {
      const store = new InMemoryKarmaStore();
      for (let i = 0; i < MAX_PROFILES_CAP + 10; i++) {
        store.saveProfile({
          agentAddress: `AGENT_${i}`,
          karmaScore: 100,
          tier: 'Tier 0 (Unscored)',
          registeredAt: new Date().toISOString(),
          lastUpdated: new Date().toISOString(),
        });
      }

      // Oldest 10 profiles should be evicted
      for (let i = 0; i < 10; i++) {
        expect(store.getProfile(`AGENT_${i}`)).toBeNull();
      }

      // Remaining profiles should still exist
      for (let i = 10; i < MAX_PROFILES_CAP + 10; i++) {
        expect(store.getProfile(`AGENT_${i}`)).not.toBeNull();
      }
    });

    it('should cap per-agent event history to MAX_EVENTS_PER_AGENT_CAP', () => {
      const store = new InMemoryKarmaStore();
      const agentAddress = 'BOUNDED_EVENT_AGENT';

      for (let i = 0; i < MAX_EVENTS_PER_AGENT_CAP + 50; i++) {
        store.addEvent({
          id: `evt_${i}`,
          agentAddress,
          eventType: 'credit',
          amount: 1,
          reason: `Event ${i}`,
          timestamp: new Date().toISOString(),
        });
      }

      const events = store.getEvents(agentAddress);
      expect(events.length).toBe(MAX_EVENTS_PER_AGENT_CAP);
      // Oldest 50 events should have been shifted out
      expect(events[0].reason).toBe('Event 50');
      expect(events[events.length - 1].reason).toBe(`Event ${MAX_EVENTS_PER_AGENT_CAP + 49}`);
    });
  });
});
