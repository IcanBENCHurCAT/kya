<!-- SYNC IMPACT REPORT
  Version: 3.2.0
  Date: 2026-12-01
  Action: AMEND PRINCIPLES II, VI, VIII & TECH SPEC §1 — SERVICE API-KEY BYPASS, ADMIN LOCKDOWN & STUB ZKP STATUS
  Summary:
    - Principle II & Tech Spec §1 (#321): Documented trusted service-to-service Bearer API key bypass (`KYA_API_KEY`) and constant-time admin/write endpoint lockdown (`KYA_ADMIN_API_KEY` or `KYA_API_KEY`, failing closed with HTTP 503 when unconfigured).
    - Principle VI & VIII (#322): Clarified that real Groth16 ZK-SNARK verification is planned/deferred (no circuit verification key or verifier library is configured); `/api/v1/verify/zk-proof` fails closed in production (HTTP 501 / `UNVERIFIED`) and is stub/non-production only via `KYA_ENABLE_STUB_ZKP=true`.
-->

# KYA Service (Know Your Agent) Constitution

## Core Principles

### I. Independent Microservice Architecture
KYA is a standalone, self-contained microservice (`kya-service`). All package manifests, module exports, and configurations maintain complete structural independence, ensuring KYA operates as an autonomous protocol layer for any blockchain or agent ecosystem.

### II. On-Chain Micro-Payment Monetization (x402 Gate) & Service Auth
Every service endpoint under `/api/v1/*` (excluding `/`, `/health`, `/api/v1/health`, and `/.well-known/*` negotiation routes) is payment-gated via the HTTP 402 Payment Required (x402) protocol, with one trusted internal authentication exception: requests presenting a valid `Authorization: Bearer <KYA_API_KEY>` token (verified in constant time) bypass the x402 payment challenge for trusted service-to-service callers (e.g., `algo-bounty` gateway) and receive `X-Auth-Mode: service-api-key`. Admin and state-mutating endpoints (`POST /api/v1/karma/event`, `POST /api/v1/event`, `POST /api/v1/register`, `POST /api/v1/watchlist/refresh`, `GET /api/v1/audit`, and `GET /api/v1/audit/summary`) additionally require a valid `KYA_ADMIN_API_KEY` or `KYA_API_KEY` Bearer token, returning HTTP 401 when missing/invalid and failing closed with HTTP 503 when neither key is configured. x402 requests settle in microALGO or ASA (USDCa) tokens through a 100% service fee to operator; protocol-level revenue distribution deferred pending legal review. All x402 transactions produce immutable on-chain payment records; receipts are verifiable against the indexer.

### III. On-Chain Reputation & Optimized Box Storage
Agent reputation (Karma) is anchored immutably on the Algorand blockchain using packed 77-byte static binary Box Storage (`k_{agent_address}`). State updates emit ARC-28 standard event logs for real-time indexer synchronization, while full Minimum Balance Requirement (0.0469 ALGO MBR) refundability upon profile deregistration is planned/deferred.

### IV. Modular Domain Autonomy & A2A Interoperability
Domain modules (`screening`, `verification`, `karma`, `wallet-analysis`, `a2a`) maintain decoupled business logic interacting through service interfaces, shared W3C Verifiable Credentials, and typed contracts. Each module operates and tests independently.

### V. Test-Driven Development & Quality Assurance
Quality assurance relies on a single unified Vitest test suite (`npm test`). Every production code path, middleware, and service method maintains complete test coverage. Application startup paths evaluate runtime configurations without reliance on synthetic test data seeds.

### VI. Zero-Knowledge Privacy & Production Readiness
User and agent privacy is preserved by design. Identity assertions are stored off-chain with zero PII on-chain, OTP codes expire after ~10 minutes, and verification attempts are deleted on verification. Real cryptographic Groth16 ZK-SNARK proof verification is planned/deferred — no Groth16 verifier library or verification-key material is currently configured in the repository. By design, ZK proof verification fails closed in production (`POST /api/v1/verify/zk-proof` returns HTTP 501 and `ZKPVerifierService.verifyProof()` returns `valid: false` / `UNVERIFIED`); only a structural validation stub exists for non-production testing when `NODE_ENV !== 'production'` and `KYA_ENABLE_STUB_ZKP === 'true'`. Production entry points enforce strict configuration validation.

### VII. Architectural Transparency & Documentation Integrity
Project documentation (`README.md`, `HANDOFF.md`, `docs/ARCHITECTURE.md`) reflects active, verified source code. System capabilities, visual diagrams, and API contracts remain synchronized with production builds.

### VIII. Multi-Language SDK Ecosystem
KYA maintains twin client libraries to support agent frameworks (ElizaOS, OpenClaw, AutoGen, LangChain, `algo-bounty`):
- `sdk/`: Native TypeScript client (`kya-sdk`)
- `python-sdk/`: Native Python client (`kya-client`) with Pytest suite
Both SDKs provide x402 payment handling, A2A pre-flight risk evaluation, Karma profile management, and ZK identity attestation submission (currently targeting the non-production `KYA_ENABLE_STUB_ZKP=true` stub endpoint; production returns HTTP 501 until a real Groth16 verifier is implemented).

### IX. Infrastructure Security & Automated Secret Protection
Infrastructure deployment leverages modular Terraform patterns. Sensitive environment files (`*.tfstate`, `*.tfvars`, `.env.deploy`) are strictly excluded via `.gitignore`. An automated pre-commit secret scanner (`.githooks/pre-commit`) validates staged commits to prevent credential exposure.

### X. Evidence-Based Positioning
KYA provides independently verifiable evidence and risk signals. KYA does not make compliance determinations, certify regulatory status, or serve as a regulated identity provider. Screening results indicate data matches, not legal conclusions.

---

## Technical Specifications & Control Flow

1. **x402 Negotiation & Trusted Auth**: Unauthenticated clients receive HTTP 402 challenges detailing price, receiver address, and offer TTL, unless presenting a valid `KYA_API_KEY` Bearer token (`X-Auth-Mode: service-api-key`). Admin/write endpoints additionally enforce `requireAdminAuth()` (`KYA_ADMIN_API_KEY` or `KYA_API_KEY`, failing closed with HTTP 503 if unconfigured).
2. **On-Chain Verification**: Middleware verifies transaction round, payment receiver, amount, and replay protection via Algorand indexer before delegating execution to domain routes.
3. **A2A Pre-Flight Risk Evaluation**: Autonomous agents execute pre-flight counterparty evaluation (`POST /api/v1/a2a/handshake`), receiving Ed25519-signed W3C Verifiable Credential risk evaluation credentials.

---

## Governance & Quality Gates

- **Quality Gate**: Every commit and pull request must pass `npm run typecheck`, `npm run build`, and `npm test`.
- **Pre-Commit Gate**: `.githooks/pre-commit` secret scanner must pass cleanly before commits are created.
- **Priority**: Principle II (x402 Monetization) is non-negotiable. Numerically lower principles guide design precedence in architectural decisions.

**Version**: 3.2.0 | **Ratified**: 2026-08-07 | **Last Amended**: 2026-12-01
