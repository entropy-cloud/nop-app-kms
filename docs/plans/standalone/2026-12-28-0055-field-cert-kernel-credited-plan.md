---
status: active
mission: standalone
work-item: local:field-cert-kernel-credited-discipline
verify: [kernel-tests, emitter-tests, cert-run, cert-verify, gate-negative-proof, determinism-rerun, frozen-fixtures, doc-checks, plan-status-check]
---

# 2026-12-28-0055-field-cert-kernel-credited-plan field-coverage-certificate kernel：credited 纪律（门过 ∧ unprovable 通道在场 ⇒ 保守 unknown 合法）

> Source: M7-WI22 closure audit ruling（`docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md` §Closure：cert-verify 诚实 fail exit=1，successor item 必须给 WI7 kernel 增加 credited 纪律 + owner-doc §4 increment + lessons 条目 + NB-1 整链重跑转绿）；WI25 下游消费被该 fail 阻塞。
> Related: `docs/design/field-observability-epistemics.md` §2/§4/§5/§6（本 plan 的契约权威）；`tools/field-coverage-certs.mjs`（WI22 emit 面）；dsl roadmap M3-WI6 语义先例 `credited = gate.passed && unscannableChannels.length === 0`。

## Current Baseline

- **WI7 kernel（M3-WI6/WI7 已收口权威，本 plan 唯一契约变更面）**：`tools/field-observability/{certificate,gates,channels}.mjs` + `cli.mjs`。`gates.mjs verifyCertificate` 对否定命题强制「五条件门全过 ⇒ `coverage=not-covered ∧ verdict=refuted`」（gates.mjs L207–L218），`deriveVerdict` 同口径（L126–L140）。`negationGate` 封闭键恰为 `{passed, conditions}`（certificate.mjs `NEGATION_GATE_KEYS`），证书输入 entry 封闭键恰为 `{proposition, axes, evidence, epistemic, expectedVerdict}`（`expectedVerdict` 可选），evidence 为封闭 14 字段、`sweepEvidence` entry 封闭键恰为 `{channel, hits, source}`（`SWEEP_ENTRY_KEYS`）。
- **WI22 交付（closure-audited accepted）**：`tools/data/dsl-semantic-view/field-certificates/{certificate-input-v1,certificate-bundle-v1,channel-registry-v1,provenance}.json`，4 张真实证书，runId `fc-5a4198450b498480`。实测（2026-12-28 本 plan 起草时冷跑）：`node tools/field-observability/cli.mjs verify --input tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json` **exit=1，命名且仅命名一个问题** `certificates[3]: passing negation gate must yield coverage=not-covered and verdict=refuted`（progress 证书：kernel 重算门五条件全过、七通道零命中、coverage/verdict=unknown/unknown）。
- **root cause（实测裁定，非推测）**：credited 事实（`mybatis-mapper-xml` 通道 `unprovable(input-face-empty)`）只存在于 `tools/data/dsl-semantic-view/e3-consumption.json` 顶层 `unprovableLedger`，由 WI22 emit 工具 `tools/field-coverage-certs.mjs deriveUnscannableChannels` 在 emit 侧消费；**证书输入 `field-certificate-input-v1` 不携带任何逐通道 epistemic**——evidence 封闭 14 字段、`sweepEvidence` entry 封闭 `{channel, hits, source}`（certificate.mjs `SWEEP_ENTRY_KEYS` 实测），零命中通道的 `source` 一律是 `field-sweep:no-hit:<channel>:0@…` 文本约定，无法区分「实测扫了零命中」与「输入面缺席 unprovable」。kernel 在 verify 时只见 bundle，credited 事实不可从既有字段重导 → **minimal additive input field 必须新增**（测量裁定，见 Goals G1）。
- **序列化影响（本 plan 起草时实测）**：`digest = sha256(canonicalJson({proposition, axes, evidence}))`（certificate.mjs L88–L90），新输入键在 evidence 之外 → **4 张已交付证书的 digest 全部不变**；但 `runId = fc- + sha256(canonicalJson(完整输入文档))[0:16]`（cli.mjs L74），输入文档新增键 → **runId 必然改变 → bundle 字节改变 → WI22 bundle 必须由本 plan 重铸（re-emit）**（非「bundle  untouched」情形）。`certificate-input-v1.json`、`certificate-bundle-v1.json` 随 runId/新键改变；`channel-registry-v1.json`、`provenance.json` 内容不含 runId 且 digest 不变，重跑后应逐字节一致（Phase 3 机械断言）。
- **保护面现状**：三冻结夹具（`node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts` = `rows=12 mcpTools=29 fixtures=3`，sha `201a0b01,b9982371,7bdac50b`）与 kernel 回放夹具 `tools/field-observability/replay-fixtures.mjs` 均不含本变更键；kernel 测试面 = `tools/tests/field-observability.test.mjs`（331 行）+ `tools/tests/field-channels.test.mjs`（352 行）+ `tools/tests/field-coverage-certs.test.mjs`（339 行）。
- **缺口**：kernel 无「门过 ∧ unprovable 通道在场 ⇒ 保守 unknown 合法（且强制）」的封闭表示；owner doc §4 只写「门过 ⇒ not-covered/refuted」；`docs/lessons/` 无「certificate-input-ready ≠ certificate-representable」条目（现有最大编号 16，本 plan 新增 17）。

## Goals

1. **G1 — 输入契约 additive 扩展（测量裁定落地）**：`field-certificate-input-v1` entry 新增**可选**键 `unprovableChannels`：非空字符串数组、元素取自 `CHANNEL_UNIVERSE` 七通道封闭集、无重复（空数组与缺席等价，缺席 = `[]` = 旧行为，保证既有证书/夹具在新 kernel 下仍合法）。证书侧镜像为 `negationGate.unprovableChannels`（可选键；`NEGATION_GATE_KEYS` 扩为 `{passed, conditions, unprovableChannels}`，缺席按 `[]` 处理；`orderCertificate` 仅在非空时写出该键，保持无键证书字节稳定）。
2. **G2 — kernel credited 纪律（gates.mjs `verifyCertificate` + `deriveVerdict` 同口径）**：否定命题三分支——(a) 门过 ∧ `unprovableChannels` 空 ⇒ 必须 `coverage=not-covered ∧ verdict=refuted`（旧行为逐字保留）；(b) 门过 ∧ `unprovableChannels` 非空 ⇒ 必须 `coverage=unknown ∧ verdict=unknown`（新增合法且**强制**形态——保守 unknown，绝不提升 not-covered/absent/refuted）；(c) 门未过 ⇒ `unknown/unknown`（不变）。`certifyInput`（cli.mjs）emit 侧同规则；非法组合（如门过+空 unprovable+unknown/unknown）仍 fail exit=1。
3. **G3 — owner doc 同变更 increment**：`docs/design/field-observability-epistemics.md` §4 增补现在时封闭规则「gate-passed ∧ unprovable-channel-present ⇒ coverage: unknown / verdict: unknown（保守 unknown 合法且强制，no-hit ≠ absent）」；§2/§5 登记 `unprovableChannels` 可选键；§6 verify 语义行同步。零历史叙述，`check-doc-timeliness` 保持绿。
4. **G4 — lessons 条目同变更落盘**：`docs/lessons/17-certificate-input-ready-is-not-certificate-representable.md`——「certificate-input-ready ≠ certificate-representable：payload 能通过 emit 校验 ≠ kernel verify 能表示其认识论形态；契约面变更必须先证 kernel 表示力」。
5. **G5 — emit 面与整链重跑（NB-1 duty）**：`tools/field-coverage-certs.mjs` 把已算出的 `unscannableInSweep` 写入输入 entry `unprovableChannels` 与证书 `negationGate.unprovableChannels`；重跑 cert-run → **新 runId**（旧 `fc-5a4198450b498480` 成为历史值，永不复用）→ 权威 `cli.mjs verify` **exit=0**（progress 仍 unknown/unknown）→ determinism-rerun → WI22 plan `## Verification` 追加新 cert-verify pass 行（历史 fail 行原样保留）。
6. **保护面不变量**：三冻结夹具字节不变；29 MCP 位次不变；`tools/e3-consumption-engine.mjs`、`tools/data/dsl-semantic-view/e3-consumption.json`、`analyzed/` 零改动；`field-channels.test.mjs` 既有语义不变。

## Non-Goals

- 不重建扫描器、不改 `e3-consumption.json` 与 WI6 引擎面；不重写证书六轴/14 字段证据/canonicalJson/排序契约。
- 不给 `field-sweep-input-v1`（§7.2 sweep 面）加 unprovability 字段（sweep 报告面不在本 plan 结果面内；若后续需要另行裁定）。
- 不把 kernel credit 条件扩展到 `epistemic === 'measured'`——epistemic 维度留在 emit 侧（WI22 `creditVetoReason` 已承载），kernel 只消费 unprovableChannels 通道事实（audit ruling 的字面口径）。
- 不勾选任何 roadmap；不写 `docs/logs/`（归 closure/lead）；不 commit；不写 signoff `approved`；不修 WI22 plan 的 pre-existing D3 receipt 文法缺陷（`plan-status-check` 对 WI22 plan 的残留失败不在本 plan 退出判据内，见 Open Questions）。
- 不重新解释 `unprovableLedger` 之外通道的 epistemic；不引入第五认识论类别。

## Task Route

- Type: `implementation-only change`（契约面 additive 变更：kernel gates/certificate/cli + emit 工具 + 测试 + owner doc/lessons 同变更 + bundle 重铸）
- Owner Docs: `docs/design/field-observability-epistemics.md`（§2/§4/§5/§6）
- Skill Selection Basis: Skill: none（方法由 plan-authoring guide 与 §4 契约唯一决定）

## Infrastructure And Config Prereqs

- Node >= 25；零新依赖。只读输入：`tools/data/dsl-semantic-view/e3-consumption.json`（sha256 钉定值沿用 provenance：`8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891`；若已 drift，按 NB-1 重新钉定并在 Verification 登记，随后整链重跑）。
- verify 键 → 真实命令绑定（`<fc>` = `tools/data/dsl-semantic-view/field-certificates`）：
  - `kernel-tests` = `node --test tools/tests/field-observability.test.mjs`（含新增：正例——门过 + `unprovableChannels:['mybatis-mapper-xml']` ⇒ verifyCertificate 零问题、unknown/unknown 合法；负例——门过 + 全通道实测零命中（unprovableChannels 空）⇒ 仍必须 not-covered/refuted、unknown/unknown 被拒；门未过 ⇒ unknown/unknown 不变；`unprovableChannels` 未知通道/重复/非数组 ⇒ 拒绝；缺席键旧证书仍过）
  - `emitter-tests` = `node --test tools/tests/field-coverage-certs.test.mjs && node --test tools/tests/field-channels.test.mjs`（emit 面写入 unprovableChannels 的正例 + 既有 credit-veto/守卫夹具全过；field-channels 全绿证明 sweep 面未受影响）
  - `cert-run` = `node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --input-sha256 8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891 --out <fc>`（断言：minted=4、bundleProblems=0、progress `negationGate.unprovableChannels=['mybatis-mapper-xml']` 仍 unknown/unknown、escalation 三证书门未过 unknown/unknown、registryValid=true、新 runId 落 Verification；`channel-registry-v1.json`/`provenance.json` 与重跑前逐字节一致）
  - `cert-verify` = `node tools/field-observability/cli.mjs verify --input <fc>/certificate-bundle-v1.json`（权威校验器独立复核；**断言 exit=0**，progress 仍 coverage=unknown/verdict=unknown——转绿键）
  - `gate-negative-proof` = wrapper：`node tools/field-observability/cli.mjs inspect --input <fc>/certificate-bundle-v1.json --strict > _tmp/fck-gate-negative.out 2>&1; code=$?`；pass iff（code=1 ∧ ≥1 张 `gate=fail`（实测 3 张 escalation）∧ 全部降级证书 unknown/unknown ∧ 唯一 `gate=pass` 的 progress 亦 unknown/unknown ∧ 无任何 not-covered/refuted/absent）否则 fail；最终记 `- pass gate-negative-proof <runId> exit=0`
  - `determinism-rerun` = `node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --input-sha256 8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891 --out _tmp/fck-rerun && diff -r <fc> _tmp/fck-rerun && rm -rf _tmp/fck-rerun`
  - `frozen-fixtures` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`（`rows=12 mcpTools=29 fixtures=3` 与 sha `201a0b01,b9982371,7bdac50b` 不变）+ `node tools/field-observability/cli.mjs replay --fixtures tools/field-observability/replay-fixtures.mjs` 所引夹具目录回放 byteIdentical（三冻结夹具字节不变）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/standalone/2026-12-28-0055-field-cert-kernel-credited-plan.md`

## Phase 1 — kernel credited 纪律（契约面 additive 变更 + 双向测试）

Targets: `tools/field-observability/gates.mjs`, `tools/field-observability/certificate.mjs`, `tools/field-observability/cli.mjs`, `tools/tests/field-observability.test.mjs`, `tools/tests/field-coverage-certs.test.mjs`
Skill: none

- [x] Add: `certificate.mjs` 契约扩展——`NEGATION_GATE_KEYS` 扩为封闭 `['passed','conditions','unprovableChannels']` 且 `unprovableChannels` 按可选处理（缺席 = `[]`）；`INPUT_ENTRY_KEYS` 增可选 `unprovableChannels`（`validateInput`：非空字符串数组、元素 ∈ `CHANNEL_UNIVERSE`（经 import 或参数注入避免环）、无重复；缺席/空数组合法）；`makeNegationGate`/`orderCertificate` 承载该键（非空才写出）。digest 定义不变（键在 evidence 之外）。（实现注：`CHANNEL_UNIVERSE` 常量移至 certificate.mjs 契约层，gates.mjs 原样 re-export，全部既有 import 点零改动）
- [x] Add: `gates.mjs` credited 纪律——`verifyCertificate`：negation ∧ gate.passed ∧ unprovable 非空 ⇒ 必须 `coverage=unknown ∧ verdict=unknown`（新增命名问题串如 `passing negation gate with unprovable channels must stay coverage=unknown and verdict=unknown`）；negation ∧ gate.passed ∧ unprovable 空 ⇒ 旧问题串与判定逐字保留；门未过分支不变。`deriveVerdict` 同三分支（certify emit 口径一致），含 expectedVerdict 交叉检查的对应扩展（`expectedVerdict:'refuted'` + unprovable 非空 ⇒ 拒绝）。`channels.mjs`/`sweep.mjs` 若因 `NEGATION_GATE_KEYS` 收紧受影响，仅做等价适配、零语义变更。
- [x] Add: kernel 测试（双向，`field-observability.test.mjs`）：(T1 正例) 门过证书 + `unprovableChannels:['mybatis-mapper-xml']` + unknown/unknown ⇒ `verifyCertificate` 返回 `[]`；(T2 负例/旧行为) 门过 + 全通道实测零命中（unprovableChannels 空）⇒ 仍强制 not-covered/refuted，unknown/unknown 被命名拒绝；(T3) 门未过 ⇒ unknown/unknown 不变；(T4) `unprovableChannels` 非法值（未知通道/重复/非数组）⇒ fail-loud；(T5) 缺席键的既有形态证书（含回放夹具形态）在新 kernel 下 verify 仍过；(T6) certify emit：带 unprovableChannels 的输入铸出 unknown/unknown 证书且 verifyBundle 干净。
- [x] Add: cert 侧同规则校验（rev-kernelfix B1）——`verifyCertificate`（及 `makeNegationGate`/`orderCertificate` 路径）对证书侧 `negationGate.unprovableChannels` 施加与 input 侧完全相同的规则：absent=[]、非空 string 数组、元素 ∈ CHANNEL_UNIVERSE、无重复，非法即命名 problem 字符串（exit-1 类）；T4 扩展为覆盖证书侧非法值（经 verifyBundle/verifyCertificate），不仅 validateInput。（digest 不覆盖该键 → 证书侧校验是本 plan 拥有面上的封闭键纪律必需）
- [x] Add: `certifyInput`（cli.mjs）显式线程化 `entry.unprovableChannels` → `deriveVerdict`（当前未线程化；G2 的隐含项显式化，rev-kernelfix NB）
- [x] Proof: `kernel-tests` 全过；`emitter-tests` 在 Phase 2 前允许既有失败（emit 面尚未写入新键时 bundleProblems 行为不变，先跑留基线读数）。（实测：Phase 1 后 kernel 14/14 过；emitter 既有夹具全过——门过零命中夹具仍 not-covered/refuted，无既有失败）

Exit Criteria:

- [x] kernel 三分支语义机械可验（T1–T6 全过），旧证书/夹具形态零回归。
- [x] Owner doc 更新在 Phase 2 同变更落地（Phase 1 不单独改 doc）。
- [x] `docs/logs/` — No log entry required（决策留痕于本 plan；log 归 closure/lead）。

## Phase 2 — owner doc increment、lessons 条目与 emit 面接线

Targets: `docs/design/field-observability-epistemics.md`, `docs/lessons/17-certificate-input-ready-is-not-certificate-representable.md`, `tools/field-coverage-certs.mjs`, `tools/tests/field-coverage-certs.test.mjs`
Skill: none

- [x] Fix: owner doc §4 增补现在时封闭规则（第五条件之后或独立小节）：`门过 ∧ unprovable 通道在场（negationGate.unprovableChannels 非空）⇒ coverage: unknown / verdict: unknown 强制（保守 unknown 合法且唯一）；no-hit ≠ absent`；§2 登记 `unprovableChannels` 可选输入键及封闭约束；§5 登记 `negationGate.unprovableChannels` 可选证书键；§6 verify 行同步三分支语义。零 dated heading、零历史叙述。
- [x] Add: `docs/lessons/17-certificate-input-ready-is-not-certificate-representable.md`——durable 规则：emit 面校验通过 ≠ kernel verify 可表示；证书认识论事实（unprovability）必须进入证书输入契约，不能只活在 emit 侧账；新契约形态上线前先用 kernel 双向测试证表示力。按 lessons README 格式，编号 17。
- [x] Add: `tools/field-coverage-certs.mjs` 接线——`mintCertificate`/`buildCertificateInputDocument` 把 `unscannableInSweep`（既有 `deriveUnscannableChannels` 结果与 sweep 通道交集）写入输入 entry 与证书 `negationGate.unprovableChannels`；`creditVetoReason` 文案保持既有语义；输出统计行不变。
- [x] Add: `field-coverage-certs.test.mjs` 夹具——unscannable 通道在场的 sweep ⇒ 铸出 `negationGate.unprovableChannels` 非空 + unknown/unknown；无 unscannable 通道的门过零命中 sweep（`_tmp/` 夹具）⇒ 仍 not-covered/refuted（emit 侧与 kernel 同判）。
- [x] Proof: `emitter-tests` 全过；owner doc 修改后 `node tools/check-doc-timeliness.mjs` 绿。

Exit Criteria:

- [x] owner doc §2/§4/§5/§6 与 kernel 行为逐字一致（现在时、无历史叙述）；lessons 17 落盘。
- [x] emit 面写入 credited 事实，正反夹具全过。
- [x] `docs/logs/` — No log entry required（同上）。

## Phase 3 — bundle 重铸（NB-1 整链重跑）与收敛

Targets: `tools/data/dsl-semantic-view/field-certificates/`, `docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md`（仅 `## Verification` 追加行）
Skill: none

- [x] Proof: NB-1 整链重跑并逐键留痕——`cert-run`（重铸 4 文件；登记新 runId；断言 registry/provenance 逐字节不变、input/bundle 含新键）→ `cert-verify` **exit=0** → `gate-negative-proof` wrapper exit=0 → `determinism-rerun` 逐字节一致 → `kernel-tests`/`emitter-tests` 复跑 → `frozen-fixtures`（29 MCP 位次与三夹具 sha 不变）→ `doc-checks` → `plan-status-check`。
- [x] Add: WI22 plan `## Verification` 追加一行 successor cert-verify pass 行（含本 plan 文件指针与新 runId），紧随历史 `fail cert-verify …` 行之后；历史 fail 行与全部既有行零改动。WI22 plan 其余区域零改动。
- [x] Proof: 保护面 `git diff` 断言——`tools/e3-consumption-engine.mjs`、`tools/tests/e3-consumption-engine.test.mjs`、`tools/data/dsl-semantic-view/e3-consumption.json`、`analyzed/`、三冻结夹具文件零改动；本 plan 变更面仅 Phase 1–3 Targets 所列。

Exit Criteria:

- [x] 9 个 verify 键全部 exit=0 并在 `## Verification` 逐键留痕（`cert-verify` 为核心转绿键：progress 保持 unknown/unknown 且权威校验通过）。
- [x] WI22 plan Verification 追加行落盘，历史行原样；保护面零改动留痕。
- [x] `docs/logs/` — No log entry required（closure 记录归 lead）。

## Execution

- Executor: exec-kernelfix

## Verification

- pass kernel-tests fck-r1-kernel-tests exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`node --test tools/tests/field-observability.test.mjs` tests=14 pass=14 fail=0（既有 8 项零回归 + 新增 T1–T6：T1 门过+unprovableChannels=['mybatis-mapper-xml'] ⇒ verifyCertificate/verifyBundle 干净且 unknown/unknown；T2 门过+空 unprovable ⇒ 强制 not-covered/refuted，伪造 gate-passed unknown/unknown 被逐字命名拒绝 "passing negation gate must yield coverage=not-covered and verdict=refuted"；T3 门未过 ⇒ unknown/unknown 不变；T4 未知通道/重复/非数组在 validateInput、certifyInput、verifyCertificate 证书侧三面 fail-loud（证书侧命名 `certificate.negationGate.unprovableChannels` 且 CLI verify exit=1）；T5 缺席键旧证书（valid.json 三形态 + 回放夹具形态）verify 干净、keyless 门逐字节稳定；T6 certifyInput 显式线程化 unprovableChannels，credited 门过接受 expectedVerdict 'unknown'、拒绝 'refuted'（命名 "contradicts unprovable-channel credit veto"），旧行为矛盾串 "contradicts a passing negation gate" 原样保留）。
- pass emitter-tests fck-r1-emitter-tests exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`node --test tools/tests/field-coverage-certs.test.mjs`（tests=15 pass=15，含新增 credited-input wiring 夹具：双 unscannable 通道 ⇒ 输入 entry 与 negationGate.unprovableChannels 镜像非空 + unknown/unknown + verifyBundle 干净 + 落盘输入文档经 certifyInput 重铸同判；无 unscannable 门过零命中 ⇒ 键缺席 + not-covered/refuted）与 `node --test tools/tests/field-channels.test.mjs`（全绿，sweep 面零语义变更）；三件套复跑共 36/36 过。
- pass cert-run fc-1e8dd732e263d3d7 exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --input-sha256 8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891 --out tools/data/dsl-semantic-view/field-certificates` → minted=4 degraded=3 gatePassedUnknown=1 negationAbsentInstances=0 registryValid=true inputSha256=8f6bd996…（与 pin 一致，零 drift）runId=fc-1e8dd732e263d3d7（旧 fc-5a4198450b498480 退役，永不复用）bundleProblems=0；progress 证书 negationGate.unprovableChannels=['mybatis-mapper-xml'] 且 coverage/verdict=unknown/unknown；escalation 三证书门未过 unknown/unknown；channel-registry-v1.json 重跑前后 sha256 逐字节一致（1937d13f…→1937d13f…）；provenance.json 相对 WI22 交付值唯一差异为 `inputs.pinnedSha256: null → 8f6bd996…`（计划内：本 plan cert-run 命令显式钉定），其余逐字节一致。
- pass cert-verify fc-1e8dd732e263d3d7 exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`node tools/field-observability/cli.mjs verify --input tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json` → `field-certificate-bundle-v1 fc-1e8dd732e263d3d7 verified=4`，exit=0（WI22 历史 fail 转绿键；progress 保持 coverage=unknown/verdict=unknown 且权威校验通过；per-cert digest 不含新键，由 verify 的 digest 重算通过机械证明）。
- pass gate-negative-proof fc-1e8dd732e263d3d7 exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：wrapper 收口——`mkdir -p _tmp && node tools/field-observability/cli.mjs inspect --input <fc>/certificate-bundle-v1.json --strict > _tmp/fck-gate-negative.out 2>&1`，原码 exit=1；实测 3 张 gate=fail（escalation 三证书）∧ 全部 4 张 coverage=unknown ∧ verdict=unknown ∧ 唯一 gate=pass 的 progress 亦 unknown/unknown ∧ 全文 0 处 not-covered/refuted/absent → wrapper 判据全满足，记 exit=0 pass；降级明细落 `_tmp/fck-gate-negative.out`。
- pass determinism-rerun fc-1e8dd732e263d3d7 exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：重跑至 `_tmp/fck-rerun`（同 pin 命令），`diff -r <fc> _tmp/fck-rerun` 四文件逐字节一致后清理。
- pass frozen-fixtures fck-r1-frozen-fixtures exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts` → `capability-projection OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b` 全部不变；`node tools/field-observability/cli.mjs replay --fixtures tools/tests/fixtures/field-observability/replay` → 3/3 byteIdentical=true exit=0（三冻结夹具字节不变）。
- pass doc-checks fck-r1-doc-checks exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  证据：`npm run check:docs` 全绿；`node tools/check-doc-timeliness.mjs` 86 docs 零 dated 违规（owner doc §2/§4/§5/§6 增量全为现在时）。
- fail plan-status-check fck-r1-plan-status-check exit=1 残留两项、均归 lead closure 域（executor 无权触碰）：① duplicate section: Draft Review Record——本 plan 文件自带的重复节头（空节在前、实节在后），与 WI22 plan D3 同类的 pre-existing receipt 文法缺陷，执行指令限定本 plan 更新仅限勾选/Executor/Verification 留痕，故零改动；② independent closure acceptance required——`## Closure` 独立审计行归 lead 收口。执行侧 receipt 本身已按文法落盘（Execution Executor 行 + 9 条 verify 留痕，含本 fail 行如实登记）。

- pass plan-status-check fck-r1-plan-status-check exit=0 payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00
  - lead 修复本 plan 自带 duplicate 节头后复跑：receipt integrity PASS、exit 0；残余仅 closure-acceptance（归独立审计）。
- payload bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00 base=8211cb3acc9e4895071b417b1c0f443759494143 paths=["docs/design/field-observability-epistemics.md","docs/lessons/17-certificate-input-ready-is-not-certificate-representable.md","docs/lessons/README.md","docs/logs/2026/12-28.md","docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md","docs/plans/standalone/2026-12-28-0055-field-cert-kernel-credited-plan.md","tools/data/dsl-semantic-view/field-certificates/certificate-bundle-v1.json","tools/data/dsl-semantic-view/field-certificates/certificate-input-v1.json","tools/data/dsl-semantic-view/field-certificates/channel-registry-v1.json","tools/data/dsl-semantic-view/field-certificates/provenance.json","tools/field-coverage-certs.mjs","tools/field-observability/certificate.mjs","tools/field-observability/cli.mjs","tools/field-observability/gates.mjs","tools/tests/field-coverage-certs.test.mjs","tools/tests/field-observability.test.mjs"]
## Draft Review Record

- dispatch review #review-r1-2026-12-28-0055-field-cert-kernel-credited-plan-1-12b3c254 to rev-kernelfix
- 2026-12-27：第 1 轮评审记录：#review-r1-2026-12-28-0055-field-cert-kernel-credited-plan-1-12b3c254 裁定 **needs-changes（1 blocking + 4 NB）**，blocking 修复由 reviewer 逐字给定（"a one-line validation + one test extension inside the already-declared Phase 1 targets — no scope growth... ready for execution"）。
  - B1（已折入 Phase 1）：证书侧 `negationGate.unprovableChannels` 同规则校验 + T4 扩展到证书侧；显式 certifyInput 线程化；`mkdir -p _tmp`；T2 断言 legacy problem 字符串逐字保留。
  - 三项 open question 裁定 accept：① input-honest 重发（runId 变更）+ 新 runId 双登记；② `negationGate.unprovableChannels` 键位；③ kernel 仅通道级纪律（epistemic credit 留 emit 侧，二者不可达分歧）。
- 2026-12-28：iteration 2，共识 pass #review-r1-2026-12-28-0055-field-cert-kernel-credited-plan-1-12b3c254

## Closure

- dispatch audit #audit-2026-12-28-0055-field-cert-kernel-credited-plan-1-3f7a2c91 to audit-kernelfix
- accepted #audit-2026-12-28-0055-field-cert-kernel-credited-plan-1-3f7a2c91: independent closure audit PASS, cold rerun by audit-kernelfix (distinct from exec-kernelfix and rev-kernelfix). Keys re-run: kernel-tests 14/14 exit=0 (T1–T6, T2 asserts the verbatim legacy string "passing negation gate must yield coverage=not-covered and verdict=refuted"); emitter-tests field-coverage-certs 15/15 + field-channels 7/7 exit=0; cert-run re-derivation exit=0 (minted=4 degraded=3 gatePassedUnknown=1 registryValid=true bundleProblems=0, runId fc-1e8dd732e263d3d7, inputSha256=8f6bd996… = live e3-consumption.json sha, zero drift); authoritative cert-verify exit=0 `field-certificate-bundle-v1 fc-1e8dd732e263d3d7 verified=4`, progress stays coverage=unknown/verdict=unknown with negationGate.unprovableChannels=['mybatis-mapper-xml']; gate-negative-proof wrapper criterion met (raw inspect --strict exit=1 with exactly 3 gate=fail escalation certificates, all 4 certificates coverage/verdict=unknown/unknown, zero not-covered/refuted/absent conclusions); determinism-rerun byte-identical (diff -r clean); frozen-fixtures rows=12 mcpTools=29 fixtures=3 sha=201a0b01,b9982371,7bdac50b unchanged + replay 3/3 byteIdentical exit=0; npm run check:docs green (timeliness 86 docs clean); plan-status --check on this plan receipt integrity PASS, residual = independent closure acceptance only. Kernel contract audit of gates.mjs/certificate.mjs/cli.mjs vs HEAD confirms: additive-optional semantics (absent=[] byte-stable, keyless gates/certs verify unchanged, key written only when non-empty via makeNegationGate/orderCertificate); legacy problem string preserved verbatim for gate-passed ∧ empty-unprovable; cert-side negationGate.unprovableChannels validated with identical closed rules (closed universe/duplicates/types) in verifyCertificate + makeNegationGate + orderCertificate via shared validateUnprovableChannels; certifyInput explicitly threads entry.unprovableChannels into deriveVerdict and the gate; gate-failed branch unchanged (escalation triple still verifies gate-failed unknown/unknown). WI22 plan: only the one successor pass line appended after the historical fail cert-verify line (WI22 file untracked, content-verified; historical lines untouched); new runId registered in both plans; no dangling fc-5a4198450b498480 references in code (bundle re-emitted). Protection: e3-consumption.json sha=8f6bd996… zero drift; e3-consumption-engine.mjs/analyzed//frozen fixtures untouched; accepted deviation inputs.pinnedSha256 null→8f6bd996… (explicit --input-sha256 pin) recorded in Verification. Owner doc §2/§4/§5/§6 increments present-tense, no history narration; lesson 17 durable, correctly scoped (interface property, durable rules + promote), sufficient — no docs/bugs/ note warranted (no live defect: the verifier correctly refused an unrepresentable shape, now representable). WI22 roadmap tick observed in worktree but outside this plan's delivery paths (WI22 closure domain, attributed via git evidence, untouched here). Record-note adjudication: no docs/bugs/ record; lesson 17 is the durable carrier. Nothing ticked, nothing committed, docs/logs/ untouched. payload=bbddcd822416fb5a96430cfc5ea00ddee04aedf1fc23c4ad618dcc2ccb3b6f00 ownership=whole-files

## Deferred But Adjudicated

### runId 变更与 WI22 历史值共存

- Classification: `watch-only residual`
- Why Not Blocking Closure: 输入文档新增 `unprovableChannels` ⇒ runId（输入哈希）必然改变；新 runId 在本 plan Verification 登记，旧 `fc-5a4198450b498480` 仅存于 WI22 plan 历史行与 closure 记录，消费方（WI25）一律以 `<fc>/certificate-bundle-v1.json` 文件为消费面、以 verify exit=0 为准，不硬编码 runId。
- Successor Required: no

### WI22 plan pre-existing D3 receipt 文法缺陷

- Classification: `out-of-scope improvement`
- Why Not Blocking Closure: `plan-status-check`（对 WI22 plan）的残留失败属 pre-existing（重复 `## Draft Review Record` 节头 + `**` 包裹结论行），WI22 closure 已裁定为 lead/reviewer 收口动作；本 plan 仅追加 Verification 行，不修复该区。
- Successor Required: no（归 lead 收口，非独立 plan）

## Open Questions（draft review 需裁定）

1. **runId 变更接受度**：本 plan 选定「输入诚实承载 unprovableChannels ⇒ runId 改变 ⇒ bundle 重铸」；备选是「输入文档不变、仅在证书层注入该键」可保 runId 不变，但破坏 `certify --input certificate-input-v1.json` 的可复现闭环（certify 不再能从落盘输入重建 bundle）。请 reviewer 确认选定路径。
2. **键的落点**：`negationGate.unprovableChannels`（本 plan 选定，语义归属门）vs 证书顶层新键（需动 `CERTIFICATE_TOP_KEYS`）。若 reviewer 偏向顶层键，Phase 1 范围等价平移。
3. **kernel 是否同时强制 `epistemic === 'measured'` 才许 not-covered**：本 plan 按 audit ruling 字面口径只消费 unprovableChannels；若 reviewer 要求 kernel 也卡 epistemic，T2 需补对应负例。
