# KMS 代码级改进：对照 bisheng / MOVO / 图谱知识库后的落地与实测

Date: 2026-12-25
Scope: 在上一份 qwen4 迭代评测之后，继续做**代码级**对照研究与改进。只读研究了
`~/ai/bisheng`（用户说的 BESHENG）、`~/ai/movo`、`~/ai/SAG-Wiki`、`~/ai/sage-wiki`、
`~/ai/trustgraph`、`~/ai/graphify`、`~/ai/OpenKB`、`~/ai/UltraRAG`、`~/ai/karpathy-llm-wiki`，
对照 `tools/knowledge-query` 的 `search.ts` / `embed.ts` / `chunk.ts` / `query-expansion.ts`
与 index/vecpack；实现了 3 个代码改动和 1 个缓存版本同步，补了测试，并用一份新题集做了 qwen4
端到端 A/B。上一轮结论仍有效：weights 0.4/0.6 + rrf-k 40 + top-10 是检索配置冠军。

## 1. 对照结论（只列会影响 KMS 的）

| 产品 | 真实机制（代码） | 与 KMS 的差异 / 是否采纳 |
| --- | --- | --- |
| bisheng | `Milvus` 向量 + ES BM25 双通道，带权重 RRF，可选 rerank；`HierarchicalSplitterTransformer` 按 `nav_path` 归并块；ingest 与 embedding 看的是**完整 `page_content`**（title/abstract 包进正文）；`max_content` 在 RRF 后按整块累计、越界 break；另有 QA 对检索 | **采纳**：embedding 不再只送正文前 2000 字。**不抄**：把 `max_content` 放在 rerank 前/越界 break；LLM 抽关键词 + LLM 摘要链；按 `page_content` 去重的 RRF（同文不同来源会合并 provenance）。`retrieval_engine.py` 有带分数的候选回放，但 KMS 已有 SQL 预过滤，不需要两次检索放大。 |
| MOVO | 400/750/1000-token RAG 合并；Weaviate vector + BM25 + exact identifier；生成问题别名；parent/child 扩展；weighted RRF；可选模型 rerank | 已看过的能力仍保留为后续候选：**生成问题/HyDE 类查询变体**、独立精确标识符通道。parent 扩展在卡组与 NIST 的上一轮都无收益，不能盲抄。 |
| SAG-Wiki | embedding-free：BM25 召回 → LLM(Jev) 判证据 → 从已判证据抽词多跳；fence-aware 分块 + 句级尾重叠 + source span；按 IDF/句内上下文选 PRF 词；保护首轮 top-k | 不采纳整条 LLM-in-the-loop（成本高、非确定）；其中 **fence-aware Markdown 分块**、**PRF IDF**、**source span** 记录为后续候选。 |
| sage-wiki | rerank 有 `scored` 覆盖率门控（不到 minCoverage 整块放弃 blend）；MMR 用归一化 reranker 分；lex/vec/Hyde 作为独立 RRF leg；strong-signal 门控 | **采纳**：rerank 覆盖率门控；MMR 相关度用 rerank 分数。查询变体/strong-signal 作为后续。 |
| trustgraph | document RAG 同样 hybrid + RRF + rerank + MMR；**MMR 用 reranker 归一化分数而不是融合分**；GraphRAG 每跳调 cross-encoder | **采纳** MMR 相关性修正；GraphRAG 需要本体/社区摘要，成本高于当前收益，暂不采用。 |
| graphify / OpenKB / UltraRAG / karpathy-llm-wiki | 主要是图遍历、agent 导航、实验编排、证据检查，不是生产检索排序引擎 | 只作为未来接口/证据层参考，不抄进 `search.ts`。 |

核心判断：KMS 的 `weightedRRF`、SQL 预过滤、content-hash 缓存、MMR、稳定降级已不弱于这些
产品；真正应该修的是**embedding 输入截断**、**MMR 用错分数**、**rerank 部分响应未设防** 这类
正确性问题，而不是再堆一层 GraphRAG。

## 2. 已落地代码改动

### 2.1 embedding 输入从正文前 2000 字改为完整默认块（6000 字）

- `tools/knowledge-query/src/embed.ts`: `EMBED_TEXT_PREFIX_CHARS` 2000 → 6000（与 `index.max-chunk-chars`
  的默认上限一致），注释说明向量此前丢掉了长块的后 2/3。`text` 仍会被 6000 封顶。
- 缓存后果：`embedTextFor` 的输入 hash 变了，所以把 `vecpack.ts` 的
  `EMBED_TEXT_RECIPE` 改为 `...text[:6000]`、`EMBED_TEXT_RECIPE_VERSION` 1 → 2；旧向量包会被拒绝。
  **既有索引需要重建/重新嵌入**才能拿到新向量（评测用新建索引，旧/新两个 DB 分开）。
- 测试 `tests/embed.test.ts` 断言正文 5000 字后的 `END-OF-CHUNK` 进入嵌入输入、总长 <6200。

实测（检索，同冠军配置 weights 0.4/0.6、rrf-k 40、页级 129 chunks，top-5）：

| 题集 | 旧 2000 | 新 6000 |
| --- | --- | --- |
| base 140 | PageHit .936 / GoldRecall .816 / AllGold .693 / Quote .824 | **.943 / .823 / .700 / .832** |
| R1 40 | .850 / .800 / .725 / .831 | .850 / .800 / .725 / .831（持平；MRR→.686） |
| R2 30 | .833 / .736 / .633 / .758 | .833 / .736 / .633 / .758（持平） |
| R3 30 | .967 / .917 / .867 / .947 | .967 / .917 / .867 / .947（MRR .804→.846） |
| R4 30 | .800 / .767 / .733 / .772 | **.833 / .800 / .767 / .806** |
| R5 30（**新题**） | .833 / .697 / .567 / .758 | **.900 / .764 / .633 / .825** |

`R5` 的 qwen4 端到端（新拟 30 题，20 local + 10 synthesis，qwen4 作答+判定，top-10）：
旧 embedding **0.833 / 0.883 / 2 不足** → 新 embedding **0.867 / 0.917 / 1 不足**；MOVO hybrid 同题
0.867 / 0.917 / 1。分层：local 20 题 .90→.95（MOVO 1.00），synthesis 10 题 .70（MOVO .60）。
在原始 140 题上，同一个冠军配置 + embedding 改动为 **0.850 / 0.907 / 3**（旧 embedding
0.829 / 0.893 / 3）；分层 local 0.944 / 0.958，synthesis **0.750 / 0.853**（旧 0.706 / 0.831）。
（R5 全题集与答案在 `rounds/nist-r5.questions.json`；逐题回答/判定在
`results/nist_e2e_round5_*.json`、`results/nist_e2e_final140_embedfull_*.json`。）

### 2.2 MMR 的相关性改用 rerank 分数（此前用 fusion 分数）

- `search.ts` 的 `mmrSelect` 原先 `lambda * c.score`；而 `c.score` 在 pipeline 里是 `fusion`。
  但最终展示排序按 `rerank`，所以 cross-encoder / LLM listwise 有了新顺序时，MMR 仍可能把
  rerank 的冠军当成低相关候选淘汰——重排的收益在去冗余阶段被抵消。
- 改法：`mmrSelect` 增可选 `relevance`（默认仍 `c.score`，向后兼容），search 传
  `relevance: (it) => it.rerank ?? it.score`。新增单测证明同一组候选里 fusion 第 1、rerank 第 2
  的条目在 relevance 改为 rerank 后会被选中。
- 对当前 NIST composite 路径（rerank 顺序与 fusion 同序）无数字变化；这是对未来 cross-encoder /
  listwise reranker 生效的正确性修复。

### 2.3 cross-encoder rerank 的覆盖率门控

- `crossEncoderRerank` 现在校验 `index` 范围与 `relevance_score` 是否为有限数；若返回的有限分数
  不足请求候选数的一半（`Math.ceil(n/2)`），抛错走既有的 `composite` 回退，不再把缺失项静默当 0 分
  后让"活着的少数"胜出。sage-wiki 用同类 `scored/coverage < minCoverage` 防止 25–50pp 的 R@1 塌陷。
- 新 test 用“返回 1/多个候选”的 mock endpoint，断言 `rerankMode === composite` 且日志含 `covered`。
- 对当前无 rerank 服务的 NIST 路径无影响；修复的是未来含 rerank provider 的鲁棒性。

### 2.4 测试与门禁

- `node --test tests/search.test.ts tests/embed.test.ts tests/vecpack.test.ts tests/rerank-llm.test.ts`：
  44/44 通过（包含新加 2 条）。
- 全量 `pnpm -C tools/knowledge-query test`：**889 tests / 878 pass / 11 skipped / 0 fail**。
- 改动文件 eslint：通过。`pnpm typecheck` 仍有**既有**未提交测试文件的 type 问题
  （`tests/rerank-llm.test.ts:125` 的 `never.aborted`），与本次改动无关；全仓库 lint 也有既有一批错误。
- 文档：`docs/architecture/knowledge-query.md` 更新 embedding 输入、MMR relevance、rerank coverage；
  `tools/knowledge-query/README.md` 与 `NOTICE.md` 的 6000 说明同步；R5 题目与结果已登记。

## 3. 后续候选（未落地）

按 ROI：① **CJK 查询把整句 trigram phrase 改成“整句 + 连续 3 字窗口 OR”**（bisheng 的
`jieba` 抽词 OR 结构，NIST 英文集看不到，需中文语料 A/B）；② 让 FTS / cross-encoder / LLM
rerank 输入带 **breadcrumb 标题路径**（当前 FTS 只索引 text/title/summary，keywords 与 metadata
为空时 composite 的 keywordCoverage 恒零——这是 NIST 页级索引的系统性低估）；③ BM25 字段权重
（text/title/summary）与独立 query-variant/HyDE leg（sage-wiki 的 strong-signal 门控先做）；
④ split-child→同 section parent（只在 `splitLongText` 真的切出多片时）、上下文装配去重/预算。
GraphRAG/社区摘要不在短期：KMS 没有 community 索引，构建/过期成本大于排序收益。

## 4. 复现

```bash
# 用新代码生成的 embedding 索引 vs 旧2000索引，在 R5 新题上
node scripts/kms_nist_retrieve.mjs --db .../kms_nist_v2_embed2000.sqlite --tag r5_kms_oldemb \
  --questions <path>/rounds/nist-r5.questions.json \
  --overrides '{"weights":{"text":0.4,"vector":0.6},"rrf-k":40}'
node scripts/kms_nist_retrieve.mjs --db .../kms_nist_v2_embedfull.sqlite --tag r5_kms_full ...
python3 scripts/evaluate_nist_e2e.py --tag round5 --questions <r5> \
  --variants r5_kms_oldemb,r5_kms_full,r5_movo_hybrid \
  --top-k-map '{"r5_kms_oldemb":10,"r5_kms_full":10}'
```

新鲜索引必须用新 `embedTextFor` 重建（旧 DB 保留只是为了 A/B）。结果：
`results/nist_e2e_round5_{r5_kms_oldemb,r5_kms_full,r5_movo_hybrid}.json`、
`results/nist_r5_retrieval_metrics.json`。题集与答案在
`tools/knowledge-query/tests/fixtures/eval/rounds/nist-r5.questions.json`。

## 5. 继续优化（同日晚，第二轮）

### 5.1 FTS 的停用词 term 分支（已采纳）

`query-expansion.ts` 的 `buildFtsQuery` 原先把问题按空白拆成所有 ≥3 字的 OR term（如 "what"/"the"/"does"），并保留整句 phrase 分支。英文停用词对 BM25 信号弱，却会扩大 OR 噪声、并把 rerank 的 keywordCoverage 摊薄。
改动：整句 phrase 分支**仍然保留**（保精确），逐词 OR 分支跳过一张小英文停用词表（只去 a/an/the/and/or/... 等功能词，**保留 shall/should/may/must/not 等规范情态词**，见 `query-expansion.ts` 的 `ENGLISH_STOPWORDS`）。新增 `buildFtsQuery` 单测。

- **Round 6，新拟 R6 30 题**（20 local + 10 synthesis）：no-stop **0.900 / 0.900 / 2 不足** →
  stop **0.967 / 0.983 / 0**；MOVO hybrid **0.733 / 0.800 / 2**。
  R6 检索 top-5：PageHit .767→.967、GoldPageRecall .672→.889、AllGold .567→.800、Quote .672→.883。
- 在旧批次上的检索（旧 stopword 关闭 → 开）：R1 持平（MRR .686→.707）；R2 PageHit .833→.933、
  Quote .758→.875；R3 PageHit .967→.933、Quote .947→.925（略退）；R4 PageHit .833→.900、
  Quote .806→.847；R5 PageHit .900→.967、Quote .825→.903。基础 140 题略混合
  （PageHit .943→.950，Gold .823→.817，AllGold .700→.679，Quote .832→.828）。
  这很像「英文手写问题普遍带 what/which/does 等」的 query 形态修复，而不是靠案例硬调。
- 基础 140 题同配置（embedding 6000 之后的上一版 champion）**0.850 / 0.907 / 3 → 0.857 / 0.911 / 2**；
  分层 local .944/.958→.931/.944（略退）、synthesis .750/.853→**.779/.875**。
- 这是对上一版本 champion 的**已确认端到端收益**；R6 新题，不参与调词表（词表是通用功能词）。

### 5.2 top-20 context（未确认，未采纳）

R7 新拟 30 题；top-10/24000 字符（对 stopword 后的当前 champion）**0.900 / 0.933 / 0 不足**，
top-20/48000 字符 **0.900 / 0.933 / 0**（平均上下文 22341→45134）。检索 top-20 的 gold 覆盖虽更高
（PageHit@20 1.0、Gold .963、AllGold .921），但 qwen4 端到端无增益。R7 同题 MOVO hybrid 0.700 / 0.783。
**不采纳**：扩大预算没有改善答案，只是消耗 token。

### 5.3 BM25 字段权重（未采纳）

在没有 stopword 时把 `summary` 列权重从 1 提到 2，对 base 140 的检索只是边际提升，但 R2 的 Gold
.736→.719、AllGold .633→.600 明显变差；在 stopword 后的当前 champion 上再做 `bm25(text,title,summary)`
= (1,1,2)，R1–R7 大多是持平或 MRR 略降、base 也下降。**不采纳**（`bm25(chunks_fts)` 保持默认）。

### 5.4 CJK 3 字窗口分支（已落地，单测；不进入 NIST 英文结果）

`buildFtsQuery` 对每个连续 CJK run 额外生成最多 12 个 3 字窗口的 OR branch（FTS5 trigram 的最小
可匹配单位），保留整句 phrase；这是 bisheng 的“分词后 keyword OR”思路，但不使用 LLM 抽词。
新增单测（`密码长度要求` → 有 `"密码长"`/`"长度要"` 窗口分支且整句还在）。NIST 是英文，**这条
没有 qwen4 A/B 结论**，作为中文库的定向改进记入后续验证；没有改变英文 stopword 结果。

### 5.5 剩余候选（本轮未做或未验证，不构成「明显收益」）

- LLM query variant/HyDE：每条 query 额外一次 LLM，成本/延迟高，当前 KMS 没无 LLM baseline 的比较；先做 gate 与预算才值得。
- 把 breadcrumb/heading 放进 FTS / BM25：对真实 MinerU 章节可能有用，但当前 140 页级评测索引的 `breadcrumb` 都是同一标题、`keywords=[]`，无法在本评测里验证；需要真实 analyzed 章节索引。
- split-child→parent/查询变体的 strong-signal 门控：上一轮 ±1 页扩展/长上下文已失败，需新索引粒度证明后再做。
- GraphRAG / 社区摘要 / LLM 多跳：需要新建图/摘要索引，成本与过期风险高；本语料没有现成本体/社区数据，暂不做。
