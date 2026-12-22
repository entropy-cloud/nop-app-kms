#!/usr/bin/env node
// fsm-invariants.test.mjs — meta.invariants 声明模型/检查单测（node --test）。
//
// 权威：docs/design/fsm-proof-toolchain.md §3/§6；state-machine.xdef meta 注释。
// 覆盖：normalizeModel 的 meta 搬运（root + byState，不改变既有字段）、合法根级/状态级/
// 嵌套声明、4 类封闭 finding（shape / unknown-field 含 expression 别名 / parse /
// unknown-ident）、空 assert、重复 id、确定性排序。
//
// 用法: node --test tools/tests/fsm-invariants.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModel, rootMeta, stateMeta } from '../fsm-lib/semantics.mjs';
import { checkInvariants, collectInvariants, INVARIANT_CODES } from '../fsm-lib/invariants.mjs';
import { parseExpression } from '../xlang-expr-parser.mjs';

const BUILTIN = ['ctx', 'this', 'entity', 'msg', 'err'];
const VAR_NAMES = { amount: { name: 'amount' }, flag: { name: 'flag' } };

function modelOf({ meta, states = {} } = {}) {
  const data = { stateValueType: 'string', initial: 'A', state: states };
  if (meta !== undefined) data.meta = meta;
  return normalizeModel(data);
}

function check(model, varNames = VAR_NAMES) {
  return checkInvariants(model, { parseExpression, builtinScope: BUILTIN, varNames });
}

function codesOf(result) {
  return result.findings.map((f) => `${f.code}@${f.scope}:${f.id ?? '-'}`);
}

test('normalizeModel carries root/state meta without changing existing normalized fields', () => {
  const meta = { invariants: [{ id: 'R', assert: 'amount > 0' }] };
  const stateMetaValue = { invariants: [{ id: 'A1', assert: 'flag == true' }] };
  const transition = { t1: { id: 't1', event: 'go', target: 'B' } };
  const withMeta = normalizeModel({
    stateValueType: 'string', initial: 'A', meta,
    state: { A: { meta: stateMetaValue, transition }, B: { final: true } },
  });
  const withoutMeta = normalizeModel({
    stateValueType: 'string', initial: 'A',
    state: { A: { transition }, B: { final: true } },
  });
  assert.deepEqual(withMeta.meta.root, meta);
  assert.deepEqual(withMeta.meta.byState.A, stateMetaValue);
  assert.equal(withMeta.meta.byState.B, undefined, 'byState only holds states with meta');
  assert.deepEqual(rootMeta(withMeta), meta);
  assert.equal(rootMeta(withoutMeta), null, 'absent root meta is null-safe');
  assert.equal(stateMeta(withoutMeta, 'A'), null, 'absent state meta is null-safe');
  assert.equal(stateMeta(withMeta, 'missing'), null, 'unknown state meta is null-safe');
  // existing normalized fields keep their values; only the carrier and state.raw are additive
  const projected = (m) => ({
    stateValueType: m.stateValueType,
    ignoreUnknownTransition: m.ignoreUnknownTransition,
    edges: m.edges,
    findings: m.findings,
    unsupported: m.unsupported,
    stats: m.stats,
    states: m.states.map((s) => [s.fullStateId, s.parentFullStateId, s.isComposite, s.isLeaf, s.final, s.initial, s.stateValue]),
  });
  assert.deepEqual(projected(withMeta), projected(withoutMeta), 'meta carrier is additive only');
});

test('legal root/state/nested declarations: zero findings, scopes use fullStateId', () => {
  const model = modelOf({
    meta: { invariants: [{ id: 'R1', assert: 'entity.id != null' }] },
    states: {
      A: {
        meta: { invariants: [{ id: 'A1', assert: 'amount > 0' }] },
        state: {
          A1: { meta: { invariants: [{ id: 'N1', description: 'nested', assert: 'ctx.flag == true' }] } },
        },
      },
      B: {},
    },
  });
  const res = check(model);
  assert.deepEqual(res.findings, []);
  assert.equal(res.declared, 3);
  assert.deepEqual(res.perScope, { root: 1, 'state:A': 1, 'state:A/A1': 1 });
  assert.deepEqual(collectInvariants(model).map((e) => `${e.scope}:${e.id}`), ['root:R1', 'state:A:A1', 'state:A/A1:N1']);
});

test('no meta is the normal case: declared 0, perScope root 0, zero findings', () => {
  const res = check(modelOf());
  assert.deepEqual(res, { declared: 0, perScope: { root: 0 }, findings: [] });
});

test('invariant-shape: meta non-object, invariants non-array, entry non-object, missing/duplicate id, bad assert/description', () => {
  assert.deepEqual(codesOf(check(modelOf({ meta: 'not-json' }))), ['invariant-shape@root:-']);
  assert.deepEqual(codesOf(check(modelOf({ meta: { invariants: {} } }))), ['invariant-shape@root:-']);
  assert.deepEqual(codesOf(check(modelOf({ meta: { invariants: [42] } }))), ['invariant-shape@root:-']);
  assert.deepEqual(codesOf(check(modelOf({ meta: { invariants: [{ assert: 'amount > 0' }] } }))), ['invariant-shape@root:-']);
  const dup = check(modelOf({ meta: { invariants: [{ id: 'X', assert: 'amount > 0' }, { id: 'X', assert: 'amount > 0' }] } }));
  assert.deepEqual(codesOf(dup), ['invariant-shape@root:X']);
  assert.match(dup.findings[0].message, /duplicate id/);
  assert.deepEqual(codesOf(check(modelOf({ meta: { invariants: [{ id: 'E', assert: '   ' }] } }))), ['invariant-shape@root:E']);
  assert.deepEqual(codesOf(check(modelOf({ meta: { invariants: [{ id: 'D', description: 7, assert: 'amount > 0' }] } }))), ['invariant-shape@root:D']);
});

test('same id in different scopes is legal; duplicate is per scope', () => {
  const model = modelOf({
    meta: { invariants: [{ id: 'SAME', assert: 'amount > 0' }] },
    states: { A: { meta: { invariants: [{ id: 'SAME', assert: 'flag == true' }] } } },
  });
  assert.deepEqual(check(model).findings, []);
});

test('invariant-unknown-field: unknown key and the expression alias', () => {
  const res = check(modelOf({ meta: { invariants: [{ id: 'U', expression: 'amount > 0' }] } }));
  const unknown = res.findings.filter((f) => f.code === 'invariant-unknown-field');
  assert.equal(unknown.length, 1);
  assert.match(unknown[0].message, /"expression"/);
  assert.ok(res.findings.some((f) => f.code === 'invariant-shape' && /assert/.test(f.message)), 'missing assert is still a shape finding');
});

test('invariant-parse: unparsable assert', () => {
  const res = check(modelOf({ meta: { invariants: [{ id: 'P', assert: 'amount >' }] } }));
  assert.deepEqual(res.findings.map((f) => f.code), ['invariant-parse']);
  assert.match(res.findings[0].message, /assert parse failed/);
});

test('invariant-unknown-ident: undeclared identifier, builtin and declared vars resolve, state ids are not identifiers', () => {
  const model = modelOf({
    meta: { invariants: [
      { id: 'OK1', assert: 'amount > 0' },
      { id: 'OK2', assert: 'ctx.flag && entity.id != null' },
      { id: 'BAD', assert: 'missingVar > 0' },
      { id: 'STATEID', assert: 'DRAFT == 1' },
    ] },
    states: { DRAFT: {} },
  });
  const res = check(model);
  const bad = res.findings.filter((f) => f.code === 'invariant-unknown-ident');
  assert.deepEqual(bad.map((f) => f.id), ['BAD', 'STATEID']);
  assert.match(bad.find((f) => f.id === 'BAD').message, /missingVar/);
  assert.match(bad.find((f) => f.id === 'STATEID').message, /DRAFT/);
  assert.ok(!res.findings.some((f) => f.id === 'OK1' || f.id === 'OK2'));
});

test('varNames accepts the array form too', () => {
  const res = check(modelOf({ meta: { invariants: [{ id: 'V', assert: 'amount > 0' }] } }), [{ name: 'amount' }]);
  assert.deepEqual(res.findings, []);
});

test('findings are deterministic across runs', () => {
  const model = modelOf({
    meta: { invariants: [{ id: 'B', assert: 'nope >' }, { id: 'A', expression: 'x' }, { id: 'A', assert: 'other > 0' }] },
    states: { S: { meta: { invariants: [42] } } },
  });
  const one = check(model);
  const two = check(model);
  assert.deepEqual(one, two);
  assert.equal(INVARIANT_CODES.length, 4, 'closed code set is exactly four');
  assert.ok(one.findings.every((f) => INVARIANT_CODES.includes(f.code)));
});
