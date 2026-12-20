---
audit-rounds: 0
---

# Roadmap：nop 声明式 DSL 证明校验完善（工具链 v2）

> Status: active
> 设计权威：`docs/design/fsm-proof-toolchain.md`（语义模型、普查、求值、报告 schema 的唯一权威；实现不得私改口径）。
> 取代关系：本文取代未入库草案 `nop-dsl-proof-check-roadmap.md`——该草案 M1/M2（AGE 通用原语沉淀、状态机校验与 erp 103 模型全量抽取）已交付并勾选，M3/M4（task/wf 检查器）由本文 WI3 / WI14 吸收，M5 接线由 WI5 吸收，M6 非目标在本院 Current Baseline 重申。草案文件待其作者确认后归档（人工决定，本文不代为删除）。
> 背景事实：nop-entropy 仓 2026-12-20 开发日志（TLC 试点全绿、150 状态轴普查、"80–90% XLang 子集可表达 / 10–20% 保留 Processor 层"裁决、L1/L2 方案定案）；本仓分析文档（2026-12-20 能力对比与改进共识，含运行时探针证据）。跨仓事实均以散文引用，不作为仓内链接断言。
> 回答"是否需要补充工具"：需要——缺的是普查、运行时语义模型、求值器、task/wf 检查器补全与 Bean 守卫对账（见设计权威 §3），不是更多检查器变体。托管边界见设计权威 §2。

## Work Item Status

### M0 — 裁决与前置（决定后续全部排序）

- [x] WI1 裁决：治理设计非目标"不在 KMS 内实现代码解析/索引"的范围——仅约束知识服务，还是约束全仓（两案并列；结论回写 `docs/design/nop-platform-knowledge-governance-design.md` 修订说明与 `docs/design/fsm-proof-toolchain.md` §2；deps: 无；**ask-first**）——已裁决：仅约束知识服务，nop-code 能力一律锚点复用；见设计权威 §2 与 2026-12-20 日志。
- [x] WI2 裁决：nop-app-erp `entity-state-machine-bean.md` §4 M5.2——统一遍历工具（守卫穷举候选形态）按实际误报放行（erp 侧人工裁决，本 WI 只登记结论与指针；deps: 无；**ask-first**）——已接受并登记于设计权威 §11 与 2026-12-20 日志。

### M1 — 能跑且不假绿（小改动，先行）

- [x] WI3 task/wf 检查器补全：括号修复使既有 `--self-test` 可运行（`node --check` 现失败于两文件末尾）；W1 步骤唯一在收集期记录重名（现步骤入 Map 后重名不可触发）；主入口判定统一为 realpath 后比较（`fsm-check.mjs` 现经符号链接仓库根调用时零输出、退出码 0）；白名单外置为调用方配置、未配置降 warn（deps: 无；Owner: `docs/design/fsm-proof-toolchain.md` §3）
- [x] WI4 判定报告四态化：按设计权威 §8 落地 `PASS / FAIL / NOT-APPLICABLE(reason) / VACUOUS-BY-CONSTRUCTION(reason)`，汇总满足 `applicable = pass + fail`；抽取器对推断属性打标（`final: inferred`、`initial: inferred`——现 31/103 生成模型无 final 而 P4 记 PASS）；nop-app-erp 检查器改为消费共享判定内核（消除 1,189 行单体的内核复制，同模型两侧 FAIL 集必须一致）（deps: WI3；Owner: `docs/design/fsm-proof-toolchain.md` §8）
- [x] WI5 工程接线：三检查器进 `package.json` scripts、pre-commit、CI，并登记进 `docs/context/project-context.md` Verification Commands（kms Hard Rule 8 的真实命令唯一来源）；`docs/design/flow-overview.md`（现为未填模板）写入"状态机 / task / wf 证明面"一节（deps: WI3 WI4）

### M2 — 普查驱动（先量后证，决定 M3–M5 的范围）

- [x] WI6 `tools/census.mjs` 普查账本（schema = 设计权威 §7）：双层口径 × Delta 层枚举 × 每计数双口径（含/不含排除）；复用 nop-entropy 日志已有状态轴普查（150 轴 → 105 Bean、"三轴分离"）作业务面输入；按普查结果重排 M3–M5 的 WI 顺序或写明理由（deps: WI1；Owner: `docs/design/fsm-proof-toolchain.md` §7）

### M3 — 与 nop-fsm 运行时语义对齐

- [x] WI7 `tools/fsm-lib/semantics.mjs` 语义模型：按设计权威 §4 九条运行时事实推导归一化（含复合状态展开、`guard-error` 独立结果类、`always` = unsupported）；输入为 Delta 合并后的有效模型（deps: WI3 WI6；Owner: `docs/design/fsm-proof-toolchain.md` §4）
- [x] WI8 三层差分验收（设计权威 §5）：① 装载一致性（语料 = nop-app-erp 107 + nop-entropy 2 + 试点 3）；② 求值语义差分（§5 语义表钉死为权威）；③ 执行一致性。Java 侧 harness 归 nop-entropy（nop-fsm test scope）与 nop-app-erp，本 WI 在 kms 登记依赖与结论指针（deps: WI7；**跨仓协调**）

### M4 — 判定升级（受 M8 约束）

- [x] WI9 求值器与 extended 层（收窄版）：设计权威 §6；变量为 boolean/枚举有限域时施加守卫完全（含死迁移与首匹配遮蔽——现恒假守卫与被永真守卫遮蔽的死迁移均漏检，已由故障注入实验证实）、终态吸收、may-reachable；`unprovable(nondomain:<var>)` 不冒充 PASS（deps: WI7 WI8 WI16；WI16 交付前本 WI 限 boolean/枚举字面域与 control 层；Owner: `docs/design/fsm-proof-toolchain.md` §6）
- [x] WI10 声明修订同步：本文 §Current Baseline、nop-app-erp `state-machine-proof-check.md` 的"与 TLC 等价"段、AGE 通用原语头注（若仍含旧表述）统一替换为设计权威 §6 的三层公开声明口径（deps: WI9；**跨仓文档修订**）
- [x] WI11 真实语料验收：nop-app-erp 4 个手写模型（现 3/4 通过 `fsm-check`，`sal-approval` invoke 非白名单 FAIL）+ 3 个试点模型逐个列出可判定 / `unprovable(nondomain)` / 空检查清单与计数入 plan；仅合成 fixture 不算通过（deps: WI9）

### M5 — erp Bean 守卫 ↔ 模型对账（Java 侧为主）

- [ ] WI12 动态穷举守卫表：nop-app-erp 侧 JUnit harness 对 105 个 Bean 反射枚举 `assertCan*(String)` × 状态域 ∪ {null}（主源码 370 个守卫方法，均单 String 参数、无实例字段/时间/上下文引用，AST 扫描确认），产出动态关系 D 与 `target(action)`；异常按错误码类型化；D 相对 Bean 守卫表 exact、相对系统方向不定（Processor 追加守卫）——表述按此钉死（deps: WI2 WI4；Owner: nop-app-erp `state-machine-proof-check.md`）
- [ ] WI13 双向对账与模型重生成：`transitions()` 表 ↔ D 双向差异清单；生成模型改由 D 生成（`provenance: dynamic`），`final` 取 `terminalStatuses()`/`isTerminal` 显式声明（现由"无出边"推断导致 P2/P3 空检查，且 1200 字符窗口把全部状态误标"可逆终态"）；3 个数据依赖目标（`retry`/`checkAvailability`/`recordResult`）识别隐藏变量或标 `target-external`；现有手写矩阵测试作为独立第二路径保留至差分为零（deps: WI12）

### M6 — task / wf 语义升级

- [ ] WI14 wf/task 检查器语义级升级：wf 侧 `<join>` `waitStepNames`（缺省按图依赖自动分析）与 `splitType` 配平、`on-signal` 发出 ↔ `waitSignals` 对账、assignment 完整性；task 侧 graphMode DAG 无环、choose/if 完全性、retry/allowFailure/补偿对齐、persistVars+saveState 恢复一致性；每条不变式先经 WI8 差分确认才允许 FAIL；全量 88 xwf + 162 task.xml 按 WI4 四态口径报告（deps: WI4 WI7 WI8）

### M7 — 知识治理数据面（机制 → 数据）

- [ ] WI15 状态机/流程模型、证据、判定报告登记为知识对象，走 `requirement —implements→ anchor ←verifies— test-result` 链（复用 `tools/knowledge-query` 既有链路）；依赖策略文档后续项 WI17（nop-code 导出摄入）/ WI18（XDSL 语料与 Delta 索引）；指纹缺席期用本地内容哈希并明示非 nop-code 指纹；验收 = `traceabilityChain` 对 N/105 Bean 非空（`absent` 模式锚点）+ 真实 gaps 报告（deps: WI1 WI13；**依赖对方 roadmap**）

### M8 — 平台侧（nop-entropy，Protected Area plan-first）与未决点

- [ ] WI16 xdef 增强：`<var>` 有限值集声明（WI9 extended 层可判定的前提，现 `type="generic-type"` 无法表达）；`<invariant>` 登记面（或等价 sidecar 约定）；`after` 语义定义（实现归 fsm 运行时配套，另行立项）；`ignoreUnknownTransition` 语义（吞没 vs 异常）写入检查器文档（deps: 无；Owner: nop-entropy `state-machine.xdef`；**plan-first**）
- [x] WI17 裁决：`.fsm.xml → TLA+` 翻译器的归属与排期（entropy 日志列为后续工具项，当前人工对照；TLC 试点与 `fsm-check` 互证已全绿，本 WI 只补自动化通道的决定）（**ask-first**）——已裁决（2026-12-20 人工确认）：翻译器归 nop-entropy 后续立项（与 nop-fsm/tla2tools/WI16 同仓），本仓消费其产物做差分，当前维持 fsm-check 与 TLC 人工互证；义务盘点见 2026-12-20 日志 WI17 条目。

## Framework / Platform Reuse

- nop-fsm 运行时是语义唯一权威；语义模型与差分从 `StateMachine.java` 推导，不另立口径。
- entropy 日志的状态轴普查与"80–90% / 10–20%"范围裁决直接复用。
- TLC 工具链已打通（tla2tools v1.8.0，试点全绿）；`fsm-check` 与 TLC 互为印证，常态角色 = 差分验证。
- AGE 通用原语已随其提交 `08d0b4f` 移交至 `tools/`；vendor 头注记录来源提交。
- nop-app-erp 三层测试义务（矩阵完备性 / 四方对照 / 回归）与 Bean"无状态可穷举"契约是 M5 的既有基础，M5 是层 1 的机械化而非新方法。

## Current Baseline

- `tools/`：`fsm-check.mjs`、`xdsl-loader.mjs`、`xml-loose.mjs`、`xlang-expr-parser.mjs`、`graph-proofs.mjs` 在位；`task-check.mjs` / `wf-check.mjs` 语法错误待 WI3；`fsm-lib/` 空目录待 WI7。
- 证明对象现状：nop-app-erp 107 个 xdef 模型文件（4 手写含 3 守卫 / 103 无守卫投影）、运行时装载业务模型 0 个、105 个 Java 状态机 Bean（守卫方法未进模型）、nop-entropy 2 测试模型 + 3 草稿试点；task.xml 162 / xwf 88。
- 现行能力（公开声明口径，权威 `docs/design/fsm-proof-toolchain.md` §6）：control 层五图性质，对图精确；extended 层在变量均为有限域时与显式状态判定一致；其余 unprovable；extended 判定（WI9 收窄版 E1–E5）随 `fsm-check --extended` 落地。历史裁决引用（不重排）：离线双层 = 穷举完备检查（L1）+ Lean 全称证明（L2 按需）；Dafny 层取消。非目标保留：`after` 实现（需 fsm 运行时配套）、孤儿事件 lint、nop-rule 决策表完备性、task/wf 的 TLC 时序性质验证。

## Dependency Graph

```mermaid
WI1 --> WI6
WI2 --> WI12
WI3 --> WI4 --> WI5
WI3 --> WI7
WI6 --> WI7
WI7 --> WI8 --> WI9 --> WI10
WI9 --> WI11
WI16 --> WI9
WI4 --> WI12 --> WI13
WI4 --> WI14
WI7 --> WI14
WI8 --> WI14
WI1 --> WI15
WI13 --> WI15
```

## Cross-Cutting

- **托管边界**：JS 侧证明工具链在本仓；Java 侧 harness 在 nop-entropy / nop-app-erp 的 test scope；AGE 只保留 DSL 无关原语。
- **独立第二路径**：门与被检对象不得共用唯一实现；生成器兼任判据时保留独立通道至差分为零。
- **封闭世界假设显式化**：普查封闭性声明逐条登记"已核验/未核验"（schema `hypotheses`）。
- **报告纪律**：四态 + `approx`/`polarity`/`nonVacuous`；零模型被检查时退出非 0；`proved` 只出现在 exact 且非空判定上。
- **双口径计数**：含排除与不含排除同时报告；"0 / 全部"断言必须由全量机械扫描背书。
- **自治级别**：WI1 / WI2 / WI17 = ask-first；WI16 = plan-first（xdef 属平台核心受保护区，见 nop-entropy 仓 AGENTS.md Protected Areas）；其余默认 implement，执行前按 `docs/context/project-context.md` 验证命令核对。

## Deep Audit Record

（空——尚无 mission 级深审轮次。）
