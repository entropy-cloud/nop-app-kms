# 2026-12-27-2340 Closure Audit — M2-WI5 E2 Reference-Integrity + Resolution-Tiering Engine

- Auditor: aud-wi5-a（独立闭审，非执行方 exe-wi5-a、非 draft 评审 rev-wi5-a）
- Plan: `docs/plans/dsl-semantic-analysis/2026-12-27-2310-wi5-e2-reference-plan.md`
- Receipt: `#audit-r1-2026-12-27-2310-wi5-e2-reference-plan-1-d583def1`
- Verdict: **pass**（零 P0、零 P1；1 条 P3 已当场销账）

## Verify 复跑（全部独立执行）

| Key | Command | Result |
| --- | --- | --- |
| ref-tests | `node --test tools/tests/e2-reference-engine.test.mjs` | 13/13 pass, exit 0 |
| ref-verdicts | `node tools/e2-reference-engine.mjs --erp-root … --schema-root … --out tools/data/dsl-semantic-view/e2-verdicts.json` | exit 0；sha256 `bf399e66c44e5eb93a1ae7c9894d0c56efe2f0f502a39cd44dea4fa7b20d912e`；runId `5a2088fd6c5e36d44b6526147d7ff4d4698722ae3ce76ad508ef182c639beafe` |
| ref-determinism | 同命令第二次重跑 | `/tmp` 重跑输出与交付文件 `cmp` 逐字节一致，同 runId |
| doc-checks | `npm run check:docs` | exit 0 |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | exit 0，receipt integrity PASS；闭审收尾后 delivery-ready |

## 实质抽样（对钉定 commit c889aab2f 独立复核）

1. **R1 resolved inject 边**：verdicts 抽样边 `bean:app.erp.ast.service.processor.ErpAstAssetCapitalizationApproveProcessor`（tier literal/measured，tierSource beans-face-id）→ `git -C nop-app-erp grep c889aab2f` 实证 `module-assets/erp-ast-service/src/main/resources/_vfs/erp/ast/beans/app-service.beans.xml:169` `<bean id=…>` 在场。
2. **dict 悬空 witness**：真实语料 WI3 P3 无 dict 候选边 → `skipped(no-wi3-candidate-edge-dict)`（NOT-APPLICABLE(0 inputs) 如实登记，不伪造悬空）；`dict closed-face miss → violated witness` 为**夹具正例**（test :336–343：`t/ghost-dict` miss → violated witness `dangling dict reference`，`t/approve-status` hit → resolved，均绿）。
3. **witness 纪律**：真实语料三规则 violated=0；测试机器校验（:181–188）violated 必带 `{subjectId,file,line,model}` 且 line 为正整数，unprovable/skipped 禁带 witness/subjectId/trace 键——实测 5+1+1 条 unprovable / 1 条 skipped 全封闭 reason 零 witness。
4. **梯队纪律（源码复核）**：`tools/e2-reference-engine.mjs` `TIER_ALLOWED_EPISTEMIC` 封闭映射（xbiz-declared/literal 仅 measured；codegen-crud/name-match 仅 heuristic）+ R3 每边断言越界即 violated（:766–777）、消费面升格扫描（:780–791）——不存在任何把 heuristic 梯队表述为 xbiz-declared 的代码路径；升格检出夹具实证（test :373–386）。

## 判定面核对（e2-verdicts.json 实测）

- R1：inject 141→137 resolved，4 边 1 目标 `nopWorkflowManager` unprovable(platform-bean-layer-external)；action 三梯队显式（xbiz-declared 148 / bizmodel-annotation 130 / codegen-crud 278）；2,197 unprovable(bizmethod-surface-unmeasured)；selection 50 值 4 边 resolved（2 唯一 subjectId）46 unprovable(selector-declared-surface-miss)；xlib 1,472 unprovable(platform-xlib-layer-external) + `UNMODELED(xpl-generation)` 承接；i18n 2,984 unprovable(platform-i18n-key-layer-external)；config `skipped(no-declared-config-key-face)` 声明性缺席代码路径在场（:476–479）。
- R2：三图 inheritance 230 边 / invoke 0 边 / selector 114 边，0 环 → proved；90 unprovable(invoke-target-missing) watch-only（与 gap-registry 对齐，绝不伪造 violated）。
- R3：faceEdgesScanned 636、faceTierUpgrades 0、gapsSumRecomputed 109 = gapsTotalFace 109、issueCandidates 0、resolvedEdgesAsserted 697。
- 四 ledger 与**现场重读**的 `analyzed/erp-string-bindings/report.json` + `gap-registry.json` 逐项一致：viewResolution 325（144/126/55，danglingEdges 0）、injectResolution 122/121/unresolved 4（nopWorkflowManager）、gapsTotal 109 = 4+90+15、edgeCounts 636 = 90+141+80+325。`issueCandidates=0` 属实（三梯队 faceTierAgree 270/270 + 55 边无候选边 + 0 升格，无静默分歧）。
- `erpHeadObserved=0a922ee97` ≠ revisionRef `c889aab2f` → `unprovable(head-divergence)` 如实登记，全部内容读取钉定 revisionRef committed-only（ERP HEAD 实测 0a922ee97，c889aab2f 为其祖先，merge-base 验证）。

## 诚实边界

- xlib tag 引用为静态字面登记（`platform-xlib-layer-external`），XPL 求值维持 `UNMODELED(xpl-generation)` 未触碰；
- config key skipped 为声明面缺席的显式登记，非静默通过；
- invoke-target-missing 90 维持 watch-only unprovable，零伪造 violated。

## Plan 纪律

- `- Executor: exe-wi5-a` 在场；7 条 pass 行（5 verify 键 + ref-tests 三阶段真实重跑）；draft receipt `#review-r1-2026-12-27-2310-wi5-e2-reference-plan-1-966623c3` dispatch/pass 配对完整；闭审前 `## Closure` 为空；roadmap WI5 checkbox 未勾（本审计未触碰）；status 保持 `active`（completion derived）。

## Findings

- **P3**（唯一）：执行方遗留 Phase 1/2 各 2 个 `（Phase 3 统一）` exit-criteria checkbox 未勾（共 4）。Rating rationale：纯记账遗漏，行为与证明均已落地；Phase 3 自身 exit criteria 已全勾、log 条目含 record-note 评估、owner doc 未改动且有据。Why-new：WI4 同型计划在闭审前已由执行方勾销，本计划遗漏，非既有 finding 重复。Disposition：闭审按现实证据（owner doc 无缺陷未改、log 含 record-note 条目在 `docs/logs/2026/12-27.md` 顶部）当场勾销并注明复核方，同 WI4 先例；无需独立 carrier。
- 无 P0/P1/P2。

## 派发面差异澄清（对 dispatch brief，非 engine 缺陷）

- brief 预期 "dict violated dangling witness / config skipped(no-declared-face)" 落在**真实 verdicts**：实际真实语料 dict 0 候选边 → skipped（violated witness 仅夹具），config skip reason 实际为 `skipped(no-declared-config-key-face)`。两者均为诚实登记，非缺陷。
- brief 预期 selection "50→2 resolved 48 unprovable"：实际 4 边 resolved / 46 unprovable（对应 2 唯一 subjectId），引擎内部自洽（4+46=50）。

## 交付面

- Plan `## Closure` 已按 guide grammar 落 dispatch + accepted 同 id 回执；`plan-status --check` 复跑 delivery-ready。
- 本审计修改文件：plan（4 checkbox 勾销 + `## Closure` 回执）+ 本审计记录。未 commit；未触碰 roadmap、`analyzed/`、`packages/kms-*`、WI1–WI4 工具与并行会话文件。
