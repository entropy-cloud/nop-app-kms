---
status: active
mission: nop-platform-knowledge-governance
work-item: M1-WI3
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-18-wi3-lifecycle-governance-plan Object Lifecycle Governance And Drift Detection (M1-WI3)

> Source: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` M1-WI3; design `docs/design/nop-platform-knowledge-governance-design.md` §4 (governance loop: status lifecycle + drift detection)
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi1-knowledge-object-model-plan.md` (executed; delivery pending — this plan starts only after WI1 merge-back); `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi2-producer-adapters-plan.md` (disjoint file set; see Current Baseline)

## Current Baseline

- WI1 landed `tools/knowledge-query/src/knowledge-objects.ts`: the envelope accepts `status: draft | accepted | superseded | deprecated` at write time, ids are derived from a canonical identity string that **excludes** status (explicitly so lifecycle transitions update the existing object instead of minting a new one — recorded in that module's Decision 1), typed links include `supersedes`, and unresolved links are retained with `resolved=0` (honest envelope). No transition machinery exists: status is currently just a write-time field.
- The design (§4) mandates: status changes recorded in decisions-style **append log**; superseded objects **retained with back-links**; drift detection reusing the `tools/check-doc-timeliness.mjs` / `tools/check-doc-references.mjs` pattern, producing `type=analysis-finding` objects for (a) stale anchor fingerprints and (b) invalid link targets.
- No producer adapters exist yet (WI2, drafted separately). This plan does **not** depend on WI2: it operates on objects written directly through the WI1 API (its tests seed objects programmatically). File sets are disjoint: WI3 touches `src/governance.ts` + its own tests; WI2 touches `src/producers.ts`/`src/ingest-lifecycle.ts` + its own tests. Neither plan targets `knowledge-objects.ts`; if execution reveals a shared edit is unavoidable (e.g. a status-update helper belongs there), the executor records it and the coordinator serializes WI2/WI3 execution — no parallel edits to that file.
- Known shared surfaces requiring coordinator serialization (review iteration 1):
  1. `docs/architecture/knowledge-query.md` — both WI2 Phase 2 and WI3 Phase 2 add a paragraph. **Ordering declared**: WI2's doc edit lands first; WI3 rebases its paragraph on WI2's delivery commit; the coordinator serializes the two Phase 2 doc edits accordingly (no parallel edits to this file).
  2. `src/knowledge-objects.ts` — anticipated shared edits if execution confirms them: (a) a status-update helper for `transitionObject`, and (b) a links-table write path for the `supersedes` back-link (the existing `put()` short-circuits on an existing object id and cannot insert a link into an object written before the transition). If either is needed, WI3 executes its `knowledge-objects.ts` edits only after WI2's delivery commit and never in parallel with WI2 execution.
- Check-doc toolchain pattern (read-only reference): standalone `.mjs` checks that walk files, emit per-item findings, and exit nonzero on violations — reused here as a library-style check module, not as separate repo-root scripts.

## Goals

- A governance module `tools/knowledge-query/src/governance.ts` providing:
  1. **Status transitions**: `transitionObject(koId, from, to, reason)` validating against an explicit allowed-transition table (`draft→accepted | superseded | deprecated`, `accepted→superseded | deprecated`, `superseded→deprecated`; `deprecated` and `superseded` are terminal except the listed drift). Each transition appends one decisions-style record (blob-stored, `producer=wi3-governance`) to an append-only transition log — records are never rewritten or deleted.
  2. **Supersede back-links**: a `superseded` transition writes a `supersedes` typed link new→old (and the old object keeps its status); the old object is retained, never deleted.
  3. **Drift detection** reusing the check-doc-* pattern:
     - *Anchor-fingerprint staleness*: for objects carrying anchors with a `graphFingerprint`, compare against a supplied current fingerprint; `absent` fingerprints (design §2.3 degraded mode) are reported as findings of kind `absent-fingerprint`, mismatches as `stale-anchor`.
     - *Link-target validity*: re-walk typed links; any `resolved=0` link (or a link whose `to` ko id no longer exists) becomes a `broken-link` finding.
  - Every finding is minted as a `type=analysis-finding` knowledge object (finding kind + affected ko ids in the body, provenance pointing at the checked store snapshot), so findings enter the same retrieval/graph system per design §4.
- A CLI entry `tools/knowledge-query/src/governance-cli.ts` (`transition` / `check-drift` subcommands) wrapping the module, using `src/cli.ts` plumbing.

## Non-Goals

- No producer adapters / ingest connectors (WI2).
- No governance reports as objects, coverage envelopes, or publication gates (WI9).
- No `plan-status.mjs`/roadmap health feed (WI11) and no anchor resolution against nop-code GraphQL (WI6/WI7 — fingerprint comparison here takes the value as input; obtaining it is out of scope).
- No new REST/MCP query endpoints (WI8); findings are objects, not yet queryable via dedicated API.
- No automatic status flipping from drift findings: drift produces findings; humans/WI9 decide transitions. The transition API requires an explicit reason on every call.
- No transition-history rewriting, no deletion of superseded objects.

## Task Route

- Type: `implementation-only change` (new governance + drift module over the freshly executed WI1 model)
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md` (§2.3, §4), `docs/architecture/knowledge-query.md`
- Skill Selection Basis: none apply (implementation plan; git skill only at delivery)

## Infrastructure And Config Prereqs

- No new external services or network access; fingerprint input is a CLI/module argument.
- Transition log storage reuses the blob store + object tables; no schema migration beyond what WI1 shipped (transition records are `decision`-type knowledge objects with `producer=wi3-governance` and `sourcePath=ko:<id>`, keeping "one fact, one surface" — the log IS a set of objects, not a parallel ledger). Rollback = delete `wi3-governance`-producer objects.

Verification key bindings (from `docs/context/project-context.md`):

- `test` → `pnpm -C tools/knowledge-query test`
- `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
- `doc-refs` → `node tools/check-doc-references.mjs`
- `doc-timeliness` → `node tools/check-doc-timeliness.mjs`

## Phase 1 — Status transitions, append log, supersede back-links

Targets: `tools/knowledge-query/src/governance.ts`, `tools/knowledge-query/tests/governance.test.ts`
Skill: none

- [x] (Add) Allowed-transition table + `transitionObject`: rejects illegal transitions (e.g. `deprecated→draft`), rejects `from` mismatch with the object's current status, and writes exactly one `decision`-type transition record per call (append-style: no update path, no delete path for records).
- [x] (Add) Supersede handling: on `→ superseded`, write the `supersedes` typed link from the successor to the old object; the old object row is retained unchanged apart from its status field.
- [x] (Add) Supersede back-link write path: inserting the `supersedes` link into the successor object requires a dedicated links-table write in `src/knowledge-objects.ts` (the existing `put()` short-circuits on an existing id and cannot attach a link post-write). This is one of the anticipated shared `knowledge-objects.ts` edits named in Current Baseline; the executor records the actual change there.
- [x] (Add) Read helpers: `transitionHistory(koId)` returns the object's transition records sorted by the `capturedAt` each record carries in its body (the object store's `list()` orders by content-hash id, not capture time), sourced from the object store query (not a separate ledger).
- [x] (Proof) Unit tests: each legal transition lands a record and updates status; each illegal transition is rejected with a clear error and writes nothing; supersede creates the back-link with `resolved=1`; history reads back in order; blob-stored record bodies are immutable (second write of the same record content dedups, per WI1 content addressing).

Exit Criteria:

- [x] Transitions enforce the table, append records are retained and queryable, supersede back-links resolve (success and failure modes tested).
- [x] No owner-doc update required for Phase 1 (Phase 2 documents the surface).
- [x] `docs/logs/` updated — "No log entry required" unless a decision-bearing choice lands here beyond the design's §4 mandate (the append-record-as-objects choice is already recorded in this plan's prereqs; restate it in the module header comment per repo convention).

## Phase 2 — Drift detection, findings as objects, CLI

Targets: `tools/knowledge-query/src/governance.ts`, `tools/knowledge-query/src/governance-cli.ts`, `tools/knowledge-query/tests/governance-drift.test.ts`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] (Add) `checkDrift({ currentFingerprint })` implementing both check families: anchor-fingerprint staleness (`stale-anchor` on mismatch, `absent-fingerprint` when an anchor carries no fingerprint — the degraded design §2.3 mode is a reported finding, not an exception) and link-target validity (`broken-link` for `resolved=0` or vanished targets, self-links included). Findings carry the affected ko ids and observed-vs-expected values in the body.
- [x] (Add) Findings minted as `analysis-finding` objects through the WI1 write path with provenance (`sourcePath=ko-scan:<snapshot-marker>`, `producer=wi3-drift`); a re-run over an unchanged store dedups to the same finding ids (content-addressed), so drift checks are idempotent like the check-doc-* scripts are re-runnable.
- [x] (Add) CLI: `node tools/knowledge-query/src/governance-cli.ts transition --id <ko> --to <status> --reason <text>` and `check-drift [--fingerprint <hex>]`; prints findings summary; nonzero exit when actionable findings exist (`stale-anchor` / `broken-link`; see the exit-code Decision below), `0` when clean or when only degraded-mode `absent-fingerprint` findings exist.
- [x] (Decision) Exit-code semantics for degraded mode: `absent-fingerprint` findings are degraded-mode **visibility**, not violations (design §2.3 defines `absent` as the expected operating mode until nop-entropy deep-analysis WI10 delivers the fingerprint source) — they are reported in the summary and minted as objects but do not drive a nonzero exit. Nonzero exit is reserved for `stale-anchor` and `broken-link` findings. Alternative (exit nonzero on any finding) rejected: CI/check runs would fail permanently in the normal pre-WI6/WI7 state, making the check un-actionable. Residual risk: a consumer wiring the check into CI must filter finding kinds explicitly — recorded here so that choice is made knowingly.
- [x] (Proof) Unit tests seed a store with good/stale/absent-fingerprint anchors and broken/valid links; assert exact finding kinds and that findings are objects retrievable by type filter. CLI test covers clean exit, findings exit code, and illegal-transition error path.
- [x] (Proof) Full verification: `pnpm -C tools/knowledge-query test`, `pnpm -C tools/knowledge-query run typecheck`, `node tools/check-doc-references.mjs`, `node tools/check-doc-timeliness.mjs`.

Exit Criteria:

- [x] Drift checks produce analysis-finding objects for all three finding kinds; findings dedup on re-run; CLI exits honestly on clean/dirty/error.
- [x] `docs/architecture/knowledge-query.md` updated: one paragraph for the governance CLI surface (transition rules, drift checks, finding object shape).
- [x] `docs/logs/` updated with one decision-bearing entry for the drift-findings-as-objects + explicit-transition-reason choices (or "No log entry required" if already logged under a prior phase of this plan).

## Execution

- Executor: executor-wi3

Coordinator dispatch note: executor-wi3 was dispatched by coordinator lead.

## Draft Review Record

- dispatch review #review-batch1-2026-12-18-wi3-lifecycle-governance-plan-1-7b4e9d15 to review-wi2-wi3
- 2026-12-18：iteration 1，共识 rejected #review-batch1-2026-12-18-wi3-lifecycle-governance-plan-1-7b4e9d15
Reviewer findings (cold start, independent batch dispatch): BLOCKING — the disjointness declaration in Current Baseline is incomplete: it enumerates only `src/governance.ts` + tests vs `src/producers.ts`/`src/ingest-lifecycle.ts` + tests, but both plans' Phase 2 also edit the same file, `docs/architecture/knowledge-query.md` (WI2 Phase 2 targets it, WI3 Phase 2 targets it). The serialization clause covers only a shared `knowledge-objects.ts` edit; it must also name the shared knowledge-query.md edit so the coordinator serializes WI2/WI3 Phase 2 doc updates (or declares an ordering). Non-blocking observations: (1) transitionHistory ordering — `store.list()` returns rows ordered by id (content hash), not capture time, so "in capture order" needs the record body to carry `capturedAt` and history to sort on it; (2) supersedes back-link insertion needs a links-table write path that `put()` does not provide (put short-circuits on existing id) — this is a second instance of the anticipated shared `knowledge-objects.ts` edit and should be named in the same serialization clause; (3) design §2.3 treats `absent` fingerprints as the expected degraded operating mode, while the CLI exits nonzero on any finding — acceptable as conservative, but state explicitly that absent-fingerprint findings are degraded-mode visibility, not violations, or the check fails CI in the normal pre-WI6/WI7 state. Otherwise accurate: identity-excludes-status claim matches `canonicalIdentity`, `supersedes` link type and `resolved=0` handling match the live WI1 API, transitions-as-decision-objects with `supersedes` back-links match design §2.4/§4, findings-as-analysis-finding-objects match design §4, no forbidden hedges, verify keys bind to real commands.

- dispatch review #review-batch2-2026-12-18-wi3-lifecycle-governance-plan-2-c9d2e4a1 to review-wi2-wi3
- 2026-12-18：iteration 2，共识 accepted #review-batch2-2026-12-18-wi3-lifecycle-governance-plan-2-c9d2e4a1
Reviewer findings (iteration 2, cold-start re-review of the amended draft): the blocking finding is resolved — the new "Known shared surfaces" block names both shared edits with declared ordering: knowledge-query.md (WI2 Phase 2 lands first; WI3 rebases on WI2's delivery commit; coordinator serializes) and both anticipated knowledge-objects.ts edits (status-update helper; supersedes back-link write path, matching the live `put()` short-circuit behavior), each gated on WI2's delivery commit. All three iteration-1 non-blocking observations are folded in: transitionHistory sorts on body `capturedAt` with the list()-orders-by-content-hash rationale stated; a dedicated Phase 1 (Add) item covers the back-link write path and points back to the serialization clause; the exit-code Decision makes absent-fingerprint findings degraded-mode visibility (minted as objects, exit 0) reserving nonzero for stale-anchor/broken-link, with the rejected alternative and residual risk recorded. Scope vs design §2.4/§4, baseline API claims against tools/knowledge-query/src/knowledge-objects.ts (identity excludes status, supersedes link type, resolved=0 honest envelope), anti-slacking, and the verify-key bindings are unchanged from iteration 1 and remain accurate. Cold-start continuity holds: a fresh session can classify, locate, and verify from the plan plus docs tree alone.

## Verification
- payload c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa base=ba572ec267d91cf2e26693914256ed27af573f14 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-18.md","docs/plans/nop-platform-knowledge-governance/2026-12-18-wi3-lifecycle-governance-plan.md","docs/roadmaps/nop-platform-knowledge-governance-roadmap.md","tools/knowledge-query/src/governance-cli.ts","tools/knowledge-query/src/governance.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/tests/governance-drift.test.ts","tools/knowledge-query/tests/governance.test.ts"]
- pass test 2026-12-18-wi3-lead-test exit=0 payload=c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa
- pass typecheck 2026-12-18-wi3-lead-tc exit=0 payload=c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa
- pass doc-refs 2026-12-18-wi3-lead-docrefs exit=0 payload=c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa
- pass doc-timeliness 2026-12-18-wi3-lead-doctime exit=0 payload=c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa


## Closure

- dispatch audit #audit-audit-wi3-2026-12-18-wi3-lifecycle-governance-plan-1-8c41a32e to audit-wi3
- accepted #audit-audit-wi3-2026-12-18-wi3-lifecycle-governance-plan-1-8c41a32e: cold-start closure audit PASS — ownership=whole-files: worktree contains exactly the 9 declared delivery paths (git status: 4 modified + 5 untracked, nothing else; test-results/scenarios-latest.json restored via git checkout after the suite run); snapshot fixed point re-verified read-only, reproducing payload=c407e05515f61130de8df13ce0b66dcb705d3d9ec6ef5adb8898e1ec80c485aa base=ba572ec267d91cf2e26693914256ed27af573f14 over the same 9 paths; behavior matches design §2.4/§4 (allowed-transition table with superseded/deprecated terminal except superseded→deprecated, non-empty reason required pre-write, from-mismatch and missing successor rejected before any write, exactly one decision-type record per transition with producer=wi3-governance and sourcePath=ko:<id>, supersedes back-link written new→old via the dedicated addLink links-table write path, old object retained, transitionHistory sorts on body capturedAt, checkDrift emits stale-anchor/absent-fingerprint/broken-link findings with absent-fingerprint as degraded-mode exit-0 visibility, findings minted as analysis-finding objects idempotently via excluded-wi3-drift snapshot marker); shared-surface edits legitimate (knowledge-objects.ts adds only setStatus+addLink, WI2 commit ba572ec present in history, knowledge-query.md WI3 section lands after WI2's with WI1/WI2/WI4 sections untouched); auditor independently re-ran test (583 tests, 573 pass/0 fail/10 skipped), typecheck, doc-refs, doc-timeliness all exit 0; roadmap WI3 ticked, log entry in docs/logs/2026/12-18.md, ## Execution = executor-wi3, plan-status --check receipt integrity PASS.

## Deferred But Adjudicated

### Automatic governance reports with envelope gate

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: design §4 assigns report objects + envelope publication gate to WI9; WI3 only produces raw findings.
- Successor Required: `yes` (WI9 plan; reopening event = WI9 plan activation).

### Fingerprint acquisition from nop-code

- Classification: `watch-only residual`
- Why Not Blocking Closure: the fingerprint source is nop-entropy deep-analysis roadmap WI10 (design §2.3 dependency timing); until delivered, drift checks run with caller-supplied fingerprints and `absent-fingerprint` findings.
- Successor Required: `no` (upgrades in place when WI6/WI7 wire anchor resolution; no new plan needed).
