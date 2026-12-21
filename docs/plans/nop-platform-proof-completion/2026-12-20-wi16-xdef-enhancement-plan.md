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

> **裁决（2026-12-21 实证，executor 登记）**：var 值集机制选 **csv-set 显式属性**（`<var valueSet="csv-set">`），否决 std-domain enum 透传改写 type——enum 域选项集在 xdef 层静态钉死，无法表达逐实例（逐模型文件）的选项集。装载后模型数据值集字段形态（kms resolveDomains 消费契约）：Java 侧 `StateMachineVarModel.getValueSet(): java.util.Set<String>`（LinkedHashSet，csv 逗号切分）；本仓 xdsl-loader 侧 `string[]`。

- [x] (Proof) `_gen` 再生通路实证（不改源码先空跑/幂等跑一次,登记命令与产物差异）。
- [x] (Decision) var 值集机制最小实例实跑裁决（xdef 临时副本 + 最小 fsm.xml 装载,enum 透传 vs 自校验二选一,证据入 plan）;裁决须同时登记**所选机制在装载后模型数据上的值集字段形态**（字段名/形态 = kms resolveDomains 的消费契约输入,Phase 5 按此实现）。
- [x] Exit: 两项证据登记;裁决写入 Phase 1 前置说明。

## Phase 2 — entropy xdef 修订与回归

Targets: entropy `state-machine.xdef`, `_gen` 4 类（再生）, entropy 回归三模块, entropy 设计文档（plan 内 Current Baseline/Goals 已含,或独立 design 段）

- [x] (Add) `<var>` 值集能力（按 Phase 1 裁决机制）+ 注释;`after` 语义钉死注释（声明层语义:时间迁移意图,运行时不实现,检查器标 unsupported——与 kms §10 互引）;`ignoreUnknownTransition` 权威语义注释（吞没 vs 异常,与 kms §6 互引）;invariant meta 约定登记（注释或 entropy 文档）。
- [x] (Proof) `_gen` 再生（先扣除预存 dirty 基线）;回归三模块经 nop-ib 全绿。
- [x] Exit: `entropy-regression` 过。

## Phase 3 — entropy 对等计划闭环

Targets: entropy `ai-dev/plans/372-...md`

- [x] (Add) entropy 侧计划按其 guide 完整闭环（checkbox/Status/Closure 独立 audit 证据/checklist --strict exit 0）。
- [x] Exit: `entropy-regression`（checklist 部分）过。

## Phase 4 — erp XDEF_TEXT 同步

Targets: erp `tools/check-state-machine-proofs.mjs`(XDEF_TEXT 常量)

- [x] (Fix) erp `/Volumes/data2/app/nop-app-erp/tools/check-state-machine-proofs.mjs` XDEF_TEXT 手工同步为新版 xdef（转义副本;头注"一致性未核"说明同步更新）;含新值集属性的实例冒烟（WARN 保留、装载成功）。
- [x] Exit: 冒烟证据登记;erp 侧零漂移对照 = `npm run check:state-machine-proofs` 输出 failed=64（同源机械基线）;kms 侧 = `node tools/tests/erp-full-baseline.mjs`（执行于 kms 仓库根,期望同源 failed=64）。

## Phase 5 — kms 消费启用与收口

Targets: kms `tools/fsm-lib/evaluator.mjs`, `tools/tests/evaluator.test.mjs`/`extended.test.mjs`, `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-20.md`

- [x] (Add) resolveDomains 启用显式值集域（读 var 值集声明 → 域内枚举;§6 契约插槽兑现）;测试扩用例。
- [x] (Add) 设计权威 §6 契约启用登记 + after 语义钉死节 + ignoreUnknownTransition 互引确认;日志 WI16 条目（跨仓义务/指纹/回归结果）。
- [x] Exit: `resolver-test`、`doc-refs`、`doc-timeliness` 全过。

## Execution

- Executor: wi16-executor
- 执行日期 2026-12-21，三仓改动留工作区，无 git 操作。Phase 1 裁决见上；偏差与回归口径见 `## Verification`。

## Verification

（以下全部实跑，2026-12-21，executor: wi16-executor）

**xdef-spike**（/tmp/wi16-spike，产物不入仓；命令行原文）：

1. `_gen` 再生通路（实证 via nop-ib classpath 导出 + CodeGenTask，与 nop-ib.tasks.json codegen hook 同执行体）：
   - `~/nop-ib/bin/ib-run --dir /Volumes/data2/app/nop-entropy classpath --module nop-utils/nop-fsm --scope test --format argfile --out _tmp/nop-ib/wi16-fsm-test-cp.argfile --json` → exit 0
   - `cd nop-utils/nop-fsm && java -cp "<argfile 展开>:<repo>/nop-kernel/nop-codegen/target/classes" io.nop.codegen.task.CodeGenTask . precompile` → **exit 0**；产物 diff = 4 个 `_gen` 文件 +142/−14，预存 dirty 基线（`/tmp/wi16-spike/baseline-dirty-nop-fsm.diff`，+73 行现行再生产物）逐字包含于再生产物中，扣除后增量 = valueSet 字段/注释 + after/ignoreUnknownTransition/invariant 注释产物，无未知漂移。
2. 值集机制最小实例装载裁决（Java 真 xdef 装载探针 `/tmp/wi16-spike/FsmLoadProbe.java`，探针经 `javac -cp <同上 classpath> -d /tmp/wi16-spike/fsm-classes` 编译 fsm model 包）：
   - `java -cp "<classpath>:/tmp/wi16-spike/fsm-classes" FsmLoadProbe file:/tmp/wi16-spike/min-fsm.xml file:/tmp/wi16-spike/vfs/nop/schema/biz/spike.xdef` → **exit 0**，输出 `LOAD OK: io.nop.fsm.model.StateMachineModel`；`getValueSet = [true, false]`（LinkedHashSet）/ `getValueSet = [a, b, c]`——**Set<String> 字段形态实证**（即 Phase 1 裁决登记的形态）。

**entropy-regression**（一律 nop-ib 通路；起始 HEAD 681773a20）：

- `~/nop-ib/bin/ib-run --dir /Volumes/data2/app/nop-entropy test -pl nop-fsm --json` → **exit 0**（job-mxv73wn0-518：`{"module":"nop-fsm","kind":"junit-fork","run":12,"failed":0,"errors":0,"skipped":0}`，编译含再生后 `_gen`）
- `... test -pl nop-record-netty --json` → **exit 0**（job-mxv73wn0-519：编译绿；`run=0`——该模块唯一测试类 `TestModelBasedTcpServer` 类级 `@Disabled`（上游现状），无 runnable 测试，如实登记）
- `... test -pl nop-xlang --json` → **exit 0**（job-mxv73wn0-520：`{"module":"nop-xlang","kind":"cached-up-to-date","cached":true,"run":890,"failed":0,"errors":0,"skipped":1}`——指纹未变自上次全量绿，890 run 0 fail）
- `node ai-dev/tools/check-plan-checklist.mjs ai-dev/plans/372-wi16-state-machine-xdef-enhancement.md --strict` → **exit 0**（Passed: 1, Failed: 0）
- 偏差登记：① 首次合并提交 `test -pl nop-fsm nop-record-netty nop-xlang`（job-452）多模块参数被误解析（选中 nop-biz/nop-code-service，run=0，exit 0 假绿面）——已作废并改为逐模块 `-pl` 三提交（518/519/520），该误用模式登记为 nop-ib 使用面注意点；② 过程中两次环境性红（均与本 WI 改动无关）：job-448 下游 nop-xlang-java/truffle 测试因 ~/.m2 陈旧 `nop-xlang-2.0.0-SNAPSHOT-tests.jar` 与源码树 `_delta/default/base/config.beans.xml` 撞 `duplicate-vfs-resource`；job-471/472/473 因并发 observability 工作流半成品（`TraceScope` 未落 nop-api-core）上游编译红——该文件落地后重试即绿。预存 dirty 扣除快照：`/tmp/wi16-spike/baseline-dirty-nop-fsm.diff`。

**resolver-test**（kms worktree）：

- `node --test tools/tests/evaluator.test.mjs` → **exit 0**（tests 13：pass 12 + skipped 1〔EQ-05 open 登记，计划钉死形态〕；fail 0；新增 WI16 值集域用例：resolveDomains valueSet→有限枚举域/空集不构成域/csv 串形态）
- `node --test tools/tests/extended.test.mjs` → **exit 0**（tests 20 pass 20 fail 0；新增：显式 valueSet 由全量 NOT-APPLICABLE(nondomain) 切换为 E1 PASS + 守卫不完全在值集枚举下显形 FAIL）
- 注：evaluator.test 输出尾部 node:test runner 会为 skip 用例打印 `✖ failing tests` 块但 `fail 0` 且 exit 0——HEAD 基线同样复现（runner 显示怪癖，非本 WI 引入）。

**Phase 4 对照**（erp 零漂移）：

- `cd /Volumes/data2/app/nop-app-erp && npm run check:state-machine-proofs` → 输出 `models=107 failed=64`（同源机械基线，零漂移）
- `node tools/tests/erp-full-baseline.mjs`（kms 仓根）→ **exit 0**（`raw exit=1 models=107 failed=64 baseline=64，FAIL 集与 fixture 逐条命中`）
- 冒烟：`node /tmp/wi16-spike/erp-wi16-smoke.mjs`（含 `valueSet="a,b,c"` 新属性实例经 erp XDEF_TEXT 装载）→ **exit 0**，`errors: 0`，`var 装载形态 {"status":{"valueSet":["a","b","c"],...}}`，WARN 通道保留（unknown child element kept loosely 照常输出）。

**doc-refs / doc-timeliness**（kms 现行两脚本）：

- `node tools/check-doc-references.mjs` → **exit 0**（81 active docs）
- `node tools/check-doc-timeliness.mjs` → **exit 0**（69 docs）


- payload 186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095 base=d40ceefa964799115cb3eac90971bf90f455e193 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi16-xdef-enhancement-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/fsm-lib/evaluator.mjs","tools/tests/evaluator.test.mjs","tools/tests/extended.test.mjs"]
- pass xdef-spike 20261221-wi16-1 exit=0 payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095
- pass entropy-regression 20261221-wi16-2 exit=0 payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095
- pass resolver-test 20261221-wi16-3 exit=0 payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095
- pass doc-refs 20261221-wi16-4 exit=0 payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095
- pass doc-timeliness 20261221-wi16-5 exit=0 payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi16-xdef-enhancement-plan-1-ce43a03d to wi16-auditor
- accepted #audit-20261221-2026-12-20-wi16-xdef-enhancement-plan-1-ce43a03d payload=186103443db649568fb4437ea6ba3589b4dc92789dec86e120f28e2ae39a1095 ownership=whole-files
  - 审计者 subagent `wi16-auditor`：kms 7 路径 whole-file、roadmap 仅勾选、核心面零改动；resolveDomains 值集两形态/空集不冒充核验，测试反事实与显形用例真实；entropy xdef diff 恰为 valueSet+四处注释，_gen 增量经预存 dirty 基线程序化扣除无未知漂移；372 计划 --strict exit 0、Status=active 不冒充 completed 如实；erp XDEF_TEXT 逐字一致（缺尾换行 1 字节，非阻断）、failed=64 零漂移、valueSet 冒烟复跑 exit 0；payload 复算一致。非阻断观察：XDEF_TEXT 尾换行、after 注释不入 _gen javadoc（登记随下次同步收口）。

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
