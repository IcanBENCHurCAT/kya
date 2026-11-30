import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { checkHealth } from '../src/services/health.js';
import * as watchlistUpdater from '../src/services/watchlist-updater.js';
import { app } from '../src/app.js';

// Mock the dependencies
vi.mock('../src/services/watchlist-updater.js', () => ({
  getState: vi.fn(),
  getSummary: vi.fn(),
}));

describe('Health Checks', () => {
  let originalFetch: typeof fetch;
  const mockFetch = vi.fn();

  beforeEach(() => {
    vi.resetAllMocks();
    originalFetch = global.fetch;
    global.fetch = mockFetch as any;

    // Set standard env variables
    process.env.SUPABASE_URL = 'http://mock-supabase.local';
    process.env.SUPABASE_SERVICE_ROLE_KEY = 'mock-key';
    process.env.ALGORAND_NETWORK_URL = 'http://mock-algorand.local';
  });

  afterEach(() => {
    global.fetch = originalFetch;
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;
    delete process.env.ALGORAND_NETWORK_URL;
  });

  it('should return healthy when all probes pass', async () => {
    // Mock Supabase passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as any);

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

    const result = await checkHealth();

    expect(result.status).toBe('healthy');
    expect(result.checks.supabase.ok).toBe(true);
    expect(result.checks.watchlist.ok).toBe(true);
    expect(result.checks.algorand.ok).toBe(true);
  });

  it('should report unconfigured for Supabase when env vars are missing', async () => {
    delete process.env.SUPABASE_URL;
    delete process.env.SUPABASE_SERVICE_ROLE_KEY;

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

    const result = await checkHealth();

    // It's still healthy, just unconfigured
    expect(result.status).toBe('healthy');
    expect(result.checks.supabase.ok).toBe(true);
    expect(result.checks.supabase.detail).toBe('unconfigured');
  });

  it('should return degraded when Supabase probe fails', async () => {
    // Mock Supabase failing
    mockFetch.mockResolvedValueOnce({ ok: false, status: 500 } as any);

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

    const result = await checkHealth();

    expect(result.status).toBe('degraded');
    expect(result.checks.supabase.ok).toBe(false);
    expect(result.checks.supabase.detail).toBe('HTTP 500');
  });

  it('should return degraded when Watchlist probe fails', async () => {
    // Mock Supabase passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as any);

    // Mock Watchlist failing (0 entries)
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 0,
      lastUpdate: '',
      lastUpdateSource: '',
      version: '',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 0,
      lastUpdated: '',
      name: '',
      version: '',
      source: '',
      cached: false,
    });

    // Mock Algorand passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

    const result = await checkHealth();

    expect(result.status).toBe('degraded');
    expect(result.checks.watchlist.ok).toBe(false);
  });

  it('should return degraded when Algorand probe fails', async () => {
    // Mock Supabase passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as any);

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand failing
    mockFetch.mockResolvedValueOnce({ ok: false, status: 503 } as any);

    const result = await checkHealth();

    expect(result.status).toBe('degraded');
    expect(result.checks.algorand.ok).toBe(false);
    expect(result.checks.algorand.detail).toBe('HTTP 503');
  });

  it('should return degraded when fetch times out (AbortError)', async () => {
    // Mock Supabase throwing AbortError
    const abortError = new Error('abort');
    abortError.name = 'AbortError';
    mockFetch.mockRejectedValueOnce(abortError);

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand passing
    mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

    const result = await checkHealth();

    expect(result.status).toBe('degraded');
    expect(result.checks.supabase.ok).toBe(false);
    expect(result.checks.supabase.detail).toBe('timeout');
  });

  it('should sanitize probe exception details to probe_failed and avoid leaking sensitive internal network info', async () => {
    // Mock Supabase throwing an error with sensitive internal connection details
    const sensitiveError = new Error('connect ECONNREFUSED 10.0.1.5:5432 secret_token=xyz');
    mockFetch.mockRejectedValueOnce(sensitiveError);

    // Mock Watchlist passing
    const freshTimestamp = new Date().toISOString();
    vi.mocked(watchlistUpdater.getState).mockReturnValue({
      totalEntries: 100,
      lastUpdate: freshTimestamp,
      lastUpdateSource: 'mock',
      version: '1',
      running: false,
    });
    vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
      totalEntries: 100,
      lastUpdated: freshTimestamp,
      name: 'mock',
      version: '1',
      source: 'mock',
      cached: true,
    });

    // Mock Algorand throwing a generic network error
    mockFetch.mockRejectedValueOnce(new Error('getaddrinfo ENOTFOUND internal-node.local'));

    const result = await checkHealth();

    expect(result.status).toBe('degraded');
    expect(result.checks.supabase.ok).toBe(false);
    expect(result.checks.supabase.detail).toBe('probe_failed');
    expect(result.checks.supabase.detail).not.toContain('10.0.1.5');
    expect(result.checks.supabase.detail).not.toContain('secret_token');

    expect(result.checks.algorand.ok).toBe(false);
    expect(result.checks.algorand.detail).toBe('probe_failed');
    expect(result.checks.algorand.detail).not.toContain('internal-node.local');
  });

  describe('Integration with Hono endpoints', () => {
    it('should return 200 for /health when healthy', async () => {
      // Mock Supabase passing
      mockFetch.mockResolvedValueOnce({ ok: true, status: 200 } as any);

      // Mock Watchlist passing
      const freshTimestamp = new Date().toISOString();
      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 100,
        lastUpdate: freshTimestamp,
        lastUpdateSource: 'mock',
        version: '1',
        running: false,
      });
      vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
        totalEntries: 100,
        lastUpdated: freshTimestamp,
        name: 'mock',
        version: '1',
        source: 'mock',
        cached: true,
      });

      // Mock Algorand passing
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

      const res = await app.request('/health');
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.status).toBe('healthy');
    });

    it('should return 503 for /api/v1/health when degraded', async () => {
      // Mock Supabase failing
      mockFetch.mockResolvedValueOnce({ ok: false, status: 500 } as any);

      // Mock Watchlist passing
      const freshTimestamp = new Date().toISOString();
      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 100,
        lastUpdate: freshTimestamp,
        lastUpdateSource: 'mock',
        version: '1',
        running: false,
      });
      vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
        totalEntries: 100,
        lastUpdated: freshTimestamp,
        name: 'mock',
        version: '1',
        source: 'mock',
        cached: true,
      });

      // Mock Algorand passing
      mockFetch.mockResolvedValueOnce({ ok: true, status: 204 } as any);

      const res = await app.request('/api/v1/health');
      expect(res.status).toBe(503);
      const data = await res.json();
      expect(data.status).toBe('degraded');
    });

    it('should return 503 for /health and /api/v1/health when watchlist is stale (>48h)', async () => {
      const staleIso = new Date(Date.now() - 49 * 60 * 60 * 1000).toISOString();
      mockFetch.mockResolvedValue({ ok: true, status: 200 } as any);

      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 100,
        lastUpdate: staleIso,
        lastUpdateSource: 'mock',
        version: '1',
        running: false,
      });

      const res1 = await app.request('/health');
      expect(res1.status).toBe(503);
      const data1 = await res1.json();
      expect(data1.status).toBe('degraded');
      expect(data1.checks.watchlist.ok).toBe(false);
      expect(data1.checks.watchlist.stale).toBe(true);
      expect(data1.checks.watchlist.ageHours).toBeGreaterThan(48);

      const res2 = await app.request('/api/v1/health');
      expect(res2.status).toBe(503);
      const data2 = await res2.json();
      expect(data2.status).toBe('degraded');
      expect(data2.checks.watchlist.stale).toBe(true);
    });

    it('should return 503 for /health and /api/v1/health when watchlist is empty', async () => {
      mockFetch.mockResolvedValue({ ok: true, status: 200 } as any);

      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 0,
        lastUpdate: '',
        lastUpdateSource: '',
        version: '',
        running: false,
      });
      vi.mocked(watchlistUpdater.getSummary).mockReturnValue({
        totalEntries: 0,
        lastUpdated: 'N/A',
        name: 'OFAC-SDN',
        version: '0.0.0',
        source: 'treasury.gov/ofac',
        cached: false,
      });

      const res1 = await app.request('/health');
      expect(res1.status).toBe(503);
      const data1 = await res1.json();
      expect(data1.status).toBe('degraded');
      expect(data1.checks.watchlist.ok).toBe(false);
      expect(data1.checks.watchlist.loaded).toBe(false);

      const res2 = await app.request('/api/v1/health');
      expect(res2.status).toBe(503);
    });

    it('should treat today YYYY-MM-DD lastUpdate as fresh and 3+ days ago YYYY-MM-DD as stale', async () => {
      const todayDate = new Date().toISOString().split('T')[0];
      mockFetch.mockResolvedValue({ ok: true, status: 200 } as any);

      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 50,
        lastUpdate: todayDate,
        lastUpdateSource: 'mock',
        version: todayDate,
        running: false,
      });

      const freshResult = await checkHealth();
      expect(freshResult.status).toBe('healthy');
      expect(freshResult.checks.watchlist.ok).toBe(true);
      expect(freshResult.checks.watchlist.stale).toBe(false);

      const fourDaysAgo = new Date(Date.now() - 4 * 24 * 60 * 60 * 1000).toISOString().split('T')[0];
      vi.mocked(watchlistUpdater.getState).mockReturnValue({
        totalEntries: 50,
        lastUpdate: fourDaysAgo,
        lastUpdateSource: 'mock',
        version: fourDaysAgo,
        running: false,
      });

      const staleResult = await checkHealth();
      expect(staleResult.status).toBe('degraded');
      expect(staleResult.checks.watchlist.ok).toBe(false);
      expect(staleResult.checks.watchlist.stale).toBe(true);
    });
  });
});
