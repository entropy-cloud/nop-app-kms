---
audit-rounds: 0
---

# Requirements Traceability Roadmap

Purpose: 落地 `docs/design/requirements-traceability-design.md` 定义的 KMS 需求追溯增量契约 T1–T8：需求逻辑键与版本身份、测试结果归一化、人类确认、需求依赖与影响分析、报告条目引用连接、验收声明、链腿证据保留与资源路径锚点语义。已交付基线（traceabilityChain/symbolTrace/查询面/报告与门禁）不在本 roadmap 范围内。

Source docs:

- `docs/design/requirements-traceability-design.md`（唯一增量契约权威；每个 WI 交付时须同变更更新其列出的 owner 文档）
- `docs/design/nop-platform-knowledge-governance-design.md` / `docs/architecture/knowledge-query.md`（对象模型与查询面 owner）
- `docs/architecture/api-response-conventions.md`（错误码与线协议登记）

## Work Item Status

### M1 — 需求身份与解析基础

- [x] WI1 需求逻辑键与版本解析（T1）：`logicalKey` 元数据与不可变写入、sidecar 声明、`supersedes` 版本解析、`requirementKey` 查询（`/v1/traceability/requirement` + 派生 MCP schema）、gaps/报告按 key 行集与冲突报告（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: none)
- [ ] WI2 链腿证据保留（T7）：`TraceabilityChainLeg.evidenceRefs[]`，所有方向同逻辑链腿合并并保留全部不同证据，`evidence` 兼容旧消费者（Owner: `docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: none)
- [ ] WI3 资源路径锚点语义（T8）：`ResourcePathResolver` 注入 seam，`vfs:` 锚点/链接 ref 与 `symbolTrace` 统一按 scheme 解析，`SymbolTraceResponse` 加法字段（anchorKind/anchorStatus/reason/gaps），解析器缺失时显式 `unresolved`（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: none)

### M2 — 验证与人类确认

- [ ] WI4 测试结果归一化（T2）：`test-result-v1` 对象经既有 `captureTestResults` 入口生成、blob 原始证据、`verification` 查询字段、`verifies` 来源一致性修复（仅 test-result 计入）、legacy 行映射（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: none)
- [ ] WI5 需求验收声明（T6）：`acceptanceRefs` 元数据与 `requirement-acceptance-v1` sidecar、一次性附加规则、非法 sidecar 跳过与 skipped 报告（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: none)
- [ ] WI6 人类确认（T3）：`confirmation-v1` 决策对象、受限摄入 CLI `ingest-confirmations`（唯一新增 CLI）、`confirmation`/`reviewState` 查询字段、scope/冲突/待复核推导、信任边界如实声明（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: WI1, WI5)

### M3 — 影响分析与引用连接

- [ ] WI7 derived-knowledge 精确引用连接（T5）：精确引用记号 → links/anchors 派生、`unresolvedRefs` 独立存储与查询字段（Owner: `docs/design/model-check-ingestion.md`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/api-response-conventions.md`; deps: WI1)
- [ ] WI8 需求依赖与影响分析（T4）：`depends-on` 链接类型与写入校验、`KnowledgeQueryApi__impactAnalysis` + `/v1/traceability/impact` + 派生 MCP `impact_analysis`、遍历/环/回归测试/警示契约（Owner: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`; deps: WI3, WI4)

## Framework / Platform Reuse

- 内容寻址 `ko_` 对象库、`TypedLink`/`Anchor`、`addLink`/`addAnchor` 附加路径与生命周期治理：既有 `knowledge-objects.ts`（WI1/WI3/WI4/WI6/WI8 直接扩展，不新建存储）。
- `/v1` 适配器模式与 `buildOpenApiDocument`/`traceabilityToolSchemas()` 的 MCP schema 单一来源派生：新查询路径（WI1/WI8）复用，不手写平行 schema。
- 既有 `NopCodeResolver` 注入 seam：WI3 的 `ResourcePathResolver` 沿用同一 seam 形状。
- 既有 `ingest-lifecycle` 批处理 envelope（含 `skipped` 报告）：WI1/WI5 的 sidecar 校验失败走既有通道。
- 既有 blob 存储与 `evidence.ts` 证据解析：WI4 `rawEvidence`、WI6 `attestation`/`evidence` 校验复用。
- 既有决策记录摄入（`record-decision.ts`）作为 WI6 确认对象的类型/编码参照，但确认写路径独立校验。

## Current Baseline

`traceabilityChain`/`symbolTraceData`/`traceabilityGaps` 及其 `/v1` + MCP 查询面已交付；`requirement`/`plan`/`test-result`/`decision`/`derived-knowledge` 等对象类型与生产者适配器已交付；`knowledge-report-v1` 信封与门禁已交付。主要缺口即设计 §1.4 增量表：无跨版本需求身份（T1）、无 outcome 元数据（T2）、无专用确认契约（T3）、无依赖/影响分析（T4）、derived-knowledge 无引用连接（T5）、无验收声明分母（T6）、入向链腿证据被合并丢失（T7）、`vfs:` 锚点被静默跳过或冒充已解析（T8）。

## Dependency Graph

```mermaid
graph TD
  WI1[T1 逻辑键与版本] --> WI6[T3 人类确认]
  WI1 --> WI7[T5 引用连接]
  WI5[T6 验收声明] --> WI6
  WI3[T8 资源路径锚点] --> WI8[T4 影响分析]
  WI4[T2 测试归一化] --> WI8
  WI2[T7 证据保留]
```

WI2/WI3/WI4/WI5 无相互依赖，可并行；M3 依赖 M1/M2 相应项。

## Cross-Cutting

- **owner 文档同变更更新**：每个 WI 的验收必须包含设计 §1.4 增量表列出的 owner 文档更新与 `npm run check:docs` 通过。
- **单一 schema 来源**：所有新增/扩展查询响应与 MCP schema 从 OpenAPI 派生；错误码与 `errors.*` 字段在 `api-response-conventions.md` 登记。
- **诚实信封**：缺口、未解析、冲突、退化一律显式报告；缺口封闭集不变；不新增第二存储、索引、台账或查询 CLI（T3 受限写 CLI 为唯一例外）。
- **权限边界**：任何 WI 不得给 AI 查询面增加确认写入口；`coverage.verified` 永不解释为测试通过。
- **回归防护**：每个 WI 的 plan 必须覆盖既有基线行为（锚点解析、门禁、幂等摄入）的回归测试。

## Deep Audit Record
