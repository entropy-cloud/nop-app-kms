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

### 2.2 measured

可计算，但"好/坏"取决于上下文。规则：永远计算、永远输出（包括零与缺失）、永不阻塞。缺失被输出为 `state: absent` 的数据，而不是错误。普查、覆盖率、清单、引用闭包、`unprovable` 原因、witness 汇总都属于这一类。

机器可读证据：`value` + `scope` + `provenance` + `state`（`present | absent | unprovable`）。`state: absent` 时 `value: null`；`state: unprovable` 时必填 `reason`。`unprovable` 只是这里的 `state` 值，不是类别（§2 封闭集声明）。

### 2.3 heuristic

带噪声的猜测。必须携带 `confidence`、`reason`、`provenance`，必须声明它服务于哪个决策；禁止使用判定词（`PASS`/`FAIL`）。会阻塞的启发式是分类错误，无论它多准。

机器可读证据：`score` + `confidence` + `reason` + `suggests[]` + `provenance`。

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

## 5. 消费规则

类别只由 owner doc 登记，任何消费方不得改写。以下义务是规范性的（MUST / MUST NOT）：

- **门禁**：MUST 只阻塞 `proved ∧ approx: exact` 且非空的 `checks` 中的 `FAIL` 条目；MUST NOT 因 `measured`、`heuristic`、`judged` 条目阻塞；非 exact（含 `approx` 缺省）的条目 MUST NOT 阻塞，缺省时同时产出 `missing-approx` 事实（§4.2）。零输出不是通过：被检对象为空或 `checks` 为空时，MUST 以 `NOT-APPLICABLE`/`VACUOUS-BY-CONSTRUCTION` 或非零退出表达，不得记 `PASS`。
- **AI**：MUST 读 `facts` 与 `signals` 做排序、关联、取舍；MAY 引用 `judgments` 作为输入；MUST NOT 改写 `judgments` 的类别、理由或 `actor`。AI 自己的结论 MUST 落为 `judgment`（带 actor/rationale/inputs），MUST NOT 写进 `checks` 冒充 `proved`。
- **人**：拥有 `judgments` 与假定复核。人的裁决 MUST 记录为 `judgment`；由裁决产生的可测结论 MUST 落为 `measured` 事实。人可以要求改类，但改类本身 MUST 走 owner doc 的显式修订（§3）。
- **KMS**：MUST 把四类都作为知识对象摄取，`epistemic` 是对象体的一部分；查询面 MUST 能按类别过滤。MUST NOT 在摄取时改类、丢类或把类别折进别的字段。
- **任何消费方**：MUST NOT 升级或降级类别，MUST NOT 把 heuristic 当门，MUST NOT 把 judged 表现为自动结论。升级/降级 MUST 是本 owner doc 的显式修订并留下假定账本记录（§2.1）。

## 6. 现有产物的归类

| 产物 | 现有形态 | 类别 | 说明 |
| --- | --- | --- | --- |
| `tools/fsm-check.mjs` P1–P5 | PASS/FAIL | `proved`（control 层，相对于图模型） | 图性质对给定图精确；图构造的假设见设计权威 §6 |
| fsm-check 语义 findings | FAIL 文本 | `measured` / `unprovable` | 守卫完全性在 extended 层之前只是近似 |
| `tools/check-model-consistency.mjs` MC findings | severity error/warn/info | `measured`（severity 是登记的策略判断） | 一致性关系是事实；error 等级是 registry 里的判断 |
| `tools/wiki-gen/lib/check.mjs` WG000–WG008 | finding codes | 按 code 分：结构规则 `proved`，compileKey 漂移 `measured` | 每条 code 的类别应在工具内声明 |
| `tools/ingest-pipeline/src/core/state.mjs` checkOrder | 写入时抛错 | `proved` | 顺序合法性是状态机的结构性质 |
| claims stale | halt 阻塞 | `measured`（hash 不匹配是事实）；处置是 `judged` | 证据是否过期可算，是否接受裁决在人 |
| acceptance.yaml | status accepted | `judged` | agent 判断；模型复核只是输入 |
| gap-registry / census / consistency-report | JSON 快照 | `measured`（含假设清单） | 供 AI 决策的事实面，不是待办门禁 |
| golden fixtures | 冻结输出 | `judged`（被冻结的契约决定） | 它是被接受的判断，不是物理真理；更新即重新判断 |
| `tools/knowledge-query/src/vecpack.ts` 的 identity 注释 | 注释 | `proved`（若实现逐条检查） | model+dim、embed_key、business key 是恒等式 |

表中分类是目标类别。当前以 check 形态存在、却标为 `measured` / `unprovable` 的行（如 fsm-check 语义 findings）是待迁移的 legacy 例外：迁移只能由产出工具的 owner doc 修订完成（归类审计工作项 M0-WI2），任何消费方不得改写类别（§5）。legacy 报告不做 v1 归一化（§4.4），因此不会被断言为 `proved`。

## 7. 自由度账本

每个工具或工件声明三组自由度，作为"明确的结构空间 + 充分的变化"的可操作形式：

- `fixed`：必须成立；变化需要 owner doc 修订。
- `free`：有意不约束（命名、散文、等价项之间的顺序）；这里的变化永远不能翻转门禁。
- `watched`：被测量但不约束；这里的变化必须出现在 `facts`/`signals` 中，不能静默。

判据：一个变化是否合法，取决于它落在哪一组，而不是取决于它是否让当前测试变绿。`fixed` 的变更必须同时改 owner doc；`watched` 的变更必须被看到；`free` 的变更不需要理由。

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
