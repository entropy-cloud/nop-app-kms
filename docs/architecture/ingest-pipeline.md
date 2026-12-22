# Ingest Pipeline

Owner doc for `tools/ingest-pipeline/`: the production layer that turns one PDF into one structured knowledge workdir.

## CLI Contract

```
node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir> [--config my.yaml] [--resume] [--until S3]
```

Exit codes: `0` complete (or `--until` reached) · `2` halt — agent arbitration required · `3` stage failed.
A halt (exit 2) is a designed stop, not an error: the run parks the decision, records it under `decisions/` + `workitems/`, and waits for an external agent or human to resolve it.

## Workdir Layout

`<output>/<pdf-stem>/`: `state.yaml` (sole state authority) · `outline.yaml` · `classify.yaml` · `analyzed/<doc>/conversion/full.md` · `split/chapters/` (markdown + YAML sidecars) · `images/` (registry + assets) · `document.yaml` · `summary.md` · `decisions/` · `workitems/` · `acceptance.yaml`.

`conversion/` is canonical for every format, not only PDF: `full.md` is the primary text, `full.html` an optional HTML artifact, `meta.yaml` the converter provenance; `media/` holds the assets and their `manifest.yaml`, and `outline.yaml` sits at the workdir root with `page-model: none` for a page-less source. See §Canonical Conversion Workdir.

## Stages

| Stage | What happens | Executor |
|---|---|---|
| S0 structure-source | PDF outline extraction (pdfjs-dist) + TOC crosscheck; outline-less docs route to TOC-regex / AI outline reconstruction / line chunks (`pipeline.structure.source: auto`) | program (+classifier, +summarizer) |
| S1 classify | doc class A-E via a decision model; low-confidence arbitration by a second model; on divergence a generative tiebreaker votes (2-of-3 majority; three-way split settles at capped confidence + workitem). Encoded rulings (`models.classifier.overrides`) settle known-bias families with provenance. Only class E and unreachable-AI cases halt | classifier (+arbiter, +tiebreaker) |
| S2 convert | MinerU adapter (CLI mode): per-page read -> `pdf-page-N` anchors; image locator registry | program |
| S3 split | strip converter headings, then the split-chapters flow (`--outline`, headingize v2) as a subprocess — byte-identical code path; chapter English names adjudicated at document level (`chapter-names.yaml`, second split pass consumes it) | program +namer |
| S4 images | crop export -> vision classification (6 classes) -> textify table/form/flow (HTML/mermaid) with source link kept / photo kept / logo+decorative removed | vision |
| S5 summaries | per-chapter EN summary into sidecars + document summary -> `document.yaml` + `summary.md` | summarizer |
| S6 acceptance | gate: no `acceptance.yaml` -> halt with guidance; accepted -> cross-verdict closes S5+S6 | classifier |
| S7 extract | disabled by default (structured extraction is a downstream concern) | — |

## Invariants

- **Structure recovery is mandatory**: raw text extraction has no markdown headings; every conversion path must pass through headingize (`tools/ingest-pipeline/lib/headingize.mjs`) or chapter quality collapses.
- **Single split path**: S3 invokes `tools/ingest-pipeline/lib/split-chapters.mjs` as a subprocess; there must never be a second splitter.
- **Resumability**: every stage reads/writes `state.yaml`; `--resume` continues a crashed run.
- **Sidecar honesty**: `truncated: true` means the summarizer's INPUT was tail-truncated (`pipeline.summaries.chapter-max-chars`) — the chapter markdown itself is never truncated. Post-split edits can leave stale `sha256` in sidecars; re-splitting refreshes them.
- **ASCII chapter slugs**: chapter files are `<NNN>-<english-slug>.md`; titles stay verbatim. Naming happens inside S3 (the split wipes `chapters/`, so post-hoc renames would be erased). Degradation: invalid name -> one retry with the rejection reason -> mechanical ASCII slug + workitem; a non-ASCII path is never silently accepted.
- **Retrieval handoff**: when a workdir reaches S5, an optional post-hook refreshes that document's query index (config `retrieval:`; failure warns, never fails the pipeline).

## Sibling analyzed/ Data Planes (M-K1..M-K5)

`analyzed/` also hosts machine-normalized model-knowledge packages that are NOT document workdirs — they carry no `state.yaml` and are never claimed by this pipeline's stages:

| Package | Producer | Pipeline id |
| --- | --- | --- |
| `analyzed/erp-orm/`, `analyzed/erp-model/`, `analyzed/erp-runtime/` | `tools/ingest-orm.mjs` / `tools/ingest-model.mjs` / `tools/ingest-runtime.mjs` | — (plain JSON data planes, gitignored) |
| `analyzed/erp-annotations/` | `tools/ingest-annotations.mjs` (M-K5) | `model-package-v1` (declared in its `manifest.json`) |

Only packages declaring `pipeline: model-package-v1` in `manifest.json` are recognized by the knowledge-query `walkPackages()` retriever (see `docs/architecture/knowledge-query.md` §Model Package Walker). Snapshot copies of delivery conclusions live under `docs/reports/model-knowledge-ingestion/` with `_generatedArtifact` provenance headers.

### Model consistency checker (1.2.0)

`tools/check-model-consistency.mjs` is the MC-NN analyzer family over those model packages and the read-only erp checkout. Every registry entry declares the contexts it reads — `model` (the entity quadrant contexts built from `analyzed/erp-model` + `analyzed/erp-orm`), `orm`, `fsm`, `config`, `erp` — and one run loads only the union of contexts declared by the selected checks:

```bash
node tools/check-model-consistency.mjs [--model <dir>] [--orm <dir>] [--checks MC-01,MC-06]
    [--fsm <dir>] [--config <dir>] [--erp <root>] [--no-default-report] [--report <path>]
```

- Inputs and defaults: `--fsm` defaults to `<erp-root>/state-machines`, `--config` to `analyzed/erp-config`, `--erp` to the erp checkout; precedence is explicit flag > `ERP_DIR` environment > built-in default.
- Report ownership: a full run writes the canonical analyzed/erp-model/consistency-report.json (the file the query walker aggregates per entity) plus `--report`; `--no-default-report` suppresses the canonical write, so a scoped run cannot overwrite it.
- Missing contexts: a flag-supplied path that does not exist is a tooling error (exit 1). An environment/default path that does not exist marks its context missing — every check needing it is skipped with one `{check, context, source}` entry in `coverage.skipped[]` and `checkCounts[id].skipped = true`, which is neither a silent no-op nor an error.
- Exit code 0 means the selected checks ran (findings are data, not failure); MC-NN findings never change the exit code.

| Check | Contexts | Mapping rule | Codes (severity) |
| --- | --- | --- | --- |
| MC-06 | fsm, config, orm | fsm `stateProp` field → ORM field dict → dictionary options; `stateValue ?? state.id` normalized by `convertStateValue(..., stateValueType)`; entity resolved in pinned order entity var → file name → minus `StateMachine` → minus `Approval`/`Document` | `fsm-unknown-entity` (error), `fsm-entity-name-unmapped` (warn), `fsm-unknown-state-prop` (error), `fsm-missing-dict` (warn), `fsm-dict-missing` (info), `fsm-state-value-not-in-dict` (warn), `fsm-composite-state-unsupported` (info) |
| MC-07 | erp | Maven pom dependencies (erp group or known artifact) ∪ `IErp*Biz` import module pairs; three-color DFS reports every cycle path with its `pom:<file>` / `biz:<file>` edge sources, Kahn emits the deterministic topological order | `module-dep-cycle` (error), `module-pom-missing` (warn), `module-unknown` (warn), `module-self-edge` (info) |
| MC-08 | erp | BOM header product → BOM line material graph; static DFS reports full cycle paths with BOM/line provenance | `bom-cycle` (error), `bom-line-orphan` (warn), `bom-product-missing` (warn), `bom-material-seed-missing` (info), `bom-duplicate-line` (info) |

Per-check coverage records what was actually read: MC-06 `modelsTotal` / `modelsChecked` / `modelsSkipped` / `fieldsResolved` / `dictsResolved` / `stateValuesChecked` / `stateValuesOutOfDict` (plus the per-step `resolvedBy` record), MC-07 `modules` / `pomEdges` / `bizEdges` / `bizImportLines` / `cycles` / `topoOrderFirst20`, MC-08 `boms` / `lines` / `nodes` / `edges` / `cycles`. `--list-checks` prints each entry's source pair, contexts, mapping rule and severities.

## Configuration

`config.default.yaml` ships defaults; user configs deep-merge over it (lists replace wholesale). Batch runs use `config.batch.yaml`-style overrides for per-target classification rulings and split parameters. LLM endpoints come from env vars with `${VAR:-fallback}` syntax.

## Office Conversion Engine Adapter

`tools/ingest-pipeline/src/core/office-engine.mjs` is the single process boundary for Office (docx/pptx/xlsx) conversion. Callers pass the resolved `engines.office` object and never spawn the engine themselves; the pair table is the extension point (WI4/WI5 add formats, the adapter stays unchanged).

```js
const engine = createOfficeEngine({ config, log, env });
const result = await engine.convert({ inputPath, format, target, outDir, signal, validateOutput });
```

- Request: `format` is one of `docx | pptx | xlsx`, `target` one of `md | shtml`; `outDir` is created recursively; `signal` is an optional `AbortSignal`; `validateOutput` is an optional sync or async `(text) => { ok, reason }`.
- Result: `{ outputPath, assetsDir, outputBytes, outputSha256, assets, provenance }`. `outputPath` is the absolute `<outDir>/out.<target>` (the target is the only extension authority), `assetsDir` is `<outDir>/media` when a docx conversion extracted assets (else `null`), and `assets` is `[{ name, bytes, sha256 }]` sorted by name with single-segment names.
- Provenance: `{ engine, engineVersion, format, target, argvTemplate, outputBytes, outputSha256 }`. `engine` is the resolved command's basename, `engineVersion` is the parsed numeric version, and `argvTemplate` holds relative names only. No timestamp, duration or absolute path is recorded, so the same conversion always yields the same provenance.

Supported pairs:

| Format | Targets | Engine argv |
| --- | --- | --- |
| docx | md | `convert -a media -o out.md input.docx` |
| pptx | md | `convert -o out.md input.pptx` |
| xlsx | md, shtml | `convert -o out.<target> input.xlsx` |

Anything else is `unsupported-pair`; the argv is a fixed array per pair (`buildArgv`), never an interpolated filename or shell string.

### Error Vocabulary

Every failure is one `OfficeEngineError` of `engine-missing`, `spawn-failed`, `engine-version`, `input-invalid`, `unsupported-pair`, `timeout`, `cancelled`, `engine-failed`, `empty-output`, `output-too-large` or `output-invalid`, carrying `{ code, message, detail?, exitCode?, signal?, stderrTail? }`. `stderrTail` is bounded to 4 KiB, `message` never contains a temp path, and a `validateOutput` reason lands in `detail`.

### Configuration

| Key | Default | Meaning |
| --- | --- | --- |
| `command` | `${NOP_CLI:-nop-cli}` | one executable, no arguments, no shell |
| `min-version` | `"2.0"` | numeric dot segments compared segment-wise |
| `timeout-ms` | `120000` | one conversion, enforced on the process group |
| `kill-grace-ms` | `2000` | SIGTERM to SIGKILL escalation delay |
| `max-input-bytes` | `134217728` | input size ceiling |
| `max-output-bytes` | `67108864` | converted output ceiling |
| `max-stdio-bytes` | `65536` | captured stdout/stderr per stream |

`command` must be one executable string: whitespace, quotes and shell metacharacters are rejected, a value containing a path separator resolves against the package root then the repo root, and a bare name is looked up on `PATH`. `min-version` must be a quoted dotted string. `validateConfig` rejects every invalid value with its dotted field; the section is optional in a caller-supplied partial config and shipped defaults fill it in.

### Process Discipline

- The version is probed once per adapter instance (`command --version`, stdout and stderr combined, 10 s timeout) and cached by resolved command; a missing command is `engine-missing`, any other spawn error `spawn-failed`, and an unparsable, too-low or timed-out probe `engine-version`.
- The input is validated first (regular file, not a symlink, extension matching `format`, size 1..`max-input-bytes`), then copied into a per-call `mkdtemp(<outDir>/.office-engine-)`; the child runs there with `shell: false` and that directory is removed in `finally` on every path.
- The child is spawned `detached` on POSIX; a timeout or abort signals the whole process group (SIGTERM, wait `kill-grace-ms`, SIGKILL) with `child.kill` as the Windows/fallback path, so a grandchild started by the engine does not survive.
- Output validation is ordered: missing file, trimmed-empty content, symlink, over `max-output-bytes`, existing destination, then `validateOutput` rejection. A zero exit code is never proof by itself. Outputs and assets move into `outDir` by rename and an existing destination is `output-invalid`, never overwritten.

## Legacy And ODF Conversion

`tools/ingest-pipeline/src/core/legacy-convert.mjs` is the in-process counterpart for the formats no external engine converts. It validates one input, dispatches it to a per-format JS adapter, extracts ODF `Pictures/` media through the shared bounded ZIP reader, scans the produced markdown, and publishes `<outDir>/out.md`, `<outDir>/media/` and `<outDir>/assets/manifest.yaml` all-or-nothing. `tools/ingest-pipeline/src/core/office-manifest.mjs` owns the version-1 manifest schema, the media-name rules, the image-reference scan and the atomic publish for both the OOXML and the legacy path.

```js
const result = await convertLegacy({ inputPath, format, target: 'md', outDir, signal, maxInputBytes });
```

- `format` is one of `doc | xls | ppt | odt | ods | odp | rtf`; `target` is `md`; `maxInputBytes` defaults to the shipped `engines.office.max-input-bytes`.
- Result: `{ outputPath, mediaDir, manifestPath, assets, summary, provenance }`. `summary` is `{sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs, skippedAssets}`; `skippedAssets` is returned but stripped from the committed manifest, which keeps exactly the OOXML version-1 shape.
- `provenance` is `{ engine, engineVersion, format, target, argvTemplate: [], sourceSha256, manifestSha256 }`: `engine` is the JS library and `engineVersion` its installed version.
- `signal` is checked before parsing and before publishing. The JS parsers are synchronous, so a parse in progress is not interruptible; an aborted signal surfaces as its own `AbortError` at the next check and never leaves a half-published output.

| Format | Adapter | Output structure |
| --- | --- | --- |
| doc | word-extractor | body text (the library exposes no paragraph styles, so no headings) |
| xls | xlsx | one `# <sheet>` section per worksheet plus markdown tables |
| ppt | ppt-to-text | one `## Slide N` section per slide |
| odt | officeparser | headings, paragraphs, lists and tables; `Pictures/*` media |
| ods | officeparser | one `# <sheet>` section per sheet plus tables; `Pictures/*` media |
| odp | officeparser | one `## Slide N` section per slide; `Pictures/*` media |
| rtf | officeparser | text, headings and basic tables |

Per format: `doc` supports Word 97+ binary documents and refuses Word 6/95 as `parse-failed`; `xls`, `ppt`, `odt`, `ods`, `odp` and `rtf` are supported. Every format refuses a text-empty document as `empty-output`, and a malformed or unreadable input with its own code (`archive-invalid` for a broken ODF container, `parse-failed` when the parser throws).

### Legacy Error Vocabulary

Every failure is one `LegacyConvertError` of `unsupported-format` (dispatch with no library), `parse-failed` (the library throws), `empty-output` (no text), `asset-unsafe` / `asset-too-large` / `archive-invalid` (ODF `Pictures/` entry through the shared ZIP reader), `asset-missing` (markdown reference without an asset), `manifest-invalid` (manifest shape or an unresolvable image form), `output-invalid` (publish, target, outDir or a pre-existing destination) or `input-invalid` (regular file, symlink, extension, size). Word 6/95 `.doc` files are `parse-failed`: their FIB magic is `0xA5DC` and no evaluated JS library reads them. An ODF `Pictures/` entry with a non-media extension (for example `.svm`) is skipped and counted, never published.

## Canonical Conversion Workdir

`tools/ingest-pipeline/src/core/conversion-workdir.mjs` turns one WI4/WI5 conversion result into the workdir layout every downstream stage reads. It is the single definition of the canonical artifacts; the converters keep their `out.md` staging contract.

| Path | Content |
| --- | --- |
| `<workdir>/conversion/full.md` | primary text (the converted `out.md`, moved at the commit point) |
| `<workdir>/conversion/full.html` | optional HTML artifact, written only when the caller supplies `htmlPath` |
| `<workdir>/conversion/meta.yaml` | converter provenance and the v1 summary |
| `media/<name>` | assets, already in place from the conversion; the materializer never moves, copies or rolls them back |
| `<workdir>/assets/manifest.yaml` | the v1 manifest plus the optional `role` / `role-source` |
| `outline.yaml` | S0's outline schema derived from the markdown headings |

`materializeConversion({ conversion, outDir, htmlPath = null })` reads `format` / `target` from `conversion.provenance` (no parameter overrides them) and requires the conversion result to live in `outDir`: `outputPath` directly under it, `mediaDir` equal to `<outDir>/media`, `manifestPath` equal to `<outDir>/assets/manifest.yaml`, else `source-mismatch`. `htmlPath` is an explicit external file (regular, not a symlink, `.html` / `.htm` / `.shtml`, at most `engines.office.max-input-bytes`, outside `outDir`) that is copied, never moved. It resolves to `{fullMdPath, fullHtmlPath|null, metaPath, outlinePath, manifestPath}`.

Image references in `full.md` stay workdir-root-relative (`media/<name>`): the markdown file lives under `conversion/`, but a consumer resolves references against the workdir root.

### Outline Schema

`outlineFromMarkdown(text, {target, source})` emits S0's schema:

```yaml
target: md
source: requirements.docx
outline-source: markdown-headings
total-pages: 0
page-model: none
entries:
  - {title: One, depth: 1, page: null}
stats: {entries: 1, max-depth: 1, unresolved-pages: 1}
```

- `source` is the input basename (`manifest.source.name`), never absolute; `target` is the conversion target.
- ATX headings only; fenced code is ignored, empty titles are dropped and the first of a duplicate title is kept (case-insensitive, like S0's dedupe).
- Every entry is page-less: `page: null`, `total-pages: 0` (a number, so S2-style arithmetic is safe), `page-model: none` (distinguishing it from a real zero-page PDF) and `unresolved-pages` equal to the entry count (S0's null-page rule, not an error signal). `max-depth` is 0 for an empty outline; page-less consumers ignore `page`.
- `outline-source` is one of the closed enum `pdf-outline | ai-reconstruct | markdown-headings`.
- S2 never runs in this mode: the source adapter marks it done before S3, so `total-pages: 0` is never fed to MinerU.

### Meta Schema

`<workdir>/conversion/meta.yaml` is `{format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, summary, html: true|false}`. `converter.version` is `provenance.engineVersion`, `source.name` the manifest's source name, `source.sha256` `provenance.sourceSha256`, and `summary` the v1 manifest summary with legacy `skippedAssets` stripped. No timestamp or absolute path enters it, `outline.yaml` or the manifest.

### Asset Role

A canonical manifest asset carries the optional pair `role` (`image | unknown`; the image work items extend the set) and `role-source` (`extension`). `role-source` is required exactly when `role` is present, and the WI4/WI5 converters keep emitting the unchanged v1 shape. `defaultRole(extension)` is the single extension-to-role rule: `image` for representable media, `unknown` otherwise.

### Publish Order And Rollback

Publishing is in-place and ordered: `outline.yaml` -> `<workdir>/conversion/meta.yaml` -> `<workdir>/conversion/full.html` (when supplied) -> atomic manifest replace -> `rename(out.md, <workdir>/conversion/full.md)` as the commit point. The four canonical destinations must be absent first (`destination`), and the original manifest bytes are backed up in memory. A failure before the commit restores the manifest and removes every file already published in reverse order; the staging directory `<outDir>/.canonical-tmp-*` is always removed. A failure is one `ConversionWorkdirError` of `destination`, `source-mismatch`, `html-invalid`, `manifest-invalid`, `rollback` (rollback left residue) or `publish-failed` (rollback completed).

## Testing

`pnpm -C tools/ingest-pipeline test` — node:test suites covering S0-S6, naming, config merge, providers, the query walker, and the Office conversion layer; PDFs are generated programmatically (`tools/ingest-pipeline/tests/helpers/build-pdf.mjs`). The Office suites (`tools/ingest-pipeline/tests/office-engine.test.mjs`, `office-assets.test.mjs`, `office-convert.test.mjs`, `office-manifest.test.mjs`, `zip-reader.test.mjs`) drive `tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh` and in-memory archives built by `tools/ingest-pipeline/tests/helpers/build-zip.mjs`, so they need no Java, `nop-cli` or network. The legacy suite `node --test tools/ingest-pipeline/tests/legacy-convert.test.mjs` converts the committed corpus fixtures through the installed JS libraries and needs no network after install.

Office conversion with assets: `convertOffice({ engine, inputPath, format, target, outDir, signal, validateOutput, maxInputBytes })` in `tools/ingest-pipeline/src/core/office-convert.mjs` is the conversion entry above the engine adapter. It extracts the source media part (`word/media`, `ppt/media` or `xl/media`, via `tools/ingest-pipeline/src/core/office-assets.mjs`), runs the engine, reconciles the source and engine media sets, resolves every markdown image reference in the non-code body (fenced blocks and inline code are ignored), and publishes `<outDir>/out.md`, `<outDir>/media/<name>` and `<outDir>/assets/manifest.yaml` all-or-nothing. The version-1 manifest is `{version, format, target, converter: {engine, version, argvTemplate}, source: {name, sha256}, assets: [{name, path, origin, bytes, sha256, status, refs}], summary: {sourceMedia, engineMedia, extracted, referenced, unreferenced, totalRefs}}`, sorted by name and free of timestamps and absolute paths; `path` is always `media/<name>`, `origin` is the archive entry or `engine:<name>`, and `status` is `referenced` (refs > 0) or `unreferenced`. A reference that does not resolve fails the conversion (`asset-missing`), so a successful conversion has no dangling reference. `maxInputBytes` is optional and carries the resolved `engines.office` limit when it differs from the shipped default.

Real-stack smoke: `OFFICE_REAL_STACK=1 node --test tools/ingest-pipeline/tests/office-real-smoke.test.mjs` runs `fetch.mjs --check` first (skipping when the corpus is absent), attempts all six OOXML corpus documents and records one outcome per document, including two expected `empty-output` refusals, then re-runs `matrix.mjs --verify`. Without the variable the suite is skipped; the default suite never invokes `nop-cli`, Java or the network.

Multi-format validation corpus: `tools/ingest-pipeline/tests/corpus/office/` holds `corpus.yaml` (pinned source URLs, revisions, formats and licenses) plus `corpus.lock.json` (reviewed size + sha256), covering docx/xlsx/pptx/doc/xls/ppt/odt/ods/odp/rtf/html/md with two downloads per format and one committed fixture per format. Fetch and verify with `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch` then `--check` (`--report` prints per-format coverage); `downloads/` is gitignored and never committed, and its offline suite runs in the package test glob. Every source carries a license, every committed fixture needs a `NOTICE.md` entry, and a changed upstream file surfaces as `hash-mismatch` rather than silent drift.

Format support matrix: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` converts the corpus and writes the committed `matrix.md` + `matrix.json`; raw conversion output stays in the gitignored `matrix-out/`. OOXML rows go through `nop-cli` (`NOP_CLI` or `--engine` overrides the command); legacy/ODF/RTF rows go through `convertLegacy` in process, recording the JS library as `engine` and its version. The header lists every engine with its version and each row carries its own `engine` field, so mixed rows are explicit. Every row records the exact argv (null for in-process rows), engine and version, exit code, output statistics, a verdict (`converts` / `loses` / `fails` / `unsupported`), a concrete loss note (a legacy refusal records its closed error code) and the successor work item that owns the gap. `--verify` re-runs the matrix and exits non-zero on any projected drift (exit 2 when the engine cannot be spawned), so a converter change surfaces as a diff instead of silent drift; re-baseline deliberately with `--run` after reviewing the new rows. This matrix is the conversion baseline WI4 (OOXML), WI5 (legacy/ODF) and WI7 (source adapter) inherit, and `tools/ingest-pipeline/src/core/zip-reader.mjs` (node:zlib only, bounded ZIP reader) is the shared reader behind the source inventory (`ooxml-inventory.mjs`) and the Office asset extractor.

Canonical conversion suites: `node --test tools/ingest-pipeline/tests/conversion-workdir.test.mjs` proves the materializer contract (canonical layout, HTML pass-through, role extension, destination refusal, rollback when a rename fails, manifest restore at the commit point, byte-identical repeated runs). `node --test tools/ingest-pipeline/tests/conversion-corpus.test.mjs` is the determinism command for the canonical output contract: it pins one row per committed corpus fixture (12 rows: 3 OOXML rows gated by `OFFICE_REAL_STACK=1`, 7 legacy/ODF/RTF rows converted, html/md refused as `unsupported-format`), converts every converted row twice, materializes both and asserts byte-identical `<workdir>/conversion/full.md`, `outline.yaml`, `<workdir>/assets/manifest.yaml` and `<workdir>/conversion/meta.yaml`, plus content assertions (root-relative refs, outline equal to the headings, asset bytes/sha256/origin against the source media, meta provenance); a deliberately corrupted artifact must fail a content assertion. The default run never invokes `nop-cli`, Java or the network.

## MinerU Provisioning

S2 needs the MinerU CLI (Python). Provision a venv at `tools/ingest-pipeline/vendor/mineru-venv/` or point `MINERU_CLI` at any CLI path / HTTP service URL. The venv itself is machine-local and never committed.
