# Project Vision

## Purpose

Describe the long-term product and engineering attractor for `nop-app-kms`.

## Fill In

- Product goal: a general-purpose knowledge organization service — ingest documents into structured, resumable knowledge workdirs and serve them to AI agents and humans through one retrieval surface
- Primary users: AI agent clients (machine reading with provenance), operators/maintainers (ingestion, arbitration, curation)
- Constraints that must stay true: the analyzed workdir is the single source of truth; retrieval indexes are disposable; AI arbitration halts are designed stops; human-authored content is always a delta over machine artifacts, never an in-place edit of generated files
- Explicit non-goals: no general document-management/office features; no authoring of the source documents themselves; no vendor lock-in to one LLM provider (roles are endpoint-configurable)
- Success criteria for the first production milestone (M2): a real corpus ingested end-to-end (S0-S6), searchable through the query service, with the Appendix A baseline suite un-skipped and green
- Required human decision points: MinerU/LLM endpoint provisioning, corpus ingestion scope, and any acceptance-gate policy change

## Notes

- Keep this document stable and high level.
- Do not turn it into a backlog.
- Do not duplicate current milestone scope from `docs/requirements/product-scope.md`.
- Do not duplicate current app surfaces from `docs/design/app-overview.md`.
- Move implementation sequencing into `docs/plans/` or `docs/requirements/`.
