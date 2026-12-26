---
status: active
mission: standalone
work-item: local:nop-dist-install-area
verify: [dist-check]
---

# 2026-12-26-nop-dist Install-Area Consolidation Plan

> Source: user request 2026-12-26 — unify scattered NOP install dirs (`~/nop-ib`, `~/.nop/cli`, `~/nop-git`) plus kms service packages under one install root `~/nop-dist`, keeping per-tool autonomy (no unified start/stop), with compatibility symlinks for zero downtime.

## Current Baseline

- `~/nop-ib/` — nop-ib.jar + `bin/` (ib, ib-run, ib-run-dev, start/stop sh/cmd) + `nop-ib.conf` + `logback-service.xml` + 17 ad-hoc `*.jar.bak-*` files.
- `~/.nop/cli/` — nop-cli.jar + `bin/nop-cli`; this path is the default install target of `tools/pdf-pipeline/deploy/install-nop-cli.mjs` and is referenced by `docs/handbook/pdf-pipeline-operations.md`.
- `~/nop-git/` — nop-git-cli.jar, nop-git-server.jar, `bin/` (git, nop-git-server), README.md.
- nop-ib serve is LIVE (pid 6552, port 8188, absolute classpath `/Users/abc/nop-ib/nop-ib.jar`); other sessions are actively running `ib-run check/test` right now.
- kms deployables live only inside the repo: `tools/pdf-pipeline/` (service, port 8130) and `tools/knowledge-query/` (separate service); each already exposes its own capabilities/openapi endpoints. No aggregated gateway exists yet.
- `~/nop-dist` does not exist. `~/.nop-ib-service/served-roots.txt` is runtime state (leave in place).
- `docs/context/public-tool-locations.md` is the owner doc for machine-level tool locations (currently covers ai-stack/LLM tools, not the NOP jars).

## Goals

- One install root `~/nop-dist/` with self-contained per-tool subdirectories named after their source repos: `nop-ib/`, `nop-cli/`, `nop-git/`, `nop-app-kms/`.
- Old paths keep working via symlinks (`~/nop-ib` → `~/nop-dist/nop-ib`, `~/.nop/cli` → `~/nop-dist/nop-cli`, `~/nop-git` → `~/nop-dist/nop-git`); the running nop-ib service and other active sessions are not disrupted.
- Per-tool `MANIFEST.md` records provenance (source repo, artifact version/date) and a single bak convention: old jars go to `versions/` inside each tool dir.
- kms deployables staged under `~/nop-dist/nop-app-kms/`: pdf-pipeline as a package symlink (REPO_ROOT contract, see Phase 3 Decision) and knowledge-query as a real copy with explicit `--root`, plus start/stop wrapper scripts; default deployment is BOTH packages (user ruling), and a unified aggregated `openapi.json` across deployed services is a named successor (see Deferred).

## Non-Goals

- No unified start/stop supervisor across tools (explicit user decision: each project starts/stops itself).
- No restart of the running nop-ib serve process.
- No aggregated capabilities/openapi gateway over kms services — deferred until the services actually run from nop-dist.
- No removal of the compatibility symlinks; caller-side migration (shell rc, docs, agents) is a later cleanup.
- No source-code relocation; repos remain the source of truth (`/Volumes/data2/app/*`).

## Task Route

- Type: `implementation-only change` (machine-level install layout + repo doc updates)
- Owner Docs: `docs/context/public-tool-locations.md`, `docs/handbook/pdf-pipeline-operations.md`
- Skill Selection Basis: none of the listed skills apply (no git history work, no requirement grilling — decisions already made with the user).

## Infrastructure And Config Prereqs

- macOS user home `/Users/abc`; `~/nop-dist` will be created there.
- Live nop-ib service must stay up; all moves happen with directory-level `mv` plus a symlink back, so the JVM's open handles and path resolution survive.
- kms packages need node/pnpm present at runtime; this plan only stages files, no service start.
- Rollback: reverse each `mv` and delete the symlink (each phase is independently reversible; `MANIFEST.md` records the original path).

## Phase 1 — Create layout, migrate nop-cli and nop-git

Targets: `~/nop-dist/**`, `~/nop-cli` compat via `~/.nop/cli`, `~/nop-git`

Skill: none

- [x] Add: create `~/nop-dist/` with subdirs `nop-cli/`, `nop-git/`; move `~/.nop/cli/*` → `~/nop-dist/nop-cli/` and `~/nop-git/*` → `~/nop-dist/nop-git/` (preserving `bin/` layout), then replace `~/.nop/cli` and `~/nop-git` with symlinks to the new dirs. Note (review nit): `mv` leaves the emptied `~/.nop/cli` dir behind — `rmdir` it before creating the symlink; `~/.nop` itself stays a real directory.
- [x] Add: write `MANIFEST.md` in both dirs: source repo, artifact names + sha256, migration date, original path, rollback command.
- [x] Proof: `~/nop-dist/nop-cli/bin/nop-cli --version` exits 0; `~/nop-git/bin/nop-git-server` launcher exists and is executable; `readlink ~/.nop/cli` and `readlink ~/nop-git` point at `~/nop-dist/...`; old-path invocation `~/.nop/cli/bin/nop-cli --version` also exits 0 through the symlink.

Exit Criteria:

- [x] Both tools fully functional at old and new paths (version/launcher checks pass).
- [x] No owner-doc update required (Phase 4 covers docs).
- [x] `docs/logs/` updated — satisfied by the aggregate closure entry in Phase 4.

## Phase 2 — Migrate nop-ib with live service intact

Targets: `~/nop-dist/nop-ib/**`, `~/nop-ib` symlink

Skill: none

- [x] Add: `mv ~/nop-ib ~/nop-dist/nop-ib && ln -s ~/nop-dist/nop-ib ~/nop-ib` executed as one compound step (review suggestion: minimize the millisecond window where in-flight `$HOME/nop-ib/...` resolutions fail between move and link). Review-verified safety basis: `bin/*` derive `DIST` from `BASH_SOURCE` (symlink-tolerant), `nop-ib.conf` and `logback-service.xml` contain no absolute paths, `~/.nop-ib-service/served-roots.txt` references nothing under `~/nop-ib`, and the live JVM holds the jar by fd which survives a directory rename.
- [x] Fix: consolidate all `nop-ib.jar.bak-*` files into `~/nop-dist/nop-ib/versions/` (names unchanged); keep the live `nop-ib.jar` at dir root. (Executor note: actual bak count is 16, not the 17 stated in the baseline — all present baks were moved, none remain loose.)
- [x] Add: `MANIFEST.md` with provenance (repo: nop-entropy / nop-ib build), current jar sha256 + date, original path, rollback command.
- [x] Proof: the serve process (pid 6552) is still alive and listening on 8188 (`lsof -iTCP:8188 -sTCP:LISTEN`); `~/nop-dist/nop-ib/bin/ib-run status` exits 0 against the live service (run from a Maven project root — the cwd of a non-Maven dir fails with a usage error by design, both paths identically); old path `$HOME/nop-ib/bin/ib-run status` also exits 0; `versions/` contains all former bak files (16 actual) and none remain loose in the dir root.

Exit Criteria:

- [x] Service continuity proven (same pid before/after, status command green via both paths).
- [x] No owner-doc update required (Phase 4 covers docs).
- [x] `docs/logs/` updated — satisfied by the aggregate closure entry in Phase 4.

## Phase 3 — Deploy kms service packages

Targets: `~/nop-dist/nop-app-kms/**`

Skill: none

- [x] Add: deploy pdf-pipeline as a package SYMLINK, not a copy: `~/nop-dist/nop-app-kms/pdf-pipeline` → `/Volumes/data2/app/nop-app-kms/tools/pdf-pipeline`. Decision (constrained, per draft-review finding B1): `src/config.mjs` computes `REPO_ROOT = PACKAGE_ROOT/../..` and `deploy/run-pdf-pipeline.sh` computes it from `script_dir/../../..`, and workers run child processes with `cwd: REPO_ROOT` (e.g. `ingestCli: tools/ingest-pipeline/cli.mjs`) — a bare copy at `~/nop-dist/nop-app-kms/pdf-pipeline/` would resolve REPO_ROOT to `~/nop-dist` and be non-functional. The symlink keeps REPO_ROOT = the repo root and is therefore the only honestly runnable deploy form today; a true standalone pdf-pipeline dist needs config support for absolute overrides and belongs to the openapi-successor plan, not this one.
- [x] Add: copy knowledge-query for real: `tools/knowledge-query/` → `~/nop-dist/nop-app-kms/knowledge-query/` (include `node_modules` — the runtime needs `js-yaml`; record the copy choice in MANIFEST; a rebuild via `pnpm install --frozen-lockfile` is the fallback if the copy is inconsistent). Wrappers must pass `--root /Volumes/data2/app/nop-app-kms` because the default corpus/analyzed paths resolve from the package's `../../` otherwise (`src/config.ts:28`). (Executor note: the copied tree was consistent, so no `pnpm install` fallback was run — node_modules copied intact.)
- [x] Add: `~/nop-dist/nop-app-kms/bin/` wrapper scripts `pdf-pipeline {start|stop|status}` and `knowledge-query {start|stop|status}`; the pdf-pipeline wrapper invokes the deployed symlink's `deploy/run-pdf-pipeline.sh` (REPO_ROOT stays the repo), the knowledge-query wrapper invokes the deployed `server.ts` with the explicit `--root` above (executor note: control actually goes through the deployed `scripts/kqs-ctl.mjs` with `KQS_CTL_ROOT` set, which itself starts `server.ts serve --root`; same contract). — print a hint if invoked without `--confirm`.
- [x] Add: `~/nop-dist/nop-app-kms/MANIFEST.md`: source repo `/Volumes/data2/app/nop-app-kms`, source commit hash, copy date, per-package contents, deploy contract per package (symlink vs copy + `--root` override), node_modules decision, note that `pipeline-data/` initializes on first start.
- [x] Proof: deployed tree exists; `node --check /Volumes/data2/app/nop-app-kms/tools/pdf-pipeline/server.mjs` (resolvable through the symlink path too) exits 0; `readlink ~/nop-dist/nop-app-kms/pdf-pipeline` points at the repo `tools/pdf-pipeline`; knowledge-query dir contains `package.json`, `server.ts`, and a populated `node_modules/js-yaml`; wrapper scripts pass `bash -n`; MANIFEST records the deploy contract and node_modules decision. (`node --check` alone proves syntax only — service viability is proven by the symlink contract check above, per review finding on false confidence.)

Exit Criteria:

- [x] Both service packages staged and syntactically verifiable; no service started.
- [x] No owner-doc update required (Phase 4 covers docs).
- [x] `docs/logs/` updated — satisfied by the aggregate closure entry in Phase 4.

## Phase 4 — Docs, log, full verification

Targets: `docs/context/public-tool-locations.md`, `docs/handbook/pdf-pipeline-operations.md`, `docs/logs/2026/12-26.md`

Skill: none

- [x] Fix: add a `NOP install root` section to `docs/context/public-tool-locations.md` recording `~/nop-dist` as the machine-level NOP install area, the four tool dirs, the compatibility symlinks, and the MANIFEST convention (current-tense, no history narration).
- [x] Fix: in `docs/handbook/pdf-pipeline-operations.md`, note that `~/.nop/cli` is a compatibility symlink to `~/nop-dist/nop-cli` and that the installer default target stays valid.
- [x] Add: `docs/logs/2026/12-26.md` aggregate entry for this plan (decision: nop-dist naming, symlink policy, kms artifact scope).
- [x] Proof (verify key `dist-check`): run the consolidated check covering all four tool dirs and all three compatibility symlinks —

  ```sh
  ~/nop-dist/nop-cli/bin/nop-cli --version \
  && ~/.nop/cli/bin/nop-cli --version \
  && test -x ~/nop-dist/nop-git/bin/nop-git-server \
  && test -x ~/nop-dist/nop-git/bin/git \
  && ~/nop-dist/nop-ib/bin/ib-run status \
  && lsof -iTCP:8188 -sTCP:LISTEN \
  && test "$(readlink ~/nop-ib)" = "$HOME/nop-dist/nop-ib" \
  && test "$(readlink ~/nop-git)" = "$HOME/nop-dist/nop-git" \
  && test "$(readlink ~/.nop/cli)" = "$HOME/nop-dist/nop-cli" \
  && test -f ~/nop-dist/nop-app-kms/MANIFEST.md \
  && test "$(readlink ~/nop-dist/nop-app-kms/pdf-pipeline)" = "/Volumes/data2/app/nop-app-kms/tools/pdf-pipeline" \
  && node --check /Volumes/data2/app/nop-app-kms/tools/pdf-pipeline/server.mjs \
  && test -f ~/nop-dist/nop-app-kms/knowledge-query/node_modules/js-yaml/package.json \
  && bash -n ~/nop-dist/nop-app-kms/bin/pdf-pipeline \
  && bash -n ~/nop-dist/nop-app-kms/bin/knowledge-query
  ```

  — exit 0 required.

Exit Criteria:

- [x] `dist-check` command exits 0 end-to-end (proof line recorded in `## Verification`).
- [x] Both docs updated and consistent with the live layout.
- [x] `docs/logs/` entry written.

## Execution

- Executor: exec-nop-dist

## Draft Review Record

- dispatch review #review-r1-2026-12-26-2010-nop-dist-install-area-plan-iter1-01-a3f81c02 to review-nop-dist
- 2026-12-26：iteration 1，共识 reject #review-r1-2026-12-26-2010-nop-dist-install-area-plan-iter1-01-a3f81c02
  - Blocking B1 accepted: Phase 3 rewritten to a per-package deploy contract (pdf-pipeline = package symlink preserving REPO_ROOT; knowledge-query = real copy + explicit `--root`, node_modules copied); false-confidence note added to the Proof.
  - Blocking B2 accepted: `dist-check` now covers all four tool dirs, all three compat symlinks with asserted targets, the kms symlink contract, and both wrappers.
  - Non-blocking suggestions adopted: atomic `mv && ln -s` in Phase 2 (with verified safety basis recorded), `rmdir` note in Phase 1.

- dispatch review #review-r1-2026-12-26-2010-nop-dist-install-area-plan-iter2-02-b4e92d17 to review-nop-dist
- 2026-12-26：iteration 2，共识 pass #review-r1-2026-12-26-2010-nop-dist-install-area-plan-iter2-02-b4e92d17

## Verification

- pass dist-check exec1 exit=0
- Executor run notes:
  - `dist-check` requires a Maven-project cwd (its `ib-run status` step is a usage error by design outside a Maven project); executed from `~/app/nop-entropy`, exit 0.
  - Phase 1 deviation: `mv ~/nop-git/*` also leaves the emptied `~/nop-git` dir behind (the plan's `rmdir` note covered only `~/.nop/cli`); the first symlink landed inside it as `~/nop-git/nop-git`, caught by the dist-check readlink assertion, repaired (`rm ~/nop-git/nop-git && rmdir ~/nop-git && ln -s ~/nop-dist/nop-git ~/nop-git`), re-verified exit 0.
  - Phase 2 note: actual `nop-ib.jar.bak-*` count is 16, not the 17 stated in the baseline; all were moved to `versions/`, none remain loose.

## Closure

- dispatch audit #audit-r1-2026-12-26-2010-nop-dist-install-area-plan-round1-01-867df75a to audit-nop-dist
- accepted #audit-r1-2026-12-26-2010-nop-dist-install-area-plan-round1-01-867df75a: independent closure audit passed — nop-dist layout (4 tool dirs), 3 compat symlinks with asserted targets, 16 baks in nop-ib versions/ with none loose, MANIFEST sha256 recomputed and matched, wrapper --confirm hint (exit 0), live serve pid 6552 on 8188 confirmed, dist-check rerun by the auditor from ~/app/nop-entropy exit 0, Phase 4 docs current-tense with log entry scoped to decisions; no blocking findings.

## Deferred But Adjudicated

### Unified openapi.json over deployed kms services

- Classification: `out-of-scope improvement`
- Definition (user ruling 2026-12-26): not a gateway — a single aggregated `openapi.json` whose content is the union of the API definitions of whichever kms services are deployed: knowledge-query only → its definitions alone; pdf-pipeline also deployed → both merged. Default deployment = both services.
- Why Not Blocking Closure: no kms service is running from nop-dist yet; the aggregator needs live services to collect definitions from, and deserves its own contract design (merge rules, conflict handling, endpoint ownership).
- Successor Required: `yes` — new plan when pdf-pipeline and knowledge-query are actually started from `~/nop-dist/nop-app-kms/`; that plan implements the aggregated `openapi.json` with default-both deployment.

### Caller-side cleanup of compatibility symlinks

- Classification: `watch-only residual`
- Why Not Blocking Closure: symlinks keep every existing caller (shell rc, agent sessions, docs paths) working; removal risks breaking in-flight sessions.
- Successor Required: `no` — revisit if a caller inventory is ever needed.
