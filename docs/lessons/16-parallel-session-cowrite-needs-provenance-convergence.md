# 16-parallel-session-cowrite-needs-provenance-convergence

## Context

2026-12-27 单日内第三次同型事故：两个并行 session 在共享 worktree 各自推进同一工作面（本次是 WI11 coverage unknown 归零——并行 session 留下在途的 sample-audit 脚本、config-key 台账、owner doc 节、denominator fault-guard 与 roadmap 行；此前两起见当日日志）。后果：executor 需独立重推全部结论再逐项收敛采纳；plan 文件在合并中被写坏（`## Verification`/`## Draft Review Record` 章节重复、损坏行），closure audit 因此 FAIL 一轮；另有 session 的 scoped commit 把本 WI 的日志条目顺带卷走，provenance 归属混乱。

## Lesson

**共享 worktree 上的并行 session 在开工前必须先认领工作面并留认领标记**（在 plan/roadmap 行或 `docs/discussions/` 写明 owner 与范围），遇到陌生在途文件不得直接覆盖或无视——先独立重推导、逐项对照收敛、并把「采纳/否决 + 证据」写进 plan `## Execution` 与日志。plan 文件只在单一 actor 手中演进；多 actor 写同一 plan 前先协调，收口前必须重跑 `plan-status --check` 确认章节唯一、receipt 完整。commit 必须按 pathspec 精确圈定本 WI 文件集，禁止宽 pathspec 把他人文件卷入。

## Promotion path

若再现同型事故，提升为 check：`plan-status --check` 增加章节唯一性断言（已隐式覆盖重复章节）；commit-plan 增加 staged-files 归属与 plan payload 清单的一致性校验。
