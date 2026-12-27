# Closure Audit — M3-WI7 E4 多表示投影差分 + 表达式域 + 控制契约引擎（2026-12-28-0210）

- Audit id: `#audit-r1-2026-12-28-0030-wi7-e34-params-expr-plan-1-592f4bd3`（auditor: aud-wi7-a；独立于 drafter/rev-wi7-a 与 executor/exe-wi7-a）
- Plan: `docs/plans/dsl-semantic-analysis/2026-12-28-0030-wi7-e34-params-expr-plan.md`
- Verdict: **pass**（一处 P1 已裁决并当场更正，不阻断）

## 1. Verify 键独立重跑（全部真实执行）

| key | command | result |
| --- | --- | --- |
| expr-tests | `node --test tools/tests/e4-representation-engine.test.mjs` | 14/14 pass, exit 0 |
| expr-verdicts | `node tools/e4-representation-engine.mjs --erp-root … --schema-root … --out tools/data/dsl-semantic-view/e4-representation.json` | exit 0 |
| expr-determinism | 同命令两次重跑 | sha256 `05cf0819b531fd17aa871886967c10f81db97661f014496fb97b143f592f4bd3` 逐字节一致，且与 plan 留痕一致 |
| doc-checks | `npm run check:docs` | exit 0 |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | receipt integrity PASS（closure receipt 落后复核 delivery-ready） |

产物实测（`e4-representation.json`）：345 页分母（pagesOk 336 / sourceFailed 9 → `unprovable(source-capture-failed):9`）；fluxTwins 31（twinDiffsEmitted 22）；picker 2,191 checks + `unprovable(platform-picker-page-external):59`；lazy-ajax 面 ajaxActions 4,799；表达式分母 8,780（fieldHits 6,473 / ctxHits 550 / unsupported **884** / scopeUnmeasured 18）；参数 24 站点全 `unprovable(p1-param-declarations-absent)`（消费 WI6，未重扫）；`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)`。

## 2. Substance 抽样核验（git show c889aab2f 独立取证）

- **R1 正例**：`ErpPrjTask.view.xml`（committed）全文无 `code` 列；runtime `analyzed/erp-runtime/pages/erp/prj/pages/ErpPrjTask/main.page.json` 含 `"code"` ×5 → violated 真实。
- **R3 正例**：`erp/hr/orm/_app.orm.xml:3237` `bankName precision="50"`（注意：`ErpMdBankAccount.xmeta` 声明面为 precision 200 —— ORM 为权威面，判定与设计一致）vs runtime `main.page.json` `maxLength":200` → violated 真实。
- **witness 纪律**：全部 violated（见 §3 计数）带 `subjectId + file:line + model + trace`；`unprovable`/`skipped` 均为封闭 reason + notes，无 witness 泄漏（机器核验）。
- **UNMODELED / unsupported**：引擎 `unmodeledCarryOver` 登记来源 `WI13-dual-agent-ruling → UNMODELED(source-ast)`；不做 `<source>` AST 求值；不可解析表达式（含 `notes` 类关键字前缀冲突、不平衡花括号）一律归 `unprovable(unsupported-expression)` 封闭分母，无 fake-pass 路径（源码走读 + 夹具）。
- **G-002 / picker v2**：`PICKER_V2_KEYS=['pickerDialog','valueKey','labelKey']` violated 路径、惰性 ajax（`actionType:'ajax'` 无 `args.url/api`）violated 路径均在引擎源码（约 L77/L905-918）与夹具测试（test `R3: monotonicity, picker v3 contract, lazy ajax (G-002), skipped range face`）中落地。
- **R2 out-of-domain violated 夹具**：test 夹具 `${outOfScopeVar}` 越域 violated 在场；真实语料侧 40 条谓词悬空 violated 抽样两条经 `_gen/_ErpCrmLead.java`、`_gen/_ErpFinVoucher.java` 核验字段确不存在 → 均为真实缺陷面，非误报。

## 3. Findings

### F-1 (P1) — Verification 留痕计数与确定性产物不符

- **anchor**: plan `## Verification` `expr-verdicts` 命令留痕段 + `docs/logs/2026/12-28.md` WI7 条目。
- **evidence**: 留痕称「真实 violated 7（R1×5 + R3×2）」「unsupported 1,190」；同 sha256（`05cf0819…`）产物实测 violated **47**（R1×5 + **R2×40 谓词字段悬空** + R3×2）、unsupported **884**。
- **severity/rationale**: P1 —— 证据陈述失实（违反「nothing is reported green that was not run」精神的计数转录错误），但引擎与产物本身正确、可复现，属文字缺陷。
- **why-new**: 未见于既有 findings/bugs/WI；WI1–WI6 计划无同类。
- **disposition**: 当场裁决并更正 —— plan `## Verification` 追加审计更正段、log WI7 条目追加更正 bullet（均本次审计同一变更落地），正确计数以本记录与更正段为准。adjudicated → 不阻断 pass。

无 P0/P2/P3。

## 4. Plan discipline

- 14/14 column-0 checkbox 全 `[x]`，无未勾项；`- Executor: exe-wi7-a` 在场。
- 7 条 pass 线：5 verify 键 + expr-tests phase1/phase2 真实分段重跑。
- Draft review receipt 配对完好（dispatch + 共识 pass `#review-r1-…-1-429d73f7`，rev-wi7-a ≠ executor ≠ auditor）。
- `## Closure` 原为空（本审计写入 dispatch + accepted，同 id 配对）；`status: active` 保持（completed 派生，永不写入）；roadmap WI7 未勾（coordinator 职责，本审计不动）。
- log 当日条目在 `docs/logs/2026/12-28.md`（正确日期），含 record-note 评估（无 bug note / 无 lesson，理由已录）。

## 5. WI6 回归

`node --test tools/tests/e3-consumption-engine.test.mjs` → 11/11 pass, exit 0。

## 6. 保护面

WI1–WI6 工具、`tools/xlang-expr-parser.mjs`、`tools/field-observability/*`、`packages/kms-*`、`analyzed/`、并行会话文件（knowledge-query / analysis-denominator / code-impact 等）零写入；本审计仅写 plan、log 更正、本记录。未 git commit。
