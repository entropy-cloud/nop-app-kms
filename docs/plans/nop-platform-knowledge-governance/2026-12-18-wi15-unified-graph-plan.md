---
status: active
mission: nop-platform-knowledge-governance
work-item: M5-WI15
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi15-unified-graph-plan WI15 Unified Graph Query Contract (M5-WI15)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M5-WI15 ("KMS concept nodes and nop-code deep-analysis graph join through symbol anchors, one cross-repository query surface", deps WI13 — delivered commit 2995d595) + roadmap Cross-Cutting external-dependency note (nop-entropy deep-analysis WI10 `getGraphFingerprint` + WI8 symbol query surface are EXTERNAL and not delivered; anchors run degraded `absent` until then — this plan must NOT assume they are delivered); design `docs/design/nop-platform-knowledge-governance-design.md` §6 图统一 (unified query surface = nop-code graph (code authority) + KMS object graph (knowledge authority), joined via `Anchor`/`codeAnchor.ts`, **never physically merged into one table**; each graph keeps its own authority and its own fingerprint) + §7 risk 4 (fingerprint provenance: pin the fingerprint value into results so consumers can see the graph's point in time)
> Related: `docs/design/nop-kms-bizmodel-mapping.md` §8 (handoff inputs: Java BizModels consume anchor refs as opaque strings, `degraded-anchor` is a typed gap never an error, no `matched` fingerprint without a live resolver behind the WI10 seam), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi6-code-anchor-integration-plan.md` (delivered — the seam this plan hardens, not rebuilds), `docs/architecture/knowledge-query.md` "Code Anchors and the Cross-Code-Graph Node (WI6)" (the owner-doc section this plan extends), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi13-java-server-migration-plan.md` (delivered — mapping doc §8 names WI15 as successor slice)

## Current Baseline

Inventory-first (read-only, 2026-12-18): WI6 already shipped the join seam; WI15 hardens and pins it rather than rebuilding.

- `tools/knowledge-query/src/codeAnchor.ts` (237 lines): the named `NopCodeResolver` seam (`lookupSymbol(ref) -> NopCodeLookup`), the full three-state fingerprint enum `absent | matched | stale` (only `absent` reachable without a live resolver), `resolveObjectAnchors(koId, deps)` producing `CodeAnchorResult { koId, fingerprintState, resolutions[], unresolved[] }`, `ABSENT_RESOLVER_REASON`, and `unresolvedNopCodeEvidence` for bare `nop-code:` URIs. Shipped default is `resolver: null` = degraded absent mode; no stub resolver exists in any shipped path.
- `tools/knowledge-query/src/graph.ts`: `loadConfigGraph`/`loadFullGraph`/`loadPublishedGraph`/`loadNopResourceGraph`/`mergeGraphs`/`graphNeighbors`/`graphPath`/`graphRelatedForQuery` — the KMS object graph side (including WI4 `nop-resource` nodes). These loaders merge KMS graphs internally; they do NOT join against code-graph results.
- `tools/knowledge-query/src/deepsearch/nodes-deterministic.ts` `crossCodeGraphNode` + `src/deepsearch/nodes.ts` wiring: the WI6 deterministic deepsearch node crossing document → anchor, budget-constrained, marking absent-mode runs `degraded: ['code-graph-absent']`, carrying `codeGraphGaps` verbatim into the envelope.
- `tools/knowledge-query/src/traceability.ts` (WI7) and `src/evidence.ts` (`nop-code:` URI scheme) already route through the same seam; `src/fingerprint.ts` and `src/governance.ts` `checkDrift` treat `absent-fingerprint` as the expected degraded state.
- Tests pinning the seam today: `tools/knowledge-query/tests/code-anchor.test.ts` (resolution states via injected stubs) and `tests/deepsearch-cross-code-graph.test.ts` (node wiring + gap passthrough).
- Gap: there is no **unified cross-repository query surface** as a typed contract — a caller who wants "KMS graph paths for this object AND its anchor side, in one envelope with fingerprint provenance" must compose `graph.ts` + `codeAnchor.ts` by hand. Results carry no per-result fingerprint provenance field (design §7 risk 4), and the design §6 boundary (two authorities, no physical merge, joined via anchors) is stated in design/mapping docs but not pinned in the owner doc as a query contract.

## Goals

- One pinned **unified query contract**: a single typed envelope (`unified-graph` module) that joins the KMS object graph side (graph paths for a query/object, from the existing `graph.ts` loaders) with the anchor side (`codeAnchor.ts` resolutions), and — when an injected `NopCodeResolver` is present — code-graph-side results (`symbolPath`, live fingerprint) composed into the same envelope. Degraded **absent mode stays the shipped default** and is reported truthfully in the envelope.
- **Fingerprint provenance in every result** (design §7 risk 4): each unified result carries the fingerprint state and, when a live resolver supplied one, the fingerprint value observed at query time — consumers can always see which point-in-time of the code graph an answer reflects. No result ever reports `matched` without a live resolver behind the seam (mapping doc §8).
- **Contract pinned by parity/seam tests**: injected-stub tests prove the joined path end-to-end (KMS graph + stubbed code-graph side in one envelope); absent-mode tests prove the shipped degraded default with truthful reporting. No live nop-code is needed for any test.
- **Boundary documented**: the design §6 no-physical-merge rule and the WI15 reopen trigger land in the owner doc `docs/architecture/knowledge-query.md`.

## Non-Goals

- **No live nop-code integration.** The external nop-entropy deep-analysis WI8 symbol query surface and WI10 `getGraphFingerprint` are not delivered; this plan writes zero live-client code and runs no live GraphQL call. The only nop-code interaction in tests is a stub injected at the named `NopCodeResolver` seam boundary.
- No physical merge of the two graphs into one table/store (design §6 explicitly forbids it); each graph keeps its own authority and its own fingerprint.
- No new REST/MCP/openapi endpoints — the unified surface is an internal typed module + contract; exposing it as canonical `/r/` operations is successor scope once the external side lands.
- No rewrite of `codeAnchor.ts`, `graph.ts`, `traceability.ts`, `evidence.ts`, or the deepsearch node — hardening and composition only. No storage-seam work (WI14). No roadmap edits and no commits (the coordinator ticks the WI15 checkbox and delivers Git state).

## Task Route

- Type: `architecture change` (contract + seam hardening slice; the live join is deferred behind the external dependency)
- Owner Docs: `docs/architecture/knowledge-query.md` (owner — new unified-graph contract section), `docs/design/nop-platform-knowledge-governance-design.md` §2.3 + §6 + §7 risk 4, `docs/design/nop-kms-bizmodel-mapping.md` §8, `docs/context/project-context.md` (verify commands)
- Skill Selection Basis: none — contract definition plus seam-hardening code and tests uses only existing repo tooling (`node tools/plan-status.mjs`, `check-doc-*.mjs`, `pnpm -C tools/knowledge-query test` / `run typecheck`).

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (no ports, env, secrets, or external services; the nop-code side is intentionally absent).
- Verification binding (from `docs/context/project-context.md` § Verification Commands):
  - `test` → `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-refs` → `node tools/check-doc-references.mjs`
  - `doc-timeliness` → `node tools/check-doc-timeliness.mjs`

## File Overlap Declaration (doc surface)

This plan edits `docs/architecture/knowledge-query.md` (adds a unified-graph contract section near the WI6 section). WI13 and WI14 both touch the same owner doc from their landed states; this executor runs **after** WI13/WI14's landed states and must re-read the current section layout before its first edit, placing the new section after the WI6 "Code Anchors" section without disturbing the WI13/Java-Migration section or any WI14 storage section. Coordination rule: if a WI14 section is mid-flight (plan active, section absent or marked pending), the WI15 executor appends after WI6 and leaves a `> Coordination:` line noting the WI14 placement is pending; neither executor edits the other's section content.

## Phase 1 — Unified Query Contract (owner doc + boundary Decision)

Targets: `docs/architecture/knowledge-query.md`
Skill: `none`

- [x] Add a "Unified Graph Query Surface (WI15)" section to `docs/architecture/knowledge-query.md` pinning the contract (Add): the unified surface = KMS object graph (knowledge authority, `tools/knowledge-query/src/graph.ts`) + nop-code graph (code authority, external) joined ONLY through anchor refs resolved by `tools/knowledge-query/src/codeAnchor.ts` at the `NopCodeResolver` seam; the two graphs are never physically merged into one table and each keeps its own authority and fingerprint (design §6). Current-tense, no history narration.
- [x] Pin the envelope contract in the same section (Add): the unified result carries (a) the KMS-side graph result as produced by the existing `graph.ts` surface unchanged, (b) per-anchor resolution status + `fingerprintState` from `codeAnchor.ts`, (c) code-graph-side results (`symbolPath`, live `graphFingerprint`) present ONLY when an injected resolver produced them, (d) per-result fingerprint provenance (state, and the fingerprint value observed at query time when available — design §7 risk 4), and (e) the honest gaps channel: unresolved anchors, absent-mode reasons (`ABSENT_RESOLVER_REASON`), and `degraded-anchor` as typed gaps, never errors (mapping doc §8).
- [x] Record the boundary Decision in the plan body (Decision): **no live nop-code integration in this plan** — the external WI8/WI10 surfaces are undelivered; the shipped default is degraded absent mode with truthful reporting. Reopening trigger: the nop-entropy deep-analysis WI8 symbol query surface and/or WI10 `getGraphFingerprint` landing, at which point the live client plugs into the existing `NopCodeResolver` seam and `matched`/`stale` activate without reshaping the contract. Alternatives: (a) stubbing a live-looking resolver in shipped code — rejected, violates honest-envelope discipline; (b) waiting for the external side before any WI15 work — rejected, the seam and contract can be pinned now at lower risk. Residual risk: the external client may need envelope extensions; mitigated because the contract treats code-graph results as an additive, provenance-stamped segment.
- [x] Proof: the section states the absent-mode default explicitly, names the reopen trigger, and contains no `matched`-without-live-resolver wording; `node tools/check-doc-references.mjs` and `node tools/check-doc-timeliness.mjs` pass.

Exit Criteria:

- [x] `docs/architecture/knowledge-query.md` carries the WI15 unified-graph contract: two-authority/no-physical-merge rule, envelope shape, per-result fingerprint provenance, degraded absent default, gaps channel, and the WI8/WI10 reopen trigger — readable by a cold session with no chat history.
- [x] Plan `## Phase 1` items ticked only after the doc checks above exit 0.
- [x] `docs/logs/` updated — one decision-bearing entry recording the boundary Decision (no live integration; reopen trigger) is expected; if the coordinator has already logged it, state "No log entry required".

## Phase 2 — Seam Hardening: Unified Envelope With Fingerprint Provenance

Targets: `tools/knowledge-query/src/` (new `unified-graph.ts` module; additive type/export changes in `codeAnchor.ts` only if required for provenance passthrough)
Skill: `none`

- [x] Add `tools/knowledge-query/src/unified-graph.ts` (Add): a typed composition surface — input: a KMS graph query/object id plus `CodeAnchorDeps`-style seams (`objectStore`, optional `NopCodeResolver`); output: the unified envelope defined in Phase 1, joining `graph.ts` results with `resolveObjectAnchors` results. The module composes existing exports; it duplicates no resolution or graph-walk logic.
- [x] Make fingerprint provenance a typed, always-present field on unified results (Add): every anchor-side result entry carries `fingerprintState` and, when a live resolver returned one, the observed `graphFingerprint` value; absent mode carries the state `absent` and the truthful `ABSENT_RESOLVER_REASON`-derived reason instead of a value. Extend the envelope additively — do not change existing `codeAnchor.ts` result shapes consumed by `traceability.ts`, `evidence.ts`, or the deepsearch node.
- [x] Enforce the §7-risk-4/§8 invariants in code (Fix if any existing path violates, else Add as guard): no code path can emit `fingerprintState: 'matched'` (or a fingerprint value) without a live resolver having produced it — the unified module derives provenance solely from resolver outputs, never from stored anchors alone.
- [x] Keep degraded absent mode the shipped default (Decision, constrained): `unifiedGraphQuery` runs identically with `resolver: null`, reporting absent-mode provenance; there is no stub, fake, or auto-configured resolver anywhere in the shipped path.
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exits 0; grep-level check that no new shipped module imports a resolver other than through `CodeAnchorDeps`.

Exit Criteria:

- [x] `unified-graph.ts` compiles and produces the typed envelope: with a resolver present, code-graph-side results + provenance appear; with `resolver: null`, the same envelope reports absent mode truthfully (behavior verified in Phase 3 tests, not by signature existence).
- [x] Existing consumers (`traceability.ts`, `evidence.ts`, deepsearch node) are untouched in behavior — their existing tests still pass unchanged.
- [x] No owner-doc update required in this phase (the contract section from Phase 1 already owns the shape); state that explicitly if the envelope diverges from the doc, the doc is corrected in the same slice.
- [x] `docs/logs/` — no log entry required (implementation detail, no decision beyond Phase 1's).

## Phase 3 — Parity/Seam Tests Pinning The Contract

Targets: `tools/knowledge-query/tests/unified-graph.test.ts` (new); existing `tests/code-anchor.test.ts` extended only if provenance needs a direct pin
Skill: `none`

- [x] Injected-stub end-to-end join test (Add): with a stub `NopCodeResolver` injected at the seam boundary and a seeded KMS graph + object store, one `unifiedGraphQuery` call returns the joined envelope — KMS-side graph paths AND code-graph-side `symbolPath`/live fingerprint — proving the cross-repository join path end-to-end without any live nop-code. Assert the stub can never make the result claim provenance the stub did not return.
- [x] Absent-mode default test (Add): the same query with `resolver: null` (the shipped default) returns the envelope with `fingerprintState: 'absent'`, no fingerprint values, code-graph-side results absent, and truthful reasons (`ABSENT_RESOLVER_REASON`-derived) in the gaps channel — degraded mode is a typed result, never an error (mapping doc §8).
- [x] Provenance invariant tests (Add): (a) a stored anchor carrying a fingerprint but no resolver yields absent provenance, never `matched`; (b) a resolver fingerprint mismatch surfaces `stale` provenance with both values visible (design §2.3/§7 risk 4); (c) unknown ko id / unresolvable anchors surface through the unresolved channel, never fabricated hits.
- [x] Contract-parity pin (Proof): assert the envelope's observable shape matches the Phase 1 owner-doc contract section field-for-field (the test is the executable cross-check between doc and code); any future shape change must update both in the same slice.
- [x] Proof: `pnpm -C tools/knowledge-query test` exits 0 (full suite, new tests included) and `pnpm -C tools/knowledge-query run typecheck` exits 0; record the pass lines in `## Verification`.

Exit Criteria:

- [x] New tests fail if the join degrades: removing the joined segment, emitting unprovenanced `matched`, or swallowing gaps breaks at least one assertion (verified by the executor reading the assertions, not by mutating source).
- [x] Full `test` + `typecheck` verification keys pass and are recorded in `## Verification`.
- [x] `docs/logs/` — no log entry required unless execution surfaced a decision-bearing adjustment; otherwise state "No log entry required".
- [x] `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` pass after any final doc touch.

## Execution

- Executor: executor-wi15
Coordinator note: dispatched by the roadmap-goal coordinator; the executor is an independent session that must re-read this plan, `docs/architecture/knowledge-query.md` (current landed state incl. WI13/WI14 sections), design §2.3/§6/§7, mapping doc §8, and `codeAnchor.ts`/`graph.ts` before its first tick; it must not touch the roadmap, Git state, or any external checkout, and it runs after WI13/WI14 per the File Overlap Declaration.

## Draft Review Record

- dispatch review #review-wi1415r1-2026-12-18-wi15-unified-graph-plan-1-4139e46c to review-wi14-15
- 2026-12-18：iteration 1，共识 pass #review-wi1415r1-2026-12-18-wi15-unified-graph-plan-1-4139e46c
  Independent cold-start review verified all live-code claims: `codeAnchor.ts` (237 lines, named `NopCodeResolver` seam, tri-state `absent | matched | stale`, `resolveObjectAnchors`/`CodeAnchorResult`, `ABSENT_RESOLVER_REASON`, `unresolvedNopCodeEvidence`), the 8 `graph.ts` loader/navigation exports, `crossCodeGraphNode` with `degraded: ['code-graph-absent']` + `codeGraphGaps` passthrough, `traceability.ts` routing through the seam, `evidence.ts` `nop-code:` scheme, `governance.ts` `absent-fingerprint` degraded mode, and the two pinning tests. Scope honesty confirmed: harden/pin-not-rebuild, zero live nop-code integration, no physical merge, fingerprint-provenance invariant (no `matched` without a live resolver) matches roadmap Cross-Cutting + design §2.3/§6/§7.4 + mapping doc §8. Verify keys bind to real commands (`test`, `typecheck` in `package.json`; `check-doc-references.mjs`, `check-doc-timeliness.mjs` at repo root). One-writer ordering after WI13/WI14 is declared with a mid-flight coordination rule; exit criteria are behavioral (Phase 3 asserts behavior, not signatures); no anti-slacking violations; reopen triggers recorded in Deferred But Adjudicated.
## Verification

- payload 82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd base=71ac38ab2c3ed260eb5304430a93b59e90472960 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi15-unified-graph-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/codeAnchor.ts","tools/knowledge-query/src/unified-graph.ts","tools/knowledge-query/tests/unified-graph.test.ts"]
- pass test 2026-12-18-wi15-lead-test exit=0 payload=82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd
- pass typecheck 2026-12-18-wi15-lead-tc exit=0 payload=82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd
- pass doc-refs 2026-12-18-wi15-lead-docrefs exit=0 payload=82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd
- pass doc-timeliness 2026-12-18-wi15-lead-doctime exit=0 payload=82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd
## Closure

- dispatch audit #audit-wi15-closure-2026-12-18-wi15-unified-graph-plan-1-9c4f2e81 to audit-wi15
- accepted #audit-wi15-closure-2026-12-18-wi15-unified-graph-plan-1-9c4f2e81: Independent cold-start closure audit (audit-wi15, distinct from draft reviewer review-wi14-15 and executor executor-wi15) ACCEPTED: ownership=whole-files — worktree holds exactly the 7 declared delivery paths (git status vs `paths=` array, HEAD=base 71ac38ab), no test-results/scenarios-latest.json residue (audit's own suite run restored); payload=82df73053265b0fda27120531dcdbae85d3c12de524a29e1b6917bb31bbc48dd re-snapshot read-only is a fixed point (identical sha256, same 7 paths); auditor re-ran `pnpm -C tools/knowledge-query test` exit=0 (684 tests: 674 pass, 0 fail, 10 skipped — matches coordinator), `pnpm -C tools/knowledge-query run typecheck` exit=0, `node tools/check-doc-references.mjs` exit=0, `node tools/check-doc-timeliness.mjs` exit=0, `node tools/plan-status.mjs --check` receipt integrity PASS (not delivery-ready only pending this acceptance, as expected pre-closure). Behavior vs design §6 + §7 risk 4 verified in src/unified-graph.ts: `unifiedGraphQuery` composes the existing `graph.ts` `graphNeighbors` surface UNCHANGED with the existing `codeAnchor.ts` `resolveObjectAnchors` seam — no duplicated resolution or graph-walk logic (only imports/composition, no re-implementation); per-result `FingerprintProvenance.fingerprintState` is ALWAYS present while `graphFingerprint` is present ONLY from a live resolver (`source: 'live-resolver' | 'absent-mode'`); invariant enforced in `provenanceFor()` — any state/value without a live resolver is clamped to truthful absent plus a `degraded-anchor` enforcement gap, and a resolver mismatch surfaces `stale` with both stored and live values visible (`CodeGraphSide.storedGraphFingerprint`/`graphFingerprint`, pinned by test); absent mode is the shipped default (`resolver ?? null`, no stub/fake/auto-configured resolver anywhere in shipped code — test pins `fingerprintValues(envelope) === []` in the no-resolver path); gaps channel emits exactly `unresolved-anchor | degraded-anchor | absent-resolver | graph-node-miss` with `ABSENT_RESOLVER_REASON` and degraded tag `code-graph-absent` mirroring the WI6 node; doc↔code shape parity pinned by the contract-parity test asserting envelope keys AND owner-doc section field-for-field; NO live nop-code integration and NO physical merge — no network calls (no fetch/http/spawn/child_process in either src file), no second store (composes the injected `CodeAnchorDeps` seams only), diff touches only the 3 src/test files (codeAnchor.ts diff is additive-only: optional `graphFingerprint?` passthrough set solely on the live-seam hit paths absent/matched/stale; existing consumers traceability.ts/evidence.ts/deepsearch node untouched, their existing tests unchanged and green in the full run). Docs: roadmap WI15 checkbox ticked `[x]`; WI15 log entry landed in docs/logs/2026/12-18.md recording the boundary Decision; owner-doc section "Unified Graph Query Surface (WI15)" placed after WI14's Knowledge Store Seam section per the File Overlap Declaration; `## Execution = executor-wi15`.
## Deferred But Adjudicated

### Live nop-code client behind the resolver seam

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the external nop-entropy deep-analysis WI8 symbol query surface and WI10 `getGraphFingerprint` are undelivered; this plan's boundary Decision excludes live integration and the seam already accepts the future client without reshaping.
- Successor Required: `yes` — reopen when WI8/WI10 land (the recorded trigger); the successor wires the live `NopCodeResolver` client and activates `matched`/`stale` end-to-end.

### Canonical `/r/` exposure of the unified query

- Classification: `optimization candidate`
- Why Not Blocking Closure: the unified surface is internal until there is a live code-graph side worth exposing; the mapping doc's operation registry gains nothing honest from an always-absent canonical op today.
- Successor Required: `yes` — folds into the WI8/WI10 reopen successor, which registers the canonical operation per `docs/architecture/api-response-conventions.md` §3.
