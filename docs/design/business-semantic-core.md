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

## 8. CLI 契约

`node tools/semantic-core/cli.mjs validate --input <json> [--strict] [--out <file>]` 是本内核当前唯一子命令。

- `assemble`、`prove`、`coverage`、`analyze-change` 属后续装配/求解工作项，传入即 fail-loud 退出 2，本 CLI 不实现。
- 缺失 `--input`、输入文件不存在、输入 JSON 非法或参数越界：fail-loud 退出 2，不写出报告。
- `--out` 解析后的绝对路径任一分量等于 `analyzed`：立即拒绝（`E_OUT_PROTECTED`）并退出 2，不创建目录、不写任何文件。
- `errors.length > 0` 且指定 `--strict`：输出报告并退出 1；不带 `--strict`：输出报告并退出 0，报告 `valid: false` 如实呈现。
- 合法输入退出 0；未给 `--out` 时报告写到 stdout，给 `--out` 时报告写到该文件并在 stdout 输出一行摘要。
- 源码与测试静态禁止 `eval(`、`new Function`、`Function(`；实现仅使用 `node:crypto` 的 `sha256` 与纯数据解析，不执行表达式。

## 9. 与知识信封的边界

本报告是 `semantic-validation-v1` 结构校验面，不冒充 `knowledge-report-v1` 四通道报告，也不改写 `proved|measured|heuristic|judged` 类别。后续装配与求解工作项消费本内核的规范 IR 与 `exprHash` 时，仍按 `docs/design/knowledge-surface-epistemics.md` 的准入测试登记类别、理由与假定。
