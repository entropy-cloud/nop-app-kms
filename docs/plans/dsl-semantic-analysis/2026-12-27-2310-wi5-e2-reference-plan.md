---
status: active
mission: dsl-semantic-analysis
work-item: M2-WI5
verify: [ref-tests, ref-verdicts, ref-determinism, doc-checks, plan-status-check]
---

# 2026-12-27-2310-wi5-e2-reference-plan E2 引用完整性与分辨率分层引擎（M2-WI5）

> Source: `docs/design/nop-dsl-semantic-analysis.md` §5 E2（三条 `(输入原语, 泛型算法, 输出四值判定)` 规则）/§3.0（P3 `RefKind` 与分辨率分层）/§6；`docs/roadmaps/dsl-semantic-analysis-roadmap.md` M2-WI5
> Related: `tools/dsl-fact-model.mjs`（WI3 P3 edges：字面量/候选边全 `heuristic` + `resolutionTierPolicy`）、`analyzed/erp-string-bindings/`（edges/resolution/report：636 边、141 inject 行 / 122 目标 / 121 resolved、viewResolution 325 边三梯队 0 dangling、featureJoin 54 绑定 15 gaps）、`analyzed/erp-assembly/{actions,beans}.json`、`tools/e1-declaration-engine.mjs`（WI4 引擎范式）

## Current Baseline

- **WI3 P3 事实**（runId `b1ae4ec0…`）：`p3.edges` 为字面量/候选边（`epistemic:"heuristic"`、`resolutionTier:"heuristic"`、`targetKind:"bean|action|…"`），`p3.featEdges` 21 条，`p3.resolutionTierPolicy` 登记分层策略；P5 `view-binding` 消费通道已在场。
- **既有 string-bindings 权威测量面**（消费不重扫）：`report.json#viewResolution` 325 view-action 边（xbiz-declared / bizmodel-annotation / codegen-crud 三梯队，0 dangling）；`injectResolution` 122 目标 121 resolved（1 平台 `nopWorkflowManager`）；`featureJoin` 54 绑定（35 direct / 19 entity-level）/ 15 join gaps；`edgeCounts` 与 `gapsTotal`（109 gaps：unresolved-inject / dangling-view-ref / invoke-target-missing / feature-join-unmatched）。
- **WI4 引擎范式**：`tools/e1-declaration-engine.mjs` 已建立四值 verdict 信封、witness 纪律、`erpHeadObserved` 登记、确定性输出——WI5 沿用同一范式。
- 基线验证（真实）：`node --test tools/tests/e1-declaration-engine.test.mjs` 12/12；`npm run check:docs` exit 0；roadmap 4/11。

## Goals

1. 新建 `tools/e2-reference-engine.mjs`：E2 三条规则按 `(输入原语, 泛型算法, 输出四值判定)` 实现，输出 `tools/data/dsl-semantic-view/e2-verdicts.json`（四值 verdict + witness 纪律 + epistemic + 确定性信封，范式同 WI4）。
   - **R1 目标存在性 + 唯一性 + 模块边界**（P3.Ref{RefKind} × P1.SubjectId）：把 WI3 候选边解析到 `SubjectId` 或判悬空/多义——`inject('X')`→`bean:<id>`（对照 `analyzed/erp-assembly/beans.json`）、`@mutation:/@query:`→`entity:…action:`（对照 xbiz 声明 + BizModel 注解命名约定 + 平台 CRUD 封闭集三梯队，梯队在输出中显式标注且永不把 heuristic 升格 measured）、`selection`→`entity:…field:`（xmeta published 域）、`x:gen-extends`/`x:post-extends`→`xlib:<tag>`（对照 xlib 注册表；XPL 段本身仍 `UNMODELED(xpl-generation)` 不求值——这里只做静态登记的 tag 名存在性）、`@i18n:`→`i18n:<key>`、`dict`→`dict:<key>`、config key→`config:<key>`。
   - **R2 有向图可达/环检测**（P3.Ref × P1）：依赖类引用（inheritance/selector `via`）构建有向图，检测环与不可达未声明目标（如 `data-source.dependsOn`、beans parent 链）；环即 `violated` witness。
   - **R3 分辨率分层强制**（P3.Ref × P1）：输出每条解析边的 `resolutionTier ∈ {xbiz-declared, bizmodel-annotation, codegen-crud, literal, name-match}` 与 `epistemic ∈ {measured, heuristic, …}` 的一致性断言——heuristic 升格 measured 即 `violated`（纪律检查规则）；与 `erp-string-bindings` 三梯队结果交叉对账（一致/分歧留痕）。
2. 与既有测量面对账：inject 122/121（1 平台未解析如实登记）、viewResolution 325/0 dangling、featureJoin 54/15 gaps 全部逐项核对并留痕（本引擎结果与 string-bindings 分歧处登记 issue 候选，不静默）。
3. 确定性与保护面同 WI4（键排序、无时钟戳、runId 输入哈希、重跑字节一致、`--out` 入 `analyzed` 拒绝 exit 2）。

## Non-Goals

- 不做消费分型/七通道扫描（WI6/E3）；不做表达式域与多表示差分（WI7/E4）；不做状态轴（WI8）与权限（WI9）；不实现 XPL 求值（xlib tag 存在性是静态字面登记，非求值）；不改 `dsl-fact-model.mjs`/WI1–WI4 工具/`ingest-string-bindings.mjs`/`build-artifact-graph.mjs`/`packages/kms-*`；不写 `analyzed/`。

## Task Route

- Type: `implementation-only change`（新建只读判定引擎 + 确定性 verdicts 输出 + 单测）
- Owner Docs: `docs/design/nop-dsl-semantic-analysis.md` §5 E2（若实现暴露规则表述缺陷，现在时修正）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读 entropy 与 ERP：**分析钉 `--erp-commit c889aab2f`，记 `erpHeadObserved`，divergence 时登记 `unprovable(head-divergence)`**（同 WI4 纪律）；输入面 WI1–WI4 输出 + `analyzed/{erp-assembly,erp-string-bindings,erp-feature-registry}` 只读；输出仅 `tools/data/dsl-semantic-view/` 与 `_tmp/`。
- verify 键 → 真实命令绑定：
  - `ref-tests` = `node --test tools/tests/e2-reference-engine.test.mjs`
  - `ref-verdicts` = `node tools/e2-reference-engine.mjs --erp-root /Volumes/data2/app/nop-app-erp --schema-root /Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema --out tools/data/dsl-semantic-view/e2-verdicts.json`（断言三规则全出、inject 122/121 对账、viewResolution 325 对账、featureJoin 54/15 对账、无 heuristic 升格 measured、epistemic/封闭 reason 齐、无时钟戳、`erpHeadObserved` 登记）
  - `ref-determinism` = 同命令两次重跑 sha256 逐字节一致
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/dsl-semantic-analysis/2026-12-27-2310-wi5-e2-reference-plan.md`

## Phase 1 — R1 目标存在性解析

Targets: `tools/e2-reference-engine.mjs`, `tools/tests/e2-reference-engine.test.mjs`
Skill: none

- [x] Add: R1 七类引用目标解析（inject→bean、@mutation/@query→action 三梯队、selection→field、x:gen/post-extends→xlib tag 静态登记、@i18n:→i18n key、dict→dict key、config→config key），悬空/多义判定带 witness；与 string-bindings viewResolution/injectResolution/featureJoin 逐项对账。
- [x] Proof: `ref-tests` 夹具：七类各正反例（悬空 witness、多义 witness）、对账一致/分歧留痕。
Exit Criteria:
- [x] R1 有夹具背书；真实对账（325/122/54）全核对。
- [x] No owner-doc update required（Phase 3 统一：实现未暴露 §5 E2 表述缺陷，owner doc 未改动——闭审 aud-wi5-a 复核确认）。
- [x] No log entry required（Phase 3 统一：当日 log 已按 Phase 3 决定落含 record-note 评估条目——闭审 aud-wi5-a 复核确认）。

## Phase 2 — R2 图可达/环检测与 R3 分层纪律

Targets: `tools/e2-reference-engine.mjs`, `tools/tests/e2-reference-engine.test.mjs`
Skill: none

- [x] Add: R2 有向图构建（inheritance/selector `via`）+ 环检测（violated witness）+ 不可达未声明目标；R3 resolutionTier×epistemic 一致性断言（heuristic 升格 measured 即 violated）+ string-bindings 三梯队对账。
- [x] Proof: `ref-tests` 夹具：环 witness 正例、自环、分层违规检出、梯队对账分歧留痕。
Exit Criteria:
- [x] R2/R3 有夹具背书；纪律违规可机器检出。
- [x] No owner-doc update required（Phase 3 统一：同 Phase 1，闭审 aud-wi5-a 复核确认）。
- [x] No log entry required（Phase 3 统一：同 Phase 1，闭审 aud-wi5-a 复核确认）。

## Phase 3 — 输出收敛与 owner doc 对齐

Targets: `tools/data/dsl-semantic-view/e2-verdicts.json`, `docs/design/nop-dsl-semantic-analysis.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Add: 落确定性 `e2-verdicts.json`（三规则 verdicts + witnesses + 对账登记 + 局部分母 + UNMODELED 残留承接）。
- [x] Fix: owner doc §5 E2 若实现暴露规则表述缺陷则现在时修正；当日 log 追加含 record-note 评估。
Exit Criteria:
- [x] `ref-tests` / `ref-verdicts` / `ref-determinism` / `doc-checks` / `plan-status-check` 全 exit 0；保护面零改动。
- [x] verdicts 确定性、真实对账留痕、无静默分歧。

## Execution

- Executor: exe-wi5-a

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2310-wi5-e2-reference-plan-1-966623c3 to rev-wi5-a
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-2310-wi5-e2-reference-plan-1-966623c3

## Verification

- pass ref-tests wi5-phase1 exit=0
  - `node --test tools/tests/e2-reference-engine.test.mjs`：13/13 pass（夹具：R1 七类正反例含 dict 悬空 witness / inject 多义 witness、R2 环 witness、R3 升格检出、analyzed 拒绝 exit 2 零写入、真实语料集成确定性）。
- pass ref-tests wi5-phase2 exit=0
- pass ref-tests wi5-phase3 exit=0
- pass ref-verdicts wi5-phase3 exit=0
- pass ref-determinism wi5-phase3 exit=0
- pass doc-checks wi5-phase3 exit=0
- pass plan-status-check wi5-phase3 exit=0

## Closure

- dispatch audit #audit-r1-2026-12-27-2310-wi5-e2-reference-plan-1-d583def1 to aud-wi5-a
- accepted #audit-r1-2026-12-27-2310-wi5-e2-reference-plan-1-d583def1: pass by aud-wi5-a — 独立闭审全绿：5 verify 键独立复跑全 exit 0（ref-tests 13/13；ref-verdicts 复跑再现交付 e2-verdicts.json，sha256 bf399e66c44e5eb93a1ae7c9894d0c56efe2f0f502a39cd44dea4fa7b20d912e，runId 5a2088fd6c5e36d44b6526147d7ff4d4698722ae3ce76ad508ef182c639beafe；ref-determinism 第二次重跑逐字节一致同 runId；doc-checks / plan-status-check exit 0）；三规则实测：R1 inject 141 边 137 resolved（抽样边 bean:app.erp.ast.service.processor.ErpAstAssetCapitalizationApproveProcessor 经 git show c889aab2f 实证 beans.xml:169 在场）+ 4 边 1 平台目标 unprovable(platform-bean-layer-external)，action 三梯队显式 tier 标注（xbiz-declared 148 / bizmodel-annotation 130 / codegen-crud 278，heuristic 梯队永不升格）、2,197 unprovable(bizmethod-surface-unmeasured)，selection 50 值 4 边 resolved（2 唯一 subjectId）46 unprovable(selector-declared-surface-miss)，xlib 1,472 静态 tag 登记 unprovable(platform-xlib-layer-external) 且 XPL 维持 UNMODELED(xpl-generation)，i18n 2,984 unprovable，dict 真实语料 0 候选边 → skipped（悬空 violated witness 为夹具正例，夹具实证）、config 走 skipped(no-declared-config-key-face) 声明性缺席；R2 三图（inheritance 230/invoke 0/selector 114）0 环 proved + 90 unprovable(invoke-target-missing) watch-only 绝不伪造 violated；R3 tier×epistemic 封闭集断言（源码 TIER_ALLOWED_EPISTEMIC 机器强制 + 升格即 violated 夹具实证）+ 四 ledger 与 analyzed/erp-string-bindings report.json/gap-registry.json 现场重读全 aligned（viewResolution 325/144/126/55/0、inject 122/121/4、gapsTotal 109=4+90+15、edgeCounts 636，issueCandidates=0 属实）；erpHeadObserved=0a922ee97 ≠ revisionRef c889aab2f → unprovable(head-divergence) 如实登记；violated=0（真实语料）/unprovable+skipped 全封闭 reason 零 witness（测试机器校验背书）；保护面零改动、roadmap WI5 未勾。1 条 P3（执行方遗留 4 个 Phase 3 统一 checkbox 未勾，闭审按 WI4 先例与现实证据勾销，纯记账非行为缺陷）。审计记录 docs/audits/2026/2026-12-27-2340-closure-audit-wi5-e2-reference.md。

## Deferred But Adjudicated

### x:gen-extends / x:post-extends XPL 生成段的父模型求值

- Classification: `watch-only residual`
- Why Not Blocking Closure: 本 WI 只做静态登记的 xlib tag 名存在性（字面层）；XPL 段求值维持 `UNMODELED(xpl-generation)`（WI2 交付），收敛路径 WI11。
- Successor Required: `yes`（WI11 可选）

### string-bindings gapsTotal=109 的逐项归因收敛

- Classification: `issue-scoped`
- Why Not Blocking Closure: 既有 109 gaps 属 ingest 面历史登记；本 WI 逐项核对后只登记一致/分歧，不重写 ingest 面；真实悬空修复走 issue/上游。
- Successor Required: `yes`（WI10 收敛统一登记）
