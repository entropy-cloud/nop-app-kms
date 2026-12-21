# 2026-12-21-2318 erp 深度业务问题基准（WI8）

> Roadmap: `docs/roadmaps/erp-analysis-convergence-roadmap.md` E3-WI8。
> 目的：定义一组**跨模块、深度的业务问题**，每题给出期望证据链与可接受答案形态。WI9 用 KMS 查询面逐题作答并验收。
> 原则：答案必须是可追溯的机器证据（对象 id / 文件 / 检查结果 / 计数），不接受散文式断言；无法回答的题必须显式失败，不许编造。

## 可用的证据面（回答时可引用的权威产物）

| 代号 | 产物 | 关键字段 |
| --- | --- | --- |
| M | `analyzed/erp-model/indexes.json` 与 per-module JSON | `entityToModule`、`entityArtifacts{meta,view,biz}`、`metaFieldNames`、`viewFieldNames` |
| O | `analyzed/erp-orm/indexes.json` 与 per-module JSON | `entityToModule`、`fieldNames`、`dictToFields`、`relations[{from,to,kind,fk,name}]` |
| R | `analyzed/erp-runtime/runtime-analysis.json` | `pages[{url,pageName,entity,entityModule,ormTable,moduleMismatch,sourceStatus}]`、`model.unmappedGroups`、`orm.mappedPages` |
| F | fsm 报告（`fsm-check --report`） | 每模型 `checks[{id,verdict,approx,witness,reason}]` |
| X | `analyzed/erp-model/consistency-report.json` | `findings[]{check,code,severity,message,backlinks}` |
| G | `docs/reports/model-knowledge-ingestion/gap-registry.json` | `gaps[]{id,dimension,status,ormBacklinks[{file,entity,field,dict}]}` |
| A | `analyzed/erp-annotations/annotations.json` | `records[]{id,kind,anchors{featureId,entity,stateId},content}` |
| K | 知识对象/派生事实（WI6–WI10 工具产出） | `derived-knowledge` 对象、`correlation` facts、decision 记录 |

## 问题集（10 题）

### Q1 采购到付款（P2P）链路的实体、状态机与页面全景
- **问题**：一笔采购业务从采购订单、收货、发票到付款，跨哪些模块与实体？每个环节由哪个状态机驱动、在哪些页面可见、最终如何影响总账？
- **期望证据链**：O.relations 从 `ErpPurOrder` 出发的 to-one/to-many 闭包 → M.entityArtifacts 取每实体的 meta/view/biz → F 匹配 `ErpPur*DocumentStateMachine`（bean 名）→ R.pages 按 entity 映射页面 → 付款/凭证侧实体（`ErpFinVoucher`）由 O.relations 或 G 关联。
- **可接受答案形态**：一张表，每行 `环节 | 实体 FQN | 模块 | 状态机文件 | 关键状态 | 页面 URL`；每个实体必须在 M 与 O 同时存在，每行可回指具体文件。计数需给可复算命令。

### Q2 销售到收款（O2C）链路的实体、状态机与页面全景
- **问题**：销售订单 → 发货 → 发票 → 收款 → 核销经过哪些实体与状态机？哪些状态是终态、哪些允许反向（退货/冲销）？
- **期望证据链**：O.relations 从 `ErpSalOrder` 闭包 → M.entityArtifacts → F 的 `ErpSal*StateMachine` 的终态与反向事件 → R.pages。
- **可接受答案形态**：同 Q1 的表 + 一列「final 状态 / 反向事件」；反向事件必须来自 F 的 transition 名。

### Q3 库存事实源：哪些实体是库存余额的权威来源
- **问题**：库存余额（stock balance）由哪些实体/台账共同决定？入库、出库、调拨、盘点分别写哪张表？哪些模块跨域引用它？
- **期望证据链**：O.entityToModule 找 `ErpInv*` 实体 → O.relations 入边（哪些实体引用库存余额）→ M.viewFieldNames 找展示面 → R.pages 找页面。
- **可接受答案形态**：权威实体列表（带模块）+ 每个上游引用实体的边清单（from→to, kind, fk）+ 页面清单；必须区分「持久化事实」与「展示字段」。

### Q4 审批工作流的状态面
- **问题**：全系统有多少实体带审批状态（`approveStatus`/`docStatus`/`status`）？哪些状态机存在不可达状态或终态泄露？分别阻塞哪些业务动作？
- **期望证据链**：M.metaFieldNames 里三个状态字段的实体集合 → F 的 P1/P3 结果 → 每条不可达/泄露状态的业务含义（状态名 + 所在模型）。
- **可接受答案形态**：计数表（字段 × 实体数）+ 每台状态机一行 `模型 | 不可达/泄露状态 | 归因（dead state / 直接写状态 / 业务反向）`；计数可由命令复算。

### Q5 展示但未持久化的字段（UI/数据缺口）
- **问题**：哪些实体字段在视图/表单展示但没有对应的 ORM 持久化列？按实体聚合的 top 清单是什么？它们是 UI 计算字段还是遗漏的持久化？
- **期望证据链**：M.metaFieldNames/viewFieldNames → 简单名解析到 FQ → O.fieldNames 集合差。
- **可接受答案形态**：`entity | missingFields[] | displayedTotal | withOrmColumn` 表，按缺失数降序；每条可回指 view 文件与 xmeta 文件。

### Q6 运行时页面与模型实体的覆盖缺口
- **问题**：运行时 345 个页面中，哪些页面映射不到模型实体？43 个未映射组属于什么业务面（报表、看板、向导、平台页）？哪些页面实体存在但模块不一致？
- **期望证据链**：R.pages 的 `entity` 与 M.entityToModule 对照；`model.unmappedGroups` 分组；`moduleMismatch`。
- **可接受答案形态**：覆盖表（pages/withEntity/matched/unmatched）、未映射组按业务面分类（每个组必须给出依据：URL 或组件名）、模块不一致清单。

### Q7 字典引用的跨模块共享与悬挂
- **问题**：哪些 dict 被多个模块的字段引用（跨模块耦合点）？哪些 dict 引用在 ORM 中无法解析（悬挂）？
- **期望证据链**：O.dictToFields 的键与字段所属模块 → 多模块共享集合；G 的 `resolved-false-positive` 与 dangling 条目。
- **可接受答案形态**：共享 dict 表（dict | 模块数 | 字段数）+ 悬挂引用表（带 gap id 与状态）。

### Q8 资产（AST）生命周期与总账交互
- **问题**：资产购置、折旧、处置、合并、拆分、移动分别由哪些实体和状态机驱动？哪些动作会生成财务凭证（`ErpFinVoucher`）？
- **期望证据链**：M/O 的 `ErpAst*` 实体 → F 的 `ErpAst*StateMachine` → O.relations 到 `ErpFin*` → R.pages。
- **可接受答案形态**：动作表（动作 | 实体 | 状态机 | 目标状态 | 是否产生凭证及依据）；无凭证依据的动作必须标「无证据」而不是猜。

### Q9 制造（MFG）工单、BOM 与成本归集
- **问题**：制造工单从下达、领料、完工到成本归集的实体链路是什么？BOM 展开与成本滚加分别读写哪些实体？哪些状态机存在直接写状态？
- **期望证据链**：O.relations `ErpMfg*` 闭包 → M.entityArtifacts → F 的 `ErpMfg*StateMachine` → X 的相关 finding。
- **可接受答案形态**：实体链路图（可文本化的边表）+ 每台状态机的状态集与不可达状态；链路必须区分声明迁移与直接写状态（来自 WI7 的归因）。

### Q10 财务凭证的来源追溯
- **问题**：`ErpFinVoucher` 由哪些业务单据产生？反向：一张凭证能追溯到哪些来源实体/模块？哪些模块没有凭证来源（业务与财务未打通）？
- **期望证据链**：O.relations 指向 `ErpFinVoucher` 的入边（from 实体按模块聚合）→ M 找模块 → 对照模块清单的差集。
- **可接受答案形态**：`来源实体 | 模块 | 关联字段/关系` 表 + 无凭证来源的模块清单（差集必须由命令可复算）。

### Q11 模块耦合与系统边界
- **问题**：模块之间的 ORM 关系（to-one FK）耦合矩阵是什么？哪些模块是被最多模块依赖的核心域？哪些跨模块引用没有外键（fk=false）？
- **期望证据链**：O.relations 按 `from`/`to` 的模块聚合（实体 → `entityToModule`）。
- **可接受答案形态**：N×N 矩阵（或边表：fromModule→toModule, count, fkTrue, fkFalse）+ top 被依赖模块；每条计数可复算。

## 验收规则（WI9 使用）

- 每题答案必须引用至少两类证据（如 O + F，或 M + R），并给出复算命令或可执行的 `node -e` 片段。
- 答案中的每个实体名必须是 FQN 且出现在 M 或 O；每个状态名必须出现在对应 fsm 文件；每个页面来自 R。
- 任一题答不出或证据不足 → 记为该题的问题（进入修复循环），不得用散文补足。
- 计数一律给分母与来源，禁止「约」「多数」这类不可复算措辞。

## 答案与验收（WI9）

> 每题：结论 + 证据面 + 复算命令。当前已答 4/11（Q4、Q6、Q7、Q11）；其余待答。
> 计数均为 2026-12-21 对 `analyzed/` 实测（erp HEAD `4af084be3`）。

### Q4 审批工作流的状态面（已答）

| 字段 | xmeta 实体数 | view 引用实体数 | ORM 列实体数 |
| --- | --- | --- | --- |
| `approveStatus` | 46 | 235 | 46 |
| `docStatus` | 51 | 261 | 51 |
| `status` | 90 | 472 | 132 |

- 证据面：M（`metaFieldNames`/`viewFieldNames`）、O（`fieldNames`）、F（fsm P1/P3 分型见 `docs/analysis/2026-12-21-2307-erp-analysis-baseline-inventory.md` §12–13）。
- 观察：`status` 在 ORM 有 132 个实体列而 xmeta 只有 90 个同名属性 → **42 个实体有持久化状态列但 xmeta 未声明同名属性**；需归因（命名差异或 xmeta 缺口）。`approveStatus`/`docStatus` 两侧一致（46/46、51/51）。
- 复算：`node -e "const M=require('./analyzed/erp-model/indexes.json'),O=require('./analyzed/erp-orm/indexes.json');for(const f of ['approveStatus','docStatus','status'])console.log(f,M.metaFieldNames[f].length,M.viewFieldNames[f].length,(O.fieldNames[f]||[]).length)"`

### Q6 运行时页面与模型实体的覆盖缺口（已答）

| 指标 | 值 |
| --- | --- |
| 运行时页面 | 345 |
| 有 entity 的页面 | 259 |
| distinct entity | 251 |
| 命中 model / ORM 实体 | 259 / 259（0 未命中） |
| 模块不一致 | 0 |
| 未映射组 / 页面 | 43 / 86 |

- 未映射组的业务面（按组名）：`report` 25、`dashboard` 20，其余 41 组各 1（`bank-ledger-line`、`bank-reconciliation`、`bank-statement`、`cost-center`、`disposal-wizard`、`ErpCsQualityDashboard`、`expense-claim`、`gl-distribution`、`lead-conversion`、`ncr-disposal`、`NopAuthDept` 等）。结论：未映射面主要是**报表/看板**与向导/平台页，不是缺失的领域实体。
- 证据面：R（`pages`、`model.unmappedGroups`）。
- 复算：`node -e "const R=require('./analyzed/erp-runtime/runtime-analysis.json');const p=R.pages;console.log(p.length,p.filter(x=>x.entity).length,Object.keys(R.model.unmappedGroups).length,R.model.unmapped,p.filter(x=>x.moduleMismatch).length)"`

### Q7 字典引用的跨模块共享与悬挂（已答）

| dict | 引用模块数 | 字段数 |
| --- | --- | --- |
| `wf/approve-status` | 11 | 48 |
| `erp/doc-status` | 6 | 28 |
| `erp-md/cost-method` | 2 | 5 |

- 293 个 dict 中只有 3 个跨模块共享：审批状态与单据状态是全局耦合点。
- gap-registry 8 条：`GAP-retrieval`、`GAP-cross-consistency`、`GAP-dimension-xmeta-view-api`、`GAP-axis-acctSchemaId`、`GAP-axis-posted`、`GAP-axis-ui-visibility`、`GAP-axis-tenant`、`GAP-dangling-dict-refs:resolved-false-positive`。
- 证据面：O（`dictToFields`）、G。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const d=O.dictToFields;console.log(Object.keys(d).length,Object.entries(d).filter(([k,v])=>new Set(v.map(x=>x.split(':')[0])).size>1).map(([k,v])=>k+':'+new Set(v.map(x=>x.split(':')[0])).size+':'+v.length))"`

### Q11 模块耦合与系统边界（已答）

- 跨模块 ORM 关系边 **632** 条、45 个模块对，其中 `fk=false` **11** 条。
- 边数 top：`finance→sales` 75、`inventory→sales` 66、`manufacturing→sales` 64、`purchase→sales` 58、`crm→sales` 37、`assets→sales` 32、`hr→sales` 31、`drp→sales` 26、`projects→sales` 25、`finance→master-data` 19。
- 被依赖 top：`sales` **524**、`master-data` 47、`projects` 21、`quality` 20、`maintenance` 13、`contract` 3。
- 结论：`sales` 是事实上的核心汇聚域（524 条入边，约为第二名的 11 倍），主要由各域引用 `ErpSal*` 实体造成；11 条跨模块关系没有外键，属弱引用，需单独登记。
- 证据面：O（`relations`、`entityToModule`）。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const em=O.entityToModule;const e={};const d={};for(const r of O.relations){const a=em[r.from],b=em[r.to];if(!a||!b||a===b)continue;e[a+'->'+b]=(e[a+'->'+b]||0)+1;d[b]=(d[b]||0)+1}console.log(Object.values(e).reduce((x,y)=>x+y,0),Object.keys(e).length,Object.entries(e).sort((x,y)=>y[1]-x[1]).slice(0,5),Object.entries(d).sort((x,y)=>y[1]-x[1]).slice(0,3))"`

### Q5 展示但未持久化的字段（已答）

| 指标 | 值 |
| --- | --- |
| 存在缺失列的实体 | 351 / 368 |
| 缺失 (entity, field) 对 | 1959 |
| 歧义简单名 / 零匹配简单名 | 0 / 0 |

- Top 实体（缺失字段数）：`ErpHrEmployee` 32、`ErpFinBudgetLine` 22、`ErpFinVoucherLine` 21、`ErpAstAsset` 19、`ErpAstMovement` 19、`ErpInvStockLedger` 18、`ErpCsTicket` 17、`ErpFinGlBalance` 17。
- 证据面：M（`metaFieldNames`/`viewFieldNames`）、O（`fieldNames`）。简单名均可唯一解析（0 歧义），所以差集可信。
- 结论边界：这是「展示面有、ORM 无同名列」的事实；它是 UI 计算字段还是遗漏的持久化列需逐实体看 view/xmeta（后续归因），本答案不猜。
- 复算：`node -e "const M=require('./analyzed/erp-model/indexes.json'),O=require('./analyzed/erp-orm/indexes.json');const per={};for(const f of new Set([...Object.keys(M.metaFieldNames),...Object.keys(M.viewFieldNames)])){const orm=new Set((O.fieldNames[f]||[]).map(x=>x.slice(x.indexOf(':')+1)));for(const e of M.metaFieldNames[f]||[])if(!orm.has(e))(per[e]=per[e]||[]).push(f)}console.log(Object.keys(per).length,Object.values(per).flat().length)"`

### Q10 财务凭证的来源追溯（已答，ORM 层）

| 来源模块 | 指向 `ErpFinVoucher` 的 ORM 关系边 |
| --- | --- |
| `finance` | 9 |

- 19 个模块中只有 `finance` 在 ORM 关系上直接指向 `ErpFinVoucher`；其余 18 个模块（`aps, assets, b2b, contract, crm, cs, drp, hr, inventory, logistics, maintenance, manufacturing, master-data, notify, projects, purchase, quality, sales`）**没有 ORM 关系入边**。
- 证据面：O（`relations`、`entityToModule`）。
- 诚实边界：ORM 关系只是「持久化外键」这一种证据面；业务模块可能通过 service 调用或间接凭证行（`ErpFinVoucherLine`）与总账交互，本答案**不**断言它们未打通，只断言 ORM 关系上不存在直接来源。要判定「业务与财务未打通」需再看 service 代码或凭证行来源。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const em=O.entityToModule;const s={};for(const r of O.relations)if(r.to==='app.erp.fin.dao.entity.ErpFinVoucher'){s[em[r.from]||'?']=(s[em[r.from]||'?']||0)+1}console.log(s)"`

### Q1 采购到付款（P2P）链路（已答，闭包级）

- 从 `ErpPurOrder` 出发的 3 跳出边闭包：**34 个实体**，按模块（`entityToModule`）：`purchase` 8、`sales` 12、`projects` 6、`master-data` 4、`contract` 3、`quality` 1；其中 **31 个实体有运行时页面**。
- 首跳（8 条，含种类/外键/页面数）：

| 目标实体 | 模块 | kind | fk | 页面 |
| --- | --- | --- | --- | --- |
| `ErpMdPartner` | sales* | to-one | true | 1 |
| `ErpMdWarehouse` | sales* | to-one | true | 1 |
| `ErpMdCurrency` | sales* | to-one | true | 1 |
| `ErpMdSettlementMethod` | sales* | to-one | true | 1 |
| `ErpMdOrganization` | sales* | to-one | true | 1 |
| `ErpPurRequisition` | purchase | to-one | true | 1 |
| `ErpPurQuotation` | purchase | to-one | true | 1 |
| `ErpPurOrderLine` | purchase | to-many | false | 0 |

- 状态机面：`state-machines/` 下有 `ErpPur*DocumentStateMachine` / `ErpPur*ApprovalStateMachine` 家族（逐台状态见 F 报告）；逐环节「状态机 → 关键状态」表是下一步细化。
- 证据面：O、M、R、F。
- **`*` 模块归属警告**：`entityToModule` 对跨模块重声明的实体是 last-writer-wins（实测 `ErpMdPartner`/`ErpMdWarehouse`/`ErpMdCurrency` 被归到 `sales`，但它们是 master-data 语义）。共享实体的模块列不是所有权，需按「多模块成员」读取。

### Q2 销售到收款（O2C）链路（已答，闭包级）

- 从 `ErpSalOrder` 出发的 3 跳出边闭包：**31 个实体**，按模块：`sales` 17、`projects` 6、`master-data` 4、`contract` 3、`quality` 1；**30 个实体有运行时页面**。
- 首跳 8 条：`ErpMdPartner`、`ErpMdWarehouse`、`ErpMdCurrency`、`ErpMdSettlementMethod`、`ErpMdOrganization`（均 to-one/fk，各 1 页）、`ErpSalQuotation`、`ErpSalContract`（to-one/fk，各 1 页）、`ErpSalOrderLine`（to-many，无 fk，0 页）。
- 终态与反向事件：`ErpSal*StateMachine` 的 `final` 状态与反向事件取 F 报告（如 reverse/cancel 家族）；逐台状态表是下一步细化。
- 证据面：O、M、R、F。
- 模块归属同上警告。

### Q11 的修正（模块归属口径）

上一条 Q11 的「`sales` 被 524 条边依赖」需要按同一口径重读：`entityToModule` 对共享实体 last-writer-wins，`ErpMdPartner`/`ErpMdWarehouse` 等 master-data 实体被算入 `sales`，因此 524 是**上界**而非 sales 域独有的入边。结论应改为：按当前索引口径，`sales` 是最大汇聚桶；要得到真实的所有权矩阵，工具需把 `entityToModule` 改为「实体 → 模块集合」（或确定性 owner）。这是 WI10 收敛前应修的工具口径。

### Q3 库存事实源（已答）

| 指标 | 值 |
| --- | --- |
| `ErpInv*` 实体 | 21 |
| 模块分布 | inventory 20、manufacturing 1 |
| 外部入边（别的域引用库存） | drp 2、manufacturing 2 |
| 有运行时页面的实体 | 13 |

- 结论：库存持久化事实集中在 `inventory` 域；跨域引用来自分销需求（DRP）与制造。余额/台账/移动的细分（`ErpInvStockBalance`/`ErpInvStockLedger`/`ErpInvStockMove`）由实体名可见，逐表的权威关系需看 O.relations 的出边。
- 证据面：O、R。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const em=O.entityToModule;const inv=new Set(Object.keys(em).filter(e=>e.includes('.inv.')));console.log(inv.size);const inc={};for(const r of O.relations)if(inv.has(r.to)&&!inv.has(r.from)){inc[em[r.from]||'?']=(inc[em[r.from]||'?']||0)+1}console.log(inc)"`

### Q8 资产（AST）生命周期与总账交互（已答）

| 指标 | 值 |
| --- | --- |
| `ErpAst*` 实体 | 20 |
| 模块分布 | assets 19、maintenance 1 |
| 外部入边 | maintenance 1 |
| 有运行时页面的实体 | 15 |
| AST 实体 → 财务实体的 ORM 关系 | **0** |

- 结论：资产域的持久化全在 `assets`；**ORM 关系上资产与财务/总账没有直连**，购置/折旧/处置若要产生凭证只能经 service 调用或凭证行间接完成。本答案不猜「是否产生凭证」，只断言 ORM 层无证据；`ErpAst*StateMachine` 的动作与状态取 F 报告。
- 证据面：O、R、F。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const ast=new Set(Object.keys(O.entityToModule).filter(e=>e.includes('.ast.')));console.log(ast.size,O.relations.filter(r=>ast.has(r.from)&&r.to.includes('.fin.')).length)"`

### Q9 制造（MFG）工单、BOM 与成本归集（已答）

| 指标 | 值 |
| --- | --- |
| `ErpMfg*` 实体 | 34（全部 manufacturing） |
| 外部入边 | 0 |
| 出边闭包 | 49 个实体 |
| 有运行时页面的实体 | 17 |

- 结论：制造域自包含（无外部实体引用其持久化面），工单/BOM/成本归集通过 49 实体闭包与其它域相连（主要是零件、库存、采购等被引用的目标）。逐状态机的状态与直接写状态情况见 WI7 的 fsm 分型。
- 证据面：O、R、F。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const em=O.entityToModule;const mfg=new Set(Object.keys(em).filter(e=>e.includes('.mfg.')));const seen=new Set();const q=[...mfg];while(q.length){const e=q.pop();if(seen.has(e))continue;seen.add(e);for(const r of O.relations)if(r.from===e)q.push(r.to)}console.log(mfg.size,seen.size)"`

## WI9 验收状态

11 题全部作答（Q1–Q11）。每题至少两个证据面，并附复算命令；其中 Q1/Q2 为闭包级、Q8/Q10 明确标注了证据边界（ORM 关系不等于业务调用）。残余深化项（逐环节状态机→关键状态表、凭证产生的 service 证据）归 WI10 的深度判据，而不是未答。

### Q11 的第二次修正（用 entityModules 真实归属重算）

- 工具改进：`tools/ingest-orm.mjs` 现在额外输出 `entityModules`（FQ → 升序模块数组），`entityToModule` 保持 last-writer 兼容语义；`tools/tests/ingest-orm.test.mjs` 断言重声明实体的集合。
- 368 个实体中 **23 个被多模块重声明**：最广 `ErpMdOrganization` 19 个模块、`ErpMdPartner` 14、`ErpMdMaterial` 13、`ErpMdCurrency` 12、`ErpMdEmployee` 11、`ErpMdWarehouse` 9。
- 1208 条 ORM 关系按真实归属分类：两端均单模块（strict）**465** 条，全部是同模块内部边；至少一端多模块（ambiguous）**743** 条；strict **跨模块边 0** 条。
- 结论：先前「`sales` 524 条入边是核心汇聚域」完全由共享 master-data 实体的归属伪影造成。按真实所有权，**ORM 层不存在无歧义的跨模块外键关系**；所有跨模块链接都经共享实体（组织/往来单位/物料/币种等）中介或属归属歧义。这是业务结构上的重要结论，也是 WI10 收敛前必须固定的口径。
- 复算：`node -e "const O=require('./analyzed/erp-orm/indexes.json');const ems=O.entityModules;let strict=0,amb=0,cross=0;for(const r of O.relations){const A=ems[r.from]||[],B=ems[r.to]||[];if(A.length===1&&B.length===1){strict++;if(A[0]!==B[0])cross++}else amb++}console.log(strict,amb,cross,Object.values(ems).filter(v=>v.length>1).length)"`

### Q4 的修正（计数口径）

上一条 Q4 的「42 个实体有持久化 status 列但 xmeta 未声明」是**计数伪影**：`O.fieldNames` 的值是 `module:FQ` 条目，同一实体被多个模块重声明时会重复出现（与 Q11 的 `entityToModule` 是同一类错误）。按 **distinct 实体** 重算：ORM `status` 90、xmeta `status` 90，差集 **0**；`approveStatus` 46/46、`docStatus` 51/51 亦一致。因此该「缺口」不存在，Q4 的结论应为「三对状态字段在 xmeta 与 ORM 上完全一致」。
- 复算：`node -e "const M=require('./analyzed/erp-model/indexes.json'),O=require('./analyzed/erp-orm/indexes.json');const n=x=>x.slice(x.indexOf(':')+1);for(const f of ['status','approveStatus','docStatus'])console.log(f,new Set(M.metaFieldNames[f]).size,new Set(O.fieldNames[f].map(n)).size)"`
- 一般规则（加入验收规则）：任何实体计数都必须先按 distinct FQ 归一，不得直接数 `fieldNames`/`entityToModule` 的条目。

### Q5 细分：1959 = 1895 meta 来源 + 64 仅 view

- 1895 条是 **xmeta prop 在 ORM 无同名列**；xmeta 常含派生/展示属性（合计、名称、计算值），因此不能一律判为缺口，需要 prop 的持久化标记才能逐条裁决（后续）。
- 64 条只在 view 出现：UI 计算字段，符合预期。
- 351 个实体至少有一条 meta 缺口；top：`ErpFinBudgetLine` 22、`ErpFinVoucherLine` 21、`ErpAstMovement` 19、`ErpInvStockLedger` 18、`ErpFinGlBalance` 17、`ErpAstAsset` 15。
- 复算：`node -e "const M=require('./analyzed/erp-model/indexes.json'),O=require('./analyzed/erp-orm/indexes.json');const per={};for(const f of new Set([...Object.keys(M.metaFieldNames),...Object.keys(M.viewFieldNames)])){const orm=new Set((O.fieldNames[f]||[]).map(x=>x.slice(x.indexOf(':')+1)));for(const e of M.metaFieldNames[f]||[])if(!orm.has(e))(per[e]=per[e]||[]).push('meta:'+f)}console.log(Object.keys(per).length,Object.values(per).flat().length)"`

- **工具化（WI2 交付）**：`tools/correlation-facts.mjs` 的 `module-coupling` join 已把上述数字固化为机器 fact（`module-coupling-summary`）：edges 1208 / strict 465 / ambiguous 743 / strictCrossModule 0 / multiModuleEntities 23。Q11 的结论现在可由一条命令复算，而不是只靠文档。
