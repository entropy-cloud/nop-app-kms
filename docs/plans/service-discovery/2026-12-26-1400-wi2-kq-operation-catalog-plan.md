---
status: active
mission: service-discovery
work-item: M2-WI2
verify: [typecheck, test]
---

# 2026-12-26-1400-wi2-kq-operation-catalog-plan knowledge-query 单一操作目录 + capabilities/OpenAPI

> Source: docs/requirements/2026-12-26-service-discovery-unification.md；docs/roadmaps/service-discovery-roadmap.md M2-WI2
> Related: docs/plans/service-discovery/2026-12-26-1315-wi1-pdf-pipeline-usage-example-plan.md（已交付，提供 pdf-pipeline 侧同构投影参照）

## Current Baseline

- `tools/knowledge-query/src/api-catalog.ts`（378 行）：自研 catalog，`endpoints[]` 含 `m`/`p`/`d`/`params`/`returns`/`ex`，覆盖 legacy 未版本化路由、`/v1` REST 路由与 canonical RPC（`/r/{BizObj}__{method}`，声明为 `GET,POST` 两条 path 前缀条目）；另有 `USAGE` 常量（嵌入数据响应的一行用法）。`GET /api` 由 `http.ts:3097` 直接 `send(res, 200, apiCatalog())`。
- `tools/knowledge-query/src/openapi.ts`（1161 行）：**手工构建**的 OpenAPI 3.0 文档，服务在 `GET /v1/openapi.json`，只覆盖 `/v1` REST 面，与 catalog 无投影关系（第二清单形态）。
- `tools/knowledge-query/src/http.ts`（4700 行）：if-chain 路由，无注册表；`GET /` 服务 web console（index.html），不是 banner。
- 鉴权：搜索面需 search scope（`auth.ts`）；无 capabilities、无 `GET /openapi.json` 端点。
- 缺口（Q2 定向）：无单一操作注册表；capabilities 缺失；`GET /openapi.json` 缺失且现有 openapi 非投影。

## Goals

- **Q2 裁定（本 plan 落地）**：改造 `api-catalog.ts` 为单一操作注册表（不新建第二处清单）：每个对外操作一次声明，携带 REST path（legacy 未版本化路由按现状保留声明）与 canonical RPC path（`/r/{BizObj}__{method}`）、method(s)、scope、summary、usage（一行）、example（可执行请求对象）、params。现有 `d`/`params`/`returns`/`ex`/`USAGE` 内容资产收敛复用，不重写描述。
- 新增 public `GET /v1/capabilities`：约定骨架（`service`/`version`/`apiVersion`/`description`/`auth`/`limits`(如适用)/`endpoints[]`(method/path/summary/usage/example/params)/`links`），内容全部投影自注册表。
- 新增 public `GET /openapi.json`：从同一注册表投影 OpenAPI 3.1，覆盖 REST `/v1` 面与 canonical RPC 面（RPC 按约定 path 模板化：每个已声明 RPC 操作展开为其具体 `/r/...` path，模板规则写入约定已有定义处以约定为准）。
- 一致性测试：目录 ⇔ capabilities ⇔ openapi 三方一致（同构断言，投影漂移必须失败）。
- Wire 兼容：`GET /api`、`GET /v1/openapi.json`、全部业务端点行为不变（本 plan 不加废弃标记——归 WI3；`/v1/openapi.json` 保持原手工文档原样服务，作为冻结的 legacy 面，`/openapi.json` 响应携带 successor 说明之外不加字段——不加）。

## Non-Goals

- 不移除、不标记废弃 `GET /api`（WI3）；不改变任何业务端点请求/响应语义。
- 不改 web console（`GET /` 保持 console；knowledge-query 不设 `GET /` banner——裁定：console 占用 `/`，capabilities/openapi 由显式端点承载，owner doc §Surfaces 已如此声明）。
- 不改 MCP face。
- 不引入第三方 swagger/openapi 依赖（维持 S0 零重依赖红线，投影手写 builder 与 pdf-pipeline `openapi.mjs` 同风格）。

## Task Route

- Type: `app-layer design change`
- Owner Docs: docs/architecture/knowledge-query.md（§Surfaces）、docs/architecture/service-discovery-convention.md（只读参照）
- Skill Selection Basis: Skill: none

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline。
- 验证命令（docs/context/project-context.md）：`pnpm -C tools/knowledge-query run typecheck`；`pnpm -C tools/knowledge-query run test`（worktree 根）。

## Phase 1 — 单一操作注册表收敛

Targets: `tools/knowledge-query/src/api-catalog.ts`
Skill: none

- [x] Add: `api-catalog.ts` 重构为操作注册表：每个操作一条 entry，声明 `methods`、REST `path`（含 legacy 与 /v1）、可选 `rpc`（`BizObj__method`）、`scope`（发现端点为 null）、`summary`（现 `d` 收敛）、`usage`（一行，`USAGE`/`d` 收敛改写）、`example`（可执行对象：method/path/headers/body，最小合法载荷）、`params`（现 params 收敛）、`returns`。提供向后兼容视图：`apiCatalog()` 继续返回现 `GET /api` 形状（由注册表投影，字段值逐条不变——`/api` 响应 wire 不变）。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exit=0；现有含 `/api` 断言的测试（tests/http.test.ts、console.test.ts 等）不改断言通过。

Exit Criteria:

- [x] 每个对外操作在注册表中恰好一条声明；`GET /api` 响应与改造前逐字段等价（golden 断言）。
- [x] No owner-doc update required（本 Phase）。
- [x] No log entry required（聚合条目随 Phase 3 落）。

## Phase 2 — capabilities 与 openapi 投影端点

Targets: `tools/knowledge-query/src/capabilities.ts`（新建）, `tools/knowledge-query/src/openapi-projected.ts`（新建）, `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/openapi.ts`
Skill: none

- [x] Add: 新建 `capabilities.ts`：`buildCapabilities(registry, state)` 纯投影（约定骨架字段名不漂移；auth 反映实际 scope 集合；`links` 指向 `/health`、`/openapi.json`、`/api`）。
- [x] Add: 新建 `openapi-projected.ts`：从注册表投影 OpenAPI 3.1 `GET /openapi.json` 文档：REST 面（/v1 + legacy 路由）逐操作、canonical RPC 操作按具体 path 展开；usage 落 operation `description`，example 落机器可读 example（`x-example`，与 pdf-pipeline 同构）；错误响应引用封闭错误码集 schema。
- [x] Add: `http.ts` 注册两个 public 端点：`GET /v1/capabilities`、`GET /openapi.json`（恒 public、只读、无副作用；依赖探针失败不阻断服务）。
- [x] Decision: `openapi.ts`（手工 3.0 文档，`GET /v1/openapi.json`）保持原样服务，代码注释标注为冻结 legacy 面、successor `/openapi.json`；不删除。
- [x] Proof: 手工冒烟（测试内断言）：两端点 200、public、文档骨架字段齐备。

Exit Criteria:

- [x] `GET /v1/capabilities` 与 `GET /openapi.json` public 可匿名访问，投影自注册表（无第二手写清单）。
- [x] `GET /v1/openapi.json` 与 `GET /api` 响应字节等价（wire 兼容）。
- [x] owner doc §Surfaces 更新：Discovery 条目补两端口径（Phase 3 一并落）。
- [x] No log entry required（聚合条目随 Phase 3 落）。

## Phase 3 — 一致性测试、owner doc 与收尾

Targets: `tools/knowledge-query/tests/discovery-consistency.test.ts`（新建）, `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 新建一致性测试：注册表每条 entry usage 非空、example 结构合法；capabilities endpoints[] 与注册表逐条相等；openapi 覆盖注册表全部 REST/RPC path 且 description/x-example 与注册表一致；`/api` legacy 视图 golden 与改造前等价。
- [x] Fix: owner doc `docs/architecture/knowledge-query.md` §Surfaces Discovery 条目更新为已实现口径（两投影端点、注册表来源、`/v1/openapi.json` 冻结 legacy 说明），链接约定不重述。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test` 全绿。
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/service-discovery/2026-12-26-1400-wi2-kq-operation-catalog-plan.md` 干净。
- [x] Add: `docs/logs/2026/12-26.md`（本 worktree，若该日期文件已由 WI1 提交则追加）聚合 closure 条目。

Exit Criteria:

- [x] 一致性测试能捕获任一投影漂移。
- [x] owner doc 与实现一致。
- [x] `docs/logs/` 聚合条目落地。

## Execution

- Executor: executor-wi2

## Draft Review Record

- dispatch review #review-2026-12-26-1400-wi2-1-247736f9 to reviewer-wi2
- 2026-12-26：iteration 1，共识 pass #review-2026-12-26-1400-wi2-1-247736f9

## Verification

- pass typecheck executor-wi2-2026-12-26-1405 exit=0 payload=c6446058e94abd01153db63d7e5f021b8875caf3ecfffe06a8554892a23eeee4
- pass test executor-wi2-2026-12-26-1405 exit=0 payload=c6446058e94abd01153db63d7e5f021b8875caf3ecfffe06a8554892a23eeee4
- test detail: 889 tests, 878 pass, 0 fail, 11 skipped (pnpm -C tools/knowledge-query run test)
- payload c6446058e94abd01153db63d7e5f021b8875caf3ecfffe06a8554892a23eeee4 base=3f9b7218c4776a9bfe15cf17ab5879e7529349be paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-26.md","docs/plans/service-discovery/2026-12-26-1400-wi2-kq-operation-catalog-plan.md","docs/roadmaps/service-discovery-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/capabilities.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/openapi-projected.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/tests/discovery-consistency.test.ts"]

## Closure

- dispatch audit #audit-2026-12-26-1400-wi2-1-5ae39222 to auditor-wi2
- accepted #audit-2026-12-26-1400-wi2-1-5ae39222: independent closure audit pass — registry convergence verified (33 operations declared once, 18 RPC, /api filters 2 discovery-only entries to 31 wire-frozen rows); wire-compat independently reproduced byte-equal against pre-change dumps /tmp/wi2/api-before.json and /tmp/wi2/openapi-before.json (GET /api and GET /v1/openapi.json both true); typecheck exit=0, full test run 889 tests / 878 pass / 0 fail / 11 skipped exit=0; payload hash recomputed and matches exactly; ownership confirmed (git status = exactly the 10 payload paths, v1.test.ts untouched); /health one-off golden flake judged acceptable to close (not reproducible, envelope pinned by discovery-consistency golden); record-note negative assessment adequate as logged. payload=c6446058e94abd01153db63d7e5f021b8875caf3ecfffe06a8554892a23eeee4 ownership=whole-files

## Deferred But Adjudicated

### web console `GET /` 非 banner

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 约定要求 `GET /` banner，但 knowledge-query 的 `/` 是 web console；roadmap WI2 交付物只定义两投影端点，owner doc §Surfaces 已按「显式端点承载发现」声明。`/` banner 化需产品裁定，不入本 WI。
- Successor Required: `no`（若未来约定收紧，另立需求）
