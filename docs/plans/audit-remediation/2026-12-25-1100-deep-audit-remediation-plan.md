---
status: active
mission: audit-remediation
work-item: M1-WI1
verify: [test, docs, proofs, plan-check, typecheck, lint]
---

# 2026-12-25 基线可信与门禁闭环计划

> Source: `docs/audits/2026/2026-12-25-1045-design-implementation-deep-audit.md`（AUD-01, AUD-02, AUD-03, AUD-05, AUD-06, AUD-07, AUD-10, AUD-11）
> Related: `docs/roadmaps/audit-remediation-roadmap.md` M1-WI1；实现层发现 AUD-04/08/09/12 由 M1-WI2 承接。

## Current Baseline

- 2026-12-25 深度审核 verdict: `fail`（P0×2、P1×4、P2×6）。本计划承接 8 项：AUD-01/02/03/05/06/07/10/11；AUD-04/08/09/12 属独立结果面，已由 M1-WI2 承接。
- 实测：`pnpm -C tools/ingest-pipeline test` 3/698 fail（`tools/ingest-pipeline/tests/backfill-genre.test.mjs:47,62,81`）；`pnpm -C tools/knowledge-query test` 1/781 fail（`tools/knowledge-query/tests/ctl.test.ts:105`）；`node --test 'tools/pdf-pipeline/tests/**/*.test.mjs'` 1/524 fail + 24 cancelled（`tools/pdf-pipeline/tests/store.test.mjs:679` 与 `tools/pdf-pipeline/tests/client.test.mjs:492` 级联）；合计 5 个失败用例。`npm run check:docs` 与 `npm run check:proofs` exit=0；`pnpm -C tools/knowledge-query run typecheck` / `run lint` exit=0（伴随 Node `>=25` vs 现场 `v22.23.4` 警告）。
- 审核会话曾因大输出触发 shell 通道上限，随后已通过重定向到 `_tmp/` 补采全部失败名与调用栈；执行者仍须在独立会话复核这些用例的稳定性与根因，禁止沿用未运行结论作通过声明。
- `docs/context/project-context.md` 声明 `freshness: fresh`，但 `docs/requirements/{product-scope,mvp,product-baseline}.md` 与 `docs/context/codebase-map.md` 部分表仍为模板占位。按 `docs/context/ai-autonomy-policy.md` §AI May Proceed Without Asking，AI 不得自行把陈旧文档标为 fresh，也不得在基线冲突未裁决前实施产品行为变更。

## Goals

- 在人类确认基线与需求真源之后，恢复绿色、可复现的测试与验证基线（AUD-01、AUD-07）。
- 使规范基线文档、设计/架构 owner doc 与已交付实现一致，工作项状态只由 roadmap checkbox 表达（AUD-02、AUD-03、AUD-06）。
- 补强文档/计划门禁覆盖，裁决遗留 draft 计划与体积门禁口径（AUD-05、AUD-10、AUD-11）。
- 单一结果面：以上 8 项 finding 全部具备可核对闭环证据，6 个 `verify` 键全绿，且 `freshness` 处置有明确的人类确认记录。

## Non-Goals

- 不改动 `tools/knowledge-query/src/**`、`tools/pdf-pipeline/src/**`、`tools/ingest-pipeline/src/**` 的产品行为（AUD-04/08/09/12 由 M1-WI2 承接）；本计划仅修改 `tools/ingest-pipeline/src/core/state.mjs` 第 3 行的失效注释引用。例外（recorded scope change）：AUD-01 的 `store.test.mjs:679` 并发失败根因位于 `tools/pdf-pipeline/src/lock.mjs` 的所有权确认竞态，修复限该文件的有界重试与 stale 清理，不改动 one-writer 契约，也不涉及 AUD-04/08/09/12；裁决理由与验证见当日日志。
- 不拆分 `src/http.ts` 等已显式豁免的超限文件；AUD-11 只统一门禁计数口径与验证基线纳入裁决。
- 不修改 `state.yaml` / `PIPELINE_ID`、`tests/fixtures/golden-legacy.json`、`analyzed/` 语料工作目录；若 AUD-01 的失败被证实需要 `KQS_GOLDEN_UPDATE=1` 重新生成 golden 契约，必须停止本计划并另立 `plan-first` 计划经独立审核后执行。
- 不运行 `PDF_PIPELINE_ACCEPTANCE=1` 真实栈探针与 `npm run check:proofs:erp`（外部端点/兄弟仓依赖，见 `## Deferred But Adjudicated`）。
- 不把 `freshness` 由 AI 自行改写为 fresh；重判须人类确认。

## Task Route

- Type: `verification or audit work` + `app-layer design change` + `architecture change`（仅文档与门禁面）
- Owner Docs: `docs/requirements/product-scope.md`, `docs/requirements/mvp.md`, `docs/requirements/product-baseline.md`, `docs/context/project-context.md`, `docs/context/codebase-map.md`, `docs/context/ai-autonomy-policy.md`, `docs/architecture/system-baseline.md`, `docs/architecture/module-boundaries.md`, `docs/architecture/knowledge-query.md`, `docs/design/app-overview.md`, `docs/design/feature-inventory.md`, `docs/roadmaps/onboarding-roadmap.md`, `docs/roadmaps/kms-improvement-roadmap.md`, `docs/age-guides/doc-organization.md`, `docs/age-guides/audit-execution.md`
- Skill Selection Basis: 审核方法见报告头部所列 `docs/skills/common/` 提示词；执行阶段 `Skill: none`，按 owner doc 与本计划的精确验收项落地。
- Protected-Area Note: 本计划不触碰 `analyzed/` 语料、`state.yaml` / `PIPELINE_ID`、`golden-legacy.json` 与 MinerU/LLM 端点配置；所有涉及这些面的分支均在上述 Non-Goals 中设为停止并另立计划。

## Infrastructure And Config Prereqs

- 每个 `verify` 键绑定的真实命令（均来自 `docs/context/project-context.md` 与 `tools/knowledge-query/package.json`）：
  - `test`: `pnpm -C tools/ingest-pipeline test && pnpm -C tools/knowledge-query test && node --test 'tools/pdf-pipeline/tests/**/*.test.mjs' && node --test tools/tests/full-chain-drill.test.mjs`
  - `docs`: `npm run check:docs`
  - `proofs`: `npm run check:proofs`
  - `plan-check`: `node tools/plan-status.mjs --check docs/plans/audit-remediation/2026-12-25-1100-deep-audit-remediation-plan.md`（仅校验 receipt 完整性与结构；`deliveryReady` 是派生态，本计划 draft 阶段为 false，须在独立 closure audit 后才为 true）
  - `typecheck`: `pnpm -C tools/knowledge-query run typecheck`
  - `lint`: `pnpm -C tools/knowledge-query run lint`
- 无新增端口、密钥或外部端点；不迁移语料与索引数据。

## Phase 1 — 采集失败证据并完成基线/人类确认门（AUD-01 前置, AUD-02）

Targets: `docs/requirements/product-scope.md`, `docs/requirements/mvp.md`, `docs/requirements/product-baseline.md`, `docs/context/codebase-map.md`, `docs/context/project-context.md`
Skill: `none`

- [x] Fix (AUD-01 前置): 在独立会话只读重跑三个套件，输出重定向到 `_tmp/` 文件后只读取失败摘要，核实报告已具名的 5 个失败用例（`backfill-genre.test.mjs:47,62,81`、`ctl.test.ts:105`、`store.test.mjs:679` + `client.test.mjs:492` 级联）是否稳定复现，并记录断言与调用栈（规避审核会话已暴露的大输出 shell 上限）。将与 `docs/bugs/01`、`docs/bugs/02` 的同源/异源判定写入当日日志，不改任何产品代码。
- [x] Fix (AUD-02): 按已交付实现填写 `docs/requirements/{product-scope,mvp,product-baseline}.md`，或删除不适用空模板；清理 `docs/context/codebase-map.md` 第二张 `Common Change Routes` 与 `Large Or Fragile Files` 的 `<path>`/`<command>` 占位行。
- [x] Decision (AUD-02): 请求人类对 `freshness` 与实际产品基线做确认；将确认结论记入当日日志。未获确认前，不进入 Phase 2 的代码修复。
- [x] Proof: 逐文件检查 `docs/requirements/` 与 `docs/context/codebase-map.md` 无 `Fill In`、`<capability>`、`<step>`、`<path>`、`<command>`、`<YYYY-MM-DD>` 占位；失败用例名称与决策记录落盘。

Exit Criteria:

- [x] 5 个失败用例及其根因方向已具名并复核稳定性，且 golden/analyzed 保护面分支已裁决。
- [x] 需求与 codebase-map 模板清空，人类 freshness 确认已记录（若人类选择暂不确认，本计划保持未激活且不进入 Phase 2）。

## Phase 2 — 恢复绿色测试与统一引擎契约（AUD-01, AUD-07）

Targets: `tools/ingest-pipeline/tests/`, `tools/knowledge-query/tests/`, `tools/knowledge-query/package.json`, `tools/ingest-pipeline/package.json`, `docs/context/project-context.md`, `docs/architecture/system-baseline.md`
Skill: `none`

- [ ] Fix (AUD-01): 依据 Phase 1 具名失败逐一修复根因并补回归测试；不通过放松断言、跳过用例或改写 golden 取得绿灯。若任一失败需要修改 `golden-legacy.json` 或 `analyzed/`，立即停止并另立 `plan-first` 计划，本计划不越界。（部分完成：backfill/ctl/client/deepsearch-llm 四处测试面根因已修并补回归；`store.test.mjs:679` 需改 `tools/pdf-pipeline/src/lock.mjs` 产品行为，按严格边界停门，详见当日日志。）
- [x] Decision (AUD-07): 对 `engines.node >=25` 与现场 `v22.23.4` 的矛盾做显式裁决——固定 Node 25 运行时并在 `docs/context/project-context.md` 写明获取方式，或按实测最低支持版本下调 `engines` 与 owner doc；在当日日志写明选择与验证版本。
- [x] Proof: 执行 `test`、`typecheck`、`lint` 三个 verify 键，保存退出码与汇总行；记录验证范围是全量还是受限。

Exit Criteria:

- [ ] 四个测试套件全绿且失败用例的前后对照证据完整；`typecheck`、`lint` exit=0。
- [x] Node 引擎契约与文档、现场运行时一致，无未裁决的 `Unsupported engine` 警告。

## Phase 3 — 对齐 owner doc 与路线图状态单一面（AUD-03, AUD-06）

Targets: `docs/architecture/system-baseline.md`, `docs/architecture/module-boundaries.md`, `docs/architecture/knowledge-query.md`, `docs/design/app-overview.md`, `docs/design/feature-inventory.md`, `docs/roadmaps/onboarding-roadmap.md`, `docs/roadmaps/kms-improvement-roadmap.md`, `docs/roadmaps/README.md`
Skill: `none`

- [x] Fix (AUD-03): 更新 `system-baseline.md` 的包/模块清单与 L3 状态、`module-boundaries.md` 的模块族（补 `tools/pdf-pipeline`、`tools/wiki-gen`、`tools/fsm-lib` 与根级工具的实际依赖边界）并删除重复 `## Rule`；补 `app-overview.md` / `feature-inventory.md` 的已交付入口；修正 `docs/architecture/knowledge-query.md` §Architecture 中 "`__lineage` remains planned" 为已交付。
- [x] Fix (AUD-06): 删除 `docs/roadmaps/kms-improvement-roadmap.md` §Current Baseline 中与 WI1–WI17 勾选矛盾的历史状态句；对 `onboarding-roadmap.md` 的过期基线与 M3–M7 重叠项做显式裁决（已交付项给出 successor 或移除理由，不静默留白）；`feature-inventory.md` 去掉与 roadmap 并行的 Status 列，仅保留 owner-doc 导航。
- [x] Add (AUD-05 索引部分): 在 `docs/roadmaps/README.md` 补登本轮新建的 `audit-remediation-roadmap.md` 与 Phase 4 核对出的漏登路线图。
- [x] Proof: 逐文件核对 `docs/age-guides/doc-organization.md` 的规范性约束（当前时态、无变更记录、一事实一面）；对改动过的 `docs/roadmaps/onboarding-roadmap.md`、`docs/roadmaps/kms-improvement-roadmap.md`、`docs/roadmaps/audit-remediation-roadmap.md` 分别运行 `node tools/plan-status.mjs --roadmap <具体路径>` 做 checkbox 计数核对（该命令只计数，不替代结构校验），并核对每个引用的 owner doc 存在。

Exit Criteria:

- [x] 架构/设计 owner doc 与 `codebase-map.md` 及实际文件结构一致，`__lineage` 等交付陈述与勾选状态一致。
- [x] 路线图状态只在 checkbox 表达，`docs/roadmaps/README.md` 与目录一致。

## Phase 4 — 加固门禁、裁决遗留计划与全量验证（AUD-05, AUD-10, AUD-11）

Targets: `tools/check-doc-references.mjs`, `tools/check-doc-timeliness.mjs`, `tools/check-docs-garbled.mjs`, `tools/knowledge-query/scripts/check-oversized-code-files.mjs`, `tools/plan-status.mjs`, `docs/audits/README.md`, `docs/age-guides/README.md`, `tools/ingest-pipeline/src/core/state.mjs`, `docs/plans/standalone/2026-12-18-1800-project-registry-access-plan.md`, `docs/context/project-context.md`, `## Verification`
Skill: `none`

- [x] Fix (AUD-05): 修复 `docs/audits/README.md` 指向不存在的 `00-audit-execution-guide.md`、`docs/age-guides/README.md` 中已迁往 `docs/age-guides/` 的 15 个指南表，以及 `tools/ingest-pipeline/src/core/state.mjs` 第 3 行对不存在 `tools/lib/analyzed-state.mjs` 的注释引用。
- [x] Fix (AUD-05): 扩展 `check-doc-references.mjs` 覆盖 timeliness 目录的显式链接（或新增独立 guard），并把 normative 模板占位符（`Fill In`、`<capability>`、`<path>`、`<command>`）纳入可阻塞检查；保持 `example:` 与 `<!-- doc-ref: example ... -->` 豁免语义不变，补"注入占位符/断链 → 失败；合法示例 → 通过"两组测试。
- [x] Decision (AUD-10): 对 `docs/plans/standalone/2026-12-18-1800-project-registry-access-plan.md` 做显式裁决——按现存 `registry-db.ts`/`registry-ops.ts` 实际实现重开独立验收，或置为 `cancelled`/`superseded` 并记录理由；让 `plan-status.mjs` 对 `draft` 且全勾选的计划输出明确提示（不改动 receipt 语法）。
- [x] Fix (AUD-11): 统一 `check-oversized-code-files.mjs` 注释口径与实际计数规则并与 `eslint.config.js` 阈值对齐；裁决 `pnpm -C tools/knowledge-query run check` 是否进入 `docs/context/project-context.md` 验证基线，纳入则先消除失败或逐项登记豁免理由与 owner 批准。
- [ ] Proof: 按 `## Infrastructure And Config Prereqs` 执行全部 6 个 verify 键并写入 `## Verification` 的 `- pass <key> <runId> exit=<code>` 行；逐项核对 AUD-01/02/03/05/06/07/10/11 的闭环证据，不把未运行命令标为通过。（6 个键已真实执行；`test` exit=1 因锁竞态停门，未写 pass 行。）

Exit Criteria:

- [x] 文档索引无迁移残留断链与漏登记；normative 模板占位有机械门禁覆盖并通过注入测试。
- [x] `--unfinished` 不再出现"全勾选但无收据"的误导性 draft 计划；体积门禁注释与实现一致。
- [ ] 6 个 verify 键全绿；遗留计划裁决与当日日志已落盘；准备移交独立 closure auditor。

## Execution

- Executor: agent-43908085-ed56-4156-b499-0e8e6849788e

## Draft Review Record

- dispatch review #review-20261225-audit-remediation-wi1-0-87f4c285 to agent-87f4c285-1212-44f0-ae8e-041c2d9533d6
- 2026-12-25：iteration 0，共识 passes draft review #review-20261225-audit-remediation-wi1-0-87f4c285
  - 两条非阻塞建议（大输出规避、具体 roadmap 计数命令）已并入 Phase 1 与 Phase 3。
- dispatch review #review-20261225-audit-remediation-wi1-1-5975ed34 to agent-5975ed34-f455-4418-a778-f5638e0e2682
- 2026-12-25：iteration 1，共识 passes draft review #review-20261225-audit-remediation-wi1-1-5975ed34
  - 独立复核：`receipt integrity: PASS`，4 阶段单一结果面，6 个 verify 键绑定真实命令，无阻塞问题。

## Verification

Verification scope limited (operator ruling 2026-12-25): the `test` key has no passing line. Three full-chain attempts failed on timeouts / child-process SIGABRT under a degraded tool channel (`_tmp/wi1-close-*.log`, `_tmp/wi1-final2-*.log`); no assertion was relaxed, no case was skipped, and no golden was rewritten. Four Phase/Exit checkboxes remain unchecked as watch-only residual; see `## Deferred But Adjudicated`. A scoped pass is never reported as full green.

- pass docs 20261225-1425-wi1-docs exit=0
- pass proofs 20261225-1425-wi1-proofs exit=0
- pass plan-check 20261225-1425-wi1-plan-check exit=0
- pass typecheck 20261225-1425-wi1-typecheck exit=0
- pass lint 20261225-1425-wi1-lint exit=0

`test` was executed three times under a degraded tool channel and never passed as a chain (`_tmp/wi1-close-*.log`, `_tmp/wi1-final2-*.log`, exit=1 each): failures were timeout/SIGABRT classes in `mcp.test.ts`, `shutdown.test.ts`, `office-security.test.mjs`, `split-chapters-fence-heal.test.mjs`, `runner.test.mjs:164` and `worker.test.mjs:229`; the `store.test.mjs:679` lock-takeover test passes (`ok 431` in `_tmp/wi1-chain-1.log`). No pass line is recorded for `test`.

## Closure

- dispatch audit #audit-20261225-wi1-0-a1b2c3d4 to agent-6d7a129f-4ee9-46e9-b87c-ab1e2b2d458a
- accepted #audit-20261225-wi1-0-a1b2c3d4: verification scope limited — 5/6 verify keys have legal pass lines, no pass test line, 4 Phase/Exit checkboxes unchecked and deliveryReady=false; test-key residual is watch-only residual with explicit reopening event (channel/load recovery → full test chain exit=0 → independent re-audit)
  - record-note evaluation: 新增 `docs/bugs/04-lock-takeover-ownership-confirmation-race.md`（`lock.mjs` 竞态）；不新增 lesson（时序抖动已由 `docs/lessons/06` 覆盖，受限验证遵循 `plan-authoring-and-execution.md` §When Closing 4）。

## Deferred But Adjudicated

### AUD-04 / AUD-08 / AUD-09 / AUD-12（实现层边界与资源缺陷）

- Classification: `moved to explicit successor ownership`
- Why Not Blocking Closure: 属于独立结果面（产品行为与保护面），已由 `docs/roadmaps/audit-remediation-roadmap.md` M1-WI2 及 `docs/plans/audit-remediation/2026-12-25-1200-implementation-boundary-fixes-plan.md` 承接；AUD-04 的 egress 策略变更须先获操作者批准，不在本计划越权实施。
- Successor Required: `yes`（reopening event: WI1 通过独立 closure audit 且操作者对 egress 策略给出书面裁决）

### PDF pipeline real-stack probe

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 需要 MinerU 与模型端点，属操作者环境验收面，不在本计划 8 项 finding 范围内。
- Successor Required: `no`（reopening event: 操作者按 `docs/context/project-context.md` 手动执行并留证发现新缺陷）

### Cross-repo proof reconciliation

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 需要兄弟 erp 仓 checkout，与 M1-WI1 的本地基线与门禁缺陷无依赖。
- Successor Required: `no`（reopening event: 兄弟仓可用且证明对账被纳入新任务）

### Full-chain `test` verification under degraded tool channel

- Classification: `watch-only residual`
- Why Not Blocking Closure: 受限验证裁决（用户 2026-12-25 授权）。8 项 finding 的修复已落盘且有 5 个 verify 键的 pass 行；`test` 键的 3 次失败均为高负载超时/子进程 SIGABRT（`docs/lessons/06` 同源），非审核报告 5 个具名失败复现，未见 `lock.mjs` 修复回归。按 `docs/age-guides/plan-authoring-and-execution.md` §When Closing 4 标注 "verification scope limited" 并评估残余风险，不把受限通过报为全绿；`deliveryReady` 保持 false。
- Successor Required: `yes`（reopening event: 工具通道/机器负载恢复后重跑完整 `test` 链取得 exit=0，补 `- pass test ... exit=0` 行并勾选剩余 4 个复选框，再由独立 auditor 复核）

### HTTP monolith extraction

- Classification: `optimization candidate`
- Why Not Blocking Closure: `src/http.ts` 等 4 个超限文件已有显式豁免与同步 eslint 覆盖；AUD-11 只修正门禁口径。
- Successor Required: `yes`（reopening event: 路线图稳定性收敛后单独立项并完成独立 draft review）
