---
status: active
mission: erp-change-impact
work-item: M2-WI6
verify: [pattern-tests, change-plan-recall, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1130-wi6-change-plan-plan 变更模式库与 `change-plan` 工具（audit E-6）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §1.1–1.3、§2.11、§6 E-6（P1，plan-first）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI6（deps: WI1 已完；WI4/WI5 已完，提供可消费的派生边面）；owner doc `docs/architecture/knowledge-query.md`

## Current Baseline

- 审计事实：§1.2 五类真实需求各有稳定的 P（权威源文件）/ D（codegen 派生件）/ F（影响面）/ V（验证义务）形状；§1.3 M1–M3 决定形状。今天 KMS **无变更模式库、无 `change-plan` 工具**；D 集合完全缺失，F 的视图/布局/影子传播无机械规则。
- 可消费的既有数据面（均只读，禁止改写 `analyzed/`）：
  - `analyzed/erp-orm/`（按模块 json + `completeness-report.json`：`entityInventory` / `fieldDimensions` / `relations` / `tenantAudit`）、`analyzed/erp-model/`（`contract.json` + 每模块 view/biz/meta）、`analyzed/erp-assembly/`（`actions.json` 220 条 / `beans.json` / `tasks.json` / `xlib.json`）、`analyzed/erp-config/`（`config-keys.json` / `dictionaries.json` / `voucher-templates.json`）、`analyzed/erp-codegraph/`（`calls.ndjson` / `inheritances.ndjson` / `files.ndjson`）、`analyzed/erp-feature-registry/`（`features.json` 135 / `test-cases.json` 986 / `bindings.json` 54）、`analyzed/erp-string-bindings/edges.json`（636 边）、`packages/kms-search/index-data/artifact-graph.sqlite`（103,040 节点 / 183,117 边，WI5）。
  - 代码图口径已按 WI1 修正：分母 469、cc4 `xbiz-source=39`、`code-impact.mjs` 支持反向/多跳。
- 校准证据面在 ERP 仓（只读）：`/Volumes/data2/app/nop-app-erp` HEAD `c889aab2f`（审计记录时工作区 126 项未提交改动，本 plan 起草时实测 192 项）；计数与集合比对一律取 committed HEAD（`git show --name-only --format= <commit>`），排除 `_dump`/`target`，因此工作区漂移不影响校准结果。
  - `7b064d98b`（add-persisted-field 主校准提交，实测 18 文件）：1 权威 orm（`module-master-data/model/app-erp-master-data.orm.xml`）+ 3 手工同步 SQL（mysql/oracle/postgresql `_create_erp-md.sql`）+ 9 派生件（`_app.orm.xml`、`_ErpMdPartner.java`、`ErpMdPartner{Input,Output}Bean.java`、`_ErpMdPartner.xmeta`、`_ErpMdPartner.json`、`_erp-md.i18n.yaml` ×2、`_ErpMdPartner.view.xml`）+ 5 手改业务文件（`IErpMdMaterialSkuBiz.java`、`ResolvedPrice.java`、`IErpMdCustomerPriceResolver.java`、`ErpMdMaterialSkuBizModel.java`、`ErpMdConstants.java`）。
  - 审计列举的其余校准提交均已在 HEAD 实测存在：`23b08d0ea`、`2944f25ce`（加字段族）；`b2a2e71e1`、`60ccdd636`（状态/审批族）；`9b3a1b952`、`24f270d82`（新动作族）；`31add582d`、`c4fe1859f`（delta/布局族）；`bc8de22d3`、`cd7136755`、`c460a2df6`（配置键族）。五类模式每类 ≥3 个校准提交号允许跨模式复用上述 12 个实测存在的提交（审计 §1.2 枚举的类别样本合计仅 12 个，不足 15 个互不相交的提交）；禁止编造提交号。
- 既有工具约定：`tools/ingest-string-bindings.mjs`、`tools/build-artifact-graph.mjs` 的只读消费 + 确定性输出 + 逐项 `provenance`/`epistemic` 纪律；`tools/code-impact.mjs` 遍历接口；测试在 `tools/tests/*.test.mjs`（`node --test`）。
- 基线验证（真实）：`npm run check:docs` 绿；`pnpm -C packages/kms-search test` 绿（808 tests / 797 pass / 11 skipped / 0 fail）；`node tools/plan-status.mjs --check <plan>` 绿（receipt integrity PASS）。**`node --test tools/tests/*.test.mjs` 在 HEAD 即红**（580 tests / 571 pass / 7 fail，含 `full-chain-drill.test.mjs`、`signal-calibration.test.mjs` 缺 `tools/knowledge-query/tests/fixtures/derived-knowledge-report.json` 等预存失败，与本 plan 无关），故本 plan 不把该全量 glob 作为通过门，仅以新增 `tools/tests/change-plan.test.mjs` 单文件为 `pattern-tests`。

## Goals

1. 落 `change-pattern-v1` 数据面，固定落在 **`tools/data/change-patterns/`**（新建目录，每模式一个 `.json` 文件，UTF-8 键排序、无时钟戳，确定性可复现）：五类模式（add-persisted-field、add-state-transition-policy、add-action-processor、override-delta-bean、add-config-key-switch），每类含 `id` / `primary` / `P` / `D` / `F` / `V` / `source`（回指平台锚点与 erp 文档）/ `calibration`（每类 ≥3 个实测存在的提交号，允许跨模式复用）/ `epistemic`，按审计 §6 E-6 草案字段结构；**本 plan 内一律标 `heuristic`**（仅 E-8 历史校准后才可升级 `measured`）。
2. 落 `tools/change-plan.mjs`：按 `--pattern <id> --entity <Entity>`（及模式所需的 `--action` / `--key` 等定位参数）输出 P/D/F/V 四集合的可执行计划，逐项带 `provenance`/`epistemic`/证据路径；D 的派生家族结合真实仓库文件存在性核对；F 经 WI5 artifact-graph 与 WI4 string-bindings、WI1 code-impact 做 join，不新造源码解析器。
3. E-6 验收：`change-plan --pattern add-persisted-field --entity ErpMdPartner` 对 `7b064d98b` 的 **D 召回率 100%**（9 个派生件全部命中或按存在性规则机械推得），手改文件的漏报清单逐条有归因（模式本身不承诺预测同提交中的独立特性改动）。

## Non-Goals

- 不修改 `analyzed/` 任何既有数据面；不新建 `analyzed/` 目录（模式库固定落在 `tools/data/change-patterns/`，纳入本仓提交）。
- 不做 git 历史召回率基准（WI8）；不建模派生家族/影子实体/布局覆盖的完整图数据（WI10）；不做 `change-plan` 的 HTTP/MCP 接线。
- 不解析 ERP Java/XPL 源码、不调用 LLM；仅消费既有数据面 + 只读 `git show` 校准。

## Task Route

- Type: `implementation-only change`（新增数据面 + 只读工具，无产品契约变更）
- Owner Docs: `docs/architecture/knowledge-query.md`（新增「Change Pattern Library」段，现在时，登记模式 Schema、epistemic 规则与 `change-plan` 消费口径）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit §6 E-6；§1.2 五类需求；§1.3 M1–M3

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；无端口/密钥。
- ERP 仓只读校准路径：`/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 可覆盖），仅 `git show --name-only --format=` 读取 committed HEAD 对象；只读，不写。
- verify 键 → 真实命令绑定：
  - `pattern-tests` = `node --test tools/tests/change-plan.test.mjs`（Phase 1–3 新增测试文件集合；覆盖模式 schema 完备性、五类模式字段、epistemic 默认 heuristic、D/F/V 投影）。
  - `change-plan-recall` = `node tools/change-plan.mjs --pattern add-persisted-field --entity ErpMdPartner --calibration 7b064d98b`（真实 ERP committed HEAD 校准，断言 9/9 派生件召回 = 100%，输出手改漏报清单逐条带归因；exit 0）。
  - `kq-tests` = `pnpm -C packages/kms-search test`（808 基线回归，确认零破坏）。
  - `doc-checks` = `npm run check:docs`。
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1130-wi6-change-plan-plan.md`。

## Phase 1 — 变更模式库 `change-pattern-v1` 落盘

Targets: `tools/data/change-patterns/add-persisted-field.json`, `tools/data/change-patterns/add-state-transition-policy.json`, `tools/data/change-patterns/add-action-processor.json`, `tools/data/change-patterns/override-delta-bean.json`, `tools/data/change-patterns/add-config-key-switch.json`, `tools/tests/change-plan.test.mjs`
Skill: none

- [x] Add: 按 audit §6 E-6 `change-pattern-v1` 字段结构落五类 JSON 模式文件；每类 ≥3 个实测存在的校准提交号（来自 audit §1.2 的 12 个提交集合，允许跨模式复用），`epistemic` 一律 `heuristic`；`V` 引用 `MC`/`_cases`/state-machine proof 家族；`source` 回指平台模板路径与 erp 文档。
- [x] Proof: `pattern-tests` 模式 schema 完备性用例（五类、每类 ≥3 calibration 且 `git cat-file -e` 存在、字段非空、`heuristic` 默认、无未校准即 `measured`）。
Exit Criteria:
- [x] 五类模式文件可读、结构一致、可枚举；未校准不冒称 `measured`。
- [x] No owner-doc update required（本阶段只落数据，owner doc 在 Phase 4 同步）。
- [x] No log entry required（Phase 4 统一记）。

## Phase 2 — `change-plan` 工具核心（P/D/F/V 投影）

Targets: `tools/change-plan.mjs`, `tools/tests/change-plan.test.mjs`
Skill: none

- [x] Add: `tools/change-plan.mjs` CLI（`--pattern <id> --entity <name> [--calibration <commit>] [--format json|text]`）；P/D/F/V 四集合投影，逐项带 `provenance`、`epistemic`、证据路径；D 的结合真实仓库存在性核对只做只读 `existsSync`/`git show`，不写任何文件。
- [x] Add: F 集合消费既有数据面：WI5 `artifact-graph.sqlite`（`loadArtifactGraph` / `graph_neighbors` 语义）、WI4 `edges.json`、WI1 `code-impact.mjs` 的反向/多跳遍历；按模式 `F[].via` / `direction` 逐条产出可解释边，无法求值者如实标 `unresolved` 而非静默丢弃。
- [x] Proof: `pattern-tests` 增 P/D/F/V 投影与 `unresolved` 如实上报用例。
Exit Criteria:
- [x] 五类模式均可运行并产出四集合 JSON；不存在静默空集合或假 `measured`。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — E-6 校准验收（`ErpMdPartner` / `7b064d98b`）

Targets: `tools/change-plan.mjs`, `tools/data/change-patterns/add-persisted-field.json`, `tools/tests/change-plan.test.mjs`
Skill: none

- [x] Proof: `change-plan-recall` 对 `7b064d98b` 的 9 个派生件 D 召回率 100%（逐文件命中），手改 5 文件落入漏报清单且逐条有归因（同提交中的独立特性改动：ResolvedPrice SPI / ErpMdMaterialSkuBiz / Constants）。
- [x] Decision: 若真实存在性核对揭示模式 D 规则与 erp 实际派生件有偏差，按实测修正模式数据并复跑 `change-plan-recall`；不得为了召回率放宽 D 定义或硬编码提交文件名。
Exit Criteria:
- [x] `change-plan-recall` exit 0，D 召回 9/9，漏报清单逐条归因；五类模式每类 ≥3 校准提交号经 `git cat-file -e` 存在性抽验（Phase 1 Proof 已覆盖，Phase 3 复验）。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — 回归、owner doc 与收尾

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Fix: owner doc 新增「Change Pattern Library」段（现在时）：`change-pattern-v1` 字段、五类模式与 `epistemic` 默认规则、`change-plan` 消费口径与 D 召回口径。
- [x] Follow-up: 记当日 log（含 record-note 评估：bug note / lesson 是否成立）并留 `docs/logs/` 追加；本条为唯一 log 落点。
Exit Criteria:
- [x] `kq-tests` / `doc-checks` / `plan-status-check` 三键全 exit 0；既有 `analyzed/` 与冻结夹具零改动。
- [x] owner doc 已更新且为现在时；日志与 record-note 评估到位。

## Execution

- Executor: exec-wi6

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1130-wi6-change-plan-plan-2-7f3c9a21 to review-wi6
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-1130-wi6-change-plan-plan-2-7f3c9a21

## Verification

- pass pattern-tests wi6-tests-1 exit=0 payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e
- pass change-plan-recall wi6-recall-1 exit=0 payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e
- pass kq-tests wi6-kq-1 exit=0 payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e
- pass doc-checks wi6-doc-1 exit=0 payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e
- pass plan-status-check wi6-status-1 exit=0 payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e
- payload 1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e base=ffecd7cae07a07898bc6f3984a90e348fd79c8e7 paths=["docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1130-wi6-change-plan-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","tools/change-plan.mjs","tools/data/change-patterns/add-action-processor.json","tools/data/change-patterns/add-config-key-switch.json","tools/data/change-patterns/add-persisted-field.json","tools/data/change-patterns/add-state-transition-policy.json","tools/data/change-patterns/override-delta-bean.json","tools/tests/change-plan.test.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1130-wi6-change-plan-plan-1-1b940949 to audit-wi6
- accepted #audit-r1-2026-12-27-1130-wi6-change-plan-plan-1-1b940949: independent closure audit pass (zero P0/P1) — all 5 verify keys re-run green (pattern-tests 7/7, change-plan-recall exit 0, kq-tests 808/797 pass/11 skip/0 fail, doc-checks exit 0, plan-status-check receipt integrity PASS); 5 pattern files deterministic UTF-8 key-sorted with no clock timestamps, all `heuristic`, all P/D/F/V/source/calibration present, 3 calibration commits each drawn from the 12 real audited commits verified by `git cat-file -e` in nop-app-erp; `tools/change-plan.mjs` read-only w.r.t. analyzed/ and erp with no hardcoded commit filenames, honest `unresolved`/`falsePositives` attribution, D recall 9/9 on `7b064d98b` (18 files = 1 P + 3 hand-synced SQL + 9 D + 5 attributed hand edits), F joins WI5 artifact-graph / WI4 string-bindings / WI1 code-impact (119 present edges for ErpMdPartner, non-stub across all 5 patterns); owner doc §Change Pattern Library now-tense and aligned, daily log WI6 entry with record-note evaluation present, all Phase checkboxes `[x]`, `git status` shows no unauthorized changes to analyzed/, packages/kms-*, or roadmap; payload=1309d47815473d46d652713595a21a2acc67c36ed7328afe5f34189008f0b96e ownership=whole-files #audit-r1-2026-12-27-1130-wi6-change-plan-plan-1-1b940949

## Deferred But Adjudicated

### 五类模式的 `measured` 升级（E-8 校准）

- Classification: `watch-only residual`
- Why Not Blocking Closure: E-6 明确要求变更模式必须经 E-8 历史校准才能标 `measured`；本 plan 交付 `heuristic` 模式与 `7b064d98b` 单点 D 召回验收，F/V 的召回率基准属 WI8 范围。
- Successor Required: `yes`（M2-WI8 变更集召回基准）
