# 定制问答演练：采购订单新增两级审批

> 需求：客户要求“采购订单新增两级审批”。
> 技能：`.agents/skills/nop-customization-qa/SKILL.md`；模板：`.agents/skills/nop-customization-qa/references/report-template.md`。
> 取证：`node tools/customization-qa.mjs --requirement "客户要求采购订单新增两级审批"`（K 候选 5 条，均 score=1；C/S 为空）。
> 本演练只作技能证据，AI 叙述质量不做机器评分（见计划的 Deferred 条目）。

## 1. 定制面归类

- 需求原文：客户要求“采购订单新增两级审批”。
- registry 语义扫描（按类别关键词回读 `analyzed/erp-customization-registry/registry.json`）：
  - `cp-f86379f0bb99` 改业务逻辑（多步骤编排/审核流）：means=delta，alternatives=delta|reserved-layer，epistemic=measured，来源 `/Volumes/data2/app/nop-app-erp/docs/architecture/customization-capabilities.md`。
  - `cp-57f3f2725d24` 拓扑可变的多步编排：means=delta，alternatives=processor，epistemic=measured，来源 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/decision-matrix.md`。
- tokenizer 候选是启发式：本次 5 条 K 候选都由“客户/新增”等泛 bigram 命中（score=1），没有命中上面两条；因此不能把 `--requirement` 的排序当结论，必须回读 registry 类别语义。
- 结论：首选 Delta 覆盖（备选保留层 / Processor 扩展），不是纯配置。config 面未见审批层级配置；erp-pur 的 10 个 key 中只有 `erp-pur.return-approval-required` 与审批开关相关。
- Evidence (K): `analyzed/erp-customization-registry/registry.json` exists
- Evidence (C): `analyzed/erp-config/config-keys.json` exists
- Epistemic: measured（registry 行与 config key 计数）; heuristic（tokenizer 候选，reason: 子串 bigram 无语义）; judged（在两条 Delta 条目间取首选，actor: executor-wi11，rationale: 需求是业务流程扩展而非新表/新字段）

## 2. 定制点定位

- 现有审批动作（`ErpPurOrder`，5 个）：`approve`、`reject`、`reverseApprove`、`submitForApproval`、`withdrawApproval`，记录在 `analyzed/erp-assembly/actions.json`。
- 现有 Processor bean（6 个）：`ErpPurOrderProcessor`、`ErpPurOrderSubmitForApprovalProcessor`、`ErpPurOrderApproveProcessor`、`ErpPurOrderRejectProcessor`、`ErpPurOrderReverseApproveProcessor`、`ErpPurOrderWithdrawApprovalProcessor`，声明在 `analyzed/erp-assembly/beans.json`（源文件 `/Volumes/data2/app/nop-app-erp/module-purchase/erp-pur-service/src/main/resources/_vfs/erp/pur/beans/app-service.beans.xml`）。
- 状态机：`ErpPurOrderApprovalStateMachine`（4 states / 6 transitions），文件 `/Volumes/data2/app/nop-app-erp/state-machines/generated/ErpPurOrderApprovalStateMachine.fsm.xml`；证明记录在 `analyzed/erp-orm/check-reports/state-machine-proofs.json`。
- Delta 证据面：`analyzed/erp-assembly/beans.json` 全仓 `_delta` bean 声明 28 文件 / 29 条；其中 purchase 模块 0 个 delta bean 文件 → 本定制点需要从零建立 delta 文件，而不是覆盖已有 delta。
- Evidence (S): `analyzed/erp-assembly/actions.json` exists
- Evidence (S): `analyzed/erp-assembly/beans.json` exists
- Evidence (F): `analyzed/erp-orm/check-reports/state-machine-proofs.json` exists
- Epistemic: measured（计数与 bean/action 声明直接来自 JSON）

## 3. 定制步骤

- 手段：Delta 差量覆盖，步骤按 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/delta-customization.md`：
  1. 确认目标文件的 VFS 路径（审批逻辑在 `/Volumes/data2/app/nop-app-erp/module-purchase/erp-pur-service/src/main/resources/_vfs/erp/pur/beans/app-service.beans.xml` 的 Processor bean 上）。
  2. 在 _delta/{deltaDir}/ 建同路径文件，首行 `x:extends="super"`（漏写等于整文件替换，平台 bean 会静默丢失）。
  3. 只写差异节点；列表类节点配 `x:override="bounded-merge"`。
  4. 两级审批优先通过覆盖/扩展 `ErpPurOrderApproveProcessor` 实现；若改状态机迁移，按同名状态机 bean 覆盖（`/Volumes/data2/app/nop-app-erp/docs/architecture/entity-state-machine-bean.md` §5/§6）。
  5. 回归定制场景 + 基线场景；升级前按 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/verification-checklist.md` 第 6 项对账 delta 落点。
- 参考：`/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/processor-extension.md`（Processor 扩展边界）与 `/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/decision-matrix.md`（手段选择）。
- Evidence (K): `analyzed/erp-customization-registry/registry.json` exists
- Epistemic: measured（guide 原文步骤）; judged（把“两级审批”映射到 Processor 覆盖，actor: executor-wi11，rationale: 现有审批 action/processor 已存在，需求是加一层而非新建流程引擎）

## 4. 影响面

- registry upgradeImpact：`cp-f86379f0bb99` 与 `cp-57f3f2725d24` 均为 level=unknown / basis=absent → measured (state: absent, reason: registry 未陈述该两行的升级影响)。
- Delta 自动合并条目：impact=medium / basis=inferred（`analyzed/erp-customization-registry/registry.json`）；升级后 delta 会自动重新合并、定制保留，但必须再验证。
- 装配依赖：`analyzed/erp-assembly/indexes.json` 的 `beanToDependents` 共 15 个 key，对 `biz_ErpPurOrder` / `ErpPurOrderApproveProcessor` 无入边 → measured (state: absent, reason: 索引未记录依赖边，不等于没有运行期依赖)。
- 升级后处置：升级前对账 delta 目标文件是否被删除/改名；升级后重跑审批回归与状态机证明。
- Evidence (K): `analyzed/erp-customization-registry/registry.json` exists
- Evidence (S): `analyzed/erp-assembly/indexes.json` exists
- Epistemic: measured（impact 字段与索引计数）; judged（升级处置建议）

## 5. 完备性证明引用

- 状态机：`ErpPurOrderApprovalStateMachine` 的 P3 终态封闭为 FAIL（detail `leaking: [APPROVED]`）；`F` 报告 summary total=107 / fail=64。可引用“已逐模型检查并固化 FAIL 基线”，不可引用“该审批状态机已完备”。
- 模型一致性：`X` 报告 MC-01..09 累计 4064 检查项、38 条 error 级 finding（全部来自 MC-06 的 ORM↔FSM 值域交叉）。38 条 error 未逐条裁定前不可引用“模型一致性无 error”。
- `meta.invariants`：本机 107 个模型 declared=0（`node tools/fsm-check.mjs` 输出无 I1–I3 行）→ measured (state: absent, reason: 无 invariant 声明)。
- 结论边界：本定制可引用证明基线，但交付必须显式列出 P3 FAIL 与 MC-06 error 作为未决风险。
- Evidence (F): `analyzed/erp-orm/check-reports/state-machine-proofs.json` exists
- Evidence (X): `analyzed/erp-model/consistency-report.json` exists
- Epistemic: measured（计数）; judged（可引用/不可引用的边界）

## 复算

```bash
node -e "const fs=require('fs'),path=require('path');const md=fs.readFileSync('docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md','utf8').replace(/^\x60{3}[\s\S]*?^\x60{3}/gm,'');const spans=[...md.matchAll(/\x60([^\x60]+)\x60/g)].map(m=>m[1]);const pathish=spans.filter(s=>!s.includes(' ')&&(s.includes('/')||/\.(json|md|xml|yaml|java|mjs)$/.test(s)));const bad=pathish.filter(s=>!fs.existsSync(path.isAbsolute(s)?s:path.resolve(s)));console.log('checked='+pathish.length+' missing='+bad.length);if(bad.length){console.log(bad.join('\n'));process.exit(1)}"
```
