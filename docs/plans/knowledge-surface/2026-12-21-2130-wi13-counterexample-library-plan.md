---
status: active
mission: knowledge-surface
work-item: M4-WI13
verify: [test, doc-hygiene]
---

# 2026-12-21-2130-wi13-counterexample-library-plan M4-WI13 反例库：每个声称 exact 的性质都有恰好违反它并 FAIL 的模型，否则降为 unprovable

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M4-WI13（deps: WI2, WI4）
> Related: `docs/design/knowledge-surface-epistemics.md` §2.1（proved 第 4 条：反例可以被构造或回放）、§3（降级只由 owner doc 修订）、`docs/design/fsm-proof-toolchain.md` §6–§8

## Current Baseline

- 规范（WI1，owner doc §2.1）：`proved` 的第 4 条准入是「反例可以被构造或回放」。§3：类别变化只能由 owner doc 显式修订；WI11 已定「非规范候选 + pending-review judgment」的留证形态。
- 真实 fsm 控制报告（实测 ErpAstMaintenanceStateMachine：8 条 v1 checks，**全部 approx=exact**；P1 在该模型为 exact PASS，P3 为 FAIL，P5 为 NOT-APPLICABLE 落在 facts 而非 checks）：`C0 initial 指向已声明状态`、`C0b 迁移目标指向已声明状态`、`C0s stateValueType 已声明`、`P0 迁移 id 全局唯一`、`P1 可达性`、`P2 无死锁`、`P3 终态封闭`、`P4 无困局（可终结）`；`P5 确定性（守卫遮蔽）` 在无同事件守卫组时是 NA。带守卫图时 P1 FAIL 的 approx 可为 over。
- `tools/fsm-check.mjs` 导出 `verifyModel(data, modelName, opts)`，接受纯 JS 模型对象（不经 XML/xdef）；`tools/graph-proofs.mjs` 产出上述 check。`tools/tests/fsm-check-report.test.mjs` 已展示最小 `data` 形状。
- 缺口：没有反例库，也没有「声称 exact 但造不出反例 → 降为 unprovable」的机制。
- 工作区：main checkout，HEAD `4a133d2`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/counterexample-library.mjs`：登记每个性质的**恰好违反**模型，自检时机械证明目标 check FAIL，并支持对任意 v1 报告做「exact 声称 → 反例覆盖」审计。
- 覆盖控制层全部性质：C0、C0b、C0s、P0–P5。
- 审计对造不出反例的 exact 性质输出 present 的 `counterexample-missing` 事实与 pending-review judgment（非规范候选，不自动改类）；只有登记在 `UNPROVABLE_PROPERTIES` 的性质才输出 `state: unprovable`。报告保持合法。
- CLI `tools/counterexample-audit.mjs`：`--verify-library` 自检、`--report <v1.json> --out <path>` 审计。
- 在真实 fsm 报告上留证。

## Non-Goals

- 不自动改任何工具的类别或 verdict；降级仍是 owner doc 的显式修订。
- 不建 extended E1–E5 的反例（登记为 successor；若 exact 声称出现，审计会如实标 missing 并进入 pending review，不自动降级）。
- 不做全链路演练（WI14）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §2.1、`docs/design/fsm-proof-toolchain.md` §6–§8
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM。
- 输入只读；产物写 `_tmp/wi13/`（gitignored）。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test` → `node --test tools/tests/counterexample-library.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 反例库内核与自检

Targets: `tools/counterexample-library.mjs`、`tools/tests/counterexample-library.test.mjs`
Skill: none

- [x] Add：`tools/counterexample-library.mjs` 导出：
  - `propertyKey(checkId)`：取首个空白前的 token（`P1`、`C0b`、`E1` …）；无 token 抛错。
  - `defineCounterexample({ property, model, expect })`：`model` 是 `verifyModel` 可接受的纯对象，`expect = { checkId, verdict: 'FAIL' }`；校验 `propertyKey(expect.checkId) === property`。
  - `verifyCounterexample(entry)`：跑 `verifyModel(entry.model, '<counterexample>')`，断言目标 check 存在、`verdict === 'FAIL'`、`approx === 'exact'` 且 `epistemic !== 'measured'`（即 proved exact）；不是 exact 的 FAIL（over/under 的 candidate-counterexample）不构成反例，直接抛错。返回 `{target, targetVerdict, targetApprox, otherFailures: [除目标外 FAIL 的 check]}`。
  - `verifyLibrary(library)`：逐条验证；任一条不产生目标 FAIL 即抛错并列出条目；返回 `{entries, properties}`。
  - `LIBRARY`：本 WI 登记的全部条目数组。
- [x] Decision：「恰好违反」定义为：目标 check 为 FAIL，且同一模型上没有其它 check 为 FAIL（`otherFailures` 必须为空）。备选是只要求目标 FAIL（被否：一个模型可以同时违反多条，无法证明反例指向该性质）。
- [x] Proof：单测：`propertyKey` 各形式；`defineCounterexample` 拒绝 property 与 checkId 不匹配、缺 model、expect 非 FAIL；`verifyCounterexample` 对好条目返回空 `otherFailures`；对伪造条目（model 不违反目标）抛错；`verifyLibrary` 汇总条目数与性质数。
- [x] Proof：`node --test tools/tests/counterexample-library.test.mjs` 全绿。

Exit Criteria:

- [x] 条目格式封闭、自检机械证明目标 FAIL 且无其它 FAIL。
- [x] 坏条目被拒绝，不被当成反例。
- [x] 单测 exit=0。

## Phase 2 — 控制层全部性质的反例

Targets: `tools/counterexample-library.mjs`、`tools/tests/counterexample-library.test.mjs`
Skill: none

- [x] Add：`LIBRARY` 覆盖 `C0`、`C0b`、`C0s`、`P0`、`P1`、`P2`、`P3`、`P4`、`P5` 各至少一条：
  - C0：`initial` 指向未声明状态。
  - C0b：迁移 target 指向未声明状态。
  - C0s：缺 `stateValueType`。
  - P0：两个 transition 使用同一 id。
  - P1：存在不可达状态（无守卫边，保证 exact）。
  - P2：非终态无出边（死锁）。
  - P3：终态仍有出边（leaking）。
  - P4：无终态可达的循环（困局）。
  - P5：同一状态、同一事件的两条迁移都**无守卫**（control 层 P5 只在同 `(state,event)` 组零守卫边时 FAIL；两条守卫同时为真实测仍是 PASS）。
- [x] Proof：逐条断言目标 FAIL 且 `otherFailures` 为空；断言 `verifyLibrary(LIBRARY)` 通过且 `properties` 含全部 9 个键。
- [x] Proof：`node --test tools/tests/counterexample-library.test.mjs` 全绿。

Exit Criteria:

- [x] 控制层 9 个性质每个都有恰好违反它的模型。
- [x] 库自检全绿；没有重复 property（一性质一条；重复由 `defineCounterexample`/`verifyLibrary` 在 Phase 1 即抛错）。
- [x] 单测 exit=0。

## Phase 3 — 审计、CLI、真实留证、文档与收尾

Targets: `tools/counterexample-library.mjs`、`tools/tests/counterexample-library.test.mjs`、`tools/counterexample-audit.mjs`、`docs/design/knowledge-surface-epistemics.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`export const UNPROVABLE_PROPERTIES = {}`（`{property: reason}`，本 WI 为空）与 `auditReport(report, { library = LIBRARY, unprovableProperties = UNPROVABLE_PROPERTIES } = {})`（实现在本模块，CLI 只是薄包装）：
  - `NON_PROPERTY_KEYS = new Set(['load-failure'])`：不属于性质族的 check id 记入 `ignored`（reason `non-property`），不产生 missing 或降级。
  - 对每条 `approx === 'exact'` 的 proved check：`key = propertyKey(id)`。
    - 库中有 `property === key` 的条目 → `covered: {subject, checkId, property}`。
    - 没有条目 → `missing: {subject, checkId, property}`，并追加 fact：`kind: 'counterexample-missing'`、`subject`、`value: {checkId, property, adjudication: 'pending-review'}`、`state: 'present'`（这是“未覆盖”的事实，**不是**已裁决的 unprovable）、`provenance: 'counterexample-audit'`、`derivedFrom: ['check:<subject>#<checkId>']`；并追加 judgment：`question: 'Should property "<key>" get a counterexample or be downgraded?'`、`verdict: 'pending-review'`、`actor: 'ai:counterexample-auditor'`、`rationale`（以 `audit (non-normative):` 开头，含 owner-doc 指针）、`inputs: [<missing fact id>]`、`observedAt`。
    - 只有 `unprovableProperties`（可注入，默认空的 `{property: reason}` 注册表）中的性质才用 `makeFact` 输出完整 fact：`kind: 'counterexample-unprovable'`、`subject`、`value: {checkId, property, reason}`、`state: 'unprovable'`、`reason: <registered reason>`、`provenance: 'counterexample-audit'`、`derivedFrom: ['check:<subject>#<checkId>']`；`adjudicated` 元素为 `{subject, checkId, property, reason, factId}`。
  - 非 exact check 记入 `ignored`（reason `non-exact`），不改动。
  - 被审 check **保留在 checks 通道**（审计非规范，不移动条目；是否改类是 owner doc 的动作，WI11 先例）。
  - 保留输入报告的既有 facts/signals/judgments（追加而非替换），`domain` 沿用输入报告。
  - 返回 `{covered: [], missing: [], ignored: [], adjudicated: [], counts: {covered, missing, ignored, adjudicated}, properties: [<升序 key>], report}`（列表元素形状：covered/missing `{subject, checkId, property}`、ignored `{subject, checkId, reason}`、adjudicated 见上）；report 经 `buildKnowledgeReport` 派生 summary，并由 CLI 用 `serializeReport` 写出。
- [x] Add：`tools/counterexample-audit.mjs`（薄包装；`auditReport` 在 `counterexample-library.mjs`）：`--verify-library`（自检并打印 `{entries, properties}`）、`--report <v1.json> --out <path> --observed-at <iso>`（审计并写报告；`--observed-at` 对审计动作必填，因为 judgment 的 `observedAt` 来自输入而非时钟）、`--help`；恰好一个动作否则 exit 2；非法输入 exit 1（stderr `[counterexample-audit] <message>`）；成功 exit 0。stdout envelope 键稳定：`{schema:'counterexample-audit-v1', action, counts?, properties?, out?}`。
- [x] Proof：单测：真实控制报告（按 ErpAstMaintenance 的 8 条 exact）审计 → `counts.covered === 8`、`counts.missing === 0`、`counts.ignored === 0`；人工注入一条 exact 未知性质（如 `E9 ...`）→ missing fact + pending-review judgment，报告合法；over 的 P1 → `ignored(non-exact)`；`load-failure` → `ignored(non-property)`；`UNPROVABLE_PROPERTIES` 注册一条 → `adjudicated` 且 fact state unprovable。
- [x] Proof：真实留证（`_tmp/wi13/`）：
  - `mkdir -p _tmp/wi13`
  - `node tools/fsm-check.mjs --report _tmp/wi13/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（erp 只读；exit 1 属预期）
  - `node tools/counterexample-audit.mjs --verify-library`
  - `node tools/counterexample-audit.mjs --report _tmp/wi13/fsm.json --out _tmp/wi13/audited.json --observed-at 2026-12-21T13:30:00Z`
  - 校验 `audited.json` 通过 `validateKnowledgeReport`；记录 covered/missing/ignored 实际数字；两次运行 `cmp` 字节一致。
- [x] Add：`docs/design/knowledge-surface-epistemics.md` §2.1 第 4 条后一句实现指针（`tools/counterexample-library.mjs` / `counterexample-audit.mjs`），规则仍只在 §2.1/§3。
- [x] Proof：`test` 与 `doc-hygiene` 绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 审计对每个 exact 声称给出 covered/missing，missing 有 fact + pending-review judgment。
- [x] 报告合法、可重跑、字节一致；真实数字有记录。
- [x] owner doc 只有实现指针；`test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI13 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI13）。

## Execution

- Executor: wi13-executor

## Draft Review Record

- dispatch review #review-wi13-20261221-1-b2d7f4e8 to wi13-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi13-20261221-1-b2d7f4e8
  - P5 反例指向错误的层：`tools/graph-proofs.mjs` 的 control P5 只在同一 `(state,event)` 组有多条边且全部无守卫时 FAIL；两条守卫可同时为真时 `hasGuard` 为真 → PASS。我用 `verifyModel` 实测：两条真值重叠的守卫迁移 `FAILs=[] P5=PASS`，两条同事件无守卫迁移 `FAILs=["P5 确定性（守卫遮蔽）"]`。按现计划 Phase 2 的 P5 条目会被 `verifyLibrary` 拒绝。请把 P5 条目改为同 `(state,event)` 的无守卫双迁移（保留“仅 P5 FAIL”的断言），把“守卫可同时为真”的遮蔽案例移到 extended 层 successor（E1/E3），或删除。
  - 真实报告基线与 Phase 3 期望数字自相矛盾且与实测不符：我执行计划 Phase 3 的同一条 fsm-check 命令（输出改到 /tmp，erp 只读）得到 v1 报告 8 条 check（C0、C0b、C0s、P0、P1、P2、P3、P4）全部 `approx: exact`，其中 P1 是 exact PASS（该模型无守卫边，不是 over），P5 是 fact `NOT-APPLICABLE(no-shadow-candidates)`、S 是 `state: absent` fact，P3 是 FAIL。计划却写“实测 8 条，全部 exact”后列出 9 个（含 P5）并称“P1 该模型为 over”，Phase 3 又写“9 条 exact 中 8 条 covered、P1 若 over 则 ignored、无 missing（若全部覆盖）”。请改成确定值：8 条 exact、covered=8、missing=0、ignored=0（P5/S 不在 checks），并删除 `若…` 条件句（Proof 必须可判定）。
  - `uncovered` 被当成 `unprovable`，对 exact E 性质不诚实：E1/E2/E3/E5 在 `--extended` 报告中都是 exact（evaluator 默认 exact，仅 E4 为 over），`load-failure` 也是 exact proved check；审计仅因库中没有条目就输出 `state: 'unprovable'`、`reason: 'no-counterexample'` 并生成降级 judgment。owner doc §2.1 第 4 条要求“反例可以被构造或回放”，不是“本 WI 没构造”，而计划明确不尝试 E 反例（Non-Goals）又声称“如实降级”，这是无证据的类别断言；`load-failure` 根本不是可用模型违反的性质。请把“库未覆盖”与“已裁决不可证”分开（例如保留 check，输出 `kind: 'counterexample-uncovered'`、`state: 'present'` 的 fact + 请求构造/裁决的 judgment），只有记录了构造失败或 owner doc 显式修订后才写 `unprovable`；对 `load-failure` 等非性质 id 显式 skip 或登记。另请决定 missing 的 exact check 是保留在 `checks`（当前写法；门禁仍会阻塞一个被审计称 unprovable 的条目）还是像 WI11 `drillReport` 那样移入 measured fact，并相应保证 `derivedFrom` 不指向被移除对象。
  - 审计/CLI 契约不足以冷启动，需在计划里钉死：`--observed-at` 在 CLI 是可选，但 judgment 必填且 owner doc 禁止用时钟，缺省时必须明确定义（建议：只要会产生 missing judgment 就必填，否则 exit 1 并给 stderr）；`auditReport` 是保留输入报告的既有 facts/signals/judgments 还是替换（两者我均已用 `makeFact`/`makeJudgment`/`buildKnowledgeReport` 验证为合法 v1），输出 `domain` 取输入还是新工具名；`covered/missing/ignored` 与 `verifyLibrary` 的 `properties` 到底是计数还是逐条列表（Phase 1“条目数/性质数”与 Phase 2“含全部 9 个键”互斥）；写文件必须用 `serializeReport`（§4.3 规范序列化）才能支撑“两次运行字节一致”；`verifyLibrary` 的重复 property 抛错只写在 Phase 2 Exit Criteria，未进 Phase 1 API 规格；`auditReport` 的归属（库还是 CLI 模块）与其单测文件未进 Phase 3 `Targets`，而 `test` 命令只列了两个测试文件。
  - `verifyCounterexample` 只断言目标 verdict=FAIL，不检查 `approx`：P1 在带守卫边时 FAIL 仍是 `approx: over`（candidate-counterexample，§2.1），会被当成 exact 性质的证明。请在 `expect` 中要求 `approx: 'exact'`（或断言 target.approx==='exact'），并加一个带守卫的 P1 负向测试（应被拒绝）。
- dispatch review #review-wi13-20261221-2-6d1b8f35 to wi13-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi13-20261221-2-6d1b8f35
  - Goal 仍写成「造不出反例的 exact 性质输出 `state: unprovable`」，与 Phase 3 的新机制相反：库中无条目现在只产出 `state: present` 的 `counterexample-missing` fact + pending-review judgment，只有 `UNPROVABLE_PROPERTIES`（本 WI 为空）才 unprovable。Non-Goals「审计会如实降级」与 Deferred「标 missing 并降级」同样残留旧语义。请三处统一为「missing → 非规范 pending-review 候选；adjudicated 才 unprovable」。
  - `UNPROVABLE_PROPERTIES` 无法按 Proof 注入：它不是 Phase 1 的导出，`auditReport(report, { library })` 也没有对应选项，而 Phase 3 单测要求「注册一条 → `adjudicated` 且 fact state unprovable」。请导出该注册表或把 `unprovableProperties` 加进 options，并钉死 `adjudicated` 元素与 unprovable fact 的完整字段（kind/value/provenance/derivedFrom）——当前只写了 `state` 与 `reason`，`makeFact` 的必填键不齐。
  - Phase 3 Proof 把列表当数字比较：返回值已定义 `missing`/`ignored` 为数组，Proof 却断言 `missing === 0`、`ignored === 0`（只有 `counts.covered` 用了 counts）。请改为 `counts.missing === 0`、`counts.ignored === 0`，并把「记录 covered/missing/ignored 实际数字」改成 `counts.*`。
  - `auditReport` 归属仍自相矛盾且 Targets 不完整：Phase 3 的 Add 仍写「可放在 `counterexample-library.mjs` 或 CLI 模块」，而 CLI 条目已钉死「`auditReport` 在 `counterexample-library.mjs`」；Phase 3 `Targets` 仍只列 `tools/counterexample-audit.mjs`，未列被修改的 `tools/counterexample-library.mjs` 与 `tools/tests/counterexample-library.test.mjs`（`test` 绑定文件）。请删掉「或 CLI 模块」并把两个路径加入 Phase 3 `Targets`。
- dispatch review #review-wi13-20261221-3-9f2c5a84 to wi13-reviewer
- 2026-12-21：iteration 3，共识 pass #review-wi13-20261221-3-9f2c5a84
  - 核对 owner doc §2.1/§3、fsm-proof-toolchain §6–§8 与 `tools/fsm-check.mjs`/`graph-proofs.mjs`/`knowledge-report.mjs`：missing 只产出 present 的 `counterexample-missing` fact + pending-review judgment；仅注入 `unprovableProperties` 时才 unprovable，且 fact 是完整 `makeFact` 条目、`adjudicated` 形状已钉死。
  - 实测复核：同 `(state,event)` 两条无守卫迁移只 FAIL P5；两条守卫同真仍 P5 PASS（已写入 baseline）；ErpAstMaintenance 的 v1 报告为 8 条 exact checks（P1 exact PASS、P3 FAIL、P5/S 落在 facts），与 Phase 3 的 covered=8 / missing=0 / ignored=0 一致。
  - 契约已钉死：`--observed-at` 对审计动作必填、保留输入 facts/signals/judgments 与 domain、counts 与列表返回形状、`serializeReport` 写出、`auditReport` 在库模块且 Phase 3 Targets 含库与测试文件、`verifyCounterexample` 要求 `approx: exact`。
  - Scope note：extended exact 性质进入 pending review，不自动降级；Non-Goals 的旧「降级」措辞以 Phase 3 为准。

## Verification

- pass test wi13-executor-20261221-1 exit=0 payload=9472025add33b54c15d02af525fe9c69f9419c4eb0bf254af9547119c45f1e16
- pass doc-hygiene wi13-executor-20261221-2 exit=0 payload=9472025add33b54c15d02af525fe9c69f9419c4eb0bf254af9547119c45f1e16
- evidence test: 70 tests / 70 pass（counterexample-library 23 + knowledge-report 47）
- evidence doc-hygiene: references 84 active docs；timeliness 72 docs；garbled 扫描 212 文件 / 5 候选 / 4 likely（既有候选，本计划文件不在其中）
- evidence library: `--verify-library` → `{entries:9, properties:[C0,C0b,C0s,P0,P1,P2,P3,P4,P5]}`
- evidence fsm-check: `--report _tmp/wi13/fsm.json` exit=1（预期：P3 终态封闭 FAIL leaking [POSTED]，门禁阻塞项 1；8 条 check 全部 approx=exact）
- evidence audit: `_tmp/wi13/fsm.json` → `_tmp/wi13/audited.json` counts={covered:8, missing:0, ignored:0, adjudicated:0} properties=[C0,C0b,C0s,P0,P1,P2,P3,P4]
- evidence rerun: 同命令第二次写出后 `cmp _tmp/wi13/audited.first.json _tmp/wi13/audited.json` 字节一致
- evidence validateKnowledgeReport(_tmp/wi13/audited.json) = OK（8 checks / 4 facts / 0 signals / 0 judgments）
- payload 9472025add33b54c15d02af525fe9c69f9419c4eb0bf254af9547119c45f1e16 base=3c6bfdaa057e3c34c5c5d1bea3324d7b96e559d9 paths=["docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-2130-wi13-counterexample-library-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/counterexample-audit.mjs","tools/counterexample-library.mjs","tools/tests/counterexample-library.test.mjs"]

## Closure

- dispatch audit #audit-wi13-20261221-1-c4e8b1f6 to wi13-auditor
- accepted #audit-wi13-20261221-1-c4e8b1f6: M4-WI13 counterexample library (9 control properties) + exact-claim audit (missing → non-normative pending-review; only registered properties → unprovable), CLI, real erp evidence, owner-doc pointer, log entry and roadmap tick all landed; every verify binding re-ran exit 0 payload=9472025add33b54c15d02af525fe9c69f9419c4eb0bf254af9547119c45f1e16 ownership=whole-files
  - re-ran `node --test tools/tests/counterexample-library.test.mjs tools/tests/knowledge-report.test.mjs` → 70 tests / 70 pass (23 + 47), exit=0
  - re-ran doc-hygiene (`check-doc-references && check-doc-timeliness && check-docs-garbled`) → exit=0; references 85 active docs, timeliness 73 docs, garbled 212 files / 5 candidates / 4 likely (heuristic diagnostic, not proof of clean encoding)
  - re-ran `counterexample-audit.mjs --verify-library` → `{entries:9, properties:[C0,C0b,C0s,P0,P1,P2,P3,P4,P5]}`, exit=0
  - independent `verifyModel` spot-checks: LIBRARY P1 (unguarded unreachable) and P3 (leaking final) each produce one exact FAIL and no other FAIL; P5 unguarded same-`(state,event)` pair → exact FAIL, guarded simultaneously-true pair (`x > 0` / `x >= 1`) → P5 PASS; `verifyCounterexample` rejects a P1 `approx=over` FAIL as candidate-counterexample
  - regenerated the erp control report (8 checks, all approx=exact, P3 FAIL leaking [POSTED], P1 exact PASS, P5/S in facts) and audited twice: counts={covered:8, missing:0, ignored:0, adjudicated:0}, domain `fsm-check` and all input channels preserved, `validateKnowledgeReport` OK, `cmp` byte-identical
  - injection re-measured: exact unknown E9 → `counterexample-missing` fact `state: present` + pending-review judgment and no unprovable fact; `UNPROVABLE_PROPERTIES={E9:…}` → complete `counterexample-unprovable` fact (`state: unprovable`, reason, provenance, derivedFrom) + adjudicated entry while the missing fact remains (adjudicated ⊆ missing accepted: registration is a caller-supplied non-normative assertion, so the review candidate is not silently retracted; only owner doc §2.1/§3 can change the category); `load-failure` → ignored(non-property); over P1 → ignored(non-exact)
  - ownership: payload names exactly the 7 declared paths; base 3c6bfda (runtime-ingestion delivery) touches none of them; no unrelated tracked path modified (docs/analysis, docs/reports, docs/bugs, golden fixtures clean); whole-file review: roadmap diff = only M4-WI13 checkbox, owner-doc diff = 2-line implementation pointer, log diff = WI13 entry only
  - re-ran the snapshot after this receipt → payload unchanged (9472025add33b54c15d02af525fe9c69f9419c4eb0bf254af9547119c45f1e16 base=3c6bfdaa057e3c34c5c5d1bea3324d7b96e559d9)
  - `node tools/plan-status.mjs --check <plan>` re-run after this receipt: receipt integrity PASS

## Deferred But Adjudicated

### extended E1–E5 的反例

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 本计划只覆盖控制层 9 个性质；extended 性质若以 exact 声称出现，审计会如实标 missing 并进入 pending review（不是自动降级）；确认无解后由 owner 登记 `UNPROVABLE_PROPERTIES`。
- Successor Required: `yes`
  - Successor: extended 反例集（需要 var/domain 声明）。
  - Reopening event: extended 层以 exact 声称进入门禁或常规报告时。
