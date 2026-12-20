---
status: active
mission: nop-platform-proof-completion
work-item: M4-WI10
verify: [claim-grep, failset-eq, doc-refs, doc-timeliness]
---

# 2026-12-20 WI10 声明修订同步（三层公开声明口径）

> Roadmap: `docs/roadmaps/nop-platform-proof-completion-roadmap.md` (WI10)。
> Owner: `docs/design/fsm-proof-toolchain.md` §6（三层公开声明口径权威："control 层五图性质,对图精确;extended 层在变量均为有限域时与显式状态判定一致;其余 unprovable"）。
> Skill: none。

## Task Route

- 需求/权威：roadmap WI10——三处旧"与 TLC 等价(完备判定)"表述统一替换为 §6 三层口径(kms roadmap §Current Baseline、nop-app-erp `state-machine-proof-check.md` 证明能力边界段、AGE 通用原语头注)。跨仓文档修订(erp 侧仅文档与注释,零行为)。
- 代码路由：kms `docs/roadmaps/nop-platform-proof-completion-roadmap.md`(§Current Baseline)、`tools/graph-proofs.mjs`(头注)、`tools/fsm-check.mjs`(头注 L14/L21-22)；erp `docs/architecture/state-machine-proof-check.md`(L7 标题 + L25 段)、`tools/vendor/proof-kernel/graph-proofs.mjs`(与 kms 字节同步)；AGE 模板仓 `attractor-guided-engineering-template/tools/graph-proofs.mjs`(头注)。

## Infrastructure And Config Prereqs

- erp 仓 `/Volumes/data2/app/nop-app-erp`（WI10 授权的文档面修订；起始工作区脏文件清单先记录,提交时只 add 显式路径）。
- AGE 模板仓 `/Volumes/data2/app/attractor-guided-engineering-template`（WI10 点名"AGE 通用原语头注";只动 tools/graph-proofs.mjs 头注注释,零行为;提交遵循该仓自身治理,若其 hooks/治理拒绝则按 known-diff 延后并登记）。

## Current Baseline（2026-12-20 实测定位）

- kms `tools/graph-proofs.mjs:5` 与 `tools/fsm-check.mjs:21-22`（另 L14"穷举,完备判定"覆盖 P1,WI9 后 approx=over 宜对齐）仍写旧口径。
- **AGE 模板仓（评审者实测）**：`/Volumes/data2/app/attractor-guided-engineering-template/tools/graph-proofs.mjs:4` 仍含"与 TLC…等价（完备判定）"。
- **erp vendor 副本（评审者实测）**：`tools/vendor/proof-kernel/graph-proofs.mjs:5` 同款旧句,且与 kms 版经 check-proof-kernel-sync sha256 字节一致门绑定——必须与 kms 同步改,否则 sync 门 exit 1。erp `tools/check-state-machine-proofs.mjs` glue 头注实查已无残留（不作 Target）。
- erp `docs/architecture/state-machine-proof-check.md`：L25"证明能力边界"段 + **L7 标题"全部为有限状态空间上的完备判定"同族旧口径**（一并修订）。
- 已登记不修：kms `docs/roadmaps/nop-dsl-proof-check-roadmap.md`（被取代未入库草案,待人归档,见 Deferred）。
- kms roadmap §Current Baseline L71"已定案…穷举完备检查（L1）"沿用旧双层表述,未反映 §6 三层口径与 WI9 extended 落地。
- 实现行为零变化:本计划只动注释与文档;failset-eq 作回归门。

## Goals

- **六处**统一替换为 §6 三层公开声明口径（kms graph-proofs 头注、kms fsm-check 头注 L14+L21-22、roadmap §Current Baseline、erp proof-check doc L7+L25、erp vendor graph-proofs 副本、AGE 模板仓 graph-proofs 头注）,保留"TLC/Lean 为可选进阶验证通道(差分验证角色)"的事实性表述,删除无限定的"等价(完备判定)"族短语。erp vendor 副本与 kms 源文件字节一致（sha256 门）。
- roadmap §Current Baseline 更新为现行能力表述(离线双层定案保留为历史裁决引用,补 §6 三层口径与 WI9 extended 收窄版落地现状)。
- 新增机械 guard:`tools/tests/claim-hygiene.test.mjs`——六处口径(见 Phase 1 item 59):absence 断言 + 三层口径关键句 presence 断言,覆盖 kms 2 文件 + roadmap + erp doc + erp vendor + AGE 文件(ERP_DIR/AGE_DIR env,缺席 skip 记号)。

## Non-Goals

- 不改任何判定逻辑与输出格式(failset-eq 必须零漂移);不修订 erp 矩阵文档与 921 项数字口径(WI12/WI13 面);不动设计权威 §6 本身(已是权威)。

## Verification Commands

- `claim-grep` = `node --test tools/tests/claim-hygiene.test.mjs`。
- `failset-eq` = `node tools/tests/failset-equality.mjs`（注释级改动回归门,预期=基线 6 条 exit 0）。
- `doc-refs` / `doc-timeliness` = `node tools/check-doc-references.mjs` / `node tools/check-doc-timeliness.mjs`。

## Phase 1 — 六处替换与机械 guard

Targets: `docs/roadmaps/nop-platform-proof-completion-roadmap.md`, `tools/graph-proofs.mjs`, `tools/fsm-check.mjs`, `tools/tests/claim-hygiene.test.mjs`(new), erp `docs/architecture/state-machine-proof-check.md`, erp `tools/vendor/proof-kernel/graph-proofs.mjs`, AGE `tools/graph-proofs.mjs`(头注)

- [ ] (Fix) kms graph-proofs.mjs L5 头注 → §6 三层口径;fsm-check.mjs L14+L21-22 → 同口径(保留 TLC/Lean 可选通道事实句)。
- [ ] (Fix) erp `tools/vendor/proof-kernel/graph-proofs.mjs` 头注与 kms 同步改（字节一致）;`check-proof-kernel-sync` 实跑 exit 0。
- [ ] (Fix) AGE 模板仓 `tools/graph-proofs.mjs` 头注 → §6 三层口径(仅注释,注明来源 kms roadmap WI10;零行为)。
- [ ] (Fix) erp proof-check doc L7 标题 + L25 段 → §6 三层口径(跨仓,注明 kms roadmap WI10 来源;仓限定路径写法避免 doc-refs 误判)。
- [ ] (Fix) roadmap §Current Baseline 现行能力句更新(保留 L1/L2 定案为历史裁决引用)。
- [ ] (Add) claim-hygiene.test:旧短语族 absence 断言(absence 短语集:"等价（完备判定）"、"完备判定"族——fsm-check L14 变体一并覆盖;豁免清单:设计权威 §6 自身引用性表述、本测试文件、日志历史条目)+ 三层口径关键句 presence 断言(kms 2 文件 + roadmap + erp doc + erp vendor + AGE 文件;erp/AGE 面经 ERP_DIR/AGE_DIR env,缺席 skip 记号同 WI7 先例)。
- [ ] Exit: `claim-grep`、`failset-eq`、`doc-refs`、`doc-timeliness` 全过;erp `node tools/check-proof-kernel-sync.mjs`（KMS_TOOLS_DIR=worktree）exit 0。

## Phase 2 — 日志收口

Targets: `docs/logs/2026/12-20.md`, erp `docs/logs/2026/12-20.md`(指针条目)

- [ ] (Add) kms 日志 WI10 条目;erp 日志按 WI4 先例落指针条目(若 erp 日志仍为共享脏文件则按 known-diff 延后裁决登记)。
- [ ] Exit: `doc-refs`、`doc-timeliness` 过。

## Execution

（待协调者填写）

## Verification

（待执行后填写）

## Closure

（待审计后填写）

## Deferred But Adjudicated

- erp `package.json` scripts 行与 erp 日志落库时点:延续 WI4 known-diff 裁决（共享脏文件,延后）。
- kms `docs/roadmaps/nop-dsl-proof-check-roadmap.md`（被取代未入库草案）仍含旧句:待人归档（人工决定）,本计划不修;其 absence 断言豁免。
- AGE 模板仓治理:仅头注注释级修订;若该仓 hooks/治理拒绝提交,按 known-diff 延后并登记。

## Draft Review Record

- dispatch review #review-20261221-2026-12-20-wi10-claim-sync-plan-1-aaa3f14f to wi10-reviewer
- 2026-12-20：iteration 1，共识 rejected #review-20261221-2026-12-20-wi10-claim-sync-plan-1-aaa3f14f
  - 评审人 subagent `wi10-reviewer`：B1 AGE 模板仓头注残留(实测 attractor-guided-engineering-template/tools/graph-proofs.mjs:4)、B2 erp vendor proof-kernel/graph-proofs.mjs 字节一致门绑定面被漏(而 check-state-machine-proofs 头注实查无残留)、B3 erp doc L7 标题同族口径、B4 guard 计数三处自相矛盾；已全部落实。
- dispatch review #review-20261221-2026-12-20-wi10-claim-sync-plan-2-aaa3f14f to wi10-reviewer
- 2026-12-20：iteration 2，共识 pass #review-20261221-2026-12-20-wi10-claim-sync-plan-2-aaa3f14f
  - 评审人 subagent `wi10-reviewer`：B1-B4 逐项闭环确认;两行非阻断措辞订正(Goals 四处→六处、Phase 1 标题)已随翻 active 落实。
