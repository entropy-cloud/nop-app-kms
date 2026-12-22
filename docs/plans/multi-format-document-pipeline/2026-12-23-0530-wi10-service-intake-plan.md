---
status: active
mission: multi-format-document-pipeline
work-item: M1-WI10
verify: [service-test, docs]
---

# multi-format-wi10-service-intake Multi-format intake contract in the REST service

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M1-WI10; service owner `docs/architecture/pdf-pipeline-service.md`; source adapter `docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md`; canonical workdir `docs/plans/multi-format-document-pipeline/2026-12-23-0300-wi6-canonical-output-plan.md`.
> Related: WI11 owns packaging/publication plus the client and mixed-batch surfaces.

## Current Baseline

- The REST service is complete and PDF-only: `src/upload.mjs` requires `application/pdf` and the `%PDF-` magic, `sanitizeFilename` forces `.pdf`, `src/job.mjs` validates `input.filename.endsWith('.pdf')` and `input.contentType === 'application/pdf'`, and capabilities/OpenAPI advertise only that content type.
- The ingest pipeline accepts docx/pptx/xlsx/doc/xls/ppt/odt/ods/odp/rtf/md (html refused) through its source adapter (`3d64d5f`, `5abfeef`), but the service cannot hand those files over.
- `pdfStem` (strip `.pdf`) is duplicated in `src/jobs.mjs`, `src/runner.mjs` and `src/worker.mjs`; the ingest side has a registry-aware `sourceStem`.
- The worker spawns the ingest CLI with the stored input path, so it is format-agnostic; the intake contract is the gap.
- The service is zero-dependency by design (JSON config, no YAML parser); no npm package may be added.

## Goals

- One format registry that drives upload validation, filename/stem handling, job-record validation, capabilities and OpenAPI.
- Extension + content-type + magic dispatch for pdf/docx/xlsx/pptx/doc/xls/ppt/odt/ods/odp/rtf/md, with stable refusals for html and unknown types, and explicit per-format upload limits.
- The job input records the detected format and the job result records the converter provenance from `conversion/meta.yaml` (path-free).
- PDF behavior and its existing assertions stay valid.

## Non-Goals

- Packaging/publication changes, the client's non-PDF content-type inference and mixed-format batch e2e (WI11).
- Office retrieval indexing (WI19) or acceptance (WI20).
- Deep document validation: the service checks container family and magic; the ingest pipeline owns full parsing.
- Adding npm dependencies or an HTTP engine mode.
- Changing the `pdf-pipeline` package name or its route shapes beyond the advertised content types.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`, `tools/pdf-pipeline/README.md`.
- Skill Selection Basis: no session skill governs the service intake; `Skill: none`. The `office` skill is for producing Office deliverables, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- No Java or nop-cli for the service tests: the worker and ingest CLI are faked with `tests/fixtures/fake-ingest.mjs`.
- The registry consistency test imports `tools/ingest-pipeline/src/core/source-adapter.mjs`, so `pnpm -C tools/ingest-pipeline install` must have run (test-only cross-package import; the service runtime stays zero-dependency).
- Verification command binding for the frontmatter keys:
  - `service-test` = `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `docs` = `npm run check:docs`
- No data migration; existing PDF job records stay valid.

## Phase 1 — Format registry and contract

Targets: `tools/pdf-pipeline/src/formats.mjs`, `tools/pdf-pipeline/src/contract.mjs`, `tools/pdf-pipeline/tests/formats.test.mjs`
Skill: none

- [x] Add: `FORMATS` with one entry per format `{format, extensions, contentTypes, container, magic}`: `pdf` (pdf, `%PDF-`), `docx/xlsx/pptx/odt/ods/odp` (zip, `PK\x03\x04`), `doc/xls/ppt` (cfb, `\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1`), `rtf` (`{\rtf`), `md` (text, no magic). The content types are exactly: pdf `application/pdf`; docx `application/vnd.openxmlformats-officedocument.wordprocessingml.document`; xlsx `...spreadsheetml.sheet`; pptx `...presentationml.presentation`; doc `application/msword`; xls `application/vnd.ms-excel`; ppt `application/vnd.ms-powerpoint`; odt `application/vnd.oasis.opendocument.text`; ods `...spreadsheet`; odp `...presentation`; rtf `application/rtf` + `text/rtf`; md `text/markdown` + `text/x-markdown` + `text/plain`. `html` is not registered and is refused as `invalid-content-type`.
- [x] Add: helpers `formatOfFilename(name)`, `formatOfContentType(type)`, `contentTypesFor(format)`, `extensionFor(format)`, `sourceStem(name)` (strips any registered extension case-insensitively) and `detectFormat({filename, contentType, prefix})` returning `{format, detectedBy}` or a refusal (`unknown-format`, `magic-mismatch`, `ambiguous-format`).
- [x] Decision: format identity comes from content type + filename extension; magic only validates the container family. A mismatch is `invalid-format` detail `magic-mismatch`; conflicting identities are `invalid-format` detail `ambiguous-format`; an unregistered content type stays `invalid-content-type` (the existing PDF assertions keep their code).
- [x] Add: the consistency test imports `SOURCE_FORMATS` and asserts the registry equals `SOURCE_FORMATS` minus `html` (the ingest list already contains `pdf`), with the install prerequisite stated.
- [x] Proof: `node --test tools/pdf-pipeline/tests/formats.test.mjs` exit 0.

Exit Criteria:

- [x] One registry is the only format table in the service.
- [x] Every registered format has an extension, a content type, a container and a magic rule.

## Phase 2 — Upload intake

Targets: `tools/pdf-pipeline/src/upload.mjs`, `tools/pdf-pipeline/src/multipart.mjs`, `tools/pdf-pipeline/src/errors.mjs`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/tests/upload.test.mjs`, `tools/pdf-pipeline/tests/multipart.test.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`
Skill: none

- [x] Fix: `sanitizeFilename(raw, format = 'pdf')` keeps a registered extension or appends `extensionFor(format)` when absent; the stem budget is `184 - extensionFor(format).length` (so `.docx` cannot produce a 185-byte name that `validateJobRecord` later rejects), control-character stripping stays, and the existing one-argument calls keep returning `.pdf`. A long-name test covers every extension.
- [x] Fix: raw requests require a registered Content-Type (a raw request with none stays `invalid-content-type`); multipart parts may infer from the filename when their type is missing or `application/octet-stream` (a part with neither is `invalid-content-type`). An unregistered extension under a registered content type is replaced by `extensionFor(format)` (so `../../evil.txt` + `application/pdf` still yields `evil.txt.pdf`). Magic is validated against the buffered prefix, and `{format, contentType: contentTypesFor(format)[0], filename}` records the registry's canonical type; `detectedBy` is the matching value from `content-type+extension | content-type | filename-extension`.
- [x] Fix: `limits.maxUploadBytesByFormat` is a concrete map for all registered formats in `config.default.json` and is deliberately **not** a `LIMIT_KEYS` entry (that list requires positive integers and would reject a map); `config.mjs` validates it in a separate branch after the normal deep merge, so a partial user map is merged over the defaults and the merged map must be a positive integer for every registered format. The effective limit is `maxUploadBytesByFormat[format]` with `maxUploadBytes` as the fallback.
- [x] Fix: html and unknown extensions are `invalid-content-type`; a magic/extension mismatch is `invalid-pdf` when the detected format is `pdf` (existing assertions keep their code) and `invalid-format` otherwise. `invalid-format` is registered in `errors.mjs` (`ERROR_CODES` + `ERROR_STATUS`, HTTP 400), so it is not a 500 or an OpenAPI hole. A zero-byte body stays `upload-empty`; an oversize body stays `upload-too-large` with the resolved limit.
- [x] Add: tests for every format's magic acceptance and rejection (a `.docx` starting with `%PDF-` is refused), html refusal, per-format limit resolution, filename sanitization per format, a part with no content type but a registered filename, and `ambiguous-format`.
- [x] Proof: `node --test tools/pdf-pipeline/tests/upload.test.mjs tools/pdf-pipeline/tests/multipart.test.mjs tools/pdf-pipeline/tests/config.test.mjs` exit 0.

Exit Criteria:

- [x] The uploaded format is recorded and never inferred again later.
- [x] A rejected upload leaves no temp file.

## Phase 3 — Job record, stems, capabilities and OpenAPI

Targets: `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/runner.mjs`, `tools/pdf-pipeline/src/worker.mjs`, `tools/pdf-pipeline/src/meta-yaml.mjs`, `tools/pdf-pipeline/src/capabilities.mjs`, `tools/pdf-pipeline/src/openapi.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`, `tools/pdf-pipeline/tests/worker.test.mjs`, `tools/pdf-pipeline/tests/discovery.test.mjs`, `tools/pdf-pipeline/tests/meta-yaml.test.mjs`
Skill: none

- [x] Fix: `validateJobRecord` accepts every registered `input.format`/`input.contentType`/extension pair (case-insensitive extension, so `report.PDF` is valid) and keeps rejecting a separator, control characters, an over-length name or an unregistered format. A stored record without `input.format`/`input.detectedBy` defaults to `pdf` / `content-type+extension`.
- [x] Fix: `jobs.mjs`, `runner.mjs` and `worker.mjs` use `sourceStem` from `formats.mjs` instead of their local `pdfStem`; the workdir, default target and resume check agree with the ingest side.
- [x] Add: `input.format` and `input.detectedBy` (closed set `content-type+extension | content-type | filename-extension`) to the job resource, both optional with `pdf` defaults for stored records (like `batchId`/`callback`, no schemaVersion bump); after a successful run the worker reads `conversion/meta.yaml` from the workdir it already packages (`packaged.workdir`) and records `result.converter = {engine, version}` (non-empty strings without path separators; null when the file is absent, malformed or unreadable, never changing the job status). A minimal tested YAML-subset reader (`src/meta-yaml.mjs` + `tests/meta-yaml.test.mjs`) reads only the nested `converter:` scalars because the service has no YAML dependency.
- [x] Add: capabilities advertise `formats: [{format, extensions, contentTypes, maxUploadBytes}]`; OpenAPI derives the upload request content map from the registry.
- [x] Add: tests for a non-PDF job record round trip, converter provenance (present, absent, malformed), capabilities/OpenAPI consistency and the stem helper.
- [x] Proof: `node --test tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/worker.test.mjs tools/pdf-pipeline/tests/discovery.test.mjs tools/pdf-pipeline/tests/meta-yaml.test.mjs` exit 0.

Exit Criteria:

- [x] A non-PDF job carries its format from intake to the job resource.
- [x] The converter provenance is path-free and never changes a succeeded status.

## Phase 4 — End-to-end, owner doc and final verification

Targets: `tools/pdf-pipeline/tests/lifecycle.test.mjs`, `tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs`, `docs/architecture/pdf-pipeline-service.md`, `tools/pdf-pipeline/README.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: a lifecycle drill that uploads one docx and one pdf as separate jobs (fake ingest), waits, downloads both ZIPs and asserts both succeed with the docx job recording its format and converter; the docx ZIP is unzipped and must contain `conversion/meta.yaml` and `conversion/full.md`, tying the converter assertion to real output. The fake ingest is updated to stem by registered extension and to write `conversion/meta.yaml` for a non-PDF job.
- [x] Add: owner doc Upload/Job resource/Capabilities/Errors sections updated with the registry, per-format limits, provenance and the new `invalid-format` code; README curl examples updated.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] Existing PDF assertions are unchanged and green.
- [x] A non-PDF job is proved end to end.

## Execution
- Executor: executor-wi10

## Draft Review Record
- dispatch review #review-run20261223-wi10-1-6d3a9f52 to reviewer-wi10
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi10-1-6d3a9f52
- dispatch review #review-run20261223-wi10-2-c4e8b706 to reviewer-wi10
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi10-2-c4e8b706
- dispatch review #review-run20261223-wi10-3-8f5d2a19 to reviewer-wi10
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi10-3-8f5d2a19
- dispatch review #review-run20261223-wi10-4-0b7c3e85 to reviewer-wi10
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi10-4-0b7c3e85

## Verification

- pass service-test 1f9c3d4c-22d2-4eab-9c0b-2fd81b5bdf55 exit=0 payload=10d82f5d3ffb7a4a4b1597d7e19c7cd3f7e4506dffbf3af906459858ea279b70
- pass docs 1f9c3d4c-22d2-4eab-9c0b-2fd81b5bdf55 exit=0 payload=10d82f5d3ffb7a4a4b1597d7e19c7cd3f7e4506dffbf3af906459858ea279b70
- payload 10d82f5d3ffb7a4a4b1597d7e19c7cd3f7e4506dffbf3af906459858ea279b70 base=1f83ac368ec0630de2cad8913d59c0501ecfe5ca paths=["docs/architecture/pdf-pipeline-service.md","docs/plans/multi-format-document-pipeline/2026-12-23-0530-wi10-service-intake-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/src/capabilities.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/contract.mjs","tools/pdf-pipeline/src/errors.mjs","tools/pdf-pipeline/src/formats.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/meta-yaml.mjs","tools/pdf-pipeline/src/multipart.mjs","tools/pdf-pipeline/src/openapi.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/runner.mjs","tools/pdf-pipeline/src/upload.mjs","tools/pdf-pipeline/src/worker.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs","tools/pdf-pipeline/tests/formats.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/meta-yaml.test.mjs","tools/pdf-pipeline/tests/multipart.test.mjs","tools/pdf-pipeline/tests/upload.test.mjs","tools/pdf-pipeline/tests/worker.test.mjs"]
- evidence service-test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` -> 479 tests, 479 pass, 0 fail, 0 skipped; includes the new `formats`, `meta-yaml`, `upload`, `multipart`, `jobs-api`, `worker`, `discovery`, `config` and `lifecycle` cases.
- evidence docs: `npm run check:docs` -> check-doc-references 90 active docs (842 local, 22 external, 128 example, 1 source, 1 optional-source), check-doc-timeliness 76 docs with no syntax-pattern findings, check-docs-garbled scanned 269 files (heuristic, non-blocking).
- evidence baseline: one pre-existing `store.test.mjs` lock-takeover timing flake appeared in the first baseline run; the file alone passes 62/62 and the final full suite is 479/479, so it is unrelated to this intake change.

## Closure
- dispatch audit #audit-run20261223-wi10-1-2a9e6d43 to auditor-wi10
- accepted #audit-run20261223-wi10-1-2a9e6d43: 4 phases/1 surface landed; independently reran 479/479 service tests and check:docs exit 0; registry equals SOURCE_FORMATS minus html, per-format limits validated outside LIMIT_KEYS, canonical intake identity, sourceStem everywhere, path-free null-safe converter provenance from the packaged workdir; PDF invalid-pdf/415/evil.txt.pdf assertions intact; zero dependencies and test-only ingest import; roadmap WI10 unticked, no commit; only non-blocking owner-doc wording nits. ownership=whole-files payload=10d82f5d3ffb7a4a4b1597d7e19c7cd3f7e4506dffbf3af906459858ea279b70

## Deferred But Adjudicated

### HTML intake

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: already adjudicated by WI7's Deferred item - the ingest source adapter refuses HTML until a vetted converter lands; the service keeps refusing it as `invalid-content-type`.
- Successor Required: `no`

### Converter provenance location

- Classification: `watch-only residual`
- Why Not Blocking Closure: the roadmap says the job input records converter provenance, but the converter is known only after the run; it is recorded in `result.converter` so `input` stays immutable at intake. Reopen if a consumer needs it on the input.
- Successor Required: `no`

### Markdown magic

- Classification: `watch-only residual`
- Why Not Blocking Closure: `md` has no magic, so arbitrary bytes under `.md` are accepted by the intake; the ingest pipeline's parser is the authority that rejects them. Reopen if the service must refuse non-text markdown at intake.
- Successor Required: `no`
