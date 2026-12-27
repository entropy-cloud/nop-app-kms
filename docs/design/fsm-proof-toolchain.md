# nop 声明式 DSL 证明校验工具链（设计权威）

> **定位**：本文是 kms 内 nop 平台声明式 DSL（state-machine / task / wf）证明校验工具链的**技术设计权威**，覆盖语义模型、普查、求值与判定报告四个面。配套执行计划见 `docs/roadmaps/nop-platform-proof-completion-roadmap.md`；本文变更先于工具实现（同一事实一面）。
> **背景**：工具层现状（`tools/fsm-check.mjs`、`tools/graph-proofs.mjs`、`tools/xdsl-loader.mjs`、`tools/xml-loose.mjs`、`tools/xlang-expr-parser.mjs`，自 AGE 移交）与本设计的差距由两轮独立审查确立，记录于本仓分析文档（2026-12-20 完成能力对比与改进共识）与 nop-entropy 仓 2026-12-20 开发日志（TLC 试点全绿、实体状态轴普查、"80–90% XLang 子集可表达"范围裁决、L1/L2 方案定案）。
> **认知边界（钉死）**：判定对象是 DSL 的形式语义与声明模型，不是 Java 运行时。凡与运行时相关的结论必须经第 5 节的差分通道背书；未差分的语义陈述一律标注"语义模型下"。

## 1. 证明对象与双层口径

- **xdef 原生模型文件**：文件内容绑定 `state-machine.xdef` 的模型（erp 仓 107 个 = 4 手写含 3 守卫 + 103 机械抽取生成；nop-entropy 仓 2 个测试资源 + 3 个草稿试点）。
- **运行时装载的业务模型**：被 nop-fsm 运行时加载的模型（现状 0 个业务实例）。与上一口径是**不同的量**，普查同时报告。
- **Delta 层**：nop 定制机制的代码事实是**文件级 first-hit 替换**（`DeltaResourceStore.getResource` L124-153：tenant → `/_delta/{layer}/` 按层声明序 → base，取第一个命中的文件，不做文件叠加）；节点级合并仅在所选文件根带 `x:extends` 时走 XDslExtender/DeltaMerger（`xdef:unique-attr` 对齐 + `x:override` 封闭操作符，`xdef:final` 禁覆盖）。**一切判定与差分的对象是合并后的有效模型**；普查按 (base, 层集合) 枚举；客户 Delta 覆盖基线迁移矩阵时，基线 Bean 的关系不等于有效关系。

## 2. 托管边界（权威）

| 仓 | 承载 |
| --- | --- |
| kms | JS 侧证明工具链全部：普查、语义模型、求值器、判定报告、fsm/task/wf 检查器、通用原语（`graph-proofs` / `xlang-expr-parser` / `xml-loose` / `xdsl-loader`） |
| nop-entropy | 运行时差分 harness（nop-fsm test scope）；xdef schema 增强 |
| nop-app-erp | Bean 守卫穷举 harness（JUnit）；业务模型、证书、人工签认 |
| AGE | 仅 DSL 无关通用原语；任何 Nop 特定代码不回流 |

治理设计"不在 KMS 内实现代码解析/索引"非目标约束 KMS 知识服务（roadmap WI1，人工裁决已定）：nop-code 已提供的代码解析/索引/代码图能力一律锚点引用复用，不重复建设；本文工具链是独立离线工具链、不属于知识服务，其对声明式 DSL 模型的轻量解析不受该非目标约束，但不得重建 nop-code 的代码图能力。

## 3. `tools/fsm-lib/` 布局

| 模块 | 职责 |
| --- | --- |
| `semantics.mjs` | nop-fsm 运行时语义模型（第 4 节）；复合状态展开；输入为 Delta 合并后的有效模型 |
| `evaluator.mjs` | XLang 受限子集求值器（第 6 节）；语义表以差分真值表钉死 |
| `census.mjs` | 普查账本（第 7 节） |
| `report.mjs` | 判定报告 schema v2（第 8 节）与四态汇总 |
| `invariants.mjs` | `meta.invariants` 声明模型：shape / unknown-field / parse / unknown-ident 四类检查（I1–I3）；不做断言的模型级语义求值 |
| 既有入口 | `fsm-check.mjs` / `task-check.mjs` / `wf-check.mjs` 消费上述模块；`graph-proofs.mjs` 只承担 control 层图性质 |

现行口径（WI9 落地）：`evaluator.mjs` 提供 `xlangEq` / `evalExpr` / `evalBool`（§5(2) 语义表逐行通过；§5(2) 整数溢出行按 §6 open 登记以"已知偏差"显式标注）与 `NondomainError`（守卫位置方法调用与不可解析标识符/成员 → nondomain，§6 方向 (a)）；domain-resolver（`resolveDomains`）按 §6 契约仅识别显式 boolean 声明域；extended 判定面（`extendedChecks`，E1 守卫完全 / E2 死迁移 / E3 首匹配遮蔽 / E4 may-reachable(over) / E5 终态吸收含开边）由 `fsm-check --extended` 接线消费，`unprovable` 分型按 §8 映射 NOT-APPLICABLE。`fsm-check` 的 P1–P5 输入图改接 `normalizeModel`（嵌套复合迁移不遗漏；带 `initial` 的复合状态运行时沿 initial 下降不驻留——不入图、其迁移不可见；`onDone`/`onError`/`dead` 不入 control 图，分别属完成/异常通道与复合迁移不可见 finding 面）。

现行口径（WI4 之前的行为基线）：五检查器（`fsm-check` / `task-check` / `wf-check` / `xdsl-loader` / `xml-loose`）主入口判定统一为 `process.argv[1]` 经 `realpathSync` 后与 `import.meta.url` 比较，符号链接/相对路径调用行为不变；`fsm-check` 的方法白名单为调用方配置（`--methods <file>`，经 `verifyModel(data, name, { methodWhitelist })`），未配置时非白名单方法降为 WARN（不进入失败计数与退出码），配置后保持 FAIL。工程接线位置：上述检查器的自包含自检以 `npm run check:proofs` 为统一入口（仓库根 `package.json`），并接入 `.githooks/pre-commit` 的 `[pre-commit][proofs]` 段与 `.github/workflows/proof-checks.yml`（Node 25）；跨仓对账为本地命令 `npm run check:proofs:erp`，不进 hook/CI。

现行口径（WI14 落地）：`wf-check` / `task-check` 与 `report.mjs` 接线（domain 分别为 `wf-check` / `task-check`），逐模型产出 `checks[]` 四态判定；新不变式首版 WARN 封顶（WARN 属调用方渲染面，不进 `summary.fail` 与退出码，`fsm-check --methods` 未配置降 WARN 同款纪律）；0 字节/解析失败模型按 §8 load-failure finding 形态登记为每模型 FAIL 项。wf 图构造按声明面全量建边：step/join 的直接 `<transition>` 与 `<ref-actions>/<ref-action>` 间接指向根级 `<actions>` 的迁移（join 为多入边汇聚点，注册为图节点）；`to-assigned`/`to-empty` 运行时退出边计为活出口（口径限制：运行时语义未差分，登记于 §5 WI14 表）。task 侧 T2 检查对象为真实 `<graph>` 元素（enterSteps/exitSteps/firstStep 引用 + 显式边 `next`/`nextOnError`/`waitSteps` 上的 DAG 无环）；依赖 STEP_RESULTS 跨步骤作用域的标识符判定按 §6 机械判据降为 WARN。

现行口径（WI7 落地）：`semantics.mjs` 为行为接口库（不是判定器，不产出 verdict 四态），三个入口与封闭集如下，实现与测试共用：

```text
normalizeModel(loadXdslData) → { stateValueType, ignoreUnknownTransition, meta, states[], byId,
    stateValueIndex, edges[], findings[], unsupported[], stats }
  meta: { root: <根级 meta 值或 null>, byState: {<fullStateId>: <状态级 meta 值>} }：
    只搬运 xdsl-loader 已解析的 xjson-map，不解释内容；空安全访问器 rootMeta() / stateMeta()
    （byState 只含带 meta 的状态；状态对象本身没有 meta 字段）
  边模型统一键: { id, from, container, event, when?, target, kind }，
    kind ∈ sibling | onDone | onError | dead（复合迁移 target ∈ 自身子容器 → dead）
  findings 封闭码: duplicate-state-value | state-value-convert-error | unknown-stateValueType
                 | composite-transition-invisible
  unsupported 封闭码: always-semantics-unconfirmed
step(model, stateValue, event, opts) → 六类封闭结果集:
  { kind: 'transition' | 'ignored' | 'guard-error' | 'error:no-transition-for-event'
         | 'error:undefined-state' | 'error:unknown-state-value', from, to?, transitionId? }
  opts: { guardEval?(when, ctx), ignoreUnknownTransition? }（求值器归 WI9，本面只注入）
mergeDelta({ tenant, layers, base }) → { root: XNode, source, usedXextends, findings[], operators[] }
  文件级 first-hit 选层（tenant → layers 声明序 → base）；x:extends 单层节点合并；
  x:override 封闭操作符子集 MERGE/REPLACE/REMOVE/APPEND/PREPEND/MERGE_REPLACE（缺省 MERGE），
  其余操作符（含 MERGE_SUPER/BOUNDED_MERGE）抛 unimplemented-override；
  无 defNode 的 delta 节点缺省追加；xdef:final 被覆盖 → finding 'xdef-final-override'
```

## 4. 运行时语义模型（从 `StateMachine.java` 推导，权威）

以下每条均有运行时探针证据（2026-12-20，对本地 nop-fsm jar 执行）：

1. **首匹配**：按声明序取第一条事件匹配且守卫为真的迁移。
2. **事件等价类**：通配仅首/尾 `*`（`*`、`**` 全匹配；`*x*` 为 contains、`*x` 后缀、`x*` 前缀；`bl*k` 不匹配 `block`），其余字面 equals（`StringHelper.matchSimplePattern`：str/pattern 为 null → false）。**空字符串事件不匹配一切**：仅命中 `*`/`**` 模式与同字面迁移；迁移**无 event 属性**才是通配。
3. **无事件冒泡**：`getTransition` 只遍历"当前持有状态值的状态"的迁移；复合状态上声明的迁移对子状态内事件不可见——此类迁移是结构性死迁移，报告 finding。
4. **目标在当前状态的父容器内解析**：跨容器迁移运行时抛 `undefined-state`——报告为运行时错误边。
5. **`in=` 守卫与 `internal=true` 不被运行时求值**（无调用方）——报告"声明未求值"finding，不据此剪边或折叠迁移。
6. **`guard-error` 独立结果类**：守卫求值异常不被捕获、向上抛、实体操作失败；与"无匹配迁移"的吞没（`ignoreUnknownTransition`）或异常**不同路径**。
7. **`onDone` 从终态叶子读取**并在叶子的兄弟容器内解析；复合状态上的 `onDone` 被忽略。进入复合状态沿 `initial` 下降。
8. **无匹配**：`ignoreUnknownTransition` 为真静默吞没，否则抛异常——"守卫完全"义务的裁决依据。
9. `stateValue` 初始化查重；`always` 是普通事件串、无自动触发实现——语义模型标 `unsupported(always-semantics-unconfirmed)`，不 PASS。

## 5. 差分验收（三层，逐层比差分对象更早）

1. **装载一致性**：`xml-loose`（仿 `XNodeParser` loose 模式）与 `xdsl-loader` 的规范化结果对运行时逐文件一致；语料 = erp 107 + entropy 2 + 试点 3。
2. **求值语义差分**：XLang 语义与 JS/Java 不同（`==`/`===` 均走 `xlangEq`）。求值器实现前先把这张语义表钉死为本节权威，逐行携带稳定行 id（求值器与差分 harness 必须逐行通过此表；行的机械化数据化见 `tools/tests/xlang-semantics-table.test.mjs`）：

    | 行 id | 语义表达式/规则 | 预期结果 |
    | --- | --- | --- |
    | XLANG-EQ-01 | `"1" == 1` | false |
    | XLANG-EQ-02 | `1 == 1L == 1.0 == BigDecimal("1.00")` | true |
    | XLANG-EQ-03 | `0 == false` | true |
    | XLANG-EQ-04 | `1/2` | 0.5 |
    | XLANG-EQ-05 | 整数算术溢出 | 回绕（wrap-around） |
    | XLANG-EQ-06 | `&&` / `\|\|` | 按 JS 式真值返回操作数值 |
    | XLANG-EQ-07 | `==` 与 `===` | 同走 `xlangEq` |

    另：nop-fsm 不初始化也不更新 `<var>`（变量来自调用方 IEvalScope），故变量按"域内任意值"处理是过近似——可达性结论标注 `may-reachable`，不称"精确可达"。事件驱动口径：语义模型与差分按**字符串事件**驱动（`messageTypeProp` 对象→事件名派生不做，报告如需注明）；守卫真值判定按 JS 式真值（本 WI 语义模型只传递守卫求值的布尔结果，不求值表达式——求值器归 WI9）。
3. **执行一致性**：Java harness（entropy / erp 侧）对每个模型执行事件序列记录 `(状态, 事件) → 迁移 / 吞没 / 异常`，JS 语义模型逐项预测一致；差异逐条归因（检查器缺陷 / 语义模型缺陷 / 平台行为待确认）。

Java 侧 harness 的归属与依赖登记见 roadmap WI8 / WI12；kms 侧只登记结论指针。

### 差分 ①③ harness 契约

以下契约固定封闭键与判定语义，实现不得私改，口径变更先改本文：

- `step()` 六类封闭结果集（不得私改）：`transition | ignored | guard-error | error:no-transition-for-event | error:undefined-state | error:unknown-state-value`。
- `runtime-trace-v1`（JSON）：顶层封闭键 `{schema, xdefPath, modelPath, snapshots, steps}`；`schema` 常量 `runtime-trace-v1`；`xdefPath` 指向 `state-machine.xdef` 只读路径；`modelPath` 指向 `.fsm.xml`；`snapshots` 为 `{stateValue, expectedNormalized}` 数组（装载一致性对账用，可空数组）；`steps` 为 `{state, event, expectedKind, transitionId?, guardEvalResult?}` 数组，`expectedKind` 必属上述六类封闭集，`guardEvalResult` 布尔值用于注入 `opts.guardEval`。
- `runtime-load-diff-v1` / `runtime-step-diff-v1` 共同顶层封闭键 `{schema, runId, mode, corpusOrTrace, denominator, verdict, reason, approx, alias, witness, summary}`；`runId = rd- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`verdict ∈ proved|violated|unprovable|skipped`；`reason` 封闭集 `non-projectable|no-snapshot|empty-denominator|load-mismatch|step-kind-mismatch|transition-id-mismatch|guard-error-mismatch|bound-exceeded`；`alias` 封闭集 `none|kind-alias|swallow-vs-ignored|unknown-state-vs-undefined-state|guard-exception-vs-guard-error`；`approx ∈ exact|over|under`；`witness` 仅当 `verdict: violated` 时必带 `{state, event, expectedKind, actualKind, transitionId?}` 可由独立重放复核，`unprovable/skipped` 禁带 witness；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, aliasCount, witnessCount}`；零分母或 `snapshots: []` / `steps: []` / 缺受控轨迹一律 `verdict: skipped` + `reason: non-projectable|no-snapshot|empty-denominator`，绝不报出 `proved`；无时间戳、确定性排序、拒写 `analyzed/`。
- CLI `node tools/fsm-lib/runtime-differential-cli.mjs (load-diff --corpus <dir> --xdef <xdef> --snapshot <snapshot.json> | step-diff --trace <trace.json>) [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；`proved/skipped/unprovable` exit 0。
- ①③ 登记状态纪律：本 WI **不把 `harness-pending` 改为 `differential-green`**——真实 Java harness 归属 `nop-entropy(nop-fsm test scope)` / `nop-app-erp(WI12)` 且本仓未运行 Java harness；`docs/design/fsm-proof-toolchain.md` 差分登记 ①③ 状态保持 `harness-pending`，仅在结论指针列登记 KMS 侧受控轨迹对账报告路径与 `docs/logs/2026/12-27.md` 结论条目；状态迁移须待满足原转移纪律的跨仓结论指针出现后另行裁决。

### 差分验收登记

登记状态封闭集：`registered | harness-pending | differential-green | differential-divergent`。转移纪律：无结论指针不改状态——条目状态偏离 `harness-pending` 必须携带 `docs/logs/<date>.md` 结论条目与指针路径，回填本节后状态才生效。

语料口径（对齐 §7 census 实测）：装载一致性语料 = nop-app-erp 107 + nop-entropy 跟踪面 2 + `_tmp` 试点 2 个可装载 `.fsm.xml`；roadmap WI8 "试点 3" = 上述 2 个 `.fsm.xml` + 1 个非 `.fsm` 形态偏差文件（`creditcard-lifecycle.xml`），不产生第 3 个装载语料。

| 条目 | harness 归属 | 语料口径 | 验收判据 | 结论指针格式 | 状态 |
| --- | --- | --- | --- | --- | --- |
| ① 装载一致性 | nop-entropy（nop-fsm test scope） | erp 107 + entropy 2 + `_tmp` 试点 2（`.fsm.xml` 口径） | `xml-loose`（仿 `XNodeParser` loose 模式）与 `xdsl-loader` 规范化结果对运行时逐文件一致 | KMS 侧受控轨迹对账报告 _tmp/wi9/load.json（107/107 proved，受控快照 `tools/tests/fixtures/fsm-runtime-differential/load-snapshot.json`）+ `docs/logs/2026/12-27.md` M4-WI9 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ② 语义表钉死 | kms（本仓 `tools/tests/xlang-semantics-table.test.mjs`） | §5(2) 七行语义（行 id 全集） | table-test 对设计文档逐 id 存在性检查通过（每个 id 恰好出现一次），fixture 与表行一一对应 | 同上 | registered |
| ② 完整差分 | nop-entropy（nop-fsm test scope）+ nop-app-erp（JUnit） | 同 ① 语料 + §5(2) 语义表 | WI9 求值器逐行通过钉死表，且各仓 Java harness 差分一致、差异逐条归因 | 同上 | harness-pending |
| ③ 执行一致性 | nop-entropy（nop-fsm test scope）与 nop-app-erp（衔接 WI12，owner 指针：nop-app-erp 仓 `state-machine-proof-check.md`） | 同 ① 语料 | Java harness 记录 `(状态, 事件) → 迁移 / 吞没 / 异常`，JS 语义模型逐项预测一致 | KMS 侧受控轨迹对账报告 _tmp/wi9/step.json（受控轨迹 `tools/tests/fixtures/fsm-runtime-differential/trace-valid.json`、`tools/tests/fixtures/fsm-runtime-differential/trace-divergent.json`、`tools/tests/fixtures/fsm-runtime-differential/trace-swallow.json`，六类 step 结果与独立 witness 重放）+ `docs/logs/2026/12-27.md` M4-WI9 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |

wf/task 检查器不变式登记（WI14，转移纪律同上）：下表条目在 WI8 differential-green 前一律 WARN 封顶输出（不进 `summary.fail` 与退出码）；control 图性质（wf P1/P2/P4、task `<graph>` DAG 无环与引用解析）按 §6"对给定图精确"不属于本表，保持 FAIL 通道。

| 条目 | harness 归属 | 语料口径 | 验收判据 | 结论指针格式 | 状态 |
| --- | --- | --- | --- | --- | --- |
| ④ wf join waitStepNames 缺省图依赖推导 | nop-entropy（nop-wf test scope） | xwf 88（erp 4 + entropy 84） | 缺省 join 的等待集与图直接前驱推导一致，且与运行时调度一致（显式 waitStepNames 与推导不一致 → WARN 直至差分） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-04`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑤ wf splitType and/or 与多出边组合 | nop-entropy（nop-wf test scope） | 同 ④ | and 全评 / or 首匹配语义与多出边图判定一致（or 多目标遮蔽 → WARN 直至差分） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-05`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑥ wf on-signal↔waitSignals 对账 | nop-entropy（nop-wf test scope） | 同 ④ | 信号发出面与等待面逐模型对账（现语料发出面 0 → NOT-APPLICABLE(no-signal-emitters)） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-06`，`skipped(no-signal-emitters)`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑦ wf assignment 完整性 | nop-entropy（nop-wf test scope） | 同 ④ | assignment/actors 引用与声明对账、人工步骤 assignment 完备（heuristic，WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-07`，`assignment-heuristic`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑧ task choose/if 完全性 | nop-entropy（nop-task test scope） | task.xml 163（erp 0 + entropy 163） | choose 有 otherwise、if 有 else、case match 无恒遮蔽（WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`TFD-08`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑨ task retry/persistVars/saveState 恢复一致性 | nop-entropy（nop-task test scope） | 同 ⑧ | maxRetryCount 非负、persistVars/saveState 中断恢复语义与运行时一致（WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`TFD-09`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |

### 差分 ④–⑨ 与 Bean 守卫穷举对账契约

以下契约固定封闭键与判定语义，实现不得私改，口径变更先改本文：

- 六项差分封闭标识与判据：`WFD-04`（join `waitStepNames` 缺省图依赖推导）、`WFD-05`（splitType `and/or` 与多出边组合）、`WFD-06`（on-signal↔waitSignals 对账，现语料发出面 0 → `skipped(no-signal-emitters)`）、`WFD-07`（assignment/actors 引用与人工步骤完备，heuristic `approx=over`）、`TFD-08`（task choose 有 otherwise、if 有 else、case match 无恒遮蔽）、`TFD-09`（maxRetryCount 非负、persistVars/saveState 恢复语义与运行时一致）。
- `wf-task-differential-input-v1`：顶层封闭键 `{schema, items, guardTable?}`；`items` 为 `{id, modelPath, expected, approx?, polarity?}` 数组（`id ∈ WFD-04..WFD-07|TFD-08|TFD-09`，`expected` 为每题期望差分结果对象，`polarity ∈ safety|reach`，`approx ∈ exact|over|under`）；`guardTable?` 为 `bean-guard-table-v1` 导出（`{schema, beans, records}`，每记录 `{bean, method, state, outcome∈allowed|denied, errorCode?}`）。
- `wf-task-differential-v1` 报告顶层封闭键 `{schema, runId, mode, denominator, verdict, reason, approx, polarity, alias, witness, summary}`；`runId = wtd- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`verdict ∈ proved|violated|unprovable|skipped`；`reason` 封闭集 `non-projectable|empty-denominator|no-signal-emitters|guard-table-absent|model-mismatch|expected-mismatch|guard-mismatch|bound-exceeded`；`alias` 封闭集 `none|warn-cap-removed|assignment-heuristic|signal-emitters-empty|guard-polarity-inverted`；`witness` 仅 `verdict: violated` 时必带 `{itemId, state?, event?, expected, actual}` 可独立重放，`unprovable/skipped` 禁带；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, aliasCount, witnessCount}`；零分母/缺 model/缺守卫表一律 `skipped`，绝不报 `proved`。
- 取消 WARN 封顶：差分报告以四态 verdict + `approx`/`polarity` 门禁呈现；`violated ∧ approx:exact` 才可阻塞，其余不阻塞但如实呈现；`guardTable` 对账覆盖全部 `assertCan*` × (状态域 ∪ {null})，缺 `guardTable` 忠实 `skipped(guard-table-absent)`。
- 状态轴普查双口径（含/不含豁免）纳入 `nop-census-v1`：`census-dual-scope-v1` 为 `{schema, runId, total, withExemptions, withoutExemptions, delta}` 封闭键，`runId = cds- + sha256(canonicalJson(input))[0:16]`，两口径差值逐项可解释，禁止以单口径冒充完整。
- CLI `node tools/fsm-lib/wf-task-differential-cli.mjs (diff --input <input.json> | census-dual --input <census.json>) [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；其余 exit 0。

## 6. 求值与判定分层

- **control 层**：`graph-proofs.mjs` 五个图性质（可达、无死锁（无汇）、终态封闭、可终结、迁移 id 唯一），对**给定图**精确；图构造必须经第 4 节归一化，否则无方向保证（嵌套迁移不进图时"不可达"不可信）。
- **control 层 P1 may-reachable 口径（钉死）**：图中存在带守卫边时，守卫真值不可静态判定——可达性 PASS/FAIL 统一标 `approx=over`（may-reachable：PASS 只保证"域内任意值下可能可达"，FAIL witness 同样只是 candidate-counterexample）。witness 文本与 approx 一致化：凡 witness 声明"守卫按域内任意值处理"，approx 必须为 over，不得标 exact；图中无守卫边时 P1 仍为 exact。
- **extended 层**：变量均为有限域（boolean / 枚举 / 显式值集）时，施加守卫完全（析取永真或显式拒绝；**含死迁移与首匹配遮蔽**两种 finding）、终态吸收（对全部边含开边）、may-reachable（approx=over：守卫在显式域上枚举，结论仍是"域内存在使迁移可走的环境值"方向的过近似）；判定方式为有限域显式枚举，此时对相同性质与显式状态判定一致。
- **domain-resolver 契约（钉死；WI16 起契约启用）**：接受 var 声明中两类显式域——① 显式 `boolean` 域（`boolean` / `java.lang.Boolean`）；② WI16 显式有限值集声明（entropy state-machine.xdef `<var valueSet="csv-set">`，装载形态 Java `Set<String>` / 本仓 xdsl-loader `string[]`，字面集；entropy 侧权威注释与本条互引，任一变更同步复核）。守卫字面量反推域不权威，禁用；其余 var 一律 `nondomain:<var>`。域积上限：枚举环境数超过工具上限（1024）时 `unprovable(domain-too-large)`，不截断枚举。
- **`after` 时间迁移语义（声明层钉死，WI16）**：`after` 语义 = 进入当前状态后经过指定时长仍未被其他事件迁出则触发（XState after / SCXML delay 一致的时间迁移意图）。当前 nop-fsm 运行时不实现、schema 不声明 `after` 属性（entropy state-machine.xdef transition 注释权威钉死，与本条及 §10 互引）；检查器遇到 `after` 声明一律标 `unsupported`（不冒充可判定）。运行时实现归 fsm 运行时配套，另行立项（§10）。
- **守卫位置白名单方法近似方向（钉死）**：守卫（when）中的方法调用返回值未知 → 该守卫 `nondomain`（保守方向 (a)：不可判定即不判定，不冒充 PASS）。(b) 方向（白名单方法布尔域变量化近似）不做，留 WI8 差分背书后的后续裁决。
- **EQ-05 open 登记**：§5(2) 整数溢出行的回绕位宽为 open——求值器按 JS Number 语义实现（无固定位宽回绕），wrap 模拟待 WI8 差分确认位宽后补；差分结论回填前，求值器对该行按"已登记 open 的已知偏差"显式标注，不伪装通过。
- **其余**：`unprovable(nondomain:<var>)` 等封闭分型，不冒充 PASS。量恒等式 / 线性不变量证书、时序与活性义务、多实体与编排健全性属后续扩展面，登记于 roadmap，不在本轮封闭集内。
- **unprovable 分型映射（§8 同步）**：extended 层的 `unprovable(nondomain:<var>)` 与 `unprovable(domain-too-large)` 在判定报告中输出为 `NOT-APPLICABLE(reason)`（reason = `nondomain:<var>` / `domain-too-large`），不计入 pass，不冒充可判定。
- **公开声明口径**（对三处旧表述的替代）："control 层五图性质，对图精确；extended 层在变量均为有限域时与显式状态判定一致；其余 unprovable。"不出现无限定的"与 TLC 等价（完备判定）"。
- **现行落地（WI9，收窄版）**：extended 判定随 `fsm-check --extended` 落地（E1–E5，判定单位 = (叶子状态, 事件等价类) 域积枚举；恒假守卫死迁移与首匹配遮蔽两种 finding 补 control P5"同组全无守卫"判定的漏检面）；显式 `ignoreUnknownTransition` 吞没时 E1 记 `NOT-APPLICABLE(guard-completeness-swallowed)` 不冒充完全、E2 死迁移降级 WARN；变异类判据见 `tools/tests/extended.test.mjs`（§9.2）。
- **`meta.invariants` 消费面（I1–I3，现行落地）**：`meta` 是 xdef 的 `xjson-map`，保留键 `invariants` 是数组，每条为对象且封闭键 `{id, description, assert}`——`id` 非空且在同一 scope 内唯一，`description` 可选字符串，`assert` 非空字符串；字段名钉死为 `assert`，别名 `expression` 报 `invariant-unknown-field`。scope 为 `root` 或 `state:<fullStateId>`（递归子状态，避免跨父碰撞）。封闭 finding 集恰好四个：`invariant-shape` / `invariant-unknown-field` / `invariant-parse` / `invariant-unknown-ident`（AST identifier ∉ 声明变量 ∪ 内建作用域，与 S2 同口径，状态 id 不是标识符）。`fsm-check` 每模型每 code 有实例时恰好输出一条聚合 legacy check（I1 shape / I2 parse / I3 identifier scope），零实例完全省略（不记 PASS/NA）；`toKnowledgeReport` 把它们投影为 `scope=control`、`epistemic=proved` 的 checks。I1/I2 为 FAIL ∧ exact ∧ safety（携带封闭世界假设），经 `gateDecision` 阻塞；I3 为 FAIL ∧ under，只 advisory。声明统计始终投影为 `invariant-declarations` measured fact（`{declared, perScope}`，零声明也记录）。本面只做声明合法性、AST 解析与作用域检查，不证明断言在所有可达状态成立（模型级语义求值不在本轮封闭集内）。
- **`ignoreUnknownTransition` 互引确认（WI16）**：吞没语义的权威描述 = entropy state-machine.xdef 根属性注释（true 吞没 / false 抛 `ERR_FSM_STATE_NO_TRANSITION_FOR_EVENT`），与本节 E1/E2 降级分型及第 4 节事实 8 互引一致，两处任一变更必须同步复核另一处（WI16 已双向核对）。
- **现行验收（WI11 实测口径）**：真实语料清单（erp 4 手写 + `_tmp` 试点 2，erp 白名单 `--methods`）落地于 `tools/tests/corpus-inventory.test.mjs`（fixture 固化 + 漂移即红）：control 层 4 手写全 PASS（sal-approval P3/P4 空态、submit() 走 WARN）；extended 可判定面 = ct-contract 空守卫平凡 PASS，其余逐 var `NOT-APPLICABLE(nondomain:…)`；试点 2 为真实语料缺陷结论（approval-axis S FAIL 未声明 `audit`、creditcard-lifecycle P1/P2/P4 结构 FAIL），非判定器偏差。

## 量守恒、活性与多实体编排判定

本节为独立只读研究判定面，不改 `tools/check-model-consistency.mjs` MC-09 生产检查器的判定口径，不改 `check-report-v1` 封闭键，不写 `analyzed/`。以下契约照录 `docs/plans/analysis-capability-supremacy/2026-12-27-1720-m4-wi11-quantity-conservation-plan.md` `## Current Baseline` 钉死文本，实现不得改写；口径变更先改该 authority 与本段同步。

- 五类可判定义务封闭集：`quantity-conservation`（全域量守恒带乘子归纳不变量证书；乘子为 BigInt 有理数，零乘子不得冒充证书）、`liveness-fairness`（活性/公平/时序性质，限有限状态图上 CTL/LTL 子集的可判定片段）、`multi-entity-atomicity`（多实体交错原子性）、`authorization-segregation`（授权与职责分离）、`wf-net-soundness`（WF-net 编排健全性：可达终态、无死迁移、无死锁、良性Completed-token 消耗）。
- `obligation-input-v1` 顶层封闭键 `{schema, obligations}`；每项 `{id, kind, subject, model, claim, initial, invariant?}`，`kind` 必属上述五类，`model` 为图/多重集声明，`claim` 为规范断言，`initial` 为初始状态，`invariant?` 为量守恒候选乘子向量（`{stateKey, multipliers, balance}`）。
- `obligation-verdict-v1` 顶层封闭键 `{schema, runId, obligations, summary}`；`runId = qc- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；每行封闭键 `{id, kind, verdict, reason, approx, polarity, certificate?, witness?}`：`verdict ∈ proved|violated|unprovable|skipped`，`reason` 封闭集 `missing-model|empty-domain|bound-exceeded|non-inductive-invariant|zero-multiplier|counterexample-found|liveness-failed|atomicity-broken|segregation-violated|wf-net-unsound|unsupported-claim`；`approx ∈ exact|over|under`，`polarity ∈ safety|reach`；`certificate` 仅 `proved` 时可带（量守恒归纳证书含非负非零乘子向量与归纳步骤证明；其余类别不得带量守恒证书）；`witness` 仅 `violated` 时可带可独立重放反例（状态/迁移序列或 token 多重集），`unprovable/skipped` 禁带 witness；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, certificateCount, witnessCount}`；零分母/缺 model 一律 `skipped`，绝不报 `proved`。
- CLI `node tools/quantity-obligations.mjs --input <json> [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated ∧ approx:exact` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；其余 exit 0。

判定纪律与 WI4 四值 verdict、BigInt 精确有理数、独立 witness 重放及 WI9/WI10 `approx`/`polarity` 门禁保持一致：量守恒的归纳步骤逐边以 BigInt 有理数乘子核算 `Σ multiplier * Δbalance ≥ 0` 与守恒等式，零乘子与非归纳候选不得产出证书；所有 `violated` 反例经独立重放器 fail-loud 复核，重放不符即抛错、绝不降级输出。

## 7. 普查账本（`census.mjs` 输出，封闭键）

```yaml example
schema: nop-census-v1
generatedAt: <命令重算即变，不人工维护>
scopes: [xdef-native-files, runtime-loaded-business-models]
artifacts:
  - kind: state-machine | task | wf | xbiz | xmeta
    repo: nop-app-erp | nop-entropy
    count: <n>
    deltaLayers: [base, "<layer>..."]
    dualCount: { withExclusions: <n>, withoutExclusions: <n> }
    provenance: <命令与排除口径>
hypotheses: []   # 封闭世界假设清单：{ id, statement, verified: bool, evidence }
```

复用 nop-entropy 日志已有的业务普查（150 状态轴 → 105 Bean、"三轴分离"）作为业务面输入，不重复普查。凡"0 / 全部 / 无任何"断言必须由全量机械扫描背书。

现行落地（WI6）：`tools/fsm-lib/census.mjs` 已实现 nop-census-v1 封闭键（`validateCensus`：顶层封闭键含 `businessCensus`/`notes` 两个登记面键，kind/repo 枚举、dualCount 恒等式 withExclusions ≥ withoutExclusions、hypothesis 封闭键 `{ id, statement, verified, evidence }`），CLI 入口 `tools/census.mjs`（`--erp-dir`/`--entropy-dir` 必填，`--out` 缺省落 `_tmp/census/` 运行产物目录（可再生、不入库）；退出码 0=成功非空 / 1=语料为 0 或 schema 校验失败 / 2=参数 IO 错误）。排除口径四类：a 生成投影（target/）/ b `_tmp` 试点 / c 测试资源（保留计数）/ d `_dump` 副本——base 层计数无条件排除 `target/`、`_dump/`、`_tmp/`，且 `_delta/` 目录内容计入 delta 层不计 base（`enumerateDelta` 仅枚举证明空/非空，合并语义归 WI7）；宽口径 `withExclusions` 另含 `_dump`，仅作对照。xwf 双口径：withoutExclusions=88（erp 4 + entropy 84，检查器语料面精确值）/ withExclusions=148（另含 `_dump` 副本，对照口径）；entropy `_tmp` 试点 2 个 `.fsm.xml` 以 repo=`_tmp` 独立登记（未纳管，重跑数字可能变化），第 3 个试点文件 `creditcard-lifecycle.xml` 非 `.fsm` 后缀，登记为形态偏差。业务面常量（18 域 / 495 实体 / 150 轴 / 105 Bean / erp 退化 2 Bean）登记于 `businessCensus`，provenance 指向 nop-entropy 日志路径。roadmap 基线数字不动（88 即 excl 口径精确值）。

## 8. 判定报告 schema v2（封闭键）

```text
check-report-v1 顶层: { schema, domain, models[], summary }
models[] 每模型:      { model, checks[], summary }
checks[] 每检查:      { id, verdict, reason?, approx?, polarity?, witness?, message, assumptions?[] }
verdict 封闭四态:     PASS | FAIL | NOT-APPLICABLE(reason) | VACUOUS-BY-CONSTRUCTION(reason)
summary 满足:         applicable = pass + fail；not-applicable 与 vacuous 分别计数
approx 封闭三值:      exact（须列出所依赖封闭世界假设条目） | over | under
polarity 封闭二值:    safety（坏性质违例可靠的方向取决于 approx） | reach
witness:              仅 FAIL 且 polarity=reach 时为 candidate-counterexample（过近似下伪报可能），文本标注
```

- **非空性**：判定对象为空（如守恒矩阵全零、无终态）时 `VACUOUS-BY-CONSTRUCTION` 或 `NOT-APPLICABLE`，不记 PASS。
- **零输出即失败**：被检模型数为 0 时退出码非 0。
- 与旧 PASS/FAIL 文本输出的映射：`PASS→PASS`、`FAIL→FAIL`、`not-applicable→NOT-APPLICABLE`、结构推断属性依赖的检查→`VACUOUS-BY-CONSTRUCTION`。
- **unprovable 分型映射（WI9）**：`unprovable(nondomain:<var>)` / `unprovable(domain-too-large)` → `NOT-APPLICABLE(reason)`（reason 取分型本体），不计入 pass。
- **现行口径（WI4 落地）**：check-report-v1 已随 `fsm-check` 落地（`tools/fsm-lib/report.mjs` 承担封闭键校验、summary 恒等式与文本渲染），`graph-proofs` 五图性质输出显式四态判定；机械抽取模型的推断 final 以生成文件头部 `<!-- final: inferred -->` XML 注释为约定（xml-loose 保留注释、装载忽略），检查器对带该标记的模型把依赖推断 final 的 P2/P3/P4 PASS 改标 `VACUOUS-BY-CONSTRUCTION(inferred-final)`（approx=under），真实 FAIL 不因四态化消失。
- **load-failure finding 形态（WI14 落地）**：0 字节或解析失败的模型不静默跳过——按每模型一条 FAIL 检查登记（check id `load-failure`，message 携带失败原因），进入 `summary.fail`；任一模型存在 load-failure 即退出码 1。该 finding 属装载面判定（文件内容即证据），不依赖运行时差分。

check 通道的类别（`epistemic`）与报告信封外层归 `docs/design/knowledge-surface-epistemics.md`；本节只拥有领域判定语义与 `check-report-v1` 的形状。`fsm-check` 另经 `tools/knowledge-report.mjs` 产出 `knowledge-report-v1`（信封权威同上 §4）；`check-report-v1` 仍是合法格式。`fsm-check` 的退出码由 `tools/knowledge-report.mjs` 的 `gateDecision` 决定（只阻塞非空 `checks` 中 `proved ∧ approx: exact` 的 `FAIL`）；FAIL 文本仍全量输出。

## 9. 纪律（跨工作项）

1. **独立第二路径**：门与被检对象不得共用唯一实现；生成器兼任判据时保留独立通道至差分为零。
2. **判定完备性由测试背书**：判定器每个分支被自己的变异类证明会失败（恒假守卫、先声明的永真守卫遮蔽、嵌套状态、悬空引用）。
3. **vendor 纪律**：AGE 移交文件头注记录来源提交；上游更新走对照而非覆盖。
4. **义务充分性**：义务集对模型单元的覆盖有账可查（单位 × 是否得到 exact 非空判定）；义务登记权在人，工具只核算与建议。

## 10. 不重建清单

- 不重建 nop-fsm 运行时语义的权威（从 `StateMachine.java` 推导并差分，不另立口径）；不重建 nop-code 代码索引（锚点引用走治理链路）；不重建 TLC 差分通道（tla2tools 已打通，试点全绿，常态角色是差分验证）；Lean 语义证明按 entropy 日志定案"按需"启动，本文不排期；`after` 时间迁移实现归 fsm 运行时配套，本文只要求其语义被钉死后检查器标 `unsupported` 或纳入判定。

## 11. 开放决策（登记于 roadmap，人工裁决）

- 治理非目标"不解析代码"的范围（WI1）——已裁决：仅约束知识服务，见 §2。
- 统一遍历工具按实际误报放行（WI2，nop-app-erp M5.2）——已裁决：接受 nop-app-erp 侧结论，kms 只登记指针。
- `.fsm.xml → TLA+` 翻译器归属与排期（WI17）——已裁决：归 nop-entropy 后续立项（与 nop-fsm/tla2tools/WI16 同仓），本仓消费其产物做差分；当前维持 fsm-check 与 TLC 人工互证。义务盘点（不可判定/未判定义务清单）登记于 2026-12-20 日志 WI17 条目。
- `always` 自动触发是否实现（WI16 附带）——决定其进判定还是维持 `unsupported`。

## 验收口径

逐工作项验收见 `docs/roadmaps/nop-platform-proof-completion-roadmap.md`（WI3–WI17）；本文 §5–§8 的封闭集即各 WI 的判定依据，实现不得私改口径，口径变更先改本文。
