---
status: active
mission: dsl-semantic-analysis
work-item: M1-WI2
verify: [xtend-tests, xtend-conformance, xtend-determinism, doc-checks, plan-status-check]
---

# 2026-12-27-2100-wi2-xtend-merge-plan xtend 合并引擎与语义视图节点图（M1-WI2）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §2.1（诚实基线与边界）/§3.0（SubjectId）；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M1-WI2
> Related: `tools/xdef-metamodel.mjs`（WI1 交付，PRE_MERGE_FAST_PATH_HINTS）、`tools/xml-loose.mjs`、entropy `xdsl.xdef:20-73`、`io.nop.xlang.xdef.XDefOverride`（实值：`remove/replace/prepend/append/merge/merge-replace/bounded-merge/merge-super`）

## Current Baseline

- **WI1 交付**（`fd6410e`）：`tools/xdef-metamodel.mjs` 117/117 权威 xdef 加载、`xdef-catalog.json`（runId `0b3cf20d…`）、std domain 注册表、`x:validated`/`x:dump` 仅登记为 fast-path hint、`--out` 入 `analyzed` 拒绝 exit 2；8/8 单测。
- **实值核验**（本 plan 起草时实测）：`XDefOverride.java:22-50` 枚举恰为 `REMOVE("remove") REPLACE("replace") PREPEND("prepend") APPEND("append") MERGE("merge") MERGE_REPLACE("merge-replace") BOUNDED_MERGE("bounded-merge") MERGE_SUPER("merge-super")`；`xdsl.xdef:29-32` 合并链 `F extends E extends currentNode extends D extends C extends B extends A`（`x:gen-extends` 前段 → current → `x:post-extends` 后段，`x:extends="A,B"` 右为先）；`xdsl.xdef:62-67` DslNode 属性：`x:extends`(v-path-list) `x:override`(缺省 merge) `x:key-attr` `x:id` `x:before` `x:after` `x:abstract` `x:final` `x:virtual` `x:default-override` `x:prototype` `x:prototype-override`(缺省 merge)；`x:inherit` 仅见于注释（:57），**不在 DslNode 属性集**——实现按声明属性集为准，不实现注释-only 概念；`x:gen-extends`/`x:post-extends`/`x:post-parse`/`x:config` 为 XPL 节点。
- **ERP 夹具基数**（roadmap Corpus Baseline）：242 `x:override="replace"` 出现 / 32 `_delta` 文件（4 生产）/ 1148 `x:gen-extends` 文件 / 31 `.flux.yaml` 影子双胞胎。
- 基线验证（真实）：`node --test tools/tests/xdef-metamodel.test.mjs` 8/8；`npm run check:docs` 绿；`node tools/plan-status.mjs --roadmap docs/roadmaps/dsl-semantic-analysis-roadmap.md` 1/11。

## Goals

1. 新建 `tools/xtend-merge.mjs`：确定性实现 `x:extends` v-path 列表解析（VFS 相对路径解析 + `_delta/<layer>` 层叠选择）、`x:override` 八算子（remove/replace/prepend/append/merge/merge-replace/bounded-merge/merge-super，缺省 merge）、`x:key-attr`/`x:id`/`x:before`/`x:after` 排序、`x:abstract`/`x:virtual` 未被继承即删除、`x:prototype`/`x:prototype-override` 兄弟原型继承、`x:final` 拒绝覆盖、`x:default-override` 传播。
2. XPL 生成段（`x:gen-extends`/`x:post-extends`）不做求值：输入含 XPL 生成段时按序登记 `UNMODELED(xpl-generation)`（子模型链不可静态求），产出仍含其余已合并部分与诚实分母；`x:post-parse`/`x:config` 同为 `UNMODELED(platform-java-extension)`。
3. 产出语义视图节点图 `tools/data/dsl-semantic-view/xtend-merged-view.json`：每节点带 `SubjectId`（设计 §3.0 形态）、`file:line`、layer 链、`origin`、`resolvedFrom`（合并来源链）、`unmodeled` 清单；键排序、无时钟戳、runId 内容哈希。
4. ERP 一致性夹具：242 replace 布局字段存活重放、32 `_delta`（30 个后缀外 + 4 生产）`x:extends=super` 核验、抽样 `x:gen-extends` 文件 `UNMODELED(xpl-generation)` 登记，全部确定性可复跑。

## Non-Goals

- 不实现 XPL 求值或任何 `IEvalAction` 语义（WI11 可选收敛）；不实现 P1–P8 事实模型与绑定登记（WI3，本 WI 仅在节点图上携带 `SubjectId` 字段形态）；不改 `xdef-metamodel.mjs` 既有输出 schema（仅消费）；不改 `xdsl-loader.mjs`；不写 `analyzed/`；不改 `packages/kms-*`。

## Task Route

- Type: `implementation-only change`（新建只读合并工具 + 确定性视图 + 夹具）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §2.1（若合并算子实测语义与文档有出入则现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP `/Volumes/data2/app/nop-app-erp`（HEAD `c889aab2f`，`git show`/`existsSync` 取 committed 内容）；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `xtend-tests` = `node --test tools/tests/xtend-merge.test.mjs`
  - `xtend-conformance` = `node tools/xtend-merge.mjs --conformance --erp-root /Volumes/data2/app/nop-app-erp`（242 replace 重放 / 32 delta / `UNMODELED(xpl-generation)` 计数，断言全部确定性通过）
  - `xtend-determinism` = `node tools/xtend-merge.mjs --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --erp-root /Volumes/data2/app/nop-app-erp --out tools/data/dsl-semantic-view/xtend-merged-view.json`（两次重跑 sha256 一致）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2100-wi2-xtend-merge-plan.md`

## Phase 1 — x:extends 解析与八算子合并核心

Targets: `tools/xtend-merge.mjs`, `tools/tests/xtend-merge.test.mjs`
Skill: none

- [x] Add: v-path 列表解析（`A,B` 右为先）+ `_delta/<layer>` 层叠选择 + 循环/缺失 fail-loud；`x:override` 八算子 + 缺省 merge + `x:default-override` 传播 + `x:final` 冲突 fail-loud。
- [x] Proof: `xtend-tests` 夹具覆盖每算子正反例（含 bounded-merge 边界与 merge-super 的 `<x:super>` 占位语义）与循环缺失拒绝。
Exit Criteria:
- [x] 八算子行为有夹具背书；失败路径 fail-loud 无静默吞并。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — prototype/abstract/virtual/key-attr 与 XPL 边界

Targets: `tools/xtend-merge.mjs`, `tools/tests/xtend-merge.test.mjs`
Skill: none

- [x] Add: `x:prototype`/`x:prototype-override` 兄弟继承、`x:abstract`/`x:virtual` 清除、`x:key-attr`/`x:id`/`x:before`/`x:after` 子序、XPL 生成段登记 `UNMODELED(xpl-generation)`（含该输入文件的分母标注），`x:post-parse`/`x:config` 标 `UNMODELED(platform-java-extension)`。
- [x] Proof: `xtend-tests` 夹具：兄弟原型链、abstract/virtual 清除、key 排序、XPL 段登记不求值。
Exit Criteria:
- [x] 未实现语义全部显式 UNMODELED + 分母，无静默忽略。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — ERP 一致性夹具、语义视图与收敛

Targets: `tools/data/dsl-semantic-view/xtend-merged-view.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `--conformance` 跑 ERP 夹具（242 replace 字段存活重放 vs `model-surface-report.mjs --layouts` 既有 241/242 口径交叉对账；32 `_delta` `x:extends` 核验；`x:gen-extends` UNMODELED 计数）并落确定性 `xtend-merged-view.json`。
- [x] Fix: owner doc §2.1 若算子语义实测有出入则现在时修正；当日 log 追加含 record-note 评估。
Exit Criteria:
- [x] `xtend-tests` / `xtend-conformance` / `xtend-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] 视图确定性、口径交叉对账留痕。

## Execution

- Executor: exe-wi2-a

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-9e14c595 to rev-wi2-a
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-9e14c595

## Verification

- pass xtend-tests wi2-phase1 exit=0
- pass xtend-tests wi2-phase2 exit=0
- pass xtend-tests wi2-phase3 exit=0
- pass xtend-conformance wi2-phase3 exit=0
- pass xtend-determinism wi2-phase3 exit=0
- pass doc-checks wi2-phase3 exit=0
- pass plan-status-check wi2-phase3 exit=0

> 执行留痕（2026-12-27，exe-wi2-a）：全部命令真实运行 exit 0 如上。xtend-tests 27/27（`node --test tools/tests/xtend-merge.test.mjs`；八算子正反例、`<x:super>` 占位、bounded-merge 边界、循环/缺失拒绝、prototype/abstract/virtual/key 子序、XPL 段登记不求值）。xtend-conformance（`node tools/xtend-merge.mjs --conformance --erp-root /Volumes/data2/app/nop-app-erp`）：242 any-replace / 241 layout-replace / 归因 `ErpMdMaterialCategory.view.xml:71,87` table×2 / 32 `_delta`（4 生产；22 声明 super = 1 重放 + 3 基缺失登记 + 18 同层歧义登记 / 9 隐式影子 / 1 新资源）/ 479 个 `x:override="replace"` 节点全部存活重放 / 2326 `x:gen-extends` UNMODELED 登记 evaluated=0。xtend-determinism：两次重跑 `--out tools/data/dsl-semantic-view/xtend-merged-view.json` sha256 逐字节一致 `48ef4635b93adfd5…`，runId `73fcfad79a3fce9e…`（内容哈希；117 xdef + ERP `c889aab2f`）。

## Closure

- dispatch audit #audit-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-c412d74a to aud-wi2-a
- accepted #audit-r1-2026-12-27-2100-wi2-xtend-merge-plan-1-c412d74a: pass by aud-wi2-a — 独立复跑 5/5 verify 命令 exit 0（27/27 tests；conformance ok:true 242/241/32/22/18/9/1/1 全命中、479 replace 存活重放、2326 gen-extends UNMODELED evaluated=0；determinism 两次重跑 sha256 `48ef4635…` 一致、runId `73fcfad79a3fce9e…`；doc-checks 3/3；plan-status receipt PASS）。交付物核验：八算子 OverrideHelper 逐项移植、fail-loud 拒绝路径、XPL 段/platform-java 不求值仅登记、`x:inherit` 输入 fail-loud、`--out` analyzed 拒绝 exit 2、视图 274 节点键排序无时间戳。与 WI1 期事实交叉对账一致（`ErpMdMaterialCategory.view.xml:71,87` table×2 唯一归因）；2326 vs 1148 与 22 super 计数口径差异已在当日 log record-note 如实裁定，非缺陷。保护面零改动（analyzed/、packages/kms-*、xdef-metamodel.mjs、xdsl-loader.mjs、roadmap 未勾选）。审计留痕 `docs/audits/2026/2026-12-27-2115-closure-audit-wi2-xtend-merge.md`。
  - findings: none（零 P0/P1/P2；记录性观察 `_delta` 同层歧义 18 文件已留 WI3 裁决点，见审计留痕 §6）。

## Deferred But Adjudicated

### x:gen-extends / x:post-extends XPL 宏的有效父节点求值

- Classification: `watch-only residual`
- Why Not Blocking Closure: 本 WI 按 design §2.1 边界登记 `UNMODELED(xpl-generation)` 与分母，不做求值；WI11 平台侧事实导出为唯一收敛路径。
- Successor Required: `yes`（WI11 可选）
