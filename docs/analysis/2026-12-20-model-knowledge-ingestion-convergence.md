# model-knowledge-ingestion 双实现对比与收敛设计

> Date: 2026-12-20
> Status: decision record（收敛决策与执行顺序；不承载验证细节——验证在对应计划内）
> 背景：同一 roadmap `docs/roadmaps/model-knowledge-ingestion-roadmap.md` 出现两套并行实现：
> (A) **main 分支**（commits 0529e1b / c400edd / 3dc9860 + 未提交 mk5b 在途工作）；
> (B) **worktree 分支 `roadmap/model-knowledge-ingestion`**（f20d46d..571e0c6 共 6 个交付提交 + a1ee573 收官）。
> 本文档记录逐面对比结论、收敛裁决与执行顺序，作为"智能合并取两者优点"的权威依据。

## 1. 逐面对比

| 面 | A（main） | B（worktree 分支） | 裁决 |
|---|---|---|---|
| 语料 | **nop-app-erp**（19 orm.xml，481 实体/7619 字段/293 dicts/1208 关系） | nop-entropy master（74 orm.xml，477 实体/6543 字段） | **A 胜**：roadmap 是 erp WI-F5/F6 的 KMS 侧承接，erp 语料才是意图目标；nop-entropy 只应作契约对照源 |
| M-K1/K2 摄取+审计 | `tools/ingest-orm.mjs`（533L，单文件零依赖）+ completeness-report + gap-registry（8 gaps 含 84 dangling-dict） | `tools/ingest-pipeline/src/model-ingest/`（模块化，复用 pipeline 框架）+ AU-01..06 轴（263 gaps） | **A 胜**（已入 main、erp 语料、与 erp 工具链同风格）；B 的 AU 轴设计（module-scoped 身份、delta 层归并、诚实三态）作为 A 的增强候选项登记 |
| M-K3 三源摄取 | `tools/ingest-model.mjs`（573L，同构三元组，368 triples） | `xdsl-parser` + 三 normalize + xdsl-ingest（extends 合并、delta、gen-base 分类、known-limitations） | **A 胜**（erp 语料）；B 的 x:extends 递归合并/环检测/gen-extends 诚实三态登记为增强候选（erp 语料若存在 extends 语义则需要） |
| M-K4 分析器 | `check-model-consistency.mjs`（666L）MC-01..05：view⊆xmeta（**label/mandatory 一致性**）、meta⊆orm（**类型映射+precision/scale**）、xbiz args⊆xmeta（**API 契约漂移**）、dict 注册表级、**CRUD 矛盾**；16 断言 self-test；2912 findings | `consistency/` MC-01..05：view⊆meta（widget 排除+prototype 重放）、meta⊆orm（可判定豁免规则）、api⊆meta（gen-extends 三态）、dict **定义内容级**、关系端点完整性；166+ 测试套件内 self-test；236 findings | **A 胜**（检查项与 erp WI-F6 清单逐条对齐：label 一致性、类型映射、API 漂移、CRUD 矛盾是 roadmap 明文要求，B 未覆盖）；**B 的两项增强候选登记**：MC-04 内容级校验（A 是注册表级）、关系端点完整性（A 未做） |
| M-K5 注解通道 | `ingest-annotations.mjs`（639L）：锚定 **featureId/entity/stateId**（对齐 erp `ai-annotation-protocol.md`，四源引用完整性）；FTS5 chunk（keywords 机器可过滤）；检索走通用 search 面（**无专用端点**） | `model-annotation` 知识对象 + **专用 `/v1/model/annotations` 端点 + MCP tool** + 知识包源定位聚合；内容派生身份（防重复累积） | **各有所长**：A 的锚定协议（erp 特性/状态机 ID）是正确语义，B 的专用查询端点与身份稳定经验是验收缺口（"按实体/字段 ID 检索"）的正解。裁决：以 A 为基座，A 侧 mk5b 在途工作（orm/model 包入检索 + GAP-retrieval 关闭）落地后，把 B 的"专用 ID 检索端点 + MCP tool"作为增量接入（复用 A 的 keywords 过滤面） |
| M-K6 | **无任何实现**（grep 确认：check-report/state-machine-proofs 无消费代码） | 契约 `docs/design/model-check-ingestion.md` + `check-results.ts` + `ingest-check-results.ts` + `/v1/model/checks` + MCP `model_checks` + 测试 | **B 独有，整面移植**（适配 A 的 findings 形状后）——这是 B 唯一独占交付 |
| 数据面 | gitignored `analyzed/` + **committed 快照** `docs/reports/model-knowledge-ingestion/`（5 文件） | gitignored `analyzed/`（无 committed 快照） | **A 的 committed 快照模式保留**（可 diff 可评审，符合 erp WI-F7 投影决策）；B 的产出延续该模式 |

## 2. 收裁决

1. **main 为唯一收敛基座**。B 分支的 M-K1..K5 实现不移植（避免双面），B 分支合并后按 git discipline 删除 worktree + 分支，其有价值的经验已由本文档与 `docs/lessons/05-corpus-facts-override-doc-wording.md`（B 侧产出，移植到 main）保留。
2. **从 B 移植的唯一代码面是 M-K6**（check-result 通道），但必须先适配：
   - 输入形状一：A 的 MC findings `{check, severity, code, message, backlinks:[...]}`（非 B 的 `{analyzerId,...,anchors}`）；
   - 输入形状二：erp `check-state-machine-proofs --report` JSON 投影（不变，B 已实现）；
   - 身份稳定、诚实四态语义、防御性校验沿用 B 的已验收设计。
3. **移植的前置条件**：main 当前 typecheck 失败（未提交 mk5b 在途工作在 `index.ts` 的 `manifest` 未定义 seam）且 knowledge-query 套件 2 个用例红——这是活跃工作流的中间态。**代码移植必须在 mk5b 落地、typecheck/测试恢复绿之后进行**，否则交付门（verify: test/typecheck）不可能诚实通过。
4. **增强候选（非本次合并，登记待排期）**：
   - MC-06（候选）：dict 引用**定义内容级**校验（来源 B MC-04；A 现为注册表级）。
   - MC-07（候选）：orm 关系端点完整性（来源 B MC-05；refEntityName FQCN/短名解析）。
   - B 的 AU-01 模块作用域实体身份 + delta 层归并规则，若 A 的实体清单出现同名/重声明歧义时引入。
5. **知识保留**：B 的收官日志条目与 lesson 05 随本文档一并移植到 main；B 侧 6 个计划文档不移植（实现未随行，计划随实现走）。

## 3. 执行顺序

1. 本文档落地 main（纯文档，不触碰在途工作）。
2. 【等待】A 侧 mk5b 在途工作落地（typecheck/套件恢复绿）。
3. 【计划】"M-K6 适配移植"计划（`docs/plans/model-knowledge-ingestion/`）：契约文档适配 A 的 findings 形状 + check-results 代码移植 + 查询面 + roadmap M-K6 勾选 + committed 快照；独立评审/执行/验收流程照旧。
4. 【合并】B 分支剩余价值已抽取后：`git branch -d roadmap/model-knowledge-ingestion` + `git worktree remove`（人工确认后执行）。
5. 【文档索引】`docs/analysis/README.md` 索引行（该文件当前有他人在途修改，待其落地后补）。

## 4. 与在途工作的边界

本文档与后续 M-K6 移植计划不触碰 A 侧在途文件（`tools/ingest-runtime.mjs`、`ingest-model.mjs`、`ingest-orm.mjs`、`walk.ts`、`index.ts`、`walk-packages.test.ts` 等）；`docs/reports/` 快照更新属 mk5b/M-K6 各自交付。
