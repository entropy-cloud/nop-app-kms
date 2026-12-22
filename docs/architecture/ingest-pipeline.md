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

## Configuration

`config.default.yaml` ships defaults; user configs deep-merge over it (lists replace wholesale). Batch runs use `config.batch.yaml`-style overrides for per-target classification rulings and split parameters. LLM endpoints come from env vars with `${VAR:-fallback}` syntax.

## Testing

`pnpm -C tools/ingest-pipeline test` — node:test suites covering S0-S6, naming, config merge, providers, and the query walker; PDFs are generated programmatically (`tools/ingest-pipeline/tests/helpers/build-pdf.mjs`).

Multi-format validation corpus: `tools/ingest-pipeline/tests/corpus/office/` holds `corpus.yaml` (pinned source URLs, revisions, formats and licenses) plus `corpus.lock.json` (reviewed size + sha256), covering docx/xlsx/pptx/doc/xls/ppt/odt/html/md with two downloads per format and one committed fixture per format. Fetch and verify with `node tools/ingest-pipeline/tests/corpus/office/fetch.mjs --fetch` then `--check` (`--report` prints per-format coverage); `downloads/` is gitignored and never committed, and its offline suite runs in the package test glob. Every source carries a license, every committed fixture needs a `NOTICE.md` entry, and a changed upstream file surfaces as `hash-mismatch` rather than silent drift.

Format support matrix: `node tools/ingest-pipeline/tests/corpus/office/matrix.mjs --run` converts the corpus through `nop-cli` (`NOP_CLI` or `--engine` overrides the command) and writes the committed `matrix.md` + `matrix.json`; raw conversion output stays in the gitignored `matrix-out/`. Every row records the exact argv, engine and version, exit code, output statistics, a verdict (`converts` / `loses` / `fails` / `unsupported`), a concrete loss note and the successor work item that owns the gap. `--verify` re-runs the matrix and exits non-zero on any projected drift (exit 2 when the engine cannot be spawned), so a converter change surfaces as a diff instead of silent drift; re-baseline deliberately with `--run` after reviewing the new rows. This matrix is the conversion baseline WI4 (OOXML), WI5 (legacy/ODF) and WI7 (source adapter) inherit, and `ooxml-inventory.mjs` (node:zlib only, bounded ZIP reader) is the source-side inventory behind its verdicts.

## MinerU Provisioning

S2 needs the MinerU CLI (Python). Provision a venv at `tools/ingest-pipeline/vendor/mineru-venv/` or point `MINERU_CLI` at any CLI path / HTTP service URL. The venv itself is machine-local and never committed.
