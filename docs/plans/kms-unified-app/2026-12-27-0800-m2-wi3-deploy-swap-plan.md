---
status: active
mission: kms-unified-app
work-item: M2-WI3
verify: [pack-dist-drill, deploy-drill, app-contract-test, cli-drill, ingest-test, search-test, docs-check]
---

# 2026-12-27-0800-m2-wi3-deploy-swap-plan M2-WI3 Workspace pack:dist + nop-dist 切换

> Source: docs/requirements/2026-12-26-kms-unified-app.md（裁定 4"重构即切换"+ CLI 入口全保留 + 数据迁移保留）；roadmap M2-WI3；lesson 11 corollary（部署面 swap 前必须盘点运行时数据）。
> Related: docs/plans/kms-unified-app/2026-12-26-2240-m2-wi2-unified-app-plan.md（WI2 已交付：统一入口/全量 canonical/合并 openapi/bin/kms 真 stop，commit accc62b）。

## Current Baseline

- WI2 已交付（worktree kms-unified-app，commit accc62b）：`packages/kms-app` 统一入口（`KMS_PORT` 默认 8130、`KMS_TOKEN`、`/health` `/metrics` `/openapi.json` 免鉴权）；ingest/search 全量 canonical、零 legacy；合并 openapi；`bin/kms`（workspace 根）serve start|stop|status + 本地 CLI ingest/search/index；ISS-0001 关闭。六键门禁绿。
- 现网运行中：pid 67696 = 旧 ingest（`~/nop-dist/nop-app-kms/pdf-pipeline` symlink → `packages/kms-ingest`，8130，legacy `/v1/*` 面）；pid 72006 = 旧 knowledge-query（`~/nop-dist/nop-app-kms/knowledge-query/` = 旧 pack 产物，8120）。`bin/` 下两个 wrapper：`bin/pdf-pipeline`、`bin/knowledge-query`（后者调已退役的 kqs-ctl——WI2 已从仓内删除，部署副本里仍在）。
- `~/nop-dist/nop-app-kms/MANIFEST.md` 记录：pdf-pipeline 是 **symlink 部署**（非自包含，REPO_ROOT 依赖仓库树）；knowledge-query 是旧 `pnpm pack:dist` 产物（`packages/kms-search/scripts/pack-dist.mjs`，单包、KQS_CTL_ROOT 注入 repo root——自包含性不完整）；`knowledge-query/index-data/`（~155M 索引）不在 pack 内，swap 不保留会 boot-fail "index not built"。
- ingest 数据根：仓库内 `pipeline-data/`（任务数据、lock、files 注册表）；search 索引：`packages/kms-search/index-data/`（gitignored 运行态）与部署副本 `~/nop-dist/nop-app-kms/knowledge-query/index-data/`。裁定方案 B：数据目录 `pipeline-data` → `doc-data`（`index-data` 保留名）。
- workspace 事实：`pnpm-workspace.yaml` `packages/*`，`sharedWorkspaceLockfile: false`（各包独立 lockfile，WI1 裁定）；`packages/kms-app` 无 dependencies 声明（WI2 以相对/工作区方式直接 import 两包源码）——pack:dist 的依赖解析是本计划必须解决的第一个结构问题。
- CLI 调用链盘点（须全保留，`bin/` 同名 launcher）：kq 的 `index.ts`（建索引）与查询脚本（`packages/kms-search/scripts/` 下 CLI：`ablation-bench`、`capacity-bench`、`ingest-state-machine-chain` 等按实际用途甄别）、pipeline `client.mjs`（`packages/kms-ingest/client.mjs`）、`tools/ingest-pipeline` cli（worker 链）、`nop-cli` jar 调用链（`packages/kms-ingest/deploy/nop-cli-launcher.tpl` + `install-nop-cli.mjs`）。

## Goals

- workspace 级 `pnpm pack:dist`：产出**真正自包含**的单应用部署物（kms-app + 两内部包源码 + pnpm 解析的 node_modules + `bin/` 同名 launcher + config），一个目录、一个 start/stop（`bin/kms`）、一个端口（8130）、一份 `KMS_TOKEN`。
- CLI 一等公民部署形态：部署物 `bin/` 提供同名 launcher（kq index/查询脚本、`client.mjs`、ingest cli、nop-cli 调用链），现有调用方零改动。
- 首启数据迁移：`index-data/`（沿用现 8120 部署副本的已建索引）与 `pipeline-data/` → `doc-data/` 迁移保留，存量任务可查；swap 前**显式盘点并备份**两处运行时数据（lesson 11 corollary）。
- 切换：`~/nop-dist/nop-app-kms/` 替换为单应用部署物；`bin/kms start --confirm` 单命令拉起统一应用（8130，canonical 面）；旧双服务（8120 与旧 8130 ingest）下线，8120 退役；`bin/pdf-pipeline`、`bin/knowledge-query` wrapper 移除。
- LAN 实测：`http://<lan-ip>:8130` 401/200 边界 + 一条 canonical 查询 + 一条 canonical 摄取抽测。
- 文档全量更新：`docs/context/public-tool-locations.md`、`docs/handbook/pdf-pipeline-operations.md`（runbook 新控制面）、`docs/architecture/api-response-conventions.md`（归属）、`docs/architecture/knowledge-query.md`、`docs/context/project-context.md`。

## Non-Goals

- 不改业务行为/算法/存储格式；canonical 面语义以 WI2 交付为准（本计划只做打包、数据迁移与切换）。
- 不做 JS→Java 迁移；nop-ib / nop-cli 本体不动（nop-cli 调用链仅保证 launcher 可用）。
- 不做 Docker/compose 形态交付（`packages/kms-search/deploy/compose.yaml` 维持现状，不在本计划范围）。
- 不回改 WI2 的 canonical 契约（pack 依赖解析若需调整 kms-app 的 import 形态，属打包结构工作，不改对外契约）。

## Task Route

- Type: `deployment change`（打包/部署面 + 数据迁移 + 生产切换）
- Owner Docs: `docs/requirements/2026-12-26-kms-unified-app.md`、`docs/handbook/pdf-pipeline-operations.md`、`docs/architecture/knowledge-query.md`、`docs/context/public-tool-locations.md`、`docs/architecture/api-response-conventions.md`、`docs/context/project-context.md`
- Skill Selection Basis: Skill: git（worktree 提交纪律）、Skill: none 其余（部署操作遵循 runbook 与本计划步骤）

## Infrastructure And Config Prereqs

- 生产切换授权：requirement 裁定 4（重构即切换）+ roadmap M2-WI3 明确含下线与替换——用户已裁定，executor 执行；切换窗口内旧服务会短暂中断。
- `KMS_TOKEN`：切换时在部署物 env 注入真实凭据（不落盘入库；`.env` 类文件不入 payload）。
- 数据盘点（切换前强制）：`du -sh` + 文件清单记录 `~/nop-dist/nop-app-kms/knowledge-query/index-data/`、仓库 `pipeline-data/`（含 lock、files 注册表、任务库）；备份到 `~/nop-dist/.backup-<date>/`（cp -c clonefile 即可）后再动。
- 端口：切换后仅 8130（统一应用）；8120 进程停止后不再拉起。
- 回滚策略：保留旧部署副本于 `~/nop-dist/.backup-<date>/nop-app-kms-prev/`（含旧 bin wrapper），回滚 = 停新服 + 恢复目录 + 重启旧双服务（runbook 记录步骤）。
- 验证命令绑定（verify keys → 真实命令）：
  - `pack-dist-drill` → `node scripts/pack-dist-drill.test.mjs`（新增，`packages/kms-app/scripts/`：pack 产物结构断言——目录布局、bin launcher 齐、无 node_modules 拷贝、lockfile provenance、config 自包含）
  - `deploy-drill` → `node packages/kms-app/tests/deploy.drill.test.mjs`（新增：在临时目录对 pack 产物做安装→`bin/kms start`→探活→本地 CLI→stop 全链，随机高位端口+临时数据根）
  - `app-contract-test` → `node --test 'packages/kms-app/tests/**/*.test.mjs'`（回归门禁）
  - `cli-drill` → `node --test packages/kms-app/tests/cli.drill.test.mjs`
  - `ingest-test` → `node --test 'packages/kms-ingest/tests/**/*.test.mjs'`
  - `search-test` → `pnpm -C packages/kms-search test`
  - `docs-check` → `npm run check:docs`
  - LAN/生产切换 Proof 用真实 curl 记录（Proof 项，非 verify key）。

## Phase 1 — workspace pack:dist 自包含打包

Targets: `packages/kms-app/package.json`、新增 `packages/kms-app/scripts/pack-dist.mjs`（workspace 级编排）与 `scripts/pack-dist-drill.test.mjs`、根 `package.json`（`pack:dist` script）、（如需）`packages/kms-search/scripts/pack-dist.mjs`（复用/改造）
Skill: none

- [x] Add: 解决 kms-app 对两内部包的依赖声明（workspace `dependencies` + 各包独立 lockfile 的 pack 解析策略——以 pnpm workspace `pack`/`deploy` 机制或显式 staging 实现；不引入共享 lockfile 重解析，WI1 裁定不回退）。产物结构：`<dist>/kms-app/`（app + 两包源码 + pnpm 安装的 prod 依赖）+ `<dist>/bin/kms` + 同名 CLI launcher + config 模板。
- [x] Add: 部署根自包含——所有 REPO_ROOT 类解析（ingest config、worker cwd、kq corpus/analyzed/index 路径）支持部署根绝对路径 env/配置覆盖；pack 产物不依赖仓库树存在（对照 MANIFEST 记录的 symlink 部署缺陷逐项关闭）。
- [x] Add: `bin/` 同名 launcher 进产物：`kq`（index.ts + 查询脚本入口）、`client.mjs`（pipeline client）、ingest cli、`nop-cli` 调用链（复用 `deploy/nop-cli-launcher.tpl`/`install-nop-cli.mjs` 渲染）；`kms` 为唯一控制面。产物内不保留 `kqs-ctl`、`bin/pdf-pipeline`、`bin/knowledge-query`。
- [x] Proof: `pack-dist-drill` 全绿（结构断言：bin launcher 清单、无 node_modules 拷贝、lockfile sha256 provenance、无仓库树依赖探测）；受影响包套件不回归（ingest-test、search-test）。

Exit Criteria:

- [x] `pnpm pack:dist`（workspace 根）一键产出自包含部署物；产物在脱离仓库树的临时目录可启动
- [x] 相关 owner doc 更新（project-context.md 的 pack:dist 命令；MANIFEST 模板如随产物生成）
- [x] `docs/logs/` updated — 打包结构决策记一条（与 Phase 3 切换可合并）

## Phase 2 — 部署 drill（安装→start→CLI→stop 全链）

Targets: 新增 `packages/kms-app/tests/deploy.drill.test.mjs`、（如需修补）`bin/kms`、`packages/kms-app/cli.mjs`
Skill: none

- [x] Add: deploy.drill——临时目录解包/安装产物 → `bin/kms serve start --confirm`（随机高位端口、临时数据根、测试 token）→ `/health` 200 + 401/200 边界 + 一条 canonical 查询/摄取 → 本地 CLI（不启服）→ `stop` → 端口/锁释放复验。全链不触生产数据与现网端口。
- [x] Proof: `deploy-drill` 全绿；app-contract-test、cli-drill 回归绿。

Exit Criteria:

- [x] 部署物在干净环境可单命令拉起并完成核心操作（成功与失败路径）
- [x] No owner-doc update required（drill 属测试面）
- [x] `docs/logs/` updated — 无独立条目需要（并入 Phase 3 汇总），如无则明确记 No log entry required

## Phase 3 — 生产切换：替换 ~/nop-dist/nop-app-kms + 数据迁移 + 旧服务下线 + LAN 实测

Targets: `~/nop-dist/nop-app-kms/`（生产部署目录）、`~/nop-dist/.backup-<date>/`、`bin/kms`、docs/logs、runbook
Skill: none

- [x] Decision: 数据盘点与备份先行（lesson 11 corollary）——记录 `index-data/`、`pipeline-data/` 现状（大小/文件数/存量任务数）到 `docs/logs/` 切换条目；`~/nop-dist/.backup-<date>/` 完整备份旧部署副本（含 index-data）与两处运行时数据。
- [x] Add: 数据迁移：`pipeline-data/` → 部署物数据根 `doc-data/`（保留任务库/lock 语义，存量任务可查——以一条 canonical `NopKmsIngestApi__findJobs` 查到切换前任务为证）；`index-data/` 从旧部署副本迁入新部署物（canonical 查询命中既有索引内容为证）。
- [x] Add: 切换序列：停旧 8120（bin/knowledge-query stop 或 SIGTERM pid 72006）→ 停旧 8130 ingest（SIGTERM pid 67696，旧服务无 stop 实现）→ 备份并替换 `~/nop-dist/nop-app-kms/` 为 pack 产物 → 注入 `KMS_TOKEN` → `bin/kms serve start --confirm` → `/health` 200 → 移除旧 wrapper（`bin/pdf-pipeline`、`bin/knowledge-query`）→ 8120 不再拉起（退役）。MANIFEST.md 重写为单应用形态。
- [x] Proof: LAN 实测记录（真实 curl 输出入 `docs/logs/`）：`http://<lan-ip>:8130/health` 200；无 token canonical 请求 401；带 token `NopKmsSearchApi__*` 查询 200 命中迁移索引；带 token `NopKmsIngestApi__upload`+`waitJob` 摄取成功；`bin/kms stop` 干净停止后再 start 恢复。回滚路径实测可行（backup 目录完整存在）。
- [x] Proof: 切换后仓内六键回归绿（代码未变则记录复跑结论即可）。

Exit Criteria:

- [x] 单应用唯一端口 8130 承载全部 canonical 能力；8120/旧双服务下线；数据迁移保留（存量任务与索引可查）
- [x] 相关 owner doc 更新（runbook、public-tool-locations.md、api-response-conventions.md 归属、project-context.md）
- [x] docs/logs/` updated — 切换条目（含盘点数据、备份路径、LAN 实测证据、回滚路径） — coordinator 已落 docs/logs/2026/12-27.md（打包裁定/部署 drill/切换聚合条目，含盘点、备份路径、LAN 证据、回滚路径与 record-note 结论）

## Phase 4 — 文档全量更新 + 收尾核验

Targets: `docs/context/public-tool-locations.md`、`docs/handbook/pdf-pipeline-operations.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`、`docs/context/project-context.md`、`docs/context/codebase-map.md`、`docs/architecture/README.md`（如涉及）、`docs/issues/`（如 ISS 需增补）
Skill: none

- [x] Add: 文档全量与切换后现实一致：工具位置（新 bin/ 布局、旧 wrapper 移除）、runbook（单应用控制面、数据迁移步骤、回滚步骤）、api-response-conventions.md 归属（canonical 面唯一 + 部署物指向）、project-context 运行命令、codebase-map。仓内与文档中不再有指向 8120/旧 wrapper 的活引用。
- [x] Proof: `docs-check` 全绿；`grep -r "8120"` 于 docs/ 仅剩历史性/退役声明。

Exit Criteria:

- [x] 文档与现实零漂移
- [x] owner docs 已更新（本 Phase 即其载体）
- [x] docs/logs/` updated — 交付汇总条目（含 record-note 评估结论） — coordinator 已落 docs/logs/2026/12-27.md（打包裁定/部署 drill/切换聚合条目，含盘点、备份路径、LAN 证据、回滚路径与 record-note 结论）

## Execution

- Executor: wi3-executor

## Execution Notes (executor, worktree accc62b + Phase 1/2 deltas)

- Phase 1 依赖解析：按包 staging（packages/kms-app、kms-ingest、kms-search、tools/ingest-pipeline 各自 package.json + pnpm-lock.yaml 原样进产物），`pnpm install --prod --frozen-lockfile --ignore-scripts` 在 staging 目录内执行（仅 kms-search 与 tools/ingest-pipeline 两个有依赖的包）——不触碰 workspace 共享 lockfile（WI1 裁定不回退），无 re-resolution。产物布局 `<dist>/bin/` + `<dist>/kms-app/`（app 树保持 workspace 相对形状，包内 `../../` 解析自然落在 `<dist>/kms-app`）。
- bin/kms 升级为双布局解析：deployed 形态解析 `<dist>/kms-app` 为 WORKSPACE_ROOT，workspace 形态不变；`KMS_WORKSPACE_ROOT` 显式覆盖；deployed 形态加载 `<dist>/env.kms`（仅写入未设置的 env，真实环境优先）。ingest 数据根默认值随方案 B 更名 `pipeline-data` → `doc-data`（config.default.json + bin/kms 默认一致，bin/kms 与 server 现在解析同一个根）。
- 产物 bin launcher 清单：`kms`（唯一控制面）、`kq`（index → packages/kms-search/index.ts；search → 转发 bin/kms search）、`client.mjs`、`ingest-pipeline`、`nop-cli`（由 deploy/nop-cli-launcher.tpl 渲染）。triage 结论：`ablation-bench` / `capacity-bench` / `ingest-state-machine-chain` 为仓内 bench/内部工具（旧部署物也未暴露），不进产品；产品内不保留 kqs-ctl / bin/pdf-pipeline / bin/knowledge-query。
- Adjudication（reviewer note b）：`tools/ingest-pipeline` 整体进产物（cli/batch/query、src/lib/prompts、config.batch.yaml、prod deps pnpm 安装）；`tools/ingest-pipeline/vendor/`（MinerU python venv，机器级 ~1.6G）不 stage——seam 为 `MINERU_CLI` env（config 默认相对 pipeline 项目根），逐项记录在产物 MANIFEST.md "Adjudications"。
- Phase 1/2 顺带修复（drill 暴露的真实缺陷，属打包/入口结构工作，不改 canonical 契约）：(1) unified app 未 `ingestRuntime.start()`——提交后 job 永远 queued，已补 start/close 对称；(2) 五个入口（bin/kms、kms-app server/cli、kms-search src/cli.ts isEntrypoint、ingest-pipeline cli、kms-ingest server/client）的 main-guard 均用原始 URL/路径比较，在 symlink 路径分量（/tmp→/private/tmp）下静默跳过 main——统一改 realpath 比较；(3) unified app 的 ingest config 现在透传 `PDF_PIPELINE_INGEST_CLI` env（deploy drill 注入 fake-ingest fixture 的通道）。


## Draft Review Record

- dispatch review #review-r1-m2-wi3-deploy-swap-plan-iter1-01-2c8ab4f7 to wi3-draft-review

- 2026-12-27：iteration 1，共识 accepted #review-r1-m2-wi3-deploy-swap-plan-iter1-01-2c8ab4f7
    - 独立复核（worktree accc62b）：baseline 与实际一致——kms-app package.json 无 dependencies、server.mjs/cli.mjs 以相对路径跨包 import（含 .ts，Node 25 type-stripping）、bin/kms WORKSPACE_ROOT 解析、kms-search pack-dist.mjs 既有 provenance 机制、~/nop-dist 双 wrapper 与 symlink 部署缺陷、8120/8130 现网进程均核实。
    - 非阻塞注意项：(1) Phase 1 产物结构 `<dist>/kms-app/` 与现 bin/kms 的 `WORKSPACE_ROOT/packages/kms-app/...` 路径解析不兼容，Phase 2 已列"如需修补 bin/kms"——建议 Phase 1 末尾明确该修补归属，pack-dist-drill 的布局断言与之一致；(2) Phase 1 产物清单未显式列出 `tools/ingest-pipeline`（自有 dependencies/prompts/config.batch.yaml，worker cwd=REPO_ROOT 依赖其存在），"真正自包含"需把它及其 prod 依赖纳入产物结构或显式裁定排除；(3) pipeline-data 实际默认根是 `packages/kms-ingest/pipeline-data/`（bin/kms INGEST_DEFAULT_ROOT），且当前尚不存在（首启才创建）——Phase 3 盘点措辞按实际路径与"可能为空"表述；(4) cli.drill 已有 fake-ingest fixture 先例，deploy drill 的 canonical 摄取可复用同法，避免对 MinerU/模型端点的真实依赖。

## Verification

- pass pack-dist-drill lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass deploy-drill lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass app-contract-test lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass cli-drill lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass ingest-test lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass search-test lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- pass docs-check lead-20261227-0712 exit=0 payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561
- Coordinator 复跑 2026-12-27 07:12+08:00（worktree 根，executor 七键全绿后独立复跑）：pack-dist-drill 1/1；deploy-drill 1/1；app-contract-test 11/11；cli-drill 1/1；ingest-test 531/531；search-test 789/0/11skip；docs-check exit 0。LAN/生产切换 Proof 由 executor 实测并全文移交（见 docs/logs/2026/12-27.md 切换聚合条目）：/health 200、401/200 边界、迁移索引命中、真实摄取 S0–S5 succeeded、stop 三证后 start 恢复、8120 零监听。
- payload c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561 base=accc62b2d464a99105083cd5c8dbe3ddfd5f70c0 paths=["bin/kms","docs/architecture/api-response-conventions.md","docs/context/codebase-map.md","docs/context/project-context.md","docs/context/public-tool-locations.md","docs/handbook/local-model-deployment.md","docs/handbook/pdf-pipeline-operations.md","docs/logs/2026/12-27.md","docs/plans/kms-unified-app/2026-12-27-0800-m2-wi3-deploy-swap-plan.md","package.json","packages/kms-app/cli.mjs","packages/kms-app/scripts/pack-dist-drill.test.mjs","packages/kms-app/scripts/pack-dist.mjs","packages/kms-app/server.mjs","packages/kms-app/tests/deploy.drill.test.mjs","packages/kms-ingest/client.mjs","packages/kms-ingest/config.default.json","packages/kms-ingest/server.mjs","packages/kms-ingest/tests/config.test.mjs","packages/kms-search/src/cli.ts","tools/ingest-pipeline/cli.mjs"]

## Closure

- dispatch audit #audit-r1-m2-wi3-deploy-swap-plan-round1-01-9d3e71b5 to wi3-closure-audit
- accepted #audit-r1-m2-wi3-deploy-swap-plan-round1-01-9d3e71b5: independent closure audit passed — all 21 changed/new files whole-file serve WI3 scope; auditor's own pack-dist-drill+deploy-drill exit 0 (real pack, no node_modules copy, lockfile sha256 provenance, install→start→canonical query+ingest→CLI→stop with port/lock release), check:docs and kms-search typecheck exit 0; live production verified (/health 200 kms-app, unauthenticated canonical search 401, port 8120 zero listeners, bin/ = client.mjs ingest-pipeline kms kq nop-cli only, MANIFEST single-app with rollback pointer + Adjudications, env.kms mode 600 with token absent from the entire repo); backup integrity live-verified (backup 5768-file index-data matches migrated copy; pipeline-data-repo backup present) — rollback path real payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561 ownership=whole-files
    payload=c2c57379fe9576ae13a10c30132e79608c131a64702996dab9312a0eee69a561 ownership=whole-files
    fix triage confirmed in code: ingestRuntime.start()/stop() symmetric (server.mjs:155/309); realpath main-guards in bin/kms, kms-app server+cli, kms-ingest server+client, kms-search src/cli.ts isEntrypoint, tools/ingest-pipeline cli; PDF_PIPELINE_INGEST_CLI passed into loadConfig env; doc-data rename consistent between bin/kms INGEST_DEFAULT_ROOT and config.default.json storage.dataRoot (non-blocking: two stale help strings still mention "pipeline-data" defaults — packages/kms-app/server.mjs:44, packages/kms-ingest/server.mjs:52 — cosmetic only, resolution is doc-data)

## Deferred But Adjudicated
