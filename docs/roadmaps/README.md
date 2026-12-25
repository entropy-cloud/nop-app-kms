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

When adding a roadmap, create `docs/plans/<slug>/` in the same change and add the row here.
