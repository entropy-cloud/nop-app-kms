# Feature Inventory

## Purpose

Track the stable feature map for the application.

## Features

| Feature | Status | Owner doc | Notes |
|---|---|---|---|
| Ingest stages S0-S6 | supported | `docs/architecture/ingest-pipeline.md` | outline -> classify -> convert -> split -> images -> summaries -> acceptance |
| Chapter English naming | supported | `docs/architecture/ingest-pipeline.md` | doc-level adjudication inside S3; ASCII slugs guaranteed |
| Image handling (classify + textify) | supported | `docs/architecture/ingest-pipeline.md` | vision S4; tables/forms/flows -> HTML/mermaid |
| Acceptance gate + halts | supported | `docs/architecture/ingest-pipeline.md` | exit 2 parks decisions; resumable |
| Hybrid retrieval (FTS5 + vector, RRF) | supported | `docs/architecture/knowledge-query.md` | provenance contract on every hit |
| Query understanding (glossary expansion) | supported | `docs/architecture/knowledge-query.md` | hit-only expansion; degrades to no-op |
| Graph navigation (/v1/graph) | supported | `docs/architecture/knowledge-query.md` | typed concept-map edges |
| Deepsearch async jobs | supported | `docs/architecture/knowledge-query.md` | journaling + replay safety |
| Golden wire contract | supported | `docs/architecture/knowledge-query.md` | `KQS_GOLDEN_UPDATE=1` to regenerate deliberately |
| Wiki collaboration layer (entries, review flow, versioning) | planned | roadmap M3 | human-authored deltas over machine artifacts |
| Knowledge graph authoring (machine proposal -> human review) | planned | roadmap M4 | extends query-side graph |
| RAG endpoint + MCP tool hardening | planned | roadmap M5 | |
| Library registry + per-library options | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | named libraries with storage provider, layout, profile, access |
| StorageProvider + CorpusLayout seams | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | filesystem first, virtual FS/DB later |
| Pluggable query stages and channels | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | FTS, vector, graph, decision-model channels; pluggable fusion/rerank |
| Pluggable AI analysis providers | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | deterministic, langgraph, sequential, decision-model, external |
| Per-library / per-query option bundles | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | request > library > bundle > global precedence |
| Explanation trace and provenance viewer | owned | `docs/architecture/knowledge-query.md`, roadmap M6 | channel contributions, evidence trace, citations |

## Rule

This file is not a backlog dump. Keep it to supported or actively owned features.
