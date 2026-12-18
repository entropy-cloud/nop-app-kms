# Decision Model Adapter Design

## Purpose

Define the contract for the `classifier` and other typed-decision roles so that **two local
decision backends** work through the same role abstraction without changing the S1/S6 stages:

- **StartLux** — a fixed-model decision server at `http://127.0.0.1:8090/v1/systemone`
  (weight baked into the server, request body carries only `state` + `questions`).
- **oMLX decision models** (`vllm-sr--d3-flash`, `vllm-sr--d3`) — multi-model decision engine at
  `http://127.0.0.1:8091/v1/systemone` whose request body **requires a `model` field**.

This doc owns the adapter/protocol seam only. The model endpoint inventory stays in
`docs/context/public-tool-locations.md`; the S1/S6 decision semantics stay in
`docs/design/kms-improvement-design.md` and the stage prompts; provider registry mechanics are
implemented in `tools/ingest-pipeline/src/core/providers.mjs`.

## Why This Exists (Evidence)

Live probe on this machine (2026-12-18):

- `POST :8091/v1/systemone` with `{"model":"vllm-sr--d3-flash","state":...,"questions":...}`
  returns the **same shape** as StartLux:
  `answers.<q>.{type, choice, confidence, probabilities}` for `choice`, `answers.<q>.{noul}` for
  `noul`, plus `usage.{input_tokens,output_tokens}`.
- Without `model`, oMLX returns `422 body -> model: Field required` (Pydantic
  `SystemOneRequest.model: str` is required — see `omlx/api/systemone_models.py`).
- StartLux `:8090` was stopped; oMLX `:8091` is the live decision-capable service.
- `POST :8091/v1/chat/completions` with a decision model is explicitly rejected:
  `Model ... is not an LLM / chat model. Use /v1/systemone for decision models.`
- oMLX `d3-flash` decision latency measured ~0.21 s/question vs StartLux ~0.49 s/question.

Therefore a config-only swap is impossible (the adapter does not inject `model`), and a
chat/completions adapter is wrong (decision models are not chat models).

## Contract

### DecisionProvider (unchanged)

`decide(requestObj) -> parsed decision JSON`, where `requestObj` is the YAML body from the
`systemone` prompt fence (`state` + `questions`). Stages S1/S6 consume
`decision.answers.<q>.{choice,confidence,probabilities|noul}` and do not care which backend
answered. This contract is stable.

### Adapters

| Adapter id | Backend | Request to `/v1/systemone` | Required config |
|---|---|---|---|
| `startlux` | StartLux fixed-model server | `requestObj` verbatim (no `model`) | `endpoint` |
| `systemone` | oMLX multi-model decision engine | `{model, ...requestObj}` (`model` injected) | `endpoint`, `model` |

Both:
- POST to `<endpoint>/v1/systemone`.
- Resolve the bearer token via the shared `resolveLlmToken` precedence
  (config `api-key` → env → machine-local token file; implicit file token only for local endpoints).
- Map transport failures to `ProviderError` kinds `conn|timeout|http|protocol` (shared `requestJson`).
- Validate that the response has an `answers` object; otherwise throw `ProviderError('protocol', ...)`.

`systemone` must not mutate the caller's request object: it builds `{model: <config>, ...request}`
so an explicitly supplied `model` in a prompt body would still win (defensive; prompts never set it
today).

### Why two adapters instead of one

A single adapter that always injects `model` would send an unexpected field to StartLux. Keeping
`startlux` byte-stable protects the existing golden/fixture-backed pipeline runs; adding
`systemone` isolates the oMLX-specific requirement. The two adapters share a small helper file so
the POST/auth/error logic is implemented once.

## Config Wiring

`models.classifier` is the role that drives S1 classification and S6 verdict. Two supported
profiles:

```yaml
# profile A — StartLux (existing behaviour, unchanged)
classifier:
  adapter: startlux
  endpoint: ${STARTLUX_URL:-http://127.0.0.1:8090}
  model: StartLux-Decision-v1.1-27B-AutoThink   # descriptive; not sent on the wire
  timeout-ms: 120000
  confidence_floor: 0.6

# profile B — oMLX d3-flash (new)
classifier:
  adapter: systemone
  endpoint: ${OMLX_URL:-http://127.0.0.1:8091}
  model: vllm-sr--d3-flash                      # sent on the wire, required by oMLX
  timeout-ms: 120000
  confidence_floor: 0.6
```

`validateConfig`/`resolveModelRole` already require `adapter`, `endpoint`, `model` for every
role; no schema change is needed. The shipped `config.default.yaml` uses profile B (oMLX
d3-flash) as the default decision backend — an operator decision recorded in the daily log.
Profile A (StartLux) remains fully supported as a deep-merged `--config` override for operators
who need the StartLux decision model, consistent with the existing `ask first` endpoint-provisioning
boundary.

`arbiter`, `summarizer`, `vision`, `namer` and the embedding/re-ranker channels are unaffected:
they are generative/OpenAI-compatible roles and keep pointing at `:8091`.

## Verification Contract

- Offline (node --test): a fake-fetch test proves `systemone` posts to the configured
  `/v1/systemone` with `body.model === config.model`, forwards `state`/`questions`, resolves the
  bearer token from the token file, and maps `conn|timeout|http|protocol` errors. Existing
  `startlux` tests must still pass unchanged (no `model` injected).
- Live smoke (operator, not an automated gate): real `POST :8091/v1/systemone` with
  `vllm-sr--d3-flash` returns a `choice` with calibrated `confidence`/`probabilities` and a `noul`
  in `[0,1]`. The live probe is recorded in the plan/log, never wired into unit tests.

## Non-Goals

- No change to S1/S6 prompts, arbitration/voting logic, or `state.yaml` contract.
- No change to StartLux server or oMLX server (`/Volumes/data2` is machine-level, out of repo).
- No new remote endpoint; no change to token precedence.
- Both profiles remain available; the default is d3-flash, StartLux via `--config` override.
