# 2026-12-27 — Consensus A2：141/142 上游修复后的归因重基线与 roadmap 状态裁决

> 独立裁决者：consensus-a2（fresh session，read-only 核对，不修改任何生产/工具/roadmap/归因文件；本文件为唯一写入）。
> 上游依据：`docs/discussions/2026-12-27-2000-dual-agent-consensus-upstream-fix.md`、独立裁决 `2026-12-27-1935-consensus-a{,-b}-upstream-fix-decision.md`。
> 实测依据：`_tmp/upstream/consistency.json`（fresh `check-model-consistency`）、`tools/data/convergence-attribution.json`（旧基线 `runId=ca-40652f1cdd4a4bde`，`attributionHash=ba9f164ebc821ab49dd3f84db9abb777b7718561cfca76263c7fd2b66ed6be50`）、`tools/check-coverage.mjs`、`tools/check-roadmap-consistency.mjs`、`docs/roadmaps/erp-analysis-convergence-roadmap.md`、`docs/roadmaps/analysis-capability-supremacy-roadmap.md`、`docs/architecture/knowledge-query.md` §Coverage gate、`docs/context/ai-autonomy-policy.md` §Protected Areas。

## 裁决摘要

**同意方案 (a)，但必须连带重基线测试夹具与历史记录；WI10 继续保持 `- [ ]`。** 归因登记表不是 `analyzed/` 产物，不受 `research-only` 管线再生成约束；它是确定性、可复核的证据台账，但 WI2 的 plan 与 `validateAttribution` 钉死了其 schema 与 **1:1 实例配对**契约。因此既不保留 142 条过期发现（导致 fail-loud exit 2），也不能靠放宽检查器或把缺陷洗成 `strategy`/`declared-policy` 来“修绿”，而要用本次 fresh 实跑的全部 1 条真实问题重生成 `tools/data/convergence-attribution.json`，并把旧 142 条基线作为历史事实留在 `docs/logs/2026/12-27.md`（或本仓 dated analysis/discussion note），**不在 normative 文档写 changelog/历史叙事**。

## (a) `tools/data/convergence-attribution.json` 的重基线规格

1. **目标内容**：`schema: "convergence-attribution-v1"` 保持不变；`keys` 恰 1 项、`findings` 恰 1 项，全部 `erp-defect-awaiting-fix` / `epistemic: "measured"`。
   - 唯一 live problem 实测（`_tmp/upstream/consistency.json`）：`error=0 warn=1 info=3954`，`check=MC-06`，`code=fsm-state-value-not-in-dict`，message `state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml: state "APPROVED" value "APPROVED" (string) is not an option of dict "erp-prj/project-status" [DRAFT, OPEN, ON_HOLD, COMPLETED, CANCELLED]`。
   - `fingerprint()` / `validateAttribution` 要求的 `instance` 键集合（可从旧 142 条记录中逐字继承该唯一 finding，已验证与 live problem 精确配对）：
     `{"file":"state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml","entity":"app.erp.prj.dao.entity.ErpPrjProjectSettlement","field":"docStatus","dict":"erp-prj/project-status","state":"APPROVED","value":"APPROVED"}`。
   - `counts` 改为 `error: 0, warn: 1, problems: 1, keys: 1, attributed: 1, unexplained: 0, erpDefectsAwaitingFix: 1, toolFalsePositive: 0, strategy: 0, declaredPolicy: 0`。
   - `keys[0]`：`count: 1`，`category: "erp-defect-awaiting-fix"`，`epistemic: "measured"`；证据至少包含
     `erp:state-machines/generated/ErpPrjProjectSettlementDocumentStateMachine.fsm.xml:3`、
     `erp:module-projects/erp-prj-meta/src/main/resources/_vfs/dict/erp-prj/project-status.dict.yaml`、
     `erp:module-projects/model/app-erp-projects.orm.xml:31-37`、
     `erp:tools/state-machine-axis-map.json:12`、
     `analyzed/erp-orm/indexes.json`。
     注意旧 finding 的证据里含 `erp:module-common-service/src/main/resources/_vfs/dict/erp/doc-status.dict.yaml:9` 与 `erp:tools/extract-state-machines.mjs:181`，那是 142 条批次里 100 条生成器误归属的口径；重基线时应换成真实 `erp-prj/project-status` 字典与 ORM 共享字典 6 实体证据（证据格式须满足 `tools/tests/check-coverage.test.mjs` 的 `^(erp:|analyzed\/|tools\/)` 约束），rationale 明确写「已记录的业务字典漂移，待人工业务裁决；KMS 不得静默豁免」。
   - `runId`：重新计算为 `ca-` + 新记录规范 JSON SHA-256 前缀（勿沿用 `ca-40652f1cdd4a4bde`）；`attributionHash` 必须等于 `computeAttributionHash(record)` 即 `sha256(canonicalJson({keys, findings}))`，按上述最终 keys/findings 由工具计算写入，禁止手填或复用旧哈希 `ba9f164e...`。确定性重跑不改则哈希稳定。

2. **历史保存**：把旧基线 `runId=ca-40652f1cdd4a4bde` / `attributionHash=ba9f164e...` / `error=38 warn=104 problems=142`（5 keys，142 `erp-defect-awaiting-fix`；141 条经双 agent 共识在上游修复，1 条保留）作为**历史事实**追加到 `docs/logs/2026/12-27.md` 顶部（reverse chronological），或建 dated `docs/analysis/2026-12-27-*-attribution-rebaseline.md` 并保留旧 JSON 快照（如 `docs/logs/2026/12-27-*-attribution-142.json`）。禁止在 `docs/architecture/knowledge-query.md`、`docs/context/*`、`docs/age-guides/*` 等 normative 文档加「2026-12-27 从 142 降到 1」之类 dated changelog（`docs/context/ai-autonomy-policy.md` 与 `tools/check-doc-timeliness.mjs` 纪律）。

3. **连带更新（否则 CI 回归失败）**：`tools/tests/check-coverage.test.mjs` 第 162–212、242–256 行硬编码了 142 / 5 keys / `38 error` / `104 warn` / `142 erpDefectsAwaitingFix` 与 `attributionHash`，须同步断言新 1 条基线（保留负例夹具与 `stale tick exit 1` 断言）。`docs/plans/analysis-capability-supremacy/2026-12-27-1200-m1-wi2-coverage-gate-plan.md` 的 `## Closure` / Verification 段属历史已接收计划回执与 `commit-plan.mjs` 载荷，**不要回写改写历史回执**；若需说明重基线，用 log/discussion 指针承接。`docs/roadmaps/analysis-capability-supremacy-roadmap.md` M1-WI2 `[x]` 保持不变（WI2 交付的是覆盖门与归因纪律，交付事实未变；不因上游修复而回退勾选）。

4. **保护区域核对**：`analyzed/` 未写（本次由上游 ERP 修复后经既有 pipeline 重摄入，非直改）；`state.yaml` / `PIPELINE_ID` / `golden-legacy.json` 未触碰；`tools/data/convergence-attribution.json` 不是 `analyzed/` 也不是 wire contract，属于 WI2 plan 钉死的确定性归因台账，按 1:1 契约重基线是诚实维护而非越权。

## (b) WI10 状态裁决：保持 `- [ ]`，不得勾选

- `docs/roadmaps/erp-analysis-convergence-roadmap.md` WI10 的验收条件是「零未解释问题（按本文件「问题定义」逐类计数为 0），且深度问题集全部通过」。按问题定义第 2 条，**未解释的 `warn`** 才算问题；当前这条 `warn` 已被归因（`unexplained=0`），但按第 2 条的诚实语义与 roadmap `Cross-Cutting`「不静默关闭」、以及 `docs/architecture/knowledge-query.md:931`「entries categorized `erp-defect-awaiting-fix` remain genuine upstream defects and must never be reported as zero unexplained problems or used to tick a convergence work item whose acceptance requires zero problems」，这是**1 条真实未解决的上游业务缺陷**（`erp-defect-awaiting-fix=1`），且待人工业务裁决（上游 `ask-first` 保护区 ORM/共享字典 6 实体）尚未落地。
- `tools/check-roadmap-consistency.mjs` `judge()` 明确：`liveClean = strictGate === 'pass' && violations.length === 0 && unexplained === 0 && problems === 0 && defects === 0`。当前 `problems=1, defects=1, strictGate=fail`（`unknown≈52,963–52,965`），即使勾选也只会触发 `stale-ticked-convergence-claim` exit 1；保持 `- [ ]` 才是 `verdict.consistent=true` / exit 0 的唯一诚实状态。
- 建议把 WI10 行内的「重开原因」文字更新为**现在时事实**（不作为历史叙事）：141/142 已在上游修复，剩余 1 条 `MC-06/fsm-state-value-not-in-dict` `ErpPrjProjectSettlementDocumentStateMachine` `APPROVED` 属业务字典漂移，待人工裁决；归因指针指向重基线后的 registry 与共识讨论。仅改本行，不改 checkbox。
- `docs/roadmaps/analysis-capability-supremacy-roadmap.md` WI2 `[x]` 不变；`docs/roadmaps/README.md` 等其他共享 roadmap 不触碰。

## (c) 验证命令与期望输出

以下命令全部在 `/Volumes/data2/app/nop-app-kms` 运行（重基线后）：

1. `node tools/convergence.mjs --consistency _tmp/upstream/consistency.json --attributed _tmp/wi2/attributed.json --json`
   期望：`{"error":0,"warn":1,"info":3954,"problems":1,"attributed":1,"unexplained":0,"deepQuestionsFailed":null,"exitCode":0,"unexplainedKeys":[]}`，exit 0。
   （`_tmp/wi2/attributed.json` 仍覆盖 5 个 key，包含 `MC-06/fsm-state-value-not-in-dict`；若改由 registry keys 生成则数组为 `["MC-06/fsm-state-value-not-in-dict"]`，结论相同。）
2. `node tools/check-coverage.mjs --verify-convergence --attribution tools/data/convergence-attribution.json --consistency _tmp/upstream/consistency.json --out _tmp/a2/convergence-check.json`
   期望 exit 0；`convergence` 同上；`attribution`: `schema="convergence-attribution-v1"`, `keys=1`, `findings=1`, `byCategory={"tool-false-positive":0,"strategy":0,"declared-policy":0,"erp-defect-awaiting-fix":1}`, `erpDefectsAwaitingFix=1`, `attributionHash` 与文件一致；`strictGate="fail"`, `gateStatus="violations-recorded"`（反映 `unknown>0`，不得洗绿）。不带 `--attribution` 的 CI 命令 `node tools/check-coverage.mjs --verify-convergence --out _tmp/wi2/convergence-check.json` 同样应 exit 0 且 `erpDefectsAwaitingFix=1`。
3. `node tools/check-roadmap-consistency.mjs --roadmap docs/roadmaps/erp-analysis-convergence-roadmap.md --coverage _tmp/wi2/coverage.json --json`（或按 CI 用 `.github/workflows/proof-checks.yml` 原命令）
   期望 exit 0；`convergence.error=0, warn=1, problems=1, attributed=1, unexplained=0`；`erpDefectsAwaitingFix=1`；`claims[0].checked=false`；`verdict={"consistent":true,"liveClean":false,"problemsFound":[]}`。**当前实测**（重基线前）该命令 fail-loud exit 2：`check-roadmap-consistency: CoverageError: attribution record has 142 findings for 1 problems`（`tools/check-coverage.mjs:189`）。
4. `node --test tools/tests/check-coverage.test.mjs`：全 pass（同步新 1 条夹具后）；`npm run check:coverage`（`--gate-status`）如实记录 `strictGate=fail`、`unknown>0` 且 exit 0；`npm run check:proofs`、`npm run check:docs` exit 0；`node tools/plan-status.mjs --roadmap docs/roadmaps/analysis-capability-supremacy-roadmap.md` 仍 19/19 COMPLETE。
5. 直接核验 1:1：`node --input-type=module -e 'import {readJson,verifyConvergence} from "./tools/check-coverage.mjs"; const mc=readJson("_tmp/upstream/consistency.json","mc"); console.log(verifyConvergence({consistency:mc,attributionFile:"tools/data/convergence-attribution.json"}).attribution);'` 应不抛错并输出 `findings:1, erpDefectsAwaitingFix:1`。

## 明确禁止（laundering 清单）

- **不得删除、降级或静默豁免**剩余 `MC-06/fsm-state-value-not-in-dict` warn；不得扩大 `erp-prj/project-status` 或 `erp/doc-status` 字典来吸收 `APPROVED`（上游 `model/*.orm.xml` 是 `ask-first` 保护区，且会污染共享字典 6 实体的语义域，见共识讨论 §2）；不得改 KMS 检查器阈值/豁免表或 `convergence.mjs` 的问题定义。
- **不得编辑 `tools/check-coverage.mjs` / `tools/check-roadmap-consistency.mjs` 的 `validateAttribution`、`fingerprint`、`judge` 来放宽 1:1 配对或 `liveClean` 条件**，也不得在 `check-coverage.test.mjs` 里弱化断言来绕过失败。
- **不得把 1 条 `erp-defect-awaiting-fix` 改标为 `strategy` / `declared-policy` / `tool-false-positive`**；归因只说明“已解释”，不说明“已修复”。
- **不得宣称“零真实问题”或勾选 WI10**；`unexplained=0` 与 `convergence.mjs exit 0` 只证明台账配对封闭，不是缺陷清零。
- **不得把 142 条旧发现留在 `tools/data/convergence-attribution.json`**，也不得直接 `rm` 旧记录而不在 `docs/logs/2026/12-27.md` 或 dated note 保存历史指针；不得在 normative 文档写 dated changelog。
- **不得写 `analyzed/`、`state.yaml`、`PIPELINE_ID` wire contract、`golden-legacy.json`**，不得借重基线改三冻结夹具。

## 结论

重基线 = 新 `convergence-attribution-v1` 1:1 对应 live `error=0 warn=1 info=3954`，1 条仍为 `erp-defect-awaiting-fix`；旧 142 条历史入 log/dated note；同步 `check-coverage.test.mjs`；WI10 保持未勾选并更新行内现在时指针；`analysis-capability-supremacy` WI2 保持 `[x]`；按 (c) 的命令证明「归因封闭但缺陷未清零、覆盖门诚实 `fail`」。
