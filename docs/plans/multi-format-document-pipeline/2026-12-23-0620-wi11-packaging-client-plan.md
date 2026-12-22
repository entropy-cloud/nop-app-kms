---
status: active
mission: multi-format-document-pipeline
work-item: M1-WI11
verify: [service-test, docs]
---

# multi-format-wi11-packaging-client Multi-format packaging, publication and client

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M1-WI11; service owner `docs/architecture/pdf-pipeline-service.md`; intake contract `docs/plans/multi-format-document-pipeline/2026-12-23-0530-wi10-service-intake-plan.md`.
> Related: WI10 made intake multi-format; this plan finishes the delivery surfaces.

## Current Baseline

- WI10 is delivered (`7ab814a`): the service accepts every registered format, records `input.format`/`input.detectedBy` and `result.converter`, and capabilities/OpenAPI derive from the registry.
- `src/packager.mjs` builds `_pipeline/manifest.json` with `input.filename/sha256/size` and `options`, but no format, converter or asset summary.
- `src/publish.mjs` copies a workdir into `analyzed/` and runs the configured index command; `result.published` is `{status,target,at,index,error}` with no format.
- `client.mjs` still hardcodes `Content-Type: application/pdf` for raw uploads (`:711`) and multipart parts (`:211`), so only PDFs can be sent.
- Batch intake already creates grouped child jobs from multipart parts; mixed formats are accepted by the service but untested through the client.

## Goals

- The ZIP manifest carries `format`, `detectedBy`, `converter` and an asset summary (count/bytes from the packaged `media/` and `images/assets/` files), all path-free.
- Publication records the document format and its index handoff works for a non-PDF workdir (proved with a stub indexer).
- The client infers each file's content type from the registry and uploads mixed-format batches.

## Non-Goals

- Office retrieval-index quality (WI19) or acceptance (WI20).
- New intake formats or magic rules (WI10).
- Changing the ZIP layout, the `_pipeline/manifest.json` location or the batch grouping contract.
- Adding npm dependencies.
- Client-side conversion or validation beyond the extension/content-type mapping.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`, `tools/pdf-pipeline/README.md`.
- Skill Selection Basis: no session skill governs the service delivery surfaces; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- No Java or nop-cli: the worker and ingest CLI are faked with `tests/fixtures/fake-ingest.mjs`; publication uses a stub index command.
- Verification command binding for the frontmatter keys:
  - `service-test` = `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `docs` = `npm run check:docs`
- No data migration; existing PDF job records and manifests stay readable (new manifest fields are additive).

## Phase 1 — Delivery contract

Targets: `tools/pdf-pipeline/src/packager.mjs`, `tools/pdf-pipeline/src/publish.mjs`, `tools/pdf-pipeline/src/job.mjs`
Skill: none

- [x] Decision: the ZIP manifest shape is exactly `input: {filename, sha256, size, format: string, detectedBy: string}`, top-level `converter: {engine: string, version: string} | null`, and top-level `assets: {count: int, bytes: int}` counted recursively over `media/` and `images/assets/` (PDF assets live in the latter). For a PDF: `format: 'pdf'`, the default `detectedBy`, `converter: null`; for an Office job: its format and the converter read from `conversion/meta.yaml`. No YAML is read by the packager and no absolute path enters the manifest.
- [x] Decision: the converter is read by the worker from the expected workdir **before packaging** (today `packageJob` runs at `worker.mjs:370` and `result.converter` is written at `:389-396`) and passed into the packager; the worker test proves the manifest's `converter` (from `result-manifest.json`), not the pre-existing `result.converter`.
- [x] Decision: `result.published` gains `format` (the job input format) and keeps its closed error vocabulary; `validateJobRecord` treats it as optional, `toJobResource` projects it as `pdf` when absent for old records, and `jobs-api.test.mjs` covers both shapes.
- [x] Decision: an older `result-manifest.json` read back without the new fields defaults to `input.format: 'pdf'`, `converter: null`, `assets: {count: 0, bytes: 0}`; no reader rejects a legacy manifest. `MANIFEST_SCHEMA_VERSION` stays `1` because the fields are additive (a bump would make `validateManifest` reject old manifests), and a `/files` jobs-api case proves an old manifest still serves.
- [x] Decision: the index handoff is format-agnostic - it runs the configured command for any published workdir - and Office index quality is WI19's; this plan only proves the handoff is invoked for a non-PDF publication with a stub.
- [x] Decision: the client maps a filename extension to `contentTypesFor(format)[0]` through `src/formats.mjs`, refuses an unregistered file with a usage error before any request, and sends each multipart part with its own canonical content type. `--filename`, when given, is normalized by replacing its last extension with `extensionFor(format)` (appending when absent), for raw and single-part multipart uploads alike, so a content type and filename can never disagree.
- [x] Decision: a mixed-format batch is one `POST /v1/jobs` with several `file` parts; `target`/`filename` stay refused for more than one part.
- [x] Proof: the contract fields are asserted by the Phase 2-3 tests.

Exit Criteria:

- [x] Every new field has a type, a default and a source.
- [x] No absolute path enters the manifest or publication record.

## Phase 2 — Packager and publication

Targets: `tools/pdf-pipeline/src/packager.mjs`, `tools/pdf-pipeline/src/publish.mjs`, `tools/pdf-pipeline/src/worker.mjs`, `tools/pdf-pipeline/tests/packager.test.mjs`, `tools/pdf-pipeline/tests/publish.test.mjs`, `tools/pdf-pipeline/tests/worker.test.mjs`
Skill: none

- [x] Fix: the packager writes the Phase 1 manifest fields from an explicit `converter` argument; the asset summary counts regular files under `media/` and `images/assets/`. `packager.test.mjs:122`'s whole-manifest deep-equal is updated with the PDF defaults, and the worker test proves the converter is present for a non-PDF job.
- [x] Fix: the publication result carries `format`; the record validation accepts it; an Office target publishes and hands off to the stub index command, and an index failure still never changes the copy outcome.
- [x] Add: tests for a PDF manifest (expects `converter: null` and assets counted from `images/assets/`) and a docx manifest (expects a populated converter and assets from `media/`), a published non-PDF job with the stub indexer, and the manifest determinism.
- [x] Proof: `node --test tools/pdf-pipeline/tests/packager.test.mjs tools/pdf-pipeline/tests/publish.test.mjs tools/pdf-pipeline/tests/worker.test.mjs` exit 0.

Exit Criteria:

- [x] A non-PDF job's manifest and publication record identify the format and converter.
- [x] The index handoff is invoked for a non-PDF publication.

## Phase 3 — Client and batch intake

Targets: `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`, `tools/pdf-pipeline/tests/batches.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`
Skill: none

- [x] Fix: raw upload and multipart parts use the per-file canonical content type from the registry; the filename sanitizer receives the file's format.
- [x] Fix: the client refuses an unregistered extension with a usage error (exit 2) before opening a connection.
- [x] Add: a table-driven client test over `FORMATS` asserting each extension maps to `contentTypesFor(format)[0]` for raw and multipart uploads, plus one docx, one pdf, a mixed docx+pdf batch against the fake server (grouped child jobs and the aggregate view), and the html refusal.
- [x] Proof: `node --test tools/pdf-pipeline/tests/client.test.mjs tools/pdf-pipeline/tests/batches.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exit 0.

Exit Criteria:

- [x] Every registered format can be uploaded by the client without a hardcoded content type.
- [x] A mixed batch is one grouped upload, not two jobs.

## Phase 4 — E2E, owner doc and final verification

Targets: `tools/pdf-pipeline/tests/lifecycle.test.mjs`, `docs/architecture/pdf-pipeline-service.md`, `tools/pdf-pipeline/README.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: a lifecycle drill that uploads a mixed docx+pdf batch through the client, waits, asserts each child through `GET /v1/jobs/{id}` and its own per-job ZIP `_pipeline/manifest.json` (the grouped ZIP does not carry per-job manifests), and checks the grouped ZIP contains both children.
- [x] Add: owner doc Packaging/Publication/Agent Client sections updated with the manifest fields, the format in the publication record and the client content-type mapping; README examples updated.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Existing PDF assertions remain green.
- [x] Mixed-format batch delivery is proved end to end.

## Execution
- Executor: executor-wi11

## Draft Review Record
- dispatch review #review-run20261223-wi11-1-8e4b2c06 to reviewer-wi11
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi11-1-8e4b2c06
- dispatch review #review-run20261223-wi11-2-9d0f4e38 to reviewer-wi11
- 2026-12-23：iteration 2，共识 pass #review-run20261223-wi11-2-9d0f4e38

## Verification

- pass service-test ae206b08-9c09-4f18-ae0f-7761e8eaad1b exit=0 payload=3514a97688a368c325267fcba785a8359272b3142c2204827de6cfdf649a6a7a
- pass docs ae206b08-9c09-4f18-ae0f-7761e8eaad1b exit=0 payload=3514a97688a368c325267fcba785a8359272b3142c2204827de6cfdf649a6a7a
- payload 3514a97688a368c325267fcba785a8359272b3142c2204827de6cfdf649a6a7a base=7ab814a2d74470e82ee284417c61c390f65a1ae6 paths=["docs/architecture/pdf-pipeline-service.md","docs/plans/multi-format-document-pipeline/2026-12-23-0620-wi11-packaging-client-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/client.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/packager.mjs","tools/pdf-pipeline/src/publish.mjs","tools/pdf-pipeline/src/worker.mjs","tools/pdf-pipeline/tests/batches.test.mjs","tools/pdf-pipeline/tests/client.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/packager.test.mjs","tools/pdf-pipeline/tests/publish.test.mjs","tools/pdf-pipeline/tests/worker.test.mjs"]
- evidence service-test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` -> 493 tests, 493 pass, 0 fail, 0 skipped; includes the new manifest, publication-format, client format-mapping, mixed-batch and lifecycle cases.
- evidence service-test scoped: Phase 2 `node --test tools/pdf-pipeline/tests/packager.test.mjs tools/pdf-pipeline/tests/publish.test.mjs tools/pdf-pipeline/tests/worker.test.mjs` -> 45 tests, 45 pass, 0 fail; Phase 3 `node --test tools/pdf-pipeline/tests/client.test.mjs tools/pdf-pipeline/tests/batches.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` -> 131 tests, 131 pass, 0 fail.
- evidence docs: `npm run check:docs` -> check-doc-references 90 active docs (classifications local 842, external 22, example 129, source 1, optional-source 1), check-doc-timeliness 76 docs with no syntax-pattern findings, check-docs-garbled scanned 270 files (heuristic, non-blocking).
- evidence baseline: the pre-change full run was 479 tests with 1 failure in `worker.test.mjs` (the timeout case raced child startup: SIGTERM arrived before the fixture's handler was installed; 4 of 5 isolated runs failed). The race was fixed in this plan by raising that case's deadline to 1500 ms; the final full suite is 493/493.
- evidence targets: `tools/pdf-pipeline/src/jobs.mjs` was touched because `toJobResource` and the `/files` manifest reader live there (Phase 1 decisions 3-4); it is not listed in the phase Targets.

## Closure
- dispatch audit #audit-run20261223-wi11-1-5e2c8b40 to auditor-wi11
- accepted #audit-run20261223-wi11-1-5e2c8b40: 4 phases/1 surface landed; independently reran 493/493 service tests, 45/45 and 131/131 scoped, and check:docs exit 0; exact manifest format/converter/assets contract, converter read once before packaging, pdf-defaulted published format, legacy manifests at schema 1, registry-driven client types with `--filename` normalization, mixed batch as one grouped upload with per-child ZIP manifests; PDF assertions intact, zero dependencies; only non-blocking target-list, test-hardening, receipt and payload-snapshot nits. ownership=whole-files payload=3514a97688a368c325267fcba785a8359272b3142c2204827de6cfdf649a6a7a

## Deferred But Adjudicated

### Office index quality

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: this plan proves the handoff is invoked for a non-PDF publication; whether Office chapters retrieve well is WI18/WI19's validation.
- Successor Required: `yes` (WI18, WI19)
