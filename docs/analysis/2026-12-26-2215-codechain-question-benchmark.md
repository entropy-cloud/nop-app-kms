# codechain 问答题基准（K-2 落地验收：调用边问答）

> 机器可读副本：`docs/analysis/2026-12-26-2215-codechain-question-benchmark.json`（`analysis-benchmark-v1`）
> 格式权威：`docs/architecture/analysis-benchmark.md`；数据面：`analyzed/erp-codegraph/`（`tools/ingest-code-export.mjs`，nop-code 导出摄入，2026-12-26）

本基准把"谁调用谁"从不可答变成可回放：nop-code 侧源码根修复后（`entropy:ai-dev/bugs/2026-12/2026-12-26-codegraph-cross-class-call-edges-missing.md`），代码图含 23,445 条 src/main 跨类调用边（48%），mutation → bean 方法的一跳委托链首次可查。5 题覆盖：声明动作 → 委托目标（S×J）、凭证记账链（M×J）、引擎组件命中面（J×M）、声明面与项目代码的承载差（S×J）、跨域负答案（J×O）。

## 证据面代号

| 代号 | 数据面 | 工件路径 |
| --- | --- | --- |
| `J` | 代码图 | `analyzed/erp-codegraph/`（symbols/calls/annotationUsages/indexes.json） |
| `S` | 装配面 | `analyzed/erp-assembly/actions.json` |
| `M` | 模型面 | `analyzed/erp-model/indexes.json` |
| `O` | ORM 面 | `analyzed/erp-orm/indexes.json` |

回放助手 `tools/codechain-replay.mjs`（子命令 cc1..cc5，只读，surface 路径作参数传入以符合"路径必须出现在 replay 命令文本中"的验收规则）。

## 判定口径（诚实边界）

- 调用边解析到**声明类型**（`cancel → AbstractCancelProcessor.cancel` 而非具体子类）；多态落地由 IoC 装配决定，本基准不裁定具体实现。
- 出边为 0 的 mutation 不裁定（工具不对无出边的缺失原因下结论）；未解析到项目代码的 approve 按 xbiz `<source>` 分类计入 `xbiz-source`（inject / inline-xpl 细分）或 `no-visible-out-edge`，不裁定。
- 2026-12-27 重基线：Q4 的 `platform-handled` 标签与期望 token 按 `docs/architecture/analysis-benchmark.md` 重基线规则改为 `xbiz-source` 口径（26 inject + 13 内联 XPL），更正依据为 2350 audit（`/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`）§4.6 第 3 条与 A-18 实测。
- Q5 的两个 0 是诚实负答案：跨模块 Biz 一跳为 0 与深度基准 Q10（凭证来源仅 finance 模块有 ORM 直连）一致；`adv-fin-relations=0` 与 Q8（资产—财务无 ORM 直连）同口径。业务模块可通过 service 间接交互，本基准不断言"未打通"。

## 复算

```bash
node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-26-2215-codechain-question-benchmark.json
node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-26-2215-codechain-question-benchmark.json --record _tmp/codechain-benchmark-replay.json
node tools/check-answer-record.mjs --answers docs/analysis/2026-12-26-2215-codechain-question-benchmark-answers.md --replay _tmp/codechain-benchmark-replay.json --benchmark docs/analysis/2026-12-26-2215-codechain-question-benchmark.json
```

## 验收状态

5 题全部通过 `benchmark-check` + `benchmark-verify`（真实回放）+ `check-answer-record`（2026-12-26，对 `analyzed/erp-codegraph` 实测）。数字随下次代码图重建可能变化：aggregate 重基线规则见 `docs/architecture/analysis-benchmark.md`（先跑 replay，再同步更新 expect 与两份配套记录）。

## 后继

- Q1/Q2/Q8/Q10（erp-deep-question-benchmark）的答案可按同一 J 面重写为链路形态（环节 | action | Processor | 写入 | 状态机迁移）——登记未做。
- `NopCodeResolver` 指纹接线（`getGraphFingerprint` 平台侧未实现，维持 `absent` 模式）。
