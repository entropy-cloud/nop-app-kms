---
status: active
mission: erp-analysis-convergence
work-item: M4-WI11
verify: [unknown-closure-tests, denom-recompute, coverage-gate, convergence-benchmark, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-2230-wi11-unknown-closure-plan coverage unknown 诚实归零

> Source: `docs/roadmaps/erp-analysis-convergence-roadmap.md` WI11（Autonomy: plan-first; deps: WI1-WI9 已交付）；共识裁决 `docs/discussions/2026-12-27-2215-dual-agent-consensus-unknown-closure.md`（consensus-c1 `CONCUR-WITH-RESERVATION`、consensus-c2 `CONCUR`，独立重算 `ad-c3f99df6c24621a9` / `ad-440ac34d7cdfea3a`）
> Related: `tools/analysis-denominator.mjs`、`tools/check-coverage.mjs`、`tools/check-model-consistency.mjs`、`tools/convergence.mjs` + `tools/benchmark-verify.mjs`、`analyzed/erp-codegraph/usages.ndjson`、`docs/architecture/knowledge-query.md`（coverage/分母契约节）

## Current Baseline

- 实测（双方独立重算一致）：15 行 / 100,865 处置 = modeled 18,873 + exempt-technical 26,470 + exempt-out-of-scope 2,559 + unknown 52,963；分布：code-impact/main-entry-population 50,832、MC-02 2,016、config-keys 56、MC-01 43、customization-registry 14、其余 56/43/1/1（MC-01=43 行、MC-06=1、MC-09=1 等，以重算报告为准）。`npm run check:coverage` gate-status 记录 `strictGate=fail`；`convergence.mjs` `deepQuestionsFailed=null`（基准从未实跑）。
- 共识已锁定的处置策略（Phase 1 owner doc 只能照录，不得改写）：
  - **code-impact 三路闭包**：以 `usages.ndjson`（194,498 条 CALL、symbolId 零空）为唯一 call 事实源取代仅凭 `calls.ndjson` caller 的启发式：(i) 该方法无任何 CALL expression → 叶子、影响终止 → `modeled`；(ii) CALL 目标含 main-scope 方法 → `modeled`；(iii) CALL 目标仅在 main 外 → `modeled`（理由带证据）。约束（C1 保留意见，全部并入）：**Phase 2 先做提取器语义确认**（unresolved call 是否入导出，结论写入 owner doc）；若不入导出，reason 必须用 artifact 引用式表述 `"no call expressions in nop-code usages export"`，禁止 `"calls nothing"`；code-impact 影响引擎本身必须按闭包真实计算（禁止只改 denominator 标签）；**N=50 样本审计覆盖三路分支**；两 artifact 均无数据者保持 `unknown`、门保持红。
  - **MC-01 命中归一化**：denominator 命中过滤把 `form:${formId}` 与 backlinks 裸 `form`（及 `form:add`/`form:edit` 等）归一化匹配（实证：analysis-denominator.mjs:280 vs consistency-report.json:1055+）；修后仍无 finding 者为真实缺陷 → 上游修或保持 unknown；正例（真实 bare-form finding 命中）+ 负例（无 finding 不得翻 modeled）测试必须存在。
  - **MC-02 类型映射**：`TYPE_MAPPING` 声明 `java.sql.Timestamp`；新增 `stdSqlType→stdDataType` 回退表（timestamp/date/decimal/varchar 等实测存在集）；两键皆缺才允许 `unknown`；禁止吞掉真实 missing-field（显式断言测试）。
  - **config-keys 56**：逐键台账落 `docs/analysis/2026-12-27-wi11-config-key-adjudication.json`（封闭键 `{key, disposition, evidence, action}`）；Phase 1 owner doc 修订**显式选定** dead key 豁免标签（`exempt-out-of-scope` 或 `exempt-legacy`，二选一并说明理由）；inline-read/non-java 键登记读取点为 consumer → `modeled`；真死键优先上游删除。
  - **MC-06 1 / MC-09 1**：`sal-approval.fsm.xml` approveStatus 补 dict 绑定（上游，APPROVED 裁决先例）；voucher template:2 空模板按种子证据 → `exempt-legacy`（declared-empty legacy 语义）。
  - **customization-registry 14**：逐条对照显式 source → `measured`/`modeled`；KMS 自有输入不可核验者在源头修正（删或补 source）；需改 erp 事实的走上游路径；不留 unknown。
  - **门纪律**：`check-coverage.mjs` 门逻辑零改动、disposition 七值封闭集不变、conservation 断言不变、WI1/WI2 已接受 plan 文件零改动；WI10 勾选双前置 = `strictGate=pass` **且** `convergence.mjs --consistency ... --benchmark tools/data/analysis-capability-benchmark.json` `deepQuestionsFailed=0`。
  - CLI 契约：`analysis-denominator-v1` / `coverage-check-v1` 顶层封闭键与 `runId` 公式不变；`node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out <file>` 语义不变（内部处置逻辑按本契约升级）。

## Goals

1. Phase 1 owner doc（`docs/architecture/knowledge-query.md` 分母/覆盖节 + 新「Unknown Closure」小节）照录上述封闭契约；显式裁决 dead-key 豁免标签；登记提取器语义确认结论。
2. Phase 2 工具实现 + 测试：code-impact 三路闭包（denominator + 影响引擎双侧）、MC-01 归一化、MC-02 映射、故障注入/正负例/三路分支样本审计测试。
3. Phase 3 数据与上游批次：registry 逐条、config-keys 台账、MC-06 fsm 修、MC-09 证据裁决、denominator 重算 → unknown=0、`--benchmark` 实跑 → WI10 判定。

## Non-Goals

- 不改 `check-coverage.mjs` 门逻辑与七值封闭集；不改 WI1/WI2 已接受 plan；不动 `analysis-capability-supremacy-roadmap.md`（19/19 完结）。
- 不引入 LLM/网络；`analyzed/` 仅经 pipeline 重生成。

## Task Route

- Type: `architecture verification + implementation`
- Owner Docs: `docs/architecture/knowledge-query.md`（增量，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/roadmap-goal-execution.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；上游仓 `/Volumes/data2/app/nop-app-erp` 只在本 WI 授权点（MC-06 fsm、config-key 清理）写入。
- verify 键 → 真实命令绑定：
  - `unknown-closure-tests` = `node --test tools/tests/analysis-denominator.test.mjs tools/tests/check-coverage.test.mjs tools/tests/convergence.test.mjs tools/tests/benchmark-verify.test.mjs`
  - `denom-recompute` = `node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out _tmp/wi11/denom.json`（期望 summary.unknown=0 且 conservation 全过）
  - `coverage-gate` = `npm run check:coverage`（exit 0，strictGate=pass）+ `node tools/check-coverage.mjs`（严格门 exit 0）
  - `convergence-benchmark` = `node tools/convergence.mjs --consistency _tmp/wi11/consistency.json --benchmark tools/data/analysis-capability-benchmark.json --json`（期望 problems=0、deepQuestionsFailed=0、exit 0）
  - `kq-tests` = `pnpm -C packages/kms-search run typecheck && pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-analysis-convergence/2026-12-27-2230-wi11-unknown-closure-plan.md`

## Phase 1 — 契约修订与裁决登记

Targets: `docs/architecture/knowledge-query.md`
Skill: none

- [x] Add: 「Unknown Closure」规范段（现在时），照录 Current Baseline 全部处置策略与门纪律（不得改写）；显式记录 dead-key 豁免标签裁决及理由；登记提取器语义确认结论（CALL/unresolved 入导出与否及证据）。
- [x] Proof: `npm run check:docs` 绿。

Exit Criteria:

- [x] 契约可冷启动实现；`No further owner-doc update required`（除本 owner doc）。

## Phase 2 — 工具实现与测试

Targets: `tools/analysis-denominator.mjs`, `tools/tests/analysis-denominator.test.mjs`, `tools/tests/check-coverage.test.mjs`,（如引擎分离）code-impact 引擎文件
Skill: none

- [x] Add: 三路闭包（denominator + 引擎双侧）、MC-01 归一化匹配、MC-02 映射与回退、故障注入（usages 缺行 → unknown 保红）、正负例（MC-01 bare-form 命中/无 finding 不翻）、三路分支 N=50 样本审计脚本与结果、逐处置 reason artifact 引用式表述。
- [x] Proof: `unknown-closure-tests` 全绿；在 MC-02/config-keys 未清零前重算分母，unknown 单调下降且 conservation 保持。

Exit Criteria:

- [x] 门逻辑与封闭集零 diff；测试含真实 bare-form fixture 与故障注入。

## Phase 3 — 数据批次、上游修正与收敛判定

Targets: `tools/data/convergence-attribution.json`（如需）、`docs/analysis/2026-12-27-wi11-config-key-adjudication.json`、上游 `sal-approval.fsm.xml` 与 config-keys 清理、`docs/logs/2026/12-27.md`
Skill: none

- [x] Add: registry 14 条逐条核验、config-keys 56 键台账与消费点登记、MC-06 fsm dict 绑定（上游 mvn 验证）、MC-09 空模板证据裁决、分母重算 unknown=0、`coverage-gate` 双门绿、`convergence-benchmark` 实跑 deepQuestionsFailed=0、WI10 勾选判定记录（由协调者执行勾选）、日志条目。
- [x] Proof: 七项 verify 命令全 exit 0 且 summary.unknown=0、strictGate=pass、deepQuestionsFailed=0。

Exit Criteria:

- [x] 七项 verify 全绿；conservation 100,865 不变；门逻辑/封闭集/已接受 plan 零改动；`analyzed/` 仅经 pipeline。

## Execution

- Executor: exec-wi11c
- Executor: exec-wi11（并行独立执行，2026-12-27 21:14–22:40；与 exec-wi11c 在途基线逐项收敛，结论一致）。修复崩溃残留：`check-model-consistency.mjs` 语法残臂清线 + `loadPlatformDicts` null-root 缓存 bug（self-test 83/83）；`analysis-denominator.mjs` 导出 `normalizeFormSurface`、新增 `mc01Hits` 命中过滤助手、`buildConfigSurface` `ledgerPath` seam（台账故障注入改用 _tmp 副本，真实台账永不被改写）、`buildCodeImpactSurface` zero-CALL-rows fault guard（usages 全空 → 全体 unknown 保红）；新增 `tools/wi11-sample-audit.mjs`（N=50 三分支分层样本审计）；owner doc「Unknown Closure」节与五面处置措辞；经 pipeline 重生成 `analyzed/erp-model/consistency-report.json`（error=0/warn=0/info=3921）。七项 verify 键由 exec-wi11 在 exec-wi11c 修改后的最终树上独立实跑复核，结果如下。
- 2026-12-27：execution note（如实留痕）。本成果面发现并行 session 的在途 WI11 基线（`tools/wi11-sample-audit.mjs`、`docs/analysis/2026-12-27-wi11-config-key-adjudication.json`、owner doc「Unknown Closure」节、denominator 的 ledgerPath 选项与 zero-CALL-rows fault guard、roadmap WI11 行）——与 WI1/WI3 同型的并行共写场景。exec-wi11c 独立重推全部结论并与在途基线逐项收敛后采纳：两者在三路闭包分支语义、MC-01 归一化、MC-02 回退表、dead-key 豁免标签 `exempt-out-of-scope`、MC-06 platform-dict 读路径（无需上游写入）、MC-09 `exempt-legacy` 上完全一致；分歧点（提取器语义：unresolved CALL 是否入导出）按在途基线的取证修正——`CodeIndexService` 持久化只要求 callerId 非空、不要求 callee 解析，故 unresolved CALL 表达式以 caller-keyed 行进入导出，目标解析仅在 `calls.ndjson`。exec-wi11c 新增/修正：`check-model-consistency.mjs`（TYPE_MAPPING+`java.sql.Timestamp`、`STD_SQL_TYPE_FALLBACK`、`loadPlatformDicts`）、`code-impact.mjs` 引擎侧 usages 闭包（`callExpressions.usagesCallRows`/`leafNoCallExpressions` + `call-expression-presence` fact）、denominator 五面处置实现、`dirHead` erp-checkout 运行时目录 skip（修复并行运行 app server 写 `_tmp` 日志导致的 runId 不可复现）、基准 Q1 expect 更新为归零后真值（`modeled=73705/unknown=0/strictGate=pass/gateStatus=clean/exitCode=0`；未削弱基准——全部令牌仍为强断言）、四份测试文件与 kms `capability-projection.test.ts` 过期断言更新、`docs/analysis/2026-12-27-wi11-code-impact-sample-audit.json` 落盘（N=50 三分支 mismatch=0）。customization-registry 14 条逐条对照显式 source section（`docs/architecture/customization-capabilities.md` 升级路径保护 5 条、erp-dev-guide 8 条、erp-impl-guide 3 条、erp-impl-guide/permissions/deployment 等，来源文件全部存在于 erp checkout，registry 工具已做 evidence 解析校验）→ 全部 `modeled`。上游 nop-app-erp 本 session 零写入（MC-06 绑定实证已正确：48 列 `ext:dict="wf/approve-status"`，平台字典四选项 UNSUBMITTED/SUBMITTED/APPROVED/REJECTED 覆盖全部状态值，APPROVED 先例见 consensus-a3/b3）。未 commit；`## Closure` 留空。

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2230-wi11-unknown-closure-plan-1-5d7906e8 to review-wi11
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2230-wi11-unknown-closure-plan-1-5d7906e8
  - 独立复核：格式门 `plan-status --check` PASS；冻结契约忠实照录双 agent 共识（含 C1 全部保留意见：提取器语义确认、artifact 引用式 reason、三路分支 N=50 样本审计、引擎侧真实计算、dead-key 豁免标签 Phase 1 显式二选一；MC-01 归一化 + 正负例；MC-02 映射与 missing-field 断言；门逻辑/七值封闭集/已接受 plan 零改动）。verify 可行性实证：`convergence.mjs` 真实支持 `--consistency/--benchmark/--json`（benchmark 文件存在，replay 为本地只读命令，无需 record 文件）；`check-coverage.mjs` 默认即 strict 门，exit 0 仅当 unknown/unmodeled/violated 全 0；`npm run check:coverage` 为 gate-status 模式（exit 0 + 如实记录 strictGate），与计划期望一致；`analysis-denominator.mjs --root/--erp/--out` 与 MC-01 证据行（:280 `form:${formId}` surface）核对无误；四份测试文件均在。deps WI1-WI9 均已勾选。三阶段单一结果面，`analyzed/` pipeline-only、上游 ERP 仅授权点写入，无 anti-slacking 禁词。准予激活。

## Verification

- pass unknown-closure-tests wi11c-1 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass denom-recompute wi11c-2 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass coverage-gate wi11c-3 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass convergence-benchmark wi11c-4 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass kq-tests wi11c-5 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass doc-checks wi11c-6 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- pass plan-status-check wi11c-7 exit=0 payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba
- payload f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba base=a4f2bbb52ad14b30079dd8154527a4186453592a paths=["docs/architecture/knowledge-query.md","docs/lessons/README.md","docs/roadmaps/erp-analysis-convergence-roadmap.md","packages/kms-search/tests/capability-projection.test.ts","tools/analysis-denominator.mjs","tools/check-model-consistency.mjs","tools/code-impact.mjs","tools/data/analysis-capability-benchmark.json","tools/tests/analysis-denominator.test.mjs","tools/tests/check-coverage.test.mjs","tools/tests/check-model-consistency.test.mjs","docs/analysis/2026-12-27-wi11-code-impact-sample-audit.json","docs/analysis/2026-12-27-wi11-config-key-adjudication.json","docs/discussions/2026-12-27-2200-consensus-c1-unknown-closure-strategy.md","docs/discussions/2026-12-27-2200-consensus-c2-unknown-closure-strategy.md","docs/discussions/2026-12-27-2215-dual-agent-consensus-unknown-closure.md","docs/lessons/16-parallel-session-cowrite-needs-provenance-convergence.md","docs/plans/erp-analysis-convergence/2026-12-27-2230-wi11-unknown-closure-plan.md","tools/wi11-sample-audit.mjs"]
- exec-wi11 独立复跑证据（wi11-r1-*，全部在 exec-wi11c 修改后的最终树上实跑，exit 全 0）：
  - unknown-closure-tests：4 文件 38/38 tests，0 fail。
  - denom-recompute：`_tmp/wi11/denom.json` runId=ad-fcf2b584ad552b8b；summary.unknown=0（前值 52,963）、modeled=73,705、exempt-out-of-scope=2,605、exempt-legacy=1、exempt-technical=24,554、dispositions=100,865；15 行 conservation 全过。
  - coverage-gate：`npm run check:coverage` gate-status exit 0（strictGate=pass，gateStatus=clean）；`node tools/check-coverage.mjs` strict exit 0，runId=cc-f7e7b4912a50546b，violations=[]。
  - convergence-benchmark：consistency 由 `check-model-consistency.mjs --no-default-report --report _tmp/wi11/consistency.json` 实跑生成；`convergence.mjs --consistency _tmp/wi11/consistency.json --benchmark tools/data/analysis-capability-benchmark.json --json` → error=0 warn=0 problems=0 unexplained=0 deepQuestionsFailed=0 exitCode=0。
  - kq-tests：`pnpm -C packages/kms-search run typecheck` exit 0；`pnpm -C packages/kms-search test` 808 pass / 0 fail / 11 skipped。
  - doc-checks：`npm run check:docs` exit 0。
  - plan-status-check：receipt integrity PASS；delivery-ready 未达属预期（独立 closure 验收由协调者安排）。
- ERP provenance: 上游 nop-app-erp 工作树 HEAD=0a922ee97（分支含 roadmap 基线 c889aab2f 与中间提交 095fd3abc）+ 未提交 dirty 工作树（约 196 项，含 `app-erp-all/src/main/resources/application.yaml` 等）；denominator/coverage/convergence 数值均为该工作树实测值，非 c889aab2f 基线值。上游本 WI 零写入（MC-06 经平台字典转储 `app-erp-all/_dump/nop-app/dict/` 可核，无需 fsm 上游改）。WI10 双前置实测满足：strictGate=pass 且 deepQuestionsFailed=0（勾选由协调者执行）。

Evidence (2026-12-27, exec-wi11c): `unknown-closure-tests` = `node --test tools/tests/{analysis-denominator,check-coverage,convergence,benchmark-verify}.test.mjs` 38 pass / 0 fail; `denom-recompute` = `analysis-denominator-v1 ad-e265311f15200126`, summary.unknown=0, 15 rows / 100,865 dispositions conservation intact; `coverage-gate` = `npm run check:coverage` strictGate=pass exit 0 + `node tools/check-coverage.mjs` strict `cc-7425fdc387d359d5` exit 0; `convergence-benchmark` = problems=0 / unexplained=0 / deepQuestionsFailed=0; `kq-tests` = typecheck exit 0 + test 808 pass / 11 skip / 0 fail; `doc-checks` exit 0; `plan-status-check` exit 0.

- payload f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba base=a4f2bbb52ad14b30079dd8154527a4186453592a paths=["docs/analysis/2026-12-27-wi11-code-impact-sample-audit.json","docs/analysis/2026-12-27-wi11-config-key-adjudication.json","docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-analysis-convergence/2026-12-27-2230-wi11-unknown-closure-plan.md","docs/roadmaps/erp-analysis-convergence-roadmap.md","packages/kms-search/tests/capability-projection.test.ts","tools/analysis-denominator.mjs","tools/check-model-consistency.mjs","tools/code-impact.mjs","tools/data/analysis-capability-benchmark.json","tools/tests/analysis-denominator.test.mjs","tools/tests/check-coverage.test.mjs","tools/tests/check-model-consistency.test.mjs","tools/wi11-sample-audit.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-2230-wi11-unknown-closure-plan-1-eb9596a2 to audit-wi11
- accepted #audit-r1-2026-12-27-2230-wi11-unknown-closure-plan-1-eb9596a2: independent closure audit PASS — all 15 delivery checkboxes [x], dual Executor records paired, 7/7 verify keys re-run exit 0 (38/38 tests, denominator unknown=0 conservation 100,865 runId ad-fcf2b584ad552b8b byte-identical, strictGate=pass, deepQuestionsFailed=0, kq 808 pass/0 fail, check:docs clean), check-coverage.mjs gate diff vs HEAD empty, 50-row sample audit hand-recomputed mismatch=0, contract compliance verified (seven-value set frozen, WI1/WI2 plans untouched, artifact-reference phrasing only); whole-file ownership verified over the 15-path payload, unrelated UI work excluded; payload=f7188a87c56cda2172550c56ad7d1f742131cd65a2db9b06dfa0218da0f8c6ba ownership=whole-files #audit-r1-2026-12-27-2230-wi11-unknown-closure-plan-1-eb9596a2
- 2026-12-27：closure auditor audit-wi11（独立冷启动，非 exec-wi11 / exec-wi11c / review-wi11；审计对象为双 executor 合并交付面；receipt id = 指派基名 + 机器文法 8-hex 后缀 `eb9596a2`）
  - 七项 verify 键全部由 auditor 在最终树独立实跑，exit 全 0：
    - `unknown-closure-tests`：4 测试文件 38/38 pass / 0 fail，exit 0。
    - `denom-recompute`：`node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out _tmp/wi11/audit-denom.json` → `analysis-denominator-v1 ad-fcf2b584ad552b8b`（与 exec-wi11 记录逐字节同 runId，确定性复现）；summary.unknown=0、modeled=73,705、exempt-out-of-scope=2,605、exempt-legacy=1、exempt-technical=24,554、15 行 / 100,865 处置 conservation 全过。
    - `coverage-gate`：`npm run check:coverage` gate-status exit 0（strictGate=pass，gateStatus=clean，violations=[]）；`node tools/check-coverage.mjs` 严格门 exit 0。
    - `convergence-benchmark`：consistency 经 `check-model-consistency.mjs --no-default-report --report` 实跑生成（error=0/warn=0）；`convergence.mjs --consistency … --benchmark … --json` → problems=0 / unexplained=0 / deepQuestionsFailed=0 / exitCode=0。
    - `kq-tests`：`pnpm -C packages/kms-search run typecheck` exit 0；`pnpm test` 808 pass / 0 fail / 11 skipped。
    - `doc-checks`：`npm run check:docs` exit 0。
    - `plan-status-check`：`node tools/plan-status.mjs --check <plan>` receipt integrity PASS，exit 0（delivery-ready 未达属 closure 前预期；双 Executor 记录 exec-wi11c + exec-wi11 配对可见）。
  - 契约合规（代码实检）：`git diff HEAD -- tools/check-coverage.mjs` 为空（门逻辑零改动）；`DISPOSITIONS` 七值封闭集 freeze 未变；conservation 断言原样；WI1/WI2 已接受 plan 文件零改动（git status 无其条目）；code-impact 三路闭包在 denominator（`buildCodeImpactSurface` 按 usages CALL rows + calls resolved targets 真实计算）与引擎（`code-impact.mjs` `callExpressions.usagesCallRows`/`leafNoCallExpressions` + `call-expression-presence` fact）双侧均为真实计算；reason 全部 artifact 引用式（`no call expressions in nop-code usages export`），无 `calls nothing` 措辞；zero-CALL-rows 故障守卫使全空导出保红（测试断言在案）；MC-01 `normalizeFormSurface` 归一化 + 正例（>1000 bare-form 命中）/负例（无 finding 不翻 modeled）测试在案；MC-02 `TYPE_MAPPING`+`java.sql.Timestamp`+`STD_SQL_TYPE_FALLBACK`，两键皆缺 ⇒ unknown、真实 missing-field 不被吞（显式断言测试在案）；config-key 台账 56 键封闭形状 `{key, disposition, evidence, action}` = 46 `exempt-out-of-scope`（dead key 豁免裁决，与 owner doc 一致）+ 10 `modeled`（9 inline-read + 1 non-java），台账故障注入经 `_tmp` 副本、真实台账不被改写；`tools/wi11-sample-audit.mjs` N=50 三分支（leaf 16 / main-scope-callee 16 / external-only-callee 18）mismatch=0。
  - 诚实性独立复核：auditor 按 sample-audit 工具同语义（qualifiedName 首个符号匹配重载 + callee Set 去重）从原始 artifacts（usages/calls/symbols.ndjson）逐行重算全部 50 行 `usagesCallRows`/`resolvedTargets`，0 不符；账面核对 MC-01 2,548 modeled、MC-02 7,105 typeChecked（fallbackUsed=1,273）+1,895 relationProps 豁免、config-keys 387+46=433、MC-09 1 modeled + 1 `exempt-legacy`（voucher-template-vacuous info）与 checker 报告一致；ERP provenance 实测上游工作树 HEAD=0a922ee97 + 196 项 dirty，与 Verification 记录一致、未冒充 c889aab2f 基线；owner doc「Unknown Closure」节现在时、verbatim 照录、引用可解析、`analyzed/erp-model/consistency-report.json` 经 checker pipeline 再生成（error=0/warn=0/info）。
  - ownership=whole-files：本计划交付面 = `tools/analysis-denominator.mjs`、`tools/check-model-consistency.mjs`、`tools/code-impact.mjs`（引擎闭包）、`tools/tests/analysis-denominator.test.mjs`、`tools/tests/check-model-consistency.test.mjs`、`tools/tests/check-coverage.test.mjs`、`tools/wi11-sample-audit.mjs`、`docs/analysis/2026-12-27-wi11-code-impact-sample-audit.json`、`docs/analysis/2026-12-27-wi11-config-key-adjudication.json`、`docs/architecture/knowledge-query.md`（Unknown Closure 节 + 五面处置措辞）、`tools/data/analysis-capability-benchmark.json`（Q1 expect 归零后真值，执行注已申报）、`packages/kms-search/tests/capability-projection.test.ts`（过期断言随门状态更新，执行注已申报）、`analyzed/erp-model/consistency-report.json`（pipeline 再生成）、本 plan 文件——每个文件全文均属本计划工作。**staging 纪律（协调者执行）**：以下在途变更不属本交付、不得随 WI11 staging：`packages/kms-search/web/**`、`packages/kms-search/src/store.ts`、`packages/kms-search/public/_assets/**`、`packages/kms-app/*` 等 UI/app 变更，`docs/roadmaps/analysis-capability-supremacy-roadmap.md`（M7-WI20–WI25 增补，属并行 M7 session），`tools/data/shadow-entities-report.json`（只读输入、仅 erp checkout 行号漂移）、`tools/code-impact.mjs` 之外的其余散件以执行注为准；两份 roadmap 中 `docs/roadmaps/erp-analysis-convergence-roadmap.md` 的 WI11 行增补属本计划（勾选仍由协调者执行）。
  - record-note：无 P0/P1 缺陷，`docs/bugs/` 无需条目；「并行共写收敛」与「提取器 unresolved-call 语义」均已在 plan/consensus/Deferred 节留痕且有 successor 承载，`docs/lessons/` 无新增必要。闭包裁定：coverage unknown 52,963 → 0 经真实建模达成，门、封闭集、conservation、已接受 plan 零改动，验收通过。

## Deferred But Adjudicated

### code-impact 提取器 unresolved-call 语义增强

- Classification: `out-of-scope improvement`（nop-code 提取器为上游/平台面）
- Why Not Blocking Closure: 若确认导出不含 unresolved call，本 WI 以 artifact 引用式 reason 诚实表述叶子判定边界；增强导出属上游工作。
- Successor Required: `yes` (nop-code 提取器 unresolved-call 导出计划)
