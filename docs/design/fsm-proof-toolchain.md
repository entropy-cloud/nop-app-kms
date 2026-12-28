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

### 真实真值输入与 provenance（M7-WI23）

本节钉死差分登记 ①③④–⑨ 的真实真值输入契约、provenance 侧账字段与跨仓 ask-first 门；既有 WI9/WI10 封闭契约（`runtime-trace-v1` / `runtime-load-diff-v1` / `runtime-step-diff-v1` / `wf-task-differential-input-v1` / `wf-task-differential-v1`）照录不变，本节不私改其键与判定语义。

**bean-guard-table-v1（KMS 侧真实守卫真值表，封闭键）**

- 顶层封闭键 `{schema, beans, records}`；`schema` 常量 `bean-guard-table-v1`；`beans` 为非空字符串数组；`records[]` 封闭键 `{bean, method, state, outcome, errorCode?}`，`state ∈ string|null`，`outcome ∈ allowed|denied`，`errorCode` 仅 `denied` 且源记录携带字符串错误码时携带（`allowed` 不得带 `errorCode`）。
- erp 源格式 `erp-state-machine-guard-table/1`（`D.json`，顶层 `{schema, generatedBy, segments, beans}`）→ `bean-guard-table-v1` 机械转换规则：`beans` = 源 `beans[].bean` 全限定名去重后按 UTF-8 序排序；每条源记录（`{status, action, outcome, errorCode?, errorCodeParams?}`）→ `{bean: 源 bean 全限定名, method: action 原名, state: status（null 保持 null）, outcome, errorCode?}`；`errorCodeParams` 不入封闭键、丢弃；`denied` 无字符串 `errorCode` 的源记录忠实地转为不带 `errorCode` 的 `denied` 记录（守卫对账 `indexGuardTable` 的 invalid 面按既有契约只约束 `assertCan*` 方法域）；records 全集按 `(bean, method, state(null 在前), outcome)` UTF-8 序确定性排序，输出无时间戳。
- 源完整性：逐 `segment` 对 `segment.file`（erp 仓根相对路径）字节做 sha256 校验，与 `segment.sha256` 不一致即 fail-loud exit 2；执行中源文件字节变化即 exit 2；**KMS 侧按原样消费 `D.json`，不得为再生守卫真值而实跑 erp 仓 `mvn`（erp harness 实体归属 erp 仓，重新生成属独立 ask-first）**。
- provenance 侧账（独立文件，不入 `bean-guard-table-v1` 封闭键、不入 runId 哈希）：封闭键 `{schema:'bean-guard-provenance-v1', runId, source, erpHead, erpHeadCommand, segments, records}`；`source` 记录所消费 `D.json` 的绝对路径、整体 sha256 与文件 mtime；`erpHead` 为转换时实测 `git rev-parse HEAD`；`runId = bg- + sha256(canonicalJson(转换产物))[0:16]`。
- 转换输出落 `tools/data/fsm-runtime/`，拒写 `analyzed/`；重跑逐字节一致。

**真实轨迹/快照 provenance 侧账字段**

- 真实 `.fsm.xml` 语料、xwf/task 模型、采集轨迹的 provenance 字段：`erpCommit` / `entropyHead`（采集时实测 sibling 仓 `git rev-parse HEAD`）、采集命令、模型逐文件 sha256 与 file:line 证据；provenance 走侧账文件，**不入 runId 哈希**（runId 仍为输入 canonicalJson 哈希前缀，无时间戳）。
- sibling 读操作必须带 observed-HEAD 溯源：预期 pin（执行时钉定）与实测 HEAD 不一致 → fail-loud exit 2，不静默换基线。

**真实 ④–⑨ 判定边界（声明面）**

- 真实语料 ④–⑨ 判定是**声明面机械判定**：`expected` 由声明面机械推导（显式声明 ↔ 图推导互证），heuristic 项（WFD-07 assignment、含 or 多目标的 WFD-05）与 ④/⑨（WFD-04/TFD-09）如实标 `approx: over`——④（与运行时调度一致）与 ⑨（恢复语义与运行时一致）的**运行时一致性子句保持 `harness-pending`**，真实语料 verdict 只覆盖声明面，不得声称运行时一致性已差分。
- ③ `signalEmitters` 发出面为 0 时忠实 `skipped(no-signal-emitters)`；守卫表穷举对账只对 `assertCan*` 方法域生效，erp 真实守卫表为状态机 action 面（无 `assertCan*`），穷举域为空时不冒充运行时守卫差分。

**跨仓 ask-first 门**

- 运行时差分 harness（nop-fsm test scope）归 nop-entropy，Bean 守卫穷举 harness（JUnit）归 nop-app-erp；KMS 不重写、不搬移 Java harness 实体。真实装载快照与 step 轨迹采集必须发生在 entropy 仓，属 ask-first/plan-first：未经批准时 KMS 侧只产出契约与 harness 提案（`_tmp/wi23/entropy-harness-proposal/` 为提案 staging）；实体落仓与 `mvn` 执行须经 lead/人批准；批准落仓路径必须使用全新 entropy worktree + 新分支（基于 pin 的提交，一目录一分支），entropy master worktree 仅只读。未批准时诚实输出 `skipped(non-projectable)`，①③ 登记状态保持 `harness-pending` 不动。

**真实装载/轨迹采集 harness 设计（entropy nop-fsm test scope，正式设计；已落仓 `wi23-fsm-runtime-harness` 分支 `nop-utils/nop-fsm` 模块 `io.nop.fsm` test scope）**

- **文件**：`nop-utils/nop-fsm/src/test/java/io/nop/fsm/` 下 3 个 test-scope 新增文件、零既有文件改动：`FsmRuntimeTraceHarness.java`（共享采集实现：语料枚举、严格装载、规范化视图、事件矩阵、真实 `StateMachine` 分类、产物写出）、`FsmRuntimeTraceCollector.java`（JUnit 5 `@Test` 采集入口）、`ExportTraceCli.java`（`--corpus <dir> --xdef <file> --out-dir <dir>`，复用同一采集实现）。
- **装载**：`CoreInitialization.initialize()` 后，对语料（递归 `.fsm.xml`、`corpusRel` UTF-8 序，107 个）先 `XNodeParser` loose 解析，再以 erp `_dump` 的 `state-machine.xdef` 走真实 `DslModelParser.parseWithXDef` 得 `StateMachineModel`。erp `_dump` xdef 未声明 `transition/description`（entropy 现行 xdef 已声明）；harness 仅在内存中删掉该 xdef 未声明的 `transition/description`（不进 normalizedView、不进运行语义），其余节点原样严格校验，不回写语料；装载失败记 `loadFailures`（非空不得声称 107/107，CLI exit 1）。
- **snapshots**：逐个声明 state（实测 424）一条 `{stateValue, expectedNormalized}`，`expectedNormalized` 与 KMS `normalizedView(model, stateValue)` 同形（`stateValue`/`stateValueType`/`ignoreUnknownTransition`/`states`/`edges`/`findings`/`unsupported`/`stats`）。
- **steps / 事件矩阵**：逐叶子 state × 事件等价类代表（声明事件按 `StringHelper.matchSimplePattern` 口径选可命中代表；本语料无通配，代表即字面事件）＋ 全不匹配探针 `__wi26_no_match__`，再每模型一条不存在 stateValue 探针（`__WI26_NO_SUCH_STATE__` × 矩阵首事件 → `error:unknown-state-value`）。守卫统一空绑定上下文（`IEvalContext` 取空，`getEvalScope() == null`），`guardEvalResult` 缺省省略。`expectedKind` 由真实 `StateMachine.transit` / 私有 `getTransition` 的实测结果映射：正常 → `transition`＋该迁移 `transitionId`；`ignoreUnknownTransition` 无匹配 → `ignored`；守卫求值异常 → `guard-error`；无匹配 → `error:no-transition-for-event`；目标解析失败 → `error:undefined-state`；未知 stateValue → `error:unknown-state-value`。
- **六类封闭集之外**：空绑定下 `<invoke>` 等动作抛 xlang 异常（如 `nop.err.xlang.exec.call-func-fail`）既非守卫异常也非迁移，六类封闭集无对应类；harness 不伪造 `expectedKind`，不把该 `(state,event)` 写进 `trace.steps`，只在执行 log/plan Deviations 登记精确格并计数（实测全语料唯一格：`sal-approval.fsm.xml` 的 `UNSUBMITTED`×`submit`；steps 2364 = 格数 2258 − 1 + 107 探针）。WI27 若要把此类纳入契约须另改 §5 六类封闭集。
- **产物**：`ExportTraceCli` 与 JUnit 写同一组产物到 `--out-dir`（默认 KMS `_tmp/wi23/traces/`）：`load-snapshot.json`（`runtime-load-snapshot-v1`）、107 个 `<corpusRel 的 / 换 __>.trace.json`、`manifest.json`（`wi23-trace-manifest-v1`，封闭键与语义见 §5「差分 ①③ harness 契约」）。trace `xdefPath`/`modelPath` 与 manifest `xdef`/`corpusDir` 绝对；`loadSnapshot`/`stepTraces` 为相对 traces 目录的 basename。无时间戳、确定性排序；双跑（JUnit+export 或两次 export）逐字节一致。采集前后复算 xdef＋语料的输入 sha256，漂移 fail-loud exit 2（此时不写产物）；`mvnCommand` 记 canonical harness-test 命令。
- **运行命令**：`mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector -Derp.fsm.corpus=/Volumes/data2/app/nop-app-erp/state-machines -Derp.fsm.xdef=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef -Dwi23.trace.out=/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces`（在 worktree 根；三属性默认值同此）。导出：先 `mvn -q -pl nop-utils/nop-fsm test-compile dependency:build-classpath -Dmdep.outputFile=/tmp/wi23-cp.txt`，再 `java -cp "nop-utils/nop-fsm/target/test-classes:nop-utils/nop-fsm/target/classes:$(cat /tmp/wi23-cp.txt)" io.nop.fsm.ExportTraceCli --corpus <dir> --xdef <file> --out-dir <dir>`（classpath 必须含 `target/test-classes` 与 `target/classes`）。
- **落仓纪律**：全新 entropy worktree + 新分支（`git worktree add <path> -b wi23-fsm-runtime-harness <pinned-commit>`，一目录一分支），master worktree 只读；落仓文件仅 test scope 新增，不触碰任何既有 Java。
- **验收与状态迁移**：KMS 侧 `runtime-load-diff` / `runtime-step-diff` 以真值重判 ①③；判定结论经 `docs/logs/<date>.md` 结论条目 + 指针回填差分登记表后，①③ 方可按转移纪律迁出 `harness-pending`（迁 `differential-green` 或 `differential-divergent` 逐边归因）。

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
- `runtime-load-snapshot-v1`（JSON，KMS `loadDiff` 的受控装载快照）：`{schema:'runtime-load-snapshot-v1', corpus, xdefPath, models}`；`models` 为 `{<corpusRel>: {expectedNormalized}}`，`expectedNormalized = normalizedView(model)`（顶层 `stateValue: null`）；`corpus`/`xdefPath` 为绝对路径；`loadDiff` 另接受可选 `note`。
- `wi23-trace-manifest-v1`（`_tmp/wi23/traces/` 下的 `manifest.json`，采集清单）封闭键 `{schema, xdef, corpusDir, loadSnapshot, stepTraces, entropyHead, entropyBase, erpCommit, mvnCommand, sha256, inputs, loadFailures}`：`stepTraces` 是 UTF-8 排序的 trace 文件名数组（basename）；`sha256` 为 `{loadSnapshot, <trace 文件名> → 64-hex}` 输出面复算；`inputs` 为 `{xdefSha256, models: {<corpusRel> → 64-hex}}` 输入面复算；`entropyHead` 是 harness 提交后 worktree HEAD、`entropyBase` 是受控基座 `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`、`erpCommit` 是采集时实测 erp HEAD（均 40-hex）；`mvnCommand` 是 canonical harness-test 采集命令；`loadFailures` 是 `{modelPath, reason}` 数组，非空即装载失败、不得声称 107/107。路径约定：manifest `xdef`/`corpusDir`、trace `xdefPath`/`modelPath` 为绝对路径；`loadSnapshot`/`stepTraces` 相对 traces 目录。输出无时间戳、确定性排序；采集前后复算输入 sha256，漂移 fail-loud exit 2。
- `runtime-load-diff-v1` / `runtime-step-diff-v1` 共同顶层封闭键 `{schema, runId, mode, corpusOrTrace, denominator, verdict, reason, approx, alias, witness, summary}`；`runId = rd- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`verdict ∈ proved|violated|unprovable|skipped`；`reason` 封闭集 `non-projectable|no-snapshot|empty-denominator|load-mismatch|step-kind-mismatch|transition-id-mismatch|guard-error-mismatch|bound-exceeded`；`alias` 封闭集 `none|kind-alias|swallow-vs-ignored|unknown-state-vs-undefined-state|guard-exception-vs-guard-error`；`approx ∈ exact|over|under`；`witness` 仅当 `verdict: violated` 时必带 `{state, event, expectedKind, actualKind, transitionId?}` 可由独立重放复核，`unprovable/skipped` 禁带 witness；`summary` 封闭键 `{total, proved, violated, unprovable, skipped, aliasCount, witnessCount}`；零分母或 `snapshots: []` / `steps: []` / 缺受控轨迹一律 `verdict: skipped` + `reason: non-projectable|no-snapshot|empty-denominator`，绝不报出 `proved`；无时间戳、确定性排序、拒写 `analyzed/`。
- CLI `node tools/fsm-lib/runtime-differential-cli.mjs (load-diff --corpus <dir> --xdef <xdef> --snapshot <snapshot.json> | step-diff --trace <trace.json>) [--strict] [--out <path>]`：usage/缺输入/封闭键错/`--out` 写 `analyzed/` exit 2；`violated` 且 `--strict` exit 1（不带 `--strict` 输出报告 exit 0）；`proved/skipped/unprovable` exit 0。
- `harness13-truth-rejudge-v1`（提交内真值重判台账 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`；CLI `node tools/fsm-lib/runtime-truth-rejudge.mjs --traces <dir> --out <path> | --check <path> [--traces <dir>]`）：顶层封闭键 `{schema, runId, manifestSha256, traceCount, scope, loadDiff, stepDiff, kinds, coverage, differences, conclusion}`；`schema` 常量 `harness13-truth-rejudge-v1`；`runId = hrj- + sha256(canonicalJson(除 runId 外的全文))[0:16]`（无时间戳、确定性）。`manifestSha256` 为 manifest.json 字节 sha256；`traceCount` 为 `manifest.stepTraces.length`；`scope` 封闭 `{corpusDir, models, note}`，`corpusDir` 取 manifest，`models = traceCount`，`note = 'erp state-machines only; nop-entropy 2 + _tmp pilot 2 not in WI26 truth, not rejudged'`（green 只对 erp 107 真值面成立）。`loadDiff` 为 runtime-load-diff-v1 报告原文。`stepDiff` 封闭 `{total, verdict, summary, steps, rows}`：`total = rows.length`；`rows` 按 manifest.stepTraces 顺序逐 trace 记 `{trace, runId, verdict, denominator, approx, alias, reason, witness, summary}`（`summary` 为该 trace stepDiff 报告的 summary）；`summary` 按 row 的 verdict 计数 `{total, proved, violated, unprovable, skipped}`；`steps` 为各 row.summary 的 `{total, proved, violated, unprovable, skipped}` 之和；`verdict` 聚合：任一 violated → violated，否则任一 unprovable → unprovable，否则任一 skipped → skipped，否则 rows 非空且全 proved → proved，空 → skipped。`kinds` 为六类 `STEP_KINDS` 各 `{expected, proved}`：`expected` 为全部 trace.steps 的 expectedKind 计数，`proved` 只累计 verdict=proved 的 row 的步。`coverage` 封闭 `{leafEventCells, recordedCellSteps, probes, outOfVocabularyCells, missingCells[], guardErrorSteps, guardEvalResultInjected, approxOverReports}`：`leafEventCells` 为逐 trace 叶状态 ×（边事件 ∪ no-match 探针事件）格数；`recordedCellSteps` 为 trace.steps 减去 unknown-state 探针；`probes` 为探针步数；`outOfVocabularyCells = leafEventCells - recordedCellSteps`；`missingCells[]` 逐格 `{trace, state, event}` 列出声称格中未进入六类 steps 的格；`guardErrorSteps` 为 expectedKind=guard-error 的步数；`guardEvalResultInjected` 为任一 step 带 guardEvalResult；`approxOverReports` 为 approx=over 的 stepDiff row 数。`differences` 对每个非 proved row 记一条 `{trace, runId, verdict, witness, attribution}`（report 级；stepDiff 每 trace 至多首个 witness，不逐格枚举；attribution 记该 row 的 verdict/reason 与重放路径）。`conclusion = {load, step}`，值域 `differential-green | differential-divergent | harness-pending`：loadDiff.verdict proved → green / violated → divergent / 其他 → pending；stepDiff.verdict 同理；step 的 green 还须满足计数对账 `sum(kinds.expected) === steps.total` 且 `sum(kinds.proved) + 非 proved rows 的 steps === steps.total`，否则降为 harness-pending。CLI：生成 exit 0；`--check <ledger>` 同输入复算逐字节一致 exit 0、不一致 exit 1；缺 manifest / 缺 trace / IO 错 / `--out` 写 `analyzed/` / `--check` 读 ledger 失败 exit 2；拒写 `analyzed/`、无时间戳。`wi23-trace-manifest-v1` 的 12 键/类型/provenance 全文校验只由共享 reader `tools/fsm-lib/runtime-trace-manifest.mjs` 实现（`readTraceManifest` 只读不写文件）：封闭 12 键；`xdef`/`corpusDir` 绝对路径；`stepTraces` 等于 traces 目录 `*.trace.json` 全集、basename 且 UTF-8 排序去重；`sha256` 键集 `{loadSnapshot} ∪ stepTraces` 且逐文件字节复算；`inputs` 封闭 `{xdefSha256, models}` 且 xdef 与语料逐字节复算；`loadFailures` 必须为空；`entropyBase` 等于 pin `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`；`entropyHead`/`erpCommit` 40-hex；`mvnCommand` 非空。gate 与 rejudge 同用该 reader；manifest 非法在 gate 走 `traces: invalid: <reason>` 的 skipped/harness-pending 路径，绝不报 proved。
- ①③ 登记状态纪律：nop-entropy nop-fsm test scope 的真实 harness 已落仓（branch `wi23-fsm-runtime-harness`）、WI26 采集真值、WI27 以 runtime-load-diff / runtime-step-diff 重判并按本节转移纪律把 ①③ 迁为 `differential-green`（台账 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json` runId `hrj-85457618ba07cc39`；结论条目 `docs/logs/2026/12-28.md` WI27）。green 只覆盖 WI26 erp 107 真值面（load 107/107 proved；step 107 rows / 2364 steps 全 proved；六类外唯一格显式记为 `outOfVocabularyCells=1`，3 个 guard-error 报告 approx over）；nop-entropy 跟踪面 2 + `_tmp` 试点 2 不在 WI26 manifest 语料内、未重判，保持 `harness-pending`，不作 green 主张。条目状态偏离 `harness-pending` 必须携带 `docs/logs/<date>.md` 结论条目与可复算指针。

### 差分验收登记

登记状态封闭集：`registered | harness-pending | differential-green | differential-divergent`。转移纪律：无结论指针不改状态——条目状态偏离 `harness-pending` 必须携带 `docs/logs/<date>.md` 结论条目与指针路径，回填本节后状态才生效。

语料口径（对齐 §7 census 实测）：装载一致性语料 = nop-app-erp 107 + nop-entropy 跟踪面 2 + `_tmp` 试点 2 个可装载 `.fsm.xml`；roadmap WI8 "试点 3" = 上述 2 个 `.fsm.xml` + 1 个非 `.fsm` 形态偏差文件（`creditcard-lifecycle.xml`），不产生第 3 个装载语料。

| 条目 | harness 归属 | 语料口径 | 验收判据 | 结论指针格式 | 状态 |
| --- | --- | --- | --- | --- | --- |
| ① 装载一致性 | nop-entropy（nop-fsm test scope） | erp 107（WI26 真值；WI27 重判）；nop-entropy 跟踪面 2 + `_tmp` 试点 2 不在 WI26 manifest 语料内、本次未重判 → 保持 `harness-pending`，不作 green 主张 | `xml-loose`（仿 `XNodeParser` loose 模式）与 `xdsl-loader` 规范化结果对运行时逐文件一致 | `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json` runId `hrj-85457618ba07cc39`（loadDiff proved 107/107；scope 仅 erp 107）+ `docs/logs/2026/12-28.md` WI27 结论条目；boundary load=`differential-green` | differential-green |
| ② 语义表钉死 | kms（本仓 `tools/tests/xlang-semantics-table.test.mjs`） | §5(2) 七行语义（行 id 全集） | table-test 对设计文档逐 id 存在性检查通过（每个 id 恰好出现一次），fixture 与表行一一对应 | 同上 | registered |
| ② 完整差分 | nop-entropy（nop-fsm test scope）+ nop-app-erp（JUnit） | 同 ① 语料 + §5(2) 语义表 | WI9 求值器逐行通过钉死表，且各仓 Java harness 差分一致、差异逐条归因 | 同上 | harness-pending |
| ③ 执行一致性 | nop-entropy（nop-fsm test scope）与 nop-app-erp（衔接 WI12，owner 指针：nop-app-erp 仓 `state-machine-proof-check.md`） | erp 107（WI26 真值；WI27 重判）；nop-entropy 跟踪面 2 + `_tmp` 试点 2 不在 WI26 manifest 语料内、本次未重判 → 保持 `harness-pending`，不作 green 主张 | Java harness 记录 `(状态, 事件) → 迁移 / 吞没 / 异常`，JS 语义模型逐项预测一致 | `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json` runId `hrj-85457618ba07cc39`（stepDiff 107/107 rows proved、2364/2364 steps proved；六类 `{transition:519, ignored:0, guard-error:3, error:no-transition-for-event:1735, error:undefined-state:0, error:unknown-state-value:107}`；coverage `leafEventCells=2258, recordedCellSteps=2257, probes=107, outOfVocabularyCells=1, missingCells=[sal-approval.fsm.xml UNSUBMITTED×submit], guardErrorSteps=3, guardEvalResultInjected=false, approxOverReports=3`；`differences=[]`；boundary step=`differential-green`）+ `docs/logs/2026/12-28.md` WI27 结论条目 | differential-green |

wf/task 检查器不变式登记（WI14，转移纪律同上）：下表条目在 WI8 differential-green 前一律 WARN 封顶输出（不进 `summary.fail` 与退出码）；control 图性质（wf P1/P2/P4、task `<graph>` DAG 无环与引用解析）按 §6"对给定图精确"不属于本表，保持 FAIL 通道。

| 条目 | harness 归属 | 语料口径 | 验收判据 | 结论指针格式 | 状态 |
| --- | --- | --- | --- | --- | --- |
| ④ wf join waitStepNames 缺省图依赖推导 | nop-entropy（nop-wf test scope） | xwf 88（erp 4 + entropy 84） | 缺省 join 的等待集与图直接前驱推导一致，且与运行时调度一致（显式 waitStepNames 与推导不一致 → WARN 直至差分） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-04`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变；M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`（violated，model-mismatch，approx over）+ `docs/logs/2026/12-28.md` M7-WI23 结论条目，B2 边界 declarationFaceOnly=true（运行时一致性子句保持 pending） | harness-pending |
| ⑤ wf splitType and/or 与多出边组合 | nop-entropy（nop-wf test scope） | 同 ④ | and 全评 / or 首匹配语义与多出边图判定一致（or 多目标遮蔽 → WARN 直至差分） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-05`（proved over）;M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑥ wf on-signal↔waitSignals 对账 | nop-entropy（nop-wf test scope） | 同 ④ | 信号发出面与等待面逐模型对账（现语料发出面 0 → NOT-APPLICABLE(no-signal-emitters)） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-06`（skipped no-signal-emitters）;M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`，`skipped(no-signal-emitters)`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑦ wf assignment 完整性 | nop-entropy（nop-wf test scope） | 同 ④ | assignment/actors 引用与声明对账、人工步骤 assignment 完备（heuristic，WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`WFD-07`（violated expected-mismatch，approx over）;M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`，`assignment-heuristic`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑧ task choose/if 完全性 | nop-entropy（nop-task test scope） | task.xml 163（erp 0 + entropy 163） | choose 有 otherwise、if 有 else、case match 无恒遮蔽（WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`TFD-08`（violated：3 个真实 if 缺 else）;M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |
| ⑨ task retry/persistVars/saveState 恢复一致性 | nop-entropy（nop-task test scope） | 同 ⑧ | maxRetryCount 非负、persistVars/saveState 中断恢复语义与运行时一致（WARN） | KMS 侧差分包络报告 _tmp/wi10/diff.json（`TFD-09`（violated：真实 min maxRetryCount=-1，approx over）;M7-WI23 真实语料指针：`tools/data/fsm-runtime/wftask-real-diff.json` runId `wtd-6bce46d1e0890044`）+ `docs/logs/2026/12-27.md` M4-WI10 结论条目；Java harness 实体归属 sibling 仓，状态不变 | harness-pending |


（M7-WI23 回填注记：④–⑨ 各行「M7-WI23 真实语料指针」为声明面判定指针（`declarationFaceOnly=true`，heuristic 项 approx over），各条目状态仍为 `harness-pending`——运行时一致性子句（④⑨）与 Java 差分 harness 待 ask-first 批准/运行时轨迹后另行裁决；见 `docs/logs/2026/12-28.md` M7-WI23 结论条目。）
