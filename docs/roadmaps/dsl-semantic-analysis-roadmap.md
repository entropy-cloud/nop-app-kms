---
audit-rounds: 0
---

# DSL Semantic Analysis Roadmap

> Source: `docs/design/nop-dsl-semantic-analysis.md`（架构权威：Nop xdef/DSL 概念体系为中心，8 组 DSL-agnostic 语义原语 + 6 个引擎）；四路独立穷举调研（X-01…X-41、22 flux 家族、后端非 CRUD 消费信号、现有 KMS 覆盖清单）
> Related: `docs/design/business-semantic-core.md`（E5/E6 可选判定后端，非中心格式）；`docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` §3.5 与附录 A（xdef 实测命令）；`docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`；`docs/roadmaps/erp-change-impact-roadmap.md`（13/13）；`docs/roadmaps/analysis-capability-supremacy-roadmap.md`
> Nature: 全部为**未勾选工作项**。每项对应一个 2–6 阶段独立 plan、单一结果面（plan 按 WI 立项时创建于 `docs/plans/dsl-semantic-analysis/`）。

## Architecture Baseline (binding)

1. **中心是 Nop DSL 概念体系**：第 1 层以真实 xdef 为元模型权威，新建独立的 xdef 元模型加载 + xtend 合并引擎（`tools/xml-loose.mjs`/`tools/xdsl-loader.mjs` 当前仅为子集原型：忽略全部 `x:*` 属性、11 个 `TYPE_SPECS`、无合并逻辑、无 std domain 注册表）；第 2 层 8 组 DSL-agnostic 原语（P1–P8，规范 `SubjectId` 连接键见设计 §3.0）；第 3 层 E1–E6 只按原语工作；第 4 层统一判定与证据。
2. **引擎独立于具体 DSL**：新增 DSL 只改「DSL → 原语」绑定表与设计 §4.1 专有元数据归位，不改引擎。不新建「DSL → 自造 JSON」中心格式、第二套 MC 注册表或并行报告信封；`business-semantic-core` 是 E5/E6 可选判定后端。
3. **JS 能力边界诚实**：JS 覆盖结构/声明/字面量/类型域/静态可求合并；XPL 求值（`x:gen-extends`/`x:post-extends`/`xdef:check-require.condition`）、Java transformer/parser、运行期授权落地标 `UNMODELED`/`unprovable`/`approx` 与分母，除非 WI10 平台侧事实导出启用。
4. **权威与保护面**：MC-01..09 与 `tools/fsm-lib/semantics.mjs` 为既定权威，JS 新判定作扩展、分歧登 issue；`field-observability` 五条件否定门独占「CRUD-only」否定；`analysis-denominator-v1` 七值处置独占分母。`analyzed/` 为 protected research-only，仅经既有 pipeline 写；本 roadmap 新增工具输出落 `tools/data/` 或 `_tmp/`（确定性、无时间戳、pipeline 测试随对应 WI 交付），不触碰 `packages/kms-search` 与并行 roadmap 产物；ERP/entropy checkout 只读。

## Corpus Baseline (measured, ERP HEAD `c889aab2f`)

- 权威 DSL 规模：117 `.xdef`（复算命令见 `docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` 附录 A）；19 `model/*.orm.xml` / 368 实体 / 1,652 字段 / 1,208 relations；736 `.xmeta`；736 `.xbiz`（220 mutation / 195 `<source>` / 384 `<arg>` 全 `id`×192+`svcCtx`×192 / 192 `<return THIS_OBJ>`）；738 `.view.xml`（368 `_gen` + 370 手写 / 242 `x:override=replace` / 2,121 `@mutation:` / 1,885 `@query:`）；856 `.page.yaml` / **31 `.flux.yaml`**（无 `.flux.json`）/ 345 runtime `*.page.json`（7,040 `${}`、1,333 `selection`、343 `visible`、1,308 唯一 `@mutation:`、255 `dict`）；107 `.fsm.xml`（4 手写 + 103 生成）/ 244 Java `*StateMachine.java` / 500 Processor Java / 24 Java `@BizAction`；300 `.dict.yaml` / 187 `.i18n.yaml` / 58 `.action-auth.xml` + 39 `.data-auth.xml` / 26 `.xpt.xml` / 12 `.batch.xml` / 4 `.xwf` / 32 `_delta`（4 生产）/ 57 三方言 `_create_*.sql` / 372 `_init-data` CSV / 31,495 `_cases` CSV / 1148 `x:gen-extends` 文件。`.task.xml`/`.wf.xml`/`.rule.xml`/`.prompt.xml`/`.sql-lib.xml` = 0（`NOT-APPLICABLE(0 inputs)`）。
- 已知实测事实（供验收，不得编造）：`analyzed/erp-model/consistency-report.json` MC-01..09（MC-06 107 FSM / 237 状态值 / **101 out-of-dict** + 142 findings；MC-01 24,576 字段 / 2,499 info；MC-05 1,421 info；MC-02 9,000 props / 0 findings）；`tools/data/{derived-family,shadow-entities,layout-override}-report.json`（3,312 派生槽 / 113 影子→23 / 241 replace 布局，241 vs 242 归因 `ErpMdMaterialCategory.view.xml:71,87`）；`analyzed/erp-string-bindings/report.json`（636 边 / 141 inject 行 / 122 目标，1 `nopWorkflowManager` 4 边 unresolved；195 `<source>` 仅 7 个 `entity.<field>`）；`tools/wi7-resource-deps-report.mjs`（29,673 边 / `DELTA_OVERRIDE 4` / 30 of 32 `_delta` 文件超出后缀）；`analyzed/erp-runtime/runtime-analysis.json`（345 页 / 15 角色 / dev-profile 权限空 / NopActuator 500）；`erp_qa_spc_sample.RANGE` 跨方言漂移（`oracle`/`postgresql _create_erp-qa.sql:368` 与 `module-quality/model/app-erp-quality.orm.xml:831` 存在、mysql 缺失）；`sal-approval.fsm.xml` vs 生成 `ErpSalOrderApprovalStateMachine.fsm.xml` `stateProp` 分歧；`ErpCsTicket.progress` CRUD-only vs `lastEscalationAt`/`escalationCount` 业务活跃。

## Work Item Status

### M1 — xdef 元模型、xtend 合并与语义原语基座（第 1–2 层）

- [x] WI1 xdef 元模型加载器与 std domain 注册表 (Autonomy: plan-first; Deliverable: 新建 xdef XDefNode/XDefinition 元模型加载（覆盖 `xdef.xdef:25-70` 的 `xdef:name/ref/default-extends/base/check-ns/prop-ns/allow-unknown-std-domain/transform/parser-class/order-attr/bean-*`）+ std domain 解析 + `x:validated`/`x:dump` 预合并输入识别；对 117 权威 xdef 全量加载一致性测试；deps: none)
- [x] WI2 xtend 合并引擎与语义视图节点图 (Autonomy: plan-first; Deliverable: 按 `xdsl.xdef:20-35,57-73` 实现精确合并链（`x:extends` 列表 + `x:gen-extends` + `x:post-extends`）与 `x:override` 封闭枚举（须对照 entropy `io.nop.xlang.xdef.XDefOverride` 实际枚举逐项核验，不预设列表完整）、`x:key-attr`/`x:id`/`x:before|after`/`x:abstract`/`x:final`/`x:virtual`/`x:inherit`/`x:prototype`/`x:default-override`、`_delta/<layer>` 层叠；产出 `tools/data/dsl-semantic-view/` 确定性语义视图与 P1 `SubjectId`/溯源不变式；XPL 生成节点与未支持操作符标 `UNMODELED` + 分母；ERP 242 `replace` / 32 `_delta` / 1148 `x:gen-extends` 一致性夹具；deps: WI1)
- [x] WI3 P1–P8 原语绑定表与统一事实模型 (Autonomy: plan-first; Deliverable: 按设计 §3.0 `SubjectId` 契约与 §4/§4.1 绑定表，把已登记 DSL 映射到 P1–P8 并产出统一事实模型；P3 本阶段仅登记字面量/候选边（标 `heuristic`），完整跨文件解析归 WI5；专有元数据逐项归位或进 `UNMODELED` 清单；含 `NOT-APPLICABLE(0 inputs)` 与 pipeline 测试；deps: WI2)

### M2 — 声明/派生与引用引擎（E1 + E2）

- [x] WI4 E1 声明一致性与派生/影子引擎 (Autonomy: plan-first; Deliverable: 在 P1/P2/P4 上实现生成列存活、四层 `Default/Mandatory/Precision/Domain` 一致、`overwritePolicy` 映射与静默丢弃、`Derives` 9 件齐备/陈旧、`Shadows` 主实体差集、`propId` 稳定性、三方言 DDL 列集/类型（复现 `erp_qa_spc_sample.RANGE`）；与 MC-01..09 交叉对账不重写；deps: WI3)
- [x] WI5 E2 引用完整性与分辨率分层引擎 (Autonomy: plan-first; Deliverable: 完成 P3 跨文件 VFS 解析与四类 `Ref` 的悬空/多义/跨模块/环检测；分辨率分层强制 `measured literal / heuristic name-match / unresolved`；具体绑定覆盖 `inject`→bean/class/method、`@mutation:`/`@query:`→生效动作、`selection`→已发布字段、`x:gen-extends`→xlib tag、`@i18n:`/`dict`/config key、`data-source.dependsOn`；deps: WI3, WI4)

### M3 — 使用与多表示引擎（E3 + E4）

- [x] WI6 E3 七通道 ERP 扫描器与 CRUD-only / business-active 分型 (Autonomy: plan-first; Deliverable: 实现 `field-observability` 七通道只读 ERP 扫描器替换自报 `hitCount`；按 S0–S11 信号阶梯（非生成 Java accessor codegraph `approx:upper`、`<source>` `entity.<field>`、`inject`→Processor/FSM、FSM `stateProp`、dict、view `@mutation:` 超 CRUD 集、batch/xpt/xwf/seed/`_cases`、`feat:featId`）分型 `crud-only | business-consumed | dead-candidate | unknown`；**单通道零命中不得推出 CRUD-only**，未过五条件否定门强制 `unknown`；产出有向影响链与六轴字段证书；deps: WI4, WI5)
- [x] WI7 E3/E4 参数、表达式与多表示一致性 (Autonomy: plan-first（`<source>` AST 部分需双 agent 裁决）; Deliverable: 在 P2/P3/P5 上实现 Java `@BizAction`（24 处）参数声明-消费、`<return>` schema vs 脚本 return、`.xpt.xml`/`.batch.xml` 字段引用、多表示规范投影差分、`${}` 自由变量与 `visible/disabled/condition` 字面域、控件契约相容（`pickerSchema`/validation/precision/maxLength/AMIS 惰性动作）；`<source>` AST 超字面量分析须先过双 agent 裁决；deps: WI6)

### M4 — 状态/权限/守恒与覆盖引擎（E5 + E6）

- [x] WI8 E5 状态轴四向与 FSM↔UI/Java 对账 (Autonomy: plan-first; Deliverable: 在 P2/P6 上实现 `stateValueType`/`ignoreUnknownTransition` 参与的状态域四向一致、可见性谓词 ↔ 迁移来源态、`<var>`/`<when>` 字段绑定、手写 vs 生成 FSM `stateProp` 分歧、244 Java `*StateMachine.assertCan*`/`transitions()` 与 `.fsm.xml` 矩阵差分；委托 `tools/fsm-lib/semantics.mjs`；deps: WI4, WI7)
- [x] WI9 E5 权限暴露与业务守恒判定 (Autonomy: plan-first; Deliverable: 在 P7/P2 上实现 58 `.action-auth.xml`+39 `.data-auth.xml` ↔ xbiz `<auth>` ↔ sitemap ↔ 按钮 `@mutation:` ↔ xmeta `<prop><auth>` 交叉，显式标 `unprovable(auth-enforcement)`；凭证借贷、BOM、seed 入域、config key DSL 消费与 STRICT 错误、跨层业务不变量；有限域约束可挂接 `business-semantic-core` 四值 verdict/witness 重放/MUS，不可表达者 `skipped(non-projectable)`；deps: WI8)
- [x] WI10 E6 全量分母、覆盖门与变更六态收敛 (Autonomy: plan-first; Deliverable: M1–M4 全部引擎输出接入 `analysis-denominator-v1` 七值处置与 `coverage-check-v1` 严格门，`NOT-APPLICABLE`/`skipped`/`UNMODELED` 统一映射不新增处置类别；`knowledge-report-v1` 四通道与 `semantic-*-v1` 共存边界登记；按 P1–P8 + `P4.revisionRef` 原语 diff 驱动变更六态与 git 真值召回基准（分开计分）；产出「某字段在八组原语上的完整判定」单一入口；deps: M1–M4 全部)

### M5 — 平台侧可选增强（正交，非前置）

- [x] WI11 平台侧类型通道与 xdef 描述式校验增强（entropy 侧，需双 agent 裁决）— **honestly-deferred（裁决完成，实现延期）** (Autonomy: plan-first + dual-agent adjudication gate; Deliverable: 双独立子 agent 裁决（adj-wi11-a / adj-wi11-b，记录 `docs/discussions/2026-12-28-wi11-dual-agent-adjudication-close-deferred.md`）共识 **CLOSE-DEFERRED**：裁决门即本 WI 的 KMS 侧交付物——entropy 侧类型通道（§3.5 统一 ArgModel / 静态 `defaultValue`/`normalizedValue` / `XLangASTParser`+`TypeInferenceProcessor` additive 事实表；可选 `xdef:check-require` 描述式改写 + `check-ref` 补齐）今日不改变任何已发布 verdict（e1–e5 全部 violated 均不依赖该通道），仅可收敛的 `UNMODELED(xpl-generation)` 与 `bizmethod-surface`（≈2,197）为诚实终态登记（e6 legacySweep 16 项零 UNCLASSIFIED）；交付物属 entropy checkout、不在本仓库治理面（Hard Rule 8/6），M5「正交，非前置」+ 依赖图虚线边已声明。**Reopen triggers**：entropy 侧 additive 事实表落地并接入 `analysis-denominator-v1`；或该表被 KMS 引擎实际消费过 `coverage-check-v1`；或出现需 `<source>` 类型事实的真实分析问题。在此之前 WI2/WI5 相关处置维持 UNMODELED / watch-only。deps: `docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` §3.5)

## Dependency Graph

```mermaid
graph TD
  WI1[WI1 xdef元模型+std domain] --> WI2[WI2 xtend合并+语义视图]
  WI2 --> WI3[WI3 P1-P8绑定+事实模型]
  WI3 --> WI4[WI4 E1 声明/派生]
  WI3 --> WI5[WI5 E2 引用分层]
  WI4 --> WI6[WI6 E3 七通道/消费分型]
  WI5 --> WI6
  WI6 --> WI7[WI7 E3/E4 参数/表达式/多表示]
  WI4 --> WI8[WI8 E5 状态轴]
  WI7 --> WI8
  WI8 --> WI9[WI9 E5 权限/守恒]
  WI4 --> WI10[WI10 E6 分母/变更收敛]
  WI5 --> WI10
  WI6 --> WI10
  WI7 --> WI10
  WI9 --> WI10
  WI11[WI11 平台侧增强+裁决] -.-> WI10
```

## Cross-Cutting

- 引擎只消费设计 §3 的 8 组原语与 §3.0 `SubjectId` 契约；新增 DSL 仅改 §4/§4.1 绑定，不改引擎。禁止新建「DSL → 自造 JSON」中心格式、第二套 MC 注册表或并行报告信封。
- 每条判定声明 DSL 绑定、标准连接键、泛型算法、`provenance`/`epistemic`、四值 verdict、封闭 reason、精确分母与七值处置；`violated` 必带可重放 witness，`unprovable`/`skipped` 禁带 witness。
- `analyzed/` 只读经既有 pipeline；本 roadmap 新增工具输出落 `tools/data/dsl-semantic-view/` 或 `_tmp/`，随每个 WI 交付确定性 pipeline 测试；ERP/entropy checkout 只读；`packages/kms-search` 与并行 `analysis-capability-supremacy` 产物不触碰。
- 与 `analysis-capability-supremacy-roadmap.md` 分工：后者建设判定能力本体（语义核/证书/覆盖门），本 roadmap 建设**基于真实 xdef/DSL 概念体系的统一语义视图、原语绑定与跨层引擎**，消费其能力而不复制。

## Deep Audit Record

（roadmap 级 mission deep-audit 未派发：audit-rounds: 0；每个 WI 均经独立 plan 级 closure audit（WI1–WI10 十份审计记录见 `docs/audits/2026/`），WI11 以双 agent 裁决（`docs/discussions/2026-12-28-wi11-dual-agent-adjudication-close-deferred.md`）关闭。如需 mission 级 deep audit，按 `docs/age-guides/audit-execution.md` 另派。）
