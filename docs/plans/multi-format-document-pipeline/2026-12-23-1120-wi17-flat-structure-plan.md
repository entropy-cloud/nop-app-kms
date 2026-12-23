---
status: active
mission: multi-format-document-pipeline
work-item: M3-WI17
verify: [structure-test, package-test, docs]
---

# multi-format-wi17-flat-structure AI structure reconstruction and chapter naming for flat sources

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M3-WI17; source adapter `docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md`; native split `docs/plans/multi-format-document-pipeline/2026-12-23-0410-wi8-page-less-s3-plan.md`.
> Related: WI18 adds summaries on top of the resulting chapters.

## Current Baseline

- WI8-WI16 are delivered: a non-PDF source is converted, canonicalized, split natively with headings as authority, and S3's chapter-naming pass already runs in native mode (`ensureChapterNames` writes `chapter-names.yaml`; `stages-s3-native.test.mjs:224` covers it).
- S0's outline reconstruction (`reconstructOutline` + `validateReconstructedEntries` + `s0-outline-reconstruct`) exists only for PDF front pages; its validator drops entries without a finite page and sorts by page, and the prompt asks for page numbers.
- The source adapter marks S0 done with the heading outline, so a flat source (few or no headings) becomes one or a few chapters and nothing reconstructs its structure.
- `outline.yaml` is canonical and resume-validated by deep equality with `outlineFromMarkdown`; S4 regenerates it from headings after its ref rewrite. Any AI-written outline at that path would break both.

## Goals

- A flat markdown-native source is detected and its structure reconstructed with S0's prompt and validation (parameterized for page-less input), written to `outline.ai.yaml` while `outline.yaml` stays heading-canonical.
- The reconstructed outline is consumed by S1: when `outline.ai.yaml` exists, S1's prompt uses its stats (entries, max depth) instead of the heading outline's, and the decision is recorded. Chapters are not changed by this plan; the split stays heading-authoritative.
- A provider failure degrades to the heading outline with a recorded decision, and chapter naming still produces `chapter-names.yaml` with no page dependency.

## Non-Goals

- Summaries or document rollup (WI18).
- Acceptance or claims mode (WI20).
- Replacing `outline.yaml` with an AI outline or changing its resume validation.
- Changing S1's classification logic or the split policy for non-flat sources.
- New AI prompts if the existing reconstruction prompt can be reused with section labels.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S0/S1/S3, Workdir Layout).
- Skill Selection Basis: no session skill governs outline reconstruction; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests use `fakeProviders` and the committed corpus fixtures; OOXML cases stay `OFFICE_REAL_STACK=1` gated.
- Verification command binding for the frontmatter keys:
  - `structure-test` = `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No model endpoint, Java, nop-cli or network for the default suite.

## Phase 1 — Flat-source contract

Targets: `tools/ingest-pipeline/src/core/structure-reconstruct.mjs`, `tools/ingest-pipeline/src/core/conversion-workdir.mjs`, `tools/ingest-pipeline/src/core/stages/s1-classify.mjs`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/config.default.yaml`
Skill: none

- [x] Decision: family exclusion comes first - spreadsheet and presentation sources are never flat. For the prose family (docx, doc, odt, rtf, md) a source is flat when its heading outline has fewer than `pipeline.structure.flat-min-entries` entries (default 3, added to `config.default.yaml`).
- [x] Decision: reconstruction samples the first `reconstruct-first-pages * reconstruct-page-chars` characters of `conversion/full.md` as `--- section N ---` labelled blocks, reusing the two existing config keys and the existing `s0-outline-reconstruct` prompt (its `front_pages` variable receives the labelled sections).
- [x] Decision: `validateReconstructedEntries(raw, {pageMode, pageCount})` is parameterized: `pageMode: 'pdf'` keeps today's page clamp/sort using `pageCount` (the S0 call site passes `doc.numPages`); `pageMode: 'none'` keeps document order, drops no entry for a missing page, sets `page: null`, clamps depth 1-6 and dedupes. The reused prompt has a `page_hint` variable passed by both call sites (PDF: "page numbers are authoritative; order by page"; markdown: "no page numbers; list sections in document order"), and the prompt's page-specific sentences are made conditional on it; `s0-outline-reconstruct.md` is a Phase 2 target.
- [x] Decision: `pipeline.structure.source` gates markdown reconstruction - `outline` never reconstructs, `toc-regex` never reconstructs (it has no markdown meaning), `auto`/`ai-reconstruct` reconstruct when flat; the enum is total. An existing `outline.ai.yaml` that is unparseable or fails the schema check (entries array, stats object) is quarantined as `outline.ai.yaml.invalid` in the workdir root (documented in Workdir Layout) with a decision reason before S1 runs, so S1 always reads a valid file or none (a test proves S1 still runs after a corrupt file).
- [x] Decision: the AI outline is written to `outline.ai.yaml` (same schema, `outline-source: ai-reconstruct-markdown`, `source` = input basename, `total-pages: 0`, `page-model: none`, `stats.unresolved-pages` = entry count); `OUTLINE_AI_SOURCES` is added to `conversion-workdir.mjs`'s frozen source list and its test. `outline.yaml` stays heading-canonical, so resume validation and S4's regeneration are untouched.
- [x] Decision: S1 reads `outline.ai.yaml` when it exists and uses its stats (entries, max depth, unresolved) in the classification prompt; the decision record names the outline source used. This is the named-outline consumer, and `s1-classify.mjs` is a target.
- [x] Decision: the reconstruction runs after the source is materialized (the md identity branch has no `materializeConversion`, so the insertion point is after both branches) and only when the effective `until` reaches S1. `until` is passed as a `prepareSource(ctx, {converters, until})` option (not a ctx field), and `until === null` counts as reaching S1 for a default run. The prepared/resume path also reconstructs when the source is flat, `outline.ai.yaml` is absent and the effective until reaches S1 - a `--until S0` run makes no model call, but a later `--resume --until S3` cannot skip it.
- [x] Decision: reconstruction runs **before** the stage plan is written. If a run is killed during the model call, the next run finds canonical artifacts with S0 still pending: it re-validates them and continues (never `existing-workdir`), because the refuse rule applies only when S0 is already done.
- [x] Decision: degradation is total - a provider error, an empty answer (`entries: []`), a malformed answer or an unreadable existing `outline.ai.yaml` all leave the heading outline in charge, write `decisions/structure-reconstruct.yaml` with the reason, and never write an empty AI outline.
- [x] Proof: the contract constants (`FLAT_MIN_ENTRIES`, `RECONSTRUCT_OUTLINE_SOURCE`, `OUTLINE_AI_SOURCES`) are asserted by Phase 2-3 tests.

Exit Criteria:

- [x] Every family has one flat/not-flat rule, with the exclusion stated first.
- [x] The AI outline has a real consumer and cannot break resume.

## Phase 2 — Shared reconstruction and markdown sampling

Targets: `tools/ingest-pipeline/src/core/structure-reconstruct.mjs`, `tools/ingest-pipeline/src/core/stages/s0-structure-source.mjs`, `tools/ingest-pipeline/prompts/s0-outline-reconstruct.md`, `tools/ingest-pipeline/tests/structure-reconstruct.test.mjs`
Skill: none

- [x] Fix: extract S0's `frontPagesText`/`validateReconstructedEntries` into the shared module without changing S0's PDF behavior; the existing S0 suites stay green.
- [x] Add: `markdownSectionsText(text, {sections, charsPerSection})`, `isFlatSource({format, entries, config})` and `reconstructOutlineFromMarkdown({ ctx, md })` returning `{entries, source, reason}`.
- [x] Add: tests for flat detection per family (exclusion first), a valid page-less reconstruction, malformed and empty answers, a provider error, duplicate/over-deep entries, and a non-flat control.
- [x] Proof: `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs tools/ingest-pipeline/tests/stages-s0.test.mjs tools/ingest-pipeline/tests/stages-s0-auto.test.mjs` exit 0.

Exit Criteria:

- [x] S0's PDF behavior is unchanged.
- [x] No AI reconstruction result can carry a page number.

## Phase 3 — Adapter integration and S1 outline consumption

Targets: `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/src/core/stages/s1-classify.mjs`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/tests/source-adapter.test.mjs`, `tools/ingest-pipeline/tests/stages-source-adapter.test.mjs`, `tools/ingest-pipeline/tests/stages-s1.test.mjs`, `tools/ingest-pipeline/tests/stages-s3-native.test.mjs`, `tools/ingest-pipeline/tests/conversion-workdir.test.mjs`
Skill: none

- [x] Fix: `prepareSource` (both the fresh branch and the prepared/resume branch) runs the reconstruction after materialization (or after the md identity write) when flat, `outline.ai.yaml` is absent and the effective until reaches S1; it writes `outline.ai.yaml` and the decision, and proceeds on failure.
- [x] Fix: S1 uses the AI outline's stats when the file exists and records the source in its decision; a test asserts the prompt variables change.
- [x] Fix: the markdown row in `stages-source-adapter.test.mjs` whose comment says "no S4/S5 provider (vision/summarizer) is reached" is corrected, because the adapter now calls the summarizer on flat rows.
- [x] Add: the S3 naming test is labelled a regression of the existing native namer coverage (`stages-s3-native.test.mjs:224`), extended to assert null-page sidecars and `chapter-names.yaml` for a flat source.
- [x] Add: adapter tests with a fake summarizer (fresh and resume paths), a `--until S0` no-call case, and a non-flat control; `makeEnv` is extended with `complete`/`promptsDir`/`decision` (cli.mjs already provides them).
- [x] Proof: `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs tools/ingest-pipeline/tests/stages-s1.test.mjs tools/ingest-pipeline/tests/stages-s3-native.test.mjs tools/ingest-pipeline/tests/conversion-workdir.test.mjs` exit 0.

Exit Criteria:

- [x] A flat prose source gains an AI outline consumed by S1, and a resume cannot skip it.
- [x] A spreadsheet/presentation source is never reconstructed.

## Phase 4 — Corpus run, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/structure-corpus.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: a per-fixture expected table `{flat, outlineSource, chapters}` derived from the fixture's real heading count, family and naming mode (`pipeline.naming.mode` pinned), with OOXML rows gated and html refused; assert every row exactly.
- [x] Add: owner doc S0/S1 update with the flat rule, markdown sampling, the page-less validator mode, `outline.ai.yaml` (and its `.invalid` quarantine) in the Workdir Layout and the S1 stats consumption (not S3). It states explicitly that the split stays heading-authoritative in WI17 and that the S1 consumer changes three prompt numbers only.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs tools/ingest-pipeline/tests/structure-corpus.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Every committed format has a recorded flat decision and outcome.
- [x] The owner doc is the structure-reconstruction authority.

## Execution
- Executor: executor-wi17

## Draft Review Record
- dispatch review #review-run20261223-wi17-1-3d9a7e51 to reviewer-wi17
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi17-1-3d9a7e51
- dispatch review #review-run20261223-wi17-2-a6c2e940 to reviewer-wi17
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi17-2-a6c2e940
- dispatch review #review-run20261223-wi17-3-f0b8d516 to reviewer-wi17
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi17-3-f0b8d516
- dispatch review #review-run20261223-wi17-4-7e5c1b02 to reviewer-wi17
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi17-4-7e5c1b02

## Verification

- pass structure-test e8dd8d18-94c8-40a3-8027-3d8abc9d6b15 exit=0 payload=31dc0bf37236b1be884539557d53aa06814aa183d4a76dfadc57ebe486676a46
- pass package-test e8dd8d18-94c8-40a3-8027-3d8abc9d6b15 exit=0 payload=31dc0bf37236b1be884539557d53aa06814aa183d4a76dfadc57ebe486676a46
- pass docs e8dd8d18-94c8-40a3-8027-3d8abc9d6b15 exit=0 payload=31dc0bf37236b1be884539557d53aa06814aa183d4a76dfadc57ebe486676a46
- payload 31dc0bf37236b1be884539557d53aa06814aa183d4a76dfadc57ebe486676a46 base=c49daa975e04baa23ed796dbf1bdda8df085cd5c paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1120-wi17-flat-structure-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/config.default.yaml","tools/ingest-pipeline/prompts/s0-outline-reconstruct.md","tools/ingest-pipeline/src/core/conversion-workdir.mjs","tools/ingest-pipeline/src/core/source-adapter.mjs","tools/ingest-pipeline/src/core/stages/s0-structure-source.mjs","tools/ingest-pipeline/src/core/stages/s1-classify.mjs","tools/ingest-pipeline/src/core/structure-reconstruct.mjs","tools/ingest-pipeline/tests/conversion-workdir.test.mjs","tools/ingest-pipeline/tests/source-adapter.test.mjs","tools/ingest-pipeline/tests/stages-s0-auto.test.mjs","tools/ingest-pipeline/tests/stages-s1.test.mjs","tools/ingest-pipeline/tests/stages-s3-native.test.mjs","tools/ingest-pipeline/tests/stages-source-adapter.test.mjs","tools/ingest-pipeline/tests/structure-corpus.test.mjs","tools/ingest-pipeline/tests/structure-reconstruct.test.mjs"]
- evidence structure-test: `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs` -> 15 tests, 15 pass, 0 fail, 0 skipped (contract constants, family exclusion before counting, total structure-source enum, until gate, section sampling window, both validator page modes, page-less reconstruction, duplicate/over-deep clamp, malformed/empty/provider-error degradation, outline.ai.yaml keep/quarantine/reconstruct gates).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 601 tests, 583 pass, 0 fail, 18 skipped (the pre-existing `OFFICE_REAL_STACK`/corpus gates plus the 3 scoped OOXML structure-corpus rows; baseline 563 tests / 548 pass / 15 skipped grew by 38 tests and 3 scoped skips).
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no configured syntax-pattern findings) and the non-blocking garbled heuristic; exit 0.
- evidence Phase 2 proof: `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs tools/ingest-pipeline/tests/stages-s0.test.mjs tools/ingest-pipeline/tests/stages-s0-auto.test.mjs` -> 22 tests, 22 pass, 0 fail, 0 skipped.
- evidence Phase 3 proof: `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs tools/ingest-pipeline/tests/stages-s1.test.mjs tools/ingest-pipeline/tests/stages-s3-native.test.mjs tools/ingest-pipeline/tests/conversion-workdir.test.mjs` -> 71 tests, 71 pass, 0 fail, 0 skipped.
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/structure-reconstruct.test.mjs tools/ingest-pipeline/tests/structure-corpus.test.mjs` -> 28 tests, 25 pass, 0 fail, 3 skipped.
- evidence structure-corpus rows: `doc/47304` and `rtf/tracked-changes` are flat and consume `ai-reconstruct-markdown`; `md/custom-dsl`, `xls/48325`, `ppt/text-shapes`, `odt/character-styles` (2 chapters), `ods/test-spreadsheet` (9) and `odp/test-presentation` (9) are not flat and consume `markdown-headings`; `html/flex-layout` is refused `unsupported-format`; the gated `docx/requirements` (8 chapters), `pptx/crop-to-0` (4) and `xlsx/nop-file-orm` (5) rows were derived once with `OFFICE_REAL_STACK=1` and are skipped by default.
- evidence crash window: a run killed after materialization (canonical artifacts present, S0 pending, source-format unset) re-validates and continues without reconverting; a partial workdir is still refused `existing-workdir` and a mismatched one `resume-mismatch`.
- evidence S1 consumer: a valid `outline.ai.yaml` changes the three prompt numbers (7 entries / depth 2 / 7 unresolved vs the heading outline's 42) while `total_pages` stays outline.yaml's 100, `classify.yaml` records `outline-consumed: {file: outline.ai.yaml, source: ai-reconstruct-markdown}`, and a corrupt file falls back to the heading outline with a logged reason.

## Closure
- dispatch audit #audit-run20261223-wi17-1-4f6b2d90 to auditor-wi17
- accepted #audit-run20261223-wi17-1-4f6b2d90: 4 phases / one surface verified; structure-test 15/15, structure-corpus 13/13 (the three OOXML rows re-run here with OFFICE_REAL_STACK=1), package-test 601 tests / 583 pass / 0 fail / 18 skipped, check:docs exit 0; PDF-mode validator and existing S0 suites unchanged; S1 consumed the AI stats (7 entries / depth 2 / 7 unresolved) while total-pages stayed outline.yaml's 100; a corrupt outline.ai.yaml still let S1 run; roadmap WI17 unticked, no commit, shared daily log excluded; sole non-blocking finding is the stale existing-workdir sentence in the owner doc. ownership=whole-files payload=31dc0bf37236b1be884539557d53aa06814aa183d4a76dfadc57ebe486676a46

## Deferred But Adjudicated

### Reconstruction quality benchmark

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the plan proves the flow and its degradation, not outline accuracy against a labelled set; that needs a benchmark corpus.
- Successor Required: `no` (reopening trigger: a labelled outline benchmark exists)
