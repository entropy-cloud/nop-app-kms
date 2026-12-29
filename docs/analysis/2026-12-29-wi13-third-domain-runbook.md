# WI13 第三域推广（mfg 领料）+ runbook 沉淀 — reconcile 分析档

> 计划权威：`docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-2000-wi13-third-domain-runbook-plan.md`（D1-D5）。执行日 2026-12-29，executor exec-wi13-mfg。

## 1. 承载源结论（Phase 1，C2 先于规约）

### 1.1 mfg trace 面实测（经 `runtime-trace-manifest.mjs` 只读 reader 加载 `_tmp/wi23/manifest.json`）

mfg 8 面全量在位（reader stepTraces 集合过滤枚举），逐面承载档表：

| trace 面 | steps | 拓扑面（states/events 实测） | 聚合面 | 触发链位置 |
| --- | --- | --- | --- | --- |
| ErpMfgForecastStateMachine | 10 | DRAFT/APPROVED/CANCELLED × approve/cancel | 无 | FSM 边 |
| ErpMfgJobCardStateMachine | 43 | OPEN→SUBMITTED→…→COMPLETED/CANCELLED | 无 | FSM 边 |
| **ErpMfgMaterialIssueStateMachine** | 10 | DRAFT/DONE/CANCELLED × confirm/reverseConfirm（投影 stepCount=10, transitionCount=2, stepErrorCount=8） | 无 | FSM 边；confirm 编排在 Java processor |
| ErpMfgMrpPlanStateMachine | 17 | DRAFT→FIRMED→RUNNING→COMPLETED | 无 | FSM 边 |
| ErpMfgSubcontractOrderApprovalStateMachine | 25 | 审批拓扑 | 无 | FSM 边 |
| ErpMfgSubcontractOrderDocumentStateMachine | 73 | 单据拓扑 × issueMaterials/receiveFinished 等 | 无 | FSM 边 |
| ErpMfgWorkOrderApprovalStateMachine | 25 | 审批拓扑 | 无 | FSM 边 |
| ErpMfgWorkOrderDocumentStateMachine | 101 | NOT_STARTED→…→CLOSED × checkAvailability 等 | 无 | FSM 边 |

抽验 ≥3 面封闭键：全 8 面 steps 键实测 `{state, event, expectedKind, transitionId}`，**无 `guardEvalResult` 键**（弱于 sales 13 面封闭五键可选面）；零业务金额字段（materialCost/materialCostDelta/issueQty/reservedRemaining 零命中）与 config 键投影。

### 1.2 erp 运行数据面核查

erp 仓无 runtime fact capture 面：`_tmp/wi23/` 为 FSM 模型轨迹（非业务运行数据）；kms `tools/data/` 中 materialCost 命中均为 kms DSL fact-model 命名面（`dsl-semantic-view/`），非 erp 业务数据源。聚合成本面（materialCostDelta）真实承载不存在 → 降级口径钉死。

### 1.3 C2 裁定：实测与 D1 预判**一致**（无方向性偏差）

mfg 8 面 trace 在位（预判✓）、无金额/config 投影（预判✓）、聚合面必降级（预判✓）。D1 选型裁定维持：mfg 领料（形态覆盖增量决定性：幂等 gate 强锚位 + 开关型/阈值型双 config 门控 + 跨域 step 链首次）；inventory 盘点落选留档（符号分派 gate ≈ sales 已验形态、公式 invariant ≈ settle 已验形态，增量薄）。

## 2. erp 静态锚实读核对记录（C1，Phase 2）

- **需求锚（D4 补行）**：`product-baseline.md:23`「工单领料确认时按 BOM 消耗控制分级校验领料量，扣减预留并生成出库移动单（`erp-mfg.reservation-enabled` 开关预留消耗，超预留按 `erp-mfg.over-pick-warning` 告警放行），出库成本汇总回写工单材料成本；已出库领料单重复确认为空操作。」——5 条 mfg 规约全部锚此行（行内容逐字实读）。
- **锚漂移管理**：插行于 `:23` 使 sales 序列锚「5. 付款与核销」`:32`→`:33`，sales-pilot.json 七处 `:32` 已重锚 `:33` 并实读核对行内容（「5. 付款与核销」）；finance `:21`/`:13`、sales `:22` 不受影响（行号 < 23），实读复核无位移。零 off-by-one。
- **Java 静态锚**（文字侧账，不入 source）：`ErpMfgMaterialIssueConfirmProcessor.java`：confirm 入口 `:45`，幂等短路（DONE return）`:50-52`，validateTransition `:53`，空行拒绝 `:56-58`，enforceConsumptionControl `:62`，consumeReservations 调用 `:71`，writebackWorkOrderLineActualQty `:74`，generateMove `:78`，aggregateIssueMaterialCost `:83`，dispatchIfApplicable `:91`，warnIfOverPick `:159 起`；`ErpMfgConstants.java`：ISSUE_STATUS_CONFIRMED `:56` / ISSUE_STATUS_DONE `:57` / CONFIG_RESERVATION_ENABLED `:96` / CONFIG_OVER_PICK_WARNING `:98`；`AbstractErpMfgMaterialIssueProcessor.java`：isReservationEnabled（AppConfig 默认 true）`:153-155`。设计断言（UC-MFG-06 `docs/design/manufacturing/use-cases.md:107-116`：领料量 ≤ 预留剩余量、pickedQty/reservedQty 回写公式）不在 source 白名单，文字侧账于此。

## 3. 规约入库与判定记录（Phase 3）

`tools/data/spec/mfg-pilot.json` 5 主 + 6 helper judgment（沿 sales 5+6 组织）：幂等 gate（mfg-issue-idempotent-gate）/开关型 config gate（mfg-issue-reservation-config-gate）/阈值型 gate（mfg-issue-overpick-guard）/成本守恒 invariant（mfg-issue-cost-conservation-invariant）/跨域 step（mfg-issue-confirm-sequence）。**执行修正（与 D2 表一处偏差，实测驱动）**：D2 表 step ensures 原含「CONFIRMED 瞬态→DONE」——judge 对 requires/ensures 用同一 facts 环境求值，`requires docStatus=='DRAFT' ∧ ensures docStatus=='DONE'` 单环境不可满足；修正为 ensures `moveCount >= 1 ∧ materialCostDelta >= 0`（移动单已生成 + 成本非负），状态瞬态迁移归 FSM 拓扑 trace 侧账（§1.1 MaterialIssue 面），登记入 §4.4 缺口②同口径。

fixture 覆盖：幂等两支（DONE 重入 no-op SATISFIED / 重入脏增量 VIOLATED witness 重放）/预留开关 ON 公式支（含违反 witness）与 OFF 零写支/超预留 warn 支与静默支双向/成本守恒平衡集 + 聚合不等 + 负值 witness/step requires/ensures 三反例/UNPROVABLE gate-unreachable-branch + E_FACT_SHAPE_MISMATCH 拒绝边界。

## 4. mfg-reconcile 对账记录（降级形态，Phase 3/4）

沿 sales-reconcile 三断言口径：①reader 真实加载 + mfg 8 面在位（含 E_MANIFEST_MISSING fail-loud）；②全 8 面投影封闭键断言 + steps 封闭键 + 无 guardEvalResult 实测加验；③mfg-pilot 承载档一致性断言（无 traceFacts 侧信道、聚合字段不遮蔽投影键、MaterialIssue 面投影抽验 stepCount=10/transitionCount=2）。**范围有限声明**落测试头注释：不承载聚合/门控面真实验证，防伪锚。

## 5. C1 弱锚清单输出

mfg 弱锚三条目加注已落 runbook 附录 A（`docs/architecture/spec-authoring-runbook.md`）：幂等 gate（需求行概括级，Java 短路谓词细节侧账）、预留/超量双 gate（config 谓词在 Java，沿 WI12 同口径）。既有 WI11 §5 三处 + WI12 §7 两处以四列格式转录进附录 A（C1 指定载体落地）。

## 6. WI13 mfg 试点覆盖缺口清单（§4.4 已追加同内容）

四类缺口（聚合成本面无真实捕获 → M5 前置件 (a)；step 六段 Java 编排/REQUIRES_NEW 凭证/跨域事务边界不在表达面 → schema v2 候选 #2；config 门控不可从 trace 侧证 → 沿 WI12 缺口③；inventory 盘点域未立项 → 后续推广候选）逐条落 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4「WI13 mfg 试点覆盖缺口清单」表。

## 7. 豁免登记（C3/D5）

mfg 规约编写中出现 1 处豁免冲动并按「UNPROVABLE/降级 + 登记文档链接」通路处理：**查无预留 no-op 零写入**（`consumeReservations` 中 reservation == null / lines empty 直接 return）未单列豁免条目——已由开关型 gate else 支 `mfg-reservation-noop` helper judgment 显式承载（零写入语义单列 helper，D2 表预判的两种处置中采纳了更优者），故**无 UNPROVABLE 登记条目**；数量登记：**豁免 0 处**（helper 承载 1 处），无 disposition/WAIVED 键实现（C3：schema v2 候选 #4，本计划零 schema 改动）。

## 8. Verification（实测记录）

- `node --test tools/tests/spec-obligations.test.mjs`：52/52 绿（既有 44 用例零回归 + mfg-pilot-tests 新 8 用例）。
- `node --test tools/tests/mfg-trace-reconcile.test.mjs`：3/3 绿（降级形态判据 = §4 三断言全过 + 范围声明落档；命令 exit 0 如实）。
