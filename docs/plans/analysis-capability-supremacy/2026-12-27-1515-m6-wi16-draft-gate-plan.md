---
status: active
mission: analysis-capability-supremacy
work-item: M6-WI16
verify: [draft-tests, draft-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1515-m6-wi16-draft-gate-plan AI 草稿失败模式库与机械核验门

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M6-WI16（Autonomy: implement; deps: WI3 已交付 8416b01）；`docs/design/knowledge-surface-epistemics.md`；`docs/design/business-semantic-core.md`
> Related: `tools/semantic-core/{validate,verdict,cli}.mjs`、`tools/field-observability/{gates,cli}.mjs`、`docs/skills/README.md`

## Current Baseline

- WI3–WI5 已交付受限语义语言/强类型内核、六引擎四值 verdict、装配/MUS/变更六态；WI6–WI7 已交付字段证书与全通道否定门。所有校验器均为确定性工具，尚无「AI 起草草稿」的失败模式库与机械核验门。
- `docs/design/knowledge-surface-epistemics.md` 四类 `proved|measured|heuristic|judged` + `approx` + `knowledge-report-v1` 四通道已登记；`tools/field-observability/` 已实现 `signoff` 正交轴，但尚无「AI 永不写 `approved`、trust 戳由确定性工具写」的机械执行。
- 既有可复用：`tools/semantic-core/validate.mjs` 的十类约束与封闭错误码、`tools/semantic-core/verdict.mjs` 的四值 verdict、`tools/field-observability/gates.mjs` 的否定门；`analyzed/` 受保护只读。
- 本 WI  autonomy=`implement`，但契约面新增工具与技能文档，仍按 2–6 阶段独立 plan 流程执行。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写；与 WI3–WI7 口径一致）：
  - `draft-validation-input-v1` 顶层封闭键 `{schema, draft, declarations, evidence}`：`draft` 封闭键 `{claim, quantifier?, money?, configKey?, proposedBy, signoff?, trustStamp?, constraints?}`（`proposedBy ∈ ai|human|tool`；`signoff` 与 `trustStamp` 由 AI 填入时一律视为自签）；`declarations` 封闭键 `{fields, quantifiers, configKeys, budgetSignals}`（`fields` 为字段名数组，`quantifiers` 为允许量词对象 `{forAll, exists, count}`，`configKeys` 为配置键数组，`budgetSignals` 为预算/上限词表数组）；`evidence` 为 `{surface, ref, epistemic, minimal}` 数组，`epistemic ∈ proved|measured|heuristic|judged`，`minimal: true` 表示该项满足最小证据要求。
  - `draft-gate-v1` 顶层封闭键 `{schema, runId, accepted, errors, trustStamp, summary}`；`runId = dg- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`errors` 为 `{path, code, message}` 数组按 UTF-8 序排列；`summary` 封闭键 `{totalErrors, byCode}`；`trustStamp` 仅在 `accepted: true` 时由确定性工具写入，格式 `validate-draft.mjs:<runId>`，其余为 `null`；`draft` 中任何 AI 写入的 `signoff: approved` 或 `trustStamp` 必须先触发 `E_AI_SELF_APPROVAL` 并从输出中擦除。
  - 八类机械检测谓词与封闭错误码一一对应：`E_HALLUCINATED_FIELD`（`draft.constraints` / `draft.claim` 引用的字段不在 `declarations.fields`）；`E_WRONG_QUANTIFIER`（`draft.quantifier` 非空且不属于 `declarations.quantifiers` 的允许键或取值域不匹配）；`E_BUDGET_AS_PROOF`（`draft.claim` 命中 `declarations.budgetSignals` 且 `evidence` 无对应 `epistemic: proved` 的证明项）；`E_MISSING_EVIDENCE`（`evidence` 为空或无任何 `minimal: true` 项，或引用 `ref` 为空/非路径字符串）；`E_MONEY_ROUNDING`（`draft.money` 出现小数位超过 2 或舍入模式不在 `half-up|floor|ceil`）；`E_CONFIG_AS_BEHAVIOR`（`draft.configKey` 非空但不在 `declarations.configKeys` 或 `draft.claim` 以配置键存在性断言运行时行为）；`E_ILLEGAL_CONSTRAINT`（`draft.constraints` 未通过 WI3 `tools/semantic-core/validate.mjs` 的同类型/封闭 kind 校验）；`E_AI_SELF_APPROVAL`（`draft.signoff === 'approved'` 或 `draft.trustStamp != null`，AI 永不写 `approved`）。
  - CLI `node tools/validate-draft.mjs --input <json> [--strict] [--out <path>]`：usage/缺输入/封闭键非法/写 `analyzed/` exit 2；`errors.length > 0` 且 `--strict` exit 1（不带 `--strict` 输出 `accepted: false` 报告 exit 0）；`errors.length === 0` 输出 `accepted: true` 与工具 `trustStamp` exit 0；报告无时间戳、确定性排序、拒写 `analyzed/`。

## Goals

1. 新建 `docs/skills/semantic-model/ai-draft-failure-modes.md`（现在时，登记于 `docs/skills/README.md`）：固化八类 AI 草稿失败模式——幻觉字段、错误量词、预算当证明、缺证据、货币舍入、配置当行为、非法约束/计算、AI 自签 `approved`；每类给正例/反例、检测规则、机械错误码与修复指引；明确 AI 永不写 `approved`，`approved` 与 trust 戳只能由 `tools/validate-draft.mjs` 这类确定性工具写；与四类认识论类别不冲突（拒绝新增第五类）。
2. 新增 `tools/validate-draft.mjs` 与 `draft-gate-v1` 封闭报告 schema：输入 `draft-validation-input-v1` `{schema, draft, declarations, evidence}`，机械检测八类失败模式；`tools/tests/fixtures/validate-draft/` 落八类失败夹具与正例夹具；AI 自签 `approved`（草稿 `signoff`/`trustStamp` 字段）一律判 `E_AI_SELF_APPROVAL` 并擦除，仅确定性工具在全部检查通过后写 `trustStamp`（`runId` 派生哈希 + 确定性工具名，不含时间戳）；封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`；`--strict` 失败 exit 1。
3. `tools/tests/validate-draft.test.mjs` 覆盖八类失败模式逐类检出、正例通过且 trust 戳由工具写、AI 自签拒绝、报告封闭键/确定性/拒写保护、与四类 epistemic 类别共存不冲突。

## Non-Goals

- 不调用 LLM、不自动修复草稿语义、不改 `knowledge-report-v1` 四通道或 `check-report-v1`。
- 不写 `analyzed/`、不改服务/MCP/控制台契约（WI19）。

## Task Route

- Type: `implementation-only change`（新工具 + 失败模式技能文档）
- Owner Docs: `docs/skills/semantic-model/ai-draft-failure-modes.md`（新建，现在时）；`docs/skills/README.md` 登记；`docs/design/knowledge-surface-epistemics.md` 不改写类别
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-organization.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `draft-tests` = `node --test tools/tests/validate-draft.test.mjs`
  - `draft-cli` = `node tools/validate-draft.mjs --input tools/tests/fixtures/validate-draft/valid.json --out _tmp/wi16/valid.json && node tools/validate-draft.mjs --input tools/tests/fixtures/validate-draft/failures.json --strict --out _tmp/wi16/failures.json; test $? -eq 1`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1515-m6-wi16-draft-gate-plan.md`

## Phase 1 — 失败模式技能文档与封闭契约

Targets: `docs/skills/semantic-model/ai-draft-failure-modes.md`, `docs/skills/README.md`
Skill: none

- [x] Add: 八类失败模式规范文档（现在时），照录 Current Baseline 的 `draft-validation-input-v1`、`draft-gate-v1` 封闭键、八类错误码与检测谓词、`runId`/`trustStamp` 公式与 CLI exit 语义、trust 戳仅由确定性工具写、四类 epistemic 共存边界（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 八类失败模式与封闭错误码定义完整可冷启动实现；无历史叙述。

## Phase 2 — `tools/validate-draft.mjs` 机械核验门

Targets: `tools/validate-draft.mjs`, `tools/tests/fixtures/validate-draft/valid.json`, `tools/tests/fixtures/validate-draft/failures.json`
Skill: none

- [x] Add: 八类失败模式机械检测（字段白名单、量词词表与声明域对齐、预算/上限不得替代证明、证据指针与最小证据完备、货币小数位与舍入规则、配置键不得冒充行为契约、WI3 非法约束/计算校验、AI 自签 `approved`/trust 戳拒绝并擦除）；全部通过后由工具写 `trustStamp`。
- [x] Add: CLI `--input <json> [--strict] [--out <path>]`；`draft-gate-v1` 封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`。
- [x] Proof: 正例与八类失败夹具落盘并实跑 CLI。

Exit Criteria:

- [x] 八类失败模式逐一被检出；AI 自签 `approved` 永不通过；trust 戳仅由确定性工具写。
- [x] 报告确定性且 `analyzed/` 零写入。

## Phase 3 — 测试与文档同步

Targets: `tools/tests/validate-draft.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/validate-draft.test.mjs` 覆盖八类失败模式逐类检出、正例工具签 trust、AI 自签拒绝、封闭键/确定性/拒写保护、epistemic 四类不冲突。
- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi16

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1515-m6-wi16-draft-gate-plan-1-7f3a9c12 to review-wi16
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1515-m6-wi16-draft-gate-plan-1-7f3a9c12
  3 阶段单结果面、冷启动自足：Current Baseline 固定 `draft-validation-input-v1`（`{schema,draft,declarations,evidence}` 及四个子对象封闭键）与 `draft-gate-v1`（`{schema,runId,accepted,errors,trustStamp,summary}`、`errors`/`summary` 封闭键）、canonicalJson + `runId = dg- + sha256(canonicalJson(input))[0:16]`、`trustStamp = validate-draft.mjs:<runId>` 仅由工具在 `accepted: true` 时写且 AI 自签先报 `E_AI_SELF_APPROVAL` 并擦除、八类检测谓词与八类封闭错误码一一对应、CLI exit 语义；Phase 1 照录不得改写（消除自定契约循环），与 WI3–WI7 口径一致；四项 verify 键绑定真实命令，Phase 2 Targets 收录全部夹具，`analyzed/` 受保护只读，无 anti-slacking 措辞，WI17/WI19 明确 successor。

## Verification

- pass draft-tests wi16-draft-tests-1 exit=0 payload=15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd
- pass draft-cli dg-0b9501201a0dfa6f exit=0 payload=15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd
- pass doc-checks wi16-doc-checks-1 exit=0 payload=15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd
- pass plan-status-check wi16-plan-status-check-1 exit=0 payload=15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd
- payload 15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd base=e177a0d381a203be66f27ba4d221a4f7061c5b84 paths=["docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1515-m6-wi16-draft-gate-plan.md","docs/skills/README.md","docs/skills/semantic-model/ai-draft-failure-modes.md","tools/tests/fixtures/validate-draft/failures.json","tools/tests/fixtures/validate-draft/valid.json","tools/tests/validate-draft.test.mjs","tools/validate-draft.mjs"]

## Closure

- dispatch audit #audit-wi16-2026-12-27-1515-m6-wi16-draft-gate-plan-1-a16c4e07 to audit-wi16
- accepted #audit-wi16-2026-12-27-1515-m6-wi16-draft-gate-plan-1-a16c4e07: 独立 closure 审计 PASS——12/12 Phase checkboxes [x]、`## Execution` = `- Executor: exec-wi16`、四项 verify 键全 exit=0（实跑 `draft-tests` 15/15、`draft-cli` 正例 `dg-0b9501201a0dfa6f` accepted=true 与 `failures.json --strict` 独立确认 exit=1 且 8/8 错误码 13 条错误、`doc-checks` exit=0、`plan-status-check` receipt integrity PASS）；`tools/validate-draft.mjs` 逐条核对钉死 Current Baseline 契约（封闭键、canonicalJson + `runId` 输入哈希、AI 自签 `E_AI_SELF_APPROVAL` + 擦除、工具独占 `trustStamp`、八谓词 1:1 且 `E_ILLEGAL_CONSTRAINT` 委托 WI3 `validate.mjs`、CLI exit 2/1/0、无时间戳、拒写 `analyzed/`、无 eval/Function）；owner doc 现在时且 5/5 契约逐字照录并登记 `docs/skills/README.md`；`analyzed/` 与 golden fixtures 零改动，`git status --short` 确认为 whole-file 归属，payload=15e3a90b7ecb8ad46541d4d76fbd7c68857bd3d41e8c4cc2dfa96146440b08bd ownership=whole-files #audit-wi16-2026-12-27-1515-m6-wi16-draft-gate-plan-1-a16c4e07
  Record-note 评估：无 bug note（无存活产品缺陷；首轮自测暴露的问题均在交付前修复，四项 verify 全绿且无回归）；无 lesson（照录封闭契约、输入哈希 runId、AI 永不自签、确定性工具独占 trustStamp 与 `analyzed/` 只读均为既有 epistemic/analyzed 纪律的直接落实，未出现新的跨会话重复错误模式）。

## Deferred But Adjudicated

### 跨项目归属与全能力投影

- Classification: `out-of-scope improvement`（另立 WI17/WI19 计划）
- Why Not Blocking Closure: 本 WI 交付 AI 草稿机械核验门；跨项目 profile 归属与服务/控制台投影由 WI17/WI19 交付。
- Successor Required: `yes` (M6-WI17, M6-WI19)
