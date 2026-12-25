---
status: active
mission: erp-guide-authoring
work-item: G2-WI3
verify: [doc-refs, doc-timeliness, registry-verify]
---

# 2026-12-24-0900-wi3-dev-guide-review-plan erp-dev-guide 逐条证据化复核（G2-WI3）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G2-WI3（deps WI1 已交付 commit `6c9beaf0`；erp 只读）
> Related: WI2 演练建议 D1–D4（`docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md`）；lesson 09；WI4（impl-guide 对应项）

## Current Baseline

- erp-dev-guide（只读 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/`）：README 索引 + decision-matrix.md（15 行）+ 8 手段文件（model-first / delta-customization / reserved-layer / processor-extension / derived-fields / dynamic-models / module-assembly / tenant-overlay）+ verification-checklist.md。
- 权威源：`nop-app-erp/docs/architecture/customization-capabilities.md`（能力权威）、erp 源码（orm/beans/delta）、`analyzed/erp-customization-registry/registry.json`（87 entries）、`analyzed/erp-assembly/beans.json`（delta-files=28 / delta-beans=29）。
- 已知偏差源（lesson 09 / WI7 P2 / WI2 D1–D4）：registry 关键词首命中误分类、upgradeImpact absent/双条目不一致、MC 引用不可达。

## Goals

- decision-matrix 15 行逐行复核：每行对 registry entry（类别语义回读，非 means 排序）、erp 能力权威/源码、行数 pin 统计三方交叉，行结论 = 一致 / guide-stale / tool-false-positive / erp-defect 候选 + 证据路径。
- 8 手段文件逐文件复核：定制点、最小 delta 形状、升级影响段、验证段与 registry means-surface entry + erp 源交叉核对。
- findings 落具名记录 `docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md` 并注册 `docs/analysis/README.md`。

## Non-Goals

- 不修改 erp 任何文件（增补属 WI5）；不修改 registry 工具/数据；impl-guide 复核属 WI4。
- 不把 registry means 列当真值（lesson 09：每条结论以语义源交叉核对为准）。

## Task Route

- Type: audit/research（具名 findings 记录为交付物）
- Owner Docs: `docs/analysis/README.md`（索引行）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25；erp checkout 只读；零新增依赖。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify` |

## Phase 1 — decision-matrix 15 行逐行复核

Targets: `docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md`
Skill: none

- [x] (Proof) 建立逐行复核表：15 行 × (matrix 行文 | registry entry id + 类别语义回读结论 | erp 能力权威/源码证据 | 判定 + epistemic)。
- [x] (Proof) 每行给出判定（consistent / guide-stale / tool-false-positive / erp-defect candidate）+ 证据路径：存在 code 级声明的行必须给 kind=code 证据（erp 源文件 file:line）；纯能力级行可用能力权威 doc 证据。
- [x] (Proof) 行数与 pin 统计交叉：matrix 15 行对 registry decision-row 计数、`registry-verify` 行数门；显式写明映射（registry 36 decision-row 覆盖双 guide + 能力权威，15 vs 36 非失配）。
- [x] (Proof) delta 装配统计交叉：各手段文件的 delta 声明抽样对 `analyzed/erp-assembly/beans.json`（delta-files=28 / delta-beans=29）核对并记录。

Exit Criteria:

- [x] 15/15 行全部有判定与证据路径；无「未核对」行。
- [x] 逐行表含稳定列（row id / verdict / registry id / evidence paths），可被后续 check 脚本机械计数。
- [x] findings 记录含 D1–D4 处置小节（逐条标注被哪些复核行确认/细化），保证 WI6 消费可追踪。

## Phase 2 — 8 手段文件复核与 findings 记录落库

Targets: `docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md`, `docs/analysis/README.md`
Skill: none

- [x] (Proof) 8 手段文件逐文件：定制点/最小 delta 形状/升级影响/验证段 vs registry means-surface entry + erp 源（bean/orm/xml）交叉，逐文件判定 + 证据。
- [x] (Add) findings 汇总节：按三型（tool-false-positive / guide-stale / erp-defect）分组列出全部非一致项，每条带建议动作（WI5 增补 / erp 上游登记 / 工具登记），显式声明本项不实施。
- [x] (Add) `docs/analysis/README.md` Reviews 索引行。
- [x] (Proof) 三个 verify key 实跑记录 exit code。

Exit Criteria:

- [x] 8/8 手段文件有判定与证据；findings 按三型分组且每条带建议动作与证据路径。
- [x] `doc-refs` / `doc-timeliness` / `registry-verify` exit=0。

## Execution

- Executor: executor-wi3

## Draft Review Record

- dispatch review #review-20261224-wi3-dev-review-1-d4e5f6a7 to review-wi3
- 2026-12-24：iteration 1，共识 accepted #review-20261224-wi3-dev-review-1-d4e5f6a7
  Reviewer verified live: 15-row matrix + 8 means files on disk; registry 87 entries (36 decision-row / 12 means-surface / …); method sound (lesson-09 semantic re-read enforced), scope read-only, verify bindings real. Non-blocking absorbed before dispatch: delta-assembly cross-check made an explicit checkbox; D1–D4 disposition subsection required in the findings record; code-kind evidence mandatory for code-level claims; stable per-row table columns for future mechanical counting; 15-vs-36 decision-row mapping must be stated (not a mismatch).

## Verification

- measured (review, read-only erp): 15/15 matrix rows consistent; 8 files: 6 consistent, 2 guide-stale (model-first.md:12 "162 ORM 模型" — measured 19 source ORM / 481 entities, no口径 yields 162; reserved-layer.md:13 "352 套" — measured 368 non-gen xbiz / 371 view / 369 xmeta); 6 findings F-1..F-6 registered by type with suggested actions, not implemented; delta assembly re-confirmed delta-files=28 / delta-beans=29 (all src/test-scope); 15-vs-36 mapping = 11 authority + 15 dev matrix + 10 impl recipes; D1–D4 all dispositioned (D1 refined to means-file upgrade sections; D4 narrowed to the authoring prompt, not the checklist). Gates: doc-refs exit=0, doc-timeliness exit=0, registry-verify exit=0 (87 entries).
- payload bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22 base=d2ade852b99e9da8e3fdf36c6d2ca4c22af45b6e paths=["docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md","docs/analysis/README.md","docs/plans/erp-guide-authoring/2026-12-24-0900-wi3-dev-guide-review-plan.md","docs/roadmaps/erp-guide-authoring-roadmap.md"]
- pass doc-refs 20261224-wi3-lead-docrefs-1 exit=0 payload=bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22
- pass doc-timeliness 20261224-wi3-lead-doctime-1 exit=0 payload=bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22
- pass registry-verify 20261224-wi3-lead-regverify-1 exit=0 payload=bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22

## Closure

- dispatch audit #audit-20261224-wi3-dev-review-1-b8c9d0e1 to audit-wi3
- accepted #audit-20261224-wi3-dev-review-1-b8c9d0e1: independently re-verified against the live repo. Receipts PASS (paired review accept, Executor: executor-wi3, payload-keyed pass lines, roadmap G2-WI3 tick). Deliverable substance PASS: 15-row stable-column table all consistent; 8/8 file verdicts (6 consistent / 2 guide-stale); 15-vs-36 mapping; delta cross-check 28/29; findings F-1..F-6 typed with actions, not implemented; D1–D4 dispositioned. Auditor's independent recounts confirmed both guide-stale findings from erp sources (F-1: no ORM 口径 yields 162, entities 481 ✓; F-2: xbiz=368 / view=371 / xmeta=369, manifest fullTripleEntities=368 — "352" matches nothing) plus DeltaResourceStore.java:40, ErpFinVoucher.view.xml:16, api-and-graphql.md:63, registry ids present. Non-blocking: "376 IErp*Biz" is loose-grep-reproducible (strict grep = 363) — counting 口径 nuance, no action this WI. Gates re-run all exit=0; fixed point reproduced payload=7129ed6f base=d2ade852; plan-status --check receipt PASS. erp drift (78 modified _gen/*.java, Dec 22 mtimes) confirmed pre-existing, not from this work item. payload=bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22 ownership=whole-files
- dispatch audit #audit-20261224-wi3-dev-review-2-f0a1b2c3 to audit-wi3
- accepted #audit-20261224-wi3-dev-review-2-f0a1b2c3: round-2 fixed point independently reproduced — snapshot at base d2ade852 gives payload bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22 matching the plan; only digest-exempt finalization since round 1 (Closure receipts, re-key 7129ed6f→bb2710a1); review record/analysis README/roadmap tick unchanged; plan-status --check PASS delivery-ready. payload=bb2710a12808232ede3b199326f708608ad2e7d20fbaa01aacdcc2b997720b22 ownership=whole-files
