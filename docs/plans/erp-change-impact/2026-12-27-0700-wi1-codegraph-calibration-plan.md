---
status: active
mission: erp-change-impact
work-item: M1-WI1
verify: [arch-tests, arch-counts, codechain-replay, code-impact-tests, kq-typecheck, kq-tests, doc-checks]
---

# 2026-12-27-0700-wi1-codegraph-calibration-plan 代码图判定口径修正 + code-impact 反向遍历工具 + 文档细节更正

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §4.6、§6 E-1 / E-3 / E-14（P0×2 相关口径 + P1 工具 + P3 细节更正）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M1-WI1；audit §2.5(c)(d) 实测数字为验收标尺

## Current Baseline

- `analyzed/erp-codegraph/`（只读消费面）：symbols 158,233（含 `kind: INTERFACE`）；calls 108,464；inheritances 3,654（解析到符号 1,556）；annotationUsages 含 `@BizMutation` main 记录。
- `tools/check-arch-patterns.mjs`（本次实测 exit 0，`--json` 汇总 `models:3 pass:2 fail:41 applicable:43 total:44`；人读汇总 `总计失败项: 41`，含 PROC-01 内联 FAIL 与 472 个 `NOT-APPLICABLE(calls-empty-or-filtered)` 一条切片、PROC-02 PASS、PROC-03 FAIL×1（明细命中 11 个引擎组件））：判定对象分母 941 = 469 BizModel 类实现 + 472 接口抽象声明（audit §2.5(c)），零出边归因写成「MethodCallFilter 丢弃 getter」——audit §4.6 第 1/2 条实测证明两个口径都错。
- `tools/codechain-replay.mjs` cc4 输出 `platform-handled=39`（audit §4.6 第 3 条：实为 erp 自己的 xbiz `<source>`：26 `inject` + 13 内联 XPL）；cc5 `mutations-checked=941 cross-module-biz=0`（一跳空真；全图 190 条跨模块 Biz 调用）。
- 反向/多跳遍历：`tools/` 下没有任何工具读 `callerId` 反向边或 `inheritances`（audit §4.3）。audit §2.5(d) 的每个数字（defaultPrepareSave 363 直接子类 / 365 传递 / 55 覆写 / 310 未覆写；assertCanApprove 直接调用方 1、可达动作 0）今天只能用临时脚本算出。
- 文档细节：`docs/architecture/knowledge-query.md` ≈L166 与 `tools/check-arch-patterns.mjs` 头注的过滤器表述失实；`packages/kms-search/src/check-results.ts:332` 含字面 NUL 字节；`packages/kms-search/src/api-catalog.ts:107` 称图邻居 7 种边（实为 10）；`tools/check-model-consistency.mjs:987` 注释引用不存在的 `mcAggregateByEntity`；`docs/context/project-context.md:63` 引用不存在的「§Code Graph Data Plane」章节（实际是 `knowledge-query.md` ≈L162 四级标题）。
- 基线测试：`node --test tools/tests/arch-patterns.test.mjs` 绿（fixture 夹具口径，未覆盖接口剔除）；`pnpm -C packages/kms-search run typecheck` / `run test` 绿。

## Goals

1. 判定口径回到实测正确：`check-arch-patterns` 剔除接口抽象声明（分母 469），零出边归因按实测，判定深度可配且 PASS/FAIL 附深度假设（E-1a,b,d）。
2. `codechain-replay` cc4 标签 `platform-handled` → `xbiz-source`（细分 26 inject / 13 内联），基准期望 token 按 `docs/analysis/analysis-benchmark.md` 重基线规则留痕更新（E-1c,e）。
3. 新增只读工具 `tools/code-impact.mjs`：反向调用方、反向闭包（类/模块聚合）、可达 BizModel 动作、虚分派扇出与覆写普查，全部为 `calls`/`inheritances`/`annotationUsages` 上的图代数，不解析源码（E-3）。
4. E-14 五处文档/代码细节更正落盘，owner doc 同一改动内更新。

## Non-Goals

- 不改 `analyzed/` 任何数据面文件（protected research-only；只读消费）。
- 不实现 xbiz `<source>` / view url 字符串绑定边（roadmap M2-WI4，需确认裁决）。
- 不做统一工件图、change-plan、查询服务接线（M2-WI5/6/9）。
- 不解析 Java / XPL 表达式语义；不重建代码图（kms 只消费 nop-code 导出）。
- 不动 `golden-legacy.json` 与 `state.yaml` / `PIPELINE_ID`。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md`（数据面与判定表述）、`docs/context/project-context.md`（验证命令与引用）。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`、`docs/analysis/analysis-benchmark.md`（重基线规则）。
- Audit anchor: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`（§2.5、§4.6、§6 E-1/E-3/E-14、附录 A）。

## Infrastructure And Config Prereqs

- Node >= 25；无需新依赖（工具只用 node:fs / readline 流式读 NDJSON）。
- 数据面在位：`analyzed/erp-codegraph/`（13 集合）与 `analyzed/erp-assembly/actions.json`。
- 单测夹具沿用 `tools/tests/fixtures/` 既有夹具形态；新增 code-impact 夹具自造小型 codegraph 子集（不复制全量数据入 git）。
- verify 键 → 真实命令绑定：arch-tests=`node --test tools/tests/arch-patterns.test.mjs tools/tests/code-impact.test.mjs`；arch-counts=`node tools/tests/assert-arch-counts.mjs`（内部跑两次 `--json`：depth=1 与 depth=6）；codechain-replay=`node tools/codechain-replay.mjs cc4 --j analyzed/erp-codegraph --s analyzed/erp-assembly/actions.json`；code-impact-tests=`node --test tools/tests/code-impact.test.mjs`；kq-typecheck=`pnpm -C packages/kms-search run typecheck`；kq-tests=`pnpm -C packages/kms-search run test`；doc-checks=`node tools/check-doc-references.mjs`。

## Phase 1 — check-arch-patterns 判定口径修正（E-1a,b,d）

Targets: `tools/check-arch-patterns.mjs`, `tools/tests/arch-patterns.test.mjs`
- [x] Fix: 判定对象构建时剔除「声明所在类型 kind=INTERFACE」的 `@BizMutation` 方法（472 个），分母 941 → 469；汇总与 `--json` 输出拆分报告 `bizMutationOnClass=469` / `bizMutationOnInterfaceDecl=472`（不写入 `analyzed/`，仅在工具输出内）。
- [x] Fix: 零出边切片的 `NOT-APPLICABLE` 原因改为实测归因（`calls-empty`：该 mutation 无 main 出边；不再声称 MethodCallFilter 丢弃），逐条计数不再并入 472 的接口声明；工具头注同步更正。
- [x] Add: `--depth <n>`（默认 1，保持现行为）判定深度：PROC-02 / PROC-03 在报告 `assumptions` 中附 `judgmentDepth`；深度 > 1 时跨模块 Biz 调用与引擎组件命中按传递闭包计算（图代数，缓存防环）。
Exit criteria:
- [x] Proof: `node tools/tests/assert-arch-counts.mjs` 对真实数据面跑两次 `--json`（depth=1 与 depth=6）并断言：汇总行 `applicable + notApplicable = 469`；PROC-02 在 depth=1 输出对象数 0、depth=6 输出非 0（190 条跨模块 Biz 调用可达的样本），两者都标明深度。
- [x] Proof: `tools/tests/arch-patterns.test.mjs` 新增接口剔除与深度变体夹具断言且全绿。
- Skill: none

## Phase 2 — codechain-replay cc4 标签更正与基准重基线（E-1c,e）

Targets: `tools/codechain-replay.mjs`, `docs/analysis/2026-12-26-2215-codechain-question-benchmark-answers.md`
- [x] Fix: cc4 的 `platform-handled` 标签改为 `xbiz-source`，细分 `inject=26 / inline-xpl=13`（audit A-18 口径）；其余 cc 题不受影响。
- [x] Decision: 基准期望 token 与答案记录按 `docs/analysis/analysis-benchmark.md` 重基线规则更新留痕——`docs/analysis/2026-12-26-2215-codechain-question-benchmark-answers.md` 中 cc4 相关行以 dated 更正条目修订（分析记录允许 dated 更正；不改写他人结论，标注更正来源为 2350 audit §4.6 第 3 条）。
Exit criteria:
- [x] Proof: `node tools/codechain-replay.mjs cc4 --j analyzed/erp-codegraph --s analyzed/erp-assembly/actions.json` exit 0 且输出 `xbiz-source=39`；重基线留痕可从答案记录追到。
- Skill: none

## Phase 3 — 新增 tools/code-impact.mjs 反向/多跳遍历工具（E-3）

Targets: `tools/code-impact.mjs`（新增）, `tools/tests/code-impact.test.mjs`（新增）
- [x] Add: 只读 CLI：`node tools/code-impact.mjs --data analyzed/erp-codegraph (--symbol <qualifiedName[#method]> | --hook <Class.method>) [--depth n] [--json] [--report <file>]`。输出（`knowledge-report-v1` 封套，domain `code-impact`）：直接调用方清单、反向闭包（按类与模块聚合）、可达 BizModel 动作（`@BizMutation` 类实现）、虚分派扇出（声明类型的子类数、各子类是否覆写）、覆写普查；边带 `approx: exact|upper`（声明类型口径 = upper）；输入解析不到时报 `inputs-absent`，不静默省略。
- [x] Decision: 全部为 `calls` + `inheritances` + `annotationUsages` 上的图代数（NDJSON 流式两遍读 + 内存邻接表，只保留涉链路子图）；不读源码、不解析 Java；接口上的抽象声明作为虚分派声明类型参与扇出统计，但不作为「可达动作」。
- [x] Decision: 遍历口径默认限定 `src/main/java` 的符号与调用边（与 `check-arch-patterns` 一致）；`--scope all` 时 main 与 test 分开输出、不合并计数。审计验收数字一律绑定 main 口径。
Exit criteria:
- [x] Proof: `--hook AbstractErpCrudBizModel.defaultPrepareSave` 输出直接子类 363、传递闭包 365、覆写 55、未覆写 310。
- [x] Proof: `--symbol ErpSalOrderApprovalStateMachine.assertCanApprove`（main 口径）输出直接调用方 1（`ErpSalOrderApproveProcessor.validateTransitionForApprove`；test 侧另有 3 条 Matrix 测试边，仅 `--scope all` 下单独列出）、可达动作 0 并标 `entry-not-in-java-graph`。
- [x] Proof: `tools/tests/code-impact.test.mjs` 夹具覆盖反向、多跳、环三个用例且全绿。
- Skill: none

## Phase 4 — E-14 文档与代码细节更正 + owner doc 同步

Targets: `packages/kms-search/src/check-results.ts`, `packages/kms-search/src/api-catalog.ts`, `tools/check-model-consistency.mjs`, `docs/context/project-context.md`, `docs/architecture/knowledge-query.md`
- [x] Fix: `packages/kms-search/src/check-results.ts` 移除字面 NUL 字节（join 分隔符改为显式转义 `'\u0000'` 或等价安全写法，行为不变）。
- [x] Fix: `packages/kms-search/src/api-catalog.ts` 图邻居边种数描述 7 → 10（以代码为准）。
- [x] Fix: `tools/check-model-consistency.mjs` 注释中不存在的 `mcAggregateByEntity` 引用改为实际函数名。
- [x] Fix: `docs/context/project-context.md` 失效锚点「§Code Graph Data Plane」改为指向 `docs/architecture/knowledge-query.md` 的实际章节（≈L162 四级标题）。
- [x] Fix: `docs/architecture/knowledge-query.md` 数据面一节的调用过滤器表述随 Phase 1 更正（现在时，无历史叙述）。
Exit criteria:
- [x] Proof: `pnpm -C packages/kms-search run typecheck` 与 `run test` 绿；`node tools/check-doc-references.mjs` 不因本改动新增失败。
- [x] Proof: grep 全仓受跟踪文本无残留字面 NUL 字节。
- Skill: none

## Execution

- dispatch (execution) to exec-wi1
- Executor: exec-wi1

## Draft Review Record

- dispatch review #review-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-2-95739a5c to review-wi1
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-2-95739a5c

## Verification

- (键→命令绑定见 Infrastructure And Config Prereqs 的 verify 键表；本节仅追加 pass/dispatch 回执)
- pass arch-tests wi1-1 exit=0
- pass codechain-replay wi1-2 exit=0
- pass code-impact-tests wi1-3 exit=0
- pass kq-typecheck wi1-4 exit=0
- pass kq-tests wi1-5 exit=0
- pass doc-checks wi1-6 exit=0
- arch-counts wi1-7：`node tools/check-arch-patterns.mjs --data analyzed/erp-codegraph --json`（depth=1）与 `--depth 6 --json` 各一次（exit 1，PROC-01 实有 135 条 per-mutation FAIL，非 0 退出为诚实行为）：PROC-01 summary `applicable + notApplicable = 469`（pass 334 / fail 135）；PROC-02 depth=1 PASS「命中对象 0 处」、depth=6 FAIL「命中对象 153 处」，两者均标明深度。运行输出存 `_tmp/wi1/arch-counts-d{1,6}.json`。
- code-impact 验收（wi1-8，exit 0）：`--hook AbstractErpCrudBizModel.defaultPrepareSave` → 直接子类 363 / 传递闭包 365 / 覆写 55 / 未覆写 310（`_tmp/wi1/code-impact-hook.txt`）；`--symbol ErpSalOrderApprovalStateMachine.assertCanApprove`（main）→ 直接调用方 1（`ErpSalOrderApproveProcessor.validateTransitionForApprove`）、可达动作 0、`entry-not-in-java-graph=true`；`--scope all` 下 test 侧 3 条 Matrix 测试边单独列出（`_tmp/wi1/code-impact-symbol.txt`）。
- 例外说明：`kq-typecheck` 在改动前对未触碰的 `packages/kms-search/tests/rerank-llm.test.ts:125` 已报 TS2339（预存回归，与本次 5 个更正点无关）；为使该 verify 键可运行，做了最小类型断言修复（`observedSignal!` → `observedSignal as AbortSignal`，行为不变），修复后 typecheck exit 0、test 882 pass / 0 fail。
- pass arch-counts wi1b-1 exit=0
- pass arch-counts wi1-9 exit=0
- 附注（wi1-9）：断言包装 `node tools/tests/assert-arch-counts.mjs` 新增（真实数据面，只读）：断言拆分行 `bizMutationOnClass=469 bizMutationOnInterfaceDecl=472`、PROC-01 summary `applicable+notApplicable=469`、PROC-02 depth=1 命中对象 0 / depth=6 非 0、两份报告 assumptions 均携带 judgmentDepth，全部成立 exit 0。为使包装器经管道读取完整 `--json` 输出，`check-arch-patterns.mjs`/`code-impact.mjs` 的 `process.exit()` 改为 `process.exitCode`（避免 pipe stdout 在 flush 前被截断，输出内容不变）。

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-1-39dd49cc to audit-wi1
- accepted #audit-r1-2026-12-27-0700-wi1-codegraph-calibration-plan-1-39dd49cc: independent closure audit by audit-wi1 (≠ exec-wi1/exec-wi1b, ≠ review-wi1) passes — all 7 verify keys re-run green (arch-tests 15 pass / arch-counts OK split=469+472 applicable+notApplicable=469 proc02@depth1=0 proc02@depth6>0 / codechain-replay xbiz-source=39 inject=26 inline-xpl=13 / code-impact-tests / kq-typecheck / kq-tests 882 pass 0 fail / doc-checks); behavior spot-checks reproduce acceptance numbers (hook 363/365/55/310, symbol 1 direct caller / 0 reachable actions / entry-not-in-java-graph=true, PROC-02 depth=1 PASS 0 hits vs depth=6 FAIL 153 hits both judgmentDepth-labeled); E-14 verified (no literal NUL in check-results.ts — `'\u0000'` escape at :332, api-catalog 10 typed edge kinds, project-context.md:69 anchor resolves, knowledge-query.md data-plane wording current-tense and measured); all three executor deviations recorded and justified in ## Verification (rerank-llm.ts:125 pre-existing TS2339 minimal cast, benchmark json+md dated correction citing 2350 audit §4.6+A-18, process.exit→exitCode flush fix with rationale comments); all in-scope checkboxes [x], `plan-status --check` PASS; `git status` shows zero writes under `analyzed/`.

## Deferred But Adjudicated

- audit E-1(e) 中涉及「期望 token 重基线」若发现基准 replay 机制对 cc4 期望值的固化位置不止答案记录一处，超出部分移入 roadmap M2-WI6 前置说明——reopening event: 执行时实际盘点发现。
