---
status: active
mission: multi-format-document-pipeline
work-item: M0-WI6
verify: [canonical-test, package-test, docs]
---

# multi-format-wi6-canonical-output Canonical conversion output contract

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M0-WI6; converter contracts from the WI4 and WI5 plans; workdir authority `docs/architecture/ingest-pipeline.md`.
> Related: WI4/WI5 produce conversion results; WI7 consumes the canonical workdir.

## Current Baseline

- WI4 and WI5 are delivered (`d0ed115`, `367c8b1`): `convertOffice` and `convertLegacy` write `out.md`, `media/` and `assets/manifest.yaml` into an output directory, with deterministic manifests and resolved image references.
- The ingest pipeline expects `outline.yaml` + `conversion/full.md`; Office conversions produce neither, so they cannot enter the pipeline yet.
- `office-manifest.mjs` owns the v1 manifest schema (`{version, format, target, converter, source, assets, summary}`); assets carry `name/path/origin/bytes/sha256/status/refs` but no `role`.
- `outline.yaml` today is written only by S0 (`{target, source, "outline-source", "total-pages", entries, stats}`); its consumers read `total-pages`, `entries[].page` and `stats`.
- The xlsx→shtml target is engine-only and never reaches `convertOffice` (`CONVERT_TARGETS.ooxml = ['md']`), so no converter currently produces HTML.

## Goals

- One canonical workdir contract for every converted format: `conversion/full.md`, optional `conversion/full.html`, `media/`, `assets/manifest.yaml` with `role`/checksum/origin, `outline.yaml` derived from the converted headings, and `conversion/meta.yaml` with the converter provenance.
- A `materializeConversion(...)` entry that turns a WI4/WI5 conversion result into that layout without re-converting, with a pinned publish order and rollback.
- Determinism: the same input yields byte-identical canonical artifacts.

## Non-Goals

- The pipeline source adapter, `state.yaml`, S1/S3 behavior or any stage change (WI7-WI9).
- Semantic asset roles (WI12/WI13): this plan defines `role: image|unknown` with `role-source: extension` only; the classifier owns the wider enum.
- Rendering markdown to HTML: `full.html` exists only when the caller supplies an HTML artifact.
- Service intake or packaging (WI10/WI11).
- Changing the WI4/WI5 converter internals or their `out.md` staging contract.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/architecture/ingest-pipeline.md` (Workdir Layout, Stages, Testing).
- Skill Selection Basis: no session skill governs workdir materialization; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- No Java, network or model endpoint for the offline suite; the OOXML rows of the corpus test are gated by `OFFICE_REAL_STACK=1` (nop-cli + fetched corpus).
- Verification command binding for the frontmatter keys:
  - `canonical-test` = `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; the canonical artifacts are regenerable from the conversion result.

## Phase 1 — Canonical layout and schema decisions

Targets: `tools/ingest-pipeline/src/core/conversion-workdir.mjs`
Skill: none

- [x] Decision: the canonical layout is `conversion/full.md`, `conversion/full.html` (only when `htmlPath` is supplied), `conversion/meta.yaml`, `media/<name>`, `assets/manifest.yaml`, `outline.yaml`. Image references in `full.md` stay workdir-root-relative (`media/<name>`); the owner doc states this base and the tests assert every ref resolves from the workdir root, never from the markdown file's directory.
- [x] Decision: `outlineFromMarkdown(text, {target, source})` returns S0's schema `{target, source, "outline-source": "markdown-headings", "total-pages": 0, "page-model": "none", entries: [{title, depth, page: null}], stats: {entries, "max-depth", "unresolved-pages": entries.length}}`. `source` is the input basename taken from `manifest.source.name` (never absolute), `total-pages` is the number 0 so S2-style arithmetic is safe, `page-model: none` distinguishes it from a real zero-page PDF, and `unresolved-pages` follows S0's null-page-count rule (so it equals the entry count for Office and is not an error signal). Page-less consumers (WI8's S3 mode) must ignore `page`. `outline-source: markdown-headings` is added to the owner doc's closed enum (`pdf-outline|ai-reconstruct|markdown-headings`), `max-depth` is 0 for an empty outline, and S2 never runs in this mode (the source adapter marks it done before S3), so `total-pages: 0` is never fed to MinerU.
- [x] Decision: `materializeConversion({ conversion, outDir, htmlPath = null })` reads `format`/`target` from `conversion.provenance` (no parameter overrides them), and `htmlPath` is an explicit optional file path (nothing derives HTML from the engine); when supplied it must be a regular non-symlink file with an `.html`/`.htm`/`.shtml` extension, at most `OFFICE_ENGINE_DEFAULTS['max-input-bytes']`, and outside `outDir` (else `html-invalid`, so no stray source artifact remains), and it is copied, never moved. No converter produces HTML today; WI7 or a test supplies it.
- [x] Decision: `conversion/meta.yaml` is `{format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, summary: {sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs}, html: true|false}`. The summary is the v1 manifest summary (legacy `skippedAssets` is stripped); `converter.version` is `provenance.engineVersion`; `source.name` is the manifest's `source.name` and `source.sha256` is `provenance.sourceSha256`; no timestamp or absolute path.
- [x] Decision: the manifest asset gains optional `role` (`image|unknown`, WI13 extends the set) and `role-source` (`extension`), added to the canonical manifest copy and validated by `assertManifestRepresentable` when present; default `image` for allowed media extensions, `unknown` otherwise. The WI4/WI5 converters keep emitting the unchanged schema, so their suites stay green, and a test covers valid and invalid roles. `role-source` is required exactly when `role` is present, and `defaultRole(ext)` is exported from `office-manifest.mjs` so the unit test has a stable import.
- [x] Decision: publish is in-place and ordered. `materializeConversion` requires the conversion result to live in `outDir` (`resolve(outDir) === dirname(resolve(conversion.outputPath))` and `resolve(conversion.mediaDir) === resolve(outDir, 'media')`, else `source-mismatch`); `media/` is therefore already in place and is never moved, copied or rolled back. Staging is `<outDir>/.canonical-tmp-*`. Destinations `conversion/full.md`, `conversion/full.html`, `conversion/meta.yaml`, `outline.yaml` must be absent (`destination`). `conversion.manifestPath` must equal `<outDir>/assets/manifest.yaml` (else `source-mismatch`), its original bytes are backed up in memory; publish order is outline → meta → full.html → new manifest (atomic replace) → `rename(conversion.outputPath, conversion/full.md)` as the commit point. A failure before the commit point restores the original manifest and removes every file already published in reverse order; a failure at the rename does the same. After success no `out.md` remains and the staging directory is removed in `finally`.
- [x] Decision: `materializeConversion` resolves to `{fullMdPath, fullHtmlPath|null, metaPath, outlinePath, manifestPath}` and rejects with `ConversionWorkdirError` `{code, message, detail?}` where `code` is one of `destination`, `source-mismatch`, `html-invalid`, `manifest-invalid`, `rollback`, `publish-failed`.
- [x] Proof: the contract constants are exported and asserted by the Phase 2 tests.

Exit Criteria:

- [x] Every path, field, enum, default and publish step is named here and implemented as a constant.
- [x] No timestamp or absolute path can enter `meta.yaml`, `outline.yaml` or the manifest.

## Phase 2 — Materializer implementation and offline tests

Targets: `tools/ingest-pipeline/src/core/conversion-workdir.mjs`, `tools/ingest-pipeline/tests/conversion-workdir.test.mjs`, `tools/ingest-pipeline/src/core/office-manifest.mjs`, `tools/ingest-pipeline/tests/office-manifest.test.mjs`
Skill: none

- [x] Add: `outlineFromMarkdown(text, {target, source})` ignoring fenced code, mapping heading level to depth, dropping empty titles and keeping the first duplicate.
- [x] Add: `materializeConversion(...)` implementing the Phase 1 publish order, rollback, manifest role extension and meta/outline writes.
- [x] Fix: extend `assertManifestRepresentable` to validate `role` and `role-source`; the WI4 and WI5 suites stay green (no converter behavior changes).
- [x] Add: tests with a crafted conversion result (md only, md + htmlPath, no assets, assets with each extension, unknown extension), a pre-existing destination, a rollback assertion (rename made to fail), and two runs asserting byte-identical outputs.
- [x] Proof: `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs tools/ingest-pipeline/tests/office-manifest.test.mjs tools/ingest-pipeline/tests/office-convert.test.mjs tools/ingest-pipeline/tests/legacy-convert.test.mjs` exit 0.

Exit Criteria:

- [x] Outline entries equal the headings of `full.md` for every test document.
- [x] A failed publish leaves no canonical file behind.

## Phase 3 — Corpus determinism and row contract

Targets: `tools/ingest-pipeline/tests/conversion-corpus.test.mjs`
Skill: none

- [x] Decision: the row set is exactly the 12 committed fixtures, one row each: docx/requirements, pptx/crop-to-0 and xlsx/nop-file-orm are `skipped(needs-nop-cli)` unless `OFFICE_REAL_STACK=1` (then `converted`, with manifest asset count equal to the source media 0/1/0 and a non-empty outline); doc/47304, xls/48325, ppt/text-shapes, odt/character-styles, ods/test-spreadsheet, odp/test-presentation and rtf/tracked-changes are `converted`; html/flex-layout and md/custom-dsl are `refused(unsupported-format)`. The seven legacy and two text rows are the WI5 matrix rows in `matrix.md`; the three OOXML rows cite the WI4 real-smoke record because `matrix.md` lists nop-cli verdicts (for example pptx/crop-to-0 `loses`), not convertOffice outcomes.
- [x] Add: for every converted row, convert twice (or copy the conversion and rebuild its result paths) and materialize each into its own directory, then assert byte-identical `conversion/full.md`, `outline.yaml`, `assets/manifest.yaml` and `conversion/meta.yaml`; assert the layout is complete, no `out.md` survives, every image ref resolves from the workdir root, outline entries equal the headings, and each manifest asset's `bytes`/`sha256`/`origin` matches the source media (never byte-equality alone).
- [x] Add: an intentionally corrupted conversion (wrong heading, dangling ref, wrong hash) fails each content assertion.
- [x] Proof: `node --test tools/ingest-pipeline/tests/conversion-corpus.test.mjs` exit 0 with the OOXML rows skipped when the stack is absent.

Exit Criteria:

- [x] The row set is exactly the 12 committed fixtures, one row each.
- [x] A corrupted artifact fails a content assertion, not only a byte comparison.

## Phase 4 — Owner doc and final verification

Targets: `docs/architecture/ingest-pipeline.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: owner doc Workdir Layout/Testing update with the canonical layout, the outline and meta schemas, the root-relative ref base, the role extension, the publish order and the determinism command.
- [x] Add: one aggregate log entry appended to the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] The owner doc is the contract WI7 reads before writing `state.yaml`.
- [x] No owner-doc or log update is silent.

## Execution
- Executor: executor-wi6

## Draft Review Record
- dispatch review #review-run20261223-wi6-1-7b4d2e95 to reviewer-wi6
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi6-1-7b4d2e95
- dispatch review #review-run20261223-wi6-2-d8c5a031 to reviewer-wi6
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi6-2-d8c5a031
- dispatch review #review-run20261223-wi6-3-1a7f4e68 to reviewer-wi6
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi6-3-1a7f4e68
- dispatch review #review-run20261223-wi6-4-6e0b2d94 to reviewer-wi6
- 2026-12-23：iteration 4，共识 pass #review-run20261223-wi6-4-6e0b2d94

## Verification

- pass canonical-test run20261223-wi6-c9e1f4a2 exit=0 payload=462a4e9f1c1cffbfaf49f65769e6a5ee8ddb92da94d3df93822caf3ca40d901d
- pass package-test run20261223-wi6-7b3d5e08 exit=0 payload=462a4e9f1c1cffbfaf49f65769e6a5ee8ddb92da94d3df93822caf3ca40d901d
- pass docs run20261223-wi6-2f8a6c41 exit=0 payload=462a4e9f1c1cffbfaf49f65769e6a5ee8ddb92da94d3df93822caf3ca40d901d
- payload 462a4e9f1c1cffbfaf49f65769e6a5ee8ddb92da94d3df93822caf3ca40d901d base=2e1825aa188abad4575374ec335405de0d751b0b paths=["docs/architecture/ingest-pipeline.md","docs/plans/multi-format-document-pipeline/2026-12-23-0300-wi6-canonical-output-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/src/core/conversion-workdir.mjs","tools/ingest-pipeline/src/core/office-manifest.mjs","tools/ingest-pipeline/tests/conversion-corpus.test.mjs","tools/ingest-pipeline/tests/conversion-workdir.test.mjs","tools/ingest-pipeline/tests/office-manifest.test.mjs"]
- Evidence canonical-test: `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs` -> 19 tests / 19 pass / 0 fail. Covers the pinned layout and vocabularies, outline derivation (fenced code ignored, empty titles dropped, first duplicate kept, empty outline max-depth 0), md-only and md+htmlPath materialization, every representable media extension plus the unknown-extension refusal, root-relative refs, meta summary stripping `skippedAssets`, destination refusal for all four destinations, rollback on a failing rename (read-only `conversion/` and read-only `assets/`), manifest restore at the commit-point rename failure (macOS immutable flag; skipped elsewhere), and byte-identical repeated runs.
- Evidence Phase 2 proof: `node --test conversion-workdir.test.mjs office-manifest.test.mjs office-convert.test.mjs legacy-convert.test.mjs` -> 80 tests / 80 pass / 0 fail (conversion-workdir 19, office-manifest 19, office-convert 20, legacy-convert 22). The WI4/WI5 suites are unchanged and green.
- Evidence package-test: `pnpm -C tools/ingest-pipeline test` -> 323 tests / 318 pass / 0 fail / 5 skipped. Baseline was 287/285/2; the delta is +36 (19 conversion-workdir, 14 conversion-corpus, 3 office-manifest) and +3 skipped OOXML corpus rows.
- Evidence corpus rows (`node --test tools/ingest-pipeline/tests/conversion-corpus.test.mjs`): default run 14 tests / 11 pass / 3 skipped (docx/requirements, pptx/crop-to-0, xlsx/nop-file-orm skipped as needs-nop-cli); 7 legacy/ODF/RTF rows converted and materialized twice with byte-identical full.md/outline.yaml/manifest.yaml/meta.yaml; html/flex-layout and md/custom-dsl refused(unsupported-format); corrupted-artifact case fails the outline, ref and hash assertions.
- Evidence corpus rows with the real stack: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/conversion-corpus.test.mjs` -> 14 tests / 14 pass / 0 fail / 0 skipped; the three OOXML rows converted twice with manifest asset counts 0/1/0 and non-empty outlines (20/3/5 entries), all canonical artifacts byte-identical.
- Evidence docs: `npm run check:docs` -> exit 0. `check-doc-references` 88 active docs, 824 local / 22 external / 123 example / 1 source / 1 optional-source; `check-doc-timeliness` 76 docs with no configured-pattern findings; the garbled-text scan is the documented non-blocking heuristic (7 candidate files, 4 likely-garbled, pre-existing).
- Note: verification scope is the ingest-pipeline package plus the documentation checks; the real-stack corpus run is recorded separately because the default suite must not need nop-cli, Java or the network. The darwin-only manifest-restore test skips elsewhere; the portable rollback tests (read-only conversion/ and assets/ rename failures) run on every platform.

## Closure
- dispatch audit #audit-run20261223-wi6-1-9c5b3e72 to auditor-wi6
- accepted #audit-run20261223-wi6-1-9c5b3e72: independently reran canonical 19/19, package 323/318 pass/5 skipped, corpus 14/14 with OFFICE_REAL_STACK=1 (OOXML assets 0/1/0), docs exit 0; 12-row contract, content assertions, corrupted-artifact case and WI4/WI5 suites verified; receipts and owner doc align; only non-blocking doc/coverage nits. ownership=whole-files payload=462a4e9f1c1cffbfaf49f65769e6a5ee8ddb92da94d3df93822caf3ca40d901d

## Deferred But Adjudicated

### HTML rendering of markdown

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: `full.html` is optional and only passes through an HTML artifact the caller supplies; rendering markdown to HTML would add a dependency and a second representation nobody consumes yet.
- Successor Required: `no` (reopening trigger: a consumer requires HTML for a markdown-only format)
