---
status: active
mission: nop-platform-knowledge-governance
work-item: M4-WI12
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi12-mcp-traceability-tools-plan MCP Traceability Tools (M4-WI12)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M4-WI12 (deps WI8, delivered — commit `3e75b650` per WI8 plan payload `3b52752b…`)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi8-traceability-navigation-plan.md` (delivered canonical ops + `/v1` adapters), `docs/design/nop-platform-knowledge-governance-design.md` §5 + Cross-Cutting ("MCP mirrors REST"), `docs/architecture/api-response-conventions.md`

## Verify Key Bindings

Frontmatter `verify` keys bind to the real commands in `docs/context/project-context.md`:

- `test` = `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test`
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`
- `doc-refs` = `node tools/check-doc-references.mjs`
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`

## Current Baseline

- WI8 (delivered, commit `3e75b650`) shipped three canonical operations on `/r/`: `KnowledgeQueryApi__traceability`, `KnowledgeQueryApi__traceabilityGaps`, `KnowledgeQueryApi__symbolTrace` (flat bodies, `ApiResponse` envelope, search-scope gating on HTTP, `@selection` projection with unknown-field hard-fail `nop.err.kq.search.invalid-selection`), plus forward-only `/v1/traceability/*` adapters over shared helpers `traceabilityRequirementData` / `traceabilityGapsData` / `symbolTraceData` in `tools/knowledge-query/src/http.ts`.
- `tools/knowledge-query/src/openapi.ts` `buildOpenApiDocument()` is the single machine-readable schema source for the `/v1` surface; it carries `TraceabilityResponse`, `TraceabilityGapsResponse`, `SymbolTraceResponse` component schemas and the per-operation parameter definitions.
- `tools/knowledge-query/src/mcp.ts` registers 8 hand-written tool definitions (`search`, `deepsearch`, `domain`, `chapter`, `stats`, `wiki_page`, `wiki_claims`, `wiki_status`); the read-only wiki tools are the precedent for MCP exposure of canonical-face data: local stdio transport (no token/scope material exists there), read-only verbs only, honest not-found/empty answers, errors via `FilterError` → JSON-RPC `-32602` or `toolError` `isError`.
- `tools/knowledge-query/tests/mcp.test.ts` drives the server as a real subprocess (handshake → `tools/list` → `tools/call`) and asserts the exact tool-name list, plus an in-process `createMcpHandler` fixture pattern; `tests/traceability-api.test.ts` carries the seeded WI8 ko-store fixture (R1 covered / R2 untested / R3 broken link, absent-fingerprint mode).
- Gap: the MCP surface has no traceability tools — an agent on the stdio transport cannot ask coverage questions ("which requirements lack tests") without falling back to generic search. Roadmap WI9 (reports) and WI10 (console) are unstarted and out of scope here.

## Goals

- The three canonical WI8 operations are callable as MCP tools (`tools/call`) on the existing stdio server, with request/response schemas derived from the same source as the REST/OpenAPI surface (openapi generation pipeline reuse per design §5) — not a hand-maintained parallel schema set.
- `@selection` projection and unknown-selection-field hard-fail semantics apply to the new MCP tools exactly as on the canonical face.
- Scope/auth behavior is consistent with the existing read-only MCP wiki tools; empty/absent-store answers are honest envelopes, never errors.
- Mirror parity is proven by test: for the same state and arguments, MCP tool output equals the canonical operation's data envelope.

## Non-Goals

- No new REST endpoints and no changes to the existing `/r/` or `/v1/traceability/*` wire behavior (WI8 surface is frozen as delivered).
- No report objects (WI9): no coverage/gap report as a first-class KnowledgeObject, no evidence-citation publish gate.
- No console work (WI10): no React views, no web bundle changes.
- No deepsearch/graph MCP tool changes beyond appending the new tools to `tools/list`.
- No roadmap edits, no commits, no `docs/logs/` writes by this plan beyond what closure policy already owns (coordinator-side).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/knowledge-query.md` (MCP surface section — update in Phase 3); read-only contract sources: `docs/design/nop-platform-knowledge-governance-design.md` §3/§5, `docs/architecture/api-response-conventions.md`
- Skill Selection Basis: `Skill: none` — no reusable skill covers MCP tool registration; the method is the existing mcp.ts/mcp.test.ts pattern.

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline: hermetic test fixtures (`embedding.adapter: none`, temp roots) as in `tests/traceability-api.test.ts`; MCP tests spawn `server.ts mcp` subprocesses on a temp root.
- No data migration; the ko store is opened lazily and stays disposable (`index-data/`).

## Known Shared Surfaces (doc-surface overlap — ordering declared)

- `docs/architecture/knowledge-query.md` is the shared doc surface. This plan's Phase 3 adds the MCP traceability tools to the existing MCP/consumption section. WI9 and WI10 plan drafts do not exist yet; when their doc passes are drafted they must follow the standing one-writer-at-a-time rule (WI5/WI6/WI11 precedent): **WI12's Phase 3 doc edit lands first (this plan is dispatched ahead of WI9/WI10); whichever of WI9/WI10's doc passes runs later rebases on WI12's delivered version of `knowledge-query.md` — no concurrent writes to this file.** The coordinator serializes accordingly. If WI9/WI10 execution starts before this plan's Phase 3, the order inverts with the same rule: the later doc pass rebases; either way exactly one writer at a time.

## Phase 1 — Schema source and tool registration

Targets: `tools/knowledge-query/src/openapi.ts`, `tools/knowledge-query/src/mcp.ts`, `tools/knowledge-query/src/http.ts` (additive export-only: the WI8 shared helpers, the `@selection` parser/projection, and the error classes are exported for the MCP face; the WI8 wire surface stays frozen)
Skill: `none`

- [x] Add (Decision): schemas for the three MCP tools are derived from `buildOpenApiDocument()` (path parameters + `components.schemas.TraceabilityResponse` / `TraceabilityGapsResponse` / `SymbolTraceResponse`) instead of hand-written duplicates — design §5 requires in/out schemas "same-source as canonical ops" via openapi pipeline reuse. Alternative rejected: copying the JSON Schema trees into mcp.ts (the drift WI8's single-source rule exists to prevent). Residual risk: the derived schemas are JSON Schema for HTTP payloads, so the derivation layer must map OpenAPI path/query parameters into MCP tool `inputSchema` properties (id/ref/kind become required/optional arguments) — that mapping itself is the only new logic, kept in one place (`openapi.ts` exports a helper, e.g. `traceabilityToolSchemas()`, consumed by mcp.ts).
- [x] Add: register three tools appended after `wiki_status` in `TOOL_DEFINITIONS` — `traceability_requirement` (args: `requirementId` required, optional `@selection`), `traceability_gaps` (args: optional `kind`, optional `@selection`), `symbol_trace` (args: `ref` required, optional `@selection`) — with agent-facing descriptions written for tool selection (when to use which, honest-envelope note), following the wiki-tool precedent. `kind` is bound to the frozen WI7 union `unimplemented|untested|unresolved-link|degraded-anchor`; unknown kind is a `-32602` protocol error carrying the allowed union (mirror of the canonical invalid-parameter behavior).
- [x] Add: tool bodies forward to the existing shared helpers (`traceabilityRequirementData` / `traceabilityGapsData` / `symbolTraceData` exported from `http.ts`) — zero traceability logic re-implemented in mcp.ts (design §5 "MCP mirrors REST"; WI8 adapter-forwarding rule applied to the MCP face). `@selection` on MCP arguments flows through the same parser/projection used by the `/r/` face (export the existing parser from `http.ts` if not already); an unknown selection field hard-fails with the same `invalid-selection` semantics surfaced as a JSON-RPC `-32602` error naming the offending field.
- [x] Add (Decision): no token/scope gate on the MCP tools — consistent with the existing read-only wiki tools: the stdio transport carries no auth material, the tools are read-only, and the search-scope requirement remains an HTTP-face property. Alternative rejected: inventing an MCP-side token argument (no precedent, no transport for it). Residual risk: any future network-facing MCP transport inherits this decision and must re-open it — recorded here as the promotion trigger.
- [x] Proof: index-backed gating matches the existing contract — the three tools work without a prebuilt search index the way the canonical face does (absent ko store = honest empty `traceability_gaps` / empty `symbol_trace`; `traceability_requirement` on a truly unknown id is the single error case, mirroring the canonical 404 as a tool error), verified in Phase 2 tests.

Exit Criteria:

- [x] `tools/list` returns 11 tools in the documented order; each new tool's `inputSchema` is provably derived from the openapi document (a test in Phase 2 asserts the derivation, not a byte-equal copy).
- [x] No behavioral change to the 8 existing tools (their definitions, gating, and error paths untouched).
- [x] No owner-doc update required in Phase 1 — docs land in Phase 3.
- [x] `docs/logs/` — no log entry required at this phase; closure policy owns the aggregate entry.

## Phase 2 — Behavioral tests and mirror parity

Targets: `tools/knowledge-query/tests/mcp.test.ts`, `tools/knowledge-query/tests/traceability-api.test.ts` (fixture reuse only if needed)
Skill: `none`

- [x] Add: extend `tests/mcp.test.ts` in its established conventions — subprocess handshake tests plus the in-process `createMcpHandler` fixture. New coverage: (1) `tools/list` includes the three new tools in order; (2) `traceability_requirement` on a seeded ko store returns the honest envelope (`requirementId`, `chain`, `gaps`, `coverage`, `fingerprintState: 'absent'`, degraded-anchor gaps) through `result.content[0].text` JSON; (3) `traceability_gaps` full and `kind=untested` filtered runs; unknown `kind` → `-32602` with the allowed union; (4) `symbol_trace` anchored/link-hit and honest-empty (`total: 0`) runs; missing `ref` → missing-required-argument error.
- [x] Add (Proof): mirror-parity assertions — for the same seeded state and arguments, each MCP tool's parsed output deep-equals the canonical operation's data envelope (`traceabilityRequirementData` / `traceabilityGapsData` / `symbolTraceData` results, i.e. the `data` of the `/r/` `ApiResponse`). This is the mechanical form of "MCP mirrors REST" (design §5, Cross-Cutting).
- [x] Add: `@selection` semantics on MCP — a valid selection (e.g. `requirementId,coverage{implemented,verified}`) projects the MCP output exactly as the canonical face does; an unknown selection field hard-fails with an error naming the field (same `invalid-selection` semantics, MCP error surface).
- [x] Add: absent-store honesty — with `knowledge-objects.db: null`, `traceability_gaps` and `symbol_trace` return the empty envelopes (never errors); `traceability_requirement` on an unknown id is the single error case.
- [x] Proof: full suite and typecheck green — `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` (scoped to this package; full-repo command recorded in `## Verification` at closure).

Exit Criteria:

- [x] Every new behavioral exit above is asserted by a running test; no assertion-only-on-types coverage.
- [x] Pre-existing tests untouched except the `tools/list` name-array update forced by the new tools (single-site edit).
- [x] No owner-doc update required — docs land in Phase 3.
- [x] `docs/logs/` — no log entry required.

## Phase 3 — Owner docs and verification closure

Targets: `docs/architecture/knowledge-query.md`
Skill: `none`

- [x] Add: current-tense update to the MCP/consumption section of `docs/architecture/knowledge-query.md`: the three traceability MCP tools, their same-source schema derivation (openapi pipeline reuse), `@selection` + unknown-field hard-fail semantics, absent-store honest-empty behavior, and the no-token stdio scope posture (with the network-transport reopening trigger). Respect the shared-surface ordering declared above; run `node tools/check-docs-garbled.mjs` on the touched doc.
- [x] Proof: doc hygiene — `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` exit 0.
- [x] Proof: mechanical plan gate — `node tools/plan-status.mjs --check docs/plans/nop-platform-knowledge-governance/2026-12-18-wi12-mcp-traceability-tools-plan.md` clean; re-run after every receipt edit.
- [x] Proof (Add): scoped verification recorded — `test`, `typecheck`, `doc-refs`, `doc-timeliness` pass lines in `## Verification`; each pass labeled with its actual scope (package-scoped tests).

Exit Criteria:

- [x] `docs/architecture/knowledge-query.md` matches shipped behavior: a cold reader can tell which traceability tools exist over MCP, their schemas' source, and their error/empty semantics.
- [x] No roadmap edit by this plan (the WI12 checkbox is ticked only at closure by the coordinating session).
- [x] `docs/logs/` — aggregate closure entry per the log policy is coordinator-owned; no filler entry written by the executor.

## Execution

- Executor: executor-wi12b

Coordinator dispatch record: executor-wi12 was dispatched first and died on a provider rate limit mid-implementation (partial http/mcp/openapi/mcp.test.ts edits — an actual executing session of this plan); executor-wi12b resumed, judged the inherited diffs, completed all phases and verification, then died on a rate limit during final reporting; the coordinator re-ran all four verification gates green on the completed worktree and recorded the pass lines. The recorded Executor is the session that completed implementation and verification; both sessions executed this plan (the ledger grammar carries one Executor id).

## Draft Review Record

- dispatch review #review-b1-2026-12-18-wi12-mcp-traceability-tools-plan-1-c5d2f8e4 to review-wi9-10-12
- 2026-12-18：iteration 1，共识 pass #review-b1-2026-12-18-wi12-mcp-traceability-tools-plan-1-c5d2f8e4
  Cold-start continuity verified: baseline matches real code — `mcp.ts` has exactly 8 tools (`search`…`wiki_status`) so the 11-tool exit criterion adds up; `createMcpHandler`/`FilterError`→`-32602`/`isError` surfaces as described; `openapi.ts` carries the three traceability component schemas and is the declared single schema source; `traceability-api.test.ts` seeded fixture (R1/R2/R3, absent-fingerprint) exists. Scope correct: openapi-derived schemas (no hand-copied JSON Schema), tool bodies forward to the WI8 shared helpers with zero re-implementation, mirror-parity deep-equal tests, `@selection` with unknown-field hard-fail mirrored on the MCP face, no-token stdio posture with a recorded network-transport reopening trigger. One-writer-at-a-time ordering declared with the WI9/WI10 rebase rule.
  Non-blocking finding: `traceabilityRequirementData` / `traceabilityGapsData` / `symbolTraceData` and `parseSelection` are currently module-private in `http.ts` (not exported). The plan's Phase 1 text already instructs "export the existing parser from `http.ts` if not already", but the Phase 1 `Targets:` list omits `src/http.ts`; the executor must add the additive export-only edits there and record them (no behavior change to the WI8 wire surface, which stays frozen). Fix the Targets line at execution time; not activation-blocking since the intent and the "if not already" instruction are unambiguous.

## Verification

- payload 5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd base=3e75b650c2f49ea1dea5aabc8485e9fa47508c82 paths=["docs/architecture/knowledge-query.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi12-mcp-traceability-tools-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/tests/mcp.test.ts"]
- pass test 2026-12-18-wi12-lead-test exit=0 payload=5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd
- pass typecheck 2026-12-18-wi12-lead-tc exit=0 payload=5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd
- pass doc-refs 2026-12-18-wi12-lead-docrefs exit=0 payload=5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd
- pass doc-timeliness 2026-12-18-wi12-lead-doctime exit=0 payload=5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd
## Closure

- dispatch audit #audit-closure-2026-12-18-wi12-mcp-traceability-tools-plan-1-e95d9092 to audit-wi12
- accepted #audit-closure-2026-12-18-wi12-mcp-traceability-tools-plan-1-e95d9092: independent closure audit PASS — payload=5dea37dfdcc89a96ee314c1102fb852efb6a0993cfe092cb45159422542bf7dd base=3e75b650c2f49ea1dea5aabc8485e9fa47508c82 ownership=whole-files; worktree = exactly the 7 declared delivery paths + 2 untracked WI9/WI10 pending drafts (other plans), test-results/scenarios-latest.json restored after the auditor's test re-run; design §5 behavior confirmed: three MCP tools appended after wiki_status (traceability_requirement/traceability_gaps/symbol_trace), schemas derived via traceabilityToolSchemas() from buildOpenApiDocument() (outputSchema IS the component schema, asserted in test), tool bodies forward to the WI8 shared helpers with zero re-implemented logic, http.ts diff is export-only (RpcError/parseSelection/applySelection/TraceabilityRequirementNotFound/3 data helpers) with no /v1 or /r/ wire change, @selection via the same parser with unknown-field hard-fail -32602 naming the field, kind bound to the frozen WI7 union unimplemented|untested|unresolved-link|degraded-anchor (stale-anchor rejected -32602 in test), no token/scope gate on stdio as recorded Decision with network-transport reopening trigger, mirror-parity tests deep-equal MCP output to the canonical data envelope, absent-store honest-empty tested, roadmap WI12 ticked and knowledge-query.md MCP section matches shipped behavior; inherited-diff sanity: two-interrupted-session diffs are coherent wholes, no duplicates/dead code/half-edits; auditor independently re-ran: snapshot fixed point reproduced, typecheck exit=0, doc-refs exit=0, doc-timeliness exit=0, knowledge-query suite exit=0 (636 pass/0 fail/10 skipped), plan-status --check receipt integrity PASS (delivery gate note: two recorded executors are explained by the coordinator dispatch record), check-docs-garbled 3 pre-existing findings all in unrelated untouched docs; ## Execution records both actual sessions (executor-wi12, executor-wi12b); auditor audit-wi12 is distinct from drafter draft-wi12, draft reviewer review-wi9-10-12, and both executors.

## Deferred But Adjudicated
