---
status: active
mission: pdf-pipeline-service
work-item: M3-WI8
verify: [test, doc-hygiene]
---

# 2026-12-22-0730-wi8-batch-intake-plan M3-WI8 Batch intake and grouped results

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M3-WI8
> Related: `docs/architecture/pdf-pipeline-service.md` (§REST Contract, §Job Model, §Storage Layout), `docs/plans/pdf-pipeline-service/2026-12-22-0300-wi4-runner-delivery-management-plan.md` (ZIP and delivery)

## Current Baseline

- Intake accepts one raw `application/pdf` body per job; the record has one `input`, one `options.target`, and one workdir. `until`/`profile`/`target`/`priority` already exist per job.
- The ZIP writer takes one root plus `extraEntries`; the packager produces one workdir ZIP and manifest.
- There is no multipart parser, no batch identity and no aggregate view.
- A batch is deliberately modelled as grouped ordinary jobs, not a new job kind: each file keeps its own queue slot, timeout, cancel, retry and workdir, so per-input failure isolation falls out of the existing worker instead of a second execution path.

## Goals

- Accept `multipart/form-data` with several PDF parts and create one grouped job per part in a single atomic store operation.
- Give the group an identity (`batchId`) and derive its aggregate state, wait and ZIP from the child jobs.
- Keep the single-job contract unchanged: `batchId` is an optional additive record field, and single-file uploads behave exactly as before.
- Offer agent-facing batch verbs in the client and the discovery documents.

## Non-Goals

- No webhooks/events (M3-WI9), no publication (M3-WI10).
- No parallel execution of a batch's children beyond the normal worker pool; a batch is not a priority boost.
- No persistent batch artifact or batch directory: the aggregate result is derived and transient.
- No resumable/streamed multipart beyond the bounded parser in this plan.

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. Node ESM streams, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies; tests use temp roots, port 0, the fake ingest CLI and per-test `{timeout: 20000}`.
- New validated config keys: `limits.maxBatchFiles: 20`, `limits.maxBatchBytes: 536870912` (in `LIMIT_KEYS`).
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the batch modules/routes/tests and the additive `batchId` field; single-file jobs are unaffected.

## Phase 1 — Multipart parser and atomic batch creation

Targets: `tools/pdf-pipeline/src/multipart.mjs`, `tools/pdf-pipeline/src/upload.mjs`, `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/multipart.test.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Add `src/multipart.mjs`: `parseMultipart(req, {boundary, tmpDir, maxFiles, maxFileBytes, maxTotalBytes})` → `{files:[{path,size,sha256,filename,contentType}], totalBytes}`.
  - Content type `multipart/form-data` (case-insensitive) with a boundary matching `^[0-9A-Za-z'()+_,\-./:=? ]{1,70}$` that does not end in a space (quoted or bare); anything else is `invalid-content-type` 415.
  - Streaming state machine over `req.iterator({destroyOnReturn:false})` with a tail buffer of at least `boundary.length + 8` bytes (enough for `\r\n--<boundary>` plus `--` and CRLF): skip the preamble to the first delimiter, then for each part parse a header block capped at 16 KiB (strict CRLF; a bare LF is `bad-request`), `Content-Disposition` with `name` and `filename`/`filename*` (RFC 5987 UTF-8; `filename*` wins; a decode failure is 400), and an optional `Content-Type`; stream the part body to a unique temp file until the next delimiter (the `--` close delimiter ends the body and the epilogue is ignored).
  - Only `name="file"` parts carrying a filename are accepted (otherwise 400 `invalid-parameter {field:'parts', index}`); each filename passes through `sanitizeFilename`; at most `maxFiles` (400 `invalid-parameter {field:'files', allowed: maxFiles}`); per-file `limits.maxUploadBytes` and total `limits.maxBatchBytes` (413 with `{field:'files', index}`); `%PDF-` is sniffed across chunk boundaries (400 `invalid-pdf` index); a zero-byte part is 400 `upload-empty` index; zero parts is 400 `upload-empty`.
  - On any error, client abort or unterminated body: for the current part destroy its write stream and await its `close`, await the request iterator's return (the request is destroyed only after the response is deliverable), then unlink ALL temp files. On a successful parse the files are the caller's; on replay the jobs service unlinks every staged file it did not move.
  - Decision: `multipartBoundary(rawHeader)` in `src/multipart.mjs` is the one extractor/validator (415 before any body byte); `parseMultipart` keeps a defensive `TypeError` for an invalid boundary. Part/file indices are 0-based; per-file errors carry `{field:'files', index}` and a zero-part body carries `{field:'file'}`.
- [x] Add `batchId: string|null` and `batchSize: int>=2|null` to the record (format `bat_<14-digit UTC timestamp>_<8 lowercase hex>`, regex `^bat_\d{14}_[a-f0-9]{8}$`; both default null, both immutable, both validated: `batchSize` non-null iff `batchId` non-null). A MISSING field on an existing on-disk record reads as null (no schemaVersion bump, no old record becomes corrupt). `toJobResource` always emits both fields (null for single jobs), and the exact-field-set and `JOB_RESOURCE_KEYS` assertions in `tests/store.test.mjs` and `tests/jobs-api.test.mjs` are updated in the same change (both files are Targets). `IMMUTABLE_FIELDS` in the store gains both.
- [x] Store: `createBatch({records, stagedInputs, maxActive, idempotencyKeyHash})` under the existing mutex:
  - Replay first: find any non-expired child with the explicit key, group its siblings by `batchId`, and if the group has exactly `batchSize` children return `{records: <clones>, replayed:true}`; an incomplete or partially expired group throws `IncompleteBatchError` (409 `conflict {reason:'incomplete-batch'}`) instead of pretending the group is complete.
  - Capacity: `assertQueueCapacity(active + records.length, maxActive)` (the N being created count, not just one).
  - Create each child with the same primitive (mkdir, input dir, move, record, index.set), tracking created directories and index entries; on ANY failure remove the created directories, delete the added index entries, leave not-yet-moved staged files to the caller (it unlinks them), and rethrow.
  - The service generates one `batchId`/`batchSize` with one `now()` read for all children. `list({batchId})` gains an optional filter and `batchSummary(batchId)` returns the children sorted by `createdAt,id`.
- [x] Decision: batch children share the job-level options (`until`/`profile`/`priority`); per-child `target`/`filename` are refused because each child derives its target from its own filename and a batch is one submission intent. Alternatives: per-part option fields in multipart (rejected: more parser surface and ambiguous identity). Residual risk: a mixed-stage submission needs separate batches. Registered in Deferred.
- [x] Jobs service: `POST /v1/jobs` with `multipart/form-data`:
  - N >= 2 parts create a batch: options are validated once and apply to every child (`until`/`priority`/`profile`); `target` or `filename` with more than one part is 400 `invalid-parameter`; each child target is the normalized stem of its own filename; `Idempotency-Key` is optional; response 202 (or 200 replay) `{batch:{id, jobIds, createdAt, batchSize}, jobs:[<job resource>]}` with `Location: /v1/batches/{id}`.
  - N = 1 part is a normal single job with `batchId:null` (the existing contract).
  - Raw `application/pdf` intake is unchanged.
  - Replay isolation: a single/raw explicit-key replay AND content dedupe only match children with `batchId === null`; a batch key that matches a single job is 409 `conflict {reason:'key-used-by-single-job'}`; a multi-file upload without a key creates a duplicate batch by design (documented in the owner doc).
  - Decision: the create and replay responses both order `batch.jobIds`/`jobs` by `(createdAt, id)`, so an idempotent replay returns the same sequence as the original response.
- [x] Proof: `tests/multipart.test.mjs` covers two/three parts, quoted and RFC 5987 filenames with `filename*` precedence and a decode failure, chunk boundaries splitting the boundary token, a part with parameters, preamble/epilogue, CRLF handling and a bare-LF 400, an oversized header block, too many parts, per-file/total oversize with index, empty part, bad magic, missing/invalid boundary, unterminated body, client abort, and "no temp file remains" after every failure.
- [x] Proof: `tests/jobs-api.test.mjs` adds: two-part upload → 202 with two job ids sharing one `batchId`/`batchSize:2` and two job records (workdirs are asserted only after execution); explicit key replay → 200 same batch, no new jobs; a concurrent identical multi-part upload (`Promise.all`) → one batch and exactly two jobs; a partial group (one child expired or one child deleted) → 409 conflict on replay; `target`/`filename` with two parts → 400; queue cap with N parts → 503 and zero jobs created; a mid-batch store failure (pre-create the second child's directory so the create hits `JobConflictError`) removes the first child's directory, leaves the pre-created directory untouched, and adds zero index entries; a batch child can be cancelled and retried through the normal routes; single-part multipart is a plain job with `batchId:null`; an old record without the field reads `batchId:null`; single/raw key isolation and the batch-key-matches-single 409 case; raw PDF upload unchanged.
- [x] Proof: `node --test tools/pdf-pipeline/tests/multipart.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] Under concurrent writers a multi-file upload becomes one complete group or nothing; a crash between child writes may leave a partial group, which is never reported as complete (replay refuses it) and is documented as at-least-once intake.
- [x] Per-child jobs remain ordinary jobs (same worker, cancel, retry, timeout).
- [x] Malformed multipart never leaves a temp file.

## Phase 2 — Aggregate view, wait and grouped ZIP

Targets: `tools/pdf-pipeline/src/batches.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/zip.mjs`, `tools/pdf-pipeline/src/envelope.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/tests/batches.test.mjs`, `tools/pdf-pipeline/tests/zip.test.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`, `tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs`

- [x] Add `src/batches.mjs`: `aggregateBatch(children)` → `{id, status, counts, jobs, createdAt, updatedAt, expiresAt}`.
  - Status is a first-match decision table over `n`, `active = queued+running`, `succeeded`, `failed`, `cancelled`, `expired`, `terminal = succeeded+failed+cancelled+expired`:
    0. `n === 0` → the route answers 404 `not-found`.
    1. `expired === n` → `expired`.
    2. `active > 0` → `queued` when every active child is `queued` AND `terminal === 0`, else `running`.
    3. `succeeded === n` → `succeeded`.
    4. `cancelled === n` → `cancelled`.
    5. `succeeded > 0` → `partial`.
    6. otherwise → `failed`.
    This covers every combination (mixed queued/running/terminal, expired mixed with others) by construction.
  - `counts` always carries all six state integers plus `total`; `jobs` = `[{id, target, status, errorReason|null}]` in `createdAt,id` order; `errorReason` is the first non-null child `error.reason` in that order; `id` is `children[0].batchId` (assert all equal); `createdAt` = min, `updatedAt` = max, `expiresAt` = max of the children.
  - Completeness: `aggregateBatch` requires every child to share one `batchId` and the count to equal every child's `batchSize`; otherwise it throws `IncompleteBatchError`, which the three batch routes map to 409 `conflict {reason:'incomplete-batch', expected, actual}` (a crash artifact is never presented as a normal batch).
  - Decision: the aggregate also carries a top-level `errorReason` (the first non-null child `error.reason` in `(createdAt, id)` order) in addition to each `jobs` entry's own `errorReason`; the shape line is read as the required minimum, not an exhaustive key set.
- [x] Routes (each registry entry complete with `operationId`, summary, tags, `query` allow-list and exact responses):
  - `GET /v1/batches/{id}` scope `jobs:read`, operationId `getBatch`, query `[]` → 200 `{batch}`; 400 `invalid-parameter {field:'id'}`; 404 `not-found`.
  - `GET /v1/batches/{id}/wait` scope `jobs:read`, operationId `waitBatch`, query `timeout` (1..120, default 30) → 200 `{batch, timedOut}` (same bounded polling contract as the job wait, resolving when every child is terminal or the timeout fires); 400; 404.
  - `GET /v1/batches/{id}/result` scope `jobs:read`, operationId `getBatchResult`, query `[]` → 200 `application/zip` with `Content-Disposition: attachment; filename="batch-<id8>.zip"` (`id8` = last 8 hex of the batch id), `Content-Length`, `X-Content-Sha256` of the built file, and a HEAD path with headers only; 400; 404; 409 `result-unavailable {status}` unless every child is terminal; 409 `conflict {reason:'incomplete-batch'}` for an incomplete group.
- [x] Extend `src/zip.mjs`: `writeZip({root = null, roots = null, ...})` requires EXACTLY one of `root`/`roots` (both or neither → `TypeError`). Each `roots` entry is `{prefix, root}` where `prefix` matches `^[A-Za-z0-9._-]+(/[A-Za-z0-9._-]+)*/$` (non-empty, trailing slash, no `..`, no leading slash) and `root` is a real directory. Archive paths are `prefix + relativePath`; `exclude` matches the final prefixed archive path; duplicate archive paths across roots → `ZipPathError`. The manifest enters through `extraEntries`. Covered directly in `tests/zip.test.mjs`.
- [x] Grouped ZIP layout: `jobs/<target>-<id8>/...` per succeeded child, `_pipeline/batch-manifest.json` = `{schemaVersion:1, batchId, createdAt, finishedAt, inputs:[{jobId, target, status, errorReason, files:[{path,size,sha256}]}] in aggregate order, totals:{jobs:n, succeeded:count(succeeded), failed:n - succeeded (every non-succeeded terminal child), files:sum(files.length over succeeded), bytes:sum(size over succeeded files)}}`. A vanished workdir appears as `status:'expired'` with `files: []` and counts in `totals.failed` (it is not succeeded).
  - Decision: manifest `finishedAt` is `max(child.finishedAt)` over the terminal children (a real finish time), never `aggregate.updatedAt`: retention rewrites `updatedAt` on expiry while `finishedAt` keeps the instant the run ended. Pinned by a jobs-api test with one expired child; the owner doc states it.
- [x] Batch result lifecycle: build into `tmp/batch-<id>-<random>.zip` under a per-batch promise mutex (`Map<batchId, Promise>`, entry deleted in `finally`). A build failure unlinks the temp file in `finally` and returns 500. On success, `sendFile` gains an `onDone` option invoked on response finish, close and error, which unlinks the temp file; HEAD still builds the ZIP (it needs `Content-Length`) and unlinks after the headers. A child whose workdir vanished between the terminal check and the read (retention race) appears in the manifest as `expired` with no files instead of a 500; if every child vanished the ZIP contains only the manifest. `JobStore.open` sweeps `tmp/` at startup (the single-writer lock guarantees no other writer), so a crash cannot leave a hidden artifact forever.
  - Decision: `sendFile` runs `onDone` on a pre-header stat failure too, so a failed delivery cannot leak the transient ZIP. The manifest `finishedAt` is the latest child `finishedAt`, and the grouped result is downloadable for every terminal aggregate (partial/failed included), not only `succeeded`.
- [x] Decision: no persistent batch artifact. The ZIP is derived on demand and removed after the response; the children remain the only durable state, so retention needs no batch lifecycle. Residual cost: a repeated download rebuilds the archive (documented).
- [x] Proof: `tests/batches.test.mjs` covers every status branch (not-found at the route, expired, queued, running, succeeded, cancelled, partial, failed), counts, timestamps, and manifest totals.
- [x] Proof: `tests/jobs-api.test.mjs` adds: two-part batch, wait until terminal, both succeeded → `succeeded` and ZIP with two prefixes and a manifest (workdirs asserted only after terminal); one succeeded + one failed (the fake CLI gains `FAKE_INGEST_FAIL_NAME=<filename>` to fail exactly that child with exit 3) → `partial`, ZIP contains the succeeded files and the failed manifest entry; wait returns on terminal and on timeout; result 409 while a child runs; unknown/invalid batch id; an incomplete group (a child removed) → 409 incomplete-batch; temp ZIP removed after download and after an aborted request.
- [x] Proof: `tests/store.test.mjs` seeds `tmp/upload-x.pdf` and `tmp/batch-y.zip`, calls `JobStore.open`, and asserts both are gone and the sweep count is logged (the single-writer lock means no other writer exists at open).
- [x] Proof: `node --test tools/pdf-pipeline/tests/batches.test.mjs tools/pdf-pipeline/tests/zip.test.mjs tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] One group view summarizes per-file outcomes without a second status ledger.
- [x] A grouped ZIP is available only after every child is terminal and never persists as a hidden artifact.

## Phase 3 — Client verbs and discovery

Targets: `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/openapi.mjs`, `tools/pdf-pipeline/src/capabilities.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`, `tools/pdf-pipeline/tests/discovery.test.mjs`

- [x] Client: `upload <file>...`: one file sends raw `application/pdf` (unchanged), two or more send multipart with repeated `file` parts (boundary `----pdf-pipeline-<random>`, each part `Content-Disposition: form-data; name="file"; filename="<sanitized>"`, `Content-Type: application/pdf`, bytes, CRLF). `upload --wait` waits on the job (one file) or the batch (two or more); `upload --wait --download <path>` downloads `/result` or `/v1/batches/{id}/result` accordingly. New verbs: `batch status <id>`, `batch wait <id>`, `batch download <id> --out <path>` (atomic write). `--json` payloads: upload = the server envelope verbatim; batch status/wait = the envelope; batch download = `{path,bytes,sha256}`; the chained batch form = `{batch: <final aggregate>, download: {path,bytes,sha256}|null}`.
- [x] Registry/OpenAPI: the POST route declares `requestSchemas` per content type (`application/pdf` → `{type:'string', format:'binary'}`; `multipart/form-data` → `{type:'object', properties:{file:{type:'array', items:{type:'string', format:'binary'}}}}`) and `openapi.mjs` consumes that map (the field name is `file` everywhere: parser, client, tests, OpenAPI). The three batch routes carry their 2xx/4xx responses. `capabilities.limits` gains `maxBatchFiles` and `maxBatchBytes`, and `tests/discovery.test.mjs` asserts them.
- [x] Proof: `tests/client.test.mjs` adds stub-fetch cases for multi-file upload (the multipart body carries both filenames and both PDF byte sequences, and the boundary matches the header), the one-file raw path, batch status/wait/download JSON payloads, the chained batch upload --wait --download, and a usage error for zero files; the existing single-file cases stay green.
- [x] Proof: `tests/discovery.test.mjs` asserts `maxBatchFiles`/`maxBatchBytes` in capabilities and the three batch operations plus the multipart request content type in OpenAPI.
- [x] Proof: `node --test tools/pdf-pipeline/tests/client.test.mjs` exits 0.

Exit Criteria:

- [x] An agent can submit, wait for and download a batch with the same client.
- [x] Discovery documents the multipart intake and the batch routes from the registry.

## Phase 4 — Documentation and full-suite verification

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`, `docs/roadmaps/pdf-pipeline-service-roadmap.md`

- [x] Refine the pending roadmap WI8 line to "batch intake creating grouped child jobs with an aggregate view and transient grouped ZIP" (a pending-item scope refinement; the WI8 checkbox itself is ticked by the coordinator after audit).
- [x] Update the owner doc in place: multipart and batch semantics, `batchId` record field, batch status aggregation, grouped ZIP/manifest, transient result, limits and routes (no history narration).
- [x] Add batch rows to `docs/context/codebase-map.md`; update `tools/pdf-pipeline/README.md` with a batch example; append a WI8 entry to the top of `docs/logs/2026/12-22.md`.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.
- [x] Proof (live, manual, exact commands):

  ```bash
  set -euo pipefail
  rm -rf _tmp/wi8-live
  mkdir -p _tmp/wi8-live
  printf '%s\n' '{"limits":{"minFreeBytes":1}}' > _tmp/wi8-live/config.json
  for name in a b; do
    node --input-type=module -e "import {buildPdf} from './tools/ingest-pipeline/tests/helpers/build-pdf.mjs'; import {writeFileSync} from 'node:fs'; writeFileSync('_tmp/wi8-live/$name.pdf', buildPdf({pages:[{text:'Chapter One\nHello $name'}], outline:[{title:'Chapter One',page:1,depth:0}]}))"
  done
  printf 'not a pdf\n' > _tmp/wi8-live/bad.pdf
  node tools/pdf-pipeline/server.mjs serve --port 0 --data-root _tmp/wi8-live/data --config _tmp/wi8-live/config.json 2>_tmp/wi8-live/server.log &
  SERVER_PID=$!
  trap 'kill -TERM "$SERVER_PID" 2>/dev/null || true' EXIT
  PORT=""
  for _ in $(seq 1 100); do
    PORT=$(grep -o '"port":[0-9]*' _tmp/wi8-live/server.log 2>/dev/null | head -1 | cut -d: -f2 || true)
    [ -n "$PORT" ] && break
    sleep 0.1
  done
  [ -n "$PORT" ] || { cat _tmp/wi8-live/server.log; exit 1; }
  BASE="http://127.0.0.1:$PORT"
  BATCH=$(curl -fsS -X POST "$BASE/v1/jobs?until=S0" -F "file=@_tmp/wi8-live/a.pdf;type=application/pdf" -F "file=@_tmp/wi8-live/b.pdf;type=application/pdf")
  BID=$(printf '%s' "$BATCH" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.batch.id))")
  [ -n "$BID" ] || { printf '%s\n' "$BATCH"; exit 1; }
  STATUS=queued
  for _ in $(seq 1 120); do
    AGG=$(curl -fsS "$BASE/v1/batches/$BID")
    STATUS=$(printf '%s' "$AGG" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.batch.status))")
    case "$STATUS" in succeeded|failed|partial|cancelled|expired) break;; esac
    sleep 1
  done
  [ "$STATUS" = succeeded ] || { printf '%s\n' "$AGG"; exit 1; }
  curl -fsS -D _tmp/wi8-live/batch.headers -o _tmp/wi8-live/batch.zip "$BASE/v1/batches/$BID/result"
  grep -i '^content-length:\|^x-content-sha256:\|^content-disposition:' _tmp/wi8-live/batch.headers
  unzip -t _tmp/wi8-live/batch.zip
  unzip -l _tmp/wi8-live/batch.zip
  BEFORE=$(curl -fsS "$BASE/v1/jobs" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.total))")
  BAD=$(curl -s -o _tmp/wi8-live/bad.json -w '%{http_code}' -X POST "$BASE/v1/jobs?until=S0" -F "file=@_tmp/wi8-live/a.pdf;type=application/pdf" -F "file=@_tmp/wi8-live/bad.pdf;type=application/pdf")
  if [ "$BAD" != 400 ] || ! grep -q 'invalid-pdf' _tmp/wi8-live/bad.json; then cat _tmp/wi8-live/bad.json; exit 1; fi
  AFTER=$(curl -fsS "$BASE/v1/jobs" | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.total))")
  [ "$BEFORE" = "$AFTER" ]
  kill -TERM "$SERVER_PID"; wait "$SERVER_PID"; trap - EXIT
  ```

  Record the batch id, child ids, ZIP entry count, `X-Content-Sha256`, the manifest totals and the rejected bad-PDF status/error code in Verification.

Exit Criteria:

- [x] Owner doc, codebase map, README and log match the delivered behavior.
- [x] Full suite, doc hygiene and one live multipart batch round trip are green.

## Execution

- Executor: pdf-wi8-executor

## Draft Review Record

- dispatch review #review-pdf-wi8-20261222-1-9c3e7b51 to pdf-wi8-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi8-20261222-1-9c3e7b51
  - Blocking (atomicity claim): `createBatch` under the mutex is atomic only against concurrent in-process writers; each child is still its own directory plus `job.json` rename (`store.mjs:488-508`), so a crash between children leaves a partial group, and a retry with the same Idempotency-Key replays that partial group as complete. Required fix: state the crash window, correct the exit criterion "one durable group or nothing at all", and pin replay completeness (a batch intent/commit marker or an explicit at-least-once rule).
  - Blocking (createBatch contract): the return value (`{records, replayed}`?), replay selection when the matched child is expired or has `batchId:null`, index rollback (`findOrCreate` sets `index.set` per child, `store.mjs:507`), cleanup of staged inputs not yet moved (`moveStagedInput`, `store.mjs:172-186`), unlink on replay, one clock read for all children, batch-id generation, and `batchId` in `IMMUTABLE_FIELDS` (`store.mjs:102-111`) are unpinned; `assertQueueCapacity` still refuses only at `active >= maxActive` (`store.mjs:348-355`) and must take the N being created. Required fix: pin the full signature/return/error/rollback semantics including index and staged-file rollback.
  - Blocking (record compatibility): adding `batchId` to `createJobRecord` breaks the exact field-set test at `tests/store.test.mjs:289-312`, which is not a Phase 1 target; and requiring `batchId` in `validateJobRecord` would mark every existing on-disk `job.json` corrupt at store open. Required fix: treat a missing field as null, add `tests/store.test.mjs` to the targets, and pin whether `toJobResource` always emits `batchId` (update `JOB_RESOURCE_KEYS`, `jobs-api.test.mjs:199-217`) or only for batch children.
  - Blocking (multipart boundary/headers): only `boundary=<1..70 chars>` is pinned, so the allowed boundary charset and quoting rules are undefined (a boundary containing CR/LF or a quote breaks the state machine); "boundary-length tail buffer" cannot detect `\r\n--<boundary>` plus the optional `--` and trailing CRLF; header-block size/part-count caps, preamble/epilogue handling, bare-LF handling and the zero-part case are unpinned. Required fix: pin an RFC-safe boundary regex (reject otherwise 415), a tail of at least boundary.length + 6, a header-block cap, close-delimiter/epilogue rules and the zero-part error, with matching `multipart.test.mjs` cases.
  - Blocking (multipart filename/limits/cleanup): the part filename is never said to pass through `sanitizeFilename` (`upload.mjs:39-51`); a filename with a separator or without `.pdf` reaches `createJobRecord`/`validateJobRecord` (`job.mjs:325-335`) and surfaces as an unhandled 500 because `jobs.mjs` `translate` has no `InvalidJobRecordError` mapping. `filename*` precedence and decode-failure behavior, the per-file limit source (only `maxBatchFiles`/`maxBatchBytes` are new keys), the maxFiles refusal code, and destroy-and-wait-before-unlink (`upload.mjs:58-69`) are also unpinned. Required fix: pin sanitization, `filename*` over `filename`, limit sources and codes, and reuse the `req.iterator({destroyOnReturn:false})` pattern (`upload.mjs:71-78`) so a 4xx is still deliverable.
  - Blocking (multipart schema vs parser): the parser accepts only `name="file"`, but the planned OpenAPI schema says `properties.files`; `requestSchema` (`openapi.mjs:95-100`) also has no per-content-type override, so the stated multipart schema has no pinned mechanism. Required fix: use one field name in parser, client, tests and OpenAPI, and pin how the route declares the multipart schema.
  - Blocking (batch route contracts): the three new routes pin neither scope, operationId, summary, query/header allow-lists, success body, nor headers: `GET /v1/batches/{id}` (`{batch}`?), `wait` (`{batch,timedOut}`?), and `result` (Content-Type, Content-Disposition filename, X-Content-Sha256, HEAD behavior, temp-file cleanup when the build fails). Required fix: write each entry like the existing registry entries (`routes.mjs:280-329`) with exact 2xx/4xx responses and error codes.
  - Blocking (client payloads): `upload <file>...` does not say when it sends raw `application/pdf` (one file) versus multipart, how the multipart body is built, or what `--wait`/`--download` mean for a multi-file batch; `batch status` and `batch wait --json` payloads are not pinned. Required fix: pin the file-count rule, the multipart builder, the batch wait/download chain (or refuse it with a usage error) and every `--json` payload.
  - Blocking (aggregation table): "queued if none started else running" is ambiguous for mixed queued/running/failed children; expired mixed with active or succeeded children is not covered beyond "all expired"; the aggregate `id` source, whether counts always carry all six states, `errorReason` derivation, and the manifest `totals.failed`/`bytes` definitions are unpinned. Required fix: replace the prose with an exhaustive decision table over active/terminal/expired combinations and pin every field.
  - Blocking (ZIP multi-root): `writeZip({roots = [{prefix, root}], ...})` as written always defines roots, so mutual exclusion with `root` is undefined; prefix normalization/rejection, `exclude` semantics against prefixed or unprefixed paths, duplicate-path collision handling, batch-manifest staging through `extraEntries`, and `tests/zip.test.mjs` coverage are missing. Required fix: default `roots` to null, require exactly one of root/roots, validate prefixes, pin exclude semantics and add direct zip tests.
  - Blocking (batch result lifecycle): cleanup is unpinned when the ZIP build itself fails (before `sendFile`), for HEAD, or on stream error; the per-batch mutex has no pinned lifetime/cleanup; a succeeded child can expire between the terminal check and the workdir read (retention deletes `work/` and manifests); and "never persists as a hidden artifact" is false after a crash because `tmp/` has no startup sweep (`store.mjs:244-249`). Required fix: pin try/finally cleanup on every path, the mutex lifetime, expired-child handling, and either a startup sweep of `tmp/` or a narrowed claim.
  - Blocking (WI8 scope): the roadmap deliverable still says "multipart batch intake with `inputs[]`" and "per-job `until`/`profile`/`target`/`priority`"; the plan refuses per-child `target`/`filename` and applies shared options to every child, and Phase 4's refinement narrows the roadmap line without a Decision or Deferred entry recording that narrowing. Required fix: implement per-child options or record the decision (choice, alternatives, residual risk) plus a `## Deferred But Adjudicated` entry, and refine the roadmap line to the delivered scope in the same change.
  - Blocking (discovery limits): `capabilities.limits` is a hand-maintained list (`capabilities.mjs:39-45`); the plan adds `maxBatchFiles`/`maxBatchBytes` to config but not capabilities, and Phase 3 targets neither `capabilities.mjs` nor `tests/discovery.test.mjs`, so agents cannot discover the batch limits. Required fix: add both limits to capabilities and a discovery assertion, or state why they are not discoverable.
  - Blocking (proofs): no proof covers the exit criterion "same worker, cancel, retry, timeout" for a batch child, a concurrent identical multi-part upload (one batch, no duplicate jobs), a partially expired batch, or a reproducible store-failure injection for the mid-batch rollback test; the live probe is not exact (no service start, no PDF generation command although `tools/ingest-pipeline/tests/helpers/build-pdf.mjs` exists, no `--until S0`, no definition of the "bad PDF", no client commands). Required fix: add those cases with the existing harness (temp root, port 0, fake CLI) and write the live probe as exact commands with expected assertions.
  - Blocking (idempotency semantics): the plan does not say what a single-part or raw upload does when its Idempotency-Key or content key matches a batch child (it would return a job with a non-null `batchId`, contradicting "a single-part multipart request is a normal single job (no batchId)"), what a batch replay returns when some children have expired, or that a repeated multi-file upload without a key creates a duplicate batch by design. Required fix: pin replay selection for both intake forms and document the no-key duplicate risk in the owner doc.
  - Non-blocking: Task Route says "implementation-only change" while the plan adds routes and a record field; classify it as an app-layer/contract change or justify the type.

- dispatch review #review-pdf-wi8-20261222-2-b7f2e4a9 to pdf-wi8-reviewer
- 2026-12-22：iteration 2，共识 reject #review-pdf-wi8-20261222-2-b7f2e4a9
  - Blocking (live probe): Phase 4 still says only "two generated outline PDFs uploaded as one multipart batch over the running service ..." with no service start, no PDF generation command (`tools/ingest-pipeline/tests/helpers/build-pdf.mjs` exists), no `--until S0`, no definition of the "bad PDF", and no client commands, so a cold session cannot run it. Required fix: write the exact command sequence (temp data root, port, token, service start, PDF generation, client upload/wait/download, `unzip -t`, and the failing-PDF batch) with expected assertions.
  - Blocking (Phase 2 proofs not runnable): "two-part upload → 202 ... and two workdirs" asserts workdirs that do not exist at intake (the worker creates `<jobDir>/work`, `worker.mjs:79,112`); "one succeeded + one failed → partial" has no per-job failure trigger (the fake CLI's mode is process-wide env `FAKE_INGEST_MODE`, and the fixture is not a Phase 2 target); and "mid-batch store failure ... leaves zero job directories" contradicts the chosen injection (pre-creating the second child's directory means that directory exists). Required fix: assert two job/input directories at 202 (or start the runner), add a per-job failure trigger to the fixture and target it, and assert "first child rolled back, pre-existing second directory untouched".
  - Blocking (startup tmp sweep target): the Phase 2 lifecycle adds `JobStore.open` sweeping `tmp/`, but Phase 2 Targets list neither `src/store.mjs` nor `tests/store.test.mjs`, and no proof tests the sweep. Required fix: add both targets and a test (stale file removed at open, file created after open kept).
  - Blocking (multipart cleanup): awaiting the request iterator's return (line 57) does not close the per-part write streams; `upload.mjs:58-69` documents that a destroyed stream may still create the file after `destroy()`, so unlink must follow an awaited stream `close`. Also `createBatch`'s replay path moves nothing and does not say the caller unlinks all N staged inputs. Required fix: pin destroy-and-await-close before unlink for every part stream and staged-input unlink on replay.
  - Blocking (replay isolation): line 69 isolates only explicit-key replay. A single/raw upload without a key still uses content dedupe, which can match a batch child and return a job with non-null `batchId`/`batchSize`, contradicting "N = 1 part is a normal single job with batchId:null" and the unchanged single-file contract. Required fix: apply the batchId-null filter to content-key replay too (or document the returned batch child and update the contract).
  - Blocking (manifest totals / aggregate completeness): `totals.failed` and `totals.bytes` in the grouped manifest are never defined (does failed include cancelled/expired?), so the "manifest totals" proof cannot assert values; and `aggregateBatch` exposes no `batchSize`/completeness field, so a crash-partial group with a terminal remaining child aggregates as succeeded even though the exit criterion says it is never reported complete. Required fix: define every total and include batchSize/complete in the aggregate (or scope the exit criterion to replay only).
  - Non-blocking: the Phase 2 proof command omits `tests/zip.test.mjs` even though direct zip tests are part of the phase.
  - Non-blocking: `batch-<id8>.zip` does not define id8 for a batch id (`bat_<timestamp>_<8hex>`).
  - Non-blocking: Phase 4's owner-doc item names only `batchId`; Goals and Rollback still say `batchId` singular although `batchSize` is now a second always-emitted field.
  - Non-blocking: the Deferred per-child options entry says Successor Required: yes, but no successor work item is added or split on the roadmap.

- dispatch review #review-pdf-wi8-20261222-3-4d8a1f76 to pdf-wi8-reviewer
- 2026-12-22：iteration 3，共识 pass #review-pdf-wi8-20261222-3-4d8a1f76
  - Residual (Phase 1 proof): the jobs-api proof still asserts "two workdirs" immediately after a 202; at intake only `<jobDir>/input/` exists and `work/` appears after the worker runs (`worker.mjs:79,112`). Assert two job/input directories, or start the runner and wait for terminal before asserting workdirs.
  - Residual (live probe): `[ "$BAD" = 400 ] && grep -q ...` does not fail the script when the first test is false under `set -e` (verified), so split it into two lines or use `if`; also `rm -rf _tmp/wi8-live` first so a stale `server.lock` cannot break the run.
  - Residual (parser interface): `parseMultipart(req, {boundary, ...})` takes an extracted boundary while the contract also validates the raw `multipart/form-data` header; pin the helper that extracts/validates it and where the 415 is raised.
  - Residual (replay ordering): the replay sentence can be read as "exactly batchSize → return" before the partially-expired check; write the condition as `count === batchSize && every child non-expired`.
  - Residual (route contracts): the three batch entries do not declare the 409 `conflict` (incomplete-batch) response that the aggregate bullet says they map.
  - Residual (naming): `batch-<id8>.zip` never defines id8 for a batch id; use the last 8 hex of `bat_..._<8hex>` (or the full id).
  - Residual (proof commands): the Phase 2 proof command omits `tests/zip.test.mjs` and `tests/store.test.mjs`, which carry part of the phase's proof.
  - Residual (docs/totals): manifest totals count `succeeded` from the child record while a vanished workdir is presented as `expired`; state which status the totals use, add `batchSize` to Phase 4's owner-doc item, and drop the singular `batchId` wording in Goals/Rollback.

## Verification

- payload 3eb414c75b29efe644934c0c3623b976f23a1c56268fd99cb62a03b07307572d base=7fc84967575b52f07cd946aad0e4e5e697b5e8b8 paths=["docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/references/pdf-pipeline-operations.md","docs/plans/pdf-pipeline-service/2026-12-22-0730-wi8-batch-intake-plan.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/client.mjs","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/src/batches.mjs","tools/pdf-pipeline/src/capabilities.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/envelope.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/multipart.mjs","tools/pdf-pipeline/src/openapi.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/store.mjs","tools/pdf-pipeline/src/zip.mjs","tools/pdf-pipeline/tests/batches.test.mjs","tools/pdf-pipeline/tests/client.test.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/multipart.test.mjs","tools/pdf-pipeline/tests/store.test.mjs","tools/pdf-pipeline/tests/zip.test.mjs"]
- pass test pdf-wi8-verify-20261222-1 exit=0 payload=3eb414c75b29efe644934c0c3623b976f23a1c56268fd99cb62a03b07307572d
- pass doc-hygiene pdf-wi8-verify-20261222-2 exit=0 payload=3eb414c75b29efe644934c0c3623b976f23a1c56268fd99cb62a03b07307572d
- evidence p1-multipart: `node --test tools/pdf-pipeline/tests/multipart.test.mjs` → 21 tests / 21 pass / 0 fail, exit 0
- evidence p1-proof: `node --test tools/pdf-pipeline/tests/multipart.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` → 81 tests / 81 pass / 0 fail, exit 0
- evidence p2-proof: `node --test tools/pdf-pipeline/tests/batches.test.mjs tools/pdf-pipeline/tests/zip.test.mjs tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` → 141 tests / 141 pass / 0 fail, exit 0
- evidence p3-client: `node --test tools/pdf-pipeline/tests/client.test.mjs` → 21 tests / 21 pass / 0 fail, exit 0
- evidence full-suite: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 349 tests / 349 pass / 0 fail, exit 0 (5 consecutive runs after the finishedAt fix)
- evidence doc-hygiene: `npm run check:docs` → exit 0
- evidence live-probe: exact Phase 4 command block → batch `bat_20261222002110_33b9ee74`; children `job_20261222002110_5b9cf399` (target a) and `job_20261222002110_6408c6ee` (target b), both succeeded; ZIP 7 entries / 2805 bytes; X-Content-Sha256 `9a9761136a4c5d436018b4db2975e5ec8abdb45b09de415b4db5fd5dd18603de`; manifest totals `{jobs:2,succeeded:2,failed:0,files:6,bytes:1974}`; bad-PDF multipart → 400 `invalid-pdf` `{field:'files',index:1}` with the job total unchanged; `tmp/` empty after download

## Closure

- dispatch audit #audit-pdf-wi8-20261222-1-6e2b9d47 to pdf-wi8-auditor
- dispatch audit #audit-pdf-wi8-20261222-2-1b5f7c93 to pdf-wi8-auditor-2
- accepted #audit-pdf-wi8-20261222-2-1b5f7c93: payload reproduced exactly at base 7fc8496 over the 27 declared paths; 5 consecutive full-suite runs 349/349 pass with no flake or hang; npm run check:docs exit 0; plan-status passes with this receipt; exhaustive 209-multiset aggregate probe matches the owner-doc decision table; live S0 batch probe re-run (7-entry grouped ZIP, manifest totals files 6/bytes 1974, bad-PDF 400 invalid-pdf index 1 unchanged job total), HEAD and 3 concurrent downloads leave tmp/ empty, startup sweep removes stale tmp files, a vanished succeeded child is presented expired with 0 files and totals.failed 1; roadmap M3-WI8 unticked and no WI9/WI10 surface payload=3eb414c75b29efe644934c0c3623b976f23a1c56268fd99cb62a03b07307572d ownership=whole-files
  minor: the p1-proof evidence line records 81 tests; the same command now reports 82 after the finishedAt regression test was added (exit 0 unchanged).
- rejected #audit-pdf-wi8-20261222-1-6e2b9d47: payload does not reproduce - recorded 3eb414c75b29efe644934c0c3623b976f23a1c56268fd99cb62a03b07307572d base=3930f950ee785acbd09f5891281730f6713d3bc4, but a fresh snapshot at that same base is b096f3410e50adaab1cf7bbb7e1720e87ac097433ed17ad4eecd5492ddeb9fc6 and at current HEAD it is 10aaa95dce4401212d171e1395de1f02faa2118903d9c59fee86b639d71f1fa1 base=7fc84967575b52f07cd946aad0e4e5e697b5e8b8; the sole drift is docs/logs/2026/12-22.md, which gained the erp-analysis-convergence completion summary and was committed as 7fc8496, so it is no longer a changed path and its whole-file ownership cannot be approved (removing exactly that appended block reproduces 48a9f660...). Required fix: drop the already-delivered shared log path (or isolate its WI8 entry), re-snapshot the remaining paths, update the payload/pass lines, then re-audit. Everything else held: 6 full-suite runs 348/348 pass with no flake or hang, npm run check:docs exit 0, plan format otherwise clean, exhaustive 252-combination aggregate table plus 12 multipart and 6 live batch probes passed, the recorded live-probe artifacts match (ZIP 2805 bytes, X-Content-Sha256 9a976113..., manifest totals files 6 / bytes 1974, bad-PDF 400 invalid-pdf index 1, tmp empty), roadmap M3-WI8 unticked, no WI9/WI10 surface.
  minor (P2, carrier: this plan's rework): the grouped manifest seeds finishedAt from the aggregate updatedAt, so a retention-expired child makes it later than the latest child finishedAt (owner doc §Result packaging says latest child finishedAt); observed 2026-12-29T00:42:07.062Z vs 2026-12-22T00:42:06.301Z.

## Deferred But Adjudicated

### Per-child pipeline options inside one batch

- Classification: `optimization candidate`
- Why Not Blocking Closure: job-level options cover the batch use case; per-child overrides would complicate identity, replay and the ZIP layout for a rare need.
- Successor Required: `yes`
- Reopening event: an operator needs different stages or config profiles for files submitted together.
