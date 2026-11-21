# sage-wiki

Project: [xoai/sage-wiki](https://github.com/xoai/sage-wiki). Studied from the cloned source in `~/ai/sage-wiki`.

## What It Is

A single Go binary that is both a graph-memory knowledge base and an LLM compiler. Documents are dropped into a source folder; a tiered compiler summarizes them, extracts concepts, and writes an interlinked Markdown wiki with a typed knowledge graph. Humans browse the wiki in Obsidian; agents query it through 19 MCP tools.

## Implementation Highlights

- **Storage**: SQLite with FTS5, vectors, ontology, a compile queue, and a manifest mapping sources to articles in one file. PostgreSQL/pgvector is the server backend. Workspaces are directory-scoped; a multi-workspace server can open many lazily with an LRU bound.
- **Compiler tiers**: Tier 0 indexes only, Tier 1 adds embeddings, Tier 2 uses deterministic code parsers, Tier 3 runs the full LLM compile. This lets a 100K-document vault be indexed cheaply and compiled on demand.
- **Evidenced graph**: relations can carry an evidence span, a confidence in `[0,1]`, and a source document. Edges are bi-temporal: contradicting a fact invalidates the old edge instead of colliding with it. `as_of` queries answer what was believed at a prior time.
- **Search**: lexical (BM25), vector, and graph proximity are fused with weighted RRF. Graph traversal uses typed edges; community detection is opt-in for corpus-wide questions.
- **Trust**: query outputs are quarantined until grounded, confirmed by consensus, or manually promoted. Provenance commands map a concept back to its source documents.
- **Agent surface**: 19 MCP tools cover search, read, graph query, capture, compile-on-demand, and lifecycle operations; generated skill files teach agents when to use them.
- **Operations**: per-workspace `config.yaml`, contribution packs, S3-compatible mirrors with snapshot/WAL shipping and point-in-time restore.

## Mapping To This Platform

- **Workspace model** → the library registry. Each sage-wiki workspace has its own config and ontology; this platform's libraries need the same isolation plus explicit access policy.
- **Evidenced edges** → the graph channel. This platform's concept map currently provides typed neighbours; sage-wiki shows how evidence, confidence, and source documents make graph results citable.
- **Tiered compilation** → per-library indexing profiles. A library can choose cheap indexing now and expensive AI enrichment later without re-ingesting the source.
- **Output trust** → the AI analysis layer. Quarantine, consensus, and promotion are useful policies for AI-generated answers, not just wiki pages.
- **Config-driven everything** → option bundles. Sage-wiki's config is annotated and workspace-overridable; the platform's global/library/request precedence follows the same shape.
- **What to avoid**: one Go binary with pre-1.0 tool schemas means frequent breaking changes. This platform keeps a versioned wire contract and additive `/v1` fields instead.
