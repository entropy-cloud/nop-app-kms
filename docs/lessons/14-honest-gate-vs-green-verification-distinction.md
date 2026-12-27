# 14-honest-gate-vs-green-verification-distinction

## Context

`analysis-capability-supremacy-roadmap.md` M1–M2 交付了 `analysis-denominator-v1`（15 行 / 100,865 处置，其中 `unknown=52,965`）与 `coverage-check-v1`、`convergence-attribution-v1`（142 条问题全部如实归因为 `erp-defect-awaiting-fix`）。覆盖门按设计在 `unknown>0` 时严格 exit 1，而 plan 的 `## Verification` 要求所有 verify 键 `exit=0`。WI2 通过 `--gate-status`「如实记录违规状态」模式解决这一表面冲突：报告明写 `strictGate=fail`、`gateStatus=violations-recorded`、`violations=[unknown=52965]`，verify 键 exit=0 仅证明门诚实运行，不声称覆盖已达标。

同一纪律贯穿后续 WI：WI9/WI10 的 ①③/④–⑨ 差分因 Java harness 归属 sibling 仓而保持 `harness-pending`，仅登记 KMS 侧指针；WI14 的 git 真值召回如实报 `macroRecall=0.1299`、`honestLowScore=true`、`residual=559`；WI15 如实报 9887 degraded anchors 未修复；WI19 的 `capability_coverage` 投影必须走 `--gate-status` 并呈现 `strictGate: fail`。

## Lesson

**区分「门正确运行并诚实报告未达标」与「门已通过」。**当严格门禁与当前真实基线差距很大时，提供显式的 status-recording 模式让 CI/verify 断言「违规被如实记录」，报告中必须保留 `strictGate=fail`、违规明细和封闭 reason，禁止用 pass/exit 0 掩盖差距或把真实缺陷洗成 `measured`/`differential-green`/`not-covered`。交付验收看的是事实与指针一致，不是把红门改绿。

## Promotion path

已由 `tools/check-coverage.mjs`、`tools/check-roadmap-consistency.mjs` 与各 WI 的 `--strict`/`honestLowScore`/`harness-pending` 纪律落实；若出现把 status-recording 输出误读为「覆盖通过」的结论，提升为 `check-answer-record` / router 报告的断言。
