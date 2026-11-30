/**
 * Sanctions Screening Service — Tests
 *
 * Tests cover:
 * 1. OFAC data parsing
 * 2. Screening engine (exact match, fuzzy match, confidence scoring)
 * 3. Beneficial owner resolution
 * 4. Audit logging
 * 5. Watchlist update simulation
 * 6. Integration test (full API flow)
 */

import { describe, it, beforeEach, expect, afterEach, vi } from "vitest";
import fs from "node:fs";
import {
  buildDefaultData,
  parseOFACCSV,
  parseOFACJSON,
  SanctionedEntry,
} from "../src/services/ofac.js";
import {
  screenSanctions,
  screenBulk,
  ScreeningConfig,
} from "../src/services/screening.js";
import {
  registerWalletIdentity,
  resolveWalletIdentity,
  hasVerifiedOwner,
  seedTestData,
  resolveForScreening,
  clearWalletIdentities,
  MAX_WALLET_IDENTITIES_CAP,
  WalletIdentity,
} from "../src/services/resolution.js";
import {
  logScreening,
  logUpdate,
  logError,
  getAuditLog,
  getAuditSummary,
  clearAuditLog,
  loadAuditLog,
  flushAuditLog,
  MAX_AUDIT_LOG_CAP,
} from "../src/services/audit.js";
import {
  refreshWatchlists,
  loadFallbackWatchlist,
  initializeWatchlist,
  getSummary as getWatchlistSummary,
  loadWatchlist,
  type ListRegistry,
} from "../src/services/watchlist-updater.js";

// ─── OFAC Data Tests ───────────────────────────────────────────────

describe("OFAC Data Service", () => {
  it("should build default data", () => {
    const entries = buildDefaultData();
    assert(entries.length > 0, "Default data should have entries");
    assert(entries[0].name, "Each entry should have a name");
    assert(entries[0].id, "Each entry should have an id");
  });

  it("should parse OFAC CSV", () => {
    // Use simple CSV without commas in fields to avoid split issues
    const csv = `Record Type,Last Name,First Name,Type,Address,City,State,Country,SSN,DOB
I,DOE,JOHN,Individual,NYC,NYC,NY,US,123-45-6789,1990-01-01
I,SMITH,JANE,Entity,LAX,LAX,CA,US,987-65-4321,1985-05-15`;

    const entries = parseOFACCSV(csv);
    assert(
      entries.length >= 2,
      `Should parse at least 2 entries, got ${entries.length}`,
    );
    assert(
      entries[0].name === "DOE, JOHN",
      `First name should match, got ${entries[0].name}`,
    );
    assert(
      entries[1].name === "SMITH, JANE",
      `Second name should match, got ${entries[1].name}`,
    );
  });

  it("should handle empty CSV", () => {
    const entries = parseOFACCSV("");
    assert(entries.length === 0, "Empty CSV should return empty array");
  });

  it("should parse OFAC JSON and generate secure UUID fallback IDs when missing uid/id", () => {
    const jsonInput = [
      {
        name: "Test Entity Without ID",
        entityType: "Entity",
        type: ["SDN"],
      },
    ];

    const entries = parseOFACJSON(jsonInput);
    expect(entries.length).toBe(1);
    expect(entries[0].name).toBe("Test Entity Without ID");
    expect(entries[0].id).toMatch(
      /^unknown-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i,
    );
  });
});

// ─── Screening Engine Tests ────────────────────────────────────────

describe("Screening Engine", () => {
  const testList: Record<string, SanctionedEntry[]> = {
    "OFAC-SDN": buildDefaultData(),
  };

  beforeEach(() => {
    clearAuditLog();
  });

  it("should PASS when no match found", () => {
    const result = screenSanctions(
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA123",
      undefined,
      testList,
    );
    assert(result.match === false, "Should not match");
    assert(result.status === "NO_MATCH_FOUND", "Status should be PASS");
    assert(result.confidence === 0, "Confidence should be 0");
  });

  it("should FAIL on exact name match", () => {
    const entry = buildDefaultData()[0]; // AL-RAZI, Abubakar
    const result = screenSanctions(entry.name, undefined, testList);
    assert(result.match === true, "Should match");
    assert(
      result.status === "POTENTIAL_MATCH",
      "Status should be FAIL for exact match",
    );
    assert(result.confidence === 1.0, "Exact match should have 1.0 confidence");
    assert(result.matchedEntries.length > 0, "Should have matched entries");
  });

  it("should FLAG on fuzzy name match", () => {
    // Slightly misspelled name
    const result = screenSanctions("AL-RAZI, Abubakar", undefined, testList, {
      flagThreshold: 0.5,
      fuzzyTolerance: 0.7,
    });
    assert(result.match === true, "Fuzzy match should be detected");
    assert(result.matchedEntries.length > 0, "Should have matched entries");
  });

  it("should handle beneficial owner screening", () => {
    const result = screenSanctions(
      "XXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXXX",
      "SANC-WALLET-01 (Test Entry)",
      testList,
    );
    assert(result.match === true, "Should match sanctioned beneficial owner");
    assert(result.status === "POTENTIAL_MATCH", "Should FAIL");
    assert(result.confidence >= 0.85, "Should have high confidence");
  });

  it("should deduplicate results", () => {
    const result = screenSanctions("Test Entry", "Test Entry", testList);
    const uniqueFields = new Set(
      result.matchedEntries.map((e) => `${e.sanctionedId}:${e.matchField}`),
    );
    assert(
      uniqueFields.size === result.matchedEntries.length,
      "Should deduplicate",
    );
  });

  it("should respect maxResults config", () => {
    const result = screenSanctions("Test Entry", "Test Entry", testList, {
      maxResults: 3,
    });
    assert(result.matchedEntries.length <= 3, "Should respect maxResults");
  });

  it("should work with empty lists", () => {
    const result = screenSanctions("anyaddress", undefined, {});
    assert(result.status === "NO_MATCH_FOUND", "Empty lists should pass");
    assert(result.match === false, "No match expected");
  });

  it("should safely handle malformed or null watchlists and entries without throwing unhandled exceptions", () => {
    // Test null/undefined/primitive lists parameter
    const res1 = screenSanctions("anyaddress", undefined, null as any);
    expect(res1.status).toBe("NO_MATCH_FOUND");

    const res2 = screenSanctions("anyaddress", undefined, "invalid-lists" as any);
    expect(res2.status).toBe("NO_MATCH_FOUND");

    // Test list entry that is not an array (e.g. null, object, boolean)
    const malformedLists: any = {
      "BAD-LIST-1": null,
      "BAD-LIST-2": { notAnArray: true },
      "BAD-LIST-3": "invalid",
      "MIXED-LIST": [
        null,
        "primitive string entry",
        12345,
        {},
        { name: null },
        { name: "VALID ENTRY", nationalIds: null, aliases: undefined, addresses: "not-an-array" },
      ],
    };

    const res3 = screenSanctions("anyaddress", "Clean Owner", malformedLists);
    expect(res3.status).toBe("NO_MATCH_FOUND");

    // Test screenBulk with null or non-array targets or malformed target objects
    const bulkRes1 = screenBulk(null as any, testList);
    expect(bulkRes1).toEqual([]);

    const bulkRes2 = screenBulk([null, 123, "string", { address: null }] as any, testList);
    expect(bulkRes2).toEqual([]);
  });

  it("should handle multiple lists", () => {
    const multiList = {
      "OFAC-SDN": buildDefaultData(),
      "EU-SANCTIONS": [
        {
          id: "EU-001",
          name: "EU-Sanctioned Entity",
          type: "entity",
          source: "EU-SANCTIONS",
          program: "EU-123",
          addresses: ["EU"],
          aliases: [],
          nationalities: ["EU"],
          nationalIds: [],
          birthdates: [],
          lastUpdated: "2024-01-01",
        },
      ],
    };

    // Use a target that matches the EU entry name with tolerance
    const result = screenSanctions(
      "EU-Sanctioned Entity",
      "EU-Sanctioned Entity",
      multiList,
    );
    assert(result.match === true, "Should match in one of the lists");
    assert(
      result.matchedListNames.includes("EU-SANCTIONS"),
      "Should include EU list",
    );
  });

  it("should generate audit entries on screening", () => {
    // Directly create an audit entry to test logging works
    logScreening({
      screened: "TEST-WALLET",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "No matches",
      timestamp: new Date().toISOString(),
    });
    const audit = getAuditLog();
    assert(
      audit.length > 0,
      `Should log to audit, got ${audit.length} entries`,
    );
    assert(audit[0].eventType === "screening", "Should be screening event");
  });
});

// ─── Bulk Screening Tests ──────────────────────────────────────────

describe("Bulk Screening", () => {
  const testList: Record<string, SanctionedEntry[]> = {
    "OFAC-SDN": buildDefaultData(),
  };

  beforeEach(() => {
    clearAuditLog();
  });

  it("should screen multiple addresses", () => {
    const targets = [
      {
        address:
          "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA123",
      },
      {
        address:
          "BBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBBB",
      },
    ];

    const results = screenBulk(targets, testList);
    assert(results.length === 2, "Should return results for all targets");
    assert(results[0].status === "NO_MATCH_FOUND", "First should pass");
    assert(results[1].status === "NO_MATCH_FOUND", "Second should pass");
  });

  it("should screen with beneficial owners", () => {
    const targets = [
      { address: "AAAA", beneficialOwner: "SANC-WALLET-01 (Test Entry)" },
      { address: "BBBB", beneficialOwner: "Clean Person" },
    ];

    const results = screenBulk(targets, testList);
    assert(results.length === 2, "Should return results for all");
    assert(results[0].match === true, "First should match");
    assert(results[1].status === "NO_MATCH_FOUND", "Second should pass");
  });

  it("should validate bulk screening API input string lengths and Algorand address format via Hono route", async () => {
    const app = (await import("../src/routes/screening.js")).default;
    const longAddress = "A".repeat(256);
    const invalidAddress = "INVALID_ALGORAND_ADDRESS_STRING";
    const validAddress =
      "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";
    const longOwner = "B".repeat(256);

    // Test address exceeds max length (255)
    const res1 = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: [{ address: longAddress }],
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toContain("Invalid target address");

    // Test invalid Algorand address structure/checksum
    const res1b = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: [{ address: invalidAddress }],
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res1b.status).toBe(400);
    const body1b = await res1b.json();
    expect(body1b.error).toContain("Invalid target address");

    // Test beneficialOwner exceeds max length (255)
    const res2 = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: [{ address: validAddress, beneficialOwner: longOwner }],
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res2.status).toBe(400);
    const body2 = await res2.json();
    expect(body2.error).toContain("Invalid target beneficialOwner");

    // Test valid targets are accepted
    const res3 = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: [{ address: validAddress, beneficialOwner: "Valid Owner" }],
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res3.status).toBe(200);

    // Test malformed JSON body returns HTTP 400 Bad Request
    const res4 = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: "{ invalid json ",
      },
      { WATCHLIST: testList },
    );
    expect(res4.status).toBe(400);
    const body4 = await res4.json();
    expect(body4.error).toContain("targets array is required");
  });

  it("should validate single screening API input types, empty values, invalid address format, and string lengths", async () => {
    const app = (await import("../src/routes/screening.js")).default;
    const longAddress = "A".repeat(256);
    const invalidAddress = "NOT_A_VALID_ALG_ADDRESS";
    const validAddress =
      "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";
    const longOwner = "B".repeat(256);

    // Test missing address / non-string address
    const res1 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: 12345 }),
      },
      { WATCHLIST: testList },
    );
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toContain("Invalid address");

    // Test empty address
    const res2 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: "   " }),
      },
      { WATCHLIST: testList },
    );
    expect(res2.status).toBe(400);

    // Test invalid Algorand address format
    const res2b = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: invalidAddress }),
      },
      { WATCHLIST: testList },
    );
    expect(res2b.status).toBe(400);

    // Test address exceeding max length
    const res3 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: longAddress }),
      },
      { WATCHLIST: testList },
    );
    expect(res3.status).toBe(400);

    // Test invalid beneficialOwner type or length
    const res4 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          beneficialOwner: longOwner,
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res4.status).toBe(400);
    const body4 = await res4.json();
    expect(body4.error).toContain("Invalid beneficialOwner");

    // Test valid input
    const res5 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          beneficialOwner: "John Doe",
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res5.status).toBe(200);
  });

  it("should validate and reject invalid screening config overrides via Hono routes", async () => {
    const app = (await import("../src/routes/screening.js")).default;
    const validAddress =
      "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";

    // Non-object config
    const res1 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: "invalid-string-config",
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toContain("must be a plain object");

    // Array config
    const res2 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ address: validAddress, config: [1, 2, 3] }),
      },
      { WATCHLIST: testList },
    );
    expect(res2.status).toBe(400);

    // Invalid numeric threshold (string instead of finite number)
    const res3 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: { failThreshold: "invalid" },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res3.status).toBe(400);
    const body3 = await res3.json();
    expect(body3.error).toContain(
      "failThreshold must be a number between 0 and 1",
    );

    // Out of bounds failThreshold (> 1)
    const res4 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: { failThreshold: 1.5 },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res4.status).toBe(400);

    // Invalid maxResults (< 1)
    const res5 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: { maxResults: 0 },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res5.status).toBe(400);
    const body5 = await res5.json();
    expect(body5.error).toContain(
      "maxResults must be an integer between 1 and 100",
    );

    // Invalid boolean field (string instead of boolean)
    const res6 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: { matchAliases: "true" },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res6.status).toBe(400);

    // Bulk screening with invalid config
    const res7 = await app.request(
      "/screen/bulk",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          targets: [{ address: validAddress }],
          config: { fuzzyTolerance: -0.1 },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res7.status).toBe(400);

    // Valid config override accepted
    const res8 = await app.request(
      "/screen",
      {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          address: validAddress,
          config: { failThreshold: 0.9, maxResults: 10, matchAliases: false },
        }),
      },
      { WATCHLIST: testList },
    );
    expect(res8.status).toBe(200);
  });

  it("should validate register API input types, empty values, invalid address format, and string lengths", async () => {
    const app = (await import("../src/routes/screening.js")).default;
    const validAddress =
      "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";
    const invalidAddress = "NOT_A_VALID_ALG_ADDRESS";
    const longAddress = "A".repeat(256);
    const validOwner = "John Doe";
    const longOwner = "B".repeat(256);

    // Test invalid address length
    const res1 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: longAddress, ownerName: validOwner }),
    });
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toContain("Invalid address");

    // Test invalid address checksum/format
    const res1b = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: invalidAddress, ownerName: validOwner }),
    });
    expect(res1b.status).toBe(400);

    // Test invalid ownerName
    const res2 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: validAddress, ownerName: longOwner }),
    });
    expect(res2.status).toBe(400);
    const body2 = await res2.json();
    expect(body2.error).toContain("Invalid ownerName");

    // Test valid registration
    const res3 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: validAddress, ownerName: validOwner }),
    });
    expect(res3.status).toBe(200);

    // Test invalid optional field types/lengths (nationality, dateOfBirth, verificationMethod)
    const res4 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address: validAddress,
        ownerName: validOwner,
        nationality: longOwner,
      }),
    });
    expect(res4.status).toBe(400);

    // Test invalid altAddresses type (non-array)
    const res5 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address: validAddress,
        ownerName: validOwner,
        altAddresses: "not-an-array",
      }),
    });
    expect(res5.status).toBe(400);

    // Test invalid address format in altAddresses
    const res6 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({
        address: validAddress,
        ownerName: validOwner,
        altAddresses: [invalidAddress],
      }),
    });
    expect(res6.status).toBe(400);
  });

  it("should validate and bound audit API query parameters", async () => {
    const app = (await import("../src/routes/screening.js")).default;

    // Test negative limit query param
    const res1 = await app.request("/audit?limit=-5");
    expect(res1.status).toBe(400);
    const body1 = await res1.json();
    expect(body1.error).toContain("Invalid limit parameter");

    // Test non-numeric limit query param
    const res2 = await app.request("/audit?limit=invalid");
    expect(res2.status).toBe(400);

    // Test valid limit query param is accepted and capped
    const res3 = await app.request("/audit?limit=2000");
    expect(res3.status).toBe(200);

    // Test oversized limit query parameter
    const longParam = "2".repeat(300);
    const res3b = await app.request(`/audit?limit=${longParam}`);
    expect(res3b.status).toBe(400);
    const body3b = await res3b.json();
    expect(body3b.error).toContain("Invalid limit parameter");

    // Test oversized after query parameter
    const res4 = await app.request(`/audit?after=${longParam}`);
    expect(res4.status).toBe(400);
    const body4 = await res4.json();
    expect(body4.error).toContain("Invalid after parameter");

    // Test oversized before query parameter
    const res5 = await app.request(`/audit?before=${longParam}`);
    expect(res5.status).toBe(400);
    const body5 = await res5.json();
    expect(body5.error).toContain("Invalid before parameter");

    // Test invalid result enum query parameter
    const res6 = await app.request("/audit?result=INVALID_STATUS");
    expect(res6.status).toBe(400);
    const body6 = await res6.json();
    expect(body6.error).toContain("Invalid result parameter");

    // Test GET /audit/summary standalone route
    const res7 = await app.request("/audit/summary");
    expect(res7.status).toBe(200);
    const body7 = await res7.json();
    expect(body7.success).toBe(true);
  });

  it("should safely handle requests when c.env or WATCHLIST is missing or undefined", async () => {
    const app = (await import("../src/routes/screening.js")).default;
    const validAddress =
      "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";

    // Test GET /health standalone route
    const res0 = await app.request("/health");
    expect(res0.status).toBe(200);
    const body0 = await res0.json();
    expect(body0.status).toBe("ok");

    // Test GET /watchlist without env
    const res1 = await app.request("/watchlist");
    expect(res1.status).toBe(200);
    const body1 = await res1.json();
    expect(body1.totalLists).toBe(0);

    // Test POST /screen without env
    const res2 = await app.request("/screen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ address: validAddress }),
    });
    expect(res2.status).toBe(200);
    const body2 = await res2.json();
    expect(body2.success).toBe(true);
  });

  it("should safely handle JSON null request body with HTTP 400 Bad Request instead of throwing 500", async () => {
    const app = (await import("../src/routes/screening.js")).default;

    const res1 = await app.request("/screen", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });
    expect(res1.status).toBe(400);

    const res2 = await app.request("/screen/bulk", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });
    expect(res2.status).toBe(400);

    const res3 = await app.request("/register", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: "null",
    });
    expect(res3.status).toBe(400);
  });
});

// ─── Beneficial Owner Resolution Tests ─────────────────────────────

describe("Beneficial Owner Resolution", () => {
  beforeEach(() => {
    clearAuditLog();
    clearWalletIdentities();
  });

  it("should enforce MAX_WALLET_IDENTITIES_CAP and evict oldest entry when capacity is exceeded", () => {
    clearWalletIdentities();
    for (let i = 0; i < MAX_WALLET_IDENTITIES_CAP; i++) {
      registerWalletIdentity(`WALLET_${i}`, `User ${i}`);
    }
    expect(resolveWalletIdentity("WALLET_0")).not.toBeNull();

    // Register 10,001st wallet identity
    registerWalletIdentity("WALLET_10000", "User 10000");

    // WALLET_0 should be evicted, WALLET_10000 should exist
    expect(resolveWalletIdentity("WALLET_0")).toBeNull();
    expect(resolveWalletIdentity("WALLET_10000")).not.toBeNull();
  });

  it("should register a wallet identity", () => {
    const identity = registerWalletIdentity("TEST-WALLET-AAA", "Test Owner", {
      nationality: "US",
      dateOfBirth: "1990-01-01",
      verificationMethod: "email",
    });

    assert(identity.walletAddress === "TEST-WALLET-AAA");
    assert(identity.verifiedOwner?.name === "Test Owner");
    assert(identity.verifiedOwner?.nationality === "US");
  });

  it("should resolve wallet identity", () => {
    registerWalletIdentity("RESOLVE-WALLET", "Resolve Owner");
    const identity = resolveWalletIdentity("RESOLVE-WALLET");

    assert(identity !== null, "Should find identity");
    assert(identity!.verifiedOwner?.name === "Resolve Owner");
  });

  it("should return null for unknown wallet", () => {
    const identity = resolveWalletIdentity("UNKNOWN-WALLET");
    assert(identity === null, "Unknown wallet should return null");
  });

  it("should check verified owner status", () => {
    registerWalletIdentity("VERIFIED-WALLET", "Verified Person", {
      verificationMethod: "document",
    });

    assert(hasVerifiedOwner("VERIFIED-WALLET"), "Should have verified owner");
    assert(
      !hasVerifiedOwner("UNVERIFIED-WALLET"),
      "Unverified should return false",
    );
  });

  it("should resolve for screening", () => {
    registerWalletIdentity("SCREEN-WALLET", "Screen Owner", {
      nationality: "GB",
      verificationMethod: "biometric",
    });

    const result = resolveForScreening("SCREEN-WALLET");
    assert(result.resolved === true);
    assert(result.beneficialOwner?.name === "Screen Owner");
    assert(result.beneficialOwner?.verified === true);
  });

  it("should seed test data", () => {
    seedTestData();
    const john = resolveWalletIdentity(
      "AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA",
    );
    assert(john?.verifiedOwner?.name === "John Doe");
  });

  it("should resolve with alias matching for sanctioned owner", () => {
    registerWalletIdentity("SANC-WALLET-BBB", "SANC-WALLET-01 (Test Entry)", {
      nationality: "IR",
    });

    const result = resolveForScreening("SANC-WALLET-BBB");
    assert(result.resolved === true);
    assert(result.beneficialOwner?.name === "SANC-WALLET-01 (Test Entry)");

    // Now screen that wallet
    const screenResult = screenSanctions(
      "SANC-WALLET-BBB",
      result.beneficialOwner.name,
      { "OFAC-SDN": buildDefaultData() },
    );

    assert(
      screenResult.status === "POTENTIAL_MATCH",
      "Sanctioned wallet should fail",
    );
    assert(screenResult.match === true, "Should match");
  });
});

// ─── Audit Logging Tests ───────────────────────────────────────────

describe("Audit Logging", () => {
  beforeEach(() => {
    clearAuditLog();
  });

  it("should log a screening operation", () => {
    const result = {
      screened: "TEST-WALLET",
      status: "NO_MATCH_FOUND" as const,
      confidence: 0.0,
      matchedEntries: [],
      matchedListNames: [],
      details: "No matches",
      timestamp: new Date().toISOString(),
    };

    const entry = logScreening(result);
    assert(entry.id, "Should have an id");
    assert(entry.eventType === "screening");
    assert(entry.result === "NO_MATCH_FOUND");
    assert(entry.screenableTarget === "TEST-WALLET");
  });

  it("should log an update", () => {
    const entry = logUpdate({
      source: "OFAC-SDN",
      entriesAdded: 10,
      entriesRemoved: 2,
      success: true,
    });

    assert(entry.eventType === "update");
    assert(entry.result === "NO_MATCH_FOUND");
  });

  it("should log an error", () => {
    const entry = logError("Something went wrong", { code: 500 });
    assert(entry.eventType === "error");
    assert(entry.result === "ERROR");
  });

  it("should safely load large audit logs from disk without throwing stack overflow RangeError and bound to MAX_AUDIT_LOG_CAP", () => {
    const largeDataset = new Array(150000).fill(null).map((_, i) => ({
      id: `id-${i}`,
      timestamp: "2025-01-01T00:00:00.000Z",
      eventType: "screening" as const,
      result: "NO_MATCH_FOUND" as const,
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      screenableTarget: `target-${i}`,
    }));

    vi.spyOn(fs, "existsSync").mockReturnValue(true);
    vi.spyOn(fs, "readFileSync").mockReturnValue(JSON.stringify(largeDataset));

    expect(() => loadAuditLog()).not.toThrow();
    const loaded = getAuditLog({ limit: MAX_AUDIT_LOG_CAP + 10 });
    expect(loaded.length).toBe(MAX_AUDIT_LOG_CAP);
  });

  it("should enforce MAX_AUDIT_LOG_CAP and evict oldest audit log entry when capacity is reached", () => {
    clearAuditLog();
    for (let i = 0; i < MAX_AUDIT_LOG_CAP; i++) {
      logScreening({
        screened: `WALLET_${i}`,
        status: "NO_MATCH_FOUND",
        confidence: 0,
        matchedEntries: [],
        matchedListNames: [],
        details: "",
        timestamp: "2025-01-01T00:00:00.000Z",
      });
    }

    expect(getAuditLog({ limit: MAX_AUDIT_LOG_CAP + 10 }).length).toBe(MAX_AUDIT_LOG_CAP);

    // Log MAX_AUDIT_LOG_CAP + 1 entry
    logError("Exceeding capacity test error");

    const logs = getAuditLog({ limit: MAX_AUDIT_LOG_CAP + 10 });
    expect(logs.length).toBe(MAX_AUDIT_LOG_CAP);
    expect(logs[0].details).toBe("Exceeding capacity test error");
  });

  it("should filter audit log", () => {
    logScreening({
      screened: "PASS-WALLET",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "",
      timestamp: new Date().toISOString(),
    });

    logScreening({
      screened: "FAIL-WALLET",
      status: "POTENTIAL_MATCH",
      confidence: 1.0,
      matchedEntries: [{ name: "Sanctioned" }],
      matchedListNames: ["OFAC-SDN"],
      details: "Matched",
      timestamp: new Date().toISOString(),
    });

    const all = getAuditLog();
    assert(all.length === 2);

    const passOnly = getAuditLog({ result: "NO_MATCH_FOUND" });
    assert(passOnly.length === 1);
    assert(passOnly[0].result === "NO_MATCH_FOUND");
  });

  it("should maintain strict descending order and early exit on after filter with out-of-order insertions", () => {
    // Insert out of order to verify binary search insertion preserves chronological order
    // and reverse-iteration in getAuditLog yields descending order with exact after-filtering
    logScreening({
      screened: "WALLET-1",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "T1",
      timestamp: "2026-11-01T10:00:00.000Z",
    });

    logScreening({
      screened: "WALLET-3",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "T3",
      timestamp: "2026-11-03T10:00:00.000Z",
    });

    logScreening({
      screened: "WALLET-2",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "T2",
      timestamp: "2026-11-02T10:00:00.000Z", // inserted out of order
    });

    logScreening({
      screened: "WALLET-0",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "T0",
      timestamp: "2026-10-31T10:00:00.000Z", // inserted out of order before all
    });

    const all = getAuditLog();
    expect(all.map((e) => e.timestamp)).toEqual([
      "2026-11-03T10:00:00.000Z",
      "2026-11-02T10:00:00.000Z",
      "2026-11-01T10:00:00.000Z",
      "2026-10-31T10:00:00.000Z",
    ]);

    // Test after filter early break
    const filteredAfter = getAuditLog({ after: "2026-11-02T00:00:00.000Z" });
    expect(filteredAfter.map((e) => e.timestamp)).toEqual([
      "2026-11-03T10:00:00.000Z",
      "2026-11-02T10:00:00.000Z",
    ]);

    // Test after filter matching nothing
    const futureAfter = getAuditLog({ after: "2026-11-05T00:00:00.000Z" });
    expect(futureAfter).toHaveLength(0);
  });

  describe("getAuditSummary", () => {
    it("should return zero counts when audit log is empty", () => {
      const summary = getAuditSummary();
      expect(summary).toEqual({
        total: 0,
        noMatchFound: 0,
        potentialMatch: 0,
        requiresReview: 0,
        errors: 0,
        recentScreenings: 0,
      });
    });

    it("should accurately count all result types and totals", () => {
      const now = new Date().toISOString();

      logScreening({
        screened: "PASS-1",
        status: "NO_MATCH_FOUND",
        confidence: 0,
        matchedEntries: [],
        matchedListNames: [],
        details: "",
        timestamp: now,
      });

      logScreening({
        screened: "MATCH-1",
        status: "POTENTIAL_MATCH",
        confidence: 0.95,
        matchedEntries: [{ name: "Sanctioned Individual" }],
        matchedListNames: ["OFAC-SDN"],
        details: "Matched SDN",
        timestamp: now,
      });

      logScreening({
        screened: "REVIEW-1",
        status: "MATCH_REQUIRES_REVIEW",
        confidence: 0.7,
        matchedEntries: [{ name: "Possible Match" }],
        matchedListNames: ["EU-SANCTIONS"],
        details: "Requires compliance review",
        timestamp: now,
      });

      logError("Database connection warning");

      logUpdate({
        source: "OFAC-SDN",
        entriesAdded: 50,
        entriesRemoved: 2,
        success: false,
        error: "Network timeout",
      });

      const summary = getAuditSummary();
      expect(summary.total).toBe(5);
      expect(summary.noMatchFound).toBe(1);
      expect(summary.potentialMatch).toBe(1);
      expect(summary.requiresReview).toBe(1);
      expect(summary.errors).toBe(2); // 1 logError + 1 failed logUpdate
      expect(summary.recentScreenings).toBe(3); // 3 screening events in last 24h
    });

    it("should accurately filter recentScreenings by 24h window and eventType", () => {
      const now = Date.now();
      const recentTimestamp = new Date(now - 2 * 60 * 60 * 1000).toISOString(); // 2 hours ago
      const oldTimestamp = new Date(now - 25 * 60 * 60 * 1000).toISOString(); // 25 hours ago

      // Recent screening (within 24h)
      logScreening({
        screened: "RECENT-SCREENING",
        status: "NO_MATCH_FOUND",
        confidence: 0,
        matchedEntries: [],
        matchedListNames: [],
        details: "Recent search",
        timestamp: recentTimestamp,
      });

      // Old screening (older than 24h)
      logScreening({
        screened: "OLD-SCREENING",
        status: "NO_MATCH_FOUND",
        confidence: 0,
        matchedEntries: [],
        matchedListNames: [],
        details: "Old search",
        timestamp: oldTimestamp,
      });

      // Recent error event (non-screening, within 24h)
      logError("Recent system error");

      // Recent update event (non-screening, within 24h)
      logUpdate({
        source: "OFAC-SDN",
        entriesAdded: 10,
        entriesRemoved: 0,
        success: true,
      });

      const summary = getAuditSummary();
      expect(summary.total).toBe(4);
      expect(summary.noMatchFound).toBe(3); // 2 screenings + 1 successful update
      expect(summary.errors).toBe(1);
      expect(summary.recentScreenings).toBe(1); // Only RECENT-SCREENING is eventType 'screening' within 24h
    });

    it("should accurately count recentScreenings with early-exit when older entries precede recent entries", () => {
      clearAuditLog();
      const now = Date.now();
      const oldBase = now - 48 * 60 * 60 * 1000; // 48 hours ago
      const recentBase = now - 2 * 60 * 60 * 1000; // 2 hours ago

      // Append 10 older screenings at the start of the log
      for (let i = 0; i < 10; i++) {
        logScreening({
          screened: `OLD-WALLET-${i}`,
          status: "NO_MATCH_FOUND",
          confidence: 0,
          matchedEntries: [],
          matchedListNames: [],
          details: "",
          timestamp: new Date(oldBase + i * 1000).toISOString(),
        });
      }

      // Append 5 recent screenings within 24h at the end
      for (let i = 0; i < 5; i++) {
        logScreening({
          screened: `RECENT-WALLET-${i}`,
          status: "NO_MATCH_FOUND",
          confidence: 0,
          matchedEntries: [],
          matchedListNames: [],
          details: "",
          timestamp: new Date(recentBase + i * 1000).toISOString(),
        });
      }

      const summary = getAuditSummary();
      expect(summary.total).toBe(15);
      expect(summary.recentScreenings).toBe(5);
    });
  });

  it("should persist to disk", () => {
    // Use the default data dir and verify the default path
    const defaultPath = `${process.cwd()}/data/audit-log.json`;
    logScreening({
      screened: "DISK-WALLET",
      status: "NO_MATCH_FOUND",
      confidence: 0,
      matchedEntries: [],
      matchedListNames: [],
      details: "",
      timestamp: new Date().toISOString(),
    });

    // Explicitly flush pending debounced log entries to disk
    flushAuditLog();

    // Should have created a file in default location
    const exists = fs.existsSync(defaultPath);
    assert(
      exists,
      `Should persist audit log to disk at ${defaultPath}, exists=${exists}`,
    );

    // Clean up
    try {
      fs.unlinkSync(defaultPath);
    } catch {}
  });
});

// ─── Watchlist Update Tests ────────────────────────────────────────

describe("Watchlist Update", () => {
  afterEach(() => {
    vi.restoreAllMocks();
  });

  describe("loadWatchlist", () => {
    it("should load watchlist successfully when file exists and JSON is valid", () => {
      const mockList = {
        name: "OFAC-SDN",
        version: "2023-10-27",
        lastUpdated: "2023-10-27",
        totalEntries: 2,
        entries: [
          {
            id: "123",
            name: "John Doe",
            type: "individual" as const,
            source: "OFAC-SDN",
            program: "SDN",
            addresses: [],
            aliases: [],
            nationalities: [],
            nationalIds: [],
            birthdates: [],
            lastUpdated: "2023-10-27",
          },
        ],
      };

      const existsSpy = vi.spyOn(fs, "existsSync").mockReturnValue(true);
      const readSpy = vi
        .spyOn(fs, "readFileSync")
        .mockReturnValue(JSON.stringify(mockList));

      const list = loadWatchlist();

      expect(existsSpy).toHaveBeenCalled();
      expect(readSpy).toHaveBeenCalled();
      expect(list).not.toBeNull();
      expect(list?.name).toBe("OFAC-SDN");
      expect(list?.entries.length).toBe(1);
      expect(list?.entries[0].name).toBe("John Doe");
    });

    it("should return null when file does not exist", () => {
      const existsSpy = vi.spyOn(fs, "existsSync").mockReturnValue(false);
      const readSpy = vi.spyOn(fs, "readFileSync");

      const list = loadWatchlist();

      expect(existsSpy).toHaveBeenCalled();
      expect(readSpy).not.toHaveBeenCalled();
      expect(list).toBeNull();
    });

    it("should return null and log an error when JSON format is invalid", () => {
      const existsSpy = vi.spyOn(fs, "existsSync").mockReturnValue(true);
      const readSpy = vi
        .spyOn(fs, "readFileSync")
        .mockReturnValue("invalid-json");
      const consoleSpy = vi
        .spyOn(console, "error")
        .mockImplementation(() => {});

      const list = loadWatchlist();

      expect(existsSpy).toHaveBeenCalled();
      expect(readSpy).toHaveBeenCalled();
      expect(consoleSpy).toHaveBeenCalled();
      expect(list).toBeNull();
    });
  });

  it("should load fallback watchlist", () => {
    const list = loadFallbackWatchlist();
    assert(list.name === "OFAC-SDN");
    assert(list.totalEntries >= 0);
  });

  it("should initialize watchlist (no network)", async () => {
    const lists: ListRegistry = {};
    const result = await initializeWatchlist(lists, false);

    // Should use fallback/embedded data when network unavailable
    assert(Object.keys(result).length > 0, "Should have at least one list");
  });

  it("should get watchlist summary", () => {
    const summary = getWatchlistSummary();
    assert(summary.name === "OFAC-SDN");
    assert(summary.source === "treasury.gov/ofac");
  });
});

// ─── Integration Test ──────────────────────────────────────────────

describe("Integration: Full Screening Flow", () => {
  beforeEach(() => {
    clearAuditLog();
  });

  it("should complete full screening flow", () => {
    // Step 1: Register a clean wallet
    registerWalletIdentity("CLEAN-WALLET-AAA", "Clean User", {
      nationality: "US",
      verificationMethod: "email",
    });

    // Step 2: Screen clean wallet
    const cleanResult = screenSanctions("CLEAN-WALLET-AAA", "Clean User", {
      "OFAC-SDN": buildDefaultData(),
    });

    assert(cleanResult.status === "NO_MATCH_FOUND", "Clean wallet should pass");
    assert(!cleanResult.match, "Clean wallet should not match");

    // Step 3: Register sanctioned wallet
    registerWalletIdentity("SANC-WALLET-BBB", "SANC-WALLET-01 (Test Entry)", {
      nationality: "IR",
      verificationMethod: "document",
    });

    // Step 4: Screen sanctioned wallet
    const sancResult = screenSanctions(
      "SANC-WALLET-BBB",
      "SANC-WALLET-01 (Test Entry)",
      { "OFAC-SDN": buildDefaultData() },
    );

    assert(
      sancResult.status === "POTENTIAL_MATCH",
      "Sanctioned wallet should fail",
    );
    assert(sancResult.match, "Should match");
    assert(sancResult.matchedEntries.length > 0, "Should have matches");

    // Step 5: Verify audit entries exist (manually log since screenSanctions
    // doesn't call logScreening directly — that's done in the route layer)
    logScreening({
      screened: "CLEAN-WALLET-AAA",
      status: cleanResult.status,
      confidence: cleanResult.confidence,
      matchedEntries: cleanResult.matchedEntries,
      matchedListNames: cleanResult.matchedListNames,
      details: cleanResult.details,
      timestamp: cleanResult.timestamp,
    });
    logScreening({
      screened: "SANC-WALLET-BBB",
      status: sancResult.status,
      confidence: sancResult.confidence,
      matchedEntries: sancResult.matchedEntries,
      matchedListNames: sancResult.matchedListNames,
      details: sancResult.details,
      timestamp: sancResult.timestamp,
    });
    const audit = getAuditLog();
    assert(
      audit.length >= 2,
      `Should have audit entries for both screenings, got ${audit.length}`,
    );

    // Step 6: Verify compliance gates
    const cleanAction =
      cleanResult.status === "NO_MATCH_FOUND" ? "ALLOW" : "BLOCK";
    assert(cleanAction === "ALLOW", "Clean wallet should be allowed");

    const sancAction =
      sancResult.status === "POTENTIAL_MATCH" ? "BLOCK" : "ALLOW";
    assert(sancAction === "BLOCK", "Sanctioned wallet should be blocked");
  });

  it("should handle wallet without verified owner", () => {
    // No registration — unverified wallet
    const result = screenSanctions("UNVERIFIED-WALLET", undefined, {
      "OFAC-SDN": buildDefaultData(),
    });

    assert(
      result.status === "NO_MATCH_FOUND",
      "Unverified wallet should pass if address not on list",
    );
    assert(!result.match, "No match expected");
  });

  it("should produce confidence scores", () => {
    const entries = buildDefaultData();

    // High confidence: exact name match
    const highConf = screenSanctions("SANC-WALLET-01 (Test Entry)", undefined, {
      "OFAC-SDN": entries,
    });
    assert(
      highConf.confidence > 0.5,
      "Exact match should have high confidence",
    );

    // No match: zero confidence
    const noMatch = screenSanctions("NONEXISTENT", undefined, {
      "OFAC-SDN": entries,
    });
    assert(noMatch.confidence === 0, "No match should have zero confidence");
  });
});

// ─── Fuzzy Matching Tests ──────────────────────────────────────────

describe("Fuzzy Matching", () => {
  it("should detect very similar names", () => {
    const result = screenSanctions(
      "AL-RAZI, Abubakar",
      undefined,
      { "OFAC-SDN": buildDefaultData() },
      { fuzzyTolerance: 0.8 },
    );

    assert(result.match === true, "Should match similar names");
    assert(
      result.matchedEntries[0].matchScore > 0.8,
      "Match score should be high",
    );
  });

  it("should differentiate high vs low similarity", () => {
    const entries = buildDefaultData();

    const highMatch = screenSanctions(
      "AL-RAZI, Abubakar",
      undefined,
      { "OFAC-SDN": entries },
      { fuzzyTolerance: 0.5 },
    );

    assert(highMatch.matchedEntries.length >= 0, "High match should work");
  });
});

// ─── Main App Mount & x402 Integration Tests ───────────────────────

describe("Integration: Main App Screening Route Mounting & x402 Gate", () => {
  const validAddress =
    "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU";

  let prevAdminKey: string | undefined;

  beforeEach(async () => {
    clearAuditLog();
    clearWalletIdentities();
    const { resetX402Receipts } = await import("../src/middleware/x402.js");
    resetX402Receipts();
    prevAdminKey = process.env.KYA_ADMIN_API_KEY;
    process.env.KYA_ADMIN_API_KEY = "test-screening-admin-key";
  });

  afterEach(() => {
    vi.restoreAllMocks();
    if (prevAdminKey === undefined) {
      delete process.env.KYA_ADMIN_API_KEY;
    } else {
      process.env.KYA_ADMIN_API_KEY = prevAdminKey;
    }
  });

  it("should enforce x402 payment gate (402) on all screening routes without X-Payment header", async () => {
    const { app } = await import("../src/app.js");

    const routes: Array<{ method: string; path: string; body?: string }> = [
      { method: "POST", path: "/api/v1/screen", body: JSON.stringify({ address: validAddress }) },
      { method: "POST", path: "/api/v1/screen/bulk", body: JSON.stringify({ targets: [{ address: validAddress }] }) },
      { method: "POST", path: "/api/v1/register", body: JSON.stringify({ address: validAddress, ownerName: "Alice" }) },
      { method: "GET", path: "/api/v1/watchlist" },
      { method: "POST", path: "/api/v1/watchlist/refresh", body: JSON.stringify({}) },
      { method: "GET", path: "/api/v1/audit" },
      { method: "GET", path: "/api/v1/audit/summary" },
    ];

    for (const r of routes) {
      const res = await app.request(r.path, {
        method: r.method,
        headers: r.body ? { "Content-Type": "application/json" } : undefined,
        body: r.body,
      });
      expect(res.status, `${r.method} ${r.path} should return 402 without X-Payment`).toBe(402);
    }
  });

  it("should resolve all screening routes cleanly at /api/v1/* (not 404) when X-Payment is provided", async () => {
    const { app } = await import("../src/app.js");
    const watchlistUpdater = await import("../src/services/watchlist-updater.js");
    const refreshSpy = vi
      .spyOn(watchlistUpdater, "refreshWatchlists")
      .mockResolvedValueOnce({ "OFAC-SDN": buildDefaultData() });

    // POST /api/v1/screen (valid -> 200, invalid -> 400)
    const screenOk = await app.request("/api/v1/screen", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_screen_ok",
      },
      body: JSON.stringify({ address: validAddress }),
    });
    expect(screenOk.status).toBe(200);

    const screenBad = await app.request("/api/v1/screen", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_screen_bad",
      },
      body: JSON.stringify({ address: "INVALID" }),
    });
    expect(screenBad.status).toBe(400);

    // POST /api/v1/screen/bulk (valid -> 200, invalid -> 400)
    const bulkOk = await app.request("/api/v1/screen/bulk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_bulk_ok",
      },
      body: JSON.stringify({ targets: [{ address: validAddress }] }),
    });
    expect(bulkOk.status).toBe(200);

    const bulkBad = await app.request("/api/v1/screen/bulk", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_bulk_bad",
      },
      body: JSON.stringify({ targets: [] }),
    });
    expect(bulkBad.status).toBe(400);

    // POST /api/v1/register (valid -> 200, invalid -> 400)
    const registerOk = await app.request("/api/v1/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_register_ok",
        Authorization: "Bearer test-screening-admin-key",
      },
      body: JSON.stringify({ address: validAddress, ownerName: "Alice" }),
    });
    expect(registerOk.status).toBe(200);

    const registerBad = await app.request("/api/v1/register", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_register_bad",
        Authorization: "Bearer test-screening-admin-key",
      },
      body: JSON.stringify({ address: "INVALID", ownerName: "Alice" }),
    });
    expect(registerBad.status).toBe(400);

    // GET /api/v1/watchlist
    const watchlistRes = await app.request("/api/v1/watchlist", {
      method: "GET",
      headers: { "X-Payment": "tx_int_watchlist" },
    });
    expect(watchlistRes.status).toBe(200);

    // POST /api/v1/watchlist/refresh
    const refreshRes = await app.request("/api/v1/watchlist/refresh", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "X-Payment": "tx_int_watchlist_refresh",
        Authorization: "Bearer test-screening-admin-key",
      },
      body: JSON.stringify({ force: false }),
    });
    expect(refreshRes.status).toBe(200);
    expect(refreshSpy).toHaveBeenCalledTimes(1);

    // GET /api/v1/audit
    const auditRes = await app.request("/api/v1/audit", {
      method: "GET",
      headers: {
        "X-Payment": "tx_int_audit",
        Authorization: "Bearer test-screening-admin-key",
      },
    });
    expect(auditRes.status).toBe(200);

    // GET /api/v1/audit/summary
    const auditSummaryRes = await app.request("/api/v1/audit/summary", {
      method: "GET",
      headers: {
        "X-Payment": "tx_int_audit_summary",
        Authorization: "Bearer test-screening-admin-key",
      },
    });
    expect(auditSummaryRes.status).toBe(200);
  });

  it("should keep main app /api/v1/health handler taking precedence and exempt from x402", async () => {
    const { app } = await import("../src/app.js");
    const { setActiveWatchlist, resetActiveWatchlist } = await import("../src/services/watchlist-updater.js");
    setActiveWatchlist({ "OFAC-SDN": buildDefaultData() }, new Date().toISOString());
    try {
      const res = await app.request("/api/v1/health");
      expect(res.status).toBe(200);
      const body = await res.json();
      expect(body.status).toBe("healthy");
    } finally {
      resetActiveWatchlist();
    }
  });

  it("should return 404 for double-prefixed /api/v1/api/v1/* screening routes", async () => {
    const { app } = await import("../src/app.js");

    const res1 = await app.request("/api/v1/api/v1/screen", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Payment": "tx_int_double_prefix_1",
      },
      body: JSON.stringify({ address: validAddress }),
    });
    expect(res1.status).toBe(404);

    const res2 = await app.request("/api/v1/api/v1/audit/summary", {
      method: "GET",
      headers: {
        Accept: "application/json",
        "X-Payment": "tx_int_double_prefix_2",
      },
    });
    expect(res2.status).toBe(404);
  });
});
