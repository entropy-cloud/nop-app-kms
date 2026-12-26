# KMS Unified App Roadmap

> Requirement: `docs/requirements/2026-12-26-kms-unified-app.md`（单一 pnpm 多模块应用；用户 2026-12-26 四项决策：仓库重组 packages/、对外 API 全部 Nop 规范 `/r/{BizObj}__{method}`、统一 token、重构即切换 nop-dist）。
> Status: completed（2026-12-27，全部工作项交付：WI1 fe2582b / WI2 accc62b / WI3 b1f09dc）。One work item = one plan; a work item is never spread across multiple plans.

## Milestone M1 — Workspace Restructure

- [x] M1-WI1 (plan: 2026-12-27-2130-m1-wi1-workspace-plan): 仓库重组为 pnpm workspace——根 `pnpm-workspace.yaml`，`packages/kms-ingest` → `packages/kms-ingest`、`packages/kms-search` → `packages/kms-search`、新增 `packages/kms-app`（入口骨架，暂不接管对外端口；命名方案 B，用户裁定）；全仓文档/脚本/测试路径引用更新；各 package 现有测试套件与关键 check 门禁全绿。**不做**行为/契约变化。

## Milestone M2 — Unified App Surface

- [x] M2-WI2 (plan: 2026-12-26-2240-m2-wi2-unified-app-plan): 统一入口应用——单进程唯一端口挂载两 package；统一 token authGate；全量 canonical 化、零兼容（用户裁定：legacy REST 路由直接删除、不保留旧名别名）——ingest 端点重建模 `NopKmsIngestApi__*`、search 面更名 `NopKmsSearchApi__*` 并删 `/v1/*` legacy 路由；合并 `openapi.json`；**本地 CLI 一等公民**（`kms <command>` 直接调核心函数，不启动服务器即可提交文档/检索/建索引；bin launcher 交付）；kqs-ctl 退役、单一 `bin/kms` 控制脚本——实现 `stop`（修复 `docs/issues/ISS-0001-pdf-pipeline-stop-not-implemented.md`：现 server.mjs 无 stop 命令，wrapper stop 落空）。
- [x] M2-WI3 (plan: 2026-12-27-0800-m2-wi3-deploy-swap-plan): workspace `pnpm pack:dist` 部署物 + nop-dist 切换——自包含 pack、运行时数据（`index-data/`、`pipeline-data/`）迁移保留、**CLI 入口全保留**（bin/ 同名 launcher：kq index/查询脚本、pipeline client、ingest cli、nop-cli 调用链；需求 §In Scope）、旧双服务与 8120 下线、LAN 实测、文档全量更新（`public-tool-locations.md`、runbook、`api-response-conventions.md` 归属）。

## Dependency Notes

- WI2 依赖 WI1（package 结构先行）；WI3 依赖 WI2（单应用面先行）。
- 遗留服务现状（切换后）：单应用唯一 8130（~/nop-dist/nop-app-kms，bin/kms 控制）；8120 与旧双服务已于 WI3 切换下线（备份 ~/nop-dist/.backup-2026-12-27/）。

## Deep Audit Record

- accepted #audit-r1-m2-wi2-unified-app-plan-round1-01-5e9c04d2 findings=none: M2-WI2 closure audit pass——107 payload 路径全文件归属、canonical/零兼容/合并 openapi/CLI/真 stop 逐条对照代码核验、六键绿（commit accc62b）。
- accepted #audit-r1-m2-wi3-deploy-swap-plan-round1-01-9d3e71b5 findings=none: M2-WI3 closure audit pass——21 路径归属、drill 断言真实、生产现场实测（8130 单应用 200/401、8120 零监听、备份完整、token 不入仓）、七键绿（commit b1f09dc）。

## Lessons

- 部署面 swap 前必须盘点运行时数据（lesson 11 corollary）；WI3 的迁移步骤需显式包含。
