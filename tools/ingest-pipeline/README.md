# ingest-pipeline

Standalone tool: **one PDF in -> one analyzed workdir out** (stages S0-S6).

```
node cli.mjs --input <pdf> --output <dir> [--config my.yaml] [--resume] [--until S3]
```

Exit codes: `0` complete (or `--until` reached) · `2` halt (agent arbitration required) · `3` stage failed.

Owner doc: [`docs/architecture/ingest-pipeline.md`](../../docs/architecture/ingest-pipeline.md) (stage table, invariants, config, MinerU provisioning).

## Workdir layout (`<output>/<pdf-stem>/`)

`state.yaml` (sole state authority) · `outline.yaml` · `classify.yaml` · `conversion/full.md` · `split/chapters/` (md + yaml sidecars) · `images/` (registry + assets) · `document.yaml` · `summary.md` · `decisions/` · `workitems/` · `acceptance.yaml`.

Sidecar field note: `truncated: true` means the summarizer's INPUT was tail-truncated at
`pipeline.summaries.chapter-max-chars` (the summary may understate the chapter tail) — the
chapter md itself is never truncated. Post-split edits (table fixes, S4 textify) can also
leave split-time `sha256` stale in sidecars/index; re-running the affected stage refreshes them.

## Stages

| Stage | What happens | Executor |
|---|---|---|
| S0 structure-source | PDF outline extraction (pdfjs-dist) + TOC crosscheck; outline-less docs route to TOC-regex / AI outline reconstruction / line chunks (`pipeline.structure.source: auto`) | program (+classifier, +summarizer) |
| S1 classify | doc class A-E via decision model; low-confidence arbitration by a second model; AI tiebreaker on divergence (2-of-3 majority; three-way split settles at capped confidence + workitem — no halt); encoded rulings (`models.classifier.overrides`) settle known-bias families with provenance; only class E and unreachable-AI cases halt | classifier (+arbiter, +tiebreaker) |
| S2 convert | MinerU adapter (CLI mode): per-page read -> `pdf-page-N` anchors; image locator registry | program |
| S3 split | strip converter headings, then the split-chapters flow (`--outline`, headingize v2) as a subprocess — byte-identical code path; chapter English names adjudicated at document level (glossary + batched naming -> `<doc>/chapter-names.yaml`, second split pass consumes it); chapter sidecars seeded | program +namer |
| S4 images | crop export -> vision classification (6 classes) -> textify table/form/flow (HTML/mermaid) with source link kept / photo kept / logo+decorative removed | vision |
| S5 summaries | per-chapter EN summary into sidecars + document summary -> `document.yaml` + `summary.md` | summarizer |
| S6 acceptance | gate: no `acceptance.yaml` -> halt with guidance; accepted -> cross-verdict closes S5+S6 | classifier |
| S7 extract | disabled by default (structured extraction is a downstream concern) | — |

## Chapter English names (`pipeline.naming:`)

Chapter file names are `<NNN>-<slug>.md` with an **ASCII** slug, so every path is English —
including documents whose headings are Chinese or Traditional Chinese.

- **Who decides**: the AI sees every chapter title at once (`namer` role), emits a glossary plus one English name per chapter, and the slug is derived locally from that name — a name and its slug can never disagree.
- **When**: inside S3. Pass 1 splits with mechanical slugs, naming writes `<doc>/chapter-names.yaml`, pass 2 re-splits with `--names`. Post-split renaming would be erased by the next S3/S4 re-split (`split-chapters` wipes `chapters/`).
- **Cost**: `mode: nonascii` (default) names a document only when some title is not ASCII; all-ASCII documents keep a single split pass and no LLM call.
- **Degradation**: invalid/missing name retries once (the retry prompt carries the rejection reason), then falls back to an ASCII mechanical slug **with** a workitem — a CJK path is never silently accepted.
- **Reuse**: `chapter-names.yaml` is keyed by seq + verbatim source title, so a re-split that shifts numbering only re-names chapters whose titles actually changed.

## Retrieval handoff (`retrieval:`)

When a workdir reaches S5 (summaries done — the gate the retrieval service walks on), a
post-hook refreshes that document's chunk + embedding index so it is searchable without a
manual sweep. The index is owned by `tools/knowledge-query/index.ts` and lives in its
disposable `index-data/`; the analyzed workdir remains the single source of truth and gains
no vector artifacts of its own. `on-failure: warn` (default) never fails the pipeline.

## MinerU provisioning (S2)

Provision a Python venv with the MinerU CLI at `vendor/mineru-venv/`, or point
`MINERU_CLI` (or `models.convert.endpoint` in config) at any CLI path or HTTP service URL.
The venv is machine-local and never committed.

## Tests

`pnpm test` — node:test; PDFs and fixtures are generated programmatically
(`tests/helpers/`), no binary fixtures.
