---
status: active
mission: wiki-skill-parity
work-item: M1-WI2
verify: [wiki-test, doc-check]
---

# 2026-11-29-1010-wi2-page-queue-plan WI2 per-page durable queue and resume

> Source: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md` §2, `docs/roadmaps/wiki-skill-parity-roadmap.md`
> Related: plan WI1, `tools/wiki-gen/lib/finish.mjs`

## Current Baseline

- `runFinish` writes every draft in one loop and `cacheHit` is all-or-nothing over the page set (`tools/wiki-gen/lib/finish.mjs:129-141,159-206`).
- `wiki-state.yaml` already carries one record per page with `fingerprint`, `pageVersion`, `completedBy`, `completedRunId`, `trust` (`lib/schema.mjs:72-102`).
- openwiki's resume uses `.run.json` (ordered PageJob[]) plus `.page-manifest.json` (per-page fingerprint/gitHead/pageVersion) (`~/ai/openwiki/src/generation/{run-state,page-manifest}.ts`).

## Goals

- Add a durable per-page queue under `<wiki>/meta/run.json` with ordered jobs, status and per-page baselines; generation advances one page at a time.
- Expose `next-page`, `submit-page`, `resume` and `finish` so a host/agent can drive the loop, with snapshot/restore on failed pages.
- Replace all-or-nothing cache with per-page cache decisions; an interrupted run resumes only unfinished pages.
- Prove crash recovery with an injected interruption fixture.

## Non-Goals

- No planner change, no claim-id change, no LLM retry/cap work (WI3/WI4).
- No change to `PLAN.yaml` schema or trust states; no new dependency.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`
- Skill Selection Basis: `Skill: none` — state machine work.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- Crash fixture simulates interruption after page N, then resumes.

## Phase 1 — Queue state module

Targets: `tools/wiki-gen/lib/queue.mjs`
Skill: none

- [x] Add: `createRunQueue(wikiDir, plan, state, runId)` writing `<wiki>/meta/run.json` with ordered jobs `{path, status, baseline{inputHash,pageVersion,completedRunId}, attempts[]}`; atomic writes only.
- [x] Add: `nextPage(wikiDir)` returning the next pending job and marking it `active`; `submitPage(wikiDir, path, result)` advancing to `done` or recording `failed` with snapshot/restore.
- [x] Add: `finishRun(wikiDir)` validating no active/failed page remains before completion.
- [x] Proof: tests cover ordering, duplicate submit, unsafe key refusal and byte-stable queue state.

Exit Criteria:

- [x] The queue is the single homes for run progress; no parallel ledger.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — Per-page generation and resume

Targets: `tools/wiki-gen/lib/finish.mjs`, `tools/wiki-gen/cli.mjs`
Skill: none

- [x] Fix: replace all-or-nothing `cacheHit` with per-page fingerprint comparison; completed pages with intact artifacts are skipped, unfinished pages regenerated.
- [x] Add: CLI verbs `next-page`, `submit-page`, `resume`, `finish` while keeping `plan`/`generate`/`check`/`verify-evidence`/`review`/`publish` behavior.
- [x] Add: crash fixture — interrupt after page 1, resume, assert only remaining pages regenerated and final state matches a clean run.
- [x] Proof: `node --test tools/wiki-gen/tests/*.test.mjs` passes the crash/resume suite.

Exit Criteria:

- [x] Interrupted runs resume without regenerating completed pages.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — Skill and documentation

Targets: `.agents/skills/nop-wiki/SKILL.md`, `tests/skill.test.mjs`, `docs/context/codebase-map.md`, `docs/design/wiki-generation-design.md`
Skill: none

- [x] Add: queue verbs to the skill with the host loop and stop conditions; update required-verb test.
- [x] Add: owner doc and codebase-map entries; record that run state lives in one file.
- [x] Proof: run `wiki-test` and `doc-check`; record exit codes.

Exit Criteria:

- [x] Skill now supports durable page-by-page generation; roadmap WI2 untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-101000-2026-11-29-1010-wi2-page-queue-plan-1-c3d4e5f6 to ses_ddb6b049fffeol6cEfbMt1T0Jd
- 2026-11-29：iteration 1，共识 pass #review-20261129-101000-2026-11-29-1010-wi2-page-queue-plan-1-c3d4e5f6

## Verification

- pass wiki-test 20261129-101000 exit=0
- pass doc-check 20261129-101000 exit=0

## Closure

- dispatch audit #audit-20261129-101000-2026-11-29-1010-wi2-page-queue-plan-1-d4e5f6a7 to ses_ddb5d0199ffemAy0sWdlr0593n
- accepted #audit-20261129-101000-2026-11-29-1010-wi2-page-queue-plan-1-d4e5f6a7: WI2 closure audit PASS — 123/123 tests exit=0; doc-references+doc-timeliness exit=0; byte-stable atomic queue/snapshots, per-page cache, crash-resume byte-equal, additive CLI verbs, skill/verbs aligned, executor/reviewer/auditor distinct, WI2 roadmap unchecked

## Execution

- Executor: ses_ddb697a99ffesg0eESRHPbCy7C

## Deferred But Adjudicated

### Semantic planner and claims

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI2 delivers durability; taxonomy and claim stability are WI3.
- Successor Required: `yes` — WI3.
