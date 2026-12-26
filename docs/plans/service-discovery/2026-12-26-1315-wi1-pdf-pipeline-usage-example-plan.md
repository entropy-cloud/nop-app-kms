---
status: active
mission: service-discovery
work-item: M1-WI1
verify: [test]
---

# 2026-12-26-1315-wi1-pdf-pipeline-usage-example-plan pdf-pipeline 逐端点 usage/example

> Source: docs/requirements/2026-12-26-service-discovery-unification.md；docs/roadmaps/service-discovery-roadmap.md M1-WI1
> Related: docs/architecture/service-discovery-convention.md

## Current Baseline

- pdf-pipeline 三投影齐备：`tools/pdf-pipeline/src/routes.mjs` 单注册表（每 entry 含 `method`/`path`/`operationId`/`summary`/`scope`/`tags`/`requestContentTypes`/`responses`/`handler`），`capabilities.mjs` 与 `openapi.mjs` 均为纯投影；`GET /`、`GET /v1/capabilities`、`GET /openapi.json` public。
- capabilities 的 `endpoints[]` 条目只含 `method`/`path`/`scope`/`summary`，无 `usage`/`example`；openapi operation 无 usage/example 说明。
- `tools/pdf-pipeline/tests/discovery.test.mjs` 已断言 registry ⇔ capabilities ⇔ openapi 一致（路由集合、scope 等），未覆盖 usage/example。
- 缺口：每个端点条目无非空 usage 与最小可执行 example；owner doc `docs/architecture/pdf-pipeline-service.md` §Discovery 示例 JSON 未含新字段。

## Goals

- 注册表 entry 新增声明字段 `usage`（一行）与 `example`（最小可执行请求对象：method/path/headers/body，仅 host 可为占位）。
- capabilities 与 openapi 投影携带新字段（capabilities 落 `endpoints[].usage`/`example`；openapi 落 operation `description` 含 usage，example 以 OpenAPI `requestBody`/参数示例或 description 形式落地，保证机器可读且无第二手写清单）。
- 一致性测试扩展：断言每条路由 entry 的 usage 非空、example 结构合法，capabilities/openapi 投影与声明一致（投影静默漂移必须使测试失败）。
- owner doc §Discovery 示例 JSON 更新并链接约定（只链接不重述）。

## Non-Goals

- 不改动任何业务端点请求/响应语义；只增不改（wire 兼容）。
- 不动 knowledge-query（WI2/WI3/WI4 另立 plan）。
- 不改 `GET /` banner 与 links 结构。
- 不新增鉴权或鉴权回归（发现端点恒 public）。

## Task Route

- Type: `app-layer design change`（发现文档契约增量，实现路径已由约定与需求定向）
- Owner Docs: docs/architecture/pdf-pipeline-service.md（§Discovery）、docs/architecture/service-discovery-convention.md（只读参照）
- Skill Selection Basis: Skill: none（无既有可复用技能覆盖投影一致性；遵循 coding-conventions）

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline。
- 验证命令（来自 docs/context/project-context.md）：`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`（在 worktree 根执行）。

## Phase 1 — 注册表声明字段与双投影

Targets: `tools/pdf-pipeline/src/routes.mjs`, `tools/pdf-pipeline/src/capabilities.mjs`, `tools/pdf-pipeline/src/openapi.mjs`
Skill: none

- [x] Add: `routes.mjs` 每条 route entry 声明非空 `usage`（一行：何时调用、返回什么）与 `example`（完整可执行请求对象 `{method, path, headers?, body?}`，最小合法载荷，除 host 外无占位不确定值）。
- [x] Add: `capabilities.mjs` `endpoints[]` 条目投影 `usage`、`example`（直读 entry，禁止投影侧手写内容）。
- [x] Add: `openapi.mjs` operation 投影 usage（落 `description`/`summary`）与 example（OpenAPI request example 或等价机器可读形式），与声明同源。
- [x] Proof: 运行 `node --test tools/pdf-pipeline/tests/discovery.test.mjs`（投影路径改动后的现状门）。

Exit Criteria:

- [x] 每条 entry（含 discovery 端点自身）usage 非空且 example 可执行；capabilities/openapi 均含新字段且与 entry 一致。
- [x] No owner-doc update required（owner doc 更新归 Phase 2）。
- [x] docs/logs/ 更新：聚合 closure 条目在 Phase 2 后统一落（本 Phase 无独立日志项）。

## Phase 2 — 一致性测试与 owner doc

Targets: `tools/pdf-pipeline/tests/discovery.test.mjs`, `docs/architecture/pdf-pipeline-service.md`
Skill: none

- [x] Add: `discovery.test.mjs` 扩展一致性断言：每条 registry entry usage/example 存在且合法；capabilities `endpoints[]` 与 entry 的 usage/example 逐条相等；openapi operation 携带 usage（含 example 时一致）；并含负例（删/改投影侧字段使测试失败的漂移防护按断言设计保证，不需要提交负例代码）。
- [x] Fix: owner doc §Discovery 示例 JSON 补 `endpoints[].usage`/`example` 字段，声明来源为注册表投影并链接约定文档（不重述契约）。
- [x] Proof: `node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` 全绿。
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/service-discovery/2026-12-26-1315-wi1-pdf-pipeline-usage-example-plan.md` 干净。

Exit Criteria:

- [x] 一致性测试覆盖 usage/example 且能捕获投影漂移。
- [x] owner doc §Discovery 与实现一致（示例 JSON 含新字段）。
- [x] `docs/logs/2026/12-26.md` 追加（不存在则新建）本 WI closure 聚合条目（本 worktree 内，随 plan 提交）。

## Execution

- Executor: executor-wi1

## Draft Review Record

- dispatch review #review-service-discovery-wi1-1-a1b2c3d4 to reviewer-wi1
- 2026-12-26：iteration 1，共识 pass #review-service-discovery-wi1-1-a1b2c3d4

## Verification

- pass test node--test exit=0 payload=7036a895d2d899de937e98ed2ca847c05f2c23bde8dc32f250b63f51ed492e9e
- payload 7036a895d2d899de937e98ed2ca847c05f2c23bde8dc32f250b63f51ed492e9e base=19521b5004c5222a1d686df8e5d27b8db1f9ea9a paths=["docs/architecture/pdf-pipeline-service.md","docs/logs/2026/12-26.md","docs/plans/service-discovery/2026-12-26-1315-wi1-pdf-pipeline-usage-example-plan.md","docs/roadmaps/service-discovery-roadmap.md","tools/pdf-pipeline/src/capabilities.mjs","tools/pdf-pipeline/src/openapi.mjs","tools/pdf-pipeline/src/routes.mjs","tools/pdf-pipeline/tests/discovery.test.mjs","tools/pdf-pipeline/tests/jobs-api.test.mjs"]

## Closure

- dispatch audit #audit-2026-12-26-1315-wi1-1-9c47e2ab to auditor-wi1
- accepted #audit-2026-12-26-1315-wi1-1-9c47e2ab: independent closure audit pass — 26/26 registry entries carry nonempty one-line usage and structurally valid executable examples; capabilities/openapi project usage/example verbatim from the registry (single source); drift-catching consistency tests in discovery.test.mjs; owner doc §Discovery example JSON updated; payload re-verified via commit-plan --snapshot (hash matches); node --test 'tools/pdf-pipeline/tests/**/*.test.mjs' exit=0 (527 pass, 0 fail); jobs-api.test.mjs rewrite is a faithful consequence of additive fields, deviation acceptable and logged. payload=7036a895d2d899de937e98ed2ca847c05f2c23bde8dc32f250b63f51ed492e9e ownership=whole-files

## Deferred But Adjudicated
