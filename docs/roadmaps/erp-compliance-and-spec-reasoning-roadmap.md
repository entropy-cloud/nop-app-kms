---
audit-rounds: 0
---

# Roadmap：ERP 规范合规收敛 + 需求层规约 DSL 与差分推理（checkers → remediation → spec-reasoning）

> Status: draft（待用户确认范围与优先级后激活）
> Scope: 跨仓协调面——kms 侧检查器与判定引擎；erp 侧违规修复与规约声明（执行在 erp 仓走 plan 流程）；nop-entropy 平台面 R1 为裁定门工作项
> 权威依据: kms `docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md`（首跑 FAIL=2029 分层）、`docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` v2（DSL 充分性裁定）、erp `docs/plans/standalone/2026-12-29-0700-erp-rule-checker-remediation-plan.md`（已完成的高置信小簇，本 roadmap 不重复）
> 执行约定: erp 侧工作项的 plan 落 erp `docs/plans/standalone/`（本仓无 erp plans 目录）；kms 侧落本仓 `docs/plans/<本 slug>/`
> 边界（CI 并轨裁定 2026-12-29）：与 erp-check-model-repair roadmap 的约束体检门裁定为两门独立共存同一验证链，不合并门语义，见 docs/analysis/2026-12-29-wi11-ci-gate-merger-adjudication.md

## Work Item Status

### M1 — 裁定与登记面（一切收敛的前提）

- [x] WI1 豁免登记文档落地（erp `docs/architecture/checker-exemption-registry.md`）：逐簇裁定 CATCH-SWALLOW×119（白名单口径：recordFailure 显式消费/`ignore` 形态/降 warn）、CTRL-SVC×12（含 IErpApsAtpCtpService 接口裁定）、STRUCT-04×678（DAO 通道分层）、STRUCT-05×100、STRUCT-08×129、STRUCT-11×27（看板/报表 BizModel）、STRUCT-14 hr×2、STRUCT-19×6（provider 适配 DTO）、ORM-01 rate 词干、ORM-06「360」、ORM-08 uk_config_org、module-common-test、ErpFinPostingException、TEST-VAR _cases 并存、E2E diag/dbg 灰区、共享 teardown 清理口径（Owner: kms 台账首跑节；Deliverable: 登记文档 + 逐簇裁定记录）
- [x] WI2 kms 检查器误报面收敛（依 WI1 裁定改造 5 工具：白名单/ignore 识别/DAO 通道分层/ORM-01 词干细化/多行签名 @Name 识别；判罚口径变更须同步测试 fixture）（Owner: 台账首跑节；deps: WI1）
- [x] WI3 kms erp-codegraph 数据面重导出（nop-code index/export 链路）+ check-biz-param-contract / check-arch-patterns 复跑，回填台账（Owner: 台账；deps: 无）
- [x] WI4 文档债清理（nop-entropy）：nop-constraint 7 篇设计文档状态行「目标架构（未落地）」改为实况、`service-layer-orchestration.md:113/:179` 孤立 _task 文件引用与磁盘脱节修正（Owner: 对应文档；deps: 无；执行仓 nop-entropy 走其 plan 流程）

### M2 — 真实违规批量修复（WI1 裁定后的非豁免面）

- [x] WI5 ORM-02 unique-key 缺 constraint×192 全仓修复（erp model/*.orm.xml 保护区——plan 须走 dual-agent-approval；随 mvn 增量重生成 + DDL 复核）（Owner: orm-model-design.md UK 规则；deps: WI1）
- [x] WI6 ORM-07 单据头四公共字段×50 + ORM-01 金额 DECIMAL/domain×43 修复（同保护区口径；ORM-01 以 WI2 词干细化后清单为准）（Owner: domain-design-guidelines 公共字段节；deps: WI1, WI2）
- [x] WI20 192+1 约束首次执法暴露的测试 fixture 全量适配（assets/contract/b2b/cs 逐模块 seed 幂等化 + check-match 快照重录 + Maintenance 6 断言归因；首跑映射未跑面 crm/logistics/purchase/sales/drp）（Owner: domain-design-guidelines 种子纪律 + nop-autotest check-match 语义；deps: 主区全量 regen 窗口收口；源自 WI5WI6 audit-12 F1）【2026-12-30 完成（audit-wi20 accepted-with-conditions ownership=whole-files）：四桶适配落 5 提交（9246758d6/36cf41dd8/40e7ee674/07bebe8f7/25e1d7eda），9 模块终验 1,901t = 1,898 绿 + 3F 升级残留（承载于 WI21）；**2026-12-30 WI21 落地后终验 0F0E 达成**（audit-wi21 独立复跑 assets 370t/0F/0E + 三残留用例 xml 级 PASS）；crm/logistics/drp 首跑未跑面实测全绿】
- [x] WI21 assets 折旧重算处理器唯一键执法修复（ErpAstDepreciationScheduleRecalculateForCapitalizationMaintenanceProcessor：delete PENDING 与 insert 同事务无 flushSession，UK 执法后 insert 先执行撞 UK_AST_DEPRECIATION_ASSET_PERIOD → post/reverse 返回 -1；证据与方向（delete 后 flushSession 或按 (asset,period) upsert + 复核 approve/post/reverse 三调用点）见 erp docs/plans/standalone/2026-12-30-0800-wi20-fixture-enforcement-adaptation-plan.md 桶 4 节；落地后回补 WI20 终验 0F0E + WI19 exit=0 收口）（Owner: maintenance 域 owner doc；deps: WI20）【2026-12-30 完成（audit-wi21 accepted，小件直任务口径：根因/方向已由 WI20 闭审裁定）：erp ffe329fc3（处理器 delete 循环后 +flushSession+clearEntitySessionCache，+7 行，先例 IEntityDao 实存 javap 核实）+ d0d533760（testAst2_009 untracked 快照补录 26 文件，仅数据面）；调用点 3 处收敛同一方法体全覆盖；audit-wi21 独立复跑 assets 370t/0F/0E + fin 回归 exit=0；WI19 exit=0 残留根因= nop-ib maven-full 委托 600s 硬超时（基础设施限制，非测试失败——被截断时 maven 仍在正常跑），处置见 WI19 行】
- [x] WI7 TEST-GRAPHQL-ENGINE×38 直调测试改造（经 IGraphQLEngine/executeRpc 重写；按域分批：dashboard/report/masking/barcode 等）+ TEST-VAR-PASSTHROUGH 真实项 @var: 化（Owner: write-tests.md；deps: WI1）
- [x] WI8 E2E 真实违规修复（SELECTOR×62 去 DOM 选择器下沉 adapter 层、GRAPHQL-ASSERT×13 改 /r/ 断言、CLEANUP×14 补产物清理；灰区项以 WI1 裁定为准）（Owner: e2e-runbook.md 强制节；deps: WI1）

### M3 — 需求层规约 DSL 试点（finance，差分推理闭环）

- [x] WI9 规约 schema 与判定引擎扩展（kms）：以 obligation-input-v1/semantic-core 为基座扩展 step requires/ensures/next 与 judgment invariant/gate 三种描述形态的封闭 schema + judge（不可判定的条目在 schema 层拒绝）；SourceRef 锚定 docs/requirements 条目（Owner: dsl-core-logic-formal-check-analysis.md §4.4；Deliverable: schema v1 + judge 扩展 + fixture 测试）
- [x] WI10 finance 试点闭环（含：product-baseline.md 补借贷平衡需求行并重锚 fixture source；spec-obligations judgment gate 互引环 hardening 补 E_* 码）（erp+kms）：借贷平衡守恒、结账序列步骤契约、汇兑重估差额 3-5 条规约声明 → 真实 trace 差分对账 → 覆盖缺口清单（"实现与描述一致"证据落台账；不要求静态求解）（Owner: 台账 §首跑 + 分析报告 §4.4；deps: WI9）
- [x] WI11 规约试点收口评审（含：source 行号锚 off-by-one 统一修正 [:20→:21/:29/:13 弱锚]；validateSourceRef 行语义校验入缺口清单；WAIVED 豁免样本补入演练）：试点证据（对账通过/发现的真实漂移条数）+ 三分类 Accountability 首次全量演练（声明不变式/命令式+结果不变式/显式豁免），产出「是否推进 M4/M5」的裁定建议（Owner: 分析报告 §7；deps: WI10）

### M4 — 规约推广与覆盖面扩展（WI11 裁定「推进」后）

- [x] WI12 sales 试点（信用检查/核销守恒——验证「谓词+配置门控分支」形态 + nop-rule 决策矩阵接入面）（deps: WI11）
- [x] WI13 第三个域推广（按 WI11 证据选型，候选 mfg 领料/inventory 盘点）+ 规约编写 runbook 沉淀（Owner: docs/architecture/ 新 owner doc）（deps: WI12）
- [x] WI14 feature-coverage 扩全 19 域（erp check-feature-coverage 登记 46→全量特性；none/full 分布作为持续面）（Owner: feature-coverage.md；deps: 无，可与 M3 并行）【2026-12-30 完成：erp e66854b73 MODULE_DIRS 4→19 域（common 扫描面外显式声明）、对账 135 行→矩阵 128 特性（full20/impl0/test-only103/none5，gaps 5 条 report-only 持续面）、闭审 accepted findings=none（独立复跑全绿 + 确定性 diff 空）】

### M5 — 平台求解器与接线（裁定门：WI11 建议「推进静态证明」时才启动）

- [x] WI15 裁定门：静态证明投入决策——裁定：暂缓 WI16/WI17（依据 WI11 试点证据裁定记录，见 Deep Audit Record；重开触发 T1-T3 任一满足）（Owner: 分析报告 §6.1；deps: WI11）
- [ ] WI16 聚合查询 fact + BigDecimal 线性算术决策过程 + ConstraintEngine 接 proof adapter（nop-entropy nop-constraint 平台面；最大件）（Owner: 02-model-semantics.md；deps: WI15=推进）
- [ ] WI17 Transition obligation emission + xbiz 挂接点（constraint ↔ FSM/xbiz 集成）（Owner: ConstraintObligation.java:37-38 空位；deps: WI16）

### M6 — 持续门固化

- [x] WI18 CI 接线：五 checker + 规约对账门进 erp/kms 常态验证链；UNPROVABLE/豁免外 FAIL 即红棘轮 + baseline 对账（invariant-guards 模式 b）（Owner: invariant-guards.md 模式；deps: WI2, WI10）
- [x] WI19 ib-check 复跑收尾【2026-12-31 收口：`NOP_IB_MAVEN_TIMEOUT=60` 落 `~/nop-ib/nop-ib.conf` 生效；WI20/WI21/WI22/WI23 全部落地与并行回退事故恢复后，`ib-run check` 全仓 **exit=0**（exec-wi23 `check-20261230-233321.log` run=4247/failed=0/errors=0/skipped=1，约 17.3min；coordinator `--paths <WI23 2 文件>` 强制实跑 exit=0 run=79/0F0E；audit-wi23 独立强制实跑 exit=0 run=79/0F0E）。原超时与 10E/3F 根因全部消除】（deps: WI22, WI23 ✓）
- [x] WI22 app-erp-all 集成域执法适配【2026-12-31 收口（首轮闭审 audit-wi22 rejected→WI23 落地+WI21 恢复后复核 accepted）：3 提交 c4af6342e/890022c44/6b8521ab0 落三条分型——7E golden-path posted 机械补齐（逐层暴露累计 29 快照）/ C12 docStatus_label 业务值漂移显式批准更新（095fd3abc 字典补全，D1b 分支②）/ ConsumerA 逻辑删除残留物理删除转绿；ConsumerB 升级项由 WI23 闭环；P4 3F 真因=并行会话回退 WI21 7 行修复，已恢复并全仓 exit=0 实证。C09/C10 毫秒尾零截断 flake 记低优先级稳定性观察】（Owner: 集成测试路线图 golden-path 面；deps: WI23 ✓）
- [x] WI23 fixture-bundle baseline 导入与唯一键执法兼容【2026-12-31 完成（audit-wi23 accepted，ownership=whole-files）：erp 7c5d3106（3 文件）`FixtureBundleDemoSupport.timedBaselineImport()` 改独立同构空 H2 库 + 独立 IOrmTemplate（JdbcFactory.newSimpleDataSource→newJdbcTemplateFor→OrmSessionFactoryBean→OrmTemplateImpl + DataBaseSchemaInitializer.init() 建 UK 索引 + 专用 querySpace/txnGroup + QuerySpaceEnv 防全局 txn 劫持 + 三层 teardown），零全局配置覆盖、零导入器改动；M2.3 115 行与 M23BASELINE 输出保持；`mvn test -pl app-erp-all` 80t/0F0E/1skip、`ib-run check` exit=0】（Owner: fixture-bundle M2.3 基线设计面；deps: WI22 归因 ✓）

## Framework / Platform Reuse

- 证明/差分：kms `fsm-lib`（evaluator/invariants/runtime-differential/runtime-trace-manifest）——M8 已验证 107/107 trace 对账模式，规约推理直接复用，不新建引擎
- 义务判定：`obligation-input-v1` + `quantity-obligations` judge（MC-09 模式）——WI9 schema 扩展的基座
- 结构校验：`fsm-lib/report.mjs` check-report-v1 封闭键——所有新 checker/report 遵循
- 状态机模型：erp `state-machines/generated/`（107 面）——规约的状态面已存在，不重建
- erp 既有 29 个 check-* + entropy 31 个 check-*：缺口台账已划界，不重复建设

## Current Baseline（2026-12-29）

- 5 个新 checker 首跑 FAIL=2029（biz 1277/orm 287/test-e2e 178/style 150/process 137）；高置信小簇 ~45 处已由 remediation plan 修复并 closure-audit accepted（style 150→138、biz 964→942、本簇归零）
- 豁免大簇（STRUCT-04/05/08/11、CATCH-SWALLOW、E2E 等 ~1900 处）口径未裁定——M1 前提
- FSM 差分证明 107/107 differential-green；义务推理仅 MC-09 单实例；semantic-core 试点规模
- feature-coverage 仅 4 模块 46 特性；ib-check 遗留 exit=75 待并行 pom 收口

## Dependency Graph

```mermaid
graph TD
  WI1[WI1 豁免登记] --> WI2[WI2 误报收敛]
  WI1 --> WI5[WI5 ORM-02]
  WI1 --> WI6[WI6 ORM-07/01]
  WI1 --> WI7[WI7 测试直调]
  WI1 --> WI8[WI8 E2E]
  WI2 --> WI5
  WI2 --> WI6
  WI3[WI3 codegraph 重导出]
  WI9[WI9 规约 schema] --> WI10[WI10 finance 试点] --> WI11[WI11 收口评审]
  WI11 -.裁定推进.-> WI12[WI12 sales] --> WI13[WI13 第三域+runbook]
  WI11 -.裁定推进.-> WI15[WI15 平台裁定门] --> WI16[WI16 求解器] --> WI17[WI17 Transition/xbiz]
  WI2 --> WI18[WI18 CI 棘轮]
  WI10 --> WI18
  WI14[WI14 coverage 扩全]
```

## Cross-Cutting

- **保护区纪律**：WI5/WI6 触 erp model/*.orm.xml——plan 必须走 dual-agent-approval 并落批准记录
- **外科手术提交**：erp 工作区长期存在并行会话脏面，所有 erp 侧 plan 强制显式 pathspec
- **诚实口径**：checker exit=1（豁免簇 FAIL）为工具语义；对外表述不得把 FSM 拓扑证明宣称为业务守卫已验证（分析报告 §6.5）
- **跨仓单源**：裁定结论只在豁免登记文档陈述一份；kms 台账/本 roadmap 只链接

## Deep Audit Record

- dispatch review #review-wi22-1 to review-wi22（reject +must-fix：C12 业务值漂移拆出 D1b；fixture-bundle 根因更正为逻辑删除残留+导入器 DEL_VERSION=0 过滤）→ 复审 accepted-with-findings（4 minor 旧文案已修订入计划）；dispatch execute #exec-wi22-1 to exec-wi22（3 提交 c4af6342e/890022c44/6b8521ab0；期间并行会话 pid 4004/4005 占 H2 文件锁，未杀他人进程，待其结束后无锁复验）
- 2026-12-30 Deep Audit Record #audit-wi22-1（audit-wi22 独立闭审）：**rejected（AC1/AC2 未达成，ownership=whole-files）**——写集纯净/C12 归因坐实/ConsumerA 转绿/P1a 29 快照全 posted 机械；两项残留：①ConsumerB 1E 升级（baseline snap payload 直插撞 UK_MD_CURRENCY_CODE('CNY')，M2.3 基线设计与 UK 执法系统性不兼容→WI23 承载）；②P4 ib-check 3F **归因失实**：执行人称「WI20 D4 升级残留」，实为并行会话 21:30:39 在工作区回退 WI21 ffe329fc3 的 7 行修复（HEAD 完好），审计因果实验证实仅恢复该文件即 assets 370t/0F0E；coordinator 已 `git checkout HEAD --` 恢复并独立复跑 assets 370t/0F0E + 启动 ib-check 复跑。C10 毫秒截断 flake 记低优先级稳定性观察
- dispatch review #review-wi23-1 to review-wi23（reject +must-fix：D1 先例引用不实须写明 JdbcFactory/OrmSessionFactoryBean 真实链 + 独立空库需建同构全量表与唯一索引）→ 复审 accept（m1 flake 口径/m2 owner doc 单点/m3 措辞均消解）；dispatch execute #exec-wi23-1 to exec-wi23（erp 7c5d3106，3 文件；补强专用 querySpace/txnGroup 防 TransactionRegistry 全局劫持）
- 2026-12-31 Deep Audit Record #audit-wi23-1（audit-wi23 独立闭审）：**accepted（ownership=whole-files）**——写集 3 文件纯净（seed-data.md 仅 1 行 hunk）；隔离链实读合格、零全局配置覆盖、UK_MD_CURRENCY_CODE 在隔离库建索引且 115 行 payload 真实落隔离库（主库二进制无基线特征 9.99000000 命中、agroal 主库 txn 0 处）；teardown 三层无残留；独立复跑 P2 80t/0F0E/1skip（C20b 启动期瞬态 flake 连续复跑归零、独立归因非 WI23）+ 强制 `ib-run check --paths` 79/0F0E；执行人全仓 `check-20261230-233321.log` run=4247/0F0E/1skip exit=0。coordinator 独立强制 `--paths <WI23 2 文件>` 复跑 79/0F0E exit=0；WI23/WI22/WI19 三项一并 tick 收口

- dispatch review #review-wi22-1 to review-wi22（reject +must-fix：C12 业务值漂移拆出 D1b；fixture-bundle 根因更正为逻辑删除残留+导入器 DEL_VERSION=0 过滤）→ 复审 accepted-with-findings（4 minor 旧文案已修订）
- dispatch execute #exec-wi22-1 to exec-wi22（3 提交 c4af6342e/890022c44/6b8521ab0；期间并行会话 pid 4004/4005 占 H2 文件锁，未杀他人进程，待其结束后无锁复验）
- 2026-12-30 Deep Audit Record #audit-wi22-1（audit-wi22 独立闭审）：**rejected（AC1/AC2 未达成，ownership=whole-files）**——写集纯净/C12 归因坐实/ConsumerA 转绿/P1a 29 快照全 posted 机械；两项残留：①ConsumerB 1E 升级（baseline snap payload 直插撞 UK_MD_CURRENCY_CODE('CNY')，M2.3 基线设计与 UK 执法系统性不兼容→WI23 承载）；②P4 ib-check 3F **归因失实**：执行人称「WI20 D4 升级残留」，实为并行会话 21:30:39 在工作区回退 WI21 ffe329fc3 的 7 行修复（HEAD 完好），审计因果实验证实仅恢复该文件即 assets 370t/0F0E；coordinator 已 `git checkout HEAD --` 恢复并独立复跑 assets 370t/0F0E + 启动 ib-check 复跑。C10 毫秒截断 flake 记低优先级稳定性观察


- dispatch execute #exec-wi21-1 to exec-wi21（WI21 小件直任务执行：erp ffe329fc3 处理器修复 + d0d533760 快照补录；中间 deleteByQuery 方案因改变 seed dump 可观测语义已放弃还原，最小修复=flushSession+clearEntitySessionCache）
- 2026-12-30 Deep Audit Record #audit-wi21-1（audit-wi21，独立闭审）：**accepted**——ffe329fc3 diff 仅 +flushSession/+clearEntitySessionCache（:61-66）无其他逻辑改动，IEntityDao 两方法 javap 实存核实；recalc 调用点 3 处（MaintenanceProcessor:108/:126 + BizModel:76 委托）收敛同一方法体全覆盖 post/reverse/GL-fail-rollback；独立复跑 assets exit=0 370t/0F/0E、三 WI20 残留用例 surefire xml 级 PASS、fin 回归 exit=0；d0d533760 26 文件逐核 new file 位于 testAst2_009 _cases 下（WI20 时确为 untracked 遗留，77dcc08ca 前无历史）、抽读无断言语义变化；两提交写集无 orm.xml/_gen/deploy/sql/并行脏面混入；ib-run check 两轮（含审计长等待复跑）均 exit=75 根因=nop-ib maven-full 委托 600s 硬超时（基础设施限制非测试失败，countsUnknown=-1 不虚报）——WI21 tick 由 coordinator 依本闭审落账，WI20 终验 0F0E 前提达成，WI19 残留根因转 nop-ib 工具面（WI19 行已更新归属）

- dispatch baseline #baseline-wi20-1 to baseline-wi20（9 模块基线采集：1,901t/6F+59E 四桶分类；跑法 `mvn test -pl <module>/<service>` 实证；posted 失败与未提交 _gen regen 面因果实锤）
- dispatch review #review-wi20-1 to review-wi20（独立评审 reject→修订：must-fix cs 1E 根因过时[d8026cf94 已修种子，真因=测试场景双 ACTIVE 撞 UK]已改写 D2；D3 补 seedSubject prime suspect；D4 加业务逻辑面升级 gate——均已入计划）
- dispatch execute #exec-wi20-1 to exec-wi20（P1-P5 独立执行，erp 5 提交 9246758d6/36cf41dd8/40e7ee674/07bebe8f7/25e1d7eda）
- 2026-12-30 Deep Audit Record #audit-wi20-1（audit-wi20，独立闭审）：**accepted-with-conditions**（ownership=whole-files）——5 提交写集无 orm.xml/_gen/deploy/sql/并行脏面混入；独立复跑 assets 370t/3F/0E（3F 与登记残留逐条一致）+ b2b/contract/cs 0F0E exit=0；桶1 快照 diff 仅 posted 新增；桶2 CtSeedSupport 实读合格、cs 拆 agent 断言未弱化；桶3 纯代理键重映射实读成立；桶4 根因复证成立（recalc 处理器 :55-60/:84-95 同 flush 无 flushSession，失败栈逐字一致）。**条件**：(a) recalc 升级 work item 落 roadmap 承载行——已落本 roadmap 新 WI21 行；(b) WI20 tick 注记 3F 残留与 WI21/ib-check 耦合——已注记；(c) Execution 补记测试日志注入指令忽略处置——coordinator 已补记入计划桶 4 节。WI20 终验 0F0E 与 WI19 exit=0 以 WI21 落地为前提

- dispatch review #review-wi14-1 to review-wi14（独立评审 accept-with-findings：F1 must-fix AC2 features 期望 135→128[common 5 扫描面外 + sal 2 deprecated] 已修订入计划；F2-F4 minor[D3 盲区类表述、gaps 语义措辞、docs/testing deleted 处置] 均已入计划）
- dispatch execute #exec-wi14-1 to exec-wi14（P1-P3 独立执行，erp commit e66854b73c0348227fcd0d7169e0857fb4b814aa，6 文件 +2378/−15 外科手术 pathspec）
- 2026-12-30 Deep Audit Record #audit-wi14-1（audit-wi14，独立闭审）：**accepted findings=none**——写集 6 文件逐 diff 无并行脏面混入、两文件先存 docs/testing→docs/generated 改名核实为纯路径改名且提交体登记来源、docs/testing 两个 tracked-deleted 未顺手 add/rm；MODULE_DIRS 19 键实读（15 新路径 existsSync 全 OK、common 未登记）；独立复跑 coverage exit=0 / --check 逐字节一致 / 双 self-test（9/7 fault classes）/ registry exit=0（20 表）/ annotations exit=0（19 模块 75 标注）；summary {modules:19, features:128, full:20, impl-only:0, test-only:103, none:5} 与 128 公式（135−5−2，yaml 实读佐证）精确吻合；gaps 5 条逐位一致且抽验 2 条（CT-TEMPLATE-004 / INV-NEGATIVE_STOCK-009）登记行/标注/TC 归属实测属实；生成物重跑两次 diff 空且与提交版本逐字节一致；owner doc 前后全 diff 仅 §1 实况化 + §5 新盲区类，规范语义未动；计划 verify 六键/验收 1-5 逐条满足。WI14 tick（本 roadmap :40）由 coordinator 依闭审 accepted 落账

- dispatch verify #verify-20261229-wi4-docdebt-1-4ea9c611 to lead-verify
- 2026-12-29 WI4 closure verified（lead 抽验 + executor 报告，docs-only 小任务按直接任务口径处理未走全 plan 流程）：entropy de4b431acb（9 文件：nop-constraint 7 篇状态行精确实况化【WI1-WI3 已落地 + 求解器 SPI 未接线/Transition emission/自动挂接为后续项】+ design README 同步 + ai-dev/logs 条目）+ erp db84ec8e9（service-layer-orchestration.md :113/:179 孤立 task.xml 引用对齐磁盘实况，示例改指 ErpPurReceiveApproveProcessor.java）。事实修正备案：简报「7 篇标未落地」前提过时（entropy 并行 WI12 已改「已实现」，本任务实为粒度精化）；状态行实测比对通过、timeliness/garbled hook 通过（全仓各 1 条既有违规非本任务引入）。docs-only 零代码风险，verifier=lead-verify（非独立 subagent，因任务量级与 docs-only 性质按 roadmap 指南「small low-risk tasks stay direct」口径处理）
- 2026-12-29：closure audit #audit-20261229-wi12-sales-1-3c7e60d8（audit-10，独立实测复跑 44/44 + 3/3 + plan-status exit=0）accepted，findings=none——C2 硬门证据链（13 面承载档表零金额/config 键）、规约质量（5 主+6 helper、witness 重放断言实存）、erp :22 强锚/:32 弱锚+加注、面数 15→13 勘误与 ReceiptSettler 锚行实读修正均落分析档；C1-C4 逐条闭环
- dispatch audit #audit-20261229-wi13-mfg-1-77a1d9e4 to audit-11
- 2026-12-29 Deep Audit Record #audit-20261229-wi13-mfg-1-77a1d9e4：accepted findings=none（独立 auditor audit-11 实测复跑：写集 kms 10+erp 1 文件对照、spec-obligations 52/52 + mfg-trace-reconcile 3/3 独立复现绿、mfg-pilot 11 条=5 主[三 gate 变体/invariant/step]+6 helper 实读、锚 :23 实位与 sales 七处重锚零 off-by-one、runbook 七节+附录 A 实读、step ensures 修正单环境不可满足论证成立并落分析档 §4.4 缺口②、erp 需求行 :23 实位、plan-status exit=0）（audit-11）
- dispatch audit #audit-20261229-wi18-gate-1-9e4b7d52 to audit-13
- 2026-12-29 Deep Audit Record #audit-20261229-wi18-gate-1-9e4b7d52：accepted findings=none（独立 auditor audit-13 跨仓实测复跑：两 commit 写集与计划对照零并行脏面混入；ratchet-baseline.mjs 棘轮语义（键归一化无行号/计数版子集/对账三节）实读 + 五 checker 接线抽验无 baseline 行为不变；orm checker --emit-baseline 独立重生成与快照逐字节一致；`npm run check:ci-gate` 独立复跑 exit=0（211 hits 全在 baseline 内 + test:spec 52/52 + proofs/docs 绿），门语义=棘轮绿非全绿实证；ratchet-baseline.test.mjs 6/6 独立复现绿四向断言；runbook doc-ref example 注解追认为转录盘点真实标注非掩盖（erp product-baseline.md 锚点行实读吻合），check:docs 复绿；WI15 前置件评估档结论与 roadmap WI15 裁定一致；502→211 偏差已在快照 README 偏差记录显式登记；plan-status --check exit=0。findings=none）（audit-13）
- dispatch audit #audit-20261229-wi5wi6-orm-1-40b3f8c2 to audit-12
- 2026-12-29 Deep Audit Record #audit-20261229-wi5wi6-orm-1-40b3f8c2：accepted findings=items（独立 auditor audit-12 实测复跑：kms checker ORM-02=0/ORM-08=0/ORM-01=4[B×3+C×1]/ORM-07=31=挂起清单逐条平/ORM-06=1、fail=36 与计划对照表逐位一致；10 commits 抽验 8 个全部显式 pathspec 零并行脏面混入；constraint=name 机械变换、UK_MD_CONFIG_KEY_ORG rename、A 类 domain+precision 逐列核对落档、ORM-07 posted defaultValue=false 非强制先例、种子 agentId 3→21 修复与 camelCase→snake_case 映射落档逐项实读属实；assets 模块独立复跑 6F+23E，失败性质=约束执法+执法后快照失配非改造引入；448579b9d ErpMdCurrency notGenCode 桩裁定为计划范围内合理前置修复；ib-check 并行 _gen 29 文件规范化偏差如实登记且可由并行 regen 复现；plan-status receipt PASS。findings=items（1 major non-blocking：Deferred successor「fixture 执法适配计划」无 roadmap 承载行——已落新 WI20 行；2 minor 已簿记）。orm-module-tests 如实 exit=1 + Deferred successor 有承载路径，裁定为可接受收口）
- dispatch verify #verify-20261229-wi15-gate-1-7c2f9b16 to lead-adjudicate
- 2026-12-29 WI15 裁定记录（lead-adjudicate 依 WI11 评审档 docs/analysis/2026-12-29-wi11-pilot-adjudication.md 落裁定，评审档=裁定输入证据）：**暂缓 WI16 聚合查询 fact/BigDecimal 线性算术求解器与 WI17 Transition emission/xbiz 挂接**。理由：①WI10 试点实证聚合守恒面无真实运行捕获（trace 封闭五键无业务金额）——求解器先于数据面投入为空中楼阁；②M4 暂缓求解器+前置件结论（audit-9 accepted）与 M5 裁定门定义相容；③合规/审计需求未确认需要静态证明面。**前置件登记**：(a) erp-runtime-capture 聚合 fact 采集最小切片（audit-9 finding 2 要求 WI15 裁定时落 roadmap 行——本裁定即落行：前置件纳入 WI18 CI 对账门工作范围随 WI18 执行评估）；(b) WI18 CI 对账门接线（deps 已满足，排程中）。**重开触发**：T1 fact harness ≥1 域真实产出被 judge 消费且稳定；T2 合规/审计明确要求静态证明面；T3 CI 对账门稳定一个迭代。docs-only 裁定记录，verifier=lead-adjudicate 依 WI11 accepted 评审档（audit-9）为证据基线
- dispatch audit #audit-20261229-wi11-gate-1-d6e5b2a9 to audit-9
- 2026-12-29 Deep Audit Record #audit-20261229-wi11-gate-1-d6e5b2a9：accepted findings=items（独立 auditor audit-9 跨仓实测复跑：锚 off-by-one 实读 erp product-baseline.md 确认 :21 需求行实位，fixtures 修正全在位；npm run test:spec 36/36 + trace-reconcile 4/4 独立复现绿；STRUCT-19 ×6 豁免形态与 erp checker-exemption-registry §9 逐字段吻合；三分类 7/7 落位经 kinds 实读抽验，2 漂移与 WI10 结论档一致；M4 C1-C4 可执行可验收、M5 暂缓求解器+前置件+T1-T3 与 WI15 裁定门定义相容、schema v2 候选 5 项与缺口①②④⑤映射无遗漏（③归 WI18）；WI11 行 3 项逐项闭环；commit 719a64e 写集恰 7 文件零并行混入。findings=items（3 minor non-blocking：评审档 §3 子节编号格式瑕疵；erp-runtime-capture 前置件无 roadmap 承载行——WI15 裁定时落行；台账措辞略过头）。另：check-roadmap-consistency 对 erp-analysis-convergence-roadmap strictGate=fail 为先存问题，与本 commit 无关）
- dispatch audit #audit-20261229-wi10-pilot-1-88d3c1f5 to audit-8
- 2026-12-29 Deep Audit Record #audit-20261229-wi10-pilot-1-88d3c1f5：accepted（独立 auditor audit-8 跨仓实测复跑：npm run test:spec 36/36 + trace-reconcile 4/4 独立复现绿；kms 写集恰 9 文件与 42 并行脏面零交集、erp 单文件 commit 未沾染 ~199 脏面；E_GATE_CYCLE 三色 DFS 实质修复 seen 未用（含自引）；SourceRef 双前缀 + TRACE_SOURCE_VALUES 扩 wi23-manifest 键集不变；真实 trace 经只读 reader 投影断言真实计数非合成；2 漂移 + 4 缺口与结论档/§4.4 逐一实读一致；跨面 VIOLATED 落档口径约束表述诚实；plan-status --check exit=0。findings=items（1 minor non-blocking：source 行号锚 off-by-one——需求行实为 :21 而全链锚 :20 空行，:29/:13 弱语义锚，根因 validateSourceRef 不校验行语义，归 WI11 统一修正；1 观察：WAIVED 类演练素材薄，WI11 需补豁免样本））
- dispatch audit #audit-20261229-wi7wi8-1-2fa8c5e6 to audit-7
- 2026-12-29 Deep Audit Record #audit-20261229-wi7wi8-1-2fa8c5e6：accepted（独立 auditor audit-7 实测复跑：checker ENGINE=7/VAR=0/SELECTOR=0+warn24/ASSERT=5/其余=0 逐数字复核一致；6 commits 零脏面沾染；P1/P2/P3 抽验 13 文件语义保持；2 flux spec 独立复跑 exit=0；C10/C12 flake A/B 有据。findings=items（2 minor non-blocking：b0f37ac34 附带 2 文件时钟线统一未登记——已补登于计划 Closure 簿记节；共享 server 瞬态复跑绿——观察项）；Deferred 维持 FAIL：R5×7/diag×3/_exploration×2/AMIS 15 无运行入口/warn 24）
- dispatch audit #audit-20261229-wi9-spec-1-f04a2e67 to audit-6
- accepted #audit-20261229-wi9-spec-1-f04a2e67 findings=none: commit bfa34e1 写集恰 6 文件无越界，kms 并行脏面未吞；源码抽验 INPUT_KEYS/factsShape、E_* 码集逐字、schema 层硬拒绝全在 validateSpecInput，三值 judge+witness+replaySpecWitness 自实现（未 import semantic-core replayWitness），projectTraceFacts 纯函数五键；npm run test:spec 独立复跑 25/25 绿（judgment: 前缀正反/E_AGG_NON_PROJECTABLE/0.1+0.2==0.3 精确性/witness 重放均实测在测）；finance invariant 实表达 Σdebit==Σcredit；plan-status --check exit=0 receipt PASS。2 minor 已裁定可接受：①E_TRACE_INVALID 手工校验替代（计划允许、测试覆盖）②source 锚 product-baseline.md:40 语义最近条目妥协（WI10 重锚或登记 issue）；附非 blocking 观察：judgment gate 互引环无校验（seen 未用），hardening 归 WI10 计划范围（audit-6）
- dispatch audit #audit-20261229-wi2-refine-1-6ad41b93 to audit-5
- 2026-12-29：WI2 closure accepted（audit-20261229-wi2-refine-1-6ad41b93，independent auditor audit-5）。实测复跑：test:erp-rules 24/24；五 checker FAIL 2029→626（STRUCT-08 54/22 文件与登记一致、STRUCT-04 16/8 方案 B 拍板前置、ORM-01 33、SELECTOR 38+24 warn、CATCH-SWALLOW 0+104、CLEANUP 0、CTRL-SVC 1 待裁定）；commit a96fd58 12 文件恰为计划写集；receipt integrity PASS。findings：2 minor（GRAPHQL-ASSERT diag 实为 3 非 4、flux visual 不在 warn 面），均不阻塞，归 WI8 派单口径注意项。
- dispatch audit #audit-20261229-wi3-export-1-b19e4f8a to audit-4
- accepted #audit-20261229-wi3-export-1-b19e4f8a findings=none: 数据面实测 symbols=158,543/calls=60,423/BizMutation(main)=941 与 indexes.json 一致，prev-2026-12-29 并存；独立复跑 PARAM-01 FAIL=30 / PROC-01 FAIL=85 复现；30 FAIL=28 计划已裁定 A/B 豁免形态 + 2 条 id→值映射豁免形态（generateQuote.selectedFeatures、refreshGapAnalysisWithLevels.aggregatedLevels，待人工入 erp checker-exemption-registry）；「+1 差值」实测修正：FAIL 集 diff new-only 为空，30=33−3（generateQuote Phase3 修复不消除 selectedFeatures 残留 FAIL），无并行会话新增方法（audit-4）
- dispatch audit #audit-20261229-wi1-registry-1-c73be9d4 to audit-3
- accepted #audit-20261229-wi1-registry-1-c73be9d4 findings=none: 22 簇/1544+135 命中数与 5 份首跑 JSON 实测一致、13 处 file:line 抽验属实、507/461/711 三档统计自洽、提交仅 1 文件（3769101bc，首次误吞并行 staged 5 文件已 soft-reset 重做核验干净）；P3 备注不阻塞——TEST-VAR×48 为清单核对非逐文件实读，WI7 执行时逐文件确认（audit-3）
