# Knowledge Query Service

Owner doc for `tools/knowledge-query/`: the consumption layer that makes an ingested corpus searchable for AI clients and humans.

## Architecture

Node.js ESM TypeScript service. Pre-indexes the `analyzed/` layout into SQLite (`index-data/kb.sqlite`, disposable), then serves retrieval over REST (+ optional MCP).

- **Dual-channel retrieval**: SQLite FTS5 (trigram tokenizer) + vector embeddings, fused with RRF
- **Query understanding**: domain glossary (`<project-root>/extracted/domain/glossary.yaml`) maps query surfaces -> canonical terms; expansion is hit-only (a query matching no term returns byte-identical results)
- **Graph navigation**: concept-map typed edges (`nodes`/`edges` with kinds like `uses-message`, `enumerates`) power `/v1/graph/*` and related-term widening
- **Provenance contract**: every hit carries doc target, chapter file, PDF pages, text hash, and a score in [0,1]

## Corpus Walk Contract

Indexing walks directories carrying `state.yaml` with `PIPELINE_ID` and gates on S5 completion — a document is searchable only after summaries close. 2/3/4-segment targets coexist; document roots are never descended into.

## Service Surface

Versioned under `/v1` (old unversioned routes remain frozen byte-compatible; all new fields live only under `/v1`). The frozen wire contract is pinned by `tools/knowledge-query/tests/golden.test.ts` + `tools/knowledge-query/tests/fixtures/golden-legacy.json` — regenerate only deliberately with `KQS_GOLDEN_UPDATE=1`. Agentic client flow: `search` -> read guidance -> `dig_deeper` via chapter fetch; non-agentic clients use `POST /v1/deepsearch` (async jobs with journaling and replay safety).

## Degradation Ladder

`embedding.adapter: none` -> FTS5-only (cross-lingual sentinels assert the degradation contract in `tools/knowledge-query/tests/baseline.test.ts`); missing domain artifacts -> glossary/graph enhancements silently no-op (`domain.unavailable`); index not ready -> `503 index-not-ready`.

## Baseline Suite

`tools/knowledge-query/tests/baseline.test.ts` (Appendix A) pins search quality against the real corpus. It skips until `analyzed/` has ingested documents; the LIVE variant (`KQS_BASELINE_LIVE=1`) reuses the built index with the embedding channel on.

## Config

`config.default.yaml` deep-merged with user config; corpus root, index root, embedding adapter, and domain artifact paths are all configurable. The ingest pipeline's `retrieval:` hook invokes `index.ts` per document after S5.
