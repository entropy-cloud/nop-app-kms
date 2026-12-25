#!/usr/bin/env bash
# offline-install.sh — install the locked JS dependency set from a local pnpm
# store and the pinned nop-cli jar, then verify both. No network access:
# pnpm runs with --offline and the jar is a local file.
#
# Usage: offline-install.sh --jar <nop-cli.jar> --store <pnpm-store-dir> [--dry-run]
#
# pnpm is a prerequisite. Node 25 does not ship corepack, so a fresh machine
# installs it online once: npm i -g pnpm
# MinerU is provisioned per machine by its own guide (linked at the end); it is
# not part of this script.

set -euo pipefail

REPO_ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../.." && pwd)"
JAR=""
STORE=""
DRY_RUN=0

usage() {
  cat <<'EOF'
Usage: offline-install.sh --jar <nop-cli.jar> --store <pnpm-store-dir> [--dry-run]

  --jar <path>    local nop-cli jar (never downloaded)
  --store <dir>   seeded pnpm store directory
  --dry-run       print the commands instead of running them
EOF
}

while [ $# -gt 0 ]; do
  case "$1" in
    --jar)
      [ $# -ge 2 ] || { echo "offline-install: --jar needs a value" >&2; exit 2; }
      JAR="$2"
      shift 2
      ;;
    --store)
      [ $# -ge 2 ] || { echo "offline-install: --store needs a value" >&2; exit 2; }
      STORE="$2"
      shift 2
      ;;
    --dry-run)
      DRY_RUN=1
      shift
      ;;
    -h|--help)
      usage
      exit 0
      ;;
    *)
      echo "offline-install: unknown argument: $1" >&2
      usage >&2
      exit 2
      ;;
  esac
done

[ -n "$JAR" ] || { echo "offline-install: --jar <path> is required" >&2; exit 2; }
[ -n "$STORE" ] || { echo "offline-install: --store <dir> is required" >&2; exit 2; }
[ -f "$JAR" ] || { echo "offline-install: jar not found: $JAR" >&2; exit 2; }

if [ ! -d "$STORE" ] || [ -z "$(ls -A "$STORE" 2>/dev/null)" ]; then
  echo "offline-install: pnpm store is missing or empty: $STORE" >&2
  echo "offline-install: seed it on a connected machine with: pnpm -C tools/ingest-pipeline fetch --store-dir <dir>" >&2
  exit 2
fi

if ! command -v pnpm >/dev/null 2>&1; then
  echo "offline-install: pnpm is required (Node 25 does not ship corepack)." >&2
  echo "offline-install: install it once with network access: npm i -g pnpm" >&2
  exit 2
fi

run() {
  if [ "$DRY_RUN" -eq 1 ]; then
    printf '+ %s\n' "$*"
  else
    "$@"
  fi
}

cd "$REPO_ROOT"

# The only pnpm-lock.yaml of the toolchain lives in tools/ingest-pipeline.
run pnpm -C tools/ingest-pipeline install --offline --frozen-lockfile --store-dir "$STORE"
run node tools/pdf-pipeline/deploy/install-nop-cli.mjs --jar "$JAR"
run node tools/pdf-pipeline/deploy/install-nop-cli.mjs --verify
run node tools/ingest-pipeline/cli.mjs --doctor --json

echo "offline-install: done. MinerU is provisioned per machine: see docs/references/local-model-deployment.md and docs/context/public-tool-locations.md" >&2
