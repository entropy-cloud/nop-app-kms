---
audit-rounds: 0
---

# Wiki AI Generation Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`. Design truth: `docs/design/wiki-generation-design.md`.
> Scope basis: complete the AI half of wiki generation — a prompt-driven LLM narrative provider and an operational agent skill that drives the existing CLI pipeline.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — AI narrative provider

- [x] WI1 LLM provider + prompt templates (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `tools/wiki-gen/lib/llm-provider.mjs`, `tools/wiki-gen/prompts/`, config seam, CLI `--provider` selection, mock-backed tests; no live endpoint probe)

### M1 — Operational skill

- [x] WI2 wiki generation agent skill (Owner: `docs/design/wiki-generation-design.md`; Deliverable: `.agents/skills/nop-wiki/SKILL.md` driving plan→generate→check→publish with human ruling; deps: WI1)

## Framework / Platform Reuse

- The deterministic provider seam, evidence adapters, renderer locate-before-write gate, publish/trust states, canonical operations and MCP read tools from `wiki-generation-roadmap.md` are already delivered and reused as-is.
- Model configuration follows the existing `models.<role>` + `adapter: openai-compat` convention in `tools/ingest-pipeline/config.default.yaml`; the wiki package implements its own client locally (no cross-package import).
- Operational skill naming and boundaries follow `.agents/skills/README.md` (`nop-` prefix, under ~120 lines, no business logic).

## Current Baseline

- `tools/wiki-gen` generates deterministic draft pages through a provider seam whose only implementation is `createDeterministicProvider`; no prompt, LLM client, model config, or agent skill exists.
- The renderer already validates every provider-produced assertion against resolved evidence and refuses unlocated quotes, so an LLM provider cannot bypass the gate.
- `wiki-generation-roadmap.md` is complete (6/6); this roadmap adds only the AI content layer and its operator-facing orchestration.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2
```

## Cross-Cutting

- Default generation stays offline/deterministic; an LLM provider is selected explicitly and never called during ordinary test or doc-check runs.
- No live model endpoint is provisioned or probed by AI; endpoint config and credentials are operator-owned, matching the `ask first` protected area in `docs/context/ai-autonomy-policy.md`.
- Prompts must require verbatim quotes and only supplied evidence URIs; the renderer's locate-before-write remains the final authority.
- One work item = one plan under `docs/plans/wiki-ai-generation/`, with independent draft review, execution, and closure audit by distinct agents.
- Verification commands come from `docs/context/project-context.md`; no placeholder command is a baseline.

## Deep Audit Record
