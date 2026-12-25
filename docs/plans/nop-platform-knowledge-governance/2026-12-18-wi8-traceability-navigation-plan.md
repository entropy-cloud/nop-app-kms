---
status: active
mission: nop-platform-knowledge-governance
work-item: M3-WI8
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi8-traceability-navigation-plan Traceability Graph Navigation In /v1 (M3-WI8)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M3-WI8 ("traceability graph navigation in `/v1`: query endpoints for coverage questions ('which requirements lack tests', 'which code has no requirement') reusing graph.ts typed navigation", deps WI7, delivered in commit 18abf7c4); design `docs/design/nop-platform-knowledge-governance-design.md` §3 (覆盖度查询 API: canonical operations registered on the `/r/` surface, `/v1/traceability/*` only as compatibility adapters) + Cross-Cutting (flat request body + `ApiResponse` shape; honest-envelope discipline)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi7-traceability-anchors-plan.md` (delivered — `traceabilityChain`, `TRACEABILITY_GAP_KINDS`, evidence-backed links; WI8 is its declared promotion trigger), `docs/architecture/api-response-conventions.md` (ApiResponse + operation-registry authority), `docs/architecture/knowledge-query.md` (surfaces + WI6/WI7 owner sections)

## Current Baseline

- WI7 (delivered, commit 18abf7c4): `tools/knowledge-query/src/traceability.ts` exports the frozen internal API — `TRACEABILITY_GAP_KINDS` (closed union `unimplemented | untested | unresolved-link | degraded-anchor`), `TraceabilityGap`/`TraceabilityChainLeg`/`TraceabilityChainResult`, `traceabilityChain(store, requirementId, opts?)` (honest envelope `{ requirementId, chain, gaps, coverage: {implemented, verified}, fingerprintState }`; a nonexistent requirement id is the ONE error case, missing legs are gaps), and `writeEvidenceBackedLink`. Its header states the WI8 promotion trigger: endpoint modules WRAP these exports; no logic moves and no transport seam is added to `traceability.ts`.
- Canonical `/r/` surface today: `tools/knowledge-query/src/http.ts` dispatches `KnowledgeQueryApi__*` / `KnowledgeWikiApi__*` operations with `RpcError`/`RPC_ERRORS`, `project()` (`@selection` with unknown-field hard failure `nop.err.kq.search.invalid-selection`), flat request bodies (`query`/`body` merged per key), scope mapping in the `requiredScope(operation)` suffix table, and `ApiResponse` envelope (`{status:0,data}` / `{status:-1,code,msg}`). No `__traceability` / `__traceabilityGaps` / `__symbolTrace` operation exists.
- `/v1` surface today: `requiredScope(pathname)` maps `/v1/search|deepsearch|graph|domain|stats|chapter` to scopes; sibling `/v1/graph/*` handlers (`serveGraphNeighbors`/`serveGraphPath`) validate params with `sendV1Error(400 'invalid-parameter', {field, allowed})` and 404 via `sendV1Error(res, 404, 'not-found', ...)`. No `/v1/traceability/*` route exists.
- `src/openapi.ts` hand-builds the `/v1/openapi.json` contract; `src/api-catalog.ts` (`GET /api`) hand-lists `/v1` + `/r/` endpoints including the `KnowledgeWikiApi__*` rows. Neither carries a traceability entry.
- Knowledge-object persistence: `src/knowledge-objects.ts` `KnowledgeObjectStore` over the standalone `tools/knowledge-query/index-data/knowledge-objects.sqlite` + blob root (CLI tools default there: `src/ingest-lifecycle.ts`, `src/governance-cli.ts`, `src/governance-feed.ts`). The HTTP service does NOT yet open a `KnowledgeObjectStore` — `ServiceState` has no ko-store handle; WI2/WI11 write via CLI only.
- Gap: WI7's chain query is import-only. No query surface answers coverage questions; the design §3 canonical operations and compatibility adapters are unimplemented; `docs/architecture/api-response-conventions.md` §3 registry has no traceability rows (its registry currently claims "planned-operation count is zero").

## Goals

- Three canonical operations registered on the `/r/` surface with the design's exact names, honoring flat request bodies, the `ApiResponse` envelope, scope gating, and `@selection` projection with unknown-field hard failure:
  - `KnowledgeQueryApi__traceability` — flat `requirementId` (required) → the WI7 `traceabilityChain` honest envelope verbatim (`requirementId`, `chain`, `gaps` (always present, possibly empty), `coverage`, `fingerprintState`).
  - `KnowledgeQueryApi__traceabilityGaps` — flat optional `kind` (validated against the WI7 closed union) → per-requirement gap report `{ requirements: [{requirementId, coverage, gaps, fingerprintState}], total, kinds }`; `gaps`/`requirements` arrays are always present (empty lists are answers, never errors) and no response ever claims coverage "complete".
  - `KnowledgeQueryApi__symbolTrace` — flat `ref` (required, `nop-code:`/`vfs:` anchor ref or ko id) → reverse report `{ ref, objects: [{id, type, title, leg, direction, resolved, evidence?}], total, fingerprintState }`; a ref nothing references returns an empty `objects` array, not an error.
- Three `/v1` compatibility adapters that forward to the same internal implementations (no independent logic): `GET /v1/traceability/requirement/{id}`, `GET /v1/traceability/gaps?kind=...`, `GET /v1/traceability/symbol/{ref}`, translating path/query params into the canonical flat args and translating canonical errors onto the `/v1` error taxonomy.
- Owner-doc alignment in the same change: `docs/architecture/api-response-conventions.md` operation registry rows + delivered-notes for the three operations, and a `docs/architecture/knowledge-query.md` "Traceability Navigation (WI8)" section.

## Non-Goals

- No MCP tool surface (WI12) — `mcp.ts` is not touched.
- No console views (WI10), no governance report objects (WI9), no coverage matrix/persistence of query results.
- No logic changes inside `src/traceability.ts` (the WI7 promotion trigger says endpoints wrap, not edit; any needed additive store accessor goes in `knowledge-objects.ts` per the File Overlap Declaration).
- No live nop-code resolution and no `matched`/`stale` fingerprint activation — the WI6 `NopCodeResolver` seam stays `null` in shipped paths (absent mode); `stale-anchor` (design §3's wording) is NOT introduced as a new kind: gaps validate against the WI7 closed union.
- No roadmap edits and no commits (the coordinator ticks the WI8 checkbox and delivers Git state).
- No auth model changes: the adapters follow the existing sibling gating (`requiredScope`), they do not add a new scope or scheme.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/api-response-conventions.md` (operation registry — explicit update item), `docs/architecture/knowledge-query.md` (surfaces + new WI8 section), design `docs/design/nop-platform-knowledge-governance-design.md` §3 (read-only contract source)
- Skill Selection Basis: `Skill: none` — no reusable skill covers API-surface wiring; conventions come from `docs/architecture/api-response-conventions.md` (the wire contract) and the existing `/r/` + `/v1` patterns in `src/http.ts`.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node >= 25 ESM, pnpm workspace; commands from `docs/context/project-context.md`; no new ports, env, or secrets).
- Config addition (Phase 1 Decision): `knowledge-objects.db` / `knowledge-objects.blob-root` config keys (resolved like other repo-relative paths, default `index-data/knowledge-objects.sqlite` + `<db dir>/blobs` to match the CLI tools' defaults) so `ServiceState` can open a read-path `KnowledgeObjectStore`. Unset/absent file = the traceability operations answer the honest empty envelope (empty chain/gaps/objects), never a fabricated 500 and never a silent default-store fallback.
- No data migration: read-only over existing WI1/WI2/WI7 stores; no schema change expected (any additive accessor is an index/read helper, not DDL).

## File Overlap Declaration

- `src/traceability.ts` is consumed, not edited (WI7 froze its public internal API). `src/http.ts` is the main touched file (canonical dispatch + `/v1` adapters + scope mapping) — it is shared with every other surface, so all edits are additive branches in the existing dispatch/`requiredScope` functions; no reordering of existing branches. `src/knowledge-objects.ts` may receive a strictly-additive read accessor (e.g. list-by-anchor-ref) if list-by-type/link-target helpers prove insufficient — declared as expected, no write-path or identity change. `src/openapi.ts`, `src/api-catalog.ts`, `src/v1.ts` are additive-only. Tests: new `tests/traceability-api.test.ts` plus additive cases in `tests/rpc.test.ts`, `tests/http.test.ts`, `tests/v1.test.ts`; `tests/conformance.test.ts` + `tests/fixtures/conformance-cases.yaml` gain three declarative cases if the fixture schema supports them without structural change (otherwise the envelope assertions live in the rpc suite and the gap is recorded in Closure Findings as a scoped-verification note).

## Phase 1 — Canonical `/r/` operations over the WI7 chain API

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/knowledge-objects.ts` (additive accessor only if needed), `tools/knowledge-query/tests/traceability-api.test.ts`, `tools/knowledge-query/tests/rpc.test.ts`
Skill: none

- [x] Add (Decision): ko-store wiring for the query service. Add the `knowledge-objects.db` / `knowledge-objects.blob-root` config keys with a lazily-opened `ServiceState` handle (read path only; opened like `storeFor()`, closed at shutdown). Absent config or absent db file → operations return the honest empty envelope (`requirements: [], total: 0`, `objects: []`, chain calls error only on a truly unknown id) and a `/health`-visible `knowledgeObjects: {configured, present}` fact, not an exception. Rationale: WI7's consumers (CLI tools) already default to `index-data/knowledge-objects.sqlite`, so the server reading the same location keeps one source of truth; rejected alternative: hard-failing when the file is absent (would make a fresh install answer 503 for a legitimately empty object store — dishonest in the other direction). Residual risk: a stale db (objects captured before anchors existed) yields empty-ish chains — that IS the honest answer for that store.
- [x] Add (Add): `KnowledgeQueryApi__traceability` dispatch branch in `src/http.ts`: flat `requirementId` from `body`/`query` (missing/empty → `RpcError(RPC_ERRORS.invalidParameter, 'requirementId is required')`), unknown id → `RpcError(RPC_ERRORS.notFound, ...)` mapping `traceabilityChain`'s single error case; success = `project()` over the WI7 envelope verbatim. Scope: `search` (add `__traceability` to the `requiredScope(operation)` search-suffix group — read-only coverage question, same class as `__claims`/`__lineage`). No logic added beyond arg validation + call.
- [x] Add (Add): `KnowledgeQueryApi__traceabilityGaps` dispatch branch: iterate stored requirement objects (`store.list({ type: 'requirement' })` or the additive accessor), run `traceabilityChain` per requirement, filter by flat optional `kind` validated against `TRACEABILITY_GAP_KINDS` (unknown kind → `invalidParameter` carrying `allowed: [...TRACEABILITY_GAP_KINDS]` — `stale-anchor` from design §3 is deliberately not accepted; the WI7 union is the contract). Response: `{ requirements: [{requirementId, coverage, gaps, fingerprintState}], total, kinds: [...TRACEABILITY_GAP_KINDS] }`; `kind`-less calls return every requirement with its full gap list — "which requirements lack tests" reads `coverage.verified=false` / `kind=untested`.
- [x] Add (Add): `KnowledgeQueryApi__symbolTrace` dispatch branch: flat required `ref`; reverse scan over stored objects' links (`link.to === ref`) and anchors (`ref` equality) via additive read accessor(s); each hit reports `{id, type, title, leg, direction, resolved, evidence?}`; response `{ ref, objects, total, fingerprintState }` where `fingerprintState` aggregates anchor resolutions through the WI6 absent-mode semantics (`'absent'` shipped). A ref with zero hits is an empty `objects` array (HTTP-successful), not a 404 — "which code has no requirement" is a negative answer, and the honest envelope keeps it queryable.
- [x] Add (Proof): `tests/traceability-api.test.ts` + additive `tests/rpc.test.ts` cases: seeded ko store with full chain / missing test leg / missing anchor leg / unresolved link / unknown requirementId / unknown `kind` / empty store; every response asserted as exact `ApiResponse` shape (`status:0` + `data` only; failure `status:-1` + `code`+`msg`, `data` absent); `@selection` projection + unknown-field hard failure (`nop.err.kq.search.invalid-selection`) asserted per operation; scope gating asserted (no-scope → `nop.err.kq.auth.no-permission` on the `/r/` face).
- [x] Proof: `pnpm -C tools/knowledge-query test` (scope: traceability-api + rpc suites green) and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] All three canonical operations answer on `/r/` with the exact design names, flat bodies, `ApiResponse` envelope, `@selection` semantics, and `search` scope; failure modes are typed (`invalidParameter` / `notFound`), and empty coverage answers are empty arrays — never errors, never "complete" claims.
- [x] `docs/architecture/knowledge-query.md` WI8 section may be deferred to Phase 3's consolidated docs pass — stated here at execution time if so.
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only (the Phase 1 ko-store wiring decision); if nothing else needs the log, state "No log entry required" rather than writing filler.

## Phase 2 — `/v1/traceability/*` compatibility adapters + machine-readable surface

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/openapi.ts`, `tools/knowledge-query/src/api-catalog.ts`, `tools/knowledge-query/src/v1.ts` (only if the adapter shares `classifyThrown`-style helpers — no behavior change), `tools/knowledge-query/tests/v1.test.ts`, `tools/knowledge-query/tests/http.test.ts`
Skill: none

- [x] Add (Add): `GET /v1/traceability/requirement/{id}` — thin adapter: parse the path id, forward to the same internal implementation the canonical `__traceability` branch calls, project the result onto the `/v1` shape (the honest envelope plus the existing `usage` line convention like `/v1/graph`). Errors map onto the `/v1` taxonomy via `sendV1Error`: missing/empty id or unknown `kind` → 400 `invalid-parameter` (with `field`/`allowed` detail, matching `serveGraphNeighbors`' shape), unknown requirement id → 404 `not-found`, auth gate identical to sibling `/v1` routes (`requiredScope('/v1/traceability/...') → 'search'`). No independent derivation logic: the adapter owns only path/query parsing and error translation.
- [x] Add (Add): `GET /v1/traceability/gaps?kind=...` and `GET /v1/traceability/symbol/{ref}` adapters under the same rules (forward + translate; `kind` validated against `TRACEABILITY_GAP_KINDS` with the same `allowed` detail).
- [x] Add (Add): `src/openapi.ts` — `/v1/traceability/requirement/{id}`, `/v1/traceability/gaps`, `/v1/traceability/symbol/{ref}` paths with request/response schemas mirroring the honest envelope and the `/v1` error schema; `src/api-catalog.ts` — three `EndpointDoc` rows (params, returns, `ex` examples) plus the three `/r/` canonical rows (matching how the catalog lists `KnowledgeWikiApi__*`).
- [x] Add (Proof): `tests/v1.test.ts` additive cases — each adapter success shape, 400 invalid-parameter (missing id, unknown `kind` with `allowed` detail), 404 not-found (unknown requirement id), and an adapter/canonical equivalence assertion (same seeded store: `/v1` JSON `data` content equals the canonical `__traceability`/`__traceabilityGaps`/`__symbolTrace` data, proving no drift); `tests/http.test.ts` cases — `requiredScope` mapping and openapi structural invariants (paths present, local `$refs` resolve).
- [x] Proof: `pnpm -C tools/knowledge-query test` (scope: v1 + http + traceability-api suites green) and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] A cold client can discover the surface (`/api` + `/v1/openapi.json` both describe it), call all three adapters, and get identical answers to the canonical operations on the same store; the adapters contain no derivation logic of their own.
- [x] No owner-doc update required in this phase (catalog/openapi are code-owned surface descriptions; the normative registry update is Phase 3's explicit item).
- [x] `docs/logs/` updated — "No log entry required" unless an execution decision lands.

## Phase 3 — Owner-doc registry update + full verification

Targets: `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add (Fix): `docs/architecture/api-response-conventions.md` — add the three operation rows to the §3 registry table (`KnowledgeQueryApi__traceability` legacy route `GET /v1/traceability/requirement/{id}`, `__traceabilityGaps` → `GET /v1/traceability/gaps?kind=...`, `__symbolTrace` → `GET /v1/traceability/symbol/{ref}`), plus a delivered-notes paragraph in the §3 prose (flat args, scope, envelope, `@selection`, honest-envelope rules, gap-kind closed union) and correct the "planned-operation count is zero" statement so the registry stays truthful.
- [x] Add (Add): `docs/architecture/knowledge-query.md` — current-tense "Traceability Navigation (WI8)" section after the WI7 section (canonical op names, adapter forwarding rule, ko-store config keys, absent-fingerprint mode, empty-array semantics), earlier sections untouched; run `node tools/check-docs-garbled.mjs` on both touched docs.
- [x] Proof: full verification on the final worktree, all four bound keys, real commands from `docs/context/project-context.md`: `pnpm -C tools/ingest-pipeline test` + `pnpm -C tools/knowledge-query test` (`test`), `pnpm -C tools/knowledge-query run typecheck` (`typecheck`), `node tools/check-doc-references.mjs` (`doc-refs`), `node tools/check-doc-timeliness.mjs` (`doc-timeliness`) — all exit 0; any scoped pass labeled scoped with residual risk named.
- [x] Proof: cold-start replay check — with chat closed, a fresh session can start from this plan + owner docs (paths, commands, baseline all present) and `git status` shows exactly the declared targets plus the plan file.

Exit Criteria:

- [x] `docs/architecture/api-response-conventions.md` registry lists all three delivered operations with their `/v1` legacy routes; no owner-doc drift remains (registry count statement matches reality).
- [x] `docs/architecture/knowledge-query.md` documents the delivered surface current-tense; doc hygiene checks pass.
- [x] Full four-key verification green; `docs/logs/` carries the aggregate WI8 entry per `docs/age-guides/log-writing.md` (decision-bearing content only).

## Draft Review Record

- dispatch review #review-cold-2026-12-18-wi8-traceability-navigation-plan-1-90b9b050 to review-wi8
- 2026-12-18：iteration 1，共识 accepted #review-cold-2026-12-18-wi8-traceability-navigation-plan-1-90b9b050
Independent cold-start review (review-wi8, no drafting involvement). Baseline verified live
against `tools/knowledge-query/src` (TRACEABILITY_GAP_KINDS union, requiredRpcScope/requiredScope
tables, rpcError envelope with optional `errors` detail, sendV1Error 400/404 shapes, catalog +
openapi carrying no traceability rows, registry "planned-operation count is zero", ServiceState
lacking a ko-store handle, `knowledge-objects.db` config keys absent today) — all plan claims
match. Design §3 wording `kind=stale-anchor` is consciously not accepted: the plan binds the gap
filter to the WI7 closed union and records the deviation in Non-Goals; reviewers of closure should
hold that line. Minor note, not blocking: Phase 1's failure-envelope assertion ("code+msg, data
absent") should tolerate the existing optional `errors` detail key that `rpcError` already emits
for detail-carrying failures (e.g. the unknown-`kind` `allowed` list), consistent with the
`/v1` adapter shape the plan itself specifies.

## Verification

- payload 3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b base=18abf7c483b6b72b780ee95404f2757e0c0228c7 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi8-traceability-navigation-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/tests/fixtures/golden-legacy.json","tools/knowledge-query/tests/http.test.ts","tools/knowledge-query/tests/rpc.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/v1.test.ts"]
- pass test 2026-12-18-wi8-lead-test exit=0 payload=3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b
- pass typecheck 2026-12-18-wi8-lead-tc exit=0 payload=3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b
- pass doc-refs 2026-12-18-wi8-lead-docrefs exit=0 payload=3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b
- pass doc-timeliness 2026-12-18-wi8-lead-doctime exit=0 payload=3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b
## Closure

- dispatch audit #audit-cold-2026-12-18-wi8-traceability-navigation-plan-1-dd0e1a09 to audit-wi8
- accepted #audit-cold-2026-12-18-wi8-traceability-navigation-plan-1-dd0e1a09: independent cold-start closure audit (audit-wi8, distinct from draft reviewer review-wi8 and executor executor-wi8b; executor-wi8's interrupted dispatch was resumed by executor-wi8b, actual executing session recorded in ## Execution) — ownership=whole-files: worktree diff is exactly the 14 declared payload paths (git status re-checked after audit; test-results/scenarios-latest.json restored to its pre-audit content, sha 55c75f9d…, after the auditor's suite run), no commits made, mcp.ts and design doc untouched (WI12/WI9 out of scope held); behavior verified against design §3: the three canonical ops `KnowledgeQueryApi__traceability`/`__traceabilityGaps`/`__symbolTrace` dispatch on `/r/` with flat bodies (requirementId / optional kind / required ref), search-scope suffix gating (`requiredRpcScope` + `/v1/traceability/` mapping), `@selection` projection with unknown-field hard failure `nop.err.kq.search.invalid-selection` (traceability-api.test.ts:186), ApiResponse status:0 data-only success / status:-1 code+msg failure; `/v1/traceability/requirement/{id}`/`gaps`/`symbol/{ref}` are forward-only adapters over the shared helpers (traceabilityRequirementData/traceabilityGapsData/symbolTraceData — no independent derivation logic), mapping to 400 invalid-parameter with {field,allowed} detail and 404 not-found; adapter↔canonical equivalence asserted per op in v1.test.ts:418-467 (`v1.body === {usage, ...canonical.data}`, including filtered-gaps and ko-id-ref cases); gap `kind` bound to WI7's frozen `TRACEABILITY_GAP_KINDS` (unimplemented|untested|unresolved-link|degraded-anchor) — `stale-anchor` rejected with `errors.allowed` and a test asserts it is not in the allowed list (traceability-api.test.ts:235-242); no `stale-anchor` kind exists anywhere in shipped code; absent ko-store answers honest empty (`{requirements:[],total:0,kinds}` asserted; `__traceability` on absent store / unknown id = `nop.err.kq.doc.not-found`); `/health` reports `knowledgeObjects:{configured,present}`; golden-legacy.json diff is exactly the additive `knowledgeObjects` key; fingerprintState absent-only (`'absent'` shipped, matched/stale gated on the WI10 seam); scope denial asserted as shipped `nop.err.auth.no-permission` on the /r/ face (traceability-api.test.ts:279-295) and 403 permission-denied on /v1 (http.test.ts); conformance-deviation ruling: ACCEPTABLE — the plan's File Overlap Declaration itself declares the conditional fallback (conformance-cases.yaml has no ko-store seeding mechanism, so the reference server cannot seed one), envelope assertions live in traceability-api.test.ts + rpc.test.ts as the plan prescribes, and this scoped-verification note is hereby recorded in Closure as required; verification re-run by the auditor: fixed-point snapshot reproduced payload=3b52752b7df858982133c7e1d6b00d8f642c1aecdf4e81b042ece7bf28f8ba0b base=18abf7c483b6b72b780ee95404f2757e0c0228c7, typecheck exit=0, doc-refs exit=0, doc-timeliness exit=0 (check-docs-garbled findings pre-exist on base in an unrelated analysis doc, not a bound gate); knowledge-query suite 631 pass/0 fail/10 skipped; docs in place (roadmap WI8 ticked, log entry, api-response-conventions §3 three rows + delivered-notes + truthful zero planned-operation count, knowledge-query.md WI8 section); ## Execution records executor-wi8b; plan-status --check receipt integrity PASS.

## Execution

- Executor: executor-wi8b

Coordinator dispatch record: executor-wi8 was dispatched first and died on a provider rate limit mid-Phase-1 (uncommitted partial http.ts only); executor-wi8b was dispatched as the resuming executor, judged and kept the inherited diff, and completed all phases. Actual executing session: executor-wi8b.

## Deferred But Adjudicated

### MCP tool surface for traceability queries

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: design §5 + roadmap WI12 own the MCP mirror of these canonical operations; Cross-Cutting says MCP mirrors REST only after the REST surface exists.
- Successor Required: `yes` — reopening event: WI12 plan activation on this roadmap.

### Coverage/gap reports as first-class knowledge objects

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: roadmap WI9 owns governance reports as `governance-state` objects with the evidence-citation gate; WI8 delivers the query surface they will be built from.
- Successor Required: `yes` — reopening event: WI9 plan activation on this roadmap.
