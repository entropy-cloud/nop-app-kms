#!/usr/bin/env bash
# nop-cli launcher — rendered by packages/kms-ingest/deploy/install-nop-cli.mjs.
# Do not edit the installed copy: reinstall to upgrade.
set -euo pipefail

NOP_CLI_JAR="${NOP_CLI_JAR:-{{NOP_CLI_JAR_PATH}}}"
export NOP_CLI_JAR
# Operator JVM flags. Never put -Xmx here: the ingest engine derives the heap
# cap from engines.office.jvm-max-heap-mb and appends it.
export NOP_CLI_OPTS="${NOP_CLI_OPTS:-}"

if [ ! -f "$NOP_CLI_JAR" ]; then
    echo "nop-cli: jar not found at $NOP_CLI_JAR" >&2
    echo "         reinstall with: node packages/kms-ingest/deploy/install-nop-cli.mjs --jar <path>" >&2
    exit 127
fi

if [ -n "${JAVA_HOME:-}" ] && [ -x "$JAVA_HOME/bin/java" ]; then
    JAVA="$JAVA_HOME/bin/java"
elif command -v java >/dev/null 2>&1; then
    JAVA=java
else
    echo "nop-cli: no java found. Set JAVA_HOME to a JDK 22+ installation." >&2
    exit 127
fi

# shellcheck disable=SC2086
exec "$JAVA" ${NOP_CLI_OPTS:-} -jar "$NOP_CLI_JAR" "$@"
