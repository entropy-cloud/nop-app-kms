---
status: active
mission: nop-platform-proof-completion
work-item: M3-WI8
verify: [table-test, doc-refs, doc-timeliness]
---

# 2026-12-20 WI8 三层差分验收登记（kms 侧）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI8)。
> Owner: `docs/design/fsm-proof-toolchain.md` §5（三层差分权威）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI8——"Java 侧 harness 归 nop-entropy（nop-fsm test scope）与 nop-app-erp，本 WI 在 kms 登记依赖与结论指针（跨仓协调）"。本计划交付 = kms 侧登记面 + ② 层语义表钉死的机械化确认；①③ 层的 harness 实现归各仓，kms 只登记依赖、判据与结论指针格式。
- 代码路由：`docs/design/fsm-proof-toolchain.md`（§5 登记）、`tools/tests/xlang-semantics-table.test.mjs`(new)、`docs/logs/2026/12-20.md`。

## Infrastructure And Config Prereqs

- 无跨仓写入；entropy/erp 只读引用（census/语义模型研究已核的源码路径作为登记依据）。

## Current Baseline（2026-12-20 实测）

- §5 三层已定义但未登记 harness 归属/判据/指针格式；语料口径写"试点 3"与 WI6 census 实测（_tmp 试点 2 个 .fsm.xml + 1 个非 .fsm 形态文件）不一致。
- §5(2) 求值语义差分表（xlangEq/真值/除法/溢出/短路返回操作数）已在设计权威成文，但无机械化"钉死"确认（表内容与实现面之间的同步无 guard）。
- WI7 semantics.mjs 已交付（六类封闭集），为 ③ 层 JS 预测面就绪；WI9 求值器未交付（② 层完整差分要等求值器，本 WI 只钉表）。

## Goals

- 设计权威 §5 增"差分验收登记"小节（现行时态）：三层各自 {harness 归属仓与 test scope 位置、语料口径、验收判据、结论指针格式（`docs/logs/<date>.md` 条目 + 指针路径）、状态枚举 `registered | harness-pending | differential-green | differential-divergent`};初始状态登记：①③ 各一条 = `harness-pending`;② 拆两条目 =「语义表钉死」`registered`（evidence 指向 `tools/tests/xlang-semantics-table.test.mjs`）与「② 完整差分」`harness-pending`（待各仓 harness 与 WI9 求值器就绪）。`pinned` 不是登记状态——不使用。
- 语料口径对齐 census：装载一致性语料 = erp 107 + entropy 跟踪面 2 + _tmp 试点 2（.fsm.xml 口径,第 3 文件形态偏差登记）;登记小节显式写明 roadmap WI8 "试点 3" = 2 个可装载 .fsm.xml + 1 个形态偏差文件（不产生第 3 个装载语料）。
- 语义表钉死机械化：`tools/tests/xlang-semantics-table.test.mjs` 将 §5(2) 表逐行编码为 fixture 常量并断言（fixture 与设计文档表格行一一对应;后续 WI9 求值器实现必须过该表），实现"表 = 权威"的机械 guard。
- 日志登记：WI8 条目（三层登记状态、跨仓依赖指针——entropy nop-fsm test scope / erp state-machine-proof-check.md、census 语料对齐说明）。

## Non-Goals

- 不实现任何 Java harness、不在 entropy/erp 仓写文件（跨仓协调的结论指针由各仓后续回填）。
- 不实现求值器（WI9）;本计划的 table-test 只钉表，不做求值。
- 不改 semantics.mjs / census.mjs（WI7/WI6 交付面冻结）。

## Verification Commands

- `table-test` = `node --test tools/tests/xlang-semantics-table.test.mjs`。
- `doc-refs` = `node tools/check-doc-references.mjs`。
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`。

## Phase 1 — §5 登记小节与语料对齐

Targets: `docs/design/fsm-proof-toolchain.md`

- [x] (Add) §5 末增"差分验收登记"小节：三层归属/判据/指针格式/状态枚举封闭集;①③ = harness-pending（entropy nop-fsm test scope 路径、erp 侧衔接 WI12 的指针占位）;② 拆两条目 =「语义表钉死」registered（evidence=table-test）+「② 完整差分」harness-pending;语料口径对齐 census（试点 2+形态偏差）。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Phase 2 — 语义表钉死测试

Targets: `tools/tests/xlang-semantics-table.test.mjs`(new), `docs/logs/2026/12-20.md`

- [x] (Add) Phase 1 改写 §5(2) 时为每行语义分配稳定行 id（`XLANG-EQ-01`…`XLANG-EQ-07`）。(Add) table-test：§5(2) 语义逐行 fixture（`"1" == 1`→false、`1 == 1L == 1.0 == BigDecimal("1.00")`→true、`0 == false`→true、`1/2`→0.5、整数溢出回绕、`&&`/`||` 返回操作数值、`==`/`===` 同走 xlangEq）,每行携带对应行 id 常量;测试对设计文档做**逐 id 存在性检查**（每个 id 恰好出现一次,grep 式;不解析表结构）——选定方案 a,不采用行数常量方案。
- [x] (Add) 日志 WI8 条目（三层登记状态、指针、table-test 说明）。
- [x] Exit: `table-test`、`doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi8-executor
- 执行说明：独立执行者会话，2026-12-20，worktree nop-app-kms-nop-platform-proof-completion（仅 kms 侧）。

## Verification

实跑（worktree nop-app-kms-nop-platform-proof-completion，2026-12-20）：

- `table-test` = `node --test tools/tests/xlang-semantics-table.test.mjs` — exit 0（4/4 pass：行 id 封闭集、逐行绑定非空、设计权威逐 id 存在性恰好一次、fixture 表达式/预期值与承载行共存）。
- `doc-refs` = `node tools/check-doc-references.mjs` — exit 0（81 active docs；local 527 / external 22 / example 98 / source 1）。
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs` — exit 0（69 docs）。

过程修正（不改变口径）：① 设计文档 ③ 行 owner 指针初写为带 `docs/architecture/` 前缀路径，被 doc-refs 按 kms 本地路径解析判缺——改为仓限定写法 `nop-app-erp 仓 state-machine-proof-check.md`（与 roadmap 同式），doc-refs 转绿；② table-test 逐行绑定断言对承载行做去反引号归一（EQ-07 预期值含代码 span）后通过。无其他偏差。

- payload 00c1dc13a152bf94808c20c2b3b8978a386d7f39e0d4e976370e50b711beaef8 base=b37e9f4695b4c9eecf494b9287dc166d77ad47e2 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi8-differential-registry-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/tests/xlang-semantics-table.test.mjs"]
- pass table-test 20261221-wi8-1 exit=0 payload=00c1dc13a152bf94808c20c2b3b8978a386d7f39e0d4e976370e50b711beaef8
- pass doc-refs 20261221-wi8-2 exit=0 payload=00c1dc13a152bf94808c20c2b3b8978a386d7f39e0d4e976370e50b711beaef8
- pass doc-timeliness 20261221-wi8-3 exit=0 payload=00c1dc13a152bf94808c20c2b3b8978a386d7f39e0d4e976370e50b711beaef8

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi8-differential-registry-plan-1-d94e6b20 to wi8-auditor
- accepted #audit-20261221-2026-12-20-wi8-differential-registry-plan-1-d94e6b20 payload=00c1dc13a152bf94808c20c2b3b8978a386d7f39e0d4e976370e50b711beaef8 ownership=whole-files
  - 审计者 subagent `wi8-auditor`：5 路径恰为 diff 面、roadmap 仅勾选数字未动；§5(2) 七行 id 化语义零漂移、登记小节四条目/封闭集/转移纪律在文、试点 3 映射行在文；table-test 存在性检查恰一次、无求值器越界；复跑三键全 exit 0；payload 复算一致。备注（已处理）：Phase 1 checkbox 残留 "pinned" 旧表述已订正为 registered/harness-pending 口径。


## Deferred But Adjudicated

- ①③ 层 harness 的实现与差分执行：归 nop-entropy（nop-fsm test scope）与 nop-app-erp 各仓 roadmap/计划;kms 侧以 §5 登记状态枚举跟踪,结论指针由跨仓条目回填。② 层完整差分待各仓 harness 交付且 WI9 求值器就绪后执行,结论指针回填 §5;WI9 按 roadmap 已限定"WI16 交付前限 boolean/枚举字面域与 control 层",不依赖 ② 差分执行结果,不受阻塞。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi8-differential-registry-plan-1-4a6a7b5b to wi8-reviewer
- 2026-12-20：iteration 1，共识 accepted #review-20261221-2026-12-20-wi8-differential-registry-plan-1-4a6a7b5b
  - 评审人 subagent `wi8-reviewer`：裁决"登记面完整 + ② 表钉死 + 跨仓指针就位 = WI8 验收充分条件,WI9 依赖不空转（其真实依赖 = 钉死的 §5(2) 语义表 + 登记面）";B1（pinned 不在封闭集 → ② 拆两条目）、B2（状态转移纪律:无指针不改状态）、B3（table-test 改行 id 存在性 grep,方案 a 写死）全部落实;建议项（roadmap 试点 3 口径映射行、Deferred 措辞改"待各仓 harness + WI9 求值器"）已落实。
