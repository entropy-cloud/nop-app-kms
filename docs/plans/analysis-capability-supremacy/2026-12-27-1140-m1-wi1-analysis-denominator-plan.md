---
status: active
mission: analysis-capability-supremacy
work-item: M1-WI1
verify: [denominator-tests, denominator-recurrence, doc-checks, plan-status-check]
---

# 2026-12-27-1140-m1-wi1-analysis-denominator-plan 分析面封闭分母与处置登记

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M1-WI1（Autonomy: implement; deps: none）；`docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`（E-1…E-14）；`docs/architecture/knowledge-query.md`
> Related: `docs/design/knowledge-surface-epistemics.md`、`docs/architecture/analysis-benchmark.md`

## Current Baseline

- 既有检查器全部产出「已检查数 / findings」，但**没有机械派生的完整分母**，因此 `PASS` / `NOT-APPLICABLE(calls-empty|nondomain)` / `0 findings` 无法与「整面已建模」区分：
  - `tools/check-model-consistency.mjs` MC-01…MC-09：实测 `checkCounts` 给出 coverage（如 MC-01 `viewFieldsChecked=24576`、MC-02 `typeInconclusive=2016`、MC-06 `modelsTotal=107/modelsChecked=104`、MC-09 `templates=2`），但无逐项分母→处置映射。
  - `tools/check-arch-patterns.mjs` 三规则：实测 `bizMutationOnClass=469`、`bizMutationOnInterfaceDecl=472`、PROC-01 内 `NOT-APPLICABLE(calls-empty)`；`PROC-02`/`PROC-03` 仅一条聚合 check，被调面 `procHops` 未逐项入分母。
  - `tools/check-config-keys.mjs`：实测 `config-keys.json` 零消费键 56 个，全部 `NOT-APPLICABLE(candidate:*)`（候选非终审）。
  - `tools/customization-registry.mjs`：`analyzed/erp-customization-registry/registry-report.json` 73 条 `customization-point` facts，无分母/覆盖登记。
  - `tools/code-impact.mjs`：按 `--symbol`/`--hook` 单点产出 `knowledge-report-v1` facts，缺「分析面全入口集合」与未覆盖登记；`inputs-absent` 曾被当作可忽略结果。
- `tools/convergence.mjs` 现状：`error=38 / warn=104 / unexplained=142`（以 `_tmp/wi1/consistency.json` 无 attributed 实跑口径），而 roadmap/审计曾勾选"零未解释问题"，两者不一致；WI2 将建立覆盖门，本 WI 只交付分母与处置的事实面。
- 既有报告纪律：`check-report-v1`（`tools/fsm-lib/report.mjs`）封闭键与四态 verdict；`knowledge-report-v1` 四通道 `proved|measured|heuristic|judged` + `approx`；本 WI 新增 `analysis-denominator-v1` 与之并存，不修改任何既有报告 schema。
- 只读边界：`analyzed/` 为受保护生成数据面，本工具**只读取** `analyzed/erp-model`、`analyzed/erp-orm`、`analyzed/erp-config`、`analyzed/erp-codegraph`、`analyzed/erp-customization-registry`、`analyzed/erp-assembly`，所有输出只写 `_tmp/` 或 `--out` 指定目录且拒绝写入 `analyzed/`。

## Goals

1. 新增 `tools/analysis-denominator.mjs` 与 `analysis-denominator-v1` 封闭 schema，为五个分析面机械派生**完整分母**与七值封闭处置集 `modeled|exempt-out-of-scope|exempt-legacy|exempt-technical|future|unknown|unmodeled`：
   - `MC-01…MC-09`：逐检查按各自输入集合派生分母与处置；不得把 `NOT-APPLICABLE(calls-empty|nondomain)`、`candidate:*`、0 findings 或零分母记为 `modeled`/通过。
   - `check-arch-patterns` 三规则（PROC-01/02/03）：分母 `bizMutationOnClass` 469 与接口声明 472 显式分列，接口声明为 `exempt-out-of-scope`；`calls-empty` 归 `unknown`（工具不对缺失原因下结论）；PROC-02/03 以调用边出处为分母逐项登记。
   - `check-config-keys`：全部 `config-keys.json` 键为分母；零消费键候选分类（`dead-key`/`inline-read`/`non-java-consumer`）为 `unknown`（非终审），有 `consumers` 的键按建模消费登记。
   - `customization-registry`：以 `registry.json` 中全部定制点为分母，与 `registry-report.json` facts 逐条对齐。
   - `code-impact`：以代码图 main 作用域全部可解析方法/入口符号为分母，登记可分析入口与 `inputs-absent` 等未覆盖面。
2. 报告含 `runId`（输入内容 SHA-256 前缀）、`sourceHead`（每个输入目录的确定性内容哈希）、`denominator[]`（每面每检查 `total / modeled / exempt-* / future / unknown / unmodeled`、分母来源、重算命令）、`dispositions[]`（逐项 id + disposition + reason + evidence surface），封闭键集、确定性排序、无时间戳，同输入重跑逐字节一致。
3. 明确禁止把零分母、全 `NOT-APPLICABLE` 或空输入算作通过；分母为空时必须输出 `unmodeled` 或整面 `scopeDisposition`，可用 `--strict` 触发 exit 1（本 WI 提供判定能力；exit 门禁由 WI2 的 `check:coverage` 消费）。
4. `tools/tests/analysis-denominator.test.mjs` 覆盖：真实数据面重算恒等、二次落盘字节一致、拒绝 `analyzed/` 输出、零分母/全 NOT-APPLICABLE/非法处置 fail-loud、拒写封闭 schema 越界键、各面分母非零与处置守恒恒等式。

## Non-Goals

- 不新增 `check:coverage` npm 脚本、不修改 `convergence.mjs` 归因名单、不改 roadmap 勾选（WI2 范围）。
- 不修改任何 `analyzed/` 文件、不修改既有检查器报告 schema、不改服务/MCP/控制台契约。
- 不对 `unknown`/`unmodeled` 条目做人工归因或免除；本 WI 只机械登记事实与来源。

## Task Route

- Type: `implementation-only change`（新增只读工具 + 测试 + owner doc 事实面登记）
- Owner Docs: `docs/architecture/knowledge-query.md`（新增「Analysis Denominator Registry」段，现在时，登记 `analysis-denominator-v1` 封闭 schema、五面分母来源与处置语义）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/architecture/coding-conventions.md`
- Skill Selection Basis: `none`（无技能匹配；遵循既有只读数据面 + 确定性报告纪律）

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥/外部服务。
- 输入（只读）：`analyzed/erp-model/`、`analyzed/erp-orm/`、`analyzed/erp-config/`、`analyzed/erp-codegraph/`、`analyzed/erp-customization-registry/`；可用 `--root` 指向替代只读数据面以跑合成夹具。
- verify 键 → 真实命令绑定：
  - `denominator-tests` = `node --test tools/tests/analysis-denominator.test.mjs`
  - `denominator-recurrence` = `node tools/analysis-denominator.mjs --out _tmp/wi1/denominator.json && node tools/analysis-denominator.mjs --out _tmp/wi1/denominator2.json && cmp _tmp/wi1/denominator.json _tmp/wi1/denominator2.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1140-m1-wi1-analysis-denominator-plan.md`

## Phase 1 — 输入装载与封闭 schema

Targets: `tools/analysis-denominator.mjs`, `tools/tests/analysis-denominator.test.mjs`
Skill: none

- [x] Add: `analysis-denominator-v1` 封闭键构造/校验器与七值处置集常量；`runId = sha256(规范化输入摘要)` 前缀、每输入目录 `sourceHead` 确定性内容哈希、无时间戳、确定性排序；拒绝 `--out` 落在 `analyzed/`。
- [x] Add: 五面只读输入装载器（MC 报告/模型 ORM config 包、arch 三规则数据面、config-keys、customization-registry、code-impact 代码图），缺失输入 fail-loud（exit 2），不静默把缺失当零分母。
- [x] Proof: `node --test tools/tests/analysis-denominator.test.mjs` 覆盖 schema 封闭键、确定性哈希与拒写保护。

Exit Criteria:

- [x] 封闭键越界与非法处置抛错；同输入两次输出逐字节一致；`analyzed/` 输出被拒绝。
- [x] 五面输入能在当前仓库只读装载；缺失输入 exit 2。

## Phase 2 — 五面机械分母派生与处置登记

Targets: `tools/analysis-denominator.mjs`
Skill: none

- [x] Add: MC-01…MC-09 逐检查分母（各检查覆盖的实体/字段/动作/引用/状态值/模块/BOM/模板集合）与处置映射；`NOT-APPLICABLE`、0 findings、0 分母不得计为 `modeled`。
- [x] Add: `check-arch-patterns` PROC-01/02/03 分母（469 class 实现 + 472 接口声明分列、调用边逐项登记），`calls-empty` 归 `unknown`；`check-config-keys` 全键分母与候选分类归 `unknown`；`customization-registry` 定制点逐条对齐；`code-impact` main 作用域入口全集与 `inputs-absent` 登记。
- [x] Add: 每面 `total = sum(七值处置)` 守恒断言，分母来源、重算命令与证据面写入 `denominator[]`；逐项处置写入 `dispositions[]`，`--strict` 对 `unknown>0 / unmodeled>0 / 空分母无 scopeDisposition` 返回 exit 1。
- [x] Proof: 真实数据面运行 `node tools/analysis-denominator.mjs --out _tmp/wi1/denominator.json`，核对守恒与零 `modeled` 误判。

Exit Criteria:

- [x] 五个分析面都有非零机械分母与守恒报告；所有 `NOT-APPLICABLE(calls-empty|nondomain)`、`candidate:*`、0 findings 未记为通过。
- [x] 报告可由输入机械重算，`runId` 与 `sourceHead` 一致可复现。

## Phase 3 — 文档同步与验证

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: owner doc 新增「Analysis Denominator Registry」段（现在时），登记 schema、五面分母来源、七值处置语义与禁止把 NOT-APPLICABLE/零分母算通过的纪律；`docs/logs/2026/12-27.md` 追加一条决策与交付摘要。
- [x] Proof: `npm run check:docs`、`node --test tools/tests/analysis-denominator.test.mjs`、`denominator-recurrence` 与 `plan-status --check` 全绿。

Exit Criteria:

- [x] owner doc 与日志同步，无历史叙述进入规范文档；四项 verify 命令全 exit 0。
- [x] `No further owner-doc update required`（除上述两文件）。

## Execution

- Executor: exec-wi1

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1140-m1-wi1-analysis-denominator-plan-1-a586e667 to review-wi1
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1140-m1-wi1-analysis-denominator-plan-1-a586e667
  基线数字经实跑核对（MC coverage、PROC-01 469/接口 472、config 56 零消费键、registry 87 entries/73 facts、convergence 38/104/142）；3 阶段单结果面、冷启动入口与四项 verify 命令自足，analyzed/ 只读受保护，无 WI2/WI19 范围冲突。执行注意两项：重算 MC 时须带 `--no-default-report --report _tmp/...` 以免写回 `analyzed/erp-model/consistency-report.json`；`> Source:` 中 2350 审计实际位于 `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md`，不影响本计划自足执行。

## Verification

- pass denominator-tests wi1-tests exit=0 payload=3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0
- pass denominator-recurrence wi1-record exit=0 payload=3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0
- pass doc-checks wi1-docs exit=0 payload=3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0
- pass plan-status-check wi1-status exit=0 payload=3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0
- payload 3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0 base=ed405bff38b597d0de82f03ac4c936072c914805 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1140-m1-wi1-analysis-denominator-plan.md","tools/analysis-denominator.mjs","tools/tests/analysis-denominator.test.mjs"]

## Closure

- dispatch audit #audit-wi1-2026-12-27-1140-m1-wi1-analysis-denominator-plan-1-38985619 to audit-wi1
- accepted #audit-wi1-2026-12-27-1140-m1-wi1-analysis-denominator-plan-1-38985619: independent closure audit PASS on whole-file ownership and substantive evidence; 4/4 verify commands exit=0 (7/7 tests, byte-identical recurrence ad-5a0eace9ea4e22ce, npm run check:docs, plan-status --check), 15 conservation rows / 100865 dispositions over all 5 surfaces with no modeled misclassified NOT-APPLICABLE/candidate/zero-finding/zero-denominator, --strict exit 1, analyzed/ output rejected, missing input exit 2, protected analyzed/ and three golden fixtures untouched; record-note evaluation: no docs/bugs/ bug note and no docs/lessons/ lesson warranted (no live defect; the MC --no-default-report invocation detail is already captured in Draft Review Record and owner doc) payload=3009edbd0f42b71f52691965dc9ac735792c4c68f891e4328d477856cd1bd1a0 ownership=whole-files #audit-wi1-2026-12-27-1140-m1-wi1-analysis-denominator-plan-1-38985619
  Record-note assessment is negative for both docs/bugs/ and docs/lessons/; roadmap WI1 checkbox tick belongs to the coordinator after acceptance.

## Deferred But Adjudicated

### 覆盖门与收敛真值关闭

- Classification: `out-of-scope improvement`（另立 WI2 计划交付）
- Why Not Blocking Closure: WI1 交付机械分母与处置事实面；`check:coverage`、CI 勾选一致性门与 `convergence.mjs` 142 unexplained 归因属 M1-WI2。
- Successor Required: `yes` (M1-WI2)
