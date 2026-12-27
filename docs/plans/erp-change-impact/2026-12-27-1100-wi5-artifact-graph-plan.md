---
status: active
mission: erp-change-impact
work-item: M2-WI5
verify: [artifact-graph-tests, artifact-graph-build, artifact-graph-determinism, artifact-graph-walk, kq-typecheck, kq-tests, doc-checks]
---

# 2026-12-27-1100-wi5-artifact-graph-plan 统一工件图 `erp-artifact-graph-v1`（派生边表）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.11、§4.1、§6 E-5；裁决 `docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`（WI5 条件）；owner doc `docs/architecture/knowledge-query.md` §Derived Artifact Graph（已落裁决）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI5；WI4 闭环审计 P2 残余（resolutionTier 与 epistemic 词表细分）在本 plan 落地

## Current Baseline

- 裁决（2026-12-27 双 agent 共识 allow-with-conditions）：独立派生存储（packages/kms-search/src/tables.ts 独立 DDL + 单事务 wholesale replace，仿 `NOP_RESOURCE_SCHEMA`（`tables.ts:113-130`）/ `replaceNopResources`（`store.ts:372`，Store 方法）先例）；**不细化 `nop_resource_edges`**；构建器 join-only（不读源码、不解析 XPL/Java）；逐边 `provenance`（structural/name-match/platform-rule）+ `epistemic`（对齐 `docs/design/knowledge-surface-epistemics.md` 通道：structural ≤ measured；name-match 恒 heuristic 且查询可过滤）；确定性可重建（幂等 id、整表替换、无增量手改）；构建器不得写/改 `nop_resources`/`nop_resource_edges`；owner doc 已落 §Derived Artifact Graph。
- 可用输入数据面（全部只读）：`analyzed/erp-orm/`（481 实体/1208 关系/293 字典）、`analyzed/erp-model/`（368 三件套）、`analyzed/erp-assembly/`（actions 220 / beans 1678）、`analyzed/erp-config/`（433 键）、`analyzed/erp-string-bindings/`（636 边：action-bean/action-action/view-action/feature-action，resolutionTier 144/126/55）、`analyzed/erp-feature-registry/`（135 特性/986 用例）、`analyzed/erp-codegraph/`（symbols/calls/inheritances）、`analyzed/erp-knowledge/`（1553 对象/3342 链接）。
- 审计 §2.11 矩阵：16 类候选节点 / 11 类候选边；13 处「仅名字匹配」对齐点分布在 9 个工具（audit §4.1）；`packages/kms-search/src/graph.ts` `EDGE_KINDS` 10 种、`mergeGraphs`/`loadConfigGraph` 为既有图装载路径。
- WI4 闭环审计 P2 残余：string-bindings 各 resolutionTier 目前共用 `epistemic:'measured'`，tier 区分仅靠 resolutionTier——本 plan 在工件图边词表中落地更细的 epistemic 口径（structural 字面量边 = measured；naming/codegen 约定解析边 = name-match（heuristic）；平台规则推导边 = platform-rule），并在 string-bindings 数据面重新投影时逐边保留 tier 信息。

## Goals

1. 构建器 `tools/build-artifact-graph.mjs`：join 上述数据面，产出节点表 + 边表（`erp-artifact-graph-v1` schema：16 类节点 / 11 类边词表，逐边 provenance + epistemic + unresolved 显式），确定性输出。
2. 存储接线：`packages/kms-search/src/tables.ts` 新增独立 `ARTIFACT_GRAPH_SCHEMA`（own DDL）+ 单事务 wholesale replace + 只读 loader，接入既有 `mergeGraphs` 导航路径；`nop_resources`/`nop_resource_edges` 零接触。
3. 验收（audit E-5）：§2.11 矩阵每个 ◐ 至少一条边进图；name-match 边全部标 name-match 且查询可过滤；图可从「一个字段」走到「显示它的页面、读写它的方法、校验它的字典」。

## Non-Goals

- 不做 WI9 的 MCP 工具面 / `/v1/traceability/impact` 工件起点扩展（仅要求图可通过既有 graph 导航面可达）。
- 不做变更模式库（WI6）、召回基准（WI8）；不写 `nop_resources`/`nop_resource_edges`；不改既有数据面包 schema。
- 不解析源码；不引入新的启发式匹配（join 规则仅限各数据面已登记的口径；name-match 边复用源面已有的名字匹配事实并如实降级 heuristic）。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md` §Derived Artifact Graph（本 plan 内补充实现细节：DDL、replace、loader、词表、重建命令，同一改动）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`、`docs/design/knowledge-surface-epistemics.md`（epistemic 通道权威）。
- Audit anchor: 同 Source。

## Infrastructure And Config Prereqs

- Node >= 25；kms-search 侧用既有 `node:sqlite` 与 `Database` 封装（tables.ts 先例）；无新依赖。
- verify 键 → 真实命令绑定（执行期已修正，2026-12-27）：artifact-graph-tests=`node --test tools/tests/artifact-graph.test.mjs`；artifact-graph-build=`node tools/build-artifact-graph.mjs --analyzed analyzed --db packages/kms-search/index-data/artifact-graph.sqlite --verify`（db 路径修正：kms-search 实际 index db 是 `index-data/kb.sqlite`，但 corpus 重建经 `store.ts` `rebuildAtomically` 以 tmp 文件整表换入——artifact 表若落在 kb.sqlite 内会被索引重建整库抹除，故按 prereq 预案选择同目录独立 db 文件 `artifact-graph.sqlite`；构建器经 `openStore` 打开，绝不裸 `DatabaseSync`）；artifact-graph-determinism=`node tools/build-artifact-graph.mjs --analyzed analyzed --db _tmp/wi5-det/a.sqlite --verify && node tools/build-artifact-graph.mjs --analyzed analyzed --db _tmp/wi5-det/b.sqlite --verify && node --input-type=module -e "import {DatabaseSync} from 'node:sqlite';const d=p=>{const db=new DatabaseSync(p,{readOnly:true});const r=JSON.stringify({n:db.prepare('SELECT id,type,label,source_ref FROM artifact_nodes ORDER BY id').all(),e:db.prepare('SELECT id,from_id,to_id,edge_kind,via,provenance,epistemic,unresolved FROM artifact_edges ORDER BY id').all()});db.close();return r};process.exit(d('_tmp/wi5-det/a.sqlite')===d('_tmp/wi5-det/b.sqlite')?0:1)"（exit 0 = 两库逐行一致）；artifact-graph-walk=`node tools/artifact-graph-walk.mjs --db packages/kms-search/index-data/artifact-graph.sqlite`（三跳/多跳 walk 断言 CLI，Phase 3 落地）；kq-typecheck=`pnpm -C packages/kms-search run typecheck`；kq-tests=`pnpm -C packages/kms-search run test`；doc-checks=`node tools/check-doc-references.mjs`。

## Phase 1 — 构建器与节点/边抽取

- [x] Add: `tools/build-artifact-graph.mjs`（只读 join；`--analyzed <dir> [--db <sqlite>] [--verify] [--json]`）：从 8 个数据面抽取节点（16 类词表全数有数据）与 11 类边（10 类有数据；`delta-overrides` 如实 0——model 面 delta view col 与 base col 无共享 (entity, grid, col) 键，inputs-absent 标注，不造）。
- [x] Decision: 边的 provenance/epistemic 判定表（已落地 `stringBindingEpistemic` + 面内 join 判定）：string-bindings tier 映射穷尽 fail-fast（xbiz-declared=structural/measured，bizmodel-annotation=name-match/heuristic，codegen-crud=platform-rule/heuristic；311 条无 tier 字面量边=structural/measured；未映射 tier 抛错拒构）；跨面名字/路径 join（bean→java-class、config-key→java-class tested-by、view-col delta 配对）= name-match/heuristic；面内声明的结构化引用（dict ormRefs→field、feature→tc、xmeta/view source.entity+field、xbiz permissions→grants、codegraph calls/inheritances/symbol containment）= structural/measured。幂等 id = `ag-` + sha256(from|kind|to|via) 前 16 位。
Exit criteria:
- [x] Proof: 构建成功且报告给出每类节点/边计数与 inputs-absent 清单；`--verify` 过 schema 自检。实测：103,040 节点 / 183,117 边 / 249 条 unresolved 边；inputs-absent = `edge-kind:delta-overrides`（唯一缺席项，16 类节点全数有数据）。
- Skill: none

## Phase 2 — 存储接线（独立 DDL + wholesale replace + loader）

- [x] Add: `packages/kms-search/src/tables.ts` 新增 `ARTIFACT_GRAPH_SCHEMA`（`artifact_nodes` / `artifact_edges` / `artifact_graph_meta`，独立于 `nop_*` 与 `knowledge_object_*`，零交叉外键）+ `ensureArtifactGraphTables` + `Store.replaceArtifactGraph`（`store.ts`，单事务 wholesale replace）+ 只读 mtime 缓存 loader `loadArtifactGraph`（`graph.ts`），接入 `loadConfigGraph` 的 `mergeGraphs` 导航路径；`EDGE_KINDS` additive 增加 11 个 artifact 边 kind；name-match 边经 loader 映射为 `confidence:'heuristic'` + `library:'name-match'` 可过滤标签（既有 `filterEdgesForLibrary` 同法过滤；measured 边不带标签全库可见）。
- [x] Decision: schema DDL 落 `tables.ts`；wholesale replace 落 `store.ts` 的 `Store` 方法（含 busy_timeout/schema-init 语义，构建器经 `openStore` 打开）；构建器经 Node 25 type-stripping 直接 import 包 src 导出（`openStore`/`ARTIFACT_GRAPH_SCHEMA_VERSION`，实测可行）；knip 基线不属验证基线（project-context 明示 `run check` 出 baseline），新导出面已记录于 owner doc；构建器对 `nop_resources`/`nop_resource_edges` 零写入（测试哨兵断言两表恒空）。
Exit criteria:
- [x] Proof: `kq-typecheck` / `kq-tests` 绿（kq-tests 实测 800 tests / 789 pass / 11 skipped / 0 fail）；既有表 DDL 零改动（tables.ts 仅追加 ARTIFACT_GRAPH_SCHEMA 段，NOP_RESOURCE_SCHEMA / KNOWLEDGE_OBJECT_SCHEMA / store SCHEMA 原文未动，diff 审查）；空输入 fail-before-replace 由测试断言（既有图不被清空）。
- Skill: none

## Phase 3 — 验收 walk、测试与收尾

- [x] Add: `tools/tests/artifact-graph.test.mjs`：夹具（迷你数据面子集）覆盖节点/边抽取、epistemic 判定表（含未映射 tier fail-fast）、id 幂等 + 确定性输出（deepEqual 双构建）、unresolved 显式（unresolved=1 落库）、name-match 可过滤（loader 侧 library 标签）、空输入 fail-before-replace（既有图不被清空）、裁决条件 6 哨兵（nop_* 两表恒空）。8/8 pass。
Exit criteria:
- [x] Proof: 三跳 walk 断言（audit E-5 验收）：从某 orm-field 出发可达显示它的 view-col（displays）、读写它的 java-method（calls/bindings join）、校验它的 dict（validates-by-dict）——命令在 prereq 修正后实跑。
- [x] Proof: 三跳 walk 断言实跑通过（`orm-field:…ErpAstAssetCapitalization.docStatus`：displays 1 跳 → view-col；validates-by-dict 1 跳 → dict:erp/doc-status；java-method 5 跳经 page→binds-by-name→xbiz-action→injects→bean→derives-from→java-method，exit 0）。display 与 dict 两腿要求为被走字段直接边（walk CLI 判定），method 腿为审计的多跳 join。
- [x] Proof: §2.11 每个 ◐ 机制对照（入报告）：M5 动作三处声明 → binds-by-name(469)+injects(141)+derives-from bean-class；M9 IoC 装配 → injects(141)+bean(1646)；M10 虚分派/钩子 → overrides(1038)+calls(88,112)；M3 页面烘焙 → displays(14,119, view-col/page→orm-field)；M11 状态轴联动 → state-transition 节点(5)入图；M4 影子实体 → orm-entity(368) 与 xmeta-prop(9,000) 的 derives-from 覆盖差集可查；M2 x:extends 层叠 → displays 边携带 view col layer 信息，delta-overrides 词表就位但当前面无 (entity,grid,col) 基键可配对——如实 0（Deferred 条款预裁）。owner doc §Derived Artifact Graph 已补实现细节（DDL/replace/loader/词表/计数/重建命令，现在时）；log 记录 + record-note 评估见当日 log。
- Skill: none

## Execution

- dispatch (execution) to exec-wi5
- Executor: exec-wi5

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-f6eff1c1 to review-wi5
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-f6eff1c1

## Verification

- (键→命令绑定见 Infrastructure And Config Prereqs；本节仅追加 pass/dispatch 回执)
- pass artifact-graph-tests wi5-tests-1 exit=0
- pass artifact-graph-build wi5-build-1 exit=0
- pass artifact-graph-determinism wi5-det-1 exit=0
- pass artifact-graph-walk wi5-walk-1 exit=0
- pass kq-typecheck wi5-tc-1 exit=0
- pass kq-tests wi5-tests-2 exit=0
- pass doc-checks wi5-doc-1 exit=0

Receipt evidence（wi5 回执明细，非 pass 行）: wi5-tests-1 = `node --test tools/tests/artifact-graph.test.mjs` 8/8 pass；wi5-build-1 = nodes=103040 edges=183117 unresolved=249 → `packages/kms-search/index-data/artifact-graph.sqlite`；wi5-det-1 = 双构建 artifact_nodes/artifact_edges 逐行一致（dump 81,828,976 字节相等）；wi5-walk-1 = `orm-field:app.erp.ast.dao.entity.ErpAstAssetCapitalization.docStatus` 三腿满足（displays 1 跳 / validates-by-dict 1 跳 / java-method 5 跳）；wi5-tc-1 = `pnpm -C packages/kms-search run typecheck` 绿；wi5-tests-2 = 800 tests / 789 pass / 11 skipped / 0 fail；wi5-doc-1 = 359 active docs，classifications 正常。

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-c7e99734 to audit-wi5
- accepted #audit-r1-2026-12-27-1100-wi5-artifact-graph-plan-1-c7e99734: independent closure audit PASS — all 7 WI5 ruling conditions re-verified against source and live db (independent `ARTIFACT_GRAPH_SCHEMA` DDL + single-txn `Store.replaceArtifactGraph` via `openStore`, builder join-only over the 8 analyzed faces with exhaustive fail-fast tier map, zero `nop_*` writes confirmed in source + sentinel test + empty-table check, name-match edges 100% heuristic and loader-tagged `library:'name-match'` filterable); all 7 verify keys re-run green by the auditor (artifact-graph-tests 8/8, build --verify 103,040/183,117/249, determinism double-build exit 0, walk three-leg exit 0, kq-typecheck, kq-tests 800/789 pass/0 fail/11 skipped, doc-checks); deviations (separate `artifact-graph.sqlite` file — kb.sqlite swapped wholesale by `rebuildAtomically`; dropped --recipe/--id) recorded with valid rationale; `plan-status --check` receipt integrity PASS. Auditor note (P3, non-blocking): log narrative cites "name-match 边（384）" which counts only the string-binding-derived subset (binds-by-name 123 + tested-by 261); full db name-match total is 1,274 (incl. 890 derives-from bean-class) — claim substance (all heuristic + filterable) holds for the full set.
## Deferred But Adjudicated

- 16 类节点/11 类边词表若实测某类在现有数据面上无任何来源 → 如实 0 并标注 inputs-absent，不造数据；词表增补属后继（reopening event: 新数据面接入时）。
- WI4 遗留的 string-bindings 包内 epistemic 细分不在本 plan 改包 schema（裁决：不改既有 analyzed/ 包）；细分在工件图投影层落地——reopening event: 若投影层 tier 映射不足以支撑查询过滤，另立调整。
