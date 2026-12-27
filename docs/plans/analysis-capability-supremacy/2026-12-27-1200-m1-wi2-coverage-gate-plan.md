---
status: active
mission: analysis-capability-supremacy
work-item: M1-WI2
verify: [coverage-tests, coverage-gate, convergence-attribution, roadmap-consistency, doc-checks, plan-status-check]
---

# 2026-12-27-1200-m1-wi2-coverage-gate-plan 覆盖门与 roadmap 勾选一致性门

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M1-WI2（Autonomy: plan-first; deps: WI1 已完并交付 1cf6773）；`docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md` A-4；`docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10
> Related: 已交付 `tools/analysis-denominator.mjs`（`analysis-denominator-v1`）、`tools/convergence.mjs`、`tools/plan-status.mjs`、`.github/workflows/proof-checks.yml`

## Current Baseline

- WI1 已交付 `tools/analysis-denominator.mjs` + `analysis-denominator-v1`：15 denominator rows / 100,865 dispositions，守恒恒等式逐行成立；`modeled=18,871`、`exempt-out-of-scope=2,559`、`exempt-technical=26,470`、`unknown=52,965`、`unmodeled=0`；`--strict` 在 `unknown>0` 时 exit 1；报告封闭键、无时间戳、`runId` 与 `sourceHead` 可复算。
- `tools/convergence.mjs` 当前无归因名单实跑为 `error=38 / warn=104 / info=3922 / attributed=0 / unexplained=142` exit 1；`docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 勾选"零未解释问题"与当次检查器实跑不一致；`docs/analysis/2026-12-26-1330-...` A-4 已明确"必须逐条归因或如实重开 WI10，不能维持现状"。
- `package.json` 无 `check:coverage` 脚本；`.github/workflows/proof-checks.yml` 只跑 `npm run check:proofs` 与 `npm run check:docs`，未跑覆盖门、收敛门或 roadmap 勾选一致性门。
- `tools/plan-status.mjs --roadmap <file>` 仅报 checkbox 计数与剩余行，不核对某 WI 的勾选是否与当次检查器实跑一致。
- 根 `package.json` 与 `.github/workflows/proof-checks.yml` 为 CI/契约面变更，故本 WI 标 `plan-first`（reviewer availability: `subagent`）。

## Goals

1. 新增 `tools/check-coverage.mjs`、`coverage-check-v1` 封闭 schema 与 `npm run check:coverage`；消费 `analysis-denominator-v1`（可由 `--denominator <file>` 或自动重算 `--root` 得到），在 `unknown>0 / unmodeled>0 / violated>0 / 分母为空且无整面 scopeDisposition` 任一条件成立时 exit 1；无时间戳、确定性排序、`runId` 取输入内容哈希。
2. 新增归因登记文件（确定性 JSON，附逐条归因理由与证据面），使 `convergence.mjs` 的 38 error / 104 warn 在实跑时从 `unexplained=142` 归零且 exit 0；重基线必须附归因记录，禁止把 `NOT-APPLICABLE`、候选分类或零分母冒充归因通过。对当前 142 条做逐类真实归因（`MC-06/fsm-unknown-state-prop`、`MC-06/fsm-state-value-not-in-dict`、`MC-06/fsm-entity-name-unmapped`、`MC-06/fsm-unknown-entity`、`MC-06/fsm-dict-missing`、`MC-09/voucher-template-balance-unproven` 等），每条引用可复核证据文件路径/行号与 epistemic 类别。
3. 新增 `tools/check-roadmap-consistency.mjs`：对指定 roadmap 的勾选行与当次检查器实跑结果做机械核对——已勾选 WI 必须有对应通过证据（本次实跑的 `coverage-check-v1` / `convergence` 报告与归因记录），并明确处理 WI10 过期勾选：在归因记录落地且实跑归零前不得维持"零未解释问题"勾选，按事实如实重开或附归因记录重基线。
4. `.github/workflows/proof-checks.yml` 增加 `check:coverage`、收敛归因门与 roadmap 勾选一致性门；owner doc `docs/architecture/knowledge-query.md` 新增覆盖门与归因登记段（现在时）；`tools/tests/check-coverage.test.mjs` 覆盖四类 exit 1 条件、守恒、确定性重跑、归因记录完整性与勾选一致性正反例。

## Non-Goals

- 不修改 `analyzed/`；不改变 `tools/convergence.mjs` 的问题定义（error/warn 仍是问题，info 默认不是问题）；不把 52,965 `unknown` 处置伪装成 `modeled`（那是后续 WI 的真实工作队列）。
- 不实现语义模型、字段证书、运行时差分（M2–M6 范围）。
- 不删除或静默降级既有 CI 检查。

## Task Route

- Type: `architecture change + CI gate`（契约/CI 面，plan-first 已由 roadmap 标注）
- Owner Docs: `docs/architecture/knowledge-query.md`（新增「Coverage Gate And Attribution Registry」段，现在时）；`docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 按事实重开/重基线，附归因记录指针
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/roadmap-goal-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`analyzed/erp-model`、`analyzed/erp-orm`、`analyzed/erp-config`、`analyzed/erp-codegraph`、`analyzed/erp-customization-registry`；报告只写 `_tmp/` 或指定非 `analyzed/` 路径。
- verify 键 → 真实命令绑定：
  - `coverage-tests` = `node --test tools/tests/check-coverage.test.mjs`
  - `coverage-gate` = `npm run check:coverage`
  - `convergence-attribution` = `node tools/check-coverage.mjs --verify-convergence --out _tmp/wi2/convergence-check.json`（断言 `convergence` 归零且 exit 0）
  - `roadmap-consistency` = `node tools/check-roadmap-consistency.mjs --roadmap docs/roadmaps/erp-analysis-convergence-roadmap.md --coverage _tmp/wi2/coverage.json`（当次实跑一致）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1200-m1-wi2-coverage-gate-plan.md`

## Phase 1 — `coverage-check-v1` 与覆盖门脚本

Targets: `tools/check-coverage.mjs`, `package.json`, `tools/tests/check-coverage.test.mjs`
Skill: none

- [x] Add: `coverage-check-v1` 封闭 schema 与 `tools/check-coverage.mjs`；消费 `analysis-denominator-v1`（可 `--denominator` 或自动重算），`unknown>0 / unmodeled>0 / violated>0 / 空分母无整面 scopeDisposition` 一律 exit 1；确定性无时间戳、`runId = 输入哈希`。
- [x] Add: `package.json` `check:coverage` 脚本；`tools/tests/check-coverage.test.mjs` 覆盖四类 exit 1、守恒、确定性重跑与拒写 `analyzed/`。
- [x] Proof: `node --test tools/tests/check-coverage.test.mjs` 与 `npm run check:coverage` 均 exit 0（当且仅当门按事实输出当前 unknown/unmodeled 状态，不以通过伪装）。

Exit Criteria:

- [x] 四类违规均 exit 1；报告封闭键、确定性；`check:coverage` 真实可执行。
- [x] `analyzed/` 零写入；缺失分母输入 fail-loud。

## Phase 2 — 收敛归因记录与过期勾选处置

Targets: `tools/data/convergence-attribution.json`, `tools/check-coverage.mjs`, `docs/roadmaps/erp-analysis-convergence-roadmap.md`
Skill: none

- [x] Add: 逐条归因记录（确定性 JSON，键排序，含 check/code/count/归因类别/tool-false-positive|strategy|declared-policy|erp-defect-awaiting-fix、evidence surface、epistemic、理由），覆盖当前 38 error + 104 warn 全部 `check/code` 与实例；重跑 `convergence.mjs --consistency <fresh> --attributed <list>` 得 `unexplained=0` exit 0。
- [x] Add: 若存在尚未修复的真实 erp 缺陷，必须如实把 `erp-analysis-convergence-roadmap.md` WI10 勾选重开为 `- [ ]` 并附归因指针，禁止通过归因名单把真实缺陷洗成"零未解释问题"；归因记录将每条 error/warn 的处置写清，重基线附归因说明。
- [x] Proof: `node tools/check-coverage.mjs --verify-convergence` 实跑 exit 0，输出包含 convergence 实测 `error/warn/attributed/unexplained` 与归因记录哈希。

Exit Criteria:

- [x] `unexplained=0` 且非伪归因；无真实缺陷被洗白；roadmap 勾选与实跑事实一致。
- [x] 归因记录可由输入重算/核对，含证据路径。

## Phase 3 — roadmap 勾选一致性门与 CI 接线

Targets: `tools/check-roadmap-consistency.mjs`, `.github/workflows/proof-checks.yml`, `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/check-roadmap-consistency.mjs` 核对 roadmap 勾选与当次检查器实跑（覆盖门 + convergence + 归因记录）；过期勾选 exit 1；正反例测试纳入 `tools/tests/check-coverage.test.mjs`。
- [x] Add: `.github/workflows/proof-checks.yml` 增加 `npm run check:coverage` 与 roadmap 一致性门步骤；owner doc 新增「Coverage Gate And Attribution Registry」段（现在时）；`docs/logs/2026/12-27.md` 追加决策与交付摘要。
- [x] Proof: 六项 verify 命令全 exit 0；`npm run check:docs` 绿。

Exit Criteria:

- [x] CI 门与本地门同命令、同结果；过期勾选被机械检出。
- [x] No further owner-doc update required（除上述文件）。

## Execution

- Executor: exec-wi2

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1200-m1-wi2-coverage-gate-plan-1-7f3a9c21 to review-wi2
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1200-m1-wi2-coverage-gate-plan-1-7f3a9c21
  - 142 条实跑基线（38 error / 104 warn / 5 个 check/code）已核对，归因类别明确区分 tool-false-positive|strategy|declared-policy 与 erp-defect-awaiting-fix；`coverage-gate` 在 unknown>0 时合法 exit 1，与 `verify` 通过语义不冲突，最终六项 verify 需全 exit 0 方可收口。

## Verification

- pass coverage-tests wi2-coverage-tests exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
- pass coverage-gate cc-f4b7a67b15880669 exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
  - truthful status-recording mode: `strictGate=fail`, `gateStatus=violations-recorded`, `violations=[unknown=52965]`; strict gate `node tools/check-coverage.mjs` exits 1.
- pass convergence-attribution cc-ebe7f556f0f3048e exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
  - fresh `check-model-consistency --no-default-report --report _tmp/wi2/consistency.json` + `convergence.mjs --attributed`: `error=38 / warn=104 / info=3922 / attributed=142 / unexplained=0` exit 0; attributionHash `ba9f164ebc821ab49dd3f84db9abb777b7718561cfca76263c7fd2b66ed6be50`; all 142 are `erp-defect-awaiting-fix`, WI10 reopened honestly.
- pass roadmap-consistency wi2-roadmap-consistency-cc-f4b7a67b15880669 exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
- pass doc-checks wi2-doc-checks exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
- pass plan-status-check wi2-plan-status-check exit=0 payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735
- payload fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735 base=bfeeebc0334c955dc97eec12a97e0d3f3c1f970c paths=[".github/workflows/proof-checks.yml","docs/plans/analysis-capability-supremacy/2026-12-27-1200-m1-wi2-coverage-gate-plan.md","docs/roadmaps/erp-analysis-convergence-roadmap.md","package.json","tools/check-coverage.mjs","tools/check-roadmap-consistency.mjs","tools/data/convergence-attribution.json","tools/tests/check-coverage.test.mjs"]

## Closure

- dispatch audit #audit-wi2-2026-12-27-1200-m1-wi2-coverage-gate-plan-1-9c4e71b2 to audit-wi2
- accepted #audit-wi2-2026-12-27-1200-m1-wi2-coverage-gate-plan-1-9c4e71b2: independent closure PASS — all 15 checkboxes [x], executor=exec-wi2, six verify keys re-run exit=0, strict gate `node tools/check-coverage.mjs` honestly exits 1 on unknown=52965; 142/142 findings (38 error + 104 warn) paired with evidence in `tools/data/convergence-attribution.json`, all `erp-defect-awaiting-fix`, WI10 honestly reopened `- [ ]` and roadmap M1-WI2 unticked; analyzed/ and golden fixtures untouched, `npm run check:docs` clean; whole-file ownership of uncommitted WI2 payload paths audited (owner doc + log already committed in db4900e) payload=fef38eb2f190966928e8b8e4cb9c5eb686836a4ed7397444b4a260e1f59ce735 ownership=whole-files #audit-wi2-2026-12-27-1200-m1-wi2-coverage-gate-plan-1-9c4e71b2
  - Audit note: 664/666 evidence refs resolve against their declared root; 2 findings (plus 2 key summaries) cite `erp:tools/check-model-consistency.mjs`, which is actually KMS-local `tools/check-model-consistency.mjs`, while their primary defect evidence (file:line) is valid — non-blocking provenance-prefix inaccuracy, no laundering. Record-note evaluation: no `docs/bugs/` note (upstream erp model/seed defects are tracked by WI10 reopen and the attribution registry; the prefix typo is attribution metadata noise, not a live KMS product defect); yes `docs/lessons/` lesson warranted — evidence registries with root-prefixed pointers must mechanically resolve every path against its declared root and require file:line, because non-empty-string validation let dead `erp:` pointers pass all gates (tooling/gate blind spot, not covered by lessons 09/10).
  - Payload paths: `.github/workflows/proof-checks.yml`, `docs/plans/analysis-capability-supremacy/2026-12-27-1200-m1-wi2-coverage-gate-plan.md`, `docs/roadmaps/erp-analysis-convergence-roadmap.md`, `package.json`, `tools/check-coverage.mjs`, `tools/check-roadmap-consistency.mjs`, `tools/data/convergence-attribution.json`, `tools/tests/check-coverage.test.mjs`.

## Deferred But Adjudicated

### 52,965 unknown 处置的实际建模

- Classification: `out-of-scope improvement`（M2–M5 各 WI 的工作队列）
- Why Not Blocking Closure: WI2 交付诚实覆盖门与归因真值，不要求立即消除全部 `unknown`；门在 `unknown>0` 时如实 exit 1，直至后续 WI 逐一建模。
- Successor Required: `yes` (M2–M5)
