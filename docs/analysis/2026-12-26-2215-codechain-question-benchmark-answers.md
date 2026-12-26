# codechain 问答题基准答案记录

> 对应基准：`docs/analysis/2026-12-26-2215-codechain-question-benchmark.json`
> 机械证据：`_tmp/codechain-benchmark-replay.json`（`benchmark-replay-v1`，`tools/benchmark-verify.mjs --record` 生成）
> 检查器：`node tools/check-answer-record.mjs --answers docs/analysis/2026-12-26-2215-codechain-question-benchmark-answers.md --replay _tmp/codechain-benchmark-replay.json --benchmark docs/analysis/2026-12-26-2215-codechain-question-benchmark.json`

### Q1 [定制点定位] cancel 动作的委托目标

Joins: S=`analyzed/erp-assembly/actions.json`, J=`analyzed/erp-codegraph`

Tool: `declared=2 resolved=2 all-processor=2 ErpPrjProjectSettlementCancelProcessor.cancel ErpPrjTimesheetCancelProcessor.cancel`

Answer: 装配面声明 cancel 动作的实体只有 2 个（ErpPrjProjectSettlement、ErpPrjTimesheet，均 projects 域）。两者在代码图中均可解析到项目内 BizModel 方法，且一跳委托全部指向专属 CancelProcessor（`ErpPrjProjectSettlementCancelProcessor.cancel`、`ErpPrjTimesheetCancelProcessor.cancel`）——这两个实体的 cancel 是标准 Processor 委托形态，二次开发覆写时应针对对应 Processor 的同名方法做 bean 级 Delta（id 不变、class 换子类）。

Evidence: `analyzed/erp-assembly/actions.json`, `analyzed/erp-codegraph`, `all-processor=2`

### Q2 [定制步骤] cashRepay 报销记账链

Joins: M=`analyzed/erp-model/indexes.json`, J=`analyzed/erp-codegraph`

Tool: `in-model=true delegate=app.erp.fin.service.posting.EmployeeAdvancePostingDispatcher.postCashRepay`

Answer: `ErpFinEmployeeAdvance` 在模型面有三件套（in-model=true）。其 `cashRepay` mutation 的一跳委托指向 `app.erp.fin.service.posting.EmployeeAdvancePostingDispatcher.postCashRepay`——记账（凭证方向）逻辑在 Posting Dispatcher 而非 BizModel。定制报销记账行为时，扩展点是该 Dispatcher 的 bean 覆盖或其 Processor 拆分面；金额语义超出调用图能力，需读方法体。

Evidence: `analyzed/erp-model/indexes.json`, `analyzed/erp-codegraph`, `delegate=app.erp.fin.service.posting.EmployeeAdvancePostingDispatcher.postCashRepay`

### Q3 [完备性证明引用] 引擎组件命中面

Joins: J=`analyzed/erp-codegraph`, M=`analyzed/erp-model/indexes.json`

Tool: `engine-classes=6 engine-hits=11 entities-in-model=6`

Answer: 全部 941 个 main 作用域 mutation 的一跳中，命中引擎/派发/计算组件（豁免判定规则 3 的类名后缀）共 6 类 11 处：`ErpCtApprovalWorkflowEngine`×5、`EmployeeAdvancePostingDispatcher`×2、`ErpCtOcrEngineRegistry`×1、`IErpCtOcrEngine`×1、`ErpSalPricingRuleEngine`×1、`TerritoryAssignmentEngine`×1。涉及实体 6/6 在模型面有三件套。该清单是 `check-arch-patterns` PROC-03 FAIL 的逐类视图：要么登记豁免，要么按 per-mutation 约定拆 Processor——两种处置都需人工裁定，本记录不断言哪一种。

Evidence: `analyzed/erp-codegraph`, `analyzed/erp-model/indexes.json`, `engine-hits=11`

### Q4 [影响面] approve 的承载差

Joins: S=`analyzed/erp-assembly/actions.json`, J=`analyzed/erp-codegraph`

Tool: `declared=41 resolved=2 xbiz-source=39 inject=26 inline-xpl=13`

Answer: 装配面声明 approve 动作的实体 41 个，但只有 2 个能在项目代码内解析到同名 BizModel 方法——其余 39 个由平台审批框架标准 source（`approval-support.xbiz`）承载，动作实现不在项目代码里。二次开发影响面据此分叉：改这 2 个实体的 approve 走项目 Processor/Delta；改其余 39 个要走平台审批框架的扩展点（不在本代码图范围内）。这就是"声明面 ≠ 项目代码面"的量化：覆盖率 2/41。
（2026-12-27 更正：上述"平台审批框架标准 source"的解释有误，39 个实为 erp 自己的 xbiz `<source>`——26 个 `inject(...)` 委托 + 13 个内联 XPL；见文末 dated 更正条目。）

Evidence: `analyzed/erp-assembly/actions.json`, `analyzed/erp-codegraph`, `xbiz-source=39`

### Q5 [完备性] 跨域 Biz 依赖与财务直连

Joins: J=`analyzed/erp-codegraph`, O=`analyzed/erp-orm/indexes.json`

Tool: `mutations-checked=941 cross-module-biz=0 adv-fin-relations=0`

Answer: 941 个 mutation 的一跳（java-main 调用边）中跨模块 Biz 依赖为 0——与豁免判定规则 2（无跨域编排）在真实语料上一致，PROC-02 PASS 的逐题印证。`ErpFinEmployeeAdvance` 与任何 `ErpFin*` 实体的 ORM 关系直连为 0（adv-fin-relations=0）：报销记账对总账的影响不经持久化外键，与深度基准 Q10"凭证来源仅 finance 模块 ORM 直连"的口径一致。两个 0 都是诚实负答案，不断言业务未打通——service 层间接交互不在两个证据面的能力内。

Evidence: `analyzed/erp-codegraph`, `analyzed/erp-orm/indexes.json`, `cross-module-biz=0`

## 更正记录

### 2026-12-27 Q4 cc4 标签更正：`platform-handled` → `xbiz-source`

- 更正来源：2350 audit（`/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`）§4.6 第 3 条 + A-18 实测。
- 原记录结论："其余 39 个由平台审批框架标准 source（`approval-support.xbiz`）承载"——**解释错**：39 个由 erp 自己的 xbiz `<source>` 承载，其中 26 个 `inject('…ApproveProcessor').approve(id, svcCtx)` 委托、13 个内联 XPL（其中 2 个 `thisObj.invoke("prepareApprove")`）、另有 2 个无 `<source>`；计数 39 本身不变。
- 工具侧：`tools/codechain-replay.mjs` cc4 输出标签 `platform-handled` 改为 `xbiz-source`，细分 `inject=26 / inline-xpl=13 / xbiz-no-source=2`；基准期望 token 与答案记录同改（`analysis-benchmark.md` 重基线规则）。
- 二开落点随之更正：改审批规则的落点在 erp 的 Processor（inject 目标）与 xbiz `<source>`，不在平台。
