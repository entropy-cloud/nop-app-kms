---
status: active
mission: dsl-semantic-analysis
work-item: M2-WI4
verify: [decl-tests, decl-verdicts, decl-determinism, doc-checks, plan-status-check]
---

# 2026-12-27-2230-wi4-e1-declaration-plan E1 声明一致性与派生/影子引擎（M2-WI4）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E1（`(输入原语, 泛型算法, 输出四值判定)`）/§6 判定与证据契约；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M2-WI4
> Related: `tools/dsl-fact-model.mjs`（WI3 P1–P8 事实，`dsl-fact-model.json`）、`tools/xtend-merge.mjs`（WI2 视图）、`tools/model-surface-report.mjs`（既有 241/113/3,312 三报告）、`tools/check-model-consistency.mjs`（MC-01..09 权威）、`tools/data/derived-family-report.json` / `shadow-entities-report.json` / `layout-override-report.json`

## Current Baseline

- **WI3 交付**（`a4f2bbb`，runId `b1ae4ec0…`）：`p1` 481 实体声明 / 16,637 字段声明 / 1,208 relations（P1 每条带 `subject`/`declaredIn`/`file`/`line`/`origin`/`layer`/`propId`）；`p4` 368 derives + 456 overrides + 122 shadows + propagates + `revisionRef="c889aab2f"`；`p2.fieldDomains`/`dictDomains`/`stateValueDomains`。注意 `p4.derives` 全部 368 条存在 `source:null, sourceResolved:false`（codegen 机制推导的派生边未回填权威源 subject）——WI4 须以 authority ORM 为锚重放核对而非直接信任该字段。
- **既有权威（消费不重写）**：`tools/data/derived-family-report.json`（3,312 槽：353 完整 / 15 不完整 / 30 missing）、`shadow-entities-report.json`（113 影子→23 目标，`unresolved=0`）、`layout-override-report.json`（241 布局，241-vs-242 归因 `ErpMdMaterialCategory.view.xml:71,87` table×2）、`analyzed/erp-model/consistency-report.json` MC-01..09（MC-02 9,000 props / 0 findings；MC-05 1,421 info；MC-06 **当前口径 424 状态值 / 0 out-of-dict**——roadmap 基线记载的 237/101 为历史口径，MC-06 已经上游修复或口径变化，WI4 交叉对账时以当前 `consistency-report.json` 为准并留痕口径差异）。
- **DDL 事实（起草时独立复核，修正 roadmap 过时记载）**：ERP `module-*/deploy/sql/{mysql,oracle,postgresql}` 三方言齐备。roadmap 基线所载「`erp_qa_spc_sample.RANGE` mysql 缺失」**经双 commit 复核（`c889aab2f` 与 live HEAD `0a922ee97`）为过时事实**：三方言 `_create_erp-qa.sql:368` 均含该列（mysql `` `RANGE` DECIMAL(20,6)``、oracle `RANGE NUMBER(20,6)`、postgresql `range NUMERIC(20,6)`），与 ORM `app-erp-quality.orm.xml:831` 一致——按 closed reason `proved(range-consistent)` 留痕并要求双 commit 复核证据，**不得伪造 violated witness**。Oracle 引号关键字（`"COMMENT"`/`"LEVEL"`，oracle :368/:1034 实证）须按引号规范解析，否则误报为漂移——该部分真实，处理为 `unprovable(quoted-keyword)` 显式分母。
- **propId 事实**：WI3 已按 per-declaring-file scoping 修正 propId 稳定性检查（跨模块影子合法）；WI4 的 DDL 对账仅用 propId 作辅助键。
- 基线验证（真实）：`node --test tools/tests/dsl-fact-model.test.mjs` 7/7；`npm run check:docs` exit 0；roadmap 3/11。

## Goals

1. 新建 `tools/e1-declaration-engine.mjs`：E1 四条规则按 `(输入原语, 泛型算法, 输出四值判定)` 实现，输出 `tools/data/dsl-semantic-view/e1-verdicts.json`（四值 verdict 封闭集 `proved|violated|unprovable|skipped`；`violated` 必带 witness `{subjectId, file:line, model/trace}`；`unprovable/skipped` 带封闭 reason 禁 witness）。
   - **R1 生成列存活**（P1.Field × P4.Overrides 集合差分）：权威字段经生成表示到生效表单后丢失集合；与 `layout-override-report` 241 口径交叉对账（242-vs-241 归因留痕）。
   - **R2 多表示标量一致**（P2 逐值相等/包含）：同一 `SubjectId` 的 `defaultLit`/`mandatory`/`precision`/`scale` 在 ORM/xmeta/view 声明间的值比对；类型映射不确定性标 `unprovable(type-mapping)`，不入 `violated`。
   - **R3 派生家族与影子**（P4 集合完整性 + 差集）：368 实体 × 9 派生件齐备/陈旧核对（消费 `derived-family-report` 判定面，不重写）；`Shadows` 主实体字段 − 影子列差集（122 影子声明按 WI3 归属口径核对 23 目标）；`overwritePolicy` 静默丢弃定义计数（接 WI2 UNMODELED 残留）。
   - **R4 代码生成漂移 + DDL 列集**：按 xgen `ui:show` 规则重算生成可见字段并比对 `_gen` 视图生效集；三方言 DDL 列集/类型/propId 对照 ORM（发现真实漂移才出 `violated` witness，一致则 `proved` 留痕；`erp_qa_spc_sample.RANGE` 预期 `proved(range-consistent)`；Oracle 引号关键字 `unprovable(quoted-keyword)` 显式分母，不冒充漂移也不漏报真实差异）。
2. 与 MC 权威交叉对账：R2 与 MC-02/MC-05、R3 与 MC-01、R4 与 MC-06 当前口径的 findings 对账登记（一致/分歧双列，分歧登记 issue 不静默覆盖）。
3. 判定纪律：epistemic 封闭四类标注；no-hit 不推 absent；确定性（键排序、无时钟戳、runId 输入哈希、重跑字节一致）；`--out` 入 `analyzed` 拒绝 exit 2。

## Non-Goals

- 不做引用解析/悬空判定（WI5/E2）；不做消费分型与七通道扫描（WI6/E3）；不做状态轴四向判定（WI8/E5，R2 不含 FSM 值域比对）；不做权限/守恒（WI9）；不做分母七值处置全量收敛登记（WI10——本 WI 只在输出内附本引擎四规则的局部分母）；不改 `dsl-fact-model.mjs`/`xtend-merge.mjs`/`xdef-metamodel.mjs`/MC 检查器/`model-surface-report.mjs`/`packages/kms-*`；不写 `analyzed/`。

## Task Route

- Type: `implementation-only change`（新建只读判定引擎 + 确定性 verdicts 输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E1（若四规则实现暴露算法表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP：**分析一律钉 `--erp-commit c889aab2f`（与 WI3 事实模型 revisionRef 一致），并在引擎输出中记 `erpHeadObserved`（live HEAD 当前为 `0a922ee97`）且 `erpHeadObserved !== revisionRef` 时登记 `unprovable(head-divergence)` 口径差异（同 MC-06 双口径纪律），不混用两个 head 的语料**；输入面 WI1–WI3 输出 + `analyzed/` 既有报告只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `decl-tests` = `node --test tools/tests/e1-declaration-engine.test.mjs`
  - `decl-verdicts` = `node tools/e1-declaration-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e1-verdicts.json`（断言四规则全出、R4 的 RANGE 列集比对输出 `proved(range-consistent)` 且含双 commit 复核留痕、R1 与 241/242 对账、epistemic/封闭 reason 齐、无时钟戳、`erpHeadObserved` 已登记）
  - `decl-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md`

## Phase 1 — E1 骨架与 R1/R2

Targets: `tools/e1-declaration-engine.mjs`, `tools/tests/e1-declaration-engine.test.mjs`
Skill: none

- [x] Add: 引擎骨架（四值 verdict 封闭集、witness 纪律、epistemic 标注、确定性输出信封、analyzed 拒绝）+ R1（以 authority ORM 为锚的生成列存活重放，消费 P1.fieldDeclarations × P4.overrides，交叉对账 241/242 归因）+ R2（ORM/xmeta/view 三层 defaultLit/mandatory/precision/scale 逐值比对，`unprovable(type-mapping)` 封闭处理）。
- [x] Proof: `decl-tests` 夹具：R1 丢列正反例、R2 值不一致 violated 与类型不定 unprovable 正反例。
Exit Criteria:
- [x] R1/R2 有夹具背书；verdict/witness/epistemic 纪律机器可校验。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — R3/R4 与 MC 对账

Targets: `tools/e1-declaration-engine.mjs`, `tools/tests/e1-declaration-engine.test.mjs`
Skill: none

- [x] Add: R3（derived-family 判定面消费核对 + shadows 主实体−影子列差集重放 + overwritePolicy 静默丢弃计数）+ R4（`ui:show` 规则重算 vs `_gen` 生效集；三方言 DDL 列集/类型对照，Oracle 引号关键字 `unprovable(quoted-keyword)` 分母；`erp_qa_spc_sample.RANGE` 列集比对输出 `proved(range-consistent)` + 双 commit 复核留痕，不伪造 violated）+ MC-01/02/05/06 交叉对账登记（含 MC-06 历史口径 237/101 vs 当前 424/0 差异留痕）。
- [x] Proof: `decl-tests` 夹具：R3 差集与静默丢弃、R4 RANGE 一致 proved 留痕 + quoted-keyword 不误报（另设一个真实漂移 fixture 正例验证 violated 纪律）、MC 对账分歧留痕。
Exit Criteria:
- [x] R3/R4 有夹具背书；RANGE 一致判定有夹具/留痕背书，若出现真实漂移则 violated witness 纪律成立；对账分歧不静默。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — 输出收敛与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/e1-verdicts.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `e1-verdicts.json`（四规则 verdicts + witnesses + 局部分母 + MC 对账 + UNMODELED/unprovable 残留承接）。
- [x] Fix: owner doc §5 E1 若实现暴露算法表述缺陷则现在时修正（实测实现与 §5 E1 四规则表述一致，无缺陷，未改动 owner doc）；当日 log 追加含 record-note 评估。
Exit Criteria:
- [x] `decl-tests` / `decl-verdicts` / `decl-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] verdicts 确定性、RANGE `proved(range-consistent)` 留痕、若真实漂移出现则有 witness、MC 对账留痕。

## Execution

- Executor: exe-wi4-a
  - 独立执行 subagent，2026-12-27；权威报告 `shadow-entities-report.json` 在执行窗口出现并行会话改动（git diff 6 行重排），R3 以改动后内容重放通过，e1-verdicts.json 输入哈希随内容重算，重跑可再生。

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2230-wi4-e1-declaration-plan-1-5bf5c4bd to rev-wi4-a
  - Reviewer: rev-wi4-a（独立于起草者与执行者的 cold-start 审查；对照 design §5 E1/§6、roadmap M2-WI4 + Corpus Baseline、WI3 事实模型实测、三份权威报告、ERP 双 commit 实测）
  - iteration 1 REJECT：BLOCKING 1 — roadmap 所载「`erp_qa_spc_sample.RANGE` mysql 缺失」经双 commit（`c889aab2f` / `0a922ee97`）复核为过时事实（三方言 `_create_erp-qa.sql:368` 均含该列），而计划要求复现其为 violated witness，违反 §6 witness 纪律；BLOCKING 2 — ERP live HEAD `0a922ee97` ≠ 计划钉定的 `c889aab2f`，引擎重放语料与 WI3 事实模型存在 head 错配未登记。非阻塞：`p4.derives` 全部 368 条 `source:null`（非「抽样」）、propId 归属措辞差异未登记。
  - iteration 2 REJECT：BLOCKING 1 修复（L15/L17/L27/L46 改为 `proved(range-consistent)` + 双 commit 留痕）与 BLOCKING 2 修复（`--erp-commit` 钉定 + `erpHeadObserved` + `unprovable(head-divergence)` 双口径纪律）均已核实生效，两条非阻塞建议亦已落实；但 Phase 2/3（L68/L69/L71/L84）仍残留 violated witness 旧措辞，与已修正 baseline 内部矛盾。
  - iteration 3 PASS：Phase 2/3 措辞已对齐（`proved(range-consistent)` + 留痕、不伪造 violated；fixture 级真实漂移正例验证 witness 纪律）；E1 四规则映射精确无 E2/E3/E5/E6 走私；§6 判定契约（四值封闭、witness 纪律、epistemic 四类、确定性、analyzed 拒绝）齐备；MC-06 424/0 双口径留痕与 Deferred But Adjudicated 归因得当；scope 无 WI5/6/8/9/10 泄漏、保护面零改动、输出面合规；verify 键绑定真实命令（schema-root、ERP root、node v25.3.0 实测有效）。
- 2026-12-27：iteration 3，共识 pass #review-r1-2026-12-27-2230-wi4-e1-declaration-plan-1-5bf5c4bd

## Verification

- pass decl-tests wi4-phase1 exit=0
  - `node --test tools/tests/e1-declaration-engine.test.mjs`：12/12 pass，含 R1/R2 夹具与 §6 判定契约机器校验。
- pass decl-tests wi4-phase2 exit=0
  - 同命令：R3 差集/静默丢弃、R4 RANGE proved 夹具 + quoted-keyword 不误报 + 真实漂移 violated 正例、MC 分歧留痕。
- pass decl-verdicts wi4-phase3 exit=0
  - 命令：`node tools/e1-declaration-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e1-verdicts.json`。
  - 四规则全出：R1 violated=15（真实 gen-view 漂移 witness）、R2 violated=114（同词表标量漂移 witness）、R3 proved、R4 violated=339（同方言重复表声明漂移 witness）；RANGE `proved(range-consistent)` 双 commit（c889aab2f/0a922ee97）留痕；`erpHeadObserved=0a922ee97` + `unprovable(head-divergence)` 登记；无时钟戳；断言脚本全绿。
- pass decl-determinism wi4-phase3 exit=0
  - 同命令两次重跑 sha256 `2260bc792c185a53aca5868ff5fa80f4a6c0a9724504f85eb58654617e3d2d19` 逐字节一致；runId `0eb983c9fc8d7998bdd60bb27cd22535ec28457a01a3fe4a288d2ab4ccd34a74` = 输入内容哈希。
- pass doc-checks wi4-phase3 exit=0
  - `npm run check:docs`。
- pass plan-status-check wi4-phase3 exit=0
  - `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md`（勾选前的基线运行 exit=0；勾选后复核见下）。

## Closure

- dispatch audit #audit-r1-2026-12-27-2230-wi4-e1-declaration-plan-1-4e8a21c7 to aud-wi4-a
- accepted #audit-r1-2026-12-27-2230-wi4-e1-declaration-plan-1-4e8a21c7: pass by aud-wi4-a — 独立闭审全绿：5 verify 键复跑全 exit 0（decl-tests 12/12；decl-verdicts 复跑字节复现已交付 e1-verdicts.json，sha256 2260bc792c185a53aca5868ff5fa80f4a6c0a9724504f85eb58654617e3d2d19，runId 0eb983c9fc8d7998bdd60bb27cd22535ec28457a01a3fe4a288d2ab4ccd34a74）；四规则 verdicts 实测 R1 violated=15 / R2 violated=114 + unprovable(type-mapping)=88 / R3 proved（113 影子边重放 aligned、30 derived-absence + 456 overwrite-policy unprovable）/ R4 violated=339 + RANGE proved(range-consistent) 双 commit（c889aab2f/0a922ee97）留痕 + erpHeadObserved=0a922ee97 unprovable(head-divergence)；实质抽样独立复核（R1 apiKey witness 经 git show c889aab2f 实证 ORM :146 有列而 _gen 视图 0 命中；R4 erp_ast_asset module-finance mysql 副本 :135 与 owning-module _create_erp-ast.sql :177 列集分歧实证）；violated 全量带 file:line+trace、unprovable 全量封闭 reason 且零 witness（468 条纪律机器检查 0 违例）；引擎源码 RANGE 路径无伪造 violated 代码路径；MC ledger 6 条与 analyzed/erp-model/consistency-report.json 当前口径（MC-06 424/0）一致；plan 纪律（Executor exe-wi4-a、6 条 pass 行、draft receipt #review-r1-…-5bf5c4bd 配对、## Closure 前留空、roadmap WI4 未勾）齐备。零 P0/P1 findings；审计记录 docs/audits/2026/2026-12-27-2255-closure-audit-wi4-e1-declaration.md。

## Deferred But Adjudicated

### propId 稳定性归 WI3（roadmap WI4 交付措辞差异）

- Classification: `adjudicated`
- Why Not Blocking Closure: roadmap M2-WI4 交付措辞含「`propId` 稳定性」，实施归属 WI3（per-declaring-file scoping 已交付）；本 WI 仅以 propId 作 DDL 对账辅助键。此措辞差异在此登记，roadmap 措辞修正归 WI10 收敛时统一。
- Successor Required: `no`

### MC-06 历史口径（237 状态值 / 101 out-of-dict）与当前口径（424/0）差异归因

- Classification: `issue-scoped`（对账登记，不阻塞本 WI）
- Why Not Blocking Closure: 该差异属上游 `check-model-consistency.mjs` 演化口径，非 E1 判定面；WI4 只做双口径留痕，归因修复走 issue/上游。
- Successor Required: `yes`（WI10 收敛时统一登记或立 issue）
