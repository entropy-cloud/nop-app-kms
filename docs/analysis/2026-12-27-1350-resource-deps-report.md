# 2026-12-27-1350 nop-code `resource-deps` 实测与摄入报告（M2-WI7，audit E-7）

> Plan: `docs/plans/erp-change-impact/2026-12-27-1350-wi7-resource-deps-plan.md`
> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.5(b)、§6 E-7
> Data plane: `analyzed/erp-codegraph/resourceDependencies.ndjson`（29,673 行，sha256 `2eb13897bbff9144fec1bdf79842a47166d5ced1305b5161d726b2edab212d7b`）
> Epistemic: 全部计数为 `measured`（nop-code CLI 实测导出，未解析 Java/XPL 源码，未调用 LLM）；`DELTA_OVERRIDE` 偏差归因与 XPL 适配失败边界如实登记，不做启发式补全。

## 1. 执行证据（真实命令与回执）

| 步骤 | 命令 | 结果 |
| --- | --- | --- |
| 适配器核查 | 读 `entropy:nop-code/nop-code-service/src/main/resources/_vfs/nop/code/beans/app-service.beans.xml:20-37` 与五个 `getSupportedFileTypes()` | `ModelAdapterRegistry` 装配 `OrmModelAdapter(orm.xml)`、`XMetaModelAdapter(xmeta)`、`XBizModelAdapter(xbiz)`、`ViewModelAdapter(view.xml)`、`PageModelAdapter(page.yaml, flux.yaml)` |
| 写触发 | `java -jar /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-code/nop-code-cli/target/nop-code.jar --db "jdbc:h2:file:/Volumes/data2/app/nop-app-erp/_tmp/nop-code-db/db" resource-deps --index-id nop-app-erp` | exit 0（约 30 分钟）；`{"command":"resource-deps","indexId":"nop-app-erp","rootPath":"file:/Volumes/data2/app/nop-app-erp","edgeCount":29673,"graphFingerprint":"780aa5f08b0b832a6db80b1cc9c67f5a3ba96adf240a394af5fe5d5fbdfb472e"}`；日志无 `no-model-configs`，未使用 `--force`；完整日志 `_tmp/wi7-resource-deps/resource-deps-trigger.log` |
| split 导出 | 同 CLI `--artifact-root _tmp/wi7-resource-deps/artifacts export --index-id nop-app-erp --split --collections resourceDependencies` | exit 0；`_tmp/wi7-resource-deps/artifacts/nop-app-erp-1798353339537/manifest.json` 记 `rows=29673`，`resourceDependencies.ndjson` 29,673 行 / 12,716,418 字节 |
| 增量摄入 | `node tools/ingest-resource-deps.mjs --artifact-dir <export-dir> --out analyzed/erp-codegraph` | exit 0；29,673 行 sha256 `2eb13897…`；`--verify` exit 0（13 集合一致）；摄入前后逐字节 sha256 核对其余 12 集合文件 12/12 未变 |
| 报告回放 | `node tools/wi7-resource-deps-report.mjs` | exit 0；分布计数与 ndjson 重算一致，偏差如实上报 |

触发日志含 763 条 `WARN`：`561 nop.warn.code.resource-index.load-failed`（资源加载失败自环 `LOADER_REF`，与 `extractorId=load-failure` 的 561 条一致）、`36 adapt-failed` + `36 orm-ref-failed`（均因 nop-code.jar 缺 `io.nop.wf.core.support.ApprovalFlowHelper` 类导致 XPL 编译失败，另含 `nop.orm.*` / `load-slow` 等启动告警）。这些是平台 CLI 的类路径边界，不是 KMS 改写真值；对应 xbiz 的 `BIZ_REF` 提取受影响，报告中按实测口径保留。

## 2. `edgeType` 分布（29,673 条）

七型词表（未知型单列，本实测未知型 0）：

| `edgeType` | 行数 | `resolved=true` | `heuristic=true` | 说明 |
| --- | ---: | ---: | ---: | --- |
| `BIZ_REF` | 15,383 | 15,377 | 0 | 主要来自 `flux-view-v1` (16,937 边含 unresolved 6 与 `INCLUDE` 等) 的业务动作引用 |
| `LOADER_REF` | 10,141 | 9,580 | 0 | `resource-dep-index-v1` 9,584 + `load-failure` 自环 561（其中 561 条 `resolved=false`） |
| `INCLUDE` | 3,935 | 1,558 | 0 | `xlib-ref-v1` 2,375 等资源包含边 |
| `ORM_REF` | 210 | 0 | 0 | 全部 `extractorId=orm-ref-unresolved`，受 XPL 类路径限制 |
| `DELTA_OVERRIDE` | 4 | 0 | 0 | 详见 §3，与 ERP 32 个 delta 文件存在显著偏差 |
| `FLOW` | 0 | 0 | 0 | 本实测未产出 |
| `EXPR_REF` | 0 | 0 | 0 | 本实测未产出 |
| 未知型 | 0 | — | — | 全部边落在七型词表内 |

`deltaLayer` 分布：`base` 29,665、`default` 8。所有 29,673 条 `heuristic=false`（平台侧非提取器事实按 `false` 落库，不代表每条都已解析）。

## 3. `DELTA_OVERRIDE` vs ERP 32 个 `_delta` 文件：逐条归因

真值来源：`git -C /Volumes/data2/app/nop-app-erp ls-files '*/_delta/*'` 排除 `_dump/` → **32 个 committed delta 文件**（28 个 `.beans.xml` 测试层 + 2 个 `.view.xml` 生产层 + 2 个 `.xlib` 生产层，与审计 M8 口径一致）。

实测 `DELTA_OVERRIDE` 边 **4 条**，来自 **2 个不同 VFS 相对路径**（每条在 `src/main/resources/_vfs` 与 `target/classes/_vfs` 各出现一次，故 4 条原始边 / 2 个 distinct VFS 路径）：

| # | `fromPath` | `toPath` | `resolved` | 归因 |
| --- | --- | --- | --- | --- |
| 0 | `.../app-erp-all/src/main/resources/_vfs/_delta/default/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml` | `.../app-erp-all/src/main/resources/_vfs/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml` | `false` | 命中 committed 文件 `app-erp-all/src/main/resources/_vfs/_delta/default/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml`；base 在当前 VFS 不存在 |
| 1 | `.../app-erp-all/src/main/resources/_vfs/_delta/default/nop/auth/pages/NopAuthSession/NopAuthSession.view.xml` | `.../app-erp-all/src/main/resources/_vfs/nop/auth/pages/NopAuthSession/NopAuthSession.view.xml` | `false` | 命中 committed 文件同名 view delta；base 在当前 VFS 不存在 |
| 2 | `.../app-erp-all/target/classes/_vfs/_delta/default/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml` | `.../app-erp-all/target/classes/_vfs/nop/auth/pages/NopAuthOpLog/NopAuthOpLog.view.xml` | `false` | 同 VFS 坐标的编译产物副本（不计入 committed delta 真值） |
| 3 | `.../app-erp-all/target/classes/_vfs/_delta/default/nop/auth/pages/NopAuthSession/NopAuthSession.view.xml` | `.../app-erp-all/target/classes/_vfs/nop/auth/pages/NopAuthSession/NopAuthSession.view.xml` | `false` | 同上编译产物副本 |

**偏差结论（不硬编码相等）**：`DELTA_OVERRIDE` 边数 4 ≠ committed delta 文件数 32；按 VFS 坐标归并后覆盖 2/32，缺口 30 个文件、0 条无对应 committed 文件的边。30 个缺口逐文件归因见 `tools/wi7-resource-deps-report.mjs --format text` 的 per-committed-file 清单，统一分类为 **`outside-collectRegisteredSuffixes`**：

- 28 个 `.beans.xml`（18 个 `default` 层、10 个 `test-*-delta` 层）：`beans.xml` 不是 `ResourceDependencyIndexService.collectRegisteredSuffixes()` 注册的 model fileType，也不是 `ModelAdapterRegistry` 五个适配器支持的后缀，因此 `collectModelResources()` 的路径枚举不会访问这些文件，自然不产 `DELTA_OVERRIDE` 边。
- 2 个 `.xlib`（均在 `default` 层：`app-erp-all/src/main/resources/_vfs/_delta/default/erp/xlib/erp-page-lib.xlib`、`.../nop/web/xlib/flux-control.xlib`）：`xlib` 同样不在注册后缀内。
- 2 个已覆盖的 `.view.xml` 均落在 `ViewModelAdapter(view.xml)` 支持后缀内；其 `DELTA_OVERRIDE` 的 `resolved=false` 是因为 reconstructed base 路径在当前 `file:` VFS 中不存在（审计 §Nop Resource Index 已记录 `_delta/default/nop/auth/pages/...` 属平台侧 base 缺席的同类现象）。

因此审计 E-7 的「`DELTA_OVERRIDE` 数与 erp 的 32 个 delta 文件对得上」在本实测口径下**未成立**，真实值 4（2 个 distinct committed VFS 坐标 × 2 个物理副本）与 32 的差值由上述 30 个非注册后缀文件逐条解释；这是 nop-code 平台采集后缀范围的既有边界，未修改 entropy 源码、未伪造边以凑齐 32。

## 4. 数据面契约与边界

- `analyzed/erp-codegraph/manifest.json` 仍为 13 集合；仅 `resourceDependencies` 的 `rows` 从 0 改为 29,673，`indexes.json` 对应 `rows`/`manifestRows`/`sha256` 同步更新；其余 12 集合文件及 manifest/indexes 条目逐字节保留（摄入前后 sha256 12/12 一致）。
- `tools/ingest-resource-deps.mjs` 是唯一允许写入 `analyzed/erp-codegraph/resourceDependencies.ndjson` / `manifest.json` / `indexes.json` 的 pipeline 工具；空导出或行数不匹配 fail-loud，不静默清空既有数据面。全量重建仍由 `tools/ingest-code-export.mjs` 负责（它依赖 `rows.symbols`，不适用于单集合增量）。
- 本数据面是离线分析输入，`analyzed/erp-codegraph/` 声明的 `nop-code-export` 契约与 `packages/kms-search` 的 `nop_resource_edges`（`path-list` 粒度的路径清单图）保持边界分离：后者由 `nop-resources.ts` 从 `_vfs` 路径清单推导，不解析 DSL 内容；`resourceDependencies` 是 nop-code 平台提取的符号/依赖边集合，不进入 `packages/kms-search` 图导航或 impact（见 plan Deferred）。
