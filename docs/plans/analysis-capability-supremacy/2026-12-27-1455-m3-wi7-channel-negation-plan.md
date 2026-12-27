---
status: active
mission: analysis-capability-supremacy
work-item: M3-WI7
verify: [channel-tests, channel-cli, replay-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1455-m3-wi7-channel-negation-plan 全通道否定门与合成隔离

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M3-WI7（Autonomy: plan-first; deps: WI6 已交付 b908c61）；`docs/design/field-observability-epistemics.md`
> Related: `tools/field-observability/{certificate,gates,cli}.mjs`、`tools/analysis-denominator.mjs`、`tools/check-coverage.mjs`

## Current Baseline

- WI6 交付 `field-coverage-certificate-v1`：六正交轴、9 封闭键、14 字段证据、五条件严格否定门、封闭七通道全集 `java-accessor|property-copy|mybatis-mapper-xml|xbiz-xpl|view-binding|config-key-consumer|runtime-activation`，禁止 `no-hit → absent/unused`。
- 尚无「通道全集登记 → 逐通道 sweep 模式/范围/命中计数/证据 → `state: absent` 与 `NOT-APPLICABLE` 强制门槛」的机械执行层，也无合成输入隔离（`synthetic:true` 强制、校准恒 `not-rated`）与确定性回放工具 `replay-fixtures.mjs`。
- 既有可复用：`tools/field-observability/gates.mjs` 的五条件门、`docs/design/field-observability-epistemics.md` 的通道全集与认识论纪律、`tools/analysis-denominator.mjs` 的封闭键/哈希口径；`analyzed/` 只读。
- 本 WI 是 WI8 字段级影响的前置（WI8 deps: WI6, WI10），但可独立交付通道否定与合成隔离事实面。
- 本计划固定封闭契约（Phase 1 owner doc 不得改写这些定义，只能照录；与 WI6 `field-coverage-certificate-v1` 完全一致）：
  - `channel-registry-v1` 顶层封闭键 `{schema, runId, channels, valid}`；`runId = fcr- + sha256(canonicalJson(input))[0:16]`；`channels` 按通道名字典序排列，每项封闭键 `{channel, pattern, scope, hitCount, sweepEvidence, epistemic}`，`channel` 取 WI6 封闭七通道全集 `java-accessor|property-copy|mybatis-mapper-xml|xbiz-xpl|view-binding|config-key-consumer|runtime-activation`（缺任一通道或重复即 `valid: false`），`hitCount` 为非负整数，`sweepEvidence` 为 `{path, lines, scope}` 数组，`epistemic` 取自四类 `proved|measured|heuristic|judged`。
  - `field-sweep-input-v1` 顶层封闭键 `{schema, subject, state, channels, synthetic?}`：`state` 封闭集 `absent|NOT-APPLICABLE|present`；`channels` 为逐通道 `{channel, pattern, scope, hitCount, sweepEvidence}` 数组，须覆盖七通道全集；`synthetic` 可选对象，出现时必须含 `synthetic: true` 与 `calibration` 字段。
  - 否定门与降级口径（`state: absent` 或 `NOT-APPLICABLE`）：若七通道齐全且每通道 `pattern`、`scope`、`hitCount`、`sweepEvidence` 均齐备并满足 WI6 五条件门，则 `negationGate.passed: true`，可输出 `coverage: not-covered` + `verdict: refuted`（合法否定结论）；**任缺通道、模式、范围、命中计数或 sweep 证据即 `negationGate.passed: false`，强制降级 `coverage: unknown` + `verdict: unknown`，禁止输出 `not-covered`/`absent`/`unused`/`refuted`**——这与 WI6 §4 / `gates.mjs deriveVerdict` 一致（WI6 的 `not-covered` 是门通过后的合法否定结果，不是降级目标）。输入里自称 `state: absent`/`NOT-APPLICABLE` 但证据不足时，同样拒绝该自称并降级 `unknown`。
  - 合成隔离：任何合成输入必须显式 `synthetic: true`，缺失即 fail-loud exit 2；凡 `synthetic: true` 的校准结果恒 `calibration: not-rated`，禁止 `measured`/`proved` 校准数字。
  - `field-replay-v1` 顶层封闭键 `{schema, runId, fixture, expectedDigest, actualDigest, byteIdentical, verdict}`；`runId = fr- + sha256(canonicalJson(input))[0:16]`，`expectedDigest`/`actualDigest` 为规范 JSON SHA-256，`byteIdentical` 布尔；篡改或不一致时 `verdict: violated` 且 exit 1，一致时 `verdict: proved` 且 exit 0。
  - CLI exit 语义：usage/schema 缺失输入或非法封闭键 exit 2；门不通过且 `--strict` exit 1（不带 `--strict` 输出降级报告 exit 0）；digest/回放不一致 exit 1；拒写 `analyzed/` exit 2。

## Goals

1. 在 `docs/design/field-observability-epistemics.md` 增补「全通道 sweep 与合成隔离」规范段（现在时）：七通道逐通道登记字段（模式、范围、命中计数、sweep 证据路径）、`state: absent` 与 `NOT-APPLICABLE` 的门条件（门通过得 `not-covered`、门失败降级 `coverage: unknown` + `verdict: unknown`）与禁止 `absent`/`unused`/`refuted` 越界否定规则、合成输入 `synthetic:true` 强制与校准恒 `not-rated`、回放工具契约。
2. 在 `tools/field-observability/` 新增 `channels.mjs`、`sweep.mjs`、`synthetic.mjs` 与 `replay-fixtures.mjs`，并在 `cli.mjs` 增 `sweep|synthetic-check|replay` 子命令：
   - `channel-registry-v1`：封闭七通道全集登记；缺任一通道/模式/范围/命中计数/sweep 证据即 `negationGate.passed: false`，拒绝自称 `absent`/`NOT-APPLICABLE` 并强制降级 `coverage: unknown` + `verdict: unknown`（与 WI6 五条件门一致）；
   - 合成输入缺 `synthetic:true` 即 fail-loud exit 2，凡 `synthetic:true` 的校准结果恒 `not-rated`（不得输出 `measured`/`proved` 校准数字）；
   - `replay-fixtures.mjs` 对确定性夹具做只读回放，逐字节一致断言、输出 `field-replay-v1` 封闭报告。
3. `tools/tests/field-channels.test.mjs` 覆盖七通道齐全正反例、单通道缺失降级、`NOT-APPLICABLE` 缺证据降级、合成隔离正反例、`not-rated` 恒定、回放字节一致与篡改检出、拒写 `analyzed/`；所有报告封闭键、无时间戳、`runId=输入哈希`。

## Non-Goals

- 不实现 `orm-field` 多跳字段影响、写语义契约、MCP `field_impact` 或 React 控制台（WI8/WI19）。
- 不写 `analyzed/`、不改 `knowledge-report-v1` 四通道或 WI6 证书 schema。

## Task Route

- Type: `architecture change`（否定门执行层 + 回放工具）
- Owner Docs: `docs/design/field-observability-epistemics.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- verify 键 → 真实命令绑定：
  - `channel-tests` = `node --test tools/tests/field-channels.test.mjs`
  - `channel-cli` = `node tools/field-observability/cli.mjs sweep --input tools/tests/fixtures/field-observability/sweep-valid.json --out _tmp/wi7/sweep.json && node tools/field-observability/cli.mjs synthetic-check --input tools/tests/fixtures/field-observability/synthetic-valid.json --out _tmp/wi7/synthetic.json`
  - `replay-tests` = `node tools/field-observability/replay-fixtures.mjs --fixtures tools/tests/fixtures/field-observability/replay --out _tmp/wi7/replay.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1455-m3-wi7-channel-negation-plan.md`

## Phase 1 — 契约增量与输入定义

Targets: `docs/design/field-observability-epistemics.md`
Skill: none

- [x] Add: 「全通道 sweep 与合成隔离」规范段（现在时），照录 Current Baseline 固定契约：`channel-registry-v1`（`{schema,runId,channels,valid}` + 逐通道封闭键 `{channel,pattern,scope,hitCount,sweepEvidence,epistemic}`）、`field-sweep-input-v1`（`{schema,subject,state,channels,synthetic?}`，`state` 必填、`synthetic` 为可选对象）、`state: absent`/`NOT-APPLICABLE` 门通过得 `not-covered` / 门失败降级 `unknown` 规则、`synthetic:true` 强制与校准恒 `not-rated`、`field-replay-v1` 封闭键与 `runId=输入哈希`。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约封闭键与降级规则可冷启动实现；无历史叙述。

## Phase 2 — 通道全集门与合成隔离实现

Targets: `tools/field-observability/channels.mjs`, `sweep.mjs`, `synthetic.mjs`, `tools/field-observability/cli.mjs`, `tools/tests/fixtures/field-observability/{sweep-valid,sweep-reject,synthetic-valid,synthetic-reject}.json`
Skill: none

- [x] Add: 七通道全集登记与逐通道模式/范围/命中计数/sweep 证据校验；`state: absent` 与 `NOT-APPLICABLE` 缺任一通道或证据即 `negationGate.passed: false` 并强制降级 `coverage: unknown` + `verdict: unknown`（`--strict` exit 1），禁止 WI6 证书出现越界否定。
- [x] Add: 合成输入强制 `synthetic:true`（缺失 exit 2）、`synthetic:true` 校准恒 `not-rated`（禁止 `measured`/`proved`）；`cli.mjs sweep|synthetic-check|replay` 子命令。
- [x] Proof: 正例/反例夹具落 `tools/tests/fixtures/field-observability/{sweep-valid,sweep-reject,synthetic-valid,synthetic-reject}.json` 并实跑 CLI。

Exit Criteria:

- [x] 单通道缺失或 NOT-APPLICABLE 证据不足均 `negationGate.passed: false` 并降级 `coverage: unknown` + `verdict: unknown`（禁止 `not-covered`/`absent`/`unused`/`refuted`）；合成校准恒 `not-rated`。
- [x] 报告确定性、无时间戳、拒写 `analyzed/`。

## Phase 3 — 确定性回放与测试

Targets: `tools/field-observability/replay-fixtures.mjs`, `tools/tests/fixtures/field-observability/replay/`, `tools/tests/field-channels.test.mjs`, `tools/tests/field-observability.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `replay-fixtures.mjs` 只读回放确定性夹具，逐字节一致断言、篡改检出、输出 `field-replay-v1` 封闭报告、拒写 `analyzed/`。
- [x] Fix: `tools/tests/field-observability.test.mjs` 的 CLI 命令集与 exit 断言（WI6 现有 `COMMANDS=['certify','inspect','verify']` 与共享 dispatch 随本 WI 扩展为 `certify|inspect|verify|sweep|synthetic-check|replay`，保留 WI6 所有既有断言不变量，包括 `runCli([]).status===2`、未知子命令、缺失输入、`verify` 篡改 exit 1、拒写 `analyzed/`）。
- [x] Add: `tools/tests/field-channels.test.mjs` 覆盖七通道正反例、降级、合成隔离、`not-rated`、回放一致性与篡改、CLI exit 语义；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 五项 verify 命令全 exit 0。

Exit Criteria:

- [x] 五项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi7

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1455-m3-wi7-channel-negation-plan-1-86c4ef63 to review-wi7
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1455-m3-wi7-channel-negation-plan-1-86c4ef63
  3 阶段单结果面、冷启动自足：Current Baseline 固定 `channel-registry-v1`、`field-sweep-input-v1`、`field-replay-v1` 封闭键、`state` 封闭集、`synthetic:true`/`not-rated`、runId/digest 口径与 exit 语义，且否定门口径与 WI6 §4 / `gates.mjs deriveVerdict` 一致（门通过得 `not-covered` + `refuted`，门失败 `negationGate.passed: false` 并降级 `coverage: unknown` + `verdict: unknown`，禁止 `absent`/`unused`/`refuted` 越界）；Goals、Phase 1 Add、Phase 2 Add/Exit Criteria 与之一致；五项 verify 键绑定真实命令，Phase 2/3 Targets 收录全部夹具与 `tools/tests/field-observability.test.mjs` 显式 Fix（CLI 扩展共存断言），`analyzed/` 受保护只读，无 anti-slacking 措辞，WI8/WI19 为明确 successor。

## Verification

- pass channel-tests wi7-channel-tests exit=0 payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621
- pass channel-cli fcr-0e5dfe3508dec331 exit=0 payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621
- pass replay-tests fr-49a743e518ead72e exit=0 payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621
- pass doc-checks wi7-doc-checks exit=0 payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621
- pass plan-status-check wi7-plan-status exit=0 payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621
- payload c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621 base=b908c614424c0746876c91bde524c6f7f311e2e7 paths=["docs/design/field-observability-epistemics.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1455-m3-wi7-channel-negation-plan.md","tools/field-observability/channels.mjs","tools/field-observability/cli.mjs","tools/field-observability/replay-fixtures.mjs","tools/field-observability/sweep.mjs","tools/field-observability/synthetic.mjs","tools/tests/field-channels.test.mjs","tools/tests/field-observability.test.mjs","tools/tests/fixtures/field-observability/replay/sweep-reject.json","tools/tests/fixtures/field-observability/replay/sweep-valid.json","tools/tests/fixtures/field-observability/replay/synthetic-valid.json","tools/tests/fixtures/field-observability/sweep-reject.json","tools/tests/fixtures/field-observability/sweep-valid.json","tools/tests/fixtures/field-observability/synthetic-reject.json","tools/tests/fixtures/field-observability/synthetic-valid.json"]

## Closure

- dispatch audit #audit-wi7-2026-12-27-1455-m3-wi7-channel-negation-plan-1-a7f3c209 to audit-wi7
- accepted #audit-wi7-2026-12-27-1455-m3-wi7-channel-negation-plan-1-a7f3c209: 独立收口审计通过：七通道封闭全集、逐通道 pattern/scope/hitCount/sweepEvidence/epistemic、门通过 `not-covered`+`refuted` 与门失败 `negationGate.passed:false`→`coverage:unknown`+`verdict:unknown`（永不输出 `not-covered`/`absent`/`unused`/`refuted`）、`synthetic:true` 强制与校准恒 `not-rated`、`field-replay-v1` 封闭键/runId/digest、CLI 六子命令与 WI6 共存、`analyzed/` 拒写、无时间戳与五项 verify + WI6 8/8 全 exit=0；payload=c7d5093e61f68859a3bda428e99dd885f5f49dadc48f23cf4e75f079e9088621 ownership=whole-files #audit-wi7-2026-12-27-1455-m3-wi7-channel-negation-plan-1-a7f3c209
  Record-note 评估：无 bug note（实现期首轮自测暴露的问题均在工具与单测内修复，未流入已报告结果，无活产品缺陷）；无 lesson（封闭键、WI6 五条件门复用、输入哈希 runId 与 `analyzed/` 只读均为本计划与既有 epistemic/analyzed 纪律的直接落实，无新跨会话重复错误模式）。非阻塞一致性观察：`docs/roadmaps/analysis-capability-supremacy-roadmap.md` M3-WI7 deliverable 旧句「否则降级 `not-covered`」与 Current Baseline/owner doc §7.2/实现「降级 `unknown`」措辞冲突，属 roadmap prose 漂移、不在本计划 Targets，建议 coordinator 在勾选时同步改为 `unknown`；该冲突未触发新 lesson（AGENTS.md one-fact-one-surface 与计划基线权威已覆盖）。

## Deferred But Adjudicated

### 字段级影响与写语义契约

- Classification: `out-of-scope improvement`（另立 WI8 计划；deps 还含 WI10）
- Why Not Blocking Closure: 本 WI 交付全通道否定门与合成隔离；字段级多跳影响与 MCP/React 投影由 WI8/WI19 交付。
- Successor Required: `yes` (M3-WI8, M6-WI19)
