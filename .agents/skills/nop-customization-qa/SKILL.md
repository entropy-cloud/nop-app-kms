---
name: customization-qa
description: 回答 erp 定制性需求：归类定制面、定位定制点、给出定制步骤与影响面、引用完备性证明，产出带证据路径与 epistemic 标注的报告。Use when a user asks whether or how an erp customization can be configured or developed.
---

# Customization Q&A

把一条自然语言定制需求变成可追溯的五节报告。取证助手是 `tools/customization-qa.mjs`；报告模板是 `references/report-template.md`；需求 → 变更模式分类基准是 `tools/data/change-pattern-classification-benchmark.json`（30 题，`humanScore=pending`）。erp checkout 默认 `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖），只读。

## 证据面代号

`K` registry · `C` config · `S` assembly · `M` model · `O` orm · `F` state-machine proofs · `X` model consistency。路径表由助手内置并逐条标 `exists|missing`；`analyzed/` 是 gitignored 本机数据面，缺失时诚实失败。

实体解析权威面（只读）：`analyzed/erp-model/indexes.json#bizObjToEntity`、`analyzed/erp-orm/indexes.json#entityToModule`、`analyzed/erp-assembly/actions.json`、`analyzed/erp-config/config-keys.json`。中文领域词、动作词与实体短名必须先落到这些真实 id；解析不到输出 `entity-resolution=unresolved` 并追问「针对哪个实体」，不把空集合表述为「无定制点」。

## 工作流（六步）

### Step 1 定制面归类

- 命令：`node tools/customization-qa.mjs --requirement "<需求原文>"`；变更模式归类用 `node tools/customization-qa.mjs --classify "<需求原文>"`。
- 期望：先输出 `entity-resolution=resolved` + `entity=` / `module=` / `config-prefix=` / `action=`，再输出每面最多 5 条 `K <id> means=<m> epistemic=<e> score=<n> source=<file>` / `C key=<key> score=<n>` / `S bean=<id> score=<n>`；全空时输出 `no-candidates`。未解析实体输出 `entity-resolution=unresolved` 与「针对哪个实体？」且 C/S 面为空。
- `--classify` 输出 `pattern=<id> epistemic=heuristic score=<n> reason=<...>`（五类 `change-pattern-v1` 候选，未匹配 `pattern=unresolved`）；机械回放用 `node tools/customization-qa.mjs --classify-benchmark tools/data/change-pattern-classification-benchmark.json`，只输出 `agreement` 与 `humanScorePending`，**不自评 measured 准确率**。
- 四需求自验收：`node tools/customization-qa.mjs --four-requirements`（§2.7 四组中文需求 C/S 面非空且与实体一致）。
- 归类看 `means` 与 `alternatives`；精确场景用 `--min-score 2` 收窄。

### Step 2 定制点定位

- 命令（需求对应 WI8 题时）：`node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --question Qn`
- 命令（否则，Delta 点取证）：`node -e "const S=require('./analyzed/erp-assembly/beans.json');const d=S.files.filter(f=>f.file.includes('_delta'));console.log('delta-files='+d.length+' delta-beans='+d.reduce((a,f)=>a+f.beans.length,0))"`
- 期望：报告第 2 节有 `Evidence (...)` 行；Delta 实测 `delta-files=28 delta-beans=29`。
- 不要引用 `index-data/kb.sqlite` 的图计数：该索引可能早于 WI4，旧索引返回 0 是 stale，不是“无 delta”。

### Step 3 定制步骤

- 命令：`sed -n '1,60p' "${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/<registry.source.file>"`
- 期望：读到具体章节；配置类问题进 `erp-impl-guide/`，开发类问题进 `erp-dev-guide/`（决策矩阵先看 `decision-matrix.md`）。
- erp checkout 缺失时写 `measured (state: absent, reason: erp checkout missing)` 并停止，不编造章节号。

### Step 4 影响面

- 命令：`node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --question Qn`（第 4 节由工具生成，无需 `TODO(AI)`）；补充 registry 口径用 `node -e "const R=require('./analyzed/erp-customization-registry/registry.json');const S=require('./analyzed/erp-assembly/indexes.json');console.log('dependents='+Object.keys(S.beanToDependents).length)"`。
- 期望：第 4 节必须同时引用 WI6 `tools/change-plan.mjs` 的 `F`（逐项 `via`/`direction`/`epistemic`）、WI8 残差指针（`tools/change-recall-benchmark.mjs` + `tools/data/change-recall-calibration.json`，分开计分、残差 553 须读代码）与 `S.beanToDependents`；任一输入不可用时写 `measured (state: absent, reason: <...>)`，不省略、不编造。

### Step 5 完备性证明引用

- 状态机问题：引用 `F=analyzed/erp-orm/check-reports/state-machine-proofs.json`（`summary.total/fail`）。
- 模型/凭证模板问题：引用 `X=analyzed/erp-model/consistency-report.json`（MC-01..09）与 `meta.invariants`（I1–I3），命令：
  `node tools/fsm-check.mjs /Volumes/data2/app/nop-app-erp/app-erp-all/_dump/nop-app/nop/schema/biz/state-machine.xdef $(find /Volumes/data2/app/nop-app-erp/state-machines -name '*.fsm.xml')`
- 期望：逐模型 `PASS/FAIL/NOT-APPLICABLE` 行与 `总计失败项: <n>`；必须递归取文件（顶层 4 个 + `generated/` 103 个 = 107，shell glob 不递归会漏检）。退出码 2 或 `[fsm-check]` 投影错误是 measured 失败，照实记录，不得声称完备。

### Step 6 报告

- 命令：`node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --question Qn`
- 按 `references/report-template.md` 填五节，保留每节 `Evidence (<codes>): <path>` 与 `Epistemic:` 行；第 4 节替换全部 `TODO(AI)` 为 WI6/WI8/S 引用或诚实 absent；负例必须给 `Verdict: config cannot absorb it → <means>`。
- 命令 `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill` 复验全部题。

## Epistemic 规则（封闭四类）

- `measured`：可机械计算（JSON 行、replay 输出、计数）。
- `heuristic`：命名/相似度推断，必须带 confidence 与 reason。
- `judged`：人工/AI 判断，必须带 actor 与 rationale。
- `proved`：只在有封闭结构推导（schema/状态机/恒等式）时使用。
- 没有 `not-evidenced` 这一类别：缺证据写作 `measured (state: absent|unprovable, reason: <...>)`。

## 诚实性规则

- 缺证据必须显式 `absent`/`unprovable`，不得省略或编造。
- `heuristic` 必须给理由；不得使用 `PASS`/`FAIL` 判定词。
- 引用必须指向真实文件/键/bean；写进报告前先确认路径存在。
- 负例必须给出 `Verdict`，且 `means` 与 replay 输出一致。

## 验收

```bash
node --test tools/tests/customization-qa.test.mjs
node tools/customization-qa.mjs --four-requirements
node tools/customization-qa.mjs --classify-benchmark tools/data/change-pattern-classification-benchmark.json
node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill
node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json
node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json
```

## 分类准确率边界

30 题分类基准带正确模式标签与证据面，供人工逐题打分；`humanScore` 全部为 `pending`。人工 30 题打分基线尚未完成，AI 归类准确率仍为**未评**；`--classify-benchmark` 只做预测与标签的机械回放并输出 `agreement`，不得把 `agreement` 或启发式候选写成 `measured` 准确率。

## 反模式

- 把 `heuristic` 说成 `measured`。
- 只给散文不给路径。
- 把 `_dump` 的业务内容当证据（xdef/schema 是输入，不是业务证据）。
- 把运行时生成的动作当源码声明。
- 编造 `absent` 结论（没查就写“没有”）。

## 可检索性边界

`/search` 的 kind 白名单尚未登记 package chunk；本技能直接读 `analyzed/` JSON，不假设 `/search` 能检索到它们。
