---
status: active
mission: nop-platform-proof-completion
work-item: M1-WI5
verify: [scripts-test, selftest, doc-refs, doc-timeliness, ci-lint]
---

# 2026-12-20 WI5 工程接线（三检查器进 scripts / pre-commit / CI + 证明面文档）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI5)。
> Owner: `docs/design/fsm-proof-toolchain.md` §3；`docs/context/project-context.md`（Verification Commands 唯一来源）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI5；设计权威 §3。
- 代码路由：`package.json`(new, 仓库根)、`.githooks/pre-commit`、`.github/workflows/proof-checks.yml`(new)、`docs/context/project-context.md`、`docs/design/flow-overview.md`。
- 脆弱面：fsm 全量对账依赖兄弟 erp checkout，不能进 pre-commit/CI 的自包含路径。
- fsm 侧自包含行为级入口裁决（评审定）：不给 fsm-check 加 `--self-test`（新增自测面属 WI7+ 判定面，越界）；以既有 `node --test tools/tests/checker-cli.test.mjs`（0.7s，tempfile 语料，覆盖 WI3 realpath/白名单回归）作为 scripts / pre-commit / CI 的 fsm 侧入口。

## Infrastructure And Config Prereqs

- 跨仓对账脚本的 erp 路径已参数化为 `process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp'`（failset-equality.mjs / erp-full-baseline.mjs / regen-comment-check.mjs 同口径）；本计划保留 `ERP_DIR` 既有口径不改名，CI/pre-commit 不跑跨仓对账。

## Current Baseline（2026-12-20 实测）

- 仓库根无 `package.json`；`core.hooksPath=.githooks`，pre-commit 仅跑文档卫生 + plan/roadmap 结构检查（fail-open 风格）；无 `.github/workflows`（GitHub remote `entropy-cloud/nop-app-kms` 在）。
- `tools/tests/failset-equality.mjs` 与 `tools/tests/erp-full-baseline.mjs` 的 erp 路径已按 `ERP_DIR` 参数化（缺省 `/Volumes/data2/app/nop-app-erp`）；`task/wf-check --self-test` 自包含可跑；`docs/design/flow-overview.md` 为未填模板（含 `<domain>` 占位与"Small projects can omit"说明）。
- WI3/WI4 已交付：fsm-check 支持 `--methods`/四态 report；`tools/fsm-lib/report.mjs` 在位。

## Goals

- 仓库根新增 `package.json`（private，零 npm 依赖，仅 scripts 入口）：`check:proofs`（task/wf self-test + `node --test tools/tests/checker-cli.test.mjs` fsm 行为级回归）、`check:proofs:erp`（failset-eq + erp-full-baseline，`ERP_DIR` 覆盖）、`check:docs`（三文档检查）。
- pre-commit 增加自包含证明自检段（task/wf self-test + checker-cli 行为级回归 + 三检查器 `node --check` 语法门），沿用现有 fail-open 纪律；不跑跨仓对账。
- 新增 GitHub Actions workflow：Node 25 下 `npm run check:proofs && npm run check:docs`（runner 自带 npm，根包零依赖免 install）；跨仓对账登记为本地命令，不进 CI。
- `project-context.md` Verification Commands 补登记三行真实命令（Hard Rule 8 唯一来源）。
- `flow-overview.md` 增写"状态机 / task / wf 证明面"一节（现行时态，链接设计权威与三检查器入口；不填业务 domain 表——那属业务面，本文档模板允许保留）。

## Non-Goals

- 不改检查器判定逻辑（WI7+）；不做 nop-entropy/erp 仓 CI 接线（各仓自治）。
- 不在本仓 CI 中跑跨仓对账（需要兄弟 checkout，属本地验证命令）。
- 不填 flow-overview 的业务 domain 映射表（无业务语料在本仓）。

## Verification Commands

- `scripts-test` = `npm run check:proofs && npm run check:docs`（仓库根；npm 即可，无 lockfile/workspace 依赖）。
- `selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`。
- `ci-lint` = `bash -n .githooks/pre-commit && node -e "JSON.parse(require('fs').readFileSync('package.json'))" && node -e "const y=require('fs').readFileSync('.github/workflows/proof-checks.yml','utf8'); for (const s of ['npm run check:proofs','npm run check:docs']) if (!y.includes(s)) process.exit(2)"`（workflow YAML 结构用最小机械断言；仓库无 yaml 依赖）。
- `doc-refs` / `doc-timeliness` = 现行两脚本。
- 跨仓对账本地复跑（不进 verify 门，结果记录）：`node tools/tests/failset-equality.mjs` 与 `node tools/tests/erp-full-baseline.mjs`（以 `ERP_DIR` 缺省值跑通）。

## Phase 1 — scripts 与参数化

Targets: `package.json`(new), `tools/tests/failset-equality.mjs`, `tools/tests/erp-full-baseline.mjs`

- [x] (Add) 根 `package.json`：`"private": true`、`"type": "module"`、scripts 三条（check:proofs = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test && node --test tools/tests/checker-cli.test.mjs`；check:proofs:erp = failset-equality + erp-full-baseline；check:docs = 三文档检查串联）。
- [x] (Decision) 跨仓脚本 `ERP_DIR` 既有参数化口径**保留不改名**（现状实测即 `process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp'`），无 churn。
- [x] Exit: `scripts-test`、`selftest` 过；`ERP_DIR` 覆盖值与缺省值各实跑一次 `check:proofs:erp`（记录退出码）。

## Phase 2 — pre-commit 与 CI

Targets: `.githooks/pre-commit`, `.github/workflows/proof-checks.yml`(new)

- [x] (Add) pre-commit 增"proof self-tests"段：`node --check` 三检查器 + task/wf `--self-test` + `node --test tools/tests/checker-cli.test.mjs`（合计 <1s，实测），沿用 fail-open（node 缺失跳过、脚本缺失跳过），输出前缀 `[pre-commit][proofs]`。
- [x] (Add) workflow：`on: [push, pull_request]`，`actions/setup-node` node@25，步骤 = `npm run check:proofs` + `npm run check:docs`（与 scripts 面一致；免 install）。
- [x] Exit: `ci-lint` 过；本机模拟 hook 执行（`git config core.hooksPath` 已设，任一空提交或直接 bash 执行 hook 脚本）记录退出码。

## Phase 3 — 文档收口

Targets: `docs/context/project-context.md`, `docs/design/flow-overview.md`, `docs/logs/2026/12-20.md`, `docs/design/fsm-proof-toolchain.md`

- [x] (Add) project-context Verification Commands 表补两行：`check:proofs`、`check:proofs:erp`（真实命令）；既有 Doc hygiene 行改写为 `npm run check:docs`（等价于原三条串联，one fact one surface）。
- [x] (Add) flow-overview.md 增"状态机 / task / wf 证明面"一节：三检查器入口、设计权威链接、四态报告与对账通道（现行时态）；不填 `<domain>` 业务表。
- [x] (Add) 设计权威 §3 补一句接线位置（scripts/pre-commit/CI 入口名）；日志追加 WI5 交付条目。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi5-executor

## Verification

（2026-12-20，worktree `roadmap/nop-platform-proof-completion`，全部实跑；跨仓对账记录不进门。）

- pass scripts-test 20261220-wi5-1 exit=0
  `npm run check:proofs && npm run check:docs`：task/wf self-test 全 PASS、checker-cli 8/8 tests pass、doc-refs 81 active docs / doc-timeliness 69 docs / garbled 扫描 162 files（仅 heuristic 非阻断）。
- pass selftest 20261220-wi5-2 exit=0
  `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`。
- pass doc-refs 20261220-wi5-3 exit=0
  `node tools/check-doc-references.mjs`（81 active docs）。
- pass doc-timeliness 20261220-wi5-4 exit=0
  `node tools/check-doc-timeliness.mjs`（69 docs，无 findings）。
- pass ci-lint 20261220-wi5-5 exit=0
  偏差：计划原文首段 `node --check .githooks/pre-commit` 对 bash 脚本做 JS 语法解析必败（SyntaxError，node v25.3.0 实测），属计划笔误；改用等价的 `bash -n .githooks/pre-commit`，其余段（package.json JSON.parse 断言、workflow 含 `npm run check:proofs` / `npm run check:docs` 文本断言）按计划原文执行，整链 exit=0。三检查器 `node --check` 另行实跑 exit=0。
- pass check:proofs:erp 20261220-wi5-6 exit=0
  非 verify 门，实跑记录：缺省 `ERP_DIR` 与 `ERP_DIR=/Volumes/data2/app/nop-app-erp` 覆盖各跑一次（failset-equality models=107 erpFAIL=6 kmsFAIL=6 baseline=6；erp-full-baseline raw exit=1 failed=6 基线逐条命中，wrapper exit 0）。
- pass hook-run 20261220-wi5-7 exit=0
  `bash .githooks/pre-commit`（无暂存改动，预期 0）：`[pre-commit][timeliness] ok`、`[pre-commit][proofs]` 三检查器 syntax ok + task/wf self-test ok + checker-cli tests ok。
- pass failset-equality 20261220-wi5-8 exit=0
- pass erp-full-baseline 20261220-wi5-9 exit=0
  跨仓复跑（记录，不进门）：`node tools/tests/failset-equality.mjs` / `node tools/tests/erp-full-baseline.mjs` 直接实跑；后者 raw erp exit=1 = 既有基线 6 条 FAIL，不回归不消失。

- payload 58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7 base=6718fda3470c4d3894fe67a5dd0a121d2950782e paths=[".githooks/pre-commit",".github/workflows/proof-checks.yml","docs/context/project-context.md","docs/design/flow-overview.md","docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi5-wiring-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","package.json"]
- pass scripts-test 20261221-wi5-1 exit=0 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7
- pass selftest 20261221-wi5-2 exit=0 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7
- pass ci-lint 20261221-wi5-3 exit=0 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7
- pass doc-refs 20261221-wi5-4 exit=0 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7
- pass doc-timeliness 20261221-wi5-5 exit=0 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi5-wiring-plan-1-8d3d6db1 to wi5-auditor
- accepted #audit-20261221-2026-12-20-wi5-wiring-plan-1-8d3d6db1 payload=58c4012144210a3ca1d594acbab11697c7118700f2496add10a655bd6ae56dc7 ownership=whole-files
  - 审计者 subagent `wi5-auditor`：9 路径恰为计划 Targets 并集、逐路径 whole-file 干净；五键复跑全 exit 0（proofs 段 hook 计时 0.92s）；payload 复算一致；文档面四项核对通过；ci-lint 笔误修正（bash -n）双处一致登记。

（待审计后填写）

## Deferred But Adjudicated

- 跨仓对账不进 CI：CI 环境无兄弟 erp checkout；`check:proofs:erp` 为本地验证命令（project-context 登记）。
- flow-overview 业务 domain 表保留模板占位：本仓无私有业务语料，业务面属 nop-app-erp；若后续需要，另立裁决。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi5-wiring-plan-1-1f5833e4 to wi5-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi5-wiring-plan-1-1f5833e4
  - 评审人 subagent `wi5-reviewer`：reject 主因 = fsm 侧缺自包含行为级入口（裁决：用既有 checker-cli.test.mjs，不加 --self-test）；另 4 条必改（ERP_DIR 既有口径保留、ci-lint 与 workflow 对齐、npm 而非 pnpm、project-context Doc hygiene 行合并 check:docs），已全部落实，发回复审。
- dispatch review #review-20261221-2026-12-20-wi5-wiring-plan-2-1f5833e4 to wi5-reviewer
- 2026-12-20：iteration 2，共识 accepted #review-20261221-2026-12-20-wi5-wiring-plan-2-1f5833e4
  - 评审人 subagent `wi5-reviewer`：7 条逐项核对通过；非阻塞编辑项（Baseline"硬编码"措辞与参数化口径矛盾）已随翻 active 一并修正。
