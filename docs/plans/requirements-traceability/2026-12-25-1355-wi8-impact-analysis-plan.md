---
status: active
mission: requirements-traceability
work-item: M3-WI8
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1355-wi8-impact-analysis-plan M3-WI8 需求依赖与影响分析（T4）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M3-WI8（deps: WI3 ✅ WI4 ✅，均已交付）
> Related: `docs/design/requirements-traceability-design.md` §5.5（T4 契约权威）、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `TypedLink` 封闭集 `derived-from | implements | verifies | supersedes | affects | cites`（无 `depends-on`）；`addLink` 写入校验与未解析链接存储（`target-not-found`/`self-link` reason 既有）在 `tools/knowledge-query/src/knowledge-objects.ts`。
- WI3 已交付 `ResourcePathResolver`/`NopCodeResolver` seam 与按 scheme 锚点解析（`traceabilityChain`/`symbolTraceData` 共用）；WI4 已交付 `verification`（`tests[]` 含 outcome/acs/rawEvidence）供 `regressionTests` 映射。
- 查询面：`KnowledgeQueryApi__*` canonical 操作、`/v1` 适配器与 `buildOpenApiDocument`/`traceabilityToolSchemas` MCP 派生（WI1 `/v1/traceability/requirement`、WI7 `derived_knowledge` 先例）。
- 测试：`tests/knowledge-objects.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/http.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：无依赖链接类型、无影响分析查询（设计 §1.4 T4 行）。

## Goals

- 按 §5.5 T4 契约：
  1. **`depends-on` 链接**：加入 `TypedLink` 封闭集；方向 requirement → requirement，目标必须为 `ko_` id。源非 requirement 或目标非 ko id（含锚点 ref/非法类型）的写入**直接拒绝**（参数/校验错误）；目标 ko 不存在/自链/存在但非 requirement 分别存为未解析链接 `reason: "target-not-found" | "self-link" | "wrong-target-type"`（`UnresolvedLink.reason` 封闭集加 `wrong-target-type`）。
  2. **`KnowledgeQueryApi__impactAnalysis`**（search scope）+ `/v1/traceability/impact` GET 适配器；MCP `impact_analysis` 输入/输出 schema 由 `traceabilityToolSchemas()` 从该 OpenAPI 路径与 `ImpactAnalysisResponse` 组件派生。
  3. **refs 线协议**：canonical `{ refs: string[], depth?: integer }`；`/v1` 与 MCP 用重复查询参数 `refs=<percent-encoded>`（OpenAPI `type: array, style: form, explode: true`），canonical adapter 数组原样传递不逗号拆分。`refs` 必须 `nop-code:<symbolId>` 或 `vfs:<path>` 非空，去重后 UTF-8 排序；空数组/语法非法/其他 scheme（含 `ko_`/`requirement:`）→ `nop.err.kq.search.invalid-parameter`；格式合法但无匹配/锚点未解析 → 进 `gaps[]` 不报参数错误。`depth` 整数 1..3 缺省 1，非法 → invalid-parameter。
  4. **响应形状**（`ImpactAnalysisResponse`）：`refs` 回显（去重排序）、`affectedRequirements[{requirementId, requirementKey?, via:[{kind: "anchor"|"implements"|"affects", ref, sourceObjectId?}]}]`、`dependentRequirements[{requirementId, requirementKey?, viaRequirementId, depth}]`、`regressionTests[{objectId, requirementId, outcome, acs[], rawEvidence}]`（T2 映射，覆盖受影响∪依赖方全部 test-result，按 objectId 排序）、`gaps[]`（既有 TraceabilityGap 形状）、`dependencyCycles: string[][]`、`fingerprintState`（遍历锚点聚合 `stale > matched > absent`）、`truncated`、`warnings`（恒含 `code-graph-edges-may-be-incomplete`；truncated 时另含 `dependency-depth-truncated`）。
  5. **遍历规则**：受影响需求五条（已存锚点 T8 非 unresolved → via=anchor；implements 目标恰为 ref 非 unresolved → via=implements；implements 目标 ko X 携带非 unresolved 已存锚点 → via=implements + sourceObjectId；对象携非 unresolved 锚点且有 affects→requirement → via=affects + sourceObjectId；失败/未解析进 gaps 不计入 affected）。依赖方：沿反向已解析 `depends-on` 扩展到 `depth` 层，最小深度记录、`viaRequirementId` 取最小深度父节点中 requirementId UTF-8 最小者、达 depth 未展开 → `truncated=true`；环检测按契约排序（环内 UTF-8 排序、最小 id 为首、列表按首元素排序）；数组按标识排序去重、`via` 按 `(kind, ref, sourceObjectId)`。
- owner 文档同变更更新（governance-design、knowledge-query、api-response-conventions；`knowledge-objects.ts` 新链接类型须同步设计/架构文档）；`npm run check:docs` 通过。

## Non-Goals

- 不实现静态调用图补全（warnings 如实声明边可能不全）；不建追溯索引库；`refs` 不接受 `ko_`/`requirement:` scheme。
- 不改 T1–T7 已交付行为；不新增缺口枚举值（`TraceabilityGap.kind` 封闭集不变）。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §5.5）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/knowledge-objects.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/impact.test.ts`（实际清单：新增 T4 测试文件 `tests/impact.test.ts` 已加入绑定；收尾全包 `pnpm -C tools/knowledge-query test`）
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — depends-on 链接类型与写入校验

Targets: `tools/knowledge-query/src/knowledge-objects.ts`、`tools/knowledge-query/tests/knowledge-objects.test.ts`
Skill: none

- [x] Add：`depends-on` 加入 `TypedLink` 封闭集；写入校验（源必须 requirement、目标必须 ko 形 id；违者直接拒绝）与未解析三 reason（target-not-found/self-link/wrong-target-type，封闭集加 wrong-target-type）。
- [x] Proof：单测——合法写入；源非 requirement/目标锚点 ref/非法类型直接拒绝三形态；三未解析 reason 各分支；既有链接类型回归不回退。
- [x] Proof：`node --test tools/knowledge-query/tests/knowledge-objects.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] `depends-on` 可写且校验封闭，未解析显式存储。

## Phase 2 — impactAnalysis 操作、/v1 + MCP 面与遍历/环/回归契约

Targets: `tools/knowledge-query/src/traceability.ts`（或新 `src/impact.ts`）、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/src/api-catalog.ts`、`tools/knowledge-query/src/mcp.ts`、对应测试文件
Skill: none

- [x] Add：`impactAnalysis` 实现——refs 校验/去重排序、五条受影响遍历（复用 WI3 seam 解析状态）、反向 depends-on 深度扩展（最小深度、viaRequirementId 规则、truncated）、环检测与排序、regressionTests（T2 映射）、fingerprintState 聚合、gaps、恒定 warnings。
- [x] Add：canonical `KnowledgeQueryApi__impactAnalysis` + `/v1/traceability/impact` GET（重复 refs 参数，explode form）+ MCP `impact_analysis`（schema 从 OpenAPI 派生）；api-catalog/USAGE 登记。
- [x] Proof：单测——refs 参数各拒绝形态与合法未匹配进 gaps；五条 via 规则逐条；depth 层扩展/truncated/依赖方环；环排序；regressionTests 排序与 outcome/acs/rawEvidence 映射；warnings 恒定与条件追加；`/v1` 与 MCP schema 派生断言；既有行为回归。
- [x] Proof：`node --test`（Phase 2 相关文件）exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] 影响分析三面可用且 schema 单一来源；不完备性如实警告。

## Phase 3 — owner 文档同变更与门禁

Targets: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：三 owner 文档同变更——`depends-on` 关系契约与写入校验（governance-design 关系表 + knowledge-query 链接登记）、`impactAnalysis` 操作/线协议/响应契约（knowledge-query + api-response-conventions 登记 `refs`/`depth` 参数与响应字段），current-tense。
- [x] Proof：`npm run check:docs` exit=0。

Exit Criteria:

- [x] owner 文档与实现同变更、契约一致。
- [x] doc 门禁通过。

## Execution

- Executor: wi8-executor

## Draft Review Record

- dispatch review #review-20261225-wi8-impact-analysis-1-a7e24c05 to wi8-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi8-impact-analysis-1-a7e24c05
  - 审查意见：T4 契约全覆盖、基线核实（@6a2ba66）、范围完整；无阻塞项。执行注意（非阻塞）：`/v1` 适配器需用 `params.getAll`（仓库无重复查询参数先例）；percent-encoding 逐 ref（api-catalog 示例沿用 symbol_trace 先例）。

## Verification

- payload bf97bdd139c4ce66a4d26d549ad7469f3027f6e19c6a7ac413596adb42c46665 base=6a2ba668d4f1370c7bdf301c29649e2d5a696aa9 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1355-wi8-impact-analysis-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/impact.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/impact.test.ts","tools/knowledge-query/tests/knowledge-objects.test.ts","tools/knowledge-query/tests/mcp.test.ts"]
- pass test 20261225-wi8-exec exit=0 payload=bf97bdd139c4ce66a4d26d549ad7469f3027f6e19c6a7ac413596adb42c46665
  - `node --test tools/knowledge-query/tests/knowledge-objects.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/impact.test.ts`（scoped，93 pass / 0 fail；test binding 已按实际文件清单更新，新增 `tests/impact.test.ts`）。
  - 收尾全包 `pnpm -C tools/knowledge-query test` exit=0（868 pass / 0 fail / 11 skipped）。
- pass typecheck 20261225-wi8-exec exit=0 payload=bf97bdd139c4ce66a4d26d549ad7469f3027f6e19c6a7ac413596adb42c46665
  - `pnpm -C tools/knowledge-query run typecheck`。
- pass doc-hygiene 20261225-wi8-exec exit=0 payload=bf97bdd139c4ce66a4d26d549ad7469f3027f6e19c6a7ac413596adb42c46665
  - `npm run check:docs`。

## Closure

- dispatch audit #audit-20261225-wi8-impact-analysis-1-9167cce4 to wi8-closure-auditor
- accepted #audit-20261225-wi8-impact-analysis-1-9167cce4 T4 contract §5.5 fully and faithfully delivered — depends-on closed-set write validation with three unresolved reasons, impactAnalysis with refs/depth wire protocol, the five traversal rules reusing the T8 `resolveAnchorRef` seam (exported, not duplicated), reverse depends-on minimal-depth expansion with UTF-8 viaRequirementId and truncation, double-sorted elementary cycles, T2-mapped regressionTests with logged multi-requirement dedupe, fingerprintState aggregation, constant incompleteness warning, gaps-in-200, `params.getAll` per-ref percent-encoding, single-source MCP schema from OpenAPI, honest absent-store envelope, three current-tense owner docs, log entry with interpretive decisions; spot-check reruns green (27/27 scoped tests, typecheck exit=0) payload=bf97bdd139c4ce66a4d26d549ad7469f3027f6e19c6a7ac413596adb42c46665 ownership=whole-files

## Deferred But Adjudicated
