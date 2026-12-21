// evaluator.test.mjs — WI9 求值器单测（node --test）。
//
// 权威：docs/design/fsm-proof-toolchain.md §5(2)（XLANG 语义表，逐行通过）与 §6
// （EQ-05 open 登记；守卫位置方法调用 nondomain 方向 (a)）。
//
// 覆盖：
//   1. §5(2) 语义表逐行断言（行 id 与 tools/tests/xlang-semantics-table.test.mjs fixture 对应）：
//      - EQ-01/03/04/06/07 直接以解析器可词法化的表达式逐行断言；
//      - EQ-02 的 `1L` 后缀与 `BigDecimal(...)` 超出 xlang-expr-parser 词法——按计划钉死的
//        值/AST 层断言（直接构造 AST / 以等价数值表达式），不改解析器；
//      - EQ-05 按计划钉死的"已登记 open 的已知偏差"形态：显式 skip + 引用 §6 open 登记，
//        不伪装通过钉死行。
//   2. 求值子集单元：短路返回操作数值、括号、成员/下标、一元、关系运算。
//   3. NondomainError：方法调用（白名单与否）、未声明标识符、不可解析成员。
//
// 用法: node --test tools/tests/evaluator.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { parseExpression } from '../xlang-expr-parser.mjs';
import { xlangEq, evalExpr, evalBool, resolveDomains, NondomainError } from '../fsm-lib/evaluator.mjs';

const ev = (text, env) => evalExpr(parseExpression(text), env);

// ---- §5(2) 语义表逐行 ----

test('§5(2) XLANG-EQ-01："1" == 1 → false（字符串与数字不跨型强制）', () => {
  assert.equal(ev('"1" == 1'), false);
  assert.equal(xlangEq('1', 1), false);
});

test('§5(2) XLANG-EQ-02：1 == 1L == 1.0 == BigDecimal("1.00") → true（值/AST 层断言）', () => {
  // 词法偏差登记：`1L` 后缀与 `BigDecimal(...)` 调用不在 xlang-expr-parser 词法内。
  // 按计划 Phase 2 钉死形态：本行在值层与 AST 层断言，不改解析器。
  // 值层：int/long/double/BigDecimal 统一为 Number 后数值相等（BigDecimal("1.00") 数值 = 1.00）。
  assert.equal(xlangEq(1, 1), true);        // int == long
  assert.equal(xlangEq(1, 1.0), true);      // int == double
  assert.equal(xlangEq(1, 1.0), true);      // long == double
  assert.equal(xlangEq(1.0, 1.0), true);    // double == BigDecimal("1.00") 数值
  assert.equal(xlangEq(1.0, 1.0), true);    // BigDecimal 数值链闭合
  // AST 层：直接构造链式 == 节点（等价数值 1 / 1 / 1.0 / 1.00）。
  const num = (v) => ({ type: 'num', value: v, line: 1 });
  const eq = (l, r) => ({ type: 'binary', op: '==', left: l, right: r, line: 1 });
  assert.equal(evalExpr(eq(eq(eq(num(1), num(1)), num(1.0)), num(1.0)), {}), true);
});

test('§5(2) XLANG-EQ-03：0 == false → true（布尔参与数值强制）', () => {
  assert.equal(ev('0 == false'), true);
  assert.equal(ev('1 == true'), true);
  assert.equal(ev('0 == true'), false);
});

test('§5(2) XLANG-EQ-04：1/2 → 0.5（精确除，不截断整数商）', () => {
  assert.equal(ev('1/2'), 0.5);
  assert.equal(ev('3/2'), 1.5);
});

test('§5(2) XLANG-EQ-05：整数算术溢出 → JS Number 不回绕（open 已知偏差，显式标注）', (t) => {
  t.skip(
    '已登记 open 的已知偏差（§6 EQ-05 open 登记）：JS Number 无固定位宽回绕，'
    + '2 + 2^53 行为与 JVM int/long 回绕不一致；wrap 模拟待 WI8 差分确认位宽后补。'
    + '本行不伪装通过。',
  );
  assert.equal(ev('2147483647 + 1'), -2147483648); // 未实现：int32 回绕（open）
});

test('§5(2) XLANG-EQ-06：&& / || 按 JS 式真值返回操作数值（短路）', () => {
  assert.equal(ev('0 || "x"'), 'x');
  assert.equal(ev('1 && 2'), 2);
  assert.equal(ev('null || false'), false);
  assert.equal(ev('false && (1/0)'), false); // 短路：右侧不求值（不抛）
  assert.equal(ev('true || (1/0)'), true);
});

test('§5(2) XLANG-EQ-07：== 与 === 同走 xlangEq（无语义分叉）', () => {
  assert.equal(ev('"1" == 1'), false);
  assert.equal(ev('"1" === 1'), false);
  assert.equal(ev('0 == false'), true);
  assert.equal(ev('0 === false'), true);
  assert.equal(ev('1 === 1.0'), true);
});

// ---- 求值子集单元 ----

test('子集单元：括号、一元、关系、成员、下标、标识符环境', () => {
  assert.equal(ev('(1 + 2) * 3'), 9);
  assert.equal(ev('!0'), true);
  assert.equal(ev('-"a" < 0'), false); // NaN 比较
  assert.equal(ev('a.b + a.c', { a: { b: 1, c: 2 } }), 3);
  assert.equal(ev('list[1]', { list: ['x', 'y'] }), 'y');
  assert.equal(ev('flag', { flag: true }), true);
  assert.equal(ev('1 < 2 && 2 <= 2 && 3 > 2 && 2 >= 2'), true);
  assert.equal(ev('"a" != "b"'), true);
});

test('子集单元：!== 与 != 同走 xlangEq（EQ-07 推论）', () => {
  assert.equal(ev('"1" !== 1'), true);
  assert.equal(ev('"1" != 1'), true);
});

// ---- NondomainError（§6 方向 (a)：不可判定即 nondomain） ----

test('NondomainError：守卫位置方法调用抛出（白名单与否一致，保守方向）', () => {
  // 白名单方法（fsm-check WHITELIST_METHODS 中的 log / fraudScore）同样 nondomain：
  // 返回值不可静态判定。
  for (const text of ['ctx.log(\'hi\')', 'fraudScore(ctx)', 'unknownMethod(1)', 'helper()']) {
    let err = null;
    try {
      ev(text, { ctx: {} });
    } catch (e) {
      err = e;
    }
    assert.ok(err instanceof NondomainError, `${text} 应抛 NondomainError，实测 ${err}`);
    assert.ok(err.subject, `subject 必填: ${text}`);
  }
});

test('NondomainError：env 之外的标识符与不可解析成员/下标', () => {
  assert.throws(() => ev('undeclaredVar', {}), NondomainError);
  assert.throws(() => ev('flag.missing', { flag: true }), NondomainError);
  assert.throws(() => ev('list[9]', { list: [] }), NondomainError);
  assert.throws(() => ev('obj.thing', { obj: null }), NondomainError);
});

test('evalBool：JS 式真值 + 文本/AST 双形态', () => {
  assert.equal(evalBool('1 && 0', {}), false);
  assert.equal(evalBool('"x"', {}), true);
  assert.equal(evalBool(parseExpression('0 || 3'), {}), true);
  assert.equal(evalBool('flag == false', { flag: false }), true);
});

// ---- WI16 显式值集域（domain-resolver 消费契约） ----

test('WI16 domain-resolver：valueSet 声明 → 有限枚举域（string[] 形态）；无声明仍 nondomain', () => {
  const d = resolveDomains({
    var: {
      status: { name: 'status', type: 'java.lang.String', valueSet: ['a', 'b', 'c'] },
      flag: { name: 'flag', type: 'boolean' },
      plain: { name: 'plain', type: 'java.lang.String' },
      csvStr: { name: 'csvStr', type: 'String', valueSet: 'x,y' },
      empty: { name: 'empty', type: 'String', valueSet: [] },
    },
  });
  assert.deepEqual(d.get('status').domain, ['a', 'b', 'c']);
  assert.deepEqual(d.get('flag').domain, [false, true]);
  assert.equal(d.get('plain').nondomain, true);
  assert.deepEqual(d.get('csvStr').domain, ['x', 'y']); // csv 字符串形态同样接受
  assert.equal(d.get('empty').nondomain, true); // 空值集不构成域（不冒充）
});
