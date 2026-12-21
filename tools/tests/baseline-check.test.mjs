// baseline-check.test.mjs — 基线变更纪律（G4-WI11）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import { checkBaseline } from '../baseline-check.mjs';

const base = () => ({ comment: 'why', expectedPairs: [{ model: 'A.fsm.xml', checkId: 'P1 可达性' }, { model: 'B.fsm.xml', checkId: 'P3 终态封闭' }] });

test('无变化 → ok', () => {
  const r = checkBaseline({ before: base(), after: base() });
  assert.equal(r.ok, true);
  assert.deepEqual(r.added, []);
  assert.deepEqual(r.removed, []);
});

test('有变化且理由已更新 → ok，并给出 added/removed', () => {
  const after = { comment: 'why changed', expectedPairs: [{ model: 'A.fsm.xml', checkId: 'P1 可达性' }, { model: 'C.fsm.xml', checkId: 'P2 无死锁' }] };
  const r = checkBaseline({ before: base(), after });
  assert.equal(r.ok, true);
  assert.equal(r.added.length, 1);
  assert.equal(r.removed.length, 1);
  assert.ok(r.added[0].includes('C.fsm.xml'));
  assert.ok(r.removed[0].includes('B.fsm.xml'));
});

test('有变化但理由未变 / 为空 → 失败', () => {
  const changed = { ...base(), expectedPairs: [...base().expectedPairs, { model: 'C.fsm.xml', checkId: 'P4 无困局（可终结）' }] };
  assert.equal(checkBaseline({ before: base(), after: changed }).ok, false);
  assert.equal(checkBaseline({ before: base(), after: { ...changed, comment: '' } }).ok, false);
});

test('归一化：数组顺序与对象键序不影响比较', () => {
  const reordered = { comment: 'why', expectedPairs: [{ checkId: 'P3 终态封闭', model: 'B.fsm.xml' }, { checkId: 'P1 可达性', model: 'A.fsm.xml' }] };
  assert.equal(checkBaseline({ before: base(), after: reordered }).ok, true);
});

test('非法 after → 抛错', () => {
  assert.throws(() => checkBaseline({ after: null }), /after/);
  assert.throws(() => checkBaseline({ after: { comment: 'x' } }), /expectedPairs/);
});

test('真实回放：union 重基线 64 → 63 可复算为 added 2 / removed 3', () => {
  const before = JSON.parse(execSync('git show c88fe57^:tools/tests/fixtures/failset-baseline.json', { encoding: 'utf8' }));
  const after = JSON.parse(readFileSync(new URL('../tests/fixtures/failset-baseline.json', import.meta.url), 'utf8'));
  const r = checkBaseline({ before, after });
  assert.equal(r.ok, true);
  assert.equal(r.added.length, 2);
  assert.equal(r.removed.length, 3);
  assert.ok(r.added.every((a) => a.includes('P3 终态封闭')));
  assert.ok(r.removed.every((a) => a.includes('P1 可达性')));
});
