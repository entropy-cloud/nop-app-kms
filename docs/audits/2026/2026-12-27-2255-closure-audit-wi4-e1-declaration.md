# 2026-12-27-2255 Closure Audit — dsl-semantic-analysis M2-WI4（E1 声明一致性与派生/影子引擎）

- Plan: `docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md`
- Auditor: aud-wi4-a（独立闭审 subagent；与起草审查 rev-wi4-a、执行 exe-wi4-a 互不相同）
- Receipt: `#audit-r1-2026-12-27-2230-wi4-e1-declaration-plan-1-4e8a21c7` — **pass**（零 P0/P1；P2/P3 无）
- 依据: `docs/age-guides/audit-execution.md` Closure Audit 清单 + `docs/design/nop-dsl-semantic-analysis.md` §5 E1 / §6 判定与证据契约

## Verdict

**pass**。全部 5 个 verify 键独立复跑通过，判定面实质抽样经 git 双 commit 独立复核成立，RANGE 反伪造纪律与 witness 纪律机器核验零违例，plan/roadmap/log 纪律齐备。

## Per-Step Evidence

1. **decl-tests**：`node --test tools/tests/e1-declaration-engine.test.mjs` → 12/12 pass（含真实语料集成测试：四规则全出、R1 真实漂移 witness、RANGE proved(range-consistent)、确定性 runId）。
2. **decl-verdicts**：引擎复跑 exit 0；复跑输出与已交付 `tools/data/dsl-semantic-view/e1-verdicts.json` 逐字节一致。实测：R1 violated=15、R2 violated=114 + `unprovable(type-mapping)`=88（string/int closedPairs）、R3 proved（113 影子边重放 aligned、targets=23、30 derived-absence + 456 overwrite-policy unprovable）、R4 violated=339 + `unprovable(quoted-keyword)`×4 + cross-dialect type-mapping 6,820 + ui-show-grid-semantics×2；`erpCommit=c889aab2f`、`erpHeadObserved=0a922ee97` → `unprovable(head-divergence)` 登记且全部读取钉定 revisionRef；无时钟戳；`verdictContract` 四值封闭集 + epistemic 四类。
3. **decl-determinism**：两次独立复跑 sha256 均 `2260bc792c185a53aca5868ff5fa80f4a6c0a9724504f85eb58654617e3d2d19`，与 plan 记载一致；runId `0eb983c9fc8d7998bdd60bb27cd22535ec28457a01a3fe4a288d2ab4ccd34a74`。
4. **doc-checks**：`npm run check:docs` exit 0。
5. **plan-status-check**：闭审回执写入前 receipt integrity PASS（not delivery-ready，缺 closure acceptance 为预期）；写入后 PASS + **delivery-ready**，status 保持 `active`。
6. **实质抽样**（git show @ c889aab2f 独立复核，非复读报告）：
   - R1：`entity:app.erp.log.dao.entity.ErpLogCarrierConfig.field:apiKey` — ORM `module-logistics/model/app-erp-logistics.orm.xml` 实证含 `apiKey` 列（:146），`_gen/_ErpLogCarrierConfig.view.xml` 全文 0 命中 → 生成列未存活属实。
   - R4：`ddl:erp_ast_asset` — `module-finance/deploy/sql/mysql/_create_erp-fin.sql:135` 副本与 owning `module-assets/deploy/sql/mysql/_create_erp-ast.sql:177` 实证列集分歧（副本 7 列 vs 权威 30 列，missingFromThisFile 26 列清单与实文件一致）。
   - Witness 纪律：468 条 violated 逐条含 `subjectId + file:line + trace`，unprovable 全量封闭 reason 且零 witness 字段 — 机器检查 0 违例。
7. **RANGE 反伪造**：引擎源码 `tools/e1-declaration-engine.mjs:804-823` — `rangeProved` 仅当双 commit 三方言列实测齐备才为 true，否则输出 `violated(range-divergence)`（真实分歧路径，非伪造路径）；双 commit 实测 `git show` 三方言 `_create_erp-qa.sql` RANGE 列齐备（mysql `` `RANGE` DECIMAL(20,6)`` @:368/@:369）。
8. **MC 对账**：ledger 6 条；MC-06 `diverged-dual-record`（当前 424/0 vs roadmap 历史 237/101）与 `analyzed/erp-model/consistency-report.json` 当前 `checkCounts.MC-06 coverage.stateValuesChecked=424 / stateValuesOutOfDict=0` 实测一致；MC-02 9000/0、MC-05 1421、MC-01 2499/24576 同源对齐。
9. **并行会话边界**：`shadow-entities-report.json` 按当前内容核验（113 edges / 23 targets / unresolved 0，与 WI3 口径一致），R3 重放以当前内容 aligned；未触碰 parallel-session 文件与 `analyzed/`、`packages/kms-*`、WI1–WI3 工具。
10. **Plan 纪律**：勾选与实际一致；`- Executor: exe-wi4-a`；6 条 `- pass <key> wi4-<phase> exit=0`（5 键 + decl-tests 分阶段重跑）；draft receipt `#review-r1-…-5bf5c4bd` 三迭代裁决链配对完整；`## Closure` 闭审前留空；roadmap WI4 未勾；log entry 含 Record-note 评估；Deferred But Adjudicated 两条（propId 归属、MC-06 双口径）分类与 successor 完备。

## Findings

- 无 P0/P1。观察（非 finding）：R1 witness `line` 指向实体声明行而非列定义行（apiKey 列在 :146，witness :25 为实体根行）——trace 已含 genView 路径与表面计数，满足 §6 witness 可重放要求，不构成缺陷。

## Files Modified (by auditor)

- `docs/plans/dsl-semantic-analysis/2026-12-27-2230-wi4-e1-declaration-plan.md`（## Closure 回执）
- `docs/audits/2026/2026-12-27-2255-closure-audit-wi4-e1-declaration.md`（本记录）

未 git commit；未勾 roadmap；保护面零改动。
