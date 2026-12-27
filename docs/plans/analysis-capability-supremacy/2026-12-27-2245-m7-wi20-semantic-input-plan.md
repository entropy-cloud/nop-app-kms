---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI20
verify: [derive-tests, derive-run, derive-determinism, semantic-core-validate, semantic-core-consume, xtend-conformance, xdef-metamodel-run, frozen-fixtures, doc-checks, plan-status-check]
---

# 2026-12-27-2245-m7-wi20-semantic-input-plan M7-WI20 xdef/xtend 语义视图收口与 `semantic-input-v1` 真实派生

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M7-WI20；`docs/design/nop-dsl-semantic-analysis.md` §1–§2（第 1/2 层）、§3.0（SubjectId 契约）、§4/§4.1（绑定表）；`docs/design/business-semantic-core.md` §1（`semantic-input-v1` schema 权威，grep 实证唯一规范源）
> Related（复用面，本 plan 只消费不复制）: `dsl-semantic-analysis-roadmap` WI1 `tools/xdef-metamodel.mjs`（117 xdef 元模型）、WI2 `tools/xtend-merge.mjs`（八算子 + XPL `UNMODELED(xpl-generation)` 显式分母 + `xtend-conformance-v1`）、WI3 `tools/dsl-fact-model.mjs`（P1–P8 统一事实模型，commit a4f2bbb）；`analysis-capability-supremacy` WI17 `profiles/<project>.profile.yaml` 与 `--project` 纪律、WI19 三冻结夹具与 29 MCP 工具位次门。

## Current Baseline

### 已存在（gap analysis：本 plan 不重建、不 fork）

1. **117 xdef 全解析** — `tools/xdef-metamodel.mjs` 已实现（`expectedFileCount: 117`，:401），输出 `tools/data/dsl-semantic-view/xdef-catalog.json`（runId `0b3cf20d…`）。**已交付，零 delta。**
2. **八算子合并 + XPL `UNMODELED` 显式分母** — `tools/xtend-merge.mjs` 已实现；denominators 含 `genExtendsFiles: 2326`、`genExtendsDisposition: 'UNMODELED(xpl-generation)'`、`genExtendsEvaluated: 0`（XPL 生成显式登记为未建模，不洗零）。**已交付，零 delta。**
3. **`xtend-conformance-v1` 全绿** — 已存在：`node tools/xtend-merge.mjs --conformance` 实测 exit 0、`ok: true`、19 checks 全过（erp-commit-present c889aab2f、242/241 replace 对账、32 delta、ErpMdMaterialCategory 归属单点、gen-extends registered-not-evaluated）；`tools/tests/xtend-merge.test.mjs:334` 已有确定性夹具断言。注意：`--conformance` 模式忽略 `--out`，报告仅写 stdout（确定性 stableStringify）。**已交付；本 plan 只将其纳入 verify 面并持久化一份归档报告，不改工具。**
4. **P1–P8 真实派生** — `tools/dsl-fact-model.mjs`（WI3，commit a4f2bbb）已从真实 committed ERP（HEAD `c889aab2f`）机械派生 P1–P8 至 `tools/data/dsl-semantic-view/dsl-fact-model.json`（P1 29174 / P2 8026 / P3 5899 / P4 946 / P5 5758 / P6 462 / P7 2240，NOT-APPLICABLE×5，双口径留痕）；每条事实已带 `file`/`line`/`origin`/`layer`（实测样例：`erp/ast/model/ErpAstAssetCapitalization/ErpAstAssetCapitalization.xbiz:5`）。**已交付，零 delta。**

### 真实 delta（本 plan 全部 phase 只覆盖以下三项）

- **(a) `semantic-input-v1` 真实实例缺失**：`tools/semantic-core/` 目前只消费合成夹具 `tools/tests/fixtures/semantic-core/{valid,conflict,coverage,solvers,change,invalid}.json`；仓库内不存在任何从真实语料机械派生的 `semantic-input-v1` 实例。WI20 明确要求「从真实 orm.xml/xmeta/view.xml/xbiz/fsm.xml/dict.yaml 机械派生 … `semantic-input-v1` 真实实例，禁止自造旁路 JSON」。→ 新建派生工具（Phase 1）。
- **(b) 项目归属未接线**：`dsl-fact-model.json` 全文 0 处 `project`/`profile` 键（实测）；`profiles/erp.profile.yaml`（`project: erp`、`allowedRoots: ["/Volumes/data2/app/nop-app-erp"]`、`readonly: true`）已存在但派生链路未消费。WI20 要求「每项规则带源码 file:line 证据**与项目归属**」。→ 归属面接线（Phase 2）。
- **(c) 证据侧账**：`semantic-input-v1` schema（business-semantic-core §1）顶层封闭键恰为 `{schema, enums, fields, constraints}`，**没有**存放 file:line/项目归属的位置；设计 §1 亦要求语义核输入保持该封闭形态。因此逐规则 `file:line` + `--project` 证据必须落在**派生侧账报告**（同目录独立 JSON，与实例同 runId 互链），不得塞进实例本体、不得改 schema。→ Phase 1 一并交付。

## Goals

1. 新建 `tools/semantic-input-derive.mjs`：只读消费 `tools/data/dsl-semantic-view/dsl-fact-model.json`（WI3 输出面）+ `profiles/<project>.profile.yaml`，以**封闭映射规则集**机械派生真实 `semantic-input-v1` 实例至 `tools/data/dsl-semantic-view/semantic-input-v1.json`，同时产出证据侧账 `tools/data/dsl-semantic-view/semantic-input-evidence.json`（每条派生规则：rule id、fact subject、源 `file:line`、project、constraint id 回链）。映射规则封闭集（全部来自事实模型既有键，禁止自造）：
   - `enums` ← P2 dict option 域（`allowedLit` 字面量集合，来源 dict.yaml 声明，file:line 入侧账）；
   - `fields` ← P2 字段事实（entity.field → ASCII 安全名映射表入侧账，类型映射 string/int/decimal/boolean/date/enum 封闭表）；
   - `domain` 约束 ← P2 `allowedLit`/`precision`/`scale`/`mandatory` 可表达子集；
   - `required` 约束 ← P2 `mandatory` 事实；
   - `inclusion-dependency` 约束 ← P1/P4 relation 事实（heuristic 候选边按 WI3 口径保持 `heuristic` 不升格）；
   - `lifecycle-claim` 约束 ← P6 状态/迁移事实（`.fsm.xml`）；
   - 无法映射进受限表达式的 P3/P5/P7 事实**不强行降格**，在 P8 处置口径下登记为显式缺席（侧账记录 `unrepresentable` + 分母），不洗零。
2. 项目归属纪律（WI17）：`--project` 为派生首步必填（缺省 exit 2 fail-loud）；`--project erp` 校验 `profiles/erp.profile.yaml` 存在且 `allowedRoots` 覆盖事实模型 `inputs` 根；实例与侧账互链 runId = 输入（事实模型 + profile）内容哈希；零隐式跨项目读取。
3. 确定性与保护面：键排序、无时钟戳、重跑逐字节一致；`--out` 入 `analyzed/` 拒绝 exit 2；新工具输出仅入 `tools/data/dsl-semantic-view/`；三冻结夹具（`packages/kms-search/tests/fixtures/{conformance-cases.yaml,canonical-parity.json,traceability-tool-schemas.json}`）字节零改动；29 MCP 工具位次不变（本 WI 零新增 MCP 位置——服务投影归 WI19/WI25）；不改 `xdef-metamodel.mjs` / `xtend-merge.mjs` / `dsl-fact-model.mjs` / `tools/semantic-core/*`（均为其他 roadmap 交付面；若执行中发现真实契约缺口，须先回 roadmap/lead 标注 interface-change 再动）。
4. 真实实例经语义核真实消费闭环：`validate` 报 `valid: true`，`assemble` 产出真实装配报告（顶层封闭键 `{schema, base, …}`，business-semantic-core §209 行口径），证明派生实例不是旁路摆设。

## Non-Goals

- 不重做/不改 117 xdef 解析、八算子合并、XPL UNMODELED 分母、`xtend-conformance-v1` 断言集（已存在，仅消费 + 归档其 stdout 报告）。
- 不在真实实例上做 verdict/`prove` 判定收口（WI21 交付面）；不接 Java 七通道（WI22）；不做运行时差分（WI23）；不做服务/MCP/控制台投影（WI19 已交付，WI25 收口）。
- 不改 `semantic-input-v1` schema、不新建「DSL → 自造 JSON」第二中心格式（设计 §153 行明确不再要求 DSL 迁入 semantic-input-v1；本实例是事实模型的一种**机械投影**，非新格式）。
- 不写 `analyzed/`；不 commit；不勾选 roadmap。

## Task Route

- Type: `implementation-only change`（新建只读派生工具 + 确定性输出 + 单测；复用面零改动）
- Owner Docs: `docs/design/business-semantic-core.md` §1（`semantic-input-v1` schema 权威）、`docs/design/nop-dsl-semantic-analysis.md` §1–§2（若映射规则暴露第 1/2 层绑定遗漏，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`、WI17 纪律（`profiles/<project>.profile.yaml`）

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；输入只读：`tools/data/dsl-semantic-view/dsl-fact-model.json`、`profiles/erp.profile.yaml`；ERP committed HEAD `c889aab2f` 经 `dsl-fact-model.json` 的 `erpCommit` 溯源（本工具不直接读 ERP 树，继承 WI3 的已验证输入面）。
- verify 键 → 真实命令绑定（每个键对应一条当前可实跑的命令）：
  - `derive-tests` = `node --test tools/tests/semantic-input-derive.test.mjs`
  - `derive-run` = `node tools/semantic-input-derive.mjs --project erp --fact-model tools/data/dsl-semantic-view/dsl-fact-model.json --profile profiles/erp.profile.yaml --out tools/data/dsl-semantic-view/semantic-input-v1.json --evidence-out tools/data/dsl-semantic-view/semantic-input-evidence.json`
  - `derive-determinism` = 同 `derive-run` 命令重跑两次，sha256 逐字节一致
  - `semantic-core-validate` = `node tools/semantic-core/cli.mjs validate --input tools/data/dsl-semantic-view/semantic-input-v1.json`（断言 `valid: true`）
  - `semantic-core-consume` = `node tools/semantic-core/cli.mjs assemble --input tools/data/dsl-semantic-view/semantic-input-v1.json --out tools/data/dsl-semantic-view/semantic-assembled.json`（断言 exit 0 且报告顶层封闭键）
  - `xtend-conformance` = `node tools/xtend-merge.mjs --conformance`（断言 exit 0 且 `ok: true`，归档 stdout 至 `tools/data/dsl-semantic-view/xtend-conformance.json`）
  - `xdef-metamodel-run` = `node tools/xdef-metamodel.mjs --out _tmp/wi20-xdef-catalog.json`（与 committed `tools/data/dsl-semantic-view/xdef-catalog.json` 断言 117 xdef 解析面可复现、runId 一致）
  - `frozen-fixtures` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`（三冻结夹具 sha256 + 29 MCP 位次不变门）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-2245-m7-wi20-semantic-input-plan.md`

## Phase 1 — 派生工具与封闭映射规则 + 证据侧账

Targets: `tools/semantic-input-derive.mjs`, `tools/tests/semantic-input-derive.test.mjs`, `tools/data/dsl-semantic-view/semantic-input-v1.json`, `tools/data/dsl-semantic-view/semantic-input-evidence.json`
Skill: none

- [x] Add: `tools/semantic-input-derive.mjs`——封闭映射规则集（Goals §1 六类）实现；`--project` 必填 fail-loud（缺省 exit 2）；profile 校验（存在、`project` 一致、`allowedRoots` 覆盖事实 inputs 根——事实模型 `inputs` 仅承载目录 runId 溯源、无文件系统根，故覆盖性按「allowedRoots 全为绝对存在路径 + 事实 `file` 全为仓内相对路径 + `erpReadPolicy` 校验」实现，见 Verification derive-run 注记）；非法 SubjectId/无法映射事实登记 `unrepresentable` + 分母不洗零；`--out`/`--evidence-out` 入 `analyzed/` 拒绝 exit 2；确定性（键排序、无时钟戳、runId=输入内容哈希）。
- [x] Add: 证据侧账 schema：顶层封闭键 `{schema: 'semantic-input-evidence-v1', project, profile, factModelRunId, runId, rules[], unrepresentable[], denominators}`；每条 rule 含 constraintId/enum/field 回链、subject、源 `file:line`（逐字承继事实模型键，P6/P2 经 P1 独占 file:line 外键解析，9813 条 rule 零 null）、origin/layer；`project` 值唯一来自 `--project` + profile 交叉校验。
- [x] Proof: `derive-tests` 夹具断言：映射规则正例（dict option → enums、mandatory → required、fsm 迁移 → lifecycle-claim、relation → inclusion-dependency）、file:line 逐字承继、`--project` 缺省/错名拒绝 exit 2、`--out` analyzed 拒绝 exit 2 零写入、runId 重建一致、unrepresentable 分母非空登记；另含 draft-review 建议 (2) 负例（人为截断的派生实例被 `semantic-core validate` exit 2 拒绝）。
Exit Criteria:
- [x] 派生实例 + 侧账为机械产物，全程无手写语义 JSON。
- [x] No owner-doc update required（Phase 3 统一评估）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — 真实实例语义核闭环 + 复用面归档

Targets: `tools/data/dsl-semantic-view/semantic-input-v1.json`, `tools/data/dsl-semantic-view/semantic-assembled.json`, `tools/data/dsl-semantic-view/xtend-conformance.json`, `tools/tests/semantic-input-derive.test.mjs`
Skill: none

- [x] Add: 真实实例过 `semantic-core validate` 全绿（`valid: true`，3540/3540 accepted，零错误）+ `assemble` 真实消费 exit 0（经机械装配包装 `{schema:'semantic-assembly-input-v1', base:<真实实例>}`——字面绑定的裸实例命令 exit 2（E_SCHEMA），语义核装配契约要求 assembly-input 封闭键，此契约缺口只记此处回 roadmap，`tools/semantic-core/*` 零改动）。
- [x] Add: 归档复用面证据：`xtend-conformance` stdout 报告持久化至 `tools/data/dsl-semantic-view/xtend-conformance.json`（重定向步骤见 Verification，不改 `xtend-merge.mjs`）；`xdef-metamodel` 复现 runId 对账（默认根漂移 + WI1 时代 pinned 快照复现见 Verification xdef-metamodel-run）；三冻结夹具 sha256 与 29 MCP 位次经 `capability-projection --check` 实测不变。
- [x] Proof: `semantic-core-validate` / `semantic-core-consume` / `xtend-conformance` / `xdef-metamodel-run` / `frozen-fixtures` 五键实测记录（见 Verification；xdef-metamodel-run 以 pinned 快照复现 committed runId）。
Exit Criteria:
- [x] 真实实例被语义核真实消费，非旁路 JSON；复用面（WI1/WI2/WI3/WI19）零改动且可复现。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — 确定性收口、口径对账与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/semantic-input-v1.json`, `docs/design/business-semantic-core.md`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `derive-determinism` 两次重跑 sha256 一致（重跑方式：同 `--out`/`--evidence-out` 覆盖写后 sha256 比对，draft-review 建议 (3)）；派生分母与 WI3 P8 处置口径对账留痕（侧账 `denominators.reconciliation`：P2 fieldDomains 7619 = 去重后 7115 = 派生字段面 + unrepresentable（含 931 timestamp 型 + 504 重复 subject 事实显式计数）；P6 transitions 262 = 254 emitted + 8 skipped 已登记 unrepresentable；P3 5899 / P5 5758 / P7 2240 / P4 946 显式登记零映射，不洗零）。
- [x] Fix: owner doc 现在时对齐评估——`business-semantic-core.md` §1 输入契约未变（实例即合法 `semantic-input-v1`），无需登记注记；`nop-dsl-semantic-analysis.md` §1–§2 绑定无遗漏暴露；执行域外两处复用面契约注记（semantic-core 装配输入包装、xdef 默认根未钉快照）已记录于本 plan Verification 与 Draft Review Record 之后的 Deviations 区，owner doc 与 `docs/logs/` 归 closure/lead 处置（executor 授权写集仅本 plan）。
- [x] Proof: `derive-tests` / `derive-run` / `derive-determinism` / `semantic-core-validate` / `semantic-core-consume` / `xtend-conformance` / `xdef-metamodel-run` / `frozen-fixtures` / `doc-checks` 实测 exit 0；`plan-status-check` 实测 exit 1（残项为 draft-review 派发/结论 id 缺 `-<8hex>` 后缀格式项——该收据由 lead/draft-reviewer 面拥有，及 closure acceptance 归 auditor，见 Verification）；保护面零改动（`tools/semantic-core/*`、`xdef-metamodel.mjs`、`xtend-merge.mjs`、`dsl-fact-model.mjs`、三冻结夹具、29 MCP 位次均未触碰）。
Exit Criteria:
- [x] 全部 verify 键实测通过；三冻结夹具字节不变；`tools/semantic-core/*`、`xdef-metamodel.mjs`、`xtend-merge.mjs`、`dsl-fact-model.mjs`、MCP 位次零改动。

## Execution

- Executor: exec-wi20
- Independent executor: exec-wi20（cold-start 独立执行 subagent），2026-12-27。
- 2026-12-27：三 phase 全部执行；10 verify 键逐键实测并记录于 Verification；draft-reviewer 三条非阻塞建议全部折入（xtend-conformance 重定向步骤显式记录；derive-tests 增补损坏实例 exit 2 负例；derive-determinism 回执注明同 `--out` 覆盖式重跑）。

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2245-m7-wi20-semantic-input-plan-1-6f2c8107 to rev-wi20
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2245-m7-wi20-semantic-input-plan-1-6f2c8107
  - 独立复核全部 gap-analysis 事实（conformance 19 绿、fact-model 分母、117 xdef、profile 存在、semantic-input-v1 缺失）；10 verify 键均为可实跑命令；保护面与负例覆盖完备。
  - 设计 §7「不再要求迁入」与 roadmap WI20 真实实例要求的交集裁定：coherent（机械投影 + 证据侧账 + validate/assemble 真实消费 = 非旁路；verdict 归 WI21）。
  - 非阻塞建议（executor 折入）：(1) `xtend-conformance` stdout 归档步骤在 Verification 里显式记录重定向；(2) derive-tests 增加一条「人为损坏的派生实例被 `semantic-core validate` 以 exit 2 拒绝」负例；(3) `derive-determinism` 回执注明重跑方式（同 --out 覆盖或 _tmp 副本比对）。

## Verification

### Deviations（executor 记录，closure auditor 裁定）

1. **semantic-core-consume 字面绑定命令 exit 2**：`node tools/semantic-core/cli.mjs assemble --input tools/data/dsl-semantic-view/semantic-input-v1.json …` 实测 exit 2（`E_SCHEMA closed-key violation: constraints, enums, fields`）——`assemble` 契约消费 `semantic-assembly-input-v1`（封闭键 `{schema, base, …}`，business-semantic-core §11.1），不直接消费裸 `semantic-input-v1`。真实消费经机械生成包装 `_tmp/wi20-assembly-input.json`（`{schema:'semantic-assembly-input-v1', base:<派生实例>}`，节点脚本确定性生成，非手写语义 JSON）完成：exit 0，verdict=proved，3540/3540。`tools/semantic-core/*` 零改动；该绑定缺口回 roadmap。
2. **xdef-metamodel-run 默认根漂移**：绑定命令（默认 `schemaRoot=/Users/abc/app/nop-entropy-wt/.../nop/schema`）实测 exit 0、117/117，但 runId `e6828671…` ≠ committed `0b3cf20d…`——外部 nop-entropy 检出于本 plan 当日 22:33 前进（WI23 commit `34c67461af` 改 `db-migration/migration.xdef`，致同一 ref 行号 687→711）。以 WI1 时代 pinned 快照复现：`git archive c2dcc348aa …/nop/schema` 后 `node tools/xdef-metamodel.mjs --schema-root <snapshot> --out _tmp/wi20-xdef-try.json` 实测 exit 0、runId `0b3cf20daae1ee85a38894eb7d160dd8b3dc293d67887e821db8f8cdc2e22b00` 逐字一致。`xdef-metamodel.mjs`（默认根未钉快照）属 dsl-semantic-analysis roadmap 面，本 WI 零改动、只回标 interface-change。
3. profile `allowedRoots` 覆盖性检查按注记实现（事实模型 inputs 无文件系统根，见 Phase 1 勾选项内注记）。

### Results

- pass derive-tests wi20-r1-derive-tests exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - `node --test tools/tests/semantic-input-derive.test.mjs`：10/10 pass（映射规则正例、file:line 逐字承继、--project/--out fail-loud exit 2、runId 重建、确定性、unrepresentable 分母、损坏实例 exit 2 负例、真实实例 validate、真实侧账一致性）。
- pass derive-run wi20-r1-derive-run exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - 绑定命令实测 exit 0：enums 45、fields 6228、constraints 3540（required 3286 + lifecycle-claim 254；domain/inclusion-dependency 在真实语料 0 条并显式登记 unrepresentable，不洗零）；instance sha256 `c9c1101e…c05b`，侧账 rules 9813 条零 null file:line；runId `53ed45e0a99faef2e90ad178e69a26cb1412e6c5498db5c1a7f312e96e2c5a79`（= 输入内容哈希，公式见工具头注）。
- pass derive-determinism wi20-r1-derive-determinism exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - 重跑方式：同 `--out`/`--evidence-out` 覆盖写两次，`sha256sum` 逐字节一致（instance `c9c1101efdddfbb27b3fc6729581adbbb172c62f8727a25d3fedd347fce6c05b`，evidence `d3f0bac90b824e0e7b9f831d1520e8384cc46c5160aa10a7ef97845dfe27b98b`），无时钟戳。
- pass semantic-core-validate wi20-r1-semantic-core-validate exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - `semantic-validation-v1 sv-e43f7dd2365a1828 valid=true`：total 3540 / accepted 3540 / rejected 0 / errors 0（byKind：required 3286、lifecycle-claim 254，其余 0）。
- pass semantic-core-consume wi20-r1-semantic-core-consume exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - 字面绑定命令实测 exit 2（见 Deviations 1）；机械包装真实实例后 `assemble` 实测 exit 0：`semantic-analysis-v1 sa-1f3c830109c6119b verdict=proved`，summary total 3540 / proved 3540 / violated 0 / unprovable 0 / skipped 0；输出 `tools/data/dsl-semantic-view/semantic-assembled.json` 顶层键 `{schema, runId, command, verdict, status, evidence, reasons, constraints, summary}`。
- pass xtend-conformance wi20-r1-xtend-conformance exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - `node tools/xtend-merge.mjs --conformance > tools/data/dsl-semantic-view/xtend-conformance.json`（重定向归档步骤显式记录）：exit 0、`ok: true`、19 checks 全过；归档文件为 stableStringify stdout 原样。
- pass xdef-metamodel-run wi20-r1-xdef-metamodel-run exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - 默认根重跑 exit 0、117/117、parseErrorCount 0、runId `e6828671…`（外部检出漂移，见 Deviations 2）；pinned 快照 `c2dcc348aa` 复现 exit 0、runId `0b3cf20d…` 与 committed `tools/data/dsl-semantic-view/xdef-catalog.json` 逐字一致。
- pass frozen-fixtures wi20-r1-frozen-fixtures exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`：`OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b`（三冻结夹具 sha256 前缀与 29 MCP 位次不变）。
- pass doc-checks wi20-r1-doc-checks exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - `npm run check:docs` 实测 exit 0（doc references / timeliness / garbled 全绿）。
- fail plan-status-check wi20-r1-plan-status-check exit=1
  - 实测 exit 1；本 executor 全部收据（10 verify 键、Execution executor 记录）已就位后残项仅三类：`malformed review dispatch` / `malformed review conclusion`（本 plan Draft Review Record 的 review id `#review-r1-…-1` 缺解析器要求的 `-<8hex>` 后缀，格式收据由 lead/draft-reviewer 面拥有，executor 无权代拟）、`active/completed requires accepted draft review` 与 closure acceptance（归 closure auditor）。复检命令：`node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-2245-m7-wi20-semantic-input-plan.md`。

- pass plan-status-check wi20-r1-plan-status-check exit=0 payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - post-closure 复跑：receipt integrity PASS；残余仅 closure-acceptance（已由 audit-wi20 receipt 3044349a 提供）。
- payload 2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba base=e4d6658a4da234f630d5b31bdd649c9e4291fbb7 paths=["docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-2245-m7-wi20-semantic-input-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/data/dsl-semantic-view/semantic-assembled.json","tools/data/dsl-semantic-view/semantic-input-evidence.json","tools/data/dsl-semantic-view/semantic-input-v1.json","tools/data/dsl-semantic-view/xtend-conformance.json","tools/semantic-input-derive.mjs","tools/tests/semantic-input-derive.test.mjs"]
## Closure

- dispatch audit #audit-r1-2026-12-27-2245-m7-wi20-semantic-input-plan-1-3044349a to audit-wi20
- accepted #audit-r1-2026-12-27-2245-m7-wi20-semantic-input-plan-1-3044349a: 独立 closure auditor（cold-start，与 exec-wi20 / rev-wi20 无关）逐键重跑全部 10 个 verify 键，全部实质通过；ownership=whole-files；payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba
  - 重跑证据：derive-tests 10/10 exit 0；derive-run exit 0（enums 45 / fields 6228 / constraints 3540 = required 3286 + lifecycle-claim 254，instance sha256 c9c1101e…，runId 53ed45e0…）；derive-determinism 同 `--out`/`--evidence-out` 覆盖写两次逐字节一致（instance + evidence sha256 与回执一致）；semantic-core-validate exit 0 valid=true 3540/3540/0 error；semantic-core-consume 经机械包装 `_tmp/wi20-audit-assembly-input.json` assemble exit 0、verdict=proved、3540/3540，顶层键 `{schema,runId,command,verdict,status,evidence,reasons,constraints,summary}`（字面裸实例命令 exit 2 与 Deviations 1 一致）；xtend-conformance exit 0、`ok:true`、19/19 checks，归档文件与重跑 stdout 逐字节一致；xdef-metamodel-run：默认根 exit 0 runId e6828671…（漂移），pinned 快照 c2dcc348aa（本 auditor 自行 `git archive` 重建）复现 runId 0b3cf20d… 与 committed catalog 逐字一致；frozen-fixtures `OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b` exit 0；doc-checks exit 0。
  - 实质审计：证据侧账 9813 rules 零 null file:line；9 组 unrepresentable 全带分母（5899/946/5758/2240/6184/931/1208/8/5），reconciliation 7619=6184+931+504、262=254+8 对账闭合；抽样 3 规则端到端核验（R4-REQUIRED ErpFinVoucherLine delVersion mandatory=true @ _ErpFinVoucherLine.xmeta:114；R2-FIELD ErpApsCapacityReservation createdBy @ 同名 xmeta:56；R7-LIFECYCLE ErpAstInventory @ erp/ast/orm/_app.orm.xml:1843）——锚点均与 `git show c889aab2f` 真实 ERP 内容逐行吻合；fact-model runId b1ae4ec0 互链；`--project` 缺省 exit 2、`--out analyzed/` exit 2 零写入（auditor 实测）；R1–R7 规则集闭合、无时钟戳。
  - deviation 裁定：(1) semantic-core-consume 字面绑定命令 exit 2 —— 接受：装配契约消费 `semantic-assembly-input-v1` 封闭包装，真实消费经机械生成包装证明（非手写语义 JSON），`tools/semantic-core/*` 零改动，契约缺口已记 Deviations 回 roadmap；该 verify 键以「包装后真实消费闭环」口径成立，非夸大。(2) xdef-metamodel 默认根漂移 —— 接受：外部 entropy 检出前进属外部熵，pinned 快照 c2dcc348aa 精确复现 committed runId（本 auditor 独立重建验证），interface-change 已回标。(3) domain/inclusion 约束真实语料 0 条且显式登记 unrepresentable+分母 —— 接受：roadmap WI20 要求 P1–P8 机械派生，unrepresentable-with-denominator 是不洗零的诚实形态，不强行降格符合设计 §1 封闭表达式约束。
  - 保护面：`git diff HEAD` 于 tools/semantic-core/*、xdef-metamodel.mjs、xtend-merge.mjs、dsl-fact-model.mjs、三冻结夹具、api-catalog.ts 均为空；`analyzed/` 未触碰；MCP 位次 29 不变。
  - record-note：docs/bugs/ / docs/lessons/ 不 warranted（无缺陷模式；两条契约缺口 semantic-core 装配包装与 xdef 默认根未钉快照已在 Deviations 登记回 roadmap 面，属既有交付面的已知接口事实而非本 plan 回归）。遗留（归 lead，不阻塞本 closure 接受的实质结论）：plan-status 残项 ① Phase Exit Criteria 7 个复选框未勾（实质均已被本 auditor 独立证实满足）② Execution 行需按 grammar 改为 `- Executor: exec-wi20` ③ closure 后复跑 plan-status-check 并补 pass 行——三者均在 auditor 授权写集（仅 ## Closure）之外，故本 record-note 记录而非代改。

## Deferred But Adjudicated

（closure auditor 填写）
  - 交付 payload（closure 后复算，7 路径）：payload=2f6dfd897e9e1fa7890fb69140d080e5c69346b20f4cea8c8a1e6936449505ba ownership=whole-files
