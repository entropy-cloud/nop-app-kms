---
status: active
mission: analysis-capability-supremacy
work-item: M5-WI12
verify: [family-tests, family-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1735-m5-wi12-derived-family-plan 派生家族与影子实体建模

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M5-WI12（Autonomy: plan-first; deps: WI5 已交付 e5cbbac, WI8 已交付 9186c0c；同源复用 `erp-change-impact` WI10 已交付 `tools/model-surface-report.mjs` 与三份报告）；`docs/architecture/knowledge-query.md`
> Related: `tools/model-surface-report.mjs`、`tools/change-plan.mjs`、`tools/data/{derived-family,shadow-entities,layout-override}-report.json`、`tools/field-impact.mjs`

## Current Baseline

- `erp-change-impact` WI10 已交付只读 `tools/model-surface-report.mjs` 与三份确定性报告：`derived-family-report-v1`（368×9=3312 派生槽，3282 present / 353 完整 / 15 InputBean 路径漂移）、`shadow-entities-report-v1`（113 影子 → 23 目标，unresolved=0，逐条字段差集）、`layout-override-report-v1`（241 `<layout x:override="replace">` 漏显清单 + 241/242 差值归因）。
- `change-plan.mjs`（erp-change-impact WI6）已输出 P/D/F/V 四集合，但 D 集合的 codegen 派生边、非派生手写覆盖、一次性生成与每次重生成、影子实体与 VFS Delta 层叠尚未收束到**统一显式模型**与单一 P/D/F/V 投影命令；`analyzed/` 只读消费。
- 本 WI 标 `plan-first`；不重建 `analyzed/`、不写 sibling ERP 仓、不修改既有三份报告字节内容（作为只读输入消费）。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `derived-family-model-v1`（JSON）顶层封闭键 `{schema, runId, sourceHeads, nodes, edges, sets}`；`runId = df- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`sourceHeads` 为 `derived-family-report.json` / `shadow-entities-report.json` / `layout-override-report.json` / `artifact-graph.sqlite` 的内容哈希；`nodes` 为 `{id, kind, generation, derivable, provenance}` 数组（`kind ∈ codegen|hand-override|shadow|vfs-delta`，`generation ∈ once|every-regen|not-generated`）；`edges` 为 `{from, to, kind, provenance, epistemic}`（`kind ∈ derives-from|overrides|shadows|delta-overrides`，`epistemic ∈ measured|heuristic`）；`sets` 封闭键 `{P, D, F, V}`，每集合为 `{id, reason, evidence}` 数组，`P`=必须手改集、`D`=重新生成集、`F`=依赖影响集、`V`=验证义务集。
  - 标准变更输入 `derived-change-input-v1`：顶层封闭键 `{schema, familyModelPath, change}`；`change` 封闭键 `{kind, entity, field?}`，`kind` 封闭集 `add-column|add-state-transition|add-action|override-delta-bean|add-config-key`；对 `add-column` 等标准变更输出 P/D/F/V 四集合，逐项附证据面与 epistemic；`D` 必须区分 `every-regen` 与 `once`（一次性生成标 `generation: once` 且不误列为每次重生成）。
  - CLI `node tools/derived-family.mjs --model <derived-family-report.json> --shadows <shadow-entities-report.json> --layouts <layout-override-report.json> --change <change.json> [--graph <artifact-graph.sqlite>] [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且 `P` 或 `D` 为空（零分母）exit 1；正常 exit 0。

## Goals

1. 在 `docs/architecture/knowledge-query.md` 增补「Derived Family And Shadow Entity Model」规范段（现在时），照录 pinned `derived-family-model-v1` / `derived-change-input-v1` 封闭契约、P/D/F/V 语义、generation 分类、`analyzed/` 只读与三份既有报告零字节改动边界。
2. 新增 `tools/derived-family.mjs`：只读消费三份既有报告 + 统一工件图（可选），建立 `derived-family-model-v1` 显式模型（codegen 派生边、`x:override="replace"` 手写覆盖、一次性/每次重生成、影子实体、VFS Delta 层叠），对标准变更输出 P/D/F/V 四集合与可复核证据面；`--strict` 零分母 fail-loud，拒写 `analyzed/`。
3. `tools/tests/derived-family.test.mjs` + 夹具覆盖三报告消费、四类节点/四类边、五类标准变更、`every-regen` vs `once` 区分、P/D/F/V 守恒与证据、确定性、拒写保护；四项 verify 全绿。

## Non-Goals

- 不修改 `tools/data/{derived-family,shadow-entities,layout-override}-report.json` 或 `tools/model-surface-report.mjs`（只读消费）；不写 `analyzed/` 或 sibling ERP 仓。
- 不实现 WI13 变更模式库扩展（已有五类模式，WI13 负责对话路产出与关闭 cross-roadmap WI6）与 WI14 git 召回基准。

## Task Route

- Type: `implementation-only change`（新只读建模工具 + owner doc 增量）
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`tools/data/{derived-family,shadow-entities,layout-override}-report.json`、`packages/kms-search/index-data/artifact-graph.sqlite`、`tools/tests/fixtures/derived-family/`；输出写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `family-tests` = `node --test tools/tests/derived-family.test.mjs`
  - `family-cli` = `node tools/derived-family.mjs --model tools/data/derived-family-report.json --shadows tools/data/shadow-entities-report.json --layouts tools/data/layout-override-report.json --change tools/tests/fixtures/derived-family/add-column.json --out _tmp/wi12/family.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1735-m5-wi12-derived-family-plan.md`

## Phase 1 — 规范增量

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Derived Family And Shadow Entity Model」规范段（现在时），照录 Current Baseline 的 `derived-family-model-v1` / `derived-change-input-v1` 封闭契约、P/D/F/V 与 generation 语义、三份既有报告零字节改动边界（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — `tools/derived-family.mjs` 模型与 P/D/F/V 投影

Targets: `tools/derived-family.mjs`, `tools/tests/fixtures/derived-family/{add-column,add-state-transition,add-action,override-delta-bean,add-config-key}.json`, `tools/tests/derived-family.test.mjs`
Skill: none

- [x] Add: 三份报告 + 工件图只读装载、`derived-family-model-v1` 四类节点/四类边、`P/D/F/V` 四集合投影（区分 `every-regen`/`once`）、证据面与 epistemic、确定性无时间戳、`runId`、拒写 `analyzed/` 与 CLI exit 表。
- [x] Proof: 五类标准变更夹具实跑与测试。

Exit Criteria:

- [x] P/D/F/V 逐项带证据且零分母 `--strict` fail-loud；三份既有报告零字节改动。
- [x] 报告确定性与 `analyzed/` 零写入。

## Phase 3 — 回归与日志

Targets: `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要；四项 verify 全绿。
- [x] Proof: `family-tests` / `family-cli` / `doc-checks` / `plan-status-check` 全 exit 0，且 `git diff --exit-code HEAD -- tools/data/derived-family-report.json tools/data/shadow-entities-report.json tools/data/layout-override-report.json` = 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；三份既有报告零字节改动；`No log entry required` 之外无额外文档更新。

## Execution

- Executor: exec-wi12

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1735-m5-wi12-derived-family-plan-1-a3f7c29e to review-wi12
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1735-m5-wi12-derived-family-plan-1-a3f7c29e
  独立冷启动草稿复核：格式门 `node tools/plan-status.mjs --check` receipt integrity PASS；3 阶段单结果面（规范增量 → 统一模型与 P/D/F/V 投影 → 回归日志），Current Baseline 照录 pinned 封闭契约 `derived-family-model-v1` / `derived-change-input-v1`、4 类节点（`codegen|hand-override|shadow|vfs-delta`）/4 类边（`derives-from|overrides|shadows|delta-overrides`）、`P/D/F/V` 语义、`generation ∈ once|every-regen|not-generated` 一次性生成与每次重生成区分、`runId = df- + sha256(canonicalJson(input))[0:16]` 无时间戳确定性、CLI exit 2/1/0 表，并要求 Phase 1 owner doc 只照录不改写，冷会话可无聊天记忆实现；明确只读复用 WI10 `tools/model-surface-report.mjs` 与三份 `tools/data/{derived-family,shadow-entities,layout-override}-report.json`（368×9=3312 槽 3282 present / 353 完整 / 15 InputBean 路径漂移、113 影子→23 目标 unresolved=0、241 漏显与 241/242 归因），不重建报告、不写 `analyzed/` 与 sibling ERP 仓、不改 `change-plan.mjs` 与三报告字节；四项 verify 键绑定真实命令（与 `docs/context/project-context.md` 一致），`family-cli` 输出 `_tmp/wi12/family.json` 且提供 `git diff --exit-code HEAD -- <三报告>` 零改动证明；deps WI5 (`e5cbbac`) 与 WI8 (`9186c0c`) 在 roadmap 均 `[x]`，WI13/WI14 列 `Deferred But Adjudicated`；无反偷懒禁词、受保护区域与独立性合规；status draft→active。

## Verification

- pass family-tests df-wi12-family-tests exit=0 payload=562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a
- pass family-cli df-2e8b696c77d9f31a exit=0 payload=562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a
- pass doc-checks df-wi12-doc-checks exit=0 payload=562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a
- pass plan-status-check df-wi12-plan-status exit=0 payload=562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a
- payload 562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a base=5e1341687131ea7507cd2d52c95b65dd7e213112 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1735-m5-wi12-derived-family-plan.md","tools/derived-family.mjs","tools/tests/derived-family.test.mjs","tools/tests/fixtures/derived-family/add-action.json","tools/tests/fixtures/derived-family/add-column.json","tools/tests/fixtures/derived-family/add-config-key.json","tools/tests/fixtures/derived-family/add-state-transition.json","tools/tests/fixtures/derived-family/override-delta-bean.json"]

## Closure

- dispatch audit #audit-wi12-2026-12-27-1735-m5-wi12-derived-family-plan-1-b7c3e19a to audit-wi12
- accepted #audit-wi12-2026-12-27-1735-m5-wi12-derived-family-plan-1-b7c3e19a: PASS — independent closure audit verified all checkboxes [x], `## Execution` = `- Executor: exec-wi12`, all four verify keys with exit=0 pass lines, empty `## Closure` pre-audit; re-ran all four verify commands exit=0 (family-tests 7/7, family-cli `df-2e8b696c77d9f31a` 3199 nodes / 3877 edges P=3 D=9 F=4 V=8, doc-checks clean, plan-status-check receipt integrity PASS), all five standard change fixtures P/D/F/V per log (add-column 3/9/4/8 with D=7 every-regen + 2 once; add-state-transition 3/2/5/4; add-action 2/1/5/3; override-delta-bean 2/1/4/2; add-config-key 2/1/3/3), `git diff --exit-code HEAD -- tools/data/{derived-family,shadow-entities,layout-override}-report.json tools/model-surface-report.mjs` = 0; implementation matches pinned Current Baseline (`derived-family-model-v1` / `derived-change-input-v1` closed keys, 4 node kinds / 4 edge kinds / 3 generations, P/D/F/V each `{id,reason,evidence}`, `runId=df-+sha256(canonicalJson({changeInput,sourceHeads}))[0:16]` with canonical input contract, deterministic no timestamps, `analyzed/` write refusal, `--strict` zero-denominator exit 1, CLI exit 2/1/0); owner doc present tense with pinned contract verbatim, `npm run check:docs` clean, `analyzed/` untouched, whole-file ownership; payload=562c59e9bf59f4136bdf8740603ba1dd375a3ad90471c92a4fd41319d90bc44a ownership=whole-files #audit-wi12-2026-12-27-1735-m5-wi12-derived-family-plan-1-b7c3e19a
  Record-note assessment: no `docs/bugs/` bug note warranted (no live product defect; all self-test issues caught and fixed within this plan's first implementation pass, measured shadow/layout/InputBean drift is faithful data-plane evidence); no `docs/lessons/` lesson warranted (verbatim pinned contract transcription, input-hash runId, zero-denominator fail-loud, and `analyzed/` write refusal are direct applications of WI8/WI10/WI11 precedents, no new repeated cross-session error pattern).

## Deferred But Adjudicated

### 变更模式库校准与 git 召回基准

- Classification: `out-of-scope improvement`（另立 WI13/WI14 计划）
- Why Not Blocking Closure: 本 WI 建立显式派生家族模型与 P/D/F/V 投影；模式库关闭 cross-roadmap WI6 与 git 真值召回基准属 WI13/WI14。
- Successor Required: `yes` (M5-WI13, M5-WI14)
