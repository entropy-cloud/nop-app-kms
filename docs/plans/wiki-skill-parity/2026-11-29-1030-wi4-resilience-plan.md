---
status: active
mission: wiki-skill-parity
work-item: M2-WI4
verify: [wiki-test, doc-check]
---

# 2026-11-29-1030-wi4-resilience-plan WI4 bounded retry, cost caps, concurrency and lint

> Source: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md` §2–5, `docs/roadmaps/wiki-skill-parity-roadmap.md`
> Related: plan WI3, `tools/wiki-gen/lib/{llm-provider,gate,check}.mjs`

## Current Baseline

- `llm-provider.mjs` has stable `LLM_*` error codes but zero retry or fallback.
- `cli.mjs` records cost via `telemetry.mjs` but has no `--max-pages` / `--max-tokens` cap and no concurrency control; page generation is strictly sequential.
- `check` / gate validate structure, anchors and density; there is no Karpathy-style lint for orphan pages, missing cross-references, unanchored concepts or contradictory claims.

## Goals

- Retry only transient provider failures (`LLM_TIMEOUT`, `LLM_CONN`) at most twice, with a stable final code; never retry a gate finding.
- Enforce `--max-pages` and `--max-tokens` by writing a workitem and stopping, without changing gate exit semantics.
- Support bounded page concurrency with deterministic input-order apply so state stays byte-stable.
- Add a `lint` verb emitting warnings only; warnings never escalate to errors.

## Non-Goals

- No change to evidence contract, trust states, publish authority or canonical/MCP surface.
- No live endpoint call; retries use mock fetch in tests.
- No new external dependency.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`
- Skill Selection Basis: `Skill: none` — resilience and CLI work.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- Mock fetch sequences simulate transient failures and success.

## Phase 1 — Bounded transient retry

Targets: `tools/wiki-gen/lib/llm-provider.mjs`
Skill: none

- [x] Add: retry wrapper for `LLM_TIMEOUT` / `LLM_CONN` only, max 2 attempts with stable final code and no retry for `LLM_JSON`/`LLM_PROTOCOL`.
- [x] Add: retry telemetry row without changing cost-ledger contract.
- [x] Proof: mock fetch sequences for fail-once, fail-twice and non-retryable errors.

Exit Criteria:

- [x] A gate finding is never retried; `node --test tools/wiki-gen/tests/*.test.mjs` passes.

## Phase 2 — Cost caps and bounded concurrency

Targets: `tools/wiki-gen/cli.mjs`, `lib/finish.mjs`
Skill: none

- [x] Add: `--max-pages` / `--max-tokens` on `generate`; exceeding a cap writes an ordered workitem and exits 2 without mutating drafts.
- [x] Add: `--concurrency N` (default 1, capped) for page generation; results applied in input order for byte-stable state.
- [x] Proof: cap-trigger fixture and concurrency byte-equivalence with sequential output.

Exit Criteria:

- [x] Caps never turn a failing gate green; `node --test tools/wiki-gen/tests/*.test.mjs` passes.

## Phase 3 — Lint verb and skill alignment

Targets: `tools/wiki-gen/lib/lint.mjs`, `cli.mjs`, `.agents/skills/nop-wiki/SKILL.md`, `tests/skill.test.mjs`, `docs/context/codebase-map.md`
Skill: none

- [x] Add: `lint --wiki <dir>` reporting orphan pages, missing cross-references, unanchored concepts and contradictory claims as warnings only; stable `LINT*` codes included in `--json`.
- [x] Add: skill step for `lint` and cap/retry semantics; update required-verb test and owner docs.
- [x] Proof: run `wiki-test` and `doc-check`; record exit codes.

Exit Criteria:

- [x] Lint warnings cannot escalate to gate errors; roadmap WI4 untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-103000-2026-11-29-1030-wi4-resilience-plan-1-a7b8c9d0 to ses_ddb4c7c55ffe1w2iftMyuizeyK

- 2026-11-29：iteration 1，共识 pass #review-20261129-103000-2026-11-29-1030-wi4-resilience-plan-1-a7b8c9d0

## Verification

- pass wiki-test 20261129-103000 exit=0
- pass doc-check 20261129-103000 exit=0

## Closure

- dispatch audit #audit-20261129-103000-2026-11-29-1030-wi4-resilience-plan-1-b8c9d0e1 to ses_ddb3f791cffeR7uQTYwFx48dPr

- accepted #audit-20261129-103000-2026-11-29-1030-wi4-resilience-plan-1-b8c9d0e1: WI4 closure audit PASS — 149 tests pass / 0 fail (`node --test tools/wiki-gen/tests/*.test.mjs` exit=0); `doc-references` + `doc-timeliness` exit=0; transient-only retry (2 attempts, stable final code, unchanged cost row), cap workitem/exit-2/no draft writes, bounded input-order concurrency byte-equal to sequential, warnings-only LINT* codes, and skill/design/codebase-map/required-verb test alignment verified; WI4 roadmap checkbox still unchecked

## Execution

- Executor: ses_ddb4b13a9ffe5gIj3XOKcLCqdS

## Deferred But Adjudicated

### Empirical benchmark

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI4 closes capability gaps; measured verdict is WI5.
- Successor Required: `yes` — WI5.
