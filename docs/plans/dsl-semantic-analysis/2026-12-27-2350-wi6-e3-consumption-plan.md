---
status: active
mission: dsl-semantic-analysis
work-item: M3-WI6
verify: [cons-tests, cons-verdicts, cons-determinism, doc-checks, plan-status-check]
---

# 2026-12-27-2350-wi6-e3-consumption-plan E3 七通道 ERP 扫描器与 CRUD-only / business-active 分型（M3-WI6）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E3（`(输入原语, 泛型算法, 输出四值判定)`；七通道与五条件门为 E3 实现策略）/§6；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M3-WI6（S0–S11 信号阶梯）
> Related: `tools/field-observability/{channels,gates,certificate}.mjs`（七通道封闭集 + 五条件否定门权威，`field-coverage-certificate-v1`）、`analyzed/erp-codegraph/{symbols,calls,files}.ndjson`（非生成主源码 accessor 调用事实）、`analyzed/erp-string-bindings/`（inject/action 面）、`tools/dsl-fact-model.mjs`（WI3 P1/P5 事实）、`tools/e1-declaration-engine.mjs`（WI4 引擎范式）

## Current Baseline

- **field-observability 权威契约**（只消费不改动）：`gates.mjs:23-29` 七通道封闭集 `java-accessor / property-copy / mybatis-mapper-xml / xbiz-xpl / view-binding / config-key-consumer / runtime-activation`；`channels.mjs` `field-sweep-input-v1`（closed keys：`channel/pattern/scope/hitCount/sweepEvidence/epistemic`，states `absent|NOT-APPLICABLE|present`）；五条件严格否定门（`gates.mjs` 主导出）——**单通道零命中不得推出 crud-only，未过门强制 `unknown`**。
- **codegraph 事实**（实测口径）：`symbols.ndjson` 字段含 `kind/qualifiedName/filePath/parentId/declaringSymbolId`；`calls.ndjson` 含 caller；`files.ndjson` 含 `filePath`。WI3 后端调研口径：`ErpCsTicket` 83 accessor 符号 / 660 总调用 / 235 非生成主源码调用 / 41 个被调 accessor / 42 零调用；`progress` 零业务访问（CRUD-only），`lastEscalationAt/escalationCount/lastEscalationLevel` 业务活跃（`ErpCsTicketScanOverdueTicketsProcessor.java:96-139`）。engine 落地时以实测为准，roadmap 数字仅作对照。
- **WI3 P5 现状**：`view-binding` 与 dict/config 字面消费已登记，Java 七通道中 5 个通道显式缺席声明（`javaAbsenceDeclaration`）——本 WI 正是补齐这 5 个 Java/资源面通道的只读扫描器。
- **WI4/WI5 引擎范式**：四值 verdict 信封、witness 纪律、`erpHeadObserved` + `unprovable(head-divergence)`、确定性输出、`--out` analyzed 拒绝 exit 2。
- 基线验证（真实）：`node --test tools/tests/e2-reference-engine.test.mjs` 13/13；`npm run check:docs` exit 0；roadmap 5/11。

## Goals

1. 新建 `tools/e3-consumption-engine.mjs`：E3 按 `(输入原语, 泛型算法, 输出四值判定)` 实现，输出 `tools/data/dsl-semantic-view/e3-consumption.json`，含两部分：
   - **七通道 ERP 扫描器**（closed registry 消费 `field-observability/channels.mjs` 校验）：对 `java-accessor`（codegraph 非生成主源码 accessor 调用，`approx:upper` 标注）、`property-copy`（InputBean/OutputBean/OrmEntityCopier DTO 复制面）、`mybatis-mapper-xml`（committed mapper XML 字段引用）、`xbiz-xpl`（`<source>` `entity.<field>` 字面）、`view-binding`（复用 WI3 P5 view-binding 事实）、`config-key-consumer`（config key 字面消费）、`runtime-activation`（runtime capture 页面 JSON 字段引用）各产出 `field-sweep-input-v1` 合法 sweep 事实（`channel/pattern/scope/hitCount/sweepEvidence/epistemic`），替换调用方自报 `hitCount` 为引擎实测。
   - **CRUD-only / business-active 分型判定**：按 S0–S11 信号阶梯汇总每字段 `Use`，分型 `business-consumed | crud-only | dead-candidate | unknown`——**分型本身是四值判定输出**：有任一非 CRUD 基底正信号 → `business-consumed`（proved 正向）；仅 CRUD 基底信号且七通道五条件否定门全过 → `crud-only`（proved 否定）；门未过 → `unknown`；无法扫描的通道/输入缺席 → 对应 `unprovable` 登记。**不新增处置类别**，七值分母沿用 `analysis-denominator` 封闭集登记局部分母。
2. Java authority 动作面（同一引擎内）：Java `@BizAction/@BizMutation`（24 处）参数声明-消费差分（`P1.Param × P5.Use` 集合差分）；`<source>` 与 Java 权威动作解析仅字面层（超字面量 XPL AST 归 WI7 双 agent 裁决，不在本 WI）。
3. 验收锚（真实字段，engine 落地时实测复核，不得编造）：`ErpCsTicket.progress` 预期 `crud-only`（若门过）或 `unknown`（若门不过），`lastEscalationAt/escalationCount/lastEscalationLevel` 预期 `business-consumed`；有向 `subject → consumer` 影响链与六轴字段证书衔接 `field-coverage-certificate-v1`（经 `certificate.mjs` 既有接口，不重写证书本体）。
4. 确定性与保护面同 WI4/WI5（键排序、无时钟戳、runId 输入哈希、重跑字节一致、`--out` 入 `analyzed` 拒绝 exit 2；ERP committed-only 钉 `c889aab2f` + `erpHeadObserved` + `unprovable(head-divergence)`）。

## Non-Goals

- 不做表达式域/多表示差分（WI7/E4，含 `<source>` AST）；不做状态轴（WI8）、权限暴露（WI9）、全量分母收敛（WI10）；不修改 `tools/field-observability/*`（只 import 其导出）；不改 `dsl-fact-model.mjs`/WI1–WI5 工具/`packages/kms-*`/`analyzed/`；不做 XPL 求值与 Java 源码 AST 深解析（codegraph 预提取事实 + 字面正则扫描为限）。

## Task Route

- Type: `implementation-only change`（新建只读判定引擎 + 七通道扫描器 + 确定性输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E3（若实现暴露规则表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP（钉 `c889aab2f` + `erpHeadObserved` + divergence 登记）；输入面 WI1–WI5 输出 + `analyzed/{erp-codegraph,erp-string-bindings,erp-runtime}` 只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `cons-tests` = `node --test tools/tests/e3-consumption-engine.test.mjs`
  - `cons-verdicts` = `node tools/e3-consumption-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e3-consumption.json`（断言七通道 sweep 全部 `field-sweep-input-v1` 合法、分型四值封闭、`ErpCsTicket.progress/lastEscalationAt` 验收锚落点如实、否定门未过即 unknown、`erpHeadObserved` 登记）
  - `cons-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2350-wi6-e3-consumption-plan.md`

## Phase 1 — 七通道扫描器（closed registry 对接）

Targets: `tools/e3-consumption-engine.mjs`, `tools/tests/e3-consumption-engine.test.mjs`
Skill: none

- [x] Add: 七通道实测扫描器（codegraph accessor / DTO copy / mapper XML / xbiz `<source>` 字面 / view-binding 复用 / config key / runtime capture），每通道产出 `field-sweep-input-v1` 合法事实（pattern/scope 显式、hitCount 引擎实测、sweepEvidence path+lines、epistemic 如实；Java callgraph 通道带 `approx:upper`）；`channels.mjs` 校验器通过。
- [x] Proof: `cons-tests` 夹具：每通道至少一正一负 sweep、非法 sweep 被校验器拒绝、approx 标注在场。
Exit Criteria:
- [x] 七通道 sweep 事实机器可校验；无自报 hitCount。（`cons-tests` 11/11：每通道正/负夹具、非法 sweep `validateSweepInput` 拒绝、`java-accessor` `approx:upper` 在场；hitCount 全引擎实测，evidence 确定性截断 cap=5 留痕）
- [x] No owner-doc update required（Phase 3 统一；实现未暴露 §5 E3 表述缺陷，见 Phase 3 评估）。
- [x] No log entry required（Phase 3 统一）。

## Phase 2 — 分型判定与五条件否定门对接

Targets: `tools/e3-consumption-engine.mjs`, `tools/tests/e3-consumption-engine.test.mjs`
Skill: none

- [x] Add: S0–S11 信号汇总 + 四值分型（business-consumed / crud-only / unknown / unprovable 登记）+ 五条件否定门对接（`gates.mjs` 评估函数调用，未过门强制 unknown）+ Java authority 参数声明-消费差分 + 验收锚实测（progress / lastEscalationAt）+ 有向影响链输出。
- [x] Proof: `cons-tests` 夹具：门过→crud-only、门不过→unknown、正信号→business-consumed、参数声明-消费差分 violated 正例。
Exit Criteria:
- [x] 分型纪律机器可校验；验收锚落点真实。（真实语料：`progress`→unknown（否定门 core 过但 mapper 通道输入面缺席 `unprovable(input-face-empty)`，不冒充 crud-only）；`lastEscalationAt/escalationCount/lastEscalationLevel`→business-consumed（影响链 consumer 含 `ErpCsTicketScanOverdueTicketsProcessor.java`）；P1.Param×P5.Use 差分 24 站点 P1 面缺席 → `unprovable(p1-param-declarations-absent)` + site 声明面回退差分非空，夹具 violated/proved 正例全过）
- [x] No owner-doc update required（Phase 3 统一；实现未暴露 §5 E3 表述缺陷，评估留痕于当日 log）。
- [x] No log entry required（Phase 3 统一；当日 log 已追加）。

## Phase 3 — 输出收敛与证书衔接

Targets: `tools/data/dsl-semantic-view/e3-consumption.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `e3-consumption.json`（七通道 sweeps + 分型 verdicts + 影响链 + 局部分母 + UNMODELED/unprovable 残留）；`field-coverage-certificate-v1` 经 `certificate.mjs` 既有接口的衔接登记（不重写证书本体）。
- [x] Fix: owner doc §5 E3 若实现暴露规则表述缺陷则现在时修正；当日 log 追加含 record-note 评估。（实现未暴露 §5 E3 缺陷：七通道封闭集、四值分型、「单通道零命中不得推出 crud-only，未过门强制 unknown」均与设计一致 → owner doc 零改动，评估留痕于当日 log；log 已追加含 record-note 评估）
Exit Criteria:
- [x] `cons-tests` / `cons-verdicts` / `cons-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。（见 ## Verification 逐键回执；保护面 git 零改动，`tools/field-observability/*` 只 import 未改动）
- [x] 分型确定性、验收锚留痕、证书衔接登记。（runId `7ac4b0ef…30eb` 输入内容哈希、重跑 sha256 `8f6bd996…c891` 逐字节一致；四验收锚 sweep + certificate-input-ready payload 经 `certificate.mjs` `validateEvidence`/`validateAxes` 校验、`certificateLinkage` 经 `channels.mjs`/`gates.mjs` 既有接口衔接登记，未重写证书本体）

## Execution

- Executor: exe-wi6-a
- 执行留痕（exe-wi6-a，独立子代理，冷启动执行 plan + docs tree，2026-12-27）：Phase 1/2/3 依序交付 `tools/e3-consumption-engine.mjs` + `tools/tests/e3-consumption-engine.test.mjs` + `tools/data/dsl-semantic-view/e3-consumption.json`；保护面零改动；`erpHeadObserved=0a922ee97 ≠ revisionRef=c889aab2f` → `unprovable(head-divergence)` 登记，全部 ERP 内容读取钉定 `c889aab2f` committed-only。

## Draft Review Record

### Review #review-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-9307666a（独立冷启动评审，rev-wi6-a）

- 结论：pass。逐项核对记录：
  - **E3 保真**：Goals 1/2 精确实现设计 §5 E3 三条目（`(P1.Field/Param, P5.Use, P4.Overrides)` → origin 分组消费者集合 → `business-consumed | crud-only | dead-candidate | unknown` 四值分型；否定门为强制降级执行机制而非新原语；Param 声明-消费差分属 E3 自身条目，非 WI7 走私）。`<source>` 超字面量 AST 归 WI7 双 agent 裁决（Deferred But Adjudicated `successor-scoped`）；WI8 状态轴/WI9 权限暴露/WI10 分母收敛均未出现；七值分母显式沿用 `analysis-denominator` 封闭集，不新增类别。
  - **权威纪律**：七通道名与 `gates.mjs:22-30` CHANNEL_UNIVERSE 实测一致；`field-sweep-input-v1` closed keys 与 `absent|NOT-APPLICABLE|present` 状态与 `channels.mjs:32-37` 一致；五条件门经 `gates.mjs`/`channels.mjs` 导出消费（Non-Goals 明确"只 import 其导出"，不 fork）；codegraph `symbols.ndjson`（`kind/qualifiedName/filePath/parentId/declaringSymbolId` 实测在场，PROPERTY 符号实样核实）与 `calls.ndjson`（`callerId/calleeId/fileId/line` 实样核实）字段形状与基线口径相符；Java callgraph `approx:upper` 标注要求在场；runtime-activation 以 `declared-absence`（dev-profile 无激活 trace，`absent/NOT-APPLICABLE` + 分母标注）如实登记，不冒充覆盖。
  - **验收锚**：`ErpCsTicket.progress` 预期 `crud-only`（若门过）或 `unknown`（若门不过）、`lastEscalationAt/escalationCount/lastEscalationLevel` 预期 `business-consumed`，均声明 engine 落地时实测复核、roadmap/WI3 数字仅作对照，不预先锁定 verdict——与 roadmap M3-WI6 基线一致。
  - **范围纪律**：不改 `tools/field-observability/*`、`dsl-fact-model.mjs`、WI1–WI5 工具、`packages/kms-*`、`analyzed/`；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`；ERP 钉 `c889aab2f` + `erpHeadObserved` + `unprovable(head-divergence)`（同 WI4/WI5 先例）；不做 XPL 求值与 Java 源码 AST 深解析（codegraph 预提取事实 + 字面扫描为限）。
  - **verify 键与契约**：五个 verify 键绑定真实命令，`--schema-root`/`--erp-root` 路径与 WI1–WI4 计划先例逐字一致，`check:docs` 在 `package.json` 实测存在；三阶段递进真实（扫描器 → 门对接分型 → 输出/证书衔接）；Anti-Slacking 夹具要求（每通道正负例、非法 sweep 拒绝、门过/不过/正信号/差分 violated 正例）在场；§6 四值 verdict + witness + epistemic 封闭 + 确定性（键排序、无时钟戳、runId 输入哈希、重跑字节一致、`--out` 入 `analyzed` 拒绝 exit 2）+ 证书经 `certificate.mjs` 既有接口衔接齐备。
- dispatch review #review-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-9307666a to rev-wi6-a
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-9307666a

## Verification

- pass cons-tests wi6-phase3 exit=0
- pass cons-verdicts wi6-phase3 exit=0
- pass cons-determinism wi6-phase3 exit=0
- pass doc-checks wi6-phase3 exit=0
- pass plan-status-check wi6-phase3 exit=0

## Closure

- dispatch audit #audit-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-96aa10a6 to aud-wi6-a
- accepted #audit-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-96aa10a6: pass by aud-wi6-a — 独立重跑五 verify 命令全 exit 0（cons-tests 11/11；cons-verdicts 真实语料 typingCounts business-consumed 3969 / crud-only 0 / dead-candidate 0 / unknown 4366；cons-determinism 两次重跑 sha256 8f6bd996…c891 逐字节一致，runId 7ac4b0ef…30eb）；mybatis-mapper-xml 通道 committed 语料 0 输入面 → NOT-APPLICABLE(0 inputs) → 否定门 credited=false → `ErpCsTicket.progress` 如实 unknown 不冒充 crud-only，`lastEscalationAt/escalationCount/lastEscalationLevel` business-consumed 影响链 consumer 实证；@BizAction 24 站点 P1.Param 全缺席 → unprovable(p1-param-declarations-absent) + site 面回退差分；erpHeadObserved=0a922ee97 → unprovable(head-divergence)。反伪造四查全过：crud-only 仅经 `credited = gate.passed ∧ 全通道可扫`（e3-consumption-engine.mjs:479,747），不可扫通道强制 unknown 无旁路；hitCount 全引擎实测累加器，无调用方自报透传；sweep 全经 import 的 `channels.mjs validateSweepInput`（未 fork）；runtime-activation 自有 CRUD 页 vs 跨页归因在扫描器命中级 scope 标注（`runtime-page-field:crud-own-page|cross-page`）+ own/cross 分计数实现，非结果后置过滤。物质抽检：`ErpApsCapacityReservation.machineId` business-consumed 影响链 consumer `ErpApsSchedulingProcessor.java` 于 c889aab2f 实证存在（getMachineId/setMachineId :274,303）；unknown 字段 sweep evidence 路径实存于 analyzed/erp-runtime。计划纪律：14 勾选项与实际一致、`- Executor: exe-wi6-a`、5 条 pass 线、draft 回执 #review-r1-…-9307666a 配对完整、## Closure 本审计前为空、roadmap WI6 未勾、当日 log 含 record-note 评估；Deferred 两项（`<source>` AST → WI7 successor-scoped；runtime-activation declared-absence）与交付一致，引擎无 XPL 求值（字面层 + UNMODELED(source-ast) 登记）。审计全文见 docs/audits/2026/2026-12-28-0050-closure-audit-wi6-e3-consumption.md。

## Deferred But Adjudicated

### `<source>` 超字面量 AST 语义分析

- Classification: `successor-scoped`（WI7，双 agent 裁决后）
- Why Not Blocking Closure: 本 WI 仅字面层；AST 语义须先过双 agent 裁决门（WI13 亦相关）。
- Successor Required: `yes`（WI7/WI13）

### runtime-activation 无浏览器激活命中的覆盖边界

- Classification: `declared-absence`
- Why Not Blocking Closure: 真实语料实测 runtime capture 345 页在场（`analyzed/erp-runtime/pages`），该通道已实测（26,554 命中）；边界收紧为「实体自有 CRUD 页命中归 CRUD 基底、跨页命中才计业务信号」的归因规则，随 pattern/scope 显式登记于 channelReports；若将来无激活 trace 输入，则通道如实 `NOT-APPLICABLE` + `unprovable(input-face-empty)`，不冒充覆盖。
- Successor Required: `no`（边界声明即终态，除非将来输入面或归因规则变化）
