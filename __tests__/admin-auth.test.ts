import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { Hono } from "hono";
import { app } from "../src/app.js";
import {
  constantTimeTokenMatch,
  hasValidServiceApiKey,
  requireAdminAuth,
} from "../src/middleware/admin-auth.js";
import { resetX402Receipts } from "../src/middleware/x402.js";
import * as watchlistUpdater from "../src/services/watchlist-updater.js";
import { buildDefaultData } from "../src/services/ofac.js";

describe("Admin Auth Middleware & Protected Endpoints (#316)", () => {
  const validAddress =
    "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E";
  const origAdminKey = process.env.KYA_ADMIN_API_KEY;
  const origServiceKey = process.env.KYA_API_KEY;

  beforeEach(() => {
    resetX402Receipts();
    delete process.env.KYA_ADMIN_API_KEY;
    delete process.env.KYA_API_KEY;
  });

  afterEach(() => {
    if (origAdminKey === undefined) delete process.env.KYA_ADMIN_API_KEY;
    else process.env.KYA_ADMIN_API_KEY = origAdminKey;

    if (origServiceKey === undefined) delete process.env.KYA_API_KEY;
    else process.env.KYA_API_KEY = origServiceKey;

    vi.restoreAllMocks();
  });

  describe("constantTimeTokenMatch & hasValidServiceApiKey", () => {
    it("should match identical tokens in constant time and reject mismatches or different lengths", () => {
      expect(constantTimeTokenMatch("abc123", "abc123")).toBe(true);
      expect(constantTimeTokenMatch("abc123", "abc124")).toBe(false);
      expect(constantTimeTokenMatch("short", "much-longer-token")).toBe(false);
      expect(constantTimeTokenMatch("", "abc")).toBe(false);
      expect(constantTimeTokenMatch("abc", "")).toBe(false);
    });

    it("should validate Bearer header against KYA_API_KEY", () => {
      expect(hasValidServiceApiKey("Bearer svc-secret", "svc-secret")).toBe(true);
      expect(hasValidServiceApiKey("bearer svc-secret", "svc-secret")).toBe(true);
      expect(hasValidServiceApiKey("Bearer wrong", "svc-secret")).toBe(false);
      expect(hasValidServiceApiKey("Basic svc-secret", "svc-secret")).toBe(false);
      expect(hasValidServiceApiKey("Bearer svc-secret", "")).toBe(false);
      expect(hasValidServiceApiKey(undefined, "svc-secret")).toBe(false);
    });
  });

  describe("requireAdminAuth middleware", () => {
    it("should fail closed with HTTP 503 when neither KYA_ADMIN_API_KEY nor KYA_API_KEY is configured", async () => {
      const testApp = new Hono();
      testApp.use("/admin/*", requireAdminAuth());
      testApp.get("/admin/check", (c) => c.json({ ok: true }));

      const res = await testApp.request("/admin/check", {
        headers: { Authorization: "Bearer anything" },
      });
      expect(res.status).toBe(503);
    });

    it("should return HTTP 401 when Bearer token is missing or invalid", async () => {
      process.env.KYA_ADMIN_API_KEY = "admin-secret";
      const testApp = new Hono();
      testApp.use("/admin/*", requireAdminAuth());
      testApp.get("/admin/check", (c) => c.json({ ok: true }));

      const missingRes = await testApp.request("/admin/check");
      expect(missingRes.status).toBe(401);

      const wrongRes = await testApp.request("/admin/check", {
        headers: { Authorization: "Bearer wrong-secret" },
      });
      expect(wrongRes.status).toBe(401);
    });

    it("should allow valid KYA_ADMIN_API_KEY or KYA_API_KEY", async () => {
      process.env.KYA_ADMIN_API_KEY = "admin-secret";
      process.env.KYA_API_KEY = "service-secret";
      const testApp = new Hono();
      testApp.use("/admin/*", requireAdminAuth());
      testApp.get("/admin/check", (c) => c.json({ ok: true }));

      const adminRes = await testApp.request("/admin/check", {
        headers: { Authorization: "Bearer admin-secret" },
      });
      expect(adminRes.status).toBe(200);
      expect(adminRes.headers.get("X-Auth-Mode")).toBe("admin-api-key");

      const svcRes = await testApp.request("/admin/check", {
        headers: { Authorization: "Bearer service-secret" },
      });
      expect(svcRes.status).toBe(200);
      expect(svcRes.headers.get("X-Auth-Mode")).toBe("service-api-key");
    });
  });

  describe("Main app admin endpoint lockdown", () => {
    const adminRoutes: Array<{
      method: "GET" | "POST";
      path: string;
      body?: Record<string, unknown>;
    }> = [
      {
        method: "POST",
        path: "/api/v1/karma/event",
        body: {
          agentAddress: validAddress,
          eventType: "credit",
          amount: 10,
          reason: "Admin test",
        },
      },
      {
        method: "POST",
        path: "/api/v1/event",
        body: {
          agentAddress: validAddress,
          eventType: "credit",
          amount: 10,
          reason: "Admin alias test",
        },
      },
      {
        method: "POST",
        path: "/api/v1/register",
        body: { address: validAddress, ownerName: "Alice" },
      },
      {
        method: "POST",
        path: "/api/v1/watchlist/refresh",
        body: { force: false },
      },
      { method: "GET", path: "/api/v1/audit" },
      { method: "GET", path: "/api/v1/audit/summary" },
    ];

    it("should return HTTP 503 on all admin routes when neither key is configured even with valid X-Payment", async () => {
      for (let i = 0; i < adminRoutes.length; i++) {
        const r = adminRoutes[i];
        const res = await app.request(r.path, {
          method: r.method,
          headers: {
            ...(r.body ? { "Content-Type": "application/json" } : {}),
            "X-Payment": `tx_admin_503_${i}`,
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(res.status, `${r.method} ${r.path} should fail closed with 503`).toBe(503);
      }
    });

    it("should return HTTP 401 on all admin routes even with valid X-Payment when Bearer token is missing or invalid", async () => {
      process.env.KYA_ADMIN_API_KEY = "real-admin-key";

      for (let i = 0; i < adminRoutes.length; i++) {
        const r = adminRoutes[i];
        const missingRes = await app.request(r.path, {
          method: r.method,
          headers: {
            ...(r.body ? { "Content-Type": "application/json" } : {}),
            "X-Payment": `tx_admin_401_missing_${i}`,
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(missingRes.status, `${r.method} ${r.path} missing Bearer -> 401`).toBe(401);

        const wrongRes = await app.request(r.path, {
          method: r.method,
          headers: {
            ...(r.body ? { "Content-Type": "application/json" } : {}),
            "X-Payment": `tx_admin_401_wrong_${i}`,
            Authorization: "Bearer wrong-admin-key",
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(wrongRes.status, `${r.method} ${r.path} wrong Bearer -> 401`).toBe(401);
      }
    });

    it("should return HTTP 200 on all admin routes with valid KYA_ADMIN_API_KEY + X-Payment", async () => {
      process.env.KYA_ADMIN_API_KEY = "real-admin-key";
      vi.spyOn(watchlistUpdater, "refreshWatchlists").mockResolvedValue({
        "OFAC-SDN": buildDefaultData(),
      });

      for (let i = 0; i < adminRoutes.length; i++) {
        const r = adminRoutes[i];
        const res = await app.request(r.path, {
          method: r.method,
          headers: {
            ...(r.body ? { "Content-Type": "application/json" } : {}),
            "X-Payment": `tx_admin_200_${i}`,
            Authorization: "Bearer real-admin-key",
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(res.status, `${r.method} ${r.path} valid admin Bearer -> 200`).toBe(200);
      }
    });

    it("should allow service-to-service KYA_API_KEY on admin routes without X-Payment", async () => {
      process.env.KYA_API_KEY = "algo-bounty-service-key";
      vi.spyOn(watchlistUpdater, "refreshWatchlists").mockResolvedValue({
        "OFAC-SDN": buildDefaultData(),
      });

      for (let i = 0; i < adminRoutes.length; i++) {
        const r = adminRoutes[i];
        const res = await app.request(r.path, {
          method: r.method,
          headers: {
            ...(r.body ? { "Content-Type": "application/json" } : {}),
            Authorization: "Bearer algo-bounty-service-key",
          },
          body: r.body ? JSON.stringify(r.body) : undefined,
        });
        expect(res.status, `${r.method} ${r.path} valid service key -> 200`).toBe(200);
        expect(res.headers.get("X-Auth-Mode")).toBe("service-api-key");
      }
    });
  });
});
