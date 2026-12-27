---
status: active
mission: analysis-capability-supremacy
work-item: M3-WI6
verify: [field-cert-tests, field-cert-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1440-m3-wi6-field-certificate-plan 正交状态轴与一命题一证书

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M3-WI6（Autonomy: plan-first; deps: WI1 已完）；`docs/design/knowledge-surface-epistemics.md`；`docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md` K-1…K-12
> Related: `tools/analysis-denominator.mjs`、`tools/check-coverage.mjs`、`tools/knowledge-report.mjs`

## Current Baseline

- KMS 现有字段/覆盖判断以单值 `status` 或 `NOT-APPLICABLE(candidate:*)` 表达（见 `check-config-keys.mjs`、`analysis-denominator-v1` 的 52,965 `unknown`），没有把「是否观察到」「映射是否解析」「覆盖是否成立」「运行时是否激活」「由谁提议」「谁签收」分解为六条正交轴，也没有把 `no-hit → absent/unused` 的非法转述列为机械拒绝条件。
- 既可复用：`tools/analysis-denominator.mjs` 的封闭键/输入哈希 `runId`、`tools/check-coverage.mjs` 的覆盖门语义、`docs/design/knowledge-surface-epistemics.md` 的四类 `proved|measured|heuristic|judged` + `approx` + 证据纪律；`analyzed/` 受保护只读。
- 本 WI 是 M3 的地基（WI7 全通道否定门与 WI8 字段级影响分析依赖本证书格式），故一次定稳证书 schema 与五条件严格否定门。
- 本计划固定封闭契约（Phase 1 owner doc 不得改写这些定义，只能照录）：
  - 六轴封闭取值：`observation: observed|not-observed|indeterminate`；`mappingResolution: resolved|unresolved|not-applicable`；`coverage: covered|not-covered|unknown`；`runtimeActivation: active|inactive|indeterminate`；`proposedBy: ai|human|tool`；`signoff: approved|rejected|pending`。六轴各自独立赋值，禁止由任一轴推导另一轴。
  - `field-coverage-certificate-v1` 顶层封闭键恰为 `{schema, runId, proposition, axes, digest, evidence, negationGate, epistemic, verdict}`；`runId = fc- + sha256(canonicalJson(input))[0:16]`，`digest = sha256(canonicalJson({proposition, axes, evidence}))`，无时间戳、确定性排序；`verdict` 封闭集 `proved|refuted|unknown`，`epistemic` 取自四类 `proved|measured|heuristic|judged`。
  - 最小 14 字段证据（每条证书均须齐备，缺失即 fail-loud）：`surface`、`scope`、`pattern`、`channelSet`、`hitCount`、`sweepEvidence`、`targetId`、`targetField`、`sourcePath`、`sourceLine`、`mappingRule`、`runtimeEvidence`、`proposer`、`signoffActor`。每项须为非空字符串或明确数值/数组（非 null/空串），`channelSet` 与 `sweepEvidence` 允许显式空数组但须附 `scope` 说明。
  - 五条件严格否定门（全部满足才允许 `coverage: not-covered` 且 `verdict: refuted`）：(1) `channelSet` 为封闭通道全集且非空；(2) `pattern` 显式声明且可复核；(3) `scope` 显式界定数据面与范围；(4) `hitCount == 0` 且与 `sweepEvidence` 逐项一致；(5) 14 字段证据齐备且 `digest` 与规范 JSON 一致。任一不满足时否定命题强制降级 `coverage: unknown` 且 `verdict: unknown`；`observation: not-observed` 或 `hitCount == 0` 单独出现**永不**转述为 `absent`/`unused`/`not-covered`。
  - 输入 `field-certificate-input-v1` 顶层封闭键 `{schema, certificates}`；每项含 `proposition`、六轴 `axes`、14 字段 `evidence`、`epistemic`，可选 `expectedVerdict` 用于断言门结果。

## Goals

1. 新建 owner doc `docs/design/field-observability-epistemics.md`（现在时）：定义 `field-coverage-certificate-v1`、六条正交状态轴 `observation | mappingResolution | coverage | runtimeActivation | proposedBy | signoff`（不压成单一 status）、每条证书含规范 JSON SHA-256 摘要与最小 14 字段证据、五条件严格否定门、明确禁止把 `no-hit` 转述为 `absent/unused`。
2. 在 `tools/field-observability/` 实现新子命令族与库接口：`certify|inspect|verify`（本 WI 落地这三命令；全通道否定门与合成隔离属 WI7，字段级影响属 WI8）：对每条命题生成一证书（`proposition` + 六轴 + `digest = sha256(canonicalJson(proposition-and-evidence))` + ≥14 字段证据），五条件严格否定门未全满足时拒绝输出 `absent`/`unused`/`not-covered` 的否定结论，强制降级 `unknown`；封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`。
3. `tools/tests/field-observability.test.mjs` 覆盖六轴正交性（单轴变化不改他轴）、最小 14 字段证据、五条件否定门正反例、`no-hit → absent` 非法转述拒绝、规范摘要篡改检出、确定性重跑与拒写 `analyzed/`。

## Non-Goals

- 不实现全通道 sweep 登记、合成输入 `synthetic:true`/`not-rated` 校准或 `replay-fixtures.mjs`（WI7）。
- 不实现 `orm-field` 多跳字段影响、写语义契约、MCP `field_impact` 或 React 视图（WI8/WI19）。
- 不写 `analyzed/`、不改 `knowledge-report-v1` 四通道。

## Task Route

- Type: `architecture change`（新设计文档 + 新证书工具族）
- Owner Docs: `docs/design/field-observability-epistemics.md`（新建，现在时）；`docs/design/README.md` 登记
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-organization.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `field-cert-tests` = `node --test tools/tests/field-observability.test.mjs`
  - `field-cert-cli` = `node tools/field-observability/cli.mjs certify --input tools/tests/fixtures/field-observability/valid.json --out _tmp/wi6/cert.json && node tools/field-observability/cli.mjs verify --input _tmp/wi6/cert.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1440-m3-wi6-field-certificate-plan.md`

## Phase 1 — Owner doc 与证书契约

Targets: `docs/design/field-observability-epistemics.md`, `docs/design/README.md`
Skill: none

- [x] Add: 现在时 owner doc 定义六正交轴封闭取值、`field-coverage-certificate-v1` 封闭键与规范 JSON SHA-256 摘要、最小 14 字段证据清单、五条件严格否定门、禁止 `no-hit → absent/unused` 转述的纪律；在 `docs/design/README.md` 登记。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 六轴、14 字段证据、五条件否定门定义完整可冷启动实现；无历史叙述。

## Phase 2 — `tools/field-observability/` 证书引擎与 CLI

Targets: `tools/field-observability/cli.mjs`, `certificate.mjs`, `gates.mjs`, `tools/tests/fixtures/field-observability/valid.json`, `tools/tests/fixtures/field-observability/negation-reject.json`
Skill: none

- [x] Add: 六轴正交状态构造、规范 JSON SHA-256 摘要、最小 14 字段证据校验、五条件严格否定门；门未全满足时否定命题强制降级 `unknown`，禁止输出 `absent`/`unused`/`not-covered`。
- [x] Add: `cli.mjs certify|inspect|verify`；封闭键、无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`；摘要篡改或证据不足 `verify` fail-loud exit 1。
- [x] Proof: 正例与否定门拒绝夹具落 `tools/tests/fixtures/field-observability/` 并实跑 CLI。

Exit Criteria:

- [x] 单轴变化不污染其他五轴；五条件缺任一即拒绝否定结论；摘要篡改被检出。
- [x] 报告确定性且 `analyzed/` 零写入。

## Phase 3 — 测试与文档同步

Targets: `tools/tests/field-observability.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/field-observability.test.mjs` 覆盖六轴正交、14 字段证据、五条件门正反例、`no-hit → absent` 拒绝、摘要篡改、确定性与 CLI exit 语义。
- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi6

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1440-m3-wi6-field-certificate-plan-1-841f2990 to review-wi6
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1440-m3-wi6-field-certificate-plan-1-841f2990
  3 阶段单结果面、冷启动自足：Current Baseline 固定六轴封闭取值、`field-coverage-certificate-v1` 顶层封闭键与 digest/runId 公式、精确 14 字段证据名、五条件严格否定门及 `field-certificate-input-v1` 封闭输入，禁止 no-hit→absent/unused 转述；Phase 2 Targets 收录 `valid.json`/`negation-reject.json` 夹具与 `field-cert-cli` 真实命令绑定一致；四项 verify 键绑定真实命令，`analyzed/` 受保护只读，无 anti-slacking 措辞，WI7/WI8 明确 successor。

## Verification

- pass field-cert-tests wi6-field-cert-tests-1 exit=0 payload=badf2dc30823cbcd6e1d4a0b50ebe097f5989c55d4d204daec1f4b08a484c20a
- pass field-cert-cli fc-9598c21f2861bc91 exit=0 payload=badf2dc30823cbcd6e1d4a0b50ebe097f5989c55d4d204daec1f4b08a484c20a
- pass doc-checks wi6-doc-checks-1 exit=0 payload=badf2dc30823cbcd6e1d4a0b50ebe097f5989c55d4d204daec1f4b08a484c20a
- pass plan-status-check wi6-plan-status-check-1 exit=0 payload=badf2dc30823cbcd6e1d4a0b50ebe097f5989c55d4d204daec1f4b08a484c20a
- pass field-cert-tests wi6-field-cert-tests-1 exit=0 payload=f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b
- pass field-cert-cli fc-9598c21f2861bc91 exit=0 payload=f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b
- pass doc-checks wi6-doc-checks-1 exit=0 payload=f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b
- pass plan-status-check wi6-plan-status-check-1 exit=0 payload=f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b
- payload f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b base=1f9c3d5541f0211ef177ac9d3e4982ea55e72c43 paths=["docs/design/README.md","docs/design/field-observability-epistemics.md","docs/plans/analysis-capability-supremacy/2026-12-27-1440-m3-wi6-field-certificate-plan.md","tools/field-observability/certificate.mjs","tools/field-observability/cli.mjs","tools/field-observability/gates.mjs","tools/tests/field-observability.test.mjs","tools/tests/fixtures/field-observability/negation-reject.json","tools/tests/fixtures/field-observability/valid.json"]

## Closure

- dispatch audit #audit-wi6-2026-12-27-1440-m3-wi6-field-certificate-plan-1-d91a4c07 to audit-wi6
- accepted #audit-wi6-2026-12-27-1440-m3-wi6-field-certificate-plan-1-d91a4c07: PASS — independent closure audit verified all checkboxes [x], `## Execution` = `- Executor: exec-wi6`, all four verify keys with exit=0 pass lines, empty `## Closure` pre-audit; re-ran all four verify commands exit=0 (7/7 tests, runId `fc-9598c21f2861bc91`, `npm run check:docs` clean, receipt integrity PASS), plus probes: negation-reject fixture downgrades to `coverage: unknown`/`verdict: unknown` with `--strict` exit 1, tampered digest `verify` exit 1, `analyzed/` `--out` exit 2, byte-identical deterministic rerun; six orthogonal closed axes, exactly 9 closed certificate top keys, `runId`/`digest` canonical SHA-256 formulas independently recomputed, exact 14 evidence fields, five-condition strict negation gate with mandatory downgrade and explicit `no-hit → absent/unused` prohibition, closed seven-channel universe, no timestamps; owner doc present tense and registered in `docs/design/README.md`, `analyzed/` and golden fixtures untouched, whole-file ownership; payload=f0c200216a49250d81fab84c27505aea566b9ab7db914209a9021af3f93f825b ownership=whole-files #audit-wi6-2026-12-27-1440-m3-wi6-field-certificate-plan-1-d91a4c07
  Record-note 评估：无 `docs/bugs/` bug note（无存活产品缺陷；实现期自测暴露的 digest 在降级前后错配已于首轮修复，未流入任何已报告结果）；无 `docs/lessons/` lesson（六轴封闭键、输入哈希 runId、五条件否定门与禁止 no-hit→absent/unused 转述均为本计划及既有 epistemic/analyzed 纪律的直接落实，未出现新的跨会话重复错误模式）；本评估已记入 `docs/logs/2026/12-27.md` WI6 条。

## Deferred But Adjudicated

### 全通道否定门与字段级影响

- Classification: `out-of-scope improvement`（另立 WI7/WI8 计划）
- Why Not Blocking Closure: 本 WI 交付证书格式与五条件门；全通道 sweep 登记与字段级影响分析依赖本证书并由 WI7/WI8 分别交付。
- Successor Required: `yes` (M3-WI7, M3-WI8)
