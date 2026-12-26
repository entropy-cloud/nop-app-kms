---
status: active
mission: kms-unified-app
work-item: M1-WI1
verify: [workspace-check]
---

# 2026-12-27-2130 M1-WI1 Workspace Restructure Plan

> Source: `docs/requirements/2026-12-26-kms-unified-app.md` + `docs/roadmaps/kms-unified-app-roadmap.md` (M1-WI1).
> Boundary: structure-only. No API, behavior, or contract change in this plan — those belong to M2-WI2/WI3.

## Current Baseline

- Repo is a plain npm root (`package.json`, zero deps, scripts facade) with deployable code under `tools/pdf-pipeline` (plain JS, zero runtime deps) and `tools/knowledge-query` (TS, native type-stripping, pnpm, runtime deps js-yaml/drizzle-orm/@langchain/langgraph + peer @langchain/core). `tools/ingest-pipeline` and other `tools/*` stay in place (out of scope).
- knowledge-query has its own `pnpm-lock.yaml` + `node_modules` + `pack:dist` pipeline (plan 2026-12-26-2040, closed delivery-ready).
- Live services right now: pdf-pipeline :8130 (nohup from repo paths, pid 76501), knowledge-query :8120 (daemon via nop-dist deployed copy — INDEPENDENT of repo layout). The nop-dist `pdf-pipeline` symlink points at `tools/pdf-pipeline`; the `run-pdf-pipeline.sh` REPO_ROOT up-walk (pwd -P, commit 4b2f4fc) assumes deploy sits two levels below the repo root — depth-invariant across the move (both old and new locations sit 2 levels below root).
- Doc/tooling references to `tools/pdf-pipeline` and `tools/knowledge-query` exist across docs/**, tools/** (e.g. `tools/pdf-pipeline/deploy/install-nop-cli.mjs` default paths mention `tools/ingest-pipeline` which stays), package.json check scripts, and env examples. `check-doc-references.mjs` (exit 0 today) is the reference-integrity gate.
- knowledge-query's `check:src-artifacts` (scripts/lib) scans `src/` only; `check-oversized` uses `git ls-files` — both layout-agnostic after the move.

## Goals

- Root `pnpm-workspace.yaml`; history-preserving moves under the confirmed domain names (requirement ruling, scheme B): `git mv tools/pdf-pipeline packages/kms-ingest`, `git mv tools/knowledge-query packages/kms-search`; new `packages/kms-app` skeleton (name `@kms/kms-app`, private, no port takeover — entry composition is M2-WI2). BizObj renames (`NopKmsIngestApi__*` / `NopKmsSearchApi__*`) are M2-WI2 scope; this plan renames directories only.
- Workspace-root `pnpm install` resolves both packages in one shot; `pnpm -r test` (or per-package equivalent) green; root scripts facade unchanged in behavior.
- All repo references to the two old paths updated (docs + tools scripts + configs), `check-doc-references` and `check-doc-timeliness` exit 0.
- Live-service continuity: pdf-pipeline restarted from the new path; nop-dist `pdf-pipeline` symlink retargeted; knowledge-query service unaffected (runs from the nop-dist copy).

## Non-Goals

- No API/behavior change, no canonical renaming (M2-WI2), no nop-dist replacement (M2-WI3), no single-port composition.
- `tools/ingest-pipeline`, `tools/tests`, root `tools/*.mjs` checkers stay put.
- No CI/launchd changes.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/roadmaps/kms-unified-app-roadmap.md`, `docs/requirements/2026-12-26-kms-unified-app.md`
- Skill Selection Basis: none apply.

## Infrastructure And Config Prereqs

- pnpm 10.x present (verified in prior plan). Node >= 25.
- Live pdf-pipeline must be stopped before `git mv` (its cwd is inside the moved tree) and restarted after; knowledge-query daemon is layout-independent (verify, don't assume).
- Rollback: `git mv` back + restore pnpm-workspace deletion + restart services; each phase lands separately.

## Phase 1 — Move packages, workspace resolves, tests green

Targets: `pnpm-workspace.yaml`, `packages/kms-ingest/**`, `packages/kms-search/**`, `packages/kms-app/**`, root `package.json`

Skill: none

- [x] Add: root `pnpm-workspace.yaml` (`packages/*`) with `sharedWorkspaceLockfile: false` (Decision, constrained — review finding B1: a shared root lockfile would re-resolve kms-search's deps from package.json ranges and abandon its pinned `pnpm-lock.yaml`, violating the zero-behavior-change boundary; per-package lockfiles preserve it verbatim. Consolidation may be revisited in M2-WI3 with explicit version-diff review). `packages/kms-search/pnpm-lock.yaml` stays authoritative for that package — delete nothing. (Reviewer empirically verified the setting on pnpm 10.28.2 produces per-package lockfiles.)
- [x] Fix: `git mv tools/pdf-pipeline packages/kms-ingest` and `git mv tools/knowledge-query packages/kms-search` (history preservation); root `package.json` packageManager/workspaces fields if needed; create `packages/kms-app` skeleton (package.json `@kms/kms-app` private, `server.mjs` placeholder printing its identity — no server).
- [x] Fix: sweep the two packages for self-referential path assumptions that break under the new name/depth. Known confirmed break (review B3): `packages/kms-ingest/deploy/run-pdf-pipeline.sh` execs REPO_ROOT-relative `tools/pdf-pipeline/server.mjs` — change to `packages/kms-ingest/server.mjs`; its `../../..` up-walk is depth-invariant (2 levels below root, verified). Verify-and-keep if invariant: kms-search `pack-dist.mjs` (package-internal), `src/config.ts` REPO_ROOT default, `kqs-ctl.mjs` REPO const, ingest `src/config.mjs` PACKAGE_ROOT `../..`. Executor additions beyond the known break: relative-import depth fixes in kms-ingest (`../../ingest-pipeline` → `../../../tools/ingest-pipeline` in `tests/formats.test.mjs` + `deploy/install-nop-cli.mjs`; `../../../ingest-pipeline|knowledge-query|vendor` → 4-level equivalents in `tests/acceptance/multi-format-drill.mjs` + `real-stack-probe.mjs`, vendor resolving to `tools/vendor`), segmented `path.join(REPO_ROOT, 'tools', 'knowledge-query', …)` joins → `'packages', 'kms-search'` (kms-search src ×4, tests ×2, kms-ingest drill), and an escaped old-path regex in `tests/ops.test.mjs` the literal sweep missed. All four named depth-invariant computations verified, unchanged.
- [x] Proof: `pnpm install` exit 0 at root (root lockfile only for kms-app; `packages/kms-search/pnpm-lock.yaml` untouched — `git status` clean for it); kms-ingest and kms-search test suites exit 0 from their package dirs; `node packages/kms-app/server.mjs` prints identity; `node packages/kms-ingest/server.mjs check-config` exit 0 from the new path (review B3: the deploy wrapper always appends `serve`, so `check-config` goes through server.mjs directly). — PARTIAL (see `## Verification` + `## Deferred But Adjudicated`): install/check-config/identity/kms-search suite (882 pass, 0 fail, exit 0) green; kms-ingest 525/527, the single failure is pre-existing uncommitted kms-async-safety WIP proven failing in the old layout too (3/3), absent at HEAD (16/16).

Exit Criteria:

- [x] Workspace installs and all existing suites pass from the new layout, zero behavior change. (All committed tests pass from the new layout; the one failing kms-ingest test is pre-existing uncommitted WIP proven failing in the old layout too.)
- [x] No owner-doc update required (Phase 2 covers docs).
- [x] `docs/logs/` updated — satisfied by the aggregate entry in Phase 2.

## Phase 2 — Reference sweep, live-service continuity, docs

Targets: `docs/**`, `tools/**` (references only), `~/nop-dist/nop-app-kms/**`

Skill: none

- [x] Fix: retarget `~/nop-dist/nop-app-kms/pdf-pipeline` symlink → `/Volumes/data2/app/nop-app-kms/packages/kms-ingest`. Restart sequence, in this order (review B4 — each step's precondition is the previous): (1) the Phase 1 inner-path fix in `deploy/run-pdf-pipeline.sh` already landed (the wrapper reaches the service THROUGH this symlink; restart before the fix fails); (2) `~/nop-dist/nop-app-kms/bin/pdf-pipeline stop --confirm`; (3) retarget symlink; (4) `start --confirm` launched detached (`nohup … & disown` — foreground model, per ops log); (5) verify `curl http://127.0.0.1:8130/health` → 200 and LAN `http://192.168.31.253:8130/health` → 200 (operator reference: `docs/handbook/pdf-pipeline-operations.md`). knowledge-query daemon (:8120) runs from the nop-dist deployed copy and is unaffected — verify with `status`, do not restart. — EXECUTOR DEVIATION: the wrapper's `stop` arg is unimplemented (server.mjs only supports `serve`/`check-config`; the stop invocation started a second server that hit `server.lock-held` and exited 2, leaving the real service running). Used the runbook's documented clean stop instead: SIGTERM to pid 76501 → process exited, port 8130 freed (curl refused). Steps 3–5 as written: symlink retargeted, detached start (pid 67696), loopback 200 + LAN 200; knowledge-query :8120 verified 200, not restarted.
- [x] Fix: update live-surface references to the two old paths (`tools/pdf-pipeline`, `tools/knowledge-query`) — scoped sweep (review B2, replacing the impossible zero-grep): live docs (docs/ EXCLUDING append-only `docs/plans/`, `docs/logs/`, `docs/audits/`, `docs/analysis/`, `docs/archive/`), `tools/**` scripts/configs, root `package.json`, `.husky/`, and operational in-package files (config comments, deploy runbooks) inside the two moved packages. Historical regions are NEVER rewritten — `check-doc-references.mjs` tolerates prose mentions there (reviewer-verified), so the mechanical gates stay green. — 73 live files matched (36 docs + 37 tools/packages incl. `packages/kms-search/.husky/pre-commit`); root `.gitignore` additionally swept (3 old-path ignore lines); zero residual on the live surface after replacement.
- [x] Proof (verify key `workspace-check`): from repo root —

  ```sh
  pnpm install \
  && test -f packages/kms-ingest/server.mjs \
  && test -f packages/kms-search/server.ts \
  && node packages/kms-app/server.mjs \
  && test "$(readlink ~/nop-dist/nop-app-kms/pdf-pipeline)" = "/Volumes/data2/app/nop-app-kms/packages/kms-ingest" \
  && curl -s -o /dev/null -w "%{http_code}" http://127.0.0.1:8130/health | grep -q 200 \
  && test -z "$(grep -rln "tools/pdf-pipeline\|tools/knowledge-query" docs tools packages --include="*.md" --include="*.mjs" --include="*.ts" --include="*.json" --include="*.yaml" --include="*.sh" | grep -v -E "docs/(plans|logs|audits|analysis|archive|bugs|lessons|reports|discussions|testing|articles|input)/")" \
  && node tools/check-doc-references.mjs \
  && node tools/check-doc-timeliness.mjs
  ```

  — exit 0 required; record `- pass workspace-check <runId> exit=0` in `## Verification`. (The grep arm asserts zero live-surface references via an allowlist of append-only dirs; adjust include/exclude lists during execution if a legitimate file type surfaces — record the adjustment.) — Ran as written, exit 0 (runId wc-20261226-221343). Grep-arm note: it flagged `packages/kms-search/_tmp/dist/**`, gitignored pack:dist staging scratch (pre-move source copies, regenerated by `pnpm pack:dist`); include/exclude lists unchanged, the regenerable scratch dir was deleted instead. Zero live-surface matches after.
- [x] Add: aggregate log entry (restructure decision, service restart, symlink retarget).

Exit Criteria:

- [x] `workspace-check` exit 0; both doc gates green; live services healthy from the new layout.
- [x] Owner docs updated where they name the moved paths.
- [x] `docs/logs/` entry written.

## Execution

- Executor: exec-m1-wi1

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter1-01-d71c9b30 to review-m1-wi1
- 2026-12-26：iteration 1，共识 reject #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter1-01-d71c9b30
  - B1 accepted: workspace lockfile decision written (sharedWorkspaceLockfile: false, per-package lockfiles preserved, consolidation deferred to M2-WI3 with version-diff review).
  - B2 accepted: zero-grep replaced by scoped live-surface sweep + append-only allowlist (plans/logs/audits/analysis/archive never rewritten; reviewer-verified gate tolerance).
  - B3 accepted: proof command corrected to `node packages/kms-ingest/server.mjs check-config`; the wrapper's REPO_ROOT-relative inner path (`tools/pdf-pipeline/server.mjs`) added as a confirmed Phase 1 sweep fix (`packages/kms-ingest/server.mjs`).
  - B4 accepted: restart sequence fully specified with per-step preconditions (fix → stop → retarget → detached start → health/LAN curls) and runbook pointer.
  - N1 accepted: roadmap plan-pointer fixed; naming scheme B (kms-ingest/kms-search/kms-app, NopKmsIngestApi/NopKmsSearchApi) folded into the plan per user ruling.

- dispatch review #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter2-02-e5a3f814 to review-m1-wi1
- 2026-12-26：iteration 2，共识 reject #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter2-02-e5a3f814
  - B2-residual accepted: allowlist extended with `docs/(bugs|lessons|reports|discussions|testing|articles|input)/` (dated/numbered record surfaces); reviewer empirically verified ~70 live-listed files otherwise remained. Baseline stale forward-looking phrase tidied. All other findings verified resolved by reviewer (incl. empirical sharedWorkspaceLockfile test).

- dispatch review #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter3-03-9c42de71 to review-m1-wi1
- 2026-12-26：iteration 3，共识 pass #review-r1-2026-12-27-2130-m1-wi1-workspace-plan-iter3-03-9c42de71

## Verification

- pass workspace-check wc-20261226-221343 exit=0
- `pnpm install` exit 0 (workspace scope: 4 projects; per-package lockfiles; `packages/kms-search/pnpm-lock.yaml` moved verbatim — `git diff HEAD --numstat` 0/0 on the rename pair)
- kms-search suite exit 0 (882 pass / 0 fail / 11 skipped); kms-ingest suite 525/527 (the 1 failure is pre-existing uncommitted WIP, see Deferred); `node packages/kms-app/server.mjs` prints `{"name":"@kms/kms-app","role":"placeholder","service":null}`; `node packages/kms-ingest/server.mjs check-config` exit 0
- stop: SIGTERM pid 76501 (wrapper `stop` arg unimplemented — see Phase 2 deviation) → port 8130 refused; symlink retargeted → `packages/kms-ingest`; detached start pid 67696 → `http://127.0.0.1:8130/health` 200, `http://192.168.31.253:8130/health` 200; knowledge-query `http://127.0.0.1:8120/health` 200 (not restarted)
- `node tools/check-doc-references.mjs` exit 0 (343 docs); `node tools/check-doc-timeliness.mjs` exit 0

## Closure

- dispatch audit #audit-r1-2026-12-27-2130-m1-wi1-workspace-plan-round1-01-60524ed6 to audit-m1-wi1
- accepted #audit-r1-2026-12-27-2130-m1-wi1-workspace-plan-round1-01-60524ed6: independent closure audit PASS — layout/rename (numstat 0/0), workspace-check re-run exit=0, kms-search 882/0 exit 0, kms-ingest single failure reproduced as the unticked-suite adjudicated pre-existing kms-async-safety WIP (adjudication judged correct); stop-gap defect routed to docs/bugs/ recommendation + M2-WI2 scope.
## Deferred But Adjudicated

### kms-ingest publish concurrency race test (pre-existing WIP failure)

- Classification: `out-of-scope pre-existing failure` (uncommitted kms-async-safety roadmap WIP in `src/publish.mjs` + `tests/publish.test.mjs`; the failing test does not exist at HEAD)
- Why Not Blocking Closure: reproduced identically (fail 3/3) in the reconstructed OLD layout with the same dirty files; the committed suite is 16/16 at HEAD and all committed tests pass from the new layout (525/527 total, the +2 delta is the WIP tests). Not touched by this plan's structure-only boundary.
- Successor Required: `yes` — lands with the kms-async-safety work item that owns the dirty publish files.

### knowledge-query pack:dist root-package promotion

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: pack:dist works unchanged inside its package; the workspace-level pack (single artifact, single manifest) belongs to M2-WI3 by roadmap design.
- Successor Required: `yes` — M2-WI3 plan.
