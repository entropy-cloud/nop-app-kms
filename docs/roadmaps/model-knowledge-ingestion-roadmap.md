# Roadmap：结构化模型知识摄取（ORM / xmeta / view / API）

> **Status**: done（6/6 work items 交付：M-K1..K5 由 main 侧实现承载，M-K6 由适配移植 b24ba719 承载；收敛裁决见 `docs/analysis/2026-12-20-model-knowledge-ingestion-convergence.md`）
> **背景**：nop-app-erp `docs/roadmaps/feature-traceability-model-governance-roadmap.md` WI-F5/WI-F6 的 KMS 侧承接。
> 本仓现有 ingest-pipeline 面向文档（书籍手册）；本 roadmap 将摄取面扩展到 **Nop 结构化模型工件**。
> **归属**：本 roadmap 是 `nop-platform-knowledge-governance-roadmap.md` M2（nop 平台专门化）下聚焦**结构化模型工件**（ORM/xmeta/view/API）的细化，知识对象模型与生命周期治理沿用 umbrella 的 M1 产物，不重复建面。

## 设计原则

- **ORM 是数据模型唯一事实源**：KMS 不抄录模型，而是把 ORM 规范化为可查询/可校验的知识包，任何结论可回链 ORM 具体位置。
- **同构字段清单**：orm/xmeta/view.xml/xbiz(API) 全部规范化为同构 JSON（字段+类型+约束），交叉一致性分析（view⊆meta⊆orm、API⊆meta、dict 引用存在性等）按"源对+映射规则"可插拔扩展（分析器编号 MC-NN）。
- **工具可分析 + AI 注解**：结构正确性归工具（校验器），语义内容归 AI 注解（带 ID 锚定、可回链）——两通道在本仓 knowledge-query 检索面汇合。

## Work Items

- [x] M-K1 ORM 摄取器：orm.xml → 实体/字段/关系/字典绑定规范化 JSON（复用 ingest-pipeline 框架）
- [x] M-K2 ORM 完备性审计：实体清单全量、字段类型/默认值/字典、I*Biz 关联、acctSchemaId/posted 等业务轴——缺口登记
- [x] M-K3 xmeta/view.xml/xbiz 摄取器（同构字段清单）
- [x] M-K4 交叉一致性分析器家族（MC-01 view⊆meta、MC-02 meta⊆orm、MC-03 API⊆meta、MC-04 dict 引用、…可插拔）
- [x] M-K5 AI 注解摄取通道：带 ID 锚定的 AI 注记进 knowledge-query，回链校验（2026-12-20，plan `docs/plans/model-knowledge-ingestion/2026-12-20-2200-1-mk5-annotation-channel-plan.md`；注记包 `analyzed/erp-annotations/` pipeline model-package-v1，knowledge-query 双 walker 检索验收在案；GAP-model-package-retrieval 拆分为 resolved-for-annotations + 残余 GAP-model-package-retrieval-orm）（补记 2026-12-20 mk5b：erp-orm/erp-model 包补 model-package-v1 manifest，残余 GAP-model-package-retrieval-orm 与 GAP-retrieval 关闭，packages walked=3 验收在案，plan `docs/plans/model-knowledge-ingestion/2026-12-20-2300-1-mk5b-model-package-manifests-plan.md`）（补记 2026-12-21 mk5c：MC-01/MC-05 严重度策略校准 + x:prototype 解析，label-mismatch 跨语言缺陷修复、custom/audit 豁免、severity 单源化，plan `docs/plans/model-knowledge-ingestion/2026-12-21-1-mk5c-mc-policy-adjust-plan.md`）（补记 2026-12-21 mk5d：ingest-orm dict 解析接入 VFS 清单（app + 平台双通道），GAP-dangling-dict-refs 裁定 resolved-false-positive 归零，plan `docs/plans/model-knowledge-ingestion/2026-12-21-2-mk5d-dict-vfs-inventory-plan.md`）
- [x] M-K6 与 nop-app-erp check 工具链的接口对齐（check-state-machine-proofs / check-model-consistency 输出进 KMS）

## 验收

- `analyzed/erp-orm/` 知识包 + 完备性报告
- 分析器家族 ≥4 个、self-test 全过
- knowledge-query 可按实体/字段/特性 ID 检索
