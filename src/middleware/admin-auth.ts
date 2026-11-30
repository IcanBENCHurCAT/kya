import { createHash, timingSafeEqual } from "node:crypto";
import type { MiddlewareHandler } from "hono";

function sha256Digest(value: string): Buffer {
  return createHash("sha256").update(value, "utf8").digest();
}

/**
 * Constant-time token comparison using SHA-256 digests and crypto.timingSafeEqual
 * so token length differences never leak via early return or timing side-channels.
 */
export function constantTimeTokenMatch(provided: string, expected: string): boolean {
  if (!provided || !expected || typeof provided !== "string" || typeof expected !== "string") {
    return false;
  }
  const providedDigest = sha256Digest(provided);
  const expectedDigest = sha256Digest(expected);
  return timingSafeEqual(providedDigest, expectedDigest);
}

/**
 * Extract Bearer token from an HTTP Authorization header.
 */
export function extractBearerToken(authHeader: string | undefined): string | null {
  if (!authHeader || typeof authHeader !== "string") {
    return null;
  }
  const match = /^Bearer\s+(.+)$/i.exec(authHeader.trim());
  if (!match) {
    return null;
  }
  const token = match[1].trim();
  return token.length > 0 ? token : null;
}

/**
 * Validate a service-to-service API key from an Authorization Bearer header
 * against KYA_API_KEY (or an explicit expectedKey override) in constant time.
 */
export function hasValidServiceApiKey(
  authHeader: string | undefined,
  expectedKey: string | undefined = process.env.KYA_API_KEY,
): boolean {
  const configured = typeof expectedKey === "string" ? expectedKey.trim() : "";
  if (!configured) {
    return false;
  }
  const token = extractBearerToken(authHeader);
  if (!token) {
    return false;
  }
  return constantTimeTokenMatch(token, configured);
}

export interface AdminAuthOptions {
  adminKey?: string;
  serviceKey?: string;
}

/**
 * Middleware enforcing Bearer token auth against KYA_ADMIN_API_KEY or KYA_API_KEY.
 * - Fails closed with HTTP 503 if neither key env var is configured.
 * - Returns HTTP 401 if the Authorization Bearer token is missing or invalid.
 */
export function requireAdminAuth(options: AdminAuthOptions = {}): MiddlewareHandler {
  return async (c, next) => {
    const adminKey = (options.adminKey ?? process.env.KYA_ADMIN_API_KEY ?? "").trim();
    const serviceKey = (options.serviceKey ?? process.env.KYA_API_KEY ?? "").trim();

    if (!adminKey && !serviceKey) {
      return c.json(
        {
          error: "Service Unavailable",
          message: "Admin authentication is not configured.",
        },
        503,
      );
    }

    const authHeader = c.req.header("Authorization") || c.req.header("authorization");
    const token = extractBearerToken(authHeader);

    if (!token) {
      return c.json(
        {
          error: "Unauthorized",
          message: "Valid Bearer admin or service API key is required.",
        },
        401,
      );
    }

    const matchedAdmin = adminKey ? constantTimeTokenMatch(token, adminKey) : false;
    const matchedService = serviceKey ? constantTimeTokenMatch(token, serviceKey) : false;

    if (!matchedAdmin && !matchedService) {
      return c.json(
        {
          error: "Unauthorized",
          message: "Invalid admin or service API key.",
        },
        401,
      );
    }

    c.header("X-Auth-Mode", matchedAdmin ? "admin-api-key" : "service-api-key");
    return await next();
  };
}
