---
status: active
mission: erp-customization-qa
work-item: C2-WI8
verify: [harness-test, benchmark-check, benchmark-verify, answer-record, doc-refs, doc-timeliness]
---

# 2026-12-23-0121-wi8-customization-benchmark-plan 定制问答基准与回放（C2-WI8）

> Source: `docs/roadmaps/erp-customization-qa-roadmap.md` C2-WI8；格式权威 `docs/architecture/analysis-benchmark.md`
> Related: WI7 registry `docs/plans/erp-customization-qa/2026-12-23-0011-wi7-customization-registry-plan.md`（本基准的主要证据面）；既有 erp 深度问题基准 `docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json`

## Current Baseline

- 既有基准机制（`docs/architecture/analysis-benchmark.md`）：
  - schema `analysis-benchmark-v1`：`{schema, project, sourceRecord?, questions:[{id, question, evidence, answerForm, replay, expect}]}`；`id` 匹配 `Q<n>[a-z]?` 且唯一；`evidence` 至少 **2 个不同**非空 surface code；`replay` 是可执行只读命令；`expect` 非空去重，必须全部出现在 replay stdout。
  - 校验器 `tools/benchmark-check.mjs --benchmark <file.json>`（exit 0/1/2）。
  - 回放 harness `tools/benchmark-verify.mjs --benchmark <file.json> [--only Q1,Q2] [--json]`：逐题 `bash -c` 执行 replay（默认 cwd=仓库根、超时 120s），核对 exit=0 与 expect token；结果只打印不落盘；`--json` 打印整个 result 对象。
  - 既有基准 2 个：`docs/analysis/2026-12-22-0730-erp-deep-question-benchmark.json`（11 题）与 `2026-12-22-0745-entropy-deep-question-benchmark.json`；索引在 `docs/analysis/README.md`；测试 `tools/tests/benchmark-{check,verify}.test.mjs`。
- 现有定制证据面（本地数据面，gitignored，已由前序 WI 实跑产生，形状已实测）：
  - `C` = `analyzed/erp-config/`：`config-keys.json` 顶层 `{keys:[{key,declarations,consumers,applicationDefaults}], candidates, errorCodes}`（433 keys）、`dictionaries.json`、`voucher-templates.json`。
  - `S` = `analyzed/erp-assembly/`：`beans.json`、`xlib.json`、`tasks.json`、`actions.json`、`indexes.json`（103 beans files / 368 entities / 220 actions）。
  - `K` = `analyzed/erp-customization-registry/registry.json`：顶层 `{schema,domain,tool,sources,totals,entries:[{id,entryType,requirementCategory,recommendedPoint:{means,label,detail},alternatives,constraints,upgradeImpact,evidencePaths,source,epistemic,epistemicReason}],diagnostics}`（87 entries）与 `registry-report.json`。
  - `M`=`analyzed/erp-model`、`O`=`analyzed/erp-orm`、`F`=fsm 报告、`X`=`analyzed/erp-model/consistency-report.json`。
- 缺口：没有覆盖“定制问答”五类问题（需求归类、定制点定位、定制步骤、升级影响、完备性证明引用）的基准；harness 不记录逐题结果；没有“配置做不到必须转开发”的负例。
- 验证基线：`pnpm -C tools/knowledge-query test` = 778 tests / 767 pass / 0 fail / 11 skipped，`typecheck` exit=0（C1-WI6 交付后实测）；`node --test tools/tests/benchmark-{check,verify}.test.mjs` 全绿。

## Goals

- 新建 customization-question benchmark（markdown 源记录 + `analysis-benchmark-v1` JSON）：14 题覆盖五类问题 + 2 个负例，每题 >=2 个证据面、答案形态、只读 replay 与 expect token。
- 回放 harness 增加**逐题记录**：`--record <file>` 写 `benchmark-replay-v1` JSON（每题 exit/expect/stdout/stderr）；默认输出与返回结构逐字节不变。
- 产出 AI 可追溯答案记录（markdown：Tool/Answer/Evidence，负例带 Verdict），并新增 `tools/check-answer-record.mjs` 机械检查覆盖与引用（不空过）。
- 更新 owner doc（record 模式、证据面代号、类别前缀约定、答案记录与检查口径）。

## Non-Goals

- 不新增 benchmark schema 版本：复用 `analysis-benchmark-v1`，类别写在题干前缀（`[需求归类]` 等）与源记录分节。
- 不在 replay 里调用 LLM、不写仓库（`--record` 只写显式 `_tmp/` 路径）、不改数据面产物。
- 不把依赖 WI9/WI10 未建工具的证明题写进基准；完备性证明引用只指向现有 fsm-check / check-model-consistency 产物。
- 不修改既有 2 个基准与其 expect；不把基准索引进 KMS。
- 不修复 411 个既有 lint 错误。

## Task Route

- Type: `implementation-only change`（基准内容 + harness 记录模式 + 答案检查器；无产品 API 契约变化）
- Owner Docs: `docs/architecture/analysis-benchmark.md`（Phase 4 更新）
- Skill Selection Basis: 无专门技能适用；标准 plan → 独立 draft review → 独立执行 → 独立 closure audit。

## Infrastructure And Config Prereqs

- Node >= 25（v25.3.0 实测）+ pnpm；零新增 npm 依赖。
- 数据面依赖（只读，gitignored）：本机已有 `analyzed/erp-{config,assembly,customization-registry,model,orm}`；缺失时对应题目 replay 诚实失败，不允许伪造。K 面只读 registry JSON 文件，不读可变的 `knowledge-objects.sqlite`（多会话共享、计数不稳定）。
- replay 统一从仓库根运行；`--record` 路径必须位于 `_tmp/`。
- Verification-key bindings（`benchmark-verify` 必须先于 `answer-record` 运行）：

| Key | Command |
| --- | --- |
| `harness-test` | `node --test tools/tests/benchmark-check.test.mjs tools/tests/benchmark-verify.test.mjs tools/tests/check-answer-record.test.mjs` |
| `benchmark-check` | `node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` |
| `benchmark-verify` | `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json` |
| `answer-record` | `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` |
| `doc-refs` | `node tools/check-doc-references.mjs` |
| `doc-timeliness` | `node tools/check-doc-timeliness.mjs` |

## Phase 1 — 基准内容（五类问题 + 负例）

Targets: `docs/analysis/2026-12-23-0121-customization-question-benchmark.md`, `docs/analysis/2026-12-23-0121-customization-question-benchmark.json`
Skill: none

- [x] (Add) 源记录 md：证据面代号表（C/S/K/M/O/F/X）、五类问题判定口径、深度规则（**必须通过 >=2 个 artifact 的 join 回答业务问题；纯计数查询不算**）、答案形态与验收规则（答案必须引用文件路径与 replay token）。每题列 `Joins: <code>=<artifact path> (<token>)`（>=2 条，code 与 benchmark evidence 对应），replay 命令文本必须真实包含这些 artifact 路径。
- [x] (Add) 基准 JSON：**14 题**（Q1–Q14），题干前缀标类别：需求归类 3（Q1–Q3）、定制点定位 3（Q4–Q6）、定制步骤 2（Q7–Q8）、升级影响 2（Q9–Q10）、完备性证明引用 2（Q11–Q12）、负例 2（Q13–Q14）。
- [x] (Add) 已实测的完整样板题（写进 JSON，expect 为实测 token）：
  - Q4 `[定制点定位] 负库存开关：它由哪个 Constants 文件声明（含消费方数），registry 对“允许/禁止负库存”这一需求类别推荐什么定制点？` evidence `["C","K"]`；replay `node -e "const C=require('./analyzed/erp-config/config-keys.json');const R=require('./analyzed/erp-customization-registry/registry.json');const k=C.keys.find(x=>x.key==='erp-inv.allow-negative-stock');const e=R.entries.find(x=>x.requirementCategory.includes('负库存'));console.log('key='+k.key+' decl='+k.declarations[0].file.split('/').pop()+':'+k.declarations[0].line+' consumers='+k.consumers.length+' registry-means='+e.recommendedPoint.means+' registry-epistemic='+e.epistemic)"`；expect `["key=erp-inv.allow-negative-stock","decl=ErpInvConstants.java:16","registry-means=config"]`（实测 stdout 一致；C 与 K 两个 artifact 都被读取）。
  - Q13 `[负例] 给所有客户加一个持久化字段：配置能吸收吗？` evidence `["K","C"]`；replay `node -e "const C=require('./analyzed/erp-config/config-keys.json');const R=require('./analyzed/erp-customization-registry/registry.json');const rows=R.entries.filter(x=>x.requirementCategory.includes('加持久化字段'));const cfg=rows.filter(x=>x.recommendedPoint.means==='config'||x.alternatives.some(a=>a.means==='config'));const hits=C.keys.filter(k=>/ext[-_.]?field|dynamic[-_.]?field|add[-_.]?column|persist/i.test(k.key));const means=[...new Set(rows.map(x=>x.recommendedPoint.means))].join(',');console.log('registry-rows='+rows.length+' config-capable='+cfg.length+' config-key-hits='+hits.length+' means='+means+(cfg.length===0&&hits.length===0?' NO-CONFIG-PATH':' CONFIG-PATH-EXISTS'))"`；expect `["config-capable=0","config-key-hits=0","NO-CONFIG-PATH"]`（实测；K 与 C 两个 artifact 都被读取）。
- [x] (Add) **负例协议（钉死）**：负例只从 registry 中 `recommendedPoint.means !== 'config'` 且所有 `alternatives` 都不含 config 的需求类别里选；replay 必须同时读取 registry 与 config key 清单，打印 `registry-rows`、`config-capable`、`config-key-hits`、`means`，且**只有在 `config-capable=0 && config-key-hits=0` 时才打印 `NO-CONFIG-PATH`**（无条件 echo 不能通过，因为 expect 同时包含计数 token）。答案记录的 `Verdict: config cannot absorb it → <means>` 中 `<means>` 必须等于 replay 输出的 `means=` 值。
- [x] (Add) 其余 12 题的 replay 同样是只读 `node -e`（读 `analyzed/*.json`），确定性输出 expect token；不得写文件/建表/改库。数据面缺失时命令自然报错（诚实失败）。
- [x] (Proof) 只做结构证明：`node tools/benchmark-check.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` exit=0。逐题 replay 的执行证据统一在 Phase 3 的 record 中落盘（此处不重复手跑）。

Exit Criteria:

- [x] 14 题全部通过 `benchmark-check`；五类问题与负例齐全，每题 evidence >=2 个不同代号，深度规则在源记录中可判定。
- [x] 两个样板题（Q4 正例、Q13 负例）的 expect 为当前实测 stdout 的真实子串；负例哨兵是有条件的。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 2 — Harness 逐题记录模式

Targets: `tools/benchmark-verify.mjs`, `tools/tests/benchmark-verify.test.mjs`
Skill: none

- [x] (Add) `benchmark-verify.mjs` 新增 `--record <file>`：写 `benchmark-replay-v1` JSON：`{schema:'benchmark-replay-v1', benchmark:<仓库相对路径>, project:<benchmark.project>, questions:[{id, command, ok, errors, exit, expect:[{token,found}], stdout, stderr}]}`。stdout/stderr **完整保存**（不截断；`--json` 的 400 字符截断保持不变）。
- [x] (Fix) seam 不改返回结构：`verifyBenchmark` 仅新增可选 `onRun({id, command, result})` 回调，`run(q.replay, {cwd})` 的调用签名不变；main 在 `--record` 时收集 onRun 事件，默认路径零行为变化。
- [x] (Add) `--record` 路径守卫：先 `mkdirSync(<repo>/_tmp,{recursive:true})`，对**已存在的父目录**做 `realpathSync` 再 join basename（不要对尚未创建的 record 路径直接 realpath，会 ENOENT），最终路径必须位于 `<repo>/_tmp/` 下，否则 exit 2、不写文件。写文件只在 benchmark schema 合法后发生；replay 失败时仍写 record（题目 ok=false）并以 exit 1 结束；`--record` 与 `--json` 可同时使用（record 落盘 + JSON 打印）。
- [x] (Fix) 头注释的“harness 不写仓库”改为“除显式 `--record`（限 `_tmp/`）外只读”。
- [x] (Decision) record 不含 AI 答案：harness 只记录工具侧可复现事实；AI 答案由 Phase 3 的答案记录文件承载并逐题回指 record 的 id。备选“把 AI 答案塞进 JSON”被拒：harness 不应依赖模型，记录必须可机械重放。
- [x] (Add) `tools/tests/benchmark-verify.test.mjs` 新增：默认 CLI stdout 与现状逐字相同且**不写文件**（spawn 快照）、`--record` 产物 schema/题目数/expect found/failing 题 ok=false、`--only` 只记录所选题、非法 benchmark 不写 record 且 exit 1、`--record` 缺参数 exit 2、record 路径不在 `_tmp/` exit 2、`--json --record` 两者都生效。既有断言不改。
- [x] (Proof) `node --test tools/tests/benchmark-check.test.mjs tools/tests/benchmark-verify.test.mjs` 通过。

Exit Criteria:

- [x] 默认行为不变（既有测试全绿、无断言改动；新增 CLI 快照证明 stdout 不变且无文件写出）。
- [x] `--record` 产物可 JSON 解析且逐题含 exit/expect/stdout/stderr；越界路径被拒。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 3 — 真实回放、答案记录与覆盖检查

Targets: `docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md`, `tools/check-answer-record.mjs`（新增）, `tools/tests/check-answer-record.test.mjs`（新增）
Skill: none

- [x] (Proof) `node tools/benchmark-verify.mjs --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json --record _tmp/customization-benchmark-replay.json` exit=0（14/14）。
- [x] (Add) 答案记录 md：每题 `### Q<n> <题干摘要>` + `Joins:`（`<code>=<backticked artifact path>`，>=2 条，与 benchmark evidence 对应）+ `Tool:`（replay 的关键 stdout 行）+ `Answer:`（1–3 句）+ `Evidence:`（至少一个反引号仓库相对路径 + 至少一个该题 expect token）；负例另加 `Verdict: config cannot absorb it → <means>`。
- [x] (Add) `tools/check-answer-record.mjs --answers <md> --replay <json> --benchmark <json>`（exit 0 全过、1 有错逐题列出、2 用法/IO）。解析规则钉死：
  - 节 = 行首 `^### (Q\d+)\b`；每题恰好一节，多/少/未知 id 都算错。
  - 该题 record 必须 `ok===true`、`exit===0`、且所有 `expect[].found===true`；否则该题直接失败（不允许部分命中通过）。
  - 每节必须有行首 `Tool:`、`Joins:`、`Answer:`、`Evidence:`；负例题（benchmark 题干含 `[负例]`）还必须有 `Verdict:` 且匹配 `^Verdict: config cannot absorb it → (\S+)$`，其 means 必须等于该题 record stdout 中的 `means=<value>`。
  - `Joins:` 至少两条 `<code>=<backticked path>`，code 互不相同且覆盖 benchmark 该题的 evidence 数组；每个 path 必须存在、出现在该题 record 的 `command` 中、且出现在 `Evidence:` 中。
  - `Tool:` 至少含一个该题 record 中 found=true 的 expect token。
  - `Evidence:` 至少含一个反引号内的仓库相对路径（在磁盘存在）且至少含一个反引号 token 是该题 expect token 之一并出现在 record stdout 中。
  - `Answer:` 非空且 >= 20 字符。
  - 不允许空过：record 缺该题、ok=false、expect 全 false、Joins 路径未被 command 读取、路径不存在都各自报错。
- [x] (Add) `tools/tests/check-answer-record.test.mjs`：fixture 覆盖全过、缺节、缺 label、Evidence 路径不存在、token 不在该题 stdout、负例缺 Verdict、负例 Verdict 与 means 不符、无条件哨兵（Tool 无 found token）、record ok=false（含一个 expect 未命中）、Joins 路径未出现在 command、坏 JSON/缺参数。
- [x] (Proof) `node tools/check-answer-record.mjs --answers docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md --replay _tmp/customization-benchmark-replay.json --benchmark docs/analysis/2026-12-23-0121-customization-question-benchmark.json` exit=0。
- [x] (Proof) 重跑 replay 两次，record 的 questions[].stdout/expect 稳定（record 无时间戳字段）。

Exit Criteria:

- [x] 14 题 replay 全通过并落盘 record；答案记录逐题有 Tool/Answer/Evidence，负例有 Verdict，检查器 exit=0。
- [x] 检查器对每类错误都能失败（fixture 证明），不存在“自洽但空过”的通过路径。
- [x] No owner-doc update required at this phase（Phase 4 统一更新）。
- [x] No log entry required。

## Phase 4 — Owner doc、全量验证与闭环准备

Targets: `docs/architecture/analysis-benchmark.md`, `docs/analysis/README.md`, `docs/logs/2026/12-23.md`, `docs/roadmaps/erp-customization-qa-roadmap.md`
Skill: none

- [x] (Add) 更新 `docs/architecture/analysis-benchmark.md`（record 示例路径写成 `_tmp/<record>.json`，走 doc-refs 的 example 分类，避免要求临时文件存在）：`--record` 模式与 `benchmark-replay-v1` schema、`_tmp/` 路径守卫、定制证据面代号（C/S/K/M/O/F/X）、类别题干前缀约定、AI 答案记录（Joins/Tool/Answer/Evidence/Verdict）与 `check-answer-record` 解析规则，并注明负例的 `config-key-hits` 是名字模式启发式（不是配置语义证明）。当前时态。
- [x] (Add) `docs/analysis/README.md` 索引加入新 benchmark 与答案记录两行。
- [x] (Decision) 交付 payload 路径集固定为：本 plan、`docs/roadmaps/erp-customization-qa-roadmap.md`（C2-WI8 tick）、`docs/architecture/analysis-benchmark.md`、`docs/analysis/README.md`、`docs/analysis/2026-12-23-0121-customization-question-benchmark.md`、`docs/analysis/2026-12-23-0121-customization-question-benchmark.json`、`docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md`、`tools/benchmark-verify.mjs`、`tools/tests/benchmark-verify.test.mjs`、`tools/check-answer-record.mjs`、`tools/tests/check-answer-record.test.mjs`。`docs/logs/2026/12-23.md` 不进入 payload（共享面含其他会话未提交条目，沿用前序先例）。顺序：closure audit 通过 → coordinator tick roadmap → 最终 `--snapshot`。
- [x] (Proof) 快照前完成全部 payload 内容，然后按 `commit-plan.mjs --snapshot` 固定点流程记录 payload 行；按绑定表顺序运行全部 verify keys 并在 `## Verification` 记录 pass 行。
- [x] (Proof) `node tools/plan-status.mjs --check <plan>` 与 `node tools/plan-status.mjs --roadmap docs/roadmaps/erp-customization-qa-roadmap.md` 通过。

Exit Criteria:

- [x] 六个 verify key 全部 exit=0（scoped 运行必须标注并写残留风险；不得把未运行命令报绿）。
- [x] owner doc 与基准/答案记录一致：读者能按文档新增题目、跑 record、写答案记录并复算。
- [x] `docs/logs/` 写有一条聚合闭环条目（决策性内容，不重复 plan 进度）。

## Execution

- Executor: executor-wi8

## Draft Review Record

- dispatch review #review-20261223-wi8-benchmark-1-e17b4c60 to review-wi8
- 2026-12-23：iteration 1，共识 rejected #review-20261223-wi8-benchmark-1-e17b4c60
- Reviewer findings (round 1, blocking): the coverage check was promised but not pinned and the answer-record contract was not machine-parseable; the `--record` schema conflicted with the byte-identical default-output guarantee and the compatibility proof could not catch it; the negative-case protocol was not pinned and the Q13 example was not established as config-impossible. Non-blocking items folded in: K surface restricted to registry JSON (no mutable object DB), Q9 test-overlay framing, fully worked example questions and a depth rule, Deferred entry for WI9/WI10 extension, docs/analysis/README index in payload, Phase 1 manual replay proof removed, record `project` field and full stdout/stderr, harness read-only header updated. All addressed in the revision above.
- dispatch review #review-20261223-wi8-benchmark-2-6f2a8d31 to review-wi8
- 2026-12-23：iteration 2，共识 rejected #review-20261223-wi8-benchmark-2-6f2a8d31
- Reviewer findings (round 2, blocking): the two worked samples violated the depth rule and declared unread surfaces (Q4 read only C, Q13 read only K); check-answer-record admitted a vacuous pass for a recorded question with ok=false. Non-blocking items folded in: per-question Joins enforcement against the recorded command, doc-refs-safe example path, realpath/_tmp guard with mkdir, stable question-specific Q4 tokens, Phase 4 README target, Evidence token specificity, Verdict-vs-means match. All addressed in the revision above.
- dispatch review #review-20261223-wi8-benchmark-3-b3c7e210 to review-wi8
- 2026-12-23：iteration 3，共识 accepted #review-20261223-wi8-benchmark-3-b3c7e210
  Residual notes (non-blocking):
  - The `--record` `_tmp/` guard should realpath the existing parent directory and join the basename; `realpathSync` on a not-yet-created record path throws ENOENT.
  - The source-record `Joins` token is not machine-checked: the checker verifies path presence in `command`/`Evidence`, which proves textual inclusion, not an actual read.
  - Q13's `means=model-first` is pinned only through the Verdict cross-check, not `expect`; `config-key-hits` is a name-pattern heuristic and should be documented as such in the owner doc.

## Verification

- measured: 14 questions (需求归类 3 / 定制点定位 3 / 定制步骤 2 / 升级影响 2 / 完备性证明引用 2 / 负例 2), every question declares >=2 evidence surfaces and every replay reads >=2 artifacts; benchmark-check OK (14); replay 14/14 with ok=true, exit=0 and all expect tokens found; answer-record checker OK (14); harness tests 29/29.
- payload 9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1 base=473bc4ce8ed306e7eba1912ea3f7d6fbe9ea18f7 paths=["docs/analysis/2026-12-23-0121-customization-question-benchmark-answers.md","docs/analysis/2026-12-23-0121-customization-question-benchmark.json","docs/analysis/2026-12-23-0121-customization-question-benchmark.md","docs/analysis/README.md","docs/architecture/analysis-benchmark.md","docs/plans/erp-customization-qa/2026-12-23-0121-wi8-customization-benchmark-plan.md","docs/roadmaps/erp-customization-qa-roadmap.md","tools/benchmark-verify.mjs","tools/check-answer-record.mjs","tools/tests/benchmark-verify.test.mjs","tools/tests/check-answer-record.test.mjs"]
- pass harness-test 20261223-wi8-lead-harness-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
- pass benchmark-check 20261223-wi8-lead-bcheck-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
- pass benchmark-verify 20261223-wi8-lead-bverify-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
- pass answer-record 20261223-wi8-lead-answer-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
- pass doc-refs 20261223-wi8-lead-docrefs-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
- pass doc-timeliness 20261223-wi8-lead-doctime-1 exit=0 payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1
## Closure

- dispatch audit #audit-r1-20261223-wi8-benchmark-1-58b0e13a to audit-wi8
- accepted #audit-r1-20261223-wi8-benchmark-1-58b0e13a: independent closure audit re-ran all six verify keys green (harness-test 29/29; benchmark-check 14 questions; benchmark-verify 14/14 ok=true exit=0 all expect found, two records byte-identical; answer-record 14; doc-refs and doc-timeliness exit=0), confirmed 14 questions across 5 categories + 2 negatives with >=2 evidence surfaces and >=2 artifacts read per replay, spot-checked Q4/Q13 against the raw data surfaces (Q13 sentinel is conditional on config-capable=0 && config-key-hits=0), re-derived the payload sha256 from the exact 11-path set, and verified whole-file ownership, a current-tense owner doc, the shared-surface log entry (excluded from payload) and an untouched roadmap; no P0/P1 findings. payload=ae68390d16658393604bd2dbf49e38f318ae9b2d6a4aa292975a5f06f15a5b59 ownership=whole-files
- dispatch audit #audit-r2-20261223-wi8-benchmark-1-1e6f4a08 to audit-wi8
- accepted #audit-r2-20261223-wi8-benchmark-1-1e6f4a08: round-2 closure audit re-derived the snapshot for the exact 11-path set (9a64cd22 base=473bc4c) and proved the only substantive delta since round 1 is the one-line C2-WI8 roadmap tick by substituting the pre-tick roadmap blob into the current per-path entries, which reproduces round-1 ae68390d exactly (plan normalized digest unchanged); re-ran the gates green (harness 29/29, benchmark-check 14, replay 14/14 with the record byte-identical to round 1, answer-record 14, doc-refs/doc-timeliness/roadmap exit=0); no P0/P1/P2 issues; ownership remains whole-files. payload=9a64cd22833c9fcc0cbbdedf1eee0d40a1325e1679c588a52292e3e2878007a1 ownership=whole-files

## Deferred But Adjudicated

### WI9/WI10 落地后的证明引用题扩展

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 跨模型联合校验（ORM↔FSM 值域、模块 DAG、BOM 环、模板借贷平衡、`meta.invariants`）尚未工具化；完备性证明引用题当前只引用 fsm-check 与 check-model-consistency 的既有产物。
- Successor Required: `yes`（WI9/WI10）
- Reopening event: WI9 或 WI10 交付后，为对应检查器增加至少一题（evidence 面加新的检查报告代号），并保持既有题目 expect 不变。

### AI 答案的语义评分

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: 工具侧（replay + expect）是机械验收；AI 答案只做覆盖与可追溯性检查，不做语义正确性评分（需要 rubric/人工或 LLM 判定，属 WI11 的验收门槛设计）。
- Successor Required: `yes`（WI11）
- Reopening event: WI11 需要把“答案正确性”作为门槛时，在 record 上增加 rubric 或人工判定列。

### 基准题对数据面产物的依赖

- Classification: `watch-only residual`
- Why Not Blocking Closure: replay 读 `analyzed/`（gitignored），与既有 erp 深度问题基准同构；数据面缺失时题目诚实失败而不是伪造。冷启动机器需先跑 WI5–WI7 的 ingest。
- Successor Required: `no`
- Reopening event: 若基准要在无数据面的 CI 上运行，增加 fixture 数据面或 skip 标记（需 owner doc 决策）。
