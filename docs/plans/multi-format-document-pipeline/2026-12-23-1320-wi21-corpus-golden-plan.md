---
status: active
mission: multi-format-document-pipeline
work-item: M4-WI21
verify: [golden-test, package-test, docs]
---

# multi-format-wi21-corpus-golden Corpus regression and golden conversions

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M4-WI21; corpus contract `tools/ingest-pipeline/tests/corpus/office/README.md`; canonical output `docs/plans/multi-format-document-pipeline/2026-12-23-0300-wi6-canonical-output-plan.md`.
> Related: WI22 hardens hostile input; WI23 finalizes deployment; WI24 runs the final acceptance.

## Current Baseline

- The corpus has a pinned manifest/lock, fetch/verify, a format matrix and per-WI unit tests, but no committed golden conversion outputs: a converter change is caught only by the matrix verdict table, not by the exact text or assets it produces.
- `matrix.mjs --verify` re-runs the engine and compares the verdict projection; it selects the engine via `NOP_CLI`/`--engine` and does not gate on `OFFICE_REAL_STACK` (the corpus unit tests do). It does not compare `full.md`, the asset manifest or the outline.
- OOXML conversion needs `nop-cli`; legacy conversion is offline; `md` is converted by identity in the source adapter and `html` is refused.
- There is no deliberate re-baseline gate: any golden would otherwise be silently refreshed.

## Goals

- A committed golden tree for the 12 committed fixtures with exact per-row expected outcomes and normalized canonical artifacts; the xlsx row also carries an `shtml`-derived `full.html` (12 rows total).
- A harness that compares all normalized artifacts by default and re-baselines only with an explicit environment gate plus a recorded reason, printing the changed rows for review.
- One opt-in real-stack probe over the OOXML rows, read-only, after the gated creation run.

## Non-Goals

- Hostile-input fuzzing or resource limits (WI22).
- Deployment/version pinning (WI23) or the final customer acceptance (WI24).
- Changing converters, corpus sources or the matrix verdict contract.
- Committing new binary corpus files (the existing fixtures stay): goldens are normalized text only.
- Fetched (non-fixture) corpus rows; the row set is the fixtures.

## Task Route

- Type: `verification or audit work`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Testing).
- Skill Selection Basis: no session skill governs golden regression; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline for every row except the OOXML rows and the xlsx shtml row, which need `nop-cli` (and are skipped with a scoped label otherwise).
- Inputs are the committed fixtures; the input basename is the fixture basename so `source.name` is stable.
- Verification command binding for the frontmatter keys:
  - `golden-test` = `node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check` (the committed-tree check; the unit suite runs under `package-test`)
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; the golden tree is regenerable from the corpus plus the gated re-baseline.

## Phase 1 — Golden contract

Targets: `tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs`
Skill: none

- [x] Decision: the row table is exactly the 12 committed fixtures, with `<format>/<id>`, the fixture input path, the target and the expected outcome: converted = docx/requirements, pptx/crop-to-0, xlsx/nop-file-orm, doc/47304, xls/48325, ppt/text-shapes, odt/character-styles, ods/test-spreadsheet, odp/test-presentation, rtf/tracked-changes, md/custom-dsl; refused = html/flex-layout (`unsupported-format`, the `SourceAdapterError` the pinned dispatch throws). The input path is `fixtures/<format>/<id>.<ext>`, where `<ext>` is the extension of the entry's `sourcePath` (the committed fixtures are named by id, not by URL basename - the same rule as `conversion-corpus.test.mjs`'s `fixtureIndex()`), and every target is `md` (the xlsx row additionally `shtml`).
- [x] Decision: the production dispatch is used - `prepareSource` with `until: 'S0'` for the workdir rows, so `md` is converted by identity, `html` is refused, no structure reconstruction runs and zero provider calls are asserted through a recording fake provider. The xlsx row does not use `prepareSource` (a second `materializeConversion` on the same workdir would fail `destination`): it runs `convertOffice(md)`, then the office engine with target `shtml` into a temp path **outside** the workdir (an `htmlPath` inside `outDir` is `html-invalid`), then exactly one `materializeConversion({htmlPath})`, so the same row directory holds `full.md` + `full.html` + outline + manifest + meta.
- [x] Decision: the golden tree is `tests/corpus/office/golden/<format>/<id>/` with `full.md` (LF, exactly one trailing newline), `full.html` (same normalization, only the xlsx row), `outline.json` and `manifest.json` (parsed YAML re-emitted as canonical JSON: recursive object-key sorting with array order preserved; no field is dropped because the converters emit no timestamp, duration or absolute path, and `source.sha256` stays), and `meta.json` (`JSON.stringify({format, target, converter, summary, html}, null, 2) + '\n'`). A refused row is `outcome.json` (`JSON.stringify({outcome: 'refused', code}, null, 2) + '\n'`) with no other artifact. The cap is 64 KiB for the sum of a row's normalized artifacts; exceeding it fails and is never truncated.
- [x] Decision: comparison is exact for every normalized artifact and every row must exist; extra or stale files under a golden row, and any golden row directory not in the row table, are failures.
- [x] Decision: re-baseline requires `CORPUS_GOLDEN_REBASELINE=1` and a non-empty `CORPUS_GOLDEN_REASON`; a missing golden for a row in the table requires **both** `CORPUS_GOLDEN_ALLOW_NEW_ROW=1` and `CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1` (so deleting a row directory cannot launder a regression), and a row whose outcome class changed (converted <-> refused) or whose artifact-name set changed requires `CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1`. `tests/corpus/office/golden/REBASE.md` is append-only with one section per run, delimited by `## <ISO date> reason=<reason> env=<KEY=value,...> rows=<n>` followed by one `- <row>: <old outcome> -> <new outcome>` line per row (a row with no prior golden writes `(none)` as its old outcome); it is committed with the goldens, is excluded from row comparison, and a re-baseline with a missing reason is refused.
- [x] Decision: the row selector `CORPUS_GOLDEN_ROWS=<comma globs>` is authoritative: unset means all rows, and when set only matching rows run (offline rows included). Globs are path-segment globs - `*` never crosses `/`, so `doc/*` cannot match `docx/requirements` - and the `OFFICE_REAL_STACK` skip is decided before the missing-golden gate (a skipped OOXML row is never reported as missing). The OOXML rows are skipped with a scoped label unless `OFFICE_REAL_STACK=1` (never merely because nop-cli exists). The exact commands are `node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check` for the default run (OOXML skipped without the stack), the same with `--write` plus the env above for creation, and `OFFICE_REAL_STACK=1 node tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs` for the read-only probe.
- [x] Proof: the contract constants and path helpers are asserted by Phase 2 tests.

Exit Criteria:

- [x] Every row has an input, a target, an outcome and a golden path.
- [x] A silent re-baseline is impossible.

## Phase 2 — Harness and regression tests

Targets: `tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs`, `tools/ingest-pipeline/tests/corpus-golden.test.mjs`
Skill: none

- [x] Add: `runGolden({ row, goldenRoot, rebaseline, allowNewRow, allowVerdictChange, reason })` that converts via the pinned dispatch, normalizes and either compares or writes into the given `goldenRoot` (the test uses a temp root, never the committed tree). Before `prepareSource`, the harness writes an initialized `state.yaml` (`initialState` + `writeState`) into the temp workdir; the html row is asserted to refuse before any state read.
- [x] Add: non-vacuity assertions per converted row first - `full.md` is non-empty, the outline entry count equals an independent `expectedOutlineCount(full.md)` helper implementing the documented policy (drop empty titles, keep the first case-insensitive duplicate; it uses the same fence-aware ATX scan and closing-sequence strip as `outlineFromMarkdown`, and its unit case is a synthetic 24-heading string where one title appears 5 times (4 duplicates) -> 20 entries (so `# C# #` agrees)), and the manifest entry count equals the source package's media entries filtered by `MEDIA_EXTENSIONS` (pinned per row: 1 for pptx/crop-to-0, 0 for every other fixture) - then the exact artifact comparison; two runs must produce identical normalized bytes for every artifact.
- [x] Add: tests for an unchanged row, a changed `full.md` (fails with a diff and leaves the golden bytes unchanged), a changed converter version in `meta.json`, a verdict change without the allow flag, a re-baseline without a reason (refused), a re-baseline with the gates (writes and records `REBASE.md`), a positive verdict change with both gates, a missing row (requires both gates), an extra file, an orphan row directory, an artifact-set change (requires the verdict flag), the selector (unset = all, a matching glob, a non-matching glob, and the `doc/*` vs `docx/requirements` collision) and the OFFICE_REAL_STACK skip. The contract constants are asserted here too.
- [x] Proof: `node --test tools/ingest-pipeline/tests/corpus-golden.test.mjs` exit 0.

Exit Criteria:

- [x] The test cannot update the committed golden implicitly.
- [x] A verdict change is a review event, not a baseline update.

## Phase 3 — Real-stack creation and read-only probe

Targets: `tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs`, `tools/ingest-pipeline/tests/corpus/office/golden/**`, `docs/plans/multi-format-document-pipeline/2026-12-23-1320-wi21-corpus-golden-plan.md`
Skill: none

- [x] Add: create the offline goldens with `CORPUS_GOLDEN_REBASELINE=1 CORPUS_GOLDEN_REASON='<reviewed reason>' CORPUS_GOLDEN_ALLOW_NEW_ROW=1 CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1 CORPUS_GOLDEN_ROWS='doc/*,xls/*,ppt/*,odt/*,ods/*,odp/*,rtf/*,md/*,html/*' node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --write`, and the OOXML goldens with `OFFICE_REAL_STACK=1 CORPUS_GOLDEN_REBASELINE=1 CORPUS_GOLDEN_REASON='<reviewed reason>' CORPUS_GOLDEN_ALLOW_NEW_ROW=1 CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE=1 CORPUS_GOLDEN_ROWS='docx/*,pptx/*,xlsx/*' node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --write`. `REBASE.md` is append-only (each run appends a section with the date, reason, env values and rows), so the second creation does not erase the first record, and an unavailable nop-cli stack holds the plan rather than skipping the OOXML rows.
- [x] Add: the probe script (`NOP_CLI`/`--engine` resolved) imports the harness's read-only `runGolden` for the OOXML rows, compares the goldens and exits non-zero on any diff; it never writes goldens. Its exact command is `OFFICE_REAL_STACK=1 node tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs`.
- [x] Add: run the creation and the probe once with the real stack and record both results in `## Verification`; only the probe may record a skip reason when the stack is unavailable (the creation holds the plan, per the item above).
- [x] Proof: the probe exits 0 against the committed goldens.

Exit Criteria:

- [x] The OOXML rows have created goldens and a read-only regression path.
- [x] The probe is read-only.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `tools/ingest-pipeline/tests/corpus/office/README.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc Testing update with the row table, golden layout, normalization, the re-baseline gates and the probe command, stating explicitly that `golden-test` skips OOXML by design and the committed OOXML goldens are checked only by the opt-in probe.
- [x] Add: the corpus `README.md` documents the `golden/` tree (layout, normalization, gates, probe) so the corpus contract is not stale. The "assets" golden is the manifest contract (sha256/bytes), not the asset bytes.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc is the golden-regression authority.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi21

## Draft Review Record
- dispatch review #review-run20261223-wi21-1-2e7a9d04 to reviewer-wi21
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi21-1-2e7a9d04
- dispatch review #review-run20261223-wi21-2-6bf1e830 to reviewer-wi21
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi21-2-6bf1e830
- dispatch review #review-run20261223-wi21-3-9a4f0c27 to reviewer-wi21
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi21-3-9a4f0c27
- dispatch review #review-run20261223-wi21-4-1f7d3b58 to reviewer-wi21
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi21-4-1f7d3b58
- dispatch review #review-run20261223-wi21-5-2c8a0b64 to reviewer-wi21
- 2026-12-23：iteration 5，共识 reject #review-run20261223-wi21-5-2c8a0b64
- dispatch review #review-run20261223-wi21-6-d5f9a013 to reviewer-wi21
- 2026-12-23：iteration 6，共识 reject #review-run20261223-wi21-6-d5f9a013
- dispatch review #review-run20261223-wi21-7-0a6c4e19 to reviewer-wi21
- 2026-12-23：iteration 7，共识 reject #review-run20261223-wi21-7-0a6c4e19
- dispatch review #review-run20261223-wi21-8-3e5b0d72 to reviewer-wi21
- 2026-12-23：iteration 8，共识 pass #review-run20261223-wi21-8-3e5b0d72

## Verification

- pass golden-test 2026-12-23-wi21-golden exit=0 payload=8a83583d83a45b7a96fb8070342794d1d7dcdc5f39fcf1b2f96b46a681026347
- pass package-test 2026-12-23-wi21-package exit=0 payload=8a83583d83a45b7a96fb8070342794d1d7dcdc5f39fcf1b2f96b46a681026347
- pass docs 2026-12-23-wi21-docs exit=0 payload=8a83583d83a45b7a96fb8070342794d1d7dcdc5f39fcf1b2f96b46a681026347
- payload 8a83583d83a45b7a96fb8070342794d1d7dcdc5f39fcf1b2f96b46a681026347 base=d51982e052b29a80a036146714d1e33fb57c594f paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1320-wi21-corpus-golden-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/tests/corpus-golden.test.mjs","tools/ingest-pipeline/tests/corpus/office/README.md","tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs","tools/ingest-pipeline/tests/corpus/office/golden/REBASE.md","tools/ingest-pipeline/tests/corpus/office/golden/doc/47304/full.md","tools/ingest-pipeline/tests/corpus/office/golden/doc/47304/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/doc/47304/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/doc/47304/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/docx/requirements/full.md","tools/ingest-pipeline/tests/corpus/office/golden/docx/requirements/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/docx/requirements/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/docx/requirements/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/html/flex-layout/outcome.json","tools/ingest-pipeline/tests/corpus/office/golden/md/custom-dsl/full.md","tools/ingest-pipeline/tests/corpus/office/golden/md/custom-dsl/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/md/custom-dsl/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/md/custom-dsl/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/odp/test-presentation/full.md","tools/ingest-pipeline/tests/corpus/office/golden/odp/test-presentation/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/odp/test-presentation/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/odp/test-presentation/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/ods/test-spreadsheet/full.md","tools/ingest-pipeline/tests/corpus/office/golden/ods/test-spreadsheet/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/ods/test-spreadsheet/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/ods/test-spreadsheet/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/odt/character-styles/full.md","tools/ingest-pipeline/tests/corpus/office/golden/odt/character-styles/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/odt/character-styles/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/odt/character-styles/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/ppt/text-shapes/full.md","tools/ingest-pipeline/tests/corpus/office/golden/ppt/text-shapes/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/ppt/text-shapes/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/ppt/text-shapes/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/pptx/crop-to-0/full.md","tools/ingest-pipeline/tests/corpus/office/golden/pptx/crop-to-0/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/pptx/crop-to-0/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/pptx/crop-to-0/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/rtf/tracked-changes/full.md","tools/ingest-pipeline/tests/corpus/office/golden/rtf/tracked-changes/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/rtf/tracked-changes/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/rtf/tracked-changes/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/xls/48325/full.md","tools/ingest-pipeline/tests/corpus/office/golden/xls/48325/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/xls/48325/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/xls/48325/outline.json","tools/ingest-pipeline/tests/corpus/office/golden/xlsx/nop-file-orm/full.html","tools/ingest-pipeline/tests/corpus/office/golden/xlsx/nop-file-orm/full.md","tools/ingest-pipeline/tests/corpus/office/golden/xlsx/nop-file-orm/manifest.json","tools/ingest-pipeline/tests/corpus/office/golden/xlsx/nop-file-orm/meta.json","tools/ingest-pipeline/tests/corpus/office/golden/xlsx/nop-file-orm/outline.json","tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs"]

Evidence:

- `node tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs --check` -> `golden: 9 ok, 3 skipped, 0 failed`; the three OOXML rows are skipped by design without `OFFICE_REAL_STACK=1`.
- `OFFICE_REAL_STACK=1 node tools/ingest-pipeline/tests/corpus/office/probe-ooxml-golden.mjs` -> `probe: 3 ok, 0 failed` (docx/requirements, pptx/crop-to-0, xlsx/nop-file-orm), read-only.
- `node --test tools/ingest-pipeline/tests/corpus-golden.test.mjs` -> 19 tests, 19 pass, 0 fail.
- `pnpm -C tools/ingest-pipeline test` -> 654 tests, 636 pass, 0 fail, 18 skipped (the pre-existing OFFICE_REAL_STACK-gated suites).
- Golden tree: 12 rows, 46 row artifacts + `REBASE.md` (72,039 bytes in total); the largest row is 20,812 bytes (xlsx/nop-file-orm, including the 13,995-byte `full.html`). Both creation runs are recorded in `REBASE.md`.
- `npm run check:docs` -> doc references, timeliness and garbled checks exit 0.

## Closure
- dispatch audit #audit-run20261223-wi21-1-4c7e9b60 to auditor-wi21
- accepted #audit-run20261223-wi21-1-4c7e9b60: 12-row golden tree independently verified (46 text artifacts, largest row 20,812 B < 64 KiB, both REBASE sections); `--check` 9 ok/3 skipped, full-stack check 12/12, probe 3/3, 19 golden tests and 654 package tests pass, docs check exits 0; owner doc and README match the harness; roadmap WI21 remains unticked and nothing is committed (coordinator delivery). ownership=whole-files payload=8a83583d83a45b7a96fb8070342794d1d7dcdc5f39fcf1b2f96b46a681026347

## Deferred But Adjudicated

### Golden coverage for hostile inputs

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan covers the real corpus; malformed and hostile files are WI22's fixture set and can extend the golden tree once WI22 defines their outcome model.
- Successor Required: `yes` (WI22; reopening event: WI22 lands its hostile fixture set)
