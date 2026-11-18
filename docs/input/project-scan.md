# Project Scan — 2026-11-18

## Technical Stack

- Node.js >= 25, ESM only, pnpm per package, no build step (source-run)
- `tools/ingest-pipeline`: JavaScript (.mjs), LangGraph orchestrator (+ sequential fallback), js-yaml, pdfjs-dist, MinerU CLI (Python venv, machine-local)
- `tools/knowledge-query`: TypeScript (native type stripping), SQLite FTS5 + vectors, REST + MCP, ESLint/prettier/knip/jscpd gates
- AI: OpenAI-compatible endpoints, role-based (classifier/arbiter/vision/summarizer/namer/embedding)

## Entry Points

- `node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir>` (S0-S6; exit 0/2/3)
- `node tools/ingest-pipeline/batch.mjs` (corpus sweep)
- `node tools/knowledge-query/index.ts` (index build) · `server.ts serve` (REST/MCP)

## Verification Commands

See `docs/context/project-context.md` § Verification Commands (all real, all run green 2026-11-18; knowledge-query baseline suite skips until a corpus exists).

## Corpus Layout

- `analyzed/<org>/<system>[/<sub>]/<doc>/` — ingest workdirs, `state.yaml` authority
- `extracted/domain/` — seed domain artifacts (glossary etc.), schema-driven, git-tracked
- `index-data/` — disposable query index, never committed
