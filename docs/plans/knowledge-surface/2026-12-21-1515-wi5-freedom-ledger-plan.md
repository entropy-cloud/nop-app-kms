---
status: active
mission: knowledge-surface
work-item: M1-WI5
verify: [test, doc-hygiene]
---

# 2026-12-21-1515-wi5-freedom-ledger-plan M1-WI5 自由度账本：声明 fixed/free/watched 并机械执行三条规则

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M1-WI5（deps: WI3）
> Related: `docs/design/knowledge-surface-epistemics.md` §7（自由度账本规则权威）与 §4（信封字段面）、`docs/design/fsm-proof-toolchain.md` §8

## Current Baseline

- 规范（WI1，owner doc §7）：每个工具或工件声明 `fixed`/`free`/`watched` 三组自由度。判据：`fixed` 变化必须同时改 owner doc；`free` 变化永远不能翻转门禁；`watched` 变化必须出现在 `facts`/`signals` 中，不能静默。规则只有散文，仓库里**没有**任何声明或执行机制。
- 信封内核（WI3/WI4，`tools/knowledge-report.mjs`）已能构造、校验、排序、序列化 `knowledge-report-v1`，并有 `gateDecision`/`mergeDerivedFacts`；字段面是封闭键（顶层 `schema/domain/checks/facts/signals/judgments/summary`，条目键见 `ENTRY_KEYS`）。
- `tools/fsm-check.mjs` 已通过 `toKnowledgeReport` 产出 v1 报告，`--report <path>` 写出最终对象 `mergeDerivedFacts(knowledge, decision.missingApprox)`；它是最先接入的工具。
- 共享模块形态：`tools/` 根下扁平 .mjs（`graph-proofs.mjs`、`knowledge-report.mjs`），测试在 `tools/tests/*.test.mjs`。
- 工作区：main checkout，HEAD `72834c8`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/freedom-ledger.mjs`：账本声明（`defineLedger`）、变化归类（`classifyChange`）、三条规则执行（`enforceChange`）、覆盖完备性（`assertCovered`）、稳定文本报告与 CLI。
- 为 `fsm-check` 写出真实账本声明 `tools/freedom-ledgers/fsm-check.json`，并在 `fsm-check --report` 写出最终报告前执行覆盖完备性检查（新字段未声明即失败，防止自由/受观察的变化静默）。
- 用单测机械证明三条规则：`fixed` 变化缺 owner doc → 违规；`free` 变化翻转门禁 → 违规；`watched` 变化未被 facts/signals 承载 → 违规；未声明变化 → 违规。
- owner doc §7 留一行实现指针（规则不复制）。

## Non-Goals

- 不为 `check-report-v1`、wiki-gen、MC、KMS 摄取建账本（各自接入时再做）；本计划只做共享机制 + 首个接入点。
- 不改变任何工具的判定、退出码或输出内容；账本是声明与校验，不是新门禁（覆盖检查只在 `--report` 路径，失败即工具错误 exit 2）。
- 不把 `free` 维度做成断言对象（free 的意义就是不约束）；不为 `watched` 维度设阈值。
- 不实现 WI6 事实提取器或 WI8 摄取。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §7（自由度规则）、§4（信封字段面）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖（仅内置模块）。无外部服务、无 LLM、无数据库。
- 无数据迁移；rollback = 删除新模块/声明/测试并还原 fsm-check 的覆盖检查分支。
- Verification key bindings：
  - `test` → `node --test tools/tests/freedom-ledger.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 账本内核、匹配文法、CLI 与单测

Targets: `tools/freedom-ledger.mjs`、`tools/tests/freedom-ledger.test.mjs`
Skill: none

- [x] Add：`tools/freedom-ledger.mjs` 导出 `GROUPS = ['fixed','free','watched']` 与 `defineLedger({tool, artifact, ownerDoc, pairKeys, dimensions})`：
  - `tool`/`artifact` 非空；`dimensions` 非空；维度 `id` 唯一非空；`group ∈ GROUPS`；`match` 合法；`subtree` 若出现必须为布尔；同一 `match` 串不得重复；存在 `fixed` 维度时 `ownerDoc` 必填非空；`watched` 必须有 `carrier`。
  - `pairKeys` 可选：`{checks?, facts?, signals?, judgments?}`，值为非空且唯一的字段名数组；缺省 `checks: ['subject','id']`，其余 `['id']`（即按内容 id 配对）。
  - 返回冻结对象。
- [x] Add：匹配文法与算法（写进模块头注释）：
  - Pattern 以 `/` 开头，段以 `/` 分隔；`*` 恰好匹配一个段；不支持 `**`；支持 RFC 6901 转义 `~0`/`~1`，比较前反转义。
  - 匹配：默认**精确匹配**（pattern 段数 = pointer 段数，各段相等或为 `*`）；维度可声明 `subtree: true`，此时按前缀匹配（pattern 段数 ≤ pointer 段数）。`*` 恰好一段，不支持 `**`。
  - 归属：所有匹配维度中段数最多者胜；段数相同且多于一个 → 抛 `ambiguous dimension`。
  - `assertCovered`：枚举 artifact 全部叶子 pointer（数组用下标段），每个必须至少匹配一个维度；容器维度只有声明 `subtree: true` 才能覆盖其子孙（默认不能）。
- [x] Add：`classifyChange(ledger, before, after)`：
  - 对象逐键递归；某侧缺失 → 在该 pointer 记一条 `added`/`removed`（整棵子树一条，不逐叶）。
  - 数组按通道 `pairKeys` 配对：为每个元素计算键值；同键元素按 `canonicalJson` 排序后按序配对；多出的元素记 `added`/`removed`。pointer 用元素在 after（removed 用 before）中的下标。
  - 无键字段的元素回退下标配对，并在结果 `notes` 记 `index-pairing:<channel>`。
  - 每条形如 `{pointer, kind, before, after, dimension}`；返回 `{changes, undeclared, notes}`。
- [x] Add：`enforceChange(ledger, {before, after, changedDocs = [], exitBefore, exitAfter})` → `{ok, violations}`（稳定排序）：
  - 未声明变化 → `undeclared:<pointer>`。
  - `fixed` 变化且 `ownerDoc ∉ changedDocs` → `fixed-needs-owner-doc:<pointer>`。
  - `free` 变化且 `exitBefore !== exitAfter`（两者都给出时）→ `free-flipped-gate:<pointer> (<exitBefore>→<exitAfter>)`。
  - `watched` 变化且 carrier 不满足 → `watched-not-visible:<pointer> (carrier <carrier>)`。
- [x] Add：carrier 判定 `carrierSatisfied(carrier, before, after, change)`：
  - carrier 形如 `<facts|signals>:<kind|*>`；取 change 所属数组元素的 `subject`（无则 undefined）。
  - candidates = after 通道中 kind 匹配且（subject 定义时）subject 相等的条目。
  - 满足 iff candidates 中存在 `id` 不在 before 中，或同 `id` 的 `canonicalJson` 与 before 不同（即确有新/变的信息）；added/removed/changed 三类 watched 变化一律适用。
  - 残余风险（记录在模块头）：嵌套 pointer 的 subject 提取是就近推断；跨 subject 汇总类事实不满足，需要额外声明。
- [x] Add：`formatViolations(violations)` 稳定文本；CLI `node tools/freedom-ledger.mjs --ledger <file> --before <json> --after <json> [--changed-docs a,b] [--exit-before N --exit-after N]` → 0 合规 / 1 违规 / 2 用法或 IO 错误；`--list` 打印维度表。
- [x] Decision：数组用通道配对键而不是单纯 `id` 或下标。`id` 在 checks 中只按 `(subject,id)` 唯一，且身份字段变化会改内容 id；纯下标又会被排序打乱。配对键 + 同键内按规范串排序配对是唯一同时满足「多模型重复 id」与「身份字段变化仍归到同一元素」的规则。残余风险：同键多条且一增一删时会被看成字段变化；由 fixed 维度的报告校验兜底。
- [x] Decision：账本比较只适用于**同一输入**（同一模型集、同一旗标、同一配置）的两次产出：§7 判的是契约空间的变化，不是数据面随输入的变化。跨输入比较（模型数变化、`--extended` 开关）不属于本机制，由调用方保证；这一条使 `/checks/*` 的 `fixed` 有意义（同输入下 check 集合不变，除非契约变化）。
- [x] Decision：`approx` 属 `fixed`（门禁相关：`under`→`exact` 可让同一 FAIL 从 advisory 变 blocking）。`watched` 只用于「被测量但不改变门禁」的字段。
- [x] Proof：单测覆盖：`defineLedger` 每个拒绝分支（未知 group、重复 id/match、watched 无 carrier、fixed 无 ownerDoc、非法 match、非法 pairKey）；匹配（前缀、`*` 单段、`~0/~1`、most-specific 胜、同长歧义抛错）；配对（107 模型式重复 check id 不串位、身份字段变化仍配对、增删各一条、无键回退下标 + note）；三条规则各一违规一合规；carrier（无关静态 fact 不满足、新 id fact 满足、内容变化满足、watched 字段被移除且无新信息 → 违规）；`assertCovered`（嵌套 value 子树被前缀覆盖、未声明键抛错、歧义抛错）；CLI 三退出码（`spawnSync` 真实子进程）。
- [x] Proof：`node --test tools/tests/freedom-ledger.test.mjs` 全绿。

Exit Criteria:

- [x] 模块零依赖、无工具特定分支。
- [x] 文法、配对、归属、carrier 四条规则都有明文定义与断言。
- [x] 三条规则与 §7 逐句对应，每条有违规与合规两类断言。
- [x] `node --test tools/tests/freedom-ledger.test.mjs` exit=0。

## Phase 2 — fsm-check 账本声明与接入

Targets: `tools/freedom-ledgers/fsm-check.json`、`tools/fsm-check.mjs`、`tools/tests/fsm-check-report.test.mjs`
Skill: none

- [x] Add：`tools/freedom-ledgers/fsm-check.json`（`tool: 'fsm-check'`、`artifact: 'knowledge-report-v1'`、`ownerDoc: 'docs/design/knowledge-surface-epistemics.md'`、`pairKeys: {checks: ['subject','id'], facts: ['subject','kind']}`），逐键分组（每个维度带 `rationale`）：
  - `/schema`、`/domain` → `fixed`；`/summary` → `fixed` 且 `subtree: true`（派生恒等，覆盖 `/summary/checks/*` 等全部子孙）。
  - `/checks` → `fixed`（通道存在）；`/checks/*` → `fixed`（check 集合是 proved 契约，增删即契约变化）；`/checks/*/{id,subject,verdict,epistemic,approx,polarity,scope}` → `fixed`（封闭键、身份、门禁相关）；`/checks/*/assumptions` → `fixed` 且 `subtree: true`（假定条目是证明前提，数组元素是字符串叶子）。
  - `/checks/*/reason` → `fixed`（NA/VACUOUS 的 reason 是 §6 登记的封闭分类 token，`toKnowledgeReport` 遇未登记即抛错）；`/checks/*/{message,witness}` → `free`（自由文本；存在性由 verdict/polarity 的 fixed 维度约束）。
  - `/facts` → `fixed`（通道存在）；`/facts/*` → `watched`（carrier `facts:*`；条目随输入变化，必须在事实面可见）；`/facts/*/{kind,subject,epistemic}` → `fixed`（事实是关于什么）；`/facts/*/{id,value,state,unit,scope,provenance}` → `watched`（carrier `facts:*`；测量值与其派生身份随知识改进变化，但必须留在事实面）；`/facts/*/value` 与 `/facts/*/derivedFrom` 另加 `subtree: true`（value 是任意 JSON、derivedFrom 是字符串数组）；`/facts/*/reason` → `fixed`（`state: unprovable` 的 reason 是封闭分类 token）。
  - `/signals`、`/judgments` → `fixed`（fsm-check 不产出；若将来产出，覆盖检查会失败并迫使更新账本）。
- [x] Decision：条目增删的分组依据：`checks` 是判定契约 → `fixed`；`facts` 是数据面 → `watched`（带 carrier），不要求 owner-doc 修订。备选是把 facts 增删设为 fixed（被否：数据随输入变化，会逼出无意义修订）或 free（被否：数据面变化必须可见）。
- [x] Add：`tools/fsm-check.mjs` 只在 `--report` 路径加载账本：路径用 `new URL('./freedom-ledgers/fsm-check.json', import.meta.url)` 解析（与 cwd 无关）；失败诊断固定为 `[fsm-check] 自由度账本缺失: <path>` / `[fsm-check] 自由度账本解析失败: <message>` / `[fsm-check] 自由度账本声明非法: <message>`，均 exit 2 且不写文件（文本已在步骤 (1) 打印）。
- [x] Fix：控制流顺序写死：(1) 逐模型构建 legacy 文本并打印（不含阻塞计数）；(2) `try` 内：若 `--report` 先 `loadLedger()`（模块相对路径 + JSON.parse + defineLedger），再构建 v1、`decision = gateDecision`、`finalReport = mergeDerivedFacts`、`assertCovered(ledger, finalReport)`；(3) `catch` → 向 stderr 打印诊断（含未覆盖/歧义 pointer）并 exit 2（此时文本已打印）；(4) 打印 `门禁阻塞项: ${decision.blocking.length}`；(5) `--report` 成功才 `serializeReport` 写文件；(6) 按 `decision.accepted` 退出。
- [x] Proof：`tools/tests/fsm-check-report.test.mjs`：真实多模型报告（verifyModel 构造）通过 `assertCovered`；注入未声明键 → 抛错且不写文件；`--report` 指向非法账本（临时篡改副本）→ exit 2 且文本仍在；缺省（无 `--report`）不读账本、行为不变。
- [x] Proof：`node --test tools/tests/fsm-check-report.test.mjs tools/tests/freedom-ledger.test.mjs` 全绿。

Exit Criteria:

- [x] 声明覆盖 fsm-check 当前能产出的全部字段（真实报告通过，注入字段失败）。
- [x] 账本解析根与失败路径明确且 fail-closed；默认输出与退出码不变。
- [x] 每个分组有 rationale，无未分组字段。
- [x] 覆盖检查对象是最终序列化报告（含 `missing-approx`），且文本先于检查打印。

## Phase 3 — 三条规则在真实声明上的演示、文档与收尾

Targets: `tools/tests/freedom-ledger.test.mjs`、`docs/design/knowledge-surface-epistemics.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Proof：用 `fsm-check.json` 真实声明演示三条规则（synthetic before/after，取自 owner doc §4.4 worked example 或真实报告片段）：
  - `free`：只改 `checks[0].message` → 无违规；同一改动把 `exitBefore/exitAfter` 设为不同 → 违规 `free-flipped-gate`。
  - `watched`：新增一个 fact → 无违规；删除一个 fact 且该 subject 下无新/变 fact → 违规 `watched-not-visible`。
  - `fixed`：改 `checks[0].verdict` → 无 owner doc 时违规，`changedDocs` 含 owner doc 时合规；改 `/summary/checks/fail` → 违规（派生值）。
  - 未声明：新增未知顶层键 → 违规 `undeclared`。
- [x] Add：`docs/design/knowledge-surface-epistemics.md` §7 末尾一行实现指针：`tools/freedom-ledger.mjs`（机制）与 `tools/freedom-ledgers/`（声明）；规则仍只在 §7。只链接不重述。
- [x] Proof：`test` 与 `doc-hygiene` 两个 key 的绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 三条规则在真实 `fsm-check` 声明上各有违规/合规演示。
- [x] owner doc §7 只加实现指针，规则无复制。
- [x] `test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI5 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI5）。

## Execution

- Executor: wi5-executor

## Draft Review Record

- dispatch review #review-wi5-20261221-1-5f3c8a21 to wi5-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi5-20261221-1-5f3c8a21
  - 数组配对与身份字段自相矛盾：`fact.value`、`signal.score`、`signal.confidence` 是 §4.3 身份字段，变化必改内容 `id`；按 `id` 配对时只会表现为条目 removed+added，永远命中不了 `/facts/*/value`、`/signals/*/score`、`/signals/*/confidence`。Phase 3 演示「改 facts[0].value 且保留 facts → 无违规」和「移除该 fact → watched-not-visible」在现行分类器下都不可执行。且 check 的 `id` 只在 `(subject,id)` 内唯一（§4.3），多模型报告中 `P1` 重复会退化为下标配对，任一 check 增删都会误判后续条目。请显式定义每通道稳定配对键（checks 至少 `(subject,id)`），并给出身份字段变化与条目增删如何归并成可观察变化的规则，使演示与实现一致。
  - 条目增删归 `fixed` 是错类：§7 的 `fixed` 是「必须成立」，而报告条目数随被检输入变化；结合上一条，任何 measured 值变化都会落成 fixed 增删，从而要求每次数据变化都改 owner doc。请把「四通道键存在」与「条目增删」拆开：通道键 fixed，条目增删按 watched（带 carrier）或 free 登记，并说明依据。
  - 声明覆盖不完整，Phase 2 Exit Criteria 无法达成：真实 fsm-check v1 报告（本次复核实测）会产出 `/checks/*/polarity`、`/checks/*/scope`、`/checks/*/assumptions/*`、`/facts/*/provenance`、`/facts/*/scope`、`/facts/*/reason`，且 `value` 是对象（如 `/facts/*/value/states`）；基线分组也未给 `judgments` 的 `question/verdict/actor/inputs/observedAt`、`signals` 的 `provenance/suggests` 等字段定组。`assertCovered` 枚举叶子时会对真实报告报未声明。请按 `ENTRY_KEYS` + 顶层 + summary 逐键列全分组（不是「基线」示例），并明确 `value` 对象是按子树匹配还是逐叶声明。
  - JSON Pointer 模式文法与匹配算法未定义：`defineLedger` 只校验「段可用 `*`」，但声明用了 `/summary/**`，其语义（匹配零段还是多段）与是否和 `/summary/checks/*` 重叠均未定义；`/checks/*`（条目增删）在精确匹配下永远匹配不到叶子，在前缀匹配下又与 `/checks/*/id` 等字段维度必然歧义。请给出完整文法（段、通配、转义、`**`）、匹配算法（精确/前缀）、歧义判定，以及 added/removed 子树是根 pointer 报一条还是逐叶报。
  - 覆盖检查对象不是最终写出的报告：fsm-check 实际写的是 `mergeDerivedFacts(knowledge, decision.missingApprox)`，计划只对 `knowledge` 调 `assertCovered`，`missing-approx` facts 可绕过检查。且当前代码在渲染文本之前写报告，覆盖失败若立即 `exit 2` 会丢掉文本输出，与 Phase 2 Proof「文本输出保留」冲突。请对最终序列化对象做检查，并写明控制流（记录错误 → 照常渲染文本 → exit 2，且不写文件）。
  - `watched` 规则没有实现 §7 的「变化必须出现在 facts/signals 中」：`facts:*` 只要求 `after.facts` 非空，任意一条无关 fact 就能让 `/checks/*/approx`、`/checks/*/witness` 的变化「合规」；只看 `after` 也漏掉 watched 字段被移除的情形。请让 carrier 可验证与该变化相关（例如要求 `derivedFrom` 含该 check id 的 fact、或由该变化产生的 kind），或把该弱化登记为显式 Decision（含残余风险）并同步 owner doc，同时处理 removed。
  - `approx` 归 `watched` 允许无 owner-doc 修订的门禁翻转：§5 中只有 `proved ∧ approx: exact` 的 FAIL 阻塞，`under`→`exact` 会让同一 FAIL 从 advisory 变 blocking，而 `watched` 没有门禁规则；这也与计划自己的分组依据「fixed = 封闭键/派生恒等/身份」矛盾（`approx` 是封闭键）。请把 `approx` 归 `fixed`，或补一条规则/Decision 说明门禁相关声明为何可以只被观察。
  - fsm-check 如何取得 ledger 未定义：`tools/freedom-ledgers/knowledge-report-v1.json` 相对哪个根解析（cwd / repo root / import.meta.url）、缺失或非法时是否 fail-closed（exit 2）、是否先经 `defineLedger` 校验，均未写。冷启动执行者需要这些才能实现「写文件前检查」。
- dispatch review #review-wi5-20261221-2-7b4e1c96 to wi5-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi5-20261221-2-7b4e1c96
  - 前缀匹配让覆盖/未声明检查在条目内部失效：`/checks/*`（fixed）与 `/facts/*`（watched）都是 2 段维度，按「pattern 段数 ≤ pointer 段数」会匹配任意后代叶子（如 `/checks/0/新键`、`/facts/0/新键/更深`）；most-specific 没有更长维度时它们即被接受，`classifyChange` 也不会记为 undeclared。这与 Goal「新字段未声明即失败」及 Phase 2 Exit「注入字段失败」矛盾（只有顶层注入会失败）。请给条目级维度声明「仅子树根/不参与叶子覆盖」的显式角色（如 `subtree: true` 或独立 `coversLeaves: false`），并规定测试至少在顶层与每个通道条目内各注入一个未声明键。
  - `pairKeys.facts` 的取值未写进计划：Phase 2 只说「pairKeys 覆盖 checks/facts」。取缺省 `['id']` 时，身份字段变化（value/derivedFrom/state 等）表现为 removed+added，落在 `/facts/*`（watched）；取 `(subject,kind)` 时同一变化会配对成 `/facts/*/value`（fixed），每次 measured 值变化都要求 owner-doc 修订。两种语义相反，且 §2.2/§7 规定 measured 值不应被冻结。请写明确切的 facts pairKeys，并据此统一 `/facts/*/value` 的分组；若保留 fixed，必须给出与 §2.2/§7 相容的理由。
  - 控制流顺序不可执行且漏掉投影错误：步骤写「渲染并打印文本与 `门禁阻塞项` → 计算 `decision`」，但 `门禁阻塞项` 的值来自 `decision`；也未说明 `projectionError`（当前在文本后 exit 2）在新流程中的位置，以及账本缺失/非法时如何先打印文本再 exit 2（Phase 2 Proof 要求文本保留）。请写成可执行顺序并逐段给出失败路径：构造 `knowledge` → `decision` → `finalReport` → 打印文本与门禁计数 → 加载/校验账本并 `assertCovered` → 写文件 → 按 `decision`（或投影错误）退出。
  - `/checks/*` 归 `fixed` 仍把契约与实例数据混在一起：check 条目数随模型数、装载失败与 `--extended` 变化（同一模型 control/extended 的条目集不同），fixed 会让这些正常变化都要求 owner doc 修订。请把「check kind 集合是契约」与「条目实例增删」分开（例如 kind 级 fixed、实例增删 watched/free），并说明 extended 模式为何不需要修订。
- dispatch review #review-wi5-20261221-3-2c6f9e13 to wi5-reviewer
- 2026-12-21：iteration 3，共识 reject #review-wi5-20261221-3-2c6f9e13
  - 声明缺少 `subtree` 归属，真实报告仍无法通过覆盖检查：文法默认精确匹配，只有 `subtree: true` 才覆盖子孙，但 Phase 2 的维度列表没有为 `/summary`、`/facts/*/value`、`/checks/*/assumptions`（以及非空的 `/facts/*/derivedFrom`）标注 `subtree`。真实报告中的 `/summary/checks/applicable`、`/checks/0/assumptions/0`、`/facts/0/value/states` 都比模式深一段，`assertCovered` 会报未声明，Phase 2 Exit「真实报告通过」无法达成。请在声明中逐个写明哪些维度是 `subtree: true`（或改用精确子维度），并让真实报告测试显式断言这些嵌套指针被覆盖。
  - 账本加载没有放进 6 步控制流：步骤 (2) 直接引用 `ledger`，但加载与 `defineLedger` 校验发生在何时未写；若在打印文本前加载，账本缺失/非法会先 exit 2，Phase 2 Proof「exit 2 且文本仍在」就不成立。请把加载与校验明确放到步骤 (1) 之后、步骤 (2) 的 `try` 内（或把错误延迟到文本打印后），并写清缺失/JSON 非法/`defineLedger` 失败三种诊断。
  - `reason` 归 `free` 与工具契约不符：check 的 NA/VAC reason 与 fact 的 unprovable reason 是 owner doc §6 登记的封闭分类 token（`toKnowledgeReport` 对未登记 reason 直接抛错），不是自由文本；归 `free` 等于声明改类无需 owner doc 修订。请把它们归 `fixed`（或 `watched` 并给出 carrier 与理由），并保持与 §7「free = 命名/散文/等价项顺序」一致。
- dispatch review #review-wi5-20261221-4-8e1a4d72 to wi5-reviewer
- 2026-12-21：iteration 4，共识 pass #review-wi5-20261221-4-8e1a4d72
  - 覆盖：`subtree: true` 已落在 `/summary`、`/facts/*/value`、`/facts/*/derivedFrom`、`/checks/*/assumptions`；真实报告的 `/summary/checks/applicable`、`/facts/0/value/states`、`/checks/0/assumptions/0` 均被覆盖，`/checks/*` 保持精确，未知条目键仍未声明。
  - 控制流：文本先打印；`loadLedger()`（模块相对路径 + JSON.parse + defineLedger）位于 try 内；缺失/解析失败/声明非法三种诊断固定且 exit 2、不写文件。
  - 规则映射：`approx` 与 `reason` 均 fixed（§6 分类 token）；`free` 仅剩 `message`、`witness` 与 fact 散文；`watched` 的 carrier 要求 subject 匹配且确有新/变信息。
  - 配对：`pairKeys` 明确 `{checks:['subject','id'], facts:['subject','kind']}`；同一输入范围已记录。剩余为已登记的配对/嵌套 subject 残余风险，不阻塞冷启动执行。

## Verification

- pass test wi5-executor-20261221-1 exit=0 payload=d28f73574808b263e95e05eb1cd6495b4c1fcd7c1d3c4eba4ee8a634c08304a6
- pass doc-hygiene wi5-executor-20261221-2 exit=0 payload=d28f73574808b263e95e05eb1cd6495b4c1fcd7c1d3c4eba4ee8a634c08304a6
- evidence test: `node --test tools/tests/freedom-ledger.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/knowledge-report.test.mjs` → 96 tests / 96 pass / 0 fail.
- evidence doc-hygiene: references 84 active docs；timeliness 72 docs；garbled 5 candidates / 4 likely（诊断模式，exit=0）。
- evidence real-corpus: erp 107/107 模型以 `--report` 运行，无账本覆盖失败（无 exit 2）；`--report` 报告经 `assertCovered` 通过。
- payload d28f73574808b263e95e05eb1cd6495b4c1fcd7c1d3c4eba4ee8a634c08304a6 base=72834c8ba1e6cba1cfa4523fc3259f0250e229af paths=["docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1515-wi5-freedom-ledger-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/freedom-ledger.mjs","tools/freedom-ledgers/fsm-check.json","tools/fsm-check.mjs","tools/tests/freedom-ledger.test.mjs","tools/tests/fsm-check-report.test.mjs"]

## Closure

- dispatch audit #audit-wi5-20261221-1-4b7d1e83 to wi5-auditor
- accepted #audit-wi5-20261221-1-4b7d1e83: WI5 closure audit PASS - freedom-ledger kernel and fsm-check integration independently re-verified: 96/96 tests, doc-hygiene exit 0, 107/107 erp reports valid and covered, ledger fail-closed only under --report, §7 pointer link-only, exactly 9 declared paths payload=d28f73574808b263e95e05eb1cd6495b4c1fcd7c1d3c4eba4ee8a634c08304a6 ownership=whole-files
  - re-ran `test`: `node --test tools/tests/freedom-ledger.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/knowledge-report.test.mjs` → 96 tests / 96 pass / 0 fail.
  - re-ran `doc-hygiene`: references 84 active docs; timeliness 72 docs; garbled diagnostic 5 candidates / 4 likely, exit=0 (encoding not claimed clean).
  - real report: `node tools/fsm-check.mjs --report _tmp/wi5-audit/r.json <erp xdef> <erp model>` → exit 1 (model FAIL P3), not 2; report validates as knowledge-report-v1; printed `门禁阻塞项: 1` = gateDecision(report).blocking.length.
  - corpus: all 107 erp models with `--report` → exit0=45 exit1=62 exit2=0; 107/107 reports validate and pass assertCovered.
  - control flow: missing / JSON-invalid / declaration-invalid ledger → exit 2 with the fixed diagnostics, text already printed, no report file; without `--report` the same missing ledger is not read (exit 1 unchanged); ledger path resolves module-relative from a foreign cwd.
  - ledger substance: defineLedger rejects every declared invalid shape (17 probes); default exact matching vs `subtree: true`, `*` one segment, RFC 6901 escapes, most-specific and equal-length ambiguity; pairKeys checks=(subject,id) facts=(subject,kind); fixed-needs-owner-doc / free-flipped-gate / watched-not-visible (subject-matched new/changed carrier) all probed; assertCovered accepts the real report and rejects injected check/fact keys.
  - ownership: snapshot reproduces payload d28f73574808b263e95e05eb1cd6495b4c1fcd7c1d3c4eba4ee8a634c08304a6 base=72834c8ba1e6cba1cfa4523fc3259f0250e229af paths=9 (the 9 declared files); tools/tests/corpus-inventory.test.mjs and tools/tests/fixtures/corpus-inventory.json are worktree-dirty but unstaged and excluded.
  - docs: roadmap diff = only the M1-WI5 checkbox; log diff = +7/-0 single insertion; owner doc §7 = +2 lines (blank + link-only pointer).
  - plan-status --check: receipt integrity PASS before this receipt; after this receipt → receipt integrity PASS, delivery-ready, exit=0.
  - process note: the roadmap tick was written at 15:56:00 before this independent acceptance and the plan text was corrected at 15:56:38; the record now states the tick exists and attributes it to the coordinator, so the record is accurate about state, though the tick-before-acceptance ordering deviates from the guide.

## Deferred But Adjudicated
