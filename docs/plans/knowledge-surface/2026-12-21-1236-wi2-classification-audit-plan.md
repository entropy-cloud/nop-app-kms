---
status: active
mission: knowledge-surface
work-item: M0-WI2
verify: [doc-hygiene]
---

# 2026-12-21-1236-wi2-classification-audit-plan M0-WI2 现有产物归类审计：逐输出标类、纠错、留证

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M0-WI2（deps: WI1）
> Related: `docs/design/knowledge-surface-epistemics.md` §2–§6（类别判据与现有产物归类）、`docs/design/fsm-proof-toolchain.md` §7/§8、`docs/design/wiki-generation-design.md`、`docs/design/model-check-ingestion.md`

## Current Baseline

- WI1 已交付并提交（`bfc6960`）：owner doc `docs/design/knowledge-surface-epistemics.md` 是分类唯一权威，四类封闭集、准入测试、归类程序、信封 schema §4.1–§4.4 均已定稿。
- §6 现有 10 行是**目标类别**，不是逐输出审计结果；其中至少三行已知不精确：
  1. `fsm-check 语义 findings` 写作 `measured / unprovable`——WI1 已裁决 `unprovable` 不是类别（它是 `measured` 的 `state` 或 check verdict + reason）。
  2. `MC findings` 写作 `measured（severity 是登记的策略判断）`——一行混装两类：一致性关系是事实，severity 等级是判断。
  3. `wiki-gen WG000–WG008` 写作「按 code 分：结构规则 proved，compileKey 漂移 measured」——没有逐 code 结论，且 gate 还产出 WG009（density，阈值型）。
- §6 的 10 行覆盖 9 个产物：roadmap 点名的 8 个（fsm-check、check-model-consistency、wiki-gen gate、ingest state、claims、acceptance、gap-registry/census/consistency-report、golden fixtures）+ `tools/knowledge-query/src/vecpack.ts` 的 identity 注释行。vecpack 行不在 roadmap 点名清单内，但已在 §6 登记，本计划必须给它明确处置（审计 / 具名 successor / 删除理由），不得静默删除或保留为目标口号。
- 八个点名词名产物的当前输出面（本计划必须逐条覆盖）：
  - `tools/fsm-check.mjs` + `tools/fsm-lib/report.mjs` + `tools/fsm-lib/evaluator.mjs`：C0/C0s、P1–P5（图穷举）、S 表达式语义、extended E1–E5（`--extended`，evaluator.mjs L314–318）、四态 verdict、`unprovable` 分型映射（WI9）、load-failure（WI14）、summary、退出码。
  - `tools/check-model-consistency.mjs`：MC-01..05 findings（`{check, severity, code, message, backlinks}`）、severityPolicy registry、coverage/checkCounts、退出码。
  - `tools/wiki-gen/lib/check.mjs` + `gate.mjs` + `claims.mjs`：WG000–WG009、severity error/warning、rework queue、exit 2。
  - `tools/ingest-pipeline/src/core/state.mjs`：`checkOrder` 抛错、state 加载/写入校验。
  - claims：`stale|conflict` 证据、无 ruling 时 exit 2、ruling 五值（`accepted|rejected|confirm|revise|retract`，见 `VALID_RULINGS`）。
  - acceptance：`acceptance.yaml` 的 `status: accepted`、S6 gate halt/verdict。
  - gap-registry / census / consistency-report：JSON 快照与计数。
  - golden fixtures：`tools/knowledge-query/tests/fixtures/golden-legacy.json` + `golden.test.ts`（`KQS_GOLDEN_UPDATE=1` 重生成）。
- **已知红（基线事实，不是本计划的工作）**：`cd tools/knowledge-query && node --test tests/golden.test.ts` 在 HEAD `bfc6960` 实测失败：`legacy routes match the frozen golden contract` → `legacy contract drift on health`，实际 `knowledgeObjects.configured: true` 而 fixture 为 `false`（执行时实测更正：`config.default.yaml` 的 knowledge-objects 段于 26271c8 引入，fixture 内容来自 3e75b65；原 `http.ts`/b24ba71 归因不成立，见审计记录 §9.1）。golden wire contract 是 `plan-first` 保护面（`docs/context/ai-autonomy-policy.md`）：本计划只读观测，**禁止**运行 `KQS_GOLDEN_UPDATE=1`，不改 fixture、不改 `http.ts`；该漂移登记为 finding 并交给具名 successor（见 `## Deferred But Adjudicated`）。
- 可用真实观测面：committed 报告 `analyzed/erp-orm/check-reports/state-machine-proofs.json`（107 模型 / 1070 checks / 四态 787-64-213-6）、`docs/reports/model-knowledge-ingestion/{consistency-report,gap-registry}.json`、`analyzed/*/acceptance.yaml`；可重跑套件 `pnpm -C tools/wiki-gen test`、`pnpm -C tools/ingest-pipeline test`、`node --test tools/tests/census.test.mjs`、`node tools/check-model-consistency.mjs --self-test`、`cd tools/knowledge-query && node --test tests/golden.test.ts`（只读，当前红）。执行者先确认命令真实存在（源码/`--help`），不得照抄历史日志。
- 工作区：main checkout，HEAD `bfc6960`；存在他人在途未跟踪文件（runtime 工具链、docs/analysis 记录等），不属于本计划。

## Goals

- 对每个被审计产物的**每条输出**给出：产出位置（file:line）、输出形态、消费者、是否阻塞、认识论类别、准入测试证据。
- 纠正 §6 的错误/混装类别，把 §6 重写为逐输出族登记表（每行带证据指针），而不是目标口号。
- 给 §6 的每一现有行一个明确处置：`audited`（带证据）/ `retained as successor-owned`（具名后继）/ `deleted`（理由）。不允许静默删除或无条件保留。
- 把详细审计证据落到 `docs/analysis/` 的具名记录，§6 只保留规范结论与指针（one fact, one surface）。
- 每个门禁消费面逐一登记它消费的类别，并核对 §5：非 `proved ∧ exact` 的输出不得成为阻塞面（`judged` 门如 acceptance 单独登记为合法例外）。

## Non-Goals

- 不改任何工具行为、门禁阈值、severity 策略或退出码（那是 WI4 精确门收窄与 WI5 自由度账本的范围）；本计划只做审计、登记与 owner doc 纠正。
- 不实现共享报告模块或信封（WI3）。
- 不迁移 legacy check 条目到 facts（§6 只登记待迁移例外，迁移是 WI4）。
- 不修复 golden fixture 漂移：不运行 `KQS_GOLDEN_UPDATE=1`、不改 fixture、不改 `http.ts`；只记录证据并交给具名 successor。
- 不新建 KMS 摄取、查询或校准面（WI8–WI12）。
- 不重分类已由其它 owner doc 拥有的领域语义（例如状态机何时正确）；只登记输出属于哪类知识。
- 不触碰 `docs/archive/`、不移动文件、不改在途文件。

## Task Route

- Type: `verification or audit work`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md`（§2–§6）、`docs/design/fsm-proof-toolchain.md`（§7 普查 / §8 报告）、`docs/design/wiki-generation-design.md`、`docs/design/model-check-ingestion.md`
- Skill Selection Basis: `git`（Phase 1 的只读历史查询 `git log`/`git blame`，不提交不改历史）；无 office/cua 工作。

## Infrastructure And Config Prereqs

- Node ≥ 25；无外部服务、无 LLM。erp/entropy 源仓只读；本计划不需要写它们。
- 无数据迁移；rollback = 还原文档编辑。
- Verification key bindings（from `docs/context/project-context.md`）：
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`
- 观测命令必须真实存在且执行时实测；测试套件若因他人在途工作变红，按 scoped 记录并说明归属，不得回退或触碰他人文件。

## Phase 1 — 证据盘点：逐输出建行

Targets: `docs/analysis/2026-12-21-1235-existing-output-classification-audit.md`
Skill: git（只读历史查询）

- [x] Add：新建审计记录，开头写清方法（从 §2–§3 的准入程序出发；每行必须含 producer、shape、consumer、blocks、class、evidence）。
- [x] Fix：逐个产物建行（每个产物一节，覆盖该产物全部输出形态）：
  - fsm-check：C0/C0s、P1–P5、S 语义、extended E1–E5、四态 verdict、`unprovable` 映射、load-failure、summary、退出码。
  - check-model-consistency：MC-01..05 finding 行、severity 等级、registry、coverage/summary、退出码。
  - wiki-gen：WG000–WG009 每 code、severity、rework queue、exit 2。
  - ingest state：`checkOrder` issue、StateError 各分支。
  - claims：stale/conflict 证据、无 ruling exit 2、ruling 五值。
  - acceptance：`acceptance.yaml` status、S6 halt、S6 verdict。
  - gap-registry / census / consistency-report：各计数与快照字段。
  - golden fixtures：冻结内容、比较结果、重生成开关（只登记，不执行）。
  - vecpack identity 注释：注释声称的 model+dim / embed_key / business key 是否被实现逐条检查（读 `src/vecpack.ts` 与相关测试）。
- [x] Proof：每行标注可复核证据：源码位置（file:line）、真实样本（committed 工件字段或测试断言名）、以及是否进入阻塞面（gate/exit/halt 的代码位置）。
- [x] Decision：对无法从代码或工件直接观测的行，登记 `state: unprovable` + reason（例如依赖 erp/entropy 运行时的输出），不得猜测。
- [x] Proof：运行并记录真实观测命令：`pnpm -C tools/wiki-gen test`、`pnpm -C tools/ingest-pipeline test`、`node --test tools/tests/census.test.mjs`、`node tools/check-model-consistency.mjs --self-test`、`cd tools/knowledge-query && node --test tests/golden.test.ts`（只读；记录当前红与完整 diff）。若某命令不存在或不支持，先查源码/`--help`，用真实存在的等价命令替换并记录理由。
- [x] Proof：只读复现 golden 红：记录命令、失败断言名、actual/expected 字段差异，以及 `git log`/`git blame` 归因证据（`src/http.ts` 与 fixture 各自的最后改动提交）。**MUST NOT** 设置 `KQS_GOLDEN_UPDATE`。

Exit Criteria:

- [x] 每个产物都有行，且每行六个字段齐全（producer/shape/consumer/blocks/class/evidence）。
- [x] §6 的 10 行各有对应的审计行或明确的 successor 处置。
- [x] 观测命令的输出（pass/fail 计数、样本值、golden diff）逐条记录，未运行的不写。
- [x] 未决行全部带 `state: unprovable` 与 reason，没有留空的 class。
- [x] 本 Phase 不改 owner doc；证据只在审计记录中。

## Phase 2 — 分类裁决与错类纠正

Targets: `docs/analysis/2026-12-21-1235-existing-output-classification-audit.md`、`docs/design/knowledge-surface-epistemics.md`
Skill: none

- [x] Fix：对每行按 §3 程序裁决（从 proved 开始，第一个通过即停），并写明准入测试的逐条证据或失败原因；同一 id 的不同 scope 分别标 `scope`。
- [x] Decision：**§3 程序是唯一裁决权威**。以下只是待证预期，不是命令；若 §3 结论不同，以 §3 为准，并在审计记录写 Decision（choice / alternatives / residual risk），不得为保住预期而放宽准入证据：
  - fsm 语义 findings 预期 `measured`（`state: unprovable` 仅在确实无法判定时；`unprovable` 不是类别）。
  - MC findings 预期拆为「一致性关系 = measured」与「severity 等级 = judged（registry 策略）」。
  - wiki-gen 逐 code 给结论（WG009 是确定性密度值 + 阈值策略，预期 `heuristic`；依赖外部源状态的 code 预期 `measured`；封闭结构检查预期 `proved`）。
  - golden fixtures 预期拆两面：冻结内容 `judged`（被接受的契约决定）；比较/匹配的机械恒等按 §3 定类。
  - acceptance：`status: accepted` 与 S6 裁决预期 `judged`；它是显式判断门，不得伪装成 `proved`。
  - claims：证据过期预期 `measured`，处置 ruling 预期 `judged`。
  - census / gap-registry / consistency-report：若某计数满足 proved 四条则升级并留证，否则 `measured`。
  - ingest state `checkOrder` 预期 `proved`（封闭 stage 集、机械、反例 = 非法顺序）。
- [x] Fix：至少完成以下已知混装/错误声明的 before → after（或「维持」并给出证据）：
  - fsm 语义 findings：`measured / unprovable` → 单类。
  - MC findings：单行混装 → 拆行。
  - wiki-gen：`按 code 分` → 逐 code 表。
- [x] Fix：用逐输出族行重写 §6 表（每行：产物族、形态、类别、scope、依据/证据指针）；被取代的目标口号行删除并在审计记录写理由；保留并更新「待迁移 legacy 例外」句。
- [x] Fix：§6 每行的 disposition 三选一并落地：`audited`（证据指针）/ `retained as successor-owned`（具名后继 + 重开事件）/ `deleted`（理由）。vecpack 行必须落到其中之一。
- [x] Proof：交叉检查 §6 与各领域 owner doc 不冲突：fsm-proof-toolchain §8 的 verdict/approx 语义、wiki-generation-design 的 code 表、model-check-ingestion 的 status 量纲；冲突以 owner doc 为准并登记。

Exit Criteria:

- [x] 审计记录中每行的 class ∈ 四类封闭集；`unprovable` 只作为 state/verdict，不作为 class。
- [x] §6 没有混装行：一行只声明一个类别（同一产物的多面拆成多行）。
- [x] 每条纠错都有 before → after 或维持理由；每个偏离预期的结论都有 Decision。
- [x] §6 的每一行都有 disposition，无静默删除、无未处置行。
- [x] 与其它 owner doc 的交叉检查结论已记录（一致或冲突裁决）。

## Phase 3 — 消费面登记、验证与收尾

Targets: `docs/design/knowledge-surface-epistemics.md`、`docs/design/fsm-proof-toolchain.md`、`docs/design/wiki-generation-design.md`、`docs/design/model-check-ingestion.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：§5 增「门禁消费面登记」（消费规则属于 §5；§6 只指向它）：列出实际阻塞点（fsm-check 退出码、wiki gate exit 2、claims exit 2、S6 acceptance halt、MC severity 消费面等），逐个写它消费的类别；非 `proved ∧ exact` 的阻塞是分类错误，`judged` 门（acceptance）登记为合法例外并说明谁负责判断。
- [x] Decision：golden 漂移**不**新建 bug 笔记：`docs/bugs/` 只收已修复条目（`docs/bugs/README.md`），且同类复发应走 lesson→skill→check 阶梯（bug 02 先例），第二份笔记不是合法载体。证据留在审计记录；successor 登记在 `## Deferred But Adjudicated`（草稿已写，执行时核对字段完整）。
- [x] Fix：只在发现类别声明冲突时才改领域 owner doc 的一句指针（链接 §6，不重述）；无冲突则记录 "No owner-doc update required"。
- [x] Proof：`doc-hygiene` 三命令实测 exit=0，并记录候选计数（garbled 为诊断模式，不宣称编码干净）。
- [x] Proof：`node tools/plan-status.mjs --check docs/plans/knowledge-surface/2026-12-21-1236-wi2-classification-audit-plan.md` 无回执语法错误；闭环前输出 `not delivery-ready` 属预期，只要求 `receipt integrity: PASS`。
- [x] Add：`docs/logs/2026/12-21.md` 追加决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 每个实际阻塞面都有类别登记，且没有未登记的阻塞面。
- [x] §6 与审计记录互相链接（owner doc 指向记录，记录指向 §6）。
- [x] golden 漂移在 `## Deferred But Adjudicated` 有具名 successor（future standalone fix plan + 明确重开事件），且本计划未改 fixture/http.ts、未运行 `KQS_GOLDEN_UPDATE=1`。
- [x] doc-hygiene exit=0 记录在 `## Verification`。
- [x] 日志条目落地。
- [x] Roadmap WI2 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI2）。

## Execution

- Executor: wi2-executor

## Draft Review Record

- dispatch review #review-wi2-20261221-1-5e2b8d41 to wi2-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi2-20261221-1-5e2b8d41
  - blocking：Phase 2 要求「用逐输出族行重写 §6 表」，但本计划只审计八个产物；§6 第 10 行 `tools/knowledge-query/src/vecpack.ts` 的 identity 注释行（owner doc L322）不在八个产物内，计划没有给出处置。冷启动执行者只能猜：删掉该行（丢失既有分类）、保留目标口号行（与 Goal 2 冲突）、或越界审计它（扩大 WI2 范围）。请在 Phase 2 显式加一条：未审计行原样保留并标注未审计/指向 successor，或将其纳入审计；不得静默删除。
  - blocking：Current Baseline 把 `cd tools/knowledge-query && node --test tests/golden.test.ts` 列为可用观测命令，但它在 HEAD bfc6960 实测为红：`legacy routes match the frozen golden contract` → `legacy contract drift on health`，实际 `knowledgeObjects.configured: true` 而 fixture 为 `false`（`src/http.ts` 在 b24ba71 之后改动，fixture 最后更新于 a196558）。计划的红测处置只写「因他人在途工作变红」，未覆盖这个已提交的契约漂移；同时计划把 `KQS_GOLDEN_UPDATE=1` 列为待审计输出面，却没有禁止执行它，而 golden wire contract 是 `plan-first` 保护面（`docs/context/ai-autonomy-policy.md`）。请：在 Baseline 记录该已知红；明确本计划只读、禁止 `KQS_GOLDEN_UPDATE=1`；规定归因不明时登记为 measured 事实（不改 fixture、不回退）；并说明该漂移是本计划登记的 finding 还是交给 successor。
  - blocking：Phase 2 同时规定「对每行按 §3 程序裁决（从 proved 开始，第一个通过即停）」和「至少完成以下已知纠错」，后者把 MC 一致性关系钉为 `measured`、golden 逐字节比较钉为 `proved`、WG009 预期为 `heuristic`。两者冲突时计划没有优先级：例如 MC-02 missing-field 这类对声明模型的精确集合比较可能通过 §2.1 四条而被程序判为 `proved`；逐字节比较的「好坏」依赖被 `judged` 的 fixture，按 §2.2 更像 `measured`；WG009 是确定性密度值加阈值策略，不是 §2.3 的噪声模式识别。请声明 §3 程序为唯一权威，把钉死项降为「待证预期」，并要求每个偏离都写入 Decision（含 scope/assumptions），而不是让钉死项覆盖程序。
  - note：claims 的 ruling 不是两值：`tools/wiki-gen/lib/claims.mjs` 的 `VALID_RULINGS` 为 accepted/rejected/confirm/revise/retract；Current Baseline L25 与产物清单 L73 的「accepted|rejected / 两值」会漏三值。
  - note：fsm-check 的 extended 输出 E1–E5（`tools/fsm-lib/evaluator.mjs` L314–318，`--extended` 接线）未在 Phase 1 的 fsm 输出面枚举中出现，而 Phase 2 又要求纠正「fsm 语义 findings」；建议逐项列出。
  - note：Phase 3「§5 或 §6 增门禁消费面登记」把归属留成二选一；请在 Phase 内先裁决并记录（§5 是消费规则，登记放 §5 更一致）。
  - note：Phase 3 的 `plan-status --check` Proof 写「回执完整」；在当前阶段该命令必然输出 not delivery-ready（未完成 counting domain、无 Verification/Closure、无 executor），请把可接受的输出写清楚（例如 receipt integrity PASS 即可），避免执行者误以为要清零。
  - note：本机实测 doc hygiene 三命令 exit=0（references 84 docs；timeliness 72 docs；garbled 4 likely，诊断模式），与计划要求一致；Phase 3 记录候选数即可。
- dispatch review #review-wi2-20261221-2-9b4e7c12 to wi2-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi2-20261221-2-9b4e7c12
  - blocking：Phase 3 指定的 golden successor 载具违反 bug 库准入规则。`docs/bugs/README.md` 规定「unfixed findings do not live here — they go to the roadmap as work items or a defect ledger」，`docs/age-guides/bug-fix-note.md` 的必备节含 Root Cause / Fix / Tests；而 Phase 3 L132 要新建 `docs/bugs/04-legacy-golden-knowledgeobjects-drift.md`（Status: Open、两个待证假设、本计划不修复），Exit L143 又把「具名 successor（bug 04）」作为完成条件。冷启动执行者无法同时满足计划与 bug 库 owner doc：不建则 Exit 不可达，建则违反 README 且写下没有 root cause/fix/tests 的条目。并且这是 golden 漂移的再次复发（`docs/bugs/02-legacy-golden-glossary-count-drift.md` 已记录同一模式），AGENTS.md 要求复发走 skill/checklist 路线而不是再写一条。请改用合法载具：证据留在审计记录，`## Deferred But Adjudicated` 的 successor 指向 roadmap work item 或未来修复计划（写明重开事件），不新建 open bug note；若一定要 bug 编号，只能在本计划之外先确诊并修复。
  - note：前一轮三个 blocking 已复核解决：§6 每行有 `audited`/`retained`/`deleted` 处置且 vecpack 被纳入（L20、L81、L115、L123）；golden 红已在 Baseline 记录、Phase 1 只读复现并禁止 `KQS_GOLDEN_UPDATE`（L30、L47、L84–L85）；§3 已声明为唯一权威并把钉死项降为待证预期（L100–L109）。
  - note：Task Route 写「无 git 工作」，但 Phase 1 L85 要求 `git log`/`git blame` 归因；按 AGENTS.md 路由这属于 history search，Phase 1 应声明 `Skill: git`（或在 Task Route 说明为何只读历史查询不需要该 skill）。
  - note：Phase 1 L84 的观测命令不含 `pnpm -C tools/ingest-pipeline test`，但 L31 把它列为可重跑套件且 ingest state 是被审计产物；请加入或记录不加入的理由。
- dispatch review #review-wi2-20261221-3-d7a1f4b8 to wi2-reviewer
- 2026-12-21：iteration 3，共识 pass #review-wi2-20261221-3-d7a1f4b8
  - evidence：上轮唯一 blocking（successor 载具）已解决：Phase 3 L132 明确不新建 bug 笔记并引用 `docs/bugs/README.md` 与 lesson→skill→check 阶梯；Exit L142 与 `## Deferred But Adjudicated` L176–182 给出 future standalone fix plan 和明确重开事件（`http.ts`/fixture 下次改动或显式排期）。
  - evidence：前两轮 blocking 复核仍成立：§6 十行均有 disposition 且 vecpack 纳入（L20/L81/L115/L123）；golden 红已记录、只读复现、禁止 `KQS_GOLDEN_UPDATE`（L30/L47/L85）；§3 为唯一权威、钉死项降为待证预期（L101–L109）。
  - evidence：`git` 只读历史查询已在 Task Route/Phase 1 声明（L56/L69）；claims 五值（L26/L77）、E1–E5（L22/L73）、§5 消费面登记（L131）、plan-status 只要求 receipt integrity PASS（L135）均已落实。
  - evidence：观测命令实测：`pnpm -C tools/wiki-gen test` 155/155 pass；`pnpm -C tools/ingest-pipeline test` 115/115 pass；`node --test tools/tests/census.test.mjs` 11/11 pass；`check-model-consistency --self-test` pass；golden test 如 Baseline 所述在 `health` 红（`knowledgeObjects.configured` true vs false）；doc hygiene 三命令 exit=0（garbled 4 likely，诊断模式）。

## Verification

- pass doc-hygiene wi2-executor-20261221-1 exit=0 payload=7ab30a7e488c9ff7834c9500bbaba8548d6c01f7de30c56e77238fd179a24b8d
- evidence observations: `pnpm -C tools/wiki-gen test` 155/155 pass; `pnpm -C tools/ingest-pipeline test` 115/115 pass; `node --test tools/tests/census.test.mjs` 11/11 pass; `node tools/check-model-consistency.mjs --self-test` 35/35 pass.
- evidence golden-red: `cd tools/knowledge-query && node --test tests/golden.test.ts` exit=1; failing assertion `legacy routes match the frozen golden contract` → `legacy contract drift on health`; actual `knowledgeObjects.configured: true` vs fixture `false` (present true on both sides).
- evidence golden-attribution: fixture content last regenerated at 3e75b65 (2026-12-18), last touched a196558 (format only); the `knowledge-objects` default config section entered at 26271c8 (2026-12-21) via `tools/knowledge-query/config.default.yaml`; `git blame` of the `/health` block = 3e75b650; b24ba71 touched `src/http.ts` only for the modelChecks RPC. The plan Baseline's http.ts attribution is corrected in the audit record §9.1.
- evidence fsm-observations: `fsm-check` on erp ct-contract exit=0 (all PASS/NA, 总计失败项 0); `fsm-check --extended` on erp sal-approval exit=0 (E1–E5 NOT-APPLICABLE(nondomain:ctx), warns=11, 总计失败项 0).
- evidence audit-record: `docs/analysis/2026-12-21-1235-existing-output-classification-audit.md` (F1–F9 rows with producer/shape/consumer/blocks/class/evidence; §11 dispositions; §15 cross-check; §16 before→after).
- evidence owner-doc: `docs/design/knowledge-surface-epistemics.md` §5.1 gate-consumer registry + §6 rewritten as per-output-family rows; No owner-doc update required for `fsm-proof-toolchain.md`, `wiki-generation-design.md`, `model-check-ingestion.md`.
- evidence no-bug-note: `docs/bugs/` unchanged (the golden drift is unfixed; the bug library admits fixed notes only); the successor stays in `## Deferred But Adjudicated` with its reopening event.
- evidence roadmap: the WI2 checkbox is not ticked (the coordinator ticks it after independent acceptance); the final Phase 3 exit criterion stays unchecked for that reason.
- payload 7ab30a7e488c9ff7834c9500bbaba8548d6c01f7de30c56e77238fd179a24b8d base=bfc6960693e6fa809244e9ed4c470cd927b220b9 paths=["docs/analysis/2026-12-21-1235-existing-output-classification-audit.md","docs/design/knowledge-surface-epistemics.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1236-wi2-classification-audit-plan.md","docs/roadmaps/knowledge-surface-roadmap.md"]

## Closure

- dispatch audit #audit-wi2-20261221-1-e6c2a9f4 to wi2-auditor
- accepted #audit-wi2-20261221-1-e6c2a9f4: M0-WI2 classification audit independently re-verified: §6 = 40 single-class rows each with scope+evidence, §5.1 gate-consumer registry lands real blocking points without behavior change, all 10 legacy §6 rows dispositioned, golden drift still red and untouched, corrected attribution confirmed by git log/blame payload=7ab30a7e488c9ff7834c9500bbaba8548d6c01f7de30c56e77238fd179a24b8d ownership=whole-files
  - re-measured suites: wiki-gen 155/155, ingest-pipeline 115/115, census 11/11, MC self-test 35/35; doc hygiene references exit=0 (84 docs), timeliness exit=0 (72 docs), garbled exit=0 (5 candidates / 4 likely, diagnostic; no delivery file among candidates)
  - golden red re-observed: `cd tools/knowledge-query && node --test tests/golden.test.ts` exit=1, `legacy contract drift on health`, configured true (actual) vs false (fixture); KQS_GOLDEN_UPDATE unset; `git diff bfc6960 -- tools/knowledge-query/src/http.ts tools/knowledge-query/tests/fixtures/golden-legacy.json` empty
  - attribution re-checked: fixture content 3e75b65 (last touch a196558 = prettier only), knowledge-objects default section 26271c8, /health knowledgeObjects blame 3e75b650, b24ba71 http.ts = modelChecks only
  - §6 sample rows checked against audit rows and source: F1.2/F1.3/F1.6 (fsm-check; evaluator.mjs:299-345), F2.2/F2.3 (REGISTRY.severityPolicy :430-436, assignment :442-458), F3.10 (gate.mjs:14-15,36-73), F4.1 (state.mjs:35-45), F5.3/F5.5 (claims.mjs:263-273,299), F6.1/F6.2 (s6-gate.mjs:83-108), F8.1 (golden.test.ts:19,142-146), F9.3 (store.ts:59 UNIQUE)
  - ownership: snapshot re-run converges on the same digest; the 5 declared paths are exactly the changed delivery files; in-flight untracked runtime/analysis files predate the delivery (mtimes 06:50-12:30 vs 13:20-13:27) and stay outside the payload
  - plan-status: receipt integrity PASS; not delivery-ready pending this closure receipt
  - non-blocking doc nits: audit §11 "新 §6 行 N" numbers are offset for 7/10 legacy rows (content and F-id mapping stay unambiguous, e.g. vecpack 35–37 vs actual 38–40); plan Verification says the WI2 checkbox is "not ticked" while the roadmap is ticked and all 34 boxes are checked

## Deferred But Adjudicated

### golden-legacy fixture drift (knowledgeObjects.configured)

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: golden 测试在基线即红：`config.default.yaml` 的 `knowledge-objects` 配置段使 `/health knowledgeObjects.configured` 与 3e75b65 捕获的 fixture 不一致（实测归因见审计记录 §9.1）。修复涉及 `plan-first` 保护面（golden wire contract），需要独立的 owner-doc 证据与有意 regen，不属于归类审计。`docs/bugs/` 只收已修复条目，不能承载未修 finding。
- Successor Required: `yes`
  - Successor: 重开时在 `docs/plans/standalone/` 创建的独立修复计划，内容包含归因（配置默认值变更 vs fixture 过期）、protected-area 证据、有意 `KQS_GOLDEN_UPDATE=1` regen，以及同类复发的 lesson→skill→check 晋升（bug 02 先例）。
  - Reopening event: `tools/knowledge-query/src/http.ts`、`tools/knowledge-query/config.default.yaml` 或 `tests/fixtures/golden-legacy.json` 的下一次改动，或显式排期请求。
