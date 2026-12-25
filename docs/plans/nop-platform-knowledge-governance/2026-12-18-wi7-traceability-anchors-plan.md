---
status: active
mission: nop-platform-knowledge-governance
work-item: M3-WI7
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi7-traceability-anchors-plan Traceability Anchors (M3-WI7)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M3-WI7 ("typed links requirement ↔ design/plan ↔ code symbol ↔ test result, stored with evidence URIs", deps WI2+WI6, both delivered); design `docs/design/nop-platform-knowledge-governance-design.md` §2.3 (anchor protocol, absent fingerprint mode), §2.4 (TypedLink set, requirement —implements→ anchor(code-symbol) ←verifies— test-result composition), §4 (governance closure)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi2-producer-adapters-plan.md` (delivered — producers mint requirement/plan/workitem/test-result/decision objects), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi6-code-anchor-integration-plan.md` (delivered — `nop-code:` evidence scheme + `codeAnchor.ts` resolution seam), `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi3-lifecycle-governance-plan.md` (delivered — `addLink` write path); WI8 (traceability `/v1` endpoints) consumes this plan's internal API.

## Current Baseline

- WI1 (delivered): `tools/knowledge-query/src/knowledge-objects.ts` defines the object envelope with `TYPED_LINK_TYPES` (`derived-from | implements | verifies | supersedes | affects | cites`), `KNOWLEDGE_ANCHOR_KINDS` (`code-symbol | resource-path | biz-method | orm-field`), `ObjectAnchor { kind, ref, graphFingerprint?, confidence }`, `ResolvedLink { type, to, evidence?, resolved }`, and honest-envelope `UnresolvedLink`. Anchors/links are stored, not interpreted.
- WI2 (delivered, commit ba572ec2): `src/producers.ts` + `src/ingest-lifecycle.ts` mint objects from this repo's markdown — plans, workitems, governance-state, decisions (and requirement/test-result when external sources exist). Live evidence from the WI2 execution: requirement objects are skipped honestly (`~/app/nop-entropy/docs/requirements` absent) and **no producer currently mints any anchor** — grep over `src/producers.ts` shows no `nop-code:`/`vfs:` refs; all WI2 objects carry links=[] / anchors=[].
- WI6 (delivered, commit 3fbbe630): `src/evidence.ts` parses `nop-code:<symbolId>` EvidenceUris; `src/codeAnchor.ts` resolves object anchors through the named `NopCodeResolver` seam in degraded **absent fingerprint mode** (`fingerprintState: 'absent'`, `confidence: 'heuristic'`, `ABSENT_RESOLVER_REASON`). The nop-code GraphQL surface is external; `matched`/`stale` are typed but unreachable.
- WI3 (delivered, commit ba572ec2): `src/governance.ts` owns status transitions + drift detection (`checkDrift` emits stale-anchor/broken-link findings); `addLink` exists as a dedicated link write path. **File-disjointness constraint: WI7 must not edit `governance.ts`** (see File Overlap Declaration).
- WI5 (72cfc36d) and WI11 (1920923d) are delivered; none touch the traceability chain.
- Gap: nothing derives or validates the requirement–implement–verify chain over stored objects; the chain query (links + anchors + verifying test results, missing legs as gaps) exists nowhere. WI8 will turn it into `/v1` query endpoints — this plan delivers the internal module + API only.

## Goals

- A new traceability module (`tools/knowledge-query/src/traceability.ts`) that, over existing WI2-produced objects:
  - (a) **derives/validates** the design §2.4 chain: requirement —implements→ anchor(code-symbol) ←verifies— test-result, plus derived-from links from design/plan objects to requirements; validation checks leg well-formedness (typed link present, anchor ref well-formed per `isWellFormedAnchorRef`), resolution state (link `resolved` vs `UnresolvedLink`), and anchor fingerprint state via the WI6 `codeAnchor.ts` surface — **absent fingerprint mode is the shipped state; the chain is never claimed `matched`** while the external resolver is absent.
  - (b) a **chain query helper** (`traceabilityChain` or equivalent): input a requirement ko id → its outgoing/incoming typed links, its code-symbol anchors (resolved through `codeAnchor.ts`), and the test-result objects that `verifies` it; every missing leg is reported as an explicit **gap** entry (`unimplemented | untested | unresolved-link | degraded-anchor` classification), not an error — the honest-envelope result object distinguishes `chain: [...]`, `gaps: [...]`, and `coverage: { implemented, verified }` booleans derived from real legs only.
  - (c) typed links carry **evidence URIs per design §2.4**: link-level `evidence` blobRef (sha256 into the blob store, `src/blobs.ts`) stored with the link; a helper writes evidence-backed links through the WI3 `addLink` write path (consumed, not modified).
- A scoped **producer enrichment** (Decision item below): plan/workitem objects minted from this repo's markdown gain `vfs:` resource-path anchors pointing at their own repo source paths (`vfs:docs/plans/...`), so the chain has at least one anchor-bearing object family; requirement objects stay anchor-free unless a source provides refs.
- Internal API + module + tests only. No HTTP, MCP, `/r/` canonical operation, or console surface (WI8/WI10/WI12 own those).

## Non-Goals

- No `/v1/traceability/*` endpoints, no canonical `KnowledgeQueryApi__traceability*` registration, no `openapi.ts`/`mcp.ts`/`http.ts`/`router.ts` changes (WI8/WI12).
- No coverage/gap report objects as first-class knowledge (WI9).
- No web console views (WI10).
- No live nop-code resolution, no fingerprint fetching, no `matched`/`stale` runtime activation — external (nop-entropy deep-analysis WI8/WI10); WI7 composes over the WI6 absent-mode surface.
- No drift detection changes — `checkDrift` / stale-anchor findings remain WI3's `governance.ts`, untouched.
- No modification of the design/roadmap documents beyond the owner-doc section update in Phase 3; no roadmap edits (the coordinator ticks the WI7 checkbox at closure).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.3, §2.4, §3, §4), `docs/architecture/knowledge-query.md` (module section update, current-tense), `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none` — no reusable skill covers traceability derivation; conventions come from `docs/architecture/coding-conventions.md` + the WI6 plan's honest-envelope pattern.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the existing baseline (Node >= 25 ESM, pnpm workspace per `docs/context/project-context.md`; no new ports, env, secrets, or network calls).
- No data migration: new module + additive producer fields; existing stored objects stay valid (objects minted before enrichment simply carry no anchors and surface as gaps).

## File Overlap Declaration

- WI7 targets are disjoint from WI3's `governance.ts`, `governance-cli.ts`, and `governance-feed.ts` — none are edited. WI7 **reads** `governance.ts`'s link model and consumes `knowledge-objects.ts`'s `addLink`/store surface additively: if `traceability.ts` needs a tiny additive helper on `knowledge-objects.ts` (e.g. a link query accessor), that shared-surface edit is declared here as expected and must remain strictly additive (no WI1/WI2 behavior change). `producers.ts` is edited only inside the Phase 2 Decision's enrichment scope. `evidence.ts` and `codeAnchor.ts` are read-only dependencies from WI6.

## Phase 1 — Chain derivation/validation module

Targets: `tools/knowledge-query/src/traceability.ts`, `tools/knowledge-query/tests/traceability.test.ts`
Skill: none

- [x] Add (Add): new `src/traceability.ts` exporting the chain derivation over a `KnowledgeObjectStore` view: given stored objects, classify typed links per design §2.4 (`implements`, `verifies`, `derived-from`) and object anchors per §2.3; validation reports per-leg state — well-formed ref (`isWellFormedAnchorRef` / `isKoId`), link resolution (`resolved` vs `unresolvedLinks`), and anchor fingerprint state through `codeAnchor.ts` (`fingerprintState: 'absent'`, `confidence: 'heuristic'`, truthful `ABSENT_RESOLVER_REASON`) — never reporting a `matched` fingerprint while the external resolver is absent.
- [x] Add (Decision): define the gap taxonomy as a closed union (`unimplemented | untested | unresolved-link | degraded-anchor`), each gap carrying the missing leg (`type`, expected target class) and a truthful reason string; record the choice + rejected alternative (status-code-style error return) in the module header. Rationale: design §2.4 states missing legs are query results, not errors; residual risk: taxonomy may need extension for WI9 report kinds — extension is additive.
- [x] Add (Add): where an `implements` link targets an anchor ref, compose it through the WI6 `codeAnchor.ts` resolution surface (injected seam for tests, shipped absent default); degraded anchors mark the leg `degraded-anchor` without dropping the chain.
- [x] Add (Proof): unit tests in `tests/traceability.test.ts` covering: full chain (requirement → implements → stub-resolved code-symbol anchor; test-result → verifies → requirement) derives coverage `{ implemented: true, verified: true }`; each missing leg yields the correct gap kind with zero errors thrown; unresolved link targets surface as `unresolved-link` gaps; absent-mode anchors surface as `degraded-anchor` with the truthful reason and never as matched; unrelated link types (`supersedes`, `affects`, `cites`) are ignored by the chain, not misclassified.
- [x] Proof: `pnpm -C tools/knowledge-query test` (scope: traceability suite green; full run recorded in Phase 3) and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] Chain derivation behaves per design §2.4 on success and every failure mode: missing legs → gaps; unresolved targets → `unresolved-link`; absent resolver → `degraded-anchor`; no path fabricates a matched or complete chain.
- [x] `docs/architecture/knowledge-query.md` updated in the same change (new traceability module documented, current-tense) — or explicitly deferred to Phase 3's consolidated docs pass, stated here at execution time.
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only; if nothing needs the log, state "No log entry required" rather than writing filler.

## Phase 2 — Evidence-backed links + chain query helper + producer enrichment Decision

Targets: `tools/knowledge-query/src/traceability.ts`, `tools/knowledge-query/tests/traceability.test.ts`, `tools/knowledge-query/src/producers.ts`, `tools/knowledge-query/tests/producers.test.ts`
Skill: none

- [x] Add (Add): evidence-backed link writing per design §2.4 — helper in `traceability.ts` that stores the evidence text as a blob (`src/blobs.ts` blobRef) and writes the typed link with `evidence: <blobRef>` through the `knowledge-objects.ts` `addLink` path; evidence content-hash dedup comes free from the blob store.
- [x] Add (Add): the chain query helper `traceabilityChain(store, requirementId)` returning the honest envelope: `chain` legs, `gaps`, `coverage` booleans derived from real legs only, and a `fingerprintState` aggregate inherited from `codeAnchor.ts` semantics (absent while the external graph is absent). A requirement id that does not exist is the one error case (caller mistake), distinct from a chain with gaps.
- [x] Decision: **producer enrichment scope**. Confirm from the live tree that WI2 producers mint no anchors (they derive from this repo's markdown). Enrich plan/workitem capture to attach `resource-path` anchors `vfs:docs/plans/<file>` / `vfs:docs/roadmaps/<file>` (the object's own source path — well-formed per `isWellFormedAnchorRef`, `confidence: 'heuristic'`, no fingerprint) so a stored object family carries anchors; requirement objects stay anchor-free (their sources are absent on this machine and no source provides code refs — fabricating refs would violate the honest envelope). Alternatives rejected: leaving producers anchor-free entirely (the chain's anchor leg would be untestable against real minted objects, only reachable via test fixtures); minting `nop-code:` anchors from heuristics (no authority — WI6's seam stays the only resolution path). Residual risk: `vfs:` refs point at repo paths without existence validation; a dead path is a gap finding, not a crash.
- [x] Add (Proof): producer tests extended in `tests/producers.test.ts`: minted plan/workitem objects carry exactly one `vfs:` resource-path anchor matching their source path; re-capture over unchanged sources still dedupes to zero new objects (enrichment must not break content-hash identity — anchors are part of canonical identity per WI1, so this assertion is the regression gate); requirement capture keeps anchors empty when the source provides none.
- [x] Add (Proof): chain-query tests over a seeded store mixing WI2-shaped fixture objects (with and without anchors/links) — verified and unverified requirements, missing test leg, missing anchor leg — each envelope asserted field-by-field.
- [x] Proof: `pnpm -C tools/knowledge-query test` (scope: traceability + producers suites green) and `pnpm -C tools/knowledge-query run typecheck` exit 0.

Exit Criteria:

- [x] `traceabilityChain` returns honest envelopes for complete, partial, and empty chains; evidence-backed links round-trip (store → read → same blobRef); producer enrichment is idempotent under re-capture.
- [x] Owner-doc update if the enrichment changes the WI2 producer contract as documented — `docs/architecture/knowledge-query.md` producer section updated in the same change (current-tense), or "No owner-doc update required" recorded with the reason.
- [x] `docs/logs/` updated — satisfied by decision-bearing entries only; if nothing needs the log, state "No log entry required" rather than writing filler.

## Phase 3 — Internal API surface freeze + docs + full verification

Targets: `tools/knowledge-query/src/traceability.ts`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add (Fix): consolidate `traceability.ts` into the module's public internal API contract in its header comment: exported types, the gap taxonomy, the no-HTTP/no-MCP boundary, and the explicit WI8 promotion trigger (WI8 wraps this module in query endpoints; no logic moves). Confirm no `http.ts`/`router.ts`/`mcp.ts`/`openapi.ts`/`v1.ts` file was touched (zero-diff assertion via `git status` recorded in the phase note).
- [x] Proof: full verification, all four bound keys, real commands from `docs/context/project-context.md`: `pnpm -C tools/ingest-pipeline test` + `pnpm -C tools/knowledge-query test` (`test`), `pnpm -C tools/knowledge-query run typecheck` (`typecheck`), `node tools/check-doc-references.mjs` (`doc-refs`), `node tools/check-doc-timeliness.mjs` (`doc-timeliness`) — all exit 0; scoped passes labeled scoped with residual risk.
- [x] Add (Proof): `docs/architecture/knowledge-query.md` carries a current-tense "Traceability Anchors (WI7)" section (module, chain shape, gap taxonomy, absent fingerprint mode, vfs: enrichment) placed after WI6's section with earlier sections untouched; `node tools/check-docs-garbled.mjs` clean on the touched doc.

Exit Criteria:

- [x] Internal API boundary holds: traceability is importable by a future WI8 endpoint module but wired into no transport; full four-key verification green on the final worktree.
- [x] `docs/architecture/knowledge-query.md` documents the delivered module current-tense; no owner-doc drift remains.
- [x] `docs/logs/` updated with the aggregate WI7 entry per `docs/age-guides/log-writing.md` (one entry covering the phases; decision-bearing content only).

## Draft Review Record

- dispatch review #review-rev1-2026-12-18-wi7-traceability-anchors-plan-1-666cf4fc to review-wi7
- 2026-12-18：iteration 1，共识 accepted #review-rev1-2026-12-18-wi7-traceability-anchors-plan-1-666cf4fc

Reviewer findings (non-blocking, carry into execution; review-wi7, cold-start review):

- Baseline claims verified against live code: producers mint zero anchors (`src/producers.ts` has no anchor/evidence-ref emission), `addLink` is the WI3 link write path (`src/knowledge-objects.ts` L418, introduced in f9c3b1f), `codeAnchor.ts` ships absent-mode (`fingerprintState: 'absent'`, `confidence: 'heuristic'`, `ABSENT_RESOLVER_REASON`), `evidence.ts` parses `nop-code:` URIs, and commits ba572ec2 / 3fbbe630 / 72cfc36d / 1920923d exist as cited.
- Factual correction for the Phase 2 Decision rationale: `canonicalIdentity` (`src/knowledge-objects.ts` L156) does NOT include anchors/links — it hashes type, title, provenance, producer, content hash, and body hash only. The parenthetical "anchors are part of canonical identity per WI1" is wrong. Consequence (harmless here, but the executor must not rely on the false premise): enriched re-capture derives the SAME ko id and `put` returns the existing object with its old empty anchors — the "zero new objects" assertion passes trivially, and already-stored objects never gain anchors on re-capture. Do not "fix" this by adding anchors to `canonicalIdentity` (that would rewrite every existing ko id); keep the change strictly additive per the File Overlap Declaration and let pre-enrichment objects surface as gaps, exactly as the Infrastructure section already states. The regression-gate test remains valid as written.
- Gap taxonomy (`unimplemented | untested | unresolved-link | degraded-anchor`) intentionally diverges from design §3's WI8 query kinds (`stale-anchor`); the additive-extension note in Phase 1 covers this — WI8 may map `degraded-anchor` → its own surface kinds without logic moves.
- Scope, WI8 boundary, absent-fingerprint-only mode, missing-legs-as-gaps semantics, verify-key bindings (all four keys bound to real `project-context.md` commands in Phase 3), anti-slacking, file-overlap disjointness, and cold-start self-containment all check out; `node tools/plan-status.mjs --check` reports receipt integrity PASS on the draft.

## Verification

- payload 153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208 base=3fbbe6302add9c1f10256c965b63077423bfe6b0 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi7-traceability-anchors-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/producers.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/producers.test.ts","tools/knowledge-query/tests/traceability.test.ts"]
- pass test 2026-12-18-wi7-lead-test exit=0 payload=153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208
- pass typecheck 2026-12-18-wi7-lead-tc exit=0 payload=153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208
- pass doc-refs 2026-12-18-wi7-lead-docrefs exit=0 payload=153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208
- pass doc-timeliness 2026-12-18-wi7-lead-doctime exit=0 payload=153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208
## Closure

- dispatch audit #audit-cc0e4b6f-2026-12-18-wi7-traceability-anchors-plan-1-cc0e4b6f to audit-wi7
- accepted #audit-cc0e4b6f-2026-12-18-wi7-traceability-anchors-plan-1-cc0e4b6f: cold-start closure audit PASS — worktree contains exactly the 9 declared paths (no test-results/scenarios-latest.json residue, restored after audit suite runs); knowledge-objects.ts diff is strictly additive (addAnchor accessor only, canonicalIdentity untouched, anchors NOT hashed into identity); gap taxonomy closed 4-kind, missing legs are query results, absent-fingerprint-only on shipped paths with no matched path; writeEvidenceBackedLink stores evidence blobRef via blobs.put + addLink; producer enrichment vfs: anchors on plan/workitem only (requirement/governance-state anchor-free), regression gate asserts same ids/zero minted and pre-enrichment rows gain anchors via addAnchor; zero diff on http.ts/router.ts/mcp.ts/openapi.ts/v1.ts; snapshot re-run reproduced payload=153c701cd376f19816a8d1cc0e8ec3b35c3813c673396807763a3af1312b7208 base=3fbbe6302add9c1f10256c965b63077423bfe6b0; auditor-rerun typecheck exit 0, check-doc-references exit 0, check-doc-timeliness exit 0, check-docs-garbled clean on touched doc, knowledge-query test 624 tests 614 pass/0 fail exit 0, ingest-pipeline test 115 pass exit 0; roadmap WI7 ticked, WI7 log entry present, ## Execution = executor-wi7, doc WI7 section after WI6's with earlier sections untouched; plan-status --check receipt integrity PASS; non-blocking nit: cosmetic line-join in producers.ts envelope() signature. ownership=whole-files

## Execution

- Executor: executor-wi7
Coordinator pre-dispatch placeholder; the coordinating session maintains this record at dispatch time.

## Deferred But Adjudicated

### WI8 query endpoints

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: design §3 explicitly assigns `/v1/traceability/*` + canonical operations to WI8 (deps: WI7); WI7 delivers the internal API they wrap.
- Successor Required: `yes` — reopening event: WI8 plan activation on this roadmap.
