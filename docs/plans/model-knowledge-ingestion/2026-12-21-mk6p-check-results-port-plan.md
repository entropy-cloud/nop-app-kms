---
status: active
mission: model-knowledge-ingestion
work-item: M-K6
verify: [test, typecheck]
---

# 2026-12-21-mk6p-check-results-port-plan M-K6 适配移植：check-result 通道接入 main（M-K6）

> Source: `docs/analysis/2026-12-20-model-knowledge-ingestion-convergence.md` §2 裁决 2/§3 步骤 3；roadmap `docs/roadmaps/model-knowledge-ingestion-roadmap.md` M-K6（main 上未勾选的唯一 work item）
> Related: 蓝本 = worktree 分支 `roadmap/model-knowledge-ingestion` 571e0c6 的 M-K6 交付（`tools/knowledge-query/src/{check-results,ingest-check-results}.ts`、`docs/design/model-check-ingestion.md`、测试）；main 基座 = M-K1..K5b（0529e1b/3dc9860/7efb98d）

## Current Baseline

- **main 基座（本计划的工作面，直接在 main checkout 执行）**：M-K1..M-K5b 已落地，typecheck 与测试全绿（2026-12-21 实测：knowledge-query 692 tests / 682 pass / 0 fail / 10 skipped；tools 51/51）。
- main 的 MC findings 输入形状（`analyzed/erp-model/consistency-report.json`，由 `tools/check-model-consistency.mjs` 产出）：findings 为 `{check, severity(error|warn), code, message, backlinks:[{file,entity,field,...}]}`；另有 committed 快照 `docs/reports/model-knowledge-ingestion/consistency-report.json`。
- erp 侧 `check-state-machine-proofs` 机器可读通道：`--report <path>` flag 写确定性 JSON（顶层 `{_generated, models[], summary}`；per-model `{file, bean, states, transitions, checks[]}`；check `{id, label, status, detail}`；字段名 `status`，无 approx/polarity/witness，NOT-APPLICABLE reason 在投影中丢失）。canonical 全量跑法 `npm run check:state-machine-proofs -- --report <path>`（107 模型）；存在 FAIL 时工具 exit=1 属预期基线行为。四态语义权威：`docs/design/fsm-proof-toolchain.md` §8（main 上存在）。
- 蓝本（worktree 分支）已验收设计可直接复用：`model-check-result` 知识对象类型、内容派生身份 `checkResultContentHash`（`mkr-v1`，排除运行时间戳——audit-mk5 P1 教训）、稳定逻辑 sourcePath（`mc-findings:<tool>` / `check-report:<tool>`，规避 WI1 canonicalIdentity 对 sourcePath 的哈希）、诚实四态不折叠、防御性校验（坏行 skipped 登记）、幂等摄取、`GET /v1/model/checks` + MCP `model_checks` 查询面（filter by tool/status/model，未知值诚实空信封）。
- main 的 ApiResponse 形状权威：`docs/architecture/api-response-conventions.md`（/v1 与 MCP 是兼容适配器，不得漂移）。main 的 mc findings 中 check-id 体系（MC-01..05）与四态（PASS/FAIL/NOT-APPLICABLE/VACUOUS-BY-CONSTRUCTION）是两套原生量纲，不互相折叠。
- gitignored 运行时区惯例：`analyzed/`；committed 快照惯例：`docs/reports/model-knowledge-ingestion/`（M-K6 产出的快照副本照此落位）。
- main checkout 存在他人在途未跟踪文件（runtime 工具链 `tools/{ingest,compare,analyze}-runtime.mjs` 等）——**不属于本计划，不得触碰、不得纳入提交**。

## Goals

- 把蓝本的 check-result 通道移植到 main 并适配两种输入：
  - 输入一（适配点）：main MC findings（`{check, severity, code, message, backlinks}`）→ check-result 对象；backlinks 逐条映射为 anchor（kind=resource-path，`vfs:<file>` + entity/field 限定）；severity 原样保留（error|warn）。
  - 输入二（原样）：erp `--report` JSON 投影 → check-result 对象（四态 verbatim）。
- 契约文档 `docs/design/model-check-ingestion.md` 落 main（按 main 两种输入形状重写适配段；身份/诚实语义/erp 兼容指引沿用蓝本结论）。
- 摄取 CLI `tools/knowledge-query/src/ingest-check-results.ts` + `check-results.ts`（解析/校验/对象化/`modelChecksFor` 查询）。
- 查询面：`GET /v1/model/checks` 适配器 + MCP `model_checks` tool + api-catalog 登记 + api-response-conventions 操作行。
- 真实端到端：erp 107 模型全量 `--report` + main consistency-report 同通道入索引，幂等重跑 minted=0，按 tool/status/model 过滤检索验证。
- committed 快照：check 结果汇总副本落 `docs/reports/model-knowledge-ingestion/`（沿 A 惯例）。

## Non-Goals

- 不修改 main 的 K1–K5 实现与在途 runtime 工具链（只读消费其产物）。
- 不修改 nop-app-erp 仓库（只读运行其工具）。
- 不做 check 结果生命周期治理；不做 MC-06/MC-07 增强（收敛文档登记的候选，另行排期）。
- 不引入 worktree 分支的 K1–K3 实现（裁决：不移植）。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/fsm-proof-toolchain.md` §8、`docs/architecture/api-response-conventions.md`、`docs/analysis/2026-12-20-model-knowledge-ingestion-convergence.md`
- Skill Selection Basis: none apply

## Infrastructure And Config Prereqs

- Node >= 25 ESM + pnpm；无外部服务、无 LLM。
- nop-app-erp 源仓只读（`/Volumes/data2/app/nop-app-erp`）；`--report` 产物写本仓 gitignored `analyzed/erp-orm/check-reports/`。
- rollback = 移除新模块/文档 + 删除输出；无数据迁移。

Verification key bindings（from `docs/context/project-context.md`）:

- `test` → `pnpm -C tools/knowledge-query test && node --test tools/tests/*.test.mjs`
- `typecheck` → `pnpm -C tools/knowledge-query run typecheck`

## Phase 1 — 契约文档与 check-results 模块

Targets: `docs/design/model-check-ingestion.md`、`tools/knowledge-query/src/check-results.ts`、`tools/knowledge-query/src/knowledge-objects.ts`（类型扩展）、`tools/knowledge-query/tests/check-results.test.ts`
Skill: none

- [x] Add: 契约文档落 main（按 Current Baseline 两种输入形状重写：main MC findings 映射段 + erp `--report` 投影段；身份 `mkr-v1`、逻辑 sourcePath、诚实四态/两套量纲不折叠、NA reason 投影限制、幂等语义、erp 侧 check-model-consistency 兼容指引；当前时态）。
- [x] Add Decision: main findings 的对象身份字段选取 —— `{check, severity, code, message, backlinks}` 规范化串进 `mkr-v1` 哈希（排除报告级 generatedAt/summary）；实体化锚定：backlinks 的 file/entity/field 逐条映射；record 选择与替代方案于模块头。
- [x] Add: `check-results.ts`（移植 + 适配）：两种输入解析/防御性校验（坏行 skipped 登记）/对象化/`modelChecksFor(tool?, status?, model?)` 查询；`knowledge-objects.ts` 增 `model-check-result` 类型（单行扩展）。
- [x] Add Proof: 单测覆盖 —— 两种输入对象化、身份稳定（两次不同时间戳同内容 → 同 id）、坏输入 skipped、重复内容去重、`modelChecksFor` 过滤与未知值诚实空。

Exit Criteria:

- [x] 行为落地：单测全过；契约文档落 `docs/design/`（当前时态）。
- [x] No owner-doc update required beyond the contract doc itself（本 Phase 的交付物即 owner doc）。（协调者核验：契约文档 docs/design/model-check-ingestion.md 已落地）
- [x] `docs/logs/` — 决策记录在计划/模块头；无其他事项则 "No log entry required"。（协调者核验：Decision 已在 check-results.ts 模块头；Phase 3 聚合日志已覆盖本 WI）

## Phase 2 — 摄取 CLI 与查询面

Targets: `tools/knowledge-query/src/ingest-check-results.ts`、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/mcp.ts`、`tools/knowledge-query/src/api-catalog.ts`、`tools/knowledge-query/tests/check-results-cli.test.ts`、`docs/architecture/api-response-conventions.md`、`tools/knowledge-query/tests/mcp.test.ts`
Skill: none

- [x] Add: 摄取 CLI（`--report <file>` / `--findings <file>` / `--tool <name>` 等蓝本 flag 语义；幂等，内容身份去重）。
- [x] Add: `GET /v1/model/checks` 适配器 + MCP `model_checks` + api-catalog 登记 + `api-response-conventions.md` 操作行与交付段（照 main 现有行文风格）。
- [x] Add Proof: CLI 端到端单测（fixture 产物 → 入索引 → 幂等重跑 minted=0 → 按 tool/status/model 过滤 → ApiResponse 形状 → 诚实空信封）；`mcp.test.ts` tools/list 期望更新；typecheck 通过；存量测试不回归。

Exit Criteria:

- [x] 行为落地：端到端 fixture 流程通过；幂等有回归钉。
- [x] `docs/architecture/api-response-conventions.md` 增补完成（公共契约变更）。
- [x] `docs/logs/` — 无决策性事项则 "No log entry required"。（协调者核验：Phase 3 聚合日志 docs/logs/2026/12-21.md 已落地并含 record-note 结论）

## Phase 3 — 真实端到端与收尾

Targets: `analyzed/erp-orm/check-reports/`（gitignored）、`docs/reports/model-knowledge-ingestion/`（committed 快照）、`docs/logs/2026/`
Skill: none

- [x] Proof: 只读运行 erp `npm run check:state-machine-proofs -- --report analyzed/erp-orm/check-reports/state-machine-proofs.json`（107 模型；exit=1 有 FAIL 属预期基线，以 `--report` 产物为准）→ 摄取；重跑 `tools/check-model-consistency.mjs` → findings 摄取；幂等重跑 minted=0；按 tool/status/model 检索计数记录到 `## Verification`。
- [x] Proof: `pnpm -C tools/knowledge-query test && node --test tools/tests/*.test.mjs` 全绿；typecheck 通过。
- [x] Add: committed 快照副本（check 结果汇总，沿 `docs/reports/model-knowledge-ingestion/` 现有文件风格 + README 行）。
- [x] Add: 抽样复核 —— 3 个 check-result 对象与源产物人工比对（status/detail/backlinks/provenance 一致）。
- [x] Add: `docs/logs/2026/` 落聚合日志条目（含 record-note 评估，结论显式记录）。
- [x] Roadmap M-K6 勾选由协调者验收后执行（不在执行者权限内）。（协调者 lead 已在 main 勾选 roadmap M-K6，随本计划交付提交）

Exit Criteria:

- [x] 真实端到端产出与计数留痕于计划 `## Verification`。
- [x] `docs/logs/2026/` 聚合条目落地。
- [x] Roadmap M-K6 勾选由协调者验收后执行。（同上，协调者已执行）

## Execution

- Executor: exec-mk6p

## Draft Review Record

- dispatch review #review-mk6p-20261221-2c08ae22 to review-mk6p
- 2026-12-21：iteration 1，共识 pass #review-mk6p-20261221-2c08ae22
  - 实测事实：erp `npm run check:state-machine-proofs -- --report /tmp/...` exit=1（64 FAIL 属预期基线），107 模型，投影 `{_generated, models[{file,bean,states,transitions,checks[{id,label,status,detail}]}], summary}` 四态 PASS/FAIL/NOT-APPLICABLE/VACUOUS-BY-CONSTRUCTION（787/64/213/6）——与计划 Current Baseline 逐字段一致。
  - 非阻断附注 1：main `analyzed/erp-model/consistency-report.json` 的 `findings` 顶层是 **按 check 键控的对象**（`{MC-01:[...],...MC-05:[...]}`），非扁平数组；蓝本 `loadConsistencyFindings` 期望 YAML `findings:` 列表 —— 适配必须处理键控容器 + JSON（非 YAML），执行者勿照搬蓝本 loader 结构假设。
  - 非阻断附注 2：MC severity 封闭集须由蓝本 `gap|warning|info` 改为 main 原生 `error|warn`（计划已声明，落地时注意常量/过滤面同步）；backlinks 条目 `{file, entity, field, surface?}` 中 file 是 erp 仓相对路径，`vfs:<file>` anchor 的 entity/field 限定无处安放于 `ObjectAnchor` 结构，须按蓝本惯例落 body 行（`entity:`/`field:`），契约文档适配段应写明。
  - 非阻断附注 3：`test` 绑定的 `node --test tools/tests/*.test.mjs` glob 会连带执行他人在途未跟踪的 runtime 工具链测试（analyze/compare/ingest-runtime，当前 51/51 绿、typecheck 绿）——只读执行不违边界，但其红绿不属本计划控制；若执行时该套件因在途工作变红，须按 scoped 方式记录而非回退或触碰其文件。

## Verification

- pass test exec-mk6p-20261221-1 exit=0 payload=06452521b21dc2c40650e56390b1dab51d5db94dcb794dca4d3c449c5447f12d
  - knowledge-query 703 tests / 693 pass / 0 fail / 10 skipped（既有 skip；基线 682 pass + 本计划新增 11）
  - `node --test tools/tests/*.test.mjs` 51/51 pass（含他人在途 runtime 工具链测试，只读执行，其红绿非本计划控制；本次为绿）
- pass typecheck exec-mk6p-20261221-2 exit=0 payload=06452521b21dc2c40650e56390b1dab51d5db94dcb794dca4d3c449c5447f12d
- payload 06452521b21dc2c40650e56390b1dab51d5db94dcb794dca4d3c449c5447f12d base=7efb98d4056084fffbc7e36ac964917f7edc99cf paths=["docs/architecture/api-response-conventions.md","docs/design/model-check-ingestion.md","docs/logs/2026/12-21.md","docs/plans/model-knowledge-ingestion/2026-12-21-mk6p-check-results-port-plan.md","docs/roadmaps/model-knowledge-ingestion-roadmap.md","docs/reports/model-knowledge-ingestion/README.md","docs/reports/model-knowledge-ingestion/check-results-report.json","tools/knowledge-query/src/api-catalog.ts","tools/knowledge-query/src/check-results.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/ingest-check-results.ts","tools/knowledge-query/src/knowledge-objects.ts","tools/knowledge-query/src/mcp.ts","tools/knowledge-query/tests/check-results-cli.test.ts","tools/knowledge-query/tests/check-results.test.ts","tools/knowledge-query/tests/mcp.test.ts"]
  - `pnpm -C tools/knowledge-query run typecheck` clean
- evidence e2e-check-report exec-mk6p-20261221-3: erp 工具运行（非 KMS gate；exit=1 为存在 FAIL 的预期基线，见续行）
  - erp `npm run check:state-machine-proofs -- --report analyzed/erp-orm/check-reports/state-machine-proofs.json`（/Volumes/data2/app/nop-app-erp 只读）：exit=1 = 64 FAIL 预期基线；107 模型；四态 PASS 787 / FAIL 64 / NOT-APPLICABLE 213 / VACUOUS-BY-CONSTRUCTION 6（与 Draft Review 实测逐字段一致）
- pass e2e-consistency-report exec-mk6p-20261221-4 exit=0
  - `node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --report analyzed/erp-model/consistency-report.json`：MC-01=1981 / MC-05=931（MC-02..04=0），与 M-K3/M-K4 基线一致，无回归
- pass e2e-ingest exec-mk6p-20261221-5 exit=0
  - 首跑 minted=2982 / deduped=1000（3982 行中 1000 行为 artifact 内真实重复内容，抽样核实）；幂等重跑 minted=0 / deduped=3982（内容身份去重回归钉）
- pass e2e-query-filters exec-mk6p-20261221-6 exit=0
  - 总量 2982，counts：PASS 787 / FAIL 64 / NOT-APPLICABLE 213 / VACUOUS-BY-CONSTRUCTION 6 / error 229 / warn 1683
  - tool 过滤：`nop-app-erp:check-state-machine-proofs` 1070；`kms:check-model-consistency` 1912
  - status 过滤：FAIL 64；error 229；VACUOUS-BY-CONSTRUCTION 6（从不折叠为 PASS）
  - model 过滤：`app.erp.ast.dao.entity.ErpAstAsset` 6（error 4 + warn 2）；未知值诚实空：status=gap → total 0（`checks: []`，counts `{}`）
  - 三通道同源：`modelChecksFor` / `GET /v1/model/checks` 适配器 / MCP `model_checks` 共用同一 helper（单测钉）
- pass e2e-sampling exec-mk6p-20261221-7 exit=0
  - 3 对象与源产物逐字段人工比对一致：① ErpApsOperationOrderStateMachine `P1 可达性` FAIL detail=`unreachable: [FINISHED,HOLD,IN_PROGRESS,ON_HOLD,PLANNED]`；② ErpCtRebateAgreementStateMachine `P2 无死锁` VACUOUS-BY-CONSTRUCTION verbatim（detail 为 erp 工具自身投影文本）；③ ErpAstAsset `MC-01/unknown-view-field` error，backlink `vfs:module-assets/erp-ast-web/.../ErpAstAsset.view.xml # entity=app.erp.ast.dao.entity.ErpAstAsset; field=period; surface=grid` 与源 JSON 逐字段一致；provenance sourcePath 为逻辑 id（`check-report:<tool>` / `mc-findings:<tool>`）

## Closure

- dispatch audit #audit-mk6p-20261221-b7e24d19 to audit-mk6p
- accepted #audit-mk6p-20261221-b7e24d19: closure audit pass — payload=06452521b21dc2c40650e56390b1dab51d5db94dcb794dca4d3c449c5447f12d ownership=whole-files
  - Independent re-verification (audit-mk6p): knowledge-query 703 tests / 693 pass / 0 fail / 10 skipped; `node --test tools/tests/*.test.mjs` 51/51; typecheck clean. Roadmap diff = M-K6 tick only; api-response-conventions diff = modelChecks operation row + delivery paragraph only; reports README diff = M-K6 section only; other workstream in-flight files (tools/{ingest,compare,analyze}-runtime.mjs + tests, docs/analysis/README.md + 2026-12-20-2115 record, docs/plans/nop-platform-proof-completion/) untracked and untouched, outside the payload.
  - Substance re-measured: ingest CLI re-run minted=0 / deduped=3982; store total 2982 (PASS 787 / FAIL 64 / NOT-APPLICABLE 213 / VACUOUS-BY-CONSTRUCTION 6; error 229 / warn 1683); tools 1070/1912; ErpAstAsset model filter 6 (error 4 + warn 2); status=gap and unknown tool → honest empty envelope with full counts; proof four-state and MC error|warn unfolded; sample object ko_4b015a85… (ErpAstAsset MC-01/unknown-view-field error, field=period, surface=grid) field-perfect vs source JSON; contract doc maps both input shapes with backlink-qualifier adaptation section, current tense; committed snapshot + README consistent with measured counts; erp check-tool files untouched (pre-existing unrelated erp worktree edits belong to the other roadmap, not M-K6 surfaces).

## Deferred But Adjudicated
