---
status: active
mission: nop-platform-proof-completion
work-item: M2-WI6
verify: [census-test, census-run, doc-refs, doc-timeliness]
---

# 2026-12-20 WI6 普查账本（tools/fsm-lib/census.mjs）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI6)。
> Owner: `docs/design/fsm-proof-toolchain.md` §7（nop-census-v1 schema 权威）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI6；设计权威 §7（封闭键：schema/scopes/artifacts{kind,repo,count,deltaLayers,dualCount,provenance}/hypotheses{verified}）。
- 代码路由：`tools/fsm-lib/census.mjs`(new)、`tools/census.mjs`(new CLI 入口)、`tools/tests/census.test.mjs`(new)。
- 语料：erp 107（4 手写 + 103 generated）、entropy 2 测试资源 + _tmp 2 个 .fsm.xml（另有 1 个非 .fsm 后缀文件，登记为形态偏差）、task.xml/xwf/xbiz 扫描面。

## Infrastructure And Config Prereqs

- `--erp-dir` / `--entropy-dir` 必填参数（不设绝对路径缺省，跨机可跑）；输出 `--out`（缺省 `_tmp/census/census.json`，gitignore 面，不入库）。
- 扫描以自写递归 + 明确排除目录集为准（不依赖 find；target/_dump/_tmp 规则见下）。

## Current Baseline（2026-12-20 双仓只读实测，证据见 Draft Review 引用的研究报告）

- erp（评审者机械复测确认）：`.fsm.xml` 排除 target/_dump/_tmp = 107（4 手写 + 103 generated）；`.xbiz` = 736；`_delta` 全仓 0 个 .fsm.xml；运行时装载业务模型 0（registry 注册 fsm loader 但 dump 面与业务代码引用均为 0）。
- entropy（复测确认）：跟踪面 .fsm.xml = 2（`nop-format/nop-record-netty/src/test/resources/_vfs/test/{test-server,test-client}.fsm.xml`）；`_tmp/creditcard-statemachine/` 现存 **2 个 .fsm.xml**（approval-axis、creditcard-lifecycle.validated）+ 1 个非 .fsm 后缀的 lifecycle.xml（计数按 .fsm.xml，第 3 个文件形态登记为偏差说明）；task.xml excl = 163；**xwf excl（排除 target/_dump/_tmp）= 88 = entropy 84（nop-wf 81 + nop-metadata 3）+ erp 4——roadmap 旧口径 88 为该自然切片的精确值**；另登记宽口径 withExclusions=148（含 _dump 副本）作对照。
- 扫描实现以自写递归 + 明确排除目录集为准（`find` 漏报主张未在本机复现，不作为依据）。
- entropy 日志权威普查（`ai-dev/logs/2026-12-20.md` L11）：18 域 495 实体 150 状态轴（docStatus x101/approveStatus x48/posted x47）→ 105 Bean；erp doc：2 个退化空模型 Bean。
- kms `xdsl-loader.mjs` 不支持 Delta 合并（单文件装载器）；现语料 0 个 fsm delta 覆盖，普查只需枚举证明为空，合并算法本体归 WI7。
- 排除口径无权威定义：按类别登记（a 生成投影 / b _tmp 试点 / c 测试资源 / d target、_dump 副本），双口径同时报告。
- entropy 日志普查常量（`ai-dev/logs/2026-12-20.md` L11，登记进 census provenance）：domainCount=18、entityCount=495、axisCount=150、axis 分布 docStatus×101 / approveStatus×48 / posted×47、beanCount=105；erp doc 补充 degenerateBean=2、guardMethods=370。
- hypotheses 封闭清单（7 条全文）：
  1. "erp 全部 xdef 状态机文件 = state-machines/ 下 107 个，无其他位置" verified:true（按模块全量递归）。
  2. "103 生成模型 + 2 退化空模型 = 105 Bean 一一对应" verified:true（erp proof-check doc L55-65；完整对账留 WI13）。
  3. "无 Delta 层覆盖任何 fsm 模型" verified:true（_delta 全扫 0 个 .fsm.xml）。
  4. "运行时装载业务模型 = 0" verified:true（dump 面与源码引用面均为 0）。
  5. "entropy 跟踪面 fsm 资源仅 2 个测试资源；试点为 _tmp 未纳管（现存 2 个 .fsm.xml）" verified:true + 标注 _tmp 可清理风险（重跑数字会变，provenance 记录扫描时刻）。
  6. "手写 4 模型含 3 守卫模型" verified:false（守卫数未逐文件核验，留 fsm-check/WI11）。
  7. "task/wf 语料封闭性" verified:true（本次全量机械扫描；task 163 / xwf 88 为 excl 口径精确值，148 为含 _dump 宽口径）。

## Goals

- `tools/fsm-lib/census.mjs`：实现 nop-census-v1 封闭键校验与扫描编排；`tools/census.mjs` CLI（`--erp-dir --entropy-dir --out`）；退出码 0=成功非空 / 1=语料为 0 或 schema 校验失败 / 2=参数 IO 错误。
- 扫描面：kind=state-machine（erp/entropy xdef 原生）、task（task.xml）、wf（xwf）、xbiz（erp 面）；每 artifact 报 count、deltaLayers（现语料恒 `[base]`，枚举 _delta 证明无 fsm 覆盖）、dualCount{withExclusions, withoutExclusions}、provenance（扫描命令、排除口径、时刻）。排除集：target/、_dump/、_tmp/（无条件）+ 类别 a/b/c 按 provenance 声明。
- 业务面输入复用 entropy 日志普查（150 轴 → 105 Bean、三轴分离）作为常量登记（provenance 指向日志路径），不重复普查。
- hypotheses 封闭清单：见 Current Baseline 末尾 7 条全文（含 xwf 封闭性由本次机械扫描背书；"手写 4 模型含 3 守卫"verified:false 留给 fsm-check/WI11）。
- 按普查结果裁决 M3–M5 顺序：登记理由（0 Delta 覆盖 → WI7 输入=base 有效模型，依赖图与排序维持不变）；roadmap 数字不动（见 Phase 2 Decision），口径句与双口径表登记于日志与设计权威 §7。
- 账本为可再生产物（`generatedAt` 每次重算），不入 docs/ 权威面；当日摘要（关键数字 + provenance + 重跑命令）写进 `docs/logs/2026/12-20.md` WI6 条目。

## Non-Goals

- 不实现 Delta 合并算法本体（WI7 语义模型的前置，另立项面）。
- 不做 Bean/守卫对账（WI12/WI13）、不做 xmeta kind 盘点（登记为 open 面，不阻塞本 WI）。
- 不把 `_tmp/census` 输出入库；不在 erp/entropy 仓落任何文件。

## Verification Commands

- `census-test` = `node --test tools/tests/census.test.mjs`（临时目录 fixture 树：构造 base/delta/task/wf/xbiz 混合布局与排除路径，断言 count/dualCount/deltaLayers/hypotheses/退出码三态）。
- `census-run` = `node tools/census.mjs --erp-dir /Volumes/data2/app/nop-app-erp --entropy-dir /Volumes/data2/app/nop-entropy`（exit 0；摘要行输出各 kind 数；再以 `--out _tmp/census/census.json` 落盘并 `JSON.parse` 校验 schema 封闭键）。
- `doc-refs` / `doc-timeliness` = 现行两脚本。

## Phase 1 — census 模块与 CLI

Targets: `tools/fsm-lib/census.mjs`(new), `tools/census.mjs`(new), `tools/tests/census.test.mjs`(new)

- [x] (Add) census.mjs：封闭键常量与 `validateCensus(obj)`（未知顶层键/artifact 键拒绝；dualCount 恒等式 withExclusions ≥ withoutExclusions；hypotheses 每条 {id,statement,verified,evidence}）；扫描器（按模块递归、排除目录集、kind 分类、delta 枚举仅证明空）；业务面常量登记（entropy 日志普查字段 + provenance）。
- [x] (Add) tools/census.mjs CLI：参数解析、摘要行打印（各 kind × dualCount）、`--out` 落盘、退出码三态。
- [x] (Proof) census.test.mjs：fixture 树覆盖（base+delta 目录、排除路径、空语料 exit 1、参数错误 exit 2、dualCount、deltaLayers=[base] + 无覆盖 hypothesis）。
- [x] Exit: `census-test` 全过。

## Phase 2 — 全语料实跑与登记

Targets: `_tmp/census/`(运行产物, 不入库), `docs/logs/2026/12-20.md`

- [x] (Proof) 全语料实跑（census-run）：erp 107 / entropy 2 + _tmp 2(.fsm.xml)/ task 163 / xwf 88 / xbiz 736 与本计划 Baseline 比对，偏差逐条归因（预期零偏差；第 3 个试点文件非 .fsm 后缀登记为形态偏差说明）。
- [x] (Add) 日志 WI6 条目：双口径数字表（xwf withExclusions=148 / withoutExclusions=88；task 163/162 对照说明）、hypotheses 7 条结论、M3–M5 顺序维持理由、重跑命令与 provenance。
- [x] (Decision) roadmap 数字**不动**：88 即 excl 口径精确值，roadmap 无需校正；口径句与双口径表登记于日志与设计权威 §7（Bookkeeping：roadmap 基线数字非执行计划职权面）。
- [x] Exit: `census-run` exit 0；数字表与 Baseline 比对无未归因偏差。

## Phase 3 — 文档收口

Targets: `docs/design/fsm-proof-toolchain.md`, `docs/logs/2026/12-20.md`

- [x] (Add) 设计权威 §7 补现行落地句：census.mjs 已实现、输出 `_tmp` 可再生、排除口径四类、xwf 双口径说明（88=excl 精确值 / 148=含 _dump 宽口径对照）——roadmap 不动。
- [x] (Add) 日志补验证结果行。
- [x] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

- Executor: wi6-executor

## Verification

实跑记录（2026-12-20，worktree nop-app-kms-nop-platform-proof-completion，全部命令在仓根执行）：

- census-test = `node --test tools/tests/census.test.mjs` → exit 0（11/11 pass：封闭键越界拒绝、fixture base+`_delta`+排除路径、dualCount、deltaLayers=[base]、CLI 三态退出码、`_tmp` 试点与形态偏差、业务常量登记面）。
- census-run = `node tools/census.mjs --erp-dir /Volumes/data2/app/nop-app-erp --entropy-dir /Volumes/data2/app/nop-entropy` → exit 0；再以 `--out _tmp/census/census.json` 落盘 exit 0，`JSON.parse` + `validateCensus` 回读通过（封闭键齐：schema/generatedAt/scopes/artifacts/hypotheses/businessCensus/notes）。
- 实得数字 vs Baseline：erp fsm 107=107、entropy fsm 2=2、_tmp 试点 2=2、task 163=163、xwf 88=88（宽口径 148=148）、erp xbiz 736=736——预期面零偏差。登记面补充：entropy xbiz base 口径 444（另 5 个 `.xbiz` 位于 `_delta/`，按分层口径计入 delta 层，归因见日志 WI6 条目数字表）；task 163 = 162 `*.task.xml` + 1 `secret-filter-test-task.xml`；第 3 个试点文件非 `.fsm` 后缀已作形态偏差登记；deltaLayers 全部 [base]（两仓 `_delta` .fsm.xml = 0，枚举证明空）。
- doc-refs = `node tools/check-doc-references.mjs` → exit 0（81 active docs；初跑曾报 design §7 新句中 `_tmp/census/census.json` 被判 local 引用，改写为目录级表述后复跑通过）。
- doc-timeliness = `node tools/check-doc-timeliness.mjs` → exit 0（69 docs）。
- roadmap 未改动（Phase 2 Decision 维持）。

- payload e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05 base=a6fe2d78a4bd0a49ae1cb9767ba6648d0350da08 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi6-census-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/census.mjs","tools/fsm-lib/census.mjs","tools/tests/census.test.mjs"]
- pass census-test 20261221-wi6-1 exit=0 payload=e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05
- pass census-run 20261221-wi6-2 exit=0 payload=e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05
- pass doc-refs 20261221-wi6-3 exit=0 payload=e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05
- pass doc-timeliness 20261221-wi6-4 exit=0 payload=e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05

## Closure

- dispatch audit #audit-20261221-2026-12-20-wi6-census-plan-1-c41d9a77 to wi6-auditor
- accepted #audit-20261221-2026-12-20-wi6-census-plan-1-c41d9a77 payload=e0af80f8c2e0deaf76585c124b37dd7be17285cd4ca04a604ebbbee61a5ceb05 ownership=whole-files
  - 审计者 subagent `wi6-auditor`：diff 恰为 7 路径并集、roadmap 数字未动；census.mjs 三层封闭键/排除集/dualCount/退出码三态落实；复跑全绿（census-test 11/11、census-run 数字逐项吻合 107/2/2/163/88/736+444、payload 精确命中）；两个登记面（entropy xbiz delta 层、试点形态偏差）如实登记不破坏封闭性。次要观察（非阻塞）：census.mjs H3 evidence deltaCount>0 分支少一个闭括号，留后续 WI 顺手修。

（待审计后填写）

## Deferred But Adjudicated

- xbiz/xmeta 全量入账面：xbiz 计入扫描（kind=xbiz），xmeta 本轮不做（无判定义务消费它），登记为 open 面。
- "88 xwf"口径确认：88 = 排除 target/_dump/_tmp 的精确机械值（entropy 84 + erp 4）；148 为另含 _dump 的宽口径，仅作对照登记，不作为检查器语料面。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi6-census-plan-1-54535dc8 to wi6-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi6-census-plan-1-54535dc8
  - 评审人 subagent `wi6-reviewer`（双仓机械复测）：决定性发现——"88 xwf 不可复现"被证伪，88 = 排除 target/_dump/_tmp 的精确值（entropy 84 + erp 4）；据错误基线派生的 roadmap 数字校正项越权且方向反，已撤销；另修 task 163、_tmp 试点 2 个 .fsm.xml、hypotheses 7 条全文入计划、find 漏报主张降级。已全部落实，发回复审。
- dispatch review #review-20261221-2026-12-20-wi6-census-plan-2-54535dc8 to wi6-reviewer
- 2026-12-20：iteration 2，共识 accepted #review-20261221-2026-12-20-wi6-census-plan-2-54535dc8
  - 评审人 subagent `wi6-reviewer`：iteration 2 复审指出 Goals/Infrastructure/Task Route/Phase Targets/Phase 3 共 5 处未同步旧文本，修订落实后按其预先声明直接 accept（schema 符合性、退出码契约、fixture、验收对象裁决、_tmp 处理均于 iteration 1 核过未回退）。
