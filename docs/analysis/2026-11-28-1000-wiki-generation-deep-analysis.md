# AI 自动生成 Wiki 系统与 nop-app-kms Wiki 生成层设计（深度分析）

> 日期：2026-11-28
> 范围：`~/ai` 下的文档编译型 wiki 项目、`~/sources/deepwiki/` 下的代码百科生成器族、`~/app/nop-entropy/deepwiki` 既有产物与设计、以及 `nop-app-kms` 当前实现基线。
> 方法：本机检出源码、git 历史、真实命令核验。旧报告（含 `docs/analysis/2026-11-27-1300-kms-vs-bisheng-wiki-graph-ecosystem.md`）只作为线索，不作为事实来源。
> 定位：timeliness 分析文档。§5 是可落地的设计方案，正式化需提升为 owner doc 并按工作流立 plan（见 §8）。

## 1. 术语澄清与分析范围

用户举例的 openwiki / deepwiki / llamawiki 在本机并不都对应同名目录，先澄清再分析：

| 用户提法 | 本机实物 | 本报告处理方式 |
| --- | --- | --- |
| openwiki | `~/ai/openwiki`（langchain-ai/openwiki，当前 HEAD `dcb803e`） | 作为"代码百科 + Grounded Claim"代表，重点分析其生成管线 |
| deepwiki | `~/ai` 下无同名目录；DeepWiki 系开源生成器在 `~/sources/deepwiki/`（`deepwiki-open`、`CodeWiki`、`OpenDeepWiki`、`RepoWiki`、`git-wiki` 等，调研底稿 `~/sources/deepwiki/RESEARCH.md`） | 作为"repo → wiki"生成范型；并核验 nop-entropy 的 DeepWiki 式产物 |
| llamawiki | 本机无此项目名。最接近的是 `~/ai/llm_wiki`（nashsu/llm_wiki）与 `~/ai/llama_index` 知识库路线 | 按"LLM/llama 文档编译型 wiki"分析，明确标注为假设 |
| nop-entropy deepwiki | `~/app/nop-entropy/deepwiki` 的 54 个受 git 跟踪文件 + `ai-dev/design/nop-deepwiki/` 三份设计文档 + plan 367 | §3 完整重新核验，给出吸收/删除判定 |

两条线本质不同，不能混为一谈：

- **代码百科生成器（repo → wiki）**：输入是源码仓库，产物是解释"这个仓库如何运转"的互链页面；核心难题是符号级证据与版本漂移。DeepWiki 系、openwiki、nop-deepwiki 属此线。
- **文档编译型 wiki（docs → wiki）**：输入是 PDF/Office/笔记，产物是可被人和 agent 反复消费的持久化知识页面；核心难题是事实保真与增量失效。llm_wiki、sage-wiki、SAG-Wiki、karpathy skill 属此线。

KMS 的输入主体是 PDF 规范手册，但用户明确要求把 nop-entropy 的 wiki 能力迁移进来，因此 §5 的设计采用**单一生成层 + 两个源适配器**，而不是只做其中一条线。

## 2. 生成管线分析（聚焦"生成"，不重复检索对比）

### 2.1 代码百科线

**openwiki（langchain-ai）** 的生成模型最值得注意：planner 只产出 `submit_plan`（层级 IA、强制 `quickstart.md`、逐页 `purpose`/`seedPaths`/`relatedPages`/`instructions`），一个 worker 只负责一页，写 OKF 前端元数据后提交稀疏 Claim 裁决（`confirmedClaimIds` / `claims` / `retractedClaimIds`），**不允许模型自己写 `generated` / `verified` / `sources`**（`~/ai/openwiki/src/agent/repository-prompts.ts:24-107,138-209`）。事实以 Grounded Claim 原子命题存入 `openwiki/.claims/`，证据 URI 为 `repo://<path>#L40-L82`；`verified` 印记由工具在 reconcile + recheck 后写入（`src/okf/claims-verification.ts:35-58`）。持久状态有两层：`.run.json`（`runId`/`phase`/有序 `PageJob[]`/`sourceFingerprint`/`targetGitHead`/`deferredClaimPages`，`src/generation/run-state.ts:14,24-34,54-200`）与 `.page-manifest.json`（逐页 `{gitHead, sourceFingerprint, pageVersion, completedBy, completedRunId}`，`src/generation/page-manifest.ts:11-87`）；页面"当前"要求源指纹、git head、sidecar 验证与重算 Markdown 哈希同时匹配（`:332-376`），干净更新是 no-op。生成侧 MCP 生命周期是 `begin → submit_plan → next_page → submit_page → finish`（`integrations/openwiki/SKILL.md:52-121`），用户维护的 `openwiki/INSTRUCTIONS.md` 永不被重写。对 KMS 的启示是"**生成是带持久状态、可中断恢复的编排过程，不是一次性写文件**"，以及"页面级计划 + 原子事实级失效"两层粒度。

**DeepWiki 系**（`~/sources/deepwiki/RESEARCH.md`，2026-09-23 快照）的形态差异很大，不能当作单一方案抄：

- `deepwiki-open`：最接近原始 DeepWiki 的自托管实现，RAG 向量嵌入 + LLM 生成 + Mermaid + Q&A + 缓存；开发已转向 AsyncReview，注意活跃度。
- `CodeWiki`：10 语言、架构感知、CLI + HTML viewer，有量化质量评测（论文基线）。
- `RepoWiki`：零 Docker/零数据库，Markdown/JSON/HTML 三输出，PageRank 阅读路径，TF-IDF 终端问答。
- `shariqriazz/openwiki`：Rust + tree-sitter + Tantivy，MCP-native，blake3 内容哈希去重。
- `OpenDeepWiki`：commit 轮询 Worker + 原子任务认领 + 心跳，即"托管式自动增量"。
- 大量同名 fork 只在细节上不同；`~/sources/deepwiki/RESEARCH.md:189-192` 明确提醒不要重复下载/重复计数。

从这些项目能提炼出的共同生成纪律是：**先确定性扫描（tree-sitter/依赖图/fan-in），再 LLM 叙述；引用必须在真实文件中重新定位；页面有骨架契约；增量由 commit 或内容哈希触发**。nop-entropy 的 DeepWiki 式产物正是照此思路做的，但实现已经死亡（见 §3）。

### 2.2 文档编译线

- **llm_wiki**：`raw/sources/` 不可变 → LLM 拥有的 `wiki/` → `schema.md` + `purpose.md`；两步摄取（先分析实体/概念/矛盾/建议，再生成页面与 review 项，`~/ai/llm_wiki/src/lib/ingest.ts:2434-2493,2498-2620`），产物是 `---FILE: wiki/...---` 分隔块与 `---REVIEW:---` 块；`index.md`/`overview.md` 由应用维护、模型不可写（`ingest.ts:2518-2581`）。缓存要求 SHA-256 命中**且**所有曾写出文件仍存在（`src/lib/ingest-cache.ts:67-99`），重摄取锁定 `type/title/created` 并拒绝正文缩水超过 30%（`src/lib/page-merge.ts:1-54`）。弱点是缓存键不含 prompt/模型配置，"换了 prompt 却复用旧页面"的风险仍在。
- **sage-wiki**：与 KMS 设计最接近。`raw/` → 编译 `wiki/` + `.sage/wiki.db` + manifest；四遍编译（summarize → concepts → 可选 curation/三元组 → write articles，`~/ai/sage-wiki/internal/compiler/fullpipeline.go:129,153,297,383-454`）；前端元数据由代码生成、LLM 写的 frontmatter 被剥离（`write.go:465-490,559-581`）。**`CompileKeyParts` = source / pipeline / templates / models / config / embed 的 SHA-256，并给出 `content|pipeline|templates|models|config|embed` 显式 drift class**（`compilekey.go:18-81`）；模板有版本与原始字节哈希（`internal/prompts/versions.go:17-71`）。输出先落 `wiki/under_review/`，经独立 grounding 检查后提升，引用源 hash 变化即降级 stale（`docs/age-guides/output-trust.md:107-192`）；零 LLM 五维质量打分 + 可选重写门（`internal/compiler/confidence.go:9-38`）；`MaxCost` 在 pass 之间熔断、`compile --estimate` / `cost report`（`pipeline.go:51-73`）。这是"生成侧治理"的当前最佳实践。
- **SAG-Wiki**：不生成 wiki 层，直接索引原文 chunk（~512 字符、80 重叠、保留标题路径），引用锚定 `hash + start_byte/end_byte + start_line/end_line + passage_text`；保存后有本地 `verify_notes()` 给出 `Intact/Moved/Changed/Missing/Unverified` 状态与 0.6 相似度重定位（`~/ai/SAG-Wiki/core/src/notes.rs:1-4,24-32,194-254,469-582`，`protocol/src/types.rs:733-788`）。它证明"不一定需要中间 wiki 产物"，但代价是没有跨文档综合产物和术语表；README 明示"无 LLM 索引/检索"（`README.md:60-62,72-82`）。
- **karpathy-llm-wiki**：三操作 Ingest / Query / Lint，核心不变量是"每个承载事实必须在 raw 中逐字可定位"；`check_evidence.py` 是**报告式**机械复核，候选集冻结（≥15 字符引文、ISO 日期、带后缀/分组/4+ 位数字），退出码不携带信息（`~/ai/karpathy-llm-wiki/scripts/check_evidence.py:1-34,41-59`）。刻意拒绝向量/图/本体与持久行号锚点，用 grep+read 服务精选小 wiki（`README.md:124-139`）。对大手册语料，grep 不具规模性，但 **locate-before-write 与机械证据复核**值得任何系统吸收。

### 2.3 生成维度横向矩阵

| 维度 | openwiki | llm_wiki | sage-wiki | SAG-Wiki | karpathy skill |
| --- | --- | --- | --- | --- | --- |
| 生成输入 | git 仓库 + 9 连接器 | PDF/Office/EPUB/图片/剪辑 | 12+ 格式 + 外部解析器 | 原文件（不编译） | web/文件粘贴 → md |
| 计划产物 | `.run.json` 有序 `PageJob[]` + `submit_plan` | 两步分析 + review 项 | 编译 pass + manifest | 无 | 无（skill 规则） |
| 页面集契约 | OKF `type/title/description/tags` + `.claims/`；provenance 由代码写 | `type/title/tags/related/created/updated/sources[]`；聚合页应用-owned | `concept/entity_type/aliases/sources/confidence/created_at`；LLM frontmatter 剥离 | 注释式 note frontmatter | `Sources/Raw` 引用块 + 可选 `Status` |
| 证据锚点 | `repo://p#Lx-Ly` Claim → 文件级 OKF sources + 工具写 `verified` | `sources: [filename]`（仅文件级） | 概念 `sources[]` + 五维 grounding 分 | hash + 字节/行范围 + passage 文本 | 逐字高信号字面量 + `Raw` 链接 |
| 增量单元 | 页（`page-manifest` 的 fingerprint/gitHead/pageVersion） | 源文件 SHA-256 + 已写文件仍存在 | 每文档 `CompileKey`（6 部分）+ tier | note / 单条引用锚点 | 无（raw 不可变，全量 lint 秒级） |
| 失效判定 | 源指纹 + gitHead + sidecar 验证 + 重算 md 哈希；stale/unresolved 强制重做 | hash miss 或输出文件丢失；级联 page-merge | `DriftClass` 明指 content/pipeline/templates/models/config/embed | `Intact/Moved/Changed/Missing/Unverified` + 0.6 重定位 | lint 报告 + 人工判断 |
| 生成门禁 | `submit_page` 校验 + 全 run 证明后才删 `.run.json` | 路径沙箱、截断即不产页、严格解析 | 质量阈值/重写、证据最少源数、`under_review` 隔离 | 仅完整答案可保存 + 保存后本地验证 | 报告式 lint，退出码无信息 |
| 人审 | `INSTRUCTIONS.md` 永不重写 + docs PR/review + deferred claim issue | 异步受限 review 队列（仅 Create Page / Skip） | `under_review/` 提升/降级 + 共识 | 引用状态人工裁决 | 人工策展 raw、读 diff |
| LLM 成本 | no-op 跳过、并发 1–8、重试、token 上限 | 缓存跳过、串行队列、3 次重试 | tier + `MaxCost` 熔断 + batch + prompt cache + estimate/report | 索引/检索无 LLM；note 按需生成 | 纯 prompt 规则，全量复核快 |
| Agent 接口 | MCP 生命周期 + 读工具 + LangSmith | HTTP :19828 + 11 MCP | 19 MCP + 20 REST + SDK | 进程内 MCP + CLI | 仅 skill（无 MCP/UI/hook） |

### 2.4 可吸收模式与代价

| 模式 | 来源 | 对 KMS 的价值 | 代价/前提 |
| --- | --- | --- | --- |
| 原子 Claim + 版本化证据 + stale 强制重做 | openwiki | 高：KMS 已有 `claims.yaml` 骨架，缺"页面级联动" | 需要页↔claim 倒排映射 |
| 逐页完成清单（内容哈希 + 版本 + 完成者/runId） | openwiki `page-manifest.ts:332-376` | 高：崩溃后续跑不整批重生成 | 必须放进 `wiki-state.yaml`，不能成为平行账本 |
| compile key 覆盖 prompt/模板/模型并给出显式 drift class | sage-wiki `compilekey.go:18-81` | 高：KMS 现有指纹覆盖源/切分/配置，但生成侧模板/prompt 未纳入 | 扩展 fingerprint 输入集合并保持可解释 |
| 证据锚点重定位状态（`Intact/Moved/Changed/Missing`） | SAG-Wiki `notes.rs:469-582` | 中高：比"失效即重做"更精细，能区分漂移与消失 | 需要确定 0.6 相似度阈值是否适合条款文本 |
| 稀疏 Claim 裁决 + 工具写 `verified` 印记 | openwiki `claims-verification.ts:35-58` | 高：人只裁 confirm/revise/retract，其余由代码保留；杜绝模型自证 | 与 exit-2 门合并，不新增第二套裁决账本 |
| `under_review/` 隔离 + 提升/降级 | sage-wiki `output-trust.md:107-192` | 高：天然实现"人工 delta over machine artifacts" | 需要发布态与索引侧 opt-in `wiki` chunk kind |
| 零 LLM 五维质量打分 + 可选重写门 | sage-wiki `confidence.go:9-38` | 中：exit-2 之前的廉价预筛 | 低 |
| 缓存命中要求所有已写产物仍存在 | llm_wiki `ingest-cache.ts:67-99` | 中高：防止人工删除页面后仍被当作最新 | 极低 |
| 严格产物分隔解析 + 路径沙箱 | llm_wiki `ingest.ts:412-430,2434-2620` | 中：防模型写越界路径 | 低 |
| 并行生成结果按输入顺序确定性应用 | sage-wiki `write.go:86-93` | 中：并行化时保持 sidecar 字节稳定 | 中 |
| 形态自适应叙事 | nop-deepwiki / DeepWiki 观测 | 中：规范手册形态单一，价值有限；代码 repo 适配器价值高 | 分类器需人工确认 |
| 机械 lint + 判断 lint 分层 | karpathy skill | 中：可直接复用 KMS 现有 `workitems/` / `decisions/` | 低 |
| 每查询全盘扫描 / 无中间产物 / 纯 prompt 引用 | karpathy / SAG-Wiki | 不吸收：与 KMS 大手册规模与证据标准不符 | — |

**避免过度采信营销数据**：SAG-Wiki 的"百万字符 200ms"不含转换/OCR，基准在外部仓库；karpathy 的"94 篇/99 源"描述的是外部生产 wiki，不是随仓库产物；llm_wiki 的"两步摄取显著更好"是定性表述；sage-wiki 的"50–90% 缓存节省"来自价格注册表估算；openwiki 的"15 个 provider / 9 个连接器"需要凭据，CI 自动合并只是示例 workflow。这些数字不进入 KMS 验收标准。

## 3. nop-entropy/deepwiki 重新分析（用户指定重做部分）

### 3.1 实物与方法论现状

`~/app/nop-entropy/deepwiki` 共有 **54 个受 git 跟踪文件**：4 个 wiki（`nop-task`、`nop-batch`、`nop-orm`、`nop-xlang`）各 13 个文件（10 内容页 + `index.md` + `PLAN.md` + `meta/wiki-state.json`），加 `README.md` 与 `analysis/2026-09-26-multitype-gap-analysis.md`。`README.md:14` 还记录 `nop-jq/` 曾生成后按 plan 361 删除。

生成方法论曾由 `.opencode/skills/nop-deepwiki/` 实现，但该 skill 与脚本已被提交 `9649db818e`（2026-11-22 "remove legacy .opencode tool config and refs"）整体删除：git 历史中可确认 `SKILL.md`、`check-wiki.mjs`、`gen-wiki-meta.mjs`、`selftest.mjs`、fixture 与 references 共约 7,985 行消失。当前 `.agents/skills/` 只剩 `nop-git` 与 `nop-grillme`。**因此 `deepwiki/README.md:22-26` 列出的"全量重生成/增量更新/链接迁移/门禁/自检"五条维护命令全部不可执行。**

仍然保留且有价值的是设计层：`ai-dev/design/nop-deepwiki/README.md`、`00-overview.md`、`01-toolchain-absorption-design.md` 与 `ai-dev/plans/367-nop-deepwiki-survey-absorption-and-density-upgrade.md`。其中 `00-overview.md:29-75` 完整记录了方法论（确定性工具负责结构与事实、LLM 只负责叙述、行级引用锁死两者）、五阶段管线、形态六分法、页面骨架与门禁分类；`01-toolchain-absorption-design.md:10-15,63-98` 记录了 P0/P1/P2 吸收决策与拒绝清单。

### 3.2 正确性 / 时效性核验

| 核验项 | 结论 | 证据 |
| --- | --- | --- |
| wiki-state pin | `nop-xlang` 的 `cadb264d10` 在**本地 git 中不存在**（`git cat-file -t` 未找到），快照无法解析 | `deepwiki/nop-xlang/meta/wiki-state.json:5`；本地 git 核验 |
| wiki-state pin（其余三个） | `555f7a9731`（2026-09-30）落后当前 HEAD `63d96422dd`（2026-11-28）约两个月 | `git log -1` 核验 |
| 页面内引用 pin | 页面 Sources 使用 `0e67dba845`（2026-09-29），与 state 的 `555f7a9731` 不一致；该提交落后 HEAD 2,477 个提交 | `deepwiki/nop-task/overview.md:31`；`git rev-list --count` |
| blob 永久链接机制 | 机制本身可用：Gitee 上 `blob/555f7a9731/nop-batch/pom.xml#L19-L35` 可读到真实文件 | webfetch 核验 |
| 死链 | `deepwiki/nop-batch/overview.md:65` 指向 `blob/ea3e35e6d0/_tmp/rw-clone/.../pom.xml`；该路径在 pin 提交中就不存在（`git cat-file -e` 失败） | 本地 git 核验；`deepwiki/nop-orm/glossary.md:20` 同类问题 |
| README 与实际格式 | `README.md:5` 声称"源码引用统一重写为 blob 永久链接"；但 `nop-xlang` 有 0 条 blob 链接、73 条 `../../` 相对链接；`nop-task` 也保留相对链接块 | grep 计数；`deepwiki/nop-task/overview.md:5-13` |
| 数字漂移 | `nop-xlang/overview.md:6` 称 XLangErrors 1,218 行（当前 1,256）；`:13,58` 称 896 文件/126,329 行（当前 898/126,829）、26 子包（当前 24） | 源码 `wc -l` / `find` 核验 |
| 过时叙述 | `nop-task/overview.md:42` 与 `PLAN.md:50` 称 GraphTaskStep 修复"进行中（并行 plan 364）"；plan 364 已 `Plan Status: completed` | `ai-dev/plans/364-nop-task-audit-confirmed-defect-fixes.md:3` |
| 元数据完整性 | `wiki-state.json` 的 `coverage.relevantFiles` / `builtFrom` 为 `"0"`（注明"由编排者补录"）；`nop-xlang` 多个页面 `sourceFiles: []`、`fingerprints: {}` → 增量判定实际无法触发 | `deepwiki/nop-xlang/meta/wiki-state.json:17-32` |
| 仍然正确的部分 | `ITaskQueue` 确为只有一个 `enqueueTask()` 的空接口、无实现；`nop-task` 10 个子模块与当前 `pom.xml` 一致；四个 wiki 引用的本地路径当前全部存在 | `deepwiki/nop-task/overview.md:48,52`；源码核验 |

**判定**：这些产物不是"完全错误"，而是**被钉死在两个月前、且生成与门禁工具已被删除的不可维护快照**。其中至少两处死链、一处不可解析 pin、多处数字漂移和一处过时叙述，足以否定"可作为事实来源"的资格；但其中引用的设计思想与部分结论仍是有效的需求素材。

### 3.3 可吸收的思想（吸收思想，不吸收字节）

1. **受限页面集契约**：恒含 5 页（overview / quickstart / glossary / reading-guide / architecture）+ flows 2 + modules 2 + topics 1；路径写入 `PLAN.md` 即锁定。价值在于防止页面漂移，但"10 页"本身是配额，KMS 应按证据面自然决定页数。
2. **确定性收尾**：`index.md` 由脚本从 PLAN 标题列生成、锚点目录确定性生成、引用链接确定性重写——正确性从模型责任改为代码责任。
3. **引用双保险**：全量行号越界校验（便宜）+ 有种子抽样断言命中校验（较贵、承认抽样会漏，历史记录曾漏掉 3 处行号漂移）。
4. **形态六分法**：framework-repo / build-tool / distributed-runtime / consumer-library / legacy-business / compiler-parser 驱动叙事、图型与代码密度。对代码源适配器有价值；对 PDF 规范手册价值有限。
5. **内容哈希增量 + 20% replan**：页级 `sha1:16` 指纹，变更面超过 20% 触发重新规划。
6. **诚实覆盖率**：跳过/截断文件记录在案，不假装完整；信任边界——目标仓库文本是数据不是指令。
7. **明确的拒绝清单**（`01-toolchain-absorption-design.md:15`）：不做 embedding/RAG、不把外部大型依赖当能力源、不做 MCP 文件旁路。这一条对 KMS 尤其重要：KMS 已有检索层，生成层不应重建一套向量检索。

### 3.4 吸收 / 删除判定

| 对象 | 判定 | 理由 |
| --- | --- | --- |
| `deepwiki/` 下 54 个文件（4 个 wiki 产物 + README + 旧分析报告） | **删除**（需用户确认后执行，本报告不擅自删除另一仓库的文件） | pin 失效/死链/数字漂移/叙述过时；生成器与门禁已删除，无法再验证或增量维护；保留 git 历史即可追溯 |
| `ai-dev/design/nop-deepwiki/` 三份设计文档 + plan 367 | **吸收思想后保留为历史参考，待 KMS owner doc 正式取代后再考虑删除** | 它们是方法论的唯一幸存载体；但其中"当前状态/P0 实施中"等时态描述不可直接搬入 KMS 规范文档 |
| 一个 nop-task 页面作为 fixture 样例 | **可选吸收（去除死链并标注历史样例）** | 用于生成门禁回归测试的输入样例；不作为事实来源 |
| `.opencode/skills/nop-deepwiki/` 脚本 | **从 git 历史恢复逻辑，重新实现到 KMS**（不直接搬文件） | 脚本依赖 nop-entropy 的仓库工具链与已删除的路径约定，直接搬会带入过时假设 |

## 4. KMS 现状：已有底座与缺口

### 4.1 可直接复用的实现（逐项有证据）

- **唯一权威与可恢复性**：`analyzed/<target>/state.yaml`，S0–S6 分阶段可恢复，exit-2 停机门 + `workitems/` / `decisions/` 仲裁（`docs/architecture/system-baseline.md:30-38`）。
- **原子事实与证据 URI**：`claims.yaml` 含 `claimKey` / `statement` / `evidence[]` / `status` / `label(EXTRACTED|INFERRED|AMBIGUOUS)` / `compileKey`；证据 URI `analyzed://<target>/pdf-page-N#chars=a-b` + 全 64-hex `textHash`；exact→normalized→fuzzy(0.8)+number-guard 匹配序列与 locate-before-write（`docs/skills/common/evidence-matching.md`）。
- **变更治理**：`compile_fingerprint` / `compile_inputs` / `compile_build_id` / `chapter_hashes` 写入 `index_meta`，`__compileStatus` 给出 `unchanged|changed|drift|incomplete`；stale claim 在 S6 前阻断并生成有序重做队列（`tools/ingest-pipeline/src/core/stages/s6-gate.mjs:21-80`）。
- **库作用域与契约**：library registry + 每库一索引 + `/r/{BizObj}__{method}` + `ApiResponse` + `@selection` + nop 错误码；`__lineage` 已能把答案解析到 claim→span（`docs/design/kms-improvement-design.md:44-71,129-167`）。
- **跨引用与发布**：`graph-proposed.yaml` 确定性抽取 + `graph-published.yaml` 发布；每库 telemetry/cost（`events.jsonl` / `cost.jsonl`）。
- **已规划但未实现的人工 wiki 层**：`onboarding-roadmap.md` M3 WI12–WI14 明确"人工 delta over machine artifacts，永不就地编辑生成文件"，与 §5 的机器生成侧正好互补，但不等于生成能力。

### 4.2 缺口

1. 没有"把源物编译成页面集"的生成器，也没有页面集契约（当前只生成章节/sidecar，不生成互链叙事页）。
2. 没有跨页面互链、索引页、导航页的确定性收尾机制。
3. 没有代码仓库源适配器；nop-deepwiki 的能力完全不在 KMS 内。
4. 生成侧没有门禁：现有 S6 门只校验 claim/acceptance，不校验 wiki 链接、图语法、引用行号与密度。
5. 生成侧模板/prompt 未纳入 compile fingerprint：换 prompt 后可能复用旧页面（正是 llm_wiki 的已知缺陷）。
6. wiki 产物没有进入查询侧的 opt-in chunk kind，发布态与信任分层缺失。
7. 生成侧没有成本账本与事件流（现有 telemetry 只覆盖查询操作）。

## 5. 提议设计：KMS Wiki 生成层（WG）

> 本节是设计提案，不是已批准契约。正式化路径见 §8。

### 5.1 定位与边界

WG 是 L3"Wiki 协作层"的**机器侧 companion**：机器生成草稿 → 人工 review/delta → 发布；`analyzed/<target>/state.yaml` 仍是唯一事实权威，wiki 页面是可重建投影，与 `index-data/` 同级 disposable。

- **两个源适配器**：`pdf-corpus`（原生，消费 `analyzed/<target>/`）与 `git-repo`（吸收 nop-deepwiki 方法论，消费代码仓库）。两者共用同一页面集契约、证据模型与门禁，只是证据解析方式不同。
- **显式非目标**：生成层内建 embedding/RAG（复用现有查询层）；全仓库无差别页面覆盖；GraphRAG 社区摘要；交互式问答产品形态；完整 IAM/多租户；Java server 实现（保持语言中性契约）。

### 5.2 产物布局（file-first）

```
<corpusRoot>/wiki/<target>/
  PLAN.yaml          # 页面集契约：路径锁定、所属章/机制/模块/主题、证据面、页预算
  wiki-state.yaml    # version / sourceKernel(commit|treeHash) / compileKey / pages{inputs,fingerprints,pageVersion,completedBy,completedRunId,trust}
  pages/*.md         # 生成页，永不手改
  claims.yaml        # 复用现有原子事实模型，页级归属；verified 印记由工具写
  index.md           # 从 PLAN 确定性生成
  under_review/      # 待审隔离区，提升后才进 pages/
  overrides/*.md     # 人工 delta，只在发布阶段合并，不修改 pages/
  decisions/  workitems/   # 复用现有仲裁目录
```

信任态：`draft → reviewed → published`；冲突/失效走 `conflict|stale`，与现有 `claim.status` 对齐。逐页完成清单吸收 openwiki 的 `{fingerprint, pageVersion, completedBy, completedRunId}`，但**只存在于 `wiki-state.yaml` 这一处**，不建平行账本（遵守 `docs/age-guides/doc-organization.md` 的 one-fact-one-surface）。

### 5.3 统一证据锚点

- PDF：`analyzed://<target>/pdf-page-N#chars=a-b` + `textHash`，完全复用现有 resolver 与匹配规范。
- 代码仓：`repo://<repo>@<commit>/<path>#Lx-Ly`，生成时必须能解析到该 commit 的真实文件；收尾脚本对**所有**带行号引用做全量越界校验，抽检断言做关键词命中；不可解析的远端链接降级为仓库内相对链接并记录到 `workitems/`，不静默丢弃。
- 两种锚点都进 `claims.yaml`，`summary` 永远不能作为证据。
- 锚点校验给出显式状态 `intact|moved|changed|missing|unverified`（吸收 SAG-Wiki），`moved` 可在受控相似度阈值内重定位并记录，`changed`/`missing` 进重做队列。
- 人工对 claim 只做稀疏裁决 `confirm|revise|retract`，其余字段由代码保留；`verified` 印记必须由门禁工具写入，模型不得自写（吸收 openwiki 的信任边界）。

### 5.4 生成管线 G0–G5

| 阶段 | 名称 | 职责 | 确定性/LLM |
| --- | --- | --- | --- |
| G0 | 参数裁定 | 形态判定（代码六分法 / PDF 手册形态）、输出目录、链接基准、页预算 | 确定性为主，形态人工确认 |
| G1 | 扫描发现 | outline / 章节索引 / fan-in / import 图 / 文件清单，中间物落盘 | 全确定性 |
| G2 | PLAN 契约 | 锁定页面路径与证据面，声明覆盖缺口 | 确定性 + LLM 辅助聚类（结果需人确认） |
| G3 | 按页生成 | locate-before-write；每断言带证据；符号级图；真实代码/条款摘录 | LLM 叙述，确定性模板约束骨架 |
| G4 | 门禁 | 链接可达、Mermaid 真解析（失败优雅降级）、行号全量校验 + 断言抽样、密度 WARN、index/state 一致性、compileKey 比对 | 全确定性，失败 exit-2 + 有序重做队列 |
| G5 | 发布 | 信任态提升、人工 delta 合并、写入 opt-in `wiki` chunk kind、事件/成本记账 | 确定性 + 人工裁决 |

关键纪律：**G3 的页面完成是持久边界**（吸收 openwiki），崩溃后从 `wiki-state.yaml` 续跑，不整批重生成。

### 5.5 增量与失效

```
compileKey = sha256( fixed-order JSON of {
  sourceKernelHash,        # PDF: 章节/state 内容版本；repo: commit/tree hash
  pipelineVersion,
  promptHashes,
  templateHash,            # 新增：页面骨架模板
  configSubsetHash,
  evidenceResolverVersion  # 新增：证据 URI/锚点解析规则版本
} )
```

- `__wikiCompileStatus` 给出显式 `DriftClass`：`source|pipeline|prompt|template|config|resolver`，与 sage-wiki 的分类方式对齐；多类同时变化记为 `drift`，单一变化记为 `changed`。
- 页级 `inputs → fingerprints` 映射命中受影响页面；缓存命中还要求该页所有已写产物仍存在（吸收 llm_wiki），避免人工删除后被当作最新；变更面 >20% 触发 G2 重新规划（吸收 nop-deepwiki 的 20% 阈值）。
- stale 页面/claim 进入 `workitems/wiki-rework.yaml`（按页排序），无 `decisions/` 裁决则阻断 G5 发布；`moved` 状态的锚点可机械重定位，无需人工裁决。
- 并行 G3 生成的结果按输入顺序确定性应用（吸收 sage-wiki），保证 `wiki-state.yaml` 与 sidecar 字节稳定。
- 与现有 `__compileStatus` 共用命名风格但**不复用同一个键**：索引指纹与生成指纹是两个独立可解释对象，避免"索引没变但 wiki 已失效"的混淆。

### 5.6 接口

- **CLI**：`node tools/wiki-gen/cli.mjs --source <corpus|repo> --library <id> --mode plan|generate|check|update|publish`（operator-only）。
- **Canonical 操作**：`KnowledgeWikiApi__plan` / `__generate` / `__check` / `__wikiCompileStatus` / `__publish` / `__pages`，全部遵循 `/r/{BizObj}__{method}` + `ApiResponse` + `@selection` + library 作用域 + nop 错误码；生成/发布操作需要显式 operator scope，读操作可被 agent 消费。
- **MCP**：只暴露读侧 `wiki_page` / `wiki_claims` / `wiki_status`；不让 agent 触发生成或发布，避免"模型自证"污染信任边界。
- **Console**：review 队列、页面 diff、`decisions/` 裁决入口（复用现有的人工仲裁 UX）。

### 5.7 验证策略

按 `docs/context/project-context.md` 的真实命令执行，不引入占位符：

1. **fixture 门禁回归**：构造含注入缺陷（断链、死 Mermaid、越界行号、幽灵页、缺 Sources、compileKey 漂移、已写产物被删）的样例 wiki，`check` 必须全部命中并可 CI 判定；零 LLM 五维预筛先于 exit-2 运行（吸收 sage-wiki）。
2. **证据保真**：生成页每条断言的 quote 必须 exact/normalized 命中源 span；fuzzy-only 进 workitem，不入库；锚点重定位的 `moved/changed/missing` 状态有对应测试。
3. **指纹漂移矩阵**：源变/prompt 变/模板变/配置变/resolver 变分别给出正确的 `changed|drift|incomplete` 判定、DriftClass 与受影响页面集合；并行生成结果按输入顺序应用的字节稳定性测试。
4. **契约非回归**：frozen golden `/search`、`/v1/*` 与 golden fixture 字节不变；新操作用 `@selection` 增量字段。
5. **成本与范围**：生成侧 `cost.jsonl` 对账（每个 LLM 调用一行、确定性阶段显式零成本行）；library 作用域隔离证明（不能跨库发布/读取）。
6. **真实语料烟测**：用本地 MinerU/oMLX/StartLux 对一份已入库手册跑 G0–G5，记录页面数与门禁结果；该结果是人工研究，不作为自动化基线。

### 5.8 与现有 roadmap 的关系

WG 不替换 `onboarding-roadmap.md` M3 的人工 delta 工作，而是为其提供机器生成上游。建议新增独立里程碑或 roadmap（wiki-generation-roadmap），每个 WI 一个 plan，按 `docs/age-guides/plan-authoring-and-execution.md` 执行独立审查/执行/收口审计。**触发 planning**：本设计触及新数据形状（wiki 产物 + state）、新 canonical 操作、跨包集成与 >5 文件，属于 must-plan 级别。

## 6. 吸收 / 删除：最终判定表

| 来源 | 去向 | 具体动作 |
| --- | --- | --- |
| nop-deepwiki 方法论（形态六分法、受限页面集、确定性收尾、双保险引用、内容哈希增量、诚实覆盖、拒绝清单） | 吸收 | 改写进 KMS owner 设计文档 `docs/design/wiki-generation-design.md`（当前时态），并按"重复教训 → skill prompt → check script"阶梯固化门禁 |
| `ai-dev/design/nop-deepwiki/*.md` + plan 367 | 吸收思想，文件暂留 | KMS 设计正式取代后，再在 nop-entropy 中按用户决定处置 |
| `deepwiki/nop-task/` 一个页面 | 可选吸收为 fixture | 去死链、标历史样例，仅用于 §5.7 门禁回归 |
| `deepwiki/` 其余 53 个文件 | **已删除**（2026-11-28 用户授权后执行 `git rm`） | 删除已落地；保留 `deepwiki/nop-task/overview.md` 一个页面作为历史样例，已加过时声明并移除指向已删除兄弟页的链接 |
| `.opencode/skills/nop-deepwiki/` 脚本 | 重新实现，不搬文件 | 从 git 历史恢复逻辑，按 KMS 包结构与配置重写 |
| `~/ai`、`~/sources/deepwiki` 项目 | 仅参考 | 不复制代码，只吸收模式；本项目保持单机 file-first 简洁性 |

## 7. 风险与需要人确认的决策

1. **源范围假设**：本报告假设"把 nop-entropy 的 wiki 能力迁到 KMS" = 新增 git-repo 源适配器 + PDF 源适配器并行。若用户只想要 PDF wiki 生成，§5 的 git 线应删除，nop-entropy 产物可直接删除。
2. **删除授权**：§6 的删除涉及另一个仓库的 53 个受跟踪文件，需用户明确批准后执行；AI 不自动跨仓库删除。
3. **设计正式化**：§5 目前只是分析文档内的提案。是否立即提升为 `docs/design/wiki-generation-design.md` 并更新 `system-baseline.md` L3 状态与 roadmap，需要用户确认（这属于产品范围设定）。
4. **成本预算**：LLM 生成按页调用，大语料成本不可忽略；需要先确定 operator 预算/审批策略，再决定 G3 的并行度与页上限。
5. **Java 契约**：新 canonical 操作必须语言中性；Java server 尚不存在，本轮只写契约不写 stub。

## 8. 下一步

1. 用户确认 §7 的决策 1–3（源范围、删除授权、设计正式化）。
2. 将 §5 提升为 owner 设计文档，并在同一变更中更新 `docs/architecture/system-baseline.md`（L3）与 `docs/index.md`（如新增 roadmap）。
3. 新建 wiki-generation roadmap 与 WI，按 `docs/age-guides/plan-authoring-and-execution.md` 逐 WI 立 plan、独立执行与收口审计。
4. ✅ 用户批准后，已在 nop-entropy 中删除 §6 列出的 53 个文件并保留 1 个历史样例（2026-11-28 执行）。
5. 所有实质变更按 `docs/age-guides/log-writing.md` 写入 `docs/logs/2026/`。

## 9. 参考证据索引

- KMS：`docs/analysis/2026-11-27-1300-kms-vs-bisheng-wiki-graph-ecosystem.md`、`docs/analysis/2026-11-27-1200-llamaindex-vs-nop-app-kms-deep-comparison.md`、`docs/design/kms-improvement-design.md`、`docs/architecture/system-baseline.md`、`docs/skills/common/evidence-matching.md`、`docs/roadmaps/onboarding-roadmap.md`、`docs/references/llm-wiki-family.md`、`docs/references/sage-wiki.md`。
- nop-entropy：`deepwiki/README.md`、`deepwiki/*/PLAN.md`、`deepwiki/*/meta/wiki-state.json`、`ai-dev/design/nop-deepwiki/README.md` / `00-overview.md` / `01-toolchain-absorption-design.md`、`ai-dev/plans/367-*`；git 提交 `9649db818e`（skill 删除）、`555f7a9731` / `0e67dba845`（页面 pin）、当前 HEAD `63d96422dd`。
- 外部：`~/ai/openwiki`、`~/ai/llm_wiki`、`~/ai/sage-wiki`、`~/ai/SAG-Wiki`、`~/ai/karpathy-llm-wiki`、`~/sources/deepwiki/RESEARCH.md` 及其下各生成器源码。
