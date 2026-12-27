---
audit-rounds: 0
---

# DSL Semantic Analysis Roadmap

> Source: independent four-angle deep research (2026-12-27) — exhaustive cross-DSL check catalog (X-01…X-41), flux/view/runtime semantics (22 check families + exact corpus counts), backend non-CRUD business-usage semantics, coverage inventory against MC-01..09 and all existing KMS tools, and architecture adjudication of "port semantic core onto xdef vs DSL adapter".
> Related: `docs/design/business-semantic-core.md`（semantic-input-v1 / 10 closed kinds / 6 engines / 4-value verdict）；`docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` §3.5（统一 ArgModel / 函数对齐）；`docs/discussions/2026-12-27-0900-dual-agent-adjudication-wi4-wi5.md`（WI4 字面量级裁决 / WI5 join-only 裁决）；`docs/roadmaps/erp-change-impact-roadmap.md`（已完成 13/13）；`docs/roadmaps/analysis-capability-supremacy-roadmap.md`；
> Nature: rows below are **unchecked work items**, not delivered facts. Every WI is sized for one 2–6-phase plan with one result surface.

## Architecture Decision (binding for all WIs below)

1. **Do NOT port `tools/semantic-core/` onto a new `/nop/schema/semantic-core.xdef`.** Evidence: `XDefConstraintValidator.java:76-81` throws `ERR_XDEF_CHECK_NOT_IMPLEMENTED` on `xdef:check-ref` (8/10 constraint kinds need declared-field/enum ref checks); `xdef:check-require` executes XPL (`:170-196`), breaking no-eval; `XplStdDomainHandlers.java:144,287` compiles expressions to `IEvalAction`/`IEvalFunction`, not canonical no-eval AST; Java `IGenericType`/`TypeInferenceProcessor` defaults to `ANY_TYPE` with implicit coercions, conflicting with `business-semantic-core.md` §3 strict no-implicit-conversion; Java `NopException` error model cannot produce byte-identical `semantic-validation-v1`/`semantic-verdict-v1`/`semantic-analysis-v1` with `exprHash`/`runId`. A port would reimplement `validate.mjs`+`types.mjs`+`verdict.mjs` in Java while *losing* no-eval, canonical hashes and witness replay — strictly dominated.
2. **Keep semantic-core as the closed formal decision core; add a deterministic, join-only DSL projection seam** (`tools/project-dsl-semantic-input.mjs` → `semantic-input-v1` / `semantic-assembly-input-v1` + provenance sidecar + `projection-manifest.json`). Deny non-projectable DSL constructs as `skipped(non-projectable | unsupported-expression)` with closed reasons (`business-semantic-core.md:148`); never invent fields, coerce `warn→unknown`, or fabricate `modeled`. Witness replay stays against projected `canonicalIR` only; sidecar maps `constraint.id → file:line`.
3. **DSL-native checks stay KMS JS join-only over `analyzed/` + committed ERP HEAD (`git show`/`existsSync`), no `packages/kms-search` XDSL parsing, no LLM, no Java/XPL evaluation.** Where a check needs XPL AST semantics or Java source-level types (X-12/X-13/X-14, `<source>` type analysis), the **platform-side path** is entropy `XLangASTParser` / `TypeInferenceProcessor` with unified ArgModel (§3.5), exported as an additive offline fact table; **any KMS-side source parsing requires a fresh dual-agent consensus ruling** exceeding WI4 condition 1 (`docs/discussions/...:15`) and `fsm-proof-toolchain.md:22`.
4. **Single source of truth:** MC-01..09 remain the authoritative structural-check registry in `check-model-consistency.mjs` (extend via registry entries, never fork); `fsm-lib/semantics.mjs` owns FSM step semantics (`engines/fsm.mjs` delegates); `analysis-denominator-v1` seven-value dispositions absorb all new denominators; `business-semantic-core.md` is the sole normative authority for the 10 formal constraint kinds and 4-value verdicts.

## Corpus Baseline (measured, ERP HEAD `c889aab2f`, `*/src/main/resources/_vfs`)

- Authoritative sources: 19 `model/*.orm.xml`, 368 ORM entities, 1,652 field names, 1,208 relations, 293 dict refs, 300 `.dict.yaml`, 736 `.xmeta`, 738 `.view.xml` (368 `_gen` + 370 handwritten; 242 files / 479 `x:override="replace"`), 856 `.page.yaml`, **31 `.flux.yaml`** (NOT `.flux.json` — flux JSON materialization is `*.page.json` from `/r/PageProvider__getPage`, 345 files in `analyzed/erp-runtime/pages/`), 107 `.fsm.xml` (4 handwritten + 103 generated), 187 `.i18n.yaml`, 58 `.action-auth.xml` + 39 `.data-auth.xml`, 26 `.xpt.xml`, 12 `.batch.xml`, 4 production `_delta` (32 incl. test). `.task.xml`/`.wf.xml`/`.rule.xml`/`.prompt.xml`/`.sql-lib.xml` = **0**.
- Runtime captured facts: 345 flux page JSONs, 69 `type` tokens, 7,040 `${...}` expressions, 3,880 `onClick`, 1,333 `selection`, 343 `visible`, 6,218 `required:true`, 1,308 unique `@mutation:` ops, 673 `@query:` ops, 255 `dict` names, 33,696 `sourceOnly` / 1,300 `resolvedOnly` / 1,137 `changed` i18n keys, 31 flux twins, 9 `getPageSource` failures. **No browser activation hits, no request/response payloads, no NopActuator (HTTP 500), dev-profile permissions empty (345/345)** — all `auth` checks must label dev-profile limits honestly.
- Existing coverage (do not duplicate): `MC-01..09` (`24,576` view fields, `9,000` xmeta props, `220` actions/`192` args, `443` dict refs, `1,421` CRUD info findings, `1,250` label-mismatch + `1,170` substring, `107` FSM models / `237` state values / **101 out-of-dict** + `142` findings (38 error/103 warn/1 info) — highest-yield measured backend join, `157` modules, `2` BOMs, `2` voucher templates); `fsm-check` S1–S5/P1–P6/I1–I3/E1–E5; `check-config-keys` 433 keys / 56 zero-consumer; `check-arch-patterns` PROC-01..03; `code-impact` reverse/multi-hop calls; `ingest-string-bindings` 636 edges; `build-artifact-graph` 103,040 nodes/183,117 edges (`calls 88,112`, `derives-from 77,311`, `displays 14,119`, `validates-by-dict 395`, `grants 220`, `injects 141`, `nop_resources`/`nop_resource_edges` = 0); `model-surface-report` 3,312 derived slots/113 shadows→23/241 replace layouts; `change-plan`+`change-recall-benchmark`; `customization-qa`; `ingest-resource-deps` 29,673 edges (`DELTA_OVERRIDE 4`, `FLOW 0`, `EXPR_REF 0`; 30/32 `_delta` files outside adapter suffixes); `cast-erp-knowledge-objects` 1,553/3,342; `semantic-core` 5 commands; `field-observability` certificate/gate machinery (no ERP scanner); `validate-draft` 8 predicates.
- **Backend business-usage ground truth (measured, decisive for WI4/WI5):** ERP `.xbiz` has 220 `<mutation>` / 0 `<query>`/`<action>`; 195 have `<source>`, 192 `<return><schema bizObjName="THIS_OBJ"/></return>`, and **384 `<arg>` = exactly `id`×192 + `svcCtx`×192 — zero domain business parameters in xbiz**. Only 7 distinct `entity.<field>` identifiers appear across all 195 `<source>` scripts (`approveStatus` 80 / `id` 69 / `approvedBy` 48 / `approvedAt` 48 / `docStatus` 20 / `code` 10 / `createdBy` 1); 112 scripts are pure `inject(...)` delegation (126 contain `inject`, 141 lines / 122 targets, 121 resolved, 1 platform-only `nopWorkflowManager` with 4 unresolved edges). **195/220 mutations are workflow-status orchestration; domain business logic lives in Java BizModels/Processors (500 `/service/processor/*.java`, 244 `/service/statemachine/*.java`, 24 Java `@BizAction`/`@BizMutation`).** Consequently: (a) xbiz-arg-consumption checks are vacuous on xbiz and must target Java BizModel methods; (b) field business-consumption classification (WI4) must use signal ladder S0–S11 — generated CRUD substrate / ORM+xmeta+view display / non-generated main Java accessor calls via codegraph (`ErpCsTicket`: 41 distinct accessors called from 235 non-gen main calls, 42 zero-caller; `progress` is CRUD-only while `lastEscalationAt`/`escalationCount`/`lastEscalationLevel` are business-active) / `<source>` `entity.<field>` / `inject`→Processor/FSM chain / FSM `stateProp`/guard/dict / dict validation / view `@mutation:` beyond 30-name `PLATFORM_CRUD_ACTIONS` / workflow+batch+report / seed+`_cases` CSV headers / `feat:featId`→TC; (c) **zero hits in one channel never proves CRUD-only** — `field-observability` §4 five-condition negation gate over all 7 closed channels is mandatory, else `unknown`; Java callgraph conclusions carry `approx:upper` where virtual dispatch/IoC applies. One real measured cross-dialect drift already known: `erp_qa_spc_sample.RANGE` exists in oracle/postgresql `_create_erp-qa.sql:368` and ORM `app-erp-quality.orm.xml:831`, absent in mysql (WI3 must reproduce it, not fabricate).

## Work Item Status

### M1 — DSL 投影基座与字段级一致性地基

- [ ] WI1 受限语义core → 真实 DSL 投影接缝 (Autonomy: plan-first; Deliverable: `tools/project-dsl-semantic-input.mjs` 从 `analyzed/` 只读投影 `semantic-input-v1` / `semantic-assembly-input-v1` + `constraint.id → file:line` 溯源 sidecar + `projection-manifest.json` 逐条 `skipped(non-projectable)` 拒绝清单；对投影结果跑 `semantic-core` 五子命令，不修改 `semantic-core` 封闭 kind 集；deps: none)
- [ ] WI2 DB→页面正向传播与生成列存活检查 (Autonomy: plan-first; Deliverable: 实现 X-01 生成列→手写 `<layout x:override=replace>` 存活、X-02 ORM 生命周期/租户列投影、X-03 `ui:show`→`_gen` codegen 漂移、X-05 precision/scale→控件精度、X-06 defaultValue 四层一致、X-07 mandatory 四层一致；扩展 `check-model-consistency.mjs` MC 注册表并以 `analysis-denominator-v1` 登记分母；deps: none)
- [ ] WI3 字段↔数据库↔SQL DDL/MyBatis 反向与字面一致性 (Autonomy: plan-first; Deliverable: 实现 X-04 ORM↔三方言 `deploy/sql` 列集/类型/propId、X-08 字典选项↔页面 `select`/`mapping`、X-09/X-10 i18n key 与 `i18n-en:` 对称；SQL/MyBatis 只读扫描，不生成 DDL；deps: WI2)

### M2 — 业务消费判定与字段级影响

- [ ] WI4 字段业务消费分类（CRUD-only vs business-active） (Autonomy: plan-first; Deliverable: 实现 X-11 / S0–S11 信号阶梯——对每个 ORM 字段按 `_gen` CRUD 基底 / ORM+xmeta+view 展示 / 非生成主源码 Java accessor 调用（codegraph `calls` + `files.ndjson` 过滤 `/src/main/java/` 且非 `/_gen/`，`approx:upper`）/ `xbiz <source>` `entity.<field>` / `inject`→Processor/FSM 链 / FSM `stateProp`/`<when>`/dict / view `@mutation:` 超出 30 名 `PLATFORM_CRUD_ACTIONS` / `.xpt.xml`/`.batch.xml`/`.xwf`/seed/`_cases` CSV 表头分类 `crud-only | business-consumed | dead-candidate | unknown`；**单通道零命中不得推出 CRUD-only**，须经 `field-observability` §4 七通道五条件否定门，未过门强制 `unknown`；逐条证据 file:line 与精确分母；deps: WI2)
- [ ] WI5 参数/动作/报告/批处理的非 CRUD 使用检查 (Autonomy: plan-first（`<source>` AST 部分需双 agent 裁决）; Deliverable: 先落字面级 X-12 `<arg>`↔`<source>` 未使用/未声明参数（**xbiz 384 arg 全为 `id`+`svcCtx`，检查须以 Java `@BizAction`/`@BizMutation` 24 处为主目标**）、`<return>` schema vs script `return`、X-14 `inject()`→bean/class/method 存在性（141 行 / 122 目标，含 1 平台 `nopWorkflowManager` 未解析如实登记）、X-17 `.xpt.xml`（26）/`batch.xml`（12）字段引用、X-18 runtime `selection`/`submitAction.data`↔xmeta `published`/`insertable`/`updatable`、Java `*StateMachine.assertCan*`/`transitions()` 与 `.fsm.xml` 矩阵差分（244 Java 状态机）；`<source>` AST 与 X-13 Java 权威动作解析须先经新双 agent 共识裁决后另立 slice；deps: WI4)
- [ ] WI6 字段级有向影响与 ERP 扫描器 (Autonomy: plan-first; Deliverable: 实现 field-observability 七通道（`java-accessor`/`property-copy`/`mybatis-mapper-xml`/`xbiz-xpl`/`view-binding`/`config-key-consumer`/`runtime-activation`）的只读 ERP 扫描器，替换调用方自报 `hitCount`；产出有向 `orm-field → view-col/dict/java-method/rule/testcase` 与 `field_coverage_certificate_v1` 六轴；deps: WI4)

### M3 — Flux / page.yaml / runtime 控件语义

- [ ] WI7 Flux 页面绑定、表达式与惰性动作检查 (Autonomy: plan-first; Deliverable: 对 345 `*.page.json` + 856 `.page.yaml` + 31 `.flux.yaml` 实现 22 家族中可静态判定项：页面 action URL→后端操作、AMIS 惰性动作 G-002、`${...}` 自由变量↔声明域、`visible/disabled/condition` 字段与字面域、`data-source.dependsOn` 环、pickerSchema v3 契约与路径存在、`selection` 投影字段、controlLib/生效控件库；`analyze-runtime.mjs` 保持 smoke 不复制；deps: WI2, WI4)
- [ ] WI8 运行时来源追溯、i18n 与快照差分 (Autonomy: plan-first; Deliverable: 实现 X-15/X-24/X-25/X-27——`.flux.yaml` 影子双胞胎优先级与 `.page.yaml`/`view.xml` 投影差分、`@i18n:` 源键→渲染解析、渲染器 type token 与错误码、`sitemap.json`↔`action-auth.xml` 菜单资源；明确 dev-profile 权限与无激活命中不可静态判定的边界；deps: WI7)

### M4 — 状态轴、权限、定制层与业务守恒

- [ ] WI9 状态轴四向一致与 FSM↔UI 按钮联动 (Autonomy: plan-first; Deliverable: 扩展 MC-06 实现 X-22/X-23/X-36/X-37——ORM dict / `.fsm.xml` `stateValue` / `xbiz` 事件 / 按钮 `visibleOn` 四向值域与迁移来源态一致、手写 vs 生成 FSM `stateProp` 分歧（真实案例 `sal-approval.fsm.xml` vs `ErpSalOrderApprovalStateMachine.fsm.xml`）、`<var>` 与 `<when>` 字段绑定；不复制 `fsm-check` 内部控制图证明；deps: WI2, WI7)
- [ ] WI10 权限与授权面交叉检查 (Autonomy: plan-first; Deliverable: 实现 X-16/X-27/X-34/X-35——58 `.action-auth.xml` + 39 `.data-auth.xml` ↔ xbiz `<auth permissions>` ↔ sitemap ↔ 按钮 `@mutation:` ↔ xmeta `<prop><auth>`；显式声明 dev-profile `permissions 345/345 空` 与 NopActuator 500 导致的 `unprovable(auth-enforcement)`；deps: WI7, WI9)
- [ ] WI11 `_delta` / 派生家族 / 影子实体 / xlib 闭包 (Autonomy: plan-first; Deliverable: 实现 X-20/X-28/X-29/X-30/X-31/X-33——32 个 `_delta` 文件 `x:extends=super` 与静默丢弃定义、368 实体 9 派生件内容级漂移、113 影子→23 主实体列集/类型差集、`layout x:override=replace` 重放、`x:gen-extends`/`x:post-extends` xlib tag 闭包；复用 `model-surface-report.mjs` 三报告不重造；deps: WI2)
- [ ] WI12 业务守恒与跨 DSL 真值基准 (Autonomy: research-only 起步 + plan-first; Deliverable: 实现 X-15/X-19/X-38/X-39/X-40/X-41——`feat:featId`→feature→TC→action→field 闭包、config key DSL 侧消费与 STRICT 错误、`.batch.xml`/seed/xpt/config 与 ORM/dict 一致、扩展 `analysis-benchmark-v1` 与 git 历史真值校准（沿用 WI8 分开计分口径）；deps: WI1, WI4, WI5)

### M5 — 平台侧类型通道与裁决门

- [ ] WI13 平台侧源码类型事实导出（entropy 侧，需新双 agent 裁决） (Autonomy: plan-first + dual-agent adjudication gate; Deliverable: 先以两个独立子 agent 共识裁决 KMS 侧 `<source>` AST 解析是否越过 WI4 字面量裁决；裁决通过后，在 entropy 侧落地 §3.5 统一 ArgModel / 静态 `defaultValue` / `normalizedValue` 与 `XLangASTParser`+`TypeInferenceProcessor` 类型推断，导出 additive 类型形状事实表（arg 名/类型/返回类型/引用变量），KMS 只读 join；deps: `docs/analysis/2026-12-27-1030-xdef-param-return-normalization-analysis.md` §3.5)
- [ ] WI14 全量分母登记、覆盖门与判定服务收敛 (Autonomy: plan-first; Deliverable: 将 M1–M4 新增全部检查纳入 `analysis-denominator-v1` 七值处置与 `coverage-check-v1` 严格门；统一 `knowledge-report-v1` 四通道与 `semantic-*-v1` 共存边界；产出「某字段在数据库/页面/业务/权限/测试五面完整判定」的单一入口报告与验收基准；deps: M1–M4 全部)

## Dependency Graph

```mermaid
graph TD
  WI1[WI1 DSL→semantic 投影] --> WI12[WI12 业务守恒与真值基准]
  WI2[WI2 DB→页面正向] --> WI3[WI3 反向与SQL/i18n]
  WI2 --> WI4[WI4 字段业务消费]
  WI4 --> WI5[WI5 参数/报告/批处理]
  WI4 --> WI6[WI6 七通道ERP扫描]
  WI2 --> WI7[WI7 Flux绑定/表达式]
  WI4 --> WI7
  WI7 --> WI8[WI8 运行时来源与i18n]
  WI2 --> WI9[WI9 状态轴四向]
  WI7 --> WI9
  WI9 --> WI10[WI10 权限交叉]
  WI7 --> WI10
  WI2 --> WI11[WI11 delta/派生/影子]
  WI12 --> WI14[WI14 全量分母与收敛]
  WI6 --> WI14
  WI8 --> WI14
  WI10 --> WI14
  WI11 --> WI14
  WI13[WI13 平台侧类型导出+裁决] --> WI14
```

## Cross-Cutting

- `analyzed/` 仅经 pipeline 工具再生成/增量写入；新检查工具只写 `tools/data/` 或 `_tmp/`，不触碰 `packages/kms-*` 与并行 `analysis-capability-supremacy` 产物。
- ERP checkout `/Volumes/data2/app/nop-app-erp` 只读（`git show`/`git grep` 取 committed HEAD `c889aab2f`，排除 `target`/`_dump`/`_tmp`）；entropy checkout `/Users/abc/app/nop-entropy-wt/nop-entropy-master` 只读（WI13 裁决通过后按独立 entropy 流程立项）。
- 每个新检查必须声明：精确 DSL 对/三元组、机械连接键、确定性投影、`provenance`/`epistemic`、分母与 `analysis-denominator-v1` 处置；`unprovable`/`skipped` 带封闭 reason，禁止 `no-hit → absent`、`warn → unknown`、`unproved → proved`。
- 与 `analysis-capability-supremacy-roadmap.md` 的分工：后者管语义内核/字段证书/覆盖门本身，本 roadmap 管**真实 Nop DSL 到这些能力的投影与跨层判定**；重叠处由本 roadmap 消费其工具，不重造。

## Deep Audit Record
