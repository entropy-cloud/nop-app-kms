---
status: active
mission: erp-customization-qa
work-item: C3-WI10
verify: [mc-selftest, mc-test, fsm-test, fsm-erp-failset, mc-erp, mc-cross-erp, doc-refs, doc-timeliness]
---

# 2026-12-23-0311-wi10-voucher-balance-invariants-plan 跨模型联合校验二（C3-WI10）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C3-WI10；普查 `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2/§4
> Related: `docs/plans/erp-customization-qa/2026-12-23-0212-wi9-cross-model-checks-plan.md`（多上下文框架与 MC-07/08 的交付先例）

## Current Baseline

- 凭证模板（DB 实体，`ErpFinVoucherTemplate` head / `ErpFinVoucherTemplateLine` line）的**种子数据可枚举**：erp checkout `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template.csv`（表头 `ID,CODE,NAME,ACCT_SCHEMA_ID,BUSINESS_TYPE,VOUCHER_TYPE,TEMPLATE_TYPE,IS_ACTIVE,VALID_FROM`，**2** 行：ID 1 `VT-EXPENSE-CLAIM`、ID 2 `VT-NOTE-RECEIVED`(停用)）与 `erp_fin_voucher_template_line.csv`（表头 `ID,TEMPLATE_ID,LINE_NO,SUBJECT_CODE,DC_DIRECTION,ACCOUNT_KEY,AMOUNT_KEY,MEMO_TEMPLATE`，**2** 行：模板 1 的 DEBIT/AMOUNT 与 CREDIT/TOTAL）。模板 2 **0 行**。
- 借贷方向字典：`erp-fin/dc-direction`（`DEBIT`/`CREDIT`），源文件 `module-finance/erp-fin-meta/src/main/resources/_vfs/dict/erp-fin/dc-direction.dict.yaml`，已进 `analyzed/erp-config/dictionaries.json`。
- `tools/check-model-consistency.mjs` 1.2.0 已有多上下文框架（WI9）：registry entry 声明 `contexts`，`runChecks(contexts, checks)`，`loadErpContext(root)` 惰性读 erp 文件，severity 由 `severityPolicy` 单一来源。现有 MC-01..MC-08。
- 状态机 `meta.invariants` 声明面（schema 已预留，erp `app-erp-all/_dump/nop-app/nop/schema/biz/state-machine.xdef:101-105,129-130`）：
  - 根级与状态级 `<meta>` 均为 `xjson-map`（`tools/xdsl-loader.mjs:160-161`：元素文本 `JSON.parse`，失败回退原串并 warn）。
  - 保留键 `"invariants"` 是“状态/状态机级不变量声明容器（xjson-map 内数组字段，逐条含 id/description 与断言表达式）”；schema **不新增** invariant 子元素；fsm 运行时不消费；消费方是证明工具链与人工审计。
  - 当前 erp 的 107 个 fsm 文件实测 **0** 个含任何 `<meta>` 元素（不只是 0 条 `meta.invariants`）；`tools/fsm-check.mjs` 不读 `meta`（无任何 invariant 消费），因此真实语料只证明 no-op 路径，正向证明必须由 fixture 承担。
- 验证基线：`node tools/check-model-consistency.mjs --self-test` 67/67、`tools/tests/check-model-consistency.test.mjs` 21/21、`tools/tests/checker-cli.test.mjs` + `tools/tests/fsm-check-report.test.mjs` 全绿；`pnpm -C tools/knowledge-query test` 778/767/0/11，`typecheck` exit=0；checker 1.2.0 全量 findings MC-01 2499 / MC-02..04 0 / MC-05 1421 / MC-06 142 / MC-07 0 / MC-08 0。

## Goals

- `MC-09` 凭证模板静态借贷平衡：枚举模板 head/line 种子行，逐模板给出 `balanced | unproven | vacuous | invalid` 判定并列出借贷两侧的金额 token。
- `meta.invariants` 工具链落地：声明模型（shape + 断言表达式）解析、表达式 AST 解析、标识符作用域检查，接入 `fsm-check` 报告与退出码，fixture 证明四种形态。
- 两个能力都只在真实数据可证明时给“通过”，不可证明时给可解释的结论（不伪造平衡/不伪造不变量成立）。
- Owner docs 与全量验证更新；所有新 code 在单一 severity 来源登记。

## Non-Goals

- 不执行凭证模板的运行时记账，不求值 `AMOUNT_KEY` 的业务金额：静态证明只在借贷两侧金额 token 多重集相等时成立。
- 不新增 state-machine xdef 结构（`meta` 仍是 xjson-map，零结构变更）。
- 不做 invariant 的模型级求值/定理证明（只做声明合法性 + AST 解析 + 作用域检查；语义成立性留给人工审计/后续证明通道）。
- 不修改 erp checkout；不改进既有 107 个状态机的 P/S 判定；不修复 411 个 lint 错误。

## Task Route

- Type: `implementation-only change`（检查器扩展；无公共 REST 契约变化）
- Owner Docs: `docs/architecture/ingest-pipeline.md`（checker family）、`docs/design/fsm-proof-toolchain.md`（invariants 消费面）、`docs/design/model-check-ingestion.md`（findings 容器）、`docs/architecture/knowledge-query.md`、`docs/context/codebase-map.md`
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。
- Sizing: 两个半部（MC-09 于 check-model-consistency、invariants 于 fsm-check）同属 roadmap 的单一 WI“跨模型联合校验二”，共享静态证明与报告 epistemics；拆分会改 roadmap 结构，因此保留一个 plan、两个证据面分别验收。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；零新增 npm 依赖。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖）、数据面 `analyzed/erp-config`（再生命令 `node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-config --verify`）。
- 报告所有权：`mc-erp` 全量运行会重写 canonical `analyzed/erp-model/consistency-report.json`（WI9 已定）；scoped 运行一律 `--no-default-report`。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `mc-selftest` | `node tools/check-model-consistency.mjs --self-test` |
| `mc-test` | `node --test tools/tests/check-model-consistency.test.mjs` |
| `fsm-test` | `node --test tools/tests/checker-cli.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/fsm-invariants.test.mjs` |
| `fsm-erp-failset` | `node tools/tests/failset-equality.mjs` |
| `mc-erp` | `node tools/check-model-consistency.mjs --report _tmp/mc-erp-report.json` |
| `mc-cross-erp` | `node tools/check-model-consistency.mjs --fsm /Volumes/data2/app/nop-app-erp/state-machines --config analyzed/erp-config --erp /Volumes/data2/app/nop-app-erp --checks MC-06,MC-07,MC-08,MC-09 --no-default-report --report _tmp/mc-cross-report.json` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — MC-09 凭证模板静态借贷平衡

Targets: `tools/check-model-consistency.mjs`, `tools/tests/check-model-consistency.test.mjs`
Skill: none

- [x] (Fix) `TOOL.version` 1.2.0 → **1.3.0**（header 与常量同步）。
- [x] (Add) `loadErpContext` 增加 `voucherTemplates`：按列名读 `erp_fin_voucher_template.csv` 与 `erp_fin_voucher_template_line.csv`（在任意 `_init-data` 目录下按 basename 查找，排除 `target`/`_dump`）；head 记录 `{id, code, name, businessType, isActive, file, line}`，line 记录 `{id, templateId, lineNo, subjectCode, dcDirection, accountKey, amountKey, memo, file, line}`；任一 CSV 缺失 → `voucher-template-seed-missing` info finding（coverage `seedPresent:false`、templates 0）；不引入 skip 机制（`runChecks` 只对缺失上下文设 skipped）。
- [x] (Add) registry `MC-09`：`sourcePair: ['erp-fin-voucher-template-seed','erp-fin-dc-direction-dict']`，`contexts: ['erp','config']`，`mappingRule: 'per template: multiset(DEBIT amount tokens) == multiset(CREDIT amount tokens); direction validated against erp-fin/dc-direction'`。
- [x] (Add) 判定与 code（钉死，head verdict 优先级 `invalid > vacuous > unproven > balanced`）：
      token = `AMOUNT_KEY` trim+upper；side = `DC_DIRECTION` trim+upper。
      逐行分类：side 不在 `erp-fin/dc-direction` 的 option 集 → invalid 行（`voucher-template-invalid-direction`=warn，字典是唯一权威，不硬编码 {DEBIT,CREDIT}）；字典认识但不是 DEBIT/CREDIT 的方向 → `voucher-template-unknown-side`=warn 且不进多重集（不判 invalid）；`AMOUNT_KEY`/`SUBJECT_CODE` 为空 → invalid 行（`voucher-template-invalid-line`=warn）；`TEMPLATE_ID` 无 head → 孤儿行（`voucher-template-line-orphan`=warn，不参与任何 head 判定）。
      每个 head：任一行 invalid → `invalid`；否则 0 行 → `vacuous`（`voucher-template-vacuous`=info）；否则若仅一侧非空 → `unproven`（一侧为空是失衡，不是“空证明”）；否则两侧多重集都为空（有行但全部 unknown-side）→ `unproven`（code `voucher-template-balance-unproven`，message `no usable DEBIT/CREDIT lines`）；否则两侧 token 多重集相等 → `balanced`（无 finding），不等 → `unproven`（`voucher-template-balance-unproven`=warn，message 列出 `debit=[…] credit=[…]`）。空多重集相等永不产生 `balanced`。
      invalid 行**不进入**多重集（不可信），其存在已使 verdict=invalid。
      coverage：`seedPresent`、`templates`、`lines`、`balanced`、`unproven`、`vacuous`、`invalid`、`unknownSide`。
- [x] (Add) MC-09 findings 的 backlinks 固定为 `[{surface:'voucher-template', id:<headId>}]` 或 `[{surface:'voucher-template-line', id:<lineId>}]`；不含 `entity` 字段，因此不参与 `mcAggregateByEntity`（owner doc 记录该归属决定）。
- [x] (Fix) `--checks` 中的未知 id 由静默忽略改为 exit 1（tooling error，stderr 列出未知 id）；测试覆盖 `--checks MC-99`。
- [x] (Add) 既有 registry 长度断言 8→9（MC-01..MC-09），其余既有断言不改。
- [x] (Decision) 静态证明只接受**多重集相等**：AMOUNT 与 TOTAL 这类不同 token 即使运行时可能相等也不判 balanced，判 unproven 并展示 token。备选“用科目或金额字段名做等价推断”被拒：没有声明依据，等于伪造证明。
- [x] (Add) self-test fixture：balanced（两侧同 token）、unproven（不同 token）、vacuous（0 行；单侧非空属 unproven）、invalid direction、dict 认识的第三方向（unknown-side）、空 amount、孤儿 line、缺 CSV；断言 code、severity、coverage。真实数据预期：2 heads / 2 lines → unproven 1、vacuous 1；实际计数记录在 plan。
- [x] (Proof) `node tools/check-model-consistency.mjs --erp /Volumes/data2/app/nop-app-erp --config analyzed/erp-config --checks MC-09 --no-default-report --report _tmp/mc09.json` exit=0 并记录 coverage。

Exit Criteria:

- [x] 2 个模板全部有判定（1 unproven、1 vacuous），2 条 line 全部归属；每个 code 都有 fixture 证明。
- [x] balanced 只在 token 多重集相等时出现（fixture 反例证明不同 token 不会误判）。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — `meta.invariants` 声明模型与检查库

Targets: `tools/fsm-lib/semantics.mjs`, `tools/fsm-lib/invariants.mjs`（新增）, `tools/tests/fsm-invariants.test.mjs`（新增）
Skill: none

- [x] (Add) semantics 封闭键扩展（WI16 记录的消费方决策）：`normalizeModel` 返回值增加 `meta` 键：`{root: <meta 值或 null>, byState: {<fullStateId>: <meta 值>}}`（只搬运 xdsl-loader 已解析的 xjson-map，不解释内容）；header 的封闭键清单与 owner doc 同步。现有检查不读该键，行为不变。
- [x] (Add) 声明模型（钉死，依据 xdef 注释“逐条含 id/description 与断言表达式”）：`meta.invariants` 必须是数组；每条是对象，封闭键 `{id, description, assert}`（`id` 非空且在同一 scope 内唯一；`description` 可选字符串；`assert` 非空字符串）。
- [x] (Add) `collectInvariants(model)`：从 `model.meta.root?.invariants ?? []` 与 `model.meta.byState[state.fullStateId]?.invariants ?? []` 收集（byState 只含带 meta 的状态；状态对象本身没有 meta 字段，不得写 `state.meta`；无 meta 是常态，107/107） `{scope:'root'|'state:<fullStateId>', id, description, assert, where}`（递归子状态，scope 用 fullStateId 防跨父碰撞），按 `(scope,id)` 排序。
- [x] (Add) 封闭 code 集（恰好 4 个）：`invariant-shape`（meta 非对象 / invariants 非数组 / 条目非对象 / id 缺失或重复 / assert 缺失或非字符串）、`invariant-unknown-field`（未知键，含别名 `expression`）、`invariant-parse`（`parseExpression(assert)` 抛错）、`invariant-unknown-ident`（AST identifier ∉ varNames ∪ builtinScope；与 S2 同口径，**不**把 state id 当标识符）。
- [x] (Add) `checkInvariants(model, {parseExpression, builtinScope, varNames})` 返回 `{declared, perScope: {root: n, 'state:<fullStateId>': n}, findings:[{code, scope, id, where, message}]}`；`varNames` 来自调用点的 `data.var`。
- [x] (Decision) 断言字段名钉死为 `assert`；别名 `expression` 不接受（报 `invariant-unknown-field`），避免审计口径分叉。
- [x] (Add) 单元测试 `tools/tests/fsm-invariants.test.mjs`：合法根级/状态级/嵌套状态声明、非数组、条目缺 id、重复 id、未知键（含 expression）、坏表达式、未知标识符、空 assert；断言 code 与排序确定性。
- [x] (Proof) `node --test tools/tests/fsm-invariants.test.mjs` 通过。

Exit Criteria:

- [x] 声明模型与 4 类 finding 各有测试；合法声明零 finding；`normalizeModel` 的 meta 搬运有测试且不改变既有 normalized 字段。
- [x] 同输入重复运行 findings 顺序与内容完全一致。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — fsm-check 接入与真实语料证明

Targets: `tools/fsm-check.mjs`, `tools/tests/checker-cli.test.mjs`, `tools/tests/fsm-check-report.test.mjs`
Skill: none

- [x] (Add) `fsm-check.mjs` 在 `normalizeModel` 之后调用 `checkInvariants(model, {parseExpression, builtinScope: BUILTIN_SCOPE_VARS（本地 const，非 import）, varNames: data.var})`；findings 变为 legacy check（`fsm-lib/report.mjs` 的 `makeCheck`）并沿既有 `toKnowledgeReport` 投影，**不新增报告顶层键**：
      `I1 invariant shape`（legacy 行只带 id/verdict/approx/polarity/message/assumptions；`scope=control` 与 `epistemic=proved` 是 `toKnowledgeReport` 投影结果，不是 legacy 字段）：FAIL、approx exact、polarity safety、assumptions `['invariant declaration follows the xdef xjson-map convention','assert is the pinned assertion field']`；
      `I2 invariant expression parse`：同上；
      `I3 invariant identifier scope`：FAIL、approx **under**（message 列出未知 identifier）。
- [x] (Decision) I1/I2/I3 的聚合粒度：每个 model 每个 code **有 instance 时**恰好一条 aggregate check（id 固定 `I1`/`I2`/`I3`，subject=model，message 汇总该 code 的全部 instances），避免 `validateKnowledgeReport` 的 `(subject,id)` 重复拒绝；**零 instance 时完全省略该 check**（不记 PASS/NA，遵守 report.mjs 头注释的非空性纪律），`invariant-declarations` fact 仍记录 declared=0。
- [x] (Add) 声明统计作为 measured fact：`makeFact({kind:'invariant-declarations', subject:<model>, value:{declared, perScope}, provenance:'fsm-check:invariants'})`，在 `toKnowledgeReport` 中按 `m.invariantStats` 分支投影（不新增通道/顶层键）。
- [x] (Decision) 退出码语义：I1/I2 是 FAIL ∧ approx=exact ∧ epistemic=proved → `gateDecision` 阻塞（exit 1）；I3 是 FAIL ∧ approx=under → 不阻塞。理由：shape/parse 是可机械判定的坏输入；未知标识符可能是命名演进，交人工审计。
- [x] (Add) fixture：合成 fsm xml 覆盖根级/状态级/嵌套 `meta` JSON（合法、非数组、坏 JSON 回退、坏断言、未知标识符），断言 legacy checks、knowledge 投影、fact 与 exit code；`renderReport` 是既有输出通道，invariants checks 无需条件分支。
- [x] (Proof) `node --test tools/tests/checker-cli.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/fsm-invariants.test.mjs` 通过。
- [x] (Proof) 真实语料：107 个 fsm 文件中 0 个含任何 `<meta>` 元素，因此真实运行只证明 no-op 路径（declared=0、无 I finding）；用 `node tools/tests/failset-equality.mjs`（107 models vs `tools/tests/fixtures/failset-baseline.json`，63 对）证明 FAIL 集合与基线相同，正向证明由 fixture 承担。

Exit Criteria:

- [x] 真实 107 个 fsm 的 invariants declared=0、无新 I finding，`node tools/tests/failset-equality.mjs` exit=0（FAIL 集合与基线一致）。
- [x] fixture 覆盖 I1/I2/I3 与合法声明；I1/I2 阻塞、I3 不阻塞的退出码语义由测试固定。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — Owner docs、全量验证与闭环准备

Targets: `docs/design/fsm-proof-toolchain.md`, `docs/design/model-check-ingestion.md`, `docs/architecture/knowledge-query.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-23.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Follow-up) `docs/architecture/ingest-pipeline.md` 的 checker 1.3.0 更新（MC-09 映射/severity/coverage、voucher template 种子来源）**延后**：该文件当前由 M1-WI7 持有未提交改动，本计划已撤回自身改动且不把它纳入 payload；重开事件 = 文件恢复干净后由后续 docs commit 补上（见 Deferred）。`docs/design/fsm-proof-toolchain.md`：`meta.invariants` 声明契约、I1–I3 与退出码语义（消费面正式登记）。`docs/design/model-check-ingestion.md`：findings 容器 MC-01..MC-09。`docs/architecture/knowledge-query.md`：MC-09 backlink 归属（template/line）。`docs/context/codebase-map.md`：checker 版本与 fsm-check invariants 摘要。全部当前时态。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C3-WI10 tick）、`docs/design/fsm-proof-toolchain.md`、`docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/context/codebase-map.md`、`tools/check-model-consistency.mjs`、`tools/tests/check-model-consistency.test.mjs`、`tools/fsm-lib/semantics.mjs`、`tools/fsm-lib/invariants.mjs`、`tools/tests/fsm-invariants.test.mjs`、`tools/fsm-check.mjs`、`tools/tests/checker-cli.test.mjs`、`tools/tests/fsm-check-report.test.mjs`。`docs/logs/2026/12-23.md` 不进入 payload（共享面含其他会话未提交条目，沿用前序先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；按绑定表顺序运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 八个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner docs 与交付行为一致：读者能知道 MC-09 如何判 balanced/unproven/vacuous、invariants 如何声明与消费、I1–I3 的退出码语义。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi10

## Draft Review Record

- dispatch review #review-20261223-wi10-voucher-1-91e2c4d7 to review-wi10
- 2026-12-23：iteration 1，共识 rejected #review-20261223-wi10-voucher-1-91e2c4d7
- Reviewer findings (round 1, blocking): normalizeModel did not expose meta so invariants would be silently lost; report.invariants was not representable in either report contract; the exit-code/severity model did not match fsm-check (no severity layer; gateDecision semantics); MC-09 never assigned the promised invalid verdict and misclassified one-sided templates as vacuous; the invariant code set contradicted itself; the verify set did not gate the invariants half and mc-cross-erp could pass with MC-09 absent; the real-corpus fsm proof had no exact command or baseline. Non-blocking items folded in: renderReport unconditional, state ids are not identifiers, semantics carrier location, registry 8→9 test update, MC-09 seed-missing representation, backlinks and aggregation, nested scopes via fullStateId, dc-direction real path, mc-erp canonical ownership, sizing rationale, BUILTIN_SCOPE_VARS is a local const. All addressed in the revision above.
- dispatch review #review-20261223-wi10-voucher-2-3d8b1f60 to review-wi10
- dispatch review #review-20261223-wi10-voucher-3-6a0c9e28 to review-wi10
- dispatch review #review-20261223-wi10-voucher-4-b74e0d19 to review-wi10
- 2026-12-23：iteration 4，共识 accepted #review-20261223-wi10-voucher-4-b74e0d19
  - non-blocking note for execution: name the code for the both-empty branch (`voucher-template-balance-unproven`) so the fixture asserts it explicitly.

## Verification

- measured (erp checkout, read-only): checker 1.3.0; MC-01..08 findings unchanged from the C3-WI9 delivery (2499/0/0/0/1421/142/0/0); MC-09 2 findings over the voucher seed (template 1 debit=[AMOUNT] credit=[TOTAL] -> voucher-template-balance-unproven; template 2 zero lines -> voucher-template-vacuous), coverage seedPresent true templates 2 lines 2 balanced 0 unproven 1 vacuous 1 invalid 0 unknownSide 0; invariants on 107 fsm models: declared 0, withMeta 0, I checks 0 (no fsm file contains <meta>); failset-equality 107 models / 63 FAIL pairs matching baseline.
- payload 2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115 base=3d64d5f3e621b8880e58221a9d1ad73c22e38588 paths=["docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/design/fsm-proof-toolchain.md","docs/design/model-check-ingestion.md","docs/plans/erp-customization-qa/2026-12-23-0311-wi10-voucher-balance-invariants-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/check-model-consistency.mjs","tools/fsm-check.mjs","tools/fsm-lib/invariants.mjs","tools/fsm-lib/semantics.mjs","tools/tests/check-model-consistency.test.mjs","tools/tests/checker-cli.test.mjs","tools/tests/fsm-check-report.test.mjs","tools/tests/fsm-invariants.test.mjs"]
- pass mc-selftest 20261223-wi10-lead-selftest-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass mc-test 20261223-wi10-lead-mctest-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass fsm-test 20261223-wi10-lead-fsmtest-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass fsm-erp-failset 20261223-wi10-lead-failset-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass mc-erp 20261223-wi10-lead-mcerp-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass mc-cross-erp 20261223-wi10-lead-mccross-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass doc-refs 20261223-wi10-lead-docrefs-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
- pass doc-timeliness 20261223-wi10-lead-doctime-1 exit=0 payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115
## Closure

- dispatch audit #audit-r1-20261223-wi10-voucher-1-c17e5b02 to audit-wi10
- rejected #audit-r1-20261223-wi10-voucher-1-c17e5b02: 1) P1 mixed ownership: docs/architecture/ingest-pipeline.md carries M1-WI7's uncommitted source-adapter owner-doc update (docs/architecture/ingest-pipeline.md:5-56; M1-WI7 owns that doc per docs/plans/multi-format-document-pipeline/2026-12-23-0340-wi7-source-adapter-plan.md:37,101), which commit 3d64d5f explicitly excluded ("the ingest owner-doc update for WI7 stays on the shared file ... not in this commit"); the 15-path payload (docs/plans/erp-customization-qa/2026-12-23-0311-wi10-voucher-balance-invariants-plan.md:169) would deliver another plan's work under WI10's receipt, and only the docs/logs exclusion is recorded there; ownership=whole-files cannot be signed. 2) P2 payload/tick: 1167b0cb8cf879031aafbc99975f6f4364282e1eecd62dc5587c86516569f5e7 base=032997c2e6ecfb311bbad85285f0c92c2903007d reproduces only against that base; at HEAD 3d64d5f a plain --snapshot yields 441075c81185aff67f609c7542c123bef870417a95be994f981b303ebc238191, and ticking C3-WI10 yields 73f13f1be1a8d72a0768f82b7a92404a7cc73ab31e860cee6ea76f1a7d3e074d at base 032997c because tools/commit-plan.mjs:86 normalizes only M<n>-WI ids, so the plan's tick-then-snapshot order (plan:141) cannot keep the recorded payload; a round-2 snapshot/acceptance is required. 3) P2 invariant-unknown-field is never projected by fsm-check (tools/fsm-check.mjs:54-58 maps only shape/parse/unknown-ident), so {id, assert, extra} exits 0 with no I check although docs/design/fsm-proof-toolchain.md:136 claims one aggregate check per code.
- dispatch audit #audit-r2-20261223-wi10-voucher-1-e5812f74 to audit-wi10
- accepted #audit-r2-20261223-wi10-voucher-1-e5812f74: independently verified the round-2 fixes: the 14-path snapshot reproduces 2d97b666… at base 3d64d5f…; docs/architecture/ingest-pipeline.md is out of the payload and its diff is only M1-WI7 source-adapter content (no MC-09/1.3.0/voucher/--checks text; checker section still 1.2.0 at :81); the roadmap delta is the single C3-WI10 tick (:46) and the ticked blob is part of this payload; invariant-unknown-field now maps to I1 (tools/fsm-check.mjs:56) and my own probe {id,assert,extra} gives FAIL I1 / 门禁阻塞项 1 / exit 1, covered by the new checker-cli test at :352; all eight gates re-ran green (self-test 83/83, mc-test 22/22, fsm-test 46/46, failset 107 models 63/63/63, full MC 2499/0/0/0/1421/142/0/0 + MC-09 2, scoped MC-06/07/08/09 142/0/0/2 with coverage seedPresent true templates 2 lines 2 balanced 0 unproven 1 vacuous 1 invalid 0 unknownSide 0 and canonical report sha256 unchanged 198d00f8…, doc-refs 88 docs exit 0, doc-timeliness 76 docs exit 0); residual: the checker 1.3.0 owner-doc update for ingest-pipeline.md is deferred with reopening event "file clean" + a successor docs commit, and docs/logs/2026/12-23.md stays excluded as a shared surface payload=2d97b66673a6e9b74950da52450ff1269364537119d00b4611cc74f3f999f115 ownership=whole-files

## Deferred But Adjudicated

### `ingest-pipeline.md` 的 checker 1.3.0 owner-doc 更新

- Classification: `watch-only residual`
- Why Not Blocking Closure: 该文件与 M1-WI7 的未提交 source-adapter 文档改动共享，整文件交付会混合所有权；WI10 的其余 owner docs（fsm-proof-toolchain、model-check-ingestion、knowledge-query、codebase-map）已覆盖 MC-09 与 invariants 契约。
- Successor Required: `yes`（后续 docs commit；重开事件 = `git status --porcelain docs/architecture/ingest-pipeline.md` 干净）
- Reopening event: 文件恢复干净后，把 checker 1.3.0 段落补回并单独提交。

### 金额表达式的符号化等价

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: MC-09 只比较金额 token 多重集；AMOUNT 与 TOTAL 的运行时关系（合计=各行之和）需要金额语义，当前没有声明来源。真实数据因此 1 个模板判 unproven 而不是 balanced。
- Successor Required: `no`
- Reopening event: 出现金额 token 的声明式等价规则（如 TOTAL = Σ AMOUNT）时，扩展为符号化求和比较并补测试。

### `erp-full-baseline.mjs` 的失败计数漂移

- Classification: `watch-only residual`
- Why Not Blocking Closure: `npm run check:proofs:erp` 的 failset 比较是绿的（63/63），但同脚本里的 `erp-full-baseline.mjs` 硬编码 `failed=64`、实际 63，故整个 npm script 红；该基线归 proof-completion roadmap，本计划改用 `node tools/tests/failset-equality.mjs` 作为真实语料证明，不修别人的基线。
- Successor Required: `no`
- Reopening event: proof-completion roadmap 的 WI13 基线对账落地后，可把 `fsm-erp-failset` 换回 `npm run check:proofs:erp`。

### invariant 的模型级语义求值

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 本计划只做声明合法性、AST 解析与作用域检查；证明断言在所有可达状态成立需要不变量求值/定理证明通道（fsm-proof-toolchain 的后续能力）。
- Successor Required: `no`
- Reopening event: 需要把 invariant 作为门禁时，在 fsm-proof-toolchain 增加求值语义并登记类别。
