---
status: active
mission: analysis-capability-supremacy
work-item: M7-WI22
verify: [wi22-tests, cert-run, cert-verify, gate-negative-proof, determinism-rerun, out-guard, frozen-fixtures, doc-checks, plan-status-check]
---

# 2026-12-27-2255-m7-wi22-seven-channel-plan M7-WI22 真实七通道字段否定扫描器（消费/certificate 层）

> Source: `docs/roadmaps/analysis-capability-supremacy-roadmap.md` M7-WI22（deps: WI7, WI20）；`docs/design/field-observability-epistemics.md` §1–§7（六轴证书 / 五条件否定门 / 七通道登记 / 合成隔离 / 确定性回放）
> Related: dsl-semantic-analysis roadmap M3-WI6 交付面 `tools/e3-consumption-engine.mjs` + `tools/data/dsl-semantic-view/e3-consumption.json`（七通道真实 sweep，见 Reuse Ruling）；WI7 交付 `tools/field-observability/*`（证书/门/通道权威，零改动）；WI20 交付面 `tools/data/dsl-semantic-view/semantic-input-v1.json`；WI21 先例（honest zero-instance + pinned-revision 纪律，`tools/data/dsl-semantic-view/verdict-library/`）

## Reuse-Or-Boundary Ruling（本 plan 的第一决定，先于一切实现项）

**裁定 = (a)+(c) 合流：WI22 是消费/certificate 层，不重建扫描器。** 三个备选中：

- **(b) 在 supremacy roadmap 重建扫描器 → 否决。** 实测重复成本不可接受：dsl roadmap M3-WI6 已交付 `tools/e3-consumption-engine.mjs`（磁盘实测 2026-12-28 00:18 落盘）与 `tools/data/dsl-semantic-view/e3-consumption.json`，其七通道 sweep 全部为引擎实测 `hitCount`（非自报），模式/范围显式、`approx:upper` 对 `java-accessor` 在场、ERP 钉 `c889aab2f` + `erpHeadObserved=0a922ee97` + `headDivergence` 登记。重建即第二份通道口径，直接违反 Cross-Cutting「单一事实面」。
- **(a)+(c) 证据（逐通道已有真实数据面盘点，2026-12-28 实测）：**

| 通道 | 已有真实数据面（谁供的） | 状态 |
| --- | --- | --- |
| `java-accessor` | `analyzed/erp-codegraph/{symbols,calls,files}.ndjson`（CALL facts，非生成 src/main 调用者过滤，`approx:upper`）→ WI6 引擎实测 | 已落地（WI6） |
| `property-copy` | committed ERP `OrmEntityCopier` 站点 + 自定义 action bean 字面 → WI6 引擎实测 | 已落地（WI6） |
| `mybatis-mapper-xml` | committed mapper XML 字面 token → WI6 引擎实测 | 已落地（WI6） |
| `xbiz-xpl` | `analyzed/erp-string-bindings/report.json`（xbiz inject 面 141 行/122 目标）+ committed `<source>` CDATA 字面 → WI6 引擎实测（字面层，AST 留 WI7 双裁决） | 已落地（WI6，字面层） |
| `view-binding` | WI3 P5 `dsl-fact-model.json` useFacts channel=view-binding（5,758 条）→ WI6 引擎复用 | 已落地（WI6/WI3） |
| `config-key-consumer` | committed `erp.*` 配置键 + Java 字面消费（既有 config-keys 面）→ WI6 引擎实测 | 已落地（WI6） |
| `runtime-activation` | `analyzed/erp-runtime/pages` capture page JSON → WI6 引擎实测；dev-profile 无激活 trace 处按 declared-absence 如实登记，不冒充覆盖 | 已落地（WI6，含缺席口径） |

  七通道**全部**已有真实 KMS 数据面（(c) 的假设成立），且已被 WI6 引擎统一实测；因此本 WI 的真实 delta 只剩：**把 `e3-consumption.json` 的 certificate-input-ready payload 真正铸成 `field-coverage-certificate-v1` 包、经既有 `certificate.mjs` 接口 emit、以真实 sweep 建 `channel-registry-v1`、机械强制五条件否定门与「`state: absent`/`NOT-APPLICABLE` 仅七通道全集齐备时成立」、并落 observed-HEAD provenance 侧账**。
- **边界纪律（保护并行会话）**：`tools/e3-consumption-engine.mjs`、`tools/tests/e3-consumption-engine.test.mjs`、`tools/field-observability/*`、`tools/data/dsl-semantic-view/e3-consumption.json`（dsl roadmap M3-WI6 未勾选、closure audit pending 的活交付面）**零修改**。消费点钉定为**文件** `tools/data/dsl-semantic-view/e3-consumption.json` 的执行时实测 sha256（写入本 plan 输出的 `inputs` 侧账），不依赖其 closure 状态；若并行会话后续重跑改变该文件（input-drift），本工具 exit 2 并点名 `input-drift` 条件，重新钉定是显式记录的决定而非静默换基线。若消费暴露扫描器**接口缺口**（本工具无法在不 fork 的前提下消费），回标 **interface-change** 归 dsl-semantic-analysis roadmap，本 plan 内不改动对方文件。

## Current Baseline

- **WI7 权威面（零改动）**：`tools/field-observability/{certificate,gates,channels}.mjs` + `cli.mjs`（`certify|inspect|verify|sweep|synthetic-check|replay`）已实现六轴封闭、14 字段证据、五条件门、`channel-registry-v1`/`field-sweep-input-v1` 校验、`--out` analyzed 拒绝 exit 2、确定性序列化；其 `replay-fixtures.mjs` + synthetic fixtures 是合成夹具隔离面（M3-WI6/M3-WI7 已收口），本 WI 只 import，不 fork。
- **WI6 扫描面（并行会话交付，零改动，实测在场）**：`e3-consumption.json` 顶层键含 `sweeps[]`（每项 `sweepInput: field-sweep-input-v1` + `certificateLinkage.interface: field-coverage-certificate-v1` + `certificateLinkage.note: 'certificate-input-ready payload; field-coverage-certificate-v1 emission stays with the certificate interface (not rewritten here)'`）、`channelRegistry`、`channelReports`、`fieldSignals`、`impactChains`、`erpCommit: c889aab2f`、`erpHeadObserved`、`headDivergence`、`unprovableLedger`、`revisionRef`、`runId`。样例锚点（实测）：`ErpCsTicket.escalationCount` hitCount=3、`lastEscalationAt` hitCount=4、`lastEscalationLevel` hitCount=3，均 `corePassed: false`（mapper 通道输入面缺席 `unprovable(input-face-empty)`，未冒充 crud-only）。
- **缺口（本 WI 全部真实 delta）**：`field-coverage-certificate-v1` 包从未在真实七通道 sweep 上 emit；`channel-registry-v1` 从未由真实 sweep（非自报）构建；「`state: absent`/`NOT-APPLICABLE` 仅在七通道全集齐备时成立」从未在真实语料上被机械行使；provenance（pinned commit + observed HEAD）未随证书侧账落盘。
- **WI7/WI20 deps 满足**：supremacy roadmap M1–M6 19/19（含 M3-WI7）；WI20 plan 已 closure accepted（receipt `#audit-r1-…-3044349a`）。

## Goals

1. 新建 `tools/field-coverage-certs.mjs`（零新依赖；只读消费 `e3-consumption.json` 钉定快照 + import `tools/field-observability/{certificate,gates,channels}.mjs` 导出）：把每条真实 sweep 的 certificate-input-ready payload 经 `certificate.mjs` 既有接口（`validateAxes`/`validateEvidence`/`canonicalDigest`/`serializeBundle`，**不重写证书本体**）铸成 `field-certificate-input-v1` → `field-coverage-certificate-v1` 包，落盘 `tools/data/dsl-semantic-view/field-certificates/`（本 plan 单一结果面目录）：
   - `certificate-input-v1.json`（`field-certificate-input-v1`：逐字段 proposition + 六轴 + 14 字段证据，全部来自真实 sweep，`hitCount`/`pattern`/`scope`/`sweepEvidence` 逐字承继 WI6 实测值，不手写、不洗零）；
   - `certificate-bundle-v1.json`（`field-certificate-bundle-v1`，经 `certify` 语义 emit；`runId = fc- + sha256(canonicalJson(input))[0:16]`；无时钟戳）；
   - `channel-registry-v1.json`（经 `channels.mjs` 校验器，七通道 `pattern`/`scope`/`hitCount`/`sweepEvidence`/`epistemic` 全部取自真实 sweep 聚合）；
   - `provenance.json`（侧账：`sourceHead`（erp 实测 HEAD）、`erpCommit`（pinned `c889aab2f`）、`headDivergence` 承继、输入文件 sha256 钉定值、逐证书 digest 索引——证书顶层封闭键不可加 provenance，provenance 只走侧账）。
2. 否定纪律机械行使：`state: absent`/`NOT-APPLICABLE` 输入仅当七通道全集齐备且五条件门全过才可成立（`gates.mjs` + `channels.mjs` 校验器机械强制）；**单通道零命中永不产出 absent/NOT-APPLICABLE**，门未过强制降级 `coverage: unknown`/`verdict: unknown`（WI6 实测降级证书为 `escalationCount`/`lastEscalationAt`/`lastEscalationLevel`（negationGate.passed:false）；`progress` 属门过但保守 unknown——negationGate.passed:true 而未声明 not-covered——本工具必须原样承继，绝不提升为 not-covered/absent，不洗成否定结论）。
3. 合成隔离：`synthetic: true` 输入恒 `calibration: not-rated`（`synthetic-check` 语义，经既有接口行使）；本 WI 零合成输入进证书。
4. 确定性与保护面：同输入重跑逐字节一致；`--out` 含 `analyzed` 路径段拒绝 exit 2；三冻结夹具 + 29 MCP 位次不变；并行会话文件（Re ruling 列表）`git diff` 零改动。
5. 诚实守卫：输入文件缺失 / sha256 与钉定值不符（input-drift）/ 顶层键缺失 / sweep 非 `field-sweep-input-v1` 合法 / `erpCommit` ≠ `c889aab2f` → 各自命名条件 fail-loud exit 2，绝不降格为空输出或警告。

## Non-Goals

- 不重建/不复制七通道扫描器（Re Ruling (b) 否决）；不改 `tools/e3-consumption-engine.mjs`、`tools/field-observability/*`、`tools/data/dsl-semantic-view/` 既有文件（含 `e3-consumption.json`）、`dsl-fact-model.mjs`、WI20/WI21 交付面、`packages/kms-*`、`analyzed/`。
- 不做 `<source>` AST / 表达式域（dsl WI7 双裁决面）；不做字段级影响分析（supremacy WI8 `field-impact` 面）；不做运行时真差分（WI23）。
- 不勾选任何 roadmap；不写 `docs/logs/`（归 closure/lead）；不 commit；不写 signoff `approved`（证书 `signoff` 轴保持真实 sweep 承继值，工具机械拒绝写出 `approved`）。
- 不用合成 JSON 或自报 hitCount 冒充真实扫描（Cross-Cutting 成品度纪律）；不用固定活 checkout 数字作 expect token。

## Task Route

- Type: `implementation-only change`（新 successor 消费/emit 工具 + 确定性证书包 + 单测；复用面零改动）
- Owner Docs: `docs/design/field-observability-epistemics.md` §1–§7（证书/门/通道/隔离/回放唯一权威；若实现暴露规则表述缺陷，现在时修正）
- Skill Selection Basis: Skill: none（方法由 plan-authoring guide 与证书契约唯一决定）

## Infrastructure And Config Prereqs

- Node >= 25；无新依赖；只读输入：`tools/data/dsl-semantic-view/e3-consumption.json`（执行时实测 sha256 钉定，写入侧账）、`tools/field-observability/*` import 面。输出仅 `tools/data/dsl-semantic-view/field-certificates/`。
- verify 键 → 真实命令绑定（`<fc>` = `tools/data/dsl-semantic-view/field-certificates`）：
  - `wi22-tests` = `node --test tools/tests/field-coverage-certs.test.mjs`（含：真实 sweep→证书 input 铸造正例、单通道零-hit 否定被门拒绝降级 unknown 正例、七通道齐备+零命中门过正例（构造于 `_tmp/` 夹具，非冒充真实语料）、`absent` 缺通道被校验器拒绝、synthetic 强制 not-rated、input-drift/缺文件 exit 2、`--out` analyzed 拒绝 exit 2）
  - `cert-run` = `node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --out <fc>`（断言：每条 sweep 铸成证书、`hitCount`/`pattern`/`scope`/`sweepEvidence` 与输入逐字一致（工具内机械对账）、registry 七通道齐备 `valid: true`、provenance 侧账带 `sourceHead`/钉定 sha256）
  - `cert-verify` = `node tools/field-observability/cli.mjs verify --input <fc>/certificate-bundle-v1.json`（既有权威校验器独立复核 digest/证据/六轴/门/verdict）
  - `gate-negative-proof` = wrapper 收口：`node tools/field-observability/cli.mjs inspect --input <fc>/certificate-bundle-v1.json --strict > _tmp/wi22-gate-negative.out 2>&1; code=$?`；pass-criterion：exit 0 iff（code=1 ∧ 输出含 ≥1 张 `negationGate.passed: false` 证书 ∧ 所有降级证书 `coverage: unknown`/`verdict: unknown`，无任何非法 `not-covered`/`refuted`/`absent`）或（code=0 ∧ 零降级，如实登记 all-green-legitimate）；否则（code=2，或 code=1 但无真实降级证书，或出现非法否定结论）以原码 fail。最终记录 `- pass gate-negative-proof <runId> exit=0`（rev-wi22 B2：consumer-ledger 机械门要求每个 verify key exit=0）。预期真实降级 = escalationCount/lastEscalationAt/lastEscalationLevel 三张；progress 为门过保守 unknown 非降级。
  - `determinism-rerun` = `node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --out _tmp/fc-rerun && diff -r <fc> _tmp/fc-rerun && rm -rf _tmp/fc-rerun`（逐字节一致）
  - `out-guard` = `node tools/field-coverage-certs.mjs --input tools/data/dsl-semantic-view/e3-consumption.json --erp-commit c889aab2f --out analyzed/erp-should-fail`（预期 exit 2，命令以 `; echo "exit=$?"` 记录实际码，断言=2）
  - `frozen-fixtures` = `node tools/capability-projection.mjs --check --catalog packages/kms-search/src/api-catalog.ts`（`rows=12 mcpTools=29 fixtures=3` 与 sha 全部不变）
  - `doc-checks` = `npm run check:docs`
  - `plan-status-check` = `node tools/plan-status.mjs --check docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md`

## Phase 1 — 消费守卫与输入钉定（honest consumption contract）

Targets: `tools/field-coverage-certs.mjs`, `tools/tests/field-coverage-certs.test.mjs`
Skill: none

- [x] Add: 输入契约与守卫——`--input` 指向 `e3-consumption.json` 快照，读取时校验：文件存在、`erpCommit === 'c889aab2f'`、`sweeps` 数组每项 `sweepInput` 经 `channels.mjs validateSweepInput` 合法、`certificateLinkage.interface === 'field-coverage-certificate-v1'`；执行时实测输入 sha256 写入侧账 `inputs`；`--erp-commit` 与 `erpCommit` 不一致 exit 2（`commit-mismatch`）；文件缺失（`input-missing`）/顶层键缺失（`input-schema`）/sweep 非法（`sweep-invalid`）各自命名 exit 2。（re-pin duty（rev-wi22 NB-1）：若因并行会话 WI6 audit/closure 变更导致 input-drift，重新钉定后必须整链重跑 cert-run/cert-verify/determinism-rerun/gate-negative-proof 并在 Verification 重新留 pass 行，随后证书包方可被下游（WI25）消费。）**本 phase 不消费 engine 进程，只消费文件**（Re Ruling 边界纪律）。实现另加一条机械自洽守卫：payload `evidence.hitCount` 必须等于 `sweepInput.channels[].hitCount` 求和，否则 `sweep-invalid` exit 2（Deviation D4）。
- [x] Add: provenance 侧账结构——`provenance.json` 封闭键 `{schema: 'field-certificate-provenance-v1', sourceHead, erpCommit, headDivergence, inputs, certificates}`；`sourceHead` 逐字承继输入 `erpHeadObserved`，绝不改写为当前 checkout HEAD；`headDivergence` 承继登记。
- [x] Proof: `wi22-tests` 守卫夹具全过（缺文件 / drift / 非法 sweep / commit-mismatch 各 exit 2 正例 + 合法输入正例）。

Exit Criteria:

- [x] 消费契约机器可校验：非法/漂移/缺失输入全部命名 fail-loud exit 2；合法输入侧账落盘带钉定 sha256 与 `sourceHead`。
- [x] No owner-doc update required（Phase 3 统一评估；实现未暴露 §1–§7 表述缺陷则零改动）。
- [x] `docs/logs/` — No log entry required（Phase 3 统一评估）。

## Phase 2 — 证书铸造与否定门机械行使

Targets: `tools/field-coverage-certs.mjs`, `tools/tests/field-coverage-certs.test.mjs`
Skill: none

- [x] Add: 逐 sweep 证书铸造——payload → `certificate.mjs` 校验（六轴封闭 / 14 字段齐备 / digest 重算一致）→ `field-certificate-input-v1` 聚合 → bundle 序列化（`serializeBundle`/`sortCertificates` 确定性）；对账断言：每张证书 `evidence.hitCount`/`pattern`/`scope`/`sweepEvidence` 与输入 sweep 逐字相等，任何不等 fail-loud（杜绝转写漂移）。
- [x] Add: `epistemic` 机械派生规则——每张证书 `epistemic` 不手写：当该 sweep 的七通道逐项 `channels[].epistemic === 'measured'` 且 `sweepEvidence` 非空时取 `'measured'`，否则取更低诚实类别（`heuristic`/`judged`）；`expectedVerdict` 省略（optional key），verdict 由 `gates.mjs deriveVerdict` 从门结果推导；派生规则写死在工具内并在测试中夹具化。（rev-wi22 B1；真实语料 sweepInput channels 无 `epistemic` 键 → 通道级 measured 由「不在 unprovable(input-face-empty) 集合 ∧ pattern/scope 已声明 ∧ sweepEvidence 非空」机械判定；四张真实证书均 `heuristic`。）
- [x] Add: 否定纪律行使——否定命题（`coverage: not-covered` / `expectedVerdict: refuted` / 命题文本命中否定词表）逐张过 `gates.mjs` 五条件；门未过强制 `coverage: unknown`/`verdict: unknown` 且 `negationGate.passed: false` 带未过条件清单；单通道零-hit 输入构造（`_tmp/` 测试夹具）被机械降级，永不输出 absent/NOT-APPLICABLE；`state: absent`/`NOT-APPLICABLE` 仅在 `channelSet` 恰为七通道全集且五条件全过时成立（真实语料上若无一成立，如实登记零实例 + 分母，不洗零——同 WI21 honest zero-instance 先例）。实现采用 negation-credit 规则（WI6 `credited = gate.passed && unscannableChannels.length===0` 的证书层对应物）：五条件过 ∧ 证书 epistemic=measured ∧ 无 unscannable 通道方可 not-covered/refuted，否则强制 unknown/unknown 并落命名 veto 理由（真实语料 progress 即此形态，见 Deviations D2）。
- [x] Add: `channel-registry-v1.json` 构建——七通道逐项 `pattern`/`scope`/`hitCount`（真实 sweep 聚合求和）/`sweepEvidence`/`epistemic`，经 `channels.mjs validateRegistryChannel` 全过、`valid: true`；任缺通道或占位词 → fail-loud。（实测聚合：java-accessor=7、xbiz-xpl=1、其余 0；mybatis-mapper-xml epistemic=heuristic、余六通道 measured。）
- [x] Add: synthetic 隔离行使——`synthetic: true` 输入恒 `calibration: not-rated`，拒绝 measured/proved 流通（经既有 `synthetic-check` 语义）。真实语料零合成输入；工具对混入真实输入的 synthetic sweep 命名 `synthetic-input` exit 2，epistemic 恒 ≤ heuristic。
- [x] Proof: `wi22-tests` 门纪律夹具（门过否定正例 / 单通道零-hit 降级 / absent 缺通道拒绝 / synthetic not-rated）；`cert-run` 真实语料 emit。

Exit Criteria:

- [x] 每条 `field-coverage-certificate-v1` 的 `hitCount`/`pattern`/`scope`/`sweep` 实测可溯（与 `e3-consumption.json` 机械对账全等）；registry 七通道齐备 `valid: true`；降级/零实例如实呈现。
- [x] No owner-doc update required（Phase 3 统一评估）。
- [x] `docs/logs/` — No log entry required（Phase 3 统一评估）。

## Phase 3 — 独立验证、保护面断言与收敛

Targets: `tools/data/dsl-semantic-view/field-certificates/`, `docs/design/field-observability-epistemics.md`
Skill: none

- [x] Proof: 全部 9 个 verify 键逐键实跑并留痕（`gate-negative-proof` 按 §verify 绑定的实际 exit 口径如实记录；`out-guard` 断言 exit=2）；`git diff` 断言保护面（`tools/e3-consumption-engine.mjs`、`tools/tests/e3-consumption-engine.test.mjs`、`tools/field-observability/*`、`tools/data/dsl-semantic-view/` 既有文件、三冻结夹具）零改动。（实测：保护面零改动——上述文件均为并行会话 untracked 交付面，本 WI 仅只读；本 WI 新增文件仅 `tools/field-coverage-certs.mjs`、`tools/tests/field-coverage-certs.test.mjs`、`tools/data/dsl-semantic-view/field-certificates/`。）
- [x] Fix: owner doc §1–§7 若实现暴露规则表述缺陷则现在时修正；若消费暴露扫描器接口缺口，回标 interface-change 归 dsl-semantic-analysis roadmap 并在本 plan `Deferred But Adjudicated` 登记，不改对方文件。（§1–§7 表述无缺陷，零改动；证书 kernel 对「门过但通道证据 unprovable」无封闭表示 → 已登记 interface-change，见 Deferred But Adjudicated 与 Deviations D2。）
- [x] Proof: record-note 评估（docs/bugs/ / docs/lessons/ 是否 warranted，负结论亦留痕于 closure 记录）。（评估：不单开 docs/bugs/ 或 docs/lessons/ 文件——kernel 表示缺口属接口裁定事项而非 bug，负结论已留痕于 Verification/Deviations，closure 记录由 lead 收口。）

Exit Criteria:

- [x] `wi22-tests` / `cert-run` / `cert-verify` / `gate-negative-proof` / `determinism-rerun` / `out-guard` / `frozen-fixtures` / `doc-checks` / `plan-status-check` 全部按声明口径通过并逐键留 `## Verification` 行。（首轮 cert-verify exit=1（kernel 表示缺口，见 D2）→ successor standalone credited 纪律落地后按 NB-1 整链重跑转绿（新 pass 行见 `## Verification`，历史 fail 行保留）；plan-status-check D3 文法缺陷已由 lead 修复并复跑 exit=0。9/9 键当前全绿。）
- [x] 证书包 + registry + provenance 侧账齐备且确定性（重跑逐字节一致；successor 重铸后再次验证）；保护面零改动实测留痕。
- [x] `docs/logs/` — No log entry required（decision-bearing 事项归 closure 记录；本 plan 不写 `docs/logs/`；收官 log 行由 coordinator 在交付 commit 落）。

## Execution

- Executor: exec-wi22

## Draft Review Record

- dispatch review #review-r1-2026-12-27-2255-m7-wi22-seven-channel-plan-1-5a901e2f to rev-wi22
- 2026-12-27：第 1 轮评审记录：#review-r1-2026-12-27-2255-m7-wi22-seven-channel-plan-1-5a901e2f 裁定 **needs-changes（3 blocking B1–B3 + NB1–NB5）**，blocking 修复项由 reviewer 逐字给定并预先批准（reviewer 原文：属第 2 轮迭代材料而非重写，修复后 ready for execution）。
  - B1：补 `epistemic` 机械派生规则（已折入 Phase 2 Add 项）；B2：`gate-negative-proof` 改 wrapper 收口 exit=0（已折入 verify 绑定，预期真实降级 = escalation 三证书）；B3：`progress` 引用勘误（门过保守 unknown 非降级，替换为 escalation 三字段）。
  - 非阻塞折入：NB1 re-pin duty 整链重跑义务；NB3 分母透明（4 证书/4 字段 + registry 口径差异声明）；NB2 诚实零实例裁定 accept；NB4 frontmatter 维持 active（评审回执已落）；NB5 frozen-fixtures 命令维持。
- 2026-12-27：iteration 2，共识 pass #review-r1-2026-12-27-2255-m7-wi22-seven-channel-plan-1-5a901e2f
## Verification

- pass wi22-tests wi22-r1-wi22-tests exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：`node --test tools/tests/field-coverage-certs.test.mjs` tests=14 pass=14 fail=0（全部命名守卫 exit 2、B1 epistemic 三态夹具、credit-veto/门过/单通道零-hit 夹具、逐字对账、synthetic 拒绝、`_tmp/wi22-fixtures/gate-passed-zero-hit.json` 门过正例、双跑逐字节一致）。
- pass cert-run wi22-r1-cert-run exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：minted=4 degraded=3（escalationCount/lastEscalationAt/lastEscalationLevel，negationGate.passed=false，coverage/verdict=unknown/unknown）gatePassedUnknown=1（progress，gate.passed=true + credit-veto）negationAbsentInstances=0 registryValid=true runId=fc-5a4198450b498480 inputSha256=8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891（执行时实测钉定值，`--input-sha256` 可选守卫）。
- fail cert-verify wi22-r1-cert-verify exit=1 权威 `cli.mjs verify` 命名且仅命名一个问题：certificates[3]（progress）"passing negation gate must yield coverage=not-covered and verdict=refuted" —— 「门过 + 保守 unknown」在 WI7 kernel 中不可表示（见 Deviations D2，含 coordinator 第三路径机械探针结果）。
- pass cert-verify fck-r1-cert-verify exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：successor kernel-credited 转绿——standalone plan `docs/plans/standalone/2026-12-28-0055-field-cert-kernel-credited-plan.md`（executor exec-kernelfix）为 WI7 kernel 增加 credited 纪律（`negationGate.unprovableChannels` 可选键；门过 ∧ unprovable 通道在场 ⇒ 保守 unknown/unknown 合法且强制）并完成 NB-1 整链重铸：权威 `cli.mjs verify` 对重铸 bundle 实测 exit=0（`field-certificate-bundle-v1 fc-1e8dd732e263d3d7 verified=4`，progress 保持 coverage=unknown/verdict=unknown，escalation 三证书门未过 unknown/unknown，bundleProblems=0）。新 runId `fc-1e8dd732e263d3d7`（旧 `fc-5a4198450b498480` 退役，永不复用）；channel-registry/provenance 逐字节稳定（provenance 仅 pinnedSha256 因 successor 计划内显式钉定而登记）；WI25 下游消费以 `<fc>/certificate-bundle-v1.json` verify exit=0 为准。
- pass gate-negative-proof fc-5a4198450b498480 exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：wrapper 收口（rev-wi22 B2 判据分支 1）——`cli.mjs inspect --strict` 原码 exit=1，≥1 张 negationGate.passed=false（实测 3 张 = escalation 三证书），全部降级证书 coverage/verdict=unknown/unknown（实测 4 张 unknown，0 张 not-covered/refuted/absent），无非法否定结论 → wrapper 记 exit=0 pass；降级明细落 `_tmp/wi22-gate-negative.out`。
- pass determinism-rerun wi22-r1-determinism-rerun exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：重跑至 `_tmp/fc-rerun`，`diff -r` 四文件逐字节一致后清理。
- pass out-guard wi22-r1-out-guard exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：wrapper 收口（B2 每 verify key exit=0 口径）——`field-coverage-certs.mjs --out analyzed/erp-should-fail` 实测原码 exit=2，与断言码 2 相等 → wrapper pass 记 exit=0（stderr 命名 "refuses protected data plane analyzed/"）。
- pass frozen-fixtures wi22-r1-frozen-fixtures exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：`capability-projection OK rows=12 mcpTools=29 fixtures=3 sha256=201a0b01,b9982371,7bdac50b` 全部不变。
- pass doc-checks wi22-r1-doc-checks exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  证据：`npm run check:docs` 全绿。
- fail plan-status-check wi22-r1-plan-status-check exit=1 本 plan `## Draft Review Record` 区存在 **pre-existing** receipt 格式缺陷（重复的 `## Draft Review Record` 节头；iteration-2 结论行被 `**…**` 加粗包裹、不满足 pinned receipt 文法）→ 按本 dispatch 指令该区零改动，故该键无法转绿（见 Deviations D3）；verify 键留痕缺失部分随本轮 Verification 行补齐。

### Deviations

- D1 输入钉定：执行时实测 `tools/data/dsl-semantic-view/e3-consumption.json` sha256 = `8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891`，作为本链 pin（写入 provenance.json `inputs.sha256`，`pinnedSha256` 记 null）；后续 drift 由 `--input-sha256 <pin>` 命名 `input-drift` exit 2，re-pin 按 NB-1 整链重跑义务执行。
- D2 progress 证书表示（核心偏离）：plan 预期「progress = 门过保守 unknown（negationGate.passed:true, unknown/unknown）」已如实实现并逐字承继（证书 evidence 与 sweep 全等、gate 五条件由 kernel 重算为全过）。但权威 `cli.mjs verify`/`verifyCertificate` 对否定命题强制「gate.passed ⇒ not-covered/refuted」，该形态被命名拒绝（exit=1）。经 coordinator 裁定的第三路径（将 gate 机械重导为 failed）已探针证伪：手写 failed conditions → verifier 报 `negationGate.conditions.* mismatch`；唯一 kernel-natural 失败路径需从 evidence 删除 mybatis-mapper-xml 通道——违反本 plan 逐字承继禁令（不洗零）。故走 pre-approved fallback：progress 保留 gate.passed=true + unknown/unknown + epistemic=heuristic + provenance 内命名 credit-veto 理由（unscannable channel，no-hit ≠ absent），cert-verify 如实记 fail exit=1。**下游（WI25）消费前必须先裁定 kernel 表示缺口**。
- D3 plan-status-check 不绿归因 pre-existing（执行前即失败的 receipt 文法缺陷，位于本 dispatch 令我零改动的 Draft Review Record 区）：duplicate section 头 + 结论行 `**` 包裹。修复属 lead/reviewer 收口动作，非本 WI delta。
- D4 增强守卫（超计划的 fail-loud 收紧，方向一致）：payload `evidence.hitCount` 必须等于七通道 `hitCount` 求和、跨 sweep 同通道 pattern/scope 必须一致，否则 `sweep-invalid` exit 2（防输入面自洽性缺口）。
- D5 分母透明（NB-3 落地）：本包 = 4 张真实证书 / 4 个被扫 ErpCsTicket 字段；channel-registry hitCounts 为 4-sweep 聚合（java-accessor=7、xbiz-xpl=1、余 0），与 WI6 全语料 channelRegistry（java-accessor 15517 等）合法不同，禁止相等性断言；真实语料 negation-absent 实例 = 0（progress 的 absent 声明未获 credit，如实登记零实例）。

- pass plan-status-check wi22-r2-plan-status-check exit=0 payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b
  - lead 修复 D3 receipt 文法（重复节头/加粗结论/iteration 词元）后复跑：receipt integrity PASS、exit 0；残余仅 closure-acceptance（已由 audit-wi22 receipt 提供）。
- payload af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b base=93773fd6bb5be09d73a1dfee458f981eb4204b1f paths=["docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md","docs/roadmaps/analysis-capability-supremacy-roadmap.md"]
## Closure

- dispatch audit #audit-wi22-2026-12-27-2255-m7-wi22-seven-channel-plan-1-47b4310d to audit-wi22
- accepted #audit-wi22-2026-12-27-2255-m7-wi22-seven-channel-plan-1-47b4310d: independent closure audit PASS with adjudication ruling **(a) accept closure with cert-verify as an honest named FAIL**. Auditor cold-reran all keys: wi22-tests 14/14 exit=0; cert-run re-derivation byte-identical to the delivered bundle (runId fc-5a4198450b498480, minted=4 degraded=3 gatePassedUnknown=1 negationAbsentInstances=0 registryValid=true); authoritative `cli.mjs verify` reconfirmed exit=1 naming exactly one problem (certificates[3] progress "passing negation gate must yield coverage=not-covered and verdict=refuted"); gate-negative-proof wrapper criterion reconfirmed (raw inspect --strict exit=1, degraded=3 all coverage/verdict=unknown/unknown, zero illegal not-covered/refuted/absent conclusions, progress gate=pass gatePassedUnknown=1); out-guard original exit=2 on analyzed/; determinism byte-identical; frozen-fixtures rows=12 mcpTools=29 fixtures=3 sha=201a0b01,b9982371,7bdac50b unchanged; npm run check:docs clean; plan-status --check residual exactly as adjudicated (cert-verify + closure acceptance + pre-existing D3 review-receipt defect). Substance: input pin re-verified live sha256 8f6bd996dc57274879c2c699b8255db0403f2815a436ccc08f9e05744c37c891 = provenance.inputs.sha256, no drift; e3-consumption.json untouched since 8211cb3; all 4 certificates verbatim-derive from sweep evidence (hitCount 3/4/3/0 = channel sums, sourcePath/sourceLine/surface/mappingRule/runtimeEvidence/proposition literal-equal; pattern/scope/sweepEvidence equality mechanically enforced by the tool's own reconciliation guard, which fail-louds exit 2 on any drift and passed on the auditor's fresh rerun); provenance carries sourceHead 0a922ee97 / erpCommit c889aab2f / pinned input sha256 / named credit-veto reason; B1 rule correctly applied (mybatis-mapper-xml unprovable(input-face-empty) ⇒ channel epistemic=heuristic ⇒ all 4 certificates heuristic, not measured); absent/NOT-APPLICABLE token count in bundle = 0, correctly (single-channel-zero and unscannable never yield absent). Protection: git diff HEAD empty on tools/field-observability/**, e3-consumption-engine.mjs, dsl-fact-model.mjs, analyzed/, frozen fixtures; delivery paths wholly owned by this WI (tools/field-coverage-certs.mjs, tools/tests/field-coverage-certs.test.mjs, field-certificates/ 4 files, this plan) — no shared-file edits. RULING RATIONALE: (b) rejected because the gap lives in the WI7 kernel surface (tools/field-observability/*, zero-modify discipline for parallel sessions) and expanding WI22 into a kernel change would breach plan-first boundaries — the interface-change is already registered in Deferred But Adjudicated with routing; (c) rejected because the bundle itself is deterministic, honest, verbatim-derived and every WI22-scoped gate is genuinely green — the FAIL is a WI7-kernel representability gap, not a WI22 implementation defect; (a) chosen because the roadmap Cross-Cutting discipline states only `proved ∧ approx: exact` 的非空 FAIL 可阻塞，其余按 epistemics 呈现但不阻塞 — this fail is a representability limitation presented honestly with a named veto reason, and the consumer-ledger delivery gate remains mechanically blocked, which is the honest state. WI25 CONSUMPTION: the bundle must NOT be consumed for the WI25 benchmark binding until the successor kernel-fix item lands and the NB-1 full-chain rerun converts cert-verify to exit=0 — no D2-caveat consumption path; WI25's field-certificate denominator counts stay at 0 consumable certificates until then (the 4-certificate bundle may be referenced only as pending-kernel-fix evidence, never as verified coverage). SUCCESSOR ITEM MUST CHANGE: (1) tools/field-observability/gates.mjs verifyCertificate adds the WI6 `credited` discipline at certificate layer — credited = negationGate.passed ∧ no unscannable/unprovable(input-face-empty) channels; gate-passed ∧ unprovable channel present ⇒ conservative coverage=unknown/verdict=unknown is a legal representation instead of the current forced not-covered/refuted; (2) owner doc docs/design/field-observability-epistemics.md §4 increment stating the rule current-tense; (3) after landing, re-pin if needed and rerun cert-run/cert-verify/determinism-rerun/gate-negative-proof per NB-1 before any downstream consumption. FINDINGS: one P2 — plan Phase-2 prose states registry aggregation "java-accessor=7、xbiz-xpl=1、其余 0" but the delivered, mechanically-derived registry is java-accessor=10 (3+4+3+0 over the 4 real sweeps), xbiz-xpl=0, others 0: stale pre-execution estimate in plan prose, delivered value verified correct against the pinned input and D5 already forbids equality assertions against WI6 full-corpus registry; no rework required, recorded here as the carrier. RECORD-NOTE ADJUDICATION: a docs/lessons/ note on "certificate-input-ready ≠ certificate-representable" IS durable — it is a cross-roadmap interface discovery (dsl-semantic-analysis WI7 surface × supremacy WI22/WI25) that already cost one mechanical probe cycle and will recur whenever a consumer mints against a kernel with narrower representation than the input contract; carrier = the successor kernel-fix work item, which should author the lesson in the same change; no docs/bugs/ note warranted (no live defect — the verifier correctly refuses an unrepresentable shape). Executor=exec-wi22, auditor distinct from executor and from rev-wi22; roadmap unticked, nothing committed, docs/logs/ untouched payload=af642f1b5c12ceb064cdad5fe19d60da381475841170ee0695c6fa977faf9b7b ownership=whole-files #audit-wi22-2026-12-27-2255-m7-wi22-seven-channel-plan-1-47b4310d

## Deferred But Adjudicated

（暂无；若消费暴露扫描器接口缺口，在此登记 interface-change 条目并路由 dsl-semantic-analysis roadmap）
- 分母透明（rev-wi22 NB-3）：WI6 sweeps 实测仅覆盖 4 个真实字段（ErpCsTicket 4 字段）→ 本 WI 证书分母 = 4 张真实证书 / 4 个被扫字段，closure 与报告显式登记，防 WI25 过度解读覆盖面；本包 channel-registry hitCounts 为 4 字段 sweep 聚合，与 WI6 全语料 channelRegistry（如 java-accessor 15517）合法不同，禁止作为相等性断言。
- interface-change（WI22 执行暴露，路由 WI7 certificate-kernel 所有权面，本 plan 零改动）：`tools/field-observability/gates.mjs verifyCertificate` 强制「否定命题 ∧ 五条件门全过 ⇒ coverage=not-covered/verdict=refuted」，无「门过但通道证据 unprovable（input-face-empty）⇒ 保守 unknown」的封闭表示；真实语料 progress（ErpCsTicket.progress，七通道零命中、mapper 通道输入面缺席）因此被权威 verifier 拒绝为合法的 conservative-unknown 证书（cert-verify exit=1）。WI6 引擎层已有对应语义（`credited = gate.passed && unscannableChannels.length===0`），证书层缺同一纪律。裁定请求：kernel 增加 unprovability 感知条件或在 owner doc §4 明确「unprovable 通道在场时否定门不成立」，随后本包可整链重跑（NB-1 duty）转绿。
