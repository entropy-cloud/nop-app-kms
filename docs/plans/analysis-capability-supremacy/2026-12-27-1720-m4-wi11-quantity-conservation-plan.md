---
status: active
mission: analysis-capability-supremacy
work-item: M4-WI11
verify: [quantity-tests, quantity-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1720-m4-wi11-quantity-conservation-plan 量恒等式、活性与多实体编排判定

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M4-WI11（Autonomy: research-only 起步; deps: WI5 已交付 e5cbbac, WI10 已交付 e146f48）；`docs/design/fsm-proof-toolchain.md` §6/§10
> Related: `tools/check-model-consistency.mjs` MC-09、`tools/semantic-core/verdict.mjs`、`tools/fsm-lib/{report,graph-proofs,invariants}.mjs`

## Current Baseline

- `check-model-consistency` MC-09 仅对凭证模板借贷做静态多重集平衡（`balanced|unproven|vacuous|invalid`），尚未推广到全域量守恒与带乘子归纳不变量证书；`docs/design/fsm-proof-toolchain.md` §6 明确「量恒等式 / 线性不变量证书、时序与活性义务、多实体与编排健全性属后续扩展面」。
- 已具备可复用判定基础设施：WI4 `tools/semantic-core/verdict.mjs` 四值 verdict + BigInt 精确有理数 + 独立 witness 重放；WI5 装配/MUS；WI9/WI10 运行时差分与四态 + approx/polarity 门禁；`tools/fsm-lib/graph-proofs.mjs` 五个图性质（可达/无死锁/终态封闭/可终结/迁移 id 唯一）。
- 本 WI autonomy=`research-only 起步`：先交付**独立只读判定工具 + 负例夹具 + owner doc 增量**的研究性判定面，不修改 `check-model-consistency.mjs` MC-09 生产检查器的判定口径（生产接线另行裁决）；不写 `analyzed/`、不改 `check-report-v1` 封闭键。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - 五类可判定义务封闭集：`quantity-conservation`（全域量守恒带乘子归纳不变量证书；乘子为 BigInt 有理数，零乘子不得冒充证书）、`liveness-fairness`（活性/公平/时序性质，限有限状态图上 CTL/LTL 子集的可判定片段）、`multi-entity-atomicity`（多实体交错原子性）、`authorization-segregation`（授权与职责分离）、`wf-net-soundness`（WF-net 编排健全性：可达终态、无死迁移、无死锁、良性Completed-token 消耗）。
  - `obligation-input-v1` 顶层封闭键 `{schema, obligations}`；每项 `{id, kind, subject, model, claim, initial, invariant?}`，`kind` 必属上述五类，`model` 为图/多重集声明，`claim` 为规范断言，`initial` 为初始状态，`invariant?` 为量守恒候选乘子向量（`{stateKey, multipliers, balance}`）。
  - `obligation-verdict-v1` 顶层封闭键 `{schema, runId, obligations, summary}`；`runId = qc- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；每行封闭键 `{id, kind, verdict, reason, approx, polarity, certificate?, witness?}`：`verdict ∈ proved|violated|unprovable|skipped`，`reason` 封闭集 `missing-model|empty-domain|bound-exceeded|non-inductive-invariant|zero-multiplier|counterexample-found|liveness-failed|atomicity-broken|segregation-violated|wf-net-unsound|unsupported-claim`；`approx ∈ exact|over|under`，`polarity ∈ safety|reach`；`certificate` 仅 `proved` 时可带（量守恒归纳证书含非负非零乘子向量与归纳步骤证明；其余类别不得带量守恒证书）；`witness` 仅 `violated` 时可带可独立重放反例（状态/迁移序列或 token 多重集），`unprovable/skipped` 禁带 witness；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, certificateCount, witnessCount}`；零分母/缺 model 一律 `skipped`，绝不报 `proved`。
  - CLI `node tools/quantity-obligations.mjs --input <json> [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated ∧ approx:exact` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；其余 exit 0。

## Goals

1. 在 `docs/design/fsm-proof-toolchain.md` 增补「量守恒、活性与多实体编排判定」规范段（现在时），照录 pinned 封闭契约、五类义务可判定边界、归纳不变量证书与反例独立重放纪律、与 WI4 四值 verdict / WI10 approx-polarity 门禁的一致性；明确本 WI 为独立研究判定面，不改 MC-09 生产口径。
2. 新增 `tools/quantity-obligations.mjs`：对五类义务逐项判定，输出 `obligation-verdict-v1` 封闭报告；量守恒必须提供非零非负乘子向量与归纳步骤才可得 `proved`（零乘子/非归纳一律拒绝）；`violated` 带可独立重放反例，`unprovable/skipped` 禁带；零分母/缺 model 忠实 `skipped`。
3. `tools/tests/fixtures/quantity-obligations/` 落五类正例与每类负例夹具；`tools/tests/quantity-obligations.test.mjs` 覆盖五类正反例、归纳证书验证/零乘子拒绝、反例独立重放 fail-loud、零分母 skipped、确定性与拒写保护；四项 verify 全绿。

## Non-Goals

- 不修改 `tools/check-model-consistency.mjs` MC-09 生产判定口径、不写 `analyzed/`、不改 `check-report-v1`。
- 不实现 WI12 派生家族或 WI19 服务投影；不做无限状态空间一般活性证明（超上界忠实 `unprovable(bound-exceeded)`）。

## Task Route

- Type: `architecture research + implementation`（独立判定面 + 负例夹具，owner doc 增量）
- Owner Docs: `docs/design/fsm-proof-toolchain.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`tools/tests/fixtures/quantity-obligations/`；报告写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `quantity-tests` = `node --test tools/tests/quantity-obligations.test.mjs`
  - `quantity-cli` = `node tools/quantity-obligations.mjs --input tools/tests/fixtures/quantity-obligations/valid.json --out _tmp/wi11/valid.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1720-m4-wi11-quantity-conservation-plan.md`

## Phase 1 — 规范增量与契约固定

Targets: `docs/design/fsm-proof-toolchain.md`
Skill: none

- [x] Add: 「量守恒、活性与多实体编排判定」规范段（现在时），照录 Current Baseline 五类义务、`obligation-input-v1` / `obligation-verdict-v1` 封闭键、归纳证书/反例重放与 CLI exit 表，声明研究判定面不改 MC-09 生产口径（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；无历史叙述，无生产口径改动。

## Phase 2 — 判定器与五类正负例夹具

Targets: `tools/quantity-obligations.mjs`, `tools/tests/fixtures/quantity-obligations/{valid,invalid,empty}.json`
Skill: none

- [x] Add: 五类义务判定器、非零非负乘子归纳不变量证书校验、反例独立重放 fail-loud、四值 verdict/封闭 reason/approx/polarity、零分母 skipped、`runId`/确定性/拒写 `analyzed/`、CLI exit 表。
- [x] Add: 五类正例与每类负例夹具 + 空分母夹具。
- [x] Proof: `quantity-cli` 实跑正例与负例。

Exit Criteria:

- [x] 量守恒无有效归纳证书不得 `proved`；`violated` 反例可独立重放；`unprovable/skipped` 无 witness。
- [x] 零分母/缺 model 忠实 `skipped`；报告确定性无时间戳。

## Phase 3 — 测试与日志

Targets: `tools/tests/quantity-obligations.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/quantity-obligations.test.mjs` 覆盖五类正反例、归纳证书/零乘子/非归纳拒绝、反例重放 fail-loud、零分母 skipped、确定性与拒写保护、CLI exit 表；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi11

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1720-m4-wi11-quantity-conservation-plan-1-32e674eb to review-wi11
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1720-m4-wi11-quantity-conservation-plan-1-32e674eb
  3 阶段单结果面、冷启动自足：Current Baseline 照录 pinned 封闭契约（五类可判定义务、`obligation-input-v1`/`obligation-verdict-v1` 封闭键、BigInt 有理数乘子非零非负归纳证书规则、`runId=qc-+sha256(canonicalJson(input))[0:16]` 确定性无时间戳、反例独立重放与 `unprovable/skipped` 禁带 witness、CLI exit 2/1/0 表）并要求 Phase 1 owner doc 只能照录不得改写，与 WI4 四值 verdict + BigInt 精确有理数 + 独立 witness 重放、WI9/WI10 approx/polarity 门禁及 `tools/fsm-lib/{graph-proofs,invariants,report}.mjs` 基础设施一致；明确 `research-only 起步` 边界（独立只读判定面 + 负例夹具 + 现在时 owner doc 增量，不改 `check-model-consistency.mjs` MC-09 生产口径、不写 `analyzed/`、不改 `check-report-v1`，生产接线列 `Deferred But Adjudicated`）；四项 verify 键绑定真实命令，deps WI5 (`e5cbbac`) 与 WI10 (`e146f48`) 在 roadmap 均 `[x]`；受保护区域、反偷懒措辞均合规。格式门 `node tools/plan-status.mjs --check` receipt integrity PASS。

## Verification

- pass quantity-tests wi11-tests-10of10 exit=0 payload=12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535
- pass quantity-cli qc-f8ed63a02a168600 exit=0 payload=12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535
- pass doc-checks wi11-doc-checks exit=0 payload=12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535
- pass plan-status-check wi11-plan-status exit=0 payload=12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535
- payload 12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535 base=9186c0c83da2f70184ae8ae7894a9c982ffd9526 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1720-m4-wi11-quantity-conservation-plan.md","tools/quantity-obligations.mjs","tools/tests/fixtures/quantity-obligations/empty.json","tools/tests/fixtures/quantity-obligations/invalid.json","tools/tests/fixtures/quantity-obligations/valid.json","tools/tests/quantity-obligations.test.mjs"]

## Closure

- dispatch audit #audit-wi11-2026-12-27-1720-m4-wi11-quantity-conservation-plan-1-ed9f7043 to audit-wi11
- accepted #audit-wi11-2026-12-27-1720-m4-wi11-quantity-conservation-plan-1-ed9f7043: 独立 closure audit PASS：四项 verify 实跑全 exit=0（10/10 tests、5/5 proved 且 certificateCount=1 仅 quantity-conservation、5 violated + 2 unprovable 且 witnessCount=5、6/6 skipped、--strict invalid exit 1）；五类义务/封闭键/11 reason/approx-polarity/BigInt 有理数非负非零乘子归纳证书/独立重放 fail-loud/零分母拒绝/无时间戳 runId/analyzed/ 拒写/CLI exit 2-1-0 均符合 pinned Current Baseline；owner doc 现在时且契约逐字照录，明示不改 MC-09 生产 verdict；check-model-consistency.mjs、analyzed/、golden fixtures 零改动；payload=12b556597c7311c3b14ea85e650dce291c4574340951beb181003947441f2535 ownership=whole-files #audit-wi11-2026-12-27-1720-m4-wi11-quantity-conservation-plan-1-ed9f7043
  Record-note 评估：无 `docs/bugs/` bug note（无流入已报告结果的存活产品缺陷，零分母 fail-loud 与自测首轮修复均属设计/实现内闭环）；无 `docs/lessons/` lesson（封闭键照录、输入哈希 runId、BigInt 有理数归纳证书、四值 verdict + 独立 witness fail-loud 重放、skipped 纪律与 `analyzed/` 拒写均为 WI4/WI9/WI10 既有先例直接落实，未出现新的跨会话重复错误模式）。

## Deferred But Adjudicated

### MC-09 生产检查器接线

- Classification: `out-of-scope improvement`（待独立裁决后接线）
- Why Not Blocking Closure: 本 WI 为 research-only 起步的独立判定面与负例夹具；把全域量守恒/活性/编排并入生产 MC-09 口径需独立契约变更裁决。
- Successor Required: `yes` (独立裁决后的生产接线计划)
