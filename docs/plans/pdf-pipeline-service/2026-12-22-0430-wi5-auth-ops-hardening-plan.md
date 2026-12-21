---
status: active
mission: pdf-pipeline-service
work-item: M2-WI5
verify: [test, doc-hygiene]
---

# 2026-12-22-0430-wi5-auth-ops-hardening-plan M2-WI5 Access control and operational hardening

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M2-WI5
> Related: `docs/architecture/pdf-pipeline-service.md` (§Authentication, §Security And Limits, §Operations), `docs/architecture/api-response-conventions.md` (scope vocabulary)

## Current Baseline

- Every route already declares a scope in the one registry: discovery routes `scope: null`, job/result/queue routes `jobs:read`/`jobs:write`, admin routes `queue:admin`. Nothing enforces them: `createRequestHandler({routes, log, now})` dispatches without an auth gate.
- `auth.required` exists in config (boolean, default false) and is reported by `/health` and `/v1/capabilities`; there is no token model, no 401/403 answer, and a non-loopback bind is accepted without credentials.
- Logging is JSON with redaction, but there is no per-request access line and no metrics endpoint or counters.
- Uploads are bounded by size only: no rate limit, no free-disk floor, no queue-depth cap.
- The service binds `127.0.0.1` by default; LAN use is already documented as requiring a token.

## Goals

- Enforce the declared scopes with bearer or `X-Api-Key` tokens resolved from environment references, compared in constant time, never stored or logged in plaintext.
- Refuse to start on a non-loopback bind without a real token set, and answer 401/403 with the owner-doc envelope.
- Protect admission with a per-client upload rate limit, a free-disk floor and an atomic queue-depth cap.
- Make the service observable: one access log line per request and a JSON `/metrics` snapshot whose job/queue/worker values come from the live authorities.
- Prove all of it over the real HTTP surface with an injected clock/statfs where time or disk must be deterministic.

## Non-Goals

- No user accounts, login sessions, token minting/revocation or per-library access (the query service owns that; this service is one operator-facing pipeline).
- No TLS termination (the deployment runbook, M2-WI7, covers reverse-proxy options).
- No CORS, no web console, no Prometheus text format (JSON metrics only).
- No long-poll wait or client CLI (M2-WI6).

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. Node ESM, `node:crypto`, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies; tests use temp roots, port 0 and per-test `{timeout: 20000}`.
- Config additions in `config.default.json` (validated in `src/config.mjs`):
  - `auth.tokens`: `[{ "id": "operator", "tokenEnv": "PDF_PIPELINE_TOKEN", "scopes": ["jobs:read","jobs:write","queue:admin"] }, { "id": "operator-previous", "tokenEnv": "PDF_PIPELINE_TOKEN_PREVIOUS", "scopes": ["jobs:read","jobs:write","queue:admin"] }]`
  - `limits.uploadRatePerMinute: 30`, `limits.uploadBurst: 10` (both in `LIMIT_KEYS`).
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the new modules/tests and the config keys; no persistent state.

## Phase 1 — Token model and auth gate

Targets: `tools/pdf-pipeline/src/auth.mjs`, `tools/pdf-pipeline/src/router.mjs`, `tools/pdf-pipeline/src/errors.mjs`, `tools/pdf-pipeline/src/envelope.mjs`, `tools/pdf-pipeline/src/lifecycle.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/auth.test.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`, `tools/pdf-pipeline/tests/http-core.test.mjs`, `tools/pdf-pipeline/tests/lifecycle.test.mjs`

- [x] Add `src/auth.mjs`:
  - `parseCredential(headers)`: scheme is case-insensitive and surrounding whitespace is trimmed; `Authorization: Bearer <token>` wins over `X-Api-Key`; an empty token after the scheme → 401 `unauthorized`; both headers present with different values → `HttpError` 400 `bad-request {reason:'conflicting-credentials'}`; identical values are accepted once; a header that Node delivers as an array is accepted only when all values are identical, otherwise 400 `bad-request {reason:'duplicate-credentials'}`.
  - `createAuthGate({config, env = process.env, log})`: for each `auth.tokens` entry read `env[tokenEnv]`; an absent OR empty/whitespace-only value is skipped (never hashed as an empty secret). Duplicate `tokenEnv` or duplicate `id` entries, unknown entry keys and duplicate scopes inside one entry are `ConfigError`. Each resolved entry is `{id, digest: Buffer(32 bytes) of sha256(token), scopes}`; duplicate digests are `ConfigError`. Returns `{required, tokenCount, secrets: <the resolved plaintext token values>, authenticate(req) → {id, scopes}, scopes}`.
  - `authenticate(req)`: when `required` is false it ignores any presented credential and returns `{id:'anonymous', scopes: AUTH_SCOPES}`; otherwise parses the credential, compares the presented token's digest against EVERY configured digest with `timingSafeEqual` over 32-byte Buffers (no early exit), returns the matching `{id, scopes}` or throws 401 `unauthorized` with header `WWW-Authenticate: Bearer realm="pdf-pipeline"`.
- [x] Add a header channel to errors: `HttpError` gains an optional `headers` object; `sendError` applies those headers before the envelope. This is the one mechanism for `WWW-Authenticate` (401) and `Retry-After` (429); no route sets them ad hoc.
- [x] Router: `createRequestHandler({routes, logger = noopLogger, now, authenticate = failClosedAuthenticate, metrics = null})`. Dispatch order is exactly: path/method match → auth gate → unknown-query rejection → handler, all inside the one try/catch that serializes `HttpError`. A route with `scope: null` sets `principal = null` and never calls the gate; a scoped route calls `authenticate(req)`, requires a returned `{id, scopes: string[]}` (anything else is a 401), and requires `scopes.includes(route.scope)` or throws 403 `forbidden {requiredScope, tokenId}`. The default `failClosedAuthenticate` throws 401, so forgetting the gate never opens a scoped route. The handler context gains `principal`. The access log line (§Phase 3) uses `logger.info`; error lines use `logger.error`.
- [x] Config: validate `auth.tokens` as an array of exactly `{id: non-empty string unique, tokenEnv: one of 'PDF_PIPELINE_TOKEN' | 'PDF_PIPELINE_TOKEN_PREVIOUS', scopes: non-empty array without duplicates from `AUTH_SCOPES`}` (unknown keys, duplicate ids, duplicate tokenEnv are `ConfigError`); `auth.required` boolean. Restricting `tokenEnv` to the two documented names is what keeps the worker's existing child-env stripping complete. `createAuthGate` is called at startup; when `required` is true and zero tokens resolve → `ConfigError('auth.tokens','auth.required needs at least one resolved token')`, exit 2 before opening the store. `server.mjs` creates the logger AFTER the gate and passes `secrets: gate.secrets`, so resolved token values are redacted from every log line (including a token-shaped `X-Request-Id`).
- [x] Fail-closed bind: in `server.mjs`, before store open, a non-loopback `server.host` (not `127.0.0.1`, `::1` or `localhost`) with `auth.required !== true` or zero resolved tokens exits 2 with a named `auth.required` error. Loopback may run without auth. `check-config` does NOT enforce the bind rule (it binds nothing) but does validate the token schema and resolves the gate, reporting token count.
- [x] Decision: tokens live only in environment variables referenced by config; the gate keeps SHA-256 digests in memory. Two entries allow rotation without downtime (old + new), and a missing rotation env var is simply skipped.
- [x] Proof: `tests/auth.test.mjs` covers no credential, lowercase `bearer`, extra whitespace, malformed/empty Bearer, wrong token, valid bearer, valid `X-Api-Key`, conflicting headers 400, duplicate-array headers 400/identical accepted, scope subset accepted/rejected, `required:false` ignores a bad presented token, duplicate digests, duplicate ids/tokenEnvs, unknown entry keys, empty env skipped, required with zero tokens, and that a token value never appears in an error message or log capture. A worker proof asserts both token env values are absent from the child environment.
- [x] Proof: `tests/lifecycle.test.mjs` (spawned cases, explicit child env): `serve --host 0.0.0.0` with `PDF_PIPELINE_TOKEN`/`_PREVIOUS` removed from the child env and the default config → exit 2, `auth.required` on stderr, no `server.started`; loopback with no token starts and stops; `serve --host 0.0.0.0 --config <temp config with auth.required:true>` plus `PDF_PIPELINE_TOKEN=tok` in the child env → starts and stops. This proof command includes `tests/lifecycle.test.mjs`.
- [x] Proof: `tests/http-core.test.mjs` adds the router gate: public route without credential; scoped route 401; wrong scope 403 with `requiredScope`; correct scope passes and the handler sees `principal`; `WWW-Authenticate` present on 401.
- [x] Proof: `tests/config.test.mjs` covers the token schema and invalid values.
- [x] Proof: `node --test tools/pdf-pipeline/tests/auth.test.mjs tools/pdf-pipeline/tests/http-core.test.mjs tools/pdf-pipeline/tests/config.test.mjs` exits 0.

- [x] Decision (executor): a non-Bearer `Authorization` scheme is 401 `unauthorized` (never silently ignored; `X-Api-Key` is consulted only when no `Authorization` is present), and non-empty token env values are trimmed like header tokens, so a whitespace-only value is skipped.

Exit Criteria:

- [x] Every declared scope is enforced at one dispatch point, with the closed 401/403 envelope.
- [x] A LAN bind without a resolved token refuses to start.
- [x] No token value reaches a log, error message or record.

## Phase 2 — Admission guards: rate, disk and queue

Targets: `tools/pdf-pipeline/src/guards.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/guards.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Add `src/guards.mjs`:
  - `createRateLimiter({limitPerMinute, burst, now = Date.now, maxKeys = 10000})` → `{check(key) → {allowed, remaining, retryAfterSec}, size()}`. Bucket `{tokens: burst, lastRefillAt: now, lastSeenAt: now}`; on check: `elapsed = max(0, now - lastRefillAt)` (a backwards clock never shrinks the bucket), `tokens = min(burst, tokens + elapsed * limitPerMinute / 60000)`, `lastRefillAt = now`, `lastSeenAt = now`; allow iff `tokens >= 1` and then `tokens -= 1` (a refused check consumes nothing); `remaining = floor(tokens)`; when refused `retryAfterSec = max(1, ceil((1 - tokens) / (limitPerMinute / 60000) / 1000))`, else 0. Prune buckets with `now - lastSeenAt > 600000` on every check; when a new key would exceed `maxKeys`, evict the least-recently-seen bucket.
  - `createDiskGuard({dataRoot, minFreeBytes, statfs = statfsSync, log})` → `{check() → {ok, freeBytes, minFreeBytes, unknown}}`: `dataRoot` is resolved with `resolveRepoPath` and is the same path and threshold `/health` uses, read independently (health.mjs is unchanged). `freeBytes < minFreeBytes` → not ok; a throwing statfs → `{ok:true, unknown:true}` with a warning (fail open, consistent with `/health`). The jobs service takes a `diskGuard` option so tests inject a fake guard or `statfs`.
- [x] Admission order for `POST /v1/jobs` is exactly: router auth → rate limit (key = `req.socket.remoteAddress ?? 'unknown'`; 429 `rate-limited` with integer `Retry-After` and `{limit, retryAfterSec}`) → disk guard (507 `disk-full {freeBytes, minFreeBytes}`) → parameter/header validation (400, no body read) → early queue summary check (503 `queue-full`) → body upload → atomic cap in the store. The first failing check wins, so the precedence is 401/403 > 429 > 507 > 400 > 503. Rejected requests create no job and no temp file.
- [x] Queue cap is atomic in the store: `findOrCreate({..., maxActive})` performs the replay match FIRST (a replay is never refused by the cap) and only when creating counts `queued + running` under the mutex, throwing `QueueFullError` (code `queue-full`, details `{active, maxActive}`) before any mkdir; the jobs service maps it to 503 `queue-full`. `retry(id,{at,expiresAt,maxActive})` enforces the same cap under the mutex (503 on the route). The jobs service also does an early summary check before reading the body for a fast refusal.
- [x] The existing `POST /v1/jobs/{id}/retry` registry entry gains a declared 503 `queue-full` response, and the owner doc's error surface notes that the queue cap applies to retry as well as create.
- [x] Config: `limits.uploadRatePerMinute` and `limits.uploadBurst` in `LIMIT_KEYS`; `maxQueueDepth` is finally consumed here.
- [x] Server wiring: build the auth gate, limiter, disk guard and pass them into the router/jobs service; tests inject `now` and `statfs`.
- [x] Proof: `tests/guards.test.mjs` covers initial burst, exhaustion, exact refill with an injected clock including the `remaining`/`retryAfterSec` formulas, refused checks not consuming, pruning after 10 minutes idle, LRU eviction, and disk low/high/throwing statfs.
- [x] Proof: `tests/jobs-api.test.mjs` adds: burst+1 uploads → the last is 429 with `Retry-After` and an empty `store.tmpDir`; after advancing the clock it succeeds; low disk (injected statfs) → 507 with an empty `store.tmpDir`; `maxQueueDepth:1` with a paused runner → a second upload of DISTINCT content is 503 (also an empty tmpDir); resume and wait for the first to finish, then a new upload is 202; two concurrent uploads with DISTINCT content (or distinct `Idempotency-Key`s) and cap 1 → exactly one 202 and one 503 and one job directory; a replay of an existing job is still 200 when the queue is full; a bad parameter with a full queue returns 400 (order pinned).
- [x] Proof: `node --test tools/pdf-pipeline/tests/guards.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

- [x] Decision (executor): the early queue summary check is skipped when the request carries an explicit `Idempotency-Key`, because only the store can decide replay-before-cap and a replay must never be refused; a content-only upload under a full queue is refused before its body is read. Retry checks the cap after its own retryability checks, so 409 wins over 503.

Exit Criteria:

- [x] Admission is bounded by client rate, disk headroom and queue depth, each with one stable code.
- [x] A refused upload leaves no job and no temp file.
- [x] The queue cap is enforced atomically, not by a check-then-act race.

## Phase 3 — Metrics and request logging

Targets: `tools/pdf-pipeline/src/metrics.mjs`, `tools/pdf-pipeline/src/router.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/runner.mjs`, `tools/pdf-pipeline/src/retention.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/tests/metrics.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

  - `inc`/`observe` reject non-finite or negative values with a `TypeError`; `reset()` clears every counter and observation but keeps `startedAt`.
- [x] Add `src/metrics.mjs`: `createMetrics({startedAt, now = Date.now})` → `{inc(name, value = 1), observe(name, value), snapshot({store, runner, config}), reset()}`. There is no label map: dynamic names are expanded from fixed templates with validated values (`http.status.<3-digit code>`, `http.operation.<operationId from the registry>`), so cardinality is bounded by construction. The registered name set is exactly: `http.requests`, `http.errors`, `http.status.<code>`, `http.operation.<operationId>`, `http.durationMs`, `uploads.accepted`, `uploads.bytes`, `uploads.rejected`, `downloads.count`, `downloads.bytes`, `pipeline.runs`, `pipeline.succeeded`, `pipeline.failed`, `pipeline.cancelled`, `pipeline.timeout`, `pipeline.halt`, `retention.sweeps`, `retention.purged`, `retention.failed`, `auth.rejected`; any other name is a `TypeError`.
  `snapshot({store, runner, config})` returns exactly:
  `{uptimeMs, http:{requests, errors, byStatus:{<code>:n}, byOperation:{<operationId>:n}, durationMs:{count,sum,max}}, jobs:<store.summary()>, queue:{paused, oldestQueuedAgeMs}, workers:{total, busy}, uploads:{accepted, bytes, rejected}, downloads:{count, bytes}, pipeline:{runs, succeeded, failed, cancelled, timeout, halt}, retention:{sweeps, purged, failed}, auth:{enabled, rejected}}`.
  Job/queue/worker values come from the live store/runner authorities; counters only cover events not otherwise derivable. `auth.enabled` is `Boolean(config.auth.required)` and `queue.oldestQueuedAgeMs` is `null` when nothing is queued.
- [x] Increment sites (exclusive pipeline buckets, one per settled run): `pipeline.runs` on every settle; `record.status === 'succeeded'` → `pipeline.succeeded`; `record.error.reason === 'pipeline-halt'` → `pipeline.halt`; `'timeout'` → `pipeline.timeout`; `'cancelled'` → `pipeline.cancelled`; every other failed reason (`pipeline-failed`, `packaging-failed`, `publish-failed`, `worker-lost`, `invalid-input`) → `pipeline.failed`. The router increments `auth.rejected` on every 401/403. The jobs service increments `uploads.accepted`/`uploads.bytes` on 202/200 and `uploads.rejected` on every refusal it produces for POST /v1/jobs (401/403 are the router's `auth.rejected`, not uploads). The result/file handlers increment `downloads.count`/`downloads.bytes` only when a body is streamed (never for HEAD). The retention sweeper increments `retention.sweeps`/`retention.purged`/`retention.failed`.
- [x] Router and lifecycle: `createRequestHandler` wraps every request (metrics optional but the access log is ALWAYS on): it records `http.requests`, `http.errors` for status >= 400, `http.status.<code>`, `http.operation.<operationId>` and one `http.durationMs` observation, and calls `logger.info({event:'http.request', requestId, method, route: <registry path template>, operationId, status, durationMs, tokenId: <principal?.id ?? null>})` exactly once per request. The raw URL, query string, headers, body and token value are never logged. `startServer({config, log, now, routes, authenticate, metrics})` keeps the delivered option name `log` and forwards both options to the handler; `server.mjs` builds them.
- [x] `GET /metrics` scope `jobs:read` returns `snapshot(...)`. Its registry entry declares `operationId: 'getMetrics'`, a summary, `query: []`, and responses 200 (`application/json`), 401 and 403 so the registry-wide discovery assertions stay valid.
- [x] Hooks: jobs service increments uploads accepted/bytes/rejected; result/file handlers increment downloads count/bytes; runner settle increments pipeline runs/outcome counters (succeeded/failed/cancelled/timeout/halt from the record's error reason); retention sweeper increments sweeps/purged/failed; auth rejections increment `auth.rejected`.
- [x] Proof: `tests/metrics.test.mjs` covers counter/observation increments, unknown-name rejection, invalid dynamic values, the exact snapshot keys, `uptimeMs` from `startedAt`, and that `jobs`/`workers` reflect injected stub authorities rather than duplicated counters. A table test proves the reason→bucket mapping is exclusive (halt is not also failed, timeout is not also failed).
- [x] Proof: `tests/jobs-api.test.mjs` adds: `/metrics` requires auth; after one upload, one run and one download the relevant counters move; a HEAD download does not increment `downloads.count`; the access log line for `GET /v1/jobs/{id}` names the template and no query value; a token-shaped `X-Request-Id` and a token value never appear in captured logs (the harness logger is `createLogger({secrets: gate.secrets, ...})` writing to a captured stderr).
- [x] Proof: `node --test tools/pdf-pipeline/tests/metrics.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

- [x] Decision (executor): `pipeline.*` excludes startup recovery and a rejected `worker.run` (no settled record). The access log's `tokenId` is exempt from the logger's key-name redaction (it is an identifier and its value still goes through secret-value redaction); otherwise the pinned field could never identify the principal.

Exit Criteria:

- [x] An operator can see traffic, queue health, pipeline outcomes and retention from one JSON document.
- [x] Access logs identify the route template and principal without leaking input or secrets.

## Phase 4 — Documentation and full-suite verification

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`

- [x] Update the owner doc in place: token configuration and rotation, `tokenEnv` restricted to the two documented names, scope enforcement, 401/403 envelope and `WWW-Authenticate: Bearer realm="pdf-pipeline"`, the 400 conflicting/duplicate credentials rule, loopback vs LAN bind rule, admission order and codes, the new `limits.uploadRatePerMinute`/`uploadBurst` keys, metrics shape, access log fields. No history narration.
- [x] Add auth/guards/metrics rows to `docs/context/codebase-map.md` Common Change Routes.
- [x] Update `tools/pdf-pipeline/README.md` with token setup, a LAN bind example, and the guard/limit knobs.
- [x] Append a WI5 entry to the top of `docs/logs/2026/12-22.md` with decisions and evidence.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.

Exit Criteria:

- [x] Owner doc, codebase map, README and log match the delivered behavior.
- [x] Full suite and doc hygiene are green.

## Execution

- Executor: pdf-wi5-executor

## Draft Review Record

- dispatch review #review-pdf-wi5-20261222-1-7e3c1a95 to pdf-wi5-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi5-20261222-1-7e3c1a95
  - Blocking (auth gate position and 401/403/429 headers): line 61 puts the gate "before a handler runs" and says an `authenticate` throwable "propagates through the existing error serialization", but the router serializes HttpError only inside the handler try (`src/router.mjs:192-206`); anything thrown earlier becomes 500 `internal-error` (`src/router.mjs:217-221`). `HttpError` carries no headers (`src/errors.mjs:31-39`) and `sendError` writes none (`src/envelope.mjs:26-39`), so the promised `WWW-Authenticate` (line 60) and the 429 `Retry-After` (line 83) have no delivery path. The default `authenticate = () => null` also null-derefs on `principal.scopes`. Fix: pin the exact dispatch position (after route/method match, before query rejection), wrap the gate in the HttpError path, pin the header channel (e.g. `sink.setHeader` before `sendError`, as the 405 `Allow` path does at `router.mjs:161`, or an HttpError headers field), and make the no-gate default fail closed (401).
  - Blocking (target/wiring omissions): `createRequestHandler` is constructed in `src/lifecycle.mjs:18`, not `server.mjs`, and `startServer({config, log, now, routes})` (`lifecycle.mjs:10`) has no auth/metrics slot; `lifecycle.mjs` appears in no phase's Targets. The router `log` is today a function (`router.mjs:141-143`) wrapped at `lifecycle.mjs:13-16` to log at `error` level, so line 106's `{event:'http.request'}` access line cannot be emitted as written, and whether the access line depends on `metrics` is unstated. Fix: add `src/lifecycle.mjs` (and its test) to Targets, pin `startServer`'s new options, and pin the log contract (logger object vs function, info level, access line always on).
  - Blocking (fail-closed bind has no proof): line 63 states the rule and line 73 is an exit criterion, but no Proof item exercises it; `tests/lifecycle.test.mjs:31-48,179-195` already spawns `server.mjs serve` for exit-code cases, so the seam exists. Fix: add `tests/lifecycle.test.mjs` to Targets and a spawned proof: `--host 0.0.0.0` with no token env → exit 2, named `auth.required` on stderr, no `server.started`; loopback without token still starts; LAN with a resolved token starts. Decide whether `check-config` enforces the same rule.
  - Blocking (rate-limit math under-specified): line 81 fixes the refill rate and cap but not initial tokens, `remaining` rounding, the `retryAfterSec` formula, whether a refused check consumes a token, what "idle" timestamps (last refill vs last seen), eviction order, or when pruning runs. A cold executor cannot write deterministic assertions. Fix: pin bucket `{tokens: burst, lastRefillAt, lastSeenAt}`, exact refill/clamp, allow iff `tokens >= 1` then consume, `remaining = floor(tokens)`, `retryAfterSec = ceil(msUntilOneToken/1000)` with a minimum of 1, LRU eviction, pruning on check when `now-lastSeenAt > 600000`, and that rejects do not consume.
  - Blocking (disk guard cannot locate the filesystem): line 82's `createDiskGuard({minFreeBytes, statfs, log})` has `check()` with no path, yet the free-space fact belongs to `storage.dataRoot` (`src/health.mjs:59-72` resolves it and fails open). Fix: pin `createDiskGuard({dataRoot, minFreeBytes, statfs, log})` (resolved with `resolveRepoPath`), state that it reuses the /health read and threshold, and name the `createJobsService` option through which tests inject `statfs` or the guard.
  - Blocking (queue cap semantics and non-atomic proof): line 88's "`maxQueueDepth:1` with a paused runner → the second upload 503, and after the first completes a new upload is accepted" cannot execute as written (a paused runner never completes the first; the resume/wait seam is missing) and a sequential test passes a check-then-act implementation, so exit criterion line 95 is unproven. Unpinned too: a cap check before the replay match (`src/store.mjs:401-432`) would 503 an idempotent replay, and `retry` creates a queued job without the cap. Fix: pin replay-before-cap and cap-only-when-creating, decide retry, pin the resume/wait sequence, and add a concurrent proof (two simultaneous uploads with cap 1 → exactly one 202 and one 503, or `Promise.all` on `store.findOrCreate` → one `QueueFullError`) plus the temp-file assertion for the refused upload.
  - Blocking (metrics registry/snapshot not executable): lines 101-105 give `createMetrics({now})` no `startedAt` for `uptimeMs`, never define the "registered" label set (or what an "unknown label" is), list `http.status.<code>` / `http.operation.<operationId>` as names without the expansion rule, pass `retention` to `snapshot` although `createRetentionSweeper` exposes no summary (`retention.mjs:57`), and leave the pipeline outcome mapping ambiguous: `worker.run` reports `outcome = 'succeeded' | record.error.reason` (`worker.mjs:81-92`), so `failed` double-counts `pipeline-halt` and `timeout` unless the buckets are exclusive, while `invalid-input`, `packaging-failed`, `publish-failed` and `worker-lost` have no bucket. Also unpinned: where `auth.rejected` is incremented (`auth.mjs` is not a Phase 3 target), `http.errors`, `uploads.rejected` membership, and whether HEAD counts as a download. Fix: add `startedAt`, declare the label registry or drop labels, pin dynamic-name expansion and bounded values, make the outcome buckets exclusive with an explicit reason→bucket table, name every increment site, and either give retention a stats surface or drop the argument.
  - Blocking (header parsing, token resolution and config schema edges): lines 58-62 do not pin scheme case-insensitivity (`bearer`), whitespace, an empty token after `Bearer`, a malformed `Authorization` alongside a valid `X-Api-Key`, duplicate headers, or an empty env value: line 59 skips only "absent", so `PDF_PIPELINE_TOKEN=''` resolves to sha256('') and can authenticate an empty credential. Line 59 says both "lowercase hex" and `Buffer(32 bytes)`. Duplicate `id`/`tokenEnv`, unknown entry keys, duplicate scopes and `auth.required:false` with a presented bad token are unstated. `ALL_SCOPES` is not a delivered symbol (`AUTH_SCOPES` is, `src/contract.mjs:7`). Fix: pin these cases, skip/trim empty env values (or ConfigError), keep digests as Buffers, and use `AUTH_SCOPES`.
  - Blocking (token env reaches the ingest child): the token model accepts any `tokenEnv` name, but the worker strips exactly `PDF_PIPELINE_TOKEN` and `PDF_PIPELINE_TOKEN_PREVIOUS` from the child environment (`src/worker.mjs:131-133`) to honor the owner doc's promise that the pipeline never sees the service token. A configured `tokenEnv: "ACME_SECRET"` leaks into the child. Fix: restrict `tokenEnv` to the two documented names, or pass the resolved token env names to the worker and strip all of them; add a worker proof.
  - Blocking (admission order): line 83 pins rate → disk but not where the existing parameter validation sits (`jobs.mjs:300-349` validates before any body read), where the early summary check (line 84) sits, or which error wins (429 vs 400, 507 vs 503). Fix: pin the exact sequence and precedence, e.g. auth (router) → rate → disk → queue summary → parameter validation → body → atomic cap.
  - Non-blocking (redaction): §Security And Limits promises configured secret values are redacted, but `server.mjs:68` creates the logger without `secrets`, so only key-name redaction (`log.mjs:15-21`) protects fields; a token-shaped `X-Request-Id` is echoed into logs and envelopes (`router.mjs:76-82`). Wire the resolved token values into `createLogger({secrets})` or state why the no-log rule is enough.
  - Non-blocking (docs): Phase 4 does not name the new `limits` keys in §Configuration, the 400 conflicting-credentials rule, or the `Bearer realm` value; add them to the owner-doc item.
  - Non-blocking (hang risk): the Infrastructure line says per-test `{timeout: 20000}` but no new proof pins the option or bounded polling; the rate/queue tests are the hang risk.
  - Non-blocking (temp cleanup): the 429 and 503 proofs do not assert `store.tmpDir` is empty afterwards.
  - Non-blocking (route entry): `/metrics` needs `operationId`/`summary`/`responses`/`query` for the registry-wide assertions in `tests/discovery.test.mjs:98-113,161-164`; pin them.

- dispatch review #review-pdf-wi5-20261222-2-5c7e9b14 to pdf-wi5-reviewer
- 2026-12-22：iteration 2，共识 reject #review-pdf-wi5-20261222-2-5c7e9b14
  - Note: iteration 1's 10 blockers are substantively addressed (header channel, lifecycle targets, bind proofs, rate math, disk path, queue ordering/concurrency, metrics bucket table, header/config edges, tokenEnv restriction, admission order). The remaining blockers are proof realisability and one metrics source.
  - Blocking (bind proof cannot pass as written): line 67's "`--host 0.0.0.0` with a resolved token starts and stops" still exits 2 because the rule at line 64 also requires `auth.required === true`, and the default config leaves it false (there is no auth env override, `src/config.mjs:42-50`, so only a `--config` file can set it); the negative case must also spawn with `PDF_PIPELINE_TOKEN`/`_PREVIOUS` unset or a developer-shell token makes it start. Line 70's proof command also omits `tests/lifecycle.test.mjs`, where both bind proofs live. Fix: pass a config file with `auth.required: true` for the positive case, spawn an explicit env with the token vars cleared for the negative case, and add lifecycle.test.mjs to the Phase 1 command.
  - Blocking (concurrent queue proof contradicts replay-first): line 86 pins replay matching before the cap, so two concurrent uploads of the same PDF (line 90) yield 202 plus a 200 replay, not 202 plus 503; the atomicity exit criterion would fail as written. Fix: give the concurrent pair distinct PDF bytes or two distinct explicit `Idempotency-Key`s (a non-null key skips the content-replay branch, `src/store.mjs:409-416`), then assert one 202, one 503 and one job directory.
  - Blocking (metrics `auth.enabled` has no source): line 106 says `auth.enabled` is `config.auth.required`, but `createMetrics({startedAt, now})` and `snapshot({store, runner})` (lines 103-105) never receive config or the gate. Fix: add `authEnabled` to `createMetrics` or `snapshot`, or derive it from an injected gate.
  - Non-blocking (`uploads.rejected` is unimplementable as stated): line 107 assigns "every POST /v1/jobs response >= 400" to the jobs service, which never sees router-level 401/403 (dispatch order, line 62). Reword to "every refusal the jobs service produces", or increment it in the router for that route.
  - Non-blocking (retry 503): line 86 makes retry return 503 `queue-full`, but the retry route's declared responses (`src/routes.mjs:245-250`) and the owner-doc error surface do not include 503; update both.
  - Non-blocking (`startServer` rename): line 108 renames `startServer`'s `log` to `logger`; `tests/jobs-api.test.mjs:105` still passes `log`, and lifecycle.mjs is not a Phase 3 target although line 108 edits it. Update the caller (or keep `log` as an alias) and add lifecycle.mjs to Phase 3 targets.
  - Non-blocking (token-secrets source): line 63 passes resolved plaintext token values to `createLogger({secrets})`, but `createAuthGate` returns only digests; pin that server.mjs re-reads `env[tokenEnv]` (and creates the logger after the gate) or have the gate return the values. Also pin the jobs-api harness logger as `createLogger({secrets, stderr: capture})`, otherwise the token-shaped `X-Request-Id` proof does not exercise the redaction wiring.
  - Non-blocking (disk-guard reuse): line 84 says it "reuses the same statfs read" as `/health`, but `health.mjs` is not a target; either add it or say "same path and threshold, separate read".
  - Non-blocking (rate-limiter clock edge): line 83 does not clamp `elapsed` to >= 0, so a backwards clock (NTP) shrinks tokens; clamp it.
  - Non-blocking (snapshot edges): `queue.oldestQueuedAgeMs` when nothing is queued, `reset()` scope, and `inc`/`observe` value validation (negative/NaN) are unpinned.
  - Non-blocking (hang risk): the new proofs still do not pin `{timeout: 20000}` per test or bounded polling for the resume/wait and runner cases.

- dispatch review #review-pdf-wi5-20261222-3-1d4a8e72 to pdf-wi5-reviewer
- 2026-12-22：iteration 3，共识 pass #review-pdf-wi5-20261222-3-1d4a8e72
  - Note: the three iteration-2 blockers are resolved: the bind proof pins the explicit child env and the `auth.required:true` config (line 67), the concurrent queue pair uses distinct content or Idempotency-Keys (line 91), and `snapshot({store,runner,config})` sources `auth.enabled` (lines 106-108); `reset`, `inc`/`observe` validation and `oldestQueuedAgeMs: null` are pinned too.
  - Residual (non-blocking): line 67 says "This proof command includes `tests/lifecycle.test.mjs`", but the Phase 1 command at line 70 does not; add it or reword to "the `test` binding covers it".
  - Residual (non-blocking): line 87 requires an owner-doc note while the owner doc is not a Phase 2 target, and line 110 edits lifecycle.mjs while it is not a Phase 3 target; add both files per phase or defer those items to Phase 4.
  - Residual (non-blocking): line 63 creates the logger after the gate, yet `createAuthGate` takes `log`; pin that the gate's log is optional (or create the logger first from the env token values).
  - Residual (non-blocking): the `inc`/`observe`/`reset` note at line 104 sits before the metrics item it refines (line 105); move it under that item.
  - Residual (non-blocking): the new proofs still do not pin `{timeout: 20000}` or bounded polling (hang risk), and the worker-env proof (line 66) is not in the Phase 1 command either.
  - Residual (non-blocking): the rate limiter clamps `elapsed` to >= 0 but still sets `lastRefillAt = now`, so a later forward clock jump double-counts; use `lastRefillAt = max(lastRefillAt, now)`.
  - Residual (non-blocking): the router's unknown-query 400 runs before the rate limiter, so the stated precedence (429 > 400) holds only for handler-level validation; state that.
  - Residual (non-blocking): the `pipeline.*` buckets cover neither runner recovery nor a rejected `worker.run` (no record); document them as excluded or map them to `pipeline.failed`.

## Verification

- payload 7d4cbf1e9ea4f4e97da77e107c26522d50eae3c11120bb752335bb72821ab248 base=b5c968211c8e22c628d5aa0bfb97c03484d13668 paths=["docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/logs/2026/12-22.md","docs/plans/pdf-pipeline-service/2026-12-22-0430-wi5-auth-ops-hardening-plan.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/auth.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/envelope.mjs","tools/pdf-pipeline/src/errors.mjs","tools/pdf-pipeline/src/guards.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/lifecycle.mjs","tools/pdf-pipeline/src/log.mjs","tools/pdf-pipeline/src/metrics.mjs","tools/pdf-pipeline/src/retention.mjs","tools/pdf-pipeline/src/router.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/runner.mjs","tools/pdf-pipeline/src/store.mjs","tools/pdf-pipeline/tests/auth.test.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/guards.test.mjs","tools/pdf-pipeline/tests/http-core.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/metrics.test.mjs"]
- pass test pdf-wi5-verify-20261222-1 exit=0 payload=7d4cbf1e9ea4f4e97da77e107c26522d50eae3c11120bb752335bb72821ab248
- pass doc-hygiene pdf-wi5-verify-20261222-2 exit=0 payload=7d4cbf1e9ea4f4e97da77e107c26522d50eae3c11120bb752335bb72821ab248
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 244 tests / 244 pass / 0 fail, exit 0, five consecutive runs
- evidence test (phase 1 binding): `node --test tools/pdf-pipeline/tests/auth.test.mjs tools/pdf-pipeline/tests/http-core.test.mjs tools/pdf-pipeline/tests/config.test.mjs tools/pdf-pipeline/tests/lifecycle.test.mjs tools/pdf-pipeline/tests/worker.test.mjs` → 80 tests / 80 pass / 0 fail
- evidence test (phase 2 binding): `node --test tools/pdf-pipeline/tests/guards.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` → 44 tests / 44 pass / 0 fail
- evidence test (phase 3 binding): `node --test tools/pdf-pipeline/tests/metrics.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` → 42 tests / 42 pass / 0 fail
- evidence doc-hygiene: `npm run check:docs` → exit 0

## Closure

- dispatch audit #audit-pdf-wi5-20261222-1-8c1e4a76 to pdf-wi5-auditor
- accepted #audit-pdf-wi5-20261222-1-8c1e4a76: independently re-ran the full suite 244/244 five times (no flakes, no hangs, ~4.5s each), `npm run check:docs` exit 0, and reproduced payload 7d4cbf1e… exactly from the 29 declared paths at base b5c9682; `git status`/`git diff` show every payload path wholly owned by this plan, the roadmap M2-WI5 checkbox still unticked and the roadmap diff empty (WI4 tick separate in b5c9682); out-of-suite probes confirmed 401 with `WWW-Authenticate: Bearer realm="pdf-pipeline"` on scoped routes while public discovery stays open, jobs:read 403 with requiredScope on POST /v1/jobs (admin via X-Api-Key 202), conflicting credentials 400, malformed Bearer 401, zero plaintext-token hits across the job data root and captured logs, LAN bind without token exit 2 / loopback start, 429 with Retry-After, 507 low disk, 503 queue cap with replay still 200, each refusal leaving no job or temp file, the exact /metrics shape moving after upload/run/download with HEAD excluded, and exactly one route-template-only access line per request payload=7d4cbf1e9ea4f4e97da77e107c26522d50eae3c11120bb752335bb72821ab248 ownership=whole-files

## Deferred But Adjudicated
