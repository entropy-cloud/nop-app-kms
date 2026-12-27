# 2026-12-27 — 上游 ERP 修复双独立子 agent 共识裁决

> 用户授权：上游需要修改的允许修改，用两个独立子 agent 达成共识来做决策。
> 独立决策：`2026-12-27-1935-consensus-a-upstream-fix-decision.md`（consensus-a）、`2026-12-27-1935-consensus-b-upstream-fix-decision.md`（consensus-b）；共识确认轮：A `CONCUR`、B `CONCUR-WITH-RESERVATION`（非阻塞验证序列更正）。

## 共识结论

对 KMS `tools/data/convergence-attribution.json` 中 142 条 `erp-defect-awaiting-fix` 实施 **141 条上游声明/种子层修复**，**保留 1 条真实业务字典漂移**待人工业务裁决；不修改 KMS 检查器口径、不新增豁免、不扩大通用字典。

1. **根因（40 条：37 error + 1 error + 2 warn）**：上游 `tools/extract-state-machines.mjs:181` 硬编码 `stateProp="docStatus"` 且未输出 `<var name="entity">`。采用 consensus-a 方案：新增上游权威 sidecar `tools/state-machine-axis-map.json`（105 条目 `{bean,entity,stateProp,dict}`），生成器按 sidecar + ORM + dict + D.json 机械推导并在运行期 fail-loud 校验，重新生成 103 个 `state-machines/generated/*.fsm.xml`；手工修正 `state-machines/ct-contract.fsm.xml:4` `docStatus→status` 与 `state-machines/inv-move.fsm.xml:6` `ErpInvMove→ErpInvStockMove`。`ErpHrSalaryPaymentStateMachine`→`ErpHrSalary[paymentStatus]`、`ErpQaInspectionResultStateMachine`→`ErpQaInspection[result]` 均不改 Java Bean 名。
2. **101 条 `fsm-state-value-not-in-dict`**：100 条随 `stateProp` 派生修复归零（审批轴 → `approveStatus` 平台 `wf/approve-status`，`ErpCsTicket` → `status[erp-cs/ticket-status]`）；**唯一剩余 1 条** `ErpPrjProjectSettlementDocumentStateMachine` 的 `APPROVED` 为真实已记录业务漂移（`module-projects/model/app-erp-projects.orm.xml:31-37` 共享字典服务 6 个实体，Java Javadoc 明示「不改 ORM，属 ask-first 保护区，dict 补全/rebind 列 successor」）。双 agent 一致否决 consensus-b 初稿的加性 option 修复（会扩大 `ErpPrjProject.status` 语义域），保留该 warn 待人工裁决。
3. **1 条 `MC-09/voucher-template-balance-unproven`**：双 agent 一致采用 consensus-a 方向，修改 `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:3` CREDIT `AMOUNT_KEY` `TOTAL→AMOUNT`（production 无 `put("AMOUNT")` 而存在 `put("TOTAL")`，`AMOUNT_KEY` 被 `ErpFinTemplateAcctDocProvider.java:154-172` 原样消费；实时过账走 `ExpenseClaimAcctDocProvider` 不读模板 1）。

## 保护区域

两个 agent 均确认不触及 `model/*.orm.xml`、`model/*.api.xml`、data deletion 与外部仓库代码；仅财务种子 CSV 一行需按 `accounting/finance` `plan-first` 留设计依据与测试证据。两 agent 的独立批准指针即本共识双签证据。

## 验证序列（含 B 的非阻塞更正）

1. 上游：`npm run extract:state-machines` → 两处手修 → `npm run check:state-machine-proofs`（models=107 failed=63 基线不变）→ `npm run gen:flow-report` → `npm run check:flow-report`（因 `stateProp` 嵌入 214 处投影，须先再生成再检 drift）→ `mvn compile -DskipTests`。
2. KMS：重摄入 ORM/配置（只经 pipeline）→ `node tools/check-model-consistency.mjs --no-default-report --report _tmp/...` → `node tools/convergence.mjs --consistency _tmp/... --attributed tools/data/convergence-attribution.json --json`（必须带 `--attributed`，否则 1 条保留 warn 计为 unexplained=1）→ 期望 `error=0 warn=1 unexplained=0` exit 0。
