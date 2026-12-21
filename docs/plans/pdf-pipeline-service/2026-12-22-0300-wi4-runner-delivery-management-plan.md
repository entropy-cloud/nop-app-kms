---
status: active
mission: pdf-pipeline-service
work-item: M1-WI4
verify: [test, doc-hygiene]
---

# 2026-12-22-0300-wi4-runner-delivery-management-plan M1-WI4 Runner, delivery and queue management

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M1-WI4
> Related: `docs/architecture/pdf-pipeline-service.md` (Job Model, Queue And Workers, Endpoints, Storage Layout), `docs/plans/pdf-pipeline-service/2026-12-22-0100-wi3-execution-packaging-plan.md` (worker and packager this builds on)

## Current Baseline

- WI3 delivered store lifecycle primitives (`claimNext({at,totalStages})`, `finish`, `updateProgress`, `jobPaths`), the worker (`run(job,{signal})`), the ZIP writer and the packager (`result.zip` + `result-manifest.json`; `record.result = {workdir, zip:{size,sha256,filename}, files, published}`).
- `server.mjs` opens the store, builds jobs/routes, starts HTTP, and shuts down HTTP → store. Nothing claims or runs jobs.
- The router supports single-segment `{name}` only; the envelope has no file/binary sender.
- The four job routes are create/list/get/delete-queued. There is no result download, queue/worker view, retry, running cancel or retention.
- `pipeline-data/` is gitignored; tests use temp roots and port 0.

## Goals

- Run jobs automatically in a bounded pool with startup recovery, wake-on-create, pause/resume and a graceful, child-owning stop.
- Deliver results over HTTP: ZIP download, manifest, one path-confined file, with links that appear only when the capability exists.
- Complete the queue-management API: retry, running cancel, queue/workers views, log tail and pause/resume.
- Add TTL retention with tombstones and an admin purge, so the data root does not grow forever.
- Prove the stack in-process, then once with the real ingest CLI through S0.

## Non-Goals

- No auth enforcement beyond declared route scopes (M2-WI5), no rate limits or metrics endpoint (M2-WI5).
- No long-poll `wait`, client CLI or agent docs (M2-WI6); no deployment units (M2-WI7).
- No batch/multipart (M3-WI8), no events/webhooks (M3-WI9), no publication into `analyzed/` (M3-WI10).
- No change to the ingest CLI or the worker's stage semantics.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. Node ESM, `node:http`, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies. Tests use temp roots, port 0, the fake ingest CLI fixture and per-test `{timeout: 20000}`.
- New validated config keys in `config.default.json`: `workers.idlePollMs: 1000` (validated with `requirePositiveInteger(workers?.idlePollMs, ...)` in the `workers` section) and `limits.retentionSweepMs: 3600000` (added to `LIMIT_KEYS`, which is iterated over `limits`).
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the new modules/routes/tests and restore the roadmap lines; temp roots only.

## Phase 1 — Runner with a bounded pool, recovery, wake and server wiring

Targets: `tools/pdf-pipeline/src/runner.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/health.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/runner.test.mjs`, `tools/pdf-pipeline/tests/discovery.test.mjs`, `tools/pdf-pipeline/tests/lifecycle.test.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`, `tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs`

- [x] Add `src/runner.mjs`: `createRunner({store, config, log, now, worker})` → `{start, wake, pause, resume, stop, status}`.
  - `wake()` is a method that signals the internal wake primitive; the primitive is `{wait(ms): Promise<void>, signal(): void}` backed by one promise that resolves on signal or timeout (no lost wakeup: signal before wait resolves the next wait immediately).
  - `start()` is async: it runs recovery, then schedules the loop and resolves (it does not await loop completion). A second `start()` throws `Error('runner already started')`.
  - Recovery: every `running` record → `finish failed` with `error {reason:'worker-lost', message:'Worker process was lost', exitCode:null, details:{resumable:<state.yaml exists>}}`; log the count. A `cancelRequested` record keeps the flag; the reason stays `worker-lost` and the intent is visible in the record (documented).
  - Loop: `while (!stopping)`: if paused OR `active.size >= config.workers.concurrency`, `await wake.wait(config.workers.idlePollMs)` and continue (the loop never exits merely because the pool is full); else `claimNext({at, totalStages: config.pipeline.stages.length})`; if no record is claimable, `await wake.wait(config.workers.idlePollMs)` and continue; if a record was claimed and stopping became true while the claim was in flight, do NOT start a child: finish it `failed` with `worker-lost` (`resumable` as in recovery) and exit the loop; otherwise start `worker.run(job,{signal})` in a free slot. A settled run releases its slot in `finally` and calls `wake()`, which wakes the waiting loop so a freed slot is refilled immediately. This guarantees one `start()` keeps processing an unbounded stream of jobs.
  - Slots: exactly `config.workers.concurrency` (1..8). Each active run has an `AbortController`; a `finally` releases the slot and decrements busy on every path (success, rejection, abort).
  - `pause()` stops new claims (running jobs continue) and returns the paused boolean; at most one claim already in flight may still start a job after the call (documented, single-threaded window). `resume()` clears paused, signals and returns it.
  - `stop()` is idempotent and returns the same summary on repeat: set stopping, signal wake, abort every active run, await the loop promise, await all runs, return `{stopped:true, active:0, claimed, completed, failed}`. It never resolves while a child is owned; the worker's own SIGTERM→SIGKILL (`workers.killGraceMs`) bounds each run. There is no separate `graceMs` argument: `server.shutdownGraceMs` governs the HTTP drain only.
  - `status()` = `{running, paused, total: config.workers.concurrency, busy, slots: [{id:'slot-<n>', busy, jobId}], currentJobIds, claimed, completed, failed}`.
  - A rejected `worker.run` is logged as `runner.job-error`, increments `failed`, releases the slot and continues; the record may stay `running` for next-start recovery (documented).
- [x] Update `src/jobs.mjs`: `createJobsService({store, config, log, now, notify = () => {}})`, calling `notify(job)` after a durable create (never on replay); a throwing `notify` is logged and never turns a successful create into an error.
- [x] Update `src/health.mjs`: `probeHealth({..., workerStatus = () => ({total: config.workers.concurrency, busy: 0, paused: false})})`; `workers` uses `{total,busy}` and `queue.paused` uses `paused`.
- [x] Update `server.mjs serve` order: config → startup probes → store open → worker → runner → jobs service (`notify: () => runner.wake()`) → health closure (`summary: store.summary`, `workerStatus: runner.status`) → routes → HTTP start → `runner.start()`. A bind failure closes the store and never starts the runner. Shutdown: HTTP close → `runner.stop()` → `store.close()`. A held lock still exits 2; exit codes stay 0/1/2.
- [x] Decision: recovery fails `running` jobs instead of requeueing them; the retry route (Phase 3) is the explicit resume path.
- [x] Pin the jobs-api harness in the plan: `tests/jobs-api.test.mjs` builds the full stack with the runner created but NOT started, so every existing queued assertion stays valid; tests that need execution start the runner in their own block and `t.after` stops it. Exact link sets become: queued `{self, cancel}`, running `{self, cancel, log}`, succeeded `{self, result, files, log}`, failed/cancelled `{self, log, retry}` while `attempts < maxAttempts` else `{self, log}`. The existing cancelled-case assertion `{self}` is updated accordingly.
- [x] Proof: `tests/fixtures/fake-ingest.mjs` gains a `hold` mode (sleeps while staying SIGTERM-responsive) and marker files carrying pid and start/end timestamps, so concurrency and wake are observable.
- [x] Proof: `tests/runner.test.mjs` (fake CLI, temp store, per-test timeout) covers: a created job becomes `succeeded`; `wake()` shortens idle pickup; priority order across queued jobs; concurrency 2 runs two jobs with overlapping markers and never more than 2; a stream of 3 queued jobs with concurrency 2 all reach a terminal state (the loop refills a freed slot instead of exiting when full); recovery of a seeded `running` record → `worker-lost` with `resumable`; pause keeps a job queued and resume runs it; `stop()` during a SIGTERM-ignoring job returns only after SIGKILL with a terminal record; repeat `stop()` returns the same summary; second `start()` throws; `status()` slots/busy/currentJobIds; a worker rejection is logged and the loop continues with the slot released.
- [x] Proof: `tests/discovery.test.mjs` is updated for `workerStatus`/`paused`; `tests/lifecycle.test.mjs` adds a spawned-server case: upload with the fake CLI, poll to terminal, assert `worker.log`, SIGTERM clean stop, lock removed.
- [x] Proof: `tests/config.test.mjs` covers `workers.idlePollMs` (validated in the workers section) and `limits.retentionSweepMs` (validated through `LIMIT_KEYS`).
- [x] Proof: `node --test tools/pdf-pipeline/tests/runner.test.mjs tools/pdf-pipeline/tests/discovery.test.mjs tools/pdf-pipeline/tests/lifecycle.test.mjs tools/pdf-pipeline/tests/config.test.mjs` exits 0.

Exit Criteria:

- [x] An uploaded job runs automatically in a bounded pool, and a restart never leaves a phantom `running` job.
- [x] Shutdown is ordered HTTP → runner → store, and `stop` owns every child until it exits.
- [x] Intake wakes execution immediately without busy-looping.

## Phase 2 — Result delivery routes

Targets: `tools/pdf-pipeline/src/router.mjs`, `tools/pdf-pipeline/src/envelope.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/openapi.mjs`, `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/tests/http-core.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Extend the router: `catchAll: true` on a route makes its LAST `{name}` segment match one or more remaining characters including slashes, decoded as a whole (`params.name`). A catch-all without a final `{name}` segment is a compile error. Public route paths keep the normal `{path}` spelling, so registry ⇔ capabilities ⇔ OpenAPI path identity is unchanged; OpenAPI emits that parameter with `in:path, required:true`.
- [x] Extend `src/envelope.mjs`: `sendBinary(res, status, body, {headers = {}, contentType, method, requestId})` and `sendFile(res, status, filePath, {headers = {}, contentType, method, requestId, log, createStream = createReadStream})`. `sendFile` stats the file, sets `Content-Length` and headers, and for `method === 'HEAD'` ends without ever calling `createStream` (the injected factory is the no-read observable); otherwise it streams through `res`. A stat error before headers is thrown as an `HttpError` so the router writes the standard 500 envelope with the request id; a stream error after headers destroys the response and logs `result.stream-error` (never an unhandled rejection).
- [x] Extend `src/openapi.mjs`: a registry response entry may carry `schema` (default `{type:'object'}`) so the ZIP response is `{type:'string', format:'binary'}` and text is `{type:'string'}`; a route may declare `responseContentType` per status through `responses[status].contentTypes` (already the projection source).
- [x] Jobs-service methods and routes:
  - `getResult({params, req})`: `GET /v1/jobs/{id}/result` scope `jobs:read`; invalid id → 400 `invalid-parameter {field:'id'}`; unknown → 404; not `succeeded` or ZIP missing → 409 `result-unavailable {status}`; `stat(zip).size !== record.result.zip.size` → 409 `result-unavailable {reason:'size-mismatch'}`; else 200 `application/zip`, `Content-Disposition: attachment; filename="<record.result.zip.filename>"` (never re-derived), `Content-Length` from `stat` (equal to the record by the preceding check), `X-Content-Sha256: <record.result.zip.sha256>`, and `method: req.method` passed to `sendFile` for HEAD.
  - `getFiles({params})`: `GET /v1/jobs/{id}/files` scope `jobs:read`; same 400/404/409; reads `result-manifest.json` (missing → 409 `result-unavailable`, corrupt or failing validation → 500 `internal-error {id}`); manifest validation is `{schemaVersion:1, jobId === id, files: unique safe relative paths each with {path,size,sha256}}`; returns `{jobId, files, total, manifest:{createdAt, generator, zip:<record.result.zip>}}`.
  - `getFile({params, req})`: `GET /v1/jobs/{id}/files/{path}` (catchAll) scope `jobs:read`; same 400/404/409 for the job and manifest as `getFiles`; `record.result.workdir` must be ONE safe path segment: equal to `path.basename`, not absolute, not `.`/`..`, no `/` `\` NUL or control character, at most 255 UTF-8 bytes (a sanitized PDF stem may contain spaces and Unicode, so there is no charset restriction); schema-validated in Phases 2/3. Workdir is `<jobDir>/work/<record.result.workdir>`; unsafe requested path (absolute, any `..` segment, backslash, or a realpath that differs from the joined resolved path / escapes the workdir) → 400 `path-not-allowed`; safe but not in the manifest or missing on disk → 404 `not-found`; a manifest `size` that differs from the on-disk size → 409 `result-unavailable`; else 200 with the bytes, `Content-Length`, `X-Content-Sha256` from the manifest, a content type from `{.md:text/markdown, .json:application/json, .png:image/png, .jpg|.jpeg:image/jpeg}` else `application/octet-stream`, and `method: req.method` for HEAD.
  - `toJobResource` adds `result` and `files` links only for `succeeded`, keeps `cancel` for `queued`, and `log`/`retry` only after Phase 3 registers them.
- [x] Decision: the workdir is immutable after packaging. The file route enforces realpath confinement and cross-checks the manifest size; it never serves a stale or escaping file.
- [x] Decision: link-set assertions are final-state and are proven once the Phase 3 routes exist (per the draft-review residual); Phase 2 proves the `result`/`files` gating and the existing cancelled assertion is updated in the same pass.
- [x] Decision: delivery methods return a descriptor (`{status, filePath, contentType, method, headers}`) because the pinned `getResult({params, req})` / `getFile({params, req})` signatures carry no response object; the route performs `sendFile` with `method: req.method`.
- [x] Proof: `tests/http-core.test.mjs` adds catch-all matching/decoding, a compile error without a final param, unchanged single-segment behavior, and a direct `sendFile` unit test with an injected `createStream` asserted NEVER called for `method:'HEAD'` (the no-read seam), while a GET streams the same file.
- [x] Proof: `tests/jobs-api.test.mjs` adds, with the runner executing the fake CLI to success: `GET /result` with `Content-Length` equal to the file size and the record, `Content-Disposition`, `X-Content-Sha256` and `unzip -t` when available; `GET /files`; `GET /files/<nested path>` byte-identical; HEAD on both (headers, empty body, `Content-Length` preserved; the no-read seam is proven in http-core); traversal/absolute/backslash/symlink → 400, unlisted/missing → 404; ZIP size mismatch and a corrupt manifest → 409/500; a corrupt `result.workdir` is rejected by the record schema; unknown job 404; invalid id 400; unfinished job 409 on all three; exact link sets for queued/running/succeeded.
- [x] Proof: `node --test tools/pdf-pipeline/tests/http-core.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] An agent can download the ZIP, inspect the manifest and fetch one file without path escape.
- [x] Unfinished jobs never serve partial results, and HEAD never reads a file body.

## Phase 3 — Queue management API

Targets: `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Extend `src/job.mjs` `RETRY_CLEARED_FIELDS` with `progress` (a retried job must not keep a stale stage pointer).
- [x] Extend the store:
  - `retry(id,{at,expiresAt})`: `failed|cancelled` AND `attempts < maxAttempts` → `queued` via `withStatus`, keeping `attempts`, clearing run fields (including `progress`), and setting the caller-provided `expiresAt` (ISO, validated later than `at`; the jobs service computes `at + config.limits.retentionMs`, so the store never needs config); appends `job.retried`; returns the clone. A wrong status → `IllegalTransitionError`; exhausted attempts → `RetryExhaustedError` (code `retry-exhausted`).
  - `requestCancel(id,{actor,at})` REPLACES the queued-only `cancel` (one authority, no alias): `queued` → cancelled record; `running` → sets `cancelRequested:true`, appends `job.cancel-requested`, returns the record (no `needsSignal` field; the worker polls the flag); terminal → `IllegalTransitionError`.
  - `oldestQueuedAt()`: the earliest `createdAt` among queued records or null.
- [x] Extend the jobs service and routes:
  - `DELETE /v1/jobs/{id}`: queued → 202 cancelled; running → 202 with `cancelRequested:true`; terminal → 409 `job-not-active`; 400/404 as usual. `toJobResource` includes `cancel` for queued AND running.
  - `POST /v1/jobs/{id}/retry` scope `jobs:write` → 202 `{job}`, 400, 404, 409 `job-not-retryable` (wrong status or attempts exhausted; the error message names which). The route catches `IllegalTransitionError` and `RetryExhaustedError` and maps BOTH to `job-not-retryable`, overriding the generic `job-not-active` translation.
  - `GET /v1/queue` scope `jobs:read` → `{paused, counts:<store summary>, workers:{total,busy}, oldestQueuedAt, activeJobIds}`.
  - `GET /v1/workers` scope `jobs:read` → `{total, busy, workers:<runner.status().slots>}`.
  - `GET /v1/jobs/{id}/log` scope `jobs:read`, query `tail` (strict integer 1..2000, default 200) → `text/plain` tail of `worker.log`; unknown → 404; no log yet → 200 empty body.
  - `POST /v1/queue/pause` / `POST /v1/queue/resume` scope `queue:admin` → 200 `{paused}`; idempotent.
- [x] `server.mjs` passes the runner (status/pause/resume) into the jobs service; the runner never imports jobs.
- [x] Proof: `tests/store.test.mjs` adds retry allowed/rejected/exhausted, the caller-provided `expiresAt`, progress cleared, requestCancel queued/running/terminal, oldestQueuedAt.
- [x] Proof: `tests/jobs-api.test.mjs` adds: retry a failed job → 202 queued and it runs again; retry a queued job → 409; retry with attempts exhausted → 409; cancel running (fake CLI hold) → 202 then eventually cancelled; cancel terminal → 409; queue shape before/after jobs and paused; workers busy during a job; log tail `tail=1` and a missing log; pause keeps a job queued and resume processes it; pause/resume idempotent.
- [x] Proof: `node --test tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] Every queue operation an operator or agent needs has a route: create, list, read, cancel (queued and running), retry, queue, workers, log, pause/resume.
- [x] The queue view and health agree on counts and pause state.

## Phase 4 — Retention sweep and admin purge

Targets: `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/retention.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/retention.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Extend the store: `expire(id,{at})` and `purgeExpired({at, limit = 100})`, both built on one internal `expireLocked(record,{at})` that assumes the mutex is held (the public `expire` takes the mutex once; `purgeExpired` reuses it while already holding the mutex, so there is no re-entrant deadlock).
  - `expireLocked`: only a TERMINAL non-expired record with `Date.parse(expiresAt) <= at` is eligible; an active record → `IllegalTransitionError`; an already-expired record is a no-op. It DELETES artifacts first (`result.zip`, `result-manifest.json`, `worker.log`, `work/`, `input/`), collecting per-path errors; only when every deletion succeeded it builds the tombstone by hand (`{...record, status:'expired', expiredAt, result:null, updatedAt}` keeping `error` so a failure reason survives), validates it with `validateJobRecord`, writes it atomically and updates the index. A deletion error returns `{record: <unchanged>, deleted, failed:[{path, reason}]}` and the next sweep retries the idempotent deletes; a crash between delete and tombstone leaves a terminal record whose result routes answer 409, and the next sweep expires it. The public return shape is `{record, deleted, failed}`.
  - `purgeExpired({at, limit = 100})`: under the mutex, select eligible records (terminal, non-expired, `Date.parse(expiresAt) <= at`) ordered by `expiresAt` then `id`, call `expireLocked` for up to `limit`, return `{purged: string[], failed: [{id, reason}]}`; a record that became active again (retry) is skipped by the eligibility re-check. Never touches queued/running records.
- [x] Add `src/retention.mjs`: `createRetentionSweeper({store, intervalMs, log, now})` → `{start, stop, sweep, timer}`; the interval timer is `unref()`ed and `stop` clears it (`timer()` returns the handle or null so tests can assert `hasRef() === false`). `sweep()` runs one `purgeExpired`, catches and logs any rejection, and returns `{purged, failed, error?}` (it never rejects). `server.mjs` creates it, runs one sweep at startup after recovery, starts the timer, and stops it BEFORE `runner.stop()`/`store.close()`. `POST /v1/admin/purge` scope `queue:admin` runs one sweep and returns the result.
- [x] Proof: `tests/store.test.mjs` adds the TTL boundary (`<= at`), delete-then-tombstone content, artifact deletion, idempotent expire, refusal for active records, purge ordering/limit/skip-after-retry, and a deletion failure leaving the record retryable.
- [x] Proof: `tests/retention.test.mjs` covers sweep results, `timer().hasRef() === false`, stop clearing the timer, and a rejecting `purgeExpired` being logged and returned as `error` without an unhandled rejection; it uses `node:test` `mock.timers` where a deterministic tick is needed.
- [x] Proof: `tests/jobs-api.test.mjs` adds: with a `retentionMs` override (or injected clock) past `expiresAt`, `POST /v1/admin/purge` expires a succeeded job; GET returns `expired`; replay creates a new job; result/files return 409; artifacts are gone; an active job survives.
- [x] Proof: `tests/config.test.mjs` covers `limits.retentionSweepMs` (LIMIT_KEYS) and `workers.idlePollMs`.
- [x] Proof: `node --test tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/retention.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] Terminal artifacts do not accumulate forever, and tombstones remain honest.
- [x] Active jobs are never deleted by retention.

## Phase 5 — Documentation and full-stack verification

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`

- [x] Update the owner doc in place: runner/pool/pause/recovery/wake/stop, slot model, result/file routes and confinement rules, retry/cancel state table (running cancel included), queue/workers/log routes, retention tombstone and purge, catch-all routing, config keys. No history narration.
- [x] Add runner/result/retention rows to `docs/context/codebase-map.md` Common Change Routes.
- [x] Update `tools/pdf-pipeline/README.md` with the full flow (upload → wait → download → file).
- [x] Append a WI4 entry to the top of `docs/logs/2026/12-22.md` with decisions and evidence.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.
- [x] Decision: the pinned probe used `minFreeBytes: 0`, but the delivered `LIMIT_KEYS` validation accepts positive integers only (`config.test.mjs` rejects 0 for every limit). The probe uses `minFreeBytes: 1` instead of weakening a WI1 config contract outside WI4 scope; the intent (floor effectively disabled) is unchanged.
- [x] Proof (live, manual, exact commands):

  ```bash
  set -euo pipefail
  mkdir -p _tmp/wi4-live
  printf '%s\n' '{"limits":{"minFreeBytes":1}}' > _tmp/wi4-live/config.json
  node --input-type=module -e "import {buildPdf} from './tools/ingest-pipeline/tests/helpers/build-pdf.mjs'; import {writeFileSync} from 'node:fs'; writeFileSync('_tmp/wi4-live/live.pdf', buildPdf({pages:[{text:'Chapter One\nHello'},{text:'Chapter Two\nMore'}], outline:[{title:'Chapter One',page:1,depth:0},{title:'Chapter Two',page:2,depth:0}]}))"
  node tools/pdf-pipeline/server.mjs serve --port 0 --data-root _tmp/wi4-live/data --config _tmp/wi4-live/config.json 2>_tmp/wi4-live/server.log &
  SERVER_PID=$!
  trap 'kill -TERM "$SERVER_PID" 2>/dev/null || true' EXIT
  PORT=""
  for _ in $(seq 1 100); do
    PORT=$(grep -o '"port":[0-9]*' _tmp/wi4-live/server.log 2>/dev/null | head -1 | cut -d: -f2 || true)
    [ -n "$PORT" ] && break
    sleep 0.1
  done
  [ -n "$PORT" ] || { cat _tmp/wi4-live/server.log; exit 1; }
  BASE="http://127.0.0.1:$PORT"
  ID=$(curl -fsS -X POST "$BASE/v1/jobs?until=S0&filename=live.pdf" -H 'Content-Type: application/pdf' --data-binary @_tmp/wi4-live/live.pdf | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.job.id))")
  [ -n "$ID" ] || exit 1
  STATUS=queued
  for _ in $(seq 1 120); do
    JOB=$(curl -fsS "$BASE/v1/jobs/$ID")
    STATUS=$(printf '%s' "$JOB" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.job.status))")
    case "$STATUS" in succeeded|failed|cancelled) break;; esac
    sleep 1
  done
  [ "$STATUS" = succeeded ] || { printf '%s\n' "$JOB"; exit 1; }
  curl -fsS -D _tmp/wi4-live/result.headers -o _tmp/wi4-live/result.zip "$BASE/v1/jobs/$ID/result"
  grep -i '^content-length:\|^x-content-sha256:\|^content-disposition:' _tmp/wi4-live/result.headers
  unzip -t _tmp/wi4-live/result.zip
  unzip -l _tmp/wi4-live/result.zip
  curl -fsS "$BASE/v1/jobs/$ID/files" > _tmp/wi4-live/files.json
  FIRST=$(node -e "const f=JSON.parse(require('fs').readFileSync('_tmp/wi4-live/files.json')); console.log(f.data.files[0].path)")
  curl -fsS -D _tmp/wi4-live/file.headers -o _tmp/wi4-live/one.md "$BASE/v1/jobs/$ID/files/$FIRST"
  grep -i '^content-length:\|^x-content-sha256:' _tmp/wi4-live/file.headers
  head -5 _tmp/wi4-live/one.md
  kill -TERM "$SERVER_PID"; wait "$SERVER_PID"; trap - EXIT
  ```

  Record the job id, ZIP entry count, `X-Content-Sha256`, and the fetched file path in Verification.

Exit Criteria:

- [x] Owner doc, codebase map, README and log match the delivered behavior.
- [x] Full suite, doc hygiene and one real-CLI upload→wait→download→file round trip are green.

## Execution

- Executor: pdf-wi4-executor

## Draft Review Record

- dispatch review #review-pdf-wi4-20261222-1-4a9d2e67 to pdf-wi4-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi4-20261222-1-4a9d2e67
  - Blocking (config/wake): line 58 waits on `config.workers.idlePollMs`, but the delivered config has only `workers.{concurrency,pollMs,killGraceMs}` (`config.default.json:34-38`) and validates only pollMs/killGraceMs (`src/config.mjs:209-210`); the key is not in the plan's new-key list (line 45), so `wait(undefined)` is a 0 ms timeout and the loop busy-spins. Fix: use `workers.pollMs` or declare `workers.idlePollMs` in config.default.json + validation + config.test.mjs, with a pinned default.
  - Blocking (wake contract): line 59 defines `wake` as `{wait(ms), signal()}`, while line 66 passes `notify: runner.wake` and line 64 calls `notify(job)` as a function; an object would throw (swallowed by the notify catch) and never wake the loop. "One promise resolves on signal or timeout" also pins neither lost-wakeup nor busy-loop behavior: without a latch every wait after the first signal returns immediately, and resetting at wait start loses a signal in the gap. Fix: pin `wake` as a callable signal function with `wake.wait(ms)`, a pending latch/generation, timer clear-on-signal and unref, and pin who signals when a slot is released.
  - Blocking (runner status vs /workers): line 62's `status()` has only `currentJobIds: string[]`, but line 112 requires `workers:[{id:'slot-<n>', busy, jobId}]` "from runner.status()". Fix: add a pinned slot array (id base, ordering, idle entries) or pin the exact derivation from currentJobIds, and make currentJobIds its projection.
  - Blocking (stop/pause/slot ownership): line 61 awaits active runs but not the loop; a `claimNext` already awaiting the store mutex can resolve after stop and start a new child, so stop can return while a child is starting. `pause()` has the same in-flight-claim window (line 60), and the plan does not say that a `worker.run` rejection releases the slot (line 63), which would silently shrink the pool. Fix: pin stop = set stopping + signal + abort + `await loopDone` (including an in-flight claim), the loop's post-claim stopping check and its unwind, the pause/claim rule, and slot release in `finally`.
  - Blocking (retry violates the owner doc and maps the wrong code): line 105 retries any failed/cancelled job, but the owner doc says retryable only while `attempts < maxAttempts` (owner doc line 236); `translate` maps `IllegalTransitionError` to `job-not-active` (`src/jobs.mjs:108-112`) while line 110 promises `job-not-retryable`; and `withStatus(...,'queued')` clears only `RETRY_CLEARED_FIELDS` (`src/job.mjs:60-68`), leaving the old `progress`, while the immutable `expiresAt` is kept (`src/store.mjs:450-454`) so a retried job can expire immediately. Fix: pin the maxAttempts check and 409 code, the retry error mapping, progress clearing (add `src/job.mjs` to targets if needed), and the expiresAt decision.
  - Blocking (cancel authority/return): line 106 pins `{record, needsSignal:true}` only for running and leaves the queued return shape open; `needsSignal` has no consumer because the runner exposes no per-job abort (line 55) and server passes only status/pause/resume (line 116); line 88 keeps `cancel` only for queued although DELETE now applies to running (line 109); and `store.cancel` (`src/store.mjs:464-493`), still used by `jobs.cancelJob` (`src/jobs.mjs:251-258`), remains a second authority. Fix: pin both return shapes, consume needsSignal via a pinned runner cancel/per-job controller or drop it and state the poll latency, add the running cancel link, and state whether `cancel` is replaced.
  - Blocking (expire/purge): line 130 does not pin the order of the tombstone write vs artifact deletion; if the tombstone lands first, a failed delete is never retried because `expired` is terminal and excluded from later sweeps, so artifacts leak forever (exit criterion line 139). `purgeExpired` selects outside the store mutex and expires per id; a concurrent `retry` can move a selected terminal job back to queued, so `expire` must re-read under the mutex and refuse non-terminal records (recorded in `failed`). Also unpinned: expire's return shape (how errors reach `failed`), its own TTL check, and idempotent-expire behavior. Fix: pin delete-then-tombstone (or a retry ledger), the under-mutex re-check, the TTL rule, the return shape and the idempotent path.
  - Blocking (/files manifest projection): line 86 returns `manifest.zip {size,sha256,filename}`, but the delivered manifest has no `zip` field (`src/packager.mjs:98-117`); the ZIP identity is `record.result.zip` (`src/worker.mjs:367-372`). It also leaves manifest validation (jobId binding, unique safe relative paths, size/hash shape) and the missing/corrupt mapping for `/files/{path}` unstated. Fix: project `zip` from the record (or change the manifest and add the packager + tests + owner doc), and pin the validation and error mapping.
  - Blocking (HEAD/sendFile): the router implements HEAD by running the GET handler against a capture sink that is not a Writable stream (`src/router.mjs:81-133,206-222`); `sendFile` therefore must receive `method:'HEAD'` and only write headers, but no route is told to pass `req.method`, and the capture's `end` sets no status (a non-200 HEAD relies on writeHead). `sendFile` also has no logger although line 83 says post-header stream errors are logged (`src/envelope.mjs` has none), and an async read error after `writeHead` cannot become a 500 envelope. The HEAD proof (line 92) asserts no body, not that no bytes were read; pin an observable for "HEAD never reads". Fix: pin `method: req.method`, header-only HEAD, a log/onError option, open-before-headers (or state post-header errors only destroy), and the no-read evidence.
  - Blocking (result/file route sources and confinement): line 85 re-derives `Content-Disposition` `<target>-<id8>.zip` although `record.result.zip.filename` is the single source (`src/packager.mjs:124`); Content-Length has no pinned source and the stat-vs-result size mismatch behavior is unstated (line 90 covers only the manifest); `X-Content-Sha256` format is unstated. For `/files/{path}`, the plan never says the workdir is `<outputRoot>/<record.result.workdir>` (`src/store.mjs:636-657`), and realpath confinement alone accepts a symlink that points inside, contrary to line 87's "symlink → 400" (a decoded `%00` also reaches fs as a 500, not `path-not-allowed`). The proofs (line 92) also omit succeeded-but-missing-ZIP, missing/corrupt manifest and size-mismatch cases. Fix: pin the filename/Content-Length/mismatch rule, the hash header, the workdir source, lstat-based symlink and control-character rejection, and the missing proof cases.
  - Blocking (registry/OpenAPI): `operationResponses` hardcodes `{type:'object'}` for every <400 response (`src/openapi.mjs:42-49`), so line 89's binary `application/zip` schema cannot be expressed; the file route's five content types share one schema and are not pinned. The `GET /log` route must also declare `text/plain` in the registry or capabilities/OpenAPI stay wrong (the current registry declares only application/json; `sendText` is unused). Fix: pin the route `schema` field and the openapi change, the file-route schemas, and the log response content type.
  - Blocking (retention timer ownership/testability + config validation): line 131 puts the sweep in server.mjs, but the Phase 4 proof lives in jobs-api.test.mjs, whose harness never runs server.mjs, so "the timer is unref'ed and cleared on shutdown" (line 134) has no seam; the plan also does not say where the timer stops relative to `runner.stop()`/`store.close()` or what a sweep after close does (an unhandled rejection can crash). The clock-advance mechanism for "past expiresAt" is also unpinned (the harness ticks 1 ms per call; a 7-day TTL needs a retentionMs override or an advance seam). Separately, `limits.retentionSweepMs` is not in `LIMIT_KEYS` (`src/config.mjs:30-37,212-214`) and config.test.mjs is neither a target nor a proof. Fix: extract a pinned testable helper (sweep/stop, `hasRef()` assertion), pin stop-before-store-close and sweep error handling, pin the clock seam, add the validation and config.test.mjs.
  - Blocking (concurrency/wake proofs are not realizable as scoped): `tests/fixtures/fake-ingest.mjs` writes a persistent workdir at start and has no exit/concurrency marker (`tests/fixtures/fake-ingest.mjs:46-98`), so "concurrency 2 ... overlapping marker files ... never more than 2" (line 68) is tautological with two jobs or unobservable after exit; fake-ingest.mjs is not a target. The wake proof depends on the nonexistent idlePollMs. Fix: add fake-ingest.mjs to targets with a pinned concurrency/exit marker (or count live child pids) and pin the wake measurement (large idle poll, duration bound).
  - Blocking (jobs-api harness vs existing tests): the harness starts no runner (`tests/jobs-api.test.mjs:55-85`), and existing tests assert a created job stays queued (lines 145-154, 224, 398-403, 508-511); a runner in the shared harness races them. The plan says "with the runner running the fake CLI to success" (line 92) but not how. It also leaves implicit that line 403's exact cancelled link set `{self}` changes when Phase 3 adds `retry` for cancelled. Fix: pin the harness strategy (per-test runner or paused default) and name the existing assertions that must change.
  - Blocking (live probe not executable cold): line 152 gives no exact commands, no PDF generator command (the outline-capable builder is `tools/ingest-pipeline/tests/helpers/build-pdf.mjs`), no way to learn the ephemeral port from `--port 0`, no upload/poll/download/fetch commands and no chosen manifest path; "only needs S0" is asserted, not established. Fix: write the exact sequence (temp root, generated outline PDF, parse the `server.started` port, curl upload with until=S0, poll, download, unzip -t, list, fetch one path) and the S0-only evidence.
  - Blocking (target omissions): Phase 3 requires a server.mjs change ("Server passes runner ...") but server.mjs is not a Phase 3 target; Phase 4 adds `POST /v1/admin/purge` without `src/jobs.mjs` (or a named retention module) in the targets, so the handler owner is undefined. Fix: add the files (or name the already-targeted owner) per phase.
  - Non-blocking: a second SIGTERM force-exits while children live (`server.mjs:121-126`); the orphan ingest can keep writing the workdir while recovery marks the job failed and a retry starts a second writer. Record the child pid or kill children on force-exit, and document it.
  - Non-blocking: `runner.start()` runs after HTTP bind (line 66); if it rejects, nothing pins closing HTTP/store. Pin the failure path or start the runner before binding.
  - Non-blocking: `GET /log` does not pin invalid-id 400 or `tail` range validation; `retry` does not wake the runner (poll latency only); `toJobResource` gates `log` on "has a log file", which a pure record projection cannot know (`src/jobs.mjs:61-85`).
  - Non-blocking: Rollback says "restore the roadmap lines" although the roadmap is coordinator-owned; `## Deferred But Adjudicated` is empty although size-only manifest integrity, corrupt/orphan retention and the orphan-child risk are adjudicated residuals that need a classification and reopening event.
- dispatch review #review-pdf-wi4-20261222-2-8e5b1c73 to pdf-wi4-reviewer
- 2026-12-22：iteration 2，共识 reject #review-pdf-wi4-20261222-2-8e5b1c73
  - Note: iteration 1's 16 blockers are largely resolved (declared config keys, callable wake, slot status, stop awaits the loop, retry bounds/progress, one cancel authority, manifest zip from the record, a retention module, target coverage, a live-probe skeleton). The remaining and new blockers are below.
  - Blocking (runner loop/stop): line 59 has no `active.size < concurrency` guard before `claimNext`, so a wake while all slots are busy claims a job with no free slot; a settled run releases the slot (line 60) but never signals the wake, so a free slot can idle until `idlePollMs`. Line 62 aborts active runs and then awaits the loop, so a claim in flight at abort time starts a run that was never aborted and `stop` can wait for a full job (`graceMs` is never used). Fix: pin the slot guard, the settle signal, and the post-stop claim behavior (do not start, or start with an already-aborted controller); define or drop `graceMs`.
  - Blocking (retry): line 109 sets `expiresAt` from `retentionMs`, but `store.retry(id,{at})` has no such argument and the store is opened without config (`src/store.mjs:212-218`), so the value has no source. Line 114 promises 409 `job-not-retryable` for wrong status or exhausted attempts, but `translate` (`src/jobs.mjs:108-112`) maps `IllegalTransitionError` to `job-not-active` and the new `RetryExhaustedError` has no mapping. Fix: pass the new `expiresAt` (or `retentionMs`) from the jobs service and pin the retry-specific mapping of both errors to `job-not-retryable`.
  - Blocking (expire): line 134 writes the expired tombstone "then" deletes, but says a deletion error leaves the record non-expired for the next sweep; because `expired` is terminal and later sweeps exclude it, that requires an unstated tombstone rollback or the artifacts leak forever. Also unpinned: `expire`'s return shape feeding `purgeExpired.failed`, the outcome for an active record, and tombstone contents (`withStatus` accepts no fields for `expired`, so `result`/`error` still point at deleted files). Fix: pin delete-then-tombstone (or an explicit rollback/retry ledger), the ineligible outcome, the return shape, and the tombstone fields.
  - Blocking (file-route workdir base): line 91 joins `<jobDir>/work/<record.result.workdir>`, but `validateResult` only requires a non-empty string (`src/job.mjs:248`); a corrupt record with `workdir:'../../x'` makes the confinement base itself escape, and the realpath-equals-joined check then passes. Fix: require one safe segment (`path.basename(x) === x`, not `.`/`..`, no separators) before joining, and add a seeded separator-bearing workdir test.
  - Blocking (delivery headers/manifest): `/result` still pins no `Content-Length` source and no stat-vs-`record.result.zip.size` rule, so a stale ZIP can be served with the record hash; `/files/{path}` does not pin missing/corrupt manifest behavior (only `/files` does), and manifest validation rules (jobId binding, unique safe relative paths) are not pinned. Fix: pin the size source and the 409 mismatch for `/result`, reuse the `/files` manifest mapping for `/files/{path}`, and add succeeded-but-missing-ZIP and corrupt-manifest proof cases.
  - Blocking (HEAD/sendFile/no-read proof): `sendFile(res,status,filePath,{...})` has no `requestId`, so the promised stat-error 500 envelope cannot call `sendError` as written (it must throw `HttpError` to the router or take `requestId`); no route is told to pass `method: req.method`; and the HEAD proof only asserts an empty body, not that no bytes were read. Fix: pin the envelope path, pass `req.method` in `getResult`/`getFile`, and prove no read (for example a chmod-000 file that stats but cannot be read still returns 200 headers).
  - Blocking (retention proof): `createRetentionSweeper` returns `{start,stop,sweep}` (line 136), so `retention.test.mjs` cannot call `hasRef()` on the timer handle; line 138's "fake timers are not available" is false on Node 25.3 (`node:test` `mock.timers` exists, verified), and sweep rejection handling is unpinned (an unhandled rejection can crash). Fix: expose/inject the timer handle or use `mock.timers`, pin the `hasRef` assertion, and catch sweep errors.
  - Blocking (config validation location): line 45 says both keys are added to `LIMIT_KEYS`, but `LIMIT_KEYS` is iterated over `limits` (`src/config.mjs:30-37,212-214`); `workers.idlePollMs` must be validated with `requirePositiveInteger(workers?.idlePollMs, ...)`. As written the default config either grows an unused `limits.idlePollMs` or fails startup. Fix: state the exact validation site for each key.
  - Blocking (jobs-api harness): the plan still does not pin how a runner enters the jobs-api harness (lines 95/121 "with the runner executing"); existing tests assert queued state (`tests/jobs-api.test.mjs:145-154,224,398-403,508-511`) and line 403's cancelled link set changes when Phase 3 adds retry. The paused-runner strategy exists only in the dispatch message, not in the plan. Fix: pin the harness strategy in the plan (paused runner plus per-test resume, or a separate runner harness) and name the assertions that change.
  - Blocking (live probe): lines 161-174 still fail cold: `_tmp/wi4-live` is never created, so `2>_tmp/wi4-live/server.log` fails; `PORT` is grepped immediately after `&` (race); the poll loop is unbounded and never exits on a failed job or empty `PORT`; no `/files/{path}` fetch is made despite the round-trip criterion; `curl -o` never captures `X-Content-Sha256` (line 174 requires it); the server is killed via `%1` rather than a captured `$!`; and no config lowers `minFreeBytes`. Fix: add `mkdir -p`, wait for the port with a bound, bound the poll and exit on failure, fetch one manifest path, capture headers, use `$!`, and pass `minFreeBytes: 0`.
  - Non-blocking: the wake primitive should pin that the promise is replaced after each wait and the timeout timer is cleared and unref'd; "one promise" can busy-loop if it is never replaced.
  - Non-blocking: pin the `slot-<n>` base and `jobId: null` for idle slots; pass `() => runner.status()` rather than the unbound method.
  - Non-blocking: pin retry/log link gating (retry: failed/cancelled; log: running or terminal non-expired) and update the Phase 2 link assertions in Phase 3.
  - Non-blocking: `GET /log` should pin invalid-id 400, the `tail` 400 code, the `text/plain` registry declaration, and a bounded tail read for a huge log.
  - Non-blocking: the file route should reject NUL/control characters as `path-not-allowed` (a decoded `%00` currently reaches fs as a 500) and validate `result.zip.filename` before using it in `Content-Disposition`.
  - Non-blocking: `retry` does not wake the runner (poll latency only); a second SIGTERM still force-exits with live children (`server.mjs:121-126`); `runner.start()` runs after bind with no pinned failure path.
  - Non-blocking: Rollback still says "restore the roadmap lines" (coordinator-owned); `## Deferred But Adjudicated` is still empty although size-only manifest integrity, corrupt/orphan retention and orphan children are adjudicated residuals that need a classification and reopening event.

- dispatch review #review-pdf-wi4-20261222-3-6d2b9f84 to pdf-wi4-reviewer
- 2026-12-22：iteration 3，共识 reject #review-pdf-wi4-20261222-3-6d2b9f84
  - Note: most iteration-2 blockers are resolved (retry expiry source and error mapping, expire ordering/return shape, `/result` size check, manifest validation, HEAD no-read seam, retention timer handle and mock timers, config validation sites, harness pinning, live-probe scaffolding). The remaining blockers are below.
  - Blocking (the runner loop still stalls): line 59's `while not stopping AND active.size < concurrency` exits as soon as the pool is full; the settle `wake()` (line 60) then has no loop to restart, so one `start()` processes at most `concurrency` jobs (with concurrency 1 a second queued or retried job never runs). Fix: make the loop wait instead of exit when full or paused (`while (!stopping) { if (paused || active.size >= concurrency) { await wake.wait(idlePollMs); continue; } ... }`) or pin a re-entrancy-guarded `pump()` invoked by wake and settle, and add a 3-job/concurrency-2 and a retry-after-failure proof.
  - Blocking (`result.workdir` schema rejects valid workdirs): the workdir is the sanitized PDF stem, which may contain spaces and non-ASCII and is up to 180 UTF-8 bytes (`src/upload.mjs:39-50`; existing tests accept `my report.pdf` and `报告.pdf`), and the packager records exactly that directory name (`src/packager.mjs:52`, `src/worker.mjs:368`). The proposed `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$` would make a legitimate `finish(succeeded)` fail. Fix: validate confinement (one segment: `path.basename(x) === x`, not `.`/`..`, no `/`, `\`, NUL/control, bounded bytes) instead of a charset, and test a space/Unicode/long stem.
  - Blocking (live probe still cannot fetch a file): S0 writes `outline.yaml` (plus state/decisions) and no `.md` (`tools/ingest-pipeline/src/core/stages/s0-structure-source.mjs:194`), but line 192 selects `files.find(x => x.path.endsWith('.md')).path`, which throws. Fix: select `files[0].path` or a `.yaml` file (the catch-all URL already handles slashes), and name the fetched output generically.
  - Blocking (expire cannot be implemented literally): line 135 says the tombstone is written "via withStatus (`expiredAt` set, `result:null`, `error` kept)", but `ALLOWED_FIELDS.expired` is empty (`src/job.mjs:55`), so `result` must be nulled after `withStatus` and re-validated; line 136 runs `purgeExpired` "under the mutex" and expires records, so calling the public `expire` (same non-reentrant `withMutex`, `src/store.mjs:290-298`) deadlocks. Fix: pin an internal `expireLocked` shared by both and the post-`withStatus` result mutation.
  - Blocking (HEAD no-read injection has no path): line 96 requires the injected `createStream` never to be called, but `sendFile`'s `createStream` option is unreachable from the jobs-api harness (`createJobsService` takes no such dependency). Fix: pin the seam (a service option or a direct `sendFile` unit test) and where the assertion lives.
  - Non-blocking: line 69's exact link sets are final-state sets (running/succeeded include `log`, failed/cancelled include `retry`), but the Phase 2 proof line 96 asserts them before the Phase 3 routes exist; pin interim sets or move those assertions to Phase 3.
  - Non-blocking: `GET /log` still does not pin the `text/plain` registry declaration, invalid-id 400 or the `tail` 400 code; a huge log needs a bounded tail read.
  - Non-blocking: the file route still accepts a decoded `%00` (fs throws a 500, not `path-not-allowed`) and uses `record.result.zip.filename` in `Content-Disposition` without validating it.
  - Non-blocking: wake timer clear/unref, the `slot-<n>` base and idle `jobId`, `workerStatus: runner.status` binding, retry not waking the runner, second-SIGTERM child orphaning, `runner.start()` failure after bind, the roadmap rollback wording and the empty `## Deferred But Adjudicated` remain from earlier rounds.

- dispatch review #review-pdf-wi4-20261222-4-b3f7d210 to pdf-wi4-reviewer
- 2026-12-22：iteration 4，共识 pass #review-pdf-wi4-20261222-4-b3f7d210
  - Note: the five iteration-3 blockers are resolved: the loop is `while (!stopping)` with an internal wait when paused or full (line 59) plus a 3-job/concurrency-2 proof; `result.workdir` is a confinement predicate, not a charset (line 92); the live probe fetches `files[0].path` (line 192); `expireLocked` is shared by `expire` and `purgeExpired` and the tombstone is hand-built, validated and written atomically (lines 134-136); and the no-read seam is a direct `sendFile` unit test in http-core (line 95).
  - Residual (non-blocking): line 96 still lists "injected `createStream` never called" in the jobs-api HEAD proof even though the seam is the http-core unit test; drop that clause from the jobs-api line (or define a service seam).
  - Residual (non-blocking): line 73 still says `workers.idlePollMs` is "under `LIMIT_KEYS`"; line 45 and line 141 state the correct split.
  - Residual (non-blocking): line 69 pins final-state link sets (running/succeeded include `log`; failed/cancelled include `retry`) while the Phase 2 proof line 96 asserts link sets before those routes exist; pin interim sets or move those assertions to Phase 3.
  - Residual (non-blocking): `GET /log` still leaves the `text/plain` registry declaration, invalid-id 400 and the `tail` 400 code implicit, and a huge log needs a bounded tail read; `purgeExpired` also needs to pin how `expireLocked`'s per-path failures become per-id reasons.
  - Residual (non-blocking): the file route still lets a decoded `%00` reach fs as a 500 instead of `path-not-allowed`, and uses `record.result.zip.filename` in `Content-Disposition` without validating it.
  - Residual (non-blocking): wake timer clear/unref, the `slot-<n>` base and idle `jobId`, `workerStatus: runner.status` binding, retry not waking the runner, second-SIGTERM child orphaning, `runner.start()` failure after bind, the roadmap rollback wording and the empty `## Deferred But Adjudicated` remain from earlier rounds.

## Verification

- payload 84ea0bc15ff2c2c0d24a250eec82e2e0596c29fc4fc9d44e6c1d404c1a876058 base=3110def994ea3c7dc827007e69bdeacc469728ea paths=["docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/logs/2026/12-22.md","docs/plans/pdf-pipeline-service/2026-12-22-0300-wi4-runner-delivery-management-plan.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/envelope.mjs","tools/pdf-pipeline/src/health.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/openapi.mjs","tools/pdf-pipeline/src/retention.mjs","tools/pdf-pipeline/src/router.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/runner.mjs","tools/pdf-pipeline/src/store.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs","tools/pdf-pipeline/tests/http-core.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/retention.test.mjs","tools/pdf-pipeline/tests/runner.test.mjs","tools/pdf-pipeline/tests/store.test.mjs"]
- pass test pdf-wi4-verify-20261222-1 exit=0 payload=84ea0bc15ff2c2c0d24a250eec82e2e0596c29fc4fc9d44e6c1d404c1a876058
- pass doc-hygiene pdf-wi4-verify-20261222-2 exit=0 payload=84ea0bc15ff2c2c0d24a250eec82e2e0596c29fc4fc9d44e6c1d404c1a876058
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 192 tests, 192 pass, 0 fail; 12/12 consecutive full-suite runs green and 50/50 runs of the queue/workers/log test (the slot assertion bounded-waits ≤2s for the running record's slot and then asserts the exact state)
- evidence doc-hygiene: `npm run check:docs` → exit 0
- evidence live: exact S0 probe (`minFreeBytes: 1`) → job `job_20261221200856_c7a63239`, ZIP 4 entries / 1706 bytes / sha256 `f56dac6e4a8accd7e76f94b39d8eaa299b83b56999994c278fe1b7d2e63d9f88`, `unzip -t` OK, `/files` first path `outline.yaml` (356 bytes, sha256 `3d82723a30e3aa8beb002b6f0542bb3e70215f45dd1f1c7397a2ce21056f30c5`) downloaded

## Closure

- dispatch audit #audit-pdf-wi4-20261222-1-2f6a9c58 to pdf-wi4-auditor
- accepted #audit-pdf-wi4-20261222-1-2f6a9c58: independently verified against the current payload: 10 full-suite runs green (192/192 each) plus 3 jobs-api runs and 10 lock-test runs (500 iterations, exactly one winner, no hang); 96 independent adversarial checks pass (3 jobs at concurrency 1 all finish, pause keeps queued then resume runs, running cancel is 202 and cancelled only after the SIGKILL grace, retry runs again to exhaustion then 409, ZIP unzip -t plus manifest plus nested file plus HEAD headers with no read of a chmod-000 file, traversal/absolute/backslash/NUL/symlink 400 and unlisted/missing 404, TTL purge tombstone with 409 result, replay creating a new job and an active job surviving, SIGTERM owns the child and removes the lock with no phantom running record after restart, health/queue/workers agree busy and paused); owner doc, codebase map, README and log match except one P2 doc nit (Endpoints DELETE row still says queued-only while Job states documents running cancel) payload=84ea0bc15ff2c2c0d24a250eec82e2e0596c29fc4fc9d44e6c1d404c1a876058 ownership=whole-files

## Deferred But Adjudicated
