---
status: active
mission: erp-guide-authoring
work-item: G2-WI4
verify: [doc-refs, doc-timeliness, registry-verify]
---

# 2026-12-24-1100-wi4-impl-guide-review-plan erp-impl-guide 逐条证据化复核（G2-WI4）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G2-WI4（deps WI1 已交付；erp 只读）
> Related: WI2 建议 I1–I3（`docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md`）；WI3 记录（`docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md`，15-vs-36 映射与 F-5/F-6 工具口径项）；lesson 09

## Current Baseline

- erp-impl-guide（只读 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-impl-guide/`）：README（配置优先入口 + 六类配置面表含升级影响列）+ 6 配置面文件（feature-flags / dictionaries / voucher-templates / master-data-config / permissions-config / deployment-config）+ recipes.md（10 行）。
- 权威源：`customization-capabilities.md`、erp 源/配置（orm、字典定义、feature 开关定义）、registry（87 entries；config-surface 13、recipes decision-row 10）。
- WI2 已实测：ErpFinVoucherTemplate.acctSchemaId（orm:594，账套级，无组织维度）；I1 = voucher-templates 升级影响 declared/inferred 双条目不一致；I3 = voucher-templates.md 未提 acctSchemaId。

## Goals

- recipes 10 行逐行复核：行文 / registry decision-row / erp 源（实际启用计数、live key/路径）三方交叉，判定 consistent / guide-stale / tool-false-positive / erp-defect candidate。
- 6 配置面文件逐文件复核：面/key 路径、部署方式、升级影响段、负例边界（cannot absorb → escalate）逐面验证。
- findings 落 `docs/analysis/2026-12-24-1200-impl-guide-evidence-review.md` 并注册 `docs/analysis/README.md`；含 I1–I3 处置小节。

## Non-Goals

- 不修改 erp（增补属 WI5）；dev-guide 复核属 WI3（已完成）；不实施任何建议。

## Task Route

- Type: audit/research（具名 findings 记录为交付物）
- Owner Docs: `docs/analysis/README.md`（索引行）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25；erp 只读；零新增依赖。
- Verification-key bindings：与 WI3 相同（doc-refs / doc-timeliness / registry-verify，命令同 `docs/plans/erp-guide-authoring/2026-12-24-0900-wi3-dev-guide-review-plan.md` 绑定表）。

## Phase 1 — recipes 10 行逐行复核

Targets: `docs/analysis/2026-12-24-1200-impl-guide-evidence-review.md`
Skill: none

- [x] (Proof) 逐行表（稳定列 row id / verdict / registry id / evidence paths）：10 行 × (行文 | registry decision-row 语义回读 | live key/路径 or 实际启用计数 | 判定)。
- [x] (Proof) code 级声明给 kind=code 证据（erp 源 file:line）；行数 pin（recipes 10 行）对 registry-verify 行数门交叉并写明 36-decision-row 映射中 recipes 占 10。

Exit Criteria:

- [x] 10/10 行有判定与证据；无「未核对」行。

## Phase 2 — 6 配置面文件复核与 findings 落库

Targets: `docs/analysis/2026-12-24-1200-impl-guide-evidence-review.md`, `docs/analysis/README.md`
Skill: none

- [x] (Proof) 6 文件逐文件：面/key、部署方式、升级影响段、负例边界逐面验证（每面至少核 1 个 live key/定义源 file:line）。
- [x] (Add) findings 按三型分组 + 建议动作（WI5 / erp 上游 / 工具口径），显式声明不实施；I1–I3 处置小节。
- [x] (Add) `docs/analysis/README.md` 索引行。
- [x] (Proof) 三个 verify key 实跑记录 exit code。

Exit Criteria:

- [x] 6/6 文件有判定与证据；每面负例边界有验证结论。
- [x] `doc-refs` / `doc-timeliness` / `registry-verify` exit=0。

## Execution

- Executor: executor-wi4

## Draft Review Record

- dispatch review #review-20261224-wi4-impl-review-1-e6f7a8b9 to review-wi4
- 2026-12-24：iteration 1，共识 accepted #review-20261224-wi4-impl-review-1-e6f7a8b9
  Reviewer verified live: recipes 10 rows (:9-18), registry config-surface 13 / recipes 10 counts, code anchors real (ErpInvConstants.java:16, ErpSalConstants.java:39, acctSchemaId orm, voucher-templates.json), bindings = WI3's executed-green set, scope clean. Non-blocking carried into execution: (a) permissions-config "82 个 action-auth.xml" vs measured 58 — likely guide-stale; runtime role grants not offline-verifiable, record "not-run-offline"; (b) deployment "18 份 application.yaml" vs glob 19 — reconcile exact pattern; runtime behaviors not-run-offline labeling; (c) dictionaries "279 个" vs measured 300 dict.yaml (registry already says 300) — third likely count finding. Executor to add a per-surface verified-offline vs not-run-offline line (WI2 Step-4 precedent).

## Verification

- measured (review, read-only erp): recipes 10/10 rows consistent with live file:line evidence (ErpInvConstants:16/51/53, ErpSalConstants:39/52/56, CostMethodResolver:33-47, orm:594 acctSchemaId, fin-voucher.fsm.xml:11); 6 files: 2 consistent / 4 guide-stale (dictionaries, voucher-templates, permissions-config, deployment-config), 0 erp-defect. Reconciled counts: permissions 82→58 (F-7), deployment 18→19/20 (F-8), dictionaries 279→300 (F-9), plus F-10 (acctSchemaId missing in voucher-templates.md + R12), F-12 (upgradeImpact declared/inferred double entries on two surfaces), F-13 (authority/impl-guide口径互不引用); all findings registered not implemented; I1–I3 dispositioned; runtime behaviors honestly marked not-run-offline per surface. Gates: doc-refs exit=0, doc-timeliness exit=0, registry-verify exit=0 (87 entries).
- payload effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a base=2b4584df966415af81062c20b1b02b7b01d9c6e7 paths=["docs/analysis/2026-12-24-1200-impl-guide-evidence-review.md","docs/analysis/README.md","docs/plans/erp-guide-authoring/2026-12-24-1100-wi4-impl-guide-review-plan.md","docs/roadmaps/erp-guide-authoring-roadmap.md"]
- pass doc-refs 20261224-wi4-lead-docrefs-1 exit=0 payload=effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a
- pass doc-timeliness 20261224-wi4-lead-doctime-1 exit=0 payload=effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a
- pass registry-verify 20261224-wi4-lead-regverify-1 exit=0 payload=effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a

## Closure

- dispatch audit #audit-20261224-wi4-impl-review-1-c4d5e6f7 to audit-wi4
- accepted #audit-20261224-wi4-impl-review-1-c4d5e6f7: independently re-verified against the live repo. Receipts PASS (paired review accept, Executor: executor-wi4, payload-keyed pass lines, roadmap G2-WI4 tick). Substance PASS: 10-row stable-column table all consistent; 6 files 2 consistent / 4 guide-stale / 0 erp-defect; per-surface offline vs not-run-offline honesty lines; findings typed with actions, 不实施; I1–I3 disposition; 36-decision-row mapping 11+15+10 recomputed from registry JSON. Auditor's independent erp recounts confirmed all three count findings (action-auth.xml 58 vs guide 82 → F-7; application.yaml 19 vs 18 → F-8; dict.yaml 300 vs 279 → F-9) plus code anchors ErpInvConstants.java:16/:51/:53, ErpSalConstants.java:39/:52/:56, CostMethodResolver.java:33-47 resolve order + :48 hardcoded isSupported (negative boundary live), orm:594 acctSchemaId, fin-voucher.fsm.xml:11; F-10/I3 grep=0 confirmed. Gates re-run all exit=0; fixed point reproduced payload=e3124fd2 base=2b4584df; plan-status --check receipt PASS; erp only pre-existing 78 _gen modifications. payload=effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a ownership=whole-files
- dispatch audit #audit-20261224-wi4-impl-review-2-d8e9f0a1 to audit-wi4
- accepted #audit-20261224-wi4-impl-review-2-d8e9f0a1: round-2 fixed point independently reproduced — snapshot at base 2b4584df gives payload effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a matching the plan; only digest-exempt finalization since round 1 (Closure receipts, re-key e3124fd2→effa1955); analysis record (113 lines), README index row and roadmap tick unchanged; plan-status --check PASS delivery-ready. payload=effa1955be802a3fbe3a43969ae7a140d2f987047791be85581bf1a7e555299a ownership=whole-files
