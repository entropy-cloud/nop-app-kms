---
audit-rounds: 0
---

# Roadmap：erp 分析收敛与深度问答（ERP Analysis Convergence）

> Format rules: `docs/age-guides/roadmap-authoring.md`. 执行指南：`docs/age-guides/roadmap-goal-execution.md`。
> 本 roadmap 拥有「用 nop-app-kms 的工具分析 nop-app-erp、迭代工具、把真实 erp 缺陷修在上游、并让分析能回答深刻业务问题」这一循环的工程化，不拥有任何单个检查器的领域判定语义（那是各工具 owner doc 的事）。
> 被分析对象：`/Volumes/data2/app/nop-app-erp`（独立 git 仓库，只在该 roadmap 明确授权的工作项里写入）。
> 并发提醒：本 checkout 与其它会话共享，`docs/roadmaps/README.md` 等共享文件可能带他人未提交改动；写入前先看 `git status --porcelain`，必要时只暂存本 roadmap 的行。

## 问题定义（"没有任何问题"的可操作含义）

一个**问题**是下列之一，其余不算：

1. 已登记分析器给出的 `error` finding，且经复核**不是** measured 类别的工具误报；
2. 未解释的 `warn` finding（没有登记为策略/展示决定，也没有归因为工具口径）；
3. 深度问题集中任一问题**无法**从已入库的分析产物给出可追溯答案。

`info` 级 finding 默认不是问题：它们是可校准的信号面（`docs/design/knowledge-surface-epistemics.md` §2.3）。把某个 info 升为问题必须有 owner doc 依据。

## Current Baseline（2026-12-21 实测，只读）

- `tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm`：**3927** findings。
  - error 44：`MC-01/unknown-view-field` 43、`MC-02/missing-field` 1。
  - warn 1366：`MC-01/label-mismatch` 1256、`MC-05/readonly-mandatory-conflict` 110。
  - info 2517：`MC-01/label-substring-mismatch` 1170、`MC-05/audit-insert-info` 656、`MC-05/audit-update-info` 655、`MC-01/custom-view-field` 36。
- `tools/fsm-check.mjs` 于 erp 107 个状态机（上一轮全量基线）：64 FAIL（failset 基线固化在 `tools/tests/fixtures/failset-baseline.json`），62/107 模型退出码 1。
- gap-registry（committed 快照）：8 gaps（7 open + 1 resolved-false-positive）。
- 时效性（实测）：`analyzed/erp-orm` 的 `ingestedAt` = 2026-12-21T02:16:49Z，而 `module-assets/erp-ast-dao/.../_app.orm.xml` 最后改动 = 2026-12-21T04:27Z（erp HEAD `4af084be3`）。分析产物可能落后于 erp HEAD，因此**任何 error 归因都必须先重跑 ingest**。例：`MC-02 ErpAstCipProgressBilling.paymentDate` 在 erp 源 orm 中已有 `PAYMENT_DATE` 列，当前快照却报 missing——在 WI1 重跑前不可判为 erp 缺陷。
- 分析链已具备：ingest（model/orm/annotations/runtime）、fsm-check、check-model-consistency、census、gap-registry/completeness、knowledge-report 信封、精确门、自由度账本、派生事实、跨产物关联、KMS 摄取、derived-knowledge 查询面、决策记录、假定账本/降级演练、信号校准、反例库、全链路演练。

## Work Item Status

### E0 — 基线清单

- [x] WI1 分析基线清单：对当前 erp checkout 重跑 ingest（model/orm/annotations）+ MC + fsm + gap/census，产出可复核的 inventory（数字、分类、每条 error 的 backlink），落 `docs/analysis/` 具名记录；之后所有收敛计数都以它为基线。

### E1 — 错误面归零

- [x] WI2 44 条 error 逐条归因：每条判为 `tool-false-positive`（附证据：源文件片段/口径）或 `erp-defect`（附证据：xmeta/orm/view 三方对照），记录在 inventory 的同一行上（deps: WI1）。
- [x] WI3 工具口径修复：把 WI2 判定的误报修在 kms 工具侧（owner doc + 测试 + 重跑证明计数变化）（deps: WI2）。
- [x] WI4 上游缺陷修复批次：把 WI2 判定的真实 erp 缺陷按模块分批修在 nop-app-erp（每批：erp 侧改动 + erp 自身验证命令 + kms 侧重跑误差归零证据）（deps: WI2）。

### E2 — 警告面收敛

- [x] WI5 `MC-01/label-mismatch` 分型（实测当前 1250，已降为 info）：按 owner doc 判为策略/展示问题（登记理由并降到 info）或真实缺陷（进 E1 的上游批次）（deps: WI1）。
- [x] WI6 `MC-05/readonly-mandatory-conflict` 分型并处理（已降为 status-workflow-readonly-info）（deps: WI1）。
- [x] WI7 fsm FAIL 分型（含声明边 union 后 63 条重算）：区分工具口径/真实 erp 模型缺陷，真实缺陷进上游批次（deps: WI1）。

### E3 — 深度问答

- [x] WI8 深度问题集：至少 10 个跨模块业务问题（例如「一张销售发票从下单到收款经过哪些状态机与实体、在哪些页面可见、哪些字段没有持久化列」），每题写期望证据链与可接受答案形态（deps: E1/E2 至少各一项完成）。
- [x] WI9 问答验收：用 KMS 查询面对每题给出可追溯答案（引用对象 id / 文件 / 检查结果），失败题登记为该题的问题并进入修复循环（deps: WI8）。

### E4 — 收敛

- [x] WI10 收敛验收：零未解释问题（按本文件「问题定义」逐类计数为 0），且深度问题集全部通过（deps: E1, E2, E3）。重开原因：上游最后一个缺陷 `MC-06/fsm-state-value-not-in-dict`（`ErpPrjProjectSettlementDocumentStateMachine.fsm.xml` 的 `APPROVED` 与共享业务字典 `erp-prj/project-status` 选项集冲突）已于 2026-12-27 由 dict 补全解决（向 `erp-prj/project-status` 追加 APPROVED 选项，双 agent 共识裁决见 `docs/discussions/2026-12-27-2100-consensus-{a3,b3}-approved-dict-ruling.md`）；当前实跑 `check-model-consistency` `error=0 / warn=0 / info=3954`，`convergence.mjs --consistency` 得 `problems=0 / attributed=0 / unexplained=0` exit 0，归因台账 `tools/data/convergence-attribution.json` 已 rebaseline 至 0 findings（`erpDefectsAwaitingFix=0`）。但 WI10 勾选前置是 `judge()` 的 `strictGate=pass`，覆盖门实况仍为 `npm run check:coverage` 诚实记录 `unknown=52963`（`coverage-check-v1` `strictGate=fail`，严格门 `node tools/check-coverage.mjs` exit 1）——该门与本缺陷独立、本修不改变 unknown 计数，故本项在 coverage unknown 归零前保持未勾选。

- [x] WI11 coverage unknown 诚实归零（deps: WI1-WI9；Deliverable: 按 `docs/discussions/2026-12-27-2215-dual-agent-consensus-unknown-closure.md` 双 agent 共识把 `analysis-denominator-v1` unknown=52,963 降为 0——code-impact 改用 usages.ndjson call-expression 三路闭包（引擎侧真实计算+逐方法证据+三路分支 N=50 样本审计+提取器语义确认）、MC-01 命中过滤归一化 `form`/`form:*`、MC-02 TYPE_MAPPING 补 Timestamp+stdSqlType 回退、config-keys/customization-registry 逐键逐条台账裁决、MC-06/MC-09 上游修正；`check-coverage.mjs` 门逻辑零改动、七值封闭集不变、WI1/WI2 已接受 plan 零改动；完成判据 `npm run check:coverage` strictGate=pass 且 `convergence.mjs --benchmark` deepQuestionsFailed=0，随后 WI10 方可勾选）。

## Dependency Graph

```mermaid
WI1 --> WI2
WI1 --> WI5
WI1 --> WI6
WI1 --> WI7
WI2 --> WI3
WI2 --> WI4
E1 --> WI8
E2 --> WI8
WI8 --> WI9
WI3 --> WI10
WI4 --> WI10
WI5 --> WI10
WI6 --> WI10
WI7 --> WI10
WI9 --> WI10
```

## Cross-Cutting

- **一个事实一个面**：问题计数只来自各分析器产物；本 roadmap 不另建状态表，工作项状态只在 checkbox。
- **不猜**：归因必须有源文件证据；工具误报与 erp 缺陷不得凭印象归类。
- **上游写入的最小化**：只有 `erp-defect` 才写 nop-app-erp，且每批独立可回滚、有 erp 侧验证；工具误报只改 kms。
- **诚实性**：修不了、判不了的条目登记为具名 successor 或 `unprovable` + 理由，不静默关闭。
- **深度问答可追溯**：答案必须引用对象 id / 文件 / 检查结果，不接受散文式断言。

## 登记说明

- `docs/roadmaps/README.md` 的登记行暂缓：该文件当前含另一会话未提交的改动，写入会混合所有权；重开事件 = 该文件被其 owner 提交后。此期间本 roadmap 通过 `docs/roadmaps/` 目录直接可见。

## Deep Audit Record

（空——尚无 mission 级深审轮次。）
