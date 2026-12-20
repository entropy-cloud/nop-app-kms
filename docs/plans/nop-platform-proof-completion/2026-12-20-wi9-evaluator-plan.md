---
status: active
mission: nop-platform-proof-completion
work-item: M4-WI9
verify: [evaluator-test, extended-test, failset-eq, regression-cli, report-test, doc-refs, doc-timeliness]
---

# 2026-12-20 WI9 求值器与 extended 层（收窄版）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI9)。
> Owner: `docs/design/fsm-proof-toolchain.md` §6（分层权威）、§5(2)（XLANG-EQ-01…07 语义表）、§8（四态映射）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI9（收窄版：WI16 交付前限 boolean/枚举字面域与 control 层）；验收点 = 守卫完全（含死迁移、首匹配遮蔽两种 finding）、终态吸收（含开边）、may-reachable、`unprovable(nondomain:<var>)` 不冒充 PASS。
- 代码路由：`tools/fsm-lib/evaluator.mjs`(new)、`tools/fsm-check.mjs`（建图改接 normalizeModel + extended 判定接线）、`tools/tests/evaluator.test.mjs`/`extended.test.mjs`(new)、设计权威 §5/§6/§8 口径修订、`docs/logs/2026/12-20.md`。
- 依据报告：WI9-research（守卫完全算法草案、语料 var 域实测、fsm-check 建图缺陷实跑证据）。

## Infrastructure And Config Prereqs

- erp 仓只读（failset-eq 回归 + xdef 抽样）；entropy `_tmp` 试点只读（嵌套建图冒烟，env 门同 WI7）。

## Current Baseline（2026-12-20 实测，研究报告证据带行号）

- **建图缺陷（实跑证实）**：fsm-check 只从 `data.state` 顶层条目收边（fsm-check.mjs:111,132-140,174-178），嵌套复合迁移全部漏收；对 creditcard 试点实跑得 P1 unreachable + P2 deadlocked 假 FAIL——违反 §6"图构造必须经第 4 节归一化"。erp 107 全部嵌套 0，故改接 normalizeModel 对 erp 语料输出应零变化（failset-eq 作回归门）。
- **漏检确认（代码级）**：P2/P1 无守卫概念（graph-proofs.mjs:82-112）；P5 只判"同组全无守卫"（graph-proofs.mjs:171），带守卫组恒 PASS——恒假守卫与首匹配遮蔽均漏检；P1 witness 文本称"守卫按域内任意值处理"却标 approx=exact（口径不一致，graph-proofs.mjs:30,98,101）。
- **语料 var 域实测**：erp 手写 8 var 全为 Java 类类型；试点 var ≤3；**语料中无一处 boolean/枚举字面域**——extended 层对现有真实语料预期全量 `unprovable(nondomain)`（这正是 WI11 的合格输出）。
- **衔接面**：`step(model, stateValue, event, {guardEval})` 守卫必须注入否则抛错（semantics.mjs:253-295）；xlang-expr-parser AST 封闭节点集可直接解释执行；XLANG-EQ 表 fixture 在位（WI8，未实现求值）。
- **语料无 reject/else 语法**（xdef transition 属性面无该通道）：完全性 = 守卫析取全域恒真，或 ignoreUnknownTransition=true 显式吞没（后者记 WARN 不冒充完全）。

## Goals

- **设计权威口径修订（先于实现，同计划交付）**：① §6 补 may-reachable 的 approx=over 口径，control 层 P1 守卫盲区（witness 文本与 approx 一致化）；② §6 钉死白名单方法近似方向：守卫位置方法调用返回值未知 → 该守卫 `nondomain`（保守方向，(b) 布尔域变量化近似不做、留 WI8 差分背书后的后续裁决）；③ §6 补 domain-resolver 契约：WI16 前仅接受显式 `boolean` 声明域（守卫字面量反推不权威，禁用），枚举字面域插槽预留；④ §8 补映射：`unprovable(nondomain:x)` / `unprovable(domain-too-large)` → `NOT-APPLICABLE(reason)`，不计入 pass；⑤ §6 登记 EQ-05 整数回绕位宽为 open（求值器按 JS Number 语义实现，wrap 模拟待 WI8 差分确认位宽后补）。
- `tools/fsm-lib/evaluator.mjs`：AST 解释执行子集（字面量/ident/member/比较统一 xlangEq/逻辑短路返回操作数值/括号/算术含 EQ-04 精确除），逐行通过 XLANG-EQ-01…07（EQ-05 按上述 open 口径）；`evalBool(ast, env)` 与白名单方法 → nondomain 抛出（由 extended 层捕获分型）。
- domain-resolver：从 xdef data var 声明识别显式 boolean 域；其余 var → `nondomain:<var>`；域积上限（超限 → `unprovable(domain-too-large)`）。
- extended 判定（fsm-check 接线，`--extended` 旗标启用）：按 semantics.normalizeModel 建模；逐 (叶子状态, 事件等价类) 域积枚举：`dead-transition`（∀env 无真守卫且无通配迁移；吞没配置下降级 WARN）、`shadowed-transition`（t₂ 存在 env 真但永非首匹配，witness=env）、守卫完全（析取恒真 PASS 或吞没 WARN）、may-reachable（approx=over）、终态吸收含开边；unprovable 分型按 §8 映射输出 NOT-APPLICABLE。
- **建图改接**：fsm-check 图输入改用 normalizeModel edges（P1–P5 在嵌套模型上的输出将变化——erp 107 嵌套 0，failset-eq 必须保持两侧 FAIL 集一致=基线 6 条；_tmp 试点嵌套输出变化登记为预期修正）。

## Non-Goals

- 不做枚举字面域的声明语法（WI16）；不做守卫字面量反推域。
- 不做 ② 层完整差分（跨仓 harness）；EQ-05 wrap 位宽实现留 open。
- 不改 task-check/wf-check；不改 census。
- 真实语料（erp 107 + entropy 2 + 试点）预期全量 `unprovable(nondomain)`，不产生新 FAIL 义务（WI11 逐模型清单另立项）。

## Verification Commands

- `evaluator-test` = `node --test tools/tests/evaluator.test.mjs`（XLANG-EQ-01…07 逐行 + AST 子集单元 + 白名单方法 nondomain 抛出）。
- `extended-test` = `node --test tools/tests/extended.test.mjs`（变异类：恒假守卫漏检→dead-transition finding、先声明永真遮蔽→shadowed-transition、nondomain 冒充 PASS→拒绝、boolean 域析取恒真 PASS 边界对、通配迁移反例、域积超限分型；§9.2 判据=输出可区分）。
- `failset-eq` = `node tools/tests/failset-equality.mjs`（erp 107 建图改接后两侧 FAIL 集仍一致且=基线 6 条——回归门）。
- `regression-cli` = `node --test tools/tests/checker-cli.test.mjs`。
- `report-test` = `node --test tools/tests/report-schema.test.mjs`（NOT-APPLICABLE 分型映射不破坏 §8 恒等式）。
- `doc-refs` / `doc-timeliness` = `node tools/check-doc-references.mjs` / `node tools/check-doc-timeliness.mjs`。

## Phase 1 — 设计权威口径修订

Targets: `docs/design/fsm-proof-toolchain.md`

- [ ] (Fix) §6：may-reachable approx=over；control P1 守卫盲区 witness/approx 一致化；白名单方法 nondomain 方向钉死；domain-resolver 契约（显式 boolean only、WI16 插槽）；EQ-05 open 登记（指称用"§5(2) 整数溢出行"等描述性方式,**不重复字面行 id XLANG-EQ-05**,避免触发 WI8 fixture 逐 id 恰好一次守卫）;unprovable→NOT-APPLICABLE 映射（§8 同步一行）。
- [ ] Exit: `doc-refs`、`doc-timeliness` 过;`node --test tools/tests/xlang-semantics-table.test.mjs` 过（WI8 守卫不红的门）。

## Phase 2 — evaluator.mjs 与 XLANG 表通过

Targets: `tools/fsm-lib/evaluator.mjs`(new), `tools/tests/evaluator.test.mjs`(new)

- [ ] (Add) evaluator：AST 解释执行（封闭节点集 switch）、xlangEq、短路返回操作数值、EQ-04 精确除、EQ-05 按 JS Number（open 登记,不实现回绕）;白名单方法调用 → 抛 `NondomainError(method)`。注意:EQ-02 的 `1L` 后缀与 `BigDecimal(...)` 超出现解析器词法——该行在 evaluator.test 按**值/AST 层**断言(直接构造 AST 或以等价数值表达式),不改 xlang-expr-parser;EQ-05 行的断言形态 = "已登记 open 的已知偏差"显式标注(标记 skip + 引用 §6 open 登记),不伪装通过钉死行。
- [ ] (Proof) evaluator.test：XLANG-EQ-01…07 逐行断言（复用/引用 WI8 fixture 行 id;EQ-02/EQ-05 按上述形态）+ 子集单元 + NondomainError。
- [ ] Exit: `evaluator-test` 全过。

## Phase 3 — fsm-check 建图改接 + extended 判定

Targets: `tools/fsm-check.mjs`, `tools/fsm-lib/evaluator.mjs`, `tools/tests/extended.test.mjs`(new), `tools/tests/checker-cli.test.mjs`(扩展)

- [ ] (Fix) fsm-check 建图改接 `semantics.normalizeModel`（P1–P5 输入经归一化；erp 语料输出零变化由 failset-eq 背书；checker-cli 增嵌套 fixture 用例）。
- [ ] (Add) extended 判定（`--extended`）：domain-resolver（显式 boolean only）+ 域积枚举 + dead-transition/shadowed-transition/守卫完全(析取恒真或吞没 WARN)/may-reachable(over)/终态吸收含开边 + unprovable→NOT-APPLICABLE 分型。
- [ ] (Proof) extended.test 变异类五组 + 域积上限；checker-cli 嵌套建图用例。
- [ ] Exit: `extended-test`、`failset-eq`（=基线 6 条）、`regression-cli`、`report-test` 全过；_tmp 试点冒烟（env 门）登记嵌套输出修正。

## Phase 4 — 文档收口

Targets: `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-20.md`

- [ ] (Add) 设计权威 §3 evaluator.mjs 行补实现状态句；§6 声明口径按新能力更新（extended 收窄版已落地）。
- [ ] (Add) 日志 WI9 条目（实现面、变异类结果、erp 回归零变化证据、试点嵌套修正、EQ-05 open）。
- [ ] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

（待审计后填写）

## Deferred But Adjudicated

- 白名单方法布尔域变量化近似（研究方向 (b)）：需 WI8 差分背书近似方向，本轮保守取 (a) nondomain。
- EQ-05 整数回绕位宽：求值器按 JS Number 语义，wrap 模拟待差分确认。
- 枚举字面域语法：WI16 xdef 增强（plan-first，entropy 受保护区）。
- 真实语料逐模型可判定清单：WI11。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi9-evaluator-plan-1-5e990bd9 to wi9-reviewer
- 2026-12-20：iteration 1，共识 accepted #review-20261221-2026-12-20-wi9-evaluator-plan-1-5e990bd9
  - 评审人 subagent `wi9-reviewer`：两关键主张代码级证实（顶层建图、P5 带守卫组恒 PASS）+ 嵌套假 FAIL 实跑复现；五项口径修订全部属合法先改本文；**建图改接不分叉裁决（机械实扫 erp 107 嵌套 0/onDone 0/always 0,平展模型边集恒等,failset-eq 零变化门充分,WI4 基线不漂移）**；七键现状基线全绿。回填 A（Phase 1 避免 XLANG-EQ-05 字面 id 重复 + Exit 加 WI8 守卫门）、B（EQ-02 值/AST 层断言、EQ-05 显式已知偏差形态）后转 active。
