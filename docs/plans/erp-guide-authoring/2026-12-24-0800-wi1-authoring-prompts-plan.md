---
status: active
mission: erp-guide-authoring
work-item: G1-WI1
verify: [doc-refs, doc-timeliness, skills-index]
---

# 2026-12-24-0800-wi1-authoring-prompts-plan 双 guide 拟制提示词落库（G1-WI1）

> Source: `docs/roadmaps/erp-guide-authoring-roadmap.md` G1-WI1（直接交付：文档撰写）
> Related: `.agents/skills/nop-customization-qa/SKILL.md`（证据码/认识论规则的来源）、`tools/customization-registry.mjs`（verify 验收门）、`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`（复核前提）

## Current Baseline

- erp 双 guide 已由 erp-customization-qa-roadmap WI1/WI2 交付验收（2026-12-22）：`erp-dev-guide/` 11 文件、`erp-impl-guide/` 8 文件；能力权威 `nop-app-erp/docs/architecture/customization-capabilities.md`。
- `tools/customization-registry.mjs` pin 5 类源表并 `--verify` 通过（87 entries：73 measured / 14 heuristic；行数 15/10/8/11 固定）。
- 两个拟制提示词初稿已在工作区落盘：`docs/skills/common/erp-dev-guide-authoring-prompt.md`（54 行）、`docs/skills/common/erp-impl-guide-authoring-prompt.md`（50 行），并已注册进 `docs/skills/README.md` common 表。
- 已知弱点（lesson 09 / WI7 closure audit P2）：registry 关键词首命中存在误分类——提示词不得把 registry means 列当真值，必须写明语义源交叉核对步骤。

## Goals

- 两个 guide 拟制提示词定稿落库，均含：证据工作流（Step 1–4）、认识论标注规则、验收门（registry verify / spot-check / 负例）。
- 注册进 `docs/skills/README.md` common 表（触发场景 / 输入 / 产出三列完整）。
- roadmap 注册行进 `docs/roadmaps/README.md`；复核前提（lesson 09）在 roadmap Cross-Cutting 引用。

## Non-Goals

- 不重写 erp guide 本身（WI3–WI5 才复核/增补；erp 仓库本项只读）。
- 不做提示词演练（WI2）。
- 不修改 `tools/customization-registry.mjs` / `tools/customization-qa.mjs`。

## Task Route

- Type: documentation-only（提示词 + 注册表 + roadmap/lesson 落库；无代码）
- Owner Docs: `docs/skills/README.md`（common 表）；`docs/roadmaps/README.md`（roadmap 索引）
- Skill Selection Basis: 标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25 + 仓库根 `tools/` 校验脚本；零新增依赖。
- Verification-key bindings：

| Key | Command |
| --- | --- |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |
| `skills-index` | `grep -c 'common/erp-dev-guide-authoring-prompt.md' docs/skills/README.md`（exit 0 且计数 ≥1） |

## Phase 1 — 双提示词定稿

Targets: `docs/skills/common/erp-dev-guide-authoring-prompt.md`, `docs/skills/common/erp-impl-guide-authoring-prompt.md`
Skill: none

- [x] (Add) dev-guide 提示词：读前置（AGENTS/index/customization-qa skill/能力权威/registry/docs-for-ai）、证据工作流 Step 1–4（classify → locate → constrain → verify）、authoring rules（矩阵先行/一手段一文件/认识论标注/current-tense）、验收门（registry verify + 3 行 spot-check + 负例）。
- [x] (Add) impl-guide 提示词：同一骨架，面向配置面（六类配置面 + recipes），含升级影响列与“超出配置范围→升级手段”边界。
- [x] (Add) 提示词明确 registry means 列是 heuristic 信号非真值（引用 lesson 09 语义），消费侧必须回读语义源交叉核对。

Exit Criteria:

- [x] 两个提示词均含证据工作流/认识论标注/验收门三要素，且与现有 customization-qa 工具链命令一致（命令可运行）。

## Phase 2 — 注册表、payload 划界与全量验证

Targets: `docs/skills/README.md`, `docs/roadmaps/README.md`, `docs/roadmaps/erp-guide-authoring-roadmap.md`, `docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`
Skill: none

- [x] (Add) `docs/skills/README.md` common 表两行注册（场景/输入/产出）。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-guide-authoring-roadmap.md`（WI1 tick）、`docs/roadmaps/README.md`、`docs/skills/README.md`、两个提示词文件、`docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md`。`docs/logs/2026/12-24.md` 不进 payload（共享面含其他 roadmap 收口条目）。
- [x] (Proof) `node tools/check-doc-references.mjs`、`node tools/check-doc-timeliness.mjs` 通过。

Exit Criteria:

- [x] common 表注册行三列完整；`doc-refs` / `doc-timeliness` exit=0。
- [x] Log entry already recorded in `docs/logs/2026/12-24.md`（共享面，不进 payload）。

## Execution

- Executor: executor-wi1

## Draft Review Record

- dispatch review #review-20261224-wi1-prompts-1-d1a7b6e2 to review-wi1
- 2026-12-24：iteration 1，共识 rejected #review-20261224-wi1-prompts-1-d1a7b6e2
- Reviewer findings (round 1, blocking): (1) plan L56 声称提示词已写明 registry means 是 heuristic 信号需语义源交叉核对，但两个提示词实际缺失该步骤且未引用 lesson 09（dev Step 1 甚至写成 "take means from candidates"，正是 lesson 09 禁止的反模式）。(2) 验收门命令 `--verify <extract args>` 不可运行，规范形式是 `--input <erp-root> --output <dir> --verify`（AGENTS 规则 8 占位符）。Non-blocking folded in: plan Related 路径改为 `.agents/skills/nop-customization-qa/SKILL.md`、dev prompt "registry extract --verify" 措辞统一、impl spot-check 保持 WI1 只读范围、`skills-index` 为自定义 scoped binding 已正确声明。全部在修订中落实。
- dispatch review #review-20261224-wi1-prompts-2-e5c30a17 to review-wi1-r2
- 2026-12-24：iteration 2，共识 accepted #review-20261224-wi1-prompts-2-e5c30a17
  Reviewer independently confirmed both round-1 blocking fixes against file contents and re-ran the canonical verify command (exit 0, 87 entries: 73 measured / 14 heuristic). Non-blocking residuals (no action): dev Step 4 "registry extract --verify" shorthand acceptable; Phase-1 pre-ticked boxes are consistent at draft-review stage, executor fills Verification before closure.

## Verification

- measured (docs payload, read-only): both prompts carry evidence workflow Step 1–4 + epistemic labeling + acceptance gates with the canonical `--input/--output/--verify` command and lesson-09 semantic cross-check in Step 1; both common-table rows three-column complete (docs/skills/README.md L54–55); roadmap index row present (docs/roadmaps/README.md L26); executor re-ran the registry verify gate exit=0 (87 entries: 73 measured / 14 heuristic). Gates: doc-refs exit=0, doc-timeliness exit=0, skills-index exit=0 count=1.
- payload c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1 base=b5dea5d1f72a1b50257c76882eeb676108dce677 paths=["docs/lessons/09-heuristic-ranking-must-be-cross-checked-against-semantic-source.md","docs/plans/erp-guide-authoring/2026-12-24-0800-wi1-authoring-prompts-plan.md","docs/roadmaps/README.md","docs/roadmaps/erp-guide-authoring-roadmap.md","docs/skills/README.md","docs/skills/common/erp-dev-guide-authoring-prompt.md","docs/skills/common/erp-impl-guide-authoring-prompt.md"]
- pass doc-refs 20261224-wi1-lead-docrefs-1 exit=0 payload=c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1
- pass doc-timeliness 20261224-wi1-lead-doctime-1 exit=0 payload=c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1
- pass skills-index 20261224-wi1-lead-skillidx-1 exit=0 payload=c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1

## Closure

- dispatch audit #audit-20261224-wi1-authoring-prompts-1-b3c4d5e9 to audit-wi1
- accepted #audit-20261224-wi1-authoring-prompts-1-b3c4d5e9: independently re-verified against the live repo. Receipt structure confirmed (paired draft-review accept, Executor: executor-wi1, pass lines keyed to payload); deliverables inspected live — both prompts carry evidence workflow Step 1–4, epistemic labeling, canonical `--input/--output/--verify` acceptance gate and lesson-09 semantic cross-check in Step 1; both common-table rows and the roadmap index row present; roadmap G1-WI1 ticked. Gates re-run by the auditor all green: doc-refs exit=0 (92 docs), doc-timeliness exit=0 (78 docs), skills-index count=1 exit=0, registry verify exit=0 (87 entries: 73 measured / 14 heuristic, evidencePaths 143). Snapshot fixed point reproduced: payload 578b6205 base=b5dea5d matches plan. Whole-file ownership verified: the 7 payload paths are exactly the WI1 dirty set; excluded shared surfaces (docs/logs/2026/12-24.md, tools/ingest-knowledge-export.mjs, docs/testing/, i11paths, i4-test-plan.md, stray .gitkeep files) confirmed outside the payload. plan-status --check receipt integrity PASS. payload=578b620510343aa8a91741ba82ce3e9d5788b753fe98c2ee7db8328a37caeaa9 ownership=whole-files
- dispatch audit #audit-20261224-wi1-authoring-prompts-2-7f8a9b01 to audit-wi1
- accepted #audit-20261224-wi1-authoring-prompts-2-7f8a9b01: round-2 fixed point independently reproduced — snapshot at base b5dea5d1 gives payload c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1 matching the plan; the only delta from round 1 is digest-exempt finalization (Closure receipt lines replacing the pending line, receipts re-keyed 578b6205→c941311c); all six non-plan payload files untouched; plan-status --check PASS delivery-ready. payload=c941311c07945457d29898bc62f1a339fcaec0986e3f512b60604fae9661b4f1 ownership=whole-files
