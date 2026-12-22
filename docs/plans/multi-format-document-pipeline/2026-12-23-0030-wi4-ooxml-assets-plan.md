---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI4
verify: [convert-test, package-test, docs]
---

# multi-format-wi4-ooxml-assets OOXML conversion with complete asset extraction

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI4; engine contract `docs/plans/multi-format-document-pipeline/2026-12-22-2345-wi3-office-engine-adapter-plan.md`; matrix evidence `tools/ingest-pipeline/tests/corpus/office/matrix.md`.
> Related: WI3 delivered `office-engine.mjs`; WI5 reuses the asset layer for legacy/ODF; WI6 owns the final canonical workdir contract.

## Current Baseline

- WI3 is delivered (`166738f`): `tools/ingest-pipeline/src/core/office-engine.mjs` is the one nop-cli entry point, with confinement, timeout, output validation, a closed error vocabulary and deterministic provenance. It moves nop-cli's `-a` media output into `<outDir>/media` for docx.
- Measured with nop-cli 2.0: pptx→md emits `![...](media/imageN.png)` references but extracts no media; docx→md extracts media only because `-a` is wired for docx; xlsx→md emits sheet headings and tables but no image references.
- `ppt/media/*` names match the pptx markdown references exactly (verified on the corpus: xlang-intro 14 media / 13 distinct refs; crop-to-0 1 media / 3 refs).
- A bounded ZIP reader exists only inside `tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.mjs` as `openZip` plus `ZIP_LIMITS`/`ZipError`; production code cannot import it from tests.
- The matrix records docx/bug60341 and xlsx/59021 as zero-exit empty output; those rows are WI4's to record honestly, not to fix by pretending a conversion happened.
- There is no `office-convert` module, no media directory contract and no per-document asset manifest.

## Goals

- A production ZIP/media layer over the WI2 reader: extract `word/media`, `ppt/media` and `xl/media` from an OOXML package with bounded memory, safe names and sha256.
- One `convertOffice(...)` entry that combines the WI3 engine with asset extraction and produces `out.md`, `media/`, and `assets/manifest.yaml` for docx, pptx and xlsx alike.
- Ref-resolving markdown: every `![...](media/<name>)` reference resolves to an extracted asset or the conversion fails with a named code; engine-only and source-only media are reconciled explicitly in both directions.
- Sheet and slide structure preserved (xlsx sheet headings, pptx per-slide sections) and a deterministic manifest (no timestamp, no absolute path).
## Non-Goals

- Legacy/ODF parsing or the JS library choice (WI5).
- Wiring the conversion into S0/S2 or the service intake (WI7-WI11).
- Image classification, textification or Mermaid (WI12+).
- Embedded objects, charts, fonts, macros or OLE payloads: only media parts are extracted.
- Changing nop-cli or adding a Java build: extraction happens on the KMS side.
- `shtml` targets: the ref scan is markdown-only in this plan; an shtml consumer reopens the target enum with its own scan (WI5/WI6).
## Task Route
- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Stages, Testing).
- Skill Selection Basis: no session skill governs OOXML asset extraction; `Skill: none`. The `office` skill is for producing Office deliverables, not for the pipeline's extraction, and the git skill belongs to the coordinator.
## Infrastructure And Config Prereqs
- No Java, `nop-cli`, network or model endpoint for the default suite: tests use the WI3 fake engine plus crafted ZIP fixtures.
- An env-gated real smoke (`OFFICE_REAL_STACK=1`) uses the installed nop-cli and the WI1 corpus.
- Verification command binding for the frontmatter keys:
  - `convert-test` = `node --test tools/ingest-pipeline/tests/office-convert.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; `media/` and the manifest are regenerable from the input.
## Phase 1 — Canonical conversion contract and manifest schema
Targets: `tools/ingest-pipeline/src/core/office-convert.mjs`, `tools/ingest-pipeline/src/core/office-assets.mjs`
Skill: none
- [x] Decision: `convertOffice({ engine, inputPath, format, target, outDir, signal, validateOutput, maxInputBytes })` resolves to `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }` or rejects with `OfficeConvertError` or the engine's `OfficeEngineError` unchanged; `target` is `md` only in this plan, and one engine-failure case is tested. `maxInputBytes` is optional and carries the resolved `engines.office` limit when the engine was configured with a non-default one (the engine object does not expose its config); it defaults to the shipped `max-input-bytes`. `OfficeConvertError` carries `{code, message, detail?}`, returned `provenance` is `{engine, engineVersion, format, target, argvTemplate, sourceSha256, manifestSha256}`, and every returned path is absolute under `outDir`.
- [x] Decision: outputs are `<outDir>/out.md`, `<outDir>/media/<name>` and `<outDir>/assets/manifest.yaml`; assets keep the nop-cli reference names.
- [x] Decision: the manifest is `{version: 1, format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, assets: [{name, path, origin, bytes, sha256, status, refs}], summary: {sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs}}`, assets sorted by name and no timestamp or absolute path. `path` is always `media/<name>`; `origin` is the source archive entry (`word/media/x`, `ppt/media/x`, `xl/media/x`) or `engine:<name>` for a file nop-cli produced that is absent from the archive. `status` is `referenced` (refs > 0) or `unreferenced`.
- [x] Decision: the summary counts assets, not references: `extracted` = assets in `media/`, `referenced` = assets with refs > 0, `unreferenced` = extracted - referenced, `totalRefs` = all markdown references. `sourceMedia`/`engineMedia` are pre-merge counts. A successful conversion therefore has no dangling ref by construction; the `asset-missing` failure detail carries `{missing: [name...]}`.
- [x] Decision: allowed media extensions are `.png .jpg .jpeg .gif .bmp .svg .webp .emf .wmf .tif .tiff`; any other entry under a media prefix is `asset-unsafe` detail `media-extension`.
- [x] Decision: the closed conversion error vocabulary is `archive-invalid`, `asset-unsafe`, `asset-too-large`, `asset-conflict` (same name, different sha256 between source and engine media), `asset-missing`, `manifest-invalid`, `output-invalid`. An `OfficeEngineError` from the engine propagates unchanged. `manifest-invalid` is raised for engine media whose extension is not allowed (detail `engine-media-extension`) and for an asset set the manifest schema cannot represent (detail `asset-set`). `ZipError` maps as: `zip-invalid` → `archive-invalid`; `zip64-unsupported` → `archive-invalid` detail `zip64`; `zip-encrypted` → `archive-invalid` detail `encrypted`; `zip-too-large` → `asset-too-large`.
- [x] Decision: source media is extracted to a staging directory before conversion; after the engine runs, the merge policy is: source-only → add with origin from the archive; engine-only → keep with origin `engine:<name>`; same name and same sha256 → one asset whose origin is the archive origin (the engine copy is not a second origin); same name and different sha256 → `asset-conflict`.
- [x] Decision: publishing is all-or-nothing from the caller's view: `out.md`, `media/` and the manifest are validated in a staging dir and moved into `outDir` only after every check passes; a failure before publishing leaves `outDir` as found, and a rename failure removes what this call already moved. A pre-existing destination is `output-invalid` (a job uses a fresh outDir).
- [x] Decision: extraction happens in KMS, not in nop-cli. Alternative rejected: extend nop-cli's `convert -a` wiring for pptx/xlsx and re-pin the CLI - it needs a cross-repo rebuild and a new engine version for work the bounded ZIP reader here already supports.
- [x] Proof: the contract and schema are the ones implemented and tested in Phases 2-5.
Exit Criteria:
- [x] Every output path, manifest field, constant and error code is named here and implemented as constants.
- [x] No absolute path or timestamp can enter the manifest.
## Phase 2 — Shared bounded ZIP reader in src
Targets: `tools/ingest-pipeline/src/core/zip-reader.mjs`, `tools/ingest-pipeline/tests/zip-reader.test.mjs`, `tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.mjs`, `tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs`
Skill: none
- [x] Add: move the reader into `src/core/zip-reader.mjs` keeping the WI2 public interface `openZip(input, {limits} = {})` → `{entries, read(name, {maxBytes}), limits}` where `read` caps at `min(maxBytes ?? MAX_ENTRY_BYTES, MAX_ENTRY_BYTES)`, and re-export `ZIP_LIMITS` and `ZipError`. The named caps (`MAX_ENTRIES`, `MAX_ENTRY_BYTES`, `MAX_TOTAL_BYTES`), ZIP64/encrypted/truncated refusals and `maxOutputLength` enforcement are unchanged.
- [x] Fix: `openZip` rejects duplicate central-directory names with `ZipError` code `zip-invalid` detail `duplicate-entry` (covered by the Phase 1 mapping table) instead of silently keeping the last one.
- [x] Add: `tools/ingest-pipeline/tests/zip-reader.test.mjs` (under the package test glob) covers list/read, exact-name lookup, missing entry, per-entry cap, total cap, ZIP64, encrypted, truncated, declared-size lie and duplicate entry.
- [x] Fix: `ooxml-inventory.mjs` imports `openZip`/`ZIP_LIMITS`/`ZipError` from src and drops its local copy; `ooxml-inventory.test.mjs` imports them from src.
- [x] Proof: `node --test tools/ingest-pipeline/tests/zip-reader.test.mjs tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs` exit 0. The `matrix.json` equality is scoped: it is proven by `matrix.mjs --verify` in the Phase 5 smoke, not by `matrix.test.mjs` (which injects a fake inventory).
Exit Criteria:
- [x] One ZIP reader exists in the repo, in production code, with no behavior change to the inventory.
- [x] Duplicate entries are impossible to observe as a silent overwrite.
## Phase 3 — OOXML asset extraction
Targets: `tools/ingest-pipeline/src/core/office-assets.mjs`, `tools/ingest-pipeline/tests/office-assets.test.mjs`
Skill: none
- [x] Add: `extractOfficeAssets({ sourcePath, format, stagingDir })` reads `word/media/` (docx), `ppt/media/` (pptx) or `xl/media/` (xlsx), accepts only regular single-segment names with an allowed extension under that prefix, writes each to `stagingDir` atomically, and returns `{assets: [{name, origin, bytes, sha256}], sourceMedia}` sorted by name.
- [x] Add: names containing `..`, absolute paths or a path separator after the prefix are `asset-unsafe`; an unlisted extension is `asset-unsafe` detail `media-extension`; an entry over the cap is `asset-too-large`; a bad archive is `archive-invalid` per the mapping table.
- [x] Add: tests on ZIPs built by the shared `tools/ingest-pipeline/tests/helpers/build-zip.mjs` (media in all three layouts, nested traversal name, case-insensitive duplicate `image1.png`/`image1.PNG`, unsupported extension, oversized entry, no media) and on the committed pptx fixture (one media entry).
- [x] Add: case-insensitive duplicate media names are `asset-unsafe` detail `case-duplicate` (on macOS they would overwrite each other while the manifest lists two assets).
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-assets.test.mjs` exit 0.
Exit Criteria:
- [x] All three OOXML media layouts are extracted with bounded memory.
- [x] No entry can escape `stagingDir`.
## Phase 4 — Conversion orchestration and manifest
Targets: `tools/ingest-pipeline/src/core/office-convert.mjs`, `tools/ingest-pipeline/tests/office-convert.test.mjs`, `tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh`
Skill: none
- [x] Add: `convertOffice` checks the input against the engine's `max-input-bytes` before reading the container (`input-invalid`), extracts source media to staging, calls the WI3 engine into a separate staging output dir, merges per the Phase 1 policy, and scans the non-code body of `out.md` (fenced blocks and inline code removed) for `!\[[^\]]*\]\(<?media/([^)>]+)>?\)`; every captured name must resolve (`asset-missing` with the missing names) and `>` is stripped from the capture. Any `![` or `<img` occurrence in the non-code body outside that grammar (for example reference-style `[id]: media/x.png` or `<img src=...>`) is `manifest-invalid` detail `unsupported-ref-syntax`, so no image form is silently ignored.
- [x] Add: docx reconciles the engine's `-a` media with the archive set using the same merge policy (equal hash = one asset, different hash = `asset-conflict`, engine-only = `origin: engine:<name>`, and engine media must carry an allowed media extension or the conversion is `manifest-invalid` detail `engine-media-extension`); pptx/xlsx have no engine media today and record `engineMedia: 0`.
- [x] Add: the manifest is written atomically with sorted assets and the Phase 1 summary fields; two runs over the same input produce byte-identical manifests.
- [x] Add: fake engine modes `refs` (md with two refs and matching `media/a.png`/`b.png`), `dangling` (one ref without media), `engine-extra` (`media/c.png` not present in the source archive) and `no-refs`.
- [x] Add: tests with the fake engine (refs resolved including the angle-bracket form, dangling failed, reference-style form rejected, engine-only media kept, engine media with a bad extension rejected, one engine exit failure propagated, no refs), crafted sources for all three formats, a pre-existing destination (`output-invalid`), a same-name/different-hash conflict (`asset-conflict`) and a determinism assertion.
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-convert.test.mjs` exit 0.
Exit Criteria:
- [x] A dangling image reference can never survive a successful conversion.
- [x] Unreferenced and engine-only media are recorded, never silently dropped.
- [x] A failed conversion leaves no partial `out.md`/`media/`/manifest in `outDir`.
- [x] Manifest bytes are deterministic.
## Phase 5 — Real corpus smoke, owner doc and final verification
Targets: `tools/ingest-pipeline/tests/office-real-smoke.test.mjs`, `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none
- [x] Add: `tools/ingest-pipeline/tests/office-real-smoke.test.mjs`, skipped unless `OFFICE_REAL_STACK=1`. It iterates the six OOXML corpus entries and records one outcome per document: docx/requirements and xlsx/nop-file-orm convert; pptx/crop-to-0 and pptx/xlang-intro convert with assets (expected 1 media / 3 refs and 14 media / 13 referenced / 1 unreferenced); docx/bug60341 and xlsx/59021 are recorded as engine empty-output, not as successes. It also runs `matrix.mjs --verify` to prove the inventory refactor did not move the matrix.
- [x] Add: owner doc Testing section update with the conversion entry, the manifest contract and the env-gated smoke; also correct the existing sentence that names `ooxml-inventory.mjs` as the bounded ZIP reader (it is now `src/core/zip-reader.mjs`).
- [x] Add: one aggregate log entry in `docs/logs/2026/12-23.md` (a new day file owned by this plan, so it rides the payload); the entry does not restate the plan's verification detail.
- [x] Proof: `node --test tools/ingest-pipeline/tests/office-convert.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0; and with `OFFICE_REAL_STACK=1` (which runs `fetch.mjs --check` first and skips if the corpus is absent) the smoke's recorded outcomes.
Exit Criteria:
- [x] The owner doc is the contract a fresh session reads before wiring S0/S2.
- [x] The real smoke evidence is recorded or its skip is explicit.
## Execution
- Executor: executor-wi4
## Draft Review Record
- dispatch review #review-run20261223-wi4-1-9f2b6e14 to reviewer-wi4
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi4-1-9f2b6e14
- dispatch review #review-run20261223-wi4-2-2c7e5a91 to reviewer-wi4
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi4-2-2c7e5a91
- dispatch review #review-run20261223-wi4-3-5d1a8c36 to reviewer-wi4
- 2026-12-23：iteration 3，共识 pass #review-run20261223-wi4-3-5d1a8c36
## Verification
- pass convert-test 2026-12-23-wi4-convert-test exit=0
- pass package-test 2026-12-23-wi4-package-test exit=0
- pass docs 2026-12-23-wi4-docs exit=0
- evidence convert-test: `node --test tools/ingest-pipeline/tests/office-convert.test.mjs` → 16 tests / 16 pass / 0 fail. Every case uses the fake engine and crafted ZIP sources; no Java, `nop-cli` or network is invoked. Covered: refs resolved (including the angle-bracket form), code-fenced/inline-code refs ignored, dangling ref failed, reference-style and `<img>` forms rejected, engine-only media kept, engine media with a bad extension rejected, engine exit failure propagated unchanged, no refs, all three source layouts, pre-existing destination, same-name/different-hash conflict, byte-identical manifests across runs, and `maxInputBytes` checked before the container is read.
- evidence package-test: `pnpm -C tools/ingest-pipeline test` → 241 tests / 240 pass / 0 fail / 1 skipped (the env-gated real smoke). Includes the new ZIP reader (9), Office asset (10) and conversion (16) suites plus the unchanged inventory (14) and matrix (14) suites.
- evidence docs: `npm run check:docs` → exit 0. `check-doc-references` 88 active docs; `check-doc-timeliness` 76 docs with no configured-pattern findings; the garbled-text scan is the documented non-blocking heuristic (7 candidate files, pre-existing).
- evidence real smoke: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` → exit 0 (23.7 s). `fetch.mjs --check` passed, then one recorded outcome per OOXML corpus document: docx/requirements converted (0 media), docx/bug60341 refused `empty-output`, xlsx/nop-file-orm converted (0 media), xlsx/59021 refused `empty-output`, pptx/crop-to-0 converted (1 media / 1 referenced / 0 unreferenced / 3 refs), pptx/xlang-intro converted (14 media / 13 referenced / 1 unreferenced / 13 refs). `matrix.mjs --verify` exited 0, so the inventory refactor did not move the committed matrix. Without `OFFICE_REAL_STACK=1` the suite is skipped by the package run.
- note: `convertOffice` accepts one optional request field beyond the listed contract, `maxInputBytes`, because the WI3 engine object does not expose its resolved `engines.office` config; it defaults to the shipped `max-input-bytes` and callers that customized the engine pass the resolved value. It is documented in the owner doc Testing section.
- pass convert-test 2026-12-23-wi4-convert-test-rework exit=0
- pass package-test 2026-12-23-wi4-package-test-rework exit=0
- pass docs 2026-12-23-wi4-docs-rework exit=0
- evidence convert-test rework: 18 tests / 18 pass / 0 fail after hardening: returned assets carry no staging path, a case-insensitive collision across source and engine media is `manifest-invalid` detail `asset-set`, and an unreadable input is `input-invalid` detail `unreadable` instead of a raw fs error.
- evidence package-test rework: `pnpm -C tools/ingest-pipeline test` → 243 tests / 242 pass / 0 fail / 1 skipped (the env-gated real smoke).
- evidence docs rework: `npm run check:docs` → exit 0 over the edited plan, owner doc and log.
- evidence real smoke rework: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` → exit 0 with the same recorded outcomes (pptx/crop-to-0 1 media / 3 refs; pptx/xlang-intro 14 media / 13 referenced / 1 unreferenced / 13 refs; docx/bug60341 and xlsx/59021 refused `empty-output`) and `matrix.mjs --verify` exit 0.
- pass convert-test 2026-12-23-wi4-convert-test-cf exit=0 payload=338010a38db357fb8ccafaec3dd710bd058b66f741a22cb94ccd997f58856f72
- pass package-test 2026-12-23-wi4-package-test-cf exit=0 payload=338010a38db357fb8ccafaec3dd710bd058b66f741a22cb94ccd997f58856f72
- pass docs 2026-12-23-wi4-docs-cf exit=0 payload=338010a38db357fb8ccafaec3dd710bd058b66f741a22cb94ccd997f58856f72
- payload 338010a38db357fb8ccafaec3dd710bd058b66f741a22cb94ccd997f58856f72 base=166738f56b72d1a49729c72687d4437ba968512d paths=["docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-23-0030-wi4-ooxml-assets-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/src/core/office-assets.mjs","tools/ingest-pipeline/src/core/office-convert.mjs","tools/ingest-pipeline/src/core/zip-reader.mjs","tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.mjs","tools/ingest-pipeline/tests/corpus/office/ooxml-inventory.test.mjs","tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh","tools/ingest-pipeline/tests/helpers/build-zip.mjs","tools/ingest-pipeline/tests/office-assets.test.mjs","tools/ingest-pipeline/tests/office-convert.test.mjs","tools/ingest-pipeline/tests/office-real-smoke.test.mjs","tools/ingest-pipeline/tests/zip-reader.test.mjs"]
- evidence convert-test cf: 20 tests / 20 pass / 0 fail. New CF4 regressions: escaped backticks no longer delimit a code span (an image between them stays scanned), an even backslash run still opens code, and an indented code block is pinned as scanned - the documented heuristic limit, which can over-count but never hides an image.
- evidence package-test cf: `pnpm -C tools/ingest-pipeline test` → 245 tests / 244 pass / 0 fail / 1 skipped (the env-gated real smoke).
- evidence docs cf: `npm run check:docs` → exit 0 after the owner-doc wording fix and the WI4 log entry.
- evidence real smoke cf: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` → exit 0 with the same six recorded outcomes (two expected `empty-output` refusals; pptx/crop-to-0 1 media / 3 refs; pptx/xlang-intro 14 media / 13 referenced / 1 unreferenced / 13 refs) and `matrix.mjs --verify` exit 0.
- note superseded: `maxInputBytes` is part of the Phase 1 contract (CF3), not a field beyond it.
## Closure
- dispatch audit #audit-run20261223-wi4-1-3e8b7c25 to auditor-wi4
- rejected #audit-run20261223-wi4-1-3e8b7c25: convert-test 18/18, package-test 243 tests/242 pass/1 skipped, check:docs exit 0, real smoke and matrix --verify reproduced; rejected because the Phase 5 WI4 log entry is absent from docs/logs/2026/12-23.md.
- dispatch audit #audit-run20261223-wi4-2-7c4e9a15 to auditor-wi4
- accepted #audit-run20261223-wi4-2-7c4e9a15: convert-test 20/20, package-test 245 tests/244 pass/1 skipped, check:docs exit 0, real smoke six outcomes + matrix --verify reproduced; WI4 log entry present above C2-WI7; roadmap WI4 unticked, no commit; ownership=whole-files payload=338010a38db357fb8ccafaec3dd710bd058b66f741a22cb94ccd997f58856f72

## Closure Findings
- [x] CF1 (Fix): append the WI4 aggregate entry (delivered modules, key decisions, measured outcomes, verification pointer, bug/lesson assessment) to `docs/logs/2026/12-23.md` without clobbering the parallel C2-WI7 entry; the file is a shared surface, so the coordinator excludes it from this payload.
- [x] CF2 (Fix, non-blocking): owner doc wording - the real smoke attempts all six OOXML documents and records one outcome each, including two expected `empty-output` refusals.
- [x] CF3 (Fix, non-blocking): fold the optional `maxInputBytes` request field into the Phase 1 interface contract line so one contract is authoritative.
- [x] CF4 (Fix, non-blocking): `stripCode` regression cases - escaped backticks around a real image and an indented code block - and ignore indented fences or scope the "cannot survive" claim to the tested forms.

## Deferred But Adjudicated
### Embedded objects, charts and fonts
- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the roadmap names media assets; embedded OLE objects, chart XML and fonts are not images and would need their own representation contract. WI12+ can reopen it when image/textification work reaches them.
- Successor Required: `no`

### Engine empty-output on corpus documents (docx/bug60341, xlsx/59021)
- Classification: `watch-only residual`
- Why Not Blocking Closure: nop-cli exits 0 with empty output and `convertOffice` correctly refuses it as a failure; changing nop-cli is a Non-Goal of this plan.
- Successor Required: `no` (reopening trigger: a nop-cli upgrade fixes those converters, or WI21 adds malformed corpus coverage)

### docx `-a` reconciliation against real media
- Classification: `watch-only residual`
- Why Not Blocking Closure: both corpus docx files have zero media, so the merge path is proven by crafted ZIP fixtures but not by real data.
- Successor Required: `no` (reopening trigger: a docx with media enters the corpus in WI5 or later)
