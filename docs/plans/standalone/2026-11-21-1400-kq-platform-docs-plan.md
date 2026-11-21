---
status: active
mission: standalone
work-item: local:kq-platform-docs
verify: [doc-refs, doc-timeliness, doc-garbled]
---

# 2026-11-21 KQ Platform Docs Slice

> Source: direct user request to add reference-project research, update knowledge-query design docs, and record the TypeScript/pnpm/React19 + Java-later stack decision.
> Related: `docs/requirements/knowledge-query-platform.md`, `docs/architecture/knowledge-query.md`, `docs/references/README.md`

## Current Baseline

- `docs/` owner docs were fresh before this slice; `tools/knowledge-query` was a single-corpus TypeScript/SQLite service.
- No `docs/references/` directory existed; no platform requirement or platform architecture design existed.
- The git repo already existed on `main` with real verification commands in `docs/context/project-context.md`.

## Goals

- Add stable reference research for the 17 cloned knowledge-base projects and the `nop-chaos-flux` stack alignment.
- Land an implementation-ready platform requirement and an owning architecture design with storage/query/AI seams and configuration precedence.
- Record the first-version TypeScript/pnpm/React19 baseline and the later Java server direction in the correct owner docs, roadmap, and log.

## Non-Goals

- No product source code changes.
- No roadmap work item is ticked; M6/M7 items remain pending.
- No claim of delivery before independent review, verification, and closure receipts exist.

## Task Route

- Type: `app-layer design change` plus `architecture change`
- Owner Docs: `docs/architecture/knowledge-query.md`, `docs/architecture/system-baseline.md`, `docs/design/app-overview.md`, `docs/design/feature-inventory.md`, `docs/requirements/knowledge-query-platform.md`, `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none` — documentation authoring follows `AGENTS.md`, `doc-organization.md`, `requirements-synthesis.md`, `roadmap-authoring.md`, `log-writing.md`, and `plan-authoring-and-execution.md`.

## Infrastructure And Config Prereqs

- No infra prereqs beyond the repository's Node tools (`tools/check-doc-references.mjs`, `tools/check-doc-timeliness.mjs`, `tools/check-docs-garbled.mjs`).
- The sibling `~/app/nop-chaos-flux` checkout is a reference only, not a runtime dependency.

## Phase 1 — Research Evidence And Requirement

Targets: `docs/references/`, `docs/requirements/knowledge-query-platform.md`
Skill: none

- [x] Add (Add) the reference index and five grouped deep-research reports with explicit KMS mappings.
- [x] Add (Add) `docs/references/chaos-flux-alignment.md` recording the pnpm/React19/TypeScript alignment contract.
- [x] Add (Add) the implementation-ready platform requirement with scope, rules, edge cases, open questions, and acceptance criteria.
- [x] Add (Add) the technical direction: TypeScript first version, Java server later version.

Exit Criteria:

- [x] Reference evidence and requirement are durable files, not chat claims.
- [x] No owner-doc update required beyond the files listed in this phase.
- [x] `docs/logs/` updated with the user decisions.

## Phase 2 — Owner Docs, Roadmap And Log

Targets: `docs/architecture/knowledge-query.md`, `docs/architecture/system-baseline.md`, `docs/design/app-overview.md`, `docs/design/feature-inventory.md`, `docs/index.md`, `docs/roadmaps/onboarding-roadmap.md`, `docs/context/project-context.md`, `docs/logs/2026/11-21.md`
Skill: none

- [x] Add (Add) the knowledge-query architecture owner doc with StorageProvider, CorpusLayout, query pipeline, AI analysis layer, configuration precedence, degradation, and migration path.
- [x] Add (Add) app overview, feature inventory, system baseline, and project context updates for the first-version stack and platform surfaces.
- [x] Add (Add) `docs/references/` registration in the docs index.
- [x] Add (Add) roadmap M6 (WI19-WI24) and M7 (WI25) without ticking any checkbox.
- [x] Add (Add) user decisions and scoped verification in the daily log.
- [x] Fix (Fix) the broken Doc hygiene verification command in `docs/context/project-context.md` (the `--scope docs` flag is unsupported).

Exit Criteria:

- [x] All touched normative docs are present tense with no changelog or dated history sections.
- [x] Roadmap status remains only in checkboxes; no parallel status surface was added.
- [x] No owner-doc update required beyond the files listed in this phase.

## Phase 3 — Verification

Targets: `docs/`, git worktree
Skill: none

- [x] Proof (Proof) run `node tools/check-doc-references.mjs` and fix all local-path findings.
- [x] Proof (Proof) run `node tools/check-doc-timeliness.mjs`.
- [x] Proof (Proof) run `node tools/check-docs-garbled.mjs`.
- [x] Proof (Proof) run `node tools/plan-status.mjs --roadmap docs/roadmaps/onboarding-roadmap.md`.
- [x] Proof (Proof) record results in `docs/logs/2026/11-21.md`.

Exit Criteria:

- [x] Doc checks pass; code suites are not claimed because no source code changed.
- [x] Verification scope is labeled docs-only in the log.

## Execution

- Executor: ses_e06d1af12ffeOIZ6xsrxVnjgXC

## Draft Review Record

First independent review (session `ses_e0377cc23ffeB1DQUy0T7COLsx`) rejected the initial draft for a dishonest executed-but-draft state and a broken Doc hygiene command. Both findings were fixed in this revision; the same reviewer re-reviews the corrected plan.

- dispatch review #review-20261121-kqdocs-2-b2c3d4e5 to ses_e0377cc23ffeB1DQUy0T7COLsx
- 2026-11-21：iteration 2，共识 pass #review-20261121-kqdocs-2-b2c3d4e5

## Verification

- payload f1af3e5fe186e76ab1437cf4eb43026172b83df7dcbf2027734aa04fd7262ed2 base=a0738146bb004bb39626c0ac5e7714cbd1ebf875 paths=["docs/architecture/knowledge-query.md","docs/architecture/system-baseline.md","docs/context/project-context.md","docs/design/app-overview.md","docs/design/feature-inventory.md","docs/index.md","docs/logs/2026/11-21.md","docs/plans/standalone/2026-11-21-1400-kq-platform-docs-plan.md","docs/references/README.md","docs/references/chaos-flux-alignment.md","docs/references/enterprise-kb.md","docs/references/jev-ecosystem.md","docs/references/llm-wiki-family.md","docs/references/sag-family.md","docs/references/sage-wiki.md","docs/requirements/knowledge-query-platform.md","docs/roadmaps/onboarding-roadmap.md"]
- pass doc-refs 2026-11-21-docs exit=0 payload=f1af3e5fe186e76ab1437cf4eb43026172b83df7dcbf2027734aa04fd7262ed2
- pass doc-timeliness 2026-11-21-docs exit=0 payload=f1af3e5fe186e76ab1437cf4eb43026172b83df7dcbf2027734aa04fd7262ed2
- pass doc-garbled 2026-11-21-docs exit=0 payload=f1af3e5fe186e76ab1437cf4eb43026172b83df7dcbf2027734aa04fd7262ed2

## Closure

- dispatch audit #audit-20261121-kqdocs-1-c3d4e5f6 to ses_e037342ecffeVw4NcYm95hSHQl
- accepted #audit-20261121-kqdocs-1-c3d4e5f6: accepted — payload=f1af3e5fe186e76ab1437cf4eb43026172b83df7dcbf2027734aa04fd7262ed2 ownership=whole-files

## Deferred But Adjudicated

### Java server implementation

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: user explicitly placed it in a later version; WI25 owns the migration design.
- Successor Required: `yes` (WI25, then a future implementation plan).
