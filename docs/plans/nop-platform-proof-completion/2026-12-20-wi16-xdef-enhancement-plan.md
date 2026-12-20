---
status: active
mission: nop-platform-proof-completion
work-item: M8-WI16
verify: [entropy-regression, xdef-spike, resolver-test, doc-refs, doc-timeliness]
---

# 2026-12-20 WI16 xdef 增强（var 有限值集 / invariant 登记面 / after 语义钉死 / ignoreUnknownTransition 文档化）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI16)。
> Owner: nop-entropy `nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/biz/state-machine.xdef`（Protected Area: 框架核心 nop-xdef,plan-first,需设计文档+回归测试）。
> Skill: none。
> **人工授权**：用户已确认跨仓实施（2026-12-21）。

## Task Route

- 需求/权威：roadmap WI16——`<var>` 有限值集声明（WI9 extended 层可判定前提）、`<invariant>` 登记面（或等价 sidecar 约定）、`after` 语义定义（实现归 fsm 运行时配套另行立项）、`ignoreUnknownTransition` 语义写入检查器文档。
- 代码路由（entropy 仓,按其治理 ai-dev/plans/00-plan-authoring-and-execution-guide.md）：`nop-kernel/nop-xdefs/.../biz/state-machine.xdef`（属性/注释修订）、`nop-utils/nop-fsm` `_gen` 再生、entropy `ai-dev/plans/372-<描述>.md`（entropy 侧对等计划,含独立 closure audit 与 check-plan-checklist --strict）、回归三模块（nop-fsm/nop-record-netty/nop-xlang）。kms 侧：`tools/fsm-lib/evaluator.mjs`（domain-resolver 枚举域启用）、`docs/design/fsm-proof-toolchain.md`（§6 契约启用+after 语义+ignoreUnknownTransition 互引）、`docs/logs/2026/12-20.md`。
- 依据：wi16-research 报告（xdef 真源实证、EnumStdDomainHandler 先例、erp XDEF_TEXT 漂移跨仓义务、_gen 再生通路未实证）。

## Infrastructure And Config Prereqs

- entropy 仓 `/Volumes/data2/app/nop-entropy`（symlink → nop-entropy-wt/nop-entropy-master）；起始 HEAD `681773a20`（xdef 本身相对 48b8418b 无变化,git log 48b8418b..HEAD -- state-machine.xdef 为空）；**预存 dirty 必须登记**：`nop-utils/nop-fsm/.../_gen/_StateModel.java`、`_StateTransitionModel.java` 已有未提交修改（+73 行,内容为现行 xdef 再生产物,注释逐字吻合）——执行前以 diff 快照登记为 baseline 证据,Phase 2 再生产物差异须扣除该预存漂移,否则与计划产出无法区分；其余脏文件（docs/_dump/_tmp/dist 类）不触碰。
- **Phase 1 实证项（计划钉死）**：① `_gen` 再生通路跑通一次（nop-fsm pom 无 executions 绑定,手动 exec:java/nop-cli 通路未实证）；② var 值集机制最小实例实跑裁决（enum std-domain 透传 vs fsm 自校验,二选一）。
- erp 跨仓义务（钉死）：erp `tools/check-state-machine-proofs.mjs` 内嵌 XDEF_TEXT 手工副本已实证漂移（缺 schema 子元素/根属性/注释）；entropy 新增可选属性后 erp 旧副本装载新实例仅 WARN 不 FAIL（vendor xdsl-loader unknown-attr 保留）→ **erp XDEF_TEXT 必须手工同步**（本计划 Phase 3 承担），否则 erp 检查器对新属性静默失明。

## Current Baseline（2026-12-21 实测，研究报告带路径行号）

- state-machine.xdef 真源 = nop-xdefs src/main/resources（128 行手工维护,非生成物）；gen-fsm-xdsl.xgen 以其为输入生成 `_StateTransitionModel` 等 4 个 checked-in `_gen` 类。
- `<var>` L14-18：`type="generic-type"` 无值集表达；`<transition>` L77-88 有 in/when/invoke,**`after` 全无**（xdef/Java/_gen 均无）——语义从零钉死。
- 值集机制先例：xdef std-domain `enum:a|b|c` 内联字面集由 `EnumStdDomainHandler`（nop-xlang）在装载期 parseProp 校验（ERR_XDEF_ENUM_VALUE_NOT_IN_OPTIONS）,语料先例 credential-type.xdef 等——**零 nop-xdef 内部改动的候选路径**,但 `type` 属性现绑 generic-type,独立属性 vs type 改写的机制分叉需 Phase 1 实证。
- invariant 面：`<meta>xjson-map` 已是 xdef 既有机制（StateModel L93/根级 L121,语料先例 creditcard-lifecycle `<meta>`）——推荐 meta 约定（如 `meta.invariants`）而非新增子元素,零 xdef 结构变更;kms 消费面 = semantics.mjs 封闭键扩展（后续 WI,本计划只钉约定）。
- ignoreUnknownTransition：StateMachine doTransit L121-129（吞没 vs `ERR_FSM_STATE_NO_TRANSITION_FOR_EVENT`）；kms 设计权威 §6 已有现行落地段,E1/E2 已按该语义分型——本计划补 entropy xdef 注释权威描述 + kms 互引确认。
- 回归面：nop-fsm TestStateMachine（程序化构造,不覆盖 schema 层）+ nop-record-netty（fsm.xml→xdef 装载冒烟,最接近 schema 回归）+ nop-xlang（xdef loader 层）。

## Goals

- entropy xdef：`<var>` 获得有限值集声明能力（机制按 Phase 1 实证裁决落地）;`<transition>`/根属性补 `after` 语义钉死注释（实现另行立项）;`ignoreUnknownTransition` 语义权威注释（与 kms 设计权威 §6 互引）;invariant 登记面 = meta 约定文档化（零结构变更）。
- entropy 对等计划 `ai-dev/plans/372-...md` 闭环：Status/Phase/Exit/Closure + 独立 closure audit 证据 + `node ai-dev/tools/check-plan-checklist.mjs <plan> --strict` exit 0。
- `_gen` 类再生跑通并登记通路。
- 回归三模块绿。
- erp XDEF_TEXT 手工同步 + WARN 保留行为验证（含新属性实例冒烟）。
- kms 侧：domain-resolver 启用显式值集域（读 var 值集声明 → 域内枚举,WI9 插槽兑现）；设计权威 §6 契约启用登记 + after 语义钉死 + ignoreUnknownTransition 互引确认。

## Non-Goals

- 不实现 after 运行时行为（另行立项）;不改 nop-xdef loader 内部（值集走既有 std-domain 管线或 fsm 自校验,按 Phase 1 裁决）。
- 不改 erp Bean/harness（XDEF_TEXT 常量同步除外——属检查器输入副本）。
- kms semantics.mjs invariant 封闭键扩展延后（本计划只钉约定与 resolver 枚举域）。
- 不触发全 reactor 回归（三模块 scoped,登记为口径;若 Phase 1 实证要求扩大则按实证登记）。

## Verification Commands

- `xdef-spike` = Phase 1 两项实证的**具体命令钉死**：① `_gen` 再生 = 于 `/tmp/wi16-spike/spike.xdef` 副本执行 `_gen` 再生命令（Phase 1 实测后把命令行原文登记于此与 plan Verification）;② 最小实例装载 = `/tmp/wi16-spike/load-check.mjs`（loadXdsl(spikeXdef, minFsmXml),绝对路径登记于 plan）;验收 = 两条命令与退出码在 plan Verification 登记完整（不设自动断言）。
- `entropy-regression` = 经 **nop-ib 通路**（entropy AGENTS.md 明文 AI 不得直接 mvn 编译测试）运行三模块测试等价面：`nop-utils/nop-fsm` + `nop-format/nop-record-netty` + `nop-kernel/nop-xlang`（ib-run 具体命令以 Phase 1 实证登记;若 ib 不支持单模块测试过滤,显式登记豁免裁决及依据）+ `node ai-dev/tools/check-plan-checklist.mjs ai-dev/plans/372-*.md --strict`（exit 0）。
- `resolver-test` = kms `node --test tools/tests/evaluator.test.mjs`（扩用例:显式值集域 → 域内枚举判定）+ `extended.test.mjs`（枚举域全量 N-A → 可判定切换）。
- `doc-refs` / `doc-timeliness` = kms 现行两脚本。

## Phase 1 — 实证裁决（spike）

Targets: /tmp spike 产物, entropy `_gen` 通路证据
Skill: none

- [ ] (Proof) `_gen` 再生通路实证（不改源码先空跑/幂等跑一次,登记命令与产物差异）。
- [ ] (Decision) var 值集机制最小实例实跑裁决（xdef 临时副本 + 最小 fsm.xml 装载,enum 透传 vs 自校验二选一,证据入 plan）;裁决须同时登记**所选机制在装载后模型数据上的值集字段形态**（字段名/形态 = kms resolveDomains 的消费契约输入,Phase 5 按此实现）。
- [ ] Exit: 两项证据登记;裁决写入 Phase 1 前置说明。

## Phase 2 — entropy xdef 修订与回归

Targets: entropy `state-machine.xdef`, `_gen` 4 类（再生）, entropy 回归三模块, entropy 设计文档（plan 内 Current Baseline/Goals 已含,或独立 design 段）

- [ ] (Add) `<var>` 值集能力（按 Phase 1 裁决机制）+ 注释;`after` 语义钉死注释（声明层语义:时间迁移意图,运行时不实现,检查器标 unsupported——与 kms §10 互引）;`ignoreUnknownTransition` 权威语义注释（吞没 vs 异常,与 kms §6 互引）;invariant meta 约定登记（注释或 entropy 文档）。
- [ ] (Proof) `_gen` 再生（先扣除预存 dirty 基线）;回归三模块经 nop-ib 全绿。
- [ ] Exit: `entropy-regression` 过。

## Phase 3 — entropy 对等计划闭环

Targets: entropy `ai-dev/plans/372-...md`

- [ ] (Add) entropy 侧计划按其 guide 完整闭环（checkbox/Status/Closure 独立 audit 证据/checklist --strict exit 0）。
- [ ] Exit: `entropy-regression`（checklist 部分）过。

## Phase 4 — erp XDEF_TEXT 同步

Targets: erp `tools/check-state-machine-proofs.mjs`(XDEF_TEXT 常量)

- [ ] (Fix) erp `/Volumes/data2/app/nop-app-erp/tools/check-state-machine-proofs.mjs` XDEF_TEXT 手工同步为新版 xdef（转义副本;头注"一致性未核"说明同步更新）;含新值集属性的实例冒烟（WARN 保留、装载成功）。
- [ ] Exit: 冒烟证据登记;erp 侧零漂移对照 = `npm run check:state-machine-proofs` 输出 failed=64（同源机械基线）;kms 侧 = `node tools/tests/erp-full-baseline.mjs`（执行于 kms 仓库根,期望同源 failed=64）。

## Phase 5 — kms 消费启用与收口

Targets: kms `tools/fsm-lib/evaluator.mjs`, `tools/tests/evaluator.test.mjs`/`extended.test.mjs`, `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-20.md`

- [ ] (Add) resolveDomains 启用显式值集域（读 var 值集声明 → 域内枚举;§6 契约插槽兑现）;测试扩用例。
- [ ] (Add) 设计权威 §6 契约启用登记 + after 语义钉死节 + ignoreUnknownTransition 互引确认;日志 WI16 条目（跨仓义务/指纹/回归结果）。
- [ ] Exit: `resolver-test`、`doc-refs`、`doc-timeliness` 全过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

（待审计后填写）

## Deferred But Adjudicated

- after 运行时实现：另行立项（fsm 运行时配套,roadmap 原文）。
- semantics.mjs invariant 封闭键扩展：后续 WI（本计划只钉 meta 约定）。
- erp XDEF_TEXT 自动同步机制：手工同步为本计划义务,自动化另议。
- 枚举域模型的 WI11 式逐模型清单：延后（新增模型出现时）。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-1-fe3b3a5c to wi16-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-1-fe3b3a5c
  - 评审人 subagent `wi16-reviewer`：Blocker=Phase 0 非合法 phase 节（consumer-ledger 正则）;Major=Baseline 脏文件断言失真（_gen 两文件预存 dirty +73 行再生产物,HEAD 前移 681773a20）、entropy-regression 违反"AI 不得直接 mvn"治理（须 nop-ib 或显式豁免）；Minor=值集字段形态登记、erp 零漂移绑 erp-full-baseline、xdef-spike 键钉死。已全部落实,发回复审。
- dispatch review #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-2-ee4f50b1 to wi16-reviewer
- 2026-12-20：iteration 2，共识 rejected #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-2-ee4f50b1
  - 评审人 subagent `wi16-reviewer`：Phase 4 Exit 引用不存在脚本（erp-full-baseline 在 kms 非 erp）+ 5 处 Phase 0 旧引用残留 + 两项上轮议定未落地（Decision 值集字段形态、xdef-spike 键钉死）。
- dispatch review #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-3-ee4f50b1 to wi16-reviewer
- 2026-12-20：iteration 3，共识 rejected #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-3-ee4f50b1
  - 评审人 subagent `wi16-reviewer`：仅剩两处一行修正——(Decision) 值集字段形态 clause 仍未落地、`- - ` 双 bullet 新引入。
- dispatch review #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-4-ee4f50b1 to wi16-reviewer
- 2026-12-20：iteration 4，共识 pass #review-20261221-2026-12-20-wi16-xdef-enhancement-plan-4-ee4f50b1
  - 评审人 subagent `wi16-reviewer`：A/B 两处核实落地;plan-status 结构性错误为零;五 phase/Baseline/nop-ib 通路/erp 双命令对照/Non-Goals 维持核实;红线提醒（_gen 预存 dirty diff 快照扣除、回归一律 nop-ib）转交执行者。
