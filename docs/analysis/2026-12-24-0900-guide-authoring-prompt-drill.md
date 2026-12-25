# 2026-12-24-0900-guide-authoring-prompt-drill 提示词端到端演练记录（G1-WI2）

> Plan: `docs/plans/erp-guide-authoring/2026-12-24-0830-wi2-prompt-drill-plan.md`（Phases 1–2）
> Prompts: `docs/skills/common/erp-dev-guide-authoring-prompt.md`、`docs/skills/common/erp-impl-guide-authoring-prompt.md`
> Epistemics 纪律依据：`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`（启发式排序只是候选生成器，结论必须回读语义源）。本文所有 `measured` 标注仅用于可机械核查的声明（命令退出码、文件/字段存在性）；凡涉及语义判断的结论一律标 `judged` 并给出 actor（executor-wi2）与理由。
> erp checkout `/Volumes/data2/app/nop-app-erp` 全程只读。

## Verify keys 实跑汇总

| Key | Command | Exit |
| --- | --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` | 0（92 active docs; classifications {local:875, external:22, example:138, source:1}） |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` | 0（78 docs; no configured syntax-pattern findings） |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify` | 0（87 entries, measured 73 / heuristic 14, evidencePaths 143, diagnostics 14; `[verify] ok`） |
| `qa-smoke` | `node tools/customization-qa.mjs --requirement "销售订单要按客户等级差异化信用额度"` | 0（5 候选输出，见 Phase 1 Step 1） |

---

## Phase 1 — dev 提示词演练：需求「销售订单要按客户等级差异化信用额度」

### Step 1 Classify（measured：真实命令 + 真实输出）

```
$ node tools/customization-qa.mjs --requirement "销售订单要按客户等级差异化信用额度"
K cp-4c4d94fe29d3 means=delta epistemic=measured score=2 source=docs/architecture/customization-capabilities.md
K cp-6cf523edb09b means=processor epistemic=measured score=2 source=docs/age-guides/erp-dev-guide/decision-matrix.md
K cp-742c90a4d278 means=module-assembly epistemic=heuristic score=2 source=docs/age-guides/erp-dev-guide/module-assembly.md
K cp-a1565bf27067 means=module-assembly epistemic=measured score=2 source=docs/age-guides/erp-dev-guide/decision-matrix.md
K cp-c824cee7f6eb means=config epistemic=measured score=2 source=docs/age-guides/erp-impl-guide/recipes.md
EXIT=0
```

**语义源交叉核对（lesson 09 必做步，judged by executor-wi2）**：候选是排序信号不是结论。回读 registry：

- `cp-4c4d94fe29d3`（decision-row，`requirementCategory=行业差异化能力`，`recommendedPoint=垂直扩展工程 + Delta`，source `docs/architecture/customization-capabilities.md:223`，upgradeImpact `unknown/absent`，epistemic measured）——类别语义是"行业级差异化"，与本需求"按客户等级差异化"粒度不符（judged：客户级 ≠ 行业级）。
- `cp-c824cee7f6eb`（decision-row，`requirementCategory=信用超额只提醒不拦截（或反向收紧）`，`recommendedPoint=erp-sal.credit-check-level + 挂接点开关`，source `docs/age-guides/erp-impl-guide/recipes.md:10`，upgradeImpact `unknown/absent`）——该行对应的 config 手段只控制**检查强度分级**（不检查/软提醒/硬拦截，全局一个值），不控制**按客户等级差异化额度本身**（judged）。
- 语义源确认结论（judged）：额度基数本身已是 per-customer 主数据（`ErpMdPartner.creditLimit`，见 Step 3）；"按客户等级差异化"若指"每个客户按其等级配置额度"，由主数据配置吸收（impl 面）；若指"等级→额度规则自动解析"，registry 无对应 config key（`analyzed/erp-config/config-keys.json` 的 erp-sal.credit-* 全部为策略开关，无等级映射键），需 dev 手段（processor/delta）。dev 提示词场景下按"规则自动化"走 dev 路径，首选 processor 候选 `cp-6cf523edb09b`（`means=processor`，source `docs/age-guides/erp-dev-guide/decision-matrix.md`）交叉 `cp-4c4d94fe29d3` 的 delta 路径作为备选。

### Step 2 Locate（measured：registry + beans delta 统计）

Delta 统计（提示词指定命令）：

```
$ node -e "const S=require('./analyzed/erp-assembly/beans.json');const d=S.files.filter(f=>f.file.includes('_delta'));console.log('delta-files='+d.length+' delta-beans='+d.reduce((a,f)=>a+f.beans.length,0))"
delta-files=28 delta-beans=29
```

具体 delta 文件引用（measured，`analyzed/erp-assembly/beans.json` 抽样，非只报数）：

- `module-aps/erp-aps-service/src/test/resources/_vfs/_delta/test-aps-delta/erp/aps/beans/app-service.beans.xml`（含 `app.erp.ast.service.statemachine.ErpAstDisposalApprovalStateMachine` 等 bean 定义）
- `module-aps/erp-aps-service/src/test/resources/_vfs/_delta/default/erp/common/beans/app-service.beans.xml`

信用域现有落点（measured，`analyzed/erp-config/config-keys.json`）：

- key `erp-sal.credit-check-level`，声明于 `module-sales/erp-sal-service/src/main/java/app/erp/sal/service/ErpSalConstants.java:39`（`CONFIG_CREDIT_CHECK_LEVEL`，默认 SOFT_WARNING），消费方 `module-sales/erp-sal-service/src/main/java/app/erp/sal/service/entity/CreditLimitChecker.java:271`（`resolveLevel`）。
- dev 手段的 delta 落点（judged 依据现有代码形态）：额度解析在 `CreditLimitChecker` 内以 `partner.getCreditLimit()` 单值读取（`CreditLimitChecker.java:118,151`），按等级规则化需 Delta 覆盖 `ErpSalOrderProcessor` 审核链上的信用检查调用点或扩展 `CreditLimitChecker`，delta 形态对齐上述 `_vfs/_delta/.../app-service.beans.xml` bean 覆盖模式。

### Step 3 Constrain（measured：registry upgradeImpact + owner doc 原文）

- `cp-4c4d94fe29d3.upgradeImpact` = `{level: unknown, basis: absent, text: ""}`（registry 原文：源无升级影响陈述）。这是 registry 的记录缺口而非"无影响"（judged）；owner doc 该行（`customization-capabilities.md:223` 定制场景决策矩阵）同样无升级影响陈述。
- owner doc 相邻约束（`customization-capabilities.md` 升级路径保护节，measured 摘录）：
  - Delta 自动合并：**实证状态 △ 平台机制可用 / 业务级 successor**（业务级 Delta = 0，首个业务 Delta 上线时才验证升级再合并）——即 delta 手段的升级影响等级实为"未实证"，registry `unknown/absent` 与之自洽但未引用该实证状态，见修订建议 D1。
  - 禁止破坏升级路径：直接改基线源码、直接改生成物 `_gen/`/`_*.xml`。
- 验证约束（entry `cp-76dd2ce15901`，verification-item，constraint 指向 `docs/age-guides/erp-dev-guide/verification-checklist.md:11`）：**行为回归**——定制场景 + 基线场景各跑一遍；信用拦截有现成测试参照。

### Step 4 Verify（部分 offline 可跑，如实记录）

| 检查 | 是否存在 | offline 可跑 | 结果 |
| --- | --- | --- | --- |
| `registry --verify` | 是（`tools/customization-registry.mjs`） | 是 | exit 0（见 verify keys 表） |
| `fsm-check` | 工具存在：`tools/fsm-check.mjs`（状态机 .fsm.xml 完备性证明，`node fsm-check.mjs <xdef> <fsm.xml>`） | 可跑，但需要 erp 仓库具体 xdef + fsm 文件作输入；本场景（信用额度规则）无对应 .fsm.xml 变更面，不适用（judged） | 未实跑，标注 N/A |
| MC / 模型检查 | `tools/` 下无独立 MC 工具（`analyzed/` 各目录为 ingest 产物快照）；verification-checklist 与提示词提到的 MC 为历史基准面（`docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md`），非本演练的增量检查 | 否 | **如实记录：cited check "MC" 在当前 tools/ 中无可直接调用的入口，本演练不声称 MC 验证已跑** |
| 行为回归 | 提示的测试参照存在（measured）：`TestErpSalCreditHoldOnDelivery.java`、`TestErpSalCreditHoldOnInvoice.java`、`TestErpSalCreditNotify.java`（`module-sales/erp-sal-service/src/test/java/app/erp/sal/service/`） | 否（需运行时/构建环境） | 未实跑，标注 not-run-offline |

### Phase 1 演练结论（judged by executor-wi2）

dev 提示词 Step 1–4 流程端到端可走通；Step 1 的排序候选与语义源结论不一致（候选首条 `行业差异化能力/delta` 粒度不符），交叉核对步有效拦截了误分类，证明 lesson 09 的语义回读步在流程中必要。修订建议见文末 dev 组 D1–D4。

---

## Phase 2 — impl 提示词演练：需求「客户要求凭证模板支持按组织自定义科目映射」

### Step 1 Classify + 语义源交叉核对（measured 命令 + judged 结论）

```
$ node tools/customization-qa.mjs --requirement "客户要求凭证模板支持按组织自定义科目映射"
K cp-00e77ec8f9ec means=config epistemic=measured score=4 source=docs/age-guides/erp-impl-guide/recipes.md
K cp-14014383658d means=config epistemic=measured score=3 source=docs/age-guides/erp-impl-guide/README.md
K cp-526379d1b725 means=config epistemic=measured score=3 source=docs/age-guides/erp-dev-guide/decision-matrix.md
K cp-a5d7cf612d09 means=config epistemic=heuristic score=3 source=docs/age-guides/erp-impl-guide/voucher-templates.md
K cp-02829901b2d5 means=config epistemic=measured score=2 source=docs/age-guides/erp-impl-guide/recipes.md
EXIT=0
```

语义源交叉核对（judged）：

- `cp-00e77ec8f9ec`（decision-row，`requirementCategory=行业科目表 / 凭证口径调整`，`recommendedPoint=凭证模板数据（借贷必须配平）`，source `docs/age-guides/erp-impl-guide/recipes.md:12`）语义吻合。
- `cp-14014383658d`（config-surface，`凭证模板`，source `docs/age-guides/erp-impl-guide/README.md:37`，upgradeImpact `{level: medium, basis: declared, text: 模板数据独立；升级需对账模板覆盖完整性}`）——upgradeImpact 与 `cp-a5d7cf612d09`（`basis: inferred`，措辞几乎相同）存在 declared/inferred 双条目不一致，见修订建议 I1。
- 交叉 `docs/architecture/customization-capabilities.md`（capability authority）：其决策矩阵将"凭证模板按行业调整借贷科目"列为 **Delta xbiz/beans** 手段（`customization-capabilities.md:63`），与 impl-guide 的 config 手段存在权威文档与实施指南的口径张力——权威文档描述的是"行业级模板结构定制"（dev），实施指南描述的是"模板数据配置"（config），两者不矛盾但未互相引用，见修订建议 I2（judged）。
- 确认 means=config（heuristic→judged confirmed）：模板是数据库实体数据，非代码。

### Step 2 Surface/key 定位（measured：具体 key/entry 路径）

- 配置面：凭证模板（voucher-templates），registry entries `cp-a5d7cf612d09` / `cp-14014383658d`；surface 文档 `docs/age-guides/erp-impl-guide/voucher-templates.md`（只读核对，与 registry 引用一致）。
- 实体/字段（measured，`analyzed/erp-config/voucher-templates.json`，源 `module-finance/model/app-erp-finance.orm.xml:587-603`）：实体 `app.erp.fin.dao.entity.ErpFinVoucherTemplate`，关键字段 `businessType`（dict `erp-fin/business-type`，line 595）、`voucherType`（line 596）、**`acctSchemaId`（line 594，displayName "账套(空表示所有账套通用)"，关系 to-one → `app.erp.md.dao.entity.ErpMdAcctSchema`）**。
- **按组织自定义的吸收判定（judged by executor-wi2）**：模板头的 `acctSchemaId` 即为按账套（组织核算口径）区分模板的现成 key——同一 businessType 可为每个账套各配一套模板，账套级科目映射由 config 吸收。"组织"若指非账套维度的其他组织实体，`ErpFinVoucherTemplate` 字段清单中无 org 维度键（measured），此时不能吸收→升级（见 Step 4 负例）。账套配置入口：`docs/age-guides/erp-impl-guide/master-data-config.md`（多账套节：配置 `ErpMdAcctSchema` 并给科目表指定账套级口径；变更后核对凭证行 `acctSchemaId` 分布）。
- 渲染链（measured，voucher-templates.md 机制节）：`ErpFinVoucherTemplateRenderTemplateProcessor` → `ErpFinTemplateAcctDocProvider`（`module-finance/erp-fin-service/src/main/java/app/erp/fin/service/`）；守卫 `state-machines/fin-voucher.fsm.xml` 要求借贷配平 + 期间未关。

### Step 3 Recipe 映射（对照 recipes 速查表，measured + judged）

- recipes 行：`行业科目表 / 凭证口径调整 → 凭证模板数据（借贷必须配平）→ voucher-templates.md`（`docs/age-guides/erp-impl-guide/recipes.md:12`）。本需求可归入此行，做法：为各账套维护模板头（`acctSchemaId` 指向对应 `ErpMdAcctSchema`）+ 模板行科目，借贷配平。
- 行数纪律核对（measured）：recipes 速查表 10 行，registry verify 计 87 entries 且 exit 0，行数未被本演练改动。

### Step 4 Escalation boundary（负例边界，judged 依据 measured 证据）

不能吸收→升级（负例判定）：

- 若"按组织"要求**非账套维度**的模板选择规则（如按部门/法人自动路由模板）：`ErpFinVoucherTemplate` 无 org 字段（measured，orm 字段清单 587–603 无 org 键），config 无法吸收 → 转 dev 手段（Delta xbiz/beans 覆盖模板选择/渲染链，权威文档 `customization-capabilities.md:63` 的 Delta 行）。
- 若要求**新增科目维度/辅助核算结构**：模板行结构由 ORM 固定（measured），加维度属持久化结构变更，命中 recipes 边界清单第 1 条（"新增/修改字段或实体"→ 转 dev-guide）。
- recipes 边界节原文（`docs/age-guides/erp-impl-guide/recipes.md` "边界：配置做不到时"）：新增/修改字段或实体、改页面布局、改业务逻辑/审批流/状态迁移矩阵、新业务表或跨域行为、模块裁剪/组装——任一命中即转 `erp-dev-guide/README.md`，不要用配置硬凑。

### Phase 2 演练结论（judged）

impl 提示词 Step 1–4 端到端走通；acctSchemaId 维度支撑账套级科目映射（config 吸收），非账套组织维度触发升级负例，边界可机械判定。修订建议见 impl 组 I1–I3。

---

## 修订建议清单（WI6 输入；本项只列建议，不实施任何修订）

> 显式声明：以下建议**不在本工作项实施**；分型（guide-stale / tool-false-positive / erp-defect candidate）可复用（WI3/WI5 消费，WI6 汇总验收）。每条带证据路径。

### dev 组（针对 `erp-dev-guide/`）

| # | 建议 | 分型 | 证据 |
| --- | --- | --- | --- |
| D1 | registry decision-row 的 upgradeImpact 大量为 `unknown/absent`，而 owner doc 实际带实证状态（如 Delta 自动合并 = "△ 平台机制可用 / 业务级 successor"）；建议 WI5 修订 guide 时把 owner-doc 实证状态并入约束段，并在 registry 提取口径中区分"源无陈述"与"源有陈述未提取" | guide-stale（registry 记录缺口） | `analyzed/erp-customization-registry/registry.json` entry `cp-4c4d94fe29d3` vs `docs/architecture/customization-capabilities.md` 升级路径保护节 |
| D2 | qa 候选首条 `行业差异化能力` 与"按客户等级差异化"需求粒度不符但仍排第一（bigram 泛命中残留）；建议 WI6 验收基准中显式包含一条"粒度不符但首命中"的负例题，验证消费侧语义回读纪律 | tool-false-positive（heuristic 排序，非工具 bug） | 本记录 Phase 1 Step 1 输出 + `docs/lessons/09-...md` |
| D3 | 信用等级差异化场景 registry 无"等级→额度规则"条目（现有条目只有检查强度分级与行为回归验证项）；建议 WI5 补一行需求类别（按等级/客群规则化策略）指向 processor/delta 手段 | guide-stale | `analyzed/erp-config/config-keys.json` erp-sal.credit-* 全清单 + `docs/age-guides/erp-impl-guide/feature-flags.md:39` |
| D4 | 提示词 Step 4 提到的 MC 检查在当前 `tools/` 无独立可调用入口（仅 fsm-check.mjs 存在且需具体 xdef/fsm 输入）；建议 guide 的 verification 段明确各场景适用的检查名，避免引用不可达检查 | guide-stale（提示词/验证清单措辞） | `tools/` 目录清单 + `docs/age-guides/erp-dev-guide/verification-checklist.md:11` |

### impl 组（针对 `erp-impl-guide/`）

| # | 建议 | 分型 | 证据 |
| --- | --- | --- | --- |
| I1 | registry 中凭证模板面存在 upgradeImpact 双条目：`cp-14014383658d` basis=declared 与 `cp-a5d7cf612d09` basis=inferred，措辞几乎相同；建议 WI5 统一口径（README 索引行 vs surface 文件行的提取来源标注） | tool-false-positive（提取口径不一致候选） | registry entries `cp-14014383658d` / `cp-a5d7cf612d09`（source 分别 `docs/age-guides/erp-impl-guide/README.md:37` 与 `voucher-templates.md:1`） |
| I2 | capability authority（`customization-capabilities.md:63`）把"凭证模板按行业调整借贷科目"归 Delta 手段，impl-guide 把同一面归 config 数据；两类口径均真实（结构定制 vs 数据配置）但互不引用；建议 WI5 在 voucher-templates.md 增加指向权威文档的边界句（结构级 → dev，数据级 → config） | guide-stale | 两文档上述路径 |
| I3 | voucher-templates.md 步骤未提及 `acctSchemaId`（账套维度）这一按组织自定义的现成 key；本演练实测该字段即吸收"按账套差异化科目映射"的入口；建议 WI5 在步骤/适用节补账套级模板配置写法 | guide-stale | `analyzed/erp-config/voucher-templates.json`（orm line 594）+ `docs/age-guides/erp-impl-guide/voucher-templates.md`（全文无 acctSchemaId 提及）+ `master-data-config.md` 多账套节 |

---

## Epistemic 汇总声明

- measured（机械核查）：所有命令与退出码、registry/beans/config-keys/voucher-templates 的字段与行号、文档行存在性。
- judged（语义判断，actor=executor-wi2，理由随文）：粒度匹配判定、means 确认、账套=组织的吸收判定、负例边界判定、修订建议归因。
- absent/未跑项如实标注：MC 检查无独立工具入口（未跑）；行为回归测试需运行时（not-run-offline）；fsm-check 对本场景 N/A。
