---
status: active
mission: nop-platform-proof-completion
work-item: M6-WI14
verify: [wf-task-test, wf-full-baseline, task-full-baseline, regression-selftest, regression-cli, doc-refs, doc-timeliness]
---

# 2026-12-20 WI14 wf/task 检查器语义级升级（四态全量）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI14)。
> Owner: `docs/design/fsm-proof-toolchain.md` §8（四态）、§5（WI8 约束登记）、§3。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI14——wf 侧 join waitStepNames(缺省图依赖自动分析)/splitType 配平、on-signal↔waitSignals 对账、assignment 完整性;task 侧 graphMode DAG 无环、choose/if 完全性、retry/allowFailure/补偿对齐、persistVars+saveState 恢复一致性;每条不变式先经 WI8 差分确认才允许 FAIL;全量 88 xwf + 162 task.xml 按 WI4 四态口径报告。
- 代码路由：`tools/wf-check.mjs`、`tools/task-check.mjs`（改造+四态接线）、`tools/fsm-lib/report.mjs`（复用）、`tools/tests/`（单元+全量基线）、设计权威 §5/§8 口径登记、`docs/logs/2026/12-20.md`。
- 依据：wi14-research 报告（/tmp/wi14-baseline-report.md 的结论已核入 Baseline；明细清单不在仓）。

## Infrastructure And Config Prereqs

- 语料枚举：census walkFiles 同款递归（排除 target/_dump/_tmp;禁用 find——BSD find 对 entropy 全仓返回 0 的异常已在研究实证）；语料 = xwf 88（erp 4 + entropy 84）+ task.xml 163（erp 0 + entropy 163,含 1 个 0 字节文件）。
- **roadmap"162"口径**：WI6 已裁 roadmap 数字不动;报告按 163 文件登记（0 字节文件计 load-failure finding,不静默跳过）。
- entropy 仓只读；xdef schema 文件两 checkout 均不存在——属性名权威 = 语料归纳,登记为口径限制。

## Current Baseline（2026-12-21 实测，研究报告带行号）

- **三处假覆盖（实测）**：T2 读 root attr graphMode/firstStep/enterSteps/exitSteps——真实语料 root 上 0 处,真实形态是 `<graph name enterSteps exitSteps>` 步骤元素（11 文件）;T6 读 maxRetry/retryTimes——真实 attr 是 `maxRetryCount`（5 处,含一例 -1）;T7 读 root defaultSaveState——真实是 step 级 saveState（4 文件 5 处;root defaultSaveState 1 文件与之共存,其 root 无 input,现检查仍 0 触发）。三者对真实语料恒不触发。
- **wf 全量实跑**：exit 1,findings=168（P1=42/P2=57/P4=60/W2=4/W3=5）——159 处图性质 FAIL 高度疑似 join 不建模导致的假阳性（join 使状态在图上多入口,现建图按线性处理）,需归因三分类（真缺陷/假阳性修正/待差分）。
- **task 全量实跑**：exit 1,崩溃文件=零字节 throttle-01/v1.task.xml（任一枚举位置都会裸崩,已剔除后单文件复验;processed 数随枚举序变化）（L204 无 try/catch,与"退出 2=IO 错误"头注不符）;剔除后 162 文件 findings=152（T4=36/T5=115/T1T3=1）。
- **WI8 约束现状**：§5 登记状态 ①③ harness-pending（WI8 交付）;新不变式无差分确认 → 首版不得 FAIL。
- 四态接线：fsm-check 已接 report.mjs（零模型 exit 非 0 契约在位）;wf/task-check 仍裸文本 + exit(findings?1:0),无 parse-error 通道。
- 语料 schema 实测：join(name/joinType=and|or/waitStepNames/allowReject/specialType=co-sign)14 处;splitType 在 transition（26 文件,and=全评/or=首匹配）;waitSignals 仅 1 文件,**on-signal 发出面语料 0 处**;assignment/actors 220 处;choose=decider+case match;allowFailure/compensation/persistVars 语料 0 处。

## Goals

- **设计权威口径登记（先于实现）**：§5 增 WI14 新不变式登记条目（状态 = harness-pending,转移纪律沿用）;**首版 FAIL 封顶为 WARN**（fsm-check --methods 未配置降 WARN 先例）——新不变式与重归因后的图性质在 WI8 differential-green 前输出 WARN,不计 summary.fail 与退出码;四态封闭集不扩。§8 补 load-failure finding 形态（parse 失败 = 每模型 FAIL 项,不静默）。
- **wf-check 改造**：join 建模修正（join 节点作为多入边汇聚点重建图,消除 159 假阳性——归因三分类后:假阳性修正计 PASS 修复、真缺陷保持 FAIL、无法判定转 WARN）。**真缺陷 vs 待差分机械判据（钉死）**：修正后图上的 control 图性质（P1/P2/P4）与 T2 DAG 无环按 §6"对给定图精确"可 FAIL;凡判定依赖未差分的 wf 运行时语义（join 缺省 waitStepNames 图依赖推导、splitType and/or 与多出边组合、STEP_RESULTS 跨步骤作用域）一律 WARN/NOT-APPLICABLE;新不变式首版 WARN：join waitStepNames 缺省图依赖自动分析（缺省=按图依赖推导并与显式值对比,不一致 WARN）、splitType 配平（and/or 语义与多出边组合 WARN 提示）、on-signal↔waitSignals 对账（语料 0 发出面 → NOT-APPLICABLE(no-signal-emitters)）、assignment 完整性（actors/assignment 引用 vs 声明,WARN）。
- **task-check 改造**：T2 重写为真实 `<graph>` 元素形态（enterSteps/exitSteps/firstStep 引用 + DAG 无环判定——有环 FAIL 属图性质精确判定,非新不变式,允许 FAIL）;choose/if 完全性（decider+case match 首匹配遮蔽复用 §6 先例,WARN）;T6 修 maxRetryCount（负数 WARN）;allowFailure/compensation 对齐（语料 0 → NOT-APPLICABLE(not-in-corpus)）;persistVars+saveState 一致性（step 级,WARN）;0 字节/parse 失败 → load-failure finding（exit 契约:存在 load-failure 即 exit 1）。
- **四态接线**：wf/task-check 逐模型 checks[] → buildReport(domain 'wf-check'/'task-check') → renderReport + exitCode（零模型 exit 非 0;WARN 不计失败）。
- **全量基线**：`wf-full-baseline`/`task-full-baseline` 断言（models=88/163 + FAIL 集合等值,erp-full-baseline 先例）——把全量语料判定固化为漂移即红 guard。

## Non-Goals

- 不做 ①③ 层差分执行（harness-pending 维持）;新不变式升级 FAIL 留待 differential-green 后另行裁决。
- 不修 entropy 语料本身的缺陷（只登记）;不做 xwf/task 的 knowledge 登记（WI15 Deferred 已裁）。
- 不动 fsm-check/evaluator（WI9 面）;self-test 合成 fixture 保留并按新语义适配。

## Verification Commands

- `wf-task-test` = `node --test tools/tests/wf-task-checks.test.mjs`(new;单元:join 建图/新不变式 WARN 封顶/T2 graph 元素/choose 遮蔽/load-failure/四态 summary)。
- `wf-full-baseline` = `node tools/tests/wf-full-baseline.mjs`(new;全量 88 断言)。
- `task-full-baseline` = `node tools/tests/task-full-baseline.mjs`(new;全量 163 断言)。
- `regression-selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`。
- `regression-cli` = `node --test tools/tests/checker-cli.test.mjs`。
- `doc-refs` / `doc-timeliness` = 现行两脚本。

## Phase 1 — 设计权威口径登记

Targets: `docs/design/fsm-proof-toolchain.md`

- [x] (Add) §5 WI14 新不变式登记条目（harness-pending,WARN 封顶转移纪律）;§8 load-failure finding 形态;§3 wf/task 接线状态句（先于实现）。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Phase 2 — wf-check 改造

Targets: `tools/wf-check.mjs`, `tools/tests/wf-task-checks.test.mjs`(new), `tools/tests/wf-full-baseline.mjs`(new)

- [x] (Fix) join 建模修正 + 159 假阳性归因三分类（逐类结果登记 plan）。fixture 落 `tools/tests/fixtures/wf-failset-baseline.json`;FAIL 行格式须与 failset-equality parseFailPairs 兼容（否则基线脚本自带解析,钉死选择）。
- [x] (Add) 新不变式 WARN 版四条 + 四态接线（domain 'wf-check'）。
- [x] (Proof) 单元测试 + 全量基线固话（88 断言 + FAIL 集等值）。
- [x] Exit: `wf-task-test`、`wf-full-baseline`、`regression-selftest` 过。

## Phase 3 — task-check 改造

Targets: `tools/task-check.mjs`, `tools/tests/wf-task-checks.test.mjs`, `tools/tests/task-full-baseline.mjs`(new)

- [x] (Fix) T2 重写真实 `<graph>` 形态 + DAG 无环（FAIL）;T6 maxRetryCount;T7 step 级 saveState;0 字节 load-failure 通道。
- [x] (Add) choose/if 完全性、allowFailure/compensation N-A、persistVars WARN——新不变式 WARN 封顶;四态接线（domain 'task-check'）。fixture 落 `tools/tests/fixtures/task-failset-baseline.json`（parseFailPairs 兼容同上）。
- [x] (Proof) 单元测试 + 全量基线固话（163 断言,含 0 字节 load-failure）。
- [x] Exit: `wf-task-test`、`task-full-baseline`、`regression-selftest`、`regression-cli` 过。

## Phase 4 — 收口

Targets: `docs/logs/2026/12-20.md`, `docs/design/fsm-proof-toolchain.md`

- [x] (Add) 日志 WI14 条目（全量统计、假阳性归因三分类结果、WARN 封顶口径、基线指纹）;设计权威 §3 实现状态句。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi14-executor
- Phase 2 归因三分类登记（修复前后全量对比实跑，逐类证据见 docs/logs/2026/12-20.md WI14 条目）：
  - 假阳性修正（FAIL→clean）：61 文件 / 159 项。根因三类：join+flow 未注册为图节点（14 处 join）；ref-action 间接出边漏读（112 处 ref→根级 actions，悬空 0）；x:extends 子模型未合并（2 文件依赖 base oa.xwf 的 start）。
  - 真缺陷（保持 FAIL）：4 文件 / 5 项 = errDupRef(P1)、errNotEndable(P2+P4)、errUnknownStart(W2)、errUnknownToStep(W3)，全部为 entropy 侧故意注入缺陷文件。
  - 待差分（WARN/N-A 通道）：N1 join waitStepNames 推导 ×11、N2 splitType=or 多目标 ×3（含根级 actions 面）、N4 assignment ×0 触发、N3 on-signal↔waitSignals 全量 NOT-APPLICABLE(no-signal-emitters/no-wait-signals)、N5 independent 分支 ×1（loop/v1.xwf P4 豁免）。
- fixture 解析选择（钉死）：FAIL 行格式与 failset-equality parseFailPairs 兼容，但两基线脚本自带 parseFailPairsFullPath、对账键 = 仓内全路径（64 个 FAIL task 模型 basename 去重仅 25，basename 对会错误折叠——这是弃用 parseFailPairs 的实测依据）。

## Verification

- 实跑结果（2026-12-21，worktree；全部来自 docs/context/project-context.md 体系内命令）：

| verify 键 | 命令 | 退出码 | 结果 |
| --- | --- | --- | --- |
| wf-task-test | `node --test tools/tests/wf-task-checks.test.mjs` | 0 | 17 pass / 0 fail（join 建模、WARN 封顶、T2 graph、choose 遮蔽、load-failure、四态 summary、mergeDelta 合并、findCycle 变异） |
| wf-full-baseline | `node tools/tests/wf-full-baseline.mjs` | 0 | files=88 findings=5 warns=15 loadFailures=0，FAIL 集 5 对逐条命中 fixture |
| task-full-baseline | `node tools/tests/task-full-baseline.mjs` | 0 | files=163 findings=77 warns=18 loadFailures=1（0 字节 throttle-01/v1.task.xml），FAIL 集 77 对逐条命中 fixture |
| regression-selftest | `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test` | 0 | task 6 pass + wf 3 pass |
| regression-cli | `node --test tools/tests/checker-cli.test.mjs` | 0 | 10 pass / 0 fail |
| doc-refs | `node tools/check-doc-references.mjs` | 0 | 81 active docs |
| doc-timeliness | `node tools/check-doc-timeliness.mjs` | 0 | 69 docs，无违例 |
| WI8 守卫门 | `node --test tools/tests/xlang-semantics-table.test.mjs` | 0 | 4 pass / 0 fail（保持绿） |
- 基线指纹：wf fixture sha256 `815990c9b70c891ba0acf794879500631e55d6d4d66df38163241db63f38f583`（5 对，models=88/failCount=5/warns=15/loadFailures=0）；task fixture sha256 `ece8f2fdb390e4fe2dbb7a9c97a7bff6d2e857294063279a1f72aef8c8a777c7`（77 对，models=163/failCount=77/warns=18/loadFailures=1）。
- 全量统计与归因三分类表：见 Execution 节登记与 `docs/logs/2026/12-20.md` WI14 条目。
- 偏差说明：修复实际涉及 join/flow 节点注册、ref-action 间接边、x:extends mergeDelta 合并三类建模缺口（超出计划"join 不建模"单一预判，归因按修复前后全量对比重新实测）；to-assigned/to-empty 与 independent 按"活出口/豁免"WARN 侧保守处理（避免 FAIL 依赖未差分运行时语义）；task T5 STEP_RESULTS 78 项按机械判据转 WARN（基线 152→77）；task 语料实测 163（含 0 字节），roadmap"162"数字不动（WI6 已裁）；xdef schema 权威缺失维持语料归纳口径。

- payload 8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d base=e724f355eee014acbf2ce1768f90b7e29257cc71 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi14-wf-task-upgrade-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/task-check.mjs","tools/tests/fixtures/task-failset-baseline.json","tools/tests/fixtures/wf-failset-baseline.json","tools/tests/task-full-baseline.mjs","tools/tests/wf-full-baseline.mjs","tools/tests/wf-task-checks.test.mjs","tools/wf-check.mjs"]
- pass wf-task-test 20261221-wi14-1 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass wf-full-baseline 20261221-wi14-2 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass task-full-baseline 20261221-wi14-3 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass regression-selftest 20261221-wi14-4 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass regression-cli 20261221-wi14-5 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass doc-refs 20261221-wi14-6 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d
- pass doc-timeliness 20261221-wi14-7 exit=0 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi14-wf-task-upgrade-plan-1-81396a80 to wi14-auditor
- accepted #audit-20261221-2026-12-20-wi14-wf-task-upgrade-plan-1-81396a80 payload=8ab974313cb395eef1befa5d8b0068720d8a4456e2f113448a60ea83e105b67d ownership=whole-files
  - 审计者 subagent `wi14-auditor`：11 路径恰为 diff 面、fsm-check/evaluator/census 零改动；WARN 封顶核验（N1–N5 仅 extraLines 渲染,summary.fail 只计真 FAIL+load-failure,单测含反例断言）；复跑全绿（七键 exit 0 + census 独立枚举全量直跑统计逐项一致）；payload 复算一致；fixture sha 指纹实测一致；四项偏差（三类建模缺口归因、STEP_RESULTS 重分类、全路径对账键、maxBuffer 健壮性）逐条裁决合规。

（待审计后填写）

## Deferred But Adjudicated

- 新不变式 FAIL 升级：待 WI8 ①③ differential-green,另立裁决。
- entropy 语料缺陷（S FAIL 等）修复：登记不修（语料属 entropy 仓）。
- xdef schema 权威缺失：属性名口径 = 语料归纳（登记为限制;若 entropy 后续发布 schema,对账 reopen）。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi14-wf-task-upgrade-plan-1-c240c543 to wi14-reviewer
- 2026-12-20：iteration 1，共识 pass #review-20261221-2026-12-20-wi14-wf-task-upgrade-plan-1-c240c543
  - 评审人 subagent `wi14-reviewer`（全量实跑复核:88 xwf findings=168、163 task 含 0 字节裸崩、三处假覆盖 0 触发、join 14/splitType 62 处 26 文件/waitSignals 1/on-signal 0 均证实）。accept 附 4 条非阻塞修订（T7 数字校准、task 崩溃文件表述、真缺陷 vs 待差分机械判据钉死、fixture 路径与 parseFailPairs 兼容）已全部落实。
