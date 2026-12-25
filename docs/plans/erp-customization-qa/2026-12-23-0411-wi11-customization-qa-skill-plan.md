---
status: active
mission: erp-customization-qa
work-item: C4-WI11
verify: [qa-selftest, qa-test, qa-drill, benchmark-verify, answer-record, doc-refs, doc-timeliness]
---

# 2026-12-23-0411-wi11-customization-qa-skill-plan 定制问答 agent 技能（C4-WI11）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C4-WI11；验收门槛 = WI8 基准回放
> Related: WI4–WI10 的交付（`docs/plans/erp-customization-qa/`），技能宿主 `.agents/skills/`（`nop-git`/`nop-grillme` 先例）

## Current Baseline

- 技能宿主与格式：`.agents/skills/<dir>/SKILL.md`，YAML frontmatter `{name, description}` + markdown 指令；现有 `nop-git`（`name: git`）、`nop-grillme`、`nop-wiki`。`.agents/skills/README.md` 是**运维技能**索引；`docs/skills/README.md` 只登记方法/审计 prompt（两层分离，见 `.agents/skills/README.md:17-22`、`docs/skills/README.md:63-70`）。运维技能建议 ≤ ~120 行。
- 定制知识面（全部已交付，数据面在 `analyzed/`，gitignored）：
  - `K`=`analyzed/erp-customization-registry/registry.json`（87 entries；`recommendedPoint.means` 实测取值为 `config/model-first/delta/reserved-layer/processor/bizloader/eav-dyn/module-assembly/tenant/verification`（`unmapped` 只出现在 `alternatives`））与 `registry-report.json`；
  - `C`=`analyzed/erp-config/{config-keys,dictionaries,voucher-templates}.json`；
  - `S`=`analyzed/erp-assembly/{beans,xlib,tasks,actions,indexes}.json`；
  - `M`=`analyzed/erp-model/`（含 `consistency-report.json`）、`O`=`analyzed/erp-orm/`（含 `check-reports/state-machine-proofs.json`）；
  - `F`=state-machine proof 报告、`X`=consistency report。
- WI8 基准：`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`（14 题，5 类 + 2 负例）与答案记录 `…-answers.md`；回放 harness `tools/benchmark-verify.mjs`（导出 `runReplay`，`bash -c` + 120s 超时）、答案检查器 `tools/check-answer-record.mjs`。
- **当前门槛是红的（WI9/WI10 交付后的真实漂移）**：Q11 的 replay 对 `X.checkCounts` 全量求和，WI9 加入 MC-06..08、WI10 加入 MC-09 后，实测 `mc-total=4064`、`mc-errors=38`（MC-06 的 38 条 error 级 finding），而基准 expect 仍是 `mc-total=3920`、`mc-errors=0`；`benchmark-verify` 与 `answer-record` 因此 exit 1。`fsm-models=107`、`fsm-fail=64` 仍匹配。WI8 计划已登记的 reopening event 是“WI9/WI10 交付后加题且保持既有 expect 不变”——对聚合题不可行，必须在 WI11 显式裁定。
- 缺口：没有可复用的“自然语言定制需求 → 结构化、带证据路径的报告”技能，也没有把 WI8 基准变成技能验收 drill 的机制。
- 验证基线：`pnpm -C tools/knowledge-query test` 778/767/0/11，`typecheck` exit=0；`analyzed/` 五个证据面本机存在。

## Goals

- 新增可复用技能 `.agents/skills/nop-customization-qa/SKILL.md`（≤120 行）+ `references/report-template.md`：输入自然语言定制需求，规定六步工作流（每步带命令与期望输出）、epistemic 标注规则、报告模板、验收流程与反模式。
- 新增确定性取证助手 `tools/customization-qa.mjs`：`--requirement "<text>"` 给候选证据面与缺口；`--benchmark <json> --question Qn` 复用该题 replay 产出报告骨架；`--drill` 对 WI8 全部题目断言。
- **重基线 Q11**：把基准 JSON、基准源记录与答案记录（含叙述）的 Q11 聚合值更新为交付后实测值，并记录裁定理由（WI9/WI10 合法扩充了 consistency report）。
- 通过 WI8 基准回放作为验收门槛：`benchmark-verify` 与 `answer-record` 两个 verify key 同时绿。
- Owner docs 与全量验证更新。

## Non-Goals

- 不由助手生成 AI 叙述答案：助手只给确定性证据与骨架，叙述与引用由 agent 按技能填写（语义正确性不做机器评分，WI8 已登记）。
- **除 Q11 的重基线外**不修改 WI8 基准题、答案记录与 expect（Q11 是唯一被 WI9/WI10 改变聚合的题；重基线必须写 Decision，并更新基准 JSON、源记录与答案记录的 Tool/Evidence/Answer）。
- 不扩展 `/search` kind 白名单；不新增 knowledge-query 包类型。
- 不把数据面产物或 `_tmp/` 记录提交进 git；不修复 411 个 lint 错误。

## Task Route

- Type: `implementation-only change`（技能文档 + 确定性取证 CLI + 基准重基线；无公共 REST 契约变化）
- Owner Docs: `docs/architecture/knowledge-query.md`（取证面与检索边界）、`docs/architecture/analysis-benchmark.md`（benchmark/replay 语义与重基线）、`docs/context/codebase-map.md`（工具路由）、`.agents/skills/README.md`（运维技能索引）
- Skill Selection Basis: 本计划**交付**一个技能而非使用技能；无其他专门技能适用。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；零新增 npm 依赖。
- 只读依赖：erp checkout `/Volumes/data2/app/nop-app-erp`（`ERP_DIR` 覆盖；技能第 3 步要读其中两份 guide，registry `source.file` 也是 erp 相对路径）；数据面 `analyzed/erp-{customization-registry,config,assembly,model,orm}` 本机已存在。缺失时助手/harness 诚实标 `missing` 并失败，不伪造。
- 所有 replay 从仓库根运行；`--record`/临时输出写 `_tmp/`。
- Verification-key bindings（`benchmark-verify` 必须先于 `answer-record`）：

| Key | Command |
| --- | --- |
| `qa-selftest` | `node tools/customization-qa.mjs --self-test` |
| `qa-test` | `node --test tools/tests/customization-qa.test.mjs` |
| `qa-drill` | `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill` |
| `benchmark-verify` | `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json` |
| `answer-record` | `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 技能文档（工作流、命令与报告契约）

Targets: `.agents/skills/nop-customization-qa/SKILL.md`, `.agents/skills/nop-customization-qa/references/report-template.md`
Skill: none

- [x] (Add) frontmatter `{name: customization-qa, description: ...}`；目录名 `nop-customization-qa`（与 `nop-git`/`name: git` 同一约定，不是命名漂移）。正文 ≤120 行，详细模板放 `references/report-template.md`。
- [x] (Add) 六步工作流，每一步钉死**命令 + 期望输出**：
      1. **定制面归类**：`node tools/customization-qa.mjs --requirement "<text>"` → K 候选（id/means/epistemic/source.file）与 C/S 候选；结合 `K.recommendedPoint.means` 与备选给归类；无候选 → `no-candidates`（不编造）。
      2. **定制点定位**：若需求对应 WI8 题，跑 `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --question Qn`；否则用第 1 步候选 + 直接读 `C/S` JSON。Delta 证据路径固定为 `analyzed/erp-assembly/beans.json` 中 `file` 含 `/_delta/` 的 bean 声明（实测 28 个 delta 文件 / 29 条声明）；**不**引用 `index-data/kb.sqlite` 的图计数——该索引可能早于 WI4，旧索引会返回 0，必须当 stale 而不是“无 delta”。
      3. **定制步骤**：按 registry `source.file` 打开 erp `docs/age-guides/erp-impl-guide/`（配置）或 `erp-dev-guide/`（开发）的具体章节（`${ERP_DIR:-/Volumes/data2/app/nop-app-erp}/<source.file>`）。
      4. **影响面**：registry `upgradeImpact`、`S.beanToDependents`、第 2 步 delta 点。
      5. **完备性证明引用**：状态机问题引用 `F=analyzed/erp-orm/check-reports/state-machine-proofs.json`；模型/凭证模板问题引用 `X=analyzed/erp-model/consistency-report.json`（MC-01..09）与 `meta.invariants`（I1–I3，经 `node tools/fsm-check.mjs /Volumes/data2/app/nop-app-erp/app-erp-all/_dump/nop-app/nop/schema/biz/state-machine.xdef $(find /Volumes/data2/app/nop-app-erp/state-machines -name '*.fsm.xml')`（必须递归选文件：顶层只有 4 个，`generated/` 下 103 个，共 107 个；shell glob 不递归会漏检） 查看）。
      6. **报告**：按 `references/report-template.md` 五节 + 每节 `Evidence (<codes>): <path>` 与 `Epistemic:` 行。
- [x] (Add) **Epistemic 标注规则（钉死，只用封闭四类）**：`measured`（可机械计算：JSON 行、replay 输出、计数）、`heuristic`（命名/相似度推断，带 confidence 与 reason）、`judged`（人工/AI 判断，带 actor 与 rationale）、`proved`（只在有封闭结构推导时）。**没有 `not-evidenced` 这一类别**：缺证据写作 `measured (state: absent|unprovable, reason: <...>)`，不教第五类。
- [x] (Add) 诚实性规则：缺证据必须显式 absent/unprovable；`heuristic` 必须给理由；引用必须指向真实文件/键/bean；负例必须给 `Verdict: config cannot absorb it → <means>`。
- [x] (Add) 验收流程（技能自带）：`node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill`；再跑 `benchmark-verify` + `check-answer-record`（命令原文）。
- [x] (Add) 反模式清单：把 heuristic 说成 measured、只给散文不给路径、把 `_dump` 的业务内容当证据（xdef/schema 输入不算业务证据）、把运行时生成动作当源码声明、编造 absent 结论。

Exit Criteria:

- [x] 技能文档含六步工作流（每步命令 + 期望输出）、封闭四类 epistemic 规则、验收命令与反模式，且 ≤120 行；详细模板在 references 文件。
- [x] 文档不声称 `/search` 可直接检索包 chunk，并写明 erp checkout 缺失时的 absent 处理。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — 取证助手 CLI

Targets: `tools/customization-qa.mjs`, `tools/tests/customization-qa.test.mjs`
Skill: none

- [x] (Add) CLI：`node tools/customization-qa.mjs [--requirement "<text>"] [--benchmark <json> --question Qn | --drill] [--json] [--self-test] [--surfaces <json>]`；退出码 0 成功、1 有未满足断言/证据缺失、2 用法/IO；确定性输出（无时间戳）。`--surfaces <json>` 是仅供 self-test 的内部 seam（形状 `{"<code>":["<path>",...]}`，不属于公共契约），默认用内置常量表。
- [x] (Add) 证据面路径表（钉死）：`K=analyzed/erp-customization-registry/registry.json`、`C=analyzed/erp-config/{config-keys,dictionaries,voucher-templates}.json`、`S=analyzed/erp-assembly/{beans,xlib,tasks,actions,indexes}.json`、`M=analyzed/erp-model/{indexes.json,consistency-report.json}`、`O=analyzed/erp-orm/{indexes.json,check-reports/state-machine-proofs.json}`、`F=analyzed/erp-orm/check-reports/state-machine-proofs.json`、`X=analyzed/erp-model/consistency-report.json`；每个路径标 `exists|missing`。
- [x] (Add) `--requirement` 模式（钉死）：tokenizer = 小写 ASCII 字母数字串（`[a-z0-9]+`）；CJK 连续段长度 1 保留单字、否则切成相邻字符 **bigram**（“采购订单”→采购/购订/订单）；停用词固定英文小集合 `{the,a,an,and,or,of,to,for,in,on,is,are}`（CJK bigram 不过滤）；匹配 = 每个 token 对候选字段做**大小写不敏感子串**匹配，得分 = 命中的**不同** token 数（0 分不列出），平局按候选 id 升序；`N=5`；候选阈值 `--min-score`（默认 **1**；对 K/C/S 三面各自先过滤再取 `N=5`；技能建议精确场景用 `--min-score 2`），默认 1 保证长中文 bigram 输入可用；K 候选字段 `requirementCategory|recommendedPoint.label|recommendedPoint.detail|means`，C 候选字段 `key`，S 候选字段 `bean id|action entity.name`。输出文本格式固定为 `K <id> means=<m> epistemic=<e> score=<n> source=<file>` / `C key=<key> score=<n>` / `S bean=<id> score=<n>` / `no-candidates`；`--json` 为 `{requirement, tokens, surfaces:{K:[{id,means,epistemic,score,source}],C:[{key,score}],S:[{bean,score}]}, missing:[...]}`。
- [x] (Add) `--question Qn` 模式：从 benchmark JSON 取题，**复用 `runReplay`（从 `tools/benchmark-verify.mjs` 导入）** 执行 replay（bash -c、120s、只读），生成报告骨架：五节各含 `Evidence (<codes>): <path> exists|missing` 与 `TODO(AI): <该节要回答的问题>`；`## Evidence` 汇总每个 expect token 的 `found|missing`；`## Tool output` 原文；`## Epistemics` 默认 `measured: tool output + declared index rows`、`heuristic: name-based candidates`、`measured (state: absent, reason: ...)` 用于未覆盖的节。replay 非 0 或 token 缺失 → 仍输出报告但 exit 1。
- [x] (Add) `--drill`：对 benchmark 全部题目跑 `--question` 并逐题断言：replay exit 0、expect 全命中、五节齐全、**每节至少一条 `Evidence (...)` 且其路径存在**（不是只有模板标题）、无声明面 missing。打印逐题摘要；任一失败 exit 1。
- [x] (Add) `--self-test`：内嵌 fixture benchmark（2 题：一题全命中、一题缺 token）+ 临时证据面（经 `--surfaces`），断言报告结构、drill 的失败检测与退出码。
- [x] (Add) `tools/tests/customization-qa.test.mjs`：fixture 下断言 `--requirement "negative stock"` 命中含 `erp-inv.allow-negative-stock` 的 C 候选、`--requirement "负库存"` 命中 K 候选且 C 为空、`--requirement "客户要求采购订单新增两级审批"` 至少命中 1 个 K 候选（bigram 匹配）、no-candidates、`--question` 报告键、`--drill` 通过/失败、`--json` schema、坏参数 exit 2；`SKILL.md` 结构测试：6 个步骤标题、每步至少一条命令、references 模板的五节标题、总行数 ≤120。
- [x] (Proof) `node tools/customization-qa.mjs --self-test` 与 `node --test tools/tests/customization-qa.test.mjs` 通过。

Exit Criteria:

- [x] `--question` 对 Q4/Q13 生成含五节、每节 Evidence 行、Epistemics、Tool output 的报告，exit 0；`--requirement "negative stock"` 返回含 `erp-inv.allow-negative-stock` 的 C 候选，`--requirement "负库存"` 返回 K 候选。
- [x] `--drill` 对全部 14 题通过；注入坏 token 的 fixture 被 drill 判失败（exit 1）。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — Q11 重基线与 WI8 门槛

Targets: `docs/analysis/2026-12-23-0121-customization-question-benchmark.json`, `docs/analysis/2026-12-23-0121-customization-question-benchmark.md`, `docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md`, `docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md`, `tools/customization-qa.mjs`
Skill: none

- [x] (Add) **Q11 重基线（Decision）**：Q11 的 replay 是全量 `checkCounts` 求和；WI9/WI10 合法地新增 MC-06..09，实测 `mc-total=4064`、`mc-errors=38`（MC-06 的 38 条 error 级 finding），`fsm-models=107`、`fsm-fail=64` 不变。把 Q11 的 `expect`、**源记录 `…-benchmark.md` 的 Q11 段**、以及答案记录 Q11 的 **Tool/Evidence/Answer 叙述**（“模型一致性无 error 级结论”已不成立）更新为实测值；新 expect 必须等于执行时 live replay 的输出（先跑后写，不抄旧数），并在 `docs/architecture/analysis-benchmark.md` 记录“聚合题必须随检查器族重基线”的规则。备选“把 Q11 聚合 scope 到 MC-01..05”被拒：那会让题目不再反映当前报告，掩盖新增检查。
- [x] (Decision) 重基线是 WI8 已登记 reopening event 的显式裁定（“加题并保持既有 expect 不变”对聚合题不可行）；只改 Q11 一题，其他 13 题 expect 逐字节不变，并写理由。
- [x] (Proof) `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json` exit=0（14/14）。
- [x] (Proof) `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` exit=0。
- [x] (Proof) `node tools/customization-qa.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --drill` exit=0（14/14）。
- [x] (Add) 用技能对一个非基准真实需求做完整演练（例：“客户要求采购订单新增两级审批”）：`--requirement` 候选 → 按技能填五节报告 → 落 `docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md`（进 payload，不是临时文件；`docs/testing/` 仍是未启用的可选层，不为此改 project-context）→ `node -e` 断言报告里每个反引号路径都存在。
- [x] (Decision) 验收口径：工具侧门槛 = drill + benchmark-verify + answer-record；AI 叙述质量不做机器评分（WI8 已登记 successor），演练样本只作证据。

Exit Criteria:

- [x] WI8 基准回放与答案记录门槛双绿，drill 14/14；Q11 重基线有 Decision 与 owner-doc 规则。
- [x] 演练报告落盘且每个路径引用真实存在；技能文档的验收命令与实际 verify keys 一致。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — Owner docs、全量验证与闭环准备

Targets: `docs/architecture/knowledge-query.md`, `docs/architecture/analysis-benchmark.md`, `docs/context/codebase-map.md`, `.agents/skills/README.md`, `docs/logs/2026/12-23.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Add) `docs/architecture/knowledge-query.md`：新增“定制问答取证面（customization-qa）”小节（证据面代号/路径表、报告五节与 epistemic 标注、可检索性边界）。`docs/architecture/analysis-benchmark.md`：聚合题重基线规则与技能验收引用。`docs/context/codebase-map.md`：工具路由行。`.agents/skills/README.md`：登记 `nop-customization-qa`（运维技能层，不动 `docs/skills/README.md`）。全部当前时态。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C4-WI11 tick）、`.agents/skills/nop-customization-qa/SKILL.md`、`.agents/skills/nop-customization-qa/references/report-template.md`、`.agents/skills/README.md`、`tools/customization-qa.mjs`、`tools/tests/customization-qa.test.mjs`、`docs/architecture/knowledge-query.md`、`docs/architecture/analysis-benchmark.md`、`docs/context/codebase-map.md`、`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`、`docs/analysis/2026-12-23-0121-customization-question-benchmark.md`、`docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md`、`docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md`。`docs/logs/2026/12-23.md` 不进入 payload（共享面含其他会话未提交条目，沿用前序先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；按绑定表顺序运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check docs/plans/erp-customization-qa/2026-12-23-0411-wi11-customization-qa-skill-plan.md` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 七个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner docs 与技能/助手一致：读者能按文档运行 drill、读懂报告五节与 epistemic 标注、知道聚合题何时重基线。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi11

## Draft Review Record

- dispatch review #review-20261223-wi11-skill-1-2b8f5a06 to review-wi11
- 2026-12-23：iteration 1，共识 rejected #review-20261223-wi11-skill-1-2b8f5a06
- Reviewer findings (round 1, blocking): the WI8 replay gate was red in the live repo (Q11 mc-total/mc-errors drift after WI9/WI10) while the plan forbade fixing it; `not-evidenced` is outside the epistemics closed set; `--requirement` matching was under-specified and its exit criterion unmeetable by the pinned rule; the skill workflow had no commands and was not wired to the helper, with the erp checkout missing from prerequisites; the skill was registered in the wrong layer (docs/skills instead of .agents/skills) with an inconsistent name. Non-blocking items folded in: classification enum derived from registry means, non-vacuous drill assertions, --surfaces test seam, reuse runReplay, persisted exercise report, pinned --json schema and real plan path, skill line budget, analysis-benchmark owner doc. All addressed in the revision above.
- dispatch review #review-20261223-wi11-skill-2-7c4d1e95 to review-wi11
- 2026-12-23：iteration 2，共识 rejected #review-20261223-wi11-skill-2-7c4d1e95
- Reviewer findings (round 2, blocking): the Q11 re-baseline left contradictory records (Answer narrative and benchmark source record still said 3920/0) and the source record was not in Targets/payload; the pinned sqlite delta-graph step returns 0 against a stale pre-WI4 index; the pinned CJK opaque tokenizer makes the plan's own Chinese exercise return no-candidates. Non-blocking items folded in: means enum derived from means ∪ alternatives, xdef/fsm file placeholders pinned, --surfaces declared an internal seam, exercise moved to the plan directory instead of the unenabled docs/testing layer, Q11 fragility registered as a residual, SKILL.md structural test. All addressed in the revision above.
- dispatch review #review-20261223-wi11-skill-3-e93a5f21 to review-wi11
- dispatch review #review-20261223-wi11-skill-4-a1c8e640 to review-wi11
- dispatch review #review-20261223-wi11-skill-5-f7b3d028 to review-wi11
- 2026-12-23：iteration 5，共识 accepted #review-20261223-wi11-skill-5-f7b3d028

## Verification

- measured (erp checkout + data plane, read-only): skill .agents/skills/nop-customization-qa/SKILL.md 86 lines; helper self-test 23 assertions; helper tests 12/12; drill 14/14; benchmark replay 14/14; answer-record 14; Q11 re-baselined to fsm-models=107 fsm-fail=64 mc-total=4064 mc-errors=38 in the benchmark JSON, source record and answers narrative; exercise report 29 backticked paths, 0 missing.
- payload 47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b base=c1da05d0e68f4d70624024a1ccc48d653de98486 paths=[".agents/skills/README.md",".agents/skills/nop-customization-qa/SKILL.md",".agents/skills/nop-customization-qa/references/report-template.md","docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md","docs/analysis/2026-12-23-0121-customization-question-benchmark.json","docs/analysis/2026-12-23-0121-customization-question-benchmark.md","docs/architecture/knowledge-query.md","docs/context/codebase-map.md","docs/architecture/analysis-benchmark.md","docs/plans/erp-customization-qa/2026-12-23-0411-wi11-customization-qa-skill-plan.md","docs/plans/erp-customization-qa/2026-12-23-customization-qa-exercise.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/customization-qa.mjs","tools/tests/customization-qa.test.mjs"]
- pass qa-selftest 20261223-wi11-lead-selftest-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass qa-test 20261223-wi11-lead-qatest-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass qa-drill 20261223-wi11-lead-drill-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass benchmark-verify 20261223-wi11-lead-bverify-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass answer-record 20261223-wi11-lead-answer-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass doc-refs 20261223-wi11-lead-docrefs-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
- pass doc-timeliness 20261223-wi11-lead-doctime-1 exit=0 payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b
## Closure

- dispatch audit #audit-r1-20261223-wi11-skill-1-6d0b9f42 to audit-wi11
- accepted #audit-r1-20261223-wi11-skill-1-6d0b9f42: independently re-ran all seven gates green (self-test 23 assertions; tests 12/12; drill 14/14; benchmark-verify 14/14; answer-record 14; doc-refs; doc-timeliness); Q11 live replay fsm-models=107 fsm-fail=64 mc-total=4064 mc-errors=38 matches the re-baselined benchmark JSON, source record and answers record (Tool/Answer/Evidence); all 14 drill reports carry 5 sections with existing-path Evidence lines; SKILL.md 86 lines with six command-bearing steps, closed four-label epistemics and references template; helper is deterministic across repeated runs with every pinned mode; payload re-snapshots identically and all 14 files are this plan's work (shared 12-23 log excluded and recorded); owner docs current-tense; C4-WI11 left for the coordinator tick; no P0/P1/P2 findings payload=fec9f5583c8f1dd1029b9e98652ac4dda0f2ed68a7eed2f5fb2981bd0160b19d ownership=whole-files
- dispatch audit #audit-r2-20261223-wi11-skill-1-9b5e2c74 to audit-wi11
- accepted #audit-r2-20261223-wi11-skill-1-9b5e2c74: round-2 re-audit after the coordinator ticked C4-WI11; the 14-path snapshot reproduces the recorded digest and substituting the pre-tick roadmap blob reproduces the round-1 digest exactly, proving the tick is the only delta; all seven gates re-ran green (self-test 23 assertions, tests 12/12, drill 14/14, benchmark-verify 14/14, answer-record 14, doc-refs, doc-timeliness); roadmap now 11/11; no P0/P1/P2 findings payload=47f19310ab6081b1d0aa536e96ea7aa1d9cc46059c70f1fc9200e9ad146a397b ownership=whole-files

## Deferred But Adjudicated

### AI 叙述答案的语义评分

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 技能验收门槛是工具侧 drill + WI8 回放 + 答案记录检查；叙述正确性需 rubric/人工或 LLM 判定，WI8 已登记同一 successor。
- Successor Required: `yes`（WI8 的后继 rubric 工作）
- Reopening event: 引入 rubric 或人工判定通道时，把评分列加入答案记录。

### Q11 聚合值随检查器族漂移

- Classification: `watch-only residual`
- Why Not Blocking Closure: Q11 对 `checkCounts` 全量求和，任何 MC 新增/计数变化都会使它失效；本次已重基线并有 owner-doc 规则。再发生时按规则重基线。
- Successor Required: `no`
- Reopening event: 下一次 checker 族或模型计数变化时；若重复两次，则把 Q11 拆成稳定事实题 + checker-family presence 题（WI8 的 reopening event 也要求加 MC-06/MC-09 题）。

### 技能对 `/search` 检索通道的依赖

- Classification: `watch-only residual`
- Why Not Blocking Closure: 取证走数据面 JSON 直读（`analyzed/`），不依赖 kind 白名单；`/search` 的 kind 缺口仍是既有 residual。
- Successor Required: `no`
- Reopening event: `src/kinds.ts` 登记 package chunk kind 后，可增加“经 /search 取证”的可选步骤。
