---
status: active
mission: erp-guide-authoring
work-item: G3-WI6
verify: [doc-refs, doc-timeliness, registry-verify, benchmark-drill, benchmark-verify, answer-record, roadmap-status]
---

# 2026-12-24-1400-wi6-convergence-plan 收敛验收（G3-WI6）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G3-WI6（deps WI2 `d2ade852`、WI5 `2659fca7`/erp `c9373566c` 均已交付）
> Related: WI2 演练建议 D1–D4/I1–I3；WI5 吸收记录；14 题基准链 `docs/analysis/2026-12-23-0121-customization-question-benchmark{,-answers}.md/.json`

## Current Baseline

- WI1–WI5 全部交付并 commit（kms `6c9beaf0` / `d2ade852` / `2b4584df` / `9a4bf849` / `2659fca7`；erp `c9373566c`）。
- WI2 演练建议 7 条（D1–D4/I1–I3）+ WI5 显式移交的 4 条工具口径项（F-5/F-6/F-11/F-12）共 11 条裁决输入；处置现状：I2/F-13、I3/F-10 已由 WI5 吸收；D4（提示词 "MC" 引用不可达，实为 `tools/check-model-consistency.mjs`）未修；D1/D3/I1/F-5/F-6/F-11/F-12 为 registry/工具口径项；D2 与负例议题相关（见裁决）。
- 14 题基准链命令与 WI8 plan 绑定一致（`docs/plans/erp-customization-qa/2026-12-23-0121-wi8-customization-benchmark-plan.md`）；registry 数据面已于 WI5 刷新（pins 不变，2 条 entry 内容更新）。
- erp HEAD `c9373566c`；erp 只读（本项无 erp 写）。

## Goals

- WI2 建议 9 条逐条收敛裁决：absorbed（指向 WI5 落点）/ fixed-here / not-done（写明理由 + successor），登记于本 plan 裁决节。
- D4 就地修复：dev 提示词验证清单中不可达的 "MC" 引用改为真实存在的 `tools/check-model-consistency.mjs`（kms 文件，1 行）。
- 问答链全绿复跑：`--drill`、`benchmark-verify --record`、`check-answer-record` 对刷新后 registry 数据面全部 exit=0。
- roadmap 终检：`node tools/plan-status.mjs --roadmap docs/roadmaps/erp-guide-authoring-roadmap.md` 全绿。

## Non-Goals

- 不写 erp（WI5 授权已用毕）；不新增基准题/改 pins；不实现 registry 抽取口径变更（D1/D3/I1 的 successor，属新工作项）。

## Task Route

- Type: acceptance/audit（收敛裁决 + 全绿证明）
- Owner Docs: `docs/skills/common/erp-dev-guide-authoring-prompt.md`（D4 一行修复）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25；erp 只读；零新增依赖。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |
| `registry-verify` | `node tools/customization-registry.mjs --input /Volumes/data2/app/nop-app-erp --output _tmp/wi6-registry-check --verify` |
| `benchmark-drill` | `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill` |
| `benchmark-verify` | `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/guide-wi6-replay.json` |
| `answer-record` | `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/guide-wi6-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` |
| `roadmap-status` | `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-guide-authoring-roadmap.md`（WI6 tick 前为 5/6，tick 后终检全绿；pass 行以 tick 后复跑为准） |

## Phase 1 — WI2 建议逐条收敛裁决与 D4 修复

Targets: `docs/plans/erp-guide-authoring/2026-12-24-1400-wi6-convergence-plan.md`（裁决节）, `docs/skills/common/erp-dev-guide-authoring-prompt.md`
Skill: none

- [x] (Decision) 裁决表（9 条，钉死处置词表 absorbed / fixed-here / not-done）：D1 not-done（registry upgradeImpact 抽取源集扩展属工具口径工作，WI5 已修 guide 侧计数；successor=registry 抽取口径变更工作项）；D2 not-done（现有基准无「排序首命中但粒度不符」题，本项 Non-Goals 禁止加题；该场景已在 WI2 演练记录与 lesson 09 实证登记；successor=下次基准修订）；D3 not-done（新增矩阵行会破 registry pin 15 行且属内容增补，successor=提示词下次修订 + pin 调整）；D4 fixed-here（本 plan Phase 1 修复提示词引用）；I1 not-done（upgradeImpact declared/inferred 双条目是抽取优先级口径，successor=registry 口径变更工作项）；I2 absorbed（WI5 F-13 边界句）；I3 absorbed（WI5 F-10）；F-5/F-6/F-11/F-12 not-done（工具/registry 口径，successor 同 D1）。
- [x] (Fix) D4：`docs/skills/common/erp-dev-guide-authoring-prompt.md` 验证清单 "MC" → `tools/check-model-consistency.mjs`（真实存在）。
- [x] (Proof) `doc-refs` / `doc-timeliness` 实跑 exit=0。

Exit Criteria:

- [x] 9 条建议每条有处置词 + 理由；not-done 条目各带 successor；D4 修复后引用路径真实存在。

## Phase 2 — 问答链与 roadmap 终检

Targets: `docs/plans/erp-guide-authoring/2026-12-24-1400-wi6-convergence-plan.md`
Skill: none

- [x] (Proof) `benchmark-drill` 实跑 exit=0（14 题全过）。
- [x] (Proof) `benchmark-verify --record _tmp/guide-wi6-replay.json` 实跑 exit=0（对 WI5 刷新后的 registry 数据面）。
- [x] (Proof) `answer-record` 实跑 exit=0（answers 与新 replay 一致——WI5 改了 2 条 entry 内容，若 expect token 不变则绿；若不绿，如实记录失败并升级为 blocker，不得伪造）。
- [x] (Proof) `registry-verify` exit=0；`roadmap-status` 在 WI6 tick 后复跑全绿（6/6 ALL COMPLETE）。

Exit Criteria:

- [x] 问答链三命令全 exit=0；`plan-status --roadmap` 全绿；无未登记的 WI2 残留建议。

## Execution

- Executor: executor-wi6

## Draft Review Record

- dispatch review #review-20261224-wi6-convergence-1-f1e2d3c4 to review-wi6
- 2026-12-24：iteration 1，共识 accepted #review-20261224-wi6-convergence-1-f1e2d3c4
  Reviewer independently re-ran the full chain against the WI5-refreshed data plane (drill 14/14, benchmark-verify, answer-record, registry-verify, doc gates — all exit=0), confirmed all 11 adjudication inputs covered, D4 target real, WI5 absorption genuine, tick-before-final-rerun ordering necessary (live 5/6 pre-tick). Non-blocking folded in: N1 D2 理由改写为真实依据（基准无粒度失配题 + 演练记录/lesson 09 实证 + Non-Goals 禁加题，successor=下次基准修订）；N2 建议计数改为 7+4=11 条。

## Adjudication（WI2 建议收敛裁决）

- D1 not-done — registry upgradeImpact 抽取源集扩展属工具口径工作，WI5 已修 guide 侧计数；successor = registry 抽取口径变更工作项。
- D2 not-done — 现有基准无「排序首命中但粒度不符」题，本 plan Non-Goals 禁止加题；该场景已在 WI2 演练记录与 lesson 09 实证登记；successor = 下次基准修订。
- D3 not-done — 新增矩阵行会破 registry pin 15 行且属内容增补；successor = 提示词下次修订 + pin 调整。
- D4 fixed-here — 本 plan Phase 1 修复提示词验证清单中不可达 "MC" 引用为真实 `tools/check-model-consistency.mjs`。
- I1 not-done — upgradeImpact declared/inferred 双条目属抽取优先级口径；successor = registry 口径变更工作项。
- I2 absorbed — WI5 F-13 边界句（erp commit `c9373566c`）。
- I3 absorbed — WI5 F-10。
- F-5 not-done — 工具/registry 口径；successor 同 D1（registry 抽取口径变更工作项）。
- F-6 not-done — 工具/registry 口径；successor 同 D1（registry 抽取口径变更工作项）。
- F-11 not-done — 工具/registry 口径；successor 同 D1（registry 抽取口径变更工作项）。
- F-12 not-done — 工具/registry 口径；successor 同 D1（registry 抽取口径变更工作项）。

## Verification

- measured (convergence, read-only erp): adjudication register 11/11 entries with pinned dispositions (D4 fixed-here, I2/I3 absorbed by WI5 erp c9373566c, 8 not-done each with successor); D4 prompt line 38 "MC" → `tools/check-model-consistency.mjs`. QA chain re-run by executor and coordinator against the WI5-refreshed data plane: drill 14/14 exit=0, benchmark-verify OK 14 exit=0 (record _tmp/guide-wi6-replay.json), answer-record OK 14 exit=0; registry-verify exit=0 (87 entries, pins 15/10/8/11); roadmap-status post-tick 6/6 ALL COMPLETE exit=0; doc-refs / doc-timeliness exit=0 (scoped, kms docs).
- payload bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809 base=2659fca7a154dca9a34f879876475e331f306847 paths=["docs/plans/erp-guide-authoring/2026-12-24-1400-wi6-convergence-plan.md","docs/roadmaps/erp-guide-authoring-roadmap.md","docs/skills/common/erp-dev-guide-authoring-prompt.md"]
- pass doc-refs 20261224-wi6-lead-docrefs-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass doc-timeliness 20261224-wi6-lead-doctime-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass registry-verify 20261224-wi6-lead-regverify-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass benchmark-drill 20261224-wi6-lead-drill-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass benchmark-verify 20261224-wi6-lead-bverify-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass answer-record 20261224-wi6-lead-answerrec-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809
- pass roadmap-status 20261224-wi6-lead-roadmap-1 exit=0 payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809

## Closure

- dispatch audit #audit-20261224-wi6-convergence-1-a9b8c7d6 to audit-wi6
- accepted #audit-20261224-wi6-convergence-1-a9b8c7d6: independently re-verified against the live repo. Receipts PASS (paired review accept, Executor: executor-wi6, 7 payload-keyed pass lines, roadmap 6/6 ticked). Adjudication register PASS: 11 entries with pinned dispositions, 8 not-done each with successor, D4 fix real (prompt line 38 now cites tools/check-model-consistency.mjs; file exists; bare "MC" gone), I2/I3 absorption genuine (erp c9373566c boundary sections). Auditor re-ran the whole chain on the live data plane — drill 14/14, benchmark-verify OK 14, answer-record OK 14, registry-verify OK (87 entries 73/14), doc gates exit=0, plan-status --roadmap 6/6 ALL COMPLETE. Hygiene PASS (payload = 3 paths; unrelated dirty files excluded; erp 78 pre-existing _gen only, HEAD c9373566c). Fixed point reproduced payload=e22fb084 base=2659fca7; plan-status --check receipt PASS. payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809 ownership=whole-files
- dispatch audit #audit-20261224-wi6-convergence-2-b0c1d2e3 to audit-wi6
- accepted #audit-20261224-wi6-convergence-2-b0c1d2e3: round-2 fixed point independently reproduced — snapshot at base 2659fca7 gives payload bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809 matching the plan; only digest-exempt finalization since round 1 (Closure receipt, re-key e22fb084→bf395933); adjudication register, phase checkboxes, measured line, review record, roadmap tick and prompt fix unchanged; plan-status --check PASS delivery-ready. payload=bf3959334af6c8c881d4b723bfe3a271e872e1952e3bbf54bbb464289165a809 ownership=whole-files
