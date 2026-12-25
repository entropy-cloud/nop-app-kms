# MOVO 与 nop-app-kms 知识库做法深度对比及索引效果实测

Date: 2026-12-25
Scope: an investigation record, not an architecture contract. It compares the knowledge-base
implementation in `~/ai/movo` (updated to `01ba0be`) with the retrieval stack in this repo,
using an external evaluation workspace `~/ai/movo-vs-kms-eval/` (scripts, indexes, raw results,
`README.md` reproduction commands). Nothing in this change modifies product code.
Environment: macOS darwin-arm64, Node 22.23.4 with `--experimental-strip-types`, oMLX 0.8.6 at
`http://127.0.0.1:8091/v1`, local `mlx-community--Qwen4-35B-A3B-oQ6e-mtp` and
`Qwen3-Embedding-0.6B`.

**语料**：此前下载的信用卡组文档（12 份卡组织/标准 PDF，1632 页）
**模型**：本地 qwen4（`mlx-community--Qwen4-35B-A3B-oQ6e-mtp`）+ `Qwen3-Embedding-0.6B`
**性质**：受控对照实验 —— 同一文本层、同一 embedding 服务、同一问题集，比较两套**索引与检索算法**
**入库 NIST 评估集**：140 道逐题撰写的题（72 local + 68 synthesis）替代原先 qwen4 生成的 24 题；见 §4.6（2026-12-25 第二次修订）

---

## 0. 执行摘要

1. **movo 已更新**：`a801277` → `01ba0be`（fast-forward 285 个提交，`v0.3.0-17-g01ba0be`），知识库代码主要新增/改动集中在 `services/document-parser/app/services/` 与 `services/admin-api/app/api/routes/knowledge_settings.py`。
2. **两套做法根本不同**：movo 是「Docling HybridChunker 结构单元 → RAG 优化器按 token 目标合并 → Weaviate 向量为主 + 多通道加权 RRF → 父块扩展」的**服务化 RAG 管线**；kms 是「analyzed/ 文件为唯一状态权威 → 6000 字符递归切分 → SQLite FTS5 trigram + 向量双通道 → 加权 RRF + composite rerank + MMR」的**可重建、可审计的文件优先索引**。
3. **默认配置下两者几乎持平**（EvidenceRecallBest@5 均 0.870，PageHit@5 均 0.826，qwen4 AnswerCorrect@1 均 0.739）。首轮口径下 MOVO hybrid 客观召回最优（Best@5 0.913、Union@5 1.000、MRR 0.862），但**复核后这被判定为度量偏差，不是索引能力差距**：见 §4.5 的通道消融与等文本预算归一化。
4. **召回优势没有传导成下游答案优势**：qwen4 端到端评测中 `kms_default` 以 MeanJudgeScore 0.761 微弱领先，`movo_hybrid` 0.739、`movo_default` 0.739、`kms_deep` 0.457；前三者差距仅 1 题。把上下文预算从 7000 放大到 24000 字符后，三个变体的端到端结果**完全相同**（AnswerCorrect@1 0.783、MeanJudgeScore 0.826）；关闭思考又会改变排名。这些都指向「差异由装配/生成配置驱动，而非索引算法本身」。
5. **kms 的 deepsearch 扩展在本语料上显著退化且不是上下文预算造成的**（Best@5 0.870 → 0.478，PageHit@5 0.826 → 0.391，11/23 题答「上下文不足」）：即使把预算放大到 24000 / 32000 字符、喂满 top-10，退化依旧（§4.5.1）。伪相关反馈把精确编号/条款类查询推向语义相邻但无关的条款，这是本次唯一稳健的负面结论。
6. **hybrid 为什么"看起来"更好**（§4.5.3）：① MOVO 块均长 3844 字符 vs KMS 1933 字符，证据词覆盖类指标按「命中文本 ∩ gold 词集」计算，块越大越易过 0.5 阈值；把每条命中统一截到 2000 字符后 hybrid 的 Best@5 从 0.913 掉到 0.783，kms_default 仍 0.870。（注：1933 是页级装配下的页均长，不是 KMS 的 6000 上限；见 §4.6）② 问题由证据段落生成，问题词与 gold 证据词平均字面重合 0.621，词法通道天然占优；消融显示**纯 BM25 单通道 Best@5 0.957 反而高于 hybrid 0.913**。③ hybrid 相对默认配置的增益只落在 1 道题（Q12），父块扩展对指标完全无影响。
7. **最终回答**：论「开箱默认配置」两者持平；论「等文本预算的检索质量」KMS 默认配置略优；论「规范/条款类精确查询的稳定性」KMS 默认配置更稳且工程可审计性更强；MOVO 的真实强项是独立的 BM25 / 精确标识符通道（可借鉴），而不是 hybrid 融合本身。

---

## 1. 评测环境、方法与可复现性

### 1.1 更新后的 movo

| 项 | 值 |
| --- | --- |
| 路径 | `~/ai/movo`（`https://github.com/himovo/movo`） |
| 更新前 | `a801277 fix: keep MOVO logo visible in compact Windows navigation` |
| 更新后 | `01ba0be fix(chat): validate selected skills before runtime execution and preserve rejected drafts` |
| 差异 | `0 285`（HEAD..origin/main），纯 fast-forward，工作区干净 |
| 版本 | `v0.3.0-17-g01ba0be` |

### 1.2 语料与模型

- 语料：`/Volumes/data2/card-standards/corpus`（`~/ai-stack/card-standards` 软链指向该目录），12 份 PDF：Visa（rules / disputes）、Mastercard 系外的 Amex（rules / merchant-regulations）、Discover（merchant / security）、JCB、UnionPay（俄文）、EMVCo（specifications / security）。`pypdf` 逐页提取，1632 页全部有文本，共 3,154,838 字符。
- 生成模型：`mlx-community--Qwen4-35B-A3B-oQ6e-mtp`（oMLX 0.8.6，`http://127.0.0.1:8091/v1`，`max_model_len=1048576`），Bearer token 来自 `/Volumes/data2/llm-servers/.llm-token`。
- Embedding：`Qwen3-Embedding-0.6B`（1024 维，同一 oMLX 端点），两侧共用且带内容哈希缓存，排除模型差异。

### 1.3 问题集

从 12 份文档各取 2 个确定性证据页（按信息量排序后取不同分位），用 qwen4 生成「该段能回答的自然问题 + 答案要点 + 3–5 个关键短语」，得到 **23 个问题**（1 个因 JCB 页面编码质量问题生成失败）。问题覆盖英文、日文、俄文，包含编号/条款/时限/定义/费率等类型，例如：

- `Q01` 数据泄露影响 ≥10,000 个卡号时，多久内必须启动取证调查（答案含 `PCI PFI`、`five (5) days`）
- `Q07` keyed 交易中 CID 在授权报文 Field #126 的什么位置（`Field #126`、`positions 2–5`）
- `Q19` 俄文：一级事件下每张被泄露 UnionPay 卡的赔偿金额
- `Q23` 多笔授权的车船/住宿/邮轮争议中，Card Recovery Bulletin 要求什么

### 1.4 公平性控制与口径

- 两侧输入**同一份** `pages.jsonl`；两侧 embedding **同一模型同一端点**。
- 两侧都不使用 AI 生成的章节关键词/摘要（movo 的 `questionGeneration` 默认关闭；kms 的 `keywords`/`summary` 在真实部署里来自 analyzed/MinerU 元数据，本实验 kms 侧只用文档名作 title、文本前 240 字符作 summary、`keywords=[]`）。**这会削弱 kms 的 composite rerank 的 keywordCoverage 项**，属于对 kms 的保守低估，见 §7。
- `topN=10`、候选 `50`、上下文预算 7000 字符对两侧一致。
- 延迟口径不同（kms 每次 `search()` 内含一次 query embedding 请求；movo 侧 23 个查询向量批量预取后进程内扫描），因此**不做跨系统延迟结论**。

### 1.5 真实代码 vs 等价替代

| 环节 | MOVO 侧 | KMS 侧 |
| --- | --- | --- |
| 切分 | `rag_chunk_optimizer.build_rag_chunks` **真实代码** | `src/chunk.ts splitLongText` / `markdownSections` **真实代码** |
| 标识符 | `chunk_identifiers.extract_identifiers` **真实代码** | — |
| 融合/选择 | `retrieval_selection.fuse_ranked_sources` / `fuse_candidate_sources` / `select_final_chunks` **真实代码** | `src/search.ts search()` / `weightedRRF` / `mmrSelect`、`src/query-expansion.ts` **全部真实代码** |
| 索引存储 | Weaviate 的 `nearVector` / `bm25` 用归一化余弦 + Okapi BM25 等价复刻（本机无 Weaviate） | `src/store.ts openStore` 真实 SQLite FTS5 trigram 表 + `attachVector` 真实向量表 |
| 父块 | `parent_child_chunks.attach_parent_chunks` 真实代码 + `parent_context.expand_parent_context` 的 Mongo-free 等价实现 | 无对应能力 |
| 解析层 | pypdf 逐页文本（本机无 docling；raw unit = 段落 + 标题识别） | 同一 pypdf 逐页文本作为 chapter（本机未跑 MinerU analyzed workdir） |

完整复现命令见 `~/ai/movo-vs-kms-eval/README.md`，评测代码在 `scripts/`，原始结果在 `results/`。

---

## 2. 两套知识库的具体做法（实现级）

### 2.1 入口与解析层

**MOVO**：`services/document-parser` 是独立的 FastAPI + Celery 服务。`document_parsing_service.py` 用 `docling.chunking.HybridChunker` 直接对 Docling 文档对象切分（`:213-237`），产出带 `contentType`（text / section_header / list_item / table / table_row / picture）、`titlePath`、`pageNo`、bbox `sourceAnchor` 的 raw chunk；随后 `rag_chunk_optimizer.build_rag_chunks` 做二次 RAG 优化。解析、索引、检索、图谱、Wiki 都是服务内异步任务，状态在 MongoDB（`knowledge_document_chunks`、`knowledge_document_settings`），向量在 Weaviate。

**KMS**：`tools/ingest-pipeline`（MinerU CLI 做 S2 版面分析）产出 `analyzed/<target>/` 工作目录，`state.yaml` 是唯一状态权威；`tools/knowledge-query` 的 `chunkDoc` 只读该目录下的 chapter markdown、registry 与 assets，生成一次性可重建的 SQLite 索引（`index-data/kb.sqlite`）。文件优先、索引可丢弃，是其核心不变量（`docs/context/project-context.md`、`docs/architecture/knowledge-query.md` §Index Projection）。

### 2.2 切分策略（核心差异一）

**MOVO 的 token 目标合并**（`rag_chunk_optimizer.py`）：
- `RagChunkOptions(min_tokens=400, target_tokens=750, max_tokens=1000, overlap_tokens=80)`；
- `_estimate_token_count` = CJK 字符数 + 英文词数 + 其他字符数/2；
- 只有同 `titlePath`（或父路径相同）或「同页且未满 400 token 的短块」才可合并；表格/图片强制切出独立块，表格按 `max_tokens` 重复表头切窗（`rag_text_windows.split_with_repeated_heading`）；
- 每块保留 `contextualText = titlePath + text`、`sourceChunkIds`、`sourceAnchor`（页码 + bbox）、`searchIdentifiers`（`extract_identifiers` 抽取含数字的 ≥4 字符代号，如 `126`、`5966`、`3DS`）。
- 另有 `parent_child_chunks.attach_parent_chunks` 生成父块（默认 7000 字符上限，同 section 同页相邻子块合并）。

**KMS 的字符递归切分**（`src/chunk.ts`）：
- `markdownSections` 先按 `#{1,6}` 标题切成 section，`path` 保留完整祖先标题链 → `breadcrumb`；
- `splitLongText(text, maxChunkChars=6000, overlapRatio=0.1)` 按 `['\n## ', '\n\n', '\n', 句子边界, ', ', ' ']` 依次尝试，最终硬切并保留 10% overlap；
- chunk 携带 `chapterFile / kind / ord / title / summary / keywords / pages / breadcrumb / text`，`kind` 可为 `text` / `image-text` / `structure` / `table-row` / `claim` / `wiki`（后几类按 `domain.*` 开关启用）。

**实测形态**：同一 3.15M 字符语料，MOVO 得到 57,786 个 raw unit → **767 个 RAG chunk（平均 3844 字符）+ 11 个父块**；KMS 得到 **1632 个 chunk（平均 1933 字符，恰为页级，因为绝大多数页 <6000 字符）**。MOVO 的块更大约 2 倍、更少约一半。

### 2.3 向量化输入与索引结构

| | MOVO | KMS |
| --- | --- | --- |
| 向量输入 | `document_indexing_service._chunk_embedding_text`：titlePath 各行 + `第 N 页` + 完整 `contextualText` | `src/embed.ts embedTextFor`：`title + breadcrumb.join(' > ') + summary + text.slice(0, 2000)` |
| 向量库 | Weaviate（`vectorizer: none`，cosine，手写 GraphQL `nearVector` / `bm25` / `hybrid`），对象 id 为 `uuid5(mainId:documentId:chunkId)` | SQLite：`chunks` 事实表 + `chunks_fts`（FTS5 **trigram** 外部内容表 + 触发器）+ `vectors`（chunk→text_hash 映射）+ `embed_cache`（按内容哈希复用向量） |
| 增量 | `generation_id` 标记代次，`delete_obsolete_chunks` 清理旧代；`index_status` / `embedding_status` 落 Mongo | 按 `text_hash` 比对，未变块零成本；全量重建走 tmp db + rename；`index_meta` 记录 tokenizer、chunker、embedding 模型/维度 |
| 额外索引 | 生成问题别名集合 `<collection>Questions`（`question_index.py`）、精确标识符 Mongo `$in` 查询、知识图谱（Neo4j `KgEntity`/`KgFact`）、Wiki 树 | 知识对象/治理面（`knowledge-objects.ts`、`governance.ts`）、统一图查询面、deepsearch 作业库 |

值得注意：MOVO 把**标题路径与页码显式拼进 embedding 输入**，KMS 则把 metadata 放在 `embedTextFor` 的前缀并**截断正文到 2000 字符**。在 3844 字符的 MOVO 块上，正文基本完整入向量；在 1933 字符的 KMS 块上，正文也大多完整入向量（少数页略超 2000）。这一差异在本语料上不显著，但在长章节上会放大。

### 2.4 检索通道

**MOVO**（`retrieval_service.search_knowledge`）：
1. `embed_query` → Weaviate `nearVector`（tenant `where` 过滤），分页扫描至 `candidateTopK=50` / `maxCandidateScan=10000`，每页经 `knowledge_retrieval_access_policy.filter_candidates` 批量鉴权；
2. `mode=hybrid` 时再加 Weaviate `bm25`（`text` + `contextualText`）；
3. `mode=hybrid` 时再查 `...Questions` 集合并由 `resolve_question_hits` 回指证据块；
4. **精确标识符通道**：`extract_identifiers(query)[:3]` → Mongo `search_identifiers $in` → 带 `matchType=exact_identifier` 的候选；
5. 可选 `rerank`（model center，默认关闭）、`select_final_chunks`、可选 `expand_parent_context`（默认开启，`maxContextTokens=6000`）；
6. `trace_stage` 只记录元数据，不记查询与正文。

**KMS**（`src/search.ts search`）：
1. `expandQuery` → `buildFtsQuery` 生成 trigram 短语分支（整句 + ≥3 字符词），可叠加 glossary / bilingual / concept-map 扩展（默认仅 glossary 空转）；
2. 文本通道 `chunks_fts MATCH` + `bm25(chunks_fts)`，过滤 SQL 下推到两个通道之前（haystack 三键 + kinds 白名单）；
3. 向量通道：query embedding 一次，对 `vectors` 做**全量点积扫描**（无 ANN 索引）后取 `limit × candidateFactor`；
4. 可选 `deep`：种子向量命中 → `pickSeeds` / `buildExpansions` 生成扩展查询 → 再向量检索，作为 `seed`/`expansion` 通道参与融合，并可拉入 `neighborIds` 兄弟块；
5. `weightedRRF`（k=60，按所有配置权重和归一化到 [0,1]）；
6. 两级重排：cross-encoder 服务（默认 `none`）否则**确定性 composite** `0.6*fusion + 0.3*keywordCoverage + 0.1*classPrior`；再 `mmrSelect(lambda=0.7)` 去冗余；最后单文档同章时按 kind 恢复阅读顺序；
7. 降级契约明确：任一通道失效自动退化，双失效返回空结果而非报错。

### 2.5 融合与上下文装配（核心差异二）

- MOVO `hybrid` 用**加权 RRF**：`vector 0.7 / keyword 0.3 / generated_question 0.4 / exact_identifier 1.0`，`rrfK=60`（`retrieval_service.py:81-90`）；默认 `vector` 模式则用 `fuse_candidate_sources` 把语义结果与精确标识符结果按 `1/(60+rank)` 合并。精确标识符通道权重 1.0，是**对编号型查询的硬偏置**。
- KMS `weightedRRF` 用 `text 0.5 / vector 0.5`，同样 k=60，但**归一化到理论最大值**（避免多通道时分数越界），且融合后还有 composite rerank 与 MMR 两次重排。
- MOVO 最终交付的是 `contextualText`（父块扩展后最多 7000 字符/条、总 24000 字符），KMS 交付 `text_snippet`（320 字符命中窗口）+ 完整溯源结构 `{doc, chapter_file, pages, text_hash}`，由调用方自行取全文。

### 2.6 能力矩阵

| 能力 | MOVO | KMS |
| --- | --- | --- |
| 版面/表格/图片结构恢复 | Docling + 表格重复表头切窗 + bbox 锚点 | MinerU + markdown 章节 + image-text/structure/table-row kind |
| 向量检索 | Weaviate HNSW（服务化） | SQLite 全量点积扫描（无 ANN） |
| 词法检索 | Weaviate BM25 | FTS5 trigram + BM25 |
| 精确编号检索 | `searchIdentifiers` 专属通道 | trigram 短语（无独立通道） |
| 查询改写 | 生成问题别名索引 | glossary/bilingual/conceptMap + deepsearch 伪相关反馈 |
| 重排 | 可选 model-center reranker | cross-encoder / LLM listwise / composite + MMR |
| 上下文扩展 | 父块 + 邻居块 | deepsearch 邻居块 |
| 溯源 | 页码 + bbox + sourceChunkIds | doc + chapter_file + pages + text_hash + 命中句 |
| 多租户/权限 | mainId/knowledgeBaseId + 访问策略、按代次回收 | library registry + 过滤下推、索引可丢弃重建 |
| 知识增强层 | 图谱、Wiki、生成问题 | 知识对象、治理、traceability、统一图 |
| 可审计性 | 服务日志（元数据级） | 文件优先、可重建索引、check 脚本/基线 |

---

## 3. 深层解读：两种设计哲学

- **MOVO 把「检索质量」押在索引侧的丰富度上**：解析时多花成本恢复结构（titlePath、bbox、表格）、生成问题别名、抽标识符、建父块与图谱，查询时以多通道互补 + 加权 RRF 覆盖「语义相似 / 词法匹配 / 精确编号 / 问题式提问」四类意图。代价是依赖 Weaviate + MongoDB + Celery + 模型中心，索引是**服务状态**，需要代次管理、鉴权分页扫描与回收任务。
- **KMS 把「可信性」押在可重建性上**：analyzed 工作目录是唯一权威，索引是 disposable projection；检索核心是纯函数式的双通道 + 确定性重排，降级路径与过滤下推都写进设计契约。代价是**没有 ANN**（全量点积，规模上去会线性变慢）、缺少精确编号专属通道、metadata 依赖上游产物质量。
- 两者都选了 RRF 而非分数归一化融合，k 都取 60，说明对「不可比分数」的处理共识；差别在 MOVO 用**通道权重表达意图优先级**（标识符 1.0 最高），KMS 用**融合后的确定性重排 + MMR** 表达质量偏好。

---

## 4. 实测结果

### 4.1 索引形态与构建

| | movo | kms |
| --- | --- | --- |
| raw unit | 57,786 | —（页级输入 1632） |
| 索引块 | 767（+11 父块） | 1632 |
| 平均块长 | 3844 字符 | 1933 字符 |
| 向量维度/模型 | 1024 / Qwen3-Embedding-0.6B | 1024 / Qwen3-Embedding-0.6B |
| 首次构建 | 97.1 s（含 767 次 embedding） | 102 s（含 1632 次 embedding） |
| FTS 索引 | 进程内 BM25（等价 Weaviate） | SQLite FTS5 trigram |
| 默认检索耗时 | ~13 ms/query（批量预取 query 向量后） | 79 ms/query（`deep` 118 ms，含单次 query embedding） |

### 4.2 客观检索指标（无 LLM，23 题）

| 指标 | movo_default | movo_hybrid | kms_default | kms_deep |
| --- | --- | --- | --- | --- |
| EvidenceRecallBest@5 | 0.870 | **0.913** | 0.870 | 0.478 |
| EvidenceRecallBest@10 | 0.870 | **0.913** | 0.913 | 0.739 |
| EvidenceRecallUnion@5 (≥0.6) | 0.870 | **1.000** | 0.870 | 0.652 |
| PageHit@5 | 0.826 | **0.870** | 0.826 | 0.391 |
| PageHit@10 | 0.870 | 0.870 | **0.870** | 0.609 |
| KeyPhraseHit@5 (avg) | 0.757 | **0.800** | 0.696 | 0.413 |
| MRR | 0.768 | **0.862** | 0.728 | 0.462 |
| PrecisionProxy@5 (avg) | 0.852 | **0.896** | 0.861 | 0.696 |
| Top1 证据覆盖 (avg) | 0.739 | **0.824** | 0.701 | 0.526 |

指标定义见附录。要点：

- **默认配置几乎完全相同**（Best@5 0.870 vs 0.870，PageHit@5 0.826 vs 0.826）。
- MOVO hybrid 在该表中全面小幅领先，`Union@5 = 1.000` 表示 23 题的 top-5 拼接文本**全部**覆盖 ≥60% 的证据词。**但先不要据此下结论**：该表对两侧使用了各自的原始命中文本（MOVO 均 4016 字符 / 命中，KMS 均 2262 字符 / 命中），证据词覆盖类指标天然偏向大块。§4.5.3 的等预算归一化把这些"优势"全部反转，因此本表只能读作「未归一化的原始口径」，不能作为「哪个索引更好」的判据。
- **kms_deep 是所有变体中最差的**，且退化幅度远超其他差异；页面命中 0.826 → 0.391 是不受文本长度影响的硬指标，说明退化发生在检索层而非度量层。

### 4.3 qwen4 端到端答案评测

把每个变体的 top-5 命中文本（统一截断到 7000 字符预算）交给本地 qwen4 作答，再由 qwen4 对照答案要点按 `0 / 0.5 / 1` 判定。共 92 次答案生成 + 92 次判定，全部走 `mlx-community--Qwen4-35B-A3B-oQ6e-mtp`。

| 指标 | movo_default | movo_hybrid | kms_default | kms_deep |
| --- | --- | --- | --- | --- |
| AnswerCorrect@1 | **0.739** | 0.696 | **0.739** | 0.435 |
| Partial-or-better | 0.739 | **0.783** | **0.783** | 0.478 |
| MeanJudgeScore | 0.739 | 0.739 | **0.761** | 0.457 |
| 回答「上下文不足」题数 | 4 | **3** | 4 | 11 |

**这是本次最重要的一层修正**：客观召回最优的 `movo_hybrid`，在下游答案正确率上并不最优；`kms_default` 以 MeanJudgeScore 0.761 微弱领先，`movo_default` 与它并列 AnswerCorrect@1 = 0.739。三者的差距只有 1 题（1/23 ≈ 4.3%），**不构成统计显著优势**，应读作「默认配置端到端持平」。但 `kms_deep` 的崩塌被再次确认：0.457 均分、23 题里 11 题答「上下文不足」。

机制上互补得非常清楚：

| 题 | movo_default / hybrid | kms_default | 原因 |
| --- | --- | --- | --- |
| `Q02`（禁限行业 MCC 5966/5967） | 0.0（上下文不足） | **1.0** | trigram FTS5 对精确代号短语命中 |
| `Q12`（Contactless Indicator vs Symbol） | 0.0（上下文不足） | **1.0** | 同上，精确术语词法通道 |
| `Q03`（chargeback 逆转 20 天时限） | **1.0** | 0.0（上下文不足） | MOVO 大块/父块把跨段答案打包进同一命中 |
| `Q04`（术语表 delayed delivery charge） | **1.0** | 0.0（上下文不足） | 同上，且 kms 的 `keywords` 元数据缺口放大劣势 |

`movo_hybrid` 相对 `movo_default` 的 Correct 下降，主要来自俄文 `Q19`（1.0 → 0.5）单题；同时 `Q21` 从 0.0 → 0.5、减少 1 个「上下文不足」，Partial-or-better 反而上升。top-5 上下文平均长度四变体几乎一致（7000 / 7000 / 6836 / 6828 字符），因此**不是父块扩展引入噪声**，而是小样本波动。结论：召回指标的提升要传导到答案质量，还需要重排/上下文选择环节的配合，单靠多通道融合不足以兑现。

### 4.4 逐题与失效分析

**共同难点**（四个变体都失手的题）：
- `Q21`（Visa 争议，授权请求应包含哪些内容）：Best@5 覆盖最高仅 0.41，关键词分散在长条款中，`key_phrases` 抽象，难以用词法/语义定位；
- `Q04`（Amex 术语表 "delayed delivery charge"）：最高 0.46，术语表页同时含大量相邻词条，向量与 BM25 都容易被邻居词条吸走。

**MOVO 专属优势案例**：
- `Q03`（chargeback 逆转 20 天时限）、`Q11`/`Q15`/`Q23`：movo top1 覆盖 1.00，kms 分别 0.25 / 0.44 / 0.33 / 0.47。大块把「问题 + 答案 + 上下文条款」包在同一 chunk 内，向量一次命中即可覆盖整页证据，避免 kms 页级块虽命中页面但排序靠后。
- `Q12`（Contactless Indicator vs Symbol）：movo_default 只有 0.27，movo_hybrid 提升到 1.00 —— BM25 通道把 `Contactless Indicator` 这类精确术语命中，是 hybrid 增益的典型机制。
- `Q24`（PIN Management Requirements 文档清单）：0.33 → 0.94，同样是词法通道 + RRF 的效果。

**KMS 专属优势案例**：
- `Q10`（PAN lifecycle management events）、`Q07`（Field #126 CID 位置）：kms top1 覆盖 1.00 / 1.00，优于 movo 的 0.65 / 0.89。trigram FTS5 对「Field #126」「positions 2–5」这类带编号的精确短语很有效，且页级块不带跨段噪声。

**多语言**：俄文 `Q19`/`Q20`、日文 `Q18` 在 movo_default / kms_default 上 top1 覆盖均达 1.00，说明 Qwen3-Embedding 的跨语言能力在两套索引上都能发挥；kms_deep 在 `Q19` 掉到 0.40，扩展查询的英文/标题词把俄文证据挤出前列。

**kms_deep 为什么退化**：`deep` 把第一次向量命中的 top-seed 标题/词元扩展成新查询，再把 `seed`/`expansion` 两通道以 `0.35/0.65` 权重替换原 `vector` 通道参与 RRF。信用卡标准文档里同一术语（如 "authorization"、"dispute"）在数百页反复出现，语义相邻但事实无关的条款大量涌入选票，`expansion` 权重又高于 `seed`，于是精确证据被稀释。逐题看 `Q01`（1.00→0.35）、`Q05`（1.00→0.10）、`Q14`（1.00→0.07）、`Q24`（1.00→0.18）都是这种稀释。这不否定 deepsearch 在「开放式探索型问题」上的价值，但说明**在规范/条款类精确查询上应当保持默认关闭**，或让 expansion 权重低于 seed。

### 4.5 复核：上下文预算、思考开关与 hybrid 归因

首轮评测后针对三处质疑补跑受控实验（脚本 `evaluate_v2.py` / `ablation.py`；产物 `results/v2_*`、`results/ablation_metrics.json`）。所有实验沿用同一问题集、同一检索结果、同一提示词与 `temperature=0`，每次只改一个变量。

#### 4.5.1 「kms deep 是上下文设置太小」——部分成立，但不解释退化

`evaluate.py` 首轮把每个变体的前 5 条命中统一截到 7000 字符预算（每命中上限 3500）。对照结果（单元格为 AnswerCorrect@1）：

| 配置 | movo_default | movo_hybrid | kms_default | kms_deep | kms_deep 答「上下文不足」 |
| --- | --- | --- | --- | --- | --- |
| 开思考 / 7000（首轮） | 0.739 | 0.696 | 0.739 | 0.435 | 11/23 |
| 关思考 / 7000 | 0.739 | 0.783 | 0.652 | 0.391 | 11/23 |
| 关思考 / 24000（每命中 7000） | 0.783 | 0.783 | 0.783 | 0.435 | 10/23 |
| 开思考 / 24000 | — | — | 0.826 | 0.478 | 10/23 |

- 预算从 7000 放到 24000 后，平均实际上下文：movo 20072 / 20108 字符（大块吃满预算），kms_default 11337，kms_deep **9674**。**kms 侧根本用不满 24000**：单个命中就是 1933 字符级的 chunk 全文，5 条命中的文本总量只有约 9.7K，限制来自检索结果本身而非预算。因此「把预算调大」对 kms_deep 只能多给约 2.8K 字符（≈1.5 个 chunk），实测只救回 `Q08`（0→1）、丢掉 `Q10`（0.5→0），净增 0.04。
- **退化在检索层已经发生，与生成预算无关**：kms_deep 的 Best@5 0.478、PageHit@5 0.391、MRR 0.462 是不经过任何上下文截断的纯检索指标，分别低于 kms_default 的 0.870 / 0.826 / 0.728。即使放宽到第 10 名，`PageHit@10` 也只有 0.609（kms_default 0.870）。
- 另一个有价值的观察：**24000 预算下三个变体端到端完全相同**（0.783 / MeanJudgeScore 0.826），差异被更充分的上下文装配抹平。首轮三者之间 1–2 题的差距，主要是 7000 预算下「哪条命中先被截断」的偶然性，不是索引能力差距。
- **极限对照（top-10 全部命中 + 32000 预算，关思考）**：`kms_default` 0.826 / MeanJudgeScore 0.870 / 1 题「上下文不足」，`kms_deep` 0.652 / 0.696 / 4 题「上下文不足」（平均上下文分别 22068 / 19242 字符）。把 deep 的候选从 5 条放宽到 10 条确实能救回 5 题，但同期 default 也提升了 4 题，差距仍为 0.174（4 题），且 deep 仍多出 3 题「上下文不足」。**所以「预算太小」是次要因素，检索排序把精确证据挤出前列才是主因**；这一点与 §4.4 的 `PageHit@5 0.391`、`PageHit@10 0.609` 相互印证。

#### 4.5.2 关闭 qwen4 思考

oMLX 支持 `enable_thinking=false`（验证：默认请求返回 `message.reasoning_content` 且 `reasoning_tokens=11`；关闭后 `reasoning_content=null`、`reasoning_tokens=0`）。在同一 7000 预算下关思考重跑：

- `movo_hybrid` 0.696 → **0.783**（`Q19`/`Q21` 从 0.5 判成 1.0），`kms_default` 0.739 → **0.652**（`Q01`/`Q02` 从 1.0 判成 0.5），`movo_default` 与 MeanJudgeScore 下的 `kms_deep` 不变。
- 排名随思考开关翻转（首轮 kms_default 微幅领先，关思考后 movo_hybrid 领先），说明 23 题上 1–2 题的差距落在**裁判/生成边界行为**（是否给 0.5、是否判「上下文不足」）的噪声带里。
- `kms_deep` 在两种思考设置下都是 0.457–0.478 MeanJudgeScore、10–11 题「上下文不足」，再次确认它是唯一不受这些配置影响的稳健结论。

#### 4.5.3 「hybrid 为什么会更好」——消融与偏差归因

同一 MOVO 索引、同一融合代码、同一问题集，逐通道消融（客观检索指标，无 LLM）：

| 变体 | Best@5 | Union@5 | PageHit@5 | MRR | Top1 覆盖 |
| --- | --- | --- | --- | --- | --- |
| 仅 vector | 0.870 | 0.870 | 0.826 | 0.768 | 0.739 |
| **仅 BM25** | **0.957** | **1.000** | **0.913** | **0.906** | **0.871** |
| 仅 exact_identifier | 0.087 | 0.087 | 0.087 | 0.036 | 0.016 |
| vector + exact（MOVO 默认） | 0.870 | 0.870 | 0.826 | 0.768 | 0.739 |
| vector + BM25 | 0.913 | 1.000 | 0.870 | 0.862 | 0.824 |
| vector + BM25 + exact（hybrid） | 0.913 | 1.000 | 0.870 | 0.862 | 0.824 |
| hybrid 关闭父块扩展 | 0.913 | 1.000 | 0.870 | 0.862 | 0.824 |

结论逐条拆解：

1. **增益来自 BM25，不来自"融合"或"精确标识符"**：纯 BM25 单通道的 Best@5 0.957、PageHit@5 0.913、MRR 0.906 全面高于 hybrid 0.913 / 0.870 / 0.862；把向量以 0.7 权重掺进来反而轻微稀释了词法通道。独立 `exact_identifier` 通道几乎不贡献召回（0.087），只在少数题上起提权作用。hybrid 相对默认配置的 Best@5 增益**只来自 1 道题** `Q12`（Contactless Indicator vs Symbol，0.34 → 1.00，靠 `vector`+`keyword` 双通道命中）；MRR 0.768 → 0.862 来自 BM25 改善排序而非补召回。top-5 命中里 107/115 是 `vector`+`keyword` 双通道命中，纯词法命中 0 条，也印证 BM25 在这里是**重排器**而非**补召回器**。
2. **父块扩展完全不是原因**：`movo_hybrid_noparent` 与 hybrid 指标逐项相同。MOVO 侧只有 11 个父块，绝大多数命中无父块可扩；首轮报告把父块扩展列为 hybrid 优势来源是误判，在此修正。
3. **问题集偏向词法通道**：题目由 qwen4 阅读 gold 证据段落后生成，问题词与 gold 证据词的平均字面重合率 **0.621**（中位 0.6，最高 1.0）。这类「由答案反推问题」的构造天然让 BM25/trigram/精确标识符占优，对以语义向量为主的通道不公平。这是评估集构造偏差，不是产品缺陷。（此处指卡组 23 题；入库 NIST 集已改为逐题撰写的 140 题，见 §4.6）
4. **决定性的块大小偏差**：把每条命中文本统一截到 2000 字符（kms 块均长 1933）后重算全部指标——

| 指标（每命中 ≤2000 字符） | movo_default | movo_hybrid | kms_default | kms_deep |
| --- | --- | --- | --- | --- |
| EvidenceRecallBest@5 | 0.783 | 0.783 | **0.870** | 0.478 |
| EvidenceRecallUnion@5 | 0.783 | 0.826 | **0.870** | 0.609 |
| PageHit@5 | 0.826 | 0.870 | 0.826 | 0.391 |
| MRR | 0.641 | 0.703 | **0.728** | 0.440 |
| Top1 证据覆盖 | 0.559 | 0.610 | **0.643** | 0.490 |
| PrecisionProxy@5 | 0.609 | 0.722 | **0.817** | 0.678 |

   **同等文本预算下 kms_default 反超**：hybrid 的 Best@5 从 0.913 掉到 0.783、MRR 从 0.862 掉到 0.703，而 kms_default 基本不变。原因是证据词覆盖类指标按「命中文本词集 ∩ gold 整页词集 / gold 词集」计算，MOVO 块均 3844 字符（≈2× KMS 块），一次命中就能覆盖更大比例的整页证据词。原表里的 `Union@5 = 1.000` 主要就是 5 个 4K 字符大块（约 20K 字符）拼接出来的结果，而 kms 侧 top-5 只有约 11K 字符。

5. **这与端到端结果自洽**：首轮生成阶段统一 7000 字符预算，恰好等价于一次「现实版归一化」，块大小优势被削掉，于是 `kms_default` 成为 MeanJudgeScore 最高的变体（0.761）。§4.5.1 的 24000 预算让两侧都吃满，三者变成完全平局。**因此「hybrid 客观召回最优」是块大小 + 问题字面重合 + 词法通道三者叠加的度量现象，不能读作索引能力排序。**

---

### 4.6 入库 NIST 评估集的第二次修订：逐题撰写的 140 题与「KMS 块短」的更正

这次修订只替换入库评估集，不改产品代码。

**题集替换。** 此前入库的 24 题（`N01`–`N24`）由本地 qwen4 读证据页反推生成：问题词会回抄证据词（卡组 23 题测得平均字面重合 0.621），天然让 BM25/trigram 占优，属于循环构造。现整份撤出，替换为 **140 道由评审 agent 逐题撰写的题**（72 `local` + 68 `synthesis`，覆盖 129 页中的 72 页）。每题带 `kind`、`answer_key`、`key_phrases`、`evidence_pages` 与逐字 `evidence_quotes`：`local` 的 gold 恰好 1 页；`synthesis` 的 gold 为 2–5 页，答案必须跨页综合，单页无法作答。题目、答案和证据页码均由评审者阅读 PDF 后撰写，没有使用 qwen4 或其它拟题模型；qwen4 只保留端到端作答/判定的用途。旧 24 题及旧基线（PageHit@5 0.833 等）不再作为入库基线。

**真实 `search()` 基线**（页级章节，129 chunks，均长 2245 字符，默认配置，`Qwen3-Embedding-0.6B`）：

| 切片 | n | PageHit@5 | GoldPageRecall@5 | AllGoldPages@5 | MRR@10 | KeyPhraseRecall@5 | QuoteRecall@5 |
| --- | ---: | ---: | ---: | ---: | ---: | ---: | ---: |
| all | 140 | 0.914 | 0.791 | 0.657 | 0.741 | 0.808 | 0.800 |
| local | 72 | 0.917 | 0.917 | 0.917 | 0.733 | 0.924 | 0.917 |
| synthesis | 68 | 0.912 | 0.659 | 0.382 | 0.749 | 0.687 | 0.675 |

- `PageHit@5`：top-5 至少命中一个 gold 页（对 synthesis 只表示"命中至少一页"，不表示能作答）。
- `GoldPageRecall@5`：top-5 覆盖的 gold 页比例；`AllGoldPages@5`：所有 gold 页都出现在 top-5。
- `QuoteRecall@5` / `KeyPhraseRecall@5`：top-5 拼接文本中出现的 `evidence_quotes` / `key_phrases` 比例。
- 68 道 synthesis 的 `AllGoldPages@5` 仅 0.382，而 local 的 PageHit@5 为 0.917：多页证据覆盖是当前默认配置的短板，不能用单页命中代替"答得出"。逐题结果在 `~/ai/movo-vs-kms-eval/results/nist_v2_kms_smoke.json`。

**「KMS 块短」的更正。** 卡组/NIST 的 smoke harness 把每一个 PDF 页当作一个 chapter，再调用 `splitLongText(page.text, max-chunk-chars=6000, 0.1)`；页长不足 6000，所以每页正好一个 chunk，均值就是页均长（卡组 1933、NIST 2245）。`config.index.max-chunk-chars`（`tools/knowledge-query/config.default.yaml`，正整数校验）是上限而不是目标，且可配置；真实 `chunkDoc` 还会先按 markdown 标题分节再切。因此「KMS 只能有 1933 字符的短块」不成立——那是评测装配的页级切分。

把 NIST 页两两并章（max 6000）得到 68 chunks / 均长 4260；四页并章（max 12000）得到 33 chunks / 均长 8781。但 `QuoteRecall@5` 从页级的 0.800 降到 0.760 / 0.740；每条命中截到 2000 字符后为 0.642 → 0.414 → 0.251。只把 max-chunk-chars 从 6000 调到 12000 对页级索引完全无影响（仍 129 chunks、均长 2245，因为每页 < 6000）。原因之一是 `embedTextFor` 只把正文前 2000 字符送进向量模型（`tools/knowledge-query/src/embed.ts`）。**结论：块长可调，但更长不是免费；跨系统比较仍必须归一化文本预算或使用页级/引文级指标。**「块大小偏差」的度量批评成立；错误只在把它归因为 KMS 的固定能力上限。卡组对照实际比较的是两种切分策略（MOVO token 目标合并 vs KMS 页级），并非 KMS 不能设长。

同题集也补跑了 MOVO 对照：MOVO default/hybrid 为 63 chunks、均长 4475 字符（无父块），KMS 为 129 chunks、均长 2245 字符。原始 `QuoteRecall@5` 为 KMS 0.800、MOVO default 0.807、MOVO hybrid 0.875；每条命中截到 2000 字符后为 KMS 0.642、MOVO default 0.378、MOVO hybrid 0.386。原始口径下 MOVO hybrid 领先（`GoldPageRecall@5` 0.910 vs 0.791），但 MOVO 的块均长约为 KMS 的 2 倍；等文本预算后 KMS 领先，方向与 §4.5.3 一致。未对齐切分策略前，不能把原始差距当成索引能力。逐题：`results/nist_movo_{default,hybrid}_hits.json`、`results/nist_v2_compare_metrics.json`（KMS 侧 `nist_v2_kms_smoke.json`）。

本节新基线与 §5 的卡组 23 题结论不是同一总体，不能混用：§5 的「持平/略优」判断仍仅适用于卡组 23 题与那套切分配置。复现：`~/ai/movo-vs-kms-eval/scripts/kms_nist_questions_v2_check.mjs`（KMS 题集基线）、`kms_nist_chunk_variants.mjs`（块长变体）、`build_movo_index_nist.py` / `retrieval_movo_nist.py` / `nist_v2_compare_metrics.py`（MOVO 对照）。

后续在同一 NIST 语料上用 qwen4 作答/判定做了五轮迭代（新增 R1–R4 共 130 道题，最终 KMS 配置 0.829 / 0.893 vs MOVO hybrid 0.786 / 0.875），见 `docs/analysis/2026-12-25-1800-kms-qwen4-iterative-evaluation.md`。

---

## 5. 结论：哪个索引效果更好

- **就「开箱默认配置」而言：平局。** 原始口径 Best@5 均 0.870、PageHit@5 均 0.826；qwen4 端到端评测 `kms_default` 0.761 均分 vs `movo_default` 0.739、AnswerCorrect@1 同为 0.739。把上下文预算放大到 24000 后两者连同 `movo_hybrid` 完全同分（0.783 / 0.826）；关闭思考会让排名翻转。**没有任何证据支持某一默认索引在本语料上显著优于另一个。**
- **就「等文本预算的检索质量」而言：KMS 默认配置略优。** 把每条命中统一截到 2000 字符后，`kms_default` 的 Best@5 0.870、MRR 0.728、Top1 覆盖 0.643、PrecisionProxy 0.817 均高于 `movo_hybrid` 的 0.783 / 0.703 / 0.610 / 0.722（PageHit@5 则 movo_hybrid 0.870 略高 0.044）。首轮「MOVO hybrid 召回最优」是块大小（3844 vs 1933 字符）+ 问题字面重合（0.621）+ 词法通道三者叠加的度量现象，**撤销此前"MOVO hybrid 可调上限更好"的判断**。
- **真正值得借鉴的是词法通道，而非融合策略**：MOVO 的纯 BM25 单通道 Best@5 0.957 / MRR 0.906 高于 hybrid 的 0.913 / 0.862；精确标识符通道几乎没有独立召回（0.087）。KMS 已有 FTS5 trigram，两侧在精确代号题上互补（`Q07`/`Q10` KMS 赢，`Q12`/`Q24` MOVO 词法通道赢）。
- **就「工程可信性」而言：KMS 更好但不在本次指标内。** 文件优先、索引可丢弃重建、降级契约、过滤下推、哈希增量与内容级向量缓存，是 MOVO 的服务化状态机不提供的；而 MOVO 的鉴权分页扫描、代次回收、bbox 溯源、租户隔离是 KMS 当前 registry 模型未覆盖的。
- **不要开 kms `deep` 跑规范/条款类语料**，这是本次唯一不受思考开关、上下文预算与文本归一化影响的稳健负面结论。

---

## 6. 改进建议

**对 nop-app-kms（按性价比）**
1. 加一条**精确标识符通道**：从 chunk 文本抽含数字的代号（可直接借鉴 MOVO `chunk_identifiers.py` 的 16 行正则），作为独立 RRF 通道，权重给到接近 1.0；对 `Field #126` / `5966` / `Version 1.3` 类查询成本极低、收益明确。
2. 给 `deep` 加**意图门控**：查询含编号/代号/条款引用时自动禁用 expansion，或把 `weights.expansion` 默认降到低于 `seed`；本次 23 题显示当前 0.35/0.65 在规范语料上有害。
3. 补 **BM25 词法通道**之外的去重/父块上下文：kms 已有 `chunkNeighbors` 与 deepsearch 邻居，可把「同章节相邻块拼接」做成默认可选的上下文装配（对应 MOVO 父块扩展），改善 `Q03`/`Q11` 这类答案跨段分布的题。
4. 向量通道目前是全量点积扫描；语料再放大一个数量级前需要 ANN 或分区策略（MOVO 的 Weaviate HNSW 是现成参照）。
5. 保证 `keywords` 元数据在索引路径上真的被填充；composite rerank 的 0.3 权重依赖它，本次实验因缺元数据使该项近似恒零。

**评测口径（两侧共同）**
- 任何证据词覆盖类指标必须同时报告**块均长与每条命中的文本预算**；跨系统比较时先做等预算归一化（如统一截到 2000 字符）或优先使用页面命中等不受长度影响的指标。
- 用「从证据段落反推问题」构造评估集时，须报告问题与证据的字面重合率，并避免把词法通道优势解读为语义索引优势。

**对 MOVO**
1. 消融显示纯 BM25 单通道（Best@5 0.957 / MRR 0.906）优于当前 hybrid（0.913 / 0.862），纯向量 0.870 最弱。与其直接把 hybrid 设为默认，更值得调的是**提高 keyword 通道权重（或提供 BM25 优先模式）**，并用更贴近真实用户问法（低字面重合）的问题集复测。
2. `questionGeneration` 默认关闭，生成问题别名集合的潜力未释放；启用后需评估 767 块的生成开销（本次未测）。
3. 父块扩展把 `contextualText` 换成最长 7000 字符的父段，对「精确条款」查询可能引入噪声；可按查询类型决定是否扩展。
4. `pageNo` 取合并块的第一个页码（`_first_present`），跨页合并时溯源不精确；本次评测不得不额外记录完整 `pages` 范围才能得到公平指标，产品侧同样值得补齐。

---

## 7. 局限与未测事项

1. 不是生产端到端基准：未跑 docling（本机无该 venv）、MinerU S1–S5、Weaviate、MongoDB/Neo4j；Weaviate 的 HNSW 近似检索行为与 BM25 实现由等价算法复刻。
2. kms 侧 `keywords=[]`、`summary` 为文本前缀，composite rerank 的 `keywordCoverage` 项基本失效；真实 analyzed 工作目录若带 AI 关键词，kms 分数可能更高。**因此本结论偏向低估 kms**，尤其是 `Q04` 这类术语表题。
3. 卡组 23 题由 qwen4 生成、答案由 qwen4 生成并判定，存在同源偏好；为此主结论优先采用不依赖 LLM 的证据词覆盖/页面命中/关键短语指标，LLM 评测作为下游验证。入库 NIST 140 题已改为由评审 agent 逐题撰写（§4.6），不再有拟题同源问题。
4. gold 证据是整页文本，而 kms 恰好是页级 chunk，页面级指标对 kms 有结构性对齐优势；已用「最佳单块覆盖」与「top-5 拼接覆盖」两个口径并列降低偏差。NIST 140 题集改用多页 gold（68 道 synthesis）与逐字引文指标，单页结构对齐不再适用。
5. 卡组 23 题、12 文档，样本量有限；含 1 份俄文、1 份日文文档，多语言结论只是观察，不构成统计断言。NIST 140 题是另一套总体，不与这 23 题合并统计。
6. 未测：MOVO 生成问题索引、reranker、知识图谱/Wiki、租户鉴权、代次回收；KMS cross-encoder rerank、glossary/bilingual 扩展、知识对象/治理面、library 联邦、并发与大规模延迟。
7. **版权与入库范围**：信用卡组文档含复制/再分发限制（Visa 需书面授权、Amex 标机密专有、Discover/EMVCo 有版权或商标声明），因此卡组 PDF 与信用卡题目集（含证据原文段落）**不作为项目测试数据入库**，仅保留外部实验产物；项目内入库的评估数据改为公有领域 NIST SP 800-63B-4（129 页，美国联邦政府作品）与由评审 agent 逐题撰写的 140 题，详见 `tools/knowledge-query/tests/fixtures/eval/NOTICE.md` 与 `docs/testing/2026/12-25.md`。
8. **度量偏差已实测量化**（§4.5.3）：块均长 3844 vs 1933 字符（1933 是页级装配的页均长，非 KMS 上限，见 §4.6）使原始证据词覆盖指标偏向 MOVO；卡组问题由证据段落生成导致平均字面重合 0.621，偏向词法通道。这两项在首轮报告中未被识别，现已在复核中修正。
9. **生成/裁判配置敏感性**（§4.5.1–4.5.2）：qwen4 思考开关与 7000 vs 24000 上下文预算会令 1–2 题的判定翻转甚至改变排名；因此 23 题上的 1–2 题差值不应解读为索引优劣。唯一稳健差异是 `kms_deep` 的退化。

---

## 附录 A：指标定义

| 指标 | 定义 |
| --- | --- |
| EvidenceRecallBest@k | top-k 中任一命中块的词集合覆盖 gold 证据词集合 ≥50% |
| EvidenceRecallUnion@k | top-k 命中块词集合并集覆盖 gold ≥60% |
| PageHit@k | top-k 中存在 gold (doc, page)；MOVO 用合并块的完整 pages 范围 |
| KeyPhraseHit@5 | qwen4 给出的关键短语在 top-5 上下文文本中的命中比例 |
| MRR | 首个「覆盖 ≥50%」命中块所在 rank 的倒数，未命中记 0 |
| PrecisionProxy@5 | top-5 中覆盖 ≥0.2 的块占比（粗略噪声代理） |
| AnswerCorrect@1 | qwen4 用 top-5 上下文生成的答案被 qwen4 判为 1.0 的比例 |

### NIST 140 题（§4.6）的指标

| 指标 | 定义 |
| --- | --- |
| PageHit@5 | top-5 至少命中一个 `evidence_pages`；对 synthesis 只表示命中至少一页 |
| GoldPageRecall@5 | top-5 覆盖的 gold 页数 / gold 页总数，取均值 |
| AllGoldPages@5 | 所有 gold 页都出现在 top-5（synthesis 的关键判据） |
| MRR@10 | 首个覆盖任一 gold 页的命中块 rank 的倒数，取均值 |
| KeyPhraseRecall@5 | `key_phrases` 出现在 top-5 拼接文本中的比例 |
| QuoteRecall@5 | `evidence_quotes` 逐字出现在 top-5 拼接文本中的比例（空白归一、连字符换行还原） |

块长变体指标：`~/ai/movo-vs-kms-eval/results/nist_v2_chunk_variants.json` 的 `quoteRecall5` 与 `quoteRecall5Cap2000`（逐条命中先截 2000 字符）。

## 附录 B：产物清单

| 路径 | 内容 |
| --- | --- |
| `~/ai/movo-vs-kms-eval/scripts/` | 18 个评测脚本/模块（含消融、受控重跑、NIST 题集构建与冒烟检查、块长变体、NIST MOVO 对照） |
| `data/pages.jsonl` | 1632 页共享输入（信用卡组） |
| `data/questions.json` | 23 题 + 答案要点 + 关键短语（信用卡组，不入库） |
| `data/kms.sqlite` | 真实 kms 索引（FTS5 trigram + 1024 维向量） |
| `data/movo_*.json/.npy` | MOVO 风格块、父块、向量 |
| `results/*_hits.json` | 四变体逐题 top-10 |
| `results/auto_metrics.json` | 客观指标 |
| `results/llm_*.json` | qwen4 答案与判定（首轮，开思考 / 7000 预算） |
| `results/ablation_metrics.json` | 通道消融 + 等文本预算归一化指标 |
| `results/v2_*_metrics.json` | 思考开关 / 上下文预算 / top-10 受控重跑 |
| `data/nist_pages.jsonl` | 129 页 NIST 共享输入 |
| `data/nist_movo_*.json/.npy` | NIST 的 MOVO 块、父块、向量 |
| `results/nist_v2_kms_smoke.json` | 逐题撰写的 140 题、KMS 默认配置基线（逐题） |
| `results/nist_movo_*_hits.json` | NIST 140 题 MOVO default/hybrid 逐题 top-10 |
| `results/nist_v2_compare_metrics.json` | NIST 140 题 KMS/MOVO 对照指标 |
| `results/nist_v2_chunk_variants.json` | 页级 / 两页并章 / 四页并章块长变体 |
| `tools/knowledge-query/tests/fixtures/eval/` | 入库评估资产：NIST SP 800-63B-4 PDF、逐题撰写的 140 题、`NOTICE.md` |
| `docs/testing/2026/12-25.md` | 评估集落地、版权取舍与复核记录 |
