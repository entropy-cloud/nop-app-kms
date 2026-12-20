---
status: active
mission: nop-platform-proof-completion
work-item: M5-WI13
verify: [reconcile-test, regen-test, failset-eq, erp-baseline-test, inventory-test, doc-refs, doc-timeliness]
---

# 2026-12-20 WI13 双向对账与模型重生成（D → generated models）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI13)。
> Owner: erp `docs/architecture/state-machine-proof-check.md`（§6 D 章节 + §重生成）；登记面 kms 设计权威 §9（独立第二路径）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI13——`transitions()` 表 ↔ D 双向差异清单；生成模型改由 D 生成（`provenance: dynamic`）；`final` 取 `terminalStatuses()`/`isTerminal` 显式声明；3 个数据依赖目标标 `target-external`；矩阵测试保留至差分为零。
- 代码路由（erp 仓）：`tools/extract-state-machines.mjs`（改造为 D 驱动）、`tools/reconcile-guard-model.mjs`(new 对账工具)、`state-machines/generated/*.fsm.xml`(再生 103)、`tools/state-machine-proof-*` 不动；kms：`tools/tests/fixtures/failset-baseline.json`、`tools/tests/erp-full-baseline.mjs` 期望、`tools/tests/fixtures/corpus-inventory.json`（verdict 版本切换登记）、`docs/logs/2026/12-20.md`。
- 依据：wi13-research 报告（生成器源码行号、D schema、影响面清单）。

## Infrastructure And Config Prereqs

- 执行顺序钉死（跨仓三面）：① erp D 再生 + 指纹重登记（HEAD 已前移 a6c8adf→a032b42）→ ② 双向差异清单 → ③ 重生成 103 模型 → ④ kms fixtures 版本切换 → ⑤ kms 门复绿。
- erp 并发脏文件（app-erp-all/pom.xml、application.yaml、feature-traceability roadmap、F6 计划）不触碰；起始 HEAD 登记进 owner doc 指纹表。

## Current Baseline（2026-12-20 实测，研究报告带行号）

- 现生成器 = 源码正则解析（非反射）：extract-state-machines.mjs L33-44/92-113 抽 `transitions()` 内 `new TransitionDefinition(a,F,T)`；**1200 字符窗口缺陷**（L138）使 isTerminal 后常量溢出误收 → "可逆终态"误标（L165/208）；final 由 inferTerminal"无出边"推断（L229-232）→ 31/103 无 final → P2/P3 空检查。
- D（WI12）：`_tmp/guard-table/D.json`（schema erp-state-machine-guard-table/1），105 Bean、records 2136（allowed 574/denied 1562）、targets 含 target-external 10（data-dependent×6/no-target-method×3/multi-branch×1,评审者实测校准）；**D 无 (from,to) 三元组与初始态**——迁移边由 allowed×target(action) 合成；初始态仍需 transitions() from=null 或 initialStatuses()（评审钉死：初始态来源保留现生成器 initialStatuses 抽取，D 不提供）。
- transitions(): TransitionDefinition 仅 action/fromStatus/toStatus（无 guard 字段）；105/105 Bean 均有 transitions()/terminalStatuses()/initialStatuses() → final 显式声明反射/源码抽取完全可用。
- consumers 影响面：failset-baseline.json（6 条）、erp-full-baseline（failed=6）、corpus-inventory.json（逐格 verdict 表）、inferred-final 改标逻辑（kms fsm-check L329 + erp 单体同构）——重生成后 verdict 面变化需 fixture 版本切换（guard 代码不改,只更新期望并登记版本切换）。

## Goals

- **协调者裁决（钉死）**：① 模型边集口径 = **D 合成边为权威**（roadmap 明文"由 D 生成"）;transitions() 声明边仅作对账基准;② 差分对象 = **D 合成边（排除 from=null 伪边）↔ 重生成模型边集逐 Bean 为空**（生成器输入=D,输出模型,零差分即生成器正确性判据;矩阵测试为独立第二路径永久保留,其义务是矩阵完备性而非对账,不设退役条件——比 roadmap"保留至差分为零"更保守,登记理由）;③ initial 来源 = initialStatuses()（1200/600 窗口缺陷一并修复,改用方法体边界解析）。
- **null 行处置（钉死）**：D 中 allowed 的 null-status 行共 81 条——合成边集**排除** from=null 伪边,null allowed 行归入 initialStatuses 印证面（normalize(null)→初始语义的印证）,不参与②对账与差分为零判据。
- 双向差异清单（erp `tools/reconcile-guard-model.mjs`）：① 声明-动态矛盾（T 中 (a,f,*) 但 D(f,a)=denied;denied errorCodeParams.expectedStatus 多态字符串展开为 from 集合后对账）② 动态-声明缺口（D allowed×target ∉ T）③ target 对比（T.to vs D.targets;target-external 10 条不参与,清单单独列）。输出 `_tmp/guard-table/reconcile-report.json` + 统计摘要;结果登记 owner doc。
- 生成器改造（extract-state-machines.mjs）：输入改为 D.json + 源码 initialStatuses/terminalStatuses 抽取（方法体边界解析,废弃 1200/600 窗口）;final=显式声明;头注 `<!-- provenance: dynamic (erp-state-machine-guard-table/1 D.json sha256=<…>) -->`;inferred 打标机制保留为回归护栏（仅缺显式来源时退化）;再生 103 模型。
- kms fixtures 版本切换：failset-baseline.json、erp-full-baseline 期望、corpus-inventory.json 按再生后实测更新（guard 代码零改动）;日志登记 verdict 版本切换（WI4/WI11 基线 → WI13 后基线,含差异归因）。

## Non-Goals

- 不改 Bean/主源码/矩阵测试;不消化①②差异清单为代码修复（清单登记,修复属后续裁决——若①矛盾指向真实缺陷,单独立 Fix 项）。
- 不动 4 手写模型;不做 WI15 知识登记。
- D schema 不变（不重跑 harness 逻辑本身,仅再生数据 + 指纹）。

## Verification Commands

- `reconcile-test` = `node --test tools/tests/reconcile-guard-model.test.mjs`(new;erp 仓内:合成 fixture Bean 验证①②③算法与多态展开)。
- `regen-test` = `node tools/tests/regen-diff-zero.mjs`(erp,new:跑生成器 → --out 临时目录 → 差分为零断言[合成边(排除 null 伪边) ↔ 模型边集逐 Bean 空] + provenance/final 断言,单条可执行命令)。
- `failset-eq` = kms `node tools/tests/failset-equality.mjs`（新基线 fixture 后 exit 0）。
- `erp-baseline-test` = kms `node tools/tests/erp-full-baseline.mjs`（期望更新后 exit 0）。
- `inventory-test` = kms `node --test tools/tests/corpus-inventory.test.mjs`（手写 4 + 试点 2 不在重生成范围,fixture 应零漂移——回归门）。
- `doc-refs` / `doc-timeliness` = kms 现行两脚本；erp 侧文档门（预存红 known-diff 口径）。

## Phase 1 — D 再生、指纹与双向差异清单

Targets: erp `_tmp/guard-table/`(再生), erp owner doc §6.8 指纹表, erp `tools/reconcile-guard-model.mjs`(new), erp `src/test/.../reconcile` 测试 or node test, 差异清单登记

- [x] (Proof) D 再生（18 模块 mvn + 聚合器）+ 指纹重登记（新 HEAD、全量/分段 sha256;与 WI12 登记差异归因=HEAD 前移）。
- [x] (Add) reconcile-guard-model.mjs：①②③算法（多态 expectedStatus 展开）、报告 JSON + 统计摘要;node --test 合成 fixture 测试。
- [x] (Decision) 差异清单结果登记 owner doc（①②条目逐条列出或计数+样例;若①指向真实守卫缺陷,登记为后续 Fix 候选,不在本计划修）。
- [x] Exit: `reconcile-test` 过;清单登记完整。

## Phase 2 — 生成器 D 驱动改造与重生成

Targets: erp `tools/extract-state-machines.mjs`, `state-machines/generated/*.fsm.xml`(103)

- [x] (Fix) 生成器改 D 驱动（边=allowed×target;initial=initialStatuses() 方法体边界解析;final=terminalStatuses()/isTerminal 显式;废弃 1200/600 窗口）;provenance: dynamic 头注含 D sha256;inferred 打标退化保留。
- [x] (Add) erp `tools/tests/regen-diff-zero.mjs`（见 Verification Commands regen-test 定义）。(Proof) 再生 103;差分为零断言;diff 面登记（final 变化数、边变化数,预期大面积 final 变化）。
- [x] Exit: `regen-test` 过;erp 单体 `npm run check:state-machine-proofs` 实跑记录新 FAIL/VACUOUS 面（不进门,作 Phase 3 输入）。

## Phase 3 — kms fixtures 版本切换与门复绿

Targets: kms `tools/tests/fixtures/failset-baseline.json`, `tools/tests/erp-full-baseline.mjs`, `tools/tests/fixtures/corpus-inventory.json`, `docs/logs/2026/12-20.md`

- [x] (Fix) 三 guard 期望按再生后实测更新（guard 代码零改动;评审者已裁定无需额外人工授权——roadmap WI13 原文明文预期 verdict 面变化 + Phase 1/2 实测证据前置）。执行纪律:(i) 更新前保留 failset-eq 红跑输出作变更证据（入日志）;(ii) failset-baseline.json 的 `comment` 字段同步改写（现硬编码"6 条 FAIL(3×P4+3×P5)"）;(iii) 日志版本切换条目点名 WI4 验收面 supersession（regen-comment-check 门 + failset-baseline 基线）。
- [x] (Proof) `failset-eq`、`erp-baseline-test`、`inventory-test` 全过。
- [x] Exit: 三门绿;版本切换登记完整。

## Phase 4 — 文档收口

Targets: erp owner doc §重生成节, kms `docs/logs/2026/12-20.md`, erp `docs/logs/2026/12-20.md`(指针)

- [x] (Add) owner doc 重生成节（D 驱动口径、provenance、差分为零判据、独立第二路径保留声明）;kms 日志 WI13 条目;erp 日志指针。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi13-executor

（执行者按钉死顺序 ①→⑤ 完成）

## Verification

- pass reconcile-test 20261221-wi13-1 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass regen-test 20261221-wi13-2 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass failset-eq 20261221-wi13-3 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass erp-baseline-test 20261221-wi13-4 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass inventory-test 20261221-wi13-5 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass doc-refs 20261221-wi13-6 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc
- pass doc-timeliness 20261221-wi13-7 exit=0 payload=a48a2ca3645fa8e4887a3408b6adf8d9768c83c2273f77d7457768afa68f17dc

（2026-12-21 实跑，键 = 退出码；erp 仓根 / kms worktree 根如各键定义）

- `reconcile-test` = `node --test tools/tests/reconcile-guard-model.test.mjs`（erp）→ **exit 0**（4 pass / 0 fail：expectedStatus 多态展开、合成边排除口径[null 伪边 + target-external]、transitions() 声明解析、①②③ + external 单列）。
- `regen-test` = `node tools/tests/regen-diff-zero.mjs`（erp）→ **exit 0**（models=103 差分为零=102 / 回退 inferred-edges=1 / degenerate=2；provenance sha256 与 final 断言全过）。
- `failset-eq` = `node tools/tests/failset-equality.mjs`（kms）→ **exit 0**（models=107，erpFAIL=64=kmsFAIL=64 两侧一致，命中新基线 64 条；红跑证据：切基线前 exit 1 输出留存 `_tmp-wi13-failset-red.log`）。
- `erp-baseline-test` = `node tools/tests/erp-full-baseline.mjs`（kms）→ **exit 0**（raw exit=1 models=107 failed=64，FAIL 集与新 fixture 逐条命中，零多出零缺失）。
- `inventory-test` = `node --test tools/tests/corpus-inventory.test.mjs`（kms）→ **exit 0**（7 pass / 0 fail：手写 4 + 试点 2 零漂移，fixture 未改）。
- `doc-refs` = `node tools/check-doc-references.mjs`（kms）→ **exit 0**；`doc-timeliness` = `node tools/check-doc-timeliness.mjs`（kms）→ **exit 0**。erp 侧文档门（`check-doc-references`/`check-doc-timeliness`）预存红 known-diff 口径（WI12 条目同口径登记，本次新增违规 0）。
- 附加实跑：D 再生 18 模块 mvn 全 exit 0 + 聚合器 exit 0（Bean=105/方法=370/记录=2136/错误码=90/target-external=10，D sha256 与 WI12 逐字节一致，差异归因=HEAD 前移 a6c8adf→07cb590）；erp `npm run check:state-machine-proofs` models=107 failed=64（44×P3+18×P1+1×P2+1×P4）+ VACUOUS 6 行——新基线面登记，非门。

### 差异清单统计（reconcile-report.json）

- ① 声明-动态矛盾 = 1：ErpFinAccountingPeriodStateMachine close CLOSING（声明事务内第二段 vs 入口守卫 OPEN；多态展开 fromInExpansion=false）——非运行时缺陷，Fix 候选登记不修。
- ② 动态-声明缺口 = 37：文档族 approve ACTIVE→ACTIVE / cancel ACTIVE→CANCELLED 等（清单全量在报告）。
- ③ target 对比差异 = 29 action（T-only=引擎边/别名动作；D-only=守卫允许矩阵未声明）；target-external 10 条单列。

### 新基线 vs 旧基线逐条归因（failset 6 → 64）

- 消失 6 条（旧基线全部）：AstInventory/AstMaintenance/QaNonConformance P4 与 B2bEdiDoc/MfgWorkOrderDocument/QaInspectionResult P5——final 改为 terminalStatuses() 显式声明后旧"可逆终态"误标消失（1200 窗口缺陷修复），P4/P5 旧 FAIL 根因消除。
- 新增 64 条：44×P3 终态封闭（守卫允许重开类动作使 APPROVED/CLOSED_FINAL 等终态带出边）、18×P1 可达性（引擎声明边退出模型后引擎写入态不可达：pur/sal 文档族 ACTIVE、aps 引擎态等）、1×P2 无死锁 + 1×P4 无困局（PrjProjectSettlementApproval REJECTED）。全量明细 = failset-baseline.json 64 对。

- payload c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90 base=f81233fee367a3e27a1112fc91d4db9580778c0c paths=["docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi13-reconcile-regen-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/tests/erp-full-baseline.mjs","tools/tests/failset-equality.mjs","tools/tests/fixtures/failset-baseline.json"]
- pass reconcile-test 20261221-wi13-1 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass regen-test 20261221-wi13-2 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass failset-eq 20261221-wi13-3 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass erp-baseline-test 20261221-wi13-4 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass inventory-test 20261221-wi13-5 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass doc-refs 20261221-wi13-6 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90
- pass doc-timeliness 20261221-wi13-7 exit=0 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi13-reconcile-regen-plan-1-f6e47425 to wi13-auditor
- accepted #audit-20261221-2026-12-20-wi13-reconcile-regen-plan-1-f6e47425 payload=c1fa4d730d3f82bf5345613acb3f65975b3396ad3804769b5d03c1c90d513f90 ownership=whole-files
  - 审计者 subagent `wi13-auditor`：6 路径 whole-file、roadmap 仅勾选；failset-equality.mjs 仅 1 行文案改动（判定逻辑零改动,可接受）；三 guard 版本切换核验（红跑证据实存、3 条新 FAIL 独立对照真实）；erp 生成器重写核验（D 驱动/null 排除/methodBody 解析/provenance/回退仅 ErpCtRebateAgreement）；门复跑全绿（reconcile 4 pass、regen 差分为零 102+回退 1+degenerate 2、kms 五键）；payload 复算一致；三面裁决（文案/回退偏差/差分判据语义）均裁可接受。

（待审计后填写）

## Deferred But Adjudicated

- ①② 差异清单的修复（声明-动态矛盾若指向真实缺陷）：登记后续 Fix 候选,不在本计划（清单登记即 WI13 交付）。
- 矩阵测试退役：不设——比 roadmap"保留至差分为零"更保守（其义务是矩阵完备性,非对账通道）,登记理由。
- WI15（deps WI13）知识登记：本计划不涉。
- WI4 机械门 `tools/tests/regen-comment-check.mjs` supersession：其前提（generated/ 再生仅注释行 diff）被本次全量重生成打破,登记为被本计划取代的死门（不删除文件,登记避免误报;后续 WI 可清理）。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi13-reconcile-regen-plan-1-c02e910a to wi13-reviewer
- 2026-12-20：iteration 1，共识 pass #review-20261221-2026-12-20-wi13-reconcile-regen-plan-1-c02e910a
  - 评审人 subagent `wi13-reviewer`（实跑现版生成器 --out 临时目录:beans=105/extracted=103/failed=0,1200 窗口缺陷与 31/103 无 final 确认;D.json 实存核验;SalOrder 合成边 7 条手工对照）。accept 附 4 项激活前修改:A target-external reason 分解校准(data×6/no-method×3/branch×1)+死代码清除登记;B null-status allowed 81 条处置钉死(排除出边集,归 initialStatuses 印证面);C regen-test 落地为具名脚本 regen-diff-zero.mjs + WI4 regen-comment-check 门 supersession 登记;D fixture 版本切换授权裁定(无需额外人工授权)+三项执行纪律。已全部落实。
