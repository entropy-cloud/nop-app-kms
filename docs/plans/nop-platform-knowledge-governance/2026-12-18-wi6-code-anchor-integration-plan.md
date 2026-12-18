---
status: active
mission: nop-platform-knowledge-governance
work-item: M2-WI6
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi6-code-anchor-integration-plan Deepsearch × Code-Graph Anchor Integration (M2-WI6)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M2-WI6; design `docs/design/nop-platform-knowledge-governance-design.md` §2.3 + §3
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi1-knowledge-object-model-plan.md` (object/anchor storage, delivered), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi4-nop-resource-index-plan.md` (nop-resource nodes, delivered); WI7 (traceability anchors) builds on this plan's scheme.

## Current Baseline

- `tools/knowledge-query/src/evidence.ts` implements a single evidence URI scheme `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` via `parseEvidenceUri`/`resolveEvidenceUri`; failures flow through the existing `UnresolvedEvidence { status: 'unresolved', reason }` channel. No `nop-code:` scheme exists.
- WI1 added knowledge-object persistence (`src/tables.ts` `KNOWLEDGE_OBJECT_SCHEMA`, `src/knowledge-objects.ts`, `src/blobs.ts`); the anchors table already admits `vfs:<path>` refs but there is no anchor resolution module and no `nop-code:` ref handling.
- WI4 added KMS-owned `nop-resource` graph nodes (`nop-resources.ts`, `graph.ts` new edge kinds) — navigable KMS-side nodes, deliberately distinct from weak-reference Anchors.
- deepsearch (`tools/knowledge-query/src/deepsearch/`) is a budget-driven round engine with two engine implementations: langgraph (`graph.ts` node graph: understand → plan → retrieve → assess → … → verify → finalize) and sequential fallback (`sequential.ts`), both delegating node logic to the shared kernel (`nodes.ts`, `kernel.ts`, `NodeName`). No code-graph traversal node exists.
- nop-code GraphQL (`getGraphFingerprint`, symbol lookup, `deep-analysis` roadmap WI8/WI10) is EXTERNAL and absent in this checkout. Anchor resolution therefore cannot be implemented live; the design's three-state fingerprint model (§2.3) mandates launching in degraded `absent` mode.

## Goals

- A new `nop-code:` EvidenceUri scheme in `evidence.ts`: `parseEvidenceUri` accepts `nop-code:<symbolId>` refs; `resolveEvidenceUri` returns `UnresolvedEvidence` (reason naming the absent external resolver) — honest envelope, never a fabricated resolution.
- A new `codeAnchor.ts` module (design §3): input `ko_id` → the object's stored anchor refs; resolution runs in degraded fingerprint mode `absent` (`confidence=heuristic`), with the `matched`/`stale` states defined in the type surface so nop-entropy WI10 delivery upgrades behavior without re-shaping the module. It calls nop-code GraphQL through a named seam only; no fake resolver, no stubbed success.
- Objects whose stored anchors use `nop-code:` refs resolve through `codeAnchor.ts`; unresolved anchors surface through the existing unresolved-evidence channel.
- A `cross-code-graph` deepsearch node (design §3: after `retrieve`, before `verify`), budget-constrained (`max-llm-calls`/`wall-clock-ms`), wired in BOTH the langgraph graph and the sequential engine. Code-graph gaps returned by the cross-graph step are passed through to results untouched (no swallowing).
- File-set overlap declared explicitly: this plan's targets are `evidence.ts` + `deepsearch/*` + new `codeAnchor.ts`; it does not edit `plan-status.mjs` (that is WI11's surface; see ordering note below).

## Non-Goals

- No nop-code GraphQL client implementation against a live server — the external deep-analysis service is absent; WI6 ships the seam + absent-mode degradation only (owner: nop-entropy deep-analysis roadmap WI8/WI10).
- No fingerprint fetching/comparison logic beyond the three-state type surface (`getGraphFingerprint` is external).
- No `matched`/`stale` runtime validation, no stale-anchor reporting API (WI7/WI8 surfaces).
- No traceability link types (`implements`/`verifies` TypedLinks) — that is WI7; this plan only lands anchors + traversal.
- No web console or MCP changes (WI10/WI12).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.3, §3), `docs/architecture/knowledge-query.md`, `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none` — no existing skill covers evidence/deepsearch extension; conventions come from coding-conventions + this plan.

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline (no new ports, env, secrets; nop-code endpoint config, when it eventually exists, is read through the existing `config.*.yaml` loader pattern and is optional-then-degraded, never required).

## Phase 1 — `nop-code:` EvidenceUri scheme

Targets: `tools/knowledge-query/src/evidence.ts`, `tools/knowledge-query/tests/evidence.test.ts`
Skill: none

- [x] Add (Add): extend `parseEvidenceUri` to accept `nop-code:<symbolId>` — parse only (symbolId extraction + basic safety: non-empty, no traversal/whitespace); the scheme carries no page/char-range fields, so the `EvidenceUri` shape gains a discriminated form or the existing fields stay unset for this scheme (Decision recorded with rationale).
- [x] Add (Add): extend `resolveEvidenceUri` so `nop-code:` URIs resolve through the anchor seam (Phase 2's `codeAnchor.ts`) and, with the external resolver absent, return `UnresolvedEvidence { status: 'unresolved', reason: <explicitly naming the absent nop-code resolver> }` — reusing the existing unresolved channel, never fabricating a `ResolvedEvidence`.
- [x] Add (Proof): unit tests in `tests/evidence.test.ts` covering: valid `nop-code:` parse; malformed refs rejected; resolution returns unresolved with the honest reason while the external service is absent; existing `analyzed://` behavior unchanged (no regression).
- [x] Proof: `pnpm -C tools/knowledge-query test` and `pnpm -C tools/knowledge-query run typecheck` pass (scope: evidence suite; full run recorded in Verification).

Exit Criteria:

- [x] `nop-code:` URIs parse and resolve honestly: unresolved with a truthful reason when the external graph is absent; no silent success path exists.
- [x] `docs/architecture/knowledge-query.md` updated in the same change (new evidence scheme documented, current-tense).
- [x] `docs/logs/` updated — satisfied by the scheme-availability decision entry; if nothing beyond the doc update needs the log, state "No log entry required".

## Phase 2 — `codeAnchor.ts` module (absent fingerprint mode)

Targets: `tools/knowledge-query/src/codeAnchor.ts` (new), `tools/knowledge-query/src/knowledge-objects.ts`, `tools/knowledge-query/tests/` (new anchor tests)
Skill: none

- [x] Add (Decision): define the `Anchor` type surface per design §2.3 — `{ kind: code-symbol | resource-path | biz-method | orm-field, ref: "nop-code:<symbolId>" | "vfs:<path>", graphFingerprint?, confidence: exact | heuristic }` — and the fingerprint three-state enum `absent | matched | stale` in code, with `absent` as the only reachable state in this plan (constrained by the external dependency; choice recorded with alternatives + residual risk).
- [x] Add (Add): implement `codeAnchor.ts` with the contract "input ko_id → anchor refs → resolution result": reads the object's stored anchors, classifies refs, and resolves through a named nop-code GraphQL seam (injected dependency). Absent seam ⇒ degraded `absent` mode: `confidence=heuristic`, result marked `fingerprintState: 'absent'`. No stub resolver returning fake symbols.
- [x] Add (Add): wire stored-object anchor resolution so objects carrying `nop-code:` anchors resolve via `codeAnchor.ts`; unresolved outcomes enter the existing `UnresolvedEvidence` channel (unresolved-anchors path).
- [x] Add (Proof): unit tests: ko with `nop-code:` anchor resolves to absent-mode heuristic result; ko with unresolved anchor surfaces via the unresolved channel; ko with `vfs:` anchor behavior unchanged.
- [x] Proof: `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` pass.

Exit Criteria:

- [x] `codeAnchor.ts` exists with the design §3 contract; anchor resolution degrades honestly to `absent` mode and never claims `matched`.
- [x] `docs/architecture/knowledge-query.md` updated (anchor resolution module + absent-mode semantics) or explicitly folded into Phase 4's doc pass with the intermediate state noted.
- [x] `docs/logs/` updated — satisfied by the absent-mode degradation decision entry.

## Phase 3 — deepsearch `cross-code-graph` node (both engines)

Targets: `tools/knowledge-query/src/deepsearch/{nodes.ts,kernel.ts,graph.ts,sequential.ts,contracts.ts,state.ts}`, `tools/knowledge-query/tests/` (deepsearch node tests)
Skill: none

- [x] Add (Add): implement the `cross-code-graph` node in the shared kernel: after retrieve results exist, call `codeAnchor.ts` resolution for candidate ko_ids; budget-constrained by the existing `max-llm-calls`/`wall-clock-ms` budget accounting (node checks budget before and after its work and yields cleanly when exhausted).
- [x] Add (Add): register the node in `NodeName`/state/contracts and wire routing in BOTH engines: langgraph `graph.ts` (retrieve → cross-code-graph → assess/…, before verify) and `sequential.ts` (same position in its round order). Position: after retrieve, before verify, per design §3.
- [x] Add (Decision): define passthrough semantics for code-graph gaps — gaps returned by the cross-graph step are attached to the result envelope verbatim (never swallowed, never summarized away); recorded with rationale.
- [x] Add (Proof): tests covering: node runs in both engines (or is skipped deterministically when no anchors exist — degraded behavior asserted); budget exhaustion skips the node without failing the chain; gaps pass through untouched.
- [x] Proof: `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` pass; both engines' wiring exercised by test.

Exit Criteria:

- [x] deepsearch chains traverse document → anchor → (absent-mode) code-graph in both langgraph and sequential engines, budget-bounded, with code-graph gaps surfacing in results.
- [x] No owner-doc update required in this phase alone — covered by Phase 4's doc pass (deepsearch node documented there).
- [x] `docs/logs/` updated — satisfied by the two-engine wiring decision entry.

## Phase 4 — Documentation pass and full verification

Targets: `docs/architecture/knowledge-query.md`, plan receipts
Skill: none

- [x] Fix (Add): complete `docs/architecture/knowledge-query.md`: `nop-code:` scheme, `codeAnchor.ts` contract, fingerprint three-state semantics (absent live; matched/stale pending external WI10), `cross-code-graph` node position/budget/gap-passthrough. Ordering note: if WI11's governance feed plan touches this file first, rebase this phase's edit on its version (declared overlap; WI6 lands after WI11's doc edit, or vice versa — one writer at a time).
- [x] Proof (Proof): `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` clean; full `pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck` green.
- [x] Proof (Proof): `node tools/plan-status.mjs --check docs/plans/nop-platform-knowledge-governance/2026-12-18-wi6-code-anchor-integration-plan.md` clean before hand-off.

Exit Criteria:

- [x] Docs current-tense and reference-clean; verification commands from `docs/context/project-context.md` all run and recorded in `## Verification`.
- [x] `docs/logs/` updated — one closure entry for the WI6 feature if phases spanned sessions; otherwise "No log entry required".

## Execution

- Executor: executor-wi6

Coordinator dispatch note: executor-wi6 was dispatched by coordinator lead.

## Draft Review Record

- dispatch review #review-rev1-2026-12-18-wi6-code-anchor-integration-plan-1-463103cb to review-wi5-6-11
- 2026-12-18：iteration 1，共识 pass #review-rev1-2026-12-18-wi6-code-anchor-integration-plan-1-463103cb
  Reviewer: review-wi5-6-11 (independent, not the drafter). Verdict detail: scope correct — `nop-code:` EvidenceUri scheme + absent-mode `codeAnchor.ts` + `cross-code-graph` node wired in BOTH engines (langgraph graph.ts and sequential.ts confirmed to exist with the stated retrieve→…→verify flow and shared NodeName kernel), gaps passed through verbatim, and the plan explicitly forbids a fake resolver/stubbed success against the absent external nop-code GraphQL — matches design §2.3 three-state semantics and the roadmap Cross-Cutting absent-mode dependency. Baseline claims verified against real code: evidence.ts single `analyzed://` scheme + `UnresolvedEvidence` channel, knowledge-objects.ts anchor refs already admitting `nop-code:`/`vfs:`, budget keys `max-llm-calls`/`wall-clock-ms` present in config.default.yaml — all accurate. Honest-envelope exit criteria are behavioral (unresolved with truthful reason; no silent success path; budget exhaustion skips without failing the chain). Verify keys bind to real project-context commands; plan-status --check gate included in Phase 4. Non-blocking findings: (1) the declared file-set overlap for `docs/architecture/knowledge-query.md` names only WI11's ordering — WI5's Phase 3 also edits the same file; add WI5 to the one-writer-at-a-time ordering note; (2) Phase 1 exit says doc updated "in the same change" while Phase 2 allows folding into Phase 4's doc pass — executor should pick one and record it; (3) NodeName registration touches the shared deepsearch kernel — keep node logic budget-clean per the 700-line gate noted in kernel.ts. No fake-resolver risk detected; anti-slacking compliant (external matched/stale validation correctly deferred with named reopening event, classification watch-only residual).

## Verification

- payload 80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b base=1920923d9047bc210847211f539451587a7a0fe4 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi6-code-anchor-integration-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/chunk.ts","tools/knowledge-query/src/codeAnchor.ts","tools/knowledge-query/src/deepsearch/graph.ts","tools/knowledge-query/src/deepsearch/kernel.ts","tools/knowledge-query/src/deepsearch/nodes-deterministic.ts","tools/knowledge-query/src/deepsearch/nodes.ts","tools/knowledge-query/src/deepsearch/sequential.ts","tools/knowledge-query/src/deepsearch/state.ts","tools/knowledge-query/src/evidence.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/tests/code-anchor.test.ts","tools/knowledge-query/tests/coverage.test.ts","tools/knowledge-query/tests/deepsearch-cross-code-graph.test.ts","tools/knowledge-query/tests/evidence.test.ts"]
- pass test 2026-12-18-wi6-lead-test exit=0 payload=80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b
- pass typecheck 2026-12-18-wi6-lead-tc exit=0 payload=80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b
- pass doc-refs 2026-12-18-wi6-lead-docrefs exit=0 payload=80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b
- pass doc-timeliness 2026-12-18-wi6-lead-doctime exit=0 payload=80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b
## Closure

- dispatch audit #audit-r1-2026-12-18-wi6-code-anchor-integration-plan-1-d15b5fa6 to audit-wi6
- rejected #audit-r1-2026-12-18-wi6-code-anchor-integration-plan-1-d15b5fa6: unfinished counting domain — Phase 4 Exit Criteria item 1 (`verification commands from docs/context/project-context.md all run and recorded in ## Verification`, plan line 108) is the ONLY unticked checkbox although all four verify keys already have exit=0 pass lines carrying payload 4acf57058777989d91d53f96fd94faa67a91bf2dd0de0d6742d0b66e9d2f03d4 in ## Verification; completion is derived (plan-authoring-and-execution.md rule 11: status active ∧ all counting-domain checkboxes [x] ∧ verify keys passing ∧ Closure accepted) and node tools/plan-status.mjs --check confirms "not delivery-ready / unfinished counting domain"; coordinator must tick that one box, then re-snapshot (plan-body ticks are not digest-exempt, so the current payload cannot survive the tick) and renew the pass evidence before re-audit; all other dimensions PASS and none of this blocks on substance: ownership = worktree contains exactly the 18 declared payload paths (14 modified + 4 untracked), no test-results/scenarios-latest.json change; snapshot re-run by audit-wi6 reproduces payload 4acf57058777989d91d53f96fd94faa67a91bf2dd0de0d6742d0b66e9d2f03d4 base=1920923d9047bc210847211f539451587a7a0fe4 at the same 18 paths (fixed point); behavior vs design §2.3/§3 verified in code: parseEvidenceUri accepts nop-code:<symbolId> with parse-only safety (empty/whitespace/percent/fragment/query/traversal rejected) as a discriminated-union member (AnalyzedEvidenceUri | NopCodeEvidenceUri) leaving the analyzed:// shape byte-unchanged, resolveEvidenceUri routes nop-code through the anchor seam returning the honest UnresolvedEvidence naming the absent external resolver (no fabricated resolution, malformed refs land in the same channel), codeAnchor.ts implements ko_id → anchors with the full three-state fingerprint enum absent|matched|stale where only absent is reachable on the shipped path (shipped default resolver null = degraded absent/heuristic; stub resolvers exist ONLY in tests at the named NopCodeResolver seam — grep confirms no fake resolver on any shipped default; vfs: refs reported truthfully as outside the seam, not silently skipped), deepsearch cross-code-graph node is deterministic zero-LLM, registered in shared NodeName/routeAfter and wired after retrieve before verify in BOTH engines (langgraph graph.ts conditional edges + sequential loop via the same routeAfter, recursionLimit 5→6 justified by the extra node per round), budget checked before (wall-clock + max-llm-calls, clean skip) and after (wall-clock overrun keeps gathered state as soft stop), codeGraphGaps passed through verbatim to stateProjection as code_graph_gaps; deviations legitimate: 2-line chunk.ts narrowing guard is pure type safety for the new union member (behavior unchanged), codeAnchor.ts filename-case lint hit is not a bound verify key and the file is part of the pre-existing lint red baseline domain; coordinator ran the suite green (610 tests, 600 pass / 0 fail / 10 skipped) and audit-wi6 independently re-ran typecheck (exit 0), check-doc-references (exit 0, 79 docs), check-doc-timeliness (exit 0, 67 docs); roadmap WI6 ticked, WI6 log entry present at docs/logs/2026/12-18.md (top entry), doc section "Code Anchors and the Cross-Code-Graph Node (WI6)" added to docs/architecture/knowledge-query.md after the WI11 governance-feed section, ## Execution = executor-wi6, Verification section otherwise untouched
- dispatch audit #audit-r1-2026-12-18-wi6-code-anchor-integration-plan-2-8d9f8dd9 to audit-wi6
- accepted #audit-r1-2026-12-18-wi6-code-anchor-integration-plan-2-8d9f8dd9: WI6 code-anchor integration closure accepted — ownership=whole-files verified (worktree contains exactly the 18 declared payload paths, 14 modified + 4 untracked, test-results/scenarios-latest.json untouched, no commits, no test-suite run by the auditor so no artifacts to restore); payload=80c615c19065ac6df9c977cc3fbf9519a711a10d86225169dfd751c96039620b base=1920923d9047bc210847211f539451587a7a0fe4 reproduced by audit-wi6's own read-only commit-plan.mjs --snapshot re-run over the same 18 paths as a fixed point, matching the ## Verification payload line and all four exit=0 pass lines (test/typecheck/doc-refs/doc-timeliness; suite green per coordinator: 610 tests, 600 pass / 0 fail / 10 skipped); auditor independently re-ran typecheck (exit 0), check-doc-references (exit 0, 79 docs), check-doc-timeliness (exit 0, 67 docs) at the renewed payload; behavior verified against design §2.3/§3: parseEvidenceUri accepts nop-code:<symbolId> with parse-only safety (empty/whitespace/percent/fragment/query/traversal rejected) as a discriminated-union member (AnalyzedEvidenceUri | NopCodeEvidenceUri) with the analyzed:// shape byte-unchanged, resolveEvidenceUri routes nop-code through the anchor seam returning honest UnresolvedEvidence naming the absent external resolver (malformed refs land in the same channel, no fabricated resolution), codeAnchor.ts implements ko_id → anchors with the full three-state fingerprint enum absent|matched|stale where only absent is reachable on the shipped path (default resolver null = degraded absent/heuristic; stub resolvers exist ONLY in tests at the named NopCodeResolver seam, no fake resolver on any shipped default; vfs: refs reported truthfully as outside the seam), deepsearch cross-code-graph node deterministic zero-LLM, registered in NodeName/routeAfter and wired after retrieve before verify in BOTH engines (langgraph graph.ts conditional edges + sequential via shared routeAfter, recursionLimit 5→6 justified), budget checked before (wall-clock + max-llm-calls, clean skip) and after (soft stop keeping gathered state), codeGraphGaps verbatim through stateProjection as code_graph_gaps; deviations legitimate (chunk.ts 2-line type-safety narrowing guard, codeAnchor.ts filename-case lint outside bound keys); round-1 rejection fixed: Phase 4 Exit Criteria item 1 ticked with the renewed payload; roadmap M2-WI6 ticked, WI6 log entry in docs/logs/2026/12-18.md, architecture doc section added after WI11/WI5 sections, ## Execution = executor-wi6, actor independence preserved (executor-wi6 ≠ review-wi5-6-11 ≠ audit-wi6)

## Deferred But Adjudicated

### Live `matched`/`stale` fingerprint validation

- Classification: `watch-only residual`
- Why Not Blocking Closure: the fingerprint source (nop-code `getGraphFingerprint`) belongs to the external nop-entropy deep-analysis roadmap WI10 and does not exist in this checkout; design §2.3 explicitly launches WI6/WI7 in absent mode.
- Successor Required: `yes` — reopening event: nop-code WI10 GraphQL surface delivery (folds into WI7/WI15 scope).
