---
status: active
mission: multi-format-document-pipeline
work-item: M4-WI23
verify: [ops-test, service-test, package-test, docs]
---

# multi-format-wi23-deployment Deployment, operations and version pinning

> Source: `docs/roadmaps/multi-format-document-pipeline-roadmap.md` M4-WI23; runbook `docs/references/pdf-pipeline-operations.md`; service owner `docs/architecture/pdf-pipeline-service.md`.
> Related: WI22 hardened input; WI24 runs the final acceptance.

## Current Baseline

- Deployment assets exist under `tools/pdf-pipeline/deploy/` (launchd/systemd templates, env template, renderer, wrapper) and the runbook covers install/token/backup/upgrade/troubleshooting.
- The JS libraries are already pinned in `tools/ingest-pipeline/package.json` with a committed `pnpm-lock.yaml`; the missing toolchain side is: no pinned Node/Java range, no `nop-cli` jar version or sha256, no lockfile hash, no probe and no offline path.
- A missing `nop-cli` or wrong Java version surfaces only when a job fails.
- `office-engine` reads `NOP_CLI_OPTS` only (it appends its own `-Xmx`); `NOP_CLI_JAR` is consumed by the installed launcher, not the engine.

## Goals

- `deploy/pins.json` with the pinned Node/Java ranges, `nop-cli` jar version + sha256 and the ingest lockfile sha256, plus a documented way to recompute and cross-check them.
- A network-free `install-nop-cli.mjs` (`--pins`, `--target`, `--force`) that verifies checksum and version before installing and never overwrites silently.
- A capability probe with injectable sources, exposed by `/health` and `/v1/capabilities` through a spawned CLI (never an import), non-fatal, bounded and path-free.
- A documented offline path (pnpm store seeding, local jar, linked MinerU venv guide) and a JDK install step, with the runbook updated.

## Non-Goals

- Upgrading any dependency or changing conversion behavior.
- The final acceptance drill (WI24).
- Packaging the toolchain as a container/image; the service runs from source.
- Pinning MinerU's internal Python packages: the venv is provisioned per machine by the existing guide, which the runbook links.

## Task Route

- Type: `implementation-only change`.
- Owner Docs: `docs/references/pdf-pipeline-operations.md`, `docs/architecture/pdf-pipeline-service.md`.
- Skill Selection Basis: no session skill governs deployment pinning; `Skill: none`. The git skill belongs to the coordinator.

## Infrastructure And Config Prereqs

- Tests are offline with fake runners and temp pin files; no Java or nop-cli is invoked by the default suite.
- Verification command binding for the frontmatter keys:
  - `ops-test` = `node --test tools/pdf-pipeline/tests/ops.test.mjs`
  - `service-test` = `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `package-test` = `pnpm -C tools/ingest-pipeline test`
  - `docs` = `npm run check:docs`
- No data migration; pins are reviewed values, never fetched at test time.

## Phase 1 — Pins, probe and projection contract

Targets: `tools/pdf-pipeline/deploy/pins.json`, `tools/ingest-pipeline/src/core/doctor.mjs`
Skill: none

- [x] Decision: `pins.json` is `{node: ">=25", java: ">=22", nopCli: {version, jarSha256}, launcherSha256 (the hash of the `deploy/nop-cli-launcher.tpl` template, not of the installed file, so a fresh machine can pin it before the first install), ingestLockSha256}`; `--print-pins` and the documented `shasum -a 256` commands recompute them, and the values change only by a reviewed edit.
- [x] Decision: `probeDependencies({ run, env, pins, readFile, sha256, resolveModule, timeoutMs = 10000, kill })` takes every source as injectable (so a test never edits the real pins) and pins each command: node = `process.execPath --version`; java = `$JAVA_HOME/bin/java -version` when `JAVA_HOME` is set, else `java -version`; nop-cli = `$NOP_CLI --version` with an absolute launcher; the jar hash of `$NOP_CLI_JAR`; mineru = `${MINERU_CLI:-vendor/mineru-venv/bin/mineru}` resolved from the package root and invoked with `--version`, parsed from `MinerU version: <x.y.z>` (fixture: `MinerU version: 4.3.0` plus `Python version: 3.14.3` must yield 4.3.0, never 3.14.3), required only when `DOC_PIPELINE_FORMATS` (comma-separated, default `pdf`, documented in env.example; a policy input, not a second format registry) contains `pdf`; JS deps through `resolveModule`, all `required: true` because the service registry accepts every format by default.
- [x] Decision: the run contract is `run(command, args, {env, timeoutMs, kill}) -> {code, stdout, stderr}`; `probeDependencies` owns the timeout and passes `{timeoutMs, kill}` down, the default runner spawns and sends SIGKILL, and a test injects a hanging runner plus a kill spy. Version parsing reads **both** streams and uses a per-dependency parser: node uses `/v?(\d+(?:\.\d+)*)/` (fixture `v25.3.0`), java takes the first token after `version` (`/version "?(\d+(?:\.\d+)*)/`) with a fixture of real multi-line Zulu output (`26.0.1+8` -> `26.0.1`), and `nop-cli --version` keeps `parseVersion`; node/java compare with `>=` range parsing.
- [x] Decision: the probe record is exactly `{pinsNopCliVersion: pins.nopCli.version, status, dependencies: [{name, required, status, version: string|null, timedOut?: true}]}` with one vocabulary `ok|missing|version-mismatch|checksum-mismatch` and the aggregate being the worst member in that order. A timed-out command marks that dependency `missing`, `version: null`, `timedOut: true`, and the injected `kill` is asserted to have been called.
- [x] Decision: the jar version has one authoritative source and normalization: the installer reads `META-INF/MANIFEST.MF` `Implementation-Version` through the bounded ZIP reader (no Java), normalizes the jar manifest version to `major.minor` (`2.0.0-BETA.1 -> 2.0`, `2.0 -> 2.0`; this normalization is scoped to the jar, never to Java's parsed version), and requires `normalized(jar) === pins.nopCli.version && normalized(jar) >= engines.office.min-version`; the runtime probe separately checks `nop-cli --version`. A violation is `version-mismatch`.
- [x] Decision: `/health` keeps its existing fields and 503 readiness behavior unchanged; this plan only adds a `dependencies` sub-object `{status: 'ok'|'degraded', counts: {ok, missing, 'version-mismatch', 'checksum-mismatch'}, items: [{name, required, status}]}` and a matching `dependencies: {probe: boolean, status, counts}` in `/v1/capabilities`. Neither carries command output, a path or a secret, and the probe never changes the HTTP status.
- [x] Decision: the service spawns `process.execPath <ingestCli> --doctor --json` (never imports ingest modules), bounded by `dependencies.timeoutMs` (default 10000, SIGKILL on expiry); `PDF_PIPELINE_DEPENDENCIES_PROBE` and `PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS` map in `config.mjs`. The probe runs at startup only and the owner doc records that staleness (unlike the per-request `health.mjs` checks).
- [x] Decision: the JDK step is `java >= 22` via `brew install openjdk` (macOS) or the distro package (Linux), or offline from a local JDK archive whose sha256 is recorded in the runbook; the probe verifies the version.
- [x] Proof: the constants, record shape and vocabulary are asserted by Phase 2-3 tests.

Exit Criteria:

- [x] Every dependency has a name, a required flag, a command and a status rule.
- [x] The JSON shapes are pinned before they are implemented.

## Phase 2 — Pinning and the nop-cli installer

Targets: `tools/pdf-pipeline/deploy/install-nop-cli.mjs`, `tools/pdf-pipeline/deploy/nop-cli-launcher.tpl`, `tools/pdf-pipeline/tests/ops.test.mjs`
Skill: none

- [x] Add: `install-nop-cli.mjs --jar <path> [--pins <path>] [--target <dir> = ~/.nop/cli] [--force] [--print-pins] [--verify]` verifies the jar sha256 and its normalized manifest version against the pins, refuses a mismatch (`checksum-mismatch`/`version-mismatch`), refuses an existing `<target>/bin/nop-cli` without `--force`, copies to `<target>/nop-cli.jar`, writes a launcher exporting `NOP_CLI_JAR` and `NOP_CLI_OPTS`, and contains no download code. `--verify` uses `--lock <path>` (default `tools/ingest-pipeline/pnpm-lock.yaml`), and `--print-pins` before the first install prints the jar/lock hashes plus the launcher template hash with a note that the installed launcher does not exist yet. It imports the bounded ZIP reader from `tools/ingest-pipeline/src/core/zip-reader.mjs` by relative path (pinned: both packages live in one repo and the deploy script is not the zero-dependency service runtime).
- [x] Add: `verifyPins({ jarPath, lockPath, pinsPath, launcherPath = ~/.nop/cli/bin/nop-cli })` checks the jar checksum, the jar version, the installed launcher (byte-identical to the template rendered with the target path) and the ingest lockfile sha256; `--print-pins` prints the recomputed values.
- [x] Add: tests with temp pins for a matching jar, a mismatch (nothing written), a wrong version, a missing jar, a changed lockfile, an existing launcher without `--force`, `--force`, `--print-pins` and `--verify` (launcher path included).
- [x] Proof: `node --test tools/pdf-pipeline/tests/ops.test.mjs` exit 0.

Exit Criteria:

- [x] A wrong jar is never installed.
- [x] No silent overwrite and no network code path.

## Phase 3 — Capability probe and service exposure

Targets: `tools/ingest-pipeline/src/core/doctor.mjs`, `tools/ingest-pipeline/cli.mjs`, `tools/ingest-pipeline/src/core/office-engine.mjs`, `tools/ingest-pipeline/tests/doctor.test.mjs`, `tools/pdf-pipeline/src/{health,config,capabilities,routes}.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/tests/health.test.mjs`, `docs/architecture/pdf-pipeline-service.md`
Skill: none

- [x] Add: the probe implementation and `node cli.mjs --doctor [--json]` (non-zero exit only when a required dependency is not ok; `--json` prints the pinned record).
- [x] Add: the service startup spawn (bounded, path-free) and its projection into `/health` and `/v1/capabilities`; the owner doc §Discovery and the probe-staleness note are updated.
- [x] Add: tests with fake runners for all-ok, missing Java (stderr-only version output still parsed), a nop-cli checksum mismatch, a wrong Node version, MinerU missing (required when formats include pdf, optional otherwise), a probe timeout (kill asserted), and the service projection for ok and degraded.
- [x] Proof: `node --test tools/ingest-pipeline/tests/doctor.test.mjs tools/pdf-pipeline/tests/health.test.mjs` exit 0.

Exit Criteria:

- [x] A missing required dependency is visible before a job runs.
- [x] A probe failure never prevents serving.

## Phase 4 — Offline install, runbook and final verification

Targets: `tools/pdf-pipeline/deploy/offline-install.sh`, `tools/pdf-pipeline/deploy/env.example`, `docs/references/pdf-pipeline-operations.md`, `docs/logs/2026/12-23.md`
Skill: none

- [x] Add: `offline-install.sh --jar <path> --store <dir>` requires pnpm (a documented prerequisite: it fails with a clear message and the online fallback `npm i -g pnpm` when absent, because Node 25 does not ship corepack), seeds the store (`pnpm -C tools/ingest-pipeline install --offline --frozen-lockfile --store-dir <dir>` (the only `pnpm-lock.yaml` lives there)), installs the pinned jar, runs `install-nop-cli.mjs --verify` and the probe, links the MinerU venv guide, and fails fast on a missing store entry with no network call.
- [x] Add: `env.example` pins `PATH` (including `~/.nop/cli/bin`) and `JAVA_HOME`, `NOP_CLI` (absolute launcher), `NOP_CLI_JAR`, `NOP_CLI_OPTS` (documented as not carrying `-Xmx`, which the engine derives from `jvm-max-heap-mb`), `DOC_PIPELINE_FORMATS`, `PDF_PIPELINE_DEPENDENCIES_PROBE` and `PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS`; `DOC_PIPELINE_FORMATS` is written by `server.mjs` from the service `FORMATS` registry (a consistency test asserts they match, so the probe and intake cannot drift); `env.example` is the single owner of `PATH`/`JAVA_HOME` (the launchd plist only points at the env file and the wrapper sources it without exporting its own values).
- [x] Add: runbook sections for JDK install, pin refresh, offline install, the probe and troubleshooting, noting that `DOC_PIPELINE_FORMATS` is registry-derived and that the MinerU version is informational only (no pin in `pins.json`).
- [x] Add: an `offline-install.sh --dry-run` test with a fake pnpm (asserts the exact `-C tools/ingest-pipeline ... --offline --frozen-lockfile --store-dir` argv, the jar install and the probe call, and that a missing store entry fails fast), or a recorded manual check in `## Verification`.
- [x] Add: one aggregate log section at the top of the shared `docs/logs/2026/12-23.md` (excluded from the payload; the coordinator commits it).
- [x] Proof: `node --test tools/pdf-pipeline/tests/ops.test.mjs` exit 0; `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit 0; `pnpm -C tools/ingest-pipeline test` exit 0; `npm run check:docs` exit 0.

Exit Criteria:

- [x] A fresh machine can install offline from the documented steps.
- [x] The runbook is the operations authority.

## Execution
- Executor: executor-wi23

## Draft Review Record
- dispatch review #review-run20261223-wi23-1-0d7e4b19 to reviewer-wi23
- 2026-12-23：iteration 1，共识 reject #review-run20261223-wi23-1-0d7e4b19
- dispatch review #review-run20261223-wi23-2-5a8f2c64 to reviewer-wi23
- 2026-12-23：iteration 2，共识 reject #review-run20261223-wi23-2-5a8f2c64
- dispatch review #review-run20261223-wi23-3-8e1b4d70 to reviewer-wi23
- 2026-12-23：iteration 3，共识 reject #review-run20261223-wi23-3-8e1b4d70
- dispatch review #review-run20261223-wi23-4-6b2d0f83 to reviewer-wi23
- 2026-12-23：iteration 4，共识 reject #review-run20261223-wi23-4-6b2d0f83
- dispatch review #review-run20261223-wi23-5-1c7a3e95 to reviewer-wi23
- 2026-12-23：iteration 5，共识 reject #review-run20261223-wi23-5-1c7a3e95
- dispatch review #review-run20261223-wi23-6-f4a2b817 to reviewer-wi23
- 2026-12-23：iteration 6，共识 pass #review-run20261223-wi23-6-f4a2b817

## Verification

- pass ops-test 20261223-wi23-exec-ops-test-1 exit=0 payload=f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f
- pass service-test 20261223-wi23-exec-service-test-1 exit=0 payload=f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f
- pass package-test 20261223-wi23-exec-package-test-1 exit=0 payload=f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f
- pass docs 20261223-wi23-exec-docs-1 exit=0 payload=f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f
- payload f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f base=9be1f5bccb952b34df1bd74e7e5014a31acf7e28 paths=["docs/architecture/pdf-pipeline-service.md","docs/references/pdf-pipeline-operations.md","docs/plans/multi-format-document-pipeline/2026-12-23-1545-wi23-deployment-plan.md","docs/roadmaps/multi-format-document-pipeline-roadmap.md","tools/ingest-pipeline/cli.mjs","tools/ingest-pipeline/src/core/doctor.mjs","tools/ingest-pipeline/src/core/office-engine.mjs","tools/ingest-pipeline/tests/doctor.test.mjs","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/deploy/env.example","tools/pdf-pipeline/deploy/install-nop-cli.mjs","tools/pdf-pipeline/deploy/nop-cli-launcher.tpl","tools/pdf-pipeline/deploy/offline-install.sh","tools/pdf-pipeline/deploy/pins.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/capabilities.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/health.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/tests/health.test.mjs","tools/pdf-pipeline/tests/ops.test.mjs"]
- evidence ops-test: `node --test tools/pdf-pipeline/tests/ops.test.mjs` 16 tests / 16 pass; covers pin match, checksum and version refusals with nothing written, missing jar, byte-identical launcher render, no silent overwrite, `--force`, `--print-pins`, `--verify` (launcher path), changed lockfile, no download code, offline-install dry-run argv, empty-store fail-fast and the pnpm fallback message.
- evidence service-test: 520 tests / 520 pass / 0 fail (baseline before this plan: 493/493). Adds ops 16 + health 11.
- evidence package-test: 689 tests / 671 pass / 0 fail / 18 skipped (baseline: 676 / 658 / 18). Adds doctor.test.mjs 13.
- evidence aggregate interpretation: the probe aggregate is the worst *required* member (the record still reports an optional dependency's own status). The exit-code rule and MinerU's required-when-pdf rule both key on `required`, so a missing optional MinerU is visible without degrading the summary; doctor.test.mjs asserts both cases.
- evidence docs: `npm run check:docs` exit 0 (check-doc-references 90 active docs; check-doc-timeliness 76 docs with no configured syntax findings; check-docs-garbled heuristic only, 284 files scanned).
- evidence Phase 3 scoped proof: `node --test tools/ingest-pipeline/tests/doctor.test.mjs tools/pdf-pipeline/tests/health.test.mjs` 24 tests / 24 pass / 0 fail.
- evidence live probe (this machine, scoped): `NOP_CLI=$HOME/.nop/cli/bin/nop-cli NOP_CLI_JAR=$HOME/.nop/cli/nop-cli.jar node tools/ingest-pipeline/cli.mjs --doctor` exit 0; record `status: ok`, node 25.3.0, java 26.0.1, nop-cli 2.0, mineru 4.3.0. Without `NOP_CLI` the nop-cli entry is `missing` (exit 1) as designed; the service probe never changes readiness either way.
- evidence jar identity: the real `~/.nop/cli/nop-cli.jar` has a 33322-entry central directory, so the installer reads its manifest with explicit `JAR_ZIP_LIMITS` (65535 entries / 1 GiB declared) instead of the 4096-entry default; the archive is already read into memory, so its own size stays the memory bound.
- note: the shipped service default for `dependencies.probe` is `false`; `deploy/env.example` enables it. A startup probe is awaited (bounded by `dependencies.timeoutMs`), so leaving it on by default would delay every bind by up to the probe deadline when an ingest CLI is slow or hanging.

## Closure
- dispatch audit #audit-run20261223-wi23-1-3f6a9b52 to auditor-wi23
- accepted #audit-run20261223-wi23-1-3f6a9b52: 4 phases landed; pins/jar sha256+manifest normalization/launcher+lock hashes verified, installer refuses wrong jar or silent overwrite with no network path, probe record/parsers/timeout/required-only aggregate and additive /health and /v1/capabilities projection verified, spawn uses `process.execPath` with registry-derived DOC_PIPELINE_FORMATS; ops 16/16, service 520/520, package 689 (671 pass, 18 skip), check:docs 0; roadmap WI23 unticked, no commit; 2 P2 + 2 P3 non-blocking findings. ownership=whole-files payload=f15677b598d0047fc5043aeec57eb63fb94b600ebd827b9e9d4f369fe81d7d7f

## Deferred But Adjudicated

### Containerized deployment

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: the service runs from source by design; an immutable image would pin the whole toolchain (JDK, nop-cli, MinerU) that this plan documents and is a distribution decision, not a missing capability.
- Successor Required: `no` (reopening trigger: a deployment requires an immutable image)
