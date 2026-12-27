# Roadmaps

## Purpose

A roadmap is a milestone index and a work-item status surface — the planning layer between owner docs and plans. Format and rules: `docs/age-guides/roadmap-authoring.md`.

- a work item is done iff its checkbox is `[x]` (closure audit passed)
- current work-in-progress is read from active plans under `docs/plans/<roadmap-slug>/`, never from a field here
- candidate work that is not yet roadmap-worthy lives as an unchecked work item or a discussion note — this directory is not a parking lot

## Current Roadmaps

| Roadmap | Scope |
| --- | --- |
| `onboarding-roadmap.md` | first-session orientation work items |
| `kms-improvement-roadmap.md` | multi-subdomain registry and scoped indexes, front-door routing and visibility, evidence/claims, telemetry/cost per subdomain, cross-references |
| `wiki-generation-roadmap.md` | machine-generated wiki pages from PDF corpora and pinned repositories: artifact contract, evidence adapters, compile pipeline, gate, publication, canonical surface |
| `wiki-ai-generation-roadmap.md` | AI half of wiki generation: prompt-driven LLM narrative provider and the operational agent skill that drives the CLI pipeline |
| `wiki-skill-parity-roadmap.md` | make the nop-wiki skill measurably surpass openwiki: review loop, durable queue, stable claims, resilience, benchmark |
| `credit-card-core-roadmap.md` | build a complete credit-card core on the Nop platform from the card-network standards corpus: evidence base, domain model, authorization, clearing/settlement, ledger, disputes, security/keys, certification, operations, platform engineering |
| `analysis-generalization-roadmap.md` | generalize and harden the analysis evidence chain: distinct-id counting guard, multi-module ownership in joins, cross-project state-machine model completeness, reusable deep-question benchmark with replay harness, decision registry and convergence tooling, second-project pilot |
| `nop-platform-knowledge-governance-roadmap.md` | evolve KMS into the nop-platform knowledge-governance layer: unified knowledge object model, producer adapters, lifecycle governance, nop resource indexing, terminology pack, traceability anchors → navigation → reports, console/MCP surfaces, Java migration contract, storage seam, unified graph |
| `pdf-pipeline-service-roadmap.md` | expose the PDF ingest pipeline as a LAN REST service: durable asynchronous job queue, upload/wait/download-ZIP flow, full queue management, agent discovery, operations, batch/events/callbacks and KMS publication |
| `multi-format-document-pipeline-roadmap.md` | extend the document service beyond PDF: OOXML conversion with asset extraction, legacy/ODF JS parsers, deterministic splitting and service intake, image triage with Mermaid/ASCII/HTML expression, optional intelligence profile, hardening and final acceptance |
| `erp-customization-qa-roadmap.md` | 让工具 + AI 能回答任何 nop-app-erp 定制性问题：定制面普查（config/delta/beans/action）、知识面摄入补齐（delta-override 图、config ingest）、定制点决策知识库与问答基准、跨模型数学校验（DAG/BOM/模板平衡/invariants）、定制问答 agent 技能；配套交付 erp-impl-guide / erp-dev-guide 目录 |
| `erp-guide-authoring-roadmap.md` | 把 erp-dev-guide / erp-impl-guide 的拟制方法沉淀为两个可复用提示词（配 customization-qa/registry 工具取证），并用工具链对两个已交付 guide 做逐条证据化复核与增补收敛 |
| `requirements-traceability-roadmap.md` | 落地 KMS 需求追溯设计增量 T1–T8：需求逻辑键与版本解析、链腿证据保留、资源路径锚点语义、测试结果归一化、验收声明、人类确认、derived-knowledge 引用连接、需求依赖与影响分析 |
| `erp-practice-absorption-roadmap.md` | 吸收 nop-app-erp 实测有效的需求/测试追溯实践到 KMS（机器可读需求登记表源、覆盖三向对账、TC 标注惯例），端到端实测验证后反向应用到 nop-app-erp——132 条特性在新契约下获得真实 implemented/verified 覆盖真相 |
| `audit-remediation-roadmap.md` | 关闭 2026-12-25 设计与实现深度审核发现：WI1 恢复测试/规范基线/文档门禁可信度，WI2 修复 egress 策略边界、计时器泄漏与发布并发竞态 |
| `kms-async-safety-roadmap.md` | vHarness 启发的 KMS 运行期加固：统一效应授权关口与一次性凭证、世代/取消墓碑与清理排空、验证物摘要绑定与诚实标注、控制面静态检查与故障注入 |
| `erp-analysis-convergence-roadmap.md` | 以 nop-app-kms 工具分析 nop-app-erp 并迭代工具链、把真实缺陷修在上游、支撑深度业务问答的收敛循环 |
| `knowledge-surface-roadmap.md` | 派生知识的分类、呈现与消费口径（measurement / judgment / derived knowledge），设计权威 `docs/design/knowledge-surface-epistemics.md` |
| `model-knowledge-ingestion-roadmap.md` | 结构化模型工件（ORM / xmeta / view / API / config / assembly）摄取为可检索、可校验的 `model-package-v1` 知识包 |
| `nop-dsl-proof-check-roadmap.md` | Nop DSL 声明式证明校验早期草案（fsm/task/wf xdef 检查器），已由 `nop-platform-proof-completion-roadmap.md` 取代，待人工归档 |
| `nop-platform-proof-completion-roadmap.md` | nop 声明式 DSL 证明校验工具链 v2：语义模型、普查、求值器、task/wf 检查器与 Bean 守卫对账，设计权威 `docs/design/fsm-proof-toolchain.md` |
| `erp-change-impact-roadmap.md` | 关闭 2026-12-26 ERP 变更影响能力审计（E-1…E-14）：代码图判定口径修正与反向遍历工具、registry 来源漂移修复、配置面修补；需裁决/跨仓项（字符串绑定边、统一工件图、resource-deps、召回基准、查询服务接线等）单列待裁 |
| `service-discovery-roadmap.md` | 统一服务自描述/发现约定：pdf-pipeline capabilities/OpenAPI 补逐端点 usage+example，knowledge-query 单一操作目录 + capabilities/OpenAPI 端点并废弃自研 `/api`，nop-entropy Java 侧服务端 capabilities/openapi/banner + xbiz·注解元数据汇聚 + 确定性排序门；约定权威 `docs/architecture/service-discovery-convention.md` |
| `analysis-capability-supremacy-roadmap.md` | 把 KMS 推进为完整分析判定平台：封闭分母与覆盖门、类型化语义模型与多引擎判定、证书化字段否定与字段级影响、运行时语义差分与量守恒、派生家族与 git 真值召回基准、AI 草稿防伪造与全能力服务投影 |
| `dsl-semantic-analysis-roadmap.md` | 在真实 Nop DSL（flux/page.yaml/view.xml/xbiz/orm.xml/xmeta/fsm/dict/delta/i18n）之上做跨层一致性与业务消费判定：DSL→semantic-core 投影接缝、DB↔页面↔业务 CRUD/非 CRUD 分类、flux 控件语义、状态/权限四向、平台侧源码类型裁决与全量分母收敛 |

When adding a roadmap, create `docs/plans/<slug>/` in the same change and add the row here.
