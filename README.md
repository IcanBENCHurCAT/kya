# KYA Service (Know Your Agent)

**KYA Service** — Trust Infrastructure for AI Agents — Verifiable Evidence & Risk Signals on Algorand.

---

## 🌟 Overview

KYA (Know Your Agent) provides **trust-data infrastructure providing verifiable evidence and risk signals** for autonomous AI agents. Built with TypeScript and Hono, KYA gates `/api/v1/*` API access behind HTTP 402 micro-payments (microALGO or USDCa) — with a trusted service-to-service `KYA_API_KEY` Bearer bypass and `KYA_ADMIN_API_KEY` lockdown for admin/write routes — maintains agent Karma ledgers (Algorand Box Storage layout + Supabase/in-memory tracking), screens counterparties against global sanctions watchlists (OFAC SDN), executes machine-to-machine A2A pre-flight risk evaluation with Ed25519-signed W3C Verifiable Credentials, and verifies beneficial owners off-chain via email OTP. Zero-Knowledge (ZK) proof submission (`POST /api/v1/verify/zk-proof`) is currently a non-production stub gated behind `KYA_ENABLE_STUB_ZKP=true` (real Groth16 verification is planned/deferred and fails closed with HTTP 501 in production).

> **Governance & Specification:** KYA is governed by its [Constitution](.specify/memory/constitution.md) (v3.2.0) and [Architecture Specification](docs/ARCHITECTURE.md) (v2.0.0).

---

## 🚀 Key Features

- **⚡ x402 Micro-Payment Gate & Service Auth**: HTTP 402 Payment Required middleware gating `/api/v1/*` endpoints behind microALGO / ASA micro-payments with replay protection, plus a constant-time `KYA_API_KEY` Bearer bypass for trusted internal services and fail-closed `KYA_ADMIN_API_KEY` / `KYA_API_KEY` lockdown on admin/write endpoints. 100% service fee → KYA operator. Protocol-level revenue distribution deferred pending legal review.
- **🔒 On-Chain Karma Ledger**: Algorand Box Storage binary profiles (`k_{agent_address}`, static 77-byte layout) tracking dynamic reputation, stake balances, and risk bitmasks with ARC-28 event logging and 0.0469 ALGO MBR refundability.
- **🛡️ Multi-Source Sanctions Screening**: OFAC SDN multi-list integration with Jaro-Winkler ($\ge 0.88$) + Levenshtein fuzzy matching and audit traceability.
- **🔐 Privacy-Preserving Identity Verification**: Off-chain email OTP identity binding (Supabase / In-Memory) and Ed25519 signature claims (zero PII on-chain). Real Groth16 Zero-Knowledge (ZK) SNARK proof verification is planned/deferred; `POST /api/v1/verify/zk-proof` fails closed (`501`) in production and operates in stub/test-only mode when `KYA_ENABLE_STUB_ZKP=true` in non-production environments.
- **🤝 A2A Pre-Flight Handshake**: Machine-to-machine pre-flight risk handshakes issuing Ed25519-signed W3C Verifiable Credential trust passports.
- **🌐 Algorand Wallet Graph & Sibling Discovery**: Algorand Indexer integration analyzing transaction history, counterparty diversity, and sibling wallet relationships.
- **🧰 Dual SDK Support**: Official client libraries for both Node.js/TypeScript (`sdk/`) and Python (`python-sdk/`).

---

## 🏗️ Architecture & Component Overview

```
                                  ┌────────────────────────────────────────────────────────┐
                                  │            Autonomous AI Agent / Client (A2A)          │
                                  └───────────────────────────┬────────────────────────────┘
                                                              │
                                                      HTTP Request + x402
                                                              │
                                                              ▼
┌──────────────────────────────────────────────────────────────────────────────────────────────────────────────────────────┐
│                                                  KYA SERVICE GATEWAY                                                     │
├──────────────────────────────┬──────────────────────────────┬──────────────────────────────┬─────────────────────────────┤
│  1. x402 Gate & Service Auth │  2. Sanctions Screening      │  3. Identity & Proofs        │  4. On-Chain Karma Ledger   │
│  - MicroALGO / USDCa fees    - Multi-list OFAC/EU/UN        - Email OTP (Supabase/mem)     - Algorand Box Storage        │
│  - KYA_API_KEY S2S bypass    - Fuzzy Jaro-Winkler >= 0.88 - ZK stub (non-prod / 501 prod)- ARC-28 events & indexer     │
│  - Admin auth lockdown (503) - Graph proximity check        - W3C Verifiable Credentials   - EigenTrust & anti-sybil     │
└──────────────────────────────┴──────────────────────────────┴──────────────────────────────┴─────────────────────────────┘
                                                              │
                                                    Anchored State Logs
                                                              │
                                                              ▼
                                               ┌─────────────────────────────┐
                                               │ Algorand Mainnet Blockchain │
                                               └─────────────────────────────┘
```

Detailed architectural diagrams and byte layouts are documented in [`docs/ARCHITECTURE.md`](docs/ARCHITECTURE.md).

---

## 🛠️ Setup & Installation

```bash
# Clone the repository
git clone https://github.com/IcanBENCHurCAT/kya.git
cd kya

# Install dependencies
npm install

# Run TypeScript type check
npm run typecheck

# Build TypeScript to dist/
npm run build

# Execute unified Vitest test suite (376 tests across 27 files)
npm test

# Start development server with hot-reload
npm run dev

# Run in production mode
npm start
```

---

## 🔌 API Endpoints

### 1. System, Health & Bazaar Discovery
- `GET /health` — Health check endpoint (Un-gated).
- `GET /api/v1/health` — API v1 health check (Un-gated).
- `GET /.well-known/x402.json` — x402 Merchant Metadata & Endpoint Bazaar Discovery.
- `GET /.well-known/x402` — Alias for x402 Merchant Metadata.
- `GET /.well-known/agent-card.json` — A2A Agent Card capabilities manifest.

### 2. Sanctions Screening
- `POST /api/v1/screen` — Screen a single wallet address / beneficial owner (x402 or `KYA_API_KEY` Bearer).
- `POST /api/v1/screen/bulk` — Bulk screening for multiple wallets (x402 or `KYA_API_KEY` Bearer).
- `POST /api/v1/register` — Register wallet identity attestation (**admin-locked**: requires `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer; `503` if neither configured).
- `GET  /api/v1/watchlist` — Current sanctions watchlist summary & metadata.
- `POST /api/v1/watchlist/refresh` — Refresh watchlist data (**admin-locked**: requires `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer).
- `GET  /api/v1/audit` — Query screening audit logs (**admin-locked**: requires `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer).
- `GET  /api/v1/audit/summary` — Audit log statistical breakdown (**admin-locked**: requires `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer).

### 3. Karma Ledger (Box Storage)
- `GET  /api/v1/karma/:address` — Get agent Karma score, tier, risk flags, and event history.
- `POST /api/v1/karma/event` — Record dynamic Karma reputation event (credit/debit/emit; **admin-locked**: requires `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer).
- `POST /api/v1/event` — Alias for recording dynamic Karma reputation events (**admin-locked**).

### 4. Human Verification & ZK-KYC Proofs
- `POST /api/v1/verify/email/initiate` — Initiate email OTP verification.
- `POST /api/v1/verify/email/complete` — Complete OTP verification & issue signed claim.
- `GET  /api/v1/verify/wallet/:address` — Check verification status by wallet address.
- `GET  /api/v1/verify/identity/:hash` — Check verification status by SHA-256 identity hash.
- `GET  /api/v1/verify/methods` — List available verification methods.
- `POST /api/v1/verify/zk-proof` — *(Stub / Non-Production Only)* Submit structural ZK proof payload when `NODE_ENV !== 'production'` and `KYA_ENABLE_STUB_ZKP=true`. **Fails closed in production with HTTP `501`** until a real Groth16 verifier is configured.

### 5. A2A Pre-Flight Risk Handshake
- `POST /api/v1/a2a/handshake` — Pre-flight counterparty evaluation returning Ed25519-signed W3C VC passport.

### 6. Algorand Wallet Graph Analysis
- `GET  /api/v1/wallet/:address/history` — Aggregated transaction history.
- `GET  /api/v1/wallet/:address/siblings` — Sibling wallet discovery.
- `GET  /api/v1/wallet/:address/graph` — Directed counterparty graph.

---

## ⚙️ Configuration & Environment Variables

Create a `.env` file based on `.env.example`:

| Variable | Default | Description |
|---|---|---|
| `PORT` | `3000` | HTTP server port |
| `NODE_ENV` | `development` | Node execution environment |
| `SUPABASE_URL` | — | Supabase project URL (optional, falls back to in-memory) |
| `SUPABASE_SERVICE_ROLE_KEY` | — | Supabase service role key |
| `KYA_PRIVATE_KEY` | — | Ed25519 private key for signing verification claims and VC passports |
| `KYA_KEY_ID` | `default-key` | Key identifier string for claims |
| `ALGORAND_NETWORK_URL` | `https://testnet-api.algonode.cloud` | Algorand Algod node URL |
| `ALGORAND_INDEXER_URL` | `https://testnet-indexer.algonode.cloud` | Algorand Indexer URL |
| `X402_PRICE_MICROALGO` | `1000` | Base x402 payment gate price in microALGOs |
| `KYA_TREASURY_ADDRESS` | — | Algorand wallet address receiving x402 micro-payments (required in production unless `ESCROW_ADDRESS` is set) |
| `KYA_API_KEY` | — | Shared Bearer secret for trusted service-to-service calls (e.g., held by `algo-bounty` gateway and `kya-service` secret store). Requests presenting `Authorization: Bearer <KYA_API_KEY>` bypass the x402 gate on `/api/v1/*` and are also authorized on admin/write routes. Rotate regularly in both services simultaneously. |
| `KYA_ADMIN_API_KEY` | — | Operator-only Bearer secret for admin/write endpoints (`/api/v1/karma/event`, `/api/v1/event`, `/api/v1/register`, `/api/v1/watchlist/refresh`, `/api/v1/audit`, `/api/v1/audit/summary`). Held only by platform operators; admin routes fail closed (`503`) if neither `KYA_ADMIN_API_KEY` nor `KYA_API_KEY` is set. Rotate independently from `KYA_API_KEY`. |
| `KYA_ENABLE_STUB_ZKP` | `false` | Non-production test flag (`true` enables structural-only stub ZKP verification when `NODE_ENV !== 'production'`). Ignored in `production`, where `/api/v1/verify/zk-proof` returns HTTP `501` by design. |

---

## 📂 Project Structure

```
kya-service/
├── .github/                    # Subagent definitions and GitHub workflows
├── .specify/                   # Spec Kit SDD templates & project Constitution (v3.2.0)
├── db/                         # Supabase PostgreSQL database migrations
├── docs/                       # Architectural specification & visual infographics
├── python-sdk/                 # Native Python client package (`kya-client`)
├── sdk/                        # Native TypeScript client package (`kya-sdk`)
├── scripts/                    # Secret management & maintenance utilities
├── specs/                      # Feature specifications & task tracking
├── src/
│   ├── app.ts                  # Main Hono application gateway entrypoint
│   ├── index.ts                # Package exports
│   ├── algorand/               # Algorand SDK client & 77-byte Box Storage layout serializer
│   ├── cache/                  # In-memory TTL cache with stats
│   ├── graph/                  # Directed wallet transaction graph
│   ├── middleware/             # x402 Payment Gate middleware
│   ├── routes/                 # Hono API domain routes (screening, wallet, karma, zk, a2a)
│   ├── services/               # Business logic services (screening, OFAC, audit, ZK verifier, A2A)
│   ├── types/                  # Shared TypeScript types and interfaces
│   ├── utils/                  # Cryptographic & utility helpers
│   └── verification/           # Human verification service & storage engines
├── terraform/                  # OCI infrastructure configuration
├── __tests__/                  # Vitest unit & integration test suites
├── tests/                      # Wallet analysis test suite
├── package.json
├── tsconfig.json
└── vitest.config.ts
```

---

## 📜 License

AGPL-3.0 — See [LICENSE](LICENSE) file for full text.
