---
status: active
mission: analysis-capability-supremacy
work-item: M5-WI13
verify: [change-unify-tests, change-unify-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1755-m5-wi13-change-plan-unify-plan 变更模式库与 `change-plan` 统一投影

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M5-WI13（Autonomy: plan-first; deps: WI12 已交付 94d27d1f, `erp-change-impact` WI1 已完；关闭 `erp-change-impact` WI6 已完之跨路标承接）；`docs/architecture/knowledge-query.md`
> Related: `tools/change-plan.mjs`、`tools/derived-family.mjs`、`tools/data/change-patterns/*.json`、`tools/data/change-recall-calibration.json`、`tools/change-recall-benchmark.mjs`

## Current Baseline

- 已交付：`tools/data/change-patterns/` 五类 `change-pattern-v1`（`add-persisted-field`、`add-state-transition-policy`、`add-action-processor`、`override-delta-bean`、`add-config-key-switch`，均 `heuristic`）、`tools/change-plan.mjs`（P/D/F/V 投影 + `7b064d98b` D 召回 9/9）、`tools/change-recall-benchmark.mjs`（15 提交真值矩阵：D 21/34=62%、手改 6/559=1%、残差 553，诚实低分）、`tools/derived-family.mjs`（WI12，3199 节点/3877 边 + 五类标准变更 P/D/F/V）。
- 两块能力尚**未收束到单一命令**：`change-plan.mjs` 消费模式库与 artifact-graph/string-bindings/code-impact，但不消费 WI12 的 `derived-family-model-v1` 显式生成/覆盖/影子/Delta 模型；`derived-family.mjs` 输出四集合但未逐条附 `change-pattern-v1` 模式 id 与 epistemic 类别、也未推导必跑验证集 V 的 MC/state-machine/_cases 映射。
- 本 WI 标 `plan-first`；只读消费 `analyzed/`、ERP committed HEAD 与 WI12 三份报告，不改五类模式 JSON 字节、不改 `change-plan.mjs` / `change-recall-benchmark.mjs` / `tools/data/change-recall-calibration.json` 既有口径（additive 统一命令）。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `unified-change-plan-v1`（JSON）顶层封闭键 `{schema, runId, pattern, change, sets, evidence, epistemic, unverified}`；`runId = ucp- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`pattern` 为五类 `change-pattern-v1` id 之一；`change` 为定位参数 `{entity, action?, key?, field?}`。
  - `sets` 封闭键 `{P, D, F, V}`，每集合为 `{id, kind, source, evidenceRef, epistemic, reason}` 数组：`source ∈ pattern|derived-family|artifact-graph|string-bindings|code-impact|converter`，`epistemic ∈ measured|heuristic|judged`（禁止 `proved` 冒充静态预测）；`P` 必须手改集、`D` 重新生成集（区分 `every-regen`/`once`）、`F` 依赖影响集、`V` 必跑验证义务集（映射 `MC-*`/`_cases`/state-machine proof/`check:proofs` 真实命令）。
  - `evidence` 为 `{surface, path, lines?}` 数组；`unverified` 为 `{id, reason, evidenceRef}` 数组（如 heuristic 模式未升级 `measured`、残差 553 中未命中项），禁止把未校准预测写成 `measured`。
  - CLI `node tools/unified-change-plan.mjs --pattern <id> --entity <Entity> [--action <name>] [--key <key>] [--field <field>] [--derived <derived-family-report.json>] [--out <path>] [--strict] [--out-protected-check]`：usage/未知 pattern/缺 entity/封闭键错/写 `analyzed/` exit 2；`--strict` 且任四集合为空或 `V` 无验证命令 exit 1；正常 exit 0；三冻结夹具与既有模式/报告字节不变。

## Goals

1. 在 `docs/architecture/knowledge-query.md` 增补「Unified Change Plan Projection」规范段（现在时），照录 pinned `unified-change-plan-v1` 封闭契约、P/D/F/V 逐项 `source`/`epistemic`/`evidenceRef` 与 V 验证命令映射、`unverified` 诚实残差纪律（不得把 heuristic 升级 measured）。
2. 新增 `tools/unified-change-plan.mjs`：只读消费五类模式、`tools/derived-family.mjs` 的四集合、既有数据面与 artifact-graph，从变更点推导 P/D/F/V 四集合 + 必跑验证集，逐项附证据面与 epistemic，输出 `unified-change-plan-v1` 封闭报告；`--strict` 零分母 fail-loud、拒写 `analyzed/`。
3. `tools/tests/unified-change-plan.test.mjs` + 夹具覆盖五类模式各一正例、P/D/F/V 逐项 source/epistemic/evidence、`V` 真实命令映射、残差 `unverified` 诚实登记、确定性与拒写保护；四项 verify 全绿，五类模式 JSON 与三份 WI10 报告字节不变。

## Non-Goals

- 不修改 `tools/data/change-patterns/*.json`、`tools/change-plan.mjs`、`tools/change-recall-benchmark.mjs`、`tools/data/change-recall-calibration.json`（只读消费，避免破坏 E-6/E-8 已审计口径）。
- 不实现 WI14 git 历史召回基准（WI14 将消费本命令输出作为预测器）；不写 `analyzed/` 或 sibling ERP 仓。

## Task Route

- Type: `implementation-only change`（统一只读投影命令 + owner doc 增量）
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`tools/data/change-patterns/`、`tools/data/{derived-family,shadow-entities,layout-override}-report.json`、`analyzed/erp-*`、`packages/kms-search/index-data/artifact-graph.sqlite`、`tools/tests/fixtures/unified-change-plan/`；输出写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `change-unify-tests` = `node --test tools/tests/unified-change-plan.test.mjs`
  - `change-unify-cli` = `node tools/unified-change-plan.mjs --pattern add-persisted-field --entity ErpSalOrder --out _tmp/wi13/plan.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1755-m5-wi13-change-plan-unify-plan.md`

## Phase 1 — 规范增量

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Unified Change Plan Projection」规范段（现在时），照录 Current Baseline 的 `unified-change-plan-v1` 封闭契约、`source`/`epistemic`/`evidenceRef`、`V` 验证命令与 `unverified` 纪律（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — `tools/unified-change-plan.mjs` 与五类模式投影

Targets: `tools/unified-change-plan.mjs`, `tools/tests/fixtures/unified-change-plan/`, `tools/tests/unified-change-plan.test.mjs`
Skill: none

- [x] Add: 五类模式 + WI12 派生家族模型 + artifact-graph 只读 join，`P/D/F/V` 逐项 `{id,kind,source,evidenceRef,epistemic,reason}`、`evidence`、`unverified`、`V` 真实验证命令映射、`runId`/确定性/拒写 `analyzed/` 与 CLI exit 表。
- [x] Proof: 五类模式各一正例夹具实跑与测试。

Exit Criteria:

- [x] 逐项证据面与 epistemic 完备；heuristic 不升格 measured；未命中项入 `unverified`。
- [x] 报告确定性与 `analyzed/` 零写入；既有模式/报告字节不变。

## Phase 3 — 回归与日志

Targets: `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `docs/logs/2026/12-27.md` 决策与交付摘要；四项 verify 全绿，且 `git diff --exit-code HEAD -- tools/data/change-patterns tools/data/derived-family-report.json tools/data/shadow-entities-report.json tools/data/layout-override-report.json` = 0。
- [x] Proof: `change-unify-tests` / `change-unify-cli` / `doc-checks` / `plan-status-check` 全 exit 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；既有模式与三份报告零字节改动。

## Execution

- Executor: exec-wi13

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1755-m5-wi13-change-plan-unify-plan-1-1b2e56c5 to review-wi13
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1755-m5-wi13-change-plan-unify-plan-1-1b2e56c5
  独立冷启动草稿复核：格式门 `node tools/plan-status.mjs --check` receipt integrity PASS；3 阶段单结果面（规范增量 → 统一投影命令与五类模式测试夹具 → 回归与日志），Current Baseline 照录 pinned 封闭契约 `unified-change-plan-v1`（顶层封闭键 `{schema, runId, pattern, change, sets, evidence, epistemic, unverified}`、`sets` 封闭键 `{P,D,F,V}` 逐项 `{id, kind, source, evidenceRef, epistemic, reason}`、`source`/`epistemic` 封闭词表禁 `proved` 冒充静态预测、`evidence` `{surface,path,lines?}`、`unverified` 诚实残差、`runId = ucp- + sha256(canonicalJson(input))[0:16]` 无时间戳确定性），V 映射 `MC-*`/`_cases`/state-machine proof/`check:proofs` 真实命令，CLI exit 2/1/0 表与拒写 `analyzed/`，并要求 Phase 1 owner doc 只照录不改写，冷会话可无聊天记忆实现；明确只读复用既有五类 `change-pattern-v1` 模式、`derived-family-model-v1` 四集合、`change-plan.mjs`/`change-recall-benchmark.mjs`/`artifact-graph`/三份 WI10 报告与 `analyzed/`、sibling ERP 仓，不改模式 JSON/三报告字节、不写 `analyzed/`；四项 verify 键绑定真实命令（与 `docs/context/project-context.md` 一致），`change-unify-cli` 输出 `_tmp/wi13/plan.json` 且提供 `git diff --exit-code HEAD -- tools/data/change-patterns <三报告>` 零改动证明；deps WI12 (`94d27d1f`) 与 `erp-change-impact` WI1 在 roadmap 均 `[x]`，WI14 列 `Deferred But Adjudicated`；无反偷懒禁词、受保护区域与独立性合规；status draft→active。

## Verification

- pass change-unify-tests wi13-ucp-tests-7of7 exit=0 payload=8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8
- pass change-unify-cli ucp-0f40cab1f70657cc exit=0 payload=8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8
- pass doc-checks wi13-ucp-doc-checks exit=0 payload=8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8
- pass plan-status-check wi13-ucp-plan-status exit=0 payload=8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8
- payload 8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8 base=94d27d1fdaeb88c55abb3aadfdfe879ee33059cf paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1755-m5-wi13-change-plan-unify-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/tests/fixtures/unified-change-plan/add-action-processor.json","tools/tests/fixtures/unified-change-plan/add-config-key-switch.json","tools/tests/fixtures/unified-change-plan/add-persisted-field.json","tools/tests/fixtures/unified-change-plan/add-state-transition-policy.json","tools/tests/fixtures/unified-change-plan/derived-empty-sets.json","tools/tests/fixtures/unified-change-plan/derived-unmapped-v.json","tools/tests/fixtures/unified-change-plan/override-delta-bean.json","tools/tests/unified-change-plan.test.mjs","tools/unified-change-plan.mjs"]

## Closure

- dispatch audit #audit-wi13-2026-12-27-1755-m5-wi13-change-plan-unify-plan-1-7f3a9c02 to audit-wi13
- accepted #audit-wi13-2026-12-27-1755-m5-wi13-change-plan-unify-plan-1-7f3a9c02: 独立闭包审计 PASS——全部 Phase 勾选、Executor exec-wi13、四项 verify 实跑 exit=0（7/7 tests、`ucp-0f40cab1f70657cc`、`check:docs`、receipt integrity PASS）、owner doc 现在时逐字照录 pinned 契约、analyzed/ 零写入、冻结输入对 HEAD `git diff --exit-code`=0、实现满足 `unified-change-plan-v1` 封闭键/runId/六源三 epistemic（禁 proved）/V 真命令/unverified 诚实/确定性/analyzed 拒写/CLI exit 2/1/0；payload=8fbc7aa4895d27534d1fe12c0d2d812f77a3b292fb9d5e1ee2160e1597899ca8 ownership=whole-files #audit-wi13-2026-12-27-1755-m5-wi13-change-plan-unify-plan-1-7f3a9c02
  Record-note 评估：无 bug note（实现期自测暴露的问题均在首轮工具与单测内修复，未流入已报告结果；heuristic 保持未升级与残差 553 是 E-8 实测事实而非产品缺陷）；无 lesson（契约照录、输入哈希 runId、V 真命令映射与 heuristic 不升格 measured 均为 WI8/WI12 既有先例直接落实，未出现新的跨会话重复错误模式）。
  Payload paths: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`, `docs/plans/analysis-capability-supremacy/2026-12-27-1755-m5-wi13-change-plan-unify-plan.md`, `docs/roadmaps/analysis-capability-supremacy-roadmap.md`, `tools/unified-change-plan.mjs`, `tools/tests/unified-change-plan.test.mjs`, `tools/tests/fixtures/unified-change-plan/*`（7 夹具）。

## Deferred But Adjudicated

### git 历史真值召回基准

- Classification: `out-of-scope improvement`（另立 WI14 计划）
- Why Not Blocking Closure: 本 WI 交付统一变更计划投影；以真实提交变更集为真值计算 P/D/F/V 召回率与精确率由 WI14 单独交付。
- Successor Required: `yes` (M5-WI14)
