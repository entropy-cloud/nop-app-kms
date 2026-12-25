---
status: active
mission: requirements-traceability
work-item: M2-WI5
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1100-wi5-acceptance-refs-plan M2-WI5 需求验收声明（T6）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M2-WI5（deps: none）
> Related: `docs/design/requirements-traceability-design.md` §2.3（T6 契约权威）、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `tools/knowledge-query/src/producers.ts`：需求 Markdown 适配器已支持 T1 `<doc>.requirement.json` sidecar 读取（仅剥离最后一个扩展名的规则已在 WI1 落地）与 skipped 批处理通道；无 `acceptanceRefs` 读取。
- `tools/knowledge-query/src/knowledge-objects.ts`：对象信封无 `acceptanceRefs` 元数据；既有 `knowledge_object_meta` 表（`tables.ts`）可承载不进入 `canonicalIdentity` 的对象元数据（T1 `logical_key` 列先例：列 + 一次性附加规则）。
- `tools/knowledge-query/src/traceability.ts`/`http.ts`：`traceability` 响应（WI1 `requirementKey`/`versionState`、WI4 `verification` 后状态）无 `acceptanceRefs` 回显；gaps 行集为 T1 keyed 行集。
- 测试：`tests/producers.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：无验收声明分母（设计 §1.4 T6 行）。

## Goals

- 按 §2.3 T6 契约：`requirement` 对象可选元数据 `acceptanceRefs: [{ ref: string, verification: "automated" | "manual" }]`；声明来源为需求文档同目录 sidecar `<doc-filename-without-ext>.acceptance.json`（仅剥离最后一个扩展名，与 T1 同规则），schema 固定 `requirement-acceptance-v1`，顶层唯一键 `acceptanceRefs`，每项唯一键 `ref`/`verification`；由需求来源适配器读取；不扩展 `parseFrontmatter`、不从正文推断。
- 校验：`acceptanceRefs` 非空数组（`[]` 拒绝）、`ref` 非空、去重后按 UTF-8 排序、同一 `ref` 不得重复或冲突 `verification`、`verification` 在封闭集内；非法 sidecar 跳过该需求对象摄入并报 `skipped` `{source:"requirement", path, reason:"invalid-acceptance-sidecar"|"invalid-acceptance-refs"}`。
- 持久化：`acceptanceRefs` 为对象元数据列（JSON，不进入 `canonicalIdentity`，只读、附加一次）：首次写入时设置；再次摄入相同集合（含均缺省）no-op；已有非空而输入不同或已有为空而输入非空时按一次性附加规则处理——已有非空且不同时拒绝该文档摄入并报 `skipped` `reason:"acceptance-refs-immutable"`；修改声明须改内容或来源路径产生新 `ko_` 版本。
- 缺 sidecar 时 KMS 只计算需求级确认与验证，不推测 AC 列表，不伪造分母。
- `traceability` 响应增加可选 `acceptanceRefs` 字段回显该元数据（加法，供调用方核对分母）；OpenAPI/MCP schema 同源加法更新。
- owner 文档同变更更新（schema 契约由 `docs/architecture/knowledge-query.md` 拥有并登记）；`npm run check:docs` 通过。

## Non-Goals

- T3 `confirmation-v1`（manual 项的确认表达）不在本计划——本计划只落地分母声明与回显；`coverage.verified` 语义不变。
- 不建 AC 台账/第二存储；不重编号、不迁移标签；不改 T1/T2/T7/T8 已交付行为。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §2.3）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts`；收尾全包 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — acceptance sidecar 读取、校验与一次性附加元数据

Targets: `tools/knowledge-query/src/producers.ts`、`tools/knowledge-query/src/knowledge-objects.ts`（或 `tables.ts`/`knowledge-store.ts` 元数据路径）、`tools/knowledge-query/tests/producers.test.ts`
Skill: none
Storage Decision（执行者选定并记录）：`acceptanceRefs` 持久化为 `knowledge_objects` 专列 `acceptance_refs`（JSON），沿用 T1 `logical_key` 的就地 `ALTER TABLE` 幂等 DDL 先例。理由：备选 `knowledge_object_meta` 是以 `key` 为 PRIMARY KEY 的标量键值表，物理上无法承载按对象一行/一键的元数据；专列恰好满足「对象元数据列（JSON）、不进 canonicalIdentity、附加一次」。

- [x] Add：需求适配器读取 `<doc>.acceptance.json` sidecar（schema `requirement-acceptance-v1`），按契约校验（非空数组、ref 非空、去重 UTF-8 排序、无重复/冲突 verification、封闭集）；非法 → 跳过该文档 + `skipped` reason `invalid-acceptance-sidecar`/`invalid-acceptance-refs`，同批继续。
  - Decision（审查意见采纳）：reason 映射沿用 T1 先例——不可读/非法 JSON/键集不符等结构性失败 → `invalid-acceptance-sidecar`；内容校验失败（空数组、非法 ref/重复/冲突 verification/越界封闭集）→ `invalid-acceptance-refs`。
  - Decision（审查意见采纳）：存储位置由执行者按仓库先例选定（`knowledge_objects` 专列 vs `knowledge_object_meta` JSON 元数据），两个先例均满足「不进入 canonicalIdentity + 附加一次」；选定后在计划收尾记录实际选择。
- [x] Add：`acceptanceRefs` 元数据持久化（不进入 `canonicalIdentity`；缺省为无/空）；一次性附加规则：相同集合 no-op；已有非空且不同 → 拒绝该文档摄入 + `skipped` `acceptance-refs-immutable`；已有为空而输入非空 → 附加。
- [x] Proof：单测——sidecar 三态（缺省/合法/各类非法）与 skipped reason；`[]` 拒绝；排序去重断言；一次性附加三分支；不进入 `ko_` 身份断言（同内容不同 acceptanceRefs → 同 id，仅元数据差异按附加规则处理）；幂等重摄入。
- [x] Proof：`node --test tools/knowledge-query/tests/producers.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] sidecar 为唯一声明来源，非法 sidecar 走 skipped 通道且不阻塞同批。
- [x] `acceptanceRefs` 附加一次、不可变、不进入内容身份。

## Phase 2 — traceability 回显、schema 同源更新与 owner 文档同变更

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/tests/traceability.test.ts`、`tools/knowledge-query/tests/traceability-api.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：`traceability` 响应可选 `acceptanceRefs` 回显（该需求对象元数据；缺省不伪造 `[]` 以外的分母语义——缺省即缺省）；OpenAPI 加法组件 + MCP 同源派生；既有键集断言加法更新。
- [x] Add：owner 文档同变更更新（T6 契约、sidecar schema 登记于 knowledge-query.md；api-response-conventions 如实注明字段登记、无新增错误码），current-tense。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] 验收声明分母可查询、可核对，缺省分母不伪造。
- [x] schema 单一来源派生；owner 文档与实现同变更，doc 门禁通过。

## Execution

- Executor: wi5-executor

## Draft Review Record

- dispatch review #review-20261225-wi5-acceptance-refs-1-a1c7e520 to wi5-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi5-acceptance-refs-1-a1c7e520
  - 审查意见：T6 契约全覆盖、基线核实（@d293f35）、范围无 T3 泄漏；无阻塞项。三条非阻塞建议已并入（reason 映射先例、存储位置 Decision、`Add` 类型标注）。

## Verification

- payload a4496b2541031791733b8f0de0372876d77fb0aca0e9b6f4ef17cc481b430937 base=d293f3588aedc1e34f675b82cef4246c2b941dd1 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1100-wi5-acceptance-refs-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/producers.ts","tools/knowledge-query/src/tables.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/producers.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/traceability.test.ts"]
- pass test 20261225-wi5-exec exit=0 payload=a4496b2541031791733b8f0de0372876d77fb0aca0e9b6f4ef17cc481b430937
  scoped `node --test tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/mcp.test.ts` → 76 tests, 0 fail；收尾全包 `pnpm -C tools/knowledge-query test` exit=0 → 827 tests, 816 pass, 0 fail, 11 skipped（均为既有 skip），full log /tmp/wi5-full-test.log。
- pass typecheck 20261225-wi5-exec exit=0 payload=a4496b2541031791733b8f0de0372876d77fb0aca0e9b6f4ef17cc481b430937
  `pnpm -C tools/knowledge-query run typecheck`（tsc --noEmit）clean。
- pass doc-hygiene 20261225-wi5-exec exit=0 payload=a4496b2541031791733b8f0de0372876d77fb0aca0e9b6f4ef17cc481b430937
  `npm run check:docs` clean（owner 文档同变更后）。

## Closure

- dispatch audit #audit-20261225-wi5-acceptance-refs-1-8cd7a813 to wi5-closure-auditor
- accepted #audit-20261225-wi5-acceptance-refs-1-8cd7a813 T6 contract fully honored: dirty files = exactly the 15 payload paths; sidecar last-ext strip + closed key sets + non-empty/unique/sorted refs + structural vs content skip reasons + batch-continue verified in diff; attach-once metadata outside canonicalIdentity (put branch + attachAcceptanceRefs); traceability additive echo never faking []; OpenAPI additive with MCP derived same-source; no T3 leakage; storage decision recorded in plan + log; rerun scoped tests (66 pass) + typecheck clean. payload=a4496b2541031791733b8f0de0372876d77fb0aca0e9b6f4ef17cc481b430937 ownership=whole-files

## Deferred But Adjudicated
