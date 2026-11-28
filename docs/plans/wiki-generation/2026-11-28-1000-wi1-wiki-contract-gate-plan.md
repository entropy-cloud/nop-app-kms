---
status: active
mission: wiki-generation
work-item: M0-WI1
verify: [wiki-test, doc-check]
---

# 2026-11-28-1000-wi1-wiki-contract-gate-plan WI1 wiki artifact contract and gate fixture

> Source: `docs/design/wiki-generation-design.md`, `docs/analysis/2026-11-28-1000-wiki-generation-deep-analysis.md`
> Related: `docs/roadmaps/wiki-generation-roadmap.md`

## Current Baseline

- Two Node.js ESM packages under `tools/` (`ingest-pipeline`, `knowledge-query`) installed with pnpm; no `tools/wiki-gen` package exists.
- `analyzed/<target>/state.yaml` is the sole state authority; `claims.yaml`, evidence URI resolver, exit-2 workitems/decisions and library-scoped canonical operations are implemented.
- The wiki generation design defines `PLAN.yaml`, `wiki-state.yaml`, `under_review/`, `overrides/` and a deterministic gate, but no artifact schema, state writer, fixture, or checker exists in code.
- Verification commands in `docs/context/project-context.md` are real; this plan adds two package-local commands bound in the prerequisites below.

## Goals

- Land a versioned artifact schema for `PLAN.yaml` (locked page paths, role, evidence surface, page budget) and `wiki-state.yaml` (source kernel, compileKey, per-page inputs/fingerprints/version/owner/run/trust) with one home and no parallel ledger.
- Land a deterministic `check` command that detects every injected defect in a fixture wiki and exits 2 with an ordered rework queue, without calling any model.

## Non-Goals

- No LLM generation, no source adapters, no canonical operations, no index chunk kind, no console/MCP surface.
- No changes to frozen `/search`, `/v1/*` routes or golden fixtures.
- No Java source, no external service, no dependency on an external wiki generator.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`, `docs/context/codebase-map.md`
- Skill Selection Basis: `Skill: none` — this slice is deterministic file/code work; no operational skill changes method, and doc checks are plain commands.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25; new package `tools/wiki-gen` uses no runtime dependency for schema validation and checking; tests use `node --test`.
- `wiki-test` binding: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check` binding: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- No ports, secrets, model endpoints, migrations, or rollback script; all artifacts are disposable and regenerable.

## Phase 1 — Artifact schema and state contract

Targets: `tools/wiki-gen/lib/schema.mjs`, `tools/wiki-gen/lib/state.mjs`, `tools/wiki-gen/package.json`
Skill: none

- [x] Add: `PLAN.yaml` schema validator requiring locked `pages[].path` (unique, relative, no `..`), `role`, `evidenceSurface`, and optional `pageBudget`; reject duplicate or escaping paths.
- [x] Add: `wiki-state.yaml` schema with `version`, `sourceKernel`, `compileKey`, and `pages[]` records `{path, inputs, fingerprints, pageVersion, completedBy, completedRunId, trust}`; trust restricted to `draft|reviewed|published|conflict|stale`.
- [x] Add: package manifest with `test` script bound to the `wiki-test` command; no build step.
- [x] Proof: `node --test tools/wiki-gen/tests/*.test.mjs` covers valid schemas, each rejection class, and state round-trip; run and record exit code.

Exit Criteria:

- [x] Schema accepts the design's artifact shape and rejects duplicate/escaping paths, unknown trust states, and missing required fields.
- [x] `docs/context/codebase-map.md` entry added for the new package, or "No owner-doc update required" recorded with rationale.
- [x] `docs/logs/` touched only if a decision-bearing adjustment occurred; routine schema landing needs no filler entry.

## Phase 2 — Gate fixture and deterministic checker

Targets: `tools/wiki-gen/lib/check.mjs`, `tools/wiki-gen/cli.mjs`, `tools/wiki-gen/tests/fixtures/`
Skill: none

- [x] Add: fixture wiki under `tools/wiki-gen/tests/fixtures/` with injected defects — broken relative link, unpaired Mermaid fence, out-of-range line anchor, ghost page listed in PLAN but absent, content page without Sources, compileKey drift, and a previously written page file deleted after state capture.
- [x] Add: `check` CLI that loads schema + state, walks the fixture, emits stable finding codes, prints an ordered rework queue, and exits 2 when any error finding exists; warnings never exit 2.
- [x] Add: `wiki-gen` CLI dispatch exposing `check --wiki <dir>`; no `generate`/`publish` verbs in this slice.
- [x] Proof: fixture test asserts every injected defect maps to its expected finding code and that the rework queue is ordered by page then stable key.

Exit Criteria:

- [x] Every injected defect is detected with a stable code; no false positive on the clean control page.
- [x] Exit code is 2 for error findings and 0 for the clean fixture; no model call occurs.
- [x] No owner-doc update required: behavior matches `docs/design/wiki-generation-design.md` §Gate.

## Phase 3 — Documentation and structural alignment

Targets: `docs/context/codebase-map.md`, `docs/roadmaps/wiki-generation-roadmap.md` (read only)
Skill: none

- [x] Decision: confirm the new package's entry points and test location are the only codebase-map additions; record rationale if no change is needed.
- [x] Fix: repair any broken local reference reported by the doc checker that is caused by this plan's new paths.
- [x] Proof: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` exit 0.

Exit Criteria:

- [x] Doc checks pass with no placeholder command.
- [x] Roadmap checkbox remains untouched; WI1 ticks only after closure audit.

## Phase 4 — Full verification and handoff

Targets: whole slice
Skill: none

- [x] Proof: run `node --test tools/wiki-gen/tests/*.test.mjs` (full package suite) and record pass count and exit code.
- [x] Proof: run `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` and record exit codes.
- [x] Proof: confirm frozen golden fixture unchanged with `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.

Exit Criteria:

- [x] All three verification lines recorded in `## Verification` with real exit codes.
- [x] No unchecked in-scope item remains; deferred items below carry a successor.

## Draft Review Record

- dispatch review #review-20261128-103000-2026-11-28-1000-wi1-wiki-contract-gate-plan-1-a1b2c3d4 to ses_dde021102ffeJAZUPxDm3330um
- 2026-11-28：iteration 1，共识 pass #review-20261128-103000-2026-11-28-1000-wi1-wiki-contract-gate-plan-1-a1b2c3d4

## Verification

- pass wiki-test 20261128-103000 exit=0
- pass doc-check 20261128-103000 exit=0
- pass golden-diff 20261128-103000 exit=0

## Closure

- dispatch audit #audit-20261128-103000-2026-11-28-1000-wi1-wiki-contract-gate-plan-1-b4c5d6e7 to ses_dddfac17effePrmQnEsCxRtRxS
- accepted #audit-20261128-103000-2026-11-28-1000-wi1-wiki-contract-gate-plan-1-b4c5d6e7: WI1 closure audit PASS — 15/15 wiki-gen tests exit=0; doc-check (references+timeliness) exit=0; golden-legacy git diff exit=0; gate emits WG001-WG007, rework queue page/key sorted, defective exit=2 / clean exit=0, zero model calls

## Execution

- Executor: ses_dde005649ffeWDqrm8PpUTbNbr

## Deferred But Adjudicated

### Generation, publication and canonical surfaces

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI1 closes on artifact contract plus deterministic gate only; generation and publication are separate work items with independent closure criteria.
- Successor Required: `yes` — WI3, WI4, WI5, WI6 in `docs/roadmaps/wiki-generation-roadmap.md`.
