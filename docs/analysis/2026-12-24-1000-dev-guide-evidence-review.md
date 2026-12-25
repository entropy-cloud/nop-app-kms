# 2026-12-24-1000-dev-guide-evidence-review erp-dev-guide 逐条证据化复核记录（G2-WI3）

> Plan: `docs/plans/erp-guide-authoring/2026-12-24-0900-wi3-dev-guide-review-plan.md`（Phase 1–2）
> 方法依据：`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`（启发式排序只是候选生成器；每条结论回读 registry `requirementCategory` 语义源 + erp 能力权威/源码，不用 means 排名当真值）。
> 复核目标（STRICTLY READ-ONLY，全程未修改）：`/Volumes/data2/app/nop-app-erp/docs/age-guides/erp-dev-guide/`（README + decision-matrix 15 行 + 8 手段文件 + verification-checklist）、`docs/architecture/customization-capabilities.md`、erp 源码（orm/beans/delta/Java）。
> **Epistemic 纪律**：`measured` 仅用于可机械核查的声明（命令退出码、文件存在性、file:line、计数）；凡语义判断一律标 `judged` 并给出 actor（executor-wi3）与理由。
> 输入演练建议：`docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md` D1–D4（处置见文末小节）。

## Verify keys 实跑汇总

| Key | Command | Exit |
| --- | --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` | 0 |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` | 0 |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-customization-registry --verify` | 0（`[verify] ok`） |

## 15-vs-36 decision-row 映射说明（measured，非失配）

registry 共 87 entries，其中 decision-row 36 条，按 `source.file` 机械分组：

- 11 条 ← `docs/architecture/customization-capabilities.md:214-224`（能力权威矩阵）
- 15 条 ← `docs/age-guides/erp-dev-guide/decision-matrix.md:7-21`（本复核对象）
- 10 条 ← `docs/age-guides/erp-impl-guide/recipes.md:9-18`（impl 速查表）

11 + 15 + 10 = 36。registry 的 decision-row 刻意覆盖「双 guide + 能力权威」三面；本复核只消费其中 dev 的 15 条，与 36 不构成行数失配。`registry-verify` exit 0 同时守住了 87-entry 总量门。

## Delta 装配统计交叉（measured）

```
$ node -e "const S=require('./analyzed/erp-assembly/beans.json');const d=S.files.filter(f=>f.file.includes('_delta'));console.log('delta-files='+d.length+' delta-beans='+d.reduce((a,f)=>a+f.beans.length,0))"
delta-files=28 delta-beans=29
```

- 抽样核对（measured，逐条在 beans.json 28 文件清单与 erp `git ls-files` 双向确认）：`module-hr/erp-hr-service/src/test/resources/_vfs/_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml` 与 `_delta/default/nop/sys/beans/app-dao.beans.xml` 均在 28 文件清单内且磁盘存在；`module-cs` 的 app-dao delta 含 2 beans（29 = 27×1 + 1×2 的构成可复算）。
- 关键交叉结论（measured）：28 个 delta bean 文件**全部位于 `src/test/resources`**（测试级），零 main-scope delta bean——与能力权威「业务级 Delta = 0」（`customization-capabilities.md` 能力一实证注记）及 delta-customization.md 样例表「IoC beans 覆盖（测试级）」的措辞自洽。

## Phase 1 — decision-matrix 15 行逐行复核表

稳定列：row id（matrix 行号）/ verdict / registry id(s) / evidence paths。类别语义回读 = 逐条打开 registry entry 的 `requirementCategory` 与本行行文比对（lesson 09 步骤，judged 部分）。

| Row | matrix 行文（节选） | Verdict | Registry id(s)（语义回读匹配） | Evidence paths |
|---|---|---|---|---|
| L7 | 加持久化字段（所有客户都要）→ A model-first | consistent | `cp-2ad96fe6309e`（requirementCategory 逐字同文，means=model-first；匹配理由：与能力权威 ：214 行同义行双确认） | registry entry；`customization-capabilities.md:214`；源 ORM 实测见 F-1 |
| L8 | 加客户专属字段（个别客户）→ F EAV，备选 B Delta ORM 加列 | consistent | `cp-e2b02a52a986`（means=eav-dyn，与权威 ：215 首选/备选同序） | registry entry；`customization-capabilities.md:215`；EAV 未启用注记 `customization-capabilities.md` 能力二；extField 字样澄清见 F-5 |
| L9 | 改字段标签/必填/显隐 → A 或 C | consistent | `cp-2e498aa4c5c2`（means=model-first；权威 ：216「改 xmeta 或保留层 view」同义） | registry entry；`customization-capabilities.md:216` |
| L10 | 改页面布局/按钮/列（自有页面）→ C 保留层 | consistent | `cp-fa05a4e2f10b`（means=reserved-layer，与权威 ：221 同） | registry entry；`customization-capabilities.md:221`；code：`module-finance/erp-fin-web/src/main/resources/_vfs/erp/fin/pages/ErpFinVoucher/ErpFinVoucher.view.xml:16`（保留层 `custom="true"` 列） |
| L11 | 改平台/基线页面 → B Delta view | consistent | `cp-7602ef8cd43e`（means=delta） | registry entry；code：`app-erp-all/src/main/resources/_vfs/_delta/default/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml:5-6`（`bounded-merge`，行内引用样例真实存在）；`_delta/default/nop/auth/pages/NopAuthSession/NopAuthSession.view.xml` 存在 |
| L12 | 改业务逻辑（单步按客户变化）→ D Processor，备选 B | consistent | `cp-6cf523edb09b`（means=processor；权威 ：217 的多步编排行是相邻不同粒度行，未混用） | registry entry；code：`module-sales/erp-sal-service/src/main/java/app/erp/sal/service/processor/ErpSalOrderApproveProcessor.java`（存在）；`module-assets/erp-ast-service/src/main/resources/_vfs/erp/ast/model/ErpAstDisposal/ErpAstDisposal.xbiz:32`（`inject('...Processor')` 委派范式实例） |
| L13 | 替换实体状态迁移矩阵 → B Delta 同名 Bean，备选 D | consistent | `cp-5dda93c4f19b`（means=delta；权威 ：218 同序 delta 首选/Processor 备选） | registry entry；code：`module-hr/erp-hr-service/src/test/java/app/erp/hr/service/statemachine/TestErpHrLeaveRequestStateMachineDeltaOverride.java`、`module-drp/.../TestErpDrpPlanStateMachineDeltaOverride.java`、`module-manufacturing/.../TestErpMfgForecastStateMachineDeltaOverride.java`（行内引用的三个测试全部存在）；契约 `docs/architecture/entity-state-machine-bean.md` §5（:119）/§6（:135）实存 |
| L14 | 拓扑可变的多步编排 → task.xml Delta（平台可用，本项目未启用） | consistent | `cp-57f3f2725d24`（means=delta；judged：registry means 词表无 task.xml 独立取值，delta 为最近似粗粒度映射，非误分类） | registry entry；`customization-capabilities.md` 能力总览行「task.xml 编排 ⚠️ 未启用」+ 能力一实证注记（复杂编排全走 Processor + protected step） |
| L15 | 新增业务表 → A codegen，备选 F nop-dyn | consistent（带张力注记，见 F-4） | `cp-32e29b8c5eef`（means=model-first；权威矩阵 ：219 首选 nop-dyn —— guide 有意翻转，judged 依据：权威能力总览行「nop-dyn ⚠️ 未启用（采用 codegen ORM，类型安全/性能优先）」与能力三实证注记支持 guide 侧） | registry entry；`customization-capabilities.md:219` + 能力三注记；measured：19 源 ORM / 481 实体（见 F-1 证据） |
| L16 | 加派生展示字段（不入库）→ E BizLoader / gen-control | consistent | `cp-2ac1af36c6b3`（means=bizloader） | registry entry；code：`ErpFinVoucher.view.xml:16-17`（`custom="true"` + `<gen-control>`）；`module-common-service/src/main/java/app/erp/common/service/MaskHelper.java`（存在，@BizLoader 委托范式 ：11 javadoc） |
| L17 | 新增后端动作/端点 → C 非下划线 xbiz，备选 B Delta xbiz | consistent | `cp-cf32778253a2`（means=reserved-layer） | registry entry；端点形态 `/r/{BizObj}__{method}`（kind=code 交叉）：nop-entropy `docs-for-ai/02-core-guides/api-and-graphql.md:63`（`/r/{opName}` + `{bizObj}__{method}`，平台权威一致） |
| L18 | 裁剪/引入业务域 → G | consistent | `cp-658004357eb6`（means=module-assembly；权威 ：222 同） | registry entry；`customization-capabilities.md:222` |
| L19 | 行业差异化能力包 → G 垂直扩展工程 + B Delta | consistent | `cp-a1565bf27067`（means=module-assembly；权威 ：223「垂直扩展工程 + Delta」双手段同构，judged：主手段归 G 正确，Delta 为组装形态） | registry entry；`customization-capabilities.md:223` |
| L20 | 多租户页面/配置差异 → H 租户层 | consistent | `cp-74920006883a`（means=tenant；权威 ：224「VFS 租户层 + Delta」同） | registry entry；code：nop-entropy `nop-kernel/nop-core/src/main/java/io/nop/core/resource/store/DeltaResourceStore.java:40`（`useTenantStore` 租户层最优先）+:37-38（app→product→platform→基线查找序）；erp 仓 `_tenant/` 跟踪文件数 = 0（未启用声明实测成立） |
| L21 | 字典选项值、参数开关、科目映射、编码规则 → 回退到配置 | consistent | `cp-526379d1b725`（means=config；语义与权威 ：27 能力行同源） | registry entry；`customization-capabilities.md:27` |

**行判定统计**：15 consistent / 0 guide-stale / 0 tool-false-positive / 0 erp-defect candidate。两处非阻断注记（L14 registry means 粗粒度、L15 与权威矩阵首选张力）分别记入 F-6 / F-4。

## Phase 2 — 8 手段文件逐文件复核

| 手段文件 | Verdict | 定制点 | 最小 delta 形状 | 升级影响段 | 验证段 | Registry means-surface entry | Evidence |
|---|---|---|---|---|---|---|---|
| model-first.md | **guide-stale（F-1 计数失真；其余段一致）** | 改 xmeta/orm ✓（能力权威 ：214、决策顺序 1 同） | codegen `mvn clean install` 路径 ✓ | 「客户专属字段勿走此路」与权威禁止清单同向 ✓ | 第 28 行引用 `check-model-consistency.mjs`/`fsm-check.mjs` —— 两工具在 kms `tools/` 实存（measured） | `cp-c1eba8580562`（source model-first.md:1 ✓） | **measured 反证**：文称「全仓 162 个 ORM 模型、481 实体」；实测 `analyzed/erp-orm/manifest.json` files=19（19 个 `module-*/model/app-erp-*.orm.xml`）、entities=481（逐文件 entities 求和可复算）；erp `git ls-files '*.orm.xml'`=58（含 app/_app 聚合面），无任何口径得出 162。实体数 481 ✓ 正确 |
| delta-customization.md | consistent | `_vfs/_delta/{deltaDir}/` 同路径 + `x:extends="super"` ✓（能力权威 能力一逐字同构） | 「只写差异节点 + bounded-merge」✓（code：OpLog delta :5-6 实证） | 「平台层实证可用 / 业务级首上线补 successor 实证」与权威注记同向 ✓ | 陷阱节引用 bug 记录 `docs/bugs/2026-08-22-...`（kms 侧实存）+ 对账清单第 6 项联动 ✓ | `cp-2f13f938c0a3`（source delta-customization.md:1 ✓） | code：样例表 5 类路径全部实测存在（OpLog/Session view delta、flux-control.xlib + erp-page-lib.xlib、test-hr-delta app-service.beans.xml、app-dao.beans.xml、3 个 StateMachine DeltaOverride 测试）；`DeltaResourceStore.java:37-38` 层序（app→product→platform→基线）与文 ：8 一致；beans.json 28 delta bean 文件全为测试级，与「业务级 Delta = 0」自洽 |
| reserved-layer.md | **guide-stale（F-2 计数失真；机制段一致）** | 非下划线 `x:extends` 继承生成基线 ✓（权威 能力四同构） | beans 页示例 `_vfs/erp/fin/beans/app-service.beans.xml` 形态与 beans.json 保留层文件形态一致 ✓ | 「✅ 实证安全」与权威 ：234「保留层不冲突 ✅」同 ✓ | 页面默认路径表与权威 能力四表逐行同 ✓ | `cp-200430b28e87`（source reserved-layer.md:1 ✓） | **measured 反证**：文称「19 模块 352 套」；实测非下划线 xbiz=368 / view=371 / xmeta=369，`analyzed/erp-model/manifest.json` metaFiles=bizFiles=viewFiles=736、fullTripleEntities=368。352 与任何现行口径不符（疑为历史计数） |
| processor-extension.md | consistent（1 处措辞精度建议，见 F-3） | Facade + Processor + protected step + 派生同名 bean ✓（权威 能力总览「BizModel/Processor 配置余地细化」段同构） | 「beans delta 或扩展工程装配覆盖」✓（与 28 测试级 delta bean 的 beans 覆盖形态一致） | 「基线重构 Processor 需回归定制子类」合理（judged：权威无更细口径，与升级保护节不冲突） | 回归要求「定制+基线场景」与 checklist 第 5 项同 ✓ | `cp-94e8882dd9b3`（source processor-extension.md:1 ✓） | code：`ErpSalOrderApproveProcessor.java`、`ThreeWayMatcher.java`（erp-pur）、`costing/CostMethodResolver.java`（erp-inv）、`ReturnRefundOrchestrator.java` 全部实存；`CreditLimitChecker.java:118,151`（`partner.getCreditLimit()`）+ `resolveLevel():270` 与挂接点段互证 |
| derived-fields.md | consistent | BizLoader 虚拟属性 + gen-control 内联脚本 ✓（权威 能力六同构，含 3 个业务示例的承载路径修正也与权威注记一致） | 不适用（本手段无 delta 形状声明）✓ | 「低。gen-control 随保留层保留」与权威 ：234 实证同向 ✓ | 步骤 3「验证渲染与空值边界」+ 端点扩展段 ✓ | `cp-56f747210d36`（source derived-fields.md:1 ✓） | code：`ErpFinVoucher.view.xml:16-22`（balanceStatus custom+gen-control）；MaskHelper.java 实存；`/r/{BizObj}__{method}` 与 nop-entropy `api-and-graphql.md:63` 一致 |
| dynamic-models.md | consistent | EAV=`nop_sys_ext_field`+`extFields.fldX.string` 路径；nop-dyn=`NopDynEntityMeta/...` ✓（权威 能力二/三同构） | 不适用 ✓ | 「两者独立于基线表结构/代码升级」与权威 ：231-232（均 △ 零实证）自洽 —— 文措辞「机制保证」未复制 ✅ 等级，judged：未夸大实证 ✓ | successor 补实证约定与权威同 ✓ | `cp-c2ff17a35409`（source dynamic-models.md:1 ✓） | measured：「19 个 ORM 零 extField 声明」在 EAV 语义下成立：19 源 ORM 无 `NopSysExtField`/`extFieldFields` EAV 声明；裸关键词 `extField` 会命中 assets 业务 JSON 列（`app-erp-assets.orm.xml:220,356`，E3.3 型号级扩展字段值，非 EAV）——提取口径澄清记 F-5 |
| module-assembly.md | consistent | 18 域独立工程 + DAG 依赖方向 + dao-only `IErp<Xxx>Biz` ✓（权威 能力五同构） | 「Maven 依赖 + Delta 组装」✓ | 「✅ 实证安全」与权威 ：233「模块化组装 ✅」同 ✓ | 步骤 3「裁剪后构建验证（实证：裁剪 manufacturing 后 finance 可构建）」与权威 ：233 证据句同源 ✓ | `cp-742c90a4d278`（source module-assembly.md:1 ✓） | measured：`interface IErp.*Biz` 文件数 = 376，与文 ：9「全仓 376 个」精确一致 |
| tenant-overlay.md | consistent | `_vfs/_tenant/{tenantId}/` 最优先 ✓（`DeltaResourceStore.java:40` 实证） | 同路径覆盖 + `x:extends="super"` 纪律回链 delta 文 ✓ | 不适用（未启用，无升级影响段）✓ | 步骤 3 双租户回归要求合理（judged） | `cp-10cbc8b99de1`（source tenant-overlay.md:1 ✓） | measured：「当前无 `_tenant/` 目录」——erp `git ls-files` `_tenant/` 计数 = 0 ✓；机制出处 DeltaResourceStore `useTenantStore` 实存 |

**文件判定统计**：6 consistent / 2 guide-stale（model-first、reserved-layer，均为计数失真型）/ 0 tool-false-positive / 0 erp-defect candidate。verification-checklist.md（上下文，不占 8 席）：8 项清单与 5 条反模式与权威禁止清单（`customization-capabilities.md` 升级路径保护节）逐条同向；其 ：13 引用的 `check-model-consistency.mjs` / `fsm-check.mjs` 在 kms `tools/` 实存（measured），判定 consistent。

## Findings 汇总（按三型分组；**本项只登记，不实施任何修订/登记动作**）

### guide-stale（建议动作：WI5 guide 增补修订）

- **F-1** model-first.md:12「全仓 162 个 ORM 模型」与实测不符：measured 源 ORM = 19（`analyzed/erp-orm/manifest.json` files=19；erp `git ls-files '*.orm.xml'`=58 含聚合面，无口径得 162）；「481 实体」✓ 正确。建议 WI5 改为「19 个模块源 ORM（`module-*/model/app-erp-*.orm.xml`）、481 实体」。证据：同前。
- **F-2** reserved-layer.md:13「19 模块 352 套 BizModel/xbiz/view」计数漂移：measured 非下划线 xbiz=368 / view=371 / xmeta=369，`analyzed/erp-model/manifest.json` fullTripleEntities=368。建议 WI5 统一改 368（或改用「368 套三元组」口径），能力权威文档同句（:234 与 能力四）是否随改属 erp 侧上游决定（见 erp-defect 组 0 条说明：权威文档在 erp 仓，本项只读，修订诉求转交 WI5 时区分 kms 侧 guide 与 erp 侧 owner doc）。证据：同前。
- **F-3** processor-extension.md:24「信用检查挂 `ErpSalOrderProcessor` / `ErpSalDeliveryProcessor`（下单/发货/开票三处）」——measured：开票挂接点在 `ErpSalInvoiceProcessor.java:68`（import/字段），三处挂接 = Order:68 / Delivery:79 / Invoice:68 三个 Processor 类。建议 WI5 措辞改为三类并列。判定 consistent 不因本条降级（judged：三类同包同范式，语义无误导，仅类名列举不全）。
- **F-4**（张力注记，非缺陷）L15 新增业务表：dev matrix 首选 codegen、权威矩阵 :219 首选 nop-dyn。权威「实际启用」注记支持 guide 侧翻转（nop-dyn ⚠️ 未启用）。建议 WI5 在 matrix 该行关键约束加半句边界（「权威矩阵 :219 的 nop-dyn 首选按启用注记翻转，启用 successor 后重估」），消除读者在两文档间的口径跳跃。judged（actor=executor-wi3：两文档均有真实依据，缺的是互相引用）。

### tool-false-positive（建议动作：工具提取口径登记，WI5/WI6 消费；本项不登记进工具）

- **F-5** 「19 ORM 零 `extField` 声明」在 EAV 语义下正确，但裸关键词 `extField` 会命中 erp 业务 JSON 列（`module-assets/model/app-erp-assets.orm.xml:220` `extFieldValues`、`:356` `extFieldDefs`，E3.3 型号级扩展字段，非 `NopSysExtField` EAV）。任何后续以 grep `extField` 判 EAV 启用度的工具/检查都会误报。建议在 registry 提取口径说明（或 WI6 验收基准）登记「extField 需限定 NopSysExtField/extFieldFields 声明形态」。judged（actor=executor-wi3：现有 registry 未触发该误报——动态模型能力行的语义回读正确——故为预防性口径登记，非现存 bug）。
- **F-6** registry decision-row means 词表无 `task.xml` 取值：L14（拓扑可变编排，matrix 首选 task.xml Delta）登记为 means=delta 粗粒度近似。非误分类（delta 覆盖 task.xml 属实），但语义损失存在；建议 WI6 验收把「task.xml 场景是否需要独立 means 取值」列为待决问题。judged（actor=executor-wi3）。

### erp-defect candidate

- 0 条。15 行矩阵与 8 手段文件的全部机制声明、样例路径、挂接点、层序、计数（除 F-1/F-2 两处 guide 侧计数）均与 erp 源码/权威文档实测一致；未发现需 erp 上游登记的源码或 owner-doc 缺陷。（F-2 若选择改 erp 侧权威文档的 352 同句，则该半句转为 erp 上游诉求——由 WI5 决策，本项不实施。）

## D1–D4 处置小节（WI6 消费追踪）

来源：`docs/analysis/2026-12-24-0900-guide-authoring-prompt-drill.md` 修订建议清单 dev 组。

- **D1（registry upgradeImpact 大量 unknown/absent）— 确认并细化。** measured：dev matrix 全部 15 条 decision-row（L7–L21，`cp-2ad96fe6309e`…`cp-526379d1b725`）upgradeImpact 均 `{basis: absent, level: unknown}`；而这些行的升级影响陈述**真实存在于** guide 手段文件（model-first.md §升级影响 :22-24、delta-customization.md :40-43、processor-extension.md :34-36、dynamic-models.md :32-34、module-assembly.md :25-27、tenant-overlay.md 实证状态节、derived-fields.md :29-31、reserved-layer.md :52-54）。细化：WI5 修订时除并入 owner-doc 实证状态外，registry 提取口径应把手段文件的升级影响段纳入来源集（现口径只吃 decision 表行，吃不到手段文件段落）。确认行：全部 15 行 + 8 文件升级影响段复核。
- **D2（qa 首条粒度不符 bigram 泛命中）— 本项未复现场景、不推翻、补充旁证。** 本次为 registry 语义回读复核（非 qa 排序消费），未触发排序面；旁证：L14 的 means=delta 粗粒度近似（F-6）与 L15 的权威/guide 首选张力（F-4）同为「表面排序/映射 ≠ 语义结论」的相邻实例，支持 WI6 负例题设计时把「registry means 粗映射」与「qa bigram 首命中」并列两类考题。judged（actor=executor-wi3）。
- **D3（信用等级差异化缺 registry 条目）— 确认。** 15 条 dev decision-row 语义回读后确认：无「按等级/客群规则化策略」类别（最接近的 `cp-6cf523edb09b` 是单步逻辑覆盖、`cp-526379d1b725` 是配置回退），WI5 补行建议维持。确认行：L12、L21 语义比对（judged：两行类别均不覆盖该需求）。
- **D4（MC 检查不可达）— 确认并缩小靶面。** measured：verification-checklist.md（:13 及全文）只引用 `check-model-consistency.mjs` 与 `fsm-check.mjs`，二者在 kms `tools/` 实存 → **guide 验证清单本身无不可达引用**；不可达的「MC」出现在创作提示词 `docs/skills/common/erp-dev-guide-authoring-prompt.md:38`（"which check (fsm-check, MC, registry …)"）。D4 的修订靶面从 guide 缩小到提示词措辞。确认对象：8 手段文件验证段逐文件核对。

## 结论

- 15/15 行全部有判定与证据（15 consistent）；8/8 手段文件有判定与证据（6 consistent / 2 guide-stale 计数失真）；verification-checklist 上下文复核 consistent。
- 汇总口径（跨 15 行 + 8 文件）：**21 consistent / 2 guide-stale / 0 tool-false-positive（现存）/ 0 erp-defect candidate**；另登记 2 条预防性 tool 口径注记（F-5/F-6）与 1 条张力注记（F-4）。
- 全部 findings 仅登记，本工作项不实施任何修订（WI5/WI6 消费）；erp 仓全程只读。

## Epistemic 汇总声明

- measured：三条 verify key 退出码；beans.json delta 28/29 及逐文件清单；376 个 `IErp<Xxx>Biz`；18 个 BizLoader 文件；19 源 ORM / 481 实体（manifest + 求和复算）；368/371/369 非下划线 artifact 计数；所有 file:line 引用的存在性；`_tenant/` 跟踪计数 0；15 条 decision-row upgradeImpact 原值。
- judged（actor=executor-wi3，理由随文）：registry 类别语义匹配判定（15 行）、L14/L15 的非误分类/张力判定、F-3 措辞-only 定级、F-5/F-6 预防性定级、D2/D3/D4 的处置归因、means-surface source 指向（各文件 ：1）与文件实文的对应确认。
- 未跑项：行为回归/运行时验证不适用（本项为文档-源码静态复核，无运行面声明）。
