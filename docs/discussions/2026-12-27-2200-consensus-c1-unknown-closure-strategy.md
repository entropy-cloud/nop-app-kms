# 共识裁决 C1：analysis-denominator unknown=52,963 的诚实归零策略

- 日期：2026-12-27 22:00（Asia/Shanghai）
- 作者：独立共识 agent C1（全新会话，未读取 C2 裁决文件）
- 授权范围：可修改、可不做 impact-scope 递延；本文为决策记录，非执行记录。
- 证据基线：`node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out _tmp/c1/denom.json`（runId `ad-c3f99df6c24621a9`，15 行 / 100,865 dispositions，与 `_tmp/wi2/coverage.json` strictGate=fail 一致）。

## 0. 结论（TL;DR）

unknown=52,963 可诚实归零，但**不是**一个动作，而是六类处置，其中一类（code-impact 的 2,820 个非 accessor 孤立方法）明确**不可一刀切关闭**，必须逐项 triage 并允许留红：

| 桶 | 数量 | 裁决 | 手段 |
| --- | --- | --- | --- |
| code-impact 入边叶子 | ~17,930 | 可关闭（真建模） | 正/反向可达闭包取代 caller-only 启发式 |
| code-impact DTO accessor | ~28,991 | 可关闭（新 exempt-technical 规则，逐行证据） | 机械谓词 + 抽样审计防洗白 |
| code-impact 非 accessor 孤立 | ~2,820 | 部分可关闭 | 逐项 triage：补图 / 上游修复 / exempt-legacy；余者诚实留 unknown |
| MC-01 | 43 | 可关闭（工具间 reconciliation bug） | 修 `form` vs `form:${formId}` surface 命名不一致 |
| MC-02 | 2,016 | 可关闭（真建模） | 扩 TYPE_MAPPING + typeless-prop 规则 + 关系字段归类 |
| MC-06 / MC-09 | 1 + 1 | 可关闭 | 上游 dict/stateProp 修 / 空 template 判 exempt-legacy（附证据） |
| config-keys | 56 | 可关闭（终局裁决，现契约明确禁止自动裁决 → 需契约修订） | dead-key→exempt-legacy / inline-read、non-java-consumer→补 recorded consumer→modeled |
| customization-registry | 14 | 可关闭（逐项升级为 measured） | 逐 entry 找 explicit source；找不到的留 unknown |

**禁止事项**：不改 `check-coverage.mjs` 门槛本身；不新增 disposition 枚举值；不做任何无逐行证据的批量改判。门存在意义就是度量真实建模覆盖，把无知改名为 exempt 即是洗白。

## 1. 逐面裁决与证据

### 1.1 code-impact / main-entry-population（unknown 50,832，total 60,014）

现状（`tools/analysis-denominator.mjs` buildCodeImpactSurface ~L700-737）：JAVA `src/main/java` METHOD 有 main→main 出边即 `modeled`，否则 `unknown`，理由 "inputs-absent: no resolved main call out-edges; reverse impact cannot be derived"。

实测图统计（本会话对 `analyzed/erp-codegraph/{symbols,calls}.ndjson` 的独立重算）：

- main 方法 60,014；resolved main→main 边 75,209。
- 有出边 9,182（即现 modeled）；有入边 22,613；**仅有入边 ~17,930**；既无入边也无出边 **~31,820–32,900**。
- 对 31,820 个孤立方法的形状画像：getter 15,029 / setter 13,902 / is-boolean 60 / 其余 2,820；路径分布前 12 名全部是 `<module>/api/beans/**`（合计 ~21k+，DTO bean 包）。

裁决 (a)：

1. **仅入边叶子（~17,930）→ `modeled`，且这是修实现错误、不是改语义**。对这批方法，"reverse impact cannot be derived" 字面上是假的——它们有 resolved 入边，反向影响集（callers 闭包）就是可计算的答案。正确定性：`modeled` 的 pinned 语义是"影响答案可从 resolved 图推导"，caller-only 启发式只实现了前向半边。配套要求：**必须在影响计算工具侧真实实现反向闭包**（若尚无该工具则在 `tools/` 新增并在 denominator 消费其输出），denominator 的 reason 改为引用已计算的闭包（如 `impact closure: forward=N callers=M`）。只改 denominator 标签而不改影响工具 = 门与答案面脱节，不做。
2. **DTO accessor（~28,991）→ 新 `exempt-technical` 规则，逐行证据，防洗白护栏**。谓词（全部机械可验，写入每行 reason）：METHOD symbol 位于 `/src/main/java/**/api/beans/**`、方法名匹配 `(get|set|is)<Cap>` 形状、且在 resolved 图中零出入边。正当性：这些是 api DTO 的反射序列化 accessor，其影响通道是序列化/ORM 映射 schema 而非静态调用图——静态图中零出入边正是证据（反射分发本就不产生静态边）。**护栏**：随机抽 N=50 人工/脚本复核确无真实静态调用点（预期成立，若发现静态调用者则该谓词破产、规则回炉）；规则按 owner-doc 修订流程落地，不由 denominator 内联发明。
3. **非 accessor 孤立（~2,820）→ 不可一刀切，逐项 triage**。三类去向：
   - 平台反射分发回调（biz 方法 XML/注解、fsm listener、entity trigger 等有可解析注册工件）→ **把分发边真实补进 calls.ndjson**（图闭包），随后经反向可达成为 `modeled`；
   - 可证明死代码（零 resolved 引用 + 零注册工件 + 无反射名约定）→ `exempt-legacy`，逐行 reason 附扫描证据；
   - 无法归类的抽取缺口 → **诚实留 `unknown`，门保持红**。gate 不应为这批人变绿而放水；若 triage 后仍有残余，WI10 保持未勾选并在 roadmap 写明残余原因，这是门在正确工作。
4. 是否"语义变更"？判：叶子→modeled 是**实现修正**（答案本可推导）；accessor→exempt-technical 是**契约新增豁免规则**（需 owner doc 修订 + 证据）；二者都必须走 §2 的契约通道，不得由 denominator 静默改判。

### 1.2 check-model-consistency / MC-01（unknown 43）

实测定位：denominator 重建 display 字段 surface 用 `form:${formId}`（L280），而 `check-model-consistency.mjs` 的 `displayedFields`（L400-403）对 form 字段产 `surface:'form'`，MC-01 finding backlinks 因此带 `surface:'form'`（L433/L435 等）。denominator 的 hit 过滤要求 `backlinks[0].surface === 'form:adoptKnowledge'` 永不成立 → 有 finding（custom-view-field 等）的 form 字段落 `unknown`。实测 ErpCsTicket 存在 `custom-view-field | form | materialId` finding，即证据。

裁决：**纯 reconciliation bug，修 MC-01 的 backlink surface 为 `form:${f.id}`（对齐 MC-05 已有的做法，见其 L622/L630），43 项转为带既有 finding 的 `modeled`**。这是让两份真实结果对上，不是改判。验证：修后重跑 denominator，断言 MC-01 unknown=0 且逐项 reason 引用 finding code。

### 1.3 check-model-consistency / MC-02（unknown 2,016）

实测分解（本会话用 `buildContexts` 复算）：java type 缺失（无 `type` 属性的 prop，如带 `ext:kind`/`internal` 的 props）1,208；ORM 字段缺 `stdDataType` 属性 1,273；ORM 无同名字段 687（三者有交叠，合计≈2,016）。inconclusive 的 java 类型全为常见类型：`java.sql.Timestamp` 931、`BigDecimal` 531、`String` 675 + `java.lang.String` 273、`LocalDate` 281、组件/Bean 型少数。

裁决：**可诚实关闭，全部是真建模工作**：
1. **扩展 TYPE_MAPPING**（`tools/check-model-consistency.mjs` L63 起的声明表）：为 Timestamp/BigDecimal/String/LocalDate 等补 java-type→stdDataType 行，附 ORM 实测 stdDataType 证据（该表本就是 MC-02 的 declared mapping rule，扩展即建模）。owner doc L917 "unmapped types are unknown" 语义不变——扩表后这些类型不再是 unmapped。
2. **typeless prop 规则**：无 `type` 的 prop 先按既有关系谓词归类（`ext:kind`/`internal`/dotted → `exempt-out-of-scope`，与现状一致）；确为标量但无 type 的，声明默认映射规则（附 xmeta/ORM 证据）或修上游 xmeta 补 type。
3. **ORM 无同名字段（687）**：这正是 MC-02 要抓的 `missing-field`——确认这些 prop 是否本应产出 finding；关系类走既有 exempt，非关系类若未产 finding 则属 MC-02 检查覆盖缺口，修检查器使其产 error finding → `modeled`（finding 语义下的 modeled）。

### 1.4 MC-06（1）/ MC-09（1）

- MC-06 `state-machines/sal-approval.fsm.xml`：理由 "stateProp or dict missing"（`fsm-unknown-state-prop`/`fsm-missing-dict` 族）。裁决：**上游修**（补 dict 选项或修 stateProp），与已完成的 a3/b3 APPROVED dict 裁决同一模式；修后转 `modeled`。
- MC-09 `voucher-template:2`：seed 中该 template 零分录行，balance 空真不可证。裁决：先查 erp seed CSV——若 erp 侧该 template 确实无行，**`exempt-legacy`**（declared-empty template，reason 附 seed 文件与行数证据），这是诚实的范围豁免而非洗白；若 seed 应有行，则上游补数据后转 `modeled`。

### 1.5 check-config-keys（unknown 56：46 dead-key / 9 inline-read / 1 non-java-consumer）

现状 owner doc L919 明文 "zero-consumer keys are `unknown` … **never auto-adjudicated**"——所以现状不是 bug 而是契约搁置。裁决：**终局裁决批次，需契约修订**：
- `inline-read` / `non-java-consumer`（10 个）：键**确有**消费者，只是读取机制非标准。诚实关闭 = 把消费点登记为 recorded consumer（扩展 config-keys.json 的 consumers 采集到内联/非 Java 出现点），转 `modeled`。
- `dead-key`（46 个）：两类去向——(i) **上游删除** erp 中的死键（键离开 denominator，最干净）；(ii) 声明 adjudication 规则：dead-key + 全量扫描（Java 声明行外 + 非 Java 文件 + 反射式拼接名查找）均无出现 → `exempt-legacy`，逐行附扫描证据。两者都需 owner doc L919 修订（把 "never auto-adjudicated" 改为 "adjudicated only with per-key full-scan evidence"），并保留 "unverified → unknown" 兜底。

### 1.6 customization-registry（unknown 14）

全部为 "inferred-upgrade-impact heuristic signal"。裁决：**逐 entry 升级为 measured**——为每个 entry 找 explicit-source 证据回链 `registry-report.json` facts（`measured`），找不到 explicit source 的 entry 诚实留 `unknown`（它们的启发式信号不构成建模判定，改判即洗白）。预期多数可升级，残余按实况留红。

## 2. (b) 契约变更清单

1. **owner doc** `docs/architecture/knowledge-query.md` L911-921（analysis-denominator 语义段，current-tense）同步修订：
   - code-impact 行：改写为"双向可达闭包（前向+反向）推导影响答案 → `modeled`"；新增 accessor `exempt-technical` 机械谓词；保留孤立方法 `inputs-absent → unknown`。
   - config-keys 行：`never auto-adjudicated` → `adjudicated only with per-key full-scan evidence; unverified stays unknown`。
   - 其余行为描述与实现对齐（MC-01 form surface 命名随工具修正自然一致）。
2. **disposition 语义不变**：七值闭集、`unknown`/`unmodeled` 门槛判红、`exempt-*` 需逐行 reason+evidenceSurface——全部保留。新增的只有两条**规则**（accessor 豁免谓词、dead-key 终局裁决），不是新枚举值。
3. **check-coverage.mjs 不动**：门逻辑正确，fail 是它在工作。
4. **WI2 "accepted plan" 的不可变性**：实查 `docs/plans/erp-analysis-convergence/` 仅有 `.gitkeep`——WI2 并无独立 plan 文件，pinned contract 实际落在 owner doc L911-921 与 roadmap WI10 描述文本中，不存在"改已接受 plan 文件"的问题。正确通道：**在同一 roadmap 新增 plan-first work item（建议 WI11「coverage unknown 归零」）**，其 plan 阶段固化上表六类处置与验收计数，独立执行、独立 closure audit（AGENTS Hard Rule 4）；WI10 仅在其 deps 达成后由执行流勾选，本讨论文件不改任何 roadmap checkbox。
5. **deepQuestionsFailed**：`tools/convergence.mjs` 中该值仅在使用 `--benchmark` 时非空（L41：replay harness 失败题数），当前为 null 表示未跑。WI10 "深度问题集全部通过" 需实跑 benchmark replay 且失败=0 并把结果落文件；WI8/WI9 已勾选，此为重跑留证，非新建模工作。

## 3. (c) 实施大纲与验证序列

建议 WI11 plan 分四 phase（一 plan、多 phase，符合 plan 触发条件：契约面 + 多文件 + 分级风险）：

- **P1 契约修订**：owner doc §analysis-denominator 语义段（§2.1）+ 规则定义（accessor 谓词、dead-key 裁决、typeless-prop 映射）；同 change 内按 Hard Rule 7 记 log。
- **P2 工具实现**（每项带 fault-injection 测试）：
  1. MC-01 backlink surface `form` → `form:${f.id}`（一行级修正 + 回归断言 43 项闭合）；
  2. MC-02 TYPE_MAPPING 扩展 + typeless/missing-field 处置；重跑 MC 断言 error 面不新增（新映射只可能把 unknown 侧转 modeled，不得吞掉真实 missing-field error）；
  3. 影响计算工具：实现 calls.ndjson 正/反向可达闭包，denominator code-impact 消费其输出；
  4. denominator accessor `exempt-technical` 谓词 + config-keys 终局裁决 + registry measured 升级采集。
- **P3 数据/上游批次**：erp 侧（MC-06 dict、MC-09 seed、dead-key 删除）与 kms 侧注册工件→calls 补边（非 accessor 孤立方法 triage 台账落 `docs/analysis/`，逐行记录去向）。
- **P4 验证与收口**（全部实跑，命令出自 `docs/context/project-context.md` 口径）：
  1. `node tools/analysis-denominator.mjs --root analyzed --erp /Volumes/data2/app/nop-app-erp --out _tmp/wi11/denom.json`；
  2. 断言 15 行各自 unknown=0（code-impact 允许声明残余 ledger）；`total=Σ7` 保全；
  3. `node tools/check-coverage.mjs`（strict 实跑）exit 0、strictGate=pass、violations=[]；
  4. `convergence.mjs --benchmark` 实跑 deepQuestionsFailed=0 落证；
  5. 抽样审计：accessor 豁免随机 N=50 复核、dead-key 裁决全量证据复核、孤立方法 triage 台账 100% 有去向行；
  6. closure audit（与 draft reviewer、执行者三方独立）后 WI10 勾选。

**预期终局计数**（守恒于 100,865）：unknown=0（若孤立方法残余未清则如实保留并保持门红）；code-impact modeled ≈ 9,182 + 17,930 + 分发补边命中数，exempt-technical ≈ 26,470 + ~28,991 + accessor 命中微差；MC-02 modeled ≈ 5,089 + 2,016 − 关系类转 exempt；config-keys modeled 377+10、exempt-legacy ≤46（视上游删除数）；customization-registry modeled 73+≤14。

## 4. 反洗白自检（本裁决的自省）

- 没有任何一处建议把 `unknown` 改名而不产出可验证答案：叶子项的答案（反向闭包）真实可算；accessor 豁免的依据（零静态边 + 反射通道）是可机械复核的事实，且带抽样破产条款。
- 允许留红的那一桶（非 accessor 孤立方法残余）是本裁决与"凑绿"方案的分界线：门的剩余失败被要求写明原因而非消除。
- 全部数字为本次会话独立重算，可由 §3 P4.1 的单条命令复现。
