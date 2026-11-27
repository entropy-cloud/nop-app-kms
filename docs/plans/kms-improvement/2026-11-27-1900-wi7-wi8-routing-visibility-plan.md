---
status: active
mission: kms-improvement
work-item: M1-WI7
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Front-Door Routing And Department Visibility

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI7 and WI8).
> Owner: `docs/design/kms-improvement-design.md` §2–§3; `docs/architecture/api-response-conventions.md` §6.
> Depends: WI1, WI2, WI3 (fingerprint supplies the compileKey used in route detail), WI5, WI6.

## Current Baseline

- No pre-retrieval decision step: every query goes straight to `search()` over the single store.
- `requiredRpcScope` (`http.ts:1613`) only checks token scopes; there is no resource-level (library) check.
- `telemetry/<library>/events.jsonl` and `cost.jsonl` now exist from WI5/WI6; the router can measure latency and saving there.

## Goals

- WI7: `KnowledgeQueryApi__route` chooses a subdomain (or rejects), decides scope, refuses multi-subdomain questions with `nop.err.kq.route.multi-library`, uses a deterministic fallback with zero index calls for out-of-scope questions, and records latency/saving per subdomain.
- WI8: extend visibility to operation + subdomain + identity → `allow|deny|require-approval`, with stable error codes, workitem records, and a default allow-all proof.

## Non-Goals

- No hosted decision model dependency for tests; the first provider is injectable and the default is deterministic.
- No actual answer generation from a profile summary (the scope decision only reports `needs-retrieval`/`in-scope`).
- No full ReBAC/IAM, no federation, no change to golden fixtures.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/router.test.ts' 'tests/rpc.test.ts' 'tests/library.test.ts' 'tests/scopes.test.ts' 'tests/telemetry.test.ts'` (scoped).
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.

## Phase 1 — Router Module And Decision Contract

Targets: `tools/knowledge-query/src/router.ts` (new), `tools/knowledge-query/tests/router.test.ts` (new)
Skill: none

- [x] Define `RouteDecision = {library|null, scope:'in-scope'|'needs-retrieval'|'out-of-scope'|'unsupported', reason, method:'decision'|'fallback', latencyMs, indexCallsSaved}`.
- [x] Implement deterministic routing from question tokens against each library's `name` + `description` + outline/profile metadata. Scoring rule is fixed and testable: normalize to lowercase word tokens, drop a fixed stopword set, score each library by the count of its name/description tokens present in the question; a winner requires `top >= 2` and `top >= second + 2`, otherwise two comparable winners (`top == second >= 2`) → `unsupported` and no match → `out-of-scope`. Add a negative test that an ordinary question about one subdomain is not refused.
- [x] Accept an injectable `decide(question, libraries)` function (the local StartLux decision endpoint adapter is a later provider); when it throws or is absent, fall back deterministically and report `method=fallback`.
- [x] Out-of-scope/unsupported decisions make zero index calls by contract (no `storeFor` call on those paths).
- [x] Exit: unit tests cover one winner, no winner, two winners, and injected-decision failure fallback.

## Phase 2 — `__route` Operation And Multi-Library Refusal

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/config.ts`, `docs/architecture/api-response-conventions.md`
Skill: none

- [x] Implement library-exempt `KnowledgeQueryApi__route` in `serveRpc` with `@selection`; it never requires or accepts a `library` argument. Multi-library detection is derived from the question text (two libraries' names/ids both matched at comparable scores) or an `unsupported` router verdict — never from a `library` argument, which this operation does not accept.
- [x] Add `nop.err.kq.route.multi-library` to `RPC_ERRORS` and map it to HTTP 400 (the default mapping is 500); return it only on `unsupported`.
- [x] Add `route` to `requiredRpcScope` with scope `search`; document DTO, selection, and error in the owner doc. Planned-operation count after WI1, WI3, WI5/WI6 and this plan is **two** (`__claims`, `__lineage`).
- [x] Emit exactly one telemetry event at stage `route` using WI5's writer: the event's `library` is taken from `RouteDecision.library` and the line is written to `telemetry/<chosen-library>/events.jsonl`; for `out-of-scope` with no chosen library use the registry default id with `detail.scope=out-of-scope`. Suppress WI5's generic event for this operation to avoid a duplicate. Event carries latency and `indexCallsSaved`; no document or query text.
- [x] Exit: a spy-store test proves `state.storeFor` is called zero times for out-of-scope and multi-library questions, while a real `__search` with the routed library performs one index call — this establishes the measurable baseline for `indexCallsSaved=1` rather than a tautology.

## Phase 3 — Department Visibility Check

Targets: `tools/knowledge-query/src/library.ts`, `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/tests/scopes.test.ts`
Skill: none

- [x] Extend `LibraryRecord.access` with `default: allow|deny|require-approval`, `readers?: string[]`, `departments?: string[]`; implement `checkVisibility(registry, libraryId, operation, identity, scopes)` returning the three-state verdict.
- [x] Thread `entry.scopes` from the auth gate into `serveRpc` (e.g. `state.authedScopes` set alongside `state.authedIdentity`), because scopes are not available inside `serveRpc` today. Wire `checkVisibility` **inside `serveRpc`**, after body/query parsing and `resolveLibraryArg`, for every library-scoped operation (the pre-dispatch gate cannot see the `library` argument). `__libraries` filters by the same verdict; `__route` selects only visible libraries.
- [x] Register `nop.err.kq.policy.denied` and `nop.err.kq.policy.approval-required` in `RPC_ERRORS` **and** `rpcHttpStatus` (both → 403; unmapped codes default to 500). Deny → `policy.denied`; require-approval → `policy.approval-required` plus a YAML workitem under the library workdir following the repo convention (`<corpusRoot>/<doc>/workitems/*.yaml` — or a library-level `workitems/` when no doc is involved), with a stable `workitemKey`; do not add a third JSONL schema to `telemetry/<library>/`.
- [x] Default policy (no `access` block, or `default: allow`) allows every operation: add a test that the existing single-user behavior is unchanged with no auth config. Legacy `/search`, `/v1/*` and MCP bypass `serveRpc` and stay byte-identical.
- [x] Exit: scoped tests pass; legacy `/search` bytes unchanged.

## Phase 4 — Measurement Proof And Verification

Targets: `tools/knowledge-query/tests/router.test.ts`, `docs/design/kms-improvement-design.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] Record per-subdomain routing metrics through `__events` (stage=route) and prove that out-of-scope questions save one index call in the ledger.
- [x] Update the design doc §2–§3 in present tense; append the log entry.
- [x] Run all four verify commands and record exit codes.
- [x] Exit: all four exit 0; full suite retains exactly the pre-existing golden failure.

## Execution

- Executor: ses_de3447b42ffeBwazMh2xKzjvo0

## Draft Review Record

First independent draft review (reviewer `ses_de36b350affe1rJXM2ANhkL1Ef`) rejected the initial draft for unattributed route telemetry, a tautological zero-call claim, missing scopes threading and error-code registration, a workitem surface that diverged from repo conventions, a dead multi-library trigger, an untested false-positive risk, and an off-by-one planned-operation count. All findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi78-draft-1-d4e5f6a7 to ses_de36b350affe1rJXM2ANhkL1Ef
- 2026-11-27：iteration 1，共识 pass #review-wi78-draft-1-d4e5f6a7

## Verification

- pass test 2026-11-27-p4-scoped exit=0
- pass typecheck 2026-11-27-p4-typecheck exit=0
- pass doc-refs 2026-11-27-p4-docrefs exit=0
- pass doc-timeliness 2026-11-27-p4-doctime exit=0

## Closure

- dispatch audit #audit-wi78-closure-1-e7f8a9b0 to ses_de33aa9b7ffeVxIDqQ27JYF14w
- accepted #audit-wi78-closure-1-e7f8a9b0: accepted — ownership=whole-files
