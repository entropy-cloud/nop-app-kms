---
status: active
mission: nop-platform-proof-completion
work-item: M1-WI3
verify: [selftest, cli-test, doc-refs, doc-timeliness]
---

# 2026-12-20 WI3 Checker Baseline（task/wf/fsm 检查器补全）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI3)。
> Owner: `docs/design/fsm-proof-toolchain.md` §3。
> Skill: none。

## Current Baseline（2026-12-20 实测，worktree `roadmap/nop-platform-proof-completion` @ 0ca1edb）

- `node --check tools/task-check.mjs tools/wf-check.mjs` 均通过；两文件 `--self-test` 全绿——roadmap 所述"括号修复"与"W1 步骤重名收集期记录"两项已在位（`collectSteps` 以 `dup` 计数在收集期记录重名，`selftest-broken` 注入重复步骤即被抓出）。本计划只保留回归，不再改动该逻辑。
- `tools/fsm-check.mjs:156` 主入口判定为模板串比较 `import.meta.url === \`file://${process.argv[1]}\``；`tools/xdsl-loader.mjs:266` 同款；`task/wf/xml-loose` 用 `pathToFileURL` 但未经 realpath。经符号链接仓库根调用时存在零输出、退出码 0 的风险面（roadmap 记录的故障形态），需统一为 realpath 后比较并加回归测试。
- 方法白名单 `WHITELIST_METHODS` 硬编码在 `tools/fsm-check.mjs:31`，无法按调用方配置；非白名单方法一律 FAIL，未配置时没有 warn 通道。

## Goals

- 主入口判定统一为 realpath 后比较（`fsm-check.mjs` / `xdsl-loader.mjs` / `xml-loose.mjs` / `task-check.mjs` / `wf-check.mjs` 五文件一致），经符号链接路径或相对路径调用时 CLI 行为不变。
- 方法白名单外置为调用方配置：`verifyModel(data, name, opts)` 接受 `methodWhitelist`；CLI 新增 `--methods <file>`（一行一个方法名的文本文件）；未配置时非白名单方法降为 WARN（打印、不计失败、不影响退出码），配置后恢复 FAIL。
- 保持既有 PASS/FAIL 文本口径与退出码契约（0 全过 / 1 FAIL / 2 用法错误）不变；四态报告属 WI4，不在本计划。

## Non-Goals

- 不改四态判定报告、不变换输出 schema（WI4）。
- 不新增检查器不变式（WI14）。
- 不动 `graph-proofs.mjs` / `xlang-expr-parser.mjs` 判定逻辑。

## Verification Commands

- `selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`（在仓库根执行，退出码 0）。
- `cli-test` = `node --test tools/tests/checker-cli.test.mjs`（新增：主入口 realpath 回归 + 白名单外置回归）。
- `doc-refs` = `node tools/check-doc-references.mjs`。
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`。

## Phase 1 — 主入口 realpath 统一

Targets: `tools/fsm-check.mjs`, `tools/xdsl-loader.mjs`, `tools/xml-loose.mjs`, `tools/task-check.mjs`, `tools/wf-check.mjs`, `tools/tests/checker-cli.test.mjs`(new)

- [x] 五文件主入口判定统一为：`process.argv[1]` 经 `fs.realpathSync` 后 `pathToFileURL(...).href` 与 `import.meta.url` 比较（argv[1] 缺省时视为非主入口）；删除 `file://${process.argv[1]}` 模板串写法。
- [x] 新增 `tools/tests/checker-cli.test.mjs`：① 在临时目录建指向仓库 `tools/fsm-check.mjs` 的符号链接路径，经该路径以相对 cwd 方式调用，断言输出含 `总计失败项` 且退出码非"静默 0"；② 直接调用与符号链接调用输出一致。测试结束清理临时文件。
- [x] Exit: `cli-test` 通过；`selftest` 通过。

## Phase 2 — 白名单外置与未配置降 warn

Targets: `tools/fsm-check.mjs`, `tools/tests/checker-cli.test.mjs`

- [x] `verifyModel(data, modelName, opts = {})` 接受 `opts.methodWhitelist?: Set<string> | string[]`；缺省 = 未配置模式。未配置时非白名单方法 finding 标记 `WARN`（独立收集，打印 `WARN  <where>: 非白名单方法...`，不进入失败计数与退出码）；配置时保持 `FAIL` 口径。
- [x] CLI 新增 `--methods <file>`：文本文件一行一个方法名，空行与 `#` 注释忽略；文件缺失/不可读按用法错误退出 2。CLI 输出在模型块尾增加 warn 汇总行（`warns=N`），退出码不受 warn 影响。
- [x] 回归测试：① `--methods` 配置后非白名单方法计 FAIL；② 未配置时同模型为 WARN 且退出码 0；③ 绿模型不受影响。`selftest`（task/wf）不回归。
- [x] Exit: `cli-test`、`selftest` 通过；对 nop-app-erp 生成模型抽 2 个以未配置模式运行，输出含 WARN 且退出码符合口径（结果记入 plan Verification）。抽样命令样例：`node tools/fsm-check.mjs /Volumes/data2/app/nop-app-erp/app-erp-all/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpFinNotesPayableStateMachine.fsm.xml /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（未配置 `--methods`，期望非白名单方法为 WARN 行且含 `warns=N` 汇总，WARN 不影响退出码）。

## Phase 3 — 文档收口

Targets: `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-20.md`

- [x] 设计权威 §3 增补一句现行口径：主入口判定统一 realpath；方法白名单为调用方配置（`--methods`），未配置降 WARN——作为 WI4 之前的行为基线。
- [x] `docs/logs/2026/12-20.md` 追加本 WI 交付条目（含验证命令结果）。
- [x] Exit: `doc-refs`、`doc-timeliness` 通过。

## Execution

- Executor: wi3-executor

## Verification

执行日期 2026-12-20，worktree `roadmap/nop-platform-proof-completion`，全部命令实跑于仓库根：

- `selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test` — exit 0（task: selftest-green / selftest-broken / selftest-nostep 全 PASS；wf: selftest-green / selftest-broken 全 PASS）。
- `cli-test` = `node --test tools/tests/checker-cli.test.mjs` — exit 0，5 用例全过（symlink 调用输出与直连一致、`--methods` FAIL 模式 exit 1、未配置 WARN 模式 exit 0 含 `warns=N`、绿模型不受影响、`--methods` 缺文件 exit 2）。
- `doc-refs` = `node tools/check-doc-references.mjs` — exit 0（81 active docs；无需补 governance-feed-state.json）。
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs` — exit 0（69 docs）。
- erp 抽样（未配置 `--methods`）：计划指定的两个 generated 模型实跑结果——ErpFinNotesPayable 全 PASS；ErpAstMaintenance P4 无困局 FAIL（trapped: COMPLETED/IN_PROGRESS/POSTED），exit 1（既有结构判定，与本计划改动无关）。两模型不含任何 when/invoke 表达式，无 WARN 行可观察，故另抽手写模型 `state-machines/sal-approval.fsm.xml` 验证 WARN 通道：输出 `WARN  UNSUBMITTED#submit_SUBMITTED.invoke: 非白名单方法 .submit()` + `warns=1`、`总计失败项: 0`、exit 0（WARN 不影响退出码）。偏差详见 `docs/logs/2026/12-20.md` WI3 条目。

- payload 9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b base=58a9fba8a593f7a853879093305a09f926e86f33 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi3-checker-baseline-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/fsm-check.mjs","tools/task-check.mjs","tools/tests/checker-cli.test.mjs","tools/wf-check.mjs","tools/xdsl-loader.mjs","tools/xml-loose.mjs"]
- pass selftest 20261220-wi3-1 exit=0 payload=9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b
- pass cli-test 20261220-wi3-2 exit=0 payload=9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b
- pass doc-refs 20261220-wi3-3 exit=0 payload=9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b
- pass doc-timeliness 20261220-wi3-4 exit=0 payload=9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b

## Closure

- dispatch audit #audit-20261220-2026-12-20-wi3-checker-baseline-plan-1-a9d8e5d7 to wi3-auditor
- accepted #audit-20261220-2026-12-20-wi3-checker-baseline-plan-1-a9d8e5d7 payload=9be699c98e20d3b1456f8a09960a3e92c3b88d1894db0c1a8cb61a0184ef7c7b ownership=whole-files
  - 审计者 subagent `wi3-auditor`（独立于评审者与执行者）：复跑四 verify 键全 exit 0；payload 快照与计划 Verification 一致（base=58a9fba8）；10 路径 whole-file ownership 逐路径核对干净；erp 抽样偏差为语料偏差非实现缺陷，已如实记录；改动恰为计划 Targets 并集，未越界。

（待审计后填写）

## Draft Review Record

- dispatch review #review-20261220-2026-12-20-wi3-checker-baseline-plan-1-691c8235 to wi3-reviewer
- 2026-12-20：iteration 1，共识 accepted #review-20261220-2026-12-20-wi3-checker-baseline-plan-1-691c8235
  - 评审人 subagent `wi3-reviewer`（独立冷启动会话）结论 accepted，附 4 条非阻塞建议（status 预置、补 Draft Review Record / Deferred 段、Phase 2 抽样命令样例、Baseline 笔误），已由协调者全部落实；关键复核：task/wf 语法与重名收集已在位（`--self-test` 全绿）、symlink 零输出故障形态复现属实。

## Deferred But Adjudicated

- （无——本计划无延期裁决项。）
