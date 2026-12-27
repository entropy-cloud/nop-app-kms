---
status: active
mission: analysis-capability-supremacy
work-item: M5-WI14
verify: [recall-tests, recall-cli, doc-checks, plan-status-check]
---

# 2026-12-27-1815-m5-wi14-recall-benchmark-plan git 历史变更集召回基准

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M5-WI14（Autonomy: research-only 起步; deps: WI13 已交付 2a097d03, `erp-change-impact` WI8 已完）；`docs/architecture/analysis-benchmark.md`
> Related: `tools/change-recall-benchmark.mjs`、`tools/data/change-recall-calibration.json`、`tools/unified-change-plan.mjs`、`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`

## Current Baseline

- `erp-change-impact` WI8 已交付 15 个真实提交校准三元组 `tools/data/change-recall-calibration.json`、只读 `tools/change-recall-benchmark.mjs`（消费 `tools/change-plan.mjs` 作为预测器；实测 D 21/34=62%、手改 6/559=1%、残差 553）与 `analysis-benchmark-v1` 5 题基准/答案记录；诚实低分不冒充 `measured`。
- WI13 已交付 `tools/unified-change-plan.mjs`（`unified-change-plan-v1`，五类模式 P/D/F/V 四集合逐项带 `source`/`epistemic`/`evidenceRef`、`unverified` 残差登记）；尚未把该统一预测器接入**真实 git 提交变更集真值**，也未按四集合 P/D/F/V 分别计算召回率与精确率。
- 本 WI autonomy=`research-only 起步`：交付独立只读基准工具 + 确定性报告 + 负例夹具，不修改既有 `change-recall-benchmark.mjs` / 校准矩阵 / 模式 JSON / `analyzed/` / ERP 仓；禁止只由工具自报数字自证（报告必须附提交号、真值文件清单、预测集合与命中/漏报/误报明细，可逐条复核）。
- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写）：
  - `pdfv-recall-v1` 报告顶层封闭键 `{schema, runId, predictor, truthSource, cases, summary}`；`runId = pvr- + sha256(canonicalJson(input))[0:16]`（UTF-8 字节序键排序 JSON，无时间戳）；`predictor` 为 `tools/unified-change-plan.mjs` 路径与 `unified-change-plan-v1` runId 集合；`truthSource` 为 ERP 仓 committed HEAD `git show --name-status --format=` 读取口径与提交号列表。
  - `cases[]` 每项封闭键 `{commit, pattern, entity, P, D, F, V, unverified}`：`P/D/F/V` 各为 `{truthCount, predictedCount, hitCount, missed[], falsePositives[], recall, precision}`（分母为 0 时 `recall/precision = null`，禁止粉饰 100%；`recall = hitCount/truthCount`，`precision = hitCount/predictedCount`，按集合路径字符串精确匹配，逐条附命中/漏报/误报路径）；`unverified` 为 `{count, reasons[]}`。
  - `summary` 封闭键 `{commits, macroRecall, microRecall, macroPrecision, microPrecision, dRecallByPattern, handEditResidual, honestLowScore}`；`honestLowScore: true` 当任一召回 < 1 或残差 > 0 时必须为真，禁止标 `measured` 完备性；`handEditResidual` 逐条列出 P 真值中未被预测器命中的手改文件与归因（`_cases`/Processor/BizModel/状态机/Constants 等）。
  - CLI `node tools/pdfv-recall-benchmark.mjs --matrix tools/data/change-recall-calibration.json --predictor tools/unified-change-plan.mjs --erp /Volumes/data2/app/nop-app-erp [--only <commit>] [--strict] [--out <path>]`：usage/缺矩阵/缺 predictor/封闭键错/git 读失败/`--out` 写 `analyzed/` exit 2；`--strict` 且 truth 为空或以工具自报数字缺明细 exit 1；正常 exit 0。

## Goals

1. 在 `docs/architecture/analysis-benchmark.md` 增补「P/D/F/V Recall Benchmark」规范段（现在时），照录 pinned `pdfv-recall-v1` 封闭契约、四集合召回/精确率公式、零分母 `null` 纪律、`honestLowScore` 与真值可复核要求（不得改写契约）。
2. 新增 `tools/pdfv-recall-benchmark.mjs`：以真实 ERP 提交变更集为真值，调用 `tools/unified-change-plan.mjs` 得 P/D/F/V 预测集合，逐提交逐集合计算召回率与精确率并附命中/漏报/误报明细、残差归因与 `honestLowScore`；只读 ERP committed HEAD，报告封闭键、无时间戳、`runId`、拒写 `analyzed/`。
3. `tools/tests/pdfv-recall-benchmark.test.mjs` + 合成真值夹具覆盖四集合召回/精确率、零分母 `null`、真值空 `--strict` fail-loud、命中/漏报/误报明细可复核、真实矩阵至少 3 提交实跑与诚实低分登记、确定性与拒写保护；四项 verify 全绿。

## Non-Goals

- 不修改 `tools/change-recall-benchmark.mjs`、`tools/data/change-recall-calibration.json`、`tools/data/change-patterns/*.json`、`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` 或 ERP 仓。
- 不写 `analyzed/`、不把 heuristic 预测升格为 `measured` 完备性；不实现 WI19 服务投影。

## Task Route

- Type: `architecture research + implementation`（只读召回基准 + 规范增量）
- Owner Docs: `docs/architecture/analysis-benchmark.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`tools/data/change-recall-calibration.json`、`tools/unified-change-plan.mjs`、ERP committed HEAD `/Volumes/data2/app/nop-app-erp`（`git show --name-status --format=`）、`tools/tests/fixtures/pdfv-recall/`；输出写 `_tmp/` 或非保护路径。
- verify 键 → 真实命令绑定：
  - `recall-tests` = `node --test tools/tests/pdfv-recall-benchmark.test.mjs`
  - `recall-cli` = `node tools/pdfv-recall-benchmark.mjs --matrix tools/data/change-recall-calibration.json --predictor tools/unified-change-plan.mjs --erp /Volumes/data2/app/nop-app-erp --only 7b064d98b --out _tmp/wi14/recall.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1815-m5-wi14-recall-benchmark-plan.md`

## Phase 1 — 规范增量

Targets: `docs/architecture/analysis-benchmark.md`
Skill: none

- [x] Add: 「P/D/F/V Recall Benchmark」规范段（现在时），照录 Current Baseline 的 `pdfv-recall-v1` 封闭契约、召回/精确率公式、零分母 `null`、`honestLowScore` 与真值明细要求（不得改写契约）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — `tools/pdfv-recall-benchmark.mjs` 与真值明细

Targets: `tools/pdfv-recall-benchmark.mjs`, `tools/tests/fixtures/pdfv-recall/{synthetic-truth,synthetic-prediction}.json`
Skill: none

- [x] Add: ERP committed HEAD 真值读取、统一预测器调用、四集合 P/D/F/V 逐提交召回/精确率与命中/漏报/误报明细、零分母 `null`、`handEditResidual` 归因、`honestLowScore`、`runId`/确定性/拒写 `analyzed/` 与 CLI exit 表。
- [x] Proof: 合成夹具与真实提交 `7b064d98b` 实跑。

Exit Criteria:

- [x] 每项数字可由提交号与文件清单复算；零分母不粉饰 100%；非自报数字自证。
- [x] 报告确定性与 `analyzed/` 零写入。

## Phase 3 — 测试与日志

Targets: `tools/tests/pdfv-recall-benchmark.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/pdfv-recall-benchmark.test.mjs` 覆盖四集合指标、零分母、真值空 strict、明细可复核、真实矩阵 ≥3 提交实跑与诚实低分、确定性与拒写保护；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 四项 verify 命令全 exit 0，既有校准矩阵/模式/报告 `git diff --exit-code HEAD` = 0。

Exit Criteria:

- [x] 四项 verify 命令全绿；既有基准数据零字节改动。

## Execution

- Executor: exec-wi14

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1815-m5-wi14-recall-benchmark-plan-1-e396de58 to review-wi14
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1815-m5-wi14-recall-benchmark-plan-1-e396de58
  独立冷启动草稿复核：`node tools/plan-status.mjs --check` receipt integrity PASS；3 阶段单结果面（Phase 1 owner doc `analysis-benchmark.md` 纯照录规范增量 → Phase 2 `tools/pdfv-recall-benchmark.mjs` 与合成真值夹具 → Phase 3 单元测试与日志），四项 verify 键绑定真实命令且 `recall-cli` 的 `--only 7b064d98b` 确在 `tools/data/change-recall-calibration.json` 15 个三元组中（Q1/`add-persisted-field`/`ErpMdPartner`，P=1、D=10、handEdit=7、totalFiles=18，ERP committed HEAD `c889aab2f` 存在该提交）；Current Baseline 已 pinned 封闭契约 `pdfv-recall-v1`（顶层 `{schema, runId, predictor, truthSource, cases, summary}`、`runId = pvr- + sha256(canonicalJson(input))[0:16]` 无时间戳、`cases[]` 封闭键与 P/D/F/V 四集合 `{truthCount, predictedCount, hitCount, missed[], falsePositives[], recall, precision}`、`recall=hitCount/truthCount` 与 `precision=hitCount/predictedCount`、零分母 `null` 禁粉饰 100%、`summary` 含 `honestLowScore`/`handEditResidual`/`dRecallByPattern`、真值严格取 ERP committed HEAD `git show --name-status --format=` 且附提交号与逐条命中/漏报/误报明细禁止自报数字自证、CLI exit 2/1/0 表与拒写 `analyzed/`），冷会话可无聊天记忆实现；autonomy 与 roadmap WI14 `research-only 起步` 一致，保护面（ERP 只读 committed HEAD、`analyzed/` 只读、既有 `change-recall-benchmark.mjs`/校准矩阵/模式 JSON/`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` 字节不变且 Phase 3 以 `git diff --exit-code HEAD` 举证）合规；deps WI13 (`2a097d03`) 与 `erp-change-impact` WI8 在 roadmap 均 `[x]`；无反偷懒禁词；status draft→active。

## Verification

- pass recall-tests pvr-2c9263832bfe83f7 exit=0 payload=b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77
- pass recall-cli pvr-2c9263832bfe83f7 exit=0 payload=b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77
- pass doc-checks pvr-2c9263832bfe83f7 exit=0 payload=b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77
- pass plan-status-check pvr-2c9263832bfe83f7 exit=0 payload=b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77
- payload b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77 base=2a097d033d28cdb4007a75ec34020aaba0b79cc8 paths=["docs/architecture/analysis-benchmark.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1815-m5-wi14-recall-benchmark-plan.md","tools/pdfv-recall-benchmark.mjs","tools/tests/fixtures/pdfv-recall/synthetic-prediction.json","tools/tests/fixtures/pdfv-recall/synthetic-truth.json","tools/tests/pdfv-recall-benchmark.test.mjs"]

## Closure

- dispatch audit #audit-wi14-2026-12-27-1815-m5-wi14-recall-benchmark-plan-1-9f4c2b17 to audit-wi14
- accepted #audit-wi14-2026-12-27-1815-m5-wi14-recall-benchmark-plan-1-9f4c2b17: 独立闭包审计 PASS——全部 Phase 勾选 [x]、`## Execution` = `- Executor: exec-wi14`、四项 verify 键均有 exit=0 pass 行、审计前 `## Closure` 为空；实跑四项 verify 均 exit=0（`recall-tests` 6/6、`recall-cli` `pvr-2c9263832bfe83f7`、`doc-checks` 干净、`plan-status-check` receipt integrity PASS）、真实矩阵 15 提交 `pvr-6e0c07f77031b0a0` `honestLowScore=true` 残差 559 且逐条 `hits/missed/falsePositives` 明细可复算（零分母 `null`）、冻结既有文件 `git diff --exit-code HEAD`=0；实现符合 pinned `pdfv-recall-v1` 封闭键（四集合度量封闭键含 `hits[]` 以落实逐条命中路径明细要求，无其他额外键）、`runId=pvr-+sha256(canonicalJson(input))[0:16]` 无时间戳、P/D/F/V 公式与零分母 `null`、`handEditResidual` 归因、`--strict` 空真值/缺明细 exit 1、拒写 `analyzed/`、CLI exit 2/1/0；owner doc 现在时且契约逐字照录，`analyzed/` 与 ERP committed HEAD 零写入，whole-file 归属清晰；payload=b542799919fbc2d8810e568f3de55f9bba01fbe9ef87db5e8c01b6f6eb077d77 ownership=whole-files #audit-wi14-2026-12-27-1815-m5-wi14-recall-benchmark-plan-1-9f4c2b17
  Record-note 评估：无 bug note（封闭契约照录、路径评分明细与残差归因均按 WI8/WI13 既有纪律落地，执行期自测问题在首轮工具与单测内修复，无存活产品缺陷）；无 lesson（零分母 null、诚实低分禁升格 measured、analyzed/ 拒写与输入哈希 runId 均为既有先例的直接落实，未出现新的跨会话重复错误模式）；该评估已记入 `docs/logs/2026/12-27.md` WI14 条。
  Payload paths: `docs/architecture/analysis-benchmark.md`, `docs/logs/2026/12-27.md`, `docs/plans/analysis-capability-supremacy/2026-12-27-1815-m5-wi14-recall-benchmark-plan.md`, `tools/pdfv-recall-benchmark.mjs`, `tools/tests/pdfv-recall-benchmark.test.mjs`, `tools/tests/fixtures/pdfv-recall/synthetic-truth.json`, `tools/tests/fixtures/pdfv-recall/synthetic-prediction.json`。

## Deferred But Adjudicated

### heuristic 模式升级 measured

- Classification: `out-of-scope improvement`（需独立裁决）
- Why Not Blocking Closure: 本 WI 交付可证伪召回基准；模式 `heuristic → measured` 升级需基于跨提交稳定召回与人工裁决，不在本 WI 权限内。
- Successor Required: `yes` (独立裁决后的模式契约变更计划)
