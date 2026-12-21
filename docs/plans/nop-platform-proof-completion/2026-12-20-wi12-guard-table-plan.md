---
status: active
mission: nop-platform-proof-completion
work-item: M5-WI12
verify: [guard-table-test, guard-table-run, doc-refs, doc-timeliness]
---

# 2026-12-20 WI12 动态穷举守卫表（erp JUnit harness → D）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI12)。
> Owner: nop-app-erp `docs/architecture/state-machine-proof-check.md`（roadmap 指定）；登记面含 kms 设计权威 §2/§5。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI12——105 个 Bean 反射枚举 `assertCan*(String) × 状态域 ∪ {null}`，产出动态关系 D 与 `target(action)`；异常按错误码类型化；**D 相对 Bean 守卫表 exact、相对系统方向不定（Processor 追加守卫）**。
- 代码路由（erp 仓）：公共反射/枚举/outcome/JSON 落盘逻辑 → 既有 `module-common-test`（app-erp-common-test，main-scope 测试工具 jar，各 service pom 已依赖）；18 个 service 模块各一个薄声明类 `TestErpStateMachineGuardTable.java`(new：Bean 清单 + 常量接口 + 输出路径)；聚合脚本 `tools/aggregate-guard-tables.mjs`(new)；owner doc `docs/architecture/state-machine-proof-check.md`（§增补）。
- 依据：wi12-research 报告（Bean POJO 零依赖、370 守卫数独立复核精确、JUnit5 栈、守卫直抛 NopException 带错误码）。

## Infrastructure And Config Prereqs

- erp HEAD 指纹绑定：harness 运行结果登记 erp HEAD sha（并发切片防护）。
- Maven 运行用 `-Dtest=TestErpStateMachineGuardTable` 过滤（避免全模块测试）；已知预存失败测试（TestErpHrDepartmentPositionDeleteGuard、TestErpDrpCrossDock）与本 harness 无关，不进门。
- D 产物落点裁决（钉死）：每模块写 `target/guard-table/d-<module>.json`（可再生产物不入库）；聚合器合并为 `_tmp/guard-table/D.json` 并登记 sha256 + 生成命令 + erp HEAD 于 owner doc——WI13 消费 = 重跑再生，不依赖入库副本。

## Current Baseline（2026-12-20 实测，研究报告证据带路径）

- 105 个 Bean 实测确认（find main `*StateMachine.java` = 105），分布 **18 个 service 模块**（aps/ast/b2b/ct/crm/cs/drp/fin/hr/inv/log/md/mnt/mfg/prj/pur/qa/sal）；全部 POJO 无共享基类、严格无状态契约（entity-state-machine-bean.md §2）、零 IoC 依赖可直接 new；守卫形态统一 `public void assertCan<Action>(String status)`，非法边直抛 `NopException(Erp<Domain>Errors.ERR_*)`（77 个不同错误码）。
- `assertCan` main 计数独立复核 = **370 精确**（roadmap 数字成立；另 2 个在测试探针）。
- 状态域来源（评审者实测裁决）：仅 9 个域有 dao 层 `Erp<Domain>DocStatus.java` 常量接口；其余域状态常量在 service 层 `Erp<Domain>Constants`（Bean 编译期引用源）。**钉死：harness 状态域 = per-domain 常量接口登记表**（dao DocStatus 优先、缺省 service Constants——即"Bean 编译期常量"口径）；同接口多轴混装（如 ErpFinDocStatus 含 APPROVE_STATUS_*×4 + DOC_STATUS_*×2）按 Bean 使用的轴前缀过滤，防污染状态域。与 fsm.xml 声明的差异属 WI13 双向对账对象，不在本 WI 消化。
- null 语义分 Bean：约 34 个审批轴 Bean 有 `normalize(null)→初始态` 语义，其余 null=未初始化应拒绝——**harness 不统一断言 null 行**，D 按实测记录。
- target 表达非严格 1:1：`assertCan<Action>` 与 `<action>TargetStatus` 前缀≠的 Bean 实测 ≥10 个（fin: assertCanPost→postVoucherTargetStatus；ct: assertCanSubmitForNegotiation→submitTargetStatus；ast: assertCanDispose→disposeScrap/disposeSell 双目标分支；qa: postNcr/reverseNcr 无目标等）；数据依赖目标 ≥3（retry/checkAvailability/recordResult，另有 markPaid/recordWork/rebate activate/dispose 分支）。**钉死配对规则**：大小写不敏感前缀匹配 + per-bean 显式配对表兜底；无法机械配对或数据依赖 → `target-external` **必带 reason**（no-target-method / data-dependent / multi-branch），防静态可判目标被误标（损害 WI13 清单口径）。
- 既有矩阵测试 83 个 `Test*StateMachineMatrix`（JUnit5 表驱动，范本 TestErpPurOrderApprovalStateMachineMatrix）——harness 与其并存（独立第二路径：矩阵是人工表，D 是反射枚举）。

## Goals

- 公共逻辑（反射枚举/outcome 记录/JSON 落盘/常量接口登记消费）落 `module-common-test`；18 个 service 模块各一个薄声明 `TestErpStateMachineGuardTable`（JUnit5）：对本模块每个状态机 Bean 枚举 `assertCan*` × (状态域 ∪ {null})，outcome ∈ {allowed, denied, exception(errorCode, params)}（denied 必带 errorCode 且属于该域 Errors 常量集——机械断言）；targets 按配对规则生成（target-external 必带 reason）；写出 `target/guard-table/d-<module>.json`（schema 见 owner doc 增补）。
- 自洽断言（D 相对 Bean 守卫表 exact 的机械化）：harness 断言 (b) 每 Bean 的 D records 覆盖其全部 public assertCan* × 全域（含 null）；denied 记录必带该域 Errors 常量集内的 errorCode（机械断言）；"outcome 来自真实调用"为设计性质（harness 实现即真调用），登记不另设断言。聚合器断言 (a) 全仓聚合 assertCan 总数 = 370（+2 测试探针不在 main 口径）。
- 聚合器（erp `tools/aggregate-guard-tables.mjs`）：合并 18 份分段 → `_tmp/guard-table/D.json`，输出统计行（Bean 数=105、守卫方法数=370、记录行数、错误码种类）+ 每模块分段 sha256（部分再生失败定位）。
- owner doc `state-machine-proof-check.md` 增补"D 动态守卫表"章节：schema、状态域口径、null 语义、D 相对 Bean/相对系统的双向精确性表述（roadmap 原文钉死）、再生命令、指纹登记位。

## Non-Goals

- 不做 transitions() ↔ D 双向对账与模型重生成（WI13）；不改任何 Bean/主源码；不做 Processor 追加守卫的系统级枚举（"相对系统方向不定"仅登记）。
- 不动 kms 判定器；matrix 测试不迁移不删除（独立第二路径保留至 WI13 差分为零）。

## Verification Commands

- `guard-table-test` = `cd /Volumes/data2/app/nop-app-erp && mvn test -pl module-purchase/erp-pur-service -Dtest=TestErpStateMachineGuardTable`（exit 0 且产物 JSON 落 target）。
- `guard-table-run` = 18 模块顺序跑 + 聚合器（exit 0；统计行 Bean=105、方法=370；`_tmp/guard-table/D.json` 可 JSON.parse）。
- `doc-refs` / `doc-timeliness`（kms）= `node tools/check-doc-references.mjs` / `node tools/check-doc-timeliness.mjs`；erp 侧文档门 = `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs`（erp tools 实有,直接绑定）。

## Phase 1 — owner doc 增补（先于实现）

Targets: erp `docs/architecture/state-machine-proof-check.md`

- [x] (Add) "D 动态守卫表"章节：JSON schema（bean/module/axis/statusDomain/records{status,action,outcome,errorCode,errorCodeParams}/targets）、状态域 = per-domain 常量接口登记表口径（dao DocStatus 优先、缺省 service Constants、同接口多轴前缀过滤——与 Baseline 钉死口径一致）、null 行实测记录原则、outcome/错误码类型化、target 配对规则与 target-external reason、再生命令、指纹登记表（erp HEAD + 全量及每模块分段 sha256 + 生成时刻）、双向精确性表述钉死。
- [x] Exit: 章节在位；kms doc-refs/doc-timeliness 过（erp 路径仓限定写法）。

## Phase 2 — harness 与聚合器

Targets: erp `module-common-test`(公共反射工具类), erp 18 × `TestErpStateMachineGuardTable.java`(薄声明), erp `tools/aggregate-guard-tables.mjs`

- [x] (Add) module-common-test 公共类：反射枚举/常量接口登记消费（前缀过滤）/outcome 记录（denied 必带域内 errorCode）/targets 配对规则/target-external reason/JSON 落盘 + 断言 (b)。18 个薄声明类：Bean 清单 + 常量接口 + 输出路径。
- [x] (Add) 聚合器：合并、统计行、sha256。
- [x] (Proof) `guard-table-test` 抽验模块过；随后 `guard-table-run` 全量过（统计行 105/370 命中；偏差如实归因）。
- [x] Exit: 全键过；指纹登记进 owner doc。

## Phase 3 — 文档收口

Targets: kms `docs/logs/2026/12-20.md`, erp `docs/logs/2026/12-20.md`(指针)

- [x] (Add) kms 日志 WI12 条目（D 统计、运行时长、指纹、双向精确性登记）；erp 日志指针条目（非脏则落,脏则 known-diff 延后登记）。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi12-executor
- 执行说明：独立执行者会话，2026-12-20；erp 侧改动留工作区，起始 HEAD `a6c8adfefa52107eccda8aa1f84509ccc620e073`，并发脏文件 app-erp-all/pom.xml、application.yaml 未触碰。

## Verification

| 键 | 命令 | 结果 |
|---|---|---|
| guard-table-test | `cd /Volumes/data2/app/nop-app-erp && mvn test -pl module-purchase/erp-pur-service -Dtest=TestErpStateMachineGuardTable` | exit 0，Tests run: 1, Failures: 0, Errors: 0；产物 `module-purchase/erp-pur-service/target/guard-table/d-pur.json` 落盘 |
| guard-table-run | 18 模块顺序 `mvn test -Dtest=TestErpStateMachineGuardTable` + `node tools/aggregate-guard-tables.mjs` | 18/18 exit 0（全量顺序跑 91s；含公共类重装后终跑）；聚合器 exit 0，统计行 **Bean=105 方法=370 记录=2136 错误码=90 target-external=10**（与目标 105/370 零偏差） |
| doc-refs（kms） | `node tools/check-doc-references.mjs` | exit 0 |
| doc-timeliness（kms） | `node tools/check-doc-timeliness.mjs` | exit 0 |
| erp 文档门 | erp `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs` | **预存红**（跨仓 nop-entropy 引用 + 历史 dated heading 既有违规）；本次改动新增违规 0（`state-machine-proof-check.md` 仅余 §1 既有 2 条：`docs/design/fsm-proof-toolchain.md` local 引用 + `ErpCtContractStateMachine.java:172-180` line-ref） |

**统计行**：`guard-table-agg: Bean=105 方法=370 记录=2136 错误码=90 target-external=10`。

**指纹**：D.json sha256 `53377e49cce23c6c116bc5c27f62f41e69ec1f2149645442ea22b250b5f742c4`（erp HEAD `a6c8adfefa52107eccda8aa1f84509ccc620e073`；18 段逐段 sha256 见聚合器当次输出，登记口径见 owner doc §6.8）。

**18 模块覆盖清单**（Bean 数 / 守卫方法数）：aps 1/6、ast 16/61、b2b 3/13、ct 4/12、crm 2/6、cs 1/6、drp 2/7、fin 12/42、hr 6/18、inv 6/14、log 1/5、mnt 4/12、mfg 8/41、md 1/6、prj 5/18、pur 16/48、qa 5/19、sal 12/36 —— 合计 105 Bean / 370 方法。

**运行时长**：单模块（pur）约 4s；18 模块全量顺序跑 91s；聚合器 <0.1s。

**偏差归因**：
1. 错误码种类 90 vs 研究基线 77：研究口径为静态 grep Bean 引用的 ERR_ 常量；harness 口径为 denied 记录中实际出现过的 errorCode 种类（含同 Bean 多码分支），以实测为准，非回归。
2. target-external 10 项全带 reason：data-dependent×6（EDI retry、rebate activate、salary markPaid、jobCard recordWork、workOrder checkAvailability、inspection recordResult，其中 EDI retry 机械双候选 retryOutbound/retryInboundTargetStatus 显式登记 data-dependent 兜底）、multi-branch×1（ast dispose→disposeScrap/disposeSell）、no-target-method×3（ast reverseDispose、qa postNcr/reverseNcr）。
3. null 行约 34 审批轴 Bean normalize 语义按实测记录，未统一断言（计划钉死口径）。
4. erp 文档门预存红（见上表），按 known-diff 如实登记，不修复历史违规（超本 WI 范围）。

- payload 320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582 base=1c5393f141d8efc09ca1054d11940f39ad94f62d paths=["docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi12-guard-table-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md"]
- pass guard-table-test 20261221-wi12-1 exit=0 payload=320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582
- pass guard-table-run 20261221-wi12-2 exit=0 payload=320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582
- pass doc-refs 20261221-wi12-3 exit=0 payload=320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582
- pass doc-timeliness 20261221-wi12-4 exit=0 payload=320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi12-guard-table-plan-1-c9d8e1f6 to wi12-auditor
- accepted #audit-20261221-2026-12-20-wi12-guard-table-plan-1-c9d8e1f6 payload=320734bcaa590ac3e260d3140284f6f7a19aa6028f503d1aaf30892cec2ac582 ownership=whole-files
  - 审计者 subagent `wi12-auditor`：kms 3 路径 + erp 改动面恰为 Targets（Bean 清单抽验 aps/md/sal 一致、主源码零改动、并发脏文件未触碰）；复跑 guard-table-test/run 全过，统计行 Bean=105 方法=370 记录=2136 错误码=90 target-external=10 与登记零偏差；D.json sha256=53377e49… 复算一致；target-external 10 项全带 reason；erp 文档门预存红、新增违规 0。收口指示：勾 Phase 1 Exit（条件已实测成立）+ 填 Closure 即 delivery-ready（审计者预先授权的收口步骤）。

（待审计后填写）

## Deferred But Adjudicated

- 状态域第二口径（fsm.xml 声明）差异消化：WI13 双向对账对象。
- D 入库副本：不入库（可再生 + 指纹登记）；WI13 如需稳定指针再裁决。
- 系统方向（Processor 追加守卫）枚举：超出 Bean 契约,仅按 roadmap 原文登记"方向不定"。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi12-guard-table-plan-1-71f0daff to wi12-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi12-guard-table-plan-1-71f0daff
  - 评审人 subagent `wi12-reviewer`（三域 Bean 抽查 + Maven 实跑）：5 项阻断——模块数 15→18（实测 105 Bean 分布 18 service 模块）、状态域来源表述不准（仅 9 域有 dao DocStatus,其余 service Constants;文件名 Erp<Domain>DocStatus 非 Erp<Domain>Status;多轴混装需前缀过滤）、target 前缀≠≥10 Bean 配对规则缺口（target-external 必带 reason）、自洽断言落点（(a) 移聚合器/(c) 降设计性质/denied 必带域内 errorCode）、erp doc 键写死实有命令；建议项（module-common-test 公共逻辑、18 薄声明类、分段 sha256）已采纳。
- dispatch review #review-20261221-2026-12-20-wi12-guard-table-plan-2-71f0daff to wi12-reviewer
- 2026-12-20：iteration 2，共识 pass #review-20261221-2026-12-20-wi12-guard-table-plan-2-71f0daff
  - 评审人 subagent `wi12-reviewer`：5 项阻断逐项核实修复（矩阵测试 83 个数字复核精确）；非阻断对齐注记（Phase 1 checkbox 状态域措辞按登记表口径）已随激活落实。
