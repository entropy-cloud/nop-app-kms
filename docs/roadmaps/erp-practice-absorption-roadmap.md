---
audit-rounds: 0
---

# ERP 实践吸收 → KMS 完善 → 反向应用 nop-app-erp 路线图

Purpose: 把 nop-app-erp（nop 平台最佳实践示例项目）中**实测有效**的需求/测试追溯实践吸收进 KMS（机器可读需求登记表 SSOT、覆盖三向对账、TC 标注惯例），完善 KMS 后**反向应用**到 nop-app-erp——让 ERP 的 132 条特性在新追溯契约下获得真实（非自证）的 implemented/verified 覆盖真相。核心纪律：**每个"有效"结论必须以真实仓库、真实测试运行、真实 KMS store 查询为证据；fixture-only 的证据不构成"实测有效"**。nop-app-erp 是最佳实践演示项目：迁移按最佳实践一步到位，**不做历史兼容层、不做双轨过渡面**（旧口径对账只作为核对证据，不作为保留面）。

Source docs:

- `docs/design/requirements-traceability-design.md`（KMS 追溯契约权威，T1–T8 已全部交付）
- `docs/architecture/knowledge-query.md` / `docs/design/nop-platform-knowledge-governance-design.md`（查询面与对象模型 owner）
- nop-app-erp：`docs/requirements/features/*.features.yaml`（feature-registry/v1，`node tools/check-feature-registry.mjs` 校验）、`tools/check-feature-coverage.mjs`（三向对账：登记表 ↔ 实现 featId ↔ 测试标注）、`docs/architecture/feature-coverage.md`（对账 spec）、`docs/design/test-case-authoring-guide.md` + `docs/testing/cases/*.test-cases.md`（TC 机器身份与人读文档惯例）、`docs/roadmaps/feature-traceability-followup-roadmap.md`（done：feature-coverage none=0 的旧口径结论与残余登记）

## Work Item Status

### M1 — KMS 吸收 ERP 有效实践

- [ ] WI1 requirement-registry 机器可读需求源适配器：吸收 ERP feature-registry/v1 模式——新增 KMS producers 入口读取结构化需求登记表（YAML：`id: <MODULE>-<KIND>-<NNN>`、`title`、`status`、`owner-doc`、`acceptance` 一句话），生成 `requirement` 对象：`logicalKey = "<authority>:<id>"`、`acceptanceRefs` 由 `acceptance` 字段自动派生（`verification: automated`）、语法/校验沿用 T1/T6 既有封闭规则；登记表校验器先于摄入（吸收 ERP「SSOT 先过校验器」惯例）。不删除既有 markdown+sidecar 路径（两者是并列来源）。实测门槛：用 ERP 真实 `aps.features.yaml` 原样文件作为输入跑通摄入（不是自造 fixture）。Owner: `tools/knowledge-query/src/producers.ts`、`docs/design/nop-platform-knowledge-governance-design.md`; deps: none
- [ ] WI2 覆盖三向对账查询：吸收 ERP `check-feature-coverage.mjs` 的三向对账思想——KMS 侧基于知识对象链（`implements`/`verifies` + T2 `verification`）实现 per-logicalKey 覆盖对账输出：每条需求 `{ implemented, verified, outcomes, gaps }`，以查询面/治理报告承载（复用 T1 keyed 行集与 T8 解析结果，不新建第二状态面或台账）。实测门槛：对 WI4 摄入的真实数据跑出对账结果，并与手工核对一致。Owner: `tools/knowledge-query/src/traceability.ts`、`docs/architecture/knowledge-query.md`; deps: WI1
- [ ] WI3 测试结果→需求关联惯例落地：吸收 ERP「TC 机器身份 + featId 锚点标注」惯例——确立 `test-result-v1.acs[]` 直接承载登记表特性 id 的规范（已由 T6/T2 封闭字段天然支持，落成文档化的编写指南与人读用例文档惯例），并覆盖 ERP 风格 runner（vitest/自声明 outcome 封闭集）到 `test-result-v1` 的产出说明；原始输出字节必须可经 `rawEvidence` blobRef 回放。实测门槛：从一次真实 runner 输出文件产出合法 `test-result-v1` 对象且 blob 回放一致。Owner: `tools/knowledge-query/src/producers.ts`、`docs/architecture/knowledge-query.md`; deps: none

### M2 — KMS 真实数据端到端实测（"有效"的证明层）

- [ ] WI4 registry→KMS 端到端实测：以 WI1 适配器摄入 ERP 真实 `aps.features.yaml`（真实文件、真实 store）：对象生成、`requirementKey` 查询（T1）、`versionState`、gaps keyed 行集全链路跑通；幂等重摄入与 sidecar/registry 冲突路径实测。Proof 必须包含真实 store 的查询输出留证。Owner: `docs/plans/erp-practice-absorption/`; deps: WI1
- [ ] WI5 真实测试→verification 实测（含反例）：跑一次真实测试套件产出 `test-result-v1`（经 WI3 惯例），KMS `verification.outcomes` 反映真实 passed/failed；**必须包含至少一次真实 fail→修复→重跑**的往返，证明 outcome/`coverage.verified` 跟随真实结果变化而非恒 passed（排除自证）。Owner: `docs/plans/erp-practice-absorption/`; deps: WI3
- [ ] WI6 新旧口径双向核对：对同一特性集合，KMS 覆盖对账（WI2）结果 vs ERP 既有 `check-feature-coverage.mjs` / `feature-coverage.json` 结论逐条核对；口径差异（如测试标注 vs verifies 链接）显式登记，不静默择一。实测门槛：核对差异表在案，且每条差异有裁定（吸收/登记/拒绝）。Owner: `docs/plans/erp-practice-absorption/`; deps: WI2, WI4, WI5

### M3 — 反向应用到 nop-app-erp

- [ ] WI7 ERP 特性登记表接入新契约：ERP 全部 20 个 `*.features.yaml` 经 WI1 适配器摄入 KMS（132 条特性 → `logicalKey = "erp:<FEATURE_ID>"`、`acceptanceRefs` 派生）；ERP 侧按最佳实践把 registry 校验（`check-feature-registry.mjs`）与 KMS 摄入接到同一 SSOT；accepted 生命周期经治理工具设置。实测门槛：KMS 中 requirement 对象数与 registry 特性数一致（±deprecated 裁定），`requirementKey` 逐条可查询。Owner: nop-app-erp `docs/requirements/features/`、`tools/knowledge-query/src/producers.ts`; deps: WI4
- [ ] WI8 ERP 真实测试面接入与覆盖真相：选代表性模块（≥3 个，含 fin/sal/pur 之外的至少 1 个），跑 ERP 真实 e2e/单测，产出 `test-result-v1` + `verifies` 链接，得到这些模块特性的真实 `traceabilityGaps` 覆盖真相（implemented/verified/outcomes/gaps 逐条）；旧 `feature-coverage.json` 的 none=0 口径由新对账结论替代，未验证特性**显式登记为缺口，不粉饰、不降低口径求绿**。实测门槛：真实 ERP 测试运行日志 + KMS gaps 输出在案，两者互相印证。Owner: nop-app-erp `tests/`、`tools/knowledge-query/src/governance-report.ts`; deps: WI6, WI7

## Framework / Platform Reuse

- T1–T8 已交付契约全程复用：T1 `logicalKey`/版本解析器/`requirementKey` 查询、T2 `test-result-v1`/`verification`、T6 `acceptanceRefs`、T7 `evidenceRefs[]`、T8 锚点解析 seam、治理报告 keyed 行集。本路线图**不改 T1–T8 契约**，只新增需求来源形态（WI1）与对账投影（WI2）。
- 吸收而非重写：ERP 的「SSOT 先过校验器」（`check-feature-registry.mjs` 模式）、「三向对账」（`check-feature-coverage.mjs` 模式）、「TC 机器身份 + 人读用例文档」惯例按模式吸收，工具实现各自落在所属仓库。
- 摄入复用既有 `ingest-lifecycle` 批处理 envelope（含 skipped）；blob 证据复用既有 blob 存储；MCP schema 继续从 OpenAPI 单一来源派生。

## Current Baseline

- KMS（2026-12-25）：T1–T8 已全部交付（`requirements-traceability-roadmap.md` 8/8，HEAD `30deebc`）；需求源现状为 markdown + sidecar，**无结构化登记表源**；`test-result-v1` outcome 判定接受 node:test JSON/TAP 与封闭集自声明 outcome；KMS analyzed/ 语料含 erp-* 摄入物，但无 ERP 需求对象。
- nop-app-erp（2026-12-25 实测）：`feature-registry/v1` 20 文件 132 特性、校验器 OK；`check-feature-coverage.mjs` 三向对账既有、`feature-coverage.json` none=0（旧口径）；`tests/e2e/business-actions/*.spec.ts` + `docs/testing/cases/*.test-cases.md`（TC 人读文档，明确不覆盖全部 TC）；feature-registry 本身无 test 关联字段；全仓无 `.requirement.json`/`.acceptance.json`/`logicalKey`——新契约下 ERP 需求**未摄入、未测量**。

## Dependency Graph

```mermaid
graph TD
  WI1[registry 适配器] --> WI4[端到端实测]
  WI3[测试关联惯例] --> WI5[verification 实测]
  WI1 --> WI2[覆盖对账]
  WI2 --> WI6[新旧口径核对]
  WI4 --> WI6
  WI5 --> WI6
  WI4 --> WI7[ERP 全量接入]
  WI6 --> WI8[ERP 覆盖真相]
  WI7 --> WI8
```

WI1 与 WI3 无相互依赖，可并行；M2 依赖 M1 相应项；M3 依赖 M2 的实测结论。

## Cross-Cutting

- **实测优先**：凡声称"吸收的实践有效"，证据必须是真实仓库文件 + 真实测试运行 + 真实 store 查询；fixture-only 证明对 M2/M3 无效。fail→修复→重跑的反例验证（WI5）是"verification 不是恒 passed"的必要证明。
- **最佳实践单轨**：nop-app-erp 无历史兼容负担——反向应用直接落到最佳实践形态；ERP 旧口径（feature-coverage none=0）只作为 WI6 核对证据，核对完成后由新对账结论替代，不保留双报告面。
- **诚实信封**：未验证特性显式进 gaps；新旧口径差异逐条裁定登记；缺口封闭集与 T1–T8 语义不变。
- **owner 文档同变更**：每个 WI 验收含对应 owner 文档更新与 `npm run check:docs` 通过；跨仓改动（nop-app-erp）在该仓按其纪律提交。
- **单一 schema 来源**：新增查询响应与 MCP schema 从 OpenAPI 派生；错误码随实现登记 `docs/architecture/api-response-conventions.md`。
- **回归防护**：每个 WI 的 plan 必须覆盖既有基线回归（markdown+sidecar 路径、幂等摄入、T1–T8 查询面）。
- **工件放置边界**：需求登记表 SSOT 留在 nop-app-erp（来源权威，KMS 不存副本当源）；摄入派生物（`ko_` 对象、`test-result-v1`）进 KMS 知识对象库与 `analyzed/erp-*/` 语料工作区（index 可丢弃、可重建）；实测证据（真实测试日志、store 查询输出、新旧口径核对差异表）进 KMS `docs/plans/erp-practice-absorption/` 各 plan 的 Proof 区；持久口径结论进 owner 文档（current-tense），调查性分析（全量裁定表）进 KMS `docs/analysis/`；ERP 旧 `docs/testing/feature-coverage.json` 在 WI6 核对完成后由新对账结论替代（ERP 侧更新，不保留双报告面）。

## Deep Audit Record
