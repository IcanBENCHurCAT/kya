import { describe, it, expect, beforeEach, afterEach } from "vitest";
import { app } from "../src/app.js";
import { resetX402Receipts } from "../src/middleware/x402.js";
import { setActiveWatchlist, resetActiveWatchlist } from "../src/services/watchlist-updater.js";
import { buildDefaultData } from "../src/services/ofac.js";

describe("Phase 4 Deployment & Gateway Ingress Tests", () => {
  beforeEach(() => {
    resetX402Receipts();
    setActiveWatchlist({ "OFAC-SDN": buildDefaultData() }, new Date().toISOString());
  });

  afterEach(() => {
    resetActiveWatchlist();
  });

  describe("Developer Landing Page Endpoint Status", () => {
    it("should return HTML landing page for GET / with default headers and Content-Security-Policy", async () => {
      const res = await app.request("/");
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("text/html");
      const csp = res.headers.get("content-security-policy");
      expect(csp).toBeDefined();
      expect(csp).toContain("default-src 'self'");
      expect(csp).toContain("script-src 'self' 'unsafe-inline'");
      expect(csp).toContain("style-src 'self' 'unsafe-inline'");
      expect(csp).toContain("img-src 'self' https://raw.githubusercontent.com data:");
      expect(csp).toContain("connect-src 'self'");
      expect(csp).toContain("frame-ancestors 'none'");
      expect(csp).toContain("object-src 'none'");
      expect(csp).toContain("base-uri 'self'");
      const html = await res.text();
      expect(html).toContain("<main");
      expect(html).toContain(
        "KYA Service — Trust Infrastructure for AI Agents",
      );
      expect(html).toContain("aria-label=");
      expect(html).toContain('role="status"');
      expect(html).toContain('<meta name="theme-color" content="#0f172a">');
      expect(html).toContain("color-scheme:dark");
      expect(html).toContain("::selection{background:#0369a1;color:#ffffff}");
    });

    it("should include accessibility features (skip link, focus styles, aria-live status) and Quick Start copy button", async () => {
      const res = await app.request("/");
      expect(res.status).toBe(200);
      const html = await res.text();
      expect(html).toContain('href="#main-content"');
      expect(html).toContain('id="main-content"');
      expect(html).toContain('id="copy-btn-text"');
      expect(html).toContain('id="copy-btn-icon"');
      expect(html).toContain("setIcon");
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('aria-label="Copy cURL health check command"');
      expect(html).toContain("focus-visible");
      expect(html).toContain(".copy-btn.copied");
      expect(html).toContain(".copy-btn.failed");
      expect(html).toContain(
        "btn.setAttribute('aria-label','Command copied to clipboard')",
      );
      expect(html).toContain(
        "btn.setAttribute('title','Command copied to clipboard')",
      );
      expect(html).toContain(
        "cmdEl.setAttribute('aria-label','Command copied to clipboard')",
      );
      expect(html).toContain(
        "cmdEl.setAttribute('title','Command copied to clipboard')",
      );
      expect(html).toContain("fallbackCopy");
      expect(html).toContain("Failed to copy command to clipboard");
      expect(html).toContain("Command copied to clipboard");
      expect(html).toContain('role="tablist"');
      expect(html).toContain('aria-orientation="horizontal"');
      expect(html).toContain('role="tabpanel"');
      expect(html).toContain('id="curl-tabpanel"');
      expect(html).toContain('aria-labelledby="tab-health"');
      expect(html).toContain('aria-controls="curl-tabpanel"');
      expect(html).toContain('aria-atomic="true"');
      expect(html).toContain("cmd-tab");
      expect(html).toContain('tabindex="0"');
      expect(html).toContain('tabindex="-1"');
      expect(html).toContain("handleTabKeydown");
      expect(html).toContain("e.key==='ArrowRight'");
      expect(html).toContain("e.key==='ArrowLeft'");
      expect(html).toContain("getCopyLabel");
      expect(html).toContain("resetCopyBtn");
      expect(html).toContain("resetCopyBtn()");
      expect(html).toContain("btn.setAttribute('aria-label',lbl)");
      expect(html).toContain('kbd class="kbd-hint"');
      expect(html).toContain('id="kbd-esc"');
      expect(html).toContain('.kbd-hint.active');
      expect(html).toContain("kbd.classList.add");
      expect(html).toContain('title="Press C to copy command"');
      expect(html).toContain('aria-label="Keyboard shortcut: press C"');
      expect(html).toContain('aria-keyshortcuts="c"');
      expect(html).toContain('aria-keyshortcuts="o"');
      expect(html).toContain('aria-keyshortcuts="1"');
      expect(html).toContain('aria-keyshortcuts="2"');
      expect(html).toContain('aria-keyshortcuts="3"');
      expect(html).toContain('Press 1 to select tab');
      expect(html).toContain('Press 2 to select tab');
      expect(html).toContain('Press 3 to select tab');
      expect(html).toContain('Press O to open in new tab');
      expect(html).toContain("e.key==='1'");
      expect(html).toContain("e.key==='o'");
      expect(html).toContain("max-width: 480px");
      expect(html).toContain(".code-box{flex-direction:column;align-items:stretch}");
      expect(html).toContain(".code-box>div{justify-content:flex-end}");
      expect(html).toContain("forced-colors: active");
      expect(html).toContain(".discovery-nav a{transition:color 0.15s ease}");
      expect(html).toContain("prefers-reduced-motion: reduce");
      expect(html).toContain(".copy-btn,.cmd-tab,.kbd-hint,code[role=\"button\"],.discovery-nav a{transition:none!important}");
      expect(html).toContain("status.innerText=''");
      expect(html).toContain("status.innerText='Selected '+path+' endpoint'");
      expect(html).toContain(
        'title="Query service health status and timestamp (GET /health)"',
      );
      expect(html).toContain(
        'aria-label="Query service health status and timestamp (GET /health)"',
      );
      expect(html).toContain(
        'aria-label="Query x402 merchant discovery metadata &amp; pricing (GET /.well-known/x402.json)"',
      );
      expect(html).toContain(
        'aria-label="Query A2A Agent Card capabilities manifest (GET /.well-known/agent-card.json)"',
      );
      expect(html).toContain("e.key==='c'");
      expect(html).toContain("e.key==='Escape'");
      expect(html).toContain("resetCopyBtn(true)");
      expect(html).toContain("wasActive");
      expect(html).toContain("Status reset");
      expect(html).toContain('id="endpoint-link"');
      expect(html).toContain('target="_blank"');
      expect(html).toContain('rel="noopener noreferrer"');
      expect(html).toContain('aria-label="Open GET /health in browser tab"');
      expect(html).toContain('title="Open GET /health in browser tab"');
      expect(html).toContain('role="button"');
      expect(html).toContain('handleCodeKeydown');
      expect(html).toContain('cursor:pointer');
      expect(html).toContain('click or press Enter to copy');
      expect(html).toContain('code:focus-visible');
      expect(html).toContain('code[role="button"]:hover');
      expect(html).toContain('code[role="button"]:focus-visible{background:#1e293b}');
      expect(html).toContain('code[role="button"]:active{background:#334155}');
      expect(html).toContain('.code-box code:focus-visible');
      expect(html).toContain('code[role="button"]:active,.cmd-tab:active');
      expect(html).toContain("code.copied");
      expect(html).toContain("code.failed");
      expect(html).toContain("code.copied,code.failed{outline:2px solid Highlight}");
      expect(html).toContain('role="note"');
      expect(html).toContain('aria-label="Available keyboard shortcuts"');
      expect(html).toContain('style="font-size:.7rem;color:#94a3b8;margin-top:.375rem;display:flex;align-items:center;gap:.25rem"');
      expect(html).not.toContain("#64748b");
      expect(html).toContain("tabs[num].focus()");
      expect(html).toContain("openLink.focus()");
      expect(html).toContain("copyBtn.focus()");
      expect(html).toContain("announceOpen()");
      expect(html).toContain("Opening GET '+targetPath+' in new tab");
      expect(html).toContain('href="/health" target="_blank" rel="noopener noreferrer" onclick="announceOpen(\'/health\')"');
      expect(html).toContain('title="View health check status (opens in new tab)"');
      expect(html).toContain('aria-label="View health check status (opens in new tab)"');
      expect(html).toContain('href="/.well-known/x402.json" target="_blank" rel="noopener noreferrer" onclick="announceOpen(\'/.well-known/x402.json\')"');
      expect(html).toContain('title="View x402 merchant discovery metadata (opens in new tab)"');
      expect(html).toContain('aria-label="View x402 merchant discovery metadata (opens in new tab)"');
      expect(html).toContain('href="/.well-known/agent-card.json" target="_blank" rel="noopener noreferrer" onclick="announceOpen(\'/.well-known/agent-card.json\')"');
      expect(html).toContain('title="View A2A Agent Card manifest (opens in new tab)"');
      expect(html).toContain('aria-label="View A2A Agent Card manifest (opens in new tab)"');
      expect(html).toContain('function announceOpen(path){var targetPath=path||currentPath;var openLink=document.getElementById(\'endpoint-link\');');
      expect(html).toContain('kbd.classList.add(\'active\')');
      expect(html).toContain('viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"');
      expect(html).toContain('.method-badge{background:#0369a1');
      expect(html).toContain('.method-badge,.badge{outline:1px solid Highlight}');
      expect(html).toContain('<span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span>');
      expect(html).toContain('.badge{background:#14532d;color:#86efac');
      expect(html).toContain('.copy-btn.copied{background:#14532d;color:#86efac}');
      expect(html).toContain('.copy-btn.failed{background:#7f1d1d;color:#fecaca}');
      expect(html).toContain('title="System status: Operational"');
      expect(html).toContain('<nav aria-label="Discovery & System Links" class="discovery-nav">');
      expect(html).toContain('.discovery-nav a:focus-visible{outline:2px solid Highlight}');
      expect(html).toContain("var discLinks=Array.from(document.querySelectorAll('.discovery-nav a'))");
      expect(html).toContain("discLinks[nextIdx].focus()");
      expect(html).toContain('id="copy-status" class="sr-only" aria-live="polite" aria-atomic="true"');
      expect(html).toContain('onkeydown="if(event.key===\' \'){event.preventDefault();this.click();}"');
    });

    it("should return JSON service info for GET / when Accept: application/json", async () => {
      const res = await app.request("/", {
        headers: { Accept: "application/json" },
      });
      expect(res.status).toBe(200);
      expect(res.headers.get("content-type")).toContain("application/json");
      const data = await res.json();
      expect(data.status).toBe("ok");
      expect(data.name).toContain("KYA Service");
      expect(data.discovery).toBeDefined();
    });
  });

  describe("404 Custom Not Found Handler Status", () => {
    it("should return custom accessible HTML 404 page for unknown routes with default headers", async () => {
      const res = await app.request("/unknown-route-test");
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("text/html");
      const html = await res.text();
      expect(html).toContain('<main id="main-content">');
      expect(html).toContain("404 — Page Not Found");
      expect(html).toContain('href="#main-content"');
      expect(html).toContain("focus-visible");
      expect(html).toContain("Return to Landing Page");
      expect(html).toContain('id="home-link"');
      expect(html).toContain('aria-keyshortcuts="h Escape"');
      expect(html).toContain('title="Return to KYA Service landing page (Press H or Esc)"');
      expect(html).toContain('aria-label="Return to KYA Service landing page (Press H or Esc)"');
      expect(html).toContain('aria-label="View health check status (Press 1, opens in new tab)"');
      expect(html).toContain('aria-label="View x402 merchant discovery metadata (Press 2, opens in new tab)"');
      expect(html).toContain('aria-label="View A2A Agent Card manifest (Press 3, opens in new tab)"');
      expect(html).toContain('kbd class="kbd-hint"');
      expect(html).toContain('Press H or Esc to return to landing page');
      expect(html).toContain('discLink.focus()');
      expect(html).toContain("e.key==='Escape'||e.key==='h'||e.key==='H'");
      expect(html).toContain("method-badge");
      expect(html).toContain("forced-colors: active");
      expect(html).toContain("prefers-reduced-motion: reduce");
      expect(html).toContain(".btn-primary,.kbd-hint,.discovery-nav a{transition:none!important}");
      expect(html).toContain(".discovery-nav a{color:#38bdf8;text-decoration:none;font-weight:500;transition:color 0.15s ease}");
      expect(html).toContain('aria-label="Active discovery endpoints"');
      expect(html).toContain('href="/health"');
      expect(html).toContain('href="/.well-known/x402.json"');
      expect(html).toContain('href="/.well-known/agent-card.json"');
      expect(html).toContain('id="status-announcer"');
      expect(html).toContain('aria-live="polite"');
      expect(html).toContain('announce(');
      expect(html).toContain("announce('Opening GET '+discLink.getAttribute('href')+' in new tab')");
      expect(html).toContain("announce('Opening GET /health in new tab',this)");
      expect(html).toContain("announce('Navigating to KYA Service landing page',this)");
      expect(html).toContain("setTimeout(function(){window.location.href='/';},50)");
      expect(html).toContain(".btn-primary,.kbd-hint.active");
      expect(html).toContain('id="home-link"');
      expect(html).toContain('onclick="announce(\'Navigating to KYA Service landing page\',this)"');
      expect(html).toContain("link.focus()");
      expect(html).toContain('Press 2 to open x402 metadata in new tab" aria-label="Keyboard shortcut: press 2"');
      expect(html).toContain('<div role="note" style="font-size:.7rem;color:#94a3b8;margin-top:.75rem;display:flex;align-items:center;gap:.25rem" aria-label="Available keyboard shortcuts">');
      expect(html).not.toContain("#64748b");
      expect(html).toContain('viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"');
      expect(html).toContain('.method-badge{background:#0369a1');
      expect(html).toContain('.method-badge{outline:1px solid Highlight}');
      expect(html).toContain('<span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span>');
      expect(html).toContain("document.querySelectorAll('.discovery-nav a')");
      expect(html).toContain("e.key==='ArrowDown'||e.key==='ArrowRight'");
      expect(html).toContain("e.key==='ArrowUp'||e.key==='ArrowLeft'");
      expect(html).toContain("links[nextIdx].focus()");
      expect(html).toContain('id="status-announcer" class="sr-only" aria-live="polite" aria-atomic="true"');
      expect(html).toContain('<meta name="theme-color" content="#0f172a">');
      expect(html).toContain("color-scheme:dark");
      expect(html).toContain("::selection{background:#0369a1;color:#ffffff}");
    });

    it("should return JSON error response for unknown routes when Accept: application/json", async () => {
      const res = await app.request("/unknown-route-test", {
        headers: { Accept: "application/json" },
      });
      expect(res.status).toBe(404);
      expect(res.headers.get("content-type")).toContain("application/json");
      const data = await res.json();
      expect(data.error).toBe("Not Found");
      expect(data.message).toBe("The requested endpoint does not exist.");
      expect(data.discovery).toBeDefined();
      expect(data.discovery.landing).toBe("/");
    });
  });

  describe("Healthcheck Endpoint Status", () => {
    it("should return HTTP 200 OK for root /health", async () => {
      const res = await app.request("/health");
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.status).toBe("healthy");
      expect(data.timestamp).toBeDefined();
      expect(new Date(data.timestamp).toString()).not.toBe("Invalid Date");
    });

    it("should return HTTP 200 OK for /api/v1/health", async () => {
      const res = await app.request("/api/v1/health");
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.status).toBe("healthy");
      expect(data.timestamp).toBeDefined();
    });

    it("should allow health checks to bypass x402 payment gate without payment headers", async () => {
      const res = await app.request("/api/v1/health");
      expect(res.status).toBe(200);
      expect(res.headers.get("X-402-Payment-Required")).toBeNull();
    });
  });

  describe("x402 Merchant Metadata & Bazaar Discovery Endpoints", () => {
    it("should serve x402 merchant discovery metadata on /.well-known/x402.json", async () => {
      const res = await app.request("/.well-known/x402.json");
      expect(res.status).toBe(200);
      expect(res.headers.get("Cache-Control")).toContain("public");
      const data = await res.json();
      expect(data.merchant).toBeDefined();
      expect(data.merchant.name).toContain("KYA Service");
      expect(data.resources).toBeInstanceOf(Array);
      expect(data.resources.length).toBeGreaterThan(0);
      expect(data.resources[0].tag).toBe("x402-global-challenge");
    });

    it("should serve agent card metadata on /.well-known/agent-card.json", async () => {
      const res = await app.request("/.well-known/agent-card.json");
      expect(res.status).toBe(200);
      const data = await res.json();
      expect(data.name).toContain("KYA Service");
      expect(data.skills).toBeInstanceOf(Array);
      expect(data.skills[0].tags).toContain("x402-global-challenge");
    });
  });

  describe("Environment Variable Validation & Defaults", () => {
    it("should validate default PORT environment configuration", () => {
      const port = parseInt(process.env.PORT || "3000", 10);
      expect(port).toBeGreaterThan(0);
      expect(port).toBeLessThanOrEqual(65535);
    });

    it("should validate screening threshold environment variable fallbacks", () => {
      const failThreshold = parseFloat(
        process.env.SCREENING_FAIL_THRESHOLD || "0.85",
      );
      const flagThreshold = parseFloat(
        process.env.SCREENING_FLAG_THRESHOLD || "0.50",
      );

      expect(failThreshold).toBeGreaterThan(0);
      expect(failThreshold).toBeLessThanOrEqual(1.0);
      expect(flagThreshold).toBeGreaterThan(0);
      expect(flagThreshold).toBeLessThan(failThreshold);
    });

    it("should default NODE_ENV to test or production safely", () => {
      const env = process.env.NODE_ENV || "development";
      expect(["development", "test", "production"]).toContain(env);
    });
  });

  describe("Caddy & x402 Header Forwardings", () => {
    it("should return 402 challenge when accessing protected API without payment header", async () => {
      const validAddress =
        "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E";
      const res = await app.request(`/api/v1/karma/${validAddress}`, {
        headers: {
          Host: "kya-service.duckdns.org",
          "X-Forwarded-Proto": "https",
          "X-Forwarded-For": "203.0.113.195",
        },
      });

      expect(res.status).toBe(402);
      const body = await res.json();
      expect(body.error).toBe("Payment Required");
      expect(body.paymentOffer).toBeDefined();
      expect(body.paymentOffer.priceMicroAlgo).toBe(1000);
      expect(body.paymentOffer.tag).toBe("x402-global-challenge");
    });

    it("should process reverse-proxy headers (Host, X-Forwarded-For, X-Forwarded-Proto) correctly", async () => {
      const res = await app.request("/api/v1/health", {
        headers: {
          Host: "kya-service.duckdns.org",
          "X-Real-IP": "198.51.100.42",
          "X-Forwarded-For": "198.51.100.42",
          "X-Forwarded-Proto": "https",
        },
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.status).toBe("healthy");
    });

    it("should honor X-Payment and return X-Payment-Receipt in response headers when valid", async () => {
      const paymentTx = "tx_deploy_caddy_test_100";
      const validAddress =
        "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E";
      const res = await app.request(`/api/v1/karma/${validAddress}`, {
        headers: {
          Host: "kya-service.duckdns.org",
          "X-Forwarded-Proto": "https",
          "X-Payment": paymentTx,
        },
      });

      expect(res.status).toBe(200);
      expect(res.headers.get("X-Payment-Receipt")).toContain(
        `receipt_${paymentTx}`,
      );
    });
  });

  describe("Verification Endpoint Input Validation", () => {
    it("should process /api/v1/verify/email/initiate via global app instance when gated with X-Payment", async () => {
      const res = await app.request("/api/v1/verify/email/initiate", {
        method: "POST",
        headers: {
          "X-Payment": "tx_verify_initiate_test_01",
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          email: "user@example.com",
          walletAddress: "KBWP7FHVYOKPNQOH7X3MLL6BHRK33WUNPHP3ZLY4JWPEGNXLNB3SNPBY6E",
        }),
      });

      expect(res.status).toBe(200);
      const json = await res.json();
      expect(json.attemptId).toBeDefined();
    });

    it("should return 400 when completing verification with an invalid wallet address format", async () => {
      const { createVerificationRoutes } =
        await import("../src/routes/verification-routes.js");
      const { VerificationService } =
        await import("../src/verification/service.js");
      const service = new VerificationService({});
      const verificationApp = createVerificationRoutes(service);

      const res = await verificationApp.request("/verify/email/complete", {
        method: "POST",
        headers: {
          "Content-Type": "application/json",
        },
        body: JSON.stringify({
          attemptId: "att_123",
          code: "123456",
          walletAddress: "INVALID_WALLET_ADDRESS",
        }),
      });

      expect(res.status).toBe(400);
      const json = await res.json();
      expect(json.error).toBe(
        "Invalid wallet address format (expected Algorand base32)",
      );
    });
  });
});
