---
status: active
mission: erp-compliance-and-spec-reasoning
work-item: M3-WI9
verify: [spec-schema-tests, spec-judge-tests, spec-finance-mini]
---

# 2026-12-29-1250-wi9-spec-schema-plan WI9 规约 schema（spec-input-v1）与判定引擎扩展

> Source: kms `docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M3-WI9；设计权威 `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §2（形态分布）/ §4.4（组装形态）。
> Related: WI10 finance 试点闭环（deps: 本计划，真实 trace 对账接口在本计划仅预留）；`tools/quantity-obligations.mjs`（obligation-input-v1 先例）；`tools/semantic-core/`（判定基座）。

## Current Baseline（基座能力实测，2026-12-29）

- **obligation-input-v1 键集**（`tools/quantity-obligations.mjs:29-52`）：INPUT_KEYS=`{schema, obligations}`；ITEM_KEYS=`{id, kind, subject, model, claim, initial, invariant}`；kind 封闭 5 类（quantity-conservation 等）；verdict 四值 `proved|violated|unprovable|skipped` + 封闭 reason/approx/polarity + certificate/witness 侧账；`validateInput`（:72）做封闭键断言后交 `judge`（:768）。
- **quantity-obligations judge 的判定形态是模型态、非表达式态**：claim 面向 Petri 网式 `transitions`/`multipliers`/`places` 守恒、liveness 的 `claim.property ∈ {eventually, always, fair-liveness}`（:485）、multi-entity-atomicity 的状态机序列（:586+）；无「给定事实输入上逐条求值任意表达式」的通用面。超出封闭 claim 形态即 `unprovable(unsupported-claim)`（:387-390）——不抛 schema 错，静默 UNPROVABLE。
- **semantic-core 可复用面**（读头注释确认）：
  - `types.mjs`：`assertClosedKeys`（封闭键断言，:13）、`assertNonEmptyString`、类型系统（int/decimal/string/boolean/date/enum + list/set）。
  - `lexer.mjs/parser.mjs`：受限表达式 → typed AST（`ref`/`un`/`bin` 封闭节点集，:36-83），禁函数调用（E_FORBIDDEN_TOKEN），保留字 `true/false/eval/Function/new`。**AST 无 sum/aggregate/forall 节点**（grep 证实）。
  - `validate.mjs`：`semantic-validation-v1` 封闭报告，constraint kind 封闭 10 类（含 `invariant`、`arithmetic-identity`），产出 canonicalIR + exprHash（经 `ir.mjs`）。
  - `verdict.mjs`：四值 verdict 契约 + BigInt 精确有理数（rat/ratAdd/ratCmp…）+ 独立 witness 重放；引擎封闭 6 类 `enum|sat|datalog|arith|interval|fsm`；`semantic-verdict-v1` 封闭报告。`engines/arith.mjs` = 字面量派生有界格 + 精确求值，永不输出 proved（诚实边界）。
- **MC-09 机械派生 + 证据账模式**（`tools/mc09-obligation-derive.mjs`）：从 erp pinned commit 模板机械派生 obligation-input-v1 + 证据侧账（file:line + observed-HEAD + pin/live hash）；只读 erp、`--out` 拒绝 analyzed/、runId=内容哈希。
- **fsm-lib 轨迹事实接口形状**（实测头注释）：`runtime-trace-v1` 封闭键 `{schema, xdefPath, modelPath, snapshots, steps}`，steps 条目 `{state, event, expectedKind, transitionId?, guardEvalResult?}`（`runtime-differential.mjs:36-42`，设计权威 `docs/design/fsm-proof-toolchain.md` runtime-trace-v1 节）；`runtime-trace-manifest.mjs` 读 `wi23-trace-manifest-v1`（TRACE_MANIFEST_KEYS 含 stepTraces/corpusDir/sha256 等，纯只读）。
- **缺口**：需求层「规约描述」（不可运行、供推理）没有封闭 schema——step 序列契约（requires/ensures/next）、配置门控判断、纯守恒断言三形态无处声明；不可判定形态也没有 schema 层硬拒绝（quantity-obligations 是静默 UNPROVABLE 而非拒绝）。

## Decisions（实读基座后钉死）

- **D1 判定器选型：复用 semantic-core（types/parser/validate/verdict），不复用 quantity-obligations judge。** 理由：①spec-input-v1 的判定是「表达式 + 给定事实输入 → 逐条求值」，semantic-core verdict 的表达式 AST + arith/enum 引擎 + BigInt 精确有理数正是该形态；quantity-obligations judge 是 Petri 网模型态判定器（transitions/multipliers 守恒归纳），claim 形态封闭 5 类，不匹配。②复用面具体到：`types.mjs.assertClosedKeys`（封闭键纪律，沿 obligation-input-v1 先例）、`parser.mjs.parseExpression`（typed AST，禁函数调用）、`verdict.mjs` 的 rat* 精确算术 + 四值 verdict 契约形态（witness 重放按 spec-verdict-v1 结构自实现，不直接复用 semantic-core replayWitness）
- **D2 Σ 聚合以「聚合事实预投影」承载，不新增 AST 节点**（沿分析 §3 结论「AST 无 join/group/rowwise-compare node」与 §4.1(b) 路线）：spec 条目声明 `aggregates`（命名字段 → 对输入事实数组的确定性求和投影，BigInt 精确有理数），表达式经 `ref` 引用聚合名参与比较。**事实形状声明**：INPUT_KEYS 增封闭键 `factsShape`（`{field: type}` 映射，type 封闭集 `{bigint, string, boolean}`）——aggregates 引用的字段必须声明于 factsShape，校验期查声明形状（E_AGG_NON_PROJECTABLE：非数值类型或字段未声明）；judge 输入期查实际 facts 字段存在且类型匹配声明（E_FACT_SHAPE_MISMATCH）。两处拒绝边界以此为准。
- **D3 schema：`spec-input-v1`，封闭键，沿 obligation-input-v1 先例。** 三种描述形态，条目级封闭键 + `kind` 封闭集：①`step`：`{id, kind:'step', requires[], ensures[], next[], source}`——requires/ensures 条目为判别式双形态：字符串若以 `judgment:` 前缀开头 → judgment id 引用（校验引用存在）；否则整串视为表达式（经 parseExpression 解析，禁函数调用）。两形态均逐条独立判定，next 为后继 step id（序列契约，拓扑校验无环、引用存在）；②`judgment`：`{id, kind:'judgment', subject, invariant(expr), gate?, source}`——gate 配置门控分支 `{on(expr), then:[judgment 引用], else:[judgment 引用]}`（谓词+策略分支，两支均须可判定）；③`invariant`：`{id, kind:'invariant', subject, assert(expr), aggregates?, source}`。每条目 `source` 为 SourceRef 侧账 `{file, line}` 锚 `docs/requirements/` 条目（沿 mc09 证据账模式：file 必须存在、line 为正整数、file 路径必须以 `docs/requirements/` 开头）。表达式语言 = semantic-core 受限判定子集（比较/算术/布尔组合/状态谓词 ref），禁函数调用（parser 已禁）。
- **D4 judge：`spec-verdict-v1`，verdict 三值 `SATISFIED|VIOLATED|UNPROVABLE`（大小写钉死，区别于 semantic-core 小写四值；skipped 不进规约面——规约条目必须可判定，否则 P1 校验拒绝，故无 skipped）。** 每条规约对给定事实输入机械判定：表达式在事实环境上精确求值（BigInt 有理数）→ 真即 SATISFIED、存在反例事实即 VIOLATED（附 witness 事实）、表达式/聚合超封闭子集在 schema 校验层即拒绝（E_UNSUPPORTED_*，诚实边界：不可判定 = 不入库，而非判 UNPROVABLE；UNPROVABLE 仅保留给 gate 两支中事实不可达分支等运行期不可证形态）。输出报告沿 obligation-verdict-v1 报告骨架：`{schema, runId, specs, summary}` 封闭键 + 逐条 `{id, kind, verdict, reason, witness}`。
- **D5 与 trace 对账接口预留（WI10 对接点）**：judge 输入增加 `traceFacts` 侧信道字段（封闭键 `{source, steps, aggregates}`），`source` 封闭集现仅 `synthetic`（P3 mini-test 用）；`steps` 条目形状与 `runtime-trace-v1` 的 steps 一致（`{state, event, expectedKind, transitionId?, guardEvalResult?}`），投影规则：stepTrace → 事实环境（状态谓词取 state/event/guardEvalResult）。WI9 交付投影适配纯函数 `projectTraceFacts()`（输入 runtime-trace-v1 steps 数组 → 事实环境），并在头注释登记：真实 `wi23-trace-manifest-v1`（`tools/fsm-lib/runtime-trace-manifest.mjs` 只读 reader）的接入是 WI10 的对接点——WI10 用该 reader 取 stepTraces 后调本投影函数，不新增解析实现。
- **D6 放置：新工具 `tools/spec-obligations.mjs` 单文件（schema+校验+judge+trace 投影），不改动 quantity-obligations.mjs 与 semantic-core 现有文件**（semantic-core 是已收口试点规模资产，本计划只 import 不修改）；fixture/样例入 `tools/data/spec/`。

## Goals

- `spec-input-v1` 封闭 schema + 校验器：三种描述形态（step/judgment/invariant）、SourceRef 锚 docs/requirements、聚合事实声明；不可判定形态（超封闭表达式子集、不可投影聚合、gate 支不可判定、step 拓扑环/悬空引用）在**校验层硬拒绝**（封闭 E_* 错误码 + exit 2）。
- `spec-verdict-v1` judge：每条已入库规约对给定事实输入机械判定 SATISFIED/VIOLATED/UNPROVABLE，附 witness；BigInt 精确算术，无浮点。
- trace 对账接口预留：`projectTraceFacts()` 纯函数 + traceFacts 侧信道，形状兼容 runtime-trace-v1 steps；真实 manifest 接线归 WI10（只写对接点，不接数据）。
- finance 借贷平衡样例规约端到端 mini-test（合成数据）：1 条 invariant 规约（Σdebit==Σcredit 经聚合事实投影）+ SATISFIED/VIOLATED 双向样本。
- 全部判定面 + schema 正反样本有 fixture 测试（`tools/tests/spec-obligations.test.mjs`）。

## Non-Goals

- 不做静态求解器、不做符号化/线性算术证明（分析 §4.2 R1 属平台面 M5，本计划不碰）；judge 只对给定事实输入求值。
- 不改 erp 仓库任何文件、不接真实 trace 数据（真实 trace 差分对账是 WI10；mc09 派生器模式本计划不重跑）。
- 不修改 `tools/quantity-obligations.mjs`、`tools/semantic-core/**`、`tools/fsm-lib/**` 现有文件（只 import）。
- 不产出 production check-report-v1 / analyzed/ 面；本工具是独立研究判定面，CLI exit 语义自成封闭（沿 quantity-obligations 头注释先例）。
- 不做 step 形态的运行时编排执行——step 是**描述**（供推理），本计划不实现任何执行引擎。

## Task Route

- Type: `implementation-only change`（kms 侧新工具 + 测试 + 合成 fixture；无 erp 面、无 owner doc 基线变更）
- Owner Docs: `docs/analysis/2026-12-29-dsl-core-logic-formal-check-analysis.md` §2/§4.4（形态权威）；`docs/roadmaps/erp-compliance-and-spec-reasoning-roadmap.md` M3-WI9/WI10；`docs/design/fsm-proof-toolchain.md` runtime-trace-v1 节（轨迹事实形状）；`docs/age-guides/plan-authoring-and-execution.md`（格式权威）。
- Skill Selection Basis: 纯判定工具实现，无可复用技能匹配。Skill: none。

## Infrastructure And Config Prereqs

- No infra prereqs beyond existing baseline：Node >= 18、零外部依赖（semantic-core/fsm-lib 同仓 import）。
- 无数据迁移；fixture 为 `tools/data/spec/` 下合成 JSON。

## Phase 1 — spec-input-v1 schema 定义 + 校验器（不可判定形态硬拒绝）

Targets: `tools/spec-obligations.mjs`（schema 常量 + validateSpecInput）、`tools/tests/spec-obligations.test.mjs`。

- [x] Add schema 常量封闭集：`SPEC_INPUT_SCHEMA='spec-input-v1'`、INPUT_KEYS=`{schema, specs, factsShape, traceFacts?}`、三 kind 条目键集（Decisions D3 逐字）、gate 子键集 `{on, then, else}`、source 子键集 `{file, line}`、聚合子键集；封闭 `SPEC_ERROR_CODES` 集（E_SCHEMA/E_DUP_ID/E_UNSUPPORTED_EXPR/E_AGG_NON_PROJECTABLE/E_GATE_UNDECIDABLE/E_STEP_CYCLE/E_STEP_DANGLING/E_SOURCEREF_INVALID 等，增删须经测试双向覆盖） Skill: none
- [x] Add 校验器 `validateSpecInput(raw)`：封闭键断言（复用 `semantic-core/types.mjs.assertClosedKeys`）、id 唯一、kind 封闭集、表达式经 `parseExpression` 解析（禁函数调用，失败即 E_UNSUPPORTED_EXPR 拒绝——schema 层拒绝，非静默 UNPROVABLE）、聚合声明可投影性检查（引用字段存在于 factsShape 声明且类型为 bigint，否则 E_AGG_NON_PROJECTABLE）、gate 两支引用存在且各自可判定、step requires/ensures 引用解析 + next 拓扑无环/无悬空、source 锚 `docs/requirements/` 存在性（file 存在于仓库 + line 正整数） Skill: none
- [x] Add fixture 双向样本点名：`judgment:` 前缀命中引用正样本 1 + 前缀悬空引用反样本 1（E_STEP_DANGLING/E_REF_INVALID 口径） Skill: none
- [x] Add 不可判定形态拒绝清单落工具头注释「诚实边界」节：循环累积、join/group/rowwise 双源对齐、函数调用、非数值聚合——均 E_* 校验拒绝不入库（分析 §3/§4.1(b) 路线照录） Skill: none
- [x] Proof schema 正反样本 fixture：三形态各 ≥1 正样本通过；封闭键多余键、重复 id、非法表达式（函数调用）、不可投影聚合、gate 悬空引用、step 环、SourceRef 指向不存在文件各 ≥1 反样本以对应 E_* 码拒绝（spec-schema-tests：`node --test tools/tests/spec-obligations.test.mjs`）

Exit Criteria:

- [x] 校验器行为落地：所有正样本通过、所有反样本以封闭 E_* 码拒绝（非 throw 裸错误、非静默放行）
- [x] 头注释诚实边界节写明：spec-input-v1 是需求层描述 schema（不可运行、供推理）、判定子集边界、不可判定拒绝清单
- [x] No owner-doc update required（schema 契约以工具头注释 + 本计划为权威；docs/design 不承载执行中资产）
- [x] `docs/logs/`：本 Phase 无需日志（无用户裁定/重大决策分叉，D1-D6 已在计划记录）

## Phase 2 — spec-verdict-v1 judge 实现

Targets: `tools/spec-obligations.mjs`（judgeSpec）、`tools/tests/spec-obligations.test.mjs`。

- [x] Add `judgeSpec(validatedInput, facts)`：事实环境构造（facts 字面量 + aggregates 投影求和，BigInt 精确有理数复用 `semantic-core/verdict.mjs` rat*）；逐条求值——表达式真即 SATISFIED；存在最小反例事实赋值即 VIOLATED（witness = 反例事实环境）；事实不可达 gate 分支等运行期不可证形态 UNPROVABLE（封闭 reason 集） Skill: none
- [x] Add judgment 形态门控判定：gate.on 在事实环境求值选支，选中支递归判定；invariant 引用（requires/ensures 指向 judgment id）解析后同法判定；step 形态判定 = requires 全 SATISFIED ∧ ensures 全 SATISFIED（对给定事实），next 不参与判定（序列拓扑已在校验层保证） Skill: none
- [x] Add 输出报告 `spec-verdict-v1`：`{schema, runId, specs, summary}` 封闭键 + 逐条 `{id, kind, verdict, reason, witness}` 封闭键 + summary 计数封闭键；确定性排序、runId=内容哈希（沿 mc09 模式，无时间戳） Skill: none
- [x] Proof judge 单测：SATISFIED/VIOLATED/UNPROVABLE 三值各 ≥2 样本（覆盖 invariant 直接断言与 judgment gate 分支两路）；VIOLATED 必带 witness 事实；聚合投影样本（Σ 与比较组合）≥1；十进制金额精确性样本（0.1 类字面量经 BigInt 有理数无浮点误差）≥1（spec-judge-tests）

Exit Criteria:

- [x] judge 行为落地：三值判定正确、witness 可独立重放（重放函数对 witness 事实复算得同 verdict）
- [x] 报告封闭键 + 确定性（同输入两次运行输出逐字节一致）
- [x] No owner-doc update required
- [x] `docs/logs/`：No log entry required

## Phase 3 — trace 接口预留 + finance 借贷平衡端到端 mini-test

Targets: `tools/spec-obligations.mjs`（projectTraceFacts + traceFacts 侧信道）、`tools/data/spec/`（finance fixture）、`tools/tests/spec-obligations.test.mjs`。

- [x] Add `projectTraceFacts(steps)` 纯函数：输入 runtime-trace-v1 形状 steps 数组（`{state, event, expectedKind, transitionId?, guardEvalResult?}`，键校验复用封闭集）→ 事实环境（状态谓词字段 + 步计数聚合）；头注释登记 WI10 对接点（Decisions D5 逐字：`tools/fsm-lib/runtime-trace-manifest.mjs` 只读 reader 取 stepTraces 后调本函数） Skill: none
- [x] Add traceFacts 侧信道接线：judge 输入 `traceFacts={source:'synthetic', steps, aggregates?}` → 投影后并入事实环境；`source` 封闭集现仅 `synthetic`，其余值校验拒绝 Skill: none
- [x] Add finance 借贷平衡样例规约 fixture（`tools/data/spec/finance-loan-balance.json`，合成数据）：1 条 invariant 规约 `Σdebit == Σcredit`（经聚合事实投影）+ source 锚真实 `docs/requirements/` 存在条目 + 合成凭证事实（SATISFIED 样本）与失衡事实（VIOLATED 样本） Skill: none
- [x] Proof 端到端 mini-test：finance 规约经 validateSpecInput → judgeSpec 全链路，SATISFIED/VIOLATED 双向命中且 witness 落账（spec-finance-mini，与 spec-judge-tests 同命令）；测试内显式注释「合成数据，真实 trace 对账归 WI10」（spec-finance-mini）

Exit Criteria:

- [x] projectTraceFacts 对 runtime-trace-v1 形状 steps 投影正确（含 expectedKind 六类封闭值、guardEvalResult 布尔样本），非 trace 形状以 E_* 拒绝
- [x] finance mini-test 双向通过；未读取任何真实 trace 数据、未触碰 wi23-trace-manifest 实际文件
- [x] No owner-doc update required
- [x] `docs/logs/`：No log entry required

## Phase 4 — 文档 + 收口

Targets: `tools/spec-obligations.mjs`（头注释终稿）、`tools/package.json` 或 npm scripts（如需 test 入口键）、本计划。

- [x] Add npm test 入口键（如 `test:spec`，沿 `test:erp-rules` 先例注册三测试键对应命令） Skill: none
- [x] Fix 工具头注释终稿：CLI 用法、exit 语义封闭（沿 quantity-obligations 先例）、诚实边界节（WI9 不碰 erp、不接真实 trace 数据——WI10；不做静态求解器——M5）与 WI10 对接点登记 Skill: none
- [x] Proof 全量测试重跑：`node --test tools/tests/spec-obligations.test.mjs` 全绿；verify 三键 pass 行落 `## Verification`（spec-schema-tests/spec-judge-tests/spec-finance-mini）
- [x] Proof `node tools/plan-status.mjs --check <本计划>` 干净（收口前置）

Exit Criteria:

- [x] 三 verify 键各有 `pass <key> <runId> exit=0` 行
- [x] 头注释诚实边界与实际实现一致（无宣称未做之事）
- [x] `docs/logs/`：收口日志一条（含记录-note 评估结论：bug note 与 lesson 是否 warranted，无则记「评估为不需要」）
- [x] roadmap M3-WI9 勾选由 coordinator 执行（本计划不代勾；延后至收口阶段，本执行不触碰 roadmap/台账）

## Execution

- Executor: exec-wi9-spec
- Executed: 2026-12-29，exec-wi9-spec 独立会话执行 Phase 1-4 全部条目；交付 `tools/spec-obligations.mjs`（schema+校验器+judge+projectTraceFacts+CLI，exit 2=usage/schema 校验失败/facts 形状不符，exit 0=判定完成含 VIOLATED/UNPROVABLE）+ `tools/tests/spec-obligations.test.mjs`（25 用例全绿，schema 正反样本双向覆盖）+ `tools/data/spec/finance-loan-balance.json`（合成 fixture）+ `package.json` `test:spec` 键。未修改 semantic-core/quantity-obligations/fsm-lib/erp 任何现有文件；真实 trace 未接（D5，source 仅 synthetic）。docs/logs 收口日志一条已落。

## Draft Review Record
- dispatch review #review-20261229-wi9-spec-schema-1-e8f6a431 to review-4
- dispatch review #review-20261229-wi9-spec-schema-2-52be9d18 to review-4
- dispatch review #review-20261229-wi9-spec-schema-3-c91f7e02 to review-4
- 2026-12-29：review-4 实测审阅 verdict: rejected（基座事实核验全部属实，但 D2/D3 存在 schema 层空洞，执行者无法按计划直接开工）。基座核验通过项：D1 选型区分属实（quantity-obligations judge 为 Petri 网模型态，claim.property ∈ {eventually,always,fair-liveness} 于 :485，超封闭 claim 静默 unprovable(unsupported-claim) 于 :387-393；semantic-core parser 确无 sum/aggregate/forall 节点、禁函数调用 E_FORBIDDEN_TOKEN；verdict.mjs rat* BigInt 精确有理数 + 四值 verdict 属实）；D5 steps 形状实测一致（runtime-differential.mjs:43 STEP_ENTRY_KEYS 五键，transitionId/guardEvalResult 可缺省且后者必须布尔 :374-386；runtime-trace-manifest.mjs 确为只读 reader）；WI9/WI10 roadmap 分工与 Non-Goals 一致。**阻塞清单（修订后需复审）**：
  1. D3/D2：`spec-input-v1` INPUT_KEYS=`{schema, specs, traceFacts?}` 无**事实形状声明节**，而 Phase 1 要求校验层做「聚合引用字段存在于事实形状声明」的 E_AGG_NON_PROJECTABLE 硬拒绝——校验器拿不到事实形状，该检查无输入面、不可实现。须钉死：或在 INPUT_KEYS 增加 facts 形状声明键（含每字段类型，闭合键），或把字段类型并入 aggregates 条目声明，并同步改写 D2/D3/Phase 1 措辞（校验期查声明形状 vs judge 输入期查实际事实，两处拒绝边界须一致）。
  2. D3：requires/ensures「表达式字符串或 judgment id 引用」两种形态未给判别规则（如 `judgment:<id>` 前缀、`{judgment:id}` 对象包装或独立键），封闭键纪律下执行者须自行发明解析规则。须在 D3 逐字钉死判别语法，并补对应正反 fixture 样本。
  3. （minor，随修）D1②「复用 witness 重放」措辞过强：verdict.mjs `replayWitness`（:368）绑定 semantic-verdict 结构（engine/constraintId/exprHash/model/trace），spec-verdict-v1 的 witness 事实环境重放只能自实现；应改为「复用 rat* 精确算术 + 四值 verdict 契约形态，witness 重放自实现（Phase 2 已如此写）」。gate 两支判定语义（on 求值选支、仅判选中支、两支校验期均须可判定、UNPROVABLE 留给运行期不可达支）自洽，无需改。
- 2026-12-29：review-4 第 2 轮复审 verdict: rejected（仍有两处修订未同步落地；维持 draft，修订后第三轮复审）。已确认修好：D2 factsShape 事实形状声明 + 校验期/judge 输入期两处拒绝边界措辞一致 ✓；D3 requires/ensures `judgment:` 前缀判别语法逐字钉死 ✓。**残余阻塞**：
  1. **Phase 1 与 D2 矛盾（blocking）**：D2 已写 INPUT_KEYS 增封闭键 `factsShape`，但 Phase 1 首任务（schema 常量封闭集行）仍写 `INPUT_KEYS={schema, specs, traceFacts?}`——按 Phase 1 逐字实现会把 factsShape 当多余键 E_SCHEMA 拒绝，D2 无法成立。须同步 Phase 1 行为 `INPUT_KEYS={schema, specs, factsShape, traceFacts?}`。
  2. **D1② 未按宣称修订（blocking-措辞）**：iteration 2 声称 D1 witness 措辞已改为「复用 rat* 与四值契约形态，重放按 spec-verdict-v1 自实现」，但 D1② 原文仍为「`verdict.mjs` 的 rat* 精确算术 + 四值 verdict + witness 重放」未动——宣称与 diff 不符。须实际落地该措辞修订。
  3. （minor）iteration-1 阻塞 2 曾要求为 `judgment:` 前缀判别补正反 fixture 样本，Phase 1 Proof 行的样本清单未显式列出（悬空 judgment 引用反样本可覆盖，但建议在样本清单点名「judgment: 前缀悬空引用」与「judgment: 前缀命中引用」正反各 1）。
- 2026-12-29：iteration 3，共识 pass #review-20261229-wi9-spec-schema-3-c91f7e02

## Verification

- pass spec-schema-tests 2026-12-29-wi9-spec-schema exit=0
- pass spec-judge-tests 2026-12-29-wi9-spec-judge exit=0
- pass spec-finance-mini 2026-12-29-wi9-spec-finance exit=0

命令：`node --test tools/tests/spec-obligations.test.mjs`（三键各跑一次，均 exit=0；同 `npm run test:spec`）。

## Closure

## Deferred But Adjudicated

### 真实 trace 差分对账

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI10 的 deps:WI9 主任务面；本计划只交付 `projectTraceFacts()` 接口与对接点登记（Decisions D5），不接 `wi23-trace-manifest-v1` 真实数据。
- Successor Required: `yes`（WI10 finance 试点闭环，roadmap 已登记）
