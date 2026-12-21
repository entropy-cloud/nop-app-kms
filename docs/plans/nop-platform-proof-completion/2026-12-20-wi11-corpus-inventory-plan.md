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

- [x] (Proof) 逐模型实跑：erp 4 手写（`--methods` erp 白名单）+ 试点 2，`fsm-check` 默认与 `--extended` 各一次；产出清单表（模型 × P0–P5 × E1–E5 verdict + unprovable 分型 + 空检查计数 + 白名单配置列）记入 plan Verification 与日志。
- [x] (Decision) 与预期偏差逐条归因（如 control 层 FAIL 的真实结构缺陷 vs 配置差异）；不调配置凑通过。
- [x] Exit: 清单表完整 6 模型；偏差全部归因。

## Phase 2 — 清单固化 guard 与收口

Targets: `tools/tests/corpus-inventory.test.mjs`(new), `docs/logs/2026/12-20.md`, `docs/design/fsm-proof-toolchain.md`(§6 实现状态句补 WI11 验收结果一行)

- [x] (Add) inventory-test：Phase 1 清单固化为 fixture（逐模型逐检查 verdict 表），重跑比对漂移即 FAIL；语料缺席 skip 记号。
- [x] (Add) 设计权威 §6 补一行 WI11 验收结果（以实测为准：control 层 4/4 手写通过;extended 可判定面 = ct-contract 空守卫平凡 PASS,其余全 unprovable(nondomain)）;日志补验证行。
- [x] Exit: `inventory-test`、`failset-eq`、`doc-refs`、`doc-timeliness` 全过。

## Execution

- Executor: wi11-executor

## Verification

### Phase 1 — 逐模型实跑清单（2026-12-20，实跑口径）

白名单：erp `tools/state-machine-methods.whitelist` 经 `--methods` 消费，sha256 = `a98153fb59b36f3524c02dd0a9ce279b94b92c4fc42dbb0d17732bd44284ff46`（fixture 固化，防改文件内容绕过）。xdef 经 failset-equality 同款 XDEF_TEXT 物化机制（erp 单体正则提取 → mktemp）。下表 control 列 = `fsm-check` 默认运行；extended 列 = 同白名单 `--extended` 运行；NA = NOT-APPLICABLE，VAC = VACUOUS-BY-CONSTRUCTION；空检数 = NA+VAC。

| 模型 | 层 | 逐检查 verdict | WARN 行 | 空检数 | exit |
| --- | --- | --- | --- | --- | --- |
| ct-contract | control | C0s PASS; S NA(no-expressions); C0/C0b/P0–P4 PASS; P5 NA(no-shadow-candidates) | 0 | 2 NA | 0 |
| ct-contract | extended | E1–E5 全 PASS（无表达式无守卫，空守卫平凡满足） | 0 | 0 | 0 |
| fin-voucher | control | C0s/S/C0/C0b/P0–P4 PASS; P5 NA(no-shadow-candidates) | 0 | 1 NA | 0 |
| fin-voucher | extended | E1–E5 全 NA(nondomain:ctx) | 5（E1–E5 逐检查 nondomain:ctx → declared PostingContext） | 6 NA（E1–E5 5 + control P5 1，与 fixture extendedEmpty=[6,0] 同口径） | 0 |
| inv-move | control | 同 fin-voucher control | 0 | 1 NA | 0 |
| inv-move | extended | E1–E5 全 NA（逐 var: ctx, entity） | 10（E1–E5 × nondomain:ctx/entity） | 6 NA（E1–E5 5 + control P5 1，与 fixture extendedEmpty 同口径） | 0 |
| sal-approval | control | C0s/S/C0/C0b/P0–P2 PASS; P3 NA(no-final-state); P4 VAC(no-final-state); P5 NA(no-shadow-candidates) | 1（`UNSUBMITTED#submit_SUBMITTED.invoke: 非白名单方法 .submit()`，warns=1） | 3（2 NA + 1 VAC） | 0 |
| sal-approval | extended | 同上 control 面 + E1–E5 全 NA（逐 var: ctx, entity） | 11（submit 1 + E1–E5 × ctx/entity 10） | 8（5 NA extended + 3 control） | 0 |
| approval-axis（试点） | control | C0s/C0/C0b/P0–P2 PASS; S FAIL（`audit` 宿主与标识符未声明）; P3 NA(no-final-state); P4 VAC(no-final-state); P5 NA(no-shadow-candidates) | 1（同 submit WARN） | 3（2 NA + 1 VAC） | 1 |
| approval-axis（试点） | extended | 同上 control 面 + E1–E5 全 NA（逐 var: ctx, entity） | 11 | 8 | 1 |
| creditcard-lifecycle.validated（试点） | control | C0s/C0/C0b/P0/P3/P5 PASS; S FAIL（.setReviewer()/.setCreditLimit() 非白名单 → FAIL、`audit`/`ify` 未声明）; P1 FAIL（unreachable 7: active/suspended/delinquent/frozen/chargedOff/settled/closed）; P2 FAIL（deadlocked: [rejected]）; P4 FAIL（[rejected]） | 0 | 0 | 1 |
| creditcard-lifecycle.validated（试点） | extended | 同上 control 面 + E1–E5 全 NA（逐 var: account, ctx, risk） | 15（E1–E5 × 3 var） | 5 NA | 1 |

汇总：control 层 erp 4 手写全 PASS（exit 0）——sal-approval 在 erp 白名单 + `--methods` 下 submit() 走 WARN 通道（不在 kms 内置白名单，warns=1 不进失败计数），roadmap 旧口径"3/4 通过"按预期被现行配置取代；extended 可判定面 = ct-contract 空守卫平凡 PASS，其余 5 模型 E1–E5 全量 `unprovable(nondomain:…)` → NA，不冒充可判定。试点 2 control 层 FAIL（exit 1）为真实语料缺陷结论，非判定器偏差（见下）。

### 与实测预期的偏差登记（Decision，逐条归因）

1. **试点 extended 逐 var 分型比计划 §Current Baseline 旧句（"E1–E5 对试点全 `NOT-APPLICABLE(nondomain:account)`"）更宽**：approval-axis 实为 nondomain:ctx+entity（该文件是 sal-approval 裁剪副本，var 仅 entity/ctx，无 account），creditcard-lifecycle 实为 nondomain:account+ctx+risk（3 var）。归因：计划 §Current Baseline 第 27 行为 WI9 冒烟时单模型（creditcard）旧记录，已被第 28 行评审者校准句"逐 var `NOT-APPLICABLE(nondomain:…)`"取代；实测与第 28 行（权威）一致，非偏差。
2. **approval-axis S 表达式语义 FAIL（计划未预测）**：`audit.submit(entity)` 的宿主 `audit` 未声明（对照 sal-approval 声明了 `<var name="audit" type="AuditService"/>`）。归因：试点语料真实表达式缺陷（裁剪副本缺 var 声明），S 组 FAIL 属配置无关的真实判定；不调语料凑通过，按实测登记。failset-equality 语料 = erp 107，不含试点，故该 FAIL 不与 WI4 基线冲突。
3. **creditcard-lifecycle S FAIL 含方法白名单面**：`.setReviewer()` / `.setCreditLimit()` 不在 erp 白名单 → 配置白名单后 FAIL（非 WARN）；`audit`/`ify` 宿主未声明。归因：试点语料表达式缺陷 × 白名单配置口径（本 WI 按计划钉死 `--methods` erp 白名单消费全部 6 模型）；为真实判定，不调配置。
4. **creditcard-lifecycle P1/P2/P4 结构 FAIL**：与计划预测一致（P1 unreachable 7 为试点真实结构结论，WI9 已逐边复核）；P2 deadlocked [rejected] 与 P4 trapped [rejected] 同源（rejected 无出边且为唯一非困局候选失败点）。
5. 其余判定（erp 4 手写 control 全 PASS、sal-approval P3/P4 空态、submit WARN、ct-contract extended 平凡 PASS）与计划 §Current Baseline 权威句逐项一致，无偏差。

### Phase 2 — 固化 guard 与收口

- `tools/tests/corpus-inventory.test.mjs`（new）+ `tools/tests/fixtures/corpus-inventory.json`（new）：逐模型逐行 verdict 表（control/extended 全量输出行 + 退出码 + 空检查计数 + 白名单 sha256）固化为 fixture；重跑 fsm-check 输出逐行比对，漂移即红（已实证：篡改 fixture 一行 → 该模型用例 FAIL，还原 → 复绿）；ERP_DIR/ENTROPY_TMP_DIR 缺省现值，语料缺席 `t.skip` 记号（`skip: corpus-…-skipped`，同 WI7/claim-hygiene 先例）；xdef 经 failset-equality 同款 XDEF_TEXT 物化机制。
- 设计权威 `docs/design/fsm-proof-toolchain.md` §6 补"现行验收（WI11 实测口径）"一行；`docs/logs/2026/12-20.md` 补 WI11 条目。

### Verification（实跑结果）

| 键 | 命令 | 结果 |
| --- | --- | --- |
| inventory-test | `node --test tools/tests/corpus-inventory.test.mjs` | exit 0（7 pass / 0 skip：sha 门 + 6 模型 × control+extended 逐行比对） |
| failset-eq | `node tools/tests/failset-equality.mjs` | exit 0（models=107，两侧 FAIL 集一致且命中基线 6 条：3×P4 + 3×P5——本 WI 零判定器改动回归门） |
| doc-refs | `node tools/check-doc-references.mjs` | exit 0 |
| doc-timeliness | `node tools/check-doc-timeliness.mjs` | exit 0 |

漂移即红实证：篡改 fixture ct-contract control 一行 → inventory-test 1 fail；还原 → 7 pass。全程未调任何配置/语料凑通过（erp/entropy 只读；_tmp/wi11 仅 kms 仓内临时物化产物）。

- payload 9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85 base=6c7b117568dde016253363d9b03e7fece1530342 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi11-corpus-inventory-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/tests/corpus-inventory.test.mjs","tools/tests/fixtures/corpus-inventory.json"]
- pass inventory-test 20261221-wi11-1 exit=0 payload=9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85
- pass failset-eq 20261221-wi11-2 exit=0 payload=9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85
- pass doc-refs 20261221-wi11-3 exit=0 payload=9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85
- pass doc-timeliness 20261221-wi11-4 exit=0 payload=9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi11-corpus-inventory-plan-1-588412bf to wi11-auditor
- accepted #audit-20261221-2026-12-20-wi11-corpus-inventory-plan-1-588412bf payload=9409752ec341f8d72ba8ca1ebb914ff5fef6589a5ac95039a3a3b418e2f44d85 ownership=whole-files
  - 审计者 subagent `wi11-auditor`：6 路径恰为 diff 面；清单独立实跑逐格 deepEqual 全真（白名单 sha 复算一致、XDEF_TEXT 物化机制审读确认）；漂移即红实证（篡改→1 fail→还原字节一致复绿）；四键复跑全绿（failset-eq=基线 6 条）；payload 复算一致；验收口径"清单完整+归因,非全 PASS"成立,试点 FAIL 为语料真实缺陷非判定器偏差。备注（已处理）：fin-voucher extended 空检数列口径统一为含 control NA 的 6（与 fixture extendedEmpty=[6,0] 同口径）。


## Deferred But Adjudicated

- WI17 义务盘点：以本清单（除 ct-contract 空守卫平凡 PASS 外全量 unprovable(nondomain) 的证据）为输入，归属决定仍 ask-first 待人工确认——本计划不裁。
- 生成模型 103 的逐模型清单：非本 WI（failset 口径已覆盖）。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi11-corpus-inventory-plan-1-65a42bbe to wi11-reviewer
- 2026-12-20：iteration 1，共识 pass #review-20261221-2026-12-20-wi11-corpus-inventory-plan-1-65a42bbe
  - 评审人 subagent `wi11-reviewer`（六模型实跑复核）：accept 附条件——3 处预期/来源陈述修正（submit 降 WARN 非 PASS、ct-contract extended 平凡 PASS 非"全量 nondomain"、xdef 来源钉死 XDEF_TEXT 物化机制）+ fixture 形态写实（逐格 verdict 表 + WARN 行 + 白名单 sha256）。已全部落实。
