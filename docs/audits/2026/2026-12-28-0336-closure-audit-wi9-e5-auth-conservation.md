# Closure Audit — 2026-12-28-0230-wi9-e5-auth-conservation-plan (M4-WI9)

- Auditor: aud-wi9-a（独立闭审，非 rev-wi9-a / exe-wi9-a）
- Dispatch: #audit-r1-2026-12-28-0230-wi9-e5-auth-conservation-plan-1-28162d8c
- Verdict: **pass**（零 P0 / 零 P1；P2/P3 均无）

## Verify 重跑证据（全部真实执行）

| verify 键 | 命令 | 结果 |
| --- | --- | --- |
| authc-tests | `node --test tools/tests/e5-auth-conservation-engine.test.mjs` | exit 0，16/16 pass |
| authc-verdicts | `node tools/e5-auth-conservation-engine.mjs --erp-root … --schema-root … --out tools/data/dsl-semantic-view/e5-auth-conservation.json` | exit 0，ok=true |
| authc-determinism | 同命令双跑 | sha256 `07f8c4cc19c611e5…` 逐字节一致；runId `0b97db6c2f3ad475…` |
| doc-checks | `npm run check:docs` | exit 0 |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | exit 0，receipt integrity PASS（rawStatus=active，closure 前未 delivery-ready 为预期门） |

## 判定面核对（e5-auth-conservation.json 实读）

- R1 `R1-auth-three-way-join` verdict=violated：violated=950（orphan-resource 65 + exposure-without-grant 885，STRICT 字面 `Entity:perm` 相等）；unregistered-permission=0（44 xbiz grant 实体全覆盖，proved 方向如实）；unprovable=3 封闭（auth-enforcement 2,240/2,240 全量；orphan-resource-entity-unresolved:20；xmeta-auth-face-absent 737 文件实测 0，no-hit 不推 absent）；restricts=0 留痕；actionAuthFiles=58 / dataAuthFiles=39；STRICT 错误码 861 / configZeroConsumer=56 字面登记不重写 verdict。
- R2 `R2-conservation-closure` verdict=violated：violated=13（seed-column-dangling 12 + seed-literal-out-of-domain 1）；372 CSV 全量、364 实体解析 / 8 unresolved unprovable、dict 列 365；凭证 `unprovable(voucher-balance-unproven):1`；skipped=`exempt-legacy-inactive-template:1`（VT-NOTE-RECEIVED IS_ACTIVE=false，终判尊重 MC-09）；BOM MC-08 aligned（2/3/4/3/0，authorityNote 留痕）；WI4 R4 DDL 产物消费对账；`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)`（revisionRef 钉 `c889aab2f`）。

## 反伪造核查

1. **执行面终态**：`tools/dsl-fact-model.mjs` 所有 grant/exposure 构造点 enforcementEvidence 恒为 `AUTH_ENFORCEMENT` 常量（`unprovable(auth-enforcement)`）；`e5-auth-conservation-engine.mjs:512-516` 无条件 addUnprovable，无任何代码路径将声明齐备转写为执行证据。反证输出确认 fact-model 中 evidence 集合 == {'unprovable(auth-enforcement)'}。
2. **凭证诚实性**：`git show c889aab2f` 独立重导 `_init-data/erp_fin_voucher_template.csv`（VT-EXPENSE-CLAIM IS_ACTIVE=true / VT-NOTE-RECEIVED false）与 `_line.csv`（line10 DEBIT/AMOUNT_KEY=AMOUNT、line20 CREDIT/TOTAL）→ 借贷 multiset 按 AMOUNT_KEY 确实不配对，pinned 复算 `unprovable(voucher-balance-unproven)` 诚实；MC-09 权威（balanced=1/vacuous=1 + vacuous finding 逐字）双记录留痕于 `crossCheck.mc09`，`alignment=divergent(pinned-source-drift)`，权威未覆盖（WI24 已知 AMOUNT_KEY 漂移口径一致）。
3. **violated 抽样**：
   - orphan-resource（`aps-schedule-gantt` dashboard 页资源，file:124 指向 committed `erp-aps.action-auth.xml`）与 committed sitemap/action-auth 面吻合；
   - exposure-without-grant（`ErpApsCapacityReservation:query`）：committed `ErpApsCapacityReservation.xbiz` grep `<auth` 零命中，FNPT permission 声明确无 xbiz 同名 grant，witness 可重放。

## Substance 抽样

- seed 悬空 `erp_hr_survey.enpsQuestion`：committed `erp_hr_survey.csv` 列头含 `ENPS_QUESTION`，`module-hr/model/app-erp-hr.orm.xml` @c889aab2f grep `enpsQuestion` 0 命中 — witness 属实。
- `docStatus=REVERSED`（erp_fin_bank_reconciliation.csv 行 3）：committed dict `erp-fin/voucher-status` 选项仅 DRAFT/POSTED/CANCELLED — 出域属实。
- witness 纪律：963/963 violated 全带 `subjectId+file+line+model+trace`；全部 unprovable/skipped 仅 reason/count/notes，零 witness。

## Plan Discipline

- 14/14 checkbox `- [x]` 与实际交付一致；`- Executor: exe-wi9-a` 在场；7 条 `pass` verify 行符合严格文法；draft receipt `#review-r1-…-9e3e8cd3` dispatch/accepted 配对完整；`## Closure` 闭审前空置（本次由本闭审填写）；roadmap WI9 复选框未勾（独立收敛统一操作）；`docs/logs/2026/12-28.md` 含执行记录与 record-note。
- WI8 回归：`e5-state-engine.test.mjs` 17/17 pass。
- 保护面：`analyzed/`、`packages/kms-*`、WI1–WI8 工具、`check-model-consistency.mjs`、`check-config-keys.mjs`、并行会话文件（knowledge-query.md、analysis-denominator.mjs、code-impact.mjs、derived-family/shadow-entities/layout-override-report.json、semantic-input-*.json）零改动。

## Findings

无（零 P0–P3）。

## Closure Receipt

`## Closure` 已按闭审文法追加 dispatch/accepted 两行；plan status 保持 `active`；交付就绪由 `node tools/plan-status.mjs --check` 复验。
