# Module Boundaries

## Purpose

Define the main code ownership boundaries for `nop-app-kms`.

## Recommended Sections

- Application shells
- Domain modules
- Shared UI/components
- Data/service layer
- State layer
- Test ownership

## Module Families

### `tools/ingest-pipeline` (production layer)

- responsibility: PDF -> analyzed workdir (S0-S6), resumable, AI-arbitrated
- allowed dependencies: `lib/` (vendored split core), npm: langgraph/js-yaml/pdfjs-dist, MinerU CLI, OpenAI-compatible endpoints
- forbidden dependencies: `packages/kms-search` (the only legal contact is the `retrieval:` config hook invoking its CLI); any UI framework
- owner doc: `docs/architecture/ingest-pipeline.md`

### `tools/ingest-pipeline/lib` (vendored split core)

- responsibility: headingize structure recovery + chapter split + English naming — the single split implementation
- allowed dependencies: node builtins + js-yaml only
- forbidden dependencies: anything from `src/` (the dependency arrow points one way: src -> lib)
- owner doc: `docs/architecture/ingest-pipeline.md`

### `packages/kms-search` (consumption layer)

- responsibility: index + retrieve the analyzed layout (REST/MCP), query understanding, graph navigation
- allowed dependencies: node builtins, node:sqlite, OpenAI-compatible endpoints
- forbidden dependencies: `tools/ingest-pipeline` code (walks its output layout by contract, never by import); write access to corpus files
- owner doc: `docs/architecture/knowledge-query.md`

### `packages/kms-ingest` (REST job service layer)

- responsibility: zero-dependency Node REST job queue over the ingest CLI, durable job store, data-root lock, multipart/events/callbacks, optional publication into `analyzed/`, and the agent client `client.mjs`
- allowed dependencies: node builtins only; spawns `tools/ingest-pipeline/cli.mjs` as a subprocess; reads/writes its own `pipeline-data/` and optionally copies into `analyzed/` under an explicit publish route
- forbidden dependencies: source imports from `tools/ingest-pipeline/src/**` or `packages/kms-search/src/**`; direct writes to `analyzed/` outside `packages/kms-ingest/src/publish.mjs`
- owner doc: `docs/architecture/pdf-pipeline-service.md`

### `tools/wiki-gen` (evidence-gated generation layer)

- responsibility: deterministic corpus/repo scan, PLAN/state contracts, locate-before-write draft generation, gate/finish/review/publish, telemetry and cost dedupe
- allowed dependencies: node builtins only; reads `analyzed://` and confined `repo://` evidence by byte contract
- forbidden dependencies: cross-package source imports; network calls outside the opt-in LLM provider
- owner doc: `docs/design/wiki-generation-design.md`

### `tools/fsm-lib` (proof model library)

- responsibility: FSM invariant model and semantics shared by proof checkers
- allowed dependencies: node builtins only
- forbidden dependencies: source imports from tool packages
- owner doc: `docs/design/fsm-proof-toolchain.md`

### `tools/` (root-level hygiene, proof and ingest helpers)

- responsibility: doc hygiene/references/timeliness checks, plan-status receipts, proof checkers, evidence counting and reporting, sibling-model ingest helpers (`tools/ingest-orm.mjs`, `tools/ingest-config.mjs`, `tools/ingest-assembly.mjs`, `tools/fsm-check.mjs`, `tools/customization-qa.mjs`)
- allowed dependencies: node builtins plus declared dependencies in the repo root package; file/contract seams into `analyzed/` packages
- forbidden dependencies: source imports from `tools/ingest-pipeline/src/**`, `packages/kms-search/src/**`, `packages/kms-ingest/src/**` or `tools/wiki-gen/lib/**`

### Data layers

- `analyzed/` — machine workdirs; written only by the ingest pipeline and the explicit PDF pipeline publish route
- `extracted/domain/` — seed domain artifacts; schema-driven; consumed by the query service read-only
- `index-data/` — disposable; never committed
- `packages/kms-ingest/pipeline-data/` — durable job records and workdirs for the PDF pipeline service

## Rule

If a recurring design argument depends on module ownership, write the answer here instead of re-litigating it in chat.
