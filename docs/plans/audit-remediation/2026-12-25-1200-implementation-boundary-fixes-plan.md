---
status: active
mission: audit-remediation
work-item: M1-WI2
verify: [test, typecheck, lint, plan-check]
---

# 2026-12-25 实现层边界与资源缺陷修复计划

> Source: `docs/audits/2026/2026-12-25-1045-design-implementation-deep-audit.md`（AUD-04, AUD-08, AUD-09, AUD-12）
> Related: `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2；deps: M1-WI1（基线可信与人类 freshness 确认；当前未执行，Phase 1 设前置停门）。

## Current Baseline

- M1-WI1（`docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`）尚未执行；按 `docs/roadmaps/audit-remediation-roadmap.md` 当前为 0/2。本计划承接 4 项实现层发现：AUD-04（egress 策略覆盖范围）、AUD-08（rerank 计时器泄漏）、AUD-09（发布拷贝 TOCTOU）、AUD-12（egress 启动顺序与注释相反），须在 WI1 关闭后才可执行产品代码变更。
- `docs/context/ai-autonomy-policy.md` §Protected Areas：`analyzed/` corpus workdirs 为 `research-only`（只能由 pipeline 重新生成）；MinerU / LLM endpoint provisioning 为 `ask first`。AUD-04 涉及外部集成与数据外发策略，属 `ask first`，必须先取得操作者书面裁决；AUD-09 的修复只改 `tools/pdf-pipeline/src/publish.mjs` 算法与测试，不触碰 `analyzed/` 语料。
- `tools/knowledge-query/src/deepsearch/netgate.ts` 的 `assertEgressPolicy` 当前只覆盖 `deepsearch.provider['base-url']`；`embedding.endpoint`、`search.rerank.endpoint` 可配置任意远程 URL，后者将 `query` 与 `documents`（正文）POST 至 `${endpoint}/v1/rerank`。

## Goals

- 在取得操作者书面裁决后，使三条外发通道（deepsearch / embedding / rerank）的策略语义一致、无未授权域名 egress，并使启动顺序与注释一致（AUD-04、AUD-12）。
- 消除 `llmListwiseRerank` 的 2s 计时器泄漏与 `copyToCorpus` 的并发空目录覆盖竞态，各补对抗性回归测试（AUD-08、AUD-09）。
- 单一结果面：4 项 finding 全部具备可核对闭环证据，4 个 `verify` 键全绿，且未触碰任何 protected corpus 数据。

## Non-Goals

- 不修改 `state.yaml` / `PIPELINE_ID`、`golden-legacy.json`、`analyzed/` 语料工作目录、MinerU / LLM 端点配置。
- 不重建检索排序、不拆分 `src/http.ts`、不调整 deepsearch egress 的 IP-literal 判定算法本身（AUD-04 只处理策略覆盖范围与操作者裁决）。
- 不运行需要外部端点或兄弟仓的真实栈探针与跨仓对账。

## Task Route

- Type: `architecture change` + `implementation-only change`（受保护面约束，plan-first + 操作者裁决）
- Owner Docs: `docs/architecture/knowledge-query.md`, `docs/architecture/pdf-pipeline-service.md`, `docs/context/ai-autonomy-policy.md`, `docs/context/project-context.md`
- Skill Selection Basis: `Skill: none`；采用 `docs/skills/common/code-quality-audit-prompt.md` 与 `docs/skills/common/open-ended-audit-prompt.md` 的验证口径，执行按 owner doc 与精确验收项落地。
- Protected-Area Note: 本计划按 `plan-first` 起草，须经独立草稿审查后方可激活，具体实施仍受 `ai-autonomy-policy.md` §Protected Areas 约束：AUD-04 属 `ask first`（外部集成/数据外发），Phase 1 是决策停门，未获操作者书面批准不得实施策略变更，也不得由 AI 自写 owner doc 作为放宽证据；AUD-09 受 `analyzed/` `research-only` 语料保护面约束：只改发布算法与合成测试，严禁在 `analyzed/` 上做实机实验。

## Infrastructure And Config Prereqs

- 每个 `verify` 键绑定的真实命令：
  - `test`: `pnpm -C tools/knowledge-query test && node --test 'tools/pdf-pipeline/tests/**/*.test.mjs' && node --test tools/tests/full-chain-drill.test.mjs`
  - `typecheck`: `pnpm -C tools/knowledge-query run typecheck`
  - `lint`: `pnpm -C tools/knowledge-query run lint`
  - `plan-check`: `node tools/plan-status.mjs --check docs/plans/audit-remediation/2026-12-25-1200-implementation-boundary-fixes-plan.md`（仅 receipt 完整性与结构；`deliveryReady` 由独立 closure audit 后派生）
- 操作者裁决记录（Phase 1 产物）需包含：三条外发通道是否统一受 `allow-remote-endpoint` 约束、允许的白名单与决策理由；无此记录则 Phase 2 的 AUD-04 实现项不得启动。
- 无新增端口、密钥或外部端点。

## Phase 1 — Egress 策略裁决与启动顺序修复（AUD-04 决策门, AUD-12）

Targets: `tools/knowledge-query/src/http.ts`, `tools/knowledge-query/src/deepsearch/netgate.ts`, `tools/knowledge-query/tests/`, `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-25.md`
Skill: `none`

- [ ] Decision (前置停门): 核验 M1-WI1 已通过独立 closure audit 且人类 freshness 确认已记入当日日志；未完成则立即停止，不修改任何产品代码。
- [ ] Decision (AUD-04): 将 AUD-04 的两种裁决方案提交操作者——(A) 将 `embedding.endpoint` 与 `search.rerank.endpoint` 纳入统一 IP-literal / 显式远程授权决策；(B) 明确将三者拆成互不矛盾的独立策略面并写明各自决策记录要求。取得书面裁决并落入当日日志；未获批准时停止 AUD-04 实现，按 `## Deferred But Adjudicated` 移交 successor，不得自行放宽。
- [ ] Fix (AUD-12): 将 `assertEgressPolicy(config)` 提到 `createLlmClient` 与 `probeLlm` 之前，并修正 `tools/knowledge-query/src/http.ts` §ServiceState.open 中 "egress gate BEFORE any LLM traffic" 注释与实际顺序一致；补一条启动顺序/策略失败先于 client 构造的断言测试。
- [ ] Proof: 执行 `typecheck`、`lint` 与 knowledge-query `test`，并核对 WI1 关闭证据与操作者裁决记录存在（或记录"未获批准，AUD-04 实现移交 successor"）。

Exit Criteria:

- [ ] WI1 关闭与 freshness 确认已核验；启动顺序与注释一致并有测试保护；AUD-04 已获操作者书面裁决并落盘，或已显式移交 successor 且未越权实施。
- [ ] 相关 owner doc 在行为变化时同变更更新，或明确写明 "No owner-doc update required"。

## Phase 2 — 修复计时器泄漏与发布竞态（AUD-08, AUD-09）

Targets: `tools/knowledge-query/src/rerank-llm.ts`, `tools/pdf-pipeline/src/publish.mjs`, `tools/knowledge-query/tests/`, `tools/pdf-pipeline/tests/`, `docs/architecture/pdf-pipeline-service.md`
Skill: `none`

- [ ] Fix (AUD-08): 为 `llmListwiseRerank` 的 2s 竞速计时器补 `clearTimeout`，并尽快取消底层 `call`（对齐 `embed.ts` §probeEmbedder 的资源处理）；补成功与超时两条路径的无泄漏测试。
- [ ] Fix (AUD-09): 消除 `copyToCorpus` 的 `pathExists` → `rename` TOCTOU 与 `pickSuffixedTarget` 的候选竞态（使用原子目录预留/创建语义，使并发创建空目标目录时返回 `target-exists` 而非覆盖）；补并发对抗测试，保持 `onConflict: fail|suffix` 与路径自由错误枚举不变。仅在合成临时目录中测试，不触碰 `analyzed/` 语料。
- [ ] Fix (AUD-04 已批准分支): 仅当 Phase 1 取得操作者批准，按批准方案落地 embedding / rerank egress 策略并补默认配置无未授权域名 egress 的测试；同步更新 `docs/architecture/knowledge-query.md`。
- [ ] Proof: 执行 `test`、`typecheck`、`lint`，确认四项修复各有针对性新增/更新测试。

Exit Criteria:

- [ ] 计时器无泄漏；发布拷贝在并发空目标目录场景下不覆盖既有目标；无 protected corpus 改动。
- [ ] 若 AUD-04 获批，三条外发通道策略一致且默认配置无未授权域名请求；若未获批，保持现状且裁决可追溯。

## Phase 3 — 全量验证与移交独立验收

Targets: `## Verification`, `## Closure`, `docs/logs/2026/12-25.md`
Skill: `none`

- [ ] Proof: 执行全部 4 个 verify 键并记录 `- pass <key> <runId> exit=<code>` 行；明确标定验证范围与未运行项，不得把未运行命令标为通过。
- [ ] Fix: 依据 `docs/age-guides/audit-execution.md` §Finding Format And Disposition 逐项核对 AUD-04/08/09/12 的闭环证据或已裁决 successor；评估是否需要新增 `docs/bugs/` 或 `docs/lessons/` 条目。
- [ ] Follow-up: 移交与 executor、draft reviewer 均不同的独立 closure auditor 记录 `## Closure`；promotion trigger: 任一 verify 键失败或 closure audit 发现新保护面风险时，回到对应 Phase 修复并重新审计。

Exit Criteria:

- [ ] 4 个 verify 键全绿，`plan-check` receipt integrity 通过且 `deliveryReady` 在 closure 后派生为 true。
- [ ] `## Closure` 有独立 dispatch + accepted 配对；4 项 finding 无静默降级；当日日志追加裁决与验证范围。

## Execution

- Executor: pending independent dispatch

## Draft Review Record

- dispatch review #review-20261225-audit-remediation-wi2-1-87f4c285 to agent-87f4c285-1212-44f0-ae8e-041c2d9533d6
- 2026-12-25：iteration 1，共识 rejected #review-20261225-audit-remediation-wi2-1-87f4c285
  - 阻断项：Current Baseline 误称 WI1 已完成且 Phase 1 缺 WI1 closure + freshness 确认前置停门；已修正，并同步清理 Task Route 自主级别措辞。
- dispatch review #review-20261225-audit-remediation-wi2-2-5975ed34 to agent-5975ed34-f455-4418-a778-f5638e0e2682
- 2026-12-25：iteration 2，共识 passes draft review #review-20261225-audit-remediation-wi2-2-5975ed34
  - 独立复核：`receipt integrity: PASS`，3 阶段单一结果面，4 个 verify 键绑定真实命令；两条非阻塞措辞建议已并入 `## Current Baseline` 的"当前未执行"说明与 Task Route。

## Verification

## Closure

## Deferred But Adjudicated

### AUD-04 egress 策略实现（仅当操作者未批准时）

- Classification: `moved to explicit successor ownership`
- Why Not Blocking Closure: 属 `ask first` 保护面，未经操作者书面批准不得由 AI 实施；AUD-12 的顺序修复与 AUD-08/AUD-09 不依赖该裁决，可独立闭环。
- Successor Required: `yes`（reopening event: 操作者签署 egress 策略变更裁决并满足 `ai-autonomy-policy.md` §Protected Areas 所需证据）

### PDF pipeline real-stack probe / cross-repo reconciliation

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 需要外部 MinerU/模型端点或兄弟 erp 仓，与 4 项实现层修复无依赖。
- Successor Required: `no`（reopening event: 操作者环境就绪且探针发现新缺陷时另立任务）
