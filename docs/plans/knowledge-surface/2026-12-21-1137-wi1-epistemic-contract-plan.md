---
status: active
mission: knowledge-surface
work-item: M0-WI1
verify: [doc-hygiene]
---

# 2026-12-21-1137-wi1-epistemic-contract-plan M0-WI1 认识论契约落地：规范定稿 + 信封 schema + owner doc 登记

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M0-WI1；设计权威 `docs/design/knowledge-surface-epistemics.md`
> Related: `docs/design/fsm-proof-toolchain.md` §8（既有 `check-report-v1` check 通道）、`docs/design/model-check-ingestion.md`（既有 check-report → 知识对象投影）

## Current Baseline

- `docs/design/knowledge-surface-epistemics.md`（140 行，本 roadmap 的 owner doc，未跟踪新文件）已给出 §1 两种失败模式、§2 四类认识论类别与准入测试、§3 归类判据、§4 报告信封草案、§5 消费规则、§6 现有产物归类、§7 自由度账本、§8 吸引子框架、§9 非目标。缺口：§4 只有字段清单，没有封闭键 schema（必填/可选/枚举/身份/排序/序列化/校验/兼容规则）；§2–§5 仍是说明性散文，没有可验收的规范条款。
- 既有 check 通道契约（`docs/design/fsm-proof-toolchain.md` §8 `check-report-v1`）：顶层 `{schema, domain, models[], summary}`；per-check `{id, verdict, reason?, approx?, polarity?, witness?, message}`；verdict 封闭四态 `PASS | FAIL | NOT-APPLICABLE(reason) | VACUOUS-BY-CONSTRUCTION(reason)`；approx 封闭三值 `exact | over | under`；polarity 封闭二值 `safety | reach`；witness 仅在 FAIL 且 polarity=reach 时为 candidate-counterexample。
- 真实 legacy 产物（`analyzed/erp-orm/check-reports/state-machine-proofs.json`，实测）：顶层 `{_generated, models[], summary}`；107 个 model（`file`/`bean` 全唯一；`states`/`transitions`/`checks[]` 取值高度重复）；1070 条 check、只有 10 个唯一 `id`（同一 `P1` 在 107 个 model 中重复，`(file,id)` 唯一 1070）；check 行 `{id,label,status,detail}`（实测 `label===id` 1070/1070，`detail` 空 784 条）；summary `{total:107(models), pass:787, fail:64, na:213, vacuous:6, loadFailures:0}`。同一 id 在不同 model 下语义不同，model 身份只在包装层。
- 知识对象摄取面（`docs/design/model-check-ingestion.md`）：已拥有 check-report 与 MC findings → `model-check-result` 的对象投影（provenance.sourcePath 逻辑 id、内容哈希身份、status 保持原生量纲）。再定义一份 legacy→v1 字段映射会形成第二份事实面。
- 登记现状：`docs/design/knowledge-surface-epistemics.md` 未登记在 `docs/design/README.md` 的 Domain Design Sets；`docs/index.md` 没有指向该 owner doc 的路由行；`docs/design/fsm-proof-toolchain.md` §8 与 `docs/design/model-check-ingestion.md` 未交叉引用分类权威（一个事实一个面：应链接而不重述）。
- 必须先裁决的歧义（否则 WI2 无法逐条标类）：
  1. §6 把 `unprovable` 当类别标签用，但四类封闭集里没有它；它是第五类、`measured` 的限定，还是 check verdict 的别名？
  2. §4 要求「id 由内容派生」，而 check-report-v1 的 check id 是语义 id（`P1`/`C0`/`MC-01`）且在真实产物中跨 model 重复——两者如何共存？
  3. §4 说「信封是增量的：只有 checks 的旧报告仍然合法」，但没说 v1 报告里四个通道是否必填、旧报告是否要被 v1 重新校验。
- 工作区：main checkout。`docs/design/knowledge-surface-epistemics.md`、`docs/roadmaps/knowledge-surface-roadmap.md`、`docs/plans/knowledge-surface/` 是未跟踪新文件；同时存在他人在途改动（runtime 工具链、knowledge-query `runtime-corpus` 等），不属于本计划，不得触碰。
- 验证基线（`docs/context/project-context.md`）：doc hygiene 三命令。本次实测 exit=0（references：84 active docs / local 552；timeliness：72 docs 无 findings；garbled：177 文件、5 候选、4 likely garbled，诊断模式）。执行时以实测为准，不得照抄历史结论。

## Goals

- 把 §2–§5 定稿为可验收的规范条款：类别封闭集、准入测试的机器可读证据、归类程序、消费方义务全部写成 MUST/MUST NOT。
- 给 §4 增加封闭键 schema 段：顶层与四通道、每条目字段（必填/可选/枚举）、身份派生、稳定排序、规范序列化、校验规则、与 legacy `check-report-v1` 的兼容立场。
- 把 `docs/design/knowledge-surface-epistemics.md` 登记为 owner doc：`docs/design/README.md` 行、`docs/index.md` 路由行、以及 `fsm-proof-toolchain.md` §8 与 `model-check-ingestion.md` 的链接式交叉引用。
- 消除 Baseline 列出的三处歧义并留证（Decision 条目，含备选与残余风险）。

## Non-Goals

- 不改任何工具代码（WI3 起才实现共享报告模块）；本计划只产出规范与登记。
- 不对现有产物逐条标类（那是 WI2）；本计划只保证规范足以支持 WI2。
- 不新建 JSON Schema 文件或校验器；schema 段是规范文本（与 `fsm-proof-toolchain.md` §8 同形态），机器校验在 WI3 落地。
- 不定义 legacy `check-report-v1` → v1 的字段级适配器：KMS 摄取投影已由 `model-check-ingestion.md` 拥有，v1 只声明兼容立场与 model 身份的可承载性（见 Phase 2）。
- 不实现门禁、自由度账本、事实提取器（WI4–WI7）。
- 不触碰 `docs/archive/`、不移动任何文件、不改 roadmap 以外的在途文档。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md`（主 owner；类别与信封的唯一权威）、`docs/design/fsm-proof-toolchain.md` §8（check 通道既有契约）、`docs/design/model-check-ingestion.md`（摄取面）
- Skill Selection Basis: none apply（纯规范/文档收敛，无 git/office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25；无外部服务、无 LLM、无数据库。
- 无数据迁移；rollback = 还原文档编辑。
- Verification key bindings（from `docs/context/project-context.md`）：
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`
- 工作区约束：main checkout 是执行面；他人在途未跟踪/已修改文件不属于本计划，不得编辑、不得纳入交付。`docs/logs/2026/12-21.md` 是与他人并发编辑的 append-only 共享面：每次编辑前重读，只插入自己的条目，保留他人条目。

## Phase 1 — 规范条款定稿（§1–§5）

Targets: `docs/design/knowledge-surface-epistemics.md`
Skill: none

- [x] Decision：`unprovable` 不是第五类。规范写死：四类封闭集是 `proved | measured | heuristic | judged`；`unprovable` 是 `measured` 条目的限定（`state: unprovable` + 必填 `reason`），或 check 的 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` verdict 加 reason。工具可以打印自己的 `unprovable` 字样，但信封里必须归为 `measured` 并带原因。备选：设为第五类（被否：破坏 §2 封闭表与消费规则）；当作 verdict 别名（被否：混淆通道与类别）。残余风险：legacy 文本输出的 `unprovable` 需 WI2 人工映射。
- [x] Decision：`proved` 与 `approx` 的关系。`proved` 断言「从声明的封闭结构、以可复现的机械过程推导，假定已枚举」；`approx ∈ {exact, over, under}` 是同一类别的诚实度轴，不是类别。只有 `proved ∧ exact` 是门禁级；`over`/`under` 仍属 `proved`。按 §8：`witness` 只出现在 FAIL 且 `polarity=reach`；`approx=over` 时标注 candidate-counterexample（可能伪报），`exact`/`under` 时是 counterexample。§2.1 第 3 条按「机械过程、无抽样/阈值/模型调用/人工评分」解释，抽象精度由 approx 声明，不得用 approx 给 `measured` 贴金。
- [x] Decision：通道与类别（仅约束 **v1 新产出**）。`checks → proved`、`facts → measured`、`signals → heuristic`、`judgments → judged`；v1 条目必须显式 `epistemic` 且等于通道类别。一个无法满足 `proved` 准入的结论不得作为 v1 check 产出，应进 facts/signals/judgments（迁出阻塞面但保留可见性）。§6 中当前以 check 形态存在、却标为 `measured`/`unprovable` 的行是 **WI2 待纠正的 legacy 例外**：本计划在 §6 表后加一句登记该事实，并要求纠正只能由产出工具的 owner doc 修订完成；任何消费方不得改写类别（§5）。legacy 报告不做 v1 归一化，因此不会被断言为 `proved`。
- [x] Fix：§2 类别表上方加封闭集声明与「类别只能由 owner doc 登记/修订」；每类补一段「机器可读证据字段」（proved: verdict+witness+assumptions；measured: value+scope+provenance+state；heuristic: score+confidence+reason+suggests；judged: verdict+actor+rationale+inputs+observedAt）。
- [x] Fix：§3 归类判据改写成可执行程序：从最强类开始、第一个通过即停；「范围」规则显式化（同一检查在不同 scope 可不同类，scope 必须写在条目上）；升级/降级是 owner doc 的显式修订并留假定账本记录；禁止消费方改类。
- [x] Fix：§5 消费规则逐消费方写成 MUST/MUST NOT：门禁（只阻塞 `proved ∧ exact ∧ 非空 checks` 中的 `FAIL`；零输出不是通过；非 exact 永不阻塞）、AI（读 facts/signals，引用 judgments 不得改写）、人（拥有 judgments 与假定复核）、KMS（四类都摄取，`epistemic` 进对象体，可按类查询）、任何消费方不得升级类别。
- [x] Proof：`node tools/check-doc-timeliness.mjs` 对修改后的 owner doc exit=0（无日期标题/变更记录/过去时叙述）。

Exit Criteria:

- [x] §1–§5 每条规则都能被 WI2 当作标类依据引用（无「视情况而定」的未决项）；三处歧义都以 Decision 条目裁决并写入文档。
- [x] 既有小节编号不变（只在原编号内改写或追加子节），无 § 引用失效。
- [x] 文档仍是当前时态规范，无 changelog/日期段。
- [x] `docs/logs/` 更新由 Phase 3 统一完成（本 Phase 无独立日志；决策已在计划与文档中留证）。

## Phase 2 — 信封 schema 段（§4.1–§4.4）

Targets: `docs/design/knowledge-surface-epistemics.md`
Skill: none

- [x] Add：§4.1 顶层与通道（封闭键）。`{ schema, domain, checks[], facts[], signals[], judgments[], summary }`：`schema` 常量 `knowledge-report-v1`；`domain` 非空字符串；四通道在 v1 报告中必须存在（可为空数组）；`summary` 是派生值且必须与重算一致（checks 按 verdict 计数 + applicable = PASS+FAIL；facts/signals/judgments 为长度），不一致即非法报告。报告体不得含时间戳（judgment `observedAt` 除外，见 §4.2）。
- [x] Add：§4.2 条目契约。逐字段列出必填/可选/枚举：
  - `check: { id, subject, verdict, message, epistemic, reason?, approx?, polarity?, witness?, scope?, assumptions?[] }`；`subject` 必填（被判定对象，如 model 文件；同一 `id` 在不同 subject 下是不同的 check，唯一性为 `(subject,id)`）；`epistemic` 必填且为 `proved`；`reason` 在 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 时必填；`approx?` 可选、**无默认值**（缺省时门禁按非 exact 处理并产出 `missing-approx` 事实，见 Decision）；`assumptions` 在 `approx: exact` 时必填（显式 `[]` 表示「已枚举且为空」，字段缺失表示未枚举 → 非法）；`witness` 仅 FAIL ∧ polarity=reach。
  - `fact: { id, kind, subject, epistemic, value, provenance, derivedFrom[], state?, unit?, scope?, reason? }`；`epistemic` 必填且为 `measured`；`value: null` 当且仅当 `state: absent`；`state ∈ {present, absent, unprovable}`，`unprovable` 必带 `reason`。
  - `signal: { id, kind, subject, epistemic, score, confidence, reason, provenance, suggests[] }`；`epistemic` 必填且为 `heuristic`；禁止 `PASS`/`FAIL` 判定词；`suggests[]` 引用被服务的决策或条目 id。
  - `judgment: { id, question, verdict, epistemic, actor, rationale, inputs[], observedAt }`；`epistemic` 必填且为 `judged`；`observedAt` 来自输入记录而非时钟（保证字节可复现）。
- [x] Decision：check `approx` 缺省语义。备选：(a) 缺省 `exact`（被否：把未声明的近似当门禁级，正是过度固化）；(b) 缺省 `under`（被否：伪造一个具体近似方向）；(c) 缺省无值，门禁视为非 exact 并同时产出 `missing-approx` 事实（选中：不伪造精度、保持可见、WI4 收窄门时可据此迁移）。残余风险：旧检查在 WI4 后可能不再阻塞，故 `missing-approx` 必须进入可见事实面。
- [x] Add：§4.3 身份、排序、序列化。
  - `check.id` 保持工具登记的语义 id（`P1`、`C0`、`MC-01/<code>`），由 `subject` 命名空间化；§4 既有「id 由内容派生」稳定性规则显式限定为 `fact`/`signal`/`judgment`。
  - `fact/signal/judgment.id` = `<prefix>-<hex16>`，`prefix ∈ {fact, signal, judgment}`，`hex16 = sha256(canonicalJson(identityFields))[0:16]`（64 bit，避免 KMS 全局去重时 48 bit 的生日碰撞）。
  - 身份字段集按通道声明（排除 `id`、`epistemic`、序数与自由文本/时间）：fact = `{kind, subject, value, unit, scope, state, derivedFrom}`；signal = `{kind, subject, score, confidence, suggests}`；judgment = `{question, verdict, actor, inputs}`。同一 id 的两条目若自由文本（message/reason/rationale）不同，报告非法（身份碰撞不得静默去重）。
  - `canonicalJson`：对象键按 UTF-8 字节序升序；无空白分隔符；字符串 JSON 转义、数字按 JSON 数值（禁 NaN/Infinity）；集合型数组字段（`derivedFrom`、`inputs`、`suggests`）去重后升序，其余数组保持声明顺序。哈希输入即该规范串的 UTF-8 字节。
  - 排序：checks 按 `(subject, id)`；facts/signals 按 `(subject, kind, id)`；judgments 按 `(question, verdict, id)`；字符串比较为 UTF-8 字节序。
  - 序列化：JSON UTF-8、LF 结尾、2 空格缩进、对象键按本规范声明顺序、无尾随空白；同一输入重跑字节一致。
- [x] Add：§4.4 校验、兼容立场与 worked examples。
  - 非法条件清单：未知键、同通道 `(subject,id)` 或 id 重复、枚举越界、summary 不一致、`value:null` 无 `state:absent`、`exact` 无 assumptions、heuristic 含判定词、epistemic 与通道不符、id 与其身份字段重算不符。
  - 兼容立场（Decision）：legacy `check-report-v1` 继续由其 owner doc（`fsm-proof-toolchain.md` §8）定义并保持合法；`knowledge-report-v1` **不**对 legacy 文档做重新校验或字段归一化。消费者必须同时接受两种格式；任何转换都是具名适配器并由 owner doc 拥有（现有 check-report → 知识对象投影归 `model-check-ingestion.md`，本文只链接）。v1 的 `check.subject` 正是为未来适配器保留 model 身份而设；本文不定义该适配器，也不为 legacy 条目断言 `epistemic`。备选：在 v1 内归一化（被否：1070 checks 仅 10 个唯一 id、model 身份丢失、summary 的 `total` 是 model 数、且会违反 §5 改类）。
  - Worked examples（写在 §4.4，作为规范的可执行示例）：(1) 一个四通道混合报告片段，逐字段标注必填/派生/排序；(2) 对真实 legacy 产物做一个只读的投影演算示例（`subject=file`、`id` 逐字、`verdict=status`、`message=detail`、`reason=detail`（NA/VAC）、`approx` 缺省、`epistemic` 不赋值），并注明它只是演示 v1 可承载 model 身份，不构成适配器规范。
- [x] Proof：用真实 legacy 产物做一次只读演算（node 一次性脚本，不落代码），核对：107 个 subject、1070 条 check、`(subject,id)` 唯一 1070、`label===id` 1070/1070、NA/VAC 的 `detail` 非空（若为空则记录为投影损失）；把命令与计数写入 `## Verification` 的 `- evidence` 行（review/execution 回执区不可写）。

Exit Criteria:

- [x] §4 的字段清单与 §6 归类表、`fsm-proof-toolchain.md` §8、`model-check-ingestion.md` 的对象字段无矛盾（逐项对照记录在 `## Verification` evidence 行）。
- [x] legacy `check-report-v1` 仍合法且不被 v1 重校验；v1 不声称 legacy 报告是 v1 报告。
- [x] 身份/排序/序列化规则足以让 WI3 直接实现，无需再次裁决（哈希输入 = §4.3 的 canonicalJson）。
- [x] `node tools/check-doc-timeliness.mjs` exit=0。

## Phase 3 — owner doc 登记、交叉引用与收尾

Targets: `docs/design/README.md`、`docs/index.md`、`docs/design/fsm-proof-toolchain.md`、`docs/design/model-check-ingestion.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`docs/design/README.md` Domain Design Sets 增一行 `knowledge-surface-epistemics.md`（一句话职责 + 指向 roadmap 的执行面）。
- [x] Add：`docs/index.md` Read This First 表增一行路由（例如「Classify derived knowledge / define a report envelope」→ `docs/design/knowledge-surface-epistemics.md`）。
- [x] Fix：`docs/design/fsm-proof-toolchain.md` §8 的 check 键集增补 `assumptions?[]`（additive；`exact` 的假定枚举要求原本无字段承载），并在 §8 末尾加一句链接式交叉引用（check 通道的类别与信封外层归 knowledge-surface-epistemics；不重述规则）。
- [x] Add：`docs/design/model-check-ingestion.md` 加一句链接式交叉引用（摄取对象的 epistemic 类别权威在同一 owner doc；投影仍由本文拥有）。
- [x] Proof：`doc-hygiene` 三命令实测 exit=0；`check-docs-garbled` 为诊断模式时记录候选数（本次基线 177 文件、5 候选、4 likely garbled），不宣称编码干净。
- [x] Proof：`node tools/plan-status.mjs --roadmap docs/roadmaps/knowledge-surface-roadmap.md` 可读（14 项，WI1 勾选由协调者在验收后执行）。
- [x] Add：`docs/logs/2026/12-21.md` 追加一条当日条目（reverse chronological：编辑前重读，插在 H1 之后、只写自己的段落，保留并发条目）。只写决策级信息，不重述计划进度。

Exit Criteria:

- [x] 三个入口（design README、docs index、两个 owner doc）都能一步路由到分类权威；无规则复制。
- [x] `doc-hygiene` 三命令 exit=0 并记录在 `## Verification`。
- [x] `docs/logs/` 条目已落地（决策级，未覆盖他人条目）。
- [x] Roadmap WI1 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI1）。

## Execution

- Executor: wi1-executor

## Draft Review Record

- dispatch review #review-wi1-20261221-1-7d3a91c4 to wi1-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi1-20261221-1-7d3a91c4
  - blocking：Phase 2「Add：§4.2 条目契约」内部自相矛盾：同一句先写 `approx` 缺省 `exact`，随即写「因此改为缺省 `under`」，而同 Phase 的 Decision 条目最终选 (c)「缺省无值」。三种默认语义并存，执行者无法确定 §4.2 字段表该写哪一个。请改为引用该 Decision 的结论（`approx?` 可选、无默认、门禁按非 exact 处理并产出 `missing-approx` 事实），删掉 `exact`/`under` 两句。
  - blocking：Phase 2「Add：§4.4 校验与兼容」的 legacy 归一化与真实产物及本计划自己的校验规则冲突，Exit Criteria「旧 check-report-v1 在 schema 下仍合法」不可达：`analyzed/erp-orm/check-reports/state-machine-proofs.json` 有 107 个 model、1070 条 check、仅 10 个唯一 id（`P1` 等在 107 个 model 中重复），check 行为 `{id,label,status,detail}`，顶层无 `schema`/`domain`，summary 为 `{total,pass,fail,na,vacuous,loadFailures}`；而 §4.3/§4.4 规定重复 id、未知键非法，§4.2 要求 `verdict`/`message`，§4.1 要求四通道与可重算 summary，归一化却只补四通道、逐字保留 check 字段、不伪造 summary，也没有 model 字段承载 `<bean>`。请明确 `models[]→checks[]` 映射与 model 的承载字段、id 的 model 命名空间、`status→verdict` 与 `label/detail→message` 映射、summary 重算或豁免、`schema`/`domain` 补齐，并把至少该真实产物列为兼容基线。
  - blocking：Phase 2 §4.2 规定 `approx: exact` 时 `assumptions` 必填且非空，但 `docs/design/fsm-proof-toolchain.md` §8 的 check 键集没有 `assumptions` 字段，legacy 报告不可能携带；§4.4 又要求 check 字段逐字保留，于是任何显式 `exact` 的旧 check 都非法。请给出 legacy 规则（例如归一化注入 `assumptions: ["legacy: unstated"]`，或对 legacy 豁免该必填），且不得改变 verdict。
  - blocking：Phase 1「Decision：通道与类别一一绑定」与 owner doc §6 冲突：§6 把 fsm-check 语义 findings 标为 `measured`/`unprovable`（真实产物中就有「S 表达式解析+语义」这类 check id），本 Decision 却要求 `checks→proved` 且不满足 proved 的条目必须迁出；同时 §4.4 把所有 legacy check 归一化为 `epistemic: proved`，等于消费方改类，违反 §5「没有任何消费方可以自行升级类别」。§6 的归类审计属 WI2，不在本计划范围。请把 §6 的 `measured`/`unprovable` check 行显式标为待迁移 legacy 例外（或在本计划同步修订 §6），并禁止归一化把 `measured` 条目断言为 `proved`。
  - blocking：Phase 2「Proof」要求把逐字段走查「写在计划的 Draft Review 或执行记录里」：`## Draft Review Record` 与 `## Execution` 都是 append-only 回执区（前者由 reviewer 写，后者只接受 Executor 行），执行者无法合法落笔；写进聊天又违反 file-in/file-out。请指定合法承载面，例如 owner doc §4.4 的 worked examples，或单独的 `docs/analysis/` 记录。
  - note：§4.3 让 `check.id` 保持语义 id，但 §4 既有稳定性规则写「id 由内容派生」；请显式限定旧句只适用于 fact/signal/judgment，避免 owner doc 自相矛盾。
  - note：Phase 1 Decision 2 的「over/under 必须在 `witness` 标注 candidate-counterexample（reach 极性）」比 §8「witness 仅 FAIL 且 polarity=reach」更宽；请按 §8 限定。
  - note：§4.3 的 `<sha256(canonical identity fields)[0:12]>` 未定义 identity 字段的规范编码（键序、数组顺序、分隔符）；既然 Exit Criteria 声称 WI3 可直接实现，请明确哈希输入即 §4.3 的规范 JSON 序列化。
  - note：Phase 3 Targets 含 `docs/logs/2026/12-21.md`，而 Baseline 要求不触碰他人在途改动；请说明日志只追加、编辑前重读。
  - note：本次实测 doc hygiene：`check-doc-references` exit=0、`check-doc-timeliness` exit=0、`check-docs-garbled` exit=0（177 文件，5 候选，4 likely garbled）；Phase 3 应记录候选数，不宣称编码干净。
- dispatch review #review-wi1-20261221-2-a4c9e2b7 to wi1-reviewer
- 2026-12-21：iteration 2，共识 pass #review-wi1-20261221-2-a4c9e2b7
  - evidence：5 个 blocking 全部复核通过（approx 无默认 + Decision (c)；legacy 不归一化/不重校验；assumptions 仅 v1 exact + §8 增字段；§6 登记为 WI2 legacy 例外；worked examples 落 §4.4 + Verification evidence）；5 条 note 也已落实。
  - note：Current Baseline 第 17 行的「file/bean/states/transitions/checks[] 全唯一」与实测不符：file 与 bean 各 107/107 唯一，但 states 仅 8 种、transitions 仅 12 种、checks[] 仅 22 种；建议改为「file/bean 全唯一」并保留其余实测计数。
  - note：§4.3「同一 id 的两条目若自由文本不同即非法」与 §4.4 非法条件「id 重复」「id 与其身份字段重算不符」需显式限定为 fact/signal/judgment；check 的唯一性是 `(subject,id)`（§4.2 已写明），否则 107 个 model 复用 `P1` 的合法 v1 报告会被自身规则判非法。
  - note：§4.2 把 `scope` 标为可选，但 §3 要求「范围必须写在条目上」；请补一条校验规则（类别随 scope 变化时 `scope` 必填），否则 WI3 仍要自行裁决。
  - note：§4.4 worked example 的 legacy 投影把 NA/VAC 的 `reason` 映射为 `detail`，但实测 104 条 `NOT-APPLICABLE` 的 `detail` 为空，投影出的 `reason` 也为空，按 §4.2 不是合法 v1 条目；请在示例中显式标注该投影损失。
  - note：§4.1 的 `summary` 只写「checks 按 verdict 计数」，未钉死各计数键名（`PASS/FAIL/NA/VAC` 或 `pass/fail/na/vacuous`）；封闭键 schema 需要明确键集，否则 WI3 仍要裁决。
  - note：Phase 2 Proof 把命令与计数写入 `## Verification` 的 `- evidence` 行；这不是该回执区已定义的 pass 行形式，请明确它只是证据行（plan-status 忽略），或改为 pass 行/日志记录。

## Verification

- pass doc-hygiene wi1-executor-20261221-1 exit=0 payload=4de9e2999fba17666a5f3fd08e4536bec09e4a3e30f43d75d282f1c3f82311dd
- evidence doc-hygiene：`node tools/check-doc-references.mjs` exit=0（84 active docs；local 559 / external 22 / example 99 / source 1 / optional-source 1）；`node tools/check-doc-timeliness.mjs` exit=0（72 docs，无 pattern findings）；`node tools/check-docs-garbled.mjs` exit=0（诊断模式，实测 177 文件、5 候选、4 likely garbled + 1 needs review，均为既有文件，不宣称编码干净）。
- evidence plan-status：`node tools/plan-status.mjs --roadmap docs/roadmaps/knowledge-surface-roadmap.md` exit=0（14 项可读，0/14 done；WI1 勾选归协调者）。
- evidence legacy-projection：`node -e 'const r=require("./analyzed/erp-orm/check-reports/state-machine-proofs.json");const rows=r.models.flatMap(m=>m.checks.map(c=>({...c,file:m.file})));const u=x=>new Set(x).size;console.log(JSON.stringify({models:r.models.length,checks:rows.length,ids:u(rows.map(x=>x.id)),pairs:u(rows.map(x=>x.file+"|"+x.id)),labelEqId:rows.filter(x=>x.label===x.id).length,emptyDetail:rows.filter(x=>!x.detail).length,na:rows.filter(x=>x.status==="NOT-APPLICABLE").length,naEmpty:rows.filter(x=>x.status==="NOT-APPLICABLE"&&!x.detail).length,vac:rows.filter(x=>x.status==="VACUOUS-BY-CONSTRUCTION").length,vacEmpty:rows.filter(x=>x.status==="VACUOUS-BY-CONSTRUCTION"&&!x.detail).length}))'` → `{"models":107,"checks":1070,"ids":10,"pairs":1070,"labelEqId":1070,"emptyDetail":784,"na":213,"naEmpty":104,"vac":6,"vacEmpty":0}`；104 条 NA 的 reason 投影为空已按投影损失标注（§4.4）。
- evidence field-cross-check：§4.2 check 键集 = `fsm-proof-toolchain.md` §8 check 键集 + `{subject, epistemic, scope?, assumptions?[]}`，verdict/approx/polarity/witness 语义逐项一致（§8 的 `models[]` 包装在 v1 由 `subject` 承载 model 身份）；§8 `applicable = pass + fail` 与 §4.1 `summary.checks` 同名同义（v1 另钉死键集）。`model-check-ingestion.md` 的 status 原生量纲与 NA-reason 投影损失不矛盾：本文不重定义该投影，只链接（§4.4）。§6 表中以 check 形态存在的 `measured`/`unprovable` 行已登记为 legacy 例外。

- payload 4de9e2999fba17666a5f3fd08e4536bec09e4a3e30f43d75d282f1c3f82311dd base=7512decbcb5ea63218f05ba4ccb8ab88302c809c paths=["docs/design/README.md","docs/design/fsm-proof-toolchain.md","docs/design/knowledge-surface-epistemics.md","docs/design/model-check-ingestion.md","docs/index.md","docs/plans/knowledge-surface/2026-12-21-1137-wi1-epistemic-contract-plan.md","docs/roadmaps/knowledge-surface-roadmap.md"]

## Closure

- dispatch audit #audit-wi1-20261221-1-b8e5f1a2 to wi1-auditor
- accepted #audit-wi1-20261221-1-b8e5f1a2: M0-WI1 epistemic contract landed and independently re-measured: owner doc §1–§5 normative, §4.1–§4.4 closed-key envelope, registrations + link-only cross refs, all gates green payload=c04fd5c953f58ba937eaf9899b77566c28b49c4c3f0f01c0986b57e2eb863072 ownership=whole-files
  - payload: re-ran the read-only snapshot over the same 8 paths → c04fd5c953f58ba937eaf9899b77566c28b49c4c3f0f01c0986b57e2eb863072 with base fad94b39bcc1a43f445cd3daec1d7875acf6624c, exactly matching the recorded payload line
  - plan-status: `node tools/plan-status.mjs --check <plan>` exit=0, receipt integrity PASS; the only remaining reason was "independent closure acceptance required" before this receipt
  - legacy facts: re-measured `analyzed/erp-orm/check-reports/state-machine-proofs.json` → 107 models, 1070 checks, 10 unique ids, 1070 unique (subject,id), label===id 1070, empty detail 784, NA 213 with 104 empty detail, VAC 6; summary {total:107, pass:787, fail:64, na:213, vacuous:6, loadFailures:0}
  - worked examples: recomputed the doc's canonicalJson SHA-256 → fact-d680fc192b912da8, signal-ee37cdb0b2ae07fa, judgment-0efeecb76cc82f65; all three match
  - doc-hygiene: references exit=0 (84 active docs; local 559), timeliness exit=0 (72 docs, no findings), garbled exit=0 diagnostic only (177 files, 5 candidates, 4 likely garbled; no clean-encoding claim)
  - checklists: plan 32/32 boxes checked with zero unchecked items; roadmap has exactly one tick (M0-WI1) and 13 unchecked items
  - alignment: owner doc registered once in docs/design/README.md and once in docs/index.md; fsm §8 diff is additive `assumptions?[]` plus a link-only sentence; model-check-ingestion diff is a link-only cross reference; log diff is pure insertion that preserves existing entries
  - ownership: only the 8 declared paths carry mtimes inside this plan's window (12:09–12:14); in-flight runtime/analysis files remain at 06:50–11:31 and are absent from the payload
- dispatch audit #audit-wi1-20261221-2-c1f7d3e9 to wi1-auditor
- accepted #audit-wi1-20261221-2-c1f7d3e9: M0-WI1 re-verified after the concurrent merge/stash round: 7-path payload reproduced exactly, §8 carries each edit once on merged content, alignment docs and owner doc intact, duplicate log entry excluded payload=4de9e2999fba17666a5f3fd08e4536bec09e4a3e30f43d75d282f1c3f82311dd ownership=whole-files
  - history: the round-2 payload was recorded at HEAD=7512decbcb5ea63218f05ba4ccb8ab88302c809c (log: fad94b3 → 3e79690 merge → 1aa4341 → b2a6ed0 → 7512dec); during this audit a concurrent commit 5358ddb (consistency-report only) moved HEAD, touching none of the 7 payload paths; `git stash list` is empty, but dropped stash commit 2fb9c63 ("On main: wip: concurrent-session docs/knowledge-query changes…") remains an unreachable object, consistent with a consumed stash
  - ownership: the four restored tracked files are byte-identical to stash 2fb9c63 for those paths; the fsm working diff vs HEAD is exactly the two §8 edits; owner doc (348 lines, mtime 12:12) and roadmap (1 tick / 13 unchecked, mtime 12:14) are unchanged; the plan diff is only the payload/pass lines
  - §8: exactly one `assumptions?[]` in the check key line and exactly one cross-ref sentence at §8 end; merged WI9/WI4/WI14 content including `report.mjs` and the unprovable mapping is intact
  - owner doc: fact identity recomputed from the file's own canonicalJson → d680fc192b912da8 (matches)
  - log: the M0-WI1 entry appears twice and both copies are identical (added by b2a6ed0 and 7512dec); docs/logs/2026/12-21.md is not among the 7 payload paths
  - doc-hygiene: references exit=0 (84 active docs; local 580 / external 22 / example 101 / source 1 / optional-source 1), timeliness exit=0 (72 docs, no findings), garbled exit=0 diagnostic (193 files, 5 candidates, 4 likely garbled; no knowledge-surface file among candidates; no clean-encoding claim)
  - payload: re-ran the read-only snapshot at the recorded base over the 7 paths → 4de9e2999fba17666a5f3fd08e4536bec09e4a3e30f43d75d282f1c3f82311dd base=7512decbcb5ea63218f05ba4ccb8ab88302c809c, exactly matching the recorded line; at the new HEAD 5358ddb the tool prints 3882b0d9… because the base commit is hashed into the digest (tools/commit-plan.mjs), not because payload content changed
  - plan-status: `node tools/plan-status.mjs --check <plan>` exit=0, receipt integrity PASS, delivery-ready (Git payload check still required)
  - observation: the dropped stash also held 6 concurrent-session file edits (analysis/architecture/context/roadmaps READMEs, knowledge-query index.ts/walk.ts) that are not in the working tree; they remain recoverable from 2fb9c63 (outside this payload)

## Deferred But Adjudicated
