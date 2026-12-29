---
status: active
mission: erp-compliance-and-spec-reasoning
work-item: M3-WI12
verify: [sales-pilot-tests, sales-reconcile]
---

# 2026-12-29-1930-wi12-sales-pilot-plan WI12 sales 规约试点（信用检查/核销守恒 + nop-rule 决策矩阵接入面评估）

> Source: kms `docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M3-WI12（「sales 试点（信用检查/核销守恒——验证『谓词+配置门控分支』形态 + nop-rule 决策矩阵接入面）」，deps: WI11）。
> Related: kms `docs/analysis/2026-12-29-wi11-pilot-adjudication.md`（§6.1 裁定条件 C1-C4，本计划逐条落实）；kms `docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1530-wi10-finance-pilot-plan.md`（形态先例与结构范本）；kms `tools/spec-obligations.mjs` + `tools/data/spec/finance-pilot.json`（基座）；erp `module-sales/erp-sal-service/.../CreditLimitChecker.java` / `ReceiptSettler.java`（实现锚点）。

## Current Baseline（实读基座与 sales 锚点实测，2026-12-29）

- **WI11 裁定条件（本计划的硬约束）**：
  - **C1 锚定纪律门**：每个规约条目 source 锚须实读核对行内容；弱锚显式加注并进 WI13 runbook；validateSourceRef 行语义校验属 schema v2 候选，本计划不实现。
  - **C2 事实承载先行**：sales 试点先确认投影事实的真实承载源（trace/运行数据/合成降级口径）再写规约；禁止先写规约后造无承载纯合成对账冒充真实验证。落实为 Phase 1（承载源实测）先于 Phase 3（规约声明），且 Decisions D1 在 Phase 1 实测结论之上钉死。
  - **C3 disposition 键随 schema v2 落地**：本计划只登记（schema v2 候选 #4），不实现；sales 试点如出现豁免条目，沿用「UNPROVABLE + 登记文档链接」通路且数量显式登记。
  - **C4 WI14 并行**：feature-coverage 扩全与本计划无依赖，不纳入本计划范围。
- **spec-obligations.mjs（685 行，WI10 后基线）**：spec-input-v1 三形态封闭 schema（`step`/`judgment`/`invariant`）+ spec-verdict-v1 三值 judge + `projectTraceFacts()`；`TRACE_SOURCE_VALUES` 封闭集现为 `['synthetic','wi23-manifest']`（:68，WI10 D2 扩展结果）；`validateSourceRef`（:115-118）接受 `docs/requirements/` 与 `../nop-app-erp/docs/requirements/` 双前缀（WI10 D3）；judgment gate 互引环校验 `E_GATE_CYCLE` 已落地（WI10 D4）；`SOURCE_KEYS={file,line}` 封闭，无行语义校验（C1 缓解=人工纪律）。测试基线：`npm run test:spec` 36/36 绿。
- **sales FSM trace 面（实测在位，`_tmp/wi23/traces/`）**：sales 域 15 面 trace 在位——ErpSalQuotation/Order/Delivery/Invoice/Receipt/Return 的 Approval+Document 状态机 ×12 + `sal-approval.fsm.xml.trace.json`（24 steps）。抽验 `generated__ErpSalReceiptDocumentStateMachine.fsm.xml.trace.json`（7 steps）：`{state:"ACTIVE",event:"cancel",expectedKind:"transition"}`、`{event:"__wi26_no_match__",expectedKind:"error:no-transition-for-event"}`——runtime-trace-v1 封闭五键 `{state,event,expectedKind,transitionId?,guardEvalResult?}`，**无任何业务金额字段**（与 finance 结论一致）。
- **erp CreditLimitChecker 实测**：`check()`（:109-133）：`creditLimit==null` 放行（no-limit 短路）；`outstanding = sumOutstanding(customerId)`（跨单据聚合）；`available = creditLimit − outstanding`；订单金额经 `toFunctional(amount, exchangeRate)` 折算本位币；判定语义 `available < orderAmountFunctional` 即超额。`checkCreditHold()`（:136-160）：信用冻结语义 `available < 0`（本单不叠加占用）。三级配置门控：`AppConfig.var("erp-sal.credit-check-level")`（:271-273，默认 `SOFT_WARNING`），`HARD_BLOCK` 抛单据类型对应错误码 / `SPECIAL_APPROVAL` 持专项权限放行否则抛错 / `SOFT_WARNING` 告警放行（:180-184 + enforceOverLimit）；另有开关 `erp-sal.credit-check-on-delivery` / `-on-invoice`（默认 false）与聚合口径键 `erp-sal.credit-check-include-ar`（默认 true）/ `-ar-fallback`（ErpSalConstants.java:39-66）。触发点：`ErpSalOrderProcessor.java:181` 订单审核时调用 `check()`——**触发链在 Java processor，不在 FSM 迁移边/守卫上**。
- **erp ReceiptSettler 实测**：`settle()`（:57-134）：`APPROVED` 校验 + 已作废拒绝守卫（P2-CK-sal-010）；**循环累积主体在 Java**——逐条分配明细循环：非正金额跳过、发票余额守卫（`amount > invoiceBalance` → `ERR_SETTLE_OVER_INVOICE_BALANCE`）、收款余额守卫（`amount > receiptRemaining` → `ERR_SETTLE_OVER_RECEIPT_BALANCE`）、落 ReceiptLine 后 `receiptRemaining` 递减、`touchedInvoices` 累加；循环后 `recomputeInvoiceReceived` / `recomputeReceiptWrittenOff` 回写。`reverseSettlement()`（:136-169）：负金额反向 ReceiptLine 恢复余额，幂等（无既有核销空操作）。
- **erp 需求锚定现状**：`docs/requirements/product-baseline.md` 实读——:31「5. 付款与核销」为 O2C 流程序列行（可承载核销语义，需执行时复核行内容）；**无信用检查专属需求行**（grep「信用」零命中）——沿 WI11 §5 弱锚清单口径，属弱锚，处置见 D4。
- **nop-rule 接入面实测**：nop-entropy `nop-rule/nop-rule-core` 在位：`io.nop.rule.core.model.RuleDecisionMatrixModel`（决策矩阵模型）+ xlsx 决策矩阵用例 `_vfs/nop/rule/test/test-matrix.rule.xlsx`（TestRuleExcelParser / TestRuleTableModelParser 消费）。**erp 侧零接入**：`module-sales/*/pom.xml` 与 `app-erp-all/pom.xml` grep `nop-rule` 全部 0 命中——erp 无任何 nop-rule 依赖或接线点。

## Goals

- sales 试点先完成 **C2 承载源实测与结论钉死**（Phase 1），再落规约——诚实分档：拓扑面（sales FSM trace）真实验证 / 聚合金额面（信用占用、核销余额）合成判定 + 静态锚 + 缺口登记。
- sales 规约条目（建议 5 条，见 D2）落 `tools/data/spec/sales-pilot.json`：「谓词+配置门控分支」以 judgment gate 表达（credit-check-level 三级策略谓词 → 拒绝 vs 放行/告警分支）；核销守恒以 invariant 表达结果不变式（分配后 Σ核销==收款额 ∧ 余额非负），循环累积主体诚实留 Java。
- nop-rule 决策矩阵接入面评估结论落档（D3）：形态可行性（RuleDecisionMatrixModel 能否表达信用检查谓词+策略分支）+ erp 实际接入点判定（实测无）→ 不接线的缺口登记。
- 全部规约 judge 三值判定有 fixture 测试；sales trace 真实承载面（如可承载条目）经 reader + projectTraceFacts 差分对账。
- 锚定纪律（C1）落实：credit-check 需求行缺失处置（erp 补一行或弱锚加注，D4 裁定），弱锚清单输出为 WI13 runbook 输入。

## Non-Goals

- 不实现 disposition/WAIVED 承载键（C3：schema v2 落地面，本计划只登记）。
- 不做 erp-runtime-capture（聚合 fact 真实采集 harness，schema v2 候选 #3 / M5 前置件 (a)）；聚合面沿用合成降级口径并登记缺口。
- **不接线 nop-rule**：不给 erp 引入 nop-rule 依赖、不改 erp 任何代码（沿 WI10「不修 erp 代码」边界；erp 需求行文档除外，D4）。nop-rule 评估仅读侧，结论落档。
- 不做静态求解器/符号证明（M5 / WI15-WI17 面）；judge 仍只对给定事实输入求值。
- 不实现 WI13 的第三个域推广与 runbook 本体（本计划只输出弱锚清单作为其输入）。
- 不触碰 roadmap/台账勾选（coordinator 收口面）；不修改 `tools/semantic-core/**`、`tools/fsm-lib/**` 现有文件（只读消费）。
- 不迁移 `_tmp/wi23/` 数据面（WI18 CI 接线面，按现状路径只读消费）。

## Task Route

- Type: `implementation-only change` + 一行 erp 需求文档（跨仓：erp 侧仅 `docs/requirements/product-baseline.md` 可选一行，见 D4；kms 侧 fixture + 测试 + 分析档）。
- Owner Docs: kms `docs/analysis/2026-12-29-wi11-pilot-adjudication.md`（C1-C4 约束权威）；kms roadmap M3-WI12；kms `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4（缺口清单追加落点）；erp `docs/requirements/product-baseline.md`（需求行 owner）；kms `docs/age-guides/plan-authoring-and-execution.md`（格式权威）。
- 验证命令：`node --test tools/tests/spec-obligations.test.mjs`（pilot fixture 并入或新建 sales 测试文件，执行者按既有测试组织择一）；`node --test tools/tests/sales-trace-reconcile.test.mjs`（新建，sales 真实承载面对账）。
- 分仓提交纪律：erp 仓提交只含 product-baseline.md 需求行（若 D4 裁定补行）；kms 仓提交含规约/测试/分析档。两仓不得混合提交。
- Skill Selection Basis: 规约声明 + fixture 测试 + 评估落档，无可复用技能匹配。Skill: none。

## Infrastructure And Config Prereqs

- kms 与 erp 为 sibling checkout（`../nop-app-erp`，SourceRef 跨仓解析依赖此布局，WI10 D3 既有语义）。
- `_tmp/wi23/manifest.json` + `traces/`（109 条目，含 sales 15 面）在位（已实测）；reader `runtime-trace-manifest.mjs` 只读消费，Node >= 18。
- erp 侧需求行插入（若执行）不改任何生成面/模型面（docs 纯文档行）。
- No infra prereqs beyond existing baseline（无新依赖；nop-rule 评估零接线）。

## Decisions（实读基座后钉死；D1 依赖 Phase 1 实测复核确认）

- **D1（C2 核心裁定）投影事实承载源选型：方案 (a) 受限接入——sales FSM trace 面承载「单据/审批拓扑」真实验证；信用占用与核销守恒聚合面无真实承载，降级「合成 judge + 静态锚 + 缺口登记」，沿 WI10 finance 先例，不伪装。** 实测依据：①wi23 sales 15 面 trace 均为 runtime-trace-v1，steps 封闭五键无业务金额字段，`projectTraceFacts()` 投影面只有状态谓词/事件结果/步计数——`available = creditLimit − Σoutstanding`、`Σ核销 == 收款额`、发票/收款余额等**聚合金额事实根本不在任何 trace 数据面内**；②erp 无 runtime capture 面（WI11 缺口①未消解，M5 前置件 (a) 未启动）；③credit-check 触发链在 `ErpSalOrderProcessor.java:181` Java 调用点，**不在 FSM 迁移边/守卫上**——故「配置门控分支」不可从 trace 求值侧证（trace 无 config 键投影），只能静态锚 Java 实现 + 合成 facts 判定；④trace 可真实承载的仅剩单据状态机拓扑（如 Receipt Document `ACTIVE+cancel → transition`、无匹配事件拒绝），若纳入条目须在 Phase 1 实测后按「有真实增量证据」标准取舍（拓扑面 finance 已验证过同构形态，无增量则不重复立项）。执行时若 Phase 1 实测与上述不符（如发现新的数据面），以真实数据为准修订本决定并落档——反向（先写规约后造数据）禁止。
- **D2 规约条目选型（建议 5 条，Phase 3 落 `tools/data/spec/sales-pilot.json`）**：

  | id | 形态 | 声明要点 | 承载档 | 锚（C1：执行时实读核对行内容后回填） |
  | --- | --- | --- | --- | --- |
  | sal-credit-available-invariant | invariant | `available == creditLimit − aggOutstanding`（aggregates 投影 Σoutstanding；折算汇率语义入 factsShape 字段口径，表达式只写本位币不变式） | 合成 + 静态锚 `CreditLimitChecker.java:109-133`（实现实测点） | product-baseline credit-check 需求行（D4，若补）或弱锚加注 |
  | sal-credit-check-gate | judgment | gate `on: creditCheckLevel != 'OFF'`，then 支 invariant（超额即拒绝语义：`available >= orderAmountFunctional` 不变式在 strict 分支成立），else 支放行——**「谓词+配置门控分支」形态载体**：谓词=配置键取值，分支=拒绝 vs 告警/放行 | 合成（触发链在 Java 非 FSM，trace 不可证） | 同上 + `ErpSalConstants.java:39-42` 静态侧账 |
  | sal-settle-conservation-invariant | invariant | 分配后结果不变式：`aggAllocation == receiptTotal − receiptRemaining` ∧ `receiptRemaining >= 0` ∧ 每发票 `receivedAmount <= totalAmountWithTax`（**循环累积主体留 Java**，规约只锁结果守恒与余额非负——边界诚实化，不在 spec schema 表达循环） | 合成 + 静态锚 `ReceiptSettler.java:57-134` | product-baseline.md:31「付款与核销」行（执行时实读复核行内容是否承载核销语义） |
  | sal-settle-over-balance-guard | judgment | gate `on: allocationAmount > invoiceBalance ∨ allocationAmount > receiptRemaining`，then 支拒绝不变式（`settleErrorCount >= 1`） | 合成（守卫在 Java 循环内，trace 无承载） | `ReceiptSettler.java:99-113` 静态锚（守卫抛错实测点） |
  | sal-reverse-settlement-judgment | judgment | gate `on: settledTotal == 0`，then 支幂等不变式（无核销则无反向行），else 支恢复不变式（负金额行 Σ == 既有核销 Σ） | 合成 + 静态锚 `ReceiptSettler.java:136-169` | 同 ：31 行 |

  条目数 5（roadmap 3-5 上限内），形态覆盖 invariant ×2 / judgment ×3（gate ×3，含配置门控分支新形态先例）。**循环本身、汇率折算函数、sumOutstanding 跨单据聚合 SQL 均不在 spec 表达面内**——属「循环累积边界诚实化」的显式缺口登记（Phase 4 落档）。
- **D3 nop-rule 决策矩阵接入面评估结论：形态可表达、erp 无接入点、不接线（缺口登记）。** ①形态面：`RuleDecisionMatrixModel`（nop-rule-core `io.nop.rule.core.model`）+ 决策矩阵 xlsx 用例（`test-matrix.rule.xlsx`，TestRuleExcelParser 消费）在位，决策矩阵天然表达「谓词列（credit-check-level / available<orderAmount）+ 策略列（SOFT_WARNING→告警放行 / SPECIAL_APPROVAL→权限门 / HARD_BLOCK→拒绝）」——与 D2 `sal-credit-check-gate` 的 judgment gate 同构，**可行性评估结论：可表达**；②接入面实测：erp `module-sales/*/pom.xml`、`app-erp-all/pom.xml` 零 nop-rule 依赖，无 beans/代码接线点；③裁定：**本计划不接线**——引入 nop-rule 运行时依赖是 erp 架构变更（跨保护域），超出 WI12「规约试点 + 接入面评估」范围；接入决策留给 erp 架构面（以缺口登记条目承载：形态可行性结论 + 接入前置条件「erp 决策规则需要运行时可配置/热更新时才值得接线」，当前三级策略经 AppConfig 已满足，无接入动力）。评估档落 Phase 4 分析档。
- **D4（C1 落实）锚定纪律：credit-check 需求行缺失处置 = erp `docs/requirements/product-baseline.md` 补一行信用检查语义需求行（沿 WI10 Phase 1 先例），sal-credit-* 条目锚该行；核销条目锚 :31 既有行（执行时实读复核，若该行不承载核销语义则弱锚加注而非伪锚）。** 全部条目执行时逐条实读核对行内容后回填行号（禁 off-by-one 复发，audit-8 教训）；弱锚条目显式加注并汇总输出「sales 弱锚清单」小节落 Phase 4 分析档，作为 WI13 runbook 输入（C1 模板化承接）。语义条目非验证命令条目（沿 WI10 措辞纪律）。
- **D5（C3 落实）豁免承载：本计划不实现 disposition 键**；若 sales 规约编写中出现豁免冲动（如「no-limit 短路放行」要不要豁免），沿 WI11 §4.3 结论以「UNPROVABLE + 登记文档链接」通路处理且数量显式登记进 Phase 4 分析档；disposition/WAIVED 键维持 schema v2 候选 #4（WI11 §7），本计划零 schema 改动。

## Phase 1 — C2 承载源实测与结论钉死（先于写规约）

Targets: `docs/analysis/<exec-date>-wi12-sales-pilot-reconcile.md`（新建，先建承载结论节）、本计划。

- [x] Proof sales trace 面实测复核：经 `runtime-trace-manifest.mjs` 加载 `_tmp/wi23/manifest.json`，枚举 sales 15 面，抽验 ≥3 面（Order Approval / Receipt Document / sal-approval）steps 与 snapshots，确认封闭五键无业务金额/config 键投影面；结论（含与 D1 预判的偏差，如有）写入分析档「承载源结论」节 Skill: none
- [x] Proof erp 运行数据面核查：确认 erp 无 runtime fact capture 面（`_tmp/` 与 tools 侧均无 sales 业务金额数据源），聚合面降级口径在分析档钉死（D1 正面化，禁止纯合成冒充真实） Skill: none
- [x] Decision 若实测与 D1 预判不符：以真实数据为准修订 D1/条目承载档列并落分析档；无偏差则记录「与预判一致」一行 Skill: none

Exit Criteria:

- [x] 分析档含逐面承载档表（拓扑面/聚合面/触发链位置），C2 先于规约满足
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 2 — erp 需求锚定（D4）

Targets: erp `docs/requirements/product-baseline.md`（至多一行）、本计划（锚行号回填）。

- [x] Add erp product-baseline.md 补信用检查语义需求行（**语义条目非验证命令条目**：描述「订单/出库/发票审核时按 `erp-sal.credit-check-level` 三级策略做信用额度检查，超额按策略拒绝或告警」业务规则本身），插入位置与既有 O2C 节结构一致；实读核对插入后实际行号回填本计划 D2 表锚列；独立 erp commit Skill: none
- [x] Proof 实读复核 ：31「付款与核销」行内容承载核销语义（settle 条目锚定性），结论记入分析档；不承载则 sal-settle-* 条目按弱锚加注处理 Skill: none

Exit Criteria:

- [x] 全部 5 条规约的 source 锚均有实读核对记录（行内容引用），零 off-by-one
- [x] erp commit 与 kms 工作面分离（分仓提交纪律）
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 3 — sales 规约声明 5 条 + fixture 测试 + trace 对账

Targets: `tools/data/spec/sales-pilot.json`、`tools/tests/spec-obligations.test.mjs`（或新建 `sales-pilot.test.mjs`，执行者择一）、`tools/tests/sales-trace-reconcile.test.mjs`（新建）、分析档。

- [x] Add `tools/data/spec/sales-pilot.json`：D2 表 5 条逐字落地（id/kind/表达式/gate/aggregates/factsShape/source 全按 spec-input-v1 封闭键；`traceFacts.source` 仅在确有真实承载条目时用 `'wi23-manifest'`，聚合条目一律 `'synthetic'`） Skill: none
- [x] Add 判定 fixture：合成 facts 集——额度充足集（SATISFIED）/ 超额集（VIOLATED，witness 含事实环境，HARD_BLOCK 与 SOFT_WARNING 两分支各 ≥1）/ gate 不可达（UNPROVABLE ≥1，沿 `gate-unreachable-branch` 口径）；核销守恒平衡集 / 超发票余额守卫 VIOLATED / 反向冲销幂等与恢复两支各 ≥1 Skill: none
- [x] Proof `node --test` pilot fixture 全绿：validateSpecInput → judgeSpec 全链路三值判定正确、witness 可重放、报告 spec-verdict-v1 封闭键（sales-pilot-tests） Skill: none
- [x] Proof trace 对账（若 Phase 1 实测判定存在真实承载条目）：sales 相关面 stepTraces → `projectTraceFacts()` → judge，断言以实测投影为准，漂移如实落档不反向改 trace（sales-reconcile）；若无真实承载条目（D1 预判情形），该测试降级为「reader 加载 + 承载档表一致性断言」并在分析档声明对账范围有限 Skill: none

Exit Criteria:

- [x] 5 条规约入库，judgment gate 配置门控分支形态有正反 fixture 双向覆盖
- [x] 三值判定各有 fixture 且 witness 重放一致；既有 36 用例零回归
- [x] No owner-doc update required（kms 侧无 owner doc 变更；erp 侧归 Phase 2）
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 4 — nop-rule 评估落档 + 缺口清单 + 收口

Targets: 分析档（追加节）、`docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4（追加 sales 缺口小节，沿 WI10 D6 落点）、本计划。

- [x] Add nop-rule 决策矩阵接入面评估档：形态可行性（D3 ①，含 RuleDecisionMatrixModel/test-matrix.rule.xlsx 实证引用）+ erp 接入点实测结论（D3 ②③）+ 接入前置条件与归属（erp 架构变更面，非规约试点面） Skill: none
- [x] Add §4.4 追加「WI12 sales 试点覆盖缺口清单」：至少覆盖①聚合金额面无真实运行捕获（归 M5 前置件 (a)）②循环累积/跨单据聚合/汇率折算不在 spec 表达面（边界诚实化，随编排/过程形态 schema v2 候选 #2 归属评估）③credit-check 触发链在 Java processor 非 FSM 面（配置门控不可从 trace 侧证）④nop-rule 不接线缺口（D3）——逐条写影响与降级口径 Skill: none
- [x] Add sales 弱锚清单小节（C1 → WI13 runbook 输入）：逐条列弱锚与其加注处置 Skill: none
- [x] Proof 全量重跑：`node --test tools/tests/spec-obligations.test.mjs` + `node --test tools/tests/sales-trace-reconcile.test.mjs` 全绿；verify 两键 pass 行落 `## Verification` Skill: none
- [x] Proof `node tools/plan-status.mjs --check <本计划>` 干净（收口前置） Skill: none

Exit Criteria:

- [x] 缺口清单四类缺口各有归属与影响表述，与 D1/D3 诚实口径一致
- [x] 两 verify 键各有 `pass <key> <runId> exit=0` 行
- [x] roadmap M3-WI12 勾选由 coordinator 执行（本计划不代勾）
- [x] `docs/logs/`：收口日志一条（含记录-note 评估结论：bug note 与 lesson 是否 warranted，无则记「评估为不需要」）

## Execution

- Executor: exec-wi12-sales（独立会话，2026-12-29 执行 Phase 1-4；证据档 `docs/analysis/2026-12-29-wi12-sales-pilot-reconcile.md`）。
- Phase 1 实测结论：与 D1 预判一致（无方向性偏差）；sales 面数勘误 15→13（初查 17 系 grep 子串误匹配 AstDisposal/HrSalary）；降级口径钉死，5 条全 synthetic。
- Phase 2：erp 补信用检查语义需求行（credit-check 强锚 :22；:31「付款与核销」实读承载核销语义但为序列项弱锚，顺移为 :32 并加注）。
- Phase 3：sales-pilot.json 5 条主规约 + 6 helper judgment；spec-obligations.test.mjs 增 sales-pilot-tests 8 用例；sales-trace-reconcile.test.mjs 新建（降级形态 3 用例）。
- Phase 4：nop-rule 评估档 + §4.4 缺口清单 4 条 + 弱锚清单落分析档；Verification 见下。

## Draft Review Record
- dispatch review #review-20261229-wi12-sales-1-9e2f81b3 to review-6
- 2026-12-29：iteration 1，共识 pass #review-20261229-wi12-sales-1-9e2f81b3

## Verification

- pass sales-pilot-tests 2026-12-29-wi12-sales-pilot exit=0
- pass sales-reconcile 2026-12-29-wi12-sales-pilot exit=0

> runId `2026-12-29-wi12-sales-pilot` 对应执行轮实测：`node --test tools/tests/spec-obligations.test.mjs` 44/44 绿（既有 36 用例零回归 + sales-pilot-tests 8 用例：SATISFIED/VIOLATED（HARD_BLOCK 与 SOFT_WARNING 两级 witness 可重放）/UNPROVABLE（gate-unreachable-branch）三值全覆盖 + OFF 级放行支）；`node --test tools/tests/sales-trace-reconcile.test.mjs` 3/3 绿（**降级形态如实**：真实 manifest reader 加载 + 13 面承载档一致性断言 + 范围有限声明落测试头注释与分析档 §4，pass 判据即此三断言全过，命令 exit=0）。C2 实测结论与 D1 预判一致，证据档 `docs/analysis/2026-12-29-wi12-sales-pilot-reconcile.md`；缺口清单落 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4 追加节。

## Closure

## Deferred But Adjudicated

### nop-rule 实际接线（erp 引入决策矩阵运行时）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: D3 已裁定「形态可表达、erp 无接入点、当前 AppConfig 三级策略满足需求、无接入动力」；接线属 erp 架构变更（新增运行时依赖），须由 erp 架构面独立裁定，不属 WI12 规约试点结果面。
- Successor Required: `no`（重开事件：erp 决策规则出现运行时可配置/热更新需求时，由 erp 架构面立项评估）

### erp-runtime-capture（sales 聚合金额面真实采集）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 沿 WI11 §6.2 / WI10 Deferred 先例，聚合面以合成+静态锚降级收口并登记缺口；采集 harness 归 M5 前置件 (a)。
- Successor Required: `yes`（归 M5 前置件 (a)，随 WI15 裁定门考量）
