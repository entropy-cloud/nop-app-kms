---
status: active
mission: erp-change-impact
work-item: M2-WI9
verify: [wiring-tests, wiring-impact-symbol, wiring-mcp-graph, kq-typecheck, kq-tests, doc-checks]
---

# 2026-12-27-1200-wi9-query-wiring-plan 查询服务接线（ERP 数据面 → 检索 / impact / MCP）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.9、§4.5、§6 E-9
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI9（deps: WI5 已落地）；owner doc `docs/architecture/knowledge-query.md`

## Current Baseline

- **MCP 14 个工具**（`packages/kms-search/src/mcp.ts` TOOL_DEFINITIONS：search/deepsearch/domain/chapter/stats/wiki_page/wiki_claims/wiki_status/traceability_requirement/traceability_gaps/symbol_trace/impact_analysis/model_checks/derived_knowledge）——**无图邻居/图路径工具**；`graphNeighbors`/`graphPath` 仅是 HTTP RPC（api-catalog `KnowledgeQueryApi__graphNeighbors`）。
- **CHUNK_KINDS 白名单**（`src/kinds.ts:5-13`：text/image-text/structure/table-row/question-view/claim/wiki）不含 ERP 包 chunk kind——`kb.sqlite` 里 `orm-entity` 481 / `model-artifact` 368 已入库但 `search()` 恒加 kind 过滤，**检索不可见**；装配包与配置包 chunk 一条没有。
- **索引器未分派运行时面**：`runtimePackageChunks`（`src/runtime-corpus.ts:186`）存在但无调用方。
- **impact 是需求级**：`IMPACT_REF_SCHEME = /^(nop-code|vfs):.+/`（`src/impact.ts:31`），起点只能是需求引用；对象库 requirement=0 → 对 ERP 工件（实体/字段/动作/bean/配置键/Java 符号）impact 无入口。
- **NopCodeResolver 仅 `lookupSymbol`**（`src/code-anchor.ts:56-58`），无 callers/callees/subtypes；无默认实现读本地代码图。
- **图遍历无向**：`graph.ts:40`「incident edges (both directions; traversal is undirected)」；WI5 的 artifact 边在 db 层有方向（from/to/provenance），进 mergeGraphs 后方向信息丢失。
- **WI5 交付的在座能力**：`index-data/artifact-graph.sqlite`（103,040 节点 / 183,117 边）、`Store.replaceArtifactGraph`、`loadArtifactGraph`（`graph.ts:300`，mtime 缓存）已接入 `mergeGraphs`。
- 基线测试：`pnpm -C packages/kms-search run typecheck` / `run test` 绿（800 tests）。

## Goals

1. ERP 包 chunk 进检索：`CHUNK_KINDS` 登记缺失 kind（对齐 walk.ts 投影与 runtime-corpus 实际产出的 kind 集），索引器分派 `runtimePackageChunks`；`/search` 对新 kind 可检索、可过滤。
2. impact 增加工件起点：新 ref scheme（`artifact:` 前缀，对齐 artifact-graph 节点 id）+ 复用既有规则/BFS/环检测，使实体/字段/动作/bean/配置键/Java 符号可发起 impact；`/v1/traceability/impact` 对 Java 符号返回非空。
3. `NopCodeResolver` 默认本地实现：接口扩 `callers/callees/subtypes`，默认实现读 `analyzed/erp-codegraph` 导出（calls/inheritances join-only）。
4. MCP 增 `graph_neighbors` / `graph_path` 工具（转发既有 graphNeighbors/graphPath），遍历方向性如实：有向边按方向上报（`direction` 字段），无向遍历保持兼容。

## Non-Goals

- 不改 artifact-graph 存储与构建器（WI5 已交付）；不做变更模式库（WI6）/召回基准（WI8）。
- 不做 AI 答案语义评分（E-13）；不重排既有 14 个 MCP 工具的 wire 契约（只 additive 新工具）。
- 不引入 LLM/嵌入新依赖。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md`（检索 kind 白名单、impact 起点契约、MCP 工具清单——同一改动更新，现在时）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`。
- Audit anchor: 同 Source（附录 A-21）。

## Infrastructure And Config Prereqs

- Node >= 25；kms-search 既有测试夹具形态；无新依赖。
- 数据面在位：`analyzed/erp-codegraph/`、`index-data/artifact-graph.sqlite`（WI5）。
- verify 键 → 真实命令绑定（已修正）：
  - wiring-tests=`node --test packages/kms-search/tests/wi9-query-wiring.test.ts packages/kms-search/tests/impact.test.ts packages/kms-search/tests/code-anchor.test.ts packages/kms-search/tests/mcp.test.ts packages/kms-search/tests/graph.test.ts packages/kms-search/tests/runtime-corpus.test.ts packages/kms-search/tests/config-corpus.test.ts packages/kms-search/tests/assembly-corpus.test.ts`（Phase 1–3 新增/修改的测试文件集合；全套回归走 kq-tests）。
  - wiring-impact-symbol=`node --test --test-name-pattern="wiring-impact-symbol" packages/kms-search/tests/wi9-query-wiring.test.ts`（函数级：`openKnowledgeStore('index-data/knowledge-objects.sqlite')` + `loadArtifactGraph(artifactGraphDbPath(loadConfig()))` → `impactAnalysisFor(store, {refs:['artifact:java-method:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove']}, {artifactGraph})` 断言 affectedArtifacts 非空且含调用方 Processor 边）。
  - wiring-mcp-graph=`node --test --test-name-pattern="wiring-mcp-graph" packages/kms-search/tests/wi9-query-wiring.test.ts`（`createMcpHandler` tools/list 断言 16 工具含 graph_neighbors/graph_path；`tools/call graph_neighbors` 对真实 config graph 从 `page:module-sales/erp-sal-web/src/main/resources/_vfs/erp/sal/pages/ErpSalOrder/ErpSalOrder.view.xml` 断言 orm-field/xbiz-action/bean/java-method/test 五类邻居可达——audit E-9 验收）。
  - artifact-graph db path（已确认）：`artifactGraphDbPath(config)` = `<config.index.root>/artifact-graph.sqlite`；默认 `index.root: index-data`（相对 PACKAGE_ROOT）→ `packages/kms-search/index-data/artifact-graph.sqlite`（WI5 sibling，不在 kb.sqlite 内；openStore 默认 kb.sqlite 语义未动）。

## Phase 1 — CHUNK_KINDS 补齐与运行时面入索引

- [x] Fix: `src/kinds.ts` `CHUNK_KINDS` additive 登记缺失 kind——四个包生产方的 kind 全集：`walk.ts` 投影（orm/model）、`config-corpus.ts`（config-key/dictionary/voucher-template）、`assembly-corpus.ts`（assembly-bean/xlib-tag/biz-action）、`runtime-corpus.ts`（运行时面产出 kind）；只登记真实会写入的，不预造；`/search` kinds 校验与默认过滤随单一事实源自动生效。
- [x] Fix: 索引器分派 `runtimePackageChunks`（对齐既有 orm/model 分派点），运行时面 chunk 入库可检索。
Exit criteria:
- [x] Proof: 夹具测试断言新 kind chunk 可经 search 检索且 kinds 过滤生效。（wi9-query-wiring.test.ts「phase1」两条：索引临时语料后 `kinds: ['config-key']` / `['runtime-page','runtime-summary']` 命中，默认 kinds 不含包 chunk）
- [x] Proof: 真实库重索引（走既有索引命令）后 orm-entity / model-artifact / config-key / assembly-bean 四代表 kind 的 chunk 均在库且可检索（基线 0 行：config/assembly 全空、runtime 面未分派）。（`node packages/kms-search/index.ts --json` exit 0，indexComplete=true，packages walked=7 indexed=7 failed=0；重索引后 kind 分布：assembly-bean 1678 / runtime-page 690 / orm-entity 481 / config-key 433 / model-artifact 368 / dictionary 300 / biz-action 220 / xlib-tag 15 / runtime-finding 11 / runtime-summary 2 / voucher-template 2；四代表 kind + runtime-page 实测 search 命中）
- Skill: none

## Phase 2 — impact 工件起点 + NopCodeResolver 本地实现

- [x] Add: `IMPACT_REF_SCHEME` 扩 `artifact:` scheme（节点 id 即 WI5 `artifact_nodes` id；边 id 才是 `ag-` 前缀内容寻址，节点 id 为 `<type>:<key>` 形态）；impact 从 artifact 边出发复用既有 BFS/深度上限/环检测路径（artifact 命中预置 refHit，规则 5 不误报）；输入解析不到的 ref 返回既有 traceability gap 结构（不静默）。
- [x] Add: `code-anchor.ts` `NopCodeResolver` 接口扩 `callers/callees/subtypes`（additive，可选方法默认 absent 语义）；默认本地实现 `src/local-code-graph.ts` 读 `analyzed/erp-codegraph`（calls 反向/正向 + inheritances，join-only，`approx: 'exact'` id join，mtime 缓存，opt-in 不自动接线）。
Exit criteria:
- [x] Proof: `wiring-impact-symbol`——对一个 Java 符号（如 `ErpSalOrderApprovalStateMachine.assertCanApprove`）impact 返回非空（audit E-9 验收）；需求级旧路径回归绿。（真实数据面：`artifact:java-method:app.erp.sal.service.statemachine.ErpSalOrderApprovalStateMachine.assertCanApprove` → affectedArtifacts 非空，含 `ErpSalOrderApproveProcessor` 与 `TestErpSalOrderApprovalStateMachineMatrix` 调用方；impact.test.ts 旧路径 12 用例全绿）
- Skill: none

## Phase 3 — MCP 图工具与方向性

- [x] Add: `mcp.ts` TOOL_DEFINITIONS additive 增 `graph_neighbors` / `graph_path`（转发既有 graphNeighbors/graphPath 引擎，入参出参同形）；工具清单/api-catalog 同步（owner doc §Traceability MCP Tools 新增图工具段；api-catalog 无 MCP 工具枚举面，清单以 owner doc 为准）。
- [x] Fix: 图遍历方向性如实上报——**仅 artifact-graph merge 来源的边**带 `direction`（out/in；本图无同一无序对的双向行，`both` 不产生；既存权威图边不加字段，保证 conformance/canonical 夹具 deepEqual 键集不变），undirected 遍历行为保持不变（兼容既有消费方）。
Exit criteria:
- [x] Proof: `wiring-mcp-graph`——MCP tools 列表含两新工具且调用返回结构正确（夹具）；audit E-9 验收「从 `ErpSalOrder` 出发拿到字段/动作/Processor/守卫/测试五类邻居」经新工具可复现（走 artifact graph + 既有 merge 路径）。（16 工具断言 + 真实图 `graph_neighbors id=page:…/ErpSalOrder/ErpSalOrder.view.xml depth=4` → orm-field/xbiz-action/bean/java-method/test 五类邻居齐全，artifact 边 direction out/in 如实；`graph_path` page→assertCanApprove hops=5、page→ErpSalOrderApproveProcessor bean hops=2）
- Skill: none

## Phase 4 — 回归、文档与收尾

Exit criteria:
- [x] Proof: `kq-typecheck` / `kq-tests` 全绿（800 基线 + 新增用例）；wire 契约变更（新 kind、新 scheme、新 MCP 工具）均为 additive。**冻结夹具零字节改动**：`tests/fixtures/conformance-cases.yaml`、`tests/fixtures/canonical-parity.json`、`tests/fixtures/traceability-tool-schemas.json`（真实冻结门，golden-legacy.json 已按 M2-WI2 零兼容裁定移除）；`IMPACT_REF_SCHEME` 输入 schema 若与字节门不兼容，实现侧以 additive 可选字段规避，规避不可行即停并回 coordinator 裁决。（夹具 sha256：conformance `201a0b01…`、canonical-parity `b9982371…`、traceability-schemas `7bdac50b…`，与 git HEAD 逐字节一致，git diff 为空；`affectedArtifacts` 以 present-only-when-non-empty 规避 canonical-parity 响应字段集门）
- [x] Fix: owner doc 同步（kind 白名单、impact scheme、MCP 清单——现在时）；log 记录 + record-note 评估。
- [x] Proof: `doc-checks` 无新增失败；`node tools/plan-status.mjs --check` PASS。
- Skill: none

## Execution

- dispatch (execution) to exec-wi9
- Executor: exec-wi9

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1200-wi9-query-wiring-plan-3-28a597e2 to review-wi9
- 2026-12-27：iteration 3，共识 pass #review-r1-2026-12-27-1200-wi9-query-wiring-plan-3-28a597e2

## Verification

- (键→命令绑定见 Infrastructure And Config Prereqs；本节仅追加 pass/dispatch 回执)
- pass wiring-tests wi9-tests-1 exit=0
- pass wiring-impact-symbol wi9-impact-1 exit=0
- pass wiring-mcp-graph wi9-mcp-1 exit=0
- pass kq-typecheck wi9-tc-1 exit=0
- pass kq-tests wi9-tests-2 exit=0
- pass reindex-real wi9-reindex-1 exit=0
- pass doc-checks wi9-doc-1 exit=0
- pass plan-status-check wi9-check-1 exit=0

Receipt evidence（wi9 回执明细，非 pass 行）: wi9-tests-1 = `node --test` over wiring-tests 文件集（prereq 绑定的 8 个文件）全绿（含新增 `tests/wi9-query-wiring.test.ts` 7 用例）；wi9-impact-1 = `node --test --test-name-pattern="wiring-impact-symbol" tests/wi9-query-wiring.test.ts` → 真实 ko store + 真实 artifact-graph，guard 符号 affectedArtifacts 非空（Processor + matrix test 调用方可达）；wi9-mcp-1 = tools/list 16 工具断言 + graph_neighbors E-9 五类邻居（orm-field/xbiz-action/bean/java-method/test）+ graph_path hops 验收 + direction out/in 断言；wi9-tc-1 = `pnpm -C packages/kms-search run typecheck` 绿；wi9-tests-2 = 808 tests / 797 pass / 11 skipped / 0 fail（800 基线 + 新增）；wi9-reindex-1 = `node packages/kms-search/index.ts --json` exit 0、indexComplete=true、packages 7/7 failed=0，kind 计数见 Phase 1 proof；wi9-doc-1 = `node tools/check-doc-references.mjs` exit 0（360 active docs）+ check-doc-timeliness exit 0；wi9-check-1 = `node tools/plan-status.mjs --check <plan>` PASS（本节回执写入后复跑）。lint 说明：`pnpm -C packages/kms-search run lint` 在 HEAD 基线即红（144 errors，非本 plan 范围）；本 plan 净新增 0 条 lint error（impact.ts 12→12、impact.test.ts 13→13 均为预存项；`src/mcp.ts` max-lines 预存违规因 additive 工具 724→813 行，规则项不新增），`src/local-code-graph.ts` 与新增测试 0 error。

Deviations (记录在案，非 Deferred):
1. `affectedArtifacts` 改为 present-only-when-non-empty：初版恒在场触发 canonical-parity 冻结夹具的字段集 deepEqual 失败；按 Deferred 条款以「additive 可选字段规避字节门」落地（与 `unresolvedRefs` 先例同形），夹具零字节改动。
2. `IMPACT_REF_SCHEME` 错误消息文案更新（提及 artifact:），两处既有测试断言（mcp.test.ts / 影响消息正则）同步更新；traceability-tool-schemas.json 的 inputSchema 描述字符串未动（字节门保持）。
3. 节点 id 形态勘误：`artifact_nodes.id` 为 `<type>:<key>`（如 `java-method:app.erp…`），`ag-` 前缀内容寻址是边 id（计划 Current Baseline 表述已按实际澄清，不属夹具/契约面）。

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-1200-wi9-query-wiring-plan-1-2738bce4 to audit-wi9
- accepted #audit-r1-2026-12-27-1200-wi9-query-wiring-plan-1-2738bce4: independent re-verification PASS — all 6 verify keys re-run green (wiring-tests 70/70, impact/mcp targeted keys, kq-typecheck exit 0, kq-tests 808/797 pass/11 skipped/0 fail, doc-checks exit 0); three frozen fixtures byte-identical to HEAD (git diff empty; sha256 match plan-recorded 201a0b01/b9982371/7bdac50b) with mcp byte gate + conformance + canonical-parity re-run green; all 12 new kinds confirmed produced (walk/config-corpus/assembly-corpus/runtime-corpus literals) and nonzero in real kb.sqlite with real-db search hits on config-key + assembly-bean; MCP tools/list = 16 with first 14 positions unchanged; real graph_neighbors on the ErpSalOrder page node returns 80 artifact edges all carrying direction (out/in) while the loader is the only direction setter and the curated-edge test holds; `artifact:` impact on ErpSalOrderApprovalStateMachine.assertCanApprove non-empty (26 rows incl. ErpSalOrderApproveProcessor), legacy nop-code/vfs paths unchanged, no-artifact responses omit affectedArtifacts (parity pin); deviation (a) present-only-when-non-empty honestly recorded in plan + owner doc (knowledge-query.md §impact, `unresolvedRefs` precedent); deviation (c) lint confirmed red at HEAD and net-new 0 (changed files 33→33 errors with identical rules, new files 0; note: absolute counts measured 129 not 144, and mcp.test.ts shows one pre-existing assertion updated not two — both cosmetic receipt inaccuracies, P3, non-blocking); mcp.ts max-lines 724→813 confirmed pre-existing violation of the 710 limit, additive growth, honestly recorded — accepted without finding; plan-status --check PASS, log entry + record-note present, owner doc current-tense. P3 observations (no carrier, cosmetic): stray untracked 0-byte `packages/kms-search/i9-audit-spot.mts` in the worktree should be removed by the coordinator; `src/mcp.ts` non-array refs error text still omits `artifact:` (message-only inconsistency with impact.ts). Actor: audit-wi9 (≠ exec-wi9, ≠ review-wi9).
## Deferred But Adjudicated

- `IMPACT_REF_SCHEME` 属 wire 契约：扩 `artifact:` 为 additive（旧 scheme 行为不变）；若执行中发现破坏性变更不可避免 → 停止并回 coordinator 裁决，不得静默改契约。
- 冻结夹具（`conformance-cases.yaml` / `canonical-parity.json` / `traceability-tool-schemas.json`，见 `docs/context/codebase-map.md:111` 对已移除 golden-legacy.json 的记载）属 plan-first 面：本 plan 以「零字节改动」为验收约束；`direction` 字段仅加在 artifact-graph merge 来源的边上（conformance/canonical 两夹具运行时空 artifact store，边集不含 artifact 边，夹具保持字节不变）；任何夹具触碰回 coordinator，不得静默改。
