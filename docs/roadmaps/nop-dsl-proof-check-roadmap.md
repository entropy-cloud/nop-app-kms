# Roadmap：Nop DSL 声明式证明校验框架（fsm/task/wf 三层 xdef 检查器）

> Status: active
> Scope: 通用框架沉淀至 `~/app/attractor-guided-engineering-template/tools/`；Nop 平台特定检查器落地本仓 `tools/`；业务验证在 nop-app-erp 执行
> 背景分析: nop-entropy `ai-dev/analysis/2026-12/2026-12-20b/2026-12-20c`；nop-app-erp `docs/architecture/state-machine-proof-check.md` §5.4 四层 DSL 裁定

## 1 目标与证明能力声明

为 Nop 平台的声明式 DSL（state-machine.xdef / task.xdef / wf.xdef）建立统一的穷举完备性校验框架。
对有限状态空间，穷举检查与 TLC 对相同性质的 model checking 等价（完备判定），
**框架不依赖 SMT/定理证明器**；TLC 与 Lean 是可选的进阶验证通道（见 20b 分析）。

## 2 通用/特殊 分类裁定

| 组件 | 分类 | 落点 | 理由 |
|---|---|---|---|
| `xml-loose.mjs` 宽松 XML 解析/规范化 | 通用 | age tools | 与 Nop 无关的 XML 能力 |
| `xlang-expr-parser.mjs` 表达式 AST 解析 | 通用 | age tools | JS 子集语法，非平台语义 |
| `graph-proofs.mjs` 穷举图证明核心（P1–P5） | 通用 | age tools | 有限图上的完备判定，DSL 无关 |
| `xdsl-loader.mjs` xdef 类型化装载 | **Nop 特定** | 本仓 tools | xdef 域语义（var-name/csv-set/xjson-map/xpl-fn…）是平台核心概念 |
| `fsm-check.mjs` 状态机完备性入口 | 混合 | 入口+语义规则在用方仓库；通用核心在 age | 守卫白名单/状态字面量规则属业务侧 |
| `task-check.mjs` 任务编排校验 | **Nop 特定** | 本仓 tools | task.xdef 语义（graphMode/retry/persistVars/choose/if） |
| `wf-check.mjs` 人工工作流校验 | **Nop 特定** | 本仓 tools | wf.xdef 语义（start/step/transition/assignment/join） |
| 业务模型（*.fsm.xml / *.task.xml / *.xwf） | 业务 | 用方仓库（nop-app-erp 等） | 业务知识本身 |

## 3 Work Items

### M1 通用框架沉淀（age）——已完成
- [x] `graph-proofs.mjs` 从 fsm-check 抽出（参数化：states/initial/finals/edges/hasGuard）
- [x] fsm-check 重构为委托调用；10/10 测试保持全绿

### M2 状态机校验（age + 用方仓库）——已完成
- [x] age：xml-loose / xlang-expr-parser / fsm-check + 测试 10/10
- [x] nop-app-erp：`state-machines/`（4 个手工模型）+ `state-machines/generated/`（105 Bean 机械抽取 103 模型）
- [x] `tools/check-state-machine-proofs.mjs` 一键校验（含 --self-test），957+36 项检查通过

### M3 任务编排校验（本仓）——已完成
- [x] `tools/xml-loose.mjs`、`tools/xlang-expr-parser.mjs` 从 age 供应商化（头注标注来源）
- [x] `tools/xdsl-loader.mjs` 平台装载器（同上）
- [x] `tools/task-check.mjs`：T1-T7 全部实现（步骤唯一/graphMode 引用/表达式 AST 解析/标识符解析/retry 合法/saveState-persist 一致性）
- [x] --self-test 3/3（绿模型 + 重复步骤/未声明标识符/表达式错误/graphMode 悬空引用全部抓出）
- [x] nop-entropy 真实样例验证：DemoTask v1.task.xml → ALL PASS

### M4 人工工作流校验（本仓）——已完成
- [x] `tools/wf-check.mjs`：W1-W4 + P1/P2/P4 全部实现（步骤唯一/startStep 引用/悬空 to-step/可达性/无死锁/end 可达/assignment 提示）
- [x] --self-test 3/3（绿模型 + 悬空 to-step/孤立步骤/不可终结全部抓出）
- [x] nop-entropy 真实样例验证：parserSimple v1.xwf → ALL PASS

### M5 nop-app-erp 验证接线——部分完成
- [ ] ERP `package.json` 增加 `check:nop-dsl`（调用本仓 task-check/wf-check + 状态机校验链）
- [ ] ERP 现有 `check:state-machine-proofs` 全绿回归
- [ ] ERP task.xml / xwf 业务文件落地（待业务采纳决策后建模，本 roadmap 不阻塞）

### M6（非目标登记）
- 时间迁移 after（fsm 运行时定时器配套）、孤儿事件 lint（StateMachineValidator）、
  nop-rule 决策表完备性检查（信用额度/价格策略计算规则）、task/wf 的 TLC 时序性质验证——
  均登记为后续独立工作，不在本 roadmap 内。

## 4 验收标准

- age 测试全绿（含回归）；kms 三检查器 --self-test 全过
- nop-entropy 真实样例（DemoTask、parserSimple v1.xwf）全过
- nop-app-erp 全量状态机校验回归全绿（107 模型）
- 每个检查器的失败输出可定位（模型/位置/原因）
