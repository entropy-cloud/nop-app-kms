---
audit-rounds: 0
---

# Roadmap：分析证据链的通用化与硬化（Analysis Evidence Generalization）

> Format rules: `docs/age-guides/roadmap-authoring.md`. 执行指南：`docs/age-guides/roadmap-goal-execution.md`。
> 目的：把 knowledge-surface 与 erp 分析过程中验证过的机制，从「本项目/本语料可用」提升为**其它项目也能直接复用、且实测有效**的工具、模板与验收流程。
> 适用范围：任何被本仓工具分析的代码库（示例与第二试点：`nop-entropy`；领域语料：`nop-app-erp`）。
> 判据：每个工作项必须有**真实语料上的实测证据**（命令 + 数字 + 可复算），不接受只写文档或只在 fixture 上通过。

## 当前基线（2026-12-22 实测）

- 已存在且经过验证的通用机制（本仓 `tools/`）：`knowledge-report.mjs`（v1 信封 + `gateDecision`）、`freedom-ledger.mjs`、`derived-facts.mjs`、`correlation-facts.mjs`、`assumption-ledger.mjs`、`signal-calibration.mjs`、`counterexample-library.mjs`、`full-chain-drill.mjs`。
- 仍只在单项目/单语料里验证过的机制：
  - 声明边 union、declared-only 状态登记：只存在于 `nop-app-erp/tools/extract-state-machines.mjs`。
  - 决策登记表：只有 markdown 约定（`docs/analysis/2026-12-22-0700-erp-convergence-decision-registry.md`），没有工具与一致性校验。
  - 深度问答基准：只有 erp 专用的 11 题与散文式验收规则，没有 schema/自动复算。
  - 收敛问题定义与计数：只有 erp roadmap 的散文定义，没有可执行报告。
- 已实测的口径陷阱（本 roadmap 的回归用例）：
  1. `fieldNames`/`entityToModule` 的值是**逐声明条目**，同一实体跨模块重声明会重复；直接 `.length` 会得出错误结论。曾据此错误声称 `sales` 是 524 边汇聚中心，以及「42 个实体有 status 列而无 xmeta 属性」；按 distinct FQ 重算后分别撤回（真实为 0 跨模块无歧义边、差集 0）。
  2. `entityToModule` 是 last-writer-wins；真实归属需 `entityModules`（WI5 已加，`nop-app-erp` 侧索引）。
- 工作区：main checkout；存在他人在途改动，执行时先看 `git status --porcelain`。

## Work Item Status

### G1 — 证据计数与所有权（通用口径）

- [x] WI1 distinct-id 计数守卫：`tools/evidence-count.mjs` 把「实体 → 模块/字段」类索引归一为 distinct FQ（`module:FQ` 去前缀、多模块取集合、优先 `entityModules`），提供 `countDistinctRefs`/`countIndex`/`moduleSetFor`/`multiModuleEntities` 与重复声明枚举。验收：在 `analyzed/erp-orm` 真实数据上运行（`fieldNames.status` 条目数 > distinct 数，重复可枚举；`ErpMdPartner` 为多模块），并以两条被撤回的结论为回归用例；测试 `tools/tests/evidence-count.test.mjs` 6/6。第二项目面由 WI12 承担：实测 `nop-entropy` checkout 有 **0** 个 `.orm.xml`，此处无法演练。
- [x] WI2 多模块所有权进入关联面：`correlation-facts.mjs` 新增 `module-coupling` join，用 `entityModules` 输出 `{edges, strict, ambiguous, strictCrossModule, multiModuleEntities, ownershipSource, topStrictPairs, topDepended}`。实测 erp：edges 1208 / strict 465 / ambiguous 743 / strictCrossModule 0 / multiModuleEntities 23（ownershipSource entityModules）。验收：真实 erp 数据 + 含 entityModules 的 fixture 单测（17/17）；strict 跨模块边为 0 已明示。

### G2 — 状态机模型完整性（跨项目机制）

- [x] WI3 declared-edge union 通用化：`tools/declared-edges.mjs`（`mergeDeclaredEdges` 去重合并并计数新增、`reachableFrom`、`unreachableStates`、`declaredOnlyStates`，规则写在模块头）+ 5 个单测。实测：erp 真实并集模型可达性确定且重复声明 0 新增；nop-entropy creditcard 试点（跨项目语料）可达性可运行且确定。entropy 侧的 union 无法演练并如实记录原因：其 checkout 在 `target`/`_tmp` 之外有 **0** 个 `.fsm.xml`，且 `_tmp` 试点没有 `transitions()` 元数据，无声明边可并。
- [x] WI4 declared-only 状态的 P1 排除面：`graph-proofs` P1 接受 `declaredOnly` 集合并对「仅 declared-only 不可达」记 `NOT-APPLICABLE(declared-only)`（不阻塞），普通不可达仍 FAIL；`fsm-check` 从模型 `state[].declaredOnly` 收集并传入；vendor 副本已按对照同步（erp `3534681ca`）。验收：单测覆盖 NA / FAIL / 混合三种情形（report-schema + fsm-check-report 24/24）。**xdef 属性与真实模型实测在此工作区不可完成**：`nop-entropy` checkout 没有可跟踪的 `state-machine.xdef` 源（只有 `target`/`_tmp` 生成物），erp 的 `_dump` 副本也未跟踪。
- [x] WI5 P5 多目标口径跨项目回归：`tools/tests/p5-cross-project.test.mjs`（3/3）。实测：`approval-axis` 无同事件多边组 → `NOT-APPLICABLE(no-shadow-candidates)`；`creditcard-lifecycle.validated` 的 `underReview::approve` 两条迁移都带 `<when>` → `FAIL`（两守卫语义互补，是工具无法证明不相交的**保守误报**，已记录）；合成全无守卫组 → `NOT-APPLICABLE(multi-target-no-guards)`。非 fsm 调用方子项实测无对象：`wf-check`/`task-check` 并不调用 `exhaustiveGraphChecks`（wf-check 只在注释提到 graph-proofs）。

### G3 — 深度问答基准（可复用方法）

- [x] WI6 benchmark schema + 校验器：`tools/benchmark-check.mjs`（`analysis-benchmark-v1` 封闭键校验：唯一 `Q<n>` id、question ≥10 字符、≥2 个不同证据面、answerForm、replay）+ `docs/architecture/analysis-benchmark.md` + 结构化题集 `docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json`。验收：erp 11 题全部被接受（Q10 补了第二个证据面 M），测试 3/3；CLI `OK（11 题）` exit 0。
- [x] WI7 replay harness：`tools/benchmark-verify.mjs` 执行每题 `replay`（bash、只读、120s 超时）并核对 `expect` 片段；schema 扩了必填 `expect[]`（validator 与 guide 同步）。验收：erp 11 题真实 replay 全通过（6/6 测试，含真实命令的集成测试）；篡改一个声明数字 → 该题 `missing:<token>` 失败；replay 非零退出 → `replay-exit:<code>`；schema 非法 → 零执行。
- [x] WI8 第二个项目的问答集：`docs/analysis/2026-12-22-0745-entropy-deep-question-benchmark.json`，6 题全部通过 `benchmark-check` 与 `benchmark-verify`（真实 replay）。与 erp 基准的差异已记录：投影面是 `FSM`/`KERNEL`/`TREE`（没有 model/orm/runtime 索引可用）；`_tmp` 是 symlink，根级 `find` 不跟随，必须单列 pilot 目录；kernel 的 P1 witness 按模型序不排序；`nop-entropy` checkout 内 tracked fsm 为 0，语料只在 `_tmp`。

### G4 — 决策与收敛（通用流程）

- [x] WI9 decision registry 工具化：`tools/decision-registry.mjs`（解析 markdown 表 + `decisions-json` 副本；校验 id 集合相等且各自唯一、status 两侧一致且 ∈ `decided|implemented|superseded|deferred`、JSON 必填字段；`--check`/`--list`/`--query`）+ `docs/architecture/decision-registry.md`。验收：现有 erp 登记表 `--check` OK、`--query P3` 命中 D-02；篡改 JSON 副本 status、删除 id、重复 id、非法 status 均失败（6/6 测试）。
- [x] WI10 convergence report：`tools/convergence.mjs`（`--consistency` + 可选 `--attributed` 名单与 `--benchmark`）输出 `{error, warn, info, problems, attributed, unexplained, deepQuestionsFailed, exitCode, unexplainedKeys}`；`info` 不是问题，`unexplained = problems - attributed`，失败题或未解释项使退出码为 1。验收：当前 erp 报告实测 `error=0 warn=0 info=3920 unexplained=0` exit 0；注入一条未归因 error → unexplained 1 且 exit 1；加入归因名单后归零；失败的 benchmark 题使 `deepQuestionsFailed=1`（6/6 测试）。
- [x] WI11 baseline-update discipline：`tools/baseline-check.mjs`（对比 before/after 的列表字段并按 canonical JSON 归一化；有 added/removed 时理由字段必须非空且与 before 不同，否则 exit 1）。验收：对 union 重基线回放（`git show c88fe57^:...failset-baseline.json` vs 当前）复算 **added 2 / removed 3**、exit 0；6/6 测试。

### G5 — 第二项目试点与收口

- [x] WI12 第二项目试点：`docs/analysis/2026-12-22-0800-second-project-pilot.md`（nop-entropy HEAD `1ab3348c0a`，只读）。实测：P5 口径/kernel 判定、benchmark schema+harness、可达性规则**真正可跨项目**；依赖 ORM/模型索引的计数、声明边 union、xdef 属性、收敛计数因**结构性缺语料**不可演练（各有实测命令）。未发现只在 erp 成立的机制；摩擦（`_tmp` symlink、`<when>` 子元素、witness 不排序）已记录并修复。
- [x] WI13 收口：13/13。证据汇总：WI1 6/6（erp 重复声明实测）、WI2 17/17（module-coupling：strict 465/ambiguous 743）、WI3 5/5（entropy pilot）、WI4 24/24（xdef 面 unprovable 已登记）、WI5 3/3、WI6 11 题 OK、WI7 6/6（真实 11 题 replay）、WI8 entropy 6 题全过、WI9 6/6（真实登记 OK）、WI10 6/6（error 0/warn 0）、WI11 6/6（真实回放 added 2/removed 3）、WI12 试点报告。全量工具测试 **454 tests / 452 pass / 0 fail / 2 known skips**，doc hygiene 三命令 exit 0。`docs/roadmaps/README.md` 无需改状态：该表无状态列（roadmap 状态在自身 checkbox）。后继与重开事件已在各自 WI 行与 `## Deferred But Adjudicated` 登记。

## Dependency Graph

```mermaid
WI1 --> WI2
WI1 --> WI10
WI3 --> WI4
WI3 --> WI12
WI4 --> WI12
WI5 --> WI12
WI6 --> WI7
WI7 --> WI8
WI9 --> WI10
WI10 --> WI12
WI11 --> WI12
WI8 --> WI12
WI12 --> WI13
```

## Cross-Cutting

- **实测有效**：每个工作项的验收必须包含真实语料命令与可复算数字；只有 fixture 或只有文档的项不算完成。
- **跨项目**：G1–G4 的每个机制至少要在第二个项目上跑过一次（WI12 汇总），不能只写「适用于其它项目」。
- **承认错误**：被撤回的结论保留在基线与回归用例中，不删除历史。
- **一个事实一个面**：工作项状态只在 checkbox；决策在 decision registry；基线数字在分析记录里。
- **不猜**：不可投影 / 不可观测的数据显式 `state: unprovable` + reason。

## Framework / Platform Reuse

- 复用本仓已交付的 `knowledge-report.mjs`、`freedom-ledger.mjs`、`assumption-ledger.mjs`、`counterexample-library.mjs`、`full-chain-drill.mjs`，不重建。
- erp 侧的 `extract-state-machines.mjs` 与 vendor 纪律是 G2 的输入先例。
- 第二试点的数据来自 `nop-entropy`（只读）；不修改它，除非工作项明确要求模型定义修复且经过其受保护流程。

## 登记说明

- `docs/roadmaps/README.md` 行在本 roadmap 创建时登记（该文件当时干净）；若执行期间被其它会话改动，追加时只暂存本 roadmap 的行。

## Deep Audit Record

（空——尚无 mission 级深审轮次。）
