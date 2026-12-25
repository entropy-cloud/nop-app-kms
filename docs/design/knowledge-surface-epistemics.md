# Knowledge Surface Epistemics (知识面与验证认识论)

## 定位

本文是"自动推导出的知识如何进入工程决策"的规范基线：它规定一条陈述可以属于哪一类知识、报告如何承载这些类别、以及什么可以阻塞、什么只能提示。它约束所有检查器、分析器、生成器，以及消费这些产物的 AI 与人工决策面。

领域判定口径仍由各工具 owner doc 拥有（例如状态机检查器的判定语义见 `docs/design/fsm-proof-toolchain.md`）。本文不重新定义"状态机何时正确"，只定义"这条结论属于哪种知识、必须如何呈现、能否作为门禁"。

## 1. 两种失败模式

- **过度固化（over-freezing）**：把有噪声的启发式或有争议的判断提升为硬断言。错误的假定被冻结，AI 只能在错误的笼子里工作，变化空间被门禁吃掉。
- **欠形式化（under-formalizing）**：把从架构上必然可推导的事实留成散文。真实缺陷只能靠人记得，AI 也无从查询已经算出来的知识。

准则是四句话：**固定可推导的，呈现可测量的，标注可怀疑的，保留需判断的。**

## 2. 认识论类别

类别是封闭集，只有四类：`proved | measured | heuristic | judged`。不存在第五类：`unprovable` 是 `measured` 条目的 `state` 限定（§2.2），或 check 的 `NOT-APPLICABLE` / `VACUOUS-BY-CONSTRUCTION` verdict 加 `reason`；工具的其它词（`severity`、`PASS`/`FAIL`、原生 `status`）是字段值或原生量纲，不是类别。类别只能由本 owner doc 登记与修订；工具输出只能声明已登记的类别，任何消费方不得改类（§3、§5）。把 `unprovable` 设为第五类会破坏本表的封闭性与 §5 的消费规则；把它当成 verdict 别名会混淆通道与类别，两者都不采纳。

| 类别 | 定义 | 准入测试 | 输出契约 | 可否阻塞 | 主要消费者 |
| --- | --- | --- | --- | --- | --- |
| `proved` | 从声明的封闭结构必然推导 | 见 §3 四条 | verdict + witness + assumptions | 是，且仅限 exact 非空 | 门禁、审计 |
| `measured` | 可机械计算，但好坏依赖上下文 | 有确定算法即可 | value + scope + provenance | 否 | AI 决策、报告 |
| `heuristic` | 有噪声的模式识别或排序 | 必须可解释、可校准 | score + confidence + reason | 否 | AI 排序、人工复核 |
| `judged` | 需要目的、权衡或责任 | 必须记录判断者与理由 | verdict + actor + rationale + inputs | 由人或 AI 决定 | 人、协调者 |

### 2.1 proved

一条陈述只有同时满足以下四条才是 `proved`：

1. 推导起点是声明的封闭世界结构（schema、状态机、类型、恒等式）；
2. 所有假定都被枚举且机器可读；
3. 判定过程精确——没有抽样、阈值、模型调用或人工评分；
4. 反例可以被构造或回放。

`proved` 描述的是"相对于模型"的推导，不是世界真理：它永远是"在假定 A 下已证"。假定后来被推翻时，条目**降级而非删除**：`proved → measured` 并携带原因。重新升级需要新的精确推导，不接受"置信度变高了"作为理由。

第 3 条按机械过程解释：不抽样、不使用阈值、不调用模型、不依赖人工评分。抽象精度不改变类别，而由 `approx` 声明。

`approx ∈ {exact, over, under}` 是 `proved` 内部的诚实度轴，不是类别：`over`/`under` 仍是 `proved`；只有 `proved ∧ exact` 是门禁级（§5）。`exact` 必须列出所依赖的封闭世界假设条目（§4.2 `assumptions`）。`witness` 只在 `verdict: FAIL` 且 `polarity: reach` 时出现：`approx: over` 时标注 candidate-counterexample（可能伪报），`exact`/`under` 时是 counterexample；`polarity: safety` 不带 `witness`。

机器可读证据：`verdict` + `witness`（仅上述情形）+ `assumptions[]`（`approx: exact` 时必填；显式 `[]` 表示已枚举且为空）。

实现指针：假定账本与降级演练的实现是 `tools/assumption-ledger.mjs`（枚举、校验与演练库）与 `tools/assumption-drill.mjs`（CLI）；演练只产出非规范的 `downgraded-check` 事实与 `pending-review` judgment，不改变本文登记的类别，规则仍只在 §2.1/§3。

反例覆盖的实现指针：`tools/counterexample-library.mjs`（反例库与 exact 声称审计 `auditReport`）与 `tools/counterexample-audit.mjs`（CLI）；库未覆盖只产出非规范的 `counterexample-missing` 事实与 `pending-review` judgment，类别修订仍只在 §2.1/§3。

### 2.2 measured

可计算，但"好/坏"取决于上下文。规则：永远计算、永远输出（包括零与缺失）、永不阻塞。缺失被输出为 `state: absent` 的数据，而不是错误。普查、覆盖率、清单、引用闭包、`unprovable` 原因、witness 汇总都属于这一类。

机器可读证据：`value` + `scope` + `provenance` + `state`（`present | absent | unprovable`）。`state: absent` 时 `value: null`；`state: unprovable` 时必填 `reason`。`unprovable` 只是这里的 `state` 值，不是类别（§2 封闭集声明）。

### 2.3 heuristic

带噪声的猜测。必须携带 `confidence`、`reason`、`provenance`，必须声明它服务于哪个决策；禁止使用判定词（`PASS`/`FAIL`）。会阻塞的启发式是分类错误，无论它多准。

机器可读证据：`score` + `confidence` + `reason` + `suggests[]` + `provenance`。

实现指针：信号校准的机制是 `tools/signal-calibration.mjs`（抽取、配对、precision/recall、建议）与 `tools/signal-calibrate.mjs`（CLI）；规则仍只在 §2.3，建议只写为 `judgment`，不改任何类别。

### 2.4 judged

需要目的、权衡或责任。必须记录 `actor`、`rationale`、消费的输入、以及复审路径。判断可以消费事实与信号，但不得把自己表现为自动结论；模型复核是判断的输入，不是判断本身。

机器可读证据：`verdict` + `actor` + `rationale` + `inputs[]` + `observedAt`（来自输入记录，不来自时钟）。

## 3. 归类判据

归类是可执行程序：从最强类别开始测试，第一个通过即停止。

1. 满足 §2.1 四条准入 → `proved`；
2. 否则有确定算法可机械计算 → `measured`；
3. 否则是可解释、可校准的排序或模式识别 → `heuristic`；
4. 否则 → `judged`。

程序规则：

- 顺序固定，不得跳步，不得因为"更强类别更好看"而回填；一条陈述只有一个类别。
- `approx` 不参与归类：`proved ∧ over` 仍是 `proved`，且不得用 `approx` 把 `measured` 陈述说成 `proved`。
- `unprovable` 不参与归类：当前范围无法机械判定的陈述按其算法性质归类（通常是 `measured` 并带 `state: unprovable` 与 `reason`），而不是新类别。
- **范围**：同一检查在不同 scope 下可以是不同类别（例如 control 层 `proved`、extended 层 `measured` 或 `unprovable`）。当条目的类别随 scope 变化时，条目必须写 `scope`；没有 `scope` 的条目只按产出工具声明的最窄范围解释，不得在其它范围复用。
- **升级/降级**：类别变化只能由本 owner doc 的显式修订完成，修订必须留下假定账本记录（§2.1）。工具、报告或消费方不得自行升级/降级；要改类先改本文件。
- 工具只声明自己属于已登记的类别；报告条目的 `epistemic` 必须等于其通道类别（§4）。

## 4. 报告信封

报告在现有 `checks` 通道之外增加三个通道，形成统一信封。v1 新产出中通道与类别一一绑定：`checks → proved`、`facts → measured`、`signals → heuristic`、`judgments → judged`；每个 v1 条目的 `epistemic` 必填且必须等于所在通道的类别。无法满足 `proved` 准入的结论不得作为 v1 check 产出，应进 `facts`/`signals`/`judgments`（迁出阻塞面但保留可见性）。

裁决：通道即类别。备选是把类别做成独立于通道的字段，或允许 `checks` 混装 `measured`；前者让同一通道混装多类、消费方无法按通道判断可阻塞性，后者正是 §5 禁止的"把启发式变成门"。残余风险：legacy 报告中以 check 形态存在的 `measured`/`unprovable` 条目需要逐条迁移，期间只能作为 legacy 例外阅读（§6）。

该绑定只约束 v1 新产出；legacy `check-report-v1` 不做 v1 归一化（§4.4），也不会被断言为 `proved`。

```text
report:
  schema: knowledge-report-v1
  domain: <tool-specific>
  checks: []       # proved：结构必然判定
  facts: []        # measured：可测事实
  signals: []      # heuristic：启发信号
  judgments: []    # judged：判断记录
  summary: { checks: { applicable, pass, fail, notApplicable, vacuous }, facts: <n>, signals: <n>, judgments: <n> }
```

### 4.1 顶层与通道（封闭键）

- 顶层键恰为 `{schema, domain, checks, facts, signals, judgments, summary}`；未知键非法。
- `schema`：常量字符串 `knowledge-report-v1`。
- `domain`：非空字符串，由工具定义；同一报告内为常量。
- 四个通道在 v1 报告中必须全部存在，可以是空数组 `[]`。裁决：四通道必填。备选是"只要求实际出现的通道"，但那样消费方无法区分"没有该通道"与"空通道"，`summary` 也无法固定键集。legacy 报告不是 v1 报告，不受此规则约束（§4.4）。
- `summary` 是派生值，必须与重算一致：`summary.checks` 的键集是封闭的 `{applicable, pass, fail, notApplicable, vacuous}`，取值均为非负整数，`applicable = pass + fail`，其余分别是三个 verdict 的条目数；`summary.facts`/`signals`/`judgments` 是各通道数组长度。不一致即非法报告。
  - 裁决：`summary.checks` 固定为 verdict 的 camelCase 形态加 `applicable`。备选是沿用 legacy 的 `{total, pass, fail, na, vacuous}`（被否：`total` 在 legacy 中数是 model 而不是 check，`na` 是缩写且与 verdict 名不符），或直接用 verdict 原文 `PASS`/`FAIL`/`NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 作键（被否：同一对象内大小写与连字符混用，解析器需要特判）。残余风险：legacy 摘要需要适配器重算。
- 报告体不得包含时间戳；唯一例外是 judgment 的 `observedAt`，它来自输入记录，不来自时钟（§4.2）。
- 空通道合法，零输出也合法；"零输出即失败"是各工具的退出码纪律，不是信封规则。
- 信封是增量的：legacy 的只带 `checks` 报告仍然合法（§4.4）；它不是 v1 报告。

### 4.2 条目契约

通用规则：每个条目只含本契约声明的键；`epistemic` 必填且等于通道类别（§4）；`scope` 在条目类别随 scope 变化时必填（§3）。

```text
check:    { id, subject, verdict, message, epistemic, reason?, approx?, polarity?, witness?, scope?, assumptions?[] }
fact:     { id, kind, subject, epistemic, value, provenance, derivedFrom[], state?, unit?, scope?, reason? }
signal:   { id, kind, subject, epistemic, score, confidence, reason, provenance, suggests[] }
judgment: { id, question, verdict, epistemic, actor, rationale, inputs[], observedAt }
```

**check**

- `id`：非空字符串，工具登记的语义 id（`P1`、`C0`、`MC-01/<code>` 等）。`id` 只在 `subject` 命名空间内唯一：同一 `id` 在不同 `subject` 下是不同的 check，唯一性是 `(subject, id)`。
- `subject`：非空字符串，被判定对象（如 model 文件逻辑路径或 model 身份）。
- `verdict`：封闭四态 `PASS | FAIL | NOT-APPLICABLE | VACUOUS-BY-CONSTRUCTION`。附带的 reason 由独立 `reason` 键承载，不写进 verdict 字符串。
- `message`：非空字符串。
- `epistemic`：必填，常量 `proved`。
- `reason`：verdict 为 `NOT-APPLICABLE` 或 `VACUOUS-BY-CONSTRUCTION` 时必填，其余 verdict 可选。
- `approx`：可选，封闭三值 `exact | over | under`，**无默认值**。
- `polarity`：可选，封闭二值 `safety | reach`。
- `witness`：仅当 `verdict: FAIL` 且 `polarity: reach` 时出现（§2.1）。
- `scope`：可选；类别随 scope 变化时必填（§3）。
- `assumptions`：字符串数组；`approx: exact` 时必填，显式 `[]` 表示"已枚举且为空"，字段缺失表示未枚举 → 非法。

`approx` 缺省的裁决：缺省即无值，门禁按非 exact 处理，并同时产出 `missing-approx` 事实。备选是缺省 `exact`（被否：把未声明的近似当成门禁级，正是过度固化）或缺省 `under`（被否：伪造一个具体近似方向）。残余风险：旧检查在 WI4 收窄门后可能不再阻塞，因此 `missing-approx` 必须进入可见事实面。

**fact**

- `id`：内容身份（§4.3）。
- `kind`、`subject`、`provenance`：非空字符串。
- `epistemic`：必填，常量 `measured`。
- `value`：任意 JSON 值；当且仅当 `state: absent` 时为 `null`。缺失的测量以 `value: null, state: absent` 输出，不得省略条目。
- `state`：封闭三值 `present | absent | unprovable`，缺省 `present`；`unprovable` 时必填 `reason`。
- `derivedFrom`：字符串数组（集合型，§4.3）。
- `unit`：可选字符串。
- `scope`：可选；类别随 scope 变化时必填。
- `reason`：`state: unprovable` 时必填，其余可选。

**signal**

- `id`：内容身份（§4.3）。
- `kind`、`subject`、`reason`、`provenance`：非空字符串；`reason` 不得使用判定词 `PASS`/`FAIL`。
- `epistemic`：必填，常量 `heuristic`。
- `score`：有限数字；`confidence`：`[0,1]` 内的有限数字。
- `suggests`：字符串数组，引用被服务的决策或条目 id（集合型，§4.3）。

**judgment**

- `id`：内容身份（§4.3）。
- `question`、`verdict`、`actor`、`rationale`：非空字符串。
- `epistemic`：必填，常量 `judged`。
- `inputs`：字符串数组，引用被消费的 fact/signal/check id 或外部证据（集合型，§4.3）。
- `observedAt`：ISO 8601 时间字符串，来自输入记录，不来自时钟（保证字节可复现）。

### 4.3 身份、排序、序列化

- **check**：`id` 保持工具登记的语义 id，由 `subject` 命名空间化；check 的唯一性是 `(subject, id)`。§4 的旧句"id 由内容派生"只适用于 `fact`/`signal`/`judgment`，不适用于 check。
- **fact/signal/judgment**：`id = <prefix>-<hex16>`，`prefix ∈ {fact, signal, judgment}`，`hex16 = sha256(UTF-8(canonicalJson(identityFields)))[0:16]`（小写十六进制，64 bit；不用 48 bit 是为了避免 KMS 全局去重时的生日碰撞）。
- **身份字段集**（按通道，排除 `id`、`epistemic`、序数、自由文本与时间）：
  - `fact`：`{kind, subject, value, unit, scope, state, derivedFrom}`
  - `signal`：`{kind, subject, score, confidence, suggests}`
  - `judgment`：`{question, verdict, actor, inputs}`
  - 身份对象只含条目实际出现的字段；缺省的可选字段（`unit`、`scope`）不补 `null`；`state` 的缺省值 `present` 参与身份，与显式写 `present` 等价。
- **canonicalJson**：对象键按 UTF-8 字节序升序；无任何空白分隔符；字符串按 JSON 转义；数字用最短往返 JSON 表示（禁 `NaN`/`Infinity`）；集合型数组字段（`derivedFrom`、`inputs`、`suggests`）先去重再升序，其余数组保持声明顺序。哈希输入正是该规范串的 UTF-8 字节。
- **同一 id 的两条目**：对 `fact`/`signal`/`judgment`，若该通道拥有的自由文本（`message`/`reason`/`rationale`）不同，报告非法——身份碰撞不得静默去重。对 `check`，重复的 `(subject, id)` 同样非法（§4.4）。
- **排序**：`checks` 按 `(subject, id)`；`facts`/`signals` 按 `(subject, kind, id)`；`judgments` 按 `(question, verdict, id)`。字符串比较一律为 UTF-8 字节序。
- **序列化**：JSON UTF-8、LF 结尾、2 空格缩进、对象键按本规范声明顺序、无尾随空白；同一输入重跑字节一致。

### 4.4 校验、兼容立场与 worked examples

**非法条件**（任一出现即非法报告）：

1. 顶层或条目出现未声明的键。
2. `schema` 不是 `knowledge-report-v1`，或 `domain` 为空。
3. 四个通道缺任一（legacy 报告不是 v1 报告，不适用）。
4. `checks` 中 `(subject, id)` 重复；`facts`/`signals`/`judgments` 中 `id` 重复。
5. `facts`/`signals`/`judgments` 的 `id` 与其身份字段重算不符（check 的语义 id 不派生，不适用）。
6. 枚举越界：`verdict`、`approx`、`polarity`、`state`、`epistemic`。
7. `summary` 与重算不一致。
8. `value: null` 但 `state` 不是 `absent`，或 `state: absent` 但 `value` 非 null。
9. `state: unprovable` 缺 `reason`，或 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 的 check 缺 `reason`。
10. `approx: exact` 但缺 `assumptions`。
11. `signal.reason` 使用判定词 `PASS`/`FAIL`。
12. `epistemic` 与所在通道的类别不符。
13. 条目的类别随 scope 变化（产出工具已登记）而缺 `scope`。
14. `witness` 出现在非 `FAIL ∧ polarity: reach` 的 check。
15. `observedAt` 不是 ISO 8601 字符串。

**兼容立场**（裁决）：legacy `check-report-v1` 继续由其 owner doc（`docs/design/fsm-proof-toolchain.md` §8）定义并保持合法；`knowledge-report-v1` 不对 legacy 文档做重新校验、字段归一化或类别断言。消费者必须同时接受两种格式，并按各自的 owner doc 解释。任何转换都是具名适配器并由 owner doc 拥有：现有 check-report → 知识对象投影归 `docs/design/model-check-ingestion.md`，本文只链接。`check.subject` 正是为未来适配器保留 model 身份而设；本文不定义该适配器，也不为 legacy 条目断言 `epistemic`。备选是在 v1 内归一化 legacy（被否：1070 条 check 只有 10 个唯一 id，model 身份会丢失；legacy `summary.total` 数是 model 而不是 check；把 legacy 的 `measured`/`unprovable` 行断言为 `proved` 会违反 §5 的改类禁令）。残余风险：两种格式并存期间，消费者必须显式分派，分派错误只能靠各自的 schema 校验发现。

**Worked example 1：四通道混合报告片段**

注释是标注，不是报告内容；报告本身不得含注释。

```jsonc
{
  "schema": "knowledge-report-v1",        // 必填；常量
  "domain": "fsm-state-machine-proofs",    // 必填；非空，工具自定义
  "checks": [                             // 必填（可为 []）；按 (subject, id) 排序
    {
      "id": "P1",                         // 必填；语义 id，在 subject 内唯一
      "subject": "state-machines/ErpAstAsset.fsm.xml", // 必填；id 的命名空间
      "verdict": "FAIL",                  // 必填；封闭四态
      "message": "terminal state is unreachable from the initial state", // 必填；非空
      "epistemic": "proved",              // 必填；= 通道类别
      "approx": "exact",                  // 可选；无默认值
      "polarity": "reach",                // 可选；witness 的前提
      "witness": "candidate-counterexample: initial -> ... -> terminal", // 仅 FAIL ∧ reach；exact 时为 counterexample
      "assumptions": [                    // exact 时必填；[] 表示已枚举且为空
        "graph model: every <state> element is reachable from the initial state"
      ]
    }
  ],
  "facts": [                              // 必填（可为 []）；按 (subject, kind, id) 排序
    {
      "id": "fact-d680fc192b912da8",       // 派生：sha256(canonicalJson(身份字段))[0:16]
      "kind": "coverage",                 // 必填；非空
      "subject": "state-machines/ErpAstAsset.fsm.xml", // 必填；非空
      "epistemic": "measured",            // 必填；= 通道类别
      "value": 6,                         // 必填；state=absent 时为 null
      "provenance": "fsm-check P1 census", // 必填；非空
      "derivedFrom": ["P1"],              // 必填；集合型：去重升序
      "state": "present",                 // 可选；缺省 present（缺省值参与身份）
      "unit": "states"                    // 可选
    }
  ],
  "signals": [                            // 必填（可为 []）；按 (subject, kind, id) 排序
    {
      "id": "signal-ee37cdb0b2ae07fa",    // 派生：同上
      "kind": "risk-rank",                // 必填；非空
      "subject": "state-machines/ErpAstAsset.fsm.xml", // 必填；非空
      "epistemic": "heuristic",           // 必填；= 通道类别
      "score": 0.8,                       // 必填；有限数字
      "confidence": 0.6,                  // 必填；[0,1] 有限数字
      "reason": "P1 reachability failure on a terminal state ranks above average risk", // 必填；禁 PASS/FAIL
      "provenance": "fsm-check P1",       // 必填；非空
      "suggests": ["review:P1"]           // 必填；集合型：去重升序
    }
  ],
  "judgments": [                          // 必填（可为 []）；按 (question, verdict, id) 排序
    {
      "id": "judgment-0efeecb76cc82f65",  // 派生：同上
      "question": "Is the P1 reachability failure a real defect?", // 必填；非空
      "verdict": "accept",                // 必填；非空（判断的原生值，不是 check 四态）
      "epistemic": "judged",              // 必填；= 通道类别
      "actor": "human:maintainer",        // 必填；非空
      "rationale": "the witness replays to a terminal state with no outgoing transition", // 必填；非空
      "inputs": ["fact-d680fc192b912da8"], // 必填；集合型：去重升序
      "observedAt": "2026-12-21T04:02:00Z" // 必填；来自输入记录，不来自时钟
    }
  ],
  "summary": {                            // 派生；必须与重算一致
    "checks": { "applicable": 1, "pass": 0, "fail": 1, "notApplicable": 0, "vacuous": 0 }, // 键集封闭；applicable = pass + fail
    "facts": 1, "signals": 1, "judgments": 1 // 各通道长度
  }
}
```

`fact` 的内容身份演算（演示 canonicalJson 与键排序）：

```text
identityFields = {kind, subject, value, unit, state, derivedFrom}
               = {"kind":"coverage","subject":"state-machines/ErpAstAsset.fsm.xml","value":6,"unit":"states","state":"present","derivedFrom":["P1"]}
canonicalJson  = {"derivedFrom":["P1"],"kind":"coverage","state":"present","subject":"state-machines/ErpAstAsset.fsm.xml","unit":"states","value":6}
sha256(canonicalJson)[0:16] = d680fc192b912da8  →  id = fact-d680fc192b912da8
```

**Worked example 2：legacy 产物的只读投影演算**

对象：`analyzed/erp-orm/check-reports/` 下的 `state-machine-proofs.json`（实测 107 model / 1070 check）。

```text
subject   := models[].file                // 107 个，全部唯一
check.id  := checks[].id                  // 逐字；10 个唯一值，跨 subject 复用
verdict   := checks[].status              // 四态逐字（PASS/FAIL/NOT-APPLICABLE/VACUOUS-BY-CONSTRUCTION）
message   := checks[].detail             // 784/1070 为空字符串
reason    := checks[].detail             // 仅 NA/VAC；见投影损失
approx    := 缺省                        // 无默认值
epistemic := 不赋值                      // legacy 不是 v1，不断言类别
```

实测计数：107 个 subject、1070 条 check、`(subject,id)` 唯一 1070、`label===id` 1070/1070、唯一 id 10 个；`NOT-APPLICABLE` 213 条中 104 条 `detail` 为空，`VACUOUS-BY-CONSTRUCTION` 6 条 `detail` 均非空。

投影损失：`reason` 从 `detail` 投影而来，而 104 条 `NOT-APPLICABLE` 的 `detail` 为空，投影出的 `reason` 也为空；按 §4.2 这些条目不是合法 v1 条目。该损失来自 legacy JSON 投影本身（`docs/design/model-check-ingestion.md` 已登记 NOT-APPLICABLE reason 在投影中丢失），示例与任何适配器都不得补造理由。

这个演算只演示 v1 的 `subject` 能承载 model 身份，不构成适配器规范；转换若发生，由具名适配器与其 owner doc 拥有（见上）。

### 4.5 customization-registry 映射

`tools/customization-registry.mjs` 把 erp checkout 的 20 份定制指南机械抽取为定制点 registry，并投影为本信封（`domain: customization-registry`）。它是只使用 `measured` 与 `heuristic` 两个通道的生产者：

- **measured → `facts`**：条目字段全部来自显式表格单元或显式段落原文，且升级影响不是推断出来的（`upgradeImpact.basis` 为 `declared` 或 `absent`）。条目 `kind: customization-point`，`subject` 是需求类别，`value` 为 `{registryId, entry}`，`provenance` 为 `customization-registry:<file>#L<line>`，`derivedFrom` 是来源文档。
- **heuristic → `signals`**：升级影响只能由关键词映射推断的条目（`upgradeImpact.basis: inferred`）。`score` 是按来源类型的固定序（表格映射 1.0、段落推断 0.6、关键词映射 0.4，未校准），`confidence` 是未校准常量，`suggests` 引用 registry 条目 id。
- **不产生 `proved`**：没有封闭结构可做精确推导；registry 是文档的结构化投影，不是模型上的必然判定。**不产生 `judged`**：升级影响是文档作者的判断，工具不冒充判断者；把文档判断包装成 judgment 会伪造 `actor`。
- **“derived” 不是类别**：roadmap 里的 “derived fact” 指“由 owner 文档派生出的 registry 条目”。可机械抽取的条目是 `measured`，需要推断的条目是 `heuristic`；§2 的四类封闭集不变。
- **查询面**：摄取后的对象类型是 `derived-knowledge`，经 `derived_knowledge` MCP 工具或 `GET /v1/knowledge/derived` 读取（投影在 `tools/knowledge-query/src/derived-knowledge.ts`）。对象不自动进入 FTS chunk 索引：摄取只写知识对象库，检索面需另行索引。
- **重跑与摄取**：`node tools/customization-registry.mjs --input <erp-root> --output analyzed/erp-customization-registry --verify` 生成 `registry.json` 与 `registry-report.json`（确定性字节，重复运行逐字节相同）；`node tools/knowledge-query/src/ingest-knowledge-report.ts --report analyzed/erp-customization-registry/registry-report.json` 写入知识对象库，重跑同一报告 `minted=0`（内容哈希去重）。

## 4.6 人类确认的认识论地位（T3）

- 人类确认（`confirmation-v1`，契约：requirements-traceability-design §5.3）是 `judged` 类事实的受审形态：`verdict` 由人类在来源评审流程给出，`observedAt` 来自评审记录而非运行时钟，`attestation` 携带来源审批产物（`<pipeline>:<runId>:<sha256>`，其字节必须已入 blob 存储），`evidence[]` 对 manual 验收项必填。KMS 不认证人类身份：`actor`/`attestation` 的真实性由来源评审流程/CI 凭证保证；拥有本机 shell 的代理伪造受信任生产者凭证仍可写入，这是明确记录的残余风险与流程违规，KMS 只通过 provenance/attestation 留痕与查询暴露，不声称密码学防绕过。唯一写入口是受限 CLI `tools/knowledge-query/src/ingest-confirmations.ts`（`producer` 受操作者 allowlist 约束，缺省空 = 全部拒绝）；AI 不得写入人类确认，canonical/MCP 查询面不提供任何确认写操作。
- 确认状态全部由查询推导（`traceability.confirmation` + `reviewState`；gaps 行与治理报告行携带 `reviewState`/`confirmationState`），无第二状态面、无 `verified.lock`；同 scope 同 `observedAt` 不同 verdict 的未取代记录显式呈现为 `conflict`，冲突优先于其他状态，永不自动消解。`coverage.verified`（T2 测试事实）永不被解释为人类确认——机器验证与人类确认是两个互不派生的独立字段。

## 5. 消费规则

类别只由 owner doc 登记，任何消费方不得改写。以下义务是规范性的（MUST / MUST NOT）：

- **门禁**：MUST 只阻塞 `proved ∧ approx: exact` 且非空的 `checks` 中的 `FAIL` 条目；MUST NOT 因 `measured`、`heuristic`、`judged` 条目阻塞；非 exact（含 `approx` 缺省）的条目 MUST NOT 阻塞，缺省时同时产出 `missing-approx` 事实（§4.2）。零输出不是通过：被检对象为空或 `checks` 为空时，MUST 以 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 或非零退出表达，不得记 `PASS`。
- **AI**：MUST 读 `facts` 与 `signals` 做排序、关联、取舍；MAY 引用 `judgments` 作为输入；MUST NOT 改写 `judgments` 的类别、理由或 `actor`。AI 自己的结论 MUST 落为 `judgment`（带 actor/rationale/inputs），MUST NOT 写进 `checks` 冒充 `proved`。
- **人**：拥有 `judgments` 与假定复核。人的裁决 MUST 记录为 `judgment`；由裁决产生的可测结论 MUST 落为 `measured` 事实。人可以要求改类，但改类本身 MUST 走 owner doc 的显式修订（§3）。
- **KMS**：MUST 把四类都作为知识对象摄取，`epistemic` 是对象体的一部分；查询面 MUST 能按类别过滤。MUST NOT 在摄取时改类、丢类或把类别折进别的字段。
- **任何消费方**：MUST NOT 升级或降级类别，MUST NOT 把 heuristic 当门，MUST NOT 把 judged 表现为自动结论。升级/降级 MUST 是本 owner doc 的显式修订并留下假定账本记录（§2.1）。

实现指针：决策记录与人工复核入口在 `tools/knowledge-query/src/decision-records.ts`（记录、复核列表、状态转移）与 `tools/knowledge-query/src/record-decision.ts`（CLI）；本文仍是这些规则的唯一所有者。

### 5.1 门禁消费面登记

实际阻塞点逐个登记它消费的类别与判断者。合规判据是上一条「门禁」义务：只允许 `proved ∧ approx: exact` 且非空 `checks` 的 `FAIL`；`judged` 门只有在表中登记为合法例外时才成立。登记不改行为：分类错误的阻塞面已在精确门收窄（WI4）中移出阻塞面并保留可见性，`judged` 例外维持其已登记的行为。

| 阻塞点 | 位置 | 消费的条目与类别 | 合规性 | 判断者 / 负责人 |
| --- | --- | --- | --- | --- |
| fsm-check 退出码 | `tools/fsm-check.mjs` | 非空 `checks` 中 `proved ∧ approx: exact` 的 `FAIL`（`gateDecision`）；S 的 `measured` 输出投影为 fact；装载失败为 proved exact FAIL | 合规（WI4 收窄后）：S 的 FAIL 不阻塞、仅保留可见性 | 工具 owner |
| 全链路演练 gate | `tools/full-chain-drill.mjs` | 混合报告 `checks` 的 `proved` `FAIL`（`gateDecision`）与四种情形（exact FAIL 阻塞；over/measured/clean 不阻塞；空 `checks` 不通过） | 合规：只阻塞非空 `checks` 中 `proved ∧ approx: exact` 的 `FAIL` | drill（判断者/负责人） |
| fsm/task/wf 装载面 | `tools/fsm-check.mjs`、`tools/wf-check.mjs`、`tools/task-check.mjs` | 解析失败事实（`load-failure` 或 stderr + 退出码） | 合规 | 工具 owner |
| wiki gate exit 2 | `tools/wiki-gen/lib/gate.mjs` | WG000–WG005、WG008（`proved`）；WG006/WG007（`measured`，非阻塞）；WG009（`heuristic`，永不阻塞）；EV004（`judged` 缺失裁决） | 合规（WI4 收窄后）：EV004 为登记的合法例外 | wiki owner；EV004 判断者为 claim owner / 人类 reviewer（复审入口：`decisions/claim-ruling-*.yaml`） |
| wiki publish（G5） | `docs/design/wiki-generation-design.md` | 人工 page/claim ruling（`judged`） | 合法例外：人类 reviewer | 人类 reviewer |
| claims exit 2 | `tools/wiki-gen/lib/claims.mjs` | stale 证据（`measured`）+ 缺失 ruling（`judged`） | 合法例外：阻塞的是“缺裁决”，不是 measured 输出 | claim owner / 人类 reviewer（复审入口：`decisions/claim-ruling-*.yaml`） |
| S6 acceptance halt | `tools/ingest-pipeline/src/core/stages/s6-gate.mjs` | `acceptance.yaml` status（`judged`） | 合法例外：acceptance agent 写 status，模型复核只是输入 | acceptance agent / 人类（复审入口：`acceptance.yaml`） |
| S6 stale claim halt | `tools/ingest-pipeline/src/core/stages/s6-gate.mjs` | stale 证据（`measured`）+ accepted/rejected ruling（`judged`） | 合法例外：裁决缺失即阻塞（judged 门） | 人类 / acceptance agent（复审入口：claim ruling 文件） |
| ingest state 写入拒绝 | `tools/ingest-pipeline/src/core/state.mjs` | 非法 stage 顺序（`proved`） | 合规 | 工具 owner |
| MC severity 展示（非门） | `tools/check-model-consistency.mjs` | severity 字段值（`judged`） | 非门：展示策略，不参与退出码 | 工具 owner（策略登记见 §6 `MC severity 等级`） |
| golden 契约测试 | `tools/knowledge-query/tests/golden.test.ts` | 比较（`measured`）+ fixture/normalizer（`judged`） | 当前红（漂移）；修复归具名 successor，登记于 `docs/plans/knowledge-surface/2026-12-21-1236-wi2-classification-audit-plan.md` | knowledge-query owner |
| model-check-result KMS 摄取 | `docs/design/model-check-ingestion.md` | 四类原样摄取（`proved`/`measured`/`judged`） | 非门禁：不改类、不丢弃 | KMS |

## 6. 现有产物的归类

下表逐输出族登记。每行的完整证据（producer / shape / consumer / blocks / class / evidence）在 `docs/analysis/2026-12-21-1235-existing-output-classification-audit.md`；类别按 §3 程序裁决，`unprovable` 不是类别。

| 产物族 | 输出形态 | 类别 | scope | 依据 / 证据指针 |
| --- | --- | --- | --- | --- |
| fsm-check / graph-proofs control 图性质（C0、C0b、P0–P5） | check 四态 + approx/polarity/witness | `proved` | control 层（归一化图） | 审计 F1.3；`tools/graph-proofs.mjs`、`tools/fsm-lib/report.mjs`；领域权威 `docs/design/fsm-proof-toolchain.md` §6 |
| fsm-check extended E1–E5 | check 四态 | `proved` | extended 层（显式有限域） | 审计 F1.5；`tools/fsm-lib/evaluator.mjs`；`docs/design/fsm-proof-toolchain.md` §6 |
| fsm-check S 表达式解析+语义（S1–S5） | check 四态 | `measured` | AST 子集 + 调用方方法白名单 | 审计 F1.2；`tools/fsm-check.mjs` |
| fsm-check P3 终态封闭的 leaking 面 | final 状态带出边 | `measured`（`kind: final-out-edge`，`state: present`） | 运行时只在 `onDone` 使用 `isFinal()`（nop-fsm `StateMachine.java`），erp 以 `final` 标业务终态并保留反冲边；D-02 登记于 `docs/analysis/2026-12-22-0700-erp-convergence-decision-registry.md` |
| fsm-check 判定面的 unprovable 分型（nondomain、domain-too-large、no-transitions、no-final-state、no-shadow-candidates、guard-completeness-swallowed） | `NOT-APPLICABLE` / `VACUOUS-BY-CONSTRUCTION` + reason | `measured`（`state: unprovable`） | 按产出工具的最窄范围 | 审计 F1.6；§2.2 |
| fsm-check summary、WARN 行与进程退出码 | 计数对象 + 文本 + 进程码 | `measured` | 派生控制面 | 审计 F1.7–F1.9；`tools/fsm-lib/report.mjs` |
| semantics 归一化 findings / unsupported | `{code, where, message}` | `proved` | 模型归一化 | 审计 F1.11；`tools/fsm-lib/semantics.mjs`（fsm-check CLI 当前不渲染该 findings，消费方为测试） |
| semantics `step()` 六类结果 | 封闭结果集 | `measured`（`state: unprovable`：运行时等价未差分） | 运行时语义模型 | 审计 F1.12；`docs/design/fsm-proof-toolchain.md` §4–§5 |
| semantics `mergeDelta` findings / operators | 对象 | `proved` | 声明式合并算法 | 审计 F1.13；`tools/fsm-lib/semantics.mjs`、`tools/wf-check.mjs` |
| check-model-consistency MC-01..05 finding 行 | `{check, code, message, backlinks, severity}` | `measured` | 声明包投影 | 审计 F2.1；`tools/check-model-consistency.mjs`；摄取契约 `docs/design/model-check-ingestion.md` |
| MC severity 等级（error/warn/info） | 字段值 | `judged` | registry 策略 | 审计 F2.2–F2.3；`REGISTRY.severityPolicy` |
| MC coverage / checkCounts / 退出码 | 计数对象 + 进程码 | `measured` | 派生；仅工具错误退出 1 | 审计 F2.4–F2.5 |
| wiki-gen 结构类 code：WG000、WG001、WG002、WG003、WG004、WG005、WG008 | finding code + severity | `proved` | 页集 / 磁盘结构 | 审计 F3.1–F3.6、F3.9；`tools/wiki-gen/lib/check.mjs` |
| wiki-gen WG006 compileKey 漂移、WG007 记录页缺失 | finding | `measured` | 编译键身份 / 状态-磁盘对照 | 审计 F3.7–F3.8；`tools/wiki-gen/lib/check.mjs` |
| wiki-gen WG009 密度 | warning | `heuristic` | 词数阈值 + anchor 模式 | 审计 F3.10；`tools/wiki-gen/lib/gate.mjs` |
| wiki-gen severity 政策 | error / warning | `judged` | 策略 | 审计 F3.11 |
| wiki-gen rework queue 与退出码 2 | 有序数组 + 进程码 | `measured` | 派生控制面 | 审计 F3.12–F3.13；`docs/design/wiki-generation-design.md` |
| ingest state `checkOrder` 与 `StateError` 结构校验 | 异常 / 字符串数组 | `proved` | 封闭 stage 集 | 审计 F4.1–F4.3；`tools/ingest-pipeline/src/core/state.mjs` |
| ingest `state.yaml` 快照字段 | YAML | `measured` | 持久化 | 审计 F4.4–F4.5 |
| claims 证据版本差异与 stale/conflict 状态 | 记录字段 | `measured` | 证据字节契约 | 审计 F5.1–F5.2；`tools/wiki-gen/lib/claims.mjs`、`tools/ingest-pipeline/src/core/claims.mjs` |
| claims ruling 五值（accepted、rejected、confirm、revise、retract） | ruling 文件 status | `judged` | 人工裁决 | 审计 F5.3；`VALID_RULINGS` |
| claims 证据有效性警告 EV002 / EV003 / EV005 | warning | `proved` | 证据契约 | 审计 F5.6 |
| claims summary-evidence 警告 EV001 | warning | `measured` | 证据策略 | 审计 F5.6 |
| claims 无 ruling 阻塞（EV004，exit 2） | error + 进程码 | `judged` | 门禁政策 | 审计 F5.5；§5.1 |
| S6 claim-rework 队列 | 有序 YAML | `measured` | 派生 | 审计 F5.7 |
| acceptance `status: accepted` 与 S6 halt | YAML 字段 + halt 文本 | `judged` | 显式判断门 | 审计 F6.1–F6.2；§5.1 合法例外 |
| S6 模型复核 verdict 与 confidence | decision 记录 | `judged` | 非阻塞 | 审计 F6.3 |
| S6 判定分歧 workitem | workitem 条目 | `measured` | 分歧记录 | 审计 F6.4 |
| census 计数、dualCount、businessCensus 常量 | JSON 字段 / 常量 | `measured` | 机械扫描 + 外部日志普查 | 审计 F7.1、F7.3；`tools/fsm-lib/census.mjs`；`docs/design/fsm-proof-toolchain.md` §7 |
| census hypotheses（H6 不可判定） | `{id, statement, verified, evidence}` | `measured`（H6 `state: unprovable`） | 外部语料 | 审计 F7.2 |
| census 退出码 0/1/2 | 进程码 | `measured` | 零输出即失败 | 审计 F7.4；`tools/census.mjs` |
| gap-registry gap 行 | JSON 记录 | `measured` | 覆盖缺口 | 审计 F7.5；`docs/reports/model-knowledge-ingestion/gap-registry.json` |
| gap-registry status / resolvedBy | 字段值 | `judged` | 裁决 | 审计 F7.6 |
| consistency-report / check-results-report 快照 | JSON | `measured` | 派生快照 | 审计 F7.7–F7.8；`docs/reports/model-knowledge-ingestion/` |
| golden fixture 冻结内容 | JSON | `judged` | 被接受的契约 | 审计 F8.1；`tools/knowledge-query/tests/fixtures/golden-legacy.json`；`docs/context/ai-autonomy-policy.md` 的 plan-first 保护面 |
| golden 比较结果 | 断言 | `measured` | 归一化后比较 | 审计 F8.2；`tools/knowledge-query/tests/golden.test.ts` |
| golden normalizer 掩蔽表 | 代码列表 | `judged` | 契约决定 | 审计 F8.3 |
| `KQS_GOLDEN_UPDATE=1` 重生成开关 | 环境变量分支 | `judged` | 有意重生成 | 审计 F8.4 |
| vecpack identity：model + dim | 注释声称 | `proved` | 向量包导入（`--force` 为显式逃逸口） | 审计 F9.1；`tools/knowledge-query/src/vecpack.ts`、`tools/knowledge-query/tests/vecpack.test.ts` |
| vecpack identity：embed_key | 注释声称 | `proved` | 嵌入输入身份 | 审计 F9.2 |
| vecpack identity：business key | 注释声称 | `proved` | chunk 行定位 | 审计 F9.3；`tools/knowledge-query/src/store.ts` 的 UNIQUE 键 |

表中类别是审计裁决，不是目标口号。仍以 check 形态存在、类别为 `measured` 的条目（fsm-check S、wiki-gen WG006/WG007、legacy check-report 的 measured/unprovable 行）是已登记的 legacy 例外：它们的迁移只能由产出工具的 owner doc 修订完成，任何消费方不得改写类别（§5）。legacy 报告不做 v1 归一化（§4.4），因此不会被断言为 `proved`。

## 7. 自由度账本

每个工具或工件声明三组自由度，作为"明确的结构空间 + 充分的变化"的可操作形式：

- `fixed`：必须成立；变化需要 owner doc 修订。
- `free`：有意不约束（命名、散文、等价项之间的顺序）；这里的变化永远不能翻转门禁。
- `watched`：被测量但不约束；这里的变化必须出现在 `facts`/`signals` 中，不能静默。

判据：一个变化是否合法，取决于它落在哪一组，而不是取决于它是否让当前测试变绿。`fixed` 的变更必须同时改 owner doc；`watched` 的变更必须被看到；`free` 的变更不需要理由。

实现指针：`tools/freedom-ledger.mjs`（机制）与 `tools/freedom-ledgers/`（各工具的账本声明）；规则仍只在本节。

## 8. 吸引子框架

- **吸引子是不变量集合，不是一条轨道。** 工程要写对的是"盆地"，不是钉死一条路径。
- 刚性检查定义盆地的边界；启发式提供梯度；智能负责在盆地内选择轨迹。
- 只有门禁的系统是漏斗：它能拒绝，不能引导。只有启发式的系统是雾。两者的配比才是设计。
- 工程义务是：让盆地正确、让地图诚实、把自由度记录下来。检查只是知识的一种应用，不是知识本身。

## 9. 非目标

- 不是把所有东西都做成检查；也不是取消检查。
- 不用本信封取代领域 schema：它只是外层，领域载荷仍由各 owner doc 定义。
- 不承诺启发式永远正确；只要求它可解释、可校准、不阻塞。
- 不提供自动升级/降级机制；类别变化是显式修订，必须留证。
