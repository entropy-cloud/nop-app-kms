---
status: active
mission: kms-improvement
work-item: M2-WI9
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-11-27 Evidence URI Resolver And Shared Matcher

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI9).
> Owner: `docs/design/kms-improvement-design.md` §4 (evidence and claims); `docs/skills/common/evidence-matching.md`.
> Depends: WI2, WI3.

## Current Baseline

- Canonical evidence text lives at `analyzed/<target>/conversion/full.md` with `<a id="pdf-page-N"></a>` anchors; `rpcHydrateHit` only extracts page numbers from chunk text.
- `src/deepsearch/verify.ts:matchQuote` already implements exact → normalized → fuzzy(0.8) + number-token guard; `src/deepsearch/normalize.ts` implements normalization and page declarations.
- No URI resolver exists; `docs/skills/common/evidence-matching.md` specifies `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` but the implementation is missing.

## Goals

Implement a library-scoped evidence URI resolver that locates the anchor, validates the character range, verifies `textHash`, and reuses the existing shared matcher — with explicit `unresolved` results and no guessing.

## Non-Goals

- No new canonical operation (the resolver is consumed by `__lineage` in WI13); no claim generation (WI10/WI11); no ingest-side import across package boundaries (the spec is duplicated by design).
- No change to `matchQuote` semantics or the golden fixtures.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/evidence.test.ts' 'tests/deepsearch-verify.test.ts' 'tests/rpc.test.ts'` (scoped).
- `typecheck` = `pnpm -C tools/knowledge-query run typecheck`.
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.

## Phase 1 — URI Parsing And Resolution

Targets: `tools/knowledge-query/src/evidence.ts` (new), `tools/knowledge-query/tests/evidence.test.ts` (new), `docs/skills/common/evidence-matching.md`
Skill: none

- [x] **Pin the cross-package byte semantics first, in `docs/skills/common/evidence-matching.md`:** `body` is the raw substring of `full.md` starting immediately after the `</a>` closing tag of `<a id="pdf-page-N"></a>` and ending immediately before the next `<a id="pdf-page-` anchor (or EOF), with **no trimming** and no anchor tag included; `chars=a-b` are **0-indexed offsets into `body`, `a` inclusive, `b` exclusive**, valid only when `0 <= a < b <= body.length`; `textHash` is the **full 64-hex sha256 of the UTF-8 bytes of `body`** (not the span, not the anchor tag, and not the 12-char chapter sidecar hash). WI12's ingest verifier must use this identical contract without cross-package imports.
- [x] Implement `parseEvidenceUri(uri)` returning `{target, page, start, end}`; reject malformed URIs, non-positive pages, reversed ranges, unsafe targets (`..`, absolute, empty) **and encoded forms** (`%2e%2e`, `%2f`, `%5c`) — percent-decode once before validation.
- [x] Implement `resolveEvidenceUri(uri, corpusRoot, {textHash?})`: resolve `corpusRoot` to an absolute path, reject any target whose `path.resolve` result is not inside `corpusRoot + path.sep` (defense in depth mirroring the `rpcDocDir` audit note), read `<resolved>/conversion/full.md`, locate the exact anchor, take `body` per the pinned semantics, slice `[a,b)`, and return `{status:'resolved', text, target, page, start, end, textHash, verified}` or `{status:'unresolved', reason}` for missing anchor, out-of-range offset, hash mismatch, and path traversal. When `textHash` is omitted, skip integrity verification and set `verified:false`; callers that have it must supply it.
- [x] Never fall back to a neighboring page or a different target on failure.
- [x] Exit: unit tests cover success (with and without `textHash`), missing file, missing anchor, out-of-range, hash mismatch, encoded traversal, and resolved-path escape.

## Phase 2 — Shared Matcher And Quote-Fidelity Corpus

Targets: `tools/knowledge-query/src/evidence.ts`, `tools/knowledge-query/tests/evidence.test.ts`, `docs/skills/common/evidence-matching.md`
Skill: none

- [x] Export `matchEvidence(quote, evidenceText)` that delegates to `matchQuote` so the exact → normalized → fuzzy(0.8) + number-guard sequence has one implementation in this package.
- [x] Add a quote-fidelity fixture corpus with cases for exact, normalized-only (whitespace/width/quote variants), fuzzy-accepted, fuzzy-rejected by number guard, and no-match; pin the expected `mode` for each. WI9 owns this matcher-mode corpus; WI10 reuses it for its locate-before-write gate (no second corpus is minted).
- [x] Keep `docs/skills/common/evidence-matching.md` as the cross-package contract with the pinned byte semantics from Phase 1 and add the implemented resolver's symbol/path in present tense; reconcile its current sentence "verifies `textHash` before returning the passage" with the implemented optional-hash behavior (`verified:false` when the caller supplies no hash).
- [x] Exit: all fidelity cases pass; `deepsearch-verify` tests remain green (no behavior drift).

## Phase 3 — Library Scoping And Verification

Targets: `tools/knowledge-query/src/evidence.ts`, `docs/design/kms-improvement-design.md`, `docs/logs/2026/11-27.md`
Skill: none

- [x] State the caller contract, not a WI9 implementation step: `resolveEvidenceUri` accepts a `corpusRoot` parameter; the WI13 caller passes the selected library's registry `storage.location`; the resolver never walks outside the supplied root. No canonical operation is added in WI9 (no `http.ts` change is in scope). A URI from library A cannot resolve against library B's workdir when callers obey this contract.
- [x] Update the design doc §4 in present tense; append the log entry.
- [x] Run all four verify commands and record exit codes.
- [x] Exit: all four exit 0; full suite retains exactly the pre-existing golden failure.

## Execution

- Executor: ses_de35a0d1affeovTj1ZG7IeINZh
- Deferred to the coordinator (shared surfaces): the present-tense `docs/design/kms-improvement-design.md` §4 update and the `docs/logs/2026/11-27.md` entry. All code, spec, corpus, and tests are complete; the caller contract is stated in `docs/skills/common/evidence-matching.md`.

## Draft Review Record

First independent draft review (reviewer `ses_de3692f01ffep2Zjtot50sNfI0`) rejected the initial draft for unpinned `textHash`/offset semantics (a cross-package correctness gap), a Phase 3 step that had no implementable target, an insufficient path-traversal guard, an unstated optional-hash behavior, and an apparent duplicate claim of the quote-fidelity corpus. All five findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi9-draft-1-e5f6a7b8 to ses_de3692f01ffep2Zjtot50sNfI0
- 2026-11-27：iteration 1，共识 pass #review-wi9-draft-1-e5f6a7b8

## Verification

- pass test 2026-11-27-p5-wi9-test exit=0
- pass typecheck 2026-11-27-p5-wi9-typecheck exit=0
- pass doc-refs 2026-11-27-p5-wi9-doc-refs exit=0
- pass doc-timeliness 2026-11-27-p5-wi9-doc-timeliness exit=0

## Closure

- dispatch audit #audit-wi9-closure-1-a3b4c5d6 to ses_de35299e9ffeo4oFdJDnZ8nlPn
- accepted #audit-wi9-closure-1-a3b4c5d6: accepted — ownership=whole-files
