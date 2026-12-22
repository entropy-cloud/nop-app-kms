---
status: active
mission: pdf-pipeline-service
work-item: M3-WI10
verify: [test, doc-hygiene]
---

# 2026-12-22-1100-wi10-publication-acceptance-plan M3-WI10 KMS integration and final acceptance

> Source: roadmap `docs/roadmaps/pdf-pipeline-service-roadmap.md` M3-WI10
> Related: `docs/architecture/pdf-pipeline-service.md` (§KMS Integration), `docs/architecture/knowledge-query.md` (retrieval handoff), `docs/architecture/ingest-pipeline.md` (the wrapped CLI)

## Current Baseline

- The service executes jobs, packages deterministic ZIPs, serves results/files/events, manages the queue, enforces auth/limits/metrics, ships deploy assets and a client, and accepts multipart batches. Nine of ten roadmap work items are delivered.
- There is no publication: a succeeded workdir stays under the job directory, `result.published` is always null, and nothing refreshes the query index.
- Real-stack evidence so far: the service ran the real CLI through S0 end to end; a direct CLI probe of `tcp-ip-programming-manual.pdf` with a classifier override reached S2 in 542 s (286 pages converted by MinerU); a generated 3-page PDF without an override halts at S1 with class E (a designed halt).
- The query indexer is `tools/knowledge-query/index.ts` (`--target`, `--corpus`, `--root`), owned by the query service; the pipeline service only hands off.
- `analyzed/` is a protected data plane: publication must be opt-in and must never overwrite an existing target.

## Goals

- Add opt-in publication of a succeeded workdir into the analyzed corpus with an explicit conflict policy and an optional retrieval-index handoff.
- Record the publication outcome in the job result without ever changing the pipeline's succeeded status.
- Add an admin publication route and a client verb so a failed handoff can be retried.
- Run the final acceptance: real-stack upload → wait → download → ZIP inspection (MinerU + model classifier), plus restart, cancel and concurrency drills.
- Produce the acceptance report, refresh the context/codebase map, and close the roadmap.

## Non-Goals

- No change to the query service's indexer or index format; the handoff is a configured command.
- No automatic deletion of published workdirs, no overwrite of an existing analyzed target.
- No new queue semantics; publication is not a second job state.
- No work outside this roadmap's owner docs.

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/pdf-pipeline-service.md`, `docs/architecture/knowledge-query.md` (handoff pointer only)
- Skill Selection Basis: none apply. Node ESM, child processes, `node:test`; no git state change, Office document, desktop UI or DSH plugin.

## Infrastructure And Config Prereqs

- Node >= 25, zero dependencies; tests use temp roots, port 0, the fake ingest CLI and per-test `{timeout: 30000}`.
- Real-stack probes (Phase 3) need the running MinerU and oMLX services documented in `docs/context/public-tool-locations.md`; they are slow (about 9 minutes for the 286-page manual through S2) and use a temp analyzed root, never the real `analyzed/`.
- New validated config: `publish: {enabled:false, analyzedRoot:"analyzed", onConflict:"fail", index:{enabled:false, command:[], timeoutMs:1800000, routeTimeoutMs:20000}}` and the `PDF_PIPELINE_ANALYZED_ROOT` env override for `publish.analyzedRoot` (the owner doc already documents it; config.mjs/config.test.mjs are Targets) (`onConflict` ∈ `fail|suffix`; `index.enabled` with an empty command is a `ConfigError`).
- Verification key bindings:
  - `test` → `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`
  - `doc-hygiene` → `npm run check:docs`
- Rollback: remove the publication module/route/config and the report; the analyzed corpus is untouched when publication was never enabled.

## Phase 1 — Publication contract and worker handoff

Targets: `tools/pdf-pipeline/src/publish.mjs`, `tools/pdf-pipeline/src/job.mjs`, `tools/pdf-pipeline/src/worker.mjs`, `tools/pdf-pipeline/config.default.json`, `tools/pdf-pipeline/src/config.mjs`, `tools/pdf-pipeline/tests/publish.test.mjs`, `tools/pdf-pipeline/tests/config.test.mjs`, `tools/pdf-pipeline/tests/worker.test.mjs`

- [x] Record shape: `result.published: null | {status:'succeeded'|'failed', target:string, at:ISO, index:{status:'skipped'|'succeeded'|'failed', exitCode:int|null, durationMs:int, error:string|null}, error:string|null}`. The error fields use ONLY the closed enum `target-exists|copy-failed|index-failed|index-timeout|index-spawn-failed|publication-changed|unknown`; `validateJobRecord` validates it, and raw filesystem errors, stderr tails and paths are NEVER stored (they go to the log with the job id). `toJobResource` clones the result, so the enum is the only error text a client sees. No filesystem path is stored (the operator knows `analyzedRoot/target`).
- [x] Add `src/publish.mjs`: `publishJob({store, job, config, log, now, spawnImpl = spawn})` → the updated record clone:
  - Disabled → returns the job unchanged.
  - Copy: `<analyzedRoot>/<target>` resolved with `resolveRepoPath`; an existing destination follows `onConflict`: `fail` → `status:'failed'`, `error:'target-exists'`; `suffix` → the base is trimmed so `base + '-' + id8` fits the 64-character `TARGET_RE`, the final target is re-validated, and an existing suffixed target tries `<base>-<id8>-<n>` for n=1..3 before failing `target-exists`. The copy goes to a UNIQUE `<dest>.tmp.<pid>.<8 hex>` with `fs.cp({recursive:true, force:false, errorOnExist:true})` then `rename` to `<dest>`; a rename EEXIST is a conflict; a failure removes only this call's staging dir.
  - Index handoff (only after a successful copy): when `index.enabled`, substitute each argv element `{target}`, `{repoRoot}`, `{analyzedRoot}` (absolute analyzed root), `{analyzedPath}` (absolute published dir), spawn `spawnImpl(command[0], rest, {cwd: REPO_ROOT, env: process.env, stdio:['ignore','pipe','pipe']})` with a timer of `index.timeoutMs` on the automatic path and `min(index.timeoutMs, index.routeTimeoutMs)` on the manual route, SIGKILL on expiry, capture at most 4 KiB of the tail, and record `{status, exitCode, durationMs, error}`. A missing command is a ConfigError at startup. An index failure never changes `status` (the copy outcome).
  - The update goes through `store.update` (status unchanged, `result` replaced). A publication failure is recorded and logged, never thrown to the worker.
- [x] Worker: after `finish(succeeded)` (the ZIP exists), if `publish.enabled`, call `publishJob` and keep the worker slot until it returns. Document that `maxJobDurationMs` bounds the child only and the handoff is bounded by `index.timeoutMs`.
- [x] `src/publish.mjs` exports `createPublisher({store, config, log, now, spawnImpl = spawn})` → `{publish(job), publishIndexOnly(job)}` guarded by a PER-JOB promise-chain mutex (one publication per job at a time; `server.mjs` creates one publisher and passes it to both the worker and the jobs service). Concurrent requests therefore serialize: the first copies and records, the second observes `succeeded` and answers 409 (or retries the index). The CAS write stays as a second guard. `publishJob` takes the record read back AFTER `finish`; the copy source is `<jobDir>/work/<result.workdir>` (already schema-validated); all filesystem and child-process I/O happens OUTSIDE the store mutex; the record is written by exactly one `store.update` at the end whose mutator compare-and-sets the observed `published.target`/`status`/`index.status`.
- [x] Decision: the service is the single index authority for service runs. For a DEFAULT-profile job (no profile config) the worker writes a JSON overlay `<jobDir>/service-overlay.json` = `{"retrieval":{"index":false}}` and passes `--config <overlay>`; JSON is valid YAML, so the pipeline's loader accepts it. For a NAMED profile the service cannot merge without a YAML parser, so the profile config MUST set `retrieval.index:false` - a documented operator requirement, and the acceptance override does it. The service's publication index command is the only handoff. Residual: a misconfigured profile could still trigger the pipeline's own handoff; the owner doc states the requirement explicitly.
- [x] Decision: the copy is always a copy, never a move. The job keeps its workdir so `/result`, `/files` and `/files/{path}` stay valid after publication. Alternative (move to save disk) rejected: it silently breaks the delivery contract.
- [x] Proof: `tests/publish.test.mjs` covers disabled, copy into a temp analyzed root with byte-identical files, conflict fail/suffix, temp-dir cleanup on failure, index stub invoked with substituted argv (the stub writes its argv to a file), index exit non-zero recorded with `status:'succeeded'`, index timeout recorded, and no path in the record.
- [x] Proof: `tests/config.test.mjs` covers every `publish.*` default/range and the enabled-with-empty-command `ConfigError`.
- [x] Proof: `tests/worker.test.mjs` covers a succeeded job with publication enabled (record updated, status still succeeded) and a publication failure (record `published.status:'failed'`, job still succeeded, no exception).
- [x] Proof: `node --test tools/pdf-pipeline/tests/publish.test.mjs tools/pdf-pipeline/tests/config.test.mjs tools/pdf-pipeline/tests/worker.test.mjs` exits 0.

Exit Criteria:

- [x] A succeeded job can be published once into the corpus with an explicit conflict policy.
- [x] Publication never changes the job's succeeded status and never overwrites a target.
- [x] The index handoff is recorded, bounded and retryable.

## Phase 2 — Admin publication route and client verb

Targets: `tools/pdf-pipeline/src/publish.mjs`, `tools/pdf-pipeline/src/jobs.mjs`, `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/client.mjs`, `tools/pdf-pipeline/tests/jobs-api.test.mjs`, `tools/pdf-pipeline/tests/client.test.mjs`

- [x] Route `POST /v1/jobs/{id}/publish` scope `queue:admin`, operationId `publishJob`, no query: only a `succeeded` job; if `published.status === 'succeeded'` and `published.index.status === 'succeeded'` → 409 `conflict {reason:'already-published'}`; the state table is: `published` null or `status:'failed'` → full publication; `status:'succeeded'` and `index.status:'succeeded'` → 409 `already-published`; `status:'succeeded'` and `index.status:'skipped'|'failed'` with index enabled → index-ONLY for the recorded target (no copy, target/status untouched); `status:'succeeded'` and index disabled → 409 `conflict {reason:'index-disabled'}`. The record write uses a store.update mutator that compares the observed `published.target`/`status`/`index.status` and aborts with 409 `conflict {reason:'publication-changed'}` when another publication changed them (no clobber). Returns 200 `{job}` with the updated resource; 400/404/409 as usual.
- [x] Public resource: `result.published` is projected as-is (it has no path); `toJobResource` adds no new link in this phase (the route is admin-facing and documented in capabilities/OpenAPI only).
- [x] Client: `publish <id>` prints the envelope; `--json` verbatim.
- [x] Proof: `tests/jobs-api.test.mjs` adds a succeeded job with publication disabled/manual: 200 published, already-published 409, index-only retry after a failed index (copy called once), two concurrent publish requests → one 200 and one 409 with the successful record intact, non-succeeded 409, unknown 404.
- [x] Proof: `tests/client.test.mjs` adds the `publish` verb (method/path and JSON payload).
- [x] Proof: `node --test tools/pdf-pipeline/tests/jobs-api.test.mjs tools/pdf-pipeline/tests/client.test.mjs` exits 0.

Exit Criteria:

- [x] An operator can publish or repair a handoff without re-running the conversion.
- [x] The route cannot duplicate a published copy.

## Phase 3 — Real-stack acceptance and resilience drills

Targets: `docs/plans/pdf-pipeline-service/2026-12-22-1100-wi10-publication-acceptance-plan.md`, `tools/pdf-pipeline/tests/lifecycle.test.mjs`, `tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs`

- [x] Proof A (real models, designed halt): `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode halt` - the committed zero-dependency probe generates the same 3-page outline PDF the baseline halt evidence was recorded with, using `tools/ingest-pipeline/tests/helpers/build-pdf.mjs`, starts `server.mjs serve --port 0` with a temp data root, uploads it with `until=S1`, waits for terminal, and asserts `failed` / `pipeline-halt` / `exitCode:2` / non-empty `details.workitems`, the preserved `state.yaml` and workitems, and `GET /result` 409 `result-unavailable`.
- [x] Proof B (real MinerU, conversion slice): `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode mineru --source /Volumes/data/projects/coblab-tal/docs/input/source-spec-tal/tcp-ip-programming-manual.pdf` - the probe writes a classifier-override YAML for `tcp-ip-programming-manual` (documented provenance reason), a service config with `pipeline.profiles.real-manual`, `publish.enabled:true`, a temp `analyzedRoot`, `retrieval.index:false`, a 1800000 ms job duration and an index STUB script that records argv, starts the service on port 0, uploads with `profile=real-manual&until=S2`, polls until `status==='succeeded' && result.published!==null`, downloads the ZIP, asserts `conversion/full.md` (286 pages) + `state.yaml`, runs `unzip -t`, and asserts the temp analyzed copy and the stub argv containing the temp analyzed root. The probe prints one JSON evidence object and always kills its server in `finally`. It is skipped by the default suite unless the env is set (it takes about 9 minutes).
- [x] Proof C (restart recovery + resume): fake CLI `hold` writing its pid to a marker, start a job, `kill -9` the server, kill the marker pid if still alive (`t.after` covers it), restart on the same data root, assert `failed worker-lost` with `resumable:true` within 30 s, `POST /v1/jobs/{id}/retry`, and assert the fake CLI recorded `--resume` within 60 s (state.yaml present).
- [x] Proof D (running cancel): fake CLI `hang` with `FAKE_INGEST_IGNORE_TERM=1`, `DELETE /v1/jobs/{id}` → 202, then terminal `cancelled` within `killGraceMs + 10 s`; the TERM marker exists.
- [x] Proof E (concurrency): `workers.concurrency: 2`, create THREE `hold` jobs, assert two are `running` with overlapping marker timestamps and the third is `queued` within 10 s.
- [x] Every proof runs in temp roots on port 0, uses bounded polling with an explicit deadline, and leaves no server or child process behind (`t.after`).
- [x] Record each proof's exact command, duration, job ids, exit status and key artifacts under `## Verification`.

Exit Criteria:

- [x] The real stack (MinerU + model classifier) ran through the service and the designed halt was classified, not crashed.
- [x] Restart, retry-with-resume, running cancel and concurrency behave as documented.
- [x] No probe touched the real `analyzed/` or the real query index.

## Phase 4 — Final documentation, acceptance report and roadmap close

Targets: `docs/architecture/pdf-pipeline-service.md`, `docs/architecture/knowledge-query.md`, `docs/context/project-context.md`, `docs/context/codebase-map.md`, `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md`, `docs/logs/2026/12-22.md`, `tools/pdf-pipeline/README.md`, `tools/pdf-pipeline/tests/runner.test.mjs`

- [x] Update the owner doc in place: publication contract and config (`index.enabled`, `routeTimeoutMs`, `onConflict`), the path-free `published` result shape and error enum, the manual route state table, acceptance evidence pointers, and the index handoff example with the correct corpus flag (`node tools/knowledge-query/index.ts --target <target> --corpus <analyzedRoot> --root <repo>`). Reconcile §KMS Integration: copy-only, `index.enabled` (not a boolean `publish.index`), publication failures recorded in `result.published` (never a `publish-failed` job error), and the single-index-authority rule. Update `docs/architecture/knowledge-query.md` with the service handoff pointer and add it to Targets; the `PDF_PIPELINE_ANALYZED_ROOT` override is now implemented, so that row stays.
- [x] Update `docs/context/project-context.md` (the PDF pipeline service is part of the backend baseline and its verification command) and `docs/context/codebase-map.md` (publish module/route rows, report location).
- [x] Write `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md`: environment, what was run with exact commands, the evidence table (A–E), what was NOT run (real `launchctl`/`systemctl` install, real production LAN exposure, full S3–S6 on a new PDF) with reasons, residual risks and the roadmap verdict.
- [x] Append a WI10 entry to the top of `docs/logs/2026/12-22.md` with decisions and evidence.
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exits 0.
- [x] Proof: `npm run check:docs` exits 0.

Exit Criteria:

- [x] Owner doc, context, codebase map, report and log agree with the delivered service.
- [x] The acceptance report separates proven behavior from operator-only steps.
- [x] Every roadmap work item is delivered, which lets the coordinator tick M3-WI10 and run the roadmap completion summary.

## Execution

- Executor: pdf-wi10-executor

## Draft Review Record

- dispatch review #review-pdf-wi10-20261222-1-5a7c3e28 to pdf-wi10-reviewer
- 2026-12-22：iteration 1，共识 reject #review-pdf-wi10-20261222-1-5a7c3e28
  - Blocking (Proof A): "the ZIP is still downloadable" is false for a halt. `worker.mjs:346-376` packages only on exit 0, `jobs.mjs:334-339` refuses `/result` unless status is `succeeded`, and `toJobResource` (`jobs.mjs:202-205`) adds result/files links only for `succeeded`. Required fix: assert the failed record plus 409 `result-unavailable` and the retained workdir, and move ZIP inspection into the succeeded proof.
  - Blocking (Proof B race): publication is planned after `finish(succeeded)`, so waiting for `succeeded` returns before `result.published` exists. Required fix: poll `GET /v1/jobs/{id}` until `result.published` is terminal (bounded deadline), then assert the copy and index argv.
  - Blocking (index handoff target): `tools/knowledge-query/index.ts` takes `--root` (repo root) and `--corpus` (corpus dir) (`index.ts:28-36,89-91`); the plan's tokens are `{target}`, `{repoRoot}`, `{analyzedPath}`, and Phase 4 documents `--target <target> --root <repo>`, which walks the real `analyzed/` and writes the real `index-data/`. Required fix: add `{analyzedRoot}` and document `--corpus {analyzedRoot}`, keep acceptance on a stub or temp index root, and correct the owner-doc example.
  - Blocking (index-only retry unpinned + record clobber): `publishJob` has no index-only mode and `src/publish.mjs` is not a Phase 2 target; if `published.status=succeeded` and `index.status=skipped` (or the index is now disabled), the route falls through to `publishJob`, whose copy sees the existing target and writes `published.status=failed` over the successful record; concurrent POSTs or worker+POST interleave because the check sits outside `store.update` (`store.mjs:759-800`). Required fix: pin a state table (index succeeded→409; index failed and enabled→index-only; skipped/disabled→explicit 409 or index-only with a recorded reason), add the index-only entry point and its target, and make read-check-write atomic (per-job guard or mutator).
  - Blocking (path leak): `toJobResource` clones `result` verbatim (`jobs.mjs:226`); raw `fs.cp`/rename errors and the 4 KiB index stderr tail can contain `<analyzedRoot>/<target>` or `{analyzedPath}`, while the shape only says `error:string|null`. Required fix: pin a closed path-free vocabulary (`target-exists`, `copy-failed`, `index-exit-<n>`, `index-timeout`), forbid storing stderr tails in the record, validate the shape, and keep tails in `worker.log`.
  - Blocking (suffix contract): `TARGET_RE` is max 64 chars (`job.mjs:16`), so `<target>-<id8>` can reach 73 and the suffixed path can itself exist; `validateJobRecord` would then reject the record after the copy is already on disk. Required fix: trim the base before appending, apply `TARGET_RE` to the final target, and define the exhausted-suffix outcome.
  - Blocking (publishJob inputs and locking): the plan never pins the copy source (`<jobDir>/work/<result.workdir>` via `store.jobPaths`) or that the post-finish record is passed (the pre-finish record has `result:null`), and doing copy/index inside a `store.update` mutator would hold the store mutex for up to `index.timeoutMs` (`store.mjs:759-769`). Required fix: pin source derivation, the record, and "I/O outside the mutex; `store.update` only writes the result".
  - Blocking (real-stack proofs not cold-runnable): A/B give no exact server start/port discovery/upload/poll/download commands; B pins no classifier-override YAML (`models.classifier.overrides` match/class/reason), no profile registration, no index stub, no env (`MINERU_HOME`/`KMS_SHARED_ROOT`; `.env` is absent in this checkout) and no cleanup. A also says "3-page" while the cited WI4 command (`2026-12-22-0300-wi4-runner-delivery-management-plan.md:168`) builds 2 pages. Required fix: inline exact commands or a committed probe script, with the page count corrected.
  - Blocking (C/D/E test details): D says `hang` is TERM-ignoring, but the fixture ignores TERM only with `FAKE_INGEST_IGNORE_TERM=1` (`fake-ingest.mjs:40,127-128`); C's `kill -9` orphans the `hold` child (identifiable only by its marker pid) with no pinned `t.after` kill; E says "never a third" without creating a third job; C/D deadlines are unstated. Required fix: set the env, pin orphan cleanup via the marker pid, create the third job, and give each proof a deadline above `killGraceMs`.
  - Blocking (index ownership duplicated): the ingest CLI already runs a retrieval handoff after S5 with its own `retrieval.index/command/args/timeout-ms` (`tools/ingest-pipeline/cli.mjs:178-255`; `config.default.yaml:104-113`; `docs/architecture/ingest-pipeline.md:38`), and its default command has no `--corpus`, so a full run indexes the real corpus. The plan adds a second handoff without saying which owns it or disabling the first. Required fix: state the ownership split and how service runs configure or disable the ingest handoff.
  - Blocking (owner-doc drift not fully routed): `docs/architecture/knowledge-query.md` is a Task Route owner doc but is absent from Phase 4 Targets; the owner doc already documents `PDF_PIPELINE_ANALYZED_ROOT` (`pdf-pipeline-service.md` §Configuration) although `config.mjs` has no such override; §KMS Integration says "moved (or copied)", a boolean `publish.index` and a `publish-failed` conflict, while the plan decides copy-only, `index.enabled`, and never uses `error.reason: publish-failed` (`job.mjs:47` keeps it in the closed set). Required fix: add `knowledge-query.md` to Phase 4 (or state no update required), decide the env override, and explicitly reconcile §KMS Integration and the error vocabulary.
  - Blocking (route duration): the admin route runs the handoff inline while `publish.index.timeoutMs` defaults to 1800000 (30 min), but the client's default request timeout is 30 s (`client.mjs` `DEFAULT_REQUEST_TIMEOUT_SEC`) and the server shutdown grace is 10 s. Required fix: pin the route semantics (202 + poll, or a documented client `--request-timeout`) and the shutdown behavior for an in-flight publication.

- dispatch review #review-pdf-wi10-20261222-2-8c4b6d09 to pdf-wi10-reviewer
- 2026-12-22：iteration 2，共识 reject #review-pdf-wi10-20261222-2-8c4b6d09
  - Confirmed fixed: Proof A (line 95) now asserts failed/pipeline-halt/exit 2/workitems, the preserved workdir and GET /result 409 result-unavailable; Proof B (line 96) now polls succeeded AND result.published !== null before downloading.
  - Still blocking (index target; only partially fixed): the acceptance stub is correct, but line 60 still has no {analyzedRoot} token and Phase 4 line 113 still documents `node tools/knowledge-query/index.ts --target <target> --root <repo>`. `index.ts:89-91` resolves `--corpus` (default from config) while `--root` is only the repo root, so that operator command walks the real analyzed/ and writes the real index-data/. Required fix: add {analyzedRoot} (or {corpus}), document `--corpus {analyzedRoot}`, and keep the acceptance stub.
  - Still blocking (index-only retry/clobber; only partially fixed): line 79's compare-and-set prevents a plain concurrent clobber, but (a) the index-only entry point is still unpinned and `src/publish.mjs` is still not a Phase 2 target (line 77), (b) `published.status=succeeded` with `index.status=skipped` (or the index now disabled) still falls through to `publishJob` and rewrites the successful record as target-exists, (c) `<dest>.tmp.<pid>` is not unique, so two concurrent publications of one target in one process share the temp dir and one failure can remove it under the other. Required fix: pin the state table and index-only API, add its target, and make copy + record decision one guarded operation with a unique temp path.
  - Still blocking (path leak; unchanged from iteration 1 line 138): `toJobResource` clones result verbatim (`jobs.mjs:226`) and raw fs/index-tail errors can carry `<analyzedRoot>/<target>`, while the shape still only says `error:string|null`. Required fix: pin a closed path-free vocabulary, forbid stderr tails in the record, and validate it.
  - Still blocking (suffix contract; unchanged from line 139): `TARGET_RE` is max 64 (`job.mjs:16`), `<target>-<id8>` can reach 73 and can itself exist. Required fix: trim the base, validate the final target, and define the exhausted-suffix outcome.
  - Still blocking (publishJob inputs/locking; unchanged from line 140): the copy source (`<jobDir>/work/<result.workdir>`), the post-finish record, and "I/O outside the store mutex" are still unpinned. Required fix: pin all three.
  - Still blocking (real-stack cold start; unchanged from line 141): no exact start/port/upload/poll/download commands, no classifier-override YAML, profile registration, index stub, env or cleanup; line 95 still says "3-page" while the cited WI4 command (WI4 plan:168) builds 2 pages. Required fix: inline exact commands or a committed probe script and correct the page count.
  - Still blocking (C/D/E; unchanged from line 142): `FAKE_INGEST_IGNORE_TERM` is still unset for the TERM-ignoring hang, C's orphaned hold child has no pinned marker-pid kill, E creates no third job, and deadlines are unstated. Required fix: pin them with deadlines above killGraceMs.
  - Still blocking (index ownership; unchanged from line 143): the ingest CLI's own post-S5 retrieval handoff (`tools/ingest-pipeline/cli.mjs:178-255`) is still not reconciled or disabled, so a full run can index twice against the real corpus. Required fix: state the ownership split.
  - Still blocking (owner-doc drift; unchanged from line 144): `knowledge-query.md` is still absent from Phase 4 targets, `PDF_PIPELINE_ANALYZED_ROOT` is still documented but unimplemented, and §KMS Integration's move/index/publish-failed wording is still unreconciled. Required fix: route each one explicitly.
  - Still blocking (route duration; unchanged from line 145): the inline handoff can run 30 min against a 30 s client timeout and 10 s shutdown grace. Required fix: pin 202+poll or a documented request timeout and shutdown behavior.

- dispatch review #review-pdf-wi10-20261222-3-6d8f1b42 to pdf-wi10-reviewer
- 2026-12-22：iteration 3，共识 reject #review-pdf-wi10-20261222-3-6d8f1b42
  - Blocking (Proof A input/evidence mismatch): line 17 records the halt for a 3-page PDF, but line 97's probe generates a 2-page one; S1 is a model decision and there is no class-E evidence for the 2-page input, so the proof can stop at S1 with exit 0 and fail its own assertions. Required fix: pin the exact input with recorded halt evidence (a 3-page `buildPdf` call) or re-establish the 2-page halt before relying on it; if a forced-E override is used, record its provenance and say the halt is operator-ruled.
  - Blocking (single-index-authority cannot land as written): line 64 disables the ingest post-S5 handoff in every service profile/config, but `worker.mjs:119-124` passes `--config` only when `profile !== 'default'`, so default-profile jobs keep `retrieval.index:true`; and line 98 puts `retrieval.index:false` in the "service config", which `validateConfig` ignores (it is an ingest YAML key read at `tools/ingest-pipeline/cli.mjs:200-205`). Required fix: put `retrieval.index:false` in the real-manual ingest YAML and every shipped profile, and state how default-profile runs are covered (e.g., always pass a service-owned ingest config); otherwise narrow the decision to profiled runs and record the default gap.
  - Blocking (concurrent publication can lose a success): both full publications copy to unique staging dirs and one rename wins; if the loser's CAS write lands first, the winner aborts `publication-changed` and the record says failed while the analyzed copy exists. In suffix mode a later retry then creates a second copy, breaking the "cannot duplicate" exit criterion. The test's "one 200 and one 409 with the successful record intact" is ordering-dependent. Required fix: serialize full publication per target (in-process promise mutex) or make the CAS re-read and reconcile (record success when the copy is present and owned), and pin the test ordering.
  - Non-blocking (Phase 4 Targets): line 115 orders the update of `docs/architecture/knowledge-query.md` "and add it to Targets", but Targets line 113 still omits it. Add the path to Targets now (and drop the instruction), or record "No owner-doc update required".
  - Non-blocking (suffix probes): the base is trimmed to fit `base + '-' + id8`, but the `-<n>` probes add two more characters and can exceed the 64-char `TARGET_RE`; reserve room for the longest suffix or re-trim per probe.
  - Non-blocking (rename semantics): POSIX `rename` of a directory onto a non-empty directory fails `ENOTEMPTY`, not `EEXIST`; treat both as `target-exists` so the record is accurate.
  - Non-blocking (dead error reason): `job.mjs:47` and owner-doc §Job resource still list `publish-failed` although the plan declares it never occurs; remove it or mark it reserved in the same doc/code change.
  - Non-blocking (index child env): the index child inherits `process.env` including `PDF_PIPELINE_TOKEN` and the callback secret, unlike the ingest child which strips them (`worker.mjs:131-134`); strip the same names.
  - Non-blocking (override source): the exact classifier override (match `tcp-ip-programming-manual`, class A, provenance reason) already exists in `analyzed/tcp-ip-programming-manual/classify.yaml`; cite it instead of leaving the probe to invent one.

- dispatch review #review-pdf-wi10-20261222-4-9e2a5c71 to pdf-wi10-reviewer
- 2026-12-22：iteration 4，共识 pass #review-pdf-wi10-20261222-4-9e2a5c71
  - Residual (Proof A input): "the same 3-page outline PDF" is still not pinned by content; the baseline line is the only evidence. Record the exact `buildPdf` call and the observed class in `## Verification`, and keep a documented fallback (override-to-E with provenance) if the model does not halt.
  - Residual (mutex re-check): `publish(job)` receives a snapshot, so the stated "second observes succeeded" requires the state table to be re-applied INSIDE the per-job mutex before any copy. Pin that, and add a suffix-mode concurrent case (the current test uses `onConflict: fail`, where a second copy cannot duplicate).
  - Residual (overlay scope): line 64 does not say whether the JSON overlay is written only when `publish.enabled`; if unconditional, default-profile jobs lose the ingest handoff even when publication is off. State the intended behavior in the owner doc.
  - Residual (Targets): `server.mjs` (line 63) and `docs/architecture/knowledge-query.md` (line 115) are named in items but absent from their Phase Targets; add them or record "no update".
  - Residual (small contract edges): the `-<n>` suffix probes can exceed the 64-char `TARGET_RE`; POSIX rename conflict is `ENOTEMPTY` as well as `EEXIST`; `publish-failed` stays in `job.mjs:47`/§Job resource though declared unused; the index child inherits service tokens (`worker.mjs:131-134` strips them for ingest); and the classifier override already exists in `analyzed/tcp-ip-programming-manual/classify.yaml` and should be cited.

## Verification

- payload b353fafa4f094c1658bea8f4207eeed17bb68d4dfe94d5bb639c4e37cee34078 base=288afa8f6bce3f7eb8e963f31521274e24812c15 paths=["docs/architecture/knowledge-query.md","docs/architecture/pdf-pipeline-service.md","docs/context/codebase-map.md","docs/context/project-context.md","docs/plans/pdf-pipeline-service/2026-12-22-1100-wi10-publication-acceptance-plan.md","docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md","docs/roadmaps/pdf-pipeline-service-roadmap.md","tools/pdf-pipeline/README.md","tools/pdf-pipeline/client.mjs","tools/pdf-pipeline/config.default.json","tools/pdf-pipeline/server.mjs","tools/pdf-pipeline/src/config.mjs","tools/pdf-pipeline/src/contract.mjs","tools/pdf-pipeline/src/job.mjs","tools/pdf-pipeline/src/jobs.mjs","tools/pdf-pipeline/src/publish.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/src/worker.mjs","tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs","tools/pdf-pipeline/tests/client.test.mjs","tools/pdf-pipeline/tests/config.test.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/fixtures/fake-ingest.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs","tools/pdf-pipeline/tests/lifecycle.test.mjs","tools/pdf-pipeline/tests/publish.test.mjs","tools/pdf-pipeline/tests/runner.test.mjs","tools/pdf-pipeline/tests/worker.test.mjs"]
- pass test pdf-wi10-verify-20261222-1 exit=0 payload=b353fafa4f094c1658bea8f4207eeed17bb68d4dfe94d5bb639c4e37cee34078
- pass doc-hygiene pdf-wi10-verify-20261222-2 exit=0 payload=b353fafa4f094c1658bea8f4207eeed17bb68d4dfe94d5bb639c4e37cee34078
- evidence coordinator flake fix: `readMarkers` tolerated a marker caught mid-write and `fake-ingest` now writes markers atomically (tmp+rename); after the fix the full suite ran 10/10 green (440/440 each), on top of the 10/10 recorded after the runner onSettled wait fix.
- evidence test: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` → 440 tests, 440 pass, 0 fail, exit 0 (10 consecutive runs after the runner fix below)
- evidence test-repeat: the load-sensitive `runner.test.mjs` onSettled race (the hook runs after the terminal record write) was fixed test-only by waiting for `calls.length === 2`; 10 consecutive full-suite runs → 440/440 each, 0 failed runs
- evidence doc-hygiene: `npm run check:docs` → exit 0 (references 88 docs, timeliness 76 docs, garbled heuristic non-blocking)
- evidence drills: `node --test --test-name-pattern='restart recovery|running cancel|concurrency' tools/pdf-pipeline/tests/lifecycle.test.mjs` → 3 tests, 3 pass (C 462ms, D 755ms, E 544ms)
- evidence proof-a: `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode halt` → exit 0, job `job_20261222040520_6684e329`: failed / pipeline-halt / exit 2, workitems `["S0-crosscheck.yaml","S1-class-E.yaml"]`, workdir preserved, `/result` 409 `result-unavailable` (54 s wall)
- evidence proof-b: `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode mineru --source /Volumes/data/projects/coblab-tal/docs/input/source-spec-tal/tcp-ip-programming-manual.pdf` → exit 0, job `job_20261222033053_a2ef139f`: succeeded, published `tcp-ip-programming-manual` with index exit 0, 286 page anchors, `unzip -t` clean, index stub argv on the temp corpus (125229 ms)
- evidence acceptance-report: `docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md` (A-E evidence table, what was not run, residual risks)

## Closure

- dispatch audit #audit-pdf-wi10-20261222-1-4b9e6a27 to pdf-wi10-auditor
- accepted #audit-pdf-wi10-20261222-1-4b9e6a27: independently verified: payload digest reproduced exactly; 9 full-suite runs (8 consecutive + final) all exit 0 / 440 pass 0 fail; `npm run check:docs` exit 0; drills C/D/E 3/3 pass; own 15-case probe (temp analyzed roots, port 0, fake CLI) passed the publication contract (disabled no-op, byte-identical copy, conflict fail/suffix with 64-char trimming, scoped staging cleanup, full argv substitution, index failure/timeout without changing the copy, closed enum with no path or raw error in the record) and the live route state table (null/failed full, succeeded+succeeded 409 already-published, succeeded+failed index-only keeping the copy instant, index-disabled 409, concurrent POSTs one 200 one 409 with a succeeded record) plus worker handoff (succeeded kept, failure recorded, default-profile overlay argv, named profile passed unchanged); halt probe re-ran 2026-12-22 (job job_20261222044519_a406be85, 41 s): failed / pipeline-halt / exit 2, workitems S0-crosscheck.yaml+S1-class-E.yaml, /result 409 result-unavailable; the report's pinned 3-page halt PDF is 1917 bytes sha256 a90fb1e4... (recomputed) and the 286-page manual source was confirmed 286 pages; real analyzed/ and query index-data/ have no 2026-12-22 writes (tcp-ip target mtime 2026-12-07, index-data 2026-12-21); 28 payload paths reviewed as whole-file WI10 ownership, docs/logs/2026/12-22.md correctly excluded for mixed uncommitted ownership (the WI10 entry exists in the tree and must ride the next shared-surface commit), and roadmap M3-WI10 remains unticked for the coordinator. payload=b353fafa4f094c1658bea8f4207eeed17bb68d4dfe94d5bb639c4e37cee34078 ownership=whole-files

## Deferred But Adjudicated

### Full S3–S6 acceptance on a brand-new PDF

- Classification: `watch-only residual`
- Why Not Blocking Closure: the existing analyzed corpus already carries S3–S6 workdirs, and the acceptance drills prove S0–S2 on the real stack plus every service mechanism; re-running the slow image/summary stages adds hours without a new service contract.
- Successor Required: `no`
- Reopening event: a conversion or summary regression is suspected, or the pipeline's S3–S6 changes.
