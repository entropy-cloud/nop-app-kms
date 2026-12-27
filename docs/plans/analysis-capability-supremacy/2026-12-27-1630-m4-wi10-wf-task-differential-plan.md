---
status: active
mission: analysis-capability-supremacy
work-item: M4-WI10
verify: [wftask-tests, wftask-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1630-m4-wi10-wf-task-differential-plan wf/task 语义差分 ④–⑨ 与 Bean 守卫穷举对账

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M4-WI10（Autonomy: plan-first; deps: WI9 已交付 c49a800）；`docs/design/fsm-proof-toolchain.md` §5 差分验收登记 ④–⑨
> Related: `tools/wf-check.mjs`、`tools/task-check.mjs`、`tools/fsm-lib/runtime-differential.mjs`、`tools/fsm-lib/census.mjs`

## Current Baseline

- `docs/design/fsm-proof-toolchain.md` 差分验收登记 ④–⑨ 六项长期为 `harness-pending` 且「在 ⑧ differential-green 前一律 WARN 封顶输出（不进 `summary.fail` 与退出码）」；WI9 已交付 ①③ KMS 侧受控轨迹差分（107 `.fsm.xml` 装载 + step 六类逐边对账），但 ④–⑨ 与 `assertCan*` 守卫 ↔ 声明式模型守卫穷举对账仍缺。
- 既有检查器：`tools/wf-check.mjs`、`tools/task-check.mjs`；`tools/fsm-lib/census.mjs` 状态轴普查；只读 sibling 仓 `/Volumes/data2/app/nop-app-erp` 有真实 `StateMachineGuardTableHarness.java` 与 `assertCan*` 守卫方法（E-11 守卫表），本仓只读消费其导出的守卫表 JSON，不写 sibling 仓。
- 本 WI 标 `plan-first`；不改 `check-report-v1` 封闭键、不写 `analyzed/`、不声称在本仓运行 Java harness。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写；与 WI9 `runtime-load-diff-v1`/`runtime-step-diff-v1` 与 WI4 四值 verdict 一致）：
  - 六项差分封闭标识与判据：`WFD-04`（join `waitStepNames` 缺省图依赖推导）、`WFD-05`（splitType `and/or` 与多出边组合）、`WFD-06`（on-signal↔waitSignals 对账，现语料发出面 0 → `skipped(no-signal-emitters)`）、`WFD-07`（assignment/actors 引用与人工步骤完备，heuristic `approx=over`）、`TFD-08`（task choose 有 otherwise、if 有 else、case match 无恒遮蔽）、`TFD-09`（maxRetryCount 非负、persistVars/saveState 恢复语义与运行时一致）。
  - `wf-task-differential-input-v1`：顶层封闭键 `{schema, items, guardTable?}`；`items` 为 `{id, modelPath, expected, approx?, polarity?}` 数组（`id ∈ WFD-04..WFD-07|TFD-08|TFD-09`，`expected` 为每题期望差分结果对象，`polarity ∈ safety|reach`，`approx ∈ exact|over|under`）；`guardTable?` 为 `bean-guard-table-v1` 导出（`{schema, beans, records}`，每记录 `{bean, method, state, outcome∈allowed|denied, errorCode?}`）。
  - `wf-task-differential-v1` 报告顶层封闭键 `{schema, runId, mode, denominator, verdict, reason, approx, polarity, alias, witness, summary}`；`runId = wtd- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`verdict ∈ proved|violated|unprovable|skipped`；`reason` 封闭集 `non-projectable|empty-denominator|no-signal-emitters|guard-table-absent|model-mismatch|expected-mismatch|guard-mismatch|bound-exceeded`；`alias` 封闭集 `none|warn-cap-removed|assignment-heuristic|signal-emitters-empty|guard-polarity-inverted`；`witness` 仅 `verdict: violated` 时必带 `{itemId, state?, event?, expected, actual}` 可独立重放，`unprovable/skipped` 禁带；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, aliasCount, witnessCount}`；零分母/缺 model/缺守卫表一律 `skipped`，绝不报 `proved`。
  - 取消 WARN 封顶：差分报告以四态 verdict + `approx`/`polarity` 门禁呈现；`violated ∧ approx:exact` 才可阻塞，其余不阻塞但如实呈现；`guardTable` 对账覆盖全部 `assertCan*` × (状态域 ∪ {null})，缺 `guardTable` 忠实 `skipped(guard-table-absent)`。
  - 状态轴普查双口径（含/不含豁免）纳入 `nop-census-v1`：`census-dual-scope-v1` 为 `{schema, runId, total, withExemptions, withoutExemptions, delta}` 封闭键，`runId = cds- + sha256(canonicalJson(input))[0:16]`，两口径差值逐项可解释，禁止以单口径冒充完整。
  - CLI `node tools/fsm-lib/wf-task-differential-cli.mjs (diff --input <input.json> | census-dual --input <census.json>) [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；其余 exit 0。

## Goals

1. 在 `docs/design/fsm-proof-toolchain.md` 增补「差分 ④–⑨ 与 Bean 守卫穷举对账契约」规范段（现在时），照录 Current Baseline 的六项差分判据、`wf-task-differential-input-v1` / `wf-task-differential-v1` / `census-dual-scope-v1` 封闭键、`runId`/reason/alias/approx/polarity/witness、WARN 封顶取消门禁与状态轴双口径；在 ④–⑨ 结论指针列登记 KMS 侧报告路径与 `docs/logs/2026/12-27.md` 结论条目，**状态保持 `harness-pending`**（Java harness 实体归属 sibling 仓）。
2. 新增 `tools/fsm-lib/wf-task-differential.mjs` 与 `wf-task-differential-cli.mjs`：六项差分逐项判定（无真实 model/发出面 0 忠实 skipped）、`assertCan*` 守卫表穷举对账（缺表 skipped）、取消 WARN 封顶改四态 + approx/polarity 门禁、状态轴普查双口径（含/不含豁免）纳入 `nop-census-v1` 口径；报告封闭键、无时间戳、`runId=输入哈希`、拒写 `analyzed/`。
3. `tools/tests/fsm-wftask-differential.test.mjs` 覆盖 ④–⑨ 六项正反例、`no-signal-emitters`/`guard-table-absent` skipped、守卫穷举 allowed/denied 对账与 witness 独立重放、WARN 封顶取消后 `violated ∧ approx:exact` 阻塞、双口径普查差值、确定性与拒写保护。

## Non-Goals

- 不修改 `tools/wf-check.mjs` / `tools/task-check.mjs` 既有 WARN 封顶实现本身（本 WI 交付独立差分门禁与登记，既有检查器接线属 WI19）。
- 不实现量守恒/活性/多实体编排（WI11）、不写 `analyzed/` 或 sibling 仓、不把 ④–⑨ 状态改为 `differential-green`。

## Task Route

- Type: `architecture change`（差分门禁 + 设计登记）
- Owner Docs: `docs/design/fsm-proof-toolchain.md`（增量规范段 + ④–⑨ 结论指针登记，状态保持 `harness-pending`）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/age-guides/log-writing.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`tools/tests/fixtures/fsm-wftask-differential/`、`docs/design/fsm-proof-toolchain.md`；报告只写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `wftask-tests` = `node --test tools/tests/fsm-wftask-differential.test.mjs`
  - `wftask-cli` = `node tools/fsm-lib/wf-task-differential-cli.mjs diff --input tools/tests/fixtures/fsm-wftask-differential/diff-valid.json --out _tmp/wi10/diff.json && node tools/fsm-lib/wf-task-differential-cli.mjs census-dual --input tools/tests/fixtures/fsm-wftask-differential/census-valid.json --out _tmp/wi10/census.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1630-m4-wi10-wf-task-differential-plan.md`

## Phase 1 — 差分契约与登记设计

Targets: `docs/design/fsm-proof-toolchain.md`
Skill: none

- [x] Add: 「差分 ④–⑨ 与 Bean 守卫穷举对账契约」规范段（现在时），照录 Current Baseline 全部封闭契约（不得改写），并在 ④–⑨ 结论指针列登记 KMS 侧报告路径与日志指针，状态保持 `harness-pending`。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 六项判据、封闭键、取消 WARN 封顶门禁与双口径定义完整可冷启动实现；无伪造状态迁移。

## Phase 2 — ④–⑨ 差分、守卫对账与双口径普查实现

Targets: `tools/fsm-lib/wf-task-differential.mjs`, `tools/fsm-lib/wf-task-differential-cli.mjs`, `tools/tests/fixtures/fsm-wftask-differential/{diff-valid,diff-divergent,census-valid,guard-table}.json`
Skill: none

- [x] Add: 六项差分逐项判定 + `assertCan*` 守卫表穷举对账 + WARN 封顶取消后四态 + approx/polarity 门禁 + `census-dual-scope-v1` 双口径普查；按 pinned 封闭键/runId/reason/alias/witness/CLI exit 表实现，拒写 `analyzed/`。
- [x] Proof: 正例/反例/缺表/缺信号夹具与 CLI 实跑。

Exit Criteria:

- [x] 六项差分与守卫穷举逐条可复核；缺数据忠实 `skipped`、零分母不报 `proved`。
- [x] `violated ∧ approx:exact` 可阻塞，其余按 approx/polarity 呈现但不冒充 exact。

## Phase 3 — 测试与日志

Targets: `tools/tests/fsm-wftask-differential.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/fsm-wftask-differential.test.mjs` 覆盖六项差分正反例、守卫穷举与 witness 重放、门禁、双口径、确定性、拒写保护与 CLI exit 表；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi10

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1630-m4-wi10-wf-task-differential-plan-1-9b3fc0df to review-wi10
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1630-m4-wi10-wf-task-differential-plan-1-9b3fc0df
  3 阶段单结果面、冷启动自足：Current Baseline 照录固定封闭契约（`wf-task-differential-input-v1` / `wf-task-differential-v1` / `census-dual-scope-v1` 封闭键、`runId = wtd- / cds- + sha256(canonicalJson(input))[0:16]`、8 封闭 reason、5 封闭 alias、四态 verdict 与 witness 规则、WARN 封顶取消后 `violated ∧ approx:exact` 阻塞门禁、状态轴双口径、CLI exit 2/1/0 表）并要求 Phase 1 照录不得改写，与 WI9 `runtime-load-diff-v1`/`runtime-step-diff-v1` 和 WI4 四值 verdict 一致；四项 verify 键绑定真实命令，只读 sibling 仓 `/Volumes/data2/app/nop-app-erp` 有 `StateMachineGuardTableHarness.java` 与 `assertCan*` 守卫表，WI9 已 `[x]` 且交付提交 c49a800、roadmap 依赖 WI9→WI10；④–⑨ 状态保持 `harness-pending` 且仅登记 KMS 侧结论指针，不声称在本仓运行 Java harness，`analyzed/` 与 sibling 仓只读；无 anti-slacking 措辞，WI11 为明确 successor。格式门 `node tools/plan-status.mjs --check` receipt integrity PASS。

## Verification

- pass wftask-tests wi10-tests-18of18 exit=0 payload=887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa
- pass wftask-cli wtd-5316565ed3b93726 exit=0 payload=887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa
- pass doc-checks wi10-doc-checks exit=0 payload=887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa
- pass plan-status-check wi10-plan-status exit=0 payload=887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa
- payload 887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa base=c49a8000df458d4a7285fc1eff1187ad468b2e77 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1630-m4-wi10-wf-task-differential-plan.md","tools/fsm-lib/wf-task-differential-cli.mjs","tools/fsm-lib/wf-task-differential.mjs","tools/tests/fixtures/fsm-wftask-differential/census-valid.json","tools/tests/fixtures/fsm-wftask-differential/diff-divergent.json","tools/tests/fixtures/fsm-wftask-differential/diff-valid.json","tools/tests/fixtures/fsm-wftask-differential/guard-table.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/tfd-08.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/tfd-09.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/wfd-04.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/wfd-05.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/wfd-06.json","tools/tests/fixtures/fsm-wftask-differential/models-divergent/wfd-07.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/tfd-08.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/tfd-09.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/wfd-04.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/wfd-05.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/wfd-06.json","tools/tests/fixtures/fsm-wftask-differential/models-valid/wfd-07.json","tools/tests/fsm-wftask-differential.test.mjs"]

## Closure

- dispatch audit #audit-wi10-2026-12-27-1630-m4-wi10-wf-task-differential-plan-1-a7f3c912 to audit-wi10
- accepted #audit-wi10-2026-12-27-1630-m4-wi10-wf-task-differential-plan-1-a7f3c912: PASS — 全量 [x]、Executor=exec-wi10、四 verify 键实跑全 exit=0（18/18 tests、7/7 proved diff+guard、census 434/370/delta=64）、pinned 契约逐字照录且 ④–⑨ 保持 harness-pending 仅登记 KMS 侧指针、无时间戳、analyzed/ 与 golden 夹具未改、whole-file ownership；payload=887b8537efe32371205aa5f40dc16b884fce3cf69e44c1bd3e2aea76a328b7aa ownership=whole-files #audit-wi10-2026-12-27-1630-m4-wi10-wf-task-differential-plan-1-a7f3c912
  Record-note 评估：无 bug note、无 lesson（封闭键照录、输入哈希 runId、skipped 纪律、拒写 analyzed/ 与 ④–⑨ harness-pending 状态保持均为 WI4/WI9 既有先例直接落实；实现期问题未流入已报告结果，未出现新的跨会话重复错误模式）。

## Deferred But Adjudicated

### 量守恒与多实体编排判定

- Classification: `out-of-scope improvement`（另立 WI11 计划）
- Why Not Blocking Closure: 本 WI 交付 ④–⑨ 差分与守卫对账；量恒等式/活性/编排属 WI11。
- Successor Required: `yes` (M4-WI11)
