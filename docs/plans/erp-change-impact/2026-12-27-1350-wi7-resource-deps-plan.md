---
status: active
mission: erp-change-impact
work-item: M2-WI7
verify: [resource-deps-trigger, resource-deps-export, ingest-resource-deps, edge-report, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1350-wi7-resource-deps-plan 触发并摄入 nop-code `resource-deps`（audit E-7）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.5(b)、§6 E-7（P1，plan-first，跨仓执行在 entropy 仓）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI7；owner doc `docs/architecture/knowledge-query.md`

## Current Baseline

- 审计 §2.5(b)：nop-code 平台已有 `ResourceDependencyIndexService`，为 `orm.xml` / `xbiz` / `xmeta` / `view.xml` / `page.yaml` 产出符号与 `LOADER_REF`、`DELTA_OVERRIDE`、`INCLUDE`、`BIZ_REF`、`FLOW`、`ORM_REF`、`EXPR_REF` 七种边；但 `resource-deps` 是独立写触发命令（`entropy:nop-code/nop-code-cli/src/main/java/io/nop/code/cli/ResourceDepsCommand.java:30`），`IndexCommand` 不调用它，**从未在 erp 索引上触发**。
- 适配器注册前置核查（实测通过）：`entropy:nop-code/nop-code-service/src/main/resources/_vfs/nop/code/beans/app-service.beans.xml:20-37` 已装配 `ModelAdapterRegistry` 与 5 个模型适配器——`OrmModelAdapter(orm.xml)`、`XMetaModelAdapter(xmeta)`、`XBizModelAdapter(xbiz)`、`ViewModelAdapter(view.xml)`、`PageModelAdapter(page.yaml, flux.yaml)`；`ResourceDependencyIndexService` 的 `collectRegisteredSuffixes()`（`ResourceDependencyIndexService.java:318-324`）与 `modelAdapterRegistry.getAllSupportedFileTypes()` 可覆盖 erp 模型后缀，不预期触发 `no-model-configs` 零行警告（若实测出现即按失败处理，不静默接受）。
- ERP 既有 nop-code 索引（只读输入，但 `resource-deps` 自身会更新该 H2 库）：`/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db.mv.db`（3,393,105,920 字节，2026-12-23 建）；`index --stats --index-id nop-app-erp` 实测 `fileCount: 20416`、`symbolCount: 366573`（含 XDSL_BIZ 3188 / XDSL_META 3266 / XDSL_VIEW 3089 / FLUX_PAGE 5245 / ORM_ENTITY 6379，即 DSL 符号已入索引、仅缺资源依赖边）；5427 是 2026-12-26 导出包 `files.ndjson` 的行数，不是 H2 活索引计数；artifacts 目录当前空。
- 可运行 CLI（实测 `java -jar ... --help` / `resource-deps --help` / `index --list` 全 exit 0）：**`/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar`**（48,611,519 字节，Main-Class `io.nop.code.cli.NopCodeCliMain`）；`--db "jdbc:h2:file:/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db"` 经 `BootstrapOptions.apply()`（`BootstrapOptions.java:104-112`）覆盖默认内存 H2。注意 `nop-code-app/target/quarkus-app/quarkus-run.jar` 会启动 HTTP 服务器并挂起，**不得使用**。无需改 entropy 源码（执行在 entropy 仓既有 CLI 产物上）。
- 可执行子命令：`resource-deps --index-id nop-app-erp`（输出 `{command,indexId,rootPath,edgeCount,graphFingerprint}`；`edgeCount==0` 且无 `--force` 时 exit 1）；`export --index-id nop-app-erp --split --collections resourceDependencies`（`TestExportCommandContainer.java:99-133` 实证该集合可 split 导出为 `resourceDependencies.ndjson` + manifest 条目）。
- KMS 摄入面实测：`tools/ingest-code-export.mjs` 的 `summarizeRowCounts()`（:91）与 `main()`（:195）硬依赖 `rows.symbols`，且全量复制所有集合并整写 `manifest.json`/`indexes.json`——对仅含 `resourceDependencies` 的 split 导出会崩溃，**不能直接用于增量摄入**。`analyzed/erp-codegraph/manifest.json` 现有 **13 个集合**（含 `resourceDependencies: 0` 行、`resourceDependencies.ndjson` 为 0 字节基线）；`analyzed/` 是 gitignored protected research-only 数据面，只允许经 pipeline 工具写入，故本 plan 新增专用确定性 pipeline 工具做单集合增量替换。
- ERP delta 真值（`git ls-files | grep '/_delta/'` 排除 `_dump`）：**32 个**（与审计 M8 口径一致；28 个 bean 在测试层 + 4 个生产）。
- 基线验证（真实）：`pnpm -C packages/kms-search test` 808/797 pass/11 skip/0 fail；`npm run check:docs` 绿；`node tools/ingest-code-export.mjs --validate-only --artifact-dir <既有导出>` 形态已验证。

## Goals

1. 在 erp 既有 nop-code H2 索引上触发 `resource-deps --index-id nop-app-erp`，确认 `edgeCount > 0` 且无 `no-model-configs` 零行警告。
2. 重新 `export --split --collections resourceDependencies` 到独立 artifact 目录，产出非空 `resourceDependencies.ndjson`，按 `edgeType` 统计分布入报告。
3. KMS 侧新增确定性 pipeline 工具 `tools/ingest-resource-deps.mjs`：**只替换** `analyzed/erp-codegraph/resourceDependencies.ndjson` 与 `manifest.json`/`indexes.json` 中该集合的 `rows`/`sha256`/`manifestRows` 条目，保持其余 12 个集合文件逐字节不变；断言 `DELTA_OVERRIDE` 边数与 erp 32 个 delta 文件的对应关系如实报告（若实际数 ≠ 32，逐条给出归因，不得改写真值或硬编码 32）。
4. 落 `docs/analysis/2026-12-27-1350-resource-deps-report.md`（按 `edgeType` 分布 + DELTA_OVERRIDE 归因 + 执行证据）；owner doc `docs/architecture/knowledge-query.md` 同步登记资源依赖数据面（现在时）。

## Non-Goals

- 不修改 entropy 源码（只运行其既有已构建 CLI 与既有 erp H2 索引）；不重建 erp 活索引 20,416 文件代码图（只对既有索引写 resource-deps 图）。
- 不修改 `packages/kms-*` 查询服务接线；不改动 `analyzed/erp-codegraph/` 除 `resourceDependencies` 之外的 12 个集合文件（`calls`/`symbols`/`dependencies` 等）及其 manifest/indexes 条目。
- 不解析 Java/XPL 源码、不调用 LLM、不把 `resourceDependencies` 当 measured Java 调用边。

## Task Route

- Type: `implementation-only change`（跨仓平台命令触发 + 数据面摄入 + 报告）
- Owner Docs: `docs/architecture/knowledge-query.md`（新增「Nop-Code Resource Dependencies」段，现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit §2.5(b)、§6 E-7；assessment K-2

## Infrastructure And Config Prereqs

- Node >= 25；Java（既有 shaded `nop-code.jar` CLI 实测可启动）；无新依赖；无端口/密钥。
- CLI 路径（钉死）：`/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar`（禁用 quarkus-run.jar）
- DB（钉死）：`jdbc:h2:file:/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db`（写触发，属 erp `_tmp/` 索引工作区，非 committed 源码）
- 执行日志与导出目录：`_tmp/wi7-resource-deps/`（KMS 仓 gitignored，不提交）
- verify 键 → 真实命令绑定：
  - `resource-deps-trigger` = `java -jar /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar --db "jdbc:h2:file:/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db" resource-deps --index-id nop-app-erp`（断言 `edgeCount>0`、无 `no-model-configs`）
  - `resource-deps-export` = `java -jar /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar --db "jdbc:h2:file:/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db" --artifact-root _tmp/wi7-resource-deps/artifacts export --index-id nop-app-erp --split --collections resourceDependencies` + 断言 `resourceDependencies.ndjson` 非空行数等于 manifest.rows
  - `ingest-resource-deps` = `node tools/ingest-resource-deps.mjs --artifact-dir <export-dir>`（pipeline 唯一写入 `analyzed/` 的路径；逐字节保留其余 12 集合文件与 manifest/indexes 条目，仅更新 `resourceDependencies` 行与 sha256）
  - `edge-report` = `node tools/wi7-resource-deps-report.mjs`（读 `analyzed/erp-codegraph/resourceDependencies.ndjson` + `git -C /Volumes/data2/app/nop-app-erp ls-files`，输出按 `edgeType` 分布与 `DELTA_OVERRIDE` vs 32 delta 逐条归因，恒 exit 0 并如实报告偏差）
  - `kq-tests` = `pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1350-wi7-resource-deps-plan.md`

## Phase 1 — 适配器核查与 `resource-deps` 写触发

Targets: `_tmp/wi7-resource-deps/`（运行日志）, `docs/analysis/2026-12-27-1350-resource-deps-report.md`（执行证据段）
Skill: none

- [x] Add: 实测确认 `collectRegisteredSuffixes()` + `ModelAdapterRegistry.getAllSupportedFileTypes()` 覆盖 `.orm.xml/.xbiz/.xmeta/.view.xml/.page.yaml/.flux.yaml`；运行 `resource-deps --index-id nop-app-erp`，记录 `edgeCount` 与 `graphFingerprint`，失败（含 `no-model-configs` 零行）即停并如实报告，不用 `--force` 粉饰。
- [x] Proof: `resource-deps-trigger` exit 0 且 `edgeCount > 0`，日志无 `no-model-configs`。
Exit Criteria:
- [x] 写触发成功且边数非零；entropy 源码零改动。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — split 导出与单集合增量 pipeline 摄入

Targets: `tools/ingest-resource-deps.mjs`, `tools/tests/ingest-resource-deps.test.mjs`, `analyzed/erp-codegraph/resourceDependencies.ndjson`, `analyzed/erp-codegraph/manifest.json`, `analyzed/erp-codegraph/indexes.json`
Skill: none

- [x] Add: `--artifact-root _tmp/wi7-resource-deps/artifacts` 执行 `export --split --collections resourceDependencies`；新增确定性 pipeline 工具 `tools/ingest-resource-deps.mjs`（+ 单测 `tools/tests/ingest-resource-deps.test.mjs`）只替换 `analyzed/erp-codegraph/resourceDependencies.ndjson` 及其在 `manifest.json`/`indexes.json` 中的 `rows`/`sha256`/`manifestRows` 条目，逐字节保留其余 12 个集合文件与对应条目；断言新行数 = 导出 manifest.rows > 0。
- [x] Proof: `resource-deps-export` / `ingest-resource-deps` exit 0；manifest 与实际字节一致。
Exit Criteria:
- [x] `resourceDependencies.ndjson` 非空并落 `analyzed/erp-codegraph/`，其余 12 集合文件与 manifest/indexes 条目逐字节零破坏。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — `edgeType` 分布与 `DELTA_OVERRIDE` 归因报告

Targets: `tools/wi7-resource-deps-report.mjs`, `docs/analysis/2026-12-27-1350-resource-deps-report.md`
Skill: none

- [x] Add: `tools/wi7-resource-deps-report.mjs` 确定性输出按 `edgeType` 分布（含七型词表与未知型单列）及 `DELTA_OVERRIDE` 边与 ERP 32 个 `_delta` 文件的逐条对应/缺口归因；落报告 md（含命令、计数、偏差逐条解释、epistemic 标注）。
- [x] Proof: `edge-report` exit 0 且分布计数与 ndjson 重算一致；`DELTA_OVERRIDE` 与 32 的差值逐文件有归因，不硬编码相等。
Exit Criteria:
- [x] E-7 验收三项（非 0 / 分布入报告 / DELTA_OVERRIDE 对应 32 有逐条归因）全部满足或如实登记偏差。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — owner doc 与回归

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Fix: owner doc 新增「Nop-Code Resource Dependencies」段（现在时，登记该数据面来源、七型边词表、与 `nop_resource_edges` 的边界）；当日 log 追加含 record-note 评估（bug note / lesson）。
Exit Criteria:
- [x] `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0；entropy 源码与 ERP committed 源码零改动。
- [x] owner doc 与日志对齐；触发/摄入/归因数字如实记录。

## Execution

- Executor:
- Executor: exec-wi7

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1350-wi7-resource-deps-plan-2-f544c1ad to review-wi7
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-1350-wi7-resource-deps-plan-2-f544c1ad

## Verification

- pass resource-deps-trigger wi7-trigger-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass resource-deps-export wi7-export-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass ingest-resource-deps wi7-ingest-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass edge-report wi7-report-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass kq-tests wi7-kq-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass doc-checks wi7-doc-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- pass plan-status-check wi7-status-1 exit=0 payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348
- payload b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348 base=e5cbbacb481b2f36b9649bb9ddd61b4772cac450 paths=["docs/analysis/2026-12-27-1350-resource-deps-report.md","docs/architecture/knowledge-query.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1350-wi7-resource-deps-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","tools/ingest-resource-deps.mjs","tools/tests/ingest-resource-deps.test.mjs","tools/wi7-resource-deps-report.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1350-wi7-resource-deps-plan-1-4b9e27c5 to audit-wi7
- accepted #audit-r1-2026-12-27-1350-wi7-resource-deps-plan-1-4b9e27c5: independent closure audit PASS — trigger verified from recorded payload edgeCount=29673 + graphFingerprint=780aa5f08b0b832a6db80b1cc9c67f5a3ba96adf240a394af5fe5d5fbdfb472e and zero no-model-configs in full 32,955-line trigger log (not re-executed, ~30 min); export, ingest (+ --verify and 6/6 unit tests), edge-report, kq-tests (808/797 pass/11 skip/0 fail), doc-checks and plan-status-check all re-run exit 0; fresh export 29,673 rows sha256 2eb13897bbff9144fec1bdf79842a47166d5ced1305b5161d726b2edab212d7b byte-identical to analyzed/erp-codegraph/resourceDependencies.ndjson; direct ndjson recount confirms BIZ_REF 15383 / LOADER_REF 10141 / INCLUDE 3935 / ORM_REF 210 / DELTA_OVERRIDE 4 / FLOW 0 / EXPR_REF 0, heuristic=false for all 29,673; DELTA_OVERRIDE 4 vs 32 committed delta files honestly reported as deviation (2 distinct VFS coordinates × 2 physical src/main/resources + target/classes copies, all resolved=false/base absent; 30 uncovered = 28 .beans.xml + 2 .xlib outside collectRegisteredSuffixes, no hardcoded equality or fabricated edges); 12 other collection files plus manifest/indexes entries byte-preserved 12/12, analyzed/ written only by pipeline tool, entropy/ERP committed source untouched, owner doc now-tense, all Phase checkboxes [x], - Executor: exec-wi7, log entry and record-note evaluation present; no parallel-session files staged or committed; payload=b3f6bf066b4782c49f7a9f15217ad620da7bcc65bed60b45148efe75e64ce348 ownership=whole-files #audit-r1-2026-12-27-1350-wi7-resource-deps-plan-1-4b9e27c5

## Deferred But Adjudicated

### `resourceDependencies` 进入 `packages/kms-search` 图导航与 impact

- Classification: `watch-only residual`
- Why Not Blocking Closure: E-7 验收的是触发、导出、摄入与分布报告；把新数据面接进查询服务图/影响面属独立契约面，不在本 plan 范围。
- Successor Required: `no`
