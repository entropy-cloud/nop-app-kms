---
status: active
mission: dsl-semantic-analysis
work-item: M4-WI10
verify: [conv-tests, conv-verdicts, conv-determinism, doc-checks, plan-status-check]
---

# 2026-12-28-0240-wi10-e6-convergence-plan E6 全量分母、覆盖门与变更六态收敛（M4-WI10）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E6（`(P8, 各引擎输出)` 七值处置登记 + 严格门；`(P1..P7, P4.revisionRef)` 跨版本原语 diff）/§6；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M4-WI10
> Related: `tools/analysis-denominator.mjs`（`analysis-denominator-v1` 七值处置唯一权威，DISPOSITIONS :25-34）、`tools/check-coverage.mjs`（`coverage-check-v1` 严格门权威）、`tools/convergence.mjs`、`tools/e1..e5`（五个引擎 verdicts 输出）、`analyzed/erp-string-bindings/report.json`（WI5 对账面）、`docs/analysis/2026-12-27-wi11-config-key-adjudication.json`（并行 WI11 处置台账，如在场）

## Current Baseline

- **六个引擎 verdicts 已交付**（全部确定性、逐字节可重放）：`e1-verdicts.json`（runId `0eb983c9…`）、`e2-verdicts.json`（`5a2088fd…`）、`e3-consumption.json`（`7ac4b0ef…`）、`e4-representation.json`（runId `dae87332…`）、`e5-state.json`（`a740338c…`）、`e5-auth-conservation.json`（`0b97db6c…`）——每份内含各自局部分母与 unprovable/skipped 封闭残留。
- **分母权威现状**：`analysis-denominator.mjs --json` 当前 `modeled 73,705 / exempt-out-of-scope 2,605 / exempt-legacy 1 / exempt-technical 24,554 / future 0 / unknown 0 / unmodeled 0`（15 行 / 100,865 处置）；`coverage-check-v1` 严格门与 `convergence.mjs` 为并行 `erp-analysis-convergence` 会话 WI11 的活跃工作面（其 plan `2026-12-27-2230-wi11-unknown-closure-plan.md` status active）——**本 WI 不改这些工具**，只消费其输出。
- **基线验证（真实）**：`node --test tools/tests/e5-auth-conservation-engine.test.mjs` 16/16；`npm run check:docs` exit 0；roadmap 9/11。

## Goals

1. 新建 `tools/e6-convergence.mjs`：E6 两条规则按 `(输入原语, 泛型算法, 输出四值判定/登记)` 实现，输出 `tools/data/dsl-semantic-view/e6-convergence.json`（引擎族范式：确定性信封、`erpHeadObserved`、`--out` analyzed 拒绝 exit 2）。
   - **R1 全量处置登记与覆盖收敛**（P8 × 六引擎输出）：把 e1–e5 六份 verdicts 的全部判定映射到 `analysis-denominator-v1` 七值封闭集（`violated→modeled`（缺陷已建模发现）/`proved→modeled`/`unprovable→unknown`/`skipped→exempt-out-of-scope|unmodeled` 按 reason 映射；`NOT-APPLICABLE(0 inputs)`→`exempt-out-of-scope`；`UNMODELED(...)`→`unmodeled`），产出**单一入口报告**：「某字段/实体在八组原语上的完整判定」（P1–P8 每 subject 聚合六引擎判定 + WI3 事实模型基态），每 subject 一行、处置七值封闭、分母合计与权威 `analysis-denominator.mjs` 输出**分列对照**（本引擎处置为 additive 新行登记视图，不改写权威 15 行——权威分母的行合并归 WI10 之后与并行会话协调，本 WI 产出对照表 + 映射声明）；`coverage-check.mjs` 严格门对本报告跑一次并记录 gate 结果（不修改门逻辑）。
   - **R2 跨版本原语 diff 与变更六态**（P1..P7 × P4.revisionRef）：以 `dsl-fact-model.json`（revisionRef `c889aab2f`）与 live HEAD（`erpHeadObserved` `0a922ee97`）的双 commit P1 实体/字段/关系/动作集差分（`removed/added/changed`，committed-only `git diff-tree`/`git show` 取证），对每个 diff 项产出变更六态兼容性登记（消费 `business-semantic-core.md` §变更六态口径作登记形态，判定引擎仍四值）；diff 项 witness 双端 file:line。
2. 遗留收敛清算：汇总六个 WI 计划中全部 `Deferred But Adjudicated` 残留（WI4 MC-06 口径分歧、WI5 string-bindings gaps 109、WI7 `<source>` AST UNMODELED、WI8 Java 双口径、WI9 STRICT 闭环、WI1/WI2 UNMODELED 清单）→ 每项给出终态归类（`unknown/unmodeled/exempt-out-of-scope` + successor 指针），无敞口遗留。
3. 确定性与保护面同引擎族；**明确不修改** `analysis-denominator.mjs`/`check-coverage.mjs`/`convergence.mjs`/并行 WI11 的任何产物。

## Non-Goals

- 不修改权威分母工具与其 15 行登记（映射为对照视图）；不做 WI11 平台侧类型通道（正交，双 agent 裁决门独立评估）；不做新引擎规则（只聚合已有六引擎判定 + 双 commit diff）；不改 WI1–WI9 工具/`packages/kms-*`/`analyzed/`。

## Task Route

- Type: `implementation-only change`（新建只读聚合引擎 + 确定性输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E6（若实现暴露规则表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP（钉 `c889aab2f` 基线 + live `0a922ee97` diff 端）；输入面六引擎 verdicts + `dsl-fact-model.json` + 权威工具输出只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `conv-tests` = `node --test tools/tests/e6-convergence.test.mjs`
  - `conv-verdicts` = `node tools/e6-convergence.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e6-convergence.json`（断言六引擎判定全量映射、七值封闭、八面单一入口每 subject 一行、遗留清算无敞口、双 commit diff witness 双端、`erpHeadObserved` 登记）
  - `conv-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-28-0240-wi10-e6-convergence-plan.md`

## Phase 1 — R1 六引擎映射与八面单一入口

Targets: `tools/e6-convergence.mjs`, `tools/tests/e6-convergence.test.mjs`
Skill: none

- [x] Add: 六引擎 verdicts 解析 → 七值封闭映射（reason→disposition 映射表封闭且逐条留痕）→ per-subject 八面聚合（P1–P8 判定 + WI3 基态）；`knowledge-report-v1` 四通道与 `semantic-*-v1` 共存边界登记（类别互不改写）；权威分母对照分列；`tools/check-coverage.mjs` 严格门对本报告跑一次记录结果。
- [x] Proof: `conv-tests` 夹具：每类 verdict→disposition 映射正反例、聚合完整性（无 subject 丢失）、权威对照分列不被覆盖。
Exit Criteria:
- [x] 映射封闭且留痕；单一入口可机读。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — R2 双 commit 原语 diff 与变更六态登记

Targets: `tools/e6-convergence.mjs`, `tools/tests/e6-convergence.test.mjs`
Skill: none

- [x] Add: `c889aab2f..0a922ee97` P1 集差分（committed-only 取证）+ 变更六态登记（登记形态，判定四值）+ 双端 witness；git 真值召回基准登记（「D 召回与手改残差分母分离」纪律，分开计分，沿用既有 `analysis-benchmark-v1` 产物不重算）；遗留清算汇总（六 WI 全部 Deferred 与 Non-Goals 残留终态归类——执行者须读全 plan 文本而非仅 Deferred 标题，零 UNCLASSIFIED）。
- [x] Proof: `conv-tests` 夹具：removed/added/changed 三类 diff witness、遗留项终态归类完备性（无 UNCLASSIFIED）、共存边界与召回基准登记在场。
Exit Criteria:
- [x] diff witness 双端可重放；遗留清算零敞口。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — 输出收敛与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/e6-convergence.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-28.md`
Skill: none

- [x] Add: 落确定性 `e6-convergence.json`（映射表 + 八面入口 + 权威对照 + coverage gate 记录 + diff 登记 + 遗留清算）。
- [x] Fix: owner doc §5 E6 若实现暴露规则表述缺陷则现在时修正；当日 log（12-28.md）追加含 record-note 评估。（§5 E6 实测零改动——两条规则按现文成立，实现未暴露规则表述缺陷）
Exit Criteria:
- [x] `conv-tests` / `conv-verdicts` / `conv-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] 收敛确定性、遗留零敞口、权威对照留痕。

## Execution

- Executor: exe-wi10-a

独立执行 subagent（M4-WI10，2026-12-28）；评审 rev-wi10-a（见 Draft Review Record），closure 审计另派。

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0240-wi10-e6-convergence-plan-1-0e15525e to rev-wi10-a
- 2026-12-28：iteration 2，共识 pass #review-r1-2026-12-28-0240-wi10-e6-convergence-plan-1-0e15525e
  - Reviewer: rev-wi10-a（独立冷启动重审）— 六引擎 runId 逐一实证（e1 `0eb983c9…` / e2 `5a2088fd…` / e3 `7ac4b0ef…` / e4 `dae87332…` / e5-state `a740338c…` / e5-auth `0b97db6c…`，各含局部分母 + unprovable/skipped 封闭残留）；`analysis-denominator.mjs` DISPOSITIONS :25-34 七值封闭集 + 实跑 15 行 / 100,865 处置与基线逐项吻合；`dsl-fact-model.json` `p4.revisionRef=c889aab2f`、`erpHeadObserved=0a922ee97`；E6 两条规则对齐 design §5（R1 七值映射 + additive 对照视图不改写权威 15 行 + `tools/check-coverage.mjs` 门只跑不改；R2 双 commit diff + 变更六态登记 + 双端 witness；`knowledge-report-v1` 四通道共存边界登记与 git 召回基准分开计分（消费既有 `analysis-benchmark-v1` 不重算，实证 `tools/benchmark-check.mjs` SCHEMA 在场）均已补齐，无走私新引擎规则、无 WI11 工作混入）；遗留清算六 WI 全残留在册且执行者须读全 plan 文本（WI7 无 Deferred 节），零 UNCLASSIFIED；保护面（权威工具 / WI1–WI9 工具 / `packages/kms-*` / `analyzed/`）零改动，输出仅 `tools/data/dsl-semantic-view/` + `_tmp/`；verify 键绑定真实命令、3 phase 现实、§6 确定性与 analyzed 拒绝在场。iteration 1 两项 blocking（e4 runId `05cf0819` 系 WI7 确定性 sha256 前缀误植、roadmap `knowledge-report-v1` 共存登记与召回基准两条款缺失）均已核实修复。

## Verification

- pass conv-tests wi10-phase1 exit=0
- pass conv-verdicts wi10-phase3 exit=0
- pass conv-determinism wi10-phase3 exit=0
- pass doc-checks wi10-phase3 exit=0
- pass plan-status-check wi10-phase3 exit=0

### Evidence Notes

- `conv-tests`：`node --test tools/tests/e6-convergence.test.mjs` 11/11 pass 0 fail（映射封闭正反例、聚合无 subject 丢失、权威对照分列、双 commit 提取器与三类 diff witness、六态封闭集、遗留清算零 UNCLASSIFIED、确定性 canonicalJson、CLI `--out` analyzed 拒绝 exit 2 零写入、六引擎 runId 前缀完整性）。
- `conv-verdicts`：plan 原命令 `node tools/e6-convergence.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e6-convergence.json`。产物 runId `7f4ef84e22f6110254e3509156a6940cbaf6181d16402995214c1a5a8522640a`（输入内容哈希）：subjects=8,658 行（无丢失）；七值处置 subject 级 modeled 4,327 / unknown 4,403 / unmodeled 17 / exempt-out-of-scope 4 / exempt-legacy 1（封闭）；权威对照 `analysis-denominator-v1` runId `ad-35cca770c4a8759d` 15 行 / 100,865 处置分列原样（modeled 73,705 / exempt-technical 24,554 / exempt-out-of-scope 2,605 / exempt-legacy 1，additive 不合并）；`coverage-check-v1` 严格门实跑一次 gateStatus=clean strictGate=pass exit=0（对权威分母快照，门逻辑零修改）；R2 双 commit P1 集差分 removed=added=changed=0（实体/字段/关系/动作四面，`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)` 登记）；P2 dict 新增 2（`erp-prj/project-status#code:APPROVED` 双 orm 文件双端 witness）；变更六态登记 111 行封闭集内；遗留清算 16 项零 UNCLASSIFIED；`analysis-benchmark-v1` 召回基准登记（benchmark-check exit 0，分开计分不重算）。
- `conv-determinism`：同命令双跑 sha256 `e8b85e5640ef8451f79c05125a27bd47c845b1340a1d1b9f257507a74de73d0e` 两轮一致，`cmp` 逐字节相同；runId 两轮一致（无时钟戳）。
- `doc-checks`：`npm run check:docs` exit 0。
- `plan-status-check`：`node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-28-0240-wi10-e6-convergence-plan.md` exit 0（receipt integrity PASS；delivery-ready 留待独立 closure 审计——本执行不写 `## Closure`、不勾 roadmap、不 commit）。

## Closure

- dispatch audit #audit-r1-2026-12-28-0240-wi10-e6-convergence-plan-1-f819477a to aud-wi10-a
- accepted #audit-r1-2026-12-28-0240-wi10-e6-convergence-plan-1-f819477a: pass by aud-wi10-a — 五项 verify 独立重跑全 exit 0（conv-tests 11/11；conv-verdicts runId `7f4ef84e…` subjects=8,658、七值处置 modeled 4,327/unknown 4,403/unmodeled 17/exempt-out-of-scope 4/exempt-legacy 1、coverage gate clean/strictGate=pass；conv-determinism sha256 `e8b85e56…` 双跑逐字节一致；doc-checks；plan-status-check receipt PASS）；反伪造抽查实证：M1–M10 映射 fail-loud 封闭（engine `mapVerdictToDisposition` 无匹配即 throw，无 passthrough）、权威 15 行分列对照逐行数值与 fresh `analysis-denominator.mjs --json` 完全一致（runId `ad-35cca770c4a8759d`，仅省略每行说明性 provenance 字段，计数面零漂移，未合并）、独立 `git diff-tree` 证实 P1 四面 removed=added=changed=0（唯一 orm 面变更文件 `_app.orm.xml` 即 P2 dict APPROVED 新增，登记如实收录不隐瞒）、APPROVED 双端 witness `git show` 逐行命中（`_app.orm.xml:24` / `app-erp-projects.orm.xml:37`）；遗留清算 16 项与 WI1–WI9 各 plan Deferred 计数（1/1/2/2/2/2/2/2/2）+ WI7 Non-Goals 独立核对一致，零 UNCLASSIFIED，WI9 STRICT → unknown `unprovable(errors-registry-face-absent)` 在册；六引擎 runId 前缀逐一实证；e5-state 回归 17/17 无交叉污染；14 checkbox 全勾与实际相符、roadmap WI10 未勾、log 12-28.md 含 record-note。次要观察（不阻塞）：WI10 自身 Deferred 第 2 项（WI11 类型通道）未单列 legacy 条目，其 carrier 为 roadmap WI10 后的开放项 WI11（Successor Required: yes 已声明），无敞口。

## Deferred But Adjudicated

### 权威分母 15 行与 e6 对照视图的行合并

- Classification: `coordination-scoped`
- Why Not Blocking Closure: 权威 `analysis-denominator-v1` 15 行属并行 `erp-analysis-convergence` 会话活跃面；本 WI 产出 additive 对照视图与映射声明，行合并须两会话协调后由权威工具演进，不在本 WI。
- Successor Required: `yes`（跨 roadmap 协调项，登记至遗留清单）

### WI11 平台侧类型通道（双 agent 裁决门）

- Classification: `orthogonal`
- Why Not Blocking Closure: WI11 为 entropy 侧可选增强（`xdef:check-require` 描述式化、`check-ref` 补齐、源级类型通道），与本收敛正交；roadmap WI11 勾选条件独立评估。
- Successor Required: `yes`（WI11 独立裁决）
