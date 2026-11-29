---
status: active
mission: wiki-skill-parity
work-item: M0-WI1
verify: [wiki-test, doc-check, golden]
---

# 2026-11-29-1000-wi1-review-json-plan WI1 review transition, diff and structured output

> Source: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md` §4–5, `docs/roadmaps/wiki-skill-parity-roadmap.md`
> Related: `docs/design/wiki-generation-design.md`

## Current Baseline

- `publishWiki` promotes only pages whose `trust === 'reviewed'` (`tools/wiki-gen/lib/publish.mjs:130-134`), but every writer sets `draft` (`lib/state.mjs:28-30`, `lib/plan.mjs:182`, `lib/finish.mjs:204`); no tool performs `draft → reviewed`.
- Existing CLI verbs: `check`, `verify-evidence`, `plan`, `generate`, `publish` (`cli.mjs:53`); reports are free-form text (`lib/check.mjs:159-166`).
- Rulings are read only at claim level from `decisions/claim-ruling-<claimKey>.yaml` (`lib/claims.mjs:157-168`).

## Goals

- Make the pipeline end-to-end agent-drivable with a deterministic `review` verb that applies a page-level human ruling and atomically writes `trust: reviewed`.
- Emit a human-readable review diff artifact so a ruling does not require reading YAML.
- Add `--json` to all verbs with a stable schema so an agent can branch on `WG*`/`EV*` codes without parsing prose.
- Add a `status` verb projecting compileKey, per-page trust and run ids.

## Non-Goals

- No change to gate severity, publish semantics, evidence contract or canonical/MCP operations.
- No new endpoint or model call; no change to default text output bytes or exit codes.
- No new external dependency or cross-package import.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`, `docs/context/codebase-map.md`
- Skill Selection Basis: `Skill: none` — CLI/deterministic state work.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- `golden`: `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- Ruling fixtures are synthetic YAML under `tools/wiki-gen/tests/fixtures/review/`.

## Phase 1 — Review verb and diff artifact

Targets: `tools/wiki-gen/lib/review.mjs`, `tools/wiki-gen/lib/diff.mjs`
Skill: none

- [x] Add: `reviewPage(wikiDir, pagePath, {rulingPath})` reading `decisions/page-ruling-<safe-key>.yaml` with `{status: approved|rejected, reviewer, claimRefs[]}`; refuse unsafe page keys without path escape; re-run gate on that draft and atomically set `trust: reviewed` only on approval plus clean gate.
- [x] Add: `buildReviewDiff(wikiDir, pagePath)` writing `decisions/<id>-review.md` showing draft vs published page, changed evidence anchors and `needsRuling` claims.
- [x] Proof: tests cover approved, rejected, unsafe key, dirty gate, and diff content.

Exit Criteria:

- [x] No code path writes `reviewed` without a human ruling file and a clean gate.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — Structured output and status

Targets: `tools/wiki-gen/lib/json-report.mjs`, `tools/wiki-gen/cli.mjs`
Skill: none

- [x] Add: a single JSON envelope `{verb, ok, exitCode, ...}` builder; wire `--json` into `check`, `verify-evidence`, `generate`, `publish`, `review`, `status` with stable finding codes preserved.
- [x] Add: `status --wiki <dir>` projecting compileKey, sourceKernel, per-page trust/version/run and affected-page count from the single `wiki-state.yaml`.
- [x] Decision: default text output and exit codes remain byte-identical; record rationale in the plan.
  - Rationale: `--json` branches only after the same result object is computed; the existing text path keeps its original formatters and exit-code assignments. Replacing text output was rejected as a breaking change to frozen CLI consumers; residual risk is limited to the additive USAGE lines, which do not affect any verb's stdout.
- [x] Proof: tests assert JSON schema, code arrays, status shape and text-byte identity when `--json` is absent.

Exit Criteria:

- [x] An agent can branch on stable codes without regex-parsing prose.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — Skill, docs and structural alignment

Targets: `SKILL.md`, `tools/wiki-gen/tests/skill.test.mjs`, `docs/context/codebase-map.md`, `docs/design/wiki-generation-design.md`
Skill: none

- [x] Add: `review` and `status` steps to `.agents/skills/nop-wiki/SKILL.md`, including the rule that the agent never writes a ruling itself; update `REQUIRED_VERBS` in `tests/skill.test.mjs`.
- [x] Add: codebase-map rows and owner-doc lines for the new verbs, diff artifact and JSON envelope.
- [x] Proof: run `wiki-test`, `doc-check`, `golden` and record exit codes.

Exit Criteria:

- [x] Skill sequence is now end-to-end drivable; roadmap WI1 checkbox untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-100000-2026-11-29-1000-wi1-review-json-plan-1-a1b2c3d4 to ses_ddb772a63ffezpP4wU903yhDJa

- 2026-11-29：iteration 1，共识 pass #review-20261129-100000-2026-11-29-1000-wi1-review-json-plan-1-a1b2c3d4

## Verification

- pass wiki-test 20261129-100000 exit=0
- pass doc-check 20261129-100000 exit=0
- pass golden 20261129-100000 exit=0

## Closure

- dispatch audit #audit-20261129-100000-2026-11-29-1000-wi1-review-json-plan-1-b2c3d4e5 to ses_ddb6ca5d9ffeKV6tYETUQjDSCD

- accepted #audit-20261129-100000-2026-11-29-1000-wi1-review-json-plan-1-b2c3d4e5: WI1 closure audit PASS — 110 tests pass/0 fail (wiki-test exit=0), doc-check exit=0, golden exit=0; ruling+gate gating, diff content, sorted JSON/byte-identical text, single-source status verified; roadmap WI1 unchecked

## Execution

- Executor: ses_ddb757ee4ffeZ7HCaKGFzoaxVf

## Deferred But Adjudicated

### Durable page queue

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI1 closes the authority transition; per-page queue and resume are WI2.
- Successor Required: `yes` — WI2.
