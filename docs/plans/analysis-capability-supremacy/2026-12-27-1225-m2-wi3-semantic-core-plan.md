---
status: active
mission: analysis-capability-supremacy
work-item: M2-WI3
verify: [semantic-core-tests, semantic-core-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1225-m2-wi3-semantic-core-plan 受限业务语义语言与无 eval 类型检查内核

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M2-WI3（Autonomy: plan-first; deps: WI1 已完）；`docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md` K-1…K-12
> Related: `docs/design/knowledge-surface-epistemics.md`、`tools/fsm-lib/report.mjs`、`tools/analysis-denominator.mjs`

## Current Baseline

- KMS 现有检查面是 DSL 特化（`check-model-consistency` MC-01…MC-09、`check-arch-patterns`、`check-config-keys`），没有通用业务语义语言、强类型表达式内核或规范 IR；WI1 已将 52,965 处置诚实登记为 `unknown`，其中大量为未建模的业务语义约束。
- 既有可复用件：`tools/xlang-expr-parser.mjs`（XLang 表达式解析参考，不直接暴露无 eval 强类型内核）、`tools/fsm-lib/report.mjs`（`check-report-v1` 封闭键）、`tools/analysis-denominator.mjs`（分母与处置登记）、`docs/design/knowledge-surface-epistemics.md`（四通道与认识论类别）。
- 数据面只读边界：`analyzed/` 受保护；新语义内核只读消费现有数据面，合成夹具落在 `tools/tests/fixtures/`，不写 `analyzed/`。
- 本 WI 是 M2 的地基（WI4 六引擎、WI5 装配/MUS 均依赖本 WI 的规范 IR 与 `exprHash`），故必须一次定稳 IR/类型/约束 kind 契约。

## Goals

1. 新建 owner doc `docs/design/business-semantic-core.md`（现在时），定义受限业务语义语言：词法、语法、类型系统（无隐式转换）、规范 IR（键排序、无时钟戳）、`exprHash = sha256(canonicalIR)`、表达式**永不 eval / 不调用 Function / 不使用 new Function**；定义封闭约束 kind 全集：`domain/required/conditional-requirement/uniqueness/inclusion-dependency/invariant/arithmetic-identity/merge-policy/lifecycle-claim/coverage-disposition`。
2. 在 `tools/semantic-core/` 实现 `lexer.mjs` / `parser.mjs` / `types.mjs` / `ir.mjs` / `validate.mjs` / `cli.mjs`（本 WI 仅落地 `validate` 子命令与库接口；`assemble|prove|coverage|analyze-change` 属 WI5）：对每条约束产规范 IR、类型校验结果、`exprHash`、封闭键报告 `semantic-validation-v1`（无时间戳、确定性排序、`runId` 取输入哈希），非法约束、类型不符、未声明符号、越界 kind、隐式转换一律 fail-loud 拒绝。
3. `tools/tests/semantic-core.test.mjs` 覆盖：每类约束 ≥1 正例 + ≥1 拒绝向量（含 eval/Function 注入字符串、隐式 string→number、未知字段、非法 kind、类型不匹配、重复定义、非确定性排序）；规范 IR 与 `exprHash` 确定性二次一致；不写 `analyzed/`。

## Non-Goals

- 不实现六引擎求解、四值 verdict、MUS 或变更六态（WI4/WI5 范围）。
- 不新增服务/MCP/控制台契约（WI19）；不改 `analyzed/`。
- 不把 XLang XPL 完整表达式语义搬入内核；本语言是受限、显式类型、可判定的子集。

## Task Route

- Type: `architecture change`（新设计文档 + 新工具模块）
- Owner Docs: `docs/design/business-semantic-core.md`（新建，现在时，登记语言/类型/IR/约束 kind 权威契约）；`docs/design/README.md` 若需登记新 owner doc
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/architecture/coding-conventions.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `semantic-core-tests` = `node --test tools/tests/semantic-core.test.mjs`
  - `semantic-core-cli` = `node tools/semantic-core/cli.mjs validate --input tools/tests/fixtures/semantic-core/valid.json --out _tmp/wi3/validation.json && node tools/semantic-core/cli.mjs validate --input tools/tests/fixtures/semantic-core/invalid.json --strict --out _tmp/wi3/invalid.json; test $? -eq 1`（正例 exit 0，拒绝向量 --strict exit 1）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1225-m2-wi3-semantic-core-plan.md`

## Phase 1 — Owner doc 与语言/类型/IR 契约

Targets: `docs/design/business-semantic-core.md`
Skill: none

- [x] Add: `docs/design/business-semantic-core.md`（现在时）定义受限语言词法/语法、原始类型（`string|int|decimal|boolean|date|enum` + 显式列表/集合）、无隐式转换规则、规范 IR 与 `exprHash`、封闭约束 kind 全集及每类结构字段、拒绝条件。
- [x] Proof: `npm run check:docs` 绿；无历史叙述或日期章节。

Exit Criteria:

- [x] 十类封闭约束 kind、类型表、规范 IR 与 `exprHash` 定义完整且可冷启动执行。
- [x] No owner-doc update required beyond this new doc and `docs/design/README.md` if needed.

## Phase 2 — 内核实现与确定性 `validate`

Targets: `tools/semantic-core/lexer.mjs`, `parser.mjs`, `types.mjs`, `ir.mjs`, `validate.mjs`, `cli.mjs`
Skill: none

- [x] Add: 词法/语法/强类型检查/规范 IR/`exprHash`；源码与测试均不得出现 `eval(` / `new Function` / `Function(`（导入检查纳入测试）；无隐式转换。
- [x] Add: `cli.mjs validate --input <json> [--strict] [--out <path>]`；`semantic-validation-v1` 封闭键、无时间戳、确定性排序、`runId = 输入哈希`；拒绝 `--out` 落在 `analyzed/`；非法输入 `--strict` exit 1。
- [x] Proof: 正例夹具与拒绝向量夹具落 `tools/tests/fixtures/semantic-core/` 并实跑 CLI。

Exit Criteria:

- [x] 十类约束均通过正例与拒绝向量；`exprHash` 与规范 IR 逐字节确定性。
- [x] 非法 kind、隐式转换、未知符号、缺失字段、非 `analyzed/` 拒写均 fail-loud。

## Phase 3 — 测试与文档同步

Targets: `tools/tests/semantic-core.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/semantic-core.test.mjs` 覆盖每类约束正/负向量、无 eval 静态检查、确定性、schema 封闭键与 CLI exit 语义。
- [x] Add: `docs/logs/2026/12-27.md` 追加决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi3

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1225-m2-wi3-semantic-core-plan-1-dc185eb8 to review-wi3
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1225-m2-wi3-semantic-core-plan-1-dc185eb8
  3 阶段单结果面、Wi3 依赖 WI1 与 plan-first  autonomy 一致；owner doc `docs/design/business-semantic-core.md` 新建于 `docs/design/` 并登记 `docs/design/README.md`，analyzed/ 只读受保护；四项 verify 键均绑定真实命令，`semantic-core-cli` 以分号后的 `test $? -eq 1` 显式记录拒绝向量 exit 1 为通过语义，无 anti-slacking 措辞，冷启动可独立执行。

## Verification

- pass semantic-core-tests wi3-deb054b9 exit=0 payload=23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846
- pass semantic-core-cli wi3-278da9c5 exit=0 payload=23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846
- pass doc-checks wi3-747183e3 exit=0 payload=23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846
- pass plan-status-check wi3-6ddc515f exit=0 payload=23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846
- payload 23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846 base=2da5c2aa783f582017d2929acd5a7734b71fa4c2 paths=["docs/design/README.md","docs/design/business-semantic-core.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1225-m2-wi3-semantic-core-plan.md","tools/semantic-core/cli.mjs","tools/semantic-core/ir.mjs","tools/semantic-core/lexer.mjs","tools/semantic-core/parser.mjs","tools/semantic-core/types.mjs","tools/semantic-core/validate.mjs","tools/tests/fixtures/semantic-core/invalid.json","tools/tests/fixtures/semantic-core/valid.json","tools/tests/semantic-core.test.mjs"]

## Closure

- dispatch audit #audit-wi3-2026-12-27-1225-m2-wi3-semantic-core-plan-1-6cb4b681 to audit-wi3
- accepted #audit-wi3-2026-12-27-1225-m2-wi3-semantic-core-plan-1-6cb4b681: 独立收口审计通过：四项 verify 键实跑均 exit=0 且无效向量 `--strict` 真实 exit=1；内核与输入零 `eval(`/`Function(`/`new Function`、零隐式转换，十类封闭约束 kind、规范 IR 与 `exprHash` 确定性、`semantic-validation-v1` 封闭键无时间戳、analyzed/ 拒写与只读边界均实测成立；owner doc 现在时且与实现一致，`npm run check:docs` 干净，analyzed/ 与冻结夹具零改动，交付路径 whole-files 归属清晰；payload=23160eb88197d41fa4be06516ff9be3ffae3070aacf780fb2de1414b3b4ca846 ownership=whole-files #audit-wi3-2026-12-27-1225-m2-wi3-semantic-core-plan-1-6cb4b681
  Record-note 评估：无 bug note（执行期自测暴露的 `==` 词法、算术 int/decimal 混用夹具与重复 id 检测均在首轮实现内修复，未流入任何已报告结果，无存活产品缺陷）；无 lesson（封闭键、无隐式转换、输入哈希 runId 与 analyzed/ 只读均为本 plan 及既有 epistemic/protected-area 纪律的直接落实，未出现新的跨会话重复错误模式）；本评估已记入 `docs/logs/2026/12-27.md` WI3 条。

## Deferred But Adjudicated

### 多引擎求解与变更六态判定

- Classification: `out-of-scope improvement`（另立 WI4/WI5 计划）
- Why Not Blocking Closure: 本 WI 交付语言/类型/IR 内核；求解引擎与六态判定依赖本 IR，由 WI4/WI5 分别交付。
- Successor Required: `yes` (M2-WI4, M2-WI5)
