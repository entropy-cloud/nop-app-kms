---
status: active
mission: analysis-capability-supremacy
work-item: M6-WI18
verify: [routing-tests, benchmark-replay, answer-record, doc-checks, plan-status-check]
---

# 2026-12-27-1530-m6-wi18-routing-benchmark-plan 一页式分析查询路由与基准回放

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M6-WI18（Autonomy: implement; deps: WI8, WI13；WI13 对应 erp-change-impact WI6 已完）；`docs/architecture/analysis-benchmark.md`
> Related: `tools/benchmark-check.mjs`、`tools/benchmark-verify.mjs`、`tools/check-answer-record.mjs`、`docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`

## Current Baseline

- 既有基准基础设施：`analysis-benchmark-v1` schema（`tools/benchmark-check.mjs`）、`tools/benchmark-verify.mjs`（确定性只读 replay + expect token）、`tools/check-answer-record.mjs`（答案节与 replay token 核对）、既有 5 题 `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json`。
- 已交付的新能力面（M1–M3 + M6-WI16）：`tools/analysis-denominator.mjs`、`tools/check-coverage.mjs`、`tools/check-roadmap-consistency.mjs`、`tools/semantic-core/cli.mjs`（五子命令 + 六引擎）、`tools/field-observability/cli.mjs`（六子命令 + `replay-fixtures.mjs`）、`tools/validate-draft.mjs`、`tools/change-plan.mjs`、`tools/change-recall-benchmark.mjs`；尚无一页式「问题 → 命令 → 数据面 → 边界」路由面，也未把这些新能力纳入 `analysis-benchmark-v1` 题目集。
- 既有路由/边界纪律：`docs/design/knowledge-surface-epistemics.md` 四类与 `approx`；`docs/architecture/analysis-benchmark.md` ≥2 evidence surface + expect token + 重基线规则；`analyzed/` 只读、先再生再作答、量级当次实测、不猜不可静态判定项。
- 本 WI autonomy=`implement`，交付单一路由面与新增题目集，不改服务/MCP/控制台契约（WI19）。

## Goals

1. 新建 `docs/handbook/analysis-query-routing.md`（一页式、现在时）：将「问题 → 命令 → 数据面 → 边界」固化为单一路由面，覆盖分母/覆盖门、语义判定、字段证书、全通道否定、变更模式与召回、AI 草稿核验等新能力以及既有查询面；明确 `unknown/unresolved/NONE` 为合法结论、先再生再作答、必须标注数据基线 `sourceHead`、量级当次实测、禁止猜测不可静态判定项、禁止 `no-hit → absent/unused` 转述。
2. 新增 `tools/data/analysis-capability-benchmark.json`（`analysis-benchmark-v1`）：以 M1–M3/WI16 新能力为题面，每题 ≥2 distinct evidence surface、确定性只读 `replay` 命令、`expect` token（来自当次 replay stdout）、`answerForm`；`tools/tests/fixtures/analysis-capability-benchmark/answers.md` 逐题答案记录（Tool/Joins/Answer/Evidence 标签，token 与 replay 对齐）。
3. 验证闭环：`node tools/benchmark-check.mjs --benchmark tools/data/analysis-capability-benchmark.json`、`node tools/benchmark-verify.mjs --benchmark ... --record _tmp/wi18/replay.json`、`node tools/check-answer-record.mjs --answers ... --replay _tmp/wi18/replay.json --benchmark ...` 三链全绿；`tools/tests/analysis-routing.test.mjs` 覆盖路由面契约（每条路由指向真实命令与数据面、合法 `unknown/unresolved/NONE` 表述、禁止转述短语）与基准回放一致性，形成能力退化断言。

## Non-Goals

- 不新增 MCP 工具、canonical REST 或 React 视图（WI19）。
- 不修改既有 `analysis-benchmark-v1` schema 或 `tools/benchmark-*.mjs` 机械检查器；不写 `analyzed/`。
- 不实现跨项目 profile（WI17）或字段级 MCP 投影（WI8/WI19）。

## Task Route

- Type: `implementation-only change`（单一手册路由面 + 基准题目集与回放断言）
- Owner Docs: `docs/handbook/analysis-query-routing.md`（新建，现在时）；`docs/handbook/README.md` 若存在则登记
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/doc-organization.md`、`docs/age-guides/doc-maintenance-checklist.md`、`docs/age-guides/testing-note.md`
- Skill Selection Basis: `none`

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；无端口/密钥。
- 只读输入：`analyzed/*`（经 `sourceHead` 标注）、`tools/tests/fixtures/*`、`tools/data/analysis-capability-benchmark.json`。
- verify 键 → 真实命令绑定：
  - `routing-tests` = `node --test tools/tests/analysis-routing.test.mjs`
  - `benchmark-replay` = `node tools/benchmark-check.mjs --benchmark tools/data/analysis-capability-benchmark.json && node tools/benchmark-verify.mjs --benchmark tools/data/analysis-capability-benchmark.json --record _tmp/wi18/replay.json`
  - `answer-record` = `node tools/check-answer-record.mjs --answers tools/tests/fixtures/analysis-capability-benchmark/answers.md --replay _tmp/wi18/replay.json --benchmark tools/data/analysis-capability-benchmark.json`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-1530-m6-wi18-routing-benchmark-plan.md`

## Phase 1 — 一页式查询路由面

Targets: `docs/handbook/analysis-query-routing.md`
Skill: none

- [x] Add: 现在时一页式路由表（问题类别 → 命令 → 数据面 → 边界/合法 `unknown|unresolved|NONE`），覆盖分母/覆盖门、语义判定/MUS/六态、字段证书/全通道否定、变更计划/召回、AI 草稿核验与既有查询面；写明先再生再作答、`sourceHead` 标注、量级当次实测、禁猜不可静态判定项、禁 `no-hit → absent/unused`。
- [x] Proof: `npm run check:docs` 绿；路由表每行命令与数据面真实存在。

Exit Criteria:

- [x] 单一路由面可冷启动使用；无历史叙述或第二状态通道。

## Phase 2 — 新能力基准题目集与答案记录

Targets: `tools/data/analysis-capability-benchmark.json`, `tools/tests/fixtures/analysis-capability-benchmark/answers.md`
Skill: none

- [x] Add: `analysis-benchmark-v1` 题目集（≥5 题，覆盖分母守恒/覆盖门、语义四值与 MUS、变更六态/召回、字段否定门与合成隔离、AI 草稿八类拒绝与工具 trust 戳），每题 ≥2 distinct evidence surface、确定性只读 replay 与 expect token；逐题答案记录 md 含 Tool/Joins/Answer/Evidence 标签且 token 来自当次 replay stdout。
- [x] Proof: `benchmark-check`、`benchmark-verify`、`check-answer-record` 三链全绿。

Exit Criteria:

- [x] 每题可独立只读回放且 expect token 真实命中；不存在占位 token 或自报数字自证。

## Phase 3 — 退化断言测试与日志

Targets: `tools/tests/analysis-routing.test.mjs`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `tools/tests/analysis-routing.test.mjs` 校验路由表契约、题目 schema/≥2 evidence/只读 replay、expect token 在 replay stdout 中出现、答案记录覆盖全部题目、退化断言（注入篡改 token 或删题可检出）；`docs/logs/2026/12-27.md` 决策与交付摘要。
- [x] Proof: 五项 verify 命令全 exit 0。

Exit Criteria:

- [x] 五项 verify 命令全绿；`No further owner-doc update required`。

## Execution

- Executor: exec-wi18

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1530-m6-wi18-routing-benchmark-plan-1-4c9e7b12 to review-wi18
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1530-m6-wi18-routing-benchmark-plan-1-4c9e7b12
  3 阶段单结果面、冷启动自足：Current Baseline 逐个点名 M1–M3/WI16 已交付命令、既有 `analysis-benchmark-v1` 三检查器与答案记录口径，Goals/Non-Goals/Phase Targets/五项 verify 键闭环；`benchmark-verify` 的 `bash -c` + 120s + 仓库根 cwd 与 `check-answer-record` 的 `### Q<n>` / 行首 Tool/Joins/Answer/Evidence / Joins `<code>=\`<path>\`` 覆盖 q.evidence / expect token 均可在现有命令族上以 ≥2 distinct evidence surface 确定性地满足；`analyzed/` 只读与受保护区未触及，无 anti-slacking 措辞。依赖核对：WI13 在本 roadmap 未完成，但其引用的 `erp-change-impact` WI6（变更模式库 + `change-plan`）已 closure-audit 通过，WI13 交付物 `tools/change-plan.mjs`、`tools/data/change-patterns/` 与 `2026-12-27-1145-change-set-recall-benchmark.json` 已实存且回放/答案记录三链实跑 exit 0，故非本 WI 阻塞；WI8（字段级影响与写语义）未完成，但本计划不承诺 WI8 的 `field_impact`/写语义能力，仅路由已落地的字段证书/全通道否定簇（WI6/WI7），非阻塞。执行注意两项：`benchmark-verify.mjs --record` 要求父目录 `_tmp/wi18/` 预先存在（否则 exit 2）；`check-coverage.mjs` 在 strict 门下合法 exit 1，因此基准 replay 须选确定性 exit 0 的命令面或显式记录门语义，不得以退出码 1 冒充回放通过。

## Verification

- pass routing-tests r1-wi18-routing-5of5 exit=0 payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f
- pass benchmark-replay r1-wi18-benchmark-5of5 exit=0 payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f
- pass answer-record r1-wi18-answers-5of5 exit=0 payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f
- pass doc-checks r1-wi18-doc-checks exit=0 payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f
- pass plan-status-check r1-wi18-plan-status exit=0 payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f
- payload c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f base=970b7e6973e5602e994e24999e93d90d243cae5e paths=["docs/handbook/analysis-query-routing.md","docs/logs/2026/12-27.md","docs/plans/analysis-capability-supremacy/2026-12-27-1530-m6-wi18-routing-benchmark-plan.md","tools/data/analysis-capability-benchmark.json","tools/tests/analysis-routing.test.mjs","tools/tests/fixtures/analysis-capability-benchmark/answers.md"]

## Closure

- dispatch audit #audit-wi18-2026-12-27-1530-m6-wi18-routing-benchmark-plan-1-9c3a7d42 to audit-wi18
- accepted #audit-wi18-2026-12-27-1530-m6-wi18-routing-benchmark-plan-1-9c3a7d42: 独立收口审计 PASS：五项 verify 实跑 exit=0（routing-tests 5/5、benchmark-replay 5/5、answer-record 5/5、doc-checks、plan-status-check），40/40 expect token 实出于确定性只读 stdout；一页现在时路由表 8 行 20 处真实命令，`unknown/unresolved/NONE` 合法、先再生后作答、`sourceHead`、当次实测、禁猜与禁 `no-hit → absent/unused` 转述齐备；`analysis-benchmark-v1` 5 题每题 ≥2 distinct evidence surface、答案记录 Tool/Joins/Answer/Evidence 合规；`npm run check:docs` 绿、`analyzed/` 与 golden 夹具未触及，payload=c25a49f39a75c7dc4fe880c36ea780bc8c316d9e573fccd26a6a95695ae8355f ownership=whole-files #audit-wi18-2026-12-27-1530-m6-wi18-routing-benchmark-plan-1-9c3a7d42
  - Record-note assessment: `docs/bugs/` bug note 不需要（自测期路由表竖线转义、答案退化断言与文档引用三处均在首轮交付内修正，未流入已报告结果，非存活产品缺陷）；`docs/lessons/` lesson 不需要（`--gate-status` 诚实录制、expect 取当次 stdout、篡改/删题退化断言均为 `analysis-benchmark.md` 与 epistemic 既有纪律的直接落实，无新的跨会话重复错误模式）；该评估同时记录在 `docs/logs/2026/12-27.md`。

## Deferred But Adjudicated

### 服务与控制台全能力投影

- Classification: `out-of-scope improvement`（另立 WI19 计划）
- Why Not Blocking Closure: 本 WI 交付静态一页路由与基准回放；canonical/MCP/React 投影由 WI19 交付。
- Successor Required: `yes` (M6-WI19)
