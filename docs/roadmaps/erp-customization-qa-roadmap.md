---
audit-rounds: 0
---

# Roadmap：erp 定制性问答能力（ERP Customization Q&A）

> Format rules: `docs/age-guides/roadmap-authoring.md`. 执行指南：`docs/age-guides/roadmap-goal-execution.md`。
> 目标：让「**任何关于 nop-app-erp 定制性的问题**——这个需求能不能配出来、在哪里定制、用什么手段、如何做、做了会不会破坏升级、业务逻辑模型本身是否完备正确——」都能由 **KMS 工具 + AI 智能分析**给出**带证据路径的可追溯回答**，而不是靠人翻文档和 grep。
> 被分析对象：`/Volumes/data2/app/nop-app-erp`（独立 git 仓库，只在本 roadmap 明确授权的工作项里写入）。
> 配套交付（产品侧文档，已落地）：`nop-app-erp/docs/age-guides/erp-impl-guide/`（配置定制，索引 + 6 配置面文件 + recipes）、`nop-app-erp/docs/age-guides/erp-dev-guide/`（开发定制，索引 + 决策矩阵 + 8 手段 + 验证清单）；能力权威 `nop-app-erp/docs/architecture/customization-capabilities.md`。

## 问题定义（"定制问题无法回答"的可操作含义）

一个**问题**是下列之一，其余不算：

1. 定制需求归类失败：给定一条需求描述，没有工具能判定它落在哪个定制面（配置/模型/Delta/保留层/组装），或判定无证据路径；
2. 定制点索引缺失：某类可定制面（配置参数、字典、凭证模板、delta 点、beans/xlib/task、biz action）不在任何 `analyzed/` 产物或知识索引中，导致检索必然漏答；
3. 完备性/正确性主张无证明：声称"业务逻辑完备/正确"却给不出对应的机器检查结果（状态机 P1–P4/S、DAG 无环、BOM 无环、ORM 引用完整、模板借贷平衡）；
4. 已登记分析器的 `error` finding 且非工具误报；未解释的 `warn`（沿用 `erp-analysis-convergence-roadmap.md` 的口径）。

## Work Item Status

### M0 — 定制指南交付（产品侧，直接交付）

- [x] WI1 erp-impl-guide 配置定制实施指南（Deliverable: `nop-app-erp/docs/age-guides/erp-impl-guide/` 目录：README 索引 + 配置优先决策入口 + feature-flags/dictionaries/voucher-templates/master-data-config/permissions-config/deployment-config 六配置面文件 + recipes 需求映射；直接交付：文档撰写，lead 撰写并自审）
- [x] WI2 erp-dev-guide 开发定制指南（Deliverable: `nop-app-erp/docs/age-guides/erp-dev-guide/` 目录：README 索引（决策链 + 硬规则 + 两层边界 + 手段索引表）+ decision-matrix + 8 手段文件（model-first/delta-customization/reserved-layer/processor-extension/derived-fields/dynamic-models/module-assembly/tenant-overlay）+ verification-checklist；直接交付：文档撰写，lead 撰写并自审）

### C0 — 定制面基线

- [x] WI3 定制面普查：全量枚举并落 `docs/analysis/` 记录—— 业务开关 config key（grep 各域 `ErpXxxConstants` 与 service 层 `erp-*.key` 声明，含默认值与出处）； 字典 yaml 清单（279 个）与 `ext:dict` 声明点； 凭证模板实体面； delta 点清单（全仓 `_vfs/_delta/` 与 `_tenant/`）； beans/xlib/task.xml 可覆盖点； biz action 全量清单（xbiz declared actions → entity/module 映射）。每类给数量、样例路径、可定制性判定（Deliverable: `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md`；实测：config key 429 字面量下界/40 Constants、字典 300+`ext:dict` 312 引用、delta 32/tenant 0、xlib 3、task 0、beans 103、fsm 107、biz action 1376 声明/736 文件、@BizLoader 18 处业务使用；顺带修正 erp `customization-capabilities.md` 两处漂移：BizLoader 实证注记、字典计数 279→300）（deps: 无）

### C1 — 知识面摄入补齐（工具侧）

- [x] WI4 启用 delta-override 图：为 knowledge-query 配置 `nop-resources.vfs-root` 指向 erp checkout，激活 `nop-delta-override` / `nop-module-dep` 图边（当前 schema 存在但 vfs-root 未配置、图静默为空），补图导航测试证明 delta 点可从基线资源导航到（Owner: `tools/knowledge-query/` + 其 owner doc；deps: WI3）
- [x] WI5 配置面 ingest：新增 ingest 工具把 config key、字典、凭证模板结构摄入为 `analyzed/erp-config/`（参数名/默认值/声明出处/效果注释），并接入 knowledge-query 索引与 owner doc（deps: WI3）
- [x] WI6 装配面 ingest 扩展：把 beans/*.xml、xlib、task.xml、biz action→entity 全量映射纳入 ingest-model/新分析器，使"改这个动作会碰到哪些装配点"可查询（deps: WI3）

### C2 — 定制问答面

- [x] WI7 定制点决策知识库：把 `customization-capabilities.md` 决策矩阵 + 两份 guide 的手段/边界规则结构化为定制点 registry（需求类别 → 推荐定制点 → 证据路径 → 升级影响），作为派生事实入 KMS 索引；定义 report envelope 的 epistemics（哪些结论是 measured、哪些是 derived）（Owner: `docs/design/knowledge-surface-epistemics.md` 对齐；deps: WI5、WI6）
- [x] WI8 定制问答基准与回放：仿照 `erp-deep-question-benchmark` 建 customization-question benchmark（覆盖：需求归类、定制点定位、定制步骤、升级影响、完备性证明引用五类问题，含"配置做不到必须转开发"的负例），提供回放 harness 逐题记录工具+AI 的可追溯答案（deps: WI7）

### C3 — 数学分析支撑（业务逻辑完备性/正确性）

- [x] WI9 跨模型联合校验一：扩展 check-model-consistency 分析器族—— ORM↔FSM：状态机 `stateProp/stateValue` 值域 vs 字典取值域交叉比对； 模块依赖 DAG 无环性（376 个 `IErp*Biz` + Maven 依赖，拓扑排序/环检测）； BOM 循环引用静态 DFS 全量校验（deps: WI3）
- [x] WI10 跨模型联合校验二：凭证模板静态借贷平衡恒等式校验（模板行可枚举，逐模板证明 Σ借=Σ贷）+ 状态机 `meta.invariants` 不变量声明的工具链落地（schema 已预留，消费为检查器）（deps: WI3）

### C4 — AI 智能分析闭环

- [x] WI11 定制问答 agent 技能：编写可复用技能/工作流——输入自然语言定制需求 → 调用 WI4–WI6 检索与 WI7 决策知识取证 → 输出「定制面归类 + 定制点定位 + 定制步骤（引用两份 guide）+ 影响面 + 相关完备性证明结论（WI9/WI10）」的结构化报告，全部结论带证据路径；通过 WI8 基准回放作为验收门槛（deps: WI8、WI9、WI10）

## Framework / Platform Reuse

- 分析链：`tools/ingest-orm.mjs`、`tools/ingest-model.mjs`、`tools/ingest-annotations.mjs`、`tools/ingest-runtime.mjs`、`tools/check-model-consistency.mjs`（可插拔分析器族）、`tools/fsm-check.mjs` 与 `tools/vendor/proof-kernel/graph-proofs.mjs`（P1–P4+S 状态机证明，已 vendored xdef 语义）、`tools/census.mjs`、fact/derived/correlate 账本族。
- 检索面：`tools/knowledge-query/`（FTS5 trigram + 向量 RRF、deepsearch 七步 trace、MCP + REST、glossary 术语包、nop 图 `dslKind`/`nop-delta-override` schema）。
- 基准模式：`docs/analysis/2026-12-21-2318-erp-deep-question-benchmark.md` 与 `.json` 的题目/回放格式；决策记录与 gap-registry 模式。
- 产品侧知识源：`nop-app-erp/docs/architecture/customization-capabilities.md`、两份 guide、`nop-entropy/docs-for-ai/`（DeltaResourceStore / delta-customization 权威）。

## Current Baseline（2026-12-22 调研实测，只读）

- 定制面现状：8 大能力 4 项 ✅ 实证（配置驱动/保留层/模块化组装/Processor）、1 项 △（Delta：平台层 4 个运行时 delta + 测试级 delta 实证，业务级 0）、3 项 ⚠️ 未启用（EAV/nop-dyn/task.xml 编排）。
- 已索引：481 ORM 实体、368 实体三件套（xmeta/xbiz/view）、107 状态机、运行时页面/API 面。
- 已知缺口（C1 目标）：delta 点索引不存在（`nop-delta-override` 图边有 schema 但 `vfs-root` 未配置，图静默为空）；配置参数/字典/凭证模板未摄入；beans/xlib/task 未摄入；biz action 仅 220 条声明、无 action→entity 全量索引。
- 数学面现状：状态机已被证明内核覆盖至 P4+S 级（107 个，FAIL 基线固化）；跨模型联合校验（ORM↔FSM 值域、模块 DAG、BOM 环、模板平衡、`meta.invariants`）全部为潜在面，尚未工具化。
- WI3 普查补充（2026-12-22-2005 记录）：BizLoader 实为 ✅ 业务启用（18 处，E3.1 脱敏范式）——erp 权威文档漂移已修正；config key 的 429 为字面量下界，WI5 必须按 Constants 定义+消费方建全量键表。

## Dependency Graph

```mermaid
graph TD
  WI1[M0 WI1 impl-guide ✅] --> WI11
  WI2[M0 WI2 dev-guide ✅] --> WI11
  WI3[C0 WI3 定制面普查] --> WI4
  WI3 --> WI5
  WI3 --> WI6
  WI3 --> WI9
  WI3 --> WI10
  WI4 --> WI7
  WI5 --> WI7
  WI6 --> WI7
  WI7 --> WI8
  WI9 --> WI11
  WI10 --> WI11
  WI8 --> WI11
```

## Cross-Cutting

- **证据纪律**：所有"能在 X 处定制"的结论必须带文件路径与实证状态（✅/△/⚠️），不得把平台能力说成本项目实证；沿用 `customization-capabilities.md` 的实证状态注记口径。
- **只写授权面**：对 nop-app-erp 的写入限于产品文档（M0 已完成）；C1–C4 的工具代码一律写在 kms 仓库，缺陷按 `erp-analysis-convergence-roadmap.md` 的上游批次模式处理。
- **共享 checkout**：kms 与 erp checkout 均有其他会话未提交改动；写入前先看 `git status --porcelain`，只动本 roadmap 授权的文件。
- **epistemics 对齐**：WI7 的结论分级必须与 `docs/design/knowledge-surface-epistemics.md` 的 measured/derived 分类一致。

## Deep Audit Record

- 2026-12-22：roadmap 创建 + M0 两份 guide 直接交付（lead 撰写并自审，依据两个只读调研报告：erp 模型/逻辑调研、定制机制与 KMS 工具面调研；无独立 closure audit——M0 为文档直接交付，非计划交付）。
