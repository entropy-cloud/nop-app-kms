---
status: active
mission: requirements-traceability
work-item: M3-WI7
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1330-wi7-derived-knowledge-refs-plan M3-WI7 derived-knowledge 精确引用连接（T5）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M3-WI7（deps: WI1 ✅ 已交付）
> Related: `docs/design/requirements-traceability-design.md` §6.1（T5 契约权威）、`docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `tools/knowledge-query/src/ingest-knowledge-report.ts` 产出的 `derived-knowledge` 对象不带 links/anchors；`provenance.sourcePath=knowledge-report:<domain>`；四通道 `checks/facts/signals/judgments` 与 `epistemic` 原样保存（WI8 交付基线）。
- T1 版本解析器 `resolveRequirementVersion` 已交付（`requirement:<logicalKey>` 记号解析复用）；`addLink`/`addAnchor` 附加路径既有（不改变对象内容 id，幂等）。
- `KnowledgeQueryApi__derivedKnowledge` 查询面（items 含 objectId/epistemic/channel/kind/subject 等）已交付；OpenAPI/MCP schema 单一来源派生。
- 测试：`tests/derived-knowledge.test.ts`、`tests/knowledge-report-cli.test.ts`、`tests/traceability.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：报告条目无引用连接、无 `unresolvedRefs` 存储（设计 §1.4 T5 行）。

## Goals

- 按 §6.1 T5 契约：仅当报告条目指定字段出现**精确引用记号**（整个字段字符串精确匹配，不做自由文本解析、不 trim、不大小写折叠）时派生连接。记号全集：`requirement:<logicalKey>`、`ko_<32hex>`、`nop-code:<symbolId>`、`vfs:<path>`。
- 字段→连接固定映射：`check.subject`/`fact.subject`/`signal.subject` 与 `signal.suggests[]` 的 `requirement:`/`ko_` 记号 → `cites` 链接到对应 requirement 对象（`requirement:` 复用 T1 版本解析）；`fact.derivedFrom[]`/`judgment.inputs[]` → `derived-from` 链接；各字段的 `nop-code:` 记号 → 锚点 `kind=code-symbol, confidence=heuristic`；`vfs:` → 锚点 `kind=resource-path, confidence=heuristic`。
- 解析失败表达：新对象元数据 `unresolvedRefs: [{ field: "subject"|"derivedFrom"|"inputs"|"suggests", token, reason: "not-found"|"no-accepted-version"|"logical-key-conflict"|"wrong-target-type", candidates? }]`，按 `(field, token, reason)` UTF-8 排序；独立持久化于 `knowledge_object_unresolved_refs` 表，唯一键 `(object_id, field, token)`（不改变 `canonicalIdentity`，附加元数据路径幂等写入）；`ko_` 记号存在但类型非 requirement → `wrong-target-type`；conflict 的 `candidates` 填冲突对象 id（UTF-8 排序）；非全集内 scheme（其他锚点 scheme）作为普通自由文本忽略，不产生 `unresolvedRefs`。解析失败不写 `unresolvedLinks`、不导致报告摄入失败。
  - Decision（审查意见采纳）：解析失败（`ko_` not-found / `ko_` wrong-target-type / `requirement:` 三态失败）一律**不写任何 link/anchor**（不走 `addLink`/`addAnchor`——它会为 ko 形目标写 resolved=0 链接 + `unresolvedLinks` 条目、为 wrong-target-type 铸出假 resolved `cites`，均为契约禁止），只写 unresolvedRefs 记录；`wrong-target-type` 亦仅记 unresolvedRefs（不链接到已存在的非 requirement ko）。Proof 必须断言失败用例 `unresolvedLinks` 为空且无伪造链接。
- 幂等：同一报告重复摄入幂等；派生 links/anchors 走既有附加路径，不改变对象内容 id。
- `KnowledgeQueryApi__derivedKnowledge` items 加法增加 `unresolvedRefs` 字段（独立表读取）；OpenAPI/MCP schema 同源加法更新；owner 文档同变更更新（`docs/design/model-check-ingestion.md` 字段映射与未解析规则、knowledge-query、governance-design、api-response-conventions）；`npm run check:docs` 通过。

## Non-Goals

- 不做自由文本/模糊引用解析；不改报告摄入信封校验与四通道语义；`judgment` 保持一般判断记录（需求确认是 `confirmation-v1`，T3 已交付，两者不互冒充）。
- 不新建存储/索引（`knowledge_object_unresolved_refs` 是 T5 契约规定的对象附加元数据表，不是第二状态面）；不改 T1–T6/T7/T8 已交付行为。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §6.1）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/derived-knowledge.test.ts tools/knowledge-query/tests/knowledge-report-cli.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/derived-refs.test.ts`（实际清单：新增 T5 派生单测文件 `tests/derived-refs.test.ts` 已按实现加入绑定；CLI 级证明落在 `tests/knowledge-report-cli.test.ts`）；收尾全包 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — 精确记号解析、链接/锚点派生与 unresolvedRefs 存储

Targets: `tools/knowledge-query/src/knowledge-report.ts` 或 `ingest-knowledge-report.ts`（派生点）、`tools/knowledge-query/src/tables.ts`（`knowledge_object_unresolved_refs`）、`tools/knowledge-query/src/derived-knowledge.ts`（items 读取）、对应测试文件
Skill: none

- [x] Add：精确引用记号识别（全字段字符串精确匹配；四记号全集）与字段→links/anchors 映射（cites/derived-from/code-symbol 锚点/resource-path 锚点）；`requirement:` 复用 T1 解析器三态。
  - Decision（审查意见采纳）：T5 派生在**去重对象路径上也运行**——重复摄入 `created=false` 时同样重新执行记号解析与派生，使迟到的 requirement 对象能清除过期 unresolvedRefs 行并补挂现已可解析的链接/锚点（幂等写入保证不翻倍）；Proof 含 late-resolvable-token 测试。
- [x] Add：`unresolvedRefs` 独立表与幂等附加写入（唯一键 `(object_id, field, token)`；`(field, token, reason)` 排序输出；`wrong-target-type`；conflict `candidates` 排序）；解析失败不致摄入失败。
- [x] Add：`derivedKnowledge` items 加法 `unresolvedRefs` 字段。
- [x] Proof：单测——四记号 × 四字段矩阵映射；精确匹配（带空白/大小写差异的 token 不匹配、非全集 scheme 忽略）；三态解析失败各 reason；conflict candidates；重复摄入幂等（links/anchors/unresolvedRefs 不翻倍）；对象内容 id 不变。
  - Proof：CLI 级断言——`ingest-knowledge-report` 摄入含未解析 token 的报告 exit 0（unresolved 不致失败），随后迟到目标落库再摄入后 unresolvedRefs 清除且链接补挂。
- [x] Proof：`node --test`（Phase 1 相关文件）exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] 仅精确记号派生连接；解析失败进 unresolvedRefs 通道，不静默丢弃、不阻塞摄入。
- [x] 幂等且不改变对象内容身份。

## Phase 2 — schema 同源更新与 owner 文档同变更

Targets: `tools/knowledge-query/src/openapi.ts`、`docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：OpenAPI derivedKnowledge 组件加法 `unresolvedRefs`；MCP 同源派生；既有键集断言加法更新。
- [x] Add：owner 文档同变更更新——`model-check-ingestion.md`（字段映射表与未解析规则）、knowledge-query（查询面字段与表登记）、governance-design（derived-knowledge 连接派生）、api-response-conventions（如实注明字段登记、无新增错误码），current-tense。
- [x] Proof：`node --test tools/knowledge-query/tests/derived-knowledge.test.ts tools/knowledge-query/tests/knowledge-report-cli.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] schema 单一来源派生；四 owner 文档与实现同变更，doc 门禁通过。

## Execution

- Executor: wi7-executor

## Draft Review Record

- dispatch review #review-20261225-wi7-derived-knowledge-refs-1-b08d41a2 to wi7-draft-reviewer
- 2026-12-25：iteration 1，共识 reject #review-20261225-wi7-derived-knowledge-refs-1-b08d41a2
  - 阻塞项：失败 token 与 addLink 路径矛盾（契约要求失败不写任何 link/anchor 只记 unresolvedRefs）。已加 Decision 固定；非阻塞建议（去重路径再派生、CLI 级证明）已并入。
- dispatch review #review-20261225-wi7-derived-knowledge-refs-2-c3f7e691 to wi7-draft-reviewer
- 2026-12-25：iteration 2，共识 pass #review-20261225-wi7-derived-knowledge-refs-2-c3f7e691
  - 阻塞修复确认；其余 T5 契约逐点忠实；冷启动可执行。
## Verification

- payload 9075bb3f82719c42fe160bb384eb4535758253b2834781dd7992225b35f5b9ea base=a69d2a500e37d579b522cee78c22c16ee76ecacc paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/model-check-ingestion.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1330-wi7-derived-knowledge-refs-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/derived-knowledge.ts","tools/knowledge-query/src/derived-refs.ts","tools/knowledge-query/src/ingest-knowledge-report.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/knowledge-store.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/tables.ts","tools/knowledge-query/tests/derived-refs.test.ts","tools/knowledge-query/tests/knowledge-report-cli.test.ts","tools/knowledge-query/tests/mcp.test.ts"]
- pass test 20261225-wi7-exec exit=0 payload=9075bb3f82719c42fe160bb384eb4535758253b2834781dd7992225b35f5b9ea
  `node --test tools/knowledge-query/tests/derived-knowledge.test.ts tools/knowledge-query/tests/knowledge-report-cli.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/derived-refs.test.ts` — scoped run, 88 pass / 0 fail；新增 T5 单测文件 `tests/derived-refs.test.ts`（13 tests：记号全集/精确匹配纪律、四字段×四记号映射、requirement: 三态 + ko_ not-found/wrong-target-type、失败 token 零 link/anchor 零 unresolvedLinks、conflict candidates 排序、unresolvedRefs 排序与去重、重复派生幂等、内容 id 不变、late-resolvable、items 投影）与 `tests/knowledge-report-cli.test.ts` 的 CLI 级证明（unresolved exit 0 → 迟到 requirement → 再摄入 deduped 路径清除 unresolvedRefs 并补挂 derived-from 链接）。既有键集断言（mcp.test.ts schema 派生测试）按 T5 加法更新。
- pass typecheck 20261225-wi7-exec exit=0 payload=9075bb3f82719c42fe160bb384eb4535758253b2834781dd7992225b35f5b9ea
  `pnpm -C tools/knowledge-query run typecheck`
- pass doc-hygiene 20261225-wi7-exec exit=0 payload=9075bb3f82719c42fe160bb384eb4535758253b2834781dd7992225b35f5b9ea
  `npm run check:docs`
- 收尾全包 `pnpm -C tools/knowledge-query test` exit=0 — 864 tests, 853 pass / 0 fail / 11 skipped（skip 为既有按条件跳过用例），duration 22s。

## Closure

- dispatch audit #audit-20261225-wi7-derived-knowledge-refs-1-6e5b0fda to wi7-closure-auditor
- accepted #audit-20261225-wi7-derived-knowledge-refs-1-6e5b0fda PASS — diff vs a69d2a5 matches the 18-path payload exactly with whole-file ownership; T5 contract honored (exact closed-token matching, field→cites/derived-from/anchor mapping, failed tokens write unresolvedRefs only with tests asserting zero links/anchors/unresolvedLinks, replace-write table with PK (object_id, field, token) and (field, token, reason) UTF-8 sort, derivation on created and deduped paths idempotently without content-id change); OpenAPI/MCP single-source derivation with hand-written schema removed; 4 owner docs updated current-tense with field-registration-only note and log adjudication recorded; spot-check `node --test` (23 pass) and `pnpm -C tools/knowledge-query run typecheck` exit=0. payload=9075bb3f82719c42fe160bb384eb4535758253b2834781dd7992225b35f5b9ea ownership=whole-files

## Deferred But Adjudicated
