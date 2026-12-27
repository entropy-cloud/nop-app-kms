---
status: active
mission: analysis-capability-supremacy
work-item: M2-WI4
verify: [solver-tests, solver-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1240-m2-wi4-solver-engines-plan 多引擎求解器与四值 verdict 契约

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M2-WI4（Autonomy: plan-first; deps: WI3 已交付 8416b01）；`docs/design/business-semantic-core.md`；`docs/design/fsm-proof-toolchain.md`
> Related: `tools/fsm-lib/report.mjs`、`tools/fsm-lib/semantics.mjs`、`tools/analysis-denominator.mjs`

## Current Baseline

- WI3 已交付 `tools/semantic-core/` 的词法/语法/强类型/规范 IR/`exprHash` 与十类封闭约束 kind（`semantic-validation-v1`，无 eval、无隐式转换）；当前 `cli.mjs` 仅支持 `validate`，`assemble|prove|coverage|analyze-change` 标记为 WI5 范围。
- WI3 输入 `semantic-input-v1` 顶层封闭键为 `{schema, enums, fields, constraints}`，`canonicalIR` 结构为 `{ir, id, kind, subject, structural, expr}`（`expr` 为规范 AST `{t:'lit'|'ref'|'un'|'bin'}`，`int`/`decimal` 字面以十进制字符串保存）。本 WI 不扩展该封闭输入 schema，而为 `datalog` 与 `fsm` 定义从十类 `structural` + `expr` 到各自引擎内部事实/规则的**确定性投影**：`datalog` 从 `inclusion-dependency.source/target/mapping`、`domain.allowed`、`required.target` 与布尔 `expr` 投影事实与 Horn 规则；`fsm` 从 `lifecycle-claim(entity,stateField,from,to,claim)` 投影为 `normalizeModel` 所需的最小受控 XDSL data（`stateValue` / `edge` 模型），再由 `tools/fsm-lib/semantics.mjs` 的 `step()` 求值，六类结果映射为四值 verdict；投影规则写入 owner doc，投影无法表达的输入一律 `skipped`（带封闭 reason），不私造新的顶层输入键。
- 既有 WI3 测试 `tools/tests/semantic-core.test.mjs` 明确断言 `tools/semantic-core/*.mjs` 文件清单恰为 `['cli.mjs','ir.mjs','lexer.mjs','parser.mjs','types.mjs','validate.mjs']`，且断言 `prove` 退出 2 并匹配 `/WI5/`；本 WI 新增引擎模块并实现 `prove`，必须同步修复该测试契约（属已确认契约漂移，`Fix` 而非 `Follow-up`），而 `assemble|coverage|analyze-change` 仍归 WI5、继续 fail-loud exit 2。
- 尚无通用约束求解引擎、四值 verdict 契约或 witness 独立自检；既有判定报告是 `check-report-v1`（四态 `PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION`，`approx`/`polarity`/`witness`），本 WI 的 `proved|violated|unprovable|skipped` 是语义判定层新契约，须与之共存不互改类别。
- `tools/fsm-lib/semantics.mjs` 已提供 DSL FSM 的 `step()` 六类结果，可作为 `fsm` 委托适配器的受控入口。
- 只读边界：`analyzed/` 受保护，本 WI 只消费 `tools/semantic-core/` 的输入与规范 IR，报告写 `_tmp/` 或指定非保护路径。

## Goals

1. 在 `docs/design/business-semantic-core.md` 增补「求解引擎与四值 verdict 契约」规范段（现在时）：封闭四值 `proved|violated|unprovable|skipped`、封闭 reason 集、witness 规则（`violated` 必带可复核 witness，`unprovable/skipped` 禁带 witness）、独立 witness 自检 fail-loud、各引擎能力边界与上界纪律、`datalog`/`fsm` 从 WI3 规范 IR 到引擎的确定性投影规则，并修订 §8 CLI 契约把 `prove` 的 WI4 所有权与 `assemble|coverage|analyze-change` 的 WI5 所有权分列（与 roadmap WI5 描述对齐）。
2. 在 `tools/semantic-core/` 实现六引擎与统一判定接口 `solve(engine, { input, constraints })`：
   - `enum`：有限域穷举，显式上界（超上界返回 `unprovable`，永不静默截断成 `proved`）；
   - `sat`：纯 JS DPLL（不依赖外部求解器、不 eval），支持布尔化约束与子句CNF转换；
   - `datalog`：分层闭包（分层Negation，单调不动点，显式迭代上界）；
   - `arith`：精确有理数（BigInt 分子/分母）与有界线性搜索，**永不输出 `proved`**（至多 `unprovable` 或 `violated` 带 witness）；
   - `interval`：区间算术（保守外近似，仅 `violated` 或 `unprovable`，永不 `proved`）；
   - `fsm`：委托适配器，委托 `tools/fsm-lib/semantics.mjs` 的受控语义面，不复制 FSM 规则。
3. 报告 `semantic-verdict-v1`（封闭键、无时间戳、确定性排序、`runId=输入哈希`），`tools/tests/semantic-solvers.test.mjs` 覆盖每引擎正例/反例/上界超限、四值契约、witness 必带/禁带与独立自检 fail-loud；`tools/semantic-core/cli.mjs` 增 `prove --engine <name>` 子命令（不实现装配/MUS/六态，属 WI5），并把 `tools/tests/semantic-core.test.mjs` 的文件清单与 `prove` WI5 断言同步修正。

## Non-Goals

- 不实现 presence condition 全称化、MUS、变更六态或 `assemble|coverage|analyze-change`（WI5）。
- 不修改 `check-report-v1`、不写 `analyzed/`、不接服务/MCP/控制台（WI19）。
- 不引入外部 SAT/SMT 依赖、不 eval、不使用 `Function`。

## Task Route

- Type: `architecture change`（求解引擎 + 判定契约）
- Owner Docs: `docs/design/business-semantic-core.md`（增量「求解引擎与四值 verdict 契约」段，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `solver-tests` = `node --test tools/tests/semantic-solvers.test.mjs`
  - `solver-cli` = `node tools/semantic-core/cli.mjs prove --engine enum --input tools/tests/fixtures/semantic-core/solvers.json --out _tmp/wi4/prove.json && node tools/semantic-core/cli.mjs prove --engine arith --input tools/tests/fixtures/semantic-core/solvers.json --out _tmp/wi4/arith.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1240-m2-wi4-solver-engines-plan.md`

## Phase 1 — 四值 verdict 契约与文档增量

Targets: `docs/design/business-semantic-core.md`
Skill: none

- [x] Add: 「求解引擎与四值 verdict 契约」规范段（现在时）：四值定义、封闭 reason 集、witness 必要性与独立自检 fail-loud、六引擎能力/上界/近似方向、`datalog`/`fsm` 的确定性投影规则与 `skipped` 边界、与 `check-report-v1` 的共存边界。
- [x] Fix: §8 CLI 契约把 `prove` 归本 WI4、`assemble|coverage|analyze-change` 仍归 WI5，消除与 roadmap WI5 的所有权冲突（`docs/design/business-semantic-core.md` §9）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约封闭键与 reason 集定义完整；无历史叙述。

## Phase 2 — 六引擎实现

Targets: `tools/semantic-core/engines/enum.mjs`, `sat.mjs`, `datalog.mjs`, `arith.mjs`, `interval.mjs`, `fsm.mjs`, `tools/semantic-core/verdict.mjs`, `tools/tests/semantic-core.test.mjs`
Skill: none

- [x] Add: `verdict.mjs` 四值与封闭 reason 构造器、`violated` 必带 witness、`unprovable/skipped` 禁带 witness、独立 witness 重放自检 fail-loud。
- [x] Add: 六引擎 `enum`（显式上界）、`sat`（纯 JS DPLL）、`datalog`（从 WI3 IR 投影事实/Horn 规则 + 分层闭包）、`arith`（BigInt 精确有理数 + 有界线性搜索，永不 proved）、`interval`（保守外近似）、`fsm`（从 `lifecycle-claim` 投影受控 XDSL data 并委托 `fsm-lib/semantics.mjs` 的 `step()` 适配器）。
- [x] Fix: 更新 `tools/tests/semantic-core.test.mjs` 的引擎文件清单与 `prove` 断言（`prove` 已由 WI4 实现；`assemble|coverage|analyze-change` 仍 exit 2 / `/WI5/`），保持 WI3 其余不变量不变。
- [x] Proof: 每引擎正例/反例/上界夹具与 `semantic-verdict-v1` 报告确定性。

Exit Criteria:

- [x] `arith`/`interval` 永不输出 `proved`；超限返回 `unprovable` 而非静默截断 `proved`。
- [x] 每份 `violated` 报告的 witness 可由独立重放器复核。

## Phase 3 — CLI 与测试

Targets: `tools/semantic-core/cli.mjs`, `tools/tests/semantic-solvers.test.mjs`, `tools/tests/fixtures/semantic-core/solvers.json`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `cli.mjs prove --engine <name> [--strict] [--out <path>]`；`semantic-verdict-v1` 封闭键、无时间戳、确定性排序、`runId` 输入哈希、拒写 `analyzed/`。
- [x] Add: `tools/tests/semantic-solvers.test.mjs` 覆盖六引擎、四值契约、witness 必带/禁带与独立自检 fail-loud、上限、CLI exit 语义。
- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi4

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1240-m2-wi4-solver-engines-plan-1-7d320941 to review-wi4
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1240-m2-wi4-solver-engines-plan-1-7d320941
  3 阶段单结果面、冷启动自足：WI3 规范 IR（expr 规范 AST，int/decimal 以十进制字符串保存）到 datalog 事实/Horn 规则与 fsm normalizeModel XDSL data 的确定性投影及 skipped 边界已写入 Current Baseline/Phase 1，六引擎契约可执行；tools/tests/semantic-core.test.mjs 文件清单与 prove 断言漂移列为 Phase 2 Fix，owner doc §8 prove(WI4)/assemble|coverage|analyze-change(WI5) 所有权分列；四项 verify 键均绑定真实命令，analyzed/ 只读受保护，无 anti-slacking 措辞。

## Verification

- pass solver-tests wi4-solvers-20261227-1 exit=0 payload=9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6
- pass solver-cli wi4-cli-20261227-1 exit=0 payload=9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6
- pass doc-checks wi4-docs-20261227-1 exit=0 payload=9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6
- pass plan-status-check wi4-plan-20261227-1 exit=0 payload=9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6
- payload 9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6 base=5bd9d974f8356aac56b0280bbf6a014135a8f33f paths=["docs/design/business-semantic-core.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1240-m2-wi4-solver-engines-plan.md","tools/semantic-core/cli.mjs","tools/semantic-core/engines/arith.mjs","tools/semantic-core/engines/datalog.mjs","tools/semantic-core/engines/enum.mjs","tools/semantic-core/engines/fsm.mjs","tools/semantic-core/engines/interval.mjs","tools/semantic-core/engines/sat.mjs","tools/semantic-core/verdict.mjs","tools/tests/fixtures/semantic-core/solvers.json","tools/tests/semantic-core.test.mjs","tools/tests/semantic-solvers.test.mjs"]

## Closure

- dispatch audit #audit-wi4-2026-12-27-1240-m2-wi4-solver-engines-plan-1-7c4e9a12 to audit-wi4
- accepted #audit-wi4-2026-12-27-1240-m2-wi4-solver-engines-plan-1-7c4e9a12: PASS — 六引擎与四值 verdict 契约实质核验通过（无 eval/Function；封闭四值与 15 reason；violated 必带可独立重放 witness、unprovable/skipped 禁带；独立重放篡改 fail-loud；enum 显式上界、sat 纯 JS DPLL、datalog 从 WI3 IR 投影分层闭包、arith BigInt 有理数永不 proved、interval 保守外近似永不 proved、fsm 委托 fsm-lib/semantics.mjs step()；semantic-verdict-v1 封闭键无时间戳确定性 runId）；四项 verify 与 node --test tools/tests/semantic-core.test.mjs 全 exit=0；owner doc 现在时且 §9 与 WI5 对齐，npm run check:docs 绿，analyzed/ 与冻结夹具零改动；payload=9a797aa4657f2ecc5dc87c7243bea289bedcd89757123e712c966d06bf6b88a6 ownership=whole-files #audit-wi4-2026-12-27-1240-m2-wi4-solver-engines-plan-1-7c4e9a12
  - Record-note 评估：无 bug note（无存活产品缺陷；实现期自测暴露的 fsm 成员名切片、DPLL 决策上界与 datalog 变量绑定均在首轮修正，未流入已报告结果，四值/证据契约与门禁均自洽）；无 lesson（独立 witness 重放、保守上界不晋升 proved、封闭键与内容哈希 runId 均为本计划与既有 epistemic/analyzed 纪律的直接落实，无新的跨会话重复错误模式）。
  - Payload paths: docs/design/business-semantic-core.md, docs/logs/2026/12-27.md, docs/plans/analysis-capability-supremacy/2026-12-27-1240-m2-wi4-solver-engines-plan.md, tools/semantic-core/cli.mjs, tools/semantic-core/engines/{arith,datalog,enum,fsm,interval,sat}.mjs, tools/semantic-core/verdict.mjs, tools/tests/fixtures/semantic-core/solvers.json, tools/tests/semantic-core.test.mjs, tools/tests/semantic-solvers.test.mjs

## Deferred But Adjudicated

### 语义层装配、MUS 与变更六态

- Classification: `out-of-scope improvement`（另立 WI5 计划）
- Why Not Blocking Closure: 本 WI 交付六引擎与四值判定契约；装配/MUS/六态兼容性依赖判定契约并由 WI5 单独交付。
- Successor Required: `yes` (M2-WI5)
