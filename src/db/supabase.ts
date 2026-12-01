import { createClient, type SupabaseClient } from '@supabase/supabase-js';

/**
 * Check whether the current process is running inside a unit test runner.
 */
export function isTestEnvironment(env: NodeJS.ProcessEnv = process.env): boolean {
  return env.NODE_ENV === 'test' || Boolean(env.VITEST);
}

/**
 * Create a Supabase client from explicit arguments or process environment variables.
 * Returns null if credentials are missing or use placeholder/invalid domains.
 */
export function createConfiguredSupabaseClient(
  supabaseUrl?: string,
  supabaseKey?: string,
): SupabaseClient | null {
  const url = supabaseUrl ?? process.env.SUPABASE_URL;
  const key =
    supabaseKey ?? (process.env.SUPABASE_SERVICE_ROLE_KEY || process.env.SUPABASE_KEY);

  if (!url || !key || url.includes('invalid') || url.includes('example.com')) {
    return null;
  }

  try {
    return createClient(url, key, {
      auth: { autoRefreshToken: false, persistSession: false },
    });
  } catch {
    return null;
  }
}

/**
 * Bound a Supabase PostgREST promise with a deterministic timeout so hung
 * network calls fail fast and can be logged/surfaced cleanly.
 */
export function withSupabaseTimeout<T>(
  promise: PromiseLike<T>,
  ms: number = 2000,
): Promise<T> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error('Supabase request timeout')), ms);
    Promise.resolve(promise)
      .then((res) => {
        clearTimeout(timer);
        resolve(res);
      })
      .catch((err) => {
        clearTimeout(timer);
        reject(err);
      });
  });
}

/**
 * Convert an ISO timestamp string or numeric epoch milliseconds to a finite integer epoch ms.
 */
export function toEpochMs(
  value?: string | number | null,
  fallbackMs: number = Date.now(),
): number {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return Math.trunc(value);
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsedNum = Number(trimmed);
      if (Number.isFinite(parsedNum)) {
        return Math.trunc(parsedNum);
      }
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return parsedDate;
    }
  }
  return fallbackMs;
}

/**
 * Normalize a database BIGINT epoch ms value (number or numeric string) or ISO string
 * into an ISO-8601 timestamp string.
 */
export function normalizeTimestampToIso(
  value: unknown,
  fallbackIso: string = new Date().toISOString(),
): string {
  if (typeof value === 'number' && Number.isFinite(value)) {
    return new Date(value).toISOString();
  }
  if (typeof value === 'string') {
    const trimmed = value.trim();
    if (/^\d+$/.test(trimmed)) {
      const parsedNum = Number(trimmed);
      if (Number.isFinite(parsedNum)) {
        return new Date(parsedNum).toISOString();
      }
    }
    const parsedDate = Date.parse(trimmed);
    if (Number.isFinite(parsedDate)) {
      return new Date(parsedDate).toISOString();
    }
  }
  return fallbackIso;
}

/**
 * Return true when a PostgREST error indicates `.single()` matched zero rows (PGRST116).
 */
export function isNotFoundError(
  error: { code?: string | null } | null | undefined,
): boolean {
  return error?.code === 'PGRST116';
}
