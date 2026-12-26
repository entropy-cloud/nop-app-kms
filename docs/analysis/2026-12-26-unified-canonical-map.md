# Unified Canonical Contract Map（WI2 Phase 1 契约基线）

> Source: docs/plans/kms-unified-app/2026-12-26-2240-m2-wi2-unified-app-plan.md Phase 1；docs/requirements/2026-12-26-kms-unified-app.md §Additional Rulings（方案 B 命名）。
> Evidence: packages/kms-ingest/src/routes.mjs（路由注册表，逐条核对）；packages/kms-search/src/api-catalog.ts + src/http.ts（canonical 分发逐条核对）；docs/architecture/api-response-conventions.md；docs/analysis/2026-12-26-nopfile-contract-research.md（binary 面，引用不重复）。
> Status: 本表是 Phase 2–6 的唯一契约基线；Phase 5 合并 openapi 以本表为覆盖断言依据。

## 0. 命名与规则

- BizObj 前缀统一 `NopKms` + 领域化命名：`NopKmsIngestApi__*`（ingest）、`NopKmsSearchApi__*`（search query 面）、`NopKmsWikiApi__*`（wiki 面，原 `NopKmsWikiApi__*`）。
- 语义保留不改名的既有 canonical BizObj：`LoginApi__*`、`NopAuthUser__*`、`NopAuthUserRole__*`、`NopKmsLibrary__*`、`NopKmsLibraryMember__*`、`NopKmsApiToken__*`（requirement Non-Goals：scope/auth 体系语义与命名不动）。
- canonical 路径 `/r/{BizObj}__{method}`；GET=查询 / POST=变更（含带体的查询）；请求参数平铺（顶层键）；`@selection` 投影（ingest 侧对 JSON bean 响应同样支持顶层 `@selection` 键）。
- 信封：成功 `{status:0, data}`；业务失败 `{status:-1, code, msg}`（`docs/architecture/api-response-conventions.md` §2）。HTTP 状态沿用现行边界映射（400/401/403/404/409/413/415/503），body 用 ApiResponse。
- 错误码命名 `nop.err.kms.ingest.*`（ingest 新增面）；search/wiki 沿用既有 `nop.err.kq.*` 码不变（行为等价约束，错误码是已交付契约）。
- 零兼容：所有旧路由（ingest `/v1/*` 与 `/`banner 之外的旧 REST 面；search `/search`、`/v1/*`、`/deepsearch*`、`/docs/*`、`/chapter`、`/stats`、`/domain/*`、`/baseline`、`/admin/reindex` 等未 canonical 化路由）删除，无别名、无重定向。ingest 的旧 `{ok,data,requestId}` 信封随删除消失。
- 免鉴权面（统一应用层）：`/health`、`/metrics`、`/openapi.json`；其余（含 capabilities）全部要求 `KMS_TOKEN` Bearer。
- binary 载荷面：`POST /f/upload` + `GET /f/download/{fileId}`（POST 孪生），完整映射与设计见 docs/analysis/2026-12-26-nopfile-contract-research.md §3（`{value,filename,...}` 信封、nop content-disposition 含 `filename*=UTF-8''` 与 `Access-Control-Expose-Headers: content-disposition`）。该节是契约基线的一部分，Phase 3/5 按其执行，不在本文重复。

## 1. Ingest：routes.mjs → NopKmsIngestApi__*（全量对照）

来源核对：`packages/kms-ingest/src/routes.mjs`（25 个注册条目逐一列出；scope 为现注册表值，canonical 面沿用同一 scope 语义）。

| # | 现 entry（operationId / 路径） | canonical 操作 | 方法/路径 | scope | 请求（平铺参数） | 响应 data |
|---|---|---|---|---|---|---|
| 1 | getServiceBanner `GET /` | 删除 | — | — | — | 统一应用 `/` banner 在 kms-app 层提供（免鉴权），ingest 不再投影 |
| 2 | getHealth `GET /health` | 保留路径 | `GET /health` | 免鉴权 | — | 现 health 对象（应用层合并两包状态，Phase 2） |
| 3 | getCapabilities `GET /v1/capabilities` | `NopKmsIngestApi__capabilities` | `GET /r/NopKmsIngestApi__capabilities` | （原 null → 统一 token） | — | 现 capabilities 文档（endpoints/limits/formats/states/stages 全部以 canonical 面重投影） |
| 4 | getOpenApi `GET /openapi.json` | 上移应用层 | `GET /openapi.json` | 免鉴权 | — | Phase 5 合并文档（kms-app 聚合投影，ingest 不再自有 openapi 路径） |
| 5 | createJob `POST /v1/jobs` | `NopKmsIngestApi__upload` | `POST /f/upload` | jobs:write | multipart 文件 part（pinned 字段名 `file`）；可选文本字段/查询 `until, profile, target, priority, callbackUrl`；`Idempotency-Key` header 保留 | 单文件 `{value:"/f/download/{fileId}", filename, jobId, job}`；多文件批量 `{batchId, batch, jobIds, jobs}`（nop `{value,filename}` 超集，research deviation 1） |
| 6 | listJobs `GET /v1/jobs` | `NopKmsIngestApi__findJobs` | `GET /r/NopKmsIngestApi__findJobs` | jobs:read | `status, limit, cursor` | `{jobs[], nextCursor}` |
| 7 | getJob `GET /v1/jobs/{id}` | `NopKmsIngestApi__job` | `GET /r/NopKmsIngestApi__job` | jobs:read | `jobId` | `{job}` |
| 8 | waitForJob `GET /v1/jobs/{id}/wait` | `NopKmsIngestApi__waitJob` | `GET /r/NopKmsIngestApi__waitJob` | jobs:read | `jobId, timeout` | `{job, timedOut}` |
| 9 | cancelJob `DELETE /v1/jobs/{id}` | `NopKmsIngestApi__cancelJob` | `POST /r/NopKmsIngestApi__cancelJob` | jobs:write | `jobId` | `{job}`（变更→POST；DELETE 方法不在 canonical 方法集） |
| 10 | retryJob `POST /v1/jobs/{id}/retry` | `NopKmsIngestApi__retryJob` | `POST /r/NopKmsIngestApi__retryJob` | jobs:write | `jobId` | `{job}` |
| 11 | publishJob `POST /v1/jobs/{id}/publish` | `NopKmsIngestApi__publishJob` | `POST /r/NopKmsIngestApi__publishJob` | queue:admin | `jobId` | `{job}` |
| 12 | getJobLog `GET /v1/jobs/{id}/log` | `NopKmsIngestApi__download`（log 记录） | `GET /f/download/{fileId}` | jobs:read | `fileId` | 原始文本流 + nop content-disposition；入口清单走 #13 |
| 13 | getJobFiles `GET /v1/jobs/{id}/files` | `NopKmsIngestApi__jobFiles` | `GET /r/NopKmsIngestApi__jobFiles` | jobs:read | `jobId` | manifest（每条目增 `value:"/f/download/{fileId}"` + `filename`；`{ok}` 旧信封去除） |
| 14 | getJobFile `GET /v1/jobs/{id}/files/{path}` | `NopKmsIngestApi__download`（file:<path> 记录） | `GET /f/download/{fileId}` | jobs:read | `fileId` | 原始文件流 |
| 15 | getJobResult `GET /v1/jobs/{id}/result` | `NopKmsIngestApi__download`（result 记录） | `GET /f/download/{fileId}` | jobs:read | `fileId` | ZIP 流 |
| 16 | getJobEvents `GET /v1/jobs/{id}/events` | `NopKmsIngestApi__jobEvents` | `GET /r/NopKmsIngestApi__jobEvents` | jobs:read | `jobId, since, follow` | NDJSON（follow=1 时 SSE，保留现双形态；流式响应不走 JSON 信封） |
| 17 | getBatch `GET /v1/batches/{id}` | `NopKmsIngestApi__batch` | `GET /r/NopKmsIngestApi__batch` | jobs:read | `batchId` | batch aggregate |
| 18 | waitBatch `GET /v1/batches/{id}/wait` | `NopKmsIngestApi__waitBatch` | `GET /r/NopKmsIngestApi__waitBatch` | jobs:read | `batchId, timeout` | `{batch, timedOut}` |
| 19 | getBatchResult `GET /v1/batches/{id}/result` | `NopKmsIngestApi__download`（batchResult 记录） | `GET /f/download/{fileId}` | jobs:read | `fileId` | ZIP 流 |
| 20 | getQueue `GET /v1/queue` | `NopKmsIngestApi__queue` | `GET /r/NopKmsIngestApi__queue` | jobs:read | — | queue/worker/pause 状态 |
| 21 | getWorkers `GET /v1/workers` | `NopKmsIngestApi__workers` | `GET /r/NopKmsIngestApi__workers` | jobs:read | — | worker slots |
| 22 | pauseQueue `POST /v1/queue/pause` | `NopKmsIngestApi__pauseQueue` | `POST /r/NopKmsIngestApi__pauseQueue` | queue:admin | — | `{paused:true}` |
| 23 | resumeQueue `POST /v1/queue/resume` | `NopKmsIngestApi__resumeQueue` | `POST /r/NopKmsIngestApi__resumeQueue` | queue:admin | — | `{paused:false}` |
| 24 | purgeJobs `POST /v1/admin/purge` | `NopKmsIngestApi__purgeJobs` | `POST /r/NopKmsIngestApi__purgeJobs` | queue:admin | — | sweep 结果 |
| 25 | getMetrics `GET /metrics` | 保留路径 | `GET /metrics` | 免鉴权（上移应用层） | — | metrics 快照 |

说明：#12/#14/#15/#19 的 fileId 由服务在交付物就绪时铸造并入文件记录（bizObjName=`KmsIngestJob`/`KmsIngestBatch`、bizObjId=job/batch id、fieldName=`result|batchResult|file:<manifestPath>|log`、mimeType/fileName/sha256、isPublic=false）；鉴权按记录映射 `jobs:read` scope。`/f/upload` 与 `/f/download/{fileId}` 是 `/r/` 之外的专用 binary 路由对（nop-file 形态），同样受统一 token 保护（`NopKmsIngestApi__download` 作为其 biz 操作名镜像）。

## 2. Ingest 错误码映射（旧 code → nop.err.kms.ingest.*）

现 `src/errors.mjs` 的稳定 code（`invalid-parameter`、`unsupported-content-type`、`upload-too-large`、`job-not-found`、`job-id-conflict`、`service-unavailable`、`queue-full` 等）→ 统一前缀映射：

| 现稳定 code | canonical code | HTTP |
|---|---|---|
| invalid-parameter | `nop.err.kms.ingest.invalid-parameter` | 400 |
| unsupported-content-type | `nop.err.kms.ingest.unsupported-content-type` | 415 |
| upload-too-large | `nop.err.kms.ingest.upload-too-large` | 413 |
| job-not-found / batch-not-found | `nop.err.kms.ingest.job-not-found` / `nop.err.kms.ingest.batch-not-found` | 404 |
| job-id-conflict | `nop.err.kms.ingest.job-id-conflict` | 409 |
| state-conflict（非活跃/不可重试/不可发布） | `nop.err.kms.ingest.state-conflict`（msg 保留现区分文案） | 409 |
| queue-full | `nop.err.kms.ingest.queue-full` | 503 |
| service-unavailable | `nop.err.kms.ingest.service-unavailable` | 503 |
| 内部异常 | `nop.err.kms.ingest.internal` | 500 |
| 鉴权 | `nop.err.auth.*` 语义沿用现 401/403 边界（body 同 ApiResponse 形态） | 401/403 |

（`errors.mjs` 的精确稳定 code 枚举以实现时逐条对齐为准；本表锁定前缀映射规则与 HTTP 边界不变。）

## 3. Search：canonical 更名对照（含 wiki 面）

来源核对：`packages/kms-search/src/http.ts` `/r/` 分发（23 个 `NopKmsSearchApi__*` + 3 个 `NopKmsWikiApi__*`）与 `src/api-catalog.ts`（`rpc:` 字段）。

### 3.1 `NopKmsSearchApi__*` → `NopKmsSearchApi__*`（23 条，逐一更名，方法与参数不变）

`libraries, route, search, readChapter, stats, compileStatus, claims, lineage, traceability, traceabilityGaps, symbolTrace, impactAnalysis, modelChecks, derivedKnowledge, graphNeighbors, graphPath, domain, synthesize, evaluate, deepsearch, events, cost, reindex`

→ 每条 `NopKmsSearchApi__<同名 method>`，路径 `/r/NopKmsSearchApi__<method>`。逐字段响应、`@selection` 语义、scope、错误码全部不变（对照 fixture 锁定，Phase 4）。

### 3.2 `NopKmsWikiApi__*` → `NopKmsWikiApi__*`（3 条）

| 现 | 更名后 |
|---|---|
| `NopKmsWikiApi__pages` | `NopKmsWikiApi__pages` |
| `NopKmsWikiApi__page` | `NopKmsWikiApi__page` |
| `NopKmsWikiApi__wikiStatus` | `NopKmsWikiApi__wikiStatus` |

### 3.3 语义保留（不改名）

`LoginApi__login|logout|refreshToken|getLoginUserInfo`、`NopAuthUser__*`（8）、`NopAuthUserRole__save|delete`、`NopKmsLibrary__findPage|get|save|update|delete|importFromYaml`、`NopKmsLibraryMember__save|delete`、`NopKmsApiToken__findPage|mint|revoke`。

### 3.4 search legacy 删除清单

删除（无别名）：`/search`、`/v1/*`（search/deepsearch/stream/graph/traceability/model/knowledge/domain）、`/deepsearch*`（含 `/deepsearch/jobs/*`、SSE 流式 legacy 面）、`/docs/*`、`/doc-structure`、`/chapter`、`/stats`、`/baseline`、`/admin/reindex`、`/domain/*`、`/v1/capabilities`（search 侧 capabilities 上移由合并 openapi 替代，ingest 侧见 §1 #3）。`src/v1.ts` 仅服务 legacy 的代码随之删除；MCP face 与 web console 只投影/调用更名后的 canonical 操作名。

## 4. 合并 openapi 的 BizObj 分组规则（Phase 5）

- 一份 `openapi.json` 由 kms-app 聚合投影：paths 仅含 `/r/NopKmsIngestApi__*`、`/r/NopKmsSearchApi__*`、`/r/NopKmsWikiApi__*`、`/r/<保留 BizObj>__*`、`/f/upload`、`/f/download/{fileId}` 与免鉴权 `/health`、`/metrics`。
- tags 即 BizObj 分组：`NopKmsIngestApi`、`NopKmsSearchApi`、`NopKmsWikiApi`、`LoginApi`、`NopAuthUser`、`NopAuthUserRole`、`NopKmsLibrary`、`NopKmsLibraryMember`、`NopKmsApiToken`、`binary-file`（/f/* 对）。
- operationId = operationName（`BizObj__method`）；无任何 legacy 路径或旧 BizObj 定义（含 `NopKmsSearchApi__*`/`NopKmsWikiApi__*` 旧名）。
- 覆盖断言：Phase 1 表 §1（ingest 17 个 canonical 操作 + /f/ 面）+ §3（26 条 search canonical）全部出现在 paths 中；合同测试逐一对照本表。

## 5. 落档备注

- research 文档（2026-12-26-nopfile-contract-research.md）证据路径核验：`FileConstants.java`、`NopFileStoreBizModel.java`、`QuarkusFileService.java`、`docs-for-ai/03-modules/nop-file.md` 均可溯，但 Java 文件的实际包路径是 `io/nop/file/core/`（非研究文档所写 `io/nop/file/biz/`）；`FileConstants.java:11/13/24/26`、`NopFileStoreBizModel.upload/download` 内容与结论一致。已在 research 文档中加注勘误（本次 Phase 1 顺带修正），契约结论不受影响。
