# nop-app-kms Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. This roadmap owns milestone scope; work-item status lives only in its checkboxes.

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
- [ ] WI10 build the query index (`node packages/kms-search/index.ts`) and un-skip the baseline suite; record Appendix A results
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

### M6 — Knowledge Query Platform

- [ ] WI19 library registry + storage seams (Owner: `docs/architecture/knowledge-query.md`; Deliverable: `StorageProvider` / `CorpusLayout` interfaces + first registry; deps: M1)
- [ ] WI20 virtual filesystem storage provider (Owner: `docs/architecture/knowledge-query.md`; Deliverable: DB-backed blob provider + library registration path; deps: WI19)
- [ ] WI21 pluggable query pipeline + option bundles (Owner: `docs/architecture/knowledge-query.md`; Deliverable: stage/channel/rerank seams + per-library/per-query precedence; deps: WI19)
- [ ] WI22 pluggable AI analysis providers + decision-model channel (Owner: `docs/architecture/knowledge-query.md`; Deliverable: analysis provider seam + Jev-compatible evidence judge; deps: WI21)
- [ ] WI23 explanation trace + console library/profile pickers (Owner: `docs/design/app-overview.md`; Deliverable: reader-visible trace and faceted library filters; deps: WI21)
- [ ] WI24 migration gates: golden contract, baseline suite, schema version (Owner: `docs/architecture/knowledge-query.md`; Deliverable: phase-by-phase non-regression proof; deps: WI19, WI21)

### M7 — Java Server (later version)

- [ ] WI25 Java server migration design (Owner: `docs/architecture/knowledge-query.md`; Deliverable: language-neutral contract inventory + Java migration plan; deps: M6)

## Current Baseline

- Live verification commands and supported runtime: `docs/context/project-context.md`; entry points, change routes and fragile files: `docs/context/codebase-map.md`; current app surfaces: `docs/design/app-overview.md`.

## Supersession Adjudication

M3–M7 overlap with later roadmaps that already own the delivered slices. Each overlapping item is adjudicated here so no work item is silently left blank; checkbox status is updated only by the closure-audit pass of the delivering plan.

| Onboarding item | Adjudication | Successor / reason |
|---|---|---|
| M3 WI12–WI14 (wiki collaboration) | Superseded by delivered wiki roadmap family | `docs/roadmaps/wiki-generation-roadmap.md`, `docs/roadmaps/wiki-ai-generation-roadmap.md`, `docs/roadmaps/wiki-skill-parity-roadmap.md` own scan/plan, evidence-gated generation, review, publish, reconcile and durable queue |
| M4 WI15–WI16 (knowledge graph authoring) | Split: query-side delivery and governance successor | Graph publication and navigation delivered under `docs/roadmaps/kms-improvement-roadmap.md` WI14/WI15; machine-proposed typed edges with human review succeeded by `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` |
| M5 WI17 (MCP hardening + RAG) | Superseded where delivered | Canonical MCP read surface and `/v1/deepsearch` delivered under `docs/roadmaps/kms-improvement-roadmap.md` and `docs/roadmaps/wiki-generation-roadmap.md`; remaining platform-consumer hardening succeeded by `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` |
| M5 WI18 (operator dashboard) | Remains open here | No successor roadmap owns an ingest task board / halt arbitration UI |
| M6 WI19, WI21–WI24 (library registry, query/AI seams, explanation trace, migration gates) | Superseded by delivered kms-improvement items | `docs/roadmaps/kms-improvement-roadmap.md` WI1–WI17 (registry, routing, visibility, option bundles, evidence/claims, telemetry/cost, golden contract) |
| M6 WI20 (virtual filesystem storage provider) | Remains open here | Deliberately deferred: filesystem first; `docs/roadmaps/kms-improvement-roadmap.md` WI16 delivered only the thin `Store` seam |
| M7 WI25 (Java server migration design) | Succeeded by governance contract work | `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md` Java migration contract and `docs/roadmaps/kms-improvement-roadmap.md` WI17 conformance suite |

## Framework / Platform Reuse

- the AGE scaffold itself: guides, skills shelves, hygiene tools, pre-commit hook — do not rebuild equivalents
- `node tools/plan-status.mjs` for plan/roadmap structural checks

## Rules

- one work item = one plan under `docs/plans/<roadmap-slug>/` when it touches contracts or crosses packages
- corpus data (`analyzed/`, `index-data/`) never enters git in bulk; commit only schemas, configs, and seed domain artifacts
