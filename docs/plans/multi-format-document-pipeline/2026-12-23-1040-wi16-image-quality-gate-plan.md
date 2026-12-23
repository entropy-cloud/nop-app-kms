---
status: active
mission: multi-format-document-pipeline
work-item: M2-WI16
verify: [quality-test, package-test, docs]
---

# multi-format-wi16-image-quality-gate Image quality gate and no-dangling-reference proof

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M2-WI16; registry contract `docs/plans/multi-format-document-pipeline/2026-12-23-0700-wi12-asset-registry-plan.md`; expression contract `docs/plans/multi-format-document-pipeline/2026-12-23-0950-wi15-expression-fallbacks-plan.md`.
> Related: WI17 starts the optional intelligence profile; this closes the deterministic image pipeline.

## Current Baseline

- WI15 is delivered (`f9e9916`): every launched asset gets one chosen expression or an `expression-failed` review item, and refs are resolved through the WI12 `resolveRef`.
- `asset-registry.mjs` computes `stats.disposition` (byClass, converted/textified/kept/removed, review) and validates registry-level dangling/missing, but there is no final workdir-wide proof that every markdown ref resolves and every asset has a disposition, no queue for unresolved entries and no quality report.
- `asset-registry-corpus.test.mjs:328-352` already asserts that every surviving `full.md` ref resolves post-S4 and `stats.dangling == 0`; WI16 adds the remaining invariant (every asset dispositioned), all committed fixtures, and a written report/queue.

## Goals

- One `auditImages({ workdir, registry })` (registry wins when given; disk is read only when it is omitted) that returns a complete report: every image ref resolved or listed as dangling, every asset dispositioned or listed, class/disposition metrics.
- A written `images/quality-report.yaml` and shared review-queue entries for unresolved items.
- S4 runs the audit after its dispositions and fails on a dangling ref (the conversion contract already forbids one), while undispositioned assets are queued.
- A corpus-wide proof over every committed fixture (OOXML gated) that the report has zero dangling refs and zero undispositioned assets.

## Non-Goals

- AI structure reconstruction or summaries (WI17+).
- Changing the class set, the expression tree or the triage policy (WI13-WI15).
- Service intake or packaging (WI10/WI11).
- Rendering the images or judging their semantic quality.
- Adding npm dependencies.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S4).
- Skill Selection Basis: no session skill governs image quality auditing; `Skill: none`. The `office` skill is for producing Office deliverables, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests over crafted registries and the committed corpus fixtures; OOXML rows are gated by `OFFICE_REAL_STACK=1`.
- Verification command binding for the frontmatter keys:
  - `quality-test` = `node --test tools/ingest-pipeline/tests/image-quality.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No model endpoint, Java, nop-cli or network for the default suite.

## Phase 1 — Quality report contract

Targets: `tools/ingest-pipeline/src/core/image-quality.mjs`, `tools/ingest-pipeline/src/core/image-triage.mjs`, `tools/ingest-pipeline/src/core/asset-registry.mjs`, `tools/ingest-pipeline/tests/image-triage.test.mjs`, `tools/ingest-pipeline/tests/asset-registry.test.mjs`
Skill: none

- [x] Decision: `auditImages({ workdir, registry })` uses `registry` when given and reads the on-disk `images/image-registry.yaml` only when it is omitted (one precedence rule), and scans `conversion/full.md` only (not `split/chapters/*.md`) with the WI12 grammar, returning `{ok, refs, assets, metrics, report}` where the top-level fields are the same computed values embedded in `report` (the report is authoritative and a test asserts deep equality, so two copies cannot diverge). It never throws for a document-level finding. `refs.total` counts unique refs (the same domain as `scanAssetRefs`/`stats.dangling`), the asset counting domain is `registry.images` (`discarded` is a view), and `source-format` is `registry['source-format']` with a null default.
- [x] Decision: a ref resolves through `resolveRef`; an asset is dispositioned when it has a classification and an action in `ASSET_ACTIONS` (review counts as dispositioned because it is an explicit action).
- [x] Decision: `ok` is false only for a dangling ref or a `refs.dangling`/`stats.dangling` mismatch (the persisted `registry.stats.dangling` is the compared value; `validateRegistry(registry, {workdir, fullMd})` is still called once for `problems`); a mismatch also queues a `dangling-mismatch` entry. A mismatch is possible when the caller passes an in-memory registry whose stats were not yet persisted (the audit accepts a registry argument); after S4's final write it should not occur. Other registry problems (missing file, hash mismatch, duplicate assetId) are queued as `registry-problem` entries carrying their problem id and do not fail the stage.
- [x] Decision: `validateRegistry`'s problem objects gain an `id` field (`problem()` returns `{id, code, message, detail?}`), with `asset-registry.mjs`/its test in scope and the owner doc updated; the ids are the `PROBLEM_CODES` keys. The report is `images/quality-report.yaml` `{version: 1, source-format, refs, assets, problems: [{id, code, detail}], problemCount, metrics: dispositionOf(registry), ok}` with `problems` sorted by `(code, detail)` and no timestamp or absolute path. Metrics reuse `dispositionOf`, not a new subset. `ok` is the **stage-failure signal** (dangling ref or mismatched dangling count), not an overall-quality verdict: a report can be `ok: true` while `problems` is non-empty, and the owner doc says so.
- [x] Decision: quality findings enter the existing `workitems/S4-image-review.yaml` queue as `kind: 'pipeline'` entries `{kind, assetId, file, reason, detail}` with reasons `dangling-ref`, `dangling-mismatch`, `undispositioned` or `registry-problem` (one queue, not a second schema; all reasons are added to `TRIAGE_REASONS` in `image-triage.mjs` with its exact-set tests updated). For `registry-problem`, `detail` is the problem id and `file` is `problem.detail ?? null` (a shape problem may have no location); `detail` is `refs=<n> stats=<m>` for `dangling-mismatch` and null otherwise. Values are normalized with `?? null` before comparison. Because S4 already wrote that queue before the audit and `ctx.workitem` overwrites the file, the writer follows one pinned read-merge-write rule: read the existing YAML, union by `(kind, assetId, file, reason, detail)` while **keeping the existing full entry** (its guess/confidence are never rebuilt from the key), sort by `(assetId, kind, reason, detail)`, write atomically. A ref-only finding has `assetId: null` and `file: <ref>`; a `dangling-mismatch` entry has both null. A clean run writes no queue at all (the merged writer never creates an empty file).
- [x] Decision: S4 throws `AssetRegistryError('dangling-reference')` with `dangling image reference in conversion/full.md` for a real dangling ref, and `AssetRegistryError('dangling-mismatch')` with `dangling image count mismatch: refs=<n> stats=<m>` for a count mismatch; registry problems and undispositioned assets are queued only. The report and queue are written before any throw.
- [x] Decision: the audit runs at the exact S4 call site after the final markdown write and the final registry write, and after the native re-split in the non-PDF branch (the PDF branch ends after `execSplit`/`writeChapterSidecars`). The `no image assets` early return runs the same audit (the registry may already hold entries after `mergeRegistry`): it throws under the same rule as the main path (dangling ref or mismatched dangling count - a mismatch is possible there because `stats.dangling` may be stale), otherwise writes the report and returns the skip with its reason. `ok` and the metrics are always derived, never hardcoded.
- [x] Proof: the constants are asserted by Phase 2-3 tests.

Exit Criteria:

- [x] Every report field has a producer and a type.
- [x] The strictness rule distinguishes dangling refs from undispositioned assets.

## Phase 2 — Audit implementation and tests

Targets: `tools/ingest-pipeline/src/core/image-quality.mjs`, `tools/ingest-pipeline/tests/image-quality.test.mjs`
Skill: none

- [x] Add: the ref scan reuses the WI12 grammar and the registry entries; lists are sorted; counts are derived from the entries, never passed in.
- [x] Add: `writeQualityReport({ workdir, report })` and the shared review-queue writer are atomic and deterministic.
- [x] Add: tests for a clean workdir, one dangling ref, one undispositioned asset, both, an empty registry with no refs (ok with zero metrics), a ref resolved by alias, and two runs producing byte-identical files.
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-quality.test.mjs` exit 0.

Exit Criteria:

- [x] A dangling ref is detected even when its asset name exists under another form.
- [x] An empty document is `ok` with zero metrics, not a failure.

## Phase 3 — S4 integration

Targets: `tools/ingest-pipeline/src/core/stages/s4-images.mjs`, `tools/ingest-pipeline/tests/stages-s4.test.mjs`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
Skill: none

- [x] Fix: S4 runs `auditImages` after the final markdown write, the final registry write and the native re-split (and on the `no image assets` early return), writes the report and queue, then fails with `AssetRegistryError('dangling-reference')` when a dangling ref or a dangling-count mismatch exists.
- [x] Add: tests for a clean run (report ok, no queue), a dangling ref (stage fails), an undispositioned asset (queue written, stage succeeds), a registry problem (queued, stage succeeds, problem id preserved), a read-merge-write run that keeps a pre-existing triage entry's guess/confidence, and a second run that is byte-stable.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s4.test.mjs tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` exit 0.

Exit Criteria:

- [x] A dangling ref can never pass S4.
- [x] The queue is written only when there is something to queue.

## Phase 4 — Corpus proof, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/image-quality-corpus.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: for every committed fixture (OOXML gated), build the canonical workdir, run S4 with fake providers, then assert the quality report has `ok: true`, zero dangling refs, zero undispositioned assets and no queue entries whose reason is one of the four quality reasons (the same S4-image-review.yaml also holds triage entries) against a pinned per-format expected table `{refs, assets, byClass, byAction, review}` (exact equality; zero-media fixtures assert the zero row explicitly, and every review count is one pinned number). A crafted registry with media and a deliberately unresolved ref calls `auditImages` directly to prove non-vacuity and the report contents, and a separate S4 case asserts the `dangling-reference` throw for the same input.
- [x] Add: owner doc S4 update with the quality report, the queue (naming the extended `TRIAGE_REASONS` list and the entry's new `detail` field), the strictness rule and the corpus proof command.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/image-quality.test.mjs tools/ingest-pipeline/tests/image-quality-corpus.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Every committed format produces a clean quality report matching its pinned row; the only scoped skips are the three OOXML rows when `OFFICE_REAL_STACK` is unset (listed explicitly in `## Verification`).
- [x] The owner doc is the quality gate authority.

## Execution
- Executor: executor-wi16

## Draft Review Record
- dispatch review #review-run20261223-wi16-1-9a0e5b34 to reviewer-wi16
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi16-1-9a0e5b34
- dispatch review #review-run20261223-wi16-2-4c7b1e08 to reviewer-wi16
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi16-2-4c7b1e08
- dispatch review #review-run20261223-wi16-3-6d2f8a41 to reviewer-wi16
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi16-3-6d2f8a41
- dispatch review #review-run20261223-wi16-4-b8e5d207 to reviewer-wi16
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi16-4-b8e5d207
- dispatch review #review-run20261223-wi16-5-2f9a6c50 to reviewer-wi16
- 2026-12-23：iteration 5，共识 reject #review-run20261223-wi16-5-2f9a6c50
- dispatch review #review-run20261223-wi16-6-d1b7e439 to reviewer-wi16
- 2026-12-23：iteration 6，共识 pass #review-run20261223-wi16-6-d1b7e439

## Verification

- pass quality-test 57f4b489-910e-489e-8ac7-d0a19aa09e5a exit=0 payload=7aece7230cb3916476a954ae0a0354695e03a35add7e6ef1422e6a30a6025d25
- pass package-test 57f4b489-910e-489e-8ac7-d0a19aa09e5a exit=0 payload=7aece7230cb3916476a954ae0a0354695e03a35add7e6ef1422e6a30a6025d25
- pass docs 57f4b489-910e-489e-8ac7-d0a19aa09e5a exit=0 payload=7aece7230cb3916476a954ae0a0354695e03a35add7e6ef1422e6a30a6025d25
- payload 7aece7230cb3916476a954ae0a0354695e03a35add7e6ef1422e6a30a6025d25 base=f9e9916a8db51a9b90d56c957e2c97ebc8d267ab paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1040-wi16-image-quality-gate-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/src/core/asset-registry.mjs","tools/ingest-pipeline/src/core/image-quality.mjs","tools/ingest-pipeline/src/core/image-triage.mjs","tools/ingest-pipeline/src/core/stages/s4-images.mjs","tools/ingest-pipeline/tests/asset-registry.test.mjs","tools/ingest-pipeline/tests/image-quality-corpus.test.mjs","tools/ingest-pipeline/tests/image-quality.test.mjs","tools/ingest-pipeline/tests/image-triage.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs","tools/ingest-pipeline/tests/stages-s4.test.mjs"]
- evidence quality-test: `node --test tools/ingest-pipeline/tests/image-quality.test.mjs` -> 17 tests, 17 pass, 0 fail, 0 skipped (registry argument wins over disk, unique-ref domain, alias resolution, empty document ok with zero metrics, a dangling ref detected even when the basename exists under another form, dangling-count mismatch `refs=0 stats=2`, registry problem id, shared queue read-merge-write keeping a triage entry's guess/confidence, byte-identical repeated runs).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 563 tests, 548 pass, 0 fail, 15 skipped (the pre-existing `OFFICE_REAL_STACK`/corpus gates plus the 3 scoped OOXML quality-corpus rows; baseline 523 tests / 511 pass / 12 skipped grew by 40 tests and 3 scoped skips).
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no configured syntax-pattern findings) and the non-blocking garbled heuristic; exit 0.
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/image-quality.test.mjs tools/ingest-pipeline/tests/image-quality-corpus.test.mjs` -> 32 tests, 29 pass, 0 fail, 3 skipped.
- evidence pinned per-format table: `doc, xls, ppt, odt, ods, odp, rtf` and the gated `docx, xlsx` are the zero row `{refs: 0, assets: 0, byClass: {}, byAction: {converted: 0, kept: 0, removed: 0, review: 0}, review: 0}`; `pptx/crop-to-0` is `{refs: 1, assets: 1, byClass: {photo: 1}, byAction: {converted: 0, kept: 1, removed: 0, review: 0}, review: 0}` (one media entry referenced three times, collapsed to one surviving unique ref); `html` and `md` pin the source-adapter `unsupported-format` refusal. The only scoped skips are the three OOXML rows without `OFFICE_REAL_STACK=1`.
- evidence S4 integration: a dangling ref throws `AssetRegistryError('dangling-reference')` only after the report, queue and registry are written; an undispositioned asset and a registry problem are queued while the stage succeeds (problem id preserved as the queue `detail`); a pre-existing triage entry keeps its guess/confidence through the merge; a second run is byte-identical for both the report and the queue; the `no image assets` early return fails on a dangling ref.

## Closure
- dispatch audit #audit-run20261223-wi16-1-5b8e2f04 to auditor-wi16
- dispatch audit #audit-run20261223-wi16-2-9e4c7b18 to auditor-wi16-2
- accepted #audit-run20261223-wi16-2-9e4c7b18: 4 phases landed on one image-quality surface with every checkbox and Exit Criterion met; independently reproduced 17/17 quality, 32 tests/29 pass/0 fail/3 skipped combined, package 563/548/0/15, docs exit 0 and S4+nonpdf 33/33; audit precedence (registry arg over disk), unique-ref domain, `ok` = zero dangling + persisted `stats.dangling` match, `PROBLEM_CODES` ids with sorted report problems, `kind: pipeline` read-merge-write queue keeping full entries, and the three S4 gate sites (no-assets early return, after native re-split, PDF branch end) match the contract; the corpus table is exact and non-vacuous via the crafted-media proof; receipts map to the 3 `verify` keys with `executor-wi16` and the iteration-6 draft pass recorded; owner doc §Image Quality Gate matches the code; roadmap WI16 unticked, no commit, shared daily log untracked and declared excluded. ownership=whole-files payload=7aece7230cb3916476a954ae0a0354695e03a35add7e6ef1422e6a30a6025d25

## Deferred But Adjudicated

### Semantic image quality scoring

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the gate proves resolution and disposition, not whether a textified table is a good table; that judgment belongs to the vision/textification work and its prompts.
- Successor Required: `no` (reopening trigger: a benchmark for textification fidelity exists)
