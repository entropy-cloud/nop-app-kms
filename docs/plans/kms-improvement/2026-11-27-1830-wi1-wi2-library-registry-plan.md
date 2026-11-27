---
status: active
mission: kms-improvement
work-item: M0-WI1
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Library Registry And Library-Scoped Operations

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI1 and WI2).
> Owners: `docs/architecture/knowledge-query.md` §Library Registry (WI1); `docs/architecture/api-response-conventions.md` (WI2).
> Design: `docs/design/kms-improvement-design.md` §1.

## Current Baseline

- `tools/knowledge-query` has no library concept: `ServiceState` holds one `Store` at `index-data/kb.sqlite`, `parseSearchRequest` has no `library` field, and `http.ts:777` sets `library: hit.doc` as a placeholder alias.
- Canonical `/r/` RPC dispatch is a linear if-chain in `serveRpc` (`src/http.ts:803`); `__libraries` is registered in the owner doc but not implemented.
- `tests/golden.test.ts` has a pre-existing unrelated failure (glossary fixture 17 vs baseline 1); it must stay the only failure. Legacy `/search` bytes and `tests/fixtures/golden-legacy.json` are frozen.

## Goals

- WI1: versioned YAML library registry (`id/name/storage/layout/profile/access/index`) with per-library index binding `index-data/<library>/kb.sqlite`, and `KnowledgeQueryApi__libraries`.
- WI2: canonical operations accept `library`; omitted/forged library cannot widen into another library's index. `__libraries` and `__route` are exempt from the argument.

## Non-Goals

- No new storage backend, no cross-library federation, no visibility policy enforcement (WI8), no routing (WI7).
- No change to legacy routes, golden fixtures, or the glossary fixture that causes the pre-existing failure.
- No index mutation via canonical RPC (`__reindex` keeps refusing).

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/rpc.test.ts' 'tests/library.test.ts' 'tests/scopes.test.ts' 'tests/security.test.ts' 'tests/http.test.ts' 'tests/config.test.ts'` (scoped: excludes the pre-existing golden failure).
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.
- Full-suite golden assertion (recorded in the log, not a `verify` key because of the known baseline failure) = `pnpm -C tools/knowledge-query test` → must report exactly 1 failure (`golden.test.ts` glossary fixture), no others.
- Golden fixture identity = `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.

## Phase 1 — Library Registry Module And Config Binding

Targets: `tools/knowledge-query/src/library.ts` (new), `tools/knowledge-query/src/types.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/libraries.yaml` (new example registry)
Skill: none

- [x] Add `LibraryRecord`/`LibraryRegistry` types (`id`, `name`, `description`, `storage{provider,location}`, `layout`, `profile`, `access{default,readers?,departments?}`, `index{path,build?}`) and a `LibraryConfig` config key (optional path to a YAML registry).
- [x] Implement `loadRegistry(config, root, packageRoot)`: read `config.libraries` YAML when present; otherwise synthesize a built-in single-library registry whose `default` library binds `storage.location` to `config.corpus` and `index.path` to `config.index.root/kb.sqlite`. Validate ids (safe path segment: no `/`, `..`, empty) and duplicate ids fail fast.
- [x] Implement `findLibrary(registry,id)`, `visibleLibraries(registry, identity?, scopes?)`, `indexPathFor(registry,id,packageRoot)`, and `resolveLibraryArg(registry, libraryArg)` that returns the default library when the argument is absent and throws a typed `LibraryError` with code `nop.err.kq.search.invalid-parameter` for an unknown id.
- [x] Add a versioned `libraries.yaml` example with one `default` library; no behavior change when it is absent. Document the deliberate default-library path exception explicitly: the built-in default library binds `config.index.root/kb.sqlite` (today `index-data/kb.sqlite`) to preserve the frozen index contract, while every named library binds `index-data/<library>/kb.sqlite`; the owner doc's `index-data/<library>/kb.sqlite` rule applies to named libraries.
- [x] Exit: `pnpm -C tools/knowledge-query run typecheck` passes; `tests/config.test.ts` proves config with no `libraries` key still validates.

## Phase 2 — Per-Library Store Binding And `__libraries`

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/tests/library.test.ts` (new)
Skill: none

- [x] Extend `ServiceState` with `registry: LibraryRegistry` and a lazy `storeFor(libraryId)` cache: default library returns the existing `state.store`; a named library opens `openReadOnly(indexPathFor(...))` once, caches it, and closes it at shutdown. Missing index for a named library yields `indexNotReady`, never the default store.
- [x] Implement `KnowledgeQueryApi__libraries` in `serveRpc`: returns `{default, libraries:[{id,name,description,profile,access,indexReady}]}` filtered by `visibleLibraries` for the authenticated identity; `@selection` projects it like any other operation.
- [x] Add `libraries` to `requiredRpcScope` with scope `search`.
- [x] Define `LibraryError` as a `RpcError` subclass (or add an explicit catch in `serveRpc`) so an unknown library id maps to `nop.err.kq.search.invalid-parameter` with `param=library` (HTTP 400) instead of falling through to `nop.err.kq.internal` (HTTP 500). The existing catch block handles only `RpcError`/`FilterError`; extend it deliberately and test the mapping.
- [x] Add tests: default config yields exactly one `default` library; named library with no index returns `503 index-not-ready`; `@selection=libraries{id,name}` projects correctly; unknown selection field still fails; unknown library id returns 400 with the nop code.
- [x] Exit: scoped tests pass; legacy `/search` bytes unchanged.

## Phase 3 — Library-Scoped Canonical Operations

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/deepsearch/engine.ts`, `tools/knowledge-query/tests/rpc.test.ts`
Skill: none

- [x] `parseSearchRequest(query, body, config, registry?)` accepts `library`; resolve it through `resolveLibraryArg`. Scope ONLY the operations that exist today and touch the store: `__search`, `__readChapter`, `__stats`, `__evaluate`, `__deepsearch`, `__synthesize`. Planned operations (`__claims`, `__lineage`, `__compileStatus`, `__events`, `__cost`, `__route`) are scoped when their own work items land; `__graph*`/`__domain` keep their global config artifacts in this plan (per-library graph/domain paths are WI14/WI15 scope).
- [x] Thread the selected store end-to-end, not just into `search()`: `rpcHydrateHit(state, hit, store, libraryId)` must read `store.db` instead of `state.store.db` (currently `http.ts:752,761`); `runDeepsearch` / `src/deepsearch/engine.ts` must receive the selected store rather than reaching `state.store`; `__evaluate` and `__synthesize` pass the same store to search and hydration.
- [x] Key `rpcDocDirCache` by `libraryId|corpus|doc` (currently `http.ts:711,718` keys only `corpus|doc`); `rpcDocDir`/`rpcChapterText` resolve the corpus root of the selected library (default keeps `resolveCorpus`). A chapter request naming library A can never read library B's workdir, even when doc targets are identical.
- [x] Reject a request whose `library` names a registered library whose index is absent with `nop.err.kq.index.not-ready`; unknown ids use the `LibraryError` mapping from Phase 2.
- [x] Keep `__libraries` and `__route` exempt from `library`; every implemented store-touching operation must be library-scoped (the `library` field is optional and defaults to the single library for backward compatibility, but a forged/wrong id cannot widen scope).
- [x] Exit: scoped tests pass; full suite has exactly the pre-existing golden failure.

## Phase 4 — Scope Isolation Fixture And Golden Non-Regression

Targets: `tools/knowledge-query/tests/rpc.test.ts`, `tools/knowledge-query/tests/fixtures/libraries-two.yaml` (new)
Skill: none

- [x] Build a two-library fixture: two temp corpora, two separate indexes (`index-data/lib-a/kb.sqlite`, `index-data/lib-b/kb.sqlite`), a registry YAML naming both, and a default library bound to lib-a.
- [x] Prove isolation: search with `library=lib-a` returns only lib-a docs; `library=lib-b` only lib-b docs (including hydration from the correct store and identical doc targets); omitted library returns the default library only. Identity-based allow/deny is explicitly deferred to WI8 — this plan proves only that a library argument cannot widen into another index.
- [x] Prove that a request naming library=lib-b cannot retrieve lib-a chunks even when the doc target text is identical, and that the default store is never used as a fallback for a missing named index.
- [x] Run `node tools/check-doc-references.mjs` and confirm no new broken local paths; run `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- [x] Exit: isolation tests pass; `git diff --exit-code` on the golden fixture exits 0; full suite `pnpm -C tools/knowledge-query test` reports exactly the one pre-existing golden failure and no others.

## Phase 5 — Owner Doc Updates And Final Verification

Targets: `docs/architecture/knowledge-query.md`, `docs/architecture/api-response-conventions.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] Update the operation table: `__libraries` is implemented (not planned); document its DTO and scope; keep the "seven planned operations" wording accurate by adjusting the count only after the last planned op lands — for now describe `__libraries` as delivered and the remaining six as planned.
- [x] Record the per-library index binding and `storeFor` seam in `knowledge-query.md` in present tense; no dated history sections.
- [x] Append a log entry with the delivered work-item ids and scoped verification results.
- [x] Run all four verify commands; record exit codes.
- [x] Exit: all four verify commands exit 0; no new doc-reference or timeliness findings.

## Execution

- Executor: ses_de36ddd60ffewXRs4QRmeNqGGq

## Draft Review Record

First independent draft review (reviewer `ses_de3743c9fffeZaliSOiGhUpmf1`) rejected the initial draft for: unscoped planned operations, hydration/cache/deepsearch store leakage, an unmapped `LibraryError`, an ambiguous WI8 assertion, an undocumented default-index-path exception, and missing golden-identity commands. All seven findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi12-draft-1-a1b2c3d4 to ses_de3743c9fffeZaliSOiGhUpmf1
- 2026-11-27：iteration 1，共识 pass #review-wi12-draft-1-a1b2c3d4

## Verification

- pass test 2026-11-27-p1-scoped exit=0
- pass typecheck 2026-11-27-p1-typecheck exit=0
- pass doc-refs 2026-11-27-p1-docrefs exit=0
- pass doc-timeliness 2026-11-27-p1-doctime exit=0

## Closure

- dispatch audit #audit-wi12-closure-1-e1f2a3b4 to ses_de35d443cffe6BaXvZLTd8yMGg
- accepted #audit-wi12-closure-1-e1f2a3b4: accepted — ownership=whole-files
