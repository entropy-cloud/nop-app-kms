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
- forbidden dependencies: `tools/knowledge-query` (the only legal contact is the `retrieval:` config hook invoking its CLI); any UI framework
- owner doc: `docs/architecture/ingest-pipeline.md`

### `tools/ingest-pipeline/lib` (vendored split core)

- responsibility: headingize structure recovery + chapter split + English naming — the single split implementation
- allowed dependencies: node builtins + js-yaml only
- forbidden dependencies: anything from `src/` (the dependency arrow points one way: src -> lib)
- owner doc: `docs/architecture/ingest-pipeline.md`

### `tools/knowledge-query` (consumption layer)

- responsibility: index + retrieve the analyzed layout (REST/MCP), query understanding, graph navigation
- allowed dependencies: node builtins, node:sqlite, OpenAI-compatible endpoints
- forbidden dependencies: `tools/ingest-pipeline` code (walks its output layout by contract, never by import); write access to corpus files
- owner doc: `docs/architecture/knowledge-query.md`

### `tools/` (AGE scaffold hygiene scripts)

- responsibility: doc hygiene/references/drift checks; shared governance tooling
- forbidden dependencies: both tool packages' internals

### Data layers

- `analyzed/` — machine workdirs; written only by the ingest pipeline
- `extracted/domain/` — seed domain artifacts; schema-driven; consumed by the query service read-only
- `index-data/` — disposable; never committed

## Rule

If a recurring design argument depends on module ownership, write the answer here instead of re-litigating it in chat.

## Rule

If a recurring design argument depends on module ownership, write the answer here instead of re-litigating it in chat.
