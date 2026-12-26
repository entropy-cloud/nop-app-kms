# MVP Scope

## Purpose

Define the smallest credible product scope.

## Current MVP Boundary

- Must-have features: S0–S6 ingest into `analyzed/` workdirs with resumable `state.yaml`; dual-channel SQLite FTS5 + vector retrieval over `analyzed/` documents and `model-package-v1` packages; REST `/v1` + MCP + operator console with token auth, provenance and explanation traces; PDF pipeline REST job service (`upload`, `wait`, `download`, `publish`) with zero-dependency agent client; evidence-gated wiki generation and published-page read seam. Surfaces: `docs/design/app-overview.md`, `docs/design/feature-inventory.md`, `docs/architecture/pdf-pipeline-service.md`.
- Deferred features: Java server implementation, virtual filesystem storage backend, office/document authoring, and sibling ERP proof reconciliation (`npm run check:proofs:erp`). Long-term attractor: `docs/architecture/project-vision.md`.
- Manual operations allowed in MVP: operator provisions MinerU and OpenAI-compatible / StartLux model endpoints via config and env; operator registers libraries and arbitrates exit-2 halts in `decisions/` + `workitems/`; operator publishes a succeeded PDF pipeline workdir into `analyzed/` explicitly.
- Mocked or simulated integrations allowed in MVP: injectable provider/fetch/clock seams in tests and the deterministic offline narrative provider in `tools/wiki-gen/lib/provider.mjs`; no live endpoint call is required for the unit/test baseline.
- Exit criteria for MVP completion: all must-have features implemented and testable; full verification commands in `docs/context/project-context.md` §Verification Commands green; golden wire contract and `state.yaml` / `PIPELINE_ID` unchanged without deliberate regeneration; doc, timeliness, reference and plan-status gates green.

## Rule

This file owns the current MVP boundary only.

Do not duplicate long-term product vision from `docs/architecture/project-vision.md` or current app behavior from `docs/design/app-overview.md`.
