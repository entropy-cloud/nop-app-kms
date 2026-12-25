---
audit-rounds: 0
---

# Wiki Skill Parity Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. Evidence basis: `docs/analysis/2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md`.
> Goal: make `.agents/skills/nop-wiki` **measurably surpass** langchain-ai/openwiki at the skill/orchestration level, and prove it with real runs.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — Agent-drivable closed loop

- [x] WI1 review transition + diff + structured output + status (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `review` verb, `decisions/<id>-review.md`, `--json` on all verbs, `status` verb, skill updated; closes the draft→reviewed blocker)

### M1 — Durable orchestration and claims

- [x] WI2 per-page durable queue and resume (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `next-page`/`submit-page`/`resume` semantics, per-page fingerprints replacing all-or-nothing cache, crash-interrupt fixture; deps: WI1)
- [x] WI3 semantic planner + stable claims + sparse reconciliation (Owner: `docs/design/wiki-generation-design.md`; Deliverable: explicit `subdomains.yaml` planner with relatedPages/instructions, stable claimKey across revisions, confirm/revise/retract rulings with evidence versions; deps: WI2)

### M2 — Resilience and economics

- [x] WI4 bounded retry + cost caps + concurrency + lint (Owner: `docs/design/wiki-generation-design.md`; Deliverable: transient-only retry capped at 2, `--max-pages`/`--max-tokens` workitems, bounded page concurrency with deterministic apply, Karpathy-style `lint`; deps: WI3)

### M3 — Empirical verification

- [x] WI5 benchmark harness and measured verdict (Owner: `docs/analysis/`; Deliverable: `tools/wiki-gen/bench.mjs`, 10-dimension scorecard with openwiki source baseline and real scenario runs, written analysis report; deps: WI4)

## Framework / Platform Reuse

- `tools/wiki-gen` CLI, evidence adapters, renderer gate, publish/telemetry and the 92 passing node:test cases are the baseline; `KnowledgeWikiApi__*` read operations and MCP tools stay unchanged.
- openwiki's durable queue pattern (`.run.json` / `.page-manifest.json`) and claim reconciliation are reimplemented as plain file state machines; no LangGraph or new external dependency.
- Benchmark limits: openwiki's checkout has no `node_modules` and needs live model providers, so the harness codifies openwiki capabilities from source with file:line evidence and **runs our scenarios for real**; no claim of a live openwiki run.

## Current Baseline

- The comparison report found our skill behind openwiki in planning, page ownership, claim decisions, failure handling, per-page resumability and cost controls; ahead in evidence fidelity, trust boundary, deterministic gate and offline default.
- A blocking gap exists: no tool writes `trust: reviewed`, so the pipeline is not end-to-end agent-drivable.
- `wiki-ai-generation-roadmap.md` is complete (2/2); this roadmap extends the delivered skill without changing previously accepted results.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2 --> WI3 --> WI4 --> WI5
```

## Cross-Cutting

- Gate semantics are immutable: retry/cap/concurrency never lower a `WG*`/`EV*` finding or force exit 0.
- Every new verb is added to `SKILL.md`, `tools/wiki-gen/tests/skill.test.mjs`, `docs/context/codebase-map.md` and the owner design in the same slice.
- Structured output is additive: text remains the default; `--json` must not change text bytes or exit codes.
- No live model endpoint is provisioned or probed; LLM paths use injectable/mock fetch in verification.
- One work item = one plan under `docs/plans/wiki-skill-parity/`, with independent draft review, execution and closure audit by distinct agents.
- The final verdict must be falsifiable: every superiority claim in the report cites a real command run and an openwiki source fact.

## Deep Audit Record
