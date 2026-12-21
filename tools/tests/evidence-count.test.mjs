// evidence-count.test.mjs — distinct-id 计数守卫（G1-WI1）。
//
// 回归用例来自两次真实错误结论：
//   - `sales` 曾是「524 边汇聚中心」→ 实际是 entityToModule last-writer-wins 造成的归属伪影；
//   - 「42 个实体有 status 列而无 xmeta 属性」→ 实际是 fieldNames 条目重复计数，distinct 后差集为 0。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import {
  countDistinctRefs,
  countIndex,
  moduleSetFor,
  multiModuleEntities,
  normalizeEntityRef,
} from '../evidence-count.mjs';

test('normalizeEntityRef: module:FQ -> FQ，FQ 原样', () => {
  assert.equal(normalizeEntityRef('aps:app.erp.aps.dao.entity.ErpApsSchedule'), 'app.erp.aps.dao.entity.ErpApsSchedule');
  assert.equal(normalizeEntityRef('app.erp.md.dao.entity.ErpMdPartner'), 'app.erp.md.dao.entity.ErpMdPartner');
  assert.throws(() => normalizeEntityRef(''), /非空字符串/);
});

test('countDistinctRefs: 同一实体重复声明只计一次，重复项可枚举', () => {
  const r = countDistinctRefs([
    'sales:app.erp.md.dao.entity.ErpMdPartner',
    'inventory:app.erp.md.dao.entity.ErpMdPartner',
    'finance:app.erp.md.dao.entity.ErpMdPartner',
    'sales:app.erp.sal.dao.entity.ErpSalOrder',
  ]);
  assert.equal(r.entries, 4);
  assert.equal(r.distinct, 2);
  assert.deepEqual(r.duplicates, [
    { entity: 'app.erp.md.dao.entity.ErpMdPartner', declarations: 3 },
  ]);
});

test('countIndex: 逐键统计且键有序', () => {
  const r = countIndex({ b: ['m:X'], a: ['m:X', 'n:X'] });
  assert.deepEqual(Object.keys(r), ['a', 'b']);
  assert.equal(r.a.distinct, 1);
  assert.equal(r.a.entries, 2);
});

test('moduleSetFor: 优先 entityModules，缺失时退回 entityToModule 并标注', () => {
  const entityModules = { 'x.E': ['b', 'a'] };
  const entityToModule = { 'x.E': 'b' };
  assert.deepEqual(moduleSetFor('x.E', { entityModules, entityToModule }), { modules: ['a', 'b'], source: 'entityModules' });
  assert.deepEqual(moduleSetFor('x.E', { entityToModule }), { modules: ['b'], source: 'entityToModule' });
  assert.deepEqual(moduleSetFor('y.E', { entityModules, entityToModule }), { modules: [], source: 'entityToModule' });
});

test('multiModuleEntities: 升序且只含多模块实体', () => {
  const r = multiModuleEntities({ 'x.A': ['m2', 'm1'], 'x.B': ['m1'] });
  assert.deepEqual(r, [{ entity: 'x.A', modules: ['m1', 'm2'] }]);
});

test('真实 erp-orm 回归：fieldNames 条目重复，distinct 才是实体数', () => {
  const idx = JSON.parse(readFileSync(new URL('../../analyzed/erp-orm/indexes.json', import.meta.url), 'utf8'));
  const status = countIndex(idx.fieldNames).status;
  assert.ok(status, 'fieldNames.status 存在');
  assert.ok(status.entries > status.distinct, `status 条目 ${status.entries} 应大于 distinct ${status.distinct}（旧口径错误来源）`);
  assert.ok(status.duplicates.length > 0, '必须能枚举重复声明');
  const multi = multiModuleEntities(idx.entityModules);
  assert.ok(multi.length > 0, 'entityModules 必须暴露多模块实体');
  assert.ok(multi.some((m) => m.entity.endsWith('.ErpMdPartner')), 'ErpMdPartner 是多模块实体');
});
