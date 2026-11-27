---
status: active
mission: kms-improvement
work-item: M0-WI5
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Per-Library Telemetry And Cost Ledger

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI5 and WI6).
> Owner: `docs/design/kms-improvement-design.md` §6.
> Depends: WI1/WI2 (library registry + `state.storeFor`); WI7 needs these ledgers to measure routing.

## Current Baseline

- `serveRpc` generates W3C trace ids (`http.ts:808–810`) and logs them to stderr only; there is no durable event record.
- `src/log.ts` provides `redact(text, secrets)` for stderr; no JSON-aware redactor exists.
- `src/deepsearch/jobdb.ts` records LLM call journal rows with models and timings but no per-library cost ledger.
- No `telemetry/` directory exists.

## Goals

- WI5: append-only `telemetry/<library>/events.jsonl` with rotation, retention, concurrent append, replay idempotency by `id`, JSON-aware redaction, and `KnowledgeQueryApi__events`.
- WI6: `telemetry/<library>/cost.jsonl` with explicit zero-cost rows for deterministic stages, reconciliation against injected calls within 1 token, and `KnowledgeQueryApi__cost`.

## Non-Goals

- No external telemetry backend, no metrics SDK, no query-text or document-text capture, no standalone `__trace` operation.
- No routing decision logic (WI7); this plan only emits the records WI7 will measure.
- No change to stderr log format or golden fixtures.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/telemetry.test.ts' 'tests/rpc.test.ts' 'tests/library.test.ts' 'tests/scopes.test.ts'` (scoped).
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.

## Phase 1 — JSON-Aware Redaction And Telemetry Writer

Targets: `tools/knowledge-query/src/log.ts`, `tools/knowledge-query/src/telemetry.ts` (new), `tools/knowledge-query/tests/telemetry.test.ts` (new)
Skill: none

- [x] Add `redactJson(value): unknown` to `src/log.ts`: allowlisted fields only, drops secret-like keys (`token`, `api-key`, `authorization`, `secret`, `password`, `q`, `query`, `text`, `fullText`) at any depth, and applies existing `redact()` to remaining string values.
- [x] Implement `TelemetryWriter` in `src/telemetry.ts`: `telemetry/<library>/events.jsonl` / `cost.jsonl` resolved outside the disposable index root (package root by default, overridable by `config.telemetry.root`); synchronous O_APPEND line writes; id-based replay idempotency loaded from existing lines at construction; size/day rotation with suffix files and a retention cap; both streams pass every record through `redactJson`.
- [x] Event schema is exactly `{id,ts,traceId,spanId,operation,library,stage,event,outcome,detail}`; cost schema exactly `{traceId,library,stage,model,inputTokens,outputTokens,ms,outcome}`. `detail` is a **closed map**: allowlisted keys `{code,count,model,stage,mode,verdict,scope}` only, with numeric/boolean values or strings drawn from a fixed enum set; every other key and every free-form string (including any document quote or query text) is dropped, never merely pattern-redacted. The content-scan test seeds `detail.quote` with a document sentence and asserts it is absent on disk.
- [x] Replay idempotency re-reads active and rotated files immediately before each append (not only at construction), so a second writer instance cannot duplicate an id; O_APPEND line writes remain atomic per line. Rotation suffixes and retention are deterministic.
- [x] Exit: unit tests prove replay idempotency across two writer instances and after rotation, rotation/retention, concurrent appends, and that no secret or document/query text appears in either file.

## Phase 2 — RPC Instrumentation

Targets: `tools/knowledge-query/src/http.ts`
Skill: none

- [x] Emit exactly one completion event per `/r/` request at the dispatch boundary: served operations through a wrapper on `rpcOk`/`rpcError` (or the `project` closure), **and pre-dispatch failures** (401/403 in `createRequestHandler`, `http.ts:2055–2077`, which bypass `serveRpc`) through the auth gate with codes `nop.err.kq.auth.required` / `nop.err.kq.auth.permission-denied`. Event carries the existing trace context, operation, library (registry default id for library-exempt ops, or the router's selected library when available), outcome (`ok|error`), duration, and `detail.code` only — no message text or query content.
- [x] For LLM-backed operations (`__synthesize`, `__deepsearch`), record one cost row per LLM call with model and token counts, and an explicit zero-cost row for deterministic completion. `LlmCompletion` exposes only `promptChars`/`outputChars` (`llm.ts:27–32`), so define the derivation explicitly: `tokens = ceil(chars / 4)` for both input and output. The reconciliation test injects LlmCompletion-shaped char counts and compares derived totals with an independently computed expectation within 1 token.
- [x] Emitting telemetry never changes the response envelope or fails a request: writer errors are swallowed with a stderr notice.
- [x] Exit: scoped rpc tests pass with unchanged response shapes; a request produces exactly one event line.

## Phase 3 — `__events` And `__cost` Operations

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/src/types.ts`, `docs/architecture/api-response-conventions.md`
Skill: none

- [x] Implement library-scoped `KnowledgeQueryApi__events` and `__cost` with optional `limit` (default 100, max 1000), `since` (timestamp), `outcome` filters; return `{library, records:[...], total}`. Missing telemetry directory returns an empty list, not an error.
- [x] Add both operations to `requiredRpcScope` with scope `search`; mark them delivered in the owner doc. Planned-operation count after this plan is **three** (`__claims`, `__lineage`, `__route`), consistent with the sibling plans' running count (six after WI1, five after WI3).
- [x] Add a content-scan test through the API: seed an event with a secret-like detail key and a document quote, then assert neither appears in the response or on disk.
- [x] Exit: scoped tests pass; `@selection=records{...}` projects correctly and unknown fields still fail.

## Phase 4 — Cost Reconciliation And Verification

Targets: `tools/knowledge-query/tests/telemetry.test.ts`, `docs/design/kms-improvement-design.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] Inject a set of LlmCompletion-shaped calls (`promptChars`/`outputChars`) and deterministic stages; derive tokens with `ceil(chars/4)`, assert `__cost` totals match an independently computed expectation within 1 token, and assert explicit zero-cost rows exist. Also verify a pre-dispatch 401 produces exactly one event line with `detail.code=nop.err.kq.auth.required`.
- [x] Update the design doc §6 in present tense with the implemented schemas and paths; append the log entry.
- [x] Run all four verify commands and record exit codes.
- [x] Exit: all four exit 0; full suite retains exactly the pre-existing golden failure.

## Execution

- Executor: ses_de3512b9fffeRAezxfUBCqRuoU

## Draft Review Record

First independent draft review (reviewer `ses_de3743c9fffeZaliSOiGhUpmf1`) rejected the initial draft for a free-text `detail` hole, an incomplete event-emission boundary (pre-dispatch 401/403 bypass `serveRpc`), a tautological cost test with no chars→tokens formula, an inconsistent planned-operation count, and a writer-construction replay race. All five findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi56-draft-1-c3d4e5f6 to ses_de3743c9fffeZaliSOiGhUpmf1
- 2026-11-27：iteration 1，共识 pass #review-wi56-draft-1-c3d4e5f6

## Verification

- pass test 2026-11-27-p3-scoped exit=0
- pass typecheck 2026-11-27-p3-typecheck exit=0
- pass doc-refs 2026-11-27-p3-docrefs exit=0
- pass doc-timeliness 2026-11-27-p3-doctime exit=0

## Closure

- dispatch audit #audit-wi56-closure-1-d6e7f8a9 to ses_de344a7bcffehBPZYDqwhfoLvF
- accepted #audit-wi56-closure-1-d6e7f8a9: accepted — ownership=whole-files
