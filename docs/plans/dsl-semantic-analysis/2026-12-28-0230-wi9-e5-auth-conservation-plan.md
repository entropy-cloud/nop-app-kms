---
status: active
mission: dsl-semantic-analysis
work-item: M4-WI9
verify: [authc-tests, authc-verdicts, authc-determinism, doc-checks, plan-status-check]
---

# 2026-12-28-0230-wi9-e5-auth-conservation-plan E5 权限暴露与业务守恒判定（M4-WI9）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E5 第三条（P7 三向 join / 守恒封闭性）/§6；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M4-WI9
> Related: `tools/dsl-fact-model.mjs`（WI3 `p7` grants 1,230 / exposures 1,010 / `enforcementEvidence:"unprovable(auth-enforcement)"`、`p2` 域事实）、`tools/e5-state-engine.mjs`（WI8 同引擎族范式）、`analyzed/erp-runtime/runtime-analysis.json`（sitemap 515 资源 / 15 角色 / dev-profile 权限空）、`tools/check-model-consistency.mjs`（MC-08 BOM 环 / MC-09 凭证平衡权威）

## Current Baseline

- **WI3 P7 事实**：grants 1,230（`principalOrPermission` 如 `ErpAstAssetCapitalization:mutation`，`declaredIn` xbiz）、exposures 1,010（view 列/按钮暴露面）、restricts 0、`enforcementEvidence` 统一 `unprovable(auth-enforcement)`（dev-profile 权限空 + NopActuator 500 无执行证据）。
- **runtime 权威面**：`runtime-analysis.json` 含 sitemap 515 资源 / 15 角色 / 345 页（`roleExposure` 字段）；dev-profile 权限 345/345 空（非权威）。
- **守恒锚（本 plan 起草时双 commit 复核）**：`_init-data/erp_fin_voucher_template.csv` 2 行（VT-EXPENSE-CLAIM `IS_ACTIVE=true` / VT-NOTE-RECEIVED `IS_ACTIVE=false` 停用行）+ `_line.csv` 2 行（template 1：line 10 DEBIT/AMOUNT、line 20 CREDIT/TOTAL）——MC-09 当前判 `vacuous=1`（停用模板零行）；`application.yaml:15` `render-mode: flux`。BOM：MC-08 `boms:2 lines:3 cycles:0`。
- **config 权威**：`check-config-keys` 433 keys / 56 zero-consumer（`analyzed/erp-config/config-keys.json`）；STRICT 错误码面未登记（本 WI 字面登记，不重写 check-config-keys 判定）。
- 基线验证（真实）：`node --test tools/tests/e5-state-engine.test.mjs` 17/17；`npm run check:docs` exit 0；roadmap 8/11。

## Goals

1. 新建 `tools/e5-auth-conservation-engine.mjs`：E5 第三条规则按 `(输入原语, 泛型算法, 输出四值判定)` 实现，输出 `tools/data/dsl-semantic-view/e5-auth-conservation.json`（引擎族范式同 WI8：四值 verdict、witness 纪律、epistemic、确定性信封、`erpHeadObserved` + `unprovable(head-divergence)`、`--out` analyzed 拒绝 exit 2）。
   - **R1 权限声明↔暴露↔执行证据三向 join**（P7.Grant/Restrict/Exposure × P7.AuthCheck × runtime sitemap）：xbiz `<auth permissions>`（grants）↔ view 按钮/列暴露（exposures）↔ sitemap 资源/角色映射（515 资源）三方集合差分——`unregistered-permission`（grant 无对应 action-auth/sitemap 资源）、`orphan-resource`（sitemap 资源无 grant）、`exposure-without-grant`（UI 暴露按钮但后端无对应权限声明）为 `violated` witness 方向；**执行落地一律 `unprovable(auth-enforcement)`**（无运行证据，绝不以声明齐备冒充已授权）；`.action-auth.xml`（58）/`.data-auth.xml`（39）声明面对照 xmeta `<prop><auth>`（实测如为 0 如实登记）；`feat:featId` 绑定与 config STRICT 错误码字面登记（P8 局部分母）。
   - **R2 守恒与封闭性判定**（P2.Domain × P1 × P4）：凭证模板静态借贷平衡（DC_DIRECTION 多集按 AMOUNT_KEY 配对；停用模板 `IS_ACTIVE=false` 按豁免处置 `exempt-legacy` 候选登记，终判尊重 MC-09 权威——消费其 findings 对账，不重写）；BOM 引用闭环（对照 MC-08 `cycles:0`）；seed 字面量 ∈ dict/字段域（`_init-data` 372 CSV 列头 vs P1.fieldDeclarations / dict option 域，抽样全量列头集合差分）；跨方言 DDL 列集一致性复用 WI4 R4 产物对账（不重扫 DDL）。
2. 与权威对账：MC-08/MC-09 findings 与 `check-config-keys` 56 zero-consumer 消费对账（一致/分歧留痕，权威不被覆盖）。
3. 确定性与保护面同 WI4–WI8。

## Non-Goals

- 不做权限执行验证（运行证据缺席，`unprovable(auth-enforcement)` 为终态）；不做分母全量收敛（WI10）；不做状态轴（WI8 已交付）；不修改 `check-model-consistency.mjs`/`check-config-keys.mjs`/WI1–WI8 工具/`packages/kms-*`/`analyzed/`；不做角色-权限有效性推演（无角色成员事实）。

## Task Route

- Type: `implementation-only change`（新建只读判定引擎 + 确定性输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E5（若实现暴露规则表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP（钉 `c889aab2f` + `erpHeadObserved` + divergence 登记）；输入面 WI1–WI8 输出 + `analyzed/{erp-runtime,erp-config,erp-model}` 只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `authc-tests` = `node --test tools/tests/e5-auth-conservation-engine.test.mjs`
  - `authc-verdicts` = `node tools/e5-auth-conservation-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e5-auth-conservation.json`（断言两规则全出、三向 join 判定在场且执行面全 `unprovable(auth-enforcement)`、凭证 R2 判定与 MC-09 对账留痕、seed 列头差分覆盖 372 CSV、`erpHeadObserved` 登记）
  - `authc-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-28-0230-wi9-e5-auth-conservation-plan.md`

## Phase 1 — R1 权限三向 join

Targets: `tools/e5-auth-conservation-engine.mjs`, `tools/tests/e5-auth-conservation-engine.test.mjs`
Skill: none

- [x] Add: grants↔exposures↔sitemap 三方集合差分（unregistered-permission / orphan-resource / exposure-without-grant violated witness 方向）+ `.action-auth.xml`/`.data-auth.xml` 声明面 + 执行面 `unprovable(auth-enforcement)` 终态 + feat/STRICT 字面登记。
- [x] Proof: `authc-tests` 夹具：三种 violated witness 正例、执行面 unprovable 不被声明齐备覆盖、空 restricts 留痕。
Exit Criteria:
- [x] R1 有夹具背书；执行落地零伪造。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — R2 守恒与封闭性

Targets: `tools/e5-auth-conservation-engine.mjs`, `tools/tests/e5-auth-conservation-engine.test.mjs`
Skill: none

- [x] Add: 凭证借贷平衡（DEBIT/CREDIT 多集按 AMOUNT_KEY 配对；停用行 `exempt-legacy` 候选 + MC-09 权威对账）、BOM 闭环对账（MC-08）、seed CSV 列头/字面量 ∈ P1.Field 与 dict 域（372 `_init-data` CSV）、WI4 R4 DDL 产物消费对账。
- [x] Proof: `authc-tests` 夹具：借贷不平衡 violated、停用豁免处置、seed 列头悬空 witness、MC 对账分歧留痕。
Exit Criteria:
- [x] R2 有夹具背书；MC 权威对齐。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — 输出收敛与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/e5-auth-conservation.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-28.md`
Skill: none

- [x] Add: 落确定性 `e5-auth-conservation.json`（两规则 verdicts + witnesses + 局部分母 + UNMODELED/unprovable 残留）。
- [x] Fix: owner doc §5 E5 实测零缺陷暴露，零改动（当日 log 12-28.md 已追加含 record-note 评估）。
Exit Criteria:
- [x] `authc-tests` / `authc-verdicts` / `authc-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] verdicts 确定性、MC 对账留痕、执行面零伪造。

## Execution

- Executor: exe-wi9-a
- 注记：独立执行；plan/roadmap/draft-review 由 lead 侧交付，本执行者未参与起草或评审

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0230-wi9-e5-auth-conservation-plan-1-9e3e8cd3 to rev-wi9-a
- 2026-12-28：iteration 1，共识 pass #review-r1-2026-12-28-0230-wi9-e5-auth-conservation-plan-1-9e3e8cd3

## Verification

- pass authc-tests wi9-phase1 exit=0
- pass authc-tests wi9-phase2 exit=0
- pass authc-tests wi9-phase3 exit=0
- pass authc-verdicts wi9-phase3 exit=0
- pass authc-determinism wi9-phase3 exit=0
- pass doc-checks wi9-phase3 exit=0
- pass plan-status-check wi9-phase3 exit=0

### Evidence Notes

- 真实语料判定（ERP 钉 `c889aab2f`，`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)` 登记）：R1 三向 join verdict=violated 950 —— unregistered-permission 0（44 xbiz grant 实体全部有 FNPT/sitemap 面，proved 方向）、orphan-resource 65（sitemap 页面资源实体无任何形态 grant，如 dashboard 类页面；url 兜底实体提取 heuristic 注记）、exposure-without-grant 885（FNPT exposure `Entity:perm` 无 xbiz 同名 (Entity:perm) 权限声明，STRICT 字面）；执行面终态 `unprovable(auth-enforcement)` 1,230+1,010 条 evidence 全量登记，声明齐备零伪造授权；`.action-auth.xml=58`/`.data-auth.xml=39`，xmeta `<auth>` 实测 0 处（737 文件全量，如实登记 no-hit 不推 absent）；view `@mutation:` 暴露面 2,121 处 / 368 实体；feat:featId 登记、STRICT 错误码 861 字面登记。
- R2 verdict=violated 13 —— seed 列头悬空 12（如 `erp_hr_survey.enpsQuestion` ∉ P1.Field）、seed 字面量出域 1（`erp_fin_bank_reconciliation.docStatus="REVERSED"` ∉ dict `erp-fin/voucher-status`）；凭证模板 pinned 复算：VT-EXPENSE-CLAIM debit=[AMOUNT]/credit=[TOTAL] multiset 不配对 → `unproven`（`unprovable(voucher-balance-unproven)`，与 MC-09 live-tree `balanced` 口径分歧 = `divergent(pinned-source-drift)`，WI24 已知 AMOUNT_KEY 漂移，权威不重写双记录留痕）；VT-NOTE-RECEIVED `IS_ACTIVE=false` → `exempt-legacy-inactive-template` skipped；BOM 对账 MC-08 `aligned`（boms 2 / lines 3 / nodes 4 / edges 3 / cycles 0，环 0）；seed 面 372 CSV 全量（364 实体解析 / 8 unresolved unprovable / dict 列 365）；WI4 R4 DDL 产物消费对账不重扫；check-config-keys 433 keys / 56 zero-consumer 字面登记 verdict 不重写。

## Closure

- dispatch audit #audit-r1-2026-12-28-0230-wi9-e5-auth-conservation-plan-1-28162d8c to aud-wi9-a
- accepted #audit-r1-2026-12-28-0230-wi9-e5-auth-conservation-plan-1-28162d8c: pass by aud-wi9-a — 2026-12-28，5 verify 命令独立重跑全 exit 0（16/16 单测；双跑 sha256 `07f8c4cc…` 逐字节一致，runId `0b97db6c…`）；R1 violated=950 / R2 violated=13 与计划登记一致；执行面 `unprovable(auth-enforcement)` 2,240/2,240 无声明→授权伪造路径（引擎源码核对）；凭证 `unprovable(voucher-balance-unproven)` pinned `c889aab2f` 独立重导（debit=AMOUNT vs credit=TOTAL）诚实，MC-09 权威双记录未覆盖；violated witness 字段纪律 950/950+13/13 齐备、unprovable/skipped 零 witness；反伪造抽样（orphan / exposure / enpsQuestion / REVERSED）与 committed 文件吻合；WI8 回归 17/17；14 checkbox、receipt 配对、Closure 空置至本次均合规。零 P0/P1 发现。存证 `docs/audits/2026/2026-12-28-0336-closure-audit-wi9-e5-auth-conservation.md`。

## Deferred But Adjudicated

### 权限执行有效性（role membership / 运行期鉴权）

- Classification: `declared-absence`（终态）
- Why Not Blocking Closure: 语料无角色成员事实、无鉴权运行证据（dev-profile 权限空 + NopActuator 500）；`unprovable(auth-enforcement)` 为该面终态声明，除非将来新增运行捕获。
- Successor Required: `no`

### STRICT 错误码声明的闭环校验

- Classification: `successor-scoped`
- Why Not Blocking Closure: 本 WI 仅字面登记 STRICT 错误码出现面；闭环校验（错误码 ↔ Errors 注册）需平台 Errors 注册表事实，归 WI10 收敛时评估登记。
- Successor Required: `yes`（WI10）
