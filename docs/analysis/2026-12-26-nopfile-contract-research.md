# nop-file 上传/下载契约研究（WI2 Phase 1 落档）

> Source: docs/requirements/2026-12-26-kms-unified-app.md §Additional Rulings（"上传/下载参考 nop 平台 nop-file 模块…按其规范镜像，而不是自造 multipart/base64 方案"）。
> Researcher: 独立研究子代理（cold start，2026-12-26）；本落档由 coordinator 转写并裁定 deviation 4。
> Citation check (executor, Phase 1)：所有 Java 源文件的实际包路径是 `io/nop/file/core/`（本文所写 `io/nop/file/biz/` 为勘误项）；`FileConstants.java:11`（PATH_UPLOAD）、`:13`（PATH_DOWNLOAD）、`:24/26`（操作名）、`NopFileStoreBizModel.upload/download`、`QuarkusFileService.java` 与 `docs-for-ai/03-modules/nop-file.md` 内容均已实地核对，与本文结论一致。读路径时以 `nop-biz-file-core/src/main/java/io/nop/file/core/…` 为准。
> Status: evidence-backed。所有 nop 路径以 `/Volumes/data2/app/nop-entropy` 检出为准；kms 路径以本仓为准。

## 1. nop-file 契约结论（证据）

### URL 形态

- `POST /f/upload`（`multipart/form-data`）：`nop-service-framework/nop-biz-file-core/src/main/java/io/nop/file/biz/FileConstants.java:11`（`PATH_UPLOAD="/f/upload"`）；`nop-quarkus/nop-quarkus-file/src/main/java/io/nop/file/quarkus/web/QuarkusFileService.java:50-54`；Spring 对应 `nop-spring/nop-spring-file/.../SpringFileService.java:41`。
- `GET /f/download/{fileId}`（另有 POST 孪生）：`FileConstants.java:13`；`QuarkusFileService.java:164-180`。
- **专用 `/f/` 路由而非 `/r/{Biz}__{method}`**；内部两个 handler 均委托 biz 操作 `NopFileStore__upload`（mutation）/`NopFileStore__download`（query）（`AbstractGraphQLFileService.java:42-67`；操作名 `FileConstants.java:24-26`）——biz 层契约即普通 Nop biz 操作对，`/f/` HTTP 层是承载二进制流的薄适配。

### 上传请求

- 标准 multipart/form-data；以 Content-Disposition 带 `filename` 的 part 识别文件 part（part 字段名自由；取第一个带 filename 的 part）——`QuarkusFileService.java:65-94`，filename 提取 `:151-162`。
- 可选参数 `bizObjName`、`fieldName`（query 参数优先，其余 multipart 文本字段兜底）——`QuarkusFileService.java:116-126`；参数名 `FileConstants.java:15-16`。
- DTO `UploadRequestBean{inputStream(@JsonIgnore), fileName, bizObjName, bizObjId, fieldName, mimeType, length, lastModified}`（`UploadRequestBean.java:18-39,94-96`）；MIME 由 part Content-Type + 扩展名解析（`AbstractGraphQLFileService.java:84-95`）。
- 保存前校验顺序：max-size（默认 16MB `@cfg:nop.file.upload.max-size`）→ 扩展名白名单 → bizObjName 简单变量名校验 → 设 bizObjId 时 biz-auth 强制校验（`NopFileStoreBizModel.java:63-66,69-98,129-133`）。

### 上传响应

- 标准 ApiResponse 信封包 `UploadResponseBean{value, filename}`（`NopFileStoreBizModel.java:100-113`；`UploadResponseBean.java:13-42`）。`value` 即下载链接 `"/f/download/{fileId}"`（`DaoResourceFileStore.java:136-138` getFileLink；文档示例 `docs-for-ai/03-modules/nop-file.md:70-79`：`{status:0,data:{value:"/f/download/<uuid>",filename:"原始文件名.pdf"}}`）。

### 下载

- `fileId` + 可选 `contentType` → `DownloadRequestBean`（`QuarkusFileService.java:182-197`）→ biz query 返回 `WebContentBean(mimeType, resource, fileName)`（`NopFileStoreBizModel.java:115-127`）。
- 鉴权：非 public 记录按记录的 bizObjName/bizObjId/fieldName 做 biz auth；`isPublic=true` 可裸链接下载（`NopFileStoreBizModel.java:135-141`；`docs-for-ai/03-modules/nop-file.md:261`）。无 token-in-URL 方案，标准 API 鉴权作用于下载请求。
- HTTP 渲染：`QuarkusFileHelper.buildFileResponse`（`QuarkusFileHelper.java:21-46`）流式输出；header 由 `GraphQLResponseHelper.consumeWebContent`（`GraphQLResponseHelper.java:101-125`）设置：`Content-Type`(+charset)；有 fileName 时 `content-disposition: attachment; filename=<enc>; filename*=UTF-8''<enc>`（RFC 6266/5987）+ `Access-Control-Expose-Headers: content-disposition`。
- **无 Range/断点续传**（服务契约面；`ai-dev/design/nop-network/file-transfer-design.md` 的 Range 能力是独立客户端传输模块，非 nop-file 服务契约）。
- 存储：`nop_file_record{fileId(UUID), fileName, filePath(/{bizObjName}/{YYYY}/{MM}/{DD}/{fileId}.{ext}), fileExt/mimeType/fileLength, bizObjName+bizObjId+fieldName(未挂接→bizObjId="__TEMP__"), originFileId, isPublic}`（`docs-for-ai/03-modules/nop-file.md:218-236`；`NopFileRecord.java`）。
- 分片上传为空桩不可用（`ChunkFileUploadHandler` stub；`docs-for-ai/03-modules/nop-file.md:263`）。

## 2. 现状 kms binary 端点清单

（ingest 均出自 `packages/kms-ingest/src/routes.mjs` 注册表；现 JSON 信封 `{ok,data,requestId}/{ok:false,error,requestId}`：`src/envelope.mjs:1-43`，本计划统一改为 ApiResponse 信封。）

| 现端点 | 方法/路径 | 二进制 | 请求形态 | 响应 |
| --- | --- | --- | --- | --- |
| createJob | POST `/v1/jobs`（`routes.mjs:159-242`） | 入站 | 原始字节流（按格式注册表 Content-Type、magic sniff、每格式大小上限、sha256：`src/upload.mjs:136-227`）或 `multipart/form-data` 重复 `file` part（自实现流式解析 `src/multipart.mjs`，要求具名 file part：`multipart.mjs:268`） | 202 `{ok,data:{job}}`+Location；批量 `{batch,jobs}`；`Idempotency-Key` 幂等；`?filename`/`X-Filename` |
| getJobResult | GET `/v1/jobs/{id}/result`（`routes.mjs:468-497`） | 出站 ZIP | — | `application/zip` 流式（`sendFile`：`envelope.mjs:77-146`，无 Range）；`Content-Disposition: attachment; filename="..."`（`src/jobs.mjs:1191`） |
| getJobFile | GET `/v1/jobs/{id}/files/{path}` catchAll（`routes.mjs:522-551`） | 出站文件 | manifest path，限 workdir 内 | 原始文件；content types 白名单（`routes.mjs:39-45`） |
| getJobFiles | GET `/v1/jobs/{id}/files`（`routes.mjs:499-520`） | —（JSON manifest） | — | JSON（client 消费：`client.mjs:1020-1049`） |
| getBatchResult | GET `/v1/batches/{id}/result`（`routes.mjs:602-637`） | 出站 ZIP | — | zip；`Content-Disposition`+`X-Content-Sha256`（`routes.mjs:614-621`） |
| getJobLog | GET `/v1/jobs/{id}/log`（`routes.mjs:411-434`） | 出站文本 | `?tail` | text/plain |

鉴权：config 静态 token 列表，Bearer（或 X-Api-Key），SHA-256 摘要比对，per-token scopes（`src/auth.mjs:14-148`）。客户端镜像两种 intake（`client.mjs:206-212,719-752`）。kms-search 无 API 级二进制载荷（`src/blobs.ts:43-71` 为内部 content-addressed 存储；唯一二进制 HTTP 输出为 `/assets/` 静态资源 `src/http.ts:2940-2959`）。

## 3. canonical 映射建议（Phase 1 Decision 基线）

镜像 nop-file 的本质约定：(a) 专用文件路由对，binary 走标准 multipart 上传/原始流下载；(b) 其下 biz 操作 `...__upload`（mutation）/`...__download`（query）；(c) 上传响应 `{value, filename}`，value 即下载链接；(d) 下载采用 nop 的完整 content-disposition 形态（含 `filename*=UTF-8''` + Expose-Headers）；(e) 文件记录元数据（bizObjName/bizObjId/fieldName、临时标记、isPublic）。

| 现端点 | 拟定操作 | 设计 |
| --- | --- | --- |
| POST `/v1/jobs` | `NopKmsIngestApi__upload` @ `POST /f/upload` | 标准 multipart，具 filename 的 part 即文件（kms 现要求具名 `file` part：保留 `file` 作为 pinned 字段名并文档化，属 nop 约定的子集）；`bizObjName="KmsIngestJob"`、`fieldName` 可选；响应 `data:{value:"/f/download/{fileId}", filename, jobId}`（nop 形态超集，见 deviation 1）；保留 kms 更严的每格式大小上限 + magic sniff（按 nop 的校验顺序表达，见 deviation 2）；Idempotency-Key/callbackUrl 为声明式扩展。 |
| result/batchResult/files/{path}/log 四个出站端点 | `NopKmsIngestApi__download` @ `GET /f/download/{fileId}`（POST 孪生） | 每个交付物（job result ZIP、batch ZIP、manifest 文件、log）铸造 `fileId`，入 kms 文件记录（`bizObjName="KmsIngestJob"/"KmsIngestBatch"`、`bizObjId=<job/batchId>`、`fieldName=result|batchResult|file:<manifestPath>|log`、mimeType、fileName、sha256、isPublic=false）；下载返回原始流+Content-Type+nop 完整 content-disposition（采纳 `filename*=UTF-8''`，修正现裸 `filename="..."` 对非 ASCII 的破坏）；鉴权按记录的 bizObj/bizObjId 映射现有 `jobs:read` scope 校验。manifest `GET files` 保持 JSON，每个条目增设 `value` 字段持 `/f/download/{fileId}` 链接（客户端统一 `{value,filename}` 形态）。 |
| （分片） | 无 | nop-file 分片为空桩，不自造分片；单次有界上传与两侧一致。 |

### 声明式偏离（nop-file 约定不能原样套用处）

1. `value` 需超集扩展 `jobId`（批量时 `batchId`/`jobIds`）——否则 job 生命周期操作（getJob/wait/retry）无锚点。不破坏 nop `{value,filename}` 形态。
2. nop 16MB 单一上限 + 扩展名白名单 vs kms 每格式上限 + magic sniff：保留 kms 更严限制，但校验顺序按 nop 表达（size → ext/format → bizObjName → auth，镜像 `NopFileStoreBizModel.upload:100-113`）。
3. nop-file 无面向调用方的 `__TEMP__` 清理 API；ingest 文件记录继承现有 job retention 清扫（`src/retention.mjs`），替代 nop 的 `removeTempFileByOwner` 路径。
4. **路径形态裁定（coordinator，依据 requirement"零兼容、不保留旧路由"）**：统一应用直接采用 `/f/upload` + `/f/download/{fileId}` 原样路径（与 nop 平台一致），现 `/v1/*` binary 路由随全量 legacy 删除一并移除，无别名、无兼容路径——requirement 裁定镜像的是载荷面规范而非保留 `/v1` 前缀，零兼容裁定排除了"降级为别名"选项。

## 4. 对计划的输入

- Phase 3（ingest canonical 重建模）按本表实施；`{ok,data}` 旧信封与 ApiResponse 信封的差异由 `docs/architecture/api-response-conventions.md` 规范承接。
- 契约测试断言点：上传响应 `data.value` 可直接 GET 下载且返回与上传 sha256 一致的字节；下载 header 含 `content-disposition`（含 `filename*`）与 `Access-Control-Expose-Headers`；非 public 下载无 token 401；legacy `/v1/*` 404。
