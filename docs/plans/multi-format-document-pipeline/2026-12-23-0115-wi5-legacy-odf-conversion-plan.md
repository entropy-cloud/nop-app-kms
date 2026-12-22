---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI5
verify: [legacy-test, package-test, docs]
---

# multi-format-wi5-legacy-odf-conversion Legacy and ODF conversion through JS parsers

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI5; corpus contract `tools/ingest-pipeline/tests/corpus/office/README.md`; output contract from `docs/plans/multi-format-document-pipeline/2026-12-23-0030-wi4-ooxml-assets-plan.md`.
> Related: WI4 delivered `convertOffice` and the manifest; WI6 owns the final canonical workdir contract.

## Current Baseline

- WI4 is delivered (`d0ed115`): `src/core/{zip-reader,office-assets,office-convert}.mjs` produce `out.md`, `media/` and a deterministic `assets/manifest.yaml` for OOXML.
- The corpus holds two downloads and one fixture for doc/xls/ppt/odt; it has no ods/odp/rtf entries (`tools/ingest-pipeline/tests/corpus/office/`).
- No legacy or ODF adapter, no chosen JS dependency and no support matrix exist.
- `nop-cli` has no converter for these formats (WI2 matrix: 12 unsupported rows), so the WI2 matrix rows stay honest only if WI5 records its own library-backed outcomes.
- A scratch probe on 2026-12-23 (outside the repo, not committed) found: `officeparser` 8.4.1 parses the ODT fixture into an AST; `xlsx` 0.18.5 opens the `.xls` fixture; `ppt-to-text` runs but the corpus slides carry no extractable text; `word-extractor` rejects both corpus `.doc` files because they are Word 6/95 (FIB magic `0xA5DC`), not Word 97. This is why the plan starts with an evaluation phase instead of a fixed library list.

## Goals

- Cover the closed format set `doc, xls, ppt, odt, ods, odp, rtf` with one vetted pure-JS library per family, or a recorded refusal.
- `convertLegacy(...)` producing the same output contract as WI4 (`out.md`, `media/`, `assets/manifest.yaml`) with library provenance.
- A recorded evaluation (license, dependencies, Node 25, determinism, output quality) and a support decision per format.
- The existing matrix surface extended to legacy formats, with a deliberate re-baseline and `--verify` coverage.
- Tests over the corpus fixtures that run offline after one install.

## Non-Goals

- OOXML or PDF conversion (WI3/WI4 and the existing MinerU path).
- Service intake, splitting policy or the pipeline stages (WI7-WI11).
- AI image classification or Mermaid (WI12+).
- Native binaries, LibreOffice, Office automation or a JVM converter for these formats.
- `shtml` output for legacy formats: the ref/manifest contract is markdown-only here; a consumer reopens it in WI6.
- Layout-perfect fidelity: text, tables and basic structure are the target; losses are recorded, not hidden.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Testing).
- Skill Selection Basis: no session skill governs legacy Office parsing; `Skill: none`. The `office` skill is for producing Office deliverables, not for the pipeline's source conversion, and the git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Network once for `pnpm -C tools/ingest-pipeline install` after the Phase 1 dependency choice; every test runs offline afterwards.
- The chosen libraries are declared in `tools/ingest-pipeline/package.json` and locked in `pnpm-lock.yaml`.
- No Java, `nop-cli`, model endpoint, port or secret for the default suite; the Phase 4 matrix extension needs `nop-cli` and the fetched corpus (`fetch.mjs --fetch`) because the OOXML rows share the same surface.
- Verification command binding for the frontmatter keys:
  - `legacy-test` = `node --test tools/ingest-pipeline/tests/legacy-convert.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; outputs are regenerable from the input.

## Phase 1 — Library evaluation and support decision

Targets: `docs/analysis/2026-12-23-0130-legacy-library-evaluation.md`, `tools/ingest-pipeline/tests/corpus/office/corpus.yaml`, `tools/ingest-pipeline/tests/corpus/office/corpus.lock.json`, `tools/ingest-pipeline/tests/corpus/office/NOTICE.md`, `tools/ingest-pipeline/tests/corpus/office/README.md`
Skill: none

- [x] Decision: measurable acceptance criteria - permissive license only (MIT/ISC/Apache-2.0/BSD-3), zero native build steps in the dependency tree, runs on Node 25, byte-identical output on two runs, at most 20 runtime dependencies, a release within 24 months (an older package needs a recorded exception), and non-empty text on at least one text-bearing sample. "Maintained", "reasonable dependency count" and "deterministic" mean exactly these.
- [x] Add: evaluate in a scratch directory outside the repo with these named candidates: `doc` = `word-extractor` (primary) and `@jose.espana/docstream` (fallback, maturity caveat); `xls` = `xlsx`; `ppt` = `ppt-to-text`; `odf` (odt/ods/odp) and `rtf` = `officeparser`.
- [x] Add: the evaluation doc records one row per (format, library, corpus file): version, license, runtime dependency count, last release date, parse result, text characters, table count and error message. The Word 6/95 finding (`0xA5DC`) is recorded explicitly.
- [x] Add: corpus extension keeps `fetch.mjs`'s invariant (exactly two sources and one fixture per format) by swapping entries, never by adding a third. `doc`: replace the `52117.doc` entry with the Word 97+ POI sample `test-data/document/47304.doc` at the already-pinned POI revision `ecfbf38970c73cc48e33dab65238af509dfbe74a` and make it the fixture; `bug60942b.doc` becomes download-only (Word 6/95 residual), and the stale `fixtures/doc/bug60942b.doc` plus its fixture lock entry are removed by hand because `--record-hash` preserves old entries and `--fetch-fixtures` never deletes. `ppt`: replace the `single-coloured-page.ppt` fixture with `test-data/slideshow/basic_test_ppt_file.ppt` (fallback `test-data/slideshow/text_shapes.ppt`) when the evaluation confirms text. Add `ods`/`odp` (`family: odf`) and `rtf` (`family: rtf`) entries from `officeParser` at `cbd44f3a49f52d079f72277b5ee97caeba87a0d0` (`docs/test/files/test.ods`, `docs/test/files/test.odp`, `docs/test/files/objects/embedded.rtf`, `docs/test/files/revisions/tracked-changes.rtf`) plus `tdf/odftoolkit` `OdfSpreadsheetDocument.ods` and `OdfPresentationDocument.odp`; `doc`/`xls`/`ppt` keep `family: legacy-binary`. Update `README.md` (it still says "Nine formats", lacks the ods/odp/rtf families and wrongly says every upstream is Apache-2.0 - officeParser is MIT). Run `--fetch` → `--record-hash` → `--fetch-fixtures` → `--record-hash`, update `NOTICE.md`, and record every swap in the evaluation doc.
- [x] Decision: chosen library per format, or `unsupported` with a refusal code. Record the alternatives rejected and why.
- [x] Proof: the evaluation doc has a decision for all seven formats; `fetch.mjs --check` passes after the corpus extension.

Exit Criteria:

- [x] Every format has a recorded decision backed by at least one row.
- [x] No library enters `package.json` before its row and decision exist.

## Phase 2 — Conversion contract and shared output

Targets: `tools/ingest-pipeline/src/core/legacy-convert.mjs`, `tools/ingest-pipeline/src/core/office-manifest.mjs`, `tools/ingest-pipeline/src/core/office-convert.mjs`, `tools/ingest-pipeline/tests/office-manifest.test.mjs`, `tools/ingest-pipeline/tests/legacy-convert.test.mjs`
Skill: none

- [x] Decision: `convertLegacy({ inputPath, format, target, outDir, signal, maxInputBytes })` resolves to `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }` with the WI4 manifest schema; `converter` is `{engine: <library>, version: <library version>, argvTemplate: []}`; `target` is `md`; provenance also carries `sourceSha256` and `manifestSha256`.
- [x] Decision: `signal` is checked before parsing and before publishing; the JS parsers are synchronous, so a parse in progress is not interruptible and this boundary is documented rather than implied.
- [x] Decision: `maxInputBytes` (default `OFFICE_ENGINE_DEFAULTS['max-input-bytes']` imported from `config.mjs`, not a second literal) is enforced before the file is read; input checks are regular file, not a symlink, extension matching the format, size 1..maxInputBytes, and they raise `LegacyConvertError('input-invalid')` - legacy does not reuse the engine's `OfficeEngineError`.
- [x] Decision: the legacy summary maps to the v1 manifest as `engineMedia: 0`, `sourceMedia` = extracted ODF `Pictures/` entries (0 for non-ZIP formats), `extracted` = assets, and `referenced`/`unreferenced`/`totalRefs` from the markdown ref scan.
- [x] Decision: the code → raiser table is: `unsupported-format` (dispatch with no library), `parse-failed` (library throws), `empty-output` (no text), `asset-unsafe` / `asset-too-large` / `archive-invalid` (ODF `Pictures/` entry via the shared zip reader), `asset-missing` (markdown ref without an asset), `manifest-invalid` (manifest shape), `output-invalid` (publish/pre-existing), `input-invalid` (input checks).
- [x] Fix: extract the manifest writer, ref scanner and atomic publish from `office-convert.mjs` into `office-manifest.mjs`, which owns the manifest schema, `MEDIA_EXTENSIONS`, `isAllowedMediaName` and `scanImageRefs`; `office-assets.mjs` and `office-convert.mjs` import from it one-way (no cycle). Exported interface: `MANIFEST_VERSION`, `MEDIA_EXTENSIONS`, `isAllowedMediaName(name)`, `scanImageRefs(text) -> {refs: Map<name,count>, unsupported: string[]}` (each element is the raw unsupported reference) (pure; the OOXML caller still raises `manifest-invalid` on a non-empty list), `assertManifestRepresentable(manifest)`, `writeManifest({outDir, format, target, converter, source, assets, summary}) -> manifestPath` (it calls the assert), `publishAtomically({stagingDir, outDir, entries}) -> paths` where `entries` is `[{stagingName, finalName, kind: 'file'|'dir'}]`, `FORMATS` (the closed set `doc,xls,ppt,docx,xlsx,pptx,odt,ods,odp,rtf`), `OFFICE_MEDIA_PREFIXES` keyed by file extension `{docx:'word/media/', pptx:'ppt/media/', xlsx:'xl/media/', odt:'Pictures/', ods:'Pictures/', odp:'Pictures/'}` and optional per format (non-ZIP formats have no media prefix), and `CONVERT_TARGETS` = `{ooxml:['md'], legacy:['md']}` (shtml stays engine-only and never goes through convertOffice). `assertManifestRepresentable` checks `FORMATS` and treats a missing media prefix as "no assets expected", never as an invalid format. OOXML behavior is unchanged; the WI4 suite proves it.
- [x] Add: tests for the shared module (deterministic manifest bytes, ref parsing, media-name rules) and for the legacy contract constants.
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-manifest.test.mjs tools/ingest-pipeline/tests/legacy-convert.test.mjs tools/ingest-pipeline/tests/office-convert.test.mjs` exit 0.

Exit Criteria:

- [x] One manifest implementation is shared by OOXML and legacy conversion, with a named export interface.
- [x] The WI4 suite stays green after the refactor.

## Phase 3 — Adapters and behavior tests

Targets: `tools/ingest-pipeline/src/core/legacy-convert.mjs`, `tools/ingest-pipeline/tests/legacy-convert.test.mjs`
Skill: none

- [x] Add: `doc` adapter (body text; headings from paragraph styles when the library exposes them), `xls` adapter (one `# sheet` section per worksheet plus markdown tables), `ppt` adapter (one `## Slide N` section per slide), `odt` adapter (text/headings/lists/tables; `Pictures/*` extracted into `media/`), `ods` adapter (one `# sheet` section per sheet plus tables), `odp` adapter (one `## Slide N` section per slide), `rtf` adapter (text and basic tables).
- [x] Add: ODF `Pictures/` entries are extracted only for allowed media extensions; a non-media entry (for example `.svm` or `.bin`) is skipped and counted in `summary.skippedAssets`. `convertLegacy` strips `skippedAssets` before calling `writeManifest`, so the returned summary keeps it while the committed manifest keeps exactly the WI4 v1 shape (the two shapes cannot drift). Embedded objects remain deferred.
- [x] Add: every adapter returns the same structure and records `assets: 0` when the library exposes no images; a library error is `parse-failed`, empty text is `empty-output` (never a silent empty chapter).
- [x] Add: tests per adapter with the committed fixtures, a malformed input, an empty document, a table-driven refusal test over every Phase 1 `unsupported` decision (`unsupported-format`), one determinism assertion per adapter and an ODF asset test. Malformed and empty inputs are crafted inside the test (temp files and buffers), not committed fixtures; only the corpus fixtures are committed.
- [x] Proof: `node --test tools/ingest-pipeline/tests/legacy-convert.test.mjs` exit 0.

Exit Criteria:

- [x] Every format decided in Phase 1 is either implemented or refuses with its recorded code, and the refusal is tested.
- [x] No adapter can return success with empty output.

## Phase 4 — Matrix integration, corpus round-trip, owner doc and final verification

Targets: `tools/ingest-pipeline/tests/corpus/office/matrix.mjs`, `tools/ingest-pipeline/tests/corpus/office/matrix.test.mjs`, `tools/ingest-pipeline/tests/corpus/office/matrix.json`, `tools/ingest-pipeline/tests/corpus/office/matrix.md`, `tools/ingest-pipeline/tests/office-real-smoke.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: `matrix.mjs` dispatches legacy formats through `convertLegacy` instead of recording `unsupported`, recording the library as `engine` and its version; OOXML rows keep nop-cli. The header lists each engine with its version and every row carries its own `engine` field, so mixed nop-cli/JS rows are explicit and never implied by the header. The `matrix.json` re-baseline is deliberate and reviewed in this plan (the diff is expected to turn unsupported rows into converts/refusals).
- [x] Add: `matrix.test.mjs` covers the legacy dispatch with a fake legacy converter (no Java), and `matrix --verify` covers the real re-baselined file when the stack is available.
- [x] Add: extend the env-gated `office-real-smoke.test.mjs` (`OFFICE_REAL_STACK=1`) to run every legacy corpus entry through `convertLegacy` and record converted / refused-with-code per document, skipping cleanly when the corpus is absent.
- [x] Add: owner doc Stages/Testing update with the legacy adapter table, the refusal codes, the offline test command and the deliberate matrix re-baseline.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/legacy-convert.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch` (prerequisite for the matrix downloads) then `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --verify` exit 0; `npm run check:docs` exit 0; and with `OFFICE_REAL_STACK=1` the recorded legacy outcomes.

Exit Criteria:

- [x] The owner doc states per format what is supported and what refuses.
- [x] The matrix is regenerated deliberately and `--verify` passes.
- [x] The corpus round-trip evidence is recorded or its env-gated skip is explicit.

## Execution
- Executor: executor-wi5

## Draft Review Record
- dispatch review #review-run20261223-wi5-1-8a3f2c61 to reviewer-wi5
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi5-1-8a3f2c61
- dispatch review #review-run20261223-wi5-2-4b9e7d20 to reviewer-wi5
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi5-2-4b9e7d20
- dispatch review #review-run20261223-wi5-3-0e6c8b47 to reviewer-wi5
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi5-3-0e6c8b47
- dispatch review #review-run20261223-wi5-4-af2d9b53 to reviewer-wi5
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi5-4-af2d9b53

## Verification

- pass legacy-test run20261223-wi5-e1a4c7d2 exit=0 payload=36d7c748573fb9dc420309a325742a7d30aac8a3390d3d81fa1218ca4a56d24b
- pass package-test run20261223-wi5-f2b5d8e3 exit=0 payload=36d7c748573fb9dc420309a325742a7d30aac8a3390d3d81fa1218ca4a56d24b
- pass docs run20261223-wi5-a3c6e9f4 exit=0 payload=36d7c748573fb9dc420309a325742a7d30aac8a3390d3d81fa1218ca4a56d24b
- payload 36d7c748573fb9dc420309a325742a7d30aac8a3390d3d81fa1218ca4a56d24b base=1a4f6dd259189aef4405bd774a8c12f6e5ae4fb9 paths=["docs/analysis/2026-12-23-0130-legacy-library-evaluation.md","docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-23-0115-wi5-legacy-odf-conversion-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/package.json","tools/ingest-pipeline/pnpm-lock.yaml","tools/ingest-pipeline/src/core/legacy-convert.mjs","tools/ingest-pipeline/src/core/office-assets.mjs","tools/ingest-pipeline/src/core/office-convert.mjs","tools/ingest-pipeline/src/core/office-manifest.mjs","tools/ingest-pipeline/tests/corpus/office/NOTICE.md","tools/ingest-pipeline/tests/corpus/office/README.md","tools/ingest-pipeline/tests/corpus/office/corpus.lock.json","tools/ingest-pipeline/tests/corpus/office/corpus.yaml","tools/ingest-pipeline/tests/corpus/office/fixtures/doc/47304.doc","tools/ingest-pipeline/tests/corpus/office/fixtures/doc/bug60942b.doc","tools/ingest-pipeline/tests/corpus/office/fixtures/odp/test-presentation.odp","tools/ingest-pipeline/tests/corpus/office/fixtures/ods/test-spreadsheet.ods","tools/ingest-pipeline/tests/corpus/office/fixtures/odt/character-styles.odt","tools/ingest-pipeline/tests/corpus/office/fixtures/odt/odf-text-document.odt","tools/ingest-pipeline/tests/corpus/office/fixtures/ppt/single-coloured-page.ppt","tools/ingest-pipeline/tests/corpus/office/fixtures/ppt/text-shapes.ppt","tools/ingest-pipeline/tests/corpus/office/fixtures/rtf/tracked-changes.rtf","tools/ingest-pipeline/tests/corpus/office/matrix.json","tools/ingest-pipeline/tests/corpus/office/matrix.md","tools/ingest-pipeline/tests/corpus/office/matrix.mjs","tools/ingest-pipeline/tests/corpus/office/matrix.test.mjs","tools/ingest-pipeline/tests/legacy-convert.test.mjs","tools/ingest-pipeline/tests/office-manifest.test.mjs","tools/ingest-pipeline/tests/office-real-smoke.test.mjs"]
- Evidence legacy-test: 22 tests, 22 pass, 0 fail.
- Evidence package-test: 287 tests, 285 pass, 0 fail, 2 skipped.
- Evidence docs: check-doc-references (88 active docs) and check-doc-timeliness (76 docs) exit 0; check-docs-garbled is diagnostic-only (4 pre-existing likely-garbled candidates, none in this change).
- Evidence libraries: doc word-extractor 1.0.4 (MIT), xls xlsx 0.18.5 (Apache-2.0), ppt ppt-to-text 1.0.1 (Apache-2.0), odf/rtf officeparser 8.4.1 (MIT); release-age exceptions recorded for word-extractor and xlsx, officeparser 8.9.1 rejected because its engines.node excludes Node 25.
- Evidence support matrix: 26 rows re-baselined (8 nop-cli OOXML, 14 legacy/ODF/RTF through convertLegacy, 4 html/md unsupported); `fetch.mjs --fetch` exit 0 then `matrix.mjs --verify` exit 0.
- Evidence corpus round trip: `fetch.mjs --check` exit 0 and `--report` 12 formats / 24 downloads / 12 fixtures / 1553536 bytes of 41943040; `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` exit 0 - 14 legacy documents: 9 converted, 5 refused with recorded codes (doc/bug60942b parse-failed; ppt/incorrect-slide-order, odt/odf-text-document, ods/odf-spreadsheet-document, odp/odf-presentation-document empty-output).

## Closure
- dispatch audit #audit-run20261223-wi5-1-6d2a9c38 to auditor-wi5
- accepted #audit-run20261223-wi5-1-6d2a9c38: legacy-test 22/22, package-test 287 tests/285 pass/2 skipped, check:docs exit 0, matrix --verify 26 rows and OFFICE_REAL_STACK smoke 14 legacy docs (9 convert, 5 recorded refusals) reproduced; corpus 12 formats/24 downloads/12 fixtures; roadmap WI5 unticked, no commit; ownership=whole-files payload=36d7c748573fb9dc420309a325742a7d30aac8a3390d3d81fa1218ca4a56d24b

## Deferred But Adjudicated

### Word 6/95 `.doc` support

- Classification: `watch-only residual`
- Why Not Blocking Closure: the corpus `.doc` samples are Word 6/95 (`0xA5DC`) and no evaluated JS library reads them; a Word 97+ sample proves the supported path and the old variant refuses with `parse-failed`.
- Successor Required: `no` (reopening trigger: a customer supplies Word 6/95 material or a library adds support)

### Legacy `shtml` output

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the manifest/ref contract is markdown-only; shtml needs its own `<img>` scan and is only useful once a consumer asks for it.
- Successor Required: `no` (reopening trigger: WI6 or a service consumer requests shtml for legacy formats)

### Fidelity of legacy layout and embedded objects

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the support matrix records partial output; pixel layout, embedded OLE objects and charts are outside a text/tables contract and would need their own representation. WI12+ can reopen it when image/textification work reaches legacy formats.
- Successor Required: `no`
