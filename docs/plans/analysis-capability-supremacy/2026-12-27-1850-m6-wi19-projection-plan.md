---
status: active
mission: analysis-capability-supremacy
work-item: M6-WI19
verify: [projection-tests, projection-cli, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1850-m6-wi19-projection-plan 服务与控制台全能力投影

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M6-WI19（Autonomy: plan-first（契约面）; deps: WI5 已交付 e5cbbac, WI8 已交付 9186c0c, WI13 已交付 2a097d03, WI18 已交付 18e6c107）；`docs/architecture/knowledge-query.md`
> Related: `packages/kms-search/src/{api-catalog,openapi-canonical,http,mcp}.ts`、`packages/kms-search/web/src/{main.jsx,components/}.jsx`、`packages/kms-search/tests/fixtures/{conformance-cases.yaml,canonical-parity.json,traceability-tool-schemas.json}`

## Current Baseline

- 已投影：`graph_neighbors`/`graph_path`（MCP 15/16）、`field_impact`（MCP 17 + canonical `NopKmsSearchApi__fieldImpact` + React `field-impact.jsx`）；既有 React 视图含 `deep-trace.jsx`、`distribution.jsx`、`traceability.jsx`、`baseline-panel.jsx`。
- 未投影的新能力（WI1–WI18 已交付但仅 CLI 形态）：`analysis-denominator-v1` / `coverage-check-v1`（M1）、语义判定 `validate|assemble|prove|coverage|analyze-change` 与四值/MUS/六态（M2）、字段证书/全通道否定门/回放（M3）、运行时差分 ①③ 与 ④–⑨、量守恒五类义务（M4）、派生家族/统一变更计划/git 真值召回/资源图完成度（M5）、AI 草稿核验与基准回放（M6）。
- 契约面保护边界：三冻结夹具 `packages/kms-search/tests/fixtures/{conformance-cases.yaml,canonical-parity.json,traceability-tool-schemas.json}`（sha256 前缀 `201a0b01…` / `b9982371…` / `7bdac50b…`）**零字节改动**；MCP 工具数仅递增且既有 17 个工具位次不变；`traceabilityToolSchemas()` 与三冻结夹具的门不受影响；`analyzed/` 只读。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - **单一操作目录**：`packages/kms-search/src/api-catalog.ts` 新增 `capability-catalog-mcp-v1` 常量（导出只读能力投影表），每行封闭键 `{id, rpc, mcpTool, cli, scope, responseSchema, direction, epistemic, args}`；目录为 canonical `/r/{BizObj}__{method}`、MCP 只读工具与 React 视图的唯一事实面，CLI 为实际确定性计算后端（服务面通过受控 `spawnSync` 调用，无写 `analyzed/`、无网络、无 LLM、超时 30s）。
  - **投影集合（additive 12 项，固定顺序）**：`capability_denominator`、`capability_coverage`、`semantic_validate`、`semantic_prove`、`semantic_analyze_change`、`field_certificate`、`field_channel_negation`、`runtime_differential`、`quantity_obligations`、`derived_family`、`unified_change_plan`、`draft_validate`。每项 `rpc` 为 `NopKmsAnalysisApi__<PascalName>`，`mcpTool` 与 `id` 同名，`direction ∈ in|out|both`，`epistemic` 取自 `proved|measured|heuristic|judged` 的描述性分类（逐边呈现不伪装），`args` 仅接受已登记封闭参数键。
  - **报告契约**：每项服务/MCP 响应为 `{schema, runId, data}` 固定三键（`schema` 为对应 CLI 报告 schema 名，`runId` 与 CLI 输出逐字一致，不改类别、不改封闭报告键）；调用失败返回既有 `RpcError` 错误码，超时/越界输入不伪造空成功。
  - **React 投影**：在 `deep-trace`/`distribution`/`traceability`/`baseline-panel` 之外新增单一 `capability-panel.jsx`（在 `main.jsx` 以 additive view `capabilities` 挂载），从 `/v1/capabilities` 与本操作目录渲染 12 项能力命令、方向/认识论与最近一次只读回放摘要；既有视图行为零改动。
  - CLI `node tools/capability-projection.mjs --list | --check --catalog <api-catalog.ts> [--out <path>]`：`--list` 输出 12 项目录摘要；`--check` 校验目录键/顺序/工具位次/三冻结夹具字节/三冻结 sha256；usage/封闭键错/越界 `--out` exit 2；校验失败 exit 1；正常 exit 0。

## Goals

1. 在 `docs/architecture/knowledge-query.md` 增补「Full Capability Projection」规范段（现在时），照录 pinned `capability-catalog-mcp-v1`、12 项投影集合、三键响应契约、React 单一 capability-panel 与三冻结夹具边界（不得改写契约）。
2. 新增 `tools/capability-projection.mjs` 与 `packages/kms-search/src/capability-projection.ts`（单一操作目录服务执行 seam）：目录驱动 canonical `/r/NopKmsAnalysisApi__*`、MCP 12 个只读工具（17→29，前 17 位次不变）、React `capability-panel.jsx`；逐项呈现 `direction`/`epistemic`，不改报告类别。
3. `tools/tests/capability-projection.test.mjs` + `packages/kms-search/tests/capability-projection.test.ts`：覆盖目录 12 项封闭键/顺序、canonical 三键响应、MCP 29 工具与前 17 位次不变、三冻结夹具 sha256 字节不变、CLI 校验正反例、direction/epistemic 逐边呈现；五项 verify 全绿。

## Non-Goals

- 不修改三冻结夹具、不改 `traceabilityToolSchemas()`、不重排既有 17 MCP 工具位次、不改既有 React 视图行为。
- 不写 `analyzed/`、不调用 LLM/网络、不新增 npm 依赖；既有 CLI 报告 schema 零改动。

## Task Route

- Type: `architecture change`（契约面单一操作目录投影，plan-first）
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/age-guides/application-development-workflow.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；pnpm workspace 已安装；无端口/密钥。
- 只读输入：既有 CLI 与 `_tmp/` 报告、三冻结夹具、`packages/kms-search/src/api-catalog.ts`；服务执行 seam 仅向 `_tmp/` 写受控临时报告并立即读取删除（绝不写 `analyzed/`）。
- verify 键 → 真实命令绑定：
  - `projection-tests` = `node --test tools/tests/capability-projection.test.mjs`
  - `projection-cli` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts --out _tmp/wi19/check.json`
  - `kq-tests` = `pnpm -C packages/kms-search run typecheck && pnpm -C packages/kms-search test && git diff --exit-code HEAD -- packages/kms-search/tests/fixtures/conformance-cases.yaml packages/kms-search/tests/fixtures/canonical-parity.json packages/kms-search/tests/fixtures/traceability-tool-schemas.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1850-m6-wi19-projection-plan.md`

## Phase 1 — 规范增量

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Full Capability Projection」规范段（现在时），照录 Current Baseline 的 `capability-catalog-mcp-v1`、12 项固定投影集合、三键响应、React 单一 panel 与三冻结夹具边界（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — 单一操作目录与 CLI 校验器

Targets: `tools/capability-projection.mjs`, `packages/kms-search/src/capability-projection.ts`, `tools/tests/capability-projection.test.mjs`
Skill: none

- [x] Add: `capability-catalog-mcp-v1` 12 项目录、受控 CLI seam（30s 超时、无写 `analyzed/`）、`--list`/`--check`（目录键/顺序/位次/三冻结 sha256 字节校验）、CLI exit 2/1/0。
- [x] Proof: 真实目录校验与正反例测试。

Exit Criteria:

- [x] 目录 12 项封闭键与顺序合法；三冻结夹具字节不变；既有 17 工具位次不变。

## Phase 3 — canonical/MCP/React 接线与回归

Targets: `packages/kms-search/src/{api-catalog,openapi-canonical,http,mcp}.ts`, `packages/kms-search/web/src/{main.jsx,components/capability-panel.jsx}`, `packages/kms-search/tests/{capability-projection,mcp,wi9-query-wiring,field-impact}.test.ts`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: canonical `/r/NopKmsAnalysisApi__*`（三键响应）、MCP 12 个只读工具（17→29）、React `capability-panel.jsx` additive view；更新既有 MCP 位次断言；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: `projection-tests` / `projection-cli` / `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0。

Exit Criteria:

- [x] 五项 verify 命令全绿；三冻结夹具 `git diff --exit-code HEAD` = 0；`direction`/`epistemic` 逐边呈现。

## Execution

- Executor: exec-wi19

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1850-m6-wi19-projection-plan-1-0b509ba2 to review-wi19
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1850-m6-wi19-projection-plan-1-0b509ba2
  - 冷启动连续性、三冻结夹具/17 MCP 位次保护、3 阶段单一结果面、五项真实 verify 与 anti-slacking 均通过；12 项 CLI 后端路径与子命令实测存在，注意 `capability_coverage` 必须走 `check-coverage.mjs --gate-status` 诚实记录 violations，不得把 strict gate 的 exit 1 洗成绿。

## Verification

- pass projection-tests wi19-r1-projection-tests exit=0 payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159
  - `node --test tools/tests/capability-projection.test.mjs`: 5/5 pass; 12 closed-key rows, 29 MCP tools with first 17 invariant, three frozen sha256 prefixes, CLI --list/--check positive + negative exit codes.
- pass projection-cli wi19-r1-projection-cli exit=0 payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159
  - `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts --out _tmp/wi19/check.json`: `rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b`.
- pass kq-tests wi19-r1-kq-tests exit=0 payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159
  - `pnpm -C packages/kms-search run typecheck` clean; `pnpm -C packages/kms-search test` 819 tests / 808 pass / 11 skipped / 0 fail; `git diff --exit-code HEAD -- <three frozen fixtures>` = 0.
- pass doc-checks wi19-r1-doc-checks exit=0 payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159
  - `npm run check:docs` clean (doc references, timeliness, garbled diagnostics).
- pass plan-status-check wi19-r1-plan-status-check exit=0 payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159
  - `node tools/plan-status.mjs --check <plan>`: receipt integrity PASS; closure acceptance remains open for the independent auditor.

- payload 78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159 base=f8ceea46f75e4df2548145a6e0a84e613ad91b79 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1850-m6-wi19-projection-plan.md","packages/kms-search/src/api-catalog.ts","packages/kms-search/src/capability-projection.ts","packages/kms-search/src/http.ts","packages/kms-search/src/mcp.ts","packages/kms-search/src/openapi-canonical.ts","packages/kms-search/tests/capability-projection.test.ts","packages/kms-search/tests/field-impact.test.ts","packages/kms-search/tests/mcp.test.ts","packages/kms-search/tests/wi9-query-wiring.test.ts","packages/kms-search/web/src/components/capability-panel.jsx","packages/kms-search/web/src/main.jsx","tools/capability-projection.mjs","tools/tests/capability-projection.test.mjs"]

## Closure

- dispatch audit #audit-wi19-2026-12-27-1850-m6-wi19-projection-plan-1-c4f26640 to audit-wi19
- accepted #audit-wi19-2026-12-27-1850-m6-wi19-projection-plan-1-c4f26640: independent closure audit PASS — all 12 checkboxes [x], `- Executor: exec-wi19`, 5/5 verify keys pass (5/5 tool tests, 7/7 TS tests, 819 kq tests / 808 pass / 11 skipped, 12 catalog rows, 29 MCP tools with first 17 invariant, frozen sha256 prefixes 201a0b01/b9982371/7bdac50b, doc-checks clean), pinned Current Baseline contract implemented verbatim with honest `capability_coverage --gate-status` strictGate:fail, 30s controlled spawnSync seam, additive React capability-panel, analyzed/ and golden fixtures untouched, whole-file ownership verified; payload=78c33f1d5ba486a35c6f24c3485229e63fc889f66fd9eca8ea30657a11395159 ownership=whole-files #audit-wi19-2026-12-27-1850-m6-wi19-projection-plan-1-c4f26640
  - Record-note evaluation: no `docs/bugs/` bug note warranted (no live product defect or root-cause discovery; coverage strictGate:fail is the intended honest report, not a defect) and no `docs/lessons/` lesson warranted (single catalog, three-key response, frozen MCP positions and explicit strictGate reporting were pinned by Current Baseline and draft review, so no new durable cross-session practice rule emerged).
  - Payload paths: docs/architecture/knowledge-query.md, docs/logs/2026/12-27.md, docs/plans/analysis-capability-supremacy/2026-12-27-1850-m6-wi19-projection-plan.md, packages/kms-search/src/api-catalog.ts, packages/kms-search/src/capability-projection.ts, packages/kms-search/src/http.ts, packages/kms-search/src/mcp.ts, packages/kms-search/src/openapi-canonical.ts, packages/kms-search/tests/capability-projection.test.ts, packages/kms-search/tests/field-impact.test.ts, packages/kms-search/tests/mcp.test.ts, packages/kms-search/tests/wi9-query-wiring.test.ts, packages/kms-search/web/src/components/capability-panel.jsx, packages/kms-search/web/src/main.jsx, tools/capability-projection.mjs, tools/tests/capability-projection.test.mjs

## Deferred But Adjudicated

### 量守恒与差分接入生产 MC-09/wf-check

- Classification: `out-of-scope improvement`（需独立裁决）
- Why Not Blocking Closure: 本 WI 交付已建成能力的只读服务/控制台投影；把 WI11 研究判定面与 WI9/WI10 差分并入生产检查器口径需独立裁决。
- Successor Required: `yes` (独立裁决后的生产检查器接线计划)
