---
status: active
mission: kms-improvement
work-item: M4-WI16
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Thin Store Seam

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI16).
> Owner: `docs/architecture/knowledge-query.md` §Index Projection / Migration Path.
> Conditional item. Start ruling: the active host objective "执行kms-improvement-roadmap.md直到彻底完成" directs executing every work item, so WI16 executes its interface-only slice now; a second backend adapter is still created only when a subdomain actually needs one (non-goal).

## Current Baseline

- `src/store.ts` exports `Store` as a concrete class wrapping `node:sqlite`; callers across `http.ts`, `search.ts`, `deepsearch/*`, `index.ts`, `vecpack.ts` reach `store.db` directly.
- WI1 added `ServiceState.storeFor(libraryId)` as the library→index binding seam; no second backend exists.
- Design §7 requires zero behavior change and a grep gate that can show direct-DB call sites.

## Goals

Extract a language-neutral `Store` interface from the current implementation with zero behavior change, and add a grep gate that inventories direct `.db` call sites outside the adapter so a future second backend has a measurable migration target.

## Non-Goals

- No second storage adapter (no subdomain needs one today), no SQL rewrite, no behavior change, no golden fixture change.
- The seam must not gate earlier work items; all WI1–WI15 verification stays green.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/store.test.ts' 'tests/http.test.ts' 'tests/rpc.test.ts' 'tests/library.test.ts'` (scoped).
- Logged baseline assertion (not a verify key): `pnpm -C tools/knowledge-query test` (exactly the one pre-existing golden failure); `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.

## Phase 1 — Interface Extraction

Targets: `tools/knowledge-query/src/store.ts`, `tools/knowledge-query/src/types.ts`
Skill: none

- [x] Derive the **full** consumed surface first by grepping all call sites (`state.store.*`, `storeFor(...).*`, `store.db.*` across `src/`, `index.ts`, `backfill-embeddings.ts`, `vecpack.ts`, `tests/`). Known methods that must not be omitted include `vectorCount`, `pendingEmbedCount`, `distinctDims`, `exec`, `dropDocsByPrefix`, `docChunkCount`, embedding-pin/cache helpers, and `transaction`. Declare `StorePort` as a complete structural mirror of `Store` (including the `db` escape hatch marked deprecated — note it is not write-protected by `readonly`). `Store implements StorePort`; no method body changes.
- [x] Export `StorePort` from `src/store.ts` and re-export from `src/types.ts` for future adapters. **Do not narrow `ServiceState.store` or `storeFor()` to `StorePort`** — callers typed to `Store` would fail typecheck; keep them as `Store` and add a typecheck-only assertion in `tests/store.test.ts` that `Store` satisfies `StorePort` (compile-time proof, zero behavior change).
- [x] Exit: typecheck passes; `tests/store.test.ts` and `tests/http.test.ts` remain green with no behavior change.

## Phase 2 — Grep Gate

Targets: `tools/knowledge-query/scripts/check-store-seam.mjs` (new), `tools/knowledge-query/package.json`
Skill: none

- [x] Add a deterministic script that lists every direct `.db.prepare`/`.db.exec` call site outside `src/store.ts`, grouped by file, and persists a baseline at `scripts/baselines/store-seam-baseline.json` (pattern from `check-any-baseline.mjs`). A second adapter is "configured" when any registry library has `storage.provider !== 'filesystem'`; the script fails only in that case when direct call sites remain above the baseline. With one backend today it reports the inventory without failing.
- [x] Wire an opt-in npm script `check:store-seam`; do not add it to `check` (must not gate earlier work).
- [x] Exit: script runs and reports the current call-site inventory; no source behavior change.

## Phase 3 — Documentation And Verification

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] Record the seam and gate in the owner doc in present tense; append the log entry.
- [x] Run all four verify commands and record exit codes.
- [x] Exit: all four exit 0; full suite retains exactly the pre-existing golden failure.

## Execution

- Executor: ses_de359c350ffef5Z23C9ExI3BHv

## Draft Review Record

First independent draft review (reviewer `ses_de36480fdffeApDETvxxZla9lW`) rejected the initial draft for an incomplete `StorePort` that would fail typecheck, a start condition contradicting design §7, an `http.test.ts` coverage gap, and an undefined second-adapter/gate condition. All four findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi16-draft-1-c9d0e1f2 to ses_de36480fdffeApDETvxxZla9lW
- 2026-11-27：iteration 1，共识 pass #review-wi16-draft-1-c9d0e1f2

## Verification

- pass test 2026-11-27-p9-scoped exit=0
- pass typecheck 2026-11-27-p9-typecheck exit=0
- pass doc-refs 2026-11-27-p9-docrefs exit=0
- pass doc-timeliness 2026-11-27-p9-doctime exit=0

## Closure

- dispatch audit #audit-wi16-closure-1-f2a3b4c5 to ses_de3538e47ffexXW0hYAPMSl4j3
- accepted #audit-wi16-closure-1-f2a3b4c5: accepted — ownership=whole-files
