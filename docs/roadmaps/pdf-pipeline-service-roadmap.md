---
audit-rounds: 0
---

# PDF Pipeline Service Roadmap

> Format rules: `docs/guides/roadmap-authoring.md`. Owner doc: `docs/architecture/pdf-pipeline-service.md`.
> Scope basis: the KMS needs one LAN host that runs the expensive PDF conversion and exposes it as an asynchronous REST service, so AI agents and thin clients upload a PDF, wait, and download a ZIP without installing MinerU or model endpoints.
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M0 — Service Foundation

- [x] WI1 Service contract and discoverable skeleton (Owner: `docs/architecture/pdf-pipeline-service.md`; Deliverable: zero-dependency service package with a single route registry, JSON config loader with precedence/validation, `GET /` `/health` `/v1/capabilities` `/openapi.json`, request ids, graceful startup/shutdown and a live-port test; deps: none)
- [x] WI2 Durable job store and intake API (Owner: `docs/architecture/pdf-pipeline-service.md` §Storage Layout, §REST Contract; Deliverable: atomic per-job records, single-writer data-root lock, streaming upload with size/magic/filename validation and sha256, idempotent creation, `POST /v1/jobs`, `GET /v1/jobs`, `GET /v1/jobs/{id}`, cancel of queued jobs, cursor paging; deps: WI1)

### M1 — Execution

- [x] WI3 Worker execution and packaging (Owner: `docs/architecture/pdf-pipeline-service.md` §Queue and worker semantics; Deliverable: store lifecycle primitives (priority claim, progress, validated finish), worker spawning the ingest CLI via `process.execPath` (`--until`/`--config`/`--resume`), line-buffered stage progress parsing, per-job timeout, SIGTERM→SIGKILL, exit-code classification (`pipeline-halt` preserved), dependency-free ZIP writer with manifest and result identity; deps: WI2)
- [x] WI4 Runner, delivery and queue management (Owner: `docs/architecture/pdf-pipeline-service.md` §Endpoints, §Queue and worker semantics; Deliverable: single-slot runner with startup recovery and wake, server wiring, `GET /result` `/files` `/files/{path}`, bounded priority pool, pause/resume, retry, running-job cancel, `GET /queue` `/workers` `/log`, retention sweep and admin purge; deps: WI3)

### M2 — Agent And Operations

- [x] WI5 Access control and operational hardening (Owner: `docs/architecture/pdf-pipeline-service.md` §Authentication, §Security And Limits, §Operations; Deliverable: bearer/X-Api-Key tokens with closed scopes and timing-safe comparison, fail-closed non-loopback bind, rate limit, free-disk guard, queue cap, structured JSON logs with redaction, `/metrics`; deps: WI2)
- [x] WI6 Agent workflow and client (Owner: `docs/architecture/pdf-pipeline-service.md` §Discovery; Deliverable: long-poll `GET /v1/jobs/{id}/wait`, operator/agent client CLI (`upload --wait --download`, `status`, `wait`, `list`, `cancel`, `retry`, `queue`, `download`, `files`, `doctor`) with `--json`, usage examples, and a registry ⇔ capabilities ⇔ OpenAPI consistency test; deps: WI3, WI4)
- [x] WI7 Deployment and operations runbook (Owner: `docs/architecture/pdf-pipeline-service.md` §Operations; Deliverable: launchd plist + systemd unit + env template with placeholder-free structure, `docs/guides/pdf-pipeline-operations.md` install/token/backup/upgrade/troubleshooting runbook, linted units and one live supervised probe; deps: WI5)

### M3 — Ecosystem

- [ ] WI8 Batch jobs and per-job pipeline options (Owner: `docs/architecture/pdf-pipeline-service.md` §REST Contract; Deliverable: multipart batch intake with `inputs[]`, per-job `until`/`profile`/`target`/`priority`, per-input failure isolation, one ZIP with per-input workdirs and an aggregate manifest; deps: WI3, WI4)
- [ ] WI9 Events, callbacks and queue administration (Owner: `docs/architecture/pdf-pipeline-service.md` §Endpoints, §Queue and worker semantics; Deliverable: appended job event trail served as NDJSON/SSE, optional HMAC-signed webhook callbacks with bounded retries, queue pause/resume, admin purge, dead-letter listing; deps: WI8)
- [ ] WI10 KMS integration and final acceptance (Owner: `docs/architecture/pdf-pipeline-service.md` §KMS Integration, `docs/architecture/knowledge-query.md`; Deliverable: opt-in publication into `analyzed/` plus retrieval index handoff, real-PDF end-to-end drill through MinerU/models with upload→wait→download→ZIP inspection, restart/cancel/concurrency drills, refreshed context/codebase map and a completion report; deps: WI6, WI9)

## Framework / Platform Reuse

- The ingest pipeline (S0–S6, `state.yaml` authority, `--resume`, `--until`) is reused as a child process; no stage is reimplemented.
- The analyzed workdir layout and its retrieval walk contract are reused for publication; the pipeline service does not invent a second corpus layout.
- The query service's conventions are reused in spirit: versioned `/v1` adapters over a canonical engine, closed error codes, request ids, structured logs, redaction and `@selection`-style rejection of unknown fields.
- Node builtins cover HTTP, child processes, hashing, zlib, SQLite-free file state and `node:test`; no framework or runtime dependency is added.
- `tools/plan-status.mjs`, the doc hygiene scripts and the repo's AGE workflow are reused for bookkeeping.

## Current Baseline

- Ingest today is a one-shot CLI per document: an operator runs `node tools/ingest-pipeline/cli.mjs --input <pdf> --output <dir>`, and the workdir under `analyzed/` is the sole state authority.
- The query service is a separate long-running REST/MCP process; it has registry, auth, telemetry and index-reload machinery, but no job queue or upload surface.
- There is no REST intake, no durable queue, no ZIP packaging, no retention and no agent discovery for pipeline work. A client that wants a PDF processed must run on the machine that has MinerU and the model endpoints.
- The service therefore starts from zero implementation but from a mature pipeline and a mature set of repo conventions.

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2
  WI2 --> WI3
  WI3 --> WI4
  WI2 --> WI5
  WI3 --> WI6
  WI4 --> WI6
  WI5 --> WI7
  WI3 --> WI8
  WI4 --> WI8
  WI8 --> WI9
  WI6 --> WI10
  WI9 --> WI10
```

## Cross-Cutting

- The ingest CLI is the only conversion path; the service owns scheduling, durability, packaging and access, never stage semantics.
- `job.json` is the only job status authority; events, logs, metrics and capabilities are derived or append-only, never a second ledger.
- Every endpoint is registered once and projected into routing, capabilities and OpenAPI.
- Every limit and refusal has a stable error code; agents can branch on codes without parsing prose.
- Job directories are confined; no client-provided string becomes a filesystem path or a shell token.
- A pipeline halt (exit 2) is a first-class, resumable failure, not a crash.
- Terminal jobs expire; published corpus workdirs do not.
- One work item = one plan under `docs/plans/pdf-pipeline-service/`, executed and closure-audited by independent actors.
- Verification commands come from `docs/context/project-context.md`; a live round trip is required for the final acceptance item.

## Deep Audit Record
