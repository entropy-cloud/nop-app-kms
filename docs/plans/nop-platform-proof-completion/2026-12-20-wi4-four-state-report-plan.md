---
status: active
mission: nop-platform-proof-completion
work-item: M1-WI4
verify: [report-test, cli-test, selftest, failset-eq, doc-refs, doc-timeliness, erp-self-test, erp-full-baseline, erp-sync-check]
---

# 2026-12-20 WI4 判定报告四态化（check-report-v1）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI4)。
> Owner: `docs/design/fsm-proof-toolchain.md` §8（schema 权威）与 §6（分层）。
> Skill: none。

## Task Route

- 需求/权威：`docs/design/fsm-proof-toolchain.md` §6/§8（判定报告 schema v2 权威）；roadmap WI4。
- 代码路由：kms `tools/fsm-lib/`（新）、`tools/graph-proofs.mjs`、`tools/fsm-check.mjs`、`tools/tests/`；erp `tools/check-state-machine-proofs.mjs`、`tools/extract-state-machines.mjs`、`tools/vendor/proof-kernel/`（新）、`state-machines/generated/`（再生）。
- 脆弱面：erp 单体 `XDEF_TEXT` 为未导出模块常量；两侧白名单漂移点（erp 含 `submit`）。

## Infrastructure And Config Prereqs

- erp 仓路径：`/Volumes/data2/app/nop-app-erp`（本计划对其改动按 Phase 3 Targets，跨仓治理见下文声明）。
- `KMS_TOOLS_DIR`：erp 侧 `check-proof-kernel-sync` 的 kms checkout 覆盖变量，默认 `../nop-app-kms`；执行/验收时设为 `/Volumes/data2/app/worktrees/nop-app-kms-nop-platform-proof-completion`。
- 对账临时目录：xdef 物化到 `mktemp -d` 产物，不入任何仓。

## Current Baseline（2026-12-20 双仓实测，见 Draft Review 引用的研究报告）

- kms worktree（WI3 后）：`verifyModel` 返回 `{findings[], warns[], structural:{checks[],failed,passed}, stats}`，finding 为纯文本；P 组经 `graph-proofs.mjs` 只报违例（finding 空数组=隐式 PASS），无显式四态判定；无 `tools/fsm-lib/`。
- erp 侧单体 `tools/check-state-machine-proofs.mjs`（1189 行）内嵌同源内核四段（xlang 解析器 L20–307、xml-loose L309–664、xdef 装载 L666–908、fsm 核心 L909–1104），已发生实质漂移：kms 版多 `return` 语句支持；白名单分叉（erp 含 `submit`，kms 不含）。全量实测 models=107 failed=6（3×P4 + 3×P5），exit 1；`sal-approval` erp 侧 PASS。
- 生成模型 103 个（+4 手写）；72/103 含 `final="true"`，31/103 无任何 final（由"无出边"推断，extractor `tools/extract-state-machines.mjs` L163/L176/L208）。`final="inferred"` 属性形态不可行（xdef `!boolean` 强制）；`finalProvenance` 属性会被 loader warn 污染；**XML 注释形态零成本可行**（xml-loose 保留注释、装载忽略）。
- 两侧均无独立 state-machine.xdef 文件（erp 内嵌 `XDEF_TEXT`）；可用其物化 /tmp 供对账。两侧 FAIL 集在未传白名单时已一致（同 6 条）；唯一语义分叉是 `submit` 白名单。
- erp 全量命令 `npm run check:state-machine-proofs` 未登记进 erp `docs/context/project-context.md` 验证命令表。

## Goals

- kms 侧落地 §8 `check-report-v1`：新增 `tools/fsm-lib/report.mjs`（封闭键、四态、`applicable = pass + fail`、零模型退出非 0）；`graph-proofs.mjs` 每性质显式四态（无终态/零迁移/无同事件多边组等条件下 NOT-APPLICABLE / VACUOUS-BY-CONSTRUCTION，见设计权威 §8 与研究报告归类）；`fsm-check.mjs` 输出改由 report 渲染，S 组无表达式时 NOT-APPLICABLE(no-expressions)。
- 白名单口径统一：erp 侧白名单外置为文本文件（一行一个方法），erp 单体与 kms `fsm-check --methods` 消费同一文件；两侧对同一模型集 FAIL 集一致（对账命令见 Verification）。
- erp 单体消除内核复制漂移：内核四段替换为与 kms 同名文件的**字节一致 vendor 副本**（vendor 头注记录来源与同步方式），新增 `check:proof-kernel-sync` 校验 erp 副本与 kms checkout 的哈希一致；同步失败即校验失败。备选方案（erp 直接 import kms checkout 路径）被否决：破坏自包含零依赖契约与 CI 稳定性，理由登记于此。
- 抽取器打标：erp `extract-state-machines.mjs` 对推断 `final`（无出边）生成文件打 `<!-- final: inferred -->` 注释并重跑 `extract:state-machines` 再生 103 个模型；kms 侧 `fsm-check`/语义判定对依赖推断 final 的 P2/P3/P4 输出 `VACUOUS-BY-CONSTRUCTION(inferred-final)`（读取注释标记）。

## Non-Goals

- 不做语义模型归一化/复合状态展开（WI7）、不做求值器 extended 层（WI9）、不做 task/wf 四态（WI14）。
- 不改 erp 矩阵文档与 Bean 对账（WI12/WI13）；不改 erp CI 接线（WI5，erp 侧验证命令登记在 WI5 的 erp 面完成——本计划只补 erp project-context 登记所需的真实命令事实）。
- 不改 nop-entropy 平台仓。

## Verification Commands

- `report-test` = `node --test tools/tests/report-schema.test.mjs`（新增；在 kms worktree 仓库根）。
- `cli-test` = `node --test tools/tests/checker-cli.test.mjs`（扩展四态回归后仍全过）。
- `selftest` = `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test`。
- `failset-eq` = 对账脚本 `node tools/tests/failset-equality.mjs`（新增）：物化 xdef → 分别跑 erp 单体与 kms fsm-check（`--methods /Volumes/data2/app/nop-app-erp/tools/state-machine-methods.whitelist`）于 erp 107 模型 → 归一化两侧 FAIL 集 → diff 为空则 exit 0。基线 FAIL 集（6 条）作为 fixture 固化，两侧一致且命中基线才算过。
- `doc-refs` / `doc-timeliness` = kms `node tools/check-doc-references.mjs` / `node tools/check-doc-timeliness.mjs`。
- `erp-self-test` = `cd /Volumes/data2/app/nop-app-erp && npm run check:state-machine-proofs:self-test`。
- `erp-full-baseline` = `node tools/tests/erp-full-baseline.mjs`（kms 仓库根）：机械包装 `cd /Volumes/data2/app/nop-app-erp && npm run check:state-machine-proofs`（原 erp-full 命令为其内部步骤）——解析 models=107、failed=6，FAIL 集按 (model, checkId) 规则与 fixture 比对，全部命中才 exit 0。raw exit 1 属预期基线（failed=6 为真实结构判定，不因四态化消失）。
- `erp-sync-check` = `cd /Volumes/data2/app/nop-app-erp && KMS_TOOLS_DIR=<kms worktree>/tools node tools/check-proof-kernel-sync.mjs`（直接 node 调用；`check:proof-kernel-sync` npm 别名因 package.json 与并发切片共享脏文件而延后落地，见 Verification known-diff）。

## Phase 1 — kms 四态内核（report.mjs + graph-proofs 显式判定）

Targets: `tools/fsm-lib/report.mjs`(new), `tools/graph-proofs.mjs`, `tools/fsm-check.mjs`, `tools/tests/report-schema.test.mjs`(new), `tools/tests/checker-cli.test.mjs`
Skill: none

- [x] (Add) `report.mjs`：实现 §8 封闭键 `{schema, domain, models[], summary}`；verdict 四态封闭校验、`approx`（exact/over/under，exact 判定须列出所依赖封闭世界假设条目）与 `polarity`（safety/reach）、witness 仅 FAIL 且 polarity=reach 时存在（candidate-counterexample，文本标注过近似伪报可能）、`applicable = pass + fail` 断言；零模型时 `exitCode()` 非 0；提供文本渲染（兼容 `PASS/FAIL` 行 + `NOT-APPLICABLE/VACUOUS` 行 + 模型块 `warns=N`）。
- [x] (Fix) `graph-proofs.mjs`：`exhaustiveGraphChecks` 返回每性质显式判定对象 `{id, verdict, reason?, approx, polarity}`；无终态→P3 NOT-APPLICABLE(no-final-state)、P4 VACUOUS(no-final-state)；零迁移→P0/P5 NOT-APPLICABLE(no-transitions)、P1 VACUOUS(no-transitions)；P5 无同 (state,event) 多边组→NOT-APPLICABLE(no-shadow-candidates)；违例仍为 FAIL 带 witness。既有调用方（fsm-check）同步适配。
- [x] (Fix) `fsm-check.mjs`：S 组 exprFields 为空→NOT-APPLICABLE(no-expressions)；结构化 findings 进 report；模型带 `<!-- final: inferred -->` 注释时 P2/P3/P4 判定改标 `VACUOUS-BY-CONSTRUCTION(inferred-final)`（approx=under，文本标注推断依赖）；CLI 用 report 渲染；0 个被检模型退出非 0。
- [x] (Proof) 测试：report-schema 单测（封闭键越界拒绝、summary 恒等式、零模型退出码）；checker-cli 扩展（无终态 fixture、inferred 注释 fixture、零模型调用）。
- [x] Exit: `report-test`、`cli-test`、`selftest` 全过。

## Phase 2 — 白名单统一与对账基线

Targets: `/Volumes/data2/app/nop-app-erp/tools/state-machine-methods.whitelist`(new, erp 仓), `/Volumes/data2/app/nop-app-erp/tools/check-state-machine-proofs.mjs`(Fix), `tools/tests/failset-equality.mjs`(new, kms), `tools/tests/fixtures/`(kms)
Skill: none

- [x] (Add) erp 仓新增 `tools/state-machine-methods.whitelist`（含现单体 WHITELIST_METHODS 全量，含 `submit`）；(Fix) erp 单体 `tools/check-state-machine-proofs.mjs` 改为消费该文件（verifyModel 增加 whitelist 参数，缺文件按现状内置集降级并 WARN）。kms 侧以 `--methods` 同文件消费。
- [x] (Add) `failset-equality.mjs`：按 Verification 命令草案实现。XDEF_TEXT 物化机制钉死：erp 单体常量未导出，脚本以正则 `const XDEF_TEXT = ("...")` 从源码提取 JSON 字符串反序列化写入临时目录（Phase 3 瘦身改为具名导出后切换）。归一化比较规则钉死：两侧输出各取 FAIL 行，解析为 (model, checkId) 有序对集合（detail 自由文本不参与比较），集合 diff 为空即一致；基线 6 条 FAIL（3×P4 + 3×P5）按同规则固化为 fixture；两侧一致且等于基线才 exit 0。
- [x] Exit: `failset-eq` exit 0；`erp-self-test` exit 0；`erp-full` 仍 models=107 failed=6（基线不回归）（证据记入 plan Verification）。

## Phase 3 — erp 单体内核同步化与 inferred 打标（erp 仓改动）

Targets: `/Volumes/data2/app/nop-app-erp/tools/check-state-machine-proofs.mjs`, `tools/vendor/proof-kernel/`(new, erp), `tools/check-proof-kernel-sync.mjs`(new, erp), `tools/extract-state-machines.mjs`, `state-machines/generated/*.fsm.xml`(regen), `package.json`(scripts), `docs/context/project-context.md`(erp)
Skill: none

- [x] (Fix) 从 kms worktree 复制 `xlang-expr-parser.mjs` / `xml-loose.mjs` / `xdsl-loader.mjs` / `graph-proofs.mjs` / `fsm-lib/report.mjs` 至 erp `tools/vendor/proof-kernel/`，vendor 头注记录来源仓/分支/提交与同步方式；单体瘦身为 glue（保留 erp 特有：XDEF_TEXT、CLI 参数、输出汇总），内核消费 vendor 副本与 report 四态输出；XDEF_TEXT 改为具名导出（failset-equality 切换消费点）。
- [x] (Add) 新增 `tools/check-proof-kernel-sync.mjs`：对 5 个内核文件做与 kms checkout（默认 `../nop-app-kms`，可用 `KMS_TOOLS_DIR` 覆盖）的 sha256 比对，不一致 exit 1；`package.json` 增加 `check:proof-kernel-sync`。
- [x] (Fix) `extract-state-machines.mjs`：对推断 final 的生成文件追加 `<!-- final: inferred -->` 头注；重跑 `npm run extract:state-machines` 再生 103 模型。regen 校验脚本化：`git -C /Volumes/data2/app/nop-app-erp diff -- state-machines/generated` 中每个改动文件的新增行必须全部匹配 `<!--` 前缀的 inferred 注释形态、无删除行、行为空——由脚本机械断言（`failset-equality.mjs` 附带或独立小脚本），不做目测。`initial` 同理打标（若提取器同样以推断产生）。
- [x] (Add) erp `docs/context/project-context.md` 验证命令表补登记 `check:state-machine-proofs`、`:self-test`、`check:proof-kernel-sync` 真实命令。
- [x] Exit: `erp-self-test`、`erp-full`（failed=6 基线不回归）、`erp-sync-check`、`failset-eq`（重跑确认仍一致）全过；`git -C erp diff --stat` 中 generated 模型改动仅注释行。

## Phase 4 — 文档收口（双仓）

Targets: kms `docs/design/fsm-proof-toolchain.md`（§8 落地状态注记——现行时态）, kms `docs/logs/2026/12-20.md`, erp `docs/logs/2026/*.md`
Skill: none

- [x] (Add) 设计权威 §8/§3 补一句现行口径：check-report-v1 已随 fsm-check 落地，graph-proofs 四态判定显式化，inferred 打标注释形态为约定。
- [x] (Add) 双仓日志各追加 WI4 交付条目（含验证结果、failset 对账证据、known-diff 说明）；erp 侧日志条目含指向本计划文件的指针（跨仓治理声明）。
- [x] Exit: `doc-refs`、`doc-timeliness` 过；erp 侧文档检查按其仓内工具执行。

## Execution

- Executor: wi4-executor
- 2026-12-20：按已接受计划独立执行 Phase 1–4 全部条目；erp 起始 HEAD `6018d3821`（工作区含另一切片 F2 未提交改动，与本计划目标文件无交集，见 ## Verification 偏差记录）。

## Verification

- pass report-test wi4-executor exit=0
  - `node --test tools/tests/report-schema.test.mjs`：8 用例全过（封闭键越界拒绝 / summary 恒等式 / 零模型退出码 / 四态文本渲染）。
- pass cli-test wi4-executor exit=0
  - `node --test tools/tests/checker-cli.test.mjs`：8 用例全过（含新增：无终态 fixture P2 FAIL + P3 NOT-APPLICABLE + P4 VACUOUS；inferred 注释 fixture P3/P4 改标 VACUOUS-BY-CONSTRUCTION(inferred-final)；零模型调用退出非 0）。
- pass selftest wi4-executor exit=0
  - `node tools/task-check.mjs --self-test && node tools/wf-check.mjs --self-test` 双双 exit 0。
- pass failset-eq wi4-executor exit=0
  - `node tools/tests/failset-equality.mjs`：models=107 erpFAIL=6 kmsFAIL=6 baseline=6；两侧 FAIL 集一致且命中基线（3×P4：ErpAstInventory / ErpAstMaintenance / ErpQaNonConformance；3×P5：ErpB2bEdiDoc / ErpMfgWorkOrderDocument / ErpQaInspectionResult）。Phase 2 与 Phase 3 后各实跑一次均 exit 0。
- pass doc-refs wi4-executor exit=0
  - `node tools/check-doc-references.mjs`：81 active docs。
- pass doc-timeliness wi4-executor exit=0
  - `node tools/check-doc-timeliness.mjs`：69 docs，无 findings。
- pass erp-self-test wi4-executor exit=0
  - `cd /Volumes/data2/app/nop-app-erp && npm run check:state-machine-proofs:self-test`：`self-test: OK`。
- payload d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8 base=9783e37076c65c952a4483f269c32be837f32362 paths=["docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-20.md","docs/plans/nop-platform-proof-completion/2026-12-20-wi4-four-state-report-plan.md","docs/roadmaps/nop-platform-proof-completion-roadmap.md","tools/fsm-check.mjs","tools/fsm-lib/report.mjs","tools/graph-proofs.mjs","tools/tests/checker-cli.test.mjs","tools/tests/erp-full-baseline.mjs","tools/tests/failset-equality.mjs","tools/tests/fixtures/failset-baseline.json","tools/tests/regen-comment-check.mjs","tools/tests/report-schema.test.mjs"]
- pass report-test 20261220-wi4-1 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass cli-test 20261220-wi4-2 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass selftest 20261220-wi4-3 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass failset-eq 20261220-wi4-4 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass doc-refs 20261220-wi4-5 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass doc-timeliness 20261220-wi4-6 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass erp-self-test 20261220-wi4-7 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass erp-sync-check 20261220-wi4-8 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
- pass erp-full-baseline 20261220-wi4-9 exit=0 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8
  - `node tools/tests/erp-full-baseline.mjs`：raw exit=1 models=107 failed=6 baseline=6 → OK。此为对"failed=6 基线不回归"的机械包装——raw exit 1 属预期基线（真实结构判定不消失），wrapper 全部命中才 exit 0；底层 `npm run check:state-machine-proofs`（原 erp-full 命令）输出与基线 6 条逐条一致。
- known-diff（package.json 冲突裁决）：erp `package.json` 与并发 F2 切片共享脏文件，WI4 的 `check:proof-kernel-sync` scripts 行**不随 WI4 提交**，npm 别名延后落地；`erp-sync-check` 以直接调用为准——`cd /Volumes/data2/app/nop-app-erp && KMS_TOOLS_DIR=/Volumes/data2/app/worktrees/nop-app-kms-nop-platform-proof-completion/tools node tools/check-proof-kernel-sync.mjs` 实跑 exit 0（5/5 字节一致）。
- known-diff（erp 交付范围）：erp 工作区另有并发会话改动（`docs/roadmaps/feature-traceability-model-governance-roadmap.md`、20 个 `.xbiz`、F2 切片文件），非本计划产物；erp 侧交付将**只 add 计划 Targets 显式路径**（tools/check-state-machine-proofs.mjs、tools/extract-state-machines.mjs、tools/check-proof-kernel-sync.mjs、tools/state-machine-methods.whitelist、tools/vendor/proof-kernel/、state-machines/generated/*.fsm.xml、docs/context/project-context.md）。
- known-diff（erp 日志延后交付）：erp `docs/logs/2026/12-20.md` 为跨切片共享面，当前未提交 diff 同时含 F2 切片条目（executor: f2-executor，其收口会话将随其计划一并提交）与 WI4 条目——整文件 add 必然混入他人内容，所有权审计 rejected 后裁决：**该文件不随 WI4 提交**；WI4 条目（含指向本计划的跨仓指针）已写入工作区，随 F2 切片收口或其后首个共享面维护提交落库。`docs/context/project-context.md` 末尾空行误删已还原（diff 现为纯 3 行验证命令表新增）。
  - `KMS_TOOLS_DIR=/Volumes/data2/app/worktrees/nop-app-kms-nop-platform-proof-completion/tools npm run check:proof-kernel-sync`：5/5 字节一致。
- 附：regen 机械断言 `node tools/tests/regen-comment-check.mjs`（kms 仓，对 erp `git diff -- state-machines/generated`）exit 0：72 文件新增 78 行全部为 `<!--` 注释行、0 删除行。
- 偏差与裁决记录：
  - inferred-final 改标仅作用于 P2/P3/P4 的 **PASS** 判定；真实 FAIL 保持 FAIL。理由：把真实结构违例改标 VACUOUS 会吞掉基线 6 条 FAIL，直接违反本计划"基线不回归也不消失"的硬约束；设计权威 §8"判定对象为空→VACUOUS"支持该读法。
  - vendor"头注"以目录级 `tools/vendor/proof-kernel/README.md` 承载（来源仓/分支/提交/映射/同步方式）；5 个内核文件本体保持字节一致，任何内嵌头注都会破坏 sha256 校验——两者不可兼得，按 sync-check 优先裁决。
  - failset-equality 的 XDEF 物化保持计划钉死的正则机制（放宽为兼容 `export const XDEF_TEXT` 具名导出形态）；未采用 import 消费——erp 单体是 CLI 入口，import 会执行其顶层全量校验逻辑。
  - erp 起始工作区不干净（另一切片 F2：`docs/age-guides/README.md`、`package.json` modified，F2 untracked 文件 3 个）。WI4 与 F2 在 `package.json` 存在共享脏文件交集：WI4 在其中新增 `check:proof-kernel-sync` 一行，按协调者指示**不提交、由协调者裁决**。
  - erp 侧文档检查（其仓内 `tools/check-doc-references.mjs` / `check-doc-timeliness.mjs`）exit 1 为**既有红灯**：失败点全部位于 WI4 未触碰的 `docs/skills/*`（指向 ../nop-entropy 的 local 引用）与 `docs/design/*`（dated heading），工作区未修改这些文件。

## Closure

- dispatch audit #audit-20261220-2026-12-20-wi4-four-state-report-plan-1-46fecf62 to wi4-auditor
- accepted #audit-20261220-2026-12-20-wi4-four-state-report-plan-1-46fecf62 payload=d58e421faa94308b61579401dfd0f11272a7a238cc4dd183473605a4e6d11eb8 ownership=whole-files
  - 审计者 subagent `wi4-auditor`（独立于评审者与两位执行者）：第一轮 rejected（erp 日志文件混含 F2 切片条目、project-context 末尾空行误删），协调者裁决日志延后交付并还原空行后复审计 accepted。复核：第一轮 rejected（日志混含）修复后 accepted @ c875a357…，行级清理（删 erp-sync-check 旧 npm 别名残留行）追认后最终 accepted @ d58e421f…（receipt 回执行收口后复算），payload 复算一致、plan-status receipt PASS、project-context diff 3/0、known-diff 三条自洽、erp-sync-check 与 failset-eq 抽证复跑 exit 0、vendor 5 文件 sha256 与 kms 一致、generated 72 文件仅注释新增。遗留交接（已登记）：erp 日志条目随 F2 收口落库；package.json scripts 行延后裁决。

## Deferred But Adjudicated

- xdef 独立文件落点：本计划不落地仓内 xdef 文件（来源权威在 nop-entropy，`XDEF_TEXT` 与 jar 内一致性未核）；对账脚本运行期从 erp 单体物化到临时目录，不作为判定权威。若 WI7/WI8 需要仓内 xdef，另立裁决。

## 跨仓治理声明

本计划同时作为 nop-app-erp 仓该切片（Phase 2/3 Targets 所列 erp 文件）的 plan 记录：roadmap WI4 条目本身授权 erp 面，erp 仓不另立对等计划；交付时在 erp 仓 `docs/logs/` 落指针条目指向本计划文件路径（kms 仓内路径），erp 侧改动随 erp 仓独立提交（conventional-commit，注明 kms roadmap WI4 来源）。

## Draft Review Record

- dispatch review #review-20261220-2026-12-20-wi4-four-state-report-plan-1-40037854 to wi4-reviewer
- 2026-12-20：iteration 1，共识 accepted #review-20261220-2026-12-20-wi4-four-state-report-plan-1-40037854
  - 评审人 subagent `wi4-reviewer`（独立复核双仓现状：erp-full failed=6 exit 1、白名单分叉、31/103 无 final、注释形态可行均实测）。accept 附 7 条必改项（Phase 2 Targets 补 erp 单体、Phase 2 Exit 补 erp 键、witness/approx 细则、XDEF 物化与 (model,checkId) 比较规则钉死、regen 校验脚本化、跨仓治理声明、Task Route/Infrastructure 段与条目类型标注），已全部落实。
