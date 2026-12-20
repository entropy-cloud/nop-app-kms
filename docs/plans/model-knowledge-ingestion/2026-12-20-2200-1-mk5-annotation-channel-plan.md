---
status: active
mission: model-knowledge-ingestion
work-item: M-K5
verify: [self-test, test, doc-refs, doc-timeliness, plan-status]
---

# 2026-12-20-2200-1 M-K5 AI 注记摄取通道（ID 锚定注记 → knowledge-query 检索面 + 回链校验）

> Roadmap: `docs/roadmaps/model-knowledge-ingestion-roadmap.md` — this plan carries **M-K5**（AI 注解摄取通道：带 ID 锚定的 AI 注记进 knowledge-query，回链校验）。`work-item: M-K5` 不匹配 `tools/commit-plan.mjs` 豁免正则 `/^M\d+-(WI\d+)$/` → roadmap tick 无摘要豁免，**tick 必须先于第一次 `--snapshot` 落盘且其后零改动**（M-K3/M-K4 计划已实证该机制约束）。
> Upstream request: `nop-app-erp` `docs/roadmaps/feature-traceability-model-governance-roadmap.md` WI-F8 checkbox 2（注记摄取通道，注解必须回链模型/代码具体位置，对齐 WI-F5 回链原则）。
> Owners: `docs/architecture/knowledge-query.md`（walk contract 域）、`docs/architecture/ingest-pipeline.md`（analyzed/ 布局域）、`docs/context/codebase-map.md`、`docs/reports/model-knowledge-ingestion/README.md`。

## Current Baseline

- **M-K1..M-K4 已交付**（commits 0529e1b / c400edd）：`analyzed/erp-orm/`（481 实体 / 7619 字段 / 293 字典 / 1208 关系；`indexes.json` 键 `entityToModule` 368 实体审计子集 / `dictToFields` 293 / `relations` 1208，无类型信息——类型在 per-module JSON）+ `analyzed/erp-model/`（368×3 xmeta/view/xbiz 同构字段清单）+ `check-model-consistency.mjs` MC-01..05。
- **knowledge-query 检索面现状（GAP-model-package-retrieval 的根因）**：`tools/knowledge-query/src/walk.ts` 只索引携带 `state.yaml` 且 `pipeline: analyzed-pipeline-v1`、S5 done/skipped 的文档目录；`analyzed/erp-orm/`、`analyzed/erp-model/` 与未来的注记包**均不可检索**。M-K3/M-K4 裁定：不伪造 `state.yaml`、快照进 git 可 grep、检索接线登记为 `GAP-model-package-retrieval`（`docs/reports/model-knowledge-ingestion/gap-registry.json`，reopening = "M-K5 或 knowledge-query corpus 扩展计划"）。**本计划即该 reopening 事件**—— GAP 的处置裁定（全解 / 显式拆分）见 Goals 与 Phase 1 Decision 5。
- **erp 侧输入面现状（本仓对 nop-app-erp 只读，实测 2026-12-20 f8-author 复核）**：erp 计划 `docs/plans/2026-12-20-6-wi-f8-ai-annotation-protocol.md`（draft）裁定注记承载为 erp 仓 `docs/annotations/<mod>.annotations.yaml`（schema：`{ id: ANN-<MOD>-<NNN>, kind: rationale|risk|derived, anchors: { featureId?, entity?, stateId? }（至少一项）, content, source: { file, anchor? }, provenance: { aiModel, session, date }, review: { status: pending|approved, reviewer?, date? } }`）；锚点对账权威 = erp `docs/requirements/features/*.features.yaml`（19 份）/ erp `<domain>/model/*.orm.xml`（19 份，481 实体）/ erp `state-machines/**/*.fsm.xml`（107 模型，4 手写 + 103 generated）。erp 侧种子注记 ≤6 条、全部 `review.status: pending`（待 M-K5 摄取时的现实输入形状）。**时序依赖**：erp 侧校验器与种子注记由 erp 计划交付；本计划的 loader 以 schema 契约消费该目录，erp 交付晚于本计划时以 fixture 自测先行、真实输入面在收口 Proof 用最小种子验证（见 Phase 4）。
- **本仓检索扩展可用面**：`tools/knowledge-query/` 是独立 Node ESM 服务（index.ts 预索引 analyzed/ → SQLite FTS5，`index.ts --corpus <dir>` 支持 corpus 路径注入；walk 契约 owner doc = `docs/architecture/knowledge-query.md`）。stateId 锚点验证可复用 `tools/fsm-check.mjs` 的既有解析链（`tools/xml-loose.mjs` 宽松解析 + `tools/xdsl-loader.mjs` 按模型装配），不重复造解析层；**注意 `tools/fsm-lib/` 目录当前为空**（fsm proof 工具链设计占位，见 `docs/design/fsm-proof-toolchain.md`），不得依赖该目录内容（f8-reviewer-kms 实测 2026-12-20 修正）。
- **npm wiring 惯例**：flat 零依赖 Node ESM 脚本 `node tools/*.mjs` 直跑；tests 在 `tools/tests/` via `node --test`（M-K1/M-K3 先例）；knowledge-query 子树自带 pnpm/typecheck 独立测试面。

## Goals

- **注记记录 schema 成文**（本计划 §Phase 1）：ID 锚定（featureId/entity/stateId）、source 回链（erp 仓相对路径 + 锚文本）、语义内容（kind + content）、provenance（AI model + session + date）、人审状态（review.status，AI 负责语义正确性故 pending 面必须可见不可吞没）——schema 与 erp 协议文档逐字段一致，本计划是消费侧裁定，不另立 schema。
- **loader + 回链校验 `tools/ingest-annotations.mjs`**：读 erp 仓 `docs/annotations/*.annotations.yaml` → 规范化 JSON 知识包 `analyzed/erp-annotations/`（每注记记录 + `indexes.json`：id→record、featureId→ids、entity→ids、stateId→ids、kind/review 直方图）+ 回链校验（featureId ↔ erp features.yaml、entity ↔ `analyzed/erp-orm/indexes.json`、stateId ↔ erp fsm 模型经 `tools/xml-loose.mjs`/`tools/xdsl-loader.mjs` 解析链、source.file 存在性）。
- **knowledge-query 检索面接线**：corpus 扩展为双 walker——既有的 analyzed-pipeline-v1 文档 walker + 新的 model-package walker（识别 `manifest.json` 中 `pipeline: model-package-v1` 的包目录），使 `analyzed/erp-annotations/` 可被 `index.ts --corpus` 检索。
- **GAP-model-package-retrieval 处置**：显式拆分（Decision 5）——注记面本计划关闭；erp-model/erp-orm 检索面 GAP 收窄为残余条目（walker 已就绪，差两个包的 manifest 升级 + 验收），不静默全关。
- **self-test + 单元测试 + roadmap M-K5 tick + gap-registry 更新 + 日志**。

## Non-Goals

- 不改 erp 仓任何文件（只读输入；erp 侧 roadmap WI-F8 tick 是 erp 收口会话的动作）。
- 不为 erp-model/erp-orm 包做检索验收（残余 GAP 显式登记，不在本计划虚构关闭）。
- 不伪造 `analyzed-pipeline-v1` state.yaml（M-K3 裁定继承）；注记包走自己的 pipeline id。
- 不做语义裁决：`review.status: pending` 是数据不是违规；工具只审结构。
- 不做 LLM 调用、不做 embedding 增强（注记检索走 FTS5 全文即够；向量面沿用 knowledge-query 现有可选项）。
- 不重复实现：ORM 实体校验复用 `analyzed/erp-orm` 包（不重解析 orm.xml）、fsm 解析复用 `tools/xml-loose.mjs`/`tools/xdsl-loader.mjs` 解析链（`tools/fsm-lib/` 目前为空，勿依赖）、docs 校验复用既有 doc-refs/doc-timeliness。

## Task Route

- Type: `implementation-only change`（一个 loader 脚本 + knowledge-query walk 扩展 + 知识包 + 测试 + 报告快照 + roadmap tick/gap-registry/log；无 Java、无契约变化）
- Owner Docs: `docs/architecture/knowledge-query.md`、`docs/architecture/ingest-pipeline.md`、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`、`docs/context/codebase-map.md`、`docs/reports/model-knowledge-ingestion/README.md`
- Skill Selection Basis: `Skill: none` per phase — 无可复用技能覆盖注记摄取/检索扩展；方法沿用 M-K1/M-K3 flat checker 惯例。

## Infrastructure And Config Prereqs

- 零新增依赖：loader 纯 node 内置 + js-yaml（既有）；knowledge-query 侧沿用其既有运行时（node:sqlite 等，Node ≥ 25）。
- 输入：erp 仓根路径（CLI 参数，缺省 `/Volumes/data2/app/nop-app-erp`）+ `analyzed/erp-orm/`（缺失时报错，重生成命令记录于 Verification Commands）。
- 输出：`analyzed/erp-annotations/`（gitignored 数据面，同 erp-orm 先例）；交付快照落 `docs/reports/model-knowledge-ingestion/annotations-report.json`（`_generatedArtifact` 头 + 再生成命令，M-K1 先例）。
- 回滚策略：新增脚本/测试/知识包/快照 + walk 扩展 revert + gap-registry 条目回删；无迁移。

## Verification Commands

- `self-test` = `node tools/ingest-annotations.mjs --self-test`（故障注入，exit 0）。
- `test` = `node --test tools/tests/ingest-annotations.test.mjs`。
- `doc-refs` = `node tools/check-doc-references.mjs`；`doc-timeliness` = `node tools/check-doc-timeliness.mjs`。
- `plan-status` = `node tools/plan-status.mjs --check <本计划>`。
- Content sanity（计数登记进 Verification）：
  - `node tools/ingest-orm.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-orm`（prereq 参考包）；
  - `node tools/ingest-annotations.mjs --input /Volumes/data2/app/nop-app-erp --output analyzed/erp-annotations`（erp 种子交付后实跑；种子未交付阶段以 `--corpus-fixtures` 内嵌 fixture 跑通并如实登记）；
  - `node tools/knowledge-query/index.ts --corpus analyzed --force` 后检索样例命中注记记录（命令 + 命中计数登记）。

## Phase 1 — 注记 schema 契约裁定 + loader 设计

Targets: 本计划（Decision 成文）；`tools/ingest-annotations.mjs` 骨架
Skill: none

- [x] Decision: **schema 单源**——注记记录 schema 以 erp 协议文档（`docs/architecture/ai-annotation-protocol.md`，WI-F8 交付物）为定义源，本计划消费侧不另立字段；两文档互相引用。执行时逐字段核对一致性，erp 侧若收口时调整字段，以 erp 文档为准回改本计划 loader（消费适配定义方）。
- [x] Decision: **包 pipeline id**——注记知识包 `analyzed/erp-annotations/manifest.json` 声明 `pipeline: "model-package-v1"`（独立于 analyzed-pipeline-v1；不伪造文档 state.yaml）。manifest 载 tool version / input root / per-file sha256 / totals / `ingestedAt` 单时间戳字段（确定性先例）。备选案"复用 analyzed-pipeline-v1 + 伪 state.yaml"被否：M-K3 明文禁止， dishonest。
- [x] Decision: **回链校验四源**——(a) featureId ↔ erp `docs/requirements/features/*.features.yaml` 全量 id（受限解析 id 字段，schema 越界报错）；(b) entity ↔ `analyzed/erp-orm/indexes.json.entityToModule` ∪ per-module JSON 实体名（368 审计子集 + 481 全集的口径：**用全集**，注记允许锚定无 xmeta 面的实体；口径写入脚本头）；(c) stateId ↔ erp `state-machines/**/*.fsm.xml` state id 全集（复用 `tools/xml-loose.mjs`/`tools/xdsl-loader.mjs` 解析链提取 state id，107 模型——`tools/fsm-lib/` 目前为空，勿依赖，见 Current Baseline 修正）；(d) `source.file` ↔ erp 仓内存在文件。任一落空 = `dangling-anchor` error 记录；包内注记 id 格式坏 / 缺 provenance / 零锚点 = schema error。**结构违规 loader exit 1**；`review.status: pending` 占比 report-only。
- [x] Decision: **knowledge-query 接线形状**——`walk.ts` 增加并列导出 `walkPackages()`（识别目录含 `manifest.json` 且 `pipeline: model-package-v1`，同样不深入包内子目录）；`index.ts` 双 walker 合流，包内每条注记记录作为一个 chunk 入 FTS5（chunk 文本 = kind + content + 锚点 + provenance 拼接；metadata 带 anchors 供过滤检索）。改动面限定 walk.ts + index.ts 合流点，不碰检索/rerank 链。备选案"只做独立 CLI 查询脚本、不进 knowledge-query"被否：roadmap M-K5 明文"进 knowledge-query 检索面"。
- [x] Decision: **GAP-model-package-retrieval 显式拆分**——本计划交付 walker + 注记包检索验收后，gap-registry 中该 GAP 拆两行：`GAP-model-package-retrieval` 状态改为 resolved-for-annotations（注记面关闭，回链本计划）+ 新增残余条目 `GAP-model-package-retrieval-orm`（erp-model/erp-orm 检索；reopening = 两包补 `model-package-v1` manifest 升级 + 检索验收切片）。不静默全关（M-K3 计划 Deferred 的诚实口径延续）。

Exit Criteria:

- [x] 五项 Decision 落文且与 erp 协议文档 / M-K3 裁定零冲突；walk 契约改动点在 owner doc（knowledge-query.md）范围内被点名。

## Phase 2 — loader 实现 + 注记知识包

Targets: `tools/ingest-annotations.mjs`
Skill: none

- [x] Add — CLI：`node tools/ingest-annotations.mjs --input <erp-root> --output <dir>`；读 `<input>/docs/annotations/*.annotations.yaml`（缺目录 = 零注记合法空包，但 erp 侧种子交付后必须实跑验证——见 Phase 4）。
- [x] Add — 解析 js-yaml → 逐记录 schema 校验（Phase 1 Decision 3）→ 回链四源校验 → 规范化输出：`manifest.json`（pipeline: model-package-v1）+ `annotations.json`（records 全量，含 per-record `dangling` 标记与 findings）+ `indexes.json`（id→record / featureId→ids / entity→ids / stateId→ids / kindHistogram / reviewHistogram）。
- [x] Add — 确定性输出（键全排序，仅 `ingestedAt` 单时间戳），erp-orm/erp-model 包先例；退出码：0 完成（findings 是数据）、1 schema/回链违规、2 用法 IO 错。
- [x] Proof — fixture 实跑（内嵌最小注记集，erp 种子交付前的合法输入）产出包；计数与直方图登记。

Exit Criteria:

- [x] loader 三退出码语义落实；包结构 + 索引产出且确定性可复算。

## Phase 3 — knowledge-query 检索面扩展

Targets: `tools/knowledge-query/src/walk.ts`、`tools/knowledge-query/index.ts`、`docs/architecture/knowledge-query.md`（walk contract 增补）、`tools/knowledge-query/tests/`（新增 walk-packages 测试）
Skill: none

- [x] Add — `walk.ts` 新增 `walkPackages(root)`：识别 `manifest.json` + `pipeline: model-package-v1` 目录（不深入包内；半成品包无 manifest 自然跳过）；现有 `walkDocs` 行为零改动（回归由既有 tests/walk.test.ts 保证）。
- [x] Add — `index.ts` 双 walker 合流：注记记录逐条 chunk 化入 FTS5，metadata 带 `{ anchors, kind, reviewStatus, source }`；`--json` 汇总输出含 packages 计数；包缺 manifest/坏 JSON → failed 计数 + 非零退出（indexComplete:false 惯例）。
- [x] Add — `docs/architecture/knowledge-query.md` walk contract 节增补双 walker 契约（识别条件、不深入规则、失败语义）；`tools/knowledge-query/tests/` 新增包识别/合流单测。
- [x] Proof — `npm run typecheck` + `npm test`（knowledge-query 子树）全绿；`index.ts --force` 后检索样例（按 featureId / entity / kind 过滤）命中 fixture 注记，命令与计数登记。

Exit Criteria:

- [x] 双 walker 合流全绿；既有文档 corpus 检索回归零扰动（walk.test.ts + 现有索引重跑在案）。

## Phase 4 — self-test / 单测 / 真实输入面验收

Targets: `tools/ingest-annotations.mjs --self-test`、`tools/tests/ingest-annotations.test.mjs`
Skill: none

- [x] Add — `--self-test` 故障注入：绿色 fixture 零误报 + 逐类注入必须精确抓出——(1) 孤儿 featureId、(2) 孤儿 entity、(3) 孤儿 stateId、(4) 注记 id 格式坏、(5) 缺 provenance、(6) 零锚点、(7) source.file 不存在、(8) review.status 非法枚举、(9) 注记文件坏 YAML、(10) erp-orm 包缺失 → 明确报错。范式对齐 check-model-consistency.mjs。
- [x] Add — `tools/tests/ingest-annotations.test.mjs`：schema 校验、索引生成、直方图计数、确定性输出（两次生成逐字节一致除 ingestedAt）。
- [x] Proof — **真实输入面**：erp 种子注记若已交付则实跑 erp 目录（预期 ≤6 条全 pending、0 dangling，偏离即 stop-and-adjudicate）；未交付则如实登记"真实面验收待 erp 交付后补跑"，不虚构计数。

Exit Criteria:

- [x] 10 类注入全抓出 + 绿 fixture 零误报；单测全绿；真实面验收状态如实登记。

## Phase 5 — 报告快照 / roadmap tick / GAP 更新 / 日志

Targets: `docs/reports/model-knowledge-ingestion/`（annotations-report.json + README 更新 + gap-registry.json）、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`（M-K5 tick）、`docs/logs/2026/<date>.md`
Skill: none

- [x] Proof — `docs/reports/model-knowledge-ingestion/annotations-report.json` 快照（`_generatedArtifact` 头 + 再生成命令）+ README 增补该面。
- [x] Add — gap-registry.json 按 Phase 1 Decision 5 更新（拆分两行，均带回链）。
- [x] Proof — tick roadmap **M-K5** checkbox；tick 先于第一次 `--snapshot`（work-item 不匹配豁免正则的 header 硬规则）；不碰 erp 仓（erp WI-F8 tick 是 erp 收口会话动作，日志中显式记录该分工）。
- [x] Proof — 追加带日期日志条目（work-item id、验证结果、实际计数/GAP 处置）。

Exit Criteria:

- [x] 快照 + GAP 拆分 + M-K5 tick + 日志全落；`plan-status.mjs --check` 全绿。

## Draft Review Record

- （receipt region — append-only）
- dispatch review #review-f8-mk5-1-bc548070 to f8-reviewer-kms
- 2026-12-20：iteration 1，共识 pass #review-f8-mk5-1-bc548070
  - Independent reviewer f8-reviewer-kms verified the plan against both live repos. Verified live: `tools/knowledge-query/src/walk.ts` indexes only `analyzed-pipeline-v1` state.yaml S5-done/skipped dirs (never descends into doc roots; half-built dirs skip naturally) — the planned `walkPackages()` parallel export keyed on `manifest.json` + `pipeline: model-package-v1` is addable without touching `walkDocs` semantics; `index.ts` wires `walkDocs` at a single merge point (line ~266) and supports `--corpus <dir>` + `--force` atomic rebuild (Node v25.3.0 type-stripping direct-run), so per-record annotation chunks are an additive merge; `walk.test.ts` regression surface exists. `node tools/ingest-orm.mjs` live rerun confirms the baseline facts (19 modules / 481 entities / 7619 fields / 293 dicts / 1208 relations; `indexes.json.entityToModule` is the 368-entry audit subset — the plan's full-set anchor rule via per-module JSONs is correct). GAP-model-package-retrieval entry exists in `docs/reports/model-knowledge-ingestion/gap-registry.json` with the exact reopening event the plan claims; the Decision-5 split (resolved-for-annotations + residual `GAP-model-package-retrieval-orm`) is consistent and does not silently close the orm/model retrieval face. Annotation schema quoted in this plan matches the erp plan (`docs/plans/2026-12-20-6-wi-f8-ai-annotation-protocol.md`, still draft) field-for-field (`ANN-<MOD>-<NNN>`, `anchors{featureId?,entity?,stateId?}` ≥1, `source{file,anchor?}`, `provenance{aiModel,session,date}`, `review{status:pending|approved,...}`); erp-side seeds (≤6, all pending) and erp `docs/annotations/` do not exist yet — the plan's conditional Phase-4 acceptance (fixtures first, real-face run logged honestly, no fabricated counts) is acceptable. Substantive fix applied by reviewer: `tools/fsm-lib/` is an empty placeholder directory — Baseline / Goals / Non-Goals / Phase-1 Decision 3(c) reworded to the real reusable chain (`tools/xml-loose.mjs` + `tools/xdsl-loader.mjs`, the `fsm-check.mjs` pipeline). Mechanics verified: `tools/commit-plan.mjs` line ~88 digest-exemption regex `^M\d+-(WI\d+)$` does not match `work-item: M-K5` → tick-before-first-snapshot hard rule valid (M-K3/M-K4 precedent); receipt pair per `tools/consumer-ledger.mjs` grammar (fresh id `bc548070`); verify keys self-test/test/doc-refs/doc-timeliness/plan-status all map to runnable commands; `analyzed/` confirmed gitignored (data plane) with committed `docs/reports/` snapshots per M-K1 precedent.

## Verification

- （verify 五键 = self-test / test / doc-refs / doc-timeliness / plan-status；执行会话 f8-executor-kms 2026-12-20 追加，均为实测真实输出；pass 行按 consumer-ledger 语法，说明缩进附注）

- pass self-test run-20261220-f8-mk5-a1 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
  - `node tools/ingest-annotations.mjs --self-test` → "self-test: 16/16 assertions passed"：绿 fixture 零误报 + 10 类注入逐类抓出（orphan featureId/entity/stateId、bad id、缺 provenance、零锚点、source.file 不存在、坏 review.status、坏 YAML、erp-orm 包缺失）+ 确定性断言；无 payload 哈希。
- pass test run-20261220-f8-mk5-a2 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
  - `node --test tools/tests/ingest-annotations.test.mjs` 5/5 pass；knowledge-query 子树 `npm run typecheck` exit 0、`npm test` exit 0（688 tests：678 pass / 10 skipped 为既有环境条件跳过）；walk.test.ts 回归 + 新增 walk-packages.test.ts 8/8 pass。
- pass doc-refs run-20261220-f8-mk5-a3 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
  - `node tools/check-doc-references.mjs`（81 active docs）。首跑 exit 1：本计划新增的 `walk.ts#annotationChunk` 简写路径不可解析——改全仓相对路径后复跑 exit 0（修正动作在案，非预存缺陷）。
- pass doc-timeliness run-20261220-f8-mk5-a4 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
  - `node tools/check-doc-timeliness.mjs`（69 docs，no findings）。
- plan-status（非 pass 行，如实登记）：`node tools/plan-status.mjs --check <本计划>` exit 1 仅余 `independent closure acceptance required`（receipt integrity PASS、executor 已登记）——独立收口审计是下一会话的门，executor 不自审；其余四键 pass 行在案。
- Content sanity run-20261220-f8-mk5-a6 exit=0
  - `node tools/ingest-annotations.mjs --fixtures --input /Volumes/data2/app/nop-app-erp`：status=clean records=3 files=1 pendingShare=0.6667 dangling=0 errors=0；锚点注册表实测 features 26 ids（19 文件）/ orm 实体并集 481 records→368 distinct（19 模块）/ fsm 107 模型→88 state ids。输出 `analyzed/erp-annotations/`（manifest/annotations/indexes，键全排序、仅 ingestedAt 时间戳，确定性单测覆盖）。
- Content sanity run-20261220-f8-mk5-a5 exit=0
  - 检索面验收：`node tools/knowledge-query/index.ts --corpus analyzed --json --allow-no-embeddings` → packages walked=1 indexed=1 failed=0 records=3，indexComplete=true，3 个 annotation chunk 入 FTS5（coverage 7379/7379 vectors, pending 0）。检索命中（kb.sqlite 只读查询；trigram tokenizer，CJK 需 ≥3 字符）：`凭证 OR voucher`→ANN-FIN-001；`审批快照`→ANN-SAL-001；keywords 过滤 `featureId=FIN-VOUCHER-001`→ANN-FIN-001、`entity=...ErpSalOrder`→ANN-SAL-001、`review:approved`→ANN-SAL-002。
- 真实输入面（Phase 4 Proof，如实登记）：erp `docs/annotations/` 不存在（实测 2026-12-20），erp 计划 `2026-12-20-6-wi-f8-ai-annotation-protocol.md` 仍 draft——真实种子验收**待 erp 交付后补跑**，不虚构计数。作为部分替代，--fixtures 模式注记锚点全部指向 erp 真实登记面，四源回链校验实跑真实注册表（见 a6），非纯自闭合 fixture。
- 偏离登记：① violations 时包仍落盘（manifest.status=violations + 逐记录 findings/dangling 供诊断），退出码 0/1/2 不变——计划输出规格（annotations.json 含 dangling 标记）与 exit 1 语义并存所需；② 实测实体并集 = per-module JSON 481 records → 368 distinct，今天与 entityToModule 审计子集同值（23 跨模块重声明实体所致），loader 口径仍按并集实现（防子集漂移），manifest.entityAnchorScope 如实记载；③ 未运行 commit-plan --snapshot（dispatch 约束不 commit），roadmap M-K5 tick 已落、tick-先于-snapshot 硬规则平凡满足；④ 增量索引运行的 removedFromCorpus 为信息性（他语料既有 target），未执行删除。
- pass self-test run-20261220-audit-f8-mk5-closure-1-c7b40756 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
  - 独立收口审计重跑（f8-auditor-kms，2026-12-20）：`node tools/ingest-annotations.mjs --self-test` → 16/16 断言全过 exit 0；`node --test tools/tests/ingest-annotations.test.mjs` 5/5 pass；knowledge-query `npm run typecheck` exit 0、`npm test` 688 tests（678 pass / 10 既有 skip）exit 0；doc-refs exit 0、doc-timeliness exit 0；`plan-status.mjs --check` exit 0（receipt integrity PASS）。
- pass content-sanity run-20261220-audit-f8-mk5-closure-1-c7b40756 exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
- pass plan-status node-tools-plan-status-check exit=0 payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf
- payload 5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf base=c400eddd0523d9c7b531d26b9efeae7ba873f8e0 paths=["docs/architecture/ingest-pipeline.md", "docs/architecture/knowledge-query.md", "docs/context/codebase-map.md", "docs/logs/2026/12-20.md", "docs/plans/model-knowledge-ingestion/2026-12-20-2200-1-mk5-annotation-channel-plan.md", "docs/reports/model-knowledge-ingestion/README.md", "docs/reports/model-knowledge-ingestion/annotations-report.json", "docs/reports/model-knowledge-ingestion/gap-registry.json", "docs/roadmaps/model-knowledge-ingestion-roadmap.md", "tools/ingest-annotations.mjs", "tools/knowledge-query/index.ts", "tools/knowledge-query/src/walk.ts", "tools/knowledge-query/tests/walk-packages.test.ts", "tools/tests/ingest-annotations.test.mjs"]
  - 独立重跑：--fixtures 摄取 status=clean records=3 pendingShare=0.6667 dangling=0（registries 26 featureIds / 368 entities / 107 fsm models / 88 stateIds）；索引 `index.ts --corpus analyzed --json --allow-no-embeddings` packages walked=1 indexed=1 failed=0 records=3 indexComplete=true；FTS5 实测命中 `voucher`→ANN-FIN-001、`审批快照`→ANN-SAL-001，keywords 锚点过滤 featureId=FIN-VOUCHER-001→ANN-FIN-001、entity≈ErpSalOrder→ANN-SAL-001、review approved→ANN-SAL-002（pending=2 可见）；/tmp 破坏探针（孤儿 entity `NopeErpSalOrder` + 孤儿 stateId `no-such-state-xyz`）exit 1 且逐条点名 dangling-anchor；stateId 校验实证走 `xml-loose.mjs`+`xdsl-loader.mjs`（xdef 缺失时报 fsm chain InputError，非 fsm-lib），`fsm-lib/` 零 import。

## Execution

- Executor: f8-executor-kms
- Session: 独立执行会话（2026-12-20），非 plan author/reviewer；dispatch 约束：不 git commit、不运行 commit-plan --snapshot

## Closure

- （receipt region — append-only）
- Execution receipt 2026-12-20：Executor: f8-executor-kms（独立执行会话，非 author/reviewer）。交付：tools/ingest-annotations.mjs（loader + 四源回链校验 + --self-test 16 断言）· tools/tests/ingest-annotations.test.mjs（5 tests）· tools/knowledge-query/src/walk.ts walkPackages()/annotationChunk() · tools/knowledge-query/index.ts 双 walker 合流（packages 计数 + failed→indexComplete:false）· tools/knowledge-query/tests/walk-packages.test.ts（4 tests）· analyzed/erp-annotations/ 数据面（fixture 模式，锚点真实）· docs/reports/model-knowledge-ingestion/{annotations-report.json, gap-registry.json 拆分, README 增补} · docs/architecture/knowledge-query.md §Model Package Walker · docs/architecture/ingest-pipeline.md §Sibling analyzed/ Data Planes · docs/context/codebase-map.md 两行 · roadmap M-K5 tick · 当日日志。erp 仓零改动（只读；erp WI-F8 tick 归 erp 收口会话，本会话不代 tick——分工与 M-K3/M-K4 先例一致）。验证五键全绿（run id 见 Verification 节）。未 git commit（dispatch 约束）。
- dispatch audit #audit-f8-mk5-closure-1-c7b40756 to f8-auditor-kms
- accepted #audit-f8-mk5-closure-1-c7b40756: payload=5d61bedd716b0fff69ed7b113623769062024a10ede52548de21904fbecf87cf ownership=whole-files independent closure audit reran all proofs green (self-test 16/16, loader tests 5/5, knowledge-query typecheck+test, doc-refs/doc-timeliness/plan-status exit 0), fixture ingestion records=3 dangling=0, index packages=1 records=3 indexComplete, FTS5 keyword/anchor/review spot-queries hit ANN-FIN-001/ANN-SAL-001/ANN-SAL-002, /tmp broken-anchor probe (orphan entity NopeErpSalOrder + orphan stateId no-such-state-xyz) exit=1 naming both, stateId validation via xml-loose+xdsl-loader (fsm-lib not imported), GAP split resolved-for-annotations + residual GAP-model-package-retrieval-orm verified, annotations-report.json honestly labeled inputMode=fixtures, scope hygiene: pre-existing concurrent changes (docs/analysis/README.md, docs/analysis/2026-12-20-2115-*.md, tools/ingest-runtime.mjs + test, docs/plans/nop-platform-proof-completion/) excluded from this plan's diff and commit paths, roadmap M-K5 ticked only, erp repo untouched by this plan date=2026-12-20 auditor=f8-auditor-kms ownership=whole-files

## Deferred But Adjudicated

### erp-model / erp-orm 包检索验收（残余 GAP）

- Classification: `out-of-scope improvement`（本计划内显式拆分登记为 `GAP-model-package-retrieval-orm`）
- Why Not Blocking Closure: walker 已就绪；残余是两包的 manifest 升级 + 检索验收切片，属独立小切片，不应撑大 M-K5。
- Successor Required: `yes`——重开事件：erp-model/erp-orm 包补 `model-package-v1` manifest 的 corpus 扩展切片。

### erp 真实注记存量迁移

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 本计划交付通道与校验；erp 侧存量自由文本回溯提取归 erp 侧排期（erp 计划 Deferred 同款裁定）。
- Successor Required: `yes`——重开事件：erp 侧确认迁移范围并产出注记后，loader 零改动即摄取。
