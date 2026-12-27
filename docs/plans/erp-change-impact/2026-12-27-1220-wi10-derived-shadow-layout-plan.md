---
status: active
mission: erp-change-impact
work-item: M2-WI10
verify: [derived-tests, derived-family-report, shadow-report, layout-report, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1220-wi10-derived-shadow-layout-plan 派生家族、影子实体、布局覆盖建模（audit E-10）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §1.3 M1–M4、§6 E-10（P2，plan-first）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI10；WI6（模式 D 家族）、WI8（召回基准）；owner doc `docs/architecture/knowledge-query.md`

## Current Baseline

- 审计 §6 E-10：三项缺口——(a) 派生家族清单作为模式数据（WI6 的 D）并对 `erp:` 做实测核对（368 个实体是否都有完整的 9 件）；(b) 影子实体识别：`notGenCode="true"` + 同名出现在多个 orm 模型 → 标记 `shadow-of`，输出「主实体字段 − 影子列」差集；(c) 布局覆盖判定：手写 view 有 `layout x:override="replace"` 时，对 `_gen` 布局有而手写布局没有的 prop 报 finding（审计调查口径 241 个 view 全都至少漏一个 prop，其中 55 个漏的是非审计字段）。**验收：113 个影子全部挂到 23 个目标上；241 个 `replace` 布局的漏显字段清单可一条命令再生。**
- ERP 仓只读 HEAD `c889aab2f` 实测：
  - `git grep -n 'notGenCode="true"' HEAD -- '*/model/*.orm.xml'` = **113 处**（tableName 直方图 23 个不同目标）；`git ls-files '*/_gen/_*.java'` = **368 个**实体类；`git ls-files '*/_gen/*.view.xml'` = **368 个**生成 view；含 `x:override="replace"` 的手写 view 共 **242 个**，其中 `<layout x:override="replace"` = **241 个**（E-10 目标 241 的精确口径）；差 1 为 `module-master-data/erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdMaterialCategory/ErpMdMaterialCategory.view.xml:71,87`——`replace` 出现在两个 `<table>` 上而非 `<layout>`。报告须逐文件登记该差值，不静默改写验收数。
- KMS 既有只读数据面：`analyzed/erp-orm/`（20 模块 json + `indexes.json`：**481 条实体声明、368 个不同 name FQCN**（`481 − 368 = 113` 影子声明）、**23 个多声明 FQCN name 组**、1652 字段名、1208 relations）、`analyzed/erp-model/`（20 模块 json 含 `meta`/`view`/`biz`；**368 条 view 记录**，字段级 `source.file` 均指向手写 view）、`tools/data/change-patterns/add-persisted-field.json`（D 家族 8 个 codegen 条目 → 9 个派生文件，加 1 个 `hand-synced-sql` 条目 → 3 个 SQL 文件）、`tools/change-plan.mjs:120-134`（已有"主声明取字段数最多"实现）、`tools/change-recall-benchmark.mjs`、`packages/kms-search/index-data/artifact-graph.sqlite`（WI5）。
- WI8 实测残差已登记：553 文件残差中 361 个 `_cases`、Q1 三个 `deploy/sql/_create_*.sql` 因路径模板未对齐而 `missedD`；WI10 的派生家族实测直接为 WI6/WI8 提供可校准真值。
- 基线验证（真实）：`npm run check:docs` 绿；`pnpm -C packages/kms-search test` 绿（808/797 pass/11 skip/0 fail）；`node --test tools/tests/change-plan.test.mjs tools/tests/change-recall-benchmark.test.mjs` 12/12 绿；`node --test tools/tests/*.test.mjs` 在 HEAD 即红（预存 7 fail / 2 skipped；因并行会话持续向 `tools/tests/` 增文件，总数逐分钟变动，故本 plan 不把全量 glob 作为通过门）。

## Goals

1. 落只读工具 `tools/model-surface-report.mjs`：一次性再生三份确定性 JSON 报告至**固定路径** `tools/data/derived-family-report.json`、`tools/data/shadow-entities-report.json`、`tools/data/layout-override-report.json`（UTF-8 键排序、无时钟戳；同时 stdout 输出摘要；**不写 `analyzed/`**），作为 E-10 的持久化可审计证据。
2. **派生家族核对**：以 `analyzed/erp-orm/` 的 368 个权威实体为基，逐一对照 `tools/data/change-patterns/add-persisted-field.json` 的 9 件 codegen 家族与 ERP committed HEAD 的 `_gen` 文件存在性，输出每实体 9 件齐备/缺失矩阵与汇总（不臆造缺失文件）。
3. **影子实体建模**：以 `analyzed/erp-orm/` 的 23 个同名多声明实体 + ERP `*/model/*.orm.xml` 的 113 处 `notGenCode="true"` 为证据，输出 `shadow-of` 边（113 条影子 → 23 个主目标，主目标选取字段数最多的声明）与「主实体字段 − 影子列」差集，逐条附 `provenance`/`epistemic`。
4. **布局覆盖判定**：对含 `layout x:override="replace"` 的手写 view，比对其 `_gen` view 的显式列/字段与手写布局的字段，输出每个 replace 布局的「漏显字段清单」finding，可按一条命令全量再生；对 241 vs 242 的口径差给出逐文件归因。
5. 与 WI6/WI8 衔接：将实测派生家族清单与影子/布局 finding 作为模式 D/F 校准的真值指针写入 owner doc，不改 WI6 模式库与 WI8 基准（避免重基线漂移）。

## Non-Goals

- 不修改 `analyzed/` 任何既有数据面；不修改 `packages/kms-*`；不改写 `tools/data/change-patterns/*.json`、`tools/change-plan.mjs`、`tools/change-recall-benchmark.mjs` 或 WI8 基准。
- 不解析 Java 源码、不调用 LLM、不生成/重生成 ERP 文件；ERP 仓全程只读（`git show` / `git grep` / `existsSync`）。
- 不改变 artifact-graph 存储结构；影子/布局 finding 落本 plan 的独立报告，不写 `nop_resource_edges`。

## Task Route

- Type: `implementation-only change`（只读建模工具 + 派生报告 + owner doc）
- Owner Docs: `docs/architecture/knowledge-query.md`（新增「Derived Family, Shadow Entities And Layout Override」段，现在时）；`docs/architecture/analysis-benchmark.md` 补 WI8 真值指针
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit §6 E-10；§1.3 M1–M4

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；无端口/密钥。
- ERP 仓只读：`ERP_DIR` 默认 `/Volumes/data2/app/nop-app-erp`，HEAD `c889aab2f`；所有实测取 committed HEAD（排除 `_dump`/`target`）。
- 固定 CLI 契约（三份报告固定落 `tools/data/` 上述路径，重跑逐字节一致；`--out` 不另设可选目标）：
  - `node tools/model-surface-report.mjs --family` → 输出 368 实体 × 9 派生件核对 JSON
  - `node tools/model-surface-report.mjs --shadows` → 输出 113 影子 → 23 目标 `shadow-of` 与字段差集 JSON
  - `node tools/model-surface-report.mjs --layouts` → 输出全部 `layout x:override="replace"` 漏显字段清单 JSON
  - `node tools/model-surface-report.mjs --acceptance` → 三合一验收摘要（含 241/242 口径差逐项归因），恒 exit 0 并如实报告偏差；仅用法/IO 错误 exit 2
- verify 键 → 真实命令绑定：
  - `derived-tests` = `node --test tools/tests/model-surface-report.test.mjs`
  - `derived-family-report` = `node tools/model-surface-report.mjs --family`
  - `shadow-report` = `node tools/model-surface-report.mjs --shadows`
  - `layout-report` = `node tools/model-surface-report.mjs --layouts`
  - `kq-tests` = `pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md`

## Phase 1 — 派生家族 9 件核对

Targets: `tools/model-surface-report.mjs`, `tools/tests/model-surface-report.test.mjs`
Skill: none

- [x] Add: `--family` 子命令：从 `analyzed/erp-orm/` 枚举 368 个权威实体，按 `tools/data/change-patterns/add-persisted-field.json` 的 9 件 codegen 路径模板（用 WI6 同款上下文推导）检查 ERP committed HEAD 是否存在对应文件；逐实体输出 9 件齐备/缺失矩阵与汇总，`provenance: platform-rule`，`epistemic: measured`（文件存在性实测），缺失件逐条列出不臆造。
- [x] Proof: `derived-family-report` 与 `derived-tests` 核对 368 实体基数、9 件齐备统计与缺失清单；不把 hand-synced SQL 计入 9 件 codegen。
Exit Criteria:
- [x] 368 实体 × 9 件核对全数可复现；缺失/齐备汇总如实（不粉饰 100%）。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — 影子实体 `shadow-of` 与字段差集

Targets: `tools/model-surface-report.mjs`, `tools/tests/model-surface-report.test.mjs`
Skill: none

- [x] Add: `--shadows` 子命令：交叉 `analyzed/erp-orm/` 的 23 个多声明 FQCN name 组与 ERP `*/model/*.orm.xml` 的 113 处 `notGenCode="true"` 声明，输出 **113 条** `shadow-of` 边（阴影声明 → 主实体 FQCN，主实体按 `tools/change-plan.mjs:120-134` 同款"字段数最多声明"规则确定），每条附 `主实体字段 − 影子列` 差集、来源文件与 `provenance: structural`、`epistemic: measured`；任何无法按 tableName 归入 23 目标的影子均为 **fail-loud（exit 1）**，不得作为 `unresolved` 通过验收。
- [x] Proof: `shadow-report` 与 `derived-tests` 断言 113 条影子全部挂到 23 目标且 `unresolved=0`，差集逐条可核对。
Exit Criteria:
- [x] 113 → 23 映射满足 E-10 验收；差集清单确定性可复算。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — 布局覆盖漏显字段清单

Targets: `tools/model-surface-report.mjs`, `tools/tests/model-surface-report.test.mjs`
Skill: none

- [x] Add: `--layouts` 子命令：在 ERP committed HEAD 枚举含 `layout x:override="replace"` 的手写 view（实测 242），定位对应 `_gen` view（368 个之一），比对 `_gen` 显式列与手写布局字段，输出每个 replace 布局的「漏显字段清单」finding（含非审计字段标记与 241/242 口径差的逐文件归因），`provenance: structural`、`epistemic: measured`。
- [x] Proof: `layout-report` 与 `derived-tests` 断言清单一条命令再生、逐文件 finding 可核对、口径差有明确归因。
Exit Criteria:
- [x] 全部 replace 布局的漏显字段清单可一条命令再生；241/242 差值解释落盘。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — 验收摘要、owner doc 与回归

Targets: `docs/architecture/knowledge-query.md`, `docs/architecture/analysis-benchmark.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: `--acceptance` 三合一验收摘要；在 owner doc 新增「Derived Family, Shadow Entities And Layout Override」段（现在时），`analysis-benchmark.md` 补 WI8 真值指针（不改 WI8 基准文件）。
- [x] Fix: 当日 log 追加含 record-note 评估（bug note / lesson）。
Exit Criteria:
- [x] `derived-tests` / `derived-family-report` / `shadow-report` / `layout-report` / `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0；`analyzed/`、WI6 模式库、WI8 基准与冻结夹具零改动。
- [x] owner doc 与日志对齐；验收数字与偏差如实记录。

## Execution

- Executor: exec-wi10

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-2-dfa63ec5 to review-wi10
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-2-dfa63ec5
  - Cold-start independent re-verification: erp HEAD c889aab2f (113 `notGenCode="true"`, 23 tableName targets, 368 `_gen/_*.java` + 368 `_gen/*.view.xml`, 241 `<layout x:override="replace">` vs 242 any `x:override="replace"` with exact 1-file delta `ErpMdMaterialCategory.view.xml:71,87` `<table>`); `analyzed/erp-orm/` 481 declarations / 368 distinct name FQCNs / 23 multi-decl groups / 113 shadows / 1652 fieldNames / 1208 relations; `analyzed/erp-model/` 368 view records with 368 distinct hand-written `source.file`; pattern D 8 codegen entries → 9 files + 1 hand-synced-sql → 3 SQL; WI8 residual 553 / 361 / Q1 3 missedD SQL via `--replay`; `check:docs`, kq-tests (808/797 pass/11 skip), and 12/12 targeted tools tests green; all 3 iteration-1 blockers and nits fixed (accurate baseline with moving-glob honesty, pinned deterministic JSON report paths, fail-loud 113→23 mapping). Non-blocking nit: "20 模块 json" in baseline should read 19 module JSONs in each of `analyzed/erp-orm/` and `analyzed/erp-model/` (`erp-orm/manifest.json` `files`=19).
  - `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md` receipt integrity PASS, exit 0.

## Verification

- pass derived-tests wi10-derived-tests exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass derived-family-report wi10-derived-family-report exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass shadow-report wi10-shadow-report exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass layout-report wi10-layout-report exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass kq-tests wi10-kq-tests exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass doc-checks wi10-doc-checks exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- pass plan-status-check wi10-plan-status-check exit=0 payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e
- payload c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e base=8416b01530dd273423d8e13b1a833f5ff13f3840 paths=["docs/architecture/analysis-benchmark.md","docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","tools/data/derived-family-report.json","tools/data/layout-override-report.json","tools/data/shadow-entities-report.json","tools/model-surface-report.mjs","tools/tests/model-surface-report.test.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-1-b7e3c91a to audit-wi10
- accepted #audit-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-1-b7e3c91a: E-10 closure verified independently on ERP HEAD c889aab2f — all 7 verify keys exit 0 (derived-tests 4/4, three report modes, kq-tests 808/797 pass/11 skip/0 fail, doc-checks, plan-status-check); 113 notGenCode shadows → 23 targets with unresolved=0 and per-edge 主实体字段−影子列 diff, fail-loud exit 1 proven on unknown-tableName fixture; 368×9=3312 slots honestly reported (353 complete, 15 contract incomplete, 30 missing InputBean/OutputBean from erp-ct vs contract path drift, no 100% fabrication); 241 `<layout x:override="replace">` findings regenerable by one command with 241/242 delta attributed to ErpMdMaterialCategory.view.xml:71,87 `<table>`; three JSON reports byte-deterministic on re-run, ERP read-only, analyzed/ and WI6/WI8 surfaces untouched, owner docs now-tense and aligned, all Phase checkboxes [x], `- Executor: exec-wi10`, log entry + record-note evaluation present; non-blocking observation: parallel-session changes exist outside WI10 ownership and were not staged or committed; payload=c413e53a049210f641e383f0d98dc2fa4edf1e19afd68298c43e617d54c26a8e ownership=whole-files #audit-r1-2026-12-27-1220-wi10-derived-shadow-layout-plan-1-b7e3c91a

## Deferred But Adjudicated

### 241 vs 242 口径差的平台侧解释与漏显字段补全

- Classification: `watch-only residual`
- Why Not Blocking Closure: `--layouts` 已逐文件归因 241/242 差值并输出全部 replace 布局漏显字段清单；是否将漏显非审计字段补进 ERP 手写 view 属 ERP 仓业务改动，不在 KMS 只读建模范围。
- Successor Required: `no`
