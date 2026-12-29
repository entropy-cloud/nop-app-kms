---
status: active
mission: erp-compliance-and-spec-reasoning
work-item: M3-WI10
verify: [spec-hardening-tests, finance-pilot-tests, trace-reconcile]
---

# 2026-12-29-1530-wi10-finance-pilot-plan WI10 finance 规约试点闭环（真实 trace 差分对账 + 覆盖缺口清单）

> Source: kms `docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M3-WI10（deps: WI9，含 coordinator 追加范围三项：①erp product-baseline.md 补借贷平衡需求行并重锚 fixture source ②spec-obligations judgment gate 互引环 hardening 补 E_* 码 ③规约条目覆盖缺口清单）。
> Related: kms `tools/spec-obligations.mjs`（WI9 交付基座，头注释登记 WI10 对接点 = Decisions D5）；`tools/fsm-lib/runtime-trace-manifest.mjs`（只读 reader）；kms `docs/plans/erp-compliance-and-spec-reasoning/2026-12-29-1250-wi9-spec-schema-plan.md`（D1-D6 已裁定）；WI9 收口 audit #audit-20261229-wi9-spec-1-f04a2e67（两处移交面：judgment gate 互引环无校验 → 本计划 hardening；source 锚 :40 语义妥协 → 本计划重锚）。

## Current Baseline（基座与数据面实测，2026-12-29）

- **spec-obligations.mjs（653 行）**：spec-input-v1 三形态封闭 schema（`step`/`judgment`/`invariant`，INPUT_KEYS=`{schema, specs, factsShape, traceFacts}`）+ spec-verdict-v1 三值 judge + `projectTraceFacts()` 纯函数（:328）。**扩展点实测**：①`TRACE_SOURCE_VALUES` 封闭集现仅 `['synthetic']`（:66）——真实 source 值接入须扩此封闭集；②`validateSourceRef`（:112-118）仅接受 `docs/requirements/` 前缀且 `existsSync(path.join(REPO_ROOT, source.file))` 按 **kms 仓根** 解析——kms `docs/requirements/product-baseline.md` 存在（WI9 妥协锚 :40 即此文件），erp 侧 `../nop-app-erp/docs/requirements/product-baseline.md`（52 行）不在此校验面内；③judgment gate `validateBranch`（:203/:263）只校验引用存在（`judgmentIds` 集合），**无互引环检测**——`judgment:a` gate 支引 `judgment:b`、`judgment:b` gate 支回引 `judgment:a` 可通过校验（judge 求值期才递归爆栈/未定义行为面），即 WI9 audit 移交的 hardening 点；`E_STEP_CYCLE`（step next 拓扑环）是既有先例模式。
- **现有合成 fixture**：`tools/data/spec/finance-loan-balance.json`——1 条 invariant `Σdebit==Σcredit`（aggregates 投影），source 锚 kms `docs/requirements/product-baseline.md:40`（语义最近条目妥协，audit 明示 WI10 重锚）；测试 `tools/tests/spec-obligations.test.mjs` 25 用例全绿（`npm run test:spec`）。
- **真实 trace 面（实测在位）**：kms `_tmp/wi23/` 含 `manifest.json`（wi23-trace-manifest-v1）、`load-snapshot.json`、`runtime-real-gate.json`、`traces/` 目录 **109 条目 = 107 个 `*.trace.json` + manifest.json + load-snapshot.json**（与 roadmap「107 面」一致）。抽验 `traces/fin-voucher.fsm.xml.trace.json`：runtime-trace-v1 封闭键 `{schema, xdefPath, modelPath, snapshots, steps}`；**steps 是 harness 驱动的 FSM 模型轨迹**——如 `{state:"DRAFT", event:"post", expectedKind:"guard-error"}`（balance 守卫在合成 ctx 上求值失败）、`{state:"POSTED", event:"post", expectedKind:"error:no-transition-for-event"}`；**守卫表达式全文存在于 snapshots 的 edges[].when**（`ctx.debitTotal == ctx.creditTotal && ctx.periodStatus != 'CLOSED' ...`）。`traces/generated__ErpFinAccountingPeriodStateMachine.fsm.xml.trace.json` 在位：OPEN/CLOSING/CLOSED/CLOSED_FINAL + close/finalize/reverseClose 边。
- **trace 可投影面（钉死）**：`runtime-trace-v1` steps 封闭五键 `{state, event, expectedKind, transitionId?, guardEvalResult?}`——projectTraceFacts 只投影状态谓词字段 + 步计数；**无任何业务金额字段**。Σdebit==Σcredit 聚合守恒事实不在 trace 内（trace 是状态机模型轨迹，非 ERP 业务数据运行轨迹）。
- **erp 侧锚点实测**：`module-finance/erp-fin-service/.../ErpFinVoucherBizModel.java` :102 `postVoucher` 入口（`assertCanPost` 文档状态机 + `assertPeriodNotLocked` + `assertBalancedFromLines` 三段守卫）；:217 `assertPeriodNotLocked` 抛 `ERR_FIN_VOUCHER_PERIOD_LOCKED`；:222-240 `assertBalancedFromLines`（Σdebit vs Σcredit，BigDecimal compareTo，`ERR_UNBALANCED`，重算头合计持久化）。erp `docs/requirements/product-baseline.md` 52 行，**现无借贷平衡需求行**（grep「借贷/财务」仅命中域清单一处）。
- **结账序列事实**：AR→AP→INV→AST→GL 次序约束是 xbiz 编排面（期末结账 writer），**不是状态迁移**——107 面 FSM trace 中无承载（ErpFinAccountingPeriod trace 只覆盖期间状态机 OPEN→…→CLOSED_FINAL）。

## Goals

- finance 5 条规约声明（invariant/judgment/step 三形态全谱）落 `tools/data/spec/finance-pilot.json`，judge 判定有 fixture 测试（SATISFIED/VIOLATED/UNPROVABLE 三值覆盖）。
- 真实 trace 差分对账：经 `runtime-trace-manifest.mjs` 只读 reader 接入 `_tmp/wi23` 真实 manifest，fin 相关 3 面（fin-voucher / ErpFinVoucherDocumentStateMachine / ErpFinAccountingPeriodStateMachine）stepTraces → projectTraceFacts → judge；「实现与描述一致」证据落分析档。
- hardening：judgment gate 互引环校验层拒绝（新 E_* 码，沿 E_STEP_CYCLE 模式）。
- erp `docs/requirements/product-baseline.md` 补借贷平衡语义需求行；fixture/judge source 重锚该行。
- 覆盖缺口清单：逐条规约标注真实 trace 承载/合成+静态锚定/无承载三档，落分析报告 §4.4 追加节。

## Non-Goals

- 不做 erp-runtime-capture 扩展（新 harness 采集 ERP 业务运行数据）：见 Decisions D1，超出 WI10 试点范围，属缺口清单登记面。
- 不做静态求解器/符号证明（M5 平台面，roadmap WI15-WI17）；judge 仍只对给定事实输入求值。
- 不修改 `tools/semantic-core/**`、`tools/fsm-lib/**`、`tools/quantity-obligations.mjs` 现有文件（只 import reader，沿 WI9 D6 纪律）。
- 不迁移 `_tmp/wi23/` 数据面到持久位置（_tmp 是临时工作面；manifest 稳定归档属 WI18 CI 接线面，本计划只按现状路径只读消费并在缺口清单登记该脆弱性）。
- 不实现 step 形态的运行时编排执行引擎（沿 WI9 诚实边界 1，step 是描述）。
- 不触碰 roadmap/台账勾选（coordinator 收口面）；不修 erp 任何代码（实现已与描述一致，本计划只补需求行一行文档）。

## Task Route

- Type: `implementation-only change` + 一行 erp 需求文档（跨仓：erp 侧仅 `docs/requirements/product-baseline.md` 一行；kms 侧工具 hardening + fixture + 测试 + 分析档）。
- Owner Docs: kms `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4（形态权威，缺口清单追加节落此）；kms roadmap M3-WI10；erp `docs/requirements/product-baseline.md`（需求行 owner）；kms `docs/age-guides/plan-authoring-and-execution.md`（格式权威）。
- 验证命令：`node --test tools/tests/spec-obligations.test.mjs`（hardening + pilot fixture）；`node --test tools/tests/trace-reconcile.test.mjs`（真实 manifest 对账，新建）；对账结论档落 `docs/analysis/`（Phase 3 钉死路径）。
- 分仓提交纪律：erp 仓提交只含 product-baseline.md 一行（独立 commit，注明 WI10 追加范围①）；kms 仓提交含 hardening/规约/测试/计划/分析档。两仓不得混合提交。
- Skill Selection Basis: 判定工具扩展 + fixture 测试 + 文档行，无可复用技能匹配。Skill: none。

## Infrastructure And Config Prereqs

- kms 与 erp 为 sibling checkout（`../nop-app-erp`，SourceRef 跨仓解析依赖此布局，见 D3）。
- `_tmp/wi23/manifest.json` + `traces/`（107 面）在位（已实测）；reader `runtime-trace-manifest.mjs` 只读、零外部依赖，Node >= 18 基线内。
- erp 侧需求行插入不改任何生成面/模型面（docs 纯文档行）。

## Decisions（实读基座后钉死）

- **D1 真实 trace 数据源选型：方案 (a) 受限接入——wi23 trace manifest 承载 step/守卫拓扑面真实验证；聚合守恒面走「合成规约 + 静态锚定」，如实降级。** 实测依据：①wi23 traces 是 harness 驱动的 **FSM 模型轨迹**（snapshots=静态规约快照、steps=harness 期望事件结果、guard 在合成 ctx 上求值），不是 ERP 业务数据运行轨迹——steps 封闭五键无金额字段，projectTraceFacts 投影面只有 state/event/expectedKind/guardEvalResult/步计数；②因此 Σdebit==Σcredit 聚合守恒**不可从真实 trace 投影**（聚合事实根本不在 trace 数据内）；③方案 (b) erp-runtime-capture（捕获真实业务运行凭证数据再投影）需新 harness 面（数据采集/脱敏/回放契约），超出 WI10 试点与「不新建引擎」复用约定，不做，入缺口清单；④可行结论：fin 相关 3 面 trace 可真实验证 **post 幂等/守卫拓扑**（`DRAFT+post → guard-error` 实证 balance 守卫在迁移边被评估、`POSTED+post → error:no-transition-for-event` 实证不可重过）与 **期间状态机迁移拓扑**（OPEN→CLOSING→CLOSED→CLOSED_FINAL）；借贷平衡 invariant 以合成凭证事实 judge + SourceRef/侧账静态锚定 `ErpFinVoucherBizModel.java:222-240`（实现实测点）——WI10 结论如实表述为「拓扑/守卫面真实验证 + 聚合守恒合成判定 + 缺口清单」，诚实口径优先。
- **D2 trace source 扩展：`TRACE_SOURCE_VALUES` `['synthetic']` → `['synthetic', 'wi23-manifest']`，`TRACE_FACTS_KEYS` 键集不变。** `traceFacts.source='wi23-manifest'` 时 steps 必须来自 reader 输出的 stepTraces（测试内以 reader 实际加载断言，不在 schema 层验证 provenance——manifest sha/entropy pin 校验已由 reader 承担，不重复实现）。最小 diff：只扩封闭集 + 对应校验分支 + fixture 正反样本（非法 source 仍 E_TRACE_INVALID 拒绝）。
- **D3 SourceRef 跨仓重锚：`validateSourceRef` 增接受第二前缀 `../nop-app-erp/docs/requirements/`**（sibling checkout，`existsSync` 按现有 `path.join(REPO_ROOT, file)` 语义即解析成功），erp product-baseline.md 补行后 fixture source 重锚该行（file+实际行号）。备选（把需求行镜像进 kms docs/requirements）否决：需求语义单源在 erp，镜像制造双真相源。校验面同步：kms 前缀与 erp 前缀双白名单，其余前缀仍 E_SOURCEREF_INVALID。
- **D4 judgment gate 互引环 hardening：`validateSpecInput` 新增 judgment 引用图环检测，新错误码 `E_GATE_CYCLE` 入 `SPEC_ERROR_CODES`。** 检测面：gate.then/else 与 requires/ensures 的 `judgment:` 引用构成的有向图（沿 `E_STEP_CYCLE` 对 step next 的同类先例模式，复用其 DFS/着色实现思路），校验层发现环即拒绝（exit 2），不入 judge。fixture：双 judgment 互引反样本 1 + 无环链式引用正样本 1。注意语义边界：单 judgment 自引（gate 支引自身）同属环。
- **D5 规约 5 条选型（三形态全谱，映射 + 对账预期）**：

  | id | 形态 | 声明 | 真实 trace 承载 | 对账预期 |
  | --- | --- | --- | --- | --- |
  | fin-balance-invariant | invariant | `aggregates{Σdebit,Σcredit}` + `aggDebit == aggCredit` | 不可投影（trace 无金额） | 合成事实 judge + 静态锚 `ErpFinVoucherBizModel.java:222-240`；缺口档「聚合面无真实运行捕获」 |
  | fin-post-idempotent | judgment | gate `on: docStatus == 'POSTED'`，then 支 invariant（再 post 拒绝），else 支 invariant（DRAFT 可 post） | **真实**：fin-voucher trace `POSTED+post → error:no-transition-for-event` | 真实 steps 投影 → SATISFIED（拓扑面） |
  | fin-post-guard | judgment | gate `on: periodLocked`，then/else 支引 fin-balance-required | **真实**：fin-voucher trace `DRAFT+post → guard-error`（守卫被评估） | 真实投影 → 守卫存在性 SATISFIED |
  | fin-post-step | step | requires=[fin-post-idempotent, fin-post-guard 引用]、ensures=[状态谓词]、next=[]（DRAFT→POSTED 单步） | **真实**：fin-voucher trace post 边 + snapshots edges[].when 全文侧账 | 真实投影判定 + when 表达式与守卫声明一致性人工比对落档 |
  | fin-close-sequence | step 链 | 期间状态链 OPEN→CLOSING→CLOSED→CLOSED_FINAL（close/finalize 次序） | **真实**：ErpFinAccountingPeriod trace | 真实投影 → SATISFIED |

  AR→AP→INV→AST→GL **域级结账次序**不单列规约条目：xbiz 编排面非状态迁移，schema 的 step 形态描述它只能造出无真实承载的纯合成序列——按诚实口径入缺口清单（「编排序列面无 schema 形态与真实数据双缺」），不伪装成已对账条目。故条目数 5（roadmap 3-5 上限内），形态全谱达成。
- **D6 缺口清单落点：`docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §4.4 追加「WI10 finance 试点覆盖缺口清单」小节**（该报告是形态权威 owner，roadmap WI10 Owner 即指向分析报告 §4.4）。缺口条目格式：规约 id / 缺什么（数据面/形态面/采集面）/ 影响（对账结论降级口径）/ 后续归属（erp-runtime-capture 归 M5 前评估；_tmp 归档归 WI18；编排序列形态归 schema v2 评估）。

## Phase 1 — hardening（gate 互引环 E_GATE_CYCLE）+ SourceRef 跨仓 + erp 需求行重锚

Targets: `tools/spec-obligations.mjs`、`tools/tests/spec-obligations.test.mjs`、erp `docs/requirements/product-baseline.md`（仅此一行）、`tools/data/spec/finance-loan-balance.json`。

- [x] Add judgment 引用图环检测：`validateSpecInput` 内沿 E_STEP_CYCLE 实现模式对 gate.then/else + requires/ensures 的 `judgment:` 引用闭包做环检测，命中即 `SpecError('E_GATE_CYCLE', ...)`（exit 2）；`E_GATE_CYCLE` 入 `SPEC_ERROR_CODES` 封闭集；头注释诚实边界节登记该校验边界 Skill: none
- [x] Add SourceRef 第二前缀：`validateSourceRef` 接受 `../nop-app-erp/docs/requirements/` 前缀（existsSync 沿现有 join 语义），错误信息同步双前缀口径；其余前缀仍拒绝 Skill: none
- [x] Proof hardening fixture：双 judgment gate 互引反样本（E_GATE_CYCLE 拒绝）、gate 自引反样本 1、无环链式引用正样本 1；SourceRef erp 前缀正样本 1 + 非法前缀反样本 1（spec-hardening-tests：`node --test tools/tests/spec-obligations.test.mjs`，既有 25 用例不回归） Skill: none
- [x] Add erp `docs/requirements/product-baseline.md` 补借贷平衡语义需求行（**语义条目非验证命令条目**——描述「凭证过账时借贷必须平衡（Σ借方发生额 == Σ贷方发生额），失衡过账被拒绝」业务规则本身，不写测试命令/工具调用），插入位置与其需求文件既有节结构一致；独立 erp commit（范围①） Skill: none
- [x] Fix `tools/data/spec/finance-loan-balance.json` source 重锚：`{file: '../nop-app-erp/docs/requirements/product-baseline.md', line: <新行实际行号>}`（执行时实测行号回填），复跑既有测试确认绿 Skill: none

Exit Criteria:

- [x] E_GATE_CYCLE 校验层拒绝落地，封闭 E_* 集与头注释一致
- [x] erp 需求行为语义条目（无验证命令措辞），source 重锚后 existsSync 实测通过
- [x] erp commit 与 kms 工作面分离（分仓提交纪律）
- [x] `docs/logs/`：erp 侧文档行变更随 kms Phase 4 收口日志合并记录（单行文档改动，无独立决策分叉）

## Phase 2 — finance 规约声明 5 条（三形态全谱）

Targets: `tools/data/spec/finance-pilot.json`、`tools/tests/finance-pilot.test.mjs`（新建，或并入 spec-obligations.test.mjs——执行者按既有测试组织择一，计划不强制）。

- [x] Add `tools/data/spec/finance-pilot.json`：D5 表 5 条规约逐字落地（id/kind/表达式/aggregates/source 全按 spec-input-v1 封闭键）；每条 source 按可锚性分别锚 erp product-baseline 新行（fin-balance-invariant）或该文件既有节最近语义条目（其余 4 条如实锚定，不伪造行号语义） Skill: none
- [x] Add 判定 fixture：合成凭证事实集——平衡集（SATISFIED）+ 失衡集（VIOLATED，witness 含事实环境）；judgment gate 两支各 ≥1 命中样本；UNPROVABLE 样本 ≥1（gate 事实不可达支口径，沿 WI9 reason `gate-unreachable-branch`） Skill: none
- [x] Proof `node --test` pilot fixture 全绿：5 条规约 validateSpecInput → judgeSpec 全链路三值判定正确、witness 可重放、报告 spec-verdict-v1 封闭键（finance-pilot-tests） Skill: none

Exit Criteria:

- [x] 5 条规约入库且形态覆盖 invariant/judgment/step 三类
- [x] 三值判定各有 fixture 且 witness 重放一致
- [x] No owner-doc update required
- [x] `docs/logs/`：No log entry required（随 Phase 4 合并）

## Phase 3 — 真实 trace 差分对账执行 + 结论落档

Targets: `tools/tests/trace-reconcile.test.mjs`（新建）、`docs/analysis/<exec-date>-wi10-finance-trace-reconcile.md`（新建，exec-date 为执行日）。

- [x] Add reader 接线测试：`runtime-trace-manifest.mjs` 加载 `_tmp/wi23/manifest.json`（E_MANIFEST_MISSING/校验失败即测试红，fail-loud）；取 fin 相关 3 面 stepTraces（fin-voucher / ErpFinVoucherDocumentStateMachine / ErpFinAccountingPeriodStateMachine）→ `projectTraceFacts()` → 构造 `traceFacts={source:'wi23-manifest', steps}` → judge D5 表 fin-post-idempotent / fin-post-guard / fin-post-step / fin-close-sequence 四条，断言 SATISFIED（或对实测投影结果如实断言并落差异记录——若真实投影与预期不符，**以真实数据为准**修订断言并在结论档记录漂移，不得反向改 trace） Skill: none
- [x] Add `TRACE_SOURCE_VALUES` 扩展落地测试：`'wi23-manifest'` 接受、其余非法值仍 E_TRACE_INVALID（D2 正反样本） Skill: none
- [x] Proof 对账结论档落 `docs/analysis/<exec-date>-wi10-finance-trace-reconcile.md`：逐条规约 → verdict / 承载档（真实投影 / 合成+静态锚定 / 无承载）/ 证据（trace 文件名 + step 事实 + `ErpFinVoucherBizModel.java:102,217,222-240` 锚点 + fin-voucher snapshots edges[].when 守卫表达式全文比对结论）；「实现与描述一致」总判定如实分档表述（trace-reconcile 键 = 测试 exit=0 + 结论档存在且含逐条表） Skill: none

Exit Criteria:

- [x] 真实 manifest 经只读 reader 消费，零解析实现新增（D5/WI9 头注释对接点兑现）
- [x] 4 条真实承载规约 judge 有真实 trace facts 输入的非合成测试证据
- [x] 结论档逐条含证据锚点，诚实分档（不宣称聚合面已真实验证）
- [x] `docs/logs/`：No log entry required（随 Phase 4 合并）

## Phase 4 — 覆盖缺口清单 + 收口

Targets: `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md`（§4.4 追加节）、本计划。

- [x] Add §4.4 追加「WI10 finance 试点覆盖缺口清单」（D6 格式）：至少覆盖①聚合守恒面无真实运行捕获（erp-runtime-capture 缺失，归 M5 前评估）②AR→AP→INV→AST→GL 域级编排序列无 schema 形态且无 trace 承载（schema v2 评估面）③`_tmp/wi23` 数据面非持久归档（WI18 CI 接线面）④trace steps 无 guardEvalResult 的面（fin-voucher trace steps 无该字段，守卫求值证据依赖 expectedKind=guard-error 间接承载）——逐条写影响与降级口径 Skill: none
- [x] Proof 全量重跑：`node --test tools/tests/spec-obligations.test.mjs` + `node --test tools/tests/trace-reconcile.test.mjs` 全绿；verify 三键 pass 行落 `## Verification` Skill: none
- [x] Proof `node tools/plan-status.mjs --check <本计划>` 干净（收口前置） Skill: none

Exit Criteria:

- [x] 缺口清单四类缺口各有归属与影响表述，与 D1 诚实口径一致
- [x] 三 verify 键各有 `pass <key> <runId> exit=0` 行
- [x] roadmap M3-WI10 勾选由 coordinator 执行（本计划不代勾；延后至收口阶段，不触碰 roadmap/台账）
- [x] `docs/logs/`：收口日志一条（含记录-note 评估结论：bug note 与 lesson 是否 warranted，无则记「评估为不需要」）

## Execution

- Executor: exec-wi10-pilot
- Executed: 2026-12-29（Phase 1-4 全条目落地；erp/kms 分仓 commit，见 Verification 与对账结论档）

## Draft Review Record
- dispatch review #review-20261229-wi10-finance-1-a12b6d40 to review-6
- 2026-12-29：iteration 1，共识 pass #review-20261229-wi10-finance-1-a12b6d40

## Verification

- pass spec-hardening-tests 2026-12-29-wi10-finance-pilot exit=0
- pass finance-pilot-tests 2026-12-29-wi10-finance-pilot exit=0
- pass trace-reconcile 2026-12-29-wi10-finance-pilot exit=0

> runId `2026-12-29-wi10-finance-pilot` 对应收口轮实测：`node --test tools/tests/spec-obligations.test.mjs` 36/36 绿（含 hardening + pilot fixture 双向扩展，既有 25 用例零回归）、`node --test tools/tests/trace-reconcile.test.mjs` 4/4 绿（真实 manifest 只读 reader 消费 + fin 3 面 judge）。对账结论档 `docs/analysis/2026-12-29-wi10-finance-trace-reconcile.md`；缺口清单落分析报告 §4.4 追加节。真实对账无 VIOLATED 判定面（fin 4 条真实承载全 SATISFIED）；实测漂移（期间链 OPEN→CLOSED 直连、CLOSING 无入边；steps 无 guardEvalResult）以真实数据为准如实落档，见结论档 §2。

## Closure

## Deferred But Adjudicated

### erp-runtime-capture（业务数据运行轨迹采集 harness）

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: D1 已裁定聚合守恒面以「合成 + 静态锚定」降级收口，缺口清单（Phase 4）如实登记；采集 harness 属新基础设施面，超出 WI10「不新建引擎」边界。
- Successor Required: `yes`（归 M5 前评估面，随 WI15 裁定门一并考量；roadmap 层面登记由 coordinator 处置）
