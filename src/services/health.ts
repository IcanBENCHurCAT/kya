import { getState, getSummary } from './watchlist-updater.js';

export interface HealthCheckResult {
  status: 'healthy' | 'degraded';
  timestamp: string;
  checks: {
    supabase: {
      ok: boolean;
      latencyMs?: number;
      detail?: string;
    };
    watchlist: {
      ok: boolean;
      loaded: boolean;
      stale?: boolean;
      ageHours?: number;
      lastUpdate?: string;
      totalEntries: number;
    };
    algorand: {
      ok: boolean;
      latencyMs?: number;
      detail?: string;
    };
  };
}

const DEFAULT_MAX_WATCHLIST_AGE_HOURS = 48;

function getMaxWatchlistAgeHours(): number {
  const raw = Number(process.env.WATCHLIST_MAX_AGE_HOURS || DEFAULT_MAX_WATCHLIST_AGE_HOURS);
  return Number.isFinite(raw) && raw > 0 ? raw : DEFAULT_MAX_WATCHLIST_AGE_HOURS;
}

function computeWatchlistAgeHours(lastUpdate: string | undefined): number | undefined {
  if (!lastUpdate || lastUpdate === 'N/A') return undefined;
  const trimmed = lastUpdate.trim();
  if (!trimmed) return undefined;
  const parsedMs = /^\d{4}-\d{2}-\d{2}$/.test(trimmed)
    ? Date.parse(`${trimmed}T23:59:59.999Z`)
    : Date.parse(trimmed);
  if (Number.isNaN(parsedMs)) return undefined;
  const ageMs = Math.max(0, Date.now() - parsedMs);
  return Math.round((ageMs / (1000 * 60 * 60)) * 100) / 100;
}

/**
 * Executes a fetch request with a timeout using AbortController.
 */
async function fetchWithTimeout(resource: RequestInfo | URL, options: RequestInit & { timeout?: number } = {}) {
  const { timeout = 3000 } = options;
  const controller = new AbortController();
  const id = setTimeout(() => controller.abort(), timeout);

  const response = await fetch(resource, {
    ...options,
    signal: controller.signal
  });
  clearTimeout(id);

  return response;
}

/**
 * Runs all health diagnostics and returns the combined status.
 */
export async function checkHealth(): Promise<HealthCheckResult> {
  const result: HealthCheckResult = {
    status: 'healthy',
    timestamp: new Date().toISOString(),
    checks: {
      supabase: { ok: true },
      watchlist: { ok: true, loaded: false, totalEntries: 0 },
      algorand: { ok: true },
    }
  };

  let isDegraded = false;

  const dbUrl = process.env.SUPABASE_URL || "";
  const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
  const algoUrl = process.env.ALGORAND_NETWORK_URL || "https://mainnet-api.algonode.cloud";

  // Run probes concurrently
  const [supabaseCheck, watchlistCheck, algorandCheck] = await Promise.all([
    // 1. Probe Supabase connectivity
    (async () => {
      if (!dbUrl || !serviceRoleKey) {
        return { ok: true, detail: "unconfigured" };
      }
      const start = Date.now();
      try {
        const res = await fetchWithTimeout(`${dbUrl}/rest/v1/`, {
          headers: {
            'apikey': serviceRoleKey,
            'Authorization': `Bearer ${serviceRoleKey}`
          },
          timeout: 3000
        });
        const latencyMs = Date.now() - start;

        if (!res.ok) {
          return { ok: false, latencyMs, detail: `HTTP ${res.status}` };
        }
        return { ok: true, latencyMs };
      } catch (err: any) {
        // Security: Return generic 'probe_failed' to prevent leaking internal database URLs, credentials, hostnames, or system error messages
        return {
          ok: false,
          detail: err.name === 'AbortError' ? 'timeout' : 'probe_failed'
        };
      }
    })(),

    // 2. Probe Watchlist state
    // Performance optimization: Read in-memory watchlist state directly from getState() / getSummary(),
    // eliminating redundant filesystem stat calls during healthcheck probes.
    (async () => {
      try {
        const state = getState();
        let entries = state.totalEntries;
        let lastUpdate = state.lastUpdate;

        if (entries === 0) {
          const summary = getSummary();
          entries = summary.totalEntries;
          lastUpdate = summary.lastUpdated;
        }

        const isLoaded = entries > 0;
        const ageHours = isLoaded ? computeWatchlistAgeHours(lastUpdate) : undefined;
        const maxAgeHours = getMaxWatchlistAgeHours();
        const isStale = isLoaded ? (ageHours === undefined || ageHours > maxAgeHours) : false;

        return {
          ok: isLoaded && !isStale,
          loaded: isLoaded,
          stale: isStale,
          ...(ageHours !== undefined ? { ageHours } : {}),
          lastUpdate: lastUpdate && lastUpdate !== 'N/A' ? lastUpdate : undefined,
          totalEntries: entries,
        };
      } catch (err: any) {
        return { ok: false, loaded: false, stale: false, totalEntries: 0 };
      }
    })(),

    // 3. Probe Algorand API reachability
    (async () => {
      const start = Date.now();
      try {
        const res = await fetchWithTimeout(`${algoUrl}/health`, {
          method: 'GET',
          timeout: 3000
        });
        const latencyMs = Date.now() - start;

        if (res.status >= 200 && res.status < 300) {
          return { ok: true, latencyMs };
        }
        return { ok: false, latencyMs, detail: `HTTP ${res.status}` };
      } catch (err: any) {
        // Security: Return generic 'probe_failed' to prevent leaking internal service URLs, hostnames, or system error messages
        return {
          ok: false,
          detail: err.name === 'AbortError' ? 'timeout' : 'probe_failed'
        };
      }
    })()
  ]);

  result.checks.supabase = supabaseCheck;
  result.checks.watchlist = watchlistCheck;
  result.checks.algorand = algorandCheck;

  if (!supabaseCheck.ok || !watchlistCheck.ok || !algorandCheck.ok) {
    isDegraded = true;
  }

  if (isDegraded) {
    result.status = 'degraded';
  }

  return result;
}
