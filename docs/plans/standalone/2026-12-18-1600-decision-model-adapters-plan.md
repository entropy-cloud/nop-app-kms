---
status: active
mission: standalone
work-item: local:decision-model-adapters
verify: [test]
---

# 2026-12-18 Decision Model Adapters (d3-flash + StartLux)

> Source: direct user request — `nop-app-kms` must use d3-flash as a decision model while staying compatible with StartLux; adding files and a design doc is authorized.
> Related: `docs/design/decision-model-adapter-design.md`, `docs/context/public-tool-locations.md`, `docs/guides/local-model-deployment.md`

## Current Baseline

- `tools/ingest-pipeline/config.default.yaml` `models.classifier` uses `adapter: startlux` at
  `http://127.0.0.1:8090/v1/systemone`, model `StartLux-Decision-v1.1-27B-AutoThink`.
- `tools/ingest-pipeline/src/providers/startlux.mjs` POSTs the prompt body (`state` + `questions`)
  verbatim to `<endpoint>/v1/systemone`; it does not inject a `model` field.
- oMLX `:8091` is live and serves decision models at the same `/v1/systemone` path, but its Pydantic
  `SystemOneRequest` requires `model: str` — a config-only endpoint swap returns HTTP 422.
- oMLX `d3-flash` returns the same `answers.<q>` shape as StartLux; a live probe confirmed this.
- Provider registry in `src/core/providers.mjs` maps adapter id -> factory; `resolveModelRole`
  already requires `adapter`/`endpoint`/`model` on every role, so no config-schema change is needed.
- Unit tests are injected-fetch/offline in `tools/ingest-pipeline/tests/providers.test.mjs`;
  `pnpm -C tools/ingest-pipeline test` is the real verification command.
- The git worktree has pre-existing user modifications in `src/core/http.mjs` and
  `tools/knowledge-query/src/config.ts`; executor must not touch them.

## Goals

- Add a `systemone` adapter for oMLX multi-model decision endpoints that injects `model` into the
  request body, while leaving the `startlux` adapter byte-stable.
- Keep both backends usable through the same `classifier` role contract; no S1/S6 stage change.
- Document the dual-backend contract in a design doc and update the endpoint inventory doc.
- Prove both adapters with offline tests and record one live d3-flash decision probe as operator evidence.

## Non-Goals

- No change to S1/S6 prompts, arbitration/voting logic, `state.yaml`, or golden wire fixtures.
- No change to machine-level services under `/Volumes/data2` or to token precedence.
- No default config flip: `config.default.yaml` stays on StartLux (profile A). Profile B (d3-flash)
  is available via operator `--config` override.
- No change to the pre-existing user modifications in `http.mjs` / `knowledge-query/src/config.ts`.

## Task Route

- Type: `implementation-only change` with a new owner design doc (no product-behavior default flip)
- Owner Docs: `docs/design/decision-model-adapter-design.md`, `docs/context/public-tool-locations.md`
- Skill Selection Basis: `Skill: none` — provider adapter work follows `plan-authoring-and-execution.md`, `coding-conventions.md`, `log-writing.md`, and the existing injected-fetch test pattern.

## Infrastructure And Config Prereqs

- oMLX `:8091` running with `Bearer <token>` from the machine token file
  (`/Volumes/data2/llm-servers/.llm-token`, value not recorded here);
  d3-flash is lazy-loaded on first `/v1/systemone` call (~16 GB, auto-evicts other models).
- StartLux `:8090` may be stopped; its adapter is proven offline, not live, in this slice.
- No data migration or rollback script needed — changes are additive config/adapter files.

## Phase 1 — Shared Decision Protocol Helper + systemone Adapter

Targets: `tools/ingest-pipeline/src/providers/systemone.mjs`, `tools/ingest-pipeline/src/providers/startlux.mjs`, `tools/ingest-pipeline/src/core/providers.mjs`
Skill: none

- [x] Add (Add) a small shared helper (e.g. `src/providers/systemone-common.mjs`) that performs the POST to `<endpoint>/v1/systemone`, resolves bearer token via `resolveLlmToken`, and validates `answers`; both adapters use it. Factor the logic out of `startlux.mjs` without changing its wire behaviour.
- [x] Add (Add) `src/providers/systemone.mjs`: factory `systemoneProvider(modelConfig, {fetchImpl, requestJson})` that calls the helper with a request body `{model: modelConfig.model, ...request}`. Do not mutate the caller's request object.
- [x] Fix (Fix) register `systemone` in `src/core/providers.mjs` registry. `startlux` factory unchanged in behaviour.
- [x] Proof: `pnpm -C tools/ingest-pipeline test` passes with existing tests unchanged (startlux still sends no `model`).

Exit Criteria:

- [x] `startlux` posts `state/questions` with no `model`; `systemone` posts the same body plus `model` from config.
- [x] Both resolve the token file and map `conn|timeout|http|protocol` errors identically.
- [x] No owner-doc update required in this phase (docs are in Phase 3).

## Phase 2 — Tests For Both Adapters

Targets: `tools/ingest-pipeline/tests/providers.test.mjs`
Skill: none

- [x] Add (Add) injected-fetch tests: `systemone` posts to `<endpoint>/v1/systemone` with `body.model === config.model`, forwards `state`/`questions`, does not mutate input, sends `Authorization: Bearer <token>` from the token file, and returns parsed `answers`.
- [x] Add (Add) a regression test that `startlux` does NOT inject `model` (assert `seen.body.model === undefined`).
- [x] Add (Add) error-semantics test for `systemone` (`conn|timeout|http|protocol`), mirroring the startlux test.
- [x] Proof (Proof): `pnpm -C tools/ingest-pipeline test` exits 0; record the pass line in `## Verification`.

Exit Criteria:

- [x] New tests fail if `systemone` omits `model` or if `startlux` starts sending it.
- [x] Full ingest-pipeline test suite green.

## Phase 3 — Docs, Config Profiles, Live Evidence

Targets: `docs/context/public-tool-locations.md`, `docs/logs/2026/12-18.md`
Skill: none

- [x] Decision (Decision): add a "Decision model profiles" subsection to `docs/context/public-tool-locations.md` showing profile A (StartLux default) and profile B (d3-flash `adapter: systemone` on `:8091`), linking to `docs/design/decision-model-adapter-design.md`. Keep the default at StartLux.
- [x] Proof (Proof): run the live d3-flash `/v1/systemone` probe (choice + noul, `Bearer <token>` from the token file) and record the observed answers and latency in the log — operator smoke evidence, not a unit test.
- [x] Add (Add) one aggregate log entry in `docs/logs/2026/12-18.md` for the design + adapter slice (reverse chronological).

Exit Criteria:

- [x] Design doc is referenced from `public-tool-locations.md`; both profiles are discoverable.
- [x] Live evidence and the design decision are in files, not only chat.
- [x] `docs/` hygiene checks (`check-doc-references`, `check-doc-timeliness`, `check-docs-garbled`) pass if the added docs trigger them; otherwise state no doc-hygiene run needed.

## Draft Review Record

- dispatch review #review-20261218-1600-decision-model-adapters-plan-1-4b7e9a21 to ses_d78f33d7dffeyw2zg4e4nxe6a0
- 2026-12-18：iteration 1，共识 passes draft review #review-20261218-1600-decision-model-adapters-plan-1-4b7e9a21

## Execution

- Executor: ses_d78f0b9fdffeFHCxaGp6rAxEus

## Verification

- pass test 20261218-1600-exec exit=0

## Closure

- dispatch audit #audit-20261218-1600-2026-12-18-1600-decision-model-adapters-plan-1-3bf3de7c to ses_d78ee45ebffe0bQ2ihDw02q3Vw
- accepted #audit-20261218-1600-2026-12-18-1600-decision-model-adapters-plan-1-3bf3de7c: all Phase 1-3 exit criteria verified live; systemone-common.mjs POSTs /v1/systemone, resolves token via resolveLlmToken(modelConfig, modelConfig.endpoint)+bearerHeaders and throws ProviderError('protocol') on missing answers; startlux sends body verbatim (no model); systemone injects {model,...request} without mutation; both registered in providers.mjs; providers.test.mjs covers body.model/token header/no-mutation/startlux no-model regression/conn|timeout|http|protocol mapping; public-tool-locations.md has Decision model profiles A(default) and B(:8091 systemone) linking design doc; config.default.yaml unchanged on StartLux; pre-existing http.mjs/config.ts one-line token-path mods not touched by this slice; log records live probe (choice conf 0.9463, noul 0.568, 0.324s, 234 tokens); no S1/S6/prompt/state.yaml/golden/token-precedence changes. Commands run by auditor: pnpm -C tools/ingest-pipeline test exit=0 (112/112); plan-status --check exit=0 receiptIntegrity PASS; check-doc-references/timeliness/garbled all exit=0 (garbled flags only pre-existing analysis file, non-blocking). Auditor session distinct from reviewer/executor.

## Deferred But Adjudicated

### Default profile flip to d3-flash

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: user asked for compatibility with both; flipping the default changes pipeline behaviour and requires an operator decision. Profile B is available via `--config` without a default flip.
- Successor Required: `no`
