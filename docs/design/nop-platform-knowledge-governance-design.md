# nop 平台特化知识管控设计（KMS）

Status: draft
Roadmap: `docs/roadmaps/nop-platform-knowledge-governance-roadmap.md`
Related: `docs/design/library-registry-and-access-design.md`,
`docs/architecture/api-response-conventions.md`, `docs/architecture/system-baseline.md`

## 1. 目标与非目标

目标：把 KMS 从"PDF 文档知识服务"演进为 nop 平台（nop-entropy）的**特化知识管控层**——平台全生命周期各处产生的知识对象（需求、设计、计划、测试结果、分析发现、治理状态）统一入库、统一建图、统一检索，并与 nop-code 的深度分析代码图打通锚点，回答跨域问题：

- 需求 R-12 对应哪些实现符号和测试？测试缺失的是哪一段？
- 这条设计决策影响哪些代码与文档？过期了吗（drift）？
- 某次分析发现的缺口，在需求/测试侧有没有归属？

非目标：

- 不在 KMS 内实现代码解析/索引——代码图权威在 nop-code 的 deep-analysis 服务（`nop-entropy/ai-dev/design/nop-deep-analysis/deep-nop-analysis-design.md`，时序与交付权威见其 roadmap `nop-entropy/ai-dev/backlog/deep-analysis-roadmap.md`），KMS 只做锚点引用。<!-- doc-ref: external reason="both paths live in the external nop-entropy / nop-code repositories, not in this checkout" -->
  - 范围裁定（WI1，人工裁决）：该非目标约束 KMS 知识服务——nop-code 已提供的代码解析/索引/代码图能力，知识服务一律经锚点引用复用，不重复建设；本仓 `tools/` 下的独立离线证明工具链对声明式 DSL 模型（xdef / xdsl / xml）的轻量解析不属于知识服务，不在本非目标约束内，但不得重建 nop-code 的代码图能力（见 `docs/design/fsm-proof-toolchain.md` §2）。
- 不新建独立存储引擎；复用内容寻址 blob + SQLite 索引，通过存储 seam（WI14）保留迁移余地。

## 2. 知识对象模型

### 2.1 对象类型（WI1）

所有对象共用一个信封（`document.yaml` 风格 metadata + blob 引用）：

```
KnowledgeObject
  id: ko_<hash>            # 内容寻址
  type: requirement | design | plan | workitem | test-result |
        analysis-finding | decision | governance-state |
        derived-knowledge   # knowledge-report-v1 四通道条目摄取（契约：docs/design/model-check-ingestion.md）
  title, status            # draft|accepted|superseded|deprecated
  provenance: { sourcePath, contentHash, capturedAt, producer }
  body: blobRef            # 原文
  logicalKey?: string      # 需求逻辑键 `<authority>:<key>`（契约：docs/design/requirements-traceability-design.md §2.2；
                           # 语法校验、不可变写入与 `attachLogicalKey` 一次性附加见该节；不进入内容身份，不新铸 ko 版本）
  acceptanceRefs?: [AcceptanceRef]  # T6 需求验收声明 `[{ref, verification ∈ automated|manual}]`（契约：
                           # requirements-traceability-design §2.3；由 `<doc>.acceptance.json` sidecar 声明，
                           # 持久化为 `acceptance_refs` JSON 元数据列，一次性附加、不可变；不进入内容身份，不新铸 ko 版本）
  anchors: [Anchor]        # 2.3
  links: [TypedLink]       # 2.4
```

### 2.2 生产者适配器（WI2）

| 来源 | 映射 |
|---|---|
| nop-entropy 需求文档 | type=requirement；跨版本稳定逻辑键由同目录 sidecar `<doc>.requirement.json`（`{"logicalKey":"<authority>:<key>"}`，唯一键）声明——sidecar 缺省写 `logicalKey=null`，不可读/非法 JSON/键集不符/语法非法/与已存不可变 key 冲突时跳过该文档并在批处理 envelope `skipped` 记录原因，同批其余文档继续；新需求成功写入后，若同 key 存在唯一 accepted 顶点则写 `supersedes` 链（契约：requirements-traceability-design §2.2(3)）。验收分母由同目录 sidecar `<doc>.acceptance.json`（schema `requirement-acceptance-v1`，顶层唯一键 `acceptanceRefs`，契约：requirements-traceability-design §2.3 T6）声明：非空数组、ref 非空且唯一、按 UTF-8 排序、`verification ∈ automated|manual`；结构性失败（不可读/非法 JSON/键集不符）报 `skipped` `invalid-acceptance-sidecar`，内容失败（空数组/空 ref/重复/越界 verification）报 `invalid-acceptance-refs`，与已存非空集合不同报 `acceptance-refs-immutable`，同批其余文档继续；缺 sidecar 不推测分母 |
| `docs/plans/**/*-plan.md`、`docs/roadmaps/*.md`（含 checkbox 状态） | plan / workitem / governance-state |
| `test-results/`、e2e 日志 | test-result；`captureTestResults` 生成 T2 `test-result-v1` 归一化对象（契约：requirements-traceability-design §5.2）：原始结果文件字节入 blob，body 为封闭四字段确定性行格式 `test-result-format: "test-result-v1"` / `outcome ∈ passed|failed|skipped|unknown` / `acs[]`（去重 UTF-8 排序，未知 `[]`）/ `rawEvidence: <sha256>`（原始字节 blobRef）；`title = "test-result :: " + sourcePath + " :: " + outcome`，`status=accepted`，`contentHash = sha256(canonicalJson({sourcePath, outcome, acs, rawEvidence}))`；`outcome` 只由机器可读测试报告形态（node:test JSON reporter、TAP）判定，无法判定一律 `unknown`，不从自由文本猜测；`sourcePath` 为稳定逻辑路径，`capturedAt` 不参与身份，同摘要重复摄入幂等，outcome/acs/原始证据变化新铸 `ko_` 版本 |
| decisions/ 目录、ADR | decision |
| 代码图缺口导出（nop-code gaps） | analysis-finding |
| `tools/plan-status.mjs --roadmap` 的文本状态输出（roadmap/workitem 健康度） | governance-state（结果映射为对象 body，provenance 记 roadmap 路径与采集时点；WI11 交付含为 plan-status.mjs 增加 `--json` 机器可读模式） |

采集方式：定时/触发式拉取 + 内容哈希去重（blob 层天然幂等）；每次采集记录 producer 标识，checkbox 类高频变更走采集合并窗口（见 §7 风险 2）。

### 2.3 锚点（Anchor）协议（WI6/WI7）

锚点是 KMS 对象指向外部权威图的"弱引用"：

```
Anchor { kind: code-symbol | resource-path | biz-method | orm-field,
         ref: "nop-code:<symbolId>" | "vfs:<path>",
         graphFingerprint?: string,   # 可选，见三态语义
         confidence: exact | heuristic }
```

- 锚点解析走 nop-code GraphQL（符号查找/资源路径查找）。
- **按 scheme 解析（T8）**：`nop-code:` ref 走 `NopCodeResolver` seam，`vfs:` ref 走 `ResourcePathResolver` seam（接口 `{found:false} | {found:true, path, resourceHash?}`）；两者均为选项注入、默认 `null`，`traceabilityChain`、`symbolTraceData` 与各查询面共用同一对 seam（选项键 `resolver`/`nopCodeResolver` 与 `resourcePathResolver`）。`ResourcePathResolver` 缺失或 `found:false` 时锚点诚实呈现为 `unresolved`；命中但存储无指纹或命中无 `resourceHash`（无法比较）为 `degraded`（`fingerprintState:"absent"`）；指纹相等/不等为 `matched`/`stale`。存储锚点链腿按 kind 命名为 `<anchorKind>-anchor`（`code-symbol`/`resource-path`/`biz-method`/`orm-field`，无解析器的 kind 呈现 `unresolved`），`TraceabilityGap.leg`/`TraceabilityLegTarget` 同步扩展。
- **fingerprint 三态**：`absent`——指纹源（nop-code `getGraphFingerprint`，属对方 deep-analysis roadmap WI10，尚未实现）未就绪，锚点降级为 `confidence=heuristic` 照常工作；`matched`——建锚与消费时指纹一致；`stale`——不一致，结果标注 stale anchor 防止静默错链。WI6/WI7 先以 absent 模式上线，对方 WI10 交付后升级为必填校验。
- **URI scheme**：`nop-code:` 是新 EvidenceUri scheme，需扩展 `evidence.ts` 的 `parseEvidenceUri`/`resolveEvidenceUri`；解析失败复用现有 `UnresolvedEvidence` 结构承接 unresolved-anchors 通道（诚实信封原则）。
- **依赖时序**：nop-entropy deep-analysis roadmap 的 WI10（指纹）/WI8（符号查询面）是 M3 前的外部依赖；WI15 之前锚点协议不假设其已交付。

### 2.4 类型化链接（TypedLink）

```
TypedLink { type: derived-from | implements | verifies | supersedes |
                  affects | cites | depends-on,
          to: ko_id | anchor_ref, evidence: blobRef }
```

需求–实现–测试链路由三类 link + anchor 组成：requirement —implements→ anchor(code-symbol) ←verifies— test-result。任何一环缺失即可被覆盖度查询暴露（WI8），缺失本身是查询结果而非错误。

- **来源校验与 verification（T2，契约：requirements-traceability-design §5.2）**：`verifies` 链腿只有起点 `type=test-result` 才计入 `coverage.verified`；其他类型来源一律产生 `unresolved-link` 缺口且不计入，判定由已解析 test-result 验证方集合推导，与遍历顺序无关。`traceability` 查询响应携带 `verification: { tests: [{ objectId, outcome, acs[], rawEvidence }], outcomes: { passed, failed, skipped, unknown } }`——`tests[]` 只含对当前需求有已解析 `verifies` 链接的 `test-result` 对象，按 `objectId` 去重排序，`outcomes` 按 `tests[]` 计数；v1 对象投射归一化 body 字段，legacy（无 `test-result-v1` 字段）对象映射为 `{objectId, outcome: "unknown", acs: [], rawEvidence: bodyHash}`（body 文本 blob hash）。`coverage.verified` 语义不改变：`verified=true` 只表示存在已解析的 test-result verifies 链接，不表示测试通过，消费方必须同时读取 `verification`。`traceability` 查询响应另携带可选 `acceptanceRefs`（T6）回显该需求对象元数据中的验收分母（UTF-8 排序），供调用方核对分母；缺 sidecar 时该字段缺省，不伪造空数组分母。

`supersedes` 同时承载需求版本链：对同一 `logicalKey` 的多个 `accepted` 候选，唯一的版本解析器（查询与报告共用，见 requirements-traceability-design §2.2(4)）取 `supersedes` 传递闭包——无环且恰一个顶点即选中；有环（`supersedes-cycle`）或顶点数 ≠1（`multiple-accepted-vertices`）判定 `logical-key-conflict`，全部候选归入冲突，不按 `capturedAt` 或内容哈希择一；候选集为空时按是否存在非 accepted 版本区分 `no-accepted-version` 与 `not-found`。

- **需求依赖（T4，契约：requirements-traceability-design §5.5）**：`depends-on` 方向为起点需求依赖终点需求，仅允许 `requirement → requirement` 且目标必须为 `ko_` id——源对象非 requirement 或目标不是 `ko_` id（含锚点 ref、`requirement:` 记号或其他非法类型）的写入直接拒绝并报参数/校验错误；目标为 `ko_` 但不存在/自链/存在但非 requirement 时分别存为未解析链接 `reason: "target-not-found" | "self-link" | "wrong-target-type"`（`UnresolvedLink.reason` 封闭集含 `wrong-target-type`）。依赖关系是影响分析遍历（§3 `KnowledgeQueryApi__impactAnalysis`）与依赖方扩展的输入，未解析的 depends-on 链接不参与遍历。

- **derived-knowledge 精确引用连接（T5，契约：requirements-traceability-design §6.1；字段映射与未解析规则登记于 docs/design/model-check-ingestion.md）**：`ingest-knowledge-report` 在每次成功 put 后（created 与 deduped 路径皆然）对报告条目的引用字段做精确记号派生：`subject`/`suggests` 的 `requirement:`/`ko_` 记号 → `cites` 链接（`requirement:` 复用 T1 版本解析器）、`derivedFrom`/`inputs` → `derived-from` 链接、`nop-code:` → `code-symbol` 启发锚点、`vfs:` → `resource-path` 启发锚点；整个字段字符串（或数组元素）精确匹配封闭记号全集，其余字符串作为普通内容忽略。解析失败的记号不写任何 link/anchor（不走 `addLink`/`addAnchor` 附加路径），只写对象附加元数据 `unresolvedRefs`（`{field, token, reason ∈ not-found | no-accepted-version | logical-key-conflict | wrong-target-type, candidates?}`，按 `(field, token, reason)` UTF-8 排序）到 `knowledge_object_unresolved_refs` 表（唯一键 `(object_id, field, token)`，不进入内容身份，经 seam 的 `replaceUnresolvedRefs`/`getUnresolvedRefs` 读写），不写 `unresolvedLinks`、不阻塞摄入。deduped 路径同样重新执行解析：迟到的 requirement 对象使过期 unresolvedRefs 行被清除、现已可解析的链接/锚点经幂等附加路径补挂，对象 id 不变。`KnowledgeQueryApi__derivedKnowledge` items 加法携带 `unresolvedRefs`（仅非空时出现）。

### 2.5 nop 资源感知索引（WI4）

KMS 图中新增 nop 资源节点（与 Anchor 互补：Anchor 是弱引用，本节是 KMS 自己持有的可导航节点）：

- 节点 kind：`nop-resource`（VFS 路径），属性含 `dslKind`（view/xbiz/xmeta/orm/flux）、`moduleId`、`deltaLayer`；模块结构（`app.module.yaml` dependsOn）入为模块级节点与边。
- 数据来源：采集自 nop-code 侧资源依赖索引的导出（对方 roadmap WI1/WI3），KMS 不自行解析 XDSL；对方索引未就绪时先以目录清单粒度（路径 + kind 推断）入库，标注 `granularity=path-list`。
- graph.ts：`EDGE_KINDS` 扩展 `nop-module-dep`、`nop-delta-override` 两种边。

## 3. 检索与图导航

- **索引扩展**：新对象类型接入现有索引构建流程（`store.ts` 的 `rebuildAtomically`/`rebuildFts` + `chunk.ts` 分块），类型作为过滤维度（WI1 时顺带收拢统一索引入口，若实现中仍有价值）；术语表（`glossary.yaml`）扩充 nop 术语包（WI5）供查询理解。
- **图导航**：`graph.ts` 增加对象类型节点与 TypedLink 边（`crossrefs.ts` 现有 `CROSSREF_KINDS` 仅 relates-to/parent-of，implements/verifies/supersedes/affects/cites 为新增 kind，沿用其模式）；跨锚点导航（文档图 → 代码图）封装为独立模块 `code-anchor.ts`：输入 ko_id，返回代码图侧路径/影响结果（调用 nop-code GraphQL）。
- **deepsearch 扩展**：deepsearch 是预算驱动的轮次引擎（presets quick/standard/deep，langgraph + sequential fallback 双实现），在其节点图中新增 `cross-code-graph` 节点（retrieve 之后、verify 之前），受 max-llm-calls/wall-clock-ms 预算约束；两个引擎实现都要接线；代码图返回的 gaps 原样带回，不吞掉。
- **覆盖度查询 API**（WI8）：canonical 操作登记在 `/r/` 面，`/v1/traceability/*` 仅作为兼容适配器（见 §5）：
  - canonical：`KnowledgeQueryApi__traceability`（恰接受 `requirementId`（版本 ko_ id）或 `requirementKey`（经上述解析器解析的逻辑键）之一；响应携带 `requirementKey?` 与封闭集 `versionState ∈ current|historical|unaccepted|conflict|unversioned`；冲突回 `nop.err.kq.traceability.ambiguous-key` 携带排序 `errors.candidates[]` 与 `errors.reason`）、`KnowledgeQueryApi__traceabilityGaps`（按 key 行集：可唯一解析 accepted 顶点的组取该顶点一行，无 key 需求逐对象一行，非 current 历史 accepted 版本不入行集；顶层 `conflicts[]`/`unresolvedKeys[]`；行字段恰为 `{requirementId, requirementKey?, versionState, coverage, gaps[], fingerprintState, reviewState, confirmationState}`，`reviewState`/`confirmationState` 由 T3（契约：requirements-traceability-design §5.3(4)/(5)）从存储的 `confirmation-v1` 对象在查询时推导：`confirmationState = confirmation.state ∈ confirmed|partial|unconfirmed|conflict`（冲突优先），`reviewState ∈ current|pending-review|unconfirmed|conflict`）、`KnowledgeQueryApi__symbolTrace`（反向：经 anchor/link 关联到某 ref 或 ko id 的对象；按 §2.3 的 scheme seam 真实解析，`objects[]` 锚点腿携带 `anchorKind?`/`anchorStatus?`/`reason?`，存储锚点腿命名为 `<anchorKind>-anchor`，顶层 `gaps[]` 始终存在——unresolved 锚点报 `unresolved-link`、degraded 锚点报 `degraded-anchor`，`fingerprintState` 按实际锚点聚合）
- **人类确认（T3）**（契约：requirements-traceability-design §5.3）：确认使用 `type=decision` 的专用格式 `confirmation-v1`（`tools/knowledge-query/src/confirmations.ts`；`provenance.sourcePath = "confirmation:" + <目标 logicalKey 的 authority，无 key 时 unversioned>` 命名空间），字段封闭为 `{logicalKey, targetObjectId, targetContentHash, acRefs, verdict ∈ confirm|reject|revoke, actor: "human:<id>", rationale, observedAt, evidence[], attestation}`；`title = "confirmation :: <targetObjectId> :: <normalizedAcRefs.join(",)">`、`status=accepted`、`capturedAt=observedAt`、`contentHash = sha256(canonicalJson(契约字段集))`、`derived-from → targetObjectId` 链接均确定性派生；`acRefs` 规范化（省略或 `["*"]` → `["*"]`；`[]` 拒绝；`*` 不与其他混用；其余去重 UTF-8 排序）且除 `*` 外必须是目标 `acceptanceRefs` 的子集（未声明 ref 拒绝 `unknown-acceptance-ref`）；目标有 key 时 `logicalKey` 必须相等、无 key 时必须省略/null（body 统一写 null）；`attestation` 语法 `<pipeline>:<runId>:<sha256>` 且其 sha256 必须等于 blob 存储中存在的审批产物字节哈希；覆盖 manual acceptanceRef（含 `["*"]`）时 `evidence` 至少一项。同内容重复摄入 dedupe 无操作，不同 rationale/observedAt 新铸对象不覆盖历史，再确认通过追加新记录并写 `supersedes` 链接取代旧记录。
- **受限摄入 CLI（唯一新增 CLI）**：`node tools/knowledge-query/src/ingest-confirmations.ts --input <records.json> --producer <id> [--allow <p1,p2,...>] [--db ...] [--blob-root ...]`（只写 `confirmation-v1`，不提供查询/推导输出；沿用 `tools/knowledge-query/src/cli.ts` 的 parseArgs/isEntrypoint/runMain 工具库，不改其职责；入口文件 `tools/knowledge-query/src/ingest-confirmations.ts`）。`producer` 必须在操作者 `--allow` 配置的受信任 allowlist 内（缺省/空 = 全部拒绝，诚实缺省）；逐条校验上述契约，任一不满足拒绝该条并报告封闭集 reason（登记于 docs/architecture/api-response-conventions.md），坏记录不阻塞其余记录。canonical/MCP/`/v1` 查询面不提供任何确认写操作；AI 不得写入人类确认，不得调用受限摄入通道（§7 权限矩阵）。查询推导（`traceability.confirmation` + `reviewState`，`traceabilityGaps` 行与治理报告行的 `reviewState`/`confirmationState`）全部由存储对象在查询时计算：无第二状态面、无 `verified.lock`、无冻结基线文件；`coverage.verified` 永不被解释为确认。
- **信任边界（如实声明）**：KMS 不进行人类身份认证；`actor` 与 `attestation` 的真实性由来源评审流程/CI 凭证与审批记录保证。拥有本机 shell 的代理若伪造受信任生产者凭证仍可写入——这是明确记录的残余风险与流程违规，KMS 只通过 provenance/attestation 留痕与查询暴露，不声称密码学防绕过；该残余风险同时登记在 `ingest-confirmations --help` 帮助文本中。

  - 兼容面：`GET /v1/traceability/requirement?requirementId=|requirementKey=`（恰一个查询参数；冲突映射 409，参数错误 400，未知/无 accepted 404）、冻结的 `GET /v1/traceability/requirement/{id}`（只接受版本 id）、`GET /v1/traceability/gaps?kind=...`、`GET /v1/traceability/symbol/{ref}`，均转发到 canonical 操作，不独立实现逻辑；`KnowledgeQueryApi__traceability` 与 MCP `traceability_requirement` 的输入 schema 从该 OpenAPI 查询路径经 `buildOpenApiDocument`/`traceabilityToolSchemas` 派生，不手写平行 schema；错误码与 errors 字段随实现登记在 `docs/architecture/api-response-conventions.md`。
- **影响分析（T4）**（契约：requirements-traceability-design §5.5）：`KnowledgeQueryApi__impactAnalysis`（search scope）接收 `{ refs: string[], depth?: integer }`，`refs` 每项必须为非空 `nop-code:<symbolId>` 或 `vfs:<path>`，去重后按 UTF-8 排序，空数组、语法非法或其他 scheme（含 `ko_`/`requirement:`）返回 `nop.err.kq.search.invalid-parameter`；`depth` 为整数 1..3 缺省 1。受影响需求按五条遍历规则计算（已存锚点非 unresolved → via `anchor`；implements 目标恰为该 ref 非 unresolved → via `implements`；implements 目标 ko 携带非 unresolved 已存锚点 → via `implements` + `sourceObjectId`；对象携带非 unresolved 锚点且有 `affects`→requirement → via `affects` + `sourceObjectId`；解析不成功或锚点 unresolved 进 `gaps[]`，不计入受影响）。依赖方从受影响集合沿反向已解析 `depends-on` 扩展到 `depth` 层：最小可达深度记录、`viaRequirementId` 取最小深度父节点中 requirementId UTF-8 最小者、达 depth 仍有未展开依赖方时 `truncated=true` 并追加警告 `dependency-depth-truncated`。响应 `{refs, affectedRequirements[], dependentRequirements[], regressionTests[]（T2 映射，覆盖受影响∪依赖方全部 test-result）, gaps[], dependencyCycles[][]（环内 UTF-8 排序、最小 id 为首、列表按首元素排序）, fingerprintState（stale > matched > absent）, truncated, warnings[]}`；`warnings` 恒含 `code-graph-edges-may-be-incomplete`，响应不宣称影响面完备。兼容面 `GET /v1/traceability/impact?refs=<percent-encoded>&refs=<...>&depth=` 使用重复查询参数（OpenAPI `style: form, explode: true`），每个 ref 独立 percent-encode；MCP `impact_analysis` 的输入/输出 schema 由 `traceabilityToolSchemas()` 从该 OpenAPI 路径与 `ImpactAnalysisResponse` 组件派生。派生逻辑位于 `tools/knowledge-query/src/impact.ts`，传输面只做参数解析与错误转译。

## 4. 治理闭环（WI3/WI9/WI11）

- **状态生命周期**：status 变迁记录在 decisions 风格的追加日志中；superseded 对象保留并回链。
- **Drift 检测**：复用 `check-doc-timeliness`/`check-doc-references` 模式，新增两类检查：锚点指纹过期（代码漂移）、link 目标失效（知识漂移）。检查结果生成 type=analysis-finding 的对象，进入同一检索/图体系。
- **治理报告**（WI9）：覆盖度/gap 报告是普通 KnowledgeObject（type=governance-state），可被引用、可被 supersede；报告必须携带 gaps 段落，禁止"完整无缺口"式结论措辞（信封校验做成发布门）。
  - T1 行集口径：报告 body 携带 `conflicts[]`/`unresolvedKeys[]`；`requirements[]` 每行 `{requirementId, requirementKey?, versionState, coverage{implemented,verified}, gapCount, fingerprintState, reviewState, confirmationState}`（`reviewState`/`confirmationState` 按 T3 §5.3 从存储确认对象查询时推导，见 §3 人类确认）；覆盖度与 summary 只按行集计算，冲突组不择一计数（契约：requirements-traceability-design §2.2(6)）。

## 5. 控制台与 MCP（WI10/WI12）

- React 控制台新增三个视图：需求地图（requirement → 实现符号 → 测试三点连线）、覆盖矩阵（需求×测试）、缺口看板（untested/unimplemented/stale-anchor）。
- 代码图侧内容以嵌入链接方式跳转到 nop-code 图工作台（深链 + fingerprint 参数，absent 态省略该参数），KMS 不复刻代码图 UI。
- MCP：在现有 server 增加上述 traceability 查询工具，出入参 schema 与 canonical 操作同源（openapi 生成管线复用）；新操作一并纳入 `@selection` 投影与未知字段硬失败语义。

## 6. 向 nop-entropy 迁移（WI13–WI15）

- **API 层**：canonical `/r/{BizObj}__{method}` 操作逐个迁移为 nop GraphQL BizModel bean；响应形状守 `ApiResponse` 约定（成功 status=0 时仅 data，失败时 code/msg；请求 flat body）；迁移期间 REST/MCP 为兼容壳，内部转发。
- **存储 seam**（WI14）：在既有 `StorePort` 边界（`tools/knowledge-query/src/store.ts`，受 `check-store-seam` 守护）上重构为面向知识对象的粗粒度 `KnowledgeStore` 接口（get/put/query/graph），并给出消除 `StorePort.db` deprecated 直连 SQL 通道的路径；SQLite 实现与未来平台持久化实现互换。
- **图统一**（WI15）：统一查询面 = nop-code 图（代码权威）+ KMS 对象图（知识权威），经 Anchor/`code-anchor.ts` 连接；不把两图物理合并成一张表，保持各自权威与各自指纹。

## 7. 风险与开放问题

1. **锚点稳定性**：符号 id 在索引重建后可能变化。对策：fingerprint 校验 + 按路径/名称的次级重解析；仍失败的进 unresolved 通道。
2. **采集风暴**：roadmap/plan checkbox 高频变更。对策：采集端按内容哈希去重 + 变更合并窗口（如 5 分钟）。
3. **中文/术语查询质量**：术语包需持续维护；术语缺失时查询扩展降级为原文检索并在结果中标注。
4. **两图指纹不同步**：KMS 报告引用的代码图状态可能滞后。对策：报告生成时固化指纹值并写入 provenance，消费端可见其时点。
