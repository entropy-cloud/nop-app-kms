---
status: active
mission: analysis-capability-supremacy
work-item: M8-WI27
verify: [runtime-rejudge, gate-approved, harness13-tests, adjudication, doc-checks, plan-status-check]
---

# M8-WI27 真值重判与 ①③ 状态迁移收口

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` WI27（M8；deps WI26；Autonomy: plan-first）。
> Related: `docs/plans/analysis-capability-supremacy/2026-12-28-0730-m8-wi26-entropy-harness-plan.md`（WI26，已交付 commit `264facad`）、`docs/design/fsm-proof-toolchain.md` §2/§5、`tools/fsm-lib/runtime-real-gate.mjs`、`tools/supremacy-adjudication.mjs`。
> Owner docs: `docs/design/fsm-proof-toolchain.md`（差分登记与契约权威）、`docs/architecture/analysis-benchmark.md`（裁决报告 schema）。

## Current Baseline

- 2026-12-28 08:30 实测（WI26 交付 commit `264facad89a8b36cab9205acd9bd76ff1966094d` 之后）：roadmap WI26 已勾选，M8 仅剩本 WI27。
- WI26 真值输入（KMS `_tmp/wi23/traces/`，scratch，只读）：109 文件 = 107 `*.trace.json` + `load-snapshot.json` + `manifest.json`；`manifest.json` sha256 `9761c57c457d85d9149c3109c8e2c30c6267edd8ccc187e9d4ee9dfcc9fcc5e2`、`load-snapshot.json` sha256 `70793723bb044d91623003c701842dca6d9d9e4626ad995c2426683e087eaef4`。manifest 封闭 12 键；`entropyHead=bbcbc15812bfdd4e4501972b565f3dd815f7df0b`、`entropyBase=5b0e96ca2489a6df411fd9bd87d782e1d67149e2`、`erpCommit=88f2921c40bf115e1212ea0d5f2f86da975d6740`、`loadFailures=[]`。实测：models=107 / snapshots=424 / steps=2364；expectedKind 分布 transition 519 / ignored 0 / guard-error 3 / error:no-transition-for-event 1735 / error:undefined-state 0 / error:unknown-state-value 107；`guardEvalResult` 未注入；六类外唯一格 `sal-approval.fsm.xml` `UNSUBMITTED`×`submit`（空绑定 `<invoke>` 动作异常）不进 steps（唯一省略格）。
- WI26 `## Verification` 已记录 smoke：`loadDiff` 真语料快照 **107/107 proved**；107 个 `stepDiff` 全部 **proved**。但该 smoke 未形成提交内、可复算的权威台账——本 WI 必须用 `runtime-load-diff` / `runtime-step-diff` 重新产出并落账。
- `tools/fsm-lib/runtime-real-gate.mjs` 现缺陷：`MANIFEST_KEYS` 仅 5 键 `{schema,xdef,corpusDir,loadSnapshot,stepTraces}` 且 `assertClosed` 要求每个值为非空字符串 → 读 12 键、`stepTraces` 为数组的真实 manifest 必抛 closed-key violation。marker 已在（`_tmp/wi23/approval.marker` 六键、approvedBy=user）→ 缺省路径当前得到 `gate: approved-no-traces`、`traces: invalid: trace manifest closed-key violation: ...`、`verdict: skipped(reason=non-projectable)`、boundary `harness-pending/harness-pending`、exit 0。WI26 `## Deferred But Adjudicated` 已把此归 WI27。
- 差分登记（`docs/design/fsm-proof-toolchain.md`）①③ 两行当前 `harness-pending`；同节「①③ 登记状态纪律：本 WI 不把…本仓未运行 Java harness…状态保持 harness-pending」为 WI23 时期文字，WI26 落仓 harness 后已过时（本 WI 一并改成现在时事实）。② 完整差分 仍 `harness-pending`（不在本 WI 迁移范围）。
- 裁决报告当前当值 `docs/analysis/2026-12-28-wi25-supremacy-adjudication.json`（WI25 产出，runId `adj-2b94abced12495f2`、sourceHead 0d3792d、supremacyClaim=adjudicated-gated、deepAudit.receiptId=#audit-wi25-...）：M4 `gated-pending`、pending `['harness-1-3-ask-first']`、pendingRegister 8 条；`--strict` exit 1（M2/M3/M4 gated-pending）。`tools/supremacy-adjudication.mjs` 的 M4 measured.harness13 仍写「gated behind ask-first」。
- 测试现状：`node --test tools/tests/supremacy-adjudication.test.mjs` 4 pass；`node --test tools/tests/fsm-runtime-real-truth.test.mjs` 10 pass；`WI23_TRACE_REQUIRED=1 node --test tools/tests/fsm-harness-trace-contract.test.mjs` 7 pass。gate 只有未批准/畸形 marker 用例，无 approved-path 真值断言。
- 工作树保护面：2026-12-28 08:30 `git status --short` 37 行 md5 `5708257e50de6f67cb84bf63e822ffef`；全部是并行会话改动（kms-search UI、kms-ingest CPU-spin、tools/data 其他面）——本 WI 不触碰、不收编、不 stage。`_tmp/` gitignored。

## Goals

- 以 WI26 真值为唯一输入，用 `runtime-load-diff` / `runtime-step-diff` 重判 ①③，产出提交内、确定性、可复算的 **真值重判台账**：装载 107/107、逐 model step 全量、六类逐类对账、差异逐条归因（report 级：每条非 proved trace 记一条 witness；stepDiff 每 trace 至多输出首个 witness，不伪造逐格枚举；无差异则 `differences: []`），结论落到 `docs/logs/2026/12-28.md`。
- 修好 `tools/fsm-lib/runtime-real-gate.mjs` 的 manifest 读取/校验，使默认 marker+真值路径得到 `gate: approved`、`verdict: proved`、boundary `load/step = differential-green`。
- 按转移纪律把差分登记表 ①③ 从 `harness-pending` 迁到 `differential-green|differential-divergent`（真实结果为准），指针列回填可复算证据与日志条目，并把过时的状态纪律文字改成现在时事实。
- 同步 `analysis-supremacy-adjudication-v1`：M4 以 ①③ 裁决面为据转 `adjudicated`、关闭 `harness-1-3-ask-first` 并生成新当值报告；保留旧报告为历史，不重写。`--verify` 复算通过。

## Non-Goals

- 不重采集/不改写 WI26 真值（`_tmp/wi23/traces/`、entropy worktree、erp 语料均为只读）；不重跑 mvn。
- 不扩六类封闭集、不改 `runtime-trace-v1` / `runtime-load-diff-v1` / `runtime-step-diff-v1` 的既有键与判定语义；不把六类外动作异常格伪造为 proved/violated。
- 不迁移 ② 完整差分 或 ④–⑨ 任何行的状态（仍 `harness-pending`）；不改 M1–M3、M5–M7 的 measured/evidence；不动 WI25 已交付报告 `docs/analysis/2026-12-28-wi25-supremacy-adjudication.json`。
- 不改 `docs/plans/...wi26...`（已完成并提交）；不改 `_tmp/wi23/approval.marker`、不改 roadmap WI26 的勾选状态。
- 不触碰工作树里 37 行并行会话改动；不写 `analyzed/`；不改冻结夹具、`tools/data/dsl-semantic-view/`、`tools/data/benchmark-snapshots/`。
- 不宣称「全面超过」；语言纪律照 WI25（`supremacyClaim` 封闭集只有 not-claimable|adjudicated-gated，pending 非空时逐条列 pendingRegister）。

## Task Route

- Type: 真值重判/契约消费 + gate 读面修复 + 登记迁移 + 裁决报告同步（涉及 contract/data 面，plan-first；无需 ask-first）。
- Owner docs: `docs/design/fsm-proof-toolchain.md` §5（差分登记、①③ 状态、manifest 契约）、`docs/architecture/analysis-benchmark.md`（裁决 schema）。
- Consumers: `tools/fsm-lib/runtime-real-gate.mjs`、`tools/supremacy-adjudication.mjs`、`tools/tests/*`。
- Skill: none。

## Infrastructure And Config Prereqs

- 输入（只读，真实产出已存在，缺失即 fail-loud，不静默 skip）：`_tmp/wi23/traces/manifest.json`、`load-snapshot.json`、107 `*.trace.json`；`_tmp/wi23/approval.marker`（六键）。以上为 WI26 产物，gitignored scratch。
- 真实语料：`/Volumes/data2/app/nop-app-erp/state-machines`（107 `.fsm.xml`）与 `/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef`（只读）。erp 现状须仍使 `state-machines` 与 manifest `inputs.models` 哈希一致；不一致按漂移 fail-loud，不重采。
- 所有命令在 KMS 仓根 `/Volumes/data2/app/nop-app-kms` 执行（除非另注）。
- verify 键对应命令（executor 实跑后逐键 `- pass <key> <runId> exit=0` 入 `## Verification`）：
  - `runtime-rejudge`: `node tools/fsm-lib/runtime-truth-rejudge.mjs --traces _tmp/wi23/traces --out tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（生成）与 `... --check tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（复算逐字节一致 exit 0）；并用 `node tools/fsm-lib/runtime-differential-cli.mjs load-diff --corpus /Volumes/data2/app/nop-app-erp/state-machines --xdef /Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef --snapshot _tmp/wi23/traces/load-snapshot.json --strict --out _tmp/wi27/load-diff.json` 作 CLI 面交叉验证。
  - `gate-approved`: `node tools/fsm-lib/runtime-real-gate.mjs --proposal _tmp/wi23/entropy-harness-proposal/ --out _tmp/wi23/runtime-real-gate.json`（默认 marker/traces；exit 0，gate approved、verdict proved、boundary 两维 differential-green；diffs.load + diffs.step 107 条全 proved）。
  - `harness13-tests`: `WI23_TRACE_REQUIRED=1 node --test tools/tests/harness13-truth-rejudge.test.mjs tools/tests/fsm-runtime-real-truth.test.mjs tools/tests/fsm-harness-trace-contract.test.mjs`（exit 0；真实 `_tmp` 依赖照 contract 测试模式：默认无 trace 时可 skip 并打印重建命令，closure 用该 env 跑）。
  - `adjudication`: `node tools/supremacy-adjudication.mjs --out docs/analysis/2026-12-28-wi27-supremacy-adjudication.json --receipt <#audit-wi27-...> --auditor audit-wi27 --revision <pre-receipt runId>`（OQ3，最终当值报告带回执）；`node tools/supremacy-adjudication.mjs --verify docs/analysis/2026-12-28-wi27-supremacy-adjudication.json` exit 0；`node --test tools/tests/supremacy-adjudication.test.mjs` exit 0；`--strict` 仍 exit 1（M2/M3 gated-pending 保留，如实记录）。执行期可先跑无 receipt 版本验证 M4 面（`supremacyClaim=not-claimable` 属预期）；注意 `--verify` 只比 dimensions/pendingRegister/gates（不含 deepAudit/runId），runId 另由测试重算断言。
  - `doc-checks`: `npm run check:docs`。
  - `plan-status-check`: `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0840-m8-wi27-truth-rejudge-plan.md`。
- Outputs（提交内，非 `_tmp`）：`tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`、`docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`。

## Phase 1 — 真值重判驱动、可复算台账与差异归因

Targets: `tools/fsm-lib/runtime-trace-manifest.mjs`（新增，共享 manifest 读取/校验）、`tools/fsm-lib/runtime-truth-rejudge.mjs`（新增）、`tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（新增）、`tools/tests/harness13-truth-rejudge.test.mjs`（新增）
Skill: none

- [x] Decision: 台账采纳新封闭 schema `harness13-truth-rejudge-v1`（写进 owner doc §5）：顶层封闭键 `{schema, runId, manifestSha256, traceCount, scope, loadDiff, stepDiff, kinds, coverage, differences, conclusion}`，无时间戳；`runId = hrj- + sha256(canonicalJson(body 不含 runId))[0:16]`。`scope = {corpusDir, models: 107, note: 'erp state-machines only; nop-entropy 2 + _tmp pilot 2 not in WI26 truth, not rejudged'}`。`loadDiff` 为完整 `runtime-load-diff-v1` 报告原样。`stepDiff` 封闭 `{total, verdict, summary, steps, rows}`：`total=rows.length=107`；`rows` 逐 trace（manifest.stepTraces 顺序）`{trace, runId, verdict, denominator, approx, alias, reason, witness, summary}`；`summary` 按 row 的 verdict 计数 `{total, proved, violated, unprovable, skipped}`；`steps` 为各 row.summary 的 `{total, proved, violated, unprovable, skipped}` 求和；`verdict` 聚合规则：任一 violated→violated，否则任一 unprovable→unprovable，否则任一 skipped→skipped，否则 rows>0 且全 proved→proved，空→skipped。`kinds` 六类各 `{expected, proved}`：expected = trace.steps 的 expectedKind 计数；proved = 对 verdict 为 proved 的 trace 按类累计（非 proved trace 的 steps 不计入 proved，其不确定性由 row.verdict/differences 呈现）。`coverage` 记 `{leafEventCells, recordedCellSteps, probes, outOfVocabularyCells, missingCells[], guardErrorSteps, guardEvalResultInjected, approxOverReports}`；`differences` 对每个非 proved row 记 `{trace, runId, verdict, witness, attribution}`（无则 `[]`；stepDiff 每 trace 至多输出首个 witness，`differences` 如实是 report 级首个 witness，不伪造逐格枚举）；`conclusion = {load, step}` 值域 `differential-green|differential-divergent|harness-pending`，规则：loadDiff.verdict proved→green / violated→divergent / 其他→harness-pending；stepDiff.verdict proved→green / violated→divergent / 其他→harness-pending；且 green 需计数对账成立（`sum(kinds.expected)===steps.total`、`sum(kinds.proved) + 非 proved rows 的 steps === steps.total`），否则降为 harness-pending。
- [x] Add: 新增共享 `tools/fsm-lib/runtime-trace-manifest.mjs`（Phase 1 产出、Phase 2 gate 复用）：导出 `TRACE_MANIFEST_SCHEMA` / `TRACE_MANIFEST_KEYS` / `async readTraceManifest(tracesDir)`。校验：12 键封闭、按类型（非全字符串）；`schema`；`xdef`/`corpusDir` 绝对路径；`loadSnapshot` 非空文件名；`stepTraces` 非空、basename、`.trace.json` 后缀、唯一且 UTF-8 排序、与 traces 目录 `*.trace.json` 集合相等；`sha256` 键集 === `{loadSnapshot} ∪ stepTraces` 且 64-hex、实际文件字节复算一致；`inputs.xdefSha256` 与实际 xdef 复算一致、`inputs.models` 键集 === 当前 corpusDir 递归 `.fsm.xml` 的 corpusRel 集（107）且逐文件复算一致；`loadFailures` 必须 `[]`（非空即拒绝，不得声称 107/107）；`entropyHead`/`erpCommit` 40-hex、`entropyBase === 5b0e96ca2489a6df411fd9bd87d782e1d67149e2`；`mvnCommand` 非空。失败抛错（caller 决定 invalid/skip）；不写任何文件。
- [x] Add: 新增 `tools/fsm-lib/runtime-truth-rejudge.mjs`（`--traces <dir> --out <path>` 生成；`--check <path>` 复算比对 exit 0/1；缺 manifest/真值 fail-loud；`--out analyzed/` 拒写 exit 2；无时间戳、确定性）。它 import 共享 `readTraceManifest`（不重复解析 manifest），对真实 corpus/snapshot 调 `loadDiff`、对 107 个 trace 调 `stepDiff`（同一 truth 函数，不另写判定逻辑），汇总台账。
- [x] Proof: 生成 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`：`loadDiff.verdict=proved` 且 denominator=107、proved=107；107/107 step rows `verdict=proved`，`stepDiff.steps.total=2364` 且 proved=2364、violated=0；`kinds` 与 trace.steps 逐类计数一致（transition 519 / ignored 0 / guard-error 3 / error:no-transition-for-event 1735 / error:undefined-state 0 / error:unknown-state-value 107，和=2364）；`coverage.leafEventCells=2258`、`recordedCellSteps=2257`、`probes=107`、`outOfVocabularyCells=1`、`missingCells=[{trace:'sal-approval.fsm.xml.trace.json',state:'UNSUBMITTED',event:'submit'}]`、`guardErrorSteps=3`、`guardEvalResultInjected=false`；`differences=[]`；`scope.models=107` 且 `scope.note` 记 `nop-entropy 2 + _tmp pilot 2` 未重判；复算同字节（`--check` exit 0，双跑 sha256 相同）。
- [x] Proof: 无差异时 `conclusion` 为 `load: differential-green, step: differential-green`。**边界如实登记，不洗数**：green 只覆盖 WI26 真值契约面（erp 107/107 装载 + 2364/2364 合同内 step）；六类外 1 格（空绑定 `<invoke>` 动作异常）`outOfVocabularyCells=1`，不进 denominator 也不计 proved；3 个 guard-error step 的 `guardEvalResult` 缺省省略 → 对应 report `approx=over`（记 `approxOverReports=3`），属契约允许的 over-approx，不冒充 exact；zero 类（ignored 0、undefined-state 0）记结构性原因（107 模型 `ignoreUnknownTransition=false`；424 states 全叶子、528 edges 全 sibling、无 dangling target）。**语料面**：WI26 真值语料只有 erp 107（`manifest.corpusDir` / `inputs.models`）；原登记行语料口径所列 `nop-entropy` 跟踪面 2 + `_tmp` 试点 2 不在 WI26 语料内、未重判 → WI27 不作 green 主张（保持 `harness-pending`，见 Phase 3）。若重判实测出现 `violated`，结论必须为 `differential-divergent` 且 `differences` 每条带 witness+归因，不得写成 green（以实跑为准）。
- [x] Add: 测试 `tools/tests/harness13-truth-rejudge.test.mjs`（至少）：台账 schema 封闭键/runId 重算确定；真实台账 load/step 全 proved 与 kinds/coverage 计数（逐条对 trace.steps）；`--check` 复算一致、篡改一份副本后 `--check` fail-loud；缺 manifest/缺 trace fail-loud；`--out analyzed/` exit 2。真实 `_tmp` 依赖照 `fsm-harness-trace-contract.test.mjs` 模式：默认无 trace 时 skip 并打印重建命令，`WI23_TRACE_REQUIRED=1` 时缺失即红（closure verify 用 env 跑）；结构/CLI 反例用临时 fixture。既有 `fsm-harness-trace-contract` 7 断言不回归。

Exit Criteria:
- [x] `runtime-rejudge` 实跑 exit 0，台账提交内且 `--check` 复算 exit 0；全部数字入 `## Verification`。
- [x] 无 `violated` 未归因；边界（OOV 1 格、guard-error approx over、erp 107 vs 未重判 4 文件）在台账/owner doc/log 三处一致、口径明确。
- [x] `runtime-truth-rejudge.mjs` 只 import 共享 `readTraceManifest`，不重复 manifest 解析（grep/测试断言）。

## Phase 2 — gate manifest 读取修复与 approved 通路真值门

Targets: `tools/fsm-lib/runtime-real-gate.mjs`、`tools/tests/fsm-runtime-real-truth.test.mjs`
Skill: none

- [x] Fix: `tools/fsm-lib/runtime-real-gate.mjs` 改 import 共享 `runtime-trace-manifest.mjs` 的 `readTraceManifest`，删掉本地 5 键 `MANIFEST_KEYS` 与字符串式 manifest `assertClosed`（marker 六键字符串校验原样保留）；manifest 的 12 键封闭/类型/provenance（sha256 实际字节、inputs 模型集与 xdef、`loadFailures` 必须为空、绝对 corpusDir/xdef、`stepTraces` 集合与 `.trace.json` 后缀、entropyBase pin 等）全部以 Phase 1 共享 reader 为唯一实现并在 gate 生效，gate 不另做 manifest 解析。
- [x] Fix: 非法 manifest → 既有 invalid 路径：gate 报告 `traces: invalid: <reason>`、boundary 仍 `harness-pending`、verdict `skipped(non-projectable)`、exit 0，绝不报 proved（畸形 JSON / closed-key / 非法类型 / provenance 漂移同此路径）。
- [x] Proof: 默认路径 `node tools/fsm-lib/runtime-real-gate.mjs --proposal _tmp/wi23/entropy-harness-proposal/ --out _tmp/wi23/runtime-real-gate.json` exit 0 → `gate:'approved'`、`marker:'present'`、`traces:'present'`、`verdict:'proved'`、`boundary:{load:'differential-green', step:'differential-green'}`、`diffs.load.verdict='proved'`（denominator 107）、`diffs.step` 恰 107 条全 proved；`runId` 为新 schema 下确定性 rrg- 值并记入 Verification；无时间戳。`_tmp/wi23/runtime-real-gate.json` 落盘。
- [x] Add: 测试补齐 approved 通路：现有「未批准 → skipped」「畸形 marker → exit 2」「拒写 analyzed/」保留；新增 approved 真值用例（默认 marker+真值 → proved/boundary differential-green/diffs 107 全 proved）；新增 manifest 反例（缺键、旧 5 键、`stepTraces` 非数组、sha256 与实际不符、inputs 漂移、`loadFailures` 非空、`entropyBase` 非 pin、xdef/corpusDir 非绝对、trace 集合多/少、stepTraces 非排序或非 `.trace.json`）→ 不报 proved（invalid/skipped）；gate `--out analyzed/` 仍 exit 2。测试用临时目录副本，不改真实 `_tmp/wi23/traces`。

Exit Criteria:
- [x] `gate-approved` 实跑 exit 0 且显式断言四项（gate/verdict/boundary/diffs）；既有未批准路径行为不回归（10 既有测试仍 pass）。

## Phase 3 — ①③ 登记迁移、结论日志与裁决报告 M4/pending sync

Targets: `docs/design/fsm-proof-toolchain.md`、`docs/architecture/analysis-benchmark.md`、`docs/logs/2026/12-28.md`、`tools/supremacy-adjudication.mjs`、`tools/tests/supremacy-adjudication.test.mjs`、`docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`（新增）
Skill: none

- [x] Follow-up: `docs/design/fsm-proof-toolchain.md` 差分登记 ①、③ 行：状态 `harness-pending` → `differential-green`（若实跑 `violated` 则 `differential-divergent` 并逐条归因）；结论指针列回填 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（runId）与 `docs/logs/2026/12-28.md` WI27 结论条目，并写明边界（绿色只覆盖 WI26 erp-107 真值面 107/107 load + 2364/2364 step；OOV 1 格契约外单列；3 guard-error report approx over）。**语料口径逐字对齐**：①③ 行「语料口径」列改为 `erp 107（WI26 真值；WI27 重判）` 并明注 `nop-entropy 跟踪面 2 + _tmp 试点 2 不在 WI26 manifest 语料内、本次未重判 → 保持 harness-pending，不作 green 主张`；不得把 111 文件全部写成 green。同节「①③ 登记状态纪律」WI23 旧文字改为现在时：harness 已落仓并经 WI27 重判，①③ 已按转移纪律迁移；保留「状态偏离必须带日志条目+指针」的纪律。§5 新增 `harness13-truth-rejudge-v1` 台账契约文（如 Phase 1 定义）。② 完整差分 与 ④–⑨ 行保持 `harness-pending` 不动。
- [x] Follow-up: `docs/logs/2026/12-28.md` 顶部新增一条 WI27 记录（倒序，不覆盖并行会话/WI26 条目）：重判结论（loadDiff/stepDiff runId 与计数、六类分布）、①③ 迁移（含 erp 107 green；entropy 2 + `_tmp` 2 未重判保持 pending）、gate approved 结果、adjudication runId + pending 8→7（关 harness-1-3-ask-first）与 `--strict` 仍 exit 1（M2/M3）如实记录、边界与 Deviations、record-note 评估。
- [x] Add: `tools/supremacy-adjudication.mjs` 的 M4：读 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`；`measured.harness13` 钉为封闭形状 `{status:'differential-green', load:{verdict:'proved', total:107, proved:107}, step:{verdict:'proved', traces:107, total:2364, proved:2364}, outOfVocabularyCells:1, approxOverReports:3}`；`measured.split` 改为 `'wftask ④–⑨ declaration face + bean-guard adjudicated; harness ①③ differential-green (erp 107 truth scope; 1 six-kind-out-of-vocabulary cell excluded); ④⑨ runtime clauses pending'`；evidence 增 `{path:'tools/data/fsm-runtime/harness13-truth-rejudge-v1.json', runId: <台账 runId>}`；`gateStatus` 改 `runtime-differential-green`；`status:'adjudicated'`、`pending:[]`；`buildPendingRegister()` 移除 `harness-1-3-ask-first`（8→7 条，其余条目原样）。M1–M3/M5–M7 的 data 不变。
- [x] Proof: 生成新当值报告 `docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`（不覆盖 WI25 报告）：M4 `adjudicated`、pending `[]`、pendingRegister 7 条不含 `harness-1-3-ask-first`、`--verify` exit 0、确定性双跑同字节；`--strict` 实跑 exit 1 仅剩 M2/M3 gated-pending（如实记录）。`tools/tests/supremacy-adjudication.test.mjs` 增断言（M4 adjudicated、measured.harness13 封闭形状、pending 已关、register 7、`--verify` 0、tamper fail-loud 仍 1、strict 仍 1、runId 由 body 重算）；4 既有测试不回归。
- [x] Follow-up: `docs/architecture/analysis-benchmark.md`「Supremacy Adjudication Report」段：消费面清单补 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（①③ harness13 真值）并记 M4 边界措辞（`wftask ④–⑨ declaration face + bean-guard` 已裁决、④⑨ runtime clauses 仍 pending；`supremacyClaim` 语义不变，pendingRegister 7 条）。
- [x] Follow-up: 收口时（OQ3）：coordinator 在 `## Closure` 写 audit dispatch 行（回执 id 已定）后，用该 id 执行 `node tools/supremacy-adjudication.mjs --out docs/analysis/2026-12-28-wi27-supremacy-adjudication.json --receipt <#audit-wi27-...> --auditor audit-wi27 --revision <pre-receipt runId>` → 新 runId、`supremacyClaim=adjudicated-gated`、`deepAudit.receiptId` 落回执、revision 记前版；再 `--verify` exit 0 与测试重跑；plan/log 当值 runId 同步（旧 pre-receipt runId 注明为前版）。**该重生成必须在最终 `--snapshot` 之前**（见 Phase 4）：payload 冻结后不得再改报告；若报告后来又变，必须重新 snapshot、更新各 pass 的 payload= 并让 audit-wi27 接受新 payload。

Exit Criteria:
- [x] ①③ 行状态迁移有日志条目+指针（转移纪律可机检）；② 及其他行未动。
- [x] 新裁决报告 M4 adjudicated、pending 关、`--verify` 0；旧 WI25 报告未改。

## Phase 4 — 全量验证、保护面核对与收口

Targets: `docs/roadmaps/analysis-capability-supremacy-roadmap.md`（仅 coordinator 勾选，executor 不动）、`docs/plans/analysis-capability-supremacy/2026-12-28-0840-m8-wi27-truth-rejudge-plan.md`
Skill: none

- [x] Proof: 6 个 verify 键实跑入 `## Verification`，逐键 `- pass <key> <runId> exit=0`；实跑结果与计数（gate report、adjudication runId/pending 7、tests 计数、doc-checks、plan-status）逐项记录。
- [x] Proof: 保护面：执行前后 `git status --short` 对照（37 行 md5 基线不变 + 本 WI 写集）；`_tmp/wi23/traces/` 109 文件 sha256 前后不变（只读）；`_tmp/wi23/approval.marker` 不变；WI25 report sha256 前后不变；`analyzed/` 无写入；未触碰并行会话文件；erp/entropy worktree 只读（read-only 核对）。
- [x] Proof: 主写集（`git diff --stat` 仅本 WI 面）：plan、`tools/fsm-lib/runtime-trace-manifest.mjs`（新）、`tools/fsm-lib/runtime-real-gate.mjs`、`tools/fsm-lib/runtime-truth-rejudge.mjs`（新）、`tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`（新）、`tools/tests/harness13-truth-rejudge.test.mjs`（新）、`tools/tests/fsm-runtime-real-truth.test.mjs`、`tools/supremacy-adjudication.mjs`、`tools/tests/supremacy-adjudication.test.mjs`、`docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`（新）、`docs/design/fsm-proof-toolchain.md`、`docs/architecture/analysis-benchmark.md`、`docs/logs/2026/12-28.md`；roadmap 勾选由 coordinator 完成后入 payload；实际写集以 `git status` 为准，凡不在此列的新增/改动必须解释。
- [x] Follow-up: executor 填 `## Execution`（`- Executor: exec-wi27` + Deviations）后交 coordinator；coordinator 确认后勾 roadmap WI27（仅 coordinator 勾）；coordinator 在 `## Closure` 记 audit dispatch 行 `- dispatch audit #audit-wi27-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-<8hex> to audit-wi27`，按 OQ3 以该回执 id 重生成裁决报告并复验；然后 `commit-plan.mjs --snapshot` 取最终 payload（记 `- payload ...` 并给 6 条 pass 行追加 `payload=<sha>`）；最后派 audit-wi27 对最终 payload 独立复核并写 accepted（带 payload= 与 ownership=whole-files）；最后 `commit-plan.mjs --commit` 交付。任何 accepted 之后的改动 → 重取 snapshot、重跑验证、重取 accepted，不得改已 accepted 的 payload。

Exit Criteria:
- [x] 6 verify 键全绿且逐键有 pass 行；plan `node tools/plan-status.mjs --check` PASS。
- [x] 保护面对照在案（37 行并行脏面 0 触碰；`_tmp` 真值前后 sha 一致；旧报告未改）。
- [x] 日志/owner doc/裁决报告/roadmap 四处一致：①③ differential-green（边界同文，仅 erp 107；entropy 2 + `_tmp` 2 未重判保持 pending）、M4 adjudicated、pending 7。

## Execution

- Executor: exec-wi27
- Deviations: 计划基线 37 行 md5 `5708257e50de6f67cb84bf63e822ffef` → 执行起点 38 行 md5 `3af0eb3f9fc18aaf45d374840a7ecb01`（多出本 WI27 plan 自身 untracked）；交付前 09:21 快照 47 行 md5 `1b10e3129cdb535add08f079c54a10e4`：相对执行起点，3 条并行会话 kms-ingest 改动与短暂出现后的 `bin/kms` 均已由并行会话提交而不再出现在 status；本 WI 12 条写集路径（7 修改 + 5 新）相对基线出现（plan 已在起点 38 行内），本 WI 未触碰任何并行文件（并行仍在持续提交，状态数量会随后续提交变化）。并行会话在 09:03/09:07 将 erp HEAD 由 `88f2921c40bf…` 推进到 `c6b6c13ed228…`（docs-only commits，`state-machines` 字节未变，readTraceManifest 对当前 107 文件 `inputs.models` 复算仍通过），并使 convergence/denominator 输入漂移、gate runId 连续变化；故在最终状态重生成报告（中途 `adj-0026…`/`adj-1f2d…` 均不交付）。`--strict` exit 1 仅剩 M2/M3 gated-pending，为如实保留的预期结果；报告为无 receipt 执行版，OQ3 的 audit receipt 重生成/快照/提交由 coordinator 执行。其余按 plan。

## Draft Review Record

- dispatch review #review-r1-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-4b7e2d91 to rev-wi27
- 2026-12-28：iteration 1，共识 needs-changes #review-r1-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-4b7e2d91
- rev-wi27 独立评审：P1（1）OQ3 在收口审计 accepted 后重生成裁决报告会改变已快照 payload，Phase 4 未安排重新 `--snapshot`/更新各 pass 与 accepted 行的 payload=，`commit-plan --commit` 将拒绝；（2）①③ 登记行语料口径为 erp 107 + entropy 2 + `_tmp` 试点 2（`fsm-proof-toolchain.md:153/157/160`），WI26 真值只有 erp 107，方案未声明熵 2 + 试点 2 未重判即迁 `differential-green`，属超口径；（3）Phase 1 要「复用 gate 导出的 manifest reader」，但导出只在 Phase 2 才被改动且未声明 export，跨阶段依赖/单一实现不成立。P2：M4 `measured.split` 仍写「harness ①③ gated-pending」未列入更新；`loadFailures` 非空未规定必须拒绝；台账 `stepDiff.steps`/`summary`/`total` 语义及 green/pending 聚合规则未钉死；新测试读 `_tmp` 未写缺 scratch 时 skip 策略；Phase 3 仍允许可选改 roadmap WI26 文字，越出 coordinator-only 写权；`analysis-benchmark.md:193` 未登记新 ledger 消费面。
- rev-wi27 评审响应（第 1→2 轮修订）：P1-1 改为 audit dispatch 回执 id 在最终 snapshot 之前重生成/复验，再 snapshot、再让 audit-wi27 accepted，accepted 后任何改动重走 snapshot/verify/accepted；P1-2 台账 `scope` 钉 erp 107，登记表语料口径明注 entropy 2 + `_tmp` 2 未重判保持 `harness-pending`（OQ5、Deferred 单列）；P1-3 新增共享 `runtime-trace-manifest.mjs`（Phase 1），Phase 2 gate import；P2：`measured.split` 与 `measured.harness13` 封闭形状钉死，`loadFailures` 非空拒绝 + 类型/集合/provenance 反例，ledger stepDiff 聚合规则与 kinds/differences 语义钉死，测试默认 skip/`WI23_TRACE_REQUIRED=1`，移除 roadmap WI26 可选改文，补 `analysis-benchmark.md` 消费面；P3：注明 `--verify` 覆盖范围，Deferred 的 Successor Required 改 `no` 并补未重判 4 文件残余。
- dispatch review #review-r2-2026-12-28-0840-m8-wi27-truth-rejudge-plan-2-6d9f3a58 to rev-wi27
- 2026-12-28：iteration 2，共识 needs-changes #review-r2-2026-12-28-0840-m8-wi27-truth-rejudge-plan-2-6d9f3a58
- rev-wi27 第 2 轮意见：上一轮 P1/P2/P3 均已落实；唯一阻塞是上一条评审响应 bullet 含小写轮次英文关键字，consumer-ledger 的 review 结论分支把它当结论文本解析而报 malformed review conclusion，plan-status --check 因此 receipt integrity FAIL。将该 bullet 改写为不含该关键字（或改非 `- ` 行）后重审。
- dispatch review #review-r3-2026-12-28-0840-m8-wi27-truth-rejudge-plan-3-8a1c5e72 to rev-wi27
- 2026-12-28：iteration 3，共识 pass #review-r3-2026-12-28-0840-m8-wi27-truth-rejudge-plan-3-8a1c5e72

## Verification

- payload 1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa base=34bc1d5a8f43ea6166b77c23e7ab5c3b142e7e0f paths=["docs/analysis/2026-12-28-wi27-supremacy-adjudication.json","docs/architecture/analysis-benchmark.md","docs/design/fsm-proof-toolchain.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-28-0840-m8-wi27-truth-rejudge-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md","tools/data/fsm-runtime/harness13-truth-rejudge-v1.json","tools/fsm-lib/runtime-real-gate.mjs","tools/fsm-lib/runtime-trace-manifest.mjs","tools/fsm-lib/runtime-truth-rejudge.mjs","tools/supremacy-adjudication.mjs","tools/tests/fsm-runtime-real-truth.test.mjs","tools/tests/harness13-truth-rejudge.test.mjs","tools/tests/supremacy-adjudication.test.mjs"]
- pass runtime-rejudge wi27-r1-runtime-rejudge exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - 台账 `tools/data/fsm-runtime/harness13-truth-rejudge-v1.json` runId `hrj-85457618ba07cc39`，sha256 `c41505254f6c575e43e3c031bdda5b0467aceaa5b157bf6446da55ee49ab8f9e`；生成与 `--check` 均 exit 0 且复算逐字节一致；双跑 `_tmp/wi27/harness13-truth-rejudge-rerun.json` `cmp` 0。loadDiff proved 107/107（`rd-17c755b5220ee6f8`）；stepDiff 107 rows / 2364 steps 全 proved（violated/unprovable/skipped 0），六类 `{transition:519, ignored:0, guard-error:3, error:no-transition-for-event:1735, error:undefined-state:0, error:unknown-state-value:107}`；coverage `leafEventCells=2258, recordedCellSteps=2257, probes=107, outOfVocabularyCells=1, missingCells=[sal-approval.fsm.xml.trace.json UNSUBMITTED×submit], guardErrorSteps=3, guardEvalResultInjected=false, approxOverReports=3`；differences=[]；conclusion 两维 `differential-green`；scope 仅 erp 107 真值（4 个语料外文件未重判）。`runtime-differential-cli load-diff --strict --out _tmp/wi27/load-diff.json` exit 0、`rd-17c755b5220ee6f8` proved 107/107（sha256 `cd6a74018173e3e5984e352de38e6d437ce75e8299f71973ee52b9b8ba0d5e04`）。
- pass gate-approved wi27-r1-gate-approved exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - `_tmp/wi23/runtime-real-gate.json` runId `rrg-55ec2a61392fe68b`，sha256 `d831168dffc0de330844f81f0bedf955c44857cfb6a819dfbe2d1afd82f7488f`；`gate=approved`、`marker=present`、`traces=present`、`verdict=proved`、`reason=null`、`boundary={load:'differential-green', step:'differential-green'}`；`diffs.load` denominator 107/proved 107；`diffs.step` 107 rows 全 proved（steps 合计 2364）；无时间戳。
- pass harness13-tests wi27-r1-harness13-tests exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - `WI23_TRACE_REQUIRED=1 node --test tools/tests/harness13-truth-rejudge.test.mjs tools/tests/fsm-runtime-real-truth.test.mjs tools/tests/fsm-harness-trace-contract.test.mjs`：tests 22 / pass 22 / fail 0 / skipped 0（3 + 12 + 7）。含临时夹具正反例、共享 reader 单一实现断言、真实 `_tmp` 台账逐 trace.steps 对账、approved 通路、19 个 manifest 反例、`--out analyzed/` 拒写。`node --test tools/tests/supremacy-adjudication.test.mjs`：tests 5 / pass 5 / fail 0（M4 形状与 ledger evidence、pendingRegister 7、verify、tamper、strict exit 1）。
- pass adjudication wi27-r1-adjudication exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - 当值报告 `docs/analysis/2026-12-28-wi27-supremacy-adjudication.json` runId `adj-835499ff7ed17afd`，sha256 `5f7f5cce1458fee26a21fd2b6e654a0f2b35c291f0c6a0266e1757b79caf0a66`（OQ3：coordinator 用 dispatch 回执 id `#audit-wi27-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-c847ad46`、auditor `audit-wi27`、revision `adj-57f083341832accf` 重生成，`supremacyClaim=adjudicated-gated`；前一版带 receipt 报告 `adj-57f083341832accf`（sha256 `35f844f08e391d5e01fe8f4a0f45149bb80faf8b0d78520a8167ac34abf0e2dc`）在首次 refreshed accepted 后因 09:50 并行进程改写 `analyzed/erp-codegraph` 等 gitignored 活证据（convergence runId `cc-3de0c9b15936bcbc`→`cc-293b580bc4206760`）不再匹配，audit-wi27 撤回 accepted 后按同回执以该版为 revision 重生成；更早无 receipt 执行版 `adj-cc656308b2a1015b`、sha256 `86a015a647f5c00a0e60a33406b1a290174d5b727cddd007ef6e70f3314c8e8e`、`supremacyClaim=not-claimable`）；`--verify` exit 0，双跑逐字节一致；M4 `status=adjudicated`、`gateStatus=runtime-differential-green`、`pending=[]`、`measured.harness13={status:'differential-green', load:{verdict:'proved', total:107, proved:107}, step:{verdict:'proved', traces:107, total:2364, proved:2364}, outOfVocabularyCells:1, approxOverReports:3}`，evidence 带 ledger runId `hrj-85457618ba07cc39`；pendingRegister 7 条且无 `harness-1-3-ask-first`；M2/M3 仍 `gated-pending`。`--strict` exit 1（仅剩 M2/M3）如实记录。
- pass doc-checks wi27-r1-doc-checks exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - `npm run check:docs` exit 0：references 445 active docs、timeliness 86 docs 无语法违例、garbled scan 完成、3 guard 测试 pass；owner doc ①③ 状态/指针/范围、裁决消费面、WI27 log 同文。
- pass plan-status-check wi27-r1-plan-status-check exit=0 payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa
  - `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-28-0840-m8-wi27-truth-rejudge-plan.md` exit 0、receipt integrity PASS；deliveryReady 仍非 true 属预期（Phase 4 Follow-up 的 audit receipt/acceptance/commit 未做）。

- 保护面对照：起点 `git status --short` 38 行 md5 `3af0eb3f9fc18aaf45d374840a7ecb01`（计划 37 行并行脏面 md5 `5708257e50de6f67cb84bf63e822ffef` + 本 plan）；交付前 09:21 快照 47 行 md5 `1b10e3129cdb535add08f079c54a10e4`：baseline 38 条中 3 条并行 kms-ingest 条目及短暂出现的 `bin/kms` 已被并行会话提交，余 35 条仍在（含本 plan）；相对基线新增本 WI 12 条写集路径（7 修改+5 新）。并行仍持续提交，状态数量会随后续提交变化。写集：修改 `tools/fsm-lib/runtime-real-gate.mjs`、`tools/supremacy-adjudication.mjs`、`tools/tests/fsm-runtime-real-truth.test.mjs`、`tools/tests/supremacy-adjudication.test.mjs`、`docs/design/fsm-proof-toolchain.md`、`docs/architecture/analysis-benchmark.md`、`docs/logs/2026/12-28.md`；新增 `tools/fsm-lib/runtime-trace-manifest.mjs`、`tools/fsm-lib/runtime-truth-rejudge.mjs`、`tools/tests/harness13-truth-rejudge.test.mjs`、`tools/data/fsm-runtime/harness13-truth-rejudge-v1.json`、`docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`；plan 自身。`_tmp/wi23/traces` 109 文件 `sha256sum -c` 全 OK；`approval.marker` sha256 `7698165716d7721614299221fef487f98cdeff04b1eb64d2adf53d5f71584cc0`、WI25 报告 sha256 `729ff6c3d9ac33fea2649242fe6476e86fa430da42b219bb769d9ec29565b76f` 均与起点一致；`git status --short -- analyzed` 空、`tools/data/dsl-semantic-view` / `tools/data/benchmark-snapshots` / `tools/tests/fixtures/fsm-runtime-differential` 零改动。entropy worktree HEAD 仍 `bbcbc15812bfdd4e4501972b565f3dd815f7df0b`；erp HEAD 被并行会话由 `88f2921c40bf115e1212ea0d5f2f86da975d6740` 推进到 `c6b6c13ed2280c6515032b93206a4557d4a4c9ce`（09:03/09:07 docs-only；`state-machines` 未改，manifest 仍 107/107 复算通过；本 WI 未写 erp/entropy）。并行会话导致 convergence/denominator runId 漂移，报告在最终状态重生成后校验（见 Deviations）。
- 收口刷新（coordinator）：首次快照 `ed02eae1…`（base `3c79d89a…`）后、audit-wi27 内容复核通过期间，并行会话向共享 `docs/logs/2026/12-28.md` 顶部追加其 KMS docx 条目（09:43）并提交无关 area → HEAD `34bc1d5a…`；按「accepted 前任何改动必重取 snapshot」纪律未写 accepted（auditor 撤回其已写 accepted 编辑），在安静状态以当前 HEAD 重取 payload。14 路径集合不变；`docs/logs/2026/12-28.md` 为整文件所有权，包含该并行条目（同 WI26 先例，非本 WI 编辑），其余 13 路径内容未变；旧 `ed02…` 仅作已撤回前版。
- 收口二次刷新（coordinator）：refreshed 首轮 acceptance（payload `34b439af…` base `34bc1d5a…`，audit-wi27 accepted）后，并行进程于 09:50 改写 gitignored 活证据（`analyzed/erp-codegraph`、`_tmp/arch-patterns`、`_tmp/nop-code-export`），使 `node tools/supremacy-adjudication.mjs --verify` 的 convergence runId 由 `cc-3de0c9b15936bcbc` 变为 `cc-293b580bc4206760`、verify exit 1；audit-wi27 已撤回 accepted，coordinator 以同一 dispatch 回执 id、revision `adj-57f083341832accf` 重生成报告 `adj-835499ff7ed17afd`（sha256 `5f7f5cce…`，仅 gates.convergence.runId/runId 变，其余 dimensions/pending 同），重跑 `--verify` exit 0、双跑一致；14 路径集合不变，重取本 payload。旧 `34b439af…` 仅作已撤回前版。

## Closure

- dispatch audit #audit-wi27-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-c847ad46 to audit-wi27
- accepted #audit-wi27-2026-12-28-0840-m8-wi27-truth-rejudge-plan-1-c847ad46: independent cold-start closure audit PASS (audit-wi27 ≠ rev-wi27 ≠ exec-wi27) — refreshed payload replay 1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa base=34bc1d5a8f43ea6166b77c23e7ab5c3b142e7e0f across 14/14 paths (receipt lines exempt; post-write replay identical); report adj-835499ff7ed17afd (sha256 5f7f5cce1458fee26a21fd2b6e654a0f2b35c291f0c6a0266e1757b79caf0a66, revision adj-57f083341832accf) re-verifies against current live evidence; vs adj-57f083341832accf only report runId, deepAudit.revision and gates.convergence.runId cc-3de0c9b15936bcbc→cc-293b580bc4206760 changed, dimensions/pending/claim unchanged; ledger hrj-85457618ba07cc39 unchanged; prior six-key checks and M1–M7 recompute stand; docs/log updated for the new report, accepted whole-file including the shared top entry; runtime-rejudge --check exit 0; check:docs exit 0; 14-path snapshot replays post-write, plan-status exit 0 receipt integrity PASS delivery-ready payload=1a3af8fb41c1b2911bd611a0c7360c1b9454c59154b0d2649320b8ab38f3aafa ownership=whole-files

## Deferred But Adjudicated

### 六类封闭集外 1 格（空绑定 `<invoke>` 动作异常）

- Classification: `watch-only residual`
- Why Not Blocking Closure: WI26 六类契约外的唯一格（`sal-approval.fsm.xml` `UNSUBMITTED`×`submit`）不伪造 `expectedKind`；WI27 的 green 只覆盖合同面（2364/2364 recorded steps，OOV=1 单列），不是 expected/actual 分歧。纳入需另改 §5 六类封闭集。
- Successor Required: `no`

### guard-error 的 approx over（guardEvalResult 缺省省略）

- Classification: `watch-only residual`
- Why Not Blocking Closure: WI26 统一空绑定，`guardEvalResult` 缺省省略，3 个 guard-error step 的 report `approx=over` 属契约允许的过近似；台账/owner doc/log 如实记 `approxOverReports=3`，不冒充 exact。
- Successor Required: `no`

### ② 完整差分 与 ④–⑨ 运行时一致性子句

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: WI27 只重判并迁移 ①③（roadmap 明列范围）；② 与 ④–⑨ 的 `harness-pending` 状态与 M2/M3 的 gated-pending 不在本 WI 范围（`--strict` 仍 exit 1 如实保留）。
- Successor Required: `no`（WI27 范围外；roadmap 既有 `harness-pending` 行保持，不新建 work item）

### ①③ 登记语料口径中未重判的 4 个文件（nop-entropy 跟踪面 2 + `_tmp` 试点 2）

- Classification: `watch-only residual`
- Why Not Blocking Closure: WI26 真值语料只有 erp 107（`manifest.corpusDir` / `inputs.models`）；该 4 文件不在 WI26 manifest 语料内、本次未重判，WI27 的 `differential-green` 只对 erp 107 真值面成立，并在登记表语料口径列明注它们保持 `harness-pending`、不作 green 主张。扩面须另立 WI 重采真值。
- Successor Required: `no`

## Open Questions（执行前裁定）

1. 六类封闭集外 1 格（`sal-approval` `UNSUBMITTED`×`submit`）是否阻挡 `differential-green`？——裁定：不阻挡；green 只对 erp 107 真值契约面（107/107 load + 2364/2364 contract steps）成立，OOV 1 格单列为 `outOfVocabularyCells=1` 边界、不计 proved/violated；不改六类封闭集（要纳入须另立 WI 改 §5）。
2. gate 读面是否只接受 12 键 manifest 并复算 provenance？——裁定：是；manifest 按类型校验（数组/对象/40-hex 等），sha256 与 `inputs` 对实际字节复算，`loadFailures` 必须为空；失败走既有 `traces: invalid` → skipped(non-projectable) exit 0，不报 proved；marker 路径行为不变。共享 reader 放 `tools/fsm-lib/runtime-trace-manifest.mjs`（Phase 1 产出、Phase 2 gate 复用）。
3. 裁决报告 `deepAudit.receiptId` 的修订与快照时序（**必须在最终快照前完成**）：执行期生成报告时 receipt=null（not-claimable）；收口时 coordinator 先在 `## Closure` 写 audit dispatch 行（回执 id 已定），再用 `--receipt <该 id> --auditor audit-wi27 --revision <pre-receipt runId>` 重生成（新 runId、`supremacyClaim=adjudicated-gated`、revision 记前版），随后才 `--snapshot` 取最终 payload，再派 audit-wi27 复核并写 accepted。payload 冻结后不得再改报告；若再改 → 重取 snapshot、更新 pass payload=、重取 accepted。不覆盖 WI25 报告，另落 `docs/analysis/2026-12-28-wi27-supremacy-adjudication.json`。
4. 是否重打包/重提交 `_tmp/wi23/traces/`？——裁定：不；WI26 真值是唯一只读输入，sha256 前后一致；本 WI 只产提交内台账与报告（`_tmp/wi27/` 可作 scratch）。
5. ①③ 语料范围：WI26 真值只覆盖 erp 107（manifest corpusDir/inputs.models），登记表原「语料口径」列写 erp 107 + nop-entropy 跟踪面 2 + `_tmp` 试点 2——裁定：WI27 的 green 只对 erp 107 真值面成立；行内把 4 个未重判文件显式记为未重判并保持 `harness-pending`，不扩 harness 语料、不改 WI26 真值（扩面须另立 WI）。ledger `scope.note` 同文，不把 111 文件写成 green。
