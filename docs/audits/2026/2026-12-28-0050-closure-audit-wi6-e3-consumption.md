# Closure Audit — M3-WI6 E3 七通道 ERP 扫描器与 CRUD-only / business-active 分型

- Date: 2026-12-28 (audit run started 2026-12-28 00:37 +08:00)
- Auditor: aud-wi6-a（独立 closure auditor，≠ executor exe-wi6-a，≠ draft reviewer rev-wi6-a）
- Plan: `docs/plans/dsl-semantic-analysis/2026-12-27-2350-wi6-e3-consumption-plan.md`（status: active）
- Verdict: **pass**（zero P0，zero unadjudicated P1）
- Audit id: `#audit-r1-2026-12-27-2350-wi6-e3-consumption-plan-1-96aa10a6`

## 1. Verification 重跑（五键全实跑，非沿用回执）

| key | command | result |
| --- | --- | --- |
| cons-tests | `node --test tools/tests/e3-consumption-engine.test.mjs` | 11/11 pass, exit 0 |
| cons-verdicts | `node tools/e3-consumption-engine.mjs --erp-root … --schema-root … --out tools/data/dsl-semantic-view/e3-consumption.json` | exit 0 |
| cons-determinism | 同命令重跑 + sha256 对比 | 两次 sha256 `8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891` 逐字节一致；runId `7ac4b0ef9ae2b22f0ac47ec1757d0c158bc3f1f76264809fee51acc6d86130eb` |
| doc-checks | `npm run check:docs` | exit 0 |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | receipt integrity PASS →（回执写入后）delivery-ready |

verdicts 输出实测：typingCounts business-consumed **3969** / crud-only **0** / dead-candidate **0** / unknown **4366**（8335 字段 subject 求和复核一致）；通道态 java-accessor present 15,517 (`approx:upper`)、property-copy absent、mybatis-mapper-xml **NOT-APPLICABLE**（0 输入面，note 明示不冒充覆盖）、xbiz-xpl 605、view-binding 2、config-key-consumer absent、runtime-activation 26,554；`erpHeadObserved=0a922ee97 ≠ revisionRef=c889aab2f` → `unprovable(head-divergence)`；@BizAction sites=24, verdict unprovable（逐站 `unprovable(p1-param-declarations-absent)` + `java-authority-site-params` 回退差分非空，无伪造 violated）。

验收锚落点（如实）：
- `ErpCsTicket.progress` → **unknown**（业务信号全零；否定门 core 过但 mapper 通道不可扫 → `credited=false`，不冒充 crud-only）
- `lastEscalationAt/escalationCount/lastEscalationLevel` → **business-consumed**（java-accessor 4/3/3 业务命中；影响链 consumer = `module-cs/.../ErpCsTicketScanOverdueTicketsProcessor.java`）

## 2. 反伪造抽检（引擎源码逐条核实）

a. **crud-only 必须门 credit，不可扫强制 unknown**：`evaluateNegationGate` 中 `credited = gate.passed && unscannableChannels.length === 0`（e3-consumption-engine.mjs:479）；分型 `credited ? (crudBaseline ? 'crud-only' : 'dead-candidate') : 'unknown'`（:747）。不可扫通道（mapper/runtime 输入面缺席，:695-697）无任何旁路产生 crud-only；单通道零命中不推 absent。
b. **hitCount 引擎实测**：七通道扫描器均经内部累加器（`acc.add` → `e.hitCount += 1`）计数；grep 无任何接受调用方自报 hitCount 的入参/透传路径；evidence 截断 cap=5 而 hitCount 永不截断。
c. **sweep 校验为 import 非 fork**：`import { …, validateSweepInput } from './field-observability/channels.mjs'`（:52-57）；`buildFieldSweepInput` 返回前 `return validateSweepInput(input)`（:448）；`gates.mjs` 的 `evaluateConditions/makeNegationGate/coreGateConditions` 原样调用（未重写门逻辑）；证书侧 `validateAxes/validateEvidence/certificateDigest` 同为既有接口。
d. **runtime-activation 双语义为结构性编码**：扫描器内逐命中标注 scope（`runtime-page-field:crud-own-page` vs `runtime-page-field:cross-page`，:381-397），own/cross 分计数随通道结果返回；否定门 sweep 按 `businessSignals`（自有页剔除）构造，输出侧 `sweepScope` 与 `businessAttributionNote` 明示归因规则。非对最终结果的事后过滤。

## 3. 物质抽检（钉定 c889aab2f）

- business-consumed ≠ CsTicket 锚：`ErpApsCapacityReservation.machineId`（java-accessor 1 命中）→ 影响链 consumer `module-aps/erp-aps-service/src/main/java/app/erp/aps/service/processor/ErpApsSchedulingProcessor.java`，在 ERP 仓 `git cat-file -e c889aab2f:<path>` 实存，且 `git grep c889aab2f` 实证 `op.getMachineId()`/`setMachineId()`（:274/:303）。
- unknown 字段证据路径实存：`ErpApsConstraint.createTime`（runtime-activation 2 命中，自有 CRUD 页归 CRUD 基底 → 业务零信号）；`analyzed/erp-runtime/pages/erp/aps/pages/ErpApsConstraint/main.page.json` 实存；progress 锚 sweep 的 evidence 路径 `analyzed/erp-runtime/pages/erp/cs/pages/ErpCsTicket/main.page.json` 实存且页面含 progress 字面。

## 4. 计划纪律

- Phase 1–3 计数域复选框 14/14 `[x]`（0 未勾），与实际交付一致；`- Executor: exe-wi6-a` 在场。
- `## Verification` 恰 5 条 `pass <key> wi6-phase3 exit=0`，与 verify 键一一对应（审计重跑独立复核）。
- Draft 回执配对完整：dispatch `#review-r1-…-1-9307666a` to rev-wi6-a + `共识 pass` 同 id 行。
- `## Closure` 在本审计前为空（executor 未越权）；本审计写入 dispatch + accepted 同 id 两行后 `plan-status --check` **delivery-ready**；status 保持 `active`（completion derived，从不写 `completed`）。
- roadmap `dsl-semantic-analysis-roadmap.md` WI6 复选框未勾（勾选权归 coordinator）。
- `docs/logs/2026/12-27.md` 首条为 WI6 交付条目，含 owner doc 评估与 Record-note 评估（bug note 无 / lesson 无，理由具体）。
- 保护面零改动：`tools/field-observability/*` 只 import；`analyzed/`、`packages/kms-*`、`dsl-fact-model.mjs`、WI1–WI5 工具、并行会话文件（knowledge-query.md、analysis-denominator.mjs、code-impact.mjs、foreign semantic-input-*.json）均未触碰。未 git commit。

## 5. Deferred 核对

- `<source>` 超字面量 AST → `successor-scoped`（WI7/WI13 双 agent 裁决）：引擎侧 xbiz-xpl 通道严格字面层（CDATA 字面/token 正则），`unmodeledCarryOver` 登记 `UNMODELED(source-ast)` 指向 WI7 —— 一致。
- runtime-activation 无激活 trace 边界 → `declared-absence`：实际输入面在场（345 页 26,554 命中）并已实测；边界声明（自有页/跨页归因 + 将来无 trace 时 NOT-APPLICABLE + `unprovable(input-face-empty)`）与交付一致；引擎无任何 XPL 求值。

## Findings

无 P0/P1。观察（P3，不影响 verdict，无需 carrier）：
- sweepEvidence 对 page JSON 命中的 `lines` 统一记 `"1"`（页级粒度），同一页多条命中可重复出现同一 evidence 条目——hitCount 与去重计数不受影响，属证据粒度表述而非事实错误。
