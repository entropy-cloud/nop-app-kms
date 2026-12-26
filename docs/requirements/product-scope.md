# Product Scope

## Current Scope

- Product summary: a file-first knowledge organization service that turns source documents and sibling-model artifacts into structured, resumable `analyzed/` workdirs and serves them to AI agents and human maintainers through one retrieval surface. Current supported behavior lives in `docs/design/app-overview.md`; technical structure in `docs/architecture/system-baseline.md`.
- Users: AI agent clients (machine reading with provenance and `/v1` + MCP APIs), human maintainers (ingestion, arbitration, curation, library registration), and human readers (search console).
- MVP scope: the delivered end-to-end loop — S0–S6 ingest CLI (`tools/ingest-pipeline/cli.mjs`), file-first `analyzed/` workdir authority (`state.yaml`), retrieval index build/serve (`packages/kms-search/index.ts`, `server.ts`), PDF pipeline REST service with agent client (`packages/kms-ingest/server.mjs`, `client.mjs`), and wiki evidence-gated generation (`tools/wiki-gen/cli.mjs`). Detail in `docs/requirements/mvp.md` and `docs/requirements/product-baseline.md`.
- Deferred scope: Java server implementation, virtual filesystem storage backend, general document-management/office authoring, and vendor-locked LLM providers (see `docs/architecture/project-vision.md`).
- Success metrics: green full verification baseline (`docs/context/project-context.md` §Verification Commands), deterministic protected-area contracts (`state.yaml` / `PIPELINE_ID`, `packages/kms-search/tests/fixtures/conformance-cases.yaml` + `canonical-parity.json` — the golden-legacy wire fixture was removed by the M2-WI2 zero-compat ruling, `analyzed/`), and mechanical doc/plan gates passing on the live tree.
- Constraints: `analyzed/` workdirs are the sole state authority and are `research-only`; retrieval indexes are disposable and rebuildable; AI arbitration halts are designed stops; human-authored content is a delta over machine artifacts; MinerU/LLM endpoint provisioning is operator-owned (`ask first`).

## Rule

This file owns current milestone scope.

Do not duplicate stable app surfaces and workflows here. Put current supported behavior in `docs/design/app-overview.md`.

Put implementation sequencing into plans, not here.
