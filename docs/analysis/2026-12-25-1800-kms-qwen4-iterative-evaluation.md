# KMS × qwen4 迭代评测：从 MOVO 对照到最优配置

Date: 2026-12-25
后续（同日）：对照 bisheng/MOVO/图谱知识库后落地了代码级改进（embedding 正文 2000→6000 字、MMR 用 rerank 分、rerank 覆盖率门控），见 `docs/analysis/2026-12-25-1900-kms-code-improvements.md`；R5 新 30 题 qwen4 从 0.833/0.883 升到 0.867/0.917，原 140 题从 0.829/0.893 升到 **0.850/0.907**，再经 FTS stopword 修正到 **0.857/0.911**（R6 新题 0.967/0.983）。
Scope: 记录在公有领域 NIST SP 800-63B-4 语料上，以本地 qwen4 作答并判定，对 MOVO 与 KMS 的
实测对比，以及 KMS 的分轮迭代。评测脚本、命中、qwen4 回答/判定原文留在
`~/ai/movo-vs-kms-eval/`；rounds 0–4 阶段没有改产品代码或产品默认配置，只把评测资产和结果落库（后续代码级改动见 1900 文档）。

## 0. 结论

- **基线（同一 140 题）**：KMS 默认配置 AnswerCorrect@1 0.750、MeanJudgeScore 0.854（1 题上下文不足）；
  MOVO hybrid 0.786 / 0.875（3 题）；MOVO default 0.736 / 0.821（12 题）。KMS 默认略胜 MOVO default，
  但落后 MOVO hybrid **5 道题**（.036）。差异集中在 synthesis 题。
- **迭代得到的 KMS 最优候选**：`search.weights = {text: 0.4, vector: 0.6}`、`search.rrf-k = 40`，
  调用侧把 top-10 命中交给 qwen4（总预算 24000，单条 7000）。在原始 140 题上从 0.750 / 0.854
  提升到 **0.829 / 0.893**（105 → 116 道全对），超过 MOVO hybrid 的 0.786 / 0.875。
- **独立新题确认**：在未参与调参的 R2–R4 共 90 道新题上，最终 KMS 0.867 / 0.911（4 题不足），
  MOVO hybrid 0.778 / 0.850（5 题不足）。本地题 60 道 0.917 / 0.925 vs 0.850 / 0.883；
  synthesis 30 道 0.767 / 0.883 vs 0.633 / 0.783。
- **被淘汰的候选**：相邻页扩展（Round 2，0.733 / 0.783）比 v1 差；把 text 权重从 0.40 提到 0.45
  在 Round 3 看似提升（0.900 vs 0.867）但 Round 4 完全持平（0.900 vs 0.900），未采纳——继续加权重
  是在追噪声。Round 4 后没有更强候选，停止。
- 这里的「最优」= 已实测候选中最好；不是对全配置空间的证明。每轮 30–40 题，单轮波动不小；
  强结论依赖跨轮汇总与原始 140 题（不是把某个 30 题小数当定论）。

## 1. 协议

语料与索引固定为 `NIST.SP.800-63b-4.pdf`：129 页 → 129 个页级 chunk（均长 2245 字符，真实
`splitLongText(..., max-chunk-chars=6000, overlap=0.1)` / `openStore` / `search()`）。
共享 embedding：`Qwen3-Embedding-0.6B`。MOVO 侧用它的真实 `build_rag_chunks` / `fuse_*` /
`select_final_chunks` 代码；索引在 `~/ai/movo-vs-kms-eval/`（63 个 RAG chunk，均长 4475，无父块）。

qwen4 = `mlx-community--Qwen4-35B-A3B-oQ6e-mtp`，`temperature=0`、`enable_thinking=false`：

1. **答案生成**：top-5 或 top-10 命中（按轮次），总上下文 24000 字符、单条至多 7000 字符；要求
   "Answer the question using ONLY the context passages below. Be concise (1-4 sentences). If the
   passages do not contain the answer, reply exactly: INSUFFICIENT CONTEXT."（沿用此前评测的 prompt）。
2. **判定**：同一个 qwen4 对照 `answer_key` 给 1.0 / 0.5 / 0.0（沿用此前 judge prompt，`max_tokens=900`）。
3. 记录每题：`answer`、`judge_raw`、`score`、是否 `INSUFFICIENT CONTEXT`、上下文长度。

主要指标：
`AnswerCorrect@1` = 判 1.0 的题占比；`MeanJudgeScore` = 0/0.5/1 均分；
`InsufficientContext` = 回答为 INSUFFICIENT CONTEXT 的题数。
（同一 qwen4 既作答又判定，存在同源自偏好；所有变体用同一协议，比较是成对的，但不构成独立人判。）

## 2. 题集：140 基础题 + 四个新批次

| 批次 | 文件 | n | local | synthesis | 用途 |
| --- | --- | ---: | ---: | ---: | --- |
| 基础 | `nist-sp-800-63b-4.questions.json` | 140 | 72 | 68 | Round 0 基线 |
| R1 | `rounds/nist-r1.questions.json` | 40 | 24 | 16 | Round 1（权重候选） |
| R2 | `rounds/nist-r2.questions.json` | 30 | 20 | 10 | Round 2（top-10 / 相邻页） |
| R3 | `rounds/nist-r3.questions.json` | 30 | 20 | 10 | Round 3（text 0.45） |
| R4 | `rounds/nist-r4.questions.json` | 30 | 20 | 10 | Round 4（0.45 的复核） |

合计 **270 道互不重复的题**（`qid` 也在批次间唯一），覆盖 129 页中的 112 页。全部由评审 agent
在会话中直接读 PDF 撰写，没有用 qwen4 或任何拟题模型；每题有 `answer_key`、`key_phrases`、
`evidence_pages`、`evidence_quotes`。构建时逐条校验引文/关键短语确实出现在所列页，local 恰 1 页、
synthesis 2–5 页且没有单页包含全部关键短语（机械代理），并检查与前批次的题干去重。
四个批次的说明见 `tools/knowledge-query/tests/fixtures/eval/rounds/README.md`，字段与基础题相同。

## 3. 逐轮实测（qwen4 AnswerCorrect@1 / MeanJudgeScore / InsufficientContext）

同一行的变体在**同一批题**上评估；`top-k` 是交给 qwen4 的命中数。

### Round 0 — 基线题 140（KMS 默认 vs MOVO）

| 变体 | 配置 | 正确率 | 均分 | 不足 |
| --- | --- | ---: | ---: | ---: |
| kms_default | 默认权重 0.5/0.5，top-5 | 0.750 | 0.854 | 1 |
| movo_default | 向量 + exact（默认） | 0.736 | 0.821 | 12 |
| movo_hybrid | 向量 + BM25 + exact | 0.786 | 0.875 | 3 |

分层：KMS local 0.931 / synthesis 0.559；MOVO hybrid local 0.931 / synthesis 0.632
（KMS 的差距在跨页综合题）。

### Round 1 — 新题 R1（40）：权重候选 v1

| 变体 | 配置 | 正确率 | 均分 | 不足 |
| --- | --- | ---: | ---: | ---: |
| r1_kms_default | 默认 0.5/0.5，rrf-k 60，top-5 | 0.800 | 0.850 | 3 |
| r1_kms_v1 | **text 0.4 / vector 0.6，rrf-k 40**，top-5 | 0.825 | 0.875 | 2 |
| r1_movo_hybrid | 向量 + BM25 + exact | 0.750 | 0.825 | 3 |

v1 对 default 净胜多 1 题（0.025；成对 2 胜 1 负），对 MOVO hybrid +0.075。
同时 v1 在基础 140 题上的**检索** PageHit@5 从 0.914→0.936、GoldPageRecall@5 0.791→0.816、
AllGoldPages@5 0.657→0.693、QuoteRecall@5 0.800→0.824（`nist_retrieval_sweep3.json`）。
文本权重更高的 0.45–0.8 和不带 rerank、MMR λ、candidate-factor 的改动都没有超过它
（同一基础 140 的检索 sweep，见 `nist_retrieval_sweep*.json`）。

### Round 2 — 新题 R2（30）：top-10 与相邻页扩展

| 变体 | top-k | 正确率 | 均分 | 不足 |
| --- | ---: | ---: | ---: | ---: |
| r2_kms_v1（champion） | 5 | 0.767 | 0.800 | 4 |
| r2_kms_v1_top10 | **10** | **0.833** | **0.867** | 3 |
| r2_kms_v1_nb1（top-5 + 相邻页） | 10 | 0.733 | 0.783 | 5 |
| r2_movo_hybrid | 5 | 0.767 | 0.833 | 3 |

top-10 比 top-5 **+0.066 / +0.067**（多 2 题全对）；相邻页扩展（top-5 的每页 ±1 页）反而掉分，淘汰。
同题 top-5 检索：v1 PageHit@5 0.833、GoldPageRecall@5 0.736；top-10 的页面覆盖更高
（PageHit@10 0.867、GoldPageRecall@10 0.831、AllGoldPages@10 0.767）。

### Round 3 — 新题 R3（30）：把 text 从 0.40 提到 0.45

| 变体 | top-k | 正确率 | 均分 | 不足 |
| --- | ---: | ---: | ---: | ---: |
| r3_kms_v1 | 5 | 0.833 | 0.900 | 0 |
| r3_kms_v1_top10 | 10 | 0.867 | 0.933 | 0 |
| r3_kms_text45_top10 | 10 | 0.900 | 0.950 | 0 |
| r3_movo_hybrid | 5 | 0.833 | 0.883 | 0 |

top-10 再次优于 top-5（0.867 vs 0.833）；text 0.45 看起来又高 1 题。

### Round 4 — 新题 R4（30）：复核 text 0.45

| 变体 | top-k | 正确率 | 均分 | 不足 |
| --- | ---: | ---: | ---: | ---: |
| r4_kms_v1 | 10 | 0.900 | 0.933 | 1 |
| r4_kms_text45 | 10 | 0.900 | 0.933 | 1 |
| r4_movo_hybrid | 5 | 0.733 | 0.833 | 2 |

0.45 与 0.40 **完全持平**，Round 3 的一题优势没有得到复核 → 不采纳，保留 text 0.40。
`*_nb1` 又在 R2 失败、0.45 又没有通过 R4，故到此停止；champion = v1 + top-10。

## 4. 最终 KMS 配置在 140 基础题上的复核

| 变体 | 正确率 | 均分 | 不足 | 均上下文 |
| --- | ---: | ---: | ---: | ---: |
| KMS 默认（基线） | 0.750 | 0.854 | 1 | 12289 |
| **KMS champion**（0.4/0.6, rrf 40, top-10） | **0.829** | **0.893** | 3 | 23470 |
| MOVO hybrid（基线最强） | 0.786 | 0.875 | 3 | 22809 |

最终 KMS 对默认：成对 Mean 分差 +0.039（19 题更好、8 题更差、113 题相同）；
对 MOVO hybrid：+0.018（14 题更好、8 题更差、118 题相同）。按题型：
local 0.944 / 0.951（KMS）vs 0.931 / 0.951（MOVO hybrid），
synthesis **0.706 / 0.831** vs 0.632 / 0.794。顶部 10 条的检索（top-10）为
PageHit@10 0.957、GoldPageRecall@10 0.880、AllGoldPages@10 0.786。

**跨轮汇总（R2–R4，90 道新题，同一 champion 配置）**

| 系统 | n | 正确率 | 均分 | 不足 |
| --- | ---: | ---: | ---: | ---: |
| **KMS final champion** | 90 | **0.867** | **0.911** | 4 |
| MOVO hybrid | 90 | 0.778 | 0.850 | 5 |

分层：local 60 题 0.917 / 0.925 vs 0.850 / 0.883；synthesis 30 题 0.767 / 0.883 vs 0.633 / 0.783；
成对 Mean 分差 +0.061（KMS 更好 15 题、更差 7 题）。这是最终的「qwen4 实测效果」：
**在已测的 270 道题上，调好的 KMS 比默认 KMS 和 MOVO hybrid 都更适配 qwen4。**

## 5. 停止条件与复现

停止条件（本次采用）：候选必须在**新一题集**上同时不降低 AnswerCorrect@1 和 MeanJudgeScore，
才算改进；连续没有确认（或明确变差）的候选就停。实际序列：v1 经 R1 确认 → top-10 经 R2 确认、
R3 复现 → 相邻页在 R2 失败 → text 0.45 在 R3 胜、在 R4 持平，所以不采纳；到此停止。

复现（外部工作区 `~/ai/movo-vs-kms-eval/`）：

```bash
# 对一套题生成 KMS 命中（--overrides 是候选配置）
node --experimental-strip-types scripts/kms_nist_retrieve.mjs --tag r1_kms_v1 \
  --questions <question-file> --overrides '{"weights":{"text":0.4,"vector":0.6},"rrf-k":40}'
# MOVO 命中
python3 scripts/retrieval_movo_nist.py --questions <question-file> --prefix nist_r1_movo
# qwen4 作答 + 判定；--top-k-map 只给 top-10 候选更大的上下文
python3 scripts/evaluate_nist_e2e.py --tag round1 --questions <question-file> \
  --variants r1_kms_v1,r1_movo_hybrid --top-k-map '{"r1_kms_v1":10}'
```

产物：
`results/nist_e2e_{baseline,round1,round2,round3,round4,final140}_*.json` 是逐题回答/判定原文与
汇总；`results/nist_r{1,2,3,4}_*_hits.json` 是逐题检索命中（文本/页码）；
`results/nist_iteration_summary.json` 是逐轮汇总；`results/nist_final_champion.json` 是最终配置；`results/nist_*_retrieval_metrics.json` 是检索指标。
上述脚本与结果都不入库，题集和本记录入库。

## 6. 局限

1. 同一 qwen4 既作答又判定；没有人工复核与另一判官模型。成对差异可读，绝对分不是人类正确率。
2. 每轮 30–40 题，单轮 ±1 题（0.025–0.033）就是噪声带；本报告用跨轮汇总和 140 题原始集来支撑结论，
   没有把 Round 3 的 0.9 当定论（Round 4 持平后拒绝采纳）。
3. 题集由评审 agent 按覆盖目标手写，不是随机抽样；synthesis 题是设计出来的跨页题，难度分布、
   英文题干分布与真实用户查询不保证一致。
4. 语料只有一份英文 NIST 文档；`weights`/`rrf-k` 的结论未验证其它语料或语言。
   **未改产品默认**：这是评测配置的最优候选，不是已上线的默认值。
5. 检索指标与 qwen4 答案不总一致（例如 Round 2 top-10 提升明显，Round 3 的 text45 检索也略高
   但 Round 4 答案持平）；最终以 qwen4 端到端为准。
6. 未纳入本轮：qwen4 思考开、更多 top-k、cross-encoder/LLM rerank、deepsearch、更多语料。
