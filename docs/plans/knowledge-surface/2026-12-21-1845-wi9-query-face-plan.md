---
status: active
mission: knowledge-surface
work-item: M3-WI9
verify: [test, doc-hygiene]
---

# 2026-12-21-1845-wi9-query-face-plan M3-WI9 查询面：按 class/kind/subject/scope 过滤，judgment 只读且带 actor/rationale

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M3-WI9（deps: WI8）
> Related: `docs/design/knowledge-surface-epistemics.md` §5（消费规则）、`docs/architecture/api-response-conventions.md`（ApiResponse 契约）、`docs/design/model-check-ingestion.md`

## Current Baseline

- WI8 已把 v1 报告的 checks/facts/signals/judgments 以 `derived-knowledge` 类型写入知识对象存储；body 是逐行 `<key>: <JSON.stringify(value)>`（`src/knowledge-report.ts` 写出，`epistemic`/`channel` 及通道字段齐全）。
- 既有查询面先例（M-K6）：`src/check-results.ts` 的 `modelChecksFor(store, filters)`；`src/http.ts` 的 `KnowledgeQueryApi__modelChecks` 分派、`parseModelCheckArgs`、`modelChecksData`、`serveModelChecksAdapter`（`/v1/model/checks`）；`src/mcp.ts` 的 `model_checks` 工具与 case；`src/api-catalog.ts` 同时登记 adapter 与 canonical `/r/KnowledgeQueryApi__modelChecks`；`USAGE.modelChecks`。测试：`tests/check-results.test.ts`、`tests/check-results-cli.test.ts`、`tests/mcp.test.ts`。
- `KnowledgeStore.list(filter?: ObjectListFilter)` 可按 `type` 过滤知识对象；body 是 blob 文本（`object.body`）。
- 当前 `pnpm -C tools/knowledge-query run typecheck` 为红，仅来自并发在途未跟踪 `tests/runtime-corpus.test.ts`；不属于本计划。因此 `typecheck` 不作 verify key，只在证据行记录「错误不涉及本计划文件」。
- 工作区：main checkout，HEAD `14bc7fc`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增 `src/derived-knowledge.ts`：解析 `derived-knowledge` 对象 body，按 `epistemic`（class）、`kind`、`subject`、`scope`（及 `channel`）过滤，返回稳定排序的结果、分类计数与 total；judgment 条目只读展示并携带 `actor`/`rationale`/`question`/`verdict`。
- 接入三个消费面：canonical `KnowledgeQueryApi__derivedKnowledge`、`GET /v1/knowledge/derived` 兼容 adapter、MCP 工具 `derived_knowledge`；在 `api-catalog.ts` 与 `USAGE` 登记。
- 证明只读性：查询路径不写存储、不提供任何 mutation 入口；judgment 的 actor/rationale 可读且不被改写。
- 用 WI8 真实摄取的数据做端到端查询留证。

## Non-Goals

- 不做决策记录（WI10）、不做校准（WI12）；不改写任何对象或类别。
- 不新增数据库表、列或索引；不改 WI8 的摄取格式。
- 不修 `tests/runtime-corpus.test.ts` 造成的 typecheck 红。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/architecture/api-response-conventions.md`、`docs/design/knowledge-surface-epistemics.md` §5
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25（原生 TS type stripping）；SQLite 经 `node:sqlite`；无外部服务、无 LLM。
- 输入只读；临时 DB 落 `_tmp/wi9/`（gitignored）。
- 无数据迁移；rollback = 删除新模块/接线/测试。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/derived-knowledge.test.ts tools/knowledge-query/tests/derived-knowledge-cli.test.ts tools/knowledge-query/tests/mcp.test.ts`（完整包套件含当前红的 golden test，不属本计划）
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 查询模块与只读契约

Targets: `tools/knowledge-query/src/derived-knowledge.ts`、`tools/knowledge-query/tests/derived-knowledge.test.ts`
Skill: none

- [x] Add：`src/derived-knowledge.ts` 导出：
  - `DERIVED_KNOWLEDGE_TYPE = 'derived-knowledge'`、`EPISTEMIC_FILTERS = ['proved','measured','heuristic','judged']`、`CHANNEL_FILTERS = ['checks','facts','signals','judgments']`。
  - `parseDerivedBody(body)`：逐行按第一个 `: ` 切分并 `JSON.parse` 值；失败行计入 `malformed` 计数并跳过（不抛错、不猜值）。
  - `derivedKnowledgeFor(store, filters = {})`：`store` 类型为 `KnowledgeStore | null`；为 null（未配置/缺失存储）时返回诚实空信封（见 Decision）。否则 `store.list({type: DERIVED_KNOWLEDGE_TYPE})` → 解析 → 按提供的 `epistemic`/`channel`/`kind`/`subject`/`scope` 精确过滤（未知过滤值 = 诚实空集，不报错）→ 稳定排序（`(channel, subject ?? question ?? '', objectId)`）→ 返回 `{filters, items, counts: {byEpistemic, byChannel}, malformed, skipped, total}`。
  - 计数口径：`counts` 与 `total` 都基于**过滤后**的 `items`（`total === items.length`，无分页）；`malformed` = 解析失败的 body **行数**；`skipped` = body 缺少合法 `epistemic`（∈ 封闭集）或 `channel`（∈ 封闭集）而被丢弃的**对象数**。
  - `parseDerivedBody(body)` 返回 `{fields: Record<string, unknown>, malformed: number}`（行级）。
  - `items[]` 每项：`{objectId, epistemic, channel, kind?, subject?, scope?, question?, verdict?, actor?, rationale?}`，其中 `objectId`/`epistemic`/`channel` 恒存在且非空；可选字段仅在 body 有值时出现。judgment 的 `question`/`verdict`/`actor`/`rationale` 来自 body；其余通道不带 actor/rationale。
- [x] Decision：查询只读，模块不导出任何写方法，也不调用 `setStatus`/`addLink`/`addAnchor`/`put`；judgment 的 actor/rationale 只作为返回值字段，任何过滤/投影都不得改写它们（§5「AI 可以引用 judgments，但不能改写类别或理由」）。备选是提供 ruling 写入（被否：那是 WI10 的决策记录面）。
- [x] Decision：`store` 为 null（服务未配置知识对象存储）时返回 `{filters, items: [], counts: {byEpistemic: {}, byChannel: {}}, malformed: 0, skipped: 0, total: 0}`，不抛 500：空答案是答案（与 `__modelChecks` 的诚实空信封一致）。
- [x] Decision：body 解析失败不抛错：WI8 的写入是受控格式，异常行只可能来自外部损坏对象；以 `malformed` 计数显式暴露，避免一个坏对象让整面查询不可用（诚实缺失而不是崩溃）。
- [x] Proof：单测（内存 SQLite + 直接 `put()` WI8 形状对象）：四个通道各一条，按 epistemic/channel/kind/subject/scope 过滤；未知值 → 空；counts 与 total；排序稳定；judgment 返回 actor/rationale；查询前后 store 的对象数/内容不变（只读断言）；坏 body → malformed>0 且其余条目仍返回。
- [x] Proof：`node --test tools/knowledge-query/tests/derived-knowledge.test.ts` 全绿。

Exit Criteria:

- [x] 过滤器与返回字段固定，judgment 的 actor/rationale 可读且不可写。
- [x] 未知过滤值是空集而不是错误；坏 body 有显式计数。
- [x] 只读性有断言（查询不改变存储）。
- [x] 单测 exit=0。

## Phase 2 — canonical 操作、/v1 adapter 与 MCP 工具

Targets: `tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/mcp.ts`、`tools/knowledge-query/src/api-catalog.ts`、`tools/knowledge-query/tests/derived-knowledge-cli.test.ts`、`tools/knowledge-query/tests/mcp.test.ts`
Skill: none

- [x] Add：`http.ts`：`parseDerivedKnowledgeArgs(query, body)`（epistemic/channel/kind/subject/scope，全字符串）、`derivedKnowledgeData(state, filters)`（转调模块，`state.koStoreFor()`）、canonical 分派 `KnowledgeQueryApi__derivedKnowledge`（空参数合法）、adapter 路由 `GET /v1/knowledge/derived`（`serveDerivedKnowledgeAdapter`，响应带 `usage: USAGE.derivedKnowledge`）。
- [x] Add：`mcp.ts`：工具 `derived_knowledge`（READ-ONLY 描述、五个可选字符串参数、`@selection` 支持）与 case 分派，行为与 canonical 相同。
- [x] Add：`api-catalog.ts`：adapter 条目 `/v1/knowledge/derived`（params/returns/ex）与 canonical 条目 `/r/KnowledgeQueryApi__derivedKnowledge`；`USAGE.derivedKnowledge` 一句话说明过滤面与「judgment 只读」。
- [x] Fix：权限接线与 `__modelChecks`/`/v1/model/` 同法：`requiredRpcScope` 增 `KnowledgeQueryApi__derivedKnowledge: 'search'`，`requiredScope` 增 `/v1/knowledge/: 'search'`（以源码实际结构名为准；漏接会让两面退化成 token-only）。
- [x] Proof：`tests/derived-knowledge-cli.test.ts`：`parseDerivedKnowledgeArgs` 逐键解析与空值；`derivedKnowledgeData` 在真实摄取的数据上过滤（工具函数级，不起服务）。
- [x] Proof：`tests/mcp.test.ts`：用临时 DB（`_tmp/` 或 mkdtemp）直接 `put()` 填充 fixture，并显式把 state 的知识对象存储指向它（不得读默认 `tools/knowledge-query/index-data/knowledge-objects.sqlite`）；断言 `derived_knowledge` 已注册、调用返回同一结果、`@selection` 投影、且不存在任何 mutation 工具。
- [x] Proof：`node --test tools/knowledge-query/tests/derived-knowledge-cli.test.ts tools/knowledge-query/tests/mcp.test.ts` 全绿。

Exit Criteria:

- [x] canonical / adapter / MCP 三面共享同一模块，零逻辑复制。
- [x] 参数与返回契约在 catalog 中登记且与实现一致。
- [x] MCP 只有只读工具，无写入入口。
- [x] 测试 exit=0。

## Phase 3 — 文档、真实查询留证与收尾

Targets: `docs/architecture/api-response-conventions.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`docs/architecture/api-response-conventions.md` 增 `derivedKnowledge` 操作行（与既有 `modelChecks` 行同格式）与一句交付说明（只读、judgment 带 actor/rationale、过滤维度）。
- [x] Add：committed fixture `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json`（四通道各一条；fact 带 scope/kind/subject，judgment 带 question/verdict/actor/rationale/inputs/observedAt；合法 `knowledge-report-v1`）。
- [x] Proof：真实端到端（`_tmp/wi9/`，全部命令可冷启动重放）：
  - 重建 all-facts：`node tools/correlate.mjs --model analyzed/erp-model/indexes.json --orm analyzed/erp-orm/indexes.json --runtime analyzed/erp-runtime/runtime-analysis.json --annotations analyzed/erp-annotations/annotations.json --check-report analyzed/erp-orm/check-reports/state-machine-proofs.json --gap-registry docs/reports/model-knowledge-ingestion/gap-registry.json --out _tmp/wi9/all-facts.json`
  - 摄取：`node tools/knowledge-query/src/ingest-knowledge-report.ts --report _tmp/wi9/all-facts.json,tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --db _tmp/wi9/ko.sqlite --blob-root _tmp/wi9/blobs`
  - 查询：`node -e` 调 `derivedKnowledgeFor`，分别按 `epistemic`、`kind`、`subject`、`scope` 过滤并打印 counts；记录实际数字。真实 428-fact 报告没有 `scope`、没有 `coverage` kind、没有 `svc/order` subject，且只有 `measured` 一种 epistemic；因此 scope/kind/subject 的过滤计数与 proved/heuristic/judged 三类来自 committed fixture（诚实标注），只有 `measured`（429）来自真实数据。
  - 同一查询两次 `JSON.stringify` 结果相等（确定性）。
- [x] Proof：`test` 与 `doc-hygiene` 两个 key 的绑定命令实测 exit=0，结果写入 `## Verification`；同时记录 typecheck 的 scoped 状态（只允许 runtime-corpus.test.ts 的既有错误）。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 操作行与实现一致，无规则复制。
- [x] 真实查询留证（过滤计数 + 双跑一致）有记录。
- [x] `test` 与 `doc-hygiene` 全绿并记录；typecheck scoped 结论有记录。
- [x] 日志条目落地。
- [x] Roadmap WI9 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI9）。

## Execution

- Executor: wi9-executor

## Draft Review Record

- dispatch review #review-wi9-20261221-1-f2b7c5d3 to wi9-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi9-20261221-1-f2b7c5d3
  - 权限面未接线：Phase 2 只列 canonical 分派与 `/v1` adapter，未在 `src/http.ts` 的 `requiredRpcScope` 增 `__derivedKnowledge`，也未在 `requiredScope` 增 `/v1/knowledge/` 前缀；未登记时两处都返回 null，仅校验任意有效 token，不经 `search` scope（对照 `__modelChecks` 与 `/v1/model/`）。请在 Phase 2 显式加两条登记，并断言无 `search` scope 的 token 得到 403。
  - 缺 store 的诚实空集未规定：`derivedKnowledgeFor(store, …)` 未声明 `KnowledgeStore | null`，Phase 1 证明也只覆盖真实 store；`state.koStoreFor()` 在未配置/无 db 时返回 null（`src/http.ts:301`），直接解引用会 500，违反 traceability/modelChecks 的 honest-empty 契约。请规定 null → `{filters, items: [], counts: {byEpistemic: {}, byChannel: {}}, malformed: 0, total: 0}` 并加单测。
  - 返回契约语义未钉死：`counts` 是按哪些过滤之后计数（`modelChecks` 先例是 status 过滤之前）、`total` 是否等于 `items.length`、`malformed` 数坏行还是坏对象，均未写；`parseDerivedBody` 的返回形状也未定义。请逐条固定并写进 Phase 1 的 Add/Proof。
  - `items[]` 契约不完整：排序键里的 `id` 未定义（body 条目 id 还是 `objectId`），且不在返回字段表中；也没有规定 `epistemic`/`channel` 行缺失或损坏时是跳过并计 `malformed`，还是带着 undefined 返回（违反必填字段类型）。请把排序键所用字段纳入返回契约，并规定缺 `epistemic`/`channel` → 跳过并计 `malformed`。
  - MCP 测试不 hermetic 且不可复现：`tests/mcp.test.ts` 的子进程 config 无 knowledge-objects 配置，而 `koStoreFor()` 缺省会落到 `tools/knowledge-query/index-data/knowledge-objects.sqlite`（本 checkout 实存 8MB 真库），"调用返回同一结果"读的是开发者本地数据。请在测试 config 显式 `knowledge-objects.db: null` 或用临时库先 `put()` 固定对象（或把 MCP 调用放进 in-process handler 测试），并与 `derivedKnowledgeData` 对比同一 fixture。
  - Phase 3 真实留证不可冷启动复现：`_tmp/wi7/all-facts.json` 是 gitignored 运行产物，计划未给重放命令（WI7 计划 §Phase 3 的 `node tools/correlate.mjs … --out _tmp/wi7/all-facts.json`）；judgment fixture 的位置与内容未规定；且实测该 428-fact 报告 0 条带 `scope`，scope 过滤在真实数据上只能是空集。请给出精确命令、fixture 内容，并明确 scope 只由单测证明。

- dispatch review #review-wi9-20261221-2-a8c3f1e5 to wi9-reviewer
- 2026-12-21：iteration 2，共识 pass #review-wi9-20261221-2-a8c3f1e5
  - 复核 iteration 1 六条：权限接线已是 Phase 2 显式 Fix（含漏接后果）；`derivedKnowledgeFor` 接受 `KnowledgeStore | null` 并有诚实空信封 Decision；`counts`/`total` 口径固定为过滤后且 `total === items.length`，`malformed` 数行、`skipped` 数对象，`parseDerivedBody` 返回 `{fields, malformed}`；items 必填字段与 `objectId` 排序键已定义；MCP 测试使用显式临时库、不读默认库；Phase 3 给出 correlate/ingest 精确命令、committed 四通道 fixture，并诚实标注真实 428-fact 报告无 `scope` 字段。
  - 非阻断附注 1：Phase 3 第一条命令前需 `mkdir -p _tmp/wi9`（`tools/correlate.mjs` 的 `writeFile` 不创建父目录，当前 `_tmp/wi9` 不存在）。
  - 非阻断附注 2：null-store 行为目前只有 Decision，Phase 1 的 Proof 清单未列该单测；建议执行时补 `derivedKnowledgeFor(null)` → 空信封断言。
  - 非阻断附注 3：权限接线无对应断言（scoped test 不起服务）；建议在 http/scopes 测试或 adapter 级测试中断言缺 `search` scope → 403。

## Verification

- pass test wi9-executor-20261221-1 exit=0 payload=6ca713ef76b7326117bc02c9cd1544be6f335dd03905cf77a7ad004d5b6d5bea
- pass doc-hygiene wi9-executor-20261221-2 exit=0 payload=6ca713ef76b7326117bc02c9cd1544be6f335dd03905cf77a7ad004d5b6d5bea
- evidence test: `node --test tools/knowledge-query/tests/derived-knowledge.test.ts tools/knowledge-query/tests/derived-knowledge-cli.test.ts tools/knowledge-query/tests/mcp.test.ts` → tests 23, pass 23, fail 0, exit=0.
- evidence typecheck: scoped status red only from the in-flight untracked `tests/runtime-corpus.test.ts` (TS2724 RUNTIME_PACKAGE_PIPELINE, TS2353 `pipelines`); zero errors in this plan's files (`pnpm -C tools/knowledge-query run typecheck` exit=2).
- evidence real query: `_tmp/wi9/ko.sqlite` holds 432 objects (428 real correlation facts + the 4-channel committed fixture), malformed=0, skipped=0; filtered totals: epistemic=proved → 1, epistemic=judged → 1, kind=coverage → 1, subject=svc/order → 3, scope=module-order → 2, channel=judgments → 1 (scope evidence comes from the committed fixture only: the real 428-fact report carries no `scope` field); two `JSON.stringify` runs of the same query are equal (deterministic).
- payload 6ca713ef76b7326117bc02c9cd1544be6f335dd03905cf77a7ad004d5b6d5bea base=14bc7fcab930bbf588d09425e9ee2964364f7c22 paths=["docs/architecture/api-response-conventions.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1845-wi9-query-face-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/derived-knowledge.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/tests/derived-knowledge-cli.test.ts","tools/knowledge-query/tests/derived-knowledge.test.ts","tools/knowledge-query/tests/fixtures/derived-knowledge-report.json","tools/knowledge-query/tests/mcp.test.ts"]

## Closure

- dispatch audit #audit-wi9-20261221-1-7e5b2d94 to wi9-auditor
- rejected #audit-wi9-20261221-1-7e5b2d94: Phase 3's committed fixture is asserted to be a legal `knowledge-report-v1`, but the owner validator rejects it (§4.4 illegal condition 5: fact/signal/judgment ids are not content identities); regenerate the three ids, re-ingest and renew the payload/verification before re-audit. All nine requested audit checks were otherwise re-measured clean.
  - fixture: `validateKnowledgeReport` (`tools/knowledge-report.mjs`) fails at `facts[0]` with `id "F1" 与身份字段重算不符（期望 "fact-32d96c3a3a4f758f"）`; the same rule gives `signals[0]` `S1` → `signal-9450c3a10cb0452e` and `judgments[0]` `J1` → `judgment-ebadfce43ec8f5de`. Replacing exactly those three ids makes the report validate (checked in memory; the fixture was not modified).
  - test/doc-hygiene: `node --test` over the three bound test files → 23/23 pass, 0 fail, exit=0; `check-doc-references` exit=0; `check-doc-timeliness` exit=0; `check-docs-garbled` diagnostic 204 files scanned / 5 candidates / 4 likely / 1 needs review (none of them payload files; heuristic, not a clean-encoding proof).
  - query substance: `_tmp/wi9` store 432 objects, malformed=0 skipped=0; post-filter totals judged=1 proved=1 measured=429 heuristic=1, kind=coverage 1, subject=svc/order 3, scope=module-order 2, channel=judgments 1 (judgment exposes actor+rationale); unknown value → 0; two runs JSON-equal; `derivedKnowledgeFor(null)` → the honest empty envelope.
  - replay/read-only/encoding: the correlate command reproduced `_tmp/wi9/all-facts.json` byte-identically; a fresh ingest gave 432 accepted / 0 skipped and query output identical to the `_tmp/wi9` store; the store content snapshot is unchanged after queries; the module has no write calls and the MCP surface has no mutation tool; all 4324 stored body lines round-trip through split-at-first-`": "` + `JSON.parse`.
  - wiring/typecheck/payload: `requiredRpcScope` maps `__derivedKnowledge`→search and `requiredScope` maps `/v1/knowledge/`→search; typecheck exit=2 with only the two in-flight `tests/runtime-corpus.test.ts` errors; `--snapshot` still reproduces payload=6ae3e8fed4e642261864203f671c51f351a05b2cfc60543ccd67285f7d6b9d58 base=14bc7fcab930bbf588d09425e9ee2964364f7c22 over the 12 declared paths after this receipt; `plan-status --check` was receipt integrity PASS before it and now reports, by design, `FAIL: latest audit dispatch is pending or rejected` (exit=1, not delivery-ready).
  - secondary: the Phase 3 sentence "epistemic/kind/subject 用真实数据" overstates provenance — the real 428-fact report has no scope, no `coverage` kind and no `svc/order` subject, so only `measured` (429) is real; the other listed totals come from the committed fixture.
- dispatch audit #audit-wi9-20261221-2-1d6f8a35 to wi9-auditor
- accepted #audit-wi9-20261221-2-1d6f8a35: round-2 closure accepted after the round-1 fixture-identity and provenance findings were fixed: the committed four-channel fixture now validates as `knowledge-report-v1`, and an independent cold replay reproduces every recorded query count payload=6ca713ef76b7326117bc02c9cd1544be6f335dd03905cf77a7ad004d5b6d5bea ownership=whole-files
  - fixture: `validateKnowledgeReport` now passes; `contentId` recomputes `fact-32d96c3a3a4f758f`, `signal-9450c3a10cb0452e`, `judgment-e65c5291e3b238dd`, and the judgment `inputs` references the fact id.
  - tests/doc-hygiene: the three bound test files → 23/23 pass, 0 fail, exit=0; `check-doc-references` exit=0; `check-doc-timeliness` exit=0; `check-docs-garbled` diagnostic 204 scanned / 5 candidates / 4 likely / 1 needs review (heuristic, none payload files).
  - query counts (fresh replay): correlate output byte-identical; ingest into a fresh DB → 432 accepted / 0 skipped; malformed=0 skipped=0; totals proved=1 measured=429 heuristic=1 judged=1; kind=coverage 1, subject=svc/order 3, scope=module-order 2, channel=judgments 1 (actor+rationale); unknown → 0; two runs JSON-equal; `derivedKnowledgeFor(null)` → honest empty envelope.
  - housekeeping note: the leftover `_tmp/wi9/ko.sqlite` was not rebuilt after the fixture id change and still holds the previous placeholder objects; its projected counts coincide, and the fresh replay above reproduces the recorded evidence with the current fixture (no payload impact).
  - ownership/typecheck: `--snapshot` reproduces payload=6ca713ef76b7326117bc02c9cd1544be6f335dd03905cf77a7ad004d5b6d5bea base=14bc7fcab930bbf588d09425e9ee2964364f7c22 over the 12 declared paths; typecheck exit=2 with only the two in-flight `tests/runtime-corpus.test.ts` errors.

## Deferred But Adjudicated
