---
status: active
mission: multi-format-document-pipeline
work-item: M3-WI18
verify: [summary-test, package-test, docs]
---

# multi-format-wi18-summaries Office-aware S5 summaries and document rollup

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M3-WI18; S5 authority `docs/architecture/ingest-pipeline.md`; canonical metadata `docs/plans/multi-format-document-pipeline/2026-12-23-0300-wi6-canonical-output-plan.md`.
> Related: WI19 validates retrieval; WI20 owns acceptance.

## Current Baseline

- WI9-WI17 are delivered: for a non-PDF source S5 builds its document-summary first block from `conversion/full.md` sections (not a PDF), and per-chapter AI summaries already exist. `stages-nonpdf.test.mjs:369` proves a non-PDF input makes `loadPdf` throw.
- The chapter sidecar and `document.yaml` carry no source format, converter or asset summary from `conversion/meta.yaml`/`assets/manifest.yaml`, and `summary.md` has no Office metadata.
- Every S5 call is an AI call; there is no explicit intelligence profile switch and `run.intelligence` does not exist in `config.default.yaml`.

## Goals

- An explicit intelligence profile (`run.intelligence: full|mechanical`) honored by S5: mechanical mode writes extractive summaries and still produces `document.yaml`/`summary.md`, recording the reason.
- Office metadata in the chapter sidecars, `document.yaml` and `summary.md`, read from the canonical workdir without opening a PDF (WI18 only adds this metadata; the per-chapter summaries are WI9's).
- The no-PDF guarantee reuses the existing loadPdf-throws proof rather than a module mock.

## Non-Goals

- Changing S1/S4/naming/reconstruction behavior (the switch is honored by S5 in this plan).
- Retrieval indexing or acceptance (WI19/WI20).
- New summary prompts beyond an Office-aware user-data addition.
- The service or packaging (WI10/WI11).

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages: S5, Workdir Layout).
- Skill Selection Basis: no session skill governs summary generation; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline tests with `fakeProviders`; OOXML cases stay `OFFICE_REAL_STACK=1` gated.
- Verification command binding for the frontmatter keys:
  - `summary-test` = `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No model endpoint, Java, nop-cli or network for the default suite; `node --test` runs without `--experimental-test-module-mocks`.

## Phase 1 — Intelligence profile and rollup contract

Targets: `tools/ingest-pipeline/src/core/stages/s5-summaries.mjs`, `tools/ingest-pipeline/config.default.yaml`
Skill: none

- [x] Decision: `run.intelligence` is `full` (default) or `mechanical`; S5 reads it and in mechanical mode writes an extractive chapter summary (first 3 non-heading sentences, each at most 300 chars, total at most 1200) with sidecar `ai-status: mechanical` and `reason: intelligence-profile-mechanical`, making no model call. The PDF path gets the same mechanical fallback.
- [x] Decision: `summary.md` keeps the `# Document Summary` / `## Overview` contract in both modes (S5's own quality gate at `s5-summaries.mjs:241-247` and the existing e2e assertion are the dependents; S6 reads neither); mechanical mode extracts its overview from the joined chapter summaries (the same input as the full document summary, so the two stay comparable) and appends `## Source Document` immediately before `## Chapter Summaries`.
- [x] Decision: metadata fields are exact - chapter sidecar `source.format: string`, `source.converter: {engine, version}|null`, `source.assets: int|null`, `reason: string|null` (null in full mode); `document.yaml` `source-format: string`, `converter: {engine, version}|null`, `assets: {count: int|null}`, `ai-status: summarized|mechanical` (the same vocabulary as the sidecar), `reason: string|null`. Absent values are explicit `null`, never omitted.
- [x] Decision: S5 reads only `converter` from `conversion/meta.yaml` (format comes from `ctx.sourceFormat`; the summary already deep-equals `manifest.summary` and has no consumer here), uses `CONVERSION_WORKDIR_LAYOUT` constants instead of literal paths, and performs these reads only when `isNonPdfFormat(ctx.sourceFormat)` - a PDF run records no null-note metadata.
- [x] Decision: a missing or malformed `meta.yaml`/`manifest.yaml` records nulls plus a note and never fails S5.
- [x] Decision: upgrade is one-way - full mode overwrites a `mechanical` chapter summary, mechanical mode never overwrites a `summarized` summary (`s5-summaries.mjs:117` currently skips any mechanical entry, which would make the upgrade impossible).
- [x] Decision: the no-PDF proof stays the existing `loadPdf`-throws assertion (`stages-nonpdf.test.mjs:369`); no module mock is introduced.
- [x] Decision: call counts are exact and counted as **chat-completion requests** (the classifier's `/v1/systemone` calls are counted separately and not folded in) - mechanical mode: zero S5 provider calls; full mode: the e2e config sets `trivial-max-chars: 0`, so the count is exactly `1 + <chapter count>`, with the fixture's chapter count pinned in the test.
- [x] Proof: the constants (`INTELLIGENCE_MODES`, `MECHANICAL_REASON`) are asserted by Phase 2 tests.

Exit Criteria:

- [x] Both profile values are reachable and distinguishable in artifacts.
- [x] No metadata field can make S5 fail.

## Phase 2 — S5 implementation and tests

Targets: `tools/ingest-pipeline/src/core/stages/s5-summaries.mjs`, `tools/ingest-pipeline/prompts/s5-doc-summary.md`, `tools/ingest-pipeline/tests/stages-nonpdf.test.mjs`
Skill: none

- [x] Add: the profile branch with the mechanical extractor, the metadata reader and the sidecar/document/summary writers.
- [x] Add: the Office variables to `s5-doc-summary.md` user-data (`source_format`, `converter_engine`, `converter_version`, `asset_count`) and assert the rendered `userData` carries them (the prompt template is a target because `renderSegments` only substitutes variables present in it).
- [x] Add: tests in the existing `stages-nonpdf.test.mjs` for full mode with metadata, mechanical mode (no provider call), missing/malformed metadata (nulls + note), the upgrade rule (mechanical then full), and the existing non-PDF loadPdf proof staying green.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` exit 0.

Exit Criteria:

- [x] Mechanical mode makes zero provider calls.
- [x] Metadata appears in the sidecar, `document.yaml` and `summary.md`, and reaches the prompt.

## Phase 3 — CLI end-to-end

Targets: `tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs`
Skill: none

- [x] Add: the full-mode run asserts the Office metadata in `document.yaml`, `summary.md` and a chapter sidecar, plus the exact fake-server call count.
- [x] Add: the mechanical run uses a **separate fresh output directory** (not a resume of the full workdir) and a fresh fake server (or a reset request log), asserting extractive content, `ai-status: mechanical`, the reason, and zero chat-completion requests. The upgrade is proved in the Phase 2 unit test, not by a third CLI run (S5 would be skipped as done).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit 0.

Exit Criteria:

- [x] The fake server observes the exact per-profile call counts.
- [x] The rollup exists for both profiles and the upgrade is proved.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc S5 update with the profile switch, the Office metadata and the rollup fields.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc is the S5 profile authority.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi18

## Draft Review Record
- dispatch review #review-run20261223-wi18-1-0c8f4b26 to reviewer-wi18
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi18-1-0c8f4b26
- dispatch review #review-run20261223-wi18-2-5d3e8a17 to reviewer-wi18
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi18-2-5d3e8a17
- dispatch review #review-run20261223-wi18-3-7f1b6e29 to reviewer-wi18
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi18-3-7f1b6e29

## Verification

- pass summary-test 10790636-7c5c-48e3-8e68-41d6b25a7c49 exit=0 payload=a64067ae5b34aa7aa675d81deb40dd87c08702c3c99a0a176dbe40db17bc7642
- pass package-test 10790636-7c5c-48e3-8e68-41d6b25a7c49 exit=0 payload=a64067ae5b34aa7aa675d81deb40dd87c08702c3c99a0a176dbe40db17bc7642
- pass docs 10790636-7c5c-48e3-8e68-41d6b25a7c49 exit=0 payload=a64067ae5b34aa7aa675d81deb40dd87c08702c3c99a0a176dbe40db17bc7642
- payload a64067ae5b34aa7aa675d81deb40dd87c08702c3c99a0a176dbe40db17bc7642 base=e7a651fd60bb05498799f5b3796e89bacdc825a6 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1150-wi18-summaries-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/config.default.yaml","tools/ingest-pipeline/prompts/s5-doc-summary.md","tools/ingest-pipeline/src/core/stages/s5-summaries.mjs","tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs","tools/ingest-pipeline/tests/stages-nonpdf.test.mjs"]
- evidence summary-test: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` -> 19 tests, 19 pass, 0 fail, 0 skipped (17 unit + 2 e2e).
- evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 610 tests, 592 pass, 0 fail, 18 skipped (the pre-existing `OFFICE_REAL_STACK`/corpus gates; baseline 601 tests / 583 pass / 18 skipped grew by 9 tests).
- evidence docs: `npm run check:docs` -> doc references (90 active docs), timeliness (76 docs, no configured syntax-pattern findings) and the non-blocking garbled heuristic; exit 0.
- evidence Phase 2 proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs` -> 17 tests, 17 pass, 0 fail, 0 skipped. Full mode records sidecar `source {pages: [1,2], sha256, format: docx, converter {engine: fake, version: "1"}, assets: 2}` and `reason: null`, `document.yaml {source-format: docx, converter, assets: {count: 2}, ai-status: summarized, reason: null}`, `## Source Document` in `summary.md` before `## Chapter Summaries`, and `Source format`/`Converter engine`/`Converter version`/`Asset count` in the rendered doc `userData`. Mechanical mode makes zero provider calls with exact first-three-sentence extraction. Missing/malformed files record nulls plus two logged notes and S5 still succeeds. The upgrade is one-way: mechanical -> full = 2 calls and `summarized`; full -> mechanical = still 2 calls and the sidecar untouched. The PDF mechanical fallback runs with a nonexistent PDF path and adds no null metadata. `loadPdf` rejects the non-PDF input (no module mock).
- evidence Phase 3 proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` -> 2 tests, 2 pass, 0 fail, 0 skipped, with a fresh output dir and a fresh fake server per run. The `.doc` fixture chapter count is pinned at 1. Full mode: 2 chat-completion requests (exactly `1 + 1`), 1 `/v1/systemone` request counted separately, Office metadata in `document.yaml`/`summary.md`/the chapter sidecar and in the prompt. Mechanical mode: 0 chat-completion requests, 1 classifier request, extractive sentences found in the chapter body, `ai-status: mechanical` plus the reason in the sidecar and `document.yaml`, rollup for both profiles. `pipeline.structure.source: outline` isolates S0's AI outline reconstruction from the S5 count.
- evidence Phase 4 proof: `node --test tools/ingest-pipeline/tests/stages-nonpdf.test.mjs tools/ingest-pipeline/tests/stages-nonpdf-e2e.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.
- evidence call counts per profile: full = 1 + chapter count chat-completion requests (fixture: 2), classifier calls separate; mechanical = 0 chat-completion requests (classifier still 1).

## Closure
- dispatch audit #audit-run20261223-wi18-1-3b5e7c14 to auditor-wi18
- accepted #audit-run20261223-wi18-1-3b5e7c14: 4 phases / one S5 result surface verified; summary-test 19/19, package-test 610 tests / 592 pass / 0 fail / 18 skipped, check:docs exit 0; mechanical profile = 0 chat-completion calls (unit + whole-run e2e with fresh output dir/server), one-way upgrade proved, Office metadata/null-note fields exact and prompt-rendered, PDF path unchanged; owner doc §S5 accurate; draft review accepted (iteration 3); roadmap WI18 unticked, no commit, shared daily log excluded; 2 non-blocking findings (resume reason backfill, overview sentence budget). ownership=whole-files payload=a64067ae5b34aa7aa675d81deb40dd87c08702c3c99a0a176dbe40db17bc7642

## Deferred But Adjudicated

### Extending the intelligence profile to S1/S4/naming

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan introduces the switch and honors it in S5; extending it to earlier AI stages changes their delivered behavior and needs its own plan.
- Successor Required: `no` (reopening trigger: a deterministic end-to-end profile is required)
