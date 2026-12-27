# 共识裁决 B（独立子 agent）：上游 nop-app-erp 142 条 `erp-defect-awaiting-fix` 的最小安全修复决策

> Date: 2026-12-27
> Status: independent decision（独立共识 agent B，fresh session，与 agent A / 执行者无共享上下文；本文件为裁决讨论记录，不是 owner doc）
> 输入：`tools/data/convergence-attribution.json`（`ca-40652f1cdd4a4bde`，142 条全部 `measured` / `erp-defect-awaiting-fix`，38 error + 104 warn，5 个 check/code）
> 上游范围：`/Volumes/data2/app/nop-app-erp`；保护区口径：`docs/context/ai-autonomy-policy.md:67-79`（`model/*.orm.xml` = `auto + dual-agent-approval`，须 design doc + plan audit + 两个独立子 agent 批准）、`AGENTS.md:165-168`、`docs/context/project-context.md:71-81`

## 0 决策结论（摘要）

142 条真实缺陷全部可用**声明层对齐**修复，KMS 检查器零改动、零豁免、零 `NOT-APPLICABLE` 新增：

| 组 | 数量 | 决策 | 是否触及保护区 |
|---|---|---|---|
| `MC-06/fsm-unknown-state-prop` | 37 error | 修 `tools/extract-state-machines.mjs:181` 与 `state-machines/ct-contract.fsm.xml:4`：按 ORM 权威状态列派生 `stateProp`，不再硬编码 `docStatus` | 否 |
| `MC-06/fsm-unknown-entity` | 1 error | 修 `state-machines/inv-move.fsm.xml:6`：`ErpInvMove` → `ErpInvStockMove` | 否 |
| `MC-06/fsm-entity-name-unmapped` | 2 warn | 生成器对生成 FSM 输出 `<var name="entity" type="ErpXxx" mandatory="true"/>`，使实体解析显式化（`ErpHrSalary`、`ErpQaInspection`） | 否 |
| `MC-06/fsm-state-value-not-in-dict` | 101 warn | 100 条由同一 `stateProp` 派生修复（审批轴 FSM → `approveStatus[wf/approve-status]` 95 条，`ErpCsTicketStateMachine` → `status[erp-cs/ticket-status]` 5 条）；余 1 条为真实字典漂移，向 `erp-prj/project-status` 加 `APPROVED` 选项 | **仅最后 1 项触及 `module-projects/model/app-erp-projects.orm.xml:31-37`（保护区域，纯加性）** |
| `MC-09/voucher-template-balance-unproven` | 1 warn | 修 `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:2`：`AMOUNT` → `TOTAL` | 否（财务过账运行时代码零改动） |

**不改动**：`docs/architecture/document-engine.md`、`docs/architecture/entity-state-machine-bean.md`、`tools/check-state-machine-proofs.mjs`、任何 KMS 工具/归因名单、`model/*.api.xml`、任何 ORM 字段/实体结构、任何 Java 运行时代码、任何外部仓库。

---

## 1 第一性原理证据

### 1.1 权威 `stateProp` 确实是各实体真实状态列，不是 `docStatus`

- `docs/architecture/entity-state-machine-bean.md:25-31`：单轴实体字段名即 `status` 时 Bean 可省略 `<Axis>`；`docStatus` + `approveStatus` 双轴实体各自独立 Bean；`docs/architecture/entity-state-machine-bean.md:53-62` 三轴分离。
- `docs/architecture/document-engine.md:20-28,51`：`docStatus` 只是概念框架，**具体取值归各域 `docs/design/<domain>/state-machine.md`**；字段集与字典以 `<domain>/model/*.orm.xml` 为权威源。
- `tools/extract-state-machines.mjs:181` 硬编码 `stateProp="docStatus"`，而生成器输入 `_tmp/guard-table/D.json` 每 Bean 自带 `axis` / `statusDomain` / `statusDomainSource` / `statusDomainPrefix`（如 `ErpCtContractStateMachine` 为 `axis=contractStatus`、`statusDomain=[DRAFT,NEGOTIATION,ACTIVE,SUSPENDED,EXPIRED,TERMINATED]`）。
- 对 37 条 `fsm-unknown-state-prop` 逐项核对 `analyzed/erp-orm/*.json`（由上游 `module-*/model/*.orm.xml` 摄取）的字段字典，唯一权威列全部存在，且**与 Bean 的 `statusDomain` 完全同值域**：34 个 `status`、1 个 `state`（`ErpB2bEdiDoc`）、1 个 `approvalStatus`（`ErpFinBadDebt`）、1 个 `approveStatus`（`ErpHrSalary`）、`ErpPrjTimesheet.status[wf/approve-status]` 等。抽样：
  - `ErpCtContract.status[erp-ct/contract-status]`（`module-contract/model/app-erp-contract.orm.xml`；字典 6 值覆盖 `state-machines/ct-contract.fsm.xml:7-44` 全部 6 态）。
  - `ErpAstAsset.status[erp-ast/asset-status]`、`ErpFinNotesPayable.status[erp-fin/notes-payable-status]`、`ErpMdSupplierApproval.status[erp-md/supplier-approval-status]` 等。
- 上游 `tools/gen-flow-report.mjs:588-608` 自检 fixture 已演示 `stateProp="status"` 与 `stateProp="docStatus"` 并存，证明 `stateProp` 本意就是实际列而非固定串。

### 1.2 101 条 `fsm-state-value-not-in-dict` 的精确归因（反证「101 条都是真状态名漂移」）

按 `tools/check-model-consistency.mjs:765-823` 的固定解析序：`entity-var → model-name → strip-state-machine → strip-approval-document`，再取 `stateProp` 字段 `ext:dict` 的 option 集做字面包含判定。逐条统计 101 条：

- **95 条**：29 个 `*ApprovalStateMachine.fsm.xml`，状态值全部落在 `UNSUBMITTED/SUBMITTED/APPROVED/REJECTED`（4 态审批域），而 `stateProp="docStatus"` 把 MC-06 引向 `erp/doc-status`（仅 `DRAFT/ACTIVE/CANCELLED`，`module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml:6-18`）或域业务字典（如 `erp-fin/budget-status`、`erp-mfg/work-order-status`）。这些实体的真实审批列 `approveStatus[wf/approve-status]` 的 4 态（`_dump/nop-app/dict/wf/approve-status.dict.yaml:7-10`：`UNSUBMITTED/SUBMITTED/APPROVED/REJECTED`）与 FSM 状态精确一致。对应 Java Bean 头注亦明确为审批轴（如 `module-finance/.../ErpFinExpenseClaimApprovalStateMachine.java:19`）。
- **5 条**：`state-machines/generated/ErpCsTicketStateMachine.fsm.xml`，状态 `ASSIGNED/CLOSED/IN_PROGRESS/NEW/RESOLVED` 精确等于 `erp-cs/ticket-status`，对应实体列为 `ErpCsTicket.status[erp-cs/ticket-status]`，而非 `docStatus[erp/doc-status]`。
- **1 条**：`state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml:4` 的 `APPROVED`（`docStatus` 轴）。这是**唯一真正的字典/写入漂移**：`module-projects/.../ErpPrjProjectSettlementDocumentStateMachine.java:29-31` 明确登记「`doApprove` 写入 `DOC_STATUS_APPROVED="APPROVED"`，但 `erp-prj/project-status` 字典仅含 DRAFT/OPEN/ON_HOLD/COMPLETED/CANCELLED——APPROVED 被写入但不在字典内（Phase 3 Fix 登记，不改 ORM，属 ask-first 保护区；dict 补全/rebind 列 successor）」。`module-projects/model/app-erp-projects.orm.xml:31-37` 证实该字典缺 `APPROVED`。

对全部 105 个 D.json Bean 做「Bean 名 → ORM 实体 → 唯一状态列（字典覆盖 `statusDomain`）」机械求解：104 个 Bean 得到**唯一且语义正确**的 `(entity, stateProp)`；唯一 0 匹配的正是 `ErpPrjProjectSettlementDocument`。不存在第 2 个真实状态名漂移。

> 副作用说明：`wf/approve-status` 属平台字典，未出现在 KMS `analyzed/erp-config/dictionaries.json`（300 条）中；改为 `approveStatus` 后 MC-06 对该字段会产生 `fsm-dict-missing`（`info`，见 `tools/check-model-consistency.mjs:806-809` 与 `tools/convergence.mjs:9,35`：`info` 不是 problem、不参与 142 归因）。这不是放宽检查器，而是平台字典未入 KMS 配置包的既有信息级信号；KMS 侧是否补录平台字典属另议，不得借此放宽 MC-06 规则。

### 1.3 `inv-move.fsm.xml` 与 2 条 unmapped：无需新增 ORM 实体

- `state-machines/inv-move.fsm.xml:6` 声明 `<var name="entity" type="ErpInvMove" mandatory="true"/>`；ORM 全集无 `ErpInvMove`。`docs/design/inventory/state-machine.md:7-9,15-22` 指明库存移动单的实体级 Bean 为 `ErpInvStockMoveStateMachine`，ORM 实体为 `ErpInvStockMove`，其 `docStatus[erp-inv/move-status]` 字典 = `DRAFT/CONFIRMED/DONE/CANCELLED`，与本 FSM 4 态完全一致。因此 `inv-move.fsm.xml` 的上游缺陷仅是**陈旧的 var 类型名**，只需把 `ErpInvMove` 改为 `ErpInvStockMove`，**禁止新建 `ErpInvMove` ORM 实体**（会制造重复实体并触及 `model/*.orm.xml` 保护区域）。
- 2 条 `fsm-entity-name-unmapped` 对应真实存在实体，仅因生成器未输出 `<var name="entity">` 而被 KMS 文件名启发式漏配：
  - `state-machines/generated/ErpHrSalaryPaymentStateMachine.fsm.xml:3` + `module-hr/.../ErpHrSalaryPaymentStateMachine.java:12,21`：薪酬发放轴 → `ErpHrSalary.paymentStatus[erp-hr/salary-payment-status]`（`PENDING/PAID/VOID`，与 FSM 3 态一致）。
  - `state-machines/generated/ErpQaInspectionResultStateMachine.fsm.xml:3` + `module-quality/.../ErpQaInspectionResultStateMachine.java:12,17`：质检结果轴 → `ErpQaInspection.result[erp-qa/inspection-result]`（`PENDING/ACCEPTED/CONDITIONAL/REJECTED`，与 FSM 4 态一致）。
  - state-machine.xdef（`tools/check-state-machine-proofs.mjs:30` 单源 XDEF）允许 `<var name="!var-name" type="generic-type" mandatory="!boolean=false"/>`；`tools/check-state-machine-proofs.mjs:131-135` 已把 `entity` 列在内建作用域，新增声明不影响证明结果。

### 1.4 MC-09 凭证模板 CSV：源码 CSV 是权威种子，值键确已失衡

- KMS `loadErpContext` 用 `walkFiles(root, ['target', '_dump', '_tmp', ...])`（`tools/check-model-consistency.mjs:340`），因此读取的是 `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template{,_line}.csv`，而非 `target/classes` 副本（两者当前内容一致）。
- `erp_fin_voucher_template_line.csv:2-3`：模板 1 `VT-EXPENSE-CLAIM` 的 DEBIT 行 `AMOUNT_KEY=AMOUNT`，CREDIT 行 `AMOUNT_KEY=TOTAL`；`tools/check-model-consistency.mjs:1070-1109` 要求两侧 `AMOUNT_KEY` 多重集相等，故报 `debit=[AMOUNT] credit=[TOTAL]`。
- 运行时核查：`ErpFinTemplateAcctDocProvider.java:49-53` 的 `SUPPORTED` 不含 `EXPENSE_CLAIM`，实际过账由 `ExpenseClaimAcctDocProvider.java:49-76` 直接按 `TOTAL_AMOUNT` / `TOTAL_AMOUNT_WITH_TAX` 生成凭证（`ExpenseClaimPostingDispatcher.java:72-82` 填 billData），**不读取模板 1**。故本 CSV 是历史示范种子，改一格里一个 `AMOUNT_KEY` 不会改变任何生产过账行为，也不会影响 `TestErpSeedDataIntegrity.java:290-318` 的 CSV 行数/孤儿校验。

---

## 2 (a) 精确改动清单与具体值/命令

### 改动 1（非保护区）：`tools/extract-state-machines.mjs`

- `:181` 删除硬编码 `stateProp="docStatus"`；改为由 `toFsmXml(bean, dSha256, binding)` 使用 `binding.stateProp`。
- 在 `main`（`:204-213`）读取 `D_PATH` 后，为每 Bean 构造 `binding = { entityShortName, stateProp }`：
  1. 从 `beanName` 去掉 `StateMachine` 后缀及轴后缀（`Approval`/`Document`/`Payment`/`Result`/`ApprovalDocument`），在上游 `module-*/model/*.orm.xml` 的 `<entity name="app.erp.<domain>.dao.entity.ErpXxx">` 短名集合中匹配实体。
  2. 在该实体（含 Nop 分部重声明并集）中，取 `ext:dict` 字典 option 值集**覆盖 `dBean.statusDomain`（去掉 null）**的唯一字段；作为 `stateProp`。字典源：各 `module-*/model/*.orm.xml` 的 `<dicts>` + `module-*/erp-*-meta/src/main/resources/_vfs/dict/**/*.dict.yaml` + 平台 `_dump/nop-app/dict/wf/approve-status.dict.yaml`。
  3. 失败即报错退出（不静默回退 `docStatus`）。实测该规则对 105 Bean 中 104 个给出唯一解；唯一例外 `ErpPrjProjectSettlementDocument` 指向 `status`（见改动 5）。
- 在 `toFsmXml` 输出的 `<state-machine ...>` 内紧跟一行 `<var name="entity" type="${binding.entityShortName}" mandatory="true"/>`（:181 后），使 MC-06 按 `entity-var` 权威解析。
- 具体结果（可由上述派生规则机械验证）：`ErpHrSalaryPaymentStateMachine` → `type="ErpHrSalary" stateProp="paymentStatus"`；`ErpQaInspectionResultStateMachine` → `type="ErpQaInspection" stateProp="result"`；37 个 `docStatus` 错配 FSM 如 `ErpCtContractStateMachine` / `ct-contract` → `stateProp="status"`，`ErpB2bEdiDocStateMachine` → `state="..."`，`ErpFinBadDebtApprovalStateMachine` → `approvalStatus`，`ErpHrSalaryApprovalStateMachine` / `ErpQaRecallApprovalStateMachine` → `approveStatus`；29 个审批轴 FSM → `stateProp="approveStatus"`；`ErpCsTicketStateMachine` → `stateProp="status"`。
- 再生命令：`cd /Volumes/data2/app/nop-app-erp && npm run extract:state-machines`（即 `node tools/extract-state-machines.mjs`，输入 `_tmp/guard-table/D.json`，输出 `state-machines/generated/*.fsm.xml` + `coverage-report.json`）。

### 改动 2（非保护区）：`state-machines/ct-contract.fsm.xml:4`

- `stateProp="docStatus"` → `stateProp="status"`（`<var name="entity" type="ErpCtContract" mandatory="true"/>` 已在 :6，保持不变；6 态全部在 `erp-ct/contract-status` 内）。

### 改动 3（非保护区）：`state-machines/inv-move.fsm.xml:6`

- `<var name="entity" type="ErpInvMove" mandatory="true"/>` → `<var name="entity" type="ErpInvStockMove" mandatory="true"/>`；`stateProp="docStatus"` 保持不变（对应 `ErpInvStockMove.docStatus[erp-inv/move-status]`）。**不新增 ORM 实体**。

### 改动 4（非保护区）：`app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv:2`

- `1,1,10,6601,DEBIT,ADMIN_EXPENSE,AMOUNT,费用确认` → `1,1,10,6601,DEBIT,ADMIN_EXPENSE,TOTAL,费用确认`（与 :3 CREDIT 行 `TOTAL` 对齐，多重集相等）。保留行数、ID、科目与借贷方向不变。

### 改动 5（保护区域，纯加性）：`module-projects/model/app-erp-projects.orm.xml:31-37`

- 在 `<dict label="项目状态" name="erp-prj/project-status" ...>` 内 `CANCELLED` 行后追加一行：
  `<option code="APPROVED" label="已审批" value="APPROVED" i18n-en:label='Approved'/>`
- 理由：`ErpPrjProjectSettlementDocumentStateMachine.java:29-31` 明确 `doApprove` 已写 `DOC_STATUS_APPROVED="APPROVED"`；加选项使字典如实覆盖既有写入，不删改任何现有选项/字段/实体。该改动进入 `model/*.orm.xml` 保护区域，须满足 `docs/context/ai-autonomy-policy.md:69,79` 的 design doc + plan audit + 两个独立子 agent 批准（本文件即 agent B 的独立批准；agent A 须独立批准后方可执行）。若共识未就保护区域达成一致，**回退方案**：仅保留 1 条 `fsm-state-value-not-in-dict`（141/142 修复），不得通过改 `stateProp` 为 `approveStatus` 或删除 FSM `APPROVED` 态来伪装通过。

### 明确不留待修的组与理由

- 无「故意留着不改」的组；上述 5 项覆盖 142/142。
- **拒绝的伪修复**：(i) 修改 KMS `check-model-consistency.mjs` 或以 `--attributed` 新增豁免；(ii) 把 `erp/doc-status` 字典扩成全仓所有状态的大杂烩（会破坏三轴语义与域字典权威，`docs/architecture/document-engine.md:28,51`）；(iii) 新建 `ErpInvMove` ORM 实体；(iv) 将 `ErpPrjProjectSettlementDocumentStateMachine.stateProp` 改为 `approveStatus` 或删掉 `APPROVED` 态（与已实现 writer 相悖）。

---

## 3 (b) 保护区域与风险评估

| 触及面 | 是否保护区 | 风险与缓解 |
|---|---|---|
| `tools/extract-state-machines.mjs`、`state-machines/**/*.fsm.xml`、`app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template_line.csv` | 否（`model/*.orm.xml`、`model/*.api.xml` 均未改；无数据删除；无外部仓库） | 低。仅声明层/种子单元格；无 Java 运行时行为变化、无 ORM 代码再生成需求（除改动 5）。须重跑 `npm run gen:flow-report` 以同步 `docs/generated/flow-report/` 与 `state-machines/README.md` 的字节投影（`tools/gen-flow-report.mjs:6-8,33-36`）。 |
| `module-projects/model/app-erp-projects.orm.xml:31-37` | **是**：`model/*.orm.xml` 模式，`auto + dual-agent-approval` | 纯加性字典 option：不改实体/字段/关系、不删数据、不删除或改名现有 option；新增值 `APPROVED` 已是生产写入值。经 `mvn clean install -DskipTests` 增量再生成后验证 `module-projects/erp-prj-dao` 不受破坏。须 design doc + plan audit + 两独立子 agent 批准记录落盘 plan 文件（`ai-autonomy-policy.md:79`）。 |
| `accounting/finance` postings（`plan-first`） | 否（未触及） | MC-09 只改 seed CSV 单元格，不改 `ExpenseClaimAcctDocProvider` / 过账编排 / `posted` 契约；无财务过账行为变更。 |
| `model/*.api.xml`、数据删除、nop-chaos-flux / nop-chaos-next / nop-entropy 外部仓库 | 否（未触及） | 无。 |

其余风险：
- `npm run check:state-machine-proofs` 预期仍为 `models=107 failed=63`（WI13 基线，`docs/context/project-context.md:53` 登记 WI4 基线 6 但当前实测 63；本项目父文档 `docs/architecture/state-machine-proof-check.md:205` 已登记 2026-12-21 新面 64，当前实测 63）。本次只改 `stateProp` 与 `<var>`，不改 `state`/`transition`，图性质逐字节不变；实测对修改后单模型跑 proof 检查，FAIL 集合与改前一致。
- `fsm-dict-missing` info 增加（平台字典 `wf/approve-status` 未入 KMS `dictionaries.json`）：`info` 非 problem，不污染 `convergence` exit；若 KMS 侧后续补录平台字典，属独立改进，不在本次上游范围。

---

## 4 (c) 验证命令与预期结果

### 上游（`/Volumes/data2/app/nop-app-erp`，现 T 态已实跑基线）

```bash
cd /Volumes/data2/app/nop-app-erp
npm run extract:state-machines                       # 改动 1 后再生 103 模型
npm run check:state-machine-proofs                   # 预期 models=107 failed=63（与改动前一致）
npm run gen:flow-report                              # 同步 docs/generated/flow-report/ + state-machines/README.md
npm run check:flow-report                            # 预期 gen-flow-report --check OK
~/nop-ib/bin/ib-run check --paths module-projects/model/app-erp-projects.orm.xml --json  # 改动 5；exit=0
mvn compile -DskipTests                              # 或 mvn clean install -DskipTests（项目-context.md:44,46）
```
预期：编译/构建 exit 0；`coverage-report.json` 中 `failed=0`、`extracted=103`；`state-machines/generated/*.fsm.xml` 全部含正确 `stateProp` 与 `<var name="entity" type="ErpXxx">`。

### KMS 侧重算（`/Volumes/data2/app/nop-app-kms`）

```bash
cd /Volumes/data2/app/nop-app-kms
node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm   # 改动 5 后重摄取字典
node tools/check-model-consistency.mjs --no-default-report --report _tmp/consensus-b/consistency.json
node tools/convergence.mjs --consistency _tmp/consensus-b/consistency.json --json
```
预期（与现 T 态 `analyzed/erp-model/consistency-report.json` 对比）：
- `MC-06`：`fsm-unknown-state-prop` **37 → 0**；`fsm-unknown-entity` **1 → 0**；`fsm-entity-name-unmapped` **2 → 0**；`fsm-state-value-not-in-dict` **101 → 0**（若改动 5 未执行则 =1）；`fsm-dict-missing` 为 `info`（不计 problem）。
- `MC-09`：`voucher-template-balance-unproven` **1 → 0**，`voucher-template-vacuous` =1（模板 2 无行，`info`，未归因）。
- `MC-01..05 / MC-07 / MC-08`：与改前逐项相等（2499/0/0/0/1421/0/0；MC-06 info 变化不影响）。
- `convergence.mjs`：`error=0 warn=0 unexplained=0 problems=0`，exit 0，**无需任何 `--attributed` 名单**；`docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 可据此关闭。
