// tools/tests/ingest-annotations.test.mjs — M-K5 loader 单元测试：
// schema 校验、索引生成、直方图计数、确定性输出（两次生成逐字节一致除 ingestedAt）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  ingestAnnotations, validateRecord, sortedStringify, renderPackage,
  makeFixtureRoot, fixtureRecords, loadEntityIds,
} from '../ingest-annotations.mjs';

const GOOD = {
  id: 'ANN-T-001', kind: 'risk',
  anchors: { entity: 't.dao.entity.TOrder' },
  content: 'c', source: { file: 'docs/design/note.md' },
  provenance: { aiModel: 'm', session: 's', date: '2026-12-20' },
  review: { status: 'approved', reviewer: 'r', date: '2026-12-20' },
};

void test('validateRecord: good record has no errors; bad records report each class', () => {
  assert.deepEqual(validateRecord(GOOD, 'f.yaml'), []);
  const bad = validateRecord({ ...GOOD, id: 'X-1', kind: 'nope', anchors: {}, content: '',
    provenance: { aiModel: 'm' }, review: { status: 'maybe' } }, 'f.yaml');
  const joined = bad.join('\n');
  for (const frag of ['bad id format', 'bad kind', 'zero anchors', 'missing content', 'missing provenance.session', 'bad review.status']) {
    assert.ok(joined.includes(frag), `expected "${frag}" in: ${joined}`);
  }
  assert.ok(validateRecord({ ...GOOD, anchors: { bogus: 'x' } }, 'f').join('\n').includes('unknown anchor key'));
});

void test('ingest: indexes + histograms + determinism on the embedded fixture root', async () => {
  const { root, ormDir } = await makeFixtureRoot(null);
  try {
    const r = await ingestAnnotations({ inputRoot: root, ormDir });
    assert.equal(r.errorFindings.length, 0);
    assert.equal(r.records.length, 1);
    assert.equal(r.indexes.idToRecord['ANN-FIN-001'].kind, 'rationale');
    assert.deepEqual(r.indexes.featureIdToIds['FIN-V-001'], ['ANN-FIN-001']);
    assert.deepEqual(r.indexes.entityToIds['t.dao.entity.TOrder'], ['ANN-FIN-001']);
    assert.deepEqual(r.indexes.stateIdToIds['DRAFT'], ['ANN-FIN-001']);
    assert.deepEqual(r.indexes.stateIdToIds['POSTED'], undefined);
    assert.deepEqual(r.indexes.kindHistogram, { rationale: 1 });
    assert.deepEqual(r.indexes.reviewHistogram, { pending: 1 });

    const a = renderPackage(r, { ingestedAt: '2026-12-20T00:00:00.000Z' });
    const b = renderPackage(r, { ingestedAt: '2026-12-20T09:99:99.999Z' });
    const strip = (p) => p['manifest.json'].replace(/"ingestedAt": "[^"]*"/, 'X');
    assert.equal(strip(a), strip(b));
    assert.equal(a['annotations.json'], b['annotations.json']);
    assert.equal(a['indexes.json'], b['indexes.json']);
    // keys sorted: manifest starts with anchorRegistries, not tool
    assert.ok(a['manifest.json'].trimStart().startsWith('{\n  "anchorRegistries"'));
  } finally {
    await import('node:fs/promises').then((m) => m.rm(root, { recursive: true, force: true }));
  }
});

void test('ingest: real fixture records are clean against a merged fixture registry set', async () => {
  // fixtureRecords() targets the real erp registries; here we prove the *shape* is
  // schema-clean and indexable against any registry that contains the anchors.
  const recs = fixtureRecords();
  assert.equal(recs.length, 3);
  for (const rec of recs) assert.deepEqual(validateRecord(rec, 'fix.yaml'), []);
  const { root, ormDir } = await makeFixtureRoot(null);
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dump } = await import('../vendor/js-yaml.mjs');
    // extend fixture registries so every fixture anchor resolves
    const fe = JSON.parse(await import('node:fs').then((m) => m.readFileSync(ormDir + '/fin.json', 'utf8')).catch(() => '{"entities":[]}'));
    void fe;
    await mkdir(root + '/docs/annotations', { recursive: true });
    await mkdir(root + '/docs/design/finance', { recursive: true });
    await mkdir(root + '/docs/design/sales', { recursive: true });
    await writeFile(root + '/docs/design/finance/state-machine.md', 'x');
    await writeFile(root + '/docs/design/sales/state-machine.md', 'x');
    await writeFile(root + '/docs/design/finance/posting.md', 'x');
    await writeFile(root + '/docs/annotations/fix.annotations.yaml', dump({ annotations: recs }));
    // extend features yaml with the fixture feature ids
    await writeFile(root + '/docs/requirements/features/x.features.yaml', dump({
      module: 'x',
      features: [
        { id: 'FIN-VOUCHER-001', title: 't' },
        { id: 'SAL-ORDER-002', title: 't' },
      ],
    }));
    // extend orm package with fixture entities
    await writeFile(ormDir + '/extra.json', JSON.stringify({
      module: 'extra',
      entities: [
        { name: 'app.erp.fin.dao.entity.ErpFinVoucher', fields: [] },
        { name: 'app.erp.sal.dao.entity.ErpSalOrder', fields: [] },
      ],
    }));
    // extend fsm model with fixture states
    await writeFile(root + '/state-machines/extra.fsm.xml',
      '<state-machine initial="A" stateValueType="string"><state id="A"/><state id="DRAFT"/><state id="SUBMITTED"/></state-machine>');
    const r = await ingestAnnotations({ inputRoot: root, ormDir });
    assert.deepEqual(r.errorFindings, []);
    assert.equal(r.manifest.status, 'clean');
    // 4 = the makeFixtureRoot seed record + the 3 real-shape fixture records
    assert.equal(r.records.length, 4);
    assert.equal(r.manifest.files.length, 2);
    assert.deepEqual(r.indexes.kindHistogram, { rationale: 2, risk: 1, derived: 1 });
    assert.deepEqual(r.indexes.reviewHistogram, { pending: 3, approved: 1 });
    assert.ok(Math.abs(r.manifest.pendingShare - 3 / 4) < 1e-9);
    // seed record anchors (TOrder / FIN-V-001 / DRAFT) + fixture anchors
    assert.equal(Object.keys(r.indexes.entityToIds).length, 3);
    assert.equal(Object.keys(r.indexes.featureIdToIds).length, 3);
  } finally {
    await import('node:fs/promises').then((m) => m.rm(root, { recursive: true, force: true }));
  }
});

void test('loadEntityIds: union of per-module JSONs (records > distinct when re-declared)', async () => {
  const { ids, modules, entityRecords, auditSubset } = await loadEntityIds('analyzed/erp-orm');
  assert.equal(modules, 19);
  assert.equal(entityRecords, 481);
  assert.equal(ids.size, 368);
  assert.ok(ids.has('app.erp.fin.dao.entity.ErpFinVoucher'));
  assert.equal(typeof auditSubset, 'number');
});

void test('ingest: entity anchor accepts a unique erp short name and rejects ambiguous ones', async () => {
  const { root, ormDir } = await makeFixtureRoot(null);
  try {
    const { mkdir, writeFile } = await import('node:fs/promises');
    const { dump } = await import('../vendor/js-yaml.mjs');
    await mkdir(root + '/docs/annotations', { recursive: true });
    await writeFile(root + '/docs/design/note.md', 'x');
    const base = {
      kind: 'risk', anchors: { entity: 'TOrder' }, content: 'c',
      source: { file: 'docs/design/note.md' },
      provenance: { aiModel: 'm', session: 's', date: '2026-12-20' },
      review: { status: 'pending' },
    };
    await writeFile(root + '/docs/annotations/short.annotations.yaml', dump({
      annotations: [{ ...base, id: 'ANN-T-001' }, { ...base, id: 'ANN-T-002' }],
    }));
    let r = await ingestAnnotations({ inputRoot: root, ormDir });
    assert.deepEqual(r.errorFindings, [], 'unique short name resolves to the FQ entity');
    // a second entity with the same short name makes the anchor ambiguous -> must error, not guess
    await writeFile(ormDir + '/dup.json', JSON.stringify({
      module: 'dup', entities: [{ name: 'other.erp.dao.entity.TOrder', fields: [] }],
    }));
    r = await ingestAnnotations({ inputRoot: root, ormDir });
    assert.ok(r.errorFindings.some((e) => e.includes('ambiguous-anchor')), JSON.stringify(r.errorFindings).slice(0, 300));
  } finally {
    await import('node:fs/promises').then((m) => m.rm(root, { recursive: true, force: true }));
  }
});

void test('loadEntityIds: short-name index covers every FQ entity', async () => {
  const { ids, shortNames } = await loadEntityIds('analyzed/erp-orm');
  for (const id of ids) {
    const short = id.split('.').pop();
    assert.ok(shortNames.get(short)?.includes(id), `${short} -> ${id}`);
  }
  assert.ok((shortNames.get('ErpFinVoucher') ?? []).includes('app.erp.fin.dao.entity.ErpFinVoucher'));
});

void test('sortedStringify: recursive key ordering', () => {
  assert.equal(sortedStringify({ b: 1, a: { y: 2, x: 1 } }), '{"a":{"x":1,"y":2},"b":1}');
  assert.equal(sortedStringify([{ b: 1, a: 2 }]), '[{"a":2,"b":1}]');
  assert.equal(sortedStringify({ k: undefined, j: null }), '{"j":null}');
});
