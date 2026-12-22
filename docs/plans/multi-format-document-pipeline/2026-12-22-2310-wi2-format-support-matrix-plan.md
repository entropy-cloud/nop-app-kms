---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI2
verify: [corpus-test, matrix, docs]
---

# multi-format-wi2-format-support-matrix Format support matrix

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI2; corpus contract `tools/ingest-pipeline/tests/corpus/office/README.md`; strategy `docs/discussions/2026-12-22-2130-office-format-support.md`.
> Related: WI1 delivered the corpus; WI4 (OOXML), WI5 (legacy/ODF) and WI7 (source adapter) inherit this matrix's gaps.
> Supersedes nothing: this is the first matrix.

## Current Baseline

- WI1 is delivered: `tools/ingest-pipeline/tests/corpus/office/` has 18 pinned sources, 9 formats, a sha256 lock, nine committed fixtures and an offline-tested fetch/verify CLI (`ad8e3b8`).
- The WI1 closure audit accepted the plan with three non-blocking validator notes, now folded into roadmap WI2: the per-format invariant is not enforced in code, `hasNoticeId` accepts an id without the pinned URL/license, and `--record-hash` can pin a fixture hash before the fixture exists (`fetch.mjs:158-209`, `:420-423`, `:638-648`).
- No format support matrix exists. `nop-cli` 2.0 is installed on this machine (Java 26) and converts docx/xlsx/pptx to markdown (xlsx also to shtml); it has no converter for doc/xls/ppt/odt/html/md, extracts assets only for docx, and exits 0 even on conversion failure.
- There is no OOXML source inventory utility in the repo, so structural loss cannot be measured against the source yet.
- `--fetch-fixtures` requires a locked source hash (`fetch.mjs:512-515`) that only `--record-hash` writes (`:620`); a fresh format therefore needs two `--record-hash` passes around `--fetch-fixtures`.
- The roadmap WI2 line is unchecked; WI1 is checked.

## Goals

- Close the three WI1 validator notes with regression tests.
- A bounded, dependency-free OOXML source inventory for docx/xlsx/pptx (media, slides, sheets, resolved heading styles, tables, paragraphs, merged cells).
- A committed, deterministic conversion matrix with one row per (document, target), carrying the exact argv, engine and version, exit code, output statistics, extracted assets, a verdict (`converts` / `loses` / `fails` / `unsupported`), a concrete loss note and a successor work item where needed.
- A `--verify` mode that recomputes the matrix and exits non-zero on any projected drift (exit 2 when the engine is missing), so later work items detect converter changes.

## Non-Goals

- Implementing the conversion adapters, JS legacy parsers or service intake (WI4-WI11).
- Fixing defects in nop-cli or its converters; the matrix records them, and upstream fixes belong to nop-entropy or later adapter work.
- Judging semantic translation quality or image understanding (WI12+).
- Committing raw conversion outputs; they stay in a gitignored directory.
- Adding npm dependencies; the inventory uses `node:zlib` and the matrix uses the existing `js-yaml`.

## Task Route

- Type: `verification or audit work` (evidence production plus a small validator fix).
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Testing), `docs/roadmaps/multi-format-document-pipeline-roadmap.md`.
- Skill Selection Basis: no session skill governs OOXML inventory or matrix generation; `Skill: none`. The `office` skill is for creating/reading Office files as deliverables, not for measuring the pipeline's converters, and the git skill belongs to the coordinator's delivery step.

## Infrastructure And Config Prereqs

- `nop-cli` on PATH (`~/.local/bin/nop-cli`) with Java 22+; `NOP_CLI` overrides the command. The matrix records `nop-cli --version` and `java -version` output.
- The WI1 corpus is present under `tools/ingest-pipeline/tests/corpus/office/downloads/`; if absent, run `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch` first (network may be intermittent; the script retries and is safe to re-run).
- No model endpoints, ports or secrets.
- Verification command binding for the frontmatter keys:
  - `corpus-test` = `pnpm -C tools/ingest-pipeline test`
  - `matrix` = `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify`
  - `docs` = `npm run check:docs`
- Raw conversion outputs live under `tools/ingest-pipeline/tests/corpus/office/matrix-out/` (gitignored); `matrix.json` and `matrix.md` are committed.
- No data migration; deleting `matrix-out/` and re-running `--run` restores the raw outputs.

## Phase 1 — Corpus validator hardening

Targets: `tools/ingest-pipeline/tests/corpus/office/fetch.mjs`, `tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs`, `tools/ingest-pipeline/tests/corpus/office/README.md`
Skill: none

- [x] Fix: `readManifest` rejects a manifest unless every format has exactly two entries and exactly one `fixture: true` entry (`manifest-invalid`, detail `format-invariant`).
- [x] Fix: the NOTICE check requires the line carrying a fixture id to also carry that entry's pinned URL and license (`missing-notice` with detail `notice-url` / `notice-license`), instead of accepting the id alone.
- [x] Fix: `--record-hash` never writes a fixture lock entry when the fixture file is absent. The documented fresh-format order becomes `--fetch` → `--record-hash` (sources) → `--fetch-fixtures` → `--record-hash` (fixtures), and the README states it.
- [x] Add: offline tests for a format with three entries, a format with two fixtures, a NOTICE line missing the URL, one missing the license, `--record-hash` leaving `fixtures` untouched when no fixture exists, and the complete fresh-format four-step flow over the local HTTP server (source lock → fixture copy → fixture lock).
- [x] Proof: `node --test tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs` exit 0; `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --check` exit 0 on the real corpus.

Exit Criteria:

- [x] The three audit notes are fixed in code and each has a regression test.
- [x] The real manifest and NOTICE still pass.

## Phase 2 — OOXML source inventory

Targets: `tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.mjs`, `tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs`
Skill: none

- [x] Add: a minimal ZIP central-directory reader on `node:zlib` (`inflateRawSync`). Named caps: `MAX_ENTRIES = 4096`, `MAX_ENTRY_BYTES = 64 MiB`, `MAX_TOTAL_BYTES = 256 MiB`. It refuses ZIP64 (`zip64-unsupported`), encrypted entries (`zip-encrypted`), truncated archives (`zip-invalid`) and over-cap archives (`zip-too-large`); caps are enforced on the declared sizes and on actual output via `inflateRawSync(data, {maxOutputLength})`, never on the declaration alone. It never extracts to disk.
- [x] Add: `inventoryOoxml(bytes, format)` returning `{mediaCount, mediaNames, slides, sheets, nonEmptySheets, headingStyles, tables, paragraphs, mergedCells}`. Heading styles are resolved: parse `word/styles.xml` into styleId → outline level (from `w:pPr/w:outlineLvl` and `Heading[1-6]` style names), then count paragraphs whose resolved style or direct `w:outlineLvl` is a heading. docx also counts `w:tbl` and `w:p`; pptx counts `ppt/slides/slide*.xml` and `a:tbl`; xlsx counts sheet names and `mergeCell` entries from `xl/workbook.xml`/worksheets. `nonEmptySheets` = worksheets with at least one cell carrying a non-empty value (shared-string `<t>` text or numeric `<v>`, including a cached formula value).
- [x] Add: tests using the three committed OOXML fixtures, plus crafted bad-EOCD, truncated-entry, encrypted-entry, ZIP64-marker and oversized-entry archives.
- [x] Proof: `node --test tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs` exit 0.

Exit Criteria:

- [x] docx/xlsx/pptx inventories are produced with zero npm dependencies and bounded memory.
- [x] Every refusal code has a test.

## Phase 3 — Matrix driver with a fake engine

Targets: `tools/ingest-pipeline/tests/corpus/office/matrix.mjs`, `tools/ingest-pipeline/tests/corpus/office/matrix.test.mjs`
Skill: none

- [x] Add: `matrix.mjs` reads `corpus.yaml` + `corpus.lock.json`, requires each local file, builds the source inventory for OOXML, runs one conversion per (document, target) through a spawnable engine command, and records `{format, id, target, engine, engineVersion, argv, exit, outputBytes, source, output, verdict, lossNote, successor}`.
- [x] Add: argv templates, stated here because nop-cli selects the target by output extension and `-a` applies only to docx:
  - docx→md: `nop-cli convert -a <outDir>/media -o <outDir>/out.md <input>`
  - pptx→md: `nop-cli convert -o <outDir>/out.md <input>`
  - xlsx→md: `nop-cli convert -o <outDir>/out.md <input>`
  - xlsx→shtml: `nop-cli convert -o <outDir>/out.shtml <input>`
  - doc/xls/ppt/odt/html/md: no target is spawned; the row is `unsupported` with a reason and a successor.
- [x] Add: the row projection is deterministic. `durationMs`, absolute paths and raw output text are never written to `matrix.json` (duration is printed to the log only); `engine` is the command basename, `argv[0]` is normalized to that basename, and both `<input>` and `<outDir>` in argv are recorded relative to the corpus root; rows are sorted by `(format, id, target)`. `--verify` deep-compares the committed `matrix.json` with the recomputed projection and exits 1 on any difference, or exits 2 with `engine-missing` when a required engine cannot be spawned.
- [x] Add: per-conversion timeout `--timeout` (default 120000 ms); on timeout the child is killed (SIGTERM then SIGKILL) and the row is `fails` with `lossNote: timeout`.
- [x] Add: the `output` statistics object is fixed and every marker the verdict table uses is recorded in `matrix.json`: for md targets `headings` = lines matching `/^#{1,6}\s/`, `slideHeadings` = headings matching `/^#{1,6}\s+Slide \d+/`, `sheetHeadings` = headings whose text equals a workbook sheet name, `tables` = markdown header-separator rows (`/^\|?[-: |]+\|?$/`), `tableRows` = lines starting with `|`, `imageRefs` = `![](...)` occurrences, `assets` = files under the extracted media dir, `chars` = non-whitespace characters after removing heading marks, table separator rows and image/link URLs (alt text kept). For shtml `sheetHeadings` = `data-sheet-name=` occurrences, `tableElements` = `<table`, `tableRows` = `<tr`, `chars` = non-whitespace characters after stripping HTML tags, and `assets` is 0.
- [x] Add: verdict rules per target, where "represented" means a count-based marker in the output:

  | Target | `fails` | `loses` | `converts` |
  | --- | --- | --- | --- |
  | docx→md | exit != 0, output missing/empty, `engine-error-text`, or `shapeless-output` | `headings < ceil(source.headingStyles / 2)`; `tables == 0 && source.tables > 0`; `assets == 0 && source.mediaCount > 0`; `chars < 100 && source.paragraphs > 5` | otherwise |
  | pptx→md | same | `slideHeadings < source.slides`; `tables == 0 && source.tables > 0`; `assets == 0 && source.mediaCount > 0` | otherwise |
  | xlsx→md | same | `sheetHeadings < source.sheets`; `tableRows == 0 && source.nonEmptySheets > 0` | otherwise |
  | xlsx→shtml | same | `sheetHeadings < source.sheets`; `tableElements == 0` | otherwise |

  `engine-error-text` = the output matches `/Exception|Caused by:|^\s+at (io\.nop|java)\./m`; it is `fails`. `shapeless-output` = exit 0, non-empty output, a structured source (`headingStyles`/`slides`/`sheets`/`tables` > 0), and an output with no heading and no table; it is `fails`, never `converts`. A docx `loses` row puts the heading ratio in `lossNote` (`headings <n>/<m>`).
- [x] Add: the successor table, reused by Phase 4 and by every `lossNote`:

  | Row | Successor |
  | --- | --- |
  | docx/xlsx/pptx `fails` or `loses` | WI4 OOXML conversion |
  | doc/xls/ppt/odt `unsupported` | WI5 legacy and ODF conversion |
  | html/md `unsupported` | WI7 source adapter |

- [x] Add: `--run` writes `matrix.json` + `matrix.md` and keeps raw outputs under `matrix-out/`; `matrix.json` is mandatory (it is the `--verify` baseline).
- [x] Add: `matrix.test.mjs` drives a scripted fake engine (exit 0 with output, exit 0 with an empty file, non-zero exit, timeout, Java-exception text) and a fake inventory; it asserts the verdict table, the shapeless-output and engine-error-text cases, the successor mapping, argv normalization for an absolute engine path, and that changing one projected field makes `--verify` exit 1 while changing only the logged duration leaves it at 0. No test invokes java or the network.
- [x] Proof: `node --test tools/ingest-pipeline/tests/corpus/office/matrix.test.mjs` exit 0.

Exit Criteria:

- [x] A zero exit with empty or shapeless output is classified `fails`.
- [x] `--verify` detects a changed projected row and ignores timing, and the tests prove both.

## Phase 4 — Real matrix run and report

Targets: `tools/ingest-pipeline/tests/corpus/office/matrix.md`, `tools/ingest-pipeline/tests/corpus/office/matrix.json`, `tools/ingest-pipeline/tests/corpus/office/.gitignore`
Skill: none

- [x] Add: run the real matrix over all 18 documents with the installed `nop-cli`, record the engine and Java versions, and commit `matrix.md` + `matrix.json`.
- [x] Add: per-format summary (converts / loses / fails / unsupported) and a gap list where every `fails`, `loses` or `unsupported` row names its successor from the Phase 3 table.
- [x] Add: extend `.gitignore` with `matrix-out/`.
- [x] Proof: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify` exit 0; a second `--run` produces a byte-identical `matrix.json`.

Exit Criteria:

- [x] Every spawned row has its exact argv and engine version; every unsupported row has a reason and a successor.
- [x] All 18 documents appear in the matrix.

## Phase 5 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-22.md`
Skill: none

- [x] Add: update the owner doc's Testing section with the matrix command, the committed artifacts and how to re-baseline deliberately.
- [x] Add: one aggregate log entry (the shared daily log is committed by the coordinator, as in WI1).
- [x] Proof: `pnpm -C tools/ingest-pipeline test` exit 0; `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc names the matrix as the baseline for WI4-WI7.
- [x] No owner-doc or log update is silent.

## Execution

- Executor: executor-wi2

## Draft Review Record

- dispatch review #review-run20261222-wi2-1-6b1f8d42 to reviewer-wi2
- 2026-12-22：iteration 1，共识 reject #review-run20261222-wi2-1-6b1f8d42
- dispatch review #review-run20261222-wi2-2-9e2c7a53 to reviewer-wi2
- 2026-12-22：iteration 2，共识 pass #review-run20261222-wi2-2-9e2c7a53

## Verification

- pass corpus-test run20261222T2312-wi2-corpus-test exit=0 payload=64f2c5dec55968fc8f9b67c59f3f8df0097fcdf21af6e69f7bc6dc5edea960d1
- pass matrix run20261222T2312-wi2-matrix exit=0 payload=64f2c5dec55968fc8f9b67c59f3f8df0097fcdf21af6e69f7bc6dc5edea960d1
- pass docs run20261222T2312-wi2-docs exit=0 payload=64f2c5dec55968fc8f9b67c59f3f8df0097fcdf21af6e69f7bc6dc5edea960d1
- payload 64f2c5dec55968fc8f9b67c59f3f8df0097fcdf21af6e69f7bc6dc5edea960d1 base=2316ce2c26abb5cbfe362626923daa488dfbacce paths=["docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-22-2310-wi2-format-support-matrix-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/tests/corpus/office/.gitignore","tools/ingest-pipeline/tests/corpus/office/README.md","tools/ingest-pipeline/tests/corpus/office/fetch.mjs","tools/ingest-pipeline/tests/corpus/office/fetch.test.mjs","tools/ingest-pipeline/tests/corpus/office/matrix.json","tools/ingest-pipeline/tests/corpus/office/matrix.md","tools/ingest-pipeline/tests/corpus/office/matrix.mjs","tools/ingest-pipeline/tests/corpus/office/matrix.test.mjs","tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.mjs","tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs"]

Execution evidence:

- Engine: `nop-cli 2.0`, Java `openjdk 26.0.1`. The matrix has 20 rows over 18 documents / 9 formats.
- Per-format verdicts (converts/loses/fails/unsupported): doc 0/0/0/2, docx 1/0/1/0, html 0/0/0/2, md 0/0/0/2, odt 0/0/0/2, ppt 0/0/0/2, pptx 0/2/0/0, xls 0/0/0/2, xlsx 2/0/2/0.
- Determinism: a second `matrix.mjs --run` wrote a byte-identical `matrix.json` (`cmp` clean); `matrix.mjs --verify` exit 0.
- Offline suites: `fetch.test.mjs` 24/24, `ooxml-inventory.test.mjs` 14/14, `matrix.test.mjs` 14/14; package total `pnpm -C tools/ingest-pipeline test` 167/167 pass.
- Real corpus: `fetch.mjs --check` exit 0 (18 sources, 9 fixtures; every NOTICE entry carries its pinned URL and license).

## Closure

- dispatch audit #audit-run20261222-wi2-1-2d7f5b81 to auditor-wi2
- accepted #audit-run20261222-wi2-1-2d7f5b81: 5 phases; 20 rows over all 18 documents (3 converts / 2 loses / 3 fails / 12 unsupported, every non-convert with reason + successor), two `--run`s byte-identical and equal to the committed matrix.json, `--verify` exit 0 (drift=1 / engine-missing=2 covered by tests), fetch 24/24, inventory 14/14, matrix 14/14, package 167/167, `fetch --check` and `check:docs` exit 0; roadmap WI2 unticked, no commit, shared daily log excluded from payload; ownership=whole-files payload=64f2c5dec55968fc8f9b67c59f3f8df0097fcdf21af6e69f7bc6dc5edea960d1

## Deferred But Adjudicated

### Semantic translation quality

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the matrix records structural loss and failures; judging whether the converted prose is semantically faithful belongs to the WI4/WI5 adapters and the image work in WI12+. No new plan is required because those work items already own it.
- Successor Required: `no`
