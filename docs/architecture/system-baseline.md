# System Baseline

## Purpose

Record the current supported implementation baseline for `nop-app-kms`.

## Current Baseline

- Runtime shape: Node.js ESM packages and zero-dependency tools under `tools/`, installed and orchestrated with pnpm; no server framework; the query service and PDF pipeline service embed their own HTTP listeners. Package/module inventory: `tools/ingest-pipeline` (ingest CLI), `packages/kms-search` (REST/MCP + React console), `packages/kms-ingest` (REST job service + agent client), `tools/wiki-gen` (evidence-gated wiki generator), `tools/fsm-lib` (FSM invariants), and root-level evidence/proof/ingest helpers (`tools/evidence-count.mjs`, `tools/knowledge-report.mjs`, `tools/full-chain-drill.mjs`, `tools/ingest-orm.mjs`, `tools/ingest-config.mjs`, `tools/ingest-assembly.mjs`, `tools/fsm-check.mjs`, `tools/customization-qa.mjs`).
- Backend stack: first version is TypeScript on Node.js >= 25; ingest pipeline orchestrates stages via LangGraph (with a dependency-free sequential fallback); query service is TypeScript run natively (type stripping). A later version will move the server to Java; REST/MCP wire contracts and provider seams must remain language-neutral.
- Frontend stack: React 19 + Vite + TypeScript console under `packages/kms-search/web/`, aligned with the `nop-chaos-flux` baseline (`~/app/nop-chaos-flux`): pnpm workspace, React 19 as the only supported React version, and clear separation between framework-independent query logic and the React rendering host.
- State management approach: file-first — each document's `analyzed/<target>/state.yaml` is the sole state authority; stages are resumable from it. No central database
- Data access approach: local filesystem + SQLite (FTS5 + vector tables) inside the query service's disposable `index-data/`; PDF pipeline job records live in `packages/kms-ingest/pipeline-data/`
- Testing stack: `node --test` across `tools/ingest-pipeline/tests/`, `packages/kms-search/tests/`, `packages/kms-ingest/tests/`, `tools/wiki-gen/tests/` and `tools/tests/`; fixtures generated programmatically (no binary fixtures)
- Build and package tools: pnpm per package; both run from source (no build step)
- External platforms: OpenAI-compatible LLM endpoints (classifier / arbiter / vision / summarizer / namer / embedding / rerank roles), StartLux decision endpoints, MinerU CLI (Python venv, provisioned per machine) for PDF conversion

## The Five Layers

The product design targets five layers. L1, L2, L3 (generation and published-page read seam), L4 and L5 (query service) are implemented; deeper human authoring and Java migration remain separate roadmap work.

| Layer | Name | Status | Owner doc |
|---|---|---|---|
| L1 | Production (ingest engine) | implemented | `docs/architecture/ingest-pipeline.md` |
| L2 | Knowledge store (analyzed/ + extracted/ layout contracts) | implemented (layout) | `docs/architecture/ingest-pipeline.md` |
| L3 | Wiki collaboration (human entry + machine generation) | implemented (generation, review, publish + published-page read seam) | `docs/design/wiki-generation-design.md`, `docs/architecture/pdf-pipeline-service.md` |
| L4 | Knowledge graph (typed concept edges) | implemented (query-side graph navigation and publication) | `docs/architecture/knowledge-query.md` |
| L5 | Consumption (query service / RAG / MCP) | implemented (query service, PDF pipeline service) | `docs/architecture/knowledge-query.md`, `docs/architecture/pdf-pipeline-service.md` |

## Stable Rules

- The analyzed workdir is the single source of truth; index-data is disposable and must stay rebuildable from it
- The split code path (`tools/ingest-pipeline/lib/split-chapters.mjs`) is single: S3 calls it as a subprocess; no second implementation may appear
- `PIPELINE_ID` in `state.yaml` is a wire contract (retrieval walk gate + tooling); change only with a migration plan
- The retrieval service gates on S5 completion of a workdir; it never mutates corpus files
- Human-authored layers (planned wiki entries) must be deltas over machine artifacts, never in-place edits of generated files
- Generated wiki pages are disposable projections with one state home (`wiki-state.yaml`); trust stamps and indexes are written by deterministic tools, never by the model that wrote the narrative
- Every stage must be resumable: a crashed run continues from `state.yaml`, never restarts the document
- The consumption layer's owned design is `docs/architecture/knowledge-query.md`; the current single-corpus service is its first provider implementation, and introducing seams must not change the golden wire contract

## Forbidden Shortcuts

- No hand-editing of generated artifacts (chapters, sidecars, indexes) — regenerate or use the dedicated tools
- No skipping the acceptance gate (S6) when extracting structured knowledge downstream
- No vector artifacts inside `analyzed/` — embeddings live only in the query service's index

## Update Rule

When the supported baseline changes, update this file in the same change.
