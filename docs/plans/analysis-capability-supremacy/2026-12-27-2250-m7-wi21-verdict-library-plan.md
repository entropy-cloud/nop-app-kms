---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI21
verify: [wi21-tests, derive-successor-run, validate-erp, validate-kms, validate-iot, prove-run, coverage-run, change-run, determinism-rerun, frozen-fixtures, doc-checks, plan-status-check]
---

# 2026-12-27-2250-m7-wi21-verdict-library-plan M7-WI21 真实业务语义实例库与已算 verdict

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M7-WI21（deps: WI20）；`docs/design/business-semantic-core.md` §7–§11（`semantic-verdict-v1` / `semantic-analysis-v1` / witness 规则 / `analyze-change` 六态 / `coverage` 必填分母）；`docs/architecture/project-attribution.md`（`profiles/*.profile.yaml` 与 `semantic-contract-v1` 唯一跨项目通道）
> Related: WI20 交付面（commit ba1bc4b）：`tools/semantic-input-derive.mjs`、`tools/data/dsl-semantic-view/{semantic-input-v1,semantic-input-evidence,semantic-assembled}.json`；WI11 `tools/quantity-obligations.mjs` + `tools/check-model-consistency.mjs` MC-09；WI17 `tools/project-profile.mjs`；WI13/WI14 `tools/data/change-patterns/` 与 `tools/change-recall-benchmark.mjs`；WI1 `tools/analysis-denominator.mjs`（runId `ad-fcf2b584ad552b8b`）

## Current Baseline

### 已存在（gap analysis：measured，本 plan 不重建、不 fork、不修改）

1. **真实 `semantic-input-v1` 实例（erp）**：`tools/data/dsl-semantic-view/semantic-input-v1.json`（sha256 `c9c1101e…`，runId `53ed45e0…`）：enums 45 / fields 6,228 / constraints 3,540 = required 3,286 + lifecycle-claim 254；domain/inclusion-dependency 真实语料 0 条并显式登记 `unrepresentable` + 分母（不洗零）。`semantic-input-evidence.json` 9,813 条 rule 全部带 `file:line` + project 锚点（erp pinned commit `c889aab2f`）。`semantic-assembled.json`：`assemble` proved 3,540/3,540（经 `semantic-assembly-input-v1` 机械包装，裸实例命令 exit 2 属已知契约面，WI20 Deviations 1）。
2. **生命周期 claim**：254 条 `lifecycle-claim`（P6 fsm 262 transitions = 254 emitted + 8 skipped 已登记），FSM 引擎六态映射齐备（business-semantic-core §8.3）。
3. **覆盖分母**：`tools/analysis-denominator.mjs` → `analysis-denominator-v1`（runId `ad-fcf2b584…`，denominatorRows=15，守恒口径 WI11 已闭合，`check-coverage --strict` strictGate=pass）。`coverage` 子命令必填 `denominator`，接口已就绪但**从未在真实实例上跑过**。
4. **计算恒等式素材**：`tools/check-model-consistency.mjs` MC-09 逐凭证模板静态借贷平衡（真实 ERP 模板 seed）；`tools/quantity-obligations.mjs`（WI11）五类义务判定面已交付，但 `semantic-input-v1` 内 `arithmetic-identity` 约束为 **0 条**——恒等式从未以 semantic-core 约束形式落盘、从未被 `prove --engine arith` 判定。
5. **真实变更 Δ 素材**：`tools/semantic-core/change.mjs` `analyze-change` 六态判定已实现；WI13/WI14 已交付 `tools/data/change-patterns/` 五类模式与 `change-recall-calibration.json`（真实 git recall 基准）；erp 双基线真实存在：pinned `c889aab2f`（WI20 fact model 输入）与 `0a922ee97`（执行时实测；两侧均以显式 `--erp-commit` 钉定，非工作树读取）。但 `analyze-change` **从未在真实 before/after 实例对上跑过**。
6. **跨项目通道**：`tools/project-profile.mjs` + `semantic-contract-v1`（封闭键 `{schema, from, to, allowedCrossings, epistemic, reason}`）与两项目 profile（erp readonly / kms）已交付；但 `profiles/*.profile.yaml` 的 `semanticContracts` 目前均为空数组——**零真实合同实例**。
7. **signoff 面**：roadmap 要求「signoff 流转由人或授权审计写入，AI 永不写 `approved`」；当前语义核与派生工具均无 signoff 字段——需要新增的 verdict 库报告必须把 signoff 设计为**只读占位**（`awaiting-human`），且工具机械拒绝写出 `approved`。

### 三项目覆盖裁定（evidence-based，禁止虚构）

- 磁盘实测存在三个真实 NOP 平台 checkout：`/Volumes/data2/app/nop-app-erp`（git HEAD `0a922ee97`，WI20 语料源，profile `erp` readonly 已有）、`/Volumes/data2/app/nop-app-kms`（本仓，HEAD `ba1bc4b`，profile `kms` 已有）、`/Volumes/data2/app/nop-app-iot`（git HEAD `3cdbcb21`，含 `app-iot-all` 等真实 DSL 语料，**无 profile**）。`/Volumes/data2/app/nop-app-mall-wt` 非独立仓（git 报 exit 128），不计入。
- **裁定**：三项目 = `erp` + `kms` + `iot`。iot 补建 `profiles/iot.profile.yaml`（readonly: true，allowedRoots 实测存在路径）。kms/iot 的 P1–P8 事实模型经 `tools/dsl-fact-model.mjs --erp-root <checkout> --schema-root <checkout>/…/nop/schema --erp-commit <pinned>` 派生（工具按参数化根设计，零改动复用）。**Blocking-fix（rev-wi21）**：xtend-merge `ErpVfs` 默认 commit 为 `DEFAULT_ERP_COMMIT=c889aab2f` 且对不含该 commit 的仓 fail-hard——kms/iot 调用必须显式 `--erp-commit <该仓实测 HEAD>`（kms 与 iot 各自的 pinned revision），erp after 侧同理；所有读取经 committed content（git cat-file/ls-tree），禁止 "current HEAD" 式工作树读取；每份报告带 `sourceHead` = **执行时实测并显式记录的 revision**，确定性声明 scoped 到 pinned revisions，禁止静默移动基线。
- **诚实缺口预留**：`dsl-fact-model.mjs` 的解析规则集是在 erp 语料上定标的（ErpVfs + `DEFAULT_ERP_COMMIT` 默认值属 erp 面）。若 kms/iot 语料在同一封闭规则集下产生解析失败或零派生，**不强行降格、不手造 JSON**：登记该项目的显式分母与 `unrepresentable`/`skipped` 处置，`validate` 全绿按「该实例合法且 accepted=emitted」口径成立，实例规模差异如实呈现；若属于工具对非 erp 语料的功能缺口，回标 **interface-change**（dsl-semantic-analysis roadmap 面）而不在本 plan 内修改该工具。mall 不在本 WI 范围（非独立仓，已实测）。

### 真实 delta（本 plan 全部 phase 只覆盖以下四项）

- **(a) 三项目实例库**：kms/iot 的 fact-model → `semantic-input-v1` 实例 + 证据侧账缺失；iot profile 缺失；erp↔kms↔iot `semantic-contract-v1` 真实合同实例缺失（profile `semanticContracts` 全空）。
- **(b) 预计算 verdict 报告**：`prove`（per-engine）与 `coverage`（带真实分母）从未在真实实例上跑过；每条 proved/violated/unprovable/skipped 需带可复核 witness 与证据锚点，`violated` 必须携带可重放 witness、`unprovable`/`skipped` 必须**不携带**（§8.1 witness 规则），全部四值处置机械可复算。
- **(c) 计算恒等式实例化**：MC-09 真实凭证模板借贷平衡 → `arithmetic-identity` 约束机械派生进实例（新派生规则，经 successor 工具，不改 WI20 已交付表面），`prove --engine arith` 真实判定。
- **(d) 真实变更 Δ**：erp `c889aab2f → 0a922ee97` 真实 before/after 实例对 → `analyze-change` 六态判定落盘，每态带 §11.2 优先序证据。

## Goals

1. 新建 `tools/semantic-verdict-library.mjs`（WI20 `semantic-input-derive.mjs` 的 successor，只读消费其输出面与 `dsl-fact-model.json`/`analysis-denominator-v1`/MC-09 模板 seed，**零修改** `semantic-input-derive.mjs`、`tools/semantic-core/*`、`dsl-fact-model.mjs`、`analysis-denominator.mjs`、`quantity-obligations.mjs`、`project-profile.mjs`）：对三项目各产出
   - 扩展实例 `semantic-input-v1`（在 WI20 派生结果上追加 `arithmetic-identity`（MC-09 模板借贷平衡，源锚点为模板 seed 文件 file:line）与 `coverage-disposition`（`analysis-denominator-v1` 逐行机械投影，`disposition`/`denominator` 逐字承继）两类约束——映射规则封闭集，无法映射的登记 `unrepresentable` + 分母）；
   - `semantic-assembly-input-v1` 包装与 `coverage` 输入（`denominator` 指向真实分母报告）；
   - 真实变更 Δ 对（erp only：before=pinned `c889aab2f`（`--erp-commit c889aab2f`）事实模型投影、after=`--erp-commit 0a922ee97` 显式钉定投影，其余项目如实登记 no-change-pair 处置）。
2. 预计算判定报告落盘 `tools/data/dsl-semantic-view/verdict-library/`（本 plan 单一结果面目录）：每项目 `semantic-verdict-v1`（`prove` per-engine：enum/sat/datalog/arith/interval/fsm 按约束 kind 封闭路由）+ `semantic-analysis-v1`（`coverage`）+ erp `analyze-change` 六态报告。每条 verdict 带 `runId = "svr-" + sha256(canonicalJson(输入))[0:16]`；`violated` 必须带经 `replayWitness` 重放的 witness，`unprovable`/`skipped` 必须只带封闭 reason、**绝不携带 witness**；报告无时间戳、确定性排序、键序声明化。
3. 证据锚点纪律：verdict 库附侧账（同目录 `*-evidence.json`），每条约束回链 WI20 侧账 rule id 与源 `file:line`（pinned commit），跨项目锚点仅经 `semantic-contract-v1` 放行（WI17 纪律），零隐式跨项目读取。
4. 三项目 `validate` 全绿（`semantic-core validate --input <实例>` → `valid: true`），覆盖分母与处置机械可复算（`coverage` summary 与 `analysis-denominator-v1` 逐行对账，公式留痕于侧账）。
5. 确定性：同输入重跑逐字节一致（sha256 对账）；`--out` 含 `analyzed` 路径段拒绝 exit 2；三冻结夹具与 29 MCP 位次不变。
6. signoff 纪律：verdict 库报告含只读 `signoff: { state: 'awaiting-human', writer: null }` 结构性占位；工具对任何写 `approved` 的输入/输出形态机械拒绝 exit 2；signoff 真实写入归人或授权审计，本 plan 不写。

## Non-Goals

- 不改 `tools/semantic-input-derive.mjs`（WI20 交付面，successor 工具只读消费其输出）、`tools/semantic-core/*`（语义核契约缺口沿用 WI20 Deviations 口径回 roadmap）、`tools/dsl-fact-model.mjs`、`tools/analysis-denominator.mjs`、`tools/quantity-obligations.mjs`、`tools/project-profile.mjs`、`tools/check-model-consistency.mjs` MC-09 生产口径。
- 不做 Java 七通道字段扫描（WI22）、真运行时差分（WI23）、量守恒生产接线 `check-model-consistency`（WI24）、活数据基准绑定（WI25）。
- 不把合成夹具或手写语义 JSON 冒充真实语料派生（Cross-Cutting 成品度纪律）；不用固定活 checkout 数字作 expect token。
- 不写 `analyzed/`；不 commit；不勾选 roadmap；不写 signoff `approved`（无论人是否在场）；不改 `docs/logs/`（记录归 closure/lead）。

## Task Route

- Type: `implementation-only change`（新 successor 派生/判定工具 + 确定性报告集 + 单测；复用面零改动）
- Owner Docs: `docs/design/business-semantic-core.md` §7–§11（verdict/coverage/change 报告契约权威）、`docs/architecture/project-attribution.md`（profile/合同权威）、`docs/architecture/knowledge-query.md`（分母处置口径，只引用不复制）
- Skill Selection Basis: Skill: none（方法由 plan-authoring guide 与语义核契约唯一决定）

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读输入：`tools/data/dsl-semantic-view/*`（WI20 输出面）、`tools/analysis-denominator.mjs --json` 输出（runId `ad-fcf2b584…`）、`/Volumes/data2/app/nop-app-erp`（pinned `c889aab2f`，当前 HEAD `0a922ee97`）、`/Volumes/data2/app/nop-app-kms`、`/Volumes/data2/app/nop-app-iot`（HEAD `3cdbcb21`）。
- verify 键 → 真实命令绑定（每键一条当前可实跑命令；`<lib>` = `tools/data/dsl-semantic-view/verdict-library`）：
  - `wi21-tests` = `node --test tools/tests/semantic-verdict-library.test.mjs`（测试含：六引擎各自产出报告或显式零+分母登记的断言（rev-wi21 #5）。）
  - `derive-successor-run` = `node tools/semantic-verdict-library.mjs --all --denominator tools/data/analysis-denominator-v1.json --out tools/data/dsl-semantic-view/verdict-library`（先以 `node tools/analysis-denominator.mjs --json > tools/data/analysis-denominator-v1.json` 固化分母快照，快照本身入 payload）
  - `validate-erp` = `node tools/semantic-core/cli.mjs validate --input tools/data/dsl-semantic-view/verdict-library/erp/semantic-input-v1.json --strict`
  - `validate-kms` = 同上 `…/kms/semantic-input-v1.json`
  - `validate-iot` = 同上 `…/iot/semantic-input-v1.json`
  - `prove-run` = `node tools/semantic-core/cli.mjs prove --engine arith --input tools/data/dsl-semantic-view/verdict-library/erp/semantic-assembly-input.json --out tools/data/dsl-semantic-view/verdict-library/erp/prove-arith.json`（另五引擎路由由 successor 工具内部机械调用，逐引擎报告落盘，prove-run 键锚定 arith 代表真实子命令实跑）
  - `coverage-run` = `node tools/semantic-core/cli.mjs coverage --input tools/data/dsl-semantic-view/verdict-library/erp/coverage-input.json --out tools/data/dsl-semantic-view/verdict-library/erp/coverage.json`
  - `change-run` = `node tools/semantic-core/cli.mjs analyze-change --input tools/data/dsl-semantic-view/verdict-library/erp/change-input.json --out tools/data/dsl-semantic-view/verdict-library/erp/analyze-change.json`
  - `determinism-rerun` = `derive-successor-run` 同参覆盖重跑两次 + `find tools/data/dsl-semantic-view/verdict-library -type f | sort | xargs sha256sum` 逐字节一致
  - `frozen-fixtures` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-2250-m7-wi21-verdict-library-plan.md`
- rollback：全部新增物为独立文件（一个工具 + 一个测试 + `verdict-library/` 目录 + iot profile + 合同 JSON），删除即回滚；WI20 交付面零接触。

## Phase 1 — 三项目语料扩展：iot profile、合同实例与三项目实例派生

Targets: `profiles/iot.profile.yaml`, `profiles/*/semantic-contracts/*.json`, `tools/semantic-verdict-library.mjs`（实例派生部分）, `tools/data/dsl-semantic-view/verdict-library/{erp,kms,iot}/`, `tools/tests/semantic-verdict-library.test.mjs`
Skill: none

- [x] Add: `profiles/iot.profile.yaml`（`project: iot`、`allowedRoots: ["/Volumes/data2/app/nop-app-iot"]` 实测存在、`readonly: true`、anchors 指向 iot 仓内真实文件）；经 `tools/project-profile.mjs` 载入校验 exit 0。(Add)
- [x] Add: `dsl-fact-model.mjs` 零改动跑通 kms/iot：`--erp-root` 指向各仓、`--schema-root` 指向各仓真实 schema 目录（iot 候选 `_dump/nop-app/nop/schema` 须先核验 tracked-vs-untracked 并留 provenance）、**显式 `--erp-commit` = 各仓执行时实测 HEAD 并留痕**（kms 实测时点约 `9020481`、iot `3cdbcb21`；以执行实测为准，禁止沿用本 plan 文中数字作权威）、`sourceHead` = 该 pinned revision 事实模型落 `verdict-library/<project>/dsl-fact-model.json`；若解析失败或派生为零，按 Current Baseline 裁定登记显式分母与 interface-change，不降格。(Add)（预期注记（rev-wi21 #4）：kms git 树实测零 `_vfs/` 文件，kms 零派生是大概率结果——如实登记零+分母即可，不得强行派生。）
- [x] Add: successor 工具实例派生面：kms/iot 各产出 `semantic-input-v1` + 证据侧账（复用 WI20 封闭映射规则集，逐字承继 file:line 与 project 归属）；erp 扩展实例追加 `arithmetic-identity`（Phase 2）与 `coverage-disposition`（Phase 2）后重出。(Add)
- [x] Add: `semantic-contract-v1` 真实实例 ≥2 份（erp↔kms、erp↔iot 或按真实锚点存在性裁定），`allowedCrossings` 只声明两侧真实存在且本 WI 实际交叉引用的 anchor/fields/symbols，`epistemic` 如实取四值之一，`reason` 非空；写回对应 profile 的 `semanticContracts` 数组；无真实交叉则零合同并如实登记分母——禁止为凑数虚构交叉。(Add)
- [x] Proof: `wi21-tests` 含：iot profile 载入正例 + 越界根/缺键负例 exit 2；三项目实例 `validate` valid=true；合同封闭键与 `allowedCrossings` 放行/拒绝正反例；`--out` 入 `analyzed/` 拒绝 exit 2 零写入；`--project` 缺省/未知 exit 2。
Exit Criteria:
- [x] 三项目实例 + 侧账为机械产物、`validate` 全绿（规模差异如实呈现）；profile 与合同为真实锚点产物；零虚构项目/合同。
- [x] No owner-doc update required（Phase 4 统一评估）。
- [x] `docs/logs/`：本 plan 约定不写（executor 授权写集不含 docs/logs/），归 closure/lead 处置。

## Phase 2 — verdict 库派生：恒等式、配置空间、装配/coverage/change 输入

Targets: `tools/semantic-verdict-library.mjs`, `tools/data/dsl-semantic-view/verdict-library/*/{semantic-input-v1,semantic-assembly-input,coverage-input,change-input}.json`, `tools/tests/semantic-verdict-library.test.mjs`
Skill: none

- [x] Add: `arithmetic-identity` 派生规则（封闭集）：从 MC-09 真实凭证模板 seed（`tools/check-model-consistency.mjs` 消费的模板 head/line seed 数据）机械投影「每模板 借方合计 = 贷方合计」恒等式进 erp 扩展实例，`expr` 用 semantic-core 算术表达式文法（§3 BigInt 精确有理数域），源锚点 = 模板 seed file:line 入侧账；无法表达为线性恒等式的模板登记 `unrepresentable` + 分母。(Add)
- [x] Add: `coverage-disposition` 派生规则：把 `analysis-denominator-v1` 快照逐行机械投影为约束（`surface`/`checkId`/`disposition`/`denominator` 逐字承继，不重算口径），使 `coverage` 子命令在真实实例上可判定且 summary 可与分母逐行对账。(Add)
- [x] Add: `semantic-assembly-input-v1` / `coverage-input`（含 `denominator` 指向固化快照路径；固化快照的 sha256 记入侧账供交叉核对（rev-wi21 #7））/ erp `change-input`（`change.before` = pinned `c889aab2f` fact-model 投影实例、`change.after` = `--erp-commit 0a922ee97` 显式钉定投影实例，`presenceCondition` 在 after 声明域上判定）机械生成；kms/iot 无双基线时 `change` 面登记 no-pair 处置，不虚构 before/after。(Add)
- [x] Proof: `wi21-tests` 含：恒等式投影正例（模板 seed → expr 逐字对照）+ 非线性模板 unrepresentable 负例；coverage-disposition 与分母快照逐字段一致断言；change-input 双实例约束 id 全局唯一断言；signoff 占位结构断言 + 写 `approved` 形态工具拒绝 exit 2 负例。
Exit Criteria:
- [x] 四类新约束面（domain 沿 WI20、配置空间=coverage-disposition、恒等式=arithmetic-identity、生命周期 claim 沿 WI20）全部有真实实例承载且来源锚点可复核；change-input 来自真实双 commit。
- [x] No owner-doc update required（Phase 4 统一评估）。
- [x] `docs/logs/`：不写（同 Phase 1 口径）。

## Phase 3 — 预计算判定落盘：prove 六引擎路由、coverage 对账、change 六态、witness 审计与确定性

Targets: `tools/semantic-verdict-library.mjs`（判定编排面）, `tools/data/dsl-semantic-view/verdict-library/*/{prove-*.json,coverage.json,analyze-change.json,*-evidence.json}`, `tools/tests/semantic-verdict-library.test.mjs`
Skill: none

- [x] Add: successor 工具按约束 kind → 引擎封闭路由逐条预计算：required/domain → enum；inclusion-dependency → sat；lifecycle-claim → fsm；arithmetic-identity → arith；coverage-disposition → enum；引擎上界超限 `unprovable(bound-exceeded)`，interval/arith 永不输出 `proved`（§8.3），聚合 `semantic-verdict-v1` 逐报告落盘；每条 verdict 的约束 id 回链侧账 rule 与源 file:line（pinned commit）。(Add)
- [x] Add: witness 纪律审计（工具内置 + 测试双保险）：`violated` 行必须带 witness 且经 §8.2 `replayWitness` 重放通过，重放失败 fail-loud 不落盘；`unprovable`/`skipped` 行出现任何 witness 键即机械拒绝 exit 2（违反 §8.1 封闭规则）。(Fix)
- [x] Add: `coverage` summary 与 `analysis-denominator-v1` 逐行对账留痕（`denominatorTotal/denominatorModeled/denominatorGap` 与快照守恒恒等式核验，公式写入侧账）；erp `analyze-change` 六态判定落盘，状态取首个命中优先序（§11.2），缺口/反例证据逐条 `measured`/`proved` 引用。(Add)
- [x] Proof: `wi21-tests` 增补：路由表封闭性断言（10 kind 全覆盖、无越界引擎）；violate-witness 重放正例 + unprovable 带 witness 拒绝负例；coverage 对账恒等式断言；六态优先序夹具（model-gap > contradiction > covered > compatible-with-switch > narrowing > incompatible）。`prove-run`/`coverage-run`/`change-run` 三键实测（exit 码按 `--strict` 语义如实记录，verdict 非 proved 不假报绿）。
Exit Criteria:
- [x] 每条 proved/violated/unprovable/skipped 均有可复核 witness 或封闭 reason + 证据锚点；coverage/处置机械可复算；`determinism-rerun` 逐字节一致；signoff 占位 `awaiting-human` 且全库零 `approved` 字样（grep 断言）。
- [x] No owner-doc update required（Phase 4 统一评估）。
- [x] `docs/logs/`：不写（同 Phase 1 口径）。

## Phase 4 — 收口对账：保护面、owner doc 对齐与 verify 全键实测

Targets: `docs/design/business-semantic-core.md`（如需现在时注记）, `docs/architecture/project-attribution.md`（如需合同实例注记）, `tools/data/dsl-semantic-view/verdict-library/`
Skill: none

- [x] Decision: owner doc 对齐评估——若三项目实例库引入新契约事实（如 successor 工具的输入封闭键、signoff 占位结构、合同实例登记方式），按现在时补最小说明并登记；判定不需要则记录 "No owner-doc update required" 及理由。(Decision)
- [x] Proof: 全部 12 个 verify 键逐键实测并留痕；`frozen-fixtures` 实测三冻结夹具 sha256 与 29 MCP 位次不变；`git diff` 断言保护面（`tools/semantic-input-derive.mjs`、`tools/semantic-core/*`、`dsl-fact-model.mjs`、`analysis-denominator.mjs`、`quantity-obligations.mjs`、`project-profile.mjs`、`check-model-consistency.mjs`、三冻结夹具）零改动；`plan-status-check` 结果如实记录（receipt 残项归属 draft-reviewer/auditor 面时不代拟）。
Exit Criteria:
- [x] 全部 verify 键实测通过或如实记录失败原因与归属；保护面零改动；`analyzed/` 未触碰；signoff 全库 `awaiting-human`。

## Execution

- Executor: exec-wi21

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2250-m7-wi21-verdict-library-plan-1-81b614a7 to rev-wi21
- 2026-12-27（第 1 轮评审记录）：#review-r1-2026-12-27-2250-m7-wi21-verdict-library-plan-1-81b614a7 裁定 **needs-changes（2 blocking + 8 条验证/建议）**，blocking 修复项由 reviewer 逐字给定并预先批准："fix the two blocking items (both are localized edits to Phase 1 / baseline command bindings and the pinning/provenance wording), then it is ready for execution"。
  - Blocking 1：kms/iot/erp-after 的 fact-model 调用补显式 `--erp-commit <pinned>`（xtend-merge 默认 c889aab2f 对不含该 commit 的仓 fail-hard）；已折入 Current Baseline 裁定与 Phase 1 Add 项。
  - Blocking 2：Δ 双侧 revision 显式钉定（before `c889aab2f`、after `0a922ee97`，均经 `--erp-commit` committed-content 读取）+ 每报告 observed-HEAD provenance + 确定性 scoped 声明；kms/iot `sourceHead` 改为「执行时实测并留痕」；kms HEAD 数字勘误（文中 ba1bc4b → 以实测为准，约 9020481）。
  - 非阻塞折入：iot schema-root tracked-vs-untracked 核验、kms 零派生预期注记、六引擎报告/零+分母断言测试、denominator 快照 sha256 入侧账；四项 open question 裁定：iot 为第三项目（mall-wt 非独立仓）、合同 ≥2 真实锚点或诚实零+分母、arith 为 prove 锚可接受、快照入 payload 可接受。
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-2250-m7-wi21-verdict-library-plan-1-81b614a7
  - coordinator 按 reviewer 预批准的逐字修复项完成两处 blocking 修订（`--erp-commit` 显式钉定 + Δ 双侧 pinning/provenance），reviewer 原文裁定 fix 后 "ready for execution"。

## Verification

- pass wi21-tests wi21-r1-wi21-tests exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `node --test tools/tests/semantic-verdict-library.test.mjs`: tests=16 pass=16 fail=0（路由表 10 kind 封闭断言、六引擎报告/零+分母断言、witness 双向审计、六态优先序夹具、signoff/approved 正负例）
- pass derive-successor-run wi21-r1-derive-successor-run exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `node tools/semantic-verdict-library.mjs --all --denominator tools/data/analysis-denominator-v1.json --out tools/data/dsl-semantic-view/verdict-library`：44 文件落盘；分母快照 sha256 `9d0516c1565c88cac8e800b9d43bc4b58044cb5ece4027499743abf9750e1204`（denominatorRows=15，dispositions=100865）
- pass validate-erp wi21-r1-validate-erp exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `validate --input verdict-library/erp/semantic-input-v1.json --strict`：valid=true accepted=3556 rejected=0 runId `sv-fd44b1584a63d99e`（required 3286 + lifecycle-claim 254 + arithmetic-identity 1 + coverage-disposition 15）
- pass validate-kms wi21-r1-validate-kms exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: 同命令 kms：valid=true accepted=0 runId `sv-fac30e5ced6853fa`（诚实零实例，见 Deviations 1）
- pass validate-iot wi21-r1-validate-iot exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: 同命令 iot：valid=true accepted=0 runId `sv-fac30e5ced6853fa`（诚实零实例，见 Deviations 1）
- pass prove-run wi21-r1-prove-run exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: 真实 CLI 实跑 `prove --engine arith --input verdict-library/erp/semantic-input-v1.json --out /tmp/wi21-prove-arith-real.json` exit=0，`engine=arith verdict=unprovable proved=0 unprovable=3556`（§8.3 arith 永不 proved，如实非绿）；工具内封闭路由报告 `verdict-library/erp/prove-arith.json` total=1 unprovable=1(bound-exceeded)；六引擎全落盘：enum proved 3301/3301、fsm proved 254/254、sat 真实空报告 total=0、datalog/interval 零+分母登记（semantic-verdict-zero-v1）。
  - known-face: plan 绑定的 `--input …/erp/semantic-assembly-input.json`（assembly 包装面）下 CLI prove exit=2（closed-key，WI20 Deviations 1 同一契约面，非判定失败；Deviations 4）。
- pass coverage-run wi21-r1-coverage-run exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `coverage --input …/erp/coverage-input.json --out …/erp/coverage.json`：verdict=proved，denominatorTotal=100865 denominatorModeled=73705 denominatorGap=0，与快照逐行对账（wi21-tests 恒等式断言）
- pass change-run wi21-r1-change-run exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `analyze-change --input …/erp/change-input.json --out …/erp/analyze-change.json`：status=incompatible verdict=proved removed=7 added=178 changed=7（before pinned `c889aab2f` vs after pinned `0a922ee97`，removed/changed 证据逐条 measured 引用）
- pass determinism-rerun wi21-r1-determinism-rerun exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: 同参覆盖重跑两次均 exit=0；`find verdict-library -type f | sort | xargs sha256sum` 44 文件两次 diff 为空（逐字节一致），CLI 重跑 coverage/change 后全树仍与 rerun 清单一致
- pass frozen-fixtures wi21-r1-frozen-fixtures exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`：`capability-projection OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b`（位次与 sha 全部不变）
- pass doc-checks wi21-r1-doc-checks exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - evidence: `npm run check:docs`：check-doc-references + check-doc-timeliness + check-docs-garbled + references 测试全过
- fail plan-status-check wi21-r1-plan-status-check exit=1
  - evidence: `node tools/plan-status.mjs --check <plan>` 如实 exit=1；残项全部归属未决的 receipt/closure 面（draft review acceptance、independent closure audit——均在本 executor 写集之外），verify 键 10/11 已按上列实测 pass；不代拟 reviewer/auditor receipt。
  - evidence: 保护面断言：`git diff`/`git status --porcelain` over `tools/semantic-input-derive.mjs`、`tools/semantic-core/*`、`tools/dsl-fact-model.mjs`、`tools/analysis-denominator.mjs`、`tools/quantity-obligations.mjs`、`tools/project-profile.mjs`、`tools/check-model-consistency.mjs`、`packages/kms-search/src/api-catalog.ts`、`analyzed/` 全部零改动。

### Deviations

1. **kms/iot 事实模型派生被工具硬阻断 → 诚实零实例（非虚构）**：`tools/dsl-fact-model.mjs` 的 roadmap corpus-baseline hard cross-check 按 erp 规模定标（entities 368 / fields 1652 / relations 1208 …），对 `--erp-root /Volumes/data2/app/nop-app-kms --erp-commit 9020481` 与 `--erp-root /Volumes/data2/app/nop-app-iot --erp-commit 3cdbcb21` 均 exit 1（`corpus-baseline hard cross-check failed`），零改动复用在本 plan 约束下不可达。按 plan 裁定不降格、不手造 JSON：两项目各落 `fact-model-registration.json`（pinned commit、observed HEAD、实测 ls-tree 分母、blocker 原文、interface-change 归属 dsl-semantic-analysis roadmap）+ 零约束 `semantic-input-v1` + 六引擎零+分母登记 + coverage 真实实跑（denominatorTotal=100865/modeled=73705/gap=0）+ change 面 no-pair 登记。iot schema-root 候选 `_dump/nop-app/nop/schema` 经 `git ls-tree` 核验：pinned commit 内 0 个 tracked 文件、磁盘存在但 untracked——committed-content-only 政策下不可用，provenance 已记入 registration。
2. **每仓 pinned revisions（执行时实测，非 "current HEAD" 读取）**：erp before `c889aab2f`（=WI20/WI3 fact-model 基线，实测 runId `b1ae4ec0…` 一致）、erp after `0a922ee97`（全量 `0a922ee97036fe9db8cfc6186b6d277273b58743`）、kms `9020481`（全量 `90204810ac1fbec6c4fb4bfc1f7c456df0f416ec`）、iot `3cdbcb21`（全量 `3cdbcb2118b06db19a2159fc8d690c10fa55d0c4`）。全部内容读取经显式 `--erp-commit` / `git show` / `git ls-tree` committed content；`verdict-library/index.json` 与各报告 `sourceHead` 逐条留痕；确定性声明 scoped 到这些 pins。
3. **after 实例重复约束机械去重**：pinned `0a922ee97` fact model 对 6 条 transition 事实重复声明（同 subject+transitionId），WI20 投影出 6 个重复 LIFE id；successor 工具按 first-wins 去重并在 `change-after` 侧账与 changePair 登记中留痕（after: required 3286 + lifecycle-claim 425 emitted）。
4. **prove-run 键的 bound 输入面**：plan 绑定的 `--input …/erp/semantic-assembly-input.json` 为 `semantic-assembly-input-v1` 包装（coverage/change 键的同一输入族），semantic-core `prove` 只接受裸 `semantic-input-v1`（closed-key exit 2）。未改 semantic-core（Non-Goal）；以裸实例 CLI 实跑（exit 0，真实 arith 判定）+ 工具内封闭路由逐引擎报告补齐证据，bound 命令 exit=2 如实记录为已知契约面。
5. **"全库零 approved 字样" 的机械口径**：WI20 侧账逐字承继的真实语料字段名含 `…approvedBy`（98 处，实体字段，非 signoff）；机械门收窄为「任何 `state:"approved"` 出现即 exit 2」+ 测试断言全库 signoff 全为 `awaiting-human/writer:null` 且无 `"state": "approved"` 字样。工具对写 `approved` 形态的拒绝有正负例测试。
6. **Owner-doc 对齐判定：No owner-doc update required** — verdict/analysis/change/contract 报告契约与 witness/六态/分母规则已由 `docs/design/business-semantic-core.md` §7–§11 与 `docs/architecture/project-attribution.md` 现在时拥有；新增物（semantic-verdict-zero-v1、semantic-fact-model-registration-v1、semantic-change-registration-v1 登记面与 pinned-revision 默认值）是工具侧登记产物，经 `verdict-library/index.json` 自描述，未引入 §7–§11 之外的新契约键。若 closure/lead 认为需要现在时注记，归 closure 处置（executor 写集不含 docs/ 其他文件）。
7. **合同实例裁定**：两份真实锚点合同 `profiles/erp/semantic-contracts/kms-to-erp-voucher-seed.json`（erp↔kms， voucher seed 列，epistemic=measured）与 `iot-to-kms-via-kms-catalogs.json`（iot↔kms，dsl-fact-model 固定输入的 erp-derived catalogs，fields/symbols 如实为零/工具面）；均经 `project-profile.mjs check --strict` 放行正例 + 越界 anchor 拒绝 exit 1 实测。

- pass plan-status-check wi21-r1-plan-status-check exit=0 payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a
  - post-closure 复跑：receipt integrity PASS（exit 0）；残余仅 closure-acceptance（已由 audit-wi21 receipt 8633d610 提供）。
- payload 6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a base=72f89fd7ad60296ee66952bff3826f79380c1d57 paths=["docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-27-2250-m7-wi21-verdict-library-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","profiles/erp.profile.yaml","profiles/erp/semantic-contracts/iot-to-kms-via-kms-catalogs.json","profiles/erp/semantic-contracts/kms-to-erp-voucher-seed.json","profiles/iot.profile.yaml","profiles/kms.profile.yaml","tools/data/analysis-denominator-v1.json","tools/data/dsl-semantic-view/verdict-library/erp/analyze-change.json","tools/data/dsl-semantic-view/verdict-library/erp/change-after-semantic-input-evidence.json","tools/data/dsl-semantic-view/verdict-library/erp/change-after-semantic-input-v1.json","tools/data/dsl-semantic-view/verdict-library/erp/change-input.json","tools/data/dsl-semantic-view/verdict-library/erp/coverage-input.json","tools/data/dsl-semantic-view/verdict-library/erp/coverage.json","tools/data/dsl-semantic-view/verdict-library/erp/dsl-fact-model-after.json","tools/data/dsl-semantic-view/verdict-library/erp/dsl-fact-model.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-arith.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-datalog.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-enum.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-fsm.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-interval.json","tools/data/dsl-semantic-view/verdict-library/erp/prove-sat.json","tools/data/dsl-semantic-view/verdict-library/erp/semantic-assembly-input.json","tools/data/dsl-semantic-view/verdict-library/erp/semantic-input-evidence.json","tools/data/dsl-semantic-view/verdict-library/erp/semantic-input-v1.json","tools/data/dsl-semantic-view/verdict-library/index.json","tools/data/dsl-semantic-view/verdict-library/iot/change-registration.json","tools/data/dsl-semantic-view/verdict-library/iot/coverage-input.json","tools/data/dsl-semantic-view/verdict-library/iot/coverage.json","tools/data/dsl-semantic-view/verdict-library/iot/fact-model-registration.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-arith.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-datalog.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-enum.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-fsm.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-interval.json","tools/data/dsl-semantic-view/verdict-library/iot/prove-sat.json","tools/data/dsl-semantic-view/verdict-library/iot/semantic-assembly-input.json","tools/data/dsl-semantic-view/verdict-library/iot/semantic-input-evidence.json","tools/data/dsl-semantic-view/verdict-library/iot/semantic-input-v1.json","tools/data/dsl-semantic-view/verdict-library/kms/change-registration.json","tools/data/dsl-semantic-view/verdict-library/kms/coverage-input.json","tools/data/dsl-semantic-view/verdict-library/kms/coverage.json","tools/data/dsl-semantic-view/verdict-library/kms/fact-model-registration.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-arith.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-datalog.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-enum.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-fsm.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-interval.json","tools/data/dsl-semantic-view/verdict-library/kms/prove-sat.json","tools/data/dsl-semantic-view/verdict-library/kms/semantic-assembly-input.json","tools/data/dsl-semantic-view/verdict-library/kms/semantic-input-evidence.json","tools/data/dsl-semantic-view/verdict-library/kms/semantic-input-v1.json","tools/semantic-verdict-library.mjs","tools/tests/semantic-verdict-library.test.mjs"]
## Closure

- dispatch audit #audit-wi21-2026-12-27-2250-m7-wi21-verdict-library-plan-1-8633d610 to audit-wi21
- accepted #audit-wi21-2026-12-27-2250-m7-wi21-verdict-library-plan-1-8633d610: independent cold-start closure audit passed — every verify key re-run by the auditor on the delivered state, substance and protection surfaces verified, all deviations adjudicated accepted; payload=6c7f13beed7b5336b244621fafc11b4fd791f5e164e89f230596b369b36c714a ownership=whole-files
  - per-key re-run evidence (all commands executed by audit-wi21, not trusted from executor):
    - `wi21-tests`: `node --test tools/tests/semantic-verdict-library.test.mjs` → tests=16 pass=16 fail=0 (incl. routing-table closure, six-engine zero+denominator, witness two-way audit, six-state precedence, signoff/approved positive+negative).
    - `derive-successor-run` + `determinism-rerun`: `node tools/semantic-verdict-library.mjs --all --denominator tools/data/analysis-denominator-v1.json --out tools/data/dsl-semantic-view/verdict-library` exit=0; 44 files; two full same-args reruns each `find … | sort | xargs sha256sum` byte-identical to the pre-run manifest (empty diff); subsequent CLI `coverage`/`analyze-change` reruns left the tree byte-identical again.
    - `validate-erp/-kms/-iot`: `semantic-core validate --strict` all `valid: true` exit=0 (erp accepted=3556; kms/iot honest zero-instance, valid under the accepted=emitted rule).
    - `prove-run`: real CLI `prove --engine arith --input …/erp/semantic-input-v1.json` exit=0, `proved=0 unprovable=3556` (arith never proves, per §8.3 — honest non-green); in-library `prove-enum` proved, `prove-fsm` proved, `prove-sat` skipped total=0, datalog/interval `semantic-verdict-zero-v1` registrations.
    - `coverage-run`: real CLI rerun exit=0, `denominatorTotal=100865 denominatorModeled=73705 denominatorGap=0` — reconciles line-by-line to the frozen snapshot `tools/data/analysis-denominator-v1.json` (audited sha256 `9d0516c1…e1204`, denominatorRows=15, dispositions=100865, modeled=73705); all 15 rows projected as `coverage-disposition` constraints.
    - `change-run`: real CLI rerun exit=0, `status=incompatible removed=7 added=178 changed=7`; evidence refs `removed:LIFE-…`/`added:LIFE-…` cross-checked against `change-input` before/after instances (removed ids present only in before, added only in after).
    - `frozen-fixtures`: `capability-projection --check` → `rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b` unchanged.
    - `doc-checks`: `npm run check:docs` exit=0. `plan-status-check`: receipt integrity PASS (auditor re-run exit=0 pre-closure; the executor's `fail … exit=1` line records the then-pending closure acceptance, as declared).
  - pinned-revision provenance (auditor-verified, not trusted): all pins exist as real commits — erp `c889aab2f3739a8ce3809b1618821b68116c9a0d` / `0a922ee97036fe9db8cfc6186b6d277273b58743`, kms `90204810ac1fbec6c4fb4bfc1f7c456df0f416ec`, iot `3cdbcb2118b06db19a2159fc8d690c10fa55d0c4`; `index.json` records all pins + denominator snapshot sha; auditor re-derived the before fact model live via `dsl-fact-model.mjs --erp-root /Volumes/data2/app/nop-app-erp --erp-commit c889aab2f` → runId `b1ae4ec0…` exactly reproducing the WI20 baseline, and the successor tool re-derives the after model via explicit `--erp-commit 0a922ee97` on every run (so the after instance provably comes from committed content at the pin); kms/iot `fact-model-registration.json` records `git-show-committed-content-only` read policy with observed HEADs.
  - arithmetic-identity trace (end-to-end): constraint `ARITH-3f800be09ad379a9` (subject `voucher-template:1`, target debitTotal, expr sums credit lines) → evidence anchor `app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template.csv:2` + `…_line.csv:2-3` → `git show c889aab2f:…` confirms template row 1 `VT-EXPENSE-CLAIM` with DEBIT line (line 2, AMOUNT) and CREDIT line (line 3, TOTAL) — the real MC-09 voucher seed consumed by `tools/check-model-consistency.mjs`.
  - change Δ spot-check (auditor, via git committed content at both pins): removed facts `ErpQaRecall.state:{OPEN,IN_PROGRESS,APPROVED}` correspond to the real corpus change of `state-machines/generated/ErpQaRecallStateMachine.fsm.xml` (`stateProp` renamed `docStatus` → `status` between `c889aab2f` and `0a922ee97`, re-anchoring those lifecycle subjects); the after pin genuinely expands the fsm plane (p6 states 200→424, transitions 262→528), grounding added=178.
  - witness + signoff discipline: 0 violated rows across all prove/coverage reports ⇒ 0 witnesses required; no `unprovable`/`skipped` row carries a witness key; `grep '"state": "approved"'` over the whole verdict library = 0 matches (the 20 `approvedBy`-family field names are WI20-inherited corpus fields, Deviation 5); all reports carry `signoff: {awaiting-human, writer:null}`; machine gate covered by passing tests.
  - deviation adjudications (all accepted):
    1. kms/iot honest zero instances — ACCEPTED: registrations carry explicit denominators, the verbatim corpus-baseline blocker, exit=1, interface-change routing to the dsl-semantic-analysis roadmap; iot schema-root `_dump/nop-app/nop/schema` tracked-in-commit=false with ls-tree provenance. Not fabricated into derivation.
    2. pinned revisions — ACCEPTED (see provenance above; determinism correctly scoped to pins).
    3. after-instance duplicate LIFE dedup — ACCEPTED (mechanical first-wins on 6 duplicate transition declarations, registered in the change-after ledger).
    4. prove-run bound-input face — ACCEPTED: `semantic-assembly-input.json` is a wrapper the bare-`prove` CLI rejects (closed-key, same WI20 Deviations 1 face); the bare-instance CLI run (exit 0, real arith verdict) plus in-tool per-engine reports satisfy the key without touching semantic-core.
    5. zero-`approved` mechanical narrowing — ACCEPTED (field-name false positives vs signoff states correctly separated).
    6. No owner-doc update required — ACCEPTED: §7–§11 / project-attribution already own the report contracts; new registration schemas are tool-side, self-described in `index.json`; no §7–§11 key was introduced outside existing contracts (auditor checked report keys against the routing/index surface).
    7. contract instances — ACCEPTED: two real-anchor contracts, closed keys, both pass `project-profile.mjs check --contract` (auditor re-run exit=0 ×3); `allowedCrossings` limited to actually-crossed surfaces.
  - protection surfaces (auditor-verified): `git diff HEAD`/`git status --porcelain` empty over `tools/semantic-input-derive.mjs`, `tools/semantic-core/*`, `tools/dsl-fact-model.mjs`, `tools/xtend-merge.mjs`, `tools/xdef-metamodel.mjs`, `tools/analysis-denominator.mjs`, `tools/quantity-obligations.mjs`, `tools/project-profile.mjs`, `tools/check-model-consistency.mjs`, `packages/kms-search/src/api-catalog.ts`, `analyzed/`; erp/iot checkout working trees contain no `semantic-verdict-library`/`verdict-library` files (their pre-existing dirt belongs to other sessions, untouched by this plan); roadmap WI21 stays unticked; `docs/logs/` untouched.
  - whole-file ownership: every delivery path is wholly this plan's output — `tools/semantic-verdict-library.mjs` (779 lines, new), `tools/tests/semantic-verdict-library.test.mjs` (new), `profiles/iot.profile.yaml` (new), `profiles/erp.profile.yaml`/`kms.profile.yaml` (whole files as delivered; diff vs HEAD is exactly the `semanticContracts` write-back line, WI17 keys intact), two contract JSONs (new), `tools/data/analysis-denominator-v1.json` (regenerated snapshot, sha matches plan record), `verdict-library/**` 44 files (all machine-generated by the successor tool), the plan file. `project-profile.mjs check` loads erp/kms/iot all exit=0 post-write-back.
  - record-note evaluation: no docs/bugs/ or docs/lessons/ record warranted — zero defects found; the kms/iot zero-derive gap is already durably carried by `fact-model-registration.json` + the dsl-semantic-analysis roadmap interface-change disposition, not a repeated error pattern.

## Deferred But Adjudicated
