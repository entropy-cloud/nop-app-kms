# KMS 自动化分析能力评估：业务问答、ERP 二开定制与 DSL 推理的实达范围

> Date: 2026-12-26
> Status: draft（未独立审查；在 nop-research 会话中撰写，按用户明确要求落在本仓）
> 性质：分析报告（非架构契约）。只评估、只读测量；未改任何 roadmap、owner doc、工具或被分析仓
> 方法：精读本仓分析/设计/roadmap/日志 + 对本机数据面与工具的只读重放（附录 A 给出每条命令）。所有数字均为本次实测，未沿用文档中的历史数字

**路径别名与基线**（均为本机绝对路径的缩写）：

| 别名 | 实际路径 | 基线 |
| --- | --- | --- |
| `kms:` | `/Volumes/data2/app/nop-app-kms` | main `6d88847` + 工作树 55 项未提交改动（AGE 0.2 迁移在途） |
| `erp:` | `/Volumes/data2/app/nop-app-erp` | `c889aab2f`（2026-12-26 08:07），工作树 126 项未提交改动 |
| `entropy:` | `~/app/nop-entropy-wt/nop-entropy-master` | 本次未重新测量，相关陈述均引自本仓已有记录并注明 |
| 环境 | Node v25.3.0，macOS | — |

## 0. 结论摘要

对三个问题的直接回答：

1. **"能回答很多业务设计问题吗？"——能回答"结构性"问题，不能回答"行为性"问题。** 11 道跨模块业务基准题今天全部回放通过（`erp:` 11/11、`entropy:` 6/6、定制 14/14），但逐题看答案内容：Q4/Q5/Q6/Q7/Q11 是字段、页面、字典、模块关系的计数与集合差；Q1/Q2（P2P/O2C 链路）停在"实体 3 跳闭包 + 31/34 个实体有页面"，**逐环节的状态机 → 关键状态表没有做出来**；Q8（资产动作是否产生凭证）、Q10（凭证来源）明确写着"ORM 层无证据，不断言业务"。原因是可回答的上限由数据面决定：分析器读到的是 ORM 关系、xmeta/view 字段、页面、状态机元数据表；**业务规则的主体在 Java 里**——`erp:` 非生成 Java 主源码约 41.0 万行、496 个 `*Processor*.java`，而 736 个 xbiz 中只有 39 个含内嵌 XPL 逻辑（附录 A-9）。"这张单为什么不能审批""改这个价格规则影响什么"这类问题，今天没有证据面。

2. **"基于 ERP 二次开发，能回答哪些核心业务功能如何定制吗？"——能回答"去哪个面定制、入口在哪、升级影响多大"，且证据可追溯；不能回答"改完之后业务行为是否正确"。** 定制问答链路是完整的：87 条定制点 registry（73 measured / 14 heuristic）+ config 面 433 个 key + 装配面 + 模型/ORM 面 + 两份回放全过的指南。五类问题（需求归类、定制点定位、定制步骤、升级影响、完备性证明引用）各已有基准题与答案记录，`nop-customization-qa` 技能已进会话目录。三条边界要清楚：(a) registry 的 87 条**全部以 erp 两份指南与 `customization-capabilities.md` 为来源**——它是指南的结构化投影，不是从代码行为归纳出来的知识，指南错了 registry 就跟着错；(b) 36 条决策行对应的升级影响只有 `inferred` 级依据，没有一个真实做过"升级后 Delta 再合并"的实证；(c) "完备性证明引用"今天能引用的只是"107 台状态机已检查并固化 64 条 FAIL 基线"，不是"通过"。

3. **"所有核心业务流程有 DSL 描述、可以自动推理吗？"——没有，也还不能。** 覆盖面：`erp:` 运行时装载的状态机模型 0 个（107 个 `.fsm.xml` 只被证明工具引用，不在 VFS 加载链上）、`*.rule.xml` 0 个、`task.xml` 0 个、xwf 7 个、xbiz 内嵌 state-machine 0 个。状态轴的事实源是 105 个 Java Bean，103 个模型是从 Bean 的 `transitions()` 表**动态穷举后生成的投影**（本次实测 103/103 带 `provenance: dynamic`，M5 已落地）。推理面：control 层 P1–P5 对图精确、四态报告、XLANG-EQ 语义表、`step()` 六类结果、E1–E5 extended 判定都已实现并有变异测试；但 (a) 真实语料的守卫比较金额、数量、对象身份，**不在有限域内**，extended 判定在 4 个手写模型上除 1 个空守卫模型外全部 `NOT-APPLICABLE(nondomain)`（引自 `fsm-proof-toolchain.md` §6 WI11 实测，本次未重跑）；(b) 三层运行时差分中 ①③ 与 wf/task 的 ④–⑨ **全部仍是 `harness-pending`**，Java 侧 harness 没有交付，所以检查器的结论目前只在"语义模型下"成立；(c) 量守恒、时序/活性、多实体编排健全性、对象约束仍在"登记为后续扩展面"。

**一句话**：KMS 已把"ERP 的结构"变成了可查询、可回放、带证据分级的数据面，并建成了可靠的**判定与证据纪律**（四态、approx/polarity、负例、重基线规则）；尚未进入的是"ERP 的行为"——Java 业务规则、运行时语义差分、跨实体的流程推理。当前最大的边际收益不在加检查器，而在**把 Java 侧的事实引入分析面**与**把欠着的差分 harness 还上**。

另有一处需要立即处理的不一致：`erp-analysis-convergence-roadmap.md` 的 WI10 已勾选"零未解释问题"，但 MC-06/MC-09 加入后 `convergence.mjs` 重测为 **error=38 / warn=104 / unexplained=142 / exit 1**（附录 A-4）。"收敛"状态相对当前检查器族已过期（见 `K-1`）。

**第二轮核实后的两点补充**（初稿在这两处说得不完整）：

4. **nop-code 的分析结果是有的，缺的是 KMS 这一侧的接线。** erp 已被 nop-code CLI 建过索引（3.4 GB，2026-12-23），但本机没有任何一份 erp 的导出产物，KMS 的 `NopCodeResolver` 仍是 `absent`。另外 erp 的生命周期知识包（特性/测试/问题/运行证据，1553 对象、3342 条类型化链接）**已经**被 KMS 摄入并可用 recipe 查询——初稿"追溯链为空"只对 sqlite 对象库成立，对这个知识包不成立；它的缺口是没有进对象图（`K-12`）。所以第 1 点的表述应修正为：行为性问题今天不可答，原因不是"没有分析结果"，而是**代码图导出未被消费、知识包链接未入图**。
5. **架构 pattern 应当基于 nop-code 已有的 `code-semantics` 标准方案来补**（`K-11`）：该方案已实现（xdef 注册的 DSL、五个规则族、VFS + Delta 装载），回答的是"怎么读代码"；缺的是一个约束型规则族来表达 erp 那 1893 行"代码有没有违反架构约定"的散文规则，而且 erp 今天一条项目级规则都没写、KMS 也不消费它。它的文件形态是 XML 而非 JSON。
6. **【本日已落地】跨类调用边打通 + 架构约定判定工具交付。** nop-code 侧四层根因修复（H2 AUTO_COMPACT 门控、源码根求解器、`file:` URI 归一化、新增 `index --dep-source-root`；详见 `entropy:ai-dev/bugs/2026-12/` 两份 note）后，erp 代码图 calls 49,991 → **108,464**、src/main 跨类边 96 → **23,445**（48%）。本仓新增 `tools/ingest-code-export.mjs`（→ `analyzed/erp-codegraph/`）与 `tools/check-arch-patterns.mjs`（`npm run check:arch`，`check-report-v1`）：实测 PROC-01 processor-per-mutation 40 FAIL（内联实体 setter/状态机调用的 mutation，豁免登记候选）、PROC-02 跨域 Biz PASS、PROC-03 引擎/派发组件 11 处 FAIL、472 个 mutation 无可见出边 `NOT-APPLICABLE` 不裁定。第 1 节"行为性问题"里**结构可判**的那一部分从今天起可答；数据依赖与金额语义仍不在能力内。

## 1. 问题一：业务设计问题的可回答范围

### 1.1 已回答到什么程度

`kms:docs/analysis/2026-12-21-2318-erp-deep-question-benchmark.md` 的 11 题按答案的信息量分三档：

| 档 | 题 | 答案实质 | 还缺什么 |
| --- | --- | --- | --- |
| 结构事实（可用） | Q4 状态字段计数、Q5 展示未持久化字段、Q6 页面覆盖、Q7 字典共享、Q11 模块耦合 | 字段/页面/字典/关系的计数与集合差，每条有复算命令 | 归因：Q5 的 1895 条 meta 缺口是派生属性还是遗漏持久化，未逐条裁决 |
| 闭包级（部分） | Q1 P2P、Q2 O2C、Q3 库存、Q9 制造 | 从起点实体出发的 ORM 3 跳闭包、模块分布、页面数 | 逐环节"状态机 → 关键状态 → 页面"表；链路上**谁调用谁**（action → Processor）完全不可见 |
| 明确的负答案（诚实但无信息） | Q8 资产与总账、Q10 凭证来源 | "ORM 关系上无直连/仅 finance 入边；不断言业务未打通" | 需要 service 调用与凭证行来源的证据面 |

值得肯定的是两次公开撤回：Q11 的"`sales` 被 524 条边依赖"与 Q4 的"42 个实体 status 列无 xmeta 属性"都是逐声明条目重复计数造成的伪影，按 distinct FQ 重算后撤回，并把回归用例固化进 `tools/evidence-count.mjs` 与 `module-coupling` join。这是本仓证据纪律的实证，不是口号。

### 1.2 上限由数据面决定

| 数据面 | 本次实测规模 | 回答的问题类型 |
| --- | --- | --- |
| M 模型（xmeta/view/xbiz 工件） | 368 实体三件套 | 字段、展示、动作声明 |
| O ORM | 481 实体 / 1208 关系 / 293 dict | 关系、字典、模块耦合 |
| R 运行时 | 345 页面（259 有 entity） | 页面覆盖 |
| A 注解 | **5 条记录**（risk 2 / derived 1 / rationale 2） | 几乎为空 |
| K 知识对象（sqlite） | 5764 对象 / 9887 锚点 / **0 链接** | 对象可查；对象图与 impact 面无数据 |
| 生命周期知识包（`erp-knowledge`） | erp `knowledge-export/v1`：DOC 392 / FEAT 135 / TC 986 / ISSUE 32 / RUN 3 / ANN 5，共 1553 对象、**3342 条类型化链接** | `feature-coverage` / `issue-regression` / `run-evidence` 三条 recipe 可答"特性 ↔ 测试 ↔ 问题 ↔ 运行证据"（`FIN-VOUCHER-001` → 11 个 TC + 2 次 RUN）；**不进对象库与图导航** |
| 代码图（nop-code） | erp 索引已重建并导出（本日，211 源码根）：calls 108,464 / 跨类 23,445；KMS 已摄入 `analyzed/erp-codegraph` | "mutation → bean 方法"可答（声明类型口径） |
| 检索库 | 14 docs / 8225 chunks / **nop_resources 0** | 文档问答可用；delta 覆盖图与模块依赖图在本机索引为空 |
| 代码图（nop-code） | 未摄入（指纹仍 `absent`） | "谁调用了这个方法"不可答 |

注解面只有 5 条、链接为 0、代码图缺席——这三项决定了"业务设计问题"目前只能答到结构层。`erp-practice-absorption-roadmap.md`（9 个 WI，全部未开始）是补链接与需求追溯的既定路径。

### 1.3 业务逻辑实际在哪

`erp:` 实测（排除 `target/` 与 `_dump/`，附录 A-9）：

| 载体 | 数量 | 已进入 KMS 分析面？ |
| --- | --- | --- |
| 非生成 Java 主源码 | 约 409,974 行；496 个 `*Processor*.java` | 是（经 nop-code 代码图导出：跨类调用边 23,445 条；`assertCan*` 守卫另经动态穷举） |
| 生成 Java（`_gen`） | 约 429,857 行 | 间接（经模型） |
| xbiz | 736 个；其中含内嵌 XPL（`c:script` 等）39 个、`<c:script` 标签 116 处 | 仅动作声明与权限；XPL 体未摄入 |
| 状态机 | 105 Bean → 103 动态投影 + 4 手写 | 迁移表是；守卫是（动态关系 D）；`invoke` 动作体否 |
| nop-rule / nop-task / nop-wf | 0 / 0 / 7（xwf） | wf 结构检查有；无业务规则可分析 |

结论：nop 的"声明式"在 `erp:` 上落到的是**模型与元数据层**（ORM/xmeta/view/xbiz 声明），业务规则与跨实体编排主要在 Processor 层。这与 `entropy:` 日志"80–90% 可用 XLang 子集描述、10–20% 保留在 Processor 层"的范围裁决并不矛盾——后者说的是**可以被描述**的潜力，前者是**今天实际被描述**的状态。KMS 的分析面忠实反映了现状，但也因此只能答现状以内的问题。

## 2. 问题二：ERP 二次开发的定制问答

### 2.1 已建成的链路

```
需求文本 ─▶ nop-customization-qa 技能 ─▶ tools/customization-qa.mjs 取证
   证据面：K registry(87) · C config(433 key + 50 candidate) · S assembly · M · O · F · X
   ─▶ 五节报告（归类 / 定位 / 步骤 / 影响 / 证明引用），每条带路径与 measured|heuristic
   验收：benchmark-check + benchmark-verify（14/14）+ check-answer-record（Joins/Tool/Answer/Evidence）
```

registry 的手段分布（本次实测）：config 22、delta 16、model-first 11、eav-dyn 7、module-assembly 7、reserved-layer 6、verification 6、processor 4、bizloader 3、tenant 2（另有 3 条 heuristic/config 等未计入前述 measured 口径，见附录 A-6）。

五类问题各自的实达程度：

| 类别 | 能回答 | 证据强度 | 缺口 |
| --- | --- | --- | --- |
| 需求归类 | 落在哪个定制面、首选与备选手段 | 取决于指南（文档派生） | 需求文本 → registry 类别靠 AI 语义匹配，**无分类基准**，错分不可检测 |
| 定制点定位 | config key 的声明行与消费方数、delta bean 文件、BizModel 装配点 | measured（文件:行） | 消费方是名字匹配，不含调用上下文 |
| 定制步骤 | 先改哪层、补哪些工件 | 指南步骤 | 步骤未经"按步骤实做一遍"的端到端验证（G2-WI3/WI4 只做了证据复核） |
| 升级影响 | impact 级别 + basis | `inferred` 为主 | **0 个真实升级再合并实证**；Delta 自动合并路径 impact=medium 仅凭推断 |
| 完备性证明引用 | 哪份报告、覆盖多少、失败多少 | measured | 只能证"已检查"，不能证"正确"；64 FAIL / 38 error 未裁定 |
| 负例 | "配置吸收不了，必须转开发" | 仅对 config 手段设了负例协议 | delta/model-first 等手段无负例；"该走 delta 却被建议 model-first"不可检测 |

### 2.2 指南自身的可靠性

registry 的上游是 `erp:docs/age-guides/erp-dev-guide/` 与 `erp-impl-guide/`。两次证据化复核的结论：dev-guide 15 行决策矩阵 + 8 手段文件 → 21 consistent / 2 guide-stale / 0 erp-defect；impl-guide 10 行 recipes + 6 配置面 → 10 consistent / 4 guide-stale / 0 erp-defect。即指南大体可信但**存在已知的陈旧点**，registry 目前没有机制把"guide-stale"传导为对应条目的 epistemic 降级——一条 sourced 自陈旧段落的 entry 仍可以是 `measured`。`measured` 在这里的含义是"路径与计数实测"，不是"建议有效"。

### 2.3 可回答的核心功能定制（按手段）

| 手段 | 已可回答的典型问题 | 举例 |
| --- | --- | --- |
| 配置 | 业务开关（负库存、信用检查级别）、字典增减选项、凭证模板、部署参数 | `erp-inv.allow-negative-stock`：`ErpInvConstants.java:16` 声明，12 个消费方 |
| Delta | 同名 bean 覆盖、页面覆盖、迁移矩阵替换 | 28 个 `_delta` bean 文件 / 29 个声明；"替换状态迁移矩阵"须转开发走 Delta |
| 模型优先 + codegen | 字段必填/标签、新增实体 | 368/368 实体为 `gen-extends-standard`，impact=high |
| 保留层 | `_gen` 之外的扩展点 | 手段已登记，无基准题 |
| Processor 扩展 | 复杂业务规则落点 | 手段已登记，无基准题 |
| 动态模型 / 组装 / 租户层 | 手段已登记 | 均无基准题；`_tenant/` 在 `erp:` 为 0 |

14 道基准题覆盖了 config、delta、model-first、bizloader、eav-dyn、verification 六种手段的某些侧面；processor、reserved-layer、module-assembly、tenant 四种手段**只有 registry 条目、没有任何问答验收**。

## 3. 问题三：DSL 描述与自动推理

### 3.1 证明对象的真实覆盖

| 对象 | xdef 原生模型文件 | 运行时装载 | 说明 |
| --- | --- | --- | --- |
| state-machine（erp） | 107 = 4 手写（3 带守卫）+ 103 动态投影 | 0 | 事实源是 105 个 Java Bean |
| state-machine（entropy） | 2 测试 + `_tmp` 试点（引自 census 记录） | 2 | 无业务实例 |
| task | 163（entropy 163 / erp 0） | — | erp 未启用 |
| wf | 88（entropy 84 / erp 4） | — | erp 仅 7 个 `.xwf` 文件（口径不同，附录 A-9） |
| rule | 0 | 0 | erp 无 XML 规则模型 |
| xbiz | 736 | — | 39 个含 XPL 体 |
| 对象约束 / spec / feature / scenario | 无对应 DSL | — | `business-dsl-proposal` 分析定为"真正需要新增的薄层" |

所以"所有核心业务流程有 DSL 描述"在 `erp:` 上不成立：单据/审批两条状态轴是 Java Bean + 投影；跨单据流程（P2P、O2C）没有任何 DSL 载体；业务规则没有 nop-rule 实例。

### 3.2 推理能力的实达

| 层 | 已实现 | 本次/记录实测 | 边界 |
| --- | --- | --- | --- |
| L0 装载与良构 | `xdsl-loader` + `xml-loose`；C0/C0b/C0s/P0 | 107/107 PASS | 装载一致性差分 `harness-pending` |
| L3 control 图性质 | `graph-proofs` P1–P5 经 `normalizeModel`；四态报告 | P1 FAIL 18、P3 FAIL 44、P2 FAIL 1、P4 FAIL 1；P5 107/107 `NOT-APPLICABLE` | 64 FAIL 是**基线**不是缺陷清单——WI7 分型已把多数归为工具口径/模型形状，真实缺陷需逐条看 |
| 运行时语义模型 | `semantics.mjs`：首匹配、事件等价类、无冒泡、父容器解析、`guard-error`、`mergeDelta` | 单测覆盖 | 未与真实运行时差分（①③ pending） |
| 求值 | `evaluator.mjs` 按 XLANG-EQ-01..07 | 表测试通过；EQ-05 溢出位宽 open | 真实语料守卫不在有限域 |
| L4 extended | E1 守卫完全 / E2 死迁移 / E3 遮蔽 / E4 may-reachable / E5 终态吸收 | 仅 boolean 与 `valueSet` 域可判；真实语料几乎全 `nondomain` | 需要有限域声明或 LIA 求解通道 |
| 不变量声明 | `meta.invariants` I1–I3（shape/parse/unknown-ident） | 107 个真实模型 declared=0 | 只校验声明合法，**不求值断言** |
| 跨模型一致性 | MC-01..09 | MC-06 142 条（38 error）、MC-07/08 0 环、MC-09 2 模板 1 unproven | MC-06 的 38 条 error 尚未归因 |
| 量守恒 / 时序活性 / 多实体编排 / SoD | 未实现 | — | roadmap 登记为后续扩展面 |
| TLC / Lean | TLC 试点（`entropy:`，人工互证）；Lean 未启动 | 翻译器归 `entropy:` 后续立项 | 不在本仓 |

"可以自动推理吗"的诚实回答：**对结构可以**（图性质、值域交叉、DAG、可达性），**对守卫与数据基本不可以**（金额比较、数量约束、身份判断都在非有限域），**对跨实体流程完全没有载体**。

### 3.3 第二项目可迁移性

`analysis-generalization-roadmap.md` 的试点结论（引自记录）：P5 口径、基准 schema + harness、可达性规则可跨项目；依赖 ORM/模型索引的计数、声明边并集、xdef 属性在 `entropy:` 上因**结构性缺语料**不可演练。即通用化的部分主要是"方法与 harness"，数据面摄入仍只对 `erp:` 这一种模型驱动的项目验证过。

## 4. 范围与已实现：一页对照

符号：● 已实现并在真实语料实测；◐ 已实现但真实语料上为空/降级/待差分；○ 未做。

| 能力域 | 设计范围 | 已实现部分 | 今天在 `erp:` 上的实际产出 | 状态 |
| --- | --- | --- | --- | --- |
| 模型/ORM/装配/配置摄入 | 五个证据面 | M/O/S/C 四面 ingest | 368/481/433 key | ● |
| 运行时页面采集 | 页面 ↔ 实体 ↔ ORM 对照 | `analyze-runtime` + actuator 捕获 | 345 页面 | ● |
| 状态机抽取 | Bean → 模型 | 动态穷举 D 驱动生成 | 103/103 `provenance: dynamic` | ● |
| 状态机 control 判定 | P1–P5 四态 | 完整 | 107 模型、64 FAIL 基线 | ●（未差分）◐ |
| 运行时语义差分 | 三层 + wf/task 六项 | 登记表与纪律 | ①③④–⑨ 全 `harness-pending` | ◐ |
| extended 判定 | E1–E5 | 完整 | 真实语料 `nondomain` | ◐ |
| 跨模型一致性 | MC-01..09 | 完整 | 4064 项、38 error 未归因 | ● |
| 普查账本 | `nop-census-v1` | 完整 | erp/entropy 双仓 | ● |
| 深度问答基准 | schema + 校验 + 回放 + 答案记录检查 | 完整 | 11 + 6 + 14 题回放全过 | ●（语义未评分）◐ |
| 定制点 registry | 需求 → 手段 → 证据 → 影响 | 完整 | 87 条 | ●（文档派生）◐ |
| 定制问答技能 | 五节报告 | 已进会话目录 | 14 题验收 | ◐ |
| 决策登记 / 收敛报告 / 基线纪律 | 工具化 | 完整 | convergence exit 1（142 未归因） | ● |
| 知识对象与锚点 | 内容寻址 | 完整 | 5764 对象 / 9887 锚点 | ● |
| 知识链接 / 追溯链 | requirement↔anchor↔test | 契约 T1–T8 | **0 链接** | ◐ |
| nop 资源图（delta 覆盖、模块依赖） | 图边 schema | schema 在 | 本机索引 **0 资源 0 边** | ◐ |
| nop-code 代码图 | 锚点复用 | resolver 接口（`code-anchor.ts`） | **已摄入**（`analyzed/erp-codegraph`，跨类边 23,445）；`NopCodeResolver`/指纹仍 `absent` | ●（指纹 absent）◐ |
| 生命周期知识包摄入 | `knowledge-export/v1` 六族 | `ingest-knowledge-export.mjs` + 三条 recipe | 1553 对象 / 3342 链接；不入对象库 | ●（未入图）◐ |
| 架构知识 DSL（`code-semantics`） | 平台语义归一五族（nop-code 侧） | 已实现（基线五条 + Delta 装载） | erp 项目级规则 0 条；约束型规则族不存在；KMS 不消费 | ◐ |
| 架构约束 pattern | 无 → 本日交付 `check-arch-patterns.mjs`（PROC-01/02/03） | 判定器 + 单测 5/5 + 真实语料实测 | 40+11 FAIL 待人工归因；constraintRules 进 `code-semantics` 为后继 | ●（v1） |
| 注解摄入 | feature/state 锚点 | 工具在 | 5 条记录 | ◐ |
| 混合检索 / deepsearch / 引用校验 | 查询服务 | 完整 | 14 docs / 8225 chunks | ● |
| 量守恒 / 时序 / 编排 / 对象约束 | 提案与分析层 | 未实现 | — | ○ |
| Java 业务规则分析 | 不在范围（非目标已裁决仅约束知识服务） | 无 | — | ○ |
| AI 答案质量评分 | 明确"不机器评分" | 无 | — | ○ |

## 5. 需要改进的地方

优先级依据：是否正在造成"对保证程度的错误结论"（P0）> 是否阻塞一大类问题（P1）> 一致性与效率（P2）。每条标注与既有裁定的关系；均未立项，需人工决定承接 roadmap。

| 编号 | 优先级 | 标题 | 与既有裁定的关系 | 建议自治级别 |
| --- | --- | --- | --- | --- |
| K-1 | P0 | 收敛状态重基线与归因 | 合规：沿用 convergence roadmap 的"问题定义" | implement |
| K-2 | P1 | Java 业务规则进入分析面 | 需裁决：WI1 已定"不解析代码"仅约束知识服务，但代码图摄入（WI17）依赖 nop-code | plan-first |
| K-3 | P1 | 还清运行时差分 | 合规：设计权威 §5 登记表已在 | 跨仓协调 |
| K-4 | P1 | registry 从"指南投影"升级为"代码实证" | 合规：C2-WI7 的 epistemics 口径可承载 | plan-first |
| K-5 | P1 | extended 判定在真实语料上可用 | 依赖 WI16 `valueSet` 已落地；LIA 通道是新决定 | plan-first |
| K-6 | P2 | 数据面时效与一键重摄入 | 合规：WI1 已确立"归因前先重跑 ingest" | implement |
| K-7 | P2 | 知识链接与需求追溯落地 | 合规：erp-practice-absorption 已立项 0/9 | implement |
| K-8 | P2 | 深度问答从计数走向路径 | 合规：Q1/Q2 记录已写明"下一步细化" | research-only |
| K-9 | P2 | AI 答案的语义评分与分类负例 | 合规：当前明确不评分，属新增义务 | research-only |
| K-10 | P3 | 小样本结论不外推 | 口径声明 | implement |
| K-11 | P1 | 自定义架构 pattern（基于 nop-code `code-semantics` 扩展约束型规则族） | nop-code 侧 xdef 属受保护区（plan-first）；留在 KMS 则与 WI1 裁决一致 | plan-first |
| K-12 | P2 | 生命周期知识包进对象图 | 合规：T5 已有 derived-knowledge 精确引用先例 | implement |

### K-1 [P0] 收敛状态重基线与归因

- **事实**：`node tools/convergence.mjs --consistency analyzed/erp-model/consistency-report.json` → `error=38 warn=104 info=3922 unexplained=142`，exit 1。未归因键：`MC-06/fsm-entity-name-unmapped`、`MC-06/fsm-state-value-not-in-dict`、`MC-06/fsm-unknown-entity`、`MC-06/fsm-unknown-state-prop`、`MC-09/voucher-template-balance-unproven`。
- **原因**：G4-WI10 验收时 `error=0 warn=0 unexplained=0` 是在 MC-01..05 上测的；C3-WI9/WI10 之后加入 MC-06..09，新增 142 条 finding 没有进入归因名单。`erp-analysis-convergence-roadmap.md` WI10 的勾选与"零未解释问题"的定义因此不再成立。
- **要做**：对 38 条 error 与 103 条 warn 逐条归因（工具误报 / erp 缺陷 / 口径），产出 `--attributed` 名单并让 convergence 回到 exit 0；或如实把 WI10 重新打开。两者都必须做其一，不能维持现状。MC-06 的 `fsm-unknown-state-prop`（37 条）很可能是生成模型 `stateProp="docStatus"` 硬编码造成的工具口径问题——这正是归因要回答的。

### K-2 [P1] Java 业务规则进入分析面

- **事实**：496 个 Processor、约 41 万行非生成 Java 是业务规则主体；xbiz 内嵌 XPL 仅 39 个文件。分析面对此完全不可见。
- **要做**：三条路径——(a) xbiz 内嵌 XPL 体的摄入（39 个文件，量小，可先做，**未做**）；(b) nop-code `exportIndex` 13 集合的摄入（**本日已交付**：nop-code 侧修复见 §0 第 6 点 + 本仓 `tools/ingest-code-export.mjs` → `analyzed/erp-codegraph/` + `tools/check-arch-patterns.mjs` 真实判定；残余 `NopCodeResolver`/指纹仍 `absent`）；(c) Processor 中的状态写入点普查（qa-platform 的 writer 一腿，**未做**）。在 (b) 之前 Q1/Q2/Q8/Q10 不可能越过 ORM 层——现在调用边已可查，链路类问题的证据面就绪，答案重写仍是待办。
- **边界**：kms 不重建代码图，只消费 nop-code 导出。**第二轮核实修正了两个前提**：(a) nop-code CLI 已存在（`entropy:nop-code/nop-code-cli` 的 `IndexCommand` / `ExportCommand` / `GraphCommand`），`2026-12-19-0720` 战略文档中"没有命令行工具"的陈述已过期；(b) **erp 已被 nop-code 建过索引**（`erp:_tmp/nop-code-db/db.mv.db`，3.4 GB，2026-12-23 22:37，由 CLI 产出，索引日志在同目录）。所以本条不再是"等待对方交付"，而是本仓的一条接线工作：用 `ExportCommand` 把 erp 索引导出为 13 集合的 NDJSON，实现 `NopCodeResolver`（`getGraphFingerprint` 若仍不存在则按既定 `absent` 模式），接入 `code-anchor.ts`。目前本机能找到的 `exp-split-*` 导出只有 `entropy:` 的测试产物（最新一份仅 41 个 symbol），**没有一份是 erp 的**。

### K-3 [P1] 还清运行时差分

- **事实**：设计权威 §5 登记表中装载一致性、执行一致性、wf/task 六项不变式全部 `harness-pending`；只有语义表 `registered`。
- **影响**：64 条 FAIL 与 MC-06 的 38 条 error 目前都不能当作缺陷引用；wf/task 的语义级检查一律 WARN 封顶。检查器与真实运行时若已偏离，没有任何机制会发现。
- **要做**：`entropy:` 的 nop-fsm test scope harness 与 `erp:` 的 JUnit harness（前者归 `entropy:`，后者 `erp:` 已有 105 个矩阵测试类可复用）。kms 侧只登记结论指针并回填登记表。这是让整个证明面从"语义模型下"升到"运行时背书"的唯一通道。

### K-4 [P1] registry 从"指南投影"升级为"代码实证"

- **事实**：87 条 registry 的 `bySource` 全部指向 erp 两份指南与 `customization-capabilities.md`；14 条 heuristic；升级影响多为 `inferred`。
- **要做**：(a) 把两次指南复核的 6 处 `guide-stale` 传导为对应 entry 的降级，并建立"指南段落改动 → registry 重校"的触发；(b) 对 36 条决策行中可实测的断言补代码证据（如"Delta 自动合并"用 `erp:` 的 28 个 `_delta` bean 做一次真实的 base 升级再合并）；(c) 未被任何基准题覆盖的四种手段（processor / reserved-layer / module-assembly / tenant）各补至少一题。

### K-5 [P1] extended 判定在真实语料上可用

- **事实**：守卫比较金额、数量、对象身份；`valueSet` 通道已落地但真实模型未使用；103 个动态投影模型不含守卫表达式（守卫在动态关系 D 里，不在 `when` 里）。
- **要做**：二选一或并行——(a) 为高频守卫引入整数线性算术（LIA）判定通道（金额 ≥ 上限类），SMT 可判定；对对象身份比较维持 `nondomain` 并如实报告；(b) 把动态关系 D 直接作为 extended 的输入域（D 已是有限表），在 D 上做完全性与遮蔽判定，绕开表达式求值。后者不需要新依赖，且与 M5 的产物天然衔接。同时把 `meta.invariants` 从"校验声明"推进到"D 上求值"，让 107 个模型至少有一个真实的不变量检查。

### K-6 [P2] 数据面时效与一键重摄入

- **事实**：`analyzed/erp-*` 最新文件时间 12-21 至 12-25；`erp:` 自 12-21 起 51 个提交（其中 2 个触及 orm/xmeta/xbiz）。本次未发现由此造成的失真，但没有任何机制会在下次产生失真时报警。
- **要做**：一条命令全量重跑 ingest + MC + fsm + census，并与上次基线做 diff（`baseline-check.mjs` 已有 before/after 比较能力，只差接线）；每个 `indexes.json` 写入 `sourceHead`（本次检查 7 个索引文件均无该字段）。

### K-7 [P2] 知识链接与需求追溯落地

- **事实**：`knowledge-objects.sqlite` 5764 对象、0 链接、0 未解析引用；`kb.sqlite` 的 `nop_resources` 与 `nop_resource_edges` 均为 0。需求登记表（`erp:docs/requirements/features/*.features.yaml`）尚未摄入。
- **要做**：`erp-practice-absorption-roadmap.md` 9 个 WI 均未开始，是既定路径；本次不新增建议，只指出：在链接为 0 的情况下，治理报告与追溯链的"机制完备"没有真实数据支撑，不应在对外表述中计入已具备的能力。注意这与生命周期知识包里已有的 3342 条链接不矛盾——那些链接在 `erp-knowledge` 包内可查，但没有进对象库与图（见 `K-12`）。

### K-8 [P2] 深度问答从计数走向路径

- **事实**：Q1/Q2 是闭包级，Q8/Q10 是负答案。
- **要做**：依赖 K-2。有了 action → Processor → 写入点的边之后，把"P2P 链路"的答案形态从实体闭包改为"环节 | 触发 action | Processor | 写入实体.字段 | 状态机迁移"表；凭证来源改为沿调用边反查。在此之前不要重写这些题的答案，现有负答案是诚实的。

### K-9 [P2] AI 答案的语义评分与分类负例

- **事实**：`analysis-benchmark.md` 明确"AI narrative quality is not machine-scored"；回放只验证工具输出里的期望 token；负例协议只对 config 手段定义。
- **要做**：(a) 需求归类的分类基准：一组带正确手段标签的需求文本，评分对象是 AI 的归类结果而非 replay token；(b) 为每种手段至少一个"不该用这个手段"的负例；(c) 答案质量用人工打分的小样本集（30 题量级）建立基线，哪怕不自动化。否则"定制问答闭环建成"这句话的可验证部分只有工具侧。

### K-11 [P1] 自定义架构 pattern：基于 nop-code `code-semantics` 标准方案扩展

- **问题**：`erp:` 的架构约束今天是散文：`processor-extension-pattern.md`（199 行）、`processor-per-mutation-exemption-registry.md`（269 行，7 条豁免判定规则）、`service-layer-orchestration.md`（243 行）、`cross-domain-flow-orchestration.md`（191 行）、`data-dependency-matrix.md`（932 行）、`cross-domain-constraints.md`（59 行），合计 1893 行，执行靠人工 triage（exemption registry 自述来源是某次 R6.0 triage plan）。erp 全仓**没有任何** `*.code-semantics.xml`（平台基线之外的零条项目规则）；KMS 只有画图用的 `architecture-diagram-prompt`，也不消费 `code-semantics`。
- **关于"通过 JSON 引入"**：标准方案的文件形态是 XML（装载器只扫描 `.code-semantics.xml` 后缀，`nop-kernel` 中未发现 xdef 模型的 JSON 装载器）；xdef 模型可序列化为 JSON/YAML 作投影，但今天不是可装载的编辑格式。若需要 JSON 入口，属于 nop-code 侧的装载器扩展，不是现有能力。

- **nop-code 的标准方案已存在且已实现**（第二轮核实时因检索词只覆盖 `arch pattern` 而漏判，本版更正）：`code-semantics` XDSL——xdef `entropy:nop-code/nop-code-core/src/main/resources/_vfs/nop/code/schema/code-semantics.xdef`（`CodeSemanticsModel`），经 `code-semantics.register-model.xml` 注册到 xdsl-loader，索引期由 `CodeIndexService.buildCodeSemanticsEngine` 装载 `/nop/code-semantics/` 下全部 `*.code-semantics.xml`（平台基线 + Delta 覆盖，fail-closed）。五个规则族：`propertyMappings`（accessor ↔ 属性归一）、`stringPropPaths`（字符串字面量到属性的引用）、`classFolds`（`Xxx extends _Xxx` 生成类折叠）、`refactorPolicies`（改名传播、禁改面）、`usagePolicies`（使用事实分类：channel / nature / readDegree）。平台基线 `nop-baseline.code-semantics.xml` 五族各一条。另有同形态的 `framework-patterns.xml`（入口点与路由约定，`FrameworkPatternDsl`，当前只有 `spring` 一份）。设计文档：`entropy:ai-dev/design/nop-code/platform-semantics-design.md`（N10.1 + Plan 45）。
- **它与本条要解决的问题的关系**：`code-semantics` 回答的是"**怎么读这份代码**"——把框架约定（生成类是投影、getter 是属性的双视图、`FilterBeans.eq("userName")` 是属性引用）声明成索引期能执行的规则，产出仍走通用代码模型。而 erp 那 1893 行散文约束回答的是"**这份代码有没有违反架构约定**"——`Processor` 拆分、跨域依赖、状态写入路径。两者载体同构、目的不同：前者是语义归一，后者是约束判定。现有五个规则族里**没有**"禁止/要求某类边存在"的规则族，所以 erp 的约束今天无法仅靠 `code-semantics` 表达。
- **观察**：这些规则恰好是**可机检的形状**。例如豁免规则第 3 条"不调用 `*Calculator`/`*Dispatcher`/`*Poster`…"是调用边上的名字模式；第 1 条"至多一次 `updateEntity`"是被调用方法计数；第 2 条"不调用其他域 `I*Biz`"是跨模块调用边；"每 mutation 一个 Processor / 禁多 mutation 共用"是 `annotationUsages`（`@BizMutation`）→ `calls` → Processor 的入度。它们需要的输入正是 K-2 要引入的 nop-code 导出集合，加上已有的装配面（xbiz action → bean）。
- **建议形态**：沿用 `code-semantics` 的装载纪律（xdef 注册、`_vfs` + Delta、fail-closed、规则 id 唯一、装载序消解），**新增一个约束型规则族**而不是另起一套 pattern 语言。两种落法二选一（人工裁决）：

  - **(a) 进 nop-code**：在 `code-semantics.xdef` 增加 `constraintPolicies` 族（平台侧受保护区，plan-first）。好处是与语义归一同一事实源、索引期即产 finding、`nop-refactor` 可复用；代价是跨仓。
  - **(b) 留在 KMS**：只消费 nop-code 导出集合（`symbols` / `calls` / `annotationUsages` / `usages`）做图上形状匹配，规则文件放在 KMS，形态与下面的草案一致。好处是不动平台、今天就能做；代价是 finding 不进 nop-code 图工作台。与 WI1 裁决一致（不在 KMS 解析代码）。

  无论哪种，规则形状建议如下（草案，未实现；`(b)` 时归属 `docs/design/`，须先过 plan 审计）：

```json
{
  "schema": "arch-pattern-v1",
  "id": "ERP-PROC-EXEMPT-03",
  "title": "豁免 mutation 不得调用引擎/派发/计算组件",
  "source": "docs/architecture/processor-per-mutation-exemption-registry.md#判定规则",
  "epistemic": "measured",
  "scope": { "module": "erp:*", "symbolKind": "method", "annotatedWith": "BizMutation" },
  "for": "m in scope",
  "where": "not exists c in calls(from=m) where name(callee) matches /(Calculator|Dispatcher|Poster|Generator|Engine|Registry|Provider|Settler|Gateway)$/",
  "inputs": ["nop-code:symbols", "nop-code:annotationUsages", "nop-code:calls"],
  "onViolation": { "code": "PROC-EXEMPT-03", "severity": "warn", "witness": ["m", "c"] }
}
```

  要点：`source` 回指权威散文（pattern 是散文的机器投影，散文改了 pattern 必须重校，同 K-4 的纪律）；`inputs` 封闭为 nop-code 导出集合或 `analyzed/` 数据面的代号；判定输出沿用 `check-report-v1` 四态与 `approx`——输入集合缺席（代码图未摄入）时为 `NOT-APPLICABLE(inputs-absent)` 而不是 PASS；每个 pattern 的 verdict 进 `model-check-result` 对象，从而进基准题、`convergence` 归因与定制问答的"完备性证明引用"。
- **首批候选 pattern**（按价值排序）：(0) 扩展点清单与影响面（上一条：bean × 可覆写方法 × 入口可达 × 调用方）；(1) Processor per-mutation（每 mutation 一个 Processor，禁共用）；(2) 豁免 7 条规则逐条一个 pattern；(3) 跨域约束（`cross-domain-constraints.md`：哪些域不得直接依赖哪些域，对 `calls`/`inheritances` + 模块归属判定）；(4) 状态写入必须经状态机 Bean（写点普查，对 `dataFlows`/`usages` 判定，把 WI7 fsm 分型里的"直接写状态"从推测变成 finding）；(5) 服务层编排形状（`service-layer-orchestration.md`）；(6) Delta beans 文件缺 `x:extends="super"` 导致整文件替换（指南明示的无声丢失）。
- **它能回答什么新问题**："哪些 mutation 违反了 Processor 拆分规则""这次改动是否引入了跨域直连""哪些地方绕过状态机直接写状态"——这是第 1 节所说"行为性问题"里**结构可判**的那一部分；真正的数据依赖与金额语义仍超出 pattern 能力，不应过度声称。
- **调用图足够支撑约定分析——规则就是对 `calls` / `inheritances` / `annotationUsages` / `usages` 的一阶谓词**。nop-code 的 `NopCodeCall` 记 `{callerId, calleeId, callType, line, provenance, confidence}`，`NopCodeSymbol` 记 `kind` / `accessModifier` / `declaringSymbolId` / `superClassName`，`NopCodeInheritance` 记 `subTypeId` / `superTypeId` / `relationType`。所以"BizModel 的某个 `@BizMutation` 方法 → 注入的 bean → bean 方法 → 它调用的 public/protected 方法"是一条 3–4 跳的图遍历，不需要解析源码。`erp:` 的实例：`ErpSalOrderBizModel.cancel` → `cancelProcessor.cancel`；`ErpSalOrderSubmitForApprovalProcessor` → `stateMachine.assertCanSubmit(...)`（审批轴 Bean 守卫）。豁免 7 条规则里第 1（调用集只含至多一次持久化原语）、2（不含其他域 `I*Biz`）、3（不含 `*Calculator|Dispatcher|Poster|…`）、6（副作用方法白名单）四条，以及 Processor per-mutation、跨域禁连，都能直接写成调用边上的谓词；第 4（循环内写入）与第 5（金额四则）需要 AST/`dataFlows`，超出纯调用图。
- **扩展点的正确定义（`entropy:docs-for-ai/02-core-guides/delta-customization.md`，本版更正）**：`_gen` 不是扩展点，它是 Delta 概念在代码生成上的体现——机器生成部分与手写部分分离（`Xxx extends _Xxx`），一般不重叠。二次开发的扩展点是 **bean 级的 Delta 覆盖**：在 `_vfs/_delta/{layer}/…/beans/*.beans.xml` 中注册一个子类实现（`ProcessorEx` 之类），**bean id 保持不变、只把 `class` 换成子类**，子类通过 `@Override` 定制已有方法；所有经该 bean id 注入的调用方自动走到新实现。`erp:` 的实例：`erp-hr-service/src/test/resources/_vfs/_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml` 把 id `app.erp.hr.service.statemachine.ErpHrLeaveRequestStateMachine` 的 class 换成 `…ErpHrLeaveRequestStateMachineDelta`（另一例 `erp/common/beans/app-service.beans.xml` 把 `nopDataAuthChecker` 换成 `ErpRoleDataAuthChecker`）。erp 的子类命名用的是 `*Delta`（`*Ex.java` 为 0 个）。指南同时警告：Delta 文件忘写 `x:extends="super"` 会整文件替换、其余 bean 无声丢失——这本身就该是一条可机检的 pattern。
- **因此"bean 的 protected/public 方法"在这个模型下确实是扩展面**：只要 bean 的 class 可被子类替换，该类每个非 final、非 static、子类可见的方法都是一个可覆写点；不需要基类提供模板方法钩子。前一条关于 `_gen` 基类只有 `newInstance` 的实测事实仍然成立，但它的含义是"`_gen` 不是扩展机制"，而不是"这些方法不是扩展点"——初稿据此否定扩展面，是错的。
- **扩展点的可分析定义**（全部可由图 + 装配面判定）：`extension-point = (beanId, class, method)`，其中 beanId 来自 base `beans.xml`（`analyzed/erp-assembly/beans.json` 已有 103 个文件 / 29 个 delta bean 声明），class 的可覆写方法来自 `symbols`（`accessModifier ∈ {public, protected}`、非 final、非 static），**有效性**来自 `calls`——该方法在基线路径上是否被调用（从 `@BizMutation` / `@BizAction` / xbiz 绑定入口出发可达），**爆炸半径**来自 `callers`——覆写它会影响哪些入口。这正是"BizModel 方法 → 注入的 bean → bean 的方法 → 它调用的 protected/public 方法"这条链路的价值：它就是二次开发者的可定制面清单及其影响面。现有 Delta 覆盖（29 个声明）则是"已被使用的扩展点"的实测清单。
- **两个需要先验证的图事实**：(a) **多态分派**——调用边落在声明类型（接口或基类方法）上还是已解析到实现类？若未解析，"bean 方法又调用了谁"要经 `inheritances` 手动下钻，且 beans.xml 的装配决定唯一实现，图本身不含 IoC 接线。(b) **字符串绑定边**——xbiz `<action>` ↔ Java 方法、XPL 内的调用、`bo:triggerStateChange` ↔ 状态机，Java 解析器看不到，依赖 `resourceDependencies` 与 `semanticEdges`（`provenance=FRAMEWORK_INFERENCE`）补边；这正是 `code-semantics` 存在的理由，也是 K-2 接通后第一件要核对的事。两项本次均未打开 erp 索引实测。
- **边界**：pattern 语言只做图上的形状匹配（闭包、入度、名字模式、注解过滤、模块归属），不做表达式语义；不引入通用查询语言。`getGraphFingerprint` 缺席期间，每个 pattern 结果携带导出文件的 `sha256` 作为本地指纹并明示非 nop-code 指纹。
- **顺带可立即获得的价值**：`code-semantics` 引擎默认开启（`nop.code.code-semantics.enabled` 缺省 true），平台基线在 `nop-code-meta` 的 classpath 上，所以按默认配置 erp 索引建立时类折叠、属性归一、使用面分类应当已经生效（**本次未打开该索引实测**）。K-2 一旦接通，`usages` / `semanticEdges` 集合里就带有"标准动作 vs 业务动作 / 前端 vs 后端 / 读写程度"的分类，不需要本仓再做任何分类规则。

### K-12 [P2] 生命周期知识包进对象图

- **事实**：`erp-knowledge` 包有 1553 对象与 3342 条类型化链接（`covers` 1051 / `evidence-for` 529 / `documented-in` 135 / `tracked-by` 22 / `annotates` 3，及其逆边），但只经 recipe 的索引遍历可查；`knowledge-objects.sqlite` 中没有 DOC/FEAT/TC 类型对象，链接 0，图导航与 `impactAnalysis` 看不到它们。
- **要做**：把知识包对象与类型化链接铸为知识对象与 TypedLink（T5 已为 derived-knowledge 做过精确引用连接，是先例），使 `FIN-VOUCHER-001` 这类特性节点进入图导航、影响分析与治理报告。这比 K-7 等待的 registry 适配器工作量小，且数据已在手。

### K-10 [P3] 小样本结论不外推

- **事实**：MC-08 BOM 环检查样本 2 张 BOM / 3 行；MC-09 凭证平衡 2 模板（1 unproven、1 vacuous、0 balanced）；注解 5 条。
- **要做**：这三项的"0 环 / 0 invalid"不能作为"制造与财务模型正确"的证据引用；在基准题与报告中带上样本量，样本低于阈值时标 `VACUOUS`（四态报告已有该态，直接用）。

## 6. 与 nop-research 既有建议的关系

`~/app/nop-research/docs/analysis/2026-12-20-1540-kms-nop-platform-improvement-proposals.md` 的 N-1…N-12 在 12-20 之后被 `nop-platform-proof-completion-roadmap.md` 吸收，本次实测的状态：

| 条目 | 状态 | 证据 |
| --- | --- | --- |
| N-3 检查器修复 | 已交付 | `npm run check:proofs` 20/20 |
| N-6 非空性与四态 | 已交付 | `check-report-v1` 四态 + 汇总恒等式 |
| N-4 普查 | 已交付 | `census.mjs` + `nop-census-v1` |
| N-1 运行时语义对齐 | 语义模型已交付；**差分未交付** | §5 登记表 pending |
| N-2 显式状态判定 | 收窄版已交付；真实语料不可判 | `nondomain` |
| N-5 守卫动态穷举 | **已交付**（erp 侧 103/103 dynamic） | 附录 A-9 |
| N-7 task/wf 语义升级 | 已交付但 WARN 封顶 | 待差分 |
| N-8 治理数据面 | 机制在，**链接 0** | 附录 A-5 |
| N-11 `fsm-lib` 归位接线 | 已交付 | `package.json` + CI |

即 12-20 提的"先能跑不假绿"（N-3/N-6/N-11）与"弄清对象"（N-4/N-5）两条已完成；"判定升级"（N-1 差分、N-2 可判性）与"治理数据面"（N-8）两条未完成。本报告的 K-3、K-5、K-7 是它们在 12-26 的延续，不是新议题。

## 7. 局限与未验证项

- **未重新摄入**：所有 `analyzed/` 数字是既有产物的回放，不是对 `erp:` 当前 HEAD 的重跑；`erp:` 工作树另有 126 项未提交改动，本次只读未触碰。
- **未运行任何被测系统**：没有执行 Java 测试、没有启动 knowledge-query 服务、没有调用模型端点；检索质量（R1–R7 评测）未复测。
- **`entropy:` 未重新测量**：涉及 entropy 的数字（2 + 试点模型、163 task、84 xwf、150 状态轴 → 105 Bean、TLC 试点）均引自本仓记录。
- **extended 判定未重跑**：对 4 个手写模型的 `nondomain` 结论引自 `fsm-proof-toolchain.md` §6 WI11；本次尝试以 `--report /dev/stdout` 重跑未取得可用输出，已放弃而不是猜测。
- **LOC 口径**：Java 行数按 `src/main` 下非 `target` 文件 `cat | wc -l`，含注释与空行，未区分测试与生成之外的工具类；只用于量级比较。
- **wf 口径不一致**：census 记 erp 4 个 xwf，本次 `find '*.xwf'` 得 7，差异未归因（可能含 `_dump` 或新提交），两数并列不择一。
- **AI 答案未评分**：14 题答案记录只过了机械检查，本报告未评价其叙述质量。
- **独立性**：本报告由单一会话撰写，未经过独立审查；其中 K-1 的事实（convergence exit 1）可由一条命令复核，建议先复核再承接。

## 附录 A：实测命令与结果（2026-12-26）

排除口径：`target/`、`_dump/`；`analyzed/` 为 gitignored 本机数据面。

| 编号 | 命令（在 `kms:` 或 `erp:` 根执行） | 结果 |
| --- | --- | --- |
| A-1 | `node tools/benchmark-verify.mjs --benchmark <erp 11 题>.json` | `OK（11 题）` exit 0 |
| A-2 | 同上，entropy 6 题 | `OK（6 题）` exit 0 |
| A-3 | 同上，customization 14 题 | `OK（14 题）` exit 0 |
| A-4 | `node tools/convergence.mjs --consistency analyzed/erp-model/consistency-report.json` | `error=38 warn=104 info=3922 attributed=0 unexplained=142 deepQuestionsFailed=0`，exit 1 |
| A-5 | `sqlite3 tools/knowledge-query/index-data/knowledge-objects.sqlite` | objects 5764 / links 0 / anchors 9887 / unresolved 0 |
| A-5 | `sqlite3 …/kb.sqlite` | docs 14 / chunks 8225 / nop_resources 0 / nop_resource_edges 0；`last_index_at` 2026-12-20 |
| A-6 | `node -e "…registry.json…"` | entries 87（measured 73 / heuristic 14 / diagnostics 14）；按手段：config 25、delta 16、model-first 11、eav-dyn 7、module-assembly 7、verification 6、reserved-layer 6、processor 4、bizloader 3、tenant 2 |
| A-7 | `node -e "…state-machine-proofs.json…"` | total 107 / pass 787 / fail 64 / na 213 / vacuous 6；FAIL 分布 P1 18、P3 44、P2 1、P4 1；P5 107 NOT-APPLICABLE；S 104 NOT-APPLICABLE |
| A-8 | `node -e "…consistency-report.json…"` | 368 三件套 / 481 ORM / 113 meta-less；MC-06 142（38 error / 103 warn / 1 info）；MC-07 0 环；MC-08 0 环；MC-09 1 warn + 1 info |
| A-9 | `npm run check:proofs` | tests 20 / pass 20 / fail 0，exit 0 |
| A-9 | `erp:` `find … *.xbiz`、`grep -rlE '<c:script|…'` | xbiz 736；含内嵌 XPL 39；`<c:script` 116；内嵌 state-machine 0 |
| A-9 | `erp:` `find … src/main … *.java` | 非生成 409,974 行；`_gen` 429,857 行；`*Processor*.java` 496 |
| A-9 | `erp:` `state-machines/` | 手写 4；`generated/` 103；`provenance: dynamic` 103；`final: inferred` 2；`*.rule.xml` 0；`task.xml` 0；`*.xwf` 7 |
| A-10 | `erp:` `git log --since='2026-12-21 12:00'` | 51 提交；其中触及 orm/xmeta/xbiz 2 |
| A-11 | `analyzed/*/` 文件时间 | erp-annotations 12-21；erp-orm 12-21；erp-runtime 12-21；erp-config 12-22；erp-assembly 12-22；erp-model 12-23；erp-customization-registry 与 erp-knowledge 12-25 |
| A-12 | `analyzed/erp-annotations/annotations.json` | 5 条（risk 2 / derived 1 / rationale 2） |
| A-13 | `erp:docs/generated/knowledge-export/manifest.json` + 六族 JSON 遍历 | schema `knowledge-export/v1`；DOC 392 / FEAT 135 / ISSUE 32 / RUN 3 / ANN 5 / TC 986；1553 对象；typedLinks 3342（covers 1051 / covered-by 1051 / evidence-for 529 / evidenced-by 529 / documented-in 135 / tracked-by 22 / tracks 22 / annotates 3）；312 个对象无链接；`sourceCommit` `f7ca276d` |
| A-13 | `node tools/ingest-knowledge-export.mjs --recipe feature-coverage --id FIN-VOUCHER-001` | feature + 2 个 evidenceRuns + 1 issue + TC 列表（前 10 个已打印） |
| A-13 | `ls -la erp:_tmp/nop-code-db/` | `db.mv.db` 3,393,105,920 字节，2026-12-23 22:37；同目录 `nop-code-index.log` |
| A-13 | `ls entropy:nop-code/nop-code-cli/.../cli/` | `IndexCommand` / `ExportCommand` / `GraphCommand` / `ContentFindCommand` 存在 |
| A-13 | `find … -name 'symbols.ndjson'` | 仅 `entropy:nop-code/nop-code-service/target/export-artifact-test/exp-split-*/`（测试产物，最新一份 41 个 symbol）；无 erp 导出 |
| A-13 | `entropy:nop-code/…/code-semantics.xdef`、`CodeIndexService.java:469-507`、`platform-semantics-design.md` | 五个规则族；装载目录 `/nop/code-semantics`、后缀 `.code-semantics.xml`；开关 `nop.code.code-semantics.enabled` 缺省 true；基线 `nop-baseline.code-semantics.xml` 五族各 1 条；`nop-kernel` 中检索 xdef 模型 JSON 装载器 0 命中；`find erp: -name '*.code-semantics.xml'` 0 个 |
| A-13 | `wc -l erp:docs/architecture/{processor-extension-pattern,processor-per-mutation-exemption-registry,service-layer-orchestration,cross-domain-flow-orchestration,data-dependency-matrix,cross-domain-constraints}.md` | 199 / 269 / 243 / 191 / 932 / 59，合计 1893 |
| A-14 | nop-code 修复后 erp 重建（211 源码根）+ 导出 + 摄入 + 判定（2026-12-26 晚） | calls 49,991 → 108,464；src/main 跨类边 96 → 23,445（48.0%）；`cancel → AbstractCancelProcessor.cancel@111`；`ingest-code-export` exit 0；`check:arch` summary applicable=43 / pass=2 / fail=41（PROC-01 40 FAIL / PROC-02 PASS / PROC-03 11 处 FAIL / 472 NA）；判定器单测 5/5 |

未执行的命令：`pnpm -C tools/knowledge-query test`、ingest 全量重跑、Java 测试、TLC。
