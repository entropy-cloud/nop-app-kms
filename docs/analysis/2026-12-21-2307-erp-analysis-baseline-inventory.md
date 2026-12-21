# 2026-12-21-2307 erp 分析基线清单（WI1）

> Roadmap: `docs/roadmaps/erp-analysis-convergence-roadmap.md` E0-WI1。
> 用途：本 roadmap 的所有收敛计数以本记录为基线。重跑命令在 §1，数字在 §2–§7，归因队列在 §8。
> 被分析对象：`/Volumes/data2/app/nop-app-erp`，HEAD `4af084be3`（2026-12-21T22:47+08:00）。分析工具：本仓 HEAD `57b8514`。

## 1. 输入与重跑命令

```bash
cd /Volumes/data2/app/nop-app-kms
ERP=/Volumes/data2/app/nop-app-erp
node tools/ingest-orm.mjs --input "$ERP" --output analyzed/erp-orm
node tools/ingest-model.mjs --input "$ERP" --output analyzed/erp-model
node tools/ingest-annotations.mjs --input "$ERP" --output analyzed/erp-annotations --orm analyzed/erp-orm
node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --report analyzed/erp-model/consistency-report.json
XDEF=$ERP/_dump/nop-app/nop/schema/biz/state-machine.xdef
find $ERP/state-machines -name '*.fsm.xml' | sort > _tmp/wi1/models.txt
while read -r m; do node tools/fsm-check.mjs "$XDEF" "$m" 2>/dev/null | grep '^FAIL' | sed 's/  \[.*//'; done < _tmp/wi1/models.txt | sort | uniq -c | sort -rn
node tools/census.mjs --erp-dir "$ERP" --entropy-dir /Volumes/data2/app/nop-entropy --out _tmp/wi1/census.json
```

## 2. 产物规模（ingest 实测）

- **ORM**：19 modules、481 entities、7619 fields、293 dicts、1208 relations（`analyzed/erp-orm`）。
- **Model**：736 meta/view/biz 文件、368 entities（三面齐全）、9000 meta fields、7550 grid cols、17026 layout fields、2752 layout groups、220 declared actions、**0 diagnostics**（`analyzed/erp-model`）。
- **Annotations**：5 records，`status: violations`，2 条 dangling-anchor（见 §5）。

## 3. 一致性检查（check-model-consistency）

总计 **3920** findings：error **43**、warn **1360**、info **2517**。

| 数量 | severity | check/code |
| --- | --- | --- |
| 1250 | warn | MC-01/label-mismatch |
| 1170 | info | MC-01/label-substring-mismatch |
| 656 | info | MC-05/audit-insert-info |
| 655 | info | MC-05/audit-update-info |
| 110 | warn | MC-05/readonly-mandatory-conflict |
| 43 | error | MC-01/unknown-view-field |
| 36 | info | MC-01/custom-view-field |

上一轮（陈旧快照，2026-12-21 22:45 前后）为 3927，其中 1 条 `MC-02/missing-field`（`ErpAstCipProgressBilling.paymentDate`）。**重跑后该条消失**：erp 源 orm 中本就有 `PAYMENT_DATE` 列，旧快照落后于 erp HEAD。因此上一轮登记的 staleness 假设得到证实，该条不是 erp 缺陷。

## 4. fsm 判定（107 个状态机）

- 模型数 **107**，FAIL 行 **64**，退出码为 1 的模型 62。
- 按 check：`P3 终态封闭` 44、`P1 可达性` 18、`P4 无困局（可终结）` 1、`P2 无死锁` 1。
- 这些 FAIL 的类别分型（工具口径 vs 真实模型缺陷）是 E2-WI7 的工作，本记录只给计数。

## 5. annotations 违规

- `docs/annotations/ct.annotations.yaml:ANN-CT-001`：`dangling-anchor entity="ErpCtContract" not in erp-orm entity union`。
- `docs/annotations/fin.annotations.yaml:ANN-FIN-001`：`dangling-anchor entity="ErpFinVoucher" not in erp-orm entity union`。
- 另外 `review.status=pending share 1`（report-only，不阻塞）。
- 待归因：注释里用的是短名（`ErpCtContract`）而 ORM 实体并集是 FQ 名（`app.erp.ct.dao.entity.ErpCtContract`）——是 erp 注释数据的问题，还是工具应解析短名，需看 annotation schema 与 erp 约定后判（WI2 队列）。

## 6. 普查（census，nop-census-v1）

| repo | kind | count |
| --- | --- | --- |
| nop-app-erp | state-machine | 107 |
| nop-app-erp | task | 0 |
| nop-app-erp | wf | 4 |
| nop-app-erp | xbiz | 736 |
| nop-entropy | state-machine | 2 |
| nop-entropy | task | 163 |
| nop-entropy | wf | 84 |
| nop-entropy | xbiz | 446 |
| _tmp | state-machine | 2 |

hypotheses：H1–H5、H7 verified=true；**H6 verified=false**（不可判定，按设计登记）。

## 7. gap-registry（重跑后）

7 gaps：`GAP-retrieval`、`GAP-cross-consistency`、`GAP-dimension-xmeta-view-api`、`GAP-axis-acctSchemaId`、`GAP-axis-posted`、`GAP-axis-ui-visibility`、`GAP-axis-tenant`。

## 8. 基线结论与归因队列（下一轮起）

基线问题计数：**error 43**（14 个实体）、**annotations 违规 2**、**fsm FAIL 64**（待分型）、warn 1360（待分型）、info 2517（默认不是问题）。

43 条 unknown-view-field 按实体（entity: field1, field2, ...）：

```text
app.erp.cs.dao.entity.ErpCsTicket: autoResolve, batchInfo, defectDescription, materialId, quantity, resolution, severity
app.erp.fin.dao.entity.ErpFinAccountingPeriod: reason
app.erp.fin.dao.entity.ErpFinBudgetScenario: newFiscalYear, rule, strategy, targetScenarioId
app.erp.fin.dao.entity.ErpFinReconciliation: previewBody
app.erp.fin.dao.entity.ErpFinVoucher: balanceBadge, previewBody, quickTemplate
app.erp.fin.dao.entity.ErpFinVoucherTemplate: previewTemplate
app.erp.hr.dao.entity.ErpHrEmployee: effectiveDate, employeeId, handleContract, targetDepartmentId, targetPositionId, targetSuperiorId
app.erp.mfg.dao.entity.ErpMfgCostRollupLine: laborBand, materialBand, overheadBand, subcontractBand
app.erp.mfg.dao.entity.ErpMfgSubcontractOrder: destWarehouseId, receivedQty, sourceWarehouseId
app.erp.mfg.dao.entity.ErpMfgWorkOrder: completedQty, workOrderProgress
app.erp.pur.dao.entity.ErpPurInvoice: copyFromReceive
app.erp.pur.dao.entity.ErpPurReceive: copyFromOrder
app.erp.sal.dao.entity.ErpSalDelivery: copyFromOrder
app.erp.sal.dao.entity.ErpSalInvoice: copyFromDelivery
```

归因顺序（WI2）：先 annotations 2 条（源文件小、可直接对照 erp schema），再 43 条 view fields（每条判 `tool-false-positive` 或 `erp-defect` 并附源文件证据）。

## 9. 后续归因进展（WI2/WI3，2026-12-21 夜）

- **annotations 2 条 → `tool-false-positive`（已修 KMS 工具）**：erp 注记协议 `docs/architecture/ai-annotation-protocol.md` §2.1 规定 `entity: <EntityShortName>`，而 `tools/ingest-annotations.mjs` 只认 FQ 名。修复：短名唯一命中即解析、多候选报 `ambiguous-anchor`（不猜）；版本 1.1.0；新增 2 个回归测试。重跑：`exit 0`、`status: clean`、`entities` 注册表 368。
- **43 条 `MC-01/unknown-view-field` → 37 条 `tool-false-positive`（已修 KMS 工具）**：这些是 form 的 `<cells><cell custom="true">` UI 控件（button 等），不是数据字段；`ingest-model` 没捕获 form cell 的 `custom`，`MC-01` 也只对 grid 豁免。修复：`ingest-model` 按 id 把 `custom="true"` 回贴到布局字段；`MC-01` 对任意 surface 的 `custom="true"` 记 `custom-view-field`（info）。重跑：error 43 → **6**，custom info 36 → **73**；新增 `ingest-model` 断言。
- **剩余 6 条 error → `erp-defect`（已在上游修复）**：layout token 出现在**没有对应 `<cells>` 声明**的 form 中（`ErpPurReceive`/`ErpPurInvoice`/`ErpSalDelivery`/`ErpSalInvoice` 各 1，`ErpFinVoucher` 2）。修复 = 把 `edit` form 已有的 `<cell custom="true">` 声明镜像到 `add` form（按钮脚本只填子表，不依赖已保存记录）。erp 提交 `897bc85e5`（5 个 view 文件，+280 行）；erp 侧结构验证：`tools/xml-loose.mjs` 解析 5/5 通过（ElementTree 因既有的未绑定命名空间前缀而拒绝，不是本次改动引入）；KMS 重跑 `check-model-consistency`：**unknown-view-field error 0**。
- **回归**：`ingest-model.test.mjs` 7/7、`ingest-annotations.test.mjs` 7/7、`check-model-consistency.test.mjs` 24/24、`check-model-consistency --self-test` 通过。MC 的 form-custom 分支已补 self-test fixture（form `<cells><cell custom="true">` → custom-view-field info；未标记字段仍为 error）。MC-01 的 owner doc 更新结论：`knowledge-surface-epistemics.md` §6 只按 check 登记类别、不逐 code 枚举，code 集合由工具 registry 拥有，因此无需改 owner doc（recorded as No owner-doc update required）。

## 10. 警告面分型（WI5）

- **`MC-01/label-mismatch` 1250 → 策略/展示问题，已降为 `info`**：实测分布 948 条 zh↔zh、292 条 en↔en、10 条 zh↔en；方向双向（view 更业务化如 `orgId: "Business Org"` vs xmeta `"Organization"`；也有 xmeta 带内部注记如 `"使用人(往来单位,旧字段保留)"`）。最高频字段 `orgId` 177、`businessDate` 65、`code` 40、`partnerId` 19。没有证据表明是拼写错误或坏引用：nop 的 view label 是对 xmeta displayName 的展示层覆盖，属展示自由度。处置：registry `severityPolicy['label-mismatch']` 由 `warn` 改为 `info`（owner doc §6 已声明 MC severity 是登记的策略判断），条目保留可见，不删除。重跑：warn 1360 → **110**，total 3920 不变。
- `MC-01/label-substring-mismatch` 1170 与 MC-05 audit info 1311 本已是 `info`，不改。
- `MC-05/readonly-mandatory-conflict` 110 仍是 `warn`（WI6 待分型）。
- fsm 64 FAIL 待 WI7 分型。

## 11. 警告面分型（WI6）

- **`MC-05/readonly-mandatory-conflict` 110 → 策略/展示，已降为 `status-workflow-readonly-info`（info）**：全部是 status/workflow 列——`docStatus` 52、`approveStatus` 46、`status` 4，其余 `approvalStatus`/`calcStatus`/`matchStatus`/`paymentStatus`/`postedStatus`/`returnStatus` 各 1–2。这些列由工作流写入、表单只读展示是合法模式；旧规则只在 xmeta `updatable=false` 时才降级，现改为按「状态列」统一判定（`isStatusWorkflowField` = 声明集合 ∪ `*Status`）。重跑：**warn 110 → 0**，3920 条全部为 info（error 0 / warn 0）。

## 12. fsm FAIL 分型（WI7，进行中）

- 基线 64 FAIL：`P3 终态封闭` 44、`P1 可达性` 18、`P4 无困局（可终结）` 1、`P2 无死锁` 1。
- **P3 全量证据**：44 个模型、47 个 final state 带出边；事件分布 `reverseApprove` 28、`approve` 4、`reverse` 3、`submit` 3、`convert` 2、`cancel` 2，其余 `reverseClose`/`renew`/`reverseCostAdjust`/`reverseConfirm`/`reverseCompletion` 各 1。
- **运行时语义证据**（`nop-entropy` `nop-utils/nop-fsm/.../StateMachine.java`）：`isFinal()` 只在 `moveToNext` 里触发 `onDone` 完成后继；没有任何代码禁止 final state 上的事件迁移。因此「final 状态带反冲/重开边」是运行时可用的业务模式，不是死代码。
- **暂定归因**：P3 的硬 FAIL 属工具策略过严（over-freezing），不是 erp 模型缺陷。需要在两种收口间裁决：(a) 改工具——把「final 带出边」降为 measured 事实（保留可见性）；(b) 改 erp——去掉这些状态的 `final="true"`。两种都有较大波及面（failset、corpus-inventory fixture、erp 侧基线），需单独一轮实施。
- P1（18）、P2（1）、P4（1）尚未分型。

## 13. P1/P2/P4 分型（WI7，进行中）

- **P1 18 条中 15 条为同一模式**：pur/sal 的 document state machines 都报 `ACTIVE` 不可达。证据：`ErpPurOrderDocumentStateMachine.fsm.xml` 中 `ACTIVE` 只有出边 `cancel→CANCELLED`、**无入边**；erp 代码里 `DOC_STATUS_ACTIVE` 只有常量声明（`module-purchase/erp-pur-dao/.../ErpPurDocStatus.java:23`），没有任何赋值。结论：不可达是代码事实（未被使用的枚举状态 / dead state），**不是 KMS 工具误报**；归因为 erp 侧遗留状态（清理或显式登记），不是工具口径。
- 其余 P1：`ErpApsOperationOrder`（5 状态）、`ErpB2bEdiDoc`（2）、`ErpMfgWorkOrder`（6）、`ErpPrjTimesheet`（1）待逐个查。
- **P2/P4 各 1 条**：`ErpPrjProjectSettlementApprovalStateMachine` 的 `REJECTED` 同时是死锁与困局，待查（可能是真实模型缺陷：REJECTED 无出边且非终态）。
- P3 的收口需要人工批准（降级 = 移除阻塞面，autonomy policy 不允许 AI 自行放宽），已记录在 §12。

- **其余 P1 的实测归因**：这些状态在 erp 代码里确实被赋值，但不是经状态机迁移，而是直接写状态：`OP_STATUS_PLANNED`（`ErpApsSchedulingEngine` 4 处）、`SCHEDULE_STATUS_ARCHIVED`（`ErpApsScheduleBizModel`）、`WORK_ORDER_STATUS_STOCK_PARTIAL/STOCK_RESERVED`（`KitAvailabilityResult`）、EdiDoc `state=RECEIVED`（`ErpB2bAsnHandleInboundWebhookProcessor:107`）。结论：生成的 fsm 只含状态机声明的迁移，直接状态写入造成模型不可达；这是 erp 侧「状态变更绕过状态机」的真实信号（或提取器口径需扩展），需 erp owner 裁决，不是 KMS 工具误报。
- **REJECTED 死锁/困局**：`ErpPrjProjectSettlementApprovalStateMachine.java:43` 明说「REJECTED 为可达汇（无出边），非声明终态」——这是有意的模型约定：拒绝状态是结构汇而不是 `final`。要么 erp 标 `final="true"`（并同步 terminalStatuses 期望），要么工具承认「汇」为合法终态；需裁决。

## 14. 收敛评估（WI10 前置，2026-12-21）

按本 roadmap 的「问题定义」逐类计数：

| 类别 | 计数 | 状态 |
| --- | --- | --- |
| 未解释的 `error`（MC） | **0** | 已归零（44 → 0：1 陈旧快照、39 工具误报、6 erp 缺陷已上游修复） |
| 未解释的 `warn`（MC） | **0** | 已归零（1360 → 0：1250 展示策略、110 状态列策略） |
| annotations 违规 | **0** | 工具修复后 exit 0（原 2 条短名误报） |
| fsm FAIL 未分型 | **0** | 64 条全部分型（P3 44 工具策略、P1 18 erp 状态、P2/P4 1 汇约定） |
| 深度问题失败 | **0 / 11** | 11 题全答，含 3 次自我修正（Q4、Q11、Q5 口径） |

仍待人工裁决（不是未分型，而是需要批准才能改口径/改模型）：

1. **P3 终态封闭**：44 条 final 状态带反向边。证据表明这是合法业务模式（运行时只在 onDone 用 isFinal，erp 测试断言这些 terminal statuses）。把 P3 降为 measured = 移除阻塞面，`ai-autonomy-policy` 不允许 AI 自行放宽。
2. **直接写状态**：4 个模型的不可达状态由 `setStatus` 直接写入（不经状态机）。erp 侧要么建模这些迁移，要么提取器扩口径。
3. **REJECTED 汇约定**：erp 源码明说「可达汇、非声明终态」。要么标 `final`，要么工具承认汇为终态。

工具侧已完成的迭代：annotations 短名解析、form custom cell 归类、MC label-mismatch/状态列策略、`entityModules` 多模块归属（并据此撤回两条错误结论）。新增的登记面：`entityToModule` 的 last-writer 语义保留为兼容，消费者应用 `entityModules`。

结论：**所有机器可判定面已归零**；收敛只因 3 项需要人工/erp owner 批准的口径裁决而未完成。

## 15. 用户裁决与迁移清单（2026-12-22）

- **裁决**：绕过状态机的状态写入必须迁回状态机建模；`REJECTED` 由 AI 按业务语义综合裁决；文档/模型/工具需要完善或修改的直接做（授权范围含 nop-entropy 模型定义）。
- **P3 未单独裁决**：按「完善模型定义」的方向处理，不擅自把阻塞面降级。
- **迁移清单（实测写入点）**：
  1. **APS `ErpApsOperationOrder`**：`ErpApsSchedulingEngine` 4 处 `op.setStatus(OP_STATUS_PLANNED)`。erp 源码自述 DRAFT→PLANNED 是纯算法写、无守卫，但 `ErpApsOperationOrderStateMachine.transitions()` 已声明该边「仅供可达性分析」；生成的 fsm XML 来自 D.json 守卫表，缺这条边 → 属**提取器/模型定义缺口**，不是业务缺陷。
  2. **B2B `ErpB2bEdiDoc`**：`ErpB2bAsnHandleInboundWebhookProcessor:107` 以 `state=RECEIVED` 直接创建 EdiDoc；SM 已声明 RECEIVED 状态与 `archive` 迁移，但没有进入 RECEIVED 的声明边。
  3. **MFG 工单**：service 层未命中 `setStatus(<WORK_ORDER_STATUS_*>)`；需查 `setDocStatus` 或其它写法。
  4. **PRJ Timesheet**：未发现直接写 `REJECTED`；不可达来自 SM 缺边而非直接写入。
- **下一步**：优先修 erp 侧提取器（把 `transitions()` 声明的边并入生成模型）或人工补 fsm 边后重跑校验；再逐案把 Java 写入改为 SM 调用（无守卫的算法写保留并显式登记）。
- **进展（本轮）**：已在 erp 上游补 APS `DRAFT→PLANNED` 声明边（`nop-app-erp` `5c92a9226`）：该模型 P1 不可达状态 **5 → 1**（只剩 `ON_HOLD`）。`ON_HOLD` 无任何入边、也不在 `ErpApsOperationOrderStateMachine.transitions()` 中，属死枚举状态，登记待清理。按 (model, check) 计的 failset 不变（P1 仍因 ON_HOLD 失败），所以基线文件无需移动。
- **B2B EdiDoc 归因（本轮实测）**：模型 `initial=TO_SEND`；SM 的 `transitions()` 声明了 `markError(TO_SEND|SENT|RECEIVED→ERROR)` 与 `retry(ERROR→TO_SEND / ERROR→RECEIVED)`，但 D 驱动的生成模型里 ERROR 只有 `cancel→CANCELLED`，因此 ERROR 无入边、`RECEIVED`/`ARCHIVED` 不可达。手工补边可行但脆弱（transition 是自闭合标签），持久修复应改 erp 提取器：把 `transitions()` 声明边并入生成模型（并标记来源）。已撤回本轮的手工编辑，工作树保持干净。
- **提取器 union 已实现（erp `fa21ddf6e`，默认关闭）**：`--include-declared` 把 `transitions()` 声明边并入 D 驱动模型并计数。开启后实测：APS P1 PASS（原 5 个不可达）、EdiDoc P1 PASS（原 RECEIVED/ARCHIVED）；但总 FAIL 行 64 → **67**，因为 EdiDoc 新增 `P5 [ERROR::retry]`——`retry` 是方向相关的多目标动作（出站 ERROR→TO_SEND、入站 ERROR→RECEIVED），无守卫模型无法表达为确定性。启用该 flag 为默认之前必须先解决这条 P5 口径（例如为声明多目标动作登记例外）。
- **Timesheet 归因（本轮实测）**：不是绕过状态机——`ErpPrjTimesheet{Submit,Approve,Cancel}Processor` 调用 `stateMachine.*TargetStatus()` 再 `setStatus`。`ErpPrjTimesheetStateMachine.transitions()` 的 `reject` 是 SUBMITTED→UNSUBMITTED，从不进入 `REJECTED`；因此 `REJECTED` 是**死枚举状态**（与 APS `ON_HOLD`、EdiDoc `TO_CANCEL`、pur/sal `ACTIVE` 同类），不是工具误报。
- **MFG 工单**：在 `module-manufacturing/erp-mfg-service` 中没有找到 `ErpMfgWorkOrderStateMachine.java`，也没有命中 `setStatus(<WORK_ORDER_STATUS_*>)` 的直接写入；该案仍**未定位**（需按 bean 名搜索真实 SM 类与状态写入点），不猜。
- **MFG 工单归因（本轮实测）**：`ErpMfgWorkOrderProcessor:142` 用 `wo.setDocStatus(result.getResultingStatus())` 直接写；`ErpMfgWorkOrderDocumentStateMachine.transitions()` 已声明相应边（17 条）。在 `--include-declared` 模型下该机 P1 **PASS**（基线 6 个不可达）。因此它同属「提取器缺口 + 直接写入」：模型补边可解可达性，代码侧仍应改为调用 SM 方法。
- **四案汇总**：APS、EdiDoc、MFG 的 P1 均可由声明边 union 解决（EdiDoc 另带 P5 多目标代价）；Timesheet 是死枚举。剩余工作 = P5 多目标口径 + 死枚举清理 + 把直接写入改为 SM 调用。
- **声明边 union 已默认启用（erp `46d0a9d95`）**：failset 64 → **63** 对（移除 APS/EdiDoc/MFG 的 P1；新增 `ErpAstAsset`/`ErpQaNonConformance` 的 P3，属新可达终态带反向边的既有约定）。erp 单体与 KMS 的 P5 已对齐（vendor 副本按对照更新），`failset-equality` OK 且命中 63 条基线；KMS fixture `tools/tests/fixtures/failset-baseline.json` 已按新基线更新。

## 16. 收敛评估更新（union 启用后）

- fsm failset：**63** 对（原 64；声明边 union 默认启用后），`failset-equality` 两侧一致且命中基线。
- 全量工具测试：`node --test 'tools/tests/*.test.mjs'` **411 tests / 409 pass / 0 fail / 2 known skips**（exit 0）。
- P5 口径收紧后新增的真实候选：`creditcard-lifecycle.validated` 的 `[underReview::approve]`（已入 corpus-inventory fixture）。
- 仍未完成：把直接状态写入改为 SM 调用（APS 4 处、MFG 1 处、EdiDoc 建单）、死枚举状态清理（`ON_HOLD`/`TO_CANCEL`/`ACTIVE`/`REJECTED`）、WI7/WI9/WI10 的最终勾选。
- **APS 直接写入的迁移边界（实测）**：`ErpApsOperationOrderStateMachine` **没有** `plan` 方法；erp 源码明确裁定 `ErpApsSchedulingEngine` 的 `DRAFT↔PLANNED` 写是「纯算法 POJO 按可行性写状态，无可集中守卫」，并说明 `transitions()` 声明该边仅供可达性分析。因此「迁移到状态机建模」在这一处不是改调用点，而是要新增 SM 迁移方法（如 `plan()`）并让引擎依赖 SM 实例——属 erp 设计变更，需要 erp owner 的设计裁决。声明边 union（已启用）已经让**分析模型**包含该边，是当前可做的最诚实一步。
