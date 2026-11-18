# App Overview

## Purpose

Describe the current supported app-level baseline.

## Main Surfaces

- **Ingest CLI** (`tools/ingest-pipeline/cli.mjs`): batch entry for knowledge production; operator-invoked
- **Batch runner** (`tools/ingest-pipeline/batch.mjs`): corpus sweeps with per-target overrides
- **Query service** (`tools/knowledge-query/server.ts`): REST `/v1` + MCP surface + minimal operator console (`web/`)
- **Index CLI** (`tools/knowledge-query/index.ts`): full-corpus or per-target (re)index

## Primary Navigation Model

CLI-first. The query console is read-only observability (index state, config summary). No interactive app UI yet — the wiki collaboration surface is planned (see `docs/roadmaps/onboarding-roadmap.md`).

## Main User Roles

- **Operator / maintainer**: runs ingestion, provisions MinerU + model endpoints, arbitrates halts
- **AI agent clients**: consume via search/MCP with full provenance
- **Human readers**: read workdirs directly (dual-audience layout: machine sidecars + human-readable `summary.md`)

## Core Workflows

1. **Ingest**: PDF -> S0-S6 -> analyzed workdir (+ optional retrieval handoff)
2. **Arbitrate**: exit-2 halts park decisions in `decisions/` + `workitems/`; an agent or human resolves and resumes
3. **Query**: index -> search/guidance/chapter/deepsearch

## Key Domain Objects

Document target (`org/system[/sub]/doc`) · workdir `state.yaml` · chapter + sidecar · glossary term · concept-map node/edge (typed).

## Integration Points

OpenAI-compatible LLM endpoints · MinerU CLI (S2) · SQLite (index) · MCP clients.

## Rule

Keep this file current. If a feature changes the supported app baseline, update this file or a narrower owner doc in the same change.
