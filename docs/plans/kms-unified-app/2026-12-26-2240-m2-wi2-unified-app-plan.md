---
status: active
mission: kms-unified-app
work-item: M2-WI2
verify: [ingest-test, search-test, search-typecheck, app-contract-test, cli-drill, docs-check]
---

# 2026-12-26-2240-m2-wi2-unified-app-plan M2-WI2 Unified App Surface

> Source: docs/requirements/2026-12-26-kms-unified-app.md；roadmap docs/roadmaps/kms-unified-app-roadmap.md M2-WI2（用户四项裁定 + nop-file 镜像裁定 + 统一端口 8130）。
> Related: docs/plans/kms-unified-app/2026-12-27-2130-m1-wi1-workspace-plan.md（WI1 workspace 重组，已交付）；docs/issues/ISS-0001-pdf-pipeline-stop-not-implemented.md。

## Current Baseline

- WI1 已交付：pnpm workspace，`packages/kms-app`（入口骨架 `server.mjs` 15 行，未接管端口）、`packages/kms-ingest`、`packages/kms-search`。根 `pnpm-workspace.yaml`（`packages/*`，sharedWorkspaceLockfile=false，各包独立 lockfile）。
- `packages/kms-ingest`：零依赖 Node REST 服务（`server.mjs` serve/check-config；`src/routes.mjs` 是唯一路由注册表，routing/capabilities/openapi 均由它投影）。对外面全部是 legacy REST `/v1/*`（jobs/batches/queue/workers/deadletter/admin/purge/capabilities）+ `/health` `/metrics` `/openapi.json`。无任何 `/r/` canonical 面。无 `stop` 子命令（ISS-0001）。
- `packages/kms-search`：TypeScript 服务（`server.ts` serve + `src/router.ts` 分发）。已有 canonical 面 `/r/KnowledgeQueryApi__*`、`/r/KnowledgeWikiApi__*`（`src/api-catalog.ts` OPERATIONS 共 32 条，其中 18 条为 `/r/` canonical：15 `KnowledgeQueryApi__*` + 3 `KnowledgeWikiApi__*`，其余为 legacy 路径条目），同时保留 legacy `/search`、`/v1/*` 等路由。鉴权/登录面含 `LoginApi__*` / `NopAuthUser__*` / `NopKmsLibrary__*` / scope 体系（语义保留，本次不改语义，仅命名裁量的 BizObj 更名见 Non-Goals）。
- `packages/kms-search/scripts/kqs-ctl.mjs`：现役 8120 控制脚本（WI2 内退役，由 `bin/kms` 取代）。
- 现网：pdf-pipeline :8130 与 knowledge-query :8120 以 nohup 运行中（roadmap Dependency Notes）；本计划不执行生产切换/数据迁移/部署物替换——那是 WI3。本计划的端口验收用测试进程/env 覆盖端口完成。
- api-response-conventions.md：`docs/architecture/api-response-conventions.md`（ApiResponse 信封规范）。

## Goals

- 单进程单端口（默认 8130，env `KMS_PORT` 可覆盖）的统一入口应用 `packages/kms-app`：挂载 ingest 与 search 两个内部 package 的能力，`/health` `/metrics` `/openapi.json` 免鉴权，其余全部要求统一 token（env 注入，一个凭据管整个应用）。
- 全量 canonical 化、零兼容：ingest 25+ REST 端点重建模为 `NopKmsIngestApi__*` 操作；search canonical 操作更名 `NopKmsSearchApi__*`；两侧 legacy 路由（ingest `/v1/*`、search `/v1/*` 与未 canonical 化的旧路由）直接删除，无别名、无旧 BizObj 名。binary 载荷面按 nop-file 模块规范镜像（研究先于设计落地）。
- 对外一份合并 `openapi.json`，收录全部 canonical 操作（Nop 格式）。
- 本地 CLI 一等公民：`kms <command>` 直接调用与 HTTP canonical 面相同的核心函数，不启动服务器即可完成文档提交+等待、检索/问答、索引构建；部署形态 `bin/` launcher 在 WI3 的 pack:dist 中交付，本计划交付 workspace 级 `bin/kms` launcher 与子命令。
- `kqs-ctl` 退役：`bin/kms` 单一控制脚本实现 `start|stop|status --confirm`，其中 `stop` 真正停止服务（SIGTERM-graceful、端口释放、锁释放）——修复 ISS-0001。
- 对照锁定：search 全部 canonical 操作在新统一端口行为与现 8120 canonical 面逐字段一致（对照测试锁定）。

## Non-Goals

- 不做生产部署切换：不替换 `~/nop-dist/nop-app-kms/`、不下线现网 8120/8130 服务、不迁移 `index-data/`/`pipeline-data/` 生产数据、不做 LAN 实测——全部属于 WI3（`pnpm pack:dist` 部署物 + 切换）。
- 不改业务行为/算法/存储格式（功能等价是硬约束）；不合并 MCP face、console 页面功能差异（仅跟随挂载）。
- `LoginApi__*` / `NopAuthUser__*` / `NopKmsLibrary__*` / scope 体系语义不动；其 BizObj 名是否并入 `NopKmsSearchApi` 前缀属于命名裁定范围外（保留原名；如需更名另立裁定）。
- 不做 JS→Java 迁移；nop-ib / nop-cli / nop-git 不动。
- 无旧 BizObj 名残留：wiki 面 `KnowledgeWikiApi__*` 同样按方案 B"NopKms 前缀 + 领域化命名"更名 `NopKmsWikiApi__*`（领域化命名而非并入 SearchApi，前缀统一；iter2 与 reviewer 共识，依据 requirement §Additional Rulings 方案 B 与 §In Scope"不保留旧 BizObj 名"）。

## Task Route

- Type: `architecture change`（对外 API 契约面 + 鉴权 + 部署入口面重构）
- Owner Docs: `docs/requirements/2026-12-26-kms-unified-app.md`、`docs/architecture/api-response-conventions.md`、`docs/handbook/pdf-pipeline-operations.md`、`docs/handbook/knowledge-query.md`（如存在）、`docs/context/project-context.md`、`docs/context/codebase-map.md`
- Skill Selection Basis: Skill: git（worktree 提交纪律）、Skill: none 其余（无匹配技能；canonical 契约遵循 api-response-conventions.md 与 nop-file 研究结论）

## Infrastructure And Config Prereqs

- 统一 token：env `KMS_TOKEN`（统一入口读取并注入两侧 authGate；测试用临时值，不落盘真实凭据）。
- 统一端口：env `KMS_PORT`（默认 8130）。测试一律用随机高位端口，不与现网 8120/8130 冲突。
- 数据目录：统一进程下 ingest 数据根 `pipeline-data/` 与 search 索引 `index-data/` 的初始化顺序与锁兼容必须在测试中验证（test fixture 临时目录，不触生产数据）。
- nop-file 契约研究以 `/Volumes/data2/app/nop-entropy` 源码为准（Phase 1 落档 `docs/analysis/`）。
- 验证命令绑定（verify keys → 真实命令）：
  - `ingest-test` → `node --test 'packages/kms-ingest/tests/**/*.test.mjs'`
  - `search-test` → `pnpm -C packages/kms-search test`
  - `search-typecheck` → `pnpm -C packages/kms-search run typecheck`
  - `app-contract-test` → `node --test 'packages/kms-app/tests/**/*.test.mjs'`（本计划新增的统一入口契约测试套件）
  - `cli-drill` → `node --test packages/kms-app/tests/cli.drill.test.mjs`（不启动服务器完成一次文档摄取与一次检索的抽测，AC8）
  - `docs-check` → `npm run check:docs`
- 回滚策略：全部在 worktree 分支 `kms-unified-app` 上，单交付 commit，未接受即弃置分支即可；无生产数据触达。

## Phase 1 — Canonical contract map + nop-file 落档

Targets: `docs/analysis/`（研究落档）、`packages/kms-ingest/src/routes.mjs`（作为操作清单来源，只读）、`packages/kms-search/src/api-catalog.ts`（只读）、本计划本 Phase 的 Decision 项
Skill: none

- [x] Decision: 独立研究产出 nop-file 上传/下载契约结论（源码路径+证据行）落档 `docs/analysis/2026-12-26-nopfile-contract-research.md`——含 URL 形态、binary 载荷方式（multipart 字段/base64/二进制流）、返回信封 data 字段、下载 URL/参数/token 处理、与现 ingest `/v1/jobs/{id}/files*`、上传端点的逐端点映射表（每个现端点 → 拟定 `NopKmsIngestApi__*` 操作 + 载荷设计）；nop-file 规范不能直接套用处显式列出偏离与理由。（该研究的独立研究报告由 coordinator 在 plan 激活前完成并随 plan 交付；executor 校验其证据路径可溯。）
- [x] Decision: 依据 routes.mjs 路由注册表 + api-catalog.ts，产出完整 canonical 操作对照表（ingest 每个业务能力 → `NopKmsIngestApi__<method>`；search 每个 canonical 操作 → `NopKmsSearchApi__<method>`；逐条列出 GET/POST、请求参数平铺、`@selection` 投影、错误码映射），追加进同一研究文档或独立的 `docs/analysis/2026-12-26-unified-canonical-map.md`。此表是 Phase 2/3/4 的契约基线；含合并 openapi 的 BizObj 分组规则。
- [x] Proof: 两个 Decision 项均有完整端点枚举（ingest routes.mjs 全部业务端点一一对应，无遗漏；search api-catalog 全部 canonical 操作一一对应），并经 coordinator 检查与 requirement §In Scope 无矛盾。

Exit Criteria:

- [x] 研究文档与 canonical 对照表落档，含可溯证据路径；Phase 2–6 的契约基线确定
- [x] `No owner-doc update required`（研究落档属 analysis 面；api-response-conventions.md 的归属更新在 Phase 6）
- [x] `docs/logs/` updated — executor 不写共享 logs 面（coordinator-owned）；条目移交 coordinator 随交付记录（对照表落档 + 研究文档包路径勘误 `io/nop/file/biz/` → `io/nop/file/core/`）

## Phase 2 — 统一入口应用（单进程单端口 + 统一 token）

Targets: `packages/kms-app/server.mjs`、`packages/kms-app/package.json`、`packages/kms-ingest/src/auth.mjs`（或其 authGate 接缝）、`packages/kms-search/src/auth.ts`、新增 `packages/kms-app/tests/`
Skill: none

- [x] Add: `packages/kms-app` 成为真正统一入口：单进程 HTTP server 监听 `KMS_PORT`（默认 8130），把请求按 canonical 面挂载分发到 ingest 与 search 的核心路由处理（复用各包现有 router/registry，不复制业务逻辑）；`/health`、`/metrics`、`/openapi.json` 免鉴权，其余全部要求 `KMS_TOKEN` Bearer，未带/错 token 401（保持现语义）。
- [x] Add: 统一 token 注入——两侧包的 authGate 支持由宿主注入共享 token（保持其独立运行能力不回归：独立 serve 模式仍用各自现有 env 语义）。
- [x] Add: 双数据根初始化顺序与锁兼容——统一进程下 `pipeline-data/` lock 与 `index-data/` 初始化顺序确定并有测试覆盖（fixture 临时目录）。
- [x] Add: `packages/kms-app/tests/` 契约测试：免鉴权面 200、无 token 401、错 token 401、带 token 到两侧各一个 canonical 操作 200、`/openapi.json` 返回合并定义（Phase 5 前可为占位聚合，Phase 5 后断言全量）。
- [x] Proof: `app-contract-test` 全绿；ingest/search 各自现有测试套件不回归（`ingest-test`、`search-test`）。

Exit Criteria:

- [x] 单进程单端口行为落地（成功与 401/失败路径），复用而非复制两侧核心逻辑
- [x] 相关 owner doc 更新（`docs/context/project-context.md` 的运行命令、codebase-map 入口点如受影响）
- [x] `docs/logs/` updated — 统一入口面落地属重大结构变化，记一条（可与 Phase 4 合并记）

## Phase 3 — ingest 全量 canonical 重建模（零兼容删除）

Targets: `packages/kms-ingest/src/routes.mjs`、`src/router.mjs`、`src/openapi.mjs`、`src/envelope.mjs`、`src/upload.mjs`、`src/multipart.mjs`、`server.mjs`、`tests/`、`client.mjs`
Skill: none

- [x] Add: 依 Phase 1 对照表，把 ingest 全部业务端点重建模为 `/r/NopKmsIngestApi__<method>` canonical 操作：GET 查询/POST 变更、请求体平铺、`ApiResponse` 信封（成功 `status=0`+`data`；失败 `status=-1`+nop 错误码，遵循 api-response-conventions.md）、`@selection` 投影支持。
- [x] Add: binary 载荷端点（job 提交上传、`files/{path}` 下载、`log`）按 nop-file 规范镜像实现（Phase 1 映射表）；下载返回 nop-file 形态的 URL/参数/信封。
- [x] Fix: 删除全部 `/v1/*` legacy 路由与旧 REST 面（无别名、无重定向、无旧名兼容）；`routes.mjs` 注册表、capabilities、openapi 投影同步只剩 canonical 面；服务内无 legacy 残留（以 routes 注册表与一次实际请求 404 断言为证）。
- [x] Add: `client.mjs` 与仓内调用方迁移到 canonical 面（旧客户端随重构迁移，requirement Edge Cases）。
- [x] Add: ingest 测试套件全量改写为 canonical 面断言（含 404 legacy、401、错误码路径）；删除的 legacy 测试不保留。
- [x] Proof: `ingest-test` 全绿；测试中包含"任一旧 `/v1/*` 路径返回 404"的残留断言。

Exit Criteria:

- [x] 每个 ingest 业务能力存在对应 `NopKmsIngestApi__*` 操作且行为与旧面业务语义等价（存储格式、job 生命周期不变）
- [x] 相关 owner doc 更新（handbook 端点面经 Phase 6 文档全量更新一并重写交付（原 Deferred 项已解除，pdf-pipeline-operations.md 现仅存一行"legacy `/v1/*` 已删除无别名"声明）；api-response-conventions.md 归属已扩至双包 canonical 面）
- [x] `docs/logs/` updated — 无独立条目需要（并入 Phase 2/6 汇总条目），如无则明确记 No log entry required

## Phase 4 — search canonical 更名 + legacy 删除（零兼容）

Targets: `packages/kms-search/src/api-catalog.ts`、`src/router.ts`、`src/v1.ts`、`server.ts`、`src/http.ts`、`web/`（console 调用面）、`tests/`、`scripts/kqs-ctl.mjs`（退役）
Skill: none

- [x] Fix: `KnowledgeQueryApi__*` 全部更名 `NopKmsSearchApi__*`（api-catalog、router、openapi-projected、mcp face 投影、文档示例同步）；`KnowledgeWikiApi__*` 全部更名 `NopKmsWikiApi__*`（同面同步）；两侧 legacy 路由删除。（http.ts 切除 serveV1/makeV1ErrorProxy/serveDeepsearch/serveDeepsearchStream//v1-graph 区/traceability-modelChecks-derivedKnowledge adapters/serveChapter/serveDocStructure/serveDocList/requiredScope/auth-gate /v1 分支/legacy rate-limit 块；handleCore 仅留 console assets//health/openapi.json + 404 兜底；顺带修复 canonical graphNeighbors 的 `kinds` 集合转换缺失。**冻结契约删除记录**：`tests/golden.test.ts` + `tests/fixtures/golden-legacy.json`（frozen legacy wire contract，protected-area 登记）随零兼容裁定（requirement §In Scope"不保留旧路由/旧 BizObj 名/兼容别名"）删除——golden 所锁的字节兼容面即被删除的 /v1+legacy 树本身；线协议契约改由 conformance-cases.yaml + canonical-parity.json 锁定，相关文档引用同步更新。）
- [x] Fix: 删除 search 全部 legacy 路由（`/v1/*`、`/search` 等未 canonical 化的旧路由），无别名残留；`src/v1.ts` 中仅服务 legacy 的代码随之删除。（`sendV1Error`/`codeForStatus` 调用点全删；v1.ts 保留 MCP face 与 canonical 共享使用的 `buildGuidance` 等导出；`tests/legacy-404.test.ts` 枚举 31 条已删路径 GET+POST 全部 404 + 注册表 canonical-only 断言，全绿。）
- [x] Fix: 仓内调用方迁移（web console、tests、脚本、文档 curl 示例中的旧路径全部改 canonical）。（web `RPC_MODE` 默认 canonical；console/http/scopes/security/graph/shutdown/traceability-api/impact/derived-knowledge-cli 等测试迁移至 canonical 面；纯 legacy 套件退役：golden/v1/deepsearch-http/jobs/stream/persist/security/docnav/explore/glossary/ctl；server.ts baselinePath 死管道移除）
- [x] Fix: `kqs-ctl.mjs` 退役——`package.json` 的 `kqs` script 与其管理路径移除；统一 `bin/kms`（Phase 6）成为唯一控制面。仓内对 kqs-ctl 的引用全部清理或改指 bin/kms。（kqs-ctl.mjs 与 ctl.test.ts 删除；pack-dist 清单、README、handbook 引用改指 bin/kms/KMS_TOKEN）
- [x] Add: 对照测试锁定：search 全部 canonical 操作的响应与切换前 canonical 面逐字段一致——`scripts/capture-canonical-parity.mjs` 以 in-process reference server（temp corpus + index.ts + ServiceState.open，同 conformance rig）从更名前代码实捕 26 案（23 Query + 3 Wiki + 3 错误形态）入 `tests/fixtures/canonical-parity.json`；`tests/canonical-parity.test.ts` 重放更名后操作逐字段对照（telemetry ledger 行为 run-local 态，锁 envelope/行键集/operation 投影；机器路径派生哈希 mask，由 fingerprint.test.ts 管辖——均已注明）。
- [x] Proof: `search-test`、`search-typecheck` 全绿；对照测试覆盖全部 26 个更名 canonical 操作（canonical-parity capture 26/26 + 全量重放）。

Exit Criteria:

- [x] 服务内无 legacy 路由残留（404 断言），canonical 操作更名完整、行为逐字段等价
- [x] 相关 owner doc 更新（knowledge-query owner doc golden 段改指 conformance/parity 锁定、api-response-conventions.md 归属、README/handbook；`docs/context/public-tool-locations.md` 无受影响引用，grep 8120/kqs 无命中）
- [x] `docs/logs/` updated — 与 Phase 2 合并记一条统一入口+canonical 化条目（executor 不写共享 logs 面，移交 coordinator）

## Phase 5 — 合并 openapi.json + 统一入口全量验收

Targets: `packages/kms-app/server.mjs`、`packages/kms-app/tests/`、（如需）`packages/kms-ingest/src/openapi.mjs`、`packages/kms-search/src/openapi-projected.ts`
Skill: none

- [x] Add: 对外一份合并 `openapi.json`（由统一入口聚合投影）：全部 `NopKmsIngestApi__*` + `NopKmsSearchApi__*` + `NopKmsWikiApi__*` canonical 操作按 Nop 格式收录（含 binary 载荷面按 nop-file 镜像的描述）；不保留旧路径/旧 BizObj 定义。（实现：kms-search 新增 `src/openapi-canonical.ts` 单一 canonical 注册表投影；kms-app 聚合 ingest 注册表投影 + canonical 投影为一份文档）
- [x] Add: 契约测试断言合并 openapi 覆盖 Phase 1 对照表的全部操作（无遗漏、无 legacy 路径残留）。（`packages/kms-app/tests/openapi.coverage.test.mjs`：map §1 ingest 17 + /f 对、§3 search 23 + wiki 3 + 保留 24、零 legacy/旧 BizObj 残留、paths 全集恰为 /r/ + /f/ + 两公共路径）
- [x] Proof: `app-contract-test` 全绿（含 openapi 覆盖断言、401 边界、双包挂载行为）；`ingest-test`、`search-test`、`search-typecheck` 全绿。

Exit Criteria:

- [x] 合并 openapi 完整且无 legacy 定义；统一入口在单端口提供两包全部 canonical 能力
- [x] No owner-doc update required（openapi 归属文档更新归 Phase 6 汇总）
- [x] `docs/logs/` updated — 无独立条目需要（并入汇总），如无则明确记 No log entry required

## Phase 6 — 本地 CLI 一等公民 + bin/kms 控制面（修 ISS-0001）+ 文档全量更新

Targets: 新增 `bin/kms`（workspace 根）、`packages/kms-app/`（CLI 子命令实现）、`packages/kms-ingest/server.mjs`（serve stop 修复）、`docs/handbook/`、`docs/architecture/api-response-conventions.md`、`docs/context/project-context.md`、`docs/issues/ISS-0001-*.md`（关闭）、`packages/kms-app/tests/cli.drill.test.mjs`
Skill: none

- [x] Add: `bin/kms <command>` 本地 CLI（不启动服务器）：`ingest`（提交文档+等待结果）、`search`（检索/问答）、`index`（索引构建）——直接调用与 HTTP canonical 面相同的核心函数（同模块双入口，Business Rules）；`--help` 枚举子命令。
- [x] Add: `bin/kms serve start|stop|status --confirm` 单一控制脚本：start 拉起统一入口（后台、PID/锁管理）；stop 真正停止（SIGTERM-graceful、端口释放、数据根锁释放）——修复 ISS-0001 的 stop 落空问题；status 报告运行状态。kqs-ctl 已在 Phase 4 退役，`bin/kms` 是唯一控制面。
- [x] Proof: `cli-drill` 全绿——测试进程内不启动 HTTP server 完成一次文档摄取与一次检索（AC8 抽测）；`app-contract-test` 增补 stop 语义断言（start→status→stop→端口释放、锁释放）。
- [x] Add: 文档全量更新：`docs/handbook/pdf-pipeline-operations.md`（新控制面+canonical 端点）、knowledge-query 手册面（canonical 更名随 Phase 4 全量引用清扫落地）、`docs/architecture/api-response-conventions.md`（归属扩至 ingest+search 两包，canonical 面唯一）、`docs/context/project-context.md`（运行/测试命令 + bin/kms CLI）、`docs/context/codebase-map.md`（入口点 + 控制面/CLI + canonical 注册表）、`docs/context/public-tool-locations.md`（无受影响引用，grep 8120/kqs 无命中，未改动）。关闭 `docs/issues/ISS-0001-pdf-pipeline-stop-not-implemented.md`（status: fixed，附证据）。
- [x] Proof: `docs-check` 全绿。

Exit Criteria:

- [x] CLI 抽测（不启服务摄取+检索）实测通过；`bin/kms stop` 实测停止干净（ISS-0001 关闭依据）
- [x] owner docs 全量与本计划一致（无旧路由/旧控制面引用残留，`docs-check` 佐证）
- [x] `docs/logs/` updated — WI2 交付汇总条目（executor 不写共享 logs 面；条目含 record-note 评估，移交 coordinator）

## Execution

- Executor: wi2-executor


## Draft Review Record

- dispatch review #review-r1-m2-wi2-unified-app-plan-iter1-01-a3f82c61 to wi2-draft-review
- 2026-12-26：iteration 1，共识 rejected #review-r1-m2-wi2-unified-app-plan-iter1-01-a3f82c61
  - Blocking 1（scope fidelity）：`KnowledgeWikiApi__*` 属 knowledge-query canonical 面，草案将其排除在更名外，与 Goal"无旧 BizObj 名"矛盾 → 已修复：wiki 面纳入 Phase 4 更名 `NopKmsWikiApi__*`（方案 B 前缀统一 + 领域化命名），Phase 5 合并 openapi 同步。
  - Blocking 2（baseline accuracy）：api-catalog 条目数写错（64）→ 已修复：改为实测 OPERATIONS 32 条（18 canonical：15 Query + 3 Wiki）。
  - 非阻塞：`public-tool-locations.md` 实际位于 `docs/context/` → 已订正 Phase 4/6 路径；dispatch 行尾部括注破坏 receipt 文法 → 已改写为 `- dispatch review #<id> to <sessionId>`。
- dispatch review #review-r1-m2-wi2-unified-app-plan-iter2-01-b7d41e90 to wi2-draft-review
- 2026-12-26：iteration 2，共识 accepted #review-r1-m2-wi2-unified-app-plan-iter2-01-b7d41e90
  - iter1 两个 blocking 均已修复并复核：wiki 面纳入 Phase 4 更名 `NopKmsWikiApi__*`（Phase 5 合并 openapi 同步，无旧 BizObj 定义）；基线改为实测 32 条（18 canonical）。
    - 非阻塞备注：Phase 1 对照表项（search canonical 操作 → `NopKmsSearchApi__<method>`）宜在执行时把 wiki 面更名映射一并列入对照表，避免 Phase 4 更名缺契约基线；Non-Goals 第 37 条实质是 in-scope 表述（放置位置不影响执行，不予阻塞）。

## Verification

- pass ingest-test lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- pass search-test lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- pass search-typecheck lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- pass app-contract-test lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- pass cli-drill lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- pass docs-check lead-20261227-0646 exit=0 payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f
- Coordinator rerun 2026-12-27 06:46+08:00（worktree 根，executor 六键全绿后独立复跑）：ingest-test 531/531 pass 0 fail；search-test 789 pass / 0 fail / 11 skipped（skip 为环境性既有）；typecheck 0 errors；app-contract-test 10/10；cli-drill 1/1；docs-check exit 0（garbled 报告为非阻塞启发式诊断）。executor 阶段性实跑记录见 docs/logs/2026/12-27.md 与其报告；本节 pass 行以 coordinator 复跑为准。
- payload 67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f base=58b5e511042bb1af069f886f70aa9942f1cb8ad8 paths=["bin/kms","docs/analysis/2026-11-27-1200-llamaindex-vs-nop-app-kms-deep-comparison.md","docs/analysis/2026-11-28-1000-wiki-generation-deep-analysis.md","docs/analysis/2026-12-26-nopfile-contract-research.md","docs/analysis/2026-12-26-unified-canonical-map.md","docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/context/project-context.md","docs/design/kms-improvement-design.md","docs/design/knowledge-surface-epistemics.md","docs/design/model-check-ingestion.md","docs/design/nop-kms-bizmodel-mapping.md","docs/design/nop-platform-knowledge-governance-design.md","docs/design/requirements-traceability-design.md","docs/design/wiki-generation-design.md","docs/handbook/local-model-deployment.md","docs/handbook/pdf-pipeline-operations.md","docs/issues/ISS-0001-pdf-pipeline-stop-not-implemented.md","docs/logs/2026/12-27.md","docs/plans/kms-unified-app/2026-12-26-2240-m2-wi2-unified-app-plan.md","docs/requirements/2026-12-26-kms-unified-app.md","docs/requirements/knowledge-query-platform.md","docs/requirements/product-scope.md","docs/roadmaps/kms-improvement-roadmap.md","docs/roadmaps/kms-unified-app-roadmap.md","docs/roadmaps/requirements-traceability-roadmap.md","docs/roadmaps/wiki-generation-roadmap.md","docs/roadmaps/wiki-skill-parity-roadmap.md","packages/kms-app/cli.mjs","packages/kms-app/server.mjs","packages/kms-app/tests/app.contract.test.mjs","packages/kms-app/tests/cli.drill.test.mjs","packages/kms-app/tests/openapi.coverage.test.mjs","packages/kms-app/tests/serve.control.test.mjs","packages/kms-ingest/client.mjs","packages/kms-ingest/server.mjs","packages/kms-ingest/src/capabilities.mjs","packages/kms-ingest/src/envelope.mjs","packages/kms-ingest/src/errors.mjs","packages/kms-ingest/src/files.mjs","packages/kms-ingest/src/jobs.mjs","packages/kms-ingest/src/publish.mjs","packages/kms-ingest/src/routes.mjs","packages/kms-ingest/src/selection.mjs","packages/kms-ingest/tests/acceptance/multi-format-drill.mjs","packages/kms-ingest/tests/acceptance/multi-format-drill.test.mjs","packages/kms-ingest/tests/canonical-contract.test.mjs","packages/kms-ingest/tests/client.test.mjs","packages/kms-ingest/tests/deploy.test.mjs","packages/kms-ingest/tests/discovery.test.mjs","packages/kms-ingest/tests/health.test.mjs","packages/kms-ingest/tests/http-core.test.mjs","packages/kms-ingest/tests/jobs-api.test.mjs","packages/kms-ingest/tests/lifecycle.test.mjs","packages/kms-search/README.md","packages/kms-search/package.json","packages/kms-search/scripts/capture-canonical-parity.mjs","packages/kms-search/scripts/kqs-ctl.mjs","packages/kms-search/scripts/pack-dist.mjs","packages/kms-search/server.ts","packages/kms-search/src/api-catalog.ts","packages/kms-search/src/derived-knowledge.ts","packages/kms-search/src/http.ts","packages/kms-search/src/ingest-confirmations.ts","packages/kms-search/src/openapi-canonical.ts","packages/kms-search/tests/agent-loop.test.ts","packages/kms-search/tests/auth-gate.test.ts","packages/kms-search/tests/canonical-parity.test.ts","packages/kms-search/tests/claims.test.ts","packages/kms-search/tests/conformance.test.ts","packages/kms-search/tests/console.test.ts","packages/kms-search/tests/ctl.test.ts","packages/kms-search/tests/deepsearch-http.test.ts","packages/kms-search/tests/deepsearch-jobs.test.ts","packages/kms-search/tests/deepsearch-persist.test.ts","packages/kms-search/tests/deepsearch-security.test.ts","packages/kms-search/tests/deepsearch-stream.test.ts","packages/kms-search/tests/derived-knowledge-cli.test.ts","packages/kms-search/tests/discovery-consistency.test.ts","packages/kms-search/tests/docnav.test.ts","packages/kms-search/tests/explore.test.ts","packages/kms-search/tests/fingerprint.test.ts","packages/kms-search/tests/fixtures/canonical-parity.json","packages/kms-search/tests/fixtures/conformance-cases.yaml","packages/kms-search/tests/fixtures/golden-legacy.json","packages/kms-search/tests/glossary.test.ts","packages/kms-search/tests/golden.test.ts","packages/kms-search/tests/graph.test.ts","packages/kms-search/tests/http.test.ts","packages/kms-search/tests/impact.test.ts","packages/kms-search/tests/kms-library.test.ts","packages/kms-search/tests/legacy-404.test.ts","packages/kms-search/tests/library.test.ts","packages/kms-search/tests/lineage.test.ts","packages/kms-search/tests/observability.test.ts","packages/kms-search/tests/rerank-llm.test.ts","packages/kms-search/tests/router.test.ts","packages/kms-search/tests/rpc.test.ts","packages/kms-search/tests/scopes.test.ts","packages/kms-search/tests/security.test.ts","packages/kms-search/tests/shutdown.test.ts","packages/kms-search/tests/telemetry.test.ts","packages/kms-search/tests/traceability-api.test.ts","packages/kms-search/tests/v1.test.ts","packages/kms-search/web/src/api.js","tools/check-doc-references.mjs"]

## Closure

- dispatch audit #audit-r1-m2-wi2-unified-app-plan-round1-01-5e9c04d2 to wi2-closure-audit
- accepted #audit-r1-m2-wi2-unified-app-plan-round1-01-5e9c04d2: independent closure audit ACCEPT — all 107 payload paths in-scope (cold-start diff review of 89 committed + 18 untracked files vs base 58b5e51), rename-sweep doc diffs verified rename/reference-only, spot-verified verify keys all green (app.contract+openapi.coverage 8/8, cli.drill+serve.control 2/2 with real stop three-proof, canonical-contract 2/2, legacy-404 3/3 with 31-path GET+POST enumeration, canonical-parity 1/1, `pnpm -C packages/kms-search run typecheck` clean), no KnowledgeQueryApi/KnowledgeWikiApi or /v1 route remnants in serving code (only comments/rename glue), ISS-0001 closed with evidence, roadmap M2-WI2 ticked, log entries present, record-note adjudication sound payload=67c8a1a877cfa85059092102ea656ddaeb2924ac7d583fea9ee0caa0fa53c26f ownership=whole-files
  - evidence: packages/kms-app/server.mjs (KMS_PORT 8130, PUBLIC_PATHS=/health /metrics /openapi.json, constant-time Bearer KMS_TOKEN 401 gate before package handlers, merged openapi from ingest registry + src/openapi-canonical.ts); routes.mjs has zero /v1 strings; http.ts handleCore reduced to console+health+openapi+404; 11 legacy suites confirmed deleted (git D: golden/v1/deepsearch-{http,jobs,stream,persist,security}/docnav/explore/glossary/ctl + golden-legacy.json + kqs-ctl.mjs)
  - ownership notes: (a) coordinator-assigned inherited red-gate fixes ride this delivery and are disclosed in Deferred — publish.mjs per-job publish mutex, rerank-llm.test.ts TS2339 narrowing, tools/check-doc-references.mjs runtime-data category; all narrow, test-locked, no unrelated work found. (b) server.mjs lines 260–264 are unreachable dead code after the openapiDoc return (harmless, non-blocking). (c) api-catalog.ts / embed.ts / graph.ts retain /v1 references only in comments describing removed/external surfaces.

## Deferred But Adjudicated

- ~~Phase 4 余项~~（已落地：http.ts legacy 切除、api-catalog canonical-only、web `RPC_MODE` 默认 canonical、31 路径 legacy-404 枚举测试、约 12 个测试文件迁移 + 11 个纯 legacy 套件退役；顺带修复 canonical graphNeighbors `kinds` 集合转换缺失的既有缺陷；剩余 lint no-unused 为 main checkout 既有债务，非本次引入）
- `docs/handbook/pdf-pipeline-operations.md` 端点面重写（Phase 3 exit criterion）：classification `deferred-to-phase-6`——handbook 全量更新（新控制面 + canonical 端点）在 Phase 6 文档更新项中一次性交付，避免同一文档两次重写；Phase 3 的代码/测试/契约面不受影响。
- 三个继承的红门修复（coordinator 指派，随本次工作树交付，未提交）：(a) `packages/kms-ingest/src/publish.mjs` 增加 publishJob 模块级 per-job 互斥（raw publishJob 并发下 loser 不得用 CAS 覆盖 winner 的 succeeded 记录；publish.test.mjs 5×18/18 稳定）；(b) `packages/kms-search/tests/rerank-llm.test.ts` TS2339 修复（closure 赋值经 `as AbortSignal | null` 显式窄化）；(c) `tools/check-doc-references.mjs` 新增 `runtime-data` 分类（analyzed/index-data/pipeline-data/telemetry 下的一次性生成态路径不要求文件存在；docs/architecture/knowledge-query.md:247 引用以此通过）。三项均由 coordinator 复核后随交付记录。
