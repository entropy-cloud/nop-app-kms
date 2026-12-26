# Analysis Index

Use this directory for research, design tradeoffs, comparisons, and conclusions that are useful but not part of the active architecture contract.

## Good Fits

- compare two candidate architectures
- capture rejected options and why they lost
- summarize external article takeaways before converting them into owner docs
- analyze why source input was insufficient or misleading before implementation

## Reviews

- [codechain 问答题基准（K-2 落地验收：调用边问答）](2026-12-26-2215-codechain-question-benchmark.md) — nop-code 源码根修复后首批"谁调用谁"可回放基准：5 题（S/M/O×J 双工件 join），`tools/codechain-replay.mjs` 确定性回放。实测：声明 cancel 2/2 全部委托专属 CancelProcessor；cashRepay → EmployeeAdvancePostingDispatcher.postCashRepay（凭证记账链可答）；引擎组件命中 6 类 11 处、实体三件套 6/6；声明 approve 41 个中仅 2 个由项目代码承载（39 个 = 平台审批框架标准 source）；跨模块 Biz 一跳 0（与深度基准 Q8/Q10 同口径的诚实负答案）。`benchmark-check` + `benchmark-verify` + `check-answer-record` 全过。
- [KMS 自动化分析能力评估：业务问答、ERP 二开定制与 DSL 推理的实达范围](2026-12-26-1330-kms-automated-analysis-capability-assessment.md) — 只读重测三套基准（11/6/14 题全过）与数据面后的范围对照：结构性问题可答、行为性问题（Java 业务规则、跨实体流程）不可答；定制问答链路完整但 registry 是指南投影、升级影响均为 inferred；DSL 推理在真实语料上基本 `nondomain` 且三层差分全部 `harness-pending`。实测 `convergence` exit 1（142 条未归因，MC-06/09 加入后 WI10"零未解释"不再成立）、知识对象链接 0、nop 资源图 0；nop-code 已为 erp 建索引但 KMS 未导出摄入，erp `knowledge-export`（1553 对象 / 3342 链接）已摄入但未入图；改进项 K-1…K-12 按优先级并列出与 N-1…N-12 的承接关系；K-11 基于 nop-code 已实现的 `code-semantics` DSL（五规则族、XML 形态）提出约束型规则族扩展。**同日晚间已落地 K-2/K-11 核心**（见 §0 第 6 点与 A-14）：nop-code 侧四层根因修复后 erp 代码图跨类边 96 → 23,445（48%），本仓新增 `ingest-code-export` + `check-arch-patterns` 并在真实语料上实测（PROC-01 40 FAIL / PROC-03 11 处 FAIL 待人工归因）。draft，未独立审查。
- [机器可读登记表布局、规模拆分与代码关联机制分析](2026-12-26-0834-registry-layout-and-annotation-scaling-analysis.md) — ERP 特性追溯实践 × AGE 模板（`docs/registries`/`docs/generated`）逐条合规对照（两处已缓解放置偏差）；大系统登记表分模块拆分规范（切分轴=模块/域、契约全域唯一、派生聚合面）；代码关联机制决策树（标注在生成源头层，ERP xbiz 特化为禁 Java 生成物；纯 Java 注解规范清单；生成索引不生成归属）；举一反三的 10 条登记表设计清单与两仓落地建议。
- [KMS 代码级改进：对照 bisheng / MOVO / 图谱知识库后的落地与实测](2026-12-25-1900-kms-code-improvements.md) — 只读比较 bisheng（BESHENG）、MOVO、SAG-Wiki、sage-wiki、trustgraph 等的检索/重排/切分机制；落地 3 个代码改动：embedding 正文 2000→6000 字、MMR 相关度改按 rerank 分、cross-encoder rerank 覆盖率门控（另同步 vecpack recipe v2）；R5 新 30 题 qwen4 A/B 旧 0.833/0.883 → 新 0.867/0.917（MOVO hybrid 同分）；随后 FTS 停用词 term 过滤在 R6 新题把 0.900/0.900 提到 0.967/0.983，base 140 到 0.857/0.911；top-20 context 在 R7 无增益（0.900/0.933 持平）、BM25 权重未获确认；CJK 3 字窗口已加单测。全量 891 tests / 880 pass。
- [KMS × qwen4 迭代评测：从 MOVO 对照到最优配置](2026-12-25-1800-kms-qwen4-iterative-evaluation.md) — 以 NIST SP 800-63B-4 的 140 基础题 + R1–R4 共 130 道新拟题（合计 270 题、112 页）实测；qwen4 作答/判定下，KMS 默认在 140 题为 0.750 / 0.854，经 text 0.4/vector 0.6 + rrf-k 40 + top-10 迭代到 0.829 / 0.893（MOVO hybrid 0.786 / 0.875）；R2–R4 的 90 新题上 0.867 / 0.911 vs MOVO 0.778 / 0.850。含逐轮题集、基准、失败候选（相邻页扩展、text 0.45 未获 R4 复核）、停止条件与局限；题集在 `tools/knowledge-query/tests/fixtures/eval/`。
- [MOVO 与 nop-app-kms 知识库做法深度对比及索引效果实测](2026-12-25-1446-movo-vs-kms-index-evaluation.md) — `~/ai/movo` fast-forward 285 提交到 `01ba0be` 后，逐层对照 Docling HybridChunker + RAG 优化器 + Weaviate 多通道加权 RRF 与 analyzed/ 文件优先 + SQLite FTS5 trigram/向量双通道 + weighted RRF/composite rerank/MMR；以信用卡组 12 份 PDF（1632 页）为共享输入、本地 qwen4-35B 生成 23 题并做端到端答案判定，四变体（movo default/hybrid、kms default/deep）实测：默认配置客观召回与答案正确率持平（Best@5 0.870、AnswerCorrect@1 0.739），movo hybrid 客观召回最优（Best@5 0.913、MRR 0.862）但下游答案未同步提升，kms deep 显著退化（Best@5 0.478、11/23 题上下文不足）；含逐题机制归因、改进建议与 6 项局限声明。评测代码与原始结果在 `~/ai/movo-vs-kms-eval/`。
- [vHarness / veriDSH 形式化验证调研与对 nop-app-kms 的启发](2026-12-25-1155-vharness-formal-verification-study.md) — 基于 arXiv 2612.20556 与本地克隆 `~/ai/veriDSH`（HEAD `ddbd1481`），拆解 async safety（G1–G3）、微内核四抽象、epoch/capability/generation 机制与 Verus 三层证明体系、证明规模及 TCB 与开源可核验边界；对照本仓 fsm-proof-toolchain / 认识论分层与 2026-12-25 深度审计 AUD-04/08/09/12，给出按 ROI 排序的运行期控制面落地建议。
- [业务 DSL 提案 v3 与 Nop 平台 DSL 对齐分析报告](2026-12-24-1500-business-dsl-proposal-vs-nop-dsl-analysis.md) — 逐项比对提案的 XDef/Delta/Formal-XLang 与 Nop 真实 xdef/DeltaMerger/XLang；确认 Nop 支持 tenant + 多 `_delta` layer（`delta-layer-ids`）与 `x:extends="super"` 合并，提案缺少的只是语义级 C11/scope/provenance/semver 分析层；引用 20a/20b/20c 既有 XLang 子集分析并定为 Proof-XLang profile；澄清 ORM 管 DB、API 管对外契约且可转 GraphQL/gRPC/proto；新增必要对象约束 `object-constraint.xdef` 设计及 validation 投影；重评 nop-rule：分析层不使用 Excel、仅以 XML `RuleModel` 为规范源，现有 `decisionTree`/`decisionMatrix`（ordered children + multiMatch + aggregate + input schema）已足够表达业务规则与提案的语义分析（C2/C3/冗余/行级归因），额外配置非必需，只需 proof 层分析义务/域/公式目录，任意 XPL 表达式超出片段标 UNKNOWN，不新增平表/公式 DSL；`domain/state/flow/contract/bind` 映射既有 DSL，`feature/object-constraint/spec/scenario/change` 为必要新层。
- [erp-impl-guide 逐条证据化复核（G2-WI4）](2026-12-24-1200-impl-guide-evidence-review.md) — recipes 10 行逐行（registry 语义回读 + live key/file:line 交叉，10 consistent）与 6 配置面文件逐文件判定（2 consistent / 4 guide-stale / 0 erp-defect），三条 reviewer 计数 lead reconcile 为 58/19/300，I1–I3 处置与各面 offline/not-run-offline 声明，findings 仅登记不实施。
- [erp-dev-guide 逐条证据化复核（G2-WI3）](2026-12-24-1000-dev-guide-evidence-review.md) — decision-matrix 15 行逐行（registry 语义回读 + 能力权威/erp 源 file:line 交叉）与 8 手段文件逐文件判定（21 consistent / 2 guide-stale 计数失真 / 0 tool-false-positive / 0 erp-defect），delta 装配 28/29 交叉与 15-vs-36 decision-row 映射说明，findings 按三型登记（含 WI2 D1–D4 处置），全部仅登记不实施。
- [指南创作提示词端到端演练（G1-WI2）](2026-12-24-0900-guide-authoring-prompt-drill.md) — dev/impl 两条真实定制需求按提示词 Step 1–4 实跑（qa 候选 + lesson 09 语义回读 + registry/beans/config 证据路径），四 verify key exit 0，产出带分型（guide-stale / tool-false-positive / erp-defect 候选）的修订建议清单 7 条，声明为 WI6 输入。
- [定制问答基准（C2-WI8）](2026-12-23-0121-customization-question-benchmark.md) — erp 定制问答 14 题（需求归类/定制点定位/定制步骤/升级影响/完备性证明引用 + 2 负例），证据面 C/S/K/M/O/F/X，每题带只读 replay 与 expect token；机器可读副本为同名的 `.json`（`analysis-benchmark-v1`）。
- [定制问答基准答案记录（C2-WI8）](2026-12-23-0121-customization-question-benchmark-answers.md) — 逐题 Joins/Tool/Answer/Evidence，负例带 Verdict 与 `means=` 交叉核对；由 `tools/check-answer-record.mjs` 对 `_tmp/` 下的 replay record 做覆盖与引用检查。
- [第二项目试点报告（WI12）](2026-12-22-0800-second-project-pilot.md) — 在 nop-entropy（HEAD `1ab3348c0a`，只读）上实跑通用化机制：P5 口径、benchmark harness、可达性规则真正可迁移；ORM/模型索引、xdef 源、收敛产物不可得的原因逐项实测登记。
- [nop-entropy 深度问题基准（WI8）](2026-12-22-0745-entropy-deep-question-benchmark.json) — 第二项目 6 题（`analysis-benchmark-v1`），证据面 `FSM`/`KERNEL`/`TREE`，每题带 `replay` 与 `expect`；全部通过 `benchmark-check` 与 `benchmark-verify`。
- [erp 收敛决策登记表](2026-12-22-0700-erp-convergence-decision-registry.md) — 可查询的决策登记（稳定 id D-01…、状态 decided/implemented/superseded、证据指针、备选与被否原因、查询词与机器可读 JSON 副本）；用户授权「按最合适方式决策并登记，后续可查询、可系统化完善」。
- [erp 深度业务问题基准（WI8）](2026-12-21-2318-erp-deep-question-benchmark.md) — 11 个跨模块业务问题（P2P/O2C 链路、库存事实源、审批状态面、展示未持久化字段、运行时覆盖、字典共享、资产、制造、凭证来源、模块耦合），每题带期望证据链与可接受答案形态，并给出可引用证据面代号（M/O/R/F/X/G/A/K）；WI9 用 KMS 查询面逐题验收。
- [erp 分析基线清单（WI1）](2026-12-21-2307-erp-analysis-baseline-inventory.md) — 对 erp HEAD `4af084be3` 重跑 ingest/MC/fsm/census 的实测基线：3920 findings（43 error / 1360 warn / 2517 info）、64 fsm FAIL、2 条 annotations dangling、7 gaps；同时证实旧快照落后于 erp HEAD（`MC-02 paymentDate` 重跑后消失，不是 erp 缺陷）。
- [nop 平台深度分析战略：KMS 的能力摄入、自省机制与独特价值](2026-12-19-0720-nop-platform-deep-analysis-strategy.md) — 4 个独立探索代理的只读调研综合：`_dump` 的真实定位（debug 运行期投影、非全套）、平台内省面与 actuator 式 opt-in 模块提案、nop-code 无 CLI 但已有确定性 JSON 导出、生命周期工件事清单与密钥风险、KMS 独有的跨工件证据能力与诚实局限、分层摄入架构与后续工作项建议。
- [PDF OCR 识别方案调研报告](2026-12-07-1411-pdf-ocr-solution-research.md) — PaddleOCR-VL-1.8 / PP-OCRv6 / MinerU / 云端与开源方案比较；repo + KMS source PDF 扫描；本地 OCR 实验、准确率、环境版本漂移与 KMS S2 集成选型。附加卡组织官方 PDF 参考库见 [`docs/references/card-networks/README.md`](../references/card-networks/README.md)。
- [WI5 measured superiority verdict — nop-wiki skill vs openwiki](2026-11-29-1100-wiki-skill-parity-measured-verdict.md) — 十维可证伪评分卡：openwiki 源码 file:line 基线 + 十条真实 CLI 场景（含退出码与实测值）；结果 surpass 3 / tie 7 / lose 0；明确声明 openwiki 未本地实跑。
- [nop-wiki Skill 与 openwiki / 其他 Wiki Agent 的对比判定](2026-11-29-1200-nop-wiki-skill-vs-openwiki-and-field.md) — 与 LangGraph/DeepAgents 版 openwiki 及 karpathy/sage/llm_wiki/SAG/CodeWiki 的逐项对比；结论为当前 skill 编排层面不能超过，证据保真与治理层面领先，并给出 8 项升级清单。
- [AI 自动生成 Wiki 系统与 KMS Wiki 生成层设计（深度分析）](2026-11-28-1000-wiki-generation-deep-analysis.md) — 两条生成范型（代码百科 / 文档编译）逐项核验；重新分析 `~/app/nop-entropy/deepwiki` 的正确性与时效性并给出吸收/删除判定；含 KMS wiki 生成层设计提案与待确认决策。
- [KMS 与 Bisheng / Wiki 知识库 / Graph RAG 生态深度对比](2026-11-27-1300-kms-vs-bisheng-wiki-graph-ecosystem.md) — `~/ai` 下 11 个更新后的同类项目与 KMS 的逐项功能对比，含可吸收思想与差距优先级。
- [llamaIndex 0.14.26 与 nop-app-kms 深度对比（含 IBM COBOL 6.5 LR 实测）](2026-11-27-1200-llamaindex-vs-nop-app-kms-deep-comparison.md) — PDF 分析管线、查询索引体系逐项对比；本地 MinerU/oMLX/StartLux 真实服务下的 18 问基准；含内容级评估（答案锚点覆盖 + 真实 LLM 下游问答）、`/search` 返回载荷问题与切分实现核实（§5.6–5.8）。

## Filename Guidance

Prefer dated filenames:

- `docs/analysis/YYYY-MM-DD-HHmm-topic.md`
