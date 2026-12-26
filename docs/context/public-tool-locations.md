# Public Tool Locations (this machine)

Machine-level tools and models live on the external disk, not in the repo: the AI deployment
roots are aggregated under the canonical home link `~/ai-stack` (see the `${...}` variables
below and `.env.example`; `~/ai`, `~/workspace`, `~/projects`, `~/sources` are the other
canonical links).
This file is the single place that records the paths used by `tools/ingest-pipeline`
and `packages/kms-search`. Service scripts/models are machine-level; the repo only reads them.
Concrete values are NOT recorded here: they come from the gitignored `.env` / environment
variables (`${LLM_SERVERS_ROOT}`, `${MODELS_ROOT}`, `${OMLX_MODELS_ROOT}`, `${KMS_SHARED_ROOT}`,
`${DATA_ROOT}`, `${OMLX_SSD_CACHE}`; template `.env.example`).

## NOP install root

`~/nop-dist` is the machine-level NOP install area. Each tool lives in a self-contained
subdirectory named after its source repo, each with its own `MANIFEST.md` recording provenance
(source repo, artifact sha256, migration date, original path, rollback command) and bak jars
under `versions/`; each tool starts/stops itself (no unified supervisor).

| Tool | Install dir | Compatibility symlink |
| --- | --- | --- |
| nop-ib (compile/test service) | `~/nop-dist/nop-ib/` | `~/nop-ib` → `~/nop-dist/nop-ib` |
| nop-cli | `~/nop-dist/nop-cli/` | `~/.nop/cli` → `~/nop-dist/nop-cli` |
| nop-git | `~/nop-dist/nop-git/` | `~/nop-git` → `~/nop-dist/nop-git` |
| kms service packages | `~/nop-dist/nop-app-kms/` | — (per-package deploy contract, see its `MANIFEST.md`) |

`~/nop-dist/nop-app-kms/` hosts the SINGLE-APP deployment product (M2-WI3 swap of the
workspace `pnpm pack:dist` artifact): one directory, one start/stop (`bin/kms serve
start|stop|status --confirm`), one port (8130), one token (`env.kms`, mode 600, outside
the repo). Its `MANIFEST.md` records provenance (pack source, per-package lockfile
sha256s), the deployed layout, and the rollback pointer
(`~/nop-dist/.backup-2026-12-27/nop-app-kms-prev/` — the pre-swap two-service deployment,
kept while the single-app form is active). The retired form — symlink-deployed
pdf-pipeline plus the packed knowledge-query on 8120, with `bin/pdf-pipeline` /
`bin/knowledge-query` wrappers — is no longer present and port 8120 is not restarted.

## Service control scripts

| Tool | CLI / control script | Notes |
| --- | --- | --- |
| oMLX (LLM + embeddings) | `${LLM_SERVERS_ROOT}/bin/omlx` (`{start\|stop\|restart\|status\|logs}`) | symlink farm in `${LLM_SERVERS_ROOT}/bin/`; PATH is added in `~/.zshrc` |
| StartLux decision | `${LLM_SERVERS_ROOT}/bin/startlux` | same control verbs |
| both | `${LLM_SERVERS_ROOT}/bin/llmctl {status\|start\|stop\|restart\|logs\|test} [omlx\|startlux\|all]` | preferred single entry point |
| MinerU CLI | `tools/ingest-pipeline/vendor/mineru-venv/bin/mineru`（repo 内 venv；config 默认值即此路径，无需 `MINERU_CLI`） | MinerU 4.0.12 / Python 3.14.3；`engines.converter.endpoint` 默认 `${MINERU_CLI:-vendor/mineru-venv/bin/mineru}`（相对 pipeline 项目根） |

`which mineru` fails in a plain shell: the executable is inside a venv, not on PATH.
Always invoke it by repo-relative path or set `MINERU_CLI`. Never record another project's
venv path here — the venv this pipeline uses lives under `tools/ingest-pipeline/vendor/`.

## Model weights / endpoints

| Component | Model | Location | Endpoint |
| --- | --- | --- | --- |
| StartLux decision | `StartLux-Decision-v1.1-27B-AutoThink` (Q8_0 + mmproj) | `${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink-GGUF/` + `${MODELS_ROOT}/StartLux-Decision-v1.1-27B-AutoThink/` | `http://127.0.0.1:8090/v1/systemone` |
| llama.cpp backend (internal) | same GGUF | same | `http://127.0.0.1:8081` |
| oMLX generation | `Jundot--Qwen3.8-27B-oQ4e-mtp` | `${OMLX_MODELS_ROOT}/Jundot--Qwen3.8-27B-oQ4e-mtp/` | `http://127.0.0.1:8091/v1` |
| oMLX embeddings | `Qwen3-Embedding-0.6B` (1024 dim) | `${OMLX_MODELS_ROOT}/Qwen3-Embedding-0.6B/` | `http://127.0.0.1:8091/v1/embeddings` |
| oMLX SSD KV cache | — | `${OMLX_SSD_CACHE}` | — |
| oMLX settings | — | `~/.omlx/settings.json`, `~/.omlx/model_settings.json` | — |

Token: `${LLM_SERVERS_ROOT}/.llm-token` (mode 600). Both oMLX and StartLux use the same value;
it is the Bearer token for LAN clients too (value intentionally not recorded here — read the file).
`packages/kms-search` reads it automatically via `UPSTREAM_TOKEN_FILE` in `packages/kms-search/src/config.ts`
(override: `NOP_LLM_TOKEN_FILE`); do not hard-code it in YAML.

Service bind / LAN access: oMLX (`:8091`) and StartLux decision (`:8090`) bind `0.0.0.0` by
default; the internal llama.cpp backend (`:8081`) is loopback-only. LAN address of this machine
is `http://192.168.31.253:<port>` (`en1`); clients send `Authorization: Bearer <token>` from the
file above. `/health` needs no token. Full curl examples and startup/shutdown are in
`docs/handbook/local-model-deployment.md` §2.1 and §5.

## Decision model profiles

`models.classifier` drives S1 classification and S6 verdict. Two local decision backends
work through the same role contract; the wire/protocol seam is owned by
`docs/design/decision-model-adapter-design.md`.

| Profile | `adapter` | `endpoint` | `model` | Default? |
| --- | --- | --- | --- | --- |
| A — StartLux | `startlux` | `${STARTLUX_URL:-http://127.0.0.1:8090}` | `StartLux-Decision-v1.1-27B-AutoThink` | no (operator `--config` override) |
| B — oMLX d3-flash | `systemone` | `${OMLX_URL:-http://127.0.0.1:8091}` | `vllm-sr--d3-flash` | yes (shipped default) |

Profile B requires `model` on the wire (oMLX `SystemOneRequest.model` is required);
the `systemone` adapter injects it, while `startlux` sends `state`/`questions` verbatim.
The shipped `config.default.yaml` uses profile B (d3-flash) as the default decision backend;
switching to profile A is a deep-merged `--config` override.

## MinerU public storage (external disk)

MinerU's doclib, model cache and parse output MUST stay on the external disk in a shared location:

| Path | Purpose |
| --- | --- |
| `${KMS_SHARED_ROOT}/mineru-home/` | `MINERU_HOME` — doclib.db, socket, logs, config overrides |
| `${KMS_SHARED_ROOT}/mineru-home/models` | symlink to the already-downloaded model cache (`~/.mineru/models`) |
| `${KMS_SHARED_ROOT}/mineru-output/` | `mineru parse --output <dir>` artifacts |
| `${KMS_SHARED_ROOT}/kms-ingest-test/` | scratch `analyzed/` workdir for pipeline validation runs |

Setup (do this before starting the MinerU server or running the pipeline):

```bash
export MINERU_HOME=${KMS_SHARED_ROOT}/mineru-home
MINERU=tools/ingest-pipeline/vendor/mineru-venv/bin/mineru   # repo-relative
mkdir -p "$MINERU_HOME" ${KMS_SHARED_ROOT}/mineru-output
ln -sfn ~/.mineru/models "$MINERU_HOME/models"
$MINERU config set parse_server.local.mode managed   # local parse instead of mineru.net
$MINERU server restart
$MINERU config show | grep local.mode                # expect: managed [override]
```

Then invoke the ingest pipeline with the machine-level CLI and home:

```bash
MINERU_HOME=${KMS_SHARED_ROOT}/mineru-home \
node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir> --until S5
```

## Verification (real commands)

```bash
llmctl status                                   # expect oMLX running (StartLux optional, only for the fallback profile)
TOKEN=$(cat ${LLM_SERVERS_ROOT}/.llm-token)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8091/v1/models
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3-Embedding-0.6B","input":["probe"]}' \
  http://127.0.0.1:8091/v1/embeddings | head -c 200
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"vllm-sr--d3-flash","state":"x","questions":{"q":{"type":"noul","instructions":"ok?"}}}' \
  http://127.0.0.1:8091/v1/systemone | head -c 200   # default decision backend
MINERU_HOME=${KMS_SHARED_ROOT}/mineru-home \
  tools/ingest-pipeline/vendor/mineru-venv/bin/mineru server status
```
