---
status: active
mission: analysis-capability-supremacy
work-item: M3-WI8
verify: [field-impact-tests, field-impact-cli, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1655-m3-wi8-field-impact-plan 字段级影响分析与写语义契约

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M3-WI8（Autonomy: plan-first; deps: WI6 已交付 b908c61, WI10 已交付 e146f48）；`docs/design/field-observability-epistemics.md`；`docs/architecture/knowledge-query.md`
> Related: `packages/kms-search/src/{graph,http,mcp,api-catalog,openapi-canonical}.ts`、`tools/build-artifact-graph.mjs`、`tools/artifact-graph-walk.mjs`、`packages/kms-search/web/src/main.jsx`

## Current Baseline

- WI5 统一工件图 `erp-artifact-graph-v1` 已有 103,040 节点 / 183,117 边（逐边 `provenance`/`epistemic`，`name-match` 恒 heuristic），`tools/artifact-graph-walk.mjs` 已验证 `orm-field` 多跳可达 `view-col`/`dict`/`java-method`。
- WI6/WI7 已交付 `field-coverage-certificate-v1` 六轴证书与七通道否定门；当前仍缺「字段级影响分析 + 写语义契约」：没有从 `orm-field` 出发的方向标注 `in/out` 多跳投影 `view-col|dict|java-method|rule|testcase`，没有把写候选严格限定为显式 operation contract 精确命中（页面字段与控件恒只读），也没有 MCP `field_impact` 工具与 React 控制台字段视图。
- 既有服务/契约面：`packages/kms-search/src/mcp.ts` 16 工具（首 14 位次冻结 + `graph_neighbors`/`graph_path`），`api-catalog.ts` / `http.ts` / `openapi-canonical.ts` 三处 canonical 操作目录；三冻结夹具 `packages/kms-search/tests/fixtures/{conformance-cases.yaml,canonical-parity.json,traceability-tool-schemas.json}`（sha256 前缀 `201a0b01…` / `b9982371…` / `7bdac50b…`）**零字节改动**；MCP 工具数递增且前序位次不变。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `field-impact-v1` 报告顶层封闭键 `{schema, runId, field, candidates, writeContract, summary}`；`runId = fi- + sha256(canonicalJson(input))[0:16]`，其中 `input` 的规范化 JSON 为 `{field, includeHeuristic, contract}`（`contract` 缺省为 `null`，不含图文件路径或时钟戳），canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳；`field` 为输入 `orm-field:<Entity>.<prop>` 节点 id。
  - `candidates[]` 每项封闭键 `{targetId, targetKind, hops, direction, via, provenance, epistemic}`：`targetKind` 取统一工件图原生 16 类子集 `view-col|dict|java-method|state-transition|test`（roadmap 词表映射：`rule` → `state-transition`/`xbiz-action` 原生声明边，`testcase` → 原生 `test:` 节点，零虚构节点类型），`direction ∈ in|out`（按统一工件图边的存储方向对遍历方向逐边标注），`via` 为路径边 kind 数组，`epistemic` 直接继承 `artifact_edges.epistemic ∈ measured|heuristic`（禁止无依据升格为 `proved`/`judged`）；`name-match` 边恒 `heuristic` 且可通过 `includeHeuristic=false` 过滤；不存在命中不是 `absent/unused`，而是 `NONE`（合法空集，附分母与通道证据）。
  - `writeContract` 封闭键 `{mode, writeCandidates, readOnlyTargets, reason}`：`mode ∈ exact-contract|none`；`writeCandidates` 为 `{targetId, operation, action∈create|update, actors}` 数组；`readOnlyTargets` 为 `{targetId, targetKind, write:false}` 数组（页面字段 `view-col` 与 `dict` 恒只读）；`reason ∈ exact-contract-matched|no-exact-operation-contract`。契约输入 `{schema, operation, targetField, match:'exact', domain, actors}`（封闭键），仅精确命中输出 `create|update` 写候选，禁止从 `java-method` 启发式推断写语义。
  - `summary` 封闭键 `{denominatorNodes, denominatorEdges, reachableNodes, candidateCount, heuristicCount, writeCandidateCount, none, channelEvidence}`；`channelEvidence` 为 `{surface, pattern, scope, hitCount, sweepEvidence}` 结构，支撑 `NONE` 合法空集，禁止 `no-hit → absent/unused` 转述。
  - CLI `node tools/field-impact.mjs --graph <artifact-graph.sqlite> --field <orm-field id> [--contract <contract.json>] [--include-heuristic] [--strict] [--out <path>]`：usage/缺图/缺字段/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且图不存在或输入字段不在图中 exit 1；正常分析 exit 0。
  - 服务投影（本 WI 同步落地）：canonical `/r/NopKmsSearchApi__fieldImpact`（additive 操作目录与 `openapi-canonical.ts`）、MCP 第 17 个只读工具 `field_impact`（前 16 位次零变动）、React 控制台新增字段视图组件（在既有 `deep-trace`/`distribution`/`traceability`/`baseline-panel` 之外 additive，不改既有视图行为）。三冻结夹具字节不变。

## Goals

1. 在 `docs/architecture/knowledge-query.md` 增补「Field-Level Impact And Write Semantics」规范段（现在时），照录 pinned 封闭契约、写语义精确命中纪律、`NONE` 合法空集与 `no-hit → absent/unused` 禁止转述、direction/epistemic 逐边呈现与服务投影边界。
2. 新增 `tools/field-impact.mjs` 只读工具：在统一工件图上从 `orm-field` 多跳到原生 `view-col|dict|java-method|state-transition|test`（对应 roadmap `rule|testcase` 词表），逐候选标注 `in/out`、`via`、`provenance`、`epistemic`；仅显式 operation contract 精确命中输出 `create/update` 写候选；页面字段/控件恒只读；`field-impact-v1` 封闭报告、确定性、`runId`、拒写 `analyzed/`。
3. 服务与控制台 additive 投影：canonical `NopKmsSearchApi__fieldImpact`、MCP `field_impact`（16→17，前序位次不变）、React 字段视图；三冻结夹具（路径与 sha256 前缀见 Current Baseline）字节不变；`tools/tests/field-impact.test.mjs` 与 `packages/kms-search/tests/field-impact.test.ts` 覆盖多跳、方向、写契约正反例、启发式过滤、MCP 位次与夹具不变；`pnpm -C packages/kms-search run typecheck` 与 `pnpm -C packages/kms-search test` 全绿。

## Non-Goals

- 不实现 WI19 全能力投影的其余语义/覆盖/差分/量守恒操作（WI19）。
- 不修改 `analyzed/`、不重建统一工件图、不修改三冻结夹具、不触碰既有 16 个 MCP 工具位次或既有 React 视图行为。
- 不做全通道否定门（WI7 已交付）或跨项目 profile（WI17 已交付）。

## Task Route

- Type: `architecture change`（新分析工具 + 服务/MCP/React additive 契约面，plan-first）
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/age-guides/application-development-workflow.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；pnpm workspace 已安装；无端口/密钥。
- 只读输入：`packages/kms-search/index-data/artifact-graph.sqlite`（WI5 统一工件图）、`tools/tests/fixtures/field-impact/`；输出写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `field-impact-tests` = `node --test tools/tests/field-impact.test.mjs`
  - `field-impact-cli` = `node tools/field-impact.mjs --graph packages/kms-search/index-data/artifact-graph.sqlite --field orm-field:app.erp.sal.dao.entity.ErpSalOrder.docStatus --out _tmp/wi8/impact.json`
  - `kq-tests` = `pnpm -C packages/kms-search run typecheck && pnpm -C packages/kms-search test && git diff --exit-code HEAD -- packages/kms-search/tests/fixtures/conformance-cases.yaml packages/kms-search/tests/fixtures/canonical-parity.json packages/kms-search/tests/fixtures/traceability-tool-schemas.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1655-m3-wi8-field-impact-plan.md`

## Phase 1 — 规范增量

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Field-Level Impact And Write Semantics」规范段（现在时），照录 Current Baseline 的 `field-impact-v1` / `writeContract` 封闭契约、方向/启发式/`NONE` 与禁止转述纪律、服务 additive 投影边界（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；三冻结夹具与既有 MCP 位次边界写明。
- [x] `No owner-doc update required`（除本 owner doc）。

## Phase 2 — 只读 `tools/field-impact.mjs`

Targets: `tools/field-impact.mjs`, `tools/tests/fixtures/field-impact/{contract-exact,contract-miss,graph-mini}.json`, `tools/tests/field-impact.test.mjs`
Skill: none

- [x] Add: 统一工件图 BFS 多跳投影（5 类目标）、`in/out` 方向、路径/边 kind、`provenance`/`epistemic`（`name-match` 恒 heuristic 可过滤）、精确 operation contract 写候选、页面字段/控件恒只读、`NONE` 空集与拒写保护、CLI exit 表。
- [x] Proof: 真实图与迷你夹具正/反例实跑。

Exit Criteria:

- [x] 仅精确 operation contract 命中输出 `create/update` 写候选；无命中不冒充写语义。
- [x] `field-impact-v1` 确定性、无时间戳、拒写 `analyzed/`。

## Phase 3 — 服务与控制台 additive 投影及回归

Targets: `packages/kms-search/src/{api-catalog,openapi-canonical,http,mcp}.ts`, `packages/kms-search/web/src/main.jsx`, `packages/kms-search/web/src/components/field-impact.jsx`, `packages/kms-search/tests/field-impact.test.ts`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: canonical `NopKmsSearchApi__fieldImpact`（复用 Phase 2 引擎逻辑）、MCP 第 17 个只读工具 `field_impact`（前 16 位次零变动）、React 字段视图（additive）；新增服务测试断言三冻结夹具字节不变与 MCP 17 工具位次。
- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: `kq-tests`（typecheck + 全量单测 + 三冻结夹具 `git diff --exit-code HEAD`）与其余四项 verify 全绿。

Exit Criteria:

- [x] 五项 verify 命令全绿；三冻结夹具 sha256 字节不变；`No further owner-doc update required`。

## Execution

- Executor: exec-wi8

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1655-m3-wi8-field-impact-plan-1-4c9a7e12 to review-wi8
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1655-m3-wi8-field-impact-plan-1-4c9a7e12
  独立冷启动草稿复核：3 阶段单结果面、格式门 receipt integrity PASS；3 项首轮阻塞已逐项修复并可冷启动实现——(1) targetKind 收敛至统一工件图原生 `view-col|dict|java-method|state-transition|test` 并显式给出 roadmap `rule|testcase` 词表映射，`epistemic` 限 `measured|heuristic` 不升格；(2) 三冻结夹具路径更正为 `packages/kms-search/tests/fixtures/...` 并附 sha256 前缀 `201a0b01…`/`b9982371…`/`7bdac50b…`，`kq-tests` 绑定 `git diff --exit-code HEAD -- <三夹具>` 实跑 exit 0；(3) `runId` 规范化输入 `{field,includeHeuristic,contract}` 与 `writeContract`/`summary` 内部封闭键全部固定。`pnpm -C packages/kms-search test` 基线全绿（808 tests/797 pass/0 fail/11 skipped），typecheck 与 `npm run check:docs` exit 0，MCP 16→17 additive 与前 16 位次边界成立，WI6/WI10 已交付，_protected 面 `analyzed/` 只读与反松懈措辞合规；status draft→active。

## Verification

- pass field-impact-tests fi-tests-8of8 exit=0 payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd
- pass field-impact-cli fi-6615ac311661a58a exit=0 payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd
- pass kq-tests fi-kq-tests-812 exit=0 payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd
- pass doc-checks fi-doc-checks exit=0 payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd
- pass plan-status-check fi-plan-status-check exit=0 payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd
- payload f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd base=e146f48f0c6c7c9acb9fc0cca4d422455d34c6f1 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1655-m3-wi8-field-impact-plan.md","packages/kms-search/src/api-catalog.ts","packages/kms-search/src/field-impact.ts","packages/kms-search/src/http.ts","packages/kms-search/src/mcp.ts","packages/kms-search/src/openapi-canonical.ts","packages/kms-search/tests/field-impact.test.ts","packages/kms-search/tests/mcp.test.ts","packages/kms-search/tests/wi9-query-wiring.test.ts","packages/kms-search/web/src/components/field-impact.jsx","packages/kms-search/web/src/main.jsx","tools/field-impact.mjs","tools/tests/field-impact.test.mjs","tools/tests/fixtures/field-impact/contract-exact.json","tools/tests/fixtures/field-impact/contract-miss.json","tools/tests/fixtures/field-impact/graph-mini.json"]

## Closure

- dispatch audit #audit-wi8-2026-12-27-1655-m3-wi8-field-impact-plan-1-b7e4c19a to audit-wi8
- accepted #audit-wi8-2026-12-27-1655-m3-wi8-field-impact-plan-1-b7e4c19a: 独立收口审计 PASS：全量 [x]、Executor=exec-wi8、五项 verify 实跑 exit=0（field-impact-tests 8/8、field-impact-cli fi-6615ac311661a58a 841 候选、kq-tests typecheck + 812 tests 801 pass/11 skipped/0 fail + 三冻结夹具 `git diff --exit-code HEAD` 0、`doc-checks`、`plan-status-check`），`field-impact-v1` 封闭键（6 顶层 / 7 候选 / 4 writeContract / 8 summary）、输入哈希 runId、graph-native 五类 targetKinds、逐边 in/out 与 measured|heuristic、仅精确契约 create/update 写候选、view-col/dict 恒只读、NONE 合法空集与 channelEvidence、拒写 analyzed/ 与无时间戳全部核实；canonical `/r/NopKmsSearchApi__fieldImpact`、MCP 17 工具前 16 位次不变、traceabilityToolSchemas() 未触碰、React 字段视图 additive、`npm run check:docs` 绿、owner doc 现在时且照录契约、analyzed/ 未触及、whole-file ownership；payload=f545fc465d274ca6c1fba8e6ef28bb432b016b4d5e9a298858b81369f924e0fd ownership=whole-files #audit-wi8-2026-12-27-1655-m3-wi8-field-impact-plan-1-b7e4c19a
  Record-note 评估：bug note 否——实现/服务/MCP/视图与契约一致，五项验证全绿，无活体产品缺陷或根因值得记录；lesson 否——封闭键照录、输入哈希 runId、路径启发式降格、`analyzed/` 拒写与共享面 whole-file 归属均为既有 `docs/lessons/01`、`04`、`09` 与 WI4/WI7/WI9 先例的落实，无新增跨会话实践规则；另注 `## Verification` 尚缺 `- payload ...` 证明行与各 pass 的 `payload=` 后缀，交付 `--commit` 前需按 `roadmap-goal-execution.md` 补齐（不影响本次收口验收）。

## Deferred But Adjudicated

### 全能力服务投影

- Classification: `out-of-scope improvement`（另立 WI19 计划）
- Why Not Blocking Closure: 本 WI 仅投影字段级影响与写语义契约；语义判定/覆盖门/变更计划/量守恒/差分的全量操作目录投影由 WI19 交付。
- Successor Required: `yes` (M6-WI19)
