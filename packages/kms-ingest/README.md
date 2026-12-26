# pdf-pipeline

Zero-dependency REST service that exposes the ingest pipeline as an asynchronous
document processing service on one LAN host. It owns the durable job intake
(configuration loading, the discovery surface, a single-writer job store, bounded
multi-format upload,
idempotent job creation, listing, reading, cancellation and retry), the runner that
executes jobs in a bounded worker pool, the worker that runs the ingest CLI as a child
(stage progress, timeout, cancel escalation, exit classification), the packager that
turns a successful workdir into a deterministic ZIP plus manifest, and the delivery
surface (ZIP download, manifest, one path-confined file, queue/worker views, log tail,
pause/resume and retention purge), and the opt-in publication of a succeeded workdir
into the analyzed corpus with a bounded retrieval-index handoff. `client.mjs` is the
zero-dependency agent client over that surface.

## Quick start

From the repository root (relative paths resolve against the repository root, not the
shell's current directory):

```bash
node packages/kms-ingest/server.mjs serve
```

The default bind is `127.0.0.1:8130` and the default data root is `pipeline-data/`
(gitignored). Package scripts from `packages/kms-ingest/`: `npm start`, `npm run check`,
`npm test`.

## Discovery routes

```bash
curl http://127.0.0.1:8130/
curl http://127.0.0.1:8130/health
curl http://127.0.0.1:8130/v1/capabilities
curl http://127.0.0.1:8130/openapi.json
```

Every response carries an `X-Request-Id` header; JSON responses use the
`{ ok, data | error, requestId }` envelope.

## Job routes

```bash
# upload a document as a raw body: the Content-Type names the format
curl -X POST --data-binary @manual.pdf \
  -H 'Content-Type: application/pdf' -H 'X-Filename: manual.pdf' \
  http://127.0.0.1:8130/v1/jobs

curl -X POST --data-binary @report.docx \
  -H 'Content-Type: application/vnd.openxmlformats-officedocument.wordprocessingml.document' \
  -H 'X-Filename: report.docx' \
  http://127.0.0.1:8130/v1/jobs

# the accepted formats and their effective limits
curl http://127.0.0.1:8130/v1/capabilities

# list, page and filter
curl 'http://127.0.0.1:8130/v1/jobs?limit=20&status=queued'
curl 'http://127.0.0.1:8130/v1/jobs?cursor=<nextCursor>'

# read one job
curl http://127.0.0.1:8130/v1/jobs/<jobId>

# cancel a queued job, or request cancellation of a running one
curl -X DELETE http://127.0.0.1:8130/v1/jobs/<jobId>

# retry a failed/cancelled job while attempts remain
curl -X POST http://127.0.0.1:8130/v1/jobs/<jobId>/retry

# publish a succeeded job into the analyzed corpus, or repair its index handoff
curl -X POST http://127.0.0.1:8130/v1/jobs/<jobId>/publish

# long-poll until terminal (or ?timeout=<seconds>, 1..120, default 30)
curl 'http://127.0.0.1:8130/v1/jobs/<jobId>/wait?timeout=60'

# download the finished result
curl -OJ http://127.0.0.1:8130/v1/jobs/<jobId>/result
curl http://127.0.0.1:8130/v1/jobs/<jobId>/files
curl http://127.0.0.1:8130/v1/jobs/<jobId>/files/<path/inside/workdir>

# worker log tail and queue administration
curl 'http://127.0.0.1:8130/v1/jobs/<jobId>/log?tail=50'
curl http://127.0.0.1:8130/v1/queue
curl http://127.0.0.1:8130/v1/workers
curl -X POST http://127.0.0.1:8130/v1/queue/pause
curl -X POST http://127.0.0.1:8130/v1/queue/resume
curl -X POST http://127.0.0.1:8130/v1/admin/purge
```

`POST /v1/jobs` returns `202` with `Location: /v1/jobs/<jobId>` for a new job, or
`200` with `Idempotent-Replayed: true` when an idempotency key or identical content
replays an existing job.

The raw Content-Type must be registered: `pdf`, `docx`, `pptx`, `xlsx`, `doc`,
`xls`, `ppt`, `odt`, `ods`, `odp`, `rtf` or `md` (`text/plain` included). The
filename extension must agree with it and the bytes must carry the matching
container magic; `html` and unknown types are `415 invalid-content-type`, and a
disagreeing or mismatched document is `400 invalid-format` (a PDF magic mismatch
keeps `400 invalid-pdf`). The job resource records `input.format` and
`input.detectedBy`, and `result.converter` carries the converter provenance read
from the packaged `conversion/meta.yaml`.

## Batch intake

`POST /v1/jobs` also accepts `multipart/form-data`. One `file` part is a normal job;
two or more parts become one batch of grouped ordinary child jobs (each keeps its own
queue slot, timeout, cancel, retry and workdir). `until`, `profile` and `priority`
apply to every child; `target` and `filename` are refused for more than one part.

```bash
# two documents -> one batch (each part may be any registered format)
curl -X POST 'http://127.0.0.1:8130/v1/jobs?until=S3' \
  -F 'file=@chapter-1.pdf;type=application/pdf' \
  -F 'file=@chapter-2.docx;type=application/vnd.openxmlformats-officedocument.wordprocessingml.document'

# a part may omit its type when the filename extension is registered
curl -X POST http://127.0.0.1:8130/v1/jobs \
  -F 'file=@chapter-1.pdf' -F 'file=@chapter-2.docx'

# aggregate state, wait and grouped ZIP
curl http://127.0.0.1:8130/v1/batches/<batchId>
curl 'http://127.0.0.1:8130/v1/batches/<batchId>/wait?timeout=60'
curl -OJ http://127.0.0.1:8130/v1/batches/<batchId>/result

# the same loop with the client (one batch, mixed formats allowed)
node packages/kms-ingest/client.mjs upload chapter-1.pdf chapter-2.docx --wait --download batch.zip
node packages/kms-ingest/client.mjs batch status <batchId> --json
node packages/kms-ingest/client.mjs batch download <batchId> --out batch.zip
```

A batch is derived from its children: `GET /v1/batches/{id}` reports
`queued|running|succeeded|partial|failed|cancelled|expired`, and the grouped ZIP
contains `jobs/<target>-<id8>/…` per succeeded child plus
`_pipeline/batch-manifest.json` with per-input outcomes and totals. The ZIP is built on
demand and removed after the response; it is available once every child is terminal.
Intake is at-least-once: a crash can leave a partial group, which is never reported
complete and is refused on replay (`409 incomplete-batch`). Multi-file uploads without
an `Idempotency-Key` are not deduplicated.

## Events, callbacks and the dead-letter view

`GET /v1/jobs/<id>/events` serves the per-job event trail (`events.jsonl`).
`since` is signed: `-1` (the default) includes the first event, and only events
with a greater `seq` are returned. Without `follow` the response is NDJSON;
`?follow=1` is an SSE stream that replays, tails the file, sends heartbeats and
ends after a terminal event, at `events.maxFollowMs`, or when the client
disconnects.

A job can opt into a signed webhook with `?callbackUrl=<url>` (or the
`X-Callback-Url` header). Callbacks must be enabled in the config and the host
must be allow-listed; each delivery is an HMAC-signed POST carrying the terminal
event and the job resource, retried from the durable record with exponential
backoff. The public job resource shows only the callback summary
(`{status, attempts, deliveredAt}` or `null`).

`GET /v1/deadletter` projects terminal failed/cancelled jobs with their error
reason and whether they can still be retried. It is derived from the job records,
not a second status store.

```bash
# snapshot or follow one job's event trail
node packages/kms-ingest/client.mjs events <jobId>
node packages/kms-ingest/client.mjs events <jobId> --since 0 --follow

# upload with a callback, then inspect the dead-letter view
node packages/kms-ingest/client.mjs upload manual.pdf --callback-url http://127.0.0.1:9000/hook
node packages/kms-ingest/client.mjs deadletter --limit 20
node packages/kms-ingest/client.mjs deadletter --json
```

Callbacks stay off by default. To enable them, allow-list the receiver host and
export the secret (it is never written to config, records or logs):

```json
{
  "callbacks": {
    "enabled": true,
    "allowedHosts": ["127.0.0.1:9000"],
    "maxDeliveries": 5
  }
}
```

```bash
export PDF_PIPELINE_CALLBACK_SECRET='<long random value>'
```

The receiver verifies `sha256=HMAC-SHA256(secret, X-Pipeline-Timestamp + "." + rawBody)`
against `X-Pipeline-Signature`, checks the timestamp for freshness, and
deduplicates by `X-Pipeline-Delivery` (delivery is at-least-once). Redirects are
never followed, and at most 4 KiB of the response body is read.

## Download flow

1. Upload a document (`POST /v1/jobs`) and keep the returned job id.
2. `GET /v1/jobs/<id>/wait` blocks until the job is terminal (or the timeout):
   `{ job, timedOut }`. `GET /v1/jobs/<id>` (or list with `?status=`) is the
   non-blocking read.
   `GET /v1/jobs/<id>/log` shows what the worker is doing.
3. `GET /v1/jobs/<id>/result` returns the deterministic ZIP
   (`application/zip`, `Content-Disposition: attachment`, `X-Content-Sha256`).
   `HEAD` returns the same headers without reading the file.
4. `GET /v1/jobs/<id>/files` returns the manifest projection; fetch one archived
   file with `GET /v1/jobs/<id>/files/<path>` (nested paths are allowed, path
   traversal and symlinks are refused).

`GET /v1/queue` is the queue view and `GET /v1/workers` the slot view. A paused queue
keeps new jobs queued while running jobs continue. `POST /v1/admin/purge` runs one
retention sweep: expired terminal jobs lose their artifacts and keep an `expired`
tombstone.

## Publication (KMS integration)

Publication is opt-in (`publish.enabled`, default false). After a job's ZIP exists the
worker copies `<jobDir>/work/<workdir>` (a copy, never a move) to
`<publish.analyzedRoot>/<target>` and, when `publish.index.enabled`, runs the configured
index command for that target. The result is recorded in `result.published` and never
changes the job's `succeeded` status:

```json
{
  "status": "succeeded",
  "target": "manual",
  "at": "2026-12-22T03:32:54.645Z",
  "format": "pdf",
  "index": { "status": "succeeded", "exitCode": 0, "durationMs": 55, "error": null },
  "error": null
}
```

The record is path-free: both error fields use the closed vocabulary
`target-exists`, `copy-failed`, `index-failed`, `index-timeout`, `index-spawn-failed`,
`publication-changed`, `unknown`, and details stay in the service log. An existing target
follows `publish.onConflict` (`fail` or `suffix`). The index argv substitutes
`{target}`, `{repoRoot}`, `{analyzedRoot}` and `{analyzedPath}`; always name the corpus:

```json
{
  "publish": {
    "enabled": true,
    "analyzedRoot": "analyzed",
    "onConflict": "fail",
    "index": {
      "enabled": true,
      "command": [
        "node", "packages/kms-search/index.ts",
        "--target", "{target}", "--corpus", "{analyzedRoot}", "--root", "{repoRoot}"
      ],
      "timeoutMs": 1800000,
      "routeTimeoutMs": 20000
    }
  }
}
```

`POST /v1/jobs/<id>/publish` (`queue:admin`) re-runs the state table under a per-job mutex:
an unpublished or failed publication is re-run fully, a succeeded publication with a
succeeded index is `409 already-published`, a succeeded publication with a failed/skipped
index is repaired index-only, and a disabled index is `409 index-disabled`. The client
verb is `publish <id>`.

For service runs the service is the single index authority: a default-profile job gets a
JSON overlay that sets `retrieval.index: false`, and a named profile config must set it
itself. `PDF_PIPELINE_ANALYZED_ROOT` overrides `publish.analyzedRoot`.

## Agent client

`client.mjs` covers the whole agent loop and the queue-management verbs. It is
human-readable by default and prints the pinned machine payload with `--json`.

```bash
# discovery: is the service reachable, healthy and is my token usable?
node packages/kms-ingest/client.mjs doctor
node packages/kms-ingest/client.mjs doctor --json

# token setup (or --token / --token-file on every command)
export PDF_PIPELINE_TOKEN='<long random value>'

# the one-command loop: upload, wait, download the ZIP
node packages/kms-ingest/client.mjs upload manual.pdf --wait --download manual.zip

# the client infers each content type from the extension; several files (any
# registered formats) are one batch
node packages/kms-ingest/client.mjs upload manual.pdf report.docx --wait --download batch.zip

# machine-readable piping: upload --wait prints the wait envelope
node packages/kms-ingest/client.mjs upload manual.pdf --wait --json | jq -r '.data.job.id'
node packages/kms-ingest/client.mjs status <jobId> --json
node packages/kms-ingest/client.mjs wait <jobId> --wait-timeout 120 --json
node packages/kms-ingest/client.mjs list --status queued --limit 20 --json

# one archived file, and queue administration
node packages/kms-ingest/client.mjs files <jobId>
node packages/kms-ingest/client.mjs files <jobId> chapters/chapter-01.md --out chapter.md
node packages/kms-ingest/client.mjs queue
node packages/kms-ingest/client.mjs pause
node packages/kms-ingest/client.mjs resume
```

Connection options: `--url` (default `$PDF_PIPELINE_URL` or
`http://127.0.0.1:8130`); token precedence `--token` > `--token-file` >
`$PDF_PIPELINE_TOKEN` > `$PDF_PIPELINE_TOKEN_FILE` (the token is never printed).
`upload` maps each file's extension to the registry's canonical content type
(an unregistered extension is a usage error before any request), and
`--filename` is normalized to the uploaded file's format extension.
`--request-timeout <seconds>` bounds one HTTP request (default 30);
`--wait-timeout <seconds>` (1..120, default 120) bounds `wait` and `upload --wait`.
`download <id> --out <path> [--force]` writes a temp file, fsyncs and renames, and
refuses an existing destination without `--force`. Exit codes: 0 success, 1
server/network failure, 2 usage error.

## Runner, worker and packaging

- `createRunner({ store, config, log, now, worker })` runs the loop over
  `workers.concurrency` slots. It recovers `running` records to `failed`
  `worker-lost` at startup, claims only into a free slot, refills a freed slot
  immediately, pauses/resumes claiming, and `stop()` aborts every run and waits for
  every child. `workers.idlePollMs` bounds the idle wait.
- `JobStore.claimNext({ at, totalStages })` is the only claim. It picks the highest
  priority, then oldest, then lowest id among queued records, sets `running`,
  increments `attempts` and writes the initial progress pointer.
- `createWorker({ store, config, log })` returns `run(job, { signal })`. It spawns
  `process.execPath` with the ingest CLI, appends every child line to `worker.log`,
  parses `>>> S<d>-<name>` / `<<< S<d>-<name> done` into 1-based stage progress,
  enforces `limits.maxJobDurationMs` and the durable cancel flag (SIGTERM, then
  SIGKILL after `workers.killGraceMs`) and classifies the exit into one terminal
  record (`succeeded`, `failed` with a reason, or `cancelled`).
- Exit 0 is packaged before the record becomes `succeeded`: `result.zip` holds the
  workdir plus `_pipeline/manifest.json`, and `result-manifest.json` mirrors the
  manifest. The manifest carries `input.format`/`input.detectedBy`, the converter
  provenance read from `conversion/meta.yaml` (`converter: {engine, version}` or
  `null`) and an `assets` summary (`{count, bytes}` over `media/` and
  `images/assets/`); a legacy manifest without them still reads with PDF
  defaults. A packaging failure is `packaging-failed`, never a success.

`tests/fixtures/fake-ingest.mjs` is the scripted ingest CLI used by the worker and
runner tests (stage markers, exit codes, `hold` mode and pid/timestamp markers); no
MinerU or model endpoint is needed.

## Retention

Terminal jobs expire after `limits.retentionMs`. The sweep (`limits.retentionSweepMs`,
one at startup and one per `POST /v1/admin/purge`) deletes the result ZIP, manifest,
worker log, workdir and input, then writes an `expired` tombstone: the record keeps
its `finishedAt` and error, loses its result and is excluded from replay. Active jobs
are never touched, and a failed deletion leaves the record for the next sweep.

The service owns one data root (default `pipeline-data/`): `server.lock` allows a
single writer, `jobs/<jobId>/job.json` is the durable record, and `tmp/` holds
in-flight uploads plus transient batch ZIPs (swept at startup). Tests use temp roots
and port 0; never point them at the real data root.

## Authentication and limits

The default loopback bind runs without auth. A LAN bind requires it:

```bash
# tokens live only in the environment; config.auth.tokens references the names
export PDF_PIPELINE_TOKEN='<long random value>'
# during rotation the previous token is accepted too
export PDF_PIPELINE_TOKEN_PREVIOUS='<old value>'

node packages/kms-ingest/server.mjs serve --host 0.0.0.0 --config lan.json
```

with `lan.json`:

```json
{ "auth": { "required": true } }
```

A non-loopback bind exits 2 when `auth.required` is not true or no token
resolves. Clients send `Authorization: Bearer <token>` or `X-Api-Key: <token>`;
401 carries `WWW-Authenticate: Bearer realm="pdf-pipeline"`, 403 means the token
lacks the route's scope. `config.auth.tokens` entries are `{id, tokenEnv,
scopes}`; `tokenEnv` is `PDF_PIPELINE_TOKEN` or `PDF_PIPELINE_TOKEN_PREVIOUS`,
scopes come from `jobs:read`, `jobs:write`, `queue:admin`. Tokens are compared
as SHA-256 digests in constant time and are redacted from logs.

Admission knobs live in `config.default.json` under `limits`:
`maxUploadBytesByFormat` (one limit per registered format, with `maxUploadBytes`
as the fallback), `maxBatchFiles` (20) and `maxBatchBytes` (512 MiB) for one multipart batch,
`uploadRatePerMinute` (30) and `uploadBurst` (10) for the per-client upload
bucket, `minFreeBytes` for the free-disk floor, `maxQueueDepth` for active jobs
(create and retry). Refusals are `429 rate-limited` (with `Retry-After`), `507
disk-full` and `503 queue-full`; a refused upload leaves no job and no temp
file. `GET /metrics` (scope `jobs:read`) returns the JSON snapshot, and every
request writes one `http.request` access line to the log.

## Configuration

Precedence, lowest to highest:

1. built-in defaults (`config.default.json`)
2. JSON config file (`--config <path>`, or `PDF_PIPELINE_CONFIG` when `--config` is absent)
3. environment variables (`PDF_PIPELINE_HOST`, `PDF_PIPELINE_PORT`,
   `PDF_PIPELINE_DATA_ROOT`, `PDF_PIPELINE_INGEST_CLI`, `PDF_PIPELINE_WORKERS`,
   `PDF_PIPELINE_LOG_LEVEL`, `PDF_PIPELINE_LOG_DIR`, `PDF_PIPELINE_AUTH_REQUIRED`,
   `PDF_PIPELINE_ANALYZED_ROOT`, `PDF_PIPELINE_CONFIG`)
4. CLI flags (`--host`, `--port`, `--data-root`, `--ingest-cli`, `--workers`,
   `--log-level`, `--log-dir`)

Relative config and data paths resolve against the repository root. Invalid
configuration fails fast with `invalid-config` and a dotted field;
`limits.maxUploadBytesByFormat` is validated in its own branch after the deep
merge, so a partial user map merges over the defaults and every registered
format must keep a positive integer limit. `workers.idlePollMs`
(default 1000) is the runner's idle wait; `limits.retentionSweepMs` (default 3600000)
is the retention sweep interval.

```bash
node packages/kms-ingest/server.mjs check-config
```

`check-config` prints the resolved configuration on stdout and the auth
resolution (`required=… tokens=…`) on stderr; it validates the token schema but,
binding nothing, does not enforce the LAN bind rule.

## Deployment

`packages/kms-ingest/deploy/` holds the operator assets: `launchd.plist.tpl`,
`systemd.service.tpl`, `env.example`, the zero-dependency `render.mjs` renderer
(`node packages/kms-ingest/deploy/render.mjs --platform launchd|systemd --out <dir>`)
and `run-pdf-pipeline.sh`, the wrapper that loads the env file and execs the
service. The install, token-rotation, backup, upgrade and troubleshooting
runbook is `docs/handbook/pdf-pipeline-operations.md`.

## Owner doc

The service contract lives in `docs/architecture/pdf-pipeline-service.md`; execution
plans live under `docs/plans/pdf-pipeline-service/`.
