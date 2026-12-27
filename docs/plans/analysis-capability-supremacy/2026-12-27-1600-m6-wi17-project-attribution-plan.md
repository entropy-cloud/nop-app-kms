---
status: active
mission: analysis-capability-supremacy
work-item: M6-WI17
verify: [profile-tests, profile-cli, isolation-regression, doc-checks, plan-status-check]
---

# 2026-12-27-1600-m6-wi17-project-attribution-plan 跨项目归属纪律与语义合同

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M6-WI17（Autonomy: plan-first; deps: WI5 已交付 e5cbbac）；`docs/context/ai-autonomy-policy.md`；`docs/context/codebase-map.md`
> Related: `tools/analysis-denominator.mjs`、`tools/semantic-core/cli.mjs`、`tools/field-observability/cli.mjs`、`tools/validate-draft.mjs`

## Current Baseline

- 既有分析工具默认读取约定路径 `analyzed/erp-*` 与默认 ERP 根 `/Volumes/data2/app/nop-app-erp`（如 `check-model-consistency.mjs`、`check-arch-patterns.mjs`、`check-config-keys.mjs`），**没有机器权威的项目 profile 与 `--project <短名>` 首步必填门**；锚点不携带项目归属，跨项目读取仅靠路径参数，存在隐式跨项目读取风险。
- 已交付的能力面（WI1–WI7/WI16/WI18）均遵循只读 `analyzed/`、确定性报告、`runId=输入哈希`，但尚缺统一的项目归属边界与 `semantic-contract-v1` 跨项目通道。
- 本仓已知两个真实项目数据面：`nop-app-kms`（本仓）与 `nop-app-erp`（只读 sibling checkout `/Volumes/data2/app/nop-app-erp`，已有 `analyzed/erp-*` 数据面）；第二项目端到端隔离回归可用这两个项目做正反例。
- 本 WI 是契约/归属面变更，标 `plan-first`；不改现有工具的默认行为以外的产品语义，不改 `analyzed/`。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `profiles/<project>.profile.yaml`：封闭键恰为 `{schema, project, displayName, allowedRoots, dataPlanes, anchors, semanticContracts, readonly}`。`schema` 常量 `project-profile-v1`；`project` 为 `[a-z][a-z0-9-]*` 短名；`displayName` 非空字符串；`allowedRoots` 为非空绝对路径数组（须真实存在，`kms` 为本仓根，`erp` 为 `/Volumes/data2/app/nop-app-erp`）；`dataPlanes` 为相对 `allowedRoots` 的非空路径数组；`anchors` 为非空字符串数组（指向本项目内真实文件路径）；`semanticContracts` 为 `semantic-contract-v1` 文件路径数组（可空数组）；`readonly: true|false` 为机器可执行只读标记（`erp` 必须 `true`）。未知/缺失键或越界根一律 fail-loud exit 2。
  - `semantic-contract-v1`（JSON）：封闭键恰为 `{schema, from, to, allowedCrossings, epistemic, reason}`；`schema` 常量 `semantic-contract-v1`；`from`/`to` 为不同项目短名；`allowedCrossings` 为 `{anchor, fields, symbols}` 对象封闭键（`fields`/`symbols` 为字符串数组，可空数组）；`epistemic ∈ proved|measured|heuristic|judged`；`reason` 非空字符串。跨项目锚点仅当存在双方 profile 与合同且 `<anchor>` 命中 `allowedCrossings` 时放行，否则拒绝。
  - `project-attribution-check-v1` 顶层封闭键恰为 `{schema, runId, project, anchor, targetProject, contract, allowed, reasons, summary}`；`runId = pa- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`allowed` 布尔；`reasons` 为封闭字符串数组（含 `E_MISSING_PROJECT|E_UNKNOWN_PROJECT|E_ANCHOR_ATTRIBUTION|E_CROSS_PROJECT_UNCONTRACTED|E_OUT_OF_BOUNDS_ROOT|E_PROFILE_SCHEMA|E_CONTRACT_SCHEMA|E_OUT_PROTECTED` 中的实际命中）；`summary` 封闭键 `{profileLoaded, anchorChecked, contractChecked}`；确定性排序、无时间戳、拒写 `analyzed/`。
  - CLI `node tools/project-profile.mjs check --project <短名> [--anchor <project>:<path>] [--target-project <短名> --contract <contract.json>] [--strict] [--out <path>]`：usage/缺 `--project`/未知项目/profile 封闭键错/越界根/合同封闭键错/`--out` 写 `analyzed/` 一律 exit 2；归属或合同门拒绝且 `--strict` exit 1（不带 `--strict` 输出 `allowed: false` 报告 exit 0）；全部通过 exit 0。
  - 第二项目真实正例锚点：`erp:docs/architecture/entity-state-machine-bean.md`（`/Volumes/data2/app/nop-app-erp` 中真实存在），`kms:docs/architecture/project-attribution.md`（本仓真实存在）；跨项目拒绝用例为 `--project kms --anchor erp:docs/architecture/entity-state-machine-bean.md --strict`。

## Goals

1. 新建 owner doc `docs/architecture/project-attribution.md`（现在时）：定义 `profiles/<project>.profile.yaml` 为机器权威（`project` 短名、显示名、allowedRoots、dataPlanes、anchors、semanticContracts、readonly），`--project <短名>` 为所有分析任务首步必填，锚点格式 `<project>:<anchor>`，`semantic-contract-v1` 为跨项目唯一合同通道（显式声明两端项目、允许交叉的字段/符号集合与 epistemic），零隐式跨项目读取；落 `profiles/kms.profile.yaml` 与 `profiles/erp.profile.yaml`。
2. 新增 `tools/project-profile.mjs` 与 `tools/tests/project-attribution.test.mjs`：
   - `resolveProfile(project, { profilesDir, allowedRoots })`：机器权威 reload、封闭键校验、路径越界 fail-loud；
   - `assertAttribution(anchor, expectedProject)`：锚点必带 `<project>:` 前缀，缺前缀或跨项目引用无合同即拒绝；
   - `assertCrossProject(from, to, contract, operation)`：只经 `semantic-contract-v1` 或显式 profile 路径放行，否则 exit 2/抛错；
   - CLI `node tools/project-profile.mjs check --project <短名> [--anchor <anchor>] [--target-project <短名> --contract <contract.json>]`。
3. 第二项目端到端隔离回归：以 `kms` 与 `erp` profile 做正反例（erp profile 只读消费 `/Volumes/data2/app/nop-app-erp` 与 `analyzed/erp-*`；未声明合同的跨项目锚点被拒），输出 `project-attribution-check-v1` 封闭报告（无时间戳、确定性排序、`runId=输入哈希`、拒写 `analyzed/`），并 `tools/tests/fixtures/project-attribution/` 落两项目正例与跨项目拒绝夹具。

## Non-Goals

- 不重写所有既有检查器以强制 `--project`（那属 WI19 全能力投影范围）；本 WI 交付机器权威 profile、归属/合同工具与隔离回归，道路图各工具后续按 WI19 接线。
- 不写 `analyzed/`、不改 `state.yaml`/golden wire contract、不改服务/MCP/控制台契约。
- 不引入 LLM 或外部网络。

## Task Route

- Type: `architecture change`（跨项目归属契约与工具）
- Owner Docs: `docs/architecture/project-attribution.md`（新建，现在时）；`docs/architecture/README.md` 或 `docs/index.md` 按需登记；`profiles/*.profile.yaml`
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-organization.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖（使用 `node:fs`/`node:crypto` + 极简 YAML 子集解析或 JSON-compatible YAML，不用 npm 包）；无端口/密钥。
- 只读输入：`/Volumes/data2/app/nop-app-erp`（仅存在时用于隔离回归）、`analyzed/erp-*`、`profiles/*.profile.yaml`。
- verify 键 → 真实命令绑定：
  - `profile-tests` = `node --test tools/tests/project-attribution.test.mjs`
  - `profile-cli` = `node tools/project-profile.mjs check --project kms --anchor kms:docs/architecture/project-attribution.md --out _tmp/wi17/kms.json && node tools/project-profile.mjs check --project erp --anchor erp:docs/architecture/entity-state-machine-bean.md --out _tmp/wi17/erp.json`
  - `isolation-regression` = `node tools/project-profile.mjs check --project kms --anchor erp:docs/architecture/entity-state-machine-bean.md --strict --out _tmp/wi17/reject.json; test $? -eq 1`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1600-m6-wi17-project-attribution-plan.md`

## Phase 1 — 归属契约与两项目 profile

Targets: `docs/architecture/project-attribution.md`, `docs/architecture/README.md`, `profiles/kms.profile.yaml`, `profiles/erp.profile.yaml`
Skill: none

- [x] Add: 现在时 owner doc 照录 Current Baseline 的 `profiles/<project>.profile.yaml` 封闭键、`semantic-contract-v1` 封闭键、`project-attribution-check-v1` 封闭键与 `runId`、`--project` 首步必填、`<project>:<anchor>` 归属锚点、唯一跨项目合同通道、CLI exit 表与零隐式跨项目读取纪律（不得改写）；落两项目 profile（`kms`、`erp`，`erp` 只读），并登记 `docs/architecture/README.md`。
- [x] Proof: `npm run check:docs` 绿；两 profile 可由机器权威载入。

Exit Criteria:

- [x] 契约封闭键与项目归属边界完整；无历史叙述。

## Phase 2 — `tools/project-profile.mjs` 与归属/合同门

Targets: `tools/project-profile.mjs`, `tools/tests/fixtures/project-attribution/{kms-pass,erp-pass,cross-reject,contract}.json`
Skill: none

- [x] Add: `resolveProfile`/`assertAttribution`/`assertCrossProject` 与 CLI `check --project [--anchor] [--target-project --contract] [--strict] [--out]`；按 Current Baseline `project-attribution-check-v1` 封闭键、`runId=输入哈希`、确定性排序、拒写 `analyzed/` 与 CLI exit 表实现（usage/schema/未知项目/越界根/analyzed 写 exit 2；门拒绝 `--strict` exit 1，不带 `--strict` 输出 `allowed: false` exit 0）。
- [x] Add: 两项目正例与跨项目拒绝夹具落 `tools/tests/fixtures/project-attribution/`。
- [x] Proof: `profile-cli` 与 `isolation-regression` 实跑。

Exit Criteria:

- [x] `--project` 首步必填；跨项目无合同零放行；`analyzed/` 零写入。

## Phase 3 — 隔离回归测试与日志

Targets: `tools/tests/project-attribution.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/project-attribution.test.mjs` 覆盖两项目 profile 载入、封闭键、锚点归属、合同允许/拒绝、越界根、确定性报告、拒写保护与第二项目端到端隔离回归。
- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 五项 verify 命令全 exit 0。

Exit Criteria:

- [x] 五项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi17

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1600-m6-wi17-project-attribution-plan-1-ec0bdc48 to review-wi17
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1600-m6-wi17-project-attribution-plan-1-ec0bdc48
  3 阶段单结果面、冷启动自足：Current Baseline 固定 `profiles/<project>.profile.yaml` 8 封闭键与 `readonly` 语义、`semantic-contract-v1` 6 封闭键含 `allowedCrossings` 与 `epistemic` 枚举、`project-attribution-check-v1` 9 封闭键含 `runId = pa- + sha256(canonicalJson(input))[0:16]` 与 8 类封闭 reason 码、无歧义 CLI exit 表（usage/schema/未知项目/越界根/analyzed 写=2；门拒绝 `--strict`=1、非 strict=0）及两项目真实锚点；Phase 1 照录不得改写（消除自定契约循环），并登记 `docs/architecture/README.md`；Phase 2 Targets 列出全部夹具；五项 verify 键绑定真实命令，`analyzed/` 受保护只读，无 anti-slacking 措辞，WI19 明确 successor。

## Verification

- pass profile-tests r1-wi17-profile-tests-9of9 exit=0 payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e
- pass profile-cli pa-0369e0bd10f33aef exit=0 payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e
- pass isolation-regression pa-60723156713525c0 exit=0 payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e
- pass doc-checks r1-wi17-doc-checks exit=0 payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e
- pass plan-status-check r1-wi17-plan-status exit=0 payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e
- payload f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e base=18e6c10776dc6bf849ba8574a07937c6dc293a23 paths=["docs/architecture/README.md","docs/architecture/project-attribution.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1600-m6-wi17-project-attribution-plan.md","profiles/erp.profile.yaml","profiles/kms.profile.yaml","tools/project-profile.mjs","tools/tests/fixtures/project-attribution/contract.json","tools/tests/fixtures/project-attribution/cross-reject.json","tools/tests/fixtures/project-attribution/erp-pass.json","tools/tests/fixtures/project-attribution/kms-pass.json","tools/tests/project-attribution.test.mjs"]

## Closure

- dispatch audit #audit-wi17-2026-12-27-1600-m6-wi17-project-attribution-plan-1-980bae55 to audit-wi17
- accepted #audit-wi17-2026-12-27-1600-m6-wi17-project-attribution-plan-1-980bae55: PASS — 5/5 verify commands exit=0, strict cross-project refusal genuinely exit=1 with E_CROSS_PROJECT_UNCONTRACTED, pinned closed contracts + deterministic runId + analyzed/ write refusal + zero implicit cross-project reads verified, verbatim owner doc + `npm run check:docs` clean + analyzed/ and golden fixtures untouched + whole-file ownership, payload=f719e36c1b03458b9c451b06d8f45367101dcc2f7de4a9cefbc457c8cd9fee9e ownership=whole-files #audit-wi17-2026-12-27-1600-m6-wi17-project-attribution-plan-1-980bae55
  Record-note evaluation: no bug note (no live product defect; single self-test reason-code reuse fixed before any reported result; strict refusal behaves as contracted), no lesson (verbatim closed contracts, input-hash runId, analyzed/ write refusal and two-project positive/negative fixtures are direct instantiations of existing attribution and epistemic discipline; no new cross-session repeated error pattern).
  Payload paths: docs/architecture/README.md, docs/architecture/project-attribution.md, docs/logs/2026/12-27.md, docs/plans/analysis-capability-supremacy/2026-12-27-1600-m6-wi17-project-attribution-plan.md, profiles/erp.profile.yaml, profiles/kms.profile.yaml, tools/project-profile.mjs, tools/tests/fixtures/project-attribution/contract.json, tools/tests/fixtures/project-attribution/cross-reject.json, tools/tests/fixtures/project-attribution/erp-pass.json, tools/tests/fixtures/project-attribution/kms-pass.json, tools/tests/project-attribution.test.mjs.

## Deferred But Adjudicated

### 既有工具强制 --project 接线

- Classification: `out-of-scope improvement`（另立 WI19 契约面投影）
- Why Not Blocking Closure: 本 WI 交付机器权威 profile、归属/合同工具与隔离回归；把所有既有检查器统一接线到 `--project` 属 WI19 单一操作目录投影范围。
- Successor Required: `yes` (M6-WI19)
