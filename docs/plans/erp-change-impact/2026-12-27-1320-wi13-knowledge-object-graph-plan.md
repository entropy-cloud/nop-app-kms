---
status: active
mission: erp-change-impact
work-item: M2-WI13
verify: [cast-tests, cast-real, graph-navigation, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1320-wi13-knowledge-object-graph-plan erp-knowledge 对象与链接铸入对象图（audit E-12 第 2 步 / K-12）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.8、§6 E-12；`docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md` K-12
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI13（deps: WI11 已完）；owner doc `docs/architecture/knowledge-query.md`

## Current Baseline

- `analyzed/erp-knowledge/knowledge.json`（WI11 重摄入，源提交 `f7ca276d`）：**1553 对象 / 3342 条 `typedLinks`**，六族 `DOC 392 / FEAT 135 / TC 986 / ISSUE 32 / RUN 3 / ANN 5`；封闭八型链接词表 `covers / covered-by / tracks / tracked-by / evidenced-by / evidence-for / annotates / documented-in`（`tools/ingest-knowledge-export.mjs:46-49`）。对象含 `id`、`family`、`payload`、`anchors`、`provenance`、`contentHash`、`sourceCommit`、`schemaVersion`、`typedLinks`。
- `packages/kms-search/src/knowledge-objects.ts` 的 `KNOWLEDGE_OBJECT_TYPES`（11 类，无 DOC/FEAT/TC/ISSUE/RUN/ANN）与 `TYPED_LINK_TYPES`（7 类：`derived-from | implements | verifies | supersedes | affects | cites | depends-on`，**无知识包八型**）；`knowledge-objects.sqlite` 实测 `knowledge_objects` 含 `model-check-result 5529 / workitem 107 / derived-knowledge 87 / plan 32 / governance-state 8 / test-result 1`，**总链接 0 行**。
- 契约与先例：`docs/architecture/knowledge-query.md` §Typed Knowledge Objects（内容寻址 `ko_` + 32-hex、诚实信封：目标不存在或自链写 `resolved=0` + `unresolvedLinks`，不静默丢弃；`T5` 已为 `derived-knowledge` 做过精确引用连接）。
- 冻结约束：`analyzed/` 为 gitignored protected research-only 数据，本 plan **只读消费**；`packages/kms-search/index-data/knowledge-objects.sqlite` 为可再生成索引库（本 plan 的唯一持久化写入目标），既有 5764 个对象不得被删除或改写。
- 基线验证（真实）：`pnpm -C packages/kms-search test` 808/797 pass/11 skip/0 fail；`npm run check:docs` 绿；`node tools/ingest-knowledge-export.mjs --recipe feature-coverage --id FIN-VOUCHER-001` 绿（recipe 可查但不在对象库/图）。

## Goals

1. **additive 类型词表扩展**：在 `packages/kms-search/src/knowledge-objects.ts` 扩展 `KNOWLEDGE_OBJECT_TYPES`（增 `erp-doc / erp-feature / erp-test-case / erp-issue / erp-run / erp-annotation` 六类）与 `TYPED_LINK_TYPES`（增知识包八型），保持既有 11 类 + 7 型不变、不重排既有位置（冻结夹具与既有测试不受影响）。
2. **确定性铸造工具** `tools/cast-erp-knowledge-objects.mjs`：只读 `analyzed/erp-knowledge/knowledge.json`，经 `KnowledgeObjectStore.put()` 逐对象写入 `packages/kms-search/index-data/knowledge-objects.sqlite`（或 `--db` 指定临时库），逐条 `typedLinks` 按目标存在性写 `resolved=true/false` + 诚实 `unresolvedLinks`，逐字节幂等（重跑不增殖对象/链接），不写 `analyzed/`。
3. **K-12 验收**：`FIN-VOUCHER-001` 等 FEAT 节点进入 `knowledge_objects` 并可通过链接查到其 `covers` 的 TC / `documented-in` 的 DOC；`knowledge_object_links` 真实链接数 > 0（目标 3342 条按存在性如实 resolved/unresolved，逐条可核对）；既有 5764 个对象零丢失、零改写。
4. **链接映射诚实性**：八型知识包链接到本库 `ko_` id 的映射确定性（源 `id` → `ko_` id 查表），所有 3342 条链接**不得静默丢弃**（实测 3342 条目标全部在包内，预期全 resolved；目标不在库内时按 `KnowledgeObjectStore` 诚实信封写 `resolved=0` 并计入 `unresolvedLinks`）。

## Non-Goals

- 不修改 `analyzed/` 任何文件；不改 `kb.sqlite` / `artifact-graph.sqlite` 的既有图结构；不重建语料索引。
- 不改 WI11 知识包、WI4/WI5/WI6/WI8/WI10/WI12 的任何产物。
- 不做 AI 语义评分、不调用 LLM、不解析 ERP Java/XPL 源码。

## Task Route

- Type: `implementation-only change`（对象库类型词表 additive 扩展 + 离线铸造工具 + 图导航验证）
- Owner Docs: `docs/architecture/knowledge-query.md`（§Typed Knowledge Objects 补六类对象与八型链接、铸造口径，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit E-12 第 2 步；assessment K-12

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；ERP 仓只读（本 plan 不直接读 ERP，仅消费 WI11 产物）。
- 目标库 `packages/kms-search/index-data/knowledge-objects.sqlite` 与 blob 根 `packages/kms-search/index-data/blobs`；支持 `--db <path> --blobs <dir>` 指向临时副本用于幂等/隔离测试，正式落库为默认路径。
- verify 键 → 真实命令绑定：
  - `cast-tests` = `node --test tools/tests/cast-erp-knowledge-objects.test.mjs`
  - `cast-real` = `node tools/cast-erp-knowledge-objects.mjs --db packages/kms-search/index-data/knowledge-objects.sqlite`（真实落库 + 第二次重跑字节幂等计数校验）
  - `graph-navigation` = `node tools/cast-erp-knowledge-objects.mjs --verify-navigation FIN-VOUCHER-001`（断言 FEAT 对象在库、`covers` TC / `documented-in` DOC 链接可达、既有对象数不减）
  - `kq-tests` = `pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1320-wi13-knowledge-object-graph-plan.md`

## Phase 1 — 对象库类型词表 additive 扩展与封闭集重基线

Targets: `packages/kms-search/src/knowledge-objects.ts`, `packages/kms-search/tests/knowledge-objects.test.ts`, `tools/tests/cast-erp-knowledge-objects.test.mjs`
Skill: none

- [x] Add: `KNOWLEDGE_OBJECT_TYPES` 追加 `erp-doc / erp-feature / erp-test-case / erp-issue / erp-run / erp-annotation`；`TYPED_LINK_TYPES` 追加知识包八型 `covers / covered-by / tracks / tracked-by / evidenced-by / evidence-for / annotates / documented-in`；不改动既有项的次序与语义，既有对象/链接验证路径保持。
- [x] Fix: `packages/kms-search/tests/knowledge-objects.test.ts:497-517` 的 `TYPED_LINK_TYPES` 精确七型封闭集断言更新为扩展后的 15 型封闭集（**有意的契约重基线**，不是退化；其它既有断言与用例不删不改）。
- [x] Proof: `cast-tests` 断言既有 11 类 + 7 型仍在原位、新增 6 类 + 8 型可通过 `put()` 合法写入，非法类型仍被拒。
Exit Criteria:
- [x] 词表 additive 扩展与封闭集测试重基线完成，`pnpm test` 全绿（808 基线用例均通过，唯一断言变更是 15 型封闭集重基线）。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — 确定性铸造工具与诚实链接

Targets: `tools/cast-erp-knowledge-objects.mjs`, `tools/tests/cast-erp-knowledge-objects.test.mjs`
Skill: none

- [x] Add: `tools/cast-erp-knowledge-objects.mjs` 只读 `analyzed/erp-knowledge/knowledge.json`；按 `family` 映射到六类新 `ObjectType`，由 `id` 建立确定性 `ko_` id 查表（以 `KnowledgeObjectStore.put()` 的 `deriveObjectId` 为准，先按稳定 `sourcePath`/`producer`/`contentHash`/`body` 规则落对象再回填 id 映射）；逐条 `typedLinks` 映射到 `TYPED_LINK_TYPES`；因 `put()` 对已存在内容寻址 id 短路且不追加链接，重跑/已存在对象的链接须经 `KnowledgeObjectStore.addLink()` 幂等 attaching；目标存在写 `resolved=true`、不存在写 `resolved=0` + `unresolvedLinks`（真实包 3342 条目标全在包内，预期全 resolved，未解析路径仍须实现），**3342 条零丢弃**；重跑幂等（对象数、链接数、内容哈希不变）。
- [x] Proof: `cast-tests` 夹具库断言确定性、幂等、诚实 unresolved、既有对象保持；`cast-real` 对真实库两次重跑计数一致。
Exit Criteria:
- [x] 1553 对象 / 3342 链接全部铸造或如实 unresolved；重跑幂等；`analyzed/` 零写入。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — K-12 图导航验收

Targets: `tools/cast-erp-knowledge-objects.mjs`, `tools/tests/cast-erp-knowledge-objects.test.mjs`
Skill: none

- [x] Add: `--verify-navigation <featureId>`：以 `FIN-VOUCHER-001` 为默认代表，断言 FEAT `ko_` 对象存在、沿 `covers` / `documented-in` / `evidence-for` 能走到对应 TC / DOC 对象、`knowledge_object_links` 非空且 `resolved` 统计如实输出；既有 5764 对象数不减。
- [x] Proof: `graph-navigation` exit 0 且输出可复算的邻居计数与代表 `ko_` id；`kq-tests` 回归绿（含对象库与冻结夹具）。
Exit Criteria:
- [x] `FIN-VOUCHER-001` 进入图导航并可走到 TC/DOC；既有对象零丢失。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — owner doc 与回归

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Fix: owner doc §Typed Knowledge Objects 补六类 erp 对象、八型知识包链接与 `cast-erp-knowledge-objects` 铸造/诚实 unresolved 口径（现在时）；当日 log 追加含 record-note 评估（bug note / lesson）。
Exit Criteria:
- [x] `cast-tests` / `cast-real` / `graph-navigation` / `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0；`analyzed/` 与既有对象零破坏。
- [x] owner doc 与日志对齐；映射与未解析口径如实记录。

## Execution

- Executor: exec-wi13

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-2-bfae6a38 to review-wi13
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-2-bfae6a38

## Verification

- pass cast-tests wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- pass cast-real wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- pass graph-navigation wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- pass kq-tests wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- pass doc-checks wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- pass plan-status-check wi13-8b0a1c42 exit=0 payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6
- payload f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6 base=665cea81e8f820ad951226a471c33ff165c5e1d1 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1320-wi13-knowledge-object-graph-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","packages/kms-search/src/knowledge-objects.ts","packages/kms-search/tests/knowledge-objects.test.ts","tools/cast-erp-knowledge-objects.mjs","tools/tests/cast-erp-knowledge-objects.test.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-1-7c4e9b21 to audit-wi13
- accepted #audit-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-1-7c4e9b21: 6/6 verify keys re-run exit 0 (cast-tests 8/8; cast-real two idempotent runs created=0/linkRows=3342; graph-navigation FIN-VOUCHER-001 covers 19 TC + documented-in 1 DOC + evidenced-by 18 RUN; kq-tests 808/797 pass/11 skip/0 fail; doc-checks green; plan-status-check receipt integrity PASS); independently verified 1553 erp objects / 3342 resolved links with exact source-matched kind counts, 5764 pre-existing objects intact, analyzed/erp-knowledge/knowledge.json sha256 42ac2dd957eeff93d265d0ecfc95c5da69982f1e8ed3b1cfdbd42661e8d02a98 unchanged, additive 16-type / 15-link vocabularies with sole 15-type closed-set test re-baseline, current-tense owner doc, all Phase checkboxes [x], Executor: exec-wi13, log entry with record-note evaluation; passes closure audit; payload=f3e0c8ea60f56b4801e03343774f099dc2195baa931ca9eec69731ee5bfd6af6 ownership=whole-files #audit-r1-2026-12-27-1320-wi13-knowledge-object-graph-plan-1-7c4e9b21

## Deferred But Adjudicated

### 知识包链接到 artifact-graph / codegraph 节点的跨图锚定

- Classification: `watch-only residual`
- Why Not Blocking Closure: K-12 要求的是知识包对象与类型化链接进对象库/图导航；`anchors`（entity/featureId/registry）的跨图精确解析属 K-12 之外的进一步接合，本 plan 不凭名字猜测跨图边。
- Successor Required: `no`
