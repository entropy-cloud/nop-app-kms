---
status: active
mission: analysis-capability-supremacy
work-item: M2-WI5
verify: [assembly-tests, assembly-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1410-m2-wi5-assembly-mus-plan 语义层装配、MUS 与变更六态兼容性判定

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M2-WI5（Autonomy: plan-first; deps: WI4 已交付 03bd8a9）；`docs/design/business-semantic-core.md`；`docs/design/knowledge-surface-epistemics.md`
> Related: `tools/semantic-core/{cli,verdict,validate}.mjs`、`tools/fsm-lib/report.mjs`、`tools/analysis-denominator.mjs`

## Current Baseline

- WI3 交付 `semantic-validation-v1`（十类封闭约束 kind、规范 IR、`exprHash`、无 eval 强类型内核）；WI4 交付 `verdict.mjs`（四值 `proved|violated|unprovable|skipped` + 15 封闭 reason + witness 独立重放自检）、六引擎与 `cli.mjs prove --engine <name>`。
- 本 WI 定义 `semantic-assembly-input-v1`（独立顶层 JSON，封闭键 `{schema, base, variants?, change?, denominator?}`）作为五子命令的统一输入，不扩展 WI3 `semantic-input-v1` 与 WI4 `semantic-verdict-v1`：`base` 为 WI3 `semantic-input-v1` 文档；`variants[]` 每项 `{id, presenceCondition, constraints}`，`presenceCondition` 为 WI3 布尔 AST 表达式（在 `base.fields`/`base.enums` 上通过 WI3 类型检查），全称化语义 = 仅当 presence condition 在全部枚举/域组合下恒为 `true` 时该变体约束进入无条件装配集，否则按条件约束单独判定且不得升格为全称 `proved`；`change` 为 `{before, after}`，两者各为 `semantic-input-v1`，按 `exprHash` 与 `structural` 计算 removed/added/changed 约束集合；`denominator` 为可选 `analysis-denominator-v1` 报告路径或内联对象。MUS 冲突源 = 装配后 `prove` 得 `violated` 的约束子集，`mus` 用确定性删除式最小化（按约束 id 升序逐条试删，仅当删后不再 `violated` 时才保留该约束于 MUS），反例沿用 WI4 `WITNESS_KEYS` 与 `replayWitness` 独立重放。`semantic-analysis-v1` 顶层封闭键 `{schema, runId, command, verdict, status, evidence, reasons, constraints, summary}`：`runId = sa- + sha256(canonicalJson(input))[0:16]`，无时间戳、确定性排序；`status` 六态封闭集 `model-gap|contradiction|covered|compatible-with-switch|narrowing|incompatible`（仅 `analyze-change` 使用，其余命令为 `n/a`）；`evidence` 为 `{surface, ref, epistemic}` 数组，`reasons` 取自 WI4 封闭 reason 集；每子命令按同一封闭键集报告，不改 `knowledge-report-v1` 四通道或 `check-report-v1` 四态。
- `docs/design/business-semantic-core.md` §9 明确 `assemble|coverage|analyze-change` 归本 WI5，当前 `cli.mjs` 对这三条子命令仍 fail-loud exit 2 `/WI5/`；`tools/tests/semantic-core.test.mjs` 对该断言须同步 Fix（已确认契约漂移）。
- 尚无 presence condition 全称化、最小冲突集（MUS）或变更六态优先序判定；`knowledge-report-v1` 四通道与 `check-report-v1` 四态保持不变，本 WI 新报告 `semantic-analysis-v1` 与之共存不互改类别。
- 只读边界：`analyzed/` 受保护；报告写 `_tmp/` 或指定非保护路径，无时间戳、确定性排序、`runId=输入哈希`。

## Goals

1. 在 `docs/design/business-semantic-core.md` 增补「语义装配、MUS 与变更六态」规范段（现在时）：`semantic-assembly-input-v1` 输入契约、presence condition 全称化规则、MUS 最小性与反例定义、变更判定六态优先序 `model-gap → contradiction → covered → compatible-with-switch → narrowing → incompatible`、`semantic-analysis-v1` 封闭键集与 `runId` 口径。
2. 在 `tools/semantic-core/` 新增 `assemble.mjs`、`mus.mjs`、`change.mjs`、`coverage.mjs`，补齐 `cli.mjs` 的 `validate|assemble|prove|coverage|analyze-change` 五子命令（MUS 为 `assemble.mjs`/`mus.mjs` 提供的判定能力，非第六个子命令； roadmap WI5 五子命令口径不变）：
   - `assemble`：按 `semantic-assembly-input-v1` 的 presence condition 全称化合并约束与 witnesses，输出规范装配 IR、冲突集与 MUS（确定性最小化 + WI4 witness 独立重放）；
   - `coverage`：消费 `analysis-denominator-v1` 与约束覆盖事实，登记 covered/model-gap，禁止伪造 modeled；
   - `analyze-change`：按 `before`/`after` 约束差与装配判定执行六态优先序 `model-gap → contradiction → covered → compatible-with-switch → narrowing → incompatible`，逐态附 `evidence` 与 reason。
3. 所有报告封闭键、无时间戳、同输入重跑逐字节一致，`runId` 取输入内容哈希；与 `knowledge-report-v1` 四通道共存不互改类别；`tools/tests/semantic-assembly.test.mjs` 覆盖五子命令、全称化、MUS 最小性与反例、六态每一态与优先级边界、确定性重跑、拒写 `analyzed/`；Fix `tools/tests/semantic-core.test.mjs` 中三条 WI5 断言。

## Non-Goals

- 不新增字段证书、运行时差分、派生家族或服务/MCP/控制台投影（M3–M6 范围）。
- 不修改 `analyzed/`、`check-report-v1`、`knowledge-report-v1`。
- 不引入外部求解器或 eval。

## Task Route

- Type: `architecture change`（装配/判定层）
- Owner Docs: `docs/design/business-semantic-core.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `assembly-tests` = `node --test tools/tests/semantic-assembly.test.mjs`
  - `assembly-cli` = `node tools/semantic-core/cli.mjs analyze-change --input tools/tests/fixtures/semantic-core/change.json --out _tmp/wi5/change.json && node tools/semantic-core/cli.mjs assemble --input tools/tests/fixtures/semantic-core/conflict.json --out _tmp/wi5/mus.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1410-m2-wi5-assembly-mus-plan.md`

## Phase 1 — 规范增量与输入契约

Targets: `docs/design/business-semantic-core.md`
Skill: none

- [x] Add: 「语义装配、MUS 与变更六态」规范段（现在时）：`semantic-assembly-input-v1`、`semantic-analysis-v1` 封闭键集与 `runId`、presence condition 全称化、MUS 最小性/反例（沿用 WI4 `WITNESS_KEYS`/`replayWitness`）、六态优先序、与 `knowledge-report-v1` 共存边界。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；无历史叙述。

## Phase 2 — 装配、MUS、覆盖与变更六态实现

Targets: `tools/semantic-core/assemble.mjs`, `mus.mjs`, `change.mjs`, `coverage.mjs`, `tools/semantic-core/cli.mjs`, `tools/tests/fixtures/semantic-core/change.json`, `tools/tests/fixtures/semantic-core/conflict.json`, `tools/tests/fixtures/semantic-core/coverage.json`
Skill: none

- [x] Add: `semantic-assembly-input-v1` 装载与校验、presence condition 全称化装配、`mus` 最小冲突集与可复核反例（WI4 witness 独立重放）、`coverage` 消费分母事实不伪造 modeled、`analyze-change` 六态优先序 `model-gap → contradiction → covered → compatible-with-switch → narrowing → incompatible`。
- [x] Add: 三份确定性夹具 `tools/tests/fixtures/semantic-core/{change,conflict,coverage}.json`，逐项附 `evidence` 与 epistemic 类别。
- [x] Add: `cli.mjs` 五子命令 `validate|assemble|prove|coverage|analyze-change`；`semantic-analysis-v1` 封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`。
- [x] Proof: 正例/反例夹具落 `tools/tests/fixtures/semantic-core/` 并实跑 CLI。

Exit Criteria:

- [x] 每一态可独立触发且优先序边界经测试；MUS 满足最小性且反例可重放。
- [x] 同输入重跑逐字节一致，拒写 `analyzed/`。

## Phase 3 — 测试与文档同步

Targets: `tools/tests/semantic-assembly.test.mjs`, `tools/tests/semantic-core.test.mjs`, `tools/tests/semantic-solvers.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Fix: `tools/tests/semantic-core.test.mjs` 中文件清单断言与 `assemble|coverage|analyze-change` exit 2 `/WI5/` 断言同步为新契约；Fix `tools/tests/semantic-solvers.test.mjs` 中同组 WI5 exit 2 断言（保留其余 WI3/WI4 不变量）。
- [x] Add: `tools/tests/semantic-assembly.test.mjs` 覆盖五子命令、全称化、MUS 最小性与反例、六态及优先序、确定性、拒写保护；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi5

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1410-m2-wi5-assembly-mus-plan-1-9f3c7a2e to review-wi5
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1410-m2-wi5-assembly-mus-plan-1-9f3c7a2e
  3 阶段单结果面、冷启动自足：`semantic-assembly-input-v1` 封闭输入契约（base/variants/change/denominator）、presence condition 全称化、MUS 冲突源与确定性删除式最小化（沿用 WI4 `WITNESS_KEYS`/`replayWitness`）、`analysis-denominator-v1` 消费与 `semantic-analysis-v1` 封闭键/六态/evidence/runId 口径已写入 Current Baseline/Phase 1；MUS 归 `assemble` 能力，五子命令与 roadmap、`cli.mjs` 一致；三份夹具列入 Phase 2 Targets 且 `assembly-cli` 绑定真实命令；Phase 3 Fix 覆盖 `semantic-core.test.mjs` 文件清单/WI5 断言与 `semantic-solvers.test.mjs` WI5 断言（补齐其 Phase 3 Targets）；四项 verify 键绑定真实命令，`analyzed/` 只读受保护，无 anti-slacking 措辞。

## Verification

- pass assembly-tests wi5-assembly-tests-20261227-1 exit=0 payload=757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c
- pass assembly-cli wi5-assembly-cli-20261227-1 exit=0 payload=757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c
- pass doc-checks wi5-doc-checks-20261227-1 exit=0 payload=757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c
- pass plan-status-check wi5-plan-status-check-20261227-1 exit=0 payload=757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c
- payload 757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c base=03bd8a916b655fb631cdbe2237e3df04bdfd09c1 paths=["docs/design/business-semantic-core.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1410-m2-wi5-assembly-mus-plan.md","tools/semantic-core/assemble.mjs","tools/semantic-core/change.mjs","tools/semantic-core/cli.mjs","tools/semantic-core/coverage.mjs","tools/semantic-core/mus.mjs","tools/tests/fixtures/semantic-core/change.json","tools/tests/fixtures/semantic-core/conflict.json","tools/tests/fixtures/semantic-core/coverage.json","tools/tests/semantic-assembly.test.mjs","tools/tests/semantic-core.test.mjs","tools/tests/semantic-solvers.test.mjs"]

## Closure

- dispatch audit #audit-wi5-2026-12-27-1410-m2-wi5-assembly-mus-plan-1-7b3e2d41 to audit-wi5
- accepted #audit-wi5-2026-12-27-1410-m2-wi5-assembly-mus-plan-1-7b3e2d41: PASS — independent closure audit verified all checkboxes [x], executor exec-wi5, four verify pass lines exit=0 plus combined semantic suites 29/29, presence condition universal quantification without conditional promotion, deterministic deletion-minimal MUS with WI4 replayable witness, denominator-v1 coverage without fabricated modeled, six-state priority with evidence/reasons, semantic-analysis-v1 closed keys/timestamp-free/runId input hash/analyzed/ refusal/no eval, owner doc present tense and five CLI subcommands, npm run check:docs clean, protected areas and golden fixtures untouched, whole-file ownership; payload=757fff26d951eadd2ccd9601add1dcc9e2813e023bd865284689e2d31932975c ownership=whole-files #audit-wi5-2026-12-27-1410-m2-wi5-assembly-mus-plan-1-7b3e2d41
  - Record-note evaluation: no `docs/bugs/` bug note warranted (no live product defect; implementation-time self-check issues were fixed inside this plan before any reported result); no `docs/lessons/` lesson warranted (no new repeated cross-session error pattern — universal-quantification non-promotion, deletion-minimal MUS witness replay, and denominator-gap priority directly apply existing epistemic/protected-area and WI4 witness disciplines). Log assessment recorded in `docs/logs/2026/12-27.md`.

## Deferred But Adjudicated

### 字段证书与运行时差分

- Classification: `out-of-scope improvement`（M3/M4 各 WI 范围）
- Why Not Blocking Closure: 本 WI 完成 M2 语义判定层；字段可观测性、运行时差分与量守恒由后续里程碑各自交付。
- Successor Required: `yes` (M3-WI6, M4-WI9)
