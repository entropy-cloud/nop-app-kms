---
status: active
mission: multi-format-document-pipeline
work-item: M1-WI7
verify: [source-test, package-test, docs]
---

# multi-format-wi7-source-adapter Format-neutral source adapter in the ingest pipeline

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M1-WI7; canonical contract `docs/plans/multi-format-document-pipeline/2026-12-23-0300-wi6-canonical-output-plan.md`; workdir authority `docs/architecture/ingest-pipeline.md`.
> Related: WI4/WI5 converters, WI6 canonical workdir, WI8 page-less S3.

## Current Baseline

- WI6 is delivered (`032997c`): `materializeConversion` writes `conversion/full.md`, `conversion/meta.yaml`, `outline.yaml`, `assets/manifest.yaml` and keeps `media/` in place for a WI4/WI5 conversion result.
- `tools/ingest-pipeline/cli.mjs` assumes a PDF: it strips only `.pdf`, S0 loads the input with pdfjs, S1 samples PDF pages, S2 calls MinerU, and `--input` help says "source PDF".
- `src/orchestrator/node-runner.mjs` skips a stage whose `state.yaml` status is `done` or `skipped`, so a pre-written state can bypass S0-S2; `--until S2` then stops after the skipped S2.
- No source-format dispatch exists; a docx input today fails in S0.

## Goals

- One dispatch point: PDF keeps the S0-S2 MinerU path byte-for-byte; every other supported format is converted first and enters the same workdir with `outline.yaml` + `conversion/full.md` + `state.yaml` where S2 is done and MinerU is never called.
- Office formats use the WI4/WI5 converters, markdown is accepted as identity text, and HTML is refused with a stable code.
- A `--until S2` run on a non-PDF input completes with exit 0 and no MinerU/model call.

## Non-Goals

- Page-less S3 behavior or any change to S3-S6 (WI8/WI9).
- Service intake, packaging or publication (WI10/WI11).
- Image classification or Mermaid (WI12+).
- HTML-to-markdown conversion: no converter exists, so HTML refuses in this plan.
- Changing the PDF path or its golden fixtures.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (CLI Contract, Stages, Workdir Layout).
- Skill Selection Basis: no session skill governs pipeline source dispatch; `Skill: none`. The `office` skill is for producing Office deliverables, not pipeline sources, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Offline suite: legacy formats use the committed fixtures and JS libraries; markdown is a text fixture. The docx/pptx/xlsx path needs `nop-cli` and is gated by `OFFICE_REAL_STACK=1`.
- Verification command binding for the frontmatter keys:
  - `source-test` = `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No model endpoint, port or secret; the non-PDF path stops at S2.

## Phase 1 — Dispatch and state contract

Targets: `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/tests/state.test.mjs`
Skill: none

- [x] Decision: `sourceFormatOf(inputPath)` is the lowercase extension; the dispatch table is `pdf` -> existing path (no-op adapter), `docx/pptx/xlsx` -> `convertOffice`, `doc/xls/ppt/odt/ods/odp/rtf` -> `convertLegacy`, `md` -> identity text, `html` -> refused `unsupported-format`. An empty or unknown extension sniffs the first bytes for `%PDF-` and is treated as `pdf` (preserving the existing `--input report` behavior); any other extension is `unsupported-format`.
- [x] Decision: `state.yaml` gains `source-format` only on the non-PDF branch; a PDF input is detected and returns before any state or artifact write, so the PDF path stays byte-for-byte. After a non-PDF conversion the stages are `S0-structure-source: done` (outline produced), `S1-classify: skipped` with reason "non-PDF source: structure comes from converted headings" (a prefix necessity; WI9 owns the fuller S1/S4/S5 behavior), `S2-convert: done` (converted without MinerU). No `classify.yaml` is fabricated. `state.test.mjs` asserts the field survives read/write.
- [x] Decision: for a non-PDF source the effective `until` is capped at S2 in this plan (even though `run.until` defaults to S6), logged as "non-PDF source: capping at S2 until WI8"; an explicit later `--until` is capped the same way, never silently honored, and the e2e asserts S3 never executes concretely: no `split/` directory and `S3-split` still pending in `state.yaml`.
- [x] Decision: the adapter runs in `cli.mjs` after state initialization and before the orchestrator loop. `--resume` with S2 done re-validates: every canonical file exists; `outline.yaml` deep-equals `outlineFromMarkdown(full.md, {target: meta.target, source: meta.source.name})`; each manifest asset's `sha256`/`bytes` match `media/<name>`; `meta.source.sha256` matches the input file; `meta.summary` deep-equals `manifest.summary`. A mismatch is `output-invalid` detail `resume-mismatch` with no reconversion. Without `--resume`, a workdir whose canonical files already exist is refused `output-invalid` detail `existing-workdir`. The adapter distinguishes validate-vs-refuse by `state.stages['S2-convert'].status === 'done'`, not by `args.resume`; both `output-invalid` cases exit 3.
- [x] Decision: when `materializeConversion` fails after the converter ran, the adapter leaves the converter staging (`out.md`, `media/`, manifest) intact for a retry, does not mark S2 done and publishes no canonical file. S0/S1/S2 are written in one `writeState` only after materialize succeeds, so a failed materialize leaves all three untouched (S0 pending); the failure is logged with the converter error code.
- [x] Decision: `md` identity writes `conversion/full.md` (the input bytes), `outline.yaml`, `conversion/meta.yaml` `{format: md, target: md, converter: {engine: identity, version: "1", argvTemplate: []}, source: {name: <basename>, sha256: <input sha256>}, summary: <zero summary>, html: false}`, and `assets/manifest.yaml` `{version: 1, format: md, target: md, converter: {engine: identity, version: "1", argvTemplate: []}, source: {name: <basename>, sha256: <input sha256>}, assets: [], summary: <zero summary>}`; no `media/` is created. Any reference reported by the fence-aware `scanImageRefs` - a resolved `media/<name>` or an `unsupported` form (bare `![](fig.png)`, `<img>`, reference definition) - is refused `asset-missing`; checking only `refs` would let the unsupported forms through. `html` and unknown extensions fail the run with `unsupported-format` (CLI exit 3, no workdir stages marked done).
- [x] Decision: `stem` strips any recognized extension case-insensitively, including a refused `.html`, so the workdir is `<output>/<stem>` for every recognized input; an unrecognized extension keeps the full basename and is refused. The CLI validates that the extension is recognized (including `.html`) and the adapter owns the refusal; `--input` help is updated.
- [x] Proof: the contract constants (`SOURCE_FORMATS`, `DISPATCH`, `SOURCE_STAGE_PLAN`) are exported and asserted in Phase 2 tests.

Exit Criteria:

- [x] Every format has exactly one dispatch entry or a refusal.
- [x] The PDF entry is an explicit no-op, not an accident of the extension check.

## Phase 2 — Adapter implementation and unit tests

Targets: `tools/ingest-pipeline/src/core/source-adapter.mjs`, `tools/ingest-pipeline/tests/source-adapter.test.mjs`
Skill: none

- [x] Add: `prepareSource(ctx, {converters} = {})` with injectable `convertOffice`/`convertLegacy`/`materializeConversion` (defaults are the real modules) so the unit suite needs no Java.
- [x] Add: on success it writes the canonical artifacts, `state.yaml` with the Phase 1 stage plan, and a log line naming the format and the fact that MinerU was not called; on refusal it throws a `SourceAdapterError` `{code, message, detail?}` with `unsupported-format`, `output-invalid` or the converter's own error code, leaving the workdir stages untouched.
- [x] Add: tests for each dispatch entry with a fake converter (pdf no-op, docx/pptx/xlsx, doc/xls/ppt/odt/ods/odp/rtf, md identity, html refusal, unknown extension), idempotent second call, converter failure propagation, and a state assertion (`source-format`, S0 done, S1 skipped with reason, S2 done).
- [x] Proof: `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs` exit 0.

Exit Criteria:

- [x] No unit test needs `nop-cli`, Java or the network.
- [x] A refused format never marks S0/S2 done.

## Phase 3 — CLI integration and end-to-end runs

Targets: `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/tests/stages-source-adapter.test.mjs`
Skill: none

- [x] Add: wire `prepareSource` into `main()` before the orchestrator loop and update the usage text.
- [x] Add: end-to-end tests with `--until S2`: a legacy doc fixture converts offline, a markdown fixture is identity, an html fixture exits 3 with `unsupported-format`, a second `--resume` run leaves the artifact hashes unchanged (the unit test also asserts the fake converter call count does not increase), and the workdir has `outline.yaml` + `conversion/full.md` + `state.yaml` with S0 done / S1 skipped / S2 done. The docx case is `OFFICE_REAL_STACK=1` only.
- [x] Add: the e2e sets `MINERU_CLI` to a sentinel script that writes a marker and exits 1; the marker must not exist after the run (the sentinel covers the CLI backend; HTTP mode is reserved and not implemented).
- [x] Add: assert the PDF path is unchanged by the existing S0-S6 suites (no edits to them).
- [x] Proof: `node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` exit 0.

Exit Criteria:

- [x] A non-PDF run reaches S2 with exit 0 and never spawns MinerU (asserted by a MinerU command that would fail if called).
- [x] HTML refuses with a stable code and leaves no done stage.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc CLI Contract/Stages/Workdir Layout update with the dispatch table, `source-format`, the stage plan and the refusal codes.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc explains how a non-PDF document enters the same workdir contract.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi7

## Draft Review Record
- dispatch review #review-run20261223-wi7-1-2b6e9f41 to reviewer-wi7
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi7-1-2b6e9f41
- dispatch review #review-run20261223-wi7-2-5f1c8a72 to reviewer-wi7
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi7-2-5f1c8a72
- dispatch review #review-run20261223-wi7-3-7a2d4b16 to reviewer-wi7
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi7-3-7a2d4b16

## Verification

- pass source-test run20261223-wi7-a1f4c9d2 exit=0 payload=5fef597102b7a818176b510771118135e2c2a888722ba16306a3347442c59860
- pass package-test run20261223-wi7-b7e2d05a exit=0 payload=5fef597102b7a818176b510771118135e2c2a888722ba16306a3347442c59860
- pass docs run20261223-wi7-c3a8e61f exit=0 payload=5fef597102b7a818176b510771118135e2c2a888722ba16306a3347442c59860
- payload 5fef597102b7a818176b510771118135e2c2a888722ba16306a3347442c59860 base=032997c2e6ecfb311bbad85285f0c92c2903007d paths=["docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/src/core/source-adapter.mjs","tools/ingest-pipeline/tests/source-adapter.test.mjs","tools/ingest-pipeline/tests/stages-source-adapter.test.mjs","tools/ingest-pipeline/tests/state.test.mjs"]
- Evidence source-test: `node --test tools/ingest-pipeline/tests/source-adapter.test.mjs` -> 17 tests / 17 pass / 0 fail / 0 skipped. Covers the pinned contract constants (SOURCE_FORMATS, DISPATCH with exactly one entry per format, SOURCE_STAGE_PLAN, the S2 cap), format resolution (extension wins; unknown/empty extension sniffs %PDF-), stem stripping, the pdf no-op (no converter call, state untouched), every dispatch entry with a fake converter, md identity (exact meta/manifest/outline and no media/), md refusal of all four image forms, html/unknown refusal, the pinned stage plan (source-format, S0 done, S1 skipped with reason, S2 done, no classify.yaml), second-call validation with byte-identical artifacts, five resume-mismatch tampers, existing-workdir refusal, converter-code propagation, and materialize failure keeping the converter staging with all stages untouched. No test invokes nop-cli, Java or the network.
- Evidence e2e: `node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` -> 6 tests / 5 pass / 0 fail / 1 skipped (the docx row needs OFFICE_REAL_STACK=1). The legacy .doc fixture reaches S2 with exit 0 and the pinned state plan, no split/ directory exists and the MinerU sentinel marker is absent; the markdown fixture is byte-identity and an unqualified run logs the S2 cap; html exits 3 with unsupported-format and every stage stays pending; a second --resume run leaves the four canonical artifact hashes unchanged; a generated PDF still takes the S0 path with no adapter fields.
- Evidence e2e real stack: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/stages-source-adapter.test.mjs` -> 6 tests / 6 pass / 0 fail / 0 skipped; the docx fixture converts through nop-cli and produces a non-empty outline.
- Evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 347 tests / 341 pass / 0 fail / 6 skipped. Baseline was 323/318/5; the delta is +24 (17 source-adapter, 6 e2e, 1 state round-trip) and +1 skipped (the gated docx e2e).
- Evidence docs: `npm run check:docs` -> exit 0 on the final tree (check-doc-references: 88 active docs, every reference resolvable; check-doc-timeliness: 76 docs with no configured-pattern findings; the garbled-text scan is the documented non-blocking heuristic with 4 pre-existing likely-garbled candidates).
- Note: the PDF path was not edited - no S0-S6 suite or stage file changed (the PDF e2e above is additive) and the full package suite stays green.
- Note: verification scope is the ingest-pipeline package plus the documentation checks; the real-stack docx run is recorded separately because the default suite must not need nop-cli, Java or the network.

## Closure
- dispatch audit #audit-run20261223-wi7-1-4d9f1b63 to auditor-wi7
- accepted #audit-run20261223-wi7-1-4d9f1b63: independently reran source-adapter 17/17, e2e 5 pass + 1 gated docx (6/6 with OFFICE_REAL_STACK=1), package 347/341 pass/6 skipped, docs exit 0; dispatch table, non-PDF-only `source-format`, S2 cap, state-driven resume validation/refusal, md identity artifacts and all four refused ref forms, and the state round-trip verified; MinerU sentinel proven live on the PDF S2 path but absent on non-PDF runs, S3 pending with no `split/`, PDF suites unedited; roadmap WI7 unticked, no commit, shared log excluded; only non-blocking follow-ups. ownership=whole-files payload=5fef597102b7a818176b510771118135e2c2a888722ba16306a3347442c59860

## Deferred But Adjudicated

### HTML conversion

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: no evaluated converter produces markdown from HTML; a refusal with a stable code is honest and the source adapter can add it when a library or nop converter exists.
- Successor Required: `no` (reopening trigger: a vetted HTML-to-markdown converter lands)
