---
status: active
mission: requirements-traceability
work-item: M1-WI3
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1030-wi3-resource-path-anchor-plan M1-WI3 资源路径锚点语义（T8）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M1-WI3（deps: none）
> Related: `docs/design/requirements-traceability-design.md` §4.2 锚点与证据解析（T8 契约权威）、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `tools/knowledge-query/src/code-anchor.ts`：`NopCodeResolver` 注入 seam（`resolver?: NopCodeResolver | null`，默认 null；无伪造默认成功）；`resolveStoredAnchors`/聚合（`stale > matched > absent`）只处理 `nop-code:` 形态。
- `tools/knowledge-query/src/traceability.ts`：`resolveAnchorRef`@128 对任意 ref 不区分 scheme 走 `NopCodeResolver`（无解析器 → `degraded/absent` 且置 `implemented=true` 报 `degraded-anchor`）；已存锚点链推导只处理 `kind=code-symbol`，`resource-path`（`vfs:`）锚点被静默跳过（不贡献链腿也不产生缺口）。
- `tools/knowledge-query/src/http.ts`：`symbolTraceData`@4097 把已存锚点反向命中一律返回 `resolved: true` 且 `fingerprintState='absent'`（未调用解析器）；`/v1` 适配器在 @1895/@4221。
- OpenAPI `SymbolTraceResponse`/`TraceabilityResponse` 组件与 `traceabilityToolSchemas` 派生 MCP schema（WI1/WI2 后状态：链腿已有 `evidenceRefs[]`、requirementKey/versionState）。
- 测试：`tests/code-anchor.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：`vfs:` 锚点被静默跳过或冒充已解析；链接级 `vfs:` ref 可能被置 `implemented=true`；`symbolTrace` 无按 scheme 的真实解析（设计 §1.4 T8 行）。

## Goals

- 按 §4.2 T8 契约：新增 `ResourcePathResolver` 注入 seam（沿用 `NopCodeResolver` 同一 seam 形状：选项注入、默认 `null`、测试只能 seam 注入、禁止伪造默认成功）；`nop-code:` 与 `vfs:` 按 scheme 分别解析；`traceabilityChain`、`symbolTraceData` 共用同一解析结果（`impactAnalysis` 属 T4，不在本计划）。
- 解析器缺失（当前默认）时诚实化：已存 `vfs:` 锚点不再静默跳过；链接级 `vfs:` ref 不再置 `implemented=true`；`symbolTraceData` 不再无条件 `resolved: true`——三者均 `resolved=false`、`anchorStatus="unresolved"`，链推导产生 `unresolved-link` 缺口；`fingerprintState` 按实际锚点聚合（无锚点 `absent`）。
- `SymbolTraceResponse` 加法契约：`objects[]` 增加 `anchorKind?`/`anchorStatus?`/`reason?`（仅锚点腿），存储锚点 `leg` 映射 `<anchorKind>-anchor`（`code-symbol`/`resource-path`，不再一律 `code-symbol-anchor`）；顶层增加 `gaps: TraceabilityGap[]`（始终存在，无缺口 `[]`）；`traceabilityChain` 已存锚点腿 `leg` 与 `TraceabilityGap.leg`/`TraceabilityLegTarget` 类型加法扩展为 `<anchorKind>-anchor`（含 `resource-path-anchor`）。
- `vfs:` 解析语义：`ResourcePathResolver` 返回 `{found:false} | {found:true, path, resourceHash?}`；默认 null 或 `found:false` → `unresolved`；命中但存储无指纹或命中无 `resourceHash` → `degraded`（`fingerprintState:'absent'`，reason 说明无法比较）；指纹相等/不等 → `matched`/`stale`。
- OpenAPI `SymbolTraceResponse`/`TraceabilityResponse` 与 MCP `symbol_trace`/`traceability_requirement` schema 同源更新；owner 文档同变更更新；`npm run check:docs` 通过。

## Non-Goals

- T4 `impactAnalysis` 不在本计划（W8/WI8 落地）；T1/T7 已交付行为不回退；T2–T6 不在本计划。
- 不改 blob/`addAnchor` 写路径；不实现真实文件系统解析器产品绑定（seam 供测试与后续注入）。
- `repo://`/`analyzed://` 证据 scheme 契约不变。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §4.2）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/code-anchor.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts`；收尾全包 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — ResourcePathResolver seam 与按 scheme 解析

Targets: `tools/knowledge-query/src/code-anchor.ts`、`tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/tests/code-anchor.test.ts`、`tools/knowledge-query/tests/traceability.test.ts`
Skill: none

- [x] Add：`ResourcePathResolver` 接口（`{found:false} | {found:true, path, resourceHash?}`）与注入 seam（`traceabilityChain(store, id, {resolver, resourcePathResolver})` 选项、默认 null；seam 形状与 `NopCodeResolver` 一致）。
- [x] Decision（审查意见采纳）：`<anchorKind>-anchor` leg 映射对所有锚点 kind 通用实现（`code-symbol`/`resource-path`/`biz-method`/`orm-field`——后两者当前无解析器，按 `unresolved` 呈现），不只硬编码两种 kind。
- [x] Add：`vfs:` ref 解析规则——默认 null 或 `found:false` → `unresolved`（`resolved=false`、`anchorStatus:'unresolved'`）；命中且存储无指纹或命中无 `resourceHash` → `degraded`（`fingerprintState:'absent'` + reason）；指纹相等/不等 → `matched`/`stale`。`resolveAnchorRef` 按 scheme 分派（`vfs:` 不再走 `NopCodeResolver`，不再无差别 `degraded+implemented=true`）。
- [x] Add：已存锚点链推导——`kind=resource-path` 不再静默跳过，产生链腿（`leg='resource-path-anchor'`）并按上述规则解析；解析器缺失时 `unresolved-link` 缺口；已存锚点腿 `leg` 与 `TraceabilityGap.leg`/`TraceabilityLegTarget` 加法扩展 `<anchorKind>-anchor`。
- [x] Add：链接级 `vfs:` ref 不再置 `implemented=true`（unresolved 时）；`nop-code:` 行为保持既有（degraded/absent 报 `degraded-anchor` 等）。
- [x] Proof：单测——ResourcePathResolver 四态（null/found:false/无 resourceHash/指纹 matched+stale）；已存 `vfs:` 锚点链腿与缺口；链接级 `vfs:` unresolved；`nop-code:` 回归不回退；`fingerprintState` 聚合（`stale > matched > absent`）。
- [x] Proof：`node --test tools/knowledge-query/tests/code-anchor.test.ts tools/knowledge-query/tests/traceability.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] `vfs:` 与 `nop-code:` 按 scheme 分别解析，解析器缺失显式 `unresolved`，不再冒充已解析或静默跳过。
- [x] 基线 `nop-code:` 行为回归通过。

## Phase 2 — symbolTraceData 诚实化、加法响应字段与 owner 文档同变更

Targets: `tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/code-anchor.ts`（symbolTrace 所需解析辅助）、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/tests/traceability-api.test.ts`、`tools/knowledge-query/tests/http.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：`symbolTraceData(state, ref)` 使用与链推导同一对注入 seam；已存锚点反向命中不再无条件 `resolved:true/absent`——按 `NopCodeResolver`/`ResourcePathResolver` 解析结果给出 `resolved` 与 `anchorStatus`（`unresolved` 为 false）；解析器缺失时 `resolved=false`、`anchorStatus='unresolved'`。
  - seam 选项键名按设计 §4.2：service/state 选项 `nopCodeResolver`、`resourcePathResolver`，默认均为 null。
- [x] Add：`SymbolTraceResponse` 加法——`objects[]` 每元素 `anchorKind?`/`anchorStatus?`/`reason?`（仅锚点腿）；存储锚点 `leg` 按 kind 映射 `<anchorKind>-anchor`；顶层 `gaps: TraceabilityGap[]` 始终存在：未解析锚点 → `{kind:'unresolved-link', leg:'<anchorKind>-anchor', ref:查询锚点 ref}`；`degraded` 锚点 → `{kind:'degraded-anchor'}`；`stale` 不产生缺口但 `anchorStatus='stale'` 且聚合 `fingerprintState='stale'`；`expectedTarget` 为 `code-symbol-anchor` 或 `resource-path-anchor`。
- [x] Add：OpenAPI `SymbolTraceResponse`/`TraceabilityResponse` 加法字段与 leg 类型扩展；MCP `symbol_trace`/`traceability_requirement` schema 同源派生更新，不手写平行 schema。
- [x] Fix：既有响应键集/快照断言加法更新；`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` 同变更更新（T8 语义、字段、无新增错误码时如实注明），current-tense。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] `symbolTrace` 按 scheme 真实解析并显式报告 unresolved/degraded/stale，`gaps[]` 始终存在。
- [x] schema 单一来源派生；owner 文档与实现同变更，doc 门禁通过。

## Execution

- Executor: wi3-executor

## Draft Review Record

- dispatch review #review-20261225-wi3-resource-path-anchor-1-c9d04e7b to wi3-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi3-resource-path-anchor-1-c9d04e7b
  - 审查意见：基线锚点核实、T8 契约全覆盖、范围无泄漏、冷启动可执行；无阻塞项。两条非阻塞建议已并入（通用 kind 映射；`nopCodeResolver`/`resourcePathResolver` 选项键名显式化）。

## Verification

- payload fdf39074704e77af4f5239365fdf374deca248b8c019a42e00587e1cc56c896d base=ab182776fe28cddb4c94c4781e60ffc4a2b91f64 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1030-wi3-resource-path-anchor-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/code-anchor.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/knowledge-store.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/code-anchor.test.ts","tools/knowledge-query/tests/fixtures/conformance-cases.yaml","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/traceability.test.ts"]
- pass test 20261225-wi3-exec exit=0 payload=fdf39074704e77af4f5239365fdf374deca248b8c019a42e00587e1cc56c896d
  scoped `node --test code-anchor/traceability/traceability-api/http/mcp` 71 pass / 0 fail, then full `pnpm -C tools/knowledge-query test` 813 tests: 802 pass / 0 fail / 11 skipped (pre-existing env-gated skips); conformance fixture `symbolTrace.empty-store-honest-envelope` expectKeys extended additively with `gaps`.
- pass typecheck 20261225-wi3-exec exit=0 payload=fdf39074704e77af4f5239365fdf374deca248b8c019a42e00587e1cc56c896d
  `pnpm -C tools/knowledge-query run typecheck` (tsc --noEmit) clean after the change.
- pass doc-hygiene 20261225-wi3-exec exit=0 payload=fdf39074704e77af4f5239365fdf374deca248b8c019a42e00587e1cc56c896d
  `npm run check:docs` exit=0 (garbled-check candidates are the heuristic's pre-existing diagnostics; non-blocking).

## Closure

- dispatch audit #audit-20261225-wi3-resource-path-anchor-1-e4c78b59 to wi3-closure-auditor
- accepted #audit-20261225-wi3-resource-path-anchor-1-e4c78b59 PASS: diff vs ab18277 is exactly the 18 payload paths ownership=whole-files; T8 seam/per-scheme resolution/additive contract verified against design §4.2 (nop-code absent→degraded/resolved=true reading correct); scoped tests 60 pass / 0 fail, typecheck clean, check:docs pass payload=fdf39074704e77af4f5239365fdf374deca248b8c019a42e00587e1cc56c896d ownership=whole-files

## Deferred But Adjudicated
