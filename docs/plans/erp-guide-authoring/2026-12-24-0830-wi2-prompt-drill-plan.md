---
status: active
mission: erp-guide-authoring
work-item: G1-WI2
verify: [doc-refs, doc-timeliness, registry-verify, qa-smoke]
---

# 2026-12-24-0830-wi2-prompt-drill-plan 提示词端到端演练（G1-WI2）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G1-WI2（deps WI1 已交付，commit `6c9beaf0`）
> Related: `docs/skills/common/erp-dev-guide-authoring-prompt.md`、`docs/skills/common/erp-impl-guide-authoring-prompt.md`、`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`

## Current Baseline

- WI1 交付的两个拟制提示词已落库并注册；各自带证据工作流 Step 1–4 与验收门。
- 工具链可用：`tools/customization-qa.mjs --requirement`（候选生成，heuristic 排序）、`analyzed/erp-customization-registry/registry.json`（87 entries）、`analyzed/erp-assembly/beans.json`（delta 统计）、`tools/customization-registry.mjs --verify`（绿）。
- erp guide 现状（只读）：`erp-dev-guide/` decision-matrix 15 行 + 8 手段文件；`erp-impl-guide/` 6 配置面 + recipes 10 行。
- 已知弱点：registry 关键词首命中误分类（lesson 09）——演练必须体现语义源交叉核对。

## Goals

- 每个提示词取 1 条真实定制需求，按其 Step 1–4 端到端跑通（真实命令、真实输出），产出演练记录落 `docs/analysis/`。
- 演练产出对现有 guide 的修订建议清单（只列建议，不实施；实施属 WI5/WI6 输入）。
- 演练记录注册进 `docs/analysis/README.md` Reviews 列表。

## Non-Goals

- 不修改 erp guide（WI5 才授权写 erp）；不修改两个提示词文件本身（建议清单是输出，修订属后续项）。
- 不改工具链代码；不做 14 题基准重跑（WI6 验收时跑）。

## Task Route

- Type: research/drill（可复用演练记录为交付物）
- Owner Docs: `docs/analysis/README.md`（索引行）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25；只读 erp checkout `/Volumes/data2/app/nop-app-erp`；零新增依赖。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify` |
| `qa-smoke` | `node tools/customization-qa.mjs --requirement "销售订单要按客户等级差异化信用额度"`（exit 0 且有候选输出） |

## Phase 1 — dev-guide 提示词演练

Targets: `docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md`
Skill: none

- [x] (Proof) 需求：「销售订单要按客户等级差异化信用额度」——跑 dev 提示词 Step 1（`customization-qa.mjs --requirement`，记录候选与 means/epistemic）。
- [x] (Proof) Step 2 定位：registry 对应 entry + `analyzed/erp-assembly/beans.json` delta 统计，引用具体 bean/file 路径。
- [x] (Proof) Step 3 约束：读该 entry `upgradeImpact` 与指向的 owner doc 段落，记录约束。
- [x] (Proof) Step 4 验证：给出可机械执行的验证命令（registry verify / fsm-check / MC 中适用者）并实跑其中可离线执行者。
- [x] (Add) 演练结论：提示词流程是否跑通；对 `erp-dev-guide/` 的修订建议清单（逐条带证据路径，标注 guide-stale/tool-false-positive/erp-defect 候选分型，供 WI3/WI5/WI6 消费）。

Exit Criteria:

- [x] Step 1–4 每步有真实命令输出引用（非转述）；建议清单每条带证据路径。

## Phase 2 — impl-guide 提示词演练与记录落库

Targets: `docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md`, `docs/analysis/README.md`
Skill: none

- [x] (Proof) 需求：「客户要求凭证模板支持按组织自定义科目映射」——跑 impl 提示词 Step 1（classify + 语义源交叉核对，确认 config 手段）。
- [x] (Proof) Step 2 面/键定位：从 registry config-surface entry 引用具体 key/entry 路径（只读核对 live 配置面文档）。
- [x] (Proof) Step 3 recipes 映射 + Step 4 升级边界：记录该面「不能吸收→升级」的负例边界。
- [x] (Add) 演练结论：对 `erp-impl-guide/` 的修订建议清单（同 Phase 1 分型）。
- [x] (Add) `docs/analysis/README.md` Reviews 列表加演练记录索引行。
- [x] (Proof) 四个 verify key 全部实跑并记录 exit code。

Exit Criteria:

- [x] 两条演练均端到端跑通，记录含命令、退出码、关键输出摘录。
- [x] 修订建议清单汇总成节（分 dev/impl 两组），每条带分型与证据路径，且显式声明「不在本项实施」。
- [x] `doc-refs` / `doc-timeliness` / `registry-verify` / `qa-smoke` exit=0。

## Execution

- Executor: executor-wi2

## Draft Review Record

- dispatch review #review-20261224-wi2-prompt-drill-1-c2d3e4f5 to review-wi2
- 2026-12-24：iteration 1，共识 accepted #review-20261224-wi2-prompt-drill-1-c2d3e4f5
  Reviewer verified live: both drill requirements produce customization-qa candidates (dev: 5 candidates incl. delta/processor; impl: top means=config score=4 → recipes/voucher-templates), all four verify keys green, filename/index conventions met, no scope leaks, WI1 dep commit 6c9beaf0 exists. Non-blocking notes carried into execution: (a) qa-smoke only gates the dev requirement — impl drill exit codes recorded in the drill record instead; (b) suggestion list is marked as WI6 input (roadmap wording), with WI3/WI5 分型 as downstream reuse; (c) registry-verify writes analyzed/ output harmlessly.

## Verification

- measured (drill, read-only erp): dev drill exit 0 with 5 candidates (top cp-4c4d94fe29d3 means=delta rejected by semantic re-read; confirmed 主数据 per-customer 额度 + processor/delta for 等级规则化); impl drill exit 0 top means=config score=4 (recipes.md:12, config path = ErpFinVoucherTemplate.acctSchemaId, orm line 594); beans delta-files=28 delta-beans=29; suggestion list 7 条（dev D1–D4, impl I1–I3）typed guide-stale/tool-false-positive with evidence paths, WI6 input. Gates: doc-refs exit=0, doc-timeliness exit=0, registry-verify exit=0 (87 entries), qa-smoke exit=0.
- payload b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8 base=6c9beaf00a848c23902325283e2101cdb917be0f paths=["docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md","docs/analysis/README.md","docs/plans/erp-guide-authoring/2026-12-24-0830-wi2-prompt-drill-plan.md","docs/roadmaps/erp-guide-authoring-roadmap.md"]
- pass doc-refs 20261224-wi2-lead-docrefs-1 exit=0 payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8
- pass doc-timeliness 20261224-wi2-lead-doctime-1 exit=0 payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8
- pass registry-verify 20261224-wi2-lead-regverify-1 exit=0 payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8
- pass qa-smoke 20261224-wi2-lead-qasmoke-1 exit=0 payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8

## Closure

- dispatch audit #audit-20261224-wi2-prompt-drill-1-a6b7c8d9 to audit-wi2
- accepted #audit-20261224-wi2-prompt-drill-1-a6b7c8d9: independently re-verified against the live repo. Receipts PASS (paired review accept, Executor: executor-wi2, payload-keyed pass lines, roadmap G1-WI2 tick is a 1-line diff). Deliverable substance PASS: drill record carries real Step 1–4 runs with exit codes, epistemic labels and lesson-09 semantic cross-check (dev top delta candidate cp-4c4d94fe29d3 rejected on granularity mismatch, corrected to processor cp-6cf523edb09b); suggestion list D1–D4/I1–I3 typed with evidence paths and declared WI6 input. Auditor's independent spot-checks confirmed: cp-4c4d94fe29d3 upgradeImpact absent/unknown; I1 double-entry (cp-14014383658d declared vs cp-a5d7cf612d09 inferred); erp recipes.md:12 config row; module-finance/model/app-erp-finance.orm.xml:594 acctSchemaId on ErpFinVoucherTemplate with no org field and 0 mentions in voucher-templates.md; beans delta-files=28 delta-beans=29; CreditLimitChecker.java:118. Gates re-run all exit=0 (doc-refs 92 docs, doc-timeliness 78 docs, registry-verify 87 entries, qa-smoke 5 candidates). Snapshot fixed point reproduced payload=469e85d2 base=6c9beaf0; plan-status --check receipt PASS. payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8 ownership=whole-files
- dispatch audit #audit-20261224-wi2-prompt-drill-2-0e1f2a3b to audit-wi2
- accepted #audit-20261224-wi2-prompt-drill-2-0e1f2a3b: round-2 fixed point independently reproduced — snapshot at base 6c9beaf0 gives payload b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8 matching the plan; the only delta from round 1 is digest-exempt finalization (Closure receipt lines, receipts re-keyed 469e85d2→b7f492b8); drill record, roadmap tick and README index row unchanged; no edits to prompts/tools/guides/registry sources; plan-status --check PASS delivery-ready. payload=b7f492b8d3d3ee0a9fdee8ce8cd3c1e222b2a044d733f42abf1ee825c3d6c3e8 ownership=whole-files
