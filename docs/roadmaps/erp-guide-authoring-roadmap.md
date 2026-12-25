---
audit-rounds: 0
---

# Roadmap：ERP 双 Guide 证据化复核与提示词沉淀（ERP Guide Authoring）

> Format rules: `docs/age-guides/roadmap-authoring.md`. 执行指南：`docs/age-guides/roadmap-goal-execution.md`。
> 背景：`nop-app-erp/docs/age-guides/erp-dev-guide/` 与 `erp-impl-guide/` 已由 `erp-customization-qa-roadmap` WI1/WI2 交付并验收（2026-12-22）。本 roadmap 不重写它们，而是：(a) 把「如何拟制/修订这两个 guide」沉淀为两个可复用提示词；(b) 用已建成的分析工具链对两个 guide 做逐条证据化复核与增补，使 guide 内容与 registry / erp 源保持可验证一致。
> 被写对象：`/Volumes/data2/app/nop-app-erp`（独立 git 仓库，仅 WI5 明确授权写入；WI1–WI4、WI6 全程只读 erp）。
> 原理参考：`/Volumes/data2/app/nop-entropy/docs-for-ai`（只读）。

## Current Baseline（2026-12-24，只读实测）

- erp guide 已存在：`erp-dev-guide/` 11 文件（README 索引 + decision-matrix 15 行 + 8 手段 + verification-checklist 13 行）、`erp-impl-guide/` 8 文件（README + 6 配置面 + recipes 10 行）；能力权威 `nop-app-erp/docs/architecture/customization-capabilities.md`。
- `tools/customization-registry.mjs` 已 pin 这 5 类源表并 `--verify` 通过（87 entries：73 measured / 14 heuristic；行数 15/10/8/11 固定）。
- `tools/customization-qa.mjs` + 14 题问答基准 + replay/answers 校验链全绿（erp-customization-qa-roadmap 收口实测）。
- 已知弱点（来自 WI7 closure audit P2）：registry 关键词首命中存在误分类（2/5 条）、否定过滤会改变 upgrade 评级——guide 复核时不得把 registry means 列当真值，必须按提示词的 Step 1–4 交叉核对语义源。
- 两个提示词（dev-guide / impl-guide 拟制法）尚不存在。

## Work Item Status

### G1 — 提示词沉淀

- [x] WI1 两个 guide 拟制提示词落库（Deliverable: `docs/skills/common/erp-dev-guide-authoring-prompt.md` + `docs/skills/common/erp-impl-guide-authoring-prompt.md`，含证据工作流/认识论标注/验收门，注册进 `docs/skills/README.md` common 表；直接交付：文档撰写）
- [x] WI2 提示词演练（Deliverable: 各取 1 条真实定制需求端到端跑通提示词流程并产出对现有 guide 的修订建议清单，演练记录落 `docs/analysis/`；修订建议本身进 WI6 输入，不在本项实施）（deps: WI1）

### G2 — 证据化复核（只读 erp）

- [x] WI3 erp-dev-guide 逐条复核（Deliverable: decision-matrix 15 行 + 8 手段文件逐条对 registry entry、erp 源文件、delta 装配统计交叉核对，findings 按 `tool-false-positive`/`guide-stale`/`erp-defect` 分型落 `docs/analysis/` 具名记录）（deps: WI1）
- [x] WI4 erp-impl-guide 逐条复核（Deliverable: 6 配置面文件 + recipes 10 行逐条对 registry、实际启用计数、live key/路径核对，负例边界逐面验证，findings 同型落 `docs/analysis/`）（deps: WI1）

### G3 — 增补与收敛

- [x] WI5 guide 增补批次（Deliverable: 把 WI3/WI4 判定的 `guide-stale` 修进 erp guide 文件（本 roadmap 唯一授权写 erp 的项，erp 侧改动 + erp 侧自查记录）；`erp-defect` 转 erp 上游渠道登记；修后重跑 registry extract `--verify` 并给出计数变化证明）（deps: WI3, WI4）
- [x] WI6 收敛验收（Deliverable: WI2 演练建议全部被 WI5 吸收或登记为不做并写明理由；问答基准 drill + replay + answers 校验全绿；`node tools/plan-status.mjs --roadmap docs/roadmaps/erp-guide-authoring-roadmap.md` 全绿）（deps: WI2, WI5）

## Framework / Platform Reuse

- 定制面归类/定位/影响面取证：`tools/customization-qa.mjs`、`analyzed/erp-customization-registry/registry.json`、`analyzed/erp-assembly/*`（不重建）。
- 表格抽取与验证门：`tools/customization-registry.mjs`（行数 pin + `--verify`）。
- 问答验收链：14 题基准 + `benchmark-verify` + `check-answer-record`。
- 原理与平台机制解释：`nop-entropy/docs-for-ai`，guide 只引用不复述。

## Dependency Graph

```mermaid
graph TD
  WI1 --> WI2
  WI1 --> WI3
  WI1 --> WI4
  WI3 --> WI5
  WI4 --> WI5
  WI2 --> WI6
  WI5 --> WI6
```

## Cross-Cutting

- erp 仓库写入授权仅 WI5；其余工作项对 erp 只读。erp `git status` 需在 WI5 前后记录。
- registry means 列是 heuristic 信号不是真值（`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`）：复核结论以语义源交叉核对为准。
- guide 文件为 current-tense；历史与演练过程落 `docs/logs/` 与 `docs/analysis/`，不进 guide。
