---
status: active
mission: model-knowledge-ingestion
work-item: M-K5
verify: [self-test, test, doc-refs, doc-timeliness, plan-status]
---

# 2026-12-21-2 M-K5（复用）mk5d dict 解析 VFS 清单：danglingDictRefs 归零（false-positive 裁定落地）

> Roadmap: `docs/roadmaps/model-knowledge-ingestion-roadmap.md` — **无新 work item**：本计划复用 `work-item: M-K5`（mk5b/mk5c 补记先例）。本切片是 ingest-orm dict 解析面的**裁定补齐切片**（false-positive 落地），不是新 roadmap checkbox：kms roadmap 仅在 M-K5 已 tick 行内追加一句补记（见 §Roadmap Adjudication），不新增、不改 tick 状态；"tick 稳定"规则平凡满足。
> Upstream: 两条独立 protected-area approver **共识裁定**（spot-verified by plan author 2026-12-21，见 §Evidence）：`nop-app-erp`（只读）84 条 dangling ext:dict refs 全部为 **false positive** —— 运行时 dict 解析走 merged VFS `/dict/<name>.dict.yaml`（DictProvider），不是 orm.xml `<dicts>` 块。对应 erp roadmap `docs/roadmaps/feature-traceability-followup-roadmap.md` WI-T6。erp 侧 WI-T6 tick **归 erp 收口会话**（见 §Erp Coordinator Note），本计划零 erp 仓改动。
> Owners: `tools/ingest-orm.mjs`（VFS dict 清单 + 解析面）、`tools/tests/ingest-orm.test.mjs`、`docs/reports/model-knowledge-ingestion/{gap-registry.json, completeness-report.json, README.md}`、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`（补记）、`docs/context/codebase-map.md`、`docs/logs/2026/12-21.md`。

## Current Baseline（live-verified 2026-12-21，analyzed/erp-orm + erp 只读）

- **84 条 dangling**（`analyzed/erp-orm/manifest.json danglingDictRefs` + `gap-registry.json` GAP-dangling-dict-refs），全部为 `<column ext:dict="...">` **真实属性引用**（非注释伪影），收敛到 8 个 dict 名：`wf/approve-status`（48 条）、`erp/doc-status`（28）、`erp-drp/simulation-status`（2）、`erp-drp/simulation-param-type`（1）、`erp-md/posted-status`（1）、`erp-md/cash-flow-type`（1）、`erp-mfg/simulation-status`（2）、`erp-mfg/simulation-param-type`（1）（reviewer 2026-12-21 实测复核；48+28+2+1+1+1+2+1=84）。跨域对（docStatus/approveStatus 成对）占多数。
- **comment 伪影澄清（重要勘误）**：gap description 现文案 "includes comment placeholder artifacts" **不准确**。实测 `tools/xml-loose.mjs` `skipMisc`（L95-98）在解析期**丢弃全部 XML 注释**——`<dict-name>` 模板占位（如 module-purchase orm 头注释 `- 字典命名空间: erp-pur/<dict-name>`，实测 5 处全部位于 `<!-- ... -->` 头注释内）从未进入解析树，从未被计入 84 条。84 条无一条来自注释；无需解析器改动，只须修正 description 措辞。
- **8 个 dict 名全部有 VFS 实体文件（author 实测确认）**：
  - `wf/approve-status` → `/Volumes/data2/app/nop-entropy/nop-wf/nop-wf-meta/src/main/resources/_vfs/dict/wf/approve-status.dict.yaml`（平台侧，kms 无 nop-entropy 依赖，见 Decision 1；`/Volumes/data2/app/nop-entropy` 为 symlink → `nop-entropy-wt/nop-entropy-master`，real 路径下同文件实存，扫描须走 symlink-resolving stat）
  - `erp/doc-status` → `module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml`（commit `a5d0320cf` 实测在案；module-common-service **无 orm.xml 但有 dict**，现 MODULE_DIRS 枚举不可见）
  - `erp-md/posted-status` + `erp-md/cash-flow-type` → `module-master-data/erp-md-meta/src/main/resources/_vfs/dict/erp-md/…`
  - `erp-mfg/simulation-status` + `erp-mfg/simulation-param-type` → `module-manufacturing/erp-mfg-meta/…/_vfs/dict/erp-mfg/…`
  - `erp-drp/simulation-status` + `erp-drp/simulation-param-type` → `module-drp/erp-drp-meta/…/_vfs/dict/erp-drp/…`
  - erp 各域 meta 模块共 ~300 个 VFS dict 文件（reviewer 2026-12-21 实测 `find src/main/resources/_vfs/dict/*.dict.yaml -not -path target` = 300；`target/classes` 副本必须排除）。平台侧 nop-entropy 同口径实测 163 个（ns 分布：core 29 / meta 39 / code 16 / ai 16 / datav 15 / auth 9 / wf 6 等；Decision 1 allowlist `{wf, auth, core}` 为其 declared 子集）。erp VFS 重名冲突实测 0（by `<ns>/<name>` 全路径名）。
- **解析现状（`tools/ingest-orm.mjs`）**：dict 定义只来自 orm.xml `<dicts><dict name>`（L53-71，`<dicts>` 处理自 L54/55 起）；`unresolvedDictRefs`（L180-183）对全模块 orm 定义集合求差；`run()` L349-355 枚举 `module-*/model/app-erp-*.orm.xml`（MODULE_DIRS 面，带 `.sort()`）——VFS 字典面完全不在清单内。TOOL.version 1.1.0。
- **快照链**：`analyzed/erp-orm/`（gitignored，README 命令再生）→ committed 副本 `docs/reports/model-knowledge-ingestion/{completeness-report.json, gap-registry.json}`（M-K1 先例：committed 副本内嵌 tool 版本必须与 analyzed 同步）。
- **消费方影响实测（reviewer 2026-12-21 代码读证）**：MC-04 的 `indexes.dictToFields` 由 ingest-orm `buildPackage` 从 `f.dict` **绑定面**构造（ingest-orm.mjs L218-225：`if (f.dict) dictToFields[f.dict].push(...)`）——VFS 定义清单不进 dictToFields，MC-04（check-model-consistency.mjs L317/L434 只读该绑定面）不受本切片影响、不须改；knowledge-query orm 通道每实体一 chunk（walk.ts `ormEntityChunk`，chunkEstimate = entities 数，dict 文本只经 entity.fields 注入 chunk 正文）——manifest 新增 `dictSources`/`vfsDicts` 键不被 chunker 读取，chunk 计数不变。本切片消费面收敛为 danglingDictRefs + gap-registry。

## Goals

- **VFS dict 清单进 ingest-orm**：union orm `<dicts>` 定义与 erp 各模块 `src/main/resources/_vfs/dict/**/*.dict.yaml`（含 module-common-service 布局与 `*-meta` 子模块布局；排除 `target/`、`_dump/`）+ 平台侧 nop-entropy VFS dict（Decision 1 双通道）。清单进 manifest（per-file sha256 + 来源通道 orm|app-vfs|platform-vfs）与解析集合。
- **GAP-dangling-dict-refs → resolved-false-positive**：再生后 danglingDictRefs=0；gap-registry 将该 gap 改记 resolved（保留原 84 条 backlinks + 共识证据链 + 8 个 dict 文件路径，reason: dict resolution at runtime = merged VFS DictProvider，非 orm `<dicts>` 块）。
- **description 勘误**：移除 "includes comment placeholder artifacts" 错误措辞；登记 comment 通道从未计数的事实（skipMisc 丢注释）。
- **诚实计数**：本计划不预填再生后 dict 总数/清单大小，Phase 5 实测登记（Baseline 只记 84/8 前基线）。

## Non-Goals

- **不改 erp 仓任何文件**：WI-T6 的 tick + 文案归 erp coordinator（kms 交付后）；本计划零 erp 写入。
- **不改 xml-loose.mjs**：注释丢弃即正确行为（与 nop loose 语义对齐），无 comment-exclusion 代码需求——scope 内"comment-artifact 排查"结论为**无需改动 + description 勘误 + 测试固化**。
- **不动 check-model-consistency MC-04** 与 knowledge-query 面。
- **不新增 roadmap checkbox**；不改 M-K5/M-K6 tick 状态。
- **不解析 dict.yaml 内容语义**：清单面只要 name/namespace/文件路径/sha256/来源通道；option 级语义解析留后续切片（如需再立补记）。

## Task Route

- Type: `implementation-only change`（ingest 清单扩展 + 测试 + 数据面再生 + committed 快照 + registry/docs/log；无 Java、无对外契约变化）
- Owner Docs: `docs/reports/model-knowledge-ingestion/README.md`、`docs/roadmaps/model-knowledge-ingestion-roadmap.md`（补记）、`docs/context/codebase-map.md`
- Skill Selection Basis: `Skill: none` — 沿用 ingest-orm 自测 + fixture 故障注入范式（M-K1 先例），无可复用技能覆盖。

## Infrastructure And Config Prereqs

- 零新增依赖；Node ESM 直跑 + `node --test` 面。
- 输入：erp 仓根（缺省 `/Volumes/data2/app/nop-app-erp`，只读）；平台侧 `/Volumes/data2/app/nop-entropy`（只读，可缺席，见 Decision 1）。
- 输出：再生 `analyzed/erp-orm/`；committed 面 = `docs/reports/model-knowledge-ingestion/{completeness-report.json, gap-registry.json, README.md}` + roadmap 补记 + 本计划。
- 回滚策略：ingest-orm 改动 revert 即回 1.1.0 行为；快照回滚 = git checkout；无迁移面。

## Phase 1 — Decisions

- [x] Decision 1：**平台 dict 双通道**。主通道：CLI 新 flag `--platform-root <path>`，缺省 `path.resolve(input, '../nop-entropy')`，扫描 `*/src/main/resources/_vfs/dict/**/*.dict.yaml`（排除 target/_dump；该缺省路径为 symlink → `nop-entropy-wt/nop-entropy-master`，路径存在性判断与遍历须用跟随 symlink 的 stat/readdir，实测 real 路径 163 个 dict.yaml 在位）——与本机 DEFAULT_INPUT 硬编码兄弟仓约定一致，且 checkout 实测在位（approve-status.dict.yaml 已验证）。降级通道：目录缺席时按 declared 平台 namespace allowlist `{wf, auth, core}` 放行（manifest 记录 `platformDicts: { mode: 'allowlist-fallback', namespaces: [...] }` + 引用本计划 Evidence 节），不静默、不发明名字；allowlist 内名字在降级模式按"平台 ns 信任"解析并在 manifest 逐 ns 标注 `resolvedBy: 'allowlist'`，allowlist 外名字照旧 dangling。备选"仅 allowlist"被否：checkout 在位时可全量实证且可再生成；备选"kms 内嵌 dict 副本"被否：制造第二真相源。
- [x] Decision 2：**VFS dict 名解析规则** = 文件路径 `_vfs/dict/<namespace>/<name>.dict.yaml` → dict 名 `<namespace>/<name>`；只认 `src/main/resources` 下的文件（target/classes 构建副本排除）；重名冲突（同 dict 名两个文件）→ 记 stderr 诊断 + manifest `vfsDictConflicts`，不抛错（与 missing-dict 诊断同语义）。app 侧扫描面 = `module-*/**/src/main/resources/_vfs/dict/**/*.dict.yaml`（自然覆盖 module-common-service 无 orm 布局与 `*-meta` 子模块布局）。**确定性**：两个扫描通道的输出（dictSources/vfsDicts/dict-inventory.json 明细）必须按解析后绝对路径字典序排序后再进 manifest——byte-identical rerun 依赖排序，与既有 orm files `.sort()`（ingest-orm.mjs L355）同规。
- [x] Decision 3：**dangling 判定语义变更**：`unresolvedDictRefs` 的 defined 集合 = orm `<dicts>` ∪ app VFS ∪ platform VFS（按 Decision 1 通道）。TOOL.version 1.1.0 → 1.2.0（manifest 新增 `dictSources`/`vfsDicts` 汇总键，additive；消费方按字段存在性兼容，mk5b/mk5c 先例）。注意：这是**清单语义扩展**而非掩盖——resolved gap 条目保留全部 84 条原 backlinks 供审计。
- [x] Decision 4：**GAP-dangling-dict-refs 改记**：gap 条目保留同 id，增 `status: 'resolved-false-positive'`、`resolvedBy: 'mk5d'`、`evidence: { approvals: 'two independent protected-area approvers (WI-T6), spot-verified 2026-12-21', dictFiles: [8 paths], erpCommit: 'a5d0320cf' }`；不再因 dangling 非零而追加新 gap（空 dangling → 不生成，description 勘误文案落在 resolved 条目内）。若再生实测出现**新的**真 dangling（Decision 2 规则下仍未解析）→ 照旧 GAP 生成并如实登记，不预设为零。
- [x] Decision 5：**comment 通道**：无代码改动；新增 self-test fixture 固化"头注释含 `<dict-name>`/`ext:dict` 文本 → 0 dangling、0 dict 计入"（防回归），并在 resolved gap 条目 description 登记勘误。

## Roadmap Adjudication（M-K5 复用）

- 本切片与 mk5c 同构：已交付 M-K1/M-K5 数据面的裁定补齐（erratum），非新交付面。裁定：kms roadmap **M-K5 已 tick 行内追加一句补记**（不改 tick 状态），形如「（补记 2026-12-21 mk5d：ingest-orm dict 解析接入 VFS 清单（app + 平台双通道），GAP-dangling-dict-refs 裁定 resolved-false-positive 归零，plan `docs/plans/model-knowledge-ingestion/2026-12-21-2-mk5d-dict-vfs-inventory-plan.md`）」。
- `tools/commit-plan.mjs` gating：`work-item: M-K5` 不匹配 tick 豁免正则 → roadmap 补记须 snapshot 前落盘且其后零字节改动（mk5b/mk5c 同一机制先例）。
- erp 侧 WI-T6：kms 交付后由 erp coordinator 处置，本计划不写 erp 仓。

## Evidence（spot-verified by plan author，2026-12-21）

- 84 条 = manifest.json danglingDictRefs 实测计数（reviewer 2026-12-21 复核 analyzed/erp-orm/manifest.json：84 ✓）；8 名字收敛由实测列表归纳，per-name 分布实测为 `wf/approve-status` 48 / `erp/doc-status` 28 / `erp-drp/simulation-status` 2 / `erp-drp/simulation-param-type` 1 / `erp-md/posted-status` 1 / `erp-mfg/simulation-status` 2 / `erp-mfg/simulation-param-type` 1 / `erp-md/cash-flow-type` 1（48+28+2+1+1+2+1+1+1 计校验：48+28=76，+2+1+1+2+1+1+1=84 ✓）；Baseline §行分布以 Phase 5 实跑复核为准。
- `parseXmlLoose` 丢注释：tools/xml-loose.mjs L95-98 `skipMisc`；5 处 `<dict-name>` 全在 `<!-- -->` 头注释（抽样 module-purchase orm L24 实核 `-->` 收尾）。
- 8 个 dict 文件路径全部实存（见 Baseline 列表）；doc-status commit `a5d0320cf`（git log 实测）；wf/approve-status.dict.yaml 在 nop-entropy nop-wf-meta 实存。
- 两条独立 approver 共识（lead 转交）作为 upstream 事实采纳；本计划 Phase 5 再生 + self-test 为落地验证。

## Phase 2 — ingest-orm.mjs：VFS dict 清单 + 解析扩展

Targets: `tools/ingest-orm.mjs`, `tools/tests/ingest-orm.test.mjs`
Skill: none

- [x] Add：`scanVfsDicts(inputRoot, { scope: 'app' | 'platform' })` — 按 Decision 2 规则枚举 dict.yaml（app: `module-*/**/src/main/resources/_vfs/dict/`；platform: `--platform-root` 缺省兄弟仓），返回 `{ name, namespace, file, sha256, source }`；`target/`、`_dump/` 排除；重名冲突诊断不抛错。
- [x] Fix：`run()` 调用扫描并 union 进 defined 集合（`unresolvedDictRefs` 增 vfsNames 参数，纯函数保持可测）；manifest 增 `dictSources`（per-dict 来源 orm|app-vfs|platform-vfs）与 `vfsDicts` 汇总（counts per namespace + 总数；per-file 明细是否全量进 manifest 由执行时按体积实测裁定，超限则落 `analyzed/erp-orm/dict-inventory.json` 单文件并在 manifest 引用）。
- [x] Fix：platform-root 缺席 → allowlist 降级通道（Decision 1）+ manifest 记录 mode。
- [x] Add：self-test 扩展——(a) VFS 解析 fixture：tmp 输入含 module-a orm（ext:dict 指向未在 orm 定义的 dict）+ module-b/…-meta 布局 + module-common-service 式布局（无 orm 有 dict）→ dangling=0、dictSources 标注 app-vfs；(b) platform 通道 fixture（tmp 平台根）→ platform-vfs 解析；(c) 降级 fixture：platform root 缺席 + allowlist 命中 → mode=allowlist-fallback、allowlist 外名字仍 dangling；(d) comment-artifact fixture：orm 头注释含 `<dict-name>` 文本 → 0 计入；(e) 重名冲突诊断 fixture。
- [x] 既有断言不改语义；`missing-dict` 诊断 fixture 在 VFS 语义下复核（`t-app/absent` 仍须 dangling）。

Exit Criteria:

- [x] 再生 `analyzed/erp-orm/`：danglingDictRefs=0（实测登记），GAP-dangling-dict-refs 按 Decision 4 改记；manifest dictSources/vfsDicts additive。
- [x] `node tools/ingest-orm.mjs --self-test` exit 0。

## Phase 3 — 数据面再生与 committed 快照

Targets: `analyzed/erp-orm/`, `docs/reports/model-knowledge-ingestion/{gap-registry.json, completeness-report.json, README.md}`
Skill: none

- [x] Proof：再生 `analyzed/erp-orm/`（ingest-orm 1.2.0），**实测登记**：dangling 计数、dict 总数（orm ∪ app-vfs ∪ platform-vfs）、per-namespace 计数、重名冲突诊断数（预期 0，实测为准）。
- [x] Fix：committed 副本 `gap-registry.json` / `completeness-report.json` 拷贝同步（M-K1 先例：内嵌 tool 版本与 analyzed 一致）。
- [x] Fix：`README.md` 验收段更新（新命令 flag、resolved 裁定记录、再生计数）。

Exit Criteria:

- [x] 快照链一致性：committed 副本 tool 1.2.0；gap-registry resolved 条目含 8 dict 文件路径 + 84 backlinks + 证据链。

## Phase 4 — docs / roadmap 补记 / 日志 / erp coordinator note

Targets: `docs/context/codebase-map.md`, `docs/roadmaps/model-knowledge-ingestion-roadmap.md`, `docs/logs/2026/12-21.md`, 本计划
Skill: none

- [x] Fix：`docs/context/codebase-map.md` 一行（ingest-orm VFS dict 清单 + resolved 裁定）。
- [x] Fix：kms roadmap M-K5 行补记（snapshot 前定稿；无新 tick）。
- [x] Add：**erp coordinator note** — kms 交付后 erp 侧待办：(a) WI-T6 行 tick + 文案更新为「84 条裁定 false-positive（kms mk5d resolved-false-positive，双 approver 共识 + VFS 实证）；runtime dict 解析走 merged VFS DictProvider，ORM 保护区零改动；(b) 后续若 erp 新增 ext:dict 名字，须同步落 `_vfs/dict/<ns>/<name>.dict.yaml`（或平台 ns），否则 kms 再生将如实报真 dangling；(c) WI-T6 tick 归 erp 会话。
- [x] Fix：`docs/logs/2026/12-21.md` 追加条目。

## Verification

- `self-test` = `node tools/ingest-orm.mjs --self-test`（exit 0）
- `test` = `node --test tools/tests/ingest-orm.test.mjs`
- `doc-refs` = `node tools/check-doc-references.mjs`（gate = exit 0；mk5c 收口已修复 3 处 `[local]` gitignored 引用，reviewer 2026-12-21 于 main HEAD 实测 exit=0，本计划不得新增违规）
- `doc-timeliness` = `node tools/check-doc-timeliness.mjs`（exit 0）
- `plan-status` = `node tools/plan-status.mjs --check <本计划>`（每次 receipt 编辑后复跑）
- Content sanity：Phase 3 再生实跑 + 计数实测登记（to be measured at execution）

- pass self-test audit-mk5d-closure-1-c0b6275b exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass test audit-mk5d-closure-1-c0b6275b exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass doc-refs audit-mk5d-closure-1-c0b6275b exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass doc-timeliness audit-mk5d-closure-1-c0b6275b exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass plan-status audit-mk5d-closure-1-c0b6275b exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc

- pass plan-status node-tools-plan-status-check exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- payload 06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc base=1d994bb7a2f2b9409c6eb4d1b191af1966c8babb paths=["docs/context/codebase-map.md", "docs/logs/2026/12-21.md", "docs/plans/model-knowledge-ingestion/2026-12-21-2-mk5d-dict-vfs-inventory-plan.md", "docs/reports/model-knowledge-ingestion/README.md", "docs/reports/model-knowledge-ingestion/completeness-report.json", "docs/reports/model-knowledge-ingestion/gap-registry.json", "docs/roadmaps/model-knowledge-ingestion-roadmap.md", "tools/ingest-orm.mjs", "tools/tests/ingest-orm.test.mjs"]

## Draft Review Record

（receipt region — append-only）
- dispatch review #review-t6-mk5d-1-d9539e77 to t6-reviewer
- 2026-12-21：iteration 1，共识 approved #review-t6-mk5d-1-d9539e77
  - Independent reviewer t6-reviewer verified the plan against the live kms repo (main 1d994bb) with /Volumes/data2/app/nop-app-erp read-only. All 8 dict files confirmed live at the stated paths (7 in erp: module-common-service erp/doc-status, erp-md posted-status+cash-flow-type, erp-mfg simulation-status+simulation-param-type, erp-drp simulation-status+simulation-param-type; wf/approve-status in nop-entropy nop-wf-meta — /Volumes/data2/app/nop-entropy is a symlink → nop-entropy-wt/nop-entropy-master, note added to Decision 1). Live danglingDictRefs=84 re-measured; the draft's per-name split was wrong (wf 37/erp-doc-status 27, and "37+27+…=84" mis-summed to 72) — corrected by this review to measured wf 48 / doc-status 28 (+2+1+1+1+2+1=84 ✓). erp VFS dict count measured 300 (draft said ~200 — corrected), platform side 163 across ns core 29/meta 39/code 16/ai 16/datav 15/auth 9/wf 6; allowlist {wf,auth,core} judged an adequate declared subset; erp VFS duplicate-name check by `<ns>/<name>` = 0 conflicts. xml-loose.mjs skipMisc comment branch confirmed at L95-98 (comments dropped at parse time, and module-purchase orm L24 `<dict-name>` verified inside a `<!--…-->` header comment closing at L25) — the description-erratum/no-parser-change scope is correct; the live gap-registry entry indeed still carries the "includes comment placeholder artifacts" wording, so the erratum is required. ingest-orm.mjs claims confirmed: dict extraction L53-71 (draft said L55-71, corrected), unresolvedDictRefs L180-183, run() module enumeration L349-355 with .sort(); TOOL.version 1.1.0 → planned 1.2.0 correct. Consumer impact verified by code read: indexes.dictToFields is built only from f.dict bindings (ingest-orm.mjs L218-225) so VFS definitions cannot enter MC-04 (check-model-consistency.mjs L317/L434 read only that binding face); knowledge-query orm channel is one chunk per entity (walk.ts ormEntityChunk, chunkEstimate = entities) and does not read the new manifest keys — chunk counts unchanged; the Baseline now records this evidence. Decision hardening by this review: deterministic sorted scan output required for byte-identical reruns (Decision 2), allowlist-fallback per-ns `resolvedBy` annotation (Decision 1), non-fatal duplicate-name diagnostic judged consistent with missing-dict semantics. Gap-resolution wording and evidence chain (84 backlinks + 8 dict paths + dual-approver note + erpCommit a5d0320cf, confirmed live in erp git log) adequate; Roadmap Adjudication no-new-tick stability note satisfies commit-plan gating per mk5b/mk5c precedent. Verify battery executed live: self-test exit=0, node --test ingest-orm.test.mjs pass, doc-refs exit=0 (mk5c closure already fixed the 3 [local] refs — Verification gate tightened accordingly), doc-timeliness exit=0, plan-status re-run post-verdict. Verdict: APPROVED with the above mechanical corrections applied.

## Verification Rerun（t6-auditor，2026-12-21，run-id audit-mk5d-closure-1-c0b6275b）

- pass self-test audit-mk5d-closure-1-c0b6275b exit=0
- pass test audit-mk5d-closure-1-c0b6275b exit=0
- pass doc-refs audit-mk5d-closure-1-c0b6275b exit=0
- pass doc-timeliness audit-mk5d-closure-1-c0b6275b exit=0
- pass plan-status audit-mk5d-closure-1-c0b6275b exit=0

- non-verify detail:
  - self-test 13 fixtures 全 pass（含 mk5d 新增 5 fixture）；test 9/9 pass。
  - 独立复跑全量再生两次至临时目录（19 modules / 481 entities / 7619 fields / 293 dicts / 1208 relations）：两两逐文件 byte-identical（modulo `ingestedAt`），且与 `analyzed/erp-orm/` 现盘 24 文件全数一致（modulo `ingestedAt`）；manifest `totals.unresolvedDictRefs` 面 dangling=0，tool 1.2.0。
  - dictSources/vfsDicts/dict-inventory.json 实测：app 300 / platform 163 / total 463；4 个抽样 dict 名（wf/approve-status platform-vfs、erp/doc-status module-common-service app-vfs、erp-md/posted-status、erp-mfg/simulation-status）各恰一条 inventory 记录，文件实存、sha256 在案。
  - false-positive 独立复核：4 名各抽 1 条 backlinked 字段（module-assets ErpAstMovement.docStatus → erp/doc-status DRAFT/ACTIVE/CANCELLED；module-purchase approveStatus + ErpPurDocStatus 常量 UNSUBMITTED/APPROVED/REJECTED → wf/approve-status 四态；module-manufacturing postedStatus → erp-md/posted-status DRAFT/POSTED/CANCELLED；ErpMfgConstants.SIMULATION_STATUS_DRAFT/RUNNING/COMPLETED/ARCHIVED 与 erp-mfg/simulation-status options 逐一相符）。dict option 值与引用字段/常量用法一致，裁定成立。
  - conflicts=14 全部落 `/Volumes/data2/app/nop-entropy/_tmp/cg-bench/targets/` scratch（nop-core 8 + nop-xlang 6 同名副本 vs nop-kernel 正身），erp 侧 0，非致命诊断语义成立。
  - committed 快照：gap-registry resolved-false-positive 条目实测 ormBacklinks=84（per-name 48/28/2/1/1/1/2/1=84 ✓）、dictFiles=8、erpCommit a5d0320cf、双 approver 证据、description ERRATUM 勘误在案；completeness-report 内容与 analyzed 现盘逐字节一致（仅 `_generatedArtifact` 差异）；两快照均带 `_generatedArtifact` 溯源、tool 1.2.0。
  - roadmap M-K5 行 tick 状态不变、仅行内补记（git diff 1 行）；README mk5d 段含 erp coordinator note（WI-T6 tick 归 erp 会话）。
  - scope 卫生：仓库内另有并发在-flight 文件（tools/ingest-runtime.mjs、tools/knowledge-query/src/{walk.ts,runtime-corpus.ts}、docs/architecture/runtime-knowledge-ingestion.md 等 runtime 工作流），与本计划 9 个 target 文件互不重叠；本审计未触碰 erp 仓。

## Closure

- dispatch audit #audit-mk5d-closure-1-c0b6275b to t6-auditor
- accepted #audit-mk5d-closure-1-c0b6275b: payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc ownership=whole-files independent closure audit PASS — all five verification keys rerun exit=0 by t6-auditor; double regen byte-identical modulo ingestedAt with analyzed/erp-orm and danglingDictRefs=0 at tool 1.2.0; false-positive adjudication independently re-verified on 4/8 dict names (dict.yaml options match referencing orm fields and BizModel/service constants, incl. wf/approve-status in nop-entropy nop-wf-meta and erp/doc-status in module-common-service); manifest dictSources/vfsDicts/dict-inventory.json shapes confirmed; vfsDictConflicts=14 all nop-entropy/_tmp scratch, non-fatal; committed gap-registry resolved-false-positive entry carries 84 backlinks + 8 dictFiles + erpCommit a5d0320cf + dual-approver evidence + description erratum, both snapshots refreshed with _generatedArtifact at tool 1.2.0; README acceptance + erp coordinator note present; roadmap M-K5 tick unchanged with inline 补记 only; scope clean vs concurrent in-flight runtime workstream files. date=2026-12-21 auditor=t6-auditor ownership=whole-files

## Deferred But Adjudicated（预案，执行时如实裁定）

### dict.yaml option 级语义解析

- Classification: `watch-only residual`
- Why Not Blocking Closure: 本切片交付清单/解析面；option 级语义（跨 dict 校验、i18n 面）无现存消费方。
- Successor Required: `yes`（触发条件：出现需要 dict option 语义的 KMS 能力，如 MC 族新增 dict 内容校验）

### MC-04 registry 语义

- Classification: `watch-only residual`
- Why Not Blocking Closure: MC-04 用绑定面（dictToFields），不受本切片影响；若未来 MC-04 改对定义面校验，VFS 清单已就绪。
- Successor Required: `yes`（触发条件：MC-04 语义变更）

## Recommended commit paths（audit-confirmed 2026-12-21，t6-auditor）

- docs/plans/model-knowledge-ingestion/2026-12-21-2-mk5d-dict-vfs-inventory-plan.md
- tools/ingest-orm.mjs
- tools/tests/ingest-orm.test.mjs
- docs/reports/model-knowledge-ingestion/gap-registry.json
- docs/reports/model-knowledge-ingestion/completeness-report.json
- docs/reports/model-knowledge-ingestion/README.md
- docs/roadmaps/model-knowledge-ingestion-roadmap.md
- docs/context/codebase-map.md
- docs/logs/2026/12-21.md


## Execution

- Executor: t6-executor
- run-id t6-executor-20261221-mk5d-1，2026-12-21

### Proof lines（exit 值为实跑原始值）

- pass self-test t6-executor-20261221-mk5d-1 exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass test t6-executor-20261221-mk5d-1 exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass doc-refs t6-executor-20261221-mk5d-1 exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass doc-timeliness t6-executor-20261221-mk5d-1 exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc
- pass plan-status t6-executor-20261221-mk5d-1 exit=0 payload=06f551d599dee355dcfeeadc4e37072dc12562f2b0469c3075ed12b2aea747cc

- non-verify detail:
  - self-test：`node tools/ingest-orm.mjs --self-test` exit=0——既有 fault/clean/missing-dict fixture 全数通过 + mk5d 新增 5 fixture（vfs-app-resolution / vfs-platform-resolution / vfs-allowlist-fallback / comment-artifact 零计数回归 / vfs-duplicate-conflict）全 pass。
  - test：`node --test tools/tests/ingest-orm.test.mjs` exit=0 全绿——既有断言语义未改（version 1.1.0→1.2.0 机械更新），新增 4 用例（scanVfsDicts 排序/过滤/target·_dump 排除、重名冲突诊断、unresolvedDictRefs 三源 defined 集合 + allowlist 语义、symlink 平台根扫描）。
  - doc-refs / doc-timeliness：exit=0（mk5c 收口修复后 main 基线，本计划未新增违规）。
  - plan-status：receipt integrity PASS（rawStatus=active；delivery-ready 需 independent closure acceptance，归收口审计）。

### Measured（Phase 3 再生实跑，ingest-orm 1.2.0）

- **danglingDictRefs 84 → 0**（`analyzed/erp-orm/manifest.json` 实测；GAP-dangling-dict-refs 不再生成，resolved-false-positive 条目落在 committed 快照）。
- dict 定义面：orm dicts **293** ∪ app VFS **300** ∪ platform VFS **163** = **463** dict.yaml 文件；`dictSources` 去重名后 293 orm / 7 app-vfs / 149 platform-vfs。
- 84 条历史 ref per-name 实测复核：wf/approve-status 48 / erp/doc-status 28 / erp-drp/simulation-status 2 / erp-drp/simulation-param-type 1 / erp-md/posted-status 1 / erp-md/cash-flow-type 1 / erp-mfg/simulation-status 2 / erp-mfg/simulation-param-type 1 = 84 ✓（与 Baseline/Review 一致）。
- 8 个 dict 名全部在 manifest/dict-inventory 解析（app 7 + platform wf/approve-status 1），路径与 Baseline 列表逐一相符；平台侧走 symlink 缺省根 `../nop-entropy` 实扫 163 ✓。
- **诚实偏差：VFS 重名冲突实测 14（计划预期 0）**——全部位于平台侧 `nop-entropy/_tmp/cg-bench/targets/` scratch 基准副本（nop-core 8 + nop-xlang 6，与 nop-kernel 正身同名）；erp 侧实测 0。按非致命诊断语义如实登记于 manifest `vfsDicts.conflicts` + dict-inventory.json + README/日志，不抛错、不发明名字。erp 重名（Decision 2 关切）为 0，Baseline 判断成立。
- committed 快照：`docs/reports/model-knowledge-ingestion/{gap-registry.json, completeness-report.json}` 重摄（tool 1.2.0 + `_generatedArtifact` M-K1/M-K5 先例）；gap-registry resolved-false-positive 条目含 84 backlinks 全量保留 + 8 dict 文件路径 + erpCommit a5d0320cf + 双 approver 共识 + description 勘误（"includes comment placeholder artifacts" 不准确：xml-loose skipMisc 解析期丢注释，模板占位从未计入）。
- 消费面复核：MC-04 dictToFields 仍只读绑定面；knowledge-query 不读新增 manifest 键——本切片未触碰两者。
- erp 仓零写入；erp 侧 WI-T6 tick 归 erp coordinator（README mk5d 段 coordinator note 在案）；roadmap M-K5 tick 状态不变（行内补记，snapshot 前定稿）；本次未 git commit（dispatch 约束）。