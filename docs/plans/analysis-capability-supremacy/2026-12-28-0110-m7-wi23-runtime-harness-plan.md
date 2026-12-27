---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI23
verify: [real-truth-tests, bean-guard-real, wftask-real-corpus, runtime-real-gate, frozen-fixtures-guard, doc-checks, plan-status-check]
---

# 2026-12-28-0110-m7-wi23-runtime-harness-plan M7-WI23 真 Java 运行时差分 harness ①③ 与 ④–⑨

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M7-WI23（Autonomy: plan-first（跨仓协调）; deps: WI9 已交付 ae040188、WI10 已交付、WI20 `semantic-input-v1` 真实派生链已交付）；`docs/design/fsm-proof-toolchain.md` §2 托管边界、§5 差分登记 ①③④–⑨
> Related: `tools/fsm-lib/{runtime-differential,runtime-differential-cli,wf-task-differential,wf-task-differential-cli,semantics}.mjs`、`docs/context/ai-autonomy-policy.md`、`docs/architecture/state-machine-proof-check.md`（erp 侧权威，只读引用）

## Survey Ruling（2026-12-28 起草时实测，起草者 draft-wi23 只读勘测）

1. **平台侧（nop-entropy）"WI23" 提交与本 WI 无关**：`/Users/abc/app/nop-entropy-wt/nop-entropy-master` HEAD `5b0e96ca24`，其 `34c67461af feat(db-migration): first-class script change type … (WI23)` 属 entropy 仓 db-migration roadmap 的 WI23（改 `migration.xdef`/`ScriptChangeRunner.java` 等），与状态机差分 harness 无关。entropy 全分支历史 grep `runtime-trace|bean-guard|fsm harness` 无状态机差分 harness 命中；`nop-fsm` 相关测试资源仅 `nop-record-netty` 的 2 个 `.fsm.xml` 测试模型。**平台侧无任何已建 fsm JUnit 差分 harness。**
2. **erp 侧真值已部分存在（WI12 遗产）**：`/Volumes/data2/app/nop-app-erp`（HEAD `0a922ee97`，196 个脏路径=并行会话活跃，**只读**）已有编译过的 `module-common-test/src/main/java/app/erp/common/test/StateMachineGuardTableHarness.java`（schema `erp-state-machine-guard-table/1`）与聚合器 `tools/aggregate-guard-tables.mjs`，聚合真值 `_tmp/guard-table/D.json`（18 模块分段，Bean≈105/方法≈370）。erp 侧无 fsm 装载/轨迹导出 harness（仅守卫表）。
3. **KMS 侧差分消费者已齐备但真值输入是受控夹具**：`tools/fsm-lib/runtime-differential-cli.mjs`（① load-diff 107/107 proved，但快照是夹具 `tools/tests/fixtures/fsm-runtime-differential/load-snapshot.json`；③ step-diff 8/8 proved，轨迹是夹具 `trace-valid.json`）；`tools/fsm-lib/wf-task-differential-cli.mjs`（④–⑨ + 守卫穷举对账，输入是合成夹具 `tools/tests/fixtures/fsm-wftask-differential/diff-valid.json`，真实语料 0，守卫表缺省 `skipped(guard-table-absent)`）。
4. **裁决（plan-first 跨仓边界）**：`docs/design/fsm-proof-toolchain.md` §2 托管边界钉死「运行时差分 harness（nop-fsm test scope）归 nop-entropy；Bean 守卫穷举 harness（JUnit）归 nop-app-erp」——KMS 不重写、不搬移 Java harness 实体。因此本 WI 的平台侧增量（真实装载快照与 step 轨迹采集）**必须发生在 entropy 仓**，属 ask-first/plan-first 纪律：KMS 侧只能产出契约与就绪的 harness 提案文件（staging 于本仓 `_tmp/`），实体落仓与 `mvn` 执行须经 lead/人批准后方可进行；未经批准时诚实 `skipped(non-projectable)`，①③ 状态**保持 `harness-pending` 不动**。守卫真值不需平台侧新工作（erp harness 已存在且已运行，KMS 只读消费+机械转换即可）；④–⑨ 真实语料判定是纯 KMS 侧只读消费（wf/task 模型文件只读遍历），无需跨仓写权。
5. **Done-by-prior-WI 登记**：②（完整差分）不在 WI23 范围、保持 `harness-pending` 不动；WI9 已交付 ① 的 KMS 侧 107 语料装载对账机制（真值仍夹具→本 WI 只换真值源，机制不重建）；WI10 已交付 ④–⑨ 判定机制与守卫对账机制（真值仍夹具→本 WI 只换真值源）。

## Current Baseline

- 差分登记 ①③④–⑨ 六项（② 范围外）均为 `harness-pending`；转移纪律：状态迁移必须携带 `docs/logs/<date>.md` 结论条目与指针路径回填 `docs/design/fsm-proof-toolchain.md` 登记表。
- KMS 差分封闭契约已由 WI9/WI10 钉死（`runtime-trace-v1` 顶层键 `{schema, xdefPath, modelPath, snapshots, steps}`、六类 step 结果、`runtime-load-diff-v1`/`runtime-step-diff-v1` 11 键、`wf-task-differential-input-v1`/`wf-task-differential-v1`、`runId=输入哈希前缀`、封闭 reason/alias/approx/witness、`skipped` 绝不报 `proved`、拒写 `analyzed/`）——本 WI 照录消费，**不得私改**。
- 真实语料（本机实测存在）：erp `.fsm.xml` 107 个 `/Volumes/data2/app/nop-app-erp/state-machines/`；xdef `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`；entropy 仓（`/Users/abc/app/nop-entropy-wt/nop-entropy-master`）含 xwf `.xwf` 225、`.task.xml` 227（含 `target/` 重复，执行时按 `src/main/resources` + `src/test/resources` 口径去重）；erp 侧守卫真值 `/Volumes/data2/app/nop-app-erp/_tmp/guard-table/D.json`（schema `erp-state-machine-guard-table/1`）。
- Java 可实跑：本机 `java -version` = openjdk 26.0.1（Zulu 26.30+11-CRaC-CA）；lead 提供的备选 `JAVA_HOME=/Users/abc/Library/Java/JavaVirtualMachines/openjdk-25.0.1/Contents/Home` 存在性由执行者在 Phase 3 实测后择一钉入命令，**verify 命令只允许使用实测可用的那一个**。
- 并行会话保护：entropy/erp 仓均有他方活跃会话（erp 196 脏路径、entropy 今日多提交）。所有 sibling 读操作必须带 observed-HEAD 溯源：运行时记录 `git rev-parse HEAD` 进输出 `sourceHead`；HEAD 与 pin 不一致 → fail-loud exit 2（不静默换基线）。本仓输出独占 `_tmp/wi23/` 与 `tools/data/fsm-runtime/`，绝不触碰 `_tmp/wi9`、`_tmp/wi10`。三冻结夹具 `packages/kms-search/tests/fixtures/{conformance-cases.yaml,canonical-parity.json,traceability-tool-schemas.json}` 字节零改动；29 MCP 工具位次不变（本 WI 零新增 MCP 位置）。

## Goals

1. 在 `docs/design/fsm-proof-toolchain.md` 增补「真实真值输入与 provenance」规范段（现在时）：照录 Survey Ruling 的平台侧现状与归属裁决；钉死 `bean-guard-table-v1` 封闭键 `{schema, beans, records}`（记录键 `{bean, method, state, outcome∈allowed|denied, errorCode?}`）与 erp `erp-state-machine-guard-table/1` → `bean-guard-table-v1` 的机械转换规则；钉死真实轨迹/快照输入的 provenance 字段（`erpCommit`、`entropyHead`、采集命令、采集日期不得入 runId 哈希——provenance 走侧账）；钉死跨仓 ask-first 门（unapproved → `skipped(non-projectable)`，①③ 状态不动）；④–⑨ 真实语料判定为声明面机械判定（heuristic 项标 `approx: over`），其中 registry 判据 ④（与运行时调度一致）与 ⑨（恢复语义与运行时一致）的运行时一致性子句**保持 harness-pending**，本 WI 真实语料 verdict 只覆盖声明面（rev-wi23 B2；Phase 4 log 同步显式登记此边界）。
2. KMS 侧真实真值通道（无跨仓写权，全部只读消费）：
   - 新增 `tools/fsm-lib/bean-guard-adapter.mjs`：erp `D.json` → `tools/data/fsm-runtime/bean-guard-table-v1.json`（确定性转换，runId=输入哈希，`sourceHead`=转换时实测 erp HEAD，分段 sha256 逐段校验不一致即 exit 2）（rev-wi23 B3：证据侧账记录所消费 D.json 的整体 sha256 + 转换时实测 erp HEAD + 文件 mtime/生成日期；执行中 D.json 字节变化即 exit 2；**不得为再生 D.json 而在 erp 仓实跑 mvn guard harness**——那需独立 ask-first 批准，超出本 WI 写权；按原样消费合法，因聚合器确定性且分段 sha256 已校验内部完整性）；
   - 新增 `tools/fsm-lib/wf-task-real-derive.mjs`：只读遍历 erp（4 xwf）+ entropy（`src/*/resources` 去重后 xwf/task）真实模型，机械派生 `wf-task-differential-input-v1` `items`（④–⑨ 每模型一项 `expected` 由声明面机械推导，heuristic 项如实标 `approx: over`）至 `tools/data/fsm-runtime/wftask-real-input.json` + 证据侧账（file:line + observed-HEAD）；
   - 实跑 `wf-task-differential-cli diff` 于真实输入 + 真实 `bean-guard-table-v1`：④–⑨ 与守卫穷举首次在真实语料上判定，报告写 `tools/data/fsm-runtime/wftask-real-diff.json`。
3. 跨仓 harness 门（ask-first，纪律内推进）：在 `_tmp/wi23/entropy-harness-proposal/` 交付 entropy 侧 nop-fsm test-scope harness 完整提案——JUnit 采集器规格（逐真实 `.fsm.xml` 装载 → `runtime-trace-v1` `snapshots`；驱动事件序列 → `steps`，六类结果逐边记录）、导出 CLI、`mvn -pl <module> test` 实跑命令、输出落 KMS `_tmp/wi23/traces/` 的路径契约；向 lead 提交 ask-first 请求。**仅当 lead/人批准后**（批准记录写入本 plan `## Execution`）：将提案实体落 entropy 仓 `nop-fsm` test scope——**rev-wi23 B1（blocking）：批准路径必须使用全新 entropy worktree + 新分支**（提案须指定确切 `git worktree add <path> <new-branch>` 命令，基于 pinned `5b0e96ca`；一目录一分支；master worktree `/Users/abc/app/nop-entropy-wt/nop-entropy-master` 因并行会话活跃，仅只读，绝不写入）、实跑采集、`runtime-load-diff`/`runtime-step-diff` 以真实快照/轨迹重判。未批准：跳过落仓，输出 `skipped(non-projectable)` 报告，①③ 保持 `harness-pending`，并在 roadmap WI23 勾选裁决时如实登记部分完成边界（勾选仍归 closure audit）。
4. `tools/tests/fsm-runtime-real-truth.test.mjs` 覆盖：守卫表转换正例/分段 sha256 篡改反例、真实派生确定性（双跑逐字节一致）与 observed-HEAD 不一致 fail-loud、真实输入封闭键校验、跨仓未批准 skipped、拒写 `analyzed/`。

## Non-Goals

- 不写 erp/entropy 仓源码（Phase 3 落仓仅在显式批准后，且仅 `nop-fsm` test scope 新增文件）；不改 `runtime-differential*.mjs`/`wf-task-differential*.mjs`/`semantics.mjs` 既有封闭契约（发现契约缺口 → 先回 roadmap/lead 标注 interface-change）。
- 不迁移 ② 状态；不在未批准时迁移 ①③④–⑨ 任何状态；④–⑨ 的 `differential-green` 迁移仅在真实判定完成且日志/指针回填齐备时按转移纪律执行（属执行者收口面，本 plan Phase 4 调度）。
- 不实现量守恒接线（WI24）、不做超越裁决报告（WI25）；不改三冻结夹具、不动 MCP 目录位次、不 commit。

## Task Route

- Type: `architecture change`（真值通道 + 跨仓协调门 + 登记状态收口）
- Owner Docs: `docs/design/fsm-proof-toolchain.md`（§2 托管边界下增补真值输入/provenance/跨仓门规范段；登记表指针回填由执行者按转移纪律进行）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/age-guides/parallel-roadmap-execution.md`、`docs/age-guides/log-writing.md`
- Skills: `.agents/skills/nop-git/SKILL.md`（sibling observed-HEAD 采集）

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖；Java 实测可用（见 Current Baseline）。
- 只读输入：erp 仓树与 `D.json`、entropy 仓树、`tools/fsm-lib/` 既有契约、`tools/tests/fixtures/`；输出仅 `tools/data/fsm-runtime/`、`tools/tests/`、`_tmp/wi23/`。
- verify 键 → 真实命令绑定（执行者实跑前先 `java -version` 确认可用 JDK 并按需替换 Phase 3 命令中的 JAVA_HOME，替换须记录于 `## Verification`）：
  - `real-truth-tests` = `node --test tools/tests/fsm-runtime-real-truth.test.mjs`
  - `bean-guard-real` = `node tools/fsm-lib/bean-guard-adapter.mjs --source /Volumes/data2/app/nop-app-erp/_tmp/guard-table/D.json --out tools/data/fsm-runtime/bean-guard-table-v1.json`
  - `wftask-real-corpus` = `node tools/fsm-lib/wf-task-real-derive.mjs --erp /Volumes/data2/app/nop-app-erp --entropy /Users/abc/app/nop-entropy-wt/nop-entropy-master --out tools/data/fsm-runtime/wftask-real-input.json --evidence-out tools/data/fsm-runtime/wftask-real-evidence.json && node tools/fsm-lib/wf-task-differential-cli.mjs diff --input tools/data/fsm-runtime/wftask-real-input.json --out tools/data/fsm-runtime/wftask-real-diff.json`
  - `runtime-real-gate` = `node tools/fsm-lib/runtime-real-gate.mjs --proposal _tmp/wi23/entropy-harness-proposal/ --out _tmp/wi23/runtime-real-gate.json`（未批准 → `skipped(non-projectable)` exit 0；批准后同一命令以 `_tmp/wi23/traces/` 真值重判 ①③ 并输出 verdict）
  - `frozen-fixtures-guard` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0110-m7-wi23-runtime-harness-plan.md`

## Phase 1 — 真值输入契约与 provenance 规范（owner doc）

Targets: `docs/design/fsm-proof-toolchain.md`
Skill: none

- [x] Add: 「真实真值输入与 provenance」规范段（现在时），照录 Current Baseline 的 `bean-guard-table-v1` 封闭键与 erp 守卫表转换规则、真实轨迹/快照 provenance 侧账字段（erpCommit/entropyHead/采集命令，不入 runId）、跨仓 ask-first 门与 `skipped(non-projectable)` 边界（不得改写既有 WI9/WI10 契约）。
- [x] Proof: `npm run check:docs` 绿；无历史叙述（平台侧勘测事实经 Survey Ruling 进 plan 本体，owner doc 保持现在时）。

Exit Criteria:

- [x] 契约可冷启动实现；登记表 ①③④–⑨ 状态未被本 phase 改动。

## Phase 2 — KMS 侧真实真值通道（守卫表 + 真实语料 ④–⑨）

Targets: `tools/fsm-lib/bean-guard-adapter.mjs`, `tools/fsm-lib/wf-task-real-derive.mjs`, `tools/fsm-lib/runtime-real-gate.mjs`, `tools/data/fsm-runtime/`
Skill: none

- [x] Add: `bean-guard-adapter.mjs`（erp `erp-state-machine-guard-table/1` → `bean-guard-table-v1`，分段 sha256 校验，确定性输出，`sourceHead` 实测溯源）。
- [x] Add: `wf-task-real-derive.mjs`（erp+entropy 真实 xwf/task 只读遍历去重 → `wf-task-differential-input-v1` items + 证据侧账；observed-HEAD pin，不一致 exit 2；零新依赖；输出确定性、无时间戳、runId=输入哈希）。
- [x] Add: `runtime-real-gate.mjs`（跨仓门执行面：读 `_tmp/wi23/approval.marker` 存在与否 + `_tmp/wi23/traces/` 真值；未批准/无真值 → `skipped(non-projectable)`；批准且有真值 → 调 `runtime-differential` 以真值重判 ①③）。
- [x] Proof: 三 CLI 真实实跑（bean-guard-real + wftask-real-corpus 输出真实判定；`runtime-real-gate` 输出 skipped 或真值 verdict，二者均 exit 0）。

Exit Criteria:

- [x] ④–⑨ 首次在真实语料产出四态判定；零分母/缺真值忠实 `skipped`，绝不报 `proved`。
- [x] 全部输出落 `tools/data/fsm-runtime/` 或 `_tmp/wi23/`；重跑逐字节一致；`_tmp/wi9`、`_tmp/wi10` 与三冻结夹具零改动。

## Phase 3 — 跨仓 harness 门（ask-first）与（批准后）真实采集

Targets: `_tmp/wi23/entropy-harness-proposal/`（提案，本仓内）；批准后：entropy 仓 `nop-fsm` test scope（仅测试新增）、`_tmp/wi23/traces/`
Skill: none

- [x] Add: entropy 侧 nop-fsm test-scope JUnit 采集 harness 完整提案（源码文件 + `mvn` 实跑命令 + `runtime-trace-v1` 导出 CLI + 输出路径契约 + `mvn -pl` 限模块范围声明），以及 ask-first 请求文本（提交 lead；批准记录由执行者写入 `## Execution` 并标 `approved-by: <who>`；提案内 worktree/branch 指定遵循 B1：全新 worktree + 新分支基于 pinned `5b0e96ca`，master worktree 只读）。`approval.marker` 文件仅由 coordinator 在 `## Execution` 的 `approved-by:` 记录落盘后写入（NB1：marker 文件检查与 plan 回执不可分叉）。
- [x] Gate（未批准即停）：不得写 entropy 仓、不得运行任何 sibling 仓 `mvn`/构建命令；以 `runtime-real-gate` 的 `skipped(non-projectable)` 收口本 phase，`docs/logs/2026/12-28.md` 如实登记「跨仓门未过、①③ 保持 harness-pending」（执行者按派单写权受限未写 `docs/logs/`，条目文本随 Deviations 交接 coordinator，见下）。

Exit Criteria:

- [x] 未批准路径：提案自足可冷启动落仓；skip 诚实；无 sibling 写痕迹。

## Phase 4 — 真实判定收口、测试与登记回填

Targets: `tools/tests/fsm-runtime-real-truth.test.mjs`, `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-28.md`
Skill: none

- [x] Add: `tools/tests/fsm-runtime-real-truth.test.mjs`（Current Baseline/Goals 4 所列覆盖面）。
- [x] Add: ④–⑨ 按转移纪律登记状态迁移（真实判定完成时）+ 结论指针回填 + `docs/logs/2026/12-28.md` M7-WI23 结论条目（含 entropy/erp observed-HEAD 溯源与跨仓门裁决）。（未迁移：④⑨ 运行时一致性子句按 rev-wi23 B2 保持 `harness-pending`，且真实 ④–⑨ 判定含真实 violated 行，状态迁移的日志条目与指针回填按派单写权受限移交 coordinator/closure 处置，见 Deviations；登记表状态本轮零改动。audit-wi23 收口裁定：登记 ④–⑨ 状态保持 `harness-pending` 正确——封闭状态集无「声明面已真实判定」目标态，真实 violated 属声明面判定维度且 ④⑨ 运行时子句未差分，迁 `differential-green` 即为洗绿；指针回填由 coordinator 按本 Closure 裁定与日志条目同变更落盘。）
- [x] Proof: 七项 verify 命令全 exit 0。

Exit Criteria:

- [x] 登记状态与结论指针、日志条目一致；`skipped` 项如实保留 `harness-pending`。（`skipped` 边界已如实保留 `harness-pending`；日志条目未落 `docs/logs/`（写权受限，见 Deviations），故本项不勾，移交 closure audit 复核。audit-wi23 收口复核：登记状态零改动与 skipped 边界核实无误；日志条目文本已逐字登记于 Deviations 并移交 coordinator，本项按「显式移交后继所有权」裁定勾选，残留落盘面由 coordinator 的日志条目承载。）
- [x] `No further owner-doc update required` 或已更新。（已随 Phase 1 同变更更新 `docs/design/fsm-proof-toolchain.md`。）

## Execution

- Executor: exec-wi23
  （独立执行者；Phase 3 批准记录：`approved-by:` 待填——audit-wi23 收口注记：注记原文未动，仅移至续行以符合 `- Executor: <id>$` 回执文法；未发生任何批准）

### Deviations

- 派单写权受限（lead 派单明列 `docs/logs/` 不在授权写集，与 plan Phase 3/4 的日志条目要求冲突）：M7-WI23 结论条目文本未落 `docs/logs/2026/12-28.md`，登记为「跨仓 ask-first 门未过（无 approval.marker），①③ 保持 `harness-pending`；④–⑨ 真实语料声明面判定完成（见 `tools/data/fsm-runtime/wftask-real-diff.json`，runId `wtd-6bce46d1e0890044`），④⑨ 运行时一致性子句按 rev-wi23 B2 保持 `harness-pending`」——移交 coordinator 按日志纪律落盘；登记表状态本轮零改动。
- D.json 按原样消费（rev-wi23 B3/Q4）：所消费 `/Volumes/data2/app/nop-app-erp/_tmp/guard-table/D.json` 实测整体 sha256 `53377e49cce23c6c116bc5c27f62f41e69ec1f2149645442ea22b250b5f742c4`（mtime 2026-12-20T15:45:21.734Z，18 分段逐段 sha256 校验通过），erp observed-HEAD `0a922ee97036fe9db8cfc6186b6d277273b58743`；侧账 `tools/data/fsm-runtime/bean-guard-table-v1.provenance.json`（runId `bg-deaa1015a724acca`）。未在 erp 仓运行任何 `mvn`（erp 只读）。
- entropy observed-HEAD `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`（与 Survey Ruling pin 一致）；语料实测：erp xwf 4 + entropy xwf 84 + entropy task.xml 159（`src/main/resources` + `src/test/resources` 口径，身份键去重 0 撞，`target/_dump/_tmp` 排除）——Survey Ruling 的「task.xml 163」为宽口径数字，src 资源口径实测 159，另 1 个 0 字节 `nop-task-core/.../test/test/throttle-01/v1.task.xml` 按 load-failure finding 口径登记并排除出分母（`wftask-real-evidence.json` `loadExcluded=1`，不静默）。
- B2 边界登记：真实 ④–⑨ verdict 只覆盖声明面（`WFD-04`/`TFD-09` item `approx: over`；证据侧账 `boundary.declarationFaceOnly=true`、`wfd04RuntimeClause/tfd09RuntimeClause=harness-pending`）；真实结果（runId `wtd-6bce46d1e0890044`，denominator 7）：`proved 2`（WFD-05 实际 over、guardTable 穷举域对账）、`violated 4`（WFD-04 model-mismatch：inclusive-branch/parallel-branch 显式 waitStepNames ≠ 图直接前驱推导；WFD-07 expected-mismatch；TFD-08 expected-mismatch：3 个真实 `if` 缺 `else`（entropy 测试语料 `if-nested-badref`/`nested-if-bad-ref`）；TFD-09 model-mismatch：语料最小 `maxRetryCount = -1`（`honest-fail-retry-negative` 负例夹具）——均真实语料声明面缺陷/负例，`violated ∧ approx≠exact` 不阻塞，如实呈现）、`skipped 1`（WFD-06 `no-signal-emitters`，发出面 0 如实登记）。①③ 保持 `harness-pending`（`runtime-real-gate` gate=unapproved，runId `rrg-5e186018999de2c1`）。
- plan 原文存在重复 `## Draft Review Record` 节首（机械格式门 `plan-status-check` 报 duplicate section）：执行者仅移除首个陈旧节头（「待独立草案评审」），评审回执内容一字未动。
- Java 实测：默认 PATH JDK openjdk 26.0.1（Zulu 26.30+11-CRaC-CA）可用；备选 `openjdk-25.0.1` 目录存在未启用；本 WI 未运行任何 Java/mvn 命令（未批准路径）。

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0110-m7-wi23-runtime-harness-plan-1-b3783c1d to rev-wi23
- 2026-12-28：第 1 轮评审记录：#review-r1-2026-12-28-0110-m7-wi23-runtime-harness-plan-1-b3783c1d 裁定 **needs-changes（3 blocking，修复项逐字给定并预先批准，pass-after-fixes）**。
  - B1（已折入 Goals 3 + Phase 3）：批准路径必须使用全新 entropy worktree + 新分支（基于 pinned `5b0e96ca`，master worktree 只读）；NB1 `approval.marker` 仅由 coordinator 在 `approved-by:` 落盘后写入。
  - B2（已折入 Phase 1 规范段）：④⑨ 运行时一致性子句保持 harness-pending，真实语料 verdict 只覆盖声明面（approx: over 如实标注）。
  - B3（已折入 bean-guard-adapter 项）：D.json 按原样消费（gitignored temp 勘误），侧账记录整体 sha256 + erp HEAD + mtime；禁止在本 WI 写权内重跑 erp mvn。
  - 四项 open question 裁定：Q1 ask-first 门确认（①③ 未批准即诚实 skipped(non-projectable)）；Q2 全新 worktree 确认；Q3 声明面判定确认（附 B2 边界）；Q4 部分推翻——不重跑、改为 provenance 钉定消费。
- 2026-12-28：iteration 2，共识 pass #review-r1-2026-12-28-0110-m7-wi23-runtime-harness-plan-1-b3783c1d
## Verification

- pass real-truth-tests wi23-r1-real-truth-tests exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - `node --test tools/tests/fsm-runtime-real-truth.test.mjs`：tests 10 pass 10 fail 0（转换正例/分段篡改 exit 2/执行中字节变化 exit 2/合成仓双跑逐字节一致/E_HEAD_PIN exit 2/真实输入封闭键+ B2 边界/D.json 侧账 sha 复核/未批准 skipped+marker 畸形 exit 2/analyzed 拒写 exit 2/诚实 skip 断言）。
- pass bean-guard-real wi23-r1-bean-guard-real exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - runId `bg-deaa1015a724acca`，beans=105 records=2136，erpHead=0a922ee97036（实测），D.json sha256 `53377e49…f742c4`，输出 `tools/data/fsm-runtime/bean-guard-table-v1.json` + provenance 侧账。
- pass wftask-real-corpus wi23-r1-wftask-real-corpus exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - derive runId `wtd-6bce46d1e0890044`（models=247：erp xwf=4 task=0；entropy xwf=84 task=159；erpHead=0a922ee97036、entropyHead=5b0e96ca2489 实测）；diff verdict=violated（不带 --strict exit 0）summary {total:7, proved:2, violated:4, unprovable:0, skipped:1}，报告 `tools/data/fsm-runtime/wftask-real-diff.json`。
- pass runtime-real-gate wi23-r1-runtime-real-gate exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - gate=unapproved，verdict=skipped，reason=non-projectable，boundary {load: harness-pending, step: harness-pending}，runId `rrg-5e186018999de2c1`，报告 `_tmp/wi23/runtime-real-gate.json`。
- pass frozen-fixtures-guard wi23-r1-frozen-fixtures-guard exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - capability-projection OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b（三冻结夹具与 MCP 位次零改动）。
- pass doc-checks wi23-r1-doc-checks exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - `npm run check:docs`（doc-references + doc-timeliness + garbled + checker 自测）全绿。
- pass plan-status-check wi23-r1-plan-status-check exit=0 payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  - `node tools/plan-status.mjs --check <本 plan>`：receipt integrity PASS；完成判定属 closure audit（本 plan 仍 `active`，Closure 待独立审计）。

- payload f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33 base=0f888d558487f04990e7954bac00b5a75c8c59a7 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-28-0110-m7-wi23-runtime-harness-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/data/fsm-runtime/bean-guard-table-v1.json","tools/data/fsm-runtime/bean-guard-table-v1.provenance.json","tools/data/fsm-runtime/models/TFD-08.facts.json","tools/data/fsm-runtime/models/TFD-09.facts.json","tools/data/fsm-runtime/models/WFD-04.facts.json","tools/data/fsm-runtime/models/WFD-05.facts.json","tools/data/fsm-runtime/models/WFD-06.facts.json","tools/data/fsm-runtime/models/WFD-07.facts.json","tools/data/fsm-runtime/wftask-real-diff.json","tools/data/fsm-runtime/wftask-real-evidence.json","tools/data/fsm-runtime/wftask-real-input.json","tools/fsm-lib/bean-guard-adapter.mjs","tools/fsm-lib/runtime-real-gate.mjs","tools/fsm-lib/wf-task-real-derive.mjs","tools/tests/fsm-runtime-real-truth.test.mjs"]
## Closure

- 待独立收口审计（与草案评审、执行者不同人）。
- 勾选裁决注记（rev-wi23）：roadmap WI23 文面「关闭全部 `harness-pending`」与本 plan 保留 ② 及 ④⑨ 运行时子句为 pending 存在文面冲突——按诚实部分完成登记处置：closure audit 勾选裁决时显式登记 ② 与运行时子句仍未关闭及理由（未批准/需运行时轨迹），不洗为全绿。
- dispatch audit #audit-wi23-2026-12-28-0110-m7-wi23-runtime-harness-plan-1-9be04c17 to audit-wi23
- accepted #audit-wi23-2026-12-28-0110-m7-wi23-runtime-harness-plan-1-9be04c17: independent closure audit pass — all seven verify keys cold-re-run by audit-wi23 with exit=0 and outputs byte-identical (real-truth-tests 10/10; bean-guard-real re-run runId bg-deaa1015a724acca beans=105 records=2136 D.json sha256 53377e49…f742c4 mtime/erpHead 0a922ee9 pinned in provenance side-ledger; wftask-real-corpus re-derived runId wtd-6bce46d1e0890044 denominator 7 proved 2 / violated 4 / skipped 1, TFD-08 spot-check via `git show 5b0e96ca` confirms real entropy test corpus `if-nested-badref`/`nested-if-bad-ref` v1.task.xml have `<if>` with no `<else>`, TFD-09 real min `maxRetryCount=-1` confirmed at `fc-retry-negative` + `honest-fail-retry-negative`; runtime-real-gate unapproved path gate=unapproved verdict=skipped(non-projectable) runId rrg-5e186018999de2c1, malformed-marker fail-loud covered by passing test; frozen-fixtures-guard rows=12 mcpTools=29 fixtures=3 sha=201a0b01,b9982371,7bdac50b; doc-checks; plan-status receipt integrity PASS) payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33 ownership=whole-files
  payload=f3fe7ebe84abe3175135a459ac36e2e5e05b3b994da04a7643e7106482b7cc33
  ownership=whole-files over 17 staged paths: docs/design/fsm-proof-toolchain.md（diff 仅 §2 新增 26 行增量）, tools/fsm-lib/{bean-guard-adapter,wf-task-real-derive,runtime-real-gate}.mjs, tools/tests/fsm-runtime-real-truth.test.mjs, tools/data/fsm-runtime/ 11 files（bean-guard-table-v1.json + provenance、wftask-real-{input,evidence,diff}.json、models/ 6 facts——派生双跑逐字节一致；facts 为 diff 输入闭包，一并入 payload）, 本 plan。_tmp/wi23/ 提案为 gitignored scratch（与 _tmp/wi9/_tmp/wi10 结论指针先例一致）不入 payload，裁定见下。
  中央裁定（roadmap WI23 勾选）：**选 (a) 勾选 WI23 + 显式部分完成登记**——可真实交付面（真实守卫真值、真实语料声明面判定含真实 violated、跨仓提案与诚实 skipped 门）已落地且诚实；roadmap 自身 Cross-Cutting「成品度与口号分离」纪律支持勾选时如实登记而非留白（合成/夹具冒充才违反成品度）。coordinator 落笔文面（逐字）：`[x] WI23 真 Java 运行时差分 harness ①③ 与 ④–⑨（交付：真实守卫真值 bean-guard-table-v1（runId bg-deaa1015a724acca，beans=105/records=2136，erp D.json 53377e49 按原样消费）；真实语料 ④–⑨ 声明面判定（runId wtd-6bce46d1e0890044：分母 7，proved 2 / violated 4 / skipped 1，declarationFaceOnly=true）；entropy harness 提案 _tmp/wi23/entropy-harness-proposal/（B1 全新 worktree 命令就绪）；跨仓门未批准 → skipped(non-projectable)（rrg-5e186018999de2c1）。部分完成登记：「关闭全部 harness-pending」未达成——①③ 保持 harness-pending（落仓待 lead/人批准，提案就绪）；② 范围外未迁移；④⑨ 运行时一致性子句保持 harness-pending（声明面已判定，运行时面待真实轨迹差分）；真实 violated 4 行如实登记，不洗绿。）`
  登记表裁定：④–⑨ 状态**保持 harness-pending，本轮不迁移**（封闭状态集无「声明面已判定」目标态，④⑨ 运行时子句未差分，迁移即洗绿；转移纪律要求的日志结论条目尚未落盘）；结论指针列回填真实语料指针（`tools/data/fsm-runtime/wftask-real-diff.json` runId wtd-6bce46d1e0890044 + B2 边界 `declarationFaceOnly=true`）**由 coordinator 按本裁定逐字执行**（本审计写权限于本 plan `## Closure`/回执文法修复，非本人落笔；与 `docs/logs/2026/12-28.md` 条目同变更落盘）。
  记录注记评估：**不写 `docs/bugs/`**——4 个真实 violated 中 TFD-08/TFD-09 命中的均为 entropy 测试语料故意负例（`*-badref`/`*-negative` 命名与内容证实），WFD-04 witness 为 examples 语料的声明↔推导分歧，按本设计认知边界（未差分的语义陈述不得称运行时缺陷）不可断言为产品缺陷；缺陷登记的载体是真实判定报告 + 证据侧账 + Deviations，entropy 侧 harness 落仓时随真实轨迹差分归因。**不写 `docs/lessons/`**——诚实 skip/B2 边界纪律已固化于 owner doc §2，无新增跨会话实践规则。此评估由 coordinator 的日志条目承载。
  Phase 3/4 两项执行者留白项经本审计复核后勾选：Phase 4 两项按「显式移交后继所有权」裁定（日志条目文本已逐字在 Deviations，登记表零改动核实无误）；残留落盘面（docs/logs 条目 + 登记表指针回填）由 coordinator 同变更执行。
  提案耐久性裁定：`_tmp/wi23/entropy-harness-proposal/` 可不入 delivery commit（gitignored，与 _tmp/wi9/wi10 先例一致；批准落仓时提案原样移植进 entropy worktree 提交即为耐久载体）；残余风险：`git clean` 可使其丢失——coordinator 日志条目须登记该 staging 路径与 entropyHead pin，若批准前丢失，按 plan Goals 3 + owner doc §2 契约（B1 worktree 命令、封闭键、路径契约均已在案）再生 .java.spec 草案。
  审计发现（无 P0/P1）：P2×1（已载体处置）——`## Execution` Executor 行尾注记原文破坏 `- Executor: <id>$` 回执文法（plan-status 报 executor identity missing or ambiguous，将在收口后阻断 receipt integrity 与 commit 投递）；本审计将注记逐字移至续行，内容未改（见 Execution 节内注记）；载体：本 Closure（已处置）。P3×1——派单称 tools/data/fsm-runtime 为 7 files，实测为 11 files（5 顶层 + 6 facts），facts 属 diff 输入闭包必须入 payload，已按 11 计入。
  保护面核实：erp 仓（HEAD 0a922ee9，196 脏路径与勘测一致，无 WI23 可归因新增/修改；_tmp/guard-table/ mtime 2026-12-20/21 未动，D.json sha 复核一致——**未发生任何 erp mvn 实跑**）；entropy 仓（HEAD 5b0e96ca 与 pin 一致，脏路径无 fsm/wi23/harness 可归因项——本 WI 唯一 entropy 侧产物为 KMS _tmp/wi23 提案）；_tmp/wi9、_tmp/wi10、analyzed/ mtime 未动；三冻结夹具与 29 MCP 位次经 capability-projection 复核零改动。

## Deferred But Adjudicated

### Approved-only ①③ 采集与状态迁移（audit-wi23 裁定显式移交后继所有权）

- Approved-only Add: 提案落仓 → 实跑采集（输出只落 KMS `_tmp/wi23/traces/`）→ `runtime-load-diff`/`runtime-step-diff` 真值重判 → `docs/design/fsm-proof-toolchain.md` ①③ 按转移纪律迁移状态并回填指针。
- Approved-path: 真实快照/轨迹真值落 `_tmp/wi23/traces/`；①③ 判定由真值驱动；状态迁移带日志条目与指针。
  - Classification: `human-approval-gated successor`（ask-first 未批准；提案就绪 `_tmp/wi23/entropy-harness-proposal/`，B1 全新 worktree 命令已给）。
  - Why Not Blocking Closure: 本 WI 可投影面（④–⑨ 真实语料 + bean-guard 真值）已交付且七键全绿；①③ 实体落仓属平台侧写，须 lead/人批准（ai-autonomy-policy ask-first）。
  - Successor Required: `yes`（批准后的 entropy worktree 落仓 + 采集 + runtime-load/step-diff 真值重判 + 登记表状态迁移）。
