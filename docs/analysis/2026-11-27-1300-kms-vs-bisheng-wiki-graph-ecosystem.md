# KMS 与 Bisheng / Wiki 知识库 / Graph RAG 生态深度对比

> 日期：2026-11-27
> 范围：`~/ai` 下的 Bisheng（毕昇）、6 个 wiki 知识库项目、4 个知识图谱/RAG 项目，与 `~/app/nop-app-kms` 的逐项功能对比。
> 结论基于本机实际检出源码；所有项目均已尝试更新，版本见下表。

## 1. 分析范围与版本

| 项目 | 类别 | 更新前 | 当前 HEAD | 更新状态 |
| --- | --- | --- | --- | --- |
| `bisheng` (dataelement/bisheng) | 企业级 Agent 平台 + 知识库 | `ca4ca8b` | `f11fca29` (2026-11-25) | 浅层 fetch + reset 成功 |
| `llm_wiki` (nashsu/llm_wiki) | Karpathy 编译式 wiki（桌面） | `e08cfce` | `e08cfce` | 已是最新 |
| `openwiki` (langchain-ai/openwiki) | Git 原生、证据版本化代码 wiki | `2e3293b` | `dcb803e` (2026-11-17) | fast-forward |
| `SAG-Wiki` (Zleap-AI/SAG-Wiki) | 无 embedding 的原文证据检索 | `c78ba21` | `b6940ac` (2026-11-24) | fast-forward |
| `sage-wiki` (xoai/sage-wiki) | 编译式 wiki + 类型化图（最接近 kms） | `63c9d7b` | `63c9d7b` | 已是最新 |
| `karpathy-llm-wiki` (Astro-Han/karpathy-llm-wiki) | 极简 skill 版 wiki | `eafcc77` | `eafcc77` | 已是最新 |
| `jev-knowledge-base` (jarodreyes/jev-knowledge-base) | 多 KB 路由/范围判定 demo | `6074ab7` | `6074ab7` | 已是最新 |
| `graphify` (Graphify-Labs/graphify) | 文档→知识图谱 CLI | `91f4d12` | `ac8bbb67` (2026-11-27) | fast-forward |
| `graphify-knowledge-graph-docs` | Graphify 中文文档 | `dcf6b9e` | `dcf6b9e` | 已是最新 |
| `trustgraph` (trustgraph-ai/trustgraph) | 企业级 Graph RAG 平台 | `ea19308` | `17e5d74` (2026-11-12) | fast-forward |
| `UltraRAG` (OpenBMB/UltraRAG) | 模块化 RAG 框架 | `af3bd9e` | `5f48fff` (2026-11-07) | fast-forward |

网络多次超时；Bisheng 用 `git fetch --depth=1 origin main` + `reset --hard FETCH_HEAD` 更新（无本地改动），其余通过重试完成。

**KMS 基线**（来自 `docs/architecture/system-baseline.md` 与本报告 §1–13）：PDF → `analyzed/<target>/state.yaml` 唯一权威 + 可恢复 S0–S6；outline 驱动 headingize（实测 113/113 书签命中）；句子边界 + Markdown 分节 + heading path；SQLite FTS5 trigram + 向量双通道 RRF + 复合重排 + MMR；词表/双语/概念图；deterministic deep + LLM deepsearch（引用验证）；canonical `/r/{BizObj}__{method}` + `ApiResponse` + `@selection` + nop 错误码 + trace；REST/MCP/console；JS→Java 迁移契约。

## 2. Wiki 知识库项目对比

（详见下方 §2.1–2.7，基于本机源码分析）

### 2.1 sage-wiki — 与 KMS 最接近的设计孪生

- 架构几乎同形：`raw/` 不可变 → 编译器生成 `wiki/` + `.sage/wiki.db`（FTS5 + 向量 + 本体 + 队列）+ `.manifest.json`（源↔文章映射）；图是“编译输出”而非第二数据库（README.md:32-36）。
- 检索统一管线：强信号 BM25 探测（top≥0.4 且 2× gap 跳过改写）→ 1 次 LLM 产生 2 lex + 1 vec + 1 HyDE → chunk/doc BM25 + 向量 + 图邻近（≤2 跳）→ 文档键加权 RRF `w/(60+rank)` → rerank top-15（位置权重 75/25、60/40、40/60）→ 覆盖门 → token 预算（`docs/age-guides/search-quality.md:9-63,90-99`）。
- 治理明显更强：compile key = 源 hash + 管线版本 + 模板 hash + 模型配置（`internal/compiler/compilekey.go:20-53,97-143`）；输出信任隔离（pending/confirmed/conflict/stale）、双时态图边、事件流/HMAC webhook、成本账本、S3 镜像/PITR（README.md:431-508,612-688）。
- 19 MCP 工具 + 20 条 REST/OpenAPI 3.1 +  SDK（README.md:274-304）。
- 弱点：pre-1.0 契约易变；证据 span 来自摘要而非原始 PDF（`docs/age-guides/graph-memory.md:31-41`）；跨进程向量缓存不一致（`search-quality.md:101-107`）。

### 2.2 openwiki — 最强的增量/审计模型

- 事实以 **Grounded Claim** 原子命题 + `repo://path#Lx-Ly` 证据 + 版本 token 存入 `.claims/` sidecar（README.md:349-368）；页面遵循 OKF v0.2（frontmatter `generated`/`verified`/`stale_after`）。
- 检索是**无模型的**：每次调用在内存建 SQLite FTS5（`tokenize='porter unicode61'`，BM25 列权重 8/4/6/1/3，`src/retrieval/wiki.ts:499-500,606-673`），`openwiki_search` 返回章节引用、`openwiki_read` 取完整章节；无 embedding、无图检索。
- 恢复/审计：`openwiki/.run.json` 有序页队列 + 源指纹/git head（run-state.ts:14-19,106-204）；Claims preflight 判定 stale/unresolved 强制页面重做（`src/claims/brains/code/preflight.ts:27-108`）；页完成是持久性边界；MCP 生命周期 `begin → submit_plan → next_page → submit_page → finish`。
- 弱点：FTS 索引每次查询从所有页面重建，成本随语料增长；Claims 绑定代码行而非 PDF span；无词表/本体层；无 PDF 摄取。

### 2.3 llm_wiki — 摄取与 UX 最丰富

- 不可变 `raw/sources/` → LLM 拥有的 `wiki/` → `schema.md` + `purpose.md`；两步摄取（先分析实体/概念/矛盾/建议，再生成页面与 review 项，`src/lib/ingest.ts:1064-1223,2425-2490`）。
- 多格式：PDF（pdf-extract + 可选 MinerU）、DOCX/PPTX/XLSX/EPUB/图片（视觉 caption）（README.md:320-335）。
- 检索：全量扫描 wiki markdown（硬上限 1 万文件，`src-tauri/src/commands/search.rs:23,327-414`）+ 可选 LanceDB 向量（chunk 级表 `wiki_chunks_v2`）+ RRF(K=60) + 图 1 跳扩展（15–30% 结果窗）；四信号相关性（直连×3、源重叠×4、Adamic–Adar×1.5、类型亲和×1.0，`graph-relevance.ts:33-46,308-348`）。
- 持久化队列、文件监视器、级联删除、单页重嵌；HTTP :19828 + 11 个 MCP 工具 + skill。
- 弱点：每查询全盘扫描、缓存键只用文件名→hash（不含 prompt/模型配置）、README 与代码的 context budget 比例不一致、API 依赖 Tauri 桌面进程。

### 2.4 SAG-Wiki — 不做编译，直接索引原文

- 源就是原文件，SQLite 存路径/hash/chunk 位置/FTS5/词表；无生成 wiki 层（`docs/en/architecture.md:47-56`）。chunk ~512 字符保句、~80 字符重叠、保留标题路径（:73-77）；转换 MinerU→anydoc→Docling 可选链（:78-80）。
- 检索：FTS5 BM25 → Jev 判别模型 `noul` 判候选相关 → 词扩展 → 最多 2 跳（`core/src/retrieval.rs:230-411`）；索引版本变化中途即终止查询（:276-278,400-402）。
- 引用锚定文件 hash + 字节范围；6 个进程内 MCP 工具；可选 HTTP `/v1`。
- 弱点：无跨文档综合产物/术语表，语义检索依赖外部 Jev 判别模型，无类型化图；证据是段落而非原子事实。

### 2.5 karpathy-llm-wiki — 极简 skill

- 三操作（Ingest/Query/Lint）+ 不可变 `raw/` + 生成 `wiki/` + `index.md`/`log.md`；核心不变量“每个承载事实必须在 raw 中逐字可定位”（SKILL.md:39-41,85）。
- 刻意拒绝向量/图/本体/MCP/置信度；50K–100K tokens 的精选 wiki 用 grep+read 更可靠（README.md:124-138）。
- lint 三层：安全自动修复、机械报告（`check_evidence.py`）、判断报告；无服务端状态。
- 对大手册语料：grep 不具备规模性，但 locate-before-write 与机械证据复核值得任何系统吸收。

### 2.6 jev-knowledge-base — 不是 wiki 构建器，是路由/范围判定 demo

- 无本地索引，真值在 4 个远端 Sanity Context MCP（2 GROQ 数据集 + 2 prose KB）；每轮先 2 次廉价 Jev 判别：route（choice）与 scope（noul/score）（`lib/jev.ts:12-20,63-98,148-196`），三种结果：拒答/仅凭 outline 答/只连接被选中 endpoint。
- 价值在于“异构 KB 前置路由 + 范围判定 + 成本可见”模式；对 KMS 的启示是可在 canonical API 前加决策门，而非复制其实现。

### 2.7 Wiki 项目横向矩阵

| 维度 | llm_wiki | openwiki | SAG-Wiki | sage-wiki | karpathy skill | jev demo |
| --- | --- | --- | --- | --- | --- | --- |
| 真值 | raw + 生成 wiki | repo + Claim sidecar | 原文件 | raw + 编译 wiki + 图 | raw + wiki md | 外部 KB |
| 构建产物 | 互链 md/Obsidian | OKF md + `.claims/` | 无（段落索引） | md + `.sage/wiki.db` | md + index/log | 无 |
| 摄取 | 两步 LLM + 多格式 | host agent/Deep Agents | 无索引期 LLM | 4-pass 编译 + 三元组 | prompt 规则 + grep | n/a |
| 检索 | token+LanceDB+图 RRF | 每次建 FTS5，无模型 | BM25→Jev→扩展 | chunk/doc BM25+向量+图 RRF+rerank | index+grep/read | Jev 路由后单次 MCP |
| 图 | wikilink + 4 信号 + Louvain | 仅可视化 | 派生词关系 | 类型化/双时态/带证据 | 正文 wikilink | 无 |
| 恢复/审计 | hash 缓存+队列+watcher | run.json+Claim 版本 | hash/mtime+索引版本 | compile key+checkpoint+tier+镜像 | 不可变+lint | 仅成本 trace |
| Agent 接口 | HTTP+MCP+skill | MCP 生命周期+读工具 | 进程内 MCP+CLI | 19 MCP+20 REST+SDK | 仅 skill | chat 端点 |

### 2.8 KMS 对照结论（wiki 维度）

- **最接近的同形系统**是 sage-wiki；KMS 在 PDF 结构保真（outline 113/113）、页锚点、句子/Markdown 切分、精确 trigram、治理停机上不弱；sage-wiki 在 compile key、tier 编译、输出信任隔离、双时态图、事件/成本审计、镜像 PITR 上更强。
- **最值得吸收的增量模型**是 openwiki：原子 Claim + 版本化证据 + 有序页队列 + stale 强制重做。KMS 目前 sidecar 只有章级 summary/keywords，缺“事实级证据与失效判定”，这是长期维护大手册的关键缺口（可把 `repo://Lx-Ly` 换成 PDF page/span）。
- **摄取广度** llm_wiki 更强；KMS 单一 MinerU 路径但页锚点统一、可恢复、有验收门。
- **纪律** karpathy skill 的 locate-before-write + 机械证据复核，可直接作为 KMS S5/S6 的低成本增强。

## 3. Bisheng（毕昇）— 企业级 Agent 平台中的知识库

> 分析版本 `f11fca29`（3.1.0 beta2，2026-11-25）。代码是真相：`docs/architecture/04-knowledge-rag.md` 仍描述已不存在的 `BishengRagPipeline`，仓库同时存在“平台 live 路径”和“legacy bisheng_langchain/rag 基准路径”，后者部分能力未接入 live。

### 3.1 摄取与切分

- 格式广：PDF/Word/PPT/Excel/OFD/图片（需 OCR provider）/音视频/web link，loader 映射见 `knowledge/rag/base_file_pipeline.py:33-64`；文件状态 WAITING/PROCESSING/SUCCESS/FAILED/REBUILDING/TIMEOUT/VIOLATION，parse_type 记录 local/etl4lm/mineru/mineru_v4/paddle_ocr/minicpm_ocr（knowledge_file.py:29-72）。
- PDF 五种 provider：**本地 PyMuPDF（无 OCR）**、ETL4LM（外部服务）、MinerU、MinerU V4、PaddleOCR、MiniCPM-OCR（页级 markdown 无 bbox）。bbox↔chunk 用 `IntervalSearch`/bisect 对齐，要求单调不重叠索引（bisheng_langchain/text_splitter.py:40-76,170-194）。
- 切分默认 `chunk_size=1000, chunk_overlap=100`（auto 模式 overlap 被强制为 0），分隔符 `["\n\n","\n","。","\\."]`，硬上限 10000 字符（`schemas.py:625-710`, `common/constants/knowledge.py:3-6`）。
- **层级切分的 nav_path/nav_depth/is_heading 被标注为“仅供预览”**（knowledge_rag_schema.py:14-16），未进持久化 Milvus/ES schema（vectorstore_metadata.py:3-16）——**章节身份在索引时丢失**，这是与 KMS 页锚点/heading path 最关键的结构差异。
- 摄取链：内容安全 → LLM 摘要（best-effort）→ 编码 → SimHash → 预览/bbox → 图片上传 → 缩略图 → 切分 → 预览缓存（`knowledge_file_pipeline.py:197-257`）；用户编辑的预览 chunk 可覆盖解析结果（`preview_cache.py:19-66`）。

### 3.2 索引与检索

- 双写 Milvus（HNSW/L2/M=8/efConstruction=64）+ ES（BM25Strategy），每 KB 一个 collection/index（`knowledge_imp.py:181-220`）。
- `KnowledgeRetrieverTool` 调双通道 → **加权 RRF（c=60）** → 可选 cross-encoder rerank → `max_content=15000` 截断 → 单文档时按 `(document_name,chunk_index)` 排序（`tool/domain/langchain/knowledge.py:34-100`, `core/ai/rerank/rrf_rerank.py:10-83`）。
- 权限过滤：先 Milvus/ES 预过滤，结果层再做文件级后过滤，召回按 100×3、100×6 扩展（`retrieval_engine.py:137-193`）；多 KB 全局 RRF（:323-419）。
- **live 路径无 query rewriting / 多查询 / HyDE / 分解**；迭代细化只在 Linsight 深研究 agent 层（随机、非检索 API 能力）。RRF **按 `page_content` 去重**（:58-77），相同样板/重复版本会塌缩。
- 公共检索契约不返回 bbox/page（`retrieval_facade.py:179-198`），只有 chunk_index/content/时间——溯源比 KMS 的章页范围 + 精确页号更薄。

### 3.3 图/Wiki、治理与恢复

- **没有任何知识图谱/GraphRAG/三元组/Neo4j**（全仓 grep 零命中）。最接近的是 nav_path 章节树（但索引时丢弃）、知识空间文件夹树、标签/自动标签、文档版本链与 SimHash 近重复。
- 企业治理强：租户树 + OpenFGA ReBAC + RBAC + JWT；知识空间 `view_file` 两层文件可见性过滤；`AuditLog` + telemetry + FILE_PARSE 事件；MCP 工具白名单带 scope；多租户隔离真实边界是 MySQL 强、Milvus/ES/MinIO 间接、Redis 无（`docs/architecture/12-multi-tenant.md`）。
- 恢复策略是**重启而非细粒度续跑**：`KnowledgeProcessingJob` 有 idempotency_key/request_hash/lease/plan digest，但“prepared docs 只在内存，lease 接管重跑解析”（processing_jobs.py:115-116）；写护栏 `ProcessingWriteGuard` + DB fencing 保证并发/取消安全。

### 3.4 与 KMS 的取舍

- **Bisheng 赢在多格式摄取（尤其 bbox/OCR/表格）、企业权限与审计、工作流/agent 编排、可插拔 OCR**。适合多租户、多格式、需要工作流的企业知识库平台。
- **KMS 赢在结构保真（outline 113/113、页锚点、heading path 不丢）、确定性可解释检索（RRF 之外的词表/双语/图/深检索）、答案级引用验证、step 级恢复、单引擎可审计、Java 兼容契约**。Bisheng 没有图、没有 query rewriting、索引时丢章节身份，是三个最清晰的分水岭。

## 4. 知识图谱 / Graph RAG 项目对比

### 4.1 trustgraph — 治理与本体验证最完整（但最重）

- 唯一具备真正**审计 + 治理**：SHACL-AF 逐节点策略过滤（Allowed/Filtered/Violation 三态，`policy/policy_filter.py:1-29,235-317,615-848`）、PROV-O 可查询血统（文档→页→chunk→引用边，`provenance/triples.py:97-371`）、审计事件、Ed25519 JWT/API key/capabilities、多工作区（`gateway/auth.py:88-114,308-410`）。
- 本体引导抽取 OntoRAG：按段选本体类/属性 → LLM 输出 JSONL → 转 RDF 三元组 → **域/范围含子类层次校验**，非法三元组丢弃（`extract/kg/ontology/extract.py:138-176,381-438,460-532`）；另有 definitions/relationships/topics/agent/rows 五种抽取器。
- 检索：DocumentRAG 与 KMS 几乎同栈——SQLite FTS5 BM25 + 向量 + **RRF(K=60) + cross-encoder rerank + MMR**（`retrieval/document_rag/document_rag.py:34-59,168-193,374-443`）；GraphRAG 为 RDF 逐跳过滤 + 边 rerank + 来源追溯（:469-749,750-874），**没有社区摘要**。
- 多后端：Cassandra/Neo4j/Memgraph/FalkorDB + Qdrant/Milvus/Pinecone + SQLite FTS5 + S3；SPARQL 1.1、GraphQL、Cypher 导出、MCP bearer、REST/WebSocket/SDK。
- 弱点：运维足迹巨大（Pulsar/RabbitMQ + Cassandra + Qdrant + S3 + 多容器），prompt 在部署配置不在仓库（可复现性差）；无 KMS 式的“答案 vs 证据”机器校验（只追溯来源）。

### 4.2 graphify — 精神上最接近 KMS 的轻量图谱

- 代码用 tree-sitter AST 确定性抽取（12+ 语言，`graphify/extract.py:17-1942`），文档/论文/图片用 LLM 子代理语义抽取（`skill.md:130-260`）；明确的认知标签 `EXTRACTED/INFERRED/AMBIGUOUS` + confidence_score 1.0/0.4–0.9/0.1–0.3（:191-233）——与 KMS 的“AI 判断留痕”精神一致但更轻。
- 图存 NetworkX 内存图 + JSON 文件，**无向量库、无图数据库运行时**；MCP 7 工具：`query_graph/get_node/get_neighbors/get_community/god_nodes/graph_stats/shortest_path`（`serve.py:103-317`）；种子选择是**标签子串匹配**（:34-42），查询 = 关键词 → BFS/DFS → token 预算文本 → LLM 作答。
- 增量 SHA256 缓存 + mtime 清单 + `--watch` + git post-commit hook（`cache.py:9-117`, `detect.py:216-274`, `watch.py:21-177`, `hooks.py:96-121`）；Leiden 社区 + wiki/Obsidian 输出，但**社区不进检索索引**。
- 弱点：无 embedding/混合检索、无 RRF/rerank/MMR、无引用验证、无 auth/审计/多租户、PDF 仅 pypdf 纯文本、关系是无约束自由字符串、依赖 agent harness 执行 LLM 半边。

### 4.3 UltraRAG — RAG 工作流 IDE，不是知识服务

- YAML + MCP 服务编排，支持 loop/branch（`AGENTS.md:141-190`）、IterRetGen/IRCoT 等迭代深检索；PDF 摄取强（pymupdf 块排序 + MinerU + 页面图片 + chonkie 分块，`corpus.py:363-512,673-985,987+`）。
- **完全没有知识图谱**：无实体/关系抽取、无图存储、无 Cypher；所谓 hybrid 只是 `psg.extend(t_psg)` 拼接（`custom.py:336-352`），无 RRF/MMR；引用仅 prompt 级（`qa_rag_citation.jinja`），无机器验证。
- 有 Flask UI、用户鉴权、KB 可见性、评估模块；无血统图、无策略引擎、无审计。
- 定位是实验-grade 的检索/生成流程编排工具，不是长期维护的知识库服务。

### 4.4 graphify-knowledge-graph-docs

仅一份中文 README（11.7 KB），无源码；描述的是更新版 graphify（含 `.graphifyignore`、Office 解析等当前代码不存在的特性），只能当文档参考，不能当能力依据。

### 4.5 Graph 项目横向矩阵

| 能力 | nop-app-kms | graphify | trustgraph | UltraRAG |
| --- | --- | --- | --- | --- |
| 类型化概念图/本体 | 小型手写 typed map | 无（自由字符串 + 置信标签） | OWL/RDFS + 域/范围/子类校验 | 无 |
| 抽取 | 手写 + 词表扩展 | LLM 子代理 + tree-sitter | OntoRAG + 4 种抽取器 | 无 |
| 向量通道 | 有（SQLite） | **无** | Qdrant/Milvus/Pinecone | FAISS/Milvus/Qdrant |
| 关键词通道 | SQLite FTS5 | 标签子串匹配 | **SQLite FTS5** + BM25 | bm25s |
| 融合/重排/多样性 | RRF+rerank+MMR | 无 | **RRF+cross-encoder+MMR** | 拼接+rerank，无 RRF/MMR |
| 深检索 | 确定性 + LLM deepsearch + 引用验证 | BFS/DFS，无验证 | 逐跳过滤 + 来源追溯，无答案校验 | loop/branch，prompt 引用 |
| PDF 摄取 | 专注 PDF（MinerU + 页锚点） | pypdf 纯文本 | pypdf + Docling + OCR | pymupdf + MinerU + 页面图片 |
| REST/MCP | 两者 + Java 契约 | 仅 MCP | REST/WebSocket/MCP + SDK | REST(UI) + MCP |
| 审计/治理 | 有（state/workitem/acceptance） | 仅置信标签 | **SHACL-AF + PROV-O + 审计事件** | 无 |

## 5. 综合结论

- **没有“全面超越者”**。每个项目都在一个维度领先：Bisheng 在企业多格式/权限/工作流；sage-wiki 在规模成本/输出信任隔离/双时态图/事件审计；trustgraph 在本体验证与 SHACL 策略治理（代价是巨大运维足迹）；openwiki 在原子 Claim 与版本化证据；llm_wiki 在摄取与桌面 UX；graphify 在轻量图谱与认知标签；UltraRAG 在工作流表达力与 MinerU 摄取。
- **KMS 的独特组合依然成立**：outline 权威结构 + 句子/Markdown 感知切分 + 页锚点 + trigram 精确匹配 + 可恢复工作目录 + exit 2 人机门 + 答案级引用验证 + Java 兼容 canonical 契约。这些是“专注 PDF 规范手册并供 agent 分析”的产品化优势，通用框架都不提供。
- **KMS 相对最明显的短板**（按优先级）：① 章级 summary/keywords 缺原子 Claim + 版本化证据（openwiki 模式）；② 无 compile key / tier 编译（sage-wiki 模式），切分/模型配置变化无法自动判定全量失效；③ typed graph 是手写小图，缺 LLM/规则抽取与双时态/置信（trustgraph/sage-wiki 模式）；④ 审计是 workitem/decision 文件级，缺结构化事件流/成本账本/策略过滤；⑤ 部署规模上单机 SQLite 无可移植多后端 seam。
- **最值得吸收**：① openwiki 的原子 Claim + `page/span` 证据 URI + stale 强制重做；② sage-wiki 的 compile key + tier 编译 + 输出信任隔离；③ karpathy skill 的 locate-before-write + 机械证据复核；④ trustgraph 的 SHACL 式策略与可查询血统；⑤ graphify 的 EXTRACTED/INFERRED/AMBIGUOUS 认知标签；⑥ Bisheng/Jev 的“前置路由+范围判定”以节省无用检索。
- **明确不移植**：大型分布式部署栈（Pulsar/Cassandra/多容器）、社区摘要全局综合（规范手册价值低）、无证据校验的 prompt-only 引用、无持久索引的每查询全盘扫描、无约束自由字符串关系。
- **最终判定**：对“长期维护一批带书签的大型规范手册并供 agent 召回后分析”这个目标，KMS 目前处于第一梯队；与 sage-wiki/trustgraph 的差距主要在治理深度与规模化工具，而不是检索或结构能力本身。上述吸收项落地后，KMS 可在保持单机简洁的同时补齐这些差距。
