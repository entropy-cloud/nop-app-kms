# Feature Inventory

## Purpose

Track the stable feature map for the application. Work-item status lives only in the roadmap checkboxes.

## Features

| Feature | Owner doc | Notes |
|---|---|---|
| Ingest stages S0-S6 | `docs/architecture/ingest-pipeline.md` | outline -> classify -> convert -> split -> images -> summaries -> acceptance |
| Chapter English naming | `docs/architecture/ingest-pipeline.md` | doc-level adjudication inside S3; ASCII slugs guaranteed |
| Image handling (classify + textify) | `docs/architecture/ingest-pipeline.md` | vision S4; tables/forms/flows -> HTML/mermaid |
| Acceptance gate + halts | `docs/architecture/ingest-pipeline.md` | exit 2 parks decisions; resumable |
| Hybrid retrieval (FTS5 + vector, RRF) | `docs/architecture/knowledge-query.md` | provenance contract on every hit |
| Query understanding (glossary expansion) | `docs/architecture/knowledge-query.md` | hit-only expansion; degrades to no-op |
| Graph navigation and publication | `docs/architecture/knowledge-query.md` | typed concept-map edges and published graph proposals |
| Deepsearch async jobs | `docs/architecture/knowledge-query.md` | journaling + replay safety |
| Golden wire contract | `docs/architecture/knowledge-query.md` | `KQS_GOLDEN_UPDATE=1` to regenerate deliberately |
| Library registry + per-library options | `docs/architecture/knowledge-query.md` | named libraries with storage provider, layout, profile, access |
| StorageProvider + CorpusLayout seams | `docs/architecture/knowledge-query.md` | filesystem first, virtual FS/DB later |
| Pluggable query stages and channels | `docs/architecture/knowledge-query.md` | FTS, vector, graph, decision-model channels; pluggable fusion/rerank |
| Pluggable AI analysis providers | `docs/architecture/knowledge-query.md` | deterministic, langgraph, sequential, decision-model, external |
| Per-library / per-query option bundles | `docs/architecture/knowledge-query.md` | request > library > bundle > global precedence |
| Explanation trace and provenance viewer | `docs/architecture/knowledge-query.md` | channel contributions, evidence trace, citations |
| `__claims` and `__lineage` canonical operations | `docs/architecture/api-response-conventions.md`, `docs/architecture/knowledge-query.md` | claim chunk kind, answer -> claim -> span resolution |
| Wiki collaboration layer (generation, review, publish, read seam) | `docs/design/wiki-generation-design.md`, `docs/architecture/knowledge-query.md` | evidence-gated drafts, human deltas, published-page read surface |
| PDF pipeline REST service and agent client | `docs/architecture/pdf-pipeline-service.md` | durable job queue, upload/wait/download/publish, events, callbacks, metrics |
| Model/ORM/config/assembly knowledge ingest | `docs/architecture/knowledge-query.md`, `docs/context/codebase-map.md` | `model-package-v1` packages consumed by the dual-walker index |

## Rule

This file is not a backlog dump. Keep it to supported or actively owned features; status lives only in roadmap checkboxes.
