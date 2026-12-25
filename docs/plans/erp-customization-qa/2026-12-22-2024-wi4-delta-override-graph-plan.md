---
status: active
mission: erp-customization-qa
work-item: C1-WI4
verify: [test, typecheck, doc-refs, doc-timeliness]
---

# 2026-12-22-2024-wi4-delta-override-graph-plan 启用 delta-override 图（C1-WI4）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C1-WI4；定制面普查 `docs/analysis/2026-12-22-2005-erp-customization-surface-census.md` §2/§4
> Related: `docs/plans/nop-platform-knowledge-governance/2026-12-18-wi4-nop-resource-index-plan.md`（nop-resource 图与 collector 的前序交付）

## Current Baseline

- `tools/knowledge-query/src/nop-resources.ts` 的 collector 只接受**单个** VFS 根（`IngestNopResourcesInput.vfsRoot?: string`，`collectPathListResources(vfsRoot: string)`）；delta→base 配对在同一次遍历的 `resources` Map 内完成，因此 delta 与 base 必须落在**同一个根**下才能连边。
- `tools/knowledge-query/index.ts:540-552` 的 build 路径读取 `nop-resources.vfs-root`（`(config as any)['nop-resources']?.['vfs-root']`），非空才调用 `ingestNopResources`；`config.default.yaml` **没有** `nop-resources` 段，`AppConfig`（`src/types.ts:191`）也没有对应类型。空数组 `[]` 在 JS 中为真值，`if (nopVfsRoot)` 会把空数组当作已配置。
- `tools/knowledge-query/src/graph.ts:455-465` 的 `loadConfigGraph(config)` 在 `config.domain.conceptMap.enabled` 为假值时直接返回 `null`；`/v1/graph` 导航（`rpcGraph`，`src/http.ts:1173`）与 guidance 图消费者因此拿到 503/空图，即使 nop 表已建好。
- 包级验证基线（2026-12-22 实测）：`pnpm -C tools/knowledge-query test` exit=0（761 tests / 751 pass / 0 fail / 10 skipped），`pnpm -C tools/knowledge-query run typecheck` exit=0。这是基线修复 commit `6e9d8b6`（2026-12-22）之后的数字：修复前 HEAD 有 golden/traceability 两处 `knowledgeObjects.configured` 合同漂移，以及 runtime-capture 测试引用缺失导出。`pnpm -C tools/knowledge-query run lint` 仍为红（411 errors，多为既有 `db` deprecated 用法），属仓库既有状态，因此 lint **不是**本计划的 verify key。
- erp checkout `/Volumes/data2/app/nop-app-erp`（2026-12-22 只读实测，`ERP_DIR` 可覆盖；口径见下）：
  - `_vfs` 目录 **114** 个（`node -e "require('node:fs').globSync('/Volumes/data2/app/nop-app-erp/**/_vfs',{exclude:p=>['target','node_modules','_dump','.git'].some(s=>p.split('/').includes(s))}).length"` → 114；不排除任何目录同一命令为 227，其中 113 个在 `target/` 下，所以“114”必须带排除口径）；
  - 这些根下的 VFS 文件：物理 **4703** 个，按 VFS 相对路径去重后 **4626** 个（25 个路径在多根重复、共多出 77 份副本）；
  - `_delta/` 唯一路径 **16** 个，其中 **11** 个能配对到同 checkout 内的基线资源（例：`_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml` → `erp/hr/beans/app-service.beans.xml`），5 个未配对（4 个的 base 属 nop-entropy 平台资源，另 1 个 `_delta/default/erp/xlib/erp-page-lib.xlib` 的 base 不在任何本地 checkout 内）；
  - `app.module.yaml` **0** 个（上述 114 个根内 find 实测）。
- 平台基线：`/Volumes/data2/app/nop-entropy` 下 `find . -name app.module.yaml -not -path "*/target/*" -not -path "*/node_modules/*"` 得 **7** 个清单（含 `_tmp`/test 资源），`grep -rl dependsOn --include=app.module.yaml` 得 **0** 个。因此 `nop-module-dep` 边在真实语料上没有数据来源（见 `## Deferred But Adjudicated`）。
- 图导航本身已在前序 roadmap 用 fixture 证明（`tests/graph.test.ts:457-548`、`tests/walk.test.ts:85-136` 覆盖 module → delta → base 的冷遍历）；本工作项缺的是**真实语料的多根采集 + 配置 + 服务面激活 + erp 实证**。

## Goals

- `nop-resources.vfs-root` 支持一个或多个 VFS 根（字符串或数组，条目可为 glob），把 erp checkout 的 114 个 `_vfs` 树表达成一条可维护的配置。
- 多根采集合并为同一 VFS namespace：同名资源按配置顺序先到先得，delta→base 配对在全部根收集完成后进行（跨根配对）。
- 为 erp 语料提供可复现的配置 `tools/knowledge-query/config.erp.yaml`，并在 owner doc 写清启用方式与口径。
- 让 nop 图在 `domain.conceptMap` 关闭时也能被 `/v1/graph` 服务（nop 图是独立平台结构，不应被概念图开关静默吞噬）。
- 用真实 erp checkout 证明 delta 资源节点可经 `nop-delta-override` 导航到基线资源节点，并把实测计数记录下来。
- 记录 `nop-module-dep` 在真实语料上的数据缺口、证据与后继归属（WI9 的 Maven 依赖 DAG）。

## Non-Goals

- 不读取任何 XDSL 内容（`.view.xml` / `.xbiz` / `.xmeta` / `.orm.xml` / `.flux.json` 一律不打开；只读路径与 `app.module.yaml` 清单）。
- 不从 Maven `pom.xml` 推导模块依赖（那是 WI9 的模块依赖 DAG 范围），不伪造或写入 erp checkout。
- 不做 WI5 的 config/字典/凭证模板 ingest、WI6 的 beans/xlib/task/biz-action ingest。
- 不建模 `_tenant/` 层（erp 当前 0 个文件；`classifyVfsPath` 只识别 `_delta`，作为残留记入 Deferred）。
- 不修复 411 个既有 lint 错误（仓库既有基线，见 Current Baseline）；不重建完整 analyzed 语料、不写入 `analyzed/`。
- 不改 `_dump/` 生成的影子 VFS，也不把 `_dump/nop-app` 当数据源。

## Task Route

- Type: `implementation-only change`（collector 输入面 + 配置 + served graph 解耦；无公共 REST 契约变化，端点形状不变）
- Owner Docs: `docs/architecture/knowledge-query.md`（§ Nop Resource Index 在 Phase 4 更新）；参考 `docs/design/nop-platform-knowledge-governance-design.md` §2.5（只读，契约不变）
- Skill Selection Basis: 无专门技能适用；走标准 plan → 独立 draft review → 独立执行 → 独立 closure audit 流程（`docs/age-guides/plan-authoring-and-execution.md`）。

## Infrastructure And Config Prereqs

- Node >= 25（`node -v` 实测 v25.3.0）+ pnpm 已安装；`tools/knowledge-query/node_modules` 已存在。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖）；Phase 3 的实证需要它存在，缺失时该测试 skip 而不是失败。
- 无需端口、数据库、模型端；不启动服务、不做全量索引重建。
- Verification-key bindings（命令取自 `docs/context/project-context.md`）：

| Key | Command |
| --- | --- |
| `test` | `pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 多根 VFS 联合采集（collector）

Targets: `tools/knowledge-query/src/nop-resources.ts`, `tools/knowledge-query/tests/nop-resources.test.ts`
Skill: none

- [x] (Fix) 输入面：`IngestNopResourcesInput.vfsRoot?: string | string[]`；`collectPathListResources(vfsRoot: string | string[])` 保持单字符串兼容。新增导出的 `normalizeVfsRoots(value: unknown): string[]`：只保留非空字符串（trim 后非空），其余条目忽略，返回去重后的稳定顺序。
- [x] (Add) 导出的根展开函数 `expandVfsRoots(entries: string[]): string[]`：条目含 glob 元字符（`* ? [ ] { }`）时用 `node:fs` 的 `globSync` 展开为目录并按路径排序去重；展开时排除任意路径段为 `target` / `node_modules` / `_dump` / `.git` 的路径。无元字符的条目原样保留（不要求存在，保持现有静默降级契约）。`collectPathListResources` 在遍历前调用它（call site 固定在这一处，测试直接调用导出的两个纯函数）。
- [x] (Add) 多根合并语义：逐个根遍历后汇入同一 `resources`/`edges` Map（`vfsPath` 为 id），**先配置的根优先**（`if (!resources.has(id))` 才写入）；delta→base 配对与 module containment 边在所有根收集完成后的第二遍进行，因此可跨根连边。
- [x] (Decision) 根顺序 = 优先级：erp 根放在平台根之前时 erp 覆盖平台同名资源（与 VFS overlay 直觉一致）；反过来配置则平台优先。理由：Map 去重必须有一个确定顺序，显式“先到先得”比隐式“后到覆盖”更容易从配置读出行为。残留风险：同名资源不保留来源根信息（path-list 粒度不引入新列）。
- [x] (Decision) 空输入不写表：`collectPathListResources` 在 normalize 后为空时抛出既有语义的错误（`requires vfsRoot`）；条目非空但 glob 展开为 0 个目录时抛出 `no VFS roots matched: <entries>`；根存在但收集到 0 个资源时 `ingestNopResources` 抛出 `no VFS resources collected under: <roots>`，**任何**空集合都在 `replaceNopResources` 之前失败，绝不用空集清空已有图（不只空输入与 glob 零匹配）。备选（静默清空/静默保留）被拒绝：配置路径写错时两种都不可观测。
- [x] (Add) 测试（`tests/nop-resources.test.ts`）：双根 fixture（delta 在根 A、base 在根 B）→ 产生跨根 `nop-delta-override` 边；glob 展开包含两个模块 `_vfs` 且排除 `target`/`_dump`；`normalizeVfsRoots` 的 undefined/空串/空数组/混合数组用例；空输入与零匹配均抛错且 sink 未被调用；单字符串调用与旧断言完全一致；重复根不产生重复行（幂等）；DSL 哨兵内容仍不泄漏进任何行。
- [x] (Proof) `node --test tools/knowledge-query/tests/nop-resources.test.ts` 通过（从仓库根运行，Node 原生类型剥离）。

Exit Criteria:

- [x] 跨根 delta→base 配对由测试证明：根 A 的 delta 节点与根 B 的 base 节点之间存在 `nop-delta-override` 边，单根旧行为不变。
- [x] glob 条目能表达 erp 的 `module-*/**/_vfs` 结构且排除生成目录；空输入/零匹配时 sink 零写入（不静默清表）。
- [x] No owner-doc update required at this phase（Phase 4 统一更新 `docs/architecture/knowledge-query.md`）。
- [x] No log entry required（决策已记录在 plan 正文）。

## Phase 2 — 配置面与 served graph 激活

Targets: `tools/knowledge-query/config.default.yaml`, `tools/knowledge-query/config.erp.yaml`（新增）, `tools/knowledge-query/src/types.ts`, `tools/knowledge-query/src/config.ts`, `tools/knowledge-query/index.ts`, `tools/knowledge-query/src/graph.ts`, `tools/knowledge-query/tests/config.test.ts`, `tools/knowledge-query/tests/graph.test.ts`, `tools/knowledge-query/tests/nop-resources.test.ts`
Skill: none

- [x] (Add) `src/types.ts`：`NopResourcesConfig { 'vfs-root'?: string | string[] }` 与 `AppConfig['nop-resources']?: NopResourcesConfig`（去掉 `index.ts` 里的 `as any` 读取）。
- [x] (Add) `config.default.yaml`：新增 `nop-resources` 段，`vfs-root: []`，注释说明“一个或多个 VFS 根，条目可为 glob；glob 展开排除 target/node_modules/_dump/.git；空表示 nop 图关闭（表保持为空）”。
- [x] (Add) `config.erp.yaml`（新文件）：erp 语料配置，使用 block 列表并给条目加引号（`- "${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/**/_vfs"`，裸写 `[${...}/**/_vfs]` 是非法 YAML）；注释给出可选的第二个平台根 `- "${ENTROPY_DIR:-/Volumes/data2/app/nop-entropy}/**/_vfs"`（用于配对 base 属于 nop-entropy 的 delta），并说明本文件 deep-merge 在 `config.default.yaml` 之上。
- [x] (Fix) `src/config.ts` 的 `validateConfig`：`nop-resources` 若存在必须是对象，`vfs-root` 必须是字符串或字符串数组，否则抛 `ConfigError`（不让非字符串条目流到 `.includes`/`String()`）。
- [x] (Fix) `index.ts`：用 `normalizeVfsRoots` 规范化并过滤空条目后再判定是否采集（空数组不再被当成已配置）；日志输出根数量与 `ingestNopResources` 返回的 node/edge 计数。
- [x] (Fix) `graph.ts` 的 `loadConfigGraph`：先加载 nop 图；`cfg?.enabled !== true`（与文档语义一致，不用真值判断）时返回 nop 图（没有 nop 数据则仍返回 `null`，保持 503 降级）；启用时维持现有 `mergeGraphs(概念图, nop 图)` 行为。
- [x] (Decision) 解耦同时作用于 `/v1/graph`（`rpcGraph`，`http.ts:1173`）与 guidance 图消费者（`graphRelatedForQuery`/`graphDigForQuery`/`graphSeedDocs`，经 `graph.ts:483` 同一入口；`queryGraphContext` 的 glossary 分支 `graph.ts:508-517` 也会在 conceptMap 关闭时看到 nop 图）。备选“只解耦 rpcGraph”被拒绝：同一数据源在不同消费者下行为不一致更难解释。残留风险：conceptMap 关闭时 `/v1/graph` 由 503 变为返回 nop 节点，且 guidance 的 glossary 匹配分支可能被 nop 节点标签命中（有意行为变化，测试固定）。
- [x] (Add) 测试：`config.test.ts` 断言默认配置的 `nop-resources.vfs-root` 为空数组、`config.erp.yaml` deep-merge 后按 `${ERP_DIR}` 正确插值（含默认值分支）、非法 `vfs-root` 值被 `ConfigError` 拒绝；`graph.test.ts` 断言 conceptMap 关闭 + nop 表存在时 `loadConfigGraph` 返回含 `nop-resource` 节点的图，conceptMap 关闭且无 nop 表时仍为 `null`（旧行为不回归）；`nop-resources.test.ts` 覆盖 `normalizeVfsRoots`，证明 `index.ts` 的接线不会退化为 `String(array)` 或把 `[]` 当真值。
- [x] (Proof) `node --test tools/knowledge-query/tests/config.test.ts tools/knowledge-query/tests/graph.test.ts tools/knowledge-query/tests/nop-resources.test.ts` 与 `pnpm -C tools/knowledge-query run typecheck` 通过。

Exit Criteria:

- [x] conceptMap 关闭时 `/v1/graph` 的导航数据源仍能拿到 nop 图（测试证明），conceptMap 开启时行为与今天一致（合并、去重规则不变）。
- [x] 空 `vfs-root` 不触发采集；`config.erp.yaml` 一条 glob 即可表达 erp checkout 的 VFS 树；非法配置值在启动时被拒绝。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — erp 真实语料导航验收

Targets: `tools/knowledge-query/tests/nop-resources.test.ts`（env 门控集成测试）
Skill: none

- [x] (Add) `ERP_VFS_PROOF=1` 门控测试：默认 skip（保持单测套件 hermetic）；启用时用 `loadConfig({ userConfig: <package>/config.erp.yaml, env: { ...process.env, ERP_DIR } })` 取根，`ingestNopResources` 写入临时 `Store`，`loadNopResourceGraph` 载入图，`graphPath` 从 `nop-resource:_delta/test-hr-delta/erp/hr/beans/app-service.beans.xml` 导航到 `nop-resource:erp/hr/beans/app-service.beans.xml`（显式 `maxHops`/`limit`），断言路径边含 `nop-delta-override`；并断言可配对的 delta 节点数下限（`>= 10`，当前 11），防止退化成 1 对也通过。用 `t.diagnostic` 输出非 module 资源数（应等于 4626；module 节点也是 resource 行，总计约 5950）、边数、delta 节点数、按 edge kind 的计数。
- [x] (Add) 同一测试内记录 `nop-module-dep` 的实测值（当前应为 0）与原因（erp checkout 无 `app.module.yaml`），不把它写成通过/失败断言（数据变化时由人工重估，避免把语料事实固化成假阴性）。
- [x] (Decision) 不把真实 checkout 断言写进默认套件：外部 checkout 的漂移不应让 `pnpm test` 变红；门控测试是“可重跑的验收”，计划里记录本次运行输出即为证据。
- [x] (Proof) `ERP_VFS_PROOF=1 node --test tools/knowledge-query/tests/nop-resources.test.ts` 通过，并记录 diagnostics（期望：唯一资源 4626、delta 唯一路径 16、可配对 >= 10、`nop-module-dep` 0）。
- [x] (Proof) 不带环境变量运行同一测试文件，证明门控测试 skip 且其余用例通过。

Exit Criteria:

- [x] 真实 erp checkout 上的 delta 点可从基线资源导航到（`graphPath` 返回含 `nop-delta-override` 的路径），计数已记录在 `## Verification`。
- [x] `nop-module-dep` 的 0 值有证据与解释，后继归属已登记（见 `## Deferred But Adjudicated`）。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — Owner docs、全量验证与闭环准备

Targets: `docs/architecture/knowledge-query.md`, `docs/logs/2026/12-22.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Add) 更新 `docs/architecture/knowledge-query.md` § Nop Resource Index：多根 union 语义与根优先级、glob 条目及排除目录、空输入不写表的规则、`nop-resources.vfs-root` 配置键与 `config.erp.yaml`、nop 图独立于 `domain.conceptMap` 的服务面、erp 实测口径（114 根 / 4626 唯一文件 / 16 delta / 11 配对）与 `nop-module-dep` 数据缺口（指向 WI9）。当前时态，不写历史叙述。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C1-WI4 tick）、`docs/logs/2026/12-22.md`（闭环条目）、`docs/architecture/knowledge-query.md`、`tools/knowledge-query/config.default.yaml`、`tools/knowledge-query/config.erp.yaml`、`tools/knowledge-query/index.ts`、`tools/knowledge-query/src/{nop-resources,graph,types,config}.ts`、`tools/knowledge-query/tests/{nop-resources,graph,config}.test.ts`。顺序固定：closure audit 通过 → coordinator tick roadmap（`plan-authoring-and-execution.md` §When Closing 第 9 条）→ 最终 `--snapshot` 在 tick 之后运行并记录 payload 行。日志是 `docs/logs/` 共享面：本次快照时该文件确含其他会话未提交条目，按 `roadmap-goal-execution.md` 的 shared-surface 规则**日志不进入本次 payload**（条目保留在工作区，由后续提交者带上）；除此以外路径集如上。`commit-plan.mjs` 的 changed-path 校验只针对显式 paths，故排除共享日志不产生 mixed ownership。
- [x] (Proof) 快照前完成全部 payload 内容（Phase 勾选、roadmap tick、log、owner doc），然后按 `docs/age-guides/roadmap-goal-execution.md` 的 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行。
- [x] (Proof) 运行全部 verify keys 并在 `## Verification` 记录 pass 行：`test`、`typecheck`、`doc-refs`、`doc-timeliness`（真实命令见上表）。
- [x] (Proof) `node tools/plan-status.mjs --check docs/plans/erp-customization-qa/2026-12-22-2024-wi4-delta-override-graph-plan.md` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 结构检查通过。
- [x] (Follow-up) `nop-module-dep` 的重开触发器：erp 或平台 checkout 出现带 `dependsOn` 的 `app.module.yaml`，或 WI9 的 Maven 模块依赖 DAG 落地（届时以 Maven 边补充，不伪造清单）。

Exit Criteria:

- [x] 四个 verify key 全部 exit=0（任何 scoped 运行必须标注 scoped 并写残留风险，不得把未运行命令报绿；lint 明确不在 verify 集合内并说明原因）。
- [x] `docs/architecture/knowledge-query.md` 与交付行为一致：读者仅凭文档即可知道如何启用 erp VFS 图、图从哪些根来、以及 `nop-module-dep` 为何为空。
- [x] `docs/logs/2026/12-22.md` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi4

## Draft Review Record

- dispatch review #review-20261222-wi4-delta-1-7f3a9c21 to review-wi4
- 2026-12-22：iteration 1，共识 rejected #review-20261222-wi4-delta-1-7f3a9c21
- Reviewer findings (round 1, blocking): test unachievable on the red baseline; baseline counts not reproducible as written; index.ts wiring had no proof. Non-blocking: YAML quoting, empty-root semantics, graph consumers, deferred reopening event, Phase 3 floor, payload set, expand call site, validateConfig, truthy check, log path, `_tenant`. All addressed in the revision below.
- dispatch review #review-20261222-wi4-delta-2-4c8e1b7d to review-wi4
- 2026-12-22：iteration 2，共识 accepted #review-20261222-wi4-delta-2-4c8e1b7d

## Verification

- payload 6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c base=6e9d8b6dc40c11e8bce694ed1becd1394af1d0db paths=["docs/architecture/knowledge-query.md","docs/plans/erp-customization-qa/2026-12-22-2024-wi4-delta-override-graph-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/knowledge-query/config.default.yaml","tools/knowledge-query/config.erp.yaml","tools/knowledge-query/index.ts","tools/knowledge-query/src/config.ts","tools/knowledge-query/src/graph.ts","tools/knowledge-query/src/nop-resources.ts","tools/knowledge-query/src/types.ts","tools/knowledge-query/tests/config.test.ts","tools/knowledge-query/tests/graph.test.ts","tools/knowledge-query/tests/nop-resources.test.ts"]
- pass test 20261222-wi4-lead-test-1 exit=0 payload=6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c
- pass typecheck 20261222-wi4-lead-tc-1 exit=0 payload=6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c
- pass doc-refs 20261222-wi4-lead-docrefs-1 exit=0 payload=6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c
- pass doc-timeliness 20261222-wi4-lead-doctime-1 exit=0 payload=6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c
- scoped evidence: `ERP_VFS_PROOF=1 node --test tools/knowledge-query/tests/nop-resources.test.ts` exit=0, 15/15 pass; diagnostics 114 roots, 4626 non-module resource rows, 4636 edges (nop-resource-of 4625, nop-delta-override 11), 16 delta nodes, 11 pairable pairs, nop-module-dep 0. Without the env var: 14 pass / 1 skipped. Full suite: 771 tests / 760 pass / 0 fail / 11 skipped.
- shared-surface note: `docs/logs/2026/12-22.md` is excluded from this payload (concurrent uncommitted entries from other sessions); this plan's aggregate log entry stays in the working tree for a later committer.

## Closure

- dispatch audit #audit-r1-20261222-wi4-delta-1-b59d0e42 to audit-wi4
- accepted #audit-r1-20261222-wi4-delta-1-b59d0e42: independently re-verified against the live repo, not the plan's claims. BEHAVIOR: the 13-path diff is WI4-only (whole-file ownership) and lands multi-root VFS union with first-root-wins priority, glob expansion excluding target/node_modules/_dump/.git, refusal of every empty collection before Store.replaceNopResources, nop graph served when domain.conceptMap.enabled !== true (null/503 preserved when no nop data), index.ts length-gated normalization, validateConfig rejection, and a real erp delta->base navigation. PROOF: re-ran the gates myself: test exit=0 (771 tests / 760 pass / 0 fail / 11 skipped), typecheck exit=0, doc-refs exit=0, doc-timeliness exit=0, ERP_VFS_PROOF=1 exit=0 (15/15: 114 roots, 4626 non-module rows, 5943 total rows, 4636 edges = 4625 nop-resource-of + 11 nop-delta-override, 16 delta nodes, 11 pairable, 0 nop-module-dep; graphPath delta->base path asserted to carry a nop-delta-override edge); without the env var 14 pass / 1 skipped. PAYLOAD: re-ran the exact snapshot path set and reproduced payload=50a697def5711028a735ac6392d36f726cfa4def4be6645bd1590b137b1481f4 base=6e9d8b6dc40c11e8bce694ed1becd1394af1d0db; docs/logs exclusion is adjudicated acceptable (shared surface with other sessions' entries, recorded in the plan). DOCS: owner doc is current-tense and matches shipped behavior; roadmap C1-WI4 deliberately unticked pending coordinator. P2 (non-blocking): the aggregate log entry omits the mandatory record-note (bug-note/lesson) evaluation; carrier = docs/logs/2026/12-22.md C1-WI4 entry, coordinator follow-up. payload=50a697def5711028a735ac6392d36f726cfa4def4be6645bd1590b137b1481f4 ownership=whole-files
- dispatch audit #audit-r2-20261222-wi4-delta-1-d41f7a06 to audit-wi4
- accepted #audit-r2-20261222-wi4-delta-1-d41f7a06: re-snapshot reproduced 6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c at base 6e9d8b6 as a fixed point; the only substantive delta since round 1 is the C1-WI4 roadmap tick (substituting the pre-tick roadmap blob 30306e99391e6ee551ca4cd269e8651d3b2621b4 into the current per-path digests recomputes the round-1 payload 50a697def5711028a735ac6392d36f726cfa4def4be6645bd1590b137b1481f4, so every other payload path is byte-identical; the plan's payload/pass hash substitutions are digest-normalized receipt lines); the round-1 P2 (missing log record-note pass) is now addressed outside the payload. payload=6339d62c06518edfcdb9b9da9ed34f883161773c8d953755b0044a914bd5509c ownership=whole-files

## Deferred But Adjudicated

### nop-module-dep 边的真实语料激活

- Classification: `watch-only residual`
- Why Not Blocking Closure: 真实语料没有数据来源——erp checkout 的 `app.module.yaml` 为 0 个（114 个 VFS 根内 find 实测），nop-entropy checkout 的 7 个非 target 清单全部没有 `dependsOn` 字段（`grep -rl dependsOn` → 0）；边 kind 已注册并有 fixture 级导航测试。WI4 能交付的是多根机制与 delta-override 实证，模块依赖本身的真实数据归 WI9（Maven 依赖 DAG 无环性）。
- Successor Required: `yes`（WI9）
- Reopening event: erp 或平台 checkout 出现带 `dependsOn` 的 `app.module.yaml`，或 WI9 的 Maven 模块依赖 DAG 落地后以 Maven 边补充。

### erp checkout 内未配对的 delta 路径

- Classification: `watch-only residual`
- Why Not Blocking Closure: 5 个 delta 的 base 资源不属于 erp checkout（4 个属 nop-entropy 平台，1 个 `erp-page-lib.xlib` 的 base 不在任何本地 checkout）；把它们配对需要额外配置平台根或修正上游资源归属，不影响“delta 点可导航”的主证明（11 个真实配对）。`config.erp.yaml` 已用注释给出可选平台根。
- Successor Required: `no`
- Reopening event: `config.erp.yaml` 增加平台根后重跑 Phase 3 门控测试，或 erp checkout 新增 `erp-page-lib.xlib` 基线。

### `_tenant/` 层的 delta 建模

- Classification: `watch-only residual`
- Why Not Blocking Closure: erp checkout 当前 `_tenant/` 为 0 个文件，`classifyVfsPath` 只识别 `_delta`；tenant 覆盖语义与 delta 不同，需要单独契约。WI4 不引入未使用的新列/新边。
- Successor Required: `no`
- Reopening event: erp 或平台 checkout 出现 `_tenant/` 资源并被查询面需要时，按新契约开 WI。
