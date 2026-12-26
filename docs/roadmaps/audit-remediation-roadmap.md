---
audit-rounds: 0
---

# Audit Remediation Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`.
> Source: `docs/audits/2026/2026-12-25-1045-design-implementation-deep-audit.md`（AUD-01..AUD-12）。
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M1 — Baseline Credibility And Implementation Boundaries

- [x] WI1 baseline credibility and doc/gate closure (Owner: `docs/context/project-context.md`; Deliverable: AUD-01, AUD-02, AUD-03, AUD-05, AUD-06, AUD-07, AUD-10, AUD-11 closed with green test/docs/proofs/plan-check baseline and human freshness confirmation recorded; plan: `docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`)
- [ ] WI2 implementation boundary and resource-defect fixes (Owner: `docs/architecture/knowledge-query.md`, `docs/architecture/pdf-pipeline-service.md`; Deliverable: AUD-04, AUD-08, AUD-09, AUD-12 closed with operator egress ruling, timer-leak regression test, publish concurrency test and egress-order assertion; deps: WI1; plan: `docs/plans/audit-remediation/2026-12-25-1200-implementation-boundary-fixes-plan.md`)

## Framework / Platform Reuse

- Existing hygiene gates: `npm run check:docs`, `npm run check:proofs`, `tools/plan-status.mjs --check|--list|--unfinished|--roadmap`, `pnpm -C packages/kms-search run check`.
- Existing audit/plan format authorities: `docs/age-guides/audit-execution.md`, `docs/age-guides/plan-authoring-and-execution.md`, `docs/age-guides/doc-organization.md`.
- Existing protected-area rules: `docs/context/ai-autonomy-policy.md` §Protected Areas (`analyzed/` corpus workdirs `research-only`; `state.yaml` / `PIPELINE_ID` and `golden-legacy.json` `plan-first`; MinerU/LLM endpoint provisioning `ask first`).

## Current Baseline

- Live 2026-12-25 audit verdict: `fail` (P0×2, P1×4, P2×6). `pnpm -C tools/ingest-pipeline test` 3/698 fail; `pnpm -C packages/kms-search test` 1/781 fail; `npm run check:docs` and `npm run check:proofs` exit=0.
- Normative starter docs contain unfilled templates while `project-context.md` declares `freshness: fresh`; human confirmation is required before any freshness re-ruling.

## Cross-Cutting

- The audit report is a frozen evidence surface; all P0–P2 findings have exactly one carrier (WI1 or WI2 above).
- WI1 must complete baseline alignment and human freshness confirmation before WI2 changes product behavior; protected-area fixes require independent draft review and closure audit.
- No change to `state.yaml` / `PIPELINE_ID`, `golden-legacy.json` (except a deliberate `KQS_GOLDEN_UPDATE=1` regeneration with separate plan-first approval), or `analyzed/` corpus workdirs.

## Deep Audit Record

- (No mission-level deep-audit receipt yet; this roadmap is the carrier surface for the 2026-12-25 design/implementation audit.)
