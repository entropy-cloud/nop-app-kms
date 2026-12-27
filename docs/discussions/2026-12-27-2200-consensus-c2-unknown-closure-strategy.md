# 2026-12-27-2200-consensus-c2-unknown-closure-strategy — C2 独立裁决：覆盖门 unknown 归零的诚实路径

> Agent: consensus-c2（独立共识 agent，未读 C1 结论）。授权：可修改、不受 impact-scope deferral 约束（双 agent 独立裁决之二）。
> 本文为 discussion 记录（非 normative doc），按 `docs/age-guides/discussion-writing.md` 意图编写。

## 0. 实跑基线（本机重算，非转述）

```
node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out _tmp/c2/denom.json
→ analysis-denominator-v1 ad-440ac34d7cdfea3a, denominator=15, dispositions=100,865
summary: modeled=18,873 exempt-out-of-scope=2,559 exempt-technical=26,470 unknown=52,963 unmodeled=0
```

unknown 分布（逐 reason 计数，来自 `dispositions[]`）：

| 行 | unknown | reason |
| --- | --- | --- |
| code-impact/main-entry-population | 50,832 | inputs-absent: no resolved main call out-edges |
| check-model-consistency/MC-02 | 2,016 | java-type→stdDataType mapping inconclusive |
| check-config-keys/config-keys | 46 | dead-key（非终审候选） |
| check-config-keys/config-keys | 9 | inline-read（非终审候选） |
| check-config-keys/config-keys | 1 | non-java-consumer（非终审候选） |
| check-model-consistency/MC-01 | 43 | view field absent from xmeta without a finding |
| customization-registry/customization-points | 14 | heuristic signal, not a modeled verdict |
| check-model-consistency/MC-06 | 1 | sal-approval.fsm.xml stateProp/dict missing |
| check-model-consistency/MC-09 | 1 | voucher-template:2 has no lines |

## 1. 逐桶裁决

### 1.1 code-impact/main-entry-population：50,832 — 可诚实关闭，靠**真建模**（换更丰富的证据面），不是重分类

现有判定（`tools/analysis-denominator.mjs` `buildCodeImpactSurface`）：`hasOut = callerId∈main 且 calleeId∈main`，仅消费 `calls.ndjson`。但 codegraph 还有第二个、更完整的调用事实面 `usages.ndjson`（manifest 记 249,837 行；`kind=CALL` 共 194,498 行，**每行 symbolId 均非空**，provenance=EXTRACTED）。本机 join 实测：

- main 作用域 METHOD 共 60,014；
- 31,159 个方法在 `usages.ndjson kind=CALL` 中**零调用表达式** → 它是可证事实意义上的叶子方法：正向出边闭包为空，不是"数据缺失"。当前工具把"没有出边"一律记 unknown，是把**已证空的确定性事实**错放进了 unknown。
- 其余 19,655 个 unknown 方法**每个都通过 `usages.ndjson CALL`（symbolId∈main-scope）至少调用一个 main 作用域方法**——即 `calls.ndjson` 只是 `usages.ndjson` 的子集（SYMBOL_SOLVER 高置信直接边），caller-only 启发式漏掉了这批真实的调用者。

**裁决：真建模关闭，unknown 归 0**。把分母判定从"calls.ndjson caller 边"升级为"调用表达式闭包"：
1. 零 CALL usage → `modeled`，reason="no call expressions in method body; forward closure empty (leaf)，evidence: usages.ndjson kind=CALL"（proven absence，epistemic=measured）；
2. CALL usage 的 symbolId 命中 main-scope method → `modeled` caller（补 19,655 条此前漏掉的调用者）；
3. CALL usage 全部解析到 main 之外（平台/库符号）→ `modeled`，reason="callees resolve outside src/main/java; in-repo forward closure empty"。
三类都是对"该方法正向影响闭包"这一问题的**更好回答**，证据面从 calls.ndjson 升级为 usages.ndjson 全集；没有任何一条是把"不知道"改标为"知道"。

### 1.2 MC-02：2,016 — 可诚实关闭，靠**声明式映射表扩充**（declared policy 扩展）

2,016 条 unknown 的 xmeta 类型分布（本机对 `analyzed/erp-model/*.json` 按 id 回连）：`java.sql.Timestamp` 931、`java.math.BigDecimal` 531、`java.time.LocalDate` 281、`java.lang.String` 273。逐条复核（如 `ErpApsCapacityReservation.plannedEndT`）显示：ORM field 存在、带 `stdSqlType:"TIMESTAMP"`，仅缺 `stdDataType` 字段。即不确定性的根源是**比较键缺失，不是事实不可知**：

1. `TYPE_MAPPING`（check-model-consistency.mjs）缺 `java.sql.Timestamp` 声明——它是 `java.util.Date` 的子类，与 `LocalDateTime` 的 timestamp 域一一对应，属可声明的类型等价；
2. 当 ORM `stdDataType` 缺失时工具不尝试 `stdSqlType` 回退，而 `stdSqlType`（VARCHAR/BIGINT/DECIMAL/TIMESTAMP/DATE…）与 `stdDataType`（string/long/decimal/timestamp/date）存在 ORM 契约内的一一映射。

**裁决：真建模关闭**。以新 plan 声明两张表：(a) TYPE_MAPPING 追加 `java.sql.Timestamp→["timestamp","date"]`（证据：java.sql.Timestamp extends java.util.Date，语义同 timestamp 列）；(b) 新增 `STD_SQL_TYPE_TO_DATA_TYPE` 回退表（VARCHAR→string、DECIMAL→decimal、TIMESTAMP→timestamp、DATE→date 等），仅在 `stdDataType` 缺失时启用并在 reason 标注 `via stdSqlType fallback`。比较本身仍是 xmeta type vs ORM 列类型的真实比对；unknown 归 0 是因为比较键变得可得，不是放宽比较。剩余无法回退的个别字段（若两键皆缺）保持 unknown——如果实跑后仍有残留，按事实保留，不许兜底洗白。

### 1.3 config-keys：56 — 可诚实关闭，靠**逐键终审**（非自动裁决）

WI1 plan 明确"候选分类是 non-final"。56 键全部有 `scanSource` 全仓扫描证据：46 dead-key（Java 声明行外零出现且非 Java 文件零出现）、9 inline-read、1 non-java-consumer。裁决：
- inline-read 9 键与 non-java-consumer 1 键：读点即消费点，把证据路径（文件:行）登记为 consumer → `modeled`（真建模）。
- dead-key 46 键：两分支。若键确无消费（如历史遗留）→ 真实 erp 修复（删键或补消费）；若键属部署/运维契约面由平台 config 读取器消费而扫描器不可见（如 `erp-md.exchange-rate-api-key`、`erp-ct-signature-callback-secret` 这类 secret/cron 键）→ `exempt-out-of-scope`，**逐键**登记 evidence 文件路径与理由。禁止整类批量豁免：46 键必须逐键有一条人可核的证据行。
- 落地形态：`tools/data/config-key-adjudications.json`（确定性 JSON、封闭键、含 evidence+epistemic），denominator 消费它产出终审 disposition；无该键登记则仍 unknown（fail-loud 语义保留）。

### 1.4 MC-01：43 — 可诚实关闭，逐条核验 + 一条声明规则

43 条全部是 action 作用域 form（`form:transfer`、`form:add`、`form:escalateQuality`…）里的字段（`copyFromReceive`、`balanceBadge`、`previewTemplate`、`targetSuperiorId` 等），不在 xmeta。这类字段多数是对话框本地输入/展示字段，本就不该是实体属性。裁决：新增声明规则"action 作用域 form（form id = action 名）内的非 xmeta 字段，若仅出现于该 form 且不进入 grid/查询列，则为对话框本地字段"→ `exempt-out-of-scope`；43 条**逐条**核对结构事实后登记。任何一条若实为缺失的实体属性（如 `ErpHrEmployee.employeeId@form:transfer` 需人工确认），按真实 erp 缺陷修复而非豁免。

### 1.5 MC-06：1 — 真实 erp 修复

`state-machines/sal-approval.fsm.xml` `approveStatus` 无字典绑定。与已裁决的 APPROVED 案（`docs/discussions/2026-12-27-2100-consensus-{a3,b3}-approved-dict-ruling.md`）同类：给 `approveStatus` 补字典/选项集声明 → MC-06 判定可比 → `modeled`。这是修 erp，不是修工具。

### 1.6 MC-09：1 — 证据定夺

`voucher-template:2` 无明细行 → 余额断言空洞。查种子 CSV：若模板确为无行模板（表头模板），`exempt-out-of-scope`（declared-policy，附种子文件证据）；若种子缺失行数据，则补种子（真实修复）。二选一，不允许留 unknown 也不允许无证据豁免。

### 1.7 customization-registry：14 — 逐条升为 measured

14 条 registry 条目只有 heuristic signal（inferred-upgrade-impact）。对每条回到 registry 源锚点核验：能落到显式源（注解/配置/代码事实）→ 把 registry-report 对应信号升为 measured fact → `modeled`；核验后发现信号错误 → 修 registry 条目。14 条量小，逐条做。

## 2. 反洗白守则（本裁决的约束条件）

- unknown 是诚实的工作队列信号；上述每一条的关闭理由都是"**事实变得可判定**"（新证据面 usages.ndjson、新声明映射、逐条终审、真实 erp 修复），不是"想让门变绿"。
- 关闭后仍要求：无证据不豁免；逐条（非整类）豁免；残留不可判定者如实保留 unknown 并继续阻塞门——若某桶实跑后无法清零，宁可 strictGate 继续 fail。
- 七值处置集、守恒恒等式、`coverage-check-v1` 门逻辑全部不动。

## 3. 契约变更的合法性路径

被触及的 pinned 语义只有 WI1 plan 的两条登记规则：
- "`calls-empty` 归 unknown（工具不对缺失原因下结论）" — 被本裁决改写为三值可判定规则；
- "零消费键候选分类为 unknown（非终审）" — 被终审登记文件取代。

**这两条都不构成对 accepted plan 的非法修订**：WI1 plan 自己声明"不对 unknown/unmodeled 条目做人工归因或免除；本 WI 只机械登记事实与来源"，且 WI2 plan 的 Non-Goals 明确"不把 52,965 unknown 处置伪装成 modeled（**那是后续 WI 的真实工作队列**）"——即 unknown 关闭被两个已接受 plan 显式预留给了后续 WI。因此：
1. 在 `docs/roadmaps/analysis-capability-supremacy-roadmap.md` 新增 plan-first WI（建议 M1-WI20「unknown-closure」），autoload 新 plan `docs/plans/analysis-capability-supremacy/2026-12-27-<time>-m1-wi20-unknown-closure-plan.md`，依赖 WI1/WI2 已交付；
2. 语义修订（denominator 判定规则）随该 plan 交付，WI1/WI2 plan 文件不改写历史（其措辞是当时事实，已被新 WI 超越）；`analysis-denominator-v1`/`coverage-check-v1` schema、封闭键、守恒断言不变（reason 为自由文本，处置值仍是封闭七值），两个 schema 均无需升级；
3. **check-coverage.mjs 门逻辑零修改**——strictGate 仍按 `unknown>0 → exit 1`，门保持诚实；归因登记/收敛门不动；
4. owner doc 更新随 plan 执行：`docs/architecture/knowledge-query.md` Coverage Gate 段补"分母判定规则（调用表达式闭包 / stdSqlType 回退 / 逐键终审 / action-form 本地字段规则）"，现在时；`docs/context/project-context.md` 命令不变。

## 4. 实现轮廓与验证序列

新 WI（M1-WI20，plan-first，independent subagent 执行 + 独立审计）：

- **Phase 1**：`tools/analysis-denominator.mjs` — `buildCodeImpactSurface` 改三值调用闭包规则（join usages.ndjson kind=CALL）；`buildMcSurface` MC-02 加 TYPE_MAPPING 扩展 + stdSqlType 回退。证据：`node --test tools/tests/…` 新增正反例 + `npm run check:coverage`。
- **Phase 2**：`tools/data/config-key-adjudications.json`（56 键逐键）+ `tools/data/mc01-action-form-fields.json`（43 条逐条）+ MC-06 fsm 修复（erp 侧）+ MC-09 种子定夺 + customization-registry 14 条升 measured。denominator 消费登记文件。
- **Phase 3**：CI/owner doc：`knowledge-query.md` 更新；`.github/workflows/proof-checks.yml` 已含 `check:coverage`，无新门。

验证序列（每步 exit 码如实记录）：
1. `node tools/analysis-denominator.mjs --root analyzed --erp … --out _tmp/wi20/denom.json` → `unknown=0, unmodeled=0`，守恒逐行成立；
2. `npm run check:coverage` → `coverage-check-v1 strictGate=pass` exit 0；
3. `node tools/check-coverage.mjs --verify-convergence …` → convergence `unexplained=0` exit 0（现状已满足，复核不回退）；
4. `node tools/plan-status.mjs --check <wi20-plan>` 与 `check-roadmap-consistency`；
5. 深度问题集：`convergence.mjs` 带 `--benchmark` 实跑 → `deepQuestionsFailed=0`。

**预期终态计数**：unknown 0、unmodeled 0；modeled 由 18,873 增至约 71,8xx（50,832 + 2,016 + 43 + 56 + 14 + 2 全部转 modeled 或按 §1.4–1.6 少量转 exempt-*，精确值以实跑为准）、exempt-out-of-scope 约 2,6xx、exempt-technical 26,470 不变 → `strictGate=pass`。

**WI10 勾选可行性**：strictGate=pass 只满足 WI10 的第一半。`tools/convergence.mjs` 中 `deepQuestionsFailed=null` 表示**未跑 benchmark、未被度量**——不能当作通过。必须以 `--benchmark` 实跑得 `deepQuestionsFailed=0` 且 `unexplained=0` exit 0，同时「问题定义」逐类计数为 0，WI10 方可勾选。届时勾选一致性门（check-roadmap-consistency）有当次实跑证据可核对。

## 5. 结论

unknown=0 可以诚实达成：50,832 靠换更完整的调用事实面（usages.ndjson）、2,016 靠声明式类型映射补全、56/43/14 靠逐条带证据终审、2 条靠真实 erp 修复；无一条是重分类洗白。契约路径：新 plan-first WI20 于 analysis-capability-supremacy roadmap，denominator 判定规则随 plan 修订，两个既有 accepted plan 不被非法改写，coverage 门本身零修改。
