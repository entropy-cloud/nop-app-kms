# Feature: 统一服务自描述/发现机制（capabilities + openapi 双端点约定）

## Goal

nop 平台内每个对外服务使用**同一个**功能发现约定：任何不了解该系统的调用方（AI agent 或人）只需学一次「先 GET 服务根，跟着 links 走」，即可发现该服务的全部功能并获得足以直接调用的使用说明（CLI help 的等价物）。

本 repo 内两个服务（pdf-pipeline、knowledge-query）目前各有一套自描述形态：

| 服务 | 现状 |
| --- | --- |
| pdf-pipeline | `GET /`（banner+links）、`GET /v1/capabilities`、`GET /openapi.json`，三者全部从 `tools/pdf-pipeline/src/routes.mjs` 单一路由注册表投影（`capabilities.mjs` / `openapi.mjs`） |
| knowledge-query | `GET /api` 自研 catalog（`tools/knowledge-query/src/api-catalog.ts`：每端点一行描述 + `params`/`returns`/`usage`/`ex`），无 openapi 投影 |

目标形态（已由用户 2026-12-26 裁定）：

- **保留两个标准投影端点**：`GET /v1/capabilities`（含逐端点 usage/示例）+ `GET /openapi.json`（标准机器 schema）。不合并为一个端点，也不新增第三个自描述端点。
- **knowledge-query 废除自研 `/api` catalog 形态**，对齐到同一约定（同名端点、同一文档结构）；`/api` 按废弃策略过渡后移除。

## In Scope

1. 平台级约定成文：跨服务发现契约（根 banner、capabilities 文档结构、openapi 投影、废弃策略）写入 `docs/architecture/`（建议 `docs/architecture/service-discovery-convention.md`），两个服务 owner 文档（`docs/architecture/pdf-pipeline-service.md` §Discovery、`docs/architecture/knowledge-query.md`）只链接不重述。
2. pdf-pipeline：capabilities 文档每个端点条目增加 `usage`（一行调用说明）与 `example`（最小可执行请求示例，如 curl），字段由路由注册表 entry 投影；OpenAPI 文档同步携带这些说明（description）。`GET /` banner 与现有 links 不变。
3. knowledge-query：新增 `GET /v1/capabilities` 与 `GET /openapi.json`，文档结构与 pdf-pipeline 约定一致（service/version/apiVersion/auth/limits/endpoints[含 usage+example]/links）；内容从现有 `api-catalog.ts` 与 REST/RPC 契约投影，不产生第二份手写清单。`GET /api` 进入废弃期：响应携带废弃说明与 successor 链接，按约定时限后移除（现有前端 console 不依赖 `/api`，需以代码检索确认）。
4. 一致性测试：每个服务断言「路由/操作注册表 ⇔ capabilities ⇔ openapi」三者一致（pdf-pipeline 已有同类测试，扩展 usage/example 字段；knowledge-query 新建）。

## Out Of Scope

- 不建平台级目录/聚合服务（服务注册中心）；多服务聚合发现留待服务数量需要时另立需求。
- 不改动任何业务端点的请求/响应语义；本需求只涉及发现文档与文档投影。
- 不改变 MCP face（MCP 仍是 REST 契约的镜像，见 `docs/architecture/knowledge-query.md` §MCP mirrors REST）。
- 不为 pdf-pipeline 之外的服务引入路由注册表实现——约定规定「必须暴露的端点与文档内容」，不强制内部实现为单一 registry（见 Open Questions Q2）。

## Main User Flows

1. **陌生 agent 首次接入**：`GET /` → 得到 `{service, version, links:{health, capabilities, openapi}}` → `GET /v1/capabilities` → 读到格式/限额/鉴权/任务状态与逐端点 usage+example → 直接按 example 发起第一次调用 → 后续用 `/openapi.json` 接入通用工具链。
2. **已有客户端**：不受影响；pdf-pipeline 现有字段全部保留（只增不改），knowledge-query `/api` 消费方在废弃期内收到迁移指引。

## Business Rules

- 发现三端点（`GET /`、`GET /v1/capabilities`、`GET /openapi.json`）永远 public（`scope: null`），fail-closed 语义不变。
- 每个端点的事实只在一处声明（路由/操作注册表或既有 schema 源），capabilities 与 openapi 均为投影；禁止任何第二份手工清单。
- capabilities 文档结构在服务间同构：`service`、`version`、`apiVersion`、`description`、`auth`、`limits`（如适用）、`formats`（如适用）、`endpoints[]`（`method`、`path`、`summary`、`usage`、`example`、`params`）、`links`。服务特有段落（如 pdf-pipeline 的 `formats`/job states）允许存在，公共骨架字段名不得漂移。
- `example` 必须是可执行的完整请求（含 method、path、最小合法 body/headers），不得使用占位符服务器名以外的不确定值。
- 废弃端点（knowledge-query `GET /api`）在文档与响应中声明 successor 与移除时限；移除前每次响应携带废弃标记。

## API / Integration Impact

- pdf-pipeline：纯增量字段，wire 兼容（现有 golden/一致性测试需同步扩展）。
- knowledge-query：新增两个 public 端点；`GET /api` 行为在废弃期新增标记字段（增量）；移除属破坏性变更，随废弃期结束执行。
- 权限：无角色/权限影响（全部 public、只读、无副作用）。

## Edge Cases

- capabilities 在依赖探针失败时仍可服务（`dependencies.probe=false` 或探针失败不阻断），与现行为一致。
- knowledge-query 的 openapi 投影需覆盖 canonical RPC（`/r/{BizObj}__{method}`）与 REST `/v1` 两种面；RPC 面的 path 模板化规则需在约定中定义（见 Q2）。
- 旧版客户端缓存了不含 `usage`/`example` 的 capabilities：字段为增量，解析方按未知字段忽略即可。

## Unresolved Questions

- **Q1（已解决）**：`/api` 废弃时限取约定默认值 90 天（`docs/architecture/service-discovery-convention.md` §Deprecation）。
- **Q2（阻塞实现，不阻塞本 requirement 定稿）**：knowledge-query 缺少单一「路由/操作注册表」——openapi/capabilities 的投影源是改造 `api-catalog.ts` 为注册表，还是新建一处注册 REST+RPC 操作的单一清单？需在 plan 阶段定向；无论选哪种，「一处声明、多方投影」的规则不变。

## Acceptance Criteria

1. 两个服务各自：`GET /` 返回的 links 均可解引用；`GET /v1/capabilities` 与 `GET /openapi.json` 均为 public 可匿名访问。
2. pdf-pipeline capabilities 中每个端点条目含非空 `usage` 与可执行 `example`；一致性测试断言 registry ⇔ capabilities ⇔ openapi 含新字段。
3. knowledge-query 暴露同构的 `GET /v1/capabilities`（含 usage+example）与 `GET /openapi.json`；`GET /api` 响应携带废弃标记与 successor。
4. `docs/architecture/service-discovery-convention.md` 存在且被两份服务 owner 文档链接引用（One fact, one surface：契约细节只在约定文档，服务文档只写各自实现投影）。
5. 现有验证基线全绿：`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`、`pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test`。
