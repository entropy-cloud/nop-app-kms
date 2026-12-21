---
status: active
mission: knowledge-surface
work-item: M1-WI3
verify: [test, doc-hygiene]
---

# 2026-12-21-1340-wi3-report-envelope-kernel-plan M1-WI3 报告信封内核：共享模块 + fsm-check 首个接入

> Source: roadmap `docs/roadmaps/knowledge-surface-roadmap.md` M1-WI3（deps: WI1）
> Related: `docs/design/knowledge-surface-epistemics.md` §4（knowledge-report-v1 schema 权威）、`docs/design/fsm-proof-toolchain.md` §8（check-report-v1 既有契约）、`docs/analysis/2026-12-21-1235-existing-output-classification-audit.md`（F1 fsm 输出逐条类别登记）

## Current Baseline

- 信封规范已定稿（WI1，owner doc §4.1–§4.4）：四通道、封闭键条目契约、内容身份 `sha256(canonicalJson(identityFields))[0:16]`、稳定排序、规范序列化、15 条非法条件、legacy 不归一化。规范是文本，仓库里**没有**任何 `knowledge-report-v1` 的实现。
- 现有报告实现只有 legacy `tools/fsm-lib/report.mjs`（197 行，check-report-v1）：`models[]` 嵌套、check 键 `{id, verdict, reason?, approx?, polarity?, witness?, message}`，assumptions 目前被折叠进 `message` 文本。
- `tools/fsm-check.mjs`（351 行）是首个接入点：`verifyModel()` 产出 `{findings, warns, structural, checks, stats}`；checks 含 C0s、C0/C0b/P0–P5（`graph-proofs.mjs` 显式四态，带 approx/polarity/witness/assumptions）、extended E1–E5、S 语义聚合 check。CLI 只输出文本，`--report` 不存在。
- 类别登记（owner doc §6 + 审计 F1）：C0/C0b/P0–P5 的 PASS/FAIL 与 C0s 为 `proved`（control 层）；E1–E5 为 `proved`（extended 有限域）；`NA/VACUOUS` 且 reason ∈ {`no-transitions`, `no-final-state`, `no-shadow-candidates`, `guard-completeness-swallowed`, `domain-too-large`} 或匹配 `nondomain:*` 的条目为 `measured`（`state: unprovable`）；`inferred-final` 的 VACUOUS 为 `proved`（approx=under）；S 语义聚合为 `measured`；装载失败（load-failure）为 `proved`（审计 F1.10）。
- `tools/graph-proofs.mjs` 与 `tools/fsm-lib/evaluator.mjs` 的判定对象恒带 `assumptions`（默认 `GRAPH_ASSUMPTIONS` / `EXT_ASSUMPTIONS`）；`C0s` 也显式给出。
- 共享工具模块的既有形态是 `tools/` 根下的扁平 .mjs（`graph-proofs.mjs`、`xml-loose.mjs`、`xlang-expr-parser.mjs`、`xdsl-loader.mjs`），测试在 `tools/tests/*.test.mjs`；本计划沿用。
- 真实语料（只读）：xdef `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`；模型 `/Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`（同类 107 个）。
- owner doc worked examples 钉了三个真实身份值可当测试向量：`fact-d680fc192b912da8`、`signal-ee37cdb0b2ae07fa`、`judgment-0efeecb76cc82f65`。
- 工作区：main checkout，HEAD `80b69b7`；存在他人在途未跟踪文件（runtime 工具链等），不属于本计划。

## Goals

- 新增共享模块 `tools/knowledge-report.mjs`：实现 `knowledge-report-v1` 的封闭键构造器、校验器、`canonicalJson`、内容身份、稳定排序、派生 summary 与确定性序列化；不依赖任何具体工具。
- 让 `tools/fsm-check.mjs` 成为首个消费者：按已登记类别逐条投影，用共享模块组装 v1 报告，新增 `--report <path>` 写出确定性 JSON；文本输出与退出码保持现状。
- 旧报告保持合法：`fsm-lib/report.mjs` 与 check-report-v1 不改语义、不删字段；v1 模块不归一化 legacy。
- 用 owner doc 的三个身份向量、真实 erp 运行与重跑字节一致性证明实现与规范一致。

## Non-Goals

- 不改门禁语义、退出码、阻塞面（WI4）；本计划只让 v1 可见。
- 不把任何 `measured` 条目塞进 v1 `checks`，也不把 `proved` 条目降格成 facts；类别以 §6 登记为准（§3/§5）。
- 不删除现有 check-report 文本输出，不改 `tools/fsm-lib/report.mjs` 的 check-report-v1 行为。
- 不接入第二个工具（wiki-gen / MC / KMS 摄取分别是 WI8 及后续）。
- 不改 `docs/context/ai-autonomy-policy.md`、不触碰 `docs/archive/`、不改在途文件。

## Task Route

- Type: `implementation-only change`
- Owner Docs: `docs/design/knowledge-surface-epistemics.md` §4（信封 schema）、`docs/design/fsm-proof-toolchain.md` §8（check-report-v1）
- Skill Selection Basis: none apply（代码 + 单测；无 git 状态变更、无 Office/cua 工作）。

## Infrastructure And Config Prereqs

- Node ≥ 25 ESM；零依赖（仅内置模块）。无外部服务、无 LLM、无数据库。
- nop-app-erp 源仓只读（真实 fsm 模型观测用；不写）。
- 无数据迁移；rollback = 删除新模块/新测试并还原 fsm-check 的 CLI 分支。
- Verification key bindings：
  - `test` → `node --test tools/tests/knowledge-report.test.mjs tools/tests/fsm-check-report.test.mjs tools/tests/report-schema.test.mjs tools/tests/evaluator.test.mjs tools/tests/extended.test.mjs tools/tests/semantics.test.mjs`
  - `doc-hygiene` → `node tools/check-doc-references.mjs && node tools/check-doc-timeliness.mjs && node tools/check-docs-garbled.mjs`

## Phase 1 — 共享信封内核与单测

Targets: `tools/knowledge-report.mjs`、`tools/tests/knowledge-report.test.mjs`
Skill: none

- [x] Add：`tools/knowledge-report.mjs` 导出封闭常量：`SCHEMA='knowledge-report-v1'`、`CLASSES=['proved','measured','heuristic','judged']`、`CHANNELS`（channel→class 绑定）、verdict/approx/polarity/state 封闭集、每通道必填键与声明键序。
- [x] Add：`canonicalJson(value)`：通用规范 JSON——对象键按 UTF-8 字节序、无空白、数字用最短往返表示（`NaN`/`Infinity`/`-Infinity` 抛错）、**数组保持声明顺序**（不做集合规范化）。
- [x] Add：`contentId(prefix, identityFields)`：先按通道身份字段集构造对象，只对集合型字段（`derivedFrom`、`inputs`、`suggests`）去重升序，再 `canonicalJson`，`hex16 = sha256(utf8)[0:16]`，`prefix ∈ {fact, signal, judgment}`。
- [x] Add：构造器 `makeCheck/makeFact/makeSignal/makeJudgment`（封闭键、枚举、必填、跨字段规则：`value:null ⇔ state:absent`、`state:unprovable ⇒ reason`、`exact ⇒ assumptions`、witness 仅 FAIL∧reach、heuristic 禁判定词；`check.approx` 无默认值）。
- [x] Add：`buildKnowledgeReport({domain, checks, facts, signals, judgments})`：四通道必存在（可空）、按 §4.3 排序、派生 `summary`（`checks: {applicable, pass, fail, notApplicable, vacuous}`，其余为长度）；`validateKnowledgeReport(report, { scopeRequired = () => false })` 覆盖 §4.4 的 15 条非法条件；`serializeReport(report)` 输出规范 JSON（2 空格、LF、声明键序）。
- [x] Decision：§4.4 第 13 条（scope）由调用方谓词实现：`scopeRequired(entry, channel)`，默认 `() => false`（无登记则无从违反）。用谓词而不是键集合，是因为 check 的语义 id 含空格/中文/括号（如 `P1 可达性`、`E1 守卫完全（extended，析取恒真或显式吞没）`），精确键匹配易与实际 id 漂移；谓词可按通道与 kind 判定，fsm-check 传 `(e, ch) => ch === 'checks' || e.kind === 'unprovable-check'`（这两类条目必须带 scope）。备选是把 scope 设成全条目必填（被否：owner doc 契约里 scope 可选）。残余风险：谓词由工具自报，校验器无法证明它完整。
- [x] Proof：单测覆盖：
  - 身份向量逐字节复算：`fact-d680fc192b912da8`、`signal-ee37cdb0b2ae07fa`、`judgment-0efeecb76cc82f65`；
  - `canonicalJson`：非 BMP 键 `{"\uFFFD":2,"\u{10000}":1}` 按 UTF-8 字节序输出 `{"\uFFFD":2,"\u{10000}":1}`（与 JS UTF-16 默认序相反，断言不是巧合）；数组保持顺序；`NaN`/`Infinity` 抛错；
  - `contentId`：`derivedFrom:['b','a']` 与 `['a','b']` 同 id、`['a','a']` 去重；`value` 为数组时 `[2,1]` 与 `[1,2]` **不同** id；`state` 缺省与显式 `present` 同 id；
  - 同输入两次 `serializeReport` 字节一致；三通道排序键；空通道合法；
  - §4.4 的 15 条非法条件逐条有失败用例（含 schema 错/domain 空、缺通道、`unprovable` 缺 reason、NA check 缺 reason、signal reason 含 PASS、scope 缺省在谓词登记时被拒、在默认谓词下通过、witness 组合错、`observedAt` 非 ISO 8601、summary 不一致、未知键、重复 id 与重复 `(subject,id)`、枚举越界、`exact` 无 assumptions、`value:null` 无 `state:absent`、`epistemic` 与通道不符）；
  - legacy check-report-v1 对象不被当作 v1 接受（不归一化）。
- [x] Proof：`node --test tools/tests/knowledge-report.test.mjs` 全绿。

Exit Criteria:

- [x] 模块零依赖、无工具特定分支，可被任意工具 import。
- [x] 规范 §4.1–§4.4 的每条规则在代码中有对应断言，且每条非法条件有失败用例。
- [x] 身份向量与 owner doc 完全一致（不是自证）。
- [x] `node --test tools/tests/knowledge-report.test.mjs` exit=0。

## Phase 2 — fsm-check 首个接入（按登记类别逐条投影）

Targets: `tools/fsm-check.mjs`、`tools/tests/fsm-check-report.test.mjs`
Skill: none

- [x] Proof：**在任何 Phase 2 编辑之前**先捕获基线：`mkdir -p _tmp/wi3`，用 Current Baseline 的 `XDEF`/`MODEL` 运行 `node tools/fsm-check.mjs "$XDEF" "$MODEL" > _tmp/wi3/text-before.txt 2>&1; echo $? > _tmp/wi3/code-before.txt`。若编辑已发生，基线无效，必须重取：`git show HEAD:tools/fsm-check.mjs > tools/fsm-check-baseline.mjs`（放在 `tools/` 内以保持相对 import 可解析），用 `node tools/fsm-check-baseline.mjs "$XDEF" "$MODEL" > _tmp/wi3/text-before.txt 2>&1; echo $? > _tmp/wi3/code-before.txt` 重跑，再 `rm tools/fsm-check-baseline.mjs`；不得用编辑后的代码冒充 before。
- [x] Add：`tools/fsm-check.mjs` 导出纯函数 `toKnowledgeReport({ domain, models })`，`models: [{ model, checks, warns, stats, findings?, loadFailure? }]`：`checks` 是 `verifyModel` 返回的**原始**判定对象（未过 `buildReport`/`normalizeCheck`，因此 assumptions 仍是字段而不是 message 文本），`findings` 是 S 组的原始 findings 列表（S check 的 message 截断到 6 条，不足以重建 S fact 的 `findings[]`），`loadFailure` 是装载错误文本（装载失败时无 checks）。投影规则是**按 owner doc §6/审计 F1 的登记类别**，不是按通道好看：

  | 原始条目 | 判据 | v1 去处 | 字段 |
  | --- | --- | --- | --- |
  | C0/C0b/P0–P5/C0s/E1–E5 的 `PASS`/`FAIL` | 图/有限域精确判定 | `checks` | `epistemic: proved`、`subject: model`、`id` 原样、`approx/polarity/witness/assumptions` 原样、`scope: control|extended`、`message` 空时用 `<id>: <verdict>` |
  | `VACUOUS-BY-CONSTRUCTION(inferred-final)` | 登记 proved（approx=under） | `checks` | 同上 |
  | `NOT-APPLICABLE`/`VACUOUS` 且 reason ∈ `UNPROVABLE_REASONS` | 登记 measured | `facts` | `subject: model`、`kind: unprovable-check`、`state: unprovable`、`reason`、`value: {checkId, verdict, reason}`、`scope: control|extended`、`provenance: fsm-check:<id>`、`derivedFrom: []` |
  | S 语义聚合 | 登记 measured | `facts` | `subject: model`、`kind: semantics-findings`、`state: present` 时 `value: {verdict, count, findings[]}`；`no-expressions` 时 `value: null, state: absent, reason: no-expressions`、`scope: AST subset + method whitelist`、`provenance: fsm-check:S`、`derivedFrom: []` |
  | `stats` | 可测事实 | `facts` | `subject: model`、`kind: model-stats`、`value: {states, transitions}`、`state: present`、`scope: control`、`provenance: fsm-check`、`derivedFrom: []` |
  | `warns` | 可测事实（0 也输出） | `facts` | `subject: model`、`kind: warnings`、`value: {count, messages[]}`、`state: present`、`scope: control`（`--extended` 时 `control+extended`）、`provenance: fsm-check`、`derivedFrom: []` |
  | 装载失败 | 登记 proved（审计 F1.10） | `checks` | `id: load-failure`、`subject: file`、`verdict: FAIL`、`approx: exact`、`assumptions: ['文件内容即证据；xdef 与解析器版本固定']`、`polarity: safety`、`scope: load`、`message: 错误文本` |

  `UNPROVABLE_REASONS = ['no-transitions','no-final-state','no-shadow-candidates','guard-completeness-swallowed','domain-too-large']` 加 `/^nondomain:/`；新增 reason 必须先改 owner doc §6 再改本表。
- [x] Decision：表按登记类别投影，不做"全族 proved"或"全族 measured"的粗分类；若某条实测类别与 §6 冲突，记录 Decision 并停下改 owner doc，不得由工具改类（§3/§5）。
- [x] Add：CLI `--report <path>`：全部模型判定后合并写出一个 `knowledge-report-v1`（`domain='fsm-check'`）；`--report` 缺省时行为不变（只出文本）。若设置 `--report`，用 `serializeReport` 写文件；stdout/stderr 不新增任何行（避免污染文本输出与基线 diff）。
- [x] Fix：保持 stdout 文本、`总计失败项` 与退出码不变（v1 是增量通道，不是新门禁）。
- [x] Proof：`tools/tests/fsm-check-report.test.mjs`：用手工构造的 `data`（不经 XML/xdef）调用 `verifyModel`，覆盖 (a) 正常模型 → proved checks + stats fact；(b) 无迁移模型 → P 组 NA 进 facts（`state: unprovable`）而不是 checks；(c) 无表达式模型 → S fact `state: absent`；(d) 两次构建 fact id 相同；(e) 文本渲染（legacy `renderReport`）输出不变。
- [x] Proof：真实观测（只读 erp 仓；命令钉死，`_tmp/wi3/` 为 gitignored 临时面）：
  - `mkdir -p _tmp/wi3`
  - `XDEF=/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`
  - `MODEL=/Volumes/data2/app/nop-app-erp/state-machines/generated/ErpAstMaintenanceStateMachine.fsm.xml`
  - （基线 `text-before.txt`/`code-before.txt` 已在 Phase 2 首项捕获；此处不得重跑 before 命令，否则会覆盖有效基线。）
  - `node tools/fsm-check.mjs --report _tmp/wi3/report-1.json "$XDEF" "$MODEL" > _tmp/wi3/text-after.txt 2>&1; echo $? > _tmp/wi3/code-after.txt`
  - `diff _tmp/wi3/text-before.txt _tmp/wi3/text-after.txt && diff _tmp/wi3/code-before.txt _tmp/wi3/code-after.txt`
  - `node tools/fsm-check.mjs --report _tmp/wi3/report-2.json "$XDEF" "$MODEL" >/dev/null 2>&1; cmp _tmp/wi3/report-1.json _tmp/wi3/report-2.json`
  - `node -e 'import("./tools/knowledge-report.mjs").then((m)=>{const fs=require("fs");const r=JSON.parse(fs.readFileSync("_tmp/wi3/report-1.json","utf8"));m.validateKnowledgeReport(r,{scopeRequired:(e,ch)=>ch==="checks"||e.kind==="unprovable-check"});console.log("valid",JSON.stringify(r.summary))})'`
  - 退出码允许为 1（该模型可能有 FAIL），证明点是 before/after 相等、两次 JSON 字节相等、校验通过；实测值写入 `## Verification`。若 erp 仓不可用，登记 `state: unprovable` + reason，并以单测为 scoped 证据，不宣称真实运行。

Exit Criteria:

- [x] `--report` 产物通过 `validateKnowledgeReport`，两次运行字节一致。
- [x] 文本输出与退出码与接入前一致（diff 为空，记录退出码）。
- [x] v1 `checks` 中不存在 `epistemic != proved` 的条目；NA/VAC 的 unprovable 分型全部在 facts。
- [x] `node --test tools/tests/fsm-check-report.test.mjs` 与现有 fsm 测试全绿。

## Phase 3 — 文档、验证与收尾

Targets: `docs/design/fsm-proof-toolchain.md`、`docs/context/codebase-map.md`、`docs/logs/2026/12-21.md`
Skill: none

- [x] Add：`docs/design/fsm-proof-toolchain.md` §8 末尾一句指针：`fsm-check` 另经 `tools/knowledge-report.mjs` 产出 `knowledge-report-v1`（信封权威归 `docs/design/knowledge-surface-epistemics.md` §4）；`check-report-v1` 仍是合法格式。只链接不重述。
- [x] Fix：`docs/context/codebase-map.md` 若登记 tools 入口则补一行共享模块；否则记录 "No owner-doc update required"。
- [x] Proof：`test` 与 `doc-hygiene` 两 key 的绑定命令实测 exit=0，结果写入 `## Verification`；garbled 只记候选数，不宣称编码干净。
- [x] Add：`docs/logs/2026/12-21.md` 决策级条目（编辑前重读，插在 H1 之后，保留并发条目）。

Exit Criteria:

- [x] 文档指针落地且无规则复制。
- [x] `test` 与 `doc-hygiene` 全绿并记录。
- [x] 日志条目落地。
- [x] Roadmap WI3 勾选由协调者在独立验收后执行（协调者已勾选 roadmap WI3）。

## Execution

- Executor: wi3-executor

## Draft Review Record

- dispatch review #review-wi3-20261221-1-3c8f6a2d to wi3-reviewer
- 2026-12-21：iteration 1，共识 reject #review-wi3-20261221-1-3c8f6a2d
  - 类别投影与 owner doc §6 冲突：NA/VACUOUS 的 unprovable 分型（nondomain、domain-too-large、no-transitions、no-final-state、no-shadow-candidates、guard-completeness-swallowed）登记为 measured（state: unprovable），计划却把 C0/C0b/P0–P5/C0s/E1–E5 整族（含这些 NA/VACUOUS 条目）无差别投进 v1 checks 并断言 proved；只有 inferred-final 的 VACUOUS 登记为 proved。load-failure 在审计 F1.10 登记为 proved，计划预置到 facts 同样是改类。按登记类别逐条投影，NA/VACUOUS 分型进 facts（state: unprovable + reason），不得由工具或计划改类（§3、§5）。
  - S 事实缺状态：S 可为 PASS/FAIL/NOT-APPLICABLE(no-expressions)，计划只定义 value={count, findings}，未定义 state/reason/derivedFrom/scope；no-expressions 若落成默认 state: present 即把不可判定伪装成测量。请给出 S 的 verdict→fact 映射并加对应测试。
  - facts 形状不可冷启动：semantics-findings、model-stats、warnings、load-failure 四类的必填 derivedFrom、state、scope、unit 与 value 形状未定义；id 是内容身份，字段不定则身份与测试断言无法预先写出。请补每类 fact 的字段表与身份输入。
  - §4.4 第 13 条无落地方式：fsm-check 在 §6 已登记 scope（control/extended/AST 子集/inferred-final），条目在类别随 scope 变化时必须带 scope；而工具无关的 validateKnowledgeReport(report) 无从知道某工具是否登记了 scope 变化。请定义 scope 注册如何进入校验（如第二参数或调用方注册表），并说明 fsm-check 各通道的 scope 取值。
  - 真实模型 Proof 不可冷执行：`node tools/fsm-check.mjs --report _tmp/wi3/fsm.json <xdef> <model>` 仍是占位，未钉死具体模型、xdef 来源（erp 单体 XDEF_TEXT 物化还是 _dump xdef）与接入前文本/退出码的基线捕获方法。请写死至少一条完整命令、模型名与 before/after 对比步骤。
  - `verify: [test]` 绑定窄于计划自身要求：只含 knowledge-report.test.mjs 与 report-schema.test.mjs，而 Phase 2 Exit Criteria 还要求 evaluator/extended/semantics 测试全绿。请把 test 绑定扩到计划要求的全部测试文件，或新增第二个 verify key 并分别记录。
  - canonicalJson 的“集合型数组去重升序”与 §4.3 不符：§4.3 只规范化 derivedFrom/inputs/suggests，其余数组（尤其 fact.value 的任意 JSON）保持声明顺序；通用 canonicalJson 若排序所有数组会算错身份。请把集合规范化放进 contentId 的按通道身份字段处理，并加一个 value 为数组的测试向量。
  - 测试覆盖缺口：未列 UTF-8 字节序（非 BMP 键）、NaN/Infinity 拒绝、state 缺省 present 与显式等价，以及 §4.4 第 2/3/9/11/13/14/15 条的失败用例；因此“每条规则有断言”的 Exit Criteria 不可核验。

- dispatch review #review-wi3-20261221-2-6f2d9b14 to wi3-reviewer
- 2026-12-21：iteration 2，共识 reject #review-wi3-20261221-2-6f2d9b14
  - 真实观测的 diff 必然失败：`--report` 按计划向 stderr 打印 `report: <path>`，而 after 命令用 `2>&1` 把它并入 text-after.txt；before 无该行，`diff text-before.txt text-after.txt` 不可能为空，文本/退出码一致性证明自相矛盾。请只比较 stdout（after 去掉 `2>&1`）或过滤该行，并把 `report:` 行单独落盘。
  - text-before 不是“接入前”：命令在 Phase 2 编辑之后执行时，before 与 after 都由新代码产生，diff 只证明 `--report` 的增量，不证明文本/退出码未回归。请在 Phase 2 任何编辑之前捕获基线并落盘（或从 `git show HEAD:tools/fsm-check.mjs` 运行独立基线），并把基线路径写进计划。
  - `scopeRequiredFor` 的 check 键与真实语义 id 不符：计划自己规定 check 用语义 id，但命令写的是 `check:P1`/`check:C0s`/`check:E1`…，报告里的 id 却是 `P1 可达性`、`C0s stateValueType 已声明`、`E1 守卫完全（extended，析取恒真或显式吞没）`…；精确匹配时这些登记全部落空，校验命令并未验证它声称的 scope。请钉死完整 id（或明确前缀匹配规则）。
  - `toKnowledgeReport(modelReports)` 的输入未定义且与字段表冲突：现有 `modelReports` 是 `{report, warns}`，`report` 已经过 `buildReport`/`normalizeCheck`，assumptions 被折进 message、原始 check 字段丢失；装载失败又从不进入该数组。请定义输入形状（原始 `verifyModel` 结果 + warns + load-failure），并说明 assumptions 取自原始 check，否则表中的 `assumptions 原样` 与 load-failure 行无法实现。
  - facts 行缺 `subject`：unprovable-check/semantics-findings/model-stats/warnings 四行只给了 kind/value/state/scope/provenance/derivedFrom，而 §4.2 的 fact 必填 `subject`，且它参与内容身份。请为每类 fact 补 `subject: <model>`，并说明 `--extended` 下 warnings 的 scope 不是 control 时如何取值。

- dispatch review #review-wi3-20261221-3-9a4c7e21 to wi3-reviewer
- 2026-12-21：iteration 3，共识 reject #review-wi3-20261221-3-9a4c7e21
  - 基线仍会被覆盖：Phase 2 第一项在编辑前捕获 text-before/code-before，但真实观测块又原样重列了 before 命令（`node tools/fsm-check.mjs "$XDEF" "$MODEL" > _tmp/wi3/text-before.txt 2>&1`）。按顺序执行时它在编辑之后运行并覆盖有效基线，diff 退化为“新代码无 --report”与“新代码有 --report”的比较，不能证明与接入前一致。请删掉观测块里的 before 命令（复用第一项的基线）或改用独立文件名，并写明不得覆盖。
  - `git show` 回退不可执行：计划要求基线无效时“从 `git show HEAD:tools/fsm-check.mjs` 重新取出并重跑”，但没有给出命令；把旧文件放到 `_tmp` 会破坏其相对 import，用 stdin 运行又会让 `__is_main` 为 false。请给出可执行序列（例如临时写到 `tools/fsm-check-baseline.mjs`、运行、删除）或保证第一项的基线不被覆盖。

- dispatch review #review-wi3-20261221-4-2e7b5c8a to wi3-reviewer
- 2026-12-21：iteration 4，共识 pass #review-wi3-20261221-4-2e7b5c8a
  - 三轮 reject 的阻塞项已逐条核销：类别投影按 §6/F1 登记逐条分流（NA/VACUOUS 的 unprovable 分型进 facts，inferred-final 与 load-failure 留 checks）；S 有 verdict→fact 映射；facts 字段含 subject/state/scope/derivedFrom；scope 用调用方谓词 `(e,ch)=>ch==="checks"||e.kind==="unprovable-check"`；真实观测钉死 xdef/model 绝对路径、基线先行、双跑 cmp 与校验命令；verify:test 覆盖全部要求测试；canonicalJson 通用化，集合规范化只在 contentId；测试补齐非 BMP 字节序、NaN/Infinity、默认 state 与 15 条非法条件。
  - 基线完整性已验证：Phase 2 首项在任何编辑前捕获，观测块第 109 行明确禁止重跑 before；回退 `git show HEAD:tools/fsm-check.mjs > tools/fsm-check-baseline.mjs` 放在 tools/ 内可保持相对 import，运行后 `rm`。
  - 独立复核：owner doc 三个身份向量手工复算一致（fact-d680fc192b912da8、signal-ee37cdb0b2ae07fa、judgment-0efeecb76cc82f65）；erp xdef 与 model 路径存在；`node --test` 绑定中除两个新测试文件外均存在；plan-status 无格式/语法错误。
  - 非阻塞建议（执行时可记录 Decision）：serializeReport 明确“LF 结尾”；makeFact/makeSignal 是否自动派生 id 可钉死；unprovable-check 的 value 可保留 approx 以免丢失 under 信息。

## Verification

- pass test wi3-executor-20261221-1 exit=0 payload=f7f5a7e2c5792a4bf577174cc7ee43da1da64a7fb462bb1465c2dd9ce319749b
- pass doc-hygiene wi3-executor-20261221-2 exit=0 payload=f7f5a7e2c5792a4bf577174cc7ee43da1da64a7fb462bb1465c2dd9ce319749b
- evidence baseline: `_tmp/wi3/text-before.txt` / `_tmp/wi3/code-before.txt` 在任何 Phase 2 编辑之前捕获（HEAD 80b69b7 工作树，未编辑的 `tools/fsm-check.mjs`）
- evidence erp-observation: `node tools/fsm-check.mjs --report _tmp/wi3/report-1.json "$XDEF" "$MODEL"` exit=1（P3 终态封闭 FAIL，预期）；`diff text-before text-after` 为空；`diff code-before code-after` 为空（前后均 1）
- evidence double-run: `cmp _tmp/wi3/report-1.json _tmp/wi3/report-2.json` 字节相等
- evidence validate: `validateKnowledgeReport(..., {scopeRequired:(e,ch)=>ch==="checks"||e.kind==="unprovable-check"})` → `valid {"checks":{"applicable":8,"pass":7,"fail":1,"notApplicable":0,"vacuous":0},"facts":4,"signals":0,"judgments":0}`
- evidence test: 105 tests / 103 pass / 0 fail / 2 skipped（EQ-05 为已登记 open 偏差，以 skip 呈现）
- evidence doc-hygiene: references 84 docs exit=0；timeliness 72 docs exit=0；garbled 5 候选 / 4 likely，诊断模式（不宣称编码干净）
- payload f7f5a7e2c5792a4bf577174cc7ee43da1da64a7fb462bb1465c2dd9ce319749b base=80b69b7c7eac927d429421e1b73d69a5302e7363 paths=["docs/context/codebase-map.md","docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-21.md","docs/plans/knowledge-surface/2026-12-21-1340-wi3-report-envelope-kernel-plan.md","docs/roadmaps/knowledge-surface-roadmap.md","tools/fsm-check.mjs","tools/knowledge-report.mjs","tools/tests/fsm-check-report.test.mjs","tools/tests/knowledge-report.test.mjs"]

## Closure

- dispatch audit #audit-wi3-20261221-1-b5f8e3d1 to wi3-auditor
- accepted #audit-wi3-20261221-1-b5f8e3d1: 独立闭环复核通过：M1-WI3 信封内核与 fsm-check 首个接入的 9 项复核全部重测一致，test exit=0，erp 观测确定且报告合法 payload=ba2ebde187397605efa326d1a418404640d31b51a7da0539da230ecbb858cd18 ownership=whole-files
  - test 绑定实测 exit=0：105 tests / 103 pass / 0 fail / 2 skipped；runner 打印的 EQ-05 断言诊断属于已登记 open 偏差（测试首行 t.skip 承载），不计新失败。
  - erp 观测（只读）：--report 两次与非 --report 一次共三次运行文本 diff 为空、退出码均 1（P3 终态封闭 FAIL，预期，非零不作证明点）；两次 --report 的 JSON cmp 字节相等；validateKnowledgeReport(scopeRequired=(e,ch)=>ch==="checks"||e.kind==="unprovable-check") 通过，summary={"checks":{"applicable":8,"pass":7,"fail":1,"notApplicable":0,"vacuous":0},"facts":4,"signals":0,"judgments":0}。
  - 分型复核：8 条 checks 全部 epistemic=proved；unprovable-check fact 为 state=unprovable 且带 reason；semantics-findings/model-stats/warnings facts 均带 subject 与 scope；checks 中无 measured 条目。
  - 身份向量独立复算（不读测试断言）：fact-d680fc192b912da8、signal-ee37cdb0b2ae07fa、judgment-0efeecb76cc82f65 一致；canonicalJson 保持数组声明序、对象键按 UTF-8 字节序，NaN/Infinity 抛错。
  - §4.4 十五条非法条件在 tools/tests/knowledge-report.test.mjs 中逐条有失败用例（#1–#15）；scopeRequired 是调用方谓词，默认 () => false。
  - doc hygiene 三命令 exit=0：references 84 docs；timeliness 72 docs；garbled 5 候选 / 4 likely（启发式诊断，不宣称编码干净）。
  - 文档对齐：fsm-proof-toolchain §8 仅一句链接指针；codebase-map 一行共享模块；日志 diff 为 H1 后单次插入且其余条目未动；roadmap M1-WI3 已由协调者勾选。
  - 归属：快照复跑得到同一 payload 与 base=80b69b7c7eac927d429421e1b73d69a5302e7363，路径恰为声明的 9 条；其余未跟踪在途文件 mtime ≤ 11:31，本计划产物 14:05–14:17，无交叉；docs/reports、docs/bugs 无改动。
  - 非阻塞 P2 建议（当前无载体，交协调者处置）：makeCheck 拒绝 approx=exact 且 assumptions=[]，而 owner doc §4.2 明确“显式 [] 表示已枚举且为空”且同模块 validateKnowledgeReport 接受；fsm-check 当前不触发，建议后续 WI 收敛构造器与校验器。
- dispatch audit #audit-wi3-20261221-2-d4a7f2c9 to wi3-auditor
- accepted #audit-wi3-20261221-2-d4a7f2c9: 第二轮复核通过：上轮 P2 已实修（makeCheck 仅在 assumptions 缺失时拒绝 approx=exact，显式 [] 接受，与 owner doc §4.2 及本模块 validateKnowledgeReport 口径一致）；payload 变更后快照、测试、真实 erp 观测、文档卫生与归属全部独立重测一致 payload=f7f5a7e2c5792a4bf577174cc7ee43da1da64a7fb462bb1465c2dd9ce319749b ownership=whole-files
  - 快照复跑得到 f7f5a7e2c5792a4bf577174cc7ee43da1da64a7fb462bb1465c2dd9ce319749b base=80b69b7c7eac927d429421e1b73d69a5302e7363，路径仍恰为声明的 9 条（5 个 tracked 修改 + 4 个 untracked）。
  - makeCheck 与 validator 口径一致：makeCheck({approx:"exact",assumptions:[]}) 得到 assumptions=[]，该 check 经 buildKnowledgeReport/validateKnowledgeReport 通过；两者对缺 assumptions 的 exact 均抛错。
  - test 绑定实测 exit=0：105 tests / 103 pass / 0 fail / 2 skipped（EQ-05 仍为已登记 open 偏差，由 t.skip 呈现）。
  - 真实 erp 观测（只读）：--report 两次运行 JSON cmp 字节相等、退出码均 1；文本与接入前基线 _tmp/wi3/text-before.txt 完全相同；validateKnowledgeReport(scopeRequired 谓词) 通过，summary={"checks":{"applicable":8,"pass":7,"fail":1,"notApplicable":0,"vacuous":0},"facts":4,"signals":0,"judgments":0}。
  - doc hygiene 三命令 exit=0：references 84 docs；timeliness 72 docs；garbled 5 候选 / 4 likely（启发式诊断，不宣称编码干净）。
  - 归属：本轮仅 knowledge-report.mjs、knowledge-report.test.mjs 与计划在 14:25–14:26 更新；其余在途未跟踪文件 mtime ≤ 11:31，无交叉；docs/reports、docs/bugs 无改动。
  - 第一轮 accepted receipt 保留为历史，本轮为新 payload 的独立复核。

## Deferred But Adjudicated
