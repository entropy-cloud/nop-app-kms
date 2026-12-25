---
audit-rounds: 0
---

# Roadmap：知识面与验证认识论（Knowledge Surface）

> Format rules: `docs/age-guides/roadmap-authoring.md`. Design truth: `docs/design/knowledge-surface-epistemics.md`.
> 本 roadmap 拥有"派生知识如何分类、呈现、消费"的工程化，不拥有任何领域判定语义（那是各工具 owner doc 的事）。
> 与 `nop-platform-proof-completion-roadmap.md` 的边界：那条 roadmap 证明模型与运行时语义，本 roadmap 决定这些结论以何种知识形态进入 AI 与人的决策。

## Work Item Status

### M0 — 契约基线

- [x] WI1 认识论契约落地：把 §2–§5 的类别判据、准入测试、报告信封与消费规则定稿为规范，并登记为 owner doc（Owner: `docs/design/knowledge-surface-epistemics.md`；Deliverable: 规范文本 + 信封 schema 段）
- [x] WI2 现有产物归类审计：对 fsm-check、check-model-consistency、wiki-gen gate、ingest state、claims、acceptance、gap-registry/census、golden fixtures 的每条输出标类，纠正错类并记录依据（deps: WI1；Owner: `docs/design/knowledge-surface-epistemics.md` §6）

### M1 — 信封落地与精确门

- [x] WI3 报告信封内核：共享报告模块实现 `checks/facts/signals/judgments` 四通道、稳定排序、内容身份与 `assumptions[]`；旧报告保持合法；`tools/fsm-check.mjs` 首个接入（deps: WI1）
- [x] WI4 精确门收窄：门禁只接受 `proved` + `exact` + 非空的 checks；把现有条目中属于 `measured`/`heuristic` 的输出迁出阻塞面但保留可见性（deps: WI1, WI3）
- [x] WI5 自由度账本：接入工具声明 `fixed/free/watched`；检查规则为 `fixed` 变化必须改 owner doc、`free` 变化不得触发 FAIL、`watched` 变化必须进入事实/信号面（deps: WI3）

### M2 — 事实面

- [x] WI6 派生事实提取器：覆盖率、引用闭包、普查计数、`unprovable` 原因、witness 汇总以 `facts[]` 输出，而非 finding 或散文（deps: WI3）
- [x] WI7 跨产物关联面：join model/orm/runtime/annotations/check-report/gap-registry 的独立产物，产出可查询的关联事实（如"状态无 Bean 守卫""字段展示但无 ORM 列""一个 unprovable 变量阻塞 N 个模型"）（deps: WI6）

### M3 — 供给 AI

- [x] WI8 知识对象摄取：`facts`/`signals`/`judgments` 带 `epistemic` 类别进入 KMS 知识对象存储，幂等去重（deps: WI3；Owner: `docs/design/model-check-ingestion.md`）
- [x] WI9 查询面：按 class/kind/subject/scope 过滤；AI 读事实与信号，`judgment` 只读且带 actor/rationale（deps: WI8）
- [x] WI10 决策记录：AI 裁决把所消费的 facts/signals 记为输入，类别不可由消费方改写；人工复核入口保留（deps: WI9）

### M4 — 校准与防固化

- [x] WI11 假设账本与降级演练：每条 `proved` 的假定可枚举；假定被推翻时执行 `proved → measured` 降级并留证，而不是删除或沉默（deps: WI2, WI5）
- [x] WI12 信号校准：以历史裁决为标签测量 `heuristic` 的 precision/recall，低质信号降级或移除；禁止无标签自评（deps: WI9, WI11）
- [x] WI13 反例库：每个声称 `exact` 的性质至少有一个恰好违反它的模型或输入并证明会 FAIL；造不出反例的性质降为 `unprovable`（deps: WI2, WI4）

### M5 — 收口

- [x] WI14 全链路演练与收口：选一条真实链路（check-report → KMS → AI 查询 → 裁决）产出四类混合报告，验证"只有 proved 阻塞"；同步 owner docs、验证命令、roadmap README 与开发日志（deps: WI9, WI10, WI12）

## Framework / Platform Reuse

- `docs/design/fsm-proof-toolchain.md` §8 的四态 verdict 与 `approx`/`polarity`/`witness` 是 `checks` 通道基线，不重建。
- `docs/design/model-check-ingestion.md` 已把检查结果对象化；本 roadmap 只增加 `epistemic` 分类与 `facts` 通道，不另建存储。
- `tools/knowledge-query` 的知识对象与查询面是 `facts`/`signals`/`judgments` 的承载，不新建数据库。
- `tools/check-model-consistency.mjs` 的 severity registry 是"判断显式登记"的先例，复用其 registry 形态。
- `tools/plan-status.mjs`、文档卫生脚本与 pre-commit 是结构约束，不重建。

## Current Baseline

- 已有：四态判定报告口径（`fsm-proof-toolchain`）、知识对象摄取（`model-check-ingestion`）、MC severity registry、普查与假设清单设计、gap-registry、golden 契约测试、store seam 等结构检查。
- 主要缺口：报告只有 `checks` 通道；没有统一的 `epistemic` 标注；可测事实散落在 finding、散文与 JSON 快照中；启发式与硬判定未隔离；没有升级/降级流程；没有自由度账本；`proved` 的假定多数未枚举。

## Dependency Graph

```mermaid
WI1 --> WI2
WI1 --> WI3
WI1 --> WI4
WI3 --> WI4
WI3 --> WI5
WI3 --> WI6
WI6 --> WI7
WI3 --> WI8
WI8 --> WI9
WI9 --> WI10
WI2 --> WI11
WI5 --> WI11
WI9 --> WI12
WI11 --> WI12
WI2 --> WI13
WI4 --> WI13
WI9 --> WI14
WI10 --> WI14
WI12 --> WI14
```

## Cross-Cutting

- **类别唯一权威**：分类规则只在 `docs/design/knowledge-surface-epistemics.md`；工具只能声明已登记类别，消费方不得改类。
- **诚实性**：`measured`/`unprovable` 不冒充 PASS；缺失是数据，不是错误；`judged` 必须带判断者与理由。
- **确定性**：所有报告稳定排序，时间戳不参与身份，同一输入重跑字节一致。
- **不建并行账本**：类别登记在 owner doc，工作项状态在 roadmap checkbox，计划状态在计划 frontmatter。
- **柔性/刚性配比**：刚性只守住盆地边界；启发式只做梯度；判断记录可复审。任何"把启发式变成门"的变更都按分类错误处理。

## Deep Audit Record

（空——尚无 mission 级深审轮次。）
