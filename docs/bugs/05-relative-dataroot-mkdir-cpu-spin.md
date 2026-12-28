# Bug 05 — Relative dataRoot mkdir spins Node's mkdirp loop forever under a stale cwd

Date: 2026-12-28 · Component: `kms-ingest` file registry (`src/files.mjs`, wired in `src/routes.mjs`) · Severity: service-level (100%+ CPU burn, silent)

## 1. Problem

The deployed KMS service (PID 71188, up ~21h) burned 85–100% of one CPU core continuously (~1094 CPU-minutes) while serving all requests normally. CPU time accumulated on the **main thread inside Node's C++ `node::fs::MKDirpAsync` loop** with zero JS-level activity, so JS breakpoints, CPU profilers and monkey-patching `fs.promises.mkdir` all saw nothing. The process eventually died without a crash report.

## Reproduction

State needed: a Node process whose **cwd is stale/deleted** (here: the deploy directory `/Users/abc/nop-dist` was moved to `/Volumes/data2/app/nop-dist` and replaced by a symlink at 2026-12-27 19:30, while the service kept running from the old path). Trigger: any `fs.promises.mkdir(<multi-component relative path>, {recursive: true})`.

Minimal repro (verified on node 25.3.0):

```js
// run with cwd = a directory that another process then deletes
await mkdir('doc-data/files', { recursive: true }); // never returns, one core spins
```

`sample` on the victim shows the identical stack as the production service: `MKDirpAsync ... ::$_0::__invoke → uv_fs_mkdir`, forever.

## 2. Diagnostic Method

What made diagnosis hard: the loop lives entirely in C++ (Node's mkdirp continuation runs across libuv threadpool round-trips without re-entering JS), so JS breakpoints at `node:internal/fs/promises` never hit, the V8 CPU profiler recorded no app frames, and patching `fs.promises.mkdir` at runtime had no effect on already-imported bindings.

Path taken:

1. `sample` of the live process → all hot samples on the main thread in `MKDirpAsync`; ruled out request traffic (metrics counters static), timers (report showed one unref'ed timer) and worker loops (`/metrics` showed an idle queue).
2. Read Node's `node_file.cc`: on persistent `ENOENT`, the mkdirp walk-up oscillates and never terminates (e.g. between a missing mount point / stale cwd and its parent). This established that **one** stuck call suffices — no JS loop required.
3. Grepped the whole deployed tree for async recursive `mkdir` calls; only `kms-ingest` has them; only `files.mjs` builds its target from the **raw** `config.storage.dataRoot`, which is the relative string `"doc-data"` (`config.default.json`) — every other consumer goes through `resolveRepoPath()`.
4. Timelines matched: the only event that could invalidate cwd (deploy dir → symlink swap) happened mid-run; the fresh process (valid cwd) showed **zero** mkdir calls at idle.

## 3. Root Cause

- `createFileRegistry({ dataRoot: config.storage.dataRoot })` (`routes.mjs:71`) skipped the `resolveRepoPath()` normalization used everywhere else, so `files.put()` issued `mkdir("doc-data/files", {recursive: true})` — a **relative** path — on every deliverable mint.
- Under the moved-deploy-directory event the process cwd stopped resolving, `mkdir(2)` returned `ENOENT` persistently, and Node's C++ mkdirp algorithm (v25.3.0, `node_file.cc` `MKDirpAsync`) oscillated forever between walk-up and retry without any error/timeout escape.

## 4. Fix

`src/files.mjs` now resolves the data root **once inside the component boundary** (`const root = resolveRepoPath(dataRoot)`) and uses it for both `put()` and `get()`. A relative config value can therefore never reach an `fs` call as a relative path, regardless of future callers.

## 5. Tests

- `packages/kms-ingest/tests/files.test.mjs` (new, unit): a relative `dataRoot` must produce records under `resolveRepoPath(relative)` — asserted by writing into a tmp dir addressed via a repo-root-relative path (cwd-joined resolution would land elsewhere); absolute `dataRoot` passes through unchanged; `get()` round-trip and invalid-id handling.
- Full suite: `npm test` in `kms-ingest` — 534/534 pass.

Operational note: restart clears the loop for existing deployments (valid cwd after the symlink swap). The Node-level mkdirp weakness (no escape from persistent ENOENT) is worth an upstream report.
