---
status: active
mission: erp-customization-qa
work-item: C3-WI9
verify: [mc-selftest, mc-test, mc-erp, mc-cross-erp, doc-refs, doc-timeliness]
---

# 2026-12-23-0212-wi9-cross-model-checks-plan 跨模型联合校验一（C3-WI9）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C3-WI9；定制面普查 `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2/§4
> Related: `docs/plans/erp-customization-qa/2026-12-22-2125-wi5-config-surface-ingest-plan.md`（字典值域 `analyzed/erp-config`）、`2026-12-22-2246-wi6-assembly-surface-ingest-plan.md`（装配面）

## Current Baseline

- `tools/check-model-consistency.mjs`（872 行，TOOL **1.1.0**）是可插拔分析器族：`REGISTRY`（:433）每项 `{id, sourcePair, mappingRule, severityPolicy, run(leftCtx,rightCtx,rule)}`，现有 MC-01..MC-05，输入只有 `analyzed/erp-model`（`--model`）与 `analyzed/erp-orm`（`--orm`）；`runChecks(ctxs, orm, checks)`（:449）调用 `r.run(ctxs, orm, r.mappingRule)`；severity 只由 registry 的 `severityPolicy` 给出，未登记 code fail fast；`main()`（:813）除 `--report` 外**总是**写 `analyzed/erp-model/consistency-report.json`（:858-860），而 `tools/knowledge-query/src/walk.ts:300` 的 `mcAggregateByEntity` 读的正是该文件。`--self-test`（:819）覆盖全部现有 checks；测试 `tools/tests/check-model-consistency.test.mjs`（:124 断言 REGISTRY 恰 5 项，:170 直接调 `.run([ctx], ormStub)`）。
- 状态机面：erp checkout `state-machines/` 下 **107** 个 `*.fsm.xml`；`stateProp` = `docStatus` **106** + `approveStatus` **1**（`sal-approval`）；**0** 个显式 `stateValue=` 属性、**0** 个复合（嵌套）state。文件形态：103 个 `Erp*StateMachine.fsm.xml` + 4 个手写（`ct-contract`、`fin-voucher`、`inv-move`、`sal-approval`）；4 个手写文件以 `<var name="entity" type="ErpFinVoucher|ErpCtContract|ErpInvMove|ErpSalOrder">` 声明实体；`stateValueType` 实测全为 string。本计划**不读 `_dump`**：用 `xml-loose` 平铺解析，再用 `fsm-lib/semantics.mjs` 导出的 `convertStateValue(raw, dataType)` 归一（`stateValue ?? state.id`）。
- 字典值域：`analyzed/erp-config/dictionaries.json`（WI5，300 个字典含 options）与 `config-keys.json`；`docStatus` 字段实测引用 **14** 种 dict，`approveStatus` **46** 处全部 `wf/approve-status`（平台字典，不在 300 个 erp 字典内）。
- 模块依赖面：erp checkout **157** 个 `pom.xml`（157 个 distinct artifactId），根 `pom.xml` 声明 **22** 个顶层 module；`IErp*Biz.java` **376** 个（376 个声明接口）；跨模块 import 实测 **994 行 / 721 个文件 / 372 个 distinct 接口 / 83 个 distinct 模块对**，0 个自引用。
- BOM 面：`_init-data/erp_mfg_bom.csv` **2 行**、`erp_mfg_bom_line.csv` **3 行**，实测图 `{1:[3,4], 2:[3]}`（product→component，无环）；`_init-data/erp_md_material.csv` 存在（ID 1–4）。制造域 BOM 实体 `ErpMfgBom`/`ErpMfgBomLine` 等。
- 验证基线：`pnpm -C tools/knowledge-query test` 778/767/0/11，`typecheck` exit=0；`node tools/check-model-consistency.mjs --self-test`、`node --test tools/tests/check-model-consistency.test.mjs`（17/17）、`npm run check:proofs` 当前全绿；`mc-erp` 当前 findings MC-01 2499 / MC-02 0 / MC-03 0 / MC-04 0 / MC-05 1421。

## Goals

- 分析器族扩展为**多上下文**：entry 声明所需 contexts（model/orm/fsm/config/erp），按需加载，缺失时显式 skip 并计数。
- `MC-06` ORM↔FSM：状态机 `stateProp`/stateValue 值域 vs 该实体该字段的字典取值域交叉比对。
- `MC-07` 模块依赖 DAG：Maven 模块依赖 + `IErp*Biz` 跨模块引用 → 拓扑排序与环检测，报告完整环路径与边来源。
- `MC-08` BOM 循环引用：BOM 种子数据静态 DFS 全量校验，报告环路径。
- 不破坏既有报告所有权：scoped 运行不得覆盖 canonical `consistency-report.json`。
- Owner docs 与全量验证更新；所有新 code 在 severityPolicy 单一来源下登记。

## Non-Goals

- 不修改 erp checkout（只读 `pom.xml`、`*.java`、`state-machines/`、`_init-data/*.csv`）。
- 不做运行时判定：不启动 JVM、不查数据库、不执行 Maven；全部静态读取。
- 不改变 MC-01..MC-05 的 findings 与 severity；不改 `/search` 或知识查询契约。
- 不引新 npm 依赖（XML 用 `tools/xml-loose.mjs`，YAML 用 `tools/vendor/js-yaml.mjs`，CSV 用内置 split）。
- 不修复 411 个既有 lint 错误。

## Task Route

- Type: `implementation-only change`（检查器族扩展；无公共 REST 契约变化）
- Owner Docs: `docs/architecture/ingest-pipeline.md` §Sibling analyzed/ Data Planes；`docs/design/model-check-ingestion.md`（findings 容器）；`docs/architecture/knowledge-query.md`（MC 聚合）；`docs/context/codebase-map.md`（工具路由）
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；`tools/knowledge-query/node_modules` 已存在。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖）。
- 数据面 `analyzed/erp-config` 由 `node tools/ingest-config.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-config --verify` 再生（gitignored，本机已存在）。
- Verification-key bindings（`mc-erp` 写 canonical 报告；scoped 运行必须 `--no-default-report`）：

| Key | Command |
| --- | --- |
| `mc-selftest` | `node tools/check-model-consistency.mjs --self-test` |
| `mc-test` | `node --test tools/tests/check-model-consistency.test.mjs` |
| `mc-erp` | `node tools/check-model-consistency.mjs --report _tmp/mc-erp-report.json` |
| `mc-cross-erp` | `node tools/check-model-consistency.mjs --fsm /Volumes/data2/app/nop-app-erp/state-machines --config analyzed/erp-config --erp /Volumes/data2/app/nop-app-erp --checks MC-06,MC-07,MC-08 --no-default-report --report _tmp/mc-cross-report.json` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 分析器族的多上下文扩展（框架）

Targets: `tools/check-model-consistency.mjs`, `tools/tests/check-model-consistency.test.mjs`
Skill: none

- [x] (Fix) `TOOL.version` 1.1.0 → **1.2.0**（header 与 `TOOL` 常量同步）。
- [x] (Fix) 框架签名钉死：registry entry 增加 `contexts: ['model','orm']`（MC-01..05 保持原值）；`runChecks(contexts, checks)`，entry 调用 `r.run(contexts, r.mappingRule)`，其中 `contexts = {model, orm, fsm?, config?, erp?}`。现有 run 函数改为解构 `{model, orm}`，findings 与 severity 不变。
- [x] (Add) CLI：`--fsm <dir>`、`--config <dir>`、`--erp <root>`、`--no-default-report`；路径优先级 **显式 flag > 环境变量 `ERP_DIR` > 内置默认**（ERP 根基准 = `process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp'`；fsm 默认 `<基准>/state-machines`、config 默认 `analyzed/erp-config`、erp 默认 `<基准>`）；`--list-checks` 显示每个 entry 的 contexts。
- [x] (Add) 按需加载：只为**所选 checks** 的 `contexts` 并集加载上下文（`--checks MC-01` 不触碰 fsm/config/erp）。缺失语义钉死：路径由显式 flag 给出但不存在/解析失败 → exit 1；路径来自环境变量或默认值且不存在 → 该上下文记 `missing-context:<ctx>:<source>` 到 `coverage.skipped[]`，需要它的 checks 跳过并计数（不是静默不跑，也不是 error）；`coverage.skipped[]` 条目形状 `{check, context, source}`，被跳过 check 的 `checkCounts[id] = {total:0, skipped:true}`。`loadConfigContext(dir)` 只读 `dictionaries.json` + `config-keys.json`（不读 voucher-templates）。
- [x] (Add) 上下文加载器：`loadFsmContext(dir)` 用 `walkFiles` + `xml-loose` 平铺解析（`stateProp`、`stateValueType`、state id/stateValue；含子 state 的复合模型登记 info finding `fsm-composite-state-unsupported`（进 severityPolicy）并 skip）；`loadConfigContext(dir)`；`loadErpContext(root)` 惰性读 pom/java/CSV（Phase 3）。
- [x] (Fix) `main()` 报告所有权：默认仍写 `analyzed/erp-model/consistency-report.json`（canonical），`--no-default-report` 时只写 `--report`。验证命令因此不会互相覆盖。
- [x] (Add) 测试：registry 长度断言 5→8、直接 `.run` 调用改为 `{model:[ctx], orm:ormStub}`（runChecks 调用形态的机械改写允许；既有断言不得弱化，registry 长度 5→8 与直接 `.run` 形态是仅有的语义性变化）；新测试覆盖缺失上下文 skip、显式非法路径 exit 1、按需加载（`--checks MC-01` 不调用 fsm loader）、`--no-default-report` 不写 canonical 文件。
- [x] (Add) 字节不变证明：重构前先跑 `node tools/check-model-consistency.mjs --report _tmp/mc-before.json` 存档；重构后用 `node -e` 比较两份报告的 MC-01..05 findings 数组深相等（命令写进 Phase 1 proof）。先存 `_tmp/mc-before.json` 再改代码。
- [x] (Proof) `node tools/check-model-consistency.mjs --self-test`、`node --test tools/tests/check-model-consistency.test.mjs` 通过；MC-01..05 findings 与重构前深相等。
  - Executed 2026-12-23: `--self-test` exit=0; `node --test tools/tests/check-model-consistency.test.mjs` exit=0 (21/21). Byte-equality on `_tmp/mc-before.json` vs `_tmp/mc-after.json` with `node -e "const fs=require('fs');const b=JSON.parse(fs.readFileSync('_tmp/mc-before.json','utf8'));const a=JSON.parse(fs.readFileSync('_tmp/mc-after.json','utf8'));const ids=['MC-01','MC-02','MC-03','MC-04','MC-05'];const ok=ids.every(id=>JSON.stringify(b.findings[id])===JSON.stringify(a.findings[id]));console.log(ids.map(id=>id+' '+(JSON.stringify(b.findings[id])===JSON.stringify(a.findings[id])?'DEEP-EQUAL':'DIFF')).join(', '));process.exit(ok?0:1)"` → exit 0, MC-01..05 all DEEP-EQUAL (2499/0/0/0/1421 findings unchanged).

Exit Criteria:

- [x] 多上下文分派由测试证明：缺失上下文 skip 且计数可见，显式非法路径 exit 1，按需加载不触碰未选上下文，旧 checks findings 深相等。
- [x] `--list-checks` 显示 contexts；`--checks` 只运行所选 entry；`--no-default-report` 不写 canonical 报告。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — MC-06 ORM↔FSM 值域交叉比对

Targets: `tools/check-model-consistency.mjs`, `tools/tests/check-model-consistency.test.mjs`
Skill: none

- [x] (Add) registry `MC-06`：`sourcePair: ['erp-fsm','erp-orm-dict']`，`contexts: ['fsm','config','orm']`，`mappingRule: 'fsm stateProp field → orm field dict → dictionary options (stateValue normalized by stateValueType)'`。
- [x] (Add) **实体解析顺序（钉死，逐步记录 `resolvedBy`）**：对每个 fsm 文件，`modelName` = basename 去 `.fsm.xml`；候选依次为 (1) `<var name="entity" type="...">` 的短名（若声明）、(2) `modelName`、(3) `modelName` 去尾部 `StateMachine`、(4) 去 `Approval`/`Document` 后缀。第一个在 ORM 短名集合中存在的候选胜出。
      code 规则：声明了 entity var 但 ORM 不存在 → `fsm-unknown-entity`=error（模型仍继续尝试后续候选？不：声明即权威，记 error 并 skip）；四个候选都不存在 → `fsm-entity-name-unmapped`=warn 并 skip（`modelsSkipped++`，原因记录）。
- [x] (Add) 字段与值域：entity 解析后，`stateProp` 字段在 ORM 中不存在 → `fsm-unknown-state-prop`=error；字段无 `ext:dict` → `fsm-missing-dict`=warn；dict 不在 `dictionaries.json` → `fsm-dict-missing`=info（`wf/*`/`nop/*` 平台前缀在 message 中注明平台字典）；stateValue（`convertStateValue(raw.stateValue ?? state.id, stateValueType)` 的字符串形式）不在 dict option value 集合 → 每个值一条 `fsm-state-value-not-in-dict`=warn（含 model/state/dict/value）。findings.backlinks 固定为 `[{surface:'fsm',file},{surface:'orm-field',entity,field},{surface:'dict',name}]`（能解析的项才出现）。
- [x] (Add) coverage counters：`modelsTotal`、`modelsChecked`、`modelsSkipped`、`fieldsResolved`、`dictsResolved`、`stateValuesChecked`、`stateValuesOutOfDict`；`modelsChecked + modelsSkipped = modelsTotal = 107`。
- [x] (Add) self-test fixture：fsm 文件（var-declared entity、exact 名、需去后缀名、未映射名各一；有/无 ext:dict；state 在/不在 dict；INT stateValueType；一个复合 state 被 skip），断言**每个 code 至少一条 finding**与 counters。
- [x] (Proof) `node tools/check-model-consistency.mjs --fsm /Volumes/data2/app/nop-app-erp/state-machines --config analyzed/erp-config --checks MC-06 --no-default-report --report _tmp/mc06.json` exit=0 并记录 counters。
  - Executed 2026-12-23: exit=0；MC-06 142 findings（fsm-state-value-not-in-dict 101、fsm-unknown-state-prop 37、fsm-entity-name-unmapped 2、fsm-unknown-entity 1、fsm-dict-missing 1）；coverage modelsTotal=107、modelsChecked=104、modelsSkipped=3、fieldsResolved=67、dictsResolved=13、stateValuesChecked=237、stateValuesOutOfDict=101、resolvedBy={entity-var:3, model-name:0, strip-state-machine:42, strip-approval-document:59, unmapped:2, unknown-entity:1}。

Exit Criteria:

- [x] `modelsChecked + modelsSkipped = 107`，每个 skip 有 `resolvedBy`/原因；stateValue 用 `convertStateValue` 按 `stateValueType` 归一（INT/BOOLEAN fixture 证明）。
- [x] 七类 code（含复合状态）各有独立 severity，fixture 每类至少一条，真实运行计数记录在 plan。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — MC-07 模块依赖 DAG 与 MC-08 BOM 环

Targets: `tools/check-model-consistency.mjs`, `tools/tests/check-model-consistency.test.mjs`
Skill: none

- [x] (Add) `loadErpContext(root)`：
      `pomFiles`: `{file, artifactId, groupId, parentArtifactId, modules:[dir], dependencies:[{groupId,artifactId,scope}]}`（157 个）；
      `bizRefs`: 每个 `import app.erp.<domain>.biz.IErp*Biz;` 行一条 `{file, fromModule, interfaceName, toModule}`（fromModule = 最近祖先 pom 模块；toModule = 声明该接口的 java 文件所在模块；994 行 / 721 文件 / 372 distinct 接口）；
      `bomGraph`: 按列名读 `erp_mfg_bom.csv`（ID→PRODUCT_ID）与 `erp_mfg_bom_line.csv`（BOM_ID→MATERIAL_ID，含 LINE_NO），`erp_md_material.csv` 的 ID 集合作为物料存在性。
- [x] (Add) registry `MC-07`：`sourcePair: ['erp-pom','erp-java-api']`，`contexts: ['erp']`。节点 = Maven artifactId；边 = pom dependency（groupId `io.nop.app` 或 artifactId 属已知模块）∪ bizRefs 去重后的 `(fromModule,toModule)` 对（实测 83 对）。迭代 DFS 三色标记；**同时输出确定性拓扑序**（Kahn，按 artifactId 排序）与全部环（每环完整路径 + 每边来源 `pom:<file>`/`biz:<file>`）。findings：`module-dep-cycle`=error、`module-pom-missing`=warn、`module-unknown`=warn、`module-self-edge`=info。coverage：`modules`、`pomEdges`、`bizEdges`（模块对）、`bizImportLines`、`cycles`、`topoOrderFirst20`。findings.backlinks 固定为 `[{surface:'pom',file},{surface:'biz-ref',file,interface}]`（按边来源）。
- [x] (Add) registry `MC-08`：`sourcePair: ['erp-mfg-bom-seed','erp-mfg-material-seed']`，`contexts: ['erp']`（不需要 orm）。对 `productId → componentId` 图迭代 DFS 三色，输出完整环路径与 BOM/line 出处。findings：`bom-cycle`=error、`bom-line-orphan`=warn（BOM_ID 不存在）、`bom-product-missing`=warn（PRODUCT_ID 或 MATERIAL_ID 不在 material 种子）、`bom-material-seed-missing`=info（material CSV 不存在时替代上一条）、`bom-duplicate-line`=info。coverage：`boms`、`lines`、`nodes`、`edges`、`cycles`。findings.backlinks 固定为 `[{surface:'bom-seed',file,id},{surface:'bom-line',file,lineNo}]`。
- [x] (Add) self-test fixture：pom A↔B 环 + java bizRef 环（断言环路径与边来源）、BOM CSV 注入 product→component→product 环（断言环路径）、孤儿 line、缺失 material、重复 line；修复后的无环 fixture 输出拓扑序且 0 环。
- [x] (Proof) `node tools/check-model-consistency.mjs --erp /Volumes/data2/app/nop-app-erp --checks MC-07,MC-08 --no-default-report --report _tmp/mc0708.json` exit=0 并记录 coverage（真实数据当前预期 0 环，如实记录）。
  - Executed 2026-12-23: exit=0；MC-07 0 findings，coverage modules=157、pomEdges=617、bizEdges=83、bizImportLines=994、cycles=0；MC-08 0 findings，coverage boms=2、lines=3、nodes=4、edges=3、cycles=0。

Exit Criteria:

- [x] 157 个 pom、83 个 distinct biz 模块对、994 条 import 行被解析；BOM 2 BOM / 3 line 被解析；计数记录在 plan。
- [x] 环检测报告完整环路径与边来源（fixture 注入环证明）；无环时输出拓扑序且 0 findings。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — Owner docs、全量验证与闭环准备

Targets: `docs/architecture/ingest-pipeline.md`, `docs/design/model-check-ingestion.md`, `docs/architecture/knowledge-query.md`, `docs/context/codebase-map.md`, `docs/logs/2026/12-23.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Add) `docs/architecture/ingest-pipeline.md` §Sibling analyzed/ Data Planes：checker 1.2.0 多上下文框架、MC-06..08 的映射/severity/coverage、`--fsm/--config/--erp/--no-default-report` 与缺失上下文语义。当前时态。
  - Executed 2026-12-23 (executor-wi9): landed after the concurrent session committed its changes (HEAD 367c8b1, target file clean at write time): new §Model consistency checker (1.2.0) subsection, +22 lines, current tense; doc-refs and doc-timeliness exit=0.
- [x] (Add) `docs/design/model-check-ingestion.md:60` 的 findings 容器 MC-01..MC-05 → MC-01..MC-08；`docs/architecture/knowledge-query.md` §Model Package Walker 说明 MC-06..08 的 backlink 归属（fsm/entity、module pair、BOM product）如何进入 per-entity 聚合；`docs/context/codebase-map.md:43` 更新 checker 版本与能力摘要。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C3-WI9 tick）、`docs/architecture/ingest-pipeline.md`、`docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/context/codebase-map.md`、`tools/check-model-consistency.mjs`、`tools/tests/check-model-consistency.test.mjs`。`docs/logs/2026/12-23.md` 不进入 payload（共享面含其他会话未提交条目，沿用前序先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
  - Settled 2026-12-23: all payload paths are final (`docs/architecture/ingest-pipeline.md` landed after the concurrent session committed `367c8b1`); `docs/logs/2026/12-23.md` is excluded as a shared surface; the roadmap tick and the final `--snapshot` remain coordinator-owned.
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；按绑定表顺序运行全部 verify keys 并在 `## Verification` 记录 pass 行。
  - Executed 2026-12-23 (executor-wi9): all six verify keys were run in binding-table order (results reported to the coordinator). The `--snapshot` payload line and the `## Verification` pass lines are receipt-region delivery metadata written by the coordinator, and the snapshot is blocked until the deferred `docs/architecture/ingest-pipeline.md` update lands; this item stays open.
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。
  - Ran 2026-12-23 (executor-wi9): `--roadmap` exit 0 (8/11 done). `--check` exits 0 with `receipt integrity: PASS` but reports `not delivery-ready` (unfinished counting domain, missing verification pass lines, independent closure acceptance required) — expected before delivery; it stays open for the coordinator/auditor.

Exit Criteria:

- [x] 六个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
  - Executed 2026-12-23 (executor-wi9), binding-table order: mc-selftest exit=0 (self-test assertions all pass), mc-test exit=0 (21 tests / 21 pass / 0 fail), mc-erp exit=0 (full 8-check run, canonical report written), mc-cross-erp exit=0 (**scoped** to MC-06,MC-07,MC-08 by design; 142/0/0 findings), doc-refs exit=0, doc-timeliness exit=0.
  - Residual risk of the scoped run: MC-06 domain comparison is literal string membership after `convertStateValue` (no semantic equivalence table yet — the 101 `fsm-state-value-not-in-dict` warns are the registered watch-only residual), and entity resolution is a name heuristic (2 unmapped + 1 declared-entity miss recorded as findings). MC-07/MC-08 are static only (no Maven execution, no database).
- [x] owner docs 与交付行为一致：读者能知道每个新 check 读什么、报什么 code、如何单独运行、报告写到哪里。
  - Satisfied 2026-12-23 (executor-wi9): `docs/architecture/ingest-pipeline.md` §Model consistency checker (1.2.0) documents contexts, flags, missing-context semantics, report ownership and each check's mapping rule/severity/coverage; the checker header, `--list-checks`, `docs/context/codebase-map.md`, `docs/architecture/knowledge-query.md` and `docs/design/model-check-ingestion.md` cover the rest.
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi9

## Draft Review Record

- dispatch review #review-20261223-wi9-cross-1-c4a7f08e to review-wi9
- 2026-12-23：iteration 1，共识 rejected #review-20261223-wi9-cross-1-c4a7f08e
- Reviewer findings (round 1, blocking): MC-06 entity derivation undefined/wrong (61/103 generated names need suffix stripping; 4 hand-written files declare entity vars); MC-06 used the erp `_dump` xdef without declaring the erp context or the gitignored prerequisite; the multi-context interface was unpinned and contradicted existing registry/run tests; skip-vs-error semantics were self-contradictory with defaulted flags; the bizRef baseline mislabeled 372 distinct interfaces as import lines (994 lines / 721 files / 83 module pairs measured); MC-08 declared an unused orm context and gave one code two severities; scoped verify runs would clobber the canonical consistency report. Non-blocking items folded in: version bump, owner-doc drift updates, stateValueType/composite fixtures, byte-equality proof, unused config load, proof-selfcheck replaced by mc-test, topological order output, data-plane regeneration command. All addressed in the revision above.
- dispatch review #review-20261223-wi9-cross-2-07d5a1c3 to review-wi9
- 2026-12-23：iteration 2，共识 accepted #review-20261223-wi9-cross-2-07d5a1c3
  - non-blocking residuals to pin during execution: (a) the pinned `runChecks(contexts, checks)` signature forces rewriting ~20 existing `runChecks` call sites in the test file, so "only two assertions change" must be read as "no old assertion weakened"; (b) the report shape for skipped checks ("跳过并计数") is unspecified (checkCounts vs coverage.skipped); (c) `fsm-composite-state-unsupported` is not among the six registered codes - emit it as a skip reason or register its severity; (d) `ERP_DIR` is unset in this environment, so `mc-erp` will skip MC-06..08 and the canonical report will not contain them unless `ERP_DIR` is exported; (e) the backlink field content for MC-06..08 findings is only named in Phase 4 - pin it in Phase 2/3 so per-entity aggregation is decided, not improvised.

## Verification

- measured (erp checkout, read-only): checker 1.2.0; MC-01..05 findings byte-equal to the pre-refactor report (2499/0/0/0/1421); MC-06 142 findings (fsm-unknown-state-prop 37, fsm-state-value-not-in-dict 101, fsm-entity-name-unmapped 2, fsm-unknown-entity 1, fsm-dict-missing 1), modelsTotal 107 = checked 104 + skipped 3, fieldsResolved 67, dictsResolved 13, stateValuesChecked 237, stateValuesOutOfDict 101, resolvedBy {entity-var 3, strip-state-machine 42, strip-approval-document 59, unmapped 2, unknown-entity 1}; MC-07 modules 157, pomEdges 617, bizEdges 83, bizImportLines 994, cycles 0; MC-08 boms 2, lines 3, nodes 4, edges 3, cycles 0; coverage.skipped [].
- payload 91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a base=367c8b1e2d0faf2e042b80b7976d645ea8b06101 paths=["docs/architecture/ingest-pipeline.md","docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/design/model-check-ingestion.md","docs/plans/erp-customization-qa/2026-12-23-0212-wi9-cross-model-checks-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/check-model-consistency.mjs","tools/tests/check-model-consistency.test.mjs"]
- pass mc-selftest 20261223-wi9-lead-selftest-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
- pass mc-test 20261223-wi9-lead-mctest-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
- pass mc-erp 20261223-wi9-lead-mcerp-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
- pass mc-cross-erp 20261223-wi9-lead-mccross-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
- pass doc-refs 20261223-wi9-lead-docrefs-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
- pass doc-timeliness 20261223-wi9-lead-doctime-1 exit=0 payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a
## Closure

- dispatch audit #audit-r1-20261223-wi9-cross-1-2f8b60d4 to audit-wi9
- accepted #audit-r1-20261223-wi9-cross-1-2f8b60d4: six gates re-run green (self-test 67/67; node --test 21/21; full MC-01..08 2499/0/0/0/1421/142/0/0; scoped MC-06/07/08 142/0/0 with models 107=104+3, MC-07 157 modules/83 biz pairs/994 import lines/0 cycles, MC-08 2/3/0; doc-refs and doc-timeliness exit 0); MC-01..05 deep-equal to _tmp/mc-before.json and to a fresh re-run of the HEAD 1.1.0 checker; scoped run left the canonical consistency report untouched (sha256 and mtime unchanged); payload snapshot re-run reproduces; roadmap C3-WI9 still unticked; log entry present (shared surface excluded) payload=1aa192aacd6f5f63abe6a6977c6d080d4709c97be604dfaca3b28ff8064751f8 ownership=whole-files
- dispatch audit #audit-r2-20261223-wi9-cross-1-9e4c7a15 to audit-wi9
- accepted #audit-r2-20261223-wi9-cross-1-9e4c7a15: round-2 snapshot reproduces 91387d01… base 367c8b1…; substituting the pre-tick roadmap blob recomputes exactly the round-1 1aa192aa… with the roadmap as the only per-path delta (one-line C3-WI9 tick, not M-WI normalized); spot-checked gates green (self-test 67/67, node --test 21/21, scoped MC-06/07/08 142/0/0, doc-refs, doc-timeliness); canonical consistency report untouched (sha256 and mtime unchanged) payload=91387d0108f5bb50d649dc2d7163ece816bb067491fff601959110ef5aff090a ownership=whole-files

## Deferred But Adjudicated

### FSM stateValue 与字典 option 的语义等价判定

- Classification: `watch-only residual`
- Why Not Blocking Closure: MC-06 只做字符串值域包含判定；stateValueType 的数值转换与字典 option 的 int 码/字符串名双形态可能存在语义等价而非字面相等。首轮以 `fsm-state-value-not-in-dict` warn 呈现，人工复核。
- Successor Required: `no`
- Reopening event: 若 warn 大面积出现且经复核是等价形态，增加 declared 的 value 归一表（同 TYPE_MAPPING 先例），不静默降级。

### 复合（嵌套）状态机

- Classification: `watch-only residual`
- Why Not Blocking Closure: erp 当前 107 个 fsm 文件 0 个复合 state；平铺解析 + `convertStateValue` 覆盖现状，复合模型记 `fsm-composite-state-unsupported` 并 skip（可见，不伪造）。
- Successor Required: `no`
- Reopening event: 出现复合 state 时改用 `normalizeModel`（需要 xdef）并补层级 stateValue 测试。

### Maven 依赖与 bizRef 的模块图口径

- Classification: `watch-only residual`
- Why Not Blocking Closure: 模块图只覆盖 erp checkout 内的 `io.nop.app` 模块与 `IErp*Biz` 引用；平台（nop-entropy）模块折叠为 `platform` 外部节点。scope=test 的依赖也入图（测试耦合是真实边），以 `scope` 字段区分。
- Successor Required: `no`
- Reopening event: 需要区分 main/test 依赖 DAG 或引入平台模块内部边时，扩展 loader 并在 owner doc 记录。
