/**
 * KYA Sanctions Screening Service — Main Entry
 *
 * Hono HTTP server with:
 * - OFAC SDN sanctions list integration
 * - Screening endpoint (wallet → sanctions check)
 * - Audit logging
 * - Watchlist refresh mechanism
 * - x402 Payment Gate middleware
 * - Karma Ledger routes
 *
 * Usage:
 *   npm install
 *   npm run dev      # Development with hot-reload
 *   npm run build    # Compile to dist/
 *   npm start        # Run in production
 */

import { Hono } from "hono";
import { cors } from "hono/cors";
import { secureHeaders } from "hono/secure-headers";
import { serve } from "@hono/node-server";
import screeningApp from "./routes/screening.js";
import walletAnalysisApp from "./routes/wallet-analysis.js";
import karmaApp from "./routes/karma.js";
import zkProofApp from "./routes/zk-proof.js";
import a2aApp from "./routes/a2a.js";
import { x402PaymentGate } from "./middleware/x402.js";
import { createVerificationRoutes } from "./routes/verification-routes.js";
import { initializeWatchlist } from "./services/watchlist-updater.js";
import { loadAuditLog, flushAuditLog, hydrateAuditLogFromSupabase } from "./services/audit.js";
import { generateSigningKey } from "./utils/crypto.js";
import { ClaimStore } from "./verification/claim-store.js";
import { AttemptStore } from "./verification/attempt-store.js";
import { InMemoryClaimStore } from "./verification/in-memory-claim-store.js";
import { InMemoryAttemptStore } from "./verification/in-memory-store.js";
import { EmailVerificationProvider } from "./verification/providers/email-provider.js";
import { VerificationService } from "./verification/service.js";
import { sendEmail } from "./utils/email.js";
import { WebhookService } from "./verification/webhook.js";
import { checkHealth } from "./services/health.js";

// Mount all apps into a single router
const app = new Hono();

// Global error handling middleware to sanitize uncaught exceptions and prevent sensitive information disclosure
app.onError((err, c) => {
  console.error(`Unhandled exception in ${c.req.method} ${c.req.path}:`, err);
  if (c.req.header("accept")?.includes("application/json") || c.req.path.startsWith("/api/")) {
    return c.json(
      {
        error: "Internal Server Error",
        message: "An unexpected error occurred while processing your request.",
      },
      500
    );
  }
  return c.text("Internal Server Error", 500);
});

// Apply secure headers middleware globally with Content-Security-Policy (CSP)
// Security: Enforces strict Content-Security-Policy to protect against XSS, unauthorized resource loading, and frame injection (clickjacking)
app.use(
  "*",
  secureHeaders({
    contentSecurityPolicy: {
      defaultSrc: ["'self'"],
      scriptSrc: ["'self'", "'unsafe-inline'"],
      styleSrc: ["'self'", "'unsafe-inline'"],
      imgSrc: ["'self'", "https://raw.githubusercontent.com", "data:"],
      connectSrc: ["'self'"],
      frameAncestors: ["'none'"],
      objectSrc: ["'none'"],
      baseUri: ["'self'"],
    },
  })
);

// Apply CORS middleware globally with restricted allowed origins
const defaultAllowedOrigins = [
  "http://localhost:3000",
  "http://127.0.0.1:3000",
  "https://kya-service.duckdns.org",
];

let cachedEnvOrigins: string | undefined = undefined;
let cachedAllowedOrigins: string[] = defaultAllowedOrigins;

/**
 * Performance optimization:
 * Memoize the parsed allowed origins array keyed by `process.env.ALLOWED_ORIGINS` string value.
 * Avoids executing string splitting, array mapping, and array filtering on every incoming CORS HTTP request across all endpoints.
 */
const getAllowedOrigins = (): string[] => {
  const envOrigins = process.env.ALLOWED_ORIGINS;
  if (envOrigins !== cachedEnvOrigins) {
    cachedEnvOrigins = envOrigins;
    if (envOrigins) {
      cachedAllowedOrigins = envOrigins
        .split(",")
        .map((origin) => origin.trim())
        .filter((origin) => origin.length > 0);
    } else {
      cachedAllowedOrigins = defaultAllowedOrigins;
    }
  }
  return cachedAllowedOrigins;
};

app.use(
  "*",
  cors({
    origin: (origin) => {
      if (!origin) return null;
      const allowed = getAllowedOrigins();
      return allowed.includes(origin) ? origin : null;
    },
    allowMethods: ["GET", "POST", "PUT", "DELETE", "OPTIONS"],
    allowHeaders: ["Content-Type", "Authorization", "X-Payment"],
    exposeHeaders: ["X-Payment-Receipt"],
    maxAge: 86400,
  }),
);

// Global health check routes (exempt)
app.get("/health", async (c) => {
  const result = await checkHealth();
  return c.json(result, result.status === 'healthy' ? 200 : 503);
});
app.get("/api/v1/health", async (c) => {
  const result = await checkHealth();
  return c.json(result, result.status === 'healthy' ? 200 : 503);
});

// Root developer landing page
app.get("/", (c) => {
  if (c.req.header("accept")?.includes("application/json")) {
    return c.json({
      name: "KYA Service — Trust Infrastructure for AI Agents",
      status: "ok",
      discovery: {
        x402: "/.well-known/x402.json",
        agentCard: "/.well-known/agent-card.json",
        health: "/health",
      },
    });
  }
  return c.html(`<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="theme-color" content="#0f172a"><title>KYA Service — Trust Infrastructure for AI Agents</title><style>
body{color-scheme:dark;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;margin:0;padding:2rem 1rem;line-height:1.5}
::selection{background:#0369a1;color:#ffffff}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}
.sr-only:focus{position:static;width:auto;height:auto;padding:.5rem;background:#38bdf8;color:#0f172a;font-weight:600;border-radius:.25rem;display:inline-block;margin-bottom:1rem}
main{max-width:680px;margin:0 auto;background:#1e293b;padding:2rem;border-radius:.75rem;border:1px solid #334155}
h1{color:#38bdf8;margin:0 0 .5rem;display:flex;align-items:center;justify-content:space-between;font-size:1.5rem}a{color:#38bdf8;text-decoration:none;font-weight:500}a:hover{text-decoration:underline}
a:focus-visible,button:focus-visible,code:focus-visible{outline:2px solid #38bdf8;outline-offset:3px;border-radius:.25rem}
code[role="button"]{transition:color 0.15s ease,background 0.15s ease,transform 0.15s ease;padding:.15rem .35rem;border-radius:.25rem}
code[role="button"]:hover{color:#38bdf8;background:#1e293b}
code[role="button"]:focus-visible{background:#1e293b}
code[role="button"]:active{background:#334155}
code[role="button"]:active,.cmd-tab:active{transform:scale(0.98)}
code.copied{color:#4ade80!important}
code.failed{color:#fca5a5!important}
.badge{background:#14532d;color:#86efac;font-size:.75rem;padding:.2rem .5rem;border-radius:99px;font-weight:600}
ul{padding-left:1.25rem}li{margin-bottom:.5rem}
.method-badge{background:#0369a1;color:#ffffff;font-size:.65rem;font-weight:700;padding:.1rem .35rem;border-radius:.25rem;margin-right:.4rem;display:inline-block;vertical-align:middle}
.code-box{background:#0f172a;padding:.75rem 1rem;border-radius:.5rem;border:1px solid #334155;display:flex;align-items:center;justify-content:space-between;gap:.5rem}
.copy-btn{background:#334155;color:#f8fafc;border:none;padding:.35rem .75rem;border-radius:.375rem;cursor:pointer;font-size:.75rem;font-weight:500;white-space:nowrap;flex-shrink:0;transition:all 0.15s ease;display:inline-flex;align-items:center;gap:.35rem}
.copy-btn:hover{background:#475569}
.copy-btn:active{transform:scale(0.96)}
.copy-btn.copied{background:#14532d;color:#86efac}
.copy-btn.failed{background:#7f1d1d;color:#fecaca}
.cmd-tab{background:#0f172a;color:#94a3b8;border:1px solid #334155;padding:.2rem .5rem;border-radius:.375rem;cursor:pointer;font-size:.75rem;font-weight:500;transition:all 0.15s ease}
.cmd-tab:hover{color:#f8fafc;border-color:#475569}
.cmd-tab.active{background:#334155;color:#38bdf8;border-color:#38bdf8}
.cmd-tab:focus-visible{outline:2px solid #38bdf8;outline-offset:2px}
.kbd-hint{font-family:inherit;font-size:.65rem;background:#0f172a;border:1px solid #475569;padding:0 .25rem;border-radius:.2rem;color:#94a3b8;margin-left:.25rem;transition:all 0.15s ease}
.kbd-hint.active{background:#38bdf8;color:#0f172a;border-color:#38bdf8}
@media (max-width: 480px){.code-box{flex-direction:column;align-items:stretch}.code-box>div{justify-content:flex-end}}
@media (forced-colors: active){.cmd-tab.active,.kbd-hint.active{outline:2px solid Highlight;border-color:Highlight}.copy-btn.copied,.copy-btn.failed,code.copied,code.failed{outline:2px solid Highlight}.code-box code:focus-visible{outline:2px solid Highlight}.discovery-nav a:focus-visible{outline:2px solid Highlight}.method-badge,.badge{outline:1px solid Highlight}}
.discovery-nav a{transition:color 0.15s ease}
@media (prefers-reduced-motion: reduce){.copy-btn,.cmd-tab,.kbd-hint,code[role="button"],.discovery-nav a{transition:none!important}code[role="button"]:active,.cmd-tab:active,.copy-btn:active{transform:none!important}}
footer{margin-top:1.5rem;border-top:1px solid #334155;padding-top:1rem;color:#94a3b8;font-size:.875rem}
</style></head><body><a href="#main-content" class="sr-only">Skip to main content</a><main id="main-content"><header><h1>KYA Service <span class="badge" role="status" title="System status: Operational" aria-label="System status: Operational">● Operational</span></h1><p>Trust Infrastructure for AI Agents — On-chain Karma, ZK Identity & Sanctions Screening.</p></header>
<nav aria-label="Discovery & System Links" class="discovery-nav"><h2 style="font-size:1.1rem;color:#94a3b8">Discovery Links</h2><ul><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/health" target="_blank" rel="noopener noreferrer" onclick="announceOpen('/health')" title="View health check status (opens in new tab)" aria-label="View health check status (opens in new tab)">/health<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg></a> — Service Health & Timestamp</li><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/.well-known/x402.json" target="_blank" rel="noopener noreferrer" onclick="announceOpen('/.well-known/x402.json')" title="View x402 merchant discovery metadata (opens in new tab)" aria-label="View x402 merchant discovery metadata (opens in new tab)">/.well-known/x402.json<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg></a> — x402 Merchant Metadata</li><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/.well-known/agent-card.json" target="_blank" rel="noopener noreferrer" onclick="announceOpen('/.well-known/agent-card.json')" title="View A2A Agent Card manifest (opens in new tab)" aria-label="View A2A Agent Card manifest (opens in new tab)">/.well-known/agent-card.json<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg></a> — Agent Card Capabilities Manifest</li></ul></nav>
<section aria-label="Quick Start API Example"><h2 style="font-size:1.1rem;color:#94a3b8;margin-top:1.5rem;margin-bottom:.5rem">Quick Start Command</h2><div role="tablist" aria-label="Quick start endpoint selector" aria-orientation="horizontal" style="display:flex;gap:.375rem;margin-bottom:.5rem"><button type="button" role="tab" id="tab-health" aria-selected="true" tabindex="0" aria-controls="curl-tabpanel" aria-keyshortcuts="1" class="cmd-tab active" title="Query service health status and timestamp (GET /health)" aria-label="Query service health status and timestamp (GET /health)" onclick="setCmd('/health',this)" onkeydown="handleTabKeydown(event,this)">/health<kbd class="kbd-hint" title="Press 1 to select tab" aria-label="Keyboard shortcut: press 1">1</kbd></button><button type="button" role="tab" id="tab-x402" aria-selected="false" tabindex="-1" aria-controls="curl-tabpanel" aria-keyshortcuts="2" class="cmd-tab" title="Query x402 merchant discovery metadata &amp; pricing (GET /.well-known/x402.json)" aria-label="Query x402 merchant discovery metadata &amp; pricing (GET /.well-known/x402.json)" onclick="setCmd('/.well-known/x402.json',this)" onkeydown="handleTabKeydown(event,this)">x402.json<kbd class="kbd-hint" title="Press 2 to select tab" aria-label="Keyboard shortcut: press 2">2</kbd></button><button type="button" role="tab" id="tab-agent" aria-selected="false" tabindex="-1" aria-controls="curl-tabpanel" aria-keyshortcuts="3" class="cmd-tab" title="Query A2A Agent Card capabilities manifest (GET /.well-known/agent-card.json)" aria-label="Query A2A Agent Card capabilities manifest (GET /.well-known/agent-card.json)" onclick="setCmd('/.well-known/agent-card.json',this)" onkeydown="handleTabKeydown(event,this)">agent-card.json<kbd class="kbd-hint" title="Press 3 to select tab" aria-label="Keyboard shortcut: press 3">3</kbd></button></div><div id="curl-tabpanel" role="tabpanel" aria-labelledby="tab-health" aria-live="polite" aria-atomic="true" class="code-box"><code id="curl-cmd" role="button" tabindex="0" onclick="copyCmd()" onkeydown="handleCodeKeydown(event)" title="Click or press Enter to copy command" aria-label="cURL health check command, click or press Enter to copy" style="color:#e2e8f0;font-size:.875rem;word-break:break-all;cursor:pointer">curl -s /health</code><div style="display:inline-flex;align-items:center;gap:.375rem;flex-shrink:0"><a id="endpoint-link" href="/health" target="_blank" rel="noopener noreferrer" onclick="announceOpen()" onkeydown="if(event.key===' '){event.preventDefault();this.click();}" aria-keyshortcuts="o" title="Open GET /health in browser tab" aria-label="Open GET /health in browser tab" class="copy-btn" style="text-decoration:none"><svg width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg><span>Open</span><kbd class="kbd-hint" title="Press O to open in new tab" aria-label="Keyboard shortcut: press O">O</kbd></a><button id="copy-btn" type="button" aria-keyshortcuts="c" onclick="copyCmd()" title="Copy cURL health check command" aria-label="Copy cURL health check command" class="copy-btn"><svg id="copy-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg><span id="copy-btn-text">Copy</span><kbd class="kbd-hint" title="Press C to copy command" aria-label="Keyboard shortcut: press C">C</kbd></button></div></div><div role="note" style="font-size:.7rem;color:#94a3b8;margin-top:.375rem;display:flex;align-items:center;gap:.25rem" aria-label="Available keyboard shortcuts"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M6 12h.01M18 12h.01M8 16h8"></path></svg><span>Shortcuts: <kbd class="kbd-hint">1</kbd>-<kbd class="kbd-hint">3</kbd> switch tabs &bull; <kbd class="kbd-hint">C</kbd> copy &bull; <kbd class="kbd-hint">O</kbd> open &bull; <kbd id="kbd-esc" class="kbd-hint">Esc</kbd> reset</span></div><div id="copy-status" class="sr-only" aria-live="polite" aria-atomic="true"></div></section>
<footer><p>Protected by x402 micro-payments on Algorand. Built with Hono & TypeScript.</p></footer></main><script>var currentPath='/health';var copyTimer=null;var copySvg='<svg id="copy-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="9" y="9" width="13" height="13" rx="2" ry="2"></rect><path d="M5 15H4a2 2 0 0 1-2-2V4a2 2 0 0 1 2-2h9a2 2 0 0 1 2 2v1"></path></svg>';function setIcon(svg){var iconEl=document.getElementById('copy-btn-icon');if(iconEl&&iconEl.parentNode){var temp=document.createElement('div');temp.innerHTML=svg;if(temp.firstChild)iconEl.parentNode.replaceChild(temp.firstChild,iconEl);}}function getCopyLabel(){return currentPath==='/health'?'Copy cURL health check command':'Copy cURL '+currentPath+' command';}function resetCopyBtn(announce){var btn=document.getElementById('copy-btn');var wasActive=!!copyTimer||(btn&&(btn.classList.contains('copied')||btn.classList.contains('failed')));if(copyTimer){clearTimeout(copyTimer);copyTimer=null;}var cmdEl=document.getElementById('curl-cmd');if(cmdEl){cmdEl.classList.remove('copied','failed');}var btnText=document.getElementById('copy-btn-text')||btn;if(btn){btn.classList.remove('copied','failed');btn.setAttribute('aria-label',getCopyLabel());btn.setAttribute('title',getCopyLabel());}if(btnText){btnText.innerText='Copy';}setIcon(copySvg);var status=document.getElementById('copy-status');if(status){status.innerText='';if(announce){setTimeout(function(){if(status)status.innerText=wasActive?'Status reset':'Interface in default state';},10);}}updateCmdText();}function setCmd(path,btn){currentPath=path;var tabs=document.querySelectorAll('.cmd-tab');for(var i=0;i<tabs.length;i++){tabs[i].classList.remove('active');tabs[i].setAttribute('aria-selected','false');tabs[i].setAttribute('tabindex','-1');}resetCopyBtn();if(btn){btn.classList.add('active');btn.setAttribute('aria-selected','true');btn.setAttribute('tabindex','0');var kbd=btn.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}var panel=document.getElementById('curl-tabpanel');if(panel&&btn.id){panel.setAttribute('aria-labelledby',btn.id);}var status=document.getElementById('copy-status');if(status){status.innerText='';setTimeout(function(){if(status)status.innerText='Selected '+path+' endpoint';},10);}}updateCmdText();}function handleTabKeydown(e,btn){var tabs=Array.from(document.querySelectorAll('.cmd-tab'));var idx=tabs.indexOf(btn);if(idx===-1)return;var nextIdx=-1;if(e.key==='ArrowRight'||e.key==='ArrowDown'){nextIdx=(idx+1)%tabs.length;}else if(e.key==='ArrowLeft'||e.key==='ArrowUp'){nextIdx=(idx-1+tabs.length)%tabs.length;}else if(e.key==='Home'){nextIdx=0;}else if(e.key==='End'){nextIdx=tabs.length-1;}if(nextIdx!==-1){e.preventDefault();tabs[nextIdx].focus();tabs[nextIdx].click();}}function handleCodeKeydown(e){if(e.key==='Enter'||e.key===' '){e.preventDefault();copyCmd();}}function updateCmdText(){var origin=(window.location&&window.location.origin)?window.location.origin:'';var fullUrl=origin?origin+currentPath:currentPath;var cmdEl=document.getElementById('curl-cmd');if(cmdEl){cmdEl.innerText='curl -s '+fullUrl;var cmdLbl='cURL '+currentPath+' command, click or press Enter to copy';cmdEl.setAttribute('aria-label',cmdLbl);cmdEl.setAttribute('title',cmdLbl);}var openLink=document.getElementById('endpoint-link');if(openLink){openLink.setAttribute('href',fullUrl);var openLbl='Open GET '+currentPath+' in browser tab';openLink.setAttribute('aria-label',openLbl);openLink.setAttribute('title',openLbl);}var btn=document.getElementById('copy-btn');if(btn&&!btn.classList.contains('copied')&&!btn.classList.contains('failed')){var lbl=getCopyLabel();btn.setAttribute('aria-label',lbl);btn.setAttribute('title',lbl);}}if(document.readyState==='loading'){document.addEventListener('DOMContentLoaded',updateCmdText);}else{updateCmdText();}function copyCmd(){var origin=(window.location&&window.location.origin)?window.location.origin:'';var cmdEl=document.getElementById('curl-cmd');var cmd=cmdEl?cmdEl.innerText:('curl -s '+(origin?origin+currentPath:currentPath));var btn=document.getElementById('copy-btn');if(btn){var kbd=btn.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}}var btnText=document.getElementById('copy-btn-text')||btn;var status=document.getElementById('copy-status');var checkSvg='<svg id="copy-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><polyline points="20 6 9 17 4 12"></polyline></svg>';var errorSvg='<svg id="copy-btn-icon" width="14" height="14" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><circle cx="12" cy="12" r="10"></circle><line x1="12" y1="8" x2="12" y2="12"></line><line x1="12" y1="16" x2="12.01" y2="16"></line></svg>';function onSuccess(){if(cmdEl){cmdEl.classList.remove('failed');cmdEl.classList.add('copied');cmdEl.setAttribute('aria-label','Command copied to clipboard');cmdEl.setAttribute('title','Command copied to clipboard');}if(btn){btn.classList.remove('failed');btn.classList.add('copied');btn.setAttribute('aria-label','Command copied to clipboard');btn.setAttribute('title','Command copied to clipboard');}if(btnText){btnText.innerText='Copied!';}setIcon(checkSvg);if(status){status.innerText='';setTimeout(function(){if(status)status.innerText='Command copied to clipboard';},10);}if(copyTimer){clearTimeout(copyTimer);}copyTimer=setTimeout(resetCopyBtn,2000);}function onError(){if(cmdEl){cmdEl.classList.remove('copied');cmdEl.classList.add('failed');cmdEl.setAttribute('aria-label','Failed to copy command to clipboard');cmdEl.setAttribute('title','Failed to copy command to clipboard');}if(btn){btn.classList.remove('copied');btn.classList.add('failed');btn.setAttribute('aria-label','Failed to copy command to clipboard');btn.setAttribute('title','Failed to copy command to clipboard');}if(btnText){btnText.innerText='Failed';}setIcon(errorSvg);if(status){status.innerText='';setTimeout(function(){if(status)status.innerText='Failed to copy command to clipboard';},10);}if(copyTimer){clearTimeout(copyTimer);}copyTimer=setTimeout(resetCopyBtn,2000);}function fallbackCopy(text){try{var ta=document.createElement('textarea');ta.value=text;ta.style.position='fixed';ta.style.opacity='0';document.body.appendChild(ta);ta.focus();ta.select();var ok=document.execCommand('copy');document.body.removeChild(ta);return ok;}catch(e){return false;}}if(!navigator.clipboard||!navigator.clipboard.writeText){if(fallbackCopy(cmd)){onSuccess();}else{onError();}return;}navigator.clipboard.writeText(cmd).then(onSuccess).catch(function(){if(fallbackCopy(cmd)){onSuccess();}else{onError();}})}function announceOpen(path){var targetPath=path||currentPath;var openLink=document.getElementById('endpoint-link');if(openLink&&!path){var kbd=openLink.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}}var status=document.getElementById('copy-status');if(status){status.innerText='';setTimeout(function(){if(status)status.innerText='Opening GET '+targetPath+' in new tab';},10);}}document.addEventListener('keydown',function(e){if(!e.ctrlKey&&!e.metaKey&&!e.altKey){var t=document.activeElement?document.activeElement.tagName.toLowerCase():'';if(t!=='input'&&t!=='textarea'){var discLinks=Array.from(document.querySelectorAll('.discovery-nav a'));var curIdx=discLinks.indexOf(document.activeElement);if(curIdx!==-1&&(e.key==='ArrowDown'||e.key==='ArrowRight'||e.key==='ArrowUp'||e.key==='ArrowLeft'||e.key==='Home'||e.key==='End')){e.preventDefault();var nextIdx=curIdx;if(e.key==='ArrowDown'||e.key==='ArrowRight'){nextIdx=(curIdx+1)%discLinks.length;}else if(e.key==='ArrowUp'||e.key==='ArrowLeft'){nextIdx=(curIdx-1+discLinks.length)%discLinks.length;}else if(e.key==='Home'){nextIdx=0;}else if(e.key==='End'){nextIdx=discLinks.length-1;}discLinks[nextIdx].focus();}else if(e.key==='Escape'){var kbd=document.getElementById('kbd-esc');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}resetCopyBtn(true);}else if(e.key==='c'||e.key==='C'){var copyBtn=document.getElementById('copy-btn');if(copyBtn){var kbd=copyBtn.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}copyBtn.focus();}copyCmd();}else if(e.key==='o'||e.key==='O'){var openLink=document.getElementById('endpoint-link');if(openLink){var kbd=openLink.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}openLink.focus();announceOpen();window.open(openLink.href,'_blank','noopener,noreferrer');}}else if(e.key==='1'||e.key==='2'||e.key==='3'){var num=parseInt(e.key,10)-1;var tabs=document.querySelectorAll('.cmd-tab');if(tabs[num]){var kbd=tabs[num].querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}tabs[num].focus();tabs[num].click();}}}}});</script></body></html>`);
});

// Custom 404 handler with content negotiation and accessibility landmarks
app.notFound((c) => {
  if (c.req.header("accept")?.includes("application/json")) {
    return c.json(
      {
        error: "Not Found",
        message: "The requested endpoint does not exist.",
        discovery: { landing: "/", health: "/health" },
      },
      404,
    );
  }
  return c.html(
    `<!DOCTYPE html><html lang="en"><head><meta charset="UTF-8"><meta name="viewport" content="width=device-width, initial-scale=1.0"><meta name="theme-color" content="#0f172a"><title>404 — Page Not Found | KYA Service</title><style>
body{color-scheme:dark;font-family:system-ui,-apple-system,sans-serif;background:#0f172a;color:#f8fafc;margin:0;padding:2rem 1rem;line-height:1.5}
::selection{background:#0369a1;color:#ffffff}
.sr-only{position:absolute;width:1px;height:1px;padding:0;margin:-1px;overflow:hidden;clip:rect(0,0,0,0);white-space:nowrap;border-width:0}
.sr-only:focus{position:static;width:auto;height:auto;padding:.5rem;background:#38bdf8;color:#0f172a;font-weight:600;border-radius:.25rem;display:inline-block;margin-bottom:1rem}
main{max-width:540px;margin:4rem auto 0;background:#1e293b;padding:2rem;border-radius:.75rem;border:1px solid #334155;text-align:center}
h1{color:#38bdf8;margin:0 0 .5rem;font-size:1.75rem}
p{color:#94a3b8;margin-bottom:1.5rem}
.btn-primary{color:#0f172a;background:#38bdf8;padding:.6rem 1.2rem;border-radius:.375rem;text-decoration:none;font-weight:600;display:inline-flex;align-items:center;gap:.375rem;justify-content:center;transition:all 0.15s ease}
.btn-primary:hover{background:#7dd3fc}
.btn-primary:active{transform:scale(0.97)}
.method-badge{background:#0369a1;color:#ffffff;font-size:.65rem;font-weight:700;padding:.1rem .35rem;border-radius:.25rem;margin-right:.4rem;display:inline-block;vertical-align:middle}
.kbd-hint{font-family:inherit;font-size:.65rem;background:#0f172a;border:1px solid #475569;padding:0 .25rem;border-radius:.2rem;color:#94a3b8;margin-left:.25rem;transition:all 0.15s ease}
.kbd-hint.active{background:#38bdf8;color:#0f172a;border-color:#38bdf8}
@media (forced-colors: active){.btn-primary,.kbd-hint.active{outline:2px solid Highlight;border:1px solid Highlight}.discovery-nav a:focus-visible{outline:2px solid Highlight}.method-badge{outline:1px solid Highlight}}
@media (prefers-reduced-motion: reduce){.btn-primary,.kbd-hint,.discovery-nav a{transition:none!important}.btn-primary:active{transform:none!important}}
a:focus-visible{outline:2px solid #38bdf8;outline-offset:3px}
.discovery-nav{margin-top:1.5rem;text-align:left;border-top:1px solid #334155;padding-top:1rem}
.discovery-nav h2{font-size:.875rem;color:#94a3b8;margin:0 0 .5rem;font-weight:600}
.discovery-nav ul{padding-left:1.25rem;margin:0;color:#94a3b8;font-size:.875rem}
.discovery-nav li{margin-bottom:.25rem}
.discovery-nav a{color:#38bdf8;text-decoration:none;font-weight:500;transition:color 0.15s ease}
.discovery-nav a:hover{text-decoration:underline}
</style></head><body><a href="#main-content" class="sr-only">Skip to main content</a><main id="main-content"><h1>404 — Page Not Found</h1><p>The requested endpoint or page does not exist on this service.</p><a href="/" id="home-link" aria-describedby="home-link-desc" aria-keyshortcuts="h Escape" title="Return to KYA Service landing page (Press H or Esc)" aria-label="Return to KYA Service landing page (Press H or Esc)" class="btn-primary" onclick="announce('Navigating to KYA Service landing page',this)" onkeydown="if(event.key===' '){event.preventDefault();this.click();}"><span>Return to Landing Page</span><kbd class="kbd-hint" title="Press H or Esc to return to landing page" aria-label="Keyboard shortcut: press H or Esc">H</kbd></a><span id="home-link-desc" class="sr-only">Press H or Escape key to return to landing page</span><nav aria-label="Active discovery endpoints" class="discovery-nav"><h2>Quick discovery endpoints:</h2><ul><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/health" id="disc-link-1" target="_blank" rel="noopener noreferrer" aria-keyshortcuts="1" title="View health check status (Press 1, opens in new tab)" aria-label="View health check status (Press 1, opens in new tab)" onclick="announce('Opening GET /health in new tab',this)">/health<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg><kbd class="kbd-hint" title="Press 1 to open health check in new tab" aria-label="Keyboard shortcut: press 1">1</kbd></a> — Service Health</li><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/.well-known/x402.json" id="disc-link-2" target="_blank" rel="noopener noreferrer" aria-keyshortcuts="2" title="View x402 merchant discovery metadata (Press 2, opens in new tab)" aria-label="View x402 merchant discovery metadata (Press 2, opens in new tab)" onclick="announce('Opening GET /.well-known/x402.json in new tab',this)">/.well-known/x402.json<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg><kbd class="kbd-hint" title="Press 2 to open x402 metadata in new tab" aria-label="Keyboard shortcut: press 2">2</kbd></a> — x402 Merchant Metadata</li><li><span class="method-badge" title="HTTP GET method" aria-label="HTTP GET method">GET</span><a href="/.well-known/agent-card.json" id="disc-link-3" target="_blank" rel="noopener noreferrer" aria-keyshortcuts="3" title="View A2A Agent Card manifest (Press 3, opens in new tab)" aria-label="View A2A Agent Card manifest (Press 3, opens in new tab)" onclick="announce('Opening GET /.well-known/agent-card.json in new tab',this)">/.well-known/agent-card.json<svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true" style="margin-left:.25rem;vertical-align:middle"><path d="M18 13v6a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2V8a2 2 0 0 1 2-2h6"></path><polyline points="15 3 21 3 21 9"></polyline><line x1="10" y1="14" x2="21" y2="3"></line></svg><kbd class="kbd-hint" title="Press 3 to open agent card in new tab" aria-label="Keyboard shortcut: press 3">3</kbd></a> — Agent Card Manifest</li></ul><div role="note" style="font-size:.7rem;color:#94a3b8;margin-top:.75rem;display:flex;align-items:center;gap:.25rem" aria-label="Available keyboard shortcuts"><svg width="12" height="12" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="2" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true"><rect x="2" y="4" width="20" height="16" rx="2"></rect><path d="M6 8h.01M10 8h.01M14 8h.01M18 8h.01M18 12h.01M8 16h8"></path></svg><span>Shortcuts: <kbd class="kbd-hint">H</kbd>/<kbd class="kbd-hint">Esc</kbd> landing &bull; <kbd class="kbd-hint">1</kbd> health &bull; <kbd class="kbd-hint">2</kbd> x402 &bull; <kbd class="kbd-hint">3</kbd> agent-card</span></div></nav><div id="status-announcer" class="sr-only" aria-live="polite" aria-atomic="true"></div></main><script>function announce(msg,el){if(el){var kbd=el.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}}var s=document.getElementById('status-announcer');if(s){s.innerText='';setTimeout(function(){if(s)s.innerText=msg;},10);}}document.addEventListener('keydown',function(e){if(!e.ctrlKey&&!e.metaKey&&!e.altKey){var t=document.activeElement?document.activeElement.tagName.toLowerCase():'';if(t!=='input'&&t!=='textarea'){var links=Array.from(document.querySelectorAll('.discovery-nav a'));var curIdx=links.indexOf(document.activeElement);if(curIdx!==-1&&(e.key==='ArrowDown'||e.key==='ArrowRight'||e.key==='ArrowUp'||e.key==='ArrowLeft'||e.key==='Home'||e.key==='End')){e.preventDefault();var nextIdx=curIdx;if(e.key==='ArrowDown'||e.key==='ArrowRight'){nextIdx=(curIdx+1)%links.length;}else if(e.key==='ArrowUp'||e.key==='ArrowLeft'){nextIdx=(curIdx-1+links.length)%links.length;}else if(e.key==='Home'){nextIdx=0;}else if(e.key==='End'){nextIdx=links.length-1;}links[nextIdx].focus();}else if(e.key==='Escape'||e.key==='h'||e.key==='H'){var link=document.getElementById('home-link');if(link){var kbd=link.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}link.focus();announce('Navigating to KYA Service landing page');setTimeout(function(){window.location.href='/';},50);}}else if(e.key==='1'||e.key==='2'||e.key==='3'){var discLink=document.getElementById('disc-link-'+e.key);if(discLink){var kbd=discLink.querySelector('.kbd-hint');if(kbd){kbd.classList.add('active');setTimeout(function(){kbd.classList.remove('active');},200);}discLink.focus();announce('Opening GET '+discLink.getAttribute('href')+' in new tab');window.open(discLink.href,'_blank','noopener,noreferrer');}}}});</script></body></html>`,
    404,
  );
});

// ─── x402 Merchant Metadata & Bazaar Discovery Endpoints ───────────────
const logoUrl =
  "https://raw.githubusercontent.com/IcanBENCHurCAT/kya/main/docs/kya_architecture_infographic.jpg";

const x402MetadataHandler = (c: any) => {
  c.header("Cache-Control", "public, max-age=3600, s-maxage=86400");
  const host = c.req.header("host") || "kya-service.duckdns.org";
  const baseUrl = host.includes("http") ? host : `https://${host}`;

  return c.json({
    merchant: {
      name: "KYA Service — Trust Infrastructure for AI Agents",
      description:
        "On-chain Karma reputation ledgers, pre-flight A2A risk handshakes, zero-knowledge identity assertions, and multi-source sanctions screening gated by x402 micro-payments.",
      icon: logoUrl,
      image: logoUrl,
      iconUrl: logoUrl,
      icon_url: logoUrl,
      avatar: logoUrl,
      avatarUrl: logoUrl,
      contact: "support@kya.network",
    },
    image: logoUrl,
    icon: logoUrl,
    resources: [
      {
        path: "/api/v1/karma/:address",
        url: `${baseUrl}/api/v1/karma/AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA`,
        description:
          "Query agent Karma score, tier, risk flags, and event history.",
        methods: ["GET"],
        networks: ["algorand:mainnet", "algorand:testnet"],
        tag: "x402-global-challenge",
      },
      {
        path: "/api/v1/a2a/handshake",
        url: `${baseUrl}/api/v1/a2a/handshake`,
        description:
          "Execute machine-to-machine pre-flight risk evaluation and issue Ed25519-signed W3C Verifiable Credentials.",
        methods: ["POST"],
        networks: ["algorand:mainnet", "algorand:testnet"],
        tag: "x402-global-challenge",
      },
      {
        path: "/api/v1/verify/zk-proof",
        url: `${baseUrl}/api/v1/verify/zk-proof`,
        description:
          "Submit Groth16 Zero-Knowledge identity proof payloads (zero PII on-chain).",
        methods: ["POST"],
        networks: ["algorand:mainnet", "algorand:testnet"],
        tag: "x402-global-challenge",
      },
      {
        path: "/api/v1/screen",
        url: `${baseUrl}/api/v1/screen`,
        description:
          "Screen wallet address or beneficial owner identity against sanctions watchlists.",
        methods: ["POST"],
        networks: ["algorand:mainnet", "algorand:testnet"],
        tag: "x402-global-challenge",
      },
    ],
  });
};

app.get("/.well-known/x402.json", x402MetadataHandler);
app.get("/.well-known/x402", x402MetadataHandler);

app.get("/.well-known/agent-card.json", (c) => {
  c.header("Cache-Control", "public, max-age=3600, s-maxage=86400");
  const host = c.req.header("host") || "kya-service.duckdns.org";
  const baseUrl = host.includes("http") ? host : `https://${host}`;

  return c.json({
    name: "KYA Service — Trust Infrastructure for AI Agents",
    description:
      "On-chain Karma reputation ledgers, pre-flight A2A risk handshakes, zero-knowledge identity assertions, and multi-source sanctions screening gated by x402 micro-payments.",
    icon: logoUrl,
    image: logoUrl,
    iconUrl: logoUrl,
    avatarUrl: logoUrl,
    version: "1.0.0",
    url: baseUrl,
    supportedInterfaces: [
      {
        url: `${baseUrl}/api/v1/karma/{address}`,
        protocolBinding: "HTTP",
        protocolVersion: "1.1",
      },
      {
        url: `${baseUrl}/api/v1/a2a/handshake`,
        protocolBinding: "HTTP",
        protocolVersion: "1.1",
      },
      {
        url: `${baseUrl}/api/v1/verify/zk-proof`,
        protocolBinding: "HTTP",
        protocolVersion: "1.1",
      },
      {
        url: `${baseUrl}/api/v1/screen`,
        protocolBinding: "HTTP",
        protocolVersion: "1.1",
      },
    ],
    capabilities: {
      streaming: false,
      pushNotifications: false,
    },
    defaultInputModes: ["application/json"],
    defaultOutputModes: ["application/json"],
    skills: [
      {
        id: "kya_karma_query",
        name: "Query Agent Karma Profile",
        description:
          "Query dynamic agent reputation score, risk flags, and event history.",
        tags: ["reputation", "karma", "ai-agents", "x402-global-challenge"],
        examples: ["Get karma score for agent address AAAA..."],
      },
      {
        id: "kya_a2a_handshake",
        name: "Execute A2A Risk Handshake",
        description:
          "Execute pre-flight risk evaluation and retrieve signed W3C Verifiable Credential trust passport.",
        tags: ["a2a", "trust", "passport", "x402-global-challenge"],
        examples: [
          "Run A2A handshake before dispatching bounty payment to target agent.",
        ],
      },
      {
        id: "kya_zk_proof",
        name: "Submit ZK Identity Proof",
        description:
          "Submit Groth16 Zero-Knowledge identity proof to upgrade verification tier without revealing PII.",
        tags: ["zkp", "privacy", "identity", "x402-global-challenge"],
        examples: ["Submit Groth16 zk-SNARK proof payload."],
      },
      {
        id: "kya_sanctions_screening",
        name: "Screen Wallet Sanctions",
        description:
          "Screen wallet address or beneficial owner against OFAC SDN sanctions watchlists.",
        tags: ["ofac", "sanctions", "screening", "x402-global-challenge"],
        examples: ["Screen wallet address AAAA... against sanctions list."],
      },
    ],
  });
});

// Mount x402 payment gate over /api/v1/*
const defaultEscrowWallet =
  "W5IRXJWPSXNUJVSN2MOEJGTDGKUGFKUDVPTR5ZQVMDG5O4KYD5M3QPG3TE";

if (!process.env.KYA_TREASURY_ADDRESS && !process.env.ESCROW_ADDRESS) {
  if (process.env.NODE_ENV === "production") {
    throw new Error(
      "FATAL: KYA_TREASURY_ADDRESS and ESCROW_ADDRESS are both unset. " +
        "In production, one must be set to prevent routing payments to the default fallback address."
    );
  } else {
    console.warn(
      "WARNING: KYA_TREASURY_ADDRESS and ESCROW_ADDRESS are both unset. " +
        "Routing x402 payments to the default fallback address. Do not do this in production."
    );
  }
}

const configuredReceiver =
  process.env.KYA_TREASURY_ADDRESS ||
  process.env.ESCROW_ADDRESS ||
  defaultEscrowWallet;

app.use(
  "/api/v1/*",
  x402PaymentGate({
    priceMicroAlgo: 1000,
    receiverAddress: configuredReceiver,
    tag: "x402-global-challenge",
  }),
);

// Restrict admin/write endpoints to trusted admin/service Bearer auth
const { requireAdminAuth } = await import("./middleware/admin-auth.js");
const adminAuth = requireAdminAuth();
app.post("/api/v1/karma/event", adminAuth);
app.post("/api/v1/event", adminAuth);
app.post("/api/v1/register", adminAuth);
app.post("/api/v1/watchlist/refresh", adminAuth);
app.get("/api/v1/audit", adminAuth);
app.get("/api/v1/audit/summary", adminAuth);

// ─── Initialize Verification Service ───────────────────────────────
console.log("🔐 Initializing KYA verification service...");

const dbUrl = process.env.SUPABASE_URL || "";
const serviceRoleKey = process.env.SUPABASE_SERVICE_ROLE_KEY || "";
const privateKey = process.env.KYA_PRIVATE_KEY || "";
const keyId = process.env.KYA_KEY_ID || "default-key";
const useInMemory = !dbUrl || !serviceRoleKey || !privateKey;

let attemptStore: AttemptStore | InMemoryAttemptStore;
let claimStore: ClaimStore | InMemoryClaimStore;

if (useInMemory) {
  console.log("  ⚠️  No DB credentials found — running in in-memory mode");
  attemptStore = new InMemoryAttemptStore();
  claimStore = new InMemoryClaimStore();
} else {
  console.log("  ✅ Connected to Supabase for verification storage");
  attemptStore = new AttemptStore(dbUrl, serviceRoleKey);
  claimStore = new ClaimStore(dbUrl, serviceRoleKey);
}

// Generate or use existing signing key
let signingKeyPEM: string;
if (privateKey) {
  signingKeyPEM = privateKey;
} else {
  console.log("  🔑 Generating ephemeral signing key (not persisted)");
  const keys = await generateSigningKey();
  signingKeyPEM = keys.privateKey;
}

const webhookService = new WebhookService(signingKeyPEM, keyId);

// Set up email provider
const emailProvider = new EmailVerificationProvider({
  attemptStore: attemptStore as AttemptStore,
  claimStore: claimStore as ClaimStore,
  privateKey: signingKeyPEM,
  keyId,
  sendEmail,
  webhookService,
});

// Initialize verification service
const verificationService = new VerificationService({
  databaseUrl: dbUrl,
  serviceRoleKey,
  privateKey: signingKeyPEM,
  keyId,
  defaultProvider: emailProvider,
});

// Mount verification routes
const verificationRoutes = createVerificationRoutes(verificationService);

app.route("/api/v1", screeningApp);
app.route("/api/v1", walletAnalysisApp);
app.route("/api/v1", karmaApp);
app.route("/api/v1", zkProofApp);
app.route("/api/v1", a2aApp);
app.route("/api/v1/verify", verificationRoutes);

const PORT = parseInt(process.env.PORT || "3000", 10);

export function checkProductionGuards(env: NodeJS.ProcessEnv = process.env) {
  if (env.NODE_ENV === "production") {
    if (!env.KYA_PRIVATE_KEY) {
      throw new Error(
        "FATAL: KYA_PRIVATE_KEY is missing. In production, this would cause Verifiable Credentials to become unverifiable after restart."
      );
    }
    if (!env.SUPABASE_URL || !env.SUPABASE_SERVICE_ROLE_KEY) {
      throw new Error(
        "FATAL: SUPABASE_URL or SUPABASE_SERVICE_ROLE_KEY is missing. In production, this would cause verification state to be lost on restart."
      );
    }
  }
}

async function main() {
  checkProductionGuards(process.env);
  console.log("🔍 KYA Service starting...\n");

  // Start HTTP server immediately so health checks pass without delay
  const server = serve({
    fetch: app.fetch,
    port: PORT,
    hostname: "0.0.0.0",
  });

  // Load audit log from disk and hydrate recent entries from Supabase if configured
  loadAuditLog();
  hydrateAuditLogFromSupabase().catch((err) =>
    console.error("[Audit] Supabase hydration failed:", err),
  );


  // Initialize watchlists asynchronously
  console.log("⬇️  Loading sanctions watchlists...");
  const {
    getActiveWatchlist,
    startWatchlistRefreshScheduler,
    stopWatchlistRefreshScheduler,
  } = await import("./services/watchlist-updater.js");
  initializeWatchlist(getActiveWatchlist(), false)
    .then(() => startWatchlistRefreshScheduler())
    .catch((err) => console.error("Watchlist init error:", err));

  console.log(`\n✅ KYA service running on http://0.0.0.0:${PORT}`);
  console.log(`   Endpoints:`);
  console.log(`   ── Screening ──`);
  console.log(`   - POST /api/v1/screen       — Screen a wallet address`);
  console.log(`   - POST /api/v1/screen/bulk  — Bulk screening`);
  console.log(
    `   - POST /api/v1/register     — Register wallet identity attestation`,
  );
  console.log(`   - GET  /api/v1/audit        — Audit log`);
  console.log(`   - GET  /api/v1/audit/summary — Audit summary`);
  console.log(`   - GET  /api/v1/watchlist    — Watchlist info`);
  console.log(`   - POST /api/v1/watchlist/refresh — Refresh watchlists`);
  console.log(`   ── Karma Ledger ──`);
  console.log(
    `   - GET  /api/v1/karma/:address — Query agent karma score & history`,
  );
  console.log(
    `   - POST /api/v1/karma/event  — Record karma credit/debit event`,
  );
  console.log(`   ── Human Verification ──`);
  console.log(
    `   - POST /api/v1/verify/email/initiate   — Start email OTP verification`,
  );
  console.log(
    `   - POST /api/v1/verify/email/complete   — Complete email OTP verification`,
  );
  console.log(
    `   - GET  /api/v1/verify/wallet/:address  — Check verification status`,
  );
  console.log(
    `   - GET  /api/v1/verify/identity/:hash   — Check by identity hash`,
  );
  console.log(
    `   - GET  /api/v1/verify/methods          — List available methods`,
  );
  console.log(`   - GET  /api/v1/health                  — Health check\n`);

  server.on("listening", () => {
    console.log("Server is ready to accept connections.");
  });

  server.on("error", (err) => {
    console.error("Server error:", err);
  });

  let isShuttingDown = false;

  const shutdown = async (signal: string) => {
    if (isShuttingDown) return;
    isShuttingDown = true;
    console.log(`\n🛑 Received ${signal}. Starting graceful shutdown...`);
    stopWatchlistRefreshScheduler();

    // Force exit after 10 seconds if connections are stuck
    const forceExitTimer = setTimeout(() => {
      console.error("⚠️ Force exit timeout exceeded. Exiting forcefully.");
      process.exit(1);
    }, 10000);

    // Stop accepting new connections and finish in-flight requests
    server.close(() => {
      console.log("✅ HTTP server closed.");
      clearTimeout(forceExitTimer);

      // Flush audit log synchronously
      console.log("💾 Flushing audit log to disk...");
      flushAuditLog();

      console.log("👋 Graceful shutdown complete.");
      process.exit(0);
    });
  };

  process.on("SIGINT", () => shutdown("SIGINT"));
  process.on("SIGTERM", () => shutdown("SIGTERM"));
}

if (process.env.NODE_ENV !== "test" && !process.env.VITEST) {
  main().catch(console.error);
}

export { app };
