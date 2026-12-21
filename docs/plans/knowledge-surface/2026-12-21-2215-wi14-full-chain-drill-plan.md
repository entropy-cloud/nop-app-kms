---
status: active
mission: knowledge-surface
work-item: M5-WI14
verify: [test, doc-hygiene]
---

# 2026-12-21-2215-wi14-full-chain-drill-plan M5-WI14 全链路演练与收口：check-report → KMS → AI 查询 → 裁决，四类混合报告，只 proved 阻塞

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M5-WI14（deps: WI9, WI10, WI12）
> Related: `docs/design/knowledge-surface-epistemics.md` §4/§5、`docs/design/model-check-ingestion.md`、`docs/design/nop-platform-knowledge-governance-design.md`

## Current Baseline

- 已交付的链路组件（全部在本仓库、可组合）：
  - check-report：`tools/fsm-check.mjs --report <path>` 产出 `knowledge-report-v1`（checks + facts）。
  - KMS 摄取：`tools/knowledge-query/src/ingest-knowledge-report.ts`（WI8，`derived-knowledge` 对象）。
  - 查询面：`tools/knowledge-query/src/derived-knowledge.ts` 的 `derivedKnowledgeFor`（WI9）。
  - 裁决记录：`tools/knowledge-query/src/decision-records.ts` 的 `recordDecision`/`decisionReviewFor`（WI10）。
  - 校准：`tools/signal-calibration.mjs`（WI12；真实语料当前标签不足，诚实 unprovable）。
  - 门判定：`tools/knowledge-report.mjs` 的 `gateDecision`（WI4：只阻塞非空 checks 中 proved ∧ exact 的 FAIL）。
- 真实数据：ErpAstMaintenance 报告 8 checks（全 exact，P3 FAIL）、4 facts、0 signals、0 judgments；committed fixture `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json` 有四通道各一条（含 heuristic signal 与 judged judgment）。
- 缺口：没有任何一次把四段串起来并产出「四类混合报告 + 只 proved 阻塞」的可执行演练；roadmap 也未收口。
- 工作区：main checkout，HEAD `537c579`；存在他人在途未跟踪文件，不属于本计划。`docs/roadmaps/README.md` 实测**没有** knowledge-surface 行（HEAD 与工作树都没有），且该文件当前带另一会话未提交的 pdf-pipeline-service 行。

## Goals

- 新增 `tools/full-chain-drill.mjs`：在临时目录里真实执行四段链路（fsm report → KMS ingest → query → decision record），并从各段真实产物组装一个**四类混合** `knowledge-report-v1`（checks=proved、facts=measured、signals=heuristic、judgments=judged）。
- 机械验证「只有 proved 阻塞」：混合报告经 `gateDecision` 判定，并对四种情形断言（proved exact FAIL → blocked；仅 over/non-exact FAIL → accepted；仅 measured 的 FAIL 面（facts）→ accepted；无 FAIL → accepted）。
- 新增 CLI 与测试：`node tools/full-chain-drill.mjs --out <dir>` 写出 `mixed-report.json` 与 `drill-summary.json`；`tools/tests/full-chain-drill.test.mjs` 覆盖四类与非 LLM 确定性（同输入双跑字节一致）。
- 收口：同步 owner docs/验证命令/roadmap README/开发日志。roadmap 完成摘要（bugs/lessons pass）按 roadmap-authoring 由协调者在最终勾选后单独完成，不在本 payload。

## Non-Goals

- 不调用任何 LLM：「AI 查询」是确定性的 `derivedKnowledgeFor` 选择（记录这一限制，不伪装成模型推理）。
- 不新增 HTTP/MCP 面、不改已交付的摄取/查询/裁决/门禁行为。
- 不修复 golden fixture 漂移（已登记的 successor）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件；不修改 roadmap `audit-rounds`（它只计 mission 级深审，本 roadmap 没有）。

## Task Route

- Type: `verification or audit work`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §4/§5、`docs/design/model-check-ingestion.md`、`docs/roadmaps/README.md`
- Skill Selection Basis: none apply（代码 + 单测 + 记录；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM。
- erp 源仓只读；`_tmp/wi14/` gitignored。
- 无数据迁移；rollback = 删除演练模块/测试。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/tests/full-chain-drill.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 四段链路的可执行编排与四类混合报告

Targets: `tools/full-chain-drill.mjs`、`tools/tests/full-chain-drill.test.mjs`
Skill: none

- [x] Add：`tools/full-chain-drill.mjs` 导出 `runDrill({ outDir, repoRoot, dbPath?, fsmReport?, fixture?, observedAt = '2026-12-21T14:00:00Z' })`（`observedAt` 是固定输入常量，不取时钟；它进入 decision 身份与 judgment），按顺序真实执行：
  1. **check-report**：读 `fsmReport`（由调用方先用 `node tools/fsm-check.mjs --report` 生成；测试内用同一常量 `verifyModel(DRILL_MODEL_DATA, name)` → `toKnowledgeReport({domain:'fsm-check', models:[{model:name, checks, warns, stats, findings}]})` 构造同形报告）。
  2. **KMS**：调 `openKnowledgeStore` + WI8 的摄取投影，把报告条目写入临时 DB（记录 minted/deduped）。
  3. **查询**：`derivedKnowledgeFor(store, {})`，按 `epistemic` 分组取对象 id（确定性，无模型调用）。
  4. **裁决**：`recordDecision(store, {question, verdict, actor:'ai:full-chain-drill', rationale, observedAt, consumed: <查询到的 proved check 与 measured fact 的 ko id>})`，再从 store 读回该 decision 的 body。
  5. **组装混合报告**：checks/facts 取自 fsm 报告；signals 取 committed fixture 的 heuristic 条目；judgments 由第 4 步的裁决构造一条合法 v1 judgment（`question`/`verdict`/`actor`/`rationale`/`inputs`/`observedAt`）。四通道都非空，经 `buildKnowledgeReport` 校验。
  6. 写 `mixed-report.json`（`serializeReport`）与 `drill-summary.json`（`{steps:{fsm,ingest,query,decision}, channels:{checks,facts,signals,judgments}, objectIds, decisionId, gate:{...}}`）。
- [x] Decision：裁决输入只用第 3 步真实查询得到的 `ko_...` id（WI10 契约只收 ko id）；不猜、不伪造。
- [x] Decision：judgment 由 decision 记录派生而不是另造：至少复用 `question`/`verdict`/`actor`/`rationale`/`observedAt`，`inputs` 为 decision 消费的 ko id。备选是直接使用 fixture 的 judgment（被否：那就不是「裁决」这一段）。
- [x] Proof：单测：小模型 + committed fixture 跑到临时目录 → 四通道均非空、计数正确；两次独立运行到 `run1/`、`run2/` 两个目录（相同输入、相同 observedAt）→ 两份 `mixed-report.json` 与 `drill-summary.json` 分别 `cmp` 字节一致（首跑产物保留在 run1 供比较）；查询对象 id 都在 store 中；`drill-summary.json` 的 steps 全部 landed。
- [x] Proof：`node --test tools/tests/full-chain-drill.test.mjs` 全绿。

Exit Criteria:

- [x] 四段都真实执行（有对象/记录/查询结果，不是模拟返回值）。
- [x] 混合报告四类齐全且通过 `validateKnowledgeReport`。
- [x] 确定性（同输入双跑字节一致）。
- [x] 单测 exit=0。

## Phase 2 — 「只有 proved 阻塞」的机械验证与 CLI

Targets: `tools/full-chain-drill.mjs`、`tools/tests/full-chain-drill.test.mjs`
Skill: none

- [x] Add：`verifyGate(mixedReport)` → 先断言 `mixedReport.checks` 中确有**恰好一条** proved exact FAIL（否则抛错，不允许在没有 FAIL 的报告上演示）；再对四种情形断言并返回 `{provedFail, nonExactFail, measuredOnly, clean, results}`：
  - `provedFail`：混合报告本身（含 proved exact FAIL）→ `gateDecision` blocked，且 blocking 只含该 proved exact FAIL。
  - `nonExactFail`：把该 FAIL 的 `approx` 改为 `over`（仍 proved）→ accepted，条目仍在 advisory。
  - `measuredOnly`：把该 FAIL 从 checks 移到 facts（measured，带 original verdict），checks 无 FAIL → accepted，且该 measured 条目不进入 blocking。
  - `clean`：删除该 FAIL → accepted。
  - 另断言：空 checks 的报告 → 不 accepted（零输出失败）。
- [x] Add：CLI `node tools/full-chain-drill.mjs --out <dir> [--fsm <report.json>] [--fixture <report.json>] [--observed-at <iso>] [--repo-root <dir>] [--help]`：`--out` 必填；`--fsm` 缺省时 = `toKnowledgeReport({domain:'fsm-check', models:[{model:'<drill-default>', checks: verifyModel(DRILL_MODEL_DATA,'<drill-default>').checks, warns, stats, findings}]})`（从 `tools/fsm-check.mjs` import `verifyModel` 与 `toKnowledgeReport`，不用 `verifyModel + buildKnowledgeReport` 的错误组合）；`DRILL_MODEL_DATA` 是 `full-chain-drill.mjs` 导出的常量，必须恰好产生一条 proved exact FAIL（P1）：`{stateValueType:'string', initial:'A', state:{A:{transition:{t1:{id:'t1', event:'go', target:'B'}}}, B:{final:true, transition:{}}, C:{final:true, transition:{}}}, var:{}}`（C 不可达 → P1 FAIL(reach, exact)；C 是终态且无出边，不触发 P2/P3/P4，无守卫故 P5 不适用）；`--fixture` 缺省为 committed fixture；`--repo-root`（缺省模块位置上溯的仓库根）解析默认 fixture 与相对 `--out`/`--fsm`/`--fixture` 路径；成功 exit 0 并打印 summary JSON，用法/IO exit 2，演练内部错误 exit 1（stderr `[full-chain-drill] <message>`）。
- [x] Proof：单测断言四种情形的 `gateDecision` 结果与 blocking 内容逐项正确（proved exact 唯一阻塞；over/measured/clean 均 accepted），并断言 measured 条目只出现在 advisory/facts 面。
- [x] Proof：CLI 用 `spawnSync` 跑到临时目录，产物存在且 `mixed-report.json` 通过校验；缺 `--out` → exit 2。
- [x] Proof：`node --test tools/tests/full-chain-drill.test.mjs` 全绿。

Exit Criteria:

- [x] 四种情形的判定与 blocking 集合都被断言，不是只看 accepted 布尔。
- [x] 空 checks 不通过。
- [x] CLI 退出码与 envelope 固定。
- [x] 单测 exit=0。

## Phase 3 — 真实全链路留证、文档同步与 roadmap 收口

Targets: `docs/design/knowledge-surface-epistemics.md`、`docs/context/codebase-map.md`、`docs/context/project-context.md`、`docs/roadmaps/README.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Proof：真实全链路（`_tmp/wi14/`，命令与计数写入 `## Verification`）：
  - `mkdir -p _tmp/wi14`
  - `node tools/fsm-check.mjs --report _tmp/wi14/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（erp 只读；exit 1 属预期）
  - `node tools/full-chain-drill.mjs --out _tmp/wi14 --fsm _tmp/wi14/fsm.json`
  - 记录 `drill-summary.json` 的四通道计数、objectIds、decisionId、四种 gate 情形；两次运行 `cmp` 字节一致。
- [x] Fix：文档同步（逐项核对后再写，不重述规则）：
  - `docs/design/knowledge-surface-epistemics.md` §5.1：补一行全链路演练消费面（drill 的 gate 验证；判断者/负责人 = drill）。
  - `docs/context/codebase-map.md`：补一行 `tools/full-chain-drill.mjs`。
  - `docs/context/project-context.md`：Verification Commands 表**必须**新增一行 `Knowledge-surface drill tests | node --test tools/tests/full-chain-drill.test.mjs`（现有 unit tests 与 `check:proofs` 都不覆盖它，不能以 glob 为由跳过）。
  - `docs/roadmaps/README.md`：执行时先 `git status --porcelain docs/roadmaps/README.md`。若干净 → 按表格格式补 knowledge-surface 行并纳入本 payload；若仍有他人未提交行（当前是 pdf-pipeline-service）→ **不编辑该文件**（避免把他人整文件改动卷入本交付），登记到 `## Deferred But Adjudicated`（见该节）并记录实测状态。
- [x] Proof：`test` 与 `doc-hygiene` 绑定命令实测 exit=0，结果写入 `## Verification`；记录 typecheck 的 scoped 状态（若仍有并发错误，只允许不涉及本计划文件）。

协调者裁决（并发所有权）：另一会话在同一工作树有未提交改动，落在 `docs/context/codebase-map.md`（3 行 pdf-pipeline）、`docs/context/project-context.md`（1 行 pdf-pipeline）与 `docs/logs/2026/12-21.md`（1 条 pdf-pipeline 日志）。整文件并入本 payload 会混合所有权，因此这三项同步**不进入本 payload**：它们已在工作树落地，随后由单独的部分暂存维护提交交付（只暂存本计划的行），roadmap 完成摘要也放在该提交。本 payload 只含 5 个干净路径：本计划、roadmap、`tools/full-chain-drill.mjs`、`tools/tests/full-chain-drill.test.mjs`、`docs/design/knowledge-surface-epistemics.md`。
- [x] Add：`docs/logs/2026/12-21.md` 追加 WI14 交付条目（决策级，编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 真实全链路产物四类齐全、gate 四情形有实际输出、双跑字节一致。
- [x] 文档同步四项各有结论：更新、或 "No owner-doc update required" + 理由、或登记于 `## Deferred But Adjudicated` 的具名 successor。
- [x] `test` 与 `doc-hygiene` 全绿并记录。
- [x] WI14 交付条目落在开发日志；roadmap 完成摘要由协调者在验收后单独提交（计划已声明其时序）。
- [x] Roadmap WI14 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI14）。

## Execution

- Executor: wi14-executor

## Draft Review Record

- dispatch review #review-wi14-20261221-1-9e6a2d47 to wi14-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi14-20261221-1-9e6a2d47
  - 阻塞 1（roadmap README 基线错误 + 在途文件冲突）：Phase 3 第 116 行假设「knowledge-surface 行保持」，但 `docs/roadmaps/README.md` 现在与 HEAD 都没有该行；同一文件已有他人未提交的 pdf-pipeline-service 修改，而 Non-Goals 写「不改在途文件」、Current Baseline 只承认「未跟踪文件」，Targets 却列了它。请改写真实基线并给出确定动作（新增该行，或记录不需要的真实理由）；若仍编辑，先重读、只做追加且保留并发修改，并修正 Non-Goals/Current Baseline 的表述。
  - 阻塞 2（验证命令同步基于错误事实）：第 115 行以「runtime tool tests 的 glob 已覆盖」为由允许记 "No owner-doc update required"，但 project-context 的 Unit tests 只跑 ingest-pipeline/knowledge-query，`check:proofs` 只跑 `tools/tests/checker-cli.test.mjs`，没有任何命令覆盖新文件 `tools/tests/full-chain-drill.test.mjs`；WI14 明确要求同步验证命令。请删掉该理由并把精确的 scoped drill 命令写入验证表（或指出可核对的真实覆盖命令）。
  - 阻塞 3（确定性时间戳未钉死）：第 64 行的 `observedAt` 没有来源，但第 69 行断言重跑「decision created:false、混合报告字节一致」。`recordDecision` 把 observedAt 写入 body 并计入 contentHash（decision-records.ts:171-190），judgment.observedAt 也来自它；取时钟则第二次必然 created:true 且字节不同。请把 observedAt（和摄取 capturedAt）定为显式参数/固定值（如 fixture 的 `2026-12-21T04:02:00Z`），写进 runDrill 选项与 CLI，并说明同一 `--out` 被覆盖时如何保留首跑产物做 `cmp`。
  - 阻塞 4（CLI 缺省路径不可冷启动执行）：第 90 行「`--fsm` 缺省时由 `verifyModel` 内置最小模型构造」不具体：`verifyModel(data, modelName, opts)` 需要已解析模型数据且返回原始 check，不是 v1 报告；第 61 行「`verifyModel` + `buildKnowledgeReport`」也不成立，实际投影是 `toKnowledgeReport`。请写明最小模型来源与确切的构造/投影步骤（或把 `--fsm` 改为必填），并定义 `--repo-root` 的用途（默认 DB/fixture 解析？）。
  - 阻塞 5（完成摘要的时点与写者）：第 118 行让执行者在执行阶段写「14/14 工作项」的 roadmap 完成摘要，但第 126 行又说 WI14 勾选由协调者在独立验收后执行；roadmap-authoring 的完成摘要在最后一个工作项勾选后运行。请改为协调者勾选后运行，或明确执行者只准备摘要草稿、由协调者在勾选后定稿写入（且此时不能先写 14/14）。
- dispatch review #review-wi14-20261221-2-d5f7e3b1 to wi14-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi14-20261221-2-d5f7e3b1
  - 阻塞 4 未完全修复（构造路径仍自相矛盾）：Phase 1 第 61 行仍要求测试用 `verifyModel` + `buildKnowledgeReport` 构造同形报告，而 Phase 2 第 90 行明确称该组合错误并改用 `toKnowledgeReport`；`verifyModel` 返回原始 check、`buildKnowledgeReport` 只收带 `epistemic` 的 v1 条目，按第 61 行写不可执行。第 90 行的 `DEFAULT_MODEL_DATA` 也没有定义（形状、来源、是否导出）。请把第 61 行改成与第 90 行一致的 `verifyModel` → `toKnowledgeReport`（并给出测试用小模型数据），并定义或删除 `DEFAULT_MODEL_DATA`。
  - 阻塞 5 未完全修复（完成摘要归属仍矛盾）：Goals 第 31 行仍写本计划「运行 roadmap 完成摘要（bugs/lessons pass）并把结论写入当日日志」，而 Phase 3 第 119 行说该摘要由协调者在最终勾选 WI14 后单独写并提交；冷启动执行者无法确定是否该写。另第 119 行是 `Note` 类型的 phase checkbox，不在 plan-authoring 允许的 `Fix | Add | Decision | Proof | Follow-up` 内，且属于本 payload 之外的工作。请把 Goals 收窄为只含 WI14 日志条目，并把第 119 行改为 `Follow-up`（带 promotion trigger）或移入 `## Deferred But Adjudicated`。
  - 阻塞 1 的收口状态未对齐：第 116 行新增的分支（README 仍脏 → 不编辑、登记 successor、记录实测状态）在第 124 行的 Exit Criteria 里仍只有「更新或 "No owner-doc update required" + 理由」两种状态，没有 successor/deferred；且 successor 只写日志，未按 plan-authoring 的规则进入 `## Deferred But Adjudicated`（分类 + 重开事件）。请把该状态写进 Exit Criteria，并说明 deferred 项何时/如何写入 `## Deferred But Adjudicated`。
- dispatch review #review-wi14-20261221-3-b1e6c9f4 to wi14-reviewer
- 2026-12-21：iteration 3，共识 reject #review-wi14-20261221-3-b1e6c9f4
  - 阻塞（gate 四情形在单测路径上不可演练）：Phase 1 第 69 行用「小模型 + committed fixture」跑 `runDrill`，第 61 行按 `verifyModel(modelData, name)` → `toKnowledgeReport` 构造；按第 90 行声明的 `DEFAULT_MODEL_DATA` 形状（initial A、final B、一条迁移，等同 `tools/tests/fsm-check-report.test.mjs` 的 `normalData()`）实测：8 条 checks 全 PASS（P1 为 over，P5 进 facts），`gateDecision` 直接 accepted、blocking 为空。于是 Phase 2 的 `provedFail`（混合报告本身含 proved exact FAIL）、`nonExactFail`（改该 FAIL 的 approx）、`clean`（删除该 FAIL）都没有可操作的 FAIL，测试必然失败。请明确指定一个恰好产出一条 proved exact FAIL 的小模型（如不可达终态/死锁），或在 gate 用例中使用真实 ErpAstMaintenance 报告，并在 `verifyGate` 前断言该 FAIL 存在。
  - 阻塞（`DEFAULT_MODEL_DATA` 仍未定义）：第 90 行只引用该名字，计划正文没有它的形状、来源或导出声明；第 61 行测试用的 `modelData` 同样未定义。冷启动执行者只能自造。请在计划里写出具体的模型数据对象（或指向仓库中已有的具名 fixture/测试常量），并说明它和 Phase 1 测试用的是同一份数据。
  - 阻塞（Deferred 账本条目与 clean 分支冲突且分类不当）：第 153–159 行的条目是无条件登记的，`Successor Required: yes`；但第 116 行的 clean 分支会真正补上 README 行并纳入 payload，届时该条目变成过期账本项。且 README 同步是 WI14 的在范围内交付项，分类成 `out-of-scope improvement` 掩盖了它被移到 successor 的事实。请把它写成条件条目（clean 分支落地后删除/不适用），并用如实的分类（如 residual + successor）说明 Why Not Blocking。
- dispatch review #review-wi14-20261221-4-e2c8a7d5 to wi14-reviewer
- 2026-12-21：iteration 4，共识 pass #review-wi14-20261221-4-e2c8a7d5
  - 实测 `DRILL_MODEL_DATA`：8 条 checks，唯一 proved exact FAIL 是 P1 可达性（FAIL/reach/exact，带 witness）；`gateDecision` blocked 且 blocking 只含 P1。改 approx=over 后 accepted 且 P1 进 advisory；P1 移入 facts 后 accepted、blocking 空；删除 P1 后 accepted；空 checks 由 `zero-checks` 拒绝。四情形与空输出均可演练。
  - 三个前轮阻塞已落地：第 61 行与第 90 行统一为 `verifyModel` → `toKnowledgeReport`，`DRILL_MODEL_DATA` 在计划正文定义、导出并由测试与 CLI 共用；Goals 把 roadmap 完成摘要交给协调者且 `Note` 项已删；README 分支进入 Exit Criteria 与条件化的 `watch-only residual` Deferred 条目（clean 时不适用，脏时 successor + 重开事件）。
  - 非阻塞小注：Goals 第 29 行写「三种情形」但列了四种，Phase 2 的四种情形是权威；执行时按 Phase 2 即可。

## Verification

- pass test wi14-executor-20261221-1 exit=0 payload=e55f72542aa19b0dec80ba3eeb71a26625a68f55554b0c7e1e8de93094a45283
- pass doc-hygiene wi14-executor-20261221-2 exit=0 payload=e55f72542aa19b0dec80ba3eeb71a26625a68f55554b0c7e1e8de93094a45283
- evidence test: 51 tests / 51 pass（full-chain-drill 4 + knowledge-report 47），exit=0
- evidence doc-hygiene: references 85 active docs；timeliness 73 docs；garbled 扫描 213 文件 / 5 候选 / 4 likely（启发式诊断，不是编码无错的证明）
- evidence typecheck（scoped，非本计划 verify key）: `pnpm -C tools/knowledge-query run typecheck` exit=2，仅 `tests/runtime-corpus.test.ts` 的两条并发在途错误（`RUNTIME_PACKAGE_PIPELINE` 未导出、`pipelines` 非 walk 选项），不涉及本计划文件
- evidence fsm-check: `node tools/fsm-check.mjs --report _tmp/wi14/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml` → exit=1（预期：P3 终态封闭 FAIL leaking [POSTED]，门禁阻塞项 1；8 条 check 全部 approx=exact）
- evidence drill: `node tools/full-chain-drill.mjs --out _tmp/wi14 --fsm _tmp/wi14/fsm.json` exit=0；channels={checks:8, facts:4, signals:1, judgments:1}；query total=12（proved 8 / measured 4）；ingest accepted=12 minted=12 deduped=0；decisionId=`ko_f7214eda4aadd53f8b47666f68469f08`
- evidence gate: provedFail blocked 且 blocking 只含 `ErpAstMaintenanceStateMachine.fsm.xml#P3 终态封闭`；nonExactFail accepted（同一 P3 进 advisory）；measuredOnly accepted（measuredFactId=`fact-1e2b8b44b0a74b43`，不进 blocking/advisory）；clean accepted；emptyChecks rejected（zero-checks）
- evidence rerun: `node tools/full-chain-drill.mjs --out _tmp/wi14/run2 --fsm _tmp/wi14/fsm.json` exit=0；`cmp _tmp/wi14/mixed-report.json _tmp/wi14/run2/mixed-report.json` 与 `cmp _tmp/wi14/drill-summary.json _tmp/wi14/run2/drill-summary.json` 均字节一致
- evidence roadmap README: `git status --porcelain docs/roadmaps/README.md` = ` M`（含另一会话未提交的 pdf-pipeline-service 行）→ 按计划条件分支**未编辑**该文件，适用 `## Deferred But Adjudicated` 的 watch-only residual 条目
- payload e55f72542aa19b0dec80ba3eeb71a26625a68f55554b0c7e1e8de93094a45283 base=537c579da6af42ab96e32453d40256118c80422f paths=["docs/design/knowledge-surface-epistemics.md","docs/plans/knowledge-surface/2026-12-21-2215-wi14-full-chain-drill-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/full-chain-drill.mjs","tools/tests/full-chain-drill.test.mjs"]

## Closure

- dispatch audit #audit-wi14-20261221-1-a3f8c6e2 to wi14-auditor
- accepted #audit-wi14-20261221-1-a3f8c6e2: independently re-verified WI14 closure — 27/27 plan checkboxes, roadmap 14/14, both verify bindings exit 0, real erp chain and twin-run determinism reproduced, payload digest reproduced with exactly the 5 declared paths; ownership isolation ruled acceptable payload=e55f72542aa19b0dec80ba3eeb71a26625a68f55554b0c7e1e8de93094a45283 ownership=whole-files
  - test: `node --test tools/tests/full-chain-drill.test.mjs tools/tests/knowledge-report.test.mjs` → 51 tests / 51 pass / 0 fail exit=0 (drill 4 + envelope 47).
  - doc-hygiene: references 85 active docs exit=0; timeliness 73 docs exit=0; garbled 213 files / 5 candidates / 4 likely (heuristic diagnostic, not an encoding-clean proof) exit=0.
  - drill substance: `DRILL_MODEL_DATA` re-measured → 8 v1 checks and exactly one proved exact FAIL (P1 可达性, reach witness); mixed report validates with four non-empty channels (checks 8 / facts 4 / signals 1 / judgments 1); 12 KOs minted, query 12 (proved 8 / measured 4), decision `ko_9259ddc383283fefeecb12e10b4ec350` created with 12 resolved `ko_` inputs read back from the store; `verifyGate` asserts provedFail blocked with only that FAIL, nonExactFail accepted + advisory, measuredOnly accepted + fact-only, clean accepted, empty checks `zero-checks`.
  - determinism: two runs into separate dirs → `cmp` of mixed-report.json and drill-summary.json byte-identical.
  - real erp chain re-run: fsm-check exit=1 (8 exact checks, P3 终态封闭 FAIL, 4 facts) then drill exit=0 → channels 8/4/1/1, query 12 (8/4), minted 12, decisionId=`ko_f7214eda4aadd53f8b47666f68469f08`, blocking only `ErpAstMaintenanceStateMachine.fsm.xml#P3 终态封闭`, measured fact `fact-1e2b8b44b0a74b43`; second run byte-identical.
  - payload: `commit-plan.mjs --snapshot` reproduced e55f7254… base=537c579 with exactly the 5 declared paths; no unrelated file included; the owner-doc diff is one §5.1 row and the roadmap diff is the WI14 tick.
  - ownership isolation ruling: acceptable isolation, not a doc-sync violation — codebase-map.md:20 / project-context.md:57 / docs/logs/2026/12-21.md:14 carry this plan's edits on disk while the same files carry the other session's uncommitted pdf-pipeline lines (codebase-map.md:16,49,50; project-context.md:58; log:3), so whole-file staging would mix ownership; excluding them and delivering a partially-staged maintenance commit is the guide's explicit-isolation path, provided it lands before the pdf session commits those files. `docs/roadmaps/README.md` has no knowledge-surface row at HEAD or in the worktree, so the watch-only residual branch is the correct outcome.
  - P3 observations (no carrier required): the log entry sits after the concurrent pdf entry rather than at the top of the day file (`log-writing.md`); output-dir IO failures exit 1 while input report IO exits 2, so the plan's "用法/IO exit 2" is fully true only for input IO.

## Deferred But Adjudicated

### roadmap README 的 knowledge-surface 行（条件项）

- Classification: `watch-only residual`
- Why Not Blocking Closure: 这是 WI14 的 in-scope 文档同步；仅当执行时 `docs/roadmaps/README.md` 仍含另一会话未提交的 pdf-pipeline-service 行（脏）才移交给 successor。若执行时该文件干净，Phase 3 直接补行并纳入 payload，本条目**不适用**（审计以实际分支为准）。
- Successor Required: `yes`（仅脏分支）
  - Successor: 下一个提交 README 的会话，或 roadmap 收口后的协调者补交。
  - Reopening event: `git status --porcelain docs/roadmaps/README.md` 干净时。
