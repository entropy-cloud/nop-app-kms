# 深度分析：ERP 核心业务逻辑的 DSL 化与静态形式化检查——现有 DSL 能走多远，还需补什么

- 日期：2026-12-29
- 版本：**v2**（经对抗性批判 critic-1 修订：1 项 FATAL、5 项 MAJOR 全部吸收；v1 的「状态守卫已解决」判定被实测推翻，见 §2/§3）
- 作者：lead（综合 3 路独立深查 + 1 轮对抗批判；所有结论以实测代码为据）
- 判定基准：取 ERP 六域 16 个核心判断逻辑实测样本（§2），问「每个样本能否用现有 DSL 声明、能否静态证明」

## 0. 问题定义

1. nop-entropy 新增了 constraint DSL，还需要补充**新的** DSL 吗？
2. task flow（task.xml）和 workflow（xwf）DSL 能否解决「需求处理步骤」的表达问题？
3. 达到「**DSL 能表达核心业务逻辑并执行静态形式化检查**」的程度，路径是什么？

## 1. 现有 DSL 资产全景（表达力实测）

### 1.1 nop-constraint DSL——typed 一阶断言 + 证明骨架（已大幅落地）

- **能表达**：对象树上的声明式组合约束——值域/presence、跨字段导航、集合整体（Size/Unique/Sorted/Distinct）、元素级 ForEach（带诊断路径）、量词 ALL/ANY/NONE、聚合 COUNT/SUM/MIN/MAX + Select comprehension + AggregateCompare、嵌套 Focus、组合子 Check/AllOf/AnyOf/ExactlyOne/Not(pure)/When/Cases/Let/Ref(无环)。四值 RuleResult + Disposition(WAIVED) 治理轴。Lowerer 已支持 AggregateCompare→Sum/Count（ConstraintObligationLowerer.java:380,457-461）。
- **静态检查/证明现状（critic 修订，精确口径）**：10 xdef 结构校验；ConstraintModelValidator 带 SourceRef 编译错；ObligationRegistry + total lowering + witness 重放 + CheckVerdict(PROVED/VIOLATED/UNPROVABLE)。**证明适配器不是空位**：`ReferenceProofAdapter.java`（1603 行）已实现 canSolve/solve——但为**枚举式逐点求值**（arithEqPoint :873-911 直接 eval 两侧 BigDecimal 比较，含 tolerance/setScale 分支），对无界值域**永远给不出 PROVED**；且 `ConstraintEngine.java` **未接 proof adapter**（grep 0 命中）——证明路径只在 obligation lowerer/测试侧，运行时 validate 不走证明。**真实缺口 = 引擎侧接线 + 非枚举（符号化/线性算术）求解器**。
- **明确边界（设计原文）**：无跨实体聚合查询原语（join/group-by；跨对象导航是 v1 排除项 00-vision.md:55）；无循环/多步计算/可变状态；Transition/DynamicForAll obligation「无 canonical emission path」（ConstraintObligation.java:37-38）；canonical AST 封闭——新增表达必须 lower 到已有 node（02-model-semantics.md:90,124）；PROVED 须 completeness。FactCall 是唯一外部入口且 proof 只当 assumption（无 assumption 即 UNPROVABLE(MISSING_FACT)，02-model-semantics.md:184）。
- **成熟度**：443 @Test（49 文件）+ nop-orm-constraint 24 @Test（critic 实测确认）。⚠️ 7 篇设计文档头仍标「目标架构（未落地）」——文档状态行过时，接入前应先修。

### 1.2 task flow DSL（task.xml）——编排完备，逻辑黑箱，ERP 未采用

- 步骤种类：sequential/parallel(fork/join+aggregator)/graph(DAG 定序)/loop/loop-n/choose/if/call-task/invoke/suspend/exit/end（task.xdef:137-305；retry/timeout/throttle 为 step 属性）；数据流 exportAs；事务靠 decorator 或外层 @BizMutation 复用（nop-task.md:123,138）。
- 静态检查：xdef + graph 加载期校验（引用存在性/重名/enter∩wait，nop-task.md:94,178-180）；xpl 步骤体**有 advisory 级编译期类型推导**（TypeInferenceProcessor 默认开启，ERR_TYPE_INFER_* 族，xlang-and-xpl-basics.md:581-594）——但软失败（WARN 不中断）、外部变量推为 ANY 跳过、**无跨步骤数据流类型约束**。
- **erp 实证**：0 个 .task.xml 在用；service-layer-orchestration.md:33 明文「初期统一用 Processor」。文档 :113/:179 仍引用孤立 `_task/ErpPurReceive/approve.task.xml`——**磁盘实测已删除，文档滞后**（接线 nop-rule 的 `customType="rule:Execute"` 机制在该文档 :118 有记载，erp 未使用）。

### 1.3 workflow DSL（xwf）——人工审批面成熟，ERP 已用 4 流程

- assignment/会签投票/条件 transition+bizEntityState 三态（wf.xdef:147）/12 态步骤状态机/listeners；**真静态推理**：WfModelAnalyzer DAG 环/未知步骤/可达终态（WfModelAnalyzer.java:39-44,148-212），fail-fast 不落库。
- ERP 4 个 xwf（payment/receipt/salary/asset-disposal approval）只编排审批人/通知/抄送，业务回调是 listener 内 c:script 黑箱 invoke。

### 1.4 其他资产

- **FSM DSL**：erp 107 个生成 .fsm.xml + kms fsm-lib 差分验证（M8 已 107/107 traces proved，differential-green）。**关键限制（critic F1 实测）**：107 文件共 **510 条 transition 全部只有 id/event/target，0 条带 guard/cond**——FSM 差分证明证的是**装载一致性与迁移拓扑**，不含任何守卫谓词。业务守卫（如借贷平衡）在 Java 侧实现（ErpFinVoucherBizModel.java:102 注释自证「DRAFT→POSTED 迁移边守卫」）。
- **nop-rule**：RuleDecisionMatrixModel + xlsx 用例测试实存；erp 侧 0 个 .rule.xml/.rule.xlsx——「DSL 已存在、erp 未接入」成立。
- **kms 义务/差分设施**：obligation-input-v1/quantity-obligations（MC-09 单实例）、runtime-trace-manifest、semantic-core（试点规模）。

## 2. 判定基准：ERP 核心判断逻辑形态分布（16 样本实测）

| 形态 | 数量 | 样本 | 备注 |
|---|---|---|---|
| 跨实体聚合守恒 | 5 | 借贷平衡、信用额度、核销余额递减、累计超收、年度对账 | 主导形态；数据源为跨表查询/多单据聚合 |
| 幂等守卫 | 3 | post/reverse 入口、核销守卫、领料 DONE 短路 | 状态/事件键比较 |
| 流程步骤序列 | 3 | 期末结账 AR→AP→INV→AST→GL、库存记账、MRP 发布 | 事务边界/失败隔离 |
| 值计算 | 2 | 盘点差异、汇兑重估 | 算术/聚合 |
| 跨字段约束 | 2 | 三单匹配容差、余额行多维唯一键 | 迭代回链 |
| 状态守卫 | 2 | 收货审批守卫、结账 CLOSING→CLOSED | **critic F1：守卫谓词在 Java，不在 FSM** |
| 字典/配置驱动分支 | 1 | 模板 dcDirection 借贷方向 | 谓词+策略分支 |

结构性观察：①主导形态是跨实体聚合守恒；②普遍存在配置门控降级（strict-mode/tolerance → 拒绝 vs 告警）「谓词+策略分支」结构；③3 处需循环累积（核销分配、成本汇总、记账分派）——声明式不可行；④**状态守卫的守卫谓词（含聚合断言，如借贷平衡实为 DRAFT→POSTED 边守卫）全在 Java，FSM 未承载**。

## 3. 覆盖矩阵（v2 修订）

| 形态 | FSM | task.xml | xwf | nop-constraint | 判定 |
|---|---|---|---|---|---|
| 迁移拓扑/装载一致性 | ✅ 已证明（差分 107/107） | — | 步骤状态机 | — | 已解决 |
| **状态守卫谓词（同对象树，如借贷平衡 Σdebit==Σcredit）** | ✘（510 边 0 守卫） | xpl 黑箱 | ✘ | ✅ **AggregateCompare 可声明**（凭证对象树内聚合） | **可声明待接入——无需 Transition emission** |
| **状态守卫谓词（带迁移上下文/跨实体查询）** | ✘ | ✘ | ✘ | ⚠️ 需 Transition obligation emission（现无发射路径） | **缺口（Transition emission）** |
| 流程步骤序列 | — | 拓扑可表达（erp 未采用） | 仅审批面 | ✘ | 编排已解决（Java Processor 既定）；**步骤前后置契约未 DSL 化** |
| 字典/配置驱动分支 | — | 步骤体 xpl | — | ✘ | nop-rule 决策矩阵（DSL 实存、erp 未接入） |
| 单实体值计算/跨字段约束 | — | xpl 黑箱 | — | ✅ 可声明 | 可迁移，收益视场景 |
| 聚合守恒（简单 Σ 比较） | ✘ | ✘ | ✘ | ⚠️ 聚合+比较可声明，数据源经 FactCall=assumption；无引擎接线无求解器 | **缺口（fact+求解器+接线）** |
| **聚合守恒（分组投影对账：join+group-by+行级双源对齐）** | ✘ | ✘ | ✘ | ✘（AST 无 join/group/rowwise-compare node；新增须扩展 canonical node 类别） | **第二类缺口——这是受控的 DSL 语义扩展，非「既有能力延伸」** |
| 循环累积 | ✘ | loop 编排但累积黑箱 | ✘ | ✘ | 不可声明化 → Java + 结果不变式后置约束 |

## 4. 核心结论（v2 修订）

### 4.1 问题的精确答案

**「不需要新 DSL」需要限定后成立**：

- **不需要发明一门全新语言**——形态分布的主部（同对象树守卫、单实体计算/约束、状态迁移拓扑、审批编排、决策分支）由既有 constraint/FSM/task/xwf/nop-rule 组合覆盖。
- **但聚合守恒族的「分组投影对账」子形态（budget-vs-actual 类：join 取维度、按组合键分组、分列累加、方向取负、行级双源对齐，实测 ErpFinBudgetLineBizModel.java:100-121）超出现有 canonical AST 表达力**——补它必须新增 join/group/rowwise-compare 类 canonical node，这是**一次受控的 DSL 语义扩展**（02-model-semantics.md:90 要求新 authoring 形式 lower 到已有 node，故若不走扩展就只能归入「Java + 结果不变式」第二类）。诚实的结论是二选一：(a) 扩展 canonical node（平台级改动，一次投入覆盖该族）；(b) 该子形态保留 Java + 后置不变式。**建议 (b) 起步**：先以「分配后 Σ核销==收款额」类结果不变式覆盖，(a) 视 (a) 类形态出现频度再立项。
- 另两块缺口是**既有能力的接线/发射**，不是新语义：Transition obligation emission（状态守卫进静态证明）、xbiz 挂接点（声明了要执行）。

### 4.2 需要补的四块（按硬前提排序）

1. **【硬前提·最大件】非枚举求解器 + 引擎接线**：ReferenceProofAdapter 是枚举式逐点求值，无界值域给不出 PROVED；需 **BigDecimal 线性算术决策过程**（ERP 金额语义含 tolerance/precision/rounding——标准 LIA 不直接匹配，需自建或适配；平台内无现成 SMT 组件，critic 实测）+ ConstraintEngine 接 proof adapter。工作量级评估：这是四块中最大件，涉及「聚合 fact 作 assumption 的关系化推理」，只承诺**受限聚合的可判定子集**（Σ 比较类），不做通用定理证明。
2. **聚合查询 fact 原语**：声明式跨实体聚合 fact（QueryBean.aggregates 形状，00-vision.md:45 已提及），静态侧作 assumption、运行时 OrmConstraintSchema 真实求值——覆盖「简单 Σ 比较」守恒族（借贷平衡、信用额度、超收容差）。
3. **Transition obligation 发射路径**：FSM 迁移守卫进静态证明可引用（现 ConstraintObligation.java:37-38 空位）；与 FSM guard 表达式的关系——guard 若超出封闭 typed AST 可 lower 子集则声明，否则 UNPROVABLE(UNSUPPORTED_EXPR) 走差分对账兜底。
4. **xbiz 挂接点**：constraint 模型挂 xbiz 动作前置/后置校验（或 defaultPrepareSave 钩子声明 constraintId），否则声明不执行；task.xml 步骤 validator 槽已有，可复用。

### 4.3 必须承认的表达力上限（三分类全 Accountability）

「核心业务逻辑 DSL 化」的正确目标形态**不是 100% 声明化**，而是每条核心判断逻辑可归入以下三类之一并被机器持续核验：

1. **声明不变式**（静态检查）：同对象树守卫/简单聚合守恒/值约束——constraint 模型；
2. **命令式实现 + 结果不变式**（后置约束）：循环累积、分组投影对账（起步阶段）、流程序列——Java Processor + 后置 constraint；
3. **显式豁免登记**：带理由与 disposition（WAIVED 轴已有）。

### 4.4 静态形式化检查的组装（现有 kms 资产即可）

- 静态：ConstraintObligationLowerer 对可判定子集给 PROVED/UNPROVABLE；SourceRef 三轴证据链锚定需求条目。
- 动态对账：kms 差分验证（M8 模式，107/107 已验证）把 runtime trace 与静态证明对账——这是「双源漂移」风险的持续门。
- CI 门：UNPROVABLE 且无 WAIVED 即红，棘轮 + baseline 对账（同 nop-metadata invariant-guards 模式 b）。

#### WI10 finance 试点覆盖缺口清单（2026-12-29 追加）

> 试点执行面：`docs/analysis/2026-12-29-wi10-finance-trace-reconcile.md`；规约选型权威为 WI10 计划 D5。逐条缺口按「规约面 / 缺什么 / 影响 / 归属」登记。

| # | 缺口 | 缺什么 | 影响（对账结论降级口径） | 后续归属 |
| --- | --- | --- | --- | --- |
| 1 | 聚合守恒面无真实运行捕获 | `fin-balance-invariant`（Σdebit==Σcredit）：wi23 trace 是 FSM 模型轨迹（steps 封闭五键无金额字段），ERP 业务运行凭证数据无采集 harness | 该条对账降级为「合成事实 judge + 静态锚定（erp product-baseline.md:21 + `ErpFinVoucherBizModel.java:222-240`）」，不宣称聚合面已真实验证 | erp-runtime-capture（业务数据运行轨迹采集）归 M5 前评估，随 WI15 裁定门一并考量 |
| 2 | AR→AP→INV→AST→GL 域级编排序列无承载 | 期末结账域级次序是 xbiz 编排面非状态迁移：schema step 形态描述它只能造出无真实承载的纯合成序列；107 面 FSM trace 亦无承载 | 不单列规约条目、不伪装成已对账条目；WI10 未覆盖域级结账次序声明 | 编排序列形态归 schema v2 评估面 |
| 3 | `_tmp/wi23` 数据面非持久归档 | manifest + 107 trace 在临时工作面 `_tmp/`，路径与保留期无 CI 契约；trace-reconcile 测试依赖该现状路径（fail-loud 缓解：reader E_MANIFEST_MISSING 即红） | 对账可重放性受 `_tmp` 生命周期约束；数据面被清理后对账测试红（这是显式失败而非静默漂移） | manifest 稳定归档 + CI 接线归 WI18 |
| 4 | trace steps 无 `guardEvalResult` | fin-voucher trace steps 不含 `guardEvalResult` 键，守卫求值只有 `expectedKind: "guard-error"` 间接承载；投影 `hasGuardFailure` 恒 false 不可作证据 | 守卫存在性以 `guardErrorCount` 计数 + snapshots `edges[].when` 表达式全文侧账承担；守卫求值结果（true/false）不可从 trace 直接投影 | 采集面增强随 erp-runtime-capture / harness 契约修订（WI18 或 M5）一并评估 |
| 5 | SourceRef 行语义校验缺失（WI11 补登） | `validateSourceRef` 只校验文件存在 + 行号为正整数（`spec-obligations.mjs:114-127`），无法验证行内容与规约语义对应——audit-8 实测发现全链 `:20` 锚实为空行、需求行在 `:21`（off-by-one），`:29`/`:13` 为弱语义锚 | 行锚漂移只能靠人工锚定纪律发现；schema 层无行内容语义校验 | 人工锚定纪律 + WI11 修正流程（实读重锚 + 弱锚加注）为当前缓解；行语义校验归 schema v2 候选 |

#### WI12 sales 试点覆盖缺口清单（2026-12-29 追加）

> 试点执行面：`docs/analysis/2026-12-29-wi12-sales-pilot-reconcile.md`；规约选型权威为 WI12 计划 D2（5 条）+ D1（承载源降级选型）。逐条缺口按「规约面 / 缺什么 / 影响 / 归属」登记。

| # | 缺口 | 缺什么 | 影响（对账结论降级口径） | 后续归属 |
| --- | --- | --- | --- | --- |
| 1 | 聚合金额面无真实运行捕获 | 信用占用（`available = creditLimit − Σoutstanding`）与核销守恒（`Σ核销 == 收款额 − 余额`）：sales 13 面 trace steps 封闭五键实测无任何金额字段（全 13 面 grep 金额/config 键零命中），erp 无业务运行数据采集 harness | `sal-pilot` 5 条全部 synthetic 降级 + 静态锚 Java 实现（`CreditLimitChecker.java:109-133` / `ReceiptSettler.java:57-114`）；`sales-reconcile` 降级为「reader 加载 + 承载档一致性断言」，不宣称聚合面真实验证 | erp-runtime-capture 归 M5 前置件 (a)，随 WI15 裁定门一并考量（WI12 计划 Deferred 已登记） |
| 2 | 循环累积/跨单据聚合/汇率折算不在 spec 表达面 | `settle()` 逐条分配循环累积主体、`sumOutstanding` 跨单据聚合 SQL、`toFunctional` 汇率折算函数均为过程/函数形态：spec-input-v1 AST 无循环/函数调用节点（schema 层硬拒绝），聚合只能以「聚合事实预投影」声明 | 规约只锁结果不变式（守恒 + 余额非负），循环正确性留 Java 实现 + 静态锚侧账——边界诚实化登记，不伪装为已声明验证 | 过程/编排形态归 schema v2 候选 #2 评估面 |
| 3 | credit-check 触发链在 Java processor 非 FSM 面 | `ErpSalOrderProcessor.java:181` Java 调用点触发 `check()`，不在 FSM 迁移边/守卫上；trace 无 config 键投影 → 「配置门控分支」（`erp-sal.credit-check-level` 三级策略）不可从 trace 求值侧证 | `sal-credit-check-gate` 的谓词+分支只合成 fixture 双向覆盖（HARD_BLOCK/SOFT_WARNING 超额 VIOLATED、OFF 放行 SATISFIED）+ `ErpSalConstants.java:39-42` 静态侧账；无真实分支执行证据 | 随缺口 1（erp-runtime-capture）一并评估；如需真实分支证据还须 config 键入 trace 投影面 |
| 4 | nop-rule 决策矩阵不接线 | `RuleDecisionMatrixModel` + 决策矩阵 xlsx 形态可表达信用检查谓词+策略分支（同构 `sal-credit-check-gate`），但 erp 全仓零 nop-rule 依赖/接线点（module-sales/*/pom.xml + app-erp-all/pom.xml 实测 0 命中） | 评估结论落档不落地：当前三级策略经 AppConfig 已满足，无接入动力；不引入 erp 架构变更 | 接线决策归 erp 架构面；重开事件 = erp 决策规则出现运行时可配置/热更新需求（WI12 计划 Deferred 已登记） |
#### WI13 mfg 试点覆盖缺口清单（2026-12-29 追加）

> 试点执行面：`docs/analysis/2026-12-29-wi13-third-domain-runbook.md`；规约选型权威为 WI13 计划 D1/D2。逐条缺口按「规约面 / 缺什么 / 影响（对账结论降级口径）/ 后续归属」登记。

| # | 缺口 | 缺什么 | 影响（对账结论降级口径） | 后续归属 |
| --- | --- | --- | --- | --- |
| 1 | 聚合成本面无真实运行捕获 | `mfg-issue-cost-conservation-invariant`（materialCostDelta == Σ领料行出库成本）：mfg 8 面 trace steps 封闭键实测（{state,event,expectedKind,transitionId}，且无 `guardEvalResult`）无任何金额/config 投影，erp 无业务运行数据采集 harness | 该条 synthetic 降级 + 静态锚 Java 实现（`ErpMfgMaterialIssueConfirmProcessor.java:78-90`：generateMove→aggregateIssueMaterialCost→applyMaterialCostToWorkOrder）；`mfg-reconcile` 降级为「reader 加载 + 承载档一致性断言」，不宣称聚合面真实验证 | erp-runtime-capture 归 M5 前置件 (a)，随 WI15 裁定门一并考量（沿 WI10 缺口①/WI12 缺口①同口径） |
| 2 | step 六段 Java 编排 / REQUIRES_NEW 凭证 / 跨域事务边界不在 spec 表达面 | confirm 编排（消耗控制→预留→回写→移动单→成本→过账）为 Java processor 过程形态：spec-input-v1 AST 无循环/函数节点；REQUIRES_NEW 出库凭证独立事务、mfg→inv→finance 跨域事务边界无表达键；CONFIRMED 瞬态→DONE 状态迁移只能 FSM trace 拓扑侧证（step ensures 因 requires/ensures 同环境求值不可含终态谓词，WI13 执行修正） | `mfg-issue-confirm-sequence` 只锁 requires（DRAFT ∧ 行非空）∧ ensures（移动单已生成 ∧ 成本非负），编排正确性留 Java 实现 + 静态锚侧账（分析档 §2 逐行实读）——边界诚实化登记 | 过程/编排形态归 schema v2 候选 #2 评估面（沿 WI12 缺口②同口径） |
| 3 | config 门控不可从 trace 侧证 | `erp-mfg.reservation-enabled`（开关型）/`erp-mfg.over-pick-warning`（阈值放行型）触发链在 Java processor（`AbstractErpMfgMaterialIssueProcessor.java:153-155` / `warnIfOverPick:159`），非 FSM 迁移边/守卫；trace 无 config 键投影 → gate 分支不可从 trace 求值侧证 | `mfg-issue-reservation-config-gate` / `mfg-issue-overpick-guard` 只合成 fixture 双向覆盖（ON 消耗/OFF 零写、超量 warn/静默）+ `ErpMfgConstants.java:96/:98` 静态侧账；无真实分支执行证据 | 随缺口 1（erp-runtime-capture）一并评估；如需真实分支证据还须 config 键入 trace 投影面（沿 WI12 缺口③同口径） |
| 4 | inventory 盘点域未立项 | 符号分派 gate（盘盈 INCOMING/盘亏 OUTGOING）≈ sales gate 分支已验形态、差异公式 invariant ≈ settle 守恒已验形态，形态增量薄；锚点（user-stories:80 + use-cases:122-133）与 trace 承载（ErpInvStockTake 面 6 面之一）已实测在位 | 不投入本轮条目数（3-5 上限内优先 mfg 多形态增量）；未覆盖域如实登记不伪装全覆盖 | WI13 计划 Deferred「inventory 盘点域规约试点」已登记（Successor Required: yes，重开事件 = runbook 方法面经 mfg 轮验证后第四域推广选型复评） |


## 5. 落地路线图

- **R1 求解器与接线（nop-entropy 平台面，最大件）**：BigDecimal 线性算术决策过程（含 tolerance/rounding 语义）+ ConstraintEngine 接 proof adapter + 聚合查询 fact + Transition emission + xbiz 挂接。前置依赖其余一切。
- **R2 试点（erp finance）**：借贷平衡（同对象树守卫→constraint 声明）、结账序列步骤契约、budget-vs-actual 先走结果不变式——3-5 条不变式 + 差分对账闭环。
- **R3 第二试点（sales 信用/核销）**：验证「谓词+策略分支」与 nop-rule 接入。
- **R4 滚动推进 + feature-coverage 扩全 19 域**；每域验收 = 核心判断逻辑 100% 落入三分类。
- 先决小项：修 nop-constraint 设计文档 7 处过时状态行；修 service-layer-orchestration.md:113 与磁盘脱节的孤立文件引用。

## 6. 反方意见与风险（诚实登记）

1. **收益质疑**：ERP 已选 Java Processor + 测试 2222+ 全绿；DSL 化增量价值是「判断逻辑可被机器引用与证明」，若业务无合规/审计形式化要求，R1 平台投入可能不划算——产品决策。
2. **求解器复杂度被 v1 低估（critic M4 成立）**：BigDecimal + tolerance 语义需自建决策过程；只承诺受限可判定子集。
3. **双源漂移**：必须以差分对账为持续门。
4. **文档债**：constraint 设计文档 7 处状态行过时 + orchestration 文档 :113 与磁盘脱节。
5. **FSM 差分证明的价值边界（critic F1 的推论）**：已闭环的 107/107 证明的是拓扑一致性——不应被宣称为「业务守卫已形式化验证」；这一诚实录入门限应在所有对外表述中保持。

## 7. 结论

1. **不需要发明新的通用 DSL**；需要的是：既有 DSL 的四块补强（求解器+接线【最大件】、聚合查询 fact、Transition emission、xbiz 挂接），以及一个明确的范围裁定——「分组投影对账」子形态在起步阶段归入第二类（Java + 结果不变式），canonical node 扩展（join/group/rowwise-compare）视频度再立项。
2. task/workflow DSL 解决的是**编排与审批面**（前者 erp 已选 Java 路线，后者已用 4 流程），不解决业务逻辑声明——步骤体的判断逻辑在任何现有 DSL 中都是 xpl/Java 黑箱。
3. 可达的目标形态是**三分类全 Accountability** + 差分对账持续门；「100% 声明化 + 全量静态证明」在当前 canonical AST 边界与求解器现实下不可达，也不必要。
