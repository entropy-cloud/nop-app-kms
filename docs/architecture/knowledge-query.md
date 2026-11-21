# Knowledge Query Service

Owner doc for `tools/knowledge-query/`: the AI-facing knowledge-base consumption layer. It turns registered document libraries into a provenance-preserving retrieval and analysis surface for AI agents and a search-engine-like console for human readers.

## Product Frame

The service is a knowledge base for two audiences:

- **AI agents** call versioned REST `/v1` or MCP tools to search, read chapters, navigate the concept graph, and run cited deep analysis.
- **Human readers** use the console to run faceted searches, filter by library and document class, open documents, follow citations, and inspect the explanation trace.

The source documents remain authoritative. The query index is a disposable projection rebuilt from registered storage providers.

## Architecture

```text
REST /v1 ──┐
MCP ───────┼→ Query Engine → Query Pipeline → SQLite index (disposable)
Console ───┘        │
                    ├→ Query Understanding (glossary / bilingual / graph)
                    ├→ Recall channels (FTS / vector / graph / decision model)
                    ├→ Fusion + Rerank + Diversify
                    └→ Provenance + Citations

AI Analysis ────────→ Analysis Providers (deterministic / langgraph / sequential / decision model)
                          │
Library Registry ────────→ Storage Providers (filesystem / virtual FS / object store)
                          └→ Corpus Layouts (analyzed-pipeline-v1 / future)
```

- Runtime: Node.js ESM TypeScript, installed and orchestrated with pnpm; no server framework; the service embeds its HTTP listener.
- Frontend: React 19 + Vite + TypeScript console, aligned with the `nop-chaos-flux` baseline (`~/app/nop-chaos-flux`): pnpm workspace, React 19 as the only supported React version, and framework-independent query logic with React as the rendering host. The alignment contract is recorded in `docs/references/chaos-flux-alignment.md`.
- Index: SQLite (`index-data/kb.sqlite`) with FTS5, vector mapping tables, and index metadata; disposable and rebuildable.
- State authority: the registered storage provider (today the `analyzed/` workdir layout).
- Deterministic judgment stays in the retrieval service; LLM and decision-model calls are explicit, budgeted, and degradable.
- Versioning: the first server version is TypeScript; a later version uses Java. REST/MCP wire contracts, configuration schemas, and provider seams are language-neutral so the server can be replaced without changing clients.

## Library Registry

A **library** is a named, registered document collection. Each library record carries:

| Field | Meaning |
| --- | --- |
| `id` | stable machine identifier |
| `name` | human label |
| `storage` | provider id plus provider-specific location |
| `layout` | corpus layout plugin id |
| `profile` | default query/analysis option profile |
| `access` | reader scopes and library-visibility policy |
| `index` | index state, last build, failures |

The registry is the routing authority for queries: a request names a library (or a set of libraries) and can never widen into another library's scope. Registry definitions start as versioned YAML; the database-backed registry is the migration target.

## Storage Abstraction

`StorageProvider` is the seam between the query service and the document source:

```ts
interface StorageProvider {
  readonly id: string;
  resolve(path: string): Promise<StoredPath>;
  stat(path: string): Promise<StorageStat>;
  read(path: string): Promise<Buffer>;
  readText(path: string): Promise<string>;
  list(dir: string): Promise<StorageEntry[]>;
  watch?(path: string, onEvent: (event: StorageEvent) => void): WatchHandle;
  identity(path: string): Promise<string>; // content hash or etag
}
```

Providers:

- `FileSystemProvider` — the current `analyzed/` tree and arbitrary local directories.
- `VirtualFsProvider` — a database-backed virtual filesystem; the target for storing uploaded or generated documents without a physical tree.
- Future: object-storage and read-only snapshot providers.

`CorpusLayout` turns a provider into documents and parts. The current `analyzed-pipeline-v1` layout knows `state.yaml`, `split/chapters/*.yaml` sidecars, chapter Markdown, image references, data tables, and structure artifacts. A layout plugin exposes:

```ts
interface CorpusLayout {
  readonly id: string;
  listDocuments(provider: StorageProvider, root: string): AsyncGenerator<LayoutDocument>;
  readDocumentParts(provider: StorageProvider, doc: LayoutDocument): Promise<DocumentParts>;
  isComplete(doc: LayoutDocument): boolean;
}
```

The query service never assumes a physical path layout. It reads through the provider and enumerates through the layout.

## Index Projection

The SQLite index is a projection of one or more libraries. Core tables:

| Table | Role |
| --- | --- |
| `libraries` | library id, name, provider, layout, profile, access, index state |
| `documents` | library + document id, target path, class, source identity, content version, index time |
| `chunks` | library + document + chapter + kind + ord, title, summary, keywords, pages, breadcrumb, text, text hash |
| `chunks_fts` | FTS5 external-content table over chunks |
| `vectors` | chunk id → text hash/dimension mapping; vector payload cached by hash |
| `embed_cache` | content-hash embedding cache |
| `index_meta` | tokenizer, chunker identity, embedding model/dimension, schema version, build state |

Indexing walks each library through its provider and layout, applies the library's indexing options, and writes chunks in transactions. Incremental semantics stay hash-based: unchanged chunks cost zero; changed chunks are rewritten with embedding pending; vanished chunks are deleted. Full rebuilds build a temporary database and rename it into place.

The schema gains a `library_id` discriminator and a `source_uri` on documents and chunks. A single-library deployment behaves exactly like today's service.

## Query Pipeline

A query is executed as an ordered pipeline of replaceable stages:

1. **Understand** — glossary canonicalization, bilingual expansion, concept-map neighbours, intent/aspect extraction.
2. **Recall** — one or more channel adapters return ranked candidates.
3. **Fuse** — combine channel rankings.
4. **Rerank** — cross-encoder, LLM listwise, decision-model evidence scoring, or deterministic composite.
5. **Diversify** — MMR or DPP de-redundancy.
6. **Provenance** — hydrate source positions, page numbers, hashes, and citation labels.

Channel adapters:

| Channel | What it returns |
| --- | --- |
| `fts` | BM25/FTS5 lexical hits |
| `vector` | cosine hits from the stored embedding index |
| `graph` | typed concept-map neighbours |
| `decision` | decision-model evidence judgments (for example Jev `/systemone` or `/decisions`) |
| `llm-context` | LLM-assisted passage scoring where the provider supports it |

Fusion strategies are pluggable; the default is weighted RRF normalized to `[0,1]`. Rerankers are pluggable; the default is the deterministic composite score, with cross-encoder, LLM listwise, and decision-model evidence scoring as opt-in adapters.

Deterministic deep search remains the default deep path: seed pass, pseudo-relevant seed set, term expansion, follow-up passes, weighted RRF fusion, and neighbour repair. It never calls a model.

## Query Options and Profiles

Configuration resolves in this order, later winning:

```text
request override  >  library profile  >  named option bundle  >  global default
```

Per-request options include: library selection, channel enablement, channel weights, candidate factor, limit, filters, chunk kinds, rerank mode, MMR lambda, deterministic deep settings, AI deep preset and budget, citation policy, explanation/debug depth, language, and timeout.

Per-library options include: default option bundle, allowed channels and rerankers, default filters and kinds, indexing options (chunk size, overlap, tokenizer, embedding model), domain artifact paths, and access scope.

Named option bundles are versioned presets such as `fast`, `precise`, `deep`, and `citation-strict`. They are plain configuration fragments, not code.

Every option is whitelisted and validated. Unknown keys fail at startup or request validation; a switch that validates but does nothing is forbidden.

## AI Analysis Layer

`AnalysisProvider` is the seam for query-time intelligence:

```ts
interface AnalysisProvider {
  readonly id: string;
  analyze(request: AnalysisRequest, context: AnalysisContext): Promise<AnalysisResult>;
}
```

Provider kinds:

- **deterministic** — the existing pseudo-relevance-feedback deep search; no model.
- **langgraph** — the existing multi-round planning/retrieval/synthesis graph.
- **sequential** — the dependency-free fallback engine.
- **decision-model** — a typed-decision service used as an evidence judge or multi-hop ranker (Jev-compatible `/systemone` or `/decisions`).
- **external** — a remote agent or hosted analysis service behind an adapter.

An `AnalysisProfile` is attached to a library: enabled providers, model endpoints, prompt set, budget, concurrency, citation and verification policy, output schema, and coverage-ledger policy. A request may select a provider and override individual budget fields; it cannot exceed the library's access policy.

Analysis jobs use a separate job database, journaling, replay safety, streaming, cancellation, and explicit coverage gaps. LLM and decision-model failures degrade to the deterministic provider for the request; the response names the provider that actually ran.

## Surfaces

- **REST `/v1`**: search, deep search, graph, chapter, document map, libraries, option bundles, explanation, and citation resolution. Old unversioned routes stay frozen byte-compatible; new fields live only under `/v1`.
- **MCP**: `search`, `deepsearch`, `domain`, `chapter`, `stats`, plus library and explanation tools.
- **Console**: faceted search, library and profile pickers, document reader, citation navigation, and explanation trace. Index mutation stays a CLI/admin concern.

The golden wire contract is pinned by `tools/knowledge-query/tests/golden.test.ts` and `tools/knowledge-query/tests/fixtures/golden-legacy.json`; regenerate only deliberately with `KQS_GOLDEN_UPDATE=1`.

## Configuration

`config.default.yaml` remains the global default and deep-merges with a user config. Library definitions, option bundles, and analysis profiles are versioned configuration fragments with `${ENV}` interpolation. Changing chunker identity, tokenizer, embedding model, or dimension invalidates the affected index projection rather than silently reusing incompatible data.

## Degradation and Failure Semantics

- Vector channel unavailable → FTS5-only; the response reports `degraded.vector`.
- Text channel unusable → vector-only; the response reports `degraded.text`.
- Decision model unavailable → deterministic rerank; the response reports the fallback.
- LLM provider unavailable → deterministic deep search; the response reports the engine that ran.
- Storage provider unavailable → the library reports `storage-unavailable`; other libraries remain searchable.
- Index missing or stale → `503 index-not-ready`; the service never answers from an unindexed library as if current.
- Silent algorithm switching and silent truncation are forbidden; every degradation is explicit.

## Baseline Suite and Quality Gates

`tools/knowledge-query/tests/baseline.test.ts` pins search quality against the real corpus. `node --test`, `pnpm run typecheck`, `pnpm run lint`, and `pnpm run check` are the quality gates. Scoped passes are labeled scoped; placeholders are not reported green.

## Migration Path

1. **Interfaces first** — introduce `StorageProvider`, `CorpusLayout`, query stage, and `AnalysisProvider` seams with the current implementations as defaults; no behavior change.
2. **Library registry** — add the registry and per-library options; keep the single `analyzed/` library as the default.
3. **Virtual filesystem** — add the DB-backed provider and blob store for registered directories and uploaded documents.
4. **Pluggable channels and analysis** — expose decision-model, graph, and additional rerank/analysis adapters behind option bundles.
5. **Console evolution** — library/profile selection, faceted filters, citation navigation, and explanation trace.

Every phase keeps the golden contract and baseline suite green and preserves the `analyzed/` source-of-truth rule.

## References

Deep research on reference knowledge-base projects and their mapping to this design lives in `docs/references/README.md`.
