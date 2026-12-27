# Closure Audit — M4-WI8 E5 状态轴四向与 FSM↔UI/Java 对账

- Date: 2026-12-28 02:50 (+08:00)
- Auditor: aud-wi8-a（独立 closure 审计，非执行者 exe-wi8-a、非草稿评审 rev-wi8-a）
- Plan: `docs/plans/dsl-semantic-analysis/2026-12-28-0220-wi8-e5-state-plan.md`
- Receipt: `#audit-r1-2026-12-28-0220-wi8-e5-state-plan-1-795e2bb4`
- Verdict: **pass**（零 P0、零未裁决 P1；1 项 P3 观察记录在案，无阻断）
- Design anchors: `docs/design/nop-dsl-semantic-analysis.md` §5 E5 前两条 + §6 判定与证据契约

## 1. Verify 键独立复跑（全部实跑，非引用自述）

| key | 命令 | 实测结果 |
| --- | --- | --- |
| state-tests | `node --test tools/tests/e5-state-engine.test.mjs` | exit 0，17/17 pass |
| state-verdicts | `node tools/e5-state-engine.mjs --erp-root … --schema-root … --out tools/data/dsl-semantic-view/e5-state.json` | exit 0；runId `a740338cec51e19c2417cc2506c16a583447564e6a230aa37e3c581a56d89de4`（与 plan 逐字一致） |
| state-determinism | 同命令第二次重跑 | exit 0；sha256 `62f7a2aedad5be4ba6619f4764268eeff099086fe2f64cafa57d484cad8d8c76` 两跑逐字节一致 |
| doc-checks | `npm run check:docs` | exit 0（并行会话 `knowledge-query.md` 引用已复活：`_tmp/arch-patterns/report.json` 在场，见 §5） |
| plan-status-check | `node tools/plan-status.mjs --check <plan>` | receipt integrity PASS；closure receipt 落盘后 delivery-ready（Git payload check 另行） |

`--out analyzed/x.json` 拒绝实测 exit 2（契约 §6.4）。

## 2. e5-state.json 关键口径逐项核对（与 plan/lead 清单）

- R1 `violated=144`；unprovable 封闭分母：`dict-options-unmeasured:2`（`wf/approve-status` 等 committed 缺席）、`event-action-declaration-face-incomplete:1`、`fsm-entity-unresolved:3`、`unsupported-expression:1`。生成审批轴 docStatus 机器 ∈ R1 violated：如 `ErpPurRequisitionApprovalStateMachine` state `REJECTED` ∉ dict `erp/doc-status` [DRAFT, ACTIVE, CANCELLED]。
- R2 `violated=8`（UI-mutation-no-transition）；skipped 封闭：`ui-action-no-mutation-event:7`、`ui-admit-state-undeclared-in-fsm:4`、`when-non-entity-reference:2`；unprovable 空。
- R3 `violated=43` = 29 同实体多机组 + 14 Java 矩阵；unprovable：`java-constant-unresolved:23`、`java-fsm-counterpart-missing:13`。
- Java 双口径：`javaMachineFiles=116`（文件名面）/ `contentGrepFace=107`（内容 grep，与 WI 基线 107 逐字对齐）/ `roadmapWideGrep=244`（宽口径留痕）。
- MC-06 交叉：`currentCaliber 107/424/0`（权威原样转录）vs `historicalRoadmapCaliber 237/101` 双口径；`alignment=divergent` 如实登记为 issue，`authorityNote` 明示不覆盖 MC-06 权威（§6.5）。
- `ignoreUnknownTransition` disposition：committed 实测 `ignoreUnknownTransitionModels=0`（逻辑夹具背书），disposition 分支代码在场（step=ignored → skipped 登记，非违规）。
- `headDivergence`: `erpHeadObserved=0a922ee97`，`disposition=unprovable(head-divergence)`，revisionRef `c889aab2f`。

## 3. 委托纪律（fsm-lib 权威不复制）

- `tools/e5-state-engine.mjs:58` `import { convertStateValue, matchSimplePattern, normalizeModel, step } from './fsm-lib/semantics.mjs'`；引擎内对这四个符号零函数级重定义（无 `function step/matchSimplePattern/convertStateValue/normalizeModel`），委托调用 9 处；`convertStateNode` 为 XML→normalizeModel 输入形状转换，非语义复制。
- `git status -- tools/fsm-lib tools/fsm-check` 干净（零改动）；`tools/fsm-lib/semantics.mjs` 导出面与权威实现未触碰。

## 4. 实质抽核（独立于引擎，pinned `c889aab2f`）

- **R1 样本**：`ErpPurRequisitionApprovalStateMachine.fsm.xml:8` 声明 state `REJECTED`；committed `module-common-service/.../dict/erp/doc-status.dict.yaml` options 恰为 [DRAFT, ACTIVE, CANCELLED]，`grep -c REJECTED = 0` → violated 真实。
- **R3 witness**：pinned `state-machines/sal-approval.fsm.xml` `stateProp="approveStatus"` 与 `state-machines/generated/ErpSalOrderApprovalStateMachine.fsm.xml` `stateProp="docStatus"` 均在场（同实体 `ErpSalOrder` 三声明），stateProp 分歧真实。
- **R2 样本**：`ErpFinVoucher.view.xml:290` 按钮 `@mutation:ErpFinVoucher__postVoucher` + `visibleOn ${docStatus == 'DRAFT'}`；实体绑定机为手写 `state-machines/fin-voucher.fsm.xml`（`<var name="entity" type="ErpFinVoucher">`，stateProp docStatus，仅 `post` 迁移）。用引擎自身 `parseFsmCommitted` + fsm-lib `normalizeModel`/`step` 复现：`step(DRAFT, postVoucher) = error:no-transition-for-event`，与 witness 逐字一致。（同实体生成机 `ErpFinVoucherDocumentStateMachine.fsm.xml` 有 `postVoucher_DRAFT_to_POSTED` —— 手写 vs 生成的又一真实分歧，已由 R3 多机组覆盖。）
- **witness 纪律**：三规则全部 144+8+43 条 violated 均带 `subjectId`+`file`+`line`+`trace`（缺项计数 0）；全部 unprovable/skipped 带封闭 reason/notes 且零 witness 字段（缺项计数 0）——§6.1 契约成立。

## 5. doc-checks 事件复核

执行窗口内实测 exit 1，唯一失败引用 `docs/architecture/knowledge-query.md:1004 → _tmp/arch-patterns/report.json`：该文件为并行会话（WI24 面）未提交改动所引用，本次审计时引用目标已在场、`check:docs` 复跑 exit 0。WI8 触及文档（plan / design §5 E5 零改动 / log）在当前 exit 0 门内零失败；与执行注记和 12-28.md log 记录一致。

## 6. Plan 纪律

- 14 个 column-0 checkbox 全 `[x]`（Phase 1–4+EC 计数核对），`## Closure Findings` 外无 checkbox。
- `- Executor: exe-wi8-a` 在场，consumer-ledger 语法（plan-status receipt integrity PASS）。
- `## Verification` 7 条 pass 行：5 verify 键 + phase1/2/3 三次 state-tests 分列（同一次运行三行登记，注记如实）——严格语法。
- Draft receipt `#review-r1-…-2a265668` dispatch + 共识行配对完整。
- `## Closure` 审计前为空；本次由 aud-wi8-a 追加 dispatch + same-id accepted 两行；status 保持 `active`，completion derives。
- roadmap `dsl-semantic-analysis-roadmap.md` WI8 checkbox 保持未勾；未 commit。
- `docs/logs/2026/12-28.md` WI8 条目在场，含 record-note 评估（无 bug note / 无 lesson 的理由具体）。

## 7. Findings

无 P0、无 P1。

- **P3**（记录不带载体，纯观测健壮性）：R2 UI-mutation violated 的 trace 引用 view.xml `file:line` 并称「可重放」，但被探机器是按 `entityFqcn 短名 + stateProp` 解析出的实体绑定机（如 `fin-voucher.fsm.xml`），witness 未点名该 .fsm.xml 文件。同实体存在生成机（含同事件迁移）时，重放者需自行选定实体绑定机才能复现 `error:no-transition-for-event`。实质判定不受影响（本审计已按此路径复现成功）；后续 WI 若扩展 R2 witness 形状可顺带补机器文件指针。

## 结论

实现、产物、receipt、文档、保护面（fsm-lib/fsm-check/WI1–WI7/MC 检查器/analyzed/ 并行会话文件零触碰）全部核实；5 verify 键独立复跑全过；witness 纪律与 §6 契约实测成立。**pass** —— plan 具备 closure 条件，completion derives，delivery-ready（Git payload 检查归 coordinator）。
