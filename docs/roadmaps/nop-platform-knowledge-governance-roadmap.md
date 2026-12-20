---
audit-rounds: 0
---

# nop Platform Knowledge Governance Roadmap

Purpose: evolve KMS from a general PDF knowledge service into the specialized
knowledge-governance layer for the nop platform (`~/app/nop-entropy`). Beyond
documents, all artifacts produced across the platform lifecycle — requirements,
tests, design decisions, plans, analysis findings — become first-class knowledge
objects in one graph, linked to code symbols in nop-code's deep-analysis graph
(see `nop-entropy/ai-dev/backlog/deep-analysis-roadmap.md`).

Source docs:

- `docs/design/library-registry-and-access-design.md` (future nop-entropy Java server alignment)
- `docs/architecture/api-response-conventions.md` (ApiResponse shape authority)
- `docs/architecture/system-baseline.md` (L1–L5 layers; L3 Wiki / L4 graph planned)
- `extracted/domain/glossary.yaml` (domain term seeds)

## Work Item Status

### M1 — Unified Knowledge Object Model

- [x] WI1 Generalize the knowledge object schema beyond PDF chapters: requirements, test results, design decisions, plans/workitems, analysis findings all become typed objects in the same content-addressed store (blobs + document.yaml-style metadata) (Owner: `docs/architecture/system-baseline.md`; deps: none)
- [x] WI2 Producer adapters for lifecycle artifacts: ingest connectors for nop-entropy sources — requirement docs, `docs/plans/` plans, roadmap checkboxes, test results (test-results/, e2e logs), decision records — each with provenance (source path, hash, timestamp) (deps: WI1)
- [x] WI3 Object lifecycle governance: status model (draft/accepted/superseded/deprecated) with drift detection reusing the check-doc-* toolchain pattern (deps: WI1)

### M2 — nop Platform Specialization

- [x] WI4 nop resource-aware indexing: index nop-entropy VFS paths, module structure, Delta layers, and key DSL kinds (view.xml/xbiz/xmeta/orm.xml/flux.json) as navigable graph nodes with delta-layer attribution (Owner: `docs/design/library-registry-and-access-design.md`; deps: none)
- [x] WI5 nop terminology pack: extend `extracted/domain/glossary.yaml` with nop platform terms (XDSL, Delta, BizModel, Flux, xmeta, orm, VFS) for query understanding (deps: WI4)
- [x] WI6 Deepsearch integration with the code graph: doc/requirement concepts anchor to nop-code `CodeSymbol` ids, so deepsearch chains can traverse document → requirement → implementation → test (deps: WI1, WI4)

### M3 — Requirement–Implementation–Test Traceability

- [x] WI7 Traceability anchors: typed links requirement ↔ design/plan ↔ code symbol ↔ test result, stored with evidence URIs (reuse crossrefs.ts + evidence.ts patterns) (deps: WI2, WI6)
- [x] WI8 Traceability graph navigation in `/v1`: query endpoints for coverage questions ("which requirements lack tests", "which code has no requirement") reusing graph.ts typed navigation (deps: WI7)
- [x] WI9 Governance reports: coverage/gap reports as first-class knowledge objects with the evidence-citation gate (honest envelope: unresolved/missing links are reported, never claimed complete) (deps: WI8)

### M4 — Consumption Surface And Governance Tooling

- [x] WI10 Web console extension: traceability views (requirement map, coverage matrix, gap board) in the React console alongside the existing search/deepsearch UI (deps: WI8)
- [x] WI11 Governance automation: plan-status/roadmap health feeds into KMS so roadmap/workitem state is queryable knowledge (pattern: tools/plan-status.mjs) (deps: WI2)
- [x] WI12 MCP tool surface extension: expose traceability and gap queries via the existing MCP server (deps: WI8)

### M5 — nop-entropy Migration And Graph Unification

- [x] WI13 Java server migration path: re-implement the `/v1` service as nop-entropy GraphQL BizModel beans honoring `ApiResponse` shape (Owner: `docs/architecture/api-response-conventions.md`; deps: M2, M3 stable)
- [x] WI14 Storage seam swap: knowledge store behind a seam so SQLite FTS5/vector can be replaced or wrapped by platform persistence without changing consumers (Owner: `docs/plans/kms-improvement/2026-11-27-1960-wi17-java-conformance-plan.md`; deps: WI13)
- [x] WI15 Unified graph with nop-code: KMS concept nodes and nop-code deep-analysis graph join through symbol anchors, one cross-repository query surface (deps: WI13)

## Framework / Platform Reuse

- Content-addressed blob store (`blobs/`) reused as the single evidence/provenance store for all new object types
- `graph.ts` typed concept navigation, `crossrefs.ts`, `evidence.ts`, `deepsearch/` chain — extended, not rebuilt
- Hybrid retrieval (SQLite FTS5 + vector + RRF) and glossary query expansion — new object types plug into the same index build pipeline (`store.ts` rebuildAtomically/rebuildFts + `chunk.ts`)
- nop-entropy side: GraphQL BizModel, `ApiResponse`, entity/bean naming conventions; nop-code `CodeSymbol` as the anchor target
- Existing governance scripts (`plan-status.mjs`, `check-doc-*.mjs`) as ingest sources, not duplicated logic

## Current Baseline

Implemented: L1 ingest (PDF pipeline S0–S6), L5 consumption (REST `/v1` + MCP + two consoles, hybrid retrieval, typed graph navigation, deepsearch). Planned: L3 wiki collaboration, L4 graph editing. Gaps for this roadmap: no lifecycle-artifact object model, no nop-platform-specific indexing, no requirement–code–test traceability, service not yet on the nop GraphQL surface.

## Dependency Graph

```mermaid
graph TD
  WI1 --> WI2 --> WI7
  WI1 --> WI3
  WI4 --> WI5
  WI1 --> WI6
  WI4 --> WI6
  WI6 --> WI7
  WI7 --> WI8 --> WI9
  WI8 --> WI10
  WI2 --> WI11
  WI8 --> WI12
  WI4 --> WI13
  WI8 --> WI13
  WI13 --> WI14
  WI13 --> WI15
```

## Cross-Cutting

- Honest-envelope discipline: coverage/traceability answers must disclose unresolved links and blind spots; never emit "proven+complete" claims
- Every new object carries provenance (source path + content hash) through the blob store
- API changes must keep the flat request-body + `ApiResponse` shape; MCP mirrors REST, GraphQL only after WI13
- Windows-path and Chinese-term handling must pass through the existing glossary/query-expansion layer
- External dependency: anchor fingerprint validation (`graphFingerprint`) relies on the nop-entropy deep-analysis roadmap WI10 (`getGraphFingerprint`) and its WI8 symbol query surface; until then anchors run in degraded `absent` mode (see design §2.3) — hard dependency only at WI15

## Deep Audit Record
