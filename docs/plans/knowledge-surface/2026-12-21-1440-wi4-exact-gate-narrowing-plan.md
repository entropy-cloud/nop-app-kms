---
status: active
mission: knowledge-surface
work-item: M1-WI4
verify: [test, wiki-test, doc-hygiene]
---

# 2026-12-21-1440-wi4-exact-gate-narrowing-plan M1-WI4 精确门收窄：只阻塞 proved ∧ exact ∧ 非空 checks

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M1-WI4（deps: WI1, WI3）
> Related: `docs/design/knowledge-surface-epistemics.md` §5（消费规则）与 §5.1（门禁消费面登记）、`docs/design/fsm-proof-toolchain.md` §8、`docs/design/wiki-generation-design.md`

## Current Baseline

- 规范（WI1）：门禁 MUST 只阻塞 `proved ∧ approx: exact` 且非空 `checks` 中的 `FAIL`；`measured`/`heuristic`/`judged` MUST NOT 因自身阻塞；`judged` 门只有登记为合法例外才成立（§5、§5.1）。approx 缺省时必须同时产出 `missing-approx` 事实（§4.2、§5）。
- 共享信封内核（WI3，`tools/knowledge-report.mjs`）已实现 `knowledge-report-v1` 的构造/校验/身份/排序/序列化，但**没有门判定函数**；`fsm-check --report` 只是增量输出。
- 实际门禁面（WI2 审计登记，代码实测）：
  1. `tools/fsm-check.mjs` 退出码 = `zeroModels || totalFailed + loadFailures > 0`（`report.summary.fail` 计全部 FAIL，不分 approx/类别）。S 语义（`measured`）、`approx: over/under` 的 P/E FAIL 目前都阻塞。无模型参数时先在用法守卫 `rest.length < 2` 退出 2；`zeroModels` 分支只在“参数齐全但没有任何可判定模型”时可达。
  2. `tools/wiki-gen/lib/gate.mjs` exit 2 = 任一 `severity: error` finding；`tools/wiki-gen/lib/check.mjs` 中 WG000–WG007 均为 `error`（WG006 compileKey 漂移、WG007 记录页缺失登记为 `measured`），WG008/WG009 为 warning。gate 同时并入 `verifyClaims` 的 EV 系列 finding；EV004（缺失裁决）为 `error`。
  3. `tools/wiki-gen/lib/claims.mjs` 与 ingest S6：`stale-unruled` → exit 2 / halt；这是**缺失裁决**（`judged`），不是 measured 输出阻塞。
  4. S6 acceptance：`acceptance.yaml status !== accepted` → halt；`judged` 门，已在 §5.1 登记为合法例外。
  5. `tools/check-model-consistency.mjs`：findings 不参与退出码（exit 1 仅 self-test 失败 / tooling error）；severity 是 `judged` 展示策略，不是门。
- 真实语料基线（评审实测，只读）：`tools/tests/failset-equality.mjs` → `models=107 erpFAIL=64 kmsFAIL=64 baseline=64`；`state-machines/generated/*.fsm.xml` = 103 个，顶层 `state-machines/*.fsm.xml` = 4 个（合计 107）。
- `tools/tests/checker-cli.test.mjs` 断言 fsm-check 的退出码行为（含 `--methods` 下 S FAIL 的场景），收窄后必须显式更新预期并记录理由。
- `tools/tests/failset-equality.mjs` 只对账 FAIL 文本集，不看退出码；收窄保留 FAIL 行，因此对账应不变（执行时实测证明）。
- 工作区：main checkout，HEAD `8ca3fd8`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 在 `tools/knowledge-report.mjs` 增加共享门判定 `gateDecision(report)`：唯一阻塞面是「非空 checks 中 `verdict: FAIL` 且 `approx: exact`」；其余非 PASS 条目进 advisory（可见、不阻塞）；零 checks 不算通过；approx 缺省的非 NA/VAC 条目产出 `missing-approx` 事实。
- `tools/fsm-check.mjs` 接入该判定：退出码由 v1 判定决定，文本输出保留全部 FAIL/WARN/NA/VACUOUS 行；S（measured）与非 exact FAIL 不再阻塞；投影失败有明确失败路径（stderr + exit 2），不裸崩。
- wiki 门禁按类别收窄：WG006/WG007（measured）不再以 error 形态阻塞（可见性保留）；`claims` 缺失裁决与 S6 acceptance 登记为 `judged` 合法例外且行为不变。
- 用真实语料测出收窄前后的 per-model 退出码与 FAIL 集变化，更新受影响的测试预期，并在 §5.1 留下登记。

## Non-Goals

- 不改变任何检查的判定内容（verdict 集合不变；只改“谁能阻塞”）。
- 不删除任何 FAIL/WARN/NA/VACUOUS 文本行或 finding；可见性必须保留。
- 不修改 S6 acceptance 与 claims ruling 的阻塞行为（登记的 judged 门）；EV004 仍 exit 2。
- 不把 WG009（heuristic）升级为门；不改 MC severity 展示策略。
- 不修改无模型参数时的用法守卫（保持 exit 2）；零 checks 的语义由 `gateDecision` 单测覆盖。
- 不实现 WI5 自由度账本、WI6 事实面或 WI8 摄取。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §5/§5.1、`docs/design/fsm-proof-toolchain.md` §8、`docs/design/wiki-generation-design.md`
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖。无外部服务、无 LLM、无数据库。
- nop-app-erp 源仓只读（107 个 fsm 模型 + `tools/state-machine-methods.whitelist`）；不写。
- 无数据迁移；rollback = 还原退出码/severity 分支并恢复测试预期。
- Verification key bindings：
  - `test` → `node --test tools/tests/knowledge-report.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/checker-cli.test.mjs tools/tests/report-schema.test.mjs tools/tests/evaluator.test.mjs tools/tests/extended.test.mjs tools/tests/semantics.test.mjs`
  - `wiki-test` → `pnpm -C tools/wiki-gen test`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 共享门判定 `gateDecision` 与单测

Targets: `tools/knowledge-report.mjs`、`tools/tests/knowledge-report.test.mjs`
Skill: none

- [x] Add：`export function gateDecision(report, { scopeRequired } = {})`：先 `validateKnowledgeReport(report, { scopeRequired })`（缺省谓词不启用）；返回 `{ accepted, blocking[], advisory[], reasons[], missingApprox[] }`。
  - `blocking` = `checks` 中 `verdict === 'FAIL' && approx === 'exact'` 的条目（该通道 `epistemic` 必须是 `proved`，否则抛错）。
  - `advisory` = 其余所有非 `PASS` 条目（非 exact 的 FAIL、`NOT-APPLICABLE`、`VACUOUS-BY-CONSTRUCTION`），稳定排序。
  - `accepted` = `checks.length > 0 && blocking.length === 0`；零 checks 时 `reasons` 含 `zero-checks`；每个 blocking 生成 `blocking-fail:<subject>#<id>` reason。
  - `missingApprox` = 对 `verdict ∈ {PASS, FAIL}` 且 `approx === undefined` 的每条 check，用 `makeFact` 生成的完整 v1 fact：`kind: 'missing-approx'`、`subject: check.subject`、`value: {checkId, verdict}`、`state: 'present'`、`provenance: 'gate:gateDecision'`、`derivedFrom: []`。同一 check 只产出一条（按 id 去重）。
  - `facts`/`signals`/`judgments` 永不进入 `blocking`。
- [x] Add：`export function mergeDerivedFacts(report, facts)`：把派生事实并入 `facts`（按 id 去重）、重新排序并重算 `summary`，返回新报告（不修改入参）。调用方（fsm-check）在序列化前 MUST 合并 `missingApprox`；`gateDecision` 本身不修改报告。
- [x] Decision：门只看 `checks` 通道，不看其它通道的“严重度”。备选是让 judged 条目参与（被否：§5 明令非 proved 不成为门）或让 measured check 参与（同样被否）。`missing-approx` 用 fact 承载而不是 reason 字符串，因为 §5 要求它是事实面可见的产物。
- [x] Proof：单测覆盖：空 checks → `accepted:false` 且 `zero-checks`；`exact FAIL` → blocking；`over`/`under` FAIL → advisory 且 accepted；`NOT-APPLICABLE`/`VACUOUS` → advisory；approx 缺省的 FAIL/PASS → advisory 且各产出一条 `missing-approx` fact，其 id 稳定；NA/VAC 缺 approx 不产出该 fact；只有 facts 的报告 → accepted=false；blocking 与 advisory 不重复；两次调用同结果；非法报告抛错；`mergeDerivedFacts` 幂等（合并两次不重复）且 summary 与重算一致。
- [x] Proof：`node --test tools/tests/knowledge-report.test.mjs` 全绿。

Exit Criteria:

- [x] 判定函数不读工具特定数据，任何 v1 报告可复用。
- [x] 语义与 §5 逐句对应：唯一阻塞面、零输出失败、非 proved 永不阻塞、`missing-approx` 有承载。
- [x] 每条分支有断言；`node --test tools/tests/knowledge-report.test.mjs` exit=0。

## Phase 2 — fsm-check 接入精确门（含收窄前基线）

Targets: `tools/fsm-check.mjs`、`tools/tests/checker-cli.test.mjs`、`tools/tests/fsm-check-report.test.mjs`
Skill: none

- [x] Proof：**在任何 Phase 2 编辑之前**捕获基线（只读 erp）：
  - `mkdir -p _tmp/wi4`
  - `XDEF=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`
  - `find /Volumes/data2/app/nop-app-erp/state-machines -name '*.fsm.xml' | sort > _tmp/wi4/models.txt`（应为 107 行）
  - `while read -r m; do node tools/fsm-check.mjs "$XDEF" "$m" >/dev/null 2>&1; rc=$?; echo "$(basename "$m") $rc"; done < _tmp/wi4/models.txt | sort > _tmp/wi4/exit-before.txt`
  - `awk '$2!=0' _tmp/wi4/exit-before.txt | wc -l`
  - `node tools/tests/failset-equality.mjs > _tmp/wi4/failset-before.txt 2>&1; echo $? >> _tmp/wi4/failset-before.txt`
  - 若编辑已发生，基线无效，必须从 `git show HEAD:tools/fsm-check.mjs` 重取（临时放 `tools/fsm-check-baseline.mjs`，跑完删除）。
- [x] Fix：`tools/fsm-check.mjs` 总是构建 v1 报告（不仅 `--report`），退出码改为 `gateDecision(knowledge).accepted ? 0 : 1`；在 `--report` 序列化前调用 `mergeDerivedFacts(knowledge, decision.missingApprox)`。
- [x] Fix：投影失败路径：`toKnowledgeReport`/`gateDecision` 抛错时先保留已渲染文本，再向 stderr 打印 `[fsm-check] knowledge-report 投影失败: <message>` 并 exit 2（工具错误，不裸崩、不静默跳过）；未登记 reason 的处理方式是改 owner doc §6 登记表，不是 catch 后忽略。
- [x] Fix：文本输出保持全部行（PASS/FAIL/WARN/NA/VACUOUS、`总计失败项`）；追加一行 `门禁阻塞项: <n>`（只统计 proved ∧ exact FAIL），让读者区分可见失败与阻塞失败。`--report` 仍静默写文件。
- [x] Proof：收窄后重跑同一循环到 `_tmp/wi4/exit-after.txt`，记录：退出码为 1 的模型数 before/after、翻转的模型清单、从 v1 报告统计的 `exact FAIL` vs `非 exact FAIL`/`NA`/`VACUOUS` 数量，并逐类解释翻转（S measured、over/under、inferred-final VACUOUS）。
- [x] Proof：`node tools/tests/failset-equality.mjs` 收窄前后都 exit 0（`_tmp/wi4/failset-before.txt` 与重跑对比；FAIL 文本集不变，证明可见性未丢）。
- [x] Fix：更新 `tools/tests/checker-cli.test.mjs` 中受退出码影响的断言（例如 `--methods` 下 S FAIL 不再阻塞），每条写明 before → after 与依据；新增断言：exact FAIL 仍退出 1、approx over FAIL 退出 0、无模型参数仍退出 2、0 字节模型（load-failure exact FAIL）退出 1。
- [x] Proof：`node --test tools/tests/checker-cli.test.mjs tools/tests/fsm-check-report.test.mjs` 全绿。

Exit Criteria:

- [x] 退出码只由 `gateDecision` 决定，不再直接对 `summary.fail` 计数。
- [x] 收窄前后 FAIL 文本集相同（failset-equality 双侧 exit 0 记录）。
- [x] per-model 退出码变化有完整清单与逐类解释，测试预期已同步。
- [x] 装载失败仍阻塞、无模型参数仍 exit 2、投影异常 exit 2（各有测试）。

## Phase 3 — wiki 门禁按类别收窄与 judged 门登记

Targets: `tools/wiki-gen/lib/check.mjs`、`tools/wiki-gen/lib/gate.mjs`、`tools/wiki-gen/tests/check.test.mjs`、`tools/wiki-gen/tests/generate.test.mjs`、`docs/design/knowledge-surface-epistemics.md`
Skill: none

- [x] Add：`tools/wiki-gen/lib/check.mjs` 导出 `CLASS_BY_CODE`（与 §6 一致）：WG000–WG005、WG008 → `proved`；WG006、WG007 → `measured`；WG009 → `heuristic`。同时把 `DENSITY_CODE='WG009'` 从 `gate.mjs` 移到 `check.mjs`；`gate.mjs` 必须重新导出它（`export { DENSITY_CODE } from './check.mjs'`），因为 `generate.test.mjs:239/:250` 直接从 gate.mjs import（钉死常量归属，不再二选一）。
- [x] Fix：WG006（compileKey 漂移）与 WG007（记录页缺失）从 `error` 降为 `warning`（measured 永不阻塞；可见性保留）。WG000–WG005 保持 `error`（proved）。
- [x] Fix：`gate.mjs` 的阻塞面 = `severity === 'error'` 且（`CLASS_BY_CODE[code] === 'proved'` 或 code ∈ `REGISTERED_JUDGED_GATES`）；`REGISTERED_JUDGED_GATES = new Set(['EV004'])`（指向 §5.1 的合法例外登记）。`reworkQueue` 与 `exitCode` 只由该阻塞面驱动；measured/heuristic 仍出现在 findings 与文本输出。
- [x] Fix：`tools/wiki-gen/lib/check.mjs` 的 `exitCodeFor`（`check` verb 的退出码）改用同一阻塞口径：导出 `isBlockingFinding(f)` = `severity === 'error'` 且（`CLASS_BY_CODE[f.code] === 'proved'` 或 `f.code ∈ REGISTERED_JUDGED_GATES`）；`exitCodeFor` 与 `gate.mjs` 都调用它，两个入口不得各有一套规则。
- [x] Decision：`claims`（EV004 缺失裁决，exit 2）与 S6 acceptance halt 维持阻塞并登记为 `judged` 合法例外：它们阻塞的是“缺裁决”，不是 measured 输出；判断者为 claim owner / acceptance agent / human，复审入口分别是 ruling 文件与 acceptance.yaml。备选是收窄 EV004（被否：`wiki-generation-design.md` 明定无 ruling 阻塞 G5，且会失去强制裁决的机制）。
- [x] Fix：§5.1 更新（逐行核对现有行，不假设行存在）：fsm-check 行注明“精确门已收窄（gateDecision）”；wiki gate 行注明 WG006/WG007 非阻塞、EV004 为登记的 judged 例外；claims 与 acceptance 行标为**合法**例外并写判断者；若没有 MC severity 行，新增一行 `MC severity 展示（非门）`，类别 `judged`、注明它只是展示策略（或指向 §6 的对应行）。
- [x] Proof：更新以下受影响断言并逐条记录 before → after（先跑基线取实际值，再改）：
  - `tools/wiki-gen/tests/generate.test.mjs:224`（all findings error）、`:227`（rework queue 含 `compile-key`/`deleted`）、`:239`/`:250`（从 gate.mjs import `DENSITY_CODE`；移动后必须经 re-export 仍可用）、`:256–268`（EV004 仍 exit 2 且 reworkQueue 含 claim key）、`:295–296`（compileKey 漂移时 generate CLI 断言 exit 2 与既有 `wiki-rework.yaml`；WG006 降为 warning 后预期 exit 0 且不写新 rework）。
  - `tools/wiki-gen/tests/check.test.mjs:38`（all findings error）、`:45`（rework queue 长度）。
  - 新增：仅 WG006/WG007 时 exit 0 且 findings 仍在（G4 gate 与 `check` verb 各一）；WG001（proved）仍 exit 2；WG009 永不阻塞；EV004 仍 exit 2。
- [x] Proof：`pnpm -C tools/wiki-gen test` 全绿。

Exit Criteria:

- [x] wiki 两个入口（G4 gate 与 `check` verb）的阻塞面都只剩 proved 类别 + 显式登记的 judged 例外（有测试）。
- [x] measured/heuristic finding 仍可见（文本 + findings 数组）。
- [x] judged 门在 §5.1 有合法例外登记与判断者，行为未改（EV004 仍 exit 2 有测试）。
- [x] `pnpm -C tools/wiki-gen test` exit=0。

## Phase 4 — 文档、全量验证与收尾

Targets: `docs/design/fsm-proof-toolchain.md`、`docs/design/wiki-generation-design.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`docs/design/fsm-proof-toolchain.md` §8 一句指针：fsm-check 的退出码由 `tools/knowledge-report.mjs` 的 `gateDecision` 决定（只阻塞 proved ∧ exact ∧ 非空），FAIL 文本仍全量输出。只链接不重述。
- [x] Add：`docs/design/wiki-generation-design.md` 一句指针：WG finding 的类别登记在 `tools/wiki-gen/lib/check.mjs`，门阻塞面归 `knowledge-surface-epistemics.md` §5。只链接不重述。
- [x] Proof：三个 verify key 的绑定命令实测 exit=0，结果写入 `## Verification`（含 107 模型收窄统计摘要）；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 两个 owner doc 指针落地且无规则复制。
- [x] `test`、`wiki-test`、`doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI4 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI4）。

## Execution

- Executor: wi4-executor

## Draft Review Record

- dispatch review #review-wi4-20261221-1-a1d6f3b9 to wi4-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi4-20261221-1-a1d6f3b9
  - Phase 2 的收窄前基线命令不可执行/不可信：`echo "$(basename "$m") $?"` 中的 `$?` 会被 `basename` 的命令替换覆盖（实测 `false; echo "$(basename /a/b) $?"` 输出 `b 0`），`awk '$2!=0'` 因此恒为 0；`state-machines/generated/*.fsm.xml` 只有 103 个，加上顶层 `state-machines/*.fsm.xml` 的 4 个才是 107 个，只循环 generated 与“107 个模型”矛盾；`_tmp/wi4/` 不存在，重定向会直接失败。修复：`mkdir -p _tmp/wi4`，先 `rc=$?` 再 echo，覆盖两个模型目录（与 `failset-equality.mjs` 的收集范围一致），并在同一“编辑前”步骤记录 `failset-equality` 的 before 输出（否则“收窄前后都 exit 0”在编辑后无法重跑）；把该对账绑定到 verify key 或 `## Verification` 行。
  - Phase 2 的零模型断言与代码不符：无模型参数时 CLI 在 `rest.length < 2` 处 exit 2（`tools/fsm-check.mjs:470-473`），`zeroModels` 分支（`:526-528`）不可达；全部模型装载失败时 v1 报告又含 load-failure checks，exit 1 来自 exact FAIL 而不是“零 checks”。因此“零模型 → 零 checks → 退出 1”的链条不能按计划验证（实测 `--methods <file> <xdef>` exit 2）。修复：要么断言零模型调用 exit 2（owner doc §5 只要求非零），要么显式修改用法守卫并说明语义；zero-checks 语义由 Phase 1 的 `gateDecision` 单测覆盖。
  - Phase 2 的“总是构建 v1 报告”缺失败路径：`toKnowledgeReport` 对未登记 NA/VACUOUS reason 或重复 id 会抛错（`tools/fsm-check.mjs:332` 等），当前只有 `--report` 分支被 try/catch（`:506-513`）。总是构建后遇到这类报告会变成未处理异常；计划需定义 catch 行为（stderr + exit 2）或证明 107 模型全可投影。
  - Phase 3 的测试目标与更新面错误：`tools/wiki-gen/tests/gate.test.mjs` 不存在（gate 断言实际在 `tools/wiki-gen/tests/generate.test.mjs`）；WG006/WG007 降为 warning 会直接破坏 `generate.test.mjs:224`（`every(severity==='error')`）与 `:227`（rework queue 期望 `(wiki)|compile-key`、`pages/beta.md|deleted`），而该文件不在 Targets/Proof 中；WG009 的归属仍写成“可移到 check.mjs 或保留 gate 侧常量”的未决二选一。修复：列出真实测试文件、每条断言的 before→after，并钉死 WG009 常量位置。
  - gate 只由 `proved ∧ error` 驱动与“EV004 不改行为”矛盾：`runGate` 把 `verifyClaims` 的 EV004 finding 并入同一集合（`tools/wiki-gen/lib/gate.mjs:113-118`），`generate.test.mjs:256-268` 断言 gate exit 2 且 reworkQueue 含 claim key；按计划规则 EV004（judged）将不再阻塞，违背计划的“登记为 judged 合法例外，不改行为”、`docs/design/wiki-generation-design.md` 的“without a ruling they block G5”以及 §6/§5.1 的 EV004 登记。修复：把门判定定义为 `proved ∧ error` 或显式登记的 judged 例外（EV004），并加“EV004 仍 exit 2、WG006/7 不阻塞”的测试；否则必须承认收窄 EV004 并同步 owner doc 与测试。
  - `gateDecision` 缺 `missing-approx` 义务：owner doc §5（`knowledge-surface-epistemics.md:303`）与 §4.2（`:136`）要求 approx 缺省的非 exact check 不阻塞**并同时产出 `missing-approx` 事实**；计划的返回契约 `{accepted, blocking, advisory, reasons}` 没有该载体，Phase 1/2 也未提，但 Exit Criteria 声称“与 §5 逐句对应”。修复：在 `gateDecision` 返回 `missingApprox[]`（或 reason）并由 fsm-check 投影为 fact，补“approx 缺省的 FAIL → advisory + missing-approx”单测。
  - §5.1 的 owner-doc 编辑文本本身有两处错误：`claims 与 acceptance 行标非法例外` 应为“合法例外”（§5.1 的规则是 judged 门只有登记为**合法**例外才成立）；§5.1 没有 “MC severity” 行，计划要求“MC severity 行标‘非门（展示策略）’”无处落地。修复：改字，并把 MC severity 作为新行或指向 §6 的 `wiki-gen severity 政策` / `MC severity 等级` 行。

- dispatch review #review-wi4-20261221-2-e3b9c6a2 to wi4-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi4-20261221-2-e3b9c6a2
  - Phase 3 的受影响测试清单仍不完整（`generate.test.mjs` 已列为 Target，但 before→after 只列 `:224`、`:227`、`:256–268`）：把 WG006/WG007 降为 warning 后，`generate.test.mjs:295-296`（compileKey 漂移的 generate CLI 断言 exit 2 且 `workitems/wiki-rework.yaml` 存在）会变为 exit 0 且 rework 文件被清除；`generate.test.mjs:239/:250` 从 `gate.mjs` 导入 `DENSITY_CODE`，常量移到 `check.mjs` 后若不 re-export 即变 undefined；`check.test.mjs:38`（`every(severity==='error')`）与 `:45`（reworkQueue 长度 = EXPECTED.length）同样会失败，但 Proof 未记录。修复：逐条列出这些断言的 before→after，并决定 `DENSITY_CODE` 是 re-export 还是改测试 import。
  - `check.mjs` 自身的门禁出口仍未收窄：`exitCodeFor(findings)` 仍只看 `severity === 'error'`（`tools/wiki-gen/lib/check.mjs:65-67`，`check` verb 用它设置进程码），计划只改了 `gate.mjs` 的 exitCode/reworkQueue。这样“wiki 门禁阻塞面只剩 proved + 登记例外”的 Exit Criteria 只对 G4 gate 成立，对 `check` verb 只是当前 severity 恰好合规。修复：让 `exitCodeFor` 也用 `CLASS_BY_CODE`（proved 或登记例外）并加一条 measured-error 不阻塞的测试，或在 Non-Goals 明确 `check` verb 不属于本次门禁收窄并给出理由。

- dispatch review #review-wi4-20261221-3-f8d2b4a7 to wi4-reviewer
- 2026-12-21：iteration 3，共识 pass #review-wi4-20261221-3-f8d2b4a7
  - 复审结论：iteration 1 的 7 项与 iteration 2 的 2 项阻塞均已核实修复。基线循环现为 `mkdir -p _tmp/wi4` + `find state-machines -name '*.fsm.xml'`（实测 107 = generated 103 + 顶层 4）+ 先 `rc=$?` 再 echo，并在同一步捕获 failset-equality 的 before 输出与退出码；无模型参数的用法守卫保持 exit 2（实测 exit 2），zero-checks 只在 `gateDecision` 单测覆盖；总是构建 v1 投影有 catch → stderr + exit 2 的明确失败路径；Phase 3 列出真实测试面（`generate.test.mjs:224/:227/:239/:250/:256–268/:295–296`、`check.test.mjs:38/:45`）且逐条 before→after，`DENSITY_CODE` 由 gate 重新导出；`REGISTERED_JUDGED_GATES` 让 EV004 保持 exit 2 而 WG006/7 不再阻塞；`missingApprox[]` 为完整 v1 facts 并由 `mergeDerivedFacts` 合并后重算 summary；§5.1 使用“合法例外”并补充 MC severity 行；`isBlockingFinding` 统一 G4 gate 与 `check` verb 的阻塞口径。
  - 只读实测证据：`tools/tests/failset-equality.mjs` → `models=107 erpFAIL=64 kmsFAIL=64 baseline=64` 且 OK；`pnpm -C tools/wiki-gen test` 基线 155 pass / 0 fail；三个 doc-hygiene 命令均 exit 0。
  - 非阻塞提醒（执行时处理，不影响本计划激活）：(a) 把 `REGISTERED_JUDGED_GATES` 定义在 `check.mjs` 或中性模块，避免 gate↔check 循环 import 的 TDZ 风险；(b) 为未登记 code 的 error finding 规定 fail-closed 行为（抛错或默认阻塞），否则该谓词会让未来新 code 静默停止阻塞；(c) WG006/7 降为 warning 后，类别规则本身应用合成的 error-severity measured finding 直接测 `isBlockingFinding`，而不只测降级后的 severity。

## Verification

- pass test wi4-executor-20261221-1 exit=0 payload=756c58cd2d683641bbd5b4478a39196eb3497e7085c2ec66573dab2adc7dac53
- pass wiki-test wi4-executor-20261221-2 exit=0 payload=756c58cd2d683641bbd5b4478a39196eb3497e7085c2ec66573dab2adc7dac53
- pass doc-hygiene wi4-executor-20261221-3 exit=0 payload=756c58cd2d683641bbd5b4478a39196eb3497e7085c2ec66573dab2adc7dac53
- evidence erp-107-exit-codes: `_tmp/wi4/models.txt`=107（generated 103 + 顶层 4）；退出码 1 的模型数 before=62 after=62，翻转清单为空。收窄后 v1 报告（107 个全部投影成功，0 个 exit 2）统计：exact FAIL=64、非 exact FAIL=0、PASS=784（exact 781 / over 3）、NOT-APPLICABLE check=0（111 条 unprovable 分型进 facts）、VACUOUS=4（under，inferred-final）；62 个模型含 exact FAIL、0 个只有非 exact FAIL、45 个无 FAIL。逐类解释：语料无非 exact FAIL，S fact FAIL=0（S 的 measured 输出在默认与 `--methods` 两种调用下均未失败），VACUOUS 本就不计入 FAIL，因此无可翻转项；每个有 FAIL 的模型都同时含 exact proved FAIL。`--methods` 模式用 `git show HEAD:tools/fsm-check.mjs` 基线复测：before=62 after=62，同样无翻转。
- evidence failset-equality: before 与 after 均 exit=0，输出 `models=107 erpFAIL=64 kmsFAIL=64 baseline=64` + “两侧 FAIL 集一致” + “命中基线 64 条” + OK；两文件除日期性行外 diff 为空，FAIL 文本集未变（可见性未丢失）。
- evidence wiki-test: 基线 155 pass / 0 fail → 现在 159 pass / 0 fail（新增 3 条 check 门单测 + 1 条 gate measured-only 测试）。受影响断言 before → after：`generate.test.mjs:224` all-error → `WG006:warning, WG001:error, WG007:warning`；`:227` 队列 `(wiki)|compile-key, pages/alpha.md|link, pages/beta.md|deleted` → `pages/alpha.md|link`；`:295-296` generate exit 2 + 写 rework → exit 0 + 不写 rework。`generate.test.mjs:239/:250`（DENSITY_CODE 经 gate re-export）、`:256-268`（EV004 仍 exit 2）、`check.test.mjs:45` 与 `cli-evidence.test.mjs:90`（`check` verb 的 rework queue 仍为全部 finding 快照，未收窄）保持原值。
- evidence doc-hygiene: references 84 active docs exit=0；timeliness 72 docs exit=0；garbled 扫描 199 文件、5 候选 / 4 likely，诊断模式（不宣称编码干净）。
- evidence test-key: 128 tests / 126 pass / 0 fail / 2 skipped（2 skipped 为已登记 open 偏差，skip 承载；runner 仍打印其断言诊断，不计新失败）。
- evidence projection-failure: 同一模型重复传入 → 重复 `(subject, id)` → stderr `[fsm-check] knowledge-report 投影失败: ...`、exit 2，且 stdout 保留已渲染文本与 `总计失败项`（`tools/tests/checker-cli.test.mjs` 覆盖）。
- payload 756c58cd2d683641bbd5b4478a39196eb3497e7085c2ec66573dab2adc7dac53 base=8ca3fd846d47ae48680c5067b3bdf1f0a01c942e paths=["docs/design/fsm-proof-toolchain.md","docs/design/knowledge-surface-epistemics.md","docs/design/wiki-generation-design.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1440-wi4-exact-gate-narrowing-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/fsm-check.mjs","tools/knowledge-report.mjs","tools/tests/checker-cli.test.mjs","tools/tests/knowledge-report.test.mjs","tools/wiki-gen/lib/check.mjs","tools/wiki-gen/lib/gate.mjs","tools/wiki-gen/tests/check.test.mjs","tools/wiki-gen/tests/generate.test.mjs"]

## Closure

- dispatch audit #audit-wi4-20261221-1-a9e3d5c7 to wi4-auditor
- accepted #audit-wi4-20261221-1-a9e3d5c7: 精确门收窄已独立复测通过：gateDecision 只阻塞非空 checks 中 proved ∧ exact FAIL，fsm-check 与 wiki 两入口按登记类别收窄，107 模型基线与三 verify key 全部一致 payload=756c58cd2d683641bbd5b4478a39196eb3497e7085c2ec66573dab2adc7dac53 ownership=whole-files
  - 三个 verify 绑定独立重跑均 exit 0：test 128 tests/126 pass/0 fail/2 skipped；wiki-test 159 pass；doc-hygiene references 84 docs、timeliness 72 docs、garbled 199 文件 5 候选/4 likely（诊断，不宣称编码干净）
  - 用 `git show HEAD:tools/fsm-check.mjs` 与当前代码各自重跑 107 模型退出码循环：before=62 after=62，翻转集为空，并与 `_tmp/wi4/exit-before/after.txt` 逐行一致；重新生成的 107 份 v1 报告与执行者产物字节一致（exact FAIL=64、非 exact FAIL=0、PASS=784、NA check=0、VACUOUS=4、unprovable facts=111、62 个模型含 exact FAIL、45 个无 FAIL）
  - `node tools/tests/failset-equality.mjs` 重跑 exit 0：models=107 erpFAIL=64 kmsFAIL=64 baseline=64，两侧一致且命中基线
  - gateDecision/mergeDerivedFacts 以独立脚本复测：零 checks 不通过、exact FAIL 阻塞、over/under FAIL 与 NA/VACUOUS 仅 advisory、facts/signals/judgments 永不阻塞、缺省 approx 的 PASS/FAIL 产出稳定 missing-approx 且合并幂等、blocking 与 advisory 不重复
  - wiki 面独立复测：CLASS_BY_CODE 与 §6 一致（WG000–5/8 proved、WG006/7 measured、WG009 heuristic）；EV004 属登记 judged 例外仍 exit 2；WG006/7 为 warning 且可见；未登记 error code fail-closed；G4 gate 与 check verb 共用 isBlockingFinding；DENSITY_CODE 经 gate.mjs re-export 可用
  - 快照重跑收敛到同一 payload；roadmap 仅 M1-WI4 复选框变化；golden fixture 与 http.ts 无改动，未运行 KQS_GOLDEN_UPDATE；无关在途文件（早于本计划）未被触碰

## Deferred But Adjudicated
