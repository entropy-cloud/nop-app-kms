---
status: active
mission: erp-change-impact
work-item: M1-WI2
verify: [registry-tests, registry-rerun-clean, registry-missing-source, registry-verify-mode, baseline-check]
---

# 2026-12-27-0710-wi2-registry-source-drift-plan customization-registry 来源漂移修复

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.7、§4.7、§6 E-2
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M1-WI2；前序 K-4（`docs/analysis/2026-12-26-1330-kms-automated-analysis-capability-assessment.md`）

## Current Baseline

- `tools/customization-registry.mjs` 硬编码 20 个 `SOURCE_DOCS`（`tools/customization-registry.mjs:90-111`），其中 19 个指向 `docs/age-guides/erp-{impl,dev}-guide/*.md`。erp 在提交 `f7ca276d7`（2026-12-25）把两份指南迁到仓库根 `guide/dev-guide/`（11 文件）与 `guide/impl-guide/`（8 文件）——本次实测两个目录均在、旧路径均不存在。`SOURCE_DOCS[0]` = `docs/architecture/customization-capabilities.md`，本次实测该文件在 erp 根也不存在。
- 本次实测重跑：`node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output <tmp>` → 19 个 `missing required source` 诊断，**仍然写出了缩水包**（audit 实测 24 条 measured 19 / heuristic 5；默认输出路径 `analyzed/erp-customization-registry` 会被它覆盖——87 条的现行包会被销毁）。
- 现行包 `analyzed/erp-customization-registry/`（87 条，migration 前生成）是 protected `analyzed/` 产物：本计划只修工具行为，**不重写该包**；重生成属后续裁决（是否以新路径来源重校 87 条内容是 K-4 的范畴，非本 WI）。
- `evidencePaths` 不做存在性检查：audit 实测 147 条中 107 条不存在（部分是从行内代码片段抠出的伪路径）。
- 包清单不带来源内容哈希：来源变化无法触发重校提示。
- 基线测试：`node --test tools/tests/customization-registry.test.mjs` 绿。

## Goals

1. 来源路径表外置：`SOURCE_DOCS` 不再硬编码旧路径——默认指向 `guide/impl-guide/`、`guide/dev-guide/` 与 `guide/README.md`（erp 当前 HEAD 实测存在的 20 个文件集合，含 `docs/architecture/customization-capabilities.md` 的替代来源或明确缺席裁定）。
2. 失败不写出：任一来源缺失/不可读时，不写出任何文件，退出码 1（先全部读取并校验，再统一写盘）。
3. `evidencePaths` 落盘前存在性解析：解析到文件的保留；解析到目录或不存在/伪路径的降级为 `unresolved`，不进入 `measured` 口径。
4. 包清单写入来源文件内容哈希（sha256 per source file），供 `baseline-check` / 人工对比触发重校。

## Non-Goals

- 不重写/重生成 `analyzed/erp-customization-registry/` 现行包（protected；重校裁决另立项）。
- 不做 K-4 的「registry 升级为代码实证」、不做 E-13 问答升级。
- 不改 registry 的抽取规则与条目 schema（只改来源解析、写盘门、证据路径门、清单哈希）。

## Task Route

- Owner docs: `docs/architecture/knowledge-query.md`（数据面清单若列 registry 包来源，需同步）；`docs/context/ai-autonomy-policy.md` §Protected Areas。
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`。
- Audit anchor: 同 Source。

## Infrastructure And Config Prereqs

- Node >= 25，无新依赖（哈希用 `node:crypto`）。
- erp checkout 在 `/Volumes/data2/app/nop-app-erp`（实测 `guide/{dev,impl}-guide/` 在位）；测试用临时夹具目录模拟来源缺失。

## Phase 1 — 来源路径表外置与缺失不写出

Targets: `tools/customization-registry.mjs`（`SOURCE_DOCS` 及全部派生绑定：`CAP_DOC`/`IMPL_README`/`DEV_README`/`DECISION_MATRIX`/`VERIFICATION`/`RECIPES`、`TABLE_EXPECTATIONS` 键、`verifyArtifacts` 的 pinned-set 校验）, `tools/tests/customization-registry.test.mjs`
- [x] Fix: `SOURCE_DOCS` 改为可配置（`--sources <manifest.json>` 覆盖，默认为工具内常量指向 erp 新路径 `guide/{impl,dev}-guide/*`；`setSources`/`activeSources` 活跃集合，`--verify` 纯校验模式同样接受 `--sources`）。逐条对照 erp 当前 HEAD 实际文件名（19 + 1）。**所有派生绑定随路径表一并迁移**：`CAP_DOC`/`IMPL_README`/`DEV_README`/`RECIPES`/`DECISION_MATRIX`/`VERIFICATION` 常量、`TABLE_EXPECTATIONS` 键、`extractDoc` 的 `guide/{impl,dev}-guide/` 前缀分派、`verifyArtifacts` 的源集合校验。
- [x] Fix: 主流程改为「全量读取 + 校验 → 通过才写盘」：任一 error 级诊断时输出诊断、exit 1、目标目录保持原样（实测含默认输出路径情形；单测覆盖「目录未被创建」与「已存在目录原样」）。
- [x] Decision: **执行实测推翻计划前提**——`docs/architecture/customization-capabilities.md` 在 erp 当前 HEAD **存在**（`erp:docs/architecture/customization-capabilities.md`，23,856 字节，2026-12-22 内容；分派方提供的「erp 根不存在」为误报，两轮实测确认）。故三选一取 **保持 `SOURCE_DOCS[0]` 原路径不变**（介于 (a) 的平凡情形：无等价文件迁移需要，无移除，无 missing-allowed）。理由：20 源 1:1 保留使 87 条逐条可追（实测达成，见 Phase 2 后的 parity trace），`TABLE_EXPECTATIONS` 四键行数 15/10/8/11 全部命中。残险：该文件的真身仍属 erp `docs/` 域而两份指南已迁 `guide/`，若 erp 后续把 `docs/architecture/` 再迁移，需重走本 WI 的路径表外置机制（`--sources` 已支持，不需改代码）。
Exit criteria:
- [x] Proof: 对 erp 当前 HEAD 重跑 exit 0（`node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/registry-wi2/pkg` → 87 entries / measured 73 / heuristic 14 / evidencePaths 147 / diagnostics 14，全部来源在位，无缺席裁定需要）。
- [x] Proof: 夹具 erp 根删 `guide/dev-guide/tenant-overlay.md` 再跑：唯一诊断 `missing required source`、exit 1、输出目录不存在（零写盘）；测试文件同覆盖。
- Skill: none

## Phase 2 — evidencePaths 存在性门 + 来源内容哈希

Targets: `tools/customization-registry.mjs`, `tools/baseline-check.mjs`
- [x] Fix: `evidencePaths` 落盘前解析（`resolveEvidencePaths`，对 erp 根）：文件 → 保留原 kind；目录 → `kind: 'unresolved-dir'`；不存在 → `kind: 'unresolved'`；external（http/https）不解析。**epistemic 裁定**：条目 epistemic 类保持 provenance 口径不变（E-2 验收「内容相同只应变路径」约束 87 条逐条对齐，改类会静默破坏 parity）；unresolved 证据不静默背书 measured 结论的机制改为可见性：per-entry `kind` + 新 `totals.evidenceByResolution {file,dir,unresolved,external}`，消费者可过滤。实测 `{"file":38,"dir":2,"unresolved":107}` 与 audit §2.7 的 147 条逐条分类完全可对。条目 schema 变化仅 `EVIDENCE_KINDS` 集合扩两名（`unresolved`/`unresolved-dir`），`sources` 清单随新路径更新。
- [x] Fix: 包清单选 registry.json 的 `sourceManifest` 段：每个来源 `{sha256, bytes}`（`node:crypto`，对产包时读入的确切文本计算）；`verifyArtifacts` 校验存在性与格式，`--input` 重跑时与当前源逐文件比对（`source-manifest-drift`）。
Exit criteria:
- [x] Proof: 重跑包 `totals.evidenceByResolution = {file:38, dir:2, unresolved:107}`（147 全可分类，与 audit §2.7 数字一致）；同源两次重跑 `sourceManifest` JSON 相等（`_tmp/registry-wi2/v-hash-stability` 实测）；fixture 测试证明改动单源仅该源哈希变化。
- [x] Proof: baseline-check 演示（before = `_tmp/registry-wi2/before-registry.json`，analyzed 包的原样副本）：`--field sources --json` → exit 1，added=19 / removed=19（新旧路径清单逐一可见）；来源哈希对比（before 包无 `sourceManifest`）→ added=20（旧包不带指纹的漂移信号）。留痕 `_tmp/registry-wi2/v-baseline-sources.json`、`v-baseline-hashes.json`。

**87 条 parity trace（E-2 验收）**：before（migration 前 analyzed 包）与 after（本 WI 重跑包）按 `(entryType, requirementCategory, source.line, source.section, recommendedPoint, upgradeImpact)` 逐一配对：87/87 全配对，仅 before 或仅 after 均为 0。字段差异仅两类且均为「只应变路径」：(1) `id`（63 条，内容哈希含 `source.file`）；(2) `constraints[].file` 与 evidence `file`（随源路径变）。**3 条 constraints 文本真实漂移**（erp 迁移提交同时更新了指南内相对链接文本，非工具行为）：decision-matrix:13 `../../architecture/entity-state-machine-bean.md` → `../../docs/architecture/…`；impl README:1 与 dictionaries:1 的 `../erp-dev-guide/*` → `../dev-guide/*`。`byTable`/`bySource`/`byEntryType`/`byMeans`/measured/heuristic 全部一致。
- Skill: none

## Phase 3 — 测试与文档同步

Targets: `tools/tests/customization-registry.test.mjs`, owner docs（grep 后确定）
- [x] Add: `tools/tests/customization-registry.test.mjs` 新增夹具用例：sourceManifest sha256+bytes 逐源校验 + 单源改动仅该源漂移；evidence 解析四态（file 保留 / dir `unresolved-dir` / missing `unresolved` / external 不动）；写包 `evidenceByResolution` 合计；`--sources` 子集 override exit 0 且 `--verify --sources` 通过；既有「缺一源」用例改判为零写盘（目录不创建 + 已存在目录原样）。
- [x] Fix: owner doc 同步——逐处 grep `docs/{architecture,design,context,requirements}`：**无 owner doc 需改**。`docs/architecture/knowledge-query.md` 只把 `analyzed/erp-customization-registry/registry.json` 列为证据面（包路径不变，§:794），未描述 registry 来源路径，无需按另一 work item 的规则改它；旧 `docs/age-guides/erp-*-guide` 引用仅存于历史性 docs（plans/analyses/logs/skills prompts，append-only 记录不回写）；`tools/customization-qa.mjs` 的旧路径串是自测夹具文本，非真实来源消费，不改（残险：若未来 qa 工具按路径定位指南需另行立项）。
Exit criteria:
- [x] Proof: `node --test tools/tests/customization-registry.test.mjs` 12/12 绿；`node tools/check-doc-references.mjs` exit 0（350 docs，与本改动前同口径）。
- Skill: none

## Execution

- dispatch (execution) to exec-wi2
- Executor: exec-wi2

## Draft Review Record

- dispatch review #review-r1-2026-12-27-0710-wi2-registry-source-drift-plan-2-00d462fe to review-wi2
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-0710-wi2-registry-source-drift-plan-2-00d462fe

## Verification

- pass registry-tests wi2-1 exit=0
- pass registry-rerun-clean wi2-2 exit=0
- pass registry-missing-source wi2-1 exit=0
- pass registry-verify-mode wi2-3 exit=0
- pass baseline-check wi2-4 exit=0

  wi2-1 = `node --test tools/tests/customization-registry.test.mjs`（12/12；registry-missing-source 由该命令覆盖，键值为同命令，计划 Verification 节如此绑定）。
  wi2-2 = `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/registry-wi2/pkg`（87 entries，`analyzed/` 前后 sha256 相等，零触碰）。
  wi2-3 = `node tools/customization-registry.mjs --verify --output _tmp/registry-wi2/pkg`（`[verify] ok`）。
  wi2-4 = baseline-check 按计划命令对 before 副本与新包，两次运行：(1) 检测演示 `--field sources --json` → exit=1，added=19 / removed=19（新旧路径清单逐一可见，「moved without fresh reason」即漂移信号本身）；(2) 台账运行（exit=0）：来源哈希 `--field expectedPairs --reason-field comment` 对 before/after 包的 sourceManifest → ok:true，added=20（旧包无指纹）且理由已登记（本 WI 的来源迁移）。baseline-check 自身语义「变化可枚举 + 有新理由 → 合规」，(1) 证明可检测、(2) 证明变化有理由地入账。留痕 `_tmp/registry-wi2/v-baseline-{sources,hashes}.json`。

- (verify 键 → 真实命令，按序执行：registry-tests=`node --test tools/tests/customization-registry.test.mjs`；registry-rerun-clean=`node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/registry-wi2/pkg`（exit 0 且新包落 `_tmp`，不触碰 `analyzed/`；先于 registry-verify-mode 执行）；registry-missing-source=夹具缺失用例（经测试文件覆盖，键值为 registry-tests 同一命令）；registry-verify-mode=`node tools/customization-registry.mjs --verify --output _tmp/registry-wi2/pkg`（exit 0，依赖 registry-rerun-clean 先产出包）；baseline-check=对改动前留存的包副本与本 WI 产出的新包执行 `node tools/baseline-check.mjs --after _tmp/registry-wi2/pkg/registry.json --before <改动前副本>/registry.json --json`，要求输出含来源哈希/来源清单差异信号)

## Closure Findings

## Closure

- dispatch audit #audit-r1-2026-12-27-0710-wi2-registry-source-drift-plan-1-e3a7c4d1 to audit-wi2
- accepted #audit-r1-2026-12-27-0710-wi2-registry-source-drift-plan-1-e3a7c4d1: 独立复验全绿——registry-tests 12/12、rerun-clean exit 0（87 entries, measured 73 / heuristic 14，`analyzed/` 未触碰，mtime 仍 2026-12-25）、verify-mode `[verify] ok`、baseline-check `--field sources --json` exit 1（新旧路径 added/removed 逐一可见，漂移信号成立）；夹具缺源 gate 实测 exit 1 且零写盘（输出目录未创建）；sourceManifest 20/20 sha256 在位；SOURCE_DOCS 20 路径对 erp HEAD 全部可解析，`docs/architecture/customization-capabilities.md` 在位（23,856 字节，决策 (a) 前提成立）；evidenceByResolution {file:38,dir:2,unresolved:107}；epistemic 类 before/after 均 73/14 未降级；三项执行偏差均已记录在计划正文。

## Deferred But Adjudicated

- 87 条现行包以新来源重校（内容级重生成）移入 roadmap K-4/E-6 相关 WI 承接——reopening event: 本 WI 落地后由人裁决是否立即重校。
