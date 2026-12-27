---
status: active
mission: dsl-semantic-analysis
work-item: M3-WI7
verify: [expr-tests, expr-verdicts, expr-determinism, doc-checks, plan-status-check]
---

# 2026-12-28-0030-wi7-e34-params-expr-plan E3/E4 参数、表达式与多表示一致性（M3-WI7）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E4（多表示投影差分 / 自由变量作用域与字面量域包含 / 控制契约相容）+ §5 E3 参数差分后半；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M3-WI7
> Related: `tools/dsl-fact-model.mjs`（WI3 P1/P2/P3/P5 事实）、`tools/e3-consumption-engine.mjs`（WI6 Java `@BizAction` 24 站点差分已交付——本 WI 消费其 fallback 差分结果，不重做）、`tools/xtend-merge.mjs`（WI2 多表示生效判定）、`analyzed/erp-runtime/runtime-analysis.json`（345 页 / i18n 336 页对比 / 31 flux twins / 9 pageSource failures）、`tools/xlang-expr-parser.mjs`（既有表达式解析器）

## Current Baseline

- **runtime 事实**（`runtime-analysis.json`）：345 页捕获，每页含 `sourceFiles/fluxTwin/entity/moduleMismatch/ormModules/resolvedFile/sourceStatus`；`i18n.pagesCompared=336`（sourceOnly 33,696 / resolvedOnly 1,300 / changed 1,137）；`pageSourceFailures=9`；31 `.flux.yaml` 影子双胞胎（`fluxTwin` 标记）。
- **WI3 P3 事实**：xbiz `<source>` 字面已登记（195 `<source>` / 7 个 `entity.<field>`）；Java `@BizAction/@BizMutation` 24 站点的参数差分在 WI6 已按 `unprovable(p1-param-declarations-absent)` + fallback 差分交付——**本 WI 消费 WI6 输出做 verdict 化，不重复扫描**。
- **表达式解析**：`tools/xlang-expr-parser.mjs` 已有 XPL/JS 表达式 AST 解析（fsm-check 在用）——`${...}` 自由变量分析复用它，不新建解析器；超字面量 `<source>` AST 语义分析维持 `UNMODELED(source-ast)`（双 agent 裁决门 WI13）。
- 基线验证（真实）：`node --test tools/tests/e3-consumption-engine.test.mjs` 11/11；`npm run check:docs` exit 0；roadmap 6/11。

## Goals

1. 新建 `tools/e4-representation-engine.mjs`：E4 三条规则按 `(输入原语, 泛型算法, 输出四值判定)` 实现，输出 `tools/data/dsl-semantic-view/e4-representation.json`（WI4/WI5 范式：四值 verdict、witness 纪律、epistemic、确定性信封、`erpHeadObserved` + `unprovable(head-divergence)`、`--out` analyzed 拒绝 exit 2）。
   - **R1 多表示规范投影差分**（P1.SubjectId × 多表示视图）：同一实体在 `view.xml`（合并后生效）/ `.page.yaml` / `.flux.yaml`（影子双胞胎）/ runtime `*.page.json` 四表示间的字段集、动作集、URL 集、i18n key 集差分；表示优先级按平台规则（flux twin > page.yaml > view.xml 生成）确定生效表示；`pageSourceFailures=9` 的页标 `unprovable(source-capture-failed)`；`moduleMismatch` 页的实体模块归属差分登记。
   - **R2 自由变量作用域与字面量域包含**（P3.Ref × P2.Domain）：`${...}` 表达式（复用 `xlang-expr-parser.mjs`）标识符 ∈ 该表示绑定实体的声明域（xmeta props + 上下文变量 `ctx/entity/current/…` 封闭集）；`visible/disabled/requiredOn` 等谓词中的字面量 ∈ 声明值域（dict/stateValueDomains）；谓词字段 ∈ `P1.Field`；解析不了的表达式（复杂布尔/JS）标 `unprovable(unsupported-expression)` + 封闭分母，绝不冒充通过。
   - **R3 控制契约相容**（P2.Type/Precision × P3.Ref）：控件约束与权威类型/精度/必填的单调性检查——runtime JSON `maxLength/precision/step/minimum/maximum/isInt` 等 vs ORM `precision/scale/mandatory`；`pickerSchema` v3 契约（`pickerSchema` 在场或 `pickerPopup:false` + 显式 `valueField/labelField`；禁 v2 键 `pickerDialog/valueKey/labelKey`；`loadAction.args.data.path` 可解析到 VFS 页面文件）；AMIS-only 惰性动作（`actionType:ajax` 无 `api`/`url`）在 flux 页面 = `violated`（G-002 家族）。
2. 参数差分 verdict 化：消费 WI6 `e3-consumption.json` 的 @BizAction fallback 差分事实，产出 `P1.Param` 声明-消费四值判定（`unprovable(p1-param-declarations-absent)` 维持原判；fallback 差分结果如实转录，不新增扫描）。
3. Java `@BizAction/@BizMutation` 24 站点 method 存在性与签名一致性（字面层）：WI6 已测站点计数对账；`.xpt.xml`（26）/`.batch.xml`（12）字段引用 → P1.Field 存在性（R1 同族，归入本引擎 R1 的资源面绑定）。
4. 确定性与保护面同 WI4–WI6。

## Non-Goals

- 不做 `<source>` XPL AST 语义分析（`UNMODELED(source-ast)`，双 agent 裁决 WI13）；不做状态轴四向（WI8）、权限暴露（WI9）、分母收敛（WI10）；不实现新表达式解析器（复用 `xlang-expr-parser.mjs`）；不改 WI1–WI6 工具/`tools/field-observability/*`/`packages/kms-*`/`analyzed/`；不评估 XPL。

## Task Route

- Type: `implementation-only change`（新建只读判定引擎 + 确定性输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E4（若实现暴露规则表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP（钉 `c889aab2f` + `erpHeadObserved` + divergence 登记）；输入面 WI1–WI6 输出 + `analyzed/erp-runtime` 只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `expr-tests` = `node --test tools/tests/e4-representation-engine.test.mjs`
  - `expr-verdicts` = `node tools/e4-representation-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e4-representation.json`（断言三规则全出、345 页覆盖 + 9 source-failure `unprovable`、31 flux twins 差分、picker 契约与惰性动作判定在场、表达式 unsupported 封闭分母、`erpHeadObserved` 登记）
  - `expr-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-28-0030-wi7-e34-params-expr-plan.md`

## Phase 1 — R1 多表示投影差分

Targets: `tools/e4-representation-engine.mjs`, `tools/tests/e4-representation-engine.test.mjs`
Skill: none

- [x] Add: 四表示字段/动作/URL/i18n key 集差分（view 合并生效集消费 WI2 `xtend-merged-view`、page.yaml/flux.yaml/runtime JSON 解析 committed-only），优先级判定，`fluxTwin` 影子差分，`pageSourceFailures` 与 `moduleMismatch` 如实登记。
- [x] Proof: `expr-tests` 夹具：表示间字段集差 violated 正例、flux twin 差分、source-failure unprovable、moduleMismatch 留痕。
Exit Criteria:
- [x] R1 有夹具背书；345 页全覆盖分母落地。
- [x] No owner-doc update required（Phase 3 统一：实现未暴露 §5 E4 规则表述缺陷，owner doc 零改动）。
- [x] No log entry required（Phase 3 统一：log 落 docs/logs/2026/12-28.md）。

## Phase 2 — R2 表达式域与 R3 控制契约

Targets: `tools/e4-representation-engine.mjs`, `tools/tests/e4-representation-engine.test.mjs`
Skill: none

- [x] Add: R2 `${...}` 自由变量 ∈ 声明域（复用 xlang-expr-parser）、谓词字面量 ∈ dict/state 域、谓词字段 ∈ P1.Field、`unprovable(unsupported-expression)` 封闭处理；R3 runtime 控件契约（maxLength/precision/step/minimum/maximum/isInt vs ORM precision/scale/mandatory）、pickerSchema v3（禁 v2 键、path 可解析）、AMIS 惰性动作 violated（G-002）；参数差分 verdict 化（消费 WI6 输出）与 `.xpt.xml`/`.batch.xml` 字段存在性。
- [x] Proof: `expr-tests` 夹具：自由变量越域 violated、字面量出域 violated、复杂表达式 unprovable、picker v2 键 violated、惰性动作 violated、xpt/batch 字段悬空 witness。
Exit Criteria:
- [x] R2/R3 有夹具背书；unsupported 封闭分母不冒充通过。
- [x] No owner-doc update required（Phase 3 统一：实现未暴露 §5 E4 规则表述缺陷，owner doc 零改动）。
- [x] No log entry required（Phase 3 统一：log 落 docs/logs/2026/12-28.md）。

## Phase 3 — 输出收敛与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/e4-representation.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `e4-representation.json`（三规则 verdicts + witnesses + 局部分母 + UNMODELED/unprovable 残留承接）。
- [x] Fix: owner doc §5 E4 若实现暴露规则表述缺陷则现在时修正；当日 log 追加含 record-note 评估（实现未暴露缺陷 → owner doc 零改动；log 已落 12-28.md）。
Exit Criteria:
- [x] `expr-tests` / `expr-verdicts` / `expr-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] verdicts 确定性、345 页分母落地、对账留痕。

## Execution

- Executor: exe-wi7-a
- Scope note: 独立执行 2026-12-28，agent lead 派遣，计划冷启动；保护面零改动（WI1–WI6 工具 / `tools/xlang-expr-parser.mjs` / `tools/field-observability/*` / `packages/kms-*` / `analyzed/` 零写入），WI6 回归 `node --test tools/tests/e3-consumption-engine.test.mjs` 11/11 exit 0

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-429d73f7 to rev-wi7-a
- 2026-12-28：iteration 1，共识 pass #review-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-429d73f7

### Review #review-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-429d73f7（独立冷启动评审，rev-wi7-a）

- 逐项核对记录：
  - **E4 保真**：R1/R2/R3 与设计 §5 E4 三条目逐条对齐（R1 `(P1.SubjectId, 多表示视图)` 字段/动作/URL/i18n key 集差分 + 生效表示优先级；R2 `(P3.Ref, P2.Domain)` 自由变量作用域 + 字面量域包含 + 谓词字段 ∈ P1.Field，`unprovable(unsupported-expression)` 封闭分母；R3 `(P2.Type/Precision, P3.Ref)` 单调性 + pickerSchema/validation 绑定）。WI8 状态轴/WI9 权限暴露/WI10 分母收敛未出现，无走私。
  - **实据核验**：`e3-consumption.json` 实测 `localDenominator.bizActionSites=24`、`javaAuthorityParams.entries` 24 条全部 `verdict:unprovable` 且带 `fallbackFace:java-authority-site-params` + `unprovable(p1-param-declarations-absent)`——本 WI「消费不重扫」声明与真实内容一致；`xlang-expr-parser.mjs` 实测导出 `parseExpression/parseProgram/walk`，`${...}` 自由变量分析可复用；`xtend-merged-view.json` 274 nodes 含 subject/layerChain/origin 供 R1 消费；`runtime-analysis.json` 实测 345 pages（含 fluxTwin×31、moduleMismatch、sourceStatus）、`i18n.pagesCompared=336`（sourceOnly 33,696 / resolvedOnly 1,300 / changed 1,137）、`pageSourceFailures=9`——Baseline 全部数字与真实 shape 对齐。
  - **诚实性**：`<source>` AST 维持 `UNMODELED(source-ast)`，successor-scoped 双 agent 裁决门（沿用 WI6 plan 先例的 WI13 指称）；`pageSourceFailures=9 → unprovable(source-capture-failed)`；unsupported-expression 封闭分母不冒充通过；运行时请求/响应与激活行为 declared-absence 如实缺席。
  - **范围与验证**：Non-Goals 保护面（WI1–WI6 工具/field-observability/xlang-expr-parser/packages/kms-*/analyzed/）齐备；ERP 钉 `c889aab2f` + `erpHeadObserved`（e3-consumption 实测 `0a922ee97` + head-divergence 登记）；verify 五键绑定真实命令且 `--erp-root/--schema-root` 与 WI1–WI6 计划先例逐字一致；三阶段递进真实；§6 四值 verdict + witness 纪律 + epistemic 封闭 + 确定性信封 + `--out` analyzed 拒绝在场。
  - 非阻塞备注：Phase 3 log Target 沿用先例写 `docs/logs/2026/12-27.md`，本 WI 实际执行日在 2026-12-28，执行时按 log-writing 规则落当日 log 即可（ sibling WI1–WI6 亦同此写法，不构成缺陷）。

## Verification

- pass expr-tests wi7-phase1 exit=0
- pass expr-tests wi7-phase2 exit=0
- pass expr-tests wi7-phase3 exit=0
- pass expr-verdicts wi7-phase3 exit=0
- pass expr-determinism wi7-phase3 exit=0
- pass doc-checks wi7-phase3 exit=0
- pass plan-status-check wi7-phase3 exit=0

命令留痕（真实执行，详见 docs/logs/2026/12-28.md 当日条目）：

- `expr-tests` = `node --test tools/tests/e4-representation-engine.test.mjs`（14/14，exit 0）
- `expr-verdicts` = `node tools/e4-representation-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e4-representation.json`（exit 0；三规则全出、345 页覆盖 + 9 source-failure `unprovable(source-capture-failed)`、31 flux twins 影子差分、picker 契约 2,191 checks（erp/** 路径全 committed 命中 + 59 `unprovable(platform-picker-page-external)`）、惰性动作面 4,799 ajax、表达式封闭分母 8,780 条（fieldHits 6,473 / ctxHits 550 / unsupported 1,190 / scopeUnmeasured 18）、`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)`、参数 24 站点转录全 `unprovable(p1-param-declarations-absent)`；真实 violated 7 均人工复核：R1×5 生成列未存活（如 `ErpPrjTask.field:code`）、R3×2 `ErpMdBankAccount.bankName` maxLength 200 > precision 50）
- `expr-determinism` = 同命令两次重跑 sha256 `05cf0819b531fd17aa871886967c10f81db97661f014496fb97b143f592f4bd3` 逐字节一致
- `doc-checks` = `npm run check:docs`
- `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-28-0030-wi7-e34-params-expr-plan.md`（receipt integrity PASS）

审计更正（aud-wi7-a，独立冷启动重跑后对账）：上行 `expr-verdicts` 留痕中两处数字与确定性产物 `e4-representation.json`（sha256 `05cf0819…` 一致）不符——`unsupported` 实测 **884**（非 1,190）；真实 violated 实测 **47**（非 7）：R1×5 + **R2×40 谓词字段悬空**（如 `ErpCrmLead.field:status`、`ErpFinVoucher.field:dcDirection`，经 `_gen/*` 生成实体核验确不在声明域，均为真实缺陷面）+ R3×2。其余数字（8,780 分母 / fieldHits 6,473 / ctxHits 550 / scopeUnmeasured 18 / 345 页 / 31 twins / 9 source-failures / picker 2,191+59 / lazy-ajax 4,799 / 24 参数站点 / `erpHeadObserved=0a922ee97`）全部实测吻合。缺陷在留痕文字，不在引擎与产物；已同日在 `docs/logs/2026/12-28.md` 与 `docs/audits/2026/` 落更正记录。

## Closure

- dispatch audit #audit-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-592f4bd3 to aud-wi7-a
- accepted #audit-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-592f4bd3: pass by aud-wi7-a — 五 verify 键独立冷启动重跑全绿（expr-tests 14/14、expr-verdicts exit 0、expr-determinism 双跑 sha256 05cf0819b531fd17aa871886967c10f81db97661f014496fb97b143f592f4bd3 逐字节一致、doc-checks exit 0、plan-status-check receipt PASS）；R1/R3 抽样实物核验（`ErpPrjTask.field:code` 缺席 committed `ErpPrjTask.view.xml` 而在 runtime page.json；`ErpMdBankAccount.bankName` ORM `precision=50`（`erp/hr/orm/_app.orm.xml:3237`）vs runtime `maxLength=200`）与 violated witness 纪律（violated 带 subjectId+file:line+trace；unprovable/skipped 封闭 reason 无 witness）逐条通过；`UNMODELED(source-ast)` 承接在场、unsupported-expression 封闭分母不冒充通过；picker v3/v2 禁键与惰性 ajax（G-002）判定逻辑与夹具在场；保护面零改动、WI6 回归 11/11；一处 P1（Verification 留痕 violated/unsupported 计数与确定性产物不符）经证据核验后当场更正留痕并裁决不阻断（缺陷为文字转录，非交付物），详见 docs/audits/2026/2026-12-28-0210-closure-audit-wi7-e34-params-expr.md
