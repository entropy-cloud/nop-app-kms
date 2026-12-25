---
status: active
mission: requirements-traceability
work-item: M1-WI1
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-0950-wi1-requirement-logical-key-plan M1-WI1 需求逻辑键与版本解析（T1）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M1-WI1（deps: none）
> Related: `docs/design/requirements-traceability-design.md` §2.2（T1 唯一增量契约权威）、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- 知识对象层：`tools/knowledge-query/src/knowledge-objects.ts`（`KnowledgeObject`/`KnowledgeObjectInput` 信封、`canonicalIdentity`@174、`ko_<32hex>` 内容寻址、`addLink`/`addAnchor`）；表结构在 `tools/knowledge-query/src/tables.ts`（`knowledge_objects` 无 `logical_key` 列）。信封无 `logicalKey` 字段。
- 追溯层：`tools/knowledge-query/src/traceability.ts`（`traceabilityChain`/`traceabilityGaps` 遍历每一个 `type=requirement` 对象，逐对象一行）；`tools/knowledge-query/src/http.ts`（`KnowledgeQueryApi__traceability` 只接受 `requirementId`，`traceabilityGapsData`@3892，`/v1/traceability/requirement/{id}` 适配器）；`tools/knowledge-query/src/openapi.ts`（`buildOpenApiDocument`/`traceabilityToolSchemas` 是 MCP schema 单一来源）；`tools/knowledge-query/src/mcp.ts`（`traceability_requirement` 等）。
- 摄取层：`tools/knowledge-query/src/producers.ts`（需求 Markdown → `requirement` 对象，全部 `draft`，无 anchors/links）；`tools/knowledge-query/src/ingest-lifecycle.ts` 批处理 envelope 已有 `skipped` 报告通道。
- 测试基线：`tests/knowledge-objects.test.ts`、`tests/store.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/producers.test.ts`、`tests/ingest-lifecycle.test.ts`、`tests/mcp.test.ts`、`tests/http.test.ts`、`tests/v1.test.ts` 均绿；`pnpm -C tools/knowledge-query run typecheck` 绿（工作区 worktree `requirements-traceability`，HEAD `36d018e`，clean）。
- 缺口：无跨版本需求逻辑键；`traceabilityGaps`/报告无法按逻辑键聚合行集；`requirementKey` 查询不存在（设计 §1.4 T1 行）。

## Goals

- 按 `docs/design/requirements-traceability-design.md` §2.2 T1 契约落地：`logicalKey` 元数据（语法校验、不可变写入、`attachLogicalKey`）、`<doc>.requirement.json` sidecar 声明、`supersedes` 版本链写入、唯一版本解析器、`requirementKey` 查询（canonical + `/v1/traceability/requirement` + 派生 MCP `traceability_requirement` schema）、`versionState` 封闭集、gaps/报告按 key 行集与 `conflicts[]`/`unresolvedKeys[]`、错误码登记。
- 同一变更更新三个 owner 文档：`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`，`npm run check:docs` 通过。
- 回归防护：既有基线行为（无 key 需求逐对象行集、`requirementId` 查询、幂等摄入、sidecar 缺省、gaps 封闭集）不回退。

## Non-Goals

- T2–T8（测试归一化、确认、依赖/影响分析、引用连接、验收声明、链腿证据、`vfs:` 锚点语义）均不在本计划。
- 不扩展 `parseFrontmatter`、不从 Markdown 正文推断 `logicalKey`；无 key 需求继续以 `requirementId` 查询。
- `vfs:<path>#<section>` 路径回退引用只作证据/锚点或来源标记，不接受为 `requirementKey` 输入（`requirementKey=vfs:...` 按解析器无候选处理，不写入 `logicalKey`）。
- 不给 AI 查询面增加任何确认/写入入口；不新建存储、索引或查询 CLI。
- 既有 `/v1/traceability/requirement/{id}` 适配器保持冻结（只接受 `requirementId`）。

## Task Route

- Type: `app-layer design change`（owner 文档 + 代码 + 线协议登记同变更）
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §2.2）
- Skill Selection Basis: none apply（TypeScript 实现与单测；git 操作按仓库纪律在 worktree 内）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；SQLite 经 `node:sqlite`；无外部服务/LLM。测试临时 DB 落 `_tmp/`（gitignored）。
- 无数据迁移（fresh tables + `CREATE TABLE IF NOT EXISTS` 约定；新列/索引对既有库以幂等 DDL 落地，既有行 `logical_key=null`）。
- Verification key bindings（命令来自 `docs/context/project-context.md`）：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/knowledge-objects.test.ts tools/knowledge-query/tests/store.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/ingest-lifecycle.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/v1.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/governance-report.test.ts`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`
  - 收尾回归（不单列 key，归入 `test` 证据前运行）→ `pnpm -C tools/knowledge-query test`

## Phase 1 — 存储层：logicalKey 字段、不可变写入与 attachLogicalKey

Targets: `tools/knowledge-query/src/knowledge-objects.ts`、`tools/knowledge-query/src/tables.ts`、`tools/knowledge-query/src/knowledge-store.ts`（或 `store.ts` 中对象持久化路径）、`tools/knowledge-query/tests/knowledge-objects.test.ts`、`tools/knowledge-query/tests/store.test.ts`
Skill: none

- [x] Add：`KnowledgeObjectInput`/`KnowledgeObject` 增加可选 `logicalKey: string`。语法：在第一个 `:` 切分 `<authority>:<key>`；`authority` 匹配 `^[a-z0-9][a-z0-9._-]{0,63}$`；`key` 非空、长度 ≤ 256、不含空白或控制字符。不满足时 `put()` 与 `attachLogicalKey` 均抛错，错误 detail 含 `field: "logicalKey"` 与 `code: "logical-key-invalid"`。
  - detail 同时指明语法要求文本（authority/key 规则），满足设计 §2.2(1)。
- [x] Add：`tables.ts` 增加 `logical_key` 列与 `(type, logical_key)` 索引（幂等 DDL；不进入 `canonicalIdentity`、不改变 `ko_` id 派生；未提供时写 `null`）。
- [x] Add：`put()` 命中已存在 id 的 key 规则：输入未提供或相同 → 幂等；已存 `null` 且输入提供 → 一次性附加；已存非空且不同 → 拒绝，detail `logical-key-immutable`。绝不静默替换。
- [x] Add：访问器 `attachLogicalKey(id, logicalKey): { logicalKey: string; created: boolean }` — 仅允许已有 key 为 `null` 时设置一次；相同 key 再附加为 no-op（`created: false`）；已有不同 key 或非法格式抛错拒绝。
- [x] Proof：单测覆盖——合法/非法语法各形态（authority 大写拒绝、key 空白拒绝、超长拒绝）；幂等重写不改 key；null→key 附加；key 冲突拒绝；`attachLogicalKey` 三分支；`ko_` id 与既有内容身份不受 `logicalKey` 影响（同内容不同 key → 同 id）；既有 knowledge-objects/store 测试全绿。
- [x] Proof：`node --test tools/knowledge-query/tests/knowledge-objects.test.ts tools/knowledge-query/tests/store.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] `logicalKey` 按契约持久化、不可变、不参与内容身份；错误携带 `field`/`code`。
- [x] 既有幂等摄入与对象生命周期行为回归通过。

## Phase 2 — 需求适配器：requirement sidecar 声明与 supersedes 链

Targets: `tools/knowledge-query/src/producers.ts`、`tools/knowledge-query/src/ingest-lifecycle.ts`、`tools/knowledge-query/tests/producers.test.ts`、`tools/knowledge-query/tests/ingest-lifecycle.test.ts`
Skill: none

- [x] Add：需求适配器读取与需求文档同目录的 `<doc-filename-without-ext>.requirement.json` sidecar（仅剥离最后一个扩展名），内容 `{"logicalKey":"<authority>:<key>"}`，只允许该键；不扩展 `parseFrontmatter`、不从正文推断。
- [x] Add：sidecar 缺省 → 写入 `logicalKey = null`；sidecar 不可读/非法 JSON/键集不符/语法非法/与已存不可变 key 冲突 → 跳过该文档（不写任何对象），在 `ingest-lifecycle` envelope `skipped` 记录 `{source: "requirement", path, reason: "invalid-logical-key-sidecar" | "invalid-logical-key" | "logical-key-immutable"}`，同批其余文档继续。
- [x] Add：对成功 `put` 的新需求对象，若其 `logicalKey` 非空且 store 中存在该 key 的唯一 accepted 顶点、且新对象 ko id ≠ 顶点 → `addLink(newId, {type: "supersedes", to: headId})`；无唯一 accepted 顶点不写；同内容重复摄入命中同一 `ko_` 不写额外链接。
- [x] Fix：回归断言——带 sidecar key 的需求对象仍写为 `draft`（适配器不得自动 accepted）；只有 draft 版本时 `requirementKey` 查询返回 `no-accepted-version`（见 Phase 3 测试）。
- [x] Proof：单测覆盖——sidecar 三态（缺省/合法/各类非法）；skipped reason 各形态且批处理继续；supersedes 写入与不写入分支；幂等重摄入无重复链接。
- [x] Proof：`node --test tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/ingest-lifecycle.test.ts` exit=0。

Exit Criteria:

- [x] sidecar 声明路径为唯一 key 来源；非法 sidecar 走既有 skipped 通道且不阻塞同批。
- [x] `supersedes` 链仅在唯一 accepted 顶点时写入。

## Phase 3 — 版本解析器与 requirementKey 查询面

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/src/mcp.ts`、`tools/knowledge-query/src/api-catalog.ts`、`tools/knowledge-query/tests/traceability.test.ts`、`tools/knowledge-query/tests/traceability-api.test.ts`、`tools/knowledge-query/tests/http.test.ts`、`tools/knowledge-query/tests/v1.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`
Skill: none

- [x] Add：唯一版本解析器（查询与报告共用）——候选集 = `type=requirement ∧ status=accepted ∧ 同 logicalKey`；偏序取候选集内已解析 `supersedes` 链传递闭包；无环且恰一个顶点 → 选中；有环（`reason: "supersedes-cycle"`）或顶点数 ≠ 1（`reason: "multiple-accepted-vertices"`）→ `logical-key-conflict`（全部候选归入冲突，不按 capturedAt/哈希择一）；候选集空 → 有非 accepted 版本返回 `no-accepted-version`，否则 `not-found`。
- [x] Add：`KnowledgeQueryApi__traceability` 接受且只接受 `requirementId` 或 `requirementKey` 之一（同时存在/都缺失 → `nop.err.kq.search.invalid-parameter`，`errors.field: "requirementId/requirementKey"`）；解析成功回显 `requirementKey` 并返回所选版本 `requirementId`；无候选 → `nop.err.kq.doc.not-found`（有非 accepted 记录附 `errors.state: "no-accepted-version"`）；冲突 → 新错误码 `nop.err.kq.traceability.ambiguous-key`，`errors.candidates[]`（UTF-8 排序）与 `errors.reason`。
- [x] Add：`/v1/traceability/requirement` GET 查询路径（query 参数 `requirementId?`/`requirementKey?` 恰好一个）；冲突映射 HTTP 409，参数错误 400，未知/无 accepted 404。既有 `/v1/traceability/requirement/{id}` 冻结不动。
- [x] Add：`KnowledgeQueryApi__traceability` 与 MCP `traceability_requirement` 输入 schema 从该 OpenAPI 路径参数经 `buildOpenApiDocument`/`traceabilityToolSchemas` 派生，不手写平行 schema；`api-catalog.ts` 与 `USAGE` 登记。
- [x] Add：traceability 响应增加 `requirementKey?` 与 `versionState ∈ current | historical | unaccepted | conflict | unversioned`，按对象穷尽映射（无 key → `unversioned`；本对象属冲突候选集 → `conflict`；唯一无环 accepted 顶点 → `current`；有 key 且 accepted/superseded 非 current/conflict → `historical`；其余 → `unaccepted`）。
- [x] Proof：测试——`requirementKey=vfs:<path>#<section>` 输入不接受为逻辑键（无候选 → `not-found`，不写入 `logicalKey`）；只有 draft 版本时 → `no-accepted-version`。
- [x] Add：错误码与 `errors.field`/`errors.candidates[]`/`errors.reason`/`errors.state` 登记到 `docs/architecture/api-response-conventions.md`。
- [x] Proof：单测覆盖——三态解析（current/conflict 两 reason/no-accepted-version/not-found）、参数互斥校验、`versionState` 五值穷尽、`/v1` 状态码映射、MCP schema 从 OpenAPI 派生（快照/结构断言）。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/v1.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0。

Exit Criteria:

- [x] `requirementKey` 查询三面（canonical / `/v1` / MCP）可用且 schema 单一来源。
- [x] 冲突、无 accepted、未知均显式报错，不猜测草稿。

## Phase 4 — gaps/报告按 key 行集与 owner 文档同变更更新

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/src/http.ts`（`traceabilityGapsData`）、`tools/knowledge-query/src/governance-report.ts`、`tools/knowledge-query/tests/traceability.test.ts`、`tools/knowledge-query/tests/governance-report.test.ts`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：`traceabilityGaps` 行集——有 key 且可唯一解析 accepted 顶点的组取该顶点一行；无 `logicalKey` 的 requirement 对象保留逐对象一行；非 current 的 accepted 历史版本不进入行集。
- [x] Add：`requirements[]` 行字段恰为 `{ requirementId, requirementKey?, versionState, coverage{implemented,verified}, gaps[], fingerprintState, reviewState, confirmationState }`（本 WI 先落地 `reviewState`/`confirmationState` 为诚实缺省值 `"unconfirmed"` 并在 owner 文档标注 T3 接管；不携带完整 confirmation 对象）。
- [x] Add：`TraceabilityGapsBean` 顶层 `conflicts: [{ logicalKey, candidateIds[], reason }]`（按 logicalKey UTF-8 排序）与 `unresolvedKeys: [{ logicalKey, state: "no-accepted-version", objectIds[] }]`；`total = requirements.length`；`kinds` 不变；无 `keyConflicts` 字段。`TraceabilityChainBean` 不加 `keyConflicts`。
- [x] Add：治理报告（`governance-state`）body 增加 `conflicts[]`/`unresolvedKeys[]`，`requirements[]` 每行 `{ requirementId, requirementKey?, versionState, coverage{implemented,verified}, gapCount, fingerprintState, reviewState, confirmationState }`；覆盖度与 summary 只按行集计算。
- [x] Fix：`docs/design/nop-platform-knowledge-governance-design.md`（对象信封/`logicalKey` 元数据与 sidecar/supersedes/versionState）、`docs/architecture/knowledge-query.md`（`requirementKey` 查询契约、gaps 行集与响应字段、`/v1/traceability/requirement`）、`docs/architecture/api-response-conventions.md`（新错误码与 errors 字段）——current-tense，与实现同变更。
- [x] Proof：单测覆盖——混合 key/无 key 组的行集聚合；冲突组不择一且进 `conflicts[]`；`unresolvedKeys`；历史版本排除；治理报告行形状与 summary 口径。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/governance-report.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] 行集按 key 聚合、冲突与未解析 key 显式可见，缺口封闭集不变。
- [x] 三个 owner 文档与实现同变更更新，doc 门禁通过。

## Execution

- Executor: wi1-executor

## Draft Review Record

- dispatch review #review-20261225-wi1-requirement-logical-key-1-a3f81c2d to wi1-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi1-requirement-logical-key-1-a3f81c2d
  - 审查意见：基线锚点与目标文件全部核实；无阻塞项。非阻塞建议已并入计划（detail 语法要求文本、draft 不自动 accepted 回归断言、`vfs:` 回退 ref 非 goal 及测试）。

## Verification

- payload b08b5d4912a8f25050d0f19119a5cfc547f06191dc5cf4fa6cb0771055824b94 base=36d018ea9ea62e360a59e188b877db9cdbe1c138 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-0950-wi1-requirement-logical-key-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/governance-report.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/knowledge-store.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/producers.ts","tools/knowledge-query/src/tables.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/fixtures/conformance-cases.yaml","tools/knowledge-query/tests/governance-report.test.ts","tools/knowledge-query/tests/knowledge-objects.test.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/producers.test.ts","tools/knowledge-query/tests/rpc.test.ts","tools/knowledge-query/tests/store.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/traceability.test.ts"]
- pass test 20261225-wi1-exec exit=0 payload=b08b5d4912a8f25050d0f19119a5cfc547f06191dc5cf4fa6cb0771055824b94
- pass typecheck 20261225-wi1-exec exit=0 payload=b08b5d4912a8f25050d0f19119a5cfc547f06191dc5cf4fa6cb0771055824b94
- pass doc-hygiene 20261225-wi1-exec exit=0 payload=b08b5d4912a8f25050d0f19119a5cfc547f06191dc5cf4fa6cb0771055824b94

## Closure

- dispatch audit #audit-20261225-wi1-requirement-logical-key-1-7c41a9e2 to wi1-closure-auditor
- accepted #audit-20261225-wi1-requirement-logical-key-1-7c41a9e2 audit pass: diff matches payload exactly (25 paths, whole-file, nothing else dirty), implementation faithful to design §2.2 T1 clauses 1-7, owner docs updated in same change, verification rerun green (scoped tests 42 pass, full package 788 pass/0 fail, typecheck exit=0, check:docs exit=0), actors independent (wi1-executor ≠ wi1-draft-reviewer ≠ wi1-closure-auditor) payload=b08b5d4912a8f25050d0f19119a5cfc547f06191dc5cf4fa6cb0771055824b94 ownership=whole-files

## Deferred But Adjudicated
