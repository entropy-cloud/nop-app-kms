#!/usr/bin/env bash
# run-pdf-pipeline.sh — load the deployment env file and exec the service.
#
# launchd does not read a shell profile, so the env file is the single place
# for deployed values; a missing env file is a refusal, never a silent start
# on defaults.

set -euo pipefail

ENV_FILE="${PDF_PIPELINE_ENV_FILE:-$HOME/.config/pdf-pipeline/env}"

if [ ! -f "$ENV_FILE" ]; then
  echo "pdf-pipeline: env file not found: $ENV_FILE" >&2
  echo "pdf-pipeline: refusing to start on defaults; create it from deploy/env.example" >&2
  exit 2
fi

set -a
# shellcheck disable=SC1090
. "$ENV_FILE"
set +a

if [ -n "${PDF_PIPELINE_NODE:-}" ]; then
  if [ ! -x "$PDF_PIPELINE_NODE" ]; then
    echo "pdf-pipeline: PDF_PIPELINE_NODE is not executable: $PDF_PIPELINE_NODE" >&2
    exit 2
  fi
  NODE_BIN="$PDF_PIPELINE_NODE"
elif command -v node >/dev/null 2>&1; then
  NODE_BIN="$(command -v node)"
else
  NODE_BIN=""
  for candidate in /opt/homebrew/bin/node /usr/local/bin/node /usr/bin/node; do
    if [ -x "$candidate" ]; then
      NODE_BIN="$candidate"
      break
    fi
  done
  if [ -z "$NODE_BIN" ]; then
    echo "pdf-pipeline: cannot find node (set PDF_PIPELINE_NODE or put node on PATH)" >&2
    exit 2
  fi
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)" # -P: resolve the nop-dist package symlink so up-walk lands on the real repo root
REPO_ROOT="$(cd "$SCRIPT_DIR/../../.." && pwd -P)"
cd "$REPO_ROOT"

exec "$NODE_BIN" packages/kms-ingest/server.mjs serve "$@"
