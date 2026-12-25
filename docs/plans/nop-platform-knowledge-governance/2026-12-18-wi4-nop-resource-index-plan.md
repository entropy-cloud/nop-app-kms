---
status: active
mission: nop-platform-knowledge-governance
work-item: M2-WI4
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi4-nop-resource-index-plan nop Resource-Aware Index (M2-WI4)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M2-WI4; design `docs/design/nop-platform-knowledge-governance-design.md` §2.5
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi1-knowledge-object-model-plan.md` (schema coexistence prerequisite)

## Current Baseline

- `tools/knowledge-query/src/graph.ts` builds an in-memory `LoadedGraph` (`GraphNode`/`GraphEdge`, free-form `kind` strings) from glossary/published config; `EDGE_KINDS` is a fixed const list (`co-occurs`, `field-of`, `enumerates`, `relates-to`, `uses-message`, `parent-of`, `key-field-of`); navigation (`graphNeighbors`, `graphPath`, `resolveNodeId`) filters edges by kind sets.
- WI1 (executed, delivery pending) added knowledge-object persistence to `src/tables.ts` (`KNOWLEDGE_OBJECT_SCHEMA`: `knowledge_objects`, `knowledge_object_links`, `knowledge_object_anchors`, `knowledge_object_meta`) and `src/knowledge-objects.ts`, `src/blobs.ts`; the anchors table already carries `vfs:<path>` as a legal anchor ref, but no KMS-owned navigable resource nodes exist.
- No nop-entropy VFS data is indexed anywhere in KMS today; the nop-code side resource-dependency export (nop-entropy roadmap WI1/WI3) is not yet available, so §2.5's degraded `granularity=path-list` mode is the only feasible source at execution time.
- Store conventions (`src/store.ts`, `src/tables.ts`): meta table + `CREATE TABLE IF NOT EXISTS`, disposable index rebuild via `rebuildAtomically`/`rebuildFts`; knowledge objects survive corpus rebuilds.

## Goals

- nop-entropy VFS resource paths (key DSL kinds view/xbiz/xmeta/orm/flux) are indexed as KMS-owned `nop-resource` graph nodes carrying `dslKind`, `moduleId`, `deltaLayer`, and `granularity=path-list` attribution.
- Module structure is navigable: one module node per module, `nop-module-dep` edges from `app.module.yaml` dependsOn, `nop-delta-override` edges from delta-layer resources to their base resources — both new kinds registered in `EDGE_KINDS`.
- KMS never parses XDSL content: all resource metadata comes from paths (and plain YAML `app.module.yaml` manifests) only.
- The nop-code export integration point exists as a named seam but is external; WI4 ships the path-list collector only.

## Non-Goals

- No nop-code export ingestion, GraphQL calls, or fingerprint sync — the nop-code collector integration is external work on the nop-entropy roadmap; WI4 only leaves a documented seam for it.
- No XDSL/DSL content parsing of any kind (no view.xml tree reads, no xbiz method extraction, no orm entity extraction) — content-level facts stay with nop-code.
- No traceability anchors, coverage queries, or deepsearch wiring (WI6/WI7/WI8).
- No terminology pack (WI5) and no new REST/MCP/API endpoints; the result surface is the graph data model + collector, queryable via existing graph navigation only.
- No migration or upgrade of WI1's knowledge-object tables.

## Task Route

- Type: `implementation-only change` (graph data model + collector; no public API surface change)
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` §2.5; `docs/design/library-registry-and-access-design.md` (storage context); `docs/architecture/knowledge-query.md` (graph/index architecture, update at closure)
- Skill Selection Basis: no specialized skill applies; standard plan → independent execution → independent audit flow per `docs/age-guides/plan-authoring-and-execution.md`.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node ESM + pnpm + SQLite via `node:sqlite`; no external services).
- Prerequisite (sequencing, not code): the WI1 delivery commit merges before WI4 Phase 1 executes, so `tables.ts` carries the `KNOWLEDGE_OBJECT_SCHEMA` block WI4 must stay disjoint from. If it has not merged when WI4 starts, hold before Phase 1 rather than editing `tables.ts` speculatively.
- Verification-key bindings (commands from `docs/context/project-context.md`):

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — Schema and domain model for nop resources

Targets: `tools/knowledge-query/src/nop-resources.ts`, `tools/knowledge-query/src/tables.ts`, `tools/knowledge-query/tests/nop-resources.test.ts`
Skill: none

- [x] (Decision) Storage shape: add a `NOP_RESOURCE_SCHEMA` block to `src/tables.ts` with `nop_resources` (id, vfs_path UNIQUE, dsl_kind, module_id, delta_layer, granularity TEXT NOT NULL DEFAULT 'path-list') and `nop_resource_edges` (from_id, to_id, edge_kind, granularity) — separate physical tables from WI1's `knowledge_object_*` tables (disjoint in style: same meta-table + `CREATE TABLE IF NOT EXISTS` conventions, no cross-table foreign keys into `knowledge_objects`). Rationale: WI4 resources are corpus-derived graph data (rebuildable, path-keyed), not lifecycle-managed knowledge objects; coexistence without coupling keeps WI1's delivery independent. Residual risk: two schema blocks in one file — mitigated by section comments naming each owner work item.
- [x] (Add) `src/nop-resources.ts`: types `NopResource`, `NopResourceEdge`, `DSL_KINDS = ['view','xbiz','xmeta','orm','flux']`; pure path-classification function `classifyVfsPath(path)` → `{ dslKind, moduleId, deltaLayer } | null`, inferred from file/directory naming conventions only (extension/filename pattern → dslKind; module directory → moduleId; `_delta` path segment → deltaLayer + base path for override pairing); a resource whose kind cannot be inferred is recorded with `dslKind='other'`, never dropped silently.
- [x] (Add) Unit tests covering: kind inference per DSL kind, delta-layer path conventions (`_delta` prefix/suffix forms), non-DSL paths, and schema round-trip (insert + query through the store seam).
- [x] (Proof) Run `pnpm -C tools/knowledge-query test` (scoped: nop-resources + tables tests) and `pnpm -C tools/knowledge-query run typecheck`; record exit codes.

Exit Criteria:

- [x] `classifyVfsPath` maps representative view.xml/xbiz/xmeta/orm.xml/flux.json paths to the correct dslKind/moduleId/deltaLayer, and unknown paths survive as `dslKind='other'` rows (failure mode: malformed paths return null classification but the collector keeps them queryable — verified by test).
- [x] `NOP_RESOURCE_SCHEMA` coexists with `KNOWLEDGE_OBJECT_SCHEMA` in `tables.ts` with no identifier or table-name collision.
- [x] No owner-doc update required at this phase (Phase 4 owns the architecture-doc update).
- [x] No log entry required (decision recorded in plan body; no user ruling or oscillation).

## Phase 2 — Path-list collector (nop-code-export seam, no XDSL parsing)

Targets: `tools/knowledge-query/src/nop-resources.ts`, `tools/knowledge-query/src/store.ts`, `tools/knowledge-query/tests/nop-resources.test.ts`
Skill: none

- [x] (Add) Path-list collector in `src/nop-resources.ts`: walks a given nop-entropy VFS root using directory listing only (`readdirSync` recursion); emits `nop_resources` rows with `granularity='path-list'`; reads plain YAML `app.module.yaml` manifests solely for the `dependsOn` list to emit module nodes + `nop-module-dep` edges; pairs each delta resource to its inferred base path with a `nop-delta-override` edge. No file content of DSL resources (.view.xml/.xbiz/.xmeta/.orm.xml/.flux.json) is ever read or parsed.
- [x] (Decision) Module nodes: one `nop-module` node per module directory; `nop-module-dep` edges come from `app.module.yaml` dependsOn (YAML manifest — not XDSL, and §2.5 explicitly names dependsOn as the module-structure source); modules without a manifest still get a node (dep-less). Residual risk: dependsOn drift if manifests change without re-collection — accepted because the index is disposable and rebuildable, matching store conventions.
- [x] (Add) `nop-code` export seam: a single exported collector entry (e.g. `ingestNopResources({ source: 'path-list' | 'nop-code-export' })`) that accepts a future export payload but implements only the `path-list` branch; the export branch throws a documented not-implemented error so the seam cannot be silently half-used. Follow-up promotion trigger: nop-entropy roadmap WI1/WI3 delivers the resource-dependency export.
- [x] (Fix) Wire collection into the store rebuild path (`store.ts`) so a corpus rebuild rebuilds the nop-resource tables atomically in the same style as `rebuildAtomically` (resources are derived index data, safe to drop and re-collect).
- [x] (Add) Tests: fixture VFS tree (small synthetic module set with one delta override) → assert nodes/edges/delta-layer attribution; assert no DSL file content is read (fixture DSL files contain sentinel content that must not leak into any stored row); assert export branch throws.
- [x] (Proof) Run `pnpm -C tools/knowledge-query test` (scoped) and `pnpm -C tools/knowledge-query run typecheck`; record exit codes.

Exit Criteria:

- [x] Running the collector over a fixture VFS root produces module nodes, `nop-module-dep` edges, `nop-resource` nodes with `dslKind`/`moduleId`/`deltaLayer`/`granularity='path-list'`, and `nop-delta-override` edges — verified by test, including the no-XDSL-parse sentinel assertion.
- [x] Collector is idempotent: re-running over the same root yields the same table contents (no duplicate rows).
- [x] No owner-doc update required at this phase (Phase 4 owns it).
- [x] No log entry required.

## Phase 3 — Graph integration: node kinds and edge kinds

Targets: `tools/knowledge-query/src/graph.ts`, `tools/knowledge-query/tests/graph.test.ts`, `tools/knowledge-query/tests/walk.test.ts`
Skill: none

- [x] (Add) Extend `EDGE_KINDS` in `graph.ts` with `nop-module-dep` and `nop-delta-override` (const-list addition only; existing kinds and their consumers unchanged).
- [x] (Add) Loader: build `nop-module` and `nop-resource` `GraphNode`s from the `nop_resources`/`nop_resource_edges` tables (id convention: `nop-module:<moduleId>`, `nop-resource:<vfsPath>`; labels human-readable; node `kind` values `nop-module` / `nop-resource`) and merge them into the served graph via the existing `mergeGraphs` path so `graphNeighbors`/`graphPath`/`resolveNodeId` navigate them without special-casing.
- [x] (Add) Tests in `graph.test.ts`/`walk.test.ts`: navigation reaches `nop-resource` nodes from a module node across `nop-module-dep`, and from a delta resource to its base across `nop-delta-override`; `filterEdgesForLibrary` behavior for the new kinds is explicitly decided and tested (nop graph is corpus-level, not per-library — either excluded from library filtering with a recorded reason, or tagged to the collecting library; pick one and encode it in the test).
- [x] (Proof) Run `pnpm -C tools/knowledge-query test` and `pnpm -C tools/knowledge-query run typecheck`; record exit codes.

Exit Criteria:

- [x] A cold graph query (existing endpoints/CLI paths, no new API) can start at a module node and traverse to a delta resource and its base across the two new edge kinds — verified by graph tests against the Phase 2 fixture data.
- [x] Pre-existing graph behavior is unchanged: all current `graph.test.ts`/`walk.test.ts` cases pass without modification to their assertions.
- [x] No owner-doc update required at this phase (Phase 4 owns it).
- [x] No log entry required.

## Phase 4 — Docs, full verification, closure readiness

Targets: `docs/architecture/knowledge-query.md`, `docs/design/nop-platform-knowledge-governance-design.md` is read-only reference (no edit needed — §2.5 already specifies this behavior)
Skill: none

- [x] (Add) Update `docs/architecture/knowledge-query.md`: document the nop-resource node kinds, the two new edge kinds, the path-list collector and its `granularity=path-list` labeling, the no-XDSL-parsing rule, and the nop-code-export seam (not-implemented branch) — current-tense, no history narration.
- [x] (Proof) Run all four bound verification keys in full and record pass lines in `## Verification`: `test`, `typecheck`, `doc-refs`, `doc-timeliness` (exact commands in the binding table above).
- [x] (Follow-up) Record the external dependency for the record: nop-code resource-export integration reopens the collector's export branch. Promotion trigger: nop-entropy roadmap WI1/WI3 delivers the export (referenced again in `## Deferred But Adjudicated`).
- [x] (Proof) Confirm roadmap M2-WI4 checkbox remains untouched by this plan (only closure ticks it) and `docs/logs/` receives one aggregate closure entry when phases land (decision-bearing content only).

Exit Criteria:

- [x] All four verification keys pass for real (exit=0 pass lines in `## Verification`); any scoped pass is labeled scoped with residual risk noted — no unrun command is reported green.
- [x] `docs/architecture/knowledge-query.md` matches the shipped behavior (a reader can tell from the doc alone which granularity mode is live and that KMS never parses XDSL).
- [x] `docs/logs/` updated — one aggregate closure entry; no filler per-phase entries.

## Execution

- Executor: executor-wi4

Coordinator dispatch note: executor-wi4 was dispatched by coordinator lead.


## Draft Review Record

- dispatch review #review-20261218-wi4-nop-resource-index-1-b7e4c2a9 to review-wi4
- 2026-12-18：iteration 1，共识 accepted #review-20261218-wi4-nop-resource-index-1-b7e4c2a9

- Cold-start check (reviewer commentary): the plan is self-contained — owner-doc paths, per-phase Targets, exact verification commands bound to `docs/context/project-context.md`, and an accurate live baseline (EDGE_KINDS const list, mergeGraphs/filterEdgesForLibrary, store rebuildAtomically/rebuildFts, WI1 knowledge_object_* tables in tables.ts all verified against source). A fresh session can execute with chat closed.
- Scope check: matches design §2.5 exactly — nop-resource nodes with dslKind/moduleId/deltaLayer, module structure from app.module.yaml dependsOn, the two edge kinds, granularity=path-list degraded mode, and the no-XDSL-parsing contract are all carried as Goals/Non-Goals with the nop-code export left as a typed not-implemented seam. Deferred items name promotion triggers; no fuzzy in-scope wording found.

## Verification
- payload 1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368 base=7bc7713fa21fd39a2f0e36683103d777c5ee7949 paths=["docs/plans/nop-platform-knowledge-governance/2026-12-18-wi4-nop-resource-index-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","docs/logs/2026/12-18.md","docs/architecture/knowledge-query.md","tools/knowledge-query/index.ts","tools/knowledge-query/src/nop-resources.ts","tools/knowledge-query/src/graph.ts","tools/knowledge-query/src/store.ts","tools/knowledge-query/src/tables.ts","tools/knowledge-query/tests/nop-resources.test.ts","tools/knowledge-query/tests/graph.test.ts","tools/knowledge-query/tests/walk.test.ts","tools/knowledge-query/tests/fixtures/golden-legacy.json"]
- pass test 2026-12-18-wi4-lead-test exit=0 payload=1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368
- pass typecheck 2026-12-18-wi4-lead-tc exit=0 payload=1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368
- pass doc-refs 2026-12-18-wi4-lead-docrefs exit=0 payload=1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368
- pass doc-timeliness 2026-12-18-wi4-lead-doctime exit=0 payload=1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368


## Closure

- dispatch audit #audit-r1-2026-12-18-wi4-nop-resource-index-plan-1-3f9a1c47 to audit-wi4
- rejected #audit-r1-2026-12-18-wi4-nop-resource-index-plan-1-3f9a1c47: one blocking finding — `## Execution` with the exact line `- Executor: <sessionId>` from the coordinator's dispatch is missing from the plan (same gap rejected in WI1 audit round 1); `node tools/plan-status.mjs --check` reports "executor identity missing or ambiguous" and the delivery is not delivery-ready until it lands. Fix is coordinator-owned and mechanical: add the `## Execution` section with `- Executor: <sessionId>` (coordinator note on a separate ordinary line, no trailing parenthetical on the Executor line), then re-snapshot — adding the section shifts the plan digest, so the payload line must be regenerated to the new fixed point and the four pass lines re-keyed before re-audit. All implementation evidence otherwise verified clean by audit-wi4: worktree contains exactly the 13 declared payload paths plus the untracked WI2/WI3 plan drafts owned by other pending plans; snapshot re-run reproduces payload 79dd2e62bde62f7163766f3fd40c82fd411d31b38a2b10f9124c29ff803d39f4 (base=7bc7713) as the current fixed point matching the payload line and all four pass lines; auditor gate re-runs green: typecheck exit 0, knowledge-query test exit 0 (555 tests: 545 pass / 0 fail / 10 skipped, matching the coordinator run), doc-refs exit 0, doc-timeliness exit 0; behavior matches design §2.5 (nop-resource nodes with dslKind/moduleId/deltaLayer and granularity='path-list' on every row/edge; module nodes + nop-module-dep from app.module.yaml dependsOn only; nop-delta-override delta→base pairing; no-XDSL-parse sentinel test proves DSL fixture content cannot leak into any collected or stored row; nop-code-export seam throws documented not-implemented); executor-added third edge kind nop-resource-of (module containment) is a justified deviation recorded with alternatives in src/nop-resources.ts header, graph.ts, docs/architecture/knowledge-query.md, and the log — required for the plan's cold module→delta→base traversal exit criterion; library-filter decision (corpus-level, visible under every filter) tested in graph.test.ts; golden-legacy.json change is exactly the one index_bytes line (61440→98304, tables legitimately shift db size) and the golden test passes at HEAD; index.ts wiring (absent from Phase 2 Targets) stays within the Phase 2 Fix item's rebuild-wiring intent and is declared in the payload; docs aligned (roadmap M2-WI4 ticked, knowledge-query.md "Nop Resource Index (WI4)" current-tense, aggregate log entry in docs/logs/2026/12-18.md).
- dispatch audit #audit-r2-2026-12-18-wi4-nop-resource-index-plan-1-9c41de02 to audit-wi4
- rejected #audit-r2-2026-12-18-wi4-nop-resource-index-plan-1-9c41de02: one finding — whole-file ownership: `test-results/scenarios-latest.json` is modified in the worktree (new generated_at 2026-12-18T10:24:14Z, new live-server base 127.0.0.1:64146, ms deltas, unchanged stale pass:false rows) but is not in the payload paths and is not plan scope — it is a runtime scenario-run artifact regenerated by a knowledge-query test run (identical finding rejected in WI1 audit round 1); revert it (`git checkout -- test-results/scenarios-latest.json`) so the worktree contains only the 13 declared delivery paths plus the untracked WI2/WI3 plan drafts. The revert has no digest impact (the file is not among the 13 snapshot paths), so payload 1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368 base=7bc7713 stays the fixed point and no re-snapshot or gate re-run is needed after the revert. Round-1 fix verified: `## Execution` is exactly `- Executor: executor-wi4` with the coordinator note on a separate ordinary line; payload proof line and all four pass lines re-keyed to 1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368; auditor re-ran snapshot over the same 13 paths and reproduced that digest, and re-ran all four gates green (typecheck exit 0; knowledge-query test exit 0, 555 tests: 545 pass / 0 fail / 10 skipped; doc-refs exit 0; doc-timeliness exit 0). All round-1 behavioral evidence (§2.5 contract, nop-resource-of decision, sentinel proof, golden one-line change, docs alignment) stands unchanged — source files untouched since round 1.
- dispatch audit #audit-r3-2026-12-18-wi4-nop-resource-index-plan-1-5d27b8f4 to audit-wi4
- accepted #audit-r3-2026-12-18-wi4-nop-resource-index-plan-1-5d27b8f4: closure audit round 3 pass; WI4 delivered per design §2.5 and plan scope payload=1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368 ownership=whole-files evidence=worktree contains exactly the 13 declared delivery paths plus the untracked WI2/WI3 plan drafts owned by other pending plans (scenarios-latest.json reverted per round-2 finding); auditor re-ran snapshot and confirmed 1863f4eab86d83b58537c620209b559a83a6abe8bea42b0fc6197b808aa10368 base=7bc7713 is the fixed point recorded on the payload line and all four pass lines; round-1/2 fixes verified (Execution exactly "- Executor: executor-wi4" with note on separate line; stale artifact reverted); auditor gate re-runs green: typecheck exit 0, knowledge-query test exit 0 (555 tests: 545 pass/0 fail/10 skipped), doc-refs exit 0, doc-timeliness exit 0; behavior per §2.5 — nop-resource nodes with dslKind/moduleId/deltaLayer and granularity='path-list' on every row and edge, module nodes + nop-module-dep from app.module.yaml dependsOn only (plain YAML manifest, not XDSL), nop-delta-override delta→base pairing, no-XDSL-parse sentinel test proves fixture DSL content cannot leak into any collected or stored row, nop-code-export seam throws documented not-implemented (promotion trigger nop-entropy WI1/WI3); executor-added third edge kind nop-resource-of (module containment) is a justified deviation recorded with rejected alternatives in src/nop-resources.ts header, graph.ts, docs/architecture/knowledge-query.md, and docs/logs/2026/12-18.md, required for the plan's cold module→delta→base traversal exit criterion; library-filter decision (corpus-level, visible under every filter) tested in graph.test.ts; golden-legacy.json is exactly the one index_bytes line (61440→98304) and the golden test passes at HEAD; index.ts wiring stays within the Phase 2 Fix rebuild-wiring intent and is declared in the payload; docs aligned (roadmap M2-WI4 ticked, knowledge-query.md "Nop Resource Index (WI4)" current-tense, aggregate log entry present); independence review-wi4/executor-wi4/audit-wi4 distinct per receipts.

## Deferred But Adjudicated

### nop-code resource-export ingestion (export branch of the collector seam)

- Classification: `out-of-scope improvement` (external dependency, owned by the nop-entropy side roadmap WI1/WI3)
- Why Not Blocking Closure: design §2.5 scopes WI4 to the degraded `granularity=path-list` mode until the nop-code export exists; the seam (typed entry, explicit not-implemented branch) is delivered in Phase 2 so the later integration is additive.
- Successor Required: `no` (absorbed by the nop-entropy roadmap's export work item, not a KMS plan)

### DSL-kind content facts (methods, entities, view structure)

- Classification: `watch-only residual`
- Why Not Blocking Closure: KMS is contractually barred from parsing XDSL; content-level resource facts arrive only via the nop-code export. Watch for consumers asking KMS content questions before that export lands — if that recurs, raise a roadmap-level dependency instead of widening WI4.
- Successor Required: `no`
