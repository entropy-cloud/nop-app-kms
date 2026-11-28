---
status: active
mission: wiki-generation
work-item: M1-WI4
verify: [wiki-test, doc-check, golden]
---

# 2026-11-28-1060-wi4-generate-gate-plan WI4 page generation, deterministic finish and gate

> Source: `docs/design/wiki-generation-design.md` §Generation Pipeline G3–G4
> Related: `docs/roadmaps/wiki-generation-roadmap.md`, plans WI2–WI3

## Current Baseline

- `tools/wiki-gen` has artifact schemas, YAML I/O, a `check` gate (WG001–WG007), evidence/claims adapters, and a deterministic `plan` verb producing `PLAN.yaml` + initial `wiki-state.yaml`.
- No page content renderer, no deterministic finish step, no provider seam, and no exit-2 workitem writer exists.
- Generated pages must land as drafts in `under_review/`; publication is WI5.

## Goals

- Land a page renderer that enforces locate-before-write through the WI2 evidence adapters and emits a stable page skeleton (H1, lead, anchored sections with Sources, trailing On this page).
- Land a deterministic finish step that builds `index.md` from PLAN, rewrites internal anchors, updates per-page completion records in `wiki-state.yaml`, and never hand-edits generated pages.
- Land a gate integration that combines structural findings with evidence verification, density warnings, and an ordered `workitems/wiki-rework.yaml` on error with exit 2.
- Expose `generate --wiki <dir>` with a deterministic provider for tests and an injectable narrative provider interface.

## Non-Goals

- No publish/trust promotion, no index chunk kind, no canonical API, no MCP.
- No new external dependency or pnpm root; no change to ingest/query packages or frozen fixtures.
- No implicit retry: gate failures open a workitem and stop.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`
- Skill Selection Basis: `Skill: none` — deterministic renderer/gate work with an injectable provider.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25; Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- `golden`: `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- Tests use the deterministic provider and synthetic fixtures; no model endpoint is required.

## Phase 1 — Provider seam and page renderer

Targets: `tools/wiki-gen/lib/provider.mjs`, `tools/wiki-gen/lib/render.mjs`
Skill: none

- [x] Add: a narrative provider interface with a deterministic implementation for tests; no network call by default.
- [x] Add: `renderPage` producing the stable skeleton and refusing to write any assertion whose quote cannot be located in resolved evidence (locate-before-write via WI2 `matchEvidence`).
- [x] Add: symbol-level diagram fences passed through only when balanced and parseable by the existing structural check.
- [x] Proof: tests cover successful render, refused unlocated assertion, and unbalanced diagram.

Exit Criteria:

- [x] Every emitted assertion has a resolved evidence anchor; summaries are never evidence.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — Deterministic finish

Targets: `tools/wiki-gen/lib/finish.mjs`
Skill: none

- [x] Add: `index.md` generation from PLAN titles and roles with stable ordering; no model-written index.
- [x] Add: internal anchor/TOC rewriting and per-page completion records (`pageVersion`, `completedBy`, `completedRunId`, `trust: draft`) written atomically via the WI1 state writer.
- [x] Add: cache-hit guard requiring all previously written artifacts to still exist before reuse.
- [x] Proof: tests assert byte-stable finish output and state round-trip.

Exit Criteria:

- [x] Finish is deterministic, idempotent, and never mutates source material.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — Gate integration and rework queue

Targets: `tools/wiki-gen/lib/gate.mjs`, `tools/wiki-gen/lib/check.mjs` (extension only)
Skill: none

- [x] Add: `runGate` combining WI1 structural findings, WI2 evidence verification, and density warnings with stable codes; warnings never escalate to error.
- [x] Add: ordered `<wiki>/workitems/wiki-rework.yaml` writer (page then stable key) on error findings; exit 2.
- [x] Add: `verify-evidence` results folded into gate output without duplicating status surfaces.
- [x] Proof: tests cover all-error, warning-only, and clean paths plus rework ordering and no-retry behavior.

Exit Criteria:

- [x] Gate is deterministic and makes no model/network call.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 4 — CLI and structural alignment

Targets: `tools/wiki-gen/cli.mjs`, `tools/wiki-gen/tests/fixtures/generate/`, `docs/context/codebase-map.md`
Skill: none

- [x] Add: `generate --wiki <dir>` writing drafts to `under_review/` only; keep `check`, `verify-evidence`, `plan` unchanged.
- [x] Add: synthetic fixtures and tests asserting draft location, rendered skeleton, finish artifacts, and gate exit codes.
- [x] Decision: update codebase-map with new modules/verb; record rationale if no change is needed.
- [x] Proof: run `wiki-test`, `doc-check`, `golden` and record exit codes.

Exit Criteria:

- [x] Generated pages are drafts; no page reaches `pages/` without WI5 publication.
- [x] All three verification commands pass; roadmap checkbox untouched.

## Draft Review Record

- dispatch review #review-20261128-106000-2026-11-28-1060-wi4-generate-gate-plan-1-a5b6c7d8 to ses_ddd8068e1ffe5UmxORtCdO32td

- 2026-11-28：iteration 1，共识 pass #review-20261128-106000-2026-11-28-1060-wi4-generate-gate-plan-1-a5b6c7d8

## Verification

- pass wiki-test 20261128-106000 exit=0
- pass doc-check 20261128-106000 exit=0
- pass golden 20261128-106000 exit=0

## Closure

- dispatch audit #audit-20261128-106000-2026-11-28-1060-wi4-generate-gate-plan-1-b6c7d8e9 to ses_ddd7536a9ffeQ5tVsyHqGcug2v

- accepted #audit-20261128-106000-2026-11-28-1060-wi4-generate-gate-plan-1-b6c7d8e9: WI4 closure audit PASS — 64/64 wiki-gen tests exit=0; doc-references + doc-timeliness exit=0; golden-legacy git diff exit=0; renderer refuses unlocated/summary assertions and unbalanced diagrams, finish writes only under_review/ drafts with PLAN index + atomic draft state + artifact-existence cache guard, gate folds structural/evidence/density findings with warnings never error and page-then-key ordered exit=2 rework queue with no retry; CLI generate additive, no model/network calls, no frozen-fixture change, codebase-map aligned, executor/reviewer/auditor distinct, WI4 roadmap still unchecked

## Execution

- Executor: ses_ddd7e664cffeXKqgC58MHou3wf

## Deferred But Adjudicated

### Publication and query integration

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI4 closes on draft generation plus gate; publication and index projection are WI5.
- Successor Required: `yes` — WI5 and WI6.
