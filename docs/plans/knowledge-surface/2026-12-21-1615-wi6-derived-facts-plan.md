---
status: active
mission: knowledge-surface
work-item: M2-WI6
verify: [test, doc-hygiene]
---

# 2026-12-21-1615-wi6-derived-facts-plan M2-WI6 派生事实提取器：覆盖率、引用闭包、普查计数、unprovable 原因、witness 汇总

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M2-WI6（deps: WI3）
> Related: `docs/design/knowledge-surface-epistemics.md` §2.2（measured 输出契约）与 §4（信封）、`docs/design/fsm-proof-toolchain.md` §7（普查）、`tools/check-doc-references.mjs`（引用闭包来源）

## Current Baseline

- 规范（WI1，owner doc §2.2）：`measured` 类规则是「永远计算、永远输出（含零与缺失）、永不阻塞」；普查、覆盖率、清单、引用闭包、`unprovable` 原因、witness 汇总都是这一类的例子。§4 信封已有 `facts` 通道与封闭键条目契约。
- 信封内核（WI3/WI4/WI5）已提供 `makeFact`、内容身份、排序、`validateKnowledgeReport`、`gateDecision`；`fsm-check` 已产出带 facts 的 v1 报告。但**没有**任何把「覆盖率 / 引用闭包 / 普查计数 / unprovable 原因 / witness 汇总」聚合成可查询事实的提取器。
- 现成可复用的真实 API（只读）：
  - `tools/check-doc-references.mjs` 已导出 `checkReferences(root, options)` → `{ files, failures, classified }`（`classifyReference` 也已导出）；CLI 输出 `[check-doc-references] <n> active docs; classifications {...}`。
  - `tools/fsm-lib/census.mjs` 导出 `buildCensus`/`validateCensus`/`totalCount`（schema `nop-census-v1`，产物 `_tmp/census/census.json` 为 gitignored）；CLI `tools/census.mjs --erp-dir ... --entropy-dir ... --out ...`。
  - `knowledge-report-v1` 报告里的 `checks`（verdict/witness）与 `facts`（`state: unprovable` + reason）是覆盖率/unprovable/witness 三个聚合的直接输入。
- 工作区：main checkout，HEAD `2cd2a6e`；存在他人在途未跟踪文件，不属于本计划。

## Goals

- 新增共享模块 `tools/derived-facts.mjs`：把五类派生知识聚合为 **`knowledge-report-v1` 的 `facts[]` 条目**（不是 finding、不是散文），每条带 subject、value、provenance、state、derivedFrom，身份由 `makeFact` 内容派生。
- 五个提取器：报告覆盖率、`unprovable` 原因直方图、witness 汇总（来自 v1 报告）；普查计数（来自 census 产物）；引用闭包（来自 `checkReferences` 的真实结果）。
- 新增 CLI `tools/fact-extract.mjs`：读入任意组合的输入，输出一个只有 facts 的合法 v1 报告（stdout 或 `--out`），确定性可重跑。
- 用真实语料留证：erp 模型 → fsm-check 报告 → 提取；真实 census 运行；真实 docs 引用闭包。

## Non-Goals

- 不改任何现有工具的输出、退出码或判定；不把提取器接进门禁（facts 永不阻塞）。
- 不做跨产物关联面（WI7）、不做 KMS 摄取（WI8）。
- 不新增检查器、不改 `check-doc-references.mjs`/`census.mjs` 的 CLI 行为（只 import 其导出）。
- 不为新 fact kind 建自由度账本（WI5 只覆盖 fsm-check；各自接入时再做）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §2.2/§4（measured 输出与信封）、`docs/design/fsm-proof-toolchain.md` §7（普查口径）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖（仅内置模块）。无外部服务、无 LLM。
- nop-app-erp / nop-entropy 源仓只读（普查与模型观测）；不写。
- 无数据迁移；rollback = 删除新模块/CLI/测试。
- Verification key bindings：
  - `test` → `node --test tools/tests/derived-facts.test.mjs tools/tests/knowledge-report.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 内核与报告派生事实（覆盖率 / unprovable 原因 / witness 汇总）

Targets: `tools/derived-facts.mjs`、`tools/tests/derived-facts.test.mjs`
Skill: none

- [x] Add：`tools/derived-facts.mjs` 导出 `FACT_KINDS`（本计划登记的全部 kind）与 `extractFromKnowledgeReport(report)`，对每个 `subject` 聚合：
  - `coverage`：`value: {checks, applicable, pass, fail, notApplicable, vacuous}`（由该 subject 的 checks 计数；`applicable = pass + fail` 必须与 `summary` 口径一致）。
  - `unprovable-reasons`：`value: {total, bySource: {facts: n, checks: n}, byReason: {<reason>: n}}`。来源是 §2 的两种形态：该 subject 的 facts 中 `state: unprovable` 的 `reason`，以及该 subject 的 checks 中 verdict 为 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 的 `reason`（同一 reason 合并计数）；无则 `total: 0, bySource: {facts: 0, checks: 0}, byReason: {}`。
  - `witness-summary`：`value: {total, byCheck: {<checkId>: n}}`（来自该 subject 的 checks 中带 `witness` 的条目；无则空）。
  - 每条 fact：`subject: <模型/对象>`、`provenance: derived-facts:<domain>`、`state: present`、`unit` 不设。`derivedFrom` 的元素规则：被聚合的 fact/signal/judgment 用其 `id`，check 用 `check:<subject>#<id>`（check 没有内容 id）；集合型去重升序。
  - 聚合 subject 集 = 报告 `checks` 与 `facts` 中出现过的全部 `subject` 的并集；只有 facts 的 subject 也输出 coverage（计数为 0），不省略。
- [x] Add：`extractFacts(sources)`：接受 `{ report?, census?, references? }` 任意组合，合并各提取器结果；同 `id` 去重时若 `canonicalJson` 不同即抛身份碰撞（不静默取一）；按 §4.3 排序返回数组；不接受未知 source 键（抛错）。
- [x] Add：`factsReport(facts, { domain = 'derived-facts' })`：用 `buildKnowledgeReport` 产出 `{checks: [], facts, signals: [], judgments: []}` 的合法 v1 报告。
- [x] Decision：这些事实按 `subject` 聚合而不是全报告一条，因为 measured 事实的消费者要按对象查询（owner doc §2.2「清单/覆盖率」的用途）；聚合值全部可重算，零与缺失都显式输出（`total: 0`、空对象），不省略条目。
- [x] Proof：单测：两 subject 报告（一个含 witness/FAIL，一个全 PASS）→ 每 subject 三条 fact，计数逐项正确；`unprovable` 原因直方图（多原因 + 无原因 + 仅有 NA/VACUOUS check reason 时 `bySource.checks` 计数）；`extractFacts` 同 id 不同内容 → 抛身份碰撞；witness 按 checkId 计数；空报告 → `facts: []` 且 `factsReport` 仍合法；`extractFacts` 合并去重、未知 source 键抛错；两次调用同 id 同序。
- [x] Proof：`node --test tools/tests/derived-facts.test.mjs` 全绿。

Exit Criteria:

- [x] 三类 fact 的 kind/subject/value/provenance/state/derivedFrom 全部固定且可重算。
- [x] 零与缺失显式输出，不省略。
- [x] 确定性（同输入两次同字节）有断言。
- [x] `node --test tools/tests/derived-facts.test.mjs` exit=0。

## Phase 2 — 普查计数与引用闭包

Targets: `tools/derived-facts.mjs`、`tools/tests/derived-facts.test.mjs`
Skill: none

- [x] Add：`extractFromCensus(census)`（输入为 `tools/fsm-lib/census.mjs` 的 `nop-census-v1` 产物对象）：
  - `census-count`：每个 `artifacts[]` 条目 `subject: <repo>:<kind>`、`value: {kind, repo, count, deltaLayers, dualCount}`（缺失字段按产物原样，不补造）。
  - `census-hypothesis`：每个 `hypotheses[]` 条目 `subject: <id>`、`value: {verified, statement, evidence}`、`state: verified ? 'present' : 'unprovable'`、`reason: 'hypothesis-unverified'`（仅 unprovable 时，与 owner doc §6 的 H6 登记一致）；仍输出，永不阻塞。`provenance: derived-facts:census`、`derivedFrom: []`（census 产物无条目身份）。
  - `census-business`：`subject: 'business-census'`、`value: businessCensus`（常量原文）；`census.businessCensus` 缺失时输出 `value: null, state: absent`（缺失也是数据，不省略条目）；`provenance: derived-facts:census`、`derivedFrom: []`。
  - `census-count` 与 `census-hypothesis` 同样带 `provenance: derived-facts:census`；`census-count` 的 `derivedFrom: []`。
- [x] Add：`extractFromReferences(result)`（输入为 `checkReferences` 的返回值）：
  - `reference-closure`：`subject: 'docs'`、`value: {activeDocs: result.files, classified: result.classified, unresolved: result.failures.length}`、`provenance: derived-facts:references`、`derivedFrom: []`、`state: present`。
  - `reference-failure`：每条 failure 一条 fact，`subject` 取 failure 文本中 `:` 前的文件路径（无则 `'unknown'`）、`value: <failure 原文>`、`state: present`、`provenance: derived-facts:references`、`derivedFrom: []`。
- [x] Decision：提取器只消费 `checkReferences` 的导出结果，不复制其扫描逻辑（避免第二份引用口径）；普查同理只消费 `census` 产物。备选是各自重扫（被否：会与 owner 工具漂移）。
- [x] Proof：单测：小型 census fixture（2 artifacts + 1 verified + 1 unverified hypothesis + 缺失 businessCensus）→ 逐条 fact 与计数（unverified 为 `state: unprovable` + reason，business 为 `absent`）；空 artifacts → 空数组但 business-census 仍输出；references fixture（`files: 3, classified: {...}, failures: ['a.md:1 [link] x']`）→ closure fact 计数 + failure fact 的 subject 解析；`extractFacts({census, references})` 合并。
- [x] Proof：`node --test tools/tests/derived-facts.test.mjs` 全绿。

Exit Criteria:

- [x] 两个提取器只 import owner 工具的导出，不复制口径。
- [x] census 缺字段不补造；references failure 原文保留。
- [x] `node --test tools/tests/derived-facts.test.mjs` exit=0。

## Phase 3 — CLI、真实语料留证、文档与收尾

Targets: `tools/fact-extract.mjs`、`docs/context/codebase-map.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`tools/fact-extract.mjs` CLI：`node tools/fact-extract.mjs [--report <v1.json>] [--census <census.json>] [--references] [--out <path>]`；至少一个输入，否则用法 exit 2；输入不可读/JSON 非法 exit 2；`--report` 输入必须是合法 v1 报告（经 `validateKnowledgeReport`，在 try/catch 内）否则 `[fact-extract] 输入不是 knowledge-report-v1: <message>` + exit 2（不得裸抛 TypeError）；成功时输出合法 v1 报告（`--out` 写文件，否则 stdout），退出 0。`--census` 输入先经 `tools/fsm-lib/census.mjs` 的 `validateCensus`，非法则 `[fact-extract] census 非法: <message>` + exit 2；`--references` 调 `checkReferences(repoRoot)`（只读），`repoRoot = fileURLToPath(new URL('..', import.meta.url))`（仓库根由模块位置决定，不依赖 cwd）。
- [x] Proof：真实留证（命令与结果写入 `## Verification`）：
  - `mkdir -p _tmp/wi6`；erp 只读：`node tools/fsm-check.mjs --report _tmp/wi6/fsm.json /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef /Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（exit 1 属预期）。
  - `node tools/fact-extract.mjs --report _tmp/wi6/fsm.json --out _tmp/wi6/report-facts.json`。
  - `node tools/census.mjs --erp-dir /Volumes/data2/app/nop-app-erp --entropy-dir /Volumes/data2/app/nop-entropy --out _tmp/wi6/census.json`（只读源仓；产物含 `generatedAt`，不参与字节比较）→ `node tools/fact-extract.mjs --census _tmp/wi6/census.json --out _tmp/wi6/census-facts.json`。
  - `node tools/fact-extract.mjs --references --out _tmp/wi6/ref-facts.json`。
  - 合并输出：`node tools/fact-extract.mjs --report _tmp/wi6/fsm.json --census _tmp/wi6/census.json --references --out _tmp/wi6/all-facts.json`。
  - 校验命令（在全部文件生成之后执行）：`for f in _tmp/wi6/report-facts.json _tmp/wi6/census-facts.json _tmp/wi6/ref-facts.json _tmp/wi6/all-facts.json; do node -e "import('./tools/knowledge-report.mjs').then((m)=>{const r=JSON.parse(require('fs').readFileSync(process.argv[1],'utf8'));m.validateKnowledgeReport(r);console.log('valid',process.argv[1])})" "$f"; done`
  - 确定性只比较 fact 输出（不含 raw census 的 `generatedAt`），逐条命令：`node tools/fact-extract.mjs --report _tmp/wi6/fsm.json --out _tmp/wi6/report-facts.2.json && node tools/fact-extract.mjs --census _tmp/wi6/census.json --out _tmp/wi6/census-facts.2.json && node tools/fact-extract.mjs --references --out _tmp/wi6/ref-facts.2.json && cmp _tmp/wi6/report-facts.json _tmp/wi6/report-facts.2.json && cmp _tmp/wi6/census-facts.json _tmp/wi6/census-facts.2.json && cmp _tmp/wi6/ref-facts.json _tmp/wi6/ref-facts.2.json`。
  - 非法输入命令：`node tools/fact-extract.mjs --report analyzed/erp-orm/check-reports/state-machine-proofs.json`（legacy 非 v1）→ exit 2 且 stderr 含固定前缀；`node tools/fact-extract.mjs`（无输入）→ exit 2。
- [x] Add：`docs/context/codebase-map.md` 增一行共享模块 `tools/derived-facts.mjs`（事实提取器；CLI `tools/fact-extract.mjs`）。
- [x] Proof：`test` 与 `doc-hygiene` 两个 key 的绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] CLI 三种输入与合并输入都能产出合法 v1 报告，未知/缺失输入有明确退出码。
- [x] 真实留证包含 fsm 报告、census、references 三源与双跑字节一致。
- [x] codebase-map 行落地；`test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI6 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI6）。

## Execution

- Executor: wi6-executor

## Draft Review Record

- dispatch review #review-wi6-20261221-1-d9b3e7a5 to wi6-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi6-20261221-1-d9b3e7a5
  - `census-hypothesis` 与 owner doc §6 登记冲突：§6 把 census hypotheses 登记为 `measured` 且 H6 为 `state: unprovable`，输出形态含 `evidence`；Phase 2 却固定 `state: present`、`value: {verified, statement}`。请对 `verified: false` 的假设输出 `state: unprovable` 并填 `reason`（可用 `evidence`），`value` 保留 `evidence`；若坚持 `present`，须同步修订 owner doc §6 并说明依据。补 H6 单测。
  - `unprovable-reasons` 漏掉 §2 的另一种 unprovable：check 的 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` + `reason`。107 份真实 fsm-check 报告（`_tmp/wi4/reports/`）实测 111 条 unprovable fact + 4 条 `VACUOUS-BY-CONSTRUCTION`（reason `inferred-final`），当前只统计前者。请把 check 来源并入直方图（分来源键或分 kind），并补 NA 与 VACUOUS 的单测。
  - 事实条目契约未钉死：Phase 1 的 `derivedFrom: [<被聚合条目的 id 或 check 语义键>]` 二选一未定；Phase 2 五种 kind 完全没写 `provenance` 与 `derivedFrom`（§4.2 均为必填，且 `derivedFrom` 参与内容身份）。另外“对每个 subject 聚合”未定义 subject 集（checks ∪ facts？），`businessCensus` 是 `nop-census-v1` 的可选键、缺失时如何输出（`state: absent` + `value: null`？）未写，`extractFacts` 的“按 id 去重”也未处理同一 id 不同 `reason` 的非法碰撞（§4.3）。请逐 kind 钉死 `provenance` 与 `derivedFrom`、定义 subject 集、处理 businessCensus 缺失，并让去重遇冲突报错。
  - CLI 输入契约不完整：`--report` 只规定“JSON 非法 exit 2”，没有规定合法 JSON 但不是 v1 报告（例如 legacy check-report）时的行为；当前会因 `report.facts` 缺失抛 TypeError 并以未捕获异常退出。请在读入后调用 `validateKnowledgeReport`（或等价结构校验）并 exit 2 + 明确消息；`--census` 输入是否经 `validateCensus` 校验也应写明。
  - 证明步骤不可直接执行：Phase 3 的“校验 `validateKnowledgeReport`”和“三个产物各跑两次 `cmp` 字节相等”只有散文，没有命令，且“三个产物”指 fsm/census/references 的 fact 输出还是原始输入不明确。原始 `census.json` 含 `generatedAt`（`tools/census.mjs` 用 `new Date().toISOString()`），两次运行不可能字节相等，只有 fact 输出可比。请写出确切的校验命令与逐文件 `cmp` 命令，明确只比较三个 fact 产物，并把合并输出的 fact 数记录方式写成可执行步骤。
- dispatch review #review-wi6-20261221-2-3e8b6f14 to wi6-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi6-20261221-2-3e8b6f14
  - CLI 与 fact 契约仍不完整：`census-business` 没有写 `provenance`/`derivedFrom`（行 86 只补了 `census-count`/`census-hypothesis`，而 §4.2 对每条 fact 都必填）；`--census` 输入仍未写是否经 `validateCensus`；`--references` 的 `repoRoot` 也未定义解析基准（cwd / 模块根 / `import.meta.url`）。请逐项钉死：`census-business` 的 `provenance: derived-facts:census`、`derivedFrom: []`，`--census` 读入后 `validateCensus`（try/catch → 固定消息 + exit 2），以及 `repoRoot` 的确定方式。
  - Phase 3 校验命令按列出顺序不可执行：行 111 的循环包含 `_tmp/wi6/all-facts.json`，但该文件到行 112 的合并命令才创建；干净目录下会 ENOENT。行 112 的“各重跑一次到 `*.2.json` 并 `cmp`”仍没有确切命令。请把循环拆成“先校验三个 fact 文件 → 合并 → 再校验 all-facts”，并写出三条重跑命令与逐文件 `cmp` 命令。
  - 新分支没有单测证明：Proof 行没有显式覆盖 (a) `verified: false` → `state: unprovable` + `reason: hypothesis-unverified`，(b) `bySource.checks`（NA/VACUOUS check 的 reason），(c) `extractFacts` 同 id 不同内容抛错，(d) CLI 非 v1 报告 exit 2。请把这些用例写进 Proof（CLI 的 exit 2 至少给出可执行的真实命令或 child_process 测试）。
- dispatch review #review-wi6-20261221-3-7a2d5b93 to wi6-reviewer
- 2026-12-21：iteration 3，共识 pass #review-wi6-20261221-3-7a2d5b93
  - 契约：`census-business` 已带 `provenance: derived-facts:census` 与 `derivedFrom: []`；`--census` 经 `validateCensus`（固定诊断 + exit 2）；`--references` 的 `repoRoot` 由 `import.meta.url` 决定，不依赖 cwd。
  - 证明：合并命令先于校验循环执行；确定性只比较三个 fact 输出（`*.2.json` + 三条 `cmp`），raw census 的 `generatedAt` 明确排除；legacy 非 v1 报告与无输入两条非法输入命令已钉死。
  - 测试：NA/VACUOUS 来源的 `bySource.checks`、同 id 不同内容碰撞、unverified hypothesis → `state: unprovable` + reason、businessCensus 缺失 → `absent`、CLI 非 v1 exit 2 均有 Proof 覆盖。
  - 残余风险（不阻塞）：校验 `for` 循环的退出码不聚合，非最后一项失败可能被最后一项的 0 掩盖（失败输出仍可见）；`provenance: derived-facts:<domain>` 的 `<domain>` 取源报告域还是输出域未明；`verified: false → unprovable` 对“被机械证伪”的假设（如未来 H3 delta 非空）过宽。

## Verification

- pass test wi6-executor-20261221-1 exit=0 payload=02e630ea74201d4c7909368b182e3d47b7384ea3ba5ad3df2142ba7deaf7ba25
- pass doc-hygiene wi6-executor-20261221-2 exit=0 payload=02e630ea74201d4c7909368b182e3d47b7384ea3ba5ad3df2142ba7deaf7ba25
- evidence real-run fsm-check `--report _tmp/wi6/fsm.json` exit=1（预期）：ErpAstMaintenanceStateMachine P3 FAIL（leaking: [POSTED]）、P5 NOT-APPLICABLE(no-shadow-candidates)、S NOT-APPLICABLE(no-expressions)；门禁阻塞项 1。
- evidence real-run `node tools/fact-extract.mjs --report _tmp/wi6/fsm.json --out _tmp/wi6/report-facts.json` exit=0 → facts=3：coverage {checks:8, pass:7, fail:1}、unprovable-reasons {total:1, bySource:{facts:1, checks:0}}、witness-summary {total:0}。
- evidence real-run `node tools/census.mjs --erp-dir /Volumes/data2/app/nop-app-erp --entropy-dir /Volumes/data2/app/nop-entropy --out _tmp/wi6/census.json` exit=0 → artifacts=9、hypotheses=6/7 verified；`--census` 提取 exit=0 → facts=17（9 census-count + 7 census-hypothesis + 1 census-business）。
- evidence real-run `node tools/fact-extract.mjs --references --out _tmp/wi6/ref-facts.json` exit=0 → facts=1（reference-closure activeDocs=84、unresolved=0）。
- evidence real-run 合并 `--report + --census + --references --out _tmp/wi6/all-facts.json` exit=0 → facts=21。
- evidence real-run 四文件 `validateKnowledgeReport`：valid ×4（循环 exit=0）。
- evidence real-run 确定性：report/census/references 三产物重跑至 `*.2.json` 后逐文件 `cmp` 相等（exit=0）；原始 census 的 generatedAt 不参与比较。
- evidence real-run 非法输入：legacy `--report analyzed/erp-orm/check-reports/state-machine-proofs.json` exit=2 且 stderr 以 `[fact-extract] 输入不是 knowledge-report-v1: ` 开头；无输入 exit=2（用法）。
- payload 02e630ea74201d4c7909368b182e3d47b7384ea3ba5ad3df2142ba7deaf7ba25 base=2cd2a6e43bd48a2e27f2cb7c662699d3cb6ebee0 paths=["docs/context/codebase-map.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1615-wi6-derived-facts-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/derived-facts.mjs","tools/fact-extract.mjs","tools/tests/derived-facts.test.mjs"]

## Closure

- dispatch audit #audit-wi6-20261221-1-f3c8a1d6 to wi6-auditor
- accepted #audit-wi6-20261221-1-f3c8a1d6: 独立闭环审计通过：7 个声明路径、payload 复算一致、真实语料重测与提取器实质逐项吻合 payload=02e630ea74201d4c7909368b182e3d47b7384ea3ba5ad3df2142ba7deaf7ba25 ownership=whole-files
  - Payload：`commit-plan --snapshot` 复算得 02e630ea… 与记录一致，base=2cd2a6e，paths 恰为声明的 7 个路径；`git diff 2cd2a6e -- tools/check-doc-references.mjs tools/census.mjs tools/fsm-lib/census.mjs` 为空（owner 工具未动）。
  - Verify 重跑：`node --test tools/tests/derived-facts.test.mjs tools/tests/knowledge-report.test.mjs` → 62 pass / 0 fail，exit=0；doc-hygiene 三命令均 exit=0（references 84 docs；timeliness 72 docs；garbled 5 候选 / 4 likely，启发式诊断不代表编码干净）。
  - 真实语料：fsm-check 重跑 exit=1（预期：P3 FAIL leaking [POSTED]、P5/S NOT-APPLICABLE、1 门禁阻塞），fsm.json 与执行者产物逐字节相同；census 重跑 9 artifacts、hypotheses 6/7 verified；`--references` 重跑 84 active docs、unresolved=0。
  - 提取器实质：对 107 份真实 v1 报告独立重算 coverage / unprovable-reasons / witness-summary，逐 subject 全部一致（0 mismatch）；111 条 unprovable fact 与 4 条 NA/VACUOUS check 均入直方图且 bySource/byReason 正确；全部 fact 用 canonicalJson(身份字段) 重算 id 一致。
  - 边界行为：同 id 不同 reason 抛身份碰撞；缺 businessCensus → `state: absent, value: null`；census H6（unverified）→ `state: unprovable` + `hypothesis-unverified` 且保留 evidence；引用闭包计数与 checkReferences 返回值完全一致，failure fact subject 解析（含无 ':' → unknown）经合成用例验证。
  - CLI：legacy check-report → exit=2 且 stderr 以 `[fact-extract] 输入不是 knowledge-report-v1: ` 开头（无 TypeError）；无输入 → exit=2；三源合并 → 21 facts 且 validateKnowledgeReport 通过；在 /tmp 下运行 `--references` 输出与仓库内逐字节相同（repo root 由 import.meta.url 决定）。
  - 确定性：report / census / references 三产物各自重跑后 `cmp` 全部相等；raw census 的 generatedAt 未参与比较。
  - 文档与所有权：roadmap 仅 M2-WI6 一行由 [ ] 变 [x]；codebase-map 增一行；日志为决策级条目且保留并发条目；无关在途文件（runtime 工具、runtime-corpus、analysis/architecture 文档等）的 mtime 不在执行窗口且不在 payload 中。
  - `node tools/plan-status.mjs --check <plan>`：receipt integrity PASS，exit=0。
  - P3 观察（非阻塞、无 carrier）：H5 的 census evidence 内嵌扫描时刻，跨 census 重跑会改变该 fact 的 id；本计划的确定性口径是“同输入同字节”，不受影响，owner doc §4.1 的时间戳约束可在 census 侧后续收敛。

## Deferred But Adjudicated
