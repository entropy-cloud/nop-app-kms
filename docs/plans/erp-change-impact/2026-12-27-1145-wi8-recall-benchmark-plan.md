---
status: active
mission: erp-change-impact
work-item: M2-WI8
verify: [benchmark-schema, benchmark-replay, answer-record, pattern-tests, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1145-wi8-recall-benchmark-plan 变更集召回基准（git 历史校准，audit E-8）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §1.2、§6 E-8（P1，research-only 起步）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI8（deps: WI6 已完）；owner docs `docs/architecture/analysis-benchmark.md`、`docs/architecture/knowledge-query.md`

## Current Baseline

- 审计 §6 E-8：**没有变更集召回基准，"影响范围有多大"无法证伪**。要求从 erp git 历史按五类需求各取若干提交（起步每类 3 个），以 `git show --name-status` 的文件按工件类型分类作为真值；输入只给「变更模式 + 主工件名」，让工具预测 P/D/F；分别计 **D 的召回率**（应接近 100%，规则决定）与 **手改文件的召回率**（上界受语义限制），**两类必须分开计分、不得合并成一个通过率**；残差清单（工具给不出、必须靠人或 AI 读代码才能知道的文件）单独输出，即「AI 需要补的那部分」的精确边界。
- WI6 已交付 `tools/data/change-patterns/*.json`（五类 `change-pattern-v1`，全 `heuristic`）与只读 `tools/change-plan.mjs`（P/D/F/V 投影 + `--calibration <commit>` 单提交计分；`tools/change-plan.mjs:615` 在 `cal.dRecall.ratio < 1` 时 `process.exit(1)`）。`change-plan.mjs` 只使用 `git show --name-only --format=`，**不区分 A/M/D 状态、不计算手改文件召回率**——本 plan 新增独立基准工具完成 E-8 分开计分，不改 WI6 预测契约。
- 既有基准机械设施（真实、可复用）：
  - `tools/benchmark-check.mjs --benchmark <file.json>`（`analysis-benchmark-v1`：`ID_RE=/^Q\d+[a-z]?$/`，每题 ≥2 不同 evidence 面、非空 replay 与 expect）
  - `tools/benchmark-verify.mjs --benchmark <file.json> [--only …] [--record _tmp/<record>.json]`（执行每题 replay，要求 **exit=0** 且 expect 全命中）
  - `tools/check-answer-record.mjs --answers <md> --replay <json> --benchmark <json>`：每题答案节需行首 `Tool:` / `Joins:` / `Answer:` / `Evidence:`；`Joins:` 需 ≥2 个 `<code>=`<path>`` 条目，code 集合覆盖该题全部 `q.evidence` 代号，每个 path 在仓库存在、出现在 replay `command` 与 `Evidence:`；`Tool:` 需含至少一个命中的 expect token；`Evidence:` 需含仓库相对路径与一个出现在 stdout 的 expect token（反引号内）。
- 基准证据代号 → 真实仓库相对路径（在每题 replay 命令行中显式出现，满足 `check-answer-record.mjs`）：
  - `P` = `tools/data/change-patterns/`（模式库目录，replay 以 `--patterns tools/data/change-patterns` 传入）
  - `C` = `tools/data/change-recall-calibration.json`（15 个校准三元组与真值矩阵，replay 以 `--matrix tools/data/change-recall-calibration.json` 传入）
  - `T` = `tools/change-plan.mjs`（WI6 预测面，replay 以 `--predictor tools/change-plan.mjs` 传入）
  - `E` = `tools/change-recall-benchmark.mjs`（本 plan 基准工具，replay 命令主程序）
  - `B` = `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`（基准本身，shell 命令行中作 `--benchmark` 回显参数可选；**每题必有 P/C/T/E 四个 evidence 面**，覆盖 ≥2 约束）
- ERP 仓只读基线：`/Volumes/data2/app/nop-app-erp` HEAD `c889aab2f`（工作区有未提交改动，所有校准一律取 committed HEAD：`git show --name-status --format= <commit>`，排除 `_dump`/`target`）。
- 基线验证（真实）：`npm run check:docs` 绿；`pnpm -C packages/kms-search test` 绿（808 tests / 797 pass / 11 skipped / 0 fail）；`node --test tools/tests/change-plan.test.mjs` 7/7 绿；**`node --test tools/tests/*.test.mjs` 在 HEAD 即红**（实测 594 tests / 585 pass / 7 fail / 2 skipped，含缺 `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json`、`full-chain-drill.test.mjs`、convergence、signal-calibration 等预存失败，与本 plan 无关），故本 plan 不把全量 glob 作为通过门。

## Goals

1. 按五类需求各取 **3 个实测存在**的 erp 校准提交（合计 15 个三元组，矩阵在 Phase 1 固定落盘），以 `git show --name-status --format=` 的文件与 A/M/D 状态分类为真值：P（权威源）、D（codegen 派生件 + hand-synced SQL）、手改残差（其余需人/AI 读代码的文件）。
2. 落 `tools/change-recall-benchmark.mjs`：给定「模式 + 主工件」仅调用 `change-plan.mjs` 预测 P/D/F（**不向预测输入 commit 文件名或 `--calibration`**，保证预测对提交内容不敏感）；再与 `git show --name-status` 真值比对，**分开输出** `dRecall`（D 召回率，分母 = 真值 D 集合）、`handEditRecall`（手改文件召回率，分母 = 真值手改残差集合；工具预测可覆盖者记命中，其余为残差清单）、`falsePositives`（预测未命中真值者，逐条带归因）、`handEditResidual`（工具给不出、必须靠人/AI 读代码的文件清单）。**两个召回率绝不相加或合并为单一通过率**。
3. 落 `analysis-benchmark-v1` 基准 JSON + 答案记录 md，过 `benchmark-check`、`benchmark-verify`、`check-answer-record` 三道机械门；每个提交的 D 召回率与手改残差清单入答案记录；重基线留痕遵循 `docs/architecture/analysis-benchmark.md`。
4. 诚实结论：若某提交 D 召回 < 100%，**基准 replay 仍 exit 0**（如实输出 `dRecall.ratio` 与 `missedD`，不因低于阈值而 exit 1），同时在答案记录中把偏差标为待修模式规则；不得放宽 D 定义或硬编码提交文件名以提高分数。逐类给出 `heuristic → measured` 升级判定依据。

## Non-Goals

- 不修改 `analyzed/` 任何既有数据面；不修改 `packages/kms-*`；不改写 WI6 `tools/change-plan.mjs` 或 `tools/data/change-patterns/*.json`（基准只消费其预测面，退出码冲突在基准工具内部消化）。
- 不做 AI 语义评分（E-13）；不建 git 历史全量索引；不解析 Java/XPL 源码、不调用 LLM。
- 不把 D 召回与手改召回合并成单一通过率（E-8 明确禁止）。

## Task Route

- Type: `verification or audit work`（research-only 起步，产出可机械重放的基准与答案记录）
- Owner Docs: `docs/architecture/analysis-benchmark.md`（新增「Change-Set Recall Benchmark」段，现在时）；`docs/architecture/knowledge-query.md` §Change Pattern Library 补基准指针
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit §6 E-8；§1.2 五类需求与 12 个样本提交

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；无端口/密钥。
- ERP 仓只读：`ERP_DIR` 默认 `/Volumes/data2/app/nop-app-erp`，仅 `git show --name-status --format=` / `git cat-file -e` 读取 committed HEAD 对象。
- 固定 CLI 契约（无待定选项）：
  - `node tools/change-recall-benchmark.mjs --matrix tools/data/change-recall-calibration.json --patterns tools/data/change-patterns --predictor tools/change-plan.mjs --erp /Volumes/data2/app/nop-app-erp [--replay Q1] [--format json|text]`
  - `--replay Q<n>` 读取 `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` 中对应题目，输出确定性摘要行（含 `dRecall=`、`handEditRecall=`、`residual=`、逐提交 `D` 召回与残差计数），**恒 exit 0**（数据不可得时如实 `unresolved` 并 exit 0；仅用法/IO 错误 exit 2）。
- verify 键 → 真实命令绑定：
  - `benchmark-schema` = `node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`
  - `benchmark-replay` = `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json --record _tmp/change-set-recall-benchmark-replay.json`
  - `answer-record` = `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md --replay _tmp/change-set-recall-benchmark-replay.json --benchmark docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`
  - `pattern-tests` = `node --test tools/tests/change-plan.test.mjs tools/tests/change-recall-benchmark.test.mjs`
  - `kq-tests` = `pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1145-wi8-recall-benchmark-plan.md`

## Phase 1 — 固定 15 个校准三元组与真值矩阵

Targets: `tools/data/change-recall-calibration.json`
Skill: none

- [x] Add: 落确定性 JSON（键排序、无时钟戳），固定下列 **15 个三元组**（全部来自 audit §1.2 实测存在集，跨模式复用已在 §Current Baseline 说明；每类恰好 3 个），逐条经 `git cat-file -e <commit>^{commit}` 核验；以 `git show --name-status --format=` 将每个提交的全部文件互斥分类为 `P` / `D`（codegen 派生件 + hand-synced SQL）/ `handEdit`（其余），排除 `_dump`/`target`：
  - `add-persisted-field`：`7b064d98b` + `ErpMdPartner`（主校准，18 文件）；`23b08d0ea` + `ErpMdSubject`（15 文件）；`2944f25ce` + `ErpCsSurvey`（37 文件）
  - `add-state-transition-policy`：`b2a2e71e1` + `ErpCtContract`（23 文件）；`60ccdd636` + `ErpAstAsset`（369 文件，其中 347 `_cases`）；`9b3a1b952` + `ErpMfgSubcontractOrder`（23 文件）
  - `add-action-processor`：`9b3a1b952` + `ErpMfgSubcontractOrder`（23 文件）；`24f270d82` + `ErpHrSalary`（12 文件）；`b2a2e71e1` + `ErpCtContract`（23 文件）
  - `override-delta-bean`：`31add582d` + `ErpCsTicket`（16 文件）；`c4fe1859f` + `NopAuthOpLog`（11 文件）；`c460a2df6` + `application.yaml:SoDGuard`（3 文件）
  - `add-config-key-switch`：`bc8de22d3` + `ErpPurConstants`（8 文件）；`cd7136755` + `ErpPrjConstants`（14 文件）；`c460a2df6` + `application.yaml:SoDGuard`（3 文件）
- [x] Decision: 分类规则钉死在 JSON 元数据中（D 仅含 `/_gen/`、`*.xmeta`、`*.i18n.yaml`、`/_templates/*.json`、`/orm/_app.orm.xml`、`deploy/sql/{mysql,oracle,postgresql}/_create_*.sql`；P 为权威源；其余为手改残差），不对单个提交特例调整。
- Exit Criteria:
- [x] 15 个三元组可机械重放；每提交 `P ∪ D ∪ handEdit` 互斥且等于 `git show --name-status` 文件全集（去 `_dump`/`target`）。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — `change-recall-benchmark.mjs` 与分开计分

Targets: `tools/change-recall-benchmark.mjs`, `tools/tests/change-recall-benchmark.test.mjs`
Skill: none

- [x] Add: `tools/change-recall-benchmark.mjs` 按 Prereqs 固定 CLI 实现；预测阶段以 `--pattern <id> --entity <primary>` 调用 `tools/change-plan.mjs`（**不带 `--calibration`**），解析 JSON stdout 取 P/D/F 预测集；计分阶段以 Phase 1 的 `git show --name-status` 真值分别计算：`dRecall = |predictedD ∩ truthD| / |truthD|`、`handEditRecall = |(predictedP ∪ predictedD) ∩ truthHandEdit| / |truthHandEdit|`（工具能机械预测的权威/派生文件覆盖到的手改文件占比），`handEditResidual = truthHandEdit \ (predictedP ∪ predictedD)`（必须靠人/AI 读代码的文件），`falsePositives = (predictedP ∪ predictedD) \ (truthP ∪ truthD)` 逐条沿用模式 `attribution` 归因；另单列 `handSyncedSqlRecall`。两个召回率独立输出，**不合并**。`--replay Q<n>` 恒 exit 0（不继承 `change-plan.mjs` 的 `<1` exit 1）。
- [x] Proof: `pattern-tests` 分开计分用例（D 与手改分母不同、互不合并）；把同一三元组喂入不同 commit 内容时预测集完全一致的「无提交文件名泄漏」断言；`unresolved` 如实上报用例。
Exit Criteria:
- [x] 五类模式 × 3 提交全部可重放，`dRecall` / `handEditRecall` / `handEditResidual` / `falsePositives` 四列分出；`--replay` exit 0。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — 基准文件与答案记录（三道机械门）

Targets: `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`, `docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md`, `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.md`
Skill: none

- [x] Add: `analysis-benchmark-v1` 基准 JSON 共 5 题（`Q1`…`Q5`，对应五类模式），`project: nop-app-erp`，`sourceRecord: docs/analysis/2026-12-27-1145-change-set-recall-benchmark.md`；每题 `evidence: ["P","C","T","E"]`，`replay` 命令行显式包含 `--matrix tools/data/change-recall-calibration.json --patterns tools/data/change-patterns --predictor tools/change-plan.mjs --replay Q<n>`，`expect` 断言该题真实 `dRecall=`、`handEditRecall=`、`residual=` 数值与代表残差片段。
- [x] Add: 人类可读 companion record（基准来源、15 三元组选择依据、分类规则、重基线留痕规则）；答案记录 md 逐题含 `Tool:` / `Joins:`（`P=` `C=` `T=` `E=` 四组，路径均出现在 replay 命令与 `Evidence:`）/ `Answer:`（每提交 D 召回率 + 手改残差清单 + 「AI 需要补的那部分」精确边界）/ `Evidence:`。
- [x] Proof: `benchmark-schema` / `benchmark-replay` / `answer-record` 三键全 exit 0；`--record _tmp/change-set-recall-benchmark-replay.json` 可再生成。
Exit Criteria:
- [x] 三道机械门全绿；重基线规则落文（校准矩阵或 expect 变更须同步更新基准 JSON、答案记录与 replay record 并留痕）。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — 模式升级判定、owner doc 与回归

Targets: `docs/architecture/analysis-benchmark.md`, `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Decision: 逐类给出 `heuristic → measured` 升级判定（依据 ≥3 提交 D 召回与残差归因证据），说明已校准面与仍不可机械预测的手改语义面；`tools/data/change-patterns/*.json` 的 epistemic 保持 `heuristic`，升级判定作为证据交付给后续独立裁决。判定落文：`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.md` §逐类 `heuristic → measured` 升级判定 与 `docs/architecture/analysis-benchmark.md` §`heuristic → measured` Upgrade Evidence（仅 `add-persisted-field` 的 codegen D + ORM P 具备规则校准基础，其余四类不达标；553 文件手改残差属语义面）。
- [x] Fix: owner doc 新增「Change-Set Recall Benchmark」段（现在时），`knowledge-query.md` §Change Pattern Library 补基准指针；当日 log 追加含 record-note 评估（bug note / lesson）。
Exit Criteria:
- [x] `pattern-tests` / `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0；`analyzed/` 与冻结夹具零改动。
- [x] 模式升级判定与文档对齐；日志与 record-note 到位。

## Execution

- Executor: exec-wi8

## Draft Review Record

- dispatch review #review-r2-2026-12-27-1145-wi8-recall-benchmark-plan-2-95306f04 to review-wi8
- 2026-12-27：iteration 2，共识 pass #review-r2-2026-12-27-1145-wi8-recall-benchmark-plan-2-95306f04

## Verification

- pass benchmark-schema wi8-bench-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass benchmark-replay wi8-bench-2 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass answer-record wi8-ans-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass pattern-tests wi8-tests-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass kq-tests wi8-kq-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass doc-checks wi8-doc-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- pass plan-status-check wi8-status-1 exit=0 payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba
- payload 01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba base=1cf6773de27a0cdb777b62c63e1ac4ea999995ab paths=["docs/analysis/2026-12-27-1145-change-set-recall-benchmark-answers.md","docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json","docs/analysis/2026-12-27-1145-change-set-recall-benchmark.md","docs/architecture/analysis-benchmark.md","docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1145-wi8-recall-benchmark-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","tools/change-recall-benchmark.mjs","tools/data/change-recall-calibration.json","tools/tests/change-recall-benchmark.test.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1145-wi8-recall-benchmark-plan-1-7c4e9a21 to audit-wi8
- accepted #audit-r1-2026-12-27-1145-wi8-recall-benchmark-plan-1-7c4e9a21: all 7 verify keys re-run exit 0 (benchmark-schema 5题, benchmark-replay 5题, answer-record 5题, pattern-tests 12/12, kq-tests 797 pass/11 skipped/0 fail, doc-checks, plan-status-check); 15 triples (5×3) independently verified with git cat-file -e and git show --name-status exact A/M/D partition under uniform path rules; prediction calls change-plan.mjs with --pattern + --entity/--key only (no --calibration, no commit filename); dRecall and handEditRecall keep separate denominators and are never merged; replay exits 0 with honest low scores (Q1 70%/16%, Q2 0%/0%, Q3 0%/0%, Q4 n/a/0%, Q5 n/a/0%; 553-file handEditResidual); 5 questions with evidence P/C/T/E, repeatability, re-baseline rule and honest upgrade judgment (none promoted to measured); owner docs now-tense, Phase checkboxes all [x], - Executor: exec-wi8, log entry and record-note evaluation present; analyzed/, packages/kms-*, tools/change-plan.mjs and tools/data/change-patterns/*.json untouched; no WI8-authorized parallel-session files staged or committed; payload=01cca030db31049299c04481207dca5948c15d35c70d5d46d7ab22c3279ff0ba ownership=whole-files #audit-r1-2026-12-27-1145-wi8-recall-benchmark-plan-1-7c4e9a21
- Non-blocking observation: Phase 1 text named `ErpPurConstants`/`ErpPrjConstants` as Q5 primaries while the fixed matrix and companion record use config-key identifiers (`erp-pur.settle-recheck-three-way-match`, `erp-prj.strict-project-start-precheck`, `erp-common.sod-enabled`) matching the `add-config-key-switch` `--key` prediction contract; all 15 commits and file sets match the plan exactly.

## Deferred But Adjudicated

### 五类模式 `epistemic` 由 `heuristic` 升级为 `measured`

- Classification: `watch-only residual`
- Why Not Blocking Closure: 本 plan 按 E-8 交付升级判定依据与机械基准证据；实际改写 `tools/data/change-patterns/*.json` 的 `epistemic` 属于模式库契约变更，须依据判定结果经独立裁决后另行小改动落地并复跑 WI6 `change-plan-recall`。
- Successor Required: `yes`（独立裁决后的一次模式 epistemic 升级与 WI6 复验；不新增 roadmap WI）
