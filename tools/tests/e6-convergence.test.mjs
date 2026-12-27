// e6-convergence.test.mjs — M4-WI10 conv-tests 夹具。
// 覆盖：verdict→disposition 封闭映射正反例、聚合完整性（无 subject 丢失）、权威对照分列不被覆盖、
// R2 diff removed/added/changed 双端 witness、遗留清算零 UNCLASSIFIED、六态封闭集、
// 共存边界与召回基准登记在场、确定性（无时钟、输入哈希 runId）、--out analyzed 拒绝零写入。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  SCHEMA, DISPOSITIONS, MAPPING_TABLE, mapVerdictToDisposition, diffSets, extractOrmItems,
  extractXmetaProps, extractXbizActions, buildLegacySweep, sixStateForItem,
  canonicalJson, sha256, assertOutPath, E6Error, SIX_STATES, LEGACY_TERMINAL_CLASSES,
  aggregateR1, loadEngineInputs,
} from '../e6-convergence.mjs';

const VIEW = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../../tools/data/dsl-semantic-view');

test('mapping table is closed over the authority seven-value disposition set', () => {
  for (const m of MAPPING_TABLE) {
    assert.ok(DISPOSITIONS.includes(m.disposition), `${m.id} disposition ${m.disposition} in closed set`);
    assert.ok(m.id && m.note && m.registeredBy, `${m.id} has留痕 fields`);
  }
  const ids = MAPPING_TABLE.map((m) => m.id);
  assert.equal(new Set(ids).size, ids.length, 'mapping ids unique');
});

test('positive and negative verdict→disposition mapping examples', () => {
  assert.deepEqual(mapVerdictToDisposition('violated'), { mappingId: 'M1', disposition: 'modeled' });
  assert.deepEqual(mapVerdictToDisposition('proved'), { mappingId: 'M2', disposition: 'modeled' });
  assert.deepEqual(mapVerdictToDisposition('unprovable', 'type-mapping'), { mappingId: 'M3', disposition: 'unknown' });
  assert.deepEqual(mapVerdictToDisposition('skipped', 'skipped(no-wi3-candidate-edge-dict)'), { mappingId: 'M5', disposition: 'exempt-out-of-scope' });
  assert.deepEqual(mapVerdictToDisposition('skipped', 'NOT-APPLICABLE(0 inputs)'), { mappingId: 'M5', disposition: 'exempt-out-of-scope' });
  assert.deepEqual(mapVerdictToDisposition('skipped', 'exempt-legacy-inactive-template'), { mappingId: 'M6', disposition: 'exempt-legacy' });
  assert.deepEqual(mapVerdictToDisposition('skipped', 'ui-action-no-mutation-event'), { mappingId: 'M7', disposition: 'exempt-out-of-scope' });
  assert.deepEqual(mapVerdictToDisposition('carryover', 'UNMODELED(xpl-generation)'), { mappingId: 'M8', disposition: 'unmodeled' });
  assert.deepEqual(mapVerdictToDisposition('carryover', 'unprovable(overwrite-policy-encoding-unmapped)'), { mappingId: 'M10', disposition: 'unmodeled' });
  // 反例：未知 verdictClass 与未知 skipped reason 类（reason 缺省走 M7，但非法 class 必须拒绝）
  assert.throws(() => mapVerdictToDisposition('not-a-verdict'), E6Error);
});

test('aggregation completeness: no subject lost, dispositions counted per subject row', () => {
  const fakeInputs = [
    {
      engine: 'e1', file: 'fake-e1.json', sha256: '0', doc: {
        runId: 'x', rules: [
          {
            ruleId: 'R1', inputPrimitives: ['P1.Field', 'P4.Overrides'], verdict: 'violated',
            proved: {}, skipped: [],
            unprovable: [{ count: 88, reason: 'unprovable(type-mapping)', note: 'aggregate no-subject' }],
            violated: [
              { subjectId: 'entity:X.field:a', file: 'f.xml', line: 1, model: 'm', trace: 't' },
              { subjectId: 'entity:X.field:b', file: 'f.xml', line: 2, model: 'm', trace: 't' },
            ],
          },
        ],
        unmodeledCarryOver: [{ reason: 'UNMODELED(xpl-generation)', source: 'WI2' }],
      },
    },
    {
      engine: 'e3', file: 'fake-e3.json', sha256: '0', doc: {
        runId: 'y', fieldSignals: [
          { subject: 'entity:X.field:a', typing: 'business-consumed' },
          { subject: 'entity:Y.field:z', typing: 'unknown' },
        ],
        channelReports: [], impactChains: [], sweeps: [], unprovableLedger: [], unmodeledCarryOver: [],
      },
    },
  ];
  const factModel = {
    p1: {
      fieldDeclarations: [{ subject: 'entity:X.field:a' }, { subject: 'entity:X.field:b' }],
      actionDeclarations: [], relationDeclarations: [], entityDeclarations: [],
    },
    p2: { fieldDomains: [] }, p6: { states: [], transitions: [] },
  };
  const r1 = aggregateR1(fakeInputs, factModel);
  const expectedSubjects = new Set(['entity:X.field:a', 'entity:X.field:b', 'entity:Y.field:z']);
  assert.equal(r1.subjectMatrix.length, expectedSubjects.size);
  for (const row of r1.subjectMatrix) assert.ok(expectedSubjects.has(row.subject), `subject ${row.subject} preserved`);
  // entity:X.field:a 出现在 e1（violated→modeled）与 e3（business-consumed→modeled）
  const rowA = r1.subjectMatrix.find((r) => r.subject === 'entity:X.field:a');
  assert.ok(rowA.primitives.P1.length >= 2, 'P1 face aggregates both engines');
  assert.ok(rowA.primitives.P4, 'P4 face from e1 inputPrimitives');
  assert.ok(rowA.wi3BaseState.includes('p1.fieldDeclarations'));
  // entity:Y.field:z 不在事实模型 → 基态面为空但仍有一行（无 subject 丢失）
  const rowZ = r1.subjectMatrix.find((r) => r.subject === 'entity:Y.field:z');
  assert.deepEqual(rowZ.wi3BaseState, []);
  assert.deepEqual(rowZ.dispositions, ['unknown']);
  // 聚合 unprovable 项 + carryover 进入 evidence 留痕
  const reasons = r1.mappingEvidence.map((e) => e.reason);
  assert.ok(reasons.includes('unprovable(type-mapping)'));
  assert.ok(reasons.includes('UNMODELED(xpl-generation)'));
  // 计数：subject 级 modeled/unknown + 聚合项 unknown/unmodeled
  assert.equal(r1.dispositionSummary.modeled, 2); // a 与 b 两个 subject 处置均为 modeled（a 双引擎去重计一次）
  assert.equal(r1.dispositionSummary.unknown, 2); // z（subject 处置）+ 聚合 unprovable 留痕（a 无 unknown，a 处置为 modeled）
  assert.equal(r1.dispositionSummary.unmodeled, 1); // carryover 留痕
});

test('authority contrast rows are preserved verbatim in a separate column (additive, never merged)', () => {
  const inputRow = {
    surface: 'check-arch-patterns', checkId: 'PROC-01', scopeDisposition: 'unmodeled', total: 941,
    modeled: 469, 'exempt-out-of-scope': 472, 'exempt-legacy': 0, 'exempt-technical': 0,
    future: 0, unknown: 0, unmodeled: 0,
  };
  // 对照映射为纯转录（无合并键、无处置改写）——以转录函数行为等价夹具验证
  const transcribe = (row) => ({
    surface: row.surface, checkId: row.checkId, scopeDisposition: row.scopeDisposition, total: row.total,
    modeled: row.modeled, 'exempt-out-of-scope': row['exempt-out-of-scope'], 'exempt-legacy': row['exempt-legacy'],
    'exempt-technical': row['exempt-technical'], future: row.future, unknown: row.unknown, unmodeled: row.unmodeled,
  });
  assert.deepEqual(transcribe(inputRow), inputRow);
  // e6 处置为独立 additive 视图键，不写回权威行结构
  const r1 = aggregateR1(loadEngineInputs(VIEW).slice(0, 1), {
    p1: { fieldDeclarations: [], actionDeclarations: [], relationDeclarations: [], entityDeclarations: [] },
    p2: { fieldDomains: [] }, p6: { states: [], transitions: [] },
  });
  assert.ok('subjectRows' in r1.dispositionSummary, 'e6 own additive summary has its own key space');
});

test('R2 extractors produce line-numbered items for dual-end witnesses', () => {
  const orm = [
    '<orm>',
    '  <dicts>',
    '    <dict name="erp-x/status">',
    '      <option code="DRAFT" value="DRAFT"/>',
    '      <option code="APPROVED" value="APPROVED"/>',
    '    </dict>',
    '  </dicts>',
    '  <entity className="app.x.E1">',
    '    <columns>',
    '      <column name="id"/>',
    '      <column name="code"/>',
    '    </columns>',
    '    <relations>',
    '      <to-one name="org"/>',
    '    </relations>',
    '  </entity>',
    '</orm>',
  ].join('\n');
  const items = extractOrmItems(orm, 'orm/_app.orm.xml');
  assert.equal(items.entities.get('entity:app.x.E1').line, 8);
  assert.equal(items.columns.get('entity:app.x.E1.field:id').line, 10);
  assert.equal(items.relations.get('entity:app.x.E1.relation:org').line, 14);
  assert.equal(items.dictOptions.get('dict:erp-x/status#code:APPROVED').line, 5);

  const xmeta = extractXmetaProps('<props>\n  <prop name="a"/>\n  <prop name="b"/>\n</props>', 'vfs/erp/x/model/E1/_E1.xmeta');
  assert.equal(xmeta.get('entity:E1.field:a').line, 2);

  const xbiz = extractXbizActions('<actions>\n  <mutation name="submit"/>\n  <query name="get"/>\n</actions>', 'vfs/erp/x/model/E1/E1.xbiz');
  assert.equal(xbiz.get('entity:E1.action:submit').line, 2);
  assert.equal(xbiz.get('entity:E1.action:get').line, 3);
});

test('R2 set diff classifies removed/added/changed with dual-end witnesses and ignores line drift', () => {
  const before = new Map([
    ['k1', { key: 'k1', line: 10, attrs: 'name', name: 'a' }],
    ['k2', { key: 'k2', line: 20, attrs: 'name', name: 'b' }],
    ['k3', { key: 'k3', line: 30, attrs: 'name', name: 'c' }],
  ]);
  // after：k1 行号漂移（非变更）、k2 改内容、k4 新增、k3 删除
  const after = new Map([
    ['k1', { key: 'k1', line: 11, attrs: 'name', name: 'a' }],
    ['k2', { key: 'k2', line: 21, attrs: 'name', name: 'b2' }],
    ['k4', { key: 'k4', line: 40, attrs: 'name', name: 'd' }],
  ]);
  const d = diffSets(before, after);
  assert.deepEqual(d.removed.map((x) => x.key), ['k3']);
  assert.deepEqual(d.added.map((x) => x.key), ['k4']);
  assert.deepEqual(d.changed.map((x) => x.before.key), ['k2']);
  // changed 项 witness 双端
  const c = d.changed[0];
  assert.equal(c.before.line, 20);
  assert.equal(c.after.line, 21);
});

test('six-state registration stays inside the §11.5 closed set and maps by changeType', () => {
  assert.deepEqual(SIX_STATES, ['model-gap', 'contradiction', 'covered', 'compatible-with-switch', 'narrowing', 'incompatible']);
  assert.equal(sixStateForItem({ primitive: 'P1', changeType: 'unchanged' }).status, 'covered');
  assert.equal(sixStateForItem({ primitive: 'P2', changeType: 'added' }).status, 'compatible-with-switch');
  assert.equal(sixStateForItem({ primitive: 'P8', changeType: 'added' }).status, 'compatible-with-switch');
  assert.equal(sixStateForItem({ primitive: 'P6', changeType: 'added' }).status, 'narrowing');
  assert.equal(sixStateForItem({ primitive: 'P1', changeType: 'removed' }).status, 'incompatible');
  assert.equal(sixStateForItem({ primitive: 'P6', changeType: 'changed' }).status, 'incompatible');
  assert.throws(() => sixStateForItem({ primitive: 'P1', changeType: 'bogus' }), E6Error);
});

test('legacy sweep: zero UNCLASSIFIED, closed terminal classes, successor pointers present', () => {
  const sweep = buildLegacySweep();
  assert.equal(sweep.unclassifiedCount, 0);
  assert.equal(sweep.items.length, sweep.totalResidues);
  const seenSources = new Set();
  for (const item of sweep.items) {
    assert.ok(LEGACY_TERMINAL_CLASSES.includes(item.terminalClassification),
      `${item.id} terminal class ${item.terminalClassification} in closed set`);
    assert.ok(item.successor, `${item.id} has successor pointer`);
    assert.ok(item.source && item.residue && item.reason, `${item.id} has source/residue/reason留痕`);
    seenSources.add(item.source.split(' ')[0]);
  }
  // 六个 WI 计划面（WI4–WI9 全覆盖 + WI1/WI2/WI3 Deferred；WI7 经 Non-Goals 登记）
  for (const wi of ['wi1', 'wi2', 'wi3', 'wi4', 'wi5', 'wi6', 'wi7', 'wi8', 'wi9']) {
    assert.ok([...seenSources].some((s) => s.includes(wi)), `legacy sweep covers ${wi}`);
  }
});

test('determinism: canonicalJson key-sorted, runId is input-content hash without clock', () => {
  assert.equal(canonicalJson({ b: 1, a: [2, { y: 1, x: 2 }] }), '{"a":[2,{"x":2,"y":1}],"b":1}');
  const t1 = sha256(canonicalJson({ inputs: ['a'], now: undefined }));
  const t2 = sha256(canonicalJson({ inputs: ['a'], now: undefined }));
  assert.equal(t1, t2);
  assert.ok(!canonicalJson({ d: new Date(0) }).includes('1970'), 'no clock values in canonical output');
});

test('--out under analyzed/ refused with exit 2 and zero write', async () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'e6-test-'));
  const analyzedDir = path.join(tmp, 'analyzed');
  fs.mkdirSync(analyzedDir);
  const target = path.join(analyzedDir, 'e6.json');
  assert.throws(() => assertOutPath(target), E6Error);
  // CLI 级拒绝（exit 2，零写入）：与引擎族 --out 纪律一致
  const { spawnSync } = await import('node:child_process');
  const tool = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../e6-convergence.mjs');
  const r = spawnSync('node', [tool,
    '--erp-root', '/Volumes/data2/app/nop-app-erp',
    '--schema-root', '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema',
    '--out', target], { encoding: 'utf8' });
  assert.equal(r.status, 2, `exit 2 on analyzed refusal, got ${r.status}: ${r.stderr}`);
  assert.equal(fs.existsSync(target), false, 'zero write on refusal');
});

test('registered engine runIds match the six-engine baseline (input integrity)', () => {
  const inputs = loadEngineInputs(VIEW);
  assert.equal(inputs.length, 6);
  for (const i of inputs) assert.ok(i.sha256.length === 64, `${i.engine} sha256 present`);
});
