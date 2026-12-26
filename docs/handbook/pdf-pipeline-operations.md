# PDF Pipeline Service Operations

> Operator runbook for the asynchronous PDF pipeline service: install, start, stop, verify, rotate tokens, read logs, back up, upgrade, size and troubleshoot one deployment.
> Related: `docs/architecture/pdf-pipeline-service.md` (the service contract), `packages/kms-ingest/README.md` (the package and client), `docs/handbook/local-model-deployment.md` and `docs/context/public-tool-locations.md` (MinerU and the model endpoints).

## Overview

One LAN host runs the unified KMS app; clients upload PDFs and download finished workdirs and run retrieval against the same corpus, so no client needs MinerU or a model endpoint.

```text
agent / CLI / curl ──HTTP──► kms-app unified service (:8130)
                               │ spawns
                               ▼
                        tools/ingest-pipeline/cli.mjs ──► workdir + ZIP      (ingest face)
                               │
                               ▼
                        analyzed/ corpus ──► SQLite FTS5 + vector retrieval  (search face, same process)
```

- The ingest face owns intake, the durable job queue, workers, packaging and delivery. Its data root is `doc-data/` (gitignored; renamed from `pipeline-data/`, M2-WI3 方案 B) and is separate from the knowledge corpus.
- The search face indexes `analyzed/` for retrieval and runs in the SAME process/port (`packages/kms-search`), so ingest and search share one token and one control face.
- MinerU, the decision model and the generation models are machine-level services; the pipeline only needs their configuration and the ingest CLI.

## Prerequisites

| Requirement | Check |
| --- | --- |
| Node.js >= 25 | `node --version` |
| JDK 22+ for nop-cli | `java -version` (or `$JAVA_HOME/bin/java -version`) |
| The nop-cli jar and launcher | `~/.nop/cli/bin/nop-cli --version` (installed by `packages/kms-ingest/deploy/install-nop-cli.mjs`) |
| The ingest CLI | `tools/ingest-pipeline/cli.mjs` exists |
| MinerU venv | `tools/ingest-pipeline/vendor/mineru-venv/bin/mineru` exists (and `MINERU_HOME` is set, see `docs/context/public-tool-locations.md`) |
| Model endpoints | the local model services are running (`docs/handbook/local-model-deployment.md`) |
| A writable data root | `mkdir -p doc-data` (or an absolute path in the env file) |
| A writable corpus root | `analyzed/` (only needed when publication is enabled) |
| A service manager | launchd on macOS, systemd on Linux |
| Zero npm dependencies | nothing to install for `packages/kms-ingest` |

`plutil` (macOS) lints the rendered plist. On Linux, `systemd-analyze verify` checks the rendered unit; it exists only on a Linux host.

## Install

Run these commands from the repository root; the wrapper and the service also use it as their working directory.

### 1. Create the env file

launchd (user service):

```bash
mkdir -p ~/.config/pdf-pipeline
cp packages/kms-ingest/deploy/env.example ~/.config/pdf-pipeline/env
chmod 600 ~/.config/pdf-pipeline/env
"${EDITOR:-vi}" ~/.config/pdf-pipeline/env
```

systemd (system unit):

```bash
sudo install -d -m 0755 /etc/pdf-pipeline
sudo install -m 0600 packages/kms-ingest/deploy/env.example /etc/pdf-pipeline/env
sudo "${EDITOR:-vi}" /etc/pdf-pipeline/env
```

Every value in the env file is optional. An empty value behaves like an unset variable.

### 2. Generate a token

```bash
openssl rand -hex 32
```

Paste the result into `PDF_PIPELINE_TOKEN` in the env file. A token is required when `PDF_PIPELINE_AUTH_REQUIRED=true` and always for a non-loopback bind (the service exits 2 otherwise).

### 3. Choose the bind

| Deployment | Values |
| --- | --- |
| Local development only | `PDF_PIPELINE_HOST=127.0.0.1` (the default); no token required |
| LAN clients | `PDF_PIPELINE_HOST=0.0.0.0`, `PDF_PIPELINE_AUTH_REQUIRED=true`, and a token |

`PDF_PIPELINE_PORT` defaults to `8130`; `0` picks an ephemeral port (useful for probes).

### 4. Create the data root

```bash
mkdir -p doc-data
```

A relative data root resolves against the repository root, which the wrapper and the service use as their working directory.

### 5. Dry-run the resolved configuration

```bash
set -a
. ~/.config/pdf-pipeline/env
set +a
node packages/kms-ingest/server.mjs check-config
```

`check-config` prints the resolved configuration on stdout and `auth required=… tokens=…` on stderr. It binds nothing, so it does not enforce the LAN bind rule, but it does validate the token schema and resolve the gate.

### 6. Render the service unit

```bash
UNITS="${XDG_DATA_HOME:-$HOME/.local/share}/pdf-pipeline/units"
node packages/kms-ingest/deploy/render.mjs --platform launchd --out "$UNITS/launchd"
node packages/kms-ingest/deploy/render.mjs --platform systemd --out "$UNITS/systemd"
```

The renderer substitutes this checkout's repository root, the node binary, the env file and the log directory, writes the plist/unit, and prints the install command it does **not** run.

| Option | Default |
| --- | --- |
| `--platform launchd\|systemd` | required |
| `--out <dir>` | required |
| `--repo-root <dir>` | this checkout (from the module URL) |
| `--node <path>` | `process.execPath` |
| `--user <name>` | `$USER` (systemd only) |
| `--env-file <path>` | `~/.config/pdf-pipeline/env` (launchd) or `/etc/pdf-pipeline/env` (systemd) |
| `--label <id>` | `com.nop.kms.pdf-pipeline` |
| `--log-dir <dir>` | `~/Library/Logs/pdf-pipeline` (launchd; created on render) |
| `--no-create-log-dir` | do not create the launchd log directory |

Pass `--env-file` only when the file exists: Node itself claims that flag name and exits before the renderer when the named file is missing.

## Toolchain: JDK, nop-cli and pins

### JDK

`nop-cli` needs Java 22 or newer; the dependency probe verifies the parsed version against `pins.json`.

```bash
# macOS
brew install openjdk
export JAVA_HOME="$(brew --prefix openjdk)"
# Linux (Debian/Ubuntu example)
sudo apt-get install openjdk-25-jdk
```

An offline machine installs from a local JDK archive instead; record the archive's `shasum -a 256` in this runbook's deployment notes before unpacking it, and point `JAVA_HOME` at the unpacked directory. Put `JAVA_HOME` in the env file (`deploy/env.example`), not in a shell profile: the service reads it from there.

### nop-cli install

The jar is a local file; the installer never downloads one.

```bash
node packages/kms-ingest/deploy/install-nop-cli.mjs --jar /path/to/nop-cli.jar
node packages/kms-ingest/deploy/install-nop-cli.mjs --verify
```

The installer checks the jar's sha256 and its manifest `Implementation-Version` (normalized to `major.minor`) against `packages/kms-ingest/deploy/pins.json`, refuses an existing install without `--force`, and writes `<target>/nop-cli.jar` plus the launcher `<target>/bin/nop-cli` (`--target` defaults to `~/.nop/cli`). The launcher exports `NOP_CLI_JAR` and `NOP_CLI_OPTS`; it never sets `-Xmx` because the ingest engine derives the heap cap from `engines.office.jvm-max-heap-mb` and appends it. `--verify` also checks the installed launcher against the template and the ingest lockfile against its pinned hash (`--lock`, default `tools/ingest-pipeline/pnpm-lock.yaml`).

`~/.nop/cli` is a compatibility symlink to `~/nop-dist/nop-cli` (the machine-level NOP install
root is `~/nop-dist`, see `docs/context/public-tool-locations.md`); the installer's default
target stays valid through the symlink, and its per-machine `MANIFEST.md` in `~/nop-dist/nop-cli/`
records provenance and rollback.

### Pin refresh

`pins.json` is a reviewed file: change a value only after recomputing it and reading the diff. `--print-pins` prints the recomputed values, and the same hashes can be checked by hand:

```bash
node packages/kms-ingest/deploy/install-nop-cli.mjs --jar /path/to/nop-cli.jar --print-pins
shasum -a 256 /path/to/nop-cli.jar tools/ingest-pipeline/pnpm-lock.yaml packages/kms-ingest/deploy/nop-cli-launcher.tpl
```

The launcher pin is the hash of the template, not of the installed file, so a fresh machine can verify the pin before its first install. `node` and `java` are minimum ranges, not exact versions.

## Offline install

On a connected machine, seed a pnpm store (pnpm is required: Node 25 does not ship corepack, so install it once with `npm i -g pnpm`):

```bash
pnpm -C tools/ingest-pipeline fetch --store-dir /media/usb/pnpm-store
```

Copy the store and the nop-cli jar to the offline machine, then:

```bash
packages/kms-ingest/deploy/offline-install.sh --jar /media/usb/nop-cli.jar --store /media/usb/pnpm-store
```

The script fails fast when the store is missing or empty, runs `pnpm -C tools/ingest-pipeline install --offline --frozen-lockfile --store-dir <store>` (the only `pnpm-lock.yaml` is there), installs the pinned jar with `install-nop-cli.mjs`, verifies it and runs the dependency probe. `--dry-run` prints the exact commands. MinerU is provisioned per machine by its own guide (`docs/handbook/local-model-deployment.md`, paths in `docs/context/public-tool-locations.md`).

## Unified control face (M2-WI2)

The deployment is served by the unified app (`packages/kms-app`): one process, one
port (`KMS_PORT`, default 8130), one token (`KMS_TOKEN`). `/health`, `/metrics` and
`/openapi.json` are public; every canonical operation — ingest `/r/NopKmsIngestApi__*`,
search `/r/NopKmsSearchApi__*`, wiki `/r/NopKmsWikiApi__*`, the preserved
LoginApi/NopAuth*/NopKmsLibrary*/NopKmsApiToken families, and the `/f/upload` +
`/f/download/{fileId}` binary pair — requires `Authorization: Bearer $KMS_TOKEN`.
The legacy `/v1/*` REST surface is removed with no aliases.

The control face is the workspace launcher:

```bash
bin/kms serve start --confirm    # detached; ready = /health ok
bin/kms serve status --confirm   # exit 0 ready | 1 not ready | 3 not running
bin/kms serve stop --confirm     # SIGTERM, graceful drain, exit; then it PROVES the
                                 # stop: pid exited, port freed, data-root lock released
```

In the DEPLOYED product the launcher resolves the deployed layout itself and loads
`<deploy-root>/env.kms` (mode 600) into unset vars — token rotation there means: edit
`KMS_TOKEN` in `env.kms`, `bin/kms serve stop --confirm` && `bin/kms serve start
--confirm`, and verify old-401/new-200 (the `PDF_PIPELINE_TOKEN` rotation recipe below
applies to the standalone package serve mode, whose env semantics are unchanged).

`stop` closes ISS-0001: the launcher waits for the process itself to exit and then
re-acquires the data-root lock through a fresh `JobStore.open` as direct evidence the
single-writer lock is released. The same launcher hosts the local CLI (`kms ingest`,
`kms search`, `kms index`) — the same core functions the canonical HTTP operations
serve, with no server start (requirement AC8).

## Deployed product: workspace pack:dist + the nop-dist swap (M2-WI3)

The production deployment at `~/nop-dist/nop-app-kms/` is the SINGLE-APP pack product
(the old two-service form — symlink-deployed pdf-pipeline on 8130 + packed knowledge-query
on 8120 — is retired; 8120 is never restarted, and the `bin/pdf-pipeline` /
`bin/knowledge-query` wrappers are gone):

```text
~/nop-dist/nop-app-kms/
  bin/            kms (only control face), kq, client.mjs, ingest-pipeline, nop-cli
  env.kms         credentials, mode 600: KMS_TOKEN, KMS_HOST=0.0.0.0, KMS_PORT, MINERU_CLI
  MANIFEST.md     provenance + rollback pointer
  kms-app/        app tree in workspace-relative shape:
    packages/kms-app/            unified entry (server.mjs) + local CLI (cli.mjs)
    packages/kms-ingest/         ingest service + client + deploy chain
    packages/kms-search/         search service; index-data/ = migrated built index
    tools/ingest-pipeline/       ingest pipeline (prompts/, config.batch.yaml, prod deps)
    doc-data/                    ingest data root (migrated; renamed from pipeline-data/)
    analyzed/                    corpus clone (product runs with the repo tree absent)
```

Build and install (from the source repo):

```bash
pnpm pack:dist --out /tmp/nop-app-kms          # self-contained artifact; MANIFEST records
                                               # per-package lockfile sha256 provenance
node --test packages/kms-app/scripts/pack-dist-drill.test.mjs   # structure assertions
node --test packages/kms-app/tests/deploy.drill.test.mjs        # full install→serve→ops→stop drill
```

Deploy / upgrade with data preservation (lesson 11 corollary: inventory + backup FIRST):

```bash
# 1. inventory the running data roots (old deploy index-data, ingest doc-data/pipeline-data):
#    du -sh + file counts + job counts; the legacy 8130 service's REAL root was the repo's
#    pipeline-data/ (symlink deploy resolved REPO_ROOT to the repo).
# 2. backup (clonefile) BEFORE any replacement:
cp -Rc ~/nop-dist/nop-app-kms ~/nop-dist/.backup-<date>/nop-app-kms-prev
cp -Rc <ingest-data-root>     ~/nop-dist/.backup-<date>/pipeline-data-repo
# 3. stop old services (bin/knowledge-query stop --confirm, or SIGTERM the pid), then swap:
rm -rf ~/nop-dist/nop-app-kms && cp -R /tmp/nop-app-kms/ ~/nop-dist/nop-app-kms/
# 4. migrate data into the product defaults:
#      old index-data            → kms-app/packages/kms-search/index-data/
#      old ingest data root      → kms-app/doc-data/        (delete server.lock — runtime artifact)
#      analyzed corpus (clone)   → kms-app/analyzed/
# 5. credentials: write KMS_TOKEN (+ KMS_HOST=0.0.0.0) into ~/nop-dist/nop-app-kms/env.kms
#    (mode 600, outside the repo; bin/kms loads it in the deployed layout only)
# 6. start + verify:
cd ~/nop-dist/nop-app-kms && bin/kms serve start --confirm
curl -fsS http://127.0.0.1:8130/health   # then the LAN boundary checks (401 without token)
```

### Rollback (to the pre-swap two-service form)

```bash
cd ~/nop-dist/nop-app-kms && bin/kms serve stop --confirm
rm -rf ~/nop-dist/nop-app-kms
cp -R ~/nop-dist/.backup-<date>/nop-app-kms-prev/ ~/nop-dist/nop-app-kms/
# restart the old pair per the backup's MANIFEST: symlink pdf-pipeline (needs the repo
# tree) and bin/knowledge-query start --confirm; restore the ingest data root from
# .backup-<date>/pipeline-data-repo if it was migrated away.
```

The swap backup is NEVER deleted while the single-app deployment is the active form:
`~/nop-dist/.backup-2026-12-27/` holds the pre-swap deploy (incl. the 155M index) and
the legacy ingest data root.

## Start, stop and status

### launchd (macOS user service)

```bash
PLIST="$HOME/Library/LaunchAgents/com.nop.kms.pdf-pipeline.plist"
cp "$UNITS/launchd/com.nop.kms.pdf-pipeline.plist" "$PLIST"
launchctl bootstrap gui/$(id -u) "$PLIST"
launchctl print gui/$(id -u)/com.nop.kms.pdf-pipeline | head -40
```

```bash
# restart (also re-reads the env file, since the process restarts)
launchctl kickstart -k gui/$(id -u)/com.nop.kms.pdf-pipeline
# stop and unload
launchctl bootout gui/$(id -u)/com.nop.kms.pdf-pipeline
```

`bootstrap` refuses an already-loaded label: `bootout` first, or use `kickstart -k` for a restart. `KeepAlive { SuccessfulExit: false }` restarts the service after a crash but not after a clean stop.

### systemd (Linux system unit)

```bash
sudo install -m 0644 "$UNITS/systemd/pdf-pipeline.service" /etc/systemd/system/pdf-pipeline.service
sudo systemctl daemon-reload
sudo systemctl enable --now pdf-pipeline.service
systemctl status pdf-pipeline.service --no-pager
```

```bash
sudo systemctl restart pdf-pipeline.service
sudo systemctl stop pdf-pipeline.service
journalctl -u pdf-pipeline.service -f
```

On the Linux host, verify the unit before enabling it: `systemd-analyze verify /etc/systemd/system/pdf-pipeline.service`.

### Foreground

```bash
node packages/kms-ingest/server.mjs serve
# or through the deployment wrapper (loads the env file, resolves node)
PDF_PIPELINE_ENV_FILE=~/.config/pdf-pipeline/env bash packages/kms-ingest/deploy/run-pdf-pipeline.sh
```

A foreground run stops with `Ctrl-C` (SIGINT) or SIGTERM and exits 0 after a clean shutdown. The wrapper refuses to start when its env file is missing.

## Verify

```bash
BASE=http://127.0.0.1:8130
curl -fsS "$BASE/health" | jq .
curl -fsS -H "Authorization: Bearer $PDF_PIPELINE_TOKEN" "$BASE/r/NopKmsIngestApi__capabilities" | jq '{service: .data.service, endpoints: (.data.endpoints | length)}'
```

`jq` is optional; drop the pipe to see the raw envelope. `/health` returns 503 with reasons when the data root, disk floor or ingest CLI is not ready.

Token-protected deployments:

```bash
export PDF_PIPELINE_TOKEN='<token>'
node packages/kms-ingest/client.mjs doctor
```

`doctor` probes `/health`, the canonical `NopKmsIngestApi__capabilities` and `NopKmsIngestApi__queue` operations, and reports `service`, `version`, `health`, `auth`, `ingestCli` and `dataRoot`. It exits non-zero unless health is ok and auth is `not-required` or `ok`.

One small round trip (`--until S0` needs no MinerU or model call):

```bash
node packages/kms-ingest/client.mjs upload /path/to/small.pdf --until S0 --wait --download /tmp/result.zip
unzip -t /tmp/result.zip
unzip -l /tmp/result.zip
```

A succeeded job writes a workdir ZIP with a manifest; `unzip -t` must report no errors. `--until S0` is the cheapest real end-to-end check; stages S1 and later need MinerU and the model endpoints.

## Dependency probe

`/health` and `NopKmsIngestApi__capabilities` carry a path-free `dependencies` summary: `status` (`ok` or `degraded`), `counts` over the closed vocabulary `ok`, `missing`, `version-mismatch`, `checksum-mismatch`, and per-dependency items (capabilities adds a `probe` flag). It checks Node, Java, nop-cli (launcher version and jar hash), MinerU and the ingest package's JS dependencies. It never carries command output, a path or a secret, and it never changes readiness or the HTTP status.

The probe is off in the shipped service defaults and enabled in `deploy/env.example`; set `PDF_PIPELINE_DEPENDENCIES_PROBE=true` to turn it on. `PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS` bounds one probe (default 10000; the child gets SIGKILL on expiry). The service spawns `node <ingestCli> --doctor --json` once at startup, so the summary can be stale until the service restarts. The probe reads the same reviewed `packages/kms-ingest/deploy/pins.json` as the installer.

The same probe runs by hand:

```bash
node tools/ingest-pipeline/cli.mjs --doctor
node tools/ingest-pipeline/cli.mjs --doctor --json
```

It exits non-zero only when a required dependency is not ok. `DOC_PIPELINE_FORMATS` decides whether MinerU is required (`pdf` in the list); the service writes it from its own format registry, so do not maintain it by hand. The MinerU version is informational: it is reported, not pinned in `pins.json`.

## Token rotation

The service resolves tokens once at process start: an env change takes effect only after a restart.

1. Generate the new token and put both values in the env file:

   ```bash
   openssl rand -hex 32
   ```

   ```bash
   PDF_PIPELINE_TOKEN='<new>'
   PDF_PIPELINE_TOKEN_PREVIOUS='<old>'
   ```

2. Restart (`launchctl kickstart -k …` or `sudo systemctl restart …`).
3. Verify the overlap: both tokens work.

   ```bash
   BASE=http://127.0.0.1:8130
   curl -s -o /dev/null -w 'new %{http_code}\n' -H "Authorization: Bearer $NEW" "$BASE/r/NopKmsIngestApi__queue"   # 200
   curl -s -o /dev/null -w 'old %{http_code}\n' -H "Authorization: Bearer $OLD" "$BASE/r/NopKmsIngestApi__queue"   # 200
   ```

4. Remove `PDF_PIPELINE_TOKEN_PREVIOUS` from the env file.
5. Restart **again**.
6. Verify the old token is revoked: the old token returns 401, the new one 200.

Clients must be switched to the new token between steps 2 and 5.

## Logs

| Source | Where |
| --- | --- |
| Service log (JSON per line) | stderr → launchd `StandardErrorPath` file or the systemd journal |
| Rotating file log | `PDF_PIPELINE_LOG_DIR`, daily file `pdf-pipeline.log-<YYYY-MM-DD>` |
| Per-job worker log | `<data-root>/jobs/<jobId>/worker.log`; the canonical face serves it via the `/f/download/{fileId}` link minted by `GET /r/NopKmsIngestApi__jobFiles?jobId=<id>` (the legacy `?tail=` route was removed with M2-WI2 zero-compat) |
| Access log | one `http.request` line per request in the service log |

```bash
tail -f ~/Library/Logs/pdf-pipeline/pdf-pipeline.err.log     # launchd
journalctl -u pdf-pipeline.service -f                        # systemd
tail -f pipeline-data/jobs/<jobId>/worker.log                # one job
```

Each access line carries `requestId`, method, route template, `operationId`, status, `durationMs` and `tokenId`; query strings, headers, bodies and token values are never logged.

## Data and backup

```text
pipeline-data/                 # disposable job state (gitignored)
  server.lock                  # one writer per data root
  jobs/<jobId>/job.json        # the durable record
  jobs/<jobId>/input/          # the uploaded PDF
  jobs/<jobId>/work/<stem>/    # pipeline workdir (state.yaml is the run authority)
  jobs/<jobId>/result.zip     # packaged result
analyzed/                      # the knowledge corpus (durable)
packages/kms-search/index-data/   # the query index (rebuildable)
```

| Item | Back up? | Why |
| --- | --- | --- |
| `analyzed/` corpus | yes | the durable knowledge; a published workdir is never deleted by the pipeline |
| query index | optional | rebuildable from the corpus |
| `job.json` records | yes, cheap | job history and replay identity; results are reproducible from inputs |
| `result.zip`, `work/`, `input/` | no | reproducible, and large; retention purges them |
| `server.lock` | never | a runtime lock, not data |

```bash
rsync -a analyzed/ /backup/kms/analyzed/
rsync -a --include='*/' --include='job.json' --exclude='*' pipeline-data/jobs/ /backup/kms/job-records/
```

Purge old results deliberately:

```bash
node packages/kms-ingest/client.mjs purge
# or: curl -X POST -H "Authorization: Bearer $KMS_TOKEN" http://127.0.0.1:8130/r/NopKmsIngestApi__purgeJobs
```

The sweep deletes artifacts first and then writes an `expired` tombstone, so an interrupted purge retries on the next sweep. A published corpus workdir lives outside the job directory and is never deleted by retention.

## Upgrade

On the deployed product (`~/nop-dist/nop-app-kms/`), upgrade = re-run `pnpm pack:dist`
from the updated checkout and follow "Deployed product" above (backup → swap → migrate
data → `bin/kms serve start --confirm`); the data roots live inside the product dir, so
the migration step only refreshes them from the backup/old deployment when the swap
replaces the whole tree.

```bash
# 1. stop: bin/kms serve stop --confirm (deployed product)
#    (repo-level dev alternative: launchctl bootout ... | sudo systemctl stop pdf-pipeline)
# 2. update the checkout
git pull --ff-only
# 3. run the package suite
node --test 'packages/kms-ingest/tests/**/*.test.mjs'
# 4. re-render the unit if deploy assets changed
node packages/kms-ingest/deploy/render.mjs --platform launchd --out "$UNITS/launchd"
# 5. start: bin/kms serve start --confirm (deployed product)
# 6. verify: curl -fsS http://127.0.0.1:8130/health && bin/client.mjs doctor
```

Rollback is by commit in the repo and by the backup dir on the deployment host (see "Rollback" above). The data root stays in place for in-place upgrades; a full-directory swap re-migrates the data roots from the backup.

## Retention and capacity

| Key | Default | Meaning |
| --- | --- | --- |
| `limits.retentionMs` | `604800000` (7 days) | terminal job lifetime before the artifact sweep |
| `limits.retentionSweepMs` | `3600000` | sweep interval |
| `limits.maxQueueDepth` | `1000` | active (queued + running) jobs; create and retry refuse beyond it |
| `limits.maxUploadBytes` | `268435456` (256 MiB) | one upload body |
| `limits.maxBatchFiles` | `20` | file parts in one multipart batch |
| `limits.maxBatchBytes` | `536870912` (512 MiB) | total bytes in one multipart batch |
| `limits.minFreeBytes` | `1073741824` (1 GiB) | free-space floor; below it uploads are 507 |
| `workers.concurrency` | `1` (cap 8) | parallel pipeline children |
| `limits.maxJobDurationMs` | `7200000` (2 h) | one child run before SIGTERM |
| `limits.maxAttempts` | `3` | worker starts per job |
| `limits.uploadRatePerMinute` / `uploadBurst` | `30` / `10` | per-client upload token bucket |

Set `workers.concurrency` to what MinerU and the model endpoints can actually serve; every worker is one concurrent conversion. Disk use is roughly `jobs × (input + workdir + ZIP)` until retention; lower `retentionMs`, purge manually, or keep results on a larger volume by pointing `PDF_PIPELINE_DATA_ROOT` at it.

## Troubleshooting

| Symptom | Cause | Action |
| --- | --- | --- |
| exit 2, `server.lock-held` | another process owns the data root | `cat pipeline-data/server.lock`; stop the other process. Remove the lock only when no process is alive (a foreign host lock is never stolen). |
| 401 `unauthorized` | no token, wrong token, or token not in this process | check `PDF_PIPELINE_TOKEN` in the env file **and** that the service restarted after the change; `client.mjs doctor` classifies `missing-token` / `invalid-token` |
| 403 `forbidden` | token lacks the route scope | use an operator token (`jobs:read`, `jobs:write`, `queue:admin`) |
| 429 `rate-limited` | upload bucket empty | wait for `Retry-After` seconds; raise `limits.uploadRatePerMinute` / `uploadBurst` if the clients are legitimate |
| 507 `disk-full` | free space below `limits.minFreeBytes` | free disk, purge old jobs, lower the floor only with a reason |
| 503 `queue-full` | `maxQueueDepth` active jobs | wait for workers, raise the cap, or add workers |
| exit 1, bind failure / `EADDRINUSE` | port already in use | `lsof -nP -iTCP:8130 -sTCP:LISTEN`; stop the other process or change `PDF_PIPELINE_PORT` |
| `/health` 503 `pipeline-unavailable` | ingest CLI missing | set `PDF_PIPELINE_INGEST_CLI` or restore `tools/ingest-pipeline/cli.mjs` |
| `/health` 503 `data-root-unwritable` / `disk-below-floor` | permissions or disk | fix the data-root ownership or free space |
| Job `failed` `pipeline-halt` (exit 2) | the pipeline needs agent arbitration | read `error.details.workitems`, resolve them in the workdir, then retry the job |
| Job stuck `running` after a crash | the worker died with the process | restart the service: startup recovery marks it `failed` / `worker-lost`, then retry it |
| S1+ fails while S0 works | MinerU or a model endpoint is down | `llmctl status`, check `MINERU_HOME`, see `docs/context/public-tool-locations.md` |
| `/health` `dependencies.status: degraded` | a required tool is missing or mismatched | `node tools/ingest-pipeline/cli.mjs --doctor`; fix the named dependency (`PATH`, `JAVA_HOME`, `NOP_CLI`, `NOP_CLI_JAR` in the env file) and restart |
| probe times out | the ingest CLI or one of its tools hangs | fix the hanging tool or raise `PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS`; serving is not blocked |
| `nop-cli checksum-mismatch` | the jar differs from the pin | reinstall the pinned jar with `install-nop-cli.mjs` |

## Security

- Bind `127.0.0.1` unless LAN clients need the service. A non-loopback bind requires `PDF_PIPELINE_AUTH_REQUIRED=true` and a resolved token; the service exits 2 otherwise.
- The service speaks plain HTTP and has no built-in TLS. For a LAN or WAN deployment terminate TLS at a reverse proxy and forward to the loopback bind. A minimal Caddyfile:

  ```text
  pdf.example.lan {
    reverse_proxy 127.0.0.1:8130
  }
  ```

- The env file holds plaintext tokens: `chmod 600`, owned by the service user. The unit file is `0644`. The data root holds uploaded documents and extracted text: treat it as sensitive and keep it out of backups you would not trust with the source PDFs.
- Tokens are read only from `PDF_PIPELINE_TOKEN` and `PDF_PIPELINE_TOKEN_PREVIOUS`, compared as SHA-256 digests, redacted from logs, and never written to config, records or result manifests.
- Rotate on a schedule and on any suspicion: add the new token, restart, confirm both work, remove the old value, restart again.
- The ingest child inherits the operator environment except the two service token variables.

## Verification Scope

The repository's deployment tests render both platforms, lint the plist, start the wrapper on an ephemeral port, exercise the fail-closed and token-protected binds, and stop it with SIGTERM. The following steps are operator-only and are not executed by AI against this machine:

- `launchctl bootstrap` / `bootout` / `kickstart` and `systemctl enable --now` / `restart` / `stop`: they change the machine's persistent service state.
- `systemd-analyze verify`: it exists only on a Linux host.
- Any pipeline stage past S0: S1 and later need MinerU and the model endpoints, which are machine-level services.

The recorded walkthrough in the WI7 plan covers the safe local subset on a temporary data root.
