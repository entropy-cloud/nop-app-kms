---
status: active
mission: requirements-traceability
work-item: M1-WI2
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1015-wi2-chain-leg-evidence-plan M1-WI2 链腿证据保留（T7）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M1-WI2（deps: none）
> Related: `docs/design/requirements-traceability-design.md` §4.1 链接与证据规则（T7 契约权威）、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `tools/knowledge-query/src/traceability.ts`（worktree HEAD `3f15248`）：`TraceabilityChainLeg`@85 只携带单个 `evidence?: string`@97；出向腿按输入链接逐条输出（@248/@269/@309）；入向腿按 `(source.id, link.type, link.to)` 去重（`seenIncoming`@329-331），同一来源多条不同证据链被合并为一条且只保留先到的那条 `evidence`；已存锚点腿无证据聚合。
- 查询面：`traceabilityChain` 响应经 `buildOpenApiDocument`（`TraceabilityResponse` 组件）与 `traceabilityToolSchemas` 派生 MCP schema；WI1 已落地 `requirementKey`/`versionState` 与 `/v1/traceability/requirement`。
- Owner docs（`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`）已随 WI1 更新至 T1 后状态。
- 测试：`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts`、`tests/v1.test.ts` 绿；`pnpm -C tools/knowledge-query run typecheck` 绿；`npm run check:docs` 绿。
- 缺口：同一逻辑链腿的多条不同证据被静默合并丢弃（设计 §1.4 T7 行）。

## Goals

- 按 §4.1 T7 契约：`TraceabilityChainLeg` 增加 `evidenceRefs: string[]`（始终存在、按 UTF-8 排序去重、无证据为 `[]`），聚合该链腿全部匹配链接的不同证据；`evidence?: string` 取 `evidenceRefs[0]`（无证据时缺省）兼容旧消费者。
- 所有方向（出向、入向、已存锚点）的同一逻辑链腿 `(direction, source.id?, type, to)` 合并为一条链腿并合并 `evidenceRefs`；同一 `(type, to)` 匹配多条链接且写入时解析状态不同 → 链腿 `resolved` 为任一 `resolved=true`，未解析链接仍逐条保留在 `unresolvedLinks`/缺口；覆盖度按 `(type, to)` 去重，不因证据条数变化。
- OpenAPI `TraceabilityResponse` 链腿组件与派生 MCP schema 同源加法更新；owner 文档同变更更新；`npm run check:docs` 通过。

## Non-Goals

- T1 之外的增量（T2–T8 其余项）不在本计划；不改 `addLink`/blob 写路径（`writeEvidenceBackedLink` 保持原样）。
- 不改变缺口封闭集与覆盖度语义；不新增存储、索引或 CLI。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §4.1）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/v1.test.ts tools/knowledge-query/tests/mcp.test.ts`；收尾全包回归 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — 链腿合并与 evidenceRefs 聚合

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/tests/traceability.test.ts`
Skill: none

- [x] Add：`TraceabilityChainLeg.evidenceRefs: string[]`（始终存在；UTF-8 排序去重；无证据 `[]`）；`evidence?: string` 改为 `evidenceRefs[0]` 投影（无证据时字段缺省）。
- [x] Add：腿聚合——按逻辑键 `(direction, source.id?, type, to)` 合并；聚合时合并 `evidenceRefs`；`resolved = 任一匹配链接 resolved=true`；未解析链接仍逐条进 `unresolvedLinks`/缺口（行为不回退）；覆盖度按 `(type, to)` 去重、与证据条数无关（回归断言）。
- [x] Proof：单测——同一来源同腿多条不同证据全部保留且排序去重；无证据腿 `evidenceRefs=[]` 且无 `evidence` 字段；同腿 resolved/未解析混合时 `resolved=true` 且未解析进缺口；出向/入向/已存锚点三方向合并；旧消费形状（单 `evidence`）回归断言。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] 全部方向的同一逻辑链腿保留全部不同证据，旧 `evidence` 消费者兼容。
- [x] 覆盖度与缺口行为不因聚合改变。

## Phase 2 — OpenAPI/MCP 同源更新与 owner 文档同变更

Targets: `tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/src/mcp.ts`、`tools/knowledge-query/tests/traceability-api.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`、`tools/knowledge-query/tests/v1.test.ts`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：OpenAPI `TraceabilityResponse` 链腿组件增加 `evidenceRefs`（加法，必填数组）；MCP `traceability_requirement` schema 从组件派生同源更新，不手写平行 schema。
- [x] Decision（范围备注，审查意见采纳）：`evidenceRefs[]` 只加在 `traceabilityChain` 链腿上；`symbolTrace` 响应自身的 `evidence` 字段属 T8 的 `SymbolTraceResponse` 契约，本计划不改。
- [x] Fix：`api-response-conventions.md` 若无错误码新增则仅按需小改，并在执行收尾明确记录实际结果（改或未改及原因）。
- [x] Fix：既有响应键集/快照断言加法更新（新增字段不删旧字段）。
- [x] Fix：`docs/architecture/knowledge-query.md`（`evidenceRefs[]` 契约与腿合并规则）、`docs/architecture/api-response-conventions.md`（如涉及线协议字段登记）——current-tense 同变更；若无错误码新增则 api-response-conventions 仅按需小改并注明。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/v1.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] schema 单一来源派生更新，旧字段不删。
- [x] owner 文档与实现同变更，doc 门禁通过。

## Execution

- Executor: wi2-executor

## Draft Review Record

- dispatch review #review-20261225-wi2-chain-leg-evidence-1-b4e2c7a1 to wi2-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi2-chain-leg-evidence-1-b4e2c7a1
  - 审查意见：基线锚点与目标全部核实，T7 契约逐点覆盖；无阻塞项。两条非阻塞建议已并入计划（symbolTrace evidence 范围备注；api-response-conventions 结果显式记录）。

## Verification

- payload 77e3d3afc81413fbb697a1d40cfa879e23159e36a7b52a42df01dd95325a242a base=3f1524835752f656408af84d7cd8a14a29554988 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1015-wi2-chain-leg-evidence-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/traceability.test.ts"]

- pass test 20261225-wi2-exec exit=0 payload=77e3d3afc81413fbb697a1d40cfa879e23159e36a7b52a42df01dd95325a242a
  - scoped 绑定 5 文件 69 tests；收尾全包 `pnpm -C tools/knowledge-query test`：803 tests / 792 pass / 11 skipped / 0 fail
- pass typecheck 20261225-wi2-exec exit=0 payload=77e3d3afc81413fbb697a1d40cfa879e23159e36a7b52a42df01dd95325a242a
- pass doc-hygiene 20261225-wi2-exec exit=0 payload=77e3d3afc81413fbb697a1d40cfa879e23159e36a7b52a42df01dd95325a242a

## Closure

- dispatch audit #audit-20261225-wi2-chain-leg-evidence-1-1513ec5e to wi2-closure-auditor
- accepted #audit-20261225-wi2-chain-leg-evidence-1-1513ec5e PASS — dirty paths exactly match the 10-path payload, T7 contract verified in diff (evidenceRefs always present/UTF-8 sorted deduped/[] when none, evidence=evidenceRefs[0], merge by (direction, source.id?, type, to) across all three directions, mixed resolved→true with unresolved in gaps, coverage deduped by (type,to)), OpenAPI additive + MCP schema derived (mcp.ts untouched), owner docs same-change current-tense with api-response-conventions field-registration-only recorded, scoped tests 42/42 pass + typecheck exit=0 rerun by auditor, independence wi2-executor ≠ wi2-draft-reviewer ≠ wi2-closure-auditor; payload=77e3d3afc81413fbb697a1d40cfa879e23159e36a7b52a42df01dd95325a242a ownership=whole-files

## Deferred But Adjudicated
