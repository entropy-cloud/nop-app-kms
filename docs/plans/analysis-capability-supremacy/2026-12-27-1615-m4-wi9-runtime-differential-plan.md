---
status: active
mission: analysis-capability-supremacy
work-item: M4-WI9
verify: [differential-tests, differential-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1615-m4-wi9-runtime-differential-plan 运行时语义差分 harness ①③

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M4-WI9（Autonomy: plan-first; deps: WI4 已交付 03bd8a9）；`docs/design/fsm-proof-toolchain.md` §5/§6 差分登记 ①③
> Related: `tools/fsm-lib/{semantics,evaluator,report}.mjs`、`tools/{xdsl-loader,xml-loose}.mjs`、`docs/logs/2026/12-27.md`

## Current Baseline

- `docs/design/fsm-proof-toolchain.md` 差分验收登记中 ① 装载一致性 与 ③ 执行一致性 长期为 `harness-pending`：转移纪律要求「无结论指针不改状态」，条目偏离 `harness-pending` 须携带 `docs/logs/<date>.md` 结论条目与指针路径，回填本节后状态才生效。
- KMS 侧已有 `tools/xdsl-loader.mjs`（基于 xdef 的 XML 加载器）、`tools/xml-loose.mjs`、`tools/fsm-lib/semantics.mjs` `normalizeModel`/`step()` 六类封闭结果（`transition|ignored|guard-error|error:no-transition-for-event|error:undefined-state|error:unknown-state-value`）与 `tools/fsm-lib/evaluator.mjs`；尚无在真实 `.fsm.xml` 语料上把装载与 step 轨迹对账的受控差分 harness。
- 真实语料存在：`/Volumes/data2/app/nop-app-erp/state-machines/`（107 个 `.fsm.xml`，其中 `generated/` 103 个 + 手写 4 个）；xdef 只读路径 `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`；`tools/tests/fixtures/` 含合成模型夹具。只读 sibling 仓 `/Volumes/data2/app/nop-app-erp` 有已编译 `StateMachineGuardTableHarness`（WI12 守卫表 harness，但本 WI 不写 ERP 仓）。
- 因 Java harness 归属在 sibling 仓（本仓只读），本 WI 采用**受控可注入轨迹 adapter**：在 KMS 侧定义 `runtime-trace-v1` 契约，以真实 `.fsm.xml` 语料 + 受控 Java/外部轨迹 JSON（存在时使用，不存在时明确 `skipped(non-projectable)` 而非伪造 Java 结果）逐边对账，**不迁移 ①③ 的 `harness-pending` 状态**；Java harness 实体归属在 ERP/entropy 仓，本 WI 不声称已在本仓运行 Java harness。
- 本 WI 是契约/验收面变更，标 `plan-first`；不改 `check-report-v1` 封闭键、不写 `analyzed/`、不改 sibling 仓。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写；与 WI4 `docs/design/business-semantic-core.md` §8 与 `tools/fsm-lib/semantics.mjs` 六类结果一致）：
  - `step()` 六类封闭结果集（不得私改）：`transition | ignored | guard-error | error:no-transition-for-event | error:undefined-state | error:unknown-state-value`。
  - `runtime-trace-v1`（JSON）：顶层封闭键 `{schema, xdefPath, modelPath, snapshots, steps}`；`schema` 常量 `runtime-trace-v1`；`xdefPath` 指向 `state-machine.xdef` 只读路径；`modelPath` 指向 `.fsm.xml`；`snapshots` 为 `{stateValue, expectedNormalized}` 数组（装载一致性对账用，可空数组）；`steps` 为 `{state, event, expectedKind, transitionId?, guardEvalResult?}` 数组，`expectedKind` 必属上述六类封闭集，`guardEvalResult` 布尔值用于注入 `opts.guardEval`。
  - `runtime-load-diff-v1` / `runtime-step-diff-v1` 共同顶层封闭键 `{schema, runId, mode, corpusOrTrace, denominator, verdict, reason, approx, alias, witness, summary}`；`runId = rd- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`verdict ∈ proved|violated|unprovable|skipped`；`reason` 封闭集 `non-projectable|no-snapshot|empty-denominator|load-mismatch|step-kind-mismatch|transition-id-mismatch|guard-error-mismatch|bound-exceeded`；`alias` 封闭集 `none|kind-alias|swallow-vs-ignored|unknown-state-vs-undefined-state|guard-exception-vs-guard-error`；`approx ∈ exact|over|under`；`witness` 仅当 `verdict: violated` 时必带 `{state, event, expectedKind, actualKind, transitionId?}` 可由独立重放复核，`unprovable/skipped` 禁带 witness；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, aliasCount, witnessCount}`；零分母或 `snapshots: []` / `steps: []` / 缺受控轨迹一律 `verdict: skipped` + `reason: non-projectable|no-snapshot|empty-denominator`，绝不报出 `proved`；无时间戳、确定性排序、拒写 `analyzed/`。
  - CLI `node tools/fsm-lib/runtime-differential-cli.mjs (load-diff --corpus <dir> --xdef <xdef> --snapshot <snapshot.json> | step-diff --trace <trace.json>) [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；`proved/skipped/unprovable` exit 0。
  - ①③ 登记状态纪律：本 WI **不把 `harness-pending` 改为 `differential-green`**——真实 Java harness 归属 `nop-entropy(nop-fsm test scope)` / `nop-app-erp(WI12)` 且本仓未运行 Java harness；`docs/design/fsm-proof-toolchain.md` 差分登记 ①③ 状态保持 `harness-pending`，仅在结论指针列登记 KMS 侧受控轨迹对账报告路径与 `docs/logs/2026/12-27.md` 结论条目；状态迁移须待满足原转移纪律的跨仓结论指针出现后另行裁决。

## Goals

1. 在 `docs/design/fsm-proof-toolchain.md` 增补「差分 ①③ harness 契约」规范段（现在时），照录 Current Baseline 的 `runtime-trace-v1` / `runtime-load-diff-v1` / `runtime-step-diff-v1` 封闭键、六类 step 结果、封闭 reason/alias/approx/witness 规则、`runId` 与 CLI exit 表、① 装载一致性与 ③ step 轨迹判据、`skipped` 边界（不得改写）。
2. 新增 `tools/fsm-lib/runtime-differential.mjs` 与 `tools/fsm-lib/runtime-differential-cli.mjs`：
   - ① `load-diff`：对真实 `.fsm.xml` 语料做 `parseXmlLoose` → `xdsl-loader` 规范化，比对受控运行时装载快照（若无快照则 `skipped(non-projectable)`，零分母不得报 `proved`）；
   - ③ `step-diff`：读取 `runtime-trace-v1` JSON（每步 `{state, event, expectedKind, transitionId?, guardEvalResult?}`），逐边与 `step()` 六类结果对账，输出差分别名、`approx` 方向（`exact|over|under`）、witness（仅 violated 带可复核 witness），`proved|violated|unprovable|skipped` 封闭四值与封闭 reason；
   - 报告无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`。
3. 在 `docs/design/fsm-proof-toolchain.md` ①③ 结论指针列登记 KMS 侧受控轨迹报告路径与 `docs/logs/2026/12-27.md` 结论条目（状态保持 `harness-pending`）；`tools/tests/fsm-runtime-differential.test.mjs` 覆盖真实语料装载一致、step 六类结果逐边正例/反例、差分别名/approx/witness、无轨迹 `skipped`、零分母不报 proved、确定性与拒写保护。

## Non-Goals

- 不实现 ④–⑨ wf/task 差分与 Bean 守卫穷举对账（WI10）。
- 不写 sibling ERP/entropy 仓、不写 `analyzed/`、`state.yaml`/golden wire contract。
- 不宣称已在本仓实际执行 Java harness；受控外部轨迹以 `runtime-trace-v1` 注入，缺失时诚实 `skipped`。

## Task Route

- Type: `architecture change`（语义差分 harness + 设计登记结论指针回填）
- Owner Docs: `docs/design/fsm-proof-toolchain.md`（增量规范段 + 差分登记 ①③ 结论指针回填，状态保持 `harness-pending`）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/age-guides/log-writing.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`/Volumes/data2/app/nop-app-erp/state-machines/generated/*.fsm.xml`（真实语料）、`tools/tests/fixtures/fsm-runtime-differential/`；所有报告写 `_tmp/` 或指定非保护路径。
- verify 键 → 真实命令绑定：
  - `differential-tests` = `node --test tools/tests/fsm-runtime-differential.test.mjs`
  - `differential-cli` = `node tools/fsm-lib/runtime-differential-cli.mjs load-diff --corpus /Volumes/data2/app/nop-app-erp/state-machines --xdef /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef --snapshot tools/tests/fixtures/fsm-runtime-differential/load-snapshot.json --out _tmp/wi9/load.json && node tools/fsm-lib/runtime-differential-cli.mjs step-diff --trace tools/tests/fixtures/fsm-runtime-differential/trace-valid.json --out _tmp/wi9/step.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1615-m4-wi9-runtime-differential-plan.md`

## Phase 1 — 差分契约与登记状态设计

Targets: `docs/design/fsm-proof-toolchain.md`
Skill: none

- [x] Add: 「差分 ①③ harness 契约」规范段（现在时），固定 `runtime-load-diff-v1` / `runtime-step-diff-v1` / `runtime-trace-v1` 封闭键、六类 step 结果对账与差分别名/approx/witness 规则、受控轨迹注入与 `skipped(non-projectable)` 边界。
- [x] Proof: `npm run check:docs` 绿；无历史叙述（状态回填走结论指针纪律）。

Exit Criteria:

- [x] 契约封闭键与判定语义可冷启动实现；记录 ①③ 状态转移所需结论指针格式。

## Phase 2 — ①③ 差分 harness 实现

Targets: `tools/fsm-lib/runtime-differential.mjs`, `tools/fsm-lib/runtime-differential-cli.mjs`, `tools/tests/fixtures/fsm-runtime-differential/{trace-valid,trace-divergent,load-snapshot}.json`, `tools/semantic-core/verdict.mjs`
Skill: none

- [x] Add: ① `load-diff`（`/Volumes/data2/app/nop-app-erp/state-machines` 107 `.fsm.xml` 语料 `xml-loose` + `xdsl-loader.loadXdsl(xdefText, xmlText)` 规范化 vs 受控装载快照，缺快照 `skipped(non-projectable)`，零分母不报 proved）；③ `step-diff`（`runtime-trace-v1` 逐边与 `step()` 六类封闭结果对账、差分别名/approx 方向/witness、封闭四值与封闭 reason，对齐 WI4 `verdict.mjs` 独立 witness 重放）。
- [x] Add: CLI 两子命令；报告封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`。
- [x] Proof: 真实语料与正/反例轨迹夹具实跑。

Exit Criteria:

- [x] 六类结果逐边对账可复核；`violated` 带 witness，`unprovable/skipped` 不带 witness。
- [x] 报告确定性，缺轨迹或零分母不报 `proved`。

## Phase 3 — 结论指针登记、测试与日志

Targets: `tools/tests/fsm-runtime-differential.test.mjs`, `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/fsm-runtime-differential.test.mjs` 覆盖 ① 装载一致/缺快照 skipped/零分母、③ 六类结果正反例、差分别名/approx/witness、CLI exit 与拒写保护。
- [x] Add: 按结论指针纪律在 `docs/design/fsm-proof-toolchain.md` ①③ 登记表的结论指针列登记 KMS 侧受控轨迹报告路径与 `docs/logs/2026/12-27.md` 结论条目，**状态保持 `harness-pending`**（如实区分 KMS 侧已对账与 Java harness 实体归属 sibling 仓，不伪造状态迁移）。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；登记状态与结论指针一致；`No further owner-doc update required`。

## Execution

- Executor: exec-wi9

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1615-m4-wi9-runtime-differential-plan-1-5b8e2c41 to review-wi9
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1615-m4-wi9-runtime-differential-plan-1-5b8e2c41
  3 阶段单结果面、冷启动自足：Current Baseline 照录固定封闭契约（`runtime-trace-v1` 顶层 5 键与六类 `expectedKind`、`runtime-load-diff-v1`/`runtime-step-diff-v1` 共同 11 键、`runId = rd- + sha256(canonicalJson(input))[0:16]`、8 封闭 reason、5 封闭 alias、`approx`/witness 规则与 CLI exit 表）并要求 Phase 1 照录不得改写，与 WI6/WI7/WI16/WI17 钉死基线纪律一致；六类 step 结果与 `tools/fsm-lib/semantics.mjs` §3 / `docs/design/fsm-proof-toolchain.md` §3 逐字一致；①③ 状态保持 `harness-pending`，仅登记 KMS 侧受控轨迹结论指针与日志条目，不伪造跨仓 Java harness 状态迁移；witness/approx/alias 对齐 WI4 `verdict.mjs` 独立重放；真实 107 模型语料 `/Volumes/data2/app/nop-app-erp/state-machines`、真实 `state-machine.xdef`、`--xdef`/`--snapshot` 与 `loadXdsl(xdefText,xmlText)` 均已实测存在；四项 verify 键绑定真实命令，`analyzed/` 与 sibling 仓只读，无 anti-slacking 措辞，WI10 为明确 successor。非阻塞措辞观察：Infrastructure 只读输入行仍写 `state-machines/generated/*.fsm.xml`（窄于 CLI 绑定的 107 语料）、Phase 1 Proof 仍提「状态回填」，执行时以 Current Baseline 钉死契约与 ①③ 保持 `harness-pending` 为准。

## Verification

- pass differential-tests wi9-tests-10of10 exit=0 payload=ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d
- pass differential-cli rd-34b3bc955386953b exit=0 payload=ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d
- pass doc-checks wi9-doc-checks exit=0 payload=ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d
- pass plan-status-check wi9-plan-status exit=0 payload=ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d
- payload ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d base=58fdd9f977b987e64ef9b79858e4b75168053ede paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1615-m4-wi9-runtime-differential-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/fsm-lib/runtime-differential-cli.mjs","tools/fsm-lib/runtime-differential.mjs","tools/tests/fixtures/fsm-runtime-differential/load-snapshot.json","tools/tests/fixtures/fsm-runtime-differential/model-strict.fsm.xml","tools/tests/fixtures/fsm-runtime-differential/model-swallow.fsm.xml","tools/tests/fixtures/fsm-runtime-differential/trace-divergent.json","tools/tests/fixtures/fsm-runtime-differential/trace-swallow.json","tools/tests/fixtures/fsm-runtime-differential/trace-valid.json","tools/tests/fsm-runtime-differential.test.mjs"]

## Closure

- dispatch audit #audit-wi9-2026-12-27-1615-m4-wi9-runtime-differential-plan-1-a3f7c219 to audit-wi9
- accepted #audit-wi9-2026-12-27-1615-m4-wi9-runtime-differential-plan-1-a3f7c219: PASS — independent closure audit verified all checkboxes [x], `## Execution` = `- Executor: exec-wi9`, all four verify keys with exit=0 pass lines, empty `## Closure` pre-audit; re-ran all four verify commands exit=0 (differential-tests 10/10, differential-cli load-diff 107/107 proved `rd-34b3bc955386953b` + step-diff 8/8 proved `rd-37374fa50d1f289e`, doc-checks clean, plan-status-check receipt integrity PASS); implementation matches pinned Current Baseline exactly (six closed step kinds, closed keys of `runtime-trace-v1`/`runtime-load-diff-v1`/`runtime-step-diff-v1`, `runId=rd-+sha256(canonicalJson(input))[0:16]`, 8 reasons, 5 aliases, approx/witness rules + independent fail-loud replay, missing/empty/zero-denominator → skipped never proved, CLI exit 2/1/0, `analyzed/` write refusal, no timestamps, byte-identical rerun); owner doc present tense with 5/5 pinned contract bullets transcribed verbatim and ①③ STILL `harness-pending` with only KMS-side conclusion pointers in pointer column; `analyzed/` and golden fixtures untouched, sibling corpus/xdef read-only, whole-file ownership; payload=ae040188a8747c7306012df2a23875964e63c2a127b9dd9fa813a462e673914d ownership=whole-files #audit-wi9-2026-12-27-1615-m4-wi9-runtime-differential-plan-1-a3f7c219
  - Record-note assessment: no `docs/bugs/` bug note and no `docs/lessons/` lesson warranted — no live product defect (all self-test findings fixed in first implementation pass; the ①③ `harness-pending` discipline is a deliberate cross-repo ownership boundary, not a defect), and the verbatim contract transcription, skipped-never-proved rule, deterministic input-hash `runId` and `analyzed/` refusal are direct applications of existing WI4/WI7/WI16 precedents rather than a new cross-session practice failure.
  - Audit payload paths (13): `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-27.md`, `docs/plans/analysis-capability-supremacy/2026-12-27-1615-m4-wi9-runtime-differential-plan.md`, `docs/roadmaps/analysis-capability-supremacy-roadmap.md`, `tools/fsm-lib/runtime-differential-cli.mjs`, `tools/fsm-lib/runtime-differential.mjs`, `tools/tests/fixtures/fsm-runtime-differential/{load-snapshot.json,model-strict.fsm.xml,model-swallow.fsm.xml,trace-divergent.json,trace-swallow.json,trace-valid.json}`, `tools/tests/fsm-runtime-differential.test.mjs`.

## Deferred But Adjudicated

### wf/task 差分 ④–⑨ 与 Bean 守卫穷举

- Classification: `out-of-scope improvement`（另立 WI10 计划）
- Why Not Blocking Closure: 本 WI 交付运行时差分 ①③；④–⑨ 与守卫对账由 WI10 单独交付。
- Successor Required: `yes` (M4-WI10)
