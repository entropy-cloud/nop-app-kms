# 深度分析报告：llamaIndex 0.14.26 与 nop-app-kms 的 PDF 分析管线与查询索引体系对比

> 生成日期：2026-11-27
> 实测语料：IBM Enterprise COBOL for z/OS 6.5 Language Reference（SC27-8713-04），物理页 20–100
> 本报告的所有代码引用均指向本机实际下载/检出的源码，所有指标均来自本机实际运行的实验，未运行的部分明确标注。

---

## 0. 执行摘要

| 维度 | nop-app-kms | llamaIndex 0.14.26 |
| --- | --- | --- |
| 定位 | 专用系统：PDF → 可审计工作目录 → 检索服务 | 通用工具箱：Reader / NodeParser / Index / Retriever / Postprocessor 可插拔组装 |
| PDF 结构来源 | pdfjs outline + TOC 交叉校验 + AI 大纲重建 + 确定性守卫 | pypdf `extract_text()` 逐页（或 PyMuPDF / 外部 LlamaParse），**不解析 outline** |
| 结构切分 | 单一确定性 `split-chapters.mjs`，outline 驱动的 headingize v2，页锚点坐标系 | `SentenceSplitter` 1024 token / 200 overlap；`MarkdownNodeParser` 可读 `#` 标题层级 |
| AI 介入方式 | 显式仲裁（双模型、2/3投票、exit 2 停机、acceptance.yaml 人工门） | LLM 抽取器 / 多查询改写 / rerank / 深检索，默认多数关闭 |
| 可恢复性 | `state.yaml` 唯一权威 + 页级检查点 + S4 journal + 命名缓存 | 变换缓存 + docstore 哈希去重；**无 checkpoint/resume**，默认 UUID 与预切分哈希有幂等陷阱 |
| 检索内核 | SQLite FTS5 trigram + 向量双通道、加权 RRF(k=60)、重排、MMR、深检索 | `VectorStoreIndex` 余弦 top-2（默认）、可选 BM25、可选 `QueryFusionRetriever`(RRF)、27 种 rerank 集成 |
| 精确标识符 | trigram 子串匹配，≥3 字符代码直接命中 | 核心无 trigram；BM25 词干化 + `token_pattern=\b\w\w+\b` 会破坏代码 |
| 溯源粒度 | 命中返回**章级页范围** + 句子片段 | 命中返回**页级 page_label/page 元数据** |
| 生态 | 单一实现，REST/MCP/鉴权限流齐全 | 78 向量库、14 retriever、26 postprocessor（其中 22 个命名 rerank）；共 602 个集成包 |

**实测核心结论（COBOL 6.5 LR p20–100，18 个基于目录的问题；以真实服务轮为准）：**

- 结构阶段：kms 的 headingize 用 PDF outline 在 113/113 个条目上全部命中（0 插入、0 失配、仅 2 次模糊匹配），并把 81 页切成 7 章（`--max-level 2/3`）或 44 章（`--levels 1,2,3`）。llamaIndex 默认逐页 Document 产生 81 个节点（每页一节点，无跨页上下文），整篇喂入时仅 50 个节点且**完全丢失页码**。
- 检索阶段（真实 `Qwen3-Embedding-0.6B`）：llamaIndex 向量 `hit@5=1.000 / mrr@5=0.849`，BM25 `0.944 / 0.889`，混合 RRF `1.000 / 0.880`；kms 双通道 `1.000 / 0.685`。离线代理轮的数字见 §5.3，仅作对照。
- **更重要的修正（§5.6–5.10）**：页码命中不等于拿到可分析的答案。旧 `/search` 只回 320 字符 snippet，完整答案覆盖率 top-1 10% / top-3 30%；按设计文档完成 canonical `/r/` 实现后（§10），kms 可通过 `@selection` 取完整 `text` / `chapterText`，**top-3 文本覆盖率 100%**，与 llamaIndex 页节点 top-3 持平；真实 LLM 下游测试从 `NOT IN CONTEXT` 变为 2/2 正确。p37–74 那 38 页实为 102,569 字符≈25.6k tokens（非 20k 以内），但 262k 上下文可整章喂入——瓶颈原本是接口载荷，不是章太大或元数据不足。
- **关键权衡**：kms 细切分提升召回但伤害排序（OR 语义 + 弱重排让 generic 段落挤进前列）；llamaIndex 在**真实语义向量**下向量通道成为最强单通道——代理向量的弱势是代理模型问题而非框架问题。kms 的优势是精确匹配、可审计恢复与自带治理；llamaIndex 的优势是组合灵活度与页级溯源。接口落地后“下游分析粒度”不再是 kms 的劣势。

---

## 1. 分析范围、环境与可复现性

### 1.1 实际下载/安装的工件

| 工件 | 位置 | 版本 / 说明 |
| --- | --- | --- |
| llamaIndex 源码 | `~/ai/llama_index` | GitHub `run-llama/llama_index` main tarball（256 MB），`llama-index-core` 版本 **0.14.26** |
| llamaIndex 运行时 | `~/ai/kms-vs-llamaindex-eval/.venv` | `llama-index-core==0.14.26`、`llama-index-retrievers-bm25==0.6.5` |
| COBOL 6.4 LR | `~/ai/kms-vs-llamaindex-eval/manuals/cobol-6.4-language-reference.pdf` | `igy6lr40.pdf`，906 页，4.1 MB |
| COBOL 6.5 LR | `~/ai/kms-vs-llamaindex-eval/manuals/cobol-6.5-language-reference.pdf` | `lrmvs.pdf`（SC27-8713-04，2026-10-05 更新），924 页，4.2 MB，667/674 条 outline |
| 实测子集 | `~/ai/kms-vs-llamaindex-eval/subset/` | 物理页 20–100 → 81 页 PDF（384 KB）+ 文本 181,322 字符 + 113 条该范围内 outline |
| kms 分析对象 | `~/app/nop-app-kms` | `tools/ingest-pipeline`（Node ESM）与 `tools/knowledge-query`（Node≥25 `node:sqlite`） |

下载 URL：

```
https://codeload.github.com/run-llama/llama_index/tar.gz/refs/heads/main
https://publibfp.dhe.ibm.com/epubs/pdf/igy6lr40.pdf
https://www.ibm.com/docs/en/SS6SG3_6.5/pdf/lrmvs.pdf
```

选择 6.5 版作为主测手册：它是当前版本、924 页、含 674 条书签、大量语法图、代码表、字段表与跨页引用，符合“较复杂手册”的要求；6.4 版作为旁证下载但未纳入指标计算。

### 1.2 本机公共工具实况（初次排查失误与纠正）

初次排查时我只探针了 8091 等少数端口、并只在项目相对路径下找 `vendor/mineru-venv`，因此误判“本机没有 MinerU/LLM/Embedding”。**事实是：这些工具都已安装在外置盘 `/Volumes/data`，只是相应服务当时未启动，且 CLI 不在默认 PATH 中。** 纠正后的实测环境如下（完整清单已写入 `docs/context/public-tool-locations.md`）：

| 组件 | 实际路径 / 端点 | 状态 |
| --- | --- | --- |
| oMLX（生成 + 嵌入） | `/Volumes/data2/llm-servers/bin/omlx`；`http://127.0.0.1:8091/v1` | 已启动；`Qwen3-Embedding-0.6B` 实测 1024 维 |
| StartLux 决策 | `/Volumes/data2/llm-servers/bin/startlux`；`http://127.0.0.1:8090/v1/systemone` | 已启动；`StartLux-Decision-v1.1-27B-AutoThink` |
| MinerU CLI | `/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru`（4.0.12） | 已启动本地 parse server（`managed` 档） |
| Token | `/Volumes/data2/llm-servers/.llm-token` | kms 的 `src/config.ts` 自动读取 |
| MinerU 公共存储 | `/Volumes/data/kms-shared/mineru-home`（`MINERU_HOME`）、`/Volumes/data/kms-shared/mineru-output`（解析输出） | 全部在外置盘公共位置；`models` 软链到 `~/.mineru/models` |

因此本文同时给出两轮实测：

- **第一轮（离线代理）**：kms 纯 FTS5 文本通道 + llamaIndex 自写哈希 trigram 代理嵌入。用于无外部服务时的可复现基线。
- **第二轮（真实服务）**：kms 双通道（FTS5 + 真实 `Qwen3-Embedding-0.6B`，39/39 向量）、llamaIndex 用同一真实嵌入模型的向量/BM25/RRF 三通道；并用真实 MinerU 对 COBOL p20–100 做了转换，用真实 StartLux + oMLX 跑了 kms 摄取管线。**第二轮为本文的主结论依据。**

诚实声明：LLM rerank、deepsearch、typed graph、LlamaParse 表格抽取、生产向量库集成仍未实测（只做源码分析）；MinerU 图像型表格的 LLM 转写未单独评分；页面 gold 取自 PDF outline 起始页，可能有 ±1 页偏差。

### 1.3 复现命令

```bash
cd ~/ai/kms-vs-llamaindex-eval
python3 extract_subset.py                 # 抽取 p20-100
python3 build_kms_workdir.py              # 合成 11 章 analyzed 工作目录
python3 structural_probe.mjs              # 运行 kms 真实 headingize + split-chapters
python3 build_kms_levels123.py            # 用 levels123 的 44 章合成第二个工作目录
.venv/bin/python llamaindex_harness.py    # llamaIndex 检索基准
python3 kms_harness.py                    # kms 11 章检索基准（服务在 8129）
python3 kms_harness2.py                   # kms 44 章检索基准（服务在 8130）

# ---- 真实服务轮（本机外置盘公共工具）----
llmctl start all                          # oMLX :8091 + StartLux :8090
export MINERU_HOME=/Volumes/data/kms-shared/mineru-home
/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru server restart
node tools/knowledge-query/index.ts --config kms-work/config-real.yaml --force \
  --target cobol65-p20-100              # 真实 1024 维嵌入，39/39 vectors
node tools/knowledge-query/server.ts serve --config kms-work/config-real.yaml --port 8131
python3 kms_harness_real.py               # kms 双通道真实嵌入基准
.venv/bin/python llamaindex_harness_real.py   # llamaIndex 同一真实嵌入模型基准
```

---

## 2. 两个系统的架构概览

### 2.1 nop-app-kms：文件优先、可审计的两层结构

- `tools/ingest-pipeline`：S0 结构来源 → S1 分类 → S2 MinerU 转换 → S3 切分/命名 → S4 图像 → S5 摘要 → S6 验收；`state.yaml` 是唯一状态权威；停机是设计内行为（exit 2）。
- `tools/knowledge-query`：遍历 `analyzed/` 中 S5 done 的工作目录，SQLite FTS5 + 向量双通道，RRF 融合 + 重排 + MMR，REST `/v1` 与 MCP，鉴权/限流齐全。
- 索引是可丢弃工件（`index-data/kb.sqlite`），工作目录才是事实源。

### 2.2 llamaIndex 0.14.26：组件化工具箱

`SimpleDirectoryReader` → `NodeParser` →（`IngestionPipeline` + `IngestionCache` + `docstore`）→ `VectorStoreIndex` → `Retriever` → `NodePostprocessor` → `ResponseSynthesizer` → `QueryEngine`。每一段都可替换；默认路径极简，但默认能力也最弱（逐页纯文本、余弦 top-2）。

---

## 3. PDF 分析管线深度对比

### 3.1 PDF → 文本：两条截然不同的路线

**kms（`tools/ingest-pipeline/src/core/pdfio.mjs`、`stages/s2-convert.mjs`）**

- 用 `pdfjs-dist/legacy/build/pdf.mjs` 读 PDF 结构：`getOutline()` 得到 `{title, depth, page}`；`pageText()` 通过 `it.hasEOL` 保留真实换行（`pdfio.mjs:73-98`）。
- 正文转换**完全外包给 MinerU CLI**：`mineru read doc:<sha7>/tier:<tier>/page:<p>`，每页写入 `conversion/pages/pNNNN.md`，页首打 `<a id="pdf-page-N"></a>`，最后拼成 `conversion/full.md`（`s2-convert.mjs:80-198`）。首个 read miss 触发整档 `mineru parse --pages` 预热（默认 100 页一批），失败页写 `<!-- mineru read failed -->` 占位。
- 没有 pdfplumber / PyMuPDF / pdftotext / OCR 参与正文转换；`headingize.mjs` 中提到的 `pdftotext -layout` 只是历史背景。
- **图像**：S2 只用正则 `IMG_RE = /!\[[^\]]*\]\((doc:[^)]+)\)/g` 登记 MinerU locator（`confidence: 0.5`），真正裁剪在 S4 用 `mineru read <locator> --format image` 完成。
- **表格**：MinerU 的 HTML/Markdown 表格原样保留；S4 对“图像型表格/表单”做一次 LLM 转 HTML/mermaid，原文留在 `<details>` 中。**没有单元格级校验**。

**llamaIndex（默认 `PDFReader`，集成包 `llama-index-readers-file/docs/base.py`）**

```python
91: page_text = pdf.pages[page].extract_text()
94: metadata = {"page_label": pdf.page_labels[page], "file_name": file.name}
98: docs.append(Document(text=page_text, metadata=metadata))
```

- 纯 `pypdf.extract_text()`，无 layout 模式、无表格检测、无图像、无 OCR、无阅读顺序保证；每页一个 Document，`page_label` 是 PDF 页标签（可能是 `i`/`iv`/`1`），不是物理页号。
- `PyMuPDFReader` 同样是 `page.get_text()`，物理页号放在 `source` 键（字符串）。两种 reader 的页码键**不一致**（`page_label` vs `source` vs LlamaParse JSON 消费者期待的 `page`），自定义管线必须归一化。
- 高级 PDF 能力在**外部集成**：LlamaParse（本仓库只是 `from llama_parse import LlamaParse` 的废弃 shim）、pdf-marker、docling、upstage（支持 element/page 切分与 OCR）、paddle-ocr、nougat-ocr、pdf-table(camelot) 等。
- 核心定义的消费者契约 `llama_parse_json_element.py:60-129` 明确支持 page-scoped `items`（heading/text/table）与 `images`；`MarkdownElementNodeParser` 能识别 HTML `<table>` 与围栏代码块，并生成 `IndexNode`/`TextNode` 对，表摘要由 LLM 生成。

**对比结论**：kms 把“转换质量”押注在单一外部服务（MinerU）上，但换来统一的页锚点坐标系与可检查点恢复；llamaIndex 默认路径最简单也最“扁平”，要做到 kms 同等的结构/表格保真度，必须外购 LlamaParse/upstage 等并自行组装。对 COBOL 手册中大量语法图与字段表，两者默认路径都会把结构 flatten 成线性文本。

### 3.2 结构恢复与章节切分（实测）

**kms（S0 + S3）**

- S0：pdfjs outline；空 outline 时用 TOC 正则、`s0-structure-choice.md` 的模型决策、`reconstructOutline()` 重建；确定性守卫会覆盖模型（TOC 首页数 > 20% 总页数 → 不允许 toc-regex；≥20 页不允许 chunk）。
- S3：`stripMineruHeadings()` 先降级 MinerU 自带浅标题（避免与 outline 权威冲突），再做页内 chrome 剔除，然后**子进程调用唯一的** `split-chapters.mjs`，带 `--outline outline.yaml`、`--headingize`；原子目录交换。
- `headingize.mjs` v2 的 outline 路径：先按 `page` 定位页区间，再做原始文本相等 → keyify 相等 → 长 key 模糊前缀匹配（B-22/B-14），未命中才插到页顶；depth 直接作为标题级别。

**实测（COBOL 6.5 LR p20–100，真实运行 kms 的 `headingize.mjs` + `split-chapters.mjs`）**

```
outline_entries: 113
headingize_stats: { inserted: 0, replaced: 113, fuzzyMatched: 2, unmatched: 0, skippedNoAnchor: 0 }
headingized.md 中标题行总数: 114
split --max-level 2 : 7 章（Part 1 因 800 行 / 50 页上限被拆成 5 个 part）
split --max-level 3 : 7 章
split --levels 1,2,3: 44 章（含 "How to read the syntax diagrams" p21–23、"JSON-CODE" p43–55 等）
```

这是 kms 结构阶段最强的实证：**113 条 PDF 书签全部在正文中找到对应行并就地升级**，只有 2 条走模糊匹配，没有一条退化成页顶兜底。对 COBOL 这种标题规整的规范手册，outline 驱动方案非常有效。代价是：`--max-level 2/3` 过于粗糙（7 章，其中一章跨 18 页/737 行），必须用 `--levels 1,2,3` 才能得到 44 章的细粒度结构——这需要按目标手工配置（`target-overrides`），否则检索溯源会很粗。

**llamaIndex 侧**

- `SentenceSplitter`（`core/node_parser/text/sentence.py`）默认 1024 token / 200 overlap；按 `\n\n\n` → NLTK Punkt 句 → 标点正则 → 空格 → 字符的级联切分；metadata-aware 会从 1024 中减去 metadata token，但 overlap 仍为 200。
- `MarkdownNodeParser`（`node_parser/file/markdown.py`）能识别列首 `#`，维护标题栈并把祖先路径写入 `header_path`（**不含自身标题**），但**单节无尺寸上限**，且 PDF reader 输出的不是 markdown，因此默认 PDF 路径用不上它。
- **实测节点数**：逐页 Document 时默认 1024 token 得 81 节点（每页 ≈2239 字符，未触发切分），300 token 得 206 节点；整篇当一个 Document 时得 50 节点（平均 4380 字符）且**页码元数据完全丢失**。
- `HierarchicalNodeParser` 提供 2048/512/128 的父子节点，配合 `AutoMergingRetriever`（子覆盖比 >0.5 则回退父节点），是 llamaIndex 对“小片段检索、大片段回答”的官方答案——但需要显式启用，且父子关系来自 ingestion 时生成的节点，不是从 PDF 自动发现的。

### 3.3 AI 仲裁、人在回路与质量门

**kms** 的设计核心是“AI 判断必须留痕、必要时停机”：

- S1 分类：StartLux 决策模型一次返回 class(A–E)+genre；低置信度（floor 0.6）触发第二个模型仲裁；分歧时第三个模型 2/3 投票；三向分裂时以 AI 选择收尾但封顶置信度并记录 `workitems/S1-three-way-split.yaml`；class E 与无法仲裁时 **exit 2 停机**。`classifier.overrides` 是人工/agent 的持久化裁决通道，带完整 provenance。
- S0/S3/S4/S5/S6 的每次降级都写 `workitems/*.yaml`，每次 AI 判断都写 `decisions/*.yaml`。
- S6 验收门：缺 `acceptance.yaml` → 停机，并要求“分析产物 vs 旧参考 vs 源 PDF 页面渲染”三方比对；agent 裁决优先于模型裁决。
- 工具层质量门：prompt frontmatter lint、`PrefixCacheGuard`（同阶段两种 prompt 前缀视为违规）、atomic write、state legality check、只重试 `conn|timeout|http` 传输错误。

**llamaIndex**：

- `PDFReader`  `@retry(stop_after_attempt(3))`；`SimpleDirectoryReader` 默认 `raise_on_error=False`，坏 PDF 只 `print` 后跳过，**无持久失败记录**（`readers/file/base.py:618-626`）——对批量手册摄取是危险点。
- LLM 抽取器（`TitleExtractor`/`KeywordExtractor`/`QuestionsAnsweredExtractor`/`SummaryExtractor`）有 `max_retries`、`raise_on_error`，默认 `num_workers=4`，会重写 `text_template`；但**没有仲裁/投票/停机/验收**这类治理结构。
- `IngestionPipeline` 的变换缓存按“全部节点内容 + 变换配置”哈希，增加/删除一个文档会使整批缓存失效。

**结论**：在“谁来决定结构/分类是否正确”这一点上，kms 是治理系统，llamaIndex 是工具库。对合规要求高的规范手册摄取，kms 的 exit-2 + 工作项 + 决策留痕明显更稳；llamaIndex 需要外围自建同等治理。

### 3.4 可恢复性与幂等性

| 机制 | kms | llamaIndex |
| --- | --- | --- |
| 权威状态 | `state.yaml`，每次写入检查阶段顺序合法性；rerun 上游会 reset 全部下游并记录 `reset-from` | 无 |
| 页级检查点 | `conversion/pages/pNNNN.md` 原子写，恢复时只补缺页；`s2` 测试证明 byte-identical | 无 |
| 图像恢复 | `images/.s4-journal.jsonl`，`replaceRef()` 幂等 | 无 |
| 命名缓存 | `chapter-names.yaml` 按 seq + 逐字标题复用 | 无 |
| 增量去重 | `chaptersFingerprint()`（文件名 + size:floor(mtime)）→ `doc_done:<target>` | `docstore` 哈希去重（UPSERTS / DUPLICATES_ONLY / UPSERTS_AND_DELETE） |
| 主要陷阱 | 外部服务不可用时 halt 或降级；`engine-route` 只是元数据，S2 永远走 MinerU | ① doc hash 在**切分前**计算，改 chunk_size/overlap/embed model 不会触发重切分；② 默认 `uuid4()` + `filename_as_id=False`，重跑会被当成新文档；③ vector add 在 docstore 更新之前，崩溃会留下“有向量无哈希”；④ 无 resume journal |

**结论**：kms 的恢复设计是“阶段级 + 页级 + 图像级”三层，且以文件为唯一事实源；llamaIndex 的恢复是“批级缓存 + 文档哈希去重”，对长时间、多阶段、外部服务易失败的手册摄取明显不足。这是两者最本质的工程差距。

### 3.5 图像/表格/代码

- **kms**：S4 视觉分类 7 类（代码里 7、文档里 6，存在文档漂移）；低置信度/失败写 `S4-image-review` 工作项；图像型表格/表单转 HTML/mermaid 但保留原图 `<details>`；无独立单元格真值。
- **llamaIndex**：默认 PDF reader 完全没有图像；高级路径（LlamaParse JSON、`MarkdownElementNodeParser`）把表格建成 `IndexNode`(摘要) + `TextNode`(摘要+markdown)，`table_df`/`table_summary` 排除出嵌入与 LLM 文本；“perfect table”判定只是每行列数相等；每张表都要一次 LLM 摘要调用，成本高且缓存粒度是整批。
- **COBOL 语法图**：两套系统默认都会把语法图压成线性文本。`CodeSplitter` 虽有 tree-sitter AST 切分，但 `chunk_lines`/`chunk_lines_overlap` 是**从未被使用的死字段**，且不保证有 COBOL grammar；`MarkdownNodeParser` 能识别围栏代码但不做尺寸限制。对“叙述+代码片段”混排的规范，`SentenceSplitter` 会从代码中间切开。

---

## 4. 查询与索引体系深度对比

### 4.1 存储与索引构建

**kms（`index.ts` + `src/store.ts`）**

- SQLite `node:sqlite`，表：`chunks`（业务键 `UNIQUE(doc, chapter_file, kind, ord)`）、`chunks_fts`（FTS5 external content，`tokenize='trigram'`，三触发器同步）、`vectors`（仅映射）、`embed_cache`（真正的 float32 payload，按完整 sha256 复用）、`docs`（freshness）、`index_meta`（pin model/dim、`doc_done:<target>`）。
- 增量：`chaptersFingerprint()` → 逐 chunk 哈希 diff（unchanged 保留 `embedded_at`）；`--force` 在 `<db>.rebuild-<pid>` 上重建后 rename-swap，journal_mode=DELETE 以避免 WAL 回放污染换库。
- 三类逻辑对象：正文 chunks、CSV 表行合成文档（50 行/chunk）、structure 合成文档（field/code-table/error-code 等）；question-view 作为 `ord=5000+` 的附加 chunk。
- 实测：11 章→39 chunks（平均 4647 字符）；44 章→63 chunks；DB 741 KB。

**llamaIndex**

- `BaseIndex` → `VectorStoreIndex`：`docstore.set_document_hash(doc.id_, doc.hash)` → `run_transformations` → `_build_index_from_nodes` → 分批嵌入（`insert_batch_size=2048`）→ `vector_store.add()`。
- 三种存储角色：`vector_store`（node_id→embedding+metadata，`SimpleVectorStore.stores_text=False`）、`docstore`（完整节点 + hash + ref_doc_info）、`index_store`（`IndexDict` 的 nodes_dict）。
- `SimpleVectorStore` 是纯 Python 全表扫描 + numpy 相似度 + heap，无 ANN、无量化、无磁盘索引；生产要用 **78** 个向量库集成之一（**其中没有 SQLite FTS5 集成**）。
- 相似度默认 cosine（`base/embeddings/base.py:39-69`）；`VectorIndexRetriever` 默认 `similarity_top_k=2`（`constants.py:12`），对手册问答明显偏小。

### 4.2 分块与元数据

- kms：章 = 父 chunk，只在章 >6000 字符时递归切成 6000 字符/10% overlap 的子块；子块继承 `title/summary/keywords/pages/breadcrumb:[章标题]`；**breadcrumb 永远只有一层**，没有章节层级链；嵌入输入 `title + breadcrumb + summary + text.slice(0,2000)`，即长块后 2/3 不进向量。
- llamaIndex：`SentenceSplitter` 按 token 计，句子感知，metadata 会从预算中扣除；节点通过 `relationships`（PARENT/CHILD/PREV/NEXT）表达层级，`header_path` 只在 Markdown parser 中产生；`excluded_embed_metadata_keys` / `excluded_llm_metadata_keys` 两套排除列表需要手工保持同步。
- **实测分块量级对照**：kms 39×~4647 字符 vs llamaIndex 逐页 81×~2239 字符 / 整篇 50×~4380 字符。

### 4.3 检索通道与融合（含公式）

**kms（`src/search.ts`）**

1. FTS5 BM25：`bm25(chunks_fts)`，`buildFtsQuery()` 把整句加引号作为 phrase branch，并把每个 ≥3 字符的词也作为独立 branch，**全部 OR**；<3 字符短词被丢弃（trigram 无法匹配）。
2. 向量通道：查询嵌入一次，SQL 预筛 id，然后暴力点积 `dot += q[i]*v[i]`（依赖嵌入已归一化）。
3. 加权 RRF（k=60）：

```
totalWeight = Σw;  max = totalWeight/(k+1)
item.raw += w/(k + hit.rank)
fusion = raw/max            // 单通道 rank-1 且 w=0.5 → fusion=0.5；双通道第一 → 1.0
```

4. 邻居修复：同章 `ord±1` 以 `top*0.6` 插入，弥补 6000 字符切分断点。
5. 重排 L1：cross-encoder/LLM listwise，或确定性复合分 `0.6·fusion + 0.3·keywordCoverage + 0.1·classPrior`（曾尝试的“代码形状意图先验”因 R@10 从 0.35 降到 0.30 被回滚）。
6. 重排 L2/MMR：`val = λ·score − (1−λ)·maxSim`，λ=0.7；MMR 决定保留谁，不决定顺序。
7. 单文档命中集按 `chapter_file → kindRank → ord` 恢复阅读顺序。
8. 可选 deterministic deep：vector seed → 标题/片段扩词（title×3、keywords×2、breadcrumb×1.5）→ 最多 3 条 follow-up → RRF 再融合（`seed 0.35 / expansion 0.65`）。

**llamaIndex**

- 默认只有向量通道：`VectorIndexRetriever` → `SimpleVectorStore.query()` → `get_top_k_embeddings()` cosine → 从 docstore 回填节点 → `NodeWithScore`。
- `BM25Retriever`（集成）基于 `bm25s` + PyStemmer，默认英文停用词与词干化，`token_pattern=r"(?u)\b\w\w+\b"`，k1=1.5/b=0.75 由 bm25s 决定且**不可通过 LlamaIndex 配置**；过滤用 0/1 weight mask。
- `QueryFusionRetriever`：默认模式是 `SIMPLE`（不是 RRF）！RRF 模式需显式设置 `FUSION_MODES.RECIPROCAL_RANK`，`k=60`、rank 从 0 开始、`retriever_weights` 在 RRF 模式下**被忽略**；它主要融合“多个查询改写”，不是 dense+sparse 双通道。
- Rerank：`SentenceTransformerRerank`（默认 cross-encoder/stsb-distilroberta-base，top_n=2）、`CohereRerank`、`LLMRerank`（batch 10，top_n=10）、`RankGPTRerank`、`SimilarityPostprocessor`、`MetadataReplacementPostProcessor`（与 hierarchical 配套）、`PrevNextNodePostprocessor` 等 27 种集成。
- 查询规划：`VectorIndexAutoRetriever`(LLM 推 filters/top_k)、HyDE、SubQuestion/MultiStep/Router QueryEngine、LLM deepsearch 类能力——kms 的确定性 deep 与之理念不同（无 LLM）。
- **核心没有 trigram、没有 FTS5**；`TEXT_MATCH` 只是元数据上的子串判断（`vector_stores/utils.py:138`）且无倒排索引。

### 4.4 过滤、API、鉴权

- kms：`filter-compile.ts` 白名单字段 `org/system/doc/chapter/class/kind/keywords/pages/region/effective`，操作 `=,!=,in,not_in` + 嵌套 AND/OR；`pages`/`keywords` 用 `json_each`。REST `/search`、`/v1/*`、`/deepsearch*`、MCP stdio、bearer token 作用域、固定窗口限流、非 loopback bind 强制 token。注意 `org`/`system` 的语义绑定 `doc LIKE 'v/%'` / `'%/v/%'`，对扁平 target 的语料会返回 0——这是真实部署中的坑。
- llamaIndex：`MetadataFilters` 支持 `EQ/GT/LT/NE/IN/ANY/ALL/TEXT_MATCH/CONTAINS/IS_EMPTY` + AND/OR/NOT；核心内存实现是**逐向量 Python 过滤**（`simple.py:279`），嵌套 `MetadataFilters` 直接抛错；每种向量库的翻译能力不同（Qdrant 对 CONTAINS/ANY/ALL 抛 NotImplementedError）。没有内建 REST/MCP/鉴权——需要自行包一层（kms 已具备）。

### 4.5 溯源与引用

- kms 命中自带 `doc + chapter_file + pages + text_hash + hitSentence`，另有 `/chapter`、`/doc-structure` 返回原文；deepsearch 有 citation verification（exact→normalized→fuzzy，数字 token 防篡改）。**但 pages 是章级范围**（实测：`[37,74]`），无法定位到具体页。
- llamaIndex `NodeWithScore` 保留完整 node metadata（含 page_label/source），`Response.metadata = {node_id: metadata}`、`Response.source_nodes`；`CitationQueryEngine` 生成 `[n]` 编号引用，但**引用编号是检索后重新切块时现造的**，且刻意删除了 node id 与字符偏移。默认 `get_formatted_sources` 打印的是 node id 而非文件/章节。要得到“§7.2.3 / p.47”级别的引用需要自定义 postprocessor + metadata_template。

---

## 5. IBM COBOL 手册实测

### 5.1 问题集设计

从子集 113 条 outline 中选取 18 个问题，覆盖五类：`section-title`（章节标题）、`exact-id`（特殊寄存器等精确标识符）、`short-code`（`01`/`77` 级别号）、`table/list`（常量、字面量）、跨页引用。gold page 取 outline 给出的起始物理页。问题示例：`JSON-CODE special register`(p47)、`SORT-RETURN`(p53)、`XML-NAMESPACE-PREFIX`(p62)、`Subscripting`(p100)。

### 5.2 结构管线实测结果（见 §3.2）

要点复述：`headingize` 113/113 替换成功；`split-chapters` 用 `--levels 1,2,3` 得 44 章，其中 `How to read the syntax diagrams` 精确对应 p21–23，`JSON-CODE` 所在章覆盖 p43–55。相比之下，llamaIndex 默认逐页切分不会识别任何章节标题，整篇输入则丢失页码。

### 5.3 检索实测结果

**A. 真实服务轮（本机 oMLX `Qwen3-Embedding-0.6B`，1024 维；主结论依据）**

| 系统 | 配置 | hit@5 | mrr@5 |
| --- | --- | --- | --- |
| llamaIndex | 逐页 Document + 真实向量通道 | **1.000** | 0.849 |
| llamaIndex | 同上 + BM25Retriever | 0.944 | **0.889** |
| llamaIndex | 同上 + 向量/BM25 RRF(60) 融合 | **1.000** | 0.880 |
| kms | 11 章 39 chunks + 真实双通道（FTS5 trigram + 向量，39/39 embedded） | **1.000** | 0.685 |

**B. 离线代理轮（无外部服务时的可复现基线；仅作对照）**

| 系统 | 配置 | hit@5 | mrr@5 |
| --- | --- | --- | --- |
| llamaIndex | 哈希 trigram 代理向量 | 0.833 | 0.648 |
| llamaIndex | 代理向量 + BM25 + RRF | 1.000 | 0.796 |
| llamaIndex | 300 token 小切片 + 融合 | 0.944 | 0.708 |
| llamaIndex | **整篇一个 Document**（默认 reader 常见用法） | 0.000* | 0.000* |
| kms | 11 章 39 chunks，FTS5-only | 0.944 | 0.704 |
| kms | 44 章（真实 split-chapters 输出）63 chunks，FTS5-only | 1.000 | 0.522 |

\* 该配置的节点没有 `page_number` 元数据，页级命中不可评估；**这不表示检索失败**，而是说明默认“整篇喂入”会完全丢失可验证的页码溯源。

**逐问题对照摘要（top-1 命中位置）：**

| 问题 | gold | llamaIndex 融合 top-1 页 | kms 11章 top-1 页范围 | kms 44章 top-1 页范围 |
| --- | --- | --- | --- | --- |
| JSON-CODE special register | 47 | 44 | [37,74] | [43,55] |
| RETURN-CODE special register | 50 | 50 | [37,74] | [40,40] |
| SHIFT-OUT and SHIFT-IN | 51 | 24 | [25,26] | [24,24] |
| SORT-RETURN | 53 | 53 | [37,74] | [43,55] |
| XML-NAMESPACE-PREFIX | 62 | 62 | [37,74] | [43,55] |
| PICTURE character-strings | 74 | 74 | [37,74] | [37,37] |
| Level-numbers (01 and 77) | 83 | 83 | [25,26] | [23,23] |
| Subscripting | 100 | 100 | [93,100] | [93,100] |

### 5.4 对结果的解读

1. **精确标识符**：两套系统对 `JSON-CODE`、`SORT-RETURN`、`XML-NAMESPACE-PREFIX` 这类 ≥3 字符的连字符标识符都能在 top-5 找到；kms 的 trigram 对子串天然友好，llamaIndex BM25 依赖 `\b\w\w+\b` 切词，连字符会被拆开但词仍存在。真正的短板是 **2 字符以下代码**（COBOL 级别号 `01`/`77`、错误码 `05`）：kms 的 `buildFtsQuery()` 会丢弃 <3 字符词，只能靠整句 phrase 或向量；llamaIndex BM25 的 token_pattern 也要求 ≥2 字符。本实验中 `Level-numbers (01 and 77)` 两系统 top-1 都没有落在 p83，说明短代码是共同弱点。
2. **切分粒度与排序的反向关系**：kms 从 11 章变 44 章后 hit@5 从 0.944 升到 1.000，但 MRR 从 0.704 掉到 0.522。原因是小章节让更多“碰巧包含某个词”的段落进入候选，而 OR 语义 + 弱重排（本实验 `rerank.adapter: none`）把它们排到了前面。这解释了 kms 默认把 `domain.structure` / `domain.tables` / glossary 等增强关掉并依赖 cross-encoder rerank 的必要性。
3. **溯源粒度是本实验最大的可观测差异**：llamaIndex 能给出确切页码（尽管 top-1 有时偏 1–2 页），kms 给出的是章范围（最坏 [37,74]，跨 38 页）。对“请给出规范第 47 页的原文”这类问题，llamaIndex 的页级元数据更直接；kms 需要 `/chapter` 返回整章再人工定位。
4. **融合的收益取决于通道质量（两轮对比给出直接证据）**：离线代理轮中 llamaIndex 混合(1.000/0.796)在 MRR 上低于纯 BM25(0.944/0.889)，因为哈希代理向量把 `DBCS notation` 错配到 p66、`SHIFT-OUT` 错配到 p24；换成真实 `Qwen3-Embedding-0.6B` 后，向量单通道跃升到 1.000/0.849、融合到 1.000/0.880，已非常接近 BM25。**代理轮的弱势是代理模型问题，不是 llamaIndex 框架问题。** kms 用 `weights{text:0.5, vector:0.5}` 等权融合，其应对是启动 probe + model/dim pinning + cross-encoder rerank；本实验 `rerank.adapter: none`，因此真实双通道的 MRR(0.685) 仍低于纯文本轮(0.704)——说明**重排是 kms 双通道潜力兑现的必要环节**。
5. **结构阶段的价值**：kms 的 headingize 在 113 条书签上零失配，说明“outline 权威 + 页锚点 + 就地替换”对规范类手册非常可靠；而 llamaIndex 默认路径完全不用 outline，把这份免费的高质量结构信号浪费掉了。这是最值得 llamaIndex 侧借鉴的一点。

### 5.5 真实 MinerU / StartLux / oMLX 端到端验证

**MinerU 转换**：用真实 MinerU 4.0.12（`MINERU_HOME=/Volumes/data/kms-shared/mineru-home`，`managed` 档）解析子集 81 页，输出写到外置盘公共目录 `/Volumes/data/kms-shared/mineru-output/cobol65-p20-100-full`（188,127 字符）。对比 PyMuPDF 直抽的 181,322 字符：MinerU 把目录页整理成 markdown 列表并给出 `<!-- page N of 81 -->` 结构标记，kms S2 再把每页包成 `<a id="pdf-page-N"></a>` 锚点；两者体量接近，但 MinerU 额外识别出 **11 个图像/locator 引用**（PyMuPDF 路径完全没有），这正是 kms S4 视觉分类的输入。

**kms 真实摄取管线**（`node cli.mjs --until S5`，COBOL 子集 PDF，真实三个本地服务）：

```
S0  structure source routed to toc-regex (outline empty)  # 子集 PDF 丢了原书书签
S0  crosscheck ok: outline 0 vs toc-text 17; outline.yaml 0 entries
S1  StartLux: class A (conf 0.83), genre ops-manual (0.57) — settled by startlux-decision (local)
S2  MinerU: 81 pages, 11 image ref(s), 31s（25/50/75 页进度日志）
S3  stripped 0 mineru heading line(s), demoted 259 unmatched to body text (B-11)
S3  naming: all chapter titles are ASCII — no AI naming needed
S4  11 image reference(s) → oMLX vision 分类（img-001: diagram, conf 0.90 → kept）
```

关键观察：

1. **子集 PDF 没有原书 outline**，S0 因此走 `toc-regex` 且只识别到 0 条有效条目（因为目录页里的页码指向 924 页原书）。这反证了 §3.2 的发现：**结构质量高度依赖输入 PDF 是否带书签**；对原始 6.5 PDF（674 条书签）headingize 能 113/113 命中，对抽取子集则退化为无结构。
2. S1 用真实 StartLux 判别模型完成分类与 genre 判定（0.83 / 0.57 置信度），证实 exit-2 仲裁链的前置条件在本机是真实可用的。
3. S2 的 11 个图像引用、S4 的视觉分类都真实发生；而 llamaIndex 默认 PDF reader 对同一份 PDF 不会产生任何图像节点。
4. S3 的 `demoted 259 unmatched` 说明 MinerU 自带标题在 COBOL 手册里与 0 条 outline 无法匹配，全部降级为正文——这是 B-11 “demote, not drop” 保护生效的结果；若换成带书签的原书，这 259 行应由 outline 就地升级为标题。
5. **S5 五个章节摘要全部标记 `summarized (truncated)`**，且文档摘要也走完 3 次结构门——这实证了 §3.4 提到的“大章节尾部被截断”风险：COBOL 这类手册中靠后的字段表/语法规则可能不会进入摘要元数据，虽然 `truncated: true` 是诚实的。
6. **端到端结果**：`COMPLETE (288s)`，S0–S5 全 done，工作目录在 `/Volumes/data/kms-shared/kms-ingest-test/cobol65-p20-100`（`--target` 只改 id，目录名取输入 stem）。但**检索 handoff 失败**：`index.ts --target cobol65-p20-100-real` 在默认 corpus `analyzed/` 中找不到该文档，退出 1，被 `on-failure: warn` 吞掉。这是一个真实集成缺口：**当 `--output` 指向非默认工作目录、或 `--target` 与目录 stem 不一致时，摄取完成并不会自动进入索引**，需要显式用同一 corpus root 重跑索引。这也是本报告所有索引实验都显式构造/指定 corpus 路径的原因。

### 5.6 内容级评估：召回的文本到底能不能用于分析（对前述指标结论的修正）

**先承认前述评估的缺陷。** §5.3 的 `hit@5` / `mrr@5` 只检查“gold 页是否出现在命中页范围里”，它**完全不检查召回的文本是否包含答案本身**。对“召回后用于分析”这个目标，该指标会产生误导性结论。下面改用两类内容级判据：

1. **答案锚点覆盖率**：从手册正文逐字摘出定义句（如 `01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0`），检查它们是否出现在召回上下文中。
2. **真实 LLM 下游问答**：把召回文本喂给本机 `Jundot--Qwen3.8-27B-oQ4e-mtp`，要求只依据上下文作答，检查答案是否包含关键事实。

**A. 答案锚点覆盖（10 个问题）**

| 上下文粒度 | 完整答案覆盖率 |
| --- | --- |
| kms top-1 子块（~5.6k 字符） | **0.20** |
| kms top-3 子块（~17k 字符） | 0.70 |
| llamaIndex top-1 页节点（~2.2k 字符） | 0.70 |
| llamaIndex top-3 页节点（~6.7k 字符） | **1.00** |

逐问题中，`JSON-CODE`、`Figurative constants`、`RETURN-CODE`、`SORT-RETURN`、`Character encoding units` 在 kms top-1 中**都不含定义句**，但 top-3 就能补齐；`XML-NAMESPACE-PREFIX`、`Rules for separators`、`Level-numbers (01 and 77)` 即使在 kms top-3 仍不完整——它们落在其他章，说明章级召回本身也有漏检。

**B. 真实 LLM 下游问答（只依据给定上下文）**

| 问题 | kms top-1（5.6k） | kms top-3（16.7k） | 整章（103.7k） |
| --- | --- | --- | --- |
| JSON-CODE 含义与隐式定义 | `NOT IN CONTEXT` (0/2) | 正确 (2/2) | 正确 (2/2) |
| Figurative constants / HIGH-VALUE | `NOT IN CONTEXT` (0/2) | 正确 (2/2) | 正确 (2/2) |
| Level-numbers 01/77 所在区域 | `NOT IN CONTEXT` (0/2) | `NOT IN CONTEXT` (0/2) | 部分正确 (1/2) |

**这暴露了指标假象**：§5.3 中 `JSON-CODE` 在 kms 的“rank=1”只是**章级页范围 [37,74] 碰巧包含 p47**，而真实 top-1 子块是“特殊寄存器清单”，并不含定义；LLM 正确回答 `NOT IN CONTEXT`。所以**“命中页码”不等于“拿到可分析的答案”**。

**C. 关于“38 页 / 20k”的澄清**

实测：p37–74 这 38 页是 **102,569 字符 ≈ 25.6k tokens**（不是 20k 以内；它是 Chapter 3 完整一章）。但本机 oMLX 上下文窗口是 262,144 tokens，因此整章 103.7k 字符可以一次性喂入——上表“整章”列证明 LLM 能完整理解并正确作答。问题不在“章太大”，而在**把一章切成 20 个 ~5.5k 字符子块后只返回其中一块**。对“召回后分析”的用例，正确的召回单元应是**完整章节 / 父节点**：

- kms 已有 `/chapter` 端点可返回整章 Markdown；检索 API 默认只返回 6k 子块 + 320 字符片段。
- llamaIndex 的对应机制是 `AutoMergingRetriever`（子块覆盖阈值 >0.5 时回退父节点）与 `MetadataReplacementPostProcessor`（用父节点内容替换节点文本）——这正好补上其内容级优势（top-3 页节点已达 1.00）。

**结论修正**：以“可支撑分析”为准，llamaIndex 的页节点粒度 + top-3 上下文最稳（100% 答案锚点覆盖）；kms 的子块粒度在 top-1 严重不足（20%），必须靠邻居修复/整章回退才能可用。§5.3 的 MRR 排序不应被解读为“检索质量高低”，它衡量的是页范围归因；真正的差距在**返回上下文的粒度与完整性**。

### 5.7 复核：真实 AI 元数据 + 真实 `/search` 载荷（对 §5.6 的再次修正）

§5.6 的两个口径都不够准确，必须再修正：

1. 我此前测的是**从 SQLite 直接取出的完整子块文本**，但 `/search` 实际返回的并非完整文本，而是 `text_snippet: hitSentence(it.text, terms)`——**仅命中的 320 字符窗口**（`src/search.ts:229-245`）+ `summary_snippet` 240 字符。也就是说 agent 实际拿到的上下文比我测的更少。
2. 我此前的 11 章工作目录是**手工合成的假 summary/keywords**；真实摄取管线（S5）会生成高质量 AI 摘要与关键词。为公平，我用真实工作目录 `/Volumes/data/kms-shared/kms-ingest-test/cobol65-p20-100`（5 章、34 chunks、34/34 向量）重建索引并复核。

**复核结果（10 个问题，完整答案锚点覆盖率）：**

| 评估对象 | top-1 | top-3 |
| --- | --- | --- |
| `/search` 实际返回的 snippet（默认） | **0.10** | **0.30** |
| SQLite 中的完整子块文本（默认） | 0.30 | 0.80 |
| `/search` snippet + `deep=true`（邻居修复） | — | 0.20 |
| 完整子块文本 + `deep=true` | — | 0.80 |

对照 §5.6 的合成工作目录（完整文本 top-1=0.20 / top-3=0.70）：**真实 AI 元数据确实把完整文本的覆盖率从 0.70 提升到 0.80**——外部 AI 补充元数据是有价值的，我此前的实验低估了 kms。但**瓶颈不在元数据，而在 API 载荷**：真实 snippet 的覆盖率只有 0.10/0.30，且 `deep=true` 只把完整文本维持在 0.80、对 snippet 几乎无帮助（0.20）。

**所以 kms 的真实问题不是“切分单元太小”这一句话能概括的，而是三件事叠加：**

1. **`/search` 只回传 320 字符句子窗口**，不回传完整子块或整章文本；下游 LLM 拿不到答案所在段落。这是最主要的问题。
2. **邻居修复默认关闭**（`search.deep.enabled: false`），且即使打开也只把兄弟块加入候选并重排，**仍只回传 snippet**。
3. **切分实现与“理想设计”有差距**（见下节 5.8），但**不是效果差的主因**——真实 AI 元数据下完整子块 top-3 已达 0.80。

---

### 5.8 关于“章节边界 / 重叠 / 句子边界 / 章节标题 / AI 元数据”的逐条核实

| 期望 | kms 实际实现 | 结论 |
| --- | --- | --- |
| 按章节边界切分 | `chunkDoc()` 以章为父 chunk，只在章 >6000 字符时子切分 | ✅ 实现 |
| 过长章节重叠切分 | `overlapRatio: 0.1`（10%）**只在最后一步硬切分时生效**；按 `\n## `/`\n\n`/`\n` 分隔符切出的块**不加 overlap**（`src/chunk.ts:120-155`） | ⚠️ 部分实现 |
| 确保按语句边界切分 | `SEPARATORS = ['\n## ', '\n\n', '\n']`，最后按字符硬切；**没有句子分词器** | ❌ 未实现 |
| 保留章节标题 | `title`、`breadcrumb:[ch.title]`、`source.pages`、`summary`、`keywords` 全部随块继承 | ✅ 实现 |
| 外部 AI 补充元数据 | S5 生成章级 summary/keywords，`ai-status`，FTS5 索引 `text,title,summary`，向量输入 `title+breadcrumb+summary+text[:2000]` | ✅ 实现，且实测把完整文本 top-3 从 0.70 提升到 0.80 |

**设计文档核查**：`docs/architecture/knowledge-query.md` 是“平台化”目标设计（library registry / StorageProvider / 可插拔 channel），只写“indexing options (chunk size, overlap, tokenizer…)”，**没有一段阐述上述切分哲学**；`docs/architecture/ingest-pipeline.md` 描述 S0–S6 阶段但不讲 chunk 策略；仓库中唯一写“preserving sentence boundaries”的是 `docs/references/sag-family.md`，那是**另一个系统（SAG）**的参考笔记，不是 kms 的契约。因此您描述的这套思想在 kms 里**只部分落地，且没有形成 owner 文档**——这本身就是一个可记录的治理缺口。

**对“怎么可能比 llamaIndex 差”的回答**：在“完整文本”口径下，真实 AI 元数据的 kms（top-3 完整子块 0.80）并不比 llamaIndex 页节点 top-3（1.00）差很多，且 kms 在结构恢复、治理上明显更强。差距主要来自**返回载荷只给 320 字符 snippet**，以及**没有句子边界切分/默认邻居修复**；这些是接口与实现层的可修问题，不是架构思想错误。我此前用假元数据和完整文本做的对比，既不公平也不准确，已在 §5.6–5.8 逐级更正。

---

## 6. 面向 IBM COBOL 规范手册的能力矩阵

| 能力 | kms | llamaIndex 默认 | llamaIndex 加强组装 |
| --- | --- | --- | --- |
| 章节/标题结构 | ★★★ outline 权威，实测 113/113 | ☆ 无（逐页纯文本） | ★★ MarkdownNodeParser / HierarchicalNodeParser（需自行转换） |
| 页级溯源 | ★★ 章级范围（可扩到页锚点） | ★★★ page_label/source | ★★★ 统一 page 元数据 |
| ≥3 字符精确代码 | ★★★ trigram 子串 | ★★ 余弦弱 / BM25 可 | ★★★ BM25 + rerank |
| ≤2 字符代码 | ★ 共同短板 | ★ 共同短板 | ★★ 需 metadata filter 或自定义 tokenizer |
| 表格/字段表 | ★★ MinerU 保留 + S4 图像型转写 | ☆ 线性文本 | ★★★ LlamaParse JSON / MarkdownElementNodeParser + LLM 摘要 |
| 语法图/代码清单 | ★★ 图像分类 + 保留原图 | ☆ flatten | ★ 无 COBOL grammar 保证 |
| 跨章节引用 | ☆ 不抽取 | ☆ 不抽取 | ★★ 需知识图谱/自定义 IndexNode |
| 可恢复/幂等 | ★★★ 三层检查点 + state.yaml | ★ 批级缓存 + 哈希去重，有陷阱 | ★★ 需自建 stable id + 持久化 docstore/cache |
| 人在回路/审计 | ★★★ exit2 + decisions/workitems + acceptance | ☆ | ☆ |
| 检索治理 | ★★★ RRF+rerank+MMR+deep+鉴权限流 | ★ 余弦 top-2 | ★★★ 需组合多种集成 |
| 部署复杂度 | 高（MinerU + 两个 LLM 端点） | 低（几行代码） | 高（外部服务 + 自建治理） |

---

## 7. 差距与改进建议（按优先级）

### 对 nop-app-kms

1. **首要问题是 `/search` 的返回载荷，不是切分或元数据**：实测真实 AI 元数据下完整子块 top-3 已达 80%，但 `/search` 实际只回 320 字符 `text_snippet`，完整答案覆盖率骤降到 top-1 10% / top-3 30%。建议 `/search` 默认返回命中块的**完整 text**（或 `context` 字段附带整章 Markdown / `parent_ref`），走“子块定位 → 整章回退”两阶段；同时把 `pages` 由页锚点精确计算。仅优化 MRR 或继续堆元数据都不解决此问题。
2. **补齐句子边界与重叠**：`splitLongText` 的 `SEPARATORS` 只有 `\n## `/`\n\n`/`\n`，`overlapRatio` 只在最后硬切时生效；应改成分句切分（标点/NLTK 等价物）并把 10% overlap 应用到所有分隔符切分，避免定义句被切成两半。这也应写进 owner 文档（当前 `docs/architecture/knowledge-query.md` 只是平台目标设计，没有切分契约）。
3. **为 <3 字符标识符补通道**：在 FTS 之外增加一根“归一化 token 精确匹配”列（如 `code_tokens` JSON + `json_each` 等值查询），专门服务 COBOL 级别号/错误码；或对短查询关闭 <3 字符过滤并改用整句 phrase 加权。
4. **让细切分可用**：提供 `--levels 1,2,3` 的自动档（按 outline 深度分布自适应），并在细切分时强制启用 cross-encoder rerank——本实验显示细切分 + 无重排会让 MRR 掉到 0.522。
5. **表格语义化**：把 MinerU 表格的 HTML 表头写进 sidecar `keywords`，并在 `chunks` 增加 `header_hints` 字段；当前 CSV 合成块用 `c0/c1` 位置标签，列名字段只在 keywords 里。
6. **填充漂移文档**：`flow-overview.md`/`mvp.md` 是空模板，`chapter-naming-design.md`、`analyzed-acceptance-prompt.md` 被代码引用但不存在；README 与 owner doc 在 `conversion/full.md` 路径和图像类别数（6 vs 7）上不一致。
7. **`engine-route` 要么生效要么删除**：目前 S1 记录 `mineru`/`legacy-pipeline` 但 S2 永远走 MinerU，属于“配置验证但不消费”的噪音。
8. **embed_cache 无 GC**：`dropDoc` 不清理 `embed_cache`，反复重摄取大手册会膨胀；补上按 hash 引用计数的清理。
9. **修正本机工具路径漂移**：`docs/guides/local-model-deployment.md` 原来写 MinerU venv 在 `tools/ingest-pipeline/vendor/mineru-venv/`，实际在 `/Volumes/data/workspace/card-knowledge-base/_tmp/mineru-venv/bin/mineru`。本次已新增 `docs/context/public-tool-locations.md` 并修正该指南；建议把 `MINERU_HOME=/Volumes/data/kms-shared/mineru-home` 写入验证命令基线，保证解析产物始终落在外置盘公共位置。
10. **修复检索 handoff 的 corpus/target 假设**：实测中 `--output /Volumes/data/kms-shared/kms-ingest-test` + `--target cobol65-p20-100-real` 会导致 pipeline 末尾的 `index.ts --target` 在默认 `analyzed/` 里找不到文档（退出 1，被 warn 吞掉）。应让 handoff 显式继承本次的 `--output`/`--corpus` 与**工作目录名**（而非 `--target` id），或在失败时以 exit 3/显式 workitem 告知，而不是静默 warn。

### 对 llamaIndex

1. **让 PDF reader 消费 outline**：把 `doc.get_toc()`（或 PdfReader.outline）转成 `Document.metadata["outline"]`，并提供一个 `OutlineHeadingNodeParser`，把标题写进 `header_path`/relationships——这是本次实测中 kms 明显领先的能力。
2. **统一页码元数据键**：`page_label`/`source`/`page` 三套并存，建议统一为 `page_number`(int) + `page_label`(str)。
3. **默认 top_k 与混合**：`DEFAULT_SIMILARITY_TOP_K=2` 对规范手册问答过小；建议提供开箱即用的 `HybridRetriever`（向量 + BM25 + RRF + rerank），而不是让用户从 `QueryFusionRetriever`（默认 SIMPLE 模式）自己拼。
4. **修复幂等陷阱**：doc hash 应在变换后计算或同时记录 splitter/embed 配置指纹；`filename_as_id` 默认或强制 stable id；vector add 与 docstore 写入事务化或提供恢复工具。
5. **BM25 代码友好化**：开放 k1/b、允许关闭词干化与停用词、允许 1 字符 token（对 COBOL 级别号至关重要）。
6. **谨慎使用 LlamaParse 路径**：本仓库的集成已废弃且实现在外部包；表格 LLM 摘要按表调用、无独立缓存，对数百表的手册成本高。

---

## 8. 接口设计决策：Java 兼容的 `/r/ + selection` 契约

本次分析同时完善了 kms 的设计文档，为后续 Java 重实现固定线协议：

- 规范落在 `docs/architecture/api-response-conventions.md`：单一 canonical 操作面 `/r/{BizObj}__{method}`，`ApiResponse` 信封（成功 `status=0` + `data`，失败非零 `status` + `code`/`msg`），请求体平铺不包 `data`；`@selection` 支持 `field{sub}` 嵌套投影，未知字段硬失败 `KQ_INVALID_SELECTION`。
- `docs/architecture/knowledge-query.md` 的 Surfaces 段与 `docs/requirements/knowledge-query-platform.md` 同步：现有 `/search`、`/v1/*`、MCP 均为 canonical 操作的兼容适配器；`SearchHitBean` 的可选结构属性包含 `text`（完整子块）、`chapterText`（完整章 Markdown）、`summary`/`keywords`、`pageNumbers`、`neighbors`、图像引用、typed graph、evidence 与 debug；**下游分析请求通过 `@selection` 显式取 `text`/`chapterText`，snippet-only 客户端保持旧载荷**。
- 错误码完全按 nop 约定：`nop.err.[模块].[子域].[错误]`（如 `nop.err.kq.search.invalid-selection`），英文消息，`status=0/-1`，Java 侧为 `ErrorCode` + `NopException(...).param(...)`。Console 的 AJAX **只在 `web/src/api.js` 一处封装**：`jfetch` 保持所有组件调用点不变，`rpc` 是 canonical 入口，`unwrap()` 同时兼容新旧信封并抛 `KqsError`；Java 切换只需 `RPC_MODE=canonical`，无需逐处修改。
- 这直接回应 §5.7 发现的问题：kms 的短板是 `/search` 只回 320 字符 snippet，而不是索引或元数据；把完整上下文做成可选结构属性后，Java 与 TypeScript 实现共用同一契约，不需要为分析场景新增平行端点。

## 9. 结论

两套系统并不处于同一抽象层：llamaIndex 是可插拔的 RAG 组件生态，kms 是围绕“PDF → 可审计工作目录 → 检索服务”的专用产品。

- 若目标是**快速搭一个能问答的原型**、并且愿意外接 LlamaParse/向量库/rerank 服务，llamaIndex 的组合自由度无可替代；但其默认 PDF 路径对规范手册是“逐页纯文本 + 余弦 top-2”，结构、表格、短代码、幂等性都需要额外工程。
- 若目标是**长期维护一批大型规范手册**，要求结构可审计、失败可恢复、精确代码可查、检索服务自带治理，kms 的设计明显更贴合；其代价是部署重（MinerU + LLM 端点）、默认溯源偏粗、短代码与表格单元格检索仍是短板。
- 本次 COBOL 6.5 LR p20–100 的实测把差异量化了：kms 的结构阶段几乎完美利用了 PDF 书签（113/113）。但**页码级指标（hit@5/MRR）不是最终判据**；按真实 AI 元数据工作目录 + `/search` 实际载荷评估，kms 只回 320 字符 snippet，完整答案覆盖率 top-1 仅 10%、top-3 30%；直接取完整子块文本则 30%/80%，llamaIndex 页节点 top-3 达 100%。**瓶颈是 API 返回载荷，不是章大小、不是 AI 元数据不足**（元数据已把完整文本 top-3 从 70% 提升到 80%）。
- **最优解是两者互补**：用 kms 的 outline 驱动结构恢复 + 可恢复工作目录 + 治理，配合 llamaIndex 式页级元数据、BM25/trigram 双通道、以及**面向分析的整章/父节点回退**（kms 的 `/chapter` 或 llamaIndex 的 `AutoMergingRetriever`）；同时修正 `/search` 只回 snippet 的接口问题、补齐句子边界与重叠切分。不要把“命中页范围”当作检索质量，应以“下游 LLM 能否从上下文得出正确答案”为验收标准。

---

## 10. 实现落地后的重新对比

按 §8 的设计文档，**已在本机完成实现**，不是只写文档：

- `tools/knowledge-query/src/http.ts`：新增 canonical `/r/{operationName}` 操作面（`search` / `readChapter` / `stats` / `graphNeighbors` / `graphPath` / `domain` / `deepsearch` / `reindex`），统一 `ApiResponse` 信封、`@selection` 投影（未知字段硬失败 `nop.err.kq.search.invalid-selection`），以及错误码到 HTTP 状态的映射。
- `SearchHitBean` 的可选结构属性真实产出：`text`（完整子块）、`chapterText`（整章 Markdown）、`pageNumbers`（页锚点精确页号）、`summary`/`keywords`、`neighbors`、`source` 等；修复了 `--target` 与工作目录名不一致时 `chapterText` 取不到的问题（按 `state.yaml.target` 解析权威工作目录）。
- `web/src/api.js` 单点 AJAX 封装；`tests/rpc.test.ts` 4 个契约测试；回归 `http/v1/search` 39 个测试通过，`tsc --noEmit` 通过。**legacy `/search` 保持字节兼容**（无 `ApiResponse` 信封、仍只回 snippet）。

**重新对比（同一 18 问/10 答案锚点子集，COBOL 6.5 LR p20–100）：**

| 上下文粒度 | 完整答案覆盖率 |
| --- | --- |
| 旧 kms `/search` snippet（top-1 / top-3） | 0.10 / 0.30 |
| kms canonical `text`（top-1 / top-3） | 0.50 / **1.00** |
| kms canonical `chapterText`（top-1） | 0.80 |
| llamaIndex 页节点完整文本（top-3） | **1.00** |

（kms 侧为原书 outline 的 11 章结构 + 真实 oMLX 生成的 S5 摘要/关键词 + 真实 1024 维嵌入，39/39 向量。）

真实 LLM 下游验证（只依据给定上下文作答）：`JSON-CODE`、`Figurative constants` 使用 canonical `text` 或 `chapterText` 均 **2/2 关键事实正确**，不再出现此前的 `NOT IN CONTEXT`。页号也从章级范围进步到精确页（如 `JSON-CODE` 命中 `[48,49]`，gold 47）。

**结论更新**：此前“llamaIndex 更适合分析”的结论是**接口与实现缺陷造成的假象**，不是架构思想差距。设计文档落地后，kms 在“召回后可用于分析”这一指标上与 llamaIndex 持平（top-3 文本 100% 答案覆盖），并保留其结构恢复（113/113 书签）、页锚点、可恢复工作目录、治理与鉴权优势。剩余差距仅在页级归因精度（llamaIndex 仍是精确页元数据，kms 需在请求中取 `pageNumbers`）与默认视图（kms 默认仍是 snippet，需 `@selection` 显式取完整内容）。

### 10.1 为什么 top-2 不是 100%：排序后处理的两个真实 bug

用户追问“有 embedding + BM25 为什么 top-2 不是 100%”。逐条打开 `debug.channels` 后，发现**不是双通道失效，而是结果后处理覆盖了相关性排序**：

| 现象 | 根因（`src/search.ts`） | 修复 |
| --- | --- | --- |
| `XML-NAMESPACE-PREFIX` 定义块分数 0.600 却排第 5 | 单文档命中后按 `chapter_file` 字典序重排，跨章相关性顺序被抹掉 | 只在同章内保留 kind 顺序，跨章按 rerank/fusion 排序 |
| `RETURN-CODE` 定义块 text 通道 **rank 1 / BM25 raw 12.26** 却排第 3 | 同章内又按 `ord` 重排，把后出现的定义压到前面 incidental 提及之后 | 同章内也按相关性排序，不再按 `ord` |

修复前后实测（10 问，canonical 双通道、真实嵌入）：

| 模式 | hit@1 | hit@2 | hit@3 |
| --- | --- | --- | --- |
| 修复前 dual | 0.20 | 0.60 | 0.70 |
| 修 chapter_file 后 dual | 0.40 | 0.70 | 0.80 |
| 两处都修后 dual | **0.90** | **0.90** | 0.90 |
| 两处都修 + `rerank:false` | **1.00** | **1.00** | 1.00 |
| 两处都修 + 仅文本通道 | 0.90 | 0.90 | 0.90（`Level-numbers` 完全漏检） |
| 两处都修 + 仅向量通道 | 0.60 | 0.70 | 0.90（`Level-numbers` 完全漏检） |

**结论**：embedding + BM25 双通道本身足够——`rerank:false` 时 top-1/top-2 均 **100%**。剩下 10% 是**复合重排的特征缺陷**：`keywordCoverage`（`search.ts:105-111`）只看 `title + keywords`，而 kms 的 `breadcrumb` 只有章标题、没有小节标题；`Level-numbers (01 and 77)` 的定义位于 Chapter 6 内的小节，章级关键词不含该短语，重排把它从第 1 压到第 5。正确修法是在摄取阶段把小节标题写入 chunk metadata（heading path），而不是继续调融合权重。这也再次印证 §3 的结构元数据差距比“召回通道数量”更关键。

---

### 10.2 `KnowledgeQueryApi__synthesize` 实现

按“只需 3 种实用模式”的结论，已在 `src/http.ts` 增加 canonical synthesize 操作（通过 `@selection` 投影）：

- `mode=compact`（默认）：复用 `synthesizeMessages` 一次性把全部证据打包给 LLM；1 次调用
- `mode=refine`：逐块修订已有答案，最多 6 个证据；调用数 = 证据数
- `mode=tree`：先逐块摘要（最多 8 个），再对摘要合成；调用数 = 证据数 + 1
- `source=text|chapterText` 决定喂入完整子块还是整章；`limit` 控制证据数
- 模型返回的 `{"answer","citations"}` JSON 信封自动解包为纯 `answer` 字符串；`[n]` 引用若指向未使用的证据进入 `unsupported[]`
- 无 LLM 时返回 `nop.err.kq.analysis.llm-unavailable`；`tests/rpc.test.ts` 新增参数校验/降级测试

本机 oMLX 实测（COBOL 6.5 LR）：compact 1 次调用正确给出 `01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0 [1]`；refine 2 次调用、tree 3 次调用分别正确回答 HIGH-VALUE 与 figurative constants；非法 mode 返回 nop 风格 400。

## 11. llamaIndex 功能全景对比（不止检索指标）

前面几节比的是“同一份 COBOL 手册的召回与分析效果”。这一节按**功能面**逐项对比两套系统，区分“kms 已有等价物”“kms 缺但可补”“kms 独有”。

### 11.1 功能覆盖矩阵

| 功能面 | llamaIndex 0.14.26 | nop-app-kms | 判定 |
| --- | --- | --- | --- |
| 文档加载 | `SimpleDirectoryReader` + `llama-index-integrations/readers/` 下 **149** 个 reader 包（PDF/Docx/Markdown/CSV/图片/音视频；另有 LlamaParse、docling、upstage、OCR 类） | 单一 MinerU CLI 转换器 + pdfjs 结构读取；页锚点统一 | kms 窄但一致；llamaIndex 广但需要自行选型 |
| 节点切分 | `SentenceSplitter`(1024 tok/200)、`TokenTextSplitter`、`MarkdownNodeParser`、`CodeSplitter`(tree-sitter)、`SemanticSplitter`、`HierarchicalNodeParser`(2048/512/128) | outline 驱动 headingize v2 + 唯一 `split-chapters.mjs`，章为父块、6000 字符/10% overlap 子块 | 各有侧重；kms 的结构保真更强，llamaIndex 的切分器种类更多 |
| AI 元数据抽取 | `TitleExtractor`/`KeywordExtractor`/`QuestionsAnsweredExtractor`/`SummaryExtractor`/`EntityExtractor` | S5 章级 summary/keywords（`ai-status`、`truncated`），S6 验收，decisions/workitems 留痕 | kms 少几类抽取（无 questions/entity），但治理留痕远强 |
| 索引类型 | VectorStoreIndex / ListIndex / TreeIndex / KeywordTableIndex / KnowledgeGraphIndex / PropertyGraphIndex；~72 向量库集成 | 单一 SQLite：FTS5 external-content(trigram) + 向量映射 + docstore/cache；可丢弃重建 | llamaIndex 生态远广；kms 单引擎但零运维 |
| 召回 | VectorIndexRetriever、`BM25Retriever`(bm25s)、KeywordTable、Tree、AutoMerging、Recursive、Router、QueryFusion(RRF)、HyDE、AutoRetriever | FTS5 + 向量双通道 RRF(60) + 邻居修复 + deterministic deep（伪相关反馈）+ LLM deepsearch（预算/引用校验） | llamaIndex 可组合性高；kms 的开箱检索链更完整、且有治理化深检索 |
| 重排 | 26 个 postprocessor 集成（其中 **22** 个命名 rerank：Cohere/flashrank/bge/Jina/Voyage/TEI/LLM 等）+ `SimilarityPostprocessor`/`MetadataReplacement`/`PrevNext` | cross-encoder / LLM listwise / 确定性复合分 + MMR(λ=0.7) | 数量上 llamaIndex 胜；kms 自带复合回退与降级诚实标记 |
| 查询引擎 | Retriever/Router/SubQuestion/MultiStep/Citation/Chat/Pandas/SQL/Graph/FLARE/Retry 等 | canonical `/r/` 8 个操作 + `/search`、`/v1/*`、MCP 5 工具 + console；deepsearch 含流式/作业 | llamaIndex 引擎种类多；kms 对外接口统一、面向 Java 迁移 |
| 响应合成 | Refine / Compact / TreeSummarize / Accumulate / NO_TEXT / CONTEXT_ONLY，流式 | `KnowledgeQueryApi__synthesize` 已实现 compact / refine / tree（§10.2）+ deepsearch 的 LLM 合成与引用验证（`unsupported[]`） | kms 已补 3 种实用模式；未实现流式拼装与 9 种全模式（deepsearch 有 SSE） |
| 评估 | `core/evaluation/`：LLM judge 有 AnswerRelevancy/ContextRelevancy/Correctness/Faithfulness/Guideline/Pairwise/Relevancy/MultiModal 两 judge；**无 `GeneratorEvaluator` 类**（走 `BaseEvaluator.evaluate_response`）；检索指标 **7** 个（hit_rate/mrr/precision/recall/ap/ndcg/cohere_rerank_relevancy，`evaluation/retrieval/metrics.py`）；`BatchEvalRunner`、BEIR/HotpotQA；`DatasetGenerator` 已废弃且替代 `RagDatasetGenerator` 不在仓库 | golden/legacy 基线、ablation/capacity 脚本、retrieval gate、quality-gate 测试；hit/mrr 等价 `RetrieverEvaluator`+HitRate/MRR | **kms 缺**：可插拔指标注册与 10 个 judge；只有固定基线回归。最值得移植的是纯函数检索指标注册 + 我们的 answer-anchor coverage 自定义指标 |
| 可观测性 | `llama-index-instrumentation`、callbacks/dispatcher、tracing 集成 | 结构化日志、`timings`、`degraded`、`rerankMode`、debug 字段、scenario 标注 | 各有：llamaIndex 偏框架级埋点，kms 偏请求级诚实状态 |
| Agent / Workflow | `core/workflow/**` 只是**外部包 `llama-index-workflows` 2.23.3 的 shim**（真实引擎不在本仓库）；agent 实现 `FunctionAgent`/`CodeActAgent`/`ReActAgent`/`AgentWorkflow`，67 个 tools 集成，HITL 用 `InputRequiredEvent`/`HumanResponseEvent` | 无内置 agent 框架；agent 通过 MCP/REST 作为外部消费者；kms 的 exit 2 + workitems + acceptance.yaml 是设计等价的人机门（但非事件驱动状态机） | **kms 缺**：进程内 agent/workflow（但 MCP 已覆盖主要外部消费用例） |
| 多模态 | `ImageNode`、`MediaResource`(image/audio/video)、多模态模型集成 | S4 视觉分类 + image-text chunk + 原图 `<details>` 保留 | llamaIndex 数据模型更通用；kms 面向 PDF 图像够用 |
| 过滤/权限 | MetadataFilters（核心逐向量扫描；各库翻译能力不一），无内建鉴权 | 白名单字段过滤 + bearer token scopes + 限流 + CORS + 非 loopback fail-closed | **kms 明显领先**：服务端治理开箱可用 |
| 治理/审计 | 无 checkpoint/resume、无工作项、无验收门 | `state.yaml` 唯一权威、页级检查点、S4 journal、exit 2 仲裁、acceptance.yaml | **kms 独有且领先** |
| Java 兼容 | Python 实现，wire contract 需自行固化 | canonical `/r/` + `ApiResponse` + `@selection` + nop 错误码，TS/Java 共用 | **kms 领先**：迁移路径已写入契约 |

### 11.2 kms 应补的功能（按性价比）

1. **响应合成模式**（已落地，见 §10.2）：canonical `KnowledgeQueryApi__synthesize` 提供 `compact/refine/tree`，复用 deepsearch 的引用校验；流式输出仍由 `/v1/deepsearch/stream` 承担，synthesize 目前一次性返回。
2. **评估框架**：把本报告的 18 问 + 答案锚点固化为 `tests/fixtures/queries.yaml` 风格的 golden QA，并提供 hit@k / answer-anchor coverage / citation-accuracy 指标，而不是只看 MRR。
3. **小节标题/heading path**：本次已把 heading 写入 breadcrumb 并重排使用；还应在摄取阶段保存完整 heading path（章→节→小节），供过滤与 MMR 使用。
4. **有限的 Agent/Workflow 适配**：MCP 工具已足够外部 agent 使用；若需进程内编排，可复用 langgraph（摄取端已引入依赖）。

### 11.3 llamaIndex 应借鉴 kms 的部分

1. PDF outline 作为结构真值（本次实测 113/113 命中），而非仅逐页纯文本。
2. 单引擎 FTS5 trigram + 向量 RRF（无需外部向量库即可精确匹配代码）。
3. 服务端鉴权/限流/审计与 checkpoint/resume——这是工具箱不会提供、但生产系统必需的治理层。
4. 语言中性 wire contract（`/r/` + `ApiResponse` + `@selection`），让实现语言可替换。

### 11.4 对 Java 重实现的边界

Java 版必须实现的功能集合 = canonical 8 操作 + DTO 可选结构属性 + nop 错误码 + 索引/工作目录格式 + MCP 工具映射；**不需要**照搬 llamaIndex 的 78 个向量库、22 个 rerank、agent/workflow 框架（其 workflow 引擎还在外部包）。反过来，响应合成（3 模式）与评估（7 检索指标）是 Java 版值得新增的能力，建议与 TS 版同步实现。具体取舍见 §11.6。

### 11.5 集成生态精确清点（修正此前口述数字）

`llama-index-integrations/` 共 **602** 个叶子集成包：LLM 101、readers 149、vector stores **78**、embeddings 63、tools 67、storage 50（chat 13/docstore 12/index-store 12/kvstore 13）、postprocessor 26（其中 22 个命名 rerank）、retrievers **14**、graph stores 7、callbacks 10、observability 1（OTel）、agent 2、memory 2、program 3、output parsers 2、extractors 2、voice agents 3、indices 9、node_parser 6 等。kms 的 SQLite 单引擎在功能上覆盖其中约 4 类（vector/keyword/docstore/kv），零运维。

### 11.6 移植决策表（仔细对比后的结论）

| 能力面 | kms 现状 | 最值得移植的 llamaIndex 思想 | 明确不要移植 |
| --- | --- | --- | --- |
| 评估 | 仅 hit/MRR + 固定基线 | 7 个纯检索指标注册 + `EvaluationResult` 式带 feedback/invalid 的判定 + 一个 faithfulness judge（本机 oMLX 可用） | BEIR/HotpotQA 下载器、多模态 judge |
| 可观测性 | 请求级 timings/degraded/debug 诚实字段 | 一个 OTel 兼容 span 桥（trace id 进 `ApiResponse.debug`），TS/Java 共用 trace id | 10 个厂商 callback 包 |
| Workflow/Agent | MCP + exit 2 人机门 | 基于 `state.yaml` 的事件驱动可恢复 HITL（workitem → 裁决 → resume） | 67 个 tools、CodeAct、2 套 agent 框架 |
| 知识图谱 | 手写 typed concept graph + breadcrumb/heading path | 在 S3/S5 提取 `SEE`/`REFER TO` 交叉引用成 sidecar 图，确定性导航 | LLM 三元组抽取、Cypher 生成、7 个图后端 |
| 合成/结构化输出 | deepsearch SSE + 引用验证 | 3 种合成模式（compact/refine/tree）+ 复用现有引用验证；结构化由 `@selection` 承担 | 9 种模式、PydanticProgram 多模式、多模态合成 |
| 多模态 | MinerU 图像分类 + image-text chunk | `MediaResource` 式 `{data,url,path,mimetype}` + 稳定 hash（Java 重写不绑可变路径） | 音视频模型、image retriever |
| 存储后端 | 单 SQLite 引擎 | `VectorStore`/`BaseEmbedding`/`BaseNodePostprocessor` 稳定 seam，便于 Java/TS 替换引擎 | 600+ provider 包 |
| 其他 | prompts、MCP、glossary 路由 | prompt 版本化/introspect（sidecar 记录 prompt id + hash） | Playground、ObjectIndex、chat engines |

补充核查结论：`core/workflow/**` 的实现在外部 `llama-index-workflows`，单看本仓库无法比较“workflow 引擎本体”；`DatasetGenerator` 已废弃且替代者缺失；`RelevanceEvaluator` 被 `__all__` 导出但未定义。这些都说明**按源码清点比按文档口径更可靠**。

---

## 12. 四项能力落地（切分 / Markdown / 指标 / 可观测性）

按用户要求，把此前识别的四个差距在本机实现并验证：

1. **句子边界切分**：`src/chunk.ts` 的 `SEPARATORS` 扩展为零宽正则句边界（英文 `.!?` 后接空白、CJK `。！？；;` 后直接接非空白），在章/段/行之后、词/字符硬切之前优先使用。零宽保证 `pieces.join('')` 与原文逐字节一致；`tests/chunk.test.ts` 新用例验证每个切块以句末标点结束且无字符丢失。
2. **Markdown 感知**：新增 `markdownSections()`，按 `#{1,6}` 标题栈切节并保存完整 heading path 到 `breadcrumb`（章根标题去重）；节内再用句子优先切分，跨节 `ord` 连续，邻居修复仍有效。无标题的章退化为原来的单节行为。测试验证 `['Chapter 6. Reference format','Level indicators or level-numbers (01 and 77)']`。
3. **指标框架**：新增 `src/metrics.ts`（纯函数、零依赖），实现 `hit_rate/mrr/precision/recall/ap/ndcg` 与 kms 独有的 `answer_anchor_coverage`；canonical `KnowledgeQueryApi__evaluate` 接受 `cases[{q,gold,anchors}]` 并返回逐例与聚合指标，通过 `@selection` 投影。`tests/metrics.test.ts` 6 项断言通过；本机实测两问聚合 `answer_anchor_coverage=1`。
4. **可观测性**：canonical RPC 生成 W3C 兼容 `traceId`/`spanId`/`traceparent`，在可选 `debug` DTO 与结构化日志中输出（start/done/500 三类日志带同一 trace id）；实测 `debug={traceId:...,spanId:...,traceparent:'00-...-01',operation:'KnowledgeQueryApi__search',durationMs:23}`。Java 重实现可用同一格式对齐 trace。

设计文档同步：`api-response-conventions.md`（evaluate 操作、debug 字段、指标注册）、`knowledge-query.md`（切分策略与可观测性）、`requirements/knowledge-query-platform.md`、`docs/analysis` 报告。验证：`tsc --noEmit` 通过，新增/相关测试全通过。

---

## 13. 用新机制重试的最终结果

用 §12 落地的句子切分 + Markdown 感知 + 指标框架 + trace 上下文，对同一 COBOL 6.5 LR p20–100 重新索引并跑 canonical `evaluate` / `synthesize`（10 个带 gold 页与答案锚点的问题）：

| 工作目录 | 切分机制 | chunks | 深层 breadcrumb | hit@5 | mrr@5 | recall@5 | answer-anchor coverage |
| --- | --- | --- | --- | --- | --- | --- | --- |
| 11 章（原书 outline，AI 摘要） | 句子边界 + 章内不分节 | 39 | 0 | 0.80 | 0.64 | 0.80 | **1.00** |
| 14 章（headingized，114 标题 + AI 摘要） | Markdown 标题分节 + 句子边界 | 119 | 105 | **1.00** | 0.62 | 1.00 | **1.00** |

- Markdown 感知把结构信号真正用起来了：105/119 个子块带完整标题路径，hit@5 从 0.80 升到 1.00；mrr 相近（0.64 vs 0.62），说明提升的是召回完整性而非排序。
- 两问聚合 `answer_anchor_coverage = 1.00`——答案定义句都在召回的完整上下文中；这是比页码命中更贴近“下游可用”的指标。
- `synthesize` 在 Markdown 索引上两问均 **1 次 LLM 调用**给出正确答案（`01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0 [1]`；figurative constants 的定义与 ZERO 例外），`unsupported=[]`。
- 每次 canonical 请求都带唯一 trace（如 `8971c64a...`、`dd689154...`），`debug` DTO 与日志一致，可用于 Java 实现对齐。
- 复测中发现并修了两个新问题：evaluate 的 recall/AP 因重复命中同一 gold 页而 >1（已按 distinct relevant hits 归一的 totalRelevant 修正）；本地模型思维泄漏进答案（已在 LLM 客户端统一 `chat_template_kwargs.enable_thinking=false`，并对解析失败加一次严格重试）。

结论：新机制下 kms 在这套 COBOL 手册上达到 **100% 页码命中 + 100% 答案锚点覆盖**，且合成答案无需多次修订；llamaIndex 的页节点 top-3 同样是 100% 答案覆盖，但 kms 额外具备结构治理、精确代码匹配、可恢复工作目录与 Java 兼容契约。

---

## 附录 A：关键产物清单

```
~/ai/llama_index/                                  # llamaIndex 0.14.26 源码
~/ai/kms-vs-llamaindex-eval/
  manuals/cobol-6.4-language-reference.pdf         # 906 页
  manuals/cobol-6.5-language-reference.pdf         # 924 页（主测）
  subset/cobol65-p20-100.pdf/.md/outline.json      # p20-100 子集
  subset/kms_chapters.json                         # 11 章清单
  kms-work/analyzed/cobol65-p20-100/               # 11 章合成工作目录
  kms-work/index-data/kb.sqlite                    # 39 chunks
  kms-work2/analyzed/cobol65-p20-100-levels123/    # 44 章（真实 split 输出）
  kms-work2/index-data/kb.sqlite                   # 63 chunks
  results/llamaindex_empirical.json                # llamaIndex 全量结果
  results/kms_empirical.json / kms_levels123_empirical.json
  results/structural-probe/                       # headingize + split 实际输出
  results/llamaindex_real_empirical.json           # 真实 oMLX 嵌入
  results/kms_real_empirical.json                 # kms 真实双通道
  extract_subset.py / build_kms_workdir.py / structural_probe.mjs
  build_kms_levels123.py / llamaindex_harness.py / kms_harness*.py
  llamaindex_harness_real.py / kms_harness_real.py / setup_public_tools.sh
/Volumes/data/kms-shared/                          # 外置盘公共工具/产物根目录
  mineru-home/                                    # MINERU_HOME（doclib.db / logs / config）
  mineru-output/cobol65-p20-100-full              # 真实 MinerU 解析产物（188 KB）
  kms-ingest-test/cobol65-p20-100/                # 真实 S0–S5 管线工作目录（--target 只改 id，目录名取输入文件 stem）
/Volumes/data2/llm-servers/bin/{omlx,startlux,llmctl}   # 服务控制脚本
/Volumes/data2/omlx-models/Qwen3-Embedding-0.6B/       # 真实嵌入模型
/Volumes/data2/llm-servers/.llm-token                  # 两个服务共用 token
```

完整公共工具位置清单（含 StartLux / llama.cpp / Flash-Next / oMLX 权重路径）已写入
`~/app/nop-app-kms/docs/context/public-tool-locations.md`。

## 附录 B：指标定义

- `hit@5`：gold 页是否出现在前 5 个命中里。llamaIndex 用节点 `page_number` 精确比较；kms 用章 `pages[start,end]` 区间包含判断（**两者严格度不同，不可直接等同**）。
- `mrr@5`：首个命中 gold 页的名次倒数均值；未命中记 0。
- 问题集 gold 页来自 PDF outline 的起始页，可能与内容实际分布相差 1 页（如 `JSON-CODE` 书签 p47，正文从 p44–47 展开），因此指标应作相对比较而非绝对质量分。

## 附录 C：未实测事项

以下仍未实测（只做源码分析）：S6 验收门（需外部 `acceptance.yaml` 三方比对）、低置信度仲裁/2-of-3 投票分支（本次 StartLux 置信度 0.83 未触发）、LLM rerank、deepsearch、typed graph、glossary 双语扩展、LlamaParse 表格抽取、生产向量库集成。以下**已实测**：MinerU 转换、StartLux 分类、S4 视觉分类、向量通道（真实 `Qwen3-Embedding-0.6B`）、真实 S0–S5 摄取管线。
