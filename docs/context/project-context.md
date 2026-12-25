# Project Context

## Purpose

The shortest static baseline an AI agent needs before doing useful work: identity, documentation freshness, technical stack, and verification commands.

Update it in place. Do not create dated copies.

This file intentionally does **not** track "what is being worked on right now". That is found by scanning unfinished plans in `docs/plans/`. Keeping high-churn active-work state here makes the file hard to maintain and prone to staleness.

## Companion Context Files

This file is the AI entry point. The following `docs/context/` companions are read on demand — any coordinating session loads this file first, then routes to them:

| File | When to read |
|---|---|
| `ai-autonomy-policy.md` | Before any task that changes code, model, or product behavior — autonomy levels, Protected Areas, reviewer availability |
| `codebase-map.md` | When locating code, making cross-module changes, or entering an unfamiliar area — entry points, common change routes, fragile files |
| `public-tool-locations.md` | Before running any ingest/query verification or referring to a model service — concrete absolute paths for oMLX / StartLux / MinerU, the shared external-disk MinerU home, and token file |

When facts conflict or it is unclear which doc is authoritative, read `docs/age-guides/doc-organization.md` (Source-Of-Truth Precedence + Legacy Or Stale-Docs Mode).

## Project Identity

- Project name: nop-app-kms
- Product type: knowledge organization service (ingest engine + knowledge query service)
- Primary users: AI agents (machine reading) and human maintainers (curation, arbitration)
- Documentation freshness: fresh

**Freshness gating:**

- If freshness is `stale` or `unknown`, agents may research, audit, and draft alignment docs, but must not implement product behavior until the baseline is re-established or a human confirms intended behavior.
- If freshness is `partially stale`, agents may implement only slices whose requirement, owner doc, codebase-map route, and touched code area have been verified fresh; otherwise treat the slice as `plan-first` or `research-only`.
- AI may not mark stale docs fresh without human confirmation or human-approved owner-doc evidence.

## Current Technical Baseline

- Frontend stack: React 19 + Vite + TypeScript console (`tools/knowledge-query/web/`), pnpm workspace tooling aligned with the `nop-chaos-flux` baseline (`~/app/nop-chaos-flux`); React 19 is the only supported React baseline
- Backend stack: first version is TypeScript on Node.js ESM >= 25, installed and orchestrated with pnpm; `tools/ingest-pipeline` (LangGraph orchestrator, js-yaml, pdfjs-dist, MinerU CLI for S2 conversion, Python venv provisioned per machine), `tools/knowledge-query` (TypeScript, SQLite FTS5 + vector dual-channel retrieval) and `tools/pdf-pipeline` (zero-dependency Node REST service that wraps the ingest CLI, packages workdirs and optionally publishes them into the analyzed corpus with an index handoff). A Java server implementation is the planned later version; contracts and provider seams stay language-neutral.
- Database/model source: file-first — `analyzed/` workdirs are the sole state authority (`state.yaml` per document); the query index (`tools/knowledge-query/index-data/`) is disposable and rebuildable
- AI models: OpenAI-compatible endpoints configured in each package's `config.*.yaml` (classifier / arbiter / vision / summarizer / namer roles)
- Verification commands: see `## Verification` below

## Verification Commands

Replace every placeholder before implementation work starts.

| Purpose                   | Command                                        |
| ------------------------- | ---------------------------------------------- |
| Install dependencies      | `pnpm -C tools/ingest-pipeline install && pnpm -C tools/knowledge-query install` |
| Run ingest pipeline       | `node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir> [--until S5]` |
| Run query service locally | `pnpm -C tools/knowledge-query run serve`      |
| Typecheck / compile check | `pnpm -C tools/knowledge-query run typecheck`  |
| Build                     | none (both packages run from source)           |
| Lint / static check       | `pnpm -C tools/knowledge-query run lint`       |
| Unit tests                | `pnpm -C tools/ingest-pipeline test` + `pnpm -C tools/knowledge-query test` |
| Knowledge-surface drill tests | `node --test tools/tests/full-chain-drill.test.mjs` |
| PDF pipeline service tests | `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` |
| PDF pipeline real-stack probe (slow; needs MinerU + model endpoints) | `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode halt` |
| E2E / integration tests   | `tools/knowledge-query/tests/e2e.test.ts` in knowledge-query (same `pnpm test` run) |
| Proof self-checks         | `npm run check:proofs` (repo root: task/wf `--self-test` + `node --test tools/tests/checker-cli.test.mjs`) |
| Proof cross-repo reconciliation (local only, needs sibling erp checkout) | `npm run check:proofs:erp` (`ERP_DIR` env overrides the erp path; default `/Volumes/data2/app/nop-app-erp`) |
| Doc hygiene               | `npm run check:docs` (equivalent to `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`) |

## Optional Layers Currently In Use

Mark only the optional layers this project actually maintains.

- [ ] `docs/discussions/`
- [ ] `docs/audits/`  (used when an audit round runs)
- [ ] `docs/testing/`
- [ ] `docs/skills/`
- [ ] `docs/analysis/`
- [ ] `docs/retrospectives/`
- [ ] `docs/lessons/`

## AI Block Conditions

AI MUST stop and wait for human input before proceeding when:

- verification commands are all placeholders and cannot be inferred from the project
- any change touches payment or data-deletion paths with no existing test coverage and no owner doc describing expected behavior
- no requirement or owner doc describes the intended behavior of the change — do not implement into a vacuum (this replaces the old "active requirement is none" gate; whether a requirement/owner doc exists is checked against `docs/requirements/` and `docs/design/`, not a field here)

These are project-specific hard stops in addition to `AGENTS.md`, `docs/context/ai-autonomy-policy.md`, source-of-truth conflict rules, and required plan/closure audit rules.

For ambiguity that does not affect user-visible behavior, contracts, protected areas, or closure evidence, resolve by writing assumptions into the relevant doc and proceed according to the autonomy policy. Mark uncertain assumptions explicitly so humans can review later.

## Notes For AI Agents

- If this file is empty or stale, ask for or create a context update before large implementation work.
- **Current work in progress**: inspect unfinished plans in `docs/plans/`, not this file.
- AI autonomy defaults to `implement`; it is gated by freshness (above) and Protected Areas (`ai-autonomy-policy.md`). No per-slice autonomy value is maintained here — autonomy labels live on backlog/roadmap work items, not in this file.
- AI may correct factual context from live repo evidence, but must not mark stale docs fresh or downgrade protected areas without human confirmation.
- Do not report verification success while commands still contain `<fill real command>` placeholders.
