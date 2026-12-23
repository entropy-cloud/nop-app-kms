---
status: active
mission: multi-format-document-pipeline
work-item: M4-WI24
verify: [drill-test, service-test, docs]
---

# multi-format-wi24-final-acceptance Final end-to-end acceptance and completion report

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M4-WI24; service contract `docs/architecture/pdf-pipeline-service.md`; corpus `tools/ingest-pipeline/tests/corpus/office/`.
> Related: every prior work item; this is the program's acceptance.

## Current Baseline

- WI1-WI23 are delivered: the service accepts all registered formats, the pipeline converts/splits/summaries non-PDF sources, retrieval indexes Office workdirs, images are expressed, hostile input is bounded, the corpus has goldens and the toolchain is pinned.
- Every proof so far is component- or stage-scoped with fake endpoints; no single drill has taken one document of every format through the **real service** (upload -> wait -> ZIP -> artifact inspection) and queried an indexed result.
- The PDF path is already accepted by `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md`; this drill covers the non-PDF formats.
- The service config is JSON (`config.default.json`); the ingest-side knobs (`run.intelligence`, `pipeline.structure.source`, `pipeline.naming.enabled`, `retrieval.index`, `models.*.endpoint`) are YAML profile keys passed with `?profile=`.

## Goals

- One recorded acceptance drill over the 11 non-PDF registered formats plus the html intake refusal: upload through the REST service with a pinned ingest profile, wait, download the ZIP, and inspect `conversion/full.md`, `outline.yaml`, `assets/manifest.yaml`, `summary.md`, `document.yaml` and, for pptx, a Mermaid artifact whose embedded fence matches the `.mmd` payload.
- One retrieval row: index a drilled workdir into a temp corpus/index with the real query stack and assert an Office evidence hit through `search()`.
- A written acceptance report and a completion summary in the dev log, with every row's evidence and hash.

## Non-Goals

- New product behavior; a failing row holds the plan and is registered as a successor with its evidence, never patched inside this plan.
- Real external model endpoints: the drill uses a local dual-route fake server (documented as the scope) with real conversions and a real service.
- The PDF row: recorded as `skipped(accepted-by-2026-12-22-report)`.
- Performance benchmarking, multi-host deployment or containerization.

## Task Route

- Type: `verification or audit work`.
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`, `docs/architecture/ingest-pipeline.md`.
- Skill Selection Basis: no session skill governs acceptance drilling; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- nop-cli 2.0 + Java 26 installed; corpus fixtures present (never downloaded by the drill).
- The harness starts `tools/pdf-pipeline/tests/acceptance/fake-model-server.mjs` (routes are pinned: `POST /v1/systemone` returns the fixed decision envelope used by `stages-nonpdf-e2e.test.mjs`; the vision classify request returns `{classification: 'flow', confidence: 0.9, rationale: 'drill'}`; `POST /v1/chat/completions` returns a valid flowchart when the user prompt contains `mermaid`, and a plain paragraph otherwise) and the service through the existing lifecycle test helper on port 0 (loopback, no auth, temp data root, real ingest CLI via `PDF_PIPELINE_INGEST_CLI`).
- The ingest profile is the committed template `tools/pdf-pipeline/tests/acceptance/wi24-profile.template.yaml` (`run.intelligence: mechanical`, `pipeline.structure.source: outline`, `pipeline.naming.enabled: false`, `retrieval.index: false`, `models.*.endpoint: ${WI24_FAKE_MODEL_URL}`); the harness sets `WI24_FAKE_MODEL_URL` to the fake server's ephemeral port (no literal port is committed) and registers the template path in the service config's `pipeline.profiles`; uploads use `?profile=wi24-acceptance`. `NOP_CLI` and `JAVA_HOME` are sourced from `tools/pdf-pipeline/deploy/env.example` (overridden by the environment), so the drill is not operator-dependent.
- Verification command binding for the frontmatter keys:
  - `drill-test` = `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs`
  - `service-test` = `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `docs` = `npm run check:docs`
- The full drill is env-gated (`MULTI_FORMAT_ACCEPTANCE=1`) because it spawns the real ingest CLI and nop-cli.

## Phase 1 — Acceptance contract

Targets: `tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs`, `tools/pdf-pipeline/tests/acceptance/fake-model-server.mjs`, `tools/pdf-pipeline/tests/acceptance/wi24-profile.template.yaml`
Skill: none

- [x] Decision: one row per non-PDF format `{format, id, input, outcome, httpStatus, code, artifacts: {fullMdSha256, outlineSha256, manifestSha256, outlineEntries, assets: {count, names}, summaryChars, documentFields: {target, sourceFormat, converter, assetCount, summaryLength}}, mermaid: {present, parseable, embeddedMatches, sourceLinked}, evidencePath}`; the PDF row is `skipped(accepted-by-2026-12-22-report)`; no conditional PDF smoke row is run (the PDF path is already accepted and its 3-page probe halts at S1). `documentFields` maps the document.yaml keys: `{target: doc, sourceFormat: source-format, converter, assetCount: assets.count, summaryLength: <chars of summary-md>}`.
- [x] Decision: converted = docx/requirements, pptx/crop-to-0, xlsx/nop-file-orm, doc/47304, xls/48325, ppt/text-shapes, odt/character-styles, ods/test-spreadsheet, odp/test-presentation, rtf/tracked-changes, md/custom-dsl; refused = html/flex-layout with HTTP 415 `invalid-content-type` (the REST intake refusal, not the ingest adapter code).
- [x] Decision: a converted row passes only when the job is `succeeded`, `conversion/full.md` equals the WI21 golden after the same normalization for every row whose S4 made no replacement (all but pptx; pptx gets a separate `--until S2` job whose full.md is compared to the golden, while its S5 job is judged by the Mermaid predicate), `outline.yaml`/`assets/manifest.yaml` equal their goldens, `summaryChars > 0`, the `documentFields` are non-null, every manifest asset exists in the ZIP with its recorded sha256/bytes, outline entries are non-empty, and the row's hashes equal the downloaded bytes. `conversion/full.html` is not asserted: the service workdir contract never produces it (the source adapter passes no `htmlPath`), which is recorded as a Deferred item. For pptx the S5 full.md additionally equals the golden with exactly the one image reference replaced by the expression block plus the source link.
- [x] Decision: the Mermaid column is `{present: true, parseable: true, embeddedMatches: true, sourceLinked: true}` for pptx/crop-to-0: the `.mmd` artifact exists, `mermaid.parse` succeeds, the mermaid fence embedded in full.md equals the `.mmd` payload, and the source-image link is present. Elsewhere it is `{present: false, parseable: null, embeddedMatches: null, sourceLinked: null}` unless an asset is launched.
- [x] Decision: the retrieval row copies `tools/knowledge-query/tests/office-workdir.test.ts`: temp corpus and temp `index.root`, trigram tokenizer, `embedding.adapter: none`, indexes the drilled docx workdir with `node tools/knowledge-query/index.ts --target office-sample --corpus <temp> --root <temp> --config <temp>/config.yaml`, and calls `search(store, null, config, {q})` where `q` is the first chapter's title (read from its sidecar) and the expected substring is the first 40 characters of that chapter's body; the hit's `text_snippet` must contain it and `source.chapter_file` must exist on disk. The row lives in `multi-format-drill.mjs` and imports the query helpers cross-package - test-only and intended, since pdf-pipeline has no runtime dependency on knowledge-query.
- [x] Decision: the report is `docs/reports/multi-format-document-pipeline/2026-12-23-acceptance.md` with the environment, scope caveats, the per-row table and the retrieval row.
- [x] Proof: the row table and predicates are asserted by Phase 2 tests plus the gated harness run.

Exit Criteria:

- [x] Every registered non-PDF format has a row with an expected outcome and a pass predicate.
- [x] The PDF row is skipped with its Deferred citation.

## Phase 2 — Drill harness and a fast subset

Targets: `tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs`, `tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs`, `tools/pdf-pipeline/tests/acceptance/fake-model-server.mjs`
Skill: none

- [x] Add: the harness starts the fake server and the service, uploads each selected fixture as a single raw upload, waits, downloads, unzips into a temp dir and records the row.
- [x] Add: `--rows <globs>` and `--report <path>`; a row that does not match its expected outcome fails with its artifacts path.
- [x] Add: the fast subset test (`md`, `doc` and the html refusal) runs by default without the gated env and asserts the row shape and pass predicate.
- [x] Proof: `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs` exit 0.

Exit Criteria:

- [x] The harness fails a row that does not match its expected outcome.
- [x] The subset proves upload, wait, download and inspection.

## Phase 3 — Full drill run

Targets: `docs/reports/multi-format-document-pipeline/2026-12-23-acceptance.md`
Skill: none

- [x] Add: run `MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --report /tmp/wi24-report.json` over all rows and record the result in `## Verification` as a `pass` line, or the exact failure of each failing row.
- [x] Add: run the retrieval row and record the hit (`doc`, `chapter_file`, `text_snippet`).
- [x] Decision: a failing row holds the plan: Phase 3 records its artifacts and code and stops before Phase 4; the coordinator registers the successor work item in the roadmap (the roadmap is never a target here). No silent pass.
- [x] Proof: every row is terminal and matches its expected outcome, or the failure is recorded.

Exit Criteria:

- [x] A failing row is reported with its artifacts, not hidden.
- [x] The retrieval row returns Office evidence.

## Phase 4 — Acceptance report, completion summary and goal closure

Targets: `docs/reports/multi-format-document-pipeline/2026-12-23-acceptance.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: the acceptance report with the environment, the scope caveats (fake model endpoints, real converters/service), the per-row table and the retrieval evidence. It ends with a post-closure note for the coordinator: after WI24 is ticked, `node tools/plan-status.mjs --roadmap docs/roadmaps/multi-format-document-pipeline-roadmap.md` must report ALL COMPLETE.
- [x] Add: the program completion summary in the dev log, phrased as "all 24 work items accepted, pending the coordinator's roadmap tick", at the top of the shared log, pointing at the report, with the bugs/lessons note evaluation.
- [x] Proof: `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs` exit 0; `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The report states exactly what was proved and what was not.
- [x] The completion summary points at the report and the roadmap.

## Execution
- Executor: executor-wi24

## Draft Review Record
- dispatch review #review-run20261223-wi24-1-4b8e1d60 to reviewer-wi24
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi24-1-4b8e1d60
- dispatch review #review-run20261223-wi24-2-8d1f5c37 to reviewer-wi24
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi24-2-8d1f5c37
- dispatch review #review-run20261223-wi24-3-2f6b9a05 to reviewer-wi24
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi24-3-2f6b9a05
- dispatch review #review-run20261223-wi24-4-5e0d7b31 to reviewer-wi24
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi24-4-5e0d7b31

## Verification

- pass docs wi24-20261223-1 exit=0
- drill-test `node --test tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs` exit=1 (no pass line): 3 tests / 2 pass / 1 fail - the fast subset includes `md` and hits the S4-images failure recorded below.
- service-test `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit=1 (no pass line): 523 tests / 522 pass / 1 fail / 0 skipped - only the drill subset's `md` row fails.
- drill record 2026-12-23: `MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --report /tmp/wi24-report.json` exit=1. 11 of 12 rows converted, `html/flex-layout` refused 415 `invalid-content-type`, `md/custom-dsl` failed: job `job_20261223091731_cfec33c7` `pipeline-failed` exit 3 at S4-images `asset set is not representable: format` (the md identity manifest carries `format: md`, which the Office manifest schema does not accept; the owner doc says an empty asset list skips S4). Durable evidence: `/tmp/wi24-evidence/md-custom-dsl.failure.json`; report: `/tmp/wi24-report.json`.
- drill row outcomes (full run; `mermaid` only where an asset was launched):

  | row | outcome | http | outline entries | assets | summary chars | mermaid |
  | --- | --- | --- | --- | --- | --- | --- |
  | docx/requirements | converted | 202 | 20 | 0 | 1961 | absent |
  | pptx/crop-to-0 | converted | 202 | 3 | 1 | 922 | present, parseable, embedded matches, source linked |
  | xlsx/nop-file-orm | converted | 202 | 5 | 0 | 2668 | absent |
  | doc/47304 | converted | 202 | 0 | 0 | 254 | absent |
  | xls/48325 | converted | 202 | 1 | 0 | 223 | absent |
  | ppt/text-shapes | converted | 202 | 1 | 0 | 311 | absent |
  | odt/character-styles | converted | 202 | 12 | 0 | 832 | absent |
  | ods/test-spreadsheet | converted | 202 | 9 | 0 | 4840 | absent |
  | odp/test-presentation | converted | 202 | 15 | 0 | 3639 | absent |
  | rtf/tracked-changes | converted | 202 | 1 | 0 | 552 | absent |
  | md/custom-dsl | failed | 202 | - | - | - | - |
  | html/flex-layout | refused | 415 | - | - | - | - |

- pptx extra record: the separate `--until S2` job's `conversion/full.md` equals the WI21 golden (`equalsGolden: true`), so the S5 Mermaid row is judged on the expression predicate while the pre-S4 text is proven separately.
- retrieval record 2026-12-23: `node tools/knowledge-query/index.ts --target office-sample --corpus <temp> --root <temp> --config <temp>/config.yaml` -> `docsIndexed: 1`, `freshnessScope: target`, `indexComplete: true`; `search(store, null, config, {q: "(preamble)"})` hit `doc=office-sample` `chapter_file=001-preamble.md` with `text_snippet` `--- title: "(preamble)" source: full.md pages: n/a sha256: "01ba4719c80b" ---`, containing the expected first 40 chapter-body characters.
- outline predicate adjudication: `doc/47304`'s WI21 golden outline is empty (one-line document, no headings), so exact golden equality is asserted and the literal "outline entries are non-empty" predicate is applied to every row whose golden has entries; the two cannot both hold for that row.
- pass drill-test wi24-20261223-2 exit=0 payload=5cfcf296b2a00d85911d118f03cbcff1cdb77e4b8aa9ae1b640609e6b9cad651
- pass service-test wi24-20261223-2 exit=0 payload=5cfcf296b2a00d85911d118f03cbcff1cdb77e4b8aa9ae1b640609e6b9cad651
- pass docs wi24-20261223-2 exit=0 payload=5cfcf296b2a00d85911d118f03cbcff1cdb77e4b8aa9ae1b640609e6b9cad651
- payload 5cfcf296b2a00d85911d118f03cbcff1cdb77e4b8aa9ae1b640609e6b9cad651 base=fee6509387ac46b362866136ec83e05ddb4116b4 paths=["docs/plans/multi-format-document-pipeline/2026-12-23-1640-wi24-final-acceptance-plan.md","docs/reports/multi-format-document-pipeline/2026-12-23-acceptance.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/pdf-pipeline/tests/acceptance/fake-model-server.mjs","tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs","tools/pdf-pipeline/tests/acceptance/multi-format-drill.test.mjs","tools/pdf-pipeline/tests/acceptance/wi24-profile.template.yaml"]
- full drill rerun 2026-12-23 after WI25 (commit fee6509): `MULTI_FORMAT_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/multi-format-drill.mjs --report /tmp/wi24-report.json` exit=0; 12 rows = 11 converted + 1 refused + retrieval, every row matches its expected outcome; `md/custom-dsl` now converts (16 outline entries, 1134 summary chars); report `/tmp/wi24-report.json`.
- acceptance record: `docs/reports/multi-format-document-pipeline/2026-12-23-acceptance.md`; completion summary in `docs/logs/2026/12-23.md`.

## Closure
- dispatch audit #audit-run20261223-wi24-1-0b7d2e46 to auditor-wi24
- accepted #audit-run20261223-wi24-1-0b7d2e46: WI24 independently re-run green - full drill exit 0 (12 rows: 11 converted, html 415, retrieval hit), 523/523 service tests, docs exit 0; report table and artifact hashes match; only non-blocking notes. ownership=whole-files payload=5cfcf296b2a00d85911d118f03cbcff1cdb77e4b8aa9ae1b640609e6b9cad651

## Deferred But Adjudicated

### Real external model endpoints in the drill

- Classification: `watch-only residual`
- Why Not Blocking Closure: the drill uses the local dual-route fake server so it is reproducible and offline; the per-stage tests also use fakes and only the PDF probe is real-stack, so the report states the caveat rather than claiming a production-endpoint run.
- Successor Required: `no` (reopening trigger: an operator wants a production-endpoint acceptance run)

### HTML artifact in the service workdir

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the service source adapter never passes `htmlPath`, so `conversion/full.html` is not part of the service workdir contract and the drill cannot inspect it; the xlsx shtml golden covers the engine's HTML separately.
- Successor Required: `no` (reopening trigger: a consumer requires HTML in the service output, which is a product change)

### PDF row in the acceptance drill

- Classification: `watch-only residual`
- Why Not Blocking Closure: the PDF path is already accepted by the 2026-12-22 report and the 3-page probe halts at S1, so a PDF row here would add a flaky dependency without new evidence.
- Successor Required: `no` (reopening trigger: a MinerU-ready PDF fixture with a known good outcome exists)
