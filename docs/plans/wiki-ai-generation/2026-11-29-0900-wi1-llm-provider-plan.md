---
status: active
mission: wiki-ai-generation
work-item: M0-WI1
verify: [wiki-test, doc-check, golden]
---

# 2026-11-29-0900-wi1-llm-provider-plan WI1 LLM narrative provider and prompts

> Source: `docs/roadmaps/wiki-ai-generation-roadmap.md`, `docs/design/wiki-generation-design.md` §Interfaces
> Related: `docs/plans/wiki-generation/2026-11-28-1060-wi4-generate-gate-plan.md`

## Current Baseline

- `tools/wiki-gen/lib/provider.mjs` defines the narrative seam `provide({page, evidence}) → {lead, sections, diagrams}`; only `createDeterministicProvider` exists and `cli.mjs` always uses it.
- `lib/render.mjs` already rejects summary evidence, unresolved anchors and quotes that `matchEvidence` cannot locate, so any provider output passes through the same gate.
- `tools/ingest-pipeline/config.default.yaml` establishes the model convention: `models.<role>` with `adapter: openai-compat`, `endpoint`, `model`, `params`, `chat_template_kwargs`, `timeout-ms` and `${ENV:-fallback}` interpolation; its `openai-compat.mjs` uses system + userPrefix + userData assembly.
- No prompt file, model config, LLM client or live-endpoint call exists in `tools/wiki-gen`.

## Goals

- Land an OpenAI-compatible narrative provider for wiki-gen that is selected explicitly (`--provider llm`) and never called in default/test runs.
- Land prompt templates that require verbatim quotes drawn only from supplied evidence URIs and a strict JSON output contract matching `assertNarrative`.
- Land a model config seam following the existing `models.narrator` convention, with env interpolation and bearer-token support.
- Prove with mocked HTTP that the provider, prompt contract, renderer refusal path and telemetry hook work without a live model endpoint.

## Non-Goals

- No live endpoint provisioning or probe; no credential handling beyond reading an existing env token. Operator owns endpoint config (protected `ask first` area).
- No change to renderer/gate/publish semantics, no new canonical operation, no agent skill (WI2).
- No new external dependency or pnpm root; Node builtins only.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/wiki-generation-design.md`, `docs/context/codebase-map.md`
- Skill Selection Basis: `Skill: none` — provider implementation and prompt authoring; no method skill changes the approach.

## Infrastructure And Config Prereqs

- Runtime: Node.js ESM >= 25, Node builtins only; `fetch` from Node global with injectable `fetchImpl`.
- `tools/wiki-gen/config.default.yaml`: `models.narrator` with `adapter: openai-compat`, `endpoint: ${OMLX_URL:-http://127.0.0.1:8091}`, `model`, `params`, `chat_template_kwargs`, `timeout-ms`.
- `wiki-test`: `node --test tools/wiki-gen/tests/*.test.mjs`.
- `doc-check`: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`.
- `golden`: `git diff --exit-code -- tools/knowledge-query/tests/fixtures/golden-legacy.json`.
- Verification uses mock `fetchImpl`; no real model call.

## Phase 1 — Prompt templates and model config

Targets: `tools/wiki-gen/prompts/page-system.md`, `tools/wiki-gen/prompts/page-user.md`, `tools/wiki-gen/config.default.yaml`
Skill: none

- [x] Add: system prompt defining the output contract `{lead, sections:[{title, statements:[{uri, quote}]}], diagrams:[...]}`, verbatim-quote-only rule, no invented URIs, no summary evidence, bounded statements per section, and symbol-level diagram rule.
- [x] Add: user prompt template with stable prefix (`userPrefix`) and dynamic evidence payload (`userData`) so repeated calls share a byte-identical prefix.
- [x] Add: `models.narrator` config block following the ingest convention with env interpolation and no embedded credential.
- [x] Proof: tests assert prompt files exist, contain the contract tokens, and config parses/interpolates with defaults and overrides.

Exit Criteria:

- [x] A provider cannot instruct the model to write provenance, trust stamps or state; prompts only request narrative.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 2 — OpenAI-compatible provider

Targets: `tools/wiki-gen/lib/llm-provider.mjs`
Skill: none

- [x] Add: `createLlmProvider(modelConfig, {fetchImpl, prompts})` calling `${endpoint}/v1/chat/completions` with system + userPrefix + userData assembly, injectable bearer token from env, timeout and `chat_template_kwargs`.
- [x] Add: strict response parsing (strip optional code fence, `JSON.parse`, `assertNarrative`) with explicit, stable error codes for malformed JSON and protocol errors.
- [x] Add: `loadNarratorConfig(path)` with `${VAR}` / `${VAR:-fallback}` interpolation and no cross-package import.
- [x] Proof: mock-fetch tests cover happy path, malformed JSON, missing message content, token header, timeout propagation, and quote-refusal handoff through `renderPage`.

Exit Criteria:

- [x] No provider implementation calls the network unless a `fetchImpl`/config is explicitly supplied by the caller.
- [x] `node --test tools/wiki-gen/tests/*.test.mjs` passes with new cases.

## Phase 3 — CLI selection and documentation

Targets: `tools/wiki-gen/cli.mjs`, `docs/design/wiki-generation-design.md`, `docs/context/codebase-map.md`
Skill: none

- [x] Add: `--provider llm|deterministic` (default deterministic) and `--config <path>` on `generate`; refusal with exit 2 when `llm` is selected but config/prompt files are missing.
- [x] Add: owner-doc update describing the LLM provider, prompt files, config seam and explicit selection; keep the operator-only boundary and no-agent-trigger rule.
- [x] Decision: live endpoint provisioning/probe is out of scope and operator-owned per `docs/context/ai-autonomy-policy.md` (`ask first`). Choice: expose only a config seam and env token; alternatives considered were an ingest cross-package adapter (rejected: new dependency/coupling) and a built-in endpoint probe (rejected: protected area). Residual risk: an operator must supply a reachable endpoint and token; a bad config fails closed with exit 2.
- [x] Proof: run `wiki-test`, `doc-check`, `golden` and record exit codes.

Exit Criteria:

- [x] Default behavior stays offline and byte-identical; all three verification commands pass.
- [x] Roadmap WI1 checkbox untouched until closure audit.

## Draft Review Record

- dispatch review #review-20261129-090000-2026-11-29-0900-wi1-llm-provider-plan-1-1234abcd to ses_ddb91f0e9ffeMf0O1bzSZUZBXm

- 2026-11-29：iteration 1，共识 pass #review-20261129-090000-2026-11-29-0900-wi1-llm-provider-plan-1-1234abcd

## Verification

- pass wiki-test 20261129-090000 exit=0
- pass doc-check 20261129-090000 exit=0
- pass golden 20261129-090000 exit=0

## Closure

- dispatch audit #audit-20261129-090000-2026-11-29-0900-wi1-llm-provider-plan-1-5678ef01 to ses_ddb8b8364ffeGuTg3JQCmSezud

- accepted #audit-20261129-090000-2026-11-29-0900-wi1-llm-provider-plan-1-5678ef01: WI1 closure audit PASS — 86/86 wiki-gen tests pass (node --test exit=0), doc-check exit=0, golden diff exit=0; mock-fetch only, no live endpoint; golden untouched; executor/reviewer/auditor distinct; roadmap WI1 left unchecked.

## Execution

- Executor: ses_ddb905104ffe9yD4P9D6CFY4JK

## Deferred But Adjudicated

### Agent skill orchestration

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI1 delivers the provider; driving it from an operational skill is WI2.
- Successor Required: `yes` — WI2.

### Live endpoint provisioning and probe

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: LLM endpoint provisioning is an `ask first` protected area in `docs/context/ai-autonomy-policy.md`; the operator owns endpoint and token and this change only consumes that config. No probe, credential handling or live call is performed by any test or default run.
- Successor Required: `no` — operator-owned, not an AI work item.
