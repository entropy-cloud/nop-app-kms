# Business Semantic Core (受限业务语义内核)

## 定位

本文是受限业务语义语言、强类型表达式、规范 IR 与封闭约束 kind 全集的唯一规范权威，供类型检查、约束校验、后续多引擎求解与变更判定共同消费。表达式仅解析为规范数据结构并做静态类型检查，**永不 eval、永不调用 `Function`、永不执行 `new Function`、永不执行宿主代码**；任何宿主求值构造在源码与输入中一律禁止。

领域判定与知识类别遵循 `docs/design/knowledge-surface-epistemics.md`：本内核的校验报告只声明结构可机械核验的 `measured` 事实与 `proved` 结构判定，不改写四类认识论类别，不产生时间戳。分母与七值处置口径引用 `tools/analysis-denominator.mjs` 与 `docs/architecture/knowledge-query.md`，不在本文复制定义。`analyzed/` 为只读数据面，本内核只读消费，所有输出经 `--out` 写入非保护路径。

## 1. 输入文档

输入为 UTF-8 JSON，顶层封闭键恰为 `{schema, enums, fields, constraints}`；未知键、缺键、非对象值一律拒绝。

- `schema`：常量字符串 `"semantic-input-v1"`。
- `enums`：对象，键为枚举类型名 `[A-Za-z_][A-Za-z0-9_]*`，值为非空字符串数组，元素为 `[A-Za-z_][A-Za-z0-9_]*`，集合内去重后长度与数组长度相等。
- `fields`：对象，键为字段名 `[A-Za-z_][A-Za-z0-9_]*`，值为类型表达式字符串（§3），不得与枚举类型名冲突。
- `constraints`：数组，元素为约束对象（§5）；`id` 在全部约束内唯一。

字段名与枚举名使用 ASCII 标识符；保留字 `true`、`false`、`eval`、`Function`、`new` 不得作为字段名、枚举名或表达式标识符。

## 2. 词法

词法单元为封闭集：

| Token | 形态 | 说明 |
| --- | --- | --- |
| `IDENT` | `[A-Za-z_][A-Za-z0-9_]*`（非保留字） | 字段引用或枚举类型名片段 |
| `ENUM_LIT` | `[A-Za-z_][A-Za-z0-9_]*\.[A-Za-z_][A-Za-z0-9_]*` | 枚举字面量 `<EnumName>.<value>`，如 `OrderStatus.approved` |
| `STRING` | `"..."` 或 `'...'` | JSON 字符串转义；禁止未转义换行与控制字符 |
| `INT` | `[0-9]+` | 十进制整数，须在 JS 安全整数范围内 |
| `DECIMAL` | `[0-9]+\.[0-9]+` | 十进制小数，保留原始字面的位数与尾零 |
| `DATE` | `@[0-9]{4}-[0-9]{2}-[0-9]{2}` | 日历有效日期，拒绝 `2026-02-30` 一类无效日期 |
| `BOOL` | `true` \| `false` | 布尔字面量 |
| `OP` | `\|\| && == != <= >= < > + - * / % !` | 封闭运算符集 |
| `PUNC` | `( ) ,` | 分组与参数分隔 |

空白（空格、制表、LF、CR）被跳过。注释、赋值 `=`、成员下标 `[` `]`、分号 `;`、反引号、函数调用 `(`、`eval`、`Function`、`new`、任意未登记字符均触发 `E_FORBIDDEN_TOKEN` 或 `E_LEX` 拒绝。禁止反引号模板、正则字面量、箭头函数、对象/数组表达式字面量。

## 3. 类型系统

原始类型封闭集：`string | int | decimal | boolean | date | enum`。枚举以声明名（§1 `enums` 的键）作为具名类型，例如 `OrderStatus`；枚举字面量写作 `OrderStatus.approved`，类型即 `OrderStatus`。显式集合类型写作 `list(T)` 与 `set(T)`，其中 `T` 为原始类型或具名枚举；禁止嵌套集合（`list(list(int))`）、禁止 `any`/`null`/`void`/`unknown`。

**无隐式转换**：任意两种不同写法或不同类型的相遇均为错误，代码 `E_IMPLICIT_CONVERSION` 或 `E_TYPE_MISMATCH`。特别地：

- `string` 不转 `int`/`decimal`，`int` 不转 `decimal`，数字不转 `string`；
- `string` 不转 `date`，`string` 不转具名 `enum`，数字不转 `boolean`；
- 字符串字面量 `"approved"` 不能与 `OrderStatus` 字段比较；必须写 `OrderStatus.approved`；
- `+` 不做字符串拼接，仅用于同类型 `int` 或 `decimal`；
- 不允许声明缺省值、缺省类型或类型推断兜底。

## 4. 受限表达式语法与静态类型规则

语法（递归下降，EBNF；优先级自低至高）：

```text
expr     := orExpr
orExpr   := andExpr ( '||' andExpr )*
andExpr  := eqExpr  ( '&&' eqExpr )*
eqExpr   := relExpr ( ('==' | '!=') relExpr )*
relExpr  := addExpr ( ('<' | '<=' | '>' | '>=') addExpr )*
addExpr  := mulExpr ( ('+' | '-') mulExpr )*
mulExpr  := unary   ( ('*' | '/' | '%') unary )*
unary    := ('!' | '-') unary | primary
primary  := '(' expr ')' | STRING | INT | DECIMAL | DATE | BOOL | ENUM_LIT | IDENT
```

不允许函数调用、方法调用、成员访问、下标、赋值、三元表达式、多表达式序列；多余尾输入一律拒绝（`E_PARSE`）。标识符必须在 `fields` 中声明，否则 `E_UNKNOWN_SYMBOL`。枚举字面量的枚举名与成员必须在 `enums` 中声明，否则 `E_UNKNOWN_ENUM`。

静态类型规则（结果类型写入 IR 节点 `ty`）：

| 形式 | 操作数类型 | 结果类型 | 拒绝条件 |
| --- | --- | --- | --- |
| `!e` | `boolean` | `boolean` | 非布尔 |
| `-e` | `int` \| `decimal` | 与 `e` 相同 | 非数值 |
| `e1 + e2`、`-`、`*` | 两侧同类型且为 `int` 或 `decimal` | 同类型 | 任一非数值或两侧不同类型 |
| `e1 / e2`、`%` | 两侧同为 `int`，`e2` 为非零整数字面量 | `int` | 非 `int`、右侧非零校验失败（禁止除零） |
| `e1 == e2`、`!=` | 两侧同类型且为标量（`string`/`int`/`decimal`/`boolean`/`date`/具名枚举） | `boolean` | 类型不同或为集合类型 |
| `e1 < e2`、`<=`、`>`、`>=` | 两侧同类型且为 `string`/`int`/`decimal`/`date` | `boolean` | 类型不同、非可序类型或含枚举/布尔 |
| `e1 && e2`、`\|\|` | 两侧均为 `boolean` | `boolean` | 非布尔 |

运算不依赖 JS 数值隐式强制：`int` 与 `decimal` 字面量以十进制字面字符串保存在 IR 中；静态检查阶段只推导类型与规范 AST，不计算结果值。

## 5. 规范 IR 与 `exprHash`

每条合法约束产出规范 IR 对象，键集恰为 `{ir, id, kind, subject, structural, expr}`：

- `ir`：常量 `"semantic-constraint-ir-v1"`；
- `id`、`kind`、`subject`：逐字来自输入；
- `structural`：该 kind 的规范结构对象（§6），键按 UTF-8 字节序排列，字面量按 §7 规范化；
- `expr`：规范 AST。AST 节点封闭形态为 `{t:'lit', v, ty}`、`{t:'ref', name, ty}`、`{t:'un', op, arg, ty}`、`{t:'bin', op, left, right, ty}`；节点键按 UTF-8 字节序排列。

`canonicalIR = canonicalJson(IR对象)`：`canonicalJson` 递归对对象键按 UTF-8 字节序升序，无空白分隔符，字符串按 JSON 转义，数组保持声明顺序，数字使用最短往返 JSON 表示（禁 `NaN`/`Infinity`）。规范串不含任何时间戳、进程号或环境值。

`exprHash = sha256(UTF-8(canonicalIR))`，64 位小写十六进制。相同语义约束在字段/枚举声明顺序变化时若 `canonicalIR` 一致，则 `exprHash` 逐字节一致；任意结构、字面量或 AST 差异均改变 `exprHash`。

## 6. 封闭约束 kind 全集

约束 kind 为封闭集，恰为以下 10 个：`domain`、`required`、`conditional-requirement`、`uniqueness`、`inclusion-dependency`、`invariant`、`arithmetic-identity`、`merge-policy`、`lifecycle-claim`、`coverage-disposition`。其它值一律 `E_ILLEGAL_KIND` 拒绝。

每条约束顶层键集恰为 `{id, kind, subject, expr, ...structuralKeys}`；`id` 为非空字符串且全局唯一（`E_DUPLICATE_DEFINITION`），`subject` 为非空字符串，`expr` 为受限表达式字符串且按各表要求类型化。

`Lit(T)` 表示与类型 `T` 严格同型的字面量 JSON 编码：`int` = JSON 整数（安全整数）；`decimal` = 匹配 `^-?[0-9]+\.[0-9]+$` 的字符串；`boolean` = JSON 布尔；`string` = JSON 字符串；`date` = 日历有效的 `"YYYY-MM-DD"` 字符串；具名枚举 = `"<EnumName>.<value>"` 字符串且在声明域内。`Lit(T)` 不接受其它类型编码，违者 `E_IMPLICIT_CONVERSION`。

| kind | 专属结构键（封闭） | 结构约束 | `expr` 类型 | 主要拒绝条件 |
| --- | --- | --- | --- | --- |
| `domain` | `target`, `allowed` | `target` 为已声明字段；`allowed` 为非空 `Lit(type(target))` 数组且无重复 | `boolean` | 目标未声明；空值域；字面量类型不符或枚举成员越界；重复值；`expr` 非布尔 |
| `required` | `target` | `target` 为已声明字段 | `boolean` | 目标未声明；`expr` 非布尔 |
| `conditional-requirement` | `target`, `antecedent` | `target` 为已声明字段；`antecedent` 为已声明 `boolean` 字段且非 `target` | `boolean` | 目标/前件未声明；前件非 `boolean`；前件等于目标；`expr` 非布尔 |
| `uniqueness` | `target`, `scope` | `target` 为已声明字段；`scope` 为已声明字段名数组（可空），元素互异且不含 `target` | `boolean` | 目标或任一 scope 字段未声明；scope 重复或包含 `target`；`expr` 非布尔 |
| `inclusion-dependency` | `source`, `target`, `mapping` | `source`、`target` 为已声明字段；`mapping` 为非空对象数组，每项键集恰为 `{from, to}`，`from` 为 `Lit(type(source))` 且互不重复，`to` 为非空 `Lit(type(target))` 数组且无重复 | `boolean` | 字段未声明；映射为空；`from` 重复；`from`/`to` 字面量类型不符；`to` 为空或重复；`expr` 非布尔 |
| `invariant` | `scope` | `scope` 为非空已声明字段名数组且无重复 | `boolean` | scope 为空；字段未声明或重复；`expr` 非布尔 |
| `arithmetic-identity` | `target`, `inputs` | `target` 为 `int` 或 `decimal` 字段；`inputs` 为非空已声明 `int`/`decimal` 字段数组且互异、不含 `target` | 与 `type(target)` 严格相同 | 目标/输入非数值类型；inputs 为空或重复；`expr` 类型与目标不符（含 `int`/`decimal` 混用） |
| `merge-policy` | `target`, `strategy`, `actor` | `target` 为已声明字段；`strategy` 取值于封闭集 `override\|reject\|union\|intersect\|last-write-wins`；`actor` 为非空字符串 | `boolean` | 目标未声明；策略越界；`actor` 为空；`expr` 非布尔 |
| `lifecycle-claim` | `entity`, `stateField`, `from`, `to`, `claim` | `entity`、`claim` 非空字符串；`stateField` 为具名枚举字段；`from`、`to` 为该枚举声明成员且不相等 | `boolean` | `entity`/`claim` 为空；`stateField` 非枚举；`from`/`to` 越界或相等；`expr` 非布尔 |
| `coverage-disposition` | `surface`, `checkId`, `disposition`, `denominator` | `surface`、`checkId` 非空字符串；`disposition` 取值于封闭集 `modeled\|exempt-out-of-scope\|exempt-legacy\|exempt-technical\|future\|unknown\|unmodeled`；`denominator` 为非负安全整数 | `boolean` | 字符串为空；处置越界；分母为负或非整数；`expr` 非布尔 |

结构字段中的字段名、枚举名与字面量在写入规范 IR 前按上述规则严格校验；任何越界即 fail-loud 拒绝，不做宽松归一化或猜型。

## 7. 校验报告 `semantic-validation-v1`

报告顶层键集恰为 `{schema, runId, valid, constraints, errors, summary}`；未知键非法。

- `schema`：常量 `"semantic-validation-v1"`。
- `runId`：`"sv-" + sha256(UTF-8(canonicalJson(输入文档)))[0:16]`；只取输入内容哈希，不取时钟或环境变量。
- `valid`：布尔，当且仅当 `errors.length === 0`。
- `constraints`：按 `(id, kind, subject, exprHash)` UTF-8 字节序升序排列；每项键集恰为 `{id, kind, subject, exprHash, canonicalIR, exprType}`，其中 `exprType` 为表达式结果类型字符串，或其不可判定时的 `null`。仅完全通过词法、语法、类型与结构校验的约束进入本数组。
- `errors`：按 `(path, code, message)` UTF-8 字节序升序排列，重复项不静默去重；每项键集恰为 `{path, code, message}`，`path` 指向输入 JSON 位置（如 `constraints[3].expr`），`code` 取自封闭错误码集，`message` 为非空说明。
- `summary`：键集恰为 `{total, accepted, rejected, errorCount, byKind}`；`total` = 输入约束条数，`accepted` = `constraints.length`，`rejected` = 至少产生 1 条错误的约束条数，`errorCount` = `errors.length`，`byKind` 键集恰为 §6 的 10 个 kind，值为该 kind 通过校验的条数。`accepted + rejected = total` 恒成立。

错误码封闭集：`E_SCHEMA`、`E_LEX`、`E_FORBIDDEN_TOKEN`、`E_PARSE`、`E_UNKNOWN_SYMBOL`、`E_UNKNOWN_ENUM`、`E_TYPE_MISMATCH`、`E_IMPLICIT_CONVERSION`、`E_ILLEGAL_KIND`、`E_DUPLICATE_DEFINITION`、`E_STRUCTURE`、`E_OUT_PROTECTED`。

报告不含时间戳；UTF-8、LF 结尾、2 空格缩进、对象键按上述声明顺序序列化；同一输入重复运行逐字节一致。

## 8. 求解引擎与四值 verdict 契约

本内核的求解层消费 §5 规范 IR（`canonicalIR`、`exprHash`、规范 AST）与 §1 声明域，输出 `semantic-verdict-v1`。求解层不扩展 §1 顶层输入键、不改写 §7 校验报告，表达式求值仍只走规范 AST 的纯数据解释（精确 BigInt 有理数），永不 eval、永不调用 `Function`、不使用宿主时钟或环境变量。

### 8.1 封闭四值 verdict 与封闭 reason 集

逐约束与聚合 verdict 的封闭集恰为 `proved | violated | unprovable | skipped`：

| verdict | 含义 | witness | reason |
| --- | --- | --- | --- |
| `proved` | 在枚举的封闭世界有限域内，全部候选赋值满足该约束；精确推导，`approx: exact` 且必须列出 `assumptions` | 禁止携带 | 禁止携带 |
| `violated` | 存在可复核的反例赋值或迁移轨迹，使该约束被违反 | **必带**可独立重放的 witness | 禁止携带 |
| `unprovable` | 引擎能力或显式上界不足，未作全称结论；不得静默截断为 `proved` | 禁止携带 | **必带**，取自封闭 reason 集 |
| `skipped` | 输入不可投影到该引擎或无关，未参与判定 | 禁止携带 | **必带**，取自封闭 reason 集 |

封闭 reason 集恰为：`bound-exceeded`、`domain-too-large`、`search-bound-exceeded`、`iteration-bound-exceeded`、`clause-bound-exceeded`、`non-projectable`、`unsupported-expression`、`unsupported-kind`、`no-projectable-input`、`empty-domain`、`approx-only`、`undefined-state`、`unknown-state-value`、`guard-error`、`invalid-witness`。越界 reason 构造即 fail-loud 抛错。

聚合 verdict 优先序：`violated`（取首条可复核 witness）→ `proved`（约束非空且全部 `proved`）→ `unprovable`（取首条 reason）→ `skipped`（取首条 reason）；零约束输入聚合为 `skipped(no-projectable-input)`。

### 8.2 witness 与独立重放自检

`violated` 的 witness 封闭键为 `{engine, constraintId, exprHash, model, trace?}`：`model` 为字段名到规范字面量的赋值映射（或 `fsm` 的受控投影数据），`trace` 为引擎特定的可复核轨迹。构造器在产出每条 `violated` 前必须调用**独立重放器** `replayWitness`：重放器不复用产出引擎的判定路径，而是从 `canonicalIR` 重新解析规范 AST、以精确 BigInt 有理数重新求值赋值（对 `datalog` 重新计算投影闭包违例事实；对 `interval` 校验赋值点落在保守外近似区间内；对 `fsm` 直接用 `tools/fsm-lib/semantics.mjs` 的 `normalizeModel` + `step` 重放 `trace`），并要求至少一条约束确被违反。重放不通过即 fail-loud 抛 `E_WITNESS_REPLAY`，绝不写出不可复核的 `violated`；`unprovable` 与 `skipped` 携带 witness 同样 fail-loud。

### 8.3 六引擎能力、上界与近似纪律

统一入口 `solve(engine, { input, constraints, options })`，引擎名封闭集为 `enum | sat | datalog | arith | interval | fsm`，全部确定性、无时间戳、无外部求解器依赖：

- `enum`：从字段声明域与表达式字面量构造有限候选集，显式上界 `maxDomainProduct` / `maxModels`；穷举赋值并用精确有理数解释规范 AST。超上界返回 `unprovable(bound-exceeded)`，永不静默截断为 `proved`。
- `sat`：纯 JS DPLL（变量、子句、单元传播、纯字面量、确定性分支，无 `eval`）；把有限域一热编码与 Tseitin CNF 子句化，对每条约束的 `¬expr` 求可满足性，显式 `maxClauses` / `maxDecisions` 上界；超上界返回 `unprovable(clause-bound-exceeded | bound-exceeded)`。
- `datalog`：从 §8.4 投影的封闭事实与分层 Horn 规则做单调不动点闭包，显式 `maxIterations` 上界；未收敛返回 `unprovable(iteration-bound-exceeded)`，无投影输入返回 `skipped(no-projectable-input)`。
- `arith`：BigInt 精确有理数（分子/分母约分、正分母）加有界线性搜索；**永不输出 `proved`**，反例给 `violated`，其余至多 `unprovable(search-bound-exceeded)`。
- `interval`：区间算术保守外近似（数值端点为 BigInt 有理数，布尔比较采用三值 Kleene 逻辑）；**永不输出 `proved`**，仅在区间确证违例时给 `violated`，其余 `unprovable(approx-only | bound-exceeded)`。
- `fsm`：委托适配器，委托 `tools/fsm-lib/semantics.mjs` 的 `normalizeModel` + `step()`，不复制 FSM 规则；六类结果按 §8.5 映射四值。

### 8.4 从 WI3 规范 IR 到 `datalog` 的确定性投影

投影输入是 §5 规范 IR 的 `structural` 与 `expr`，输出 `{facts, rules, strata, skippedIds}`，按 UTF-8 字节序排序、无时间戳：

- `domain(field, literal)` ← `domain.target` 与 `domain.allowed` 的每个规范化字面量；
- `required(field)` ← `required.target`；
- `mapping(sourceLiteral, targetLiteral)` ← `inclusion-dependency.mapping` 每项 `from` 与每个 `to` 的笛卡尔积；
- `domain_field(field)` ← `domain.target`；`expr_atom(constraintId, op, arg...)` ← 布尔 `expr` AST 中的比较/布尔节点；
- 规则（Horn，分层 Negation）：`allowed_target(X, Y) :- mapping(X, Y)`；`domain_violation(CID, F, V) :- field_value(F, V), domain_field(F), not domain(F, V)`；`required_missing(CID, F) :- required(F), not present(F)`；`inclusion_violation(CID, S, T) :- mapping_source(S), field_value(S, SVal), field_value(T, TVal), not allowed_target(SVal, TVal)`。
- 分层顺序： stratum 0 = 基础事实与正规则（`mapping`、`allowed_target`）；stratum 1 = 带否定规则（`domain_violation`、`required_missing`、`inclusion_violation`）。每 stratum 单调不动点闭包至显式迭代上界。
- 赋值作为 `field_value(field, literal)` / `present(field)` 输入事实注入；`structural` 与 `expr` 不属于上述可投影形态（如集合类型字段、无字面量候选、复杂嵌套算术恒等式）的约束标 `skipped(non-projectable | unsupported-expression)`，不猜型、不私造输入键。

### 8.5 `lifecycle-claim` 到 `fsm` 的确定性投影与 step 映射

对每条 `lifecycle-claim(entity, stateField, from, to, claim)`，按 `enums[stateField]` 的声明序构造最小受控 XDSL data：顶层 `state` 对象含 `from`、`to` 两个状态，键为枚举成员名，`stateValue` 取 `"<EnumName>.<member>"`，`from` 带 `initial: true`、`to` 带 `final: true`；`from` 状态的 `transition` 数组含唯一迁移 `{ id: <constraintId>, event: <claim>, target: <to-member> }`；`stateValueType: "STRING"`、`ignoreUnknownTransition: false`。非 `lifecycle-claim` 约束一律 `skipped(non-projectable)`；无 `lifecycle-claim` 输入聚合为 `skipped(no-projectable-input)`。

调用 `step(normalizeModel(xdslData), fromStateValue, claim)` 的六类结果映射：`transition` 且 `to === toStateValue` → `proved`；`transition` 且 `to !== toStateValue`、`ignored`、`error:no-transition-for-event` → `violated`（带含 `trace` 的 witness）；`error:undefined-state` → `unprovable(undefined-state)`；`error:unknown-state-value` → `unprovable(unknown-state-value)`；`guard-error` → `unprovable(guard-error)`。

### 8.6 `semantic-verdict-v1` 报告与 CLI 所有权

报告顶层封闭键恰为 `{schema, runId, engine, verdict, constraints, summary, reason?, witness?}`；`runId = "svr-" + sha256(UTF-8(canonicalJson(输入文档)))[0:16]`，不含时间戳或环境值。每条 `constraints` 项按 `(id, exprHash)` UTF-8 字节序升序，键集恰为 `{id, kind, subject, exprHash, verdict, reason?, approx?, assumptions?, witness?}`；`summary` 键集恰为 `{total, proved, violated, unprovable, skipped, witnessCount, boundExceeded}`。UTF-8、LF 结尾、2 空格缩进、声明键序序列化，同输入逐字节一致。

`check-report-v1`（`docs/design/fsm-proof-toolchain.md` §8）与 `knowledge-report-v1`（`docs/design/knowledge-surface-epistemics.md` §4）保持独立合法，本契约不互改字段、不互改认识论类别；`semantic-verdict-v1` 是求解层新报告面。

## 9. CLI 契约

- `node tools/semantic-core/cli.mjs validate --input <json> [--strict] [--out <file>]`：校验子命令；输出 `semantic-validation-v1`。错误 `errors.length > 0` 且 `--strict` 退出 1，不带 `--strict` 退出 0 并如实输出 `valid: false`。
- `node tools/semantic-core/cli.mjs prove --engine <name> --input <json> [--strict] [--out <file>]`：求解子命令，`<name>` 取自 §8.3 六引擎封闭集；输出 `semantic-verdict-v1`。`--strict` 下聚合 verdict 非 `proved` 退出 1，否则退出 0；不带 `--strict` 一律退出 0 并如实呈现 verdict。
- `node tools/semantic-core/cli.mjs assemble --input <json> [--strict] [--out <file>]`、`coverage --input <json> [--strict] [--out <file>]`、`analyze-change --input <json> [--strict] [--out <file>]`：§11 语义层装配、覆盖与变更判定子命令，消费 `semantic-assembly-input-v1`，输出 `semantic-analysis-v1`。`--strict` 下聚合 verdict 非 `proved` 退出 1，否则退出 0；不带 `--strict` 一律退出 0 并如实呈现 verdict。
- 缺失 `--input`、求解缺 `--engine`、输入文件不存在、输入 JSON 非法、输入契约越界、引擎越界或参数越界（含对 `assemble|coverage|analyze-change` 传 `--engine`）：fail-loud 退出 2，不写出报告。
- `--out` 解析后的绝对路径任一分量等于 `analyzed`：立即拒绝（`E_OUT_PROTECTED`）并退出 2，不创建目录、不写任何文件。
- 未给 `--out` 时报告写到 stdout，给 `--out` 时报告写到该文件并在 stdout 输出一行摘要。
- 源码与测试静态禁止 `eval(`、`new Function`、`Function(`；实现仅使用 `node:crypto` 的 `sha256` 与纯数据解析，不执行表达式。

## 10. 与知识信封的边界

本报告是 `semantic-validation-v1` 结构校验面，不冒充 `knowledge-report-v1` 四通道报告，也不改写 `proved|measured|heuristic|judged` 类别。后续装配与求解工作项消费本内核的规范 IR 与 `exprHash` 时，仍按 `docs/design/knowledge-surface-epistemics.md` 的准入测试登记类别、理由与假定。

## 11. 语义装配、MUS 与变更六态

### 11.1 输入契约 `semantic-assembly-input-v1`

`assemble`、`coverage`、`analyze-change` 共用独立顶层 JSON 文档，不扩展 §1 `semantic-input-v1`，不改写 §7 `semantic-validation-v1` 与 §8.6 `semantic-verdict-v1`。顶层键集恰为 `{schema, base, variants?, change?, denominator?}`；未知键、缺 `schema`/`base`、非对象值一律 fail-loud 拒绝（退出 2，不写报告）。

- `schema`：常量 `"semantic-assembly-input-v1"`。
- `base`：`semantic-input-v1` 文档，须通过 §7 校验且 `valid: true`；用作 `assemble` 与 `coverage` 的装配基线。约束 `id` 在全文（base、全部 variants）内唯一。
- `variants`：可选数组；每项键集恰为 `{id, presenceCondition, constraints}`，`id` 为非空且互异字符串，`presenceCondition` 为在 `base.fields`/`base.enums` 上通过 §3–§4 类型检查的布尔表达式字符串，`constraints` 为 §6 约束数组、按 `base` 声明域通过 §7 全量校验。出现校验错误、未知键或重复约束 id 即 fail-loud。
- `change`：可选对象，键集恰为 `{before, after}`；两者各为合法 `semantic-input-v1`。按 `exprHash` 与结构对象 `structural`（规范 JSON）比较约束，计算 `removed`（仅 before）、`added`（仅 after）、`changed`（同 id 而 `exprHash` 或 `structural` 相异），各组按 id 升序。
- `denominator`：可选 `analysis-denominator-v1` 报告路径字符串（相对路径按进程工作目录解析）或内联对象；须满足 `tools/analysis-denominator.mjs` 的顶层封闭键、处置封闭集与守恒约束。`coverage` 必填 `denominator`，缺失即 fail-loud，禁止伪造覆盖事实。

`variants` 对 `assemble`/`coverage` 作用于 `base`；对 `analyze-change` 作用于 `change.after`（目标态），`presenceCondition` 在 `change.after` 声明域上判定。

### 11.2 presence condition 全称化

`presenceCondition` 的语义为存在性守卫，不得静默升格为无条件约束。装配层按 §8.3 `enum` 的封闭世界有限候选域（`candidateDomain` + `enumerateAssignments`，显式上界）枚举前件所引用全部字段的赋值组合：

- 仅当所有候选赋值下 `presenceCondition` 均精确求值为 `true`，该变体的约束才进入**无条件装配集**，与 `base.constraints` 合并并按 `(id, kind, subject, exprHash)` 升序排序；
- 任一赋值为 `false`、引用字段候选域为空或枚举超上界，该变体约束记为**条件约束**，在报告 `constraints` 中以 `skipped(non-projectable)` 呈现，绝不升格为全称 `proved`；其非全称事实以 `measured` 证据登记于 `evidence`。

### 11.3 MUS 最小性与可复核反例

冲突源为装配后经 §8.3 `enum` 引擎判定 `violated` 的约束子集；聚合 `violated` 必须带有经 §8.2 `replayWitness` 独立重放通过的 witness。最小冲突集（MUS）按确定性删除式最小化构造：以 `violated` 约束 id 升序为候选序，逐条试删；若删后重新求解仍为 `violated` 且 witness 独立重放通过，则该约束冗余并从冲突集删除，否则保留。最终 MUS 满足：**逐条删除任一成员后，均不再得到可重放的 `violated`**。MUS 反例沿用 WI4 `WITNESS_KEYS` 封闭键集与 `replayWitness` 独立重放器；重放失败即 fail-loud，绝不输出不可复核的冲突证据。MUS 归 `assemble` 的判定能力，不是第六个子命令。

### 11.4 覆盖与分母消费

`coverage` 消费 `analysis-denominator-v1` 的 `dispositions` 与 `denominator` 事实，并读取装配集中 `coverage-disposition` 约束的 `disposition`。处置 `unknown`、`unmodeled`、`future` 以及零分母的同类 `scopeDisposition` 登记为 `model-gap`（`measured` 证据逐条引用 `surface/checkId/id:<disposition>`）；其余已建模与豁免处置登记为 `covered`，只引用真实存在的 `modeled` 行计数，禁止合成、提升或伪造 `modeled`。

### 11.5 变更判定六态优先序

`analyze-change` 按以下固定优先序取**首个命中态**，低优先态不得覆盖高优先态：

| 序 | `status` | 触发条件 | `evidence` / `reasons` |
| --- | --- | --- | --- |
| 1 | `model-gap` | 分母存在 `unknown\|unmodeled\|future` 缺口，或目标态存在同名 `coverage-disposition`，或装配判定含 `unprovable`/`skipped` | 缺口逐条 `measured` 证据 + 相应 WI4 封闭 reason |
| 2 | `contradiction` | 目标态装配判定 `violated` | MUS 约束 id 与经 `replayWitness` 重放的 witness：`proved` 证据 |
| 3 | `covered` | `removed=added=changed=0` 且判定 `proved` | 分母 `covered` 行与装配约束 id：`measured`/`proved` |
| 4 | `compatible-with-switch` | 仅 `added`（`removed=changed=0`）、判定 `proved`，且每条新增约束均引用 `boolean` 或具名枚举开关字段 | 开关字段与新增约束 id：`proved` |
| 5 | `narrowing` | 仅 `added`、判定 `proved`，但不满足全新增约束开关守卫 | 新增约束 id 与单调收窄理由：`proved` |
| 6 | `incompatible` | 存在 `removed` 或 `changed`，且无上述更高优先态 | 移除/改写约束 id：`measured` 与装配判定 `proved` 证据 |

`status` 仅由 `analyze-change` 使用；`assemble` 与 `coverage` 恒为 `"n/a"`。六态与 WI4 四值 verdict 正交：`verdict` 仍按 §8.1 聚合优先序如实呈现机械判定（例如 `model-gap` 同时存在可重放反例时 `verdict: violated`），不得因状态名而掩盖反例或缺口。

### 11.6 `semantic-analysis-v1` 报告与共存边界

`assemble`、`coverage`、`analyze-change` 的顶层封闭键恰为 `{schema, runId, command, verdict, status, evidence, reasons, constraints, summary}`；未知键非法。

- `schema`：常量 `"semantic-analysis-v1"`。
- `runId`：`"sa-" + sha256(UTF-8(canonicalJson(输入文档)))[0:16]`；只取输入内容哈希，无时间戳、进程号或环境值。
- `command`：封闭集 `assemble | coverage | analyze-change`。
- `verdict`：§8.1 封闭四值，按 §8.1 优先序聚合 `constraints` 行。
- `status`：`n/a` 或 §11.5 六态封闭集 `model-gap | contradiction | covered | compatible-with-switch | narrowing | incompatible`。
- `evidence`：按 `(surface, ref, epistemic)` UTF-8 字节序升序；每项键集恰为 `{surface, ref, epistemic}`，`epistemic` 取自 `docs/design/knowledge-surface-epistemics.md` §2 四类封闭集，且只按该文准入测试登记，不新增第五类。
- `reasons`：去重升序数组，元素取自 §8.1 WI4 封闭 reason 集，等于 `constraints` 行与命令级理由的并集。
- `constraints`：按 `(id, exprHash)` 升序；每项键集恰为 §8.6 `VERDICT_ROW_KEYS` 中的合法四值行键（`{id, kind, subject, exprHash, verdict, reason?, approx?, assumptions?, witness?}`），`violated` 必带 `WITNESS_KEYS` 可重放 witness，`unprovable`/`skipped` 必带封闭 reason 且禁带 witness。
- `summary`：键集恰为 `{total, proved, violated, unprovable, skipped, witnessCount, musSize, conditional, removed, added, changed, denominatorTotal, denominatorModeled, denominatorGap}`，全为非负整数且与 `constraints`、MUS、变体、变更差与分母事实逐项相符。

报告 UTF-8、LF 结尾、2 空格缩进、上述声明键序序列化，同输入重跑逐字节一致。`knowledge-report-v1` 四通道与 `check-report-v1` 四态保持独立合法，本契约不互改字段、不互改认识论类别；`semantic-analysis-v1` 与之共存。
