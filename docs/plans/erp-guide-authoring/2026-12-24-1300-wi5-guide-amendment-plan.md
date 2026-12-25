---
status: active
mission: erp-guide-authoring
work-item: G3-WI5
verify: [doc-refs, doc-timeliness, registry-verify, registry-rerun]
---

# 2026-12-24-1300-wi5-guide-amendment-plan guide 增补批次（G3-WI5，唯一授权写 erp）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G3-WI5（deps WI3/WI4 已交付 commits `2b4584df` / `9a4bf849`）
> Related: WI3 findings F-1..F-4（`docs/analysis/2026-12-24-1000-dev-guide-evidence-review.md`）、WI4 findings F-7..F-10、F-13（`docs/analysis/2026-12-24-1200-impl-guide-evidence-review.md`）；F-5/F-6/F-11..F-12 为工具/registry 口径项 → WI6 决策，不在本项实施

## Current Baseline

- erp 仓库 HEAD `620ccc159`，写前 `git status --porcelain` 非空：78 个 `_gen/*.java` 既有漂移（mtime 2026-12-22，与本 roadmap 无关）——本项 commit 必须显式路径，严禁 swept-in。
- 待修 guide-stale 清单（全部已 measured 复核）：
  - F-1 `erp-dev-guide/model-first.md:12`「全仓 162 个 ORM 模型」→ 无口径可得 162；实测 19 个 source `app-erp-*.orm.xml`（manifest files=19）/ 481 实体。
  - F-2 `erp-dev-guide/reserved-layer.md:13`「19 模块 352 套」→ 实测 368 non-gen xbiz（371 view / 369 xmeta；manifest fullTripleEntities=368）。
  - F-3 `erp-dev-guide/processor-extension.md:24` invoice hook 文件名 → 实际 `ErpSalInvoiceProcessor.java:68`（Order:68 / Delivery:79 / Invoice:68）。
  - F-4 `erp-dev-guide` L15 附近 authority-matrix（nop-dyn EAV 首选）与 codegen 手段张力 → 补一句边界说明。
  - F-7 `erp-impl-guide/permissions-config.md:7`「82 个 action-auth.xml」→ 实测 58。
  - F-8 `erp-impl-guide/deployment-config.md:8`「18 份 application.yaml」→ module-*/erp-*-app 实测 19（含 app-erp-all 全集 20）。
  - F-9 `erp-impl-guide/dictionaries.md:8`「279 个 dict.yaml」→ 实测 300（与 `customization-capabilities.md:27` 一致）。
  - F-10 `erp-impl-guide/voucher-templates.md` + `recipes.md` R12 → 补 acctSchemaId（账套维度，空=全部账套）注记（orm:594）。
  - F-13 `voucher-templates.md` 补 Delta-vs-config 边界句：结构级（模板定义/表结构）→ dev 手段，数据级（模板数据/科目映射值）→ config（源 WI4 F-13/I2；两 README 已有权威交叉引用，无需再加）。
- erp-defect candidate = 0（无上游登记项）。

## Goals

- 把上述 guide-stale 修进 erp guide 文件（本 roadmap 唯一授权写 erp），改动最小化（计数/文件名/注记/引用行，不改表格结构与行数）。
- erp 侧 commit（显式路径，仅 guide 文件）+ erp 侧自查记录（本 plan Verification 内记录 erp before/after status 与 commit hash）。
- 修后 kms 侧重跑 registry extract `--verify`，给出计数变化证明（entries 数、id 变化数、行数 pin 15/10/8/11 不变）。

## Non-Goals

- 不修 F-5/F-6（工具口径）、F-11/F-12（registry/owner-doc 口径）——留 WI6 决策。
- 不改 erp 源码、不重排表格行、不动 `_gen/` 漂移文件。

## Task Route

- Type: documentation amendment（erp guide 文件，授权写入）
- Owner Docs: erp `docs/age-guides/erp-dev-guide/`、`erp-impl-guide/`；kms 侧 `docs/roadmaps/erp-guide-authoring-roadmap.md`（tick）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- erp 仓库可写（本项授权）；kms 工具链；零新增依赖。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/wi5-registry-after --verify` |
| `registry-rerun` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/wi5-registry-rerun --verify` 后 `diff -rq _tmp/wi5-registry-after _tmp/wi5-registry-rerun`（确定性） |

## Phase 1 — dev-guide 修正（F-1..F-4）

Targets: erp `docs/age-guides/erp-dev-guide/model-first.md`, `reserved-layer.md`, `processor-extension.md`, `README.md`
Skill: none

- [x] (Fix) F-1：model-first.md 计数改为实测口径（19 个 source ORM 模型文件 / 481 实体，删除不可复现的 162）。
- [x] (Fix) F-2：reserved-layer.md 计数改为 368 non-gen xbiz（可附 view 371 / xmeta 369 口径注）。
- [x] (Fix) F-3：processor-extension.md invoice hook 指向 `ErpSalInvoiceProcessor.java`（保留 Order/Delivery/Invoice 三处 :68/:79/:68 事实）。
- [x] (Fix) F-4：README 决策链处补一句 nop-dyn EAV vs codegen 的边界说明（EAV 吸收运行时字段演进，codegen 吸收结构定型后的模型重构；判定以 customization-capabilities.md 为准）。落地位置由 WI3 建议的 decision-matrix L15 移到 README 决策链——理由：保持 registry pin 的 15 行矩阵逐字节不变，边界说明是链条级规则不是行级约束。

Exit Criteria:

- [x] 4 处修正落地，每处新文本中的计数/文件名均可在 erp 仓库机械复算。

## Phase 2 — impl-guide 修正（F-7..F-10、F-13）与 registry 重跑证明

Targets: erp `docs/age-guides/erp-impl-guide/permissions-config.md`, `deployment-config.md`, `dictionaries.md`, `voucher-templates.md`, `recipes.md`, `README.md`
Skill: none

- [x] (Fix) F-7：permissions-config.md 82→58（如可注口径：19 web×2 + 19 app + 1 app-erp-all）。
- [x] (Fix) F-8：deployment-config.md 18→19（注 app-erp-all 全集 20）。
- [x] (Fix) F-9：dictionaries.md 279→300（与能力权威一致）。
- [x] (Fix) F-10：voucher-templates.md 补 acctSchemaId 注记；recipes.md R12 详情列补同源引用。
- [x] (Fix) F-13：voucher-templates.md 补 Delta-vs-config 边界句（结构级→dev、数据级→config；与 F-10 同文件一并落）。
- [x] (Proof) erp 侧：commit 前 `git status` 记录（基线 78 _gen），显式路径 commit，记录 commit hash；commit 后 status 非集不变（无 swept-in）。
- [x] (Proof) kms 侧：`registry-verify` 重跑 exit=0；预声明预期变化——R12 详情列文本变化 ≥1 条 entry（detail 变、sha256 id 可能变）、四表行数 pin 15/10/8/11 不变；实测记录 entries 数 / measured-heuristic 分布 / id 变化数作为确认；`registry-rerun` 确定性 diff 为空。随后用同输入刷新 `analyzed/erp-customization-registry`（kms 侧数据面写，属本项范围），记录刷新前后 id diff，保证 `customization-qa.mjs` 与 WI6 链路读到一致数据。
- [x] (Proof) 4 个 verify key 实跑记录 exit code；`doc-refs` / `doc-timeliness` 为 kms 文档面 scoped 检查（不覆盖 erp 编辑，erp 侧证明由 erp commit 与 registry 重跑承载）。

Exit Criteria:

- [x] 5 处修正 + 2 行交叉引用落地；erp commit 干净（仅显式 guide 路径）。
- [x] registry extract 重跑 `--verify` 绿且给出计数变化证明（行数 pin 不变）。
- [x] `doc-refs` / `doc-timeliness` / `registry-verify` / `registry-rerun` exit=0。

## Execution

- Executor: executor-wi5

## Draft Review Record

- dispatch review #review-20261224-wi5-amend-1-a2b3c4d5 to review-wi5
- 2026-12-24：iteration 1，共识 rejected #review-20261224-wi5-amend-1-a2b3c4d5
- Reviewer findings (round 1, blocking): B1 F-13 任务写错——登记的缺口是 voucher-templates.md 的 Delta-vs-config 边界句（WI4 F-13/I2），而非「README 加交叉引用」（两 README 已有权威交叉引用，该任务为 no-op）。Non-blocking absorbed: N1 analyzed/ 数据面须刷新并记录 id diff（否则 WI6 读到静默分叉数据）；N2 F-4 从 matrix L15 移到 README 决策链的落位理由须写明；N3 doc-refs/doc-timeliness 标注 scoped；N4 预声明 registry 预期 delta（≥1 entry detail/id 变、行 pin 不变）。全部在修订中落实。
- dispatch review #review-20261224-wi5-amend-2-b6c7d8e9 to review-wi5-r2
- 2026-12-24：iteration 2，共识 accepted #review-20261224-wi5-amend-2-b6c7d8e9
  Reviewer verified live: F-13 boundary-sentence task now matches the registered I2/F-13 text (both READMEs' authoritative cross-references confirmed at erp-dev-guide/README.md:5 and erp-impl-guide/README.md:5); analyzed/ refresh + id diff proof item present; F-4 relocation rationale recorded; scoped labeling and pre-declared registry delta in place; scope/commit discipline/measured values all confirmed; erp-defect candidates = 0. Minor non-blocking observation: F-4 replacement wording preserves substance while differing from WI3's original half-sentence.

## Verification

- measured (erp amendments, authorized write): 9 guide files amended (F-1 19 源 ORM/481 实体; F-2 368/371/369; F-3 +ErpSalInvoiceProcessor; F-4 README 边界句, matrix byte-identical; F-7 82→58 口径注; F-8 18→19/全集 20; F-9 279→300; F-10 acctSchemaId orm:594 注 + R12 引用; F-13 「## 与 Delta 的边界」节). erp commit `c9373566c` (HEAD was 620ccc159), 9 explicit paths 14+/7−, status 78→78 (all _gen, no swept-in). Registry: re-extract exit=0, 87 entries (73/14), evidencePaths 143→147, id diff = 0 removed / 0 added / 2 content-changed same-id (cp-00e77ec8f9ec, cp-a5d7cf612d09) — exactly the pre-declared delta; row pins 15/10/8/11 (36 decision-row) unchanged; rerun `diff -rq` empty; analyzed/erp-customization-registry refreshed byte-identical to _tmp/wi5-registry-after. Gates: doc-refs exit=0 (scoped, kms docs), doc-timeliness exit=0 (scoped), registry-verify exit=0.
- payload e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6 base=9a4bf849b276440498122a6fa42afe59d0c31506 paths=["docs/plans/erp-guide-authoring/2026-12-24-1300-wi5-guide-amendment-plan.md","docs/roadmaps/erp-guide-authoring-roadmap.md"]
- pass doc-refs 20261224-wi5-lead-docrefs-1 exit=0 payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6
- pass doc-timeliness 20261224-wi5-lead-doctime-1 exit=0 payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6
- pass registry-verify 20261224-wi5-lead-regverify-1 exit=0 payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6
- pass registry-rerun 20261224-wi5-lead-regrerun-1 exit=0 payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6

## Closure

- dispatch audit #audit-20261224-wi5-amend-1-ccddeeff to audit-wi5
- accepted #audit-20261224-wi5-amend-1-ccddeeff: independently re-verified across both repos. Receipts PASS (2-round review pairing, Executor: executor-wi5, payload-keyed pass lines, roadmap G3-WI5 tick). erp commit `c9373566c` audited hunk-by-hunk: exactly 9 guide paths 14+/7−, no _gen/source/decision-matrix.md; every hunk matches its finding; auditor's independent recounts confirmed all corrected counts (orm 19, dict.yaml 300, action-auth.xml 58, application.yaml 19/20) and anchors (orm:594, ErpSalInvoiceProcessor, CreditLimitChecker:68). Registry re-verified exit=0 (87 entries 73/14, pins 15/10/8/11); analyzed/ byte-identical to independent rerun (determinism double-proved); changed entries cp-00e77ec8f9ec / cp-a5d7cf612d09 carry the acctSchemaId amendments; erp status 78→78 no swept-in; analyzed/ gitignored data-plane. Gates re-run exit=0; fixed point reproduced payload=af1b6e13 base=9a4bf849; plan-status --check receipt PASS. payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6 ownership=whole-files
- dispatch audit #audit-20261224-wi5-amend-2-eeff0011 to audit-wi5
- accepted #audit-20261224-wi5-amend-2-eeff0011: round-2 fixed point independently reproduced — snapshot at base 9a4bf849 gives payload e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6 matching the plan; only digest-exempt finalization since round 1 (Closure receipts, re-key af1b6e13→e28bd4d9); erp untouched (HEAD c9373566c, status 78 all _gen); plan-status --check PASS delivery-ready. payload=e28bd4d94b4b5ad69f680d32ab69df9d1e91c91f6d33de299d2020ce2a421de6 ownership=whole-files
