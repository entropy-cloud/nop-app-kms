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
