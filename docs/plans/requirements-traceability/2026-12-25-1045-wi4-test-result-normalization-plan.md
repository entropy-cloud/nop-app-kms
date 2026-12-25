---
status: active
mission: requirements-traceability
work-item: M2-WI4
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1045-wi4-test-result-normalization-plan M2-WI4 测试结果归一化（T2）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M2-WI4（deps: none）
> Related: `docs/design/requirements-traceability-design.md` §5.2（T2 契约权威）、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`

## Current Baseline

- `tools/knowledge-query/src/producers.ts`：`captureTestResults`@515 把 `test-results/` 树写成 `type=test-result` 对象（body 为 UTF-8 解码的原始文本，`contentHash` 取原始文件字节，无 outcome 元数据）；经 `ingest-lifecycle --source test-results` 调用，无新 CLI。
- `tools/knowledge-query/src/traceability.ts`：入向 `verifies` 腿的基线缺陷（设计 §1.4）**仍然存在**——对已解析 `verifies` 链接先置 `verified = true`，若起点非 `test-result` 再置 `verified = false` 并报 `unresolved-link` 缺口（`expectedTarget:'test-result-object'`@~499-504）；因此非 test-result 链接可能把此前已置真的 `verified` 重置为假，最终 `coverage.verified` 依赖遍历顺序、由最后一条有效解析链接决定。缺口发报已有，`verified` 的顺序依赖未修复（T2 第 3 条要修复的对象）。
- blob 存储与 `evidence.ts` 证据解析既有；链腿 `evidenceRefs[]`（T7 已交付）承载链接证据。
- OpenAPI `TraceabilityResponse` 组件与派生 MCP schema 为 WI1/WI3 后状态（`requirementKey`/`versionState`/`evidenceRefs`/T8 锚点字段）。
- 测试：`tests/producers.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：无归一化 outcome 元数据（T2）；`traceability` 无 `verification` 查询字段；legacy 对象无 outcome 映射（设计 §1.4 T2 行）。

## Goals

- 按 §5.2 T2 契约：`test-result-v1` 归一化 `test-result` 对象由既有 `captureTestResults` 入口生成（不新建 CLI）：原始结果文件字节入 blob，`rawEvidence` 记 blobRef；body 确定性封闭字段 `test-result-format: "test-result-v1"`、`outcome ∈ passed|failed|skipped|unknown`、`acs[]`（去重 UTF-8 排序，未知 `[]`）、`rawEvidence: "<sha256>"`。
- 确定性身份：`title = "test-result :: " + sourcePath + " :: " + outcome`；`status = "accepted"`；`contentHash = sha256(canonicalJson({sourcePath, outcome, acs, rawEvidence}))`（键 UTF-8 排序无空白）；`sourcePath` 用稳定测试逻辑路径（临时运行目录不入身份）；`capturedAt` 不参与身份；同摘要重复摄入幂等；`outcome`/`acs`/原始证据变化产生新 `ko_`。
- `outcome` 只能由测试生产者从机器可读测试报告判定；无法确定写 `unknown`，不从自由文本猜测。
- legacy 映射：无 `test-result-v1` 字段的旧对象在 `verification.tests[]` 映射为 `{objectId, outcome:'unknown', acs:[], rawEvidence: bodyBlobHash}`（body 文本入 blob 后的 blob hash）。
- `traceability` 响应增加 `verification: { tests:[{objectId, outcome, acs[], rawEvidence}], outcomes:{passed, failed, skipped, unknown} }`——只含对当前需求有已解析 `verifies` 链接的 `test-result` 对象，按 `objectId` 去重（同一对象多条 verifies 链只出现一次，链接证据在 T7 `evidenceRefs[]`）；`outcomes` 按 `tests[]` 计数；`coverage.verified` 语义不改变。
- `verifies` 来源一致性：仅 `type=test-result` 起点计入 `verified`（按现状代码核实；若现状与设计 §1.4 基线描述不一致，以设计 T2 目标为准并补齐）。
- OpenAPI/派生 MCP schema 同源加法更新；owner 文档同变更；`npm run check:docs` 通过。

## Non-Goals

- T3 人工确认、T6 `acceptanceRefs` 不在本计划（`verification` 不解释 manual 项）；不改 `coverage.verified` 语义，不把 `verified=true` 解释为测试通过。
- 不新建 CLI/存储/索引；不解析自由文本测试日志猜测 outcome；不改 T7/T8 已交付行为。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §5.2）
- Skill Selection Basis: none apply（TypeScript 实现与单测）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts`；收尾全包 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — test-result-v1 归一化对象与 captureTestResults 改造

Targets: `tools/knowledge-query/src/producers.ts`、`tools/knowledge-query/src/knowledge-objects.ts`（如需 canonicalJson 辅助复用）、`tools/knowledge-query/tests/producers.test.ts`
Skill: none

- [x] Add：`captureTestResults` 生成 `test-result-v1` 归一化对象——原始文件字节入 blob（`store.blobs.put`），body 封闭四字段确定性格式，`rawEvidence` 为 blobRef；`title`/`status`/`contentHash`/`sourcePath` 按契约；`outcome` 从机器可读测试报告判定（无法确定 → `unknown`），不从自由文本猜测；同摘要幂等。
  - Decision（审查意见采纳）：`outcome` 判定只接受机器可读测试报告形态（如 `node --test` TAP/reporter JSON 输出文件）；当前 `test-results/` 树中无法机器判定的文件一律显式 `outcome: 'unknown'`（含自由文本日志），不做文本猜测。
- [x] Proof：单测——四 outcome 封闭集与非法值拒绝；`acs` 去重排序；`rawEvidence` blob 可取回原始字节；同文件重摄入同 `ko_`；outcome/acs 变化 → 新 `ko_`；contentHash 与 bodyHash 确定性（快照断言）；`capturedAt` 不影响身份。
- [x] Proof：`node --test tools/knowledge-query/tests/producers.test.ts` exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] 归一化对象经既有 `captureTestResults`/`ingest-lifecycle` 入口生成，身份确定性，原始字节证据保留。

## Phase 2 — verification 查询字段、来源一致性与 owner 文档同变更

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/tests/traceability.test.ts`、`tools/knowledge-query/tests/traceability-api.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：`traceability` 响应 `verification` 字段（tests[] 去重规则、outcomes 计数、v1/legacy `rawEvidence` 取值规则）；legacy 旧对象映射 `{outcome:'unknown', acs:[], rawEvidence: bodyBlobHash}`。
- [x] Fix：`verifies` 来源一致性——对照设计 §1.4 基线描述与 §5.2 T2 第 3 条核实现状：仅 `test-result` 起点计入 `verified`，其他类型一律不置 `verified` 且产生 `unresolved-link`；消除任何遍历顺序依赖（回归断言）。
- [x] Add：OpenAPI `TraceabilityResponse` 加法 `verification` 组件；MCP schema 同源派生更新；既有键集断言加法更新。
- [x] Fix：owner 文档同变更更新（T2 对象契约、verification 字段、来源校验），current-tense；如无新增错误码在 `api-response-conventions.md` 如实注明仅字段登记。
- [x] Proof：`node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] `verification` 字段按契约返回 v1+legacy 测试事实，`verified` 与测试通过永不混淆。
- [x] schema 单一来源派生；owner 文档与实现同变更，doc 门禁通过。

## Execution

- Executor: wi4-executor

## Draft Review Record

- dispatch review #review-20261225-wi4-test-result-normalization-1-e5a1b830 to wi4-draft-reviewer
- 2026-12-25：iteration 1，共识 reject #review-20261225-wi4-test-result-normalization-1-e5a1b830
  - 阻塞项：Current Baseline 错误声称 verifies 来源一致性已修复——实际 §1.4 顺序依赖缺陷仍在（gap 已发报但 verified 仍可被非 test-result 链接重置）。已按审查意见改写基线；非阻塞建议（outcome 机器可读形态显式化）已并入 Phase 1 Decision。
- dispatch review #review-20261225-wi4-test-result-normalization-2-f0b94ac7 to wi4-draft-reviewer
- 2026-12-25：iteration 2，共识 pass #review-20261225-wi4-test-result-normalization-2-f0b94ac7
  - 阻塞修复确认；其余 T2 契约逐点忠实；冷启动可执行。

## Verification

- payload 2483485172ee9435e578461bc90a120c207b44eebcf8fbeafdee45bc7168e177 base=a7425d6ececf08b4231832321a952eff16c5a56a paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1045-wi4-test-result-normalization-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/producers.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/mcp.test.ts","tools/knowledge-query/tests/producers.test.ts","tools/knowledge-query/tests/traceability-api.test.ts","tools/knowledge-query/tests/traceability.test.ts"]
- pass test 20261225-wi4-exec exit=0 payload=2483485172ee9435e578461bc90a120c207b44eebcf8fbeafdee45bc7168e177
  - scoped：`node --test tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/http.test.ts tools/knowledge-query/tests/mcp.test.ts` exit=0（81 pass / 0 fail）；收尾全包 `pnpm -C tools/knowledge-query test` exit=0（tests 821：810 pass / 0 fail / 11 skipped 为既有跳过）。
- pass typecheck 20261225-wi4-exec exit=0 payload=2483485172ee9435e578461bc90a120c207b44eebcf8fbeafdee45bc7168e177
  - `pnpm -C tools/knowledge-query run typecheck`（tsc --noEmit）exit=0。
- pass doc-hygiene 20261225-wi4-exec exit=0 payload=2483485172ee9435e578461bc90a120c207b44eebcf8fbeafdee45bc7168e177
  - `npm run check:docs` exit=0（非 blocking garbled 启发式提示为既有噪声，未新增阻断）。

## Closure

- dispatch audit #audit-20261225-wi4-test-result-normalization-1-3ce3490b to wi4-closure-auditor
- accepted #audit-20261225-wi4-test-result-normalization-1-3ce3490b T2 契约四条全部落地且与 §5.2 忠实一致：§1.4 遍历顺序缺陷已由遍历后从 test-result 验证方集合推导 verified 根除并有顺序无关回归测试；spot-check node --test（60 pass/0 fail）与 typecheck exit=0；dirty 路径恰为 payload 13 条 whole-file。 payload=2483485172ee9435e578461bc90a120c207b44eebcf8fbeafdee45bc7168e177 ownership=whole-files

## Deferred But Adjudicated
