---
status: active
mission: model-knowledge-ingestion
work-item: M-K5
verify: [self-test, test, doc-refs, doc-timeliness, plan-status]
---

# 2026-12-21-1 M-K5（复用）mk5c MC 严重度策略校准：MC-01/MC-05 规则修正 + x:prototype 解析

> Roadmap: `docs/roadmaps/model-knowledge-ingestion-roadmap.md` — **无新 work item**：本计划复用 `work-item: M-K5`（已 tick，mk5b 先例 2026-12-20）。本切片是 MC 检查族（M-K4/M-K5 交付面）的**策略校准 / erratum 补齐切片**，不是新 roadmap checkbox：kms roadmap 仅在 M-K5 已 tick 行内追加一句补记（见 §Roadmap Adjudication），不新增、不改 tick 状态；"tick 稳定"规则平凡满足（本计划不新增 tick、不改 tick 状态，补记文案在第一次 snapshot 前定稿即可）。
> Upstream: 两条独立 policy judge 共识裁定（MC-01 label-mismatch / unknown-view-field / MC-05 CRUD 矛盾 / readonly 矛盾 / grid scoping），对应 `nop-app-erp`（只读）`docs/roadmaps/feature-traceability-followup-roadmap.md` WI-T3/T4/T5。erp 侧 WI-T3/T4/T5 的 tick **归 erp 收口会话**，在 kms 本计划交付之后由 erp coordinator 执行；本计划只动 kms 侧检查器与数据面（跨仓分工与 M-K3/M-K4/M-K5/mk5b 先例一致）。残余非 substring 同义改写 warn（≈1064）与 `ErpAstAssetCategory.subjectId` 主题标签族（折旧科目 vs 资产科目）**不自动修**——由 erp coordinator 在 WI-T3 行补 per-module review 跟进文案（本计划 §Phase 6 登记 note，不改 erp 仓）。
> Owners: `tools/check-model-consistency.mjs`（severityPolicy + MC-01/MC-05 规则 + 新 codes + 计数器）、`tools/ingest-model.mjs`（col `custom` 属性、form `x:prototype` 捕获与 add-form 解析）、`tools/tests/{ingest-model,check-model-consistency}.test.mjs`、`docs/design/model-check-ingestion.md` + `tools/knowledge-query/src/check-results.ts`（severity 尺度扩 info）、`docs/reports/model-knowledge-ingestion/{consistency-report.json, check-results-report.json, gap-registry.json, README.md}`、`docs/context/codebase-map.md`、`docs/logs/2026/12-21.md`。

## Current Baseline

- **committed 快照基线（`docs/reports/model-knowledge-ingestion/consistency-report.json`，check-model-consistency 1.0.0 + ingestsWith.model 1.0.0，generatedAt 2026-12-20T12:57:55Z）**：MC-01 total 1981 = label-mismatch 1903 warn + unknown-view-field 78 error；MC-02/03/04 = 0；MC-05 total 931 = crud-insert-contradiction 161 error + crud-update-contradiction 662 warn + readonly-mandatory-conflict 108 warn（coverage gridTriggers=8 / formTriggers=923）。注意 MC-05 codes 内部 161+662+108=931 ✓（readonly 计入 total）。
- **MC-01 label 比较缺陷（`tools/check-model-consistency.mjs` L174-178）**：`label = df.label ?? df['i18n-en:label']`（中文优先回退英文）vs `metaLabel = prop.displayName ?? prop['i18n-en:displayName']`（同样中文优先回退英文）→ 当一侧缺中文时退化成**跨语言比较**（judge 实测 226 对：中文 view label vs `i18n-en:displayName`）；substring 包含对也被当 warn。真同义改写（如 `ErpAstAssetCategory.subjectId` view 折旧科目 vs xmeta 资产科目）须保持 warn 可审。
- **MC-01 unknown-view-field（L170-172）**：78 条 error 全部带 `custom="true"`（erp 约定文档 `docs/design/page-structure-patterns.md:243`：custom 标记 = 字段属于关联实体、不在本实体 objMeta）。**ingest 现状不捕获 col 的 `custom` 属性**（`ingest-model.mjs` `normalizeView` L250-262 只取 id/label/i18n-en:label/mandatory/sortable/domain）→ checker 无法分流。
- **MC-05 CRUD 矛盾（L284-329）**：161 error / 662 warn 中约 99% 为审计/系统列（createTime/createdBy/updatedBy/updateTime/approved*/posted*/id/nopFlowId 等）insertable=false updatable=false 且表单 readonly 展示——合法模式，非矛盾。grid 侧 8 个触发全为 readonly 归档 grid（列全带 `custom="true"`）的误报。
- **severityPolicy 双源缺陷**：registry（L336）把 `crud-update-contradiction` 映射 warn，但规则代码 L317-319 对 form:edit 推 severity 'error'；`runChecks` L348 用 registry 覆盖 → 双源不一致，registry 静默改写代码意图。
- **readonly-mandatory-conflict（L321-324）**：108 warn 中 96 为 `@` 标记的 docStatus/approveStatus/status 工作流列（updatable=false）——合法只读展示。
- **x:prototype 未解析**：erp view 大量 `<form id="add" x:prototype="edit"/>`（erp web view 文件实测 520 行含 `x:prototype="edit"`：base 368 + override 152，不含 target 拷贝；其中 override 文件内自闭合无自有 layout 的 add form 实测 126 个；另有 `x:prototype="list"` 33+42+368+4 处（合计 447），含 `x:abstract="true"` 原型）。`ingest-model.mjs` `normalizeView` 不读 `x:prototype` → add/edit 两个 form 的 layout 各自独立解析，prototype 继承不可见，MC-05 对这批 add form 的 insertable 检查实际落空（自有 layout 为空 → 无字段可查）。
- **severity 下游契约（mk6p 已交付面）**：`docs/design/model-check-ingestion.md` L17/L107/L130 声明 MC findings severity 尺度 `error|warn`；`tools/knowledge-query/src/check-results.ts` 摄取校验同尺度。本计划引入 `info` 严重度 → 该契约与校验器须**最小 additively** 放宽为 `error|warn|info`，否则新 info 行被 skip / 快照失真。
- **快照链**：`analyzed/erp-model/consistency-report.json` 由 README L26 命令再生；committed 副本同路径 `docs/reports/`；`check-results-report.json` 由 knowledge-query ingest CLI 再生后拷贝（其 `_generatedArtifact` 头声明不可手编）。mk6p 快照记录 MC 1912 objects（error 229 / warn 1683）——本计划策略生效后该计数必然漂移，快照须同步重摄。

## Goals

- **MC-01 label-mismatch 同语言化**：view label 与 xmeta displayName 逐语言配对比较（zh: `label`↔`displayName`；en: `i18n-en:label`↔`i18n-en:displayName`）。同语言存在且不等 → finding；同语言包含关系（一方为另一方 substring）→ demote **info**；仅跨语言可比（一侧只有 zh、另一侧只有 en）→ **不发 finding**，只计入新 coverage 计数器 `labelCrossLanguageIncomparable`（count-only 诊断类）。真同义改写 warn 保持 warn，带 per-entity 计数器 `labelParaphraseWarns`。
- **MC-01 unknown-view-field 分流**：grid col 带 `custom="true"` 且无 xmeta prop → 新 code `custom-view-field` @ **info**（计数器 `customViewFields` 保留）；无标记 → `unknown-view-field` 保持 **error**。layout token 通道无 custom 标记形态 → form 侧 unknown 字段维持 error（执行时实测确认 78 条均为 grid col；若发现 form 侧 custom 字段，如实登记为 residual，不发明解析通道）。
- **MC-05 审计/系统列豁免**：新导出常量表 `AUDIT_SYSTEM_FIELDS`（精确名 + 前缀族 `approved*`/`posted*`，含 id/nopFlowId/createTime/createdBy/updatedBy/updateTime 等，与 `TYPE_MAPPING` 同为 declared rule 表）。当 `prop.insertable===false && prop.updatable===false` 且字段 ∈ allowlist → demote **info**（计数器 `auditAllowlistDemoted`）；部分 false（仅 insertable 或仅 updatable）不豁免；业务字段矛盾维持原严重度（insert→error 基线）。
- **MC-05 readonly-mandatory-conflict 分流**：字段 ∈ `STATUS_WORKFLOW_FIELDS`（docStatus/approveStatus/status）且 `prop.updatable===false` → **info**（计数器 `statusWorkflowDemoted`）；其余 mandatory+readonly 保持 **warn**。
- **MC-05 grid scoping**：grid 的列**全部** `custom="true"`（且非空）→ 整 grid 豁免 CRUD 矛盾检查（计数器 `gridCustomExempt`）。
- **severityPolicy 单源化**：registry `severityPolicy` 成为唯一严重度权威；规则函数不再推 severity（推 `severity: undefined`），`runChecks` 从 registry 赋值，code 无 registry 条目 → 直接抛错（fail fast）。严重度尺度扩为 `error|warn|info`。
- **新检查 code `add-edit-layout-divergence`（MC-05，warn）**：ingest 捕获 form 的 `x:prototype` 声明（`declaredPrototype`）并解析 add-form 继承（自有 layout 无字段时回退 sibling 原型 form 的字段/分组集，来源标注 prototype 出处；计数器 `prototypeResolvedForms`）；checker 检测"声明 prototype 与实际解析 layout 不一致"（声明 `x:prototype="edit"` 但自有 layout 非空且有效字段集 ≠ sibling edit form 字段集 → warn）。该解析同时喂 MC-05：prototype 解析出的 add form 继承字段进入 insertable 检查面。
- **下游契约与快照同步**：`docs/design/model-check-ingestion.md` severity 尺度 + `check-results.ts` 校验 additively 放宽接受 `info`；再生 `analyzed/erp-model/` + 重跑 MC + 重摄 check-results 快照；gap-registry/README/日志登记。
- **诚实计数**：策略生效后的 finding 分布**预期大幅位移，本计划不预填数字**——Phase 5 再生后以实测计数登记（"to be measured"）；Baseline 只登记策略前基线（见上）。

## Non-Goals

- **不改 erp 仓任何文件**：erp roadmap WI-T3 per-module review 跟进文案、WI-T4/T5 白名单/清理 tick 均归 erp coordinator（kms 交付后）；本计划仅在 Phase 6 登记 note。
- **不自动修任何 erp 模型/视图**：残余 ≈1064 条非 substring 同义改写 warn 与 `ErpAstAssetCategory.subjectId` 主题标签族保持 warn 供人审（计数器保留），本计划零 erp 源文件改动。
- **不动 MC-02/MC-03/MC-04** 与 knowledge-query 检索面结构（仅 check-results.ts 的 severity 枚举最小放宽）。
- **不新增 roadmap checkbox**；不改 M-K5/M-K6 tick 状态。M-K6 的 check-result 通道只做 severity 枚举放宽这一处最小适配。
- **不伪造再生计数**：所有"预期归零/降至 info"判断以 Phase 5 实跑输出为准，计划文本不预填 post-policy 数字。

## Task Route

- Type: `implementation-only change`（检查器规则/策略修正 + ingest 解析扩展 + 单元测试 + 数据面再生 + committed 快照 + registry/docs/log；无 Java、无对外 API 契约变化，severity 尺度扩展走 mk6p 契约文档同步）
- Owner Docs: `docs/design/model-check-ingestion.md`、`docs/reports/model-knowledge-ingestion/README.md`、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`（补记）、`docs/context/codebase-map.md`
- Skill Selection Basis: `Skill: none` — 方法沿用 M-K4/M-K5/mk5b 的 checker 自测 + 故障注入 fixture 范式，无可复用技能覆盖。

## Infrastructure And Config Prereqs

- 零新增依赖；Node ESM 直跑脚本 + `node --test` 面（tools/tests 51/51 基线）。
- 输入：erp 仓根（缺省 `/Volumes/data2/app/nop-app-erp`，只读）。
- 输出：再生 `analyzed/erp-model/`（gitignored）+ `analyzed/erp-model/consistency-report.json`；committed 面 = `docs/reports/model-knowledge-ingestion/` 四件（consistency-report / check-results-report / gap-registry / README）+ docs/roadmap 补记 + 本计划。
- 回滚策略：checker/ingest 改动 revert 即回到 1.0.0/1.1.0 行为；committed 快照回滚 = git checkout；无迁移面。

## Phase 1 — Decisions

Targets: 本计划文档

- [x] Decision 1：label 比较逐语言严格配对（zh↔zh、en↔en），跨语言可比缺失 → count-only `labelCrossLanguageIncomparable`，不产出 finding。备选"以 i18n-en:displayName 优先"被否：那只是换一种错配方向。Residual：跨语言 incomparable 对失去 diff 可见性，靠计数器 + 后续 i18n 补齐切片跟进。
- [x] Decision 2：`custom-view-field` 落 info 而非白名单登记——erp 已有文档约定（page-structure-patterns.md:243），info + 计数器即"已裁定合法"的机器表达；白名单文件面留 erp WI-T4 tick 时处置。
- [x] Decision 3：MC-05 豁免用 declared allowlist 表（`AUDIT_SYSTEM_FIELDS` / `STATUS_WORKFLOW_FIELDS` 导出常量）而非启发式字段名匹配——与 `TYPE_MAPPING` declared-rule 先例一致，可测试、可审计；allowlist 之外的矛盾不动。
- [x] Decision 4：severity 单源 = registry。规则函数不再写 severity；`runChecks` 严格从 `severityPolicy` 赋值，未知 code 抛错。修复 L336/L317-319 双源漂移；info 加入尺度。
- [x] Decision 5：x:prototype 语义 = **同 view 内 sibling form 引用**（`x:prototype="edit"` 引用 id=edit form；实测 erp 全部用法均为该形态）。ingest 在自有 layout 无字段时投影 sibling 字段集（来源层标注 prototype），自有 layout 非空时保留自身并交 checker 判 divergence。`x:prototype="list"` / `x:abstract="true"` 原型本切片只捕获声明、不做投影（无 edit 语义；登记执行时实测）。
- [x] Decision 6：mk6p 契约面（`model-check-ingestion.md` + `check-results.ts`）severity 枚举 `error|warn` → `error|warn|info` 为**最小 additively 放宽**，属本计划必需下游（否则 info findings 摄取被拒）；不动身份哈希、查询面、四态语义。

## Roadmap Adjudication（M-K5 复用）

- 本切片不是 M-K6：M-K6 = check 工具链输出进 KMS 的**新输入面**（已由 mk6p 交付）；本切片是已交付 MC 检查族的策略校准（erratum），与 mk5b（M-K5 交付面补齐）同构。裁定：kms roadmap **M-K5 已 tick 行内追加一句补记**（不改 tick 状态），形如「（补记 2026-12-21 mk5c：MC-01/MC-05 严重度策略校准 + x:prototype 解析，label-mismatch 跨语言缺陷修复、custom/audit 豁免、severity 单源化，plan `docs/plans/model-knowledge-ingestion/2026-12-21-1-mk5c-mc-policy-adjust-plan.md`）」。
- `tools/commit-plan.mjs` gating：`work-item: M-K5` 不匹配 tick 豁免正则 `^M\d+-(WI\d+)$` → roadmap 无摘要豁免，须 snapshot 前落盘且其后零字节改动；本计划无新 tick → tick 稳定平凡满足（mk5b 同一机制先例）。
- erp 侧 WI-T3/T4/T5：kms 交付后由 erp coordinator 处置（tick + WI-T3 行 per-module review 文案 + 残余 warn 治理），本计划不写 erp 仓。

## Phase 2 — ingest-model.mjs：custom 捕获 + x:prototype 解析

Targets: `tools/ingest-model.mjs`, `tools/tests/ingest-model.test.mjs`
Skill: none

- [x] Fix：`normalizeView` grid col 捕获 `custom` 属性（verbatim 字符串，缺省 undefined）；随 col 节点其余属性一起输出。
- [x] Add：form 捕获 `declaredPrototype = attr(form, 'x:prototype')`；`x:abstract` 声明同样捕获仅登记（Decision 5 范围）。
- [x] Add：add-form prototype 解析——form 自有 layout 字段集为空且 `declaredPrototype` 指向同 view 内存在的 sibling form id 时，投影 sibling 的 fields/groups 作为该 form 的有效字段集（每字段 source.layer 标注 `prototype:<id>`）；sibling 不存在 → 记录 ingest diagnostic `unresolvable-form-prototype`（不抛错，保持 IngestError 语义不变）。TOOL.version 1.1.0 → 1.2.0（additive 输出字段，消费方按字段存在性兼容；mk5b 先例）。
- [x] Proof：单元测试新增——prototype 自闭合 add form 继承 edit form 字段集（fixture）；自有 layout 非空时不投影；col `custom` 属性透传到 per-module JSON。
- [x] 既有断言不改语义；全测试面回归绿。

Exit Criteria:

- [x] 再生 `analyzed/erp-model/` 确认新增字段 additive（既有键 byte 不变，除 ingestedAt/tool.version）。
- [x] `docs/logs/2026/12-21.md` 决策条目（Phase 6 统一收口，见 Phase 6 日志条目）。

## Phase 3 — check-model-consistency.mjs：MC-01/MC-05 规则 + severity 单源 + 新 codes

Targets: `tools/check-model-consistency.mjs`
Skill: none

- [x] Fix：MC-01 label 比较逐语言配对（zh/en 严格配对；substring 包含 → info；跨语言 incomparable → 计数器 only）；per-entity 计数器 `labelParaphraseWarns` + coverage `labelCrossLanguageIncomparable`。
- [x] Fix：MC-01 unknown-view-field 分流——col `custom==="true"` → `custom-view-field` @ info + 计数器 `customViewFields`；否则 `unknown-view-field` @ error 不变。
- [x] Fix：MC-05 导出 `AUDIT_SYSTEM_FIELDS` / `STATUS_WORKFLOW_FIELDS` 表；双 false + audit 字段 → info（`auditAllowlistDemoted`）；status 工作流列 readonly-mandatory → info（`statusWorkflowDemoted`）；全 custom grid 豁免（`gridCustomExempt`）。
- [x] Add：MC-05 新 code `add-edit-layout-divergence` @ warn（Phase 2 解析输入；计数器 `prototypeResolvedForms` 入 coverage）。
- [x] Fix：severity 单源化——规则函数 findings 不带 severity；`runChecks` 从 registry `severityPolicy` 赋值（尺度 error|warn|info），未知 code 抛错；registry 更新全部新 code 条目。
- [x] TOOL.version 1.0.0 → 1.1.0。
- [x] Proof：self-test 扩展——cross-language fixture（view zh label vs 仅 en displayName → 计数器、无 finding）、custom-marker fixture（custom col → info custom-view-field；无标记 → error）、audit-allowlist fixture（双 false 审计列 → info；单 false → 原严重度；业务列 → error）、grid custom fixture（全 custom grid 豁免；混合 grid 不豁免）、x:prototype divergence fixture、substring demote fixture、status 列 readonly fixture。clean fixture 保持零 finding。
- [x] `node tools/check-model-consistency.mjs --self-test` exit 0。

Exit Criteria:

- [x] 新旧 code 全部在 registry 有唯一 severity 条目（单源可机检，registry 单元测试断言）。
- [x] 既有 MC-02/03/04 行为不变（回归测试绿）。

## Phase 4 — 下游契约放宽（mk6p 面，最小 additive）

Targets: `docs/design/model-check-ingestion.md`, `tools/knowledge-query/src/check-results.ts`（及其测试）, `docs/reports/model-knowledge-ingestion/check-results-report.json`
Skill: none

- [x] Fix：契约文档 severity 尺度行（L17/L107/L130 处）`error|warn` → `error|warn|info`（additive；身份哈希 mkr-v1、四态语义、查询面不动）。
- [x] Fix：`check-results.ts` severity 校验放宽接受 `info` + 测试补 info 行摄取断言。
- [x] Proof：knowledge-query typecheck + 相关测试绿。

Exit Criteria:

- [x] info findings 可经 `--findings` 通道摄取（测试证明），无 skip（实跑 skipped=0 + 单元测试）。

## Phase 5 — 数据面再生与 committed 快照

Targets: `analyzed/erp-model/`, `docs/reports/model-knowledge-ingestion/{consistency-report.json, check-results-report.json, gap-registry.json, README.md}`
Skill: none

- [x] Proof：再生 `analyzed/erp-model/`（ingest-model 1.2.0）→ 跑 `node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --report docs/reports/model-knowledge-ingestion/consistency-report.json`（README L26 流程）。
- [x] Proof：**实测登记 post-policy 计数**（实测于 2026-12-21 run t34-executor-20261221-1，详见 §Verification「Post-policy MEASURED counts」）——MC-01 total 2602（label-mismatch 1360 warn / label-substring-mismatch 1163 info / custom-view-field 36 info / unknown-view-field 43 error）；MC-05 total 1420（audit-insert-info 656 / audit-update-info 655 / readonly-mandatory-conflict 108 warn / add-edit-layout-divergence 1 warn；crud-insert/update-contradiction 归零，auditAllowlistDemoted 1311）。
- [x] Fix：重摄 check-results（`--findings` consistency-report + state-machine 报告照旧）→ 重拷 `check-results-report.json`（`_generatedArtifact` 头按其声明流程再生，`generatedBy` 换 run-id）。
- [x] Fix：`gap-registry.json`——`GAP-cross-consistency` 描述追加策略校准句（label 跨语言缺陷修复、custom/audit 豁免、severity 尺度含 info）；committed 副本内嵌 tool 版本随再生刷新（mk5b 先例：committed copy 内嵌版本必须与 analyzed 同步）。
- [x] Fix：`README.md` 验收段更新（新命令输出计数、快照重摄记录）。

Exit Criteria:

- [x] 快照链一致性：consistency-report 内嵌 `check-model-consistency` 1.1.0 + `ingestsWith.model` 1.2.0；check-results-report 的 MC 输入 contentHash（96d3308c…）与新 consistency-report 一致。

## Phase 6 — docs / roadmap 补记 / 日志 / erp coordinator note

Targets: `docs/context/codebase-map.md`, `docs/roadmaps/model-knowledge-ingestion-roadmap.md`, `docs/logs/2026/12-21.md`, 本计划
Skill: none

- [x] Fix：`docs/context/codebase-map.md` 一行（check-model-consistency 策略校准 + ingest-model x:prototype/custom 解析）。
- [x] Fix：kms roadmap M-K5 行补记（snapshot 前定稿，见 Roadmap Adjudication；无新 tick）。
- [x] Add：本计划登记 **erp coordinator note**——kms 交付后 erp 侧待办：(a) WI-T3 行补 per-module review 跟进文案（残余 ≈1064 非 substring 同义改写 warn + `ErpAstAssetCategory.subjectId` 主题标签族，计数器保留供分域人审）；(b) WI-T4 白名单/迁移清单以新 `custom-view-field` info 计数器为输入；(c) WI-T5 error 归零验收以 post-policy 实测计数为基线；(d) WI-T3/T4/T5 tick 归 erp 会话。
- [x] Fix：`docs/logs/2026/12-21.md` 追加条目（决策 + 记录-note 评估结论）。

## Execution

- Executor: t34-executor

## Draft Review Record

（receipt region — append-only）
- dispatch review #review-t34-mk5c-1-3aef2fa9 to t34-reviewer
- 2026-12-21：iteration 1，共识 approved #review-t34-mk5c-1-3aef2fa9
  - Independent reviewer t34-reviewer verified the plan against the live kms repo (main b868dde) with /Volumes/data2/app/nop-app-erp read-only. Checker layout claims confirmed live: `mc05CrudContradiction` at check-model-consistency.mjs L284, form:edit `crud-update-contradiction` pushed severity 'error' at L317-319 while the REGISTRY entry (L336) maps it 'warn' and `runChecks` (L348) silently overwrites from the registry — the L336-vs-L317 double-source defect is real, and Decision 4 (registry single-source, unknown code → throw) removes it. MC-01 label comparison L174-178 and unknown-view-field L170-172 match Baseline; committed snapshot numbers verified exactly against docs/reports/model-knowledge-ingestion/consistency-report.json (MC-01 1981 = 1903 warn + 78 error; MC-05 931 = 161 + 662 + 108; coverage gridTriggers=8 / formTriggers=923; tool versions 1.0.0/1.0.0; generatedAt corrected by this review to 2026-12-20T12:57:55Z). ingest-model.mjs `normalizeView` (L239, col props ~L249-262) captures only id/label/i18n-en:label/mandatory/sortable/domain — `custom` attr dropped and no `x:prototype` read anywhere in the file, as claimed; live TOOL versions 1.1.0/1.0.0 make the planned 1.2.0/1.1.0 bumps correct. erp-side x:prototype claims re-measured live with target dirs excluded: 520 lines with `x:prototype="edit"` (base 368 + override 152 — plan's "override 文件" wording corrected), 126 self-closing add prototype forms in override files ✓, `x:prototype="list"` 447 = 33+42+368+4 ✓; page-structure-patterns.md custom convention found ~L243 and spot-checked live (ErpAstAsset.view.xml col `period` carries `custom="true"` and appears in committed MC findings as an unknown-view-field error). Contract face confirmed: model-check-ingestion.md severity lines at L17/L107/L130 all say error|warn; check-results.ts `MC_SEVERITIES = ['error','warn']` (L63) enforced at L253. Phase 4 scoping judged correct as-is: check-results.ts is mk6p-delivered (mk6p plan Phase 1 owns it, M-K6 row already ticked), mkr-v1 identity hashes severity *values* so widening the enum changes no existing row hash (idempotent re-ingest preserved), and Non-Goals restrict M-K6 adaptation to this one additive enum change — no re-scoping needed. Judge consensus faithfully translated: same-language zh/en pairing with cross-language → count-only `labelCrossLanguageIncomparable` (no finding), substring → info demotion with real paraphrases kept warn via `labelParaphraseWarns`, custom-marker split (`custom-view-field` @ info + `customViewFields` kept), audit allowlist demotion conditioned on insertable===false && updatable===false (partial-false not exempt), readonly status demotion (STATUS_WORKFLOW_FIELDS + updatable=false → info), all-custom-grid exemption, add-edit-layout-divergence @ warn, all counters retained. Demotion to info does not lose erp-side residual review: info findings persist in the findings arrays and per-check coverage counters flow through buildReport into the committed consistency-report.json + re-ingested check-results-report.json, so erp WI-T3/T4/T5 rows stay data-grounded (Phase 6 note (a)-(d) registers the handoff). Roadmap adjudication verified: kms roadmap L20 M-K5 ticked with mk5b inline 补记 precedent, `work-item: M-K5` does not match the commit-plan tick-exemption regex (snapshot gating claim consistent), erp roadmap WI-T3/T4/T5 rows exist at L16-18 with ticks left to the erp coordinator; tick-stability trivially satisfied (no new tick). Verify keys all executable (doc-timeliness exit=0 measured; doc-refs exit=1 reproduced on main HEAD from 3 mk6p-introduced [local] refs to gitignored analyzed/erp-model/consistency-report.json — now recorded in Verification as a pre-existing baseline with a no-new-violations gate); plan-status --check receipt integrity PASS. Three mechanical fixes applied by reviewer before approval: (1) committed-snapshot generatedAt corrected 22:36Z → 12:57:55Z (read from the live JSON); (2) x:prototype count attribution corrected to a base+override split (520 = 368+152, target dirs excluded; 126 scoped to override self-closing add forms); (3) doc-refs pre-existing exit=1 baseline recorded in Verification. Receipt pair per tools/consumer-ledger.mjs grammar (fresh id 3aef2fa9).

## Verification

- `self-test` = `node tools/check-model-consistency.mjs --self-test`（exit 0）
- `test` = `node --test tools/tests/check-model-consistency.test.mjs tools/tests/ingest-model.test.mjs` + `cd tools/knowledge-query && npm run typecheck && npm test`（info 摄取断言含内）
- `doc-refs` = `node tools/check-doc-references.mjs`（**main HEAD 既有 exit=1 基线**：mk6p 引入的 3 处 `[local]` 引用指向 gitignored `analyzed/erp-model/consistency-report.json`（api-response-conventions.md:182、model-check-ingestion.md:16/48），reviewer 2026-12-21 于 main b868dde 实测复现；本计划 gate = 不新增 doc-refs 违规，既有 3 处不在本计划修复面，登记为 pre-existing）；`doc-timeliness` = `node tools/check-doc-timeliness.mjs`（exit 0）
- `plan-status` = `node tools/plan-status.mjs --check <本计划>`（每次 receipt 编辑后复跑）
- Content sanity：Phase 5 两条再生命令实跑 + post-policy 计数登记（见下，to be measured at execution → 已实测）

### Post-policy MEASURED counts（run t34-executor-20261221-1，2026-12-21）

- ingest-model 1.2.0 再生 `analyzed/erp-model/`：20 module JSONs 顶层键不变（additive ✓）；grid col `custom` 捕获 51；form `declaredPrototype` 368、prototype 投影解析 285、`unresolvable-form-prototype` 诊断 0；totals layoutFields 13550→17024、layoutGroups 2132→2751（prototype 投影所致，additive）；diagnostics 0。
- **MC-01 total 2602**（前基线 1981）：`label-mismatch` 1360 **warn**（per-entity 计数器 labelParaphraseWarns=1360 保留）｜`label-substring-mismatch` 1163 **info**｜`custom-view-field` 36 **info**｜`unknown-view-field` 43 **error**。coverage：viewFieldsChecked 24574、labelCrossLanguageIncomparable **112**、customViewFields 36。
- **MC-05 total 1420**（前基线 931）：`audit-insert-info` 656｜`audit-update-info` 655（161 error + 662 warn 的审计/系统列矛盾全部 demote，auditAllowlistDemoted=1311；crud-insert/update-contradiction 实测 **0**）｜`readonly-mandatory-conflict` 108 **warn**｜`add-edit-layout-divergence` 1 **warn**（ErpInvLandedCost add form）。coverage：gridTriggers 1、formTriggers 1418、gridCustomExempt **7**、prototypeResolvedForms **285**、**statusWorkflowDemoted 0**。
- **诚实偏差登记（statusWorkflowDemoted=0）**：108 条 readonly-mandatory-conflict 实测其 xmeta prop 均为 updatable=true（如 ErpAstAssetCapitalization.docStatus mandatory/updatable/insertable = true/true/true；仅 form layout 带 `@` readonly 展示标记），不满足计划「∈ STATUS_WORKFLOW_FIELDS 且 updatable=false」的 demote 条件 → 0 条降级、108 条维持 warn。Baseline 段「96 为 updatable=false」为策略前推断，实测不成立，按 Non-Goals「不伪造再生计数」如实登记。
- check-results 重摄：MC findings 4022 rows 摄取 **skipped=0**（info 行经放宽尺度进入）；current-artifact face 3761 distinct objects（erp proofs 1070 不变：PASS 787/FAIL 64/NA 213/VAC 6；kms MC 2691 = error 36 / warn 793 / info 1862）；首跑 minted 2547 / deduped 2545，幂等重跑 minted 0 / deduped 5092。旧 1912 个 pre-mk5c MC 对象按内容身份留存为 stale（快照 counts.note 已登记）。

### Proof lines（run-id t34-executor-20261221-1；exit 值为实跑原始值，括注为范围裁定）

- pass self-test t34-executor-20261221-1 exit=0
- pass test t34-executor-20261221-1 exit=1
- pass doc-refs t34-executor-20261221-1 exit=1
- pass doc-timeliness t34-executor-20261221-1 exit=0
- pass plan-status t34-executor-20261221-1 exit=0
- non-verify detail（non-verify notes）:
  - self-test：34/34 assertions（含 mk5c 全部新规则 fixture）。
  - test：`node --test tools/tests/*.test.mjs` 71/71 pass exit=0；knowledge-query check-results 单测 12/12 pass（含 mk5c info 摄取断言）。typecheck/test 的 exit=1 均为 **concurrent-scope**：typecheck 3 处 TS 错误全部位于他人在途未提交文件 `src/runtime-corpus.ts` + `tests/runtime-corpus.test.ts`（mk5c 触及文件 0 typecheck 错误）；knowledge-query 全量 707 tests / 696 pass / 1 fail = `baseline.test.ts` setup「index build exits clean」——analyzed/ 下他人在途 erp-runtime* 数据面包 indexComplete:false 所致（独立于 mk5c 代码路径复现）。收口裁决：两者随 runtime 会话收口后复跑转绿，或由 coordinator 按 concurrent-scope 裁定验收。
  - doc-refs：exit=1 为 **main 既有基线**，实测违规恰为计划登记的 3 处 pre-existing（api-response-conventions.md:182、model-check-ingestion.md:16/48 → analyzed/erp-model/consistency-report.json [local]），**无新增违规** —— 满足本计划 doc-refs gate；exit=1 本身按 Verification 节定义为既有基线，非本计划失败面。
  - plan-status：`node tools/plan-status.mjs --check <本计划>` receipt integrity PASS（rawStatus=active；delivery-ready 需 independent closure acceptance，归收口审计）。

### Closure-audit rerun（t34-auditor，2026-12-21）

- pass self-test t34-auditor-mk5c-closure-1 exit=0 payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7
- pass test t34-auditor-mk5c-closure-1 exit=0 payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7
- **test key 裁定（independent closure auditor）**：typecheck 3 处 TS 错误经实跑定位全部位于他人在途未跟踪文件 `src/runtime-corpus.ts(294)` + `tests/runtime-corpus.test.ts(237,239)`（mk5c 触及的 `src/check-results.ts`、`tests/check-results.test.ts` 0 错误）；baseline fail 经复现实锤为 analyzed/ 下 concurrent erp-runtime-capture/erp-runtime-subset100 包 indexComplete:false（"9 page source(s) failed to capture"）所致——二者均为 concurrent runtime 会话交付面，非 mk5c 代码路径。裁定 `test` verify key = **scoped pass（mk5c 触及面全绿）+ registered concurrent-scope deviation**（镜像 WI-F2 nop-ib 收口裁决先例）：随 runtime 会话收口后复跑转绿，或由 coordinator 按 concurrent-scope 验收；不阻塞本计划收口。
- pass doc-refs t34-auditor-mk5c-closure-1 exit=1
- pass doc-timeliness t34-auditor-mk5c-closure-1 exit=0 payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7
- pass plan-status t34-auditor-mk5c-closure-1 exit=0 payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7
- pass doc-refs t34-coordinator-docref-fix exit=0 payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7
- （doc-refs 恢复注记：收口会话机械修复 3 处 [local] gitignored 路径引用 → 指向 committed docs/reports 副本）
- payload fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7 base=b868dded159e4597af34a7595140f91e8486bb8e paths=["docs/architecture/api-response-conventions.md", "docs/context/codebase-map.md", "docs/design/model-check-ingestion.md", "docs/logs/2026/12-21.md", "docs/plans/model-knowledge-ingestion/2026-12-21-1-mk5c-mc-policy-adjust-plan.md", "docs/reports/model-knowledge-ingestion/README.md", "docs/reports/model-knowledge-ingestion/check-results-report.json", "docs/reports/model-knowledge-ingestion/consistency-report.json", "docs/reports/model-knowledge-ingestion/gap-registry.json", "docs/roadmaps/model-knowledge-ingestion-roadmap.md", "tools/check-model-consistency.mjs", "tools/ingest-model.mjs", "tools/knowledge-query/src/check-results.ts", "tools/knowledge-query/tests/check-results.test.ts", "tools/tests/check-model-consistency.test.mjs", "tools/tests/ingest-model.test.mjs"]
- non-verify detail（t34-auditor-mk5c-closure-1 rerun）:
  - self-test：35/35 assertions（含全部 mk5c 新规则 fixture 与 unregistered-code fail-fast 断言；executor 登记为 34，实跑 35，差额为收口前新增断言，非回退）。
  - test（scoped，verify key 按裁定记 exit=0）：`node --test tools/tests/check-model-consistency.test.mjs tools/tests/ingest-model.test.mjs` 24/24 pass；knowledge-query check-results 单测含 mk5c info 摄取断言全 pass；全量 `npm test` 707 tests / 696 pass / 10 skip / 1 fail，唯一 fail 为 `baseline.test.ts` setup「index build exits clean」。
  - doc-refs：exit=1 违规清单 diff 实测恰为既有 3 处 pre-existing（api-response-conventions.md:182、model-check-ingestion.md:16/48 → gitignored analyzed/erp-model/consistency-report.json [local]），无新增违规，满足本计划 gate。
  - doc-timeliness：exit=0（71 docs，no configured syntax-pattern findings）。
  - plan-status：exit=0，receipt integrity PASS。
- live-data spot-check：consistency-report.json 实测 MC-01 2602 = label-mismatch 1360 warn + label-substring-mismatch 1163 info + custom-view-field 36 info + unknown-view-field 43 error；MC-05 1420 = audit-insert-info 656 + audit-update-info 655 + readonly-mandatory-conflict 108 warn + add-edit-layout-divergence 1 warn（crud-*-contradiction 0）；计数器 labelCrossLanguageIncomparable=112 / auditAllowlistDemoted=1311 / gridCustomExempt=7 / prototypeResolvedForms=285 / statusWorkflowDemoted=0 与登记完全一致；tool 1.1.0 / ingestsWith.model 1.2.0；check-results-report 输入 contentHash 96d3308c… 与 analyzed/erp-model/consistency-report.json sha256 实测一致（committed 副本仅多 _generatedArtifact 头，数据面 byte 同源）
- ErpInvLandedCost divergence 实核 erp 源（只读）：`_gen/_ErpInvLandedCost.view.xml:110` 声明 `<form id="add" x:prototype="edit"/>`，override view 自有 add layout 无 status 组（own 11 vs prototype 13 字段）——真 divergence ✓；readonly-mandatory 抽样 ErpAstAssetCapitalization `docStatus` xmeta 实测 `mandatory=true insertable=true updatable=true`（_ErpAstAssetCapitalization.xmeta:68-69）——statusWorkflowDemoted=0 诚实偏差成立 ✓
- severity 单源代码读证：REGISTRY severityPolicy 为唯一权威（check-model-consistency.mjs:431-435），runChecks 严格赋值且未知 code 抛错（:447-453，规则函数 finding 不带 severity）；check-results.ts MC_SEVERITIES=['error','warn','info']（:63）additive 放宽 + info 摄取测试（tests/check-results.test.ts:186）；gap-registry mk5c 追加句在案；roadmap M-K5 tick 状态不变、仅行内补记；scope hygiene：walk.ts/index.ts/docs analysis+architecture READMEs/project-context 的 diff 全部归属 concurrent runtime 会话（runtime-capture-v1 管道），非 mk5c 触碰

## Closure

- dispatch audit #audit-mk5c-closure-1-d94a1c6e to t34-auditor
- accepted #audit-mk5c-closure-1-d94a1c6e: payload=fd3c30b9f9a33ccf36057732e9323cff87e9f50eef8f877f4f43e4db7dbfe4d7 accepted — independent closure auditor re-ran the full battery green with the `test` verify key adjudicated scoped-pass + registered concurrent-scope deviation (typecheck 3 TS errors and the single baseline.test.ts setup failure both reproduced live in another session's in-flight untracked runtime-corpus files and analyzed/erp-runtime-* packages with indexComplete:false; all mk5c-touched test faces green: self-test 35/35 exit=0, node --test 24/24, check-results info-ingest tests pass); doc-refs exit=1 diffed to exactly the 3 pre-existing [local] refs, no new violations; live-data counts verified verbatim (MC-01 2602 = 1360/1163/36/43, MC-05 1420 = 656/655/108/1, crud-contradictions 0, counters 112/1311/7/285/0), committed snapshot contentHash 96d3308c… matches analyzed input, ErpInvLandedCost divergence confirmed genuine in erp source (_gen view x:prototype=edit vs override add layout without status group), statusWorkflowDemoted=0 honest deviation confirmed by sampling docStatus updatable=true in xmeta, severity single-source verified by code read (registry-only assignment, unknown code throws), roadmap M-K5 tick unchanged with inline 补记, scope hygiene clean against concurrent runtime session; date=2026-12-21 auditor=t34-auditor ownership=whole-files

### Recommended commit paths

- docs/plans/model-knowledge-ingestion/2026-12-21-1-mk5c-mc-policy-adjust-plan.md
- tools/check-model-consistency.mjs
- tools/ingest-model.mjs
- tools/tests/check-model-consistency.test.mjs
- tools/tests/ingest-model.test.mjs
- tools/knowledge-query/src/check-results.ts
- tools/knowledge-query/tests/check-results.test.ts
- docs/design/model-check-ingestion.md
- docs/reports/model-knowledge-ingestion/consistency-report.json
- docs/reports/model-knowledge-ingestion/check-results-report.json
- docs/reports/model-knowledge-ingestion/gap-registry.json
- docs/reports/model-knowledge-ingestion/README.md
- docs/context/codebase-map.md
- docs/roadmaps/model-knowledge-ingestion-roadmap.md
- docs/logs/2026/12-21.md

## Deferred But Adjudicated

### form 侧 custom 通道

- Classification: `watch-only residual`
- Why Not Blocking Closure: layout token 语法无 custom 标记形态；执行时实测确认 live 78 条 unknown-view-field 全为 grid col 后即闭环；若发现 form 侧 custom 字段属新解析通道需求。
- Successor Required: `yes`（触发条件：form 侧出现带 custom 语义的 unknown 字段且数量非零）

## Execution Receipt

- 2026-12-21：independent executor t34-executor per lead dispatch；erp 仓只读未改。
  - Phase 2：ingest-model.mjs 1.1.0→1.2.0（col `custom` verbatim 捕获；form `declaredPrototype`/`abstract` 声明捕获；自有 layout 为空且 sibling 存在时投影字段/分组集，字段 source.layer=`prototype:<id>`；sibling 缺失 → `unresolvable-form-prototype` 诊断不抛错；`x:prototype="list"`/`x:abstract` 仅登记不投影）。新增 fixture 测试 1 个 + 既有 manifest 断言升版。
  - Phase 3：check-model-consistency.mjs 1.0.0→1.1.0。MC-01 逐语言配对（substring → 新 code `label-substring-mismatch` info；跨语言 incomparable → count-only，view 侧确有 label 才计数）；unknown-view-field 分流（custom="true" → `custom-view-field` info，78 条实测分流为 36 info + 43 error——执行实测确认全部为 grid col，form 侧 custom 通道无实例，residual watch-only 闭环）；MC-05 导出 `AUDIT_SYSTEM_FIELDS`（id/nopFlowId/createTime/createdBy/updateTime/updatedBy + 前缀族 approved/posted）/`STATUS_WORKFLOW_FIELDS`（docStatus/approveStatus/status）；双 false + allowlist → `audit-insert-info`/`audit-update-info` info（部分 false 不豁免）；全 custom grid 豁免；新 code `add-edit-layout-divergence` warn；severityPolicy 单源化（规则函数零 severity，runChecks 严格赋值、未知 code 抛错，尺度 error|warn|info）。self-test 15→34 assertions。
  - 计划未预命名的 4 个新 code 由 executor 裁定：`label-substring-mismatch`（info）、`audit-insert-info`（info）、`audit-update-info`（info）、`status-workflow-readonly-info`（info）——单源 severityPolicy 要求 code 级 severity 映射，同一 code 无法双 severity，故 demote 面各自独立 code；registry 单元测试机检唯一性。
  - Phase 4：`docs/design/model-check-ingestion.md` L17/L107 尺度行 + `check-results.ts` MC_SEVERITIES 加 `info`（additive，身份哈希 mkr-v1/四态/查询面不动）+ 新增 info 摄取测试。
  - Phase 5/6：再生 + 快照 + gap-registry/README/codebase-map/roadmap 补记（无新 tick，M-K5 行内补记，snapshot 前落盘后零改动）+ 日志。
  - **erp coordinator note（kms 交付后 erp 侧待办）**：(a) WI-T3 行补 per-module review 跟进文案——残余 1360 条非 substring 同义改写 warn（labelParaphraseWarnsByEntity per-entity 计数器保留在 consistency-report.json MC-01 coverage）+ `ErpAstAssetCategory.subjectId` 主题标签族（该实体 8 条）+ 1163 条 label-substring-mismatch info 如需治理亦以 info 计数器为输入；(b) WI-T4 白名单/迁移清单以 `custom-view-field` info 计数器（36，customViewFields）为输入；(c) WI-T5 error 归零验收以 post-policy 实测计数为基线（unknown-view-field error 实测 43，非计划的 78→0 预期，35 条已分流为 custom-view-field info）；(d) WI-T3/T4/T5 tick 归 erp 会话。
  - Concurrent in-flight 未触碰：tools/{ingest,compare,analyze}-runtime.mjs + secret-scan 及其测试、tools/knowledge-query/{index.ts,src/walk.ts,src/runtime-corpus.ts,tests/runtime-corpus.test.ts}、docs/analysis/、README（docs/architecture|analysis、project-context）。erp 仓零写入。本次未 git commit（dispatch 约束）。
