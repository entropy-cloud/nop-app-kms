---
status: active
mission: knowledge-surface
work-item: M4-WI11
verify: [test, doc-hygiene]
---

# 2026-12-21-2015-wi11-assumption-ledger-plan M4-WI11 假设账本与降级演练：假定可枚举，被推翻时 proved → measured 并留证

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M4-WI11（deps: WI2, WI5）
> Related: `docs/design/knowledge-surface-epistemics.md` §2.1（假定与降级）、§3（升级/降级只由 owner doc 修订）、§4.2（`assumptions[]` 契约）

## Current Baseline

- 规范（WI1）：`proved` 永远是「在假定 A 下已证」；假定必须被枚举且机器可读（§2.1 第 2 条）。假定被推翻时条目**降级而非删除**：`proved → measured` 并携带原因；重新升级需要新推导。升级/降级只能由 owner doc 显式修订，修订必须留下假定账本记录（§3）。
- 信封（WI3/WI4）已实现：v1 `check` 条目有 `assumptions?[]`（`approx: exact` 时必填，显式 `[]` 表示已枚举且为空），`makeCheck`/`validateKnowledgeReport` 强制；`graph-proofs`/`extendedChecks` 恒提供 `GRAPH_ASSUMPTIONS`/`EXT_ASSUMPTIONS`。
- `judgment` 的身份字段是 `{question, verdict, actor, inputs}`（owner doc §4.3），`inputs` 参与身份；`fact` 身份字段是 `{kind, subject, value, unit, scope, state, derivedFrom}`。
- 自由度账本（WI5）已把 `fsm-check` 的 `/checks/*/assumptions` 声明为 `fixed`；归类审计（WI2）已登记类别。**没有任何机制**把一条 proved 的全部假定汇总成账本，也没有「假定被推翻 → 降级」的可执行演练。
- 真实 v1 报告：`_tmp/wi4/reports/`（107 个模型）与可重放的 fsm-check `--report`；erp xdef `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`、模型 `state-machines/generated/*.fsm.xml`。
- 工作区：main checkout，HEAD `a44f2bb`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/assumption-ledger.mjs`：把任意 v1 报告的 proved 假定汇总成可枚举账本（假定 → 依赖条目，含显式 `[]` 的已枚举空假定），并实现「假定被推翻」的降级演练：受影响的 check 以 `measured` 事实保留（不删除），附 judgment 记录推翻证据与 owner-doc 修订指针。
- 不变式：每次演练 `演练前 checks 数 = 演练后 checks 数 + 本次新增 downgraded facts`；未受影响条目逐字节不变；对已演练报告重跑同一 refutation → 报告字节不变（幂等）；报告始终通过 `validateKnowledgeReport`。
- 新增 CLI `tools/assumption-drill.mjs`：`--ledger` 枚举、`--refute` 演练、`--out` 写出；固定退出码与 envelope。
- 在真实 fsm 报告上完成一次演练并留证。

## Non-Goals

- 不改任何现有工具的输出、退出码或判定；不把降级结果接回 fsm-check 的门禁（那是 owner 的显式修订动作，不是本演练器）。
- 不自动编辑 owner doc；演练要求并校验 owner-doc 指针可解析（文件 + 小节存在），语义修订由 owner 负责。
- 不做信号校准（WI12）、不做反例库（WI13）、不做全链路演练（WI14）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §2.1/§3/§4.2
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM。
- 输入只读；演练产物写 `_tmp/wi11/`（gitignored）。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test` → `node --test tools/tests/assumption-ledger.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 假定账本：可枚举性与稳定身份

Targets: `tools/assumption-ledger.mjs`、`tools/tests/assumption-ledger.test.mjs`
Skill: none

- [x] Add：`tools/assumption-ledger.mjs` 导出：
  - `assumptionId(text)`：`assumption-<sha256(UTF-8(text))[0:16]>`（假定原文即身份；不做同义合并）。
  - `collectAssumptions(report)`：遍历 `checks`，返回 `{assumptions: [{id, text, entries: [{subject, checkId, verdict, approx}], count}], emptyAssumptions: [{subject, checkId}], total, entries}`；`assumptions` 按 id 排序、`entries` 按 `(subject, checkId)` 排序；`assumptions` 字段存在但为 `[]` 的 check 记入 `emptyAssumptions`（已枚举且为空）。无 assumptions 字段的条目（含 facts）不入账本。
  - `validateLedger(ledger, report)`：封闭键/类型校验；`total === sum(count)`；每个条目 `id === assumptionId(text)` 且 `count === entries.length`；顶层 `entries` === `sum(count)`；`emptyAssumptions` 恰为 report 中 `assumptions: []` 的 check 集，且这些 check 不出现在任何条目的 `entries` 中；**可枚举性**：对 report 中每个 `assumptions` 字段存在的 check，要么其每个假定文本都出现在对应条目且该 check 在该条目的 `entries` 中，要么它在 `emptyAssumptions` 中；反之账本不得含 report 中不存在的条目。不可验证时抛错。
- [x] Decision：假定身份取原文全文哈希，不做空白归一或语义合并：措辞变化就是新假定（旧账本条目保留）。备选是归一化后哈希（被否：会掩盖措辞差异）。
- [x] Proof：单测：两 check 共享一个假定 + 一 check 独立假定 + 一 check `assumptions: []` → 两个条目、`emptyAssumptions` 一条、count/entries 正确；`validateLedger(ledger, report)` 对缺条目、多余条目、错位 entries 各自抛错；对真实结构的 fixture 通过；同输入两次同 id 同序；`validateLedger` 拒绝键越界/total 不符。
- [x] Proof：`node --test tools/tests/assumption-ledger.test.mjs` 全绿。

Exit Criteria:

- [x] 任意 v1 报告的 proved 假定都可枚举，显式空假定也有记录，且可枚举性由 `validateLedger(ledger, report)` 机械验证。
- [x] 身份稳定、排序确定、封闭键校验完整。
- [x] 单测 exit=0。

## Phase 2 — 降级演练：proved → measured，保留证据，幂等

Targets: `tools/assumption-ledger.mjs`、`tools/tests/assumption-ledger.test.mjs`
Skill: none

- [x] Add：`REFUTATION_KEYS = ['assumptionId','evidence','ownerDocRevision','actor','rationale','observedAt']`；`validateRefutation(ref, report, ledger)`：全部必填非空；`ownerDocRevision = {path, section}`；`observedAt` ISO 8601；`assumptionId` 必须属于 `knownAssumptionIds(report, ledger)` = 账本中的 id ∪ 报告中既有 `downgraded-check` fact 的 `value.assumptions`（对已演练报告重跑同一 refutation 时，check 已移除、账本不再含该假定，但事实里仍有记录，不得因此拒绝）。`section` 归一化（去前缀 `§` 与空白，正则元字符转义）；`ownerDocRevision.path` 必须存在，且文件中必须有一行标题文本匹配 `^<section>(?:[.、]|\s|$)`（`2.1` 命中 `### 2.1 proved`，`3` 命中 `## 3. 归类判据`），否则抛错。
- [x] Add：`drillReport(report, refutations)`：
  - 对每个 refuted assumption，收集 `assumptions` 含它的 check；同一 check 被多条假定命中只降级一次。
  - 移除这些 check，追加 **一条** fact：`kind: 'downgraded-check'`、`subject`、`value: {checkId, verdict, assumptions: [<全部命中假定 id，升序>], evidence: [{assumptionId, evidence}]（按 assumptionId 升序）, priorEpistemic: 'proved'}` 外加原 check **存在时**才有的键 `approx`/`polarity`/`witness`/`scope`/`reason`/`message`（条件展开，绝不写 `undefined`；`canonicalJson` 拒绝 undefined）、`state: 'unprovable'`、`reason: 'assumption-refuted:<id1>,<id2>'`、`provenance: 'assumption-drill'`、`derivedFrom: [<assumption id，升序>]`。
  - 每条 refutation 追加 judgment，但仅当它**本次至少产生一条 downgraded fact** 且不存在同 `question` + `verdict` 的既有 judgment（重跑时无新 fact → 不追加 judgment，这是幂等的第二重保证）：`question: 'Should assumption "<text>" be refuted?'`、`verdict: 'pending-review'`（AI 只能提出候选，owner doc §5 假定复核归人，不得机器可读地断言已推翻）、`actor`、`rationale`（以 `drill (non-normative):` 开头，含 evidence、`ownerDocRevision.path#section`，并点名人工复核入口 = owner doc §2.1 的假定复核 + 本演练产物路径）、`inputs: [<该 refutation 产生的 downgraded fact ids，升序>]`、`observedAt`。
  - 其余条目逐字节保留；结果经 `buildKnowledgeReport` 重新排序与派生 summary。
  - 返回 `{report, downgraded: [...], retainedChecks, judgmentsAdded, idempotent}`，`idempotent = downgraded.length === 0 && judgmentsAdded === 0 && serialize 后与输入报告相等`。
- [x] Fix：守恒不变式按**本次演练**计数：`before.checks.length === after.checks.length + downgraded.length`（已存在的 downgraded fact 不计入）。
- [x] Decision：幂等靠「同 question+verdict 的 refutation judgment 已存在则不再追加」实现，因为 judgment 身份含 `inputs`，第二次演练没有新 fact 可引用，按 id 去重必然失败。备选是把 assumption id 放进 inputs（被否：inputs 应引用被消费的对象）。
- [x] Decision：演练是**非规范性**的候选生成：它机械产出 `downgraded-check` 事实与 judgment，但**不改变任何已登记的类别**；judgment 的 rationale 以 `drill (non-normative):` 开头，只记录 owner-doc 指针（验证文件/标题可解析，不声称修订已发生）。真正的类别修订仍是 owner doc 的显式动作（§3）。备选是自动改 owner doc（被否：越权写入规范）。
- [x] Proof：单测：一 check 的假定被推翻 → check 消失、fact 出现且保留 verdict/witness/message、reason/derivedFrom 正确、judgment 带 owner-doc 指针与 evidence；第二条未受影响 check 原样；守恒等式；报告通过 `validateKnowledgeReport`；第二次演练同 refutations → 字节不变且 `idempotent: true`；缺 ownerDocRevision/小节不存在/未知 assumptionId/坏 observedAt → 拒绝；同 check 被两条假定命中 → 一条 fact、`assumptions` 两条。
- [x] Proof：`node --test tools/tests/assumption-ledger.test.mjs` 全绿。

Exit Criteria:

- [x] 降级保留证据（fact + judgment），绝不删除。
- [x] 守恒、幂等、未受影响条目不变均有断言。
- [x] owner-doc 指针是必需输入且文件/小节可验证。
- [x] 单测 exit=0。

## Phase 3 — CLI、真实演练、文档与收尾

Targets: `tools/assumption-drill.mjs`、`docs/design/knowledge-surface-epistemics.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`tools/assumption-drill.mjs`：
  - `--report <v1.json>` 必填。
  - `--ledger`（动作 1）：stdout 输出 envelope（`ledger` 字段只含 `{assumptions: [{id, count}], empty: <number>, total}`）；`--out <path>` 可选，写出 `collectAssumptions` 的**完整账本 JSON**（含 text/entries/emptyAssumptions），供后续取假定 id。
  - `--refute <refutation.json>`（动作 2）：输入为单个对象或对象数组；`--out <path>` 必填，用 `serializeReport` 写出演练后的报告。
  - 恰好一个动作，否则用法 exit 2；`--help` exit 0。
  - 退出码：用法/IO → 2；报告或 refutation 非法（含 owner-doc 指针不可解析）→ 1（stderr `[assumption-drill] <message>`）；成功 → 0。
  - envelope（stdout，键稳定）：`{schema:'assumption-drill-v1', action, ledger?: {assumptions: [{id,count}], empty: <number>, total}, drill?: {downgraded, retainedChecks, judgmentsAdded, idempotent, out}}`。
- [x] Proof：真实演练（精确命令，计数写入 `## Verification`）：
  - `mkdir -p _tmp/wi11`
  - `node tools/fsm-check.mjs --extended --report _tmp/wi11/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/sal-approval.fsm.xml`（erp 只读；exit 1 属预期；该模型有守卫标识符，实测 `--extended` 产出 `E1–E5 NOT-APPLICABLE(nondomain:ctx)`）
  - `node tools/assumption-drill.mjs --report _tmp/wi11/fsm.json --ledger --out _tmp/wi11/ledger.json`
  - 取与 domain 解析相关的那条假定（按原文过滤，不按下标；引用原文与 id，不转述）：`node -e 'const l=require("./_tmp/wi11/ledger.json");const a=l.assumptions.filter(x=>/domain-resolver/.test(x.text));console.log(JSON.stringify(a))'`
  - 写 `_tmp/wi11/refutation.json`（用上一步的 id/原文）：`{assumptionId, evidence, ownerDocRevision:{path:"docs/design/knowledge-surface-epistemics.md", section:"2.1"}, actor:"ai:wi11-executor", rationale, observedAt:"2026-12-21T12:00:00Z"}`。`actor` 必须是实际执行者（AI 子代理写 `ai:<name>`；只有真人做了判断才写 `human:*`）。`evidence` 必须引用实测：sal-approval `--extended` 运行中真实出现的 `E1–E5 NOT-APPLICABLE(nondomain:ctx)`（domain-resolver 契约对该模型不成立），并写明命令。`observedAt` 是输入常量，不取时钟。
  - `node tools/assumption-drill.mjs --report _tmp/wi11/fsm.json --refute _tmp/wi11/refutation.json --out _tmp/wi11/drilled.json`
  - `node -e 'import("./tools/knowledge-report.mjs").then((m)=>{m.validateKnowledgeReport(require("./_tmp/wi11/drilled.json"));console.log("valid")})'`
  - `node tools/assumption-drill.mjs --report _tmp/wi11/drilled.json --refute _tmp/wi11/refutation.json --out _tmp/wi11/drilled2.json && cmp _tmp/wi11/drilled.json _tmp/wi11/drilled2.json`
- [x] Add：`docs/design/knowledge-surface-epistemics.md` §2.1 增一句实现指针（`tools/assumption-ledger.mjs` / `assumption-drill.mjs`），规则仍只在 §2.1/§3。
- [x] Proof：`test` 与 `doc-hygiene` 绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] CLI 两种动作均有测试/实测；退出码与 envelope 固定。
- [x] 真实演练产物合法、守恒、幂等，计数有记录。
- [x] owner doc 只有实现指针；`test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI11 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI11）。

## Execution

- Executor: wi11-executor

## Draft Review Record

- dispatch review #review-wi11-20261221-1-8d3f1a62 to wi11-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi11-20261221-1-8d3f1a62
  - 可枚举性规则不可执行，且与自己的测试矛盾：`validateLedger(ledger)` 只接收账本，无法验证「每个带 assumptions 的 proved check 至少出现在一个账本条目中」，`ENUMERABILITY_RULE` 只是常量。显式 `assumptions: []` 的 check 按「带 assumptions」也算违规，却不产生条目，而 Proof 又要求它「计入已枚举」；返回形状里没有承载「已枚举」的字段（顶层 `entries` 也没有类型/含义）。请改为 `validateLedger(ledger, report)`（或让 `collectAssumptions` 返回逐 check 的 `{subject, checkId, assumptionIds, enumerated}`），明确 `assumptions: []` 记为已枚举、字段缺失才违规，并加「手工构造缺条目的账本 → 拒绝」的负向测试。
  - 幂等契约未定义，且按计划自身的构造在输出上不成立；守恒式会重复计数：judgment 的内容身份是 `{question, verdict, actor, inputs}`（§4.3），计划要求每条推翻追加 judgment 且 `inputs` 为被降级 fact id；对已演练报告再跑一次时 check 已消失 → 没有新 downgraded fact → `inputs: []` → 得到新的 judgment id，仍会新增对象，与「无新增对象」相反。守恒式 `checks_before = checks_after + downgraded-check facts` 在第二次运行时会把上一次已有的 fact 再算一次（如 7 = 7 + 1）。`idempotent: bool` 也没有定义如何计算。请明确幂等的输入是原始报告还是已演练报告；若是后者，规定去重规则（按 assumptionId/既有 judgment 复用、不重复追加），守恒式只数本次新增 fact，并加「对输出再演练一次 → 深比较相等且无重复 judgment id」的测试。
  - owner-doc 指针不是 §3/§5 要求的显式修订，且未被核验：owner doc §3/§5 规定类别变化只能由 owner doc 的显式修订完成，工具/报告/消费方不得自行升级或降级；`tools/freedom-ledgers/fsm-check.json` 也把 `/checks/*/assumptions` 声明为 `fixed`（「前提增删改必须同步 owner doc」）。计划只要求 `ownerDocRevision: {path, section}` 非空，从不检查该修订存在或授权了这条假定，Phase 3 还指向没有任何修订记录的 §2.1；这样演练会产出一份看似合法的 v1 报告，却完成了未经 owner doc 授权的降级。请三选一：(a) 要求并核验真实修订记录（含稳定 revision id 与假定原文，指针不匹配即失败）；(b) 明确产物为非规范演练（如 `scope: 'drill'`、judgment verdict `refuted-pending-owner-revision`，并保留原 check 的可证明状态），用 Decision 记录指针为何足够；(c) 把 owner-doc 修订作为本计划的一步（按 §3 需 owner/人批准），让演练在修订之后发生。
  - CLI 的 `--ledger` 无法枚举，契约不完整：Phase 3 说 `--ledger` 输出 JSON 用于枚举假定，并要从账本里取真实 `assumptionId`，但固定 envelope 只有 `ledger?: {total}`，拿不到 id/text/entries；`action` 取值、`--refute` 是否必须配 `--out`、`--refute` 文件是单个对象还是数组、`--ledger` 与 `--out` 并用、文件不存在/不可读的退出码、写出是否用 `serializeReport` 都未写。请把 envelope 钉死为完整账本（至少 `{total, assumptions: [{id, text, count}]}`），定义 `action` 封闭集与每个动作的必填参数，规定 refutation 文件为数组，并写明各错误类退出码与规范化序列化。
  - refutation/drill 的数据映射缺项，且丢失 check 证据：`validateRefutation(ref)` 要求 `assumptionId` 存在于账本，但签名没有账本参数（`drillReport` 也没有）；`evidence` 是必填却没有任何输出承载（judgment rationale 只规定 owner-doc 指针，inputs 是 fact id）；同一 check 被两条假定命中时只产出一条 fact，但没规定 `reason: 'assumption-refuted:<id>'` 取哪一条、fact value 的 `assumptions` 是全部还是仅被推翻的、两条 judgment 如何映射到同一 fact。fact value 只保留 `{checkId, verdict, approx, priorEpistemic, assumptions}`，丢掉 `message`/`witness`/`polarity`/`scope`/`reason`，对 FAIL check 就是丢掉反例证据；`derivedFrom: ['check:<subject>#<checkId>']` 还指向已被删除的 check。请改为 `validateRefutation(ref, report, ledger)`，把 `evidence` 写入 judgment（或专门字段），定义多假定命中时的 reason/assumptions 合并规则，并把原 check 完整保留在 fact value（或另加 retained-check fact），`derivedFrom` 引用仍存在的对象。
  - 真实证据仍是散文，不是可重放的命令；observedAt 来源未定：Phase 3 只说「命令与计数写入 ## Verification」，而 `## Verification` 为空，且只写了 fsm-check 一条命令；`--ledger`、写 `refutation.json`、`--refute`、校验 `validateKnowledgeReport`、再跑幂等的确切命令行都没有。`observedAt` 按 §4.2 必须来自输入记录而不是时钟，但计划没有钉死值；`assumptionId` 用「如图归一化假定」的转述而非假定原文/id。请写出逐步命令（含期望 exit code）、固定 `observedAt`、引用确切假定原文并给出 `assumptionId(text)` 的计算、给出 `validateKnowledgeReport` 的可执行方式（`--validate` 或 `node -e`），并先记录期望的 ledger total/entries 与 downgraded/retained/judgments 计数，使证据可核对而不是事后叙述。

- dispatch review #review-wi11-20261221-2-7c1a9e45 to wi11-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi11-20261221-2-7c1a9e45
  - owner-doc 指针：`validateRefutation` 要求 `section` 匹配标题行，但真实步骤用的是 `section:"§2.1"`，owner doc 的标题是 `### 2.1 proved`（全文没有含 `§` 的标题），因此 Phase 3 的 `--refute` 会按计划自己的规则报错。并且标题存在不等于 §3 要求的「显式修订」：§2.1 没有授权这条假定被推翻的记录。请把真实步骤改为可解析的 `section:"2.1"`（或让校验按规范化节号匹配并补该真实用例的测试），并二选一：核验一条真实修订记录（稳定 revision id + 假定原文），或把演练明确标为非规范并说明为何指针足够。
  - `--ledger` 输出通道自相矛盾：行 101 说 stdout 是完整账本 JSON，行 105 的 envelope 却只有 `ledger: {assumptions: [{id,count}], empty, total}`（没有 text/entries），而行 110 又依赖 `_tmp/wi11/ledger.json` 里有 `text`。`--out` 在 ledger 动作下写什么（完整账本还是 envelope）、`empty` 是数组还是计数、stdout 与 `--out` 同时存在时各自写什么，都未定义。请钉死一个通道（例如 stdout 恒为 envelope、`--out` 写完整 `collectAssumptions` 结果，或 stdout 恒为完整账本、`--out` 同内容），并让行 110 的读取与之一致。
  - 账本契约仍有洞：`collectAssumptions` 的顶层 `entries` 没有类型/含义（`total` 已经是 `sum(count)`）；`validateLedger` 只写了封闭键/类型和 `total === sum(count)`，没有校验 `id === assumptionId(text)`、每条 `count === entries.length`、`emptyAssumptions` 恰好等于 `assumptions: []` 的 check 集（当前「要么它在 emptyAssumptions 中」会让非空假定的 check 也蒙混过关）。请定义或删除 `entries`，并补上述三条校验与对应负向测试。
  - 真实推翻的判断是伪造的：refutation 固定 `actor:"human:maintainer"`、`verdict:'refuted'`，但执行者是 AI subagent，计划里没有任何人做出该判断；owner doc §5 还明确「人拥有 judgments 与假定复核」。同时 `evidence` 只留占位，没有给出针对所选假定的真实反例或取得反例的步骤，冷启动执行者只能编造。请二选一：由真实的人写下该 refutation（带真实 actor 与证据），或把演练明确标为 hypothetical（actor 用实际 AI/session，verdict 不用 `refuted`，evidence 标明是假设），不要把模拟写成人的裁决。
  - 降级 fact 的 `value` 构造会在真实报告上抛错：计划把 `approx`/`polarity`/`witness`/`scope`/`reason` 直接列进 `value`，但真实 check 常缺这些键（如 NOT-APPLICABLE 没有 approx）；`knowledge-report.mjs` 的 `canonicalJson` 对 `undefined` 抛「不是 JSON 值」，`contentId('fact', ...)` 会在校验前失败。请规定 value 只含实际存在的字段（与 §4.3 身份字段同一规则），并用一条缺 approx/witness 的真实 check 加测试。

- dispatch review #review-wi11-20261221-3-2b6e8f13 to wi11-reviewer
- 2026-12-21：iteration 3，共识 reject #review-wi11-20261221-3-2b6e8f13
  - owner-doc 指针仍不可解析：真实步骤用 `section:"3"`，但规则是 `^<section>(\s|$)`；`## 3. 归类判据` 的标题文本在 `3` 之后是 `.`，不是空白或结尾，所以不命中（计划自己的例子「`3` 命中 `## 3. 归类判据`」与规则矛盾）。而且 §3 是归类判据，不是假定/降级规则所在节。请改用真实可命中的 `section:"2.1"`（`### 2.1 proved`），或让匹配规则接受节号后的 `.`（并转义 section 中的正则元字符），补这个真实指针的测试；同时保留「标题存在不等于修订发生」的非规范声明。
  - 幂等的真实命令仍会失败：第一次演练已把含该假定的所有 check 移除，`collectAssumptions(drilled.json)` 只遍历 checks，因此该 assumptionId 不再存在于账本；`validateRefutation(ref, report, ledger)` 要求 assumptionId 存在于账本，第二次 `--refute` 会在写 `drilled2.json` 之前 exit 1，`cmp` 根本不会执行，`idempotent: true` 不可能达到。请规定第二次运行在 ledger 缺失时如何确认该 refutation 已记录（例如从既有 `downgraded-check` fact 的 `derivedFrom`/`value.assumptions` 与 judgment 恢复假定 id 并纳入校验账本，或在全部 refutation 已记录时直接返回输入并置 `idempotent: true`），并让测试覆盖这条路径。
  - 真实证据不可获得且选错假定：`ErpAstMaintenanceStateMachine.fsm.xml`（27 行）没有任何 `when` 守卫，`extendedChecks` 只从守卫标识符填充 `nondomain`，`resolveDomains` 也没有变量可解析，因此 `--extended` 不可能产出 `E1–E5 NOT-APPLICABLE(nondomain:ctx)`。另外 `assumptions[0]` 按 id 排序是 `assumption-30b6b54d64dfec18`（guard 求值假定），不是与 nondomain 证据对应的 domain-resolver 假定 `assumption-6ee79128cf3a4971`。请换一个确实会产生所引证据的模型/命令，或改引真实存在的证据，并钉死要推翻的假定原文/id，不要用 `assumptions[0]`。
  - judgment 的 machine-readable verdict 仍是 `refuted`，与「pending-review」和 owner doc §5「人拥有 judgments 与假定复核」不一致：AI 演练可以记录 `actor:"ai:..."` 的候选判断，但不应把待复核写成已推翻。请改用待复核 verdict（或在条目上机器可读地标注 pending），并写清人工复核入口；固定 `observedAt` 本身没问题。

- dispatch review #review-wi11-20261221-4-e5d8b3a7 to wi11-reviewer
- 2026-12-21：iteration 4，共识 reject #review-wi11-20261221-4-e5d8b3a7
  - API 签名与依赖不一致：`validateRefutation(ref, report, ledger)` 的签名里没有 report，但要求 `assumptionId` 属于 `knownAssumptionIds(report, ledger)`。冷启动执行者无法在给定签名内实现该检查（要么改签名，要么把 report 的信息提前并进 ledger，计划都没说）。请把签名钉死为 `validateRefutation(ref, report, ledger)`（或 `validateRefutation(ref, knownIds)` 并由调用方传入 union），并同步 CLI 与测试。
  - 第二次演练仍无法确定性地跳过 judgment：去重键是 question+verdict，而 question 需要假定原文（`Should assumption "<text>" be refuted?`）。第二次演练时账本已无该假定（check 被移除），`downgraded-check` fact 的 value 只存 assumption id/evidence、不存原文，refutation 对象也没有 text 字段（`REFUTATION_KEYS` 只有 assumptionId/evidence/ownerDocRevision/actor/rationale/observedAt），因此无法构造与第一次相同的 question 来去重；按字面可能追加一条 `inputs: []` 的新 judgment，`idempotent: true` 不成立。请在 refutation 或 fact value 中携带假定原文，或明确规定「没有新增 downgraded fact 时不追加 judgment」（并说明既有 judgment 如何保留），并补这条路径的测试。

- dispatch review #review-wi11-20261221-5-a6f4c892 to wi11-reviewer
- 2026-12-21：iteration 5，共识 pass #review-wi11-20261221-5-a6f4c892
  - 签名已统一为 `validateRefutation(ref, report, ledger)`；judgment 仅在本轮有新 downgraded fact 时追加，第二次演练无新 fact → 不追加，`drilled2.json` 与 `drilled.json` 字节一致，`idempotent: true` 可达。
  - 真实证据可复现：`sal-approval.fsm.xml` 存在 `ctx: ApprovalContext` 与 `ctx.approver` 守卫；evaluator 的 walk 顺序先见 `ctx`，`unprovable` 分支使 E1–E5 均为 `NOT-APPLICABLE(nondomain:ctx)`，与计划引用一致。
  - `section:"2.1"` 按 `^2\.1(?:[.、]|\s|$)` 命中 `### 2.1 proved`；账本 stdout/`--out` 通道、`empty` 计数、`id`/`count`/`entries` 不变式均已钉死，WI11 范围未触碰 WI12/WI13/WI14。

## Verification

- pass test wi11-executor-20261221-1 exit=0 payload=a81e402294f5077be3ebd551d6665f92ad12ab54412062ca0cfb598edfa58947
- pass doc-hygiene wi11-executor-20261221-2 exit=0 payload=a81e402294f5077be3ebd551d6665f92ad12ab54412062ca0cfb598edfa58947
- evidence test: `node --test tools/tests/assumption-ledger.test.mjs tools/tests/knowledge-report.test.mjs` → 78 tests / 78 pass / 0 fail / 0 skipped。
- evidence doc-hygiene: references 84 active docs（640 local）exit=0；timeliness 72 docs exit=0；garbled 扫 206 docs、5 candidates / 4 likely（诊断模式，既有候选）exit=0。
- evidence pin sal-approval: `node tools/fsm-check.mjs --extended --report _tmp/wi11/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/sal-approval.fsm.xml` → exit=0（计划预期 exit=1 未复现）；checks 6 / facts 11 / signals 0 / judgments 0。
- evidence pin ledger: `node tools/assumption-drill.mjs --report _tmp/wi11/fsm.json --ledger --out _tmp/wi11/ledger-sal.json` → total 6 / assumptions 2 / empty 0；`/domain-resolver/` 过滤 → `[]`（E1–E5 在 v1 中投影为 unprovable facts，assumptions 不入账本）。
- evidence drill report: generated twin `.../state-machines/generated/ErpSalOrderApprovalStateMachine.fsm.xml`（同一 xdef，erp 只读）→ ledger total 23 / assumptions 5 / empty 0；domain-resolver 假定 `assumption-6ee79128cf3a4971`。
- evidence drill: checks 13 → 8，downgraded 5（`fact-284004de1dc21839`、`fact-3ef87fe648c9b321`、`fact-98eabee23a17c7b1`、`fact-ddabfcff816318f5`、`fact-e69b60900f2ac255`），facts 4 → 9，judgments 0 → 1；守恒 13 = 8 + 5；`validateKnowledgeReport` → valid。
- evidence idempotence: 第二次 `--refute` → downgraded `[]` / judgmentsAdded 0 / idempotent true；`cmp _tmp/wi11/drilled.json _tmp/wi11/drilled2.json` exit=0（字节一致）。
- evidence deviation: 计划钉死的 sal-approval 报告不携带 domain-resolver 假定（见上），故演练报告改用同一状态机的 generated twin；refutation 的 `evidence` 引用 sal-approval 实测 `E1–E5 NOT-APPLICABLE(nondomain:ctx)` 并写明命令。
- payload a81e402294f5077be3ebd551d6665f92ad12ab54412062ca0cfb598edfa58947 base=a44f2bb8e10e9d40439ebef5f9713e32f4290504 paths=["docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-2015-wi11-assumption-ledger-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/assumption-drill.mjs","tools/assumption-ledger.mjs","tools/tests/assumption-ledger.test.mjs"]

## Closure

- dispatch audit #audit-wi11-20261221-1-3a7f9c25 to wi11-auditor
- accepted #audit-wi11-20261221-1-3a7f9c25: independent closure audit passed; all Phase gates landed, payload and whole-file ownership re-verified payload=a81e402294f5077be3ebd551d6665f92ad12ab54412062ca0cfb598edfa58947 ownership=whole-files
  - Re-ran `node --test tools/tests/assumption-ledger.test.mjs tools/tests/knowledge-report.test.mjs` → 78 tests / 78 pass / 0 fail, exit=0; `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs` → exit=0 (references 84 active docs / 640 local; timeliness 72 docs; garbled 206 docs scanned, 5 candidates / 4 likely — diagnostic, not an encoding proof).
  - Re-ran the pins read-only: sal-approval `fsm-check --extended` → exit=0 (plan expected 1), checks 6 / facts 11 / signals 0 / judgments 0, E1–E5 `NOT-APPLICABLE(nondomain:ctx)` projected as unprovable-check facts, `/domain-resolver/` ledger filter empty; generated twin report → ledger total 23 / assumptions 5 / empty 0 with `assumption-6ee79128cf3a4971`; all regenerated artifacts byte-identical to the executor's.
  - Drill re-run: 13 checks → 8, 5 downgraded facts (fact-284004de1dc21839, fact-3ef87fe648c9b321, fact-98eabee23a17c7b1, fact-ddabfcff816318f5, fact-e69b60900f2ac255), facts 4 → 9, judgments 0 → 1, conservation 13 = 8 + 5; removed checks preserved verdict/witness/message and every refuted assumption id; pre-existing entries kept; `validateKnowledgeReport` valid; judgment `pending-review` with `drill (non-normative):` rationale, resolved `#2.1` pointer and `ai:wi11-executor` actor; second run idempotent=true and byte-identical.
  - Ledger invariants on the real report: `validateLedger(ledger, report)` true, ids = sha256(text) prefix, counts = entries.length, total = entries = sum(count), all 13 assumption-bearing checks accounted for; tampered ledgers (missing/extra/misplaced entry, count/id/total/entries/emptyAssumptions/key) all rejected.
  - DEVIATION ruling: the pinned sal-approval drill report cannot carry the domain-resolver assumption (its E1–E5 land in facts), so the generated twin of the same state machine is an honest and equivalent drill vehicle, with sal-approval's measured `nondomain:ctx` output as refutation evidence; recorded in `## Verification` and the daily log. Roadmap diff shows only the M4-WI11 checkbox changed; snapshot digest unchanged; `plan-status --check` exit=0 with receipt integrity PASS.

## Deferred But Adjudicated
