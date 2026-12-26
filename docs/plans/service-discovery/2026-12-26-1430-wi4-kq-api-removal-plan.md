---
status: active
mission: service-discovery
work-item: M2-WI4
verify: [typecheck, test]
---

# 2026-12-26-1430-wi4-kq-api-removal-plan knowledge-query 移除 `GET /api`

> Source: docs/requirements/2026-12-26-service-discovery-unification.md；docs/roadmaps/service-discovery-roadmap.md M2-WI4
> Related: docs/plans/service-discovery/2026-12-26-1400-wi2-kq-operation-catalog-plan.md、docs/plans/service-discovery/2026-12-26-1415-wi3-kq-api-deprecation-plan.md（均已交付）

## Current Baseline

- WI2/WI3 已交付：单一操作注册表（`api-catalog.ts`）+ public `GET /v1/capabilities`、`GET /openapi.json`；`GET /api` 处于废弃期（`API_DEPRECATION`：since 2026-12-26，removal 2027-03-26，successor `/v1/capabilities`），响应携带废弃标记；golden fixture 与 wire 断言钉死 `/api` envelope。
- 消费方检索证据（WI3 日志，`docs/logs/2026/12-26.md`）：web console 经 `tools/knowledge-query/web/src/api.js` 单一 adapter，无 `GET /api` 调用；`/api` 引用仅存在于 knowledge-query `src/`（路由/投影）与测试（golden.test.ts、discovery-consistency.test.ts、explore.test.ts、scopes.test.ts）。
- **执行门（roadmap 明文）**：最早 2027-03-26 废弃期满后方可执行本 plan。本 plan 起草于 2026-12-26，仅在该日期之后激活/执行。
- **Owner 裁定（2026-12-26，解除时间门）**：用户裁定「不用考虑兼容性的问题，该废弃的接口直接飞起」。约定 §Deprecation 允许 owner doc 带 stated reason 覆盖默认 90 天时限；覆盖声明已落 `docs/architecture/knowledge-query.md` §Surfaces Discovery 与 `docs/logs/2026/12-26.md`。本 gate check 由此满足，WI4 立即可执行。

## Goals

- 移除 `GET /api` 端点：http.ts 路由、`apiCatalog()` legacy 视图投影路径、相关测试与 golden fixture 中的 `/api` 断言全部删除；`API_DEPRECATION` 声明与 `deprecated`/`successor`/`removalDeadline`/`deprecations`/`deprecation_policy` 字段随之移除（唯一存在理由消失）。
- 消费方归零核验：全仓检索确认无任何 `GET /api` 消费方（web console、测试、文档示例），逐条列证据。
- 注册表收敛收尾：`/api` 自身条目从注册表移除；`capabilities.ts` `links.api` 移除（纯增量反向：删除字段属约定允许的移除——capabilities skeleton `links` 中 `api` 非骨架必填字段，`openapi`/`health` 保留）。
- owner doc 更新：`docs/architecture/knowledge-query.md` §Surfaces Discovery 条目删除废弃期声明，改为「`/api` 已移除（2027-03-26 后）」的现在时表述；约定文档不动。

## Non-Goals

- 不动 `GET /v1/capabilities`、`GET /openapi.json`、`/v1/openapi.json`（冻结 legacy 面另行裁定）。
- 不改任何业务端点语义。
- 不清理 `USAGE` 常量与数据响应内嵌 usage（与 `/api` 无关，保留）。

## Task Route

- Type: `implementation-only change`（破坏性变更已由废弃期隔离完毕，本 plan 是纯移除）
- Owner Docs: docs/architecture/knowledge-query.md（§Surfaces）
- Skill Selection Basis: Skill: none

## Infrastructure And Config Prereqs

- ~~Gate check：执行日 ≥ 2027-03-26~~ —— 已由 owner 裁定（2026-12-26）覆盖废弃期时限，见 Current Baseline；无需 hold。
- 验证命令：`pnpm -C tools/knowledge-query run typecheck`；`pnpm -C tools/knowledge-query run test`；pdf-pipeline 套件不受影响但按 roadmap 基线一并跑：`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`。

## Phase 1 — 端点移除与消费方归零

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/api-catalog.ts`, `tools/knowledge-query/src/capabilities.ts`, `tools/knowledge-query/tests/discovery-consistency.test.ts`, `tools/knowledge-query/tests/golden.test.ts`, `tools/knowledge-query/tests/fixtures/golden-legacy.json`, `tools/knowledge-query/tests/explore.test.ts`, `tools/knowledge-query/tests/scopes.test.ts`
Skill: none

- [x] Decision: gate check——owner 裁定（2026-12-26）已覆盖废弃期时限；裁定原文与 owner doc 覆盖声明已落 `docs/logs/2026/12-26.md`（顶条「用户裁定」）与 `docs/architecture/knowledge-query.md` §Surfaces。gate 由此满足。
- [x] Fix: 移除 http.ts `GET /api` 路由分支；api-catalog.ts 移除 `/api` 注册表条目、`API_DEPRECATION`、legacy 视图投影路径与废弃标记字段（含死字段 `legacyEx`/`legacyCatalog`）；capabilities.ts 移除 `links.api`。
- [x] Fix: 上述测试文件中 `/api` 断言、golden fixture `/api` 记录删除；`discovery-consistency.test.ts` 改为断言 `/api` 404（移除核验）。
- [x] Proof: 全仓 `grep -rn "'/api'" tools/knowledge-query docs/architecture/knowledge-query.md` 归零（仅历史日志/plan 记录与 `/api` 404 移除断言保留；web console `web/src` 零命中）。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] `GET /api` 返回 404；`/v1/capabilities` 与 `/openapi.json` 行为不变（回归断言仍绿；`/openapi.json` 仅 description 一句提及已移除端点的文案修正，见 Verification 注）。
- [x] 消费方归零证据成文（web console、测试、文档三面；见 `docs/logs/2026/12-26.md` WI4 聚合条目）。
- [x] No owner-doc update required（Phase 2 一并落）。
- [x] No log entry required（聚合条目 Phase 2 落）。

## Phase 2 — 文档收尾与交付

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/`
Skill: none

- [x] Fix: owner doc §Surfaces Discovery 条目更新为移除后现状（现在时），保留 successor 两端点描述。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test` 全绿；`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` 全绿。
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/service-discovery/2026-12-26-1430-wi4-kq-api-removal-plan.md` 干净。
- [x] Add: `docs/logs/` 当日文件追加 roadmap 收尾聚合条目（record-note 评估随附）。

Exit Criteria:

- [x] owner doc 与实现一致（无 `/api` 残留声明）。
- [x] 两服务验证基线全绿。
- [x] 日志收尾条目落地。

## Execution

- Executor: executor-wi4

## Draft Review Record

- dispatch review #review-2026-12-26-1430-wi4-1-7fa4d63c to reviewer-wi4
- 2026-12-26：iteration 1，共识 pass #review-2026-12-26-1430-wi4-1-7fa4d63c
- Reviewer verification (reviewer-wi4, HEAD 7fa4d63c)：`/api` 路由（http.ts:3107）、注册表条目与 `API_DEPRECATION`/`apiCatalog()` 投影（api-catalog.ts:54/629/639）、`links.api`（capabilities.ts:69）及四个测试文件/golden fixture 引用全部与 plan Targets 一致；web console `web/src` 无 `GET /api` 调用（grep 归零）。Owner 裁定按约定 §Deprecation 以 owner doc stated reason 落文（knowledge-query.md §Surfaces Discovery + docs/logs/2026/12-26.md 顶条），gate check 由此满足。删除 deprecation 字段正确；`USAGE` 保留（Non-Goal）正确。非阻塞提示：`OperationEntry.legacyEx`/`legacyCatalog` 仅服务 legacy `/api` 视图，`apiCatalog()` 删除后应随投影一并移除，closure audit 时核验无死字段残留。

## Verification

- payload fb86fe9b6f89b3155c90826f6caaecd0d8c9cb86ae5e0e753e9a3c9c15c05c40 base=7fa4d63c58059418fefb202cd0fd146563e5f3c1 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-26.md","docs/plans/service-discovery/2026-12-26-1430-wi4-kq-api-removal-plan.md","docs/roadmaps/service-discovery-roadmap.md","tools/knowledge-query/README.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/capabilities.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/openapi-projected.ts","tools/knowledge-query/tests/discovery-consistency.test.ts","tools/knowledge-query/tests/explore.test.ts","tools/knowledge-query/tests/fixtures/golden-legacy.json","tools/knowledge-query/tests/golden.test.ts","tools/knowledge-query/tests/scopes.test.ts"]
- pass typecheck kq-wi4-exec exit=0 payload=fb86fe9b6f89b3155c90826f6caaecd0d8c9cb86ae5e0e753e9a3c9c15c05c40
- pass test kq-wi4-exec exit=0 payload=fb86fe9b6f89b3155c90826f6caaecd0d8c9cb86ae5e0e753e9a3c9c15c05c40

## Closure

- dispatch audit #audit-2026-12-26-1430-wi4-1-b3e91c47 to auditor-wi4
- accepted #audit-2026-12-26-1430-wi4-1-b3e91c47: GET /api fully removed with zero residue — http.ts route branch, api-catalog.ts /api registry entry + API_DEPRECATION + apiCatalog() legacy view (ApiCatalog/EndpointDoc, dead legacyEx/legacyCatalog fields) and capabilities links.api all deleted; grep of src/tests finds only the intentional 404 removal assertion (discovery-consistency.test.ts) plus comments; auditor reran typecheck exit=0, knowledge-query tests 876 pass/0 fail, pdf-pipeline suite 527 pass/0 fail on rerun (one load-induced timeout-retry flake on first parallel run, matching the flake pattern recorded in the WI2 log entry); snapshot recomputed by auditor exactly payload=fb86fe9b6f89b3155c90826f6caaecd0d8c9cb86ae5e0e753e9a3c9c15c05c40 base=7fa4d63c58059418fefb202cd0fd146563e5f3c1 over the 14 whole-file paths; both recorded deviations (openapi.json info.description sentence, README.md two stale /api rows) adjudicated faithful and in-scope — each is a factual statement about the now-removed endpoint whose retention would be removal residue; record-note assessment (no bug note, no lesson) is a considered negative recorded in the closure log entry; /v1/capabilities and /openapi.json projections otherwise intact payload=fb86fe9b6f89b3155c90826f6caaecd0d8c9cb86ae5e0e753e9a3c9c15c05c40 ownership=whole-files

## Deferred But Adjudicated

### `/v1/openapi.json` 冻结 legacy 面

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI2 裁定其为冻结 legacy 面；其废弃/移除需独立废弃周期，不入本 plan。
- Successor Required: `yes`（若产品裁定移除，另立 work item，走同一约定废弃策略）
