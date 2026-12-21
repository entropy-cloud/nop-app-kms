---
status: active
mission: nop-platform-proof-completion
work-item: M7-WI15
verify: [ingest-test, chain-e2e, regression-cli, doc-refs, doc-timeliness]
---

# 2026-12-20 WI15 状态机证明面知识对象登记（traceabilityChain 验收）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI15)。
> Owner: `docs/design/nop-platform-knowledge-governance-design.md` §2（知识对象模型）、`docs/architecture/knowledge-query.md`。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI15——状态机/流程模型、证据、判定报告登记为知识对象，走 `requirement —implements→ anchor ←verifies— test-result` 链（复用 tools/knowledge-query 既有链路）；指纹缺席期用本地内容哈希并明示非 nop-code 指纹；验收 = `traceabilityChain` 对 N/105 Bean 非空（absent 模式锚点）+ 真实 gaps 报告。
- 代码路由：`tools/knowledge-query/scripts/ingest-state-machine-chain.mjs`(new 批量登记脚本)、`tools/knowledge-query/config.default.yaml`(knowledge-objects 段)、`docs/logs/2026/12-20.md`、owner doc 指针。
- 依据：wi15-research 报告（链路 E2E 实证、config 缺口、absent 模式自洽裁决、数据面清单）。

## Infrastructure And Config Prereqs

- erp 仓只读：D.json（`_tmp/guard-table/D.json`，105 Bean，sha256 `53377e49…`）；生成模型 **103 个 .fsm.xml**（degenerate 2 与 edges:inferred 回退 1 是 103 的子集,非外加;WI13 口径）+ 手写 4;kms knowledge-query 依赖已 install（455 包）。
- **Bean↔模型权威映射**：D.json beans 列表（105）为 Bean 面;生成模型以文件名 `Erp<Entity>…StateMachine.fsm.xml` ↔ Bean FQCN 对应（extract-state-machines 同源命名）;2 个 degenerate Bean 与 1 个回退 Bean 在 105 内各有锚点。手写 4 模型无同型生成 Bean——其 requirement 映射到各自宿主 Bean（sal-approval→ErpSalOrderApproval 等,按模块与轴名对应,执行时在脚本内显式登记映射表）。
- **写库时服务不在线**（SQLite 写入与服务并发的锁语义未显式处理——先写后验顺序钉死）。
- **首期范围裁决（钉死）**：仅状态机 105 Bean 面（requirement/模型/证据/判定四类对象）；xwf 88/task 162 流程面注明延后（登记为 Deferred，后续 WI 候选）。
- 锚点映射约定（钉死）：`nop-code:bean:<FQCN>` 自造 symbolId，absent + heuristic 置信（诚实标注）；nop-code WI17 导出落地后需与真实 CodeSymbol id 对齐——登记进 gaps 报告与 owner doc。

## Current Baseline（2026-12-20 实测，研究报告带实跑证据）

- knowledge-query 链路全通（E2E 实证）：`store.put`（KnowledgeObjectInput 完整 schema）、anchor 三态 absent|matched|stale（缺省 resolver=null → absent+heuristic）、TypedLink 六型（含 implements/verifies）、`traceabilityChain(store, id)` 内部 API + HTTP `/r/KnowledgeQueryApi__traceability(-Gaps|__symbolTrace)` 与兼容 `/v1/traceability/*` 已由 WI8-era 交付;degraded 锚点仍计 implemented。
- **config 缺口**：config.default.yaml 无 knowledge-objects 段（/health `configured:false`）——需加 `knowledge-objects.db` 指向 worktree `index-data/knowledge-objects.sqlite`（**worktree 从零建库**;主仓 148 对象仅为主 checkout 参考值,去重断言以本库实际为准）。
- 现库 148 对象（plan32/workitem107/governance-state8/test-result1），**requirement 0、anchors 0、links 0**；ko 库独立于 kb.sqlite 语料重建（重建成本≈0）。
- WI17/WI18（nop-code 导出摄入、XDSL 语料索引）= 策略文档建议项，未启动——absent 模式正是为其缺席设计（依赖自洽）。
- 数据面：D.json 105 Bean（sha `53377e49…`）、生成模型 105 文件（103+2 degenerate，provenance: dynamic 含 D sha）、手写 4、判定报告 failed=64（真实结构缺陷结论,四态表述沿用 proof-completion 纪律）+ reconcile 报告（矛盾 1/缺口 37/target 差异 29/external 10）。

## Goals

- config.default.yaml 增 knowledge-objects 段（指向 index-data/knowledge-objects.sqlite）。
- 批量登记脚本（复用 producers.ts 模式：openKnowledgeStore + put，content-hash 去重）：per Bean（105 组）——
  - `requirement`（title=Bean FQCN,provenance.sourcePath=Java 路径+本地 sha256,明示非 nop-code 指纹）—implements→ `nop-code:bean:<FQCN>`（absent+heuristic）；
  - 模型对象（generated fsm.xml 引用 + provenance: dynamic 与 D sha）**derived-from→requirement**（implements 保留给 requirement→code-symbol 锚点腿,模型是派生工件——评审裁决,与 design §2.4/WI2 先例一致）；
  - `test-result`（D.json per-Bean records 摘要,sha 引用）**携带两条 verifies**：→ requirement ko id（驱动 coverage.verified——traceability.ts verified 腿只认 link.to===requirementId 且来源 test-result,实测证伪"经锚点 join";评审实跑证据）与 → 锚点 ref（供 symbolTrace 反向查询）；
  - `analysis-finding`（判定报告 per-model verdict 摘要,64 FAIL 逐条 + reconcile 摘要）affects→requirement。
  - 手写 4 模型同构登记（映射表显式登记于脚本）。
- 验收执行：对全部 105 requirement 逐个 `traceabilityChain`——chain 含 implements 腿（absent/degraded 均计 implemented）且 **coverage.verified=true**（双 verifies 建模后）= N/105 非空;`traceabilityGaps` 报告分类计数 + Bean 清单登记日志——**日志收录端点响应原文,人工摘要只能附注不得替换数字**。
- 真实 gaps 预期：凡建链即 verified=true（D 在）;真实 gaps 来自登记面缺口与 degraded-anchor 全量(105,absent 模式)——按实际输出如实登记,不修饰。

## Non-Goals

- 不实现 nop-code 导出摄入（策略 WI17）与 XDSL/Delta 索引（策略 WI18）;不做真实指纹对齐。
- 不改 knowledge-query 核心代码（producers/traceability/anchors 已够;config 与脚本为新增面）。
- 不做 xwf/task 流程面登记（Deferred）;不跑长服务做验收以外的暴露。

## Verification Commands

- `ingest-test` = `node --test tools/knowledge-query/tests/state-machine-chain.test.mjs`(new;临时库:登记脚本单元——对象/锚点/链 schema、去重、sha 断言)。
- `chain-e2e` = 写库(离线)→脚本内起停 serve(`tools/knowledge-query/scripts/verify-state-machine-chain.mjs` new)。钉死:① 专用 `--port`(非默认 8120,端口占用即失败);② e2e 配置覆盖 `embedding.adapter: none`（容忍 OMLX 不可达的启动探测 ~30s）;③ 断言序列 = /health `knowledgeObjects.present=true` → 逐 requirement chain(implements 腿 + verified=true) → traceabilityGaps 全量 JSON **原文入日志**;任一失败 exit≠0。
- `regression-cli` = `node --test tools/tests/checker-cli.test.mjs`（knowledge-query 之外的面零回归）。
- `doc-refs` / `doc-timeliness` = 现行两脚本。

## Phase 1 — config 与批量登记脚本

Targets: `tools/knowledge-query/config.default.yaml`, `tools/knowledge-query/scripts/ingest-state-machine-chain.mjs`(new), `tools/knowledge-query/tests/state-machine-chain.test.mjs`(new)
Skill: none

- [x] (Add) config knowledge-objects 段。(Add) 登记脚本（105 组 × 4 类对象 + 手写 4 + degenerate/回退核对补登;content-hash 去重幂等）。(Proof) 单元测试（临时库全链 schema/去重/sha）。
- [x] Exit: `ingest-test` 过。

## Phase 2 — 验收执行与 gaps 报告

Targets: `tools/knowledge-query/scripts/verify-state-machine-chain.mjs`(new), `docs/logs/2026/12-20.md`, owner doc 指针
Skill: none

- [x] (Proof) chain-e2e 实跑：105/105 断言 + gaps 报告（分类计数 + Bean 清单）入日志;锚点映射约定与"非 nop-code 指纹"声明写入报告。
- [x] (Add) owner doc（knowledge-query.md 或 governance design）指针条目。
- [x] Exit: `chain-e2e` 过（105/105）;gaps 报告登记。

## Phase 3 — 收口

Targets: `docs/logs/2026/12-20.md`, `docs/architecture/knowledge-query.md`
Skill: none

- [x] (Add) 日志 WI15 条目（登记量级、验收结果、gaps、Deferred 流程面）;architecture doc 补一行登记脚本入口。
- [x] Exit: `regression-cli`、`doc-refs`、`doc-timeliness` 全过。

## Execution

- Executor: wi15-executor

## Verification

- ingest-test = `node --test tools/knowledge-query/tests/state-machine-chain.test.mjs` exit 0（4 pass：临时库全链 schema/去重/sha/D-漂移拒登/宿主映射表）。
- chain-e2e = `node tools/knowledge-query/scripts/verify-state-machine-chain.mjs --fresh` exit 0——离线登记 385 对象（requirement 105 / design 107 / test-result 105 / analysis-finding 68；2 degenerate Bean 无模型如实登记）→ 专用端口 18912 + `embedding.adapter: none` → /health `configured=true`+`present=true` → 逐 requirement chain 断言 **implements 腿 + implemented=true + verified=true = 105/105** → gaps 端点响应全量原文（98998 字节）入 `docs/logs/2026/12-20-wi15-gaps-verbatim.json`。gaps 分类计数（端点原文数字）：`degraded-anchor: 210`（每 requirement 2：存储锚点腿 + implements 锚点腿，absent-resolver 模式）、`unimplemented: 0`、`untested: 0`、`unresolved-link: 0`；全部行 `fingerprintState=absent`。幂等复跑登记 minted=0 / deduped=385。
- regression-cli = `node --test tools/tests/checker-cli.test.mjs` exit 0（10 pass）。
- doc-refs = `node tools/check-doc-references.mjs` exit 0（81 active docs）。
- doc-timeliness = `node tools/check-doc-timeliness.mjs` exit 0（69 docs）。
- 偏差说明：① `requirement` 对象 type 采用 WI1 封闭集既有类型（模型对象按评审裁决落 `design`，非新增 type）；② erp Java 源路径解析不能由 D.json module 字段机械推导（module-aps 但 module-assets），脚本按文件名索引解析（basename 全路径 endsWith 匹配），105/105 命中；③ gaps 原文落盘为 `docs/logs/2026/12-20-wi15-gaps-verbatim.json` 独立文件、日志条目以原文数字附注引用（响应 98998 字节，不宜整块内嵌 md）；④ e2e 专用端口取 18912（计划只钉"非默认"，脚本 `--port` 可覆盖）。

- payload 46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac base=5157c2e8a1a166004ea605e0c4a6bbfd2c136214 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-20-wi15-gaps-verbatim.json","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi15-knowledge-registration-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/knowledge-query/config.default.yaml","tools/knowledge-query/scripts/ingest-state-machine-chain.mjs","tools/knowledge-query/scripts/verify-state-machine-chain.mjs","tools/knowledge-query/tests/state-machine-chain.test.mjs"]
- pass ingest-test 20261221-wi15-1 exit=0 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac
- pass chain-e2e 20261221-wi15-2 exit=0 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac
- pass regression-cli 20261221-wi15-3 exit=0 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac
- pass doc-refs 20261221-wi15-4 exit=0 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac
- pass doc-timeliness 20261221-wi15-5 exit=0 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi15-knowledge-registration-plan-1-9cdfca46 to wi15-auditor
- accepted #audit-20261221-2026-12-20-wi15-knowledge-registration-plan-1-9cdfca46 payload=46af00fb5416d528e852b31a8811187eff864611090a479d531986c5bc8001ac ownership=whole-files
  - 审计者 subagent `wi15-auditor`：9 路径 whole-file、knowledge-query src/*.ts 零改动；代码审查通过（双 verifies/derived-from/宿主映射/去重/漂移拒登/离线写库/e2e 起停纪律）；复跑全绿（ingest-test 4 pass、chain-e2e 105/105 implemented+verified、gaps JSON sha 字节级稳定 210 degraded-anchor 全量 absent、regression-cli 10 pass、doc 两键）；库面 sqlite 只读核验（requirement 105/design 107/test-result 105/analysis-finding 68,links implements 105+derived-from 107+verifies 210+affects 120 全 resolved）；payload 复算一致；四项偏差裁决核验成立。

（待审计后填写）

## Deferred But Adjudicated

- xwf 88 / task 162 流程面登记：延后（后续 WI 候选,首期仅状态机 105）。
- nop-code 真实指纹对齐：待策略 WI17（nop-code 导出摄入）落地,当前 absent+heuristic 诚实标注。
- 64 FAIL 判定的处置（修复/豁免裁决）：非本 WI（WI13 已登记为既有真实面）。

## Draft Review Record

  - 评审人 subagent `wi15-reviewer`：七项修订逐项确认落实;非阻塞残留（Baseline 旧句 105 文件）已随激活订正为 103 口径。
- dispatch review #review-20261221-2026-12-20-wi15-knowledge-registration-plan-1-fe6deec9 to wi15-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi15-knowledge-registration-plan-1-fe6deec9
  - 评审人 subagent `wi15-reviewer`（临时库实跑 traceability.ts）：阻塞性建模缺陷——test-result 仅 verifies→锚点时 coverage.verified 全线 false（verified 腿只认 link.to===requirementId）；修正为双 verifies（→requirement ko id + →锚点）。基线修正：生成模型 103（degenerate/回退为子集非外加）、worktree 从零建库、Bean↔模型映射权威化。e2e 三点钉死（专用端口/embedding none/断言序列与原文入日志）。已全部落实;附注:模型对象 derived-from 语义裁决采纳。
- dispatch review #review-20261221-2026-12-20-wi15-knowledge-registration-plan-2-fe6deec9 to wi15-reviewer
- 2026-12-20：iteration 2，共识 pass #review-20261221-2026-12-20-wi15-knowledge-registration-plan-2-fe6deec9
  - 评审人 subagent `wi15-reviewer`：七项修订逐项确认落实;非阻塞残留（Baseline 旧句 105 文件）已随激活订正为 103 口径。
