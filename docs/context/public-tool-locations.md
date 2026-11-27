# Public Tool Locations (this machine)

Machine-level tools and models live on the external disk (`/Volumes/data`), not in the repo.
This file is the single place that records the concrete paths used by `tools/ingest-pipeline`
and `tools/knowledge-query`. Service scripts/models are machine-level; the repo only reads them.

## Service control scripts

| Tool | CLI / control script | Notes |
| --- | --- | --- |
| oMLX (LLM + embeddings) | `/Volumes/data/llm-servers/bin/omlx` (`{start\|stop\|restart\|status\|logs}`) | symlink farm in `/Volumes/data/llm-servers/bin/`; PATH is added in `~/.zshrc` |
| StartLux decision | `/Volumes/data/llm-servers/bin/startlux` | same control verbs |
| both | `/Volumes/data/llm-servers/bin/llmctl {status\|start\|stop\|restart\|logs\|test} [omlx\|startlux\|all]` | preferred single entry point |
| MinerU CLI | `/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru` | MinerU 4.0.12 / Python 3.14.3; pass via `MINERU_CLI` env var to the ingest pipeline |

`which mineru` fails in a plain shell: the executable is inside a project venv, not on PATH.
Always invoke it by absolute path or set `MINERU_CLI`.

## Model weights / endpoints

| Component | Model | Location | Endpoint |
| --- | --- | --- | --- |
| StartLux decision | `StartLux-Decision-v1.1-27B-AutoThink` (Q8_0 + mmproj) | `/Volumes/data/models/StartLux-Decision-v1.1-27B-AutoThink-GGUF/` + `/Volumes/data/models/StartLux-Decision-v1.1-27B-AutoThink/` | `http://127.0.0.1:8090/v1/systemone` |
| llama.cpp backend (internal) | same GGUF | same | `http://127.0.0.1:8081` |
| oMLX generation | `Jundot--Qwen3.8-27B-oQ4e-mtp` | `/Volumes/data/omlx-models/Jundot--Qwen3.8-27B-oQ4e-mtp/` | `http://127.0.0.1:8091/v1` |
| oMLX embeddings | `Qwen3-Embedding-0.6B` (1024 dim) | `/Volumes/data/omlx-models/Qwen3-Embedding-0.6B/` | `http://127.0.0.1:8091/v1/embeddings` |
| oMLX SSD KV cache | — | `/Volumes/data/omlx-ssd-cache` | — |
| oMLX settings | — | `~/.omlx/settings.json`, `~/.omlx/model_settings.json` | — |

Token: `/Volumes/data/llm-servers/.llm-token` (mode 600). Both oMLX and StartLux use the same value.
`tools/knowledge-query` reads it automatically via `UPSTREAM_TOKEN_FILE` in `tools/knowledge-query/src/config.ts`
(override: `NOP_LLM_TOKEN_FILE`); do not hard-code it in YAML.

## MinerU public storage (external disk)

MinerU's doclib, model cache and parse output MUST stay on the external disk in a shared location:

| Path | Purpose |
| --- | --- |
| `/Volumes/data/kms-shared/mineru-home/` | `MINERU_HOME` — doclib.db, socket, logs, config overrides |
| `/Volumes/data/kms-shared/mineru-home/models` | symlink to the already-downloaded model cache (`~/.mineru/models`) |
| `/Volumes/data/kms-shared/mineru-output/` | `mineru parse --output <dir>` artifacts |
| `/Volumes/data/kms-shared/kms-ingest-test/` | scratch `analyzed/` workdir for pipeline validation runs |

Setup (do this before starting the MinerU server or running the pipeline):

```bash
export MINERU_HOME=/Volumes/data/kms-shared/mineru-home
MINERU=/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru
mkdir -p "$MINERU_HOME" /Volumes/data/kms-shared/mineru-output
ln -sfn ~/.mineru/models "$MINERU_HOME/models"
$MINERU config set parse_server.local.mode managed   # local parse instead of mineru.net
$MINERU server restart
$MINERU config show | grep local.mode                # expect: managed [override]
```

Then invoke the ingest pipeline with the machine-level CLI and home:

```bash
MINERU_HOME=/Volumes/data/kms-shared/mineru-home \
MINERU_CLI=/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru \
node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir> --until S5
```

## Verification (real commands)

```bash
llmctl status                                   # expect oMLX + StartLux running
TOKEN=$(cat /Volumes/data/llm-servers/.llm-token)
curl -s -H "Authorization: Bearer $TOKEN" http://127.0.0.1:8091/v1/models
curl -s -H "Authorization: Bearer $TOKEN" -H 'Content-Type: application/json' \
  -d '{"model":"Qwen3-Embedding-0.6B","input":["probe"]}' \
  http://127.0.0.1:8091/v1/embeddings | head -c 200
MINERU_HOME=/Volumes/data/kms-shared/mineru-home \
  /Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru server status
```
