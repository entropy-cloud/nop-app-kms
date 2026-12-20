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

- [ ] (Proof) D 再生（18 模块 mvn + 聚合器）+ 指纹重登记（新 HEAD、全量/分段 sha256;与 WI12 登记差异归因=HEAD 前移）。
- [ ] (Add) reconcile-guard-model.mjs：①②③算法（多态 expectedStatus 展开）、报告 JSON + 统计摘要;node --test 合成 fixture 测试。
- [ ] (Decision) 差异清单结果登记 owner doc（①②条目逐条列出或计数+样例;若①指向真实守卫缺陷,登记为后续 Fix 候选,不在本计划修）。
- [ ] Exit: `reconcile-test` 过;清单登记完整。

## Phase 2 — 生成器 D 驱动改造与重生成

Targets: erp `tools/extract-state-machines.mjs`, `state-machines/generated/*.fsm.xml`(103)

- [ ] (Fix) 生成器改 D 驱动（边=allowed×target;initial=initialStatuses() 方法体边界解析;final=terminalStatuses()/isTerminal 显式;废弃 1200/600 窗口）;provenance: dynamic 头注含 D sha256;inferred 打标退化保留。
- [ ] (Add) erp `tools/tests/regen-diff-zero.mjs`（见 Verification Commands regen-test 定义）。(Proof) 再生 103;差分为零断言;diff 面登记（final 变化数、边变化数,预期大面积 final 变化）。
- [ ] Exit: `regen-test` 过;erp 单体 `npm run check:state-machine-proofs` 实跑记录新 FAIL/VACUOUS 面（不进门,作 Phase 3 输入）。

## Phase 3 — kms fixtures 版本切换与门复绿

Targets: kms `tools/tests/fixtures/failset-baseline.json`, `tools/tests/erp-full-baseline.mjs`, `tools/tests/fixtures/corpus-inventory.json`, `docs/logs/2026/12-20.md`

- [ ] (Fix) 三 guard 期望按再生后实测更新（guard 代码零改动;评审者已裁定无需额外人工授权——roadmap WI13 原文明文预期 verdict 面变化 + Phase 1/2 实测证据前置）。执行纪律:(i) 更新前保留 failset-eq 红跑输出作变更证据（入日志）;(ii) failset-baseline.json 的 `comment` 字段同步改写（现硬编码"6 条 FAIL(3×P4+3×P5)"）;(iii) 日志版本切换条目点名 WI4 验收面 supersession（regen-comment-check 门 + failset-baseline 基线）。
- [ ] (Proof) `failset-eq`、`erp-baseline-test`、`inventory-test` 全过。
- [ ] Exit: 三门绿;版本切换登记完整。

## Phase 4 — 文档收口

Targets: erp owner doc §重生成节, kms `docs/logs/2026/12-20.md`, erp `docs/logs/2026/12-20.md`(指针)

- [ ] (Add) owner doc 重生成节（D 驱动口径、provenance、差分为零判据、独立第二路径保留声明）;kms 日志 WI13 条目;erp 日志指针。
- [ ] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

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
