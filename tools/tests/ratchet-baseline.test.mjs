#!/usr/bin/env node
// ratchet-baseline.test.mjs — WI18 棘轮 baseline 对账 lib fixture 双向覆盖（node --test）。
//
// 权威：tools/lib/ratchet-baseline.mjs（模式 b 移植）+ 计划 2026-12-29-2130-wi18-ci-gate-plan.md Phase 1。
// 覆盖：新键红 / 超计数红 / 计数下降绿 / 行号漂移不误伤（同键文本移动位置仍绿）/ 快照格式与用法错误 / 五形态 id 键提取。
// 豁免注释移出对账：五 checker 无行内放行注释机制（计划 Deferred 节裁定），豁免只经快照收缩承载——本测试以
//   「快照收缩后同集合绿」条目承载该语义，不设放行注释通路测试。

import test from 'node:test';
import assert from 'node:assert/strict';

import {
  failEntry,
  entryKey,
  reportKeyCounts,
  buildBaselineSnapshot,
  reconcileKeys,
  readBaselineSnapshot,
  applyBaselineMode,
} from '../lib/ratchet-baseline.mjs';

function mkReport(fails) {
  return {
    models: fails.map(([model, checks]) => ({ model, checks })),
  };
}

function mkFail(id, reason) {
  return { id, verdict: 'FAIL', reason, message: 'exact; 封闭世界假设: x', approx: 'exact', polarity: 'safety' };
}

test('failEntry 五形态 id/reason 键提取（java-style / biz-structure / orm / test-e2e / repo-process）', () => {
  // java-style：路径:行 在 reason，id 余段为子规则 tag
  const e1 = failEntry(mkFail('STYLE-CTRL-SVC-NAMING no-controller-service-naming',
    'module-aps/erp-aps-dao/src/main/java/app/erp/aps/biz/IErpApsAtpCtpService.java:20 no-controller-service-naming — public interface X {'));
  assert.deepEqual(e1, { rule: 'STYLE-CTRL-SVC-NAMING', file: 'module-aps/erp-aps-dao/src/main/java/app/erp/aps/biz/IErpApsAtpCtpService.java', text: 'no-controller-service-naming — public interface X {' });
  // biz-structure：路径:行 在 id，reason 为描述
  const e2 = failEntry(mkFail('STRUCT-04 module-b2b/.../ErpB2bEdiDocBizModel.java:232', 'saveEntity 缺 action+context 参数'));
  assert.equal(e2.file, 'module-b2b/.../ErpB2bEdiDocBizModel.java');
  assert.equal(e2.text, 'saveEntity 缺 action+context 参数');
  assert.equal(e2.rule, 'STRUCT-04');
  // orm：路径后选择器段保留（行号不存在）
  const e3 = failEntry(mkFail('ORM-02 module-aps/model/app-erp-aps.orm.xml:<app.erp.aps.dao.entity.ErpApsOperationOrder> <unique-key UK_APS_OPERATION_ORDER_CODE_ORG>', 'unique-key 缺显式 constraint 属性'));
  assert.equal(e3.file, 'module-aps/model/app-erp-aps.orm.xml');
  assert.ok(e3.text.includes('<unique-key UK_APS_OPERATION_ORDER_CODE_ORG>'));
  // test-e2e：id 即纯路径
  const e4 = failEntry(mkFail('E2E-GRAPHQL-ASSERT tests/e2e/diag-all-errors.spec.ts', 'spec 内出现 graphql URL'));
  assert.equal(e4.file, 'tests/e2e/diag-all-errors.spec.ts');
  // repo-process GEN-01：id 即路径，reason 无行号
  const e5 = failEntry(mkFail('GEN-01 module-aps/deploy/sql/mysql/_create_erp-aps.sql', '生成文件出现在进行中的变更面'));
  assert.equal(e5.file, 'module-aps/deploy/sql/mysql/_create_erp-aps.sql');
  assert.equal(e5.text, '生成文件出现在进行中的变更面');
  // 聚合型（无可解析路径）：文本不参与键
  const e6 = failEntry(mkFail('LOG-01 当日日志存在', 'docs/ 有 7 个进行中变更，但当日日志不存在'));
  assert.deepEqual(e6, { rule: 'LOG-01', file: '(no-file)', text: '' });
});

test('行号漂移不误伤：同键文本移动位置仍绿', () => {
  const before = mkReport([[ 'm', [mkFail('STRUCT-04 a/Biz.java:100', '缺参数')]]]);
  const after = mkReport([[ 'm', [mkFail('STRUCT-04 a/Biz.java:358', '缺参数')]]]);
  const snap = buildBaselineSnapshot('t', before);
  const r = reconcileKeys(snap.keys, reportKeyCounts(after));
  assert.ok(r.ok, `行号漂移应绿，实得 ${JSON.stringify(r)}`);
  assert.equal(Object.keys(snap.keys)[0], 'a/Biz.java|STRUCT-04|缺参数');
});

test('baseline 外新键红；超计数红；计数下降绿', () => {
  const base = mkReport([['m', [
    mkFail('RULE-01 a/A.java:1', 'hit-a'),
    mkFail('RULE-01 a/B.java:2', 'hit-b'),
    mkFail('RULE-01 a/B.java:3', 'hit-b'), // 同键 ×2
  ]]]);
  const snap = buildBaselineSnapshot('t', base);
  assert.equal(snap.keys['a/B.java|RULE-01|hit-b'], 2);

  // 新键红
  const r1 = reconcileKeys(snap.keys, reportKeyCounts(mkReport([['m', [
    mkFail('RULE-01 a/A.java:1', 'hit-a'),
    mkFail('RULE-02 c/C.java:1', 'hit-c'),
  ]]])));
  assert.equal(r1.ok, false);
  assert.deepEqual(r1.added.map((x) => x.key), ['c/C.java|RULE-02|hit-c']);
  assert.deepEqual(r1.over, []);

  // 超计数红
  const r2 = reconcileKeys(snap.keys, reportKeyCounts(mkReport([['m', [
    mkFail('RULE-01 a/B.java:2', 'hit-b'),
    mkFail('RULE-01 a/B.java:9', 'hit-b'),
    mkFail('RULE-01 a/B.java:10', 'hit-b'),
  ]]])));
  assert.equal(r2.ok, false);
  assert.equal(r2.over.length, 1);
  assert.deepEqual(r2.over[0], { key: 'a/B.java|RULE-01|hit-b', count: 3, baseline: 2 });

  // 计数下降绿（渐进修复期无需逐笔收缩）
  const r3 = reconcileKeys(snap.keys, reportKeyCounts(mkReport([['m', [mkFail('RULE-01 a/B.java:2', 'hit-b')]]])));
  assert.equal(r3.ok, true);
  assert.equal(r3.shrunk.length, 2); // hit-b ×2→1 + hit-a ×1→0（整体消失亦属收缩候选，不静默）

  // 集合相等绿
  assert.equal(reconcileKeys(snap.keys, reportKeyCounts(base)).ok, true);

  // 空面 ⊆ 任意 baseline 平凡绿
  assert.equal(reconcileKeys(snap.keys, {}).ok, true);
});

test('豁免经快照收缩承载：收缩后的 baseline 只放行登记键，未登记键仍红', () => {
  const withExempt = mkReport([['m', [
    mkFail('RULE-01 a/A.java:1', 'hit-a'),
    mkFail('RULE-01 a/E.java:1', 'exempt-adjudicated'),
  ]]]);
  const snap = buildBaselineSnapshot('t', withExempt);
  // 收缩：豁免键移出快照（随裁定登记落地）
  const shrunk = { 'a/A.java|RULE-01|hit-a': 1 };
  // 豁免面已消失 → 绿
  assert.equal(reconcileKeys(shrunk, reportKeyCounts(mkReport([['m', [mkFail('RULE-01 a/A.java:5', 'hit-a')]]]))).ok, true);
  // 豁免未裁定却复发（无收缩依据面）→ 红
  const r = reconcileKeys(shrunk, reportKeyCounts(withExempt));
  assert.equal(r.ok, false);
  assert.equal(r.added[0].key, 'a/E.java|RULE-01|exempt-adjudicated');
});

test('快照读写：格式校验拒绝非法/缺文件快照', () => {
  const snap = buildBaselineSnapshot('my-tool', mkReport([['m', [mkFail('R a.java:1', 'x')]]]));
  assert.equal(snap.schema, 'ratchet-baseline-v1');
  assert.equal(snap.tool, 'my-tool');
  assert.ok(snap.generatedAt);
  assert.deepEqual(snap.keys, { 'a.java|R|x': 1 });
  assert.throws(() => readBaselineSnapshot('/nonexistent/ratchet.json'), /baseline 快照不存在/);
});

test('applyBaselineMode：emit 写档 exit 0；对账绿 0 / 新键红 1 / 缺快照 2；zeroFace 平凡绿', () => {
  const report = mkReport([['m', [mkFail('R a.java:1', 'x')]]]);
  const out = applyBaselineMode({ tool: 't', report, emitBaseline: true });
  assert.equal(out, 0);
  const baselinePath = new URL('./ratchet-baseline.test-snapshot.json', import.meta.url);
  const code = applyBaselineMode({ tool: 't', report, emitBaseline: baselinePath.pathname });
  assert.equal(code, 0);
  const snap = readBaselineSnapshot(baselinePath.pathname);
  assert.equal(snap.tool, 't');
  assert.equal(applyBaselineMode({ tool: 't', report, baselinePath: baselinePath.pathname }), 0);
  const bigger = mkReport([['m', [mkFail('R a.java:1', 'x'), mkFail('R b.java:1', 'y')]]]);
  assert.equal(applyBaselineMode({ tool: 't', report: bigger, baselinePath: baselinePath.pathname }), 1);
  assert.equal(applyBaselineMode({ tool: 't', report: bigger, baselinePath: '/nonexistent/ratchet.json' }), 2);
  assert.equal(applyBaselineMode({ tool: 't', report: { models: [] }, baselinePath: baselinePath.pathname, zeroFace: true }), 0);
});
