---
status: active
mission: nop-platform-proof-completion
work-item: M3-WI7
verify: [semantics-test, regression-selftest, regression-cli, doc-refs, doc-timeliness]
---

# 2026-12-20 WI7 运行时语义模型（tools/fsm-lib/semantics.mjs）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI7)。
> Owner: `docs/design/fsm-proof-toolchain.md` §4（九条事实权威）、§3、§9.2（变异类验收纪律）。
> Skill: none。

## Task Route

- 需求/权威：§4 九条运行时事实（每条已有 nop-fsm 源码行号依据，见 Draft Review 引用的研究报告）；验收 = §9.2 变异类单元故障注入（本 WI 不做跨仓 Java 差分——那是 WI8）。
- 代码路由：`tools/fsm-lib/semantics.mjs`(new)、`tools/tests/semantics.test.mjs`(new)、`docs/design/fsm-proof-toolchain.md`(§1/§3/§5 口径澄清)、`docs/logs/2026/12-20.md`。
- 运行时权威源：`nop-entropy/nop-utils/nop-fsm/src/main/java/io/nop/fsm/`（StateMachine.java 250 行、StateMachineModel.init、StringHelper.matchSimplePattern）。

## Infrastructure And Config Prereqs

- entropy 仓只读：`/Volumes/data2/app/nop-entropy`（研究用源码路径；实现不依赖该仓）。
- 嵌套语料件：唯一真实复合状态模型为 entropy `_tmp/creditcard-statemachine/creditcard-lifecycle.validated.fsm.xml`（未纳管 scratch）；本计划**不复制该文件入仓**，以合成 fixture 覆盖嵌套变异类；该试点仅作可选冒烟（env `ENTROPY_TMP_DIR` 指定时跑，不进门、缺席跳过）。

## Current Baseline（2026-12-20 实测，研究报告证据带源码行号）

- §4 九条事实源码依据全部落实：首匹配（StateMachine L193-206 声明序）；事件等价类（StringHelper L2150-2168：`*`/`**` 全匹配、`*x*`/`*x`/`x*`、其余字面，无 event 的迁移=通配）；无冒泡（transit L111-118 只遍历当前叶子 transitions）；跨容器 target 在**发起方的父容器**内解析（moveToNext L233-235 + requireState L172-177，`undefined-state`）；in=/internal 运行时零求值（grep 0 命中）；guard-error 在 try/catch（L139-172 只包 invoke/onExit/actions）之外直接上抛（事实 6）；onDone/onError 在终态叶子的**父容器**解析、复合 onDone 被忽略（moveToNext L239-243 + enterState L208-231 下降 initial）；ignoreUnknownTransition 吞没 vs `no-transition-for-event`（L123-129）；stateValue 缺省= StateId 按 stateValueType（缺省 STRING）转换后查重（StateMachineModel L39-82，`duplicate-state-value`）。
- Delta 代码事实（与设计权威 §1 现表述有出入）：**文件级 first-hit 替换**（tenant → _delta/{layer} 声明序 → base，DeltaResourceStore L125-150），非文件叠加；节点级合并仅在 `x:extends` 时走 XDslExtender/DeltaMerger（unique-attr 对齐 + x:override 封闭操作符，`xdef:final` 禁覆盖）。现语料 0 个 fsm delta（WI6）。
- 运行时不展开复合状态：stateValue 只落叶子；语义模型的"展开"是建模面（扁平 fullStateId 图），非运行时行为复刻。
- 可复用构件：`xdsl-loader.loadXdsl`（data.state 递归唯一键索引，天然支持嵌套形态）、`graph-proofs`（judgments 四态）、`report.mjs`（makeCheck/buildReport）。
- 语料嵌套面：erp 107 全部嵌套 0；entropy 跟踪面 2 个嵌套 0；仅上述 _tmp 试点含 10 个嵌套 state。

## Goals

- `normalizeModel(loadXdslResult)`：按 §4 归一化——叶子/复合节点（fullStateId `a/b/c` 键）、stateValue 缺省转换与查重（duplicate → finding）、复合迁移 target 落自身子容器 → `dead(composite-transition-invisible)` finding、initial 下降边、统一边模型 `{from, container, event, guard?, target, kind: 'sibling'|'onDone'|'onError'|'dead'}`。
- `step(model, stateValue, event, opts)`：结果类封闭枚举（六类）`{kind: 'transition'|'ignored'|'guard-error'|'error:no-transition-for-event'|'error:undefined-state'|'error:unknown-state-value', from, to?, transitionId?}`——首匹配声明序、事件等价类通配、无匹配按 ignoreUnknownTransition 吞没/报 ignored-vs-error、守卫异常独立 `guard-error`（opts.guardEval 注入）、跨容器 target 报 `error:undefined-state`。
- `always` 事件 → `unsupported('always-semantics-unconfirmed')` 登记，不参与判定（不 PASS）。
- `mergeDelta({tenant, layers, base})`：文件级 first-hit 选层 + `x:extends` 单层节点合并（unique-attr 对齐 + x:override 封闭操作符子集 MERGE/REPLACE/REMOVE/APPEND/PREPEND/MERGE_REPLACE；其余操作符（含 MERGE_SUPER/BOUNDED_MERGE）→ 抛 `unimplemented-override`，不静默）；`xdef:final` 节点覆盖 → finding。
- 设计权威口径澄清（先于实现，同计划交付）：§1 Delta 表述改为代码事实（first-hit 文件替换 + x:extends 节点合并）；§3 semantics.mjs 行为接口登记；§5(2) 事件字符串驱动说明（messageTypeProp 映射不做，report 注明）。

## Non-Goals

- 不做 Java harness / 执行一致性差分（WI8 跨仓）；不做求值器（WI9，guardEval 由测试注入）。
- 不改 fsm-check/task-check/wf-check 判定逻辑（本 WI 只新增模块与其测试；fsm-check 改用 semantics.mjs 归一化属后续 WI 接线面）。
- 不复制 entropy `_tmp` 试点文件入仓；不 vendor state-machine.xdef（xdef 仅有 build 产物无 src 源——登记为 Deferred 裁决，fixtures 内嵌最小 xdef 文本并注明来源）。

## Verification Commands

- `semantics-test` = `node --test tools/tests/semantics.test.mjs`（九条事实 × 变异注入：每条事实的正例 + 注入变异后必 FAIL；嵌套合成 fixture；mergeDelta 选层/override 封闭集/final 覆盖；step 结果类封闭枚举全覆盖）。
- `regression-selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`（既有面不回归）。
- `regression-cli` = `node --test tools/tests/checker-cli.test.mjs`。
- `doc-refs` = `node tools/check-doc-references.mjs`；`doc-timeliness` = `node tools/check-doc-timeliness.mjs`。
- 冒烟（不进门，结果记录）：`ENTROPY_TMP_DIR=/Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine node --test tools/tests/semantics.test.mjs`（试点模型 normalize 零 crash、嵌套展开叶子数>顶层 state 数）。

## Phase 1 — normalizeModel 与 step

Targets: `tools/fsm-lib/semantics.mjs`(new), `tools/tests/semantics.test.mjs`(new)

- [ ] (Add) normalizeModel：fullStateId 扁平化（叶子/复合）、stateValue 缺省= StateId 按 stateValueType 转换（StdDataType STRING 缺省）+ 查重 finding、复合迁移 target∈自身子容器 → dead finding、边模型统一、unsupported(always) 登记。
- [ ] (Add) step：封闭结果类五枚举；首匹配（声明序 + 事件等价类 + 无 event 迁移=通配）；guardEval 注入（异常 → guard-error，真值判定按 §5(2) JS 式真值——本 WI 只传递布尔结果，不求值表达式）；无匹配 → ignoreUnknownTransition=true 时 `ignored`，否则 `error:no-transition-for-event`（第六类，源码 L123-129 依据）；实现与测试共用此封闭集。
- [ ] (Proof) semantics.test：九条事实逐条"正例 + 变异必 FAIL"——FAIL 判据 = step/normalizeModel 对变异前后输出可区分（finding/error 类不同；semantics 是库不是判定器，不使用 verdict 四态）（§9.2：恒假守卫、先声明永真守卫遮蔽、嵌套状态、悬空引用、重复 stateValue、跨容器 target、onDone 自指/兄弟容器、通配等价类、吞没配置）；合成嵌套 fixture（≥3 层复合 + initial 下降 + 叶子 final onDone）。
- [ ] Exit: `semantics-test` 全过。

## Phase 2 — mergeDelta 与设计权威澄清

Targets: `tools/fsm-lib/semantics.mjs`, `tools/tests/semantics.test.mjs`, `docs/design/fsm-proof-toolchain.md`

- [ ] (Add) mergeDelta：first-hit 选层（tenant → layers 声明序 → base）；`x:extends` 单层合并（unique-attr 对齐、override 封闭子集、未知操作符抛 `unimplemented-override`、xdef:final 覆盖 → finding）。
- [ ] (Fix) 设计权威：§1 Delta 表述改为代码事实（first-hit + x:extends，引 DeltaResourceStore/DeltaMerger 依据）；§3 登记 semantics.mjs 接口（normalizeModel/step/mergeDelta 签名与结果类封闭集）；§5(2) 补事件字符串驱动说明；§4 事实 2 表述按 StringHelper.matchSimplePattern 代码纠正（空字符串事件字面匹配 `*` 模式与同字面迁移，非"匹配一切"；迁移无 event 属性才是通配）。
- [ ] (Proof) mergeDelta 测试：选层优先序、单层合并 id 对齐、未知 override 拒绝、final 覆盖 finding、无 delta 时输出=base。
- [ ] Exit: `semantics-test` 全过；`doc-refs`/`doc-timeliness` 过。

## Phase 3 — 冒烟与收口

Targets: `docs/logs/2026/12-20.md`

- [ ] (Proof) 冒烟（记录不进门）：ENTROPY_TMP_DIR 指定时试点模型 normalize 零 crash、叶子数>顶层 state 数；缺席时测试跳过并输出 skip 记号。
- [ ] (Add) 日志 WI7 条目（实现面、九条事实落点摘要、冒烟结果、xdef 无 src 源 Deferred 登记）。
- [ ] Exit: 全部 verify 键过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

（待审计后填写）

## Deferred But Adjudicated

- action/invoke 失败 → 状态级 handleError/onError 回退路径（doTransit catch L151-165）不建模：§4 九条未覆盖该路径，语义模型不产出对应结果类；WI8 差分如遇该路径按本条豁免登记（必要时另立裁决扩充封闭集）。

- state-machine.xdef 仅存在 build 产物（nop-xdefs/target/classes，由 gen-fsm-xdsl.xgen 生成），无 src 源：本计划 fixtures 内嵌最小 xdef 文本并注明来源；是否 vendor 完整 xdef 入仓留 WI8 前裁决（差分两侧需同一 xdef 权威）。
- message 对象 → 事件名派生（getEvent/messageTypeProp）不做：语义模型与差分按字符串事件驱动。
- fsm-check 接线 semantics.mjs 归一化（替换现 flat 读法）：属后续 WI 接线面，不在本计划。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi7-semantics-plan-1-62fe4cdb to wi7-reviewer
- 2026-12-20：iteration 1，共识 accepted #review-20261221-2026-12-20-wi7-semantics-plan-1-62fe4cdb
  - 评审人 subagent `wi7-reviewer`：源码抽查 4/4 与 Baseline 一致；Delta 代码事实核实（first-hit + override 封闭集 + xdef:final）；封闭集第 6 类对齐 WI8 差分三元组；四项边界裁决成立。4 处段落级修改（Goals 补第 6 类、删 Phase 1 草稿痕、Deferred 登记 action 失败路径豁免、mergeDelta 无 defNode 缺省钉死）与非阻塞建议（变异 FAIL 判据定义、exact 命令、§4 事实 2 纠正）已全部落实。
