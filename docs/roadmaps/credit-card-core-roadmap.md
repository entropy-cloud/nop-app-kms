---
audit-rounds: 0
---

# Credit Card Core System Roadmap

> Purpose: build a complete credit-card core (issuer/processor) system on the Nop platform,
> grounded in the card-network standards corpus indexed through KMS.
> Format: `docs/guides/roadmap-authoring.md`. Execution loop: `docs/guides/roadmap-goal-execution.md`.
> Standards corpus: `/Volumes/data2/card-standards/` (external; provenance in its `notes/`).

## Work Item Status

### M1 — Standards Evidence Base

- [ ] WI1 Card-network standards corpus acquisition (Deliverable: external corpus under `/Volumes/data2/card-standards/corpus` with provenance, sha256 and retrieval record; deps: none)
- [ ] WI2 KMS indexing of the standards corpus (Owner: `docs/context/public-tool-locations.md`; Deliverable: external `library` row + index at `/Volumes/data2/card-standards/index/kb.sqlite`, verified search; deps: WI1)
- [ ] WI3 Standards-to-requirement synthesis (Deliverable: `docs/requirements/credit-card-core.md` with scheme-mandated behaviors and citations to indexed documents; deps: WI2)
- [ ] WI4 Compliance scope decision: PCI DSS/PIN/3DS applicability (Owner: `docs/design/roles-and-permissions.md`; Deliverable: scope statement + control matrix + evidence list; deps: WI3)

### M2 — Domain Model And Product Catalog

- [ ] WI5 Card domain glossary and entity model (Deliverable: `docs/architecture/credit-card-core.md` owning the ubiquitous language; deps: WI3)
- [ ] WI6 Card product catalog: products, BIN ranges, currencies, limits (Deliverable: product model + seed product set; deps: WI5)
- [ ] WI7 Customer, account, card, plastic and token model (Deliverable: entity contract + lifecycle states; deps: WI5)
- [ ] WI8 Scheme parameter tables: interchange, reason codes, mandates (Deliverable: versioned reference data keyed by scheme; deps: WI3)

### M3 — Issuer Authorization

- [ ] WI9 Authorization switch core over network messages and a JSON API (Deliverable: decision pipeline with idempotent request keys; deps: WI7)
- [ ] WI10 Limits, velocity and stand-in rules (Deliverable: rule engine + deterministic precedence; deps: WI9)
- [ ] WI11 Fraud/risk interface seam (Deliverable: pluggable scorer contract with timeout/degrade policy; deps: WI9)
- [ ] WI12 Network connection and authorization certification harness (Deliverable: simulator-backed conformance pack; deps: WI9)

### M4 — Clearing And Settlement

- [ ] WI13 Clearing file processing per scheme (Visa BASE II, Mastercard IPM and peers) (Deliverable: parser + staging + validation reports; deps: WI8)
- [ ] WI14 Fee and interchange calculation engine (Deliverable: effective-dated rule evaluation + golden vectors; deps: WI8)
- [ ] WI15 Reconciliation and settlement (Deliverable: network-to-ledger reconciliation with break queues; deps: WI13)
- [ ] WI16 Exception handling: duplicates, unmatched, rejects (Deliverable: exception taxonomy + replay procedure; deps: WI13)

### M5 — Financial Ledger And Posting

- [ ] WI17 Double-entry ledger core (Deliverable: posting engine with invariants and period close; deps: WI7)
- [ ] WI18 Cardholder accounting: interest, fees, statements (Deliverable: accrual/statement pipeline; deps: WI17)
- [ ] WI19 Billing cycles and delinquency states (Deliverable: state machine + aging; deps: WI18)
- [ ] WI20 Financial controls and reconciliation (Deliverable: trial balance, suspense aging, automated checks; deps: WI17, WI15)

### M6 — Disputes And Chargebacks

- [ ] WI21 Dispute case workflow per scheme (Deliverable: case model + scheme stage machine; deps: WI13)
- [ ] WI22 Representment, arbitration and time-limit enforcement (Deliverable: deadline engine + evidence package; deps: WI21)
- [ ] WI23 Evidence management (Deliverable: document vault with retention and chain of custody; deps: WI21)

### M7 — Security, Keys And Cryptographic Processing

- [ ] WI24 Key management and HSM abstraction (Deliverable: DUKPT/ZMK/ZPK hierarchy, rotation, dual control; deps: WI4)
- [ ] WI25 PIN processing, CVV/iCVV, ARQC/ARPC (Deliverable: crypto service with test vectors; deps: WI24)
- [ ] WI26 Tokenization and PAN protection (Deliverable: token vault + masking policy; deps: WI24)
- [ ] WI27 PCI control implementation evidence (Deliverable: per-control evidence pack; deps: WI4, WI24)

### M8 — Integration And Certification

- [ ] WI28 Network simulators and message replay (Deliverable: replay harness with reproducible scenarios; deps: WI12, WI13)
- [ ] WI29 Simulated issuer/acquirer test pack (Deliverable: end-to-end scenarios authorization→clearing→ledger→dispute; deps: WI28)
- [ ] WI30 Scheme certification test scripts (Deliverable: certification matrix and dry-run results; deps: WI29)

### M9 — Operations And Compliance

- [ ] WI31 AML/KYC/sanctions seams (Deliverable: screening contract + audit trail; deps: WI7)
- [ ] WI32 Audit trail and operational reporting (Deliverable: event ledger + required reports; deps: WI17)
- [ ] WI33 Regulatory and scheme reporting (Deliverable: report catalog with formats and deadlines; deps: WI13)

### M10 — Platform Engineering

- [ ] WI34 Multi-library KMS deployment for standards and operations docs (Owner: `docs/design/library-registry-and-access-design.md`; Deliverable: external library registration + access policy; deps: WI2)
- [ ] WI35 Observability and dashboards (Deliverable: metrics/traces/logs with SLOs; deps: WI9)
- [ ] WI36 Performance and capacity benchmarks (Deliverable: measured throughput/latency envelope for authorization and clearing; deps: WI9, WI13)
- [ ] WI37 Full-system end-to-end harness (Deliverable: deterministic scenario suite across all modules; deps: WI29)

## Framework / Platform Reuse

- `nop-entropy`: IoC, ORM (`Nop*` entity conventions, `nop_auth_*`), GraphQL/RPC `/r/{BizObj}__{method}` with `ApiResponse`, BizModel CRUD, workflow, job scheduling.
- `nop-app-kms` (this repo): `library` registry and access model, ingest pipeline (MinerU → analyzed), knowledge-query hybrid retrieval (FTS5 + vector + RRF), canonical operations, telemetry/cost.
- Local models: oMLX `:8091` (generation, embeddings, d3-flash decision), StartLux `:8090` (fallback decision).
- SQLite as the embedded store until a server database is required.

## Current Baseline

- The card-network corpus exists externally with four scheme PDFs; the KMS ingest/index run is in progress.
- No credit-card domain code exists in this repository; the roadmap starts from the standards evidence base.
- The accounts/login and NopKms library registry are delivered in this repository.

## Dependency Graph

```mermaid
graph LR
  WI1 --> WI2 --> WI3 --> WI4
  WI3 --> WI5 --> WI6
  WI5 --> WI7
  WI3 --> WI8
  WI7 --> WI9 --> WI10
  WI9 --> WI11
  WI9 --> WI12
  WI8 --> WI13 --> WI15 --> WI20
  WI13 --> WI14
  WI13 --> WI16
  WI7 --> WI17 --> WI18 --> WI19
  WI13 --> WI21 --> WI22
  WI21 --> WI23
  WI4 --> WI24 --> WI25
  WI24 --> WI26
  WI4 --> WI27
  WI12 --> WI28
  WI13 --> WI28
  WI28 --> WI29 --> WI30
  WI7 --> WI31
  WI17 --> WI32
  WI13 --> WI33
  WI2 --> WI34
  WI9 --> WI35
  WI9 --> WI36
  WI13 --> WI36
  WI29 --> WI37
```

## Cross-Cutting

- **PCI DSS scope** is decided before any cardholder data is stored (WI4); every later module inherits the controls.
- **Cryptography**: keys never live in application files; the HSM seam (WI24) is mandatory before PIN/PAN processing.
- **Idempotency**: every network-facing operation carries a request key; replay must be safe.
- **Reconciliation**: every money movement is reconciled (authorization hold, clearing, settlement, ledger).
- **Multi-currency and effective dating** are cross-cutting data rules for fees, limits and accounting.
- **Audit**: all state transitions are attributable; disputes and key operations keep chain of custody.
- **Testing**: deterministic simulators plus golden vectors for fees, crypto and message parsing.
- **KMS as evidence system**: standards documents are indexed once and cited by requirement IDs; no rule is invented without a source.

## Deep Audit Record
