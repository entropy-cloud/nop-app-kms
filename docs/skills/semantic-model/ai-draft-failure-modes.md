# AI 草稿失败模式库与机械核验门 (AI Draft Failure Modes)

## 定位

本文登记 AI 起草受限业务语义草稿时的八类失败模式、机械检测谓词、封闭错误码、正例/反例与修复指引，并固定 `draft-validation-input-v1` 输入契约与 `draft-gate-v1` 输出契约。实现指针为 `tools/validate-draft.mjs`；领域语义与类型规则由 `docs/design/business-semantic-core.md` 拥有，认识论类别由 `docs/design/knowledge-surface-epistemics.md` 拥有，本文不改写两者。

## 1. 固定封闭契约（照录）

以下为封闭契约原文，机械工具与消费方按字面实现，不得改写。

- 本计划固定封闭契约（Phase 1 owner doc 只能照录，不得改写；与 WI3–WI7 口径一致）：
  - `draft-validation-input-v1` 顶层封闭键 `{schema, draft, declarations, evidence}`：`draft` 封闭键 `{claim, quantifier?, money?, configKey?, proposedBy, signoff?, trustStamp?, constraints?}`（`proposedBy ∈ ai|human|tool`；`signoff` 与 `trustStamp` 由 AI 填入时一律视为自签）；`declarations` 封闭键 `{fields, quantifiers, configKeys, budgetSignals}`（`fields` 为字段名数组，`quantifiers` 为允许量词对象 `{forAll, exists, count}`，`configKeys` 为配置键数组，`budgetSignals` 为预算/上限词表数组）；`evidence` 为 `{surface, ref, epistemic, minimal}` 数组，`epistemic ∈ proved|measured|heuristic|judged`，`minimal: true` 表示该项满足最小证据要求。
  - `draft-gate-v1` 顶层封闭键 `{schema, runId, accepted, errors, trustStamp, summary}`；`runId = dg- + sha256(canonicalJson(input))[0:16]`（canonicalJson 为 UTF-8 字节序键排序 JSON，无时间戳）；`errors` 为 `{path, code, message}` 数组按 UTF-8 序排列；`summary` 封闭键 `{totalErrors, byCode}`；`trustStamp` 仅在 `accepted: true` 时由确定性工具写入，格式 `validate-draft.mjs:<runId>`，其余为 `null`；`draft` 中任何 AI 写入的 `signoff: approved` 或 `trustStamp` 必须先触发 `E_AI_SELF_APPROVAL` 并从输出中擦除。
  - 八类机械检测谓词与封闭错误码一一对应：`E_HALLUCINATED_FIELD`（`draft.constraints` / `draft.claim` 引用的字段不在 `declarations.fields`）；`E_WRONG_QUANTIFIER`（`draft.quantifier` 非空且不属于 `declarations.quantifiers` 的允许键或取值域不匹配）；`E_BUDGET_AS_PROOF`（`draft.claim` 命中 `declarations.budgetSignals` 且 `evidence` 无对应 `epistemic: proved` 的证明项）；`E_MISSING_EVIDENCE`（`evidence` 为空或无任何 `minimal: true` 项，或引用 `ref` 为空/非路径字符串）；`E_MONEY_ROUNDING`（`draft.money` 出现小数位超过 2 或舍入模式不在 `half-up|floor|ceil`）；`E_CONFIG_AS_BEHAVIOR`（`draft.configKey` 非空但不在 `declarations.configKeys` 或 `draft.claim` 以配置键存在性断言运行时行为）；`E_ILLEGAL_CONSTRAINT`（`draft.constraints` 未通过 WI3 `tools/semantic-core/validate.mjs` 的同类型/封闭 kind 校验）；`E_AI_SELF_APPROVAL`（`draft.signoff === 'approved'` 或 `draft.trustStamp != null`，AI 永不写 `approved`）。
  - CLI `node tools/validate-draft.mjs --input <json> [--strict] [--out <path>]`：usage/缺输入/封闭键非法/写 `analyzed/` exit 2；`errors.length > 0` 且 `--strict` exit 1（不带 `--strict` 输出 `accepted: false` 报告 exit 0）；`errors.length === 0` 输出 `accepted: true` 与工具 `trustStamp` exit 0；报告无时间戳、确定性排序、拒写 `analyzed/`。

## 2. 信任边界与签批纪律

- `proposedBy ∈ ai|human|tool` 是草稿的来源轴，不授予审批权。AI 永不写 `approved`：草稿中出现 `signoff === 'approved'` 或 `trustStamp != null` 时，机械门先产出 `E_AI_SELF_APPROVAL`，再从所有输出中擦除这两个字段。
- `accepted`、`approved` 与 `trustStamp` 只能由确定性工具 `tools/validate-draft.mjs` 在零错误时产生；`trustStamp = validate-draft.mjs:<runId>`，`runId = dg- + sha256(canonicalJson(input))[0:16]`，不含时间戳、进程号或环境值。
- `canonicalJson` 递归对对象键按 UTF-8 字节序升序、无空白分隔符、字符串按 JSON 转义、数组保持声明顺序、数字用最短往返 JSON 表示（禁 `NaN`/`Infinity`）。`errors` 按 `(path, code, message)` UTF-8 字节序升序，`summary.byCode` 按代码 UTF-8 字节序升序；报告 UTF-8、LF 结尾、2 空格缩进、无时间戳。
- 同一输入重复运行逐字节一致；`--out` 解析后任一路径分量等于 `analyzed` 即拒绝写入并 exit 2。

## 3. 八类失败模式

### 3.1 `E_HALLUCINATED_FIELD` — 幻觉字段

- 检测谓词：`draft.constraints` 或 `draft.claim` 引用的字段不在 `declarations.fields`。`draft.claim` 中除封闭连接词/布尔字面量与点分枚举字面量外的 ASCII 标识符均按字段引用处理；`draft.constraints` 的 `target`/`antecedent`/`source`/`stateField`/`scope[]`/`inputs[]` 与 `expr` 中的标识符按同样白名单核对。
- 正例：`declarations.fields = ["orderTotal","status"]`，`draft.claim = "orderTotal >= 0"`，字段已声明。
- 反例：`draft.claim = "orderAmount >= 0"` 或约束 `target: "discountRate"`，两者均未声明。
- 修复：把字段补齐到 `declarations.fields` 并同步领域声明，或把草稿改回已声明字段；不得靠新增隐式别名绕过白名单。

### 3.2 `E_WRONG_QUANTIFIER` — 错误量词

- 检测谓词：`draft.quantifier` 非空且不属于 `declarations.quantifiers` 的允许键或取值域不匹配。
- 正例：`declarations.quantifiers = {"forAll":["active","closed"],"exists":["pending"],"count":[0,10]}`，`draft.quantifier = {"forAll":"active"}`。
- 反例：`draft.quantifier = {"forAll":"draft"}`（值越界）或 `{"never":"active"}`（键未声明）。
- 修复：使用声明域内的量词键与取值，或先由领域 owner doc 修订声明域；禁止把存在性守卫静默升格为全称。

### 3.3 `E_BUDGET_AS_PROOF` — 预算当证明

- 检测谓词：`draft.claim` 命中 `declarations.budgetSignals` 且 `evidence` 无对应 `epistemic: proved` 的证明项。
- 正例：`claim = "在 2 人日预算内全部状态可达"`，`evidence` 含 `{surface:"fsm-proof", ref:"tools/fsm-check.mjs", epistemic:"proved", minimal:true}`。
- 反例：同一 `claim` 仅附 `epistemic: heuristic` 或 `measured` 的工时估算，没有结构证明。
- 修复：补上封闭结构上的精确证明条目；仅靠预算/上限/工时不能证明性质，达不到 `proved` 准入时须降级陈述而非冒充证明。

### 3.4 `E_MISSING_EVIDENCE` — 缺证据

- 检测谓词：`evidence` 为空或无任何 `minimal: true` 项，或引用 `ref` 为空/非路径字符串。
- 正例：`evidence = [{surface:"semantic-validation", ref:"tools/semantic-core/validate.mjs", epistemic:"measured", minimal:true}]`。
- 反例：`evidence = []`、全部 `minimal: false`，或 `ref: ""` / `ref: 42`。
- 修复：至少给出一条 `minimal: true` 且 `ref` 为非空路径字符串的证据；引用不存在的路径须改指真实工件，不得伪造。

### 3.5 `E_MONEY_ROUNDING` — 货币舍入

- 检测谓词：`draft.money` 出现小数位超过 2 或舍入模式不在 `half-up|floor|ceil`。
- 正例：`draft.money = {"amount":"12.35","rounding":"half-up"}`。
- 反例：`draft.money = {"amount":"12.345","rounding":"half-up"}` 或 `{"amount":"12.30","rounding":"bankers"}`。
- 修复：对齐货币最小单位与封闭舍入模式 `half-up|floor|ceil`，显式记录舍入依据；不得把未舍入的中间精度写成最终金额。

### 3.6 `E_CONFIG_AS_BEHAVIOR` — 配置当行为

- 检测谓词：`draft.configKey` 非空但不在 `declarations.configKeys`，或 `draft.claim` 以配置键存在性断言运行时行为。
- 正例：`configKey = "erp.sal.approval.enabled"` 在声明域内，`claim` 陈述受该开关守卫的具体运行时行为并附行为证据。
- 反例：`configKey = "erp.sal.magic.flag"` 未声明，或 `claim = "存在 erp.sal.approval.enabled 因此审批自动生成"`。
- 修复：核对真实配置声明与运行时激活链；配置键存在性不是行为证明，须以 `measured`/`proved` 证据分别登记配置存在与运行时效果。

### 3.7 `E_ILLEGAL_CONSTRAINT` — 非法约束/计算

- 检测谓词：`draft.constraints` 未通过 WI3 `tools/semantic-core/validate.mjs` 的同类型/封闭 kind 校验。
- 正例：`constraints` 中每项为合法 `semantic-input-v1` 约束（`kind` 在封闭 10 类内，表达式通过词法、语法、静态类型与结构校验）。
- 反例：`kind: "magic-rule"`（越界）、`int` 与 `decimal` 混算、`allowed` 含字面量类型不符或重复值、引用未声明枚举。
- 修复：按 `docs/design/business-semantic-core.md` 修正结构键、封闭 kind 与强类型表达式，再经 WI3 校验器复验；禁止隐式转换与宿主求值。

### 3.8 `E_AI_SELF_APPROVAL` — AI 自签 `approved`

- 检测谓词：`draft.signoff === 'approved'` 或 `draft.trustStamp != null`，AI 永不写 `approved`。
- 正例：AI 草稿仅填 `proposedBy: "ai"`，省略 `signoff` 与 `trustStamp`；零错误时由确定性工具写出 `trustStamp: "validate-draft.mjs:<runId>"`。
- 反例：`draft.signoff = "approved"` 或 `draft.trustStamp = "validate-draft.mjs:dg-0000000000000000"`。
- 修复：删除草稿中的 `signoff`/`trustStamp`，重新运行 `tools/validate-draft.mjs`；只有零错误的确定性工具输出可携带 `trustStamp`。

## 4. 与四类认识论类别的共存边界

- `evidence[].epistemic` 只取 `docs/design/knowledge-surface-epistemics.md` §2 的封闭四类 `proved|measured|heuristic|judged`；本文与机械门均不新增第五类，也不改写任何条目的类别。
- `draft-gate-v1` 是 `proved` 侧的机械校验门（对 `draft-validation-input-v1` 的封闭结构与八类谓词做精确判定），不冒充 `knowledge-report-v1` 四通道报告，也不改写 `check-report-v1`、`semantic-validation-v1`、`semantic-verdict-v1` 或 `semantic-analysis-v1`。
- `E_BUDGET_AS_PROOF` 落实「预算不是证明」：只有满足 §2.1 四条准入的证据才可作为 `proved`；`measured`、`heuristic`、`judged` 条目保持可见并按原类别消费，不得因出现在草稿中而升格或阻塞非门禁陈述。
- `E_AI_SELF_APPROVAL` 落实「AI 自己的结论不得表现为自动批准」；`trustStamp` 是确定性工具的执行凭据，不等于人类 `judged` 裁决，也不替代 `docs/design/knowledge-surface-epistemics.md` §4.6 的人类确认。

## 5. CLI 契约

- `node tools/validate-draft.mjs --input <json> [--strict] [--out <path>]`：usage/缺输入/封闭键非法/写 `analyzed/` exit 2；`errors.length > 0` 且 `--strict` exit 1（不带 `--strict` 输出 `accepted: false` 报告 exit 0）；`errors.length === 0` 输出 `accepted: true` 与工具 `trustStamp` exit 0；报告无时间戳、确定性排序、拒写 `analyzed/`。
- 未给 `--out` 时报告写到 stdout；给 `--out` 时报告写到该文件并在 stdout 输出一行摘要。
