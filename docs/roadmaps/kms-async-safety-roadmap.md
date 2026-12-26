---
audit-rounds: 0
---

# KMS Async Safety Roadmap

> Format rules: `docs/age-guides/roadmap-authoring.md`.
> Source analysis: `docs/analysis/2026-12-25-1155-vharness-formal-verification-study.md` §6.1–§6.4（vHarness / veriDSH 形式化验证调研）。
> Related audit: `docs/audits/2026/2026-12-25-1045-design-implementation-deep-audit.md`；具体缺陷修复 carrier 为 `docs/roadmaps/audit-remediation-roadmap.md`。
> Verification commands: `docs/context/project-context.md`.

## Work Item Status

### M1 — 授权关口与效应中介

- [ ] WI1 统一效应授权关口与一次性凭证 (Owner: `docs/architecture/integration-and-transaction-patterns.md`; Deliverable: 单一授权 choke point + 四态结果 `allowed-once | rejected | cancelled | unavailable` + claim-before-effect 无 await 交接，覆盖 egress、corpus publish、`state.yaml` 写三条通道；与 `audit-remediation` WI2 的边界：WI2 关闭 AUD-04/08/09/12 具体缺陷，本项把其修复抽象为可复用机制并推广到其余效应路径；autonomy: `ask-first`（外部集成/数据外发策略与受保护契约），deps: `audit-remediation` M1-WI2)

### M2 — 世代与生命周期静止

- [ ] WI2 世代、取消墓碑与清理排空 (Owner: `docs/architecture/pdf-pipeline-service.md`; Deliverable: 单调 epoch 与取消墓碑、迟到回调 no-op、timer/abort/cleanup 生命周期契约与超时隔离，覆盖 pdf-pipeline 异步作业与 query 长请求；不触碰 `analyzed/` 语料工作目录；deps: WI1)

### M3 — 验证物绑定与诚实标注

- [ ] WI3 关键验证物摘要 pinning 与独立自检 (Owner: `docs/design/knowledge-surface-epistemics.md`; Deliverable: 对 checker/产物清单/关键适配层建立内容摘要清单与只读自检入口，自检输出按 `proved | measured | heuristic | judged` 分层标注，**显式声明字节一致性不等于重跑形式化证明**；deps: WI1)

### M4 — 规则机械化与故障注入

- [ ] WI4 控制面 adapter 规则静态检查与故障注入套件 (Owner: `docs/architecture/integration-and-transaction-patterns.md`; Deliverable: 针对 check→await→effect、TOCTOU、timer 泄漏、重复/迟到回调四类模式的静态检查与注入式对抗回归，按 `docs/lessons/` → `docs/skills/` → check script 阶梯 promotion；deps: WI2, WI3)

## Framework / Platform Reuse

- 复用 `packages/kms-search/src/deepsearch/netgate.ts` 的 `assertEgressPolicy`、`packages/kms-ingest/src/publish.mjs` 的 staging + 条件式发布、`packages/kms-search/src/embed.ts` 与 `packages/kms-search/src/rerank-llm.ts` 的 abort/unref 资源处理，不另起平行实现。
- 复用 `docs/design/knowledge-surface-epistemics.md` 的四类认识论与四态 verdict 纪律、`docs/context/project-context.md` 的验证命令基线、`docs/age-guides/roadmap-authoring.md` 的单状态面规则。
- 复用既有测试与门禁：`pnpm -C packages/kms-search test`、`node --test 'packages/kms-ingest/tests/**/*.test.mjs'`、`node --test tools/tests/full-chain-drill.test.mjs`、`npm run check:proofs`、`npm run check:docs`、`tools/plan-status.mjs`。
- 复用 `docs/lessons/` 与 `docs/skills/` 的升级阶梯；重复出现的异步模式走 lesson → prompt → check script，不每例新建 bug note。

## Current Baseline

- `docs/architecture/integration-and-transaction-patterns.md` 的 Local-First、Idempotency、External-Result Ownership 目前是散文规则，未以单一授权关口或机器可证伪的故障注入用例落地。
- `docs/analysis/2026-12-25-1155-vharness-formal-verification-study.md` §6.1 已把本仓审计与运行期缺陷映射到 vHarness 的 G1–G3 与 D1–D3 守卫，并给出按 ROI 排序的渐进方案（§6.3）；这些是调研结论，不是已交付实现。
- `audit-remediation-roadmap.md` 承载具体审计缺陷的关闭；本 roadmap 只承接其后的机制化、推广与可证伪化，不重复其工作项。

## Dependency Graph

```mermaid
flowchart LR
  WI1 --> WI2 --> WI4
  WI1 --> WI3 --> WI4
```

`audit-remediation` M1-WI2 是 WI1 的外部前置条件，不在此图内重复建边。

## Cross-Cutting

- **边界**：本 roadmap 与 `audit-remediation-roadmap.md` 不共享工作项；WI2 未关闭前 WI1 不启动实现（可先做设计草稿），WI1 的授权策略变更须有操作者书面裁决，不得由 AI 自写 owner doc 放宽 `docs/context/ai-autonomy-policy.md` §Protected Areas。
- **保护面**：`analyzed/` corpus workdirs 为 `research-only`；`state.yaml` / `PIPELINE_ID`、`golden-legacy.json` 为 `plan-first`；MinerU / LLM 端点 provision 为 `ask first`。全部对抗性测试使用合成临时目录，不在 `analyzed/` 上做实机实验。
- **认识论诚实**：WI3 的自检只证明交付物与已登记基线的字节一致性，不得表述为"本地重跑 Verus / TLC 证明"；凡未差分的运行期语义一律标注范围，不冒充 `proved ∧ exact`。
- **非目标**：不对全量运行时代码做形式化验证；不重建 `nop-fsm` 运行时语义权威或 nop-code 代码索引；不把控制面授权当成恶意插件/子进程的 OS 沙箱。
- **交付纪律**：一个工作项对应一个 plan（2–6 phases），独立草稿审查、独立执行、独立 closure audit；验证命令全部取自 `docs/context/project-context.md`，scoped pass 明确标注，未运行项不报通过。

## Deep Audit Record

- (No mission-level deep-audit receipt yet.)
