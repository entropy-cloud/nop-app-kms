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
  anchors: [Anchor]        # 2.3
  links: [TypedLink]       # 2.4
```

### 2.2 生产者适配器（WI2）

| 来源 | 映射 |
|---|---|
| nop-entropy 需求文档 | type=requirement |
| `docs/plans/**/*-plan.md`、`docs/roadmaps/*.md`（含 checkbox 状态） | plan / workitem / governance-state |
| `test-results/`、e2e 日志 | test-result |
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
- **fingerprint 三态**：`absent`——指纹源（nop-code `getGraphFingerprint`，属对方 deep-analysis roadmap WI10，尚未实现）未就绪，锚点降级为 `confidence=heuristic` 照常工作；`matched`——建锚与消费时指纹一致；`stale`——不一致，结果标注 stale anchor 防止静默错链。WI6/WI7 先以 absent 模式上线，对方 WI10 交付后升级为必填校验。
- **URI scheme**：`nop-code:` 是新 EvidenceUri scheme，需扩展 `evidence.ts` 的 `parseEvidenceUri`/`resolveEvidenceUri`；解析失败复用现有 `UnresolvedEvidence` 结构承接 unresolved-anchors 通道（诚实信封原则）。
- **依赖时序**：nop-entropy deep-analysis roadmap 的 WI10（指纹）/WI8（符号查询面）是 M3 前的外部依赖；WI15 之前锚点协议不假设其已交付。

### 2.4 类型化链接（TypedLink）

```
TypedLink { type: derived-from | implements | verifies | supersedes |
                  affects | cites, to: ko_id | anchor_ref, evidence: blobRef }
```

需求–实现–测试链路由三类 link + anchor 组成：requirement —implements→ anchor(code-symbol) ←verifies— test-result。任何一环缺失即可被覆盖度查询暴露（WI8），缺失本身是查询结果而非错误。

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
  - canonical：`KnowledgeQueryApi__traceability`（requirement/{id} 链路 + 缺口）、`KnowledgeQueryApi__traceabilityGaps`（kind=untested|unimplemented|stale-anchor）、`KnowledgeQueryApi__symbolTrace`（反向：代码符号关联的需求/测试）
  - 兼容面：`GET /v1/traceability/requirement/{id}`、`GET /v1/traceability/gaps?kind=...`、`GET /v1/traceability/symbol/{ref}`，均转发到 canonical 操作，不独立实现逻辑；WI8 落地时同步更新 `docs/architecture/api-response-conventions.md` 的操作注册表。

## 4. 治理闭环（WI3/WI9/WI11）

- **状态生命周期**：status 变迁记录在 decisions 风格的追加日志中；superseded 对象保留并回链。
- **Drift 检测**：复用 `check-doc-timeliness`/`check-doc-references` 模式，新增两类检查：锚点指纹过期（代码漂移）、link 目标失效（知识漂移）。检查结果生成 type=analysis-finding 的对象，进入同一检索/图体系。
- **治理报告**（WI9）：覆盖度/gap 报告是普通 KnowledgeObject（type=governance-state），可被引用、可被 supersede；报告必须携带 gaps 段落，禁止"完整无缺口"式结论措辞（信封校验做成发布门）。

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
