---
status: active
mission: pdf-pipeline-service
work-item: M2-WI7
verify: [test, doc-hygiene]
---

# 2026-12-22-0625-wi7-deployment-runbook-plan M2-WI7 Deployment and operations runbook

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M2-WI7
> Related: `docs/architecture/pdf-pipeline-service.md` (§Operations, §Configuration), `docs/context/public-tool-locations.md` (MinerU / model service locations), `docs/references/local-model-deployment.md`

## Current Baseline

- The service runs from source with `node tools/pdf-pipeline/server.mjs serve`; the CLI/config/env surface exists and is tested, and the client CLI covers the agent loop.
- There is no deploy asset: no launchd plist, no systemd unit, no env template, no install/upgrade/backup/troubleshooting runbook.
- This machine is macOS (`launchctl` available); systemd cannot run here, so its unit is structurally validated and documented, not started.
- MinerU and the model endpoints are machine-level services documented in `docs/context/public-tool-locations.md`; the pipeline service only needs the ingest CLI and their configuration.

## Goals

- Provide operator-ready deploy assets that are rendered for the actual checkout instead of carrying machine-specific placeholders: a launchd plist template, a systemd unit template, an env template and a renderer.
- Provide one wrapper that loads the env file (launchd does not) and execs the service.
- Prove the rendered assets are structurally valid and that the wrapper actually supervises a live service on an ephemeral port.
- Write the operations runbook: install, token setup/rotation, start/stop/verify, logs, backup, upgrade, retention, capacity and troubleshooting.
- Register the assets and guide in the repo's routing surfaces.
- Give a flagless deployment (launchd/systemd) the two configuration env channels it needs (`PDF_PIPELINE_AUTH_REQUIRED`, `PDF_PIPELINE_CONFIG`); this is configuration surface only, not a service-behavior change.

## Non-Goals

- No automatic installation into `~/Library/LaunchAgents` or `/etc/systemd/system` by AI: the renderer writes files; enabling a system service is an operator decision documented in the runbook.
- No TLS/reverse-proxy implementation (the runbook explains options only).
- No batch/events/publication work (M3), no change to service behavior beyond the two new configuration env overrides (`PDF_PIPELINE_AUTH_REQUIRED`, `PDF_PIPELINE_CONFIG`).
- No `launchctl bootstrap` live test: loading a user service changes the machine's persistent state. The live proof runs the wrapper directly with a temp env file.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`, new `docs/references/pdf-pipeline-operations.md`
- Skill Selection Basis: none apply. Shell/plist/unit files and a Node renderer; no Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero npm dependencies. Tests use temp dirs and port 0.
- `plutil` exists on macOS for plist linting; the test skips with a stated reason when absent. `systemd-analyze verify` is absent here; the test validates unit structure itself and the runbook records that only a Linux host can run `systemd-analyze verify`.
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove `tools/pdf-pipeline/deploy/`, the guide and the registration rows, and revert the two config env overrides with their tests (`tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`).

## Phase 1 — Deploy templates, renderer and env template

Targets: `tools/pdf-pipeline/deploy/launchd.plist.tpl`, `tools/pdf-pipeline/deploy/systemd.service.tpl`, `tools/pdf-pipeline/deploy/env.example`, `tools/pdf-pipeline/deploy/render.mjs`, `tools/pdf-pipeline/deploy/run-pdf-pipeline.sh`, `tools/pdf-pipeline/tests/deploy.test.mjs`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`

- [x] Add `PDF_PIPELINE_AUTH_REQUIRED` (boolean `true|false`, anything else is `ConfigError auth.required`) and `PDF_PIPELINE_CONFIG` (a config-file path read before `--config`, CLI wins) to `src/config.mjs`; extend `tests/config.test.mjs`. This is the env channel a LAN deployment needs: without it `auth.required` could only be set in a JSON file.
- [x] Add `deploy/env.example`: a documented template (copy to `~/.config/pdf-pipeline/env` for launchd or `/etc/pdf-pipeline/env` for systemd, `chmod 600`) with `PDF_PIPELINE_TOKEN=` empty plus the `openssl rand -hex 32` generation hint, `PDF_PIPELINE_TOKEN_PREVIOUS=`, `PDF_PIPELINE_HOST=127.0.0.1` (with a commented LAN block setting `0.0.0.0` and `PDF_PIPELINE_AUTH_REQUIRED=true`), `PDF_PIPELINE_PORT=8130`, `PDF_PIPELINE_DATA_ROOT=pipeline-data`, `PDF_PIPELINE_WORKERS=1`, optional `PDF_PIPELINE_LOG_DIR`/`PDF_PIPELINE_LOG_LEVEL`/`PDF_PIPELINE_INGEST_CLI`/`PDF_PIPELINE_CONFIG`. It contains no real secret.
- [x] Add `deploy/run-pdf-pipeline.sh` (`#!/usr/bin/env bash`, `set -euo pipefail`): resolve `PDF_PIPELINE_ENV_FILE` (default `$HOME/.config/pdf-pipeline/env`); a MISSING env file is a refusal (`exit 2` with a message), not a silent start on defaults; source it with `set -a`; resolve the node binary as `PDF_PIPELINE_NODE` (set by the launchd plist) → `command -v node` → the fixed candidates `/opt/homebrew/bin/node`, `/usr/local/bin/node`, `/usr/bin/node` → `exit 2` with a message; `cd` to the repo root derived from the script path; `exec "$NODE_BIN" tools/pdf-pipeline/server.mjs serve "$@"`.
- [x] Add `deploy/launchd.plist.tpl`: `Label {{LABEL}}`, `ProgramArguments` = `[/bin/bash, {{REPO_ROOT}}/tools/pdf-pipeline/deploy/run-pdf-pipeline.sh]`, `WorkingDirectory {{REPO_ROOT}}`, `EnvironmentVariables` = `{PDF_PIPELINE_ENV_FILE: {{ENV_FILE}}, PDF_PIPELINE_NODE: {{NODE}}}`, `RunAtLoad true`, `KeepAlive {SuccessfulExit:false}`, `StandardOutPath`/`StandardErrorPath` under `{{LOG_DIR}}`.
- [x] Add `deploy/systemd.service.tpl`: `[Unit] Description/After/Wants`, `[Service] Type=simple`, `User={{USER}}`, `WorkingDirectory={{REPO_ROOT}}`, `EnvironmentFile={{ENV_FILE}}`, `ExecStart={{NODE}} {{REPO_ROOT}}/tools/pdf-pipeline/server.mjs serve`, `Restart=on-failure`, `RestartSec=5`, `TimeoutStopSec=60`, `KillSignal=SIGTERM`, `NoNewPrivileges=true`, `PrivateTmp=true`, `[Install] WantedBy=multi-user.target`.
- [x] Add `deploy/render.mjs` (zero-dependency CLI): `--platform launchd|systemd --out <dir>` with defaults `--repo-root` from the module URL, `--node process.execPath`, `--user $USER`, `--env-file` (`$HOME/.config/pdf-pipeline/env` for launchd, `/etc/pdf-pipeline/env` for systemd), `--label com.nop.kms.pdf-pipeline`, `--log-dir $HOME/Library/Logs/pdf-pipeline`; substitutes every `{{TOKEN}}`, refuses an unknown token or a missing value, creates the output dir AND (for launchd) the log dir with `mkdir -p` unless `--no-create-log-dir`, writes the rendered file with mode 0644 (and the plist name `<label>.plist`, the unit `pdf-pipeline.service`), and prints the written path plus the exact install command for the operator to run (it never runs it).
- [x] Proof: `tests/deploy.test.mjs` renders both platforms into a temp dir and asserts: no `{{` remains; the plist passes `plutil -lint` when available (else a stated skip) and carries Label/ProgramArguments/WorkingDirectory/RunAtLoad/KeepAlive/EnvironmentVariables with `PDF_PIPELINE_NODE` absolute; the rendered log dir exists; the unit has the required sections and directives with an absolute ExecStart and EnvironmentFile; unknown platform and unknown token exit 2; the env template contains no non-empty token value, documents the generation command and has a loopback default with a commented LAN block.
- [x] Proof: `node --test tools/pdf-pipeline/tests/deploy.test.mjs` exits 0.

Exit Criteria:

- [x] Both platforms render from the real checkout with every machine-specific value substituted.
- [x] The env template cannot be mistaken for a working secret.

## Phase 2 — Supervised wrapper proof

Targets: `tools/pdf-pipeline/tests/deploy.test.mjs`

- [x] Proof: spawn `bash tools/pdf-pipeline/deploy/run-pdf-pipeline.sh` with `PDF_PIPELINE_ENV_FILE` pointing at a temp env file (`PDF_PIPELINE_HOST=127.0.0.1`, `PDF_PIPELINE_PORT=0`, `PDF_PIPELINE_DATA_ROOT=<temp>/data`, `PDF_PIPELINE_INGEST_CLI=<temp>/ingest-stub.mjs`), a launchd-like minimal `PATH=/usr/bin:/bin` and `PDF_PIPELINE_NODE=process.execPath`; parse the `server.started` port from stderr with a 10 s bound; fetch `/health` and `/v1/capabilities`; send SIGTERM; assert exit 0, a `server.stopped` line, and that the data-root lock is gone. A second case (`0.0.0.0`, no token) asserts exit 2 with `auth.required`. A third case (`0.0.0.0`, token, `PDF_PIPELINE_AUTH_REQUIRED=true`) starts and serves `/v1/queue` 200 with the token and 401 without it. A fourth case with a missing env file asserts exit 2 with a clear message (never a silent default start).
- [x] Proof: the test carries `{timeout: 30000}` and a `t.after` that kills any surviving child.
- [x] Proof: `node --test tools/pdf-pipeline/tests/deploy.test.mjs` exits 0.

Exit Criteria:

- [x] The wrapper loads its env file, starts the real service and stops cleanly under a signal.
- [x] The fail-closed bind rule is visible through the deployed entry path, not only the direct CLI.

## Phase 3 — Operations runbook

Targets: `docs/references/pdf-pipeline-operations.md`

- [x] Write the current-tense runbook with copyable commands:
  - Overview and the two-service picture (pipeline service + query service).
  - Prerequisites: Node >= 25, the ingest CLI and MinerU venv, model endpoints, a writable data root and `analyzed/` root; links to `docs/context/public-tool-locations.md` and `docs/references/local-model-deployment.md`.
  - Install: render units, create the env file (`chmod 600`), generate a token, choose loopback vs LAN bind, create the data root, dry-run `check-config`.
  - Start/stop/status: launchd (`launchctl bootstrap gui/$UID …`, `bootout`, `print`) and systemd (`systemctl enable --now`, `status`, `stop`), plus the foreground form.
  - Verify: `/health`, `/v1/capabilities`, `client.mjs doctor`, and one small `--until S0` upload/download.
  - Token rotation (env changes apply only at process start): generate a new token; put it in `PDF_PIPELINE_TOKEN` and the old value in `PDF_PIPELINE_TOKEN_PREVIOUS`; restart; verify the NEW token works and the OLD still works during the overlap; remove `PDF_PIPELINE_TOKEN_PREVIOUS`; restart AGAIN; verify the old token now gets 401 and the new one 200.
  - Logs: JSON stderr, `PDF_PIPELINE_LOG_DIR` rotation, per-job `worker.log`.
  - Data and backup: job records/results are reproducible; the `analyzed/` corpus and the query index are the durable knowledge; what to back up and what to purge.
  - Upgrade: stop, pull, run the suite, restart, verify; rollback by commit.
  - Retention and capacity: `retentionMs`, `retentionSweepMs`, `maxQueueDepth`, disk floor, worker count vs MinerU capacity.
  - Troubleshooting table: lock held, 401/403, 429, 507, 503 queue-full, port in use, MinerU missing, halt jobs (exit 2 workitems), stuck running after crash (retry).
  - Security: LAN exposure, no built-in TLS, reverse-proxy option, token handling, file permissions.
- [x] Proof: a recorded walkthrough on a temp data root runs every safe local command from the guide (render both platforms, env file, `check-config`, `serve --port 0`, `/health`, `/v1/capabilities`, `client.mjs doctor`, one `--until S0` upload → wait → download → unzip, stop) and its summarized output is recorded under Verification; `launchctl`/`systemctl` and MinerU/model-dependent steps are the only operator-only steps, each with a reason. `node tools/check-doc-references.mjs` resolves every referenced path.

Exit Criteria:

- [x] A new operator can install, start, verify, rotate a token, back up, upgrade and troubleshoot from the guide alone.
- [x] The guide states which steps AI did not execute.

## Phase 4 — Registration and full-suite verification

Targets: `docs/index.md`, `docs/age-guides/README.md`, `AGENTS.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`, `docs/architecture/pdf-pipeline-service.md`

- [x] Add `docs/references/pdf-pipeline-operations.md` to the `docs/index.md` routing table.
- [x] Update the owner doc's environment table with `PDF_PIPELINE_AUTH_REQUIRED` and `PDF_PIPELINE_CONFIG`, and point §Operations at the runbook and rendered deploy assets.
- [x] Add the guide row to `docs/age-guides/README.md` ("Adding A Guide" requires it in the same change).
- [x] Add an `AGENTS.md` Task Routing row: deploying or operating the PDF pipeline service → `docs/references/pdf-pipeline-operations.md` (deployment is a real task class; if the maintainer prefers no row, record the reason instead).
- [x] Add a deploy-assets row to `docs/context/codebase-map.md` Common Change Routes.
- [x] Link the runbook from `tools/pdf-pipeline/README.md`.
- [x] Append a WI7 entry to the top of `docs/logs/2026/12-22.md` with decisions and evidence.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.

Exit Criteria:

- [x] The guide and deploy assets are discoverable from the docs router and codebase map.
- [x] Full suite and doc hygiene are green.

## Execution

- Executor: pdf-wi7-executor

## Draft Review Record

- dispatch review #review-pdf-wi7-20261222-1-2b8d5f69 to pdf-wi7-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi7-20261222-1-2b8d5f69
  - Blocking (LAN deployment cannot start): `env.example` defaults to `PDF_PIPELINE_HOST=0.0.0.0` with a token, but `auth.required` defaults to false and can be set only through a JSON config file (`config.default.json` `auth.required`; `src/config.mjs` has no env or CLI override), and neither the plist (`ProgramArguments` fixed to `/bin/bash <wrapper>`) nor the unit (`ExecStart={{NODE}} … serve`) passes `--config`. Live check: `PDF_PIPELINE_TOKEN=tok-… PDF_PIPELINE_HOST=0.0.0.0 node tools/pdf-pipeline/server.mjs serve --port 0 --ingest-cli <stub>` exits 2 with `invalid-config at auth.required`. The Phase 1 claim "a LAN bind with an empty token is refused" is therefore incomplete: a LAN bind with a valid token is refused too, and the Phase 2 probe only proves the refusal. Fix: give both entry paths a config channel (e.g. `PDF_PIPELINE_CONFIG` in `env.example`, `--config` in the wrapper and in `ExecStart`), document creating `{"auth":{"required":true}}`, and add a positive probe case (0.0.0.0 + token + config starts; `/health` 200 with the token, 401 without) instead of only the fail-closed one.
  - Blocking (the launchd asset cannot start the service): the wrapper resolves `node` from PATH, but launchd jobs run with `/usr/bin:/bin:/usr/sbin:/sbin` (`launchctl getenv PATH` is empty; node is `/opt/homebrew/bin/node`) and the plist sets only `PDF_PIPELINE_ENV_FILE`, while `{{NODE}}` (`process.execPath`) is used only by the systemd template. `StandardOutPath`/`StandardErrorPath` also point into `{{LOG_DIR}}` (`$HOME/Library/Logs/pdf-pipeline`), which does not exist and which neither `render.mjs` nor the install steps create. The Phase 2 probe runs under the interactive PATH, so it passes while the real plist fails. Fix: pass `{{NODE}}` to the wrapper (e.g. plist `EnvironmentVariables` `PDF_PIPELINE_NODE`) or set PATH, create `{{LOG_DIR}}`, and have the probe spawn the wrapper with a launchd-like minimal PATH plus an assertion that the plist's log dir exists after render.
  - Blocking (rotation does not revoke the old token): the step "add the new token as `PDF_PIPELINE_TOKEN`, move the old to `_PREVIOUS`, restart, then remove the old" omits a restart after removal; tokens resolve once at startup (`createAuthGate` in `server.mjs`), so the old token stays accepted until the next restart. Fix: pin the second restart (`launchctl kickstart -k` / `systemctl restart`) after removing `_PREVIOUS`, and state that env changes apply only at process start.
  - Blocking (Phase 3 exit criteria are asserted, not proven): the only proof is a self-classification ("executed by a test or marked operator-only") plus `check-doc-references`, so every command can be marked operator-only, including the safe local ones (`/health`, `/v1/capabilities`, `client.mjs doctor`, one `--until S0` upload/download on a temp data root — WI4 already ran a real S0 probe). Fix: require a recorded walkthrough on a temp data root with its output in `## Verification`, reserving operator-only for launchctl/systemctl and MinerU/model-dependent steps, each with a reason.
  - Blocking (registration incomplete): Phase 4 registers the guide only in `docs/index.md` (plus codebase-map, README and log). `docs/age-guides/README.md` ("Adding A Guide") requires its row there in the same change, and a decision on an `AGENTS.md` Task Routing row. Fix: add `docs/age-guides/README.md` to Phase 4 targets/items and either add the AGENTS.md row or state why it is not task-relevant.
  - Non-blocking: pin the wrapper's missing-env-file behavior (today "source when present" silently starts the loopback defaults with the repo data root); warn-and-continue vs refuse should be explicit.
  - Non-blocking: `env.example` defaults to `0.0.0.0` with no TLS; consider `127.0.0.1` as the default with a commented LAN block (the runbook still explains the reverse proxy).
  - Non-blocking: pin the unit's `Description`/`After`/`Wants` values and the exact install command the renderer prints; XML values (`{{REPO_ROOT}}`, `{{LOG_DIR}}`) are substituted without `&`/`<` escaping.
  - Non-blocking: pin the probe's SIGTERM mechanism (spawn `detached` + `process.kill(-pid)` vs `child.kill`; `exec` keeps the wrapper PID) and state that the test creates `<temp>/ingest-stub.mjs`.
  - Non-blocking: pin the renderer's exit code for a missing token value (unknown platform and unknown token are already 2).

- dispatch review #review-pdf-wi7-20261222-2-4f9c1b83 to pdf-wi7-reviewer
- 2026-12-22：iteration 2，共识 pass #review-pdf-wi7-20261222-2-4f9c1b83
  - The five iteration-1 blockers are substantively resolved: the LAN path now has an env channel (`PDF_PIPELINE_AUTH_REQUIRED`, `PDF_PIPELINE_CONFIG`) with a positive wrapper probe (0.0.0.0 + token → `/v1/queue` 200/401), the launchd asset passes `PDF_PIPELINE_NODE` and the renderer creates the log dir (probe runs with `PATH=/usr/bin:/bin`), rotation pins both restarts with old-401/new-200 checks, Phase 3 requires a recorded temp-root walkthrough, and Phase 4 registers the guide in `docs/age-guides/README.md` and `AGENTS.md`.
  - Non-blocking: Phase 1 now changes the service config contract, but Goals/Non-Goals still say deployment assets only / "no change to service behavior" and Rollback does not mention reverting the config change; reconcile those three sections and add the two env vars to the package README's Configuration list in Phase 4.
  - Non-blocking: pin the second probe case's env (`PDF_PIPELINE_AUTH_REQUIRED` unset) so the asserted `auth.required` proves the bind rule; with `AUTH_REQUIRED=true` and no token, `createAuthGate` fails with field `auth.tokens` whose message ("auth.required needs at least one resolved token") also matches the substring.
  - Non-blocking: pin empty-string behavior for `PDF_PIPELINE_AUTH_REQUIRED` (other env overrides skip empty via `isApplied`, while "anything else is ConfigError" reads as empty → error).
  - Non-blocking: add the token-rotation drill (two restarts, old 401 / new 200) to the recorded walkthrough — it is safe on a temp data root and is one of the guide's exit criteria.
  - Non-blocking: name the PDF for the `--until S0` walkthrough (no small committed fixture is named; `docs/references/card-networks/*.pdf` are real but large, and `_tmp/` samples are untracked).
  - Non-blocking (still open from iteration 1): unit `Description`/`After`/`Wants` values, the renderer's printed install command, XML escaping of substituted values, the probe's SIGTERM mechanism and stub creation, and the renderer's exit code for a missing token value.

## Verification

- payload b18d2e99de2017f15b9779a0e144ed7ff07ddb02bf7f319a29a2ac821f27c9a8 base=0d0b906cb9e872edc6fb7450e06703da2e8a1731 paths=["AGENTS.md","docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/age-guides/README.md","docs/references/pdf-pipeline-operations.md","docs/index.md","docs/logs/2026/12-22.md","docs/plans/pdf-pipeline-service/2026-12-22-0625-wi7-deployment-runbook-plan.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/deploy/env.example","tools/pdf-pipeline/deploy/launchd.plist.tpl","tools/pdf-pipeline/deploy/render.mjs","tools/pdf-pipeline/deploy/run-pdf-pipeline.sh","tools/pdf-pipeline/deploy/systemd.service.tpl","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/deploy.test.mjs"]
- pass test pdf-wi7-verify-20261222-1 exit=0 payload=b18d2e99de2017f15b9779a0e144ed7ff07ddb02bf7f319a29a2ac821f27c9a8
- pass doc-hygiene pdf-wi7-verify-20261222-2 exit=0 payload=b18d2e99de2017f15b9779a0e144ed7ff07ddb02bf7f319a29a2ac821f27c9a8
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 281 tests / 281 pass / 0 fail, exit 0 (8 consecutive green runs; the pre-existing worker timing tests flake rarely under full-suite parallel load, and the pre-WI7 baseline flakes too: 1 failure in 20 baseline runs)
- evidence test (deploy): `node --test tools/pdf-pipeline/tests/deploy.test.mjs` → 12 tests / 12 pass / 0 fail, exit 0
- evidence test (config): `node --test tools/pdf-pipeline/tests/config.test.mjs` → 23 tests / 23 pass / 0 fail, exit 0
- evidence doc-hygiene: `npm run check:docs` → exit 0 (references 86 active docs; timeliness 74 docs, no findings; garbled heuristic unchanged at 5 candidates / 4 likely, non-blocking)
- evidence walkthrough: temp data root, input generated from the committed `tools/ingest-pipeline/tests/helpers/build-pdf.mjs` (863-byte outline PDF) → both platforms rendered (`plutil -lint` OK, 0 unrendered tokens, launchd log dir created); `check-config` (host 127.0.0.1, port 0, workers 1, `auth required=false tokens=0`); wrapper `serve --port 0` (port 52308) → `/health` 200, `/v1/capabilities` 200 (20 endpoints), `client.mjs doctor` ok; `--until S0` upload → wait → download → unzip: job `job_20261221225046_2af87c9e` succeeded, ZIP 4 entries (1760 bytes), `unzip -t` no errors; SIGTERM → exit 0, one `server.stopped`, data-root lock removed; token rotation across two restarts: no token 401 / A 200 → A 200 + B 200 (overlap) → A 401 (revoked) / B 200
- evidence operator-only: `launchctl`/`systemctl` install and control (machine state), `systemd-analyze verify` (Linux only), and S1+ pipeline stages (MinerU and model endpoints) were not executed; each is marked with its reason in the guide's Verification Scope.

## Closure

- dispatch audit #audit-pdf-wi7-20261222-1-7a3c5e19 to pdf-wi7-auditor
- accepted #audit-pdf-wi7-20261222-1-7a3c5e19: independent audit passed: plan-status delivery-ready; 5 full-suite runs 4x281/281 green with 1 worker SIGTERM→SIGKILL timing flake reproduced on the pre-WI7 HEAD baseline (1/5, worker.test.mjs unchanged by WI7); npm run check:docs exit 0; payload reproduces b18d2e99 at its recorded base 0d0b906 (current HEAD 485d4fb differs only in the hashed base token); 11/11 adversarial probes passed (both platforms render with zero tokens, plutil -lint OK, log dir created, absolute node/ExecStart/EnvironmentFile; wrapper starts under PATH=/usr/bin:/bin with PDF_PIPELINE_NODE, missing env exits 2, 0.0.0.0 without token exits 2, LAN token /v1/queue 401/200, rotation A/B 200→both 200→A 401/B 200; PDF_PIPELINE_CONFIG honored and --config wins; invalid AUTH_REQUIRED invalid-config); independent S0 upload→wait→download→unzip round trip through the wrapper succeeded and stopped cleanly; roadmap M2-WI7 unticked with no roadmap diff; no launchd/systemd service installed payload=b18d2e99de2017f15b9779a0e144ed7ff07ddb02bf7f319a29a2ac821f27c9a8 ownership=whole-files

## Deferred But Adjudicated

### WI7 execution decisions (unpinned edges resolved during execution)

- Classification: `watch-only residual`
- Why Not Blocking Closure: each is a small contract edge the accepted review listed as non-blocking; each is now pinned consistently in code, tests, the guide, the owner doc and the package README.
- Decisions:
  - `PDF_PIPELINE_CONFIG` is applied as the file layer only when `--config` is absent (CLI wins); its source token is `file:<absolute>`. An empty path is unset, like every other empty env value.
  - `PDF_PIPELINE_AUTH_REQUIRED` accepts exactly `true`/`false`; empty is unset (consistent with every env override); anything else is `invalid-config` at `auth.required`.
  - `render.mjs --env-file` collides with Node's own `--env-file` option (Node consumes it anywhere in argv): with an existing file Node loads it and still forwards the argument, with a missing file Node exits 9 before the renderer. The runbook and walkthrough create the env file before rendering; the deploy test always passes an existing file.
  - The walkthrough PDF is generated on the spot from the committed `tools/ingest-pipeline/tests/helpers/build-pdf.mjs` instead of an untracked `_tmp/` sample or a large reference PDF.
  - Unit values are pinned: `Description=PDF pipeline service (asynchronous PDF ingestion over REST)`, `After=network-online.target`, `Wants=network-online.target`. The renderer prints the install command it never runs: launchd `mkdir -p ~/Library/LaunchAgents && cp '<plist>' ~/Library/LaunchAgents/<label>.plist && launchctl bootstrap gui/$(id -u) ~/Library/LaunchAgents/<label>.plist`; systemd `sudo install -m 0644 '<unit>' /etc/systemd/system/pdf-pipeline.service && sudo systemctl daemon-reload && sudo systemctl enable --now pdf-pipeline.service`.
  - launchd values are XML-escaped; systemd values are substituted verbatim.
  - The wrapper `exec`s the service, so the probe's SIGTERM uses `child.kill` on the same PID; the probe creates `<temp>/ingest-stub.mjs` and runs with a launchd-like `PATH=/usr/bin:/bin` plus `PDF_PIPELINE_NODE`.
  - Every renderer refusal exits 2 (unknown platform, unknown token, missing value, missing required argument); the unknown-token CLI case is proven by running a copied renderer against a deliberately broken template.
  - The second wrapper probe leaves `PDF_PIPELINE_AUTH_REQUIRED` unset, so its exit 2 proves the bind rule rather than the token requirement.
- Successor Required: `no`

### Pre-existing worker-test timing flake

- Classification: `watch-only residual`
- Why Not Blocking Closure: `worker.test.mjs` timeout/cancel cases are timing-sensitive (200 ms deadline, 100 ms kill grace, child startup under full-suite parallel load). It is untouched by WI7 and reproduces at the pre-WI7 baseline (1 failure in 20 baseline full-suite runs; the WI7 tree also passes 8 consecutive full runs). Reopen when it fails more than occasionally; the fix would be a test-fixture timing change, not service behavior.
- Successor Required: `no`
