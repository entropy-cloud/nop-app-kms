---
status: active
mission: wiki-generation
work-item: M1-WI3
verify: [wiki-test, doc-check]
---

# 2026-11-28-1050-wi3-plan-scan-plan WI3 parameter ruling, deterministic scan and PLAN contract

> Source: `docs/design/wiki-generation-design.md` §Generation Pipeline G0–G2
> Related: `docs/roadmaps/wiki-generation-roadmap.md`, plan WI2

## Current Baseline

- `tools/wiki-gen` has artifact schemas, YAML subset I/O, a `check` gate, evidence adapters and claims verification from WI1–WI2; no planner exists.
- No `analyzed/` corpus workdir is committed; fixtures must be synthetic and self-contained.
- The design defines G0 (shape/parameter ruling), G1 (deterministic scan), G2 (locked `PLAN.yaml` with declared coverage gaps); no CLI verb produces those artifacts.

## Goals

- Land a deterministic scanner that inventories a synthetic corpus workdir or a pinned repository root into a stable `scan.json` intermediate (chapter/file list, evidence surface, optional fan-in counts).
- Land a planner that converts scan output into a schema-valid `PLAN.yaml` with locked page paths, roles, evidence surfaces and a page budget, plus an initial `wiki-state.yaml` carrying `sourceKernel` and the derived `compileKey`.
- Expose `wiki-gen plan --source <corpus|repo> --root <dir> --wiki <dir>` with explicit shape confirmation and no model call.

## Non-Goals

- No page content generation, gate integration, publish, index projection, canonical API, or console work.
- No LLM provider dependency; clustering is deterministic rule-based in this slice.
- No changes to ingest/query packages or frozen fixtures.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`
- Skill Selection Basis: `Skill: none` — deterministic scanning and schema-backed writing.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25; Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- Synthetic fixtures under `tools/wiki-gen/tests/fixtures/plan/`; no model endpoint or MinerU needed.

## Phase 1 — Deterministic scanner

Targets: `tools/wiki-gen/lib/scan.mjs`
Skill: none

- [x] Add: `scanCorpus(root)` reading a synthetic workdir's chapter list and evidence surface markers into a deterministic `scan.json` (stable key order, sorted inputs).
- [x] Add: `scanRepo(root)` producing a file inventory with optional simple fan-in counts from textual references; no parser dependency.
- [x] Add: shape detection helpers returning `corpus|repo` plus a declared shape for operator confirmation; reject unsupported roots with an explicit error.
- [x] Proof: tests assert byte-stable scan output for identical inputs and rejection of escaping paths.

Exit Criteria:

- [x] Scan output is deterministic and contains only data available on disk; no model call.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — PLAN and initial state writer

Targets: `tools/wiki-gen/lib/plan.mjs`
Skill: none

- [x] Add: `buildPlan(scan, shape, confirmed)` mapping scan entries to schema-valid pages with `role` and `evidenceSurface`; refuse to write unless `confirmed` is true.
- [x] Add: declared coverage gaps recorded in the PLAN (skipped/truncated inputs listed, never silently dropped).
- [x] Add: initial `wiki-state.yaml` creation via the existing state writer with a deterministic `sourceKernel` and derived `compileKey`.
- [x] Proof: tests cover valid plan generation, unconfirmed refusal, and schema validation of the written artifacts.

Exit Criteria:

- [x] Written PLAN and state pass WI1 validators; page paths are locked and unique.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — CLI verb and fixtures

Targets: `tools/wiki-gen/cli.mjs`, `tools/wiki-gen/tests/fixtures/plan/`
Skill: none

- [x] Add: `plan --source <corpus|repo> --root <dir> --wiki <dir>` with `--confirm-shape` required; keep existing `check` and `verify-evidence` verbs unchanged.
- [x] Add: synthetic corpus and repo fixtures with known chapter/file sets; tests assert the produced PLAN paths and state kernel.
- [x] Decision: record that re-planning on >20% change is WI4/WI5 behavior, not this slice.
  - Recorded: WI3 emits a locked PLAN and initial state only; the 20% change threshold and its re-plan action belong to WI4/WI5 and are not implemented here.
- [x] Proof: run `wiki-test` and `doc-check`; record exit codes.

Exit Criteria:

- [x] CLI produces artifacts only with explicit confirmation and never mutates the source root.
- [x] Doc checks pass; roadmap checkbox untouched.

## Draft Review Record

- dispatch review #review-20261128-105000-2026-11-28-1050-wi3-plan-scan-plan-1-e3f4a5b6 to ses_ddd8c3478ffefWRDTMjTb1sf9z
- 2026-11-28：iteration 1，共识 pass #review-20261128-105000-2026-11-28-1050-wi3-plan-scan-plan-1-e3f4a5b6

## Verification

- pass wiki-test 20261128-105000 exit=0
- pass doc-check 20261128-105000 exit=0

## Closure

- dispatch audit #audit-20261128-105000-2026-11-28-1050-wi3-plan-scan-plan-1-f4a5b6c7 to ses_ddd82384cffefLjrKk67aqa3qr
- accepted #audit-20261128-105000-2026-11-28-1050-wi3-plan-scan-plan-1-f4a5b6c7: WI3 closure audit PASS — 52/52 wiki-gen tests pass (exit=0); doc-references + doc-timeliness exit=0; 18/18 checkboxes ticked; two verify pass lines; WI3 roadmap unchecked

## Execution

- Executor: ses_ddd8a454cffeGHupbvoHlkF5qV

## Deferred But Adjudicated

### Page generation and gate integration

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI3 delivers the planning contract; content generation and gate wiring are WI4.
- Successor Required: `yes` — WI4.
