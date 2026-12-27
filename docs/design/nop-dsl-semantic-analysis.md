# Nop DSL 概念体系驱动的完备语义分析设计

## 定位

本文定义 KMS 对 Nop 平台 DSL 做完备语义分析的**架构基准**：以 Nop 的 xdef 元模型与 DSL 概念体系为中心，先建立统一语义视图，再在其上挂接独立于具体 DSL 结构的分析引擎。分析对象是真实的 `.xdef` 与真实 DSL 实例（`orm.xml`、`xmeta`、`xbiz`、`view.xml`、`page.yaml`/`.flux.yaml`/`*.page.json`、`fsm.xml`、`dict.yaml`、`i18n.yaml`、`action-auth.xml`、`beans.xml`、`_delta`、`xlib`、`batch.xml`、`xpt.xml`），不是在自造 JSON 上做旁路推理。

`docs/design/business-semantic-core.md` 的受限语义核是本设计的**可选判定能力之一**（封闭有限域求解、四值 verdict、witness 重放、MUS、变更六态），既不是分析中心，也不是 DSL 必须迁入的格式；其 10 类约束与 `semantic-input-v1` 保留为引擎的一种输入形态，随时可被更贴合 DSL 语义的原语判定替代。

实现位置：KMS 离线工具（`tools/`）；只读输入面 `analyzed/`（仅经既有 pipeline 工具写）；新增离线工具输出面 `tools/data/dsl-semantic-view/` 与 `_tmp/`（确定性、无时钟戳、pipeline 测试随 WI 交付）。`packages/kms-search` 不改、不解析 XDSL 源码；ERP 与 entropy checkout 只读。

## 1. 架构分层（中心是 DSL 概念，不是某种输入格式）

```
第 4 层  判定与报告层     四值 verdict / 缺陷 finding / 证书 / 覆盖分母 / 变更影响 / 溯源与重放
                ↑
第 3 层  分析引擎层       DSL-agnostic：按语义原语工作，逐一登记原语→判定器
                ↑
第 2 层  语义原语层       统一事实模型（8 组原语，见 §3）——与具体 DSL 形态解耦
                ↑
第 1 层  xdef 驱动的语义视图层   真实 xdef + 真实实例 + x:extends/x:override/delta 合并 + 类型/域/来源
                ↑
第 0 层  真实 Nop 语料      /nop/schema/*.xdef、erp 的 _vfs/** 与 runtime capture
```

**关键约束**：第 3 层引擎只见第 2 层原语，不见 `.view.xml` 或 `.flux.yaml` 的标签名；新增一种 DSL 或新一个版本，只改第 1 层的 `xdef → 原语` 绑定，不改引擎。第 1 层以真实 xdef 为唯一元模型权威，KMS JS 直接解析 XML/xdef，不要求 Java 侧先做移植或改 `xdef:check-require`。

## 2. 第 1 层：xdef 驱动的语义视图

### 2.1 输入与加载（诚实基线）

- **现状基线**：`tools/xml-loose.mjs` 提供对齐 `XNodeParser` loose 行为的 XML 宽松解析；`tools/xdsl-loader.mjs` 明确标注为「xdef 实用子集」（:2），仅支持 11 个 `TYPE_SPECS`（:29-32）、`xdef:define`/`xdef:ref` 子集与单 xdef+单 XML 加载，`IGNORED_ATTR_PREFIX = ['x:', 'xmlns', 'xdef:']`（:27）**忽略全部 `x:*` 属性**，无合并逻辑、无 std domain 注册表、无 `xdef:default-extends`。因此下文第 1 层能力是**新建 xtend 引擎**，不是对现有 loader 的小扩展。
- **权威元模型**：entropy `/nop/kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/` 117 个 `.xdef`（实测命令见 `docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` 附录 A）；解析 `xdef:name`/`xdef:ref`/`xdef:default-extends`/`xdef:base`/`xdef:check-ns`/`xdef:prop-ns`/`xdef:allow-unknown-std-domain`/`xdef:transform`/`xdef:parser-class`/`xdef:order-attr`/`xdef:bean-*` 与 std domain 声明，构造 XDefNode/XDefinition 元模型。
- **xtend 合并引擎（独立子层）**：按 `xdsl.xdef:20-35` 的精确合并链（`x:extends` 列表 + `x:gen-extends` + `x:post-extends`，顺序 `F extends E extends currentNode extends D extends C extends B extends A`）实现 `x:override` 封闭枚举（`MERGE`/`REPLACE`/`REMOVE`/`APPEND`/`PREPEND`/`MERGE_REPLACE`/`MERGE_SUPER`/`BOUNDED_MERGE`）、`x:key-attr`/`x:id`/`x:before`/`x:after`/`x:abstract`/`x:final`/`x:virtual`/`x:prototype`/`x:prototype-override`/`x:default-override`（`xdsl.xdef:57-73`）、`_delta/<layer>` 层叠与 `x:validated`/`x:dump` 预合并快速通道。**`x:inherit` 实测为 xdsl.xdef 注释-only 概念（:57），不在 DslNode 声明属性集（:62-67）内，引擎不实现；输入携带 `x:inherit` 属性时 fail-loud，不静默忽略**。无逐节点 xdef 元数据（WI3 交付）时子节点合并键按 `x:id`/父节点 `x:key-attr`/原型引用值解析，其余按标签名配对，该解析层级标 `heuristic`。**边界声明**：`x:gen-extends`/`x:post-extends`/`x:post-parse`/`x:config` 是 XPL 节点（如 `<flux-web:GenPage>`），静态 XML 合并无法求其有效父节点；未实现的操作符与 XPL 生成节点必须在 P8 标 `UNMODELED`/`unprovable` 与分母，禁止静默忽略。
- **多表示视图**：runtime `*.page.json`（`/r/PageProvider__getPage`）、`.flux.yaml`/`.page.yaml` 与 `view.xml` 归入同一实体的多表示，按平台优先级确定生效表示并保留其余表示作对照。
- **溯源不变式**：每个视图节点携带 `SubjectId`（§3.0）与 `file:line`/layer 链；判定可回溯到权威源文件。

### 2.2 与平台 xdef 机制的关系与能力边界

- `xdef:check-require.condition` 声明为 `expr`（`xdef.xdef:158-159` → `IEvalAction` → `XDefConstraintValidator.checkRequires` 执行 XPL），`xdef:check-ref` 实例校验期未实现（`:76-81` fail-loud）。JS 侧按 xdef **描述式元数据**实现结构、属性、引用、类型、域的**描述性子集校验**，不声称等价替代 XPL 条件求值或自定义 Java transformer/parser。
- **JS-only 能力边界（诚实）**：JS 覆盖结构/声明/字面量/类型域/合并可静态求值的原语事实；XPL 求值的 `<source>`/生成宏/条件校验、Java 自定义 transformer、运行期授权落地，标 `unprovable` 或 `approx`，除非 WI10 的 Java 侧事实导出启用。Java `@BizAction`/`*StateMachine.java` 消费的是 codegraph 事实，不是「纯 JS 无 Java」。
- **差分对账优先级**：JS 与 Java 独立实现同一规则时，MC-01..09 与 `tools/fsm-lib/semantics.mjs` 为既定权威；JS 新判定作为扩展报告，差分分歧登记为 issue，不静默覆盖权威结果。

## 3. 第 2 层：语义原语（DSL-agnostic 的完备事实模型）

### 3.0 规范连接键契约（所有原语共用）

1. **P1 独占身份与溯源所有权**：唯一主键为 `SubjectId`；溯源字段 `origin`（`_gen` / 手写 / delta / codegen）、`layer`（VFS 层链）、`file:line` **只在 P1 定义一次**，P2–P8 通过 `subject` 外键引用，不重复携带来源字段。
2. **SubjectId 封闭形态**：`vfs:<path>`（资源）、`entity:<FQCN>.field:<name>`（字段）、`entity:<FQCN>.action:<name>`（动作）、`entity:<FQCN>.state:<name>`（状态）、`entity:<FQCN>.relation:<name>`（关系）、`param:<actionId>.<name>`（参数）、`i18n:<key>`、`config:<key>`、`dict:<key>`、`bean:<id>`、`xlib:<tag>`、`state-machine:<id>`。禁止把文件作用域与实体作用域混用为裸字符串，禁止 §4 绑定自造形态；新增形态须先改本契约。
3. **外键规则**：P2/P5/P6/P7 的 `subject`、P3 的 `from` 及当 `to` 指向声明时的 `to`、P4 的 `source`/`derived` 均为 `SubjectId`；P1 `typeRef`、P6 `stateDomain`、P7 `surface` 声明为 `SubjectId | 原始类型名`（原始类型名属 P2 `Type` 封闭集，不构成第二套无类型键系统）；P8 的 `surface/checkId` 为引擎注册坐标，独立于 `SubjectId`。
4. **作用域与唯一性**：`(SubjectId, layer)` 唯一；合并后的生效视图按 `SubjectId` 唯一。P3 `to` 可为字面量（非 `SubjectId`），此时标 `targetKind='literal'` 并附声明域 `SubjectId`。
5. **版本/时间维度**：P4 `Derives` 同时承载 `revisionRef`（源提交/快照 ID），变更 diff 与时间轴判定由 P4 + P1 连接，不新增原语。

引擎只消费以下 8 组原语。每组原语定义**事实形态**、**标准连接键**、**判定问题范畴**；所有具体 DSL 词法与平台专有属性只出现在第 4 节绑定表，不进入原语定义。

| 组 | 原语 | 事实形态（仅 SubjectId 外键与泛型值） | 能回答的问题范畴 |
|---|---|---|---|
| **P1 声明与存在** | `Entity`、`Field`、`Param`、`Return`、`Resource`、`Action` | `(subject:SubjectId, declaredIn:SubjectId, typeRef, origin, layer, file:line)` | 什么被声明、在哪声明、由谁生成、是否被覆盖/删除、跨层声明是否一致 |
| **P2 类型与值域** | `Type`、`Domain`、`Default`、`Precision`、`Mandatory` | `(subject:SubjectId, type, allowedLit[], defaultLit, precision, scale, mandatory, unit)` | 值域/默认值/精度/必填在各层是否相容；字面量是否在声明域内；类型是否可序/可比较；seed/CSV 字面量是否入域 |
| **P3 引用与解析** | `Ref`、`Binding`、`Alias`、`Target` | `(from:SubjectId, via:RefKind, to:SubjectId\|lit, targetKind, resolutionTier, epistemic)`；`RefKind` ∈ `literal / name / typed / selector / inheritance` | 某引用指向谁、是否悬空、是否多义、是否经覆盖改写、measured 与 heuristic 边界 |
| **P4 传播与派生** | `Derives`、`Overrides`、`Shadows`、`Propagates` | `(source:SubjectId, derived:SubjectId, mechanism, overwritePolicy:enum, humanOwned, revisionRef)`；`overwritePolicy` 为封闭枚举，具体平台值在绑定表映射 | 权威源→派生件是否齐备/陈旧；`_gen` 字段是否在生效表单存活；影子实体列差集；跨版本 diff |
| **P5 使用与消费** | `Use`、`Read`、`Write`、`Guard`、`Exposes` | `(subject:SubjectId, consumer:SubjectId, channelKind ∈ {read,write,guard,expose,invoke}, context, approx)` | 字段/参数/动作被谁读/写/守卫/暴露/调用、是否业务活跃；**扫描通道全集与否定门属 E3 实现策略，非原语定义** |
| **P6 状态与迁移** | `State`、`Transition`、`Event`、`StatePredicate` | `(subject:SubjectId, stateDomain:SubjectId\|原始类型名, from, to, event:SubjectId, predicate)` | 状态值域跨层一致、可见性谓词 ↔ 迁移来源态、事件 ↔ 动作 ↔ 守卫 |
| **P7 权限与暴露** | `Grant`、`Restrict`、`Exposure`、`AuthCheck` | `(subject:SubjectId, principalOrPermission, surface:SubjectId\|原始类型名, enforcementEvidence)` | 权限声明与 UI 暴露/后端执行证据是否一致；无执行证据标 `unprovable` |
| **P8 覆盖与分母** | `Disposition`、`CheckCoverage`、`Evidence` | `(surface, checkId, disposition:七值封闭集, denominator, epistemic, ref)` | 判定覆盖多大分母、哪些 `unknown/unmodeled/future`、哪些豁免有依据；禁止伪造 `modeled`；与 `NOT-APPLICABLE(0 inputs)` 统一登记 |

**完备性判据**：第 4 节每条 DSL 绑定只描述「元素 → SubjectId / 原语字段」映射；第 5 节每条引擎规则必须表述为「输入原语 + 泛型算法（成员关系、集合差分、类型/域包含、图可达、环检测、多表示差分、可满足性）+ 输出四值判定」，具体 DSL token 只出现在第 4 节绑定表。

## 4. DSL → 原语绑定登记（当前语料实测基数）

绑定表是第 1 层的唯一扩展点。以下列出已登记 DSL 与实测规模（ERP HEAD `c889aab2f`）：

| DSL / 表示 | 实测规模 | 主要绑定原语 |
|---|---|---|
| `xdef` 权威集 | 117 `.xdef` | P1/P2/P3（元模型与类型/域来源） |
| `orm.xml`（权威 + `_app`） | 19 权威 / 368 实体 / 1,652 字段 / 1,208 relations | P1/P2/P4/P5/P6 |
| `xmeta` | 736 文件 / 9,000 props | P1/P2/P3/P4/P7 |
| `xbiz` | 736 文件 / 220 mutation / 195 `<source>` / 384 `<arg>`（全 `id`+`svcCtx`）/ 192 `<return>` | P1/P3/P5/P6/P7 |
| `view.xml` | 738（368 `_gen` + 370 手写）/ 242 `x:override=replace` / 2,121 `@mutation:` / 1,885 `@query:` | P1/P2/P3/P4/P5/P6/P7 |
| `page.yaml` / `.flux.yaml` / `*.page.json` | 856 / 31 / 345；7,040 `${}`、1,333 `selection`、343 `visible`、1,308 唯一 `@mutation:` | P1/P2/P3/P4/P5/P6/P7 |
| `fsm.xml` + `*StateMachine.java` | 107 `.fsm.xml`（4 手写 + 103 生成）/ 244 Java 状态机 | P1/P2/P3/P5/P6 |
| `dict.yaml` / `i18n.yaml` / `action-auth.xml` / `data-auth.xml` | 300 / 187 / 58 / 39 | P2/P3/P7 |
| `beans.xml` / `_delta` / `xlib` / `xpt.xml` / `batch.xml` / `xwf` / `_init-data` / `_cases` | 103 / 32（4 生产）/ 3 / 26 / 12 / 4 / 372 CSV / 31,495 CSV | P3/P4/P5/P7/P8 |
| `deploy/sql` 三方言 | 57 `_create_*.sql` | P1/P2/P4 |

平台存在但 ERP 语料为 0 的 DSL（`.task.xml`、`.wf.xml`、`.rule.xml`、`.prompt.xml`、`.sql-lib.xml`）保持绑定登记，判定结果标 `NOT-APPLICABLE(0 inputs)`，不冒充通过。

### 4.1 Nop 专有元数据绑定登记与 UNMODELED 清单

下列平台专有属性必须显式归位到 P1–P8 或进入 `UNMODELED` 封闭清单（带 `unprovable` reason 与分母），不得静默忽略：

| Nop 专有属性 | 归位 | 规则 |
|---|---|---|
| `xdef:default-extends` / `xdef:base` / `xdef:ref` / `xdef:check-ns` / `xdef:prop-ns` / `xdef:allow-unknown-std-domain` / `xdef:order-attr` / `xdef:bean-*` | P1 / P2 / P3 | 元模型加载与 `SubjectId`/std domain/外键绑定 |
| `xdef:transform` / `xdef:parser-class` / `x:post-parse` / `x:config` | `UNMODELED(platform-java-extension)` | 自定义 Java 转换器/解析类，JS 不执行，标 `unprovable` + 受影响文件分母 |
| `x:override` 各操作符 / `x:key-attr` / `x:id` / `x:before\|after` / `x:abstract` / `x:final` / `x:virtual` / `x:prototype` / `x:prototype-override` / `x:default-override`（`x:inherit` 为 xdsl.xdef 注释-only，不在 DslNode 属性集，不绑定） | P4 `overwritePolicy` | 在绑定表把平台枚举映射到封闭 `overwritePolicy`；未支持操作符标 `UNMODELED(unsupported-merge-operator)` |
| `x:gen-extends` / `x:post-extends` XPL 宏（如 `<flux-web:GenPage>`） | `UNMODELED(xpl-generation)` | 静态 XML 合并不能求有效父节点；标 `unprovable` + 1148 文件分母，除非 WI10 导出平台生成结果 |
| `orm.column@propId` | P1 / P2 | `propId` 稳定性（禁止不同字段复用已用 propId）与 DDL/列对照辅助键 |
| `orm.entity@querySpace` / `notGenCode` / `useTenant` / `deleteFlagProp` / `versionProp` | P1 / P2 / P4 | `querySpace` 唯一 owner 仲裁；`notGenCode` 标记 `Shadows`；平台维护列标 `origin=platform-maintained` |
| `xbiz.<auth permissions>` / `action-auth.xml` / `data-auth.xml` / `xmeta <prop><auth>` | P7 | 声明面 join；运行期落地标 `unprovable(auth-enforcement)`（dev-profile + NopActuator 500） |
| `state-machine@stateValueType` / `ignoreUnknownTransition` / `meta.invariants` | P2 / P6 | `stateValueType` 决定状态字面量类型与等值规则；`ignoreUnknownTransition=true` 的模型退出严格事件交付判定 |
| `config STRICT` / `feat:featId` / `application.yaml` / `i18n-en:*` | P2 / P3 / P7 / P8 | 开关字段与 STRICT 错误码登记；feature 绑定；i18n locale 对称 |

## 5. 第 3 层：DSL-agnostic 分析引擎族

引擎按原语组织，不按 DSL 文件类型组织。每条规则表述为 `(输入原语, 泛型算法, 输出四值判定)`；第 4/4.1 节负责把具体 DSL token 映射为原语实例。以下为完备引擎清单（覆盖此前四路穷举的 X-01…X-41 与 22 个 flux 家族，但归属按原语）：

### E1 声明一致性引擎（P1 × P2 × P4）
- `(P1.Field, P4.Overrides)` → **集合差分**：权威 `Field` 经生成表示到生效 `Overrides` 表示后丢失的字段（生成列未存活）。
- `(P2.Default/Mandatory/Precision/Domain)` → **多表示逐值相等/包含**：同一 `SubjectId` 在多层声明中的标量一致性与字面量入域。
- `(P1, P4.Derives/Shadows/Overrides)` → **集合完整性 + 差集**：派生件齐备/陈旧、主实体字段 − 影子列、`overwritePolicy` 与静默丢弃定义计数。
- `(P1, P2, P4)` → **规则重算比对**：按 xdef 声明规则重算生成可见字段集并比对 `_gen` 生效集（代码生成漂移）。
- 既有 MC-01..09 覆盖部分消费 `consistency-report.json` 交叉对账，不重写判定。

### E2 引用完整性引擎（P3 × P1）
- `(P3.Ref{RefKind}, P1.SubjectId)` → **目标存在性 + 唯一性 + 模块边界**：四类 `Ref`（`literal/name/typed/selector`）的悬空、多义、跨模块解析；i18n/dict/config key 均按 `SubjectId` 绑定。
- `(P3.Ref, P1)` → **有向图可达/环检测**：依赖类引用的环与未声明目标。
- `(P3.Ref, P1)` → **分辨率分层**：强制 `measured literal / heuristic name-match / unresolved` 标注，禁止 heuristic 升格 measured；具体 token（`inject`、`@mutation:`、`selection`、`x:gen-extends` → xlib tag）只在第 4 节绑定表登记。

### E3 消费与业务活跃度引擎（P5 × P1 × P4）
- `(P1.Field/Param, P5.Use{channelKind}, P4.Overrides)` → **按 `origin` 分组的消费者集合**：区分 `_gen` CRUD 基底消费与业务消费，分型 `crud-only | business-consumed | dead-candidate | unknown`。
- **实现策略（非原语）**：七通道扫描器（`java-accessor`、`property-copy`、`mybatis-mapper-xml`、`xbiz-xpl`、`view-binding`、`config-key-consumer`、`runtime-activation`）与 `field-observability` 五条件否定门；单通道零命中不得推出 `crud-only`，未过门强制 `unknown`；Java callgraph 带 `approx:upper`。
- `(P1.Param, P5.Use)` → **声明-消费集合差分**；`(P1.Action, P5.Invoke)` → 权威动作解析（超字面量 XPL AST 须经双 agent 裁决）。
- 产出有向 `subject → consumer` 影响链与六轴字段证书。

### E4 多表示投影与表达式域一致性引擎（P1 × P2 × P3 × P5）
- `(P1.SubjectId, 多表示视图)` → **规范投影差分**：同一实体不同表示的字段集、动作集、URL 集、i18n key 集差异与生效表示判定。
- `(P3.Ref, P2.Domain)` → **自由变量作用域与字面量域包含**：表达式引用的标识符 ∈ 声明域、字面量 ∈ 声明值域、谓词字段 ∈ `P1.Field`；具体 `${}`/`visible`/`pickerSchema`/`validation` 绑定在第 4 节。
- `(P2.Type/Precision, P3.Ref)` → **控制契约相容**：控件约束与权威类型/精度/必填的单调性检查；表达式类型分析可挂接 `xlang-expr-parser.mjs` 或 WI10 平台类型事实。

### E5 状态、权限与守恒引擎（P6 × P7 × P2）
- `(P2.Domain, P6.State/Transition/Event/StatePredicate)` → **四向值域相等 + 迁移可达性**：状态域、可见性谓词、事件、动作与来源态相容；不同 `origin` 的状态机声明差分。
- `(P7.Grant/Restrict/Exposure, P7.AuthCheck)` → **声明 ↔ 暴露 ↔ 执行证据三向 join**；无执行证据标 `unprovable(auth-enforcement)`。
- `(P2.Domain, P1, P4)` → **守恒与封闭性判定**：借贷平衡、BOM 环、seed 字面量入域、跨表示列集相等；有限域约束可导出时挂接 `business-semantic-core` 四值 verdict / witness 重放 / MUS / 变更六态，不可导出标 `skipped(non-projectable)`。

### E6 覆盖、分母与变更引擎（P8 × 全原语）
- `(P8, 各引擎输出)` → **七值处置登记 + 严格门**：`analysis-denominator-v1` 与 `coverage-check-v1` 为唯一权威；`NOT-APPLICABLE(0 inputs)`、`skipped(non-projectable)`、`UNMODELED(...)` 统一映射到 `unknown/unmodeled/exempt-out-of-scope`，不新增处置类别。
- `(P1..P7, P4.revisionRef)` → **跨版本原语 diff**：`removed/added/changed` 驱动变更模式与六态兼容性判定，沿用「D 召回与手改残差分母分离」纪律；`knowledge-report-v1` 四通道与 `semantic-*-v1` 共存不互改类别。

## 6. 判定与证据契约（所有引擎共用）

1. **四值 verdict + 发现分级**：`proved | violated | unprovable | skipped`（与 `business-semantic-core.md` §8.1 一致）；`violated` 必带可独立重放 witness（`subject`, `file:line`, `model`/`trace`），`unprovable`/`skipped` 必带封闭 reason 且禁带 witness。
2. **epistemic 封闭四类**：`measured | heuristic | judged | proved`；`no-hit → absent/unused`、`warn → unknown`、`unproved → proved` 一律禁止。
3. **确定性**：所有报告封闭键集、键排序、无时钟戳、`runId` 取输入内容哈希、同输入重跑逐字节一致。
4. **溯源**：每条判定可回溯到 `file:line` 与合并层链；`analyzed/` 只读、输出仅落 `tools/data/dsl-semantic-view/` 或 `_tmp/`（确定性、pipeline 测试随 WI 交付）；`--out` 指向 `analyzed` 拒绝。
5. **独立实现与冲突解决**：MC-01..09 与 `tools/fsm-lib/semantics.mjs` 为既定权威；JS 侧新判定作为扩展报告，差分分歧登记为 issue，不静默覆盖权威结果。

## 7. 与既有能力的关系（消除缝合怪）

| 既有能力 | 在本设计中的位置 |
|---|---|
| `check-model-consistency.mjs` MC-01..09 | E1/E2 的现有权威子集；新引擎消费 `consistency-report.json` 做对账与扩展，不复制其判定 |
| `tools/fsm-lib/semantics.mjs` / `fsm-check` | E5 的 FSM step 语义唯一委托对象，不复制 |
| `business-semantic-core` 10 kinds / 6 engines / 4-value verdict | E5/E6 的可选判定后端；原语事实可直接喂入，也可由引擎直接产出同形 verdict；**不再要求 DSL 迁入 `semantic-input-v1`** |
| `field-observability` 证书与五条件否定门 | E3 的否定判定权威，七通道扫描器由 E3 实现 |
| `analysis-denominator` / `coverage-check` | E6 的分母与覆盖门唯一权威 |
| `xml-loose.mjs` / `xdsl-loader.mjs` / `xlang-expr-parser.mjs` | 第 1 层与 E4 的 JS 原生解析借鉴底座（现有为子集原型）；真实 xdef 元模型加载与 xtend 合并引擎按 §2.1 新建 |

**不新建**任何「DSL → 自造 JSON」中心格式、**不新建**第二套 MC 注册表、**不新建**并行报告信封。新增能力一律表达为「原语上的引擎」或「DSL → 原语绑定」，从结构上避免缝合怪。
