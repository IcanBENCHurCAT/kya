import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import { app } from "../src/app.js";
import screeningApp from "../src/routes/screening.js";
import { parseOFACCSV, type SanctionedEntry } from "../src/services/ofac.js";
import { screenSanctions } from "../src/services/screening.js";
import {
  getActiveWatchlist,
  setActiveWatchlist,
  resetActiveWatchlist,
  getState,
  initializeWatchlist,
  refreshWatchlists,
  startWatchlistRefreshScheduler,
  stopWatchlistRefreshScheduler,
} from "../src/services/watchlist-updater.js";
import { resetX402Receipts } from "../src/middleware/x402.js";
import { clearAuditLog } from "../src/services/audit.js";

describe("Node.js Watchlist Singleton & Treasury Crypto Screening (#314 & #315)", () => {
  const sanctionedAlgoWallet =
    "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";
  const cleanAlgoWallet =
    "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E";

  beforeEach(() => {
    resetActiveWatchlist();
    stopWatchlistRefreshScheduler();
    resetX402Receipts();
    clearAuditLog();
  });

  afterEach(() => {
    stopWatchlistRefreshScheduler();
    resetActiveWatchlist();
    vi.restoreAllMocks();
  });

  it("should populate module-level singleton via initializeWatchlist and keep caller registry in sync", async () => {
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined as any);
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "statSync").mockImplementation(() => {
      throw new Error("skip stat");
    });
    vi.spyOn(globalThis, "fetch").mockRejectedValue(new Error("Offline"));

    const callerRegistry: Record<string, SanctionedEntry[]> = {};
    const initialized = await initializeWatchlist(callerRegistry, false);

    expect(initialized).toBe(getActiveWatchlist());
    expect(initialized["OFAC-SDN"]?.length).toBeGreaterThan(0);
    expect(callerRegistry["OFAC-SDN"]).toEqual(initialized["OFAC-SDN"]);

    const state = getState();
    expect(state.totalEntries).toBe(initialized["OFAC-SDN"].length);
    // Should store full ISO timestamp
    expect(state.lastUpdate).toMatch(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}/);
  });

  it("should start and stop refresh scheduler with .unref() so Node/Vitest never hangs", () => {
    const unrefSpy = vi.fn();
    const fakeTimer = { unref: unrefSpy } as unknown as ReturnType<typeof setInterval>;
    const setIntervalSpy = vi
      .spyOn(globalThis, "setInterval")
      .mockReturnValue(fakeTimer);
    const clearIntervalSpy = vi.spyOn(globalThis, "clearInterval");

    const timer = startWatchlistRefreshScheduler(60_000);
    expect(timer).toBe(fakeTimer);
    expect(setIntervalSpy).toHaveBeenCalledWith(expect.any(Function), 60_000);
    expect(unrefSpy).toHaveBeenCalledTimes(1);

    stopWatchlistRefreshScheduler();
    expect(clearIntervalSpy).toHaveBeenCalledWith(fakeTimer);
  });

  it("should screen against singleton watchlist on Node.js runtime without c.env and catch Treasury digital currency addresses", async () => {
    const treasuryFixture = `36694,"LAZARUS GROUP",-0-,"CYBER2",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"Digital Currency Address - ALGO ${sanctionedAlgoWallet}; a.k.a. 'HIDDEN COBRA';"`;
    const parsed = parseOFACCSV(treasuryFixture);
    expect(parsed).toHaveLength(1);

    setActiveWatchlist({ "OFAC-SDN": parsed }, new Date().toISOString());

    // Direct screening engine check with <chain>: prefix in nationalIds
    const directPrefixed = screenSanctions(
      sanctionedAlgoWallet,
      undefined,
      {
        "OFAC-SDN": [
          {
            id: "prefixed-only",
            name: "PREFIXED SANCTION",
            type: "entity",
            source: "OFAC-SDN",
            program: "CYBER2",
            addresses: [],
            aliases: [],
            nationalities: [],
            nationalIds: [`algo:${sanctionedAlgoWallet}`],
            birthdates: [],
            lastUpdated: new Date().toISOString(),
          },
        ],
      },
    );
    expect(directPrefixed.match).toBe(true);
    expect(directPrefixed.status).toBe("POTENTIAL_MATCH");
    expect(directPrefixed.confidence).toBe(1.0);
    expect(directPrefixed.matchedEntries[0].matchField).toBe("nationalId");

    // GET /watchlist without c.env reads singleton
    const wlRes = await screeningApp.request("/watchlist");
    expect(wlRes.status).toBe(200);
    const wlJson = await wlRes.json();
    expect(wlJson.totalLists).toBe(1);
    expect(wlJson.listBreakdown["OFAC-SDN"]).toBe(1);

    // POST /api/v1/screen via main app (Node.js runtime, no c.env) catches sanctioned wallet
    const screenHitRes = await app.request("/api/v1/screen", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_singleton_hit_001",
      },
      body: JSON.stringify({ address: sanctionedAlgoWallet }),
    });
    expect(screenHitRes.status).toBe(200);
    const screenHitJson = await screenHitRes.json();
    expect(screenHitJson.result.match).toBe(true);
    expect(screenHitJson.result.status).toBe("POTENTIAL_MATCH");
    expect(screenHitJson.result.confidence).toBe(1.0);
    expect(screenHitJson.screeningResult.recommendation).toBe("ESCALATE");

    // POST /api/v1/screen via main app passes clean wallet
    const screenCleanRes = await app.request("/api/v1/screen", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_singleton_clean_002",
      },
      body: JSON.stringify({ address: cleanAlgoWallet }),
    });
    expect(screenCleanRes.status).toBe(200);
    const screenCleanJson = await screenCleanRes.json();
    expect(screenCleanJson.result.match).toBe(false);
    expect(screenCleanJson.result.status).toBe("NO_MATCH_FOUND");

    // POST /screen/bulk without c.env screens against singleton
    const bulkRes = await screeningApp.request("/screen/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        targets: [
          { address: sanctionedAlgoWallet },
          { address: cleanAlgoWallet },
        ],
      }),
    });
    expect(bulkRes.status).toBe(200);
    const bulkJson = await bulkRes.json();
    expect(bulkJson.summary.potentialMatch).toBe(1);
    expect(bulkJson.summary.noMatchFound).toBe(1);
  });

  it("should update activeWatchlist when POST /watchlist/refresh runs without c.env", async () => {
    const refreshedTreasury = `41000,"REFRESHED WALLET ENTITY",-0-,"SDGT",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"Digital Currency Address - ALGO ${sanctionedAlgoWallet};"`;
    vi.spyOn(fs, "mkdirSync").mockImplementation(() => undefined as any);
    vi.spyOn(fs, "writeFileSync").mockImplementation(() => undefined);
    vi.spyOn(fs, "statSync").mockImplementation(() => {
      throw new Error("skip stat");
    });
    vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
      const u = String(url);
      if (u.endsWith("sdn.csv")) {
        return new Response(refreshedTreasury, { status: 200 });
      }
      return new Response("Not found", { status: 404 });
    });

    const refreshRes = await screeningApp.request("/watchlist/refresh", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ force: true }),
    });
    expect(refreshRes.status).toBe(200);
    const refreshJson = await refreshRes.json();
    expect(refreshJson.totalEntries).toBe(1);

    expect(getActiveWatchlist()["OFAC-SDN"]).toHaveLength(1);
    expect(getActiveWatchlist()["OFAC-SDN"][0].id).toBe("41000");

    // Subsequent screen without c.env sees newly refreshed entry
    const screenRes = await screeningApp.request("/screen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: sanctionedAlgoWallet }),
    });
    expect(screenRes.status).toBe(200);
    const screenJson = await screenRes.json();
    expect(screenJson.result.match).toBe(true);
    expect(screenJson.result.matchedEntries[0].sanctionedId).toBe("41000");

    // Verify refreshWatchlists default argument uses activeWatchlist
    const updatedDefault = await refreshWatchlists();
    expect(updatedDefault?.["OFAC-SDN"]?.[0].id).toBe("41000");
  });

  it("should return HTTP 503 on /health and /api/v1/health when watchlist is empty or stale without mocks on watchlist-updater", async () => {
    // Prevent getSummary() from loading disk cache so empty state is preserved
    vi.spyOn(fs, "existsSync").mockReturnValue(false);
    resetActiveWatchlist();

    const emptyRoot = await app.request("/health");
    expect(emptyRoot.status).toBe(503);
    const emptyRootJson = await emptyRoot.json();
    expect(emptyRootJson.status).toBe("degraded");
    expect(emptyRootJson.checks.watchlist.ok).toBe(false);
    expect(emptyRootJson.checks.watchlist.loaded).toBe(false);

    const emptyApi = await app.request("/api/v1/health");
    expect(emptyApi.status).toBe(503);

    // Now populate stale watchlist (>48h)
    const staleIso = new Date(Date.now() - 50 * 60 * 60 * 1000).toISOString();
    setActiveWatchlist(
      {
        "OFAC-SDN": [
          {
            id: "1",
            name: "STALE ENTRY",
            type: "entity",
            source: "OFAC-SDN",
            program: "SDN",
            addresses: [],
            aliases: [],
            nationalities: [],
            nationalIds: [],
            birthdates: [],
            lastUpdated: staleIso,
          },
        ],
      },
      staleIso,
    );

    const staleRoot = await app.request("/health");
    expect(staleRoot.status).toBe(503);
    const staleRootJson = await staleRoot.json();
    expect(staleRootJson.status).toBe("degraded");
    expect(staleRootJson.checks.watchlist.ok).toBe(false);
    expect(staleRootJson.checks.watchlist.stale).toBe(true);
    expect(staleRootJson.checks.watchlist.ageHours).toBeGreaterThan(48);

    const staleApi = await app.request("/api/v1/health");
    expect(staleApi.status).toBe(503);
  });
});
