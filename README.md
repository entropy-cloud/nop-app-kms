# nop-app-kms

Knowledge organization service: an ingest engine that turns PDF documents into structured, resumable knowledge workdirs, and a retrieval service that makes them searchable for AI agents and humans.

## Layout

- `tools/ingest-pipeline/` — production layer: one PDF in -> one analyzed workdir out (stages S0-S6: outline, classify, convert, split, images, summaries, acceptance). AI arbitration halts are designed stops (exit 2), not errors.
- `tools/knowledge-query/` — consumption layer: SQLite FTS5 + vector dual-channel retrieval with RRF fusion, glossary query understanding, typed-graph navigation, REST `/v1` + MCP.
- `analyzed/` — machine workdirs (sole state authority, created on first ingest)
- `extracted/domain/` — seed domain artifacts (glossary, bilingual terms, concept map)
- `docs/` — AGE governance tree: context, architecture owner docs, design, roadmaps, plans, logs

## Quick Start

```bash
pnpm -C tools/ingest-pipeline install && pnpm -C tools/knowledge-query install
node tools/ingest-pipeline/cli.mjs --input sample.pdf --output analyzed/
node tools/knowledge-query/index.ts
pnpm -C tools/knowledge-query run serve
```

## Verification

```bash
pnpm -C tools/ingest-pipeline test
pnpm -C tools/knowledge-query test && pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run lint
```

Architecture overview: `docs/architecture/system-baseline.md` (five-layer design; wiki collaboration and graph authoring layers are on the roadmap).
