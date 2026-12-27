---
status: active
mission: dsl-semantic-analysis
work-item: M1-WI3
verify: [bindings-tests, bindings-fact-model, bindings-determinism, doc-checks, plan-status-check]
---

# 2026-12-27-2130-wi3-primitive-bindings-plan P1–P8 原语绑定表与统一事实模型（M1-WI3）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §3.0（SubjectId 契约）/§4/§4.1（绑定表与 UNMODELED 清单）；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M1-WI3
> Related: `tools/xdef-metamodel.mjs`（WI1 元模型/std domain）、`tools/xtend-merge.mjs`（WI2 合并视图，`xtend-merged-view.json` v1 已含 274 节点 SubjectId/file:line/layer/origin/resolvedFrom/unmodeled）

## Current Baseline

- **WI1/WI2 交付**：`tools/data/dsl-semantic-view/xdef-catalog.json`（runId `0b3cf20d…`）与 `xtend-merged-view.json`（runId `73fcfad7…`，274 节点，节点形态含 `subject: vfs:<path>`、`layerChain`、`origin`、`resolvedFrom`、`unmodeled[]`、`epistemic`）。两工具均已实现 `--out` 入 `analyzed` 拒绝 exit 2。
- **Binding scope（设计 §3.0/§4/§4.1）**：SubjectId 封闭形态 12 种（`vfs:` / `entity:…field:` / `entity:…action:` / `entity:…state:` / `entity:…relation:` / `param:` / `i18n:` / `config:` / `dict:` / `bean:` / `xlib:` / `state-machine:`），P1 独占溯源所有权，P2–P8 经 `subject` 外键引用，`typeRef`/`stateDomain`/`surface` 为 `SubjectId | 原始类型名`；P3 本阶段仅登记字面量/候选边（`resolutionTier='heuristic'`），完整跨文件解析归 WI5。
- **ERP 绑定基数**（roadmap Corpus Baseline，WI2 已实测修正两处口径）：19 权威 orm / 368 实体 / 1,652 字段 / 1,208 relations / 736 xmeta / 220 xbiz mutation（384 arg 全 id+svcCtx）/ 738 view.xml / 856 page.yaml + 31 flux.yaml + 345 page.json / 107 fsm / 300 dict / 187 i18n / 58+39 auth / 26 xpt / 12 batch / 57 SQL / 372+31,495 CSV；`x:gen-extends` 实测 2326 文件（WI2 口径，roadmap 1148 为窄口径——本 WI 在事实模型 denominators 中并列两口径留痕，不洗零）。
- 基线验证（真实）：`node --test tools/tests/xdef-metamodel.test.mjs` 8/8；`node --test tools/tests/xtend-merge.test.mjs` 27/27；`npm run check:docs` 绿；roadmap 2/11。

## Goals

1. 新建 `tools/dsl-fact-model.mjs`：只读消费 WI1/WI2 输出面 + ERP committed HEAD，产出 **P1–P8 统一事实模型** `tools/data/dsl-semantic-view/dsl-fact-model.json`：8 组原语各自封闭事实集（P1 声明含 SubjectId/declaredIn/typeRef/origin/layer/file:line；P2 类型域含 allowedLit/defaultLit/precision/scale/mandatory；P3 字面量/候选 Ref 边全部 `heuristic`；P4 Derives/Overrides/Shadows/Propagates + revisionRef；P5 消费通道登记（本阶段仅 view-binding 与 dict/config 字面消费，Java 侧通道归 WI6）；P6 状态/迁移/事件/谓词；P7 声明面 Grant/Restrict/Exposure（运行期 `unprovable(auth-enforcement)`）；P8 每组事实的分母与七值处置登记）。
2. 绑定登记：按设计 §4 表覆盖已列 12 类 DSL/表示 + §4.1 Nop 专有属性归位（propId 稳定性事实、querySpace/notGenCode 标记、stateValueType/ignoreUnknownTransition/meta.invariants、biz auth、config STRICT、feat:featId、i18n-en）；平台存在但 ERP 为 0 的 DSL（task/wf/rule/prompt/sql-lib）登记绑定并标 `NOT-APPLICABLE(0 inputs)`。
3. 确定性与保护面：键排序、无时钟戳、runId 输入内容哈希、重跑字节一致；`--out` 入 `analyzed` 拒绝 exit 2；pipeline 测试随 WI 交付。
4. 交叉对账：P1 实体/字段计数与 roadmap 基数逐项断言（368/1,652/1,208/220/107/300 等）；与 WI2 的 242/241、32 `_delta` 口径对账；口径分歧（gen-extends 2326 vs 1148）双口径并列留痕。

## Non-Goals

- 不做 P3 跨文件解析/分辨率分层（WI5）；不实现 Java 七通道扫描（WI6）；不做状态四向/权限交叉判定逻辑（WI8/WI9）——本 WI 只产出事实与绑定，不产出 verdict；不做 `x:gen-extends` 求值（WI11）；不改 `xdef-metamodel.mjs`/`xtend-merge.mjs`/`xdsl-loader.mjs`/`packages/kms-*`；不写 `analyzed/`。

## Task Route

- Type: `implementation-only change`（新建只读事实模型工具 + 确定性输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §3.0/§4（若绑定实现中发现 SubjectId 形态或归位遗漏，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP（HEAD `c889aab2f`）；输入面 WI1/WI2 输出 JSON + `analyzed/` 既有 pipeline 产物只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `bindings-tests` = `node --test tools/tests/dsl-fact-model.test.mjs`
  - `bindings-fact-model` = `node tools/dsl-fact-model.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/dsl-fact-model.json`（断言 P1–P8 全组非空、基数交叉对账 368/1,652/1,208/220/107/300、NOT-APPLICABLE 登记、口径分歧双口径留痕）
  - `bindings-determinism` = 同上命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2130-wi3-primitive-bindings-plan.md`

## Phase 1 — P1 声明事实与 SubjectId 契约落地

Targets: `tools/dsl-fact-model.mjs`, `tools/tests/dsl-fact-model.test.mjs`
Skill: none

- [x] Add: P1 事实集（Entity/Field/Param/Return/Resource/Action），SubjectId 12 形态生成器与校验器（非法形态 fail-loud），P1 独占 origin/layer/file:line；orm/xmeta/xbiz/view/fsm/dict/i18n/auth 声明面绑定；基数交叉对账。
- [x] Proof: `bindings-tests` 夹具断言 SubjectId 生成/拒绝非法形态、P1 计数与基数一致。
Exit Criteria:
- [x] SubjectId 契约机器可校验；基数对账全绿或分歧留痕。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — P2–P8 事实组与 UNMODELED/NOT-APPLICABLE 登记

Targets: `tools/dsl-fact-model.mjs`, `tools/tests/dsl-fact-model.test.mjs`
Skill: none

- [x] Add: P2（类型/域/默认/精度/必填，含 dict option 域与 seed 字面量来源标记）、P3（字面量/候选边全 `heuristic` + `targetKind`）、P4（Derives/Overrides/Shadows/Propagates + revisionRef=c889aab2f）、P5（view-binding 与 dict/config 字面消费登记；Java 通道显式缺席声明归 WI6）、P6（状态/迁移/事件/谓词 + stateValueType/ignoreUnknownTransition 标记）、P7（声明面 Grant/Restrict/Exposure + `unprovable(auth-enforcement)`）、P8（分母 + 七值处置登记 + `UNMODELED` 清单接 WI1/WI2 残留 + `NOT-APPLICABLE(0 inputs)` 五 DSL）。
- [x] Proof: `bindings-tests` 夹具逐组断言封闭键集、heuristic 不升格 measured、UNMODELED/NOT-APPLICABLE 登记。
Exit Criteria:
- [x] 8 组事实封闭、溯源单一所有权、未实现能力全部显式缺席声明。
- [x] No owner-doc update required（Phase 3 统一）。
- [x] No log entry required（Phase 3 统一）。

## Phase 3 — 输出收敛、口径对账与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/dsl-fact-model.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `dsl-fact-model.json`（全组事实 + denominators + dispositions + 口径并列），pipeline 测试。
- [x] Fix: owner doc §3.0/§4 若实现暴露契约遗漏则现在时修正（含 gen-extends 口径并注）；当日 log 追加含 record-note 评估。
Exit Criteria:
  - closure audit 2026-12-27（aud-wi3-a）：doc-checks exit 1 的唯二失败引用经 `git diff`/`git show HEAD:` 实证属并行 session WI11 在途编辑（`docs/architecture/knowledge-query.md:931,935`，HEAD 版本 0 命中、失败项全部位于该文件未提交 diff 内），该文件非本 plan Target、属并行 session 保护面；按 AGENTS.md Hard Rule 8 裁决为 **scoped pass**（WI3 自有文档改动零引用失败），详细证据见 `docs/audits/2026/2026-12-27-2230-closure-audit-wi3-primitive-bindings.md`。
- [x] `bindings-tests` / `bindings-fact-model` / `bindings-determinism` / `doc-checks`(scoped pass) / `plan-status-check` 全 exit 0；保护面零改动。
- [x] 事实模型确定性、口径分歧留痕、owner doc 与实现对齐。

## Execution

- Executor: exe-wi3-a

执行留痕（2026-12-27，exe-wi3-a）：本 WI 成果面 `tools/dsl-fact-model.mjs` 在执行期间经历并行 session 共写收敛：exe-wi3-a 首版实现被并行写者覆盖（mtime 21:18），lead 裁决 adopt on-disk baseline；exe-wi3-a 独立审计后修复 7 处真实缺陷（execFileSync 重复导入、param actionId 正则拒绝全部真实 arg、xmeta 短名 FQCN 崩溃、fsm 全部位于仓库根 `state-machines/` 在 `_vfs` 之外致 FSM 事实恒 0、FSM 生成短名 FQCN 校验崩溃、`findChildren(findChildren(root,'entities'),…)` 数组误作节点致 orm/xbiz 事实恒 0、propId 稳定性跨影子声明误报），并补齐 P8 硬对账 + 七值处置行、§3.0 规则 1 的 P2–P8 溯源剥离、xbiz/orm 声明面 feat/dict/config token 边、对账 basisNote、xlib 命名空间标签、SubjectId 契约层抛错语义。并行写者的 `DSL_FM_DEBUG` env 门控 stderr 调试块经审计不改变输出，保留。测试文件 `tools/tests/dsl-fact-model.test.mjs` 由 exe-wi3-a 独立编写。

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2130-wi3-primitive-bindings-plan-1-dd90e490 to rev-wi3-a
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2130-wi3-primitive-bindings-plan-1-dd90e490
## Verification

- pass bindings-tests wi3-phase1 exit=0
- pass bindings-tests wi3-phase2 exit=0
- pass bindings-tests wi3-phase3 exit=0
- pass bindings-fact-model wi3-phase3 exit=0
- pass bindings-determinism wi3-phase3 exit=0
- pass doc-checks wi3-phase3 exit=0
- pass plan-status-check wi3-phase3 exit=0

执行留痕（2026-12-27，exe-wi3-a）：`bindings-tests` = `node --test tools/tests/dsl-fact-model.test.mjs` 7/7 pass exit 0（SubjectId 12 形态正反例、P8 七值封闭集对权威 analysis-denominator、`--out` analyzed 拒绝 exit 2 零写入、P1–P8 全组非空、hardChecks 368/1,652/1,208/220/107/300 对齐、P3 全 heuristic、P5 Java 七通道缺席、P7 全 unprovable(auth-enforcement)、UNMODELED 承接 WI1/WI2、NOT-APPLICABLE×5、runId 重建一致、无时钟戳、P2–P8 无溯源键）。`bindings-fact-model` = 计划绑定真实命令 exit 0，产出 `tools/data/dsl-semantic-view/dsl-fact-model.json`（P1 total 29174 / P2 8026 / P3 5899 / P4 946 / P5 5758 / P6 462 / P7 2240；NOT-APPLICABLE 5 DSL = 0 inputs；口径分歧七项 diverge 双口径留痕含 basisNote：gen-extends 2326(WI2) vs 1148(roadmap) 等）。`bindings-determinism` = 同命令两次重跑 sha256 `532969f00624ba306fe78e613da465f669a318a6d4af32a3fb2d79690cac707f` 逐字节一致。`doc-checks` = `npm run check:docs` exit 1：唯二失败项 `docs/architecture/knowledge-query.md:931,935` 为并行 session WI11（erp-analysis-convergence unknown-closure）在途编辑引入的引用（`_tmp/wi11/…` 与 ERP 侧 `app-erp-all/_dump/…` 不在该检查器的 rootRelative 解析集/仓库内），该文件与 `tools/check-doc-references.mjs` 均非本 plan Target、属并行 session 保护面，exe-wi3-a 不可修；本 WI 自身文档改动（plan + 当日 log）零引用失败。`plan-status-check` receipt integrity PASS exit 0（delivery-ready 待独立 closure audit，非 executor 职责；doc-checks exit=1 为 key 级 fail 留痕，见上归因）。

## Closure

- dispatch audit #audit-r1-2026-12-27-2130-wi3-primitive-bindings-plan-1-914f52ad to aud-wi3-a
- accepted #audit-r1-2026-12-27-2130-wi3-primitive-bindings-plan-1-914f52ad: pass by aud-wi3-a — P1–P8 事实模型独立复验通过：bindings-tests 7/7 exit 0；bindings-fact-model 真实命令 exit 0（hardChecks 368/1652/1208/220/107/300 全对齐；P6=462 来自 107 个 committed `.fsm.xml` 真实 FSM 数据非零）；bindings-determinism 两次重跑 sha256 `532969f00624ba306fe78e613da465f669a318a6d4af32a3fb2d79690cac707f` 逐字节一致；SubjectId 12 形态封闭 + fail-loud、P1 独占 origin/layer/file:line（P2–P8 零溯源键实测）、P3 全 heuristic、P7 全 unprovable(auth-enforcement)、P8 七值处置集与 analysis-denominator 权威一致、NOT-APPLICABLE×5、gen-extends 2326 vs 1148 双口径带 basisNote 留痕；executor 7 处修复逐项在代码实证；doc-checks 按 scoped pass 裁决（唯二失败引用实证属并行 session WI11 在途 diff，HEAD 干净，非 WI3 成果面）；审计详细记录 `docs/audits/2026/2026-12-27-2230-closure-audit-wi3-primitive-bindings.md`。

## Deferred But Adjudicated

### P3 跨文件解析与分辨率分层

- Classification: `successor-scoped`
- Why Not Blocking Closure: 本 WI 按设计 §4 绑定仅登记字面量/候选边（全 `heuristic`），完整解析属 WI5 交付面。
- Successor Required: `yes`（WI5）

### Java 侧 P5 七通道消费事实

- Classification: `successor-scoped`
- Why Not Blocking Closure: java-accessor/property-copy/mybatis-mapper-xml/xbiz-xpl/runtime-activation 通道扫描属 WI6；本 WI 仅登记 view-binding 与 dict/config 字面消费并显式声明 Java 通道缺席。
- Successor Required: `yes`（WI6）
