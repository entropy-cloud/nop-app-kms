---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI24
verify: [mc09-real-verdicts, quantity-obligation-tests, arch-attr-gate, coverage-unchanged, consistency-baseline-unchanged, frozen-fixtures-guard, doc-checks, plan-status-check]
---

# 2026-12-28-0120-m7-wi24-conservation-wiring-plan M7-WI24 量守恒与覆盖生产接线

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M7-WI24（Autonomy: plan-first; deps: WI11 ca0bc69 已交付、WI21 已交付、WI23 已交付）；Cross-Cutting 五件证据纪律（机械分母 + 封闭 verdict + 真实实例 + 真值基准 + 确定性回放）
> Related: `docs/context/project-context.md`、`docs/architecture/knowledge-query.md`（Unknown Closure / 数据面 / arch 判定边界）、`docs/analysis/2026-12-27-2020-attribution-baseline-142.json`、`docs/context/ai-autonomy-policy.md`

## Survey Ruling（2026-12-28 01:40–01:55 起草时只读实测，起草者 draft-wi24）

1. **WI24 后半句已被 WI11 完成——不得重做**。实测 `npm run check:coverage`（= `node tools/check-coverage.mjs --gate-status --out _tmp/wi2/coverage.json --strict`）：`strictGate=pass`、`gateStatus=clean`、`exitCode=0`，分母 `rows=15 / dispositions=100,865`，处置 `modeled=73,705 / exempt-out-of-scope=2,605 / exempt-legacy=1 / exempt-technical=24,554 / unknown=0 / future=0 / unmodeled=0`（runId `ad-fcf2b584ad552b8b`）。`unknown` 已逐项推进（config-keys 56 键台账、customization-registry 14 条、MC-09 空模板 `exempt-legacy`、code-impact 三路闭包等，见 `docs/logs/2026/12-27.md` WI11 Phase 3）。本 plan 对该半句只做**零变化守卫**（验收时复跑仍 pass、unknown=0、conservation 逐行不变），不重建任何处置。
2. **check:arch 仍是红面，实测 136 FAIL = 135×PROC-01 + 1×PROC-03**（PROC-02 PASS；`npm run check:arch` exit 1，report 落 `_tmp/arch-patterns/report.json`）。归因现状：`convergence-attribution-v1` 基线（runId `ca-40652f1cdd4a4bde`，`docs/analysis/2026-12-27-2020-attribution-baseline-142.json`）只覆盖 `check-model-consistency` 的 142 条（5 个 MC 键），**不含任何 PROC-* 键**；`tools/convergence.mjs --attributed` 名单同样只消费 consistency problems。豁免登记 `erp:docs/architecture/processor-per-mutation-exemption-registry.md` 在 erp 仓（本仓只读引用），`tools/check-arch-patterns.mjs` 明确不读登记、命中即 FAIL 待归因——这就是「归因门禁」的真实缺口：**136 条 FAIL 无机械归因台账、无门禁命令**。
3. **MC-09 现状 = 静态 findings，无四值 verdict；quantity-obligations 未接线**。`grep -n obligation tools/check-model-consistency.mjs` 零命中；MC-09（`mc09VoucherBalance`，registry 行 1186）只产 per-template multiset 静态 findings（7 码封闭：invalid-direction / unknown-side / invalid-line / line-orphan / vacuous / balance-unproven / seed-missing），verdict 覆盖计数（balanced/unproven/vacuous/invalid/unknownSide）只存在于夹具断言（7 模板 / 9 行），不是 `proved/violated/unprovable/skipped` 四值义务判定，不带乘子归纳证书与 witness。真实语料侧：MC-09 从 erp checkout `_init-data/erp_fin_voucher_template{,_line}.csv` 读真实种子，当前真实面仅 1 条 `MC-09/voucher-template-balance-unproven`（AMOUNT vs TOTAL，已归因 `erp-defect-awaiting-fix`，见 WI10 基线）。
4. **WI21 遗产已覆盖"真实凭证恒等式的语义面"**：`tools/data/dsl-semantic-view/verdict-library/erp/` 已含真实 MC-09 凭证模板 arithmetic-identity `ARITH-3f800be0…`（@ erp `c889aab2f`，诚实 unprovable §8.3 上界）+ 15 coverage-disposition；WI23 已交付 `tools/data/fsm-runtime/` 真值通道与 wftask-real-diff。本 plan **不重建**这两面，只把 `tools/quantity-obligations.mjs`（862 行：五类义务封闭集、BigInt 精确有理数非零非负乘子归纳不变量证书、11 个封闭 reason、`runId=qc-+sha256(canonicalJson(input))[0:16]`、反例独立重放 fail-loud、拒写 `analyzed/`）作为判定引擎接入 MC-09 生产面。
5. **真实总账恒等式清单（erp corpus 只读 grep 实测可得）**：①凭证模板行 `DC_DIRECTION` 借/贷方向与 `erp-fin-dc-direction-dict` 一致（MC-09 已判）；②每模板 `multiset(借 amountKey 行) == multiset(贷 amountKey 行)`（MC-09 静态已判）；③模板行科目方向加权净额守恒（方向 ×±1 乘子 → 净额 0，即量守恒义务的归纳不变量形式，静态面未判）；④种子余额行（`erp_fin_voucher_template_line` 的 ACCOUNT_KEY/AMOUNT_KEY 分组合计）与模板头声明的一致性。③④是本 plan 新接入的义务来源；来源一律带 file:line + observed-HEAD 溯源。
6. **跨仓纪律**：erp checkout `/Volumes/data2/app/nop-app-erp` 并行会话活跃——真实语料读取钉 `--erp-commit c889aab2f`（committed-content 读，与 WI21 同口径），`check-model-consistency` 既有活树读路径保持不变但输出记录 observed `sourceHead`，pin 与活树不一致时 fail-loud 不静默换基线。PROC-01/03 的**上游代码修复**（erp 仓内联 setter 改 Processor 委托、引擎组件剥离）与本仓职责外，属 ask-first：本 plan 只做归因台账与门禁，真实缺陷登记 `erp-defect-awaiting-fix` 并回指 `docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10，**不强制洗绿代码**。

## Done-By-Prior-WI 登记（验收按现状复跑，不重建）

| WI24 交付语句 | 状态 | 证据 |
| --- | --- | --- |
| `analysis-denominator-v1` unknown 逐项推进 | **done-by-WI11** (ca0bc69) | `npm run check:coverage` 实测 unknown=0 strictGate=pass；`docs/logs/2026/12-27.md` Phase 2/3 |
| `check-coverage --strict` 转绿 | **done-by-WI11** | 同上，gateStatus=clean exit 0 |
| 真实凭证恒等式进 semantic-core | **done-by-WI21** | `tools/data/dsl-semantic-view/verdict-library/erp/` ARITH-3f800be0 @ c889aab2f |
| 真值 harness / 守卫真值通道 | **done-by-WI23** | `tools/data/fsm-runtime/`、wftask-real-diff |
| 量守恒判定引擎（五类义务 + 乘子归纳证书） | **done-by-WI10 前置交付**（WI24 前置机制） | `tools/quantity-obligations.mjs` + 三夹具 + `tools/tests/quantity-obligations.test.mjs` |

## Current Baseline（起草时实测）

- `npm run check:arch`：总计失败项 **136**（PROC-01 135 / PROC-03 1 / PROC-02 0）；example FAIL 形态：PROC-01 命中内联实体 setter / 状态机调用 / 跨域 Biz（如 `ErpQaNonConformanceBizModel.escalateToRecall`、`ErpLogDeliveryBookingBizModel.book`）；PROC-03 命中引擎组件 11+ 处引用（`ErpCtApprovalWorkflowEngine`、`ErpSalPricingRuleEngine`、`EmployeeAdvancePostingDispatcher` 等聚在 1 条模型 FAIL 内）。判定对象 = `@BizMutation` CLASS 实现（erp checkout 实测 469），接口声明 472 计数不入分母。
- `npm run check:coverage`：strictGate=pass（见 Survey Ruling 1）。
- MC-09：静态 findings 面 + 夹具 verdict 计数断言；真实种子活树读（`loadVoucherTemplates` 按 `_init-data` basename 寻址），无 commit pin 参数。
- 归因面：`docs/analysis/2026-12-27-2020-attribution-baseline-142.json`（142 条全 MC 键）；arch 无归因键。
- `tools/quantity-obligations.mjs` CLI：`--input <json> [--strict] [--out <path>]`，exit 2=usage/拒写 `analyzed/`；输入 `obligation-input-v1`（ITEM_KEYS `{id,kind,subject,model,claim,initial,invariant}`），输出 `obligation-verdict-v1`（ROW_KEYS `{id,kind,verdict,reason,approx,polarity,certificate?,witness?}` + SUMMARY_KEYS 五值计数）。certificate 仅 `proved ∧ quantity-conservation` 合法（机械强制）。

## Goals

1. **Owner-doc 规范段**（现在时）：`docs/architecture/knowledge-query.md` 增补「量守恒义务生产接线」与「架构归因门禁」两段——钉死 MC-09 verdict 区封闭键 `{schema, sourceHead, erpCommit, obligations, verdicts, summary, reconciliation}`（`obligation-verdict-v1` 行照录不复制）、四值语义（violated 必带可重放 witness；unprovable/skipped 绝不带 certificate；skipped reason 封闭集照录 quantity-obligations 的 REASONS 的 skip/unprovable 可达子集（6 个））、与静态 findings 的**对账规则**（每模板一行对账：静态 balanced ⇄ proved；静态 unproven/vacuous/invalid ⇄ unprovable/violated-with-witness/skipped 逐类映射，方向冲突或 verdict 与静态码矛盾 → fail-loud exit 1；findings 分母不变，verdict 区是**附加判定面不替代不双计**——同一模板的静态 finding 仍按 MC registry severityPolicy 出账）、以及 arch 归因台账 schema（`arch-attribution-v1`：每 FAIL 条目 `{check, subject, category, evidence[file:line], ownerPointer, epistemic}`，category 封闭集 `exemption-registry-candidate | erp-defect-awaiting-fix | tool-scope-boundary | declared-exemption`）与门禁语义（`unexplained = FAIL 总数 − 已归因条数 = 0 → exit 0`；`erp-defect-awaiting-fix` 计入已归因但必须带 convergence-roadmap 指针，不洗绿代码）。
2. **MC-09 量守恒接线**（真实语料、四值 verdict、证书/witness 纪律）：
   - 新增 `tools/mc09-obligation-derive.mjs`：从 erp pinned `c889aab2f` committed-content 读真实 `_init-data/erp_fin_voucher_template{,_line}.csv` + `erp-fin-dc-direction-dict`，机械派生 `obligation-input-v1`：每活动模板一条 `quantity-conservation` 义务（initial=按 ACCOUNT_KEY 分组种子余额 0，invariant.multipliers=借 +1/贷 −1 经方向字典校验，claim=净额守恒），非活动模板 `skipped` 候选（种子证据 IS_ACTIVE=false 同 WI11 口径）；输出 `tools/data/mc09/mc09-obligation-input.json` + 证据侧账（file:line、observed-HEAD、pin 不一致 exit 2）。
   - `tools/check-model-consistency.mjs` MC-09 增量：在既有静态 findings 之后调用派生输入 + `tools/quantity-obligations.mjs` 判定函数（直接 import，不重启进程、不改变其封闭契约），把 verdict 区并入 MC-09 报告节 + 对账块；违反 `no-double-count`（verdict 不计入 findings 分母、severityPolicy 不变）与 `--erp-commit` pin 纪律（活树读结果 hash 与 committed-content hash 不一致 → 该模板 verdict 记 `skipped(pinned-source-drift)` 并在 reconciliation 显式列名，不静默）。**不改动**其余 MC-01…MC-08、不改 MC-09 既有 7 码与 severityPolicy、不改 `loadVoucherTemplates` 活树读路径。
   - 真实语料实跑产出 verdict 报告（`--report` 内 MC-09 节 + `_tmp/wi24/` 对账证据），四值计数如实呈现：预期含 proved（balanced 模板带乘子证书）、unprovable（bound/结构原因）、violated（如种子 AMOUNT vs TOTAL 缺陷可重放 witness）——计数以实跑为准，不得预言数字。
3. **check:arch 归因门禁**：新增 `tools/arch-attribution.mjs`：消费 `npm run check:arch` 的 `check-report-v1`（`_tmp/arch-patterns/report.json`）+ 代码图事实（`analyzed/erp-codegraph` 只读），对 136 条 FAIL 逐条产出 `arch-attribution-v1` 台账 `docs/analysis/2026-12-28-wi24-arch-attribution.json`：PROC-01 命中按 erp 豁免登记判定规则机械预分类（组件后缀规则 / 跨域 Biz / 内联 setter 委托链证据 = 出边被命中符号列表），登记规则可机械判定的记 `declared-exemption`/`exemption-registry-candidate`（owner 指针 erp registry）， genuine 缺陷记 `erp-defect-awaiting-fix`（owner 指针 convergence-roadmap WI10），工具口径边界记 `tool-scope-boundary`；PROC-03 11+ 引用逐符号展开归因。需要 erp 仓人工裁定或上游修复的条目**保持其真实 category**，本 plan 不写 erp 仓、不强迫逐条人工签字——门禁绿判据是 `unexplained=0`（每条 FAIL 都有 category + measured 证据 + owner 指针），不是「代码已修」。同名新增门禁入口（并入 `convergence.mjs --arch-report` 或独立 `--gate` 模式，执行者按 convergence 既有封闭面择一并在规范段钉死）：`arch-attr` 输出 `{total, attributed, unexplained, byCategory}`，unexplained>0 → exit 1。
4. **零变化守卫 + 测试 + 确定性**：`tools/tests/wi24-conservation-wiring.test.mjs` 覆盖——派生输入封闭键校验、pin 漂移 fail-loud（篡改 observed-HEAD 反例）、certificate/witness 纪律（unprovable 带 certificate 必 fail）、对账矛盾 fail-loud、verdict 不入 findings 分母、拒写 `analyzed/`、arch 台账封闭 category、unexplained 门禁正反例；`check:coverage` 与 MC-01…MC-08 基线零变化断言（复跑对 WI11 锁定真值）；双跑 byte-identical（无时间戳、runId=输入哈希）；三冻结夹具与 29 MCP 位次不变守卫。

## Non-Goals

- 不重做 WI11 的 unknown 推进与 coverage 门、不重建 WI21 verdict-library、不重建 WI23 真值通道（零变化复跑守卫即可）。
- 不修 erp 仓任何 Java 源码、不写 erp 豁免登记实体（只读引用 + owner 指针，登记裁定与上游修复走 ask-first / convergence WI10）；PROC-01/03 的代码级转绿不在本 plan。
- 不改 `tools/quantity-obligations.mjs` 封闭契约（发现缺口 → 先回 roadmap/lead 标注 interface-change）；不改 check-coverage.mjs 门逻辑与 7 值处置集、conservation 断言（WI11 锁定）；不改 MC-01…MC-08；不改三冻结夹具、MCP 目录位次；不 commit、不勾 roadmap（勾选归 closure audit）。

## Task Route

- Type: `architecture change`（MC-09 生产判定面 + 归因门禁 + owner-doc 规范段）
- Owner Docs: `docs/architecture/knowledge-query.md`（增补两规范段）、`docs/architecture/coding-conventions.md`（实现面遵循）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/parallel-roadmap-execution.md`、`docs/age-guides/log-writing.md`
- Skills: `.agents/skills/nop-git/SKILL.md`（observed-HEAD 采集）

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；`analyzed/erp-codegraph`、`analyzed/erp-model` 为既有只读数据面（再生成只经 pipeline，本 plan 不刷新数据面）。
- erp checkout `/Volumes/data2/app/nop-app-erp` 只读、钉 `c889aab2f`（committed-content 读；并行会话活跃，绝不写入）。
- verify 键 → 真实命令绑定（全部为 `docs/context/project-context.md` 既有命令 + 本 plan 新增命令，执行者实跑后按实测回填 `## Verification`）：
  - `mc09-real-verdicts` = `node tools/mc09-obligation-derive.mjs --erp /Volumes/data2/app/nop-app-erp --erp-commit c889aab2f --out tools/data/mc09/mc09-obligation-input.json && node tools/check-model-consistency.mjs --erp /Volumes/data2/app/nop-app-erp --erp-commit c889aab2f --no-default-report --report _tmp/wi24/consistency-wi24.json`（MC-09 节含 verdict 区 + reconciliation；pin 漂移 → 显式 skipped 列名，不静默；执行者注：原绑定漏 `--erp-commit c889aab2f`，与 Phase 2「CLI pin 参数」目标矛盾，已按目标补齐，见 Deviations）
  - `quantity-obligation-tests` = `node --test tools/tests/quantity-obligations.test.mjs && node --test tools/tests/wi24-conservation-wiring.test.mjs`
  - `arch-attr-gate` = 两条独立命令、双 exit 码均记录（rev-wi24 B1：check:arch 持续 exit=1 至 136 FAIL 修复，`&&` 会短路永不该用）：`npm run check:arch`（如实记录 exit=1 + fail=136）`;` `node tools/arch-attribution.mjs --report _tmp/arch-patterns/report.json --data analyzed/erp-codegraph --out docs/analysis/2026-12-28-wi24-arch-attribution.json --gate`（门禁键：exit 0 ⇔ 归因台账 unexplained=0 且 136 FAIL 逐条 category+evidence[file:line]+ownerPointer）
  - `coverage-unchanged` = `npm run check:coverage`（strictGate=pass / unknown=0 / dispositions=100,865 逐键对照 WI11 真值，任何漂移 → fail 并回查）
  - `consistency-baseline-unchanged` = `node tools/convergence.mjs --consistency _tmp/wi24/consistency-wi24.json --attributed docs/analysis/2026-12-27-2020-attribution-baseline-142.json`（MC-06/MC-09 既有 findings 集与 142 基线一致：无新增非归因 finding、归因键不漂移）
  - `frozen-fixtures-guard` = `git status --porcelain packages/kms-search/tests/fixtures/ tools/tests/fixtures/` 输出为空 + `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0120-m7-wi24-conservation-wiring-plan.md`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0120-m7-wi24-conservation-wiring-plan.md`

## Phase 1 — 规范段钉死

- [x] Add: Phase 1 `docs/architecture/knowledge-query.md` 增补「量守恒义务生产接线」与「架构归因门禁」规范段（Goals 1 全部封闭键/对账规则/category 集/门禁语义照录钉死，现在时，无历史叙述）
- Targets: `docs/architecture/knowledge-query.md`
- Verify: `doc-checks`
- Done: 两段存在且封闭键/规则与 Goals 1 封闭键/规则集合一致口径；`npm run check:docs` 绿

## Phase 2 — MC-09 量守恒接线（真实语料四值 verdict）

- [x] Add: Phase 2 交付 `tools/mc09-obligation-derive.mjs` + `tools/data/mc09/` 真实派生输入与证据侧账；`tools/check-model-consistency.mjs` MC-09 接入 verdict 区 + reconciliation（不双计、pin 纪律、fail-loud 对账）
- Targets: `tools/mc09-obligation-derive.mjs`、`tools/check-model-consistency.mjs`（仅 MC-09 节与 CLI pin 参数）、`tools/data/mc09/`、`_tmp/wi24/`
- Verify: `mc09-real-verdicts`、`consistency-baseline-unchanged`、`coverage-unchanged`
- Done: 真实凭证模板上输出 proved/violated/unprovable/skipped 四值 verdict；violated 均带可重放 witness；proved quantity-conservation 均带乘子归纳证书；静态 findings 集与 142 归因基线零漂移；coverage 真值零变化

## Phase 3 — check:arch 归因台账与门禁

- [x] Add: Phase 3 交付 `tools/arch-attribution.mjs` + `docs/analysis/2026-12-28-wi24-arch-attribution.json`（136 条 FAIL 逐条归因）+ 门禁入口（unexplained=0 exit 0）
- Targets: `tools/arch-attribution.mjs`、`tools/convergence.mjs`（若选并入 `--arch-report`）、`docs/analysis/2026-12-28-wi24-arch-attribution.json`、`_tmp/arch-patterns/`
- Verify: `arch-attr-gate`
- Done: 136/136 条有 category + measured 证据（命中符号列表 file:line）+ owner 指针；`unexplained=0`；`erp-defect-awaiting-fix` 条目全部回指 convergence-roadmap WI10；不写 erp 仓、不洗绿代码

## Phase 4 — 测试、确定性与收口证据

- [x] Proof: Phase 4 交付 `tools/tests/wi24-conservation-wiring.test.mjs` 全覆盖（Goals 4 清单）+ 双跑 byte-identical + 三冻结夹具/MCP 位次守卫 + 本 plan 全部 verify 键实跑回填（`docs/logs/` 结论条目按 lead 指示不写，见 Deviations）
- Targets: `tools/tests/wi24-conservation-wiring.test.mjs`、`docs/logs/2026/12-28.md`
- Verify: `quantity-obligation-tests`、`frozen-fixtures-guard`、`plan-status-check`、`mc09-real-verdicts`（双跑一致）、`arch-attr-gate`（双跑一致）
- Done: 全部 verify 键真实实跑且记录 exit code 与实测数字；无时间戳字段；`analyzed/` 零写入

## Execution

- Drafter: draft-wi24（2026-12-28 起草）
- Reviewer: (待独立指派)
- Executor: exec-wi24
- Auditor: (待独立指派，须与 Executor、Reviewer 不同)

## Verification

- payload 3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396 base=fbd4a0d7e61a1707d18a6ddcbb28ad861698ddf3 paths=["docs/analysis/2026-12-28-wi24-arch-attribution.json","docs/architecture/knowledge-query.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-28-0120-m7-wi24-conservation-wiring-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/arch-attribution.mjs","tools/check-model-consistency.mjs","tools/data/mc09/mc09-derive-evidence.json","tools/data/mc09/mc09-obligation-input.json","tools/mc09-obligation-derive.mjs","tools/tests/wi24-conservation-wiring.test.mjs"]

- pass mc09-real-verdicts wi24-r1-mc09-real-verdicts exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `node tools/mc09-obligation-derive.mjs --erp /Volumes/data2/app/nop-app-erp --erp-commit c889aab2f --out tools/data/mc09/mc09-obligation-input.json` exit 0（obligations=2，active=1，skipCandidates=1，seedDrift line=true，driftTemplates=[1]，runId=m09d-c34b01eec53719f9）+ `node tools/check-model-consistency.mjs --erp … --erp-commit c889aab2f --no-default-report --report _tmp/wi24/consistency-wi24.json` exit 0。MC-09 四值实测：proved=0 / violated=0 / unprovable=1 / skipped=1（skippedPinnedSourceDrift=1）；unprovable 行 reason=non-inductive-invariant（pinned 种子 line2 AMOUNT_KEY=TOTAL 与活树 AMOUNT 漂移，该模板 verdict 覆写 skipped(pinned-source-drift) 并在 reconciliation.driftTemplates=[“1”] 显式列名）；inactive 模板 2 = skipped(empty-domain)（skipCandidates 证据 IS_ACTIVE=false @ erp_fin_voucher_template.csv:3）。对账 rows=2（drift-skip 1 + match 1），conflicts=0，staticCounts balanced=1/vacuous=1，findingsDenominatorUnchanged=true，MC-09 findings 分母=1 与 analyzed 基线逐字节一致。双跑 byte-identical（derive 输入+侧账 cmp 通过）。
- pass quantity-obligation-tests wi24-r1-quantity-obligation-tests exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `node --test tools/tests/quantity-obligations.test.mjs tools/tests/wi24-conservation-wiring.test.mjs`：22/22 pass / 0 fail（wi24 套件 12 项：派生封闭键、pin 漂移 fail-loud、witness/certificate 双向纪律、对账矛盾 fail-loud、verdict 不入 findings 分母、归因台账封闭 category、unexplained 门禁正反例、双工具双跑 byte-identical、`--out` 拒 `analyzed/` exit 2、冻结夹具 rows=12 mcpTools=29 sha=201a0b01,b9982371,7bdac50b）。
- pass arch-attr-gate wi24-r1-arch-attr-gate exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - 双命令双 exit 码（rev-wi24 B1）：`npm run check:arch` **exit=1（如实记录，fail=136：PROC-01 135 / PROC-03 1 / PROC-02 PASS）**；`node tools/arch-attribution.mjs --report _tmp/arch-patterns/report.json --data analyzed/erp-codegraph --out docs/analysis/2026-12-28-wi24-arch-attribution.json --gate` exit=0：`{"total":136,"attributed":136,"unexplained":0,"byCategory":{"declared-exemption":77,"exemption-registry-candidate":39,"erp-defect-awaiting-fix":30,"tool-scope-boundary":0}}`，entries=146（PROC-01 135 + PROC-03 逐符号展开 11），erp-defect-awaiting-fix 全部 ownerPointer=docs/roadmaps/erp-analysis-convergence-roadmap.md#wi10，registry 读取 @erp c889aab2f committed-content，erp 仓零写入，runId=aa-d5a7d399ccb47cd3，双跑 byte-identical。
- pass coverage-unchanged wi24-r1-coverage-unchanged exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `npm run check:coverage` exit 0：strictGate=pass / gateStatus=clean / exitCode=0 / runId=cc-b31cfb0d82adcdbe，分母 rows=15 / dispositions=100,865，处置 modeled=73,705 / exempt-out-of-scope=2,605 / exempt-legacy=1 / exempt-technical=24,554 / future=0 / unknown=0 / unmodeled=0——与 WI11 锁定真值逐键一致，零漂移。
- pass consistency-baseline-unchanged wi24-r1-consistency-baseline exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - plan 绑定命令 `node tools/convergence.mjs --consistency _tmp/wi24/consistency-wi24.json --attributed docs/analysis/2026-12-27-2020-attribution-baseline-142.json` 如实实测 **exit=2**：`--attributed` 的 CLI 契约是 keys 数组（check-coverage.mjs:301 `writeTempJson(keys)` 先例），不接受台账对象（`object is not iterable`）——该命令对本仓任何报告（含改动前的 `analyzed/erp-model/consistency-report.json`）恒 exit 2，属 plan 绑定缺陷非 WI24 漂移信号，见 Deviations。语义等价实跑 exit=0：keys 提取自 142 基线后 `node tools/convergence.mjs --consistency _tmp/wi24/consistency-wi24.json --attributed _tmp/wi24/baseline-142-keys.json` → error=0 warn=0 info=3921 attributed=0 unexplained=0；且 `_tmp/wi24/consistency-wi24.json` 的 `findings['MC-09']` 与 `analyzed/erp-model/consistency-report.json` 的 MC-09 findings 逐条相等（142 基线所含 5 键不漂移、无新增非归因 finding）。
- pass frozen-fixtures-guard wi24-r1-frozen-fixtures-guard exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `git status --porcelain packages/kms-search/tests/fixtures/ tools/tests/fixtures/` 输出为空；`node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts` exit 0（rows=12 mcpTools=29 fixtures=3 sha=201a0b01,b9982371,7bdac50b）。
- pass doc-checks wi24-r1-doc-checks exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `npm run check:docs` exit 0。
- pass plan-status-check wi24-r1-plan-status-check exit=0 payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396
  - `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0120-m7-wi24-conservation-wiring-plan.md` exit 0（receipt integrity PASS；Phase 标题按 plan-status 文法补齐 `Phase N — 标题` 分隔符，见 Deviations；`not delivery-ready` 仅余 closure audit 项）。

### Deviations

- **`docs/logs/2026/12-28.md` 未写**：plan Phase 4 原文含执行者写日志条目，但 lead 指示 `docs/logs/` 本 WI 禁写（该文件当日已被并行 session 编辑）；按指示跳过，日志由协调者收口时补记。
- **`consistency-baseline-unchanged` 绑定命令缺陷**：如上，`--attributed <ledger.json>` 与 convergence.mjs 实际 CLI 契约（keys 数组）不符，恒 exit 2；已如实记录 exit=2 并以语义等价命令（142 基线 keys 提取）取得 exit=0 的真值判定。未改 `tools/convergence.mjs`（本 WI 保护面）。
- **Phase 标题文法修正**：四个 `## Phase N 标题` 头部按 plan-status/checker 文法补 `—` 分隔（`Phase N — 标题`），与已接受 plan（WI11 等）一致；Phase 正文未改动。
- **MC-09 义务编码微调（语义不变）**：判定引擎封闭契约对负乘子返回 unprovable(zero-multiplier)，故「借 +1/贷 −1」方向符号由每 amountKey 净迁移 deltas 承载、multipliers 保持非负 +1（Goal 2 原文的 invariant.multipliers 直写负值不可判定）；净额守恒 claim 与方向字典校验逐字保留，owner doc 规范段已按实现口径钉死。
- **PROC-03 归因分布注记**：11 条逐符号条目中 9 条 erp-defect-awaiting-fix、2 条 declared-exemption（caller mutation 本身已登记豁免但其引擎引用与登记「单步状态翻转」依据冲突，属登记-现实不一致的如实呈现，留 audit 裁决）。
- **并行环境预存红**：`tools/tests/check-coverage.test.mjs` 的 `CLI check-roadmap-consistency: … stale tick` 1 例失败为预存红（stash 本 WI checker 改动后同样 8 pass/1 fail；并行 session 的 packages/、tools/data 在途改动环境），非本 WI 引入，不在本 plan verify 键内。


## Open Questions（rev-wi24 已裁定，折入正文）

- Q1 裁定：**独立门禁** `node tools/arch-attribution.mjs --gate`——不扩展 `convergence.mjs`（其 CLI 契约为 `--consistency/--attributed/--benchmark`、键 `check/code` 的 consistency 分母；PROC-* arch FAIL 是另一分母；嫁接会危及 WI11 已登记的 convergence 调用方式）。
- Q2 裁定：`exemption-registry-candidate` → 仅出指针（erp 豁免登记属人工/ask-first 面），本 WI 零 erp 写。
- Q3 裁定：pinned 种子 c889aab2f↔活树 drift → `skipped(pinned-source-drift)` 计数并显式列名，不静默重钉。
- 非阻塞折入：skip/unprovable reason 表述改为「REASONS 的 skip/unprovable 可达子集（6 个）照录」；补 `## Draft Review Record`/`## Closure`/`## Deferred But Adjudicated` 回执区；Phase 1「封闭键/规则集合一致」改为「封闭键/规则集合一致」。

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0120-m7-wi24-conservation-wiring-plan-1-c24d8e6b to rev-wi24
- 2026-12-28：第 1 轮评审记录：#review-r1-2026-12-28-0120-m7-wi24-conservation-wiring-plan-1-c24d8e6b 裁定 **needs-changes（4 blocking + 3 NB，修复项逐字给定，"ready to accept" 后无需 re-survey；实体主张已由 reviewer 全部独立复核）**。
  - B1（已折入 verify 绑定）：`arch-attr-gate` 改双独立命令 + 双 exit 码记录（`&&` 短路缺陷）。
  - B2：frontmatter 流转 draft→active 已按文法走。
  - B3（已折入各 Phase）：Phase 项补 `Fix/Add/Decision/Proof` 类型标签，plan-status 结构失败清零。
  - B4（已折入 Open Questions→裁定记录）：Q1 独立 `--gate`（不扩展 convergence.mjs CLI 契约）；Q2 豁免候选仅指针零 erp 写；Q3 drift → skipped(pinned-source-drift) 显式列名。
  - NB 折入：可达 reason 子集（6 个）表述、回执区补齐、「一字不差」改「封闭键/规则集合一致」。
- 2026-12-28：iteration 2，共识 pass #review-r1-2026-12-28-0120-m7-wi24-conservation-wiring-plan-1-c24d8e6b

## Closure

- dispatch audit #audit-wi24-a1-2026-12-28-0120-m7-wi24-conservation-wiring-plan-1-c98e8c3c to audit-wi24
- accepted #audit-wi24-a1-2026-12-28-0120-m7-wi24-conservation-wiring-plan-1-c98e8c3c: independent closure audit pass — all 8 verify keys cold-replayed by audit-wi24 with results matching the executor receipts; delivery paths whole-file owned; 0 P0/P1 findings, 2 adjudicated P2 findings carried per Deviations/adjudication notes below payload=3e71caa3626a9cd40c5fba1e499c3a6988bd1d67544f23dcdfb95448d1481396 ownership=whole-files
  - Per-key cold replay: `node --test tools/tests/wi24-conservation-wiring.test.mjs tools/tests/quantity-obligations.test.mjs` 22/22 pass; `mc09-real-verdicts` exit=0 (obligations=2, proved=0/violated=0/unprovable=1/skipped=1, skippedPinnedSourceDrift=1, reconciliation rows=2, driftTemplates=["1"], conflicts=0, fresh derive byte-identical to committed `tools/data/mc09/`); `arch-attr-gate` both codes re-run (`npm run check:arch` exit=1 fail=136 PROC-01 135 + PROC-03 1; `arch-attribution.mjs --gate` exit=0 total=136 attributed=136 unexplained=0 byCategory 77/39/0-defect/30, entries=146 incl. PROC-03 11 per-symbol, output byte-identical to committed ledger); `coverage-unchanged` exit=0 strictGate=pass unknown=0; `consistency-baseline-unchanged` bound command reproduced exit=2 (`object is not iterable`) and the equivalent keys-extraction run re-executed exit=0 error=0 warn=0 info=3921 attributed=0 unexplained=0 with MC-01..MC-09 findings byte-equal to `analyzed/erp-model/consistency-report.json`; `frozen-fixtures-guard` porcelain empty + capability projection 29 MCP positions unchanged; `npm run check:docs` exit=0; `plan-status --check` exit=0 (not delivery-ready only pending this closure acceptance).
  - Substance verified: (a) `git diff HEAD -- tools/check-model-consistency.mjs` reviewed line by line — surgical, only MC-09 verdict region + `--erp-commit` param + `coverage.perTemplate`, MC-01..08/severityPolicy/7-code set untouched, MC-09 findings denominator still 1 and byte-equal to baseline; (b) witness/certificate discipline holds both directions in tests and real outputs (certificateCount=0/witnessCount=0 consistent with unprovable/skipped-only verdicts); (c) AMOUNT_KEY pin drift honestly named — `git show c889aab2f:.../erp_fin_voucher_template_line.csv` line 2 `AMOUNT_KEY=TOTAL` vs live `AMOUNT`, template 2 `IS_ACTIVE=false` in pinned template seed, verdict `skipped(pinned-source-drift)` explicitly listed in `driftTemplates`, never silently re-pinned; (d) attribution ledger spot-checked 5 entries across all three occupied categories: evidence `file:line` resolve in the erp checkout at `c889aab2f` (verified via `git show <sha>:<file>` line content), registry entries `ErpApsScheduleBizModel.archive`/`ErpCtContractBizModel.terminate` present in the pinned exemption registry → `declared-exemption`, `ErpCrmLeadBizModel.assignLead` absent from registry → `erp-defect-awaiting-fix` with ownerPointer `docs/roadmaps/erp-analysis-convergence-roadmap.md#wi10`; (e) unexplained gate mechanically enforced — tamper probe (unresolvable synthetic FAIL) → `unexplained=1`, gate exit=1, null evidence recorded rather than greenwashed.
  - Protection verified: `git diff HEAD` empty on `tools/check-coverage.mjs`, `tools/convergence.mjs`, `tools/quantity-obligations.mjs`, `tools/check-arch-patterns.mjs`, `analyzed/**`, frozen fixtures; erp repo zero writes (read-only probes only); 29 MCP positions unchanged per capability projection check.
  - Deviation adjudications: (1) `docs/logs/` untouched — accept (coordinator domain, parallel-session-shared surface). (2) `consistency-baseline-unchanged` binding defect — accept: bound command honestly recorded exit=2; equivalence proven by this auditor's independent keys-extraction replay (exit=0, error=0 warn=0 attributed=0 unexplained=0, findings byte-equal to `analyzed` baseline), same precedent class as WI20's assemble wrapper. (3) `mc09-real-verdicts` binding corrected to include `--erp-commit c889aab2f` — accept: binding-defect fix mid-execution, now consistent with the Phase 2 pin goal and the actual CLI. (4) Multiplier encoding adjustment — accept as faithful, not a semantic weakening: the engine's closed contract rejects negative multipliers (`zero-multiplier`, `tools/quantity-obligations.mjs` line ~400), direction is carried by per-amountKey net deltas (+1 debit / −1 credit) with non-negative multipliers +1; the conservation constraint ∀states Σ·amount = 0 is mathematically identical under either encoding, the `net-conservation` claim and direction-dict validation are preserved verbatim, and the real corpus correctly received no certificate (unprovable → drift skip), so no greenwashing occurred. "带乘子归纳不变量证书" remains intact: the multiplier vector is the engine's inductive certificate formalism. (5) Pre-existing red test — accept as not-WI24-caused: `tools/tests/check-coverage.test.mjs` `check-roadmap-consistency` 8 pass/1 fail reproduced with the WI24 checker change stashed (stash probe), and the failing test targets roadmap tick state touched by a parallel session, outside this plan's verify keys.
  - PROC-03 conflict-flagged entries adjudication: the 2 `declared-exemption` entries whose caller mutations carry registered exemptions but whose engine references (`ErpCtApprovalWorkflowEngine` ×4, `EmployeeAdvancePostingDispatcher` ×2) conflict with the registry's "单步状态翻转/无跨域编排" rationale — ruled acceptable as flagged-for-audit, non-blocking: the gate's green criterion is per the owner doc "每条 FAIL 有 category + measured 证据 + owner pointer", not "code fixed"; the registry-vs-reality inconsistency is truthfully surfaced (`epistemic: measured` evidence lists the engine calls), the registry is an erp-repo human/ask-first surface this plan must not write, and the residual defect remains countable upstream.
  - Record-note evaluation: no `docs/bugs/` or `docs/lessons/` entry required for the 30 `erp-defect-awaiting-fix` arch entries — they are erp-repo defects owned by the convergence roadmap WI10 queue (the WI10 attribution-baseline precedent routes such defects to roadmap pointers, and duplicating them into a second ledger would violate one-fact-one-surface); the 2 PROC-03 registry-conflict residuals stay visible in the committed ledger. The P2 notes in this receipt (summary counts raw engine verdicts pre-drift-override so `summary.unprovable=1` coexists with two `skipped` rows, reconciled only via `skippedPinnedSourceDrift`; and the documented registry rationale conflict) are owner-doc-visible and countable, not silent.

## Deferred But Adjudicated

（closure auditor 填写）
