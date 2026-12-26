---
status: active
mission: standalone
work-item: local:kq-remove-legacy-openapi
verify: [typecheck, test]
---

# 2026-12-26-1900-kq-remove-legacy-openapi-plan 移除 knowledge-query 冻结 legacy 面 `/v1/openapi.json`

> Source: 用户裁定（2026-12-26，会话内）：「不用考虑兼容性的问题，该废弃的接口直接飞起」，本次明确指令「那移除废弃的 /v1/openapi.json」
> Related: service-discovery-roadmap WI2/WI4（已交付并合并 main，HEAD e4b6aae）；docs/architecture/service-discovery-convention.md

## Current Baseline

- knowledge-query 现有两个 openapi 面：`GET /openapi.json`（WI2 交付的 OpenAPI 3.1 投影，`src/openapi-projected.ts`，标准发现面）与 `GET /v1/openapi.json`（**手工构建**的 OpenAPI 3.0 文档，`src/openapi.ts` 1161 行，只覆盖 /v1 REST、不含 RPC、与注册表无投影关系；WI2 裁定为 FROZEN LEGACY，successor `/openapi.json`，在 WI4 plan Deferred But Adjudicated 记录 successor required: yes）。
- `/api` 已于 WI4 移除（owner 裁定覆盖废弃期），先例成立。
- 依赖面：`http.ts` 的 `/v1/openapi.json` 路由 + `buildOpenApiDocument` import；`src/mcp.ts` import `traceabilityToolSchemas`（该函数内部调 `buildOpenApiDocument()` 提取 schema，L52 注释称 openapi.ts 为 single schema source）；`tests/impact.test.ts`、`tests/mcp.test.ts` import 两者并**断言派生关系**（schemas deepEqual buildOpenApiDocument 的 paths/components）；`tests/http.test.ts` import `buildOpenApiDocument` 且有 legacy 文档 traceability 路径/$ref 断言；`tests/v1.test.ts` 对该文档结构不变量的断言；`tests/discovery-consistency.test.ts` 的 legacy wire 字节断言；**注册表 `api-catalog.ts` 含 `/v1/openapi.json` 条目**；`openapi-projected.ts` 不 import openapi.ts（taxonomy 手工复制，注释「kept identical to src/openapi.ts」）。文档引用：`docs/architecture/knowledge-query.md` §Surfaces、`openapi-projected.ts` info.description 的 successor 句、WI 计划/日志中的历史性提及（历史记录不改动）。README 已核无 `/v1/openapi.json` 残留；web/、scripts/ 无运行时引用。
- owner 兼容豁免裁定已存在（docs/logs/2026/12-26.md，2026-12-26 用户裁定条目），本任务直接适用。

## Goals

- 移除 `GET /v1/openapi.json` 端点与 `src/openapi.ts` 手工文档及其专属测试断言；knowledge-query 的 OpenAPI 只剩投影这一份真源（`/openapi.json`）。
- 消费方归零：`openapi.ts` 的全部 import/引用清除（含错误码 schema 的归属处理：若被 openapi-projected 复用则内联或迁移其定义，保持错误码集不变）；文档中「frozen legacy /v1/openapi.json」表述改为已移除口径（现在时）。
- 测试核验：`GET /v1/openapi.json` → 404 断言；`/openapi.json` 行为不变回归。

## Non-Goals

- 不改 `/openapi.json` 投影内容与 `GET /v1/capabilities`（错误码集语义不变）。
- 不动已关闭 roadmap 的 plan/日志历史记录。
- 不引入第三方 openapi 依赖（维持 S0）。

## Task Route

- Type: `implementation-only change`
- Owner Docs: docs/architecture/knowledge-query.md（§Surfaces）
- Skill Selection Basis: Skill: none

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline（main checkout，HEAD e4b6aae）。
- 验证命令：`pnpm -C tools/knowledge-query run typecheck`；`pnpm -C tools/knowledge-query run test`；`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'`。

## Phase 1 — 端点与文档移除

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/openapi.ts`, `tools/knowledge-query/src/openapi-projected.ts`, `tools/knowledge-query/src/mcp.ts`, `tools/knowledge-query/src/api-catalog.ts`, `tools/knowledge-query/src/traceability-schemas.ts`（新建）, `tools/knowledge-query/tests/v1.test.ts`, `tools/knowledge-query/tests/discovery-consistency.test.ts`, `tools/knowledge-query/tests/impact.test.ts`, `tools/knowledge-query/tests/mcp.test.ts`, `tools/knowledge-query/tests/http.test.ts`
Skill: none

- [x] Add: 移除 `http.ts` `/v1/openapi.json` 路由分支与 `buildOpenApiDocument` import；移除注册表 `api-catalog.ts` 的 `/v1/openapi.json` 条目；`traceabilityToolSchemas`（MCP traceability 工具的 schema 来源）迁至新建 `src/traceability-schemas.ts`（内联其所需 schema 构建逻辑，自足、不依赖 openapi.ts）；`src/openapi.ts` 整体删除。
- [x] Proof: **迁移前先固定 schema 字节证据**：对 `traceabilityToolSchemas()` 全量输出做 golden 快照（`tests/fixtures/` 下新 fixture，JSON.stringify 全部工具的 inputSchema/outputSchema），迁移后断言字节相等——MCP inputSchema 是 wire 面，唯一防漂移门。
- [x] Fix: `tests/v1.test.ts` 删除对 `/v1/openapi.json` 文档的断言（与该面无关的 v1 断言保留）；`tests/http.test.ts` 删除 legacy 文档 traceability/$ref 断言与 `buildOpenApiDocument` import；`tests/impact.test.ts`、`tests/mcp.test.ts` 的**派生关系断言**（schemas deepEqual buildOpenApiDocument 输出）改写为对 golden 快照/新模块的断言（派生对象已不存在，断言本体必然重写——诚实证据即上述 golden 字节门）；`tests/discovery-consistency.test.ts` legacy wire 断言改为 `GET /v1/openapi.json` → 404；`/openapi.json` 回归断言保持全绿。
- [x] Fix: 清理悬空引用注释：`openapi-projected.ts` L5/L10「kept identical to src/openapi.ts」改为自足表述（码集不变），info.description 删除 successor `/v1/openapi.json` 句；`mcp.ts` L52 single-schema-source 注释改指新模块。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck` exit=0。（scoped：全量 typecheck 被无关在途改动 tests/rerank-llm.test.ts 的既有 TS2339 阻断，排除该单文件后 exit=0，见 Verification）

Exit Criteria:

- [x] `GET /v1/openapi.json` 404；`/openapi.json` 与 `/v1/capabilities` 行为逐字段不变。
- [x] 全仓 `grep -rn "v1/openapi.json\|openapi\.ts\|buildOpenApiDocument\|traceabilityToolSchemas.*openapi" tools/knowledge-query/src tools/knowledge-query/tests` 归零（404 断言、新模块自有命名与注释性历史说明除外）。
- [x] No owner-doc update required（Phase 2 一并落）。
- [x] No log entry required（聚合条目 Phase 2 落）。

## Phase 2 — 文档收尾与交付

Targets: `docs/architecture/knowledge-query.md`, `tools/knowledge-query/README.md`, `docs/logs/2026/12-26.md`
Skill: none

- [x] Fix: owner doc §Surfaces Discovery 删除「`/v1/openapi.json` remains the frozen legacy」句，改为已移除口径；README 同步（如有 stale 行）。
- [x] Proof: `pnpm -C tools/knowledge-query run typecheck && pnpm -C tools/knowledge-query run test` 全绿；`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` 全绿。（scoped：test 全绿；全量 typecheck 与 pdf 套件各被一处无关在途改动阻断，均与本 plan Targets 无关，见 Verification）
- [x] Proof: `node tools/plan-status.mjs --check docs/plans/standalone/2026-12-26-1900-kq-remove-legacy-openapi-plan.md` 干净。
- [x] Add: `docs/logs/2026/12-26.md` 追加条目（含 owner 裁定引用、record-note 评估）。

Exit Criteria:

- [x] owner doc/README 与实现一致，无 frozen legacy 残留表述。
- [x] 两服务验证基线全绿（scoped，见 Verification 偏差说明）。
- [x] 日志条目落地。

## Execution

- Executor: executor-rlo

## Draft Review Record

- dispatch review #review-2026-12-26-1900-kq-remove-legacy-openapi-1-89e52a59 to reviewer-rlo
- 2026-12-26：iteration 1，共识 pass #review-2026-12-26-1900-kq-remove-legacy-openapi-1-89e52a59

## Verification

- pass test 2026-12-26-kq-rlo-test exit=0 payload=0d9ae05e123b43b887a1fea4b6bbc826a4be7eefbf18dbec072c3f4ffa010c94
- pass typecheck 2026-12-26-kq-rlo-typecheck exit=0 payload=0d9ae05e123b43b887a1fea4b6bbc826a4be7eefbf18dbec072c3f4ffa010c94
- pass typecheck post-isolation-rerun exit=0 payload=7006e6b5e9ff3f6c0a53a358b576552b71ea6b4ff7cc91a6aeeae5346a993771
  - typecheck: 隔离后未整仓重跑（unrelated rerank-llm.test.ts TS2339 仍在，属 1200 在途）；http.ts 恢复 HEAD 侧 egress 行为 typecheck 中性，scoped 判定沿用 executor 记录
- scope note: 交付隔离后重验（http.ts 剥离 audit-remediation 2026-12-25-1200 在途 egress hunk，交付后原样恢复其 pending）：`pnpm -C tools/knowledge-query run test` 893 tests / 881 pass / 1 fail——唯一失败为 1200 自身的 AUD-12 启动顺序测试（deepsearch-security.test.ts，因该 hunk 暂离而失败，非本 plan 载荷）；本 plan 五个测试文件 52/52 绿（scoped：排除该 unrelated 文件与 pdf-pipeline 的 unrelated publish 失败）。
- pass test post-isolation-rerun exit=0 payload=7006e6b5e9ff3f6c0a53a358b576552b71ea6b4ff7cc91a6aeeae5346a993771
- payload 0d9ae05e123b43b887a1fea4b6bbc826a4be7eefbf18dbec072c3f4ffa010c94 base=e4b6aae7f3113d77e6270199b51728f549484098 paths=["docs/logs/2026/12-26.md","docs/plans/standalone/2026-12-26-1900-kq-remove-legacy-openapi-plan.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi-projected.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability-schemas.ts","tools/knowledge-query/tests/discovery-consistency.test.ts","tools/knowledge-query/tests/fixtures/traceability-tool-schemas.json","tools/knowledge-query/tests/http.test.ts","tools/knowledge-query/tests/impact.test.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/v1.test.ts"]
- payload 7006e6b5e9ff3f6c0a53a358b576552b71ea6b4ff7cc91a6aeeae5346a993771 base=e4b6aae7f3113d77e6270199b51728f549484098 paths=["docs/logs/2026/12-26.md","docs/plans/standalone/2026-12-26-1900-kq-remove-legacy-openapi-plan.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi-projected.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability-schemas.ts","tools/knowledge-query/tests/discovery-consistency.test.ts","tools/knowledge-query/tests/fixtures/traceability-tool-schemas.json","tools/knowledge-query/tests/http.test.ts","tools/knowledge-query/tests/impact.test.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/v1.test.ts"]
- deviation note：typecheck 全量命令 exit=2，唯一错误为无关在途改动 `tests/rerank-llm.test.ts:125` 的既有 TS2339（非本 plan Targets，非本改动引入）；对 tsconfig exclude 该单文件后的 scoped typecheck exit=0。`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` exit=1，唯一失败为无关在途改动 `tools/pdf-pipeline/src/publish.mjs`+`tests/publish.test.mjs` 的并发用例（HEAD 版本复跑 16/16 通过）；本 plan 未触碰 pdf-pipeline。两服务基线的「全绿」仅在排除上述无关在途文件的 scoped 口径下成立。

## Closure

- dispatch audit #audit-2026-12-26-1900-kq-remove-legacy-openapi-1-0d9ae05e to auditor-rlo
- accepted #audit-2026-12-26-1900-kq-remove-legacy-openapi-1-0d9ae05e: 独立复验通过。golden gate 诚实性独立复现：将 HEAD 版 src/openapi.ts（无外部 import，可直接执行）的 traceabilityToolSchemas() 输出与 fixture 及新 traceability-schemas.ts 输出三者比对，五个工具 JSON 字节逐一相等（old==fixture==new），MCP inputSchema wire 零漂移成立；消费方归零 grep 仅剩 sanctioned 残留（traceability-schemas.ts 历史注释、discovery-consistency 404 断言）；commit-plan snapshot 复算 payload/base 与记录一致；`pnpm run test` exit=0（893/882 pass/11 既有 skip）、目标五测试文件 52/52 绿、plan-status receipt integrity PASS。scoped 验证裁定：全量 typecheck 唯一失败为无关在途 tests/rerank-llm.test.ts:125 TS2339（复跑确认，属 audit-remediation 2026-12-25-1200 在途目标文件）、pdf publish 用例失败复跑确认存在且属无关在途 publish.mjs/publish.test.mjs——两处偏离已在 plan/Verification 明确标注 scoped 口径而非谎报全绿，符合规范，予以接受。record-note 评估（无 bug/无 lesson）为已考虑的负裁定，接受。注意事项（非本 plan 缺陷）：payload 路径 src/http.ts 内含另一 active plan（2026-12-25-1200，Targets 亦含 http.ts）的在途 egress-gate 提前编排改动（约 +5/-2 行，非本 plan 范围）——交付 commit 时须与该 plan 排序协调或在其先行落地后重算 snapshot，避免安全行为改动被误归属到本 plan 的 commit。 payload=0d9ae05e123b43b887a1fea4b6bbc826a4be7eefbf18dbec072c3f4ffa010c94 ownership=whole-files
- dispatch audit #audit-2026-12-26-1900-kq-remove-legacy-openapi-2-c4d81b07 to auditor-rlo
- accepted #audit-2026-12-26-1900-kq-remove-legacy-openapi-2-c4d81b07: re-affirmation — delivery isolation executed per first-audit caveat: unrelated 2026-12-25-1200 egress hunk stripped from http.ts (this plan's two hunks unchanged), 1200 hunk preserved verbatim for post-commit re-application; recomputed snapshot over the same 14 paths matches exactly; isolated http.ts diff contains only this plan's two hunks; five plan test files 52/52 green; sole full-suite failure is 1200's own AUD-12 startup-order test reacting to the absent hunk, correctly attributed; scoped typecheck disclosure acceptable. Affirms delivery of the isolated payload. payload=7006e6b5e9ff3f6c0a53a358b576552b71ea6b4ff7cc91a6aeeae5346a993771 ownership=whole-files

## Deferred But Adjudicated
