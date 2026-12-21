#!/usr/bin/env node
// freedom-ledger.test.mjs — 自由度账本内核单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §7（fixed/free/watched 三条规则）、
// §4（报告信封字段面）。覆盖：声明校验、匹配文法、通道配对、三条规则、carrier、覆盖完备性、
// CLI 三退出码，以及 Phase 3 在真实 fsm-check 声明上的三条规则演示。
//
// 用法: node --test tools/tests/freedom-ledger.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  GROUPS,
  assertCovered,
  carrierSatisfied,
  classifyChange,
  defineLedger,
  enforceChange,
  formatViolations,
} from '../freedom-ledger.mjs';

const OWNER = 'docs/design/owner.md';
const CLI = fileURLToPath(new URL('../freedom-ledger.mjs', import.meta.url));
const FSM_LEDGER = fileURLToPath(new URL('../freedom-ledgers/fsm-check.json', import.meta.url));

const clone = (value) => JSON.parse(JSON.stringify(value));

function dimension(over = {}) {
  return { id: 'schema', group: 'fixed', match: '/schema', rationale: 'r', ...over };
}

function makeLedger(over = {}) {
  return defineLedger({
    tool: 'demo',
    artifact: 'demo-report',
    ownerDoc: OWNER,
    dimensions: [dimension()],
    ...over,
  });
}

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'freedom-ledger-test-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeJson(dir, name, value) {
  const file = path.join(dir, name);
  writeFileSync(file, `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8' });
}

// ---------------- 声明校验 ----------------

test('GROUPS 是封闭三组', () => {
  assert.deepEqual([...GROUPS], ['fixed', 'free', 'watched']);
});

test('defineLedger：缺省 pairKeys（checks 用 subject+id，其余用 id）且返回冻结对象', () => {
  const ledger = makeLedger();
  assert.deepEqual(ledger.pairKeys.checks, ['subject', 'id']);
  assert.deepEqual(ledger.pairKeys.facts, ['id']);
  assert.deepEqual(ledger.pairKeys.signals, ['id']);
  assert.deepEqual(ledger.pairKeys.judgments, ['id']);
  assert.equal(ledger.dimensions[0].subtree, false);
  assert.ok(Object.isFrozen(ledger));
  assert.ok(Object.isFrozen(ledger.pairKeys));
  assert.ok(Object.isFrozen(ledger.dimensions));
  assert.ok(Object.isFrozen(ledger.dimensions[0]));
  assert.ok(Object.isFrozen(ledger.pairKeys.checks));
});

test('defineLedger：pairKeys 显式覆盖只替换指定通道', () => {
  const ledger = makeLedger({ pairKeys: { facts: ['subject', 'kind'] } });
  assert.deepEqual(ledger.pairKeys.checks, ['subject', 'id']);
  assert.deepEqual(ledger.pairKeys.facts, ['subject', 'kind']);
});

test('defineLedger：拒绝未知 group / 重复 id / 重复 match', () => {
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ group: 'optional' })] }),
    /group "optional" 越界/,
  );
  assert.throws(
    () => makeLedger({ dimensions: [dimension(), dimension({ match: '/domain' })] }),
    /维度 id 重复/,
  );
  assert.throws(
    () => makeLedger({ dimensions: [dimension(), dimension({ id: 'other' })] }),
    /match 重复/,
  );
});

test('defineLedger：watched 必须带 carrier，carrier 只能出现在 watched 上', () => {
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ group: 'watched' })] }),
    /watched 维度必须声明 carrier/,
  );
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ carrier: 'facts:*' })] }),
    /carrier: 只允许出现在 watched 维度上/,
  );
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ group: 'watched', carrier: 'checks:*' })] }),
    /carrier 通道必须是 facts 或 signals/,
  );
  assert.doesNotThrow(
    () => makeLedger({ dimensions: [dimension({ group: 'watched', carrier: 'signals:risk-rank' })] }),
  );
});

test('defineLedger：存在 fixed 维度时 ownerDoc 必填', () => {
  assert.throws(
    () => defineLedger({ tool: 't', artifact: 'a', dimensions: [dimension()] }),
    /ownerDoc: 存在 fixed 维度时必填/,
  );
  assert.doesNotThrow(() => defineLedger({
    tool: 't',
    artifact: 'a',
    dimensions: [dimension({ group: 'free' })],
  }));
});

test('defineLedger：拒绝非法 match 文法', () => {
  for (const match of ['schema', '', '/a//b', '/**', '/a/**', '/a*b', '/a/~2', '/a/~']) {
    assert.throws(
      () => makeLedger({ dimensions: [dimension({ match })] }),
      /match/,
      `match ${JSON.stringify(match)} 应被拒绝`,
    );
  }
});

test('defineLedger：拒绝非法 pairKeys', () => {
  assert.throws(() => makeLedger({ pairKeys: { models: ['id'] } }), /封闭键越界 "models"/);
  assert.throws(() => makeLedger({ pairKeys: { checks: [] } }), /必须是非空数组/);
  assert.throws(() => makeLedger({ pairKeys: { checks: ['id', 'id'] } }), /字段重复/);
  assert.throws(() => makeLedger({ pairKeys: { checks: ['id', ''] } }), /非空字符串/);
  assert.throws(() => makeLedger({ pairKeys: { checks: 'id' } }), /必须是非空数组/);
});

test('defineLedger：拒绝非法 subtree 与未知维度键', () => {
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ subtree: 'yes' })] }),
    /subtree: 必须是布尔/,
  );
  assert.throws(
    () => makeLedger({ dimensions: [dimension({ coversLeaves: false })] }),
    /封闭键越界 "coversLeaves"/,
  );
});

// ---------------- 匹配文法 ----------------

test('匹配：subtree 前缀覆盖子孙，精确维度不覆盖', () => {
  const artifact = { a: { b: { c: 1 } } };
  assert.doesNotThrow(() => assertCovered(
    makeLedger({ dimensions: [dimension({ id: 'a', match: '/a', subtree: true })] }),
    artifact,
  ));
  assert.throws(
    () => assertCovered(makeLedger({ dimensions: [dimension({ id: 'a', match: '/a' })] }), artifact),
    /uncovered pointer: \/a\/b\/c/,
  );
});

test('匹配：* 恰好一段，不跨段', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'wild', match: '/a/*/c' })] });
  assert.doesNotThrow(() => assertCovered(ledger, { a: { b: { c: 1 } } }));
  assert.throws(
    () => assertCovered(ledger, { a: { b: { d: { c: 1 } } } }),
    /uncovered pointer: \/a\/b\/d\/c/,
  );
});

test('匹配：RFC 6901 转义 ~0/~1 比较前反转义', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'esc', match: '/a~1b/~0x' })] });
  assert.doesNotThrow(() => assertCovered(ledger, { 'a/b': { '~x': 1 } }));
});

test('匹配：最具体（段数最多）胜出，同段数歧义抛错', () => {
  const specific = makeLedger({
    dimensions: [
      dimension({ id: 'wide', match: '/a', subtree: true }),
      dimension({ id: 'narrow', match: '/a/b' }),
    ],
  });
  assert.doesNotThrow(() => assertCovered(specific, { a: { b: 1 } }));
  const ambiguous = makeLedger({
    dimensions: [
      dimension({ id: 'x', match: '/a/*/c' }),
      dimension({ id: 'y', match: '/a/b/*' }),
    ],
  });
  assert.throws(
    () => assertCovered(ambiguous, { a: { b: { c: 1 } } }),
    /ambiguous dimension: \/a\/b\/c matched by x, y/,
  );
});

test('assertCovered：空容器本身是叶子，需要被声明', () => {
  assert.doesNotThrow(() => assertCovered(makeLedger({ dimensions: [dimension({ id: 'a', match: '/a' })] }), { a: [] }));
  assert.throws(
    () => assertCovered(makeLedger({ dimensions: [dimension()] }), { schema: 'x', unknown: {} }),
    /uncovered pointer: \/unknown/,
  );
});

test('assertCovered：嵌套 value 子树由 subtree 维度覆盖，未声明键抛错，歧义抛错', () => {
  const ledger = makeLedger({
    dimensions: [
      dimension({ id: 'entry', match: '/facts/*', group: 'watched', carrier: 'facts:*' }),
      dimension({ id: 'value', match: '/facts/*/value', group: 'watched', carrier: 'facts:*', subtree: true }),
    ],
  });
  const artifact = {
    facts: [{ value: { a: { b: 1 } } }],
  };
  assert.doesNotThrow(() => assertCovered(ledger, artifact));
  assert.throws(
    () => assertCovered(ledger, { facts: [{ value: { a: 1 }, extra: 2 }] }),
    /uncovered pointer: \/facts\/0\/extra/,
  );
  const ambiguous = makeLedger({
    dimensions: [
      dimension({ id: 'entry', match: '/facts/*' }),
      dimension({ id: 'value', match: '/facts/*/value' }),
      dimension({ id: 'any', match: '/facts/*/*' }),
    ],
  });
  assert.throws(
    () => assertCovered(ambiguous, { facts: [{ value: 1 }] }),
    /ambiguous dimension: \/facts\/0\/value matched by value, any/,
  );
});

// ---------------- 变化归类与配对 ----------------

test('classifyChange：对象某侧缺失整棵子树只记一条', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'a', match: '/a', subtree: true })] });
  const added = classifyChange(ledger, {}, { a: { b: { c: 1 } } });
  assert.equal(added.changes.length, 1);
  assert.equal(added.changes[0].pointer, '/a');
  assert.equal(added.changes[0].kind, 'added');
  assert.equal(added.changes[0].dimension, 'a');
  assert.equal(added.changes[0].before, undefined);
  assert.deepEqual(added.changes[0].after, { b: { c: 1 } });
  const removed = classifyChange(ledger, { a: 1 }, {});
  assert.deepEqual(removed.changes.map((c) => [c.pointer, c.kind]), [['/a', 'removed']]);
});

test('classifyChange：同 pointer 类型不同记一条 changed，不再深入', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'a', match: '/a' })] });
  const { changes } = classifyChange(ledger, { a: 1 }, { a: { b: 2 } });
  assert.equal(changes.length, 1);
  assert.equal(changes[0].pointer, '/a');
  assert.equal(changes[0].kind, 'changed');
  assert.equal(changes[0].before, 1);
  assert.deepEqual(changes[0].after, { b: 2 });
});

test('classifyChange：重复 check id 按 (subject,id) 配对，不串位', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'msg', match: '/checks/*/message', group: 'free' })] });
  const before = {
    checks: [
      { subject: 'm1', id: 'P1', message: 'x' },
      { subject: 'm2', id: 'P1', message: 'x' },
    ],
  };
  const after = {
    checks: [
      { subject: 'm2', id: 'P1', message: 'y' },
      { subject: 'm1', id: 'P1', message: 'x' },
    ],
  };
  const { changes } = classifyChange(ledger, before, after);
  assert.equal(changes.length, 1);
  assert.equal(changes[0].pointer, '/checks/0/message');
  assert.equal(changes[0].before, 'x');
  assert.equal(changes[0].after, 'y');
  assert.ok(!changes.some((c) => c.pointer.endsWith('/subject')), '不得出现 subject 串位变化');
});

test('classifyChange：身份字段变化仍配到同一元素（pairKeys 生效）', () => {
  const ledger = makeLedger({
    pairKeys: { facts: ['subject', 'kind'] },
    dimensions: [dimension({ id: 'value', match: '/facts/*/value', group: 'watched', carrier: 'facts:*' })],
  });
  const before = { facts: [{ id: 'fact-a', subject: 'm', kind: 'k', value: 1 }] };
  const after = { facts: [{ id: 'fact-b', subject: 'm', kind: 'k', value: 2 }] };
  const { changes } = classifyChange(ledger, before, after);
  assert.deepEqual(
    changes.map((c) => [c.pointer, c.kind]),
    [['/facts/0/id', 'changed'], ['/facts/0/value', 'changed']],
  );
});

test('classifyChange：通道数组增删各记一条（下标按 after/removed 按 before）', () => {
  const ledger = makeLedger({ pairKeys: { facts: ['subject', 'kind'] } });
  const added = classifyChange(
    ledger,
    { facts: [{ id: 'a', subject: 'm', kind: 'k' }] },
    { facts: [{ id: 'a', subject: 'm', kind: 'k' }, { id: 'b', subject: 'm', kind: 'other' }] },
  );
  assert.deepEqual(added.changes.map((c) => [c.pointer, c.kind]), [['/facts/1', 'added']]);
  const removed = classifyChange(
    ledger,
    { facts: [{ id: 'a', subject: 'm', kind: 'k' }, { id: 'b', subject: 'm', kind: 'other' }] },
    { facts: [{ id: 'a', subject: 'm', kind: 'k' }] },
  );
  assert.deepEqual(removed.changes.map((c) => [c.pointer, c.kind, c.before.id]), [['/facts/1', 'removed', 'b']]);
});

test('classifyChange：无键字段元素回退下标配对并记 note', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'msg', match: '/checks/*/message', group: 'free' })] });
  const { changes, notes } = classifyChange(
    ledger,
    { checks: [{ subject: 'm', message: 'x' }] },
    { checks: [{ subject: 'm', message: 'y' }] },
  );
  assert.deepEqual(notes, ['index-pairing:checks']);
  assert.deepEqual(changes.map((c) => [c.pointer, c.kind]), [['/checks/0/message', 'changed']]);
});

test('classifyChange：非通道数组按下标配对', () => {
  const ledger = makeLedger({ dimensions: [dimension({ id: 'assumption', match: '/checks/*/assumptions', group: 'fixed', subtree: true })] });
  const { changes, notes } = classifyChange(
    ledger,
    { checks: [{ subject: 'm', id: 'P1', assumptions: ['a', 'b'] }] },
    { checks: [{ subject: 'm', id: 'P1', assumptions: ['a', 'c'] }] },
  );
  assert.deepEqual(notes, []);
  assert.deepEqual(changes.map((c) => [c.pointer, c.before, c.after]), [['/checks/0/assumptions/1', 'b', 'c']]);
});

test('classifyChange：未声明 pointer 进入 undeclared', () => {
  const ledger = makeLedger();
  const result = classifyChange(ledger, { schema: 'x' }, { schema: 'x', unknown: 1 });
  assert.deepEqual(result.undeclared, ['/unknown']);
  assert.equal(result.changes[0].dimension, undefined);
});

// ---------------- 三条规则 ----------------

function ruleLedger() {
  return makeLedger({
    dimensions: [
      dimension({ id: 'schema', match: '/schema' }),
      dimension({ id: 'message', match: '/checks/*/message', group: 'free' }),
      dimension({ id: 'verdict', match: '/checks/*/verdict' }),
      dimension({ id: 'fact-entry', match: '/facts/*', group: 'watched', carrier: 'facts:*' }),
      dimension({ id: 'fact-value', match: '/facts/*/value', group: 'watched', carrier: 'facts:*', subtree: true }),
    ],
  });
}

function ruleReport() {
  return {
    schema: 'demo',
    checks: [{ subject: 'm', id: 'P1', verdict: 'PASS', message: 'ok' }],
    facts: [{ id: 'fact-a', subject: 'm', kind: 'coverage', value: 1 }],
  };
}

test('enforceChange：fixed 变化缺 owner doc 违规，changedDocs 含 owner doc 合规', () => {
  const ledger = ruleLedger();
  const before = ruleReport();
  const after = clone(before);
  after.checks[0].verdict = 'FAIL';
  assert.deepEqual(
    enforceChange(ledger, { before, after }).violations,
    ['fixed-needs-owner-doc:/checks/0/verdict'],
  );
  assert.deepEqual(enforceChange(ledger, { before, after, changedDocs: [OWNER] }), { ok: true, violations: [] });
});

test('enforceChange：free 变化默认合规，退出码翻转时违规', () => {
  const ledger = ruleLedger();
  const before = ruleReport();
  const after = clone(before);
  after.checks[0].message = 'changed';
  assert.equal(enforceChange(ledger, { before, after }).ok, true);
  assert.deepEqual(
    enforceChange(ledger, { before, after, exitBefore: 0, exitAfter: 1 }).violations,
    ['free-flipped-gate:/checks/0/message (0→1)'],
  );
  // 只给一侧退出码时不判门禁翻转
  assert.equal(enforceChange(ledger, { before, after, exitBefore: 0 }).ok, true);
});

test('enforceChange：watched 变化必须有新/变信息承载', () => {
  const ledger = ruleLedger();
  const before = ruleReport();
  // 新增 fact（新 id）→ 合规
  const added = clone(before);
  added.facts.push({ id: 'fact-b', subject: 'm', kind: 'warnings', value: 0 });
  assert.equal(enforceChange(ledger, { before, after: added }).ok, true);
  // 同 id 内容变化 → 合规
  const changed = clone(before);
  changed.facts[0].value = 2;
  assert.equal(enforceChange(ledger, { before, after: changed }).ok, true);
  // 删除 fact 且该 subject 下无新/变 fact → 违规
  const removed = clone(before);
  removed.facts = [];
  assert.deepEqual(
    enforceChange(ledger, { before, after: removed }).violations,
    ['watched-not-visible:/facts/0 (carrier facts:*)'],
  );
  // 无关 subject 的静态 fact 不能满足 carrier
  const unrelated = {
    ...before,
    facts: [{ id: 'fact-a', subject: 'm', kind: 'coverage', value: 1 }, { id: 'fact-u', subject: 'other', kind: 'coverage', value: 9 }],
  };
  const removedWithUnrelated = clone(unrelated);
  removedWithUnrelated.facts = [unrelated.facts[1]];
  assert.deepEqual(
    enforceChange(ledger, { before: unrelated, after: removedWithUnrelated }).violations,
    ['watched-not-visible:/facts/0 (carrier facts:*)'],
  );
});

test('enforceChange：未声明变化违规', () => {
  const ledger = ruleLedger();
  const before = ruleReport();
  const after = { ...clone(before), unknown: true };
  assert.deepEqual(enforceChange(ledger, { before, after }).violations, ['undeclared:/unknown']);
});

test('enforceChange：违规稳定排序，空数组合规', () => {
  const ledger = ruleLedger();
  const before = ruleReport();
  const after = clone(before);
  after.checks[0].verdict = 'FAIL';
  after.facts = [];
  after.zzz = 1;
  const { violations } = enforceChange(ledger, { before, after });
  assert.deepEqual(violations, [...violations].sort());
  assert.deepEqual(violations, [
    'fixed-needs-owner-doc:/checks/0/verdict',
    'undeclared:/zzz',
    'watched-not-visible:/facts/0 (carrier facts:*)',
  ]);
});

test('carrierSatisfied：新 id / 同 id 内容变化满足，无关条目与纯删除不满足', () => {
  const before = { facts: [{ id: 'a', subject: 'm', kind: 'k', value: 1 }] };
  const change = { pointer: '/facts/0/value', kind: 'changed' };
  assert.equal(carrierSatisfied('facts:*', before, before, change), false);
  assert.equal(
    carrierSatisfied('facts:*', before, { facts: [{ id: 'a', subject: 'm', kind: 'k', value: 2 }] }, change),
    true,
  );
  assert.equal(
    carrierSatisfied('facts:*', before, { facts: [{ id: 'b', subject: 'm', kind: 'k', value: 1 }] }, change),
    true,
  );
  assert.equal(
    carrierSatisfied(
      'facts:*',
      before,
      { facts: [{ id: 'u', subject: 'other', kind: 'k', value: 9 }] },
      { pointer: '/facts/0', kind: 'removed' },
    ),
    false,
  );
  assert.equal(
    carrierSatisfied('facts:k', before, { facts: [{ id: 'b', subject: 'm', kind: 'other', value: 1 }] }, change),
    false,
  );
  assert.equal(carrierSatisfied('facts:*', before, { facts: [] }, { pointer: '/facts/0', kind: 'removed' }), false);
});

test('formatViolations：稳定排序并加前缀，空输入空串', () => {
  assert.equal(formatViolations([]), '');
  assert.equal(formatViolations(['b', 'a']), '- a\n- b');
  assert.throws(() => formatViolations([1]), /必须是字符串数组/);
});

// ---------------- CLI ----------------

test('CLI：0 合规 / 1 违规 / 2 用法或 IO 错误', (t) => {
  const dir = tempDir(t);
  const ledgerFile = writeJson(dir, 'ledger.json', {
    tool: 'demo',
    artifact: 'demo',
    ownerDoc: OWNER,
    dimensions: [dimension({ id: 'verdict', match: '/checks/*/verdict' })],
  });
  const beforeFile = writeJson(dir, 'before.json', { checks: [{ subject: 'm', id: 'P1', verdict: 'PASS' }] });
  const afterFile = writeJson(dir, 'after.json', { checks: [{ subject: 'm', id: 'P1', verdict: 'FAIL' }] });
  const okAfter = writeJson(dir, 'ok.json', { checks: [{ subject: 'm', id: 'P1', verdict: 'PASS' }] });

  const pass = runCli(['--ledger', ledgerFile, '--before', beforeFile, '--after', okAfter]);
  assert.equal(pass.status, 0, pass.stderr);
  assert.equal(pass.stdout, '');

  const fail = runCli(['--ledger', ledgerFile, '--before', beforeFile, '--after', afterFile]);
  assert.equal(fail.status, 1, fail.stderr);
  assert.equal(fail.stdout, '- fixed-needs-owner-doc:/checks/0/verdict\n');

  const fixedWithDoc = runCli([
    '--ledger', ledgerFile, '--before', beforeFile, '--after', afterFile, '--changed-docs', OWNER,
  ]);
  assert.equal(fixedWithDoc.status, 0, fixedWithDoc.stderr);

  const usage = runCli(['--ledger', ledgerFile]);
  assert.equal(usage.status, 2);
  assert.match(usage.stderr, /缺少 --before 或 --after/);

  const badJson = path.join(dir, 'bad.json');
  writeFileSync(badJson, '{', 'utf8');
  const parseError = runCli(['--ledger', ledgerFile, '--before', badJson, '--after', afterFile]);
  assert.equal(parseError.status, 2);
  assert.match(parseError.stderr, /JSON 解析失败/);

  const badLedger = writeJson(dir, 'bad-ledger.json', { tool: 'x' });
  const ledgerError = runCli(['--ledger', badLedger, '--before', beforeFile, '--after', afterFile]);
  assert.equal(ledgerError.status, 2);
  assert.match(ledgerError.stderr, /账本声明非法/);
});

test('CLI：--list 打印维度表', (t) => {
  const dir = tempDir(t);
  const ledgerFile = writeJson(dir, 'ledger.json', {
    tool: 'demo',
    artifact: 'demo',
    ownerDoc: OWNER,
    dimensions: [
      dimension({ id: 'schema', match: '/schema' }),
      dimension({ id: 'entry', match: '/facts/*', group: 'watched', carrier: 'facts:*' }),
    ],
  });
  const result = runCli(['--ledger', ledgerFile, '--list']);
  assert.equal(result.status, 0, result.stderr);
  assert.match(result.stdout, /^id\tgroup\tmatch\tmode\tcarrier$/m);
  assert.match(result.stdout, /^schema\tfixed\t\/schema\texact\t-$/m);
  assert.match(result.stdout, /^entry\twatched\t\/facts\/\*\texact\tfacts:\*$/m);
});

// ---------------- Phase 3：真实 fsm-check 声明上的演示 ----------------

function fsmLedger() {
  return defineLedger(JSON.parse(readFileSync(FSM_LEDGER, 'utf8')));
}

// 报告片段取自 owner doc §4.4 worked example 1（check P1 + coverage fact），
// 补齐 summary 以便演示 /summary 的 fixed 归属；synthetic before/after 只改被演示字段。
function fsmReport() {
  return {
    schema: 'knowledge-report-v1',
    domain: 'fsm-state-machine-proofs',
    checks: [{
      id: 'P1',
      subject: 'state-machines/ErpAstAsset.fsm.xml',
      verdict: 'PASS',
      message: 'terminal state is reachable',
      epistemic: 'proved',
      approx: 'exact',
      polarity: 'reach',
      scope: 'control',
      assumptions: ['graph model: every <state> element is reachable from the initial state'],
    }],
    facts: [{
      id: 'fact-d680fc192b912da8',
      kind: 'coverage',
      subject: 'state-machines/ErpAstAsset.fsm.xml',
      epistemic: 'measured',
      value: 6,
      provenance: 'fsm-check P1 census',
      derivedFrom: ['P1'],
      state: 'present',
      unit: 'states',
    }],
    signals: [],
    judgments: [],
    summary: {
      checks: { applicable: 1, pass: 1, fail: 0, notApplicable: 0, vacuous: 0 },
      facts: 1,
      signals: 0,
      judgments: 0,
    },
  };
}

test('Phase 3 free：只改 message 合规；同一改动翻转退出码违规', () => {
  const ledger = fsmLedger();
  const before = fsmReport();
  const after = clone(before);
  after.checks[0].message = 'free text changed';
  assert.equal(enforceChange(ledger, { before, after }).ok, true);
  assert.deepEqual(
    enforceChange(ledger, { before, after, exitBefore: 0, exitAfter: 1 }).violations,
    ['free-flipped-gate:/checks/0/message (0→1)'],
  );
});

test('Phase 3 watched：新增 fact 合规；删除 fact 且无新/变 fact 违规', () => {
  const ledger = fsmLedger();
  const before = fsmReport();
  const added = clone(before);
  added.facts.push({
    id: 'fact-0000000000000001',
    kind: 'warnings',
    subject: 'state-machines/ErpAstAsset.fsm.xml',
    epistemic: 'measured',
    value: { count: 0, messages: [] },
    provenance: 'fsm-check',
    derivedFrom: [],
    state: 'present',
    scope: 'control',
  });
  // summary 保持不变以单独演示 watched 规则；/summary 的 fixed 归属由下一用例演示。
  assert.equal(enforceChange(ledger, { before, after: added }).ok, true);

  const removed = clone(before);
  removed.facts = [];
  assert.deepEqual(
    enforceChange(ledger, { before, after: removed }).violations,
    ['watched-not-visible:/facts/0 (carrier facts:*)'],
  );
});

test('Phase 3 fixed：改 verdict 需 owner doc；改 /summary 派生值同样违规', () => {
  const ledger = fsmLedger();
  const before = fsmReport();
  const after = clone(before);
  after.checks[0].verdict = 'FAIL';
  assert.deepEqual(
    enforceChange(ledger, { before, after }).violations,
    ['fixed-needs-owner-doc:/checks/0/verdict'],
  );
  assert.equal(
    enforceChange(ledger, { before, after, changedDocs: [ledger.ownerDoc] }).ok,
    true,
  );
  const summaryChanged = clone(before);
  summaryChanged.summary.checks.fail = 1;
  assert.deepEqual(
    enforceChange(ledger, { before, after: summaryChanged }).violations,
    ['fixed-needs-owner-doc:/summary/checks/fail'],
  );
});

test('Phase 3 undeclared：新增未知顶层键违规', () => {
  const ledger = fsmLedger();
  const before = fsmReport();
  const after = { ...clone(before), unknownChannel: [] };
  assert.deepEqual(enforceChange(ledger, { before, after }).violations, ['undeclared:/unknownChannel']);
});

test('Phase 3 coverage：真实 fsm-check 声明覆盖报告片段', () => {
  const ledger = fsmLedger();
  assert.doesNotThrow(() => assertCovered(ledger, fsmReport()));
});
