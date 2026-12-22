---
status: active
mission: standalone
work-item: local:knowledge-query-lint-cleanup
verify: [lint, test, typecheck, store-seam, doc-refs, doc-timeliness]
---

# 2026-12-23-0610-knowledge-query-lint-cleanup-plan 清零 knowledge-query lint

> Source: 用户要求“拟制计划执行，确保修复所有lint错误”；goal `goal-2f5b0c52-d306-4968-b497-0106744cb5df`
> Related: 自动修复已提交 `1f83ac3`（411 → 406）

## Current Baseline

- `pnpm -C tools/knowledge-query run lint`（`eslint . --max-warnings=0`，eslint strictTypeChecked + type-aware）当前 **406 errors / 0 warnings**，exit 1。这是仓库既有基线：roadmap 计划一直把 `lint` 排除在 verify key 之外。
- 按规则分布（`eslint . -f json` 聚合，2026-12-23 实测）：
  `no-deprecated` 89、`no-floating-promises` 86、`no-unnecessary-condition` 72、`no-unnecessary-type-conversion` 71、`no-base-to-string` 25、`await-thenable` 16、`require-await` 11、`no-console` 9、`no-non-null-assertion` 9、`no-unused-vars` 8、`no-unused-expressions` 4、`use-unknown-in-catch-callback-variable` 3、`filename-case`/`max-lines`/`no-redundant-type-constituents` 各 1。
- 承载文件 **61** 个：`backfill-embeddings.ts scripts/ingest-state-machine-chain.mjs scripts/verify-state-machine-chain.mjs src/chunk.ts src/claims.ts src/codeAnchor.ts src/derived-knowledge.ts src/fingerprint.ts src/governance-cli.ts src/governance-feed.ts src/governance-report.ts src/http.ts src/ingest-check-results.ts src/ingest-knowledge-report.ts src/ingest-lifecycle.ts src/library.ts src/log.ts src/nop-resources.ts src/openapi.ts src/producers.ts src/registry-db.ts src/registry-ops.ts src/router.ts src/telemetry.ts src/walk.ts src/wiki.ts tests/backfill.test.ts tests/check-results-cli.test.ts tests/check-results.test.ts tests/console.test.ts tests/deep.test.ts tests/derived-knowledge-cli.test.ts tests/derived-knowledge.test.ts tests/fingerprint.test.ts tests/glossary.test.ts tests/governance-report.test.ts tests/graph.test.ts tests/http.test.ts tests/index-runner.test.ts tests/knowledge-objects.test.ts tests/knowledge-report-cli.test.ts tests/knowledge-report.test.ts tests/knowledge-store-seam.test.ts tests/library.test.ts tests/login-api.test.ts tests/mcp.test.ts tests/metrics.test.ts tests/nop-resources.test.ts tests/producers.test.ts tests/router.test.ts tests/rpc.test.ts tests/scopes.test.ts tests/search.test.ts tests/state-machine-chain.test.mjs tests/store.test.ts tests/telemetry.test.ts tests/user-api.test.ts tests/vecpack.test.ts tests/walk-packages.test.ts vecpack.ts`。
- `no-floating-promises` 的 86 条**全部位于 `tests/**`**（生产代码无命中）。
- 重点文件：`src/store.ts` 48（其中 `no-deprecated` 47 = `this.db` 直连；`max-lines` 1）、`src/registry-ops.ts` 37、`src/registry-db.ts` 28、`src/http.ts` 27、`src/telemetry.ts` 23、`src/fingerprint.ts` 14。
- `store.db` 是 `StorePort` 上**标记 deprecated** 的直连 SQL 逃生口（理由在 `src/store.ts:178-190` 的接口成员注释：`db` 刻意非 readonly，受 `check-store-seam` 计数；`Store` 在 `:255-259` 持有唯一 `DatabaseSync`）。`scripts/baselines/store-seam-baseline.json` 当前登记 **95** 个直连点（prepare 91 + exec 4，`check:store-seam` exit 0）；其 `scannedFiles` 已陈旧（152 vs 实际 176）。owner doc `docs/architecture/knowledge-query.md:457-463` 已裁定 chunk-index 源侧与 `vecpack`/测试 fixture 的 `db` 使用“本 slice 不迁移”，并给出理由。
- `eslint.config.js` 已有若干有理由的 file-scoped 豁免（tests、`src/http.ts`、`src/registry-{db,ops}.ts` 的 `max-lines`），说明“带注释的定向豁免”是仓库接受的机制。
- 验证基线：`pnpm -C tools/knowledge-query test` 778 tests / 767 pass / 0 fail / 11 skipped（全绿时），`typecheck` exit=0。注意 `tests/deepsearch-sequential.test.ts` 的 wall-clock 用例是已知 flaky（单独重跑 3/3 通过；lesson 06），全量运行偶发 1 fail 时先单独复跑再判定回归。

## Goals

- `pnpm -C tools/knowledge-query run lint` exit 0（0 errors / 0 warnings），不使用无理由的全局规则关闭。
- 保持 `pnpm -C tools/knowledge-query test` 与 `typecheck` 通过；`check:store-seam` 不高于现有基线。
- 每一处规则关闭/豁免都有 file-scoped、带理由的配置注释与 owner-doc 记录；能真修的一律真修。

## Non-Goals

- 不改 `knowledge-query` 的公共 REST/MCP 契约；不改业务行为（除修复 lint 暴露的真实缺陷，必须单独记录并有测试）。
- 不修其他 package（全仓只有 knowledge-query 声明 `lint` script）；不动 `web/` 前端 lint 配置之外的规则。
- 不把规则整体 `off`（只允许 file-scoped、带理由、最小化的 override）。
- 不修 `deepsearch-sequential` 的既有时间敏感 flake（另案）。

## Task Route

- Type: `implementation-only change`（代码质量清理；无公共契约变化）
- Owner Docs: `docs/context/codebase-map.md`（若新增/移动文件）、`tools/knowledge-query/eslint.config.js` 的注释即规则理由的记录面；仓库级记录 `docs/lessons/` 仅在出现新模式时更新。
- Skill Selection Basis: `git` 技能用于交付提交；无其他专门技能。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；`tools/knowledge-query/node_modules` 已存在；零新增 npm 依赖。
- 无外部服务、端口、数据库；lint 只读源码。
- 共享 checkout：其他会话有未提交改动；只改本计划 payload 内的文件，绝不 stage/revert 他人文件。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `lint` | `pnpm -C tools/knowledge-query run lint` |
| `test` | `pnpm -C tools/knowledge-query test` |
| `typecheck` | `pnpm -C tools/knowledge-query run typecheck` |
| `store-seam` | `pnpm -C tools/knowledge-query run check:store-seam` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 机械批次（低风险规则）

Targets: `tools/knowledge-query/` 下 31 个文件（`src/codeAnchor.ts` 在本 Phase 重命名为 `src/code-anchor.ts`）：`scripts/ingest-state-machine-chain.mjs scripts/verify-state-machine-chain.mjs src/chunk.ts src/claims.ts src/codeAnchor.ts src/derived-knowledge.ts src/fingerprint.ts src/governance-cli.ts src/governance-feed.ts src/http.ts src/ingest-check-results.ts src/ingest-knowledge-report.ts src/ingest-lifecycle.ts src/library.ts src/registry-db.ts src/registry-ops.ts src/router.ts src/telemetry.ts src/walk.ts src/wiki.ts tests/graph.test.ts tests/knowledge-store-seam.test.ts tests/login-api.test.ts tests/mcp.test.ts tests/producers.test.ts tests/scopes.test.ts tests/state-machine-chain.test.mjs tests/store.test.ts tests/telemetry.test.ts tests/user-api.test.ts tests/walk-packages.test.ts`
Skill: none

- [x] (Fix) `no-unnecessary-type-conversion`（71）：删除多余的 `String()/Number()/Boolean()/toString()`；保留处必须是真的宽化/输入边界，必要时改类型注解而不是强转。
- [x] (Fix) `no-unused-vars`（8；TS 规则 4 + base 规则 4）：删死变量；TS 侧被忽略参数按既有 `^_` 约定重命名，base 规则（`.mjs`）不吃 `^_` ignorePattern，必须删除或重命名绑定而不是加下划线。
- [x] (Fix) `no-unused-expressions`（4：`src/library.ts`、`tests/{knowledge-store-seam,store,walk-packages}.test.ts`）：改为真实语句或删除；测试中的断言式表达式改为 `assert.*` 调用。
- [x] (Fix) `await-thenable`（16）、`require-await`（11）：去掉对非 Promise 的 await；无 await 的 async 函数去掉 async 或补真实 await（改调用方类型）。
- [x] (Fix) `no-non-null-assertion`（9，仅 src）：用局部窄化或显式校验替代 `!`；tests 的豁免是既有配置，不在本 Phase。
- [x] (Fix) `no-console`（9）：改用注入的 `log`/`stderrLine` 或允许的 `console.warn/error`。
- [x] (Fix) `filename-case`（1，`src/codeAnchor.ts`）：`git mv` 为 `src/code-anchor.ts`，改写全部 importer（如 `src/evidence.ts:16`、`src/traceability.ts:52`、`tests/code-anchor.test.ts:17`），并同步 owner doc `docs/design/nop-platform-knowledge-governance-design.md:90,112` 的引用。
- [x] (Fix) `no-redundant-type-constituents`（1）：收窄联合类型或删多余成分。
- [x] (Proof) 每批后运行 `pnpm -C tools/knowledge-query run lint` 记录错误数下降，并跑 `typecheck`；Phase 末跑一次 `test`。

Exit Criteria:

- [x] 上述规则错误清零；lint 总数从 406 降到**实测 252**（执行期还顺带消掉部分 Phase 2 条件；原估计 276 只是预测），最终在 Phase 4 清零。
- [x] `typecheck` exit=0、`test` 通过（flake 需单独复跑）。
- [x] Owner doc `docs/design/nop-platform-knowledge-governance-design.md` 的 `codeAnchor` 引用随重命名同步更新；eslint 配置注释在 Phase 3 统一记录。
- [x] No log entry required。

## Phase 2 — 正确性敏感批次（行为相关规则）

Targets: `tools/knowledge-query/` 下 32 个文件：`src/chunk.ts src/claims.ts src/derived-knowledge.ts src/fingerprint.ts src/governance-report.ts src/http.ts src/library.ts src/log.ts src/nop-resources.ts src/openapi.ts src/producers.ts src/registry-db.ts src/registry-ops.ts src/router.ts src/telemetry.ts src/walk.ts src/wiki.ts tests/check-results-cli.test.ts tests/check-results.test.ts tests/derived-knowledge-cli.test.ts tests/derived-knowledge.test.ts tests/fingerprint.test.ts tests/glossary.test.ts tests/governance-report.test.ts tests/knowledge-report-cli.test.ts tests/knowledge-report.test.ts tests/library.test.ts tests/metrics.test.ts tests/nop-resources.test.ts tests/router.test.ts tests/rpc.test.ts tests/telemetry.test.ts`
Skill: none

- [x] (Fix) `no-floating-promises`（86，实测全部在 `tests/**`）：`t.after`/辅助调用改为 `await` 或 `void`；`void test(...)` 是 node:test 的注册惯例（仓库既有 703 处），不算“丢弃 promise”，不需要逐行注释，其余 `void promise` 必须带注释；若任何测试因此失败，先写回归证据再修。生产代码本规则零命中，不需要迁移。
- [x] (Fix) `no-base-to-string`（25）：对象隐式字符串化改为显式 `JSON.stringify` 或按类型取字段；每处记录期望输出（这可能是真实缺陷面）。
- [x] (Fix) `no-unnecessary-condition`（72）：删除类型系统已证明多余的守卫/`??`；若守卫是防御未来变化，改为类型层表达或加注释说明并保留（保留需 eslint-disable + 理由，且理由进配置注释清单）。
- [x] (Fix) `use-unknown-in-catch-callback-variable`（3）：catch 变量改 `unknown` 并显式窄化。
- [x] (Proof) 每批后 `lint` + `typecheck`；Phase 末 `test`，并对任何失败先单独复跑 3 次区分 flake 与回归。

Exit Criteria:

- [x] 上述规则错误清零；所有 `void promise` 都有安全理由注释。
- [x] `test` 通过；若修复改变了行为，有对应回归测试。
- [x] No owner-doc update required。
- [x] No log entry required。

## Phase 3 — Store seam 与 `no-deprecated`（89）

Targets: `tools/knowledge-query/eslint.config.js`, `tools/knowledge-query/scripts/baselines/store-seam-baseline.json`, `docs/architecture/knowledge-query.md`, 以及 13 个 `no-deprecated` 文件：`backfill-embeddings.ts src/http.ts src/store.ts tests/backfill.test.ts tests/console.test.ts tests/deep.test.ts tests/http.test.ts tests/index-runner.test.ts tests/knowledge-objects.test.ts tests/search.test.ts tests/store.test.ts tests/vecpack.test.ts vecpack.ts`
Skill: none

- [x] (Fix) 按组裁定 `no-deprecated`（store.ts 47 / tests 29 / backfill 8 / vecpack 3 / http 2，实测）：
      - `src/http.ts`（2）与 `backfill-embeddings.ts`（8）：迁移到 `StorePort` 的类型化方法；确有缺口时在 seam 补最小方法。
      - `tests/**`（29）与 `vecpack.ts`（3）：owner doc `docs/architecture/knowledge-query.md:457-463` 已裁定本 slice 不迁移（测试 fixture / FTS 探针 / 向量打包读取），在 `eslint.config.js` 加 **file-scoped** `@typescript-eslint/no-deprecated: off`（tests 块与 vecpack.ts 块，各带理由注释），并在 owner doc 记录“lint 面以 file-scoped override 收敛、seam 迁移为 successor”。这不是全局关闭，也不改变 seam 计数。
- [x] (Fix) `src/store.ts`（47）：把唯一 `DatabaseSync` 句柄改为私有字段（或私有访问器），公共 `get db()` 保持 deprecated 供外部使用；内部全部走私有句柄。这样不抑制未来其它 deprecated API，也不做 971 行文件的整文件关闭。备选“file-scoped off”被拒：范围过大；备选“内部改用公共方法”被拒：公共方法本身实现于该句柄，会递归。
- [x] (Fix) `check-store-seam` 基线：先记录 before 总数（95）与基线 JSON；迁移后重跑 `check:store-seam` 记录 after 总数，**要求 after <= before**（脚本在只有 filesystem adapter 时可容忍增长，所以必须人工比较），再用 `pnpm -C tools/knowledge-query run check:store-seam:update -- --reason "<本计划>"` 重登（同时刷新陈旧的 scannedFiles）。基线 JSON 的 diff 作为证据。
- [x] (Fix) `max-lines`（`src/store.ts` 1）：与 `check-oversized-code-files.mjs` 的豁免清单同步记录。
- [x] (Proof) `pnpm -C tools/knowledge-query run check:store-seam` exit=0 且 after <= before（记录两次数值）；`lint` 对 `no-deprecated` 清零；`pnpm -C tools/knowledge-query test` 与 `typecheck` 通过（Phase 3 改了运行时 SQL 路径）。

Exit Criteria:

- [x] `no-deprecated` 0；`store-seam` 通过且计数不增。
- [x] 每处 override 都有 file-scoped 理由注释；没有全局规则关闭。
- [x] Owner doc `docs/architecture/knowledge-query.md` 已记录 file-scoped override 的范围与理由，以及 seam 迁移 successor。
- [x] No log entry required。

## Phase 4 — 终局门禁与交付准备

Targets: 本 plan
Skill: none

- [x] (Proof) 开工前记录 **61 个候选路径 + 4 个显式 payload 路径**（`eslint.config.js`、`scripts/baselines/store-seam-baseline.json`、`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`）的 `git status --porcelain` 快照；任一已有他人未提交改动 → 停止并报告（共享 checkout 的整文件所有权）。
- [x] (Proof) `pnpm -C tools/knowledge-query run lint` exit 0（0 errors / 0 warnings）。
- [x] (Proof) 六个 verify key 全部运行并记录 pass 行：`lint`、`test`、`typecheck`、`store-seam`、`doc-refs`、`doc-timeliness`。
- [x] (Decision) 交付 payload 最终为 **72 路径**（`## Verification` 的 payload 行逐路径冻结）：本 plan + `tools/knowledge-query/eslint.config.js` + `scripts/baselines/store-seam-baseline.json` + 3 个 owner docs（`docs/architecture/knowledge-query.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/design/nop-kms-bizmodel-mapping.md`）+ 66 个源/测试文件（含重命名对 `src/codeAnchor.ts` 删除 → `src/code-anchor.ts`，以及 `src/config.ts` 新 helper 与 11 个仅因 rename import 改动的文件）。原 61 文件上限被突破的理由：重命名 importer、共享 helper 与 doc-refs 必需的 owner doc 都不在原估计集合内；起始快照显示 61+4 路径全部干净，无他人改动被卷入。`docs/logs/2026/12-23.md` 的闭环条目留在共享工作区，不进入本次 commit（前序先例）。
- [x] (Decision) `transaction` 改为嵌套安全（外层事务内用 SAVEPOINT）：`markEmbedded` 本身事务化且被 `persistVectors` 的事务调用，这是 lint 清理暴露的真实缺陷；非嵌套行为不变，`tests/backfill.test.ts` 为回归证据。
- [x] (Proof) 快照后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；standalone 无 roadmap tick，因此 payload 在审计前即为最终态，不需要 tick 后的二次快照。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 通过。

Exit Criteria:

- [x] lint 0 errors 是唯一终局判据，且由真实命令输出证明。
- [x] 所有豁免都是 file-scoped + 有理由；没有全局 `off`。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容）。

## Execution

- Executor: executor-lint

## Draft Review Record

- dispatch review #review-20261223-lint-1-5a9e0c31 to review-lint
- 2026-12-23：iteration 1，共识 rejected #review-20261223-lint-1-5a9e0c31
- Reviewer findings (round 1, blocking): no-deprecated could not reach 0 as specified and Phase 3 contradicted the owner doc's recorded "stay on StorePort.db in this slice" decision for tests/vecpack/chunk-index sites, with 32 sites unadjudicated; the src/store.ts file-scoped off was not minimal and mischaracterized the rejected alternative (a private handle has no recursion or second connection); the payload ceiling omitted the store-seam baseline JSON that Phase 3 rewrites and left the log entry uncommitted; Phase Targets said "见 Payload 集合" instead of naming paths; Phase 3 lacked test/typecheck proof and the store-seam count check could not prove "not increased". Non-blocking items folded in: max-lines assigned once, .mjs no-unused-vars base rule, codeAnchor rename with import/doc rewrite, all 86 floating promises are in tests, shared-checkout start snapshot, injected logger preference, stale scannedFiles, db rationale location.
- dispatch review #review-20261223-lint-2-8f1c6a05 to review-lint
- dispatch review #review-20261223-lint-3-2e0b7d94 to review-lint
- dispatch review #review-20261223-lint-4-9c5b2f18 to review-lint
- 2026-12-23：iteration 4，共识 accepted #review-20261223-lint-4-9c5b2f18

## Verification

- measured: `pnpm -C tools/knowledge-query run lint` 406 errors / 61 files -> **0 errors / 0 warnings**, exit 0; `test` 778 tests / 767 pass / 0 fail / 11 skipped, exit 0; `typecheck` exit 0; `check:store-seam` **95 -> 83** direct sites (prepare 80 + exec 3, 176 scanned files; registered 83), exit 0; `doc-refs` and `doc-timeliness` exit 0. Phase 1 interim was 252, not the predicted 276 (recorded adjudication).
- payload 0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7 base=f1d4d8f004575369b2418c1f1de8aba96d3c8416 paths=["docs/architecture/knowledge-query.md", "docs/design/nop-kms-bizmodel-mapping.md", "docs/design/nop-platform-knowledge-governance-design.md", "docs/plans/standalone/2026-12-23-0610-knowledge-query-lint-cleanup-plan.md", "tools/knowledge-query/backfill-embeddings.ts", "tools/knowledge-query/eslint.config.js", "tools/knowledge-query/scripts/baselines/store-seam-baseline.json", "tools/knowledge-query/scripts/ingest-state-machine-chain.mjs", "tools/knowledge-query/scripts/verify-state-machine-chain.mjs", "tools/knowledge-query/src/chunk.ts", "tools/knowledge-query/src/claims.ts", "tools/knowledge-query/src/code-anchor.ts", "tools/knowledge-query/src/codeAnchor.ts", "tools/knowledge-query/src/config.ts", "tools/knowledge-query/src/deepsearch/kernel.ts", "tools/knowledge-query/src/deepsearch/nodes-deterministic.ts", "tools/knowledge-query/src/derived-knowledge.ts", "tools/knowledge-query/src/evidence.ts", "tools/knowledge-query/src/fingerprint.ts", "tools/knowledge-query/src/governance-cli.ts", "tools/knowledge-query/src/governance-feed.ts", "tools/knowledge-query/src/governance-report.ts", "tools/knowledge-query/src/http.ts", "tools/knowledge-query/src/ingest-check-results.ts", "tools/knowledge-query/src/ingest-knowledge-report.ts", "tools/knowledge-query/src/ingest-lifecycle.ts", "tools/knowledge-query/src/knowledge-objects.ts", "tools/knowledge-query/src/knowledge-store.ts", "tools/knowledge-query/src/library.ts", "tools/knowledge-query/src/log.ts", "tools/knowledge-query/src/nop-resources.ts", "tools/knowledge-query/src/openapi.ts", "tools/knowledge-query/src/producers.ts", "tools/knowledge-query/src/registry-db.ts", "tools/knowledge-query/src/registry-ops.ts", "tools/knowledge-query/src/router.ts", "tools/knowledge-query/src/store.ts", "tools/knowledge-query/src/telemetry.ts", "tools/knowledge-query/src/traceability.ts", "tools/knowledge-query/src/unified-graph.ts", "tools/knowledge-query/src/walk.ts", "tools/knowledge-query/src/wiki.ts", "tools/knowledge-query/tests/check-results-cli.test.ts", "tools/knowledge-query/tests/check-results.test.ts", "tools/knowledge-query/tests/code-anchor.test.ts", "tools/knowledge-query/tests/deepsearch-cross-code-graph.test.ts", "tools/knowledge-query/tests/derived-knowledge-cli.test.ts", "tools/knowledge-query/tests/derived-knowledge.test.ts", "tools/knowledge-query/tests/fingerprint.test.ts", "tools/knowledge-query/tests/glossary.test.ts", "tools/knowledge-query/tests/governance-report.test.ts", "tools/knowledge-query/tests/graph.test.ts", "tools/knowledge-query/tests/knowledge-objects.test.ts", "tools/knowledge-query/tests/knowledge-report-cli.test.ts", "tools/knowledge-query/tests/knowledge-report.test.ts", "tools/knowledge-query/tests/knowledge-store-seam.test.ts", "tools/knowledge-query/tests/library.test.ts", "tools/knowledge-query/tests/login-api.test.ts", "tools/knowledge-query/tests/mcp.test.ts", "tools/knowledge-query/tests/metrics.test.ts", "tools/knowledge-query/tests/nop-resources.test.ts", "tools/knowledge-query/tests/producers.test.ts", "tools/knowledge-query/tests/router.test.ts", "tools/knowledge-query/tests/rpc.test.ts", "tools/knowledge-query/tests/scopes.test.ts", "tools/knowledge-query/tests/state-machine-chain.test.mjs", "tools/knowledge-query/tests/store.test.ts", "tools/knowledge-query/tests/telemetry.test.ts", "tools/knowledge-query/tests/traceability.test.ts", "tools/knowledge-query/tests/unified-graph.test.ts", "tools/knowledge-query/tests/user-api.test.ts", "tools/knowledge-query/tests/walk-packages.test.ts"]
- pass lint 20261223-lint-lead-lint-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
- pass test 20261223-lint-lead-test-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
- pass typecheck 20261223-lint-lead-tc-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
- pass store-seam 20261223-lint-lead-seam-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
- pass doc-refs 20261223-lint-lead-docrefs-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
- pass doc-timeliness 20261223-lint-lead-doctime-1 exit=0 payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7
## Closure

- dispatch audit #audit-r1-20261223-lint-1-7e2a4b91 to audit-lint
- accepted #audit-r1-20261223-lint-1-7e2a4b91: independent closure audit passed; lint 406->0 reproduced from a clean base archive (406 errors/61 files) and current exit 0 with no global disables (only file-scoped no-deprecated for tests/vecpack and max-lines for store.ts, each with rationale); test 778/767/0/11, typecheck 0, store-seam 83<=95 registered, doc-refs/doc-timeliness 0; payload re-snapshotted identical; owner docs current-tense; log entry present on the shared surface payload=0c32a9cfa7067e33b711284f7546de720b7519a0bc25eeefc53090d4464c93b7 ownership=whole-files

## Deferred But Adjudicated

### `deepsearch-sequential` 的 wall-clock flake

- Classification: `watch-only residual`
- Why Not Blocking Closure: 既有时间敏感测试（lesson 06），与本清理无关；全量套件偶发失败时单独复跑 3 次判定。
- Successor Required: `no`
- Reopening event: 同一用例连续复跑仍失败，或 flake 频率升高时，按 lesson 06 注入非确定性并修测试。

### 其余 package 的 lint

- Classification: `watch-only residual`
- Why Not Blocking Closure: 全仓只有 `tools/knowledge-query` 声明 `lint` script；其他 package 没有 lint 面，谈不上错误。
- Successor Required: `no`
- Reopening event: 其他 package 引入 lint script 时，各自建计划清理。
