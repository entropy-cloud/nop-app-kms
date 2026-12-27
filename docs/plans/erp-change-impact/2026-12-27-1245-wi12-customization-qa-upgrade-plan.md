---
status: active
mission: erp-change-impact
work-item: M2-WI12
verify: [qa-tests, qa-four-requirements, qa-pattern-classification, benchmark-drill, kq-tests, doc-checks, plan-status-check]
---

# 2026-12-27-1245-wi12-customization-qa-upgrade-plan 定制问答技能升级（audit E-13）

> Source: `/Volumes/data2/app/nop-research/docs/analysis/2026-12-26-2350-kms-erp-change-impact-capability-audit.md` §2.7、§4.8、§6 E-13（P2，research-only 起步）
> Related: `docs/roadmaps/erp-change-impact-roadmap.md` M2-WI12；WI6（变更模式库）、WI8（召回基准）、WI10（派生/影子/布局报告）；owner doc `.agents/skills/nop-customization-qa/SKILL.md`、`references/report-template.md`

## Current Baseline

- 审计 §2.7 四组需求实测（中文需求 vs ASCII 匹配域）：K 面有 4–5 条但分数仅 1–4，**C 面与 S 面全部为空**——`tools/customization-qa.mjs:67-86` 的 tokenizer 只产 ASCII 词与 CJK bigram，匹配域是 config key / bean id / 实体名（ASCII），结构上不可能命中。五节报告每节 `Evidence (...): path exists|missing` + `TODO(AI)`；第 4 节「影响面」由工具输出骨架，不引用 E-3/E-6。
- 审计 §6 E-13 三项要求：(a) 需求归类改为「需求文本 → 变更模式」，并建分类基准（带正确模式标签的需求文本集），评分对象是 AI 的归类结果；(b) 匹配前识别中文需求里的实体名、动作名，或让技能先问「针对哪个实体」，用实体名查 C/S 面，而不是二元组；(c) 五节报告第 4 节「影响面」改为引用 E-3 / E-6 的输出，不再是 `TODO(AI)`。**验收：30 题量级的人工打分基线；§2.7 四个需求重跑，C/S 面非空且与实体一致。**
- 既有能力（全部实测在位）：
  - `tools/customization-qa.mjs`（`tokenize`/`matchRequirement`/`buildQuestionReport`/`runDrill`/`selfTest`），基准 `docs/analysis/2026-12-23-0121-customization-question-benchmark.json`（14 题）+ `-answers.md`；`tools/benchmark-verify.mjs` / `tools/check-answer-record.mjs`。
  - 实体/动作/配置真值面：`analyzed/erp-model/indexes.json`（`bizObjToEntity` 368 条、`entityArtifacts`）、`analyzed/erp-orm/indexes.json`（`entityToModule` 368、`fieldNames` 1652）、`analyzed/erp-assembly/actions.json`（220 条 mutation，含 `entity`/`name`）、`analyzed/erp-config/config-keys.json`（433 键，按模块前缀如 `erp-aps.*`）、`analyzed/erp-assembly/indexes.json`（`beanToDependents`）。
  - WI6 `tools/data/change-patterns/*.json`（5 类 `change-pattern-v1`）+ `tools/change-plan.mjs`（P/D/F/V 投影）；WI8 `docs/analysis/2026-12-27-1145-change-set-recall-benchmark.json` + `tools/change-recall-benchmark.mjs`（分开计分与残差）；WI10 `tools/data/{derived-family,shadow-entities,layout-override}-report.json`。
- 基线验证（真实）：`node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill` 绿；`benchmark-verify` / `check-answer-record` 绿；`pnpm -C packages/kms-search test` 808/797 pass/11 skip/0 fail；`npm run check:docs` 绿。

## Goals

1. **实体/动作识别（E-13 b）**：升级 `tools/customization-qa.mjs` 的 `--requirement` 匹配，先从需求文本解析实体短名（`Erp[A-Z][A-Za-z0-9]*` 或中文实体别名表）、动作名（`approve`/`submit`/`cancel`/`reopen` 等）与中文领域词（`销售订单`/`采购订单`/`资产折旧`/`审批`… → 模块与实体），用解析出的实体/模块去查 C/S/M/O 面，**不得凭空造实体**；解析不到时输出 `entity-resolution=unresolved` 并提示「针对哪个实体」，不把空集合伪装成「无定制点」。
2. **需求文本 → 变更模式（E-13 a）**：新增 `--classify "<需求原文>"` 输出五类 `change-pattern-v1` 的候选模式与 `epistemic: heuristic` 理由（基于需求语义信号 + 实体解析结果），并落 `tools/data/change-pattern-classification-benchmark.json`（**30 题量级**，每题带正确模式标签与证据面，供人工打分；工具自身只输出预测，**不自评 measured 准确率**）。
3. **第 4 节影响面接线（E-13 c）**：`buildQuestionReport` 第 4 节从 `TODO(AI)` 改为引用 WI6 `change-plan.mjs` 的 F 集合与 WI8 残差指针（以及 `S.beanToDependents`），逐项标 `provenance`/`epistemic`；无数据时显式 `measured (state: absent, reason: ...)`。
4. **E-13 四需求验收**：审计 §2.7 四条中文需求重跑后 C/S 面非空且解析实体与需求一致（如「销售订单」→ `ErpSalOrder*`，「采购订单」→ `ErpPur*`，「资产折旧」→ `ErpAst*`），结果写进答案记录与技能文档。

## Non-Goals

- 不修改 `analyzed/`、不修改 `packages/kms-*`、不改写 WI6/WI8/WI10 的既有基准与报告。
- 不做 AI 语义评分（人工 30 题打分基线的实际人工评分属 Deferred，AI 不得自称完成）；不调用 LLM。
- 不改变 `customization-question-benchmark.json` 既有 14 题与答案记录（只新增独立分类基准文件）。

## Task Route

- Type: `implementation-only change`（问答取证工具升级 + 技能文档 + 独立分类基准）
- Owner Docs: `.agents/skills/nop-customization-qa/SKILL.md`、`references/report-template.md`（现在时）
- Guides: `docs/age-guides/plan-authoring-and-execution.md`、`docs/architecture/coding-conventions.md`
- Audit anchor: audit §2.7、§4.8、§6 E-13

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；无端口/密钥。
- ERP 仓只读；KMS 只读消费 `analyzed/` 与 WI6/WI8/WI10 交付面。
- 固定 CLI 增强：`--requirement "<text>"` 保留旧输出行并追加 `entity=` / `resolution=` / `C key=` / `S bean=`；新增 `--classify "<text>"`（输出 `pattern=<id> epistemic=heuristic score=<n> reason=<...>`，未匹配输出 `pattern=unresolved`）；`--benchmark ... --question Qn` 第 4 节改引用 WI6/WI8。
- verify 键 → 真实命令绑定：
  - `qa-tests` = `node --test tools/tests/customization-qa.test.mjs`（既有 + 新增用例）
  - `qa-four-requirements` = `node tools/customization-qa.mjs --four-requirements`（固定四需求自验收，C/S 面非空且实体一致，exit 0）
  - `qa-pattern-classification` = `node tools/customization-qa.mjs --classify-benchmark tools/data/change-pattern-classification-benchmark.json`（工具预测与标签逐条比对，输出 `predicted/labeled/agreement`；**不声称 measured 准确率**，仅证明基准可机械回放）
  - `benchmark-drill` = `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill`
  - `kq-tests` = `pnpm -C packages/kms-search test`
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/erp-change-impact/2026-12-27-1245-wi12-customization-qa-upgrade-plan.md`

## Phase 1 — 实体/动作解析与 C/S 面命中

Targets: `tools/customization-qa.mjs`, `tools/tests/customization-qa.test.mjs`
Skill: none

- [x] Add: 中文需求实体/领域解析层（词表 + 实体短名正则），映射到 `analyzed/erp-model/indexes.json#bizObjToEntity` / `analyzed/erp-orm/indexes.json#entityToModule` / `analyzed/erp-assembly/actions.json` / `analyzed/erp-config/config-keys.json` 的实际 id；用实体短名与模块前缀补 C/S 匹配，解析失败输出 `entity-resolution=unresolved` 与追问提示，不静默空集合。
- [x] Proof: `qa-tests` 与 `qa-four-requirements` 断言 §2.7 四需求 C/S 面非空且实体一致；无实体需求不误报具体实体。
Exit Criteria:
- [x] 四需求重跑 C/S 面非空且与实体一致；既有 14 题 `--drill` 回归不退化。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 2 — 需求 → 变更模式分类与 30 题基准

Targets: `tools/customization-qa.mjs`, `tools/data/change-pattern-classification-benchmark.json`, `tools/tests/customization-qa.test.mjs`
Skill: none

- [x] Add: `--classify` 输出五类 `change-pattern-v1` 候选与 `epistemic: heuristic` 理由；`--classify-benchmark` 读 30 题分类基准并输出逐题预测/标签与 `agreement` 计数（不写 `measured`）。
- [x] Add: `tools/data/change-pattern-classification-benchmark.json`（30 题，确定性键排序、无时钟戳；每题含中文需求原文、正确模式标签、证据面、来源锚点；覆盖五类模式各 ≥6 题），配套人工打分列表面向后续人工评分（`humanScore` 字段缺省 `pending`，AI 不填）。
- [x] Proof: `qa-pattern-classification` 与 `qa-tests` 断言 30 题、五类覆盖、可机械回放、`humanScore` 全 `pending`。
Exit Criteria:
- [x] 30 题分类基准可机械回放且不自评 measured；五类模式均被覆盖。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 3 — 第 4 节影响面接线

Targets: `tools/customization-qa.mjs`, `tools/tests/customization-qa.test.mjs`
Skill: none

- [x] Add: `buildQuestionReport` 第 4 节改引用 WI6 `change-plan.mjs` 的 `F` 集合（以真实模式/实体调用，逐项附 `via`/`direction`/`epistemic`）与 WI8 残差指针，并保留 `S.beanToDependents` 交叉核对；无输出时写 `measured (state: absent, reason: ...)`，消除 `TODO(AI)`。
- [x] Proof: `qa-tests` 断言第 4 节不再含 `TODO(AI)`、含真实 F/残差路径或诚实 absent；`benchmark-drill` 回归绿。
Exit Criteria:
- [x] 第 4 节对既有 14 题全部无 `TODO(AI)`，影响面引用 WI6/WI8 或如实 absent。
- [x] No owner-doc update required（Phase 4 统一）。
- [x] No log entry required（Phase 4 统一）。

## Phase 4 — 技能文档与回归

Targets: `.agents/skills/nop-customization-qa/SKILL.md`, `references/report-template.md`, `docs/logs/2026/12-27.md`
Skill: none

- [x] Fix: 技能文档与模板更新（现在时）：实体/动作解析步骤、`--classify` 与 30 题人工打分基准指针、第 4 节 WI6/WI8 引用规则；明确「人工 30 题打分基线未完成 → 分类准确率仍为未评」。
- [x] Fix: 当日 log 追加含 record-note 评估（bug note / lesson）。
Exit Criteria:
- [x] `qa-tests` / `qa-four-requirements` / `qa-pattern-classification` / `benchmark-drill` / `kq-tests` / `doc-checks` / `plan-status-check` 全 exit 0；`analyzed/` 与 WI6/WI8/WI10 零改动。
- [x] 技能文档与日志对齐；人工评分边界如实登记。

## Execution

- Executor: exec-wi12

## Draft Review Record

- dispatch review #review-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-7b3e91c4 to review-wi12
- 2026-12-27：iteration 1，共识 pass #review-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-7b3e91c4

## Verification

- pass qa-tests wi12-tests-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass qa-four-requirements wi12-four-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass qa-pattern-classification wi12-classify-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass benchmark-drill wi12-drill-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass kq-tests wi12-kq-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass doc-checks wi12-doc-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- pass plan-status-check wi12-status-1 exit=0 payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f
- payload fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f base=0bb8ba8763ef796bfa19e4f3fbf77f6fb70a1e09 paths=[".agents/skills/nop-customization-qa/SKILL.md",".agents/skills/nop-customization-qa/references/report-template.md","docs/logs/2026/12-27.md","docs/plans/erp-change-impact/2026-12-27-1245-wi12-customization-qa-upgrade-plan.md","docs/roadmaps/erp-change-impact-roadmap.md","tools/customization-qa.mjs","tools/data/change-pattern-classification-benchmark.json","tools/tests/customization-qa.test.mjs"]

## Closure

- dispatch audit #audit-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-67775677 to audit-wi12
- accepted #audit-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-67775677: pass — independent closure audit; 7/7 verify keys re-run exit 0 (qa-tests 18/18, qa-four-requirements 4/4 entity-consistent non-empty C/S, qa-pattern-classification 30/30 mechanical agreement only with humanScore all pending and no measured accuracy, benchmark-drill 14/14 with zero TODO(AI) in section 4 across all 14 questions and real WI6 F / WI8 residual / S.beanToDependents or honest absent, kq-tests 797 pass/11 skip/0 fail, doc-checks, plan-status-check); 30-question benchmark deterministic key-sorted without clock timestamps, >=6 per class across 5 classes; unresolved requirements emit entity-resolution=unresolved without fabricating entities; skill docs now-tense, all Phase checkboxes [x], Executor exec-wi12, log WI12 entry + record-note evaluation present; analyzed/, tracked packages/kms-*, WI6/WI8/WI10 deliverables and existing 14-question benchmark/answers untouched; payload=fc5f6635f120bf832e80af38e2d2f07ab671a82addef6feed892bab85e70593f ownership=whole-files #audit-r1-2026-12-27-1245-wi12-customization-qa-upgrade-plan-1-67775677
- Non-blocking observation: parallel analysis-capability-supremacy files (roadmap, plan, tools/semantic-core/*, docs/design/business-semantic-core.md, packages/kms-* UI/server changes) are present in the worktree from other sessions; not staged or committed by this audit.

## Deferred But Adjudicated

### 30 题量级人工打分基线（E-13 验收门槛）

- Classification: `watch-only residual`
- Why Not Blocking Closure: 本 plan 交付 30 题带正确模式标签的分类基准与机械回放能力；按 `analysis-benchmark.md` 与 epistemic 纪律，AI 不得自评 AI 归类结果并标 `measured`，实际人工打分须由人执行并回填 `humanScore`。
- Successor Required: `yes`（人工完成 30 题评分后回填 `humanScore` 并复核准确率；不新增 roadmap WI）
