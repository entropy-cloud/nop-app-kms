# Feature: KMS Unified App（单一 pnpm 多模块应用）

> Source: user ruling 2026-12-26（对话决策，四项均已用户确认）。替代此前"双服务 + 未来 openapi 聚合"方向（含 plan 2026-12-26-2040 的 Deferred successor）。
> Status: implementation-ready（open questions §9 已标注阻塞性）。

## Goal

kms 的对外形态从"两个独立服务（pdf-pipeline :8130、knowledge-query :8120）"重构为**一个应用**：单一端口、单一进程、统一 token，对外 API 全部整理为 Nop 平台规范格式（`/r/{BizObj}__{method}` + `ApiResponse` 信封，见 `docs/architecture/api-response-conventions.md`），内部采用 pnpm 多模块（workspace）机制，交付 `pnpm` 打包的部署物替换 `~/nop-dist/nop-app-kms/`，旧双服务同时下线。

## Confirmed Decisions（用户裁定）

1. **仓库重组**：仓库根建 `pnpm-workspace.yaml`，现有 `packages/kms-ingest`、`packages/kms-search` 收编为 `packages/` 下的 workspace package，新增入口 package。目录大迁移，文档/脚本路径引用全量更新。
2. **对外 API 全部整理为 Nop 平台规范 URL 格式**：canonical 操作面 `/r/{BizObj}__{method}`（GET 查询 / POST 变更，operationName 同 GraphQL），`ApiResponse` 信封（成功 `status=0`+`data`；失败 `status=-1`+`code`/`msg`），请求体平铺，`@selection` 投影，nop 错误码。
3. **统一 token**：一个 token（env 注入）管整个应用，内部 package 共享 authGate；对外一个端口一个凭据。
4. **重构即切换**：交付时同时把 `~/nop-dist/nop-app-kms/` 替换为单应用部署物，旧的两个服务下线。

## In Scope

- `pnpm-workspace.yaml` + `packages/` 重组：`packages/pdf-pipeline`、`packages/knowledge-query`、新入口 `packages/app`（名字可在 plan 中定为 `kms-app`）。
- 统一入口 server：挂载 knowledge-query 与 pdf-pipeline 两个内部 package 的能力，监听唯一端口（默认 8130，env 可覆盖）。
- （用户裁定：不考虑向后兼容）对外只保留 canonical 面 `/r/{BizObj}__{method}`：ingest 的 25+ REST 端点重建模为 `NopKmsIngestApi__*` 操作，knowledge-query 的 `/v1/*`、`/search` 等 legacy 路由**直接删除**，其 canonical 操作更名为 `NopKmsSearchApi__*`。不保留旧路由/旧 BizObj 名/兼容别名——旧客户端调用方随重构迁移。
- 对外一份合并 `openapi.json`（两套 BizObj 定义按 canonical 路径合并）。
- 统一鉴权：单 token（`KMS_TOKEN` 类 env），`/health`、`/metrics` 探活面保持免鉴权（现两服务一致行为）。
- workspace 级 `pnpm pack:dist`：产出单应用部署物，替换 `~/nop-dist/nop-app-kms/`（一个目录、一个 start/stop、一个端口），运行时数据（`index-data/`、`pipeline-data/`）迁移保留。
- 仓库全量引用更新：文档、脚本、测试、check 门禁中对 `packages/kms-ingest`、`packages/kms-search` 旧路径的引用。
- 首启数据迁移：现有 `index-data/`（kq 索引）与 `pipeline-data/`（任务数据根）迁入新部署物。
- **CLI 入口全保留（用户裁定）**：workspace 重组与打包后，所有现存命令行入口行为不变——kq 的 `index.ts`/查询脚本、pdf-pipeline 的 `client.mjs`/提交脚本、`tools/ingest-pipeline` cli、`nop-cli` jar 调用链；部署物 `bin/` 内提供同名 launcher（pnpm package `bin` 字段 → pack 产物 `bin/`），现有调用方零改动。

## Out Of Scope

- 不改任何业务行为/算法/存储格式——这是结构与契约面重构，功能等价是硬约束。
- 不做 JS→Java 迁移。
- 不合并 MCP face、console 页面的功能差异（仅跟随挂载）。
- nop-ib / nop-cli / nop-git 不动。

## Main User Flows

1. **LAN 客户端查询**：`POST http://<host>:8130/r/KnowledgeQueryApi__search`（Bearer 统一 token）→ `ApiResponse` 信封。
2. **LAN 客户端提交 PDF 任务**：canonical `POST /r/PdfPipelineApi__submitJob`（文件载荷方式见 §9 OQ-1）→ `ApiResponse{data:{jobId}}`；轮询 `/r/PdfPipelineApi__job` → 状态/结果。
3. **运维**：`~/nop-dist/nop-app-kms/bin/kms {start|stop|status} --confirm` 单命令控制整个应用；`curl /health` 免鉴权探活。

## Business Rules

- 行为等价基线：canonical 面与本地 CLI 共享同一核心函数实现（同一模块、两种入口）；重构不改变业务行为与存储格式。REST 对照锁定不再需要（旧面删除），但 canonical 操作的响应信封/错误码必须符合 `api-response-conventions.md`。
- 鉴权：除 `/health`、`/metrics`、`/openapi.json`（读定义）外全部要求 token；未带 token 401（现状语义保持）。
- 错误处理遵循规范 §2：业务失败 `status=-1` + nop 错误码，边界转译，内部 throw。
- 部署物自包含：pack 产物含两个内部 package 源码 + pnpm 解析的 node_modules；运行时数据目录不在 pack 内（lesson 11 corollary），首启/迁移时保留。

## Permissions / Roles

- 单 token 之外，knowledge-query 既有的 `LoginApi__*` / `NopAuthUser__*` / `NopKmsLibrary__*` / scope 体系原样保留，不在本次重构范围内改动语义。

## Edge Cases（已知）

- 二进制载荷（PDF 上传、`/v1/jobs/{id}/files/{path}` 下载、`/v1/jobs/{id}/log`）在 canonical JSON 面的表达——见 §9 OQ-1。
- 双服务各自的数据根（`pipeline-data/` 的 lock、`index-data/`）在新单进程下的初始化顺序与锁兼容。
- 旧双服务的存量客户端（`packages/kms-ingest/client.mjs`、kq 客户端、文档中的 curl 示例）在切换后的迁移说明。
- 端口切换：现网 8120/8130 并存 → 切换后仅 8130；`kqs-ctl` 的 8120 管理路径退役。

## Unresolved Questions

- ~~OQ-1~~ → 已裁定（见下）；~~OQ-2~~ → 端口 8130。

## Additional Rulings（用户裁定，随 OQ 答复落档）

- **BizObj 命名统一 `NopKms` 前缀 + 领域化命名（用户裁定，方案 B）**：包名与对象名按领域语义重命名，统一归到 kms 项目命名空间：
  - `pdf-pipeline` → **`kms-ingest`**（文档接入与解析；现支持 docx/pptx/xlsx 等，"pdf"名不副实），BizObj `NopKmsIngestApi__*`；
  - `knowledge-query` → **`kms-search`**（知识检索与问答），BizObj `NopKmsSearchApi__*`；
  - 入口 package `kms-app`；数据目录 `pipeline-data` → `doc-data`（`index-data` 保留）。
  - 不保留旧名兼容别名（用户裁定：不考虑兼容性）；对齐平台既有风格（`NopAuthUser` / `NopKmsLibrary`）。
- **上传/下载参考 nop 平台 nop-file 模块**：M2 plan 必须先从 nop-entropy 源码/模型研究 nop-file 的上传下载契约（file service 的 URL 形态、参数、返回），pipeline 的文件载荷面按其规范镜像，而不是自造 multipart/base64 方案。此项取代原 OQ-1 的候选方案列表。
- **统一端口 8130**（env 可覆盖），8120 退役。

## Acceptance Criteria

1. 仓库根 `pnpm install` 一次安装全部 workspace；`pnpm -r test`、typecheck、既有关键 check 门禁全绿（以各 package 现有 suite 为准）。
2. 单进程监听唯一端口；`/health` 200；统一 token 401/200 边界实测通过。
3. knowledge-query 全部 canonical 操作在新端口行为与现 8120 逐字段一致（对照测试锁定）。
4. ingest 每个业务能力存在对应 `NopKmsIngestApi__*` canonical 操作；服务内无 legacy REST 路由残留；search 包无 `/v1/*` legacy 路由残留。
5. 对外 `openapi.json` 一份，收录全部 canonical 操作（Nop 格式）。
6. `pnpm pack:dist` 产出自包含部署物；替换 `~/nop-dist/nop-app-kms/` 后 `bin/kms start --confirm` 单命令拉起；`index-data/`、`pipeline-data/` 数据迁移保留（存量任务可查）。
7. LAN 实测：`http://<lan-ip>:8130` 按上述访问方式 401/200 边界通过；8120 旧端口退役。
8. （用户裁定重述）**本地 CLI 一等公民**：不启动服务器即可完成核心操作——`kms <command>` 形态的本地命令（如文档提交+等待结果、检索/问答、索引构建），直接调用与 HTTP canonical 面相同的核心函数；部署物 `bin/` 提供 launcher；server 模式只是同一核心的另一种托管形态。抽测：不启动服务完成一次文档摄取与一次检索。
9. 文档全量更新：`public-tool-locations.md`、`pdf-pipeline-operations.md`、`knowledge-query.md`、`api-response-conventions.md`（legacy 路由删除后归属变化）与本次重构一致。
