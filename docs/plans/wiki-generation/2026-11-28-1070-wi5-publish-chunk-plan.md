---
status: active
mission: wiki-generation
work-item: M1-WI5
verify: [wiki-test, kq-wiki-test, doc-check, golden]
---

# 2026-11-28-1070-wi5-publish-chunk-plan WI5 publish, trust states and opt-in wiki chunk kind

> Source: `docs/design/wiki-generation-design.md` §Artifact Layout, §Generation Pipeline G5
> Related: `docs/roadmaps/wiki-generation-roadmap.md`, plans WI4

## Current Baseline

- `tools/wiki-gen` writes drafts into `under_review/`; no publication step or human delta merge exists.
- `tools/knowledge-query/src/kinds.ts` is the single source for chunk kinds (`text`, `image-text`, `structure`, `table-row`, `question-view`, `claim`); config validation and the `/search` whitelist import it. The `claim` kind is opt-in per library and byte-invisible when disabled.
- No `wiki` chunk kind exists; generated pages cannot be consumed by the query service.

## Goals

- Land a `publish` step that promotes reviewed drafts into `pages/`, merges `overrides/` deltas without editing generated files, atomically advances trust to `published`, and records lineage in `wiki-state.yaml`.
- Add an opt-in `wiki` chunk kind to the query service through the existing single-source kind registry, leaving default output byte-identical when the feature is disabled.
- Expose `wiki-gen publish --wiki <dir> --library <id>` with fixture-backed tests and scoped query-side verification.

## Non-Goals

- No canonical operations, MCP tools, console review surface or generation telemetry (WI6).
- No change to generation logic, no new external dependency, no Java stub.
- No claim that scoped query tests are a full green suite; the pre-existing golden glossary mismatch is out of scope.

## Task Route

- Type: `cross-package integration`
- Owner Docs: `docs/design/wiki-generation-design.md`, `docs/architecture/knowledge-query.md`
- Skill Selection Basis: `Skill: none` — contract-preserving integration through existing kind registry and opt-in flag.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25; Node builtins for wiki-gen; existing TypeScript type-stripping for knowledge-query.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `kq-wiki-test`: scoped `node --test tools/knowledge-query/tests/console.test.ts tools/knowledge-query/tests/claims.test.ts` (labeled scoped, not full suite).
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- `golden`: `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- The opt-in flag sits in library config (`features.wiki`); default absent means disabled.

## Phase 1 — Publication and human delta merge

Targets: `tools/wiki-gen/lib/publish.mjs`
Skill: none

- [x] Add: `publishWiki(dir)` promoting only `reviewed` drafts from `under_review/` into `pages/`, merging `overrides/*.md` deltas without modifying generated page bytes, and atomically advancing trust to `published`.
- [x] Add: refusal to publish when gate errors, stale claims without rulings, or unresolved evidence remain; emit an ordered reason list.
- [x] Add: lineage entries in `wiki-state.yaml` (page path, source kernel, compile key, publish run id) using the WI1 atomic writer.
- [x] Proof: tests cover happy promotion, delta merge, blocked publish, and state round-trip.

Exit Criteria:

- [x] No generated page is hand-edited; overrides are merged only at publish.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — Opt-in wiki chunk kind

Targets: `tools/knowledge-query/src/kinds.ts`, `tools/knowledge-query/src/chunk.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/tests/`
Skill: none

- [x] Add: `wiki` to `CHUNK_KINDS` so the `/search` whitelist and config validation accept it through the single source.
- [x] Add: chunk emission for published wiki pages guarded by `features.wiki` per library; hydrate `chapterFile` only from resolvable evidence, skip pages otherwise.
- [x] Add: scoped test proving disabled feature produces byte-identical chunks and enabled feature emits well-formed wiki chunks with provenance fields.
- [x] Proof: run the scoped query tests and the golden diff; record exit codes.

Exit Criteria:

- [x] Default behavior is unchanged; golden fixture untouched.
- [x] Scoped query tests pass; full-suite status is not claimed.

## Phase 3 — CLI, fixtures and structural alignment

Targets: `tools/wiki-gen/cli.mjs`, `tools/wiki-gen/tests/fixtures/publish/`, `docs/context/codebase-map.md`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: `publish --wiki <dir> --library <id>` keeping `check`, `verify-evidence`, `plan`, `generate` unchanged.
- [x] Add: fixtures with reviewed drafts, overrides, and blocked cases; tests assert CLI exit codes and published state.
- [x] Decision: update `codebase-map.md` and the owner doc's chunk-kind inventory; record rationale if a file needs no change.
  - `config.ts` needed no edit: it validates kinds through `CHUNK_KINDS`. Feature-key validation lives in `src/library.ts`; index-time flag plumbing lives in `index.ts`.
- [x] Proof: run `wiki-test`, `kq-wiki-test`, `doc-check`, `golden` and record exit codes.

Exit Criteria:

- [x] Published pages are the only source of wiki chunks; drafts never enter the index.
- [x] Doc checks pass; roadmap checkbox untouched.

## Draft Review Record

- dispatch review #review-20261128-107000-2026-11-28-1070-wi5-publish-chunk-plan-1-c7d8e9f0 to ses_ddd730ccfffe254hyNDlZnzqEt

- 2026-11-28：iteration 1，共识 pass #review-20261128-107000-2026-11-28-1070-wi5-publish-chunk-plan-1-c7d8e9f0

## Verification

- pass wiki-test 20261128-107000 exit=0
- pass kq-wiki-test 20261128-107000 exit=0
- pass doc-check 20261128-107000 exit=0
- pass golden 20261128-107000 exit=0

## Closure

- dispatch audit #audit-20261128-107000-2026-11-28-1070-wi5-publish-chunk-plan-1-d8e9f0a1 to ses_ddd601481ffeFEeyRtDjYLP7qg

- accepted #audit-20261128-107000-2026-11-28-1070-wi5-publish-chunk-plan-1-d8e9f0a1: WI5 closure audit PASS — wiki-test 70/70 exit=0; kq-wiki-test 28/28 exit=0; doc-check exit=0/0; golden exit=0; typecheck exit=0; reviewed-only publish + read-only ordered refusal + delta merge + lineage verified; published-only wiki chunks, features.wiki validated/plumbed, disabled byte-identical; golden untouched; scoped-not-full; executor distinct; roadmap WI5 still unchecked

## Execution

- Executor: ses_ddd70895dffegDlFmV4O7QRTq7

## Deferred But Adjudicated

### Canonical surface and telemetry

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI5 closes on publication plus chunk kind; operations/MCP/telemetry are WI6.
- Successor Required: `yes` — WI6.
