---
audit-rounds: 0
---

# Wiki Generation Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. Design truth: `docs/design/wiki-generation-design.md`.
> Scope basis: machine-generated, evidence-grounded wiki pages from PDF corpora and pinned source repositories; publication is a human ruling.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — Contract And Evidence

- [x] WI1 wiki artifact contract + gate fixture (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `PLAN.yaml` / `wiki-state.yaml` schema, deterministic `check` CLI, injected-defect fixture)
- [x] WI2 evidence adapters + claim reuse (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `analyzed://` reuse + `repo://` resolver with `intact|moved|changed|missing|unverified` states; deps: WI1)

### M1 — Compiler

- [x] WI3 G0–G2 parameter ruling, deterministic scan, PLAN contract (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `wiki-gen plan` with locked page paths and declared coverage gaps; deps: WI2)
- [x] WI4 G3–G4 page generation, deterministic finish, gate and rework queue (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `wiki-gen generate` + `wiki-gen check` with exit-2 workitem; deps: WI3)
- [x] WI5 G5 publish, trust states, opt-in `wiki` chunk kind (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `wiki-gen publish` with `draft→reviewed→published` promotion and index projection; deps: WI4)

### M2 — Surface

- [x] WI6 canonical operations + MCP read surface + generation telemetry (Owner: `docs/architecture/api-response-conventions.md`; Deliverable: `KnowledgeWikiApi__*` operations, read-only MCP tools, generation cost rows; deps: WI5)

## Framework / Platform Reuse

- `analyzed/<target>/state.yaml` sole authority, S0–S6 resume, exit-2 workitems/decisions, `claims.yaml`, `analyzed://` resolver, evidence-matching sequence, `compile_fingerprint`, library registry, canonical `/r/` dispatch, `@selection`, telemetry/cost and `graph-published.yaml`: already implemented and reused.
- Gate-fixture practice and drift-class reporting are adapted from the ecosystem analysis; no external wiki generator dependency is introduced.
- `node tools/plan-status.mjs`, `check-doc-references.mjs`, `check-doc-timeliness.mjs` for structural checks.

## Current Baseline

- Ingest S0–S6 runs end-to-end on local MinerU/StartLux/oMLX; the query service has library-scoped search, claims, compile status, cross-reference publication, telemetry and cost.
- No wiki artifact layout, generator, page-set contract, generation gate, trust states, or code-repository source adapter exists today.
- The analysis basis and the absorbed/dropped decisions are in `docs/analysis/2026-11-28-1000-wiki-generation-deep-analysis.md`; the 53 stale nop-entropy deepwiki artifacts were removed under user authorization and their ideas are recorded in the owner design.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2 --> WI3 --> WI4 --> WI5 --> WI6
```

## Cross-Cutting

- No generated-artifact hand edits; human deltas live in `overrides/` and merge only at publish time.
- Generation state has one home (`wiki-state.yaml`); no second status ledger.
- Every new canonical operation is additive, library-scoped, and selected through `@selection`; frozen golden routes and fixtures are unchanged.
- The gate is deterministic and fails with an ordered rework queue, never an implicit retry.
- One work item = one plan under `docs/plans/wiki-generation/`, executed and closure-audited by distinct independent agents.
- Verification commands come from `docs/context/project-context.md`; no placeholder command is a baseline.
- Deferred consciously: a second retrieval stack, community summaries, full IAM, hosted wiki UI, Java server source.

## Deep Audit Record
