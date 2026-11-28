---
status: active
mission: wiki-generation
work-item: M0-WI2
verify: [wiki-test, doc-check, golden]
---

# 2026-11-28-1040-wi2-evidence-adapters-plan WI2 evidence adapters and claim reuse

> Source: `docs/design/wiki-generation-design.md` §Evidence Anchors, `docs/skills/common/evidence-matching.md`
> Related: `docs/roadmaps/wiki-generation-roadmap.md`, plan WI1

## Current Baseline

- `tools/wiki-gen` exists as a zero-dependency `.mjs` package with YAML subset, PLAN/wiki-state schemas, deterministic `check` gate (WG001–WG007), and 15 passing tests.
- KMS ingest/query packages implement the `analyzed://<target>/pdf-page-N#chars=a-b` byte contract and the exact→normalized→fuzzy(0.8)+number-guard sequence independently, each in its own package; cross-package imports are forbidden.
- `claims.yaml` in `analyzed/<target>/` already carries `claimKey`, `statement`, `evidence[]`, `status`, `label`, `compileKey`; S6 blocks on stale claims without a `decisions/claim-ruling-<key>.yaml`.
- No wiki-side evidence resolver, no `repo://` anchor handling, and no relocation states exist in `tools/wiki-gen`.

## Goals

- Land an independent PDF evidence adapter in `tools/wiki-gen` that implements the shared byte contract and match sequence with `intact|moved|changed|missing|unverified` relocation states.
- Land a repository evidence adapter that parses and resolves `repo://<repo>@<commit>/<path>#Lx-Ly` within a confined root, validates line ranges, and degrades unresolvable remote links to repository-relative links recorded as findings.
- Land a claims verifier that reuses the existing claim shape, applies sparse `confirm|revise|retract` rulings from `decisions/`, and emits deterministic verification outcomes without model calls.
- Expose a read-only `verify-evidence` CLI verb with fixture-backed tests.

## Non-Goals

- No G0–G5 generation verbs, no LLM calls, no index or canonical API changes.
- No changes to frozen golden routes/fixtures or to the ingest/query packages.
- No new external dependency or pnpm root.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`, `docs/skills/common/evidence-matching.md`
- Skill Selection Basis: `Skill: none` — deterministic resolver work; the shared spec supplies the byte contract.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25; Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- `golden`: `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- Fixtures are synthetic text files under `tools/wiki-gen/tests/fixtures/evidence/`; no MinerU/model endpoint needed.

## Phase 1 — PDF evidence adapter

Targets: `tools/wiki-gen/lib/evidence.mjs`
Skill: none

- [x] Add: `parseEvidenceUri` for `analyzed://<target>/pdf-page-<N>#chars=<a>-<b>` with percent-decode once, traversal rejection, and bounds checks per the shared spec.
- [x] Add: `resolveEvidenceUri` over a caller-supplied corpus root: locate the exact page anchor, slice `[a,b)` from the untrimmed body, verify optional 64-hex `textHash`, and return `unresolved` reasons without reading outside the root or guessing a neighboring page.
- [x] Add: `matchEvidence` implementing exact → normalized → fuzzy(8-gram, 0.8) → number guard, returning the same modes as the shared spec, plus relocation states `intact|moved|changed|missing|unverified`.
- [x] Proof: tests cover valid resolution, omitted textHash (`verified:false`), mismatch, traversal, out-of-range span, and each match mode including the number guard.

Exit Criteria:

- [x] Byte semantics match `docs/skills/common/evidence-matching.md` exactly; no cross-package import.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with the new cases.

## Phase 2 — Repository evidence adapter

Targets: `tools/wiki-gen/lib/repo-evidence.mjs`
Skill: none

- [x] Add: `parseRepoEvidenceUri` for `repo://<repo>@<commit>/<path>#Lx-Ly`, rejecting missing commit, traversal, and non-numeric ranges.
- [x] Add: resolver confined to a supplied repository root: verify the path exists and normalize line ranges against actual file length; report `intact|moved|changed|missing|unverified` and never read outside the root.
- [x] Add: `permalink()` producing a stable `blob/<commit>/<path>#Lx-Ly` URL and `degrade()` producing a repository-relative link plus a finding for unresolvable remote links.
- [x] Proof: tests cover valid ranges, out-of-range lines, missing files, traversal attempts, and degradation output.

Exit Criteria:

- [x] Repository anchors are confined and line ranges validated deterministically; no network call.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with the new cases.

## Phase 3 — Claims verification and sparse rulings

Targets: `tools/wiki-gen/lib/claims.mjs`
Skill: none

- [x] Add: claim verification over a `claims.yaml` list with `claimKey`, `statement`, `evidence[]`, `status`, `label`, `compileKey`; resolve each evidence entry through the appropriate adapter and produce a per-claim outcome with relocation states.
- [x] Add: sparse ruling support reading `decisions/claim-ruling-<claimKey>.yaml` with `status: accepted|rejected`; unsafe keys are refused without path escape.
- [x] Add: ordered rework output grouped by page then stable claim key, leaving ruling decisions to the human gate.
- [x] Proof: tests cover a confirmed claim, a moved anchor, a stale claim with and without a ruling, and an unsafe claim key.

Exit Criteria:

- [x] Verification is deterministic and makes no model call; summaries are never accepted as evidence.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with the new cases.

## Phase 4 — CLI, fixtures and structural alignment

Targets: `tools/wiki-gen/cli.mjs`, `tools/wiki-gen/tests/fixtures/evidence/`, `docs/context/codebase-map.md`
Skill: none

- [x] Add: read-only verb `verify-evidence --wiki <dir> [--repo <dir>]` that prints verification outcomes and exits 2 when any claim is stale/unresolved without a ruling; keep `check` behavior unchanged.
- [x] Add: fixtures for PDF page text, repository source, claims with all relocation states, and a ruling; tests assert CLI exit codes and output shape.
- [x] Decision: update `docs/context/codebase-map.md` with the new adapter modules and verb; record rationale if no change is needed.
- [x] Proof: run `wiki-test`, `doc-check`, `golden` and record exit codes.

Exit Criteria:

- [x] `verify-evidence` is read-only and does not mutate wiki artifacts.
- [x] All three verification commands pass; no roadmap checkbox touched.

## Draft Review Record

- dispatch review #review-20261128-104000-2026-11-28-1040-wi2-evidence-adapters-plan-1-c1d2e3f4 to ses_ddd9889ecffenXn4Mi3ok5rg6s
- 2026-11-28：iteration 1，共识 pass #review-20261128-104000-2026-11-28-1040-wi2-evidence-adapters-plan-1-c1d2e3f4

## Verification

- pass wiki-test 20261128-104000 exit=0
- pass doc-check 20261128-104000 exit=0
- pass golden 20261128-104000 exit=0

## Closure

- dispatch audit #audit-20261128-104000-2026-11-28-1040-wi2-evidence-adapters-plan-1-d2e3f4a5 to ses_ddd8e58f9ffeRs3wiOuLMkquuc
- accepted #audit-20261128-104000-2026-11-28-1040-wi2-evidence-adapters-plan-1-d2e3f4a5: WI2 closure audit PASS — 38/38 wiki-gen tests pass; doc-references exit=0, doc-timeliness exit=0; golden diff exit=0

## Execution

- Executor: ses_ddd968f1affepduP97Mn5ub3wr

## Deferred But Adjudicated

### Generation and gate integration

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: adapters are reusable library surfaces; G3–G4 wiring lands in WI3/WI4.
- Successor Required: `yes` — WI3 and WI4.
