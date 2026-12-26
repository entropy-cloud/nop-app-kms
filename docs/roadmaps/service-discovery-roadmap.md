---
audit-rounds: 0
---

# Service Discovery Roadmap

## Purpose

按 `docs/requirements/2026-12-26-service-discovery-unification.md` 与 `docs/architecture/service-discovery-convention.md`，把两个对外服务（pdf-pipeline、knowledge-query）的功能发现统一到同一约定：`GET /` + `GET /v1/capabilities`（逐端点 usage + 可执行 example）+ `GET /openapi.json` 三投影，废除 knowledge-query 自研 `GET /api` catalog 形态。

- Requirement: `docs/requirements/2026-12-26-service-discovery-unification.md`
- Convention (owner): `docs/architecture/service-discovery-convention.md`
- Service owner docs: `docs/architecture/pdf-pipeline-service.md` §Discovery、`docs/architecture/knowledge-query.md` §Surfaces

## Work Item Status

### M1 — pdf-pipeline 对齐约定的 help 面

- [x] WI1 pdf-pipeline capabilities/OpenAPI 逐端点 usage + example（Owner: `docs/architecture/pdf-pipeline-service.md` §Discovery; Deliverable: 路由注册表 entry 新增 `usage`/`example` 声明字段，`capabilities.mjs`/`openapi.mjs` 投影（openapi 落 description），每个端点条目含非空 usage 与最小可执行 example，registry ⇔ capabilities ⇔ OpenAPI 一致性测试覆盖新字段，owner doc 示例 JSON 更新；deps: none）

### M2 — knowledge-query 收敛到统一发现约定

- [ ] WI2 knowledge-query 单一操作目录 + capabilities/OpenAPI 端点（Owner: `docs/architecture/knowledge-query.md` §Surfaces; Deliverable: 现有 `tools/knowledge-query/src/api-catalog.ts` 收敛为单一操作目录（REST `/v1` + canonical RPC 面一次声明），新增 public `GET /v1/capabilities`（约定骨架：endpoints[].usage/example/params）与 `GET /openapi.json` 投影，目录 ⇔ capabilities ⇔ OpenAPI 一致性测试；deps: none）
- [ ] WI3 knowledge-query `GET /api` 废弃标记（Owner: `docs/architecture/service-discovery-convention.md` §Deprecation; Deliverable: `GET /api` 响应携带 deprecation 标记 + successor `/v1/capabilities` + 移除时限（约定默认 90 天），文档同步声明；deps: WI2）
- [ ] WI4 knowledge-query 移除 `GET /api`（Deliverable: 端点移除、消费方归零核验（web console 与测试）、owner doc 更新；最早 2027-03-26 废弃期满后执行；deps: WI3）

## Framework / Platform Reuse

- pdf-pipeline：`tools/pdf-pipeline/src/routes.mjs` 单注册表 + `capabilities.mjs`/`openapi.mjs` 投影 + 既有一致性测试已存在，WI1 只加字段不改架构。
- knowledge-query：`api-catalog.ts` 已有 `howto`/`usage`/`ex` 内容资产，WI2 是形态收敛与投影补齐，不重写描述内容。
- 约定文档 `docs/architecture/service-discovery-convention.md` 已在本 roadmap 之前落地（capability 骨架、废弃策略、一致性测试门），各 WI 引用不重述。

## Current Baseline

- pdf-pipeline：三端点齐备且同源投影（`GET /`、`GET /v1/capabilities`、`GET /openapi.json`，public、fail-closed）；缺逐端点 usage/example。
- knowledge-query：仅自研 `GET /api` catalog（含 usage/example 内容），无 capabilities、无 openapi；无单一操作注册表。
- 两份 owner doc 已链接约定并声明目标态（lead），实现未开始。

## Dependency Graph

```mermaid
graph TD
  WI1[WI1 pdf-pipeline usage/example]
  WI2[WI2 kq operation catalog + endpoints] --> WI3[WI3 /api deprecation] --> WI4[WI4 /api removal]
```

## Cross-Cutting

- Wire 兼容：所有变更只增不改；knowledge-query `GET /api` 移除是唯一破坏性变更，由废弃期隔离（WI4）。
- 公开性：三发现端点恒 public（`scope: null`），不引入鉴权回归。
- 一致性门：每服务一条「声明 ⇔ capabilities ⇔ openapi」测试；投影可静默漂移视为第二清单，测试必须失败。
- 验证基线：`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`；`pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test`。

## Deep Audit Record
