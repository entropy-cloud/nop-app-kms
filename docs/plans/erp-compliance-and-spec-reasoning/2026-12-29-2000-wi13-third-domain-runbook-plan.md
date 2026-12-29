---
status: active
mission: erp-compliance-and-spec-reasoning
work-item: M4-WI13
verify: [mfg-pilot-tests, mfg-reconcile]
---

# 2026-12-29-2000-wi13-third-domain-runbook-plan WI13 第三域推广（mfg 领料）+ 规约编写 runbook 沉淀

> Source: kms `docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M4-WI13（「第三个域推广（按 WI11 证据选型，候选 mfg 领料/inventory 盘点）+ 规约编写 runbook 沉淀（Owner: docs/architecture/ 新 owner doc）」，deps: WI12）。
> Related: kms `docs/analysis/2026-12-29-wi11-pilot-adjudication.md`（§6.1 C1-C4 约束 + §7 schema v2 五候选 + §5 弱锚清单）；kms `docs/analysis/2026-12-29-wi12-sales-pilot-reconcile.md`（§7 sales 弱锚清单——C1 要求其加注进本 WI runbook）；kms `docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1930-wi12-sales-pilot-plan.md`（结构范本）；kms `tools/spec-obligations.mjs` + `tools/data/spec/{finance,sales}-pilot.json`（基座与先例）；erp `module-manufacturing/erp-mfg-service/.../processor/ErpMfgMaterialIssueConfirmProcessor.java`（实现锚点）。

## Current Baseline（实读基座与候选域锚点实测，2026-12-29）

- **WI11 裁定条件（本计划的硬约束，逐条落实）**：
  - **C1 锚定纪律门**：每个规约条目 source 锚须实读核对行内容；弱锚显式加注并进本 WI runbook（`validateSourceRef`，`spec-obligations.mjs:115-127`——只校验双前缀白名单 `docs/requirements/` | `../nop-app-erp/docs/requirements/` + 文件存在 + 正整数行号，**无行内容语义校验**；schema v1 `SOURCE_KEYS={file,line}` 封闭，本计划不扩）。
  - **C2 事实承载先行**：第三域先确认投影事实的真实承载源（trace/运行数据/合成降级口径）再写规约；沿 WI10 D1 / WI12 D1 先例，禁止先写规约后造无承载纯合成对账冒充真实验证。
  - **C3 disposition 键随 schema v2 落地**：本计划不实现；豁免冲动沿用「UNPROVABLE + 登记文档链接」通路且数量显式登记。
  - **C4 WI14 并行**：feature-coverage 扩全与本计划无依赖，不纳入范围。
- **spec-obligations.mjs 基线（WI12 后）**：spec-input-v1 三形态封闭 schema（`SPEC_KINDS={step,judgment,invariant}`）+ spec-verdict-v1 三值 judge + `projectTraceFacts()`；`TRACE_SOURCE_VALUES=['synthetic','wi23-manifest']` 封闭；judgment gate 互引环 `E_GATE_CYCLE` 拒绝；`E_SOURCEREF_INVALID` 前缀白名单如上。测试基线：`node --test tools/tests/spec-obligations.test.mjs` 44/44 绿（finance 36 + sales 8）。
- **试点先例（runbook 范式输入）**：finance-pilot.json 7+1 条（真实 trace 投影 4 条 / 合成降级 1 条 / 域级弱锚 1 条，WI11 §2 汇总表）；sales-pilot.json 5 主 + 6 helper judgment（全 synthetic 降级，承载档表 + 配置门控分支形态，WI12 §1/§3）；两份 reconcile 测试形态（真实承载差分对账 / 降级 reader 加载 + 承载档一致性断言）。
- **弱锚清单现状（runbook 加注输入）**：WI11 §5 三处（fin-post-* ×4 共用唯一财务语义行 :21、fin-close-sequence 域级弱锚 :13）+ WI12 §7 两处（settle 三条目锚 :32 序列项弱锚、5 主条目静态锚 Java 行需双锚加注）。**C1 要求：弱锚加注格式模板化进本 WI runbook 交付，本 WI 的 runbook 即该载体。**
- **候选域 mfg 领料实测（erp HEAD，实读）**：`ErpMfgMaterialIssueConfirmProcessor.confirm()`（:45-92）——幂等短路（`ISSUE_STATUS_DONE` 直接 return，:50-53；`ErpMfgConstants.java:57`）；固定来源态守卫委托状态机 `validateTransition`（:55）；空行拒绝 `ERR_ISSUE_LINES_EMPTY`（:58-62）；BOM 消耗控制分级前置于一切副作用（`enforceConsumptionControl`，P2-CK-mfg-008，:66-68）；CONFIRMED 瞬态→预留消耗（config-gated `erp-mfg.reservation-enabled` 默认 true，`ErpMfgConstants.java:96`；查无预留 no-op；超预留 `erp-mfg.over-pick-warning` 默认 true LOG.warn 放行，:159-157 注释区）→ WorkOrderLine.actualQuantity 回写 → 跨域 `stockMoveBiz.generateMove`（REQUIRES_NEW 出库凭证 + 幂等键，:83-85）→ 成本汇总 `aggregateIssueMaterialCost` 回写 `WorkOrder.materialCost`（:89-90）→ GL 过账派发 `issuePostingDispatcher.dispatchIfApplicable`（Dr: WIP / Cr: Inventory，:93）。**锚点清晰度强**：需求侧 `docs/requirements/2026-09-22-erp-user-stories.md:105`（US-MF-04 领料-完工成本滚算）+ `:82`（US-IV-05 扫码领料）；设计侧 `docs/design/manufacturing/use-cases.md:107-116` UC-MFG-06 含逐字可验证断言（领料量 ≤ 预留剩余量、pickedQty/reservedQty 回写公式）。**注意**：设计侧 use-cases.md 不在 `validateSourceRef` 白名单内（只收 requirements 前缀），规约 source 锚须锚 requirements 行（补行或既有行），设计侧引用只入计划/分析档文字侧账。
- **候选域 inventory 盘点实测（erp，实读）**：`ErpInvStockTakeCompleteTakeProcessor.backfillDifference`（:113-130）——差异公式 `diff = actual − book`（注释逐字引用 use-cases.md:129，D1 公式）；`generateDiffMoveIfNeeded`（:135-150 起）——差异符号分派（>0 盘盈 INCOMING / <0 盘亏 OUTGOING）+ 逐行失败隔离（catch → 补偿删孤立 DRAFT 移动单 → LOG.warn → 继续）。锚点：`docs/requirements/2026-09-22-erp-user-stories.md:80`（US-IV-03 盘点差异→移动单→凭证）+ 设计侧 `docs/design/inventory/use-cases.md:122-133` UC-INV-07（同样不在 source 白名单内）。
- **trace 承载面实测（`_tmp/wi23/traces/`，实读在位）**：两候选域均有 FSM 拓扑 trace——`generated__ErpMfgMaterialIssueStateMachine.fsm.xml.trace.json`、`generated__ErpInvStockTakeStateMachine.fsm.xml.trace.json`（另 mfg 8 面 / inv 6 面在位）。沿 finance/sales 已证结论：runtime-trace-v1 steps 封闭五键无业务金额/config 投影，`projectTraceFacts()` 仅拓扑投影（步计数/lastState/hasGuardFailure）；erp 无 runtime capture 面（WI11 缺口①未消解）——聚合金额面（materialCostDelta、差异金额）无真实承载，降级口径必然适用于两候选。

## Goals

- 第三域选型 Decision 落档（本计划 D1）：mfg 领料 vs inventory 盘点，criteria = 形态覆盖增量 / 锚点清晰度 / trace 承载；执行时以 Phase 1 实测复核确认。
- mfg 领料规约 5 条（C2 先行：Phase 1 承载源实测钉死后落规约）落 `tools/data/spec/mfg-pilot.json`，judge 三值判定 + fixture 全覆盖；mfg FSM trace 拓扑面差分对账（降级形态沿 sales-reconcile 先例）。
- **核心产出——规约编写 runbook** 落 kms `docs/architecture/spec-authoring-runbook.md`（新 owner doc）：把 finance/sales/mfg 三轮试点的方法面模板化为可复用规约编写流程，含 C1 锚定纪律（实读核对 + 弱锚加注格式）、C2 承载源实测先行流程、三形态选用指引、降级口径、disposition 登记通路、判定器与 fixture 编写范式（引 finance/sales 先例）、WI11 §7 schema v2 五候选清单引用；**WI11 §5 + WI12 §7 弱锚清单以加注条目形式收入 runbook**（C1 指定的载体落地）。
- runbook 落点裁定（本计划 D3）：kms `docs/architecture/`（消费方归属实读裁定，理由见 D3）。
- 锚定纪律（C1）落实：mfg 领料需求锚缺失处置（erp product-baseline 补一行领料语义需求行，沿 WI12 D4 先例），弱锚逐条加注输出进 runbook。

## Non-Goals

- **不动 WI14**：feature-coverage 扩全 19 域与 M3/M4 并行推进（C4），本计划不触碰其任何面。
- **不实现 schema v2**：零 `spec-obligations.mjs` schema 层改动——五候选（SourceRef 行语义校验/编排序列形态/fact 捕获契约/disposition 键/guardEvalResult）只引用登记，不实现。
- **不碰 M5 求解器**：WI15 裁定门 / WI16 求解器本体 / WI17 Transition emission / erp-runtime-capture 前置件均不在范围；聚合面沿用合成降级口径并登记缺口。
- 不改 erp 任何代码/模型/生成面（erp 侧仅 `docs/requirements/product-baseline.md` 可补需求行，Phase 2）。
- 不接线 nop-rule 或任何新运行时依赖；不迁移 `_tmp/wi23/` 数据面（WI18 面，只读消费）。
- 不触碰 roadmap 勾选与 Deep Audit Record（coordinator 收口面）；不修改 `tools/semantic-core/**`、`tools/fsm-lib/**` 现有文件（只读消费）。

## Task Route

- Type: `implementation-only change` + 一行 erp 需求文档（跨仓：erp 侧仅 `docs/requirements/product-baseline.md` 一行；kms 侧 fixture + 测试 + runbook owner doc）。
- Owner Docs: kms `docs/analysis/2026-12-29-wi11-pilot-adjudication.md`（C1-C4 + §7 候选清单权威）；kms `docs/analysis/2026-12-29-wi12-sales-pilot-reconcile.md` §7（弱锚清单输入）；kms roadmap M4-WI13；erp `docs/requirements/product-baseline.md`（需求行 owner）；kms `docs/age-guides/plan-authoring-and-execution.md`（格式权威）；kms `docs/architecture/README.md`（owner-doc 规则，runbook 落点）。
- 验证命令：`node --test tools/tests/spec-obligations.test.mjs`（mfg-pilot-tests 用例并入既有文件，沿 WI12 择一并入先例）；`node --test tools/tests/mfg-trace-reconcile.test.mjs`（新建，mfg 拓扑承载面对账，降级形态沿 sales-trace-reconcile）。
- 分仓提交纪律：erp 仓提交只含 product-baseline.md 需求行；kms 仓提交含规约/测试/runbook/分析档。两仓不得混合提交。
- Skill Selection Basis: 规约声明 + fixture 测试 + runbook owner doc 撰写，无可复用技能匹配。Skill: none。

## Infrastructure And Config Prereqs

- kms 与 erp 为 sibling checkout（`../nop-app-erp`，SourceRef 跨仓解析依赖此布局，WI10 D3 既有语义）。
- `_tmp/wi23/manifest.json` + `traces/`（mfg MaterialIssue / inv StockTake FSM 面在位，已实测）；reader `tools/fsm-lib/runtime-trace-manifest.mjs` 只读消费，Node >= 18。
- erp 侧需求行插入不改任何生成面/模型面（docs 纯文档行）。
- No infra prereqs beyond existing baseline（无新依赖）。

## Decisions（实读基座后钉死；D1 执行时依赖 Phase 1 实测复核确认）

- **D1 第三域选型裁定：mfg 领料（候选 inventory 盘点落选，留作后续推广候选）。** 逐 criteria 裁定：
  - **形态覆盖增量（决定性）**：mfg 领料链一次性覆盖三个尚无先例或覆盖薄的形态位——①**幂等短路 judgment gate**（`docStatus==DONE → no-op`，对应 WI11 fin-post-idempotent 弱锚面，此处在 mfg 有专属状态机语义锚，可验证「幂等条目配强锚」的 runbook 指引）；②**双 config 门控**（`erp-mfg.reservation-enabled` 预留开关 + `erp-mfg.over-pick-warning` 超量放行，沿 sales credit-check-level 先例但为「开关型 gate + 阈值型 gate」两支）；③**跨域 step 链**（confirm → 消耗控制 → 预留消耗 → 移动单 → 成本汇总 → 过账派发，跨 mfg→inv→finance 三域，step next 拓扑无环/悬空校验的首次多域 exercising）。inventory 盘点仅新增「符号分派 gate」（≈sales gate 分支已验形态）+「公式 invariant」（≈settle 守恒已验形态），增量薄。
  - **锚点清晰度**：两候选均强（需求侧 user stories + 设计侧 use-cases 逐字断言；盘点代码注释甚至逐字引用 use-cases.md:129）。mfg 的 UC-MFG-06 断言（领料量 ≤ 预留剩余量、pickedQty/reservedQty 回写公式）可直接映射 invariant/judgment 表达面；平手。
  - **trace 承载**：两候选均有 FSM 拓扑 trace（实测在位），聚合金额面均无真实承载、均须降级——平手。
  - **残余风险**：mfg 链更长（6 段），step 形态条目的边界诚实化（REQUIRES_NEW 凭证、跨域事务边界不在 spec 表达面）须在缺口清单显式登记，沿 WI12 D2「循环边界诚实化」口径。
  - 执行时 Phase 1 实测若与上述不符（如 mfg trace 面缺失或承载新数据面），以真实数据为准修订本决定并落分析档——反向（先写规约后造数据）禁止。
- **D2 mfg 规约条目选型（5 条，Phase 3 落 `tools/data/spec/mfg-pilot.json`）**：

  | id | 形态 | 声明要点 | 承载档 | 锚（C1：执行时实读核对行内容后回填） |
  | --- | --- | --- | --- | --- |
  | mfg-issue-idempotent-gate | judgment | gate `on: docStatus == 'DONE'`，then 支不变式（重复 confirm 无第二次出库/无成本增量），else 支主链继续 | 合成（幂等短路在 Java processor，trace 无承载）+ 静态锚 `ErpMfgMaterialIssueConfirmProcessor.java:50-53` | product-baseline 领料需求行（Phase 2 补）+ `ErpMfgConstants.java:57` 静态侧账 |
  | mfg-issue-reservation-config-gate | judgment | gate `on: reservationEnabled != false`，then 支预留消耗不变式（pickedQty += 领料量 ∧ reservedQty −= 领料量，UC-MFG-06 公式），else 支 no-op（查无预留零写入语义单列 helper judgment） | 合成（config 门控在 Java，trace 无 config 投影） | 同上 + `ErpMfgConstants.java:96` 静态侧账 |
  | mfg-issue-overpick-guard | judgment | gate `on: issueQty > reservedRemaining`，then 支放行告警不变式（`overPickWarning == true` → warn 计数 ≥1 不阻断；关闭 → 静默放行）——阈值型 gate，与 sales 配置门控分支同构 | 合成 + 静态锚 `warnIfOverPick`（:157 起，实读回填） | 同上 + UC-MFG-06 设计断言文字侧账（不入 source） |
  | mfg-issue-cost-conservation-invariant | invariant | 聚合守恒：`materialCostDelta == aggIssueLineCost`（aggregates 投影 Σ领料行出库成本）；`materialCost >= 0` | 合成 + 静态锚 `aggregateIssueMaterialCost` 调用点（:89-90，实读回填）——沿 WI11 缺口①聚合面降级口径 | 同上（US-MF-04 成本滚算语义行） |
  | mfg-issue-confirm-sequence | step | requires（DRAFT 态 ∧ 行非空）→ ensures（CONFIRMED 瞬态→DONE ∧ 移动单已生成）→ next 拓扑六段（消耗控制→预留→回写→移动单→成本→过账）；**跨域联动/REQUIRES_NEW 凭证边界不在表达面**（缺口登记） | 拓扑面合成（FSM trace 只承载状态机迁移拓扑，六段 Java 编排不可 trace 侧证——诚实分档） | 同上 + `ErpMfgMaterialIssueStateMachine` trace 拓扑侧账 |

  条目数 5（roadmap 3-5 上限内），形态覆盖 judgment gate ×3（幂等/开关型/阈值型，配置门控先例的两种新变体）+ invariant ×1 + step ×1（多域链首次）。**REQUIRES_NEW 出库凭证、跨域事务边界、sumOutstanding 类 SQL 聚合均不在 spec 表达面**——显式缺口登记（Phase 4）。
- **D3 runbook 落点裁定：kms `docs/architecture/spec-authoring-runbook.md`（非 erp docs/architecture）。** 依据（实读两仓 conventions 后）：①消费方归属——runbook 指导的是「使用 kms `tools/spec-obligations.mjs` schema/judge 编写规约」的方法面，schema/judge/fixture/测试全在 kms 仓，执行会话（未来 WI 推广）也以 kms 为主仓工作；②erp `docs/architecture/` owner 规则（erp AGENTS.md Documentation Map）限定其为 erp 产品技术结构基线，kms 工具方法论不属其职责面；③kms `docs/architecture/README.md` owner-doc 规则（one document one stable topic / 落地即 owner doc）与 roadmap WI13 行「Owner: docs/architecture/ 新 owner doc」一致。命名沿 kms architecture 目录 kebab-case 现状。
- **D4（C1 落实）锚定纪律：erp `docs/requirements/product-baseline.md` 补一行领料语义需求行**（描述「工单领料确认时校验 BOM 消耗控制分级，扣减预留并生成出库移动单，出库成本汇总回写工单材料成本」业务规则本身），mfg 5 条锚该行；设计侧 UC-MFG-06 断言不入 source（白名单限制，D2 表已注明文字侧账）。全部条目执行时逐条实读核对行内容后回填行号（禁 off-by-one 复发，audit-8 教训）；弱锚条目显式加注，加注格式按 runbook §弱锚加注（Phase 4 先落 runbook 格式再回填分析档，或同步落）。
- **D5（C3 落实）豁免承载：本计划不实现 disposition 键**；mfg 规约编写中出现豁免冲动（如「查无预留 no-op 零写入」是否单列豁免）沿「UNPROVABLE + 登记文档链接」通路处理且数量显式登记进分析档；disposition/WAIVED 键维持 schema v2 候选 #4（WI11 §7），零 schema 改动。

## Phase 1 — C2 承载源实测 + D1 选型复核（先于写规约）

Targets: `docs/analysis/<exec-date>-wi13-third-domain-runbook.md`（新建，先建承载结论与选型复核节）、本计划。

- [x] Proof mfg trace 面实测复核：经 `tools/fsm-lib/runtime-trace-manifest.mjs` 加载 `_tmp/wi23/manifest.json`，枚举 mfg 8 面（MaterialIssue 优先），抽验 ≥3 面 steps/snapshots 封闭五键（含实测确认无 `guardEvalResult`），产出逐面承载档表（拓扑面/聚合面/触发链位置），写入分析档「承载源结论」节 Skill: none
- [x] Proof erp 运行数据面核查：确认 erp 无 runtime fact capture 面（`_tmp/` 与 tools 侧均无 mfg 业务金额数据源），聚合面（materialCostDelta）降级口径钉死 Skill: none
- [x] Decision D1 选型复核：以 Phase 1 实测对三 criteria 复核确认 mfg 裁定（或修订并落档）；inventory 盘点落选理由留档（后续推广候选） Skill: none

Exit Criteria:

- [x] 分析档含逐面承载档表 + D1 复核结论，C2 先于规约满足
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 2 — erp 需求锚定（D4）

Targets: erp `docs/requirements/product-baseline.md`（至多一行）、本计划（锚行号回填）。

- [x] Add erp product-baseline.md 补领料语义需求行（**语义条目非验证命令条目**），插入位置与生产链节结构一致；实读核对插入后实际行号回填 D2 表锚列；独立 erp commit Skill: none
- [x] Proof 实读复核 mfg 全部静态锚（processor :45-92 各段、Constants :57/:96、warnIfOverPick 实际行段），行内容引用记入分析档；零 off-by-one Skill: none

Exit Criteria:

- [x] 全部 5 条规约的 source 锚均有实读核对记录（行内容引用）
- [x] erp commit 与 kms 工作面分离（分仓提交纪律）
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 3 — mfg 规约声明 5 条 + fixture 测试 + trace 对账

Targets: `tools/data/spec/mfg-pilot.json`、`tools/tests/spec-obligations.test.mjs`（mfg-pilot-tests 分节并入）、`tools/tests/mfg-trace-reconcile.test.mjs`（新建）、分析档。

- [x] Add `tools/data/spec/mfg-pilot.json`：D2 表 5 条逐字落地（id/kind/表达式/gate/aggregates/factsShape/source 全按 spec-input-v1 封闭键；聚合条目一律 `traceFacts.source='synthetic'`，无 `wi23-manifest` 承载条目时全库 synthetic） Skill: none
- [x] Add 判定 fixture：幂等两支（DONE 重入 no-op SATISFIED / 非 DONE 主链 VIOLATED 反例 witness）；预留开关 ON/OFF 两支；超预留 warn/静默两支；成本守恒平衡集 + VIOLATED（聚合不等 witness）；step 拓扑 requires/ensures 正反各 ≥1；UNPROVABLE ≥1（gate 不可达支口径） Skill: none
- [x] Proof `node --test` pilot fixture 全绿：validateSpecInput → judgeSpec 全链路三值判定正确、witness 可重放、报告 spec-verdict-v1 封闭键；既有 44 用例零回归（mfg-pilot-tests） Skill: none
- [x] Proof mfg-trace-reconcile（降级形态沿 sales-reconcile 先例）：reader 加载 + mfg 面在位 fail-loud + projectTraceFacts 投影键封闭性断言 + mfg-pilot 承载档一致性断言（3 用例口径），范围有限声明落测试头注释与分析档（mfg-reconcile） Skill: none

Exit Criteria:

- [x] 5 条规约入库，三种 gate 变体（幂等/开关/阈值）各有正反 fixture 双向覆盖
- [x] 三值判定各有 fixture 且 witness 重放一致；既有 44 用例零回归
- [x] No owner-doc update required（kms 侧 owner doc 归 Phase 4 runbook；erp 侧归 Phase 2）
- [x] `docs/logs/`：No log entry required（随 Phase 4 收口合并）

## Phase 4 — runbook 落档 + 缺口清单 + 收口（核心产出）

Targets: kms `docs/architecture/spec-authoring-runbook.md`（新建 owner doc）、kms `docs/architecture/README.md`（索引行）、分析档（追加节）、`docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4（追加 mfg 缺口小节）、本计划。

- [x] Add runbook §锚定纪律（C1）：source 锚实读核对流程（行内容引用回填、禁 off-by-one checklist）；**弱锚加注格式模板**（条目/锚/弱因/加注处置四列表，沿 WI11 §5 / WI12 §7 先例）——**收入既有弱锚清单**：WI11 §5 三处 + WI12 §7 两处以该格式落 runbook 附录表（C1 指定载体落地） Skill: none
- [x] Add runbook §承载源实测先行（C2）：先实测后写规约流程——wi23 manifest reader 只读加载 → 逐面承载档表（拓扑/聚合/触发链位置）→ erp capture 面核查 → 降级口径钉死 → 才写规约；引 finance（WI10）/sales（WI12）/mfg（本 WI）三轮实测先例 Skill: none
- [x] Add runbook §三形态选用指引：step（序列/编排拓扑，边界诚实化——循环/REQUIRES_NEW/跨域事务不在表达面）/ judgment（gate 三变体：幂等型、开关型 config 门控、阈值型守卫；gate 互引环 E_GATE_CYCLE 纪律）/ invariant（结果守恒与聚合，aggregates 预投影承载，引用 finance fin-balance / sales settle / mfg cost 先例）；每形态配「选用判据 + 反模式」 Skill: none
- [x] Add runbook §降级口径：synthetic + 静态锚 + 缺口登记三件套；「实现与描述一致」证据分档诚实表述（真实 trace 真实验证 / 合成判定 + 静态锚 / 域级弱锚），禁纯合成冒充真实（WI10 D1 教训正面化）；双锚纪律（需求行 + Java 实现行） Skill: none
- [x] Add runbook §disposition 登记通路：schema v1 无 disposition 键（C3），豁免冲动沿「UNPROVABLE + 登记文档链接」通路且数量显式登记；引 WI11 §4.3 STRUCT-19 演练 + WI12 §8 no-limit 短路 1 处先例；schema v2 候选 #4 归属引用 Skill: none
- [x] Add runbook §判定器与 fixture 编写范式：validateSpecInput → judgeSpec 链路、三值 verdict 语义（UNPROVABLE 仅 gate 不可达支）、witness 可重放要求、fixture 双向覆盖清单（每 gate 分支正反各 ≥1 + E_FACT_SHAPE_MISMATCH 拒绝边界）；引 finance-pilot-tests 36 用例 / sales-pilot-tests 8 用例 / mfg-pilot-tests 用例组织范式 Skill: none
- [x] Add runbook §schema v2 候选清单引用：WI11 §7 五候选表引用（SourceRef 行语义校验/编排序列形态/fact 捕获契约/disposition 键/guardEvalResult）+ 各自归属（M4 前置 C1/C3 / WI13+ 评估 / M5 前置件），声明 runbook 不实现任何候选 Skill: none
- [x] Add kms `docs/architecture/README.md` 加 runbook 索引行（owner-doc 规则：one topic one doc） Skill: none
- [x] Add §4.4 追加「WI13 mfg 试点覆盖缺口清单」：至少覆盖①聚合成本面无真实运行捕获（归 M5 前置件 (a)）②step 六段 Java 编排/REQUIRES_NEW 凭证/跨域事务边界不在 spec 表达面（随 schema v2 候选 #2 归属评估）③config 门控不可从 trace 侧证（触发链在 Java，沿 WI12 缺口③同口径）④inventory 盘点域未立项（符号分派形态增量薄，留后续推广）——逐条影响与降级口径 Skill: none
- [x] Proof 全量重跑：`node --test tools/tests/spec-obligations.test.mjs` + `node --test tools/tests/mfg-trace-reconcile.test.mjs` 全绿；verify 两键 pass 行落 `## Verification` Skill: none
- [x] Proof `node tools/plan-status.mjs --check <本计划>` 干净（收口前置） Skill: none

Exit Criteria:

- [x] runbook 七节齐备（锚定纪律/承载源先行/三形态指引/降级口径/disposition 通路/fixture 范式/schema v2 引用）且弱锚清单以加注格式落附录
- [x] 缺口清单各条有归属与影响表述，与 D1/D5 诚实口径一致
- [x] 两 verify 键各有 `pass <key> <runId> exit=0` 行
- [x] roadmap M4-WI13 勾选由 coordinator 执行（本计划不代勾）
- [x] `docs/logs/`：收口日志一条（含记录-note 评估：bug note 与 lesson 是否 warranted，无则记「评估为不需要」）

## Execution

- Executor: exec-wi13-mfg

## Draft Review Record
- dispatch review #review-20261229-wi13-third-domain-1-f5a92b16 to review-8
- 2026-12-29：iteration 1，共识 pass #review-20261229-wi13-third-domain-1-f5a92b16

## Verification

- pass mfg-pilot-tests 2026-12-29-wi13-third-domain-runbook exit=0
- pass mfg-reconcile 2026-12-29-wi13-third-domain-runbook exit=0

> runId `2026-12-29-wi13-third-domain-runbook` 对应执行轮实测：`node --test tools/tests/spec-obligations.test.mjs` 52/52 绿（既有 44 用例零回归 + mfg-pilot-tests 8 用例：幂等/开关/阈值三种 gate 变体正反双向 + 成本守恒 witness 重放 + step requires/ensures 反例 + UNPROVABLE gate-unreachable-branch + E_FACT_SHAPE_MISMATCH 拒绝边界）；`node --test tools/tests/mfg-trace-reconcile.test.mjs` 3/3 绿（**降级形态如实**：真实 manifest reader 加载 8 面 + 承载档一致性断言 + 范围有限声明落测试头注释与分析档 §4，pass 判据即此三断言全过，命令 exit=0）。C2 实测结论与 D1 预判一致（mfg 8 面全量在位、无 guardEvalResult/金额/config 投影）；执行修正一处：step ensures 因 requires/ensures 同环境求值改为「移动单已生成 ∧ 成本非负」，状态瞬态迁移归 FSM 拓扑侧账（分析档 §3）。证据档 `docs/analysis/2026-12-29-wi13-third-domain-runbook.md`；runbook `docs/architecture/spec-authoring-runbook.md` 七节 + 弱锚附录 A；缺口清单落 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4 追加节。

## Closure

## Deferred But Adjudicated

### inventory 盘点域规约试点（第四域候选）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: D1 裁定其形态覆盖增量薄（符号分派 gate ≈ sales 已验形态、公式 invariant ≈ settle 已验形态），本轮 3-5 条上限内优先 mfg 多形态增量；锚点与 trace 承载证据已实测在位，推广成本低。
- Successor Required: `yes`（重开事件：runbook 方法面经 mfg 轮验证后，第四域推广选型时复评；锚点结论已留本计划 Current Baseline）

### schema v2 五候选实现（SourceRef 行语义校验 / 编排序列形态 / fact 捕获契约 / disposition 键 / guardEvalResult）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI11 §7 已裁定归属（M4 前置 / M5 前置件 / 采集面增强），本计划零 schema 改动；runbook 只引用清单作为演进路线图。
- Successor Required: `yes`（随对应 M4 前置条件 / M5 前置件 (a) / WI18 采集面工作项启动）
