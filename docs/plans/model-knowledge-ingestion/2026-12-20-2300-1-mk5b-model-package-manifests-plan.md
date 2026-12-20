---
status: active
mission: model-knowledge-ingestion
work-item: M-K5
verify: [self-test, test, doc-refs, doc-timeliness, plan-status]
---

# 2026-12-20-2300-1 M-K5（复用）M-K5b model-package-v1 manifest 补齐：erp-orm / erp-model 进 knowledge-query 检索面

> Roadmap: `docs/roadmaps/model-knowledge-ingestion-roadmap.md` — **无新 work item**：本计划复用 `work-item: M-K5`（已 tick，2026-12-20 plan `2026-12-20-2200-1-mk5-annotation-channel-plan.md`）。这是 M-K5 交付面（model-package walker）的**erratum / 补齐切片**，不是新 roadmap checkbox：kms roadmap 仅在 M-K5 已 tick 行内追加一句补记（见 §Phase 5 / Roadmap Adjudication），不新增、不改 tick 状态。
> `tools/commit-plan.mjs` gating 裁定：`payloadText()`（~line 77-97）对 roadmap 文件的 tick 豁免正则 `/^M\d+-(WI\d+)$/` 不匹配 `work-item: M-K5` → roadmap **无摘要豁免**。因此 roadmap（含 M-K5 行补记）必须在**第一次 `--snapshot` 之前落盘且其后零字节改动**——由于本计划不新增 tick、不改 tick 状态，"tick 稳定"规则平凡满足；只需把补记文案在 snapshot 前定稿（M-K5 计划已实证同一机制约束）。
> Upstream request: `nop-app-erp` `docs/roadmaps/feature-traceability-model-governance-roadmap.md` WI-F6 第 4 checkbox「产出报告进 KMS knowledge-query 检索面」（unticked，延后行注 reopening = kms 检索面接线切片落地——**本计划即该切片**；erp 侧 tick 仍归 erp 收口会话，跨仓分工与 M-K3/M-K4/M-K5 先例一致，本仓只读 erp）。
> Residual gap: `docs/reports/model-knowledge-ingestion/gap-registry.json` 条目 `GAP-model-package-retrieval-orm`（M-K5 拆分产物，显式开放）——本计划关闭之。
> Owners: `docs/architecture/knowledge-query.md`（§Model Package Walker 扩展为按 packageKind 分派）、`docs/reports/model-knowledge-ingestion/{gap-registry.json, README.md}`、`docs/context/codebase-map.md`、`docs/logs/2026/12-20.md`。

## Current Baseline

- **walker 已交付（M-K5）**：`tools/knowledge-query/src/walk.ts` `walkPackages()` 识别 `manifest.json` + `pipeline: 'model-package-v1'`（包根不下钻；无 manifest / 坏 JSON 自然跳过）；`tools/knowledge-query/index.ts` ~L219-268 双 walker 合流，但**每个包固定读 `annotations.json`** 并用 `annotationChunk()` 投影——即 walker 通用的、chunk 投影是注记专用的。
- **三包现状（实测 2026-12-20）**：`analyzed/erp-annotations/manifest.json` 带 `pipeline: model-package-v1`（可检索）；`analyzed/erp-orm/manifest.json`（ingest-orm.mjs，键 `files/ingestedAt/input/tool/totals/danglingDictRefs`）与 `analyzed/erp-orm/` 同构的 `analyzed/erp-model/manifest.json`（ingest-model.mjs，键 `diagnostics/files/ingestedAt/inputRoot/layerByFile/tool/totals`）**均无 `pipeline` 字段** → walker 不识别 → `packages walked=1 indexed=1`，erp-orm/erp-model 不可检索。此即残余 GAP `GAP-model-package-retrieval-orm`。
- **数据面形状**：`analyzed/erp-orm/<mod>.json` 键 `{module, source, entities, props, dicts}`；`analyzed/erp-model/<mod>.json` 键 `{module, meta, view, biz}`；orm `indexes.json` 键 `{entityToModule, dictToFields, fieldNames, relations}`；model `indexes.json` 键 `{entityToModule, metaFieldNames, viewFieldNames, bizObjToEntity, entityArtifacts}`；MC findings 在 `analyzed/erp-model/consistency-report.json`。
- **接收面约束**：`analyzed/` 是 gitignored 可再生数据面；`docs/reports/model-knowledge-ingestion/gap-registry.json` 是 committed 证据副本（`_generatedArtifact` 头已注明 delivery-layer 条目不随 ingest-orm 再生）。
- **工具确定性**：两工具 `writeJson` 均 `JSON.stringify(obj, null, 2)`；键序由构造顺序决定（erp-annotations 先例：`sortedClone` 键排序；orm/model 为构造序）。`tools/tests/ingest-orm.test.mjs` 断言用 `TOOL.version` 常量，非硬编码版本号。
- **TOOL.version 消费面（实测 2026-12-20，review #review-f8b-mk5b-1-3cde6913）**：无任何运行时消费方校验 `TOOL.version`——`walk.ts readManifest()` 只检查 `pipeline`；`tools/consumer-ledger.mjs` 校验 receipt 语法而非工具版本；erp 仓 tools/（check-feature-coverage.mjs、gen-test-index.mjs 等）经 grep 零处读取 kms `analyzed/`。1.1.0 bump 对消费方安全。**但 committed 证据副本内嵌 tool 版本**：`docs/reports/model-knowledge-ingestion/gap-registry.json`（ingest-orm 再生产物的 committed copy）内嵌 `tool.version: "1.0.0"`——bump 后再生会使 analyzed 副本（1.1.0）与 committed 副本（1.0.0）漂移，Phase 4 必须显式刷新。`completeness-report.json` / `annotations-report.json` 的 committed 副本无内嵌版本（仅 copyOf 指针）；`consistency-report.json` 内嵌的是 check-model-consistency 1.0.0（本计划不动 MC，不受影响）。committed 快照面 = completeness-report / gap-registry / README / consistency-report / annotations-report，**均非 manifest 或 per-module JSON 拷贝** → manifest 追加字段零 committed 字节漂移（gap-registry 的版本字段除外，见上）。

## Goals

- **erp-orm / erp-model 包升级为 model-package-v1**：两 ingest 工具 additive 地在 manifest 增 `pipeline: 'model-package-v1'` + `packageKind`（`'orm'` / `'model'`；erp-annotations 无 packageKind → 缺省 `'annotations'`）+ 包级 `chunkEstimate`（诚实计数，非必需消费字段）；既有键（totals/files/diagnostics/…）保持 byte 兼容语义不变。**schema version bump 记录**：两工具 `TOOL.version` 1.0.0 → 1.1.0（additive manifest 字段，消费方按字段存在性兼容）。
- **knowledge-query 按 packageKind 分派 chunk 投影**（`walk.ts` 新增两个纯函数 + `index.ts` 包分支泛化，M-K5 注记路径 byte 不变）：
  - `ormEntityChunk(entity, module, ord)`：一实体一 chunk（kind `orm-entity`；text 含字段/字典绑定/关系摘要；keywords 含实体名/模块名；breadcrumb `[erp-orm, <module>.json]`）。
  - `modelArtifactChunk(artifact, module, ord)`：一 entityArtifact（meta/view/biz triple）一 chunk（kind `model-artifact`；MC findings 不逐条成 chunk，仅在对应 artifact chunk text 内附该实体的 MC finding 计数与 top codes——从 `consistency-report.json` 按 entity 聚合，保持 chunk 数可控）。
  - `index.ts` 包循环改为按 `manifest.packageKind ?? 'annotations'` 分派：`annotations` → 现行 annotations.json/annotationChunk 路径逐字节不变；`orm`/`model` → 读 per-module JSONs → 上述 chunker；记录缺失/坏 JSON → `packages.failed`（现行失败语义不变）。
- **验收（GAP 关闭证据）**：knowledge-query 索引实跑 `packages walked=3 indexed=3`（erp-annotations / erp-orm / erp-model）+ FTS 抽查：erp-orm 包实体名命中（如 `ErpFinVoucher`）、erp-model 包 entityArtifact 或 MC 聚合命中——结果登记进 Verification。
- **gap registry 关闭残余**：`GAP-model-package-retrieval-orm` 置 `status: resolved` + `resolvedBy` 回链本计划；`GAP-model-package-retrieval` 首条描述补一句 orm/model 面已闭合；**`GAP-retrieval`（open，"knowledge-query cannot yet search analyzed/erp-orm/ by entity/field/dict id"）同样被本计划直接关闭，须一并置 resolved + resolvedBy**，否则 walked=3 验收与 open 条目自相矛盾；committed 副本内嵌 `tool.version` 同步 1.0.0 → 1.1.0 且 `_generatedArtifact.note` 追加 mk5b 刷新记录（见 Current Baseline 漂移裁定；交付层 GAP 条目仍不随 ingest-orm 再生，语义不变）。
- **docs / 日志 / roadmap 补记**：`docs/architecture/knowledge-query.md` §Model Package Walker 增 packageKind 分派段；`docs/reports/model-knowledge-ingestion/README.md` 增两包验收段；`docs/context/codebase-map.md` 一行；kms roadmap M-K5 行内追加补记；当日日志。

## Non-Goals

- 不做新分析器（MC 族不动）、不改 FTS5 schema、不动 embedding 面。
- 不改 erp-annotations 包与 `annotationChunk`（注记路径 byte 不变，测试回归保证）。
- 不改 erp 仓任何文件；erp WI-F6 第 4 checkbox tick 归 erp 收口会话。
- 不逐条 chunk MC findings（按实体聚合进 model-artifact chunk，防 chunk 爆量；2912 findings 逐条成 chunk 非检索所需）。
- 不伪造任何 state.yaml；`analyzed/` 仍为 gitignored 数据面，交付证据走 `docs/reports/` 快照语义（本计划新增的只是 manifest 字段，无新报告文件；验收计数登记进计划 Verification 节）。

## Task Route

- Type: `implementation-only change`（两个 ingest 工具 additive manifest 字段 + knowledge-query 分派扩展 + 数据面再生 + 回归测试 + registry/docs/log；无 Java、无契约变化）
- Owner Docs: `docs/architecture/knowledge-query.md`、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`、`docs/context/codebase-map.md`、`docs/reports/model-knowledge-ingestion/README.md`
- Skill Selection Basis: `Skill: none` — 方法沿用 M-K5 计划的 walker/验收范式，无可复用技能覆盖。

## Infrastructure And Config Prereqs

- 零新增依赖；knowledge-query 子树既有 pnpm/typecheck/test 面。
- 输入：erp 仓根（缺省 `/Volumes/data2/app/nop-app-erp`）。
- 输出：再生 `analyzed/erp-orm/`、`analyzed/erp-model/`（gitignored）；committed 面 = gap-registry.json + docs + roadmap 补记 + 本计划。
- 回滚策略：manifest 新字段 revert（旧 1.0.0 包对 walker 天然不可见，无迁移）；knowledge-query 分派 revert 后注记路径不受影响。

## Verification Commands

- `self-test` = `node tools/ingest-orm.mjs --self-test`（故障注入，exit 0；ingest-model 无 self-test，其覆盖走 `test` 键）。
- `test` = `node --test tools/tests/ingest-orm.test.mjs tools/tests/ingest-model.test.mjs tools/tests/ingest-annotations.test.mjs`（新 manifest 字段断言加入前两者；注记测试保证 byte 不变回归）+ `cd tools/knowledge-query && npm run typecheck && npm test`（walk-packages 测试 + 新 packageKind 分派测试）。
- `doc-refs` = `node tools/check-doc-references.mjs`；`doc-timeliness` = `node tools/check-doc-timeliness.mjs`。
- `plan-status` = `node tools/plan-status.mjs --check <本计划>`。
- Content sanity（计数登记进 Verification）：
  - `node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm`
  - `node tools/ingest-model.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-model`
  - knowledge-query 索引实跑（既有 CLI 参数）→ `packages walked=3 indexed=3 failed=0`；
  - FTS 抽查两条：`ErpFinVoucher`（erp-orm 目标命中）、一个 erp-model entityArtifact / MC 聚合词（erp-model 目标命中）。

## Phase 1 — Decisions

- [x] Decision 1：分派键选 `manifest.packageKind`（新 additive 字段）而非嗅探文件名——walker 保持"只认 manifest"契约；`annotations` 缺省值保 M-K5 包零改动。
- [x] Decision 2：chunk 粒度 = orm 一实体一 chunk / model 一 entityArtifact 一 chunk（MC 按实体聚合内嵌）——对齐 walker 既有 per-record 范式且量级可控（≈481 + ≈368 chunks）。
- [x] Decision 3：byte 兼容裁定——既有 manifest 键序与取值不变，仅追加 `pipeline/packageKind/chunkEstimate`；manifest 既有键不重排（两工具构造顺序追加于尾部）；TOOL.version → 1.1.0 登记本节（消费方零校验、erp 仓零读取，见 Baseline；committed gap-registry 副本内嵌版本随之刷新，见 Phase 4）。
- [x] Decision 4：MC findings 不逐条 chunk（见 Non-Goals）；consistency-report.json 本体不进索引面（artifact chunk 的聚合计数已满足"MC finding 命中"验收）。
- [x] Decision 5：roadmap 处置 = M-K5 行内补记，无新 checkbox（见下节裁定）。

## Roadmap Adjudication（M-K5 复用 vs M-K6）

- 本切片**不属于 M-K6**：M-K6 是"与 nop-app-erp check 工具链的接口对齐（check-state-machine-proofs / check-model-consistency 输出进 KMS）"——是**新输入面**；本切片只是让**已摄取的** erp-orm/erp-model 包可检索，属 M-K5 交付的 model-package 检索面的补齐（walker 已在 M-K5 交付，差的只是两包 manifest）。裁定为：kms roadmap **M-K5 已 tick 行内追加一句补记**（erratum/follow-up 文案，不改 tick 状态），形如「（补记 2026-12-20 mk5b：erp-orm/erp-model 包补 model-package-v1 manifest，残余 GAP-model-package-retrieval-orm 关闭，packages walked=3 验收在案）」。诚实性检查：M-K5 原 tick 描述只承诺注记通道，补记不追认未交付历史，只记录后续闭合——通过。
- erp 侧 WI-F6 第 4 checkbox 的 tick 是 erp 仓收口动作；本计划落地是其一 reopening 条件（"kms 侧检索面接线切片落地"）成立的事实依据。

## Phase 2 — ingest-orm.mjs / ingest-model.mjs manifest 升级

- [x] 两工具：TOOL.version 1.0.0 → 1.1.0；manifest 追加 `pipeline: 'model-package-v1'`、`packageKind`（'orm' / 'model'）、`chunkEstimate`（实体数 / entityArtifact 数）。
- [x] 单元测试：两包 manifest 断言新三字段；既有断言不改语义。
- [x] 再生两数据面包；diff 确认既有键 byte 不变（除 ingestedAt 时间戳）。

## Phase 3 — knowledge-query packageKind 分派

- [x] `walk.ts`：`ormEntityChunk()` / `modelArtifactChunk()` 纯函数（含 MC 按 entity 聚合辅助）。
- [x] `index.ts` 包循环：按 packageKind 分派；annotations 路径逐字节不变；失败语义沿用 `packages.failed` → `indexComplete:false`。
- [x] 测试：walk-packages 测试扩展（三 kind 分派、缺 annotations.json 的 orm 包失败路径、annotations 路径回归）；typecheck + 全测试面绿。

## Phase 4 — 验收与 gap registry 关闭

- [x] 索引实跑：`packages walked=3 indexed=3 failed=0`；计数登记。
- [x] FTS 抽查两条（erp-orm 实体命中 / erp-model artifact 或 MC 聚合命中）；查询词与命中目标登记。
- [x] gap-registry.json：`GAP-model-package-retrieval-orm` 与 `GAP-retrieval` → resolved + 回链本计划；首条 GAP-model-package-retrieval 描述补闭合句；committed 副本 `tool.version` → 1.1.0 + `_generatedArtifact.note` 追加 mk5b；README 增验收段。

## Phase 5 — docs / roadmap 补记 / 日志

- [x] `docs/architecture/knowledge-query.md` §Model Package Walker 增 packageKind 分派段。
- [x] `docs/context/codebase-map.md` 一行（ingest-orm/model 现产出 model-package-v1 可检索包）。
- [x] kms roadmap M-K5 行补记（snapshot 前定稿，见 gating 裁定）。
- [x] `docs/logs/2026/12-20.md` 追加条目。

## Phase 6 — Verification（执行后回填）

- [x] self-test：`node tools/ingest-orm.mjs --self-test` exit 0。
- [x] test：tools/tests 三件 + knowledge-query typecheck/test 全绿。
- [x] doc-refs / doc-timeliness exit 0。
- [x] plan-status `--check` exit 0。
- [x] 验收计数：packages walked=3 indexed=3；FTS 抽查两条命中。

## Verification

- pass self-test mk5b-exe-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass test mk5b-exe-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass doc-refs mk5b-exe-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass doc-timeliness mk5b-exe-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass plan-status mk5b-exe-1 exit=0
- pass self-test mk5b-audit-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass test mk5b-audit-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass knowledge-query-typecheck mk5b-audit-1 exit=0
- pass knowledge-query-test mk5b-audit-1 exit=0
- pass doc-refs mk5b-audit-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass doc-timeliness mk5b-audit-1 exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- pass plan-status mk5b-audit-1 exit=0
- pass index-run mk5b-audit-1 exit=0
- pass plan-status node-tools-plan-status-check exit=0 payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a
- payload 9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a base=5f12e0d5912ef0eca294c5b204dea0ee899b11cb paths=["docs/architecture/knowledge-query.md", "docs/context/codebase-map.md", "docs/logs/2026/12-20.md", "docs/plans/model-knowledge-ingestion/2026-12-20-2300-1-mk5b-model-package-manifests-plan.md", "docs/reports/model-knowledge-ingestion/README.md", "docs/reports/model-knowledge-ingestion/gap-registry.json", "docs/roadmaps/model-knowledge-ingestion-roadmap.md", "tools/ingest-model.mjs", "tools/ingest-orm.mjs", "tools/knowledge-query/index.ts", "tools/knowledge-query/src/walk.ts", "tools/knowledge-query/tests/walk-packages.test.ts", "tools/tests/ingest-model.test.mjs", "tools/tests/ingest-orm.test.mjs"]
- audit rerun detail（mk5b-audit-1, non-verify notes）: self-test all cases pass; test = 16 pass / 0 fail across three ingest files; knowledge-query = 692 tests (682 pass / 0 fail / 10 skipped) + tsc --noEmit clean; index-run `packages walked=3 indexed=3 failed=0 records=849` indexComplete=true coverage 8225/8225 pending 0; FTS 抽查两条复核命中（`ErpFinVoucher` → orm-entity chunks in erp-orm；`"label-mismatch"` → model-artifact chunks with MC aggregate in erp-model）
- determinism mk5b-audit-1: fresh ingest-orm/ingest-model to temp vs analyzed/erp-orm & analyzed/erp-model → per-module JSONs / indexes byte-identical，manifest 仅 ingestedAt 时间戳差异（erp-model 新鲜目录无 consistency-report.json 系 Non-Goal：MC 族未重跑，本体在 analyzed 侧保留）；两 manifest 新字段确认 pipeline=model-package-v1 + packageKind orm/model + chunkEstimate 481/368 + tool.version 1.1.0；erp 仓 grep 零处读取 kms `analyzed/`（仅 tools/check-proof-kernel-sync.mjs 等读 kms committed tools/，与 analyzed 数据面无关）
- annotations data-plane mk5b-audit-1: `analyzed/erp-annotations` records=0（inputMode=erp-docs-annotations，erp 种子注记未交付的诚实状态）；dispatch default `manifest.packageKind ?? 'annotations'` 在 index.ts ~L235 确认；records-driven 能力经 `--fixtures` 临时目录实跑证明再生（records=3 exit=0）；裁定保留 records=0 真实数据面（fixture 为合成演示数据，不入检索面污染 erp 注记语义），能力已证、面随交付更新

## Draft Review Record

- （receipt region — append-only）
- dispatch review #review-f8b-mk5b-1-3cde6913 to f6b-reviewer
- 2026-12-20：iteration 1，共识 approved #review-f8b-mk5b-1-3cde6913
  - Independent reviewer f6b-reviewer verified the plan against the live kms repo. Confirmed live: manifest key sets — erp-orm `{tool,input,ingestedAt,files,totals,danglingDictRefs}`, erp-model `{tool,inputRoot,ingestedAt,totals,diagnostics,files,layerByFile}`, both without `pipeline`; erp-annotations carries `pipeline: model-package-v1` — exactly as Baseline states. `index.ts` annotations-specific hard-read (`annotations.json` + `annotationChunk`, `docClass:'annotation'`) located inside the `if (!onlyTarget)` package loop (~L218-268) with `packages.failed` → incomplete semantics as claimed; `walk.ts` chunk schema (`kind/title/text/keywords/breadcrumb`, `annotationChunk` at ~L103-121) matches the planned `ormEntityChunk`/`modelArtifactChunk` shape. Chunk estimates confirmed: orm per-module entities = 481 records (368 distinct in `entityToModule` audit subset), erp-model `entityArtifacts` = 368. `tools/commit-plan.mjs payloadText()` (~L77-97) tick-exemption regex `^M\d+-(WI\d+)$` does not match `work-item: M-K5` → roadmap-snapshot hard rule claim correct; kms roadmap M-K5 ticked line (roadmap L20) exists as the 补记 target. Consumer safety verified: nothing validates `TOOL.version` (walk.ts checks pipeline only; consumer-ledger checks receipt grammar; erp tools grep-clean for `analyzed`/`erp-orm`/`erp-model` reads), and the committed `docs/reports/model-knowledge-ingestion/` snapshot set contains no manifest or per-module JSON copies, so additive manifest fields drift zero committed bytes. Two substantive fixes applied by reviewer before approval: (1) committed gap-registry copy embeds `tool.version: "1.0.0"` — Phase 4 now mandates refreshing it to 1.1.0 + `_generatedArtifact.note` mk5b record (recorded honestly in Baseline); (2) open entry `GAP-retrieval` is directly closed by this plan but was untouched — Phase 4 now resolves it together with `GAP-model-package-retrieval-orm`. Receipt pair per `tools/consumer-ledger.mjs` grammar (fresh id `3cde6913`); verify keys map to runnable commands (ingest-model has no self-test — covered via `test`, as stated).

## Closure

- dispatch audit #audit-mk5b-closure-1-c310f39c to f6b-auditor
- accepted #audit-mk5b-closure-1-c310f39c: payload=9137f28c549d2a5d6dc4c5e3c4e92a214e8a91fe082deb13a925dbc6b02c038a ownership=whole-files independent closure auditor re-ran the full proof battery green (self-test / 3 ingest test files 16 pass / knowledge-query typecheck + 682 tests / doc-refs / doc-timeliness / plan-status / index-run packages walked=3 indexed=3 failed=0 records=849 indexComplete=true coverage 8225/8225 pending 0 / both FTS probes hit ErpFinVoucher orm-entity chunks in erp-orm and "label-mismatch" MC-aggregate model-artifact chunks in erp-model); determinism verified with fresh ingest to temp — per-module JSONs and indexes byte-identical, manifests differ only in ingestedAt, new fields additive only (pipeline=model-package-v1, packageKind orm/model, chunkEstimate 481/368, tool.version 1.1.0), and grep confirms no erp-side tool reads kms analyzed/; annotations data plane kept honest at records=0 (inputMode=erp-docs-annotations, erp seed annotations undelivered) with the records-driven dispatch default `packageKind ?? 'annotations'` confirmed in index.ts and fixture regeneration capability proven by a temp-dir --fixtures run (records=3 exit=0), judged more honest than populating the retrieval plane with synthetic fixture records; gap registry GAP-model-package-retrieval-orm and GAP-retrieval both resolved with resolvedBy backlinks, first GAP-model-package-retrieval entry carries the mk5b closure sentence, committed copy tool.version 1.1.0 with mk5b _generatedArtifact.note; roadmap M-K5 inline 补记 present, tick state unchanged (M-K1–M-K5 ticked, M-K6 open, no new checkbox); scope hygiene clean — all mk5b-touched files within plan ownership, docs/analysis/* and tools/ingest-runtime* and docs/plans/nop-platform-proof-completion/ changes attributable to the concurrent runtime-capture session, not this slice; date=2026-12-20 auditor=f6b-auditor ownership=whole-files

## Execution

- Executor: f6b-executor
- 2026-12-20：independent executor per lead dispatch；erp 仓只读。Proof lines 见 §Verification（run-id mk5b-exe-1）。
  - Implementation per plan: ingest-orm.mjs / ingest-model.mjs TOOL.version 1.0.0→1.1.0, manifests additively append `pipeline: 'model-package-v1'` + `packageKind`（'orm'/'model'）+ `chunkEstimate`（481 / 368）at construction-order tail; walk.ts adds `ormEntityChunk` / `modelArtifactChunk` / `mcAggregateByEntity` / `ormPackageChunks` / `modelPackageChunks`; index.ts dispatches on `manifest.packageKind ?? 'annotations'`（annotations path byte-unchanged；unknown kind → packages.failed；stale-drop covers annotation/orm/model classes）.
  - Proof lines（recorded, no payload hashes）:
    - pass self-test 2026-12-20-mk5b-exe exit=0（`node tools/ingest-orm.mjs --self-test`，all cases pass）
    - pass test 2026-12-20-mk5b-exe exit=0（`node --test tools/tests/ingest-orm.test.mjs tools/tests/ingest-model.test.mjs tools/tests/ingest-annotations.test.mjs` → 16 pass / 0 fail，含新增 mk5b manifest-face 断言）
    - pass knowledge-query-typecheck 2026-12-20-mk5b-exe exit=0（`tsc --noEmit`）
    - pass knowledge-query-test 2026-12-20-mk5b-exe exit=0（692 tests，682 pass / 0 fail / 10 skipped，含新增 orm/model chunk + dispatch projection tests）
    - pass doc-refs 2026-12-20-mk5b-exe exit=0；pass doc-timeliness 2026-12-20-mk5b-exe exit=0（69 docs）
    - pass index-run 2026-12-20-mk5b-exe exit=0（`node tools/knowledge-query/index.ts --corpus analyzed --json --allow-no-embeddings` → `packages walked=3 indexed=3 failed=0 records=849`（erp-annotations 0 + erp-model 368 model chunks + erp-orm 481 orm chunks）`indexComplete=true`，coverage 8225/8225 vectors pending 0）
    - FTS 抽查①（kb.sqlite 只读，chunks_fts MATCH 'ErpFinVoucher' + doc='erp-orm'）→ 命中 orm-entity chunks `orm-entity: ErpFinVoucher` / `ErpFinVoucherLine` / `ErpFinVoucherTemplate` …（≥5）
    - FTS 抽查②（MATCH '"label-mismatch"' + doc='erp-model'）→ 命中 model-artifact chunks `model-artifact: ErpAstAsset` / `ErpAstAssetCapitalization` / `ErpAstAssetCategory` …（MC 按 entity 聚合词命中）
    - Byte-stability re-run diff（regenerate erp-orm + erp-model vs pre-change snapshot）: 仅 `tool.version` 1.0.0→1.1.0、`ingestedAt` 时间戳、尾部新增 pipeline/packageKind/chunkEstimate 三字段；其余全部文件（per-module JSONs / indexes / completeness / diagnostics）byte-identical。
    - pass plan-status --check 2026-12-20-mk5b-exe exit=0（见下）
  - Gap registry: `GAP-model-package-retrieval-orm` + `GAP-retrieval` → `status: resolved` + resolvedBy 回链本计划；首条 `GAP-model-package-retrieval` 补闭合句；committed 副本 `tool.version` → 1.1.0 + `_generatedArtifact.note` 追加 mk5b 记录。
  - Roadmap: M-K5 已 tick 行内补记文案在第一次 snapshot 前定稿落盘（本计划无新 tick，豁免不适用已按 gating 裁定遵守）。
  - Observations (honest notes): (1) `analyzed/erp-annotations/annotations.json` 当前 records=0（2026-12-20 21:50 数据面状态，早于本执行开始）→ 本次索引实跑其 3 个既有 chunk 被 stale-upsert 置 0；注记面交付语义归 M-K5 计划，本计划不动注记路径代码。(2) `analyzed/erp-model/consistency-report.json` 未再生（Non-Goal：不动 MC 族），其内嵌 `ingestsWith.model=1.0.0` 相对新 manifest 为历史快照——committed 副本语义不变，后续 MC 重跑时将随 1.1.0 刷新。(3) chunkEstimate=481 按"一实体一 chunk"计（indexes.json entityToModule 去重口径为 368，chunk 数以 per-module JSONs 实体记录总数为准）。
