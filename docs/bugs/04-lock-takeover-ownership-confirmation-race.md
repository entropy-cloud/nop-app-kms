# 04 Concurrent lock takeovers can leave zero winners

## Problem

- `acquireDataRootLock` in `tools/pdf-pipeline/src/lock.mjs` occasionally settles with **zero winners** when two contenders take over the same stale lock at once: both reject with `data-root-locked` while the lock file still names a dead owner.
- Minimal symptom: `store.test.mjs:687` "concurrent takeovers have exactly one winner (50 repetitions)" fails with `iteration N: exactly one winner — 0 !== 1`.
- Impact: a data-root is left unowned while both writers believe another writer holds it; the loser's error names a dead owner, which misleads operators. Severity: high for pipeline availability, no data corruption observed.

## Reproduction

- Environment: Node 22/25, `tools/pdf-pipeline/tests/store.test.mjs`, any machine under load (full-suite concurrency or slow CI).
- Steps: pre-write a lock owned by a dead pid, then run two `acquireDataRootLock({ lockPath, pid: process.pid, host, version })` calls concurrently via `Promise.allSettled` and repeat 50 times.
- Minimal reproduction: run the pdf-pipeline suite (`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`); it also reproduces with two concurrent acquisitions in `_tmp/wi1-exec/lock-diag.mjs`.

## Diagnostic Method

- The test failed only under full-suite load; running `store.test.mjs` alone passed 62/62, which ruled out a deterministic logic error and pointed at interleaving.
- Hypothesis 1 — dead pid reused by a short-lived child process (the test's old `deadPid()` spawned a child): **rejected** after replacing it with a fixed sentinel pid above the platform ceiling (`_tmp/wi1-lockfix2-*.log` still showed 0-winner failures, then passed only after the `lock.mjs` change).
- Hypothesis 2 — clock skew between the two contenders' `now()` values: **rejected**; the loser error carried the other contender's `startedAt`, not a stale timestamp mismatch.
- Decisive evidence: a temporary `LOCK-DIAG` print in `store.test.mjs` showed both rejected results carried `reason: held` and the final lock belonged to neither, and `_tmp/wi1-chain-1.log` recorded `ok 431` once the ownership retry landed.

## Root Cause

- The takeover path `rename(lock → stale) → read stale → createLock → confirmed` is not atomic across contenders. A second contender that read the same stale owner can rename the first contender's fresh lock away; the first contender's `confirmed` read then sees the rival's intermediate state and throws `held`, while the rival's `restoreLock`/`createLock` also throws `held`. Both refuse; zero winners.
- `restoreLock` returned `false` on `EEXIST` without deleting the renamed stale copy, leaving `server.lock.stale.*` residue that could confuse later inspections.

## Fix

- `tools/pdf-pipeline/src/lock.mjs`:
  - bounded ownership retry (64 attempts, each yielding with `setImmediate`) when the `confirmed` read does not match this call's owner, so a transient intermediate state is not treated as a permanent live lock;
  - `createdByThisCall` flag so an identical pre-existing owner (live-lock test fixture) is still refused as a rival, while a lock this call itself created is accepted on re-read;
  - `restoreLock` deletes the renamed stale copy when `link` hits `EEXIST`.
- Design intent: keep the one-writer-per-data-root contract unchanged; only stop the two contenders from mutually cancelling.

## Tests

- `tools/pdf-pipeline/tests/store.test.mjs:687` — 50 repetitions of concurrent stale takeovers assert exactly one winner, one `DataRootLockedError` loser, final lock ownership, and no stale files (unit/integration via real fs).
- `tools/pdf-pipeline/tests/store.test.mjs:516` — pre-existing live owner with an identical shape is still refused (guards against over-accepting).
- `tools/pdf-pipeline/tests/store.test.mjs:585` — deterministic loser through `afterStaleRename` hook.
- `tools/pdf-pipeline/tests/store.test.mjs:624` — a contender that renamed a fresh lock restores it and loses.

## Affected Artifacts

- `tools/pdf-pipeline/src/lock.mjs:94-107` — `restoreLock` cleans the stale copy on `EEXIST`.
- `tools/pdf-pipeline/src/lock.mjs:123-134`, `:144-148`, `:186-188` — bounded retry, `createdByThisCall` guard, created-by-us flag.
- `tools/pdf-pipeline/src/lock.mjs:204-216` — ownership confirmation retries instead of refusing.
- `tools/pdf-pipeline/tests/store.test.mjs:188-205` — stable dead-pid fixture sentinel.

## Notes For Future Refactors

- Do not treat `sameOwner(existing, owner)` alone as proof of ownership: a test or a pre-existing lock can carry the exact same owner shape; the `createdByThisCall` gate is what distinguishes self-created locks from rivals.
- Do not remove the retry bound; without it a contended lock could spin forever, and with it removed the mutual-refusal (zero-winner) bug returns.
- Any new branch inside the takeover path must clean `stalePath` on every exit path, otherwise `server.lock.stale.*` residue accumulates (the "no stale files" assertion catches it).

## Prevention Gap

- No adversarial concurrency test exercised two same-process contenders against the same stale lock; the failure only surfaced under full-suite load and was caught by the deep audit's AUD-01 baseline check rather than by CI.
