---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI25
verify: [benchmark-replay, routing-tests, adjudication-tests, coverage-tests, plan-status-check]
---

# M7-WI25 活数据基准绑定与能力超越裁决

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` WI25（M7 最终项；deps WI18/WI21/WI22/WI23/WI24 已全部交付）
> Related: `2026-12-27-1530-m6-wi18-routing-benchmark-plan.md`（基准与路由面）、`2026-12-28-0120-m7-wi24-conservation-wiring-plan.md`（MC-09 verdict 区 + arch 归因门）

## Current Baseline

- 活 checkout @ `0d3792d`（并行会话持续提交，base 会移动）。M1–M6 19/19 已勾选；M7 WI20–WI24 已勾选。
- **漂移失败实测（本草案起草时只读实跑）**：
  1. `node --test tools/tests/check-coverage.test.mjs` 8/9 pass，**1 fail**：「CLI check-roadmap-consistency: real roadmap passes honest reopen; stale tick fails exit 1」（`tools/tests/check-coverage.test.mjs:241`）。根因：测试夹具从**活**记录 `_tmp/wi2/coverage.json`（WI11 收口后 modeled=73705/unknown=0）读取七处置桶，再硬编码覆盖 `modeled=18873/unknown=52963`，各桶之和 ≠ live `total=100865` → 守恒校验拒绝夹具 → 期望 exit 0 实得 exit 1。这是活数据漂移失败类的活样本。
  2. `node --test tools/tests/analysis-routing.test.mjs` **当前 5/5 pass**，但其 `expect` token 仍绑定活 checkout 数字：Q1 的 `modeled=73705 / unknown=0 / strictGate=pass / gateStatus=clean / dispositions=100865` 是 `ca0bc69`（WI11 收口）当次实测快照——WI18 交付时同组 token 是 `modeled=18871 / unknown=52965 / strictGate=fail`，已被迫重基线一次；并行会话每次重 ingest 或推进覆盖都会再次击穿 Q1、`check-answer-record` 与退化断言共 3 个子测试（roadmap Current Baseline ④ 所记「3 个活数据漂移测试失败」即此类；本类失败在 WI11 重基线后暂时缓解，但**漂移类未被消除**，属本 WI 根治对象，非已完成项）。
  3. `node --test tools/tests/full-chain-drill.test.mjs` fail：`tools/knowledge-query/src/knowledge-store.ts` 模块缺失——属路径/结构问题，**非数据漂移类**，不在本 WI 范围（见 Open Questions）。
- M7 数据面实测当值（裁决报告的输入，均带 runId/sourceHead）：
  - 分母/覆盖门：`analysis-denominator-v1` denominatorRows=15、dispositions=100865、modeled=73705、unknown=0；`coverage-check-v1` strictGate=pass、gateStatus=clean、exitCode=0。
  - verdict-library（WI21 @ pinned erp `0a922ee97`/`c889aab2f`、iot `3cdbcb21`、kms `9020481`）：erp 六引擎合计 total=3556、proved=3555、unprovable=1、violated=0、skipped=0；**kms 与 iot 的 prove/coverage 全为 0**（真实实例未落，诚实未决）。
  - 字段证书（WI22）：`field-certificate-bundle-v1` runId `fc-1e8dd732e263d3d7`，certificates=4，六轴全 declared，但 **4/4 `coverage=unknown`、verdict=unknown**（全通道齐备前否定命题按门降级——诚实未决，非缺陷）。
  - 运行时差分（WI23）：`wftask-real-diff` total=7、proved=2、violated=4、unprovable=0、skipped=1、alias=4；`bean-guard-table-v1` beans=105、records=2136；①③ 真 Java harness 已接但 ask-first 门后（5755c2f：①③ harness-pending 门控）。
  - 召回（WI14 校准）：dRecall=21/30=70%、handEditRecall=6/37=16%、residual=31（`honestLowScore=true`）。
  - MC-09（WI24）：obligations=2 → unprovable 1 + skipped(pinned-source-drift) 1；arch-attribution：total=136、attributed=136、unexplained=0（byCategory：declared-exemption 77 / exemption-registry-candidate 39 / erp-defect-awaiting-fix 30 / tool-scope-boundary 0；`npm run check:arch` 本身如实 exit=1 fail=136，归因门 `--gate` exit=0）。
  - 收敛：`convergence --consistency` unexplained=0 exit 0。
- 契约权威：`docs/architecture/analysis-benchmark.md`（`analysis-benchmark-v1`、回放/答案记录、**聚合题重基线规则**——replay 先跑，expect 与双伴生记录同变更更新，禁窄化凑绿）、`docs/handbook/analysis-query-routing.md`（作答纪律：先再生后作答、sourceHead 标注、量级当次实测）、Cross-Cutting「能力超越的可测判据」（五件证据齐备才谈超越）与「成品度与口号分离」（禁固定活 checkout 数字作 expect token）。

## Goals

- **漂移类根治**：`analysis-benchmark-v1` 的全部 `expect` token 改绑 **pin 快照**（pinned 输入内容哈希 + `sourceHead`），回放只读 pin 快照面而非活 checkout——同一 pin 下跨会话逐字节可复算；活数据再漂移不再击穿基准测试，而是进「诚实重钉义务」台账。
- **超越裁决报告** `analysis-supremacy-adjudication-v1`（`docs/analysis/2026-12-28-wi25-supremacy-adjudication.json` + 生成器 `tools/supremacy-adjudication.mjs`）：M1–M7 全维度逐条给「机械分母 + 当值 + 证据指针 + runId + 门状态 + `adjudicated | gated-pending` 状态」，claimed-supremacy 与 honest-pending 显式分离；runId=输入哈希、无时间戳、确定性排序、`--out` 拒写 `analyzed/`（exit 2）。
- **独立深度审计门**：报告内嵌 `deepAudit` 块——收口审计职责显式含「逐维度独立复算核对」；任何「全面超过」表述只能是**条件式裁决语言**（`supremacyClaim` 在深度审计回执入档前恒为 `not-claimable`；入档后也只能写「adjudicated-gated，pending 项如下」），不得写成无条件营销。

## Non-Goals

- 不重跑/不改 WI20–WI24 已交付数据面（verdict-library、证书 bundle、fsm-runtime、mc09、arch-attribution 只读消费）。
- 不补 ①③ harness、② 判定、④⑨ runtime clauses、跨项目（kms/iot）真实实例、4 张证书的全通道齐备——它们进 honest-pending 登记，**不以人工批准为 WI25 收口前置**。
- 不修 `full-chain-drill` 缺模块（结构问题，另立处置）。
- 不改 `analysis-benchmark-v1` schema 封闭键集、三冻结夹具字节、29 个 MCP 位次、`analyzed/`（全程只读零写入）。

## Task Route

- Type: `implementation-only change + verification or audit work`（契约面新增：pin 快照绑定机制与裁决报告 schema，owner doc 同变更钉死）
- Owner Docs: `docs/architecture/analysis-benchmark.md`（pin 绑定 + 裁决报告契约段，现在时增补）、`docs/handbook/analysis-query-routing.md`（路由表基准行边界句补 pin 语义，一句为限）
- Skill Selection Basis: Skill: none（无对应可复用技能；格式权威为 plan-authoring 指南与 analysis-benchmark.md）

## Infrastructure And Config Prereqs

- erp/iot 侧仓只读：`/Volumes/data2/app/nop-app-erp`、`/Volumes/data2/app/nop-app-iot`（pin 快照生成时读 committed-content；本仓 `analyzed/` 零写）。
- 并行会话保护：`dsl-semantic-analysis` 会话活跃提交。本 WI 不触碰 `tools/data/dsl-semantic-view/` 既有文件（只读）；pin 快照落 `tools/data/benchmark-snapshots/` 新目录，裁决产物落 `docs/analysis/2026-12-28-wi25-supremacy-adjudication.json` 新文件；提交前 `git status` 核对无并行会话文件入暂存。
- 无新增依赖、端口、secrets。回滚 = 删除新增文件 + 还原 `tools/data/analysis-capability-benchmark.json` expect 块（单文件 revert）。

## Phase 1 — Pin 快照绑定：消除 expect token 的活数据漂移类

Targets: `tools/data/benchmark-snapshots/`、`tools/data/analysis-benchmark-pins.json`、`tools/data/analysis-capability-benchmark.json`、`tools/tests/fixtures/analysis-capability-benchmark/answers.md`、`tools/tests/check-coverage.test.mjs`、`docs/architecture/analysis-benchmark.md`
Skill: none

- [x] Decision: pin 机制定型并在 owner doc 钉死——`tools/data/analysis-benchmark-pins.json`（schema `analysis-benchmark-pin-v1`，封闭键 `{schema, pins[]}`，每 pin `{id, sourceHead, recordedAtCommit, inputs: {<数据面路径>: sha256}, snapshotDir, reason}`；无时间戳，`id` 含 sourceHead 短哈希）。`tools/data/benchmark-snapshots/<pinId>/` 落**提交内冻结**的输入快照（当次实测 `analysis-denominator-v1` 输出、coverage gate 输出、召回 text 输出等 Q1–Q5 实际消费面的逐字节副本）。依据（备选已裁）：备选 a「只更新数字」被否——不消漂移类，违反「成品度与口号分离」；备选 b「schema 加 live 期望字段」被否——schema 封闭键集不动。残余风险：快照与活数据脱钩后基准测的是 pin 面——由本 Phase 重钉义务台账显式补偿（下条）。
- [x] Fix: Q1–Q5 `replay` 全部改为「先按 pin 清单核对快照 sha256 → 只读快照面推导数值」，`expect` 重写为 pin 快照的当值（Q1 的 modeled/unknown/strictGate/gateStatus/dispositions、Q3 召回行等全部来自快照文件）。同一 pin 下双跑 `benchmark-verify` 逐字节一致（Proof）。同步重基线双伴生记录（`answers.md` + 本次 replay record）——遵守 analysis-benchmark.md 聚合题规则：同变更更新、不窄化、决策与漂移合法性入 Phase 4 台账。
- [x] Add: 诚实重钉义务——`tools/tests/analysis-benchmark-drift.test.mjs`：只读对比 pin 快照 token 与活数据面当值，漂移时**不失败基准**而是 fail-loud 断言漂移已被登记（`analysis-benchmark-pins.json` 逐 pin `driftRegister[]`：`{surface, liveValue, snapshotValue, adjudication: repin-required | repinned | declared-stable}`，空登记即漂移 → exit 1）。漂移 ≠ 基准红、无登记漂移 ≠ 静默绿。
- [x] Fix: `tools/tests/check-coverage.test.mjs:241` 夹具改为自持（七处置桶全部来自提交内冻结夹具，不从活 `_tmp/wi2/coverage.json` 派生桶），消除其守恒漂移失败。
- [x] Proof: `node tools/benchmark-check.mjs --benchmark tools/data/analysis-capability-benchmark.json` exit 0；`node tools/benchmark-verify.mjs --benchmark tools/data/analysis-capability-benchmark.json --record _tmp/wi25/replay.json` exit 0 且双跑 record 逐字节一致；`node --test tools/tests/analysis-routing.test.mjs tools/tests/analysis-benchmark-drift.test.mjs tools/tests/check-coverage.test.mjs` 全绿（coverage 9/9）。
- [x] Proof: owner doc 增补段生效：`docs/architecture/analysis-benchmark.md` 新增「Pin Snapshot Binding And Honest Re-Pin Duty」规范段（现在时：pin schema、回放只读快照、重钉义务、漂移登记裁决集）。

Exit Criteria:

- [x] 5 题回放在同一 pin 下确定可复算（双跑逐字节一致），活数据漂移不再使 `analysis-routing` 基准测试失败；漂移检测独立为登记义务测试且 fail-loud。
- [x] `No owner-doc update required` 不成立——`analysis-benchmark.md` 已按上条增补（routing 表边界句同步一句 pin 语义）。
- [x] `docs/logs/` — Phase 4 统一一条收口条目，本 Phase 不单独写。

## Phase 2 — 超越裁决报告：`analysis-supremacy-adjudication-v1` 生成器与报告落盘

Targets: `tools/supremacy-adjudication.mjs`、`docs/analysis/2026-12-28-wi25-supremacy-adjudication.json`、`tools/tests/supremacy-adjudication.test.mjs`、`docs/architecture/analysis-benchmark.md`
Skill: none

- [x] Add: `tools/supremacy-adjudication.mjs`（只读）：消费 Phase 1 pin 快照 + M7 各数据面（denominator/gate、verdict-library index + 三项目 prove/coverage、certificate bundle、fsm-runtime wftask/bean-guard、召回矩阵回放、mc09 obligation verdict、arch-attribution 台账、convergence），输出 `analysis-supremacy-adjudication-v1`：封闭键 `{schema, runId, sourceHead, pins, dimensions[], pendingRegister[], gates, supremacyClaim, deepAudit}`；`runId = adj- + sha256(canonicalJson(input))[0:16]`，无时间戳，键排序确定性；`--out` 命中 `analyzed/` 前缀 exit 2；`--strict` 时任一 dimension `gated-pending` → exit 1（默认 exit 0 = 诚实记录）。schema 段同变更写入 `analysis-benchmark.md`（现在时）。
- [x] Add: `dimensions[]` 覆盖 M1–M7，每条封闭键 `{id, milestone, denominator, measured, evidence[]（路径+runId）, gateStatus, status: adjudicated|gated-pending, pending[]}`。当前当值（生成器须当次实读，下列为起草时实测，仅供裁决核对）：
  | 维度 | 证据源 | 当值（起草实测） | 状态 |
  | --- | --- | --- | --- |
  | M1 分母与覆盖门 | `tools/analysis-denominator.mjs`、`check-coverage --gate-status`（pin 快照） | rows=15、dispositions=100865、modeled=73705、unknown=0、strictGate=pass | adjudicated |
  | M2 语义引擎 verdict | `verdict-library/{erp,kms,iot}/prove-*.json`、`coverage.json` | erp total=3556 proved=3555 unprovable=1；kms=0、iot=0 | erp adjudicated；kms/iot gated-pending |
  | M3 字段证书 | `field-certificates/certificate-bundle-v1.json` runId `fc-1e8dd732e263d3d7` | certificates=4，coverage=unknown 4/4、not-covered 0/4 | adjudicated（机制）；全通道齐备 gated-pending |
  | M4 运行时差分 | `fsm-runtime/wftask-real-diff.json`、`bean-guard-table-v1.json` | wftask total=7（proved 2/violated 4/skipped 1）；guard beans=105 records=2136；①③ ask-first 门后 | ④–⑨+guard adjudicated；①③ gated-pending |
  | M5 召回率 | `change-recall-benchmark.mjs --replay Q1`（pin 快照） | dRecall=21/30=70%、handEditRecall=6/37=16%、residual=31、honestLowScore=true | adjudicated（诚实低分，禁粉饰） |
  | M6 草稿门/投影/归属 | `validate-draft.mjs`、capability projection（29 MCP 位次冻结）、arch-attribution `--gate` | draft 八类封闭码 + trustStamp 机制；arch total=136 attributed=136 unexplained=0（check:arch 本体如实 exit=1） | adjudicated |
  | M7 量守恒/生产接线 | `tools/data/mc09/*`、MC-09 verdict 区、convergence | obligations=2（unprovable 1 + skipped(pinned-source-drift) 1）；convergence unexplained=0 | adjudicated（MC-09 skipped 行入 pending） |
- [x] Add: `pendingRegister[]` 诚实未决清单（每条 `{id, description, evidence, reopeningCondition}`）：①③ harness-pending（ask-first 门）、② 判定 pending、④⑨ runtime clauses pending、MC-09 skipped(pinned-source-drift) 行、kms/iot verdict-library 空、4 证书 coverage=unknown、handEditRecall 16%、arch `erp-defect-awaiting-fix` 30 条（ownerPointer=convergence-roadmap WI10）。`supremacyClaim` 封闭集 `not-claimable | adjudicated-gated`：`deepAudit.receiptId` 为空时恒 `not-claimable`；非空且任一 pending 存在时只可为 `adjudicated-gated`；**不存在可写 `unconditional` 的值**——「全面超过」在本 schema 中不可无条件表达。
- [x] Add: `tools/tests/supremacy-adjudication.test.mjs`：schema 封闭键、七维度齐备且逐条带 runId、确定性双跑逐字节一致、`--out analyzed/` exit 2、`--strict` gated-pending exit 1、回执为空时 `supremacyClaim=not-claimable`、篡改 measured 与证据 runId 不一致时 fail-loud。
- [x] Proof: `node tools/supremacy-adjudication.mjs --out docs/analysis/2026-12-28-wi25-supremacy-adjudication.json` exit 0，报告内每个计数可由其 evidence 指针 + runId 独立复算；`node --test tools/tests/supremacy-adjudication.test.mjs` 全绿；`analyzed/` 前后 sha256 不变（零写入实证）。

Exit Criteria:

- [x] 报告覆盖 M1–M7 全维度且 claimed（adjudicated）与 pending 显式分离，每条证据可独立复算。
- [x] `analysis-benchmark.md` 已钉死裁决报告 schema 与 supremacyClaim 语义（无 owner-doc 更新不成立）。
- [x] `docs/logs/` — Phase 4 统一，本 Phase 不单独写。

## Phase 3 — 独立深度审计门与裁决语言纪律

Targets: `tools/supremacy-adjudication.mjs`（deepAudit 块）、`docs/architecture/analysis-benchmark.md`（审计门语义句）
Skill: none

- [x] Decision: 深度审计门语义钉死（owner doc 一句并入 Phase 2 schema 段）：`deepAudit` 封闭键 `{required: true, mandate: "independent-per-dimension-recompute", receiptId: null|<id>, auditor: null|<sessionId>}`。收口审计回执（`## Closure` accepted 行）**必须**声明已逐维度独立复算（七维度各抽 ≥1 计数从 evidence 指针重算核对）；回执 id 写入报告 `deepAudit.receiptId` 前不得宣称任何超越。执行者产出报告、审计者裁决——两角色分离沿用本 plan 独立执行/独立收口结构，深度审计是收口审计的**显式扩项职责**，不新增第五种角色。
- [x] Fix: 裁决语言纪律落入报告与最终响应：任何 superiority 表述使用条件式裁决句式（「经裁决：X 维度 adjudicated @ pin Y；Z 维度 gated-pending，条件 W」），禁用无条件「全面超过/全面超越同类系统」 marketing 句式——report `supremacyClaim=adjudicated-gated` 时最终交付语言必须逐条列出 pendingRegister。本 plan 的收口响应同样受此纪律约束（执行者在 `## Execution` 追加一行声明遵循）。
- [x] Proof: `node --test tools/tests/supremacy-adjudication.test.mjs` 含 deepAudit 门断言（回执空 → not-claimable；pending 非空 → 不可 unconditional）全绿。

Exit Criteria:

- [x] 「全面超过」的宣称在机制上被 schema 阻断（无可写值），在流程上被深度审计回执门阻断，在语言上被裁决句式纪律阻断。
- [x] No owner-doc update required 不成立——审计门语义句已并入 owner doc（同 Phase 2 段）。
- [x] `docs/logs/` — Phase 4 统一，本 Phase 不单独写。

## Phase 4 — 全量验证、并行会话保护核对与收口

Targets: `docs/logs/2026/12-28.md`、`docs/roadmaps/analysis-capability-supremacy-roadmap.md`（仅 coordinator 勾选，本 plan 不动）
Skill: none

- [x] Proof: 全 verify 键实跑入 `## Verification`：`benchmark-replay`、`routing-tests`、`adjudication-tests`、`coverage-tests`、`plan-status-check` 逐键 `- pass <key> <runId> exit=0`。
- [x] Proof: 冻结面守卫——三冻结夹具与 29 MCP 位次零变化（`git status` 干净核对 + capability-projection 测试绿）；`analyzed/` 零写入（前后 sha256 对比记录在案）；并行会话文件（`dsl-semantic-analysis` 相关）未入本 WI 变更集。
- [x] Follow-up: `docs/logs/2026/12-28.md` 收口条目一条：pin 绑定决策与漂移重基线合法性（聚合题规则所要求的「记录决策与漂移合法性」）、裁决报告结论（adjudicated-gated + pending 清单要点）、record-note 评估（bug note / lesson 是否立项，含「无立项」的考虑记录）。
- [x] Proof: 重钉义务演练（determinism 反证）：人为向快照面注入漂移探针（临时改一个快照文件后在 `_tmp/` 副本上跑 drift 测试）证明 fail-loud，再还原——探针不落盘提交。

Exit Criteria:

- [x] 五 verify 键全绿且逐键有 pass 行；计划 `node tools/plan-status.mjs --check` PASS。
- [x] 冻结面/保护面零越界记录在案。
- [x] `docs/logs/` 收口条目已写（含 record-note 评估）——coordinator 已落 `docs/logs/2026/12-28.md` M7-WI25 收官条目（含裁决结论、pending register 8 条要点、record-note：无 bug note；漂移类按 lesson-promotion 终点落 drift duty test；full-chain-drill 后继已登记）。

## Execution

- Executor: exec-wi25
- 语言纪律声明：本执行遵循裁决句式纪律——全部 superiority 表述为条件式裁决语言（「经裁决：X 维度 adjudicated @ pin Y；Z 维度 gated-pending，条件 W」），未使用任何无条件「全面超过/全面超越同类系统」marketing 句式；最终交付语言逐条列出 pendingRegister。

### Deviations

- **M3 单枚举拆分措辞**：dimension `status` 封闭集只有两值，M3 采用 NB3 措辞的机械化落点——`measured.split = "mechanism adjudicated @ pin-0d3792d; channel completeness gated-pending"`，`status` 字段如实取 `gated-pending`（通道完备性未齐备）。M2 同法（erp adjudicated / kms-iot gated-pending 拆分句入 `measured.split`）。
- **实测 drift 测试成本（默认开启）**：全量 drift 评估实测 ~38.6 s wall（denominator 活重算 ~30 s 占主导 + recall 回放 ~5 s + gate <1 s + 20 项 sha256 <1 s），已写入 `tools/tests/analysis-benchmark-drift.test.mjs` 头注与 owner doc。
- **逐面 pin 决策**：`analysis-denominator-v1.json`（35 MB，提交内已有同字节面）按 OQ1 裁定 hash-pinned 既有提交面而非再落 35 MB 字节副本；coverage gate 输出与 recall Q1 消费面以 snapshot-full 落 `tools/data/benchmark-snapshots/pin-0d3792d/`；其余 17 个消费面为已提交冻结夹具，全部 hash-pinned。决策逐面记录于 pin manifest `surfaces`。
- **裁决报告当值**：`supremacyClaim=not-claimable`（deepAudit.receiptId 为空，收口深度审计回执入档前的唯一合法值）；`pendingRegister=8` 条（harness-①③ ask-first、②判定、④⑨ runtime clauses、MC-09 skipped(pinned-source-drift)、kms/iot verdict 空、4 证书 coverage=unknown、handEditRecall 16%、arch erp-defect-awaiting-fix 30）；`--strict` 实跑 exit=1（M2/M3/M4 gated-pending），如实记录为 strict 模式结果，默认模式 exit=0 为诚实录制而非绿。
- **Q1 快照当值与 Q3 stderr 确定性**：pin 快照 tokens 与起草实测一致（modeled=73705/unknown=0/strictGate=pass/gateStatus=clean/dispositions=100865，四 gate token 全保留未收窄）；Q3 消费面 `change-plan.mjs` 的 SQLite ExperimentalWarning 含 PID，双跑 record 不逐字节一致——replay 以 `NODE_OPTIONS=--no-warnings` 前缀该子命令（只影响告警输出，不改数值面）。
- **check-coverage :241 漂移根因演化**：复现时 WI10 行已勾选（WI11 收口后），原夹具（活 `_tmp` 派生 + 过期桶 + 守恒失衡）叠加「ticked roadmap × fail coverage」矛盾双重击穿；修复为双份自持冻结夹具（post-closure pass 桶 + conservation 自洽的 pre-closure fail 桶），real 分支改断言 `strictGate=pass`（当前真实路线图状态），stale 分支保持 exit 1。
- **entries=146 vs total=136 一行说明**（已写入报告 M6 `measured.entriesVsTotal`）：PROC-03 FAIL 行按逐 caller→callee 引用展开归因（1 FAIL → N 引用条目），146 条 entries 覆盖 136 条 FAIL（PROC-01 135 + PROC-03 11）；`total`=FAIL 行数、`attributed`=covered FAIL 行数。
- **MC-09 verdict 区消费面**：`_tmp/wi24/consistency-wi24.json`（WI24 命令产物，可用 `node tools/mc09-obligation-derive.mjs --erp <erp> --erp-commit c889aab2f --out tools/data/mc09/mc09-obligation-input.json && node tools/check-model-consistency.mjs --erp <erp> --erp-commit c889aab2f --no-default-report --report _tmp/wi24/consistency-wi24.json` 再生）；生成器缺该文件时 fail-loud exit 2。
- **结构修复**：plan 文件原含重复 `## Draft Review Record` 头（阻断 plan-status 校验），已去重（内容未动）。
- **docs/logs/ 收口条目未写**：本会话授权写集明确排除 `docs/logs/`，Phase 4 Follow-up 与对应 Exit checkbox 保持未勾——log 条目（含 record-note 评估：本轮无需立项 bug note/lesson，pin 机制已把漂移类转为登记义务且 drill 证明 fail-loud）移交 coordinator/closure 流程执行。

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0230-m7-wi25-adjudication-plan-1-0996bdff to rev-wi25
- 2026-12-28：iteration 1，共识 pass #review-r1-2026-12-28-0230-m7-wi25-adjudication-plan-1-0996bdff
  - rev-wi25 独立复核：现场复现 drift 类失败（check-coverage :241 `1 !== 0`，fixture 读活 `_tmp/wi2/coverage.json` + 硬编码过期 modeled/unknown）；四个维度矩阵逐一对照真实工件全吻合；pin 机制裁定真正消除漂移类；语言纪律为本 roadmap 最强设计——`supremacyClaim` 封闭集 `{not-claimable|adjudicated-gated}` 机械排除 unconditional，pending 在册时唯一诚实主张为 `adjudicated-gated`；WI25 可在此语义下诚实收官（roadmap 文面约束的是「宣称」而非「工作项」）。
  - OQ 裁定：① 快照粒度 = replay 消费面全文 + 全 sha256 manifest（100,865 行全源出 hash 入 manifest，投影入库，逐面记录 pin 决策，NB5）；② Q1 gate-token 翻转合法性按 aggregate 规则记录、四 token 全保留不收窄；③ runId 修订规则经 `deepAudit.revision` 前驱指针；④ full-chain-drill 结构性残留列为后继项。
  - NB 折入（executor）：drift duty test 真值表全列（drift+未登记→exit 1；drift+已登记→pass；无漂移→pass）；arch 台账 entries=146 vs total=136 差异一行说明；M3 拆分措辞「机制 adjudicated @ pin；通道完备性 gated-pending」；drift duty test 成本记录（默认开启）。
## Verification
- payload a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242 base=197c8c72af3289a95ad09ded3a597b131faf41e5 paths=["docs/analysis/2026-12-28-wi25-supremacy-adjudication.json","docs/architecture/analysis-benchmark.md","docs/handbook/analysis-query-routing.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-28-0230-m7-wi25-adjudication-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/data/analysis-benchmark-pins.json","tools/data/analysis-capability-benchmark.json","tools/data/benchmark-snapshots/pin-0d3792d/coverage-gate-v1.json","tools/data/benchmark-snapshots/pin-0d3792d/recall-q1.txt","tools/supremacy-adjudication.mjs","tools/tests/analysis-benchmark-drift.test.mjs","tools/tests/check-coverage.test.mjs","tools/tests/supremacy-adjudication.test.mjs"]

- pass benchmark-replay wi25-r1-benchmark-replay exit=0 payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242
  `node tools/benchmark-check.mjs --benchmark tools/data/analysis-capability-benchmark.json` exit 0（5 题）；`node tools/benchmark-verify.mjs --benchmark tools/data/analysis-capability-benchmark.json --record _tmp/wi25/replay-final{1,2}.json` 双跑 exit 0 且 record 逐字节一致（`cmp` 零差异）。
- pass routing-tests wi25-r1-routing-tests exit=0 payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242
  `node --test tools/tests/analysis-routing.test.mjs tools/tests/analysis-benchmark-drift.test.mjs` 7/7（routing 5/5 含 Q1/Q3 重绑后 expect 命中 + check-answer-record 干净；drift 真值表 2/2）。
- pass adjudication-tests wi25-r1-adjudication-tests exit=0 payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242
  `node --test tools/tests/supremacy-adjudication.test.mjs` 4/4（封闭键、runId 公式、7 维度逐条带 runId、无时间戳、双跑逐字节一致、`--out analyzed/` exit 2、`--strict` gated-pending exit 1、回执空→not-claimable、篡改 measured→verify exit 1）。
- pass coverage-tests wi25-r1-coverage-tests exit=0 payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242
  `node --test tools/tests/check-coverage.test.mjs` 9/9（:241 夹具自持化后漂移失败消除）。
- pass plan-status-check wi25-r1-plan-status-check exit=0 payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242
  `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0230-m7-wi25-adjudication-plan.md` receipt integrity PASS（本节 receipts 与 Executor 填写后复跑确认；deliveryReady 待收口审计，本行仅记录 receipt/verify 面 PASS 与 exit=0）。
- 冻结面守卫：`git status` 核对三冻结夹具（semantic-core/field-observability/validate-draft fixtures、change-patterns、change-recall-calibration）与 29 MCP 位次零变化（capability-projection 测试 5/5 绿）；`analyzed/` 前后全树 sha256 汇总一致（`ef28dafe…aae7e5` 前后相等，零写入实证）；并行会话文件（dsl-semantic-analysis、packages/ UI、docs/logs/）未入本 WI 变更集。
- 重钉义务演练（determinism 反证）：向 `_tmp/wi25-drill/` 副本注入漂移探针（篡改 recall-q1.txt 副本并同步其 pin 哈希）后以 `WI25_SCENARIO=drift-run WI25_DRIFT_ROOT=_tmp/wi25-drill` 跑 drift 测试——未登记漂移 exit 1（fail-loud）、登记 `driftRegister[adjudication=repin-required]` 后 exit 0、探针不落盘提交。

## Closure

- dispatch audit #audit-wi25-2026-12-28-0230-m7-wi25-adjudication-plan-1-1bbfe21a to audit-wi25
- accepted #audit-wi25-2026-12-28-0230-m7-wi25-adjudication-plan-1-1bbfe21a: independent closure deep audit pass — audit-wi25 (cold start, distinct from rev-wi25/exec-wi25) cold-replayed all 5 verify keys with results matching executor receipts (benchmark-check 5 题 exit 0 + double benchmark-verify byte-identical; routing+drift 7/7; adjudication 4/4; coverage 9/9 with the :241 drift failure confirmed eliminated and the fixture no longer reading `_tmp/wi2/coverage.json`; plan-status receipt integrity PASS exit 0); performed the mandated independent per-dimension recompute of `analysis-supremacy-adjudication-v1` from PRIMARY artifacts, all 7 dimensions matching the report (M1 denominator rows=15/dispositions=100865/modeled=73705/unknown=0/unmodeled=0 + live `check:coverage` strictGate=pass gateStatus=clean exit 0 runId cc-9629c1f3f83cfb6e; M2 verdict-library erp prove-enum 3301 + prove-fsm 254 + prove-arith unprovable 1 = total 3556/proved 3555, kms and iot all engines total=0; M3 bundle runId fc-1e8dd732e263d3d7 certificates=4, axes.coverage=unknown 4/4, verdict=unknown 4/4, not-covered 0; M4 wftask runId wtd-6bce46d1e0890044 total=7 proved=2/violated=4/unprovable=0/skipped=1 aliasCount=4, bean-guard beans=105 records=2136 runId bg-deaa1015a724acca; M5 recall snapshot recall-q1.txt dRecall=21/30=70% handEditRecall=6/37=16% residual=31; M6 arch-attribution gate re-run exit 0 total=136 attributed=136 unexplained=0 byCategory 77/39/30/0 entries=146 with the 146-vs-136 PROC-03 per-symbol expansion verified byte-identical to the committed ledger runId aa-d5a7d399ccb47cd3 while `npm run check:arch` honestly exits 1 fail=136, convergence --consistency exit 0 unexplained=0; M7 mc09 obligations=2 unprovable=1 + skipped(pinned-source-drift)=1, mc09-obligation-input regen command byte-identical); pin mechanism audited: recordedAtCommit 0d3792d resolvable in git history, all 20 input hashes match the committed files (20/20 recomputed), both snapshot-full faces byte-match the manifest, the re-bound benchmark replay was executed by the auditor itself (double-run byte-identical), and the drift duty truth table was proven live in a `_tmp` copy (no-drift pass; drift+registered adjudication pass; drift+unregistered exit 1; pinned-face corruption exit 1) with the probe not committed; language discipline audited: pre-audit report carried supremacyClaim=not-claimable with deepAudit.receiptId=null (correct), the claim closed set `{not-claimable|adjudicated-gated}` has no unconditional value in `tools/supremacy-adjudication.mjs`, all 8 pendingRegister entries carry evidence + reopeningCondition with none washed, and this audit rules per the roadmap constraint that "全面超过" is a CLAIM constraint and is NOT achieved, NOT claimed, and NOT claimable while the pending register is non-empty — WI25 therefore closes honestly as an adjudicated-gated work item (precedent WI23 partial closure; the roadmap constrains the claim, not the work item); protection verified: analyzed/ aggregate sha256 ef28dafeab21be600e34a312b603e2514adebb41da98b913809dd0f771aae7e5 unchanged before/after all audit runs (zero-write evidence), frozen fixtures + 29 MCP positions untouched, parallel-session files (dsl-semantic-analysis, packages/ UI, docs/logs/) not in this change set, erp/iot read-only, `_tmp` scratch (incl. `_tmp/wi24/consistency-wi24.json`, git-ignored regenerable input with fail-loud regeneration command) not committed; whole-file ownership verified over all 13 delivery paths including shared surfaces — the `analysis-capability-benchmark.json` and `answers.md` diffs contain ONLY the pin re-baseline changes (all four gate tokens strictGate/gateStatus/assertion/exitCode kept, no narrowing). Receipt written per Phase 3/OQ3 as a post-hoc revision: report runId adj-2bad6bf9efe6fd24 → adj-2b94abced12495f2 with `deepAudit.revision` predecessor pointer, `supremacyClaim` flipped to `adjudicated-gated`, flipped report passes adjudication-tests 4/4 and reruns byte-identical payload=a9520d2ed2e0133a5889128c2dbff846c6ab1a88e854e63112776877c44c0242 ownership=whole-files

- Closure record-note (adjudicated result statement): 经裁决（runId adj-2b94abced12495f2 @ pin-0d3792d, supremacyClaim=adjudicated-gated, deepAudit receiptId #audit-wi25-2026-12-28-0230-m7-wi25-adjudication-plan-1-1bbfe21a）：M1 分母/覆盖门 adjudicated（rows=15、dispositions=100865、modeled=73705、unknown=0、strictGate=pass）；M2 erp 六引擎 adjudicated（total=3556、proved=3555、unprovable=1）、kms/iot gated-pending（真实实例未落）；M3 证书机制 adjudicated @ pin（certificates=4）、全通道完备性 gated-pending（4/4 coverage=unknown）；M4 wftask ④–⑨ 与 bean-guard adjudicated（total=7 2/4/0/1；beans=105/records=2136）、①③ 真 Java harness gated-pending（ask-first 门）；M5 召回 adjudicated（dRecall=21/30=70%、handEditRecall=6/37=16%、residual=31，诚实低分）；M6 草稿门/29 MCP 位次/arch 归因 adjudicated（136/136、unexplained=0、check:arch 如实 exit=1）；M7 MC-09 adjudicated（obligations=2：unprovable 1 + skipped(pinned-source-drift) 1）、convergence unexplained=0。Pending register（8 条，逐条带 evidence + reopeningCondition，非空即禁无条件宣称）：harness-1-3-ask-first（条件：ask-first 门获批并记录 harness 重跑）、mc09-judgment-2-pending（② 判定义务接入 MC 面）、runtime-clauses-4-9-pending（④⑨ 差分扩面）、mc09-skipped-pinned-source-drift（erp 重新钉到 c889aab2f 或有意移钉后重跑）、verdict-library-kms-iot-empty（跨项目真实实例落盘并再生 verdict）、certificate-channel-completeness（七通道齐备后否定门全过）、hand-edit-recall-16（path-template 规则修复并重跑校准）、arch-erp-defect-awaiting-fix-30（ERP 修复落地后 check:arch 降类计数）。**「全面超过/全面超越同类系统」未被宣称、不被本收口支持，且在 pending register 非空期间不可宣称**——schema 无 unconditional 值、回执门与裁决句式纪律三重阻断成立。record-note 评估（bugs/lessons）：本轮无需立项 bug note——check-coverage :241 夹具漂移已在根因处修复并有回归测试；无需新立 lesson——漂移类已按 lesson-promotion 终点落为可执行检查（analysis-benchmark-drift.test.mjs 登记义务 + fail-loud 真值表），full-chain-drill 缺模块残留已在 Deferred But Adjudicated 登记后继。

## Deferred But Adjudicated

### full-chain-drill 缺模块失败

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: `tools/knowledge-query/src/knowledge-store.ts` 路径缺失属结构迁移残留（非活数据漂移类，非基准/裁决面）；修复路径属独立处置。
- Successor Required: `yes`（独立 bug-fix note 或工具路径修复项；reopening event = 任一 verify 面引用 `full-chain-drill` 时）

### kms/iot 真实语义实例与 4 证书全通道齐备

- Classification: `watch-only residual`
- Why Not Blocking Closure: 属 M7 内已如实登记的 gated-pending（WI21/WI22 交付边界），WI25 的职责是裁决其可见性而非补齐其内容；本 plan 明确不以人工批准为收口前置。
- Successor Required: `yes`（reopening event = ①③ harness ask-first 门获批 / 跨项目实例落盘 / 七通道扫描扩面，任一发生即触发对应维度复裁）

## Open Questions（执行前裁定）

1. pin 快照粒度：Q1 快照整份 `analysis-denominator-v1` 输出（约 100,865 行处置）是否落提交内？——建议只快照 replay 实际消费的 `summary`/`denominator` 汇总面 + 全量 sha256 清单，执行者按「replay 可复算 + 仓库体积」裁定并记录。
2. `strictGate` 语义漂移：WI24 后 strictGate=pass/unknown=0，Q1 快照当值与 WI18 原语义（fail/诚实录制）相反——重基线合法性按聚合题规则记录，不窄化（gate 状态 token 保留全部四值：strictGate/gateStatus/assertion/exitCode）。
3. 深度审计回执写入报告后报告 runId 变化（deepAudit 是输入的一部分）——裁定：`receiptId` 写入属报告的**后置修订**，修订版重算 runId 并在 `deepAudit.revision` 记前版 runId，避免自指。
