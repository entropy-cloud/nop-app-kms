# PDF Pipeline Service Acceptance Record

- Date: 2026-12-22
- Work item: `M3-WI10` (KMS integration and final acceptance)
- Plan: `docs/plans/pdf-pipeline-service/2026-12-22-1100-wi10-publication-acceptance-plan.md`
- Owner doc: `docs/architecture/pdf-pipeline-service.md`

## Environment

| Fact | Value |
| --- | --- |
| Host | macOS (darwin), this machine |
| Node | `v25.3.0` |
| Repository | `/Volumes/data2/app/nop-app-kms` |
| Decision backend | oMLX `vllm-sr--d3-flash` at `http://127.0.0.1:8091` (running) |
| MinerU | `tools/ingest-pipeline/vendor/mineru-venv/bin/mineru` (4.0.12), `MINERU_HOME=/Volumes/data/kms-shared/mineru-home`, local parse mode `managed`, server started for the probe |
| Manual source | `/Volumes/data/projects/coblab-tal/docs/input/source-spec-tal/tcp-ip-programming-manual.pdf` (286 pages) |

Every probe used temp data/analyzed roots and a stub index command. The real `analyzed/` corpus and the real query index were not written: their mtimes are unchanged (corpus `2026-12-07`, `index-data/` `2026-12-21`).

## What Was Run

### Full service suite

```text
node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'
```

440 tests, 440 pass, 0 fail (about 15 s per run; 10 consecutive runs green). The new publication coverage lives in `publish.test.mjs` (15 tests), plus additions to `worker.test.mjs`, `config.test.mjs`, `jobs-api.test.mjs`, `client.test.mjs`, `discovery.test.mjs` and the restart/cancel/concurrency drills in `lifecycle.test.mjs`.

One load-sensitive test race surfaced in the repeated runs and was fixed test-only: `runner.test.mjs` waited for the second job's terminal record, which the worker writes before the runner's `settle()` invokes `onSettled`; the wait is now on the hook calls themselves (`calls.length === 2`). No product code changed. The drills own their spawned servers in a `finally`, so a completed or failed drill never leaves a hold child behind.

### Drills C/D/E (fake ingest CLI, temp roots, port 0)

```text
node --test --test-name-pattern='restart recovery|running cancel|concurrency' tools/pdf-pipeline/tests/lifecycle.test.mjs
```

| Drill | Test | Result | Observed |
| --- | --- | --- | --- |
| C restart recovery + resume | `restart recovery marks a running job worker-lost, retry resumes with --resume` | pass (462 ms) | `kill -9` of the server, restart on the same data root, `failed` / `worker-lost` / `resumable: true` within 30 s, `POST retry` 202, fake CLI recorded `resume: true` within 60 s |
| D running cancel | `running cancel: DELETE requests cancellation and the worker completes it` | pass (755 ms) | `DELETE` 202 with `cancelRequested: true`, terminal `cancelled` (actor `api`) within `killGraceMs + 10 s`, TERM marker present |
| E concurrency | `concurrency: two hold jobs run in parallel and the third stays queued` | pass (544 ms) | `workers.concurrency: 2`, two live hold children with overlapping start markers, `/v1/workers` `busy: 2`, third job `queued` within 10 s |

### Real-stack probe A/B

Both are committed in `tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs`; the default suite never picks it up (not `*.test.mjs`) and it also refuses unless `PDF_PIPELINE_ACCEPTANCE=1`.

| Proof | Command | Job id | Result | Duration |
| --- | --- | --- | --- | --- |
| A designed halt | `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode halt` | `job_20261222040520_6684e329` | exit 0: `failed` / `pipeline-halt` / `exitCode: 2`, workitems `["S0-crosscheck.yaml","S1-class-E.yaml"]`, `state.yaml` and workitems preserved, `GET /result` 409 `result-unavailable` | probe-measured 39.2 s (server start to halt), 54 s wall |
| B MinerU slice + publication | `PDF_PIPELINE_ACCEPTANCE=1 node tools/pdf-pipeline/tests/acceptance/real-stack-probe.mjs --mode mineru --source /Volumes/data/projects/coblab-tal/docs/input/source-spec-tal/tcp-ip-programming-manual.pdf` | `job_20261222033053_a2ef139f` | exit 0: `succeeded`; `result.published.status: succeeded`, target `tcp-ip-programming-manual`, index `succeeded` exit 0 (55 ms); 286 page anchors in `conversion/full.md`; `state.yaml` present; `unzip -t` clean; index stub argv carried the temp analyzed root and published path | 125229 ms (about 2 min 5 s), deadline 25 min |

Proof A input is pinned by content: the 3-page `buildPdf` outline fixture, 1917 bytes, sha256 `a90fb1e4350b7ffddd6b47691db5f096a5d3c23d72da44ce91fb59974c9750b9`. The observed S1 ruling was class E through a three-way vote (startlux A, arbiter E, tiebreaker E), i.e. a real model decision, not an override. If the model ever stops halting, the probe fails loudly; the documented fallback would be an override-to-E with recorded provenance, which this run did not need.

Proof B's classifier ruling comes from the probe's own ingest YAML (`match: tcp-ip-programming-manual`, class A, provenance reason) mirroring the existing `analyzed/tcp-ip-programming-manual/classify.yaml` agent ruling of 2026-12-07. The same YAML sets `retrieval.index: false`, so the ingest pipeline's own post-S5 handoff is disabled and the service publication is the only index authority. The index command is a stub that records its argv.

## What Was NOT Run

| Not run | Why |
| --- | --- |
| Real `launchctl` / `systemctl` service install | Requires a persistent host and root; deployment assets are covered by `deploy.test.mjs`, not by an installed unit. |
| Real production LAN exposure (non-loopback bind, token rotation) | Needs a LAN deployment and a real operator token; auth/bind behavior is covered by `lifecycle.test.mjs` and `auth.test.mjs`. |
| Full S3-S6 on a brand-new PDF | Adjudicated in the plan's `## Deferred But Adjudicated` (watch-only residual): the acceptance proves S0-S2 on the real stack plus every service mechanism; S3-S6 add hours without a new service contract. |

## Residual Risks

- Proof A depends on a model decision: the pinned input halted, but a model swap could change the class. The probe fails loudly instead of degrading.
- Proof B proves the service round trip, not fresh per-page OCR every run: MinerU may serve a cached parse of the same document from its doclib.
- A manual publication longer than `server.shutdownGraceMs` can lose its record write during shutdown; the published copy stays on disk and the next publish reports `target-exists`.
- A shutdown during a worker publication waits for the handoff (bounded by `publish.index.timeoutMs`, 30 min by default); the index child is killed only at that deadline.
- A named ingest profile that forgets `retrieval.index: false` can still run the ingest pipeline's own retrieval handoff (the single-authority rule is documented, not mechanically enforced for profiles).
- Concurrent publications of one target in `suffix` mode can still race to a recorded `target-exists` (never a duplicated copy); the failure is retryable through the admin route.
- The probe uses the system `unzip` binary for archive inspection; it is an acceptance-time tool, not a service dependency.

## Roadmap Verdict

The WI10 contract surfaces (publication record, worker handoff, admin route and client verb, real-stack acceptance and drills) are delivered and proven at the levels above. M3-WI10 can be ticked on the roadmap by the coordinator, followed by the roadmap completion summary.
