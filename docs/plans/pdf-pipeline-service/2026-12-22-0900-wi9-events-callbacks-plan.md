---
status: active
mission: pdf-pipeline-service
work-item: M3-WI9
verify: [test, doc-hygiene]
---

# 2026-12-22-0900-wi9-events-callbacks-plan M3-WI9 Events, callbacks and dead-letter

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M3-WI9
> Related: `docs/architecture/pdf-pipeline-service.md` (§Endpoints, §Queue And Workers, §Security And Limits), `docs/plans/pdf-pipeline-service/2026-12-22-0730-wi8-batch-intake-plan.md`

## Current Baseline

- Every job has `events.jsonl` with `{seq,ts,type,jobId,data}` lines written best-effort by the store (`job.created`, `job.started`, `job.cancel-requested`, `job.cancelled`, `job.retried`, `job.succeeded`, `job.failed`, `job.expired`). No route serves them.
- Queue pause/resume, `/v1/queue`, `/v1/workers`, admin purge and retry already exist (WI4). Failed/cancelled jobs are listable only through the generic `GET /v1/jobs?status=`.
- There is no callback/webhook concept, no dead-letter view and no event client verb. The owner doc is AHEAD of the code: it already lists an events endpoint row although no route exists, and it describes no callback yet.
- The service is single-process; the event file and the job record are the only durable state.

## Goals

- Serve the existing event trail as NDJSON and as an SSE follow stream without touching the store mutex.
- Add an opt-in, HMAC-signed webhook callback per job, durably retried with bounded exponential backoff and recovered after restart.
- Add a dead-letter view derived from terminal jobs (no second ledger) and client verbs for events/dead-letter.
- Prove the whole surface with injected clocks/fetch and one live callback round trip.

## Non-Goals

- No events for the batch aggregate (children emit their own events; M3-WI8 already derives the group).
- No callback for a batch as a unit: each child may carry its own callback; a batch-level callback is a successor.
- No publication into `analyzed/` (M3-WI10), no auth model change (WI5 owns it).
- No persistent event store beyond the per-job JSONL file.

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`
- Skill Selection Basis: none apply. Node ESM, `node:http`, `node:crypto`, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies; tests use temp roots, port 0, the fake ingest CLI, an in-process HTTP receiver and per-test `{timeout: 20000}`.
- Config additions in `config.default.json` (validated in `src/config.mjs`):
  - `callbacks`: `{ "enabled": false, "secretEnv": "PDF_PIPELINE_CALLBACK_SECRET", "allowedHosts": [], "maxDeliveries": 5, "baseDelayMs": 1000, "maxDelayMs": 300000, "timeoutMs": 10000, "pollMs": 1000 }` (the same names and defaults pinned in Phase 2; that section is the single detailed source)
  - `events`: `{ "followPollMs": 500, "heartbeatMs": 15000, "maxFollowMs": 300000 }`
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the event/callback modules and routes, the `callback` record field (nullable additive) and the config sections.

## Phase 1 — Event trail serving (NDJSON and SSE)

Targets: `tools/pdf-pipeline/src/events.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/tests/events.test.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`

- [x] Add `src/events.mjs`: `readEvents(eventPath, {since = -1, final = true})` async generator yielding validated `{seq,ts,type,jobId,data}` objects with `seq > since` (the store's first event is seq 0, so the default -1 includes it); a line is valid only when `seq` is an integer >= 0, `ts` is an ISO string, `type` is a non-empty string and `jobId` is a non-empty string equal to the route id; malformed or mismatched lines are skipped with a warning. `final:true` (snapshot) emits a final line without a trailing newline at EOF; `final:false` (follow) always buffers a partial line until its newline arrives. An ENOENT while following yields nothing and keeps polling (the file may appear later); a job terminal with no more events ends the follow. `formatSse(event)` → `id: <seq>\nevent: <type>\ndata: <json>\n\n`; `isTerminalEvent(type)` for `job.succeeded|job.failed|job.cancelled|job.expired`. `store.jobPaths(record)` gains `eventPath = <jobDir>/events.jsonl`; the exact-shape assertion in `tests/store.test.mjs` is updated in the same change.
- [x] Route `GET /v1/jobs/{id}/events` scope `jobs:read`, operationId `getJobEvents`, summary, tags, query `since` (SIGNED integer parsed with `^-?\\d+$`, minimum -1, default -1; the existing strict parsers are unsigned so this route and the client need their own signed parse with a test for `-1` and rejection below -1) and `follow` (`0|1`, default 0), paramDocs for both, responses 200 with `application/x-ndjson` and `text/event-stream` content types, 400 and 404:
  - `follow=0` → 200 `application/x-ndjson`, one JSON event object per line, ends after the current file.
  - `follow=1` → 200 `text/event-stream` with `Cache-Control: no-cache` and `Connection: keep-alive`; replays events with `seq > since`, then tails the file every `events.followPollMs`; a `: heartbeat` comment every `events.heartbeatMs`; when the job is already terminal after replay it sends `event: end` and closes immediately; otherwise it ends after a terminal event (sent) or `events.maxFollowMs` (last frame `event: timeout`); a client abort clears the timers and closes the reader. It never holds the store mutex and never throws after the headers are sent (its own errors end the stream).
  - HEAD → 200 with the GET status and content type for the selected mode and no body; HEAD never enters the follow loop.
  - 400 invalid id/query; 404 unknown job; a job with no events file returns an empty 200.
- [x] Decision: the event file is served as-is; the route re-validates each line and skips corrupt ones rather than failing the stream, matching the "events are evidence, never authority" rule.
- [x] Proof: `tests/events.test.mjs` covers the generator (default since -1 includes seq 0, an explicit since is exclusive, malformed/mismatched lines skipped, partial trailing line buffered then emitted), SSE formatting, terminal detection and a tail that observes an appended line.
- [x] Proof: `tests/jobs-api.test.mjs` adds: NDJSON body for an existing job starts at seq 0; `since` filtering; `follow=1` receives a new event appended during the test and ends on a terminal event; an already-terminal job with `since` past every event ends immediately with `event: end`; injected `{now, sleep}` reaches the heartbeat and timeout frames; after a client abort the injected sleep is not called again and the handler settled (a leaked timer would hang the per-test timeout); HEAD returns headers and no body for both modes; a read error after headers ends the stream without a second error response; invalid `since`/`follow` 400; unknown id 404; no-events job 200 empty.
- [x] Proof: `node --test tools/pdf-pipeline/tests/events.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` exits 0.

Exit Criteria:

- [x] An agent can replay or follow one job's event trail without a second event store.
- [x] A corrupt event line never breaks the stream or changes a job's status.

## Phase 2 — Signed webhook callbacks with durable retry

Targets: `tools/pdf-pipeline/src/callbacks.mjs`, `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/runner.mjs`, `tools/pdf-pipeline/src/worker.mjs`, `tools/pdf-pipeline/src/metrics.mjs`, `tools/pdf-pipeline/server.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/callbacks.test.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`, `tools/pdf-pipeline/tests/worker.test.mjs`, `tools/pdf-pipeline/tests/runner.test.mjs`, `tools/pdf-pipeline/tests/metrics.test.mjs`

- [x] Record field `callback: null | {url, status: 'pending'|'delivered'|'failed', attempts:int>=0, nextAt:ISO|null, lastError:string|null, deliveredAt:ISO|null, deliveryId:string}`. It is ALWAYS emitted (null when no callback), a MISSING field on an old record reads null, `url` and `deliveryId` are immutable, and the other fields change only through the callback update path (a `CALLBACK_IMMUTABLE_FIELDS` check in the store update mutator; `callback` is NOT added wholesale to `IMMUTABLE_FIELDS`, which would block delivery updates). `deliveryId` format `dlv_<14-digit UTC>_<8 hex>`, generated at intake and REGENERATED when a retry starts a new terminal sequence. Intake value: `{url, status:'pending', attempts:0, nextAt:null, lastError:null, deliveredAt:null, deliveryId}`. `validateJobRecord` validates url (http/https, no userinfo, <=2048), the status enum, integer attempts, ISO-or-null timestamps and the deliveryId regex.
- [x] Public projection: `toJobResource` ALWAYS emits `callback: null | {status, attempts, deliveredAt}`; `url`, `deliveryId`, `lastError` and `nextAt` never leave the store. `JOB_RESOURCE_KEYS` in `tests/jobs-api.test.mjs` is updated.
- [x] Intake: `callbackUrl` from the query (wins) or `X-Callback-Url` header, validated BEFORE the body: `callbacks.enabled` false → 400 `invalid-parameter`; URL http/https, no userinfo, <=2048 chars; the normalized host (lowercase, trailing dot stripped, default port 80/443 applied, IPv6 in brackets, non-ASCII rejected) must exactly match a normalized `callbacks.allowedHosts` entry (`host[:port]`); no match → 400 with `details.field:'callbackUrl'`. A multipart batch applies the callback to every child (one delivery per child; no batch-level delivery). Registry: `callbackUrl` in the `POST /v1/jobs` query allow-list, `X-Callback-Url` in its headers, and both in `paramDocs`; the jobs-api test asserts they are accepted and documented. `callbackUrl` is NOT part of content identity: re-uploading the same PDF with a different callbackUrl replays the original job unchanged and IGNORES the new URL (documented and tested).
- [x] Config (Targets `config.default.json`, `src/config.mjs`, `tests/config.test.mjs`): `callbacks.{enabled:false, secretEnv:'PDF_PIPELINE_CALLBACK_SECRET', allowedHosts:[], maxDeliveries:5, baseDelayMs:1000, maxDelayMs:300000, timeoutMs:10000, pollMs:1000}` and `events.{followPollMs:500, heartbeatMs:15000, maxFollowMs:300000}` with exact types/ranges (maxDeliveries 1..10, baseDelayMs 100..600000, maxDelayMs >= baseDelayMs, timeoutMs 1000..120000, pollMs 100..60000; followPollMs 50..10000, heartbeatMs >= 100 and < maxFollowMs, maxFollowMs 1000..3600000); each `allowedHosts` entry must match `^[A-Za-z0-9.-]+(:\d{1,5})?$` or `^\[[0-9a-fA-F:]+\](:\d{1,5})?$` (else `ConfigError`); `secretEnv` is the closed name `PDF_PIPELINE_CALLBACK_SECRET`; enabled with no resolved secret or an empty allowedHosts is a `ConfigError` (exit 2 in `serve`, reported by `check-config`).
- [x] Add `src/callbacks.mjs`: `createCallbackDispatcher({store, config, log, now = Date.now, fetchImpl = fetch, sleep = defaultSleep, secret})` → `{start, wake, stop, status}`:
  - Selection: terminal jobs with `callback.status === 'pending'` and (`nextAt === null` or `nextAt <= now`), oldest first, ONE delivery in flight. On first selection of a terminal job whose `nextAt` is null, the dispatcher sets `nextAt = now` in the same store update.
  - Request: `POST <url>`, headers `Content-Type: application/json`, `X-Pipeline-Event: job.succeeded|job.failed|job.cancelled`, `X-Pipeline-Delivery: <deliveryId>`, `X-Pipeline-Timestamp: <unix seconds>`, `X-Pipeline-Signature: sha256=<hex hmac-sha256(secret, timestamp + '.' + body)>`; body `{event, deliveryId, sentAt, job: <job resource>}`; `redirect: 'manual'` (a redirect is a failure and its target receives no request), `signal: AbortSignal.timeout(callbacks.timeoutMs)`, response body streamed and accumulated up to 4 KiB then cancelled (the test receiver returns 10 KiB and asserts `lastError` carries only the status, never the body).
  - Success = 2xx → `status:'delivered'`, `deliveredAt`, `lastError:null`, `nextAt:null`. Otherwise `attempts += 1`; if `attempts >= maxDeliveries` → `status:'failed'`, `nextAt:null`; else `nextAt = now + min(maxDelayMs, baseDelayMs * 2 ** (attempts - 1))` and `lastError` is the status code or a short error code (never the URL or secret).
  - Before the POST and again inside the update mutator the dispatcher re-checks that the record is still terminal with the same status/finishedAt it was selected for. On a mismatch it sends nothing and writes NOTHING (the retry/expire owner may have reset or failed the callback; a stale write must never clobber it). Tests: a retry during an in-flight delivery leaves the callback pending and the later success is delivered; an expire during the POST is not overwritten.
  - Retry (`failed|cancelled→queued`) resets the callback to `{status:'pending', attempts:0, nextAt:null, lastError:null, deliveredAt:null, deliveryId:<new>}` keeping the URL; the reset is written by extending `ALLOWED_FIELDS.queued` with `callback` (job.mjs is a Target) and passing it through `withStatus`, so it is validated like any transition. `expire` marks a pending callback `failed` with `lastError:'expired'` and sends nothing; a delivered callback is never re-sent.
  - Wiring: the runner gains `onSettled({id, result})` called after settle (never allowed to throw; it receives no record). `server.mjs` declares `let dispatcher = null` BEFORE `createRunner` and passes `onSettled: (event) => dispatcher?.wake()`, then creates the dispatcher. `metrics.snapshot` receives `callbacks: dispatcher ? dispatcher.status() : {pending:0, delivered:0, failed:0, inFlight:0}`. Shutdown order is HTTP → `runner.stop` → `dispatcher.stop` → `retention.stop` → `store.close`. `status()` = `{running, inFlight, delivered, failed, pending}`.
  - `stop()` is idempotent: it sets stopped, wakes the sleep, clears every timer, aborts an in-flight fetch through an AbortController, awaits it and resolves. Tests cover a pending future `nextAt` and an in-flight fetch.
- [x] Secret: resolved from `env[callbacks.secretEnv]` BEFORE `createLogger`; `createLogger({secrets: [...gate.secrets, callbackSecret]})`; `enabled:true` without a secret exits 2 before bind; `check-config` reports `callbacks:{enabled, secretPresent:boolean}` without the value; the worker child env strips the callback secret env name in addition to `PDF_PIPELINE_TOKEN`/`_PREVIOUS` (proven in `tests/worker.test.mjs` while another operator variable survives).
- [x] Decision: callbacks are delivered by a dispatcher over durable record fields, not an in-memory queue. A restart resumes pending deliveries from `job.json`; at-least-once delivery is explicit (a crash after a 2xx but before the record write repeats the callback), and receivers deduplicate by `deliveryId`.
- [x] Proof: `tests/callbacks.test.mjs` (a local `node:http` receiver) covers: a valid signature recomputed by the receiver, the event/delivery/timestamp headers, delivered on 2xx, a 500 then success with the exact backoff from an injected clock, attempts exhaustion → failed, `maxDelayMs` capping (raised maxDeliveries), a redirect not followed AND its target receiving no request (fake fetch records both URLs), a timeout, a network error, a response body over 4 KiB (capped read, no crash), the body being the job resource, no secret or URL in any captured log line, delivery for a `failed` job and a `cancelled` job, a retry resetting to a new pending deliveryId, an expire marking the pending callback failed with `expired` and sending nothing, a stale record (status changed during the request) recording `stale` with no second POST, and restart recovery using a STANDALONE data root (a separate temp root, never closing the running service's store) where a reopened store resumes the pending delivery.
- [x] Proof: `tests/jobs-api.test.mjs` adds: `callbackUrl` accepted and stored; disallowed host 400; disabled 400; invalid URL 400; a batch applies it to every child; the public resource always carries `callback` as `null` or `{status, attempts, deliveredAt}` and never `url`/`deliveryId`/`lastError`/`nextAt`; the summary after delivery; re-upload with a different callbackUrl replays the original job and the original callback is unchanged; unknown query still 400.
- [x] Proof: `tests/config.test.mjs` covers every `callbacks.*`/`events.*` default and range plus enabled-without-secret and enabled-with-empty-allowlist `ConfigError`s; `tests/store.test.mjs` covers callback validation, immutable url/deliveryId, mutable delivery fields, retry/expire transitions and `callbackSummary`; `tests/worker.test.mjs` proves the callback secret env var is absent from the child while another operator variable survives; `tests/runner.test.mjs` proves `onSettled` is called once per settled run and a throwing hook cannot break the loop; `tests/metrics.test.mjs` covers the `callbacks` snapshot section.
- [x] Proof: `node --test tools/pdf-pipeline/tests/callbacks.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/config.test.mjs tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/worker.test.mjs tools/pdf-pipeline/tests/runner.test.mjs tools/pdf-pipeline/tests/metrics.test.mjs` exits 0.
## Phase 3 — Dead-letter view and client verbs

Targets: `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/store.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`, `tools/pdf-pipeline/tests/store.test.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`

- [x] Store `deadLetterPage({limit, cursor})`: over the in-memory index, keep terminal `failed|cancelled` non-expired records, sort `createdAt` asc then `id` asc, apply the exclusive cursor `base64url(createdAt + '|' + id)` (malformed → `InvalidCursorError`), return `{items, nextCursor, total}` where `total` is ALL matching records (not the remaining after the cursor). It is a projection, never a second ledger.
- [x] Route `GET /v1/deadletter` scope `jobs:read`, operationId `getDeadLetter`, summary, tags, query `limit` (1–100, default 20) and `cursor` with paramDocs, responses 200 (`{items:[{job:<resource>, errorReason, retryable}], nextCursor, total}`), 400 and 401/403; `retryable = attempts < maxAttempts`.
- [x] Client: `upload` gains `--callback-url <url>`; `events <id> [--since <seq>] [--follow]` writes the raw NDJSON/SSE stream (a streaming request path with NO abort by default - the server ends the stream; an explicitly passed `--request-timeout` installs `AbortSignal.timeout`; the test asserts the stub's `signal` is undefined by default and defined with the flag; `--json` is the same raw stream because each line is already JSON); `deadletter [--limit] [--cursor]` prints the envelope with `--json` or a compact table (id, status, errorReason, retryable) by default. `VERBS`, `OPTIONS` and `USAGE` list the new verbs and the option.
- [x] Proof: `tests/store.test.mjs` adds: dead-letter filtering (failed/cancelled only, non-expired), ascending order, exclusive cursor, `total` semantics, malformed cursor, limit bounds.
- [x] Proof: `tests/jobs-api.test.mjs` adds: a failed and a cancelled job appear oldest-first; a queued/succeeded/expired one does not; `retryable` false when attempts are exhausted; limit/cursor/malformed cursor; unknown query 400.
- [x] Proof: `tests/client.test.mjs` adds stub-fetch cases for `upload --callback-url` (query carries it), `events` (path and `since`), `events --follow` (Accept header, raw stream, no 30 s abort), and `deadletter` (`--json` envelope, human table).
- [x] Proof: `node --test tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/client.test.mjs` exits 0.

Exit Criteria:

- [x] An operator can see what failed and whether it can be retried without inventing a new status store.
- [x] The client reaches events and dead-letter with the same contract as the REST calls.

## Phase 4 — Documentation and full-suite verification

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`

- [x] Update the owner doc in place, section by section: §Endpoints (the events row becomes real, add the deadletter row), §Job resource (the always-present `callback` summary and the hidden fields), §Agent Client (the events/deadletter verbs and `--callback-url`), §Configuration (the `PDF_PIPELINE_CALLBACK_SECRET` env row and the `callbacks`/`events` config keys), §Security And Limits (SSRF allowlist, HMAC/timestamp, at-least-once and receiver dedupe, 4 KiB response cap), plus the event schema, SSE lifecycle and callback record fields wherever they belong. No history narration.
- [x] Add events/callbacks/dead-letter rows to `docs/context/codebase-map.md`; update `tools/pdf-pipeline/README.md` with agent examples; append a WI9 entry to the top of `docs/logs/2026/12-22.md`.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.
- [x] Proof (live, manual, exact commands):

  ```bash
  set -euo pipefail
  rm -rf _tmp/wi9-live
  mkdir -p _tmp/wi9-live
  PDF_PIPELINE_CALLBACK_SECRET=wi9-secret node -e "
  const http=require('http'),fs=require('fs'),crypto=require('crypto');
  const s=http.createServer((req,res)=>{let b='';req.on('data',d=>b+=d);req.on('end',()=>{
    let parsed=null; try{parsed=JSON.parse(b)}catch{}
    const ok=parsed!==null && req.headers['x-pipeline-signature']==='sha256='+crypto.createHmac('sha256','wi9-secret').update(req.headers['x-pipeline-timestamp']+'.'+b).digest('hex');
    fs.appendFileSync('_tmp/wi9-live/callbacks.jsonl',JSON.stringify({ok,headers:req.headers,body:parsed})+'\n');
    res.writeHead(ok?200:400);res.end();});});
  s.listen(0,'127.0.0.1',()=>fs.writeFileSync('_tmp/wi9-live/receiver.port',String(s.address().port)));
  " &
  RECEIVER_PID=$!
  SERVER_PID=""
  trap 'kill -TERM "${SERVER_PID:-}" "$RECEIVER_PID" 2>/dev/null || true' EXIT
  for _ in $(seq 1 100); do [ -s _tmp/wi9-live/receiver.port ] && break; sleep 0.1; done
  RPORT=$(cat _tmp/wi9-live/receiver.port)
  [ -n "$RPORT" ] || exit 1
  printf '{"limits":{"minFreeBytes":1},"callbacks":{"enabled":true,"allowedHosts":["127.0.0.1:%s"]}}\n' "$RPORT" > _tmp/wi9-live/config.json
  node --input-type=module -e "import {buildPdf} from './tools/ingest-pipeline/tests/helpers/build-pdf.mjs'; import {writeFileSync} from 'node:fs'; writeFileSync('_tmp/wi9-live/live.pdf', buildPdf({pages:[{text:'Chapter One\nHello'}], outline:[{title:'Chapter One',page:1,depth:0}]}))"
  PDF_PIPELINE_CALLBACK_SECRET=wi9-secret node tools/pdf-pipeline/server.mjs serve --port 0 --data-root _tmp/wi9-live/data --config _tmp/wi9-live/config.json 2>_tmp/wi9-live/server.log &
  SERVER_PID=$!
  PORT=""
  for _ in $(seq 1 100); do
    PORT=$(grep -o '"port":[0-9]*' _tmp/wi9-live/server.log 2>/dev/null | head -1 | cut -d: -f2 || true)
    [ -n "$PORT" ] && break
    sleep 0.1
  done
  [ -n "$PORT" ] || { cat _tmp/wi9-live/server.log; exit 1; }
  BASE="http://127.0.0.1:$PORT"
  ID=$(curl -fsS -X POST "$BASE/v1/jobs?until=S0&filename=live.pdf&callbackUrl=http%3A%2F%2F127.0.0.1%3A$RPORT%2Fhook" -H 'Content-Type: application/pdf' --data-binary @_tmp/wi9-live/live.pdf | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.job.id))")
  for _ in $(seq 1 120); do [ -s _tmp/wi9-live/callbacks.jsonl ] && break; sleep 1; done
  [ -s _tmp/wi9-live/callbacks.jsonl ] || { curl -fsS "$BASE/v1/jobs/$ID"; exit 1; }
  node -e "const fs=require('fs');const c=JSON.parse(fs.readFileSync('_tmp/wi9-live/callbacks.jsonl','utf8').split('\n')[0]); if(!c.ok) process.exit(1); console.log(c.body.event, c.body.job.status)"
  curl -fsS "$BASE/v1/jobs/$ID/events?since=-1" > _tmp/wi9-live/events.ndjson
  head -5 _tmp/wi9-live/events.ndjson
  curl -fsS -X POST "$BASE/v1/queue/pause" >/dev/null
  CANCELLED=$(curl -fsS -X POST "$BASE/v1/jobs?until=S0&filename=cancel.pdf" -H 'Content-Type: application/pdf' --data-binary @_tmp/wi9-live/live.pdf | node -e "let s='';process.stdin.on('data',d=>s+=d).on('end',()=>console.log(JSON.parse(s).data.job.id))")
  CANCEL_CODE=$(curl -s -o /dev/null -w '%{http_code}' -X DELETE "$BASE/v1/jobs/$CANCELLED")
  [ "$CANCEL_CODE" = 202 ]
  curl -fsS -X POST "$BASE/v1/queue/resume" >/dev/null
  sleep 1
  curl -fsS "$BASE/v1/deadletter" > _tmp/wi9-live/deadletter.json
  node -e "const fs=require('fs');const d=JSON.parse(fs.readFileSync('_tmp/wi9-live/deadletter.json'));if(!d.data.items.some(i=>i.job.id==='$CANCELLED'))process.exit(1);console.log('deadletter total='+d.data.total, 'contains cancelled=true')"
  kill -TERM "$SERVER_PID" "$RECEIVER_PID"; wait "$SERVER_PID" || true; SERVER_PID=""; trap - EXIT
  ```

  Record the job id, the callback event/status, the signature verdict and the dead-letter total in Verification.

Exit Criteria:

- [x] Owner doc, codebase map, README and log match the delivered behavior.
- [x] Full suite, doc hygiene and one live signed-callback + dead-letter round trip are green.

## Execution

- Executor: pdf-wi9-executor

## Draft Review Record

- dispatch review #review-pdf-wi9-20261222-1-8f2c6d14 to pdf-wi9-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi9-20261222-1-8f2c6d14
  - Blocking (`since` off-by-one): `readEvents` yields `seq > since` with `since` default 0, but the store writes the first event with `seq: 0` (`src/store.mjs:216-234`), so the default NDJSON/SSE replay silently drops `job.created`. Required fix: pin the semantics (exclusive with an omitted/-1 default, or inclusive `seq >= since`), align the route default and the client `--since`, and prove a fresh replay starts at seq 0.
  - Blocking (public job resource undecided): Phase 2 still asks "the callback is invisible in the public job resource? It IS visible as a summary…" (plan line 84). Required fix: decide and pin the exact summary (e.g. `callback: null | {status, attempts, deliveredAt}`, always present), update `JOB_RESOURCE_KEYS` (`tests/jobs-api.test.mjs:251-272,306`) and owner-doc §Job resource, and state that `url`, `deliveryId`, `lastError` and `nextAt` never leave the store.
  - Blocking (record schema vs an existing exact-key test): `tests/store.test.mjs:292-313` asserts the exact `createJobRecord` key set, but Phase 2 Targets (plan line 72) omit that file. Required fix: add `tools/pdf-pipeline/tests/store.test.mjs` to Phase 2 and pin whether `callback` is always emitted (initial value) or only when requested; add `callback` validation to `validateJobRecord` (`src/job.mjs:341-453`) and enforce `url`/`deliveryId` immutability in the store update path (`src/store.mjs:115-126,718-748`) - adding `callback` wholesale to `IMMUTABLE_FIELDS` would block delivery updates.
  - Blocking (config additions owned by no phase and under-specified): Infrastructure (plan lines 43-45) adds `callbacks`/`events` to `config.default.json` validated in `src/config.mjs`, but neither file nor `tests/config.test.mjs` is a Phase Target, and the rules are unstated. Required fix: add all three targets; pin each key's type/range/default, `allowedHosts` normalization and matching (default port, trailing dot, IPv6, IDN), `secretEnv` (a closed name set like `TOKEN_ENV_NAMES`, `src/config.mjs:46-52`, or a validated shape), a dispatcher poll interval, `heartbeatMs < maxFollowMs`, and the exact `ConfigError` field/exit-2 path for enabled-without-secret and empty allow-list (serve vs `check-config`).
  - Blocking (callback lifecycle vs retry/expire): `RETRY_CLEARED_FIELDS` (`src/job.mjs:63-72`) does not clear `callback`, and `expireLocked` spreads the record into the tombstone (`src/store.mjs:452-462`), so a delivered failure callback is never re-delivered after a retry, a pending one can fire for a stale terminal state, and an expired job keeps a pending callback whose event header enum (`job.succeeded|job.failed|job.cancelled`) has no `job.expired`. Required fix: pin the transition table (retry resets to pending with a new or stable deliveryId, expire marks failed with `lastError:'expired'` and no POST, delivery after cancel is terminal), re-check status inside the `store.update` mutator, and test each case.
  - Blocking (initial record / nextAt / deliveryId): the dispatcher selects `nextAt <= now` (plan line 77), yet the record shape (line 74) allows `nextAt:null`, which is never selected; `deliveryId` has no format, generation point, or stability rule. Required fix: pin the intake record exactly (pending, attempts 0, `nextAt = createdAt` or an explicit due rule), when `nextAt` is set on terminal, that it is null after success/exhaustion, and the `deliveryId` format plus whether it is per job or per terminal transition and stable across retries.
  - Blocking (dispatcher wiring): the plan says the loop is woken by terminal transitions and a bounded poll, but `runner.settle` (`src/runner.mjs:177-186`) has no hook, `server.mjs` shutdown (`224-252`) has no dispatcher stop, and no poll key, `status()` shape or concurrency bound is defined. Required fix: pin the wake hook (e.g. an `onSettled` option on the runner), the poll interval, `status()`, the in-flight bound, creation after the store/runner and stop before `store.close()`; add runner/server tests.
  - Blocking (callback secret leaks to the ingest child): `src/worker.mjs:130-133` deletes only `PDF_PIPELINE_TOKEN`/`_PREVIOUS`, so `PDF_PIPELINE_CALLBACK_SECRET` is inherited by every ingest child, and `worker.mjs` is not a Phase 2 Target. Required fix: add `src/worker.mjs` (and `tests/worker.test.mjs`) and strip the callback secret (or pass an explicit allow-listed env), with a child-env assertion.
  - Blocking (secret resolution/redaction order): the logger is built with `secrets: gate.secrets` only (`server.mjs:106-110`); the plan says the callback secret is "passed to the logger" but not where it is resolved. Required fix: resolve it before `createLogger`, pass `[...gate.secrets, callbackSecret]`, pin the exit-2 path (before bind) and `check-config` behavior, and test that neither the secret nor the callback URL appears in any log line.
  - Blocking (HEAD on the SSE route): the router maps HEAD onto the GET handler with a capture response that has no `on`/`flushHeaders`/`destroy` (`src/router.mjs:134-186,250-253`), while the general contract is HEAD = GET headers with no body (`tests/http-core.test.mjs:177-186`). A follow handler using `res.on('close')` crashes on HEAD; one that does not would tail for `maxFollowMs`. Required fix: pin HEAD behavior for `follow=1` (snapshot headers only, then end) and add a HEAD test.
  - Blocking (dead-letter pagination not implementable in the targeted files): `store.list` sorts descending `(createdAt,id)` and filters one status (`src/store.mjs:683-716`), but Phase 3 wants ascending order, two terminal statuses, non-expired only, an exclusive cursor, and omits `store.mjs` from Targets. Required fix: add `src/store.mjs`/`tests/store.test.mjs` with a dedicated projection, or pin the exact O(n) paging projection over `store.list` including `total` (remaining vs all) and cursor validation.
  - Blocking (route registry entries incomplete): the events and deadletter entries pin neither `operationId`, summary, tags, `responses` (including the `application/x-ndjson`/`text/event-stream` content types) nor paramDocs, yet every route needs operationId+summary (`tests/discovery.test.mjs:201-207`) and capabilities response types are derived from route responses (`src/capabilities.mjs:16-22`); `POST /v1/jobs` also needs `callbackUrl` in `query`, `X-Callback-Url` in `headers` and `paramDocs` (`src/routes.mjs:133-161`). Required fix: write each registry entry completely, including 400/404 and the POST parameter docs.
  - Blocking (client surface): no client option sets `callbackUrl` (an agent cannot opt into the feature), `request()` always parses JSON and applies the 30 s default timeout (`client.mjs:18-22,388-445`), so `events --follow` aborts after 30 s while the server follows up to 300 s; `--json` for events and the human deadletter output are undefined; `VERBS`/`OPTIONS`/`USAGE` (`24-100`) need the new entries. Required fix: add `--callback-url` to `upload`, a raw streaming request path with a pinned follow timeout/abort, and the exact `--json` and human payloads.
  - Blocking (SSE clock/sleep seam and assertions): the plan claims "injected clock reaches the timeout frame" (line 62), but the follow loop's `now`/`sleep`/timer seam is unpinned; the harness clock is a ticking clock (`tests/jobs-api.test.mjs:60-70`) and wait tests inject `sleep` directly (`1036-1052`). "Client abort leaves no timer" is not observable as written. Required fix: pin an injectable `{now, sleep}` seam (or a tiny `events.maxFollowMs` test config) and say exactly how heartbeat, timeout frame, abort cleanup and no-hang are asserted.
  - Blocking (event stream edges): partial trailing lines, a job already terminal before `since` (follow then waits `maxFollowMs`), event validation rules (seq integer, ISO ts, type, jobId equals the route id) and the event-file path source (`jobPaths` has no `eventPath`, `src/store.mjs:1083-1091`) are unpinned. Required fix: buffer until newline, end follow when the job is terminal and no event after `since` can arrive, pin validation/skip rules, and state the path is `path.join(jobDir,'events.jsonl')` (or add it to `jobPaths` with `store.mjs` in Targets).
  - Blocking (proof gaps): no test covers the exit criterion "cannot be enabled into an SSRF-open or unsigned state" (the enabled-without-secret/empty-allow-list ConfigError), a read error after SSE headers (the dispatch catch re-sends an error and the outer catch then leaves the response open, `src/router.mjs:304-337`), delivery for failed/cancelled and expired jobs, the 4 KiB body cap, `maxDelayMs` capping (unreachable with maxAttempts 5), the redirect target receiving no request, the summary hiding the URL, or a restart harness that does not close the shared store underneath the running jobs service. Required fix: add those cases and pin the assertion method (capturing logger, fake fetch recording the redirect target, standalone data root for restart).
  - Blocking (live probe): the EXIT trap expands `$SERVER_PID` before assignment under `set -u`; `curl ... | head -5` can fail under `set -o pipefail`; the receiver uses a fixed port (18999) instead of port 0 and crashes on a non-JSON body instead of recording a failure; the second job's DELETE can race a fast success (409 fails the script). Required fix: set the trap after both PIDs (or use `${SERVER_PID:-}`), write the events body to a file before `head`, bind the receiver to port 0 and feed the chosen port into both the allow-list and the URL, guard the body parse, and tolerate the DELETE race.
  - Blocking (owner-doc update and baseline): Phase 4's owner-doc item (line 112) does not name §Endpoints (the deadletter row; the events row already exists at line 131 although no route exists), §Job resource (callback summary), §Agent Client (verbs/option), §Configuration (the `PDF_PIPELINE_CALLBACK_SECRET` env row) or §Security And Limits (SSRF, at-least-once, body cap); Current Baseline also does not note that the owner doc is ahead of the code. Required fix: enumerate the exact sections and add the baseline note.
  - Blocking (callback vs idempotent replay/content identity): `contentKey` excludes the callback (`src/job.mjs:170-175`) and `findOrCreate` replays any matching live job (`src/store.mjs:490-524`), so re-uploading the same PDF with a new `callbackUrl` silently returns a job that may have no callback or an already-delivered one. Required fix: decide and document (ignore the new callback on replay, or include it in identity/create a new job) and test the replay with a different callbackUrl.
  - Non-blocking: `total` in the deadletter response is undefined (remaining vs all matching); mirror `store.list`'s remaining semantics explicitly.
  - Non-blocking: updating callback state via `store.update` bumps the job's `updatedAt` (`src/store.mjs:741`), which changes a terminal batch's aggregate `updatedAt`; state whether that is intended.
  - Non-blocking: no metrics/health visibility for pending/failed callbacks (`src/metrics.mjs`, `src/health.mjs` unchanged).
  - Non-blocking: `callbacks.maxAttempts` (5) and `limits.maxAttempts` (3) are different caps with the same name; the deadletter `retryable` uses the job cap.
  - Non-blocking: Current Baseline says "Every job has events.jsonl"; the append is best-effort (`src/store.mjs:207-239`), so say "a job that emitted an event has".
  - Non-blocking: Phase items lack the guide's `Fix|Add|Decision|Proof|Follow-up` tags (format only; plan-status does not enforce it).

- dispatch review #review-pdf-wi9-20261222-2-a4c8f0b3 to pdf-wi9-reviewer
- 2026-12-22：iteration 2，共识 reject #review-pdf-wi9-20261222-2-a4c8f0b3
  - Resolved from iteration 1: `since` default, public callback summary, record-schema ownership, config ownership, retry/expire reset, dispatcher hook/order/status, child-env stripping, secret redaction order, HEAD, dead-letter projection, registry entries, client verbs, event validation/`eventPath`, proof matrix, owner-doc sections and replay identity are now pinned or targeted.
  - Blocking (config contradiction): Infrastructure line 44 still pins `callbacks.maxAttempts: 5` and no `pollMs`, while Phase 2 line 78 renames it `maxDeliveries: 5` and adds `pollMs: 1000`. Required fix: make the prereq block reference Phase 2 (or repeat the final names/defaults) so there is one source of truth.
  - Blocking (`since=-1` unparseable): the route must accept `since=-1` (the live probe sends it at line 154), but the existing strict parsers use `^\d+$` (`src/jobs.mjs:87-96`, `client.mjs:211-219`). Required fix: pin a signed parser (or an omitted default plus explicit `-1` handling) in both the route and the client, with a test.
  - Blocking (stale update clobbers a newer state): line 83 says a stale mutator writes `status:'failed'`, `lastError:'stale'`, but a retry during the in-flight POST sets the job queued and resets the callback to pending (line 84, `src/store.mjs:827`), so the stale write would destroy the pending reset and the later success would never be delivered; an expire during the POST would be overwritten the same way. Required fix: on stale, send/record nothing and leave the callback to the retry/expire owner (re-check before the POST too), and test that a retry during an in-flight delivery leaves pending and the later success is delivered. Also pin how the retry reset is written: `withStatus(current,'queued',{expiresAt})` cannot carry `callback` because `ALLOWED_FIELDS.queued` is `['expiresAt']` (`src/job.mjs:52-59,462-467`).
  - Blocking (`onSettled` wiring as written is impossible): the dispatcher is created after the runner, yet `onSettled: () => dispatcher.wake()` is passed at runner creation (TDZ), and `runner.settle(jobId, slot, outcome, result)` (`src/runner.mjs:177-186`) has no record to pass to `onSettled(record)`. Required fix: pin the exact hook signature (`onSettled({id, result})` or have the runner read the record), the creation order (`let dispatcher = null` before `createRunner`, or create the dispatcher first), how `dispatcher.status()` reaches `metrics.snapshot` (`src/metrics.mjs:91`, `src/jobs.mjs:1126`), and where `retention.stop()` sits in the stated HTTP → runner → dispatcher → store order.
  - Blocking (`stop()` settling unpinned): line 79 gives only the signature. A loop sleeping until a future `nextAt` (up to `maxDelayMs`) would make shutdown hang unless stop wakes the loop, clears timers and aborts or awaits the in-flight request. Required fix: pin idempotent stop semantics and test it with a pending future `nextAt` and an in-flight fetch.
  - Blocking (client follow deadline is unknowable): line 98 aborts `events --follow` at `events.maxFollowMs + 5 s`, but the client cannot know the server's config (capabilities has a fixed limits list, `src/capabilities.mjs:39-47`). Required fix: expose the event limits in capabilities or use a client-controlled deadline (`--request-timeout`, or no abort because the server ends the stream), and pin how the "no 30 s abort" test observes it.
  - Blocking (`readEvents` final-line contradiction): line 55 says a final line without a newline is emitted at EOF AND partial lines are buffered until a newline; during follow every poll is an EOF. Required fix: add a `final`/`follow` option (or separate snapshot and tail functions) and test both behaviors; also pin the ENOENT behavior while tailing.
  - Blocking (`jobPaths` exact-shape test not a Phase 1 target): adding `eventPath` breaks the exact deepEqual at `tests/store.test.mjs:1490-1505`, which Phase 1 Targets (line 53) omit, and line 55 writes `store.jobPaths(id)` although the method takes a record (`src/store.mjs:1072`). Required fix: add `tools/pdf-pipeline/tests/store.test.mjs` to Phase 1 and correct the signature in the plan.
  - Blocking (`callbackUrl` allow-list not restated): the router rejects any query key not in the route's `query` array (`src/router.mjs:286-294`), yet line 77 no longer says to add `callbackUrl` to `POST /v1/jobs`'s `query` (and `X-Callback-Url` to `headers`/`paramDocs`, `src/routes.mjs:150-161`). Required fix: state those registry additions explicitly and cover them in the jobs-api test.
  - Blocking (live probe dead-letter part is not asserted): lines 159-160 print `contains cancelled=...` and the script exits 0 either way, while the DELETE can race a fast success. Required fix: pause the queue, create the job, DELETE it while queued (deterministic cancelled), resume, and assert `contains cancelled=true`.
  - Non-blocking: the 4 KiB response cap has no pinned read strategy (stream, stop at 4 KiB, cancel the body) and the test cannot observe the cap from "no crash".
  - Non-blocking: `allowedHosts` entry format validation is not pinned (a scheme/path/typo silently never matches); it is fail-closed, but a ConfigError would be better.
  - Non-blocking: the `maxDelayMs` cap proof is unreachable with defaults and `maxDeliveries: 10` (largest delay 256000 < 300000); configure a lower `maxDelayMs`/higher `baseDelayMs` and assert the capped `nextAt`.
  - Non-blocking: HEAD for the SSE mode goes through the capture response and `sendHead`, which sends `content-length: 0` while the GET is chunked; state the accepted HEAD header set.
  - Non-blocking: a callback update through `store.update` still bumps the job's `updatedAt` (`src/store.mjs:741`), changing a terminal batch's aggregate `updatedAt`; state whether that is intended.
  - Non-blocking: the first-selection rule "sets nextAt = now in the same store update" (line 80) does not say which update; either drop it or pin it.
  - Non-blocking: `event: end` and `event: timeout` have no pinned data or exact frame bytes.
  - Non-blocking: a retried job may deliver both the failure callback and the later success callback (new deliveryId per terminal sequence); document that in the owner doc.

- dispatch review #review-pdf-wi9-20261222-3-e2f5b8c1 to pdf-wi9-reviewer
- 2026-12-22：iteration 3，共识 pass #review-pdf-wi9-20261222-3-e2f5b8c1
  - All ten iteration-2 blockers are now addressed in the plan text: config names/defaults are single-sourced, the signed `since` parser is pinned for route and client, a stale delivery writes nothing, `onSettled({id,result})` plus creation order/metrics/shutdown are pinned, `stop()` is idempotent and aborts the in-flight fetch, client follow has no default abort, `readEvents` has a `final` mode, `jobPaths(record).eventPath` is a Phase 1 target, `callbackUrl` registry entries are pinned, and the live probe deterministically asserts the dead-letter entry.
  - Residual (callbacks proof contradicts the stale rule): line 89 still says the test covers "recording `stale`", while line 83 now says a stale delivery writes NOTHING; assert that a retry during the POST leaves the callback pending (and an expire leaves it expired), and drop the `stale` expectation.
  - Residual (`readEvents` API): line 55 assigns jobId equality, a warning, and terminal-end behavior to `readEvents(eventPath,{since,final})`, which receives neither the job id nor the job record/status; either add `{jobId, isTerminal, log}` options or move those checks into the SSE loop.
  - Residual (regex escaping): line 56 writes `^-?\\d+$`; in a JS regex literal two backslashes match a literal backslash plus `d`, not a digit - use `/^-?\d+$/` (the required `-1` test would catch it).
  - Residual (metrics wiring): line 85 says `metrics.snapshot` receives `callbacks`, but `getMetrics` lives inside `createJobsService` (`src/jobs.mjs:1124-1127`) and the plan does not say how the dispatcher status reaches it (for example a `callbacks` option); pin that path.
  - Residual (proof commands): Phase 1 (line 64) and Phase 3 (line 103) omit `tests/store.test.mjs`, although both phases add store proof there.
  - Residual (`maxDelayMs` cap proof): with defaults and `maxDeliveries: 10` the largest delay is 256000 < 300000, so the cap can never be observed; configure a lower `maxDelayMs` (and/or a higher `baseDelayMs`) in that test.
  - Residual (4 KiB cap assertion): accumulate-then-cancel is pinned, but `lastError` carrying only the status does not prove the read stopped at 4 KiB; have the receiver observe the client cancel, or expose a consumed-bytes counter.
  - Residual (HEAD header set): SSE HEAD goes through the capture response and `sendHead`, which sends `content-length: 0` while the GET is chunked; state the accepted HEAD headers.
  - Residual (updatedAt / nextAt): a callback update bumps `job.updatedAt` (`src/store.mjs:741`), changing a terminal batch's aggregate `updatedAt`, and "sets nextAt = now in the same store update" (line 80) still does not say which update.
  - Residual (per-sequence callbacks): a retried job can deliver both the failure callback and the later success callback (new deliveryId); document that in the owner doc.
  - Residual (event frames): `event: end` and `event: timeout` have no pinned exact frame bytes or data.

## Verification

- payload cf2aa5407fef110cf08eac7aa9713903977b00bf7d239f65ac3fab6c1ad14f13 base=5538ee986bc8c38b0719171fb57e742ceed0948f paths=["docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/plans/pdf-pipeline-service/2026-12-22-0900-wi9-events-callbacks-plan.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/client.mjs","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/callbacks.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/events.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/metrics.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/runner.mjs","tools/pdf-pipeline/src/store.mjs","tools/pdf-pipeline/src/worker.mjs","tools/pdf-pipeline/tests/callbacks.test.mjs","tools/pdf-pipeline/tests/client.test.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/events.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/metrics.test.mjs","tools/pdf-pipeline/tests/runner.test.mjs","tools/pdf-pipeline/tests/store.test.mjs","tools/pdf-pipeline/tests/worker.test.mjs"]
- pass test pdf-wi9-verify-20261222-1 exit=0 payload=cf2aa5407fef110cf08eac7aa9713903977b00bf7d239f65ac3fab6c1ad14f13
- pass doc-hygiene pdf-wi9-verify-20261222-2 exit=0 payload=cf2aa5407fef110cf08eac7aa9713903977b00bf7d239f65ac3fab6c1ad14f13
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 409 tests, 409 pass, 0 fail, exit 0
- evidence proof-phase-1: `node --test tools/pdf-pipeline/tests/events.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs` → 87 tests, 87 pass
- evidence proof-phase-2: `node --test tools/pdf-pipeline/tests/callbacks.test.mjs tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/config.test.mjs tools/pdf-pipeline/tests/store.test.mjs tools/pdf-pipeline/tests/worker.test.mjs tools/pdf-pipeline/tests/runner.test.mjs tools/pdf-pipeline/tests/metrics.test.mjs` → 215 tests, 215 pass
- evidence proof-phase-3: `node --test tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/client.test.mjs` → 104 tests, 104 pass
- evidence doc-hygiene: `npm run check:docs` → exit 0
- evidence live-probe: exact Phase 4 probe → job `job_20261222021201_047127ad`, callback `job.succeeded` with job status `succeeded`, receiver HMAC verdict `ok=true` (delivery `dlv_20261222021201_4e70a7c3`), `events?since=-1` returned seq 0/1/2, `/v1/deadletter` total=1 containing the cancelled job

## Closure

- dispatch audit #audit-pdf-wi9-20261222-1-3b7d5e92 to pdf-wi9-auditor
- accepted #audit-pdf-wi9-20261222-1-3b7d5e92: independently verified 409/409 tests green in 5 consecutive runs with no flakes or hangs, npm run check:docs exit 0, payload digest reproduced exactly over the 28 whole-file paths, WI9 roadmap still unticked, and the recorded scoped proof counts (87/87, 215/215, 104/104) reproduced; own probes confirmed signed 2xx delivery, exact backoff, redirect refusal, timeout, retry-during-POST, expire-without-POST, restart recovery, SSE replay/follow/heartbeat/timeout/abort/HEAD and dead-letter cursor/total semantics; shared log append excluded from the payload is an accepted shared-surface residual (mixed ownership in docs/logs/2026/12-22.md) payload=cf2aa5407fef110cf08eac7aa9713903977b00bf7d239f65ac3fab6c1ad14f13 ownership=whole-files

## Deferred But Adjudicated

### Batch-level callback delivery

- Classification: `optimization candidate`
- Why Not Blocking Closure: per-child callbacks cover the notification need; a single aggregate callback would need its own delivery identity and replay semantics.
- Successor Required: `yes`
- Reopening event: an operator wants one notification for a whole batch instead of one per file.
