---
status: active
mission: analysis-capability-supremacy
work-item: M8-WI26
verify: [harness-test, harness-export, trace-contract, doc-checks, plan-status-check]
---

# M8-WI26 entropy nop-fsm 真实装载/轨迹采集 harness 落仓与采集

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` WI26（M8；deps none；Autonomy: ask-first）。
> Related: `docs/plans/analysis-capability-supremacy/2026-12-28-0110-m7-wi23-runtime-harness-plan.md`（ask-first 门与 proposal 的首次落盘）、`docs/design/fsm-proof-toolchain.md` §2「真实装载/轨迹采集 harness 设计」/ §5 `runtime-trace-v1`、`_tmp/wi23/entropy-harness-proposal/`（staging 提案）。
> Owner docs: `docs/design/fsm-proof-toolchain.md`（技术设计权威）、`docs/context/project-context.md`。

## Current Baseline

- 2026-12-28 07:20 实测：analysis-capability-supremacy roadmap 25/25（M1–M7）已勾选；**M8 仅剩 WI26（ask-first）+ WI27（plan-first，deps WI26）**。WI27 不在本 plan 范围。
- WI23 已交付跨仓门执行面 `tools/fsm-lib/runtime-real-gate.mjs`：缺省 marker 路径 `_tmp/wi23/approval.marker`（封闭键 `{schema:'wi23-approval-marker-v1', approvedBy, approvedAt, plan, branch, worktree}`），缺省 traces 目录 `_tmp/wi23/traces`。marker 缺席 → `verdict: skipped, reason: non-projectable, boundary {load: harness-pending, step: harness-pending}`。
- **本 plan 的 ask-first 批准依据（用户直接指令）**：用户以 objective「执行analysis-capability-supremacy-roadmap.md直到彻底完成」直接要求执行到 roadmap 全完成；WI26 是 roadmap 内明列项，其交付与批准后的动作序列已写入 roadmap + `docs/design/fsm-proof-toolchain.md` §2 + `_tmp/wi23/entropy-harness-proposal/`。coordinator 据此在 `## Execution` 记 `approved-by: user ...` 后才写 marker；批准范围严格限定为提案动作序列（B1 新 worktree/分支、test-scope 新增 Java harness 文件、mvn/git 采集、KMS `_tmp/wi23/traces/` 产出），不得外扩。
- staging 提案的既有缺陷（落仓时必须按实测校正，写入 Deviations 与 owner doc）：
  1. 提案写模块 `nop-fsm/nop-fsm-core`、包 `nop.fsm.test`；entropy 仓实际模块是 **`nop-utils/nop-fsm`**（`nop-utils/pom.xml` 含 `<module>nop-fsm</module>`），实际包是 **`io.nop.fsm`**（既有 `src/test/java/io/nop/fsm/TestStateMachine.java`）。两处 `.spec` 只是注释骨架（`throw new UnsupportedOperationException`），**不是可运行实现**。
  2. 提案写 `load-snapshot.json` 为数组 `[ {modelPath, stateValue, expectedNormalized}, ... ]`；但 KMS 消费侧 `tools/fsm-lib/runtime-differential.mjs` 的 `loadDiff` 要求 **`runtime-load-snapshot-v1`**：`{schema, corpus, xdefPath, models}`，`models[corpusRel].expectedNormalized === normalizedView(model)`（或 `normalizedHash`）。trace 的 `snapshots` 才是 `{stateValue, expectedNormalized}` 数组（`expectedNormalized = normalizedView(model, stateValue)`）。
  3. 提案的 manifest 只有 5 键 `{schema, xdef, corpusDir, loadSnapshot, stepTraces}`，而正式设计 §2 要求 manifest 含文件清单 + sha256 + entropyHead + mvn 命令，roadmap WI26 亦要求「manifest 含 sha256+entropyHead」。
  4. `runtime-real-gate.mjs` 的 `readManifest` 目前对 `MANIFEST_KEYS` 调用 `assertClosed`（强制全部为 string），与 `stepTraces` 必须是数组自相矛盾。**本 plan 不改 gate**（WI27 的「真值重判」范围）；但 WI26 产出的 manifest 必须落记录为最终契约。
- 真实语料/工具实测：erp `.fsm.xml` 共 **107** 个（`/Volumes/data2/app/nop-app-erp/state-machines` 下递归；0 字节文件 0 个；4 手写顶层 + 103 `generated/`）；xdef = `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`（4549 bytes）。默认 PATH JDK = openjdk 26.0.1（Zulu 26.30+11-CRaC-CA），Maven 3.9.12；`nop-utils/nop-fsm/pom.xml` 已依赖 `nop-core`/`nop-xlang`/`junit-jupiter`。
- entropy master worktree `/Users/abc/app/nop-entropy-wt/nop-entropy-master` 观察时（2026-12-28 07:35）HEAD = `ba7f7075abc46444d593ca31c698c0528e6b5d71`（并行会话已前进 2 commits，带未提交改动）——**只读，不得写入**。B1 pin 仍是 `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`（新 worktree 的基座，不随 master 前进而 silent re-baseline）。erp 仓观察 HEAD = `67780e7947168cef497721eff1b767ae99f9fc04`，`state-machines/` 当前干净（**只读**）。批准路径必须用 B1 全新 worktree + 新分支：
  `git -C /Users/abc/app/nop-entropy-wt/nop-entropy-master worktree add /Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness -b wi23-fsm-runtime-harness 5b0e96ca2489a6df411fd9bd87d782e1d67149e2`
- KMS 工作树当前带并行会话未提交改动（search UI/store 等，非本 WI；观察时 `git status --short` 共 35 行，md5 `bc71185bec878579190f4dda1182b37d`）；执行前记录基线快照（行数+md5+清单），执行后对照，绝不 stage 其它改动。

## Goals

- 在 **全新 entropy worktree + 新分支**（基座 `5b0e96ca...`）内 test scope 落仓真实 Java harness：`FsmRuntimeTraceCollector`（JUnit 5 采集）与 `ExportTraceCli`（导出 CLI），**只新增文件、零既有文件修改**，并在该分支做一次本地提交。
- 对 107 个真实 erp `.fsm.xml` 用真实 Java xdsl/xdef 装载与真实 `StateMachine` 运行，产出确定性 `runtime-trace-v1`（逐模型 snapshots + steps，六类 expectedKind）、`runtime-load-snapshot-v1`（可被 KMS `loadDiff` 消费）与带 `sha256` + `entropyHead` + `mvnCommand` 的 `manifest.json`，全部只落 KMS `_tmp/wi23/traces/`。
- 形成可独立复核的 trace 契约测试（KMS 仓 `tools/tests/fsm-harness-trace-contract.test.mjs`）与 owner doc 校正；为 WI27 的真值重判提供唯一事实输入。

## Non-Goals

- 不做 WI27 的 `runtime-load-diff` / `runtime-step-diff` 真值重判、差异归因、①③ 状态迁移、`analysis-supremacy-adjudication-v1` 的 M4/pending register 同步。
- 不修改 `tools/fsm-lib/runtime-real-gate.mjs`（其 manifest 校验缺陷、`stepTraces` 数组断言与批准路径测试归 WI27）。
- 不写 erp 仓、不改 entropy master worktree、不改既有 entropy 文件、不 `-am` 全量构建、不跑 erp `mvn`。
- 不把 `_tmp/wi23/traces/` 提交进 KMS 文仓（scratch 产出）；不把 WI26 结论写成「①③ 已差分」（那属 WI27）。
- 不改 M1–M7 已交付数据面；不触碰冻结夹具；不写 `analyzed/`。

## Task Route

- Type: cross-repo test-scope harness landing + real trace collection（契约/集成面，plan-first + ask-first）。
- Owner docs: `docs/design/fsm-proof-toolchain.md` §2（harness 设计）、§5（`runtime-trace-v1`/`runtime-load-diff-v1`/`runtime-step-diff-v1` 冻结键）。
- Consumer: `tools/fsm-lib/runtime-differential.mjs`（`loadDiff`/`stepDiff`/`validateTrace`）、`tools/fsm-lib/runtime-real-gate.mjs`（WI27 修）。
- Skill: none（不涉 DSH；不涉 Office）。

## Infrastructure And Config Prereqs

- 批准与 marker（coordinator 在 `## Execution` 记 `approved-by:` 后写）：`_tmp/wi23/approval.marker` = `{"schema":"wi23-approval-marker-v1","approvedBy":"user","approvedAt":"2026-12-28","plan":"docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md","branch":"wi23-fsm-runtime-harness","worktree":"/Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness"}`。
- entropy worktree：`/Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness`，分支 `wi23-fsm-runtime-harness`，基座 `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`。所有 `mvn`/`git` 都在该 worktree 内执行（`cd <worktree>` 或 `mvn -f <worktree>/pom.xml -pl nop-utils/nop-fsm ...`），master worktree 只读。
- 精确命令（verify 键对应；路径按实际环境）：
  - `harness-test`: `mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector -Derp.fsm.corpus=/Volumes/data2/app/nop-app-erp/state-machines -Derp.fsm.xdef=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef -Dwi23.trace.out=/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces`（在 entropy harness worktree 根执行；exit 0）。
  - `harness-export`: `mvn -q -pl nop-utils/nop-fsm test-compile dependency:build-classpath -Dmdep.outputFile=/tmp/wi23-cp.txt` 之后 `java -cp "nop-utils/nop-fsm/target/test-classes:nop-utils/nop-fsm/target/classes:$(cat /tmp/wi23-cp.txt)" io.nop.fsm.ExportTraceCli --corpus ... --xdef ... --out-dir /Volumes/data2/app/nop-app-kms/_tmp/wi23/traces`（在工作树根；exit 0）。`dependency:build-classpath` 只出依赖 jar，故 classpath 必须含 `target/test-classes` 与 `target/classes` 两个模块输出目录；若依赖插件不可用，可在 `## Verification` 记录不切全量构建的等价可复现 classpath 取法。
  - `trace-contract`: `WI23_TRACE_REQUIRED=1 node --test tools/tests/fsm-harness-trace-contract.test.mjs`（KMS 仓根；`WI23_TRACE_REQUIRED=1` 时缺 manifest 必须 fail-loud，默认无 env 才允许明确 skip 并打印重采集命令）。
  - `doc-checks`: `npm run check:docs`（KMS 仓根）。
  - `plan-status-check`: `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md`。
- 语料只读；`_tmp/wi23/traces/` 是唯一输出目录（可另建 `_tmp/wi23/traces-run2/` 做确定性对照，最后清理）。

## Phase 1 — 批准落记、全新 entropy worktree 与真实 Java harness 落仓

Targets: entropy 新 worktree 的 `nop-utils/nop-fsm/src/test/java/io/nop/fsm/FsmRuntimeTraceCollector.java`、`nop-utils/nop-fsm/src/test/java/io/nop/fsm/ExportTraceCli.java`（必要时同包 test-scope 辅助文件），`_tmp/wi23/approval.marker`（coordinator 写），`docs/design/fsm-proof-toolchain.md`
Skill: none

- [x] Decision: coordinator 在 `## Execution` 记 `approved-by: user — objective「执行analysis-capability-supremacy-roadmap.md直到彻底完成」`（2026-12-28）并落 `_tmp/wi23/approval.marker`（六键封闭 `{schema, approvedBy, approvedAt, plan, branch, worktree}`、全部非空；approvedAt=`2026-12-28`）；执行者在 `## Execution` 记 `- Executor: exec-wi26`。
- [x] Add: 按 B1 命令创建全新 worktree + 分支（基座 `5b0e96ca...`）。创建前后记录 `git -C /Users/abc/app/nop-entropy-wt/nop-entropy-master rev-parse HEAD` 与 `status --porcelain` 的对照（证明 master 只读）。
- [x] Add: `FsmRuntimeTraceCollector`（真实实现，JUnit 5）：从 `-Derp.fsm.corpus=/...`（默认 erp 语料路径）与 `-Derp.fsm.xdef=...`（默认 erp xdef 路径）枚举 `.fsm.xml`（递归、相对路径 UTF-8 序、不跳过任何文件）；用 entropy 真实 xdsl/xdef 装载 API（如 `DslModelParser`/`SchemaLoader`，以仓内可用 API 为准）构造 `io.nop.fsm.model.StateMachineModel`；逐模型构造 `runtime-trace-v1`：`snapshots` = 每个声明 stateValue 一条 `{stateValue, expectedNormalized}`，`expectedNormalized` 必须是 KMS `normalizedView(model, stateValue)` 同形（`stateValue, stateValueType, ignoreUnknownTransition, states[], edges[], findings[], unsupported[], stats`；states 含 fullStateId/stateValue/final/initial/onDone/onError，edges 含 id/from/container/event/target/kind(+when)）；`steps` = 逐叶子状态 × 事件等价类的真实运行结果。
- [x] Add: 事件矩阵（真实结果为准；六类封闭结果可复现，真实不可达类允许 0 但须记录结构原因——实测语料无 `ignoreUnknownTransition=true` 模型、无悬挂 target/复合状态，故 `ignored`/`error:undefined-state` 预计为 0，不得合成假模型凑数）：(a) 声明事件的等价类代表（字面、`*foo`/`foo*`/`*foo*`/`*`/`**` 各按 `StringHelper.matchSimplePattern` 口径选取可命中的代表事件）；(b) 全不匹配探针事件（如 `__wi26_no_match__`）；(c) 不存在 stateValue 探针（如 `__WI26_NO_SUCH_STATE__`，event 取矩阵首事件），用真实 `StateMachine.transit` 得到 `error:unknown-state-value`；(d) `expectedKind` 由真实运行结果映射六类（正常 → `transition` + `transitionId`；`ignoreUnknownTransition` 无匹配 → `ignored`；守卫异常 → `guard-error`；无匹配 → `error:no-transition-for-event`；目标解析失败 → `error:undefined-state`；未知 stateValue → `error:unknown-state-value`），不得用 JS 语义反推。守卫策略钉死：**统一使用空绑定上下文**（不注入变量，`IEvalContext` 取空），真实调用 `StateMachine.transit`，运行期守卫求值异常如实映射 `guard-error`；`guardEvalResult` **缺省省略**，仅当显式注入布尔守卫结果时才携带（WI26 真实语料采集不注入）；同一 `(state,event)` 可因不同来源重复出现（与 KMS stepDiff 逐条对账语义一致）；(f) 每个模型 steps 非空、snapshots 非空。
- [x] Add: `ExportTraceCli`（`io.nop.fsm.ExportTraceCli`，test scope）：`--corpus <dir> --xdef <file> --out-dir <dir>`，复用同一采集实现；逐模型 trace 文件名 = 语料相对路径 `/`→`__` + `.trace.json`（UTF-8 排序）；写 `load-snapshot.json` = `runtime-load-snapshot-v1` 形态 `{schema, corpus, xdefPath, models}`，`models[corpusRel].expectedNormalized = normalizedView(model)`（全模型视图，`stateValue=null`）；写 `manifest.json` = 封闭键 `{schema:'wi23-trace-manifest-v1', xdef, corpusDir, loadSnapshot, stepTraces, entropyHead, entropyBase, erpCommit, mvnCommand, sha256, inputs, loadFailures}`：`stepTraces` 为全部 trace 文件名的 UTF-8 排序数组；`sha256` 为 `{loadSnapshot, 各 trace 文件名 → 64-hex}`（输出面）；`inputs` = `{xdefSha256, models: {corpusRel → sha256}}`（语料输入面：xdef 与 107 个 `.fsm.xml` 的 64-hex）；`entropyHead` = harness 提交后 worktree HEAD（40-hex）；`entropyBase` = `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`；`erpCommit` = 采集时 erp `git rev-parse HEAD`（40-hex）；`mvnCommand` = 实际采集命令字符串；`loadFailures` = 装载失败 `{modelPath, reason}` 数组。路径字段：trace `xdefPath`/`modelPath`、manifest `xdef`/`corpusDir` 均为 **绝对路径**（KMS 进程 cwd 可读）；`loadSnapshot` 与 `stepTraces` 是相对 traces 目录的文件名，由 gate `path.resolve(tracesDir, ...)` 解析。采集前后重算语料输入 sha256，若变化 fail-loud exit 2（不写半套产物）。输出无时间戳、确定性排序、只写 `--out-dir`，不写语料仓。**装载失败策略**：任何模型装载失败 → `loadFailures` 非空 → 本 plan 不得 closure（先修装载或如实记录 blocking deviation），验收要求 `loadFailures` 为空、107/107 有非空 snapshots/steps。
- [x] Follow-up: `docs/design/fsm-proof-toolchain.md` §2 用现在时校正正式设计：模块 `nop-utils/nop-fsm`、包 `io.nop.fsm`、load-snapshot `runtime-load-snapshot-v1` 形态、manifest 键集（含 `sha256`/`inputs`/`entropyHead`/`entropyBase`/`erpCommit`/`mvnCommand`/`loadFailures` 与绝对/相对路径约定）。
- [x] Proof: 在 harness worktree 提交一次本地 commit（只含新增 test-scope 文件）；`git -C <worktree> diff --name-status 5b0e96ca...HEAD` 仅 `A` 行且全部位于 `nop-utils/nop-fsm/src/test/java/io/nop/fsm/`；`git -C <worktree> log -1 --format=%H` 记入 `## Verification`（= manifest `entropyHead`）。

Exit Criteria:

- [x] 新 worktree/分支存在且基座正确；entropy master 与 erp 仓零写入（HEAD/status 对照记录在案）。
- [x] 真实 Java harness 已落仓并提交，只有 test-scope 新增文件，无占位 `UnsupportedOperationException`。
- [x] Owner doc 已校正为实际模块/包/契约；approval marker 六键合法落盘。

## Phase 2 — 真实语料采集、导出契约与确定性

Targets: `_tmp/wi23/traces/`（`manifest.json`、`load-snapshot.json`、`*.trace.json`）、`tools/tests/fsm-harness-trace-contract.test.mjs`
Skill: none

- [x] Proof: 在 worktree 根实跑 `harness-test` 命令（JDK 26.0.1）exit 0；产出 107 个 `.trace.json` + `load-snapshot.json` + `manifest.json`；记录 trace 数、`loadFailures`（必须为空数组）、snapshots/steps 总数与六类 expectedKind 分布（含 0 类的结构原因：语料无 `ignoreUnknownTransition=true`、无悬挂 target/复合状态）。
- [x] Proof: 实跑 `harness-export`（test-compile + classpath + `io.nop.fsm.ExportTraceCli`）exit 0；记录实际命令与静默输出/退出码；确认 `--out-dir` 只落 KMS `_tmp/wi23/traces/`。
- [x] Proof: 确定性双跑：同一 worktree HEAD 再导出到 `_tmp/wi23/traces-run2/`，逐文件 `sha256` 与 canonical dir 完全一致（`cmp`/`diff -r` 零差异）；manifest 的 `sha256` 映射逐文件复算一致；`inputs` 的 xdef/107 模型 sha256 与当前语料复算一致（漂移 fail-loud）；`entropyHead === git rev-parse HEAD`、`erpCommit === erp git rev-parse HEAD`；`stepTraces.length === 107`；`loadSnapshot.models` 覆盖 107 个相对路径（与语料枚举一致）。清理 run2 目录。
- [x] Add: `tools/tests/fsm-harness-trace-contract.test.mjs`：消费 `_tmp/wi23/traces`（`WI23_TRACE_REQUIRED=1` 时缺 manifest **fail-loud** 并打印重采集命令；未设 env 才允许明确 skip 且不得计为实断言）：manifest 键集/类型（含 `inputs`/`entropyHead`/`erpCommit`）、`sha256` 全量复算、`inputs` 复算（xdef+107 模型）、107 条 stepTraces 与语料相对路径一一对应且文件名符合 `__` 规则、绝对/相对路径约定（`xdef`/`corpusDir`/trace `xdefPath`/`modelPath` 绝对；文件名相对 traces 目录）、`validateTrace`（`tools/fsm-lib/runtime-differential.mjs`）逐条通过、每 trace snapshots/steps 非空、load-snapshot 形状与 `loadDiff` 可消费（断言 `schema`/`models` 且以 `loadDiff` 对真实语料对账，至少能跑通并得出合法 verdict）、并断言六类 expectedKind 实数分布封闭且合计 = steps 总数。
- [x] Proof: `WI23_TRACE_REQUIRED=1 node --test tools/tests/fsm-harness-trace-contract.test.mjs` exit 0（在有痕迹的当前工作区，实断言、非 skip）。

Exit Criteria:

- [x] 107/107 模型均产出 trace（每 trace snapshots>0、steps>0；`loadFailures` 为空）；manifest sha256 逐文件可复算、inputs 复算一致；双跑逐字节一致；entropyHead 与 worktree HEAD 一致、erpCommit 与 erp HEAD 一致。
- [x] 契约测试真实消费产物，闭集分布与总分母自洽（失败即 fail-loud）。

## Phase 3 — 全量验证、保护面核对与收口

Targets: `tools/tests/fsm-runtime-real-truth.test.mjs`（marker 激活适配）、`docs/logs/2026/12-28.md`、按需 `docs/design/fsm-proof-toolchain.md`、本 plan
Skill: none

- [x] Proof: marker 激活后的既有负向测试适配：`tools/tests/fsm-runtime-real-truth.test.mjs` 的「跨仓未批准」用例显式传临时不存在 `--marker`（不再依赖默认 marker 缺席），保持 marker 畸形/封闭键超集 fail-loud 断言不变；`node --test tools/tests/fsm-runtime-real-truth.test.mjs` exit 0；记录测试数。
- [x] Proof: 五 verify 键逐键实跑，并在 `## Verification` 落 `- pass <key> <runId> exit=0` 行（`harness-test`/`harness-export`/`trace-contract`/`doc-checks`/`plan-status-check`）；`node tools/plan-status.mjs --check <本 plan>` 报 receipt integrity PASS。
- [x] Proof: 保护面核对 — 执行前先记 KMS `git status --short` 基线（行数+md5+清单；观察时 35 行 md5 `bc71185bec878579190f4dda1182b37d`），执行后逐项对照；`analyzed/` 零改动；三冻结夹具零改动；entropy master 只读（HEAD/status 前后对照）；KMS 并行会话未提交改动未被触碰/未纳入本 WI；`_tmp/wi23/entropy-harness-proposal/` staging 未回写；`git status --short` 中本 WI 写集仅 plan/design/tests/log（roadmap 勾选仅 coordinator 在 closure 后写）。
- [x] Follow-up: `docs/logs/2026/12-28.md` WI26 条目（交付内容、ask-first 批准依据、entropy worktree/branch/commit、trace−manifest sha256/runId、六类 expectedKind 分布、实跑验证结果、record-note 评估：bug note/lesson 是否立项或"无立项"的考虑记录）。
- [x] Follow-up: 将 `## Verification` 的 `payload` 行与已验证路径清单（本 WI 的 KMS 写集）交给 coordinator 做闭包审计/交付。

Exit Criteria:

- [x] 五 verify 键全绿且逐键有 pass 行；`trace-contract` 以 `WI23_TRACE_REQUIRED=1` 实断言通过；`plan-status-check` PASS（status 仍 active，Closure 待独立审计）。
- [x] 保护面零越界记录在案；log 条目已写（含 record-note 评估）。
- [x] 真实产物与 owner doc/测试三者一致（契约、sha256、entropyHead、107 分母可复核）。

## Execution

- approved-by: user — 直接 objective「执行analysis-capability-supremacy-roadmap.md直到彻底完成」（2026-12-28；coordinator 落记）授权 roadmap WI26 ask-first 的窄范围动作（新 worktree/分支、test-scope 新增 Java harness、采集产 `_tmp/wi23/traces/`）；2026-12-28 写 `_tmp/wi23/approval.marker`。
- Executor: exec-wi26

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0730-m8-wi26-entropy-harness-plan-1-9c4e2a7b to rev-wi26
- 2026-12-28：iteration 1，共识 needs-changes #review-r1-2026-12-28-0730-m8-wi26-entropy-harness-plan-1-9c4e2a7b
  - B1–B8 已全部折入本 plan：marker 六键；entropy master 观察 HEAD/erp 观察 HEAD 入基线（pin 不变）；manifest 增 `erpCommit`+`inputs`（xdef/107 模型 sha256）与漂移 fail-loud；export classpath 含 `target/classes`；守卫统一空绑定上下文且默认不注入 `guardEvalResult`；`loadFailures` 非空即不得 closure；绝对/相对路径约定；`WI23_TRACE_REQUIRED=1` fail-loud 模式。原「五键」措辞均改六键。
- dispatch review #review-r2-2026-12-28-0730-m8-wi26-entropy-harness-plan-2-7f3a1c9d to rev-wi26
- 2026-12-28：iteration 2，共识 pass #review-r2-2026-12-28-0730-m8-wi26-entropy-harness-plan-2-7f3a1c9d

## Verification

- payload 026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910 base=f3a51c99d062cb77de3ce4b91963b1bccd4bd3a9 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/tests/fsm-harness-trace-contract.test.mjs","tools/tests/fsm-runtime-real-truth.test.mjs"]
- pass harness-test wi26-r1-harness-test exit=0 payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910
  - 在 harness worktree 根（HEAD `bbcbc15812bfdd4e4501972b565f3dd815f7df0b`）实跑 `mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector -Derp.fsm.corpus=/Volumes/data2/app/nop-app-erp/state-machines -Derp.fsm.xdef=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef -Dwi23.trace.out=/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces`：exit 0。日志摘要 `WI26 harness-test models=107 traces=107 snapshots=424 steps=2364 loadFailures=0 outOfVocabularyCells=1 kinds={transition=519, ignored=0, guard-error=3, error:no-transition-for-event=1735, error:undefined-state=0, error:unknown-state-value=107}`。产物 `_tmp/wi23/traces/` 共 109 文件 = 107 个 `*.trace.json` + `load-snapshot.json` + `manifest.json`；manifest sha256 `9761c57c457d85d9149c3109c8e2c30c6267edd8ccc187e9d4ee9dfcc9fcc5e2`，load-snapshot sha256 `70793723bb044d91623003c701842dca6d9d9e4626ad995c2426683e087eaef4`；manifest `entropyHead=bbcbc15812bfdd4e4501972b565f3dd815f7df0b`、`entropyBase=5b0e96ca2489a6df411fd9bd87d782e1d67149e2`、`erpCommit=88f2921c40bf115e1212ea0d5f2f86da975d6740`（采集时 `git -C /Volumes/data2/app/nop-app-erp rev-parse HEAD` 实测）。JDK openjdk 26.0.1（Zulu 26.30+11-CRaC-CA）、Maven 3.9.12。
- pass harness-export wi26-r1-harness-export exit=0 payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910
  - worktree 根先 `mvn -q -pl nop-utils/nop-fsm test-compile dependency:build-classpath -Dmdep.outputFile=/tmp/wi23-cp.txt` exit 0；再 `java -cp "nop-utils/nop-fsm/target/test-classes:nop-utils/nop-fsm/target/classes:$(cat /tmp/wi23-cp.txt)" io.nop.fsm.ExportTraceCli --corpus /Volumes/data2/app/nop-app-erp/state-machines --xdef /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef --out-dir /Volumes/data2/app/nop-app-kms/_tmp/wi23/traces`：exit 0，同一摘要（models=107 traces=107 snapshots=424 steps=2364 loadFailures=0 outOfVocabularyCells=1，六类分布同上）。导出后 109 文件的 sha256 清单与 harness-test 产出逐行相同（`diff` 空）：JUnit 与 CLI 两条入口共享同一采集实现、写入同一组字节。`--out-dir` 仅写 `_tmp/wi23/traces/`，无其他写盘。
  - 确定性双跑：同 worktree HEAD 再 `ExportTraceCli ... --out-dir /Volumes/data2/app/nop-app-kms/_tmp/wi23/traces-run2` exit 0；`diff -r _tmp/wi23/traces _tmp/wi23/traces-run2` exit 0（0 行差异），两目录各 109 文件、各自 sha256 清单 `cmp` 一致；随后已删除 `_tmp/wi23/traces-run2/`（删除前核对绝对路径为 `/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces-run2`）。
- pass trace-contract wi26-r1-trace-contract exit=0 payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910
  - `WI23_TRACE_REQUIRED=1 node --test tools/tests/fsm-harness-trace-contract.test.mjs`：tests 7、pass 7、fail 0，exit 0（实断言、非 skip）。覆盖 manifest 封闭键/类型与绝对-相对路径约定、`sha256` 全量复算（load-snapshot + 107 trace 实字节）、`inputs` 全量复算（xdef + 107 语料）、`stepTraces`↔语料路径一一对应、load-snapshot 形状 + KMS `loadDiff` 真消费（verdict `proved`，denominator 107，summary total 107）、107 条 `validateTrace` + `stepDiff` 冒烟（逐条 verdict `proved`，summary total=该 trace steps 数）、六类 expectedKind 封闭分布与总分母自洽。
  - 独立复算（同一产物）：`loadDiff(...).verdict='proved'`，summary `{total:107, proved:107, violated:0, unprovable:0, skipped:0}`；107 条 `stepDiff` 逐条 `proved`。
- pass doc-checks wi26-r1-doc-checks exit=0 payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910
  - KMS 仓根 `npm run check:docs`（doc-references + doc-timeliness + garbled + checker 自测）exit 0。
- pass plan-status-check wi26-r1-plan-status-check exit=0 payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910
  - `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md`：`rawStatus=active`、`receipt integrity: PASS`、exit 0；`deliveryReady=false` 为预期（`independent closure acceptance required` / Closure 待独立审计，status 保持 active）。

**Phase 1 落仓与保护面（实跑记录）**

- 批准 marker 已在基线落盘（本执行者只读）：`_tmp/wi23/approval.marker` 六键封闭 `{schema, approvedBy, approvedAt, plan, branch, worktree}`、全部非空（`approvedBy=user`、`approvedAt=2026-12-28`）；`## Execution` 已有 `approved-by` 与 `Executor: exec-wi26`。
- worktree `/Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness`、分支 `wi23-fsm-runtime-harness`、基座 `5b0e96ca2489a6df411fd9bd87d782e1d67149e2`；一次本地 commit（提交时仅 `git add` 这 3 个文件，git hook Java lint 0 diagnostics）：`bbcbc15812bfdd4e4501972b565f3dd815f7df0b`。
- `git -C <worktree> diff --name-status 5b0e96ca2489a6df411fd9bd87d782e1d67149e2...HEAD` 恰 3 行且均为 `A`：`nop-utils/nop-fsm/src/test/java/io/nop/fsm/ExportTraceCli.java`、`FsmRuntimeTraceCollector.java`、`FsmRuntimeTraceHarness.java`；worktree `git status --short` 空（clean）。三个文件无 `UnsupportedOperationException` 占位。
- entropy master `/Users/abc/app/nop-entropy-wt/nop-entropy-master` HEAD 执行前后均为 `ba7f7075abc46444d593ca31c698c0528e6b5d71`（未变）；其 `status --porcelain` 由基线 9 行变为 43 行（第三方并行会话的 db-migration/loaddata 等改动，0 条 `nop-utils/nop-fsm` / `wi23` 路径）— 非本执行者写入，本执行者从未写 master。worktree list 显示本分支自 `<base>` 检出，master 仍在其原 branch。
- erp `/Volumes/data2/app/nop-app-erp`：基线 `git rev-parse HEAD` = `67780e7947168cef497721eff1b767ae99f9fc04`（plan 记录）；执行期间（07:52:43 +0800）第三方 parallel session 提交 `88f2921c40bf115e1212ea0d5f2f86da975d6740`（`feat(arch): extract 11 per-mutation processors for PROC-01 defects (processor-per-mutation WI1+WI2)`）。`git diff --name-only 67780e7947168cef497721eff1b767ae99f9fc04..HEAD -- state-machines` 为空、`git status --short -- state-machines` 为空、107 个 `*.fsm.xml` 未变；本执行者只读 erp（仅 `git` 查看与 harness 读文件）。manifest `erpCommit` 如实记录采集时实测 HEAD `88f2921c…`；本 plan 的「erpCommit 与 erp HEAD 一致」在采集时成立。契约测试对 `erpCommit` 的实现断言为「等于当前 erp HEAD，或为其祖先（并行推进下仍可复核 provenance）」；语料字节漂移另由 `inputs.models` 全量复算 fail-loud 拦截。
- KMS 保护面对照：执行前 `git status --short` 35 行 md5 `bc71185bec878579190f4dda1182b37d`；完成后 42 行 md5 `9f2c975d90d7503b844e7cd5a1b1861a`。新增 7 行中 4 行为本 WI 写集（见下），另 3 行为并行会话的 CPU-spin bug 修复面（`packages/kms-ingest/src/files.mjs`、`docs/bugs/05-relative-dataroot-mkdir-cpu-spin.md`、`packages/kms-ingest/tests/files.test.mjs`），未触碰；其余 35 行原样未动。`analyzed/` 无改动；三冻结夹具与既有基线脏文件未被本 WI 触碰（`git status` 对照）。`_tmp/wi23/traces/` 为 `.gitignore` 的 `_tmp/` 下 scratch（`git check-ignore` 命中），不入 KMS git payload。

**Deviations / 实测裁定（均已折入 owner doc 与 log）**

- 模块/包与落仓文件：按实测用 `nop-utils/nop-fsm` 模块、`io.nop.fsm` 包，3 个 test-scope 新文件（含同包 test-scope helper `FsmRuntimeTraceHarness.java`，plan 允许）；不是基线提案的 `nop-fsm/nop-fsm-core` / `nop.fsm.test`。owner doc §2 已用现在时校正。
- xdef 严格装载偏差：erp `_dump/.../state-machine.xdef`（4549 bytes）未声明 `transition/description`。以该 pinned xdef 走严格 `parseWithXDef` 会在恰 4 个文件报 `nop.err.xlang.xdsl.undefined-child-node`（`ct-contract`、`fin-voucher`、`inv-move`、`sal-approval`，路径 `<state>/<transition>/<description>`）。处置：不换 xdef、不改语料；harness 在解析前仅在内存删除 xdef 未声明且不进 `normalizedView`、不进运行语义的 `transition/description` 子节点，其余节点仍由真实 `parseWithXDef` 严格校验（entropy 现行 xdef 已声明该节点，无此问题）；107/107 装载成功、`loadFailures=[]`。
- 六类 closed set 外唯一格（动作错误）：`sal-approval.fsm.xml` 的 state `UNSUBMITTED` × event `submit` 在空绑定 `IEvalContext`（`() -> null`）下真实执行 `<invoke>` 动作抛 `nop.err.xlang.exec.call-func-fail`（`NopEvalException ... params={expr=__fn_1()} ... sal-approval.fsm.xml`）。这不是守卫异常也不是迁移/无事件，六类里没有对应 `expectedKind`；harness 不伪造类别，不把该格写入 `trace.steps`，计入 `outOfVocabularyCells=1`。格数对账：leaf state×event 等价类（含 no-match 探针事件）合计 2258 格，实际写出 2257 格 + 107 条每模型 unknown-state-value 探针 = 2364 步；契约测试显式断言「唯一 missing cell 为该格」且 `steps === cells − 1 + probes`。若 WI27 要把动作错误纳入判定，需另改 §5 六类封闭集。
- `guardEvalResult` 一律省略（未注入）；守卫统一空绑定；`expectedKind` 六类分布实数：transition 519 / ignored 0 / guard-error 3 / error:no-transition-for-event 1735 / error:undefined-state 0 / error:unknown-state-value 107。0 类结构原因（据 load-snapshot 实测）：107 个模型 `ignoreUnknownTransition` 全 `false`（→ ignored 0）；424 个声明 state 全为叶子（无 composite、无 `onDone`/`onError` 目标，edges 528 条全 `sibling`，无 dangling target；→ error:undefined-state 0）。
- manifest `mvnCommand` 记 canonical harness-test 命令（含默认 `-Dwi23.trace.out=.../traces`），因此同一 HEAD 下导出到 `traces-run2` 的 manifest 仍与 canonical 逐字节一致；export 的实际命令行见本文件 pass harness-export 行。
- `_tmp/wi23/traces/` 与 worktree 的提交由本 plan 产生；KMS 侧不 `git add/commit`（status 显示 plan/契约测试为 `??`；由 coordinator 做闭包审计/交付）。

**本 WI 的 KMS 写集（5 个文件）**

- `docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md`（基线已 untracked 的本 plan；本次勾选 + Verification + 上述记录）
- `docs/design/fsm-proof-toolchain.md`（§2 harness 设计现在时校正 + §5 load-snapshot/manifest 契约）
- `tools/tests/fsm-harness-trace-contract.test.mjs`（新增，7 tests）
- `tools/tests/fsm-runtime-real-truth.test.mjs`（仅 Phase 3 marker 适配：未批准用例显式传临时不存在 `--marker`；其余断言不变；`node --test` tests 10 pass 10 fail 0 exit 0）
- `docs/logs/2026/12-28.md`（顶部追加 WI26 条目；该文件同时含并行会话的 CPU-spin 条目，不属于本 WI）

## Closure

- dispatch audit #audit-wi26-2026-12-28-0730-m8-wi26-entropy-harness-plan-1-3d8b6e41 to audit-wi26
- accepted #audit-wi26-2026-12-28-0730-m8-wi26-entropy-harness-plan-1-3d8b6e41: independent cold-start closure audit PASS (audit-wi26 ≠ rev-wi26 ≠ exec-wi26) — 25/25 checkboxes, 5/5 verify keys re-run exit 0; payload re-snapshot matched base f3a51c99 over the six whole-file paths with no parallel dirty file swept; trace contract 7/7 (WI23_TRACE_REQUIRED=1), runtime-real-truth 10/10, check:docs clean; harness worktree clean at bbcbc158 (3 A test-scope files only, zero existing entropy changes, master ba7f7075 / erp 88f2921c state-machines clean); independent recompute: manifest sha256 108/108, inputs xdef+107 models match, 107/107 traces valid, loadDiff proved 107/107, stepDiff proved 107/107, 424 snapshots / 2364 steps, kinds 519/0/3/1735/0/107, single OOV cell sal-approval UNSUBMITTED×submit omitted and adjudicated; zero P0/P1, deviations adjudicated, WI27 unticked payload=026076b400d4900a9a95081a25d2bfdf645d2365f88d87528e10383c4f349910 ownership=whole-files

## Deferred But Adjudicated

### WI27 真值重判与 ①③ 状态迁移收口

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI27 是 roadmap 中独立依赖 WI26 的下一项，自有 plan；WI26 只负责真实 harness 落仓、采集与契约，不宣称 ①③ 已差分。
- Successor Required: `yes`（WI27 plan，deps WI26）

### 真实语料 六类覆盖缺项与 gate manifest 校验

- Classification: `watch-only residual`
- Why Not Blocking Closure: 六类 expectedKind 中真实不可达的类别按实数记录（不伪造）；`runtime-real-gate.mjs` 的 manifest 数组校验/键集扩展属 WI27「真值重判」范围（本 plan 明列 Non-Goal）。
- Successor Required: `yes`（WI27；reopening event = WI27 落地前运行 gate 默认路径）
