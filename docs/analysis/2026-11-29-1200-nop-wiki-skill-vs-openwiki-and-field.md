# nop-wiki Skill 与 openwiki / 其他 Wiki Agent 的对比判定

> 日期：2026-11-29
> 范围：`~/ai/openwiki`（langchain-ai）及其 skill/agent 运行时，`~/ai` 与其他本机检出中的 wiki skill/agent，`/Users/abc/app/nop-app-kms/.agents/skills/nop-wiki/SKILL.md` 及其 CLI 支撑。
> 方法：本机源码逐项核验，带文件行号；不接受营销数据，不接受"我们有所以更强"式推断。
> 结论先行：**当前 skill 在编排层面不能超过 openwiki；在证据保真、信任边界与离线默认上真实领先；要达到整体超过，必须先补上可执行的 review 转换。**

## 1. 对比对象与路径澄清

- `openwiki` 在 `~/ai/openwiki`（langchain-ai/openwiki），其 agent 基于 DeepAgents/LangGraph：`createDeepAgent({checkpointer, backend, middleware, skills, subagents})`（`~/ai/openwiki/src/agent/index.ts:14-18,439-449,504-578`），依赖 `deepagents`（`package.json:87`）。
- 用户提到的 `deepwiki-open` / `CodeWiki` 不在 `~/ai` 下，实际在 `~/sources/deepwiki/deepwiki-open/` 与 `~/sources/deepwiki/CodeWiki/`；本项目此前调研底稿为 `~/sources/deepwiki/RESEARCH.md`。
- 其他对照：`~/ai/karpathy-llm-wiki/SKILL.md`、`~/ai/sage-wiki/skills/sage-wiki/SKILL.md`、`~/ai/llm_wiki/mcp-server/`、`~/ai/SAG-Wiki/cli/skills/sag/SKILL.md`。

## 2. 与 openwiki 的逐项判定

| 维度 | 胜方 | 证据与理由 |
| --- | --- | --- |
| 命令生命周期 | openwiki | 我们是固定 6 步线性脚本（`SKILL.md:27-51`）；openwiki 是有序页队列循环 `begin → submit_plan → next_page → submit_page → finish`，含 no-op、drift replan 与完成校验（`~/ai/openwiki/integrations/openwiki/SKILL.md:52-121`；`src/agent/repository-runner.ts:363-417`）。 |
| 规划能力 | openwiki（明显） | 我们的 `plan` 是确定性"扫描条目→一页"映射（`tools/wiki-gen/lib/plan.mjs:54-61,121-139`），设计里的"LLM 辅助聚类"未实现。openwiki 的 planner 用 `submit_plan` 设计仓库专属分类、`relatedPages`、`seedPaths`、逐页 instructions、quickstart 路由与页面删除（`src/agent/repository-prompts.ts:62-106`；`repository-runner.ts:450-543`）。 |
| 页面所有权 | openwiki | 每个 worker 独占一页，`writableWikiPages:[job.path]`，禁止委派；我们的 `runFinish` 一个循环写全部草稿，更安全但无逐页所有权语义（`tools/wiki-gen/lib/finish.mjs:159-206`）。 |
| Claim 决策 | openwiki（明显） | openwiki 稳定 claim id + 版本化证据 + 稀疏 `confirmedClaimIds/claims/retractedClaimIds`（`src/claims/guidance.ts:7-24`；`SKILL.md:158-196`）。我们自动投影 `claim-<index>-<slug>`，无稳定 id，只有 stale 上的 `accepted/rejected` 裁决（`finish.mjs:178-186`；`claims.mjs:13,157-167`）。 |
| 证据保真 | **本项目** | 字节级 `analyzed://…#chars=a-b` + 全 64-hex `textHash` + exact/normalized/fuzzy(0.8)+数字守卫 + 受控 `moved` 重定位；repo 锚点钉住 commit 与 contentHash（`tools/wiki-gen/lib/evidence.mjs:95-145,175-194,268-288`；`repo-evidence.mjs:9,63-116`）。openwiki 只有 `repo://path#Lx-Ly` 与版本哈希（`src/claims/evidence/repository/resolver.ts`；README:351）。 |
| 发布治理 | **本项目** | 必须有人类裁决文件才能 publish，拒绝未裁决草稿，人工 delta 只在发布合并（`SKILL.md:21-24,46-51`；`publish.mjs:99-153`）。openwiki 的 finish 保证页完成与快照恢复，但人工 review 是外部 CI 基础设施，不是运行时权威（README:232-237）。 |
| 失败处理 | openwiki | 有界重试、快照/跳过、限流降并发、中断盖章（`repository-runner.ts:119-130,840-922`；`agent/index.ts:694-752`）。我们刻意禁止重试：exit 2 → workitem → 停（`SKILL.md:53-59`）；代价是瞬时传输错误也变成人工工作项。 |
| 成本与恢复 | 分裂 | openwiki 有并发 1–8、重试上限、token 上限、LangSmith trace（`agent/index.ts:366-381`；README:287）；我们默认离线确定性、有成本账本，但没有预算上限。恢复能力 openwiki 明确领先：`.run.json` + `.page-manifest.json` 逐页基线（`run-state.ts:124-221`；`page-manifest.ts:332-376`）；我们设计声称逐页持久边界，但实现中 `cacheHit` 是**整页集 all-or-nothing**（`finish.mjs:135-141`），契约与代码有落差。 |
| 默认成本 | **本项目** | 默认 generate 不联网、字节稳定；`--provider llm` 需 operator 配置（`cli.mjs:67,164,166-187`）。openwiki 无离线默认。 |

**LangGraph 问题澄清**：openwiki 的 LangGraph 用法来自 DeepAgents，checkpointer 为 `SqliteSaver`（`agent/index.ts:860-868`），但**仅 chat 持久化**；init/update 用 `:memory:`，页 worker 无 checkpointer（`index.ts:943-957`；`repository-runner.ts:357-360`），源码中没有 `interrupt()` 调用。因此"护城河"不是 LangGraph 本身——**有序队列与逐页恢复是普通文件状态机，可以不用 LangGraph 重实现**；真正难复制的是中间件、流式工具事件与多轮 chat checkpoint。

## 3. 与其他 wiki skill 的对比

| 系统 | 操作数 | 证据纪律 | 增量 | 人审 | 失败恢复 |
| --- | --- | --- | --- | --- | --- |
| nop-wiki（我们） | 5 CLI + 3 只读 MCP（`SKILL.md:27-51`；design:96-97） | 最强：字节锚点 + textHash + 数字守卫 + locate-before-write | compileKey + 逐页指纹 + all-or-nothing cache | 裁决文件 + trust 态，但**无可执行 review 动词** | 原子写 + 只读拒绝 + 零重试 |
| karpathy skill | ~5（Ingest/Query/Lint/Research/Archive） | 高信号字面量 grep + locate-before-write（`SKILL.md:39-41,85`） | 无状态，全量 lint 秒级 | 人工读者 | 要求用户补贴 |
| sage-wiki | 19 MCP（`SKILL.md:28-223`） | 引用来自**编译摘要**而非原文（`SKILL.md:275`）—较弱 | compile diff / dry-run / prune | `under_review/` 提升 | 固定错误信封 + 409 冲突 |
| llm_wiki | 10 MCP | 引用答案 + source watch | Source Watch rescan | **异步 review 队列 + resolve API**（README:276-283,447-449） | 重试 3 次 |
| SAG-Wiki | 6 只读 MCP + CLI（`docs/en/mcp-tools.md:7`） | 原文段落 + 行范围 | 文件监视 | 无需（不生成页） | `sag list --json` 超时兜底 |
| CodeWiki | 8 MCP / 5 phase（`SKILL.md:42-122`） | 源文件旁路，不进 context | 模块级 git diff | 无 | Mermaid 校验重试 |
| deepwiki-open | 任务式 agent | `Sources: [path:line]()` ≥5 文件（`prompts.py:108-120`） | `wiki_cache_exists` 短路 | 无 | 有界重试 2 次后占位（tasks.py:268-279） |

**我们真实领先的维度**：证据保真（唯一具备字节级锚点与完整性校验）、叙事权与发布权分离（模型只写叙述，溯源/信任/索引由确定性工具写）、确定性门禁与有序重做队列、离线默认与成本 hygiene。

**我们明显落后的维度**：操作数与覆盖面（无 Query/Ask/Graph/Research/Archive，甚至无 `status`/`resume`）、agent 工具友好度（生成/检查/发布仅 CLI，报告是自由文本而非可分支的结构化结果）、人审界面（无 review/diff 产物）、失败恢复（零重试）、成本上限（只记账不封顶）、lint 深度（无矛盾/过期/孤儿/缺失交叉引用检查）。

## 4. 阻塞点：流水线无法端到端由 agent 驱动

`publishWiki` 只提升 `trust === reviewed` 的草稿（`tools/wiki-gen/lib/publish.mjs:130-134`），但**没有任何 CLI 动词、canonical 操作或 MCP 工具能把 trust 写成 `reviewed`**：所有写入方都写 `draft`（`lib/state.mjs:28-30`；`lib/plan.mjs:182`；`lib/finish.mjs:204`）。唯一的裁决读取是 claim 级 `decisions/claim-ruling-<claimKey>.yaml`（`claims.mjs:157-168`）。skill 第 5 步写的是"人工审阅并记录裁决"（`SKILL.md:46-47`），但没有页级裁决路径、没有 diff 产物、也没有应用裁决的工具——实际只能手改工具拥有的 `wiki-state.yaml`，这违反 one-fact-one-surface，也与 skill 宣称的"humans rule, tools execute"矛盾。

**判定：在补上可执行的 review 转换之前，本项目的 skill 不能宣称超过 openwiki 或 llm_wiki 的人审闭环。**

## 5. 要达到"超过"的优先级清单（无新外部依赖）

1. **`review` 动词（阻塞项，复杂度 S）**：读取 `decisions/page-ruling-<safe-key>.yaml`（`status: approved|rejected`、`reviewer`、`claimRefs[]`），对该草稿重跑门禁，原子写入 `trust: reviewed`；加入 `SKILL.md` 的必需动词与 `tests/skill.test.mjs`。
2. **可审阅 diff 产物（S）**：生成 `decisions/<id>-review.md`（草稿 vs `pages/`、变更锚点、`needsRuling` claims），让人工无需读 YAML 即可裁决。
3. **`--json` 结构化输出（S）**：为 `check`/`verify-evidence`/`generate`/`publish`/`review` 增加 JSON 模式，保留文本默认；让 agent 按 `WG*` / `EV*` 码分支，而不是正则解析散文。
4. **`status`/`resume` 动词（S–M）**：投影 `wiki-state.yaml` 的 compileKey、逐页 trust/completedRunId、受影响页数；把 all-or-nothing cache 升级为逐页队列（复杂度 M–L，编排收益最大）。
5. **语义/子域规划器（M）**：加入显式 `subdomains.yaml` 或 LLM `submit_plan`，产出层级分类、`relatedPages`、逐页 instructions、quickstart 路由与 PDF 手册的章节分组，替代"一条扫描记录一页"。
6. **稳定 claim id + 稀疏裁决 + 证据版本（M–L）**：规范改版只影响一个条款时，不重建整页事实账本。
7. **成本上限与有界瞬时重试（M）**：`--max-pages` / `--max-tokens` 超限写工作项；仅对 `LLM_TIMEOUT` / `LLM_CONN` 重试最多 2 次，门禁语义不变。
8. **Java 消费侧版本化契约（S–M）**：为 `PLAN.yaml` / `claims.yaml` / 裁决 / 页清单发布 schemaVersion 与 JSON 序列化，供现有 Java 兼容 canonical 操作消费——这是 openwiki 没有的差异化点。

## 6. 最终判定

- **现在能不能"超过"？** 不能整体超过。编排层面（规划、页所有权、claim 决策、失败恢复、逐页恢复、成本上限）openwiki 明显更强；人审闭环 llm_wiki 更强；lint 深度 karpathy 更强。
- **我们已经超过的**：证据保真、信任边界、确定性门禁、离线默认、与 Java 兼容 canonical 契约的可对接性。这些是 openwiki 类通用代码 wiki 不具备的。
- **最小可宣称路径**：先落地清单 1–3（review + diff + JSON），即可诚实宣称"在证据可验证性与人审可审计性上超过 openwiki"；要宣称"整体编排能力超过"，需要 4–7 全部落地。
- 本判定不修改产品范围；升级项需按 `docs/age-guides/plan-authoring-and-execution.md` 另立 roadmap/plan 并经独立审查后执行。
