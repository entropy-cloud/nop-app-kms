# Codebase Map

## Purpose

This file gives AI agents a compact map of the live repository so they do not rediscover the structure by repeatedly searching imports and directories.

Keep it current enough to route common work. Do not turn it into a full architecture document.

## Entry Points

| Area | Path | Notes | Last Verified | Confidence |
|---|---|---|---|---|
| Ingest CLI | `tools/ingest-pipeline/cli.mjs` | one PDF in -> one analyzed workdir out (S0-S6) | 2026-11-18 | high |
| Batch ingest | `tools/ingest-pipeline/batch.mjs` | corpus sweep over a config file | 2026-11-18 | high |
| Query CLI / service | `tools/knowledge-query/index.ts` / `server.ts` | index build + REST/MCP retrieval | 2026-11-18 | high |
| Shared split core | `tools/ingest-pipeline/lib/` | headingize + split-chapters + chapter-names (vendored, single implementation) | 2026-11-18 | high |
| Tests | `tools/*/tests/` | node --test; fixtures generated programmatically | 2026-11-18 | high |
| Config | `tools/ingest-pipeline/config.default.yaml`, `tools/knowledge-query/config.default.yaml` | deep-merge user config over defaults | 2026-11-18 | high |
| Corpus roots | `analyzed/` (machine workdirs), `extracted/` (domain artifacts: glossary etc.) | created on first ingest; not in git for bulk data | 2026-11-18 | high |

## Common Change Routes

- New ingest stage behavior -> `tools/ingest-pipeline/src/core/stages/<stage>.mjs`; stage names and state contract live in `tools/ingest-pipeline/src/core/state.mjs`
- Split/headingize changes -> `tools/ingest-pipeline/lib/` only (S3 invokes `tools/ingest-pipeline/lib/split-chapters.mjs` as a subprocess; keep the code path single)
- Retrieval behavior -> `tools/knowledge-query/src/` (search, glossary, graph, http, v1); wire contract pinned by `tools/knowledge-query/tests/golden.test.ts` + `tools/knowledge-query/tests/fixtures/golden-legacy.json`
- Chapter English naming -> `tools/ingest-pipeline/lib/chapter-names.mjs` + `tools/ingest-pipeline/src/core/naming.mjs`
- Model routing / arbitration -> `tools/ingest-pipeline/src/providers/` + `config.default.yaml` `models:` section

## Fragile Areas

- `tools/ingest-pipeline/lib/split-chapters.mjs` wipes `chapters/` on every run — never rename chapters outside the naming pass (use `--names`)
- `tools/knowledge-query/tests/fixtures/golden-legacy.json` is a frozen wire contract; regenerate only deliberately with `KQS_GOLDEN_UPDATE=1`
- `PIPELINE_ID` (`analyzed-pipeline-v1`) is written into every `state.yaml`; changing it invalidates all existing workdirs and the retrieval walk gate


## Common Change Routes

| Task Type           | Start Here | Then Check | Verification | Last Verified  | Confidence |
| ------------------- | ---------- | ---------- | ------------ | -------------- | ---------- | ------ | ----- |
| Add page/screen     | `<path>`   | `<path>`   | `<command>`  | `<YYYY-MM-DD>` | `<high     | medium | low>` |
| Add API/handler     | `<path>`   | `<path>`   | `<command>`  | `<YYYY-MM-DD>` | `<high     | medium | low>` |
| Change model/schema | `<path>`   | `<path>`   | `<command>`  | `<YYYY-MM-DD>` | `<high     | medium | low>` |
| Change permissions  | `<path>`   | `<path>`   | `<command>`  | `<YYYY-MM-DD>` | `<high     | medium | low>` |
| Fix UI behavior     | `<path>`   | `<path>`   | `<command>`  | `<YYYY-MM-DD>` | `<high     | medium | low>` |

## Large Or Fragile Files

List files that agents should treat carefully because they are large, central, generated, or easy to edit incorrectly.

| Path     | Risk     | Preferred Approach |
| -------- | -------- | ------------------ |
| `<path>` | `<risk>` | `<approach>`       |

## Project-Specific Search Hints

- Consumer plan inventory: `node tools/plan-status.mjs --list`; unfinished query: `--unfinished`. Use built-in Read tools for actual plan content. The delivery workflow is in `docs/guides/roadmap-goal-execution.md`.
- Use file patterns: `<example glob>`
- Use content anchors: `<important function/type/component names>`
- Avoid editing generated files: `<paths or none>`

## Update Rule

Update this file when a change creates a new major entry point, moves common code, adds a new test location, or repeatedly causes agents to rediscover the same path.

If a listed path is missing, placeholders remain, or live imports contradict this map, do not treat the map as authority. Verify with the live repo, then update the map or mark the row low confidence before implementation.

If `Last Verified` is old for the project's pace, predates major structural changes, or the task touches a listed route's boundary, verify the live repo before relying on the row. Low-confidence rows do not block low-risk work after live verification, but protected-area, migration, or cross-module work should update the row before implementation.
