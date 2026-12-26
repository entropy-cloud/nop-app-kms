# App Overview

## Purpose

Describe the current supported app-level baseline and the owned direction for the knowledge-query platform.

## Main Surfaces

- **Ingest CLI** (`tools/ingest-pipeline/cli.mjs`): batch entry for knowledge production; operator-invoked
- **Batch runner** (`tools/ingest-pipeline/batch.mjs`): corpus sweeps with per-target overrides
- **Query service** (`packages/kms-search/server.ts`): REST `/v1` + MCP surface + operator console
- **Index CLI** (`packages/kms-search/index.ts`): full-corpus or per-library (re)index over `analyzed/` documents and `model-package-v1` packages
- **PDF pipeline service** (`packages/kms-ingest/server.mjs`) and agent client (`packages/kms-ingest/client.mjs`): REST job upload/wait/download/publish lifecycle, events, callbacks and queue management
- **Wiki generation CLI** (`tools/wiki-gen/cli.mjs`): evidence-gated scan/plan/generate/review/publish/reconcile with published-page read seam in `packages/kms-search/src/wiki.ts`
- **Model/ORM/config/assembly ingest family**: `tools/ingest-orm.mjs`, `tools/ingest-config.mjs`, `tools/ingest-assembly.mjs`, `tools/ingest-model.mjs`, `tools/ingest-annotations.mjs` and `tools/check-model-consistency.mjs`
- **AI-facing API**: `/v1/search`, `/v1/deepsearch`, `/v1/graph`, `/v1/chapter`, `/v1/libraries`, `/v1/explain`, `/v1/claims`, `/v1/lineage`
- **Human search console**: faceted search with library/profile pickers, document reader, citation navigation, and explanation trace

## Primary Navigation Model

CLI-first for ingest and index maintenance. The query console is read-only for index state but fully interactive for search, filtering, reading, and explanation. The AI agent flow is self-describing: `/api` lists endpoints, and each response carries a usage breadcrumb pointing at the next call.

## Main User Roles

- **Operator / maintainer**: runs ingestion, registers libraries, provisions model endpoints, arbitrates halts
- **AI agent clients**: consume via search/MCP with full provenance and per-query overrides
- **Human readers**: search, filter, read workdirs, follow citations, inspect why a hit was ranked

## Core Workflows

1. **Ingest**: PDF -> S0-S6 -> analyzed workdir (+ optional retrieval handoff)
2. **Arbitrate**: exit-2 halts park decisions in `decisions/` + `workitems/`; an agent or human resolves and resumes
3. **Register**: operator registers a document library with a storage provider, layout, and option profile
4. **Query**: choose library and profile -> search -> guidance/chapter/deepsearch -> cited answer
5. **Explain**: inspect channel contributions, rerank scores, and evidence trace for a result

## Key Domain Objects

Document target (`org/system[/sub]/doc`) · workdir `state.yaml` · chapter + sidecar · glossary term · concept-map node/edge (typed) · library · storage provider · option bundle · analysis profile · analysis job.

## Integration Points

OpenAI-compatible LLM endpoints (classifier / arbiter / vision / summarizer / namer / embedding / rerank) · StartLux decision endpoints · external decision-model endpoints (Jev-compatible) · MinerU CLI (S2) · SQLite (index) · MCP clients · sibling ERP model/ORM/config/assembly artifact plane (`analyzed/erp-*`) · virtual filesystem storage (planned). The console is a React 19 + Vite client aligned with the `~/app/nop-chaos-flux` engineering baseline; the first server version is TypeScript with pnpm, with a Java server planned for a later version.

## Rule

Keep this file current. If a feature changes the supported app baseline, update this file or a narrower owner doc in the same change.
