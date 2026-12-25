---
status: active
mission: requirements-traceability
work-item: M2-WI6
verify: [test, typecheck, doc-hygiene]
---

# 2026-12-25-1115-wi6-human-confirmation-plan M2-WI6 人类确认（T3）

> Source: roadmap `docs/roadmaps/requirements-traceability-roadmap.md` M2-WI6（deps: WI1 ✅ WI5 ✅，均已交付）
> Related: `docs/design/requirements-traceability-design.md` §5.3（T3 契约权威）、`docs/design/knowledge-surface-epistemics.md`、`docs/design/nop-platform-knowledge-governance-design.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`、`tools/knowledge-query/src/record-decision.ts`（类型/编码参照，非写路径）

## Current Baseline

- WI1 已交付：`logicalKey` 元数据/不可变/版本解析器（`resolveRequirementVersion`）与 `requirementKey` 查询；WI5 已交付：`acceptanceRefs` 元数据（T3 的 scope 分母来源）。WI4 已交付 `verification` 字段。
- `decision-record-v1` 决策记录（`src/decision-records.ts`、`record-decision.ts` CLI）已存在：`<key>: <JSON>` 确定性 body、`derived-from` 链接、`provenance.sourcePath` 命名空间区分——作为确认对象的类型/编码参照；其 CLI 不校验调用者身份，不构成 T3 写路径。
- blob 存储与 `evidence.ts` 既有（T3 `attestation` 审批产物字节与 `evidence[]` 校验复用）。
- `traceability` 响应现状：`requirementKey?`/`versionState`/`coverage`/`verification`/`acceptanceRefs?`；gaps 行集已携带 `reviewState`/`confirmationState`（WI1 落地的诚实缺省 `"unconfirmed"`，本 WI 接管）。
- 测试：`tests/decision-records.test.ts`、`tests/producers.test.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts` 绿；typecheck、`npm run check:docs` 绿。
- 缺口：无专用确认契约（T3）；无 `confirmation`/`reviewState` 查询字段；无受限摄入 CLI（设计 §1.4 T3 行）。

## Goals

- 按 §5.3 T3 契约：
  1. **`confirmation-v1` 决策对象**（`type=decision`，不进 `knowledge-report-v1 judgments[]`）：封闭字段（`record-format`/`logicalKey`/`targetObjectId`/`targetContentHash`/`acRefs`/`verdict ∈ confirm|reject|revoke`/`actor: "human:<id>"`/`rationale`/`observedAt`/`evidence[]`/`attestation`）与确定性派生（`title = "confirmation :: " + targetObjectId + " :: " + normalizedAcRefs.join(",")`、`status = "accepted"`、`provenance.sourcePath = "confirmation:" + authority`（authority 取目标 logicalKey 的 authority，无 key → `unversioned`）、`capturedAt = observedAt`、`links` 含 `derived-from → targetObjectId`、`contentHash = sha256(canonicalJson({...}))` 按契约字段集）；`acRefs` 规范化（省略或 `["*"]` → `["*"]`；`[]` 拒绝；`*` 不与其他混用；其余去重 UTF-8 排序）；`logicalKey` 摄入规则（目标有 key 必须相等；目标无 key 必须省略/null，body 统一写 null）；`attestation` 语法 `^[A-Za-z0-9._-]+:[A-Za-z0-9._:-]+:[0-9a-f]{64}$` 且其 `<sha256>` 必须等于 blob 存储中存在的审批产物字节哈希；目标声明了 `acceptanceRefs` 时 `acRefs`（除 `*`）必须为其子集，含未声明 ref → 拒绝 `reason:"unknown-acceptance-ref"`。
  2. **重复与取代**：同内容重复摄入 dedupe 无操作；不同 `rationale`/`observedAt` 产生不同对象；再次确认同目标/scope 通过追加新记录并写 `supersedes` 指向被取代旧确认。
  3. **有效裁决与 scope 计算**：scope 分母 = 目标 `acceptanceRefs`（无则需求级 `*`）；候选/取代排除/`(observedAt, objectId)` 升序取最后；`revoke` 撤销、`reject` 否决；同 scope 同 `observedAt` 不同 verdict 未被取代 → 冲突；`latest` 列表按契约；`confirmation.state ∈ confirmed|partial|unconfirmed|conflict`（冲突优先）+ `confirmedRefs`/`unconfirmedRefs`/`conflicts[]`；`reviewState ∈ current|pending-review|unconfirmed|conflict` 按契约推导（pending-review 需要 supersedes 可达的更早 accepted 版本曾有有效确认）。
  4. **查询响应**：`traceability` 增加 `confirmation` 对象（§5.3(5) 形状）与 `reviewState`；`traceabilityGaps.requirements[]` 行的 `reviewState`/`confirmationState` 由本 WI 接管真实推导（替换 WI1 的 `unconfirmed` 缺省）；治理报告行同字段。
  5. **受限摄入 CLI `ingest-confirmations`**（唯一新增 CLI，只写 `confirmation-v1`，不提供查询/推导）：校验全部字段与规范化、`actor: human:` 前缀、`attestation` 审批产物字节已入 blob、manual 覆盖时 `evidence` 非空、`producer` 在操作者配置的受信任 allowlist 内；任一不满足拒绝该条并报告原因；KMS 查询面（canonical/MCP//v1）不提供任何确认写入口。
- 信任边界如实声明：`actor`/`attestation` 真实性由来源评审流程/CI 凭证保证，KMS 不认证人类身份；拥有本机 shell 的代理伪造受信任生产者凭证仍可写入是明确记录的残余风险。
- owner 文档同变更更新（四个：governance-design、knowledge-surface-epistemics、knowledge-query、api-response-conventions）；`npm run check:docs` 通过。

## Non-Goals

- 不建 `verified.lock`/冻结基线文件/第二状态表；不给查询面加写入口；不改 `record-decision.ts`/`ingest-knowledge-report.ts` 既有 CLI（它们不是 T3 写路径）。
- 不做人类身份认证；不新增缺口枚举值（确认结论走查询字段，不进 gaps 封闭集）。

## Task Route

- Type: `app-layer design change`
- Owner Docs: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`（契约权威：`docs/design/requirements-traceability-design.md` §5.3）
- Skill Selection Basis: none apply（TypeScript 实现与单测；CLI 为仓库既有模式的新增）。

## Infrastructure And Config Prereqs

- Node ≥ 25、pnpm；无外部服务。依赖已安装于 worktree。
- `ingest-confirmations` CLI 的受信任 producer allowlist 来自操作者配置（默认空 = 全部拒绝，诚实缺省）。
- Verification key bindings：
  - `test`（scoped）→ `node --test tools/knowledge-query/tests/traceability.test.ts tools/knowledge-query/tests/traceability-api.test.ts tools/knowledge-query/tests/producers.test.ts tools/knowledge-query/tests/decision-records.test.ts tools/knowledge-query/tests/mcp.test.ts tools/knowledge-query/tests/cli.test.ts tools/knowledge-query/tests/confirmations.test.ts tools/knowledge-query/tests/confirmations-cli.test.ts tools/knowledge-query/tests/governance-report.test.ts`（收尾实际清单：新增 confirmations/confirmations-cli/governance-report 三个测试文件）；收尾全包 `pnpm -C tools/knowledge-query test`
  - `typecheck` → `pnpm -C tools/knowledge-query run typecheck`
  - `doc-hygiene` → `npm run check:docs`

## Phase 1 — confirmation-v1 对象契约与受限摄入 CLI

Targets: `tools/knowledge-query/src/knowledge-objects.ts`（或新 `src/confirmations.ts` 编码/校验模块）、`tools/knowledge-query/src/cli.ts`（`ingest-confirmations`）、`tools/knowledge-query/src/blobs.ts`、对应新测试文件 + `tests/cli.test.ts`
Skill: none

  - Decision（审查意见采纳）：`ingest-confirmations` 为独立入口文件 `src/ingest-confirmations.ts`（沿用 `record-decision.ts`/`ingest-*.ts` 先例）；`src/cli.ts` 仅作为 parseArgs/isEntrypoint/runMain 工具库复用，不改其职责。

- [x] Add：`confirmation-v1` 编码/校验模块——封闭字段、acRefs/actor/attestation/verdict 校验与规范化、确定性派生（title/status/provenance/body/contentHash）、`derived-from` 链接、同内容 dedupe、`supersedes` 追加写、目标 acceptanceRefs 子集校验（`unknown-acceptance-ref`）。
- [x] Add：受限摄入 CLI `ingest-confirmations`——受信任 producer allowlist（默认空拒绝）、attestation 审批产物 blob 存在校验、manual 覆盖 evidence 非空、逐条拒绝并报告原因、成功写入 `confirmation-v1`；不提供任何查询/推导输出。
- [x] Proof：单测——字段封闭集与各拒绝分支（actor 非 human:、attestation 语法/字节缺失、acRefs 各非法形态、unknown-acceptance-ref、logicalKey 三态规则）；确定性身份快照；dedupe；supersedes 追加；manual 无 evidence 拒绝；allowlist 空 = 全拒。
- [x] Proof：`node --test`（Phase 1 相关测试文件）exit=0；`pnpm -C tools/knowledge-query run typecheck` exit=0。

Exit Criteria:

- [x] 确认对象契约完整可写，唯一写入口是受限 CLI，查询面无写入口。
- [x] 信任边界（残余风险）在 CLI 帮助文本/owner 文档如实声明。

## Phase 2 — 确认推导、查询响应与 gaps 行集接管

Targets: `tools/knowledge-query/src/traceability.ts`、`tools/knowledge-query/src/http.ts`、`tools/knowledge-query/src/openapi.ts`、`tools/knowledge-query/src/governance-report.ts`、`tests/traceability.test.ts`、`tests/traceability-api.test.ts`、`tests/mcp.test.ts`、`tests/governance-report.test.ts`
Skill: none

- [x] Add：有效裁决/scope 推导（取代排除、`(observedAt, objectId)` 排序、revoke/reject 语义、同 observedAt 不同 verdict 冲突）；`confirmation.state`/`confirmedRefs`/`unconfirmedRefs`/`conflicts[]`/`latest`；`reviewState` 四值推导（含 pending-review 的 supersedes 可达历史确认检查）。
- [x] Add：`traceability` 响应 `confirmation` + `reviewState` 字段（OpenAPI/MCP 同源加法）；gaps 行集与治理报告行的 `reviewState`/`confirmationState` 接管真实推导（替换 `"unconfirmed"` 常量缺省）。
- [x] Proof：单测——confirmed/partial/unconfirmed/conflict 四态；`*` 与具体 ref 混合 scope；revoke/reject 排序；冲突优先；pending-review 触发与不触发；latest 列表；行集字段与治理报告行形状；既有键集断言加法更新。
- [x] Proof：`node --test`（Phase 2 相关测试文件）exit=0；随后全包 `pnpm -C tools/knowledge-query test` exit=0；`npm run check:docs` exit=0。

Exit Criteria:

- [x] 确认状态全部由查询推导，无第二状态面；冲突显式可见。
- [x] `coverage.verified` 永不被解释为确认；schema 单一来源派生。

## Phase 3 — owner 文档同变更与信任边界登记

Targets: `docs/design/nop-platform-knowledge-governance-design.md`、`docs/design/knowledge-surface-epistemics.md`、`docs/architecture/knowledge-query.md`、`docs/architecture/api-response-conventions.md`
Skill: none

- [x] Add：四个 owner 文档同变更更新——confirmation-v1 对象契约、`ingest-confirmations` CLI 登记（唯一新增 CLI 例外）、`confirmation`/`reviewState` 查询契约与推导规则、AI 权限边界（查询面无确认写入口）、残余信任风险声明（KMS 不认证人类身份）；api-response-conventions 登记新错误/拒绝原因字段（如有）。
- [x] Proof：`npm run check:docs` exit=0；文档为 current-tense、无历史叙述（`tools/check-doc-timeliness.mjs` 纳入 pre-commit）。

Exit Criteria:

- [x] 四 owner 文档与实现同变更、契约一致、信任边界如实。
- [x] doc 门禁与全包回归通过。

## Execution

- Executor: wi6-executor

## Draft Review Record

- dispatch review #review-20261225-wi6-human-confirmation-1-d6b3a914 to wi6-draft-reviewer
- 2026-12-25：iteration 1，共识 pass #review-20261225-wi6-human-confirmation-1-d6b3a914
  - 审查意见：T3 六条款 1:1 覆盖、WI1/WI5 前置已核实、四 owner 文档齐备；无阻塞项。两条非阻塞建议已并入（`ingest-confirmations.ts` 独立入口；`test` 绑定须在写最终 pass 行前更新为实际清单）。

## Verification

- payload e1037942de73a1fbfa6b1e1b299fa811d7dad6347841b3269136d6586919016d base=854a6b53732ddb068d2fe9cf33cd33d5ca09d4f8 paths=["docs/architecture/api-response-conventions.md","docs/architecture/knowledge-query.md","docs/design/knowledge-surface-epistemics.md","docs/design/nop-platform-knowledge-governance-design.md","docs/logs/2026/12-25.md","docs/plans/requirements-traceability/2026-12-25-1115-wi6-human-confirmation-plan.md","docs/roadmaps/requirements-traceability-roadmap.md","tools/knowledge-query/src/confirmations.ts","tools/knowledge-query/src/governance-report.ts","tools/knowledge-query/src/http.ts","tools/knowledge-query/src/ingest-confirmations.ts","tools/knowledge-query/src/openapi.ts","tools/knowledge-query/src/traceability.ts","tools/knowledge-query/tests/confirmations-cli.test.ts","tools/knowledge-query/tests/confirmations.test.ts","tools/knowledge-query/tests/traceability-api.test.ts"]
- pass test 20261225-wi6-exec exit=0 payload=e1037942de73a1fbfa6b1e1b299fa811d7dad6347841b3269136d6586919016d
  post-closure-audit rework rerun (per-scope supersedes exclusion + any-observedAt conflict window in src/confirmations.ts; three new §5.3(3) regression tests in tests/confirmations.test.ts): `node --test tools/knowledge-query/tests/{confirmations,confirmations-cli,traceability,traceability-api,governance-report,mcp}.test.ts` — 94 tests, 94 pass, 0 fail (exit 0); then full package `pnpm -C tools/knowledge-query test` — 850 tests, 839 pass / 11 skipped / 0 fail (exit 0); tests/confirmations.test.ts now 18 tests, tests/confirmations-cli.test.ts 5; coverage: §5.3 contract branches, deterministic identity, dedupe, per-scope supersedes, allowlist default, four confirmation states, conflict at any observedAt, latest list, reviewState (incl. pending-review trigger), gaps/report row takeover. Initial execution under 20261225-wi6-exec: scoped 9-file binding 127/127 exit 0, full package 847 tests / 836 pass / 11 skipped exit 0.
- pass typecheck 20261225-wi6-exec exit=0 payload=e1037942de73a1fbfa6b1e1b299fa811d7dad6347841b3269136d6586919016d
  `pnpm -C tools/knowledge-query run typecheck` (tsc --noEmit) exit 0 (rerun after the audit rework; the initial execution under 20261225-wi6-exec also exited 0).
- pass doc-hygiene 20261225-wi6-exec exit=0 payload=e1037942de73a1fbfa6b1e1b299fa811d7dad6347841b3269136d6586919016d
  `npm run check:docs` (check-doc-references + check-doc-timeliness + check-docs-garbled) exit 0 (rerun after reconciling the docs/logs/2026/12-25.md adjudication wording with the contract reading; four owner docs updated in the same change, current-tense).
## Closure

- dispatch audit #audit-20261225-wi6-human-confirmation-2-8c20d9bc to wi6-closure-auditor
- accepted #audit-20261225-wi6-human-confirmation-2-8c20d9bc Round-1 §5.3(3) findings fixed and re-verified: per-scope supersedes exclusion (incl. fully-covered retirement) and any-observedAt conflict window match the contract, pinned by 3 new regression tests (confirmations 18/18, typecheck 0, payload 16 paths clean) payload=e1037942de73a1fbfa6b1e1b299fa811d7dad6347841b3269136d6586919016d ownership=whole-files

## Deferred But Adjudicated
