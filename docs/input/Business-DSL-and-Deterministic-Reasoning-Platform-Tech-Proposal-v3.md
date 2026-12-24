# 需求层业务 DSL 与确定性推理平台技术方案(修订版 v3)

## 0. 摘要

### 0.1 方案定位

本方案为业务逻辑建立一套**可计算的需求层模型**,由三层组成:

1. **载体层**:XML 结构 + XDef 元模型 + Delta 差量合并 + JS 子集表达式(Formal-XLang)。所有模型共用一套解析器、校验器、IDE 支持和差量机制。
2. **语义与推理层**:各模型统一降级到语义内核(Core IR)。推理引擎在可判定片段上完成以下工作,每条结论都附带**证明等级**、**证据**和**归因**:
   - 类型、单位与定义性检查
   - 穷尽性分析
   - SMT 求解与状态机验证
   - 可变性感知验证
   - 差分归因与变体保持检查
   - 字段生命周期一致性扫描
   - 影响传播
3. **AI 协同层**:LLM 不是事实来源,它负责四件事:
   - 把自然语言草拟成 Delta
   - 把推理结果解释成报告
   - 对确定性缺口提出补全建议
   - 处理无法形式化的语义

   AI 的建议必须回灌验证并附验证记录,报告必须通过结论校验器(含完整性规则)。

目标是对"新增一种计息方式"这类变更,给出可审计的回答:

- 是否冲突:哪些是新增冲突,哪些是存量问题,哪些是消除
- 需要哪些字段
- 规格层哪些地方要处理
- 哪些类和方法受影响,哪些由生成或直接执行自动覆盖
- 哪些测试要补
- 哪里是分析盲区
- 哪些结论依赖语义假设或环境公理

### 0.2 相对 v2 的修订要点

| 来源 | 保留 / 吸收 | 修正 |
|---|---|---|
| v2 主体 | XDef 统一元模型、Delta 合并、Core IR、五级证明等级、Datalog 影响传播、差分归因、放松分析、组合验证、结论校验器 | 见下表 |
| 评审意见一 | 证明对象等于执行对象、差分归因、放松分析、可信度声明、AI 克制、落地顺序 | 修正 §10 示例中 `schedule` 定义性基线与 Delta 不一致;严格定义 `requiredWhen`/`absentWhen`/`presentIff`;结论校验器增加 V8 完整性;报告区分"原样结论"与"采纳后结论";拆分"推理可靠性"与"输入完整性";显式环境公理;修正 TH-01 注释;守卫结构化为可合并合取项;结论分 Error/Obligation/Advisory;补 150% 模型规模估算;收窄 P1、补对照组 |
| 评审意见二 | 变体保持检查;建议重验证证据与联合验证;字段"最早写入状态"扫描;归因记录语义假设;环境公理补充(事件投递、事件顺序、时区、外部数据时效);基线"全绿"可信度 | 纳入 §7 检查清单;明确 Delta 作用域为可判定谓词;语义等价定义在可观察行为上;补充意图—作用域—断言一致性、修复完整性、合并规则冲突矩阵、写入者完整性、反例回放、语义版本影响分析、结论分类与门禁映射 |

---

## 1. 背景与目标

### 1.1 现状问题

1. **需求不可计算**:需求散落在 PRD、Jira 和代码注释中,影响分析依赖个人经验,漏改率高。
2. **概念多份副本**:同一业务概念(如计息方式)在需求、代码分支、数据库、JSON 序列化、报表、批处理中各有一份,彼此没有关联。
3. **冲突暴露太晚**:决策重叠、状态机缺口、监管上限被突破等问题,往往到测试或生产阶段才暴露。
4. **AI 直接读代码不可靠**:让 AI 直接读代码回答影响面,结果不稳定、不可审计,召回率无法度量。

### 1.2 目标

| 编号 | 目标 | 验收指标 |
|---|---|---|
| G1 | 业务语义完整、无歧义地表达 | 核心域 ≥90% 的规则、公式、状态可形式化;`opaque` 块占比持续下降 |
| G2 | 高层可证明 | 关键监管与资金性质达到 PROVED 或 BOUNDED |
| G3 | 冲突检测与归因 | 历史缺陷回放检出率 ≥80%;每条冲突都标注新增、存量或消除 |
| G4 | 影响分析到类和方法 | 历史 PR 回放:must-modify 召回率 ≥90%,精确率 ≥70%;盲区 100% 列出 |
| G5 | AI 回答可追溯 | 100% 的论断附证据 ID 和等级,并通过结论校验器(含完整性规则) |

### 1.3 非目标

- 不追求从规格全量生成业务系统。只对 ADT、DTO、序列化注册、测试等骨架做生成,只对高风险公式和决策表做直接执行。
- 不追求对任意性质做完全自动证明。用证明等级如实报告。
- 不替代 PRD 的叙述性内容。

### 1.4 可信度声明(写入平台说明与报告页脚)

- **PROVED 是相对于规格模型的结论**。规格与代码是否一致,由直接执行、代码生成、注解对账、场景测试和影子校验分层保证。
- **推理可靠性**与**输入完整性**是两个正交维度。影响分析的结论标为 `DERIVED(图谱完整性:召回率 X%,盲区 N 处)`,不裸标 PROVED。
- **代码影响的完整性取决于代码图谱的完整性**。平台始终列出盲区清单,并公布最近一期历史 PR 回放得到的召回率和精确率。
- 平台不使用"100%"或"零幻觉"之类的措辞。
- 基线通过全部检查不等于模型正确。报告固定包含"本次检查未覆盖的性质"一节。

---

## 2. 总体架构

```
┌───────────────────────────────────────────────────────────────────────────┐
│ 交互层:IDE(XDef 驱动补全/校验) │ 图形视图(状态/流程/决策表) │ Excel │ 问答工作台 │
└──────────────┬──────────────────────────────────────┬─────────────────────┘
               │                                      │
┌──────────────▼───────────────────────┐   ┌──────────▼──────────────────────┐
│ 载体层                                 │   │ AI 协同层(MCP)                  │
│ XML 模型 + XDef 元模型校验               │◄──┤ 意图识别→Delta 草拟→工具调用      │
│ Delta 合并(Base⊕Δ,带来源与作用域)       │   │ →补全建议回灌(附验证记录)→报告    │
│ Formal-XLang 解析/类型/单位检查          │   │ →结论校验器(含 V8 完整性)         │
└──────────────┬───────────────────────┘   └──────────▲──────────────────────┘
               │ 降级                                   │ 工具调用
┌──────────────▼──────────────────────────────────────┴─────────────────────┐
│ Core IR + 语义图谱(每个基线/变更一份快照,节点带 provenance 与语义版本)          │
└───┬────────────┬────────────┬─────────────┬────────────┬──────────────────┘
┌───▼─────┐ ┌────▼─────┐ ┌────▼──────┐ ┌────▼──────┐ ┌────▼────────────────┐
│静态分析   │ │SMT        │ │状态机验证   │ │差分归因     │ │影响传播(Datalog)      │
│类型/单位/ │ │Z3(+cvc5)  │ │SMT 归纳/   │ │Base vs     │ │mustHandle/mustReview │
│定义性/穷尽│ │特性/决策/  │ │k-induction │ │Base⊕Δ      │ │/blindSpot/test       │
│/数据流/   │ │定理       │ │nuXmv(活性) │ │+unsat core │ │+DERIVED 等级          │
│字段生命周期│ │           │ │            │ │+变体保持    │ │                      │
└─────────┘ └──────────┘ └───────────┘ └───────────┘ └────────┬─────────────┘
                                                            │
┌───────────────────────────────────────────────────────────▼────────────────┐
│ 代码侧:SCIP + 补充索引器(Spring/MyBatis/Jackson/MQ/配置/字面量启发)             │
│ 绑定:@SpecBind + bind.xml + AI 推断(待确认) │ 对账/漂移/盲区统计                  │
│ 规格运行时:Formal-XLang 解释器(直接执行) │ 代码生成器 │ 影子校验/axiom 监控        │
└────────────────────────────────────────────────────────────────────────────┘
```

---

## 3. 设计原则

1. **一套载体,多种模型**:所有模型都是 XDef 定义的 XML 树,解析、校验、补全、Delta、可视化和 Excel 转换都由元模型驱动。
2. **单一语义内核**:跨模型的引用和冲突检测都在 Core IR 上完成。
3. **证明对象等于执行对象**:数值语义(精确有理数加显式舍入点)在 SMT 编码、解释器和生成代码中完全一致。
4. **可判定片段优先**:语言刻意收敛到有限域、线性算术、有界集合和有界时序。超出部分降级处理并如实标注。
5. **确定性与 AI 严格分层**:能算出来的不让 AI 猜。AI 的产出必须回验,并附验证记录。
6. **一切有 ID、一切可追溯、一切可归因**:每个节点带稳定 ID、来源和语义版本。每条结论带等级、归因,并区分新增、存量、消除。
7. **从构造上防漂移**:优先采用直接执行和代码生成,其次是注解对账,最后用影子校验兜底。
8. **盲区显式化**:分析不到的地方必须列出来,不能静默忽略。
9. **范围显式化**:Delta 必须声明作用域;超出作用域的语义差异由变体保持检查自动报告。
10. **假设显式化**:环境公理、公平性假设、语义规则版本都是证明的一等公民,纳入声明、监控和失效标记。

---

## 4. 载体层

### 4.1 XML + XDef 元模型

每类模型都有一份 `.xdef` 元模型,定义以下内容:

- 节点结构
- 属性类型:如 `var-name`、`type-ref`、`xlang-expr`、`enum:…`
- 必填项
- 唯一键(Delta 合并时用于匹配节点)
- 表达式属性的求值上下文
- 合并规则:同一节点同一属性被多个 Delta 修改时的语义(见 §4.2)

元模型同时驱动以下能力:

- 解析与结构校验
- IDE 补全和跳转。可生成 XSD 供通用 XML LSP 使用;采用 Nop 时直接使用其 IDE 插件。
- Excel 双向转换(决策表、字段表)
- 图形化视图(状态机、流程)
- 只读文本视图:把 XML 渲染成类似 v1 的简洁文本,方便业务阅读

### 4.2 Delta 差量机制

**合并语义**

```
EffectiveModel = Base ⊕ Δ₁ ⊕ Δ₂ ⊕ …
```

- **节点匹配**:按元模型声明的键属性(`id`、`name`、`variant`)匹配节点。
- **合并操作**:`x:override = merge | replace | remove | append | prepend`,默认是 `merge`。
- **顺序**:新节点默认追加到末尾,可用 `x:before` / `x:after` 指定位置。
- **结构冲突**:两个 Delta 对同一节点的同一属性做了不同修改时,合并阶段直接报"结构冲突" C11,类似 Git 冲突。
- **来源追踪(provenance)**:合并后模型中的每个节点都记录来源链,例如 `base:domain.xml#L42 → CHG-2024-031/domain.delta.xml#L8`。差分归因依赖这份信息。
- **作用域**:每个 Delta 必须声明 `scope`,一个可判定的谓词(如 `f_Flexible`、`repayment is Flexible`)。未声明作用域时,变体保持检查默认报告全部语义差异,不得默认通过。
- **语义版本**:每个 Delta 记录它依赖的语义规则版本(如 `requiredWhenSemantics=presentIff@v2`、`mergeRule=override@v1`)。语义版本变化时,相关结论自动失效并重算。

**合并规则冲突矩阵**

| 情形 | 合并语义 |
|---|---|
| `required="true"` 与 `requiredWhen` 同时存在 | 默认报结构冲突;若显式声明 `x:override="replace"`,以替换者为准,并在 provenance 中记录 |
| `default` 与 `requiredWhen` | 允许共存,但必须证明 `requiredWhen` 为真时 `default` 不生效;否则报 C4 |
| `derived` 与 `check` | 允许共存;`check` 作用于派生值,写检查仍禁止 |
| `managedBy` 与流程写入 | 流程写入必须经状态机迁移,否则报 C8 |
| 同一表达式的多个 Delta 修改 | 若表达式已结构化为可按键合并的节点(见下),按子节点合并;否则报 C11 |
| `absentWhen` 与 `requiredWhen` 对同一字段同时成立 | 报 C1 逻辑不一致 |

**守卫与条件表达式的结构化**

常被多方修改的表达式必须结构化到可用唯一键合并的粒度,而不是整体字符串替换。例如:

```xml
<guard id="T2.guard">
  <and id="g-status"><![CDATA[ today > c.schedule.nextDueDate ]]></and>
  <and id="g-due"><![CDATA[ c.schedule.currentDue > 0 ]]></and>
</guard>
```

这样两个 Delta 可以各自追加合取项,不必触发 C11。此思路适用于守卫、`requiredWhen` 条件、`applicableWhen`、决策表 `domain` 等。

**用途**

| 用途 | 说明 |
|---|---|
| 需求变更 | 变更包 = 若干 Delta 文件 + 变更元数据(§6.10) |
| 产品 / 机构定制 | 租户级 Delta 叠加在标准基线上 |
| What-if 推演 | 临时 Delta,不提交,只分析 |
| 版本基线 | 基线 v(n+1) = 基线 v(n) ⊕ 已合入的变更 |

**粒度建议**:分支逻辑优先写成 `<match>` / `<case>` 结构节点,不要写在 CDATA 的 if-else 里。这样 Delta 可以只增删单个分支,影响分析也能精确到分支级别。

### 4.3 表达式语言 Formal-XLang

Formal-XLang 是 JS 表达式子集,外加少量扩展。

| 类别 | 允许 |
|---|---|
| 字面量 | 数字(**精确十进制,不是 IEEE double**)、字符串、布尔、`Type.CONST` 枚举常量、`date('2024-01-01')` |
| 运算符 | `+ - * /`;`%`(仅整数);比较运算;`&& \|\| !`;`?:` |
| 扩展运算符 | `a implies b`(优先级最低);`x is Variant`(ADT 变体判断);`x in [A, B]`(集合成员判断,语义与 JS 的 `in` 不同,由解析器按扩展处理) |
| 访问 | 成员访问;Option 上的 `?.` 和 `getOr(x)` |
| 白名单函数 | `min max abs clamp round(x, scale, mode) floor ceil pow(x, n:int)`;`days(d1, d2) addDays addMonths`;`sum count all any find filter map`(只能作用于有界列表,参数为箭头函数) |
| 上下文变量 | `today`、`cmd`、`c` 等,由模型节点声明 |
| 禁止 | 赋值(动作块除外)、循环、函数声明、`new`、`this`、异常、正则、I/O、`Date.now`、`Math.random`、任意闭包 |

**写法约定**

- 动作只能用 `<assign field="…" expr="…"/>` 表达。
- XML 属性中不能出现 `<` 和 `&`,含这两个字符的表达式一律放在 CDATA 元素中。
- 决策表的区间可以用 `[0,12)`、`(90,*)` 这样的记法,以避免转义。
- **字面量 `0` 是单位多态的**:可赋给任意数值类型(含 `Money`),但仅限字面量 `0`,非常量表达式不享受此规则。
- `range(1, n)` 要求 `n` 为无量纲整数;带 `month`/`day` 单位的量必须先显式转为整数(如 `c.term / ONE_MONTH`)。

### 4.4 类型系统

| 构造 | 语义 | 推理用途 |
|---|---|---|
| `int`、`bool`、`string`、`Date` | 基础类型,`Date` 编码为日序号 | — |
| `decimal(p,s)` | 定点小数 | 舍入、精度检查 |
| `unit="…"` | 量纲,如 `CNY`、`1/year`、`1/day`、`day`、`month`、`day/year` | 单位检查;禁止隐式换算 |
| `enum` | 无载荷的有限域 | 穷尽性检查 |
| `adt` / `variant` | sealed 和类型,变体可带字段 | 穷尽性检查;变体专属字段由结构保证存在 |
| `Option<T>` | 值可能缺失,且缺失没有结构规律 | 强制使用 `match` 或 `getOr` |
| `requiredWhen` / `absentWhen` / `presentIff` | 实体字段的存在性条件 | 定义性分析:按路径条件证明访问合法 |
| `List<T> maxSize=N` | 有界列表 | 有界展开;不可实际展开时用归纳公理 |
| `extern-func` + `axiom` | 外部依赖的签名与假设 | 证明中作为假设使用;运行时监控 |
| `action` 契约 | 内置或外部动作的前置、后置条件 | 流程串接证明 |

**`requiredWhen` / `absentWhen` / `presentIff` 的严格语义**

| 构造 | 语义 | 读检查 | 写检查 |
|---|---|---|---|
| `requiredWhen C` | `C ⇒ def(f)`(充分条件) | 在 `¬C` 路径上读,不保证有定义,必须用 Option 或报 C4 | 在 `¬C` 路径上写,不自动非法,但需证明写入有定义 |
| `absentWhen C` | `C ⇒ ¬def(f)` | 在 `C` 路径上读,报 C4 | 在 `C` 路径上写,报 C4 |
| `presentIff C` | `def(f) ⇔ C` | 在 `¬C` 路径上读,报 C4 | 在 `¬C` 路径上写,报 C4 |

`required="true"` 等价于 `presentIff true`。Delta 合并时 `required="true"` 与 `requiredWhen` 同时存在,默认报 C11,除非显式 `x:override="replace"`。

**`requiredWhen` 与 Option 的区别**

- `presentIff` 表示"是否存在"可以由其他字段推出。在条件成立的路径上可以直接访问,否则报未定义引用。
- `requiredWhen` 是充分条件,不成立时字段可能仍有定义,也可能没有;读访问必须显式处理缺失。
- Option 适用于"是否存在"无规律可循的情况,必须显式处理。

**单位换算**:年、月、日之间**不提供隐式换算**。换算因子(如 `YEAR_BASIS = 365 day/year`)本身就是业务决策,必须以常量的形式显式出现。

### 4.5 数值与舍入语义

1. **精确中间值**:中间计算采用精确有理数,不发生任何隐式舍入。
2. **显式舍入点**:舍入只发生在以下两处:
   - 公式声明的 `roundAt="result"`
   - 显式调用的 `round(x, scale, mode)`

   舍入模式支持 `HALF_UP`(对负数向远离零方向舍入)、`HALF_EVEN`、`DOWN`、`UP`。
3. **赋值规则**:把值赋给 `decimal(p,s)` 时,如果该值不在舍入点上,且无法证明它能精确表示,编译报错"需要显式舍入"。例如 `annualRate / 12` 不能直接赋给 Money。
4. **三端一致**:

   | 端 | 实现方式 |
   |---|---|
   | SMT 编码 | 中间值用 `Real`(精确有理数);舍入用 `to_int` 编码,例如 `HALF_UP(x, 2) = to_int(x·100 + 1/2)/100`(x ≥ 0) |
   | 解释器 | 用 BigFraction 精确计算到舍入点,再转为 BigDecimal |
   | 生成代码 | 调用同一个运行时库 |

5. **热路径优化**:可以声明 `intermediateScale`。一旦声明,它就成为规格的一部分,SMT 编码随之变化。
6. **精度溢出**:超出 `p` 的情况由 SMT 在声明的输入界内检查,结果是警告级。
7. **三端一致性测试套件**:对同一组边界用例(舍入、负数 HALF_UP、日期加月、单位换算、`requiredWhen` 定义性),SMT 编码、解释器、生成代码必须给出完全一致的结果。该套件是发布门禁的一部分。

---

## 5. 语义内核 Core IR

**逻辑基础**:多类别一阶逻辑,加上迁移系统,再加上数据流图。

| 组成 | 内容 |
|---|---|
| 类别 | `Bool`、`Int`、`Real`(精确有理数)、`Date`(→Int)、`Enum`、`ADT`(→标签 + 各变体字段)、`Record`、`List≤N`、`Ref` |
| 项 | 变量、字段、算术、`ite`、`match`、有界聚合、未解释函数(`extern-func`)、舍入算子 |
| 附加信息 | 每个项附带单位向量和定义性谓词 `def(t)` |
| 迁移系统 | 状态机降级为 `guard ∧ s' = target ∧ x' = update(x)`;流程降级为 CFG + 读写集,并行网关按 Petri 网语义处理 |
| 可变性 | 特性模型降级为布尔变量 `f_*` 和约束 `FM`;`bind` 把特性与领域谓词连接起来;所有检查都在 `FM ∧ Bind` 的假设下进行(150% 模型) |
| 环境公理 | 时间、调度、事件投递、事件顺序、时区、外部数据时效等显式声明为 axiom,参与证明并接受运行时监控 |

**元素(节点)**

```
Type, Const, Enum, Adt, Variant, Field, ExternFunc, Axiom, Formula(+Case), Decision(+Row),
StateMachine(+State,+Transition), Flow(+Step,+Gateway), Action, Command, Event, Api,
Invariant, Theorem, Scenario, Feature, FeatureConstraint, Requirement,
CodeSymbol, DbColumn, MqTopic, ConfigKey, Test
```

**依赖边**

| 边 | 含义 |
|---|---|
| `reads`、`writes` | 读写字段 |
| `matchesOn(X, Adt/Enum)` | 按类型分情况处理 |
| `covers(X, Variant)` | 显式覆盖某个变体 |
| `hasDefault(X)` | 有默认分支 |
| `calls` | 调用公式、决策或动作 |
| `guards`、`triggers`、`emits` | 迁移守卫与事件关系 |
| `constrains(Inv/Theorem, X)` | 约束关系 |
| `assumes(Theorem, Axiom)` | 证明依赖的假设 |
| `verifies(Scenario, X)` | 场景验证 |
| `implements(CodeSymbol, X)` | 代码实现 |
| `generatedFrom(CodeSymbol, X)` | 代码由规格生成 |
| `executes(Runtime, X)` | 规格被直接执行 |
| `refs(X, Requirement)` | 来源需求或法规 |
| `bindsFeature`、`exposes(Api, Field)` | 特性绑定;接口暴露字段 |
| 代码侧 | `switchOn`、`accessesColumn`、`codeCalls`、`consumesTopic`、`testCovers` |

**环境公理清单(必须显式声明)**

| 公理 | 示例 | 影响 | 监控 |
|---|---|---|---|
| 调度频率 | `DailyClose` 每自然日恰好一次 | T7 的 `overdueDays + ONE_DAY` | 运行时计数 |
| 时钟单调 | `today` 单调递增 | 逾期天数、到期判定 | 运行时断言 |
| 事件投递语义 | 至少一次 / 恰好一次 | INV-LN-01 的 sum 递推;需幂等性公理或去重键 | 事件去重计数 |
| 事件顺序 | 同一自然日内还款与 `DailyClose` 的先后 | 逾期判定 | 顺序断言 |
| 时钟与时区 | 自然日按哪个时区划分;跨日切换是否原子 | 日期计算、批处理边界 | 时区配置检查 |
| 外部数据时效 | 利率上限参数何时生效(快照/实时) | TH-01、TH-03 | 参数版本监控 |
| 公平性 | `strong(Repaid)`、`strong(WriteOff)` | SM-P-01 活性 | 假设依赖标记 |
| 调度器不重入 | 同一合同不并发执行 `DailyClose` | 迁移确定性 | 锁/幂等断言 |

**环境公理一致性**:环境公理集本身必须可满足;不可满足时,依赖它的结论全部标记为"假设失效",不得标 PROVED。

---

## 6. 模型族

各模型都以 XDef 定义,统一放在 `/bizspec/schema/*.xdef`。下文以贷款计息域贯穿说明,**示例即为 §10 所用的基线**。基线在本平台下全部检查通过;但基线通过检查不等于模型正确,§10.1 同时列出"未覆盖性质"。

### 6.1 领域模型(domain)

```xml
<domain x:schema="/bizspec/schema/domain.xdef" name="finance.loan" version="2024.06">
  <types>
    <type name="Money"     base="decimal" precision="18" scale="2"  unit="CNY"/>
    <type name="Rate"      base="decimal" precision="12" scale="10" unit="1/year"/>
    <type name="DailyRate" base="decimal" precision="12" scale="10" unit="1/day"/>
    <type name="Days"      base="int" unit="day"/>
    <type name="Months"    base="int" unit="month"/>
  </types>

  <constants>
    <const name="RATE_CAP"        type="Rate" value="0.24" req="REG-001" displayName="监管年化利率上限"/>
    <const name="YEAR_BASIS"      base="int" unit="day/year"   value="365" displayName="计息基础"/>
    <const name="MONTHS_PER_YEAR" base="int" unit="month/year" value="12"/>
    <const name="ONE_DAY"         type="Days"   value="1"/>
    <const name="ONE_MONTH"       type="Months" value="1"/>
  </constants>

  <enums>
    <enum name="LoanStatus" values="APPLIED,ACTIVE,OVERDUE,SETTLED,WRITTEN_OFF"/>
    <enum name="Bucket"     values="PENALTY,INTEREST,PRINCIPAL"/>
  </enums>

  <adts>
    <adt name="AccrualMethod" displayName="计息方式" req="REQ-LN-010">
      <variant name="AnnualFixed" displayName="固定年利率">
        <field name="annualRate" type="Rate">
          <check><![CDATA[ annualRate > 0 && annualRate <= RATE_CAP ]]></check>
        </field>
      </variant>
      <variant name="AnnualFloating" displayName="基准利率+点差(上限截断)">
        <field name="benchmark" type="BenchmarkCode"/>
        <field name="spread" type="Rate">
          <check><![CDATA[ spread >= -0.05 && spread <= 0.05 ]]></check>
        </field>
      </variant>
    </adt>

    <adt name="RepaymentMethod" displayName="还款方式" req="REQ-LN-011">
      <variant name="EqualInstallment" displayName="等额本息"/>
      <variant name="EqualPrincipal"   displayName="等额本金"/>
      <variant name="InterestFirst"    displayName="先息后本"/>
      <variant name="Bullet"           displayName="到期一次还本付息"/>
    </adt>
  </adts>

  <externs>
    <extern-func name="benchmarkRate" returnType="Rate" source="市场数据服务">
      <param name="code" type="BenchmarkCode"/>
      <param name="d" type="Date"/>
      <axiom id="AX-01" displayName="基准利率取值范围"><![CDATA[ result >= 0 && result <= 0.10 ]]></axiom>
    </extern-func>
  </externs>

  <entities>
    <entity name="LoanContract" displayName="借款合同" req="REQ-LN-001">
      <field name="id"            type="ContractId" key="true"/>
      <field name="principal"     type="Money" check="principal > 0"/>
      <field name="accrual"       type="AccrualMethod"/>
      <field name="repayment"     type="RepaymentMethod"/>
      <field name="term"          type="Months">
        <check><![CDATA[ term >= 1 && term <= 360 ]]></check>
      </field>
      <field name="startDate"     type="Date"/>
      <field name="schedule"      type="RepaymentSchedule" presentIff="status != LoanStatus.APPLIED"/>
      <field name="repayments"    type="List" elementType="Repayment" maxSize="10000"/>
      <field name="outstanding"   type="Money" derived="principal - sum(repayments, r => r.principalPart)"/>
      <field name="overdueAmount" type="Money" default="0"/>
      <field name="overdueDays"   type="Days"  default="0"/>
      <field name="lastAccrualDate" type="Date"/>
      <field name="status"        type="LoanStatus" managedBy="SM-LN-01"/>

      <invariant id="INV-LN-01" displayName="剩余本金非负" expr="outstanding >= 0"/>
      <invariant id="INV-LN-02" expr="status == LoanStatus.SETTLED implies outstanding == 0"/>
    </entity>
  </entities>
</domain>
```

**静态规则**

| 规则 | 说明 |
|---|---|
| `derived` 字段 | 禁止被写入 |
| `managedBy` 字段 | 只能由指定状态机修改 |
| 条件字段 | 生成定义性条件,读和写都要检查;`presentIff` 下条件不成立时读写均非法 |
| 量纲 | 在类型检查阶段推导。例如 `CNY × 1/year × day ÷ (day/year) = CNY` |
| 字面量 0 | 单位多态,仅限字面量 |
| 写入状态 | 每个字段计算"最早可能写入的状态",与定义性条件比对(§7.3) |

### 6.2 产品特性(feature)

```xml
<feature-model x:schema="/bizspec/schema/feature.xdef" name="finance.loan.product">
  <feature name="LoanProduct" root="true">
    <group name="accrual" type="xor" mandatory="true" bindsTo="LoanContract.accrual">
      <feature name="AnnualFixed"/>
      <feature name="AnnualFloating"/>
    </group>
    <group name="repayment" type="xor" mandatory="true" bindsTo="LoanContract.repayment">
      <feature name="EqualInstallment"/>
      <feature name="EqualPrincipal"/>
      <feature name="InterestFirst"/>
      <feature name="Bullet"/>
    </group>
    <feature name="Prepayment" optional="true">
      <feature name="PrepaymentPenalty" optional="true" enables="decision:R-PEN-01"/>
    </feature>
    <feature name="GracePeriod" optional="true"/>
  </feature>

  <constraints>
    <constraint id="FC-01" displayName="到期一次还本不支持宽限期">Bullet implies !GracePeriod</constraint>
    <constraint id="FC-02" req="REQ-PD-007">AnnualFloating implies !Bullet</constraint>
    <constraint id="FC-03" req="REQ-PD-012" displayName="分期类产品支持提前还款时须配置违约金规则(费率可为0)">
      <![CDATA[ Prepayment && !Bullet implies PrepaymentPenalty ]]>
    </constraint>
  </constraints>
</feature-model>
```

- `bindsTo`:组内特性按同名规则自动绑定到 ADT 变体,即 `f_AnnualFixed ⇔ c.accrual is AnnualFixed`。
- `enables`:把特性与规则或流程的启用条件关联起来。

**检查项**:死特性、伪可选特性、新特性可行性(不可行时给出 unsat core)。这些结论同时作为其他所有检查的前提 `FM`,见 §7.5。

### 6.3 规则(rule):公式与决策表

**公式**

```xml
<rules x:schema="/bizspec/schema/rule.xdef" name="finance.loan.rule">

  <formula id="F-RATE-01" name="appliedFloatingRate" returnType="Rate" displayName="浮动利率执行值">
    <param name="m" type="AccrualMethod.AnnualFloating"/>
    <param name="d" type="Date"/>
    <body>clamp(benchmarkRate(m.benchmark, d) + m.spread, 0, RATE_CAP)</body>
  </formula>

  <formula id="F-RATE-02" name="contractAnnualRate" returnType="Rate" displayName="合同定价年利率">
    <param name="c" type="LoanContract"/>
    <match on="c.accrual">
      <case variant="AnnualFixed"    bind="m">m.annualRate</case>
      <case variant="AnnualFloating" bind="m">appliedFloatingRate(m, c.startDate)</case>
    </match>
  </formula>

  <formula id="F-INT-01" name="installment" returnType="Money" displayName="第k期应还"
           rounding="HALF_UP" scale="2" roundAt="result" req="REQ-LN-020">
    <param name="c" type="LoanContract"/>
    <param name="k" type="int"/>
    <let name="r" expr="contractAnnualRate(c) * ONE_MONTH / MONTHS_PER_YEAR"/>
    <let name="n" expr="c.term / ONE_MONTH"/>
    <require><![CDATA[ 1 <= k && k <= n ]]></require>
    <match on="c.repayment">
      <case variant="EqualInstallment">c.principal * r * pow(1 + r, n) / (pow(1 + r, n) - 1)</case>
      <case variant="EqualPrincipal">c.principal / n + (c.principal - (k - 1) * c.principal / n) * r</case>
      <case variant="InterestFirst"><![CDATA[ k < n ? c.principal * r : c.principal * (1 + r) ]]></case>
      <case variant="Bullet">k == n ? c.principal * (1 + r * n) : 0</case>
    </match>
    <ensures>result >= 0</ensures>
  </formula>

  <formula id="F-INT-02" name="dailyAccrual" returnType="Money" displayName="日应计利息"
           rounding="HALF_UP" scale="2" roundAt="result" req="REQ-LN-021" execution="runtime">
    <param name="c" type="LoanContract"/>
    <param name="d" type="Date"/>
    <match on="c.accrual">
      <case variant="AnnualFixed"    bind="m">c.outstanding * m.annualRate * ONE_DAY / YEAR_BASIS</case>
      <case variant="AnnualFloating" bind="m">c.outstanding * appliedFloatingRate(m, d) * ONE_DAY / YEAR_BASIS</case>
    </match>
  </formula>

  <property id="P-INT-01" displayName="等额本息各期本金之和等于本金(容差每期0.01)"
            strategy="lemma:L-ANNUITY-01,bounded(n&lt;=360),pbt(10000)">
    <![CDATA[ c.repayment is EqualInstallment implies
              abs(sum(range(1, c.term / ONE_MONTH), k => principalPart(c, k)) - c.principal) <= 0.01 * (c.term / ONE_MONTH) ]]>
  </property>
</rules>
```

**公式语义要点**

- **穷尽性默认开启**:`<match>` 必须穷尽。可以写 `<default>`,但新增变体时会产生 mustReview。也可以写 `<case variant="X" unsupported="true"/>`,表示该变体被排除在函数定义域之外,调用方必须证明自己不会传入该变体。
- **`execution="runtime"`**:表示该公式由规格运行时直接执行(§8.5),代码中不再有手写实现。
- **符号指数**:`pow(1+r, n)` 中 n 是变量,SMT 无法直接处理。按三层策略逐级降级:
  1. 离线引理(L-ANNUITY-01)
  2. 有界展开(n ≤ 360)
  3. PBT

**决策表**

```xml
  <decision id="R-PEN-01" name="prepaymentPenaltyRate" displayName="提前还款违约金率"
            hitPolicy="UNIQUE" complete="true" req="REQ-LN-031">
    <columns>
      <input  name="repayment"     type="RepaymentMethod.tag"/>
      <input  name="monthsElapsed" type="Months" domain="monthsElapsed >= 0"/>
      <output name="rate" type="decimal" precision="6" scale="4"/>
    </columns>
    <rows>
      <row id="r1" repayment="EqualInstallment,EqualPrincipal" monthsElapsed="[0,12)" rate="0.0100"/>
      <row id="r2" repayment="EqualInstallment,EqualPrincipal" monthsElapsed="[12,*)" rate="0.0000"/>
      <row id="r3" repayment="InterestFirst,Bullet"            monthsElapsed="-"      rate="0.0200"/>
    </rows>
  </decision>

  <decision id="R-ALLOC-01" name="allocationOrder" displayName="还款冲销顺序"
            hitPolicy="UNIQUE" complete="true" req="REG-005">
    <columns>
      <input  name="status"      type="LoanStatus" domain="status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE]"/>
      <input  name="overdueDays" type="Days" domain="overdueDays >= 0"/>
      <output name="order" type="List" elementType="Bucket"/>
    </columns>
    <rows>
      <row id="r1" status="ACTIVE"  overdueDays="-"      order="[INTEREST,PRINCIPAL]"/>
      <row id="r2" status="OVERDUE" overdueDays="[0,90]" order="[PENALTY,INTEREST,PRINCIPAL]"/>
      <row id="r3" status="OVERDUE" overdueDays="(90,*)" order="[PRINCIPAL,INTEREST,PENALTY]"/>
    </rows>
  </decision>

  <decision id="R-REMIND-01" name="repayReminder" displayName="还款提醒" hitPolicy="FIRST"
            applicableWhen="c.status != LoanStatus.APPLIED">
    <columns>
      <input name="daysToDue" type="Days" expr="days(today, c.schedule.nextDueDate)"/>
      <output name="channel" type="ReminderChannel"/>
    </columns>
    <rows>
      <row id="r1" daysToDue="[0,1]" channel="SMS_AND_PUSH"/>
      <row id="r2" daysToDue="[2,3]" channel="PUSH"/>
    </rows>
  </decision>
```

**决策表检查项**

| 检查 | 适用条件 | 判定 |
|---|---|---|
| 重叠 | UNIQUE | 是否存在输入同时命中两行 |
| 遗漏 | complete | 在 `domain ∧ FM ∧ 启用条件` 范围内是否存在未命中的输入 |
| 冗余行 | — | 某行是否被其他行完全覆盖 |
| COLLECT 输出矛盾 | COLLECT | 输出之间是否互斥 |

以上均由 SMT 判定,并给出反例。决策表支持 Excel 双向转换。

### 6.4 状态机(state)

```xml
<state-machine id="SM-LN-01" name="LoanLifecycle" entity="LoanContract" field="status"
               unmatchedEvent="stay" x:schema="/bizspec/schema/state.xdef">
  <states>
    <state name="APPLIED" initial="true"/>
    <state name="ACTIVE"/>
    <state name="OVERDUE"/>
    <state name="SETTLED" final="true"/>
    <state name="WRITTEN_OFF" final="true"/>
  </states>
  <transitions>
    <transition id="T1" from="APPLIED" to="ACTIVE" on="Disbursed"/>
    <transition id="T2" from="ACTIVE" to="OVERDUE" on="DailyClose">
      <guard id="T2.guard">
        <and id="g-due"><![CDATA[ today > c.schedule.nextDueDate ]]></and>
        <and id="g-amt"><![CDATA[ c.schedule.currentDue > 0 ]]></and>
      </guard>
      <assign field="c.overdueAmount" expr="c.schedule.currentDue"/>
      <assign field="c.overdueDays"   expr="days(c.schedule.nextDueDate, today)"/>
    </transition>
    <transition id="T7" from="OVERDUE" to="OVERDUE" on="DailyClose">
      <guard>c.overdueAmount > 0</guard>
      <assign field="c.overdueDays" expr="c.overdueDays + ONE_DAY"/>
    </transition>
    <transition id="T3" from="OVERDUE" to="ACTIVE" on="Repaid">
      <guard><![CDATA[ c.overdueAmount == 0 && c.outstanding > 0 ]]></guard>
      <assign field="c.overdueDays" expr="0"/>
    </transition>
    <transition id="T4" from="ACTIVE"  to="SETTLED"     on="Repaid"   guard="c.outstanding == 0"/>
    <transition id="T5" from="OVERDUE" to="SETTLED"     on="Repaid"   guard="c.outstanding == 0"/>
    <transition id="T6" from="OVERDUE" to="WRITTEN_OFF" on="WriteOff" guard="c.overdueDays > 180"/>
  </transitions>

  <invariant id="SM-INV-01" expr="state == LoanStatus.SETTLED implies c.outstanding == 0"/>
  <property id="SM-P-01" displayName="逾期不会卡死" kind="ltl"
            fairness="weak(DailyClose),strong(Repaid),strong(WriteOff)">
    G (state == OVERDUE -> F (state in [ACTIVE, SETTLED, WRITTEN_OFF]))
  </property>
</state-machine>
```

**检查项**

| 检查 | 方法 | 等级 |
|---|---|---|
| 可达性 / 死锁 | 可按变体分别计算(§7.5) | — |
| 确定性 | 同状态同事件下守卫是否互斥,由 SMT 判定 | PROVED |
| 守卫和动作的定义性 | 见 §7.2 | PROVED |
| **不变式归纳** | 对该不变式涉及的**所有写入者**(迁移,以及流程中写入相关字段的步骤)逐一验证 `Inv ∧ guard ∧ update ⇒ Inv'`;不是归纳不变式时,用 k-induction 或 nuXmv IC3 | PROVED |
| 活性 | 谓词抽象后用 nuXmv 检查(liveness-to-safety / k-liveness);结论标"假设依赖(公平性)+ 抽象",不裸标 PROVED | BOUNDED(假设依赖) |
| 环境公理 | DailyClose 每日一次、today 单调等必须显式声明(§5),否则 T7 等结论不成立 | 假设依赖 |

**基线建模提示**:T2 只在首次逾期时设置 `overdueAmount`,后续多期未还时不会累加。这是疑似存量业务缺陷,平台应通过"字段生命周期扫描 + 场景确认"提示,而不是因为所有检查通过就认为模型正确。

### 6.5 流程(flow)

```xml
<flow id="P-REPAY" name="repay" displayName="还款处理" trigger="RepayCommand" req="REQ-LN-040"
      x:schema="/bizspec/schema/flow.xdef">
  <step id="s1" type="load" var="c" expr="LoanContract(cmd.contractId)"/>
  <gateway id="g1" reject="E_STATUS_INVALID">
    <when>!(c.status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE])</when>
  </gateway>
  <step id="s2" type="compute" var="interestDue" expr="c.schedule.currentInterestDue"/>
  <step id="s3" type="decide"  var="order" decision="R-ALLOC-01" args="c.status, c.overdueDays"/>
  <step id="s4" type="action"  action="allocate" args="c, cmd.amount, interestDue, order"/>
  <parallel id="s5">
    <emit event="RepaidEvent" args="c.id, cmd.amount, now()"/>
    <fire stateMachine="SM-LN-01" event="Repaid"/>
  </parallel>
  <compensate step="s4" with="ReverseAllocation"/>
  <timeout ms="3000" reject="E_TIMEOUT"/>
</flow>

<action name="allocate" x:schema="/bizspec/schema/flow.xdef">
  <writes>c.repayments, c.overdueAmount, c.schedule</writes>
  <post><![CDATA[ last(c.repayments).principalPart <= old(c.outstanding) ]]></post>
  <post>last(c.repayments).total == amount</post>
</action>

<flow id="P-DISBURSE" name="disburse" trigger="DisburseCommand">
  <step id="s1" type="load" var="c" expr="LoanContract(cmd.contractId)"/>
  <step id="s2" type="action" action="transferFunds" args="c"/>
  <step id="s3" type="action" action="generateSchedule" args="c" writes="c.schedule"
        when="c.status == LoanStatus.APPLIED"/>
  <fire id="s4" stateMachine="SM-LN-01" event="Disbursed"/>
</flow>

<flow id="P-ACCRUE" name="dailyAccrue" trigger="DailyClose" forEach="c in LoanContract where c.status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE]">
  <step id="s1" type="compute" var="amt" formula="F-INT-02" args="c, today"/>
  <step id="s2" type="emit" event="AccrualPosted" args="c.id, amt"/>
  <step id="s3" type="assign" field="c.lastAccrualDate" expr="today"/>
</flow>
```

**检查项**

- **读写集**:由编译器推导,声明的 `writes` 必须与推导结果一致。
- **数据流**:检查读前未写、字段无写入者、并行写冲突、对 `derived` / `managedBy` 字段的非法写入。
- **路径证明**:沿控制流串接动作契约,证明每个终止点上实体不变式都保持。例如 INV-LN-01 由 `allocate` 的后置条件推出。
- **字段生命周期**:`P-DISBURSE/s3` 写入 `schedule` 时,`c.status` 仍为 `APPLIED`;而 `schedule` 的定义性条件是 `status != APPLIED`。这在基线是合法的“写入后立即迁移”,还是定义性违反,由 §7.3 的生命周期扫描判定;若为违反,报存量 C4,而不是等 Delta 才暴露。

### 6.6 契约(contract)

```xml
<contract x:schema="/bizspec/schema/contract.xdef" name="finance.loan.api">
  <command name="RepayCommand">
    <field name="contractId" type="ContractId"/>
    <field name="amount" type="Money" check="amount > 0"/>
  </command>
  <event name="RepaidEvent" topic="loan.repaid">
    <field name="contractId" type="ContractId"/>
    <field name="amount" type="Money"/>
    <field name="at" type="Timestamp"/>
  </event>
  <api id="API-REPAY" method="POST" path="/loans/{id}/repay" accepts="RepayCommand" handledBy="P-REPAY">
    <pre>c.status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE]</pre>
    <post>c'.outstanding >= 0</post>
    <errors>E_STATUS_INVALID,E_TIMEOUT</errors>
  </api>
  <api id="API-DETAIL" method="GET" path="/loans/{id}" returns="LoanDetailView">
    <exposes>LoanContract.schedule, LoanContract.outstanding, LoanContract.status</exposes>
  </api>
</contract>
```

契约负责对外影响分析,主要关注三件事:

- 接口暴露的字段可空性或结构发生变化时,判定为对外不兼容(C10)。
- 事件字段的变化,以及下游订阅方(由代码索引得到 `consumesTopic`)。
- 流程的实际行为能否推出 `post`。

### 6.7 性质 / 定理(spec)

```xml
<spec x:schema="/bizspec/schema/spec.xdef" name="finance.loan.spec">

  <theorem id="TH-00" displayName="执行年利率不超过监管上限" req="REG-001" strategy="smt">
    <forall>c: LoanContract</forall>
    <where>c.status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE]</where>
    <claim><![CDATA[ contractAnnualRate(c) <= RATE_CAP ]]></claim>
    <note>不经舍入的利率上限定理。TH-01 是舍入后的日计提版本,弱于本定理;两者都需要。</note>
  </theorem>

  <theorem id="TH-01" displayName="日计提不超过监管上限对应的日计提" req="REG-001"
           strategy="smt,bounded(c.principal..1e10),pbt(10000)">
    <forall>c: LoanContract, d: Date</forall>
    <where>c.status in [LoanStatus.ACTIVE, LoanStatus.OVERDUE]</where>
    <claim><![CDATA[
      dailyAccrual(c, d) <= round(c.outstanding * RATE_CAP * ONE_DAY / YEAR_BASIS, 2, HALF_UP)
    ]]></claim>
    <note>
      舍入是单调的,所以 dailyAccrual(c,d) ≤ round(未舍入上限) 可由 contractAnnualRate(c) ≤ RATE_CAP 推出。
      反过来不成立:利率略高于上限时,两者舍入后可能相等,所以 TH-01 弱于 TH-00。
      监管“略超”必须由 TH-00 捕捉。
    </note>
  </theorem>

  <theorem id="TH-02" displayName="终态不计提" strategy="smt">
    <forall>c: LoanContract</forall>
    <claim>c.status in [LoanStatus.SETTLED, LoanStatus.WRITTEN_OFF] implies !runs(P-ACCRUE, c)</claim>
  </theorem>

  <theorem id="TH-03" displayName="基准利率正常时浮动利率不触发截断" strategy="smt" assumes="AX-01">
    <forall>m: AccrualMethod.AnnualFloating, d: Date</forall>
    <claim><![CDATA[ benchmarkRate(m.benchmark, d) + m.spread <= RATE_CAP ]]></claim>
  </theorem>
</spec>
```

**语义要点**

- `strategy` 按顺序尝试,引擎记录**实际达到的等级**和**实际使用的假设**。
- `assumes` 是作者声明的假设,引擎另行计算实际依赖。声明和实际不一致时输出提示。
- `runs(Flow, c)` 是内置谓词,表示"流程会对实体 c 执行",由流程的 `trigger` 与 `forEach` 过滤条件推出。
- 运行时监控若发现 AX-01 被违反,TH-03 标记为"假设失效";TH-00、TH-01 不受影响。
- 依赖环境公理或公平性假设的结论,统一标"假设依赖",不裸标 PROVED。

### 6.8 场景(scenario)

```xml
<scenarios x:schema="/bizspec/schema/scenario.xdef" name="finance.loan.examples">
  <scenario id="SC-001" displayName="等额本息12期首期月供" verifies="F-INT-01" confirmedBy="BA-2024-05-12">
    <given var="c">{ principal: 120000, accrual: AnnualFixed{annualRate: 0.06},
                     repayment: EqualInstallment{}, term: 12, repayments: [] }</given>
    <expect>installment(c, 1) == 10327.97</expect>
  </scenario>

  <scenario id="SC-002" displayName="固定利率日计提" verifies="F-INT-02">
    <given var="c">{ principal: 100000, accrual: AnnualFixed{annualRate: 0.0365}, repayments: [] }</given>
    <expect>dailyAccrual(c, date('2024-03-01')) == 10.00</expect>
  </scenario>

  <scenario id="SC-003" displayName="逾期91天冲销顺序" verifies="R-ALLOC-01">
    <given>status = LoanStatus.OVERDUE, overdueDays = 91</given>
    <expect>order == [Bucket.PRINCIPAL, Bucket.INTEREST, Bucket.PENALTY]</expect>
  </scenario>
</scenarios>
```

场景有三种用途:

1. **校验规格本身**:由解释器执行,验证规格是否符合业务预期。这一点 PBT 无法替代,PBT 只能验证代码与规格一致。
2. **生成测试预言**:生成代码侧测试的预期值。
3. **为 AI 提供语义锚点**。

`confirmedBy` 记录业务确认人和日期。没有确认人的场景只算 TESTED 的辅助证据,不能作为业务口径。

**反例回放**:新发现的 C4/C6 反例应自动转成场景或负向测试,纳入回归。否则修完就丢,下次 Delta 可能重新引入。

### 6.9 绑定(bind)

```xml
<binds x:schema="/bizspec/schema/bind.xdef" name="finance.loan.bind">
  <!-- 生成:代码由规格生成,禁止手改 -->
  <bind target="adt:AccrualMethod"   mode="generate" codeClass="com.fin.loan.domain.AccrualMethod"
        json="discriminator:type" registry="com.fin.loan.infra.json.AccrualMethodTypeRegistry"/>
  <bind target="adt:RepaymentMethod" mode="generate" codeClass="com.fin.loan.domain.RepaymentMethod"/>

  <!-- 持久化 -->
  <bind target="entity:LoanContract" codeClass="com.fin.loan.domain.LoanContract"
        table="t_loan_contract" mapper="mapper/LoanContractMapper.xml">
    <field name="accrual"   column="accrual_json"   format="json"/>
    <field name="repayment" column="repayment_type" format="tag"/>
    <field name="schedule"  table="t_repay_schedule" fk="contract_id"/>
  </bind>

  <!-- 直接执行:规格即实现 -->
  <bind target="formula:F-INT-02"    mode="runtime" ruleId="loan.accrual.daily"/>
  <bind target="decision:R-ALLOC-01" mode="runtime" ruleId="loan.repay.allocation"/>

  <!-- 手写实现:可精确到分支 -->
  <bind target="formula:F-RATE-02"   mode="handwritten" codeMethod="com.fin.loan.rate.RateResolver#contractAnnualRate"/>
  <bind target="formula:F-INT-01"    mode="handwritten" codeMethod="com.fin.loan.calc.InstallmentCalculator#calculate"/>
  <bind target="formula:F-INT-01/case[EqualInstallment]" codeClass="com.fin.loan.calc.EqualInstallmentStrategy"/>
  <bind target="decision:R-PEN-01"   mode="handwritten" codeMethod="com.fin.loan.prepay.PrepaymentPenaltyService#rate"/>
  <bind target="decision:R-REMIND-01" mode="handwritten" codeMethod="com.fin.loan.job.ReminderJob#run"/>
  <bind target="sm:SM-LN-01/T2,T7"   codeMethod="com.fin.loan.job.OverdueScanJob#execute"/>
  <bind target="flow:P-REPAY"        codeMethod="com.fin.loan.app.RepayAppService#repay"/>
  <bind target="action:allocate"     codeMethod="com.fin.loan.domain.RepayAllocator#allocate"/>
  <bind target="flow:P-DISBURSE/s3"  codeMethod="com.fin.loan.app.ScheduleGenerator#generate"/>
  <bind target="flow:P-ACCRUE"       codeMethod="com.fin.loan.job.DailyAccrualJob#run"/>
  <bind target="api:API-DETAIL"      codeMethod="com.fin.loan.web.LoanController#detail"
        assembler="com.fin.loan.web.LoanDetailAssembler#toView" gatewayId="loan-detail-v1"/>
  <bind target="event:AccrualPosted" topic="loan.accrual.posted"/>
  <bind target="scenario:SC-001"     test="com.fin.loan.calc.InstallmentCalculatorTest#equalInstallment12"/>
</binds>
```

**绑定的四种来源**,按可信度从高到低:

1. `mode="generate"` 或 `mode="runtime"`:从构造上一致,不存在漂移。
2. 代码注解 `@SpecBind("F-INT-01#case[EqualInstallment]")`:编译期校验 ID 存在。
3. `bind.xml` 人工声明。
4. AI 加静态分析推断,标记 `status="proposed"`,人工确认后才转为正式绑定。

### 6.10 变更包(change)

变更包 = 变更元数据 + 若干 Delta 文件 + 作用域声明 + 本次变更要求成立的断言。

```xml
<change id="CHG-2024-031" x:schema="/bizspec/schema/change.xdef"
        title="新增日利率报价计息方式,配套随借随还" base="2024.06" owner="BA-张三">
  <intent><![CDATA[
    新增"日利率报价"计息方式,日利率不超过万分之七;配套"随借随还"还款方式:
    无固定还款计划,可随时部分或全部还款,按实际占用天数计息,不收提前还款违约金,
    合同到期日未结清转逾期。
  ]]></intent>
  <deltas>
    <delta path="domain.delta.xml"     scope="f_DailyQuoted || f_Flexible"/>
    <delta path="feature.delta.xml"    scope="f_DailyQuoted || f_Flexible"/>
    <delta path="rule.delta.xml"       scope="f_DailyQuoted || f_Flexible"/>
  </deltas>
  <semantics>
    <requiredWhenSemantics version="presentIff@v2"/>
    <mergeRule version="override@v1"/>
  </semantics>
  <asserts>
    <assert id="CA-01" displayName="随借随还不收违约金">Flexible implies !PrepaymentPenalty</assert>
    <assert id="CA-02" displayName="随借随还必须支持提前还款">Flexible implies Prepayment</assert>
  </asserts>
  <composeWith>pending</composeWith>
</change>
```

变更包**不要求写全**。写得越完整,确定性结论越多;没写的部分由引擎找出"必须处理之处",再由 AI 提出补全建议。但 **Delta 必须声明作用域**,否则变体保持检查报告全部语义差异。

### 6.11 查询(query)

查询是交互语言,不是模型文件。它作为 MCP 工具参数使用,语义基于 Datalog,作用于语义图谱与代码图谱。

```text
impact(CHG-2024-031) to code depth 2
conflicts(CHG-2024-031) attribution in [NEW] level >= BOUNDED
uncovered(adt RepaymentMethod)
readers(LoanContract.schedule) where !defProved
writers(LoanContract.overdueDays)
path(API-REPAY -> INV-LN-01)
assumptions(TH-01)
explain(X-3)
blindspots(type RepaymentMethod)
diff(base=2024.06, target=CHG-2024-031)
scopeLeak(CHG-2024-031)              -- 超出声明作用域的语义差异
lifecycle(field LoanContract.schedule) -- 最早写入状态与定义性条件比对
```

---

## 7. 确定性推理引擎

### 7.1 分析流水线

```
① Delta 合并(结构冲突 C11、provenance、作用域、语义版本)
② XDef 结构校验 → 名称解析/链接
③ 类型 & 单位 & 精度检查(C9)
④ 字段生命周期扫描(最早写入状态 vs 定义性条件)
⑤ 定义性分析(C4) → 穷尽性分析(C5) → 数据流分析(C8)
⑥ 特性模型 SAT:得到 FM、死特性、unsat core(C1)
⑦ 决策表 SMT(C2/C3)        ┐
⑧ 状态机:确定性/按变体可达(C7)、不变式归纳 ├ 均在 FM ∧ Bind ∧ 环境公理下
⑨ 定理多策略证明(C6)        ┘
⑩ 场景执行
⑪ 契约兼容性(C10)
⑫ 差分归因(Base vs Base⊕Δ)+ 变体保持检查(作用域外语义等价)
⑬ 多 Delta 组合验证
⑭ 语义图谱 + 代码图谱合并 → 影响传播(Datalog),输出 DERIVED 等级
⑮ 结果汇总:每条结论 = {类别, 等级, 归因, 证据, 元素, 来源, 语义版本, 假设}
```

某一步失败不会中断整条流水线。例如编译期的单位错误只阻止依赖该表达式的后续检查,其余检查照常进行,依赖项标记为"受阻"。

### 7.2 冲突分类

| 类别 | 判定式 | 典型例子 | 分层 | 默认等级 |
|---|---|---|---|---|
| C1 逻辑不一致 | `FM ∧ Bind ∧ Asserts` 不可满足,或某特性为死特性 | 新还款方式与产品约束互斥 | Error | PROVED |
| C2 决策重叠 | UNIQUE 表中 `∃x. rowᵢ(x) ∧ rowⱼ(x)` | | Error | PROVED |
| C3 决策遗漏 | complete 表中 `∃x. dom ∧ FM ∧ enable ∧ ¬∨rowᵢ(x)` | 违约金表未覆盖新变体 | Error | PROVED |
| C4 定义性违反 | 某路径上 `pathCond ∧ ¬def(field)` 可满足,读写均检查 | 在无还款计划时读取计划 | Error | PROVED |
| C5 穷尽性缺口 | `match` 未覆盖变体,且无 default、未声明 unsupported | | Error | PROVED |
| C6 性质违反 | 定理或不变式存在反例 | 新计息方式突破监管上限 | Error | PROVED / BOUNDED |
| C7 行为异常 | 非确定、死锁、**按变体**不可达 | 新变体下合同永远不会逾期 | Error | PROVED |
| C8 数据流异常 | 读前未写、字段无写入者或无读取者、并行写冲突、非法写 | | Obligation / Advisory | PROVED |
| C9 类型 / 单位 / 精度 | 量纲不匹配、缺少显式舍入、精度溢出 | 日利率当年利率用 | Error | PROVED |
| C10 外部契约不兼容 | 暴露字段的结构或可空性变化,事件结构变化 | 详情接口的还款计划变为可空 | Error | PROVED |
| C11 Delta 结构冲突 | 多个 Delta 修改同一节点的同一属性 | 两个变更都改了同一个守卫 | Error | PROVED |
| C12 语义疑似冲突 | intent 文本与未形式化需求之间的矛盾 | | Advisory | INFERRED |
| C13 作用域蔓延 | `FM ∧ ¬scope` 下 `Base` 与 `Base⊕Δ` 语义不等价 | Delta 声称仅影响 Flexible,却改了全局 `schedule` 定义性 | Error | PROVED |
| C14 字段生命周期 | 字段最早写入状态与定义性条件不一致 | `schedule` 在 APPLIED 下被写,但 `presentIff status != APPLIED` | Error(存量/新增) | PROVED |
| C15 环境公理缺失/不一致 | 依赖的公理未声明,或公理集不可满足 | T7 依赖 DailyClose 每日一次但未声明 | Obligation | PROVED / UNKNOWN |

**分层与门禁映射**

| 分层 | 含义 | 门禁 |
|---|---|---|
| Error | 不一致、违反、不兼容 | 新增阻断;存量进看板 |
| Obligation | 必须处理的缺口(如无读取者、公理缺失) | 新增必须处理,可审批豁免 |
| Advisory | 提示、疑似、需人工确认 | 不阻断,需签认 |

### 7.3 定义性、穷尽性与字段生命周期

**定义性**

对每个字段访问点(读或写)生成验证条件 `VC = pathCond(site) ⇒ def(field)`,交给 SMT 判定。

- `pathCond` 由以下来源合取而成:
  - 状态机所处状态
  - 守卫中位于访问点之前的合取项
  - 流程网关条件
  - `match` 所在分支
  - 规则的 `applicableWhen`
  - `FM`
  - 环境公理
- `def(field)` 由 `requiredWhen` / `absentWhen` / `presentIff` 和 ADT 变体结构给出,语义见 §4.4。

**穷尽性**

- 对每个 `<match on="X">` 计算 `variants(type(X)) \ covers`。
- 在 `FM` 下不可能出现的变体自动排除。
- 有 `<default>` 时不报 C5,但新增变体会产生 mustReview。
- `unsupported="true"` 会生成调用方义务:每个调用点都必须证明 `¬(x is V)`。

**字段生命周期扫描(C14)**

对每个字段 `f`:

1. 计算 `earliestWrite(f)`:按状态机迁移和流程步骤共同推导,`f` 最早可能被写入的状态/路径条件。默认值赋值不算业务写入。
2. 与 `defCond(f)`(由 `presentIff` / `absentWhen` / `requiredWhen` 给出)比较。
3. 若存在路径 `P`,在 `P` 上 `f` 被要求存在但尚未写入,或 `f` 在 `defCond` 不成立时被写入,报 C14。
4. 该检查与定义性检查共用同一套 `pathCond`,不另起口径。

适用字段:`schedule`、`maturityDate`、`overdueAmount`、实际利率、`lastAccrualDate` 等。

### 7.4 SMT 编码要点

| 对象 | 编码方式 |
|---|---|
| `decimal` 与中间值 | Z3 `Real`(精确有理数) |
| 舍入 | 按模式编码:`HALF_UP(x,s)` = `ite(x ≥ 0, to_int(x·10ˢ + ½), −to_int(−x·10ˢ + ½)) / 10ˢ`;`HALF_EVEN` 额外处理 `.5` 的情况 |
| ADT | Z3 datatype,每个变体是一个构造子;`x is V` 对应构造子测试 |
| `requiredWhen` / `presentIff` 字段 | 值与定义性分开编码:`val_f` 加布尔量 `def_f`;`presentIff C` 编为 `def_f ⇔ C`,`requiredWhen C` 编为 `C ⇒ def_f` |
| `List≤N` | 长度变量加有界展开;`N` 过大无法实际展开时,用未解释函数加**归纳公理**(如 append 后 `sum` 的递推)并在 §7.4 显式列出该公理 |
| `extern-func` | 未解释函数加 axiom,按需引入,且只在 `assumes` 中出现时才引入 |
| 非线性 | 乘法中有一方是常量时保持线性;否则先尝试 NIA,超时后降级为有界展开或区间推理 |
| 交叉验证 | 对 PROVED 结论可配置用 cvc5 复核(监管类定理默认开启) |
| 环境公理 | 作为前提参与编码;未声明时依赖它的结论标 UNKNOWN / 假设缺失 |

**归纳公理示例**:`sum(append(xs, x)) = sum(xs) + x`,`len(append(xs, x)) = len(xs) + 1`。`repayments maxSize=10000` 不可能展开,INV-LN-01 的证明依赖这类公理,必须在编码说明中列出,不能假装是纯有界展开。

### 7.5 可变性感知验证

所有检查都在 `FM ∧ Bind ∧ 环境公理` 下进行,等价于对所有合法产品配置同时验证(150% 模型)。

- **死元素**:规则行、迁移、`match` 分支,若在任何合法配置下都不可达,输出警告。
- **按变体可达性**:对每个特性 f,在 `f = true` 的条件下计算状态机各状态是否可达。终态以外的状态在某个合法配置下不可达时,报 C7。
- **以特性为条件的结论**:报告形如"仅在 `Flexible` 配置下出现",便于定位。

**规模风险与切片策略**

150% 模型在特性多时会退化为大量 SMT 查询,状态机×特性在 nuXmv 侧会膨胀。必须评估并降级:

| 措施 | 说明 |
|---|---|
| 增量切片 | 只对 Δ 涉及的特性及其依赖闭包做按变体检查,其余用缓存结论 |
| 分阶段 | 先单特性检查,再对新增/修改的特性做组合检查,最后定期全量 |
| 预算 | 单条查询默认 10 秒,整次分析默认 5 分钟;超时项降级为 UNKNOWN 并记录 |
| 规模估算 | P1 阶段给出特性数 × 状态数 × 迁移数的实测基线,超过阈值自动切片 |

### 7.6 差分归因与变体保持

**目的**:区分一条结论是本次变更引入的、原本就存在的,还是被本次变更消除的。

**算法**

1. 分别计算 `R(B)` 和 `R(B⊕Δ)`,其中 B 是基线。
2. **结论归一化**:用 `(类别, 规范化元素ID, 变体条件)` 作为键。元素 ID 通过 provenance 映射回基线坐标。
3. **分类**:

   | 分类 | 条件 |
   |---|---|
   | 新增 | 只在 `R(B⊕Δ)` 中出现 |
   | 存量 | 两者都有 |
   | 消除 | 只在 `R(B)` 中出现 |

4. **触发者 / 受害者标注**:
   - 对 unsat core,按 provenance 拆分为来自 Δ 的部分和来自 B 的部分。
   - 对反例,检查它是否用到了来自 Δ 的变体、字段或约束。
   - 对定义性和穷尽性问题,访问点(通常来自 B)是受害者,条件变化(来自 Δ)是触发者。
5. **归因记录语义假设**:每条归因结论带 `semanticsVersion`(如 `requiredWhenSemantics=presentIff@v2`)。语义定义修订后,基于依赖图自动失效并重算受影响的结论。
6. **门禁策略**:只有**新增**的 Error 级 PROVED 冲突阻断合入。存量问题进入技术债看板。消除的问题作为正向收益展示。

**变体保持检查(C13)**

- 每个 Delta 声明 `scope`(可判定谓词)。
- 对受影响元素生成 `VC = FM ∧ ¬scope ⇒ (sem_Base(X) ⇔ sem_Δ(X))`,交给 SMT;对状态机/流程做 k-induction 或有界等价检查。
- 语义等价定义在**可观察行为**上:字段读写集、返回值、状态迁移、事件、外部契约。内部编码差异不算。
- 任何超出作用域的语义差异报 C13,并列出差异元素。
- 未声明作用域时,默认报告全部语义差异,不得默认通过。
- 若 Delta 确实要改作用域外的语义(如 `status != APPLIED`),应拆成独立 Delta 并声明自己的作用域。

**意图—作用域—断言一致性**

- 检查 Delta 实际修改是否落在 `intent` 声称的范围内。
- 报告"Delta 修改了 intent 未提及的元素 X"。
- 这是比变体保持更上层的检查,防止"意图说新增计息方式,Delta 却改了全局定义性条件"。

### 7.7 放松分析

**问题**:如果新变体在 `FM ∧ Asserts` 下是死特性(C1),后续所有"在该变体下"的检查都会因前提为假而平凡通过,造成大量假阴性。

**处理方式**

1. 计算该 unsat core 中**来自 Δ 的约束**的最小修正子集(MCS)。
2. 对每个 MCS,移除其中的约束后重跑下游检查。
3. 下游结论标注为"条件性结论:基于移除 {CA-01} 的假设",并关联到原 C1 冲突。
4. 定义性违反的守卫在放松分析中采用最保守的语义:`def ∧ guard`,即未定义时迁移不可用。
5. 限制 MCS 数量,默认只展开最小修正子集,其余折叠,避免条件性结论爆炸。

### 7.8 多 Delta 组合验证

`B⊕Δ₁` 与 `B⊕Δ₂` 各自通过,并不意味着 `B⊕Δ₁⊕Δ₂` 也能通过。

- **合入前**:对当前变更与所有 `pending` 状态的变更做两两组合验证,包括结构合并(C11)和语义检查。
- **定期**:对全部待合入变更做一次全量组合验证。
- 组合结果单独归因为"交互冲突",并同时指向两个变更。
- 守卫等高频修改表达式已结构化为可合并合取项时,组合验证只需检查语义,不必报 C11。

### 7.9 影响传播

核心 Datalog 规则(简化):

```prolog
% ---------- 来源 ----------
fromDelta(X)       :- provenance(X, D), D != base.
changed(X)         :- fromDelta(X).
newVariant(T, V)   :- variant(T, V), fromDelta(V).

% ---------- 规格层 ----------
mustHandle(Y, V)   :- newVariant(T, V), matchesOn(Y, T), !covers(Y, V), !hasDefault(Y), !unsupported(Y, V), feasible(Y, V).
mustReview(Y, V)   :- newVariant(T, V), matchesOn(Y, T), hasDefault(Y), !covers(Y, V).
mustHandle(Y, F)   :- defChanged(F), (reads(Y, F) ; writes(Y, F)), !defProved(Y, F).
mustHandle(Y, K)   :- conflictSite(K, Y), attribution(K, new).
affected(X)        :- changed(X) ; mustHandle(X, _).
affected(Y)        :- affected(X), dependsOn(Y, X).
reverify(T)        :- affected(X), constrains(T, X).
retest(S)          :- affected(X), verifies(S, X).

% ---------- 代码层 ----------
autoCovered(M)     :- affected(X), generatedFrom(M, X).
runtimeCovered(X)  :- affected(X), executes(_, X).
codeMust(M)        :- (mustHandle(X, _) ; changed(X)), implements(M, X), !generatedFrom(M, X).
codeMust(M)        :- newVariant(T, _), codeTypeOf(C, T), switchOn(M, C), !switchCoversAll(M, C), traced(M).
blindSpot(M)       :- newVariant(T, _), codeTypeOf(C, T), (switchOn(M, C) ; literalMatch(M, T)), !traced(M).
codeReview(M)      :- codeMust(N), codeCalls(M, N), callDepth(M, N) <= 2, !codeMust(M).
codeReview(M)      :- changedColumn(Col), accessesColumn(M, Col).
external(A, Who)   :- affected(F), exposes(A, F), consumer(A, Who).
codeTest(T)        :- retest(S), implements(T, S).
codeTest(T)        :- codeMust(M), testCovers(T, M).
```

**代码影响的输出分组**

| 分组 | 含义 | 等级 |
|---|---|---|
| 自动覆盖(generated) | 重新生成即可,无需手工修改 | DERIVED |
| 直接执行(runtime) | 随规则包发布,代码无改动 | DERIVED |
| 必须修改 | | DERIVED |
| 盲区 | 未追溯但疑似相关 | DERIVED + 盲区 |
| 建议复核 | | DERIVED |
| 外部影响 | | DERIVED |
| 测试 | | DERIVED |

所有代码影响结论标 `DERIVED(图谱完整性:召回率 X%,盲区 N 处)`,不裸标 PROVED。

### 7.10 字段推导

"需要增加什么字段"由以下确定性来源合成:

| 来源 | 判定 | 等级 |
|---|---|---|
| Delta 显式声明 | 直接读取 | PROVED |
| 自由变量 | 新表达式中引用了不存在的符号,按使用处推断类型和单位 | PROVED(缺口)/ INFERRED(命名) |
| 定义性缺口 | 某访问点在新变体路径上无定义,且该计算不能删除 | PROVED(缺口)/ INFERRED(设计) |
| 数据流孤立 | 新字段无读取者或无写入者 | PROVED |
| 字段生命周期 | 最早写入状态与定义性条件不一致 | PROVED |
| 持久化 | 参照同实体其他字段的 bind 模式,推出表、列和类型 | INFERRED |

### 7.11 证明等级

| 等级 | 含义 | 来源 |
|---|---|---|
| PROVED | 对模型中的全部输入成立,或冲突必然存在且附反例 | SMT unsat/sat、归纳证明、集合运算 |
| BOUNDED | 在声明的界内成立 | 有界展开、BMC、k 步归纳未闭合 |
| TESTED | 场景和 PBT 通过,未发现反例 | 解释器 |
| DERIVED | 基于图谱和传播规则推出,完整性受图谱限制 | Datalog + 代码图谱 |
| INFERRED | AI 基于证据推断 | LLM,必须附证据 ID |
| UNKNOWN | 超时、超出可判定片段,或因前置错误受阻 | 需要人工处理 |

**附加属性**

- **完整性**:代码影响标 `DERIVED(召回率 X%,盲区 N 处)`;推理可靠性不因输入不完整而升格为 PROVED。
- **相对性**:PROVED 相对于规格模型和已声明公理。
- **假设依赖**:依赖了哪些 axiom、环境公理、公平性假设。
- **条件性**:是否来自放松分析。
- **语义版本**:归因依赖的语义规则版本。

### 7.12 可判定性与性能

| 措施 | 说明 |
|---|---|
| 数值 | 精确有理数加显式舍入,等价于定点整数语义 |
| 日期 | 编码为日序号;`addMonths` 用有界查表编码 |
| 集合 | 必须声明 `maxSize`;聚合优先使用归纳公理,其次展开;归纳公理显式列出 |
| 符号指数 | 引理、有界展开、PBT 三级降级 |
| 增量 | 只对 `affected` 闭包内的元素重跑检查 |
| 切片 | 特性多时按 Δ 依赖闭包切片,避免 150% 模型全量膨胀 |
| 缓存 | 以规范化 SMT-LIB 文本的哈希为键,跨分支、跨 PR 复用 |
| 预算 | 单条查询默认 10 秒,整次分析默认 5 分钟;超时项降级并记录 |

---

## 8. 代码侧与规格运行时

### 8.1 代码图谱

**基础层**使用 SCIP 索引(scip-java、scip-typescript 等),提供符号定义、引用和调用关系。

**补充索引器**覆盖 SCIP 看不到的关联:

| 关联 | 识别方式 |
|---|---|
| Spring 按名注入、`@Conditional`、策略注册 | 解析注解、`Map<Enum, Bean>` 注入、`@Component("X")` |
| MyBatis 动态 SQL | 解析 Mapper XML,得到方法到表、列的映射 |
| Jackson 多态 | `@JsonSubTypes`、自定义 `TypeResolver`、注册表类 |
| MQ | Topic 常量和字符串到生产者、消费者的映射 |
| 配置中心 | 键名到读取点的映射 |
| HTTP 外部消费者 | API 网关订阅登记 |
| 报表、ETL、SQL 文件 | 解析 `CASE col WHEN 'X'`、`IN ('X', …)` |
| 字面量启发 | 与变体名或枚举值相同的字符串字面量。结果只能进入盲区 |
| 前端 | TS 枚举、`switch`、字典表 |

**测试覆盖**:JaCoCo 方法级覆盖,得到"测试 → 方法"的关系。

### 8.2 分情况处理模式识别

以下模式统一归为 `switchOn(Method, Type)`,并记录覆盖了哪些分支:

- `switch`(含 Java 21 对 sealed 类型的模式匹配)
- `instanceof` 链
- `if (x == X.A)` 链
- `Map<Enum, Strategy>` 注册
- `supports(type)` 方法
- 访问者模式

**例外**:对 sealed 类型使用无 default 的模式匹配时,Java 编译器本身会检查穷尽性。这类点标记为"编译器保证",不计入盲区。

### 8.3 规格运行时(直接执行)

- `execution="runtime"` 的公式和决策表由 Formal-XLang 解释器执行。规则包随规格基线一同版本化发布,在 JVM 内通过本地调用执行,并对解释结果做缓存或编译为字节码优化。
- **适用对象**:计息、定价、准入、冲销顺序等高风险、变化频繁的逻辑。
- 调用点在代码中表现为 `SpecRuntime.eval("loan.accrual.daily", ctx)`。调用点本身仍然需要追溯绑定。
- **性能与降级**:热路径规则需有缓存/字节码编译、超时和回退策略;解释执行失败时不得静默回退到手写实现,必须告警。

### 8.4 代码生成

| 生成对象 | 说明 |
|---|---|
| ADT | sealed interface 与 record |
| 序列化 | Jackson 注册表,以及 JSON 列的类型映射 |
| 数据载体 | DTO、命令、事件类 |
| 字段校验 | 由 `check` 生成 |
| 测试 | 由场景生成测试骨架;由不变式生成 PBT 骨架 |

生成文件带有 `@Generated(spec="…", hash="…")` 标记。CI 检测到手工修改时直接阻断。`LoanContract` 等实体若 bind 不是 `mode="generate"`,不得在报告中计为"自动生成"。

### 8.5 对账与漂移

| 检查 | 级别 |
|---|---|
| 绑定的符号不存在 | 阻断 |
| 规格有变化但绑定的手写方法未修改 | 提示,未必是错误 |
| 绑定方法 AST 哈希变化但规格未变 | 要求复核 |
| 新出现的未追溯分情况处理点 | 计入盲区 |

**模型新鲜度指标**:规格最后变更时间与绑定代码最后变更时间的差距;漂移告警处理时长。按模块公布。

### 8.6 影子校验与 axiom 监控

- **影子校验**:手写实现的关键计算按比例采样,异步交给解释器重算并比对,不一致即告警。直接执行的规则不需要影子校验。
- **axiom 监控**:对 `extern-func` 返回值、环境公理(事件投递、事件顺序、时区、外部数据时效、调度频率)做运行时断言。违反时告警,并把依赖该 axiom 的结论标记为"假设失效"。
- **公理集一致性**:环境公理集本身不可满足时,依赖它的结论全部标"假设失效",不得标 PROVED。

### 8.7 盲区统计

**盲区**是指 `blindSpot(M)` 的结果:操作了领域类型、但没有追溯绑定的分情况处理点和字面量匹配点。

- **度量**:盲区比例 = 盲区点数 / 该类型全部分情况处理点数。按领域类型逐一统计。
- **报告要求**:每份影响报告都必须列出盲区。CI 设置盲区比例阈值,初期为警告,稳定后改为阻断。

---

## 9. AI 协同层

### 9.1 角色

| 角色 | 输入 | 输出 | 校验 |
|---|---|---|---|
| Delta 草拟者 | 自然语言需求 | 变更包草稿(含作用域) | XDef 校验与编译,带诊断信息重试(最多 3 轮) |
| 逆向抽取者 | 现有代码 | 模型初稿 | 场景回放与人工评审 |
| 问题路由者 | 用户问题 | 查询与工具调用序列 | 查询可执行 |
| 补全建议者 | 确定性缺口 | 补丁 Delta | 回灌验证 + 验证记录 + 联合验证 |
| 证据解释者 | 结论 JSON | 报告文字 | 结论校验器(含 V8) |
| 语义审查者 | intent 文本与相关需求 | C12 疑似冲突 | 标 INFERRED,人工确认 |

### 9.2 工具接口(MCP)

```
model.parse / model.validate(xml)             -> diagnostics[]
change.merge(changeId | inlineDelta)          -> {model, provenance, C11[], scopeLeaks[]}
analysis.check(target, mode=normal|relaxed)   -> Conclusion[]
analysis.diff(base, target)                   -> {new[], existing[], eliminated[], semanticsVersion}
analysis.scopeLeak(changeId)                  -> ScopeLeak[]
analysis.lifecycle(field)                     -> LifecycleReport
analysis.impact(changeId)                     -> ImpactReport(DERIVED, 召回率, 盲区)
analysis.compose(changeIds[])                 -> Conclusion[]
analysis.explain(conclusionId)                -> {counterexample, unsatCore, path, assumptions}
graph.query(q)                                -> rows
code.read(symbol) / code.search(pattern)      -> source | symbols
scenario.run(id | inline)                     -> result
suggestion.verify(patchDelta, base)           -> VerificationRecord
```

### 9.3 问答主流程

```
① 意图识别(变更影响 / 现状查询 / 解释类)
② 取上下文:相关类型及其 matchesOn 邻域、相关需求、相关场景
③ 草拟变更包(含作用域)→ 校验/编译 → 带诊断修正
④ 关键假设回问(可选)
⑤ analysis.check + diff + scopeLeak + compose + impact(纯确定性)
⑥ 对每个缺口生成补丁 Delta → 回灌验证(附验证记录)→ 只保留通过者
⑦ 所有采纳建议做一次联合验证
⑧ 读取必须修改的代码 → 生成改动要点(INFERRED)
⑨ 渲染报告(事实部分模板化)→ 结论校验器(含 V8)→ 输出
```

### 9.4 结论校验器规则

| 编号 | 规则 |
|---|---|
| V1 | 引用的证据 ID 必须存在,且属于本次分析 |
| V2 | 论断类型与证据类型匹配:称"冲突"必须引用 Conclusion;称"不受影响"必须引用影响结果,且该元素不在 affected 中、不属于有盲区的类型 |
| V3 | 措辞与等级匹配:"一定"、"已证明"只能对应 PROVED;"在…范围内"对应 BOUNDED;"可能"、"建议"对应 INFERRED;代码影响用 DERIVED 措辞 |
| V4 | 归因一致:称"本次引入"必须对应新增;称"原本存在"必须对应存量 |
| V5 | 数值一致:报告中的数字必须与证据 JSON 逐一相同 |
| V6 | 盲区披露:代码影响段落必须给出盲区数和召回率脚注 |
| V7 | 建议分组:未经回灌验证的建议只能放在"未验证建议"组 |
| V8 | 完整性:所有新增的 Error 级 PROVED 结论必须在报告中出现;遗漏则退回重写 |
| V9 | 时态分离:报告必须区分"变更原样结论"和"采纳建议后结论",不得混写 |
| V10 | 未覆盖性质:报告必须包含"本次检查未覆盖的性质"一节 |
| V11 | 语义版本:归因结论必须注明所依赖的语义规则版本 |

不通过的报告退回重写。连续 3 次不通过时,只输出模板化的事实部分。

### 9.5 建议的验证记录

每条建议必须附:

```
VerificationRecord {
  suggestionId,
  patchDeltaHash,
  baseHash,
  modelHash,
  checks: [XDef, compile, C1..C15, scenarios, scopeLeak],
  conclusionsBefore: [...],
  conclusionsAfter: [...],
  resolved: [...],
  introduced: [...],
  status: PASSED | FAILED | UNKNOWN,
  timestamp
}
```

所有建议采纳后做一次联合验证。单条通过不代表组合通过。

---

## 10. 端到端示例:新增日利率报价 + 随借随还

### 10.1 基线验证结果(2024.06,勘误后)

| 检查 | 结果 | 等级 |
|---|---|---|
| 类型 / 单位 | 通过 | PROVED |
| 定义性 | 通过;`schedule` 为 `presentIff status != APPLIED`,所有访问点均位于条件成立路径 | PROVED |
| 字段生命周期 | **发现存量问题 B-2**:`P-DISBURSE/s3` 在 APPLIED 下写 `schedule`,与 `presentIff status != APPLIED` 冲突;基线通过 `when` 与 `fire Disbursed` 的顺序掩盖 | PROVED(存量) |
| 穷尽性 | 通过 | PROVED |
| 特性模型 | 无死特性,无伪可选特性 | PROVED |
| R-PEN-01 / R-ALLOC-01 | 不重叠、完备 | PROVED |
| SM-LN-01 | 确定性成立;各变体下全部状态可达 | PROVED |
| SM-LN-01 不变式 | SM-INV-01 对写入者 T4、T5、allocate 归纳成立 | PROVED |
| SM-P-01 活性 | 在谓词抽象模型上成立,依赖 `strong(Repaid)`、`strong(WriteOff)` 公平性 | BOUNDED(假设依赖) |
| INV-LN-01 | 由 allocate 后置条件 + append 归纳公理推出 | PROVED(公理依赖) |
| TH-00 | 成立 | PROVED |
| TH-01 | 成立,不依赖 AX-01 | PROVED |
| TH-02 / TH-03 | 成立;TH-03 依赖 AX-01 | PROVED |
| P-INT-01 | 依赖 L-ANNUITY-01;对 n ≤ 360 展开成立 | BOUNDED |
| 场景 | SC-001 至 SC-003 通过 | TESTED |
| 代码盲区 | `LoanReportExporter#repaymentName` 未追溯 | 存量盲区 B-1 |
| 未覆盖性质 | 业务口径(如 T2 只首次设置 overdueAmount、后续期次不累加)、并发、幂等、性能、外部数据时效 | 报告固定披露 |

另有一个待合入变更 CHG-2024-029"分期产品支持宽限期",它修改了 `SM-LN-01/T2.guard` 的合取项。

### 10.2 变更输入

**domain.delta.xml**

```xml
<domain x:extends="/finance/loan/domain.xml" x:schema="/bizspec/schema/domain.xdef">
  <adts>
    <adt name="AccrualMethod">
      <variant name="DailyQuoted" displayName="日利率报价">
        <field name="dailyRate" type="DailyRate">
          <check><![CDATA[ dailyRate > 0 && dailyRate <= 0.0007 ]]></check>
        </field>
      </variant>
    </adt>
    <adt name="RepaymentMethod">
      <variant name="Flexible" displayName="随借随还"/>
    </adt>
  </adts>
  <entities>
    <entity name="LoanContract">
      <field name="schedule">
        <presentIff><![CDATA[ status != LoanStatus.APPLIED && !(repayment is Flexible) ]]></presentIff>
      </field>
      <field name="maturityDate" type="Date">
        <presentIff>repayment is Flexible</presentIff>
      </field>
    </entity>
  </entities>
</domain>
```

**feature.delta.xml**

```xml
<feature-model x:extends="/finance/loan/feature.xml">
  <feature name="LoanProduct">
    <group name="accrual"><feature name="DailyQuoted"/></group>
    <group name="repayment"><feature name="Flexible"/></group>
  </feature>
</feature-model>
```

**rule.delta.xml**

```xml
<rules x:extends="/finance/loan/rule.xml">
  <formula id="F-RATE-02">
    <match><case variant="DailyQuoted" bind="m">m.dailyRate * 365</case></match>
  </formula>
  <formula id="F-INT-02">
    <match><case variant="DailyQuoted" bind="m">c.outstanding * m.dailyRate * ONE_DAY</case></match>
  </formula>
</rules>
```

### 10.3 合并期与编译期结果

- **结构冲突**:原始 Delta 与 CHG-2024-029 无 C11,因为 T2 守卫已结构化为合取项,CHG-029 只追加 `g-grace`,本次未改 T2。
- **X-1 [C9 · PROVED · 新增]**:`F-RATE-02/case[DailyQuoted]` 类型为 `1/day`,期望 `Rate (1/year)`。字面量 `365` 无量纲,应使用 `YEAR_BASIS`。影响:F-INT-01 对 DailyQuoted 的路径标记"受阻",其余照常。
- **X-0 [C13 · PROVED · 新增]**:`domain.delta` 的 `schedule` 把 `presentIff` 从 `status != APPLIED` 扩展为 `status != APPLIED && !(repayment is Flexible)`,在 `¬scope`(即非 DailyQuoted 且非 Flexible)下,`schedule` 定义性语义与基线不等价。这是**作用域蔓延**:`status != APPLIED` 部分本应作为独立 Delta 声明作用域,或归入基线修正。C13 报告该差异,并建议拆分。

### 10.4 语义分析结果(引擎原始输出,节选,基于原样 Delta)

```json
[
 {"id":"X-0","class":"C13","level":"PROVED","attribution":"NEW",
  "title":"Delta 作用域蔓延:schedule 的 presentIff 修改超出声明作用域",
  "scope":"f_DailyQuoted || f_Flexible",
  "leakedElements":["LoanContract.schedule.presentIff"],
  "detail":"在 FM ∧ ¬scope 下,Base 的 presentIff 为 status != APPLIED,Delta 后为 status != APPLIED && !(repayment is Flexible);对所有非 Flexible 合同语义变化",
  "advice":"将 status != APPLIED 部分拆为独立基线修正 Delta,或声明新作用域"},

 {"id":"X-2","class":"C1","level":"PROVED","attribution":"NEW",
  "title":"特性 Flexible 为死特性",
  "unsatCore":{"delta":["CHG-2024-031.CA-01","CHG-2024-031.CA-02","feature.delta:repayment/Flexible"],
               "base":["FC-03","xor(repayment)"]},
  "explain":"Flexible ⇒ Prepayment(CA-02); Flexible ⇒ ¬Bullet(xor); FC-03: Prepayment∧¬Bullet ⇒ PrepaymentPenalty; 与 CA-01 矛盾",
  "mcs":[["CA-01"],["CA-02"]], "relaxedRunsUnder":["MCS-1:remove CA-01","MCS-2:remove CA-02"]},

 {"id":"X-3","class":"C6","level":"PROVED","attribution":"NEW",
  "title":"TH-01 违反:日利率万分之七超出监管上限",
  "trigger":["domain.delta:DailyQuoted.dailyRate.check","rule.delta:F-INT-02/case[DailyQuoted]"],
  "counterexample":{"accrual":"DailyQuoted{dailyRate:0.0007}","outstanding":10000.00,
                    "dailyAccrual":7.00,"capDailyAccrual":6.58,"annualized":"25.55%"},
  "assumptions":[]},

 {"id":"X-4","class":"C5","level":"PROVED","attribution":"NEW",
  "title":"F-INT-01 installment 对 RepaymentMethod 的 match 未覆盖 Flexible",
  "victim":"F-INT-01","trigger":"domain.delta:RepaymentMethod/Flexible"},

 {"id":"X-5","class":"C4","level":"PROVED","attribution":"NEW",
  "title":"schedule 在 repayment is Flexible 时未定义,6 处访问不合法",
  "sites":[
    {"site":"SM-LN-01/T2.guard","op":"read"},
    {"site":"SM-LN-01/T2.assign","op":"read"},
    {"site":"P-REPAY/s2","op":"read","path":["g1:status∈{ACTIVE,OVERDUE}","repayment=Flexible"]},
    {"site":"action:allocate.writes","op":"write"},
    {"site":"P-DISBURSE/s3","op":"write"},
    {"site":"R-REMIND-01.input[daysToDue]","op":"read"}],
  "note":"P-DISBURSE/s3 与 R-REMIND-01 同时受 X-0(status 条件)影响,见 X-0;修复需同时覆盖 status 与 Flexible 两个条件"},

 {"id":"X-6","class":"C3","level":"PROVED","attribution":"NEW","conditional":"MCS-1",
  "title":"R-PEN-01 对 Flexible 不完备",
  "counterexample":{"repayment":"Flexible","monthsElapsed":0}},

 {"id":"X-7","class":"C7","level":"PROVED","attribution":"NEW","conditional":"X-5(def∧guard 语义)",
  "title":"Flexible 配置下 OVERDUE、WRITTEN_OFF 不可达",
  "detail":"进入 OVERDUE 的唯一迁移 T2 依赖 schedule;Flexible 合同永不逾期、不可核销"},

 {"id":"X-8","class":"C8","level":"PROVED","attribution":"NEW",
  "title":"新字段 maturityDate 无任何读取者",
  "detail":"intent 中'到期日未结清转逾期'未在任何规则或迁移中建模;与 X-7 相关"},

 {"id":"X-9","class":"C10","level":"PROVED","attribution":"NEW",
  "title":"API-DETAIL 暴露的 schedule 由必有变为条件可缺",
  "consumers":["app-h5(gateway: loan-detail-v1)","partner-openapi(gateway: loan-detail-v1)"]},

 {"id":"X-10","class":"C12","level":"INFERRED","attribution":"NEW",
  "title":"'随时部分还款'可能与 REQ-LN-033'部分还款最低1000元'冲突",
  "evidence":["CHG-2024-031.intent","REQ-LN-033(未形式化)"]}
]
```

**差分汇总(原样 Delta)**

| 分类 | 内容 |
|---|---|
| 新增 | X-0 至 X-10;X-6、X-7 为条件性结论 |
| 存量 | B-1 盲区;B-2 `P-DISBURSE/s3` 在 APPLIED 下写 `schedule`(基线已存在);P-INT-01 仍为 BOUNDED |
| 消除 | 无 |

**归因说明**:X-5 中 `P-DISBURSE/s3` 与 `R-REMIND-01` 的合法性受 X-0 影响。若按基线形式语义,它们是新增;若按业务生命周期意图,基线 `required=true` 本身就是存量建模缺陷。本方案要求先定 `presentIff` 语义并拆分 Delta,再按拆分后的 Delta 重算归因;当前标为"新增,受 X-0 影响,修复需同时处理 status 条件"。

### 10.5 字段推导

| 字段 | 结论 | 依据 | 等级 |
|---|---|---|---|
| `AccrualMethod.DailyQuoted.dailyRate` | 已声明;约束改为 `dailyRate * YEAR_BASIS <= RATE_CAP`,scale 10 下等价 `dailyRate ≤ 0.0006575342` | X-3 | PROVED |
| `LoanContract.maturityDate` | 已声明;需要读取者(逾期迁移) | X-8 | PROVED |
| `LoanContract.schedule` | 变为条件字段;6 处访问需处理;`presentIff` 的 `status` 条件需拆分为独立 Delta | X-5、X-0 | PROVED |
| 未结利息来源 | P-REPAY.s2 在 Flexible 路径上需要一个 `Money`、`repayment is Flexible` 时有定义的"当前应还利息"来源 | X-5 + 数据流 | PROVED(缺口) |
| ↳ 建议 `accruedUnpaidInterest: Money presentIff repayment is Flexible` | 由 P-ACCRUE 累加、allocate 冲减 | AI 建议,回灌验证 | INFERRED(设计) |
| 数据库列 | `t_loan_contract.maturity_date DATE`、`accrued_unpaid_interest DECIMAL(18,2)` | bind 模式 | INFERRED |

### 10.6 AI 补全建议与回灌验证

| 编号 | 建议 | 解决 | 回灌验证记录 | 结果 |
|---|---|---|---|---|
| S0 | 拆分 `domain.delta`:把 `status != APPLIED` 部分作为独立基线修正 Delta,声明自己的作用域;Flexible Delta 只声明 `!(repayment is Flexible)` | X-0 | 检查:XDef、C13、C4、C14、场景;modelHash 记录 | 通过;X-5 的 status 维度归因重算 |
| S1 | `F-RATE-02/case[DailyQuoted]` 改为 `m.dailyRate * YEAR_BASIS` | X-1 | 单位检查、F-INT-01 路径、穷尽性 | 通过 |
| S2 | dailyRate 约束改为 `dailyRate * YEAR_BASIS <= RATE_CAP` | X-3 | TH-00、TH-01 | TH-00 PROVED;TH-01 PROVED |
| S3a(推荐) | 移除 CA-01;R-PEN-01 增加 `r4: repayment=Flexible, monthsElapsed=-, rate=0.0000`;新增 SC-010 | X-2、X-6 | FM SAT、R-PEN-01 重叠/完备、场景 | 通过;符合 FC-03 "费率可为0" |
| S3b | FC-03 改为 `Prepayment && !Bullet && !Flexible implies PrepaymentPenalty` | X-2 | 同上 | 通过,但改 REQ-PD-012 口径,需负责人审批 |
| S4 | `F-INT-01` 增加 `<case variant="Flexible" unsupported="true"/>`;`P-DISBURSE.s3` 增加 `when c.status == APPLIED && !(c.repayment is Flexible)`;`R-REMIND-01` 增加 `applicableWhen c.status != APPLIED && !(c.repayment is Flexible)` | X-4、X-5(全部访问点,含 status 维度) | 调用方义务、C4 全部 6 处、C14 | 通过;**v2 中 S4 只加 !Flexible 不完整,本次已补 status 条件** |
| S5 | T2 守卫追加 `g-flex: !(c.repayment is Flexible)`;新增 `T2b: ACTIVE→OVERDUE on DailyClose when c.repayment is Flexible && today > c.maturityDate && c.outstanding > 0`,执行 `overdueAmount := c.outstanding + c.accruedUnpaidInterest`、`overdueDays := days(c.maturityDate, today)` | X-5(T2)、X-7、X-8 | 确定性、按变体可达、SM-INV-01、SM-P-01、组合验证 | 通过;T2 守卫为合取项,与 CHG-029 自动合并,不报 C11 |
| S6 | 新增字段 `accruedUnpaidInterest`;P-ACCRUE 在 Flexible 下累加;P-REPAY.s2 按 `repayment` 分支取值;allocate 契约增加 `interestPart <= old(c.accruedUnpaidInterest)` 并在 Flexible 下冲减 | X-5(P-REPAY.s2、allocate) | 定义性、C14、INV-LN-03 | 通过;INV-LN-03 PROVED |
| S7 | R-REMIND-01 的 `applicableWhen` 增加 `!(c.repayment is Flexible)`;新增 R-REMIND-02(按 maturityDate) | X-5(R-REMIND-01) | C4、场景 | 通过;提醒天数为 INFERRED,需业务确认 |
| S8 | API-DETAIL 的 `schedule` 改为可空并增加 `maturityDate`;或新开 v2 保持 v1 不变 | X-9 | C10、消费者清单 | 两种方案都可行,**需人工决策**;在决策前相关代码改动标"待定",不计入必须修改 |

**联合验证**:S0–S7 全部采纳后,在 `B ⊕ CHG-029 ⊕ CHG-031(S0–S7)` 上联合验证:X-0、X-1、X-2、X-3、X-4、X-5、X-6、X-7、X-8 全部消除;TH-00、TH-01、TH-02、INV-LN-01、INV-LN-03、SM-INV-01、SM-P-01 重新证明/验证;无新增 Error。S8 未决,单独列出。

**组合验证补充**:CHG-029 的 `g-grace` 与 S5 的 `g-flex` 作为 T2 守卫的两个合取项自动合并。在 `Flexible ∧ GracePeriod` 下,T2b 未使用 graceDays,引擎输出 INFERRED 提示:"随借随还是否适用宽限期?"

### 10.7 规格层处理清单(采纳 S0–S7 后)

| 元素 | 处理 | 证据 |
|---|---|---|
| domain.delta(schedule presentIff) | 拆分 status 条件为独立 Delta(S0) | X-0 |
| F-RATE-02、dailyRate 约束 | 修正单位与上限(S1、S2) | X-1、X-3 |
| 特性约束 / R-PEN-01 | S3a | X-2、X-6 |
| F-INT-01、P-DISBURSE.s3、R-REMIND-01 | unsupported + 调用守卫 + applicableWhen(S4) | X-4、X-5 |
| SM-LN-01(T2 合取项、T2b) | S5;与 CHG-029 自动合并 | X-5、X-7、X-8 |
| P-REPAY.s2、allocate、P-ACCRUE、新字段 | S6 | X-5 |
| R-REMIND-01/02 | S7 | X-5 |
| API-DETAIL | 待决策(S8) | X-9 |
| 需重新验证 | TH-00、TH-01、TH-02、INV-LN-01、INV-LN-03、SM-INV-01、SM-P-01 | reverify |
| 需补场景 | SC-010 至 SC-013 | retest |

### 10.8 代码影响

| 分组 | 符号 | 依据 |
|---|---|---|
| 自动覆盖 | `AccrualMethod`、`RepaymentMethod`(sealed)、`AccrualMethodTypeRegistry`、DTO | generatedFrom |
| 直接执行 | F-INT-02(`loan.accrual.daily`)、R-ALLOC-01 | executes |
| 必须修改 | `RateResolver#contractAnnualRate` | F-RATE-02 新分支 |
| 必须修改 | `InstallmentCalculator#calculate` | F-INT-01 unsupported |
| 必须修改 | `PrepaymentPenaltyService#rate` | R-PEN-01 新行 r4 |
| 必须修改 | `OverdueScanJob#execute` | T2 合取项 + T2b |
| 必须修改 | `ScheduleGenerator#generate` | P-DISBURSE.s3 守卫 |
| 必须修改 | `RepayAppService#repay`、`RepayAllocator#allocate` | P-REPAY.s2、allocate |
| 必须修改 | `DailyAccrualJob#run` | P-ACCRUE 累加未结利息 |
| 必须修改 | `ReminderJob#run` | R-REMIND-01/02 |
| 待决策 | `LoanDetailAssembler#toView` | X-9/S8 未决,不计入必须修改 |
| 必须修改 | `LoanDetailAssembler#rateText` | 已追溯分情况处理点,规格变更 |
| 盲区 | `LoanReportExporter#repaymentName` | 存量 B-1,升级为必须复核 |
| 盲区 | `etl/loan_daily.sql` | 字面量启发,INFERRED |
| 建议复核 | `LoanContractMapper.xml`、`LoanApplyValidator#validate` | accessesColumn、codeCalls |
| 外部影响 | app-h5、partner-openapi | consumer |
| 外部影响 | 会计核算服务消费 `loan.accrual.posted` | 事件结构未变 |
| 测试 | `InstallmentCalculatorTest` 等 + SC-010 至 SC-013 骨架 | codeTest |

**附注**:代码影响等级为 `DERIVED(图谱完整性:must-modify 召回率 92%,精确率 78%,盲区 2 处)`。`LoanContract` 若 bind 不是 `mode="generate"`,不计入"自动生成 5 个类"。

### 10.9 最终报告(AI 合成,分两节)

**A. 变更原样结论(未采纳任何建议)**

> **Error(新增 PROVED,阻断)**:X-0 作用域蔓延、X-1 单位错误、X-2 死特性、X-3 TH-01 违反、X-4 穷尽性缺口、X-5 定义性 6 处、X-9 接口不兼容。
>
> **Obligation(新增 PROVED)**:X-8 `maturityDate` 无读取者。
>
> **条件性**:X-6、X-7 基于 MCS-1 放松分析。
>
> **Advisory**:X-10 语义疑似冲突(INFERRED)。
>
> **存量**:B-1 盲区;B-2 `P-DISBURSE/s3` 在 APPLIED 下写 `schedule`;P-INT-01 BOUNDED。
>
> **消除**:无。

**B. 采纳 S0–S7 后的结论**

> S0–S7 联合验证通过;X-0 至 X-8 消除;TH-00、TH-01、TH-02、INV-LN-01、INV-LN-03、SM-INV-01、SM-P-01 重新证明/验证;无新增 Error。S8 待人工决策。`Flexible ∧ GracePeriod` 下 T2b 未用 graceDays,输出 INFERRED 提示。

**C. 本次检查未覆盖的性质**

> 业务口径(T2 只首次设置 `overdueAmount`,后续期次不累加,需 BA 确认);并发与幂等(还款事件重复投递);事件顺序(还款与 DailyClose 同日先后);时区与跨日原子性;外部数据时效(利率上限生效时刻);性能与热路径;前端展示口径。建议对基线抽样做场景确认。

**D. 待决策**

> 详情接口兼容策略(X-9/S8);部分还款最低金额是否适用于随借随还(X-10);随借随还是否适用宽限期(INFERRED);S3a/S3b 口径选择。

---

## 11. 工程实现

### 11.1 技术选型

| 模块 | 选型 | 说明 |
|---|---|---|
| 载体 | Nop 平台的 XDef、XLang 与 Delta 合并机制 | 不采用 Nop 时:自研轻量元模型加 Delta 合并,约 3–5 人月 |
| IDE | Nop IDE 插件,或 XDef 生成 XSD 后接入通用 XML LSP,加自研表达式 LSP | |
| 可视化 / Excel | ELK 布局加 Web 渲染;决策表和字段表与 Excel 双向转换 | |
| 分析服务 | Kotlin / JVM | 与解释器、代码生成、Java 代码索引同栈 |
| SMT | Z3 为主,cvc5 交叉复核 | |
| 模型检测 | 安全性用 Z3;活性和复杂安全性用 nuXmv | |
| Datalog | Soufflé,或内置半朴素求值 | |
| 定理库 | 可选 Lean 4 | |
| 代码索引 | SCIP 加 §8.1 补充索引器 | |
| 图谱存储 | 内存快照 + PostgreSQL;规模大时图数据库 | |
| AI | 私有部署大模型加 MCP Server | 金融数据不出域 |
| CI | GitLab CI / Jenkins 插件 | |

### 11.2 仓库结构

```
bizspec/
  schema/                     *.xdef
  finance/loan/               domain.xml feature.xml rule.xml state.xml flow.xml
                              contract.xml spec.xml scenario.xml bind.xml
  changes/CHG-2024-031/       change.xml *.delta.xml
  tenants/bankA/              *.delta.xml
  lemmas/                     Lean 证明 + 导出公理声明
  .bizspec/config.yaml        界值、超时、盲区阈值、代码仓映射、语义版本
platform/
  xdsl-core/  analyzer/  indexer/  runtime/  codegen/  ai-gateway/  web/
```

### 11.3 性能目标与规模估算

| 场景 | 目标 |
|---|---|
| 单个变更的增量分析(计息子域) | ≤ 2 分钟 |
| 全量分析 | ≤ 15 分钟 |
| 影响查询 | ≤ 3 秒 |
| AI 问答端到端 | ≤ 5 分钟 |

**150% 模型规模估算**:P1 阶段实测"特性数 × 状态数 × 迁移数"基线;超过阈值(如单次 SMT 查询数 > 500 或 nuXmv 状态空间 > 10⁶)自动切片,只检查 Δ 依赖闭包。

### 11.4 人力估算

| 阶段 | 团队 | 说明 |
|---|---|---|
| P1 | 4–6 人 × 2 月 | 元模型、Delta、bind、SCIP 索引器、PR 回放 |
| P2 | 6–8 人 × 3 月 | Formal-XLang、SMT、舍入/单位、直接执行试点、代码生成 |
| P3 | 5–7 人 × 2 月 | 状态机、流程、特性、可变性、nuXmv |
| P4 | 4–5 人 × 2 月 | MCP、补丁回灌、结论校验器、组合验证 |
| P5 | 持续 | 推广 |

P1–P4 八个月完成全部内容偏乐观;建议 P1+P2 先做,按回放指标决定是否继续。

---

## 12. 研发流程与治理

### 12.1 流程

```
需求提出 → AI 草拟变更包(含作用域)→ BA 确认语义与场景
 → 引擎分析(check/diff/scopeLeak/compose/impact)
 → 冲突评审(只讨论新增 Error 级 PROVED,依据反例、unsat core、scope leak)
 → 采纳建议并联合验证 → 变更包合入基线 → 研发按影响报告开发、补绑定
 → CI 门禁 → 测试(场景生成用例)→ 发布(规则包与代码同版本)
 → 影子校验、axiom 监控、模型新鲜度看板
```

### 12.2 CI 门禁

| 门禁 | 级别 |
|---|---|
| XDef 校验、编译、类型 / 单位 | 阻断 |
| 新增 Error 级 PROVED(C1–C7、C9–C11、C13、C14) | 阻断 |
| 新增 Obligation(C8 部分、C15) | 必须处理,可审批豁免 |
| 新增 C6 定理违反 | 阻断(可审批豁免,留痕) |
| 存量问题 | 不阻断,进看板 |
| 场景失败 | 阻断 |
| 绑定符号不存在;生成代码被手改 | 阻断 |
| 盲区比例超阈值 | 初期警告,后期阻断 |
| UNKNOWN 上升;条件性结论未解决 | 警告 |
| C12 语义疑似冲突 | 不阻断,需签认 |
| 三端一致性测试失败 | 阻断 |

### 12.3 度量

| 度量 | 定义 |
|---|---|
| 形式化覆盖率 | 已形式化需求条目 / 总条目;`opaque` 占比 |
| 双向追溯覆盖率 | 规格→代码、代码→规格;盲区比例 |
| 结论等级分布 | 关键定理中 PROVED、BOUNDED、TESTED 占比 |
| 影响分析准确率 | PR 合入后对比实际改动,召回率、精确率,按月公布 |
| 冲突前移率 | 需求阶段发现缺陷 / 全部缺陷 |
| 模型新鲜度 | 规格最后变更与绑定代码最后变更的时间差;漂移告警处理时长 |
| 基线抽样确认 | 每期抽样的场景确认数、发现的问题数 |

---

## 13. 落地路线

| 阶段 | 周期 | 内容 | 验收 |
|---|---|---|---|
| P1 绑定与影响面 | 1–2 月 | domain(ADT)、bind、Delta 合并(含作用域)、SCIP + 补充索引器、注解对账、盲区统计、穷尽性、**字段生命周期扫描**、历史 PR 回放、**对照组(SCIP + LLM 直接读代码)** | 计息历史 PR 回放 must-modify 召回率 ≥85%;盲区全部列出;相对对照组有显著提升 |
| P2 规则与证明 | 3–4 月 | rule/spec、Formal-XLang(Decimal、舍入、单位)、Z3、差分归因、变体保持、证明等级、场景、计息规则直接执行试点、代码生成(ADT、序列化)、三端一致性测试 | 决策表与监管定理 PROVED;直接执行影子比对零差异 |
| P3 行为与可变性 | 5–6 月 | state、flow、contract、feature;可变性感知验证;放松分析;状态机归纳与 nuXmv;环境公理;可视化与 Excel | 在存量规则中发现 ≥3 个真实缺陷 |
| P4 AI 与组合 | 7–8 月 | MCP What-if;补丁回灌 + 验证记录;结论校验器(含 V8–V11);多 Delta 组合验证;axiom 监控 | 报告人工评分 ≥4/5;校验器拦截率可观测 |
| P5 推广 | 持续 | 跨域接入;机构定制 Delta;多语言索引 | 新域接入 ≤4 周 |

**冷启动**:AI 从代码逆向抽取 ADT、决策表、公式初稿,人评审,历史生产数据回放校准。优先覆盖计息、定价、冲销。

---

## 14. 风险与对策

| 风险 | 对策 |
|---|---|
| 业务人员不愿写模型 | AI 草拟 + 图形视图 + Excel + 只读文本;BA 以确认主 |
| 模型维护不可持续 | 模型新鲜度指标;基线抽样确认;只对核心域强制形式化 |
| 规格与代码漂移 | 直接执行、代码生成、注解对账、影子校验四层 |
| 表达能力不足 | `opaque` 块参与依赖分析不参与证明,统计占比 |
| 可判定性与性能 | 精确有理数、有界化、切片、降级、缓存;如实报告等级 |
| 150% 模型膨胀 | 增量切片、分阶段检查、规模估算阈值 |
| 影响分析遗漏 | 补充索引器、盲区清单、门禁、回放召回率公开、对照组 |
| 前提为假导致假阴性 | 死特性检测 + 放松分析;条件性结论单独标注 |
| 特性交互 | 多 Delta 组合验证;守卫结构化 |
| 范围蔓延 | Delta 作用域声明 + 变体保持检查(C13);意图—作用域—断言一致性 |
| 字段生命周期缺陷 | 最早写入状态扫描(C14);与定义性共用 pathCond |
| 外部假设失效 | axiom 监控;环境公理声明;假设失效标记 |
| 语义定义修订导致结论失效 | 归因记录语义版本;依赖图重算 |
| AI 幻觉 | 事实模板化、结论校验器 V1–V11、建议回灌 + 联合验证 |
| 对平台过度信任 | 可信度声明写入页脚;禁用"100%";报告固定"未覆盖性质" |
| 过度形式化拖慢交付 | 只对核心域和高风险规则强制形式化 |

---

## 附录 A:问题与能力映射

| 问题 | 主要模型 | 主要分析 | 等级 |
|---|---|---|---|
| 新增变体是否冲突,是否本次引入 | feature、rule、spec、state | SAT/SMT、差分归因、放松分析、变体保持 | PROVED |
| 与其他在途需求是否冲突 | 全部 | 组合验证 | PROVED |
| Delta 是否超出声明作用域 | change、全部 | 变体保持 C13、意图一致性 | PROVED |
| 需要加什么字段 | domain、change | 自由变量、定义性缺口、数据流孤立、生命周期 | PROVED(缺口)+ INFERRED(设计) |
| 规格层哪些地方要处理 | 全部 | 穷尽性、定义性、Datalog | PROVED |
| 哪些类和方法受影响 | bind + 代码图谱 | 传播与分组 | DERIVED(相对图谱)+ 盲区 |
| 哪些不用改 | bind | generatedFrom / executes | DERIVED |
| 对外有什么影响 | contract | 兼容性 + 消费者 | PROVED |
| 哪些测试要补 | scenario、bind | retest / codeTest | DERIVED |
| 监管要求是否始终满足 | spec | 定理证明(TH-00 + TH-01) | PROVED / BOUNDED |
| 计算结果为何是这个数 | rule、scenario | 解释器逐步求值 | TESTED |
| 需求文本是否语义矛盾 | change.intent | LLM | INFERRED |

## 附录 B:XDef 元模型片段(rule.xdef 节选)

```xml
<rules x:schema="/nop/schema/xdef.xdef" xdef:name="RulesModel" name="!string">
  <formula xdef:unique-attr="id" id="!string" name="!var-name" returnType="!type-ref"
           rounding="enum:HALF_UP|HALF_EVEN|DOWN|UP" scale="int" roundAt="enum:result|none"
           execution="enum:runtime|handwritten" req="string">
    <param xdef:unique-attr="name" name="!var-name" type="!type-ref"/>
    <let xdef:unique-attr="name" name="!var-name" expr="!xlang-expr"/>
    <require xdef:value="xlang-expr"/>
    <match on="!xlang-expr">
      <case xdef:unique-attr="variant" variant="!variant-ref" bind="var-name"
            unsupported="boolean" xdef:value="xlang-expr"/>
      <default xdef:value="xlang-expr"/>
    </match>
    <body xdef:value="xlang-expr"/>
    <ensures xdef:value="xlang-expr"/>
  </formula>
  <decision xdef:unique-attr="id" id="!string" hitPolicy="!enum:UNIQUE|FIRST|PRIORITY|COLLECT"
            complete="boolean" applicableWhen="xlang-expr">
    <columns>
      <input  xdef:unique-attr="name" name="!var-name" type="!type-ref" domain="xlang-expr" expr="xlang-expr"/>
      <output xdef:unique-attr="name" name="!var-name" type="!type-ref"/>
    </columns>
    <rows><row xdef:unique-attr="id" id="!string" xdef:unknown-attr="cell-expr"/></rows>
  </decision>
</rules>
```

## 附录 C:语义图谱与结论 Schema

```
Node(id, kind, module, baseline, provenance[{source, file, line, deltaId?}],
     semanticsVersion, reqRefs[])
Edge(src, dst, kind, provenance)
Conclusion(id, class C1..C15, layer ∈ {Error, Obligation, Advisory},
           level, attribution ∈ {NEW, EXISTING, ELIMINATED},
           conditional?{mcs | dependsOn}, trigger[], victim[],
           evidence{counterexample?, unsatCore?{delta[], base[]}, path?,
                    assumptions[], scopeLeak?},
           elements[], variantCondition?, semanticsVersion)
ImpactItem(elementId, group ∈ {autoCovered, runtime, mustModify, blindSpot, review, external, test},
           reason, evidence[], level=DERIVED, graphCompleteness{recall, blindSpots})
Suggestion(id, patchDelta, resolves[], verification{
           checks[], modelHash, baseHash, deltaHash, resolved[], introduced[],
           status, timestamp}, composeVerified)
VerificationRecord(...)
```

## 附录 D:术语

| 术语 | 含义 |
|---|---|
| Delta | 对模型树的差量修改,按 XDef 唯一键与基线合并 |
| provenance | 合并后节点的来源链 |
| scope | Delta 声明的作用域,可判定谓词 |
| 变体保持 | 在 `FM ∧ ¬scope` 下检查 Base 与 Base⊕Δ 的语义等价 |
| C13 作用域蔓延 | Delta 超出声明作用域导致语义差异 |
| C14 字段生命周期 | 字段最早写入状态与定义性条件不一致 |
| FM | 特性模型降级得到的命题约束 |
| Bind | 特性与领域谓词之间的等价约束 |
| 150% 模型 | 所有变体同时在 `FM ∧ Bind` 下验证 |
| sealed ADT | 封闭和类型 |
| 定义性 `def(t)` | 项在何种条件下有定义 |
| `presentIff` | 存在 ⇔ 条件;条件不成立时读写均非法 |
| 穷尽性 | 分情况处理是否覆盖全部变体 |
| unsupported | 显式排除某变体并生成调用方义务 |
| unsat core | 不可满足约束集的子集 |
| MCS | 最小修正子集 |
| 放松分析 | 按 MCS 移除部分约束后继续下游分析 |
| 条件性结论 | 来自放松分析或保守语义的结论 |
| 差分归因 | 比较 R(B) 与 R(B⊕Δ),分新增/存量/消除 |
| 触发者 / 受害者 | 新增结论中由 Δ 引入导致问题的元素 / 原本正确但受害的元素 |
| 组合验证 | 多个待合入变更叠加后验证 |
| 环境公理 | 时间、调度、事件投递、事件顺序、时区、外部数据时效等显式假设 |
| 语义版本 | 归因依赖的语义规则版本,修订时相关结论失效重算 |
| 归纳不变式 | `Inv ∧ T ⇒ Inv'` |
| k-induction / IC3 | 加强或自动发现归纳不变式的算法 |
| 谓词抽象 | 无限数值状态映射到有限布尔谓词 |
| extern-func / axiom | 外部函数签名及对其返回值的假设 |
| 直接执行 | 规格由运行时解释执行 |
| 盲区 | 操作领域类型但未追溯绑定的分情况处理点 |
| 结论校验器 | 检查报告引用、措辞、归因、数值、盲区、完整性、时态、语义版本 |
| opaque 块 | 未形式化语义片段 |
| DERIVED | 基于图谱和传播规则推出,完整性受图谱限制 |
| 模型新鲜度 | 规格变更与绑定代码变更的时间差、漂移告警处理时长 |

## 附录 E:各模型 XDef 一览

| 元模型 | 主要节点 | 唯一键 | 表达式上下文 |
|---|---|---|---|
| domain.xdef | types/constants/enums/adts/externs/entities | `name`、`id`、`variant name` | 实体字段、常量 |
| feature.xdef | feature/group/constraints | `name`、`id` | 特性布尔变量 |
| rule.xdef | formula/decision/property | `id`、`case variant`、`row id` | 参数、let、常量、extern |
| state.xdef | states/transitions(guard 合取项)/invariant/property | `name`、`id`、`and id` | `c`、`state`、`today`、事件参数 |
| flow.xdef | step/gateway/parallel/compensate/timeout/action | `id`、`name` | `cmd`、已加载变量、步骤输出 |
| contract.xdef | command/event/api | `name`、`id` | 命令字段、`c`、`c'`、`result` |
| spec.xdef | theorem | `id` | 量词变量 |
| scenario.xdef | scenario | `id` | given 变量 |
| bind.xdef | bind | `target` | — |
| change.xdef | intent/deltas(scope)/semantics/asserts | `id` | 特性变量、领域谓词 |

**统一约定**

- 所有带 `id` 的节点在模块内唯一,跨模块以 `module:id` 引用。
- 所有表达式属性类型为 `xlang-expr`,在 XDef 中声明求值上下文。
- 所有节点可带 `req` 属性。
- 所有节点允许 `x:override`;合并规则见 §4.2 冲突矩阵。
- 所有 Delta 必须声明 `scope` 和 `semanticsVersion`。
- 高频修改表达式结构化为可按键合并的节点。

## 附录 F:SMT 编码示例(R-PEN-01 完备性,含新增变体)

```lisp
(declare-datatypes () ((RepTag EqualInstallment EqualPrincipal InterestFirst Bullet Flexible)))
(declare-const repayment RepTag)
(declare-const monthsElapsed Int)
(declare-const f_Flexible Bool)
(declare-const f_Prepayment Bool)
(declare-const f_PrepaymentPenalty Bool)

; FM ∧ Bind(放松分析 MCS-1:已移除 CA-01)
(assert (= f_Flexible (= repayment Flexible)))
(assert (=> f_Flexible f_Prepayment))          ; CA-02
; ... 其余特性约束

(assert f_PrepaymentPenalty)
(assert (>= monthsElapsed 0))

(assert (not (or
  (and (or (= repayment EqualInstallment) (= repayment EqualPrincipal)) (< monthsElapsed 12))
  (and (or (= repayment EqualInstallment) (= repayment EqualPrincipal)) (>= monthsElapsed 12))
  (or (= repayment InterestFirst) (= repayment Bullet)))))
(check-sat)   ; sat → 反例 {repayment: Flexible, monthsElapsed: 0}
(get-model)
```

## 附录 G:历史 PR 回放方法

1. **样本选取**:已合入、涉及业务逻辑的 PR(排除纯重构、依赖升级),每期 ≥50 个。
2. **重建变更**:由 BA 或 AI 写变更包,不看 PR diff。
3. **真值集合**:PR 实际修改的业务方法;合入后 30 天内因同一需求追加修改的方法也计入。
4. **指标**:召回率、精确率、盲区命中率。
5. **对照组**:同样样本,用"SCIP + LLM 直接读代码"做基线,量化 DSL 与推理层的边际收益。
6. **漏报归因**:缺少绑定 / 索引器未覆盖 / 规格未建模 / 变更包不完整。
7. **公布**:按月更新,写入报告页脚与看板。

## 附录 H:结论 JSON 完整示例(X-5 节选)

```json
{
  "id": "X-5",
  "class": "C4",
  "layer": "Error",
  "level": "PROVED",
  "attribution": "NEW",
  "semanticsVersion": {"presentIff": "v2", "mergeRule": "v1"},
  "title": "schedule 在 repayment is Flexible 时未定义",
  "trigger": [{"element": "LoanContract.schedule.presentIff",
               "provenance": "CHG-2024-031/domain.delta.xml#L14"}],
  "victim": ["SM-LN-01/T2", "P-REPAY/s2", "action:allocate", "P-DISBURSE/s3", "R-REMIND-01"],
  "evidence": {
    "sites": [{
      "site": "P-REPAY/s2", "op": "read",
      "vc": "status ∈ {ACTIVE,OVERDUE} ∧ repayment = Flexible ⇒ def(schedule)",
      "counterexample": {"status": "ACTIVE", "repayment": "Flexible"},
      "solver": "z3-4.13", "timeMs": 12
    }],
    "assumptions": [],
    "scopeLeakRef": "X-0"
  },
  "variantCondition": "f_Flexible",
  "conditional": null,
  "codeSymbols": ["com.fin.loan.app.RepayAppService#repay"]
}
```

---

## 结语

本修订版的结构可以概括为四句话:

1. **载体统一**:XDef 元模型 + Delta 合并(含作用域、语义版本、可合并合取项)承载全部业务模型,一套工具链覆盖解析、校验、IDE、可视化、Excel、变更、定制与推演。
2. **语义可信**:精确有理数 + 显式舍入、单位量纲、`presentIff` 严格定义、定义性与穷尽性、字段生命周期扫描、可变性感知验证、差分归因、变体保持、放松分析、组合验证,使每条结论都有等级、证据、归因和假设;证明对象与执行对象一致,并由三端一致性测试保证。
3. **范围与假设显式**:Delta 必须声明作用域,超出作用域由 C13 自动报告;环境公理、公平性假设、语义版本都是证明的一等公民,纳入监控和失效标记。
4. **AI 受约束**:AI 负责草拟、解释、补全,建议必须回灌验证并附验证记录,采纳后联合验证;报告必须通过结论校验器 V1–V11;平台始终披露盲区、未覆盖性质和实测召回率,不做超出证据的承诺。

建议按 §13 从"绑定与影响面"切入,以计息子域的历史 PR 回放(含对照组)作为第一个可量化里程碑,再逐步引入规则证明、行为验证和 AI 工作台。