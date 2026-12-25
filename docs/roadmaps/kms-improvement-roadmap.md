---
audit-rounds: 3
---

# KMS Improvement Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. Design truth: `docs/design/kms-improvement-design.md`.
> Scope basis: internal company knowledge base with subdomains, each served by one unified index.
> Registry target: `docs/architecture/knowledge-query.md` §Library Registry.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — Subdomain Foundation

- [x] WI1 library registry + per-library index binding (Owner: `docs/architecture/knowledge-query.md`; Deliverable: versioned YAML registry with `id/name/storage/layout/profile/access/index`, `index-data/<library>/kb.sqlite` binding, `KnowledgeQueryApi__libraries`)
- [x] WI2 library-scoped canonical operations (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: all operations except `__libraries`/`__route` accept `library`; golden isolation fixture proves omitted/forged library cannot widen scope; deps: WI1)
- [x] WI3 config fingerprint + `__compileStatus` (Owner: `docs/design/kms-improvement-design.md`; Deliverable: `index_meta` fingerprint over source/pipeline/split/prompt/config plus build/generation id, named drift inputs, drift matrix fixture; deps: WI2)
- [x] WI4 changed-chapter hash diff (Owner: `docs/design/kms-improvement-design.md`; Deliverable: per-library report using existing sidecar `sha256` values, no new artifact; deps: WI1)
- [x] WI5 per-library event stream + `__events` (Owner: `docs/design/kms-improvement-design.md`; Deliverable: `telemetry/<library>/events.jsonl` with rotation/concurrent append/replay by `id` + JSON redaction + content-scan test; deps: WI1)
- [x] WI6 per-library cost ledger + `__cost` (Owner: `docs/design/kms-improvement-design.md`; Deliverable: `telemetry/<library>/cost.jsonl` with reconciliation within 1 token + explicit zero-cost deterministic rows; deps: WI1)

### M1 — Routing And Visibility

- [x] WI7 front-door subdomain router `__route` (Owner: `docs/design/kms-improvement-design.md`; Deliverable: route to subdomain + scope decision, `nop.err.kq.route.multi-library` refusal for cross-subdomain questions, deterministic fallback, out-of-scope zero-index-call proof, measured latency/saving per subdomain; deps: WI1, WI2, WI5, WI6)
- [x] WI8 department visibility extension (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: operation + subdomain + identity allow/deny/require-approval with stable error codes + workitems, default allow-all proof; deps: WI2)

### M2 — Evidence And Change Management

- [x] WI9 evidence URI resolver + shared matcher (Owner: `docs/design/kms-improvement-design.md`; Deliverable: `analyzed://` resolver over `analyzed/<target>/conversion/full.md` + exact→normalized→fuzzy+number-guard spec in `docs/skills/common/evidence-matching.md`; deps: WI2, WI3)
- [x] WI10 locate-before-write + claim lint (Owner: `docs/design/kms-improvement-design.md`; Deliverable: quote-fidelity corpus, no claim from summaries, mechanical/judgment lint tiers; deps: WI9)
- [x] WI11 `__claims` + claim chunk kind (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: opt-in claim kind with `chapterFile` hydration, `@selection` projection, library-scoped; deps: WI9, WI10)
- [x] WI12 S6 verification ordering + rework queue (Owner: `docs/design/kms-improvement-design.md`; Deliverable: claim verification before acceptance gate, stale blocks acceptance without ruling, ordered per-page rework queue; entry condition: a subdomain tracks two manual versions or needs fact-level stale detection; deps: WI11)
- [x] WI13 `__lineage` operation (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: answer→claim→span resolution within one library, explicit missing/stale report; deps: WI3, WI11)

### M3 — Cross-References

- [x] WI14 deterministic cross-reference extraction (Owner: `docs/design/kms-improvement-design.md`; Deliverable: `graph-proposed.yaml` for `SEE/REFER TO/CHAPTER/APPENDIX`/section numbers + precision/recall fixture; deps: WI3, WI11)
- [x] WI15 graph publication + navigation (Owner: `docs/architecture/knowledge-query.md`; Deliverable: publication into the curated concept map with `graph.ts`-compatible DTOs, library-scoped edges in v1, navigation/ranking proof under existing seed budget; deps: WI14)

### M4 — Later

- [x] WI16 storage seam (Owner: `docs/architecture/knowledge-query.md`; Deliverable: thin `Store` interface + second adapter only when a subdomain actually needs one; must not gate earlier work)
- [x] WI17 Java conformance (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: conformance suite when Java source exists; no Java source in this repository today)

## Framework / Platform Reuse

- The Library Registry contract in `docs/architecture/knowledge-query.md` is the authority for WI1/WI2; do not invent a competing registry. The owner doc now states one library per index and the deliberate narrowing from "set of libraries".
- Canonical `/r/{BizObj}__{method}` + `ApiResponse` + `@selection` + nop error codes, workitems/decisions, `state.yaml` sole authority, page anchors, sentence/markdown split, metrics registry, `debug` trace context: already implemented and reused.
- Existing `requiredRpcScope` is the base for WI8; existing `redact()` is the base for JSON redaction; existing deepsearch number-token guard is the evidence-matching spec.
- `index_meta` embedding model/dimension pinning already handles embedding drift; WI3 covers only non-embedding config.
- `tools/plan-status.mjs`, `check-doc-references.mjs`, `check-doc-timeliness.mjs` for structural checks.

## Current Baseline

- Ingest S0–S6 (S7 disabled) runs end-to-end on local MinerU/StartLux/oMLX; outline-driven structure matched 113/113 bookmarks on the COBOL test corpus.
- Query service runs one SQLite index with FTS5 trigram + vector RRF + rerank + MMR + deepsearch, canonical RPC, metrics, synthesize, and trace context; legacy golden contract frozen.
- Gaps for the subdomain target: no registry or per-library index, no pre-retrieval routing, only operation-scope auth, no config fingerprint, no evidence-level change tracking, no per-subdomain telemetry/cost attribution.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2 --> WI3
  WI1 --> WI4
  WI1 --> WI5 --> WI7
  WI1 --> WI6 --> WI7
  WI2 --> WI7
  WI2 --> WI8
  WI2 --> WI9
  WI3 --> WI9 --> WI10 --> WI11 --> WI12
  WI3 --> WI13
  WI11 --> WI13
  WI3 --> WI14
  WI11 --> WI14 --> WI15
```

WI16 and WI17 are conditional items with no dependency edges: they start only when a second
backend / Java source actually exists.

## Cross-Cutting

- No change to frozen legacy routes or golden fixtures; new fields are optional and selected via `@selection`.
- A request names one subdomain and cannot widen scope; routing and visibility are checked before retrieval; cross-subdomain questions are refused, not partially answered.
- Telemetry and cost never contain document text, query text, or secrets; they live outside the disposable index root and are keyed by library.
- The full claim stack (WI9–WI13) starts only when a subdomain tracks multiple manual versions or needs fact-level stale detection; WI4 covers the single-version case.
- Every new artifact is rebuildable from the subdomain's analyzed workdir; human edits are delta files only.
- One work item = one plan under `docs/plans/kms-improvement/`, executed and closure-audited by distinct independent agents.
- Verification commands come from `docs/context/project-context.md`; no placeholder or unavailable command is a baseline.
- Deferred consciously: full ReBAC/IAM, cross-subdomain federation, distributed backends, community summaries, bitemporal as-of, answer quarantine, query-hit-driven tiering.

## Deep Audit Record

- dispatch audit #audit-2026-11-27-1300-kms-improvement-architecture-1 to ses_de3b07c74ffdpFkNFbuZhbCctQ
- accepted #audit-2026-11-27-1300-kms-improvement-architecture-1 findings=items: superseded by subdomain scope revision; carriers retained as WI1–WI17 registry/routing/evidence items.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-governance-1 to ses_de3b07c74ffc4Zp0AvQDgOWk3n
- accepted #audit-2026-11-27-1300-kms-improvement-governance-1 findings=items: superseded by subdomain scope revision; format fixes retained in owner docs.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-ecosystem-1 to ses_de3b07c67ffeNwNswIrCO6za1t
- accepted #audit-2026-11-27-1300-kms-improvement-ecosystem-1 findings=items: superseded by subdomain scope revision; non-goals and falsifiable criteria retained.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-architecture-2 to ses_de3a8af7affeELD9UdaSgADXWl
- accepted #audit-2026-11-27-1300-kms-improvement-architecture-2 findings=items: seam gating removed from critical path, Java present tense corrected, registry table repaired — carriers WI16/WI17/WI2.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-governance-2 to ses_de3a8af79ffecreBuwKCCiD1J7
- accepted #audit-2026-11-27-1300-kms-improvement-governance-2 findings=items: skill prefix, event id, receipt carriers, log counts corrected — carriers WI5/WI2/WI1–WI17.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-ecosystem-2 to ses_de3a8af78ffeGiAdeain794sGp
- accepted #audit-2026-11-27-1300-kms-improvement-ecosystem-2 findings=items: bundling and soft criteria sharpened — carriers WI1–WI17.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-consensus-3 to ses_de3a1054dffeDd9vLClU6jGs4u
- accepted #audit-2026-11-27-1300-kms-improvement-consensus-3 findings=items: registry blank line and log count corrected — carriers WI2 and log correction.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-consensus-4 to ses_de39dff53ffetgSIEGKh097Mr1
- accepted #audit-2026-11-27-1300-kms-improvement-consensus-4 findings=none: consensus on the pre-subdomain scope; scope basis revised by product decision to a multi-subdomain internal KB.
- dispatch audit #audit-2026-11-27-1300-kms-improvement-subdomain-5 to ses_de39509d2ffekB3OzwEF1fqDw8
- accepted #audit-2026-11-27-1300-kms-improvement-subdomain-5 findings=items: register `__libraries` and align telemetry paths in WI2/WI5/WI6 owner doc, reconcile graph and audit counter, define cross-subdomain refusal and library exemptions, split WI12, add claim entry condition — carriers WI2/WI5/WI6/WI7/WI12/WI13.
