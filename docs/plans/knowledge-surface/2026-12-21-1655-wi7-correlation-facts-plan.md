---
status: active
mission: knowledge-surface
work-item: M2-WI7
verify: [test, doc-hygiene]
---

# 2026-12-21-1655-wi7-correlation-facts-plan M2-WI7 跨产物关联面：join 六个独立产物，产出可查询的关联事实

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M2-WI7（deps: WI6）
> Related: `docs/design/knowledge-surface-epistemics.md` §2.2/§4、`tools/derived-facts.mjs`（WI6 事实提取器）、`docs/design/model-check-ingestion.md`

## Current Baseline

- WI6 已交付 `tools/derived-facts.mjs`（单产物派生事实）与 `tools/fact-extract.mjs`；它不跨产物 join（roadmap WI7 是下一步）。
- 真实产物（只读，`analyzed/` 为运行区）及本次实测的 join 键：
  - `analyzed/erp-model/indexes.json`：`entityToModule`（FQ 实体 → 模块）、`metaFieldNames`（字段 → FQ 实体数组）、`viewFieldNames`（字段 → **简单名**数组）。
  - `analyzed/erp-orm/indexes.json`：`entityToModule`、`fieldNames`（字段 → **`module:FQ实体`**）、`dictToFields`、`relations`。
  - `analyzed/erp-runtime/runtime-analysis.json`：`pages[]` 每页含 `{url, pageName, entity?, entityModule?, ormTable?, ormModules?, moduleMismatch, sourceStatus}`（实测 345 页、259 页有 entity 与 ormTable、251 个 distinct entity）；`model.unmappedGroups` 实测 **43 组 / 86 页**；`orm.mappedPages` 259 / `orm.unmappedPages` 0。
  - `analyzed/erp-annotations/annotations.json`：`records` 实测空数组（0 条）。
  - `analyzed/erp-orm/check-reports/state-machine-proofs.json`：107 model；check 行为 `{id,label,status,detail}`（**没有 reason 字段**）；219 条 NA/VACUOUS，其中 104 条 `detail === ''`，4 个 distinct detail。
  - `docs/reports/model-knowledge-ingestion/gap-registry.json`：8 gap、281 backlinks（259 带 entity/field、84 带 dict）；元素形如 `{file, entity?, field?, dict?}`。
- 工作区：main checkout，HEAD `c97d04a`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/correlation-facts.mjs`：登记式 join，每个 join 输出 **`knowledge-report-v1` 的 `facts[]` 条目**，用 `makeFact` 派生身份、用 `buildKnowledgeReport` 派生 summary。
- 实现六个**真实** join（各自确实消费声明的输入）：runtime↔model、runtime↔orm、check-report 的 unprovable 影响面、model↔orm 字段面、gap-registry↔orm 字段/字典面、annotations 空语料显式事实。
- 新增 CLI `tools/correlate.mjs`：加载任意输入子集，输出合法 v1 报告；缺失输入以 `join-skipped` 事实登记，坏输入 exit 2。
- 用真实产物全量运行留证（数百 facts），双跑字节一致。

## Non-Goals

- 不修改任何现有产物、工具输出、退出码或判定；不做门禁（facts 永不阻塞）。
- 不做 KMS 摄取或查询面（WI8/WI9）；不新增数据库。
- 不解析 erp 源码，不把 `bean`（状态机名）强行 join 到实体（实测精确命中 0）；不可 join 的组合必须显式登记。
- 不为新 fact kind 建自由度账本。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §2.2/§4、`docs/design/model-check-ingestion.md`（产物投影）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM。
- 输入全部只读；`analyzed/` 是运行区，本计划不写它。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test` → `node --test tools/tests/correlation-facts.test.mjs tools/tests/derived-facts.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 内核：join 登记表、产物加载/形状校验、规范化与缺失事实

Targets: `tools/correlation-facts.mjs`、`tools/tests/correlation-facts.test.mjs`
Skill: none

- [x] Add：`tools/correlation-facts.mjs` 导出：
  - `JOINT_IDS = ['runtime-model','runtime-orm','unprovable-impact','field-surface','gap-backlinks','annotations-corpus']` 与 `JOINS` 登记表（每项 `{id, inputs, kind, describe}`）。
  - `normalizeEntity(name)`：`module:FQ` → `FQ`（首个 `:` 前为模块）；FQ 原样。
  - `simpleNameIndex(entityToModule)`：FQ 末段 → FQ 数组（sorted；零匹配返回 `[]`，多匹配由调用方登记歧义，不猜）。
  - `loadArtifacts(paths)`：读取并 `JSON.parse`，再逐输入做**形状校验**（失败抛 `CorrelationError`）：model 需 `entityToModule`、`metaFieldNames`、`viewFieldNames` 对象；orm 需 `entityToModule`、`fieldNames`、`dictToFields` 对象；runtime 需 `pages` 数组与 `model.unmappedGroups` 对象；annotations 需 `records` 数组；checkReport 需 `models` 数组且每个 model 的 `checks` 是数组；gapRegistry 需 `gaps` 数组且每个 gap 的 `ormBacklinks` 是数组。
  - `correlate(artifacts)`：按 `JOINS` 顺序执行，返回用 `makeFact` 构造、按 §4.3 排序的 facts 数组；`factsReport(facts)` 用 `buildKnowledgeReport` 产出 `checks: []`/`signals: []`/`judgments: []` 的合法报告。
  - 缺失输入的 join 产出一条：`subject: <join id>`、`kind: 'join-skipped'`、`value: null`、`state: 'absent'`、`reason: 'input-not-provided'`、`provenance: 'correlation-facts:<join>'`、`derivedFrom: []`。
  - 正常 fact：`provenance: 'correlation-facts:<join>'`、`derivedFrom: ['artifact:<逻辑名>']`（集合型去重升序）、`state: 'present'`。
- [x] Decision：缺失输入用 `state: absent` + `value: null` + 固定 reason（对齐 §2.2），不用 `state: present` 包一个假值；`join-skipped` 的 subject 是 join id，消费者能区分「join 未跑」与「join 跑了但零关联」。
- [x] Decision：形状校验放在 `loadArtifacts`（不是各 join 内），逐层覆盖 join 会解引用的键；`correlate` 的 join 执行外再包一层 catch，把任何漏网的 `TypeError` 包装成 `CorrelationError`（防御，不替代前面的校验）；坏输入统一 → CLI exit 2，不得裸抛 TypeError。
- [x] Proof：单测：`normalizeEntity` 两向；`simpleNameIndex` 零/单/多匹配；形状校验六种输入的合法与非法（含合法 JSON 但缺键）；`correlate({})` → 六条 `join-skipped`（`state: absent`）且排序稳定；两次调用同 id 同序。
- [x] Proof：`node --test tools/tests/correlation-facts.test.mjs` 全绿。

Exit Criteria:

- [x] join 登记表是唯一分派处；缺失与坏输入语义固定。
- [x] 每条 fact 经 `makeFact`，summary 经 `buildKnowledgeReport` 派生。
- [x] `node --test tools/tests/correlation-facts.test.mjs` exit=0。

## Phase 2 — 六个真实 join 的语义与事实契约

Targets: `tools/correlation-facts.mjs`、`tools/tests/correlation-facts.test.mjs`
Skill: none

- [x] Add：`runtime-model`（runtime + model）：遍历 `runtime.pages`：
  - 一条 `subject: 'runtime'`、`kind: 'runtime-model-summary'`：`value: {pages, withEntity, matchedModel, unmatchedModel, moduleMismatch}`（`matchedModel` = page.entity ∈ model.entityToModule；`moduleMismatch` = page.entityModule ≠ model.entityToModule[entity]）。
  - 对每个未匹配 entity 一条 `subject: <entity>`、`kind: 'runtime-entity-unmatched'`、`value: {pages: n}`。
  - 对 `model.unmappedGroups` 每个 `{<名称>: n}` 一条 `subject: <名称>`、`kind: 'runtime-unmapped-group'`、`value: {pages: n}`（43 组 / 86 页）。
- [x] Add：`runtime-orm`（runtime + orm）：一条 `subject: 'runtime'`、`kind: 'runtime-orm-summary'`：`value: {pages, withOrmTable, matchedOrm, unmatchedOrm, reportedMappedPages, reportedUnmappedPages}`（`matchedOrm` = page.entity ∈ orm.entityToModule）；每个未匹配 entity 一条 `runtime-entity-unmatched-orm` `{pages: n}`。
- [x] Add：`unprovable-impact`（check-report）：
  - 对每条 NA/VACUOUS：`reasonText = detail`（§8 的 reason 在 erp JSON 投影中折叠进 `detail`；不另造）。
  - `reasonText` 非空：按 `reasonText` 聚合一条 fact：`subject: <reasonText>`、`kind: 'unprovable-impact'`、`value: {models: <distinct model>, checks, example: <第一个 model file>}`。
  - `reasonText` 为空：不伪造 reason；聚合为一条 `subject: 'check-report'`、`kind: 'unprovable-reason-unrecorded'`、`value: {checks, models}`（登记投影损失）。
  - 另加 `subject: 'check-report'`、`kind: 'unprovable-reason-count'`：`value: {reasons: <非空 distinct>, unrecordedChecks, modelsBlocked}`。
- [x] Add：`field-surface`（model + orm）：
  - 对每个字段：`displayed` = `metaFieldNames[field]`（FQ）∪ `resolve(viewFieldNames[field])`（简单名经 `simpleNameIndex` 解析）。
  - `withOrmColumn` = `[...new Set((orm.fieldNames[field] ?? []).map(normalizeEntity))].sort()`（`fieldNames[field]` 是数组，必须先 map 再去重）；`missingOrmColumn` = `displayed` 中不在 `withOrmColumn` 的元素（集合差，显式实现）。
  - 每个出现过的实体一条：`subject: <FQ 实体>`、`kind: 'field-surface'`、`value: {displayed: [...], withOrmColumn: [...], missingOrmColumn: [...]}`（均去重升序）。
  - 歧义：每个多匹配简单名一条 `subject: field:<field>`、`kind: 'field-surface-ambiguity'`、`value: {simpleName, candidates}`；零匹配 → `kind: 'field-surface-unresolved'`、`value: {simpleName}`。
  - 汇总：`subject: 'field-surface'`、`kind: 'field-surface-summary'`、`value: {entities, entitiesWithMissing, missingTotal, ambiguousNames, unresolvedNames}`。
- [x] Add：`gap-backlinks`（gap-registry + orm）：每个 gap 一条 `subject: <gap id>`、`kind: 'gap-backlink'`、`value: {dimension, knownAxis, status: status ?? 'open', backlinks, entities, fields, ormResolved, ormMissing, dictBacklinks, dictResolved, dictMissing}`。计数基（逐项写死，全部可重算）：`backlinks` = 元素出现数；`entities`/`fields` = distinct 值个数；`ormResolved` = 在 orm 字段面可解析的 distinct `(entity, field)` 对数；`ormMissing` = 带 entity 的 distinct `(entity, field)` 对中不可解析数；`dictBacklinks` = 带 `dict` 的元素出现数；`dictResolved`/`dictMissing` = distinct dict 名在/不在 `orm.dictToFields` 键集中。
- [x] Add：`annotations-corpus`（annotations）：`records` 为空 → `subject: 'annotations'`、`kind: 'annotations-corpus'`、`value: null`、`state: 'absent'`、`reason: 'empty-records'`；非空 → `value: {records, kinds: {<kind>: n}}`、`state: 'present'`。
- [x] Decision：`bean`（状态机名）不与实体 join（实测精确命中 0）；状态机↔实体的映射必须有 owner doc 才能加，本计划不猜。
- [x] Proof：小型 fixture 单测：六个 join 各一正例；runtime 页面 matched/unmatched/moduleMismatch；unmapped 组；reason 多 model 去重、空 detail → unrecorded；字段面含歧义/零匹配/缺失列/汇总；gap 有无 entity、dict resolved/missing；annotations 空与非空；单输入子集下未跑的 join 为 `join-skipped`；同 fixture 两次同字节。
- [x] Proof：`node --test tools/tests/correlation-facts.test.mjs` 全绿。

Exit Criteria:

- [x] 每个 join 都实际读取它声明的输入（runtime 两个 join 不得只读 runtime）。
- [x] 六个 join 的 kind/subject/value/provenance/state 固定且可重算。
- [x] 歧义、零匹配、空 reason、空语料都显式输出，不猜不省略。
- [x] `node --test tools/tests/correlation-facts.test.mjs` exit=0。

## Phase 3 — CLI、真实全量运行、文档与收尾

Targets: `tools/correlate.mjs`、`docs/context/codebase-map.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`tools/correlate.mjs`：`node tools/correlate.mjs [--model <p>] [--orm <p>] [--runtime <p>] [--annotations <p>] [--check-report <p>] [--gap-registry <p>] [--out <p>]`；至少一个输入否则用法 exit 2；`CorrelationError` → stderr `[correlate] <message>` + exit 2；成功输出合法 v1 报告（`--out` 写文件否则 stdout），exit 0。
- [x] Proof：真实全量运行（只读；命令与计数写入 `## Verification`）：
  - `mkdir -p _tmp/wi7`
  - `node tools/correlate.mjs --model analyzed/erp-model/indexes.json --orm analyzed/erp-orm/indexes.json --runtime analyzed/erp-runtime/runtime-analysis.json --annotations analyzed/erp-annotations/annotations.json --check-report analyzed/erp-orm/check-reports/state-machine-proofs.json --gap-registry docs/reports/model-knowledge-ingestion/gap-registry.json --out _tmp/wi7/all-facts.json`
  - 再跑一次到 `_tmp/wi7/all-facts.2.json` 并 `cmp`；`node -e "import('./tools/knowledge-report.mjs').then(m=>{const r=require('./_tmp/wi7/all-facts.json');m.validateKnowledgeReport(r);console.log('valid',r.facts.length)})"`；按 join 打印 fact 数。
  - 单产物子集：`node tools/correlate.mjs --runtime analyzed/erp-runtime/runtime-analysis.json --out _tmp/wi7/runtime-only.json` → 其余 join 为 `join-skipped` 且报告合法。
  - 坏输入三例：不存在路径；`_tmp/wi7/bad.json`（写入非法 JSON）；`_tmp/wi7/wrong-shape.json`（合法 JSON 但缺键）→ 均 exit 2 且 stderr 前缀固定。
- [x] Add：`docs/context/codebase-map.md` 增一行 `tools/correlation-facts.mjs`（跨产物关联事实；CLI `tools/correlate.mjs`）。
- [x] Proof：`test` 与 `doc-hygiene` 两个 key 的绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] CLI 支持任意子集与全量输入；缺失 join 显式、坏输入（不存在/坏 JSON/坏形状）均 exit 2。
- [x] 真实全量产物合法、双跑 `cmp` 相等，各 join fact 数与真实语料计数有记录。
- [x] codebase-map 行落地；`test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI7 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI7）。

## Execution

- Executor: wi7-executor

## Draft Review Record

- dispatch review #review-wi7-20261221-1-b6f2d8a1 to wi7-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi7-20261221-1-b6f2d8a1
  - `unprovable-impact` 的 reason 来源与空值未裁决：`state-machine-proofs.json` 的 `checks[]` 只有 `{id,label,status,detail}`，没有 `reason`（owner doc §4.4 的投影是 `reason := detail`，仅 NA/VAC）；实测 219 条 NA/VAC 中 104 条 `detail === ''`，按 `subject: <reason>` 会产生空 subject，违反 §4.2「subject 非空」且 `makeFact` 直接抛错，Phase 3 全量运行无法通过。需写明 `detail→reason` 投影，并裁决空 reason 的显式表示（例如 `subject: 'unprovable-reason:<none>'` 并带计数，或单独的 summary fact），不得补造 reason。
  - `runtime-model` 与 `runtime-orm` 不是 join：两者的 fact 只读 runtime（`unmappedGroups`、`orm.mappedPages/unmappedPages`），声明的 `model`/`orm` 输入完全未使用；仅传 `--runtime` 时 `runtime-orm` 还会因缺 orm 被标为 `join-skipped`，尽管它不需要 orm。实测 `runtime.pages[]` 带 `entity`/`entityModule`/`ormTable`/`ormModules`，且 43 个 `unmappedGroups` 名称与 model 的 368 个实体简单名/模块名匹配数均为 0（真实 join 结果是 43 条 unmatched，应作为 measured/absent 事实显式输出）。需实现真正的 page↔model 与 runtime↔orm 关联，或对无法关联的组合输出 `state: absent/unprovable` + reason，并删除未使用输入或说明用途。
  - `field-surface` 的 `displayed` 口径与歧义归属未定义：`viewFieldNames` 的值是简单名且同一字段/实体重复出现，`metaFieldNames` 是 FQ；未写 `displayed` 是 meta∪view 还是别的。歧义简单名无法归属到单个实体，但 `ambiguousSimpleNames` 是 per-entity 数组，Proof 又要求 fixture 覆盖歧义，执行者只能猜。需定义 `displayed = union(...)`、`withOrmColumn = displayed ∩ ormFields`、`missing = displayed - withOrm`，并规定歧义记录位置（summary fact 的 `ambiguous: {simpleName: [FQ…]}` 或在每个候选实体上重复记录）。
  - 坏输入 Proof 不成立：`analyzed/erp-model/manifest.json` 是合法 JSON（实测），`--model analyzed/erp-model/manifest.json` 不会触发「非法 JSON」；`loadArtifacts` 只做 `JSON.parse`、不做形状校验，合法但形状错误的输入会在 join 内抛非 `CorrelationError` → exit 1，与 CLI 契约（坏输入 exit 2）不符。需用临时坏 JSON 或不存在路径验证 exit 2 + `[correlate]` 前缀，并规定形状错误（缺 `entityToModule`/`records` 等）是 `CorrelationError`（exit 2）还是显式 `state: absent`。
  - `join-skipped` 的 fact 契约不完整且与 §2.2 未对齐：只给了 `value: {join, missing}` 和 `state: present`，没有定义 `kind`/`subject`（fact 必填字段，影响身份与排序）；同时计划自己引用 §2.2「缺失是数据」，但 §2.2/§4.2 的缺失表示是 `state: absent` + `value: null`。需二选一并写 Decision：(a) 每个缺失输入一条 `state: absent, value: null, reason: 'input-missing'`（subject = 逻辑输入名）；或 (b) 保留 present 元数据事实，但说明它不是对缺失输入的测量，并给出消费者区分两者的规则（不能只引用 §2.2）。

- dispatch review #review-wi7-20261221-2-4d9a2f67 to wi7-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi7-20261221-2-4d9a2f67
  - `gap-backlinks` 的计数口径未定义：`entities`/`fields`/`ormResolved`/`ormMissing` 是 backlink 条目数还是 distinct 值？实测 259 条带 entity 的 backlink 只有 92 个 distinct entity，259 条带 field 只有 14 个 distinct field（`backlinks` 281、`dictBacklinks` 84）；两种实现给出完全不同的 value，违反 Phase 2 Exit 的「value 固定且可重算」。需写明每个计数的定义（建议 entities/fields 为 distinct，另保留 backlink 级计数，或反之）。
  - `field-surface` 的 `withOrmColumn` 写法类型不成立：Phase 1 定义 `normalizeEntity(name)` 接受字符串，而 `orm.fieldNames[field]` 是 `module:FQ` 数组；按字面调用会返回数组本身而不是 FQ 字符串。应写成 `orm.fieldNames[field].map(normalizeEntity)` 后去重（并明确 `missingOrmColumn = displayed − withOrmColumn`）。
  - `loadArtifacts` 的形状校验不覆盖 join 实际解引用的键：`model.metaFieldNames`/`viewFieldNames`（field-surface）、`orm.dictToFields`（gap-backlinks）、`runtime.model.unmappedGroups`（runtime-model）、`checkReport.models[].checks`（unprovable-impact）、`gapRegistry.gaps[].ormBacklinks`（gap-backlinks）都不在列表；合法 JSON 缺这些键仍会裸抛 TypeError → exit 1，违反 Phase 3 Exit「坏形状均 exit 2」。需扩展校验到每个被解引用的键，或在 join 外统一把异常包装为 `CorrelationError`。

- dispatch review #review-wi7-20261221-3-8f1e6b24 to wi7-reviewer
- 2026-12-21：iteration 3，共识 pass #review-wi7-20261221-3-8f1e6b24
  - 复核 iteration 1 五条：`detail→reason` 且 104 条空 detail 聚合为单条 `unprovable-reason-unrecorded`；runtime 两个 join 真实消费 model/orm（实测 345 页、259 页有 entity/ormTable、251 distinct entity、model/orm 均 259 matched、0 unmatched、0 module mismatch；43 组 / 86 页）；field-surface 定义 displayed 并分列歧义/零匹配；坏输入三例 + 逐层形状校验 + `correlate` 兜底；`join-skipped` 对齐 §2.2。
  - 复核 iteration 2 三条：gap 计数逐项写死（`backlinks`/`dictBacklinks` 为出现数，`entities`/`fields` 为 distinct，`ormResolved`/`ormMissing` 为 distinct `(entity,field)` 对，dict 为 distinct 键）；`withOrmColumn` 用 `[...new Set((orm.fieldNames[field] ?? []).map(normalizeEntity))].sort()` 且 `missingOrmColumn` 为显式集合差；`loadArtifacts` 覆盖 model meta/view、orm dictToFields、runtime model.unmappedGroups、checkReport 每 model checks、gap 每 ormBacklinks，`correlate` 捕获漏网 TypeError。
  - 非阻塞执行备注：`runtime-model` 的 `model.unmappedGroups` 应写成 `runtime.model.unmappedGroups`；`moduleMismatch` 建议限定在 matched pages，避免与 `unmatchedModel` 重叠计数。

## Verification

- pass test wi7-executor-20261221-1 exit=0 payload=1592b80156d8d07ccfabf92c9a0ac0b570040d514668c4a3ef0cb00c5809fbf7
- pass doc-hygiene wi7-executor-20261221-2 exit=0 payload=1592b80156d8d07ccfabf92c9a0ac0b570040d514668c4a3ef0cb00c5809fbf7
- evidence real-run full: `node tools/correlate.mjs --model analyzed/erp-model/indexes.json --orm analyzed/erp-orm/indexes.json --runtime analyzed/erp-runtime/runtime-analysis.json --annotations analyzed/erp-annotations/annotations.json --check-report analyzed/erp-orm/check-reports/state-machine-proofs.json --gap-registry docs/reports/model-knowledge-ingestion/gap-registry.json --out _tmp/wi7/all-facts.json` → exit=0, 428 facts；重跑到 `_tmp/wi7/all-facts.2.json` 后 `cmp` exit=0（字节一致）。
- evidence validate: `node -e "import('./tools/knowledge-report.mjs').then(m=>{const r=require('./_tmp/wi7/all-facts.json');m.validateKnowledgeReport(r);console.log('valid',r.facts.length)})"` → exit=0, 输出 `valid 428`。
- evidence per-join: runtime-model 44、runtime-orm 1、unprovable-impact 5、field-surface 369、gap-backlinks 8、annotations-corpus 1（合计 428；join-skipped 0）。
- evidence corpus: runtime 345 页（259 页有 entity、259 页有 ormTable、251 个 distinct entity）；model matched 259 / unmatched 0 / moduleMismatch 0（只量已匹配页）；`runtime.model.unmappedGroups` 43 组 / 86 页；orm matched 259 / unmatched 0（`runtime.orm` 报 259 mapped / 0 unmapped）；check-report 107 model、219 条 NA/VACUOUS（3 个非空 reason 文本 + 104 条空 detail）；field-surface 368 实体（351 有缺失列、1960 个缺失对、歧义 0、零匹配 0）；gap-registry 8 gap / 281 backlink；annotations 0 条 → absent。
- evidence subset: `node tools/correlate.mjs --runtime analyzed/erp-runtime/runtime-analysis.json --out _tmp/wi7/runtime-only.json` → exit=0，6 facts 全部 join-skipped，`validateKnowledgeReport` 通过。
- evidence bad-input: 不存在路径 → exit=2 且 stderr `[correlate] model: 不可读 ...（ENOENT）`；`_tmp/wi7/bad.json`（非法 JSON）→ exit=2 且 `[correlate] model: JSON 非法 ...`；`_tmp/wi7/wrong-shape.json`（合法 JSON 缺键）→ exit=2 且 `[correlate] model: 形状非法 ...: model.entityToModule 必须是对象`；无输入 → exit=2（用法）。
- evidence test key: `node --test tools/tests/correlation-facts.test.mjs tools/tests/derived-facts.test.mjs` → 31 tests / 31 pass / 0 fail，exit=0。
- evidence doc-hygiene key: `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs` → exit=0（references 84 active docs；timeliness 72 docs；garbled 202 文件 / 5 候选 / 4 likely）。
- payload 1592b80156d8d07ccfabf92c9a0ac0b570040d514668c4a3ef0cb00c5809fbf7 base=c97d04a8e818ecb4d238627e251ccc8d6b022c7f paths=["docs/context/codebase-map.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1655-wi7-correlation-facts-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/correlate.mjs","tools/correlation-facts.mjs","tools/tests/correlation-facts.test.mjs"]

## Closure

- dispatch audit #audit-wi7-20261221-1-9c5e2b71 to wi7-auditor
- accepted #audit-wi7-20261221-1-9c5e2b71: independent closure audit passed: 31/31 Phase and Exit checkboxes landed; only the M2-WI7 roadmap checkbox changed; both verify bindings exit 0; full run reproduces 428 facts byte-identical to the executor artifact and validates; per-join and corpus counts independently recomputed; bad inputs exit 2; subset join-skipped is state absent; double run cmp-equal; ownership is exactly the 7 declared paths; no P0/P1 findings payload=1592b80156d8d07ccfabf92c9a0ac0b570040d514668c4a3ef0cb00c5809fbf7 ownership=whole-files
  - re-ran `node --test tools/tests/correlation-facts.test.mjs tools/tests/derived-facts.test.mjs` → 31 tests / 31 pass / 0 fail, exit=0
  - re-ran `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs` → exit=0 (references 84 active docs; timeliness 72 docs; garbled 202 files / 5 candidates / 4 likely garbled — diagnostic only, not clean-encoding proof)
  - full correlation command → exit=0, 428 facts; `cmp` against executor `_tmp/wi7/all-facts.json` → exit=0 (sha256 08efe887…); `validateKnowledgeReport` passes; per-join runtime-model 44 / runtime-orm 1 / unprovable-impact 5 / field-surface 369 / gap-backlinks 8 / annotations-corpus 1; join-skipped 0; states present 427 / absent 1
  - independently recomputed real-corpus counts: runtime 345 pages (259 entity, 259 ormTable, 251 distinct entity); model matched 259 / unmatched 0 / moduleMismatch 0 (matched pages only); runtime.model.unmappedGroups 43 groups / 86 pages; orm matched 259 / unmatched 0 (runtime.orm 259 mapped / 0 unmapped); check-report 107 models / 219 NA+VACUOUS (104 empty detail, 3 non-empty reason texts, 107 blocked models); field-surface 368 entities / 351 with missing / 1960 missing pairs / 0 ambiguity / 0 unresolved; gap-registry 8 gaps / 281 backlinks / 84 dict backlinks; annotations 0 records → absent
  - perturbed copies of the real artifacts confirm each join consumes its declared inputs: model entity removal → runtime-model matched 259→258, unmatched 0→1; orm entity removal → runtime-orm matched 259→258; orm column removal → field-surface missing 1960→1961; injected meta field → field-surface entities 368→369; orm dict + column removal → gap-backlink dictResolved 8→7 and ormResolved 84→83; NA detail injection → unprovable reasons 3→4, unrecordedChecks 104→103; non-empty annotations → state absent→present
  - bad inputs: nonexistent path / invalid JSON / valid-JSON wrong shape all exit 2 with `[correlate]` prefix; no input exit 2 (usage); runtime-only subset exit 0, 6 facts all join-skipped with state absent / value null, report validates
  - determinism: two full runs `cmp` exit=0
  - ownership: files modified since plan start (16:55) are exactly the 7 declared paths; analyzed/ inputs and in-flight files untouched (mtimes predate execution); re-run snapshot returns the same digest 1592b801… base c97d04a8… with exactly those 7 paths
  - `node tools/plan-status.mjs --check <plan>` → receipt integrity PASS; delivery-ready after this receipt
  - non-blocking note (P3, no carrier): the direct-API unknown-input guard is truthiness-based, so an inherited prototype key (e.g. `toString`) is silently accepted; the CLI flag set cannot reach it

## Deferred But Adjudicated
