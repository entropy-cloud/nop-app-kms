# Requirement: Knowledge Query Platform

## Goal

Evolve `tools/knowledge-query` from a single-corpus retrieval service into an AI-facing knowledge-base platform: a registered set of document libraries, a pluggable storage layer, a pluggable query pipeline, a pluggable AI analysis layer, and rich per-library and per-query customization. The service exposes a provenance-preserving API for AI agents and a search-engine-like console for human readers.

## In Scope

- **Library registry**: named document libraries registered in the system, each with its own storage provider, layout, options profile, and access policy.
- **Storage abstraction**: a provider interface over the document source. The current `analyzed/` filesystem layout is the first provider; a virtual filesystem / database-backed provider is the migration target.
- **Query pipeline abstraction**: recall channels, query understanding, fusion, reranking, diversification, and provenance as separately replaceable stages.
- **AI analysis abstraction**: deterministic deep search, LLM deep search, and decision-model evidence scoring as pluggable providers with per-library profiles and per-query overrides.
- **Configuration model**: global defaults, library overrides, and request overrides, with explicit option bundles and fail-fast validation.
- **Surfaces**: canonical `/r/{BizObj}__{method}` RPC with `ApiResponse` and `@selection`, versioned REST `/v1`, MCP tools, and a human search console with faceted filtering, document reading, citations, and explanation traces. `KnowledgeQueryApi__synthesize` provides opt-in answer synthesis (`compact`/`refine`/`tree`) with citation validation over retrieved evidence.
- **Analysis-grade payload**: a search hit can return, on request and via `@selection`, the full matched text, the full chapter Markdown, AI-enriched metadata, neighbour chunks, image refs, typed graph, and evidence ledger — not only a snippet. A snippet-only client remains byte-compatible.
- **Migration and compatibility**: the golden wire contract, the disposable index contract, and the `analyzed/` source-of-truth contract remain intact. The Java implementation consumes the same operation names, DTO fields, error codes, and index/workdir formats.

## Out Of Scope

- Replacing or re-implementing the ingest pipeline (`tools/ingest-pipeline`).
- Authoring or editing the source documents themselves.
- General document management, office, or collaboration features beyond the query surface.
- Vendor lock-in to one model provider; providers remain endpoint-configurable.
- Storing bulk corpus bytes in git.
- The Java server implementation belongs to a later version; it is not part of this version's delivery.

## Technical Direction

- The first server version is TypeScript on Node.js, installed and orchestrated with pnpm. The console is React 19 + Vite + TypeScript, with the engineering baseline aligned to the sibling project `~/app/nop-chaos-flux` (pnpm workspace, React 19 only, framework-independent core, explicit module boundaries).
- A later version will implement the server in Java. REST/MCP wire contracts, configuration schemas, library/profile definitions, and provider seams must stay language-neutral so that migration does not change clients.
- The alignment contract is recorded in `docs/references/chaos-flux-alignment.md`; technical ownership stays in `docs/architecture/system-baseline.md` and `docs/architecture/knowledge-query.md`.

## Main User Flows

1. **AI agent point lookup**: call `/v1/search` or the MCP `search` tool; receive ranked hits with provenance and deterministic guidance.
2. **AI agent deep mining**: call `/v1/deepsearch` or the MCP `deepsearch` tool; receive a cited answer, evidence, unsupported claims, and an analysis trace.
3. **Human search**: open the console, choose a library and query profile, run a faceted search, open a document, follow citations, and inspect the explanation trace.
4. **Operator registration**: register a document library with a storage provider and layout, attach an options profile, and trigger indexing.
5. **Per-query tuning**: an agent or human overrides channel weights, rerank mode, filters, deep-search budget, and citation policy for one request without changing library defaults.

## Business Rules

- Every hit carries library, document, chapter, pages, text hash, and score; citations must resolve to stored source positions.
- Unknown configuration keys fail at startup or request validation; there is no silent no-op config.
- Missing or degraded channels degrade explicitly and report which channel contributed; a deterministic path always remains available.
- The query index is disposable and rebuildable from the registered storage providers; the source documents remain the authority.
- Per-library options are isolated: a query in one library can never widen into another library's scope.
- Per-query overrides are request-scoped clones; they never mutate library or global defaults.
- New fields under `/v1` are additive; the frozen legacy wire contract stays byte-compatible.

## Roles / Permissions

- **AI agent clients**: read search, deep search, graph, chapter text, and explanation data through API/MCP, scoped by library access.
- **Human readers**: use the console to search, filter, read documents, and inspect citations; no index mutation.
- **Operators / maintainers**: register libraries, configure providers and profiles, trigger indexing, and arbitrate source ingestion halts.

## Edge Cases

- A library is registered but its storage provider is unavailable: the library reports `unavailable`; other libraries remain searchable.
- A virtual-filesystem provider cannot serve a requested path: the query returns an explicit `storage-unavailable` state, not a partial result.
- A query names an unknown library, profile, or option: explicit validation error, no fallback to a different library.
- An index is stale or missing: `503 index-not-ready`; the service never answers from an unindexed library as if it were current.
- A per-query override conflicts with a library policy: the library policy wins for access and provenance, and the conflict is reported.
- Mixed storage providers and layouts coexist: each library indexes through its own provider and layout plugin; the query index stores a library discriminator.

## Open Questions

- What is the database schema for the virtual filesystem and library registry, and how are large blobs stored?
- Should library and profile definitions live in YAML, in the database, or in a hybrid registry?
- How are per-library access policies represented and enforced across API, MCP, and console?
- Which decision-model provider protocol should be supported first (Jev `/systemone` / `/decisions`, or an internal scorer)?
- How are option bundles versioned and migrated when a provider gains or loses a switch?

## Acceptance Criteria

- `docs/architecture/knowledge-query.md` specifies the storage, query, and AI analysis abstractions, the configuration precedence model, and the migration path.
- `docs/references/` contains deep research reports for the reference knowledge-base projects, each with an explicit mapping to this platform.
- The roadmap owns the platform work items and dependencies.
- The existing golden wire contract and baseline suite remain green after the design lands.
- A cold session can read the requirement, architecture, and reference reports and implement the first storage-provider slice without chat context.
