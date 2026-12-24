# 09-heuristic-ranking-must-be-cross-checked-against-semantic-source

## Context

erp-customization-qa roadmap（`docs/roadmaps/erp-customization-qa-roadmap.md`）交付的派生知识工具里出现了同一模式的两个实例：

1. **WI7 定制点 registry**（`tools/customization-registry.mjs`）：means 映射是"前缀 → 同名 → 关键词表首命中"的机械规则。closure audit 抓到两条非阻塞 P2：5 条升级路径条目中 2 条被首关键词命中误归到 `model-first`（应为 `eav-dyn` / `reserved-layer`）；为补救引入的关键词否定过滤又改变了 `保留层不冲突` 的升级影响评级。缓解：diagnostics 记录 + 工具头注释明示局限，未修死分类逻辑。
2. **WI11 定制问答工具**（`tools/customization-qa.mjs`）：对"采购订单新增两级审批"的演练（`docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md`）中，`--requirement` 的 5 条 K 候选全部由"客户/新增"等泛 bigram 命中（score=1），真正的结论条目反而没进候选；演练明确记录"不能把排序当结论，必须回读 registry 类别语义"。

## Lesson

**启发式排序面（关键词/bigram/首命中）只能当候选生成器，不能当结论。**凡工具输出带 `heuristic`/`score` 语义的面，消费侧（人或 AI）必须回读语义源（registry 行类别、owner doc 原文）做交叉确认，并在报告里把 measured 与 heuristic 分开标注（epistemics 纪律）。给这类工具加"语义回读"步骤或诊断输出时，宁可在工具层显式拒绝给出唯一结论，也不要让排序看起来像判定。

## Promotion path

再出现同类误用（把启发式输出当 measured 结论写进报告），按 AGENTS 规则提升为 check script：校验任何引用 registry/排序面的结论行必须带 `measured` 来源路径。
