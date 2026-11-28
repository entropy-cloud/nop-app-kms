---
status: active
mission: wiki-ai-generation
work-item: M1-WI2
verify: [wiki-test, doc-check]
---

# 2026-11-29-0910-wi2-agent-skill-plan WI2 wiki generation agent skill

> Source: `docs/roadmaps/wiki-ai-generation-roadmap.md`, `.agents/skills/README.md`
> Related: plan WI1, `docs/design/wiki-generation-design.md`

## Current Baseline

- `tools/wiki-gen/cli.mjs` exposes `plan`, `generate`, `check`, `verify-evidence`, `publish`; WI1 adds explicit `--provider llm` selection.
- Publication remains a human ruling: generated drafts land in `under_review/` and only `reviewed` drafts can be published.
- `.agents/skills/` contains `nop-git` and `nop-grillme`; its README requires a `nop-` prefix, under ~120 lines, one concern, no business logic.
- No operational skill tells an agent how to drive the wiki pipeline, so the new CLI surface has no agent-facing procedure.

## Goals

- Land `.agents/skills/nop-wiki/SKILL.md` describing the operator/agent procedure: classify source, `plan --confirm-shape`, `generate --provider llm`, `check`/`verify-evidence`, review with rulings, then `publish`.
- Make the human ruling explicit and non-skippable; the skill must never instruct an agent to edit generated pages or bypass the gate.
- Register the skill in `.agents/skills/README.md` and add a lightweight structural test so the skill stays short and references the real CLI verbs.

## Non-Goals

- No CLI change, no new LLM/provider code, no canonical/MCP operation, no console UI.
- No business rules in the skill; owner docs remain authoritative.
- No new external dependency or agent framework.

## Task Route

- Type: `documentation and operational tooling`
- Owner Docs: `docs/design/wiki-generation-design.md`, `.agents/skills/README.md`
- Skill Selection Basis: `Skill: none` — this work item authors an operational skill; no other method skill applies.

## Infrastructure And Config Prereqs

- Runtime: none beyond Node builtins for the structural test.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- The skill is prose only; no live endpoint is called during verification.

## Phase 1 — Operational skill

Targets: `.agents/skills/nop-wiki/SKILL.md`
Skill: none

- [x] Add: a short skill with purpose, trigger, step sequence (`plan → generate → check → verify-evidence → review → publish`), exact CLI commands, and the rule that generated pages are never hand-edited.
- [x] Add: explicit stop conditions — gate exit 2, stale claims without ruling, unresolved evidence; direct the agent to workitems/decisions, not to retry silently.
- [x] Add: ownership boundary stating that endpoint config/credentials are operator-owned and that AI must not provision or probe a live model endpoint.
- [x] Proof: structural test asserts the skill exists, stays under 120 lines, uses the `nop-` prefix, and names every required CLI verb and stop condition.

Exit Criteria:

- [x] Skill is operational and imperative; no business contract is duplicated from owner docs.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with the new case.

## Phase 2 — Registration and owner-doc alignment

Targets: `.agents/skills/README.md`, `docs/design/wiki-generation-design.md`
Skill: none

- [x] Add: skill row in `.agents/skills/README.md` with a one-line description.
- [x] Add: one owner-doc line pointing from the design's Interfaces section to the operational skill; do not restate the procedure.
- [x] Decision: no other owner doc needs a change — rationale: the skill is procedural only and points back to the existing owner docs (`docs/design/wiki-generation-design.md`, `.agents/skills/README.md`, `docs/context/ai-autonomy-policy.md`); no artifact contract, trust state, evidence semantic, or CLI behavior changed, so architecture/requirements/context owner docs need no update.
- [x] Proof: run `wiki-test` and `doc-check`; record exit codes.

Exit Criteria:

- [x] Doc checks pass; roadmap WI2 checkbox untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-091000-2026-11-29-0910-wi2-agent-skill-plan-1-9abcde12 to ses_ddb89c3a0ffeXS62XK0tQBP6Sa
- 2026-11-29：iteration 1，共识 pass #review-20261129-091000-2026-11-29-0910-wi2-agent-skill-plan-1-9abcde12

## Verification

- pass wiki-test 20261129-091000 exit=0
- pass doc-check 20261129-091000 exit=0

## Closure

- dispatch audit #audit-20261129-091000-2026-11-29-0910-wi2-agent-skill-plan-1-2fedcba9 to ses_ddb862eb9ffe4kIJ7b7TaMuKOJ
- accepted #audit-20261129-091000-2026-11-29-0910-wi2-agent-skill-plan-1-2fedcba9: WI2 closure audit PASS — 92/92 wiki-gen tests exit=0; doc-references + doc-timeliness exit=0; skill 59 lines with all 5 verbs and boundaries; executor distinct; roadmap WI2 still unchecked

## Execution

- Executor: ses_ddb888501ffdfpxEbCnapCojaA

## Deferred But Adjudicated

### Console review surface

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the skill plus CLI and canonical read surface are sufficient for operator/agent consumption; a console review UI is a separate product slice.
- Successor Required: `no`.
