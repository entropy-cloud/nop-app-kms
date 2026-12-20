---
status: active
mission: nop-platform-proof-completion
work-item: M4-WI11
verify: [inventory-test, failset-eq, doc-refs, doc-timeliness]
---

# 2026-12-20 WI11 真实语料验收（逐模型判定清单）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI11)。
> Owner: `docs/design/fsm-proof-toolchain.md` §6（分层判定口径）与 §8（四态）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI11——"真实语料验收：nop-app-erp 4 个手写模型（现 3/4 通过 fsm-check，sal-approval invoke 非白名单 FAIL）+ 3 个试点模型逐个列出可判定 / `unprovable(nondomain)` / 空检查清单与计数入 plan；仅合成 fixture 不算通过"。语料口径按 WI6/WI8 登记修正：试点 = _tmp 2 个 .fsm.xml（第 3 文件为形态偏差，不装载）。
- 代码路由：`tools/tests/corpus-inventory.test.mjs`(new，清单机械 guard)、`docs/logs/2026/12-20.md`、计划 Verification（清单与计数入 plan）。

## Infrastructure And Config Prereqs

- erp 仓只读：4 手写模型 `/Volumes/data2/app/nop-app-erp/state-machines/{ct-contract,fin-voucher,inv-move,sal-approval}.fsm.xml`；xdef 来源钉死为**与 failset-equality 相同的 XDEF_TEXT 物化机制**（从 erp 单体正则提取到 mktemp;不使用 erp `_dump` 副本,两源内容不同,口径必须唯一）。
- entropy `_tmp` 试点只读：`/Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine/{approval-axis,creditcard-lifecycle.validated}.fsm.xml`（env `ENTROPY_TMP_DIR`，缺席 skip 同 WI7 先例）。
- 白名单配置：erp 手写模型以 `--methods /Volumes/data2/app/nop-app-erp/tools/state-machine-methods.whitelist` 消费（WI4 交付物），使 sal-approval 的 `submit()` **降为 WARN 不 FAIL**（exit 0、失败 0；submit 不在 kms 内置白名单,WI4 WARN 通道口径）；清单必须记录每模型的白名单配置与**白名单文件 sha256**（防改文件内容绕过）。

## Current Baseline（2026-12-20 实测）

- WI9 后 fsm-check 建图经 normalizeModel（嵌套修正：试点 issued 假 FAIL 消失，P1 unreachable 7 个为试点真实结构结论）；`--extended` E1–E5 对试点全 `NOT-APPLICABLE(nondomain:account)`。
- **实测预期（评审者实跑复核）**：erp 4 手写 control 层全 PASS（exit 0）；sal-approval P3=NOT-APPLICABLE(no-final-state)、P4=VACUOUS(no-final-state)、submit() 走 WARN（warns=1）；extended：**ct-contract E1–E5 全 PASS**（无表达式无守卫,S=NOT-APPLICABLE(no-expressions),空守卫平凡满足）,其余 3 手写 + 试点 2 逐 var `NOT-APPLICABLE(nondomain:…)`；守卫表达式含数值比较/成员访问/白名单方法调用。
- roadmap 旧口径"3/4 通过"基于白名单缺 submit 的旧配置与旧建图；本 WI 以现行配置重测并如实登记（预期 sal-approval 在 erp 白名单下 control 层 PASS）。
- 每模型 var ≤3、boolean 域 0 → 组合数上限无爆炸风险（WI9 已实测）。

## Goals

- 对 6 个真实模型（erp 4 手写 + 试点 2）逐个产出判定清单：control 层 P0–P5 逐项 verdict、extended 层 E1–E5 verdict（含 `unprovable(nondomain:<var>)` 逐 var 分型）、空检查（NOT-APPLICABLE/VACUOUS）清单与计数——入 plan Verification 与日志。
- 清单机械化：`tools/tests/corpus-inventory.test.mjs` 将已登记清单固化为 fixture（模型 → 逐检查 verdict 摘要 hash/表），重跑 corpus 输出与 fixture 漂移即红——防清单腐烂。
- 如实登记：任何模型判定与上述实测预期不符按真实结果登记并归因，不得为通过而调配置。WI11 验收 = 清单完整（6 模型逐检查 verdict）+ 偏差归因,非全 PASS。

## Non-Goals

- 不改判定器实现（WI9 已冻结；清单发现缺陷 → 另立 Fix 项）。
- 不做 WI17 归属决定（本清单是其义务盘点输入，决定仍 ask-first）。
- 生成模型 103 个不在本 WI 逐模型清单内（WI4 failset-eq 已覆盖其 FAIL 集口径）。

## Verification Commands

- `inventory-test` = `node --test tools/tests/corpus-inventory.test.mjs`（ERP_DIR/ENTROPY_TMP_DIR 缺省现值；缺席 skip 记号）。
- `failset-eq` = `node tools/tests/failset-equality.mjs`（回归门）。
- `doc-refs` / `doc-timeliness` = 现行两脚本。

## Phase 1 — 真实语料清单产出

Targets: `docs/plans/.../2026-12-20-wi11-corpus-inventory-plan.md`(Verification 段), `docs/logs/2026/12-20.md`

- [ ] (Proof) 逐模型实跑：erp 4 手写（`--methods` erp 白名单）+ 试点 2，`fsm-check` 默认与 `--extended` 各一次；产出清单表（模型 × P0–P5 × E1–E5 verdict + unprovable 分型 + 空检查计数 + 白名单配置列）记入 plan Verification 与日志。
- [ ] (Decision) 与预期偏差逐条归因（如 control 层 FAIL 的真实结构缺陷 vs 配置差异）；不调配置凑通过。
- [ ] Exit: 清单表完整 6 模型；偏差全部归因。

## Phase 2 — 清单固化 guard 与收口

Targets: `tools/tests/corpus-inventory.test.mjs`(new), `docs/logs/2026/12-20.md`, `docs/design/fsm-proof-toolchain.md`(§6 实现状态句补 WI11 验收结果一行)

- [ ] (Add) inventory-test：Phase 1 清单固化为 fixture（逐模型逐检查 verdict 表），重跑比对漂移即 FAIL；语料缺席 skip 记号。
- [ ] (Add) 设计权威 §6 补一行 WI11 验收结果（以实测为准：control 层 4/4 手写通过;extended 可判定面 = ct-contract 空守卫平凡 PASS,其余全 unprovable(nondomain)）;日志补验证行。
- [ ] Exit: `inventory-test`、`failset-eq`、`doc-refs`、`doc-timeliness` 全过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

（待审计后填写）

## Deferred But Adjudicated

- WI17 义务盘点：以本清单（除 ct-contract 空守卫平凡 PASS 外全量 unprovable(nondomain) 的证据）为输入，归属决定仍 ask-first 待人工确认——本计划不裁。
- 生成模型 103 的逐模型清单：非本 WI（failset 口径已覆盖）。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi11-corpus-inventory-plan-1-65a42bbe to wi11-reviewer
- 2026-12-20：iteration 1，共识 pass #review-20261221-2026-12-20-wi11-corpus-inventory-plan-1-65a42bbe
  - 评审人 subagent `wi11-reviewer`（六模型实跑复核）：accept 附条件——3 处预期/来源陈述修正（submit 降 WARN 非 PASS、ct-contract extended 平凡 PASS 非"全量 nondomain"、xdef 来源钉死 XDEF_TEXT 物化机制）+ fixture 形态写实（逐格 verdict 表 + WARN 行 + 白名单 sha256）。已全部落实。
