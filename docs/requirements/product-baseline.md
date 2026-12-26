# Product Baseline Requirements

## Purpose

Define the product baseline that guides implementation slices. This project may start from small complete loops, but each loop is implemented as formal product behavior rather than temporary or demo-only behavior.

## Product Capabilities

- Document ingestion: PDF / Office / legacy formats through S0–S6 stages into one `analyzed/` workdir per target, with `state.yaml` as the sole state authority and resumable stage transitions (`tools/ingest-pipeline/cli.mjs`, `docs/architecture/ingest-pipeline.md`).
- Retrieval and explanation: full or incremental indexing of `analyzed/` documents and `model-package-v1` packages, SQLite FTS5 + vector dual-channel search, graph/chapter/deepsearch/libraries/explain routes and MCP surface with provenance (`packages/kms-search/`, `docs/architecture/knowledge-query.md`).
- PDF pipeline service: token-authenticated REST job lifecycle, bounded upload and multipart batch intake, durable job store, single-writer data-root lock, runner/publisher, event trail, webhook callbacks, retention, metrics and a zero-dependency agent client (`packages/kms-ingest/`, `docs/architecture/pdf-pipeline-service.md`).
- Evidence-gated wiki generation: deterministic scan/plan, locate-before-write drafts, cost caps, human review and sparse claim reconciliation, plus published-page canonical/MCP read surface (`tools/wiki-gen/`, `docs/design/wiki-generation-design.md`).
- Operator-facing hygiene and proof gates: `npm run check:docs`, `npm run check:proofs`, `node tools/plan-status.mjs`, `tools/check-doc-references.mjs`, `tools/check-doc-timeliness.mjs`, `tools/check-docs-garbled.mjs`.

## First Complete Loop

The first complete loop proves the formal end-to-end path:

- Ingest one PDF with `node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir>` through S0–S6 into an `analyzed/` workdir with `state.yaml`, `classify.yaml`, chapters and sidecars.
- Build the disposable retrieval index with `pnpm -C packages/kms-search run index` (or `node packages/kms-search/index.ts`), then serve `/v1/search`, `/v1/chapter` and `/v1/explain` with provenance.
- Optionally submit the same source through the PDF pipeline service (`packages/kms-ingest/server.mjs`) via the agent client and explicitly publish a succeeded workdir into `analyzed/`.

This first loop is not a disposable prototype. Unsupported capabilities remain product areas whose implementation order is tracked outside stable design docs.

## Manual Operations Allowed During Early Slices

- Operator provisions MinerU and OpenAI-compatible / StartLux model endpoints and tokens in package config and environment (see `docs/context/public-tool-locations.md`).
- Operator provisions the PDF pipeline auth token and, when enabling corpus publication, sets `PDF_PIPELINE_ANALYZED_ROOT` deliberately.
- Operator arbitrates exit-2 halts in `decisions/` + `workitems/` and registers document libraries with their storage provider and option profile.

## Development Or Local Integration Substitutes

- A local or simulated path for an external dependency may exist only as development/test support or as an explicitly documented non-production mode.
- Test suites inject fake providers, stub `fetch`, controlled clocks and temporary corpora; `tools/wiki-gen/lib/provider.mjs` offers an explicit deterministic offline narrative provider.

## Completion Criteria For The First Loop

- All must-have features implemented and testable
- Application builds and runs without errors
- Full verification commands in `docs/context/project-context.md` §Verification Commands pass on the live tree, with protected-area contracts intact

## Rule

This file owns the implementation-ready product baseline and first complete loop.

Do not duplicate long-term vision from `docs/architecture/project-vision.md` or stable app behavior from `docs/design/app-overview.md`. Put implementation sequencing into `docs/roadmaps/` or a roadmap, not into every design doc.
