# xdef 参数/返回值定义形态盘点与规范化分析（含 xbiz `<source>` AST 解析可行性）

> 日期：2026-12-27
> 状态：已完结（analysis-only，未改动 entropy/erp 任何文件；本仓仅本文件与当日 log）
> 性质：调查分析（平台代码通道实证 + xdef 形态普查 + 规范化建议）；§3.5 为按后续目标追加的「统一参数模型与静态缺省值」细化设计
> 追加目标（§3.5 的设计约束）：**将 xdsl 体系源码分析中的类型处理完全补齐到一般程序函数的程度**——因此统一参数模型的基本设计与函数定义对齐，足以支撑 `<source>` 段的类型分析。
> 方法：entropy xdef 权威集逐文件 grep 普查 + 关键 Java 入口类实读；erp xbiz 按 committed HEAD（c889aab2f）与工作区双口径实测
> 路径别名：`$ENT` = `/Users/abc/app/nop-entropy-wt/nop-entropy-master`（只读）；`$ERP` = `/Volumes/data2/app/nop-app-erp`（只读）；`$KMS` = `/Volumes/data2/app/nop-app-kms`
> 普查面：`$ENT/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/` 实测 **117 个 .xdef**（排除 `_dump/_tmp/target` 后；委托口径"145"未复核，见 §6 缺口）

---

## 0. 结论速览

1. **`<source>` AST 解析平台侧通道存在且可直接复用**：xbiz 经 XDefModel 解析时 `<source>xpl</source>` 由 std domain `xpl` handler（`XplStdDomainHandlers`）编译为 `IEvalAction`；纯 AST 层入口是 `XLangASTParser.parseFromText(loc, text) → io.nop.xlang.ast.Program`（146 个 AST 节点类），编译管线内也有 `XLangCompileTool.parseFullExpr(loc, source) → Program`。**可行**，但属于字面量/结构解析之上的新能力，**超出 2026-12-27 WI4 裁决的"仅字面量级提取"条件，需 plan-first + 新裁决**（§1.4）。
2. xdef 体系里"参数定义/返回值定义"**不是一种写法，而是 6 类 ≥10 种形态**（§2 核心表）；erp xbiz 实际只用了其中 2 种（`<arg>` + `<return>`/schema），但 entropy xdef 权威集内部形态分化明显。
3. **建议规范化收敛为 3 种签名形态**（具名 `<arg>` 元素 + 具名 `<return>` 元素 + `xpl-fn:` 内嵌签名值节点），利用 xdef 向后兼容（可选属性/新 `xdef:ref`）分三阶段迁移（§3.1–3.4）。
4. **§3.5 细化裁定（追加目标驱动）**：取消 `<defaultExpr>`（表达式执行上下文难以确定；所有参数值在调用时由外部传入，不涉及上下文字面量求值）；`defaultValue` 恒为 `string` 字面量域，装载期按 `type` 归一为 `normalizedValue`（复合值解析为 `JObject`/`JArray` 并 `freeze(cascade=true)`）。抽取单一 `ArgModel`，其他 DSL 通过 **跨文件根 `xdef:ref="/nop/schema/arg.xdef"` 或同文件命名片段 ref** 继承（**跨文件 `#` 命名片段 ref 经实测不可用**，§3.5.4）；基本模型与一般程序函数定义对齐，足以支撑 `<source>` 段的类型分析。`normalizedValue` 由根模型 `INeedInit.init()`/`normalize()` 级联归一（§3.5.6）；rule 的 `computed` 输入与 output 兜底须迁至独立表达通道（§3.5.7）。

---

## 1. 问题一：xbiz `<source>` XPL 段的 AST 解析通道与可行性

### 1.1 xdef 侧：`<source>` 在 xbiz.xdef 中的声明与解析时编译

【实测】`$ENT/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/biz/xbiz.xdef:76`：`<source>xpl</source>`（action）；同款还出现在 loader(:96)、interceptor(:105)、observe(:114)。

【实测】`xpl` 是注册的 std domain：`$ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/xdef/domain/StdDomainRegistry.java:152-160` 注册了 `XPL_TYPE / XPL_PREDICATE_TYPE / XPL_TEXT_TYPE / XPL_XML_TYPE / XPL_HTML_TYPE / XPL_NODE_TYPE / XPL_SQL_TYPE / XPL_XJSON_TYPE / XPL_FN_TYPE / EVAL_CODE_TYPE` 共 10 个 xpl 系 handler。

【实测】解析通道：`XplStdDomainHandlers.XplType.parseXmlChild`（`$ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/xdef/domain/XplStdDomainHandlers.java:257-260`）把 `<source>` 的 XNode body 交给 `parseXplBody`（:96-115）→ `XLangCompileTool` 编译为 `ExprEvalAction`（即 `IEvalAction`）。消费侧证据：`$ENT/nop-service-framework/nop-biz/src/main/java/io/nop/biz/model/_gen/_BizActionModel.java:476` 生成 `IEvalAction getSource()`；`$ENT/nop-service-framework/nop-biz/src/main/java/io/nop/biz/impl/BizModelToGraphQLDefinition.java:140,155` 调 `actionModel.getSource()` / `loaderModel.getSource()` 执行。即**运行时模型不保留源文本，只保留编译产物**。

### 1.2 AST 入口类（平台已有、可直接复用）

【实测】两条 AST 通道均在 `$ENT/nop-kernel/nop-xlang`：

| 层次 | 入口 | 产物 | 锚点 |
| --- | --- | --- | --- |
| 纯文本 → AST（无需编译 scope/类型系统） | `XLangASTParser.parseFromText(SourceLocation, String)` / `parseFromResource` | `io.nop.xlang.ast.Program` | `XLangASTParser.java:11-27`（ANTLR：`XLangParseTreeParser` → `XLangASTBuildVisitor.visitProgram`） |
| 编译管线内 → AST | `XLangCompileTool.parseFullExpr(loc, source)` 返回 `Program`（先于 lowering） | `Program` / `Expression` | `XLangCompileTool.java:148-152`（`compileFullExpr` 同文件先 parse 后编译） |

【实测】AST 节点类全集在 `$ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/ast/`，共 **146 个类**，含做参数/返回值使用分析所需的关键节点：`CallExpression`、`Identifier`、`ReturnStatement`、`VariableDeclaration`、`VariableDeclarator`、`ArrowFunctionExpression`、`AssignmentExpression` 等（目录列举实测）。

【调查】XPL 模板层（非 script 层）另有 `XLang.parseXpl(resource) → XplModel`（`XLang.java:76-87`，基于 `XplModelParser`），XPL 标签树与 script AST 是两个层次；xbiz `<source>` 的常见内容 `<c:script><![CDATA[...]]></c:script>` 落在 script AST 层。此条未逐行实读 `XplModelParser`，标【调查】。

### 1.3 结合 sources 与 return/args 做使用分析——平台侧已有全部输入

- 【实测】参数表可静态取得：`BizActionArgModel`（xbiz.xdef:56-61，`name/type/mandatory/kind`）在模型解析后即为 `getArgs()` 列表（`_BizActionModel.java` 生成属性，实测存在）。
- 【实测】erp 工作区实测：44 个含 `<mutation>` 的 xbiz、220 条 action 声明，其中 **195 处 `<source>`**（多 action 共用/部分 action 无 source 为 Java 侧实现），HEAD 口径 `return inject(` 112 处——即 AST 分析可直接对照 `<arg>`（`id`、`svcCtx`）验证参数在 source 中的实际使用/未使用。
- AST 分析能回答：未使用参数（declared-but-unused）、`inject('X')` 委托目标（CallExpression+Identifier）、`return` 语句与 `<return>`/`<schema>` 声明的一致性。**不能**回答：Java processor 内部逻辑（AST 到 `inject(...)` 字面量即止）、跨文件类型推断（无编译 scope）。

### 1.4 与既有裁决的关系（必须显式定位）

- `$KMS/docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md:15`：WI4/E-4 裁决条件 1 明确"**仅字面量级提取（text/XML 层匹配五种模式），不求值 XPL 表达式、不解析 Java、不新增源码级解析器**"。
- `$KMS/docs/design/fsm-proof-toolchain.md:22`（§2 末段）："不在 KMS 内实现代码解析/索引"非目标约束 KMS 知识服务；DSL 模型轻量解析不受约束但"不得重建 nop-code 的代码图能力"。
- **定位**：`<source>` AST 解析（XLangASTParser 或等价实现）**是超出 WI4 字面量裁决的新能力**。在 entropy 平台侧做，是复用平台自身既有能力（§1.2），不属于"新建解析器"；**在 KMS 侧做（哪怕 JS 移植 XLang parser），即触碰裁决条件 1 的"不新增源码级解析器"与 fsm-proof-toolchain 非目标边界，属 plan-first / 需新裁决（双 agent 裁决先例） territory**。WI4 已落地的 string-bindings 数据面（`analyzed/erp-string-bindings/`，636 边，见 `$KMS/docs/logs/2026/12-27.md`）是 AST 分析的自然前置——它已给 220 action 建立了委托边，AST 层可增量验证/细化这些边而非推翻。

---

## 2. 问题二（核心）：xdef 中参数定义 / 返回值定义的全部形态

普查口径：`$ENT/.../nop/schema/`（117 .xdef，排除 `_dump/_tmp/target`）；erp 口径 = committed HEAD `git grep`（工作区双口径核对一致，见附录 A）。**P=参数定义形态，R=返回值定义形态。**

### 2.1 核心表

| # | 形态 | 类别 | 声明锚点（entropy xdef） | 示例 | 使用方 DSL | entropy xdef 内计数 | erp 计数（HEAD） |
| --- | --- | --- | --- | --- | --- | --- | --- |
| P1 | **具名 `<arg>` 子元素**（name/type/mandatory/kind） | 参数 | `biz/xbiz.xdef:56`、`lang/method.xdef:8`、`xlib.xdef:90`、`orm/sql-lib.xdef:67`、`orm/entity.xdef:125`、`wf/wf.xdef:24,136,283`、`schema/schema.xdef:106`、`schema/obj-schema.xdef:145` | `<arg name="!var-name" type="generic-type" mandatory="!boolean=false" kind="enum:...BizActionArgKind">` | xbiz、method、xlib(slot)、sql-lib、orm、wf、schema | `<arg` 11 处 | **384**（仅两种实例：`<arg name="id" type="String" mandatory="true"/>` 192 + `<arg name="svcCtx" kind="ServiceContext"/>` 192） |
| P2 | **具名 `<input>` 子元素** | 参数 | `task/task.xdef:53`、`rule.xdef:39`、`ai/prompt.xdef:16`、`ai/tool/tool-call.xdef:5` | `<input name="!var-name" displayName="string" defaultValue="any">` | task、rule、prompt、ai-tool | `<input` 4 处 | 0 |
| P3 | **签名属性式**：`returnType` + `argTypes` / 节点 `type` 属性 | 参数+返回 | `lang/method.xdef:4`、`task/task.xdef:30`、`orm/dialect.xdef:266,291` | `<method returnType="generic-type">`、`<template returnType="std-sql-type" argTypes="std-sql-type-list">` | method、task、orm-dialect | `returnType=` 4 处 | 0 |
| P4 | **类型化表达式/函数值节点**（签名内嵌 std domain 选项） | 参数（=函数入参）+返回类型 | 全 xdef 值位置，如 `orm/sql-lib.xdef:58`、`orm/entity.xdef` computeExpr | `xpl-fn:(row,fieldModel)=>any`、`t-expr`、`xpl`、`expr` | orm、xbiz(defaultExpr)、conf、wf、rule… | `xpl-fn:` **177**、`>xpl<`/`="xpl"` **157**、`t-expr` **38** | xbiz `<defaultExpr>` 0；source 内 script 见 §1.3 |
| P5 | **变量定义复用**：`xdef:ref` 变量形状 | 参数 | `rule.xdef:39,47`（`xdef:ref="schema/var-define.xdef"`；var-define 本体 `schema/var-define.xdef:1-6`） | `<input name="!var-name" xdef:ref="schema/var-define.xdef" computed="!boolean=false">` | rule | 2 处 ref | 0 |
| P6 | **IoC 构造/属性注入** | 参数 | `beans.xdef:127`（`<constructor-arg index="!int">`）、`beans.xdef:136`（`<property name>`） | `<constructor-arg index="!int" xdef:name="BeanConstructorArgModel">` | beans（ioc） | 2 处 | 103 个 beans.xml 真实文件（`$KMS/docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2，转引口径含字典侧注） |
| R1 | **具名 `<return>` 元素 + schema ref** | 返回 | `biz/xbiz.xdef:64-67`（BizReturnModel：`type="generic-type"` + `<schema xdef:ref="../schema/schema.xdef"/>`） | `<return><schema bizObjName="THIS_OBJ"/></return>` | xbiz | `<return` 4 处（含 loader ref :94） | **192**（100% 为 `<return><schema bizObjName="THIS_OBJ"/></return>` 单一写法；无一显式 `type=`） |
| R2 | **`<return>` 值节点式**（tag 返回值） | 返回 | `xlib.xdef:104` | `<return type="generic-type" stdDomain="var-name" xdef:bean-prop="tagReturn">` | xlib | 1 处 | xlib 3 个真实文件，`<return>` 未实测逐文件 |
| R3 | **`returnType` 属性**（无独立元素） | 返回 | 同 P3 各锚点 | `returnType="generic-type"` | method、task、orm-dialect | 4 处 | 0 |
| R4 | **子流程返回绑定** | 返回 | `wf/wf.xdef:290` | `<return var="!string" output="string" xdef:unique-attr="var">` | wf | 1 处 | 0（erp 无 task.xml/wf 编排启用，转引普查 §2） |
| R5 | **stream 类型属性变体** | 返回/输入 | `stream/stream.xdef:178,259` | `<outputType>generic-type</outputType>` / `<inputType>` | stream | 2 处 | 0 |
| R6 | **隐式返回**（无声明，XPL `return` 语句即返回值） | 返回 | 无 xdef 声明；xbiz.xdef 未强制 return 元素（`<return>` 在 action 内可缺省） | `<source>...return xxx;</source>` | xbiz 实际主流 | — | 220 action 中仅 192 有 `<return>` 声明；`git grep 'return '` 195 处 script 内 return |

### 2.2 形态分化的要点（【实测】观察）

1. **同为"函数参数"，五套元素名并存**：`<arg>`（xbiz/method/xlib/sql-lib/wf）、`<input>`（task/rule/prompt）、`<slot>`（xlib 模板参数，`xlib.xdef:82`，还有 slot 级 `<arg>`:90）、`<constructor-arg>`（ioc，位置式 index 而非名字）、`<var>`/var-define（rule 复用）。字段高度同构（name/type/mandatory/defaultValue/description），但 xdef 各写各的。
2. **返回值同样三分**：元素式（R1/R2/R4）、属性式（R3/R5）、隐式（R6）。R6 在 erp 是事实主流——192/220 声明了 return 且全部走 schema ref，剩余 28 个 action 返回值仅存在于 script `return` 语句中。
3. **erp 使用面高度收敛**：`<arg>` 仅 2 种字面实例、`<return>` 仅 1 种结构——规范化对 erp 现网几乎零迁移；分化主要在 entropy xdef 权威集与平台 DSL（task/rule/prompt/wf/xlib/beans）。
4. 【调查】委托口径称 145 个 xdef，本次实测 117（同一排除规则）；若 145 含 `_dump` 或测试 schema，需在复跑时统一口径（见 §6）。

---

## 3. 问题三：规范化建议

### 3.1 建议收敛的统一标记（目标形态闭集）

**参数定义 → 只保留 2 种：**

1. **具名 `<arg>` 元素**（统一字段：`name`(var-name) / `type`(generic-type) / `mandatory`(boolean) / `kind`(可选 enum) / `<description>` / `defaultValue`(string) / `<schema>`）。以 `xdef:ref` 指向单一 ArgModel（现有 `BizActionArgModel` 形状为基），task `<input>`、rule `<input>`、prompt `<input>`、slot `<arg>` 逐步改 ref 同一模型或保留元素名但 ref 统一模型（xdef 允许别名映射，`xdef:ref` 机制实测存在于 xbiz.xdef:92-94 的用法）。缺省值通道按 §3.5 收敛为 `defaultValue:string` + `normalizedValue`，废弃 `<defaultExpr>`。
2. **`xpl-fn:` 内嵌签名值节点**（保留，适用于纯表达式/回调场景，签名即选项 `:(a,b)=>type`，`XplStdDomainHandlers.XPL_FN_TYPE` 已注册）。它是**值节点（函数类型声明）**而非参数声明节点，与 §3.5 的函数定义对齐目标直接同构。

**返回值定义 → 只保留 2 种：**

1. **具名 `<return>` 元素**：统一 `type="generic-type"` + 可选 `<schema>` 子元素（R1 为基型）；废弃属性式 `returnType`（R3）与 stream 的 `inputType/outputType`（R5）为 deprecated 别名。
2. **隐式返回（R6）**：声明为合法但**推荐显式**；对隐式 case，规范建议在 xdef 层新增**可选** `<return>` 校验开关（如 action 属性 `requireExplicitReturn="boolean"`），由平台校验而非强制迁移。

**IoC 例外**：`<constructor-arg index>`（P6）保持不动——位置语义是 IoC 语义，不属于"声明式签名"收敛面。

### 3.2 收益

- **单一解析路径**：规范化后，任何工具（含未来的 `<source>` AST 分析）读 XDefModel 即得统一 args/return 形状表，无需为 6 类形态各写适配（§1.3 的参数对照分析可直接泛化到 task/rule/wf）。
- **校验增强可搭车**：`mandatory/type` 统一后，平台可用同一套 schema 校验（`schema/schema.xdef` ref）检查"声明的参数在 source AST 中是否被使用"（未用参数告警）、"`return` 语句类型与 `<return type>` 一致性"（需编译 scope，属增强项）。
- **知识摄取面收敛**：KMS 侧 ingest（actions.json 等）可从"每 DSL 一套抽取规则"收敛为"XDefModel 形状表驱动"。

### 3.3 兼容性风险

- 【实测】xdef 体系自带向后兼容机制：`xdef:ref` 复用（xbiz.xdef:92-94 mutation 直接 ref BizActionModel 定义）、`xdef:default-extends`（xbiz.xdef:7）、可选属性缺省值（`!boolean=false`）。**新增可选元素/属性不破坏旧 DSL 文件**。
- 风险 1：**改元素名**（如 `<input>`→`<arg>`）会破坏全部旧 task/rule/prompt 文件——**不建议**；只统一模型（xdef:ref）不改标签名。
- 风险 2：`_gen` Java 模型类再生成面：统一 ArgModel 会让多个 DSL 共享 bean 类，`xdef:bean-package` 与既有 `io.nop.task.model.TaskInputModel` 等类名漂移——需保留旧类做 typealias 或接受一次 _gen 重命名（影响 entropy，不影响 erp）。
- 风险 3：`graphql:type`、`kind` 等 DSL 特有扩展属性须保留为可选透传（xbiz.xdef:57,59 已是可选，实测）。
- erp 侧风险≈0：384 arg + 192 return 全部已符合目标形态（§2.2-3），且 erp 不自带 xdef（消费 entropy 权威集，`x:schema="/nop/schema/biz/xbiz.xdef"` 实测见 §2 样例文件头）。

### 3.4 迁移面估计

- entropy xdef 权威集需改动：约 **10–12 个 xdef 文件**（P1 各声明点 8 个文件 + R2/R3/R5 各 1–2 个），均为声明层；平台 Java 侧主要是 `_gen` 再生成 + 校验器增强（新增，可选）。
- erp：**0 个模型文件需改**（现网形态已收敛）；`_dump` 影子不迁移（惯例）。
- 分阶段路径：
  1. **Phase 1（盘点即本报告）**：形态闭集与计数入库（本文件 §2），作为变更基线。
  2. **Phase 2（试点：xbiz `<source>` AST 分析）**：仅在 entropy/平台侧或经新裁决的 KMS 离线工具（XLangASTParser 通道）上，对 220 erp action 做 args-unused / 委托一致性只读分析，产出 additive 派生面（比照 WI4 string-bindings 的 additive 边表先例）；**不进 packages/kms-search，保持 plan-first + 裁决**。
  3. **Phase 3（规范化落地）**：entropy xdef 声明层统一（xdef:ref + deprecated 别名），_gen 再生成 + 全量回归（erp 模型加载 smoke），最后回收 deprecated。

### 3.5 细化设计：统一 ArgModel + 静态缺省值 + 与函数定义对齐

> 本节按追加目标补写：**将 xdsl 体系源码分析中的类型处理完全补齐到一般程序函数的程度**。统一参数模型的基本设计因此与函数定义对齐，而不是各 DSL 形状的简单并集。本节结论优先于 §3.1–3.4 中关于缺省值通道的旧表述。

#### 3.5.1 目标与对齐基准（平台侧实测）

源码分析的目标不是"统计 XML 标签"，而是让 xdsl 的每个可执行体（xbiz action / source 段、task step、rule、prompt、wf step、sql item…）都能像一般程序函数那样做**参数类型绑定 → 体 AST 类型推断 → 返回值类型核对**。平台侧已有对齐所需的全部原语：

| 一般程序函数概念 | 平台既有对应 | 锚点 |
| --- | --- | --- |
| 形参表（name/type/arity） | `IFunctionType.getFuncArgNames()/getFuncArgTypes()`、`GenericFunctionTypeImpl`、`GenericTypeParser.parseFunctionTypeFromText` | `IFunctionType.java:15-18`；`GenericTypeParser.java:121-150` |
| 形参 AST 与类型 | `ParameterDeclaration`（name/type/initializer）+ `TypeInferenceProcessor.processParameterDeclaration`（形参入 scope、`context.setVariableType`） | `TypeInferenceProcessor.java:941-964` |
| 函数体与返回类型 | `TypeInferenceProcessor.inferFunctionType`（建子 scope、绑形参、推 body、定 `GenericFunctionTypeImpl`）、`functionArity` 区间登记 | `TypeInferenceProcessor.java:2033-2090` |
| 运行期函数签名 | `IFunctionModel`（`getFunctionType`/`getReturnType`/`isMacro`）、`IFunctionArgument`（`getType`/`isNullable`/`castArg`） | `IFunctionModel.java`、`IFunctionArgument.java` |
| 函数类型值节点 | `xpl-fn:(a,b)=>T` → `XplStdDomainHandlers.XplFnType.doCompileBody` → `IFunctionType` → `XLangCompileTool.compileEvalFunction` | `XplStdDomainHandlers.java:269-292`；`XLangCompileTool.java:324` |
| 参数-类型同步 | `BizActionArgModel.init()` / `BizReturnModel.init()`：`type` 与 `schema.getType()` 双向同步 | `BizActionArgModel.java:20-36`；`BizReturnModel.java:20-36` |

**推论**：统一 ArgModel 必须具备与 `ParameterDeclaration` / `IFunctionArgument` 等价的最小类型契约——`name`、`type`(`IGenericType`)、`schema`(`ISchema`，与 `type` 双向同步)、`mandatory`（对应 arity 下限）、`defaultValue`（对应静态缺省）。有了这个契约，xdsl 声明就能无损投影为 `ParameterDeclaration` 列表并喂入 `TypeInferenceProcessor`，从而让 `<source>` 段获得一般函数级的形参类型环境。这也正是取消 `defaultExpr` 的根本理由：**表达式缺省值要求确定其求值 scope/上下文（与形参入 scope 的时机、调用期 `IEvalScope` 耦合），而静态字面量缺省不需要上下文，可以被类型系统当作常量处理**。

#### 3.5.2 取消 `defaultExpr` 的实测依据与边界

【实测】`defaultExpr` 的声明面（xdef 权威集 117 文件内共 5 处 / 4 文件）：
- `biz/xbiz.xdef:60`（`BizActionArgModel`: `xpl`）
- `biz/state-machine.xdef:27`（`StateMachineVarModel`: `xpl`）
- `schema/var-define.xdef:5`（`ObjVarDefineModel`: `xpl`）
- `ai/prompt.xdef:21`（`PromptInputModel`: `xpl-fn:()=>any`）、`ai/prompt.xdef:48`（**输出解析失败兜底** `xpl-fn:(chatExchange)=>any`，注释"当不满足解析条件时，执行defaultExpr返回缺省值"——**不是参数缺省**，属解析策略，不并入本次统一、保持原样）

【实测】实例面：
- erp HEAD：`.xbiz/.xmeta/.task.xml/.rule.xml/.prompt.xml` 中 `<defaultExpr>` **0 处**（仅 `tools/check-state-machine-proofs.mjs:30` 内嵌 xdef 文本 1 处）。
- entropy HEAD（过滤 `_dump/_tmp/target/docs/test/_cases`）：真实 DSL 实例仅 **5 个 rule-selection 测试 rule 文件**（如 `nop-ai/nop-ai-gateway/src/test/resources/_vfs/nop/rule/rule-selection/computed/v1.rule.xml:22`，`<input name="secondAvailable" computed="true"><defaultExpr>health[1] == null ? false : health[1].available</defaultExpr>`）+ 1 个 `_cases` 快照（`TestNopRuleDefinitionBizModel/testDecisionMatrix/output/response.json5:11`）。

**必须诚实登记的真实语义冲突（不是 0 成本）**：`rule.xdef:39` 的 `<input xdef:ref="schema/var-define.xdef">` 定义了 `computed="true"` 计算输入，运行期由 `NormalizeInputExecutableRule.execute`（`nop-rule-core/.../NormalizeInputExecutableRule.java:45-68`）在**规则执行时以 `ruleRt` 为上下文**调用 `inputDefine.getDefaultExpr().invoke(ruleRt)`；`NormalizeOutputExecutableRule.getDefaultValue`（同目录:158-168）同理。也就是说 **rule 的 `defaultExpr` 是上下文相关计算，不是静态缺省**——取消它意味着 `computed` 输入 / output 兜底需改用独立表达通道（如 `<valueExpr>` / 专用 `<computeExpr>` 字段），而不是等价替换为 `defaultValue`。当前命中面为 5 个测试 rule + 1 个快照，无 erp 现网使用；在计划中须显式列出这条迁移，不得以"defaultExpr 0 使用"一笔带过。

#### 3.5.3 `defaultValue`：单一 `string` 字面量域 + `normalizedValue`

【实测】全 xdef 权威集含 19 处 `defaultValue=` 属性声明（其中 `any` 域 9、`string` 域 10），另有 `default=` 12 处（word-style 布尔 `default="!boolean=false"` 与 `xdef.xdef` 静态缺省语法，**语义无关**，不并入）、`defaultOwnerExpr/defaultActorExpr`（wf 缺省办理人表达式，**独立通道**，不并入）、`defaultChatOptions/defaultParams/defaultFont` 等配置对象（**无关**）。

统一后契约：

```
defaultValue : string 域字面量（唯一缺省名、唯一域、无表达式求值、无执行上下文）
normalizedValue : 装载期按参数 type 一次性归一，随后共享
  ├─ 标量 type → 既有类型转换器（与 XplLibTagCompiler.buildArgExpr:556 同款机制）
  │               → IActionInputModel.getType().getStdDataType().convert(...)
  │                 （TaskImpl.checkInputs:353-358 已实现同形转换）
  └─ map/list type → JSON 文本解析为 JObject / JArray
                     （BuildJObjectJsonHandler:21,32 实证 JsonParser 直接产出 JObject/JArray）
                     → freeze(cascade=true)（JObject.java:88 / JArray.java:93）
                     → 写操作抛 ERR_JSON_MAP_IS_READONLY；消费方需可变副本时调 deepClone()
```

- **运行时类型按 arg.type 处理**：`defaultValue` 保持 `string` 域只解决"配置形态统一"，不要求类型写在默认值上；`type`（或 `schema.getType()`，两者在 `BizActionArgModel.init()` 已双向同步）才是归一依据。这与 `IActionInputModel` 的接口现状一致（`getDefaultValue():Object` + `getType():IGenericType`；task 侧 `TaskImpl.checkInputs` 已按 `input.getType().getStdDataType().convert` 转型）。
- **静态值的关键约束**：不得中途经由裸 `Map/ArrayList` 再包装，否则 `freeze(cascade=true)` 无法覆盖非 `IFreezable` 节点；归一实现必须直接消费 `JsonParser` 产出的 `JObject/JArray`。
- **2 个残留注意事项**：① JSON-in-XML 属性需转义，复杂结构可允许 `<defaultValue>` 元素体承载多行文本；② `defaultValue` 与 `xdef` 静态缺省 `!type=默认值` 的优先级须在统一模型注释里钉死（属性级静态缺省是 xdef 层第一通道）。
- **xlib `$scope` 案例的最终归类**：`biz.xlib:14,49` 的 `<attr name="obj" defaultValue="$scope" runtime="true" optional="true"/>` 按 `XplLibTagCompiler.buildArgExpr:555-556` 就是**字面量字符串 `"$scope"`**；宏标签 `Validator` 在 `<source>` 生成代码中写 `if(obj == '$scope') obj = $scope;`（`docs/dev-guide/xlang/meta-programming.md:204`）是**应用层拿该字面量当标记值使用**，不是平台哨兵协议或特殊语义。统一模型不需登记任何"哨兵变体"。`RunValidator`（非宏，`biz.xlib:49`）未做此替换且全库 0 调用点，仅作观察项登记。

#### 3.5.4 统一 ArgModel 的 `xdef:ref` 继承路径（实测修正：仅两条合法路径）

**先纠正一处先前误判**：`XDefHelper.buildFullRefPath`（`XDefHelper.java:21-29`）虽对含 `#` 的引用原样返回，但 `XDefRefResolver.loadRefNode`（`XDefRefResolver.java:96-112`）对 `XDefHelper.getLocalRef(refPath) != null` **直接抛 `ERR_XDEF_UNKNOWN_DEFINITION_REF`**；`refCache`（`RefResolver.java:88-92`）只预填**当前 xdef 文件**的 `xdef:name` 片段。因此 **`/nop/schema/arg.xdef#ArgModel` 这类跨文件命名片段引用在 `XDefinitionParser` 现行实现下不可用**——`test.xdef.resolved.xml:70` / `filter.xdef.unresolved.xml` 等含 `#` 的 14 处均是 unresolved/xmeta 层测试夹具，不是真实 xdef 声明先例；权威集 117 个 xdef 中跨文件 `#` 引用数为 **0**。此前"14 处先例"的论断撤回。

实测可行的两条继承路径：

1. **同文件命名片段 ref**：如 `batch.xdef:54` `<xdef:define xdef:name="BatchListenersModel">` + :152 `xdef:ref="BatchListenersModel"` → `_gen` 产出 `_BatchProcessorModel extends io.nop.batch.dsl.model.BatchListenersModel`（实测）；`beans.xdef:15` `BeanPropValue` + :129 `xdef:ref="BeanPropValue"` → `_BeanConstructorArgModel extends BeanPropValue`（实测）。`mergeDefNode`（`XDefRefResolver.java:143-205`）按"缺省继承、局部覆盖"合并属性与子节点。
2. **跨文件根 ref**：如 `excel/font.xdef:2` `xdef:ref="../office/font.xdef"` → `_gen` 产出 `_ExcelFont extends io.nop.office.model.OfficeFont`（实测）；`record/record-file.xdef:13` → `_RecordFileMeta extends RecordDefinitions`（实测）。`XDefMergeLoader.processXDefRef`（`XDefMergeLoader.java:150-215`）仅处理以 `.xdef` 结尾的引用并转成同文件 define 名。

**据此的落地形态**：统一基础 ArgModel 应建成**独立 xdef 文件 `/nop/schema/arg.xdef`，以其根定义作为被继承目标**，DSL 以 `xdef:ref="/nop/schema/arg.xdef"`（跨文件根 ref，路径 2）继承；若需在同一文件内定义多个派生变体，再用路径 1 的同文件命名片段 ref。各 DSL 保留自身元素名（`<arg>` / `<input>` / `<attr>` / …），只在声明层 `xdef:ref` 并追加扩展位——**不改实例文件标签名**。注意 `XDefRefResolver.loadRefNode` 的目标 `xdefBeanClass` 由 `XDefinitionParser.parseNode:335-392` 从 `xdef:bean-class` 或 `xdef:bean-package`+`xdef:name` 推导，故基础 xdef 必须显式给出 `xdef:bean-package` 与 `xdef:name`（如 `ArgModel`），才能生成可供各 DSL 继承的 Java 基类。

**扩展位归属原则**（避免"把所有字段堆在一起"）：基础 ArgModel 只收与函数形参同构的通用字段（`name`、`type`、`schema`、`mandatory`、`defaultValue`、`displayName`、`description`）；`kind`、`graphql:type`、`role`、`persist`、`secret`、`implicit`、`stdDomain`、`deprecated`、`slotType` 等作为**各 DSL 派生层扩展位**，不进基础模型或仅以可选透传登记。IoC `<constructor-arg index>`（位置语义）仍是永久例外，不纳入统一模型。

#### 3.5.5 对 `<source>` 类型分析的直接作用

统一后，源码分析器可按单一路径把任意 xdsl 可执行体投影为"函数签名"：`ArgModel` 列表 → `ParameterDeclaration` 列表（`XLangASTBuilder.paramDecl` 模式，类型由 `type/schema` 得 `IGenericType`）→ `TypeInferenceState.setVariableType` 注入形参类型 → 对 `<source>` 段跑 `TypeInferenceProcessor` → 得到与一般程序函数同级的参数使用/返回值类型核对能力。补齐的正是当前 §1.3 中"无编译 scope、不能做跨文件类型推断"那一层缺口；且该能力落在 entropy 平台侧时属复用既有编译基础设施，在 KMS 侧仍需按 §1.4 另行裁决。

#### 3.5.6 装载期 `normalizedValue` 的挂载点实测

【实测】`DslModelParser.parseFromNode`（`DslModelParser.java:133-134`）**只对根模型调用 `INeedInit.init()`**：
```java
if (!disableInit && model instanceof INeedInit)
    ((INeedInit) model).init();
```
`DslBeanModelParser` 对子对象**不调用** `INeedInit` / `normalize`。因此 `normalizedValue` 的归一不能指望在每个 arg 子类上挂 `init()` 自动触发，必须由**根模型显式级联**，与现有先例一致：

| 根模型 | 级联方式（实测锚点） | 对统一 `normalizedValue` 的含义 |
| --- | --- | --- |
| `BizActionModel.init()` | 遍历 `getArgs()` 逐条 `argModel.init()`、`getReturn().init()`（`BizActionModel.java:27-33`） | `BizActionArgModel.init()`（`BizActionArgModel.java:23-36`）现为 `type ↔ schema.getType()` 同步，可直接追加 `normalizedValue` 归一；`BizLoaderModel` 亦含 `BizActionArgModel`（`_BizLoaderModel.java:111`），需确认其 init 级联（当前无，须补） |
| `TaskStepModel.normalize()` | `getInputs().forEach(TaskInputModel::normalize)`（`TaskStepModel.java:69`）；`ChooseTaskStepModel:26` 调 `super.normalize()` | `TaskInputModel.normalize()` 现为空实现（:20），是天然挂载点；`TaskExecutableModel.getInputsAsArgModels():27-38` 已把 input 投影为 `List<? extends IFunctionArgument>`，与 §3.5.1 的函数对齐目标直接吻合 |
| `SqlLibModel.init()` | 遍历 `getSqls()` 设置 back-ref（`SqlLibModel.java:28-32`） | 可扩展为遍历每个 `SqlItemModel.getArgs()` 归一；当前 `SqlItemArgModel` 无 init 钩子 |
| `BizModel` / `OrmEntityModel` / `OrmModel` / `RuleModel` / `TaskFlowModel` / `XplTagLib` | 均 `implements INeedInit`（根级） | 均为候选级联点，实际挂载需在 plan 中逐一落实 |

其余 arg 类（`ObjPropArgModel`、`OrmComputeArgModel`、`XplTagSlotArg`、`RuleInputDefineModel`、`PromptInputModel`）**当前均无 init/normalize 钩子**。统一基类若提供 `normalizedValue` 归一方法，根模型侧须逐一补级联调用；这是本次改动的**主要工程工作量所在**，不是改几个 xdef 声明即可完成。

#### 3.5.7 rule `computed` 输入与 output 兜底的迁移通道

【实测】`rule.xdef:39-40` `<input xdef:ref="schema/var-define.xdef" computed="!boolean=false">` 从 `var-define.xdef` 继承 `<defaultExpr>xpl</defaultExpr>`；`NormalizeInputExecutableRule.execute`（`NormalizeInputExecutableRule.java:45-70`）按两分支消费：
- `computed="true"`：**无条件**执行 `defaultExpr.invoke(ruleRt)`（忽略外部传入值），并在写入 scope 后按 `inputDefine.getType()` 转型（`BeanTool.castBeanToType`）；
- `computed="false"` 且外部值为 null：才把 `defaultExpr` 当"缺省值"求值；`mandatory` 检查在转型之前。

`NormalizeOutputExecutableRule.getDefaultValue`（同目录:158-168）亦在 `ruleRt` 上下文调用 `output.getDefaultExpr()`。

**结论**：取消 `defaultExpr` 时，计算型输入/out 兜底**必须迁到独立表达通道**而非 `defaultValue`：
- `rule.xdef` 的 `<input>` 增加可选 `<computeExpr>xpl</computeExpr>`（仅在 `computed="true"` 时生效，语义 = 当前 `computed` 分支）、`<output>` 增加可选 `<fallbackExpr>xpl</fallbackExpr>`（语义 = 当前 output 兜底）；或统一命名为 `<valueExpr>`（注意 `rule.xdef:58` 已有 `<cell><output><valueExpr>xpl</valueExpr>`，语义不同，复用易混淆，**建议独立命名**）。
- 5 个 rule-selection 测试 rule（`computed/v1.rule.xml:22` 等）+ 1 个 `_cases` 快照须同步迁移；迁移后在 `NormalizeInputExecutableRule` 上跑回归确认 `health[1] == null ? false : health[1].available` 等表达式结果不变。
- 静态 `defaultValue`（`computed="false"` 分支）则按 §3.5.3 走 `normalizedValue`，语义完全覆盖原字面量缺省。

---

## 4. 与既有文档的衔接

- WI4/E-4 字面量裁决：`$KMS/docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`（裁决一条件 1）；roadmap 登记 `$KMS/docs/roadmaps/erp-change-impact-roadmap.md:22`。本报告 §1.4 显式把 AST 解析定位为其**外延新裁决面**。
- 非目标 scope：`$KMS/docs/design/fsm-proof-toolchain.md:22`。
- 委托引用的 `docs/analysis/2026-12-26-2350-...audit.md`（M5/M6/E-4 普查审计）在 `$KMS` 下**未找到该精确文件名**（find 实测，见附录 A）；M5/M7/E-4 相关表述实际散布于 roadmap、plan（`docs/plans/erp-change-impact/2026-12-27-1000-wi4-string-bindings-plan.md`）与 `docs/logs/2026/12-27.md`。本报告以实际存在文件为准（诚实缺口见 §6）。
- WI4 落地事实（string-bindings 636 边、三级解析裁定、220 条手写动作口径）转引自 `$KMS/docs/logs/2026/12-27.md`（当日 WI4 条目），未逐条复跑工具。

## 5. 复跑与稳定性说明

- erp 计数以 committed HEAD（c889aab2f, 2026-12-26 08:07 +0800）为准；工作区 126 处未提交改动，本次实测 xbiz 相关计数 HEAD 与"去 `_dump`/`target` 后的工作区"一致（220/384/192/195，Δ0），说明未提交改动未触及 xbiz 计数面。
- 漂移修正（对既有普查）：`$KMS/docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2 的"biz actions **1376** mutation/query 声明"含 `_dump` 影子与 `target/classes` 重复；HEAD 真实口径为 **220 条 mutation 声明 / 44 个文件**（无 query/action/loader 元素；CRUD 继承自 `_<E>.xbiz` 基类与 codegen）。该口径与 WI4 log"220 条手写动作"一致。

## 6. 诚实缺口（未测量/未验证）

1. entropy xdef 数量口径（117 vs 委托称 145）未追溯差异来源（可能含 ai/、xui/ 子目录外的测试 schema 或 `_dump`）。
2. erp xlib（3 个真实文件）内 `<return>`/slot 用法未逐文件实测；erp beans.xml 内 constructor-arg 实例数未实测。
3. `XplModelParser` / XPL 标签树层与 script AST 层的精确边界（§1.2【调查】条）未逐行实读。
4. 统一 ArgModel 后 `_gen` 再生成的具体破坏面（哪些 Java 代码引用 TaskInputModel 等）未做引用普查。
5. xdef-to-xdef / XDefModel 的 `xdef:ref`：已实读 `XDefinitionParser` / `XDefRefResolver` / `RefResolver` / `XDefMergeLoader` 并据以纠正 §3.5.4；`_gen` 生成器源码（xlsx/xgen 驱动）未定位，Java 继承结论来自 `_ExcelFont`/`_RecordFileMeta`/`_BatchProcessorModel`/`_BeanConstructorArgModel` 四个已生成类实证，而非生成器代码实证。
6. entropy 侧全仓（非 schema 目录）`<arg>`/`<input>` 实例级使用数（.xbiz/.task/.rule 等真实模型文件）未普查——仅 erp xbiz 有实测。
7. 所有【调查】标注条目：来自本子任务阅读但未运行验证的代码路径。
8. §3.5 三项实现级风险已实测收口（§3.5.4 继承路径纠正为跨文件根 ref / 同文件命名片段 ref；§3.5.6 装载期 `INeedInit` 根级调用与级联挂载点清单；§3.5.7 rule `computed` 迁移通道）；仍未运行验证的是：新增 `/nop/schema/arg.xdef` 后的 `_gen` 再生成实跑、各根模型补级联后的全量回归、以及 5 个 rule-selection 测试规则迁移后的表达式回归——属 plan-first 执行期验收，不在 analysis-only 范围。
9. §3.5.2 的 `defaultExpr` 实例计数仅覆盖 xdef 权威集与 erp HEAD + entropy 过滤后真实 DSL 文件；未逐行核对 `state-machine.xdef`/`var-define.xdef` 的全部实例化模型文件（其 `<defaultExpr>` 使用数未专项普查）。

## 附录 A：实测命令清单

```bash
# —— entropy 普查（$ENT = /Users/abc/app/nop-entropy-wt/nop-entropy-master）——
find $ENT/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema -name '*.xdef' \
  -not -path '*_dump*' -not -path '*_tmp*' -not -path '*target*' | wc -l          # = 117
cat $ENT/.../schema/biz/xbiz.xdef                                                  # P1/R1 声明
cd $ENT/.../schema && for p in '<arg ' '<return ' '<input ' '<output ' 'returnType=' \
  '>xpl<|="xpl"' 'xpl-fn:' 't-expr'; do grep -rE "$p" --include='*.xdef' . | wc -l; done
ls $ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/ast/ | wc -l               # = 146 AST 类
# —— 平台通道实读 ——
sed -n '1,80p' $ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/parse/XLangASTParser.java
grep -n 'parseFullExpr' $ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/api/XLangCompileTool.java   # :148
sed -n '1,120p;220,262p' $ENT/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/xdef/domain/XplStdDomainHandlers.java
grep -n 'XplStdDomainHandlers' $ENT/.../xdef/domain/StdDomainRegistry.java         # :152-160
grep -rn 'getSource()' $ENT/nop-service-framework/nop-biz/src/main/java/io/nop/biz/impl/BizModelToGraphQLDefinition.java  # :140,155
# —— erp 双口径计数（$ERP = /Volumes/data2/app/nop-app-erp，HEAD=c889aab2f）——
cd $ERP && git rev-parse --short HEAD
for p in '<mutation' '<query' '<arg ' '<return' '<source>'; do
  echo "$p HEAD: $(git grep -h --fixed-strings "$p" -- '*.xbiz' | wc -l)"; done
# 工作区去影子口径（find 文件集过滤 _dump/target 后 xargs grep，与 HEAD 一致）
grep -rlE '<(mutation|query|action|loader) name=' --include='*.xbiz' . \
  | grep -v _dump | grep -v '/target/' > /tmp/xbf.txt; wc -l /tmp/xbf.txt          # 44 文件
git grep -h 'return inject(' -- '*.xbiz' | wc -l                                   # = 112
git status --porcelain | wc -l                                                     # = 126（未提交改动数）
# —— kms 先例与裁决定位 ——
grep -n '仅字面量级' docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md   # :15
sed -n '22p' docs/design/fsm-proof-toolchain.md
find docs -name '*audit*.md' -path '*analysis*'   # 2026-12-26-2350 文件名未命中
# —— §3.5 补充实测（default 族 / 类型分析原语 / xdef:ref 继承）——
grep -rho 'defaultValue=' $ENT/.../schema --include='*.xdef' | sort | uniq -c   # any=9, string=10
grep -rn '<defaultExpr>' $ENT/.../schema --include='*.xdef' | wc -l              # = 5 (4 files)
git -C $ERP grep -l '<defaultExpr>' HEAD -- '*.xbiz' '*.xmeta' '*.task.xml' '*.rule.xml' '*.prompt.xml' | wc -l  # = 0
git -C $H grep -l '<defaultExpr>' HEAD -- '*.rule.xml' '*.xrule' | wc -l         # = 5 (test rules)
grep -n 'processParameterDeclaration\|inferFunctionType' $ENT/.../compile/TypeInferenceProcessor.java  # :941 / :2033
grep -n 'buildFullRefPath\|getLocalRef' $ENT/.../xdef/impl/XDefHelper.java       # :21 / :31
grep -n 'loadRefNode\|mergeDefNode' $ENT/.../xdef/impl/XDefRefResolver.java      # :96 / :143
grep -n 'freeze(boolean cascade)' $ENT/.../core/lang/json/JObject.java $ENT/.../JArray.java  # :88 / :93
grep -n 'checkInputs\|getDefaultValue()' $ENT/.../task/impl/TaskImpl.java        # :353
# —— §3.5.4/6/7 继承与挂载点实测 ——
grep -rn 'xdef:ref="[^"]*#' $ENT/.../schema --include='*.xdef' | grep -v '!#' | wc -l  # = 0（跨文件 # 引用不存在）
grep -n 'getLocalRef\|loadRefNode' $ENT/.../xdef/impl/XDefRefResolver.java        # :97 throws ERR_XDEF_UNKNOWN_DEFINITION_REF
grep -n 'implements.*INeedInit' $ENT/.../DslModelParser.java                      # :133-134 仅根模型调用 init()
grep -n 'public void init()\|public void normalize()' $ENT/.../BizActionModel.java $ENT/.../TaskStepModel.java  # :27 / :69
sed -n '45,70p' $ENT/.../NormalizeInputExecutableRule.java                        # computed / defaultExpr 两分支
grep -n 'generate from\|public abstract class' $ENT/.../_gen/_ExcelFont.java $ENT/.../_gen/_BatchProcessorModel.java  # 继承实证
```
