# 2026-12-29 WI10 finance 规约试点：真实 trace 差分对账结论

> 权威：kms `docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1530-wi10-finance-pilot-plan.md`（D1 降级选型 / D5 五条选型已裁定）。
> 数据面：`_tmp/wi23/traces/manifest.json`（wi23-trace-manifest-v1，107 面），经只读 reader `tools/fsm-lib/runtime-trace-manifest.mjs` 消费，零解析实现新增。
> 判定链：trace steps → `projectTraceFacts()` → `traceFacts={source:'wi23-manifest', steps}` → `judgeSpec`（spec-verdict-v1）。
> 测试证据：`node --test tools/tests/trace-reconcile.test.mjs` 全绿（4 用例）；schema/hardening/pilot 面 `node --test tools/tests/spec-obligations.test.mjs` 全绿（36 用例）。

## 1. 逐条对账表

| 规约 id | 形态 | verdict | 承载档 | 证据 |
| --- | --- | --- | --- | --- |
| fin-balance-invariant | invariant | SATISFIED（合成事实集）/ VIOLATED（失衡反样本，witness 可重放） | 合成 + 静态锚定 | source 锚 erp `docs/requirements/product-baseline.md:21`（WI10 新增需求行；WI11 修正 off-by-one，:20 为空行）；实现锚 `module-finance/erp-fin-service/.../ErpFinVoucherBizModel.java:222-240`（`assertBalancedFromLines`，BigDecimal compareTo，`ERR_UNBALANCED`）；聚合事实不在 trace 数据内，不可投影（D1） |
| fin-post-idempotent | judgment | SATISFIED | 真实投影 | `fin-voucher.fsm.xml.trace.json` steps：`{state:"POSTED", event:"post", expectedKind:"error:no-transition-for-event"}`——POSTED 态再 post 被拒；投影 `stepErrorCount>=1` 判真 |
| fin-post-guard | judgment | SATISFIED | 真实投影（gate 分支）/ 守卫存在性经 fin-post-step ensures 实证 | steps：`{state:"DRAFT", event:"post", expectedKind:"guard-error"}`——balance 守卫在迁移边被评估（投影 `guardErrorCount==1`）；gate 声明 `on: periodLocked`，两支支引 `fin-balance-required`（借贷平衡在守卫语义内） |
| fin-post-step | step | SATISFIED | 真实投影 + snapshots 侧账 | requires 引用上两条 judgment 全 SATISFIED；ensures `guardErrorCount >= 1` 判真；`snapshots[*].expectedNormalized.edges[0].when` 全文 = `ctx.debitTotal == ctx.creditTotal && ctx.periodStatus != 'CLOSED' && ctx.periodStatus != 'CLOSED_FINAL'`（edge `post_POSTED` DRAFT→POSTED）——与规约守卫声明（借贷平衡 + 期间未锁定）**语义一致**，人工比对通过 |
| fin-close-sequence | step | SATISFIED（对期间面 trace）/ VIOLATED（对 voucher 面 trace，跨面口径约束） | 真实投影 | `generated__ErpFinAccountingPeriodStateMachine.fsm.xml.trace.json`：真实迁移 5 条——`openPeriod_NEVER_OPENED_to_OPEN`、`close_OPEN_to_CLOSED`、`finalize_CLOSED_to_CLOSED_FINAL`、`reverseClose_CLOSED_FINAL_to_OPEN`、`close_CLOSING_to_CLOSED`；非法迁移（如 `CLOSED+close`、`CLOSED_FINAL+finalize`）全部 `error:no-transition-for-event` 拒绝 |

## 2. 实测漂移记录（以真实数据为准，未反向修改 trace）

1. **期间链形状漂移**：计划 D5 预期链 `OPEN→CLOSING→CLOSED→CLOSED_FINAL`；真实 trace 显示 `close` 边为 `OPEN→CLOSED` 直连，`CLOSING` 态存在但 trace 内无任何迁入 CLOSING 的边（`close_CLOSING_to_CLOSED` 出边在位）。规约 ensures 只断言迁移计数与拒绝计数（`transitionCount >= 4`、`stepErrorCount >= 1`），对两种链形均成立，未因漂移改断言；链形细节在此如实登记。
2. **steps 无 `guardEvalResult` 字段**：fin-voucher trace steps 无该键，守卫求值证据依赖 `expectedKind: "guard-error"` 间接承载（投影 `guardErrorCount`）；`hasGuardFailure` 恒 false 不作为守卫存在性证据。已入缺口清单④。

## 3. 实现与描述一致总判定

**分档表述（诚实口径，D1）**：

- **拓扑/守卫面（fin-post-idempotent / fin-post-guard / fin-post-step / fin-close-sequence）：真实验证一致**——4 条规约在真实 wi23 trace 投影上 SATISFIED，守卫表达式全文与声明一致。
- **聚合守恒面（fin-balance-invariant）：合成判定一致 + 静态锚定**——真实 ERP 业务运行金额数据不在 trace 数据面内（trace 是 FSM 模型轨迹），聚合守恒不可从真实 trace 投影；以合成凭证事实 judge（三值正反全覆盖）+ SourceRef 需求行锚 + `ErpFinVoucherBizModel.java:222-240` 实现锚承担，降级口径如实登记。

## 4. 覆盖缺口清单（详见分析报告 §4.4 追加节）

四类缺口：①聚合守恒面无真实运行捕获 ②域级编排序列无 schema 形态且无 trace 承载 ③`_tmp/wi23` 非持久归档 ④steps 无 `guardEvalResult`。逐条影响与归属见 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4「WI10 finance 试点覆盖缺口清单」。
