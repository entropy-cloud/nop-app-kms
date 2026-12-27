# 定制问答报告模板

> 用法：复制五节骨架，把每个 `TODO(AI)` 替换成结论；每节保留至少一条 `Evidence (<codes>): <path> exists|missing` 与一条 `Epistemic:` 行。
> Epistemic 只用封闭四类 `measured` / `heuristic` / `judged` / `proved`；缺证据写 `measured (state: absent|unprovable, reason: <...>)`，不写第五类。
> 引用必须指向真实文件/键/bean；路径先确认存在再写入。

## 1. 定制面归类

- 需求原文：
- 实体解析（先于匹配）：`entity-resolution=resolved|unresolved`，`entity=`、`module=`、`config-prefix=`、`action=`；`unresolved` 时追问「针对哪个实体？」且不输出 C/S 候选
- 变更模式候选（`--classify`，`epistemic: heuristic`）：
- 首选手段 / 备选手段：
- 结论：
- Evidence (K): `<path>` exists
- Epistemic: measured | heuristic | judged | proved

## 2. 定制点定位

- config key / 字典 / 凭证模板：
- bean / BizModel / action：
- Delta 点（analyzed/erp-assembly/beans.json 的 `_delta` 声明）：
- Evidence (S): `<path>` exists
- Epistemic: measured | heuristic | judged | proved

## 3. 定制步骤

- 先改哪层（源模型 / xmeta / view / Delta / 配置）：
- 要补的工件：
- 引用 guide：`erp-impl-guide/<file>` 或 `erp-dev-guide/<file>`（erp checkout 缺失时写 absent）：
- Evidence (K): `<path>` exists
- Epistemic: measured | heuristic | judged | proved

## 4. 影响面

- upgradeImpact（level / basis）：
- WI6 `tools/change-plan.mjs` 的 `F` 集合（模式 + 实体真实调用；逐项 `via` / `direction` / `epistemic` / `provenance`；缺输入写 `measured (state: absent, reason: ...)`）：
- WI8 残差指针（`tools/change-recall-benchmark.mjs`、`tools/data/change-recall-calibration.json`、`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`；D 召回与手改召回分开计分）：
- 装配依赖交叉核对（`analyzed/erp-assembly/indexes.json#beanToDependents`）：
- 升级后处置：
- Evidence (S): `tools/change-plan.mjs`、`analyzed/erp-assembly/indexes.json` exists
- Epistemic: measured | heuristic | judged | proved

## 5. 完备性证明引用

- 可引用报告（`F` 状态机证明 / `X` 模型一致性 MC-01..09）：
- 覆盖与失败数：
- 结论边界（可引用 / 不可引用）：
- Evidence (X): `<path>` exists
- Epistemic: measured | heuristic | judged | proved

## 附：负例（仅负例题）

- Verdict: config cannot absorb it → <means>
- Evidence (K): `<path>` exists
- Epistemic: measured | heuristic | judged | proved
