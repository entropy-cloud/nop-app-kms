---
status: active
mission: multi-format-document-pipeline
work-item: M1-WI8
verify: [split-test, package-test, docs]
---

# multi-format-wi8-page-less-s3 Page-less S3 split mode

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M1-WI8; source adapter contract `docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md`; split authority `docs/architecture/ingest-pipeline.md`.
> Related: WI7 marks S0-S2 done for non-PDF sources; WI9 adapts S1/S4/S5.

## Current Baseline

- WI7 is delivered (`3d64d5f`): a non-PDF source is converted into `conversion/full.md` + `outline.yaml` and S0-S2 are pinned done/skipped; `--until` is capped at S2.
- `S3-split` (`src/core/stages/s3-split.mjs`) always runs `stripMineruHeadings`, writes `split/full-stripped.md`, and calls `split-chapters.mjs` with `--headingize` and (when outline entries exist) `--outline`. It was designed for MinerU output with page anchors.
- Native Office markdown already carries reliable headings; stripping them and re-inserting only through page anchors would lose structure (the hazard recorded in the WI6/WI7 analysis).
- `writeChapterSidecars` sets `source.pages` to null when a chapter has no page range, which is the wanted behavior for page-less sources but is not pinned by a test.

## Goals

- S3 detects a markdown-native source and treats its headings as the authority: no MinerU heading stripping, no headingize, no outline-driven re-insertion.
- A per-format split policy (prose headings, spreadsheet sheets, presentation slides) and sidecars with `source.pages: null`.
- The PDF path is byte-identical: the native branch returns before any existing logic, and the existing S3-S6 suites stay green.

## Non-Goals

- S4/S5 behavior for non-PDF sources (WI9).
- Service intake or packaging (WI10/WI11).
- Image classification or Mermaid (WI12+).
- Changing `split-chapters.mjs` semantics or the PDF headingize flow.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Workdir Layout).
- Skill Selection Basis: no session skill governs chapter splitting; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline suite: the legacy doc fixture and a markdown fixture; the OOXML cases are gated by `OFFICE_REAL_STACK=1`.
- Verification command binding for the frontmatter keys:
  - `split-test` = `node --test tools/ingest-pipeline/tests/stages-s3-native.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No model endpoint, port or secret; the proof stops at S3.

## Phase 1 — Native-mode contract

Targets: `tools/ingest-pipeline/src/core/stages/s3-split.mjs`
Skill: none

- [x] Decision: native mode is selected from `state.yaml` (`source-format` present and in the recognized non-PDF set), never from the file extension or the presence of anchors; a PDF state always takes the existing path (PDF wins over every other rule), and a value that is neither `pdf` nor in the recognized non-PDF set refuses `source-format-invalid`. One exported family map (`FORMAT_FAMILY` in `source-adapter.mjs`) is the single owner: spreadsheet (`xlsx`, `xls`, `ods`), presentation (`pptx`, `odp`, `ppt`), prose (`docx`, `doc`, `odt`, `rtf`, `md`).
- [x] Decision: the split policy is `--level 1` for spreadsheet, `--level 2` for presentation, and `--max-level <pipeline.split.max-level>` for prose. Precedence is pinned: native prose ignores the global `pipeline.split.level`/`levels` (they were tuned for the PDF headingize path) and honors only an explicit `pipeline.split.target-overrides.<target>`; `max-lines`/`max-bytes` apply to every family.
- [x] Decision: native mode reads `conversion/full.md`, writes `split/chapters/` + `split/index.md`, passes `--names` when naming is enabled, and never writes `split/full-stripped.md` nor passes `--headingize`/`--outline`.
- [x] Decision: chapter sidecars carry `source.pages: null` for every chapter. A native source may still contain `<a id="pdf-page-N">` anchors (md identity copies the input); native mode ignores them for sidecar pages rather than reporting a page range. Chapter naming keeps its two-pass behavior (`chapter-names.yaml`).
- [x] Proof: the contract constants (`NATIVE_SPLIT_POLICY`, `nativeSplitArgs(...)`) are exported; their assertions land in Phase 2 because the module tests do not exist yet.

Exit Criteria:

- [x] Every family has one recorded policy.
- [x] The PDF trigger is a state check, not a heuristic.

## Phase 2 — Implementation and stage tests

Targets: `tools/ingest-pipeline/src/core/stages/s3-split.mjs`, `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/tests/source-adapter.test.mjs`, `tools/ingest-pipeline/tests/stages-s3-native.test.mjs`
Skill: none

- [x] Fix: raise the non-PDF `--until` cap from S2 to S3 at its real enforcement point - `cli.mjs` currently hardcodes `'S2-convert'` - by using the exported `SOURCE_UNTIL_CAP` (now `S3-split`) from `source-adapter.mjs`; update its test, the WI7 e2e `assertStagePlan` (currently asserts S3 pending), and the owner-doc CLI Contract + Invariants lines (Phase 4 names them). S4/S5 stay beyond the cap until WI9.
- [x] Add: a native branch at the top of `run(ctx)` (`runMarkdownNative`) that returns before stripping; reuse `ensureChapterNames`, `execSplit`'s option assembly (factored so both modes share it) and `writeChapterSidecars`.
- [x] Add: the empty-document contract - a `conversion/full.md` that is empty after `trim()` (whitespace-only counts) fails with `SourceSplitError('empty-source')` before invoking split-chapters (today split-chapters would emit one `(preamble)` chapter); a heading-less but non-empty source still splits into line chunks (the `.doc` e2e proves it).
- [x] Add: stage tests on a small native mini fixture whose state is built by `initialState` + `writeState` (never hand-written, because `readState` validates every stage entry) and a deliberately malformed `outline.yaml`: prose multi-level headings split at `--max-level` regardless of the global `level`, a `pipeline.split.target-overrides.<target>.level` case actually changes the cut, spreadsheet headings split at level 1, slide headings split at level 2, empty markdown fails with `empty-source`, `writeChapterSidecars(ctx, {pages: false})` yields null pages even when the source contains page anchors while the PDF path still records its page range, unknown `source-format` refuses with `source-format-invalid`, and a fake-provider namer with a pinned reply produces `chapter-names.yaml`.
- [x] Add: export a pure `splitArgsFor({mode, format, outlineEntries, names, split})` arg builder and assert both modes: PDF keeps `--headingize`, `--outline`, `full-stripped.md`; native has neither and carries the family level flags. `SourceSplitError` is exported from `s3-split.mjs` so tests import the same class. `stages-s3-s6.test.mjs` and `stages-s4.test.mjs` stay green.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s3-native.test.mjs` exit 0.

Exit Criteria:

- [x] Native mode and PDF mode are both proved: the native branch neither writes `split/full-stripped.md` nor reads `outline.yaml`, and a second native run reproduces the same chapter files.
- [x] An empty native document fails with a recorded reason.

## Phase 3 — CLI end-to-end

Targets: `tools/ingest-pipeline/tests/stages-source-adapter.test.mjs`
Skill: none

- [x] Add: extend the WI7 e2e from `--until S2` to `--until S3` for the legacy doc fixture and the markdown fixture, running with `pipeline.naming.enabled: false` for every row (xlsx sheet names are non-ASCII too) and asserting `chapter-names.yaml` is absent with no naming log line (the namer is never reached; no recording server is needed), asserting `split/chapters/` exists, every sidecar has `pages: null`, `split/full-stripped.md` is absent, S3 is done and S4 pending. `assertStagePlan` takes the expected S3 status so the `--until S2` docx/resume rows still assert pending, and the cap log text changes from "capping at S2 until WI8" to "capping at S3 until WI9".
- [x] Add: the xlsx/pptx cases (env-gated, mixed-level fixtures) assert level-1 sheet chapters and level-2 slide chapters, and `nativeSplitArgs()` is asserted per family.
- [x] Add: an html input still exits 3 before S3, and `git diff --exit-code -- tools/ingest-pipeline/tests/stages-s3-s6.test.mjs` proves the PDF suite was not edited.
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` exit 0 with the OOXML cases skipped when gated; `git diff --exit-code -- tools/ingest-pipeline/tests/stages-s3-s6.test.mjs` exit 0.

Exit Criteria:

- [x] A non-PDF document reaches S3 with chapters and null-page sidecars.
- [x] The PDF e2e is unchanged (`git diff --exit-code` on its suite).

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc Stages/Workdir update with native mode, the family policy, sidecar pages semantics and the artifacts; explicitly rewrite the Invariants line that says every conversion path must pass through headingize so it distinguishes the PDF headingize path from native heading authority, and update the CLI Contract cap line.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-s3-native.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc distinguishes PDF and native S3 modes.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi8

## Draft Review Record
- dispatch review #review-run20261223-wi8-1-3c7d5a94 to reviewer-wi8
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi8-1-3c7d5a94
- dispatch review #review-run20261223-wi8-2-9b4e1f76 to reviewer-wi8
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi8-2-9b4e1f76
- dispatch review #review-run20261223-wi8-3-6f0a2d58 to reviewer-wi8
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi8-3-6f0a2d58

## Verification

- pass split-test 2026-12-23-wi8-split-test exit=0 payload=bafe07df3462790333b05482bcd57fc0b737eedb0f6b1d556baaff0dd9b31d97
- pass package-test 2026-12-23-wi8-package-test exit=0 payload=bafe07df3462790333b05482bcd57fc0b737eedb0f6b1d556baaff0dd9b31d97
- pass docs 2026-12-23-wi8-docs exit=0 payload=bafe07df3462790333b05482bcd57fc0b737eedb0f6b1d556baaff0dd9b31d97
- payload bafe07df3462790333b05482bcd57fc0b737eedb0f6b1d556baaff0dd9b31d97 base=ee8a2cf132f9f267127b612096b2d38c2ea44a72 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0410-wi8-page-less-s3-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/src/core/source-adapter.mjs","tools/ingest-pipeline/src/core/stages/s3-split.mjs","tools/ingest-pipeline/tests/source-adapter.test.mjs","tools/ingest-pipeline/tests/stages-s3-native.test.mjs","tools/ingest-pipeline/tests/stages-source-adapter.test.mjs"]
- Evidence split-test: `node --test tools/ingest-pipeline/tests/stages-s3-native.test.mjs` -> 11 tests / 11 pass / 0 fail / 0 skipped. Covers state-driven native selection (source-format), PDF-wins, source-format-invalid refusal, prose `--max-level` ignoring the global level, target-override level actually changing the cut, spreadsheet level-1 and presentation level-2 chapters, empty/whitespace source -> `empty-source` with no split dir, sidecar pages null with anchors present vs the PDF range, determinism and no full-stripped.md, a malformed outline.yaml that is never read, `splitArgsFor` for both modes, `nativeSplitArgs` per family, and the fake-namer two-pass `chapter-names.yaml`.
- Evidence e2e: `node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` -> 9 tests / 6 pass / 0 fail / 3 skipped (docx/xlsx/pptx gated). The legacy .doc and md rows run with `--until S3` (md unqualified) and `pipeline.naming.enabled: false`: S3 done, S4 pending, split/chapters + index.md present, every sidecar pages null, no full-stripped.md, no chapter-names.yaml and no naming log line, MinerU sentinel absent; the md row asserts the "capping at S3 until WI9" text; --until S2 docx/resume rows still assert S3 pending; html still exits 3 before S3.
- Evidence e2e real stack: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` -> 9 tests / 9 pass / 0 fail / 0 skipped; xlsx splits one level-1 chapter per sheet and pptx one level-2 chapter per slide (every converted outline entry is its own chapter), both with naming disabled.
- Evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 362 tests / 354 pass / 0 fail / 8 skipped. Baseline was 347/341/6: +15 tests (11 native stage, 1 format-family, 2 gated xlsx/pptx e2e, 1 native policy e2e) and +2 gated skips.
- Evidence docs: `npm run check:docs` -> exit 0 (check-doc-references 88 active docs with no failures; check-doc-timeliness 76 docs with no configured-pattern findings; the garbled-text scan reports its 4 pre-existing likely candidates as a non-blocking heuristic).
- Evidence PDF regression: `node --test tools/ingest-pipeline/tests/stages-s3-s6.test.mjs tools/ingest-pipeline/tests/stages-s4.test.mjs` stays green and `git diff --exit-code -- tools/ingest-pipeline/tests/stages-s3-s6.test.mjs` exits 0 (the PDF suite was not edited).
- Note: verification scope is the ingest-pipeline package plus the documentation checks; the real-stack rows are recorded separately because the default suite must not need nop-cli, Java or the network. The xlsx/pptx corpus fixtures are level-uniform per family (sheets level 1, slides level 2); the family policy itself is asserted directly through `nativeSplitArgs`.

## Closure
- dispatch audit #audit-run20261223-wi8-1-8e1c4a67 to auditor-wi8
- accepted #audit-run20261223-wi8-1-8e1c4a67: independently reran native 11/11, e2e 6+3 gated (9/9 real stack), package 362/354/8 skipped, docs exit 0, PDF suite unedited; trigger/policy/artifacts/sidecars/cap/empty-source/naming all verified from the tree; roadmap WI8 unticked, no commit, shared log uncommitted and declared out of payload; only non-blocking follow-ups. ownership=whole-files payload=bafe07df3462790333b05482bcd57fc0b737eedb0f6b1d556baaff0dd9b31d97

## Deferred But Adjudicated

### Native S3 acceptance and summaries

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: S4/S5 for non-PDF sources are WI9's scope and S6 acceptance is WI20's; this plan proves the split and its sidecars only.
- Successor Required: `yes` (WI9 for S4/S5, WI20 for S6 acceptance)
