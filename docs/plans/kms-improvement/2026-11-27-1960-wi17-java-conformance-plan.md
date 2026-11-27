---
status: active
mission: kms-improvement
work-item: M4-WI17
verify: [test, doc-refs, doc-timeliness]
---

# 2026-11-27 Language-Neutral Canonical Conformance Suite

> Roadmap: `docs/roadmaps/kms-improvement-roadmap.md` (carries WI17).
> Owner: `docs/architecture/api-response-conventions.md` §8.
> Conditional item: no Java source exists in this repository. **Adjudication:** this plan delivers a language-neutral wire-contract suite executed against the TypeScript reference server — it is *not* the WI17 Java conformance run. The Java run starts when Java source actually exists; no Java stub is created. The suite is the contract that run must satisfy.

## Current Baseline

- `tests/rpc.test.ts` pins individual canonical operations but there is no single runnable conformance suite over every registered operation and its `ApiResponse`/`@selection` contract.
- `docs/architecture/api-response-conventions.md` §8 names the conformance requirement; no executable harness exists.
- No Java source exists in this repository.

## Goals

Deliver a real, language-neutral conformance suite that drives `/r/{BizObj}__{method}` against any server exposing the canonical contract (TypeScript now, Java later), checking envelope shape, error codes, `@selection` projection, and the operation registry.

## Non-Goals

- No Java source, no stub Java server, no claim that a Java implementation has been verified.
- No change to canonical operation semantics or golden legacy fixtures; the pre-existing modified `extracted/domain/glossary.yaml` is left untouched and is the sole cause of the known golden failure.

## Verification Commands

- `test` = `pnpm -C tools/knowledge-query exec node --test 'tests/conformance.test.ts' 'tests/rpc.test.ts'` (scoped; **golden is excluded** because it has a known pre-existing failure — `node --test` has no ignore mode).
- `doc-refs` = `node tools/check-doc-references.mjs`.
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`.
- Logged baseline assertions (not verify keys): `pnpm -C tools/knowledge-query test` (exactly the one pre-existing golden failure) and `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.

## Phase 1 — Conformance Harness

Targets: `tools/knowledge-query/tests/conformance.test.ts` (new), `tools/knowledge-query/tests/fixtures/conformance-cases.yaml` (new)
Skill: none

- [x] Build a fixture-driven harness that takes an optional `KQS_CONFORMANCE_BASE` URL (default: an in-test local reference server started with the same `ServiceState.open`/`startHttpServer` fixture pattern as `rpc.test.ts`) and runs a fixed case set: success envelope `status=0`/no `code`, failure envelope `status=-1` with the registered nop code, `@selection` key projection, unknown-field hard failure, and trace fields only when `debug` is selected.
- [x] Cases are declarative YAML at `tests/fixtures/conformance-cases.yaml` with `operation`, `status: implemented|planned`, `params`, `selection`, `expectStatus`, `expectCode`, `expectKeys`, and optional `@selection` nesting; no case depends on corpus-specific content beyond the shared `org-b/fee-doc` fixture. The implemented set is the operations with a branch in `serveRpc`; owner-doc-only planned operations are listed with `status: planned` and are skipped until implemented.
- [x] Bring the owner §8 correction forward into this phase: replace "conformance harness stub" wording with the real wire-contract suite description, including the TypeScript reference and the Java-source condition.
- [x] Exit: at least 10 cases pass against the TypeScript reference server, covering every operation marked `implemented`.

## Phase 2 — Contract Coverage Gate

Targets: `tools/knowledge-query/tests/conformance.test.ts`, `docs/architecture/api-response-conventions.md`
Skill: none

- [x] Fail loudly when an operation with a `serveRpc` branch has no case marked `implemented` in `tests/fixtures/conformance-cases.yaml`; the YAML file is the single case source and a test derives the implemented set from the known operation constant, so the future Java run uses the same cases. Planned operations with `status: planned` are reported as pending, not as failures.
- [x] Confirm §8 already describes the suite as the real wire-contract tester (from Phase 1), with the TypeScript reference and the Java-source condition.
- [x] Exit: the gate passes with 100% coverage of implemented operations and an explicit pending list for planned operations.

## Phase 3 — Verification

Targets: `docs/logs/2026/11-27.md`
Skill: none

- [x] Append the log entry with scoped verification results and the explicit Java-source condition.
- [x] Run all three verify commands and record exit codes; also execute the two logged baseline assertions (full-suite golden result and golden identity `git diff`) and record their results in the log.
- [x] Exit: all three verify commands exit 0; the full suite reports exactly the pre-existing golden failure and no other failures; golden identity `git diff` exits 0.

## Execution

- Executor: ses_de3535c02ffeqt8OF7ye4ur6Zv

## Draft Review Record

First independent draft review (reviewer `ses_de3646363ffeaWgDwYokdqc6qH`) rejected the initial draft for a `test` key that included the known-failing golden file, an unattainable "all registered operations" coverage gate over 17 registered-but-mostly-unimplemented operations, and a missing adjudication that this is a wire-contract suite against the TS reference rather than the Java run. All findings are fixed above; the same reviewer re-reviews the corrected draft.

- dispatch review #review-wi17-draft-1-d0e1f2a3 to ses_de3646363ffeaWgDwYokdqc6qH
- 2026-11-27：iteration 1，共识 pass #review-wi17-draft-1-d0e1f2a3

## Verification

- pass test 2026-11-27-p10-scoped exit=0
- pass doc-refs 2026-11-27-p10-docrefs exit=0
- pass doc-timeliness 2026-11-27-p10-doctime exit=0

## Closure

- dispatch audit #audit-wi17-closure-1-c5d6e7f8 to ses_de34d2183ffeTcUvxFVx62Jgp9
- accepted #audit-wi17-closure-1-c5d6e7f8: accepted — ownership=whole-files
