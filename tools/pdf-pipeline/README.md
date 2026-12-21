# pdf-pipeline

Zero-dependency REST service that exposes the ingest pipeline as an asynchronous PDF
processing service on one LAN host. This slice delivers the service skeleton, durable
job intake (configuration loading, the discovery surface, a single-writer job store,
bounded PDF upload, idempotent job creation, listing, reading and queued cancellation)
and the worker-level execution path: claiming a job, running the ingest CLI as a child,
tracking stage progress, enforcing timeout and cancel escalation, classifying the exit
and packaging a successful workdir into a deterministic ZIP with a manifest.

## Quick start

From the repository root (relative paths resolve against the repository root, not the
shell's current directory):

```bash
node tools/pdf-pipeline/server.mjs serve
```

The default bind is `127.0.0.1:8130` and the default data root is `pipeline-data/`
(gitignored). Package scripts from `tools/pdf-pipeline/`: `npm start`, `npm run check`,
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
# upload a PDF as a raw body
curl -X POST --data-binary @manual.pdf \
  -H 'Content-Type: application/pdf' -H 'X-Filename: manual.pdf' \
  http://127.0.0.1:8130/v1/jobs

# list, page and filter
curl 'http://127.0.0.1:8130/v1/jobs?limit=20&status=queued'
curl 'http://127.0.0.1:8130/v1/jobs?cursor=<nextCursor>'

# read one job
curl http://127.0.0.1:8130/v1/jobs/<jobId>

# cancel a queued job
curl -X DELETE http://127.0.0.1:8130/v1/jobs/<jobId>
```

`POST /v1/jobs` returns `202` with `Location: /v1/jobs/<jobId>` for a new job, or
`200` with `Idempotent-Replayed: true` when an idempotency key or identical content
replays an existing job. Long-poll `wait`, worker logs, result files and ZIP download
are later work items and are not served by this package yet.

## Worker execution and packaging

The execution path is library-level for now; the runner and the HTTP delivery routes
are the next work item:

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
  manifest. A packaging failure is `packaging-failed`, never a success.

`tests/fixtures/fake-ingest.mjs` is the scripted ingest CLI used by the worker tests;
no MinerU or model endpoint is needed.

The service owns one data root (default `pipeline-data/`): `server.lock` allows a
single writer, `jobs/<jobId>/job.json` is the durable record, and `tmp/` holds
in-flight uploads. Tests use temp roots and port 0; never point them at the real
data root.

## Configuration

Precedence, lowest to highest:

1. built-in defaults (`config.default.json`)
2. JSON config file (`--config <path>`)
3. environment variables (`PDF_PIPELINE_HOST`, `PDF_PIPELINE_PORT`,
   `PDF_PIPELINE_DATA_ROOT`, `PDF_PIPELINE_INGEST_CLI`, `PDF_PIPELINE_WORKERS`,
   `PDF_PIPELINE_LOG_LEVEL`, `PDF_PIPELINE_LOG_DIR`)
4. CLI flags (`--host`, `--port`, `--data-root`, `--ingest-cli`, `--workers`,
   `--log-level`, `--log-dir`)

Relative config and data paths resolve against the repository root. Invalid
configuration fails fast with `invalid-config` and a dotted field.

```bash
node tools/pdf-pipeline/server.mjs check-config
```

## Owner doc

The service contract lives in `docs/architecture/pdf-pipeline-service.md`; execution
plans live under `docs/plans/pdf-pipeline-service/`.
