# nop-app-kms Roadmap

> Format rules: `docs/guides/roadmap-authoring.md`. This roadmap owns milestone scope; feature status lives in `docs/design/feature-inventory.md`.

## Work Item Status

### M1 — Onboarding (done)

- [x] WI1 project scan: two tool packages + file-first corpus layout verified (Deliverable: `docs/input/project-scan.md`)
- [x] WI2 `docs/context/project-context.md` filled with real verification commands
- [x] WI3 `docs/context/ai-autonomy-policy.md` reviewed (template default stands)
- [x] WI4 `docs/context/codebase-map.md` filled (entry points / change routes / fragile areas)
- [x] WI5 `docs/index.md` + placeholders replaced
- [x] WI6 `docs/architecture/` owner docs: system-baseline + ingest-pipeline + knowledge-query
- [x] WI7 `docs/design/` app-overview + feature-inventory
- [x] WI8 first green verification baseline logged

### M2 — First corpus end-to-end

- [ ] WI9 provision MinerU venv + LLM endpoints; ingest 3-5 sample PDFs into `analyzed/`
- [ ] WI10 build the query index (`node tools/knowledge-query/index.ts`) and un-skip the baseline suite; record Appendix A results
- [ ] WI11 domain artifacts seeded from the corpus (`extracted/domain/{glossary,terms-bilingual,concept-map}.yaml`)

### M3 — Wiki collaboration layer

- [ ] WI12 entry model + editor surface (human-authored deltas over machine artifacts; never edit generated files in place)
- [ ] WI13 review flow (draft -> review -> publish) and version/diff
- [ ] WI14 merge policy: re-ingest never clobbers human entries

### M4 — Knowledge graph authoring

- [ ] WI15 machine-proposed typed edges from ingest artifacts -> human review -> published concept map
- [ ] WI16 graph-backed navigation surfaces (neighborhood, path) on published maps

### M5 — Consumption hardening

- [ ] WI17 MCP tool surface hardening + RAG endpoint against nop-style platform consumers
- [ ] WI18 operator dashboard: ingest task board, halt arbitration queue

## Current Baseline

- `tools/ingest-pipeline` green (106 tests); `tools/knowledge-query` green (typecheck + lint + tests, baseline suite skips until M2 WI10)
- `docs/` owner docs current as of 2026-11-18

## Framework / Platform Reuse

- the AGE scaffold itself: guides, skills shelves, hygiene tools, pre-commit hook — do not rebuild equivalents
- `node tools/plan-status.mjs` for plan/roadmap structural checks

## Rules

- one work item = one plan under `docs/plans/<roadmap-slug>/` when it touches contracts or crosses packages
- corpus data (`analyzed/`, `index-data/`) never enters git in bulk; commit only schemas, configs, and seed domain artifacts
