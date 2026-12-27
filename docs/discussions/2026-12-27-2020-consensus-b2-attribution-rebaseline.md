# 2026-12-27 — 下游 KMS 归因重基线共识裁决（B2，独立）

> 角色：独立共识 agent B2（fresh session）；工作模式：**只读调查**，不编辑仓库中任何既有文件，仅写本讨论记录。
> 上游依据：`docs/discussions/2026-12-27-2000-dual-agent-consensus-upstream-fix.md`（双 agent 共识：141/142 上游修复，1 条业务字典漂移留待人工裁决）；`docs/discussions/2026-12-27-1935-consensus-a-upstream-fix-decision.md` §Expected counts。
> 实时证据：`_tmp/upstream/consistency.json`（fresh `check-model-consistency`）、`_tmp/wi2/attributed.json`、`tools/data/convergence-attribution.json`（`ca-40652f1cdd4a4bde`）、`tools/check-coverage.mjs`、`tools/check-roadmap-consistency.mjs`、`tools/tests/check-coverage.test.mjs`、`.github/workflows/proof-checks.yml`、`docs/architecture/knowledge-query.md` §929–933、`docs/context/ai-autonomy-policy.md` §Protected Areas、`AGENTS.md` Hard Rules 5/6/8。

## 裁决摘要（一句话）

把 `tools/data/convergence-attribution.json` **按新的 live 实跑重基线为 1 条真实残留 finding**（不写成零、不改类别为策略/误报），把旧 142 条归因作为**带日期的不可变历史快照**保存在 timeliness 记录中；`erp-analysis-convergence-roadmap.md` WI10 **保持 `- [ ]`**（`unexplained=0` 是归因口径，不是零真实问题）；`tools/check-coverage.mjs` 与 `tools/check-roadmap-consistency.mjs` **无需放宽**，其对过期归因 loud fail exit 2 是正确行为；同步更新测试基线断言，**不得**修改检查器口径、保护区域或 CI 门禁语义。

---

## (a) 归因登记表的重基线与历史保存

### 必须重生成 live 登记表

`tools/data/convergence-attribution.json` 是 `convergence-attribution-v1` 机器登记表，被 `tools/check-coverage.mjs:60`、`tools/check-roadmap-consistency.mjs:32`、`.github/workflows/proof-checks.yml` 与 `tools/tests/check-coverage.test.mjs:25` 作为默认真值读取。`validateAttribution` 在 `tools/check-coverage.mjs:184-190` 强制 **findings 与 live `error`/`warn` 一一对应**：旧 142 条对 1 条 live problem 必然 `attribution record has 142 findings for 1 problems` exit 2（本次已实测）。因此必须重生成，不能靠改 checker 或加豁免绕过。

### 新登记表的精确内容

从 `_tmp/upstream/consistency.json` 实测：`error=0 warn=1 info=3954`，唯一非 info finding 如下（原样引用）：

- `check`: `MC-06`，`code`: `fsm-state-value-not-in-dict`，`severity`: `warn`
- `message`: `state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml: state "APPROVED" value "APPROVED" (string) is not an option of dict "erp-prj/project-status" [DRAFT, OPEN, ON_HOLD, COMPLETED, CANCELLED]`
- `instance`（由 `tools/check-coverage.mjs:195-217` `fingerprint()` 机械导出，必须精确匹配）：
  ```json
  {
    "file": "state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml",
    "entity": "app.erp.prj.dao.entity.ErpPrjProjectSettlement",
    "field": "docStatus",
    "dict": "erp-prj/project-status",
    "state": "APPROVED",
    "value": "APPROVED"
  }
  ```
- `category`: **`erp-defect-awaiting-fix`** —— 这是双 agent 共识明确保留的真实业务字典漂移，待人工业务裁决；**不得**改标为 `declared-policy`、`strategy` 或 `tool-false-positive`，那是用归因类别洗钱（违反 `docs/architecture/knowledge-query.md:931` 与 `docs/lessons/14-honest-gate-vs-green-verification-distinction.md`）。
- `epistemic`: **`measured`** —— 与旧记录中该条一致，且由 live checker 实测复现。
- `evidence`: 沿用旧记录同一条 finding 的证据路径（均通过 `tools/tests/check-coverage.test.mjs:186` `/^(erp:|analyzed\/|tools\/)/` 校验），并补上游裁决指针：
  - `erp:state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml:3`
  - `analyzed/erp-orm/indexes.json`
  - `erp:tools/extract-state-machines.mjs:181`
  - `erp:module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml:9`
  - `erp:docs/architecture/document-engine.md:28`
  - `docs/discussions/2026-12-27-2000-dual-agent-consensus-upstream-fix.md:11`（若需满足严格路径正则则置于 `rationale` 中引用，避免破坏 evidence 路径断言）
- `rationale`: 明确写「真实业务字典漂移：`APPROVED` 与 `erp-prj/project-status` 选项集冲突；141 条上游修复已完成，本条按双 agent 共识保留为人工业务裁决 successor，KMS 不静默豁免、不改检查器口径」，并指向上游 Javadoc / `module-projects/model/app-erp-projects.orm.xml:31-37` 与共识讨论路径。
- `keys[]`: **恰好 1 项**（`MC-06/fsm-state-value-not-in-dict`，`count: 1`，`category: erp-defect-awaiting-fix`，`epistemic: measured`，带同样的 evidence 与 rationale）。删除另外 4 个已归零 key：`fsm-entity-name-unmapped`、`fsm-unknown-entity`、`fsm-unknown-state-prop`、`MC-09/voucher-template-balance-unproven`。
- `counts`: `error: 0, warn: 1, problems: 1, keys: 1, attributed: 1, unexplained: 0, erpDefectsAwaitingFix: 1, toolFalsePositive: 0, strategy: 0, declaredPolicy: 0`。
- `runId`: 新的确定性 runId（与旧 `ca-40652f1cdd4a4bde` 区分；建议保留 `ca-` 前缀 + 新内容哈希/生成轮次标识，写入后由 `computeAttributionHash` 重算 `attributionHash` 并断言相等）。
- 顶层封闭键保持 `{schema, runId, attributionHash, counts, keys, findings}` 不变（`ATTRIBUTION_TOP_KEYS`），schema 保持 `convergence-attribution-v1`。

### 历史 142 条归因的保存位置（不给 normative docs 加 changelog）

按 `AGENTS.md` Hard Rule 5 与 `docs/age-guides/doc-organization.md` §Hard Rules 1–3：normative docs（`docs/architecture/`、`docs/context/`、`docs/roadmaps/` 的规则正文、`docs/age-guides/`）不写 changelog、日期小节或旧状态叙述；历史进入 timeliness 目录。

推荐做法（按优先级）：

1. **首选**：新建带日期的只读历史快照 `docs/analysis/2026-12-27-2020-attribution-baseline-142.json`（或 `.md` 引述完整 142 条 findings，机器可读快照推荐原 JSON 复制到 `docs/analysis/` 下带日期文件名）。`docs/analysis/` 是「investigations, tradeoffs, rejected directions」的 timeliness 归属，带日期名，append-oriented，不改 normative doc。文件中标明：`source=tools/data/convergence-attribution.json@ca-40652f1cdd4a4bde`、`attributionHash=ba9f164ebc821ab49dd3f84db9abb777b7718561cfca76263c7fd2b66ed6be50`、生成时间/轮次、142 条 5 key 明细、`_tmp/wi2/convergence-check.json` 与 `_tmp/wi2/roadmap-consistency.json` 指针，以及「已被 2026-12-27 上游 141/142 修复后重基线取代」的一句话来源说明。
2. **同时**：本讨论文件 `docs/discussions/2026-12-27-2020-consensus-b2-attribution-rebaseline.md` 陈述裁决与证据指针；`docs/logs/2026/12-27.md` 追加当日条目（append-only，符合 Hard Rule 7），记录重基线事实与新 `runId/attributionHash`。
3. **不要**：在 `docs/architecture/knowledge-query.md`、`docs/context/project-context.md`、`docs/lessons/14-...md` 或 `docs/roadmaps/*.md` 中写「原 142 条 / 现 1 条」这类历史叙述；这些 normative 文件只描述当前 schema 与门语义（它们本来就没有写死 142 或 52965，唯 `docs/roadmaps/erp-analysis-convergence-roadmap.md:58` 的 WI10 行带有旧 142 描述，见 (b)）。

注意 protected areas：`analyzed/` 只能通过 pipeline 重生成（`docs/context/ai-autonomy-policy.md` §Protected Areas），`state.yaml` / golden wire contract 为 `plan-first`。本重基线只改 `tools/data/convergence-attribution.json` 与 timeliness 记录，**不触碰 `analyzed/`、不触碰 golden 契约**，因此不触发 protected-area 放行；若执行者旁边有「重摄入 ORM/配置」步骤，只经 pipeline 执行，且以 fresh `_tmp/upstream/consistency.json` 为锚点，不手改 `analyzed/`。

---

## (b) `erp-analysis-convergence-roadmap.md` WI10 必须保持 `- [ ]`

WI10 验收语义（`docs/roadmaps/erp-analysis-convergence-roadmap.md:12-20` 的「问题定义」）是「**零未解释问题（按本文件『问题定义』逐类计数为 0），且深度问题集全部通过**」；其中第 1 类为「已登记分析器给出的 `error` finding 且经复核不是 measured 工具误报」，第 2 类为「未解释的 `warn` finding」。按常识与 `docs/architecture/knowledge-query.md:931`：

- `unexplained=0` 的含义仅是「每个 `warn`/`error` 都有 (check, code, instance) 归因登记」——**归因 ≠ 解决**。
- 当前真实情况：`error=0 warn=1 problems=1`，且该 1 条 `category=erp-defect-awaiting-fix`、`epistemic=measured`，是仍未解决的上游真实缺陷（人工业务裁决尚未作出）。
- 因此 `unexplained=0` 与 `zero real problems` 是两个不同命题：前者成立、后者不成立。把 `unexplained=0` 当作 WI10 完成，是本次共识明确否决的「洗钱」。

`tools/check-roadmap-consistency.mjs:84-115` 的 `judge()` 已经把该语义硬编码：只要 `problems>0` 或 `erpDefectsAwaitingFix>0` 或 `strictGate=fail`，勾选的 WI10 即 `stale-ticked-convergence-claim` exit 1；只有 `liveClean`（`strictGate=pass && violations=0 && unexplained=0 && problems=0 && defects=0`）时才允许勾选，且那时未勾选反而报 `stale-unticked-convergence-claim`。当前 `strictGate=fail`（`unknown=52963`，实测 `cc-6fb5b144791d7325`）、`problems=1`、`erpDefectsAwaitingFix=1`，故：

- **WI10 必须保持 `- [ ]`**；把第 58 行文字中的旧状态证据更新为新事实指针是允许的（该行是 WI10 自己的状态行，属 timeliness 正文，不是 changelog）：写明 fresh `error=0 warn=1 problems=1`、唯一残留 `MC-06/fsm-state-value-not-in-dict` `APPROVED` 为 `erp-defect-awaiting-fix` 待人工业务裁决、归因登记表已重基线为 1 条、旧 142 条快照见 dated 文件、`convergence.mjs --attributed` `unexplained=0` 但真实问题未归零、覆盖门 `unknown=52963 strictGate=fail`。**不得**用「142 → 1」的变更叙事写进其它 normative 段落。
- **`analysis-capability-supremacy-roadmap.md` WI2 的 `[x]` 不动**：M1-WI2 交付的是门禁机制与当时的诚实重基线（`docs/lessons/14-...`），该机制现在仍在正确工作（正是对过期归因 loud fail）；WI2 的交付物定义不含「上游 142 缺陷修复完成」，且该文件当前有其他会话未提交改动（`git status` 显示 ` M`），本轮不碰，避免混合所有权。
- 结论：WI10 的关闭条件仍为「人工业务裁决消除该 1 条 `APPROVED` 漂移（或其它经 owner doc 批准的合法收敛）+ 覆盖门 `unknown` 按独立工作项处理 + 深度问题集全通过」。在那之前，任何 `[x]` 都是不诚实的。

---

## (c) `tools/check-coverage.mjs` / `tools/check-roadmap-consistency.mjs` 不需要适配

**两者已经是正确的**，它们此刻 exit 2 是「过期归因被捕获」而非工具缺陷：

- `tools/check-coverage.mjs:147-192` `validateAttribution` 做封闭 schema、closed categories、evidence 非空、key 覆盖、唯一性以及 `seen.size === expected.size` 的严格一一对应；`:293-330` `verifyConvergence` 把 fresh `check-model-consistency` 的每个 error/warn 与登记表配对，再调用 `convergence.mjs --attributed` 得 `unexplained=0`。它不把旧 142 条「宽容接受」为超集，也不把 `unexplained=0` 伪装成 `problems=0`。
- `tools/check-roadmap-consistency.mjs:84-115` `judge()` 已区分 `unexplained=0` 与 `problems/erpDefectsAwaitingFix>0`，并且同时检查 `strictGate`。
- `.github/workflows/proof-checks.yml` 直接跑这两个门以及 `tools/tests/check-coverage.test.mjs`；**不得**为让 CI 变绿而放宽 `validateAttribution`（例如允许 `seen.size > expected.size` 的「超集归因」、加 `allowStaleAttribution` 开关、改 `judge` 只看 `unexplained`、或把 `erp-defect-awaiting-fix` 算作已解决）。

**唯一需要同步更新的是测试中的硬编码旧基线常量**（这是数据期望，不是门禁逻辑放宽）：

`tools/tests/check-coverage.test.mjs` 当前有 4 处写死 142 / 52965 / 38/104：
- `:145-160` `unknown=52965`、`modeled=18871` → 现测 `unknown=52963`、`modeled=18873`（实测 `cc-6fb5b144791d7325`）。
- `:162-193` `attribution registry: closed categories, exact 142-finding inventory, evidence and honesty` → 期望 `rec.counts.error=0, warn=1, problems=1, findings.length=1, keys.length=1, erpDefectsAwaitingFix=1`，`attributionKeys(rec)` 只含 `['MC-06/fsm-state-value-not-in-dict']`，`assert.throws` 的 142 条伪造 problems 改为 1 条。
- `:195-212` `--verify-convergence` 期望 `convergence` 改为 `error:0, warn:1, info:3954, problems:1, attributed:1, unexplained:0, exitCode:0, unexplainedKeys:[]`，`erpDefectsAwaitingFix=1`；仍断言 `strictGate='fail'`、`gateStatus='violations-recorded'`、exit 0。
- `:242-256` `real roadmap passes honest reopen`：`realReport.erpDefectsAwaitingFix` 从 142 改为 1；`--coverage _tmp/wi2/coverage.json` 若继续复用该旧快照会导致 coverageRunId 与 live 不一致但不影响 `judge()` 结论，建议改为现场 `--gate-status` 输出或更新快照路径；`stale tick fails exit 1` 保持。

同时建议（非必须但增强诚实性）：给 `validateAttribution` 增加一条测试断言，`erpDefectsAwaitingFix > 0` 时 `check-roadmap-consistency` 对勾选 WI10 仍 exit 1（现已有 `judge` 单测 `:223-238` 覆盖 `problems=142/defects=142`，可补 1 条等价用例，不改判定逻辑）。

---

## (d) 精确验证命令与期望输出

在 `/Volumes/data2/app/nop-app-kms` 执行（先重生成/更新上述文件后）：

1. **fresh live consistency（若沿用 `_tmp/upstream/consistency.json` 先确认其为当前摄入产物；否则仅经 pipeline 重摄入后再跑）**
   ```bash
   node tools/check-model-consistency.mjs \
     --model analyzed/erp-model --orm analyzed/erp-orm --config analyzed/erp-config \
     --fsm /Volumes/data2/app/nop-app-erp/state-machines \
     --erp /Volumes/data2/app/nop-app-erp \
     --no-default-report --report _tmp/b2/consistency.json
   ```
   期望：`findings` 3955 条，`error=0 warn=1 info=3954`，唯一 warn 为 `MC-06/fsm-state-value-not-in-dict` on `ErpPrjProjectSettlementDocumentStateMachine.fsm.xml` `APPROVED`（与 `_tmp/upstream/consistency.json` 一致）。

2. **机械生成/校验归因登记表**（用 `fingerprint()` 对 live findings 逐条配对，取旧记录的该条 finding/evidence/rationale 作为种子，重算 `attributionHash`）
   ```bash
   node -e '...' # 或直接运行重基线脚本（位于计划目录/_tmp/，不落在仓库根目录）
   ```
   期望 `tools/data/convergence-attribution.json`：`schema=convergence-attribution-v1`、`keys=1`、`findings=1`、`counts={error:0,warn:1,problems:1,keys:1,attributed:1,unexplained:0,erpDefectsAwaitingFix:1,toolFalsePositive:0,strategy:0,declaredPolicy:0}`、`attributionHash === computeAttributionHash(record)`。

3. **convergence 断言**
   ```bash
   node tools/convergence.mjs --consistency _tmp/upstream/consistency.json --attributed _tmp/wi2/attributed.json --json
   ```
   已实测输出（exit 0）：`{"error":0,"warn":1,"info":3954,"problems":1,"attributed":1,"unexplained":0,"deepQuestionsFailed":null,"exitCode":0,"unexplainedKeys":[]}`。

4. **coverage gate status（诚实记录严格违规，非绿色）**
   ```bash
   npm run check:coverage
   ```
   已实测（`cc-6fb5b144791d7325`，exit 0 仅表示 status-recording）：`strictGate: "fail"`、`gateStatus: "violations-recorded"`、`denominatorSummary.unknown: 52963`、`modeled: 18873`、`violations: [{class:"unknown", count:52963}]`。
   ```bash
   node tools/check-coverage.mjs
   ```
   期望 exit 1（strict gate 对 `unknown>0` 照常失败，不声称覆盖通过）。

5. **convergence verification（新登记表与 live 1 finding 精确配对）**
   ```bash
   node tools/check-coverage.mjs --verify-convergence --out _tmp/b2/convergence-check.json
   ```
   期望 exit 0；报告含 `strictGate:"fail"`、`gateStatus:"violations-recorded"`、`convergence:{error:0,warn:1,info:3954,problems:1,attributed:1,unexplained:0,exitCode:0}`、`attribution:{keys:1,findings:1,erpDefectsAwaitingFix:1,byCategory:{erp-defect-awaiting-fix:1,...}}`、`attributionHash` 等于新登记表哈希。若用 `_tmp/upstream/consistency.json` 作 `--consistency` 亦可复现相同结论。

6. **roadmap checkbox 一致性**
   ```bash
   node tools/check-roadmap-consistency.mjs --roadmap docs/roadmaps/erp-analysis-convergence-roadmap.md --coverage _tmp/b2/coverage.json
   ```
   期望 exit 0，`verdict.consistent: true`、`liveClean: false`、`claims[0].checked: false`、`convergence.problems: 1`、`attributionHash` = 新哈希、`erpDefectsAwaitingFix: 1`、`problemsFound: []`。（若先用当前旧登记表跑，会复现当前实测：`check-roadmap-consistency: CoverageError: attribution record has 142 findings for 1 problems`，exit 2。）

7. **单测与基线检查**
   ```bash
   node --test tools/tests/check-coverage.test.mjs
   npm run check:proofs
   npm run check:docs
   ```
   期望全部 exit 0；注意 `node --test tools/tests/check-coverage.test.mjs` 当前实测 4 fail（3 个因旧 142/52965 硬编码 + 1 个真实 stale attribution exit 2），按 (c) 更新期望后应 8/8 pass。

---

## 明确禁止事项（What must NOT be done）

1. **不得**把 `tools/data/convergence-attribution.json` 重基线成 0 findings / `problems=0`，也不得删除或改写唯一 `APPROVED` warn 的 category/epistemic 来把真实缺陷洗成 `declared-policy`/`strategy`/`tool-false-positive`。`unexplained=0` 不等于零问题。
2. **不得**勾选 `docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 为 `- [x]`；只要有 1 条 `erp-defect-awaiting-fix` 或 `strictGate=fail`，勾选即为不诚实（`check-roadmap-consistency.mjs` 会 exit 1）。
3. **不得**放宽 `tools/check-coverage.mjs`（`validateAttribution` 的一一对应、`requireInventoryMatch`、closed keys/categories）或 `tools/check-roadmap-consistency.mjs`（`judge()` 的 `liveClean` 四条件），不得加「超集归因容差」「忽略残留 erp-defect」或 `allowStale` 开关来让 CI 变绿；`.github/workflows/proof-checks.yml` 的门不得删改。
4. **不得**改 KMS 检查器口径（`check-model-consistency.mjs`、`convergence.mjs` 的问题定义）、不新增豁免、不改通用字典、不扩大 `ErpPrjProject.status` 语义域（双 agent 共识已否决）。
5. **不得**手改 `analyzed/` 下任何产物、`state.yaml` 或 `tests/fixtures/golden-legacy.json`（Protected Areas：`analyzed/` research-only via pipeline；`state.yaml`/golden `plan-first`）；`analyzed/` 更新只能经 pipeline 重摄入。
6. **不得**把 142 条旧归因改写/覆盖为「历史上没有问题」或抹去旧 `runId`/`attributionHash`；历史快照需带日期、只读、可追溯到 `ca-40652f1cdd4a4bde` 与 `ba9f164ebc821ab49dd3f84db9abb777b7718561cfca76263c7fd2b66ed6be50`。
7. **不得**在 normative docs（`docs/architecture/knowledge-query.md`、`docs/context/*`、`docs/age-guides/*`、`docs/roadmaps/*` 的规则正文）中加入「原 142 → 现 1」的 changelog、日期小节或旧状态叙述；历史只写 `docs/analysis/`、`docs/discussions/`、`docs/logs/2026/12-27.md`。
8. **不得**因本报告而改动 `docs/roadmaps/analysis-capability-supremacy-roadmap.md`（WI2 `[x]` 保持，且该文件已有他人未提交改动），也不得把 `unknown=52963` 的覆盖门描述为「通过」；`--verify-convergence` 的 exit 0 只证明归因配对与 `unexplained=0`，不是 coverage green。
