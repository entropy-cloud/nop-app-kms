// WI8 语义表钉死测试（设计权威 docs/design/fsm-proof-toolchain.md §5(2)）。
// 本测试只把 §5(2) 差分语义表数据化为 fixture 并做机械 guard，不实现求值器。
// 求值器（WI9）必须逐行通过此表：每行 fixture 的 id 与语义表达式/预期值绑定后，
// 任何对 §5(2) 表语义的私改都会在此测试与设计文档之间产生可见分叉。
import { readFileSync } from 'node:fs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fileURLToPath } from 'node:url';
import path from 'node:path';

const DOC = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '../../docs/design/fsm-proof-toolchain.md',
);

// §5(2) 七行语义的稳定行 id 常量（与设计权威表格行一一对应）。
export const XLANG_EQ_01 = 'XLANG-EQ-01'; // "1" == 1 → false
export const XLANG_EQ_02 = 'XLANG-EQ-02'; // 1 == 1L == 1.0 == BigDecimal("1.00") → true
export const XLANG_EQ_03 = 'XLANG-EQ-03'; // 0 == false → true
export const XLANG_EQ_04 = 'XLANG-EQ-04'; // 1/2 → 0.5
export const XLANG_EQ_05 = 'XLANG-EQ-05'; // 整数算术溢出 → 回绕
export const XLANG_EQ_06 = 'XLANG-EQ-06'; // && / || → 按 JS 式真值返回操作数值
export const XLANG_EQ_07 = 'XLANG-EQ-07'; // == 与 === → 同走 xlangEq

// 语义表数据化：每行 { id, expression, expected }。
// expression / expected 是 §5(2) 表行的原文语义（断言级绑定，不做求值）。
export const XLANG_SEMANTICS_TABLE = [
  {
    id: XLANG_EQ_01,
    expression: '"1" == 1',
    expected: 'false',
    note: '字符串与数字相等为 false（xlangEq 不做跨型数值强制）',
  },
  {
    id: XLANG_EQ_02,
    expression: '1 == 1L == 1.0 == BigDecimal("1.00")',
    expected: 'true',
    note: 'int/long/double/BigDecimal 数值等价走 xlangEq',
  },
  {
    id: XLANG_EQ_03,
    expression: '0 == false',
    expected: 'true',
    note: '数值 0 与布尔 false 相等为 true',
  },
  {
    id: XLANG_EQ_04,
    expression: '1/2',
    expected: '0.5',
    note: '除法为精确小数除（不截断为整数商）',
  },
  {
    id: XLANG_EQ_05,
    expression: '整数算术溢出',
    expected: '回绕（wrap-around）',
    note: '溢出不升级为宽类型/异常，按固定位宽回绕',
  },
  {
    id: XLANG_EQ_06,
    expression: '&& / ||',
    expected: '按 JS 式真值返回操作数值',
    note: '短路求值返回决定真值的那个操作数的值，不强制布尔化',
  },
  {
    id: XLANG_EQ_07,
    expression: '== 与 ===',
    expected: '同走 xlangEq',
    note: '两个相等运算符无语义分叉',
  },
];

test('§5(2) 语义表 fixture：行数与行 id 封闭集', () => {
  assert.equal(XLANG_SEMANTICS_TABLE.length, 7);
  const ids = XLANG_SEMANTICS_TABLE.map((row) => row.id);
  assert.deepEqual(ids, [
    XLANG_EQ_01,
    XLANG_EQ_02,
    XLANG_EQ_03,
    XLANG_EQ_04,
    XLANG_EQ_05,
    XLANG_EQ_06,
    XLANG_EQ_07,
  ]);
});

test('§5(2) 语义表 fixture：每行 id 与语义表达式/预期值绑定非空', () => {
  for (const row of XLANG_SEMANTICS_TABLE) {
    assert.ok(row.id, `row ${row.id}: id 必填`);
    assert.ok(row.expression, `row ${row.id}: expression 必填（语义表达式与预期值绑定）`);
    assert.ok(row.expected, `row ${row.id}: expected 必填（语义表达式与预期值绑定）`);
    assert.ok(row.note, `row ${row.id}: note 必填（语义说明）`);
  }
});

test('设计权威逐 id 存在性：每个行 id 在 §5 文本中恰好出现一次（grep 式，不解析表结构）', () => {
  const text = readFileSync(DOC, 'utf8');
  for (const row of XLANG_SEMANTICS_TABLE) {
    const count = text.split(row.id).length - 1;
    assert.equal(count, 1, `${row.id} 应在设计权威中恰好出现一次，实测 ${count} 次`);
  }
});

test('设计权威逐行绑定：fixture 的语义表达式与预期值在文档对应行内共存', () => {
  const text = readFileSync(DOC, 'utf8');
  const lines = text.split(/\r?\n/);
  for (const row of XLANG_SEMANTICS_TABLE) {
    const line = lines.find((l) => l.includes(row.id));
    assert.ok(line, `row ${row.id}: 设计文档中应有承载行`);
    // 去掉括注与引号/转义后，承载行应包含预期语义的核心文本。
    const expectInLine = row.expected
      .replace(/（[^）]*）/g, '')
      .replace(/["\\()]/g, '')
      .trim();
    const lineNorm = line.replace(/[`]/g, '');
    assert.ok(
      lineNorm.includes(expectInLine),
      `row ${row.id}: 承载行应包含预期语义 "${expectInLine}"，实测行：${line.trim()}`,
    );
  }
});
