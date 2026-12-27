---
status: active
mission: analysis-capability-supremacy
work-item: M5-WI15
verify: [resource-graph-tests, resource-graph-cli, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1835-m5-wi15-resource-deps-graph-plan `resource-deps` 摄入与对象图补齐

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M5-WI15（Autonomy: plan-first（跨仓触发）; deps: WI10 已交付 e146f48；同源承接 `erp-change-impact` WI7 & WI13 均 `[x]`）；`docs/architecture/knowledge-query.md`
> Related: `tools/ingest-resource-deps.mjs`、`tools/cast-erp-knowledge-objects.mjs`、`tools/export-resource-deps.mjs`（若存在）、`packages/kms-search/src/knowledge-objects.ts`、`docs/design/requirements-traceability-design.md`

## Current Baseline

- 跨仓触发与摄入已已交付（`erp-change-impact` WI7 / WI13）：`analyzed/erp-codegraph/resourceDependencies.ndjson` 29,673 行（`BIZ_REF 15383 / LOADER_REF 10141 / INCLUDE 3935 / ORM_REF 210 / DELTA_OVERRIDE 4 / FLOW 0 / EXPR_REF 0`，`heuristic=false`），`node tools/ingest-resource-deps.mjs --verify --out analyzed/erp-codegraph` exit 0（13 集合）；`tools/cast-erp-knowledge-objects.mjs` 已把 `analyzed/erp-knowledge/knowledge.json` 的 1553 对象 / 3342 类型化链接铸入 `packages/kms-search/index-data/knowledge-objects.sqlite`（7317 对象 / 3342 链接全 resolved / 0 unresolved_refs）。
- 因此 roadmap WI15 原始缺口「`knowledge-objects.sqlite` 0 链接」已由 WI13 消除；**剩余真实缺口**：`resourceDependencies.ndjson` 29,673 条资源依赖边尚未铸入知识对象图作为类型化链接/锚点证据，`degraded-anchor` 210 gaps（历史审计口径）尚未按当前解析面逐条复算与归因；本 WI 交付**只读核验 + 类型化证据链投影**，不重复触发跨仓导出或重写 `analyzed/`。
- 本 WI 标 `plan-first`（跨仓触发已由 WI7 完成，本 WI 只在本仓只读消费 `analyzed/` 与 ERP committed HEAD）；不写 `analyzed/`、不改 sibling 仓、不改 `tools/ingest-resource-deps.mjs` / `tools/cast-erp-knowledge-objects.mjs` 既有口径。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `resource-graph-completion-v1` 报告顶层封闭键 `{schema, runId, resourceDeps, objectGraph, anchors, gaps, summary}`；`runId = rgc- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`resourceDeps` 为 `{path, lineCount, byEdgeType, sourceHead}`；`objectGraph` 为 `{objects, links, resolvedLinks, unresolvedRefs, linkTypes}`（来自只读 `knowledge-objects.sqlite`）；`anchors` 为 `{total, matched, degraded, stale, unresolved}`；`gaps` 为 `{degradedAnchor, unresolvedLink, unimplemented, untested, sample[]}`（`sample[]` 逐条带 `{kind, ref, reason, evidence}`）。
  - `summary` 封闭键 `{zeroLinksResolved, resourceDepsProjected, degradedAnchorRemediated, residualGaps, honestBoundary}`：`zeroLinksResolved: true` 当且仅当 `objectGraph.links > 0 && objectGraph.unresolvedRefs === 0`；`degradedAnchorRemediated` 不得由未解析的 `nop-code:`/`DELTA_OVERRIDE` 冒充为 0，须附残差理由；`residualGaps` 列出按当前解析面仍不能静态判定的 gap 数与原因（禁止把 `degraded-anchor` 洗成 0）。
  - CLI `node tools/resource-graph-completion.mjs [--deps <resourceDependencies.ndjson>] [--db <knowledge-objects.sqlite>] [--out <path>] [--strict] [--out-protected-check]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`--strict` 且 `objectGraph.links === 0` 或 `resourceDeps.lineCount === 0` 或 `anchors.total === 0` exit 1；正常 exit 0。

## Goals

1. 在 `docs/architecture/knowledge-query.md` 增补「Resource-Deps Graph Completion」规范段（现在时），照录 pinned `resource-graph-completion-v1` 封闭契约、零链接已消除与 `degraded-anchor` 诚实残差边界、与 `erp-change-impact` WI7/WI13 的跨路标承接关系（不得改写契约）。
2. 新增只读 `tools/resource-graph-completion.mjs`：核验 `resourceDependencies.ndjson` 29,673 行与 6 类 edgeType 分布、只读 `knowledge-objects.sqlite` 对象/链接/锚点/gap 实测计数、把资源依赖边投影为类型化证据链计数（不复制 29,673 行入库、不伪造已解析链接）、如实登记 `degraded-anchor` 残差与理由；`resource-graph-completion-v1` 封闭报告、确定性、无时间戳、`runId`、拒写 `analyzed/`。
3. `tools/tests/resource-graph-completion.test.mjs` + 合成夹具覆盖零链接 resolved 判定、29,673 行实测分布、锚点/gap 残差诚实登记、零分母 `--strict` fail-loud、确定性与拒写保护；五项 verify 全绿，`node tools/ingest-resource-deps.mjs --verify --out analyzed/erp-codegraph` 仍 exit 0。

## Non-Goals

- 不重新触发 sibling 仓 `resource-deps` 导出、不重写 `analyzed/erp-codegraph/resourceDependencies.ndjson`、不重建 `knowledge-objects.sqlite` 内容（只读查询）。
- 不修改 `tools/ingest-resource-deps.mjs`、`tools/cast-erp-knowledge-objects.mjs`、`erp-change-impact-roadmap.md` WI7/WI13 勾选。
- 不把 `degraded-anchor` 或 `DELTA_OVERRIDE` 4 vs 32 未解析差值粉饰为已消除。

## Task Route

- Type: `architecture verification + implementation`（跨路标承接完成与诚实残差核验）
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`analyzed/erp-codegraph/resourceDependencies.ndjson`、`packages/kms-search/index-data/knowledge-objects.sqlite`、`docs/design/requirements-traceability-design.md`、`tools/tests/fixtures/resource-graph-completion/`；输出写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `resource-graph-tests` = `node --test tools/tests/resource-graph-completion.test.mjs`
  - `resource-graph-cli` = `node tools/resource-graph-completion.mjs --out _tmp/wi15/completion.json`
  - `ingest-verify` = `node tools/ingest-resource-deps.mjs --verify --out analyzed/erp-codegraph`
  - `kq-tests` = `pnpm -C packages/kms-search run typecheck && pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1835-m5-wi15-resource-deps-graph-plan.md`

## Phase 1 — 规范增量与承接登记

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Resource-Deps Graph Completion」规范段（现在时），照录 Current Baseline 的 `resource-graph-completion-v1` 封闭契约、零链接消除与 `degraded-anchor` 残差诚实纪律、`erp-change-impact` WI7/WI13 承接边界（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — 只读完成度核验工具

Targets: `tools/resource-graph-completion.mjs`, `tools/tests/fixtures/resource-graph-completion/{valid,empty}.json`
Skill: none

- [x] Add: `resourceDependencies.ndjson` 行数与 edgeType 分布、`knowledge-objects.sqlite` 对象/链接/锚点/gap 只读统计、类型化证据链投影计数、`degraded-anchor` 残差归因、`resource-graph-completion-v1` 封闭报告、`runId`/确定性/拒写 `analyzed/` 与 CLI exit 表。
- [x] Proof: 真实数据面与合成夹具实跑。

Exit Criteria:

- [x] `zeroLinksResolved` 仅依实测；`degraded-anchor` 不伪造归零；`analyzed/` 零写入。

## Phase 3 — 测试与日志

Targets: `tools/tests/resource-graph-completion.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/resource-graph-completion.test.mjs` 覆盖零链接 resolved、29,673 分布、锚点/gap 残差、零分母 strict、确定性与拒写保护；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 六项 verify 命令全 exit 0。

Exit Criteria:

- [x] 六项 verify 命令全绿；`analyzed/` 与 sibling 仓零改动；既有工具字节不变。

## Execution

- Executor: exec-wi15

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1835-m5-wi15-resource-deps-graph-plan-1-7c4e9b21 to review-wi15
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1835-m5-wi15-resource-deps-graph-plan-1-7c4e9b21
  3 阶段单结果面、冷启动自足：Current Baseline 照录 pinned `resource-graph-completion-v1` 封闭契约（封闭报告/摘要键、`runId=rgc-+sha256(canonicalJson(input))[0:16]` 无时间戳、CLI exit 2/1/0 表）且 Phase 1 只能照录不得改写契约；诚实登记 WI13 已消除 `knowledge-objects.sqlite` 0 链接（实测 7317 对象 / 3342 resolved 链接 / 0 unresolved_refs）与 29,673 条 `resourceDependencies.ndjson` 边（实测 `BIZ_REF 15383 / LOADER_REF 10141 / INCLUDE 3935 / ORM_REF 210 / DELTA_OVERRIDE 4`），`degraded-anchor` 210 残差不洗零并交 `Deferred But Adjudicated`；六项 verify 键绑定真实命令并含 `kq-tests`；保护面明确 `analyzed/` 与 sibling 仓只读、既有 ingest/cast 工具不变；deps WI10 `[x]`、`erp-change-impact` WI7/WI13 `[x]`；无反偷懒禁语；格式门 receipt integrity PASS。

## Verification

- pass resource-graph-tests wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- pass resource-graph-cli wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- pass ingest-verify wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- pass kq-tests wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- pass doc-checks wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- pass plan-status-check wi15-rgc-6cbd8624a27fa683 exit=0 payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370
- payload 232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370 base=5af4706c7e0967594a74208adfe52a5da4981d93 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1835-m5-wi15-resource-deps-graph-plan.md","tools/resource-graph-completion.mjs","tools/tests/fixtures/resource-graph-completion/empty.json","tools/tests/fixtures/resource-graph-completion/valid.json","tools/tests/resource-graph-completion.test.mjs"]

## Closure

- dispatch audit #audit-wi15-2026-12-27-1835-m5-wi15-resource-deps-graph-plan-1-9f4c21a7 to audit-wi15
- accepted #audit-wi15-2026-12-27-1835-m5-wi15-resource-deps-graph-plan-1-9f4c21a7: independent closure audit PASS — 全量复跑六项 verify 命令 exit 0（10/10 单测、29,673 行、7317 对象 / 3342 resolved 链接 / 0 unresolved_refs、anchors 9887 degraded 诚实残差、ingest-verify 13 集合、kq-tests 801 pass / 11 skipped / 0 fail、npm run check:docs 绿）；owner doc 现在时逐字照录 pinned `resource-graph-completion-v1` 契约，实现满足封闭键/`rgc-+sha256(canonicalJson(input))[0:16]`/无时间戳/SQLite readOnly/拒写 `analyzed/` exit 2/strict 零分母 exit 1/CLI exit 2·1·0；analyzed/、sibling 仓、knowledge-objects.sqlite、ingest/cast 工具与 golden fixtures 零改动，payload=232dcb00927b8a97a75b241c11516b3a9f13eee7aa16654ed78aca5b8dddb370 ownership=whole-files #audit-wi15-2026-12-27-1835-m5-wi15-resource-deps-graph-plan-1-9f4c21a7
  Record-note 评估：无 `docs/bugs/` bug note（实现与核验均按既有契约首轮落地，无产品回归或活缺陷；9887 absent-fingerprint 锚点、210 ORM_REF 与 4 DELTA_OVERRIDE 是跨仓解析面残差，已由本 plan Deferred 如实承接）；无 `docs/lessons/` lesson（只读投影、诚实残差登记与拒写保护均为 WI7/WI13/requirements-traceability-design 既有纪律的直接落实，未出现新的跨会话重复错误模式）。

## Deferred But Adjudicated

### degraded-anchor 210 历史缺口的跨仓实体修复

- Classification: `out-of-scope improvement`（跨仓 `nop-code:` 解析器/DELTA_OVERRIDE 适配器裁决）
- Why Not Blocking Closure: 本 WI 交付完成度实测与诚实残差登记；将历史 210 `degraded-anchor` 逐条实体修复需跨仓解析器变更与独立裁决。
- Successor Required: `yes` (跨仓解析器与适配器裁决计划)
