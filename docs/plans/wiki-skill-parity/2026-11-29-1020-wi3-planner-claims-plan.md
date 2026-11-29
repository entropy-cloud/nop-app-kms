---
status: active
mission: wiki-skill-parity
work-item: M1-WI3
verify: [wiki-test, doc-check]
---

# 2026-11-29-1020-wi3-planner-claims-plan WI3 semantic planner and stable claims

> Source: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md` §2–3, `docs/roadmaps/wiki-skill-parity-roadmap.md`
> Related: plan WI2, `tools/wiki-gen/lib/{plan,claims}.mjs`

## Current Baseline

- `buildPlan` maps each scan entry to one page with a slug-derived path (`tools/wiki-gen/lib/plan.mjs:54-61,121-139`); no taxonomy, `relatedPages`, per-page instructions or quickstart routing.
- Claims are auto-projected as `claim-<index+1>-<slug(page)>` with quote-as-statement (`lib/finish.mjs:178-186`) and no evidence version or stable identity across regeneration.
- Rulings are only `accepted|rejected` on stale claims (`lib/claims.mjs:157-168`); openwiki has stable IDs and sparse `confirm/revise/retract` (`~/ai/openwiki/src/claims/guidance.ts:7-24`).

## Goals

- Add an explicit `subdomains.yaml` planner producing a hierarchical page set with `title`, `role`, `evidenceSurface`, `relatedPages`, `instructions`, quickstart routing and grouped PDF chapters.
- Derive stable `claimKey` from page path plus normalized statement text so unaffected claims keep identity across a spec revision.
- Add evidence versions and sparse rulings (`confirm|revise|retract`) applied by deterministic tools, with `needsRuling` surfaced in review artifacts.

## Non-Goals

- No live LLM planner call; the config file is operator/agent-authored, deterministic in tests.
- No change to evidence URI contract or gate codes (new claim codes are additive).
- No canonical/MCP operation change.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`
- Skill Selection Basis: `Skill: none` — planner and claim identity work.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- Fixtures: synthetic subdomains config plus a two-revision corpus changing one clause.

## Phase 1 — Semantic planner

Targets: `tools/wiki-gen/lib/taxonomy.mjs`, `lib/plan.mjs` (extension)
Skill: none

- [x] Add: `loadSubdomains(path)` validating a versioned `subdomains.yaml` with subdomain id, title, chapter groups, `relatedPages` and per-page `instructions`.
- [x] Add: `buildTaxonomyPlan(scan, taxonomy)` producing schema-valid PLAN pages with locked paths, titles, roles, evidence surfaces and quickstart routing; keep `buildPlan` as the deterministic fallback.
- [x] Add: CLI `plan --taxonomy <path>` selecting the semantic planner; record coverage gaps for ungrouped entries.
- [x] Proof: tests assert grouped chapters, relatedPages, instructions and fallback equivalence.

Exit Criteria:

- [x] A revision that regroups chapters does not silently rename unrelated pages.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — Stable claims and evidence versions

Targets: `tools/wiki-gen/lib/claims.mjs`, `lib/finish.mjs` (extension)
Skill: none

- [x] Fix: `claimKey = sha256(pagePath + '\\n' + normalizedStatement)` truncated to a stable safe key, replacing index-based ids; preserve keys across revisions when text is unchanged.
- [x] Add: evidence version per claim (`uri + textHash/contentHash`), surfaced in `claims.yaml` and in review diffs.
- [x] Proof: two-revision fixture changes one clause; unchanged claims keep their keys, changed claim is marked stale with a version difference.

Exit Criteria:

- [x] Claim identity is stable under unrelated edits.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — Sparse reconciliation

Targets: `tools/wiki-gen/lib/reconcile.mjs`, `cli.mjs`, skill and docs
Skill: none

- [x] Add: `reconcileClaims(wikiDir, decisions)` reading `decisions/claim-ruling-<key>.yaml` with `status: confirm|revise|retract`; `confirm` keeps stored text, `revise` applies a reviewed statement with located evidence, `retract` removes the claim; all other fields retained by code.
- [x] Add: CLI `reconcile --wiki <dir>` with `--json` from WI1; surface `needsRuling` in review artifacts.
- [x] Add: skill step and codebase-map/owner-doc entries; update required-verb test.
- [x] Proof: run `wiki-test` and `doc-check`; record exit codes.

Exit Criteria:

- [x] Sparse rulings work without hand-editing generated artifacts; roadmap WI3 untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-102000-2026-11-29-1020-wi3-planner-claims-plan-1-e5f6a7b8 to ses_ddb5b76b3ffedoDJTNoI66CgNW

- 2026-11-29：iteration 1，共识 pass #review-20261129-102000-2026-11-29-1020-wi3-planner-claims-plan-1-e5f6a7b8

## Verification

- pass wiki-test 20261129-102000 exit=0
- pass doc-check 20261129-102000 exit=0

## Closure

- dispatch audit #audit-20261129-102000-2026-11-29-1020-wi3-planner-claims-plan-1-f6a7b8c9 to ses_ddb4e4b85ffe5YOLTPaFv2t6MF
- accepted #audit-20261129-102000-2026-11-29-1020-wi3-planner-claims-plan-1-f6a7b8c9: WI3 closure audit PASS — 139/139 wiki-gen tests exit=0; doc-references + doc-timeliness exit=0/0; versioned taxonomy validator with stable locked paths and fallback, two-revision claim keys with stale evidence version, deterministic sparse confirm/revise/retract with located evidence, settled rulings exit=0, needsRuling in review diffs, CLI/skill/docs aligned, no new deps or cross-package imports; 16/16 checkboxes, two verify lines, executor distinct from reviewer/auditor; roadmap WI3 left unchecked

## Execution

- Executor: ses_ddb59afa7ffeFGL2Q0bh3UALNI

## Deferred But Adjudicated

### Resilience and economics

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI3 closes planning and claim identity; retry/caps/concurrency/lint are WI4.
- Successor Required: `yes` — WI4.
