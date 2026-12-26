# PDF Pipeline Service

> Owner doc for the asynchronous document processing service: the LAN-facing REST surface that turns an uploaded document (PDF, Office, ODF, RTF or Markdown) into a packaged knowledge workdir.
> Related: `docs/architecture/ingest-pipeline.md` (the conversion pipeline this service runs), `docs/architecture/knowledge-query.md` (the downstream retrieval service), `docs/architecture/api-response-conventions.md` (wire conventions of the query service; this service keeps the same spirit, not the same RPC surface).

## Product Frame

The ingest pipeline is expensive to run where a document is read: it needs MinerU, a Python environment, model endpoints, and minutes of CPU. A client that only wants the structured result should not install any of that. The PDF pipeline service moves the cost to one LAN host: a client discovers the API, uploads a document, waits for an asynchronous job, and downloads a ZIP of the finished workdir.

The service serves three audiences:

- **AI agents** are the primary client. The intended loop is discovery (`capabilities` / `openapi`) → upload → wait → download → read the extracted files locally. Nothing on the client side needs MinerU or a model endpoint.
- **Human operators** deploy one service, watch queue health, cancel or retry jobs, and purge old results.
- **The KMS itself** consumes finished workdirs: an opt-in publication step can place a succeeded workdir under the analyzed corpus and refresh the query index for that target.

The core flow is:

```text
discover → POST /v1/jobs (document) → 202 {job} → GET /v1/jobs/{id}/wait → GET /v1/jobs/{id}/result (ZIP)
                                    │
                                    └→ durable queue → worker → ingest CLI → workdir → package
```

Design principles:

1. **One pipeline path.** The service never reimplements outline extraction, conversion, splitting or summaries. A worker spawns `tools/ingest-pipeline/cli.mjs` exactly as an operator would, and `state.yaml` inside the workdir stays the run authority.
2. **File-first durability.** A job is a directory with an atomically written record; the queue is derived from those records, not from a second ledger. A crash loses in-flight work, never accepted jobs.
3. **Agent-first contract.** Discovery documents, a closed error vocabulary, explicit job states, long-poll waiting, and a machine-readable result manifest are part of the API, not an afterthought.
4. **Honest states.** A designed pipeline halt (exit 2, arbitration required) is not reported as a generic crash; it keeps the workdir and is resumable after the decision is resolved. Nothing is reported `succeeded` before its ZIP exists.
5. **Bounded resources.** Upload size, queue depth, worker count, job duration, disk headroom, rate and retention all have explicit limits with stable refusal codes.
6. **Zero new runtime dependencies.** HTTP, queueing, hashing, archive writing, logging and testing use Node builtins only. The service runs from source on Node >= 25.

## Scope

In scope:

- asynchronous document ingestion jobs with durable queue state
- upload, list, inspect, wait, cancel, retry, download, per-file access
- ZIP packaging with a machine-readable manifest
- queue and worker administration, retention, metrics and health
- API discovery for agents (capabilities and OpenAPI)
- an operator client CLI and deployment units
- opt-in publication into the analyzed corpus and retrieval index

Non-goals:

- reimplementing any ingest stage or calling MinerU/models directly
- editing documents or re-running single stages on an existing workdir
- multi-tenant billing, quotas per customer, or a distributed queue across hosts
- replacing the query service's retrieval surface; the pipeline is upstream of it
- supporting formats the ingest pipeline does not accept

## Architecture

```text
 client (agent / CLI / curl)
        │  HTTP
        ▼
 ┌──────────────────────────────────────────────────────┐
 │ pdf-pipeline server (Node, no framework)              │
 │  route registry → handlers → JSON/ZIP/SSE responses   │
 │  auth + limits + request ids + metrics                 │
 │  JobStore (file-first)   QueueScheduler   Packager    │
 │  Retention               EventBus                     │
 │  WorkerPool ──spawn──► ingest CLI ──► workdir/ZIP     │
 └──────────────────────────────────────────────────────┘
        │                          │
        ▼                          ▼
  pipeline data root        analyzed corpus + query index
  (jobs, inputs, results)   (only when publication is enabled)
```

| Component | Responsibility |
| --- | --- |
| Route registry | Single source for routing, auth requirement, capabilities and the OpenAPI document. A route exists once. |
| JobStore | Per-job directory and atomic record writes; scanning, listing, cursors, retention deletion. |
| QueueScheduler | In-memory priority/FIFO index over durable records; claim, pause/resume, dispatch to workers. |
| WorkerPool | Bounded child processes, log capture, progress parsing, timeout, cancel escalation, exit classification. |
| Packager | Deterministic ZIP of a finished workdir plus a manifest; result identity (size, sha256). |
| Publisher | Opt-in copy of a succeeded workdir into the analyzed corpus, the bounded retrieval-index handoff, and the per-job mutex that serializes them. |
| Retention | TTL sweep of terminal jobs; never touches published corpus workdirs. |
| EventBus | Append-only per-job event trail and the SSE feed. |

The service is a single process that owns one data root. A process lock prevents two servers from mutating the same queue.

## REST Contract

### Transport and envelope

- Base path: `/v1` for the versioned API; `/health`, `/openapi.json` and `/v1/capabilities` are discovery endpoints.
- JSON responses use one envelope:

```json
{ "ok": true, "data": { }, "requestId": "req_..." }
```

```json
{ "ok": false, "error": { "code": "upload-too-large", "message": "Upload exceeds 268435456 bytes", "details": { "maxBytes": 268435456 } }, "requestId": "req_..." }
```

- ZIP, text and SSE responses are raw bodies, not enveloped.
- Every response carries `X-Request-Id` (the header name is fixed, not configurable); the same id appears in logs and in the envelope.
- Timestamps are ISO-8601 UTC strings. Byte counts are integers. Durations are milliseconds.
- Unknown query parameters on a defined route are rejected with `invalid-parameter`; the allowed keys are listed in `details.allowed`. This keeps agent mistakes visible.
- Request bodies are read with a hard limit; a body over the limit is refused before it is fully buffered.
- List cursors are opaque and exclusive: the next page starts after the `(createdAt, id)` pair the cursor encodes. A malformed cursor is `invalid-parameter` with `details.field: "cursor"`, and `nextCursor` is null when the page is the last.
- A route path may end in one catch-all parameter (`/v1/jobs/{id}/files/{path}`): the final segment matches one or more characters including `/`, percent-decoded as a whole. It stays one registry entry, so routing, capabilities and OpenAPI path identity are unchanged.

### Authentication

- Credentials: `Authorization: Bearer <token>` or `X-Api-Key: <token>`. The scheme is case-insensitive, surrounding whitespace is trimmed, and `Authorization` wins over `X-Api-Key`; identical values are one credential.
- `config.auth.tokens` is a list of `{id, tokenEnv, scopes}` entries: `id` unique, `tokenEnv` restricted to `PDF_PIPELINE_TOKEN` or `PDF_PIPELINE_TOKEN_PREVIOUS`, `scopes` a non-empty subset of the closed vocabulary without duplicates. Two entries (current + previous) allow rotation without downtime; a missing or empty environment value is skipped, so an unset rotation variable is harmless.
- Tokens are read only from those environment variables (values trimmed) and compared in constant time over SHA-256 digests; plaintext tokens are never written to config, records or logs, and the logger redacts the resolved values.
- Scopes are closed: `jobs:read`, `jobs:write`, `queue:admin`. A token carries a subset; the shipped operator entries carry all three.
- Every route declares its scope in the one registry, and the router enforces it at one dispatch point: after path/method match, before unknown-query rejection and the handler. Public routes: `GET /`, `GET /health`, `GET /v1/capabilities`, `GET /openapi.json` (`scope: null`, the gate is never consulted). A route whose gate is not wired fails closed with 401.
- Missing or invalid credentials return 401 with `WWW-Authenticate: Bearer realm="pdf-pipeline"`; insufficient scope returns 403 with `details.requiredScope` and `details.tokenId`. A malformed credential is rejected, never silently ignored: a non-Bearer `Authorization` scheme is 401, and conflicting `Authorization`/`X-Api-Key` values (or a duplicated header whose values differ) are 400 `bad-request` with `details.reason` `conflicting-credentials` or `duplicate-credentials`.
- If the server binds a non-loopback address, `auth.required: true` and at least one resolved token are mandatory; the process exits 2 before opening the store otherwise. A loopback-only server (`127.0.0.1`, `::1`, `localhost`) may run without auth (`auth.required: false`) for development. `check-config` validates the token schema and resolves the gate (reporting the token count) but enforces no bind rule because it binds nothing.

### Endpoints

| Method | Path | Scope | Purpose |
| --- | --- | --- | --- |
| GET | `/` | public | Service banner and discovery links |
| GET | `/health` | public | Liveness and readiness summary |
| GET | `/v1/capabilities` | public | Agent discovery: endpoints, limits, content types, states, stages |
| GET | `/openapi.json` | public | OpenAPI 3.1 document generated from the route registry |
| POST | `/v1/jobs` | `jobs:write` | Upload a PDF and create a job |
| GET | `/v1/jobs` | `jobs:read` | List jobs with filters, cursor paging |
| GET | `/v1/deadletter` | `jobs:read` | Dead-letter view: terminal failed/cancelled jobs with retryability |
| GET | `/v1/jobs/{id}` | `jobs:read` | One job record |
| GET | `/v1/jobs/{id}/wait` | `jobs:read` | Long-poll until terminal state or timeout |
| GET | `/v1/jobs/{id}/log` | `jobs:read` | Worker log tail (plain text) |
| GET | `/v1/jobs/{id}/events` | `jobs:read` | Job event trail as NDJSON, or SSE with `follow=1` |
| GET | `/v1/jobs/{id}/files` | `jobs:read` | Result file manifest |
| GET | `/v1/jobs/{id}/files/{path}` | `jobs:read` | One result file, path-confined |
| GET | `/v1/jobs/{id}/result` | `jobs:read` | ZIP download of the finished workdir |
| GET | `/v1/batches/{id}` | `jobs:read` | One batch aggregate derived from its children |
| GET | `/v1/batches/{id}/wait` | `jobs:read` | Long-poll until every batch child is terminal or the timeout expires |
| GET | `/v1/batches/{id}/result` | `jobs:read` | Grouped ZIP of a finished batch with its manifest |
| DELETE | `/v1/jobs/{id}` | `jobs:write` | Cancel a queued job (running cancel and terminal purge belong to the worker/retention surfaces) |
| POST | `/v1/jobs/{id}/retry` | `jobs:write` | Requeue a failed or cancelled job |
| POST | `/v1/jobs/{id}/publish` | `queue:admin` | Publish a succeeded workdir or repair its index handoff |
| GET | `/v1/queue` | `jobs:read` | Queue and worker summary |
| POST | `/v1/queue/pause` | `queue:admin` | Stop claiming new jobs |
| POST | `/v1/queue/resume` | `queue:admin` | Resume claiming |
| GET | `/v1/workers` | `jobs:read` | Worker slots and current assignments |
| POST | `/v1/admin/purge` | `queue:admin` | Run one retention sweep |
| GET | `/metrics` | `jobs:read` | JSON metrics snapshot |

### Formats

The service accepts exactly the formats the ingest pipeline accepts, minus `html` (no vetted converter): one registry drives upload validation, filename and stem handling, the job record, capabilities and OpenAPI.

| Format | Extensions | Content types | Container |
| --- | --- | --- | --- |
| `pdf` | `.pdf` | `application/pdf` | PDF (`%PDF-`) |
| `docx` | `.docx` | `application/vnd.openxmlformats-officedocument.wordprocessingml.document` | ZIP (`PK\x03\x04`) |
| `pptx` | `.pptx` | `application/vnd.openxmlformats-officedocument.presentationml.presentation` | ZIP |
| `xlsx` | `.xlsx` | `application/vnd.openxmlformats-officedocument.spreadsheetml.sheet` | ZIP |
| `doc` | `.doc` | `application/msword` | CFB (`\xd0\xcf\x11\xe0\xa1\xb1\x1a\xe1`) |
| `xls` | `.xls` | `application/vnd.ms-excel` | CFB |
| `ppt` | `.ppt` | `application/vnd.ms-powerpoint` | CFB |
| `odt` | `.odt` | `application/vnd.oasis.opendocument.text` | ZIP |
| `ods` | `.ods` | `application/vnd.oasis.opendocument.spreadsheet` | ZIP |
| `odp` | `.odp` | `application/vnd.oasis.opendocument.presentation` | ZIP |
| `rtf` | `.rtf` | `application/rtf`, `text/rtf` | text (`{\rtf`) |
| `md` | `.md` | `text/markdown`, `text/x-markdown`, `text/plain` | text (no magic) |

### Upload

`POST /v1/jobs` accepts:

- A raw body under any registered content type (see §Formats): the content type names the format, and the filename comes from `X-Filename`, else the `filename` query parameter, else `upload<extension>` for that format. A raw request without a registered Content-Type is `invalid-content-type` (415).
- `Content-Type: multipart/form-data` with one or more `file` parts. One part is a normal single job; two or more parts are one batch (§Batches).

The format registry is the only format table: `pdf`, `docx`, `pptx`, `xlsx`, `doc`, `xls`, `ppt`, `odt`, `ods`, `odp`, `rtf` and `md`, each with its extensions, content types, container family and magic. Format identity comes from the content type plus the filename extension; magic only validates the container family (`%PDF-`, ZIP `PK\x03\x04`, CFB, `{\rtf`; `md` has no magic). A magic mismatch is `invalid-pdf` for a PDF and `invalid-format` for every other format, conflicting identities are `invalid-format` with `details.reason: "ambiguous-format"`, and an unregistered content type stays `invalid-content-type`. `html` is deliberately not registered, so it is refused as `invalid-content-type`.

The multipart boundary matches `^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$` and does not end in a space (quoted or bare); anything else is `invalid-content-type` (415). A part header block is capped at 16 KiB and must use CRLF (a bare LF is `bad-request`). A part is accepted only when it is `name="file"` and carries a filename; `filename*` (RFC 5987 UTF-8) wins over `filename`, and every filename passes through the same sanitizer as a raw upload. A part's content type may be missing or `application/octet-stream`: the format is then inferred from its filename, and a part with neither is `invalid-content-type`. Part bodies are streamed to temp files, hashed and sniffed for their container magic; a zero-byte part is `upload-empty`, a mismatched container is `invalid-pdf` (PDF) or `invalid-format`, and per-file/total oversize is `upload-too-large` (413), each with `{field: "files", index}`.

The sanitizer keeps a registered extension or appends the format's extension, strips separators and control characters, and bounds the stored name to 184 UTF-8 bytes for every format.

Multipart intake is bounded by `limits.maxBatchFiles` (default 20) and `limits.maxBatchBytes` (default 536870912); each part is also bounded by its per-format limit `limits.maxUploadBytesByFormat[format]` (with `limits.maxUploadBytes` as the fallback).

Optional headers and parameters:

| Name | Meaning |
| --- | --- |
| `Idempotency-Key` | Opaque 8–128 character key; a replay returns the original job with `Idempotent-Replayed: true` |
| `X-Priority` / `priority` | Integer 0–9, higher runs first; FIFO within a priority |
| `until` | Stop after a pipeline stage (`S0`…`S6`); default is the pipeline's full run |
| `profile` | Named pipeline config profile from the service config |
| `target` | Workdir target id; defaults to the normalized source stem |

The default target is a normalized form of the source stem, never the raw stem: runs of characters outside `[A-Za-z0-9._-]` become one `-`, leading and trailing `.`/`-` are trimmed, the value is truncated to 64 characters, and an empty or invalid result falls back to `upload`. An explicit target must match `^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$`.

Every part is validated before a job is created: non-empty body, container magic, per-format size limit, safe filename. Content is hashed while streaming. Without an explicit idempotency key, a successful or active job with the same content hash and the same options is reused; a failed job is not.

Replay precedence: an explicit `Idempotency-Key` replays the original job in any state, including `failed`; without a key only a non-expired `queued`, `running` or `succeeded` job with the same content identity is reused. Content identity is output identity: the content hash plus `until`, `profile` and `target`. `priority` is excluded because it changes scheduling, not output.

Single/raw replay isolation: both the explicit-key replay and content dedupe match only children with `batchId: null`. A batch key that matches a single job is `409 conflict` with `details.reason: "key-used-by-single-job"`. A multi-file upload without an `Idempotency-Key` creates a duplicate batch by design: there is no content dedupe across batches.

Intake is at-least-once, not exactly-once: the children of one batch are committed under one in-process mutex, but a crash between child writes can leave a partial group on disk. A partial group is never reported as complete; replay refuses it with `409 conflict` `details.reason: "incomplete-batch"` (see §Batches).

Responses: `202 Accepted` for a new job, `200 OK` for an idempotent replay, both carrying `Location: /v1/jobs/{id}`; the replay also carries `Idempotent-Replayed: true`.

A multipart batch responds `202` (or `200` on replay) with `{batch: {id, jobIds, createdAt, batchSize}, jobs: [<job resource>]}` and `Location: /v1/batches/{id}`; the replay also carries `Idempotent-Replayed: true`. Options (`until`, `profile`, `priority`) are validated once and apply to every child. `target` and `filename` (query or `X-Filename`) are refused with `invalid-parameter` when more than one part is present, because each child derives its target from its own part filename and a batch is one submission intent.

### Job resource

```json
{
  "id": "job_20261221135500_ab12cd34",
  "status": "running",
  "createdAt": "2026-12-21T13:55:00.123Z",
  "updatedAt": "2026-12-21T13:55:04.000Z",
  "startedAt": "2026-12-21T13:55:01.000Z",
  "finishedAt": null,
  "input": { "filename": "manual.pdf", "size": 1234567, "sha256": "…", "contentType": "application/pdf", "format": "pdf", "detectedBy": "content-type+extension" },
  "options": { "until": "S6", "profile": "default", "target": "manual", "priority": 0 },
  "progress": { "stage": "S2-convert", "stageIndex": 3, "totalStages": 8, "updatedAt": "2026-12-21T13:55:04.000Z" },
  "attempts": 1,
  "maxAttempts": 3,
  "exitCode": null,
  "error": null,
  "result": null,
  "cancelRequested": false,
  "expiresAt": "2026-12-28T13:55:00.123Z",
  "batchId": null,
  "batchSize": null,
  "callback": { "status": "pending", "attempts": 0, "deliveredAt": null },
  "links": {
    "self": "/v1/jobs/job_20261221135500_ab12cd34",
    "wait": "/v1/jobs/job_20261221135500_ab12cd34/wait",
    "log": "/v1/jobs/job_20261221135500_ab12cd34/log",
    "events": "/v1/jobs/job_20261221135500_ab12cd34/events",
    "result": "/v1/jobs/job_20261221135500_ab12cd34/result",
    "files": "/v1/jobs/job_20261221135500_ab12cd34/files",
    "cancel": "/v1/jobs/job_20261221135500_ab12cd34",
    "retry": "/v1/jobs/job_20261221135500_ab12cd34/retry"
  }
}
```

`batchId` and `batchSize` are always emitted. A single job has both `null`; a batch child has `batchId` `bat_<14-digit UTC timestamp>_<8 lowercase hex>` and `batchSize` (the declared child count, `>= 2`). The two fields are set together, are immutable after creation, and a record written before they existed reads as `null` without a schema-version bump. `input.format` and `input.detectedBy` (`content-type+extension`, `content-type` or `filename-extension`) are the intake identity; a record written before they existed reads as `pdf` / `content-type+extension`, also without a schema-version bump. `result.converter` is the path-free converter provenance read from the packaged `conversion/meta.yaml` (`{engine, version}`), `null` when that file is absent, malformed or unreadable; it never changes a job's status. <!-- doc-ref: example reason="workdir-internal path, not a repository file" -->

`callback` is always emitted: `null` when the job has no callback, otherwise the public summary `{status, attempts, deliveredAt}` (`status` is `pending`, `delivered` or `failed`). The callback URL, delivery id, last error and next attempt time are delivery state and never leave the store; they are described in §Callbacks.

A terminal job carries `finishedAt`, `exitCode` and either `result` or `error`:

```json
"result": {
  "workdir": "manual",
  "zip": { "size": 987654, "sha256": "…", "filename": "manual-ab12cd34.zip" },
  "files": { "count": 42, "bytes": 876543 },
  "converter": { "engine": "nop-cli", "version": "2.0" },
  "published": null
}
```

```json
"error": { "reason": "pipeline-halt", "message": "Pipeline halted for agent arbitration", "exitCode": 2, "details": { "workitems": ["S1-classify.yaml"] } }
```

`error.reason` is a closed set: `pipeline-halt`, `pipeline-failed`, `timeout`, `cancelled`, `worker-lost`, `packaging-failed`, `publish-failed`, `invalid-input`. `publish-failed` is reserved: publication failures never fail the job, they are recorded in `result.published` instead.

`progress` is the worker's stage pointer: `stage` is the full configured stage name, `stageIndex` is 1-based over `pipeline.stages` (`S0-structure-source` is 1), `totalStages` is the configured stage count, and `updatedAt` is written by the store from its own clock. `stage` is null exactly when `stageIndex` is 0 (nothing has run yet).

The result is a public projection: `workdir` is the workdir directory name, never a filesystem path; `zip` carries only `size`, `sha256` and the filename `<target>-<id8>.zip` (`id8` is the last 8 hex characters of the job id); `files` counts the archived workdir files and their bytes; `published` is null until publication runs. `details.workitems` of a halt are sorted POSIX paths relative to `<workdir>/workitems/` (empty when the halt wrote none).

`published` is the path-free publication summary (see §KMS Integration): `null`, or `{status, target, at, format, index, error}` where `status` is `succeeded|failed` for the corpus copy, `target` is the analyzed directory name, `at` is the ISO publication instant, `format` is the job's input format (`pdf` when an old record has no field), `index` is `{status: skipped|succeeded|failed, exitCode: int|null, durationMs: int, error: string|null}` and `error` is the copy outcome. Both error fields draw from the closed vocabulary `target-exists`, `copy-failed`, `index-failed`, `index-timeout`, `index-spawn-failed`, `publication-changed`, `unknown`; raw filesystem errors, stderr tails and paths are never stored (they go to the service log with the job id), and `toJobResource` clones the result so the enum is the only error text a client sees.

`links` is capability-gated: a link appears only when its route exists and applies to the job's current state. `self` and `wait` are always present; `cancel` appears for `queued` and `running`; `log` for `running` and terminal non-expired jobs; `result` and `files` for `succeeded`; `retry` for `failed`/`cancelled` while `attempts < maxAttempts`. The admin publication route is deliberately not linked from the resource.

### Job states

```text
queued ──► running ──► succeeded ──► expired
  │           │
  │           ├──► failed ──► queued (retry)
  │           └──► cancelled
  └──► cancelled
```

- `queued`: durable record accepted, not claimed.
- `running`: a worker owns the job; `cancelRequested` may be true and `progress` points at the current stage.
- `succeeded`: pipeline exit 0, ZIP packaged.
- `failed`: terminal error; retryable while `attempts < maxAttempts`.
- `cancelled`: requested cancellation completed.
- `expired`: artifacts purged by retention or admin purge; the record is a tombstone.

Only `queued`, `running` are active. `succeeded`, `failed`, `cancelled`, `expired` are terminal. Retry moves a terminal job back to `queued` and keeps `attempts`; `attempts` increments only when a worker starts a job (`queued` → `running`), never on retry or cancel. A workdir with a readable `state.yaml` is resumed with the pipeline's `--resume`.

`DELETE /v1/jobs/{id}` cancels a `queued` job and requests cancellation of a `running` one (`cancelRequested: true`; the worker owns the child and writes the terminal `cancelled` record with `details.actor: "api"`). A terminal job is `job-not-active`. `POST /v1/jobs/{id}/retry` requeues a retryable terminal job.

### Job events

A job that emitted an event has an append-only `events.jsonl` in its job directory: one `{seq, ts, type, jobId, data}` JSON object per line, written best-effort by the store (a failed append never changes a job's status). `seq` is a zero-based integer per job, `ts` an ISO-8601 UTC timestamp, `type` a dotted event name (`job.created`, `job.started`, `job.cancel-requested`, `job.cancelled`, `job.retried`, `job.succeeded`, `job.failed`, `job.expired`), `jobId` the owning job, and `data` an event-specific object.

`GET /v1/jobs/{id}/events` serves that file. `since` is a signed integer with a minimum of `-1`: only events with `seq > since` are returned, so the default `-1` includes the first event (`seq` 0). `follow=0` (the default) returns `application/x-ndjson`, one event per line, and ends after the current file. `follow=1` returns `text/event-stream` with `Cache-Control: no-cache` and `Connection: keep-alive`:

- each event is an SSE frame `id: <seq>` / `event: <type>` / `data: <event JSON>` followed by a blank line
- the file is re-read every `events.followPollMs`; a `: heartbeat` comment is written every `events.heartbeatMs`
- after the replay, a job that is already terminal receives `event: end` and the stream closes; otherwise the stream ends after a terminal event, on the `event: timeout` frame at `events.maxFollowMs`, or when the client disconnects
- a job without an events file returns an empty `200`

The route validates each line again and skips a malformed or mismatched one with a warning: events are evidence, never authority, so one corrupt line never breaks the stream or changes a job's status. `HEAD` returns the GET status and content type for the selected mode with no body and never enters the follow loop.

### Callbacks

A job may carry an opt-in webhook callback, requested at intake with the `callbackUrl` query parameter or the `X-Callback-Url` header (the query wins). Callbacks are off unless `callbacks.enabled`; the URL must be http(s) without userinfo and at most 2048 characters, and its normalized host (`host[:port]`, lowercase, trailing dot stripped, default port applied, IPv6 bracketed, non-ASCII rejected) must match a normalized `callbacks.allowedHosts` entry (`host[:port]`; an entry without a port matches the scheme's default port only). A refused URL is `invalid-parameter` with `details.field: "callbackUrl"`. A multipart batch applies the callback to every child (one delivery per child). `callbackUrl` is not part of content identity: an upload that replays an existing job keeps the original callback and ignores the new URL.

The record field `callback` is `null` or `{url, status, attempts, nextAt, lastError, deliveredAt, deliveryId}`. `status` is `pending`, `delivered` or `failed`; `deliveryId` is `dlv_<14-digit UTC timestamp>_<8 lowercase hex>`, minted at intake and again when a retry starts a new terminal sequence. `url` and `deliveryId` are immutable through delivery updates; the other fields are delivery state.

A dispatcher reads terminal records from the durable store (no in-memory queue), oldest first, with one delivery in flight, and POSTs to the URL:

- headers `Content-Type: application/json`, `X-Pipeline-Event: job.succeeded|job.failed|job.cancelled`, `X-Pipeline-Delivery: <deliveryId>`, `X-Pipeline-Timestamp: <unix seconds>`, `X-Pipeline-Signature: sha256=<hex HMAC-SHA256(secret, timestamp + "." + body)>`
- body `{event, deliveryId, sentAt, job: <job resource>}`
- redirects are not followed (a redirect is a failure and its target receives no request); the request is bounded by `callbacks.timeoutMs`; at most 4 KiB of the response body is read and then the stream is cancelled

A 2xx marks the delivery `delivered` (with `deliveredAt`) and clears `nextAt`/`lastError`. Anything else increments `attempts` and sets `lastError` to the HTTP status or a short error code, never the URL, the secret or the response body. Until `attempts` reaches `callbacks.maxDeliveries` the next attempt is due at `now + min(maxDelayMs, baseDelayMs * 2 ** (attempts - 1))`; at the cap the callback becomes `failed` with `nextAt: null`. Delivery is at-least-once: a crash after a 2xx but before the record write repeats the callback, so receivers deduplicate by `X-Pipeline-Delivery`.

A retry (`failed|cancelled -> queued`) resets the callback to `pending` with `attempts: 0` and a fresh `deliveryId` while keeping the URL, so a retried job can deliver both its failure callback and its later success callback. Expiry marks a pending callback `failed` with `lastError: "expired"` and sends nothing. A delivery that finds its record retried or expired writes nothing: a stale write never clobbers the retry or expiry owner. A callback delivery updates the record's `updatedAt`, so a terminal batch aggregate's `updatedAt` moves when a child callback is delivered.

### Dead-letter view

`GET /v1/deadletter` is a projection over the same job index: terminal `failed` and `cancelled` records, oldest first (`createdAt`, then `id`), with `limit` 1..100 (default 20) and an exclusive opaque `cursor`. The response is `{items: [{job, errorReason, retryable}], nextCursor, total}`: `job` is the job resource, `errorReason` the record's error reason (`null` when absent) and `retryable` is `attempts < maxAttempts` (the job attempt cap, not the callback delivery cap). `total` counts every matching record, not the remainder after the cursor. There is no dead-letter store: expired tombstones, queued and succeeded jobs are excluded by reading the same records the rest of the API reads.

### Batches

A batch is grouped ordinary jobs, not a new job kind: each child keeps its own queue slot, timeout, cancel, retry and workdir, so per-input failure isolation comes from the existing worker instead of a second execution path. There is no batch directory, record or status ledger; the aggregate is derived from the children on every read.

Aggregation is a first-match decision table over `n`, `active = queued + running`, `terminal = succeeded + failed + cancelled + expired`:

| # | Condition | `status` |
| --- | --- | --- |
| 0 | `n === 0` | the route answers `404 not-found` |
| 1 | `expired === n` | `expired` |
| 2 | `active > 0` | `queued` when every active child is `queued` and `terminal === 0`, else `running` |
| 3 | `succeeded === n` | `succeeded` |
| 4 | `cancelled === n` | `cancelled` |
| 5 | `succeeded > 0` | `partial` |
| 6 | otherwise | `failed` |

The aggregate is `{id, status, counts, jobs, errorReason, createdAt, updatedAt, expiresAt}`: `id` is the shared `batchId`; `counts` carries all six state integers plus `total`; `jobs` is `[{id, target, status, errorReason}]` in `(createdAt, id)` order; `errorReason` is the first non-null child `error.reason` in that order; `createdAt` is the minimum and `updatedAt`/`expiresAt` the maximum of the children.

Completeness is a precondition, not a status: every child must share one `batchId` and their count must equal every child's `batchSize`. Otherwise the group is a crash artifact and the three batch routes answer `409 conflict` with `details {reason: "incomplete-batch", expected, actual}`.

- `GET /v1/batches/{id}` returns `{batch}`; an invalid id is `400 invalid-parameter` (`details.field: "id"`), an unknown batch is `404`.
- `GET /v1/batches/{id}/wait` returns `{batch, timedOut}`. `timeout` is a strict integer 1..120 seconds (default 30); the wait is the same 200 ms bounded polling as the job wait, resolving when every child is terminal or the deadline expires. A timeout is `200` with `timedOut: true`, never a `504`.
- `GET /v1/batches/{id}/result` serves the grouped ZIP described in §Result packaging: `409 result-unavailable` with `details.status` unless every child is terminal.

### Waiting for a job

`GET /v1/jobs/{id}/wait` is the agent's blocking read: it returns when the job is terminal (an `expired` tombstone included) or when the wait times out.

- `timeout` is a query parameter in seconds: a strict integer 1..120, default 30. Unknown query parameters are rejected like on every route.
- The response is `200` with `{ job, timedOut }`. `job` is the current job resource (the same projection as `GET /v1/jobs/{id}`) and `timedOut` is `true` only when the deadline expired while the job was still active. A timeout is not an error and is never a `504`: a client branches on `timedOut` and the job status.
- The wait is bounded polling of the durable record every 200 ms, not an event subscription. It survives worker restarts, holds no store lock while sleeping, and costs at most one indexed read per client per interval; a running job can therefore be observed for several polls.
- A missing or invalid id is `400` (`details.field: "id"`); an unknown job is `404`. The route is `jobs:read` scoped and the `wait` link is present on every job resource.

### Result packaging

A job is packaged before its record says `succeeded`:

- The workdir is the single directory under `<jobDir>/work/`; zero directories is `workdir-missing` and several is `workdir-ambiguous`, both a `packaging-failed` outcome.
- `result.zip` is deterministic: the regular files of the workdir (sorted POSIX paths, symlinks refused) plus `_pipeline/manifest.json`, each with a data descriptor, DEFLATE only when it shrinks the entry, UTF-8 names flagged as such, and DOS timestamps from the file mtimes. The central directory and EOCD carry the real sizes and offsets. <!-- doc-ref: example reason="archive-internal path, not a repository file" -->
- The manifest is `{schemaVersion, jobId, target, input: {filename, sha256, size, format, detectedBy}, converter: {engine, version} | null, assets: {count, bytes}, options: {until, profile, target}, pipeline: {stages}, createdAt, finishedAt, files: [{path, size, sha256}], generator: {service, version}}`. `files` lists every archived workdir file except `_pipeline/manifest.json`; `pipeline.stages` is the configured stage list; the manifest contains no ZIP hash, so it has no circular dependency. `finishedAt` is the same instant as the job's `finishedAt`. `input.format`/`input.detectedBy` are the intake identity, `converter` is the path-free provenance the worker reads from the expected workdir's `conversion/meta.yaml` before packaging (`null` when absent, malformed or unreadable), and `assets` counts the regular files and their bytes under the packaged `media/` and `images/assets/` roots. The three fields are additive: a manifest written before them still validates and reads with `input.format: pdf`, `input.detectedBy: content-type+extension`, `converter: null` and `assets: {count: 0, bytes: 0}` (the schema version stays 1 because a bump would reject old manifests). <!-- doc-ref: example reason="archive-internal path, not a repository file" -->
- The manifest is staged under `<jobDir>/.manifest/`, injected into the ZIP, and mirrored byte-for-byte to `result-manifest.json`. The ZIP is written to `result.zip.tmp`, fsynced and renamed to `result.zip`, so a result is either absent or complete.
- v1 limits are 65535 entries and 4 GiB. Beyond either limit the packager refuses with an explicit limit error instead of truncating; ZIP64 is a registered deferred capability.
- Delivery is read-only over the packaged result: `/result` serves `record.result.zip.filename` (never re-derived), `Content-Length` from the file's stat after it is cross-checked against the record, and `X-Content-Sha256` from the record. `/files` validates the manifest (`schemaVersion: 1`, job binding, unique normalized relative paths each with size and sha256) and `/files/{path}` additionally requires the path to be listed, confines it under `<jobDir>/work/<result.workdir>` (the workdir must be one safe segment), refuses symlinks and any realpath that differs from the joined path, and cross-checks the on-disk size against the manifest. `HEAD` sends the same headers and never reads a file body. The workdir is immutable after packaging.

Grouped batch results are derived on demand instead of packaged:

- Layout: `jobs/<target>-<id8>/...` for every succeeded child (`id8` is the last 8 hex of the job id) plus `_pipeline/batch-manifest.json`. <!-- doc-ref: example reason="archive-internal path, not a repository file" -->
- Manifest: `{schemaVersion: 1, batchId, createdAt, finishedAt, inputs, totals}`. `inputs` is `[{jobId, target, status, errorReason, files}]` in aggregate order, where `files` is `[{path, size, sha256}]` relative to that child's workdir. `finishedAt` is the latest child `finishedAt` (a real finish time; retention rewrites `updatedAt` on expiry but never `finishedAt`). `totals` is `{jobs, succeeded, failed, files, bytes}` computed over the presented `inputs`: `succeeded` counts the entries presented as succeeded, `failed` is `jobs - succeeded` (every other terminal child, including `cancelled`, `expired` and a vanished workdir), and `files`/`bytes` sum only the succeeded entries.
- A child whose workdir vanished between the terminal check and the read (a retention race) is presented as `status: "expired"` with `files: []`; when every child vanished, the ZIP contains only the manifest.
- The ZIP is built into `tmp/batch-<id>-<random>.zip` under a per-batch promise mutex. A build failure removes the temp file and answers `500`. On delivery the temp file is removed when the response finishes, closes or errors; `HEAD` builds the ZIP (it needs `Content-Length`) and removes it after the headers. `JobStore.open` sweeps `tmp/` at startup under the single-writer lock, so a crash cannot leave a hidden artifact forever.
- Response headers: `Content-Type: application/zip`, `Content-Disposition: attachment; filename="batch-<id8>.zip"` (`id8` is the last 8 hex of the batch id), `Content-Length` and `X-Content-Sha256` of the built file.
- The result is transient: nothing about it is retained or expired, and a repeated download rebuilds the archive.

### Queue and worker semantics

- Claim order: highest priority first, then oldest `createdAt`, then id.
- A job is claimed by atomically updating its record under the store lock; the claim sets `running`, `startedAt`, increments `attempts` and writes the initial `progress` (`stage: null`, `stageIndex: 0`, `totalStages: <configured count>`). The in-memory index is rebuilt from records at startup. A queued job whose input file is missing is still claimable: the worker's first check fails it as `invalid-input`.
- Terminal writes are validated by status: `succeeded` requires a packaged result, `failed` requires an error object, `cancelled` requires the cancelled error with an actor (`api` for the durable cancel flag, `worker` for an abort signal).
- `concurrency` workers run at most `concurrency` pipeline children (default 1, cap 8).
- The worker spawns `process.execPath <ingestCli> --input <inputPath> --output <jobDir>/work --target <target>`, adding `--until <stage>` when set, `--config <profile path>` for a non-default profile and `--resume` for a second attempt with a readable `state.yaml`. No shell is involved.
- The child inherits the operator environment except `PDF_PIPELINE_TOKEN` and `PDF_PIPELINE_TOKEN_PREVIOUS`; the ingest pipeline never needs the service token.
- Stage progress comes from the child's `>>> S<d>-<name>` / `<<< S<d>-<name> done` lines, buffered per line and recorded as the 1-based stage pointer.
- The duration clock starts when the child is spawned. At `limits.maxJobDurationMs` the child receives SIGTERM; a durable cancel flag (polled every `workers.pollMs`) or an abort signal does the same. `workers.killGraceMs` after SIGTERM the child receives SIGKILL. A timeout stays a timeout even if the child would exit 0 just after the deadline.
- Exit classification, in precedence order:

  | Child outcome | Record |
  | --- | --- |
  | cancel requested (durable flag or abort) | `cancelled` (`details.actor` `api` or `worker`) |
  | timeout | `failed` / `timeout` (`error.exitCode` is null) |
  | exit 0 | package, then `succeeded` |
  | exit 2 | `failed` / `pipeline-halt` (exit code 2, workdir preserved) |
  | exit 1, exit 3 or any other non-null code | `failed` / `pipeline-failed` with the code |
  | signal kill without cancel or timeout | `failed` / `pipeline-failed` with `details.signal` |
  | spawn error | `failed` / `invalid-input` |
- Startup recovery: `running` records become `failed` with reason `worker-lost` (resumable via retry) and `details.resumable` from a readable `state.yaml`; a record with `cancelRequested` keeps the flag and the reason stays `worker-lost`; `queued` records are picked up by the loop.
- The runner owns a fixed pool of `workers.concurrency` slots (`slot-1` … `slot-n`) and one loop. It claims only when a slot is free; a settled run releases its slot and wakes the loop, so one started runner drains an unbounded stream. Intake, retry and resume wake the loop; `workers.idlePollMs` bounds the wait when nothing signals.
- `pause()` stops new claims while running jobs continue; one claim already in flight may still start (single-threaded window). `resume()` clears it and wakes the loop.
- `stop()` is idempotent and owns every child: it stops claiming, aborts every run, waits for the loop and for each run, and returns `{stopped, active, claimed, completed, failed}`. A claim that resolves after stop starts no child; it is finished `failed` / `worker-lost`. The worker's `killGraceMs` bounds each child; there is no separate runner grace period.
- `status()` is `{running, paused, total, busy, slots, currentJobIds, claimed, completed, failed}`; `/v1/workers` serves the slots and `/v1/queue` the pause/count view.
- Graceful shutdown stops claiming, signals running children, drains for a bounded period, then exits. The HTTP server drains first, then the runner stops, then the callback dispatcher stops, then retention stops, then the store closes.

### Errors

The code set is closed and each code has exactly one HTTP status:

| Code | Status |
| --- | --- |
| `bad-request` | 400 |
| `invalid-parameter` | 400 |
| `invalid-content-type` | 415 |
| `invalid-pdf` | 400 |
| `invalid-format` | 400 |
| `upload-empty` | 400 |
| `upload-too-large` | 413 |
| `unauthorized` | 401 |
| `forbidden` | 403 |
| `not-found` | 404 |
| `method-not-allowed` | 405 |
| `conflict` | 409 |
| `rate-limited` | 429 |
| `queue-full` | 503 |
| `disk-full` | 507 |
| `job-not-active` | 409 |
| `job-not-retryable` | 409 |
| `job-not-finished` | 409 |
| `result-unavailable` | 409 |
| `path-not-allowed` | 400 |
| `service-unavailable` | 503 |
| `internal-error` | 500 |

`error.code` is always one of these values; the status is fixed per code, so a client can branch on the code alone. `disk-full` is 507 (Insufficient Storage), never 503. `queue-full` (503) is returned by `POST /v1/jobs` and by `POST /v1/jobs/{id}/retry` when the active queue is at `limits.maxQueueDepth`.

### Discovery

The service follows `docs/architecture/service-discovery-convention.md`: `GET /`, `GET /v1/capabilities` and `GET /openapi.json` are the only self-description endpoints, all projected from the one route registry. Per the convention, every capabilities endpoint entry carries a one-line `usage` and a minimal executable `example` (declared once per registry entry, never hand-maintained in the projections), and the OpenAPI document mirrors them: the usage line becomes the operation `description`, and the same example object is carried machine-readably as the operation-level `x-example` extension.

`GET /v1/capabilities` returns a stable JSON document:

```json
{
  "service": "pdf-pipeline",
  "version": "0.1.0",
  "description": "Asynchronous document ingestion over REST for LAN clients",
  "auth": { "required": true, "schemes": ["bearer", "x-api-key"], "scopes": ["jobs:read", "jobs:write", "queue:admin"] },
  "contentTypes": { "upload": ["application/pdf", "application/vnd.openxmlformats-officedocument.wordprocessingml.document", "…", "multipart/form-data"], "response": ["application/json", "application/zip", "text/plain", "application/x-ndjson", "text/event-stream"] },
  "limits": { "maxUploadBytes": 268435456, "maxQueueDepth": 1000, "maxJobDurationMs": 7200000, "concurrency": 1, "retentionMs": 604800000, "maxBatchFiles": 20, "maxBatchBytes": 536870912 },
  "formats": [ { "format": "pdf", "extensions": ["pdf"], "contentTypes": ["application/pdf"], "maxUploadBytes": 268435456 }, "…" ],
  "jobStates": ["queued", "running", "succeeded", "failed", "cancelled", "expired"],
  "pipeline": { "stages": ["S0-structure-source", "…"], "options": { "until": ["S0", "…", "S6"] } },
  "dependencies": { "probe": true, "status": "ok", "counts": { "ok": 12, "missing": 0, "version-mismatch": 0, "checksum-mismatch": 0 } },
  "endpoints": [ { "method": "POST", "path": "/v1/jobs", "scope": "jobs:write", "summary": "Upload a document and create a job", "usage": "Upload one or more documents and create ingestion job(s); returns 202 with the job or batch resource Location header.", "example": { "method": "POST", "path": "/v1/jobs?filename=sample.pdf", "headers": { "Content-Type": "application/pdf" }, "body": "<raw application/pdf bytes>" } } ],
  "links": { "openapi": "/openapi.json", "health": "/health" }
}
```

`GET /openapi.json` is OpenAPI 3.1 generated from the same route registry: every route appears exactly once, request schemas name their content types, and error responses reference the closed code set. A test asserts registry ⇔ capabilities ⇔ OpenAPI.

`dependencies` is the startup probe summary (see §Health): `probe` says whether the probe is enabled, `status` is `ok` or `degraded`, and `counts` carries the closed probe vocabulary. It never exposes command output, a path or a secret.

`GET /health` reports the health object inside the standard success envelope:

```json
{
  "ok": true,
  "data": {
    "ok": true, "service": "pdf-pipeline", "version": "0.1.0", "uptimeMs": 1234,
    "queue": { "queued": 2, "running": 1, "paused": false },
    "workers": { "total": 1, "busy": 1 },
    "jobs": { "succeeded": 0, "failed": 0, "cancelled": 0, "expired": 0, "corrupt": 0, "orphan": 0, "missingInput": 0 },
    "storage": { "dataRoot": "…", "freeBytes": 123, "minFreeBytes": 456, "ok": true },
    "pipeline": { "ingestCli": "…", "available": true },
    "auth": { "required": true },
    "dependencies": { "status": "ok", "counts": { "ok": 12, "missing": 0, "version-mismatch": 0, "checksum-mismatch": 0 }, "items": [ { "name": "java", "required": true, "status": "ok" } ] },
    "reasons": []
  },
  "requestId": "req_..."
}
```

Readiness is `ok`: the data root is writable, the ingest CLI exists, and free space is above the floor. Otherwise the route returns 503 with the error envelope, the reasons and the full health object:

```json
{
  "ok": false,
  "error": {
    "code": "service-unavailable",
    "message": "Service is not ready",
    "details": {
      "reasons": ["pipeline-unavailable"],
      "health": {
        "ok": false, "service": "pdf-pipeline", "version": "0.1.0", "uptimeMs": 1234,
        "queue": { "queued": 2, "running": 1, "paused": false },
        "workers": { "total": 1, "busy": 1 },
        "storage": { "dataRoot": "…", "freeBytes": 123, "minFreeBytes": 456, "ok": true },
        "pipeline": { "ingestCli": "…", "available": false },
        "auth": { "required": true },
        "dependencies": { "status": "ok", "counts": { "ok": 12, "missing": 0, "version-mismatch": 0, "checksum-mismatch": 0 }, "items": [ { "name": "java", "required": true, "status": "ok" } ] },
        "reasons": ["pipeline-unavailable"]
      }
    }
  },
  "requestId": "req_..."
}
```

`details.reasons` is a fixed-order subset of `data-root-unwritable`, `disk-below-floor` and `pipeline-unavailable`.

The `dependencies` summary is the startup dependency probe projected path-free: `{status, counts, items}`, where `status` is `ok` or `degraded`, `counts` carries the closed probe vocabulary (`ok`, `missing`, `version-mismatch`, `checksum-mismatch`) and each item is `{name, required, status}`. It never carries command output, a path or a secret, and it never changes readiness or the HTTP status: a degraded probe stays visible while the service answers 200 as long as the data root, the disk and the ingest CLI are ready. The probe is enabled by `dependencies.probe` and runs once at startup, so its answer can be stale until the service restarts (the checks above are per-request by contrast).

`queue.paused` and `workers` reflect the live runner. `jobs.corrupt`, `jobs.orphan` and `jobs.missingInput` are informational counts: they never add a readiness reason. A job whose input file is missing stays visible and counted; when it is claimed the worker's first check fails it with `invalid-input` (`details.path` is the absolute input path), so it leaves the queue with an audit trail instead of staying queued forever.

## Storage Layout

The data root defaults to `pipeline-data/` at the repository root and is gitignored. Every job owns one directory:

```text
<pipeline-data-root>/
  server.lock                 # pid, host, startedAt; one writer per data root
  tmp/                        # staged uploads and transient batch ZIPs; swept at startup
  jobs/<jobId>/
    job.json                  # the durable record (tmp + rename)
    events.jsonl              # append-only job events
    input/                    # validated upload(s)
    work/<source-stem>/       # pipeline workdir; state.yaml is the run authority
    worker.log                # child stdout+stderr, appended per line
    result.zip                # deterministic packaged workdir
    result-manifest.json      # manifest mirrored from the ZIP
```

The workdir name is the source stem the ingest CLI derives from the input filename (the registered extension is stripped case-insensitively); an explicit `target` is recorded in the workdir but does not rename it. Packaging stages the manifest under `.manifest/` and removes the staging directory when it is done.

Writes are atomic (write a sibling temp file, fsync, rename). `job.json` is the only status authority; event and log files are append-only artifacts. A job directory that fails validation is reported and excluded from the in-memory index (counted as corrupt or orphan), never deleted automatically; a worker may quarantine an invalid workdir as `failed`.

The data root is single-writer: `server.lock` is a startup precondition of the job store, and a process that cannot take the lock refuses to start.

The process lock is advisory. Pid reuse and a short-versus-FQDN hostname can misjudge liveness, so a foreign-host lock is never stolen and an unreadable lock requires manual removal. A takeover renames the lock before inspecting it: when the rename captured a fresh lock installed after the stale decision, that lock is restored and the taker loses. Creating the lock is not proof of ownership either — the acquirer re-reads it and proceeds only when it carries exactly its own pid, host, startedAt and version. A second termination signal force-exits without releasing the lock; the next start takes it over as stale. Record writes fsync the temp file and rename atomically; directory fsync is used where the filesystem supports it, so on filesystems that do not (for example macOS APFS) a crash can lose the last rename even though a record is never partially written.

Retention expires terminal jobs after the TTL: it deletes `result.zip`, `result-manifest.json`, `worker.log`, `work/` and `input/` first and only then writes the `expired` tombstone (keeping `finishedAt` and any `error`, nulling `result`). A failed deletion leaves the terminal record in place for the next sweep, and a crash between deletion and tombstone has the same retry path. The tombstone stays in the index, is excluded from replay and keeps the artifacts' disappearance honest. Only terminal records with `Date.parse(expiresAt) <= at` are eligible; active jobs are never touched. `POST /v1/admin/purge` runs one sweep, and `limits.retentionSweepMs` is the sweep interval. A published corpus workdir is not inside the job directory and is never deleted by the service.

## Security And Limits

- Bind defaults to `127.0.0.1`; a LAN deployment sets `0.0.0.0` (or a specific address) and must configure a token.
- Filenames are reduced to a safe basename (no separators, no control characters, forced to a registered extension), and every filesystem path derived from input is confined to the job directory.
- Result file access resolves the real path, rejects symlinks and `..`, and only serves files listed in the manifest.
- The ingest CLI is spawned with an argument array; no shell is involved and no client string is interpolated into a command line.
- Logs redact configured secret values (tokens) and never contain uploaded document text beyond what the pipeline itself writes.
- Upload admission is bounded in a fixed order, first failure wins: authentication (401/403) → per-client upload rate limit (`limits.uploadRatePerMinute` refilled continuously, `limits.uploadBurst` capacity; 429 `rate-limited` with an integer `Retry-After` header and `details {limit, retryAfterSec}`) → free-space floor (507 `disk-full` with `details {freeBytes, minFreeBytes}`) → parameter/header validation (400, before any body byte is read) → early queue-depth summary (503 `queue-full`) → body upload → atomic queue cap in the store. The router's unknown-query 400 runs before the handler, so the 429 > 400 precedence holds for handler-level validation only.
- The queue cap is enforced under the store mutex: replay matching comes first and is never refused, and only a creating request counts `queued + running` before any directory is made. Retry enforces the same cap after its own state checks, so a not-retryable job is still 409. A request carrying an explicit `Idempotency-Key` skips the early summary check so the store can still replay it; a content-only upload under a full queue is refused before its body is read. A refused upload creates no job and leaves no temp file.
- Callback URLs are SSRF-constrained: http(s) only, no userinfo, at most 2048 characters, the host must match `callbacks.allowedHosts` after normalization, and redirects are never followed. Deliveries are HMAC-signed over `<unix timestamp>.<body>` with a timestamp header the receiver can freshness-check; the secret comes from the environment only, is redacted from logs, and is stripped from the ingest child environment. Delivery is at-least-once (receivers deduplicate by delivery id), and a response body is read up to 4 KiB and then discarded, never logged.
- Request bodies, filenames, idempotency keys and JSON fields are length-bounded and type-checked.

## Configuration

Precedence: built-in defaults < JSON config file < environment < CLI flags. The service config is JSON because the service has no YAML dependency; the ingest pipeline keeps its own YAML config and receives it through `--config` when a job names a profile.

Environment variables (all optional except as noted):

| Variable | Meaning |
| --- | --- |
| `PDF_PIPELINE_HOST` / `PDF_PIPELINE_PORT` | bind address and port (default `127.0.0.1:8130`) |
| `PDF_PIPELINE_DATA_ROOT` | job/result root |
| `PDF_PIPELINE_TOKEN` | operator token (required for non-loopback binds) |
| `PDF_PIPELINE_TOKEN_PREVIOUS` | rotation token accepted during rollover |
| `PDF_PIPELINE_CALLBACK_SECRET` | HMAC secret for callback delivery; required when `callbacks.enabled` |
| `PDF_PIPELINE_WORKERS` | worker concurrency |
| `PDF_PIPELINE_INGEST_CLI` | ingest entry point (default in the ingest package) |
| `PDF_PIPELINE_ANALYZED_ROOT` | publication target (default `analyzed/`) |
| `PDF_PIPELINE_LOG_LEVEL` | log level: `debug`, `info`, `warn` or `error` (default `info`) |
| `PDF_PIPELINE_LOG_DIR` | optional rotating log directory |
| `PDF_PIPELINE_AUTH_REQUIRED` | `auth.required` as a strict `true`/`false` env value (an empty value is ignored; anything else is `invalid-config` at `auth.required`) |
| `PDF_PIPELINE_CONFIG` | config-file path used when `--config` is absent (an explicit `--config` wins); a deployment unit passes no flags, so this is its config channel |
| `PDF_PIPELINE_DEPENDENCIES_PROBE` | run the startup dependency probe as a strict `true`/`false` env value (the shipped default is `false`; `deploy/env.example` enables it) |
| `PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS` | probe deadline in milliseconds (default `10000`; the child receives SIGKILL on expiry) |

`callbacks` holds the webhook settings: `enabled` (default false), `secretEnv` (the closed name `PDF_PIPELINE_CALLBACK_SECRET`), `allowedHosts` (SSRF allow-list entries `host[:port]` or `[ipv6][:port]`), `maxDeliveries` (1..10), `baseDelayMs`, `maxDelayMs` (at least `baseDelayMs`), `timeoutMs`, and `pollMs` (the dispatcher's idle scan interval). `events` holds the SSE lifecycle: `followPollMs`, `heartbeatMs` (at least 100 and less than `maxFollowMs`) and `maxFollowMs`. Enabling callbacks with an empty `allowedHosts` is `invalid-config`, and enabling them without a resolved secret exits 2 before bind. `pipeline.profiles` maps a profile name to an ingest pipeline YAML config path; `limits.maxAttempts` bounds how many worker starts a job may have; `limits.maxJobDurationMs` bounds one child run. `workers.pollMs` is the interval at which a running child is checked for the durable cancel flag, `workers.killGraceMs` is the SIGTERM-to-SIGKILL grace, `workers.idlePollMs` is the runner's idle wait (the wake-latency bound) and `limits.retentionSweepMs` is the retention sweep interval; all four are validated positive integers. `limits.uploadRatePerMinute` and `limits.uploadBurst` are the upload token bucket, `limits.maxQueueDepth` bounds active jobs for create and retry, and `limits.maxBatchFiles`/`limits.maxBatchBytes` bound one multipart batch (all in `LIMIT_KEYS`, validated as positive integers). `limits.maxUploadBytesByFormat` is deliberately not a `LIMIT_KEYS` entry: it is a map validated in its own branch after the deep merge, so a partial user map merges over the defaults and every registered format must end up with a positive integer. `auth.tokens` is validated as described in §Authentication. `server.bodyLimitBytes` bounds JSON request bodies on non-upload routes, while a document upload body is bounded by `limits.maxUploadBytesByFormat[format]` (fallback `limits.maxUploadBytes`) per part and `limits.maxBatchBytes` per batch.

`dependencies` holds the startup probe: `probe` (boolean, default false) and `timeoutMs` (positive integer, default 10000). When enabled, the service spawns `process.execPath <ingestCli> --doctor --json` once at startup with `DOC_PIPELINE_FORMATS` written from its own format registry, then projects the record into `/health` and `/v1/capabilities`; it never imports an ingest module, and a probe failure never prevents serving.

`publish` holds the KMS publication settings: `enabled` (default false), `analyzedRoot` (default `analyzed`; `PDF_PIPELINE_ANALYZED_ROOT` overrides it), `onConflict` (`fail` or `suffix`), and `index` with `enabled` (default false), `command` (an argv array), `timeoutMs` (default 1800000) and `routeTimeoutMs` (default 20000). Enabling the index with an empty command is `invalid-config`.

Config validation is fail-fast: unknown enum values, negative limits, a missing ingest CLI, or an unwritable data root stop the process with a named error.

## Operations

- One process per data root; the lock file reports the owner on refusal.
- Logs are one JSON object per line on stderr and optionally a daily rotating file; job logs are separate plain-text files. Every request emits exactly one `http.request` access line (requestId, method, route template, operationId, status, durationMs, tokenId) and never the raw URL, query string, headers, body or token value; error lines are separate `error`-level events.
- `GET /metrics` (scope `jobs:read`) returns one JSON snapshot: `uptimeMs`; `http` requests/errors/byStatus/byOperation/durationMs; `jobs` (the store summary); `queue` paused and oldest queued age; `workers` total/busy; `uploads` accepted/bytes/rejected; `downloads` count/bytes (streamed bodies only, never HEAD); `pipeline` runs plus the exclusive succeeded/failed/cancelled/timeout/halt buckets; `retention` sweeps/purged/failed; `callbacks` pending/delivered/failed/inFlight; `auth` enabled/rejected. Job, queue and worker values come from the live store and runner authorities; counters cover only what those authorities cannot derive. Startup recovery and a rejected worker run are not pipeline events (no settled record).
- Deployment assets for macOS (launchd) and Linux (systemd) live in `packages/kms-ingest/deploy/` (plist and unit templates, an env template, the zero-dependency `render.mjs` renderer and the `run-pdf-pipeline.sh` wrapper that loads the env file), together with the reviewed `pins.json`, the `install-nop-cli.mjs` installer with its `nop-cli-launcher.tpl` launcher, and `offline-install.sh` for a network-free install from a seeded pnpm store. The operations guide `docs/handbook/pdf-pipeline-operations.md` covers install, start/stop, token rotation, logs, backup, upgrade, retention/capacity and troubleshooting.
- Backups only need `job.json` records and whatever the operator wants to keep; results are reproducible from inputs and the analyzed corpus is separately authoritative.

## Agent Client

`packages/kms-ingest/client.mjs` is the zero-dependency client for the whole agent loop plus queue management. It runs from source (`node packages/kms-ingest/client.mjs <verb> [options]`) and uses only Node builtins (global `fetch`, `node:util` `parseArgs`).

Verbs: `upload`, `status`, `wait`, `list`, `cancel`, `retry`, `queue`, `pause`, `resume`, `purge`, `metrics`, `download`, `files`, `batch`, `events`, `deadletter`, `doctor`. `upload <file>...` takes `--until`, `--profile`, `--target`, `--priority`, `--filename`, `--idempotency-key`, `--callback-url`, and optionally `--wait` and `--download <path>` for the one-command loop; one file is sent raw and two or more as one multipart batch. `batch status|wait|download <id>` reads and downloads a batch. `files <id>` prints the manifest; `files <id> <path> [--out <path>]` fetches one archived file. `events <id> [--since <seq>] [--follow]` writes the raw NDJSON or SSE stream to stdout (`--json` is the same stream; the server ends it, so no abort is installed unless `--request-timeout` is passed). `deadletter [--limit] [--cursor]` prints the envelope with `--json` or a compact table of id, status, error reason and retryability.

- **Connection**: `--url` (default `PDF_PIPELINE_URL`, else `http://127.0.0.1:8130`). Token precedence is `--token` > `--token-file` > `PDF_PIPELINE_TOKEN` > `PDF_PIPELINE_TOKEN_FILE`; the token is sent as `Authorization: Bearer` and never printed, echoed or included in an error.
- **Upload**: `upload <file>...` infers each file's format from its extension through the service registry and sends that format's canonical content type (the raw body for one file, each multipart part for several); an unregistered extension is a usage error (exit 2) before any request. `--filename` is normalized to the uploaded file's format extension (its last extension is replaced, or the extension is appended when absent), so a content type and filename can never disagree. One file is a raw upload and two or more are one multipart batch, mixed formats included.
- **Deadlines**: `--request-timeout <seconds>` bounds one HTTP request (default 30) through `AbortSignal.timeout`. `--wait-timeout <seconds>` is a strict integer 1..120 (default 120) used by `wait` and `upload --wait`; a wait request aborts at the wait timeout plus a 5 s request margin.
- **Machine output**: with `--json`, `upload`, `status`, `wait`, `list`, `cancel`, `retry`, `queue`, `pause`, `resume`, `purge`, `metrics`, `batch status` and `batch wait` print the parsed server envelope verbatim. `upload --wait` prints the wait envelope. The non-envelope payloads are: `download` → `{path, bytes, sha256}` (computed while writing); `batch download` → `{path, bytes, sha256}`; `files <id>` → the manifest envelope; `files <id> <path> --out <p>` → `{path, bytes}` (`--json` without `--out` is a usage error because the body is binary); `doctor` → `{checks, ok}`; the chained `upload --wait --download` for one job → `{job, download: {path, bytes, sha256} | null}`; and the chained batch form → `{batch, download: {path, bytes, sha256} | null}`.
- **Download**: `download <id> --out <path> [--force]` streams the ZIP into `<path>.tmp.<pid>`, fsyncs it and renames it into place, so a destination is either absent or complete. An existing destination without `--force` and a missing parent directory are usage errors (no request is sent). `files --out` overwrites.
- **Doctor**: probes `GET /health`, `GET /v1/capabilities` and the scoped `GET /v1/queue` (a public route cannot reveal a bad token) and reports checks `[service, version, health, auth, ingestCli, dataRoot]`, each `{name, ok, detail}`. `auth` is classified `not-required`, `missing-token` (required but none configured), `invalid-token` (401), `insufficient-scope` (403) or `ok` (200). It exits 1 unless health is ok and auth is `not-required` or `ok`.
- **Exit codes**: 0 success, including a `wait` or `upload --wait` that reports `timedOut: true` (the timeout is data, not an error); 1 server or network failure, a failed/cancelled job in the `--wait` chain, or a timeout when `--download` was requested; 2 usage error (unknown verb or flag, missing argument, invalid value, unreadable input or token file, refused download destination). Usage text goes to stderr.

## KMS Integration

Publication is opt-in (`publish.enabled`, default false) and runs on the worker slot after the job's ZIP exists:

1. **Copy, never move.** The succeeded workdir `<jobDir>/work/<result.workdir>` is copied to `<analyzedRoot>/<target>` (the root resolved with `resolveRepoPath`). The job keeps its workdir, so `/result`, `/files` and `/files/{path}` stay valid after publication. Candidates are ordered by `publish.onConflict`: `fail` considers only the base target, while `suffix` trims the base so `<base>-<id8>` fits the 64-character target pattern and adds `<base>-<id8>-<n>` for n=1..3.
2. **Atomic reservation, then a target is absent or complete.** Each candidate is reserved by an exclusive `mkdir` (no `recursive`); `EEXIST` moves to the next candidate and exhaustion records `target-exists`. This is the compare-and-swap for both the base and the suffix candidates: a concurrently created EMPTY target directory is never replaced by a POSIX directory `rename`, and no `pathExists` → `rename` window exists. The workdir is then copied into the reserved empty directory with `fs.cp` (`recursive:true, force:false`); `EEXIST`/`ENOTEMPTY` remain a conflict. On failure only this call's own reservation is removed, while a foreign target (empty or not) is untouched. There are no `.tmp.` staging directories.
3. **Index handoff, only after a successful copy.** When `publish.index.enabled`, the configured argv runs for the published target with `{target}`, `{repoRoot}`, `{analyzedRoot}` (absolute analyzed root) and `{analyzedPath}` (absolute published directory) substituted per element. The canonical command names the corpus explicitly:

   ```text
   node packages/kms-search/index.ts --target <target> --corpus <analyzedRoot> --root <repo>
   ```

   Without `--corpus` the indexer walks the real `analyzed/` and writes the real `index-data/`; the service never runs it that way. The index child inherits the operator environment except `PDF_PIPELINE_TOKEN`, `PDF_PIPELINE_TOKEN_PREVIOUS` and the callback secret. It is bounded by `publish.index.timeoutMs` on the automatic path and by `min(publish.index.timeoutMs, publish.index.routeTimeoutMs)` on the manual route; expiry SIGKILLs the child. At most 4 KiB of its output tail is kept for the log.
4. **Recorded, never fatal.** The outcome goes into `result.published` through one `store.update` whose mutator compare-and-sets the observed `published.target`/`status`/`index.status`, so a concurrent writer is never clobbered. A publication failure never changes the pipeline's `succeeded` status; `maxJobDurationMs` bounds the ingest child only and the handoff is bounded by the index timeouts.

**Single index authority.** For service runs the service owns the retrieval handoff. When publication is enabled, a default-profile job receives a service-written JSON overlay `<jobDir>/service-overlay.json` with `{"retrieval":{"index":false}}` as its `--config` (JSON is valid YAML, so the ingest loader accepts it). A named profile cannot be merged without a YAML parser, so its config MUST set `retrieval.index: false` itself. With publication disabled the overlay is not written and the ingest config's own retrieval behavior is unchanged. Residual risk: a misconfigured profile can still trigger the ingest pipeline's own post-S5 handoff.

**Manual repair.** `POST /v1/jobs/{id}/publish` (`queue:admin`, no query) applies this state table under a per-job promise mutex, re-reading the record inside the lock before any copy:

| Current `result.published` | Action |
| --- | --- |
| `null` or `status: failed` | full publication (copy + index) |
| `status: succeeded`, `index.status: succeeded` | `409 conflict` `{reason: "already-published"}` |
| `status: succeeded`, `index.status: skipped\|failed`, index enabled | index-only for the recorded target: no copy, target/status untouched |
| `status: succeeded`, index disabled | `409 conflict` `{reason: "index-disabled"}` |

The route answers `200 {job}` with the updated resource; `publish.enabled: false` is `409 conflict` `{reason: "publication-disabled"}`, a non-succeeded job is `409` `{reason: "job-not-succeeded"}`, an unknown job `404` and a malformed id `400`. A publication that changed between the read and the write answers `409 conflict` `{reason: "publication-changed"}` instead of overwriting. The handoff is bounded by `routeTimeoutMs`; the client verb is `publish <id>` and its `--request-timeout` may need raising for a large copy. A client disconnect does not cancel the publication, and a shutdown that destroys the socket after `server.shutdownGraceMs` can lose the record write (the published copy stays on disk and the next publish reports `target-exists`).

The ZIP remains available either way, so a client that never wants publication is unaffected.

## Verification

- `node --test packages/kms-ingest/tests/*.test.mjs` after the package exists
- integration tests start the server on an ephemeral port with a fake ingest CLI
- end-to-end acceptance runs a real PDF through the real ingest pipeline and checks the downloaded ZIP
- doc hygiene: `npm run check:docs`
- real-stack acceptance probe (slow: minutes; needs MinerU and the model endpoints; skipped unless `PDF_PIPELINE_ACCEPTANCE=1`, and it writes only temp analyzed roots):
  - designed halt: `PDF_PIPELINE_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/real-stack-probe.mjs --mode halt`
  - MinerU conversion slice + publication: `PDF_PIPELINE_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/real-stack-probe.mjs --mode mineru --source <tcp-ip-programming-manual.pdf>`
- restart/resume, running-cancel and concurrency drills: `node --test --test-name-pattern='restart recovery|running cancel|concurrency' packages/kms-ingest/tests/lifecycle.test.mjs`
- acceptance record: `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md`

The service must never be reported green from unit tests alone; the acceptance work item requires a live upload → queue → process → download round trip.
