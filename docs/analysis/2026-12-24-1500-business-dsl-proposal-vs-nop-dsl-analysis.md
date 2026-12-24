# 业务 DSL 提案 v3 与 Nop 平台 DSL 对齐分析报告

> 日期：2026-12-24
> 更新：2026-12-25（核对 Nop 多 Delta 层；补充 20a/20b/20c 既有 XLang 子集分析；明确 ORM/API/对象约束边界与 validation 盘点；增加对象约束 DSL 构想；重评 rule：分析层不使用 Excel、仅以 XML `RuleModel` 为规范源，现有决策树/矩阵已足够表达业务规则与分析能力，不新增平表/公式 DSL）
> 输入：`docs/input/Business-DSL-and-Deterministic-Reasoning-Platform-Tech-Proposal-v3.md`
> 定位：分析记录，不是规范基线。结论供后续需求收敛 / 方案修订使用。
> 方法：只读比对提案全文与 Nop 平台真实 xdef、解析/合并实现、平台文档，以及本仓已落地的 Nop DSL 证明校验设计；所有"Nop 有/没有某能力"的判断均给出源码或权威文档锚点，不把设计目标当成平台现状。

---

## 0. 结论摘要

提案 v3 的大方向——**XDef/XML 作为统一载体、XLang 作为表达式语言、x:extends/Delta 作为演化机制、独立证明层与代码侧对账**——与 Nop 平台的设计哲学一致，且提案已经显式点名要复用 Nop 的 XDef、XLang 与 Delta（提案 §4.1、§11.1）。

但逐项核对后，结论是：**提案目前仍把 Nop 当成"可选的 XML 元模型实现"，在 Nop 已有成熟 DSL 的领域重新发明了 5–6 个平行模型和一套独立语义**。若不修正，将出现"提案 XML"与"平台运行时真实模型"两套事实源，且部分提案语义会被现有 Nop 运行时直接忽略或产生不同结果。

核心判断如下：

1. **载体层可大幅复用；Nop 确有多 Delta 层，但提案对"⊕"的语义需要降级/分层**。Nop 运行时支持 tenant 层 + 多个 `_delta/{layerId}` 层按 `nop.core.vfs.delta-layer-ids` 顺序覆盖（`DeltaResourceStore.java` + `vfs-and-resource-resolution.md`），层间仍是"高优先级文件 first-hit + 选中文件根带 `x:extends` 才节点合并（`x:extends="super"` 与下层合并，否则整文件替换）"；单文件内还有 `x:extends="A,B"` → `x:gen-extends` → 当前 → `x:post-extends` 的合并链。因此提案的 `Base ⊕ Δ₁ ⊕ Δ₂` **可以映射到 Nop 多 Delta 层/继承链**，但"两个平级 Delta 修改同一属性时自动报 C11 + provenance + scope + 语义版本"不是 Nop 原生语义；这些仍是分析层新增能力，且必须在分析器里按 Nop 层序归约后判定，不能声称 DeltaMerger 会做冲突检测。
2. **表达式层不应新造 "Formal-XLang"**。应以 XLang 的词法/语法/AST 为唯一语法来源，在其上定义一个**受限可证明子集（proof profile）**；单位、定义性、精确舍入、`Option`/`match`、静态类型检查是证明层新增的静态语义，不是 Nop XLang 运行时现状。并且 Nop XLang 已有自己的 `==`/整数/真值/集合语义，必须对齐而不是另立 JS 语义。**此前已有专门分析**：nop-entropy `ai-dev/analysis/2026-12/` 的 20a/20b/20c（其中 20b 明确"XLang 表达式子集 + 白名单 + 对象调用契约化 + action 受限 + 证明外清单"，并取代 20a 的证明路线结论；20c 定 XML/xdef 为编辑格式）；本仓 `docs/design/fsm-proof-toolchain.md` §5(2) 已把 XLang 语义差异钉成 XLANG-EQ 语义表，`tools/fsm-lib/evaluator.mjs` 已按表实现/差分。本报告直接继承，不另立第二套分析。
3. **模型层应"能映射就映射，映射不了才扩展 xdef"，并准确区分 ORM / 对象契约 / API 三面**：
   - **ORM 约束数据库/实体持久化**：表、列、主键、唯一键、索引、关系、列类型/精度/scale/default/mandatory、字典、entity 生成；它是持久化事实源，不是完整业务对象约束语言，也不是对外接口描述。
   - **API 是对外接口描述**：`api.xdef`/`*.api.xml` 定义 service/method/message/field，`ApiModel` 是可转换的中介描述——`GraphQLToApiModel`（GraphQL schema → ApiModel）、`ProtoFileParser`/`ProtoApiModelLoader`（proto → ApiModel）、`ProtoFileGenerator`（ApiModel → proto），GraphQL/gRPC/proto 描述可经 ApiModel 互转/投影；`xbiz.xdef` 提供 BizModel 动作实现与暴露，`xmeta.xdef`/`obj-schema.xdef` 提供对象/字段 schema、可见性与校验。**不再新建平行 `domain.xml` / `contract.xml`**。
   - **复杂业务对象约束是第三面**：ORM/xmeta/schema 只有逐字段约束与 `union/oneOf` 判别，不能表达"卡类型=金卡时，A/B 字段才定义/必填，C 字段禁止定义，跨字段不变量成立"这类条件形状语义；Nop 现有 validation（SchemaBasedValidator、ObjMetaBasedValidator、`validator.xdef`/`biz:Validator`、xdef `check-*`）都偏运行时校验或 DSL 文档校验，不能直接当可证明对象约束。**需要新增一层专用的对象约束描述（`object-constraint.xdef`，proof/business layer），并为其提供运行时投影到现有 validation 引擎的适配器**；详见 §2.4、§4.4。
   - `state` → 直接使用 `state-machine.xdef`（已有 guard/action/meta.invariants/ignoreUnknownTransition/valueSet 语义，以及本仓 `fsm-check` 工具链）。
   - `flow` → 可执行逻辑流用 `task.xdef`（nop-task），人工审批流用 `wf.xdef`（nop-wf）；**不再新建 `flow.xml`**。
   - `rule` → 分析层**不使用 Excel，统一以 XML `rule.xdef`/`rule.xml` 为规范模型**；现有 XML `decisionTree`/`decisionMatrix` 足以表达业务规则与提案的分析能力：扁平有序规则 = 根下有序 `children`（或等价 `RuleList` 承载的 `decisionTree.children` 结构，但分析模型是 XML）；非 `multiMatch` 首匹配、`multiMatch` 全匹配、输出聚合、默认分支（空/恒真谓词）与矩阵 row/col decider+cells 都是现有 XML 语义。分析器直接对 XML `RuleModel` 抽取路径条件、枚举矩阵单元并做 SMT/穷尽/差分检查；额外只需 proof 层的"分析义务/输入域/单位与证明 profile/命名公式目录"元数据（可挂在 spec/object-constraint/sidecar，不必改 `rule.xdef`）。**不新增平表 decision-table/formula xdef**；`hitPolicy/complete/columns/rows` 如保留在提案中应改写为分析义务/作者意图，而非现有 XML 模型缺少的表达能力。
   - `bind` → 模型到代码的生成/保留层/映射大部分已由 Nop model-first + `_gen` + 保留层 + xbiz/xmeta 提供；`bind.xml` 只保留**证明层所需的补充绑定与证据叠加**，不做第二套映射表。
   - `feature`、`spec`（定理/性质/场景）、`object-constraint`、`change` 元数据（scope/asserts/语义版本）在 Nop 无对应运行时 DSL，**是真正需要新增的薄层**。
4. **证明等级/报告格式应与既有知识面认识论对齐**。本仓已有 `docs/design/fsm-proof-toolchain.md` 与 `docs/design/knowledge-surface-epistemics.md` 的封闭四态、`approx`/`polarity`、`knowledge-report-v1` 与 `gateDecision` 语义；提案的 PROVED/BOUNDED/TESTED/DERIVED/INFERRED/UNKNOWN 应作为该体系的投影/扩展，而不是另开一套不可对接的等级词汇。

一句话建议：**采用"Nop 原生模型承载运行时事实（ORM 管 DB、API 管外部契约、xbiz/xmeta 管对象与服务、state/task/rule 管行为）+ 薄证明/规格扩展层（对象约束、分析义务/输入域、公式目录、feature/spec/scenario/change）+ 分析器只读合并后有效模型"的分层结构，删除重复模型，只在 Nop 确实缺失处新增 xdef。**

---

## 1. 依据与先前分析

### 1.1 本报告核对的材料

| 类别 | 材料 |
| --- | --- |
| 待评审提案 | `docs/input/Business-DSL-and-Deterministic-Reasoning-Platform-Tech-Proposal-v3.md`（下称"提案"） |
| 本仓既有 DSL 设计 | `docs/design/fsm-proof-toolchain.md`（state-machine/task/wf 声明式 DSL 证明校验技术权威） |
| 本仓既定路线 | `docs/roadmaps/nop-dsl-proof-check-roadmap.md`、`docs/roadmaps/nop-platform-proof-completion-roadmap.md` |
| 本仓既有实现 | `tools/fsm-lib/semantics.mjs`、`tools/fsm-lib/evaluator.mjs`、`tools/fsm-lib/invariants.mjs`、`tools/fsm-check.mjs`、`tools/task-check.mjs`、`tools/wf-check.mjs`、`tools/xdsl-loader.mjs`、`tools/xlang-expr-parser.mjs`、`tools/knowledge-report.mjs` |
| Nop 平台既有分析 | `external:nop-entropy/ai-dev/analysis/2026-12/2026-12-20a-rattle-proof-mechanism-nop-statemachine-verification.md`（首次提出"语义子集 + 证明外"切口；证明载体路线结论后被 20b 取代）；`2026-12-20b-independent-proof-space-statemachine-xlang-subset.md`（**XLang 简化作为证明语言的专门分析**：表达式白名单、对象调用契约化、action 受限、xdef 作为语义源、TLA+/Lean 选型与证明外清单）；`2026-12-20c-statemachine-format-ai-friendliness-creditcard-simulation.md`（XML+xdef vs YAML、state-machine 表达力缺口） |
| 跨仓业务验证 | `external:nop-app-erp/docs/architecture/state-machine-proof-check.md`（声明式模型层与 Bean 实现侧锚点） |
| Nop 平台真源 | `external:nop-entropy/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/` 下各 `.xdef`；`external:nop-entropy/nop-kernel/nop-xlang/` 下 `DeltaMerger.java`、`XDefOverride.java`、`XDslExtender.java`；`external:nop-entropy/nop-kernel/nop-core/.../resource/store/DeltaResourceStore.java`；`external:nop-entropy/nop-kernel/nop-core/.../model/validator/ModelBasedValidator.java` 与 `nop-xlang/.../xmeta/validate/SchemaBasedValidator.java`、`SimpleSchemaValidator.java`、`nop-service-framework/nop-biz/.../crud/ObjMetaBasedValidator.java`；`external:nop-entropy/nop-service-framework/nop-graphql/nop-graphql-grpc/.../proto/codegen/GraphQLToApiModel.java`、`nop-network/nop-rpc/nop-rpc-model/.../proto/ProtoFileParser.java` / `ProtoFileGenerator.java`；`external:nop-entropy/docs-for-ai/02-core-guides/`（xdef-and-xdsl、delta-customization、vfs-and-resource-resolution、xlang-and-xpl-basics、model-first-development、api-model-and-codegen、api-and-graphql、domain-logic-and-ddd 等）与 `docs-for-ai/03-modules/`（nop-rule、nop-task、nop-wf） |

### 1.2 先前分析已经确立、本报告直接继承的结论

1. **载体选型：XML + XDef 是规范编辑格式，YAML 只做投影**。20c 分析以信用卡生命周期模拟实测：XML 结构错误显式，且 Nop `XNodeParser` loose 模式对 AI 生成的畸形节点有容错，再由 xdef 做严格语义校验，形成"宽松解析 + 严格 schema 门禁"双层管道；YAML 的引号/缩进错误可能静默改变语义。提案 §4.1 选择 XML+XDef 与之一致，应保持。
2. **XLang 简化作为证明语言此前已有专门分析（20a/20b/20c）**：
   - 20a（已被 20b 取代结论部分）指出完全证明 XLang 全语言不现实也无必要，提出**先定义语义子集（表达式 + 简单语句）**，子集内形式化/证明，超出子集标"证明外"（运行时兜底）；并指出 XLang 当时没有机器可读形式语义是首要缺口。
   - 20b 是专门针对"XLang 表达式子集 + 状态机作为可证明业务知识模型"的分析：声明封闭证明空间三要素（xdef 结构、XLang 子集、对象调用契约），给出**表达式白名单**（字面量、四则/比较/布尔、变量引用、有限深度属性访问、白名单纯函数；禁止任意方法反射、模板循环、隐式类型转换）、**对象调用 `requires/ensures` 契约化**、**action 受限（状态槽赋值 + 白名单调用）**、明确"证明外"清单（资源耗尽、IO 时序、并发调度、翻译器 bug、白名单契约真实性），推荐 L1 TLC + L2 Lean 4（离线定位后 L3 Dafny 取消）并要求**语义表写入设计 SSOT、翻译器面向 AST 且有契约/差分测试**；还明确"xdef 即语义源"。
   - 20c 进一步确认 XML+xdef 对 AI 编辑的可靠性，并暴露 state-machine.xdef 的现实表达力缺口（同事件 guard 分流 id 冲突、`after` 时间迁移缺失/未实现、transition 级 description、引用约定），这些缺口在后续 WI16/fsm-proof-toolchain 中已部分登记（如 `after` 语义钉死但运行时不实现、`meta.invariants` 登记约定、`valueSet`）。
   - 本仓 `docs/design/fsm-proof-toolchain.md` §5(2) 已把 XLang 关键语义差异钉成 `XLANG-EQ-01..07` 语义表（`==`/`===` 均走 `xlangEq`、整数溢出回绕、`&&/||` 返回操作数值等），`tools/fsm-lib/evaluator.mjs` 与 `spec` 测试按表差分；`tools/xlang-expr-parser.mjs` 是现有 JS 子集 AST 解析实现（但尚未覆盖完整 XLang 语法，最终方向应是复用 XLang parser 的 AST）。本报告因此坚持"**不新造 Formal-XLang，而是在 XLang AST 上定义 proof profile + 语义表**"。
3. **证明空间是封闭的 DSL 语义模型，不是 Java 运行时**。20b 分析确定：证明对象是 DSL 结构与受限 XLang 表达式子集，对象调用以 `requires/ensures` 契约化，Java 实现不在证明范围内；xdef 即结构语义源，翻译/分析面向 xdef 模型与 XLang AST。提案 §0.1、§1.4 的"PROVED 是相对于规格模型的结论"与之同向，但提案仍需把"规格模型"落到 Nop 模型而非自造模型上；且提案需要的静态类型/单位/定义性/舍入/有界集合等应在 proof profile 上分层补齐，不能声称 20b 已验证这些。
4. **本仓已把 state-machine/task/wf 的证明工具链做成"声明式模型层 + 封闭结果集 + 四态报告"**。`docs/design/fsm-proof-toolchain.md` 已钉死 nop-fsm 运行时语义（首匹配、事件等价类、无事件冒泡、目标父容器解析、`in=`/`internal` 不被求值、`guard-error` 独立结果类、`onDone` 行为、`ignoreUnknownTransition`、`always` 未确认）、Delta 合并事实、判定分层与 `check-report-v1`。提案中状态机、流程、Delta 相关的设计必须与这些已落地事实对齐，不能另立语义。

---

## 2. Nop 平台 DSL 事实基线（核对结果）

以下事实来自 Nop 平台源码与权威文档；它们是后续逐项判定的依据。

### 2.1 载体：XDef / XDSL / Delta

| 事实 | 证据 |
| --- | --- |
| 所有 XDSL 根节点以 `x:schema` 指向 `.xdef`，以 `xmlns:x="/nop/schema/xdsl.xdef"` 引入合并名字空间；xdef 同时驱动 XML/JSON 转换、校验、Delta、IDE 与代码生成 | `external:nop-entropy/docs-for-ai/02-core-guides/xdef-and-xdsl.md` §XDef 是什么、§所有 XDSL 文件的基本格式 |
| xdef 节点类型支持 `string/int/boolean/var-name/csv-set/xjson-map/filter-bean/xpl/xpl-predicate/xpl-fn/enum:...` 等，并有 `xdef:unique-attr`、`xdef:key-attr`、`xdef:ref`、`xdef:final`、`xdef:check-unique/check-mutex/check-require` 等 | `external:nop-entropy/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/xdef.xdef`；`xdef-and-xdsl.md` §9 |
| 合并链顺序：`x:extends="A,B"` → `x:gen-extends` → 当前节点 → `x:post-extends`，后写覆盖前写；合并完成后 `x:` 名字空间属性/节点被删除 | `xdsl.xdef` 注释 L21–53；`xdef-and-xdsl.md` L270–316 |
| `x:override` 算子全集：`remove/replace/prepend/append/merge/merge-replace/bounded-merge/merge-super`，默认 `merge` | `external:nop-entropy/nop-kernel/nop-xlang/src/main/java/io/nop/xlang/xdef/XDefOverride.java` L19–50；`DeltaMerger.java` L78–111 |
| `xdef:final` 节点禁止被覆盖（抛 `ERR_XDSL_FINAL_NODE_NOT_ALLOW_OVERRIDE`）；不能合并的两个节点抛 `ERR_XDSL_NOT_ALLOW_MERGE_BETWEEN_NODE` | `DeltaMerger.java` L56–68 |
| `x:abstract`/`x:virtual`/`x:inherit`/`x:prototype`/`x:prototype-override` 是通用合并机制的一部分 | `xdsl.xdef` L57–75；`DeltaMerger.java` |
| 子节点自身带 `x:extends` 时会被自动标记为 `x:override="replace"`，切断父继承链在该子树上的传递 | `xdef-and-xdsl.md` L399–436；`XDslExtender.java` L115–125、L408–436 |
| 运行时定制 Delta 的代码事实是：支持**多个 Delta 层**。`DeltaResourceStore` 先按 tenant 层 `/_tenant/{tenantId}/...`（启用 tenant resource 时），再按 `nop.core.vfs.delta-layer-ids` 声明的 `deltaLayerIds` 顺序逐层查 `/_delta/{layerId}/...`（高优先级在前），最后 base；同路径命中某层文件即止（文件级 first-hit），层间不做自动内容叠加。若选中文件根带 `x:extends="super"` 才与该层之下的有效内容做节点级合并（`x:extends="A,B"` 引入多个基础并依次覆盖），不写 `x:extends` 则整文件替换且不报错。VFS 另有 `super:`（跳过当前层向下找）、`raw:`（绕过 delta/tenant）、`v:`、`module:` 等 namespace 前缀 | `external:nop-entropy/nop-kernel/nop-core/src/main/java/io/nop/core/resource/store/DeltaResourceStore.java` L41–44、L137–166；`external:nop-entropy/docs-for-ai/02-core-guides/vfs-and-resource-resolution.md` L50–76、L255–275；`delta-customization.md` L9–33、L85–95；`docs/theory/delta-vs-extension.md` §2.4（`/_delta/hunan/abc`、`/_delta/anhui/abc`、`/abc` 与 `delta-layer-ids` 多分支/多 layer 示例）；`docs/design/fsm-proof-toolchain.md` §1 |
| `x:before`/`x:after` 在 `xdsl.xdef` 与 `XDslKeys` 中声明，但**未被通用合并流程完整接线**；当前更适合视为保留属性/特定场景约定；稳定顺序主要靠保序 keyed 合并与 `xdef:order-attr` | `external:nop-entropy/docs/theory/grc-question-answer-audit.md` L126–134；`xdsl.xdef` L71；`XDslKeys.java` L51–52、L86–87 |
| 合并后来源可用 `nop.debug=true` 时 `_dump` 中的 `<!--LOC:...-->` 注释观察，但它属于调试投影，不是稳定的 provenance API | `delta-customization.md` L93–95；`xdef-and-xdsl.md` §`_dump` 调试 |

**关键判定**：Nop 提供的是**通用树 Delta 代数 + 有序多 Delta 层**（tenant、`_delta` 多 layer 按配置顺序、每层可用 `x:extends="super"` 与下层合并，层内文件 first-hit 后节点合并，另有继承、覆盖、删除、操作符、原型、抽象/最终、编译期生成）。它**没有**提案 §4.2 的语义级合并冲突系统：两个独立变更包/层若在同一路径各自提供文件，按层序只会选先命中的文件（或通过显式 `x:extends` 链叠加，仍为后写覆盖）；不会因两个变更改了同一属性而自动报 C11，没有结构化 provenance、scope、语义版本。Nop 已有的 `ERR_XDSL_NOT_ALLOW_MERGE_BETWEEN_NODE` 是结构算子级非法，不是多变更语义冲突。因此 `Base ⊕ Δ₁ ⊕ Δ₂` 可以解释为：**分析器按 Nop 多 layer/继承链归约出有效模型**；冲突矩阵、归因、scope、语义版本仍是分析层新增，且实现时必须复刻 Nop 的层序与 `x:extends` 语义（本仓 `tools/fsm-lib/semantics.mjs::mergeDelta` 已有受限子集实现可作起点/对照），不能另写一个"想当然并行叠加"的合并器。

### 2.2 表达式：XLang / XPL

| 事实 | 证据 |
| --- | --- |
| XLang 是类 JavaScript 脚本语言，支持 `let/const`、箭头函数、`===/!==`、模板/标签模板、循环、异常、`try/catch/finally`、`delete`、XPL 模板、XLib 标签调用、Java 类型导入与 Bean 访问 | `external:nop-entropy/docs-for-ai/02-core-guides/xlang-and-xpl-basics.md`（全文，尤其基础语法、XScript、`xpl` 标签模板、`try/catch`、`delete`、实体属性访问） |
| XLang 的 `==`/`!=` 与 `===`/`!==` 都走 `xlangEq` 语义（例如 `"1" == 1` 为 false，`0 == false` 为 true，`1/2` 为 0.5），整数算术溢出回绕 | `docs/design/fsm-proof-toolchain.md` §5(2) 语义表 XLANG-EQ-01..07 |
| XLang 有精确数值类型（`BigDecimal`/Decimal 相关函数与字面量，具体以 XLang parser/数值函数源码为准）与日期工具 `$Date`；全局 `now()/today()` 委托 `CoreMetrics` 可注入时钟 | `xlang-and-xpl-basics.md` §xbis action source 内置变量；§执行后端选择与降级观测 |
| 编译期静态类型推导默认开启，但**软失败**：只记录 WARN，不中断编译、不改变运行时行为；外部变量推导为 ANY 并跳过兼容性检查 | `xlang-and-xpl-basics.md` L583–596 |
| XLang 求值有解释器/生成 Java 类/Truffle 三后端，统一决策树与降级观测 | `xlang-and-xpl-basics.md` §执行后端选择与降级观测 |

**关键判定**：XLang 是**运行时完整脚本语言**，不是提案 §4.3 的纯表达式受限语言。提案需要的"无循环、无异常、无副作用、精确有理数中间值、显式舍入点、单位量纲、Option/ADT 模式匹配、可判定片段"都是**在 XLang AST 之上定义证明子集与静态语义**的新工作；不能把它命名为另一门语言再维护第二套 parser。先前 20a/20b 分析已经明确路线：先定义语义子集与白名单，表达式沿用 XLang parser 到 AST，证明面向 AST，子集外标"证明外"；20b 并给出对象调用契约化、action 受限、证明外清单、xdef 语义源与语义表 SSOT 的要求；本仓已落地的 `XLANG-EQ-01..07` 语义表是同方向的第一步。本报告建议将工作命名为 **Proof-XLang（proof profile）**，并在其上加静态类型/单位/舍入/定义性/有界集合规则。

### 2.3 已存在的领域/规则/流程 DSL

| 提案模型 | Nop 已有对应物 | 已有能力要点 | 证据 |
| --- | --- | --- | --- |
| domain（实体/字段/枚举/约束） | **ORM 管数据库/实体持久化**：`orm.xdef` + `entity.xdef` + `dict.xdef`；**对象 schema/字段校验**：`xmeta.xdef` + `obj-schema.xdef` + `schema.xdef`；**服务动作**：`xbiz.xdef` | 实体/列/主键/唯一键/索引/关系/computes；`domain`（数据域）与 `stdDataType/precision/scale/defaultValue/mandatory`；字典 `dict` + `option`；xmeta prop 支持 `mandatory/defaultValue/insertable/updatable/published/internal/tagSet`，schema 支持 `type/domain/dict/precision/scale/min/max/pattern/minItems/maxItems/oneOf`；xbiz query/mutation/subscription/action 支持 arg/return/schema 校验/txn/auth/cache/idempotent/task 绑定/内嵌 state-machine。**缺失**：跨字段条件定义性/必填/禁止（金卡才定义某字段）、变体依赖字段存在性、可证明的对象不变量 | `external:nop-entropy/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema/orm/orm.xdef` L14–39；`orm/entity.xdef` L46–224；`orm/dict.xdef`；`schema/schema.xdef`；`schema/obj-schema.xdef`；`xmeta.xdef`；`biz/xbiz.xdef` L22–114 |
| feature（产品特性/变体） | **无原生 SPL 特性模型**。只有 `feature:on` 编译期条件剪枝（引用配置项/feature 变量）与 `_vfs/_delta` 分层定制 | `feature:on` 在模型加载期求值，不满足条件的节点从模型树剪除；不是 SAT/约束求解，也不是产品特性绑定 | `external:nop-entropy/docs-for-ai/02-core-guides/external-app-examples.md` L260–303；`docs/theory/decoding-reversible-computation.md` L179–188；`nop-xlang/.../feature/FeatureConditionEvaluator.java`；`MetaCfgProcessor.java` |
| rule（公式/决策表） | `rule.xdef` + nop-rule：XML `decisionTree`/`decisionMatrix`（输入/输出变量 `var-define` 支持 type/schema/defaultExpr，输出支持 aggregate/useWeight；`beforeExecute/afterExecute` XPL；谓词为 `filter-bean` 可退化到 `<expr>` XPL，输出为 XLang 表达式）。平台本身也支持 Excel T/M 与 RuleList 导入并最终落到同一 `decisionTree`/`decisionMatrix` 模型，但本方案分析层**不使用 Excel** | **XML 表达力足够**：有序 `children` + `multiMatch` + 聚合可表达有序扁平决策表、默认分支（空谓词/恒真谓词）、多输出、collect/sum/avg 等；矩阵可表达正交行列查表。**运行时/语义分析均不需要额外 hitPolicy/complete/rows/columns 配置**；提案的 C2/C3/冗余/行级归因可由分析器从 XML `RuleModel` 构造路径条件/矩阵单元覆盖后判定，所需"完备/互斥"是分析义务，输入域/单位/定义性来自 proof 层 sidecar。限制不在树/矩阵表达力，而在谓词/输出表达式若含任意 XPL/Java 调用会超出可判定片段（Proof-XLang profile 外标 UNKNOWN） | `rule.xdef` L11–64；`execute/ExecutableRule.java`、`execute/ExecutableMatrixRule.java`、`execute/RuleDecider.java`；`schema/var-define.xdef`；`docs-for-ai/03-modules/nop-rule.md` |
| state（状态机） | `state-machine.xdef` + nop-fsm | 状态/复合状态/初始/终态/onDone/onError；迁移 `id/event/in/target/internal/actions/when/invoke`；`when` 为 `xpl-predicate`、`invoke` 为 `xpl`、action 名与实现分离；`stateProp`、`stateValueType`、`messageTypeProp`、`ignoreUnknownTransition`；`var` 支持 `valueSet` 有限值集；`meta.invariants` 登记约定；`after` 语义已钉死但运行时不实现；`xbiz` 可内嵌 state-machine | `state-machine.xdef` L13–143；`docs/design/fsm-proof-toolchain.md` §4–§8；20c 分析 §2 |
| flow（可执行流程/编排） | `task.xdef` + nop-task；`wf.xdef` + nop-wf | task：sequential/selector/choose/if/loop/fork/parallel/graph、when/retry/catch/finally/timeout/throttle/rate-limit、suspend/resume、saveState/persistVars、call-task/call-step；xbiz action 可通过 `task:name/task:version` 直接绑定；wf：start/end/step/actions/transitions/splitType/joinStepNames/assignment/on-signal/listener/due-time 等人工审批执行语义 | `biz/xbiz.xdef` L30–31；`external:nop-entropy/docs-for-ai/03-modules/nop-task.md`；`03-modules/nop-wf.md`；`wf/wf.xdef` |
| contract（命令/事件/API） | **API 对外接口描述**：`api.xdef` / `*.api.xml`（ApiModel：service/method/message/field），可与 GraphQL/gRPC/proto 描述互转/投影；`xbiz.xdef` 暴露/实现动作；`xmeta.xdef`/`obj-schema.xdef` 描述对象/输入输出/可见性；事件走 message bean / xbiz subscription / 平台消息 | `api.xdef` 生成 API 接口、SPI、Message Bean、xmeta、页面骨架；`GraphQLToApiModel` 把 GraphQL schema 转为 ApiModel，`ProtoFileParser`/`ProtoApiModelLoader` 读取 proto 为 ApiModel，`ProtoFileGenerator` 从 ApiModel 生成 proto，`ServiceSchemaManager.dumpProtoFile` 演示 GraphQL→ApiModel→proto；xbiz 支持 query/mutation/subscription/action 与 auth/txn/cache/idempotent；xmeta 控制 `published/insertable/updatable/not-pub/no-api/no-service` 等；`@selection`、GraphQL/RPC 协议统一 | `api.xdef`；`external:nop-entropy/docs-for-ai/02-core-guides/api-model-and-codegen.md`；`api-and-graphql.md`；`nop-service-framework/nop-graphql/nop-graphql-grpc/.../GraphQLToApiModel.java`；`nop-network/nop-rpc/nop-rpc-model/.../proto/ProtoFileParser.java`、`ProtoFileGenerator.java`；`xbiz.xdef`；`xmeta.xdef` |
| spec（定理/性质/场景） | **无原生定理/规格 DSL**。state-machine 有 `meta.invariants` 登记约定但 fsm 运行时不消费；本仓有 `fsm-check`/`task-check`/`wf-check` 与 `check-report-v1`/`knowledge-report-v1` | 证明工具链是离线声明式模型校验，不是 Nop 运行时模型 | `state-machine.xdef` L110–114；`docs/design/fsm-proof-toolchain.md` §6–§8；`docs/design/knowledge-surface-epistemics.md` |
| bind（模型↔代码） | model-first 开发与代码生成：`model/*.orm.xml` → `_app.orm.xml`/`_gen` 实体/DTO/xmeta/xbiz/页面；`_gen/` 强制覆盖，无 `_` 前缀为保留层；`x:extends` 保留层/Delta；`api.xml` 生成 API/SPI；`xbiz`/`xmeta` 绑定动作与字段 | 平台已有生成的固化约定、保留层覆盖、模块归属 `biz:moduleId`、标签 `not-pub/no-api/no-service/no-web` 等；没有通用的 `@SpecBind` 证明绑定或代码影响分组 | `external:nop-entropy/docs-for-ai/02-core-guides/model-first-development.md`；`api-model-and-codegen.md`；`xdef-and-xdsl.md`；`xbiz.xdef`；`xmeta.xdef` |
| change（变更包） | 运行时定制有 `_vfs/_delta/{layer}` + `x:extends="super"`；**无** change.xml、scope、asserts、语义版本或联合验证 | 平台 Delta 合并按层/文件与继承顺序确定性覆盖，不做作用域检查与多变更语义冲突检测 | `delta-customization.md`；`docs/design/fsm-proof-toolchain.md` §1；`DeltaMerger.java` |
| query（影响/冲突查询） | 本仓 KMS 查询/MCP 服务与 Nop code 图/符号锚点体系；Nop DSL 本身不提供查询语言 | 影响传播、Datalog 查询是 KMS/分析侧新增能力 | `docs/design/fsm-proof-toolchain.md` §2；`docs/design/nop-platform-knowledge-governance-design.md`；`docs/architecture/knowledge-query.md` |

### 2.4 职责边界补充：ORM、对象 schema、API、validation

用户指出的边界必须在分析中分开，不能互相替代：

| 面 | Nop 承载 | 它约束什么 | 它不负责什么 |
| --- | --- | --- | --- |
| 数据库/持久化 | `orm.xdef`/`entity.xdef`、dict | 表、列、类型/precision/scale、主键/唯一键/索引/关系、默认值、非空、租户/逻辑删除/版本/状态列、实体类生成 | 业务对象条件形状、跨字段业务不变量、对外接口契约 |
| 业务对象/对象 JSON 形状 | `xmeta.xdef` + `schema.xdef`/`obj-schema.xdef` | prop 名/类型/mandatory/defaultValue/insertable/updatable/published、schema 范围/长度/pattern/dict/precision/scale/list/oneOf/union 判别、字段 validator XPL 函数、transformIn/Out、getter/setter | 条件字段存在性/定义性、字段间依赖与跨字段不变量、静态证明；union 只能按 subtype 选整套子 schema，不是同一对象内按字段值条件定义字段 |
| 对外接口契约 | `api.xdef` / `*.api.xml`（ApiModel）+ GraphQL/gRPC/proto 转换 | service/method/message/field、请求/响应 DTO、RPC 生成物；ApiModel 是 GraphQL schema 与 proto 之间的可转换中介 | 持久化表结构、业务对象运行时校验规则、内部对象约束全貌 |
| 服务动作/暴露面 | `xbiz.xdef` + `xmeta.xdef` | query/mutation/action/subscription、arg/return/schema、txn/auth/cache/idempotent/task 绑定、BizModel 执行体 | 完整对象形状约束（仅入口参数校验） |

**API 模型可转换性核对（源码事实）**：

- `external:nop-entropy/nop-service-framework/nop-graphql/nop-graphql-grpc/src/main/java/io/nop/graphql/grpc/proto/codegen/GraphQLToApiModel.java`：`transformToApi(IGraphQLSchemaLoader)` 将 GraphQL 类型/操作转换为 `ApiModel`。
- `external:nop-entropy/nop-network/nop-rpc/nop-rpc-model/src/main/java/io/nop/rpc/model/proto/ProtoFileParser.java` 与 `ProtoApiModelLoader.java`：将 proto3 文本解析为 `ApiModel`；`ProtoFileGenerator.java`：由 `ApiModel` 生成 `.proto`。
- `external:nop-entropy/nop-service-framework/nop-graphql/nop-graphql-grpc/src/main/java/io/nop/graphql/grpc/server/ServiceSchemaManager.java` `dumpProtoFile()`：GraphQL schema → `GraphQLToApiModel` → `ProtoFileGenerator.generateProtoFile` 生成 `graphql-api.proto`。
- `api-model-and-codegen.md`：`*.api.xml` 通过 `/nop/templates/api` 生成 Java API 接口（4 个变体）、SPI、保留层实现骨架、Message Bean、xmeta、页面骨架与 `_api-impl.beans.xml`。

**结论**：提案 `contract.xml` 的对外接口/事件/API 部分应映射到 `api.xml`/`xbiz`/`xmeta`/消息机制；其 pre/post 契约、消费者影响分析是分析层新增。ORM/API 互转能力说明"Nop 的 API 是对外契约中介"，不能用 ORM 表列约束或 API DTO 来替代复杂业务对象约束。

### 2.5 平台现有 validation 机制盘点（用于判断是否需要专用对象约束语言）

| 机制 | 位置/证据 | 粒度与能力 | 局限（相对提案需求） |
| --- | --- | --- | --- |
| XDef 文档级 check-* | `xdef.xdef` `xdef:check-unique` / `check-mutex` / `check-require`；`XDefConstraintValidator`/`XDslValidator`；`xdef-and-xdsl.md` §9 | 校验**DSL 模型文档树**：唯一性、属性互斥、按 XNode 条件必填/禁止（选择器 `select` + 条件 `condition` 为 XLang） | 对象是 XDSL 文档节点而非业务对象实例；`check-ref`/`def-type`/`scope=global` 显式未实现；无字段存在性/定义性语义与静态证明接入 |
| Schema/xmeta 校验 | `SchemaBasedValidator`、`SimpleSchemaValidator`、`ObjMetaBasedValidator`；`schema.xdef`/`obj-schema.xdef`；`add-field-and-validation.md` | 递归校验对象/Map/List/union 子类型；前置：type 转换、domain/dict、min/max/minLength/maxLength/pattern/precision、schema `<validator>` XPL 函数；CRUD save/update：mandatory、可写性/权限、transformIn/setter、关联存在性 | 以**单字段/单节点**为主；mandatory 是静态属性，无 `requiredWhen C`/`absentWhen C`/`presentIff C` 的条件定义性；无跨字段关联约束、无对象变体条件字段、无静态可判定输出；只覆盖 CRUD 入口链路，业务动作需自行调用/组合 |
| ValidatorModel / TableValidatorModel | `validator.xdef`、`table-validator.xdef`、`biz.xlib` 的 `<biz:Validator>`/`<biz:RunValidator>`、`BizValidatorHelper`、`ModelBasedValidator`；示例 `process-card.validator.xml` | 运行时校验模型：若干 `<check>`（`filter-bean` 条件，失败带 errorCode/errorParams/errorDescription/severity/fatalSeverity），可引用对象属性/上下文；表格版支持列 schema、rowValidators、statChecks、tableChecks、before/afterValidate | 是"条件不满足就报错"的运行时检查清单，不是对象形状/定义性约束模型；条件可写隐含规则但不可静态分析完备性/一致性/生命周期，也难直接给 API/DB/代码生成提供统一语义 |
| 视图/表单层 | `disp.xdef` `<visibleOn>/<disabledOn>/<readonlyOn>/<requiredOn>`、`<validator>xjson-map` | UI 显隐/必填/只读动态控制 | 展示层约定，不能作为数据语义或证明依据 |

**结论**：平台 validation **已有运行时执行器与错误收集/严重级基础设施**（可复用），但**缺少面向"复杂对象条件形状/定义性"的声明式约束语言**；不宜把 `xdef:check-*` 或 `disp.xdef` 直接扩成业务对象约束，也不宜把所有约束写成散落的 XPL/Java if-else（`add-field-and-validation.md` 也指引复杂业务规则才落 BizModel/Processor）。建议如 §4.4 新增专用对象约束描述，并把它编译/投影到现有 validation 机制执行。

---

## 3. 提案逐模型对齐矩阵与处置建议

图例：**直接复用** = 不改 Nop 语义直接承载；**扩展** = 在既有 xdef 上通过 `x:extends`/命名空间扩展/受控新节点补齐；**新层** = Nop 无对应物，允许新增 xdef，但必须与 Nop 模型通过稳定 ID/引用关联；**删除** = 不应作为平行模型存在，内容迁入既有 Nop DSL。

| 提案章节/模型 | Nop 对应 | 处置 | 关键差异与必须修正点 |
| --- | --- | --- | --- |
| §4.1 XML+XDef 载体 | XDef/XDSL | **直接复用** | 统一根 `x:schema` + `xmlns:x="/nop/schema/xdsl.xdef"`；遵循 `xdef:unique-attr/key-attr/final/check-*`；不要自造与 Nop 不同的树约定。提案示例中 `req`、`rounding`、`derived`、`requiredWhen` 等属性在 Nop 各 xdef 中不存在，必须放到扩展层或新 xdef。 |
| §4.2 Delta 差量 | `_vfs/_delta/{layer}` 多层、tenant 层、`x:extends="super"`、`XDslExtender`/`DeltaMerger` | **复用多层 Delta + 纠正语义 + 分析层新增** | Nop 原生**支持多个 Delta 层**：tenant → `_delta` layer 按 `nop.core.vfs.delta-layer-ids` 顺序 → base；同层路径 first-hit，选中文件若写 `x:extends="super"` 才与下层节点合并；单文件 `x:extends="A,B"` → `x:gen-extends` → 当前 → `x:post-extends`；`x:override` 8 算子、`xdef:final` 禁覆盖、子节点 `x:extends` 隐式 replace。提案的 `C11 结构冲突`、provenance 来源链、scope 作用域、semantic version、`x:before/x:after` 通用定位**不是 Nop 现状**：应作为分析层前置校验/元数据新增；`x:before/x:after` 当前仅声明未完整接线，不能依赖。运行时定制仍用 Nop Delta 层路径，不另造合并器。 |
| §4.3 Formal-XLang | XLang parser/AST + XPL；20a/20b/20c 既有分析；`fsm-proof-toolchain` 语义表 | **复用 AST，收敛为 proof profile** | 不再维护第二套 JS 子集解析器。以 XLang parser 得到 AST，在证明层用白名单/封闭语义表限制节点类型；需对齐 `xlangEq`、`==`/`===`、整数溢出回绕、真值语义、日期函数。提案的 `implies`、`is Variant`、`in [..]`、Option `?.`、有界聚合等若 XLang 无原生，则应作为**证明 profile 的受限派生语法**明确登记，不能冒充现有 XLang 运行时语法。20b 已定：表达式白名单、对象调用 `requires/ensures`、action 仅状态槽赋值+白名单调用、证明外清单、语义表 SSOT。 |
| §4.4 类型系统 | Nop schema/ORM 基础类型 + XLang 动态类型 | **新层（静态证明类型）** | Nop 的类型是持久化/对象 schema 与运行时动态类型；没有量纲单位、`Option<T>`、sealed ADT 穷尽性、`requiredWhen/absentWhen/presentIff` 定义性。可以把这些放进证明层的新 `spec`/`proof-type` xdef 与对象约束描述，并通过 ORM/xmeta 字段 ID 与 Nop 模型关联；不要修改 ORM 列类型含义或声称 Nop 运行时会校验单位/定义性。 |
| §6.1 domain（实体/字段/对象约束） | **ORM 管数据库**（`orm.xdef`/`entity.xdef`/`dict.xdef`）；**对象 schema/字段校验**（`xmeta.xdef`/`obj-schema.xdef`/`schema.xdef`）；**服务动作**（`xbiz.xdef`）；**对象约束无专用语言** | **删除平行 `domain.xml`；分别映射 + 新增对象约束描述** | 实体、表列、主键/唯一键、关系、类型/精度/scale、默认值、非空、持久化字典 → ORM/dict；对象字段 schema、可见性/可空/输入输出 → xmeta/schema；动作/服务入口 → xbiz；`compute` 可表达部分 derived，但"禁止写入/派生字段/定义性条件"需证明层规则。ADT/variant 无载荷枚举用 dict；带载荷 union 可评估 xmeta `oneOf/typeValue/subTypeProp` + API/ORM 映射，但**条件字段定义性**（金卡才定义某字段）schema union 不够，需 §4.4 的对象约束描述（`object-constraint.xdef`）引用 ORM/xmeta 字段 ID 声明 `presentIff/requiredWhen/absentWhen/applicableWhen/invariant`，并提供运行时 validation 投影。 |
| §6.1 对象约束 / 平台 validation | Nop 现有：`xdef:check-*`（DSL 文档）、`SchemaBasedValidator`/`SchemaValidator`（字段 schema）、`ObjMetaBasedValidator`（CRUD 校验）、`validator.xdef`/`table-validator.xdef` + `biz:Validator`（运行时 check 列表）；无统一的条件对象形状 DSL | **新层（对象约束）+ 复用/适配 validation 执行器** | 需要新增专用 `object-constraint.xdef`：对象/变体/字段存在性条件（`presentIff` / `requiredWhen` / `absentWhen` / `forbiddenWhen` / `applicableWhen`）、跨字段不变量、条件值约束、派生/读写/生命周期声明；语义分"定义/存在"与"适用/可用"两层。运行时编译到 Nop validation（生成 `validator.xdef`/XPL 检查或扩展 `ObjMetaBasedValidator` 钩子）；静态由证明层检查 C1/C4/C5/C14。不要直接扩 `xdef:check-*` 或 `disp.xdef` 来承载业务对象语义。 |
| §6.2 feature | `feature:on`（数据） / 无 SPL | **新层** | Nop 的 `feature:on` 是加载期按配置值剪枝，不做特性约束 SAT/变体穷尽/死特性分析。新增 `feature-model.xdef` 合理，但应：①仍然用 XDef；②`bindsTo` 绑定到 ORM 字段 + dict 值或 xbiz/state-machine 元素 ID；③与 `feature:on` 的运行时剪枝开关建立显式映射（避免证明假设的 feature 配置与运行时配置不一致）；④不要把 `_delta` 层当成特性模型事实源。 |
| §6.3 rule | `rule.xdef` + nop-rule XML（`decisionTree`/`decisionMatrix`；multiMatch+aggregate；input/output schema） | **直接复用（XML-only 分析）；不需扩展 rule 模型** | 现有 XML 树/矩阵表达力足够（见 §4.5）：有序扁平规则 = 根下有序 `children`；首匹配 = 默认遍历顺序；collect = `multiMatch=true` + aggregate；默认/兜底 = 空谓词/恒真谓词；公式 = 输出 XLang 表达式/证明层命名公式目录；矩阵 = rowDecider/colDecider/cells。提案 C2/C3/冗余/行级差分/矩阵完备性均可由分析器基于 XML `RuleModel` 路径条件与单元覆盖判定；**额外配置（hitPolicy/complete/columns/rows）不是表达所必需，最多是分析义务的显式声明**。真正需要补齐的是 proof 层：输入域/schema（现有 input schema 可带，缺口用 object-constraint/sidecar）、单位/精度/定义性/Proof-XLang 子集；任意 XPL/Java 表达式超出可判定片段只能标 UNKNOWN。分析层不使用 Excel，不引入平表/公式 DSL。 |
| §6.4 state | `state-machine.xdef` + nop-fsm + 本仓 `fsm-check` | **直接复用（主结构） + 扩展（性质/字段效果）** | 提案标签需映射：`on` → `event`；`guard` → `<when>`(xpl-predicate)；`assign field` → nop-fsm 没有字段赋值语义，只有 `invoke`（XPL 动作）与 `actions` 名集合；提案若要求字段更新可证明，需在证明层定义"effect action 契约"并显式登记为新增语义，不能声称 nop-fsm 已执行。`<invariant>` 不应新增 xdef 子元素：按 WI16 约定放 `meta.invariants` 或证明层 sidecar；`<property kind="ltl">` 放 proof/spec 层。`<and id>` 结构化守卫不是 state-machine.xdef 原生结构，可用 XPL 表达式 + AST 分析，或先走 plan-first 评估扩展 xdef。已有 `fsm-check` 控制层 P1–P5 + extended E1–E5 的结果与报告应直接作为检查实现，不重写。 |
| §6.5 flow | `task.xdef`（可执行编排）+ `wf.xdef`（人工工作流） | **删除平行 `flow.xml`，映射到 task/wf + 证明扩展** | 提案 `load/compute/decide/action/parallel/timeout/compensate` 与 nop-task 的 steps/choose/if/parallel/fork/graph/retry/timeout/catch/finally/allowFailure/suspend 有大量重叠；`load` 可作为 `xbiz` Entity 读取或 task step 的 action；`fire stateMachine` 可通过 xbiz 的 `bo:triggerStateChange`/任务 step 调用状态机或由 BizModel 承接。提案的读写集、action pre/post、路径定义性证明是证明层新增分析，task.xdef 本身无契约语义；应在 proof 层以元素 ID 挂接。不要把 `flow.xdef` 另造一套与 nop-task 并存的执行引擎。 |
| §6.6 contract | **对外接口描述** `api.xdef`/`*.api.xml`（ApiModel，可与 GraphQL/gRPC/proto 互转）+ `xbiz.xdef` + `xmeta.xdef`（+ 消息/事件设施） | **删除平行 `contract.xml`；映射到 api/xbiz/xmeta + 分析扩展** | `command` → xbiz mutation 的 arg/RequestBean 或 api message；`event` → message bean / xbiz subscription / 平台消息；`api` → `*.api.xml` 的 service/method/message（可转换 GraphQL/gRPC/proto）或 xbiz query/mutation；`exposes` → xmeta `published/not-pub/internal/updatable/...` 与 GraphQL selection。契约兼容性、pre/post、可靠性契约、消费者索引是新增分析能力，可放 proof 层或注解，不重造 API 模型。 |
| §6.7 spec | 无原生；本仓 proof 工具链/报告 | **新层（允许）** | 新增 `spec.xdef`/`proof.xdef` 合理，但必须：①引用 Nop 模型元素的稳定 ID（路径/唯一键/字段名），而不是另拷一份实体定义；②定理/性质表达式使用 XLang AST 的 proof profile；③证明等级输出对齐 `knowledge-report-v1`/`check-report-v1` 的 `epistemic`、`verdict` 四态、`approx`/`polarity`，并说明 PROVED/BOUNDED/TESTED/DERIVED/INFERRED/UNKNOWN 如何投影到既有字段，避免两套等级不可比。 |
| §6.8 scenario | 无原生场景 DSL；测试体系 | **新层（允许），周边复用** | 可新增 `scenario.xdef` 承载 given/expect/verifies/confirmedBy；表达式复用 XLang proof profile；与 Nop 测试/JUnit/测试代码生成通过 `bind` 证据关联；场景不是 Nop 运行时模型。注意 20c 已指出业务样本和人工确认可作语义锚点，但不替代规格证明。 |
| §6.9 bind | model-first 代码生成/保留层 + xbiz/xmeta/ORM + 注解/代码索引 | **大幅删除重复映射，保留证明绑定叠加** | `bind.xml` 中 `adt→codeClass/json 注册表`、`entity→codeClass/table/mapper/field→column` 等与 ORM/xmeta/xbiz 生成物及平台约定重复；不应维护第二份列映射（否则与 `model/*.orm.xml` 漂移）。`mode=runtime/handwritten/generate` 与“生成物不可手改/保留层覆盖”应由平台文件布局 + xbiz/task 绑定 + 代码注解表达；仅保留证明所需的 `target proof element → code symbol/test` 证据绑定（`@SpecBind` 之类）并与本仓已有 annotation ingest / nop-code 锚点复用，不要新建与 nop-code 并列的代码图。 |
| §6.10 change | Nop Delta 层（运行时） + 无 proof 变更包 | **新层（仅分析包）** | 运行时变更继续使用 `_vfs/_delta/{layer}` + `x:extends="super"`；提案的 `change.xml`（intent/scope/asserts/semantics/composeWith）作为**分析层变更包**新增，必须明确它不进入 Nop 运行时 VFS 资源加载链，不能指望 Nop 识别 `scope`/`semantics`；`provenance` 基于分析层自己的归约记录 + Nop 文件/层来源，不把 `_dump` LOC 当稳定 API；`C11` 冲突需分析器在多变更合入前自行判定。 |
| §6.11 query | KMS 查询/MCP + 代码索引 | **分析层新增/复用 KMS** | 查询不是 Nop DSL 模型；可复用本仓 MCP/查询服务模式与知识报告接口；语义图谱、Datalog 影响传播、代码盲区统计是分析平台新增，不纳入 Nop DSL schema。 |

**处置统计**：11 个提案模型中，`domain / state / flow / contract / bind` 的**主体**应改为复用或映射既有 Nop DSL（其中 state 可主结构直接复用）；`domain` 拆成 ORM（DB）+ xmeta/schema（对象字段）+ xbiz（动作）+ 新对象约束层；`rule` 的运行时与语义分析均可直接基于现有 XML 决策树/矩阵完成，不需要扩展 rule 模型；`feature / object-constraint / spec / scenario / change` 是真正新增的薄证明/规格层；`query` 属分析工具面而非 DSL 模型。真正需要新 xdef 的核心是：**feature model、object-constraint（条件对象形状/定义性）、spec（定理/性质/场景/分析义务/公式目录）、change 元数据、proof 绑定/注解、proof type/unit/definitional sidecar**；不引入平表决策表/公式 DSL。

---

## 4. 关键不一致与修正建议（逐条）

### 4.1 Delta：Nop 确有多 Delta 层；缺的是语义冲突/作用域/归因，而不是"层"

提案 §4.2 写成：

```text
EffectiveModel = Base ⊕ Δ₁ ⊕ Δ₂ ⊕ …
按 id/name/variant 匹配节点；x:override = merge|replace|remove|append|prepend；
两个 Delta 修改同一节点同一属性时报 C11；provenance 记录 base → delta 来源；
每个 Delta 必须声明 scope；语义版本变化自动失效重算。
```

先确认 Nop 事实（`docs-for-ai` 与源码一致）：

- **Nop 支持多个 Delta 层**：`DeltaResourceStore` 的查找顺序是 tenant 资源层（启用时，`/_tenant/{tenantId}/...`，先于 delta 层）→ `deltaLayerIds` 按 `nop.core.vfs.delta-layer-ids` 声明顺序逐个查 `/_delta/{layerId}/...` → base。`deltaLayerIds` 可为 `app,product,platform` 等任意配置；每层文件按虚拟路径对应。命中某层文件即返回（文件级 first-hit）。
- **层间内容合并需要显式 `x:extends`**：选中的 `_delta/{layer}` 文件若根带 `x:extends="super"`，则与该层之下的有效内容走 `XDslExtender`/`DeltaMerger` 节点合并（`super:` 前缀也可跳过当前层向下查找）；若不带 `x:extends`，则整文件替换（`delta-customization.md` 明确列为无声丢失的坑）。
- **单文件内可多继承**：`x:extends="A,B"` → `x:gen-extends` → 当前节点 → `x:post-extends`，后覆盖前；`DeltaMerger` 支持 `remove/replace/prepend/append/merge/merge-replace/bounded-merge/merge-super`，默认 `merge`；`xdef:final` 禁覆盖；子节点自带 `x:extends` 会隐式变成该子树的 `replace`。
- **不自动"叠加"每层的所有声明**：如果两个层对同一路径各写一份文件，后查找的低层文件根本不会被选为根（除非该层文件通过 `x:extends="super"`/显式链把它作为 base 引入）；同一层内两份独立变更包也不能自动并行合并为 `B⊕Δ1⊕Δ2`。
- **没有语义级冲突检测**：`DeltaMerger` 只在结构算子非法/覆盖 `xdef:final` 时抛错（`ERR_XDSL_NOT_ALLOW_MERGE_BETWEEN_NODE`/`ERR_XDSL_FINAL_NODE_NOT_ALLOW_OVERRIDE`），不比较两个变更包的意图/属性变化来报 C11；它按顺序后写覆盖。`x:before/x:after` 虽在 `xdsl.xdef`/`XDslKeys` 声明，但通用合并流程未完整接入（见 `grc-question-answer-audit.md`），不能当通用定位机制。
- **缺少分析级 provenance/scope/semver**：来源目前只能通过 `nop.debug=true`/`_dump` 的 `LOC` 注释调试查看，不是结构化 provenance API；作用域 `scope`、语义版本 `semanticsVersion` 在 Nop 中不存在。

因此正确表述是：**提案的 `Base ⊕ Δ₁ ⊕ Δ₂` 可以映射到 Nop 的"tenant + 多个 `_delta` 层 + 每层 `x:extends` 继承链"**（例如 `_delta/default`、`_delta/bankA`、`_delta/bankA_custom` 按配置顺序，每层文件写 `x:extends="super"`）；Nop 负责确定性的逐层归约。但**多变更的冲突矩阵 C11、结构化 provenance、作用域声明与语义版本失效**仍是分析层新增，需要在分析器中复刻 Nop 的层序/合并语义（`tools/fsm-lib/semantics.mjs::mergeDelta` 已有文件级 first-hit + 单层 `x:extends` + `x:override` 子集实现，可作为参考实现起点和差分对象）。

**建议**：

1. 运行时定制统一走 Nop 多层 Delta：`_vfs/_delta/{layer}/...` + `x:extends="super"`（层序由 `nop.core.vfs.delta-layer-ids` / tenant 决定）；不要改 `DeltaMerger` 的默认行为。
2. 分析层定义"变更包 → 应用层序列"的映射；基线/变更分析以 Nop 归约后的有效模型快照为对象。若两个变更包并列，明确它们是两个独立 layer/叠加顺序，C11 判定分析器在归约前做结构 diff，而不是假称 Nop 合并器会报错。
3. provenance/scope/语义版本作为分析层 `change.xdef`/delta-analysis 元数据新增；provenance 来源字段记录文件路径/层/行（分析器采集），不依赖 `_dump`。

### 4.2 表达式：不另起 Formal-XLang 解析器；继承 20a/20b/20c 分析

提案 §4.3–4.5 定义了独立语法（`a implies b`、`x is Variant`、`x in [A, B]`、`match`、`Option?.`、有界聚合）、精确十进制与显式舍入、单位量纲。问题在于：

- Nop XLang 已是一套完整语言（循环、闭包、模板、Java 互操作、XPL/XLib），且 `==`/`===` 都是 `xlangEq` 而非 JS 严格相等，整数溢出回绕；其静态类型推导只是 advisory WARN，不会阻止类型错误模型进入运行时（`xlang-and-xpl-basics.md` L583–596）。
- Nop XLang 没有内建的"证明子集开关"，也没有单位/量纲/定义性 `presentIff`/`Option` 类型系统；如果提案把 `Formal-XLang` 当运行时表达式语言，Nop 解析器不会按提案语义执行（例如 `implies`、`is`、`match` 不一定是现有语法；即便可由 XLib 扩展，也不是证明语义）。
- **此前已有分析文档**（回答"此前就有分析文档吗"）：
  - `external:nop-entropy/ai-dev/analysis/2026-12/2026-12-20a-rattle-proof-mechanism-nop-statemachine-verification.md`：最早提出"XLang 语义子集（表达式 + 简单语句）+ 子集外标证明外 + 先定义语义再谈证明"；其 Rattle/Java 重写结论被 20b 取代，但"语义子集"切口保留。
  - `external:nop-entropy/ai-dev/analysis/2026-12/2026-12-20b-independent-proof-space-statemachine-xlang-subset.md`：**专门回答"XLang 简化后作为证明语言"**。核心结论：证明空间 = xdef 结构 + XLang 简单表达式子集 + 对象调用契约；表达式白名单（字面量、四则/比较/布尔、变量引用、有限深度属性访问、白名单纯函数；禁反射/模板循环/隐式转换）；对象调用 `requires/ensures`；action 仅状态槽赋值 + 白名单调用；明确证明外清单（资源耗尽、IO 时序、并发调度、翻译器 bug、白名单契约真实性）；TLC + Lean 4 双离线门禁（L3 Dafny 取消）；语义表写入 `ai-dev/design/` 作为 SSOT，翻译器/验证面向 AST 并配契约/差分测试。
  - `external:nop-entropy/ai-dev/analysis/2026-12/2026-12-20c-statemachine-format-ai-friendliness-creditcard-simulation.md`：确认 XML+xdef 是规范编辑格式、YAML 只做投影，并记录 state-machine.xdef 缺口（同事件 guard 分流 id、`after` 时间迁移、transition 描述等）。
  - 本仓 `docs/design/fsm-proof-toolchain.md` §5(2) 已把 XLang 语义差异钉成 `XLANG-EQ-01..07` 语义表；`tools/xlang-expr-parser.mjs` 目前是已有 JS 子集 parser 实现，后续应替换/桥接为 XLang parser AST 以保持单一语法来源。

**建议**：

1. 工作命名为 `Proof-XLang`（XLang proof profile）：以 XLang parser 的 AST 为唯一语法输入，按 20b 的白名单限制 AST 节点类型/函数/禁止副作用/循环/异常/Java 反射；不维护第二套表达式 parser（`tools/xlang-expr-parser.mjs` 只作过渡或 AST 适配）。
2. 对提案需要但 XLang 无原生语法的构造（`implies`、`is Variant`、`in [A,B]`、Option `?.`、`match`、有界聚合），登记为 **proof profile 的受限派生语法**（分析层预处理/只读 AST 转换），并给出与 XLang 的差异表；运行时 XLang 不认识的语法不得当作平台现状。
3. 在 proof 层补充静态类型/单位/舍入/定义性/穷尽性检查器；数值语义以 `BigDecimal`/显式 scale 与舍入模式为证明层语义；三端一致性只对进入可证明子集的表达式声称；Proof-XLang 的语义表（在 XLANG-EQ 基础上扩展）必须单一 SSOT，并用差分测试钉死解释器/证明翻译器/生成代码一致性。
4. 日期/时间外部依赖（`today`、时区、调度）显式作为环境公理；对象调用按 20b 做 `requires/ensures` 契约化并纳入白名单与公理监控。

### 4.3 ORM / 对象 schema / API 的职责边界，以及 `domain.xml` 的拆分

提案 §6.1 的 `<domain><types><constants><enums><adts><entities>` 把三个不同事实面揉在一起：

1. **数据库/持久化面（ORM）**：`model/*.orm.xml`（`orm.xdef`/`entity.xdef`）+ `dict.xdef` 约束表、列、类型/precision/scale、主键/唯一键/索引/关系、默认值/非空、字典、租户/逻辑删除/版本/状态列，并生成 Entity/DAO 等；它是数据库与实体映射的约束，不负责完整业务对象形状或对外接口契约。
2. **对象/字段 schema 面（xmeta/schema）**：对象/JSON/DTO 形状、prop 可见性/可写性、mandatory/defaultValue、schema 类型/范围/length/pattern/precision/scale/dict/list/oneOf/union 判别、validator XPL、transform/getter/setter；它面向对象/字段级校验与 UI/API 元数据，仍**没有条件字段定义性/跨字段不变量**（见 §4.4）。
3. **对外接口面（API）**：`api.xdef`/`*.api.xml` 定义外部 service/method/message/field，`ApiModel` 是可转换的中介：`GraphQLToApiModel`（GraphQL schema → ApiModel）、`ProtoFileParser`/`ProtoApiModelLoader`（proto3 → ApiModel）、`ProtoFileGenerator`（ApiModel → `.proto`）、`ServiceSchemaManager.dumpProtoFile`（GraphQL → ApiModel → proto）以及 `api-model-and-codegen.md` 的 API/SPI/Bean/xmeta/页面生成；`xbiz.xdef` 提供 BizModel 动作实现与暴露。API 管的是对外契约，不应从 API DTO 反推数据库表，也不应让 API 模型承担内部所有对象不变量。
4. **服务动作面（xbiz）**：query/mutation/subscription/action、参数/返回 schema、事务、权限、幂等、缓存、task 绑定、内嵌 state-machine。

因此 `domain.xml` 的处置：

- 无载荷枚举 → `dict.xdef` 或 ORM dicts；
- 实体/表列/关系/键/类型精度 → `model/*.orm.xml`；
- 对象字段/入参出参 schema/可见性 → `xmeta.xdef`/`obj-schema.xdef`/`schema.xdef`；
- 服务行为/动作 → `xbiz.xdef`；
- 带载荷 ADT/variant：无载荷枚举用 dict；需要判别类型且对外/持久化可映射时评估 xmeta `oneOf`/`typeValue`/`subTypeProp` + 生成 DTO/JSON subtype；但"同一对象内按某字段值才定义/必填/禁止另一字段"属于新对象约束层，不应硬塞进 ORM 或 API；
- 定义性条件（`requiredWhen/absentWhen/presentIff`）、单位、`derived/managedBy`、不变量等 proof 元数据 → 新 `object-constraint.xdef` / proof sidecar，并以稳定 ID 引用 ORM 实体/字段和 xmeta prop。

### 4.4 复杂对象约束：需要引入专用对象约束描述，并复用/扩展现有 validation 执行器

**问题定义**：业务对象经常有"条件形状"约束，例如：

- `cardType == GOLD` 时，`creditLimit`、`annualFee`、`conciergeLevel` **才定义且必填**；
- `cardType == PREPAID` 时，`storedValueBalance` **定义**、`creditLimit` **禁止定义**（可空/缺失语义不同于 0）；
- 字段 `applicableWhen`（字段存在但被忽略）与 `presentIff`（字段是否存在）是两个不同概念；
- 跨字段不变量：`availableLimit == creditLimit - outstanding`；`discountRate` 仅在 `tier == PLATINUM && points >= 1000` 时可取非 0；字段写入受状态机状态约束（生命周期）。

**平台现有 validation 为什么不直接够**（§2.5 盘点）：

- `xdef:check-unique/check-ref/check-mutex/check-require` 校验的是 **XDSL 文档节点树**（合并后的模型 XML），作用于模板/模型编写阶段；`check-ref`/`def-type`/`scope=global` 尚未实现，且其条件以 XNode 属性/节点为域，不是业务对象实例的字段存在性/定义性。
- `SchemaBasedValidator`/`SimpleSchemaValidator`/`ObjMetaBasedValidator` 是**字段级/递归 schema 校验**：type、min/max、pattern、length、dict、mandatory、可写性/权限、union subtype 路由；`mandatory` 是静态的，不能表达 `requiredWhen`/`absentWhen`/`presentIff`，也不能表达跨字段依赖或可证明不变量；CRUD 之外的动作还需自行组合入口校验。
- `validator.xdef` + `table-validator.xdef` + `<biz:Validator>`/`<biz:RunValidator>` 是**运行时检查清单**：filter-bean 条件失败即报 errorCode/severity，可引用对象属性/上下文，支持表格行/统计/全局检查；它可以"模拟"单条条件必填（`!(cardType==GOLD) || creditLimit != null`），但没有统一的"字段定义/存在/适用"语义模型、没有条件形状的静态一致性/生命周期分析，也不便于同时驱动 API/DB 影响分析与证明。
- `disp.xdef` 的 `visibleOn/requiredOn/readonlyOn` 是 UI 展示层行为，不能作为数据真值。
- 直接写 Java/XPL if-else（`add-field-and-validation.md` 建议复杂规则才落 BizModel/Processor）可执行但**不可分析、不可归因、跨入口重复**。

**结论**：**需要一种专用的对象约束描述**，建议命名 `object-constraint.xdef`（放在 proof/business-spec 层，不替代 ORM/xmeta/API）。它同时承担三件事：①作为业务对象条件形状/定义性的唯一可证明规格；②可作为运行时校验的生成源（投影到 Nop validation 引擎）；③作为 API 形状/DB 可空性/代码生成影响分析的输入。

**语言设计构思（最小核心）**：

```xml
<object-constraint x:schema="/proof/schema/object-constraint.xdef"
                   target="orm:LoanContract" metadata="xmeta:LoanContract">
  <variants discriminator="cardType" enum="CardType">
    <variant name="GOLD">
      <present field="creditLimit" required="true"/>
      <present field="annualFee" required="true"/>
      <absent  field="storedValueBalance"/>
      <check id="gold-limit" expr="creditLimit >= 10000 && creditLimit <= 500000"/>
    </variant>
    <variant name="PREPAID">
      <present field="storedValueBalance" required="true"/>
      <absent  field="creditLimit"/>
      <absent  field="annualFee"/>
    </variant>
  </variants>

  <!-- 不依赖判别器的通用条件定义性 -->
  <field name="discountRate">
    <presentIff expr="tier == Tier.PLATINUM && points >= 1000"/>
  </field>
  <field name="overrideReason">
    <requiredWhen expr="overrideLimit == true"/>
    <absentWhen   expr="status == LoanStatus.APPLIED"/>
  </field>

  <!-- 跨字段/状态/派生不变量 -->
  <invariant id="available-limit" expr="availableLimit == creditLimit - outstanding" scope="GOLD"/>
  <managedBy field="status" stateMachine="SM-Loan"/>
</object-constraint>
```

语义要点（与提案 §4.4 对齐但落到独立对象约束层）：

| 构造 | 语义 | 证明/运行时用途 |
| --- | --- | --- |
| `present` / `required` | `def(f)` / `C ⇒ def(f)` | 读前定义性、必填校验、DB 可空性推导 |
| `absent` / `absentWhen C` | `C ⇒ ¬def(f)` | 禁止字段存在/被序列化；违反报 C4 |
| `presentIff C` | `def(f) ⇔ C` | 条件形状双向语义，最严格 |
| `applicableWhen C` | 字段可存在但仅 `C` 下参与计算/业务使用 | 区分"未定义"与"不适用/被忽略"，避免强塞 null |
| `check` / `invariant` | 条件值约束 / 跨字段不变量 | SMT/SchemaBasedValidator/运行时 check |
| `variants discriminator` | 按枚举/dict/布尔字段分组声明 | 生成 discriminated union/DTO/路径条件，HTML/表单视图友好 |
| `managedBy` / `derived` | 状态机写入约束 / 派生只读 | 不变式归纳、生命周期 C14、禁止非法写 |

边界与关系：

- **不要直接把 `xdef.xdef` / `xdef:check-*` 扩成对象约束**：XDef 是元模型语言（同像约束 DSL 文档结构），`check-*` 作用于 XNode；把条件字段存在性/运行时对象语义塞进 XDef 会混淆元层与实例层，且 `xdef:check-*` 本身还有未实现项。
- **不要只扩 `disp.xdef` 或写 validator XML**：前者是视图层；后者可作为**执行投影**。对象约束 DSL 是规范，`validation` 是执行面。
- **与 xmeta `oneOf`/union 的配合**：真正 sealed union（不同 subtype 独立 DTO/JSON，`typeValue`/`subTypeProp` 判别）可复用 xmeta/schema union；但在一个持久化实体的平铺字段上做条件定义（如金卡/预付卡共享表）更适合 object-constraint 的 `variants/presentIff`。两者都应映射到同一 proof 类型/定义性谓词 `def(f)`，分析器统一消费。
- **validation 引擎处置**：需要**扩充适配层而非重写引擎**：
  1. 保留 `ObjMetaBasedValidator`/`SchemaBasedValidator` 作为基础字段校验；
  2. 新增 `ObjectConstraintValidator`（或生成 `validator.xdef` 的 `<check>` + XPL/条件表达式）在 CRUD save/update 与 xbiz 动作入口按需运行；`biz:Validator` 已有 errorCode/severity/errorParams、对象路径访问与 `ModelBasedValidator` 执行器，可作为运行时 projection 目标之一；
  3. 在 `xmeta`/API 生成中投影条件字段必填/可空/默认规则，保证 DTO/文档/前端提示与约束一致；
  4. 静态侧由 proof 引擎检查 C1 条件互斥/矛盾、C4 定义性、C5 变体穷尽、C14 字段生命周期，并输出可复现的 unsat core/反例；
  5. 扩展点应挂在 Nop 侧 validation/CRUD 入口（跨仓 plan-first，需保护 schema/兼容性），或先以生成 `validator.xdef`/XPL 的旁路方式实现，再评估平台内嵌钩子。
- **是否需要新增专用语言而不是复用 XDef 表达约束**：是，对象约束是**运行时实例与证明共享的业务语义**，与 XDef 的"元模型/模板文档校验"层级不同；设计成独立 `object-constraint.xdef` 后，平台现有 validation 反而可以成为它的执行 backend，避免业务规则散落在 XPL/Java 中。

### 4.5 Rule：现有决策树/矩阵已足够表达业务规则；分析能力差异在"义务/域/表达式片段"，不在树/矩阵

先核对 nop-rule 的真实表达语义（源码，不是文档推测）：

- 范围约定：**本方案分析层不使用 Excel，只使用 XML 模型**（`*.rule.xml` / XSD `rule.xdef` 定义的 `RuleModel`）。Nop 平台存在 Excel T/M/RuleList 导入并最终落到同一 `decisionTree`/`decisionMatrix` 模型的能力，但本分析不以 Excel 为输入或规范源；以下只讨论 XML `RuleModel`。
- 支持空谓词/恒真谓词（默认分支）、多输出、权重与聚合（`first/last/min/max/sum/avg/weighted_avg/list`）、输出 XLang 表达式/函数、before/afterExecute XPL。
- `ExecutableRule`：节点先求值 `predicate`（不通过返回 false）；通过则执行本节点 `action`（若有）；若有 `children` 按声明序遍历：`multiMatch=false` 时**第一个返回 true 的子节点命中后立即返回**；`multiMatch=true` 时执行所有匹配子节点并合并输出；无子节点返回 true。节点 `id`/`label`、`leafIndex`、`messageExpr` 可用于日志与身份。
- `ExecutableMatrixRule`：`rowDecider`/`colDecider` 是 `RuleDecider` 树（同样有序、可 `multiMatch`），按叶子 `leafIndex` 选 `outputs[row][col]` 执行；缺失 cell 编译为空动作（NULL_ACTION）；矩阵编译期检查行列上限。
- 输入/输出定义：`rule.xdef` 的 input/output 引用 `schema/var-define.xdef`，支持 `type`、`defaultExpr`、`<schema>`（可放 schema.xdef 的类型/范围/字典/精度等）；输出支持 `mandatory/aggregate/useWeight`。谓词本身是 `filter-bean`（可退化为 `<expr>` XPL），输出是 `expression`（XLang）。

**回答"现有 tree/matrix 是否不足以表达业务规则？为什么还要额外配置？"**：

1. **表达力上，现有树/矩阵足够**。任意有序决策表可以编码为：
   - XML 根节点（恒真）下 N 个有序子节点（每个子节点谓词=该行条件，动作/输出=该行输出）——直接表达扁平有序规则；`multiMatch=false` 即 FIRST；需要在多行命中时收集则 `multiMatch=true` + 输出 `aggregate`（`list/sum/avg/...`）；无命中可用末尾恒真 child 做默认分支；树可把公共前缀条件上提复用。矩阵覆盖正交行×列查表。
   - 因此**不需要为了表达规则而增加 `hitPolicy`/`complete`/`columns`/`rows` 等配置**。这些如果你在规则模型里声明，也只是"分析义务/作者意图"的显式记录，而不是运行时表达能力所必需；同样的义务完全可以作为 proof 层 `spec`（定理/性质/分析 profile）对现有 XML `RuleModel` 元素引用陈述。把"必须完整/必须互斥/命中唯一"写进新 DSL 不是能力门槛。
2. **提案要的分析能力，能否在现有模型上达到？逐项**：

| 提案分析能力 | 在现有 `RuleModel` 上如何达到 | 是否需要改 rule 模型 |
| --- | --- | --- |
| C2 决策重叠 | 对树提取节点/叶子路径条件：`pathCond(node)=∧祖先谓词 ∧ (若上层非 multiMatch: ∧前面兄弟谓词取反)`；对任意两叶子/行的守卫做 `∨ (pathᵢ ∧ pathⱼ)` SMT 可满足性检查（矩阵对 row/col decider 路径 + 非空 cell 同理）；报告反例即可 | **否**；分析器实现 |
| C3 决策遗漏 / complete | 完备性是相对输入域的义务：`∀x. Dom(x) ⇒ ∨ 叶子路径路径条件(x)`（或存在默认叶）；`Dom(x)` 来自 rule input 的 `<schema>`/dict、object-constraint 或 proof 层假设；SMT/枚举检查未覆盖区域 | **否**；域/义务放 proof 层（规则 `<schema>` 可复用） |
| 冗余行/不可达分支 | 检查某子节点/叶路径不可满足，或条件被前面兄弟覆盖（非 multiMatch 顺序语义下 `path` 为空）；输出相同且覆盖关系可检测 | **否**；分析器实现 |
| COLLECT 输出矛盾 / `multiMatch` | 现有 `multiMatch=true` + `aggregate`（`list/sum/avg/...`）表达收集；分析器检查同一输入下多个匹配叶的输出表达式是否满足目标聚合/互斥约束；`first` 是对顺序优先级的既有语义 | **否**；矛盾/约束是 proof 义务 |
| 输入/输出类型、精度、域 | `input/output` 的 `type` + `<schema>`（schema.xdef 支持 range/length/pattern/dict/precision/scale/oneOf 等）；单位/舍入/定义性属 proof 层类型系统，可挂 output/input 符号的 sidecar | **否**（Nop schema 已有字段类型/范围；单位等 proof 元数据侧挂） |
| 行级差分归因（新增/存量/消除） | 现有 XML 节点有可选 `id`/`label`/`leafIndex`/`SourceLocation`；节点以结构路径/谓词/输出规范化后作为键；若要保持稳定行身份，要求/沿用 XML 的 `id` 属性即可（分析可对无 id 节点给告警/以规范化路径兜底）；语义等价差分在规范化树/矩阵路径上做 | **否**；仅需证明层采用稳定 ID/规范化约定（可要求规则 id 必填作为规范或分析告警） |
| 公式复用与 Theorem | 公式可写成输出 XLang 表达式、`beforeExecute/afterExecute` XPL、XLib/Java helper；proof 层可建"命名公式目录"（id + 表达式 AST + 返回类型/单位/契约）供定理/场景引用，或引用 XLib 函数并声明契约 | **否**（proof 层公式目录/XLib 即可；不要求 rule.xdef 有 `<formula>`） |
| 变体/特性影响（新枚举值） | 输入 schema/dict 声明值域；扫描树/矩阵谓词中对该输入的常量引用/分支条件 + proof 层 `matchesOn/bindsFeature` 绑定；若谓词在有限 AST 内可判定，新值下路径覆盖/完备性可检查；若谓词藏在任意 XPL 里则降级为 UNKNOWN/盲区 | **否**（需 proof 层符号/枚举绑定；表达式可判定性另见下） |
| 场景/测试预言 | 现有 `RuleModel` 可由解释器/执行器直接求值 `RuleRuntime` 输入；场景 given/expect 可直接对 `RuleModel` 跑，无需新模型 | **否**（新增 scenario.xdef 是 proof 层可选择项） |

3. **那什么是在现有模型基础上真正达不到（或只能降级）的？** 要区分"规则表达/语义分析"与"元数据/工程便利"：

   - **任意谓词/输出表达式的可判定性**：现有 `rule.xdef` 的 `predicate` 是 `filter-bean`，但可退化到任意 `<expr>` XPL；输出是完整 XLang 表达式，可调用全局/Java/Bean 方法，`beforeExecute/afterExecute` 更是任意 XPL。对这些任意代码做 SMT/完备性/等价证明是**不可判定的**（不是树/矩阵不够，而是 XLang/XPL 全语言超出 20b 定义的封闭证明空间）。这不是加平表/新 rule DSL 能解决的；要在现有模型上分析时，必须识别表达式 AST 是否落在 Proof-XLang 白名单，超出则标 UNKNOWN/NOT-APPLICABLE/盲区，或引导作者改写到受限片段。没有任何新 `rule.xdef` 配置能让任意 XPL 变成可判定。
   - **模型自身不携带的语义义务/外部域**：规则只定义"输入→输出"的条件与值，不定义"业务上必须完整/必须互斥/输出须满足某监管上限/单位必须一致/字段定义性条件"。这些属于需求/分析义务，必须从 proof 层（spec 定理/object-constraint/feature/环境公理/分析配置）引入；例如"complete"不是规则缺少的属性，而是"在域 Dom 上不得落入无匹配"的定理。若没有显式域/义务，任何分析器都无法判定"遗漏"（会误报或漏报）。这需要**proof 层元数据**，但不需要新的 rule 模型字段。若确要让规则自描述，可在 proof 侧以 `analysis-obligation` 节点挂引用（仍非 rule.xdef 必需）。
   - **Excel 源表保真不在范围内**：分析层明确不使用 Excel，因此不存在"Excel 原表合并单元格/行列坐标丢失"的问题；XML 模型自身保留文件名/行号 SourceLocation、节点路径与可选 `id`，足以支撑语义级定位与行级归因。Excel 导入只是平台可选作者通道，不纳入本分析规范源。
   - **跨规则/跨语言符号的统一身份**：规则变量名是字符串，需与 ORM/xmeta/object-constraint/state-machine 字段对齐才能做类型/定义性/生命周期影响分析；现有 rule 模型只有 `type`/schema，没有到业务对象字段、状态机、API 的绑定。这是 proof 层 binding/sidecar 缺失，不是 rule 表达能力缺陷；用 `bind.overlay`/object-constraint 稳定 ID 引用即可解决。
   - **跨规则调用/决策依赖图**：规则之间若通过 task/xbiz/XPL 相互调用，影响分析需代码/流程绑定；现有模型没有"规则调用规则"一等边，可通过 task/xbiz 分析或 proof bind 补；不是决策树/矩阵问题。

4. **结论与建议**：
   - **不扩展 `rule.xdef`/nop-rule 引擎，也不新增平表决策表/公式 DSL**。分析层只消费 XML `RuleModel`（decisionTree/decisionMatrix + multiMatch/aggregate + input/output schema）；分析器实现路径条件抽取、矩阵单元枚举、SMT/有限域判定、差分归因与场景执行。
   - 只在 proof 层新增/完善：**分析义务与输入域**（可由 spec/object-constraint 提供）、**公式目录/契约**（命名 XLang 表达式或 XLib 引用，供定理/场景引用）、**符号绑定**（规则变量 ↔ 业务对象字段/枚举/状态）、**Proof-XLang 白名单**（对超出片段标 UNKNOWN/盲区）。
   - 提案中 decision table 的 `hitPolicy/complete/columns/rows` 若保留在提案文本中，应改写为"**分析义务/作者意图声明**（可挂在 proof 层）"，而非"现有 XML 模型无法表达业务规则所以必须新增的 DSL"。

### 4.6 状态机：优先复用 `state-machine.xdef` 和 `fsm-check`

提案 §6.4 的 `<state-machine>` 结构与 Nop 的 `state-machine.xdef` 已有 70% 重叠，但命名和语义细节不同：

| 提案 | Nop 现有 | 处置 |
| --- | --- | --- |
| `<state name="APPLIED" initial="true">` | `<state id="APPLIED" initial="true"/>`，根上 `initial` | 使用 Nop 的 `id`/根 `initial` |
| `<transition on="Disbursed">` | `event="Disbursed"` | 使用 `event` |
| `<guard>expr</guard>` | `<when>xpl-predicate</when>` | 使用 Nop `<when>` |
| `<assign field=... expr=.../>` | 无字段赋值语义；有 `<invoke>xpl</invoke>`、`actions="csv,name"`、entry/exit | 字段写效果是**新增证明层语义**（effect contract），不能伪装成 nop-fsm 原生行为；运行时如需执行，必须通过 nop-fsm 的 invoke/action 实现并另行计划 |
| `<invariant id=... expr=.../>` | 无子元素；WI16 约定 `meta.invariants`（xjson-map 数组） | 使用 `meta.invariants` 或 proof sidecar |
| `<property kind="ltl" fairness=...>` | 无 | 放 proof/spec 层，由证明引擎消费 |
| `unmatchedEvent="stay"` | `ignoreUnknownTransition="true"` 吞没 / false 抛错 | 使用 Nop 属性并遵循既有 fsm 语义（无匹配事件、守卫异常等结果类已钉死） |
| 结构化 `<and id>` 守卫 | `when` 是单个 XPL 谓词；合并靠 XML/x:override | 不建议先改 `state-machine.xdef`；用 proof AST 对 `when` 做合取项归一化，或只在证明层附加 guard 节点 |

另外，本仓 `fsm-check` 已实现：control 层 P1–P5（可达、无死锁、终态封闭、可终结、迁移 id 唯一）与 extended E1–E5（守卫完全/死迁移/首匹配遮蔽/may-reachable/终态吸收），并已有封闭 `verdict`、`approx`、`polarity`、`NOT-APPLICABLE` 等报告语义。提案的 C7、差分归因中的状态机部分应复用这些实现与口径；提案的 SMT 归纳/nuXmv 是新增的更强验证通道，可作为 proof backend 接入，但不应替代或重写既有 control/extended 层。

### 4.7 流程：用 nop-task / nop-wf，不自建 `flow.xdef`

提案 §6.5 的 `<flow>` 涉及 load/compute/decide/action/parallel/compensate/timeout/forEach 与读写集/路径证明。Nop 的对位是：

- **可执行逻辑流** → `task.xdef`（nop-task）：步骤 DAG、`choose/if/loop/fork/parallel/graph`、`when`、`retry`、`catch/finally`、`timeout`、`throttle/rate-limit`、`suspend/resume`、`saveState/persistVars`、`call-task/call-step`；xbiz mutation/query 可直接通过 `task:name`/`task:version` 绑定 task。
- **人工审批/人工操作流** → `wf.xdef`（nop-wf）：step/action/transition/assignment/join/on-signal/listener/due-time 等。
- 事务/权限/幂等/缓存通过 xbiz action 属性表达。

提案的读写集、`writes` 声明、action pre/post、字段生命周期、路径证明，应放在 proof 层并以 task step/action 的稳定 ID 关联；`task-check`/`wf-check` 已有结构检查面（步骤唯一、引用、DAG 无环、可达/无死锁/可终结等），扩展验证应沿用其 report 契约。提案的 `compensate` 与 nop-task 的 allowFailure/catch/finally 或事务装饰器语义需逐项对齐，不能假设 task 运行时会自动回滚。

### 4.8 契约：API 模型是对外接口中介；命令/事件/API 映射到 api/xbiz/xmeta

提案 §6.6 的 `<contract>` 包含 command/event/api/pre/post/errors/exposes。Nop 对应：

- **外部接口契约**：`*.api.xml`（`api.xdef`，ApiModel）定义 service/method/message/field，经 `/nop/templates/api` 生成 API 接口（4 变体）/SPI/Message Bean/xmeta/页面骨架。ApiModel 是外部契约的中间表示，可与 GraphQL/gRPC/proto 描述互转/投影：`GraphQLToApiModel`（GraphQL schema → ApiModel）、`ProtoFileParser`/`ProtoApiModelLoader`（proto3 → ApiModel）、`ProtoFileGenerator`（ApiModel → proto）；`ServiceSchemaManager.dumpProtoFile` 演示 GraphQL → ApiModel → proto。因此 proposal 的 `api`/接口 DTO 可直接由 `api.xdef` 承载，并可对外提供 GraphQL/gRPC 描述。
- **业务服务实现/暴露面**：xbiz 的 `<query>/<mutation>/<subscription>/<action>`，带 arg/return schema、auth、txn、tcc、maker-checker、cache、idempotent、task 绑定；对外可见性由 xmeta 的 `published/internal/insertable/updatable/not-pub/no-api/no-service` 等控制。命令可映射为 xbiz mutation 或 api.xml message；事件可用 xbiz subscription / 消息 bean / 平台事件/消息机制表达；提案的 MQ topic 与消费者影响分析属于分析/代码索引层，不应伪装成 api.xdef 字段。
- **契约语义扩展**：提案的 pre/post 条件、错误语义/可靠性（幂等/至少一次/补偿）、接口兼容性基线（C10）、外部消费者清单（`consumesTopic`/网关订阅）是新增分析能力；保留在 proof/analysis 层或注解，通过稳定 API/操作/消息 ID 关联，不重造 `contract.xml` 或第二套 API 模型。

建议删除 `contract.xml`，把命令/事件/API 定义迁入 `api.xml`/xbiz/xmeta；只把 API pre/post 条件、兼容性基线、外部消费者清单留在 proof/bind 层；API 模型转换能力直接复用 Nop 的 ApiModel ↔ GraphQL/proto 通路，不自己写转换器。

### 4.9 绑定：删除第二套模型-代码映射表

提案 §6.9 的 `bind.xml` 大量重复 Nop 的 model-first 约定：

- 从 `model/*.orm.xml` 生成 `_app.orm.xml`、实体、xmeta、xbiz、页面；`_gen/` 为强制覆盖生成物，无 `_` 前缀文件是保留层；扩展用 `x:extends`/Delta（`model-first-development.md`）。
- `api.xml` 生成 API/SPI/Bean，`xbiz` 的 `task:name` 将动作绑定到 task，state-machine 可直接内嵌于 xbiz。
- `xmeta`/`schema` 已承载字段约束、默认值、可见性、权限、UI 与转换；ORM 已承载表/列/字段映射。

因此 `bind.xml` 若保留，只应存**证明层补充信息**：证明元素 ID ↔ 手写方法/类/测试的显式锚点、`mode=runtime/generate/handwritten` 的证明口径、生成物哈希/漂移检查、代码注解 `@SpecBind` 的索引结果。持久化表列映射不要重复声明，直接引用 ORM 的 entity/column 名；代码索引能力复用本仓已有 nop-code 锚点/annotation ingest 与 `external:nop-entropy` 的代码符号体系（参见 `docs/design/fsm-proof-toolchain.md` §2 不重建 nop-code 代码索引）。

### 4.10 真正需要新增的层（建议边界）

下列内容 Nop 无对应物，可新增，但必须作为**证明/规格层**独立于 Nop 运行时 xdef：

1. `object-constraint.xdef`：复杂对象条件形状/定义性/适用性/跨字段不变量/变体条件/派生与状态约束；引用 ORM 实体字段与 xmeta prop 稳定 ID；投影到现有 validation 执行器（`ObjMetaBasedValidator` 钩子 / `validator.xdef` 生成 / `biz:Validator`），并供 proof 引擎做 C1/C4/C5/C14 与 SMT 检查。**这是本次分析新增确认的必要层**。
2. `feature-model.xdef`：特性树、组/约束、binding 到 ORM 字段+dict 值/xbiz/state-machine；输出 `FM`/`Bind` 给分析器；运行时开关与 `feature:on`/配置键显式映射。
3. `spec.xdef`（可拆 `theorem.xdef`/`property.xdef`/`scenario.xdef`）：定理/不变式/性质/场景；引用 Nop 模型元素与 Proof-XLang 表达式；`assumes`、策略顺序、业务确认人。
4. `change.xdef`（仅分析层）：intent、scope、asserts、语义版本、delta/layer 清单、组合状态；不进入 Nop VFS 运行时加载；与 Nop `_vfs/_delta` 多层映射。
5. `proof-bind.xdef` / 注解：证明元素到代码/测试/文档的证据锚点与验证记录；与现有 annotation ingest 对齐。
6. proof 静态语义 sidecar：单位、类型、`Option`、`requires/ensures` 对象契约、证明外标记、规则分析义务/命名公式目录；以命名空间扩展属性或独立 proof xdef 挂在 Nop 模型旁，避免给 ORM/xmeta/state-machine/rule 增加运行时无法理解的必需属性。**不新增平表 decision-table/formula xdef**（分析层 XML-only 直接消费 `rule.xdef`）。
7. 分析/推理/报告/查询平台：Proof-XLang proof profile 编译、类型/单位/定义性、SMT/模型检查、差分归因/放松分析/组合验证、Datalog 影响传播、MCP 工具与结论校验器；并扩展 Nop 侧 validation 适配器（若决定内嵌 `ObjectConstraintValidator` 钩子，需跨仓 plan-first）。

---

## 5. 建议的目标文件组织（把提案映射到 Nop 目录）

```text
model/
  app.loan.orm.xml                     # 数据库/实体：表、列、关系、字典（替代 domain.xml 的持久化部分）
src/main/resources/_vfs/{module}/
  orm/app.orm.xml                      # 运行时/生成链路（保留层/Delta 按 Nop 约定）
  model/LoanContract.xmeta             # 对象/字段 schema、mandatory/default、可见性/API 面
  meta/...                             # 若需要 xmeta/schema 对象/入参 DTO 定义
  dict/...                             # 枚举/字典
  biz/LoanContract.xbiz                # query/mutation/action、txn/auth/task/state-machine 绑定
  api/finance-loan.api.xml             # 对外 interface 契约（ApiModel；可转换 GraphQL/gRPC/proto）
  state/LoanLifecycle.fsm.xml          # state-machine.xdef（替代提案 state.xml）
  task/Repay.task.xml                  # nop-task 可执行流程（替代提案 flow.xml）
  wf/...                               # 仅人工审批流使用 nop-wf
  rule/PrepayPenalty.rule.xml        # nop-rule XML 决策树/矩阵；运行时求值 + 分析层规范模型
  validator/...                        # 可选：由对象约束投影生成的 validator.xdef/检查入口
  _delta/default/...  _delta/bankA/... # 运行时多 Delta 层（x:extends="super"；层序由配置）
proof/                                  # 新增分析层（不进入 Nop 运行时 VFS 加载）
  schema/object-constraint.xdef        # 复杂对象条件形状/定义性/适用性/不变量（必要新增）
  schema/feature.xdef  spec.xdef  scenario.xdef  change.xdef  proof-bind.xdef  proof-type.xdef
  schema/rule-obligation.xdef          # 可选：分析义务（complete/unique/域）仍可放 spec/object-constraint
  loan/object-constraints.xml          # 卡类型/字段条件定义性等
  loan/features.xml   theorems.xml   scenarios.xml
  loan/bind.overlay.xml                # 仅证明绑定/证据，不重复 ORM 列映射
  loan/rule-obligations.xml  formulas.xml  # 分析义务与命名公式目录（可引用 rule 元素/XLang AST）
  changes/CHG-2024-031/change.xml + *.delta.xml（分析包/layer 清单）
```

原则：**运行时事实只有一份**（Nop 模型：ORM 管 DB、API 管对外契约、xmeta/xbiz 管对象字段与动作、state/rule/task/wf 管行为），proof 层只存"证明需要的、运行时模型没有的"内容（含对象约束、分析义务/输入域、公式目录、feature、spec/scenario、change、proof 绑定），并通过稳定 ID 引用 Nop 元素；所有提案中的 `domain/state/flow/contract/bind` 示例都应先在 Nop xdef 中找到落点，找不到才申请扩展。对象约束优先在 proof 层定义，再以编译/生成方式投影到现有 Nop validation（`validator.xdef`/`ObjMetaBasedValidator`/`biz:Validator`）；规则分析直接消费现有 `RuleModel`（decisionTree/decisionMatrix）+ proof 层义务/公式，避免改平台核心。

---

## 6. 提案文本中需要直接修订的点（清单）

按优先级排列：

1. **§4.2**：更正为"Nop 支持 tenant + 多个 `_vfs/_delta/{layer}` 层，按 `delta-layer-ids` 顺序文件级 first-hit，选中层文件写 `x:extends="super"` 才与下层节点合并；单文件内 `x:extends="A,B"`/`x:gen-extends`/`x:post-extends` 后覆盖前；`x:override` 8 算子、`xdef:final` 禁覆盖；没有自动全层叠加、语义级 C11 冲突检测、结构化 provenance、scope、语义版本；`x:before/x:after` 未完整接线"。提案的 `Base⊕Δ` 映射到多层 Delta/继承链，C11/scope/语义版本/provenance 标注为分析层新增。
2. **§4.3–4.5**：将 "Formal-XLang" 改名为 "Proof-XLang（XLang 的受限可证明子集）"；声明 parser/AST 唯一来源是 Nop XLang（并引用 20a/20b/20c 既有分析与本仓 XLANG-EQ 语义表）；列出与 XLang 语义差异（`==`/`===` 走 xlangEq、整数溢出回绕、真值、日期函数、proof profile 扩展语法只存在于证明层）以及 20b 的白名单/对象调用契约/action 受限/证明外清单/语义表 SSOT 要求。
3. **§6.1**：删除独立 `<domain>` 作为事实源；**准确拆分**：实体/表列/关系/字典 → `orm.xdef`（数据库/持久化约束）；对象字段 schema/可见性/校验 → `xmeta/obj-schema/schema`；对外接口/命令/事件 → `api.xdef`（ApiModel，可转换 GraphQL/gRPC/proto）/`xbiz`/消息；动作/服务入口 → `xbiz.xdef`；**条件字段定义性/适用性/不变量/派生/状态约束 → 新增 `object-constraint.xdef`（§4.4）**，不要塞进 ORM/API 或只写成 XPL/Java。
4. **§6.1 + 平台 validation**：明确现有 validation（`xdef:check-*` 是 DSL 文档校验，`SchemaBasedValidator`/`ObjMetaBasedValidator` 是字段/CRUD 校验，`validator.xdef`/`biz:Validator` 是运行时 check 清单，`disp.xdef` 是 UI）不能表达条件对象形状；需要新增对象约束 DSL 并将其投影到现有 validation 执行器（适配/生成方式，改平台钩子走 plan-first）。
5. **§6.4**：状态机 XML 改为 `state-machine.xdef` 真实标签（`id`/`event`/`when`/`invoke`/`meta.invariants`/`ignoreUnknownTransition`）；明确 `<assign>` 是新增 effect 语义，Nop 运行时不原生执行字段赋值；`property/ltl` 移 proof 层；复用 `fsm-check` 的 control/extended 判定面与四态报告。
6. **§6.5**：删除 `<flow>` 新模型，可执行编排改 nop-task（task.xdef），人工流程改 nop-wf；读写集/契约/pre-post 仅在 proof 层声明；`compensate/timeout/parallel` 对齐 task 现有能力。
7. **§6.6**：删除 `<contract>` 新模型，对外接口/命令/事件映射到 `api.xml`/xbiz/xmeta/消息；说明 API 模型是对外契约中介，支持与 GraphQL/gRPC/proto 互转/投影；pre/post、可靠性/兼容性/消费者影响放 proof/分析层。
8. **§6.9**：删除 `bind.xml` 中重复的 ORM 表列/类映射；保留 proof 绑定叠加与验证记录；与 nop-code/annotation ingest 复用。
9. **§6.3**：说明分析层**不使用 Excel，仅以 XML `rule.xml`/`RuleModel` 为规范模型**；现有 XML `decisionTree`/`decisionMatrix`（ordered children + multiMatch + aggregate + input/output schema）已可表达业务规则并支撑提案的语义分析：C2/C3/冗余/行级差分归因/矩阵完备性由分析器基于 XML `RuleModel` 路径条件与单元覆盖判定，所需完备性/互斥/输入域/单位/定义性作为 proof 层分析义务/spec/object-constraint 提供；公式作为输出 XLang 表达式/证明层命名公式目录复用。不新增平表/公式 DSL，不扩展 rule.xdef；proof 谓词/输出必须限定到 Proof-XLang 受限 AST，超出标 UNKNOWN。
10. **§6.7/6.8/6.10**：明确这些是 proof 层新 xdef（spec/scenario/change，含 object-constraint/feature），不参与 Nop 运行时加载；证明等级与 `knowledge-report-v1` / `check-report-v1` 的字段映射必须给出；change 包映射到 Nop 多层 Delta（tenant + `_delta` layers + `x:extends="super"`）。
11. **§11.1**：技术选型中 "载体：Nop 平台的 XDef、XLang 与 Delta 合并机制" 改为明确分工：Nop 提供 XDef/XDSL、XLang parser/AST、运行时模型（ORM=DB、xmeta/schema=对象字段、api=对外契约并可转 GraphQL/gRPC/proto、xbiz、rule、state-machine、task/wf）、多 Delta 层与 XDSL 合并、代码生成与保留层、validation 执行器；分析层新增 proof xdef（object-constraint/feature/spec/scenario/change/公式目录/分析义务）、静态检查/SMT/nuXmv/Datalog/代码证据绑定；不要写"不采用 Nop 时自研轻量元模型"作为主要路线。

---

## 7. 风险与验收门槛

### 7.1 主要风险

1. **两套事实源漂移**：若保留 `domain.xml`/`flow.xml`/`contract.xml`/`bind.xml` 与 Nop 模型并行，任何字段/接口/表列变化都会产生双写不一致；这是比"少一点证明"更早发生的失败。
2. **语义冒名**：把提案的字段赋值、单位、定义性、Option、决策表完备性写成 Nop 原生能力，会导致运行时/证明工具链误判；必须区分"平台现有语义"与"分析层新增语义"。特别不要把 ORM 表列约束当业务对象约束，把 API DTO 当持久化模型，或把 `xdef:check-*` 当业务对象 validation。
3. **对象约束/validation 双轨**：若对象约束只在 proof 层、运行时另写 XPL/Java 校验，两边语义会漂移；必须让同一 `object-constraint.xdef` 成为规范源，运行时经生成/适配执行并加一致性测试。
4. **分析义务/输入域缺失导致误判**：规则只定义条件→输出，不定义"必须完整/互斥/输出上限/单位/字段定义性"；若 proof 层不显式给出域与义务，遗漏/冲突分析会误报或漏报。分析器必须把义务/域作为一等输入并在报告中注明；忽略域而宣称"完备"不可接受。
5. **受保护区域改动**：`state-machine.xdef`、`xdef.xdef`、`xdsl.xdef`、`api.xdef`、`rule.xdef`、`schema.xdef`、validation/CRUD 钩子等属框架核心/protected area，扩展前必须按仓内 policy 走计划与独立评审；优先用 `x:extends`、生成投影或 proof sidecar，不直接改平台 schema。
6. **Delta 语义误用**：运行时漏写 `x:extends="super"` 会整文件替换且不报错（`delta-customization.md` 已列为常见坑）；分析层必须按 Nop 多层/继承顺序归约，不能把这种运行时替换误当成"增量合并"，也不能假设同层多个独立变更自动叠加。
7. **报告/等级割裂**：提案的证明等级若不映射到既有 `knowledge-report-v1`/`check-report-v1` 的 `epistemic/verdict/approx/polarity`，会导致既有 gate 无法消费，或产生"两套 PROVED"。

### 7.2 进入实现前的验收问题（建议作为评审 gate）

- [ ] 每个提案模型都能在本文矩阵中找到落点：要么指向一个现有 Nop xdef 的确切元素/属性，要么明确标为"proof 层新增 xdef"；没有未定归属的模型。
- [ ] **Delta 多层验证**：能复现 Nop `tenant → delta-layer-ids 顺序 → base` 与 `x:extends="super"`/单文件继承链的归约结果；分析层 `mergeDelta` 与 Nop 行为做差分测试（至少覆盖多层命中、缺 `x:extends` 整文件替换、`x:override` 算子、`xdef:final` 拒绝覆盖）。
- [ ] 所有 Nop 运行时 XML 示例能通过与对应 `.xdef` 的校验（先用 `tools/xdsl-loader.mjs` 或 Nop loader 做最小装载验证），不再出现提案自定义但 Nop xdef 不认识的属性伪装成运行时属性。
- [ ] 所有证明表达式都由 XLang parser 解析到 AST，且有 proof profile 白名单与拒绝原因；不维护第二套表达式 parser；Proof-XLang 语义表覆盖既有 `XLANG-EQ-01..07` 与扩展规则。
- [ ] **ORM/API/对象约束边界验收**：ORM 只承担表列/实体约束；API 模型示例可经 `ProtoFileGenerator`/`GraphQLToApiModel` 等通路验证 GraphQL/gRPC/proto 转换或转换可行性；对象约束（金卡条件定义性/禁止定义/不变量）有独立 `object-constraint.xdef` 示例，并验证其可投影到现有 validation（运行用例：通过/违例/错误码/severity）且静态检查有对应结论。
- [ ] **rule 边界验收（XML-only）**：直接以 XML `RuleModel`（decisionTree/decisionMatrix + multiMatch + aggregate + input/output schema）跑通理解/路径条件抽取、C2/C3/冗余/矩阵单元覆盖/行级差分分析用例；证明输入域与完备/互斥义务显式声明并可追溯到 proof 层；对超出 Proof-XLang 的 `<expr>`/XPL 表达式正确输出 UNKNOWN/盲区而非冒充 PROVED；不新增 rule 模型字段、不依赖 Excel 即完成上述能力。
- [ ] 证明报告字段与 `docs/design/knowledge-surface-epistemics.md` / `docs/design/fsm-proof-toolchain.md` 的 report schema 有明确映射表；`gateDecision` 的阻塞语义不被绕开。
- [ ] 不重建 nop-code 代码索引：代码影响/绑定走既有锚点/annotation ingest 与 nop-code 能力；`bind` 仅保留证明叠加。
- [ ] 新 xdef 的 owner、放置路径、与 Nop 模型引用方式（稳定 ID）写清，并登记到文档索引；涉及平台 schema/validation/rule 引擎的扩展走 plan-first。

---

## 8. 后续建议（按顺序）

1. **先修提案文本中的事实表述**（§4.2、§4.3、§6.1、§6.3–6.6、§6.9、§11.1），把"复用 Nop 既有 DSL"从口号变成逐模型映射；本报告 §2.4/§2.5/§3/§4 可直接作为修订依据。
2. **再把 proof 层 xdef 与 Nop 运行时模型做联合样例验证**：用提案的贷款/卡域样例，分别写出真实可装载的 ORM/xmeta/xbiz/api/state-machine/task/rule 文件 + 薄 proof object-constraint/feature/spec/change/公式目录文件，跑通 `xdsl-loader` / Nop loader、`fsm-check`/`task-check`/`wf-check`，并用 Nop validation 执行器跑对象约束投影用例、用现有 `RuleModel` 跑规则路径条件/SMT 完备性与行级差分用例；用实测暴露剩余缺口，再决定是否扩展平台 xdef/validation/rule。
3. **最后才决定新增证明引擎的边界**（SMT/nuXmv/Datalog/类型/单位/定义性/决策表完备性），并复用既有 `knowledge-report-v1` 报告信封与 gate；任何需要改 Nop 平台 schema、validation 或 rule 引擎的部分单独立计划、独立评审（protected area）。

---

## 附：一页速查

| 提案里的东西 | 在 Nop 里用什么 | 结论 |
| --- | --- | --- |
| XDef/XML 载体 | `xdef.xdef` + `xdsl.xdef` | 复用 |
| Base⊕Δ 多层叠加/C11/scope/semver/provenance | `_vfs/_delta` 多 layer（tenant → `delta-layer-ids` 顺序）+ `x:extends="super"` + `x:override`；C11/scope/semver/provenance 分析层新增 | **复用多层机制** + 纠正 + 新增 |
| Formal-XLang | XLang parser/AST + `Proof-XLang` profile/静态语义；此前 20a/20b/20c 分析 + XLANG-EQ 语义表 | 复用 AST，不新造 parser |
| `domain.xml`（实体/字段/枚举） | ORM `orm.xdef`/`entity.xdef`/`dict.xdef`（DB/实体）+ `xmeta/obj-schema/schema`（对象字段/校验）+ `xbiz`（动作/服务） | 删除平行模型 |
| 复杂对象条件约束（金卡字段才定义/必填/禁止） | 无专用语言；新增 `object-constraint.xdef`（条件定义性/适用性/不变量/变体），投影到现有 validation（`SchemaBasedValidator`/`ObjMetaBasedValidator`/`validator.xdef`/`biz:Validator`） | **必要新增** + 复用执行器 |
| `feature.xml` | 无（`feature:on` 只是加载期条件剪枝） | 新层 |
| `rule.xml` 决策树/矩阵（XML-only） | `rule.xdef` + nop-rule（decisionTree/decisionMatrix；multiMatch+aggregate；input/output schema） | **直接复用**；分析器直接从 XML 模型做 C2/C3/冗余/行级归因；不需扩展 rule 模型；不使用 Excel，不新增平表/公式 DSL |
| `state.xml` | `state-machine.xdef` + nop-fsm + `fsm-check` | 复用主结构；effect/property 证明扩展 |
| `flow.xml` | `task.xdef`（可执行）/ `wf.xdef`（人工） | 删除平行模型 |
| `contract.xml` | `api.xdef`/`*.api.xml`（对外接口，可转 GraphQL/gRPC/proto）+ `xbiz.xdef` + `xmeta.xdef` + 消息 | 删除平行模型；契约语义分析层新增 |
| `spec.xml`/`scenario.xml` | 无原生；本仓 proof 报告/知识面认识论 | 新层，对齐报告枚举 |
| `bind.xml` | model-first/`_gen`/保留层/xbiz/xmeta + nop-code/注解 | 只保留证明叠加 |
| `change.xml` | 无原生（运行时用 Nop 多 Delta 层/继承链） | 仅分析层新增 |
| `query` | 本仓 KMS/MCP/代码锚点 | 复用分析平台 |

