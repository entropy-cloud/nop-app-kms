# KMS 需求追溯设计

Status: draft
Owner: `docs/design/requirements-traceability-design.md`
Related: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/design/fsm-proof-toolchain.md`、`docs/architecture/api-response-conventions.md`、`docs/design/model-check-ingestion.md`

## 1. 定位、边界与基线

本文定义 KMS 需求追溯的完整语义：追溯对象、身份分层、关系与证据、确认与陈旧、覆盖度与影响分析的查询契约、DSL/证明结果接入、AI 与人类的权限边界。

KMS 在需求追溯中承担**知识图与诚实查询层**的角色：把需求文档、设计/计划/决策、判定报告、测试结果与代码图中的既有事实组织成可追溯的图，并通过统一查询面回答覆盖度、缺口、确认状态与影响面问题。KMS 不产生代码身份、不执行测试、不分配需求编号、不替代需求仓库或 CI 门禁。

### 1.1 追溯对象

| 对象 | 含义 | 事实源 |
|---|---|---|
| 需求 | 可被实现与验证的需求条目，具有跨版本逻辑身份 | 需求所在仓库的权威文档 |
| 验收标准 | 需求内容中可验证的接受条件，以来源声明的标签或证据位置引用 | 需求来源文档 |
| 待澄清问题 | 需求中尚未裁决的歧义；状态与阻塞性由来源拥有 | 需求来源文档或决策记录 |
| 实现 | 承载需求的代码符号、资源路径或 DSL 模型元素 | nop-code 代码图 / 模型文件 |
| 验证 | 测试结果、判定报告或证明结论对需求的验证 | 测试运行器、证明工具链、知识面报告 |
| 判断 | 人类对需求、验收标准或证据的确认/否决/撤销 | 人类评审流程与决策记录 |

### 1.2 设计原则

1. **来源权威不可替代**：需求内容与生命周期以来源为准；代码符号与调用关系以 nop-code 为准；证明结论以对应工具链为准。KMS 只摄取、建链、推导与报告。
2. **身份、版本、位置分离**：持久逻辑身份由来源拥有；`ko_` 对象 id 表示内容版本；锚点与证据 URI 表示位置；内容哈希只用于变化检测。
3. **覆盖度不是正确性**：`implements`/`verifies` 只表达覆盖关系；测试是否通过、人工是否确认由各自通道的独立事实表达。
4. **状态靠推导，不靠抄写**：唯一持久状态是知识对象生命周期；覆盖度、待复核、阻塞与完成度由查询从事实推导。
5. **诚实优先于整洁**：缺失、退化、未知、未解析引用与冲突都显式可见，不猜测、不补造、不静默丢弃。
6. **权限不越过类别**：人类确认只能由人类评审流程产生；AI 只能读取事实、提出可审查变更，不能写入人类确认或把启发式结论变成阻塞门。
7. **单一查询面**：所有追溯查询复用既有 canonical 操作、`/v1` 适配器与 MCP 工具，不新建平行存储、索引或查询/推导协议族。

### 1.3 范围外

- 不在 KMS 内解析源代码、扫描注解、提取测试名或构建代码图。
- 不维护可编辑的需求台账、验收标准台账或问题台账。
- 不提供需求/验收标准/问题编号分配工具；编号归需求仓库工具链。
- 不运行测试、不计算证明结论、不改写检查报告。
- 不承担需求仓库的合入门禁；KMS 只提供报告与面向自身报告信封的发布门。
- 不保存可变的确认锁、冻结基线文件或第二状态表。
- 不建立泛用 DSL、XLang 子集或证明引擎；DSL 模型与证明留在 nop 平台与证明工具链。

### 1.4 已交付基线与增量目标

本文的规范分为已交付基线与增量目标契约。增量项在实现前必须由对应 owner 文档与代码变更落地，并在同一变更中更新 owner 文档；在此之前，它们不是当前运行时的既有行为。

**已交付基线**（owner：`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/design/model-check-ingestion.md`、`docs/design/fsm-proof-toolchain.md`）：

- `KnowledgeObject` 信封、内容寻址 `ko_` id、生命周期 `draft | accepted | superseded | deprecated`、`provenance{sourcePath,contentHash,capturedAt,producer}`、`Anchor` 与 `TypedLink` 封闭集；对象信封无 `logicalKey`、`acceptanceRefs` 或通用 metadata 字段。
- 生产者适配器：需求源 Markdown → `requirement` 对象（全部写为 `draft`，无 anchors/links）；计划/路线图 → `plan`/`workitem`/`governance-state`；测试结果文件 → `test-result`（原始文本按 UTF-8 解码写入 body，`contentHash` 取自原始文件字节，无归一化 outcome 字段）；决策文档 → `decision`；`derived-knowledge` 条目（`checks/facts/signals/judgments`）由 `knowledge-report-v1` 摄入且不带 links/anchors；`decision-record-v1` 决策记录带 `derived-from` 链接指向 `--consumed` 的 ko id。
- 链推导 `traceabilityChain` 的精确基线：
  - `coverage.implemented` 仅由已解析的出向 `implements` 链接置真（目标为已存在 ko id 或状态非 `unresolved` 的锚点 ref）。已存锚点本身不置 `implemented`。
  - 已存锚点只处理 `kind=code-symbol`：`nop-code:` 锚点在无解析器时 `degraded/absent` 并报 `degraded-anchor`；有解析器时按 `matched/stale/unresolved` 处理。已存 `resource-path`（`vfs:`）锚点因 `kind !== code-symbol` 被直接跳过，既不贡献链腿也不产生缺口。
  - 链腿目标为锚点 ref（如 `implements → vfs:...`）走 `resolveAnchorRef`：当前无解析器时对任意 ref 都返回 `degraded/absent` 并置 `implemented=true` 且报 `degraded-anchor`；有解析器时按 `lookupSymbol` 结果 `found/not found` 决定 `implemented` 与 `unresolved-link`。该行为不区分 scheme。
  - `coverage.verified` 只看来自 `test-result` 的已解析入向 `verifies` 链接，不判断测试通过与否；非 `test-result` 来源的 `verifies` 链在当前实现中按遍历顺序处理，最后处理的那条有效解析 `verifies` 链接决定 `verified`，因此非 test-result 链接可能把此前已置真的 `verified` 重置为假；未设时按缺口报 `untested`/`unresolved-link`。
  - 缺口封闭集 `unimplemented | untested | unresolved-link | degraded-anchor`；`requirementId` 是版本对象 `ko_` id。
  - 链推导对入向链腿按 `(source.id, link.type, link.to)` 去重，`TraceabilityChainLeg` 只携带单个 `evidence?: string`，同一来源多条不同证据链会被合并为一条。
- 反向查询 `symbolTraceData`：入向链接按链接自身 `resolved` 返回；已存锚点反向命中的对象一律返回 `resolved: true` 且 `fingerprintState` 恒为 `'absent'`（当前未调用锚点解析器）。
- 查询面：`KnowledgeQueryApi__traceability`、`__traceabilityGaps`、`__symbolTrace`、`__derivedKnowledge`、`__modelChecks` 及对应 `/v1` 适配器与 MCP 工具。三个追溯 MCP 工具的出入参 schema 由 `openapi.ts` 从 `/v1` OpenAPI 路径/查询参数与响应组件派生（`id` 重命名为 `requirementId`），不存在手写平行 schema。`traceabilityGaps` 与治理报告当前遍历每一个 `type=requirement` 对象。
- 报告与门禁：
  - `knowledge-report-v1` 的 check 字段是独立 `verdict`（`PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION`）与独立 `reason`（后两者必填）；`knowledge-report-v1` 支持 `approx ∈ exact | over | under`，`exact` 必填 `assumptions[]`。
  - `check-report-v1` 的评测 schema 是 `verdict` + 独立 `reason`；erp 工具的 `--report` 投影与 KMS `model-check-result` 对象实际字段是 `status` + `detail`，投影不保留 NOT-APPLICABLE 的 reason（已登记为投影损失）；MC findings 使用 `severity ∈ error | warn | info`。三者不可互相冒充。
  - 门禁只阻塞非空 `checks` 中 `proved ∧ approx: exact` 的 `FAIL` 条目；`validateReportEnvelope` 机械检查 `gaps` 数组存在、`summary`/`conclusion` 固定英文禁语子集、`coverage.withGaps===0` 且需求非空时 `gaps` 为空。
  - 决策文档 `D-*` 的 `decided/implemented/superseded/deferred` 状态属于决策登记表，与 `decision` 知识对象生命周期 `draft/accepted/superseded/deprecated` 是两套未映射的枚举。
  - `evidence.ts` 本地证据解析支持 `analyzed://` 与 `nop-code:`；`repo://` 属 wiki 生成器契约。

**本文新增的增量目标**（每一项均须更新对应 owner 文档并走实现流程后生效）：

| 增量 | 内容 | 需更新 owner |
|---|---|---|
| T1 需求逻辑键与版本 | `logicalKey` 单值不可变元数据、版本解析、冲突/未接受事实、`requirementKey` 查询与 `/v1`+MCP schema、gaps/报告行集 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T2 测试结果归一化 | `test-result-v1` 归一化对象（原始文件入 blob 证据）、`verification` 查询字段、verifies 来源一致性修复、legacy 行映射 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T3 人类确认 | `confirmation-v1` 决策对象、受限摄入 CLI、`confirmation`/`reviewState` 查询字段与报告字段 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T4 需求依赖与影响分析 | `depends-on` 链接、`KnowledgeQueryApi__impactAnalysis` 操作、`/v1/traceability/impact` 与派生 MCP 工具 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T5 报告条目的引用连接 | `derived-knowledge` 从精确引用记号派生 links/anchors 与 `unresolvedRefs` 存储 | `docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/api-response-conventions.md` |
| T6 需求验收声明 | `requirement` 对象可选 `acceptanceRefs` 元数据与 sidecar 声明来源 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T7 链腿证据保留 | 链腿新增 `evidenceRefs[]`，保留同一链腿全部不同证据 | `docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |
| T8 资源路径锚点语义 | `vfs:` 已存锚点、链接级 ref 与 `symbolTrace` 统一按 scheme 解析，未解析显式报告 | `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md` |

## 2. 概念模型

### 2.1 链路骨架

```text
需求来源（逻辑键 + 内容版本）
  └─ KnowledgeObject(type=requirement, ko_<version>)
       ├─ implements ─────▶ Anchor(nop-code:<symbolId> | vfs:<path> | biz-method | orm-field)
       ├─ derived-from ───▶ KnowledgeObject(type=design | plan | decision)
       ├─ depends-on ─────▶ KnowledgeObject(type=requirement)          [T4]
       └─ ◀── verifies ──── KnowledgeObject(type=test-result)（归一化结果 + 原始证据）[T2]
判定/证明对象（derived-knowledge | model-check-result | analysis-finding）
  └─ cites / derived-from ─▶ requirement 对象或实现锚点               [T5 精确引用记号]
人类确认（decision 对象，confirmation-v1）                            [T3]
  └─ derived-from ─▶ requirement 版本对象（其 ko id 绑定内容版本）
```

链路使用 `TypedLink` 集合 `derived-from | implements | verifies | supersedes | affects | cites`，并新增 `depends-on`（T4，owner 文档更新后成为封闭集成员）；锚点使用 `code-symbol | resource-path | biz-method | orm-field`。验收标准与待澄清问题不是独立对象类型；需要更细粒度时，链接仍指向需求对象，由证据或锚点定位到段落或证据 URI。

### 2.2 逻辑键与版本身份（T1）

| 面 | 含义 | 所有者 | 变化规则 |
|---|---|---|---|
| 逻辑键 `logicalKey` | 跨版本稳定标识一条需求 | 需求来源 | 内容修订、生命周期与位置变化不变；永不复用 |
| 对象版本 `ko_<32 hex>` | 某次捕获的需求内容对象 | KMS | 内容身份派生；`contentHash`/`bodyHash`/标题/来源路径/生产者变化产生新对象 |

**T1 契约**：

1. **字段与语法**：`KnowledgeObjectInput`/`KnowledgeObject` 增加可选 `logicalKey: string`。语法在第一个 `:` 处切分：`<authority>` 匹配 `^[a-z0-9][a-z0-9._-]{0,63}$`；`<key>` 非空、长度 ≤ 256、不含空白或控制字符。不满足时 `put()` 与附加访问器均抛错拒绝，错误 detail 指明 `field: "logicalKey"` 与语法要求。`logicalKey` 单值。
2. **持久化与不可变**：新增 `logical_key` 列与索引（`type` + `logical_key`）。`logicalKey` 不进入 `canonicalIdentity`，不新铸对象版本。写入规则：
   - 新建对象：`put()` 校验并持久化 `logicalKey`；未提供则写入 `null`。
   - `put()` 命中已存在对象 id：若输入未提供 key 或与已存 key 相同，视为幂等（不改变 key）；若已存为 `null` 且输入提供 key，则执行一次性附加；若已存非空且与输入不同，拒绝写入（错误 detail `logical-key-immutable`），不得静默替换。
   - 新增访问器 `attachLogicalKey(id, logicalKey): { logicalKey: string; created: boolean }`：只允许在已有对象 key 为 `null` 时设置一次；相同 key 再附加为 no-op；已有不同 key 或非法格式抛错拒绝。
   - 修正来源编号只能通过修改内容或来源路径（产生新 `ko_` 版本）完成，并把旧对象经人类治理标为 `deprecated/superseded`；因 `logicalKey` 不在内容身份中，仅改 key 而不改内容/来源路径会命中同一 `ko_` 并被 `logical-key-immutable` 拒绝。旧 key 永不分配给其他主体。访问器/写入错误携带 `field: "logicalKey"` 与 `code: "logical-key-invalid" | "logical-key-immutable"`。
3. **来源载体与适配器契约**：需求来源的 `logicalKey` 由与需求文档同目录的 sidecar 文件 `<doc-filename-without-ext>.requirement.json` 声明，内容为 `{"logicalKey":"<authority>:<key>"}`（只允许该键；`<doc-filename-without-ext>` 仅剥离最后一个扩展名，与 T6 相同规则；不扩展 `parseFrontmatter`，不从正文推断）。需求适配器读取规则：
   - sidecar 不存在：写入 `logicalKey = null`，对象按 `unversioned` 摄入。
   - sidecar 存在但不可读、非法 JSON、键集不符、`logicalKey` 语法非法，或声明的 key 与已存对象不可变 key 冲突：跳过该需求文档，不写入任何对象，并在既有 `ingest-lifecycle` 批处理 envelope 的 `skipped` 中记录 `{source: "requirement", path, reason: "invalid-logical-key-sidecar" | "invalid-logical-key" | "logical-key-immutable"}`；同批其余文档继续处理。
   - 适配器对每个成功 `put` 的新需求对象，若其 `logicalKey` 非空且当前 store 中存在该 key 的唯一 accepted 顶点、且新对象 ko id 与顶点不同，调用 `addLink(newId, {type: "supersedes", to: headId})`；无唯一 accepted 顶点时不写 `supersedes`；同一内容重复摄入命中同一 `ko_`，不写额外链接。
4. **版本解析规则**（查询与报告共用唯一解析器）：
   - 候选集 = `type=requirement`、`status=accepted`、`logicalKey` 相同的对象。
   - 偏序取 `supersedes` 链接在候选集上的传递闭包（仅计目标也属于候选集的已解析 `supersedes` 链接）。若 A 可达 B 则 A 取代 B；顶点 = 不被任何其他候选可达的节点。
   - 若候选子图无环且恰有一个顶点，选中它；若存在任一环或顶点数不等于 1，判定 `logical-key-conflict`（有环时 `reason="supersedes-cycle"`，否则 `"multiple-accepted-vertices"`）；此时候选集中所有 accepted 对象都归入冲突，不得按 `capturedAt` 或内容哈希择一。
   - 候选集为空时：若该 key 存在任何非 `accepted` 版本，返回 `no-accepted-version`；否则返回 `not-found`。
   - **接受路径**：基线需求适配器写入的对象为 `draft`。`accepted` 状态只能由人类批准后通过既有治理状态转换工具（`governance`/`record-decision` 生命周期转换，记录 actor/rationale，或 CI 在人工批准后调用同一转换工具）设置；适配器不得自动把新需求写成 `accepted`。没有 accepted 版本时 `requirementKey` 查询返回 `not-found` + `errors.state: "no-accepted-version"`，不猜测草稿。
5. **查询与适配器契约**：
   - `KnowledgeQueryApi__traceability` 接受且只接受 `requirementId` 或 `requirementKey` 之一；两者同时存在或都缺失 → `nop.err.kq.search.invalid-parameter`，`errors.field: "requirementId/requirementKey"`；其他参数错误沿用既有约定。
   - `requirementKey` 解析成功时，响应 `requirementId` 为所选版本 `ko_` id，并回显 `requirementKey`；无候选时 `nop.err.kq.doc.not-found`（有非 accepted 记录时附加 `errors.state: "no-accepted-version"`）；`logical-key-conflict` 返回新登记错误码 `nop.err.kq.traceability.ambiguous-key`，`errors.candidates[]` 按 UTF-8 排序列出该 key 全部 accepted 候选对象 id，`errors.reason` 取值 `multiple-accepted-vertices | supersedes-cycle`。错误码与 `errors.field`/`errors.candidates[]`/`errors.reason`/`errors.state` 随实现登记到 `docs/architecture/api-response-conventions.md`；`/v1/traceability/requirement` 对其映射 HTTP 409 + `code: "nop.err.kq.traceability.ambiguous-key"`（其余参数错误沿用 400 `invalid-parameter`，未知/无 accepted 沿用 404 `not-found`）。
   - **单一 schema 来源**：T1 新增 `/v1/traceability/requirement` GET 查询路径（查询参数 `requirementId?`、`requirementKey?`，恰好一个）；`KnowledgeQueryApi__traceability` 与 MCP `traceability_requirement` 的输入 schema 均从该 OpenAPI 路径参数派生（复用 `buildOpenApiDocument`/`traceabilityToolSchemas`），不手写平行 schema。既有 `/v1/traceability/requirement/{id}` 适配器保持冻结，继续只接受 `requirementId`。
   - 响应新增 `requirementKey?: string` 与 `versionState`，封闭取值 `current | historical | unaccepted | conflict | unversioned`，按对象穷尽映射：无 `logicalKey` 为 `unversioned`；有 key 且该 key 解析为 `logical-key-conflict` 且本对象属于其 accepted 候选集为 `conflict`；本对象是该 key 唯一无环 accepted 顶点为 `current`；本对象属于该 key 且 `status` 为 `accepted` 或 `superseded`（非 current/conflict）为 `historical`；其余任何对象（`draft`/`deprecated` 等）为 `unaccepted`。
6. **gaps/报告的按 key 行集**：
   - `traceabilityGaps` 的行集：对存在逻辑键且可唯一解析 accepted 顶点的组取该顶点一行；对所有无 `logicalKey` 的 requirement 对象保留基线逐对象一行。已存在但非 current 的 accepted 历史版本不进入覆盖度行集（可通过 `requirementId` 单独查询，响应标 `versionState=historical`）。
   - **`requirements[]` 行字段的唯一权威定义**：每行恰为 `{ requirementId, requirementKey?, versionState, coverage{implemented,verified}, gaps[], fingerprintState, reviewState, confirmationState }`。`TraceabilityChainBean` 不设 `keyConflicts` 字段：按 `requirementKey` 命中冲突直接返回 `ambiguous-key` 错误；按 `requirementId` 查询始终返回该版本链（`versionState` 按上表）。
   - `TraceabilityGapsBean` 顶层增加 `conflicts: [{ logicalKey, candidateIds[], reason: "multiple-accepted-vertices" | "supersedes-cycle" }]`（按 `logicalKey` UTF-8 排序）与 `unresolvedKeys: [{ logicalKey, state: "no-accepted-version", objectIds[] }]`；`total` 为 `requirements.length`，`kinds` 不变。
   - 治理报告（`governance-state`）目标形状：body 增加 `conflicts[]`、`unresolvedKeys[]`；`requirements[]` 每行恰为 `{ requirementId, requirementKey?, versionState, coverage{implemented,verified}, gapCount, fingerprintState, reviewState, confirmationState }`；覆盖度与 summary 只按行集计算，冲突组不择一计数。
7. **无逻辑键需求的定位**：来源未声明稳定键的需求以 `requirementId`（版本 `ko_` id）查询；路径回退引用 `vfs:<path>#<section>` 只作为证据/锚点或报告中的来源标记，不接受为 `requirementKey` 输入，也不写入 `logicalKey`。

### 2.3 验收标准与待澄清问题

- 验收标准标签（如来源声明的 `AC-*`）与问题标签（如 `Q-*`）由需求来源声明并拥有；KMS 将其视为不透明字符串，只通过需求内容、证据 URI、`confirmation-v1` 的 `acRefs` 或 `test-result-v1` 的 `acs` 引用。
- **T6 契约**：需求对象增加可选元数据 `acceptanceRefs: [{ ref: string, verification: "automated" | "manual" }]`。声明来源为需求文档同目录的 sidecar 文件 `<doc-filename-without-ext>.acceptance.json`（`<doc-filename-without-ext>` 仅剥离最后一个扩展名，与 T1 相同规则），sidecar schema 固定为 `requirement-acceptance-v1`，顶层唯一键 `acceptanceRefs`，每项唯一键 `ref`/`verification`；schema 契约由 `docs/architecture/knowledge-query.md` 拥有并在实现时登记。由需求来源适配器读取；不从 Markdown 正文推断，不扩展 `parseFrontmatter`。校验：`acceptanceRefs` 必须为非空数组（`[]` 拒绝）、`ref` 非空、去重后按 UTF-8 排序、同一 `ref` 不得重复或冲突 `verification`、`verification` 必须在封闭集内；非法 sidecar 跳过该需求对象摄入并在批处理 envelope 的 `skipped` 报告 `{source: "requirement", path, reason: "invalid-acceptance-sidecar" | "invalid-acceptance-refs"}`。`acceptanceRefs` 持久化为对象元数据列（JSON，不进入 `canonicalIdentity`，只读、附加一次）：对象首次写入时设置；已有对象再次摄入时，相同集合（含均缺省）为 no-op，已有非空而输入不同或已有为空而输入非空时，按 `attachAcceptanceRefs` 式一次性附加规则处理——已有非空且不同时拒绝该文档摄入并在 `skipped` 报告 `reason: "acceptance-refs-immutable"`；修改声明须改内容或来源路径产生新 `ko_` 版本。缺少 sidecar 时 KMS 只计算需求级确认与验证，不推测 AC 列表，不伪造分母。`traceability` 响应增加可选 `acceptanceRefs` 字段回显该元数据以便调用方核对分母。
- 验收标准在来源中迁移/合并时保留原标签的历史由来源负责；KMS 只保存版本证据，不重编号。
- 待澄清问题的阻塞性与裁决归来源或 `decision` 对象；KMS 通过内容或决策对象呈现，不新增生命周期值，也不由 AI 标记已解决。
- 细粒度证据使用 `analyzed://<target>/...#chars=<a>-<b>`（KMS 证据解析器支持）与 `repo://<repo>@<commit>/<path>#Lx-Ly`（wiki 生成器证据契约，KMS 仅在对应证据适配器/报告提供时保存与展示）。未知或不可解析证据显式进入事实/缺口通道。

## 3. 身份与命名空间纪律

### 3.1 身份族登记

| 身份族 | 形态 | 所有者 | 语义与稳定性 | KMS 的职责 |
|---|---|---|---|---|
| 需求逻辑键 | `<authority>:<key>`（语法见 T1） | 需求来源 | 跨版本稳定、不复用、不编码状态 | T1 作为 opaque `logicalKey` 摄取与查询 |
| 验收标准/问题标签 | 来源自定（如 `AC-*`、`Q-*`） | 需求来源 | 属于需求内容；迁移不强制重编号、不复用 | 仅内容/证据/元数据引用，不建独立对象或台账 |
| 知识对象 | `ko_<32 hex>` | KMS | 内容寻址版本身份；身份字段变化即新对象 | 确定性代码派生，不手工修改 |
| 派生条目 | `fact-<16 hex>` / `signal-<16 hex>` / `judgment-<16 hex>` | KMS 报告信封 | 通道身份字段规范化 JSON 的 sha256 前 16 hex；同 id 不同自由文本非法 | 确定性代码派生；check 用 `(subject, id)` 语义命名空间 |
| 检查语义 id | `P1..P5`、`E1..E5`、`I1..I3`、`XLANG-EQ-01..07`、`MC-01..09`、`WG000..009`、`EV001..005` 等 | 各自工具 owner | 封闭语义码；在工具或 `(subject, id)` 命名空间内唯一；不随模型重排 | 报告摄入逐字保留；不重命名、不折叠不同量纲 |
| 代码符号 | `nop-code:<symbolId>` | nop-code | 代码符号身份；稳定性由 nop-code 键与别名机制保证 | 只作锚点 ref；不生成、不按名称重推、不本地修补 |
| 业务 DSL 语义 id | `TH-*`、`F-*`、`P-*`、`SC-*`、`INV-*`、`SM-*`、`X-*`、`CHG-*` 等 | 模型/规范/变更包所有者 | 在所属规范或变更包命名空间稳定；语义变化由内容哈希与变更范围追踪 | 只经报告内容与锚点/证据引用，不解析 XML，不转为 KMS id |
| 决策编号 | `D-<two+ digits>` | 决策登记文件所有者 | 永久唯一、只追加；状态 `decided/implemented/superseded/deferred` | 决策文档作为 `decision` 对象摄入；与 `decision-record-v1` 共用类型但以 `provenance.sourcePath` 命名空间区分；不映射两套状态枚举 |
| 路线图/计划 | `WI<n>`、`work-item: M<n>-WI<a>`、收据 `#review-...` / `#audit-...` | 路线图/计划文件所有者 | `WI` 文件内全局递增；收据 id 只在该计划生命周期内有效；状态只在复选框/frontmatter | 作为 `workitem`/`plan` 对象的标题与来源字段；不当需求或符号身份 |
| 资源与证据引用 | `vfs:<path>`、`analyzed://<target>/...#chars=<a>-<b>`、`repo://<repo>@<commit>/<path>#Lx-Ly` | KMS / 摄取与 wiki 生产者 | 位置与版本可随文件或提交变化；证据带 `textHash`/`contentHash` | 只作锚点或证据定位，不作跨版本实体身份 |
| `claimKey` | `sha256(pagePath + '\n' + normalizedStatement)` 安全截断 | wiki 生成器 | 稳定 claim 身份与 ruling 文件名键；随规范化陈述变化 | 只作为报告/证据内容消费，不作需求身份 |
| 内容指纹 | `compileKey`、`graphFingerprint`、`textHash`、`contentHash` | 各生产者 | 内容变化即变化；只用于版本识别与漂移检测 | 用于陈旧/漂移比较与报告时点，不作身份分配 |

### 3.2 身份规则

1. **一主体一权威**：跨域只保存不透明引用；KMS 不生成他域 id，也不接受按名称推定的隐式身份。
2. **永不复用**：对象、需求、验收标准、决策与检查语义 id 废弃后不回收；废弃/取代/迁移通过 `status`、`supersedes` 或明确链接表达。
3. **状态不入 id**：进度、通过/失败、阻塞、负责人、位置不得编码进身份字符串。
4. **分配权**：来源编号由来源工具分配；KMS 自有 id 只由确定性函数派生；AI 不得手造、补号或改号。
5. **命名空间显式**：检查语义 id 必须随 `subject` 解释；跨仓引用必须带 scheme 或完整 `logicalKey`；相同显示名在不同命名空间不是同一身份。
6. **未知保留**：解析失败、缺失、退化或冲突的引用进入缺口/事实/未解析引用通道，不静默丢弃、不猜邻页、不做模糊匹配。
7. **指纹只比较**：确认、陈旧、漂移都通过比较内容指纹或版本得出，不得把指纹改写成新的逻辑编号。

## 4. 追溯关系与证据契约

### 4.1 关系语义

`TypedLink` 基线封闭集为 `derived-from | implements | verifies | supersedes | affects | cites`；T4 增加 `depends-on`。

| 关系 | 起点 → 终点 | 语义 | 约束与异常呈现 |
|---|---|---|---|
| `implements` | requirement → 实现锚点或 ko 对象 | 需求由该实现承载 | 目标须为合法锚点 ref 或 `ko_` id；解析失败进 `unresolved-link`。只有已解析的 `implements` 链腿才使 `coverage.implemented=true`；已存锚点单独不计入 `implemented` |
| `verifies` | test-result → requirement | 测试结果验证该需求 | 契约起点应为 `test-result`。基线中按遍历顺序最后一条有效解析 `verifies` 决定 `verified`，非 `test-result` 链接可能重置已置真的 `verified`；**T2 目标**规定仅 `test-result` 来源计入，其他类型一律不置 `verified` 并报 `unresolved-link` |
| `derived-from` | design / plan / decision / 判定对象 → requirement 或消费的 ko 对象 | 从需求或输入对象派生 | 目标须为已存在 ko 对象；缺失进 `unresolved-link` |
| `depends-on`（T4） | requirement → requirement | 起点需求依赖终点需求 | 仅允许 `requirement → requirement`（目标为 `ko_` id）；源非 requirement 或目标非 ko id/锚点形式的写入直接拒绝；目标不存在/自链/目标存在但非 requirement 分别存为未解析链接 reason `target-not-found`/`self-link`/`wrong-target-type`；依赖环在 `impactAnalysis.dependencyCycles` 暴露 |
| `supersedes` | 新对象 → 旧对象 | 版本、需求或确认取代旧对象 | 旧对象保留；不删除、不重编号；用于 T1 版本解析与 T3 确认链 |
| `affects` | 变更/分析对象 → requirement 或锚点 | 变更或分析影响目标 | 作为影响面线索，不替代 `implements`/`verifies` |
| `cites` | 判定/证明对象 → requirement、锚点或证据 | 引用来源或证据 | 不参与 `implemented`/`verified` 覆盖度主链 |

链接与证据规则：

- 链接可携带证据 blob 引用；证据文本按内容寻址存储，变化生成新 blob 不覆写旧 blob。
- `addLink` 对相同 `(type, to, evidence)` 幂等；相同 `(type, to)` 不同 `evidence` 追加多条。基线链推导只对入向链腿按 `(source.id, link.type, link.to)` 去重并只保留单个 `evidence`（出向链腿按输入链接逐条输出），会合并同来源入向的不同证据。
- **T7 契约**：`TraceabilityChainLeg` 增加 `evidenceRefs: string[]`（始终存在，按 UTF-8 排序去重，无证据时为空数组），聚合该链腿所有匹配链接的不同证据；`evidence?: string` 取 `evidenceRefs[0]`（无证据时缺省）以兼容旧消费者。所有方向（出向、入向、已存锚点）的同一逻辑链腿 `(direction, source.id?, type, to)` 合并为一条链腿并合并 `evidenceRefs`。同一 `(type, to)` 匹配多条链接且写入时解析状态不同，则链腿 `resolved` 为任一匹配链接 `resolved=true`，未解析链接仍逐条保留在 `unresolvedLinks`/缺口。覆盖度按 `(type, to)` 去重，不因证据条数变化。
- 写入时目标缺失或自链不是写失败：持久化为未解析状态并出现在缺口/事实通道。

### 4.2 锚点与证据解析（含 T8）

- 锚点状态封闭为 `matched | degraded | stale | unresolved`；指纹状态封闭为 `absent | matched | stale`：
  - `nop-code:` 锚点在解析器缺失时 `status=degraded`、`fingerprintState=absent`、`confidence=heuristic`，产生 `degraded-anchor`；解析器命中且指纹匹配为 `matched/exact`，指纹不匹配为 `stale`（报告且不静默重链），符号不存在为 `unresolved`。
  - **T8 目标语义**：`nop-code:` 与 `vfs:` 锚点按 scheme 分别解析；`traceabilityChain`、`symbolTraceData` 与 `impactAnalysis` 共用同一解析结果。
    - 解析器注入：`traceabilityChain(store, requirementId, {resolver, resourcePathResolver})` 与 `symbolTraceData(state, ref)` 使用同一对注入 seam（service/state 选项 `nopCodeResolver`、`resourcePathResolver`，默认均为 `null`；测试只能在 seam 注入，禁止伪造默认成功）。`nop-code:` ref 走既有 `NopCodeResolver`（命中无存储指纹 → `degraded/absent`；有指纹比较 `matched/stale`；未命中 → `unresolved`）。`vfs:` ref 走新增 `ResourcePathResolver`：接口返回 `{found: false} | {found: true, path, resourceHash?}`；默认 `null` 或 `found:false` → `unresolved`；命中但存储无指纹或命中无 `resourceHash`（无法比较）→ `degraded`（`fingerprintState: "absent"`，reason 说明无法比较）；存储指纹与命中 `resourceHash` 相等/不等 → `matched`/`stale`。
    - 解析器缺失时（当前默认）：已存 `vfs:` 锚点在链推导中不再被静默跳过，链接级 `vfs:` ref 不再置 `implemented=true`，`symbolTraceData` 不再无条件返回 `resolved: true`；两者均 `resolved=false`、`anchorStatus="unresolved"`，链推导产生 `unresolved-link` 缺口。`fingerprintState` 按实际锚点聚合 `stale > matched > absent`（无锚点时 `absent`）。已存 `nop-code:` 锚点在 `symbolTraceData` 中按 `NopCodeResolver` 解析结果给出 `resolved`（`unresolved` 为 false）与 `anchorStatus`。
    - **`SymbolTraceResponse` 加法契约**（随 T8 实现登记 owner 文档）：每个 `objects[]` 元素增加 `anchorKind?`（存储锚点的 `kind`）、`anchorStatus?: "matched" | "degraded" | "stale" | "unresolved"`、`reason?`（仅锚点腿）；存储锚点的 `leg` 按 kind 映射为 `<anchorKind>-anchor`（`code-symbol` → `code-symbol-anchor`，`resource-path` → `resource-path-anchor`，其余同理；不再把所有存储锚点标为 `code-symbol-anchor`）。顶层增加 `gaps: TraceabilityGap[]`（始终存在，无缺口时为 `[]`）：未解析锚点产生 `kind: "unresolved-link"`、`leg: "<anchorKind>-anchor"`、`ref` 为查询的锚点 ref；`degraded` 锚点产生 `kind: "degraded-anchor"`；`stale` 不产生缺口但 `anchorStatus="stale"` 且聚合 `fingerprintState="stale"`；`expectedTarget` 为 `code-symbol-anchor` 或 `resource-path-anchor`。T8 同时把 `traceabilityChain` 的已存锚点链腿 `leg` 与 `TraceabilityGap.leg` / `TraceabilityLegTarget` 类型从仅 `code-symbol-anchor` 加法扩展为 `<anchorKind>-anchor`（含 `resource-path-anchor`），OpenAPI `SymbolTraceResponse`/`TraceabilityResponse` 与 MCP `symbol_trace`/`traceability_requirement` schema 同源更新。
    - 实现范围包括 `code-anchor.ts`、`traceability.ts`、`http.ts` 的 `symbolTraceData` 与测试；owner 文档同步更新。
- 证据定位遵守各 scheme 的 owner 契约：`analyzed://` 的字节与偏移规则由摄取/证据契约拥有；`repo://` 由 wiki 生成器契约拥有；未知 scheme 或外部未接入 scheme 原样保留为未解析事实，不伪造本地解析。
- 报告时点信息固化为报告内容（如指纹状态），不依赖运行时钟进入身份；报告身份仍由内容决定。

## 5. 生命周期、确认、验证与影响分析

### 5.1 持久状态与推导结论

- 唯一持久状态为知识对象生命周期 `draft | accepted | superseded | deprecated`。
- 覆盖度、缺口、测试结果、确认状态、待复核与影响面在查询时推导；推导结果可作为 `governance-state` 报告对象存储，但报告是派生物，不回流成第二状态面。
- 缺口分类保持封闭集 `unimplemented | untested | unresolved-link | degraded-anchor`。测试失败/跳过/未知、陈旧确认、未验证人工项不进入缺口枚举，而以查询响应的 `verification`/`confirmation`/`reviewState` 字段与 `knowledge-report-v1` 的 `facts`/`signals`/`judgments` 条目表达。

### 5.2 覆盖度与测试结果（T2）

基线覆盖度语义保持：

| 结论 | 推导条件 | 边界 |
|---|---|---|
| `coverage.implemented` | 存在已解析的出向 `implements` 链接 | 已存锚点单独不置真；退化仍计入但报 `degraded-anchor`；不表示行为正确 |
| `coverage.verified` | 存在来自 `test-result` 的已解析 `verifies` 链接（T2 修正来源校验后严格限定 `test-result`） | 不表示测试通过；测试结果由 T2 归一化对象独立表达 |
| `unimplemented` / `untested` | 前者 `implemented=false`，后者 `verified=false` | 缺口分类不变 |

**T2 契约（测试结果归一化）**：

1. **对象表示**：基线原始测试结果文件由 `test-result` 对象保存（body 为按 UTF-8 解码的原始文本，`contentHash` 取自原始文件字节），无 outcome 元数据。T2 新增 `test-result-v1` 归一化 `test-result` 对象，由测试生产者适配器在每次测试运行后生成；写入入口为既有 `tools/knowledge-query/src/producers.ts` 的 `captureTestResults`（经 `ingest-lifecycle --source test-results` 调用，不新建 CLI），由该适配器按本节封闭字段/校验规则生成并写入对象：
   - 原始结果文件字节写入 blob 存储，以其 blobRef（`<sha256>`）记录在 body 的 `rawEvidence` 字段；原始字节不被改写。
   - body 采用确定性行格式 `<key>: <JSON.stringify(value)>`，封闭字段：
     ```text
     test-result-format: "test-result-v1"
     outcome: "passed" | "failed" | "skipped" | "unknown"
     acs: string[]                 # 来源声明的验收标准标签，去重 UTF-8 排序；未知为 []
     rawEvidence: "<sha256>"       # 原始结果文件字节的 blobRef
     ```
   - `title = "test-result :: " + provenance.sourcePath + " :: " + outcome`，`status = "accepted"`；`provenance.contentHash = sha256(canonicalJson({ sourcePath, outcome, acs, rawEvidence }))`（对象键按 UTF-8 排序、无空白）；`bodyHash` 覆盖确定性 body；`provenance.sourcePath` 使用稳定的测试逻辑路径，不把临时运行目录写入身份；`capturedAt` 不参与身份。`outcome`/`acs`/原始证据变化产生新 `ko_` 版本；同一摘要重复摄入幂等。
   - `outcome` 只能由测试生产者从机器可读测试报告判定；无法确定必须写 `unknown`，不得从自由文本猜测。
   - **legacy 映射**：无 `test-result-v1` 字段的旧 `test-result` 对象在 `verification.tests[]` 中映射为 `{objectId, outcome: "unknown", acs: [], rawEvidence: object.bodyHash}`；这里的 `rawEvidence` 是该旧对象 body 文本存入 blob 存储后的 blob hash（body blob）。
2. **查询响应**：`traceability` 增加 `verification`：
   ```text
   verification: {
     tests: [{ objectId, outcome, acs[], rawEvidence }],
     outcomes: { passed, failed, skipped, unknown }
   }
   ```
   `tests[]` 只包含对当前需求对象有已解析 `verifies` 链接的 `test-result` 对象，按 `objectId` 去重（同一对象到同一需求有多条 verifies 链接只出现一次，链接证据保存在 T7 `evidenceRefs[]`）；`outcomes` 按 `tests[]` 中各 `outcome` 计数。`rawEvidence` 按上面 v1/legacy 规则取值。`coverage.verified` 语义不改变；消费方必须同时读取 `verification`，不得把 `verified=true` 当测试通过。
3. **来源校验**：`verifies` 链腿只有起点 `type=test-result` 才计入 `verified`；其他类型来源一律不计入并产生 `unresolved-link`（消除基线遍历顺序依赖）。
4. **人工验证**：T6 声明为 `manual` 的验收标准通过 T3 `confirmation-v1` 记录表达，确认记录必须带证据引用（blob 或证据 URI）；无证据的 manual 项显示为未验证事实，不得由模型补理由。缺少 T6 `acceptanceRefs` 时只给需求级结果，不推测 AC 级完成度。

### 5.3 人类确认与待复核（T3）

**基线**：KMS 有 `decision-record-v1` 决策记录（`decision` 对象，含 `question/verdict/actor/rationale/observedAt/inputs`，`derived-from` 链接到 consumed ko id），但没有把“人类确认需求/验收标准”的专用契约，也没有 `verified.lock`；`knowledge-report-v1` 的 `judgments[]` 身份字段为 `{question, verdict, actor, inputs}`（`rationale`/`observedAt` 不参与身份，同 id 不同自由文本非法）。

**T3 契约**：

1. **确认对象**：确认使用 `type=decision` 的专用格式 `confirmation-v1`（不放进 `knowledge-report-v1` 的 `judgments[]`），沿用 `<key>: <JSON>` 确定性 body 编码与 `derived-from` 链接。字段封闭为：
   ```text
   record-format: "confirmation-v1"
   logicalKey: string | null             # 目标有 logicalKey 时必须等于其值；无 key 目标为 null
   targetObjectId: "ko_<32hex>"
   targetContentHash: "<64hex>"          # 必须等于目标对象 provenance.contentHash
   acRefs: string[]                      # 规范化：省略或 ["*"] 统一写成 ["*"]；[] 拒绝；"*" 不得与其他 ref 混用；其他去重 UTF-8 排序
   verdict: "confirm" | "reject" | "revoke"
   actor: "human:<id>"                   # 只允许 human: 前缀，摄入校验
   rationale: string
   observedAt: "<ISO-8601>"              # 来自评审记录，不取运行时钟
   evidence: string[]                    # blobRef 或证据 URI；覆盖任何 manual acceptanceRef（含 ["*"] 覆盖 manual 项）时至少一项；去重 UTF-8 排序
   attestation: "<pipeline>:<runId>:<sha256>"  # 来源评审产物/审批运行标识
   ```
   - 确定性对象字段：`title = "confirmation :: " + targetObjectId + " :: " + normalizedAcRefs.join(",")`；`status = "accepted"`；`provenance.sourcePath = "confirmation:" + authority`，`authority` 取**目标对象** `logicalKey` 的 authority，目标无 key 时取 `unversioned`；`provenance.producer` 为受信任确认生产者标识；`capturedAt = observedAt`；`links` 含一条 `derived-from → targetObjectId`。
   - `provenance.contentHash = sha256(canonicalJson({ logicalKey, targetObjectId, targetContentHash, acRefs: normalizedAcRefs, verdict, actor, rationale, observedAt, evidence: normalizedEvidence, attestation }))`（对象键 UTF-8 排序、无空白）。`targetContentHash` 指目标对象的 `provenance.contentHash`（`ko_` 身份已包含 `bodyHash`）。
   - `logicalKey` 摄入规则：目标对象有 `logicalKey` 时确认必须提供且等于目标值，省略、`null` 或不等均拒绝；目标对象无 `logicalKey` 时必须省略或提供 `null`（body 统一写入 `null`），提供非空值拒绝。`attestation` 除语法匹配 `^[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+:[0-9a-f]{64}$` 外，其 `<sha256>` 必须等于 blob 存储中存在的审批产物字节哈希（由摄入通道校验；缺失或不匹配拒绝）。
2. **身份与重复**：`confirmation-v1` 对象 id 由既有内容身份派生（列出的 title/status/provenance/body 均确定）；同一内容重复摄入是 dedupe 无操作；不同 `rationale`/`observedAt` 产生不同对象，不覆盖历史确认。再次确认同一目标/验收标准通过追加新确认记录并写 `supersedes` 链接指向被取代旧确认记录。
3. **有效裁决与 scope 计算**：scope 集合 = 确认记录 `acRefs` 中的 `*` 或各 AC ref。规则：
   - 取目标版本（`targetObjectId` 且 `targetContentHash` 匹配）的 accepted 确认。对每个 scope，候选记录 = 覆盖该 scope 的记录（`*` 覆盖全部 scope；具体 ref 只覆盖自身）。若候选记录 A 被同目标版本的记录 B 经已解析 `supersedes` 链取代且 B 也覆盖该 scope，则排除 A。剩余记录按 `(observedAt, objectId)` 升序取最后一条作为该 scope 的有效裁决；`revoke` 与 `reject` 同样参与排序（`revoke` 撤销此前确认，`reject` 否决）。若同一 scope 存在多条未被取代且 `observedAt` 相同而 `verdict` 不同的记录，该 scope 为冲突。
   - `latest` 列出目标版本所有 accepted 且未被同一 scope 的后续确认取代的记录（含冲突记录），按 `(observedAt, objectId)` 升序；被取代记录通过 `KnowledgeQueryApi__symbolTrace` 以旧确认 ko id 为 `ref` 查询入向 `supersedes` 链获得。
4. **覆盖推导**：`acceptanceRefs`（T6）声明的 AC 集合为 scope 分母；`acRefs=["*"]` 或缺省覆盖全部已声明 AC；无 `acceptanceRefs` 时仅需求级 scope `*`。当目标对象声明了 `acceptanceRefs` 时，确认的 `acRefs` 除 `*` 外必须是其子集，含未声明 ref 的确认摄入拒绝（`reason: "unknown-acceptance-ref"`）；`acRefs=["*"]` 允许覆盖全部声明 ref。
   - `confirmation.state`：`confirmed` = 所有分母 scope 均有效 `confirm`；`partial` = 部分 scope 确认且无冲突；`unconfirmed` = 无有效确认或全部被 reject/revoke；`conflict` = 任一 scope 冲突（冲突优先于其他状态，即使部分 scope 已确认）。
   - `confirmedRefs` = 有效确认的 AC ref 列表（需求级 `*` 确认且无 `acceptanceRefs` 时为 `["*"]`；有 `acceptanceRefs` 时展开为全部已声明 ref，按 UTF-8 排序）；`unconfirmedRefs` = 分母中未被确认的 ref（无 `acceptanceRefs` 且未确认时为 `["*"]`，按 UTF-8 排序）；冲突 scope 同时列入 `unconfirmedRefs` 并在 `conflicts[]` 给出。
   - `reviewState`：`current` = 被查询对象是该 key 的唯一 current accepted 顶点且 `confirmation.state=confirmed`；`conflict` = 该 key 解析为冲突或任一 scope 冲突；`pending-review` = 对象为 current accepted 顶点、非 confirmed/conflict，且同一 `logicalKey` 的某个更早 accepted 版本（经 `supersedes` 链从当前顶点可达）曾对至少一个当前缺失 scope 有有效确认；其余情况（含 queried 对象非 current accepted 顶点、partial 无历史确认、完全无确认）为 `unconfirmed`。
5. **查询响应**：`traceability` 增加：
   ```text
   confirmation: {
     targetRequirementId: "ko_...",
     requirementKey?: "<authority>:<key>",
     state: "confirmed" | "partial" | "unconfirmed" | "conflict",
     confirmedRefs: string[],
     unconfirmedRefs: string[],
     conflicts: [{ scope, confirmations: [{ objectId, verdict, observedAt }] }],
     latest: [{ objectId, actor, verdict, acRefs[], observedAt, rationale, evidence[] }]
   },
   reviewState: "current" | "pending-review" | "unconfirmed" | "conflict"
   ```
   `traceabilityGaps.requirements[]` 每行按 §2.2 的权威行定义携带 `reviewState` 与 `confirmationState`（等于 `confirmation.state`），不携带完整 `confirmation` 对象；治理报告行使用相同字段。
6. **受限摄入通道与信任边界**：
   - KMS 的 canonical/MCP 查询面不提供确认写操作；确认只经专用的受限写入 CLI `ingest-confirmations`（只写 `confirmation-v1`，不提供查询/推导；作为唯一新增 CLI 在 owner 文档登记）或等价的 CI 摄入接口进入。写入校验全部字段与规范化规则、`actor: human:` 前缀、`attestation` 存在且其审批产物字节已存入证据/blob、`evidence` 对 manual 非空、`producer` 在操作者配置的受信任生产者 allowlist 内；任一不满足即拒绝该条并报告原因。
   - KMS 不进行人类身份认证：`actor` 与 `attestation` 的真实性由来源评审流程/CI 凭证与审批记录保证；拥有本机 shell 的代理若伪造受信任生产者凭证仍可写入，这是明确记录的残余风险与流程违规，KMS 只能通过 provenance/attestation 留痕与查询暴露，不声称密码学防绕过。
   - 现存通用 CLI（`record-decision.ts`、`ingest-knowledge-report.ts` 等）当前不校验调用者身份；它们不构成 T3 的确认写入路径，T3 的摄入路由必须独立校验并在结果中保留原始 producer/attestation。

### 5.4 待复核与冻结基线

- 待复核由 §5.3 的比较推导，不维护 `verified.lock` 锁文件或刷新动作；确认由人类在来源评审流程完成，CI 在人工批准后把确认记录交给 KMS 摄入。
- 需求内容变化产生新 `ko_` 版本；旧链接与旧确认仍指向旧版本，按逻辑键聚合的查询同时回答“最新版本覆盖”与“历史版本确认”。
- 需求仓库或 CI 导出的冻结基线作为 `measured` 报告/`analysis-finding` 对象摄入；冻结规则（如“只减不增”）由生产者 CI 强制，KMS 只呈现快照与差异，不改写基线、不执行冻结门禁。

### 5.5 `depends-on` 与影响分析（T4）

- T4 将 `depends-on` 加入 `TypedLink` 封闭集：方向为起点需求依赖终点需求；仅允许 `requirement → requirement`，目标必须为 `ko_` id。源对象非 requirement 或目标不是 `ko_` id（含锚点 ref 或非法类型）的写入直接拒绝并报参数/校验错误；目标为 `ko_` 但不存在/自链/存在但非 requirement 时分别存为未解析链接 `reason: "target-not-found" | "self-link" | "wrong-target-type"`（`UnresolvedLink.reason` 封闭集随 T4 加 `wrong-target-type`）。该新增须更新 `knowledge-objects.ts` 与 owner 设计/架构文档。
- 新增只读操作 `KnowledgeQueryApi__impactAnalysis`（`search` scope）与 `/v1/traceability/impact` GET 适配器；MCP 工具 `impact_analysis` 的输入/输出 schema 由 `traceabilityToolSchemas()` 从该 OpenAPI 路径参数与 `ImpactAnalysisResponse` 组件派生。
  - **refs 线协议**：canonical 请求 `{ refs: string[], depth?: integer }`；`/v1` 与 MCP 使用重复查询参数 `refs=<percent-encoded ref>&refs=<...>`（OpenAPI `type: array, items: string, style: form, explode: true`），每个 ref 独立 percent-encode（因此可包含 `/`、`:`、`,` 等字符），MCP schema 为 `refs: string[]`；canonical adapter 将数组原样传给内部实现，不做逗号拆分。`refs` 必须是 `nop-code:<symbolId>` 或 `vfs:<path>` 非空字符串，去重后按 UTF-8 排序；空数组、语法非法、其他 scheme（含 `ko_`/`requirement:`）返回 `nop.err.kq.search.invalid-parameter`。格式合法但无匹配对象/锚点未解析的 ref 不报参数错误，进入 `gaps[]`（`ref` 为该输入 ref）。`depth` 为整数 1..3，缺省 1，非法值 `nop.err.kq.search.invalid-parameter`。
  ```text
  response: {
    refs: string[],                      # 输入去重并按 UTF-8 排序回显
    affectedRequirements: [{ requirementId, requirementKey?, via: [{ kind: "anchor"|"implements"|"affects", ref, sourceObjectId? }] }],
    dependentRequirements: [{ requirementId, requirementKey?, viaRequirementId, depth }],
    regressionTests: [{ objectId, requirementId, outcome, acs[], rawEvidence }],
    gaps: TraceabilityGap[],
    dependencyCycles: string[][],
    fingerprintState: "absent" | "matched" | "stale",
    truncated: boolean,
    warnings: string[]                   # 恒包含 "code-graph-edges-may-be-incomplete"；truncated 时另含 "dependency-depth-truncated"
  }
  ```
- **受影响需求的具体遍历规则**（按 `refs` 中每个 ref 计算并去重）：
  1. requirement 对象携带已存锚点 `ref` 且 T8 解析状态非 `unresolved`：`via.kind="anchor"`。
  2. requirement 对象有 `implements` 链接目标恰为 `ref`（目标 ref 非 `unresolved`）：`via.kind="implements"`。
  3. requirement 对象有 `implements` 链接目标为 ko 对象 X，且 X 携带已存锚点 `ref`（T8 非 `unresolved`）：`via.kind="implements"`，`sourceObjectId=X.id`。
  4. 存在对象 O 携带已存锚点 `ref`（T8 非 `unresolved`）且有 `affects` 链接指向 requirement R：`via.kind="affects"`，`sourceObjectId=O.id`。
  5. 上述解析不成功或锚点 `unresolved` 的引用进入 `gaps[]`（`unresolved-link`/`degraded-anchor`）；不得计入 `affectedRequirements`。
  - 依赖方：从 `affectedRequirements` 出发沿反向已解析 `depends-on`（若 A `depends-on` B，则 B 受影响时 A 为依赖方）扩展到 `depth` 层；受影响需求自身深度为 0，直接依赖方深度为 1，依次递增；同层重复节点去重，节点以最小可达深度 `depth` 记录，`viaRequirementId` 取该最小深度父节点中 requirementId UTF-8 最小者。达到 `depth` 时仍有未展开的依赖方则 `truncated=true`。`dependencyCycles` 从已访问需求子图中找环，每个环按 requirementId UTF-8 排序并以最小 id 为首，环列表按首元素排序；无环为空数组。`regressionTests` 覆盖 `affectedRequirements ∪ dependentRequirements` 的全部 `test-result`，按 `objectId` UTF-8 排序；`outcome`/`acs`/`rawEvidence` 按 T2 映射。
  - `fingerprintState` 聚合本次遍历涉及的全部锚点解析结果（`stale > matched > absent`），无锚点时为 `absent`；`refs`/`affectedRequirements`/`dependentRequirements`/`regressionTests` 数组按标识 UTF-8 排序去重；`via` 按 `(kind, ref, sourceObjectId)` 排序去重。`gaps[]` 使用既有 `TraceabilityGap` 形状（`kind/leg/expectedTarget/reason/ref?`），`ref` 为未解析/退化的输入或锚点 ref。
  - `warnings` 恒包含 `code-graph-edges-may-be-incomplete`（静态调用图不能覆盖动态调用、反射、事件/消息与配置驱动）；响应不得宣称影响面完备。

### 5.6 可观察状态

| 观察状态 | 推导表达 |
|---|---|
| 未开始 | `implemented=false` + `unimplemented` 缺口 |
| 进行中 | `implemented=true`，缺测试（`untested`）或 `verification.outcomes` 显示未通过/未知 |
| 阻塞 | 需求来源中的未解决问题或决策对象；KMS 以内容/决策呈现，不新增生命周期值 |
| 已实现 | 覆盖度为真、`verification.outcomes.failed=0` 且存在 `passed` 测试、manual 项存在带证据的有效人类确认 |
| 待复核 | `reviewState=pending-review`（最新版本相对历史确认缺确认） |
| 已废弃 | 来源生命周期废弃；对象 `status=deprecated` 或新对象经 `supersedes` 指向旧对象 |

## 6. 报告、引用连接与查询接口

### 6.1 报告表面的归属

| 事实/报告 | 对象类型 | 身份/连接方式 | 说明 |
|---|---|---|---|
| 原始测试结果 | `test-result` | T2 归一化对象 `test-result-v1`；`verifies` 链接到 requirement；原始文件作为 `rawEvidence` blob | legacy 原始对象无 outcome 元数据，按 `unknown` 计入 |
| `knowledge-report-v1` 条目 | `derived-knowledge` | 基线：无 anchors/links，`provenance.sourcePath=knowledge-report:<domain>`；T5 增加精确引用记号的 links/anchors 与 `unresolvedRefs` | 四通道 `checks/facts/signals/judgments` 与 `epistemic` 原样保存 |
| 检查结果 | `model-check-result` | 锚点指向模型/资源文件；`status` + `detail`（check-report 投影，NOT-APPLICABLE reason 已丢失）；MC findings 用 `severity` | 与 `knowledge-report-v1` 的 `verdict`+`reason` 及 `check-report-v1` 评测 schema 分属不同字段契约，不互相改写 |
| 人类确认 | `decision`（`confirmation-v1`） | `derived-from → targetObjectId`；`provenance.sourcePath=confirmation:<authority>` | 见 §5.3 |
| 治理发现/分析发现 | `analysis-finding` | 既有锚点/来源链接 | 可被检索与引用 |
| 覆盖度/缺口报告 | `governance-state` | 既有 `traceability-report <scope>` 标题与 supersede 链 | 含 `gaps` 与 `fingerprintState`；T1/T3 目标形状按 §2.2 与 §5.3 |

**T5 契约（`derived-knowledge` 精确引用连接）**：

- 基线 `ingest-knowledge-report.ts` 产出的 `derived-knowledge` 对象不带 links/anchors。T5 规定：仅当报告条目的指定字段中出现**精确引用记号**时，KMS 投影才派生链接/锚点/未解析引用，不做自由文本解析、不做 trim 或大小写折叠。精确记号全集：`requirement:<logicalKey>`、`ko_<32hex>`、`nop-code:<symbolId>`、`vfs:<path>`（整个字段字符串精确匹配）。
- 字段到链接/锚点的固定映射：

| 报告字段 | 记号 | 派生结果 |
|---|---|---|
| `check.subject` / `fact.subject` / `signal.subject` | `requirement:<logicalKey>` 或 `ko_` | `cites` 链接到对应 requirement 对象（`requirement:` 复用 T1 版本解析） |
| `fact.derivedFrom[]` / `judgment.inputs[]` | `requirement:<logicalKey>` 或 `ko_` | `derived-from` 链接到对应 requirement 对象 |
| `signal.suggests[]` | `requirement:<logicalKey>` 或 `ko_` | `cites` 链接到对应 requirement 对象 |
| 上述所有相关字段 | `nop-code:<symbolId>` | 锚点 `kind=code-symbol`、`confidence=heuristic` |
| 上述所有相关字段 | `vfs:<path>` | 锚点 `kind=resource-path`、`confidence=heuristic` |

- 解析失败表示：新增对象元数据 `unresolvedRefs: [{ field: "subject"|"derivedFrom"|"inputs"|"suggests", token: string, reason: "not-found"|"no-accepted-version"|"logical-key-conflict"|"wrong-target-type", candidates?: string[] }]`，按 `(field, token, reason)` UTF-8 排序输出；独立持久化于 `knowledge_object_unresolved_refs` 表，唯一键 `(object_id, field, token)`（不改变 `canonicalIdentity`，由 T5 附加元数据路径幂等写入）；`KnowledgeQueryApi__derivedKnowledge` 的 items 增加 `unresolvedRefs` 字段（加法）。记号解析失败保存到该表，不写入 `unresolvedLinks`（其目标校验不接受 `requirement:` 记号，冲突也没有单一 ko 目标），不导致报告摄入失败。`ko_` 记号存在但对象类型不是 requirement 时 `reason="wrong-target-type"`；`logical-key-conflict` 的 `candidates` 填冲突对象 id（按 UTF-8 排序）；非 `nop-code:`/`vfs:` 的其他锚点 scheme 不在精确记号全集内，作为普通自由文本忽略，不产生 `unresolvedRefs`。`field` 只需报告字段名，所属通道可由对象 body 的 `channel` 读取。
- 同一报告重复摄入幂等；派生 links/anchors 走既有 `addLink`/`addAnchor` 附加路径，不改变 `derived-knowledge` 对象内容 id。`model-check-ingestion.md` 同步更新字段映射与未解析规则。`knowledge-report-v1` 的 `judgment` 保持一般判断记录；需求确认使用 `confirmation-v1`，两者不互相冒充。

### 6.2 检查判定与门禁语义

- `knowledge-report-v1` 的 check 字段为：`verdict ∈ PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION`，`reason` 是独立键且在 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 时必填；不得写成 `NOT-APPLICABLE(reason)` 的复合枚举值。`approx ∈ exact | over | under`；`exact` 必填 `assumptions[]`。
- `check-report-v1` 评测 schema 具备 `verdict` + 独立 `reason`；实际 erp `--report` 投影与 `model-check-result` 对象为 `status` + `detail`，NOT-APPLICABLE reason 在投影中丢失（登记于 `docs/design/model-check-ingestion.md`），KMS 不得补造；MC findings 保留 `severity` 原生量纲。证明工具链的 `unsupported` 是模型/检查结果内容，不是 `knowledge-report-v1` verdict 枚举；业务 DSL 证明报告的 `UNKNOWN`/`PROVED`/`BOUNDED` 等层级属于对应证明层报告内容，摄入时原样保留并在 `epistemic` 类别约束下呈现，不改写成 KMS 四态枚举。各工具的 severity 与四态 verdict 不互相折叠。
- 门禁规则精确为（`docs/design/knowledge-surface-epistemics.md` §5）：MUST 只阻塞非空 `checks` 中 `proved ∧ approx: exact` 的 `FAIL` 条目；`measured`、`heuristic`、`judged`、缺省/非 `exact` 的 `approx` 以及 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 不阻塞。KMS 自身不是需求仓库合入门禁；唯一由 KMS 执行的是治理报告信封发布门 `validateReportEnvelope`：要求 `gaps` 数组存在、`summary`/`conclusion` 句子中不出现固定英文禁语表（如 `complete coverage`、`no gaps` 等），并在 `coverage.withGaps=0` 且需求非空时校验 `gaps` 为空。该机械检查只覆盖固定英文措辞子集；中文及其他表述由政策约束与审查负责，不夸大为全语言检测。

### 6.3 操作与响应契约

- 既有操作：`KnowledgeQueryApi__traceability`、`__traceabilityGaps`、`__symbolTrace`、`__derivedKnowledge`、`__modelChecks` 及其 `/v1` 适配器与 MCP 工具；既有 `/v1/traceability/*` 适配器只做参数/错误码转译并转发 canonical 操作。MCP 出入参只从 OpenAPI 单一来源派生，不手写平行 schema。
- 加法响应字段：
  - `TraceabilityChainBean`：`requirementKey?`、`versionState`（T1）；`verification`（T2）；`confirmation`、`reviewState`（T3）；链腿 `evidenceRefs[]`（T7）；`acceptanceRefs?`（T6）。
  - `TraceabilityGapsBean`：顶层 `conflicts[]`、`unresolvedKeys[]`（T1）；`requirements[]` 行按 §2.2 唯一权威定义携带 `requirementKey?`、`versionState`、`reviewState`、`confirmationState`。
  - `SymbolTraceResponse`：`objects[]` 增加 `anchorKind?`/`anchorStatus?`/`reason?`，存储锚点 `leg` 使用 `<anchorKind>-anchor`；顶层增加 `gaps: TraceabilityGap[]`（T8）。
  - `KnowledgeQueryApi__derivedKnowledge` items：`unresolvedRefs[]`（T5）。
  - 治理报告按 §2.2/§5.3 目标形状增加 `conflicts[]`、`unresolvedKeys[]` 与行字段。
- 新增路径/操作仅：`/v1/traceability/requirement`（T1，同时作为 `traceability_requirement` MCP schema 来源）、`KnowledgeQueryApi__impactAnalysis` + `/v1/traceability/impact` + MCP `impact_analysis`（T4）。不新建 `/trace` 命名空间，不新增第二套 MCP 工具族，不新建追溯索引库或查询/推导 CLI；唯一新增命令行是 T3 的写专用受限摄入 CLI `ingest-confirmations`（在 owner 文档登记，不提供查询/推导）。
- 线协议：`ApiResponse` 成功仅 `data`、失败 `status=-1` + `code`/`msg`；请求体扁平；`@selection` 支持字段投影且未知字段硬失败；错误消息英文并使用已登记 `nop.err.*` 码。T1 错误码 `nop.err.kq.traceability.ambiguous-key`、`errors.field`、`errors.candidates[]`、`errors.state` 与 T4 操作/字段、T3 CLI 登记须在实现时写入 `docs/architecture/api-response-conventions.md` 与治理设计的操作注册表。
- 存储与错误边界：知识对象、链接、锚点与 blob 为持久权威，索引可重建；查询直接读知识对象库。缺失需求版本是 `not-found`；缺失链腿、未解析链接、退化/未解析锚点是缺口/事实，不是 500 或 404。

### 6.4 DSL 与证明结果接入

- 状态机、任务、工作流、规则、对象约束、规格/定理/场景、变更包及其证明由 nop 平台与证明工具链拥有；KMS 不解析模型 XML、不计算证明结论、不重定义领域判定语义。
- 证明与判定结果经 `knowledge-report-v1` 四通道信封、`check-report-v1` 或 `model-check-result` 摄入；判定字段按 §6.2 各契约原样保留，`unsupported`、`UNKNOWN` 与严重度量纲不默认成通过。
- 模型文件以 `vfs:<path>` 锚点关联；当前基线中已存 `vfs:` 锚点会被链推导跳过、链接级 `vfs:` 可能按 degraded 处理、`symbolTrace` 将已存锚点报为 resolved，T8 落地后统一按资源路径解析规则表达（解析器缺失时 `unresolved` + `unresolved-link`）。证明/判定对象通过 `cites` 或 `derived-from`（T5 精确记号或生产者显式链接）指向需求、证据或实现锚点；业务 DSL 语义 id 作为报告内容被引用，不转换为 KMS 身份。

## 7. AI 权限与工作流

### 7.1 标准工作流

1. 开始任务前调用既有查询面取得需求版本、逻辑键（T1 落地后）、实现锚点、测试结果与 `verification`（T2）、确认状态（T3）、缺口；不以全仓搜索或猜测编号代替查询。
2. 需要新增或修改需求、验收标准、测试、实现或证明时，在各自来源仓库按该仓库流程提出变更；需求编号若需分配，由来源仓库授权工具完成。
3. 实现与测试完成后，由生产者适配器把 `test-result-v1` 对象、判定报告、锚点与链接写入或重新摄取到 KMS；验证链接必须携带可回放证据或可解析锚点。
4. 人类在来源评审流程完成需求/验收标准确认与生命周期批准；受信任摄入通道把 `confirmation-v1` 记录交给 KMS 后，`reviewState`/`confirmation` 才更新。
5. 影响分析与覆盖度由 `impactAnalysis`/`traceability` 生成；结果必须带缺口、退化/未解析锚点、指纹时点与 `code-graph-edges-may-be-incomplete` 警示。

### 7.2 权限矩阵

| 动作 | AI | 人类 | 确定性工具/CI |
|---|---|---|---|
| 读取追溯链、缺口、验证、确认状态、影响分析 | 允许 | 允许 | 允许 |
| 提议需求/验收标准/测试/代码/证明变更 | 允许（经来源流程） | 允许 | 允许（按规则校验） |
| 分配需求/验收标准编号 | 只能调用来源授权工具，不得手造 | 按来源规则 | 来源工具 |
| 派生 `ko_`/`fact-`/`signal-`/`judgment-` id | 不直接分配 | 不手工分配 | 确定性代码派生 |
| 写入人类确认（`confirmation-v1`） | 不得；AI 查询面不提供写入口，不得调用受限摄入通道 | 通过来源评审流程并由受信任通道摄入 | 仅人工批准后按 T3 校验摄入 |
| 修改现有确认/判断对象 | 不得伪造或改写 | 通过新增确认并 `supersedes` 旧记录 | 不覆写历史对象 |
| 提升需求生命周期 / 接受需求 | 不得自批 | 按来源流程 | 依人工批准同步 |
| 重命名、复用编号或检查语义 id | 不得 | 不得（走 owner 修订） | owner 登记工具 |
| 把缺口/启发式升级为通过或阻塞门 | 不得 | 不得（改类须 owner 显式修订） | 仅非空 `checks` 中 `proved ∧ exact` 的 `FAIL` 可阻塞 |
| 新增或改写冻结基线 | 不得 | 按来源流程 | 生产者 CI 执行 |
| 生成治理报告 | 可提议或触发 | 可触发 | 报告信封门校验后写入 |

## 8. 设计不变量与已拒绝的方向

### 8.1 不变量

- T1 落地后，每条有 `logicalKey` 的需求在任一查询时刻要么解析出唯一 accepted 版本并可通过 `ko_` id 与 `logicalKey` 相互定位，要么显式报告 `logical-key-conflict`/`no-accepted-version`/`not-found`；不存在隐式择一，`versionState` 对每个可达对象都有封闭取值。
- 任一 `implements`/`verifies`/`derived-from` 链腿要么解析到现存对象/锚点，要么显式出现在 `unresolved-link`/`unimplemented`/`untested`/`degraded-anchor` 报告中；T8 落地后 `vfs:` 锚点在解析器缺失时按 `unresolved` 表达，不冒充已解析。
- `coverage.verified` 永不被解释为测试通过；测试结果由 `verification` 独立表达，人工确认由 `confirmation` 独立表达。
- AI 面向的 canonical/MCP 查询面不提供确认写操作；确认只经受信任的受限摄入通道写入并在失败时拒绝；人类身份的真实性由来源评审/CI 凭证保证，KMS 记录 provenance 与 attestation，不声称密码学验证人类。
- 没有任何查询路径可以返回“完整覆盖/无缺口”式结论；治理报告始终携带 `gaps`；固定英文禁语表是机械子集，中文与其他措辞是政策约束。
- 追溯不依赖凭空生成的代码符号、需求编号或检查 id；所有身份都可回溯到唯一所有者。

### 8.2 已拒绝的方向

| 方向 | 拒绝理由 |
|---|---|
| KMS 内建可编辑需求台账、通用 `trace` CLI、可变确认锁与基线文件 | 产生第二事实源与第二状态面，违背来源权威与单一状态面 |
| 用 `ko_` 内容寻址 id 充当跨版本需求身份 | 需求每次编辑都会变号，链路与确认随内容断裂 |
| KMS 解析源码注解、测试名或 DSL XML | 与代码分析/证明工具链的权威边界冲突，且制造第二身份体系 |
| 把覆盖度布尔值当测试通过或行为正确 | 覆盖关系与结果判定是不同事实，必须分通道表达 |
| 让 AI 写入人类确认或自动消解缺口 | 破坏 `judged` 必须记录判断者/理由的约束与防绕过目标 |
| 用新缺口枚举承载失败/陈旧/人工项 | 缺口枚举保持封闭；其他结论走查询字段与 `facts`/`signals`/`judgments` |
| 锚点缺失时本地补符号或按名称模糊匹配 | 错链比缺口更危险；不确定必须显式可见 |
| KMS 充当需求仓库合入阻断器 | 合入门禁归来源 CI 与证明工具链；KMS 只报告事实并守报告信封门 |

## 9. 验收判据

- 概念模型、身份族登记、关系契约覆盖所有追溯对象；每类身份只有一个权威与一条稳定性规则。
- 生命周期、覆盖度、测试结果、人工确认、待复核与影响分析均可从对象、链接、锚点与报告条目推导，无隐藏的持久状态字段。
- 已交付基线与 T1–T8 增量边界明确：每个增量都有对象 schema/字段、身份影响、写入与校验路径、查询响应/错误契约、兼容规则与 owner 文档更新清单；未落地前不描述为当前运行时行为。
- 人类确认只经受信任摄入通道进入 `confirmation-v1`，AI 查询面不提供确认写操作；`confirmation-v1` 的标题、状态、规范化与哈希输入确定且对无 `logicalKey` 需求可用；KMS 的校验范围与残余信任风险被如实声明。
- 查询仅扩展现有 canonical/MCP 面与加法字段，所有 MCP schema 从 OpenAPI 单一来源派生，遵守 `ApiResponse`、`@selection` 与诚实信封；不新增第二存储、索引、台账或查询/推导命令行（T3 受限写 CLI 为唯一登记例外）。
- DSL/证明结果只经报告与锚点进入 KMS；各报告契约的判定字段、`unsupported`/`UNKNOWN` 与严重度量纲不被改写。
- 报告始终携带缺口与指纹时点；机械英文禁语门与中文/其他措辞的政策约束分别陈述。
- 本文与所引用 owner 文档在身份、状态与门禁语义上无冲突；实现 T1–T8 时必须在同一变更中更新所列 owner 文档；文档引用与时效检查 `npm run check:docs` 通过。
