import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import fs from "node:fs";
import path from "node:path";
import os from "node:os";
import {
  buildDefaultData,
  parseCsvLine,
  extractRemarksMetadata,
  parseOFACCSV,
  parseOFACAltCSV,
  parseOFACAddCSV,
  mergeOFACSupplemental,
  parseCryptoSanctionsDataset,
  parseOFACJSON,
  saveSanctionsList,
  loadSanctionsList,
  downloadOFACSDN,
  SanctionsList,
} from "../src/services/ofac.js";

describe("OFAC Service Unit Tests", () => {
  describe("buildDefaultData", () => {
    it("should return sample entries with required fields", () => {
      const entries = buildDefaultData();
      expect(entries.length).toBeGreaterThan(0);
      for (const entry of entries) {
        expect(entry).toHaveProperty("id");
        expect(entry).toHaveProperty("name");
        expect(entry).toHaveProperty("type");
        expect(entry).toHaveProperty("source", "OFAC-SDN");
        expect(entry).toHaveProperty("program");
        expect(Array.isArray(entry.addresses)).toBe(true);
        expect(Array.isArray(entry.aliases)).toBe(true);
        expect(Array.isArray(entry.nationalities)).toBe(true);
        expect(Array.isArray(entry.nationalIds)).toBe(true);
        expect(Array.isArray(entry.birthdates)).toBe(true);
        expect(typeof entry.lastUpdated).toBe("string");
      }
    });
  });

  describe("parseOFACCSV", () => {
    it("should return empty array if csv has fewer than 2 lines, empty text, or non-string input", () => {
      expect(parseOFACCSV("")).toEqual([]);
      expect(parseOFACCSV("Header Line Only")).toEqual([]);
      expect(parseOFACCSV(null as any)).toEqual([]);
      expect(parseOFACCSV(undefined as any)).toEqual([]);
      expect(parseOFACCSV(12345 as any)).toEqual([]);
    });

    it("should parse valid CSV lines and handle comment/empty lines", () => {
      const csv = `Record Type,Last Name,First Name,Type,Address,City,State,Country,SSN,DOB
# This is a comment
! This is another comment

101,DOE,JOHN,Individual,123 St,NYC,NY,USA,1212,1980-01-01
102,ACME CORP,,Entity,456 Ave,LAX,CA,USA,,
103,SHIP ONE,,Vessel,Port,,,"Panama",,
104,PLANE ONE,,Aircraft,Hangar,,,"USA",,
105,SHORT,LINE`;

      const entries = parseOFACCSV(csv);
      expect(entries.length).toBe(4); // 105 has < 5 parts, ignored

      expect(entries[0]).toMatchObject({
        id: "101",
        name: "DOE, JOHN",
        type: "individual",
        source: "OFAC-SDN",
        program: "SDN",
        addresses: ["USA"],
        nationalities: ["USA"],
      });

      expect(entries[1]).toMatchObject({
        id: "102",
        name: "ACME CORP",
        type: "entity",
        addresses: ["USA"],
      });

      expect(entries[2]).toMatchObject({
        id: "103",
        name: "SHIP ONE",
        type: "vessel",
        addresses: ["Panama"],
      });

      expect(entries[3]).toMatchObject({
        id: "104",
        name: "PLANE ONE",
        type: "aircraft",
        addresses: ["USA"],
      });
    });

    it("should strip quotes and trim whitespace from fields", () => {
      const csv = `Header Line
"201","SMITH","JANE","Corp Entity","","","","UK"`;

      const entries = parseOFACCSV(csv);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toBe("201");
      expect(entries[0].name).toBe("SMITH, JANE");
      expect(entries[0].type).toBe("entity");
      expect(entries[0].nationalities).toEqual(["UK"]);
    });

    it("should handle lines with empty fields or missing parts defaulting id and names", () => {
      const csv = `Header Line
,ALICE,,Individual,,,,""`;

      const entries = parseOFACCSV(csv);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toBe("unknown-1");
      expect(entries[0].name).toBe("ALICE");
      expect(entries[0].type).toBe("individual");
      expect(entries[0].addresses).toEqual([]);
    });
  });

  describe("parseOFACJSON", () => {
    it("should handle empty, null, or malformed input gracefully", () => {
      expect(parseOFACJSON([])).toEqual([]);
      expect(parseOFACJSON({})).toEqual([]);
      expect(parseOFACJSON(null)).toEqual([]);
      expect(parseOFACJSON(undefined)).toEqual([]);
      expect(parseOFACJSON(12345)).toEqual([]);
      expect(parseOFACJSON("invalid string")).toEqual([]);
      expect(parseOFACJSON({ SDNList: null })).toEqual([]);
      expect(parseOFACJSON([null, undefined, 123, "string"])).toEqual([]);
    });

    it("should parse an array of JSON items correctly", () => {
      const json = [
        {
          uid: "301",
          name: "Test Person",
          entityType: "Individual",
          type: ["SDGT", "IRAN"],
          address: ["Tehran, Iran", { city: "Qom" }],
          aka: ["Testy", { alias: "TP" }],
          nationalities: ["Iran", { country: "IR" }],
          identifications: [
            "ID-999",
            { country: "IR", idNumber: "123456", type: "Passport" },
          ],
          associatedPersons: [{ dob: "1975-06-20" }],
        },
      ];

      const entries = parseOFACJSON(json);
      expect(entries.length).toBe(1);
      expect(entries[0]).toMatchObject({
        id: "301",
        name: "Test Person",
        type: "individual",
        program: "SDGT,IRAN",
        addresses: ["Tehran, Iran", '{"city":"Qom"}'],
        aliases: ["Testy", '{"alias":"TP"}'],
        nationalities: ["Iran", '{"country":"IR"}'],
        nationalIds: ["ID-999", "IR 123456 Passport"],
        birthdates: ["1975-06-20"],
      });
    });

    it("should parse an object containing SDNList property", () => {
      const json = {
        SDNList: [
          {
            id: "302",
            name: "Vessel Carrier",
            entityType: "Vessel",
            type: "SYRIA",
          },
        ],
      };

      const entries = parseOFACJSON(json);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toBe("302");
      expect(entries[0].type).toBe("vessel");
      expect(entries[0].program).toBe("SDN"); // non-array type defaults item.type join check
    });

    it("should generate random UUID for missing uid and id", () => {
      const json = [{ name: "No ID Entity", entityType: "Entity" }];
      const entries = parseOFACJSON(json);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toMatch(
        /^unknown-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
      );
      expect(entries[0].type).toBe("entity");
    });
  });

  describe("saveSanctionsList and loadSanctionsList", () => {
    let tmpDir: string;

    beforeEach(() => {
      tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), "ofac-test-"));
    });

    afterEach(() => {
      fs.rmSync(tmpDir, { recursive: true, force: true });
    });

    it("should save and load a sanctions list to/from disk", () => {
      const listPath = path.join(tmpDir, "nested", "sanctions.json");
      const testList: SanctionsList = {
        name: "Test SDN",
        version: "1.0",
        lastUpdated: "2025-01-01",
        totalEntries: 1,
        entries: buildDefaultData().slice(0, 1),
      };

      saveSanctionsList(testList, listPath);
      expect(fs.existsSync(listPath)).toBe(true);

      const loaded = loadSanctionsList(listPath);
      expect(loaded).toEqual(testList);
    });

    it("should return null if file does not exist or is invalid JSON", () => {
      const nonExistentPath = path.join(tmpDir, "nonexistent.json");
      expect(loadSanctionsList(nonExistentPath)).toBeNull();

      const invalidJsonPath = path.join(tmpDir, "invalid.json");
      fs.writeFileSync(invalidJsonPath, "{ bad json }");
      expect(loadSanctionsList(invalidJsonPath)).toBeNull();
    });
  });

  describe("downloadOFACSDN", () => {
    afterEach(() => {
      vi.restoreAllMocks();
    });

    it("should download and parse CSV from treasury.gov when response is ok", async () => {
      const mockCsv = `Header Line
101,DOE,JOHN,Individual,,,,USA,,`;

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (typeof url === "string" && url.endsWith(".csv")) {
          return new Response(mockCsv, { status: 200 });
        }
        return new Response("Not found", { status: 444 });
      });

      const entries = await downloadOFACSDN();
      expect(fetchSpy).toHaveBeenCalled();
      expect(entries.length).toBe(1);
      expect(entries[0].name).toBe("DOE, JOHN");
    });

    it("should download and parse JSON from sanctionslistservice.ofac.gov when CSV fails and JSON succeeds", async () => {
      const mockJson = [
        {
          uid: "501",
          name: "JSON Entry",
          entityType: "Individual",
        },
      ];

      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
        if (typeof url === "string" && url.endsWith(".csv")) {
          return new Response("Error", { status: 500, statusText: "Internal Server Error" });
        }
        if (typeof url === "string" && url.endsWith(".json")) {
          return new Response(JSON.stringify(mockJson), { status: 200 });
        }
        return new Response("Not found", { status: 404 });
      });

      const entries = await downloadOFACSDN();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(entries.length).toBe(1);
      expect(entries[0].id).toBe("501");
      expect(entries[0].name).toBe("JSON Entry");
    });

    it("should fallback to buildDefaultData if all downloads fail or throw exceptions", async () => {
      const fetchSpy = vi.spyOn(globalThis, "fetch").mockImplementation(async () => {
        throw new Error("Network error");
      });

      const entries = await downloadOFACSDN();
      expect(fetchSpy).toHaveBeenCalledTimes(2);
      expect(entries).toEqual(buildDefaultData());
    });

    it("should download Treasury sdn.csv + supplemental alt.csv/add.csv and optional KYA_CRYPTO_SANCTIONS_URL", async () => {
      const sdnFixture = [
        `36694,"LAZARUS GROUP",-0-,"CYBER2",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"Digital Currency Address - ETH 0x098B716B8Aaf21512996dC57EB0615e2383E2f96; Digital Currency Address - ALGO EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU; a.k.a. 'HIDDEN COBRA';"`,
      ].join("\n");
      const altFixture = `36694,1001,"a.k.a.","GUARDIANS OF PEACE",-0-`;
      const addFixture = `36694,2001,"Potonggang District","Pyongyang","Korea, North",-0-`;
      const cryptoFixture = JSON.stringify([
        {
          id: "crypto-1",
          chain: "ALGO",
          address: "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E",
          name: "Sanctioned Algo Wallet",
          program: "CYBER2",
        },
      ]);

      process.env.KYA_CRYPTO_SANCTIONS_URL = "https://example.local/crypto-sanctions.json";
      try {
        vi.spyOn(globalThis, "fetch").mockImplementation(async (url) => {
          const u = String(url);
          if (u.endsWith("sdn.csv")) return new Response(sdnFixture, { status: 200 });
          if (u.endsWith("alt.csv")) return new Response(altFixture, { status: 200 });
          if (u.endsWith("add.csv")) return new Response(addFixture, { status: 200 });
          if (u.includes("crypto-sanctions.json")) return new Response(cryptoFixture, { status: 200 });
          return new Response("Not found", { status: 404 });
        });

        const entries = await downloadOFACSDN();
        expect(entries.length).toBe(2);
        const lazarus = entries.find((e) => e.id === "36694");
        expect(lazarus).toBeDefined();
        expect(lazarus?.type).toBe("entity");
        expect(lazarus?.program).toBe("CYBER2");
        expect(lazarus?.aliases).toContain("HIDDEN COBRA");
        expect(lazarus?.aliases).toContain("GUARDIANS OF PEACE");
        expect(lazarus?.addresses).toContain("Potonggang District, Pyongyang, Korea, North");
        expect(lazarus?.nationalIds).toContain("EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");
        expect(lazarus?.nationalIds).toContain("ALGO:EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");

        const cryptoEntry = entries.find((e) => e.id === "crypto-1");
        expect(cryptoEntry).toBeDefined();
        expect(cryptoEntry?.nationalIds).toContain("KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E");
        expect(cryptoEntry?.nationalIds).toContain("ALGO:KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E");
      } finally {
        delete process.env.KYA_CRYPTO_SANCTIONS_URL;
      }
    });
  });

  describe("Treasury OFAC RFC-4180 CSV, Remarks, Supplemental & Crypto Datasets", () => {
    it("should parse RFC-4180 CSV lines with quoted commas and escaped double quotes", () => {
      const line = `173,"ANGLO-CARIBBEAN CO., LTD.",-0-,"CUBA",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"a.k.a. ""AVIA IMPORT""; Digital Currency Address - XBT 1BoatSLRHtKNngkdXEeobR76b53LETtpyT"`;
      const cols = parseCsvLine(line);
      expect(cols).toHaveLength(12);
      expect(cols[0]).toBe("173");
      expect(cols[1]).toBe("ANGLO-CARIBBEAN CO., LTD.");
      expect(cols[2]).toBe("-0-");
      expect(cols[11]).toBe(`a.k.a. "AVIA IMPORT"; Digital Currency Address - XBT 1BoatSLRHtKNngkdXEeobR76b53LETtpyT`);
    });

    it("should extract digital currency addresses, DOB, nationality/citizen, and a.k.a. from Remarks", () => {
      const remarks =
        "DOB 23 Nov 1962; POB Caracas, Venezuela; nationality Venezuela; citizen Cuba; a.k.a. 'EL JEFE'; Digital Currency Address - XBT 12345XBT; Digital Currency Address - ALGO EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU;";
      const meta = extractRemarksMetadata(remarks);
      expect(meta.birthdates).toEqual(["23 Nov 1962"]);
      expect(meta.nationalities).toEqual(["Venezuela", "Cuba"]);
      expect(meta.aliases).toEqual(["EL JEFE"]);
      expect(meta.nationalIds).toEqual([
        "12345XBT",
        "XBT:12345XBT",
        "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU",
        "ALGO:EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU",
      ]);
    });

    it("should auto-detect headerless 12-column Treasury sdn.csv and merge alt.csv + add.csv", () => {
      const sdnCsv = [
        `306,"BANCO NACIONAL DE CUBA",-0-,"CUBA",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"a.k.a. 'BNC';"`,
        `28687,"SUEX OTC, S.R.O.",-0-,"CYBER2",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"Digital Currency Address - ETH 0x2f389cE8bD8ff92De3402FFCe4691d17fC4f6535; Digital Currency Address - USDT T9yD14Nj9j7xAB4dbGeiX9h8unkKHxuWwb;"`,
        `15001,"DOE, John","individual","SDGT",-0-,-0-,-0-,-0-,-0-,-0-,-0-,"DOB 1978-04-02; nationality Iran;"`,
      ].join("\n");

      const entries = parseOFACCSV(sdnCsv);
      expect(entries).toHaveLength(3);
      expect(entries[0]).toMatchObject({
        id: "306",
        name: "BANCO NACIONAL DE CUBA",
        type: "entity",
        program: "CUBA",
        aliases: ["BNC"],
      });
      expect(entries[1]).toMatchObject({
        id: "28687",
        name: "SUEX OTC, S.R.O.",
        type: "entity",
        program: "CYBER2",
      });
      expect(entries[1].nationalIds).toContain("0x2f389cE8bD8ff92De3402FFCe4691d17fC4f6535");
      expect(entries[1].nationalIds).toContain("ETH:0x2f389cE8bD8ff92De3402FFCe4691d17fC4f6535");
      expect(entries[2]).toMatchObject({
        id: "15001",
        name: "DOE, John",
        type: "individual",
        program: "SDGT",
        birthdates: ["1978-04-02"],
        nationalities: ["Iran"],
      });

      const altMap = parseOFACAltCSV(
        `28687,5001,"a.k.a.","SUEX",-0-\n306,5002,"f.k.a.","NATIONAL BANK OF CUBA",-0-`,
      );
      const addMap = parseOFACAddCSV(
        `28687,6001,"Skorepka 1058/8","Prague 110 00","Czechia",-0-\n306,6002,-0-,"Havana","Cuba",-0-`,
      );

      mergeOFACSupplemental(entries, altMap, addMap);
      expect(entries[0].aliases).toEqual(["BNC", "NATIONAL BANK OF CUBA"]);
      expect(entries[0].addresses).toEqual(["Havana, Cuba"]);
      expect(entries[1].aliases).toEqual(["SUEX"]);
      expect(entries[1].addresses).toEqual(["Skorepka 1058/8, Prague 110 00, Czechia"]);
    });

    it("should parse JSON and text crypto wallet sanctions datasets", () => {
      const textDataset = `
# Curated Algorand & EVM sanctions list
ALGO:EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU
ALGO,KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E,Lazarus Algo Escrow,CYBER2
0x098B716B8Aaf21512996dC57EB0615e2383E2f96
`;
      const textEntries = parseCryptoSanctionsDataset(textDataset);
      expect(textEntries).toHaveLength(3);
      expect(textEntries[0].nationalIds).toContain("EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");
      expect(textEntries[0].nationalIds).toContain("ALGO:EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");
      expect(textEntries[1].name).toBe("Lazarus Algo Escrow");
      expect(textEntries[1].program).toBe("CYBER2");
      expect(textEntries[2].nationalIds).toEqual(["0x098B716B8Aaf21512996dC57EB0615e2383E2f96"]);

      const jsonEntries = parseCryptoSanctionsDataset({
        entries: [
          {
            id: "cw-100",
            chain: "algo",
            address: "EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU",
            name: "Sanctioned Wallet",
            program: "SDGT",
          },
        ],
      });
      expect(jsonEntries).toHaveLength(1);
      expect(jsonEntries[0].nationalIds).toContain("EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");
      expect(jsonEntries[0].nationalIds).toContain("ALGO:EJV45NV63RXILAMNL4IRRLBJ2XDKDXJ4J4EH5TSGIUCKVDTMBVYQ53PYRU");
    });
  });
});
