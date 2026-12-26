---
id: ISS-0001
title: pdf-pipeline control wrapper advertises stop but server.mjs does not implement it
status: open
severity: major
source:
  kind: auto-discovered
  via: plan execution
  ref: docs/plans/kms-unified-app/2026-12-27-2130-m1-wi1-workspace-plan.md
  captured_at: 2026-12-26T22:20:00+08:00
observed: `~/nop-dist/nop-app-kms/bin/pdf-pipeline stop --confirm` does not stop the service. The wrapper reaches `run-pdf-pipeline.sh`, which execs `packages/kms-ingest/server.mjs serve stop`; server.mjs only implements `serve` and `check-config`, so `stop` falls through to a second `serve` instance that hits `server.lock-held` and exits 2 while the real service keeps running.
expected: `{start|stop|status}` against the control wrapper stops the running service cleanly (SIGTERM-graceful, port freed, data-root lock released), matching `docs/handbook/pdf-pipeline-operations.md`'s documented clean-stop semantics (currently: manual SIGTERM of the serve PID).
evidence: "Execution log 2026-12-26 (plan M1-WI1 deviation 1): stop invocation exit=2 with `server.lock-held` `reason: held` while `lsof -iTCP:8130 -sTCP:LISTEN` kept showing the original PID; clean stop achieved only via `kill -TERM <pid>`. `packages/kms-ingest/server.mjs` command surface: `serve`, `check-config` only."
links:
  - docs/roadmaps/kms-unified-app-roadmap.md
  - docs/plans/kms-unified-app/2026-12-27-2130-m1-wi1-workspace-plan.md
  - docs/handbook/pdf-pipeline-operations.md
---
