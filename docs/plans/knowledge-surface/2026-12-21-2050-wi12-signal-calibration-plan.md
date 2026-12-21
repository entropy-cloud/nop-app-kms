---
status: active
mission: knowledge-surface
work-item: M4-WI12
verify: [test, doc-hygiene]
---

# 2026-12-21-2050-wi12-signal-calibration-plan M4-WI12 信号校准：以历史裁决为标签测 precision/recall，无标签拒绝自评

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M4-WI12（deps: WI9, WI11）
> Related: `docs/design/knowledge-surface-epistemics.md` §2.3（heuristic 契约）、§5（消费规则）、`docs/plans/knowledge-surface/2026-12-21-1930-wi10-decision-records-plan.md`（裁决记录）

## Current Baseline

- 规范（WI1，owner doc §2.3）：`heuristic` 必须携带 `confidence`、`reason`、`provenance`，必须声明服务哪个决策，禁止判定词，永不阻塞。§3：类别由 owner doc 登记，消费方不得改类。
- 真实报告面（实测）：`_tmp/wi4/reports/` 的 107 个 fsm v1 报告有 **0 signals、0 judgments**（432 facts）；唯一含 signal+judgment 的是 committed fixture `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json`（1 signal `suggests: ['review:C1']`；1 judgment question 含 `C1`、verdict `accept`）。
- KMS 已有：v1 `signal`（`{id, kind, subject, score, confidence, reason, provenance, suggests[]}`）与 `judgment`（`{id, question, verdict, actor, rationale, inputs[], observedAt}`）；WI10 的 decision 记录可作裁决面，但其 inputs 是 ko id，当前语料没有与 signal 对应的实例。
- 缺口：没有把 signal 与历史裁决配对、计算 precision/recall、或拒绝无标签自评的机制。
- 工作区：main checkout，HEAD `f9c7e1a`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/signal-calibration.mjs`：抽取 signals 与 judgments、归一化配对目标、按 kind 计算 precision、整体 recall、并在标签不足时输出 `state: unprovable` + reason（禁止无标签自评）。
- `recommend` 给出 `keep | downgrade | remove | insufficient-evidence`，并作为 `judgment` 写入一个 v1 报告（`--out-report`），使建议有具名消费面（可经 WI8 摄取）而不自动改类。
- 新增 CLI `tools/signal-calibrate.mjs`：读任意 v1 报告集合，输出可手算复核的 envelope；真实语料结果诚实（当前标签不足）。
- owner doc §2.3 留一行实现指针。

## Non-Goals

- 不自动降级/删除任何 signal 或改任何工具的类别（建议只是 judgment；类别变化是 owner doc 的显式修订）。
- 不把 decision 记录接成标签源（当前 ko id 与 signal target 无交集；见 `## Deferred But Adjudicated`）。
- 不做反例库（WI13）、不做全链路演练（WI14）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §2.3/§5
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM。
- 输入只读；产物写 `_tmp/wi12/`（gitignored）。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test` → `node --test tools/tests/signal-calibration.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 信号与标签抽取、目标归一化与配对

Targets: `tools/signal-calibration.mjs`、`tools/tests/signal-calibration.test.mjs`
Skill: none

- [x] Add：`extractSignals(report)` → `[{id, kind, subject, score, confidence, suggests[], provenance}]`；`epistemic` 必须是 `heuristic`（否则抛错，不猜）。
- [x] Add：`normalizeTarget(token)`：`review:C1` → `C1`（去 `review:` 前缀）；无 `:` 原样。**两侧都归一化**。
- [x] Add：`ID_TOKEN` 提取器，只收标识符样 token：`\b[A-Za-z][A-Za-z0-9]*(?:[_.:-][A-Za-z0-9]+)+\b`（含分隔符，如 `fact-d680…`、`review:C1`）或 `\b[A-Za-z]+[0-9][A-Za-z0-9]*\b`（字母+数字，如 `C1`、`MC01`）。普通词（`the`、`failure`、`real`）不匹配。
- [x] Add：`extractLabels(report)` → `[{id, verdict, actor, question, inputs[], targets[], polarity}]`：`targets` = 归一化的 `inputs` ∪ 归一化的 `[judgment.id]` ∪ question 的 `ID_TOKEN`（同样归一化）；`polarity`：verdict ∈ {`accept`,`accepted`,`confirm`} → `positive`，∈ {`reject`,`rejected`,`dismiss`,`retract`} → `negative`，其余（如 `pending-review`）→ `none`。
- [x] Add：`matchSignals(signals, labels)` → 每个 signal `{...signal, matchedLabels: [labelId], polarity: positive|negative|unlabeled}`：signal 的任一 `normalizeTarget(suggests)` ∈ label.targets 即配对；一个 signal 可匹配多个 label。正负并存时 polarity=positive 且记入 `conflicts`。
- [x] Decision：配对基于归一化 target token 而不是 subject：signal 的 `subject` 与 judgment 没有共同机器字段，而 `suggests[]`、`inputs[]`、`judgment.id` 与 question 中的标识符是唯一可对齐的文本身份。judgment 自身 id 必须进 targets，否则「signal 服务于某 judgment」这条最强链接永远配不上。
- [x] Decision：`polarity: none` 不计正/负标签，只计 unlabeled：未裁决不是负标签。
- [x] Proof：单测：fixture 的 `review:C1` 与 question 含 `C1` 的 accept 配对 positive；reject → negative；pending-review → unlabeled；无交集 → unlabeled；同一 signal 命中正负 → `conflicts` 且 polarity=positive；suggests 指向 judgment id → 配对；普通词（`the`/`failure`/`real`）不产生 target；非 heuristic signal 抛错；`normalizeTarget` 边界。
- [x] Proof：`node --test tools/tests/signal-calibration.test.mjs` 全绿。

Exit Criteria:

- [x] 配对只依赖可解释的标识符 token（两侧归一化），普通英文词不参与。
- [x] 未裁决不计负标签；冲突显式；judgment 自身 id 可作为目标。
- [x] 单测 exit=0。

## Phase 2 — 校准数学与无标签拒绝（计数域钉死）

Targets: `tools/signal-calibration.mjs`、`tools/tests/signal-calibration.test.mjs`
Skill: none

- [x] Add：`calibrate(reports, { minLabels = 5 } = {})`：
  - 汇总全部 signals 与 labels，按 `matchSignals` 配对；**一切计数按 distinct id**（signal id、label id），不按配对出现次数。
  - 每 kind：`positiveLabels` = 该 kind 匹配到的 distinct positive label 数；`negativeLabels` 同理；`labeledLabels = positiveLabels ∪ negativeLabels` 的 distinct 数；`signals` = 该 kind 的 signal 数；`signalsLabeled` = 有标签的 distinct signal 数。
  - `precision = positiveLabels / labeledLabels`（`labeledLabels === 0` → null）。
  - 顶层 `recall = matchedPositiveLabels / positiveLabelsTotal`（matchedPositiveLabels = 被任意 signal 匹配的 distinct positive label；分母为全部 distinct positive label；分母 0 → null）。recall 只在整体定义，避免某 kind 的 positive 压低另一 kind。
  - `state: 'present'` 仅当该 kind `labeledLabels >= minLabels`；否则 `state: 'unprovable'`、`reason: 'insufficient-labels:<labeledLabels>/<minLabels>'`、`precision: null`。
  - 断言 `0 <= precision <= 1`、`0 <= recall <= 1`（null 除外）。
  - 返回 `{reports, signals, labels, minLabels, kinds, recall, positiveLabelsTotal, matchedPositiveLabels, conflicts}`。
- [x] Add：`recommend(calibration)` → 每 kind `{kind, action, rationale, signalIds}`：`state unprovable` → `insufficient-evidence`；`precision < 0.5` → `remove`；`precision < 0.8` → `downgrade`；否则 `keep`。阈值是初始策略常量 `POLICY = {minLabels: 5, removeBelow: 0.5, downgradeBelow: 0.8}`，不是校准得出的真值。
- [x] Add：`recommendationReport(calibration, { observedAt, domain = 'signal-calibration' })` → 合法 `knowledge-report-v1`：每个 kind 一条 `judgment`（`question: 'Should signal kind "<kind>" be kept?'`、`verdict: <action>`、`actor: 'ai:signal-calibrator'`、`rationale` 含 precision/recall/state/阈值、`inputs: <该 kind 的 signal ids>`、`observedAt`），其余通道为空。
- [x] Fix：禁止无标签自评：precision/recall 只由历史裁决标签计算，绝不读取 signal 的 `score`/`confidence`；零标签时所有 kind 必须 unprovable（测试断言改 score/confidence 不改变任何数值）。
- [x] Decision：`minLabels` 默认 5：低于 5 个 distinct 标签的 precision 置信不足，宁可诚实拒绝。替代是 1（被否：单标签即可翻转结论，等同无标签自评）。
- [x] Proof：单测：kind A 5 个 distinct labels（3 pos/2 neg）→ precision 0.6、action downgrade；kind B 2 个 → unprovable、precision null；两个 signal 命中同一 positive label → positiveLabels 计 1（不是 2）；一个 signal 命中两个 labels → 计 2；有 positive label 无 signal 命中 → recall < 1 且 ∈ [0,1]；完全无标签 → 全 unprovable、全 insufficient-evidence、recall null；改 score/confidence 数值全不变；`recommendationReport` 通过 `validateKnowledgeReport` 且 judgment 带 actor/rationale/inputs。
- [x] Proof：`node --test tools/tests/signal-calibration.test.mjs` 全绿。

Exit Criteria:

- [x] 计数域为 distinct id，precision/recall 有界、可手算复核；无标签一律拒绝给分。
- [x] 建议动作由显式策略常量驱动且有理由；建议可写成合法 judgment 报告。
- [x] 单测 exit=0。

## Phase 3 — CLI、真实语料、文档与收尾

Targets: `tools/signal-calibrate.mjs`、`docs/design/knowledge-surface-epistemics.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`tools/signal-calibrate.mjs`：`--reports <dir|file[,file...]>`（dir 取排序后的 `*.json`）、`--min-labels <n>`、`--out <path>` 可选（校准 JSON）、`--out-report <path>` 可选（v1 judgment 报告；使用时 `--observed-at <iso>` 必填）、`--help`；stdout envelope（键稳定）`{schema:'signal-calibration-v1', reports, signals, labels, minLabels, recall, positiveLabelsTotal, matchedPositiveLabels, kinds: [{kind, signals, signalsLabeled, positiveLabels, negativeLabels, labeledLabels, precision, state, reason, action}], recommendations, conflicts}`；退出码：成功 0（含全部 unprovable 的诚实结果）、输入非法 1（stderr `[signal-calibrate] <message>`）、用法/IO 2。
- [x] Proof：真实语料运行（精确命令，结果写入 `## Verification`）：
  - 重放报告（`_tmp/` 是 gitignored，冷启动必须能重建）：`mkdir -p _tmp/wi12/reports`；`XDEF=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`；`for m in $(find /Volumes/data2/app/nop-app-erp/state-machines -name '*.fsm.xml' | sort); do node tools/fsm-check.mjs --report "_tmp/wi12/reports/$(basename "$m").json" "$XDEF" "$m" >/dev/null 2>&1; done`（erp 只读；逐模型 exit 1 属预期）。
  - `node tools/signal-calibrate.mjs --reports _tmp/wi12/reports --out _tmp/wi12/real.json`（0 signals、0 labels）。
  - `node tools/signal-calibrate.mjs --reports tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --out _tmp/wi12/fixture.json`（1 signal、1 label）。
  - 合并：`node tools/signal-calibrate.mjs --reports _tmp/wi12/reports,tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --out _tmp/wi12/merged.json --out-report _tmp/wi12/recommendations.json --observed-at 2026-12-21T13:00:00Z`
  - 结果：每个 kind 必须 `state: unprovable`（distinct labels < 5）、`action: insufficient-evidence`；记录实际数字。
- [x] Add：`docs/design/knowledge-surface-epistemics.md` §2.3 一句实现指针（`tools/signal-calibration.mjs` / `signal-calibrate.mjs`），规则仍只在 §2.3。
- [x] Proof：`test` 与 `doc-hygiene` 绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] CLI 各输入模式可跑；真实语料结果诚实（全 unprovable）并记录。
- [x] owner doc 只有实现指针；`test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI12 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI12）。

## Execution

- Executor: wi12-executor

## Deferred But Adjudicated

### 自动应用 recommend（降级/移除的写入面）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 建议已作为 `judgment` 落盘（有消费面），但自动改类/删除 signal 必须由 owner doc 的显式修订授权，本计划无权写入。
- Successor Required: `yes`
  - Successor: owner 审阅 `recommendations` 报告后的独立修订计划。
  - Reopening event: owner 登记某 kind 的类别修订（heuristic → judged/removed）时。

### decision 记录作为标签源

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 当前 decision inputs 是 ko id，与 signal 的 `suggests` target 无交集；强行 join 会制造伪标签。
- Successor Required: `yes`
  - Successor: 扩展标签源到 decision 记录（需要 ko id ↔ signal target 的稳定映射）。
  - Reopening event: 出现由 decision 消费 signal target（或以 ko id 引用 signal）的真实记录时。

## Draft Review Record

- dispatch review #review-wi12-20261221-1-4c8b1f6e to wi12-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi12-20261221-1-4c8b1f6e
  - 计数域与 recall 无界：`positive` 是 signal 数（与 precision 共用 `labeled`），`positiveLabelsTotal` 是 label 数，两者量纲不同。同一 positive 标签被两个 signal 命中时 `recall` 会等于 2；一个 signal 命中两个正标签时又只计 1；kind B 的正标签还会压低 kind A 的 recall；`minLabels` 也按 signal 计，5 个 signal 命中同一标签就会 `present`。请在 Phase 2 钉死计数域（按 signal id、judgment id 去重）、把 `minLabels` 改为 unique label 数、给出有界 recall 定义（例如 `该 kind 命中的 unique positive 标签数 / 全部 unique positive 标签数`，或按 kind 定义分母），断言 `0 <= recall <= 1`，并补“两个 signal 命中同一正标签”“一个 signal 命中两个正标签”“正标签无 signal 命中”“5 个 signal 共享 1 标签仍 unprovable”测试；同时规定 conflict signal 计入 precision 的方式（当前 positive 优先会抬高 precision）。
  - 配对漏掉 owner doc §4.2 声明的最强链接：`suggests` 引用“被服务的决策或条目 id”，但 `extractLabels.targets` 只有 `inputs ∪ question tokens`，不含 label 自己的 `id`，且 `normalizeTarget` 只作用于 signal 侧。signal 直接 suggest judgment/decision id，或 input 写作 `review:C1` 时永远配不上。请把 label id 与归一化后的 inputs 纳入 targets，两侧对称归一化，并规定精确 id/inputs 命中优先、question token 仅作 fallback；补这些路径的单测。
  - question token 正则 `\b[A-Za-z][A-Za-z0-9_.-]*\b` 会把 `the`/`failure`/`real` 等普通英文词当成 target，任何 suggest 这些词的 signal 都会与无关 judgment 配对，与 Phase 1 Decision“只依赖可解释的 target token”矛盾。请只接受 id 形态 token（例如含数字或 `:._-`）或与全量 `suggests` 词表求交，记录 ambiguous/unmatched，并用 decoy 普通词补反例测试。
  - 真实语料 Proof 依赖 `_tmp/wi4/reports`，而 `_tmp/` 是 gitignored 临时目录，计划没有给再生命令；冷启动执行者在新 worktree 或目录被清理后无法运行 `--reports _tmp/wi4/reports`。请把 WI4 Phase 2 的再生命令（`find .../state-machines -name '*.fsm.xml'` + `fsm-check --report` 循环）写进 Phase 3，或明确“语料缺失时记为 unprovable 并记录”的执行分支，且不要把 107/0/0 的实测数字当作必然结果。
  - WI12 的补救半项未交付也未登记 successor：`recommend` 只写建议，没有消费者，也没有 owner-doc 修订入口；真实语料 0 signal 时所有建议必为 `insufficient-evidence`，本计划无法证明任何“降级或移除”。Non-Goals 只把 decision 记录标签源写成“successor 面”，但没有 `## Deferred But Adjudicated` 条目（分类、Why Not Blocking Closure、Successor Required、reopening event 均缺）。请把“补救半项”与“decision 记录标签源”按 Deferred 格式登记（或拆分 WI12 并指向 successor），并确认验收后不应直接勾选 WI12；否则 roadmap 会显示 WI12 已完成而实际没有降级/移除。
  - CLI envelope 的 `kinds` 只有 `{kind, labeled, precision, recall, state, reason, action}`，缺 `positive/negative/unlabeled` 与 recall 分母，`_tmp/wi12/*.json` 记录的实际数字无法手算复核，与 Phase 2 Exit Criteria“公式固定、可手算复核”冲突。请把计数域字段（含 `positiveLabelsTotal`）写进 envelope，或直接输出完整 calibration 对象。

- dispatch review #review-wi12-20261221-2-8a5d2e93 to wi12-reviewer
- 2026-12-21：iteration 2，共识 pass #review-wi12-20261221-2-8a5d2e93
  - 计数域：全部按 distinct signal id / label id；每 kind `positiveLabels`/`negativeLabels`/`labeledLabels`（并集）驱动 `precision`，`recall` 只在整体定义（`matchedPositiveLabels / positiveLabelsTotal`），`minLabels` 按 `labeledLabels`；断言 precision/recall ∈ [0,1]；测试覆盖共享正标签计 1、单 signal 命中两标签计 2、漏配正标签使 recall < 1。
  - 配对：`targets = 归一化 inputs ∪ 归一化 [judgment.id] ∪ question 的 ID_TOKEN`，两侧同一 `normalizeTarget`；实测 ID_TOKEN 匹配 `C1`/`review:C1`/`fact-d680abc123`/`MC01`，不匹配 `the`/`failure`/`real`；fixture 的 `review:C1` ↔ question `C1` 与 suggests→judgment id 均有测试。
  - 极性与自评：`pending-review` → `none`（不是负标签），accept/confirm 正、reject/retract 负；零标签全 `unprovable`；`recommendationReport` 的 verdict 为 keep/downgrade/remove/insufficient-evidence，不进入正负标签；测试断言改 score/confidence 数值不变。残余（非阻塞）：该断言是代理测试，未把 `--out-report` 生成的 judgment 再喂回校准做闭环。
  - 真实语料：`_tmp/wi12/reports` 由 erp 全量 `*.fsm.xml` 重放（实测 XDEF 存在、模型 107 个；`_tmp/wi4/reports` 也是 107），不再依赖残留 `_tmp/wi4`。残余（非阻塞）：循环未断言 107 个报告，也未先清空目标目录。
  - 补救面：`--out-report` 写合法 v1 judgment（actor/rationale/inputs/observedAt）；自动应用与 decision 标签源登记为 Deferred，均带 Successor 与 reopening event；未触碰 WI13/WI14。
  - 残余（非阻塞）：整体 recall 不受 `minLabels` 门控；merged 语料只有 fixture 的 1 个 positive label 时会得到 recall=1，而 kind 仍 `unprovable`（envelope 同时给出 positiveLabelsTotal/matchedPositiveLabels，可手算识破）。

## Verification

- pass test wi12-executor-20261221-1 exit=0 payload=d95f3dbf94bc1d60969cadcd1d6617feff658b4bc81c48aa0bc905d57a2d905d
- pass doc-hygiene wi12-executor-20261221-2 exit=0 payload=d95f3dbf94bc1d60969cadcd1d6617feff658b4bc81c48aa0bc905d57a2d905d
- evidence test: `node --test tools/tests/signal-calibration.test.mjs tools/tests/knowledge-report.test.mjs` → 74 tests / 74 pass / 0 fail。
- evidence doc-hygiene: `check-doc-references`、`check-doc-timeliness`、`check-docs-garbled` 三条均 exit=0；garbled 候选 5、likely garbled 4（启发式诊断，非阻塞）。
- evidence real-corpus: `_tmp/wi12/reports` 先清空，再由 erp 全量 `*.fsm.xml` 重放（erp 只读），末尾断言恰好 107 个报告；`node tools/signal-calibrate.mjs --reports _tmp/wi12/reports --out _tmp/wi12/real.json` exit=0 → reports 107、signals 0、labels 0、kinds []、recall null（`insufficient-labels:0/5`）、conflicts 0。
- evidence fixture: `node tools/signal-calibrate.mjs --reports tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --out _tmp/wi12/fixture.json` exit=0 → reports 1、signals 1、labels 1；kind `risk-rank`：signals 1、signalsLabeled 1、positiveLabels 1、negativeLabels 0、labeledLabels 1、precision null、state unprovable（`insufficient-labels:1/5`）、action insufficient-evidence；recall null（`insufficient-labels:1/5`）、positiveLabelsTotal 1、matchedPositiveLabels 1、conflicts 0。
- evidence merged: `node tools/signal-calibrate.mjs --reports _tmp/wi12/reports,tools/knowledge-query/tests/fixtures/derived-knowledge-report.json --out _tmp/wi12/merged.json --out-report _tmp/wi12/recommendations.json --observed-at 2026-12-21T13:00:00Z` exit=0 → reports 108、signals 1、labels 1，kind 数值同 fixture（unprovable / insufficient-evidence）；`_tmp/wi12/recommendations.json` 为合法 v1：1 条 judgment，verdict `insufficient-evidence`，actor `ai:signal-calibrator`，inputs `[signal-9450c3a10cb0452e]`。
- evidence CLI 退出码: `--out-report` 缺 `--observed-at` → 2；不存在路径 → 2；非法 JSON → 1；`--help` → 0；无参数 → 2。
- evidence `--min-labels`: fixture 配 `--min-labels 1` → kind `risk-rank` state present、precision 1、action keep、recall 1（recallState present）；`--min-labels 0` → exit 2。
- payload d95f3dbf94bc1d60969cadcd1d6617feff658b4bc81c48aa0bc905d57a2d905d base=f9c7e1a50fefc0c673b9212be544b754921a42ea paths=["docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-2050-wi12-signal-calibration-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/signal-calibrate.mjs","tools/signal-calibration.mjs","tools/tests/signal-calibration.test.mjs"]

## Closure

- dispatch audit #audit-wi12-20261221-1-5e9c3a71 to wi12-auditor
- accepted #audit-wi12-20261221-1-5e9c3a71: all Phase items and Exit Criteria landed; verify bindings, corpus results, calibration substance, ownership and plan-status re-measured independently payload=d95f3dbf94bc1d60969cadcd1d6617feff658b4bc81c48aa0bc905d57a2d905d ownership=whole-files
  - test: `node --test tools/tests/signal-calibration.test.mjs tools/tests/knowledge-report.test.mjs` → 74 tests / 74 pass / 0 fail, exit 0.
  - doc-hygiene: `check-doc-references`, `check-doc-timeliness`, `check-docs-garbled` all exit 0; garbled diagnostic reports 5 candidate files and 4 likely garbled (heuristic, not proof of clean encoding).
  - corpus replayed from erp: cleared scratch reports, looped all `*.fsm.xml` (107 models asserted) → 107 reports. Real corpus: 107 reports / 0 signals / 0 labels / kinds [] / recall null (`insufficient-labels:0/5`). Fixture: 1/1/1 → `risk-rank` precision null, state unprovable, action insufficient-evidence. Merged: 108 reports / 1 signal.
  - `--out-report` re-validated as knowledge-report-v1: 1 judgment, verdict `insufficient-evidence`, actor `ai:signal-calibrator`, inputs `[signal-9450c3a10cb0452e]`.
  - `--out` judgment: it writes the `calibrate()` object, which has no `recommendations` (those are derived separately and appear in the stdout envelope) → consistent with the plan's "校准 JSON" wording; it additionally carries `recallState`/`recallReason` and gates recall by `minLabels`, a stricter logged extension of the Phase 2 formula.
  - calibration substance (own probe, not the plan's tests): distinct-id counting (two signals on one positive label = 1; one signal on two labels = 2), precision/recall bounded or null, `minLabels` gates per-kind state and overall recall, zero labels → every kind unprovable with null scores, score/confidence changes leave all metrics and recommendations unchanged, and re-feeding the recommendation report leaves full metrics unchanged (labels 3 → 4, every recommendation polarity `none`).
  - ownership: snapshot paths are exactly the 7 declared paths; roadmap diff only the M4-WI12 checkbox; log diff only WI12 entries; owner doc diff only the §2.3 implementation pointer; erp models/xdef unmodified (newest fsm mtime 01:10, xdef 2026-11-24) and `analyzed/` untouched during execution.
  - `node tools/plan-status.mjs --check docs/plans/knowledge-surface/2026-12-21-2050-wi12-signal-calibration-plan.md` → receipt integrity PASS, exit 0, delivery-ready.
