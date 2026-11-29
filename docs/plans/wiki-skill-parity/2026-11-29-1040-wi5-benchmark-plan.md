---
status: active
mission: wiki-skill-parity
work-item: M3-WI5
verify: [wiki-test, bench-test, doc-check]
---

# 2026-11-29-1040-wi5-benchmark-plan WI5 measured superiority verdict

> Source: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md`, `docs/roadmaps/wiki-skill-parity-roadmap.md`
> Related: plans WI1–WI4

## Current Baseline

- The comparison report lists ten dimensions where openwiki currently leads or we lead, but its verdict is qualitative.
- openwiki's checkout has no `node_modules` and needs live model providers; a live head-to-head run is not available locally.
- Our CLI now has the verbs and state needed to execute real end-to-end scenarios with deterministic/mock providers.

## Goals

- Land `tools/wiki-gen/bench.mjs` that codifies openwiki's observable capabilities from source (with file:line citations) and **actually runs** our CLI through ten scenarios.
- Produce a falsifiable scorecard: each dimension has a measurable predicate, a real command result, and a PASS/FAIL against the codified baseline.
- Write a measured verdict report under `docs/analysis/` stating exactly where we surpass openwiki, where we merely tie, and the remaining limitations.

## Non-Goals

- No claim of a live openwiki execution; no network install of openwiki dependencies; no model endpoint probe.
- No product behavior change; no new dependency.

## Task Route

- Type: `verification or audit work`
- Owner Docs: `docs/analysis/`
- Skill Selection Basis: `Skill: none` — harness construction and measured reporting.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `bench-test`: `node tools/wiki-gen/bench.mjs --out docs/analysis/...` (exact output path bound in the report).
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- Fixtures: generated synthetic corpus/repo under `tools/wiki-gen/tests/fixtures/bench/`.

## Phase 1 — Capability baseline codification

Targets: `tools/wiki-gen/bench.mjs` (baseline table)
Skill: none

- [x] Add: ten-dimension baseline table with openwiki fact + file:line citation (planning, page ownership, claim decisions, verification/fidelity, finalization, failure handling, resumability, cost controls, agent ergonomics, Java contract).
- [x] Add: explicit `surpass | tie | lose` predicate per dimension; no predicate may depend on subjective judgment.
- [x] Proof: test asserts every baseline row has a citation and a predicate.

Exit Criteria:

- [x] Baseline is auditable by reading the cited openwiki source.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes.

## Phase 2 — Executable scenarios

Targets: `tools/wiki-gen/bench.mjs`, `tools/wiki-gen/tests/fixtures/bench/`
Skill: none

- [x] Add: scenarios that invoke our CLI for end-to-end drive, review transition, crash resume, claim stability after revision, transient retry, cap enforcement, JSON output, lint warnings, evidence mutation detection and status projection.
- [x] Add: each scenario records command, exit code and measured values (e.g. pages regenerated on resume, claims with unchanged keys, retry count, cap workitem path).
- [x] Proof: run the harness and require every scenario to complete with a real exit code; failures are reported, not suppressed.

Exit Criteria:

- [x] No PASS is written without an executed command and exit code.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes.

## Phase 3 — Verdict report

Targets: `docs/analysis/` measured report, `docs/analysis/README.md`, `docs/logs/`
Skill: none

- [x] Add: report with the ten-dimension scorecard, measured values, command transcript summary, and explicit limitations (no live openwiki run).
- [x] Add: index entry and daily log decision record.
- [x] Proof: run `wiki-test`, `bench-test`, `doc-check` and record exit codes.

Exit Criteria:

- [x] Verdict is falsifiable: every claim cites a scenario result and an openwiki source fact.
- [x] Roadmap WI5 untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-104000-2026-11-29-1040-wi5-benchmark-plan-1-c9d0e1f2 to ses_ddb3ddd2bffeDuuXkMnabxc9sO
- 2026-11-29：iteration 1，共识 pass #review-20261129-104000-2026-11-29-1040-wi5-benchmark-plan-1-c9d0e1f2

## Verification

- pass wiki-test 20261129-104000 exit=0
- pass bench-test 20261129-104000 exit=0
- pass doc-check 20261129-104000 exit=0

## Closure

- dispatch audit #audit-20261129-104000-2026-11-29-1040-wi5-benchmark-plan-1-d0e1f2a3 to ses_ddb31b046ffepWiI3EhayOcuIt
- accepted #audit-20261129-104000-2026-11-29-1040-wi5-benchmark-plan-1-d0e1f2a3: WI5 closure audit PASS — wiki-test 155/155 exit=0; bench 10/10 scenarios PASS exit=0, scorecard surpass 3 / tie 7 / lose 0 with real CLI exit codes 0/2 recorded; bench re-run byte-identical + doc-references/doc-timeliness exit=0/0; 10 baseline rows each with real openwiki file:line citation + objective predicate, no-live-openwiki-run limitation stated, verdict consistent with scorecard, report/index/log aligned, no product behavior change or new deps, 15/15 checkboxes ticked with 3 verification lines, executor distinct from reviewer/auditor; roadmap WI5 still unchecked

## Execution

- Executor: ses_ddb3c8bf7ffeLLJgVmu6qgwdk8

## Deferred But Adjudicated

### Live head-to-head run

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: openwiki needs installed deps and live model providers; local environment has neither, and provisioning is operator-owned `ask first`.
- Successor Required: `no` — reopen only if an operator supplies credentials and approval.
