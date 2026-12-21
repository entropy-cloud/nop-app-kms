---
status: active
mission: pdf-pipeline-service
work-item: M2-WI6
verify: [test, doc-hygiene]
---

# 2026-12-22-0545-wi6-agent-client-plan M2-WI6 Agent workflow and client

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M2-WI6
> Related: `docs/architecture/pdf-pipeline-service.md` (§REST Contract, §Endpoints, §Job resource, §Discovery), `docs/plans/pdf-pipeline-service/2026-12-22-0300-wi4-runner-delivery-management-plan.md` (delivery routes)

## Current Baseline

- The service has create/list/get/cancel/retry/log/queue/workers/pause/resume/result/files/file/metrics routes, a runner, auth, guards and retention.
- There is no long-poll `wait` route and no client CLI; an agent must poll by hand and drive `curl`.
- `toJobResource` links are capability-gated but have no `wait` link.
- The discovery consistency test already asserts registry ⇔ capabilities ⇔ OpenAPI; the new routes must keep it satisfied.
- The service is zero-dependency ESM; Node >= 25 has global `fetch`.

## Goals

- Add a long-poll wait route so an agent can block until a job is terminal (or a bounded timeout) instead of polling.
- Ship one zero-dependency client CLI that covers the whole agent loop and the queue-management verbs, human-readable by default and machine-readable with `--json`.
- Make the one-command flow `upload --wait --download` work end to end, including auth and atomic file writes.
- Prove both surfaces: wait semantics in-process, client behavior with a stub fetch, and one spawned client ↔ live server round trip.
- Document the agent workflow with copyable examples.

## Non-Goals

- No new server-side job behavior beyond the wait route and its link.
- No SSE/events streaming (M3-WI9), no webhooks, no batch upload (M3-WI8), no deployment units (M2-WI7), no KMS publication (M3-WI10).
- No npm-published client, no shell completion, no interactive TUI.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. Node ESM, `node:http`/global `fetch`, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies; tests use temp roots, port 0, the fake ingest CLI and per-test `{timeout: 20000}`.
- No new config key. The wait poll interval is a constant (`WAIT_POLL_MS = 200`).
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the wait route and `client.mjs` plus their tests/docs; no persistent state.

## Phase 1 — Long-poll wait route

Targets: `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Add `jobs.waitForJob({params, query, sleep = defaultSleep, now = Date.now})`: validate the id (400) and `timeout` (strict integer 1..120, default 30), fetch the record (404), return immediately when it is terminal, else poll `store.get(id)` every `WAIT_POLL_MS` (200) until terminal or `now() >= deadline`; return `{job: toJobResource(record), timedOut: boolean}`. It never returns 504 and never holds the store mutex while sleeping. Both `sleep` and `now` are injectable so a deterministic test clock can advance by the slept amount.
- [x] Register `GET /v1/jobs/{id}/wait` scope `jobs:read`, query `timeout`, responses 200 (`{job,timedOut}`), 400, 404. `toJobResource` gains `wait` for every job (a terminal job returns immediately, an expired tombstone returns immediately).
- [x] Decision: wait is implemented by bounded polling rather than an event bus. It is durable across worker restarts, needs no new coupling from the store to the runner, and the 200 ms interval is invisible on a LAN; the cost is at most one indexed read per client per 200 ms and a documented `timeout` cap.
- [x] Proof: `tests/jobs-api.test.mjs` covers: already-terminal immediate `{timedOut:false}`; queued job with a running fake CLI resolves on success; paused runner + `timeout=1` with an injected fake `sleep` that advances an injected `now` by the requested milliseconds returns `{timedOut:true}` with the latest job (no real waiting, no collision with the harness's ticking clock); invalid id 400; unknown id 404; `timeout=0`, `timeout=121`, `timeout=abc` 400 with `details.field: 'timeout'`; unknown query 400; the wait link is present in GET/list.
- [x] Proof: `node --test tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] An agent can block for a terminal job with one request and a bounded timeout.
- [x] Wait is durable polling with no mutex held across sleeps.

## Phase 2 — Client core and management verbs

Targets: `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`

- [x] Add `client.mjs` exporting `main(argv, { env = process.env, fetchImpl = globalThis.fetch, stdout = process.stdout, stderr = process.stderr, cwd = process.cwd() } = {})` returning an exit code; the file entrypoint calls it. Zero dependencies, `parseArgs` from `node:util`.
- [x] Global options: `--url <base>` (default `PDF_PIPELINE_URL` or `http://127.0.0.1:8130`), `--token <value>`, `--token-file <path>`, `--json`, `--request-timeout <seconds>` (HTTP abort only, default 30, via `AbortSignal.timeout`), `--wait-timeout <seconds>` (used by `wait` and `upload --wait`, strict integer 1..120, default 120), `--help`, `--version`. Token precedence: `--token` > `--token-file` > `PDF_PIPELINE_TOKEN` > `PDF_PIPELINE_TOKEN_FILE`. The token is sent as `Authorization: Bearer` and is NEVER printed, echoed or included in an error.
- [x] One `request(path, {method, body, contentType, headers, expectBinary})` helper: joins the base URL and path, sends the token, parses the JSON envelope, and maps a non-2xx envelope to a `ClientError` carrying `code`, `message`, `status` and `details`. A transport error is `net-error`; an unparsable body is `bad-response`.
- [x] Verbs (each supports `--json`; the exact payload per verb is pinned in the `--json` rule below):
  - `upload <file> [--until S0..S6] [--profile p] [--target t] [--priority 0..9] [--filename name] [--idempotency-key k]`
  - `status <id>`
  - `wait <id>` (uses the global `--wait-timeout`; a wait request aborts at `waitTimeout + 5s` request margin)
  - `list [--status s] [--limit n] [--cursor c]`
  - `cancel <id>`
  - `retry <id>`
  - `queue`
  - `pause`, `resume`, `purge`, `metrics`
- [x] `--json` payload rule: `upload`, `status`, `wait`, `list`, `cancel`, `retry`, `queue`, `pause`, `resume`, `purge`, `metrics` print the parsed server envelope verbatim; `download` prints `{path, bytes, sha256}`; `files <id>` prints the manifest envelope and `files <id> <path> --out <p>` prints `{path, bytes}`; `doctor` prints `{checks, ok}`; the chained `upload --wait --download` prints ONE object `{job: <final job resource>, download: {path, bytes, sha256} | null}`.
- [x] Human output is compact and stable: one `key: value` block for a job (id, status, progress stage, attempts, createdAt, links), a table for list/queue. `--json` is exactly the parsed envelope for the envelope verbs; `download`, `files <id> <path> --out`, `doctor` and the chain use the payloads pinned above.
- [x] Exit codes: 0 success; 1 server/network failure; 2 usage error (unknown verb/flag, missing argument, invalid value). Usage goes to stderr.
- [x] Proof: `tests/client.test.mjs` imports `main` with a stub `fetchImpl` capturing `{url, method, headers, body, signal}` and an in-memory stdout/stderr; covers each verb's method/path/headers/body (including pause/resume/purge/metrics), every `--json` payload rule, human output, token precedence (all four sources), no token in any output or error, 401/404 envelope mapping to exit 1, usage errors to exit 2, and `--request-timeout` aborting a stub fetch that rejects when its `signal` aborts (the helper races the fetch against the signal; a never-resolving promise is not used).
- [x] Proof: `node --test tools/pdf-pipeline/tests/client.test.mjs` exits 0.

Exit Criteria:

- [x] Every verb in the client verb table (upload, status, wait, list, cancel, retry, queue, pause, resume, purge, metrics, download, files, doctor) is implemented and tested with the pinned `--json` payload.
- [x] The token never appears in output, and failures carry the server's code.

## Phase 3 — Download, files, doctor and the one-command agent loop

Targets: `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`

- [x] Add verbs:
  - `download <id> --out <path> [--force]`: streams `GET /result` into `<path>.tmp.<pid>`, then renames; refuses an existing destination without `--force`; creates no parent directory implicitly (missing parent is a usage error); `--json` prints `{path, bytes, sha256}` computed while writing.
  - `files <id> [<path>] [--out <path>]`: without a path prints the manifest; with a path fetches one file to stdout or `--out` (binary-safe).
  - `doctor`: GET `/health`, `/v1/capabilities` and the scoped `GET /v1/queue` (a public route cannot reveal a bad token); reports checks `[service, version, health, auth, ingestCli, dataRoot]` each as `{name, ok, detail}`; `auth` is classified as `not-required`, `missing-token` (required but none configured), `invalid-token` (401), `insufficient-scope` (403) or `ok` (200); exits 1 unless health is ok AND auth is `not-required` or `ok`; prints a summary line.
- [x] `upload --wait --download <path>`: upload, wait (using `--wait-timeout`), and only on `succeeded` download; a `failed`/`cancelled` job prints the error and exits 1 without downloading.
- [x] Proof: `tests/client.test.mjs` adds stub-fetch cases for download (temp dir, atomic rename, `--force`, existing refusal, sha256, binary body), files (manifest and one file to `--out`), doctor (all-ok, health-not-ok exit 1, missing-token exit 1, invalid-token exit 1, insufficient-scope exit 1), and the chained `upload --wait --download` (queued → succeeded → ZIP written; failed job → no download, exit 1).
- [x] Proof: one spawned integration test starts `server.mjs serve --port 0` with a temp data root, a temp config file (`auth.required:true`), the fake ingest CLI env and `PDF_PIPELINE_TOKEN=tok-<random>`; it parses `server.started` from stderr with a 10 s bound, then runs `node client.mjs upload <pdf> --url <url> --token <tok> --wait --download <zip> --json` as a child process; asserts exit 0, a succeeded job, a ZIP starting with `PK\x03\x04` (and `unzip -t` when `unzip` exists, else the stated skip), and that the token is absent from stdout/stderr. `t.after` sends SIGTERM, waits for exit (SIGKILL after 5 s) and removes the temp dir. Both children carry explicit timeouts.
- [x] Proof: `node --test tools/pdf-pipeline/tests/client.test.mjs` exits 0.

Exit Criteria:

- [x] The one-command flow an agent actually uses works against the real server.
- [x] Download is atomic and never overwrites silently.
- [x] Doctor distinguishes an unhealthy server from a missing/mismatched token.

## Phase 4 — Documentation and full-suite verification

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`

- [x] Update the owner doc in place: the wait route and its timeout/response semantics, the `wait` link, and the client workflow.
- [x] Add the client and wait rows to `docs/context/codebase-map.md` Common Change Routes.
- [x] Update `tools/pdf-pipeline/README.md` with copyable agent examples: discovery, token setup, `upload --wait --download`, `--json` piping, `doctor`.
- [x] Append a WI6 entry to the top of `docs/logs/2026/12-22.md` with decisions and evidence.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.

Exit Criteria:

- [x] Owner doc, codebase map, README and log match the delivered behavior.
- [x] Full suite and doc hygiene are green.

## Execution

- Executor: pdf-wi6-executor

## Draft Review Record

- dispatch review #review-pdf-wi6-20261222-1-3a9f6c21 to pdf-wi6-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi6-20261222-1-3a9f6c21
  - Blocking (client timeout is self-defeating and `--timeout` is overloaded): line 70 makes the global `--timeout` the HTTP abort (`AbortSignal.timeout`, default 30 s), while line 75 (`wait <id> [--timeout seconds]`) and line 98 (`upload --wait`) reuse the same flag name for the server-side wait timeout. The wait route defaults to 30 s and caps at 120 s (line 54), so a default `wait` races its own 30 s abort and `wait --timeout 120` either still aborts at 30 s or silently moves the abort deadline, depending on the parser. The proof at line 82 ("--timeout aborting a never-resolving stub") is also not realizable with `AbortSignal.timeout` alone: a stub `fetchImpl` that never resolves does not observe the signal. Fix: give the request deadline and the wait timeout distinct names, pin that a wait request aborts at `waitTimeout + margin`, pin the abort outcome (message, exit code 1), and pin that the helper races the fetch against the signal (or that the stub rejects on abort) so the proof is real.
  - Blocking (`--json` contradicts itself): line 72 says every verb's `--json` prints the server envelope verbatim, but line 95 defines `download --json` as the client-computed `{path, bytes, sha256}` and lets `files <id> <path>` write raw file bytes to stdout; the integration command at line 100 (`upload --wait --download --json`) is therefore several envelopes plus a client object, and "asserts a succeeded job id" has no pinned parse. Fix: pin the `--json` payload per verb (including whether `--json` is refused for `files <id> <path>`), pin the chained command's output shape (one final object vs NDJSON per stage), and make the integration assertion parse exactly that.
  - Blocking (doctor's auth branch cannot be observed against the real server): `GET /health` (`src/routes.mjs:68`) and `GET /v1/capabilities` (`src/routes.mjs:97`) are `scope: null` public routes, so "a token is configured but the server answers 401" (line 97) can only come from a stub that lies; the stub proof at line 99 would then test the stub, not the client. Fix: name the scoped probe the token branch uses (e.g. `GET /v1/queue`, scope `jobs:read`) or drop the 401 branch and report only `auth.required` vs configured token; keep the chosen branch provable against the real server.
  - Blocking (exit criterion is unsatisfiable as written): line 87 requires a client verb for every non-binary server verb, but lines 72-80 define none for `GET /v1/jobs/{id}/log`, `GET /v1/workers`, `GET /metrics`, `POST /v1/queue/pause|resume` or `POST /v1/admin/purge`. The executor must either add out-of-scope verbs or close Phase 2 with an unticked criterion. Fix: reword to the roadmap's verb set (`upload --wait --download`, `status`, `wait`, `list`, `cancel`, `retry`, `queue`, `download`, `files`, `doctor`).
  - Blocking (spawned integration proof has no pinned harness): line 100 pins only "starts server.mjs serve with a temp data root, the fake ingest CLI and a token". Unpinned: the port (the real port is only in the `server.started` JSON line on stderr, `server.mjs:222`), the server child's termination and await (`t.after` SIGTERM + exit; the delivered pattern is `tests/lifecycle.test.mjs:31-83` and its `info.port` use at `:116`), the client child's timeout, and `--url` wiring. `unzip -t` is also unconditional while the existing suite skips it when absent (`tests/jobs-api.test.mjs:746-748`, `tests/zip.test.mjs:127-129`). Fix: pin `--port 0` + stderr discovery, the cleanup/await sequence, each child's timeout, and the unzip ENOENT skip.
  - Blocking (wait deadline clock is unpinned and collides with the test clock): the jobs-api harness injects `now = tickingClock()` which advances 1 ms per call (`tests/jobs-api.test.mjs:56`), and `createJobsService` uses that clock for timestamps. If `waitForJob` takes its deadline from the same clock, the 1 s timeout proof needs ~1000 polls × 200 ms ≈ 200 s and dies on the 20 s test timeout. Fix: pin the deadline source (a monotonic real clock such as `performance.now()`, or an injected clock the test does not advance per poll) and the exact loop (deadline = start + timeout*1000; sleep min(WAIT_POLL_MS, remaining); stop on terminal or deadline; return the last read record).
  - Non-blocking (exact-link assertions break): adding `wait` to every job (line 55) fails the exact `assert.deepEqual(...links...)` sets at `tests/jobs-api.test.mjs:238,487,900,911,919,927,947`; update them deliberately (or gate `wait` if it should not appear everywhere).
  - Non-blocking (unproven exit criterion): line 63's "no mutex held across sleeps" has no proof. `store.get` (`src/store.mjs:512-517`) takes no mutex, so a test that runs a concurrent store write while a wait is sleeping would be a real, non-tautological proof.
  - Non-blocking (`defaultSleep` is an invented symbol): line 54 names it but nothing defines it; pin `(ms) => new Promise((resolve) => setTimeout(resolve, ms))` or drop the parameter.
  - Non-blocking (route metadata): pin `operationId`, `summary`, `tags`, `headers`, `paramDocs` for the new route; `tests/discovery.test.mjs:164,167` requires an operationId, a summary and a declared 400.
  - Non-blocking (entrypoint): pin `main` as async (`Promise<number>`) and pin the "run only as a file" guard (the delivered pattern is the bottom of `server.mjs`), otherwise importing `client.mjs` in the test runs it with the test runner's argv.
  - Non-blocking (unpinned edges): mid-wait `store.get` returning null; `wait` timedOut exit code (0 vs 1); upload option channel (query vs `X-Filename`/`X-Priority`/`Idempotency-Key`); base-URL join/normalization and invalid-URL/`--token-file` read errors; download temp-file cleanup on abort and fsync before rename; `--force` refusal exit code; `files --out` silently overwriting while download does not.
  - Non-blocking (doc home): pin where the client contract (exit codes, token precedence, `PDF_PIPELINE_URL`/`PDF_PIPELINE_TOKEN_FILE`) is documented (owner doc vs package README) and update it in Phase 4.

- dispatch review #review-pdf-wi6-20261222-2-6b4e2d98 to pdf-wi6-reviewer
- 2026-12-22：iteration 2，共识 pass #review-pdf-wi6-20261222-2-6b4e2d98
  - Note: the six iteration-1 blockers are substantively resolved: timeout flags are split with a pinned wait margin and an abort proof that observes the signal (line 70/75/84), `--json` payloads are pinned per verb and for the chain (line 81), doctor probes the scoped `GET /v1/queue` and classifies auth (line 99), the exit criterion names a satisfiable verb table (line 89), the spawned harness pins port discovery, child timeouts, cleanup and the unzip skip (line 102), and the wait test injects `sleep`+`now` (line 54/57).
  - Residual (non-blocking, stale reference): line 100 still says "wait (using `--timeout`)" although the flag is now `--wait-timeout` (line 70); reword to `--wait-timeout`.
  - Residual (non-blocking, leftover sentence): line 82's "`--json` is exactly the parsed envelope" contradicts the per-verb rule at line 81 (`download`, `files --out`, `doctor` and the chain are not envelopes); drop or qualify it.
  - Residual (non-blocking, injection seam): line 57's jobs-api proof injects `sleep`/`now`, but no seam is pinned for an HTTP-triggered wait; state that the test calls `jobs.waitForJob(...)` directly (or add a harness option), otherwise the ticking clock collision can return.
  - Residual (non-blocking, existing assertions): adding `wait` to every job (line 55) still breaks the exact `assert.deepEqual(...links...)` sets at `tests/jobs-api.test.mjs:238,487,900,911,919,927,947`; update them deliberately.
  - Residual (non-blocking, proof gap): line 63's "no mutex held across sleeps" still has no proof; a concurrent store write during a sleeping wait would be a real assertion (`store.get` at `src/store.mjs:512-517` takes no mutex).
  - Residual (non-blocking, small gaps): `defaultSleep` is still undefined; the new route entry's `operationId`/`summary`/`tags`/`paramDocs` are not pinned (the discovery test requires operationId/summary/400); the client entrypoint guard and `main`'s async return are not pinned; `wait` timedOut exit code (0 vs 1), the upload option channel, base-URL normalization, download temp cleanup/fsync and `files --out` overwrite behavior remain unpinned.
  - Residual (non-blocking, request deadline breadth): a 30 s `--request-timeout` default also covers upload and download bodies; consider a longer default or no abort for body transfers so a large PDF/ZIP on a slow LAN link is not cut off.
  - Residual (non-blocking, doc home): still pin where the client contract (exit codes, token precedence, `PDF_PIPELINE_URL`/`PDF_PIPELINE_TOKEN_FILE`) is documented (owner doc vs package README) in Phase 4.

## Verification

- payload ecca9cb38e458883b832773faec4a29e44529ae98654d2cb462d367946c5b89a base=a7e99730cab450d15b44674bcb0e69d28f1bce69 paths=["docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/logs/2026/12-22.md","docs/plans/pdf-pipeline-service/2026-12-22-0545-wi6-agent-client-plan.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/client.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/tests/client.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs"]
- pass test pdf-wi6-verify-20261222-1 exit=0 payload=ecca9cb38e458883b832773faec4a29e44529ae98654d2cb462d367946c5b89a
- pass doc-hygiene pdf-wi6-verify-20261222-2 exit=0 payload=ecca9cb38e458883b832773faec4a29e44529ae98654d2cb462d367946c5b89a
- evidence test: node --test 'tools/pdf-pipeline/tests/**/*.test.mjs' → 266 tests / 266 pass / 0 fail, exit 0 (three consecutive runs)
- evidence test (jobs-api): node --test tools/pdf-pipeline/tests/jobs-api.test.mjs → 41 tests / 41 pass / 0 fail, exit 0
- evidence test (client): node --test tools/pdf-pipeline/tests/client.test.mjs → 16 tests / 16 pass / 0 fail, exit 0
- evidence doc-hygiene: npm run check:docs → exit 0

## Closure

- dispatch audit #audit-pdf-wi6-20261222-1-9d5b3e84 to pdf-wi6-auditor
- accepted #audit-pdf-wi6-20261222-1-9d5b3e84: no blocking defect; payload re-snapshotted to the pinned digest; 5 consecutive full-suite runs 266/266 pass, jobs-api 41/41, client 16/16, check:docs exit 0; wait: terminal immediate, queued-to-succeeded, paused timeout=1 -> 200 timedOut=true in 1002 ms, 0/121/abc/1.5/-1 -> 400, unknown id -> 404; live auth client: upload --wait --download real ZIP, doctor ok/missing-token/invalid-token/insufficient-scope, download refuses before request and --force is atomic, exits 0/1/2, no token in 35 invocations; roadmap WI6 unticked, no out-of-scope surface payload=ecca9cb38e458883b832773faec4a29e44529ae98654d2cb462d367946c5b89a ownership=whole-files

## Deferred But Adjudicated

### WI6 execution decisions (unpinned edges resolved during execution)

- Classification: `watch-only residual`
- Why Not Blocking Closure: each is a small contract edge the accepted review listed as non-blocking; each is now pinned consistently in code, tests, owner doc and README.
- Decisions:
  - Wait injection seam: the timeout proof calls `jobs.waitForJob({ params, query, sleep, now })` directly on the harness service (sleep advances the injected now); HTTP cases use the real clock. No harness option was added.
  - `wait` and `upload --wait` exit 0 when the payload reports `timedOut: true` (a timeout is data, not a client failure); `upload --wait --download` exits 1 unless the job is `succeeded`, printing `{job, download: null}` with `--json`.
  - `download` refuses an existing destination without `--force` and a missing parent directory as usage errors (exit 2) before any request; `files --out` overwrites atomically.
  - `--json` with a single-file `files <id> <path>` and no `--out` is a usage error (the body is binary).
  - A wait request's deadline is `waitTimeout + 5 s`, independent of `--request-timeout`; other requests use `--request-timeout` (default 30 s).
  - Exit 2 also covers an unreadable upload input file or token file.
- Successor Required: `no`
