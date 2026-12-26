---
id: ISS-0001
title: pdf-pipeline control wrapper advertises stop but server.mjs does not implement it
status: fixed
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
resolution:
  fixed_at: 2026-12-27
  by: M2-WI2 Phase 6（docs/plans/kms-unified-app/2026-12-26-2240-m2-wi2-unified-app-plan.md）
  how: 统一控制面 `bin/kms serve stop --confirm`（workspace launcher）：SIGTERM-graceful（应用内 drain，cap 10s）→ 等待进程退出 → 实证三件套（pid exited / port freed / data-root lock released——用一次全新 `JobStore.open` 重新拿锁作为锁已释放的直接证据）。kqs-ctl 同步退役，`bin/kms` 是唯一控制面。
  evidence: packages/kms-app/tests/serve.control.test.mjs（start → status ready → stop → 独立复验端口关闭 + JobStore 锁可重新获取 + status 退回 not-running，全绿）；packages/kms-app/server.mjs（SIGTERM/SIGINT graceful shutdown：HTTP close + ingest runtime stop 顺序 runner→dispatcher→retention→store，锁随进程退出释放）。
