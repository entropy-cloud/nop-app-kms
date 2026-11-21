# SAG Family

Projects: [SAG](https://github.com/Zleap-AI/SAG), [SAG-Wiki](https://github.com/Zleap-AI/SAG-Wiki), [SAG-Benchmark](https://github.com/Zleap-AI/SAG-Benchmark). Studied from the cloned sources in `~/ai/SAG*`.

## SAG

SAG is a Python knowledge-base application built on an original retrieval architecture. It indexes documents into events and entities, then creates query-time dynamic hyperedges by joining events that share entities. It is local-first: SQLite + LanceDB by default, with PostgreSQL/pgvector and Elasticsearch backends. Retrieval strategies include vector, fast BM25/entity expansion, precise multi-hop, and an optional `multi_jev` mode that scores recalled and graph-expanded evidence through an independent JEV service. It exposes REST/OpenAPI, an OpenAI-compatible chat endpoint, MCP, and a Python engine package. Sources are scoped per library, and every result traces back to the original chunk.

**Relevance**: the per-source scoping and pluggable `multi_jev` reranker validate this platform's library registry and decision-model channel. The multi-backend storage design reinforces the need for a provider seam. The explicit retrieval-mode names suggest named option bundles rather than one global switch.

## SAG-Wiki

SAG-Wiki is a Rust implementation of the same idea, optimized for local files and fast indexing. The desktop is Tauri 2 + Svelte; the CLI and desktop share one Rust core and one background service. The core modules are: `text.rs`/`document_text.rs` for decoding, chunking and exact source positions; `indexer.rs` for file watching and incremental updates; `store.rs` for SQLite/FTS5 metadata and caches; `retrieval.rs` and `sag2_v10.rs` for SAG2 recall and ranking; `models.rs`/`models/decisions.rs` for Jev and answer-model calls; `mcp.rs`/`sag_mcp.rs` for built-in and external tools.

Indexing makes no LLM or embedding calls. Text is chunked to roughly 512 characters with ~80-character overlap, preserving sentence boundaries, heading paths, and byte/line/column spans. FTS5 uses `content=''` so the index stores terms but not a copy of the source body. On read, the service verifies the stored hash and requests reindexing if a file changed, rather than applying old positions to new text.

Retrieval is the SAG2 loop: BM25 recalls candidates; Jev judges whether each candidate is *necessary evidence* for the original question; expansion terms are derived locally from seed passages using tf-idf and name-phrase detection; follow-up queries re-query FTS5; candidates are re-scored locally; this runs for at most two hops. Each round records a `Trace` of candidates, terms, and evidence. The Jev request uses the `state` / `questions` / `answers.*.noul` protocol: `state` carries `original_question` and `previously_retrieved_evidence`, and each question is a typed `noul` judgment with strict true/false criteria. Requests are batched against a token budget, split on batch-limit errors, and run with bounded concurrency. OpenAI `/decisions` and local `/systemone` endpoints are both supported.

**Relevance**: this is the closest reference for four platform seams. (1) The provider-like separation of storage, layout, and source verification maps to `StorageProvider` + `CorpusLayout`. (2) The recall/expand/judge/rank loop maps to the pluggable query stages. (3) Jev evidence judging maps directly to a `decision` channel and a decision-based reranker. (4) Per-round `Trace` and citation re-verification map to the explanation and provenance surfaces. The strict rule that failures never silently switch algorithms is adopted as a platform rule.

## SAG-Benchmark

SAG-Benchmark is the official reproduction code for the SAG paper, with frozen oracle fixtures used by SAG-Wiki's tests. It exists to keep retrieval claims measurable and reproducible.

**Relevance**: the platform's baseline suite and golden wire contract follow the same discipline — a frozen fixture plus an explicit opt-in regeneration path, not an automatically updated snapshot.
