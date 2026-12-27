# Field Observability Epistemics (字段可观测性与一命题一证书)

## 定位

本文是字段级「是否观察到 / 映射是否解析 / 覆盖是否成立 / 运行时是否激活 / 由谁提议 / 谁签收」六条正交状态轴、字段覆盖证书 `field-coverage-certificate-v1` 与五条件严格否定门的唯一规范权威。它约束所有字段扫描器、覆盖分析器、否定命题报告以及消费这些产物的 AI 与人工决策面。

本文沿用 `docs/design/knowledge-surface-epistemics.md` 的四类封闭认识论类别 `proved | measured | heuristic | judged`，不新增第五类，不改写该文的通道绑定或 `knowledge-report-v1` 信封；证书是知识对象之外的独立证明载荷，与 `knowledge-report-v1` 认识论共存：证书中的 `epistemic` 只能取上述四类之一，`verdict` 只取 `proved | refuted | unknown`，两者不得互相冒充。`analyzed/` 为受保护只读数据面；证书工具只读消费该数据面，输出仅经非保护路径写入。

## 1. 六条正交状态轴

状态由六轴联合承载，禁止压成单一 `status`，禁止由任一轴推导另一轴。六轴全部必填、独立赋值，缺省、越界或出现未登记轴即拒绝；工具不得因某轴取值而自动填充或改写其余五轴（§4 否定门对 `coverage` 的强制降级是唯一例外，且必须显式记录在 `negationGate` 中）。

| 轴 | 封闭取值 | 语义 |
| --- | --- | --- |
| `observation` | `observed \| not-observed \| indeterminate` | 是否在声明范围内观察到该字段或命中 |
| `mappingResolution` | `resolved \| unresolved \| not-applicable` | 字段到目标声明的映射是否解析 |
| `coverage` | `covered \| not-covered \| unknown` | 覆盖命题是否成立；仅 §4 五条件全通过时可取 `not-covered` |
| `runtimeActivation` | `active \| inactive \| indeterminate` | 运行时该字段或路径是否激活 |
| `proposedBy` | `ai \| human \| tool` | 命题的提出者 |
| `signoff` | `approved \| rejected \| pending` | 命题的签收状态 |

正交性判据：对任意证书，单独改变某一轴的一个合法取值，其余五轴的值不变；`observation: not-observed`、`hitCount == 0`、`runtimeActivation: inactive` 任一单独出现都不转述为 `absent`、`unused` 或 `not-covered`。`absent` / `unused` 不是轴取值、不是 `verdict`、也不是 `coverage`；它们是自然语言转述，只能作为被否定的命题文本出现，不能作为结论输出。

## 2. 输入契约 `field-certificate-input-v1`

输入为 UTF-8 JSON，顶层封闭键恰为 `{schema, certificates}`；未知键、缺键、非对象一律拒绝。

- `schema`：常量字符串 `field-certificate-input-v1`。
- `certificates`：非空数组（可为空数组 `[]`），每项为对象，封闭键为 `{proposition, axes, evidence, epistemic, expectedVerdict, unprovableChannels}`；`expectedVerdict` 与 `unprovableChannels` 可选，其余四项必填。
  - `unprovableChannels`：可选键，缺席与空数组 `[]` 等价（缺席 = `[]` = 旧行为）；出现时必须为非空字符串数组，元素取自 §4 封闭通道全集、互不重复，非法即拒绝。它逐通道登记「该通道输入面缺席、unprovable（如 `unprovable(input-face-empty)`）」的通道事实，是 §4 credited 纪律的输入承载：no-hit ≠ absent，零命中不等于可证 absent。
  - `proposition`：非空字符串，一命题一证书；同一输入内 `proposition` 不得重复。
  - `axes`：§1 六轴对象，封闭键与封闭取值。
  - `evidence`：§3 最小 14 字段证据对象。
  - `epistemic`：封闭四类 `proved | measured | heuristic | judged` 之一。
  - `expectedVerdict`：可选，封闭三态 `proved | refuted | unknown`；仅用于断言门结果，不得绕过 §4 的强制降级。否定命题禁止 `expectedVerdict: proved`，非否定命题禁止 `expectedVerdict: refuted`；冲突即拒绝。

**否定命题识别**：满足以下任一条件即为否定命题，必须受 §4 五条件门约束——`axes.coverage === 'not-covered'`；`expectedVerdict === 'refuted'`；或 `proposition` 文本（大小写不敏感）包含 `not-covered`、`absent`、`unused`、`no-hit`、`no hit`、`never used`、`never present` 之一。

## 3. 最小 14 字段证据

每条证书必须齐备下列 14 个字段，缺失、为 `null`、空字符串或类型错误即 fail-loud；字段值均为显式提供的非空字符串、非负整数或结构化数组，不设默认值、不补造证据。

| 字段 | 类型 | 约束 |
| --- | --- | --- |
| `surface` | 非空字符串 | 被检数据面或分析面 |
| `scope` | 非空字符串 | 必须显式含 `data-plane:` 与 `range:` 两段非空标注，界定数据面与范围 |
| `pattern` | 非空字符串 | 必须显式声明可复核模式，不得为 `none`/`n/a`/`unknown`/`unspecified`/`todo`/`?`/`-` 等占位词 |
| `channelSet` | 字符串数组 | 可显式为空数组（此时否定门条件 1 不通过）；非空时元素必须取自 §4 封闭通道全集且互不重复 |
| `hitCount` | 非负整数 | 命中计数；`0` 单独出现不构成任何否定结论 |
| `sweepEvidence` | 数组 | 可显式为空数组（此时否定门条件 4 不通过）；元素封闭键 `{channel, hits, source}`，`channel` 取自封闭通道全集，`hits` 为非负整数，`source` 为非空字符串 |
| `targetId` | 非空字符串 | 目标工件身份 |
| `targetField` | 非空字符串 | 目标字段身份 |
| `sourcePath` | 非空字符串 | 证据来源路径 |
| `sourceLine` | 非负整数 | 证据来源行号 |
| `mappingRule` | 非空字符串 | 字段映射规则 |
| `runtimeEvidence` | 非空字符串 | 运行时激活证据或显式无证据标注 |
| `proposer` | 非空字符串 | 提议者身份 |
| `signoffActor` | 非空字符串 | 签收者身份 |

`channelSet` 与 `sweepEvidence` 允许显式空数组，仅表示证据值为空且必须附 `scope` 说明；空数组不能使否定命题通过五条件门。

## 4. 五条件严格否定门

封闭通道全集（常量，WI7 在其上登记各通道的 sweep 规范）：`java-accessor`、`property-copy`、`mybatis-mapper-xml`、`xbiz-xpl`、`view-binding`、`config-key-consumer`、`runtime-activation`。

仅当以下五条**全部**成立，否定命题才允许输出 `axes.coverage: not-covered` 且 `verdict: refuted`：

1. `channelSet` 等于封闭通道全集且非空：集合恰为上列七个通道，无未知通道、无重复、无遗漏。
2. `pattern` 显式声明且可复核：非空且非 §3 占位词。
3. `scope` 显式界定数据面与范围：包含非空的 `data-plane:` 与 `range:` 标注。
4. `hitCount == 0` 且与 `sweepEvidence` 逐项一致：`sweepEvidence` 非空，对 `channelSet` 中每个通道恰有一条记录，每条 `hits === 0` 且 `channel` 属于 `channelSet`，且每条 `source` 非空。
5. 14 字段证据齐备且 `digest` 与规范 JSON 重算一致：`digest === sha256(canonicalJson({proposition, axes, evidence}))`。

五条件之外，否定命题受 **credited 纪律**约束：当五条件全通过且 `unprovableChannels` 非空时，零命中事实被 credited 为保守 unknown——`axes.coverage: unknown` 且 `verdict: unknown` 是该形态**合法且唯一强制**的输出（绝不提升为 `not-covered` / `absent` / `unused` / `refuted`；no-hit ≠ absent）；当五条件全通过且 `unprovableChannels` 为空（缺席 = `[]`）时，才允许输出 `axes.coverage: not-covered` 且 `verdict: refuted`。`expectedVerdict` 交叉检查与该纪律同口径：credited 门过禁止 `expectedVerdict: refuted`。

任一条件不满足时，否定命题**强制降级**为 `axes.coverage: unknown` 且 `verdict: unknown`，`negationGate.passed` 为 `false` 并列出未通过条件；永不输出 `not-covered`、`absent`、`unused` 或 `refuted`。`observation: not-observed` 或 `hitCount == 0` 单独出现**永不**转述为 `absent` / `unused` / `not-covered`。五条件门只应用于否定命题；非否定命题按 `axes.coverage` 与 `expectedVerdict` 推导 `verdict`，且不得输出 `refuted`。

## 5. 证书契约 `field-coverage-certificate-v1`

每条命题生成一张证书，顶层封闭键恰为 `{schema, runId, proposition, axes, digest, evidence, negationGate, epistemic, verdict}`；未知键、缺键、时间戳一律非法。

- `schema`：常量字符串 `field-coverage-certificate-v1`。
- `runId`：`fc-` + `sha256(canonicalJson(input))[0:16]`（小写十六进制，输入为完整 `field-certificate-input-v1` 文档；证书文件序列化为 `{schema: "field-certificate-bundle-v1", runId, certificates: [...]}`，顶层封闭键恰为这三键）。
- `proposition`：逐字来自输入命题文本，不被改写。
- `axes`：§1 六轴对象（经 §4 降级规则处理后的最终轴值）。
- `digest`：`sha256(canonicalJson({proposition, axes, evidence}))`（64 位小写十六进制）；输入命题、六轴或证据的任一字节变化都会改变摘要。
- `evidence`：§3 最小 14 字段证据对象，逐字来自输入。
- `negationGate`：封闭键 `{passed, conditions, unprovableChannels}`；`unprovableChannels` 可选（缺席按 `[]` 处理，仅在非空时写出），取值规则与 §2 输入侧完全相同（非空字符串数组、元素取自封闭通道全集、无重复，非法即拒绝）；`conditions` 封闭键 `{channelSetComplete, patternDeclared, scopeDeclared, zeroHitsConsistent, evidenceAndDigestValid}`，逐项对应 §4 五个条件；非否定命题的 `passed` 同样如实计算五条件结果，但不触发降级。
- `epistemic`：逐字来自输入的四类之一，不因门的通过或降级而改变类别。
- `verdict`：封闭三态 `proved | refuted | unknown`；否定命题受 §4 强制降级约束。

**canonicalJson**：对象键按 UTF-8 字节序升序，无空白分隔符，字符串按 JSON 转义，数字用最短往返 JSON 表示（禁 `NaN` / `Infinity`），数组保持声明顺序；哈希输入正是该规范串的 UTF-8 字节，使用 `node:crypto` 的 SHA-256。

**确定性与排序**：证书按 `(proposition, canonicalJson(axes), digest)` 的 UTF-8 字节序升序排列；序列化为 UTF-8、2 空格缩进、LF 结尾、无尾随空白；同一输入重跑逐字节一致，报告体不含时钟时间戳。输出路径含 `analyzed` 分量即拒绝。

## 6. CLI 与验证纪律

`tools/field-observability/cli.mjs` 实现三个子命令：

- `certify --input <field-certificate-input-v1> [--out <file>] [--strict]`：生成确定性证书包；`--strict` 在任一证书降级时 exit 1。
- `inspect --input <bundle-or-input> [--out <file>] [--strict]`：以确定性文本逐行展示 `runId`、命题、六轴、门结果与摘要；不写时钟。
- `verify --input <bundle>`：重算每张证书的 `digest`、14 字段证据完整性、六轴封闭性、五条件门、`negationGate.unprovableChannels` 封闭规则与 `verdict` 一致性，三分支同口径：门过 ∧ 无 unprovable 通道 ⇒ 必须 `not-covered`/`refuted`；门过 ∧ unprovable 通道在场 ⇒ 必须 `unknown`/`unknown`；门未过 ⇒ `unknown`/`unknown`。摘要被篡改或证据不足时 fail-loud exit 1，用法/IO/JSON 错误 exit 2，通过 exit 0。

`analyzed/` 全程只读；全通道 sweep 登记与合成隔离的规范见 §7，字段级影响分析归 WI8。本证书的 `epistemic` 与结论不改变 `knowledge-report-v1` 的四通道绑定，二者按各自 owner doc 与 schema 分别校验、共存消费。

## 7. 全通道 sweep 与合成隔离

§7 在 §4 封闭七通道全集之上登记逐通道 sweep 规范、`state` 门槛、合成输入隔离与确定性回放契约；§1–§6 的六轴、14 字段证据、五条件严格否定门与 `field-coverage-certificate-v1` 定义不变。报告体不含时钟时间戳，`runId` 由输入规范 JSON 的 SHA-256 前缀派生，输出路径含 `analyzed` 分量即拒绝。

### 7.1 通道全集登记 `channel-registry-v1`

`channel-registry-v1` 顶层封闭键恰为 `{schema, runId, channels, valid}`。`runId = fcr- + sha256(canonicalJson(input))[0:16]`（小写十六进制；`input` 为完整登记输入文档）。`channels` 按通道名字典序（UTF-8 字节序）升序排列，每项封闭键恰为 `{channel, pattern, scope, hitCount, sweepEvidence, epistemic}`：

- `channel`：取自 §4 封闭七通道全集 `java-accessor | property-copy | mybatis-mapper-xml | xbiz-xpl | view-binding | config-key-consumer | runtime-activation`；缺任一通道、出现未知通道或重复通道即 `valid: false`。
- `pattern`：非空、非占位词的可复核通道扫描模式。
- `scope`：非空字符串，界定该通道的数据面与扫描范围。
- `hitCount`：非负安全整数。
- `sweepEvidence`：`{path, lines, scope}` 对象数组（每项封闭键），`path` 为非空证据路径，`lines` 为行号或行号区间描述的非空字符串，`scope` 为非空范围标注。
- `epistemic`：逐字取自四类 `proved | measured | heuristic | judged`。

`valid` 为布尔，仅当七通道逐项齐备、封闭键合法且 `pattern`/`scope`/`sweepEvidence` 非空时取 `true`；任缺通道、模式、范围、命中计数或 sweep 证据即 `valid: false`。

### 7.2 全通道 sweep 输入 `field-sweep-input-v1` 与否定降级

`field-sweep-input-v1` 顶层封闭键恰为 `{schema, subject, state, channels, synthetic?}`；`synthetic` 为可选对象，其余四项必填。非法封闭键、越界枚举或类型错误一律 fail-loud exit 2。

- `schema`：常量字符串 `field-sweep-input-v1`。
- `subject`：非空字符串，被检字段或命题主体。
- `state`：封闭集 `absent | NOT-APPLICABLE | present`。
- `channels`：逐通道 `{channel, pattern, scope, hitCount, sweepEvidence}` 数组（封闭键，与 §7.1 同语义但不含 `epistemic`），须覆盖 §4 封闭七通道全集，无遗漏、无重复、无未知通道；`sweepEvidence` 采用 `{path, lines, scope}` 封闭键。
- `synthetic`：可选对象；出现时必须含布尔 `synthetic: true` 与 `calibration` 字段。

`state: absent` 与 `NOT-APPLICABLE` 仅声明输入自称，不承载证明力。仅当七通道齐全且每通道 `pattern`、`scope`、`hitCount`、`sweepEvidence` 均齐备并满足 §4 五条件门（逐通道命中与 `hitCount` 一致、零命中时各通道一致为 0、14 字段证据与摘要可复核），`negationGate.passed` 才为 `true`，允许输出 `axes.coverage: not-covered` 与 `verdict: refuted`（合法否定结论）。**任缺通道、模式、范围、命中计数或 sweep 证据，或自称 `state: absent`/`NOT-APPLICABLE` 而证据不足，则 `negationGate.passed: false`，强制降级 `axes.coverage: unknown` 与 `verdict: unknown`，禁止输出 `not-covered`、`absent`、`unused` 或 `refuted`**；这一降级与 §4 五条件门一致。`state: present` 不触发否定门，按 §4 非否定命题口径处理，永不输出 `refuted`。

### 7.3 合成输入隔离

合成输入必须在其 `synthetic` 对象中显式声明 `synthetic: true`；缺失、为 `false` 或非布尔即 fail-loud exit 2，合成数据不得以实测或证明通道流通。凡 `synthetic: true` 的输入，其校准结果恒为 `calibration: not-rated`，禁止输出 `measured`、`proved` 或任何校准数字；非合成输入亦不得伪造 `not-rated` 之外的未评级语义。

### 7.4 确定性夹具回放 `field-replay-v1`

`field-replay-v1` 顶层封闭键恰为 `{schema, runId, fixture, expectedDigest, actualDigest, byteIdentical, verdict}`：

- `schema`：常量字符串 `field-replay-v1`。
- `runId = fr- + sha256(canonicalJson(input))[0:16]`，`input` 为回放输入文档。
- `fixture`：非空字符串，被回放夹具的只读路径标识。
- `expectedDigest`、`actualDigest`：规范 JSON 的 SHA-256（64 位小写十六进制）；`expectedDigest` 来自夹具声明，`actualDigest` 由只读重算得出。
- `byteIdentical`：布尔，表示重算字节序列与夹具声明的规范字节逐字节一致。
- `verdict`：封闭二态 `proved | violated`。`byteIdentical` 为真且 `expectedDigest === actualDigest` 时取 `proved` 并 exit 0；篡改或任一不一致时取 `violated` 并 fail-loud exit 1。

回放全程只读消费夹具，不写 `analyzed/`，不生成时钟时间戳。

### 7.5 CLI 与退出语义

`tools/field-observability/cli.mjs` 的子命令集为 `certify | inspect | verify | sweep | synthetic-check | replay`，共享参数解析与 `--out` 保护：

- `sweep --input <field-sweep-input-v1> [--out <file>] [--strict]`：输出确定性通道否定报告；`negationGate.passed: false` 且带 `--strict` 时 exit 1，不带 `--strict` 输出降级报告 exit 0。
- `synthetic-check --input <json> [--out <file>] [--strict]`：校验 `synthetic: true` 强制与 `calibration: not-rated`；违规或降级且带 `--strict` 时 exit 1。
- `replay --fixtures <dir> [--out <file>]`：只读回放目录内确定性夹具并输出 `field-replay-v1` 报告，无需 `--input`。
- usage、缺输入、非法封闭键与拒写 `analyzed/` 一律 exit 2；digest 或回放不一致一律 exit 1。
