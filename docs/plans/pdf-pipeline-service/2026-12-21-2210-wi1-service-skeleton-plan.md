---
status: active
mission: pdf-pipeline-service
work-item: M0-WI1
verify: [test, doc-hygiene]
---

# 2026-12-21-2210-wi1-service-skeleton-plan M0-WI1 Service contract and discoverable skeleton

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M0-WI1
> Related: `docs/architecture/pdf-pipeline-service.md` (owner doc: Product Frame, REST Contract, Configuration, Operations)

## Current Baseline

- The repository has an ingest CLI (`tools/ingest-pipeline/cli.mjs`) that turns one PDF into one analyzed workdir, and a query service (`tools/knowledge-query`) with its own REST/MCP surface. Neither exposes an upload/queue API.
- There is no `tools/pdf-pipeline/` package, no service entry point, no route registry and no JSON config loader for such a service.
- Node is v25.3.0 and pnpm is 10.28.2 on this machine; both support ESM and `node:test` with `--test` globs.
- The owner doc `docs/architecture/pdf-pipeline-service.md` defines the target contract: one route registry, JSON config precedence, discovery endpoints, request ids, bounded resources and graceful shutdown.
- The repo has no framework dependency for HTTP services; `tools/knowledge-query` uses plain `node:http`.

## Goals

- Create a zero-dependency ESM package `tools/pdf-pipeline/` that starts on Node >= 25 and needs no install step beyond having the repo.
- Load configuration from one JSON default file plus an optional user JSON file, environment variables and CLI flags, with fail-fast validation and a documented precedence order.
- Serve the discovery surface from one route registry: `GET /`, `GET /health`, `GET /v1/capabilities`, `GET /openapi.json`.
- Give every response a request id and every failure the closed error envelope; unknown route = 404, known path with wrong method = 405 with `Allow`.
- Generate the OpenAPI 3.1 document and the capabilities document from the same registry so they cannot drift.
- Shut down gracefully on SIGINT/SIGTERM, and prove it with a live-port integration test that starts the real entry point, fetches `/health`, sends SIGTERM and asserts a clean exit with the port released.
- Register the new package's verification command in `docs/context/project-context.md`, the entry point in `docs/context/codebase-map.md`, and the gitignored data root in `.gitignore`.

## Non-Goals

- No job store, upload endpoint, queue, worker or ZIP in this plan (M0-WI2 and later).
- No authentication enforcement, token storage, rate limiting, metrics or retention yet (M2-WI5); `auth.required` is only reported by `/health` and `/v1/capabilities`.
- No changes to the ingest pipeline, the query service or their tests.
- No new npm dependency, no bundler, no TypeScript build step, no web console.
- No commit or roadmap tick in this plan; the coordinator does those after independent acceptance.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. This is Node ESM code plus `node:test`; no git state change, no Office document, no desktop UI, no DSH plugin work.

## Infrastructure And Config Prereqs

- Node >= 25 (`node --version` on this machine: v25.3.0); no package installation is required because the package has zero dependencies.
- No external service, port reservation or secret is needed: the live test binds port 0.
- Data root for the health probe is a temporary directory inside the test; `pipeline-data/` is only created at runtime by an operator.
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback is deleting `tools/pdf-pipeline/` and reverting the registration edits.

## Phase 1 — Package and configuration loader

Targets: `tools/pdf-pipeline/package.json`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`

- [x] Add `package.json`: `name: "pdf-pipeline"`, `private: true`, `type: "module"`, `engines.node: ">=25"`, and the single script `test` (`node --test 'tests/**/*.test.mjs'`); zero dependencies. `start` and `check` scripts are added in Phase 4 together with the entry point.
- [x] Add `config.default.json` with the WI1-effective subset, nested by owner-doc section:
  - `server`: `{ "host": "127.0.0.1", "port": 8130, "shutdownGraceMs": 10000, "bodyLimitBytes": 1048576 }`
  - `storage`: `{ "dataRoot": "pipeline-data" }`
  - `limits`: `{ "maxUploadBytes": 268435456, "maxQueueDepth": 1000, "maxJobDurationMs": 7200000, "retentionMs": 604800000, "minFreeBytes": 1073741824 }`
  - `pipeline`: `{ "ingestCli": "tools/ingest-pipeline/cli.mjs", "stages": ["S0-structure-source", "S1-classify", "S2-convert", "S3-split", "S4-images", "S5-fidelity-review", "S6-acceptance", "S7-extract"], "defaultUntil": "S6" }`
  - `workers`: `{ "concurrency": 1 }`
  - `log`: `{ "level": "info", "dir": null }`
  - `auth`: `{ "required": false }`
- [x] Add `src/config.mjs` exporting:
  - `PACKAGE_ROOT` and `REPO_ROOT` (from `import.meta.url`).
  - `loadConfig({ configPath = null, env = process.env, argv = {} } = {})` returning `{ config, sources }`.
  - `resolveRepoPath(value)` (absolute unchanged; relative resolved against `REPO_ROOT`) and `mergeDeep(base, overlay)` (plain objects merge recursively; arrays and scalars replace).
  - `untilOptions(config)`: short stage codes derived from `pipeline.stages` (token before the first `-`), excluding `S7-extract` because S7 is disabled by default; returns `["S0", …, "S6"]`.
  - `validateConfig(config)` throwing `ConfigError` with `code: "invalid-config"` and a dotted `field` for: unknown log level; port not an integer or outside 0..65535; `workers.concurrency` not an integer or outside 1..8; any of `limits.*` not a positive integer; empty or non-string `pipeline.ingestCli`; `pipeline.stages` not a non-empty array of known stage names; `pipeline.defaultUntil` not in `untilOptions`; `auth.required` not boolean; `server.bodyLimitBytes`/`shutdownGraceMs` not positive integers.
  - Environment overrides, highest wins in this order: `PDF_PIPELINE_HOST`, `PDF_PIPELINE_PORT`, `PDF_PIPELINE_DATA_ROOT`, `PDF_PIPELINE_INGEST_CLI`, `PDF_PIPELINE_WORKERS`, `PDF_PIPELINE_LOG_LEVEL`, `PDF_PIPELINE_LOG_DIR`.
  - CLI overrides from the parsed argv object: `host`, `port`, `data-root`, `ingest-cli`, `workers`, `log-level`, `log-dir`.
  - `sources` is exactly `string[]` in ascending precedence, one token per contributing layer: `"defaults"`, `"file:<absolute path>"`, `"env:<KEY>"` (one per applied env key), `"cli:--<flag>"` (one per applied flag). Tokens appear in that order; a layer that did not contribute is absent. Tests assert the exact array for a layered case, not just its length.
- [x] Decision: configuration stays JSON, not YAML. Rationale: the service is zero-dependency and has no YAML parser; the ingest pipeline's YAML config is passed through unchanged to the child CLI, so the service never needs to parse it. Residual risk: operators used to the pipeline's YAML have a second syntax; the runbook documents it.
- [x] Decision: relative config paths resolve against the repository root, not the process CWD, so a launchd/systemd unit with any working directory behaves identically. Explicit absolute paths win.
- [x] Decision: `/health` reports readiness at runtime, but `serve` fails fast at startup for an unwritable data root or a missing ingest CLI (matching the owner doc §Configuration). Startup validation and runtime readiness are different questions: a service that cannot work should not bind a port, while a service whose CLI disappears or whose disk fills after start must still answer honestly.
- [x] Decision: the data-root process lock is deferred to M0-WI2. WI1 only reads and probes the data root (no job records are written), so a second server cannot corrupt state yet; the lock becomes a startup precondition when the job store exists. Phase 3 adjusts the owner-doc readiness sentence accordingly instead of claiming a lock WI1 does not have.
- [x] Proof: `tests/config.test.mjs` covers defaults; file over defaults; env over file; CLI over env; array replacement; the exact `sources` array; `untilOptions` excludes S7 and equals S0–S6; invalid port/level/concurrency(0 and 9)/limits rejected with `ConfigError` and the dotted field; `auth.required` non-boolean rejected; unknown top-level keys preserved without crashing (forward compatibility for later work items); `resolveRepoPath` for relative and absolute values.
- [x] Proof: `node --test tools/pdf-pipeline/tests/config.test.mjs` exits 0.

Exit Criteria:

- [x] `loadConfig` has one precedence order, one exact `sources` type, and a test per layer.
- [x] Invalid configuration fails before any server is created.
- [x] There is no entry point yet; no script claims `server.mjs` exists.
- [x] No owner-doc update required in this phase.

## Phase 2 — HTTP core: registry, routing, envelope, request ids

Targets: `tools/pdf-pipeline/src/errors.mjs`, `tools/pdf-pipeline/src/envelope.mjs`, `tools/pdf-pipeline/src/router.mjs`, `tools/pdf-pipeline/tests/http-core.test.mjs`

- [x] Add `src/errors.mjs` with the closed code registry from the owner doc §Errors: an object mapping every code to exactly one default HTTP status; `class HttpError extends Error` carrying `{ code, status, details }`; `errorFor(code, message, details)`; `isKnownCode(code)`. The exact table: `bad-request` 400, `invalid-parameter` 400, `invalid-content-type` 415, `invalid-pdf` 400, `upload-empty` 400, `upload-too-large` 413, `unauthorized` 401, `forbidden` 403, `not-found` 404, `method-not-allowed` 405, `conflict` 409, `rate-limited` 429, `queue-full` 503, `disk-full` 507, `job-not-active` 409, `job-not-retryable` 409, `job-not-finished` 409, `result-unavailable` 409, `path-not-allowed` 400, `service-unavailable` 503, `internal-error` 500. `disk-full` is 507 (Insufficient Storage), never 503.
- [x] Add `src/envelope.mjs` with `sendJson(res, status, data, requestId)` writing `{ ok: true, data, requestId }`, `sendError(res, error, requestId)` writing `{ ok: false, error: { code, message, details? }, requestId }`, `sendText`, `sendNoContent`, and `sendHead(res, status, body, requestId)` for HEAD: it serializes the same body as the GET response to set identical `Content-Type` and `Content-Length` headers (plus `X-Request-Id`) and ends without writing the body.
- [x] Add `src/router.mjs` exporting `compileRoutes(routes)` and `createRequestHandler({ routes, log, now })`:
  - route entries: `{ method, path, operationId, summary, scope, tags, query?, requestContentTypes, responses, handler }`; path parameters use `{name}`. `requestContentTypes` is `string[]` (empty for body-less routes) and `responses` maps each status to `{ description, contentTypes: string[] }`. Both are consumed by OpenAPI and capabilities; neither is decorative.
  - match path first, then method: an unmatched path → 404 `not-found`; a matched path with a wrong method → 405 `method-not-allowed` with `Allow` listing every registered method for that path, including `HEAD` when GET is registered, comma-space separated in lexicographic order (for the discovery routes: `GET, HEAD`).
  - HEAD is accepted wherever GET is registered and sends the same status and headers (including `Content-Type`, `Content-Length`, `X-Request-Id`) with no body.
  - request id: echo the `X-Request-Id` request header only when it matches `^[A-Za-z0-9._-]{8,128}$`, otherwise generate `req_<base36-ms>_<8 hex>`; always set the `X-Request-Id` response header. The header name is fixed; there is no config knob for it.
  - unknown query parameters are always rejected on a defined route: a route without a `query` declaration allows none (`allowed: []`), so `GET /health?x=1` is 400 `invalid-parameter` with `details: { field: "x", allowed: [] }`.
  - every thrown `HttpError` is serialized with its code/status/details; any other throwable becomes 500 `internal-error` with a logged stack (the client message never leaks a filesystem path or secret).
  - no OPTIONS route and no CORS in WI1.
- [x] Proof: `tests/http-core.test.mjs` starts the router on port 0 with a small fixture registry and covers: happy GET; path param decoding; 404; 405 plus the exact `Allow` value including HEAD; HEAD headers/no body; echoed valid request id; generated id for an invalid one; unknown query parameter on a route with no `query` declaration and on one with a declaration; thrown `HttpError`; thrown plain Error maps to 500 with no path leak; response envelope keys exactly `{ok,data,requestId}` / `{ok,error,requestId}` and error keys exactly `{code,message,details?}`.
- [x] Proof: `node --test tools/pdf-pipeline/tests/http-core.test.mjs` exits 0.

Exit Criteria:

- [x] One dispatcher owns routing, method matching, request ids and error serialization.
- [x] The error code registry is closed and imported from one module; `disk-full` has exactly one status.
- [x] Unknown paths, wrong methods and unknown query parameters produce distinct, tested responses.
- [x] No owner-doc update required in this phase.

## Phase 3 — Discovery surface from one route registry

Targets: `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/capabilities.mjs`, `tools/pdf-pipeline/src/openapi.mjs`, `tools/pdf-pipeline/src/version.mjs`, `tools/pdf-pipeline/src/contract.mjs`, `tools/pdf-pipeline/src/health.mjs`, `tools/pdf-pipeline/tests/discovery.test.mjs`, `docs/architecture/pdf-pipeline-service.md`

- [x] Add `src/version.mjs`: `SERVICE_NAME = 'pdf-pipeline'`, `VERSION` read from `package.json`, `SERVICE_DESCRIPTION`.
- [x] Add `src/contract.mjs`: `AUTH_SCHEMES = ['bearer','x-api-key']`, `AUTH_SCOPES = ['jobs:read','jobs:write','queue:admin']`, `JOB_STATES = ['queued','running','succeeded','failed','cancelled','expired']`. It imports nothing from the route/capability modules, so routes, capabilities and OpenAPI can all import it without a cycle.
- [x] Add `src/health.mjs`: `probeHealth({ config, startedAt, now })` returning the health object. Exact fields and sources:
  - `ok`: `storage.ok && pipeline.available`.
  - `service`, `version`, `uptimeMs`.
  - `queue`: `{ queued: 0, running: 0, paused: false }` (constants in WI1; the queue lands in M0-WI2/M1-WI3).
  - `workers`: `{ total: config.workers.concurrency, busy: 0 }`.
  - `storage`: `{ dataRoot: <resolved absolute path>, freeBytes: <statfsSync bavail*bsize or null>, minFreeBytes: config.limits.minFreeBytes, ok: <writable && (freeBytes === null || freeBytes >= minFreeBytes)> }`; "writable" means `mkdir -p` the data root, then write and unlink a probe file `.probe-<pid>`; `statfsSync` failure yields `freeBytes: null` and does not by itself make storage not-ok.
  - `pipeline`: `{ ingestCli: <resolved absolute path>, available: existsSync(ingestCli) }`.
  - `auth`: `{ required: config.auth.required }`.
  - `reasons`: `string[]`, each of `data-root-unwritable`, `disk-below-floor`, `pipeline-unavailable`, in that fixed order; empty when `ok`.
- [x] Add `src/routes.mjs`: `buildRoutes({ config, health, now })` returns the four discovery routes with handlers:
  - `GET /` → `{ service, version, description, links: { health: '/health', capabilities: '/v1/capabilities', openapi: '/openapi.json' } }`.
  - `GET /health` → when ready, 200 with envelope `{ ok: true, data: <health object>, requestId }`; when not ready, 503 with the error envelope `{ ok: false, error: { code: "service-unavailable", message: "Service is not ready", details: { reasons: [...], health: <health object> } }, requestId }`. Both shapes are pinned by tests.
  - `GET /v1/capabilities` → `{ service, version, apiVersion: "v1", description, auth: { required, schemes: AUTH_SCHEMES, scopes: AUTH_SCOPES }, contentTypes: { upload: <unique request content types in registry>, response: <unique response content types in registry> }, limits: { maxUploadBytes, maxQueueDepth, maxJobDurationMs, concurrency: config.workers.concurrency, retentionMs }, jobStates: JOB_STATES, pipeline: { stages: config.pipeline.stages, options: { until: untilOptions(config) } }, endpoints: <registry projection>, links: { openapi: '/openapi.json', health: '/health' } }`.
  - `GET /openapi.json` → OpenAPI 3.1 document.
  - The constants come from `src/contract.mjs`. They are the owner-doc closed sets; WI1 declares them, later work items enforce them.
- [x] Add `src/capabilities.mjs` and `src/openapi.mjs` as pure projections: `buildCapabilities({ registry, config, version })` and `buildOpenApi({ registry, config, version })`. Neither reads the filesystem or the clock.
- [x] OpenAPI requirements: `openapi: "3.1.0"`, `info: { title: "PDF Pipeline Service", version, description }`, `servers: [{ url: "/" }]`, `tags` for discovery, one `paths` entry per registry route, `operationId`/`summary`/`tags` on every operation, path parameters declared, `security: []` on public operations, `security: [{ bearerAuth: [] }, { apiKeyAuth: [] }]` on scoped operations, `components.securitySchemes` with `bearerAuth` (HTTP bearer) and `apiKeyAuth` (`X-Api-Key`), and standard responses on every operation: `200`, `400` (`invalid-parameter`), `404`, `405`, `500`, `503`; `401`/`403` additionally on scoped operations. Every error response references `#/components/schemas/ErrorEnvelope`; `#/components/schemas/Health` and `Capabilities` are defined.
- [x] Update `docs/architecture/pdf-pipeline-service.md` in the same change: `/health` examples use the envelope and pin the 503 error shape; §Errors carries the full one-status-per-code table above (including `upload-empty`, `result-unavailable`, `path-not-allowed`; `disk-full` is only 507); §Discovery readiness becomes "data root writable, ingest CLI exists, free space above the floor" and §Storage Layout owns the process lock as a job-store startup precondition; remove any suggestion of a configurable request-id header; add `PDF_PIPELINE_LOG_LEVEL` to the environment table. Do not add history narration.
- [x] Decision: the route registry is the single source for routing, capabilities and OpenAPI. Handlers live on registry entries but are stripped by both projections. A route cannot appear in one projection and not the others. Content types are derived from registry declarations, so capabilities cannot advertise a media type no route implements.
- [x] Proof: `tests/discovery.test.mjs` asserts registry ⇔ capabilities `endpoints` ⇔ OpenAPI `paths` (same method/path pairs, no extras, no duplicates); registry `requestContentTypes`/`responses[].contentTypes` ⇔ capabilities `contentTypes`; AUTH_SCHEMES/AUTH_SCOPES/JOB_STATES equal the owner-doc closed lists; capabilities is JSON-serializable; OpenAPI has `openapi: '3.1.0'`, `info.version` equal to package version, every operation has `operationId`/`responses`, every operation has a 400, public operations have `security: []`, and every `$ref` resolves inside the document; `/health` returns 200 with `ok:true` in a temp data root with a stub ingest CLI file; `probeHealth` with a missing ingest CLI returns `ok:false` with reason `pipeline-unavailable` (the HTTP route for that case is 503 with the full `details.health`, asserted by calling the handler with the probe's output); deleting the stub CLI after start turns the next `/health` into 503; `/` links are fetchable paths; `GET /health?x=1` is 400 `invalid-parameter`.
- [x] Proof: `node --test tools/pdf-pipeline/tests/discovery.test.mjs` exits 0.

- [x] Decision: `buildRoutes` takes `health` as a function/closure, not a snapshot, so a CLI that disappears after start is observed by the next `/health`; the writability probe file carries a random suffix so concurrent requests cannot unlink each other's probe.
- [x] Decision: `probeHealth` fails open when `statfsSync` fails (`freeBytes: null`) because an unreadable free-space figure is not evidence of a full disk; the writability probe stays the real storage check.
- [x] Decision: OpenAPI merge precedence is route-declared response over standard response for the same status; error statuses always keep the shared `ErrorEnvelope` schema reference.
- [x] Decision: `probeHealth` accepts an optional `statfs` injection (default `statfsSync`) so a health assertion can pin a fixed free-byte reading; production always uses `statfsSync`, and the 503 shape assertion stays exact.

Exit Criteria:

- [x] All four discovery endpoints are live and covered.
- [x] Registry, capabilities and OpenAPI cannot drift by construction and a test proves it.
- [x] Health is honest about a missing ingest CLI (503 + reason, not a fake green) and its two response shapes are pinned.
- [x] The owner doc matches the delivered health/error/config wording.

## Phase 4 — Entry point, logging, graceful shutdown, live-port proof

Targets: `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/src/log.mjs`, `tools/pdf-pipeline/src/lifecycle.mjs`, `tools/pdf-pipeline/README.md`, `tools/pdf-pipeline/tests/log.test.mjs`, `tools/pdf-pipeline/tests/lifecycle.test.mjs`, `docs/logs/2026/12-21.md`, `docs/context/project-context.md`, `docs/context/codebase-map.md`, `.gitignore`

- [x] Add `src/log.mjs`: `createLogger({ level, dir, service, version, now, secrets })` returning `{ debug, info, warn, error, event }`; one JSON object per line with `ts`, `level`, `service`, `version`, `event`, and merged fields; writes to stderr and, when `dir` is set, appends to `<dir>/pdf-pipeline.log-<YYYY-MM-DD>`; redacts configured secret strings and values of keys matching `token|authorization|secret|password` (replaced by `[redacted]`); level filter `debug < info < warn < error`.
- [x] Add `src/lifecycle.mjs`: `startServer({ config, log, now, routes = buildRoutes(...) })` returning `{ server, port, url, close }`; the optional `routes` injection exists for tests only; binds `config.server.host`/`port`; tracks open sockets; `close({ graceMs })` stops accepting, closes idle connections, waits for in-flight requests up to the grace period, then destroys remaining sockets and resolves. A bind failure rejects with a named error (`EADDRINUSE` preserved in `details.code`).
- [x] Add `server.mjs` CLI with `serve`, `check-config`, `--config`, `--host`, `--port`, `--data-root`, `--ingest-cli`, `--workers`, `--log-level`, `--log-dir`, `--help`, `--version`:
  - `serve` validates config, probes startup prerequisites (data root writable, ingest CLI exists), starts the server, logs one `server.started` line with `host` and the actual bound port, handles SIGINT/SIGTERM by calling `close()`, logs `server.stopped` and exits 0; a second signal logs `server.forced` and exits 130 for SIGINT / 143 for SIGTERM.
  - `check-config` loads and validates config, prints the resolved effective config as JSON and exits 0, or prints the `ConfigError` field/message to stderr and exits 2.
  - `serve` with an invalid config exits 2 (pinned, not implied) and never logs `server.started`.
  - `--help` prints usage and exits 0; an unknown subcommand exits 2 with usage.
- [x] Add `start` and `check` scripts to `package.json` now that `server.mjs` exists: `start` = `node server.mjs serve`, `check` = `node server.mjs check-config`.
- [x] Add `README.md`: purpose, quick start from the repository root (`node tools/pdf-pipeline/server.mjs serve`), curl examples of the four discovery routes, config precedence, and a pointer to the owner doc.
- [x] Append a WI1 entry to `docs/logs/2026/12-21.md` (reverse-chronological, at the top): delivered surface, AI decisions (JSON config, repo-root path resolution, startup-vs-readiness split, registry single source), and verification evidence. Plan progress detail stays in the plan.
- [x] Update `docs/context/project-context.md` Verification Commands: add `PDF pipeline service tests | node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`. Update `docs/context/codebase-map.md` Entry Points with the service entry point and Common Change Routes with the route-registry/config rows. Add `pipeline-data/` to `.gitignore`.
- [x] Proof: `tests/log.test.mjs` covers one JSON object per line, required keys, level filtering, secret value redaction (`tok_abc` → `[redacted]`), secret key redaction (`authorization`, `apiToken`), nested fields, and daily file append into a temp directory.
- [x] Proof: `tests/lifecycle.test.mjs` starts `server.mjs serve` as a child process with `--port 0`, a temp data root and a stub ingest CLI; parses the `server.started` stderr line for the actual port; fetches `/`, `/health`, `/v1/capabilities` and `/openapi.json` over the real socket; sends SIGTERM; asserts exit code 0, a `server.stopped` line, and that a fresh bind on the same port succeeds. A second test sends SIGINT and expects the same clean stop. A third test starts with a port already bound and asserts a non-zero exit with a named bind error and no `server.started`. A fourth test uses an invalid config file and asserts exit 2, an `invalid-config` message, and no `server.started` line (proving failure before bind). A fifth test starts with a missing ingest CLI and asserts a clean non-zero exit with `pipeline-unavailable` and no `server.started`. A sixth test uses the in-process `startServer` with an injected slow route: it issues a request, calls `close({ graceMs: 2000 })`, releases the handler, and asserts the response completes with 200 before `close` resolves (in-flight drain).
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0 with all Phase 1–4 tests.
- [x] Proof: `npm run check:docs` exits 0.

- [x] Decision: `close()` defaults to `config.server.shutdownGraceMs` when called without an argument; `serve` calls it with no argument, and the in-flight test covers the explicit-grace path.
- [x] Decision: logger methods take one fields object (`logger.info({ event, ... })`, a bare string is logged as `message`), with `logger.event(name, fields)` as sugar; each line is `ts`, `level`, `service`, `version`, `event` plus the merged fields.
- [x] Decision: `serve` exit codes are 2 for invalid config, 1 for unmet startup prerequisites or a bind failure, and 0 after a clean signal stop; a second signal forces 130 (SIGINT) or 143 (SIGTERM).
- [x] Decision: `close()` closes keep-alive sockets as soon as they become idle during the drain, so a finished in-flight request does not hold shutdown for the whole grace period.

Exit Criteria:

- [x] The real entry point serves all discovery routes on an ephemeral port and stops cleanly on SIGTERM and SIGINT.
- [x] Port conflicts and invalid config fail loudly before a port is bound.
- [x] Logs are machine-readable JSON on stderr and redact secrets, proven by tests.
- [x] `docs/context/project-context.md`, `docs/context/codebase-map.md`, `.gitignore` and `docs/logs/2026/12-21.md` are updated in the same change.

## Execution

- Executor: pdf-wi1-executor

## Draft Review Record

- dispatch review #review-pdf-wi1-20261221-1-7c1a4e2b to pdf-wi1-reviewer
- 2026-12-21：iteration 1，共识 reject #review-pdf-wi1-20261221-1-7c1a4e2b
  - Blocking (cold start / phase independence): Phase 3 projects capabilities `limits` (`maxUploadBytes`, `maxQueueDepth`, `maxJobDurationMs`, `retentionMs`) and `pipeline.options.until` from config, but Phase 1's `config.default.json` defines none of those keys (it has `bodyLimitBytes`, `workers.concurrency`, `pipeline.stages`/`defaultUntil` only) and Phase 3 does not list that file as a target. A cold executor must invent a config contract Phase 1 never authorized. Fix: add the four defaults (owner-doc values 268435456 / 1000 / 7200000 / 604800000), validate them, and state that `until` options are S0–S6 while `stages` may include the disabled S7.
  - Blocking (contract clarity): the health surface is not reproducible. `storage.minFreeBytes` and the readiness free-space floor have no config source; the 503 body is undefined (`{ok:false,data:{…,reasons}}` vs the Phase 2 `sendError` envelope); `auth.schemes`, `auth.scopes` and `contentTypes` are left to the implementer. Fix: enumerate every health/capabilities field with its source and pin the exact 503 JSON (or use a `service-unavailable` error envelope), with a test for it.
  - Blocking (contract clarity): startup versus readiness is contradictory. Owner doc §Configuration says a missing ingest CLI or unwritable data root stops the process, while Phase 3 says `/health` returns 503 and `validateConfig` rejects only an empty CLI string. Fix: record a Decision that WI1 degrades to readiness (or fails fast), then align `validateConfig`, `probeHealth` and the owner doc.
  - Blocking (contract/security): `auth.tokens` is a plaintext token array in config, contradicting owner doc §Authentication (“Tokens are configured by environment references … plaintext tokens are never written to config”), while the owner-doc `PDF_PIPELINE_TOKEN` / `_TOKEN_PREVIOUS` variables are unread; `PDF_PIPELINE_LOG_LEVEL` is invented and absent from the owner-doc table. Fix: drop `auth.tokens` (keep `required`) until M2-WI5 or model env references, and either add `LOG_LEVEL` to the owner doc in the same change or remove it; record the token/publication deferrals.
  - Blocking (contract clarity): the query-parameter rule diverges from owner doc §Transport (“Unknown query parameters on a defined route are rejected”) and is undefined when a route omits `query`. Fix: absent `query` means `allowed: []`, always return 400 `invalid-parameter` with `details: {field, allowed}`, and test `GET /health?x=1`.
  - Blocking (proof): the Phase 4 exit criterion “Logs are machine-readable JSON on stderr and redact secrets” has no test; `tests/lifecycle.test.mjs` only parses `server.started`/`server.stopped`. Phase 1's “Invalid configuration fails before the server binds a port” is also unproven. Fix: add `tests/log.test.mjs` (JSON line shape, level filter, secret value/key redaction, daily file append) and a CLI test that invalid config exits non-zero without listening.
  - Blocking (cold start): Phase 4's exit criterion requires a `docs/logs/` WI1 entry, but Phase 4 Targets and checklist items never name or create it; and Phase 1's `package.json` declares `start`/`check` scripts pointing at `server.mjs`, which does not exist until Phase 4. Fix: add the concrete log path to Targets/items (or drop the criterion) and move those scripts to Phase 4 (or land the entry point earlier).
  - Blocking (contract clarity): `loadConfig`'s `sources` is an exported, tested API with no defined shape (flat layer list vs per-field map); `server.requestIdHeader` is contradicted by the hard-coded `X-Request-Id` rules; `disk-full` maps to both 503 and 507 in the owner doc and the error registry does not resolve it; OpenAPI omits a 400 response though the router emits `invalid-parameter`. Fix: pin `sources`'s exact type, honor or remove `requestIdHeader`, give `disk-full` one status, and add 400 to the standard error responses.
  - Non-blocking: `README` quick start should state the working directory; the 405 `Allow` contract should say whether HEAD/OPTIONS are listed; Phase 3 mixes `node:fs.statfs` and `statfsSync`; `workers.concurrency` is not validated against the owner-doc cap of 8.
- dispatch review #review-pdf-wi1-20261221-2-5b9d2f3a to pdf-wi1-reviewer
- 2026-12-21：iteration 2，共识 reject #review-pdf-wi1-20261221-2-5b9d2f3a
  - Blocking (contract clarity, new): Phase 3 derives capabilities `contentTypes` from "registry declarations", but the Phase 2 route-entry contract `{method, path, operationId, summary, scope, tags, query?, handler}` has no request/response content-type field, so two implementers diverge (hardcode constants vs extend the registry). Fix: add `requestContentTypes`/`responseContentTypes` to the route-entry contract and to `compileRoutes`/OpenAPI (discovery routes: response `application/json`, no request types), or make WI1 contentTypes explicit constants and drop the derivation claim.
  - Blocking (contract clarity): the Phase 2 error registry claims the owner doc has "one ambiguous mapping", but three codes are unmapped there: `upload-empty`, `result-unavailable`, `path-not-allowed` (owner doc §Errors maps only bad-request/invalid-*, upload-too-large, auth, not-found, method-not-allowed, conflict/job-*, rate-limited, service-unavailable/queue-full, disk-full, internal-error). Fix: pin each status in `errors.mjs`, update owner doc §Errors accordingly, and correct the Phase 3 instruction `disk-free` → `disk-full`.
  - Blocking (contract clarity): the WI1 health `ok` formula omits the process lock that owner doc §Discovery lists as a readiness condition, and the Phase 3 owner-doc update does not reconcile it. Fix: state that the data-root lock is deferred to M0-WI2 and adjust the owner-doc readiness sentence (or add an explicit WI1 readiness definition), so plan and owner doc agree.
  - Non-blocking: `AUTH_SCHEMES`/`AUTH_SCOPES`/`JOB_STATES` live in `routes.mjs`, which imports `capabilities.mjs`, while `capabilities.mjs` needs them → import cycle; move them to `version.mjs` or a small contracts module. Also: clarify that the "missing ingest CLI at start yields 503" discovery case calls `probeHealth` directly (serve now fails fast) and add a lifecycle case for that fail-fast; `serve`'s invalid-config exit code 2 is only implied by the test; define how data-root "writable" is probed; require integer port validation; consider a shutdown test with an in-flight request.
- dispatch review #review-pdf-wi1-20261221-3-9e4c1d7a to pdf-wi1-reviewer
- 2026-12-21：iteration 3，共识 pass #review-pdf-wi1-20261221-3-9e4c1d7a
  - Residual (non-blocking): `buildRoutes`' `health` parameter type is still unspecified (object vs function); the post-start CLI-deletion test forces a dynamic probe, so define it as a function/closure to avoid a static-readiness bug.
  - Residual (non-blocking): `serve` calls `close()` with no argument; state that the default grace is `config.server.shutdownGraceMs` (otherwise the config key is dead), and note that the in-flight test only covers the explicit-grace path.
  - Residual (non-blocking): logger method signatures (`event(name, fields)` vs `info(fields)`) are unspecified even though the JSON line keys are pinned; the `.probe-<pid>` writability file can collide across concurrent `/health` requests (use a random suffix or tolerate ENOENT).
  - Residual (non-blocking): `probeHealth` treats a `statfsSync` failure as ready (`freeBytes: null`); this fail-open choice deserves a one-line rationale. OpenAPI merge precedence between route `responses` and the standard responses is also unstated.
  - Residual (non-blocking): WI1 capabilities will advertise `contentTypes.upload: []` while the owner-doc capabilities example still shows upload types; annotate the example as the full-service target. The discovery 200 test should set a low `limits.minFreeBytes` so it does not depend on host free space.
  - Residual (non-blocking): `check-config` success, `--help`, `--version` and the second-signal forced exit have no tests.

## Verification

- payload 876ef5027c7e365678a28fd538f287f76f0954007804cfa8f91a3124d82b2342 base=794c3668d1774a59e708907daebc6c62d8fc4598 paths=[".gitignore","docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/context/project-context.md","docs/index.md","docs/logs/2026/12-21.md","docs/plans/pdf-pipeline-service/2026-12-21-2210-wi1-service-skeleton-plan.md","docs/roadmaps/README.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/package.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/capabilities.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/contract.mjs","tools/pdf-pipeline/src/envelope.mjs","tools/pdf-pipeline/src/errors.mjs","tools/pdf-pipeline/src/health.mjs","tools/pdf-pipeline/src/lifecycle.mjs","tools/pdf-pipeline/src/log.mjs","tools/pdf-pipeline/src/openapi.mjs","tools/pdf-pipeline/src/router.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/version.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/http-core.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/log.test.mjs"]
- pass test pdf-wi1-verify-20261221-1 exit=0 payload=876ef5027c7e365678a28fd538f287f76f0954007804cfa8f91a3124d82b2342
- pass doc-hygiene pdf-wi1-verify-20261221-2 exit=0 payload=876ef5027c7e365678a28fd538f287f76f0954007804cfa8f91a3124d82b2342
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 47 tests / 47 pass / 0 fail, three consecutive independent coordinator runs, exit=0 (after the executor fixed the non-deterministic freeBytes assertion by injecting `statfs`)
- evidence doc-hygiene: `npm run check:docs` → references 85 docs, timeliness 73 docs, garbled heuristic 5 candidates / 4 likely (pre-existing), exit=0
- evidence live smoke: `node tools/pdf-pipeline/server.mjs serve --port 0 --data-root _tmp/wi1-smoke/data` → `/health` 200 with `storage.ok:true`, `/v1/capabilities` 200, SIGTERM logs `server.stopped` and releases the port

## Closure

- dispatch audit #audit-pdf-wi1-20261221-1-8d3e2b6f to pdf-wi1-auditor
- accepted #audit-pdf-wi1-20261221-1-8d3e2b6f: independent closure audit passed for M0-WI1: every Phase item and Exit Criterion is substantively landed and the scope stays exactly WI1 (no job store, upload, queue worker or other WI2 implementation); the tests are behavioral over real sockets, child processes and temp dirs rather than tautological: node --test 'tools/pdf-pipeline/tests/**/*.test.mjs' 47/47 pass exit=0 on three consecutive runs; npm run check:docs exit=0 (references 85 docs, timeliness 73 docs, garbled heuristic 5 candidates/4 likely pre-existing); node tools/plan-status.mjs --check passes with this receipt (before it the only failure was the pending audit dispatch); the 30-path payload was reproduced exactly at its recorded base (later unrelated commits moved HEAD from 794c3668 to d700321 but touched none of the payload paths, and a base-pinned snapshot, which is what commit-plan uses, reproduces the recorded digest); whole-file ownership holds: exactly the 30 declared paths, each shared-file diff carries only this plan's rows/entry, no unrelated in-flight work is included, and roadmap M0-WI1 is still unticked; live port-0 probes confirm /health 200 with the owner-doc health key set, /v1/capabilities 200, /openapi.json 200 openapi=3.1.0, /health?x=1 400 invalid-parameter {field:x,allowed:[]}, POST /health 405 Allow "GET, HEAD", HEAD content-length equals the GET body, and SIGTERM logs server.stopped, exits 0 and releases the port for a fresh bind; the owner doc error table equals src/errors.mjs exactly (21 codes), readiness excludes the WI2-deferred lock, X-Request-Id is fixed, and PDF_PIPELINE_LOG_LEVEL is documented payload=876ef5027c7e365678a28fd538f287f76f0954007804cfa8f91a3124d82b2342 ownership=whole-files
  - non-blocking observations: startServer takes routes as a required argument instead of the plan's buildRoutes default; config.log.dir is not anchored at the repo root, so a relative --log-dir follows the process CWD; the /health 200 test pins key fields rather than the complete health object.

## Deferred But Adjudicated
