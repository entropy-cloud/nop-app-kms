# 规约编写 Runbook（spec-input-v1 试点方法面）

> **本文定位**：owner doc——把 finance（WI10）/ sales（WI12）/ mfg（WI13）三轮规约试点的方法面模板化为可复用规约编写流程。工具基座 `tools/spec-obligations.mjs`（schema `spec-input-v1` + judge `spec-verdict-v1`）；试点数据 `tools/data/spec/{finance,sales,mfg}-pilot.json`；对账测试 `tools/tests/{trace-reconcile,sales-trace-reconcile,mfg-trace-reconcile}.test.mjs`。
> **演进边界**：schema v2 五候选（§7）只引用不实现；本文不承载任何 schema/判定器改动。

## 1. 锚定纪律（C1）

**每个规约条目的 `source` 锚必须实读核对行内容后回填行号**。`validateSourceRef` 只校验双前缀白名单（`docs/requirements/` | `../nop-app-erp/docs/requirements/`）+ 文件存在 + 正整数行号，**无行内容语义校验**（`spec-obligations.mjs`，行语义校验是 schema v2 候选 #1）——锚定质量完全靠本节纪律。

实读核对 checklist（禁 off-by-one 复发，WI10 audit-8 教训：`:20` 实为空行、需求行在 `:21`）：

1. 用 `cat -n`（非编辑器软计数）读取目标行，确认行内容与规约声明语义对应（规则句本身，非标题/空行/相邻行）。
2. **插入或编辑锚文件后必须全量重锚**：行号随插入位移，既有锚逐一实读复核（WI13 实例：erp `product-baseline.md` 插入领料需求行于 `:23` 后，sales `:32`「5. 付款与核销」漂移至 `:33`，sales-pilot.json 七处锚同步重锚并实读核对）。
3. 设计侧文档（如 erp `docs/design/**/use-cases.md`）不在 source 白名单内——设计断言只入计划/分析档**文字侧账**，不入 `source`。
4. 回填行号后运行 `node --test tools/tests/spec-obligations.test.mjs`，锚存在性由 `E_SOURCEREF_INVALID` fail-loud 兜底。

**弱锚加注格式模板**（条目/锚/弱因/处置四列表；既有弱锚清单见附录 A）：

| 弱锚条目 | 锚 | 弱因 | 加注处置 |
| --- | --- | --- | --- |
| `<spec-id>...` | `<file>:<line>「行首摘录」` | 唯一语义行/序列项/域级摘要行/静态锚非需求锚 | 保留锚 + 本清单加注；如需强锚可在 erp 补专属需求行后重锚 |

**双锚纪律**：每条目「需求行锚（`source` 键）+ Java 实现行（静态侧账，记入分析档）」，表达「需求出处 + 实现与规约一致」两条证据线。

## 2. 承载源实测先行（C2）

**先实测后写规约**，禁止先写规约后造无承载的纯合成对账冒充真实验证（WI10 D1 教训正面化）。流程：

1. **只读加载 manifest**：`readTraceManifest('_tmp/wi23/traces')`（`tools/fsm-lib/runtime-trace-manifest.mjs`，唯一解析实现；`E_MANIFEST_MISSING` fail-loud）。
2. **逐面承载档表**：枚举目标域全部 trace 面（如 mfg 8 面），逐面记录拓扑面（states/events/步计数）/聚合面（有无业务金额投影）/触发链位置（FSM 边 vs Java processor 调用点）；抽验 ≥3 面 steps 封闭键（含 `guardEvalResult` 有无的实测差异——mfg 8 面实测无此键，弱于 sales 面）。
3. **erp capture 面核查**：确认 erp 仓无业务运行数据采集面（trace 无金额/config 投影即无真实承载）。
4. **降级口径钉死**：无承载的面（聚合/config 门控/Java 编排）一律 `traceFacts.source='synthetic'` 或干脆不设 `traceFacts` 侧信道，静态锚侧账承担「实现一致」证据。
5. 实测与预判不符时以真实数据修订选型/条目设计并落分析档（WI13 D1 复核节先例）。

三轮实测先例：finance（WI10，真实 trace 投影 4 条）/ sales（WI12，全降级）/ mfg（WI13，8 面实测全降级，分析档 `docs/analysis/2026-12-29-wi13-third-domain-runbook.md` §1-2）。

## 3. 三形态选用指引

| 形态 | 选用判据 | 先例 | 反模式 |
| --- | --- | --- | --- |
| `step` | 序列/编排拓扑声明（requires ∧ ensures 同一 facts 环境、`next` 拓扑校验层无环/悬空） | fin-post-step / mfg-issue-confirm-sequence（跨域六段链首次） | 把 REQUIRES_NEW 凭证、跨域事务边界、循环编排写进表达面——schema 无循环/函数节点，硬拒绝；边界须诚实化登记缺口 |
| `judgment`（gate 三变体） | 「谓词 + 分支」语义：**幂等型**（状态谓词 `docStatus == 'DONE'` 重入短路）、**开关型**（config 门控 `reservationEnabled != false`）、**阈值型**（数值守卫 `issueQty > reservedRemaining`） | fin-post-idempotent / sal-credit-check-gate / mfg-issue-idempotent-gate、mfg-issue-reservation-config-gate、mfg-issue-overpick-guard | gate 分支为空（E_GATE_UNDECIDABLE）；gate.then/else 互引成环（E_GATE_CYCLE 硬拒绝，含自引）；gate.on 表达式运行期错误 → UNPROVABLE `gate-unreachable-branch`（仅此一形态允许 UNPROVABLE） |
| `invariant` | 结果守恒与聚合面（`aggregates` 预投影 Σ 后表达式引用聚合名，字段须 factsShape bigint） | fin-balance-invariant / sal-settle-conservation-invariant / mfg-issue-cost-conservation-invariant | 在表达式里写 `sum(...)`（AST 无 sum 节点，E_UNSUPPORTED_EXPR）；聚合引用非 bigint 字段（E_AGG_NON_PROJECTABLE） |

**边界诚实化（三形态通用）**：循环累积、join/dual-source 对齐、REQUIRES_NEW 独立事务、跨域事务边界、SQL 聚合（`sumOutstanding` 类）均不在 spec 表达面——只在规约中锁结果不变式，过程正确性留 Java 实现 + 静态锚侧账 + 缺口登记（§7 候选 #2 归属评估）。

## 4. 降级口径

synthetic + 静态锚 + 缺口登记三件套：

1. **降级不冒充**：无真实承载的条目显式 synthetic（或不设 traceFacts 侧信道），reconcile 测试降级为「reader 真实加载 + 承载档一致性断言 + 范围有限声明落测试头注释与分析档」（sales/mfg 先例），防伪锚。
2. **证据分档诚实表述**：真实 trace 真实验证（finance 4 条）＞ 合成判定 + 静态锚（聚合面通行口径）＞ 域级弱锚（fin-close-sequence）。报告/计划中按此分档写结论，禁「已真实验证」话术用于合成面。
3. **双锚**：需求行锚 + Java 实现行静态侧账（§1）。
4. 触发链在 Java processor（非 FSM 边）的 config 门控不可从 trace 侧证——fixture 双向覆盖 + Constants 静态侧账承担（WI12 缺口③ / WI13 同口径）。

## 5. disposition 登记通路

schema v1 **无 disposition 键**（C3，WI11 §4.3 STRUCT-19 演练裁定）。规约编写中出现豁免冲动（边界输入、SPI 形态、no-limit 短路等）沿「**UNPROVABLE / 降级 + 登记文档链接**」通路处理，且**数量显式登记**进分析档（WI12 §8：no-limit 短路 1 处；WI13 §8 同格式）。disposition/WAIVED 键归 schema v2 候选 #4（WI11 §7），落地前不实现、不造私有键。

## 6. 判定器与 fixture 编写范式

- **链路**：`validateSpecInput(raw)` →（schema 层硬拒绝不可判定形态，封闭 `E_*` 码 + SpecError exit 2，不入库不静默）→ `judgeSpec(validated, facts)` → spec-verdict-v1 封闭键报告（rows 按 id UTF-8 序，`runId` = 内容哈希确定性）。
- **三值 verdict 语义**：SATISFIED（表达式真）/ VIOLATED（反例 witness = 反例事实环境，`replaySpecWitness` 必须复算同 verdict）/ UNPROVABLE（**仅** gate 不可达支等运行期不可证形态；「无反例即 SATISFIED」不等于数学证明——诚实边界见 `spec-obligations.mjs` 头注）。
- **fixture 双向覆盖清单**（每条 gate 正反各 ≥1）：
  - 每 gate 分支正反两向（then 支满足/违反、else 支满足/违反）；
  - invariant 平衡集 + 聚合不等 witness（重放一致）；
  - step requires / ensures 各 ≥1 反例；
  - UNPROVABLE ≥1（gate.on 运行期错误，如 num vs str 序比较）；
  - 拒绝边界：`E_FACT_SHAPE_MISMATCH`（缺字段/多余字段/空聚合数组）、`E_SOURCEREF_INVALID`、`E_GATE_CYCLE`、`E_DUP_ID`。
- **测试组织范式**：pilot 用例并入 `tools/tests/spec-obligations.test.mjs` 分节（`/* verify key: <key> */` 注释块），对账测试独立文件 `tools/tests/<domain>-trace-reconcile.test.mjs`。先例：finance-pilot-tests 36 用例基座 + sales-pilot-tests 8 用例 + mfg-pilot-tests 8 用例（52/52 绿）；reconcile 三用例口径：①reader 加载 + 域面在位 ②投影封闭键断言 ③承载档一致性断言。

## 7. schema v2 候选清单（引用，不实现）

权威：`docs/analysis/2026-12-29-wi11-pilot-adjudication.md` §7 五候选。本 runbook 与三轮试点均**零 schema 改动**：

| # | 候选 | 归属 |
| --- | --- | --- |
| 1 | SourceRef 行语义校验 | M4 前置条件 C1 硬门（落地前靠 §1 人工纪律） |
| 2 | 编排序列形态（过程/循环/跨域编排表达） | WI13+ 试点增量评估面 |
| 3 | fact 捕获契约 | M5 前置件 (a) erp-runtime-capture |
| 4 | disposition 键 | M4 前置条件 C3 |
| 5 | guardEvalResult 投影 | 采集面增强（WI18 / M5 前置件） |

## 附录 A：既有弱锚清单（C1 加注载体，WI11 §5 + WI12 §7 转录）

| 弱锚条目 | 锚 | 弱因 | 加注处置 |
| --- | --- | --- | --- |
| fin-balance-invariant / fin-balance-required / fin-voucher-loan-balance | erp product-baseline.md:21 | 强锚（需求行实位，WI11 修正） | 无遗留 | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| fin-post-idempotent / fin-post-repost-rejected / fin-post-guard / fin-post-step | erp product-baseline.md:21 | 弱锚（唯一财务语义行，无幂等/守卫专属需求行） | 已重锚+加注；补需求行归 erp 需求维护，不阻塞 M4 | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| fin-close-sequence | erp product-baseline.md:13 | 域级弱锚（摘要行，无结账序列需求行） | 加注；印证 WI10 缺口② | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| sal-settle-conservation-invariant / sal-settle-over-balance-guard / sal-reverse-settlement-judgment | erp product-baseline.md:32（WI13 插行后漂移至 :33，已重锚实读核对） | 序列步骤项而非规则句：只点名核销动作，不含守恒语义本身 | 保留锚 + 加注；如需强锚可在 erp 补核销守恒语义规则行后重锚 | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| sales 全部 5 条主规约 | 静态锚 Java 行（CreditLimitChecker.java:109-133 / ReceiptSettler.java:57-114） | 静态锚非需求锚（C1 语义：实现一致侧账，不表达需求出处） | 每条目双锚（需求行 + Java 实现行），分析档留实读记录 | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| mfg-issue-idempotent-gate（done-noop 支） | erp product-baseline.md:23 | 需求行含幂等语义但短路谓词（`docStatus == 'DONE'`）细节在 Java（ErpMfgMaterialIssueConfirmProcessor.java:50-52 / ErpMfgConstants.java:57），行语义为概括级 | 双锚 + WI13 分析档 §3 实读记录；弱因已由 D4 补行消解大半（该行明写「已出库领料单重复确认为空操作」） | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
| mfg-issue-reservation-config-gate / mfg-issue-overpick-guard | erp product-baseline.md:23 | 需求行点名两个 config 键但门控谓词/默认值在 Java（AbstractErpMfgMaterialIssueProcessor.java:153-155 / ErpMfgConstants.java:96/:98 / warnIfOverPick :159 起） | 双锚 + 分析档实读记录（沿 WI12 credit-check 同口径，行点名 config 键故强于 sales 序列项弱锚） | <!-- doc-ref: example reason="附录A弱锚清单：行级锚点为分析结论的转录内容（盘点对象），非活性文档引用" -->
