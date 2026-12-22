// tests/walk-packages.test.ts — M-K5 model-package walker (manifest.json +
// pipeline 'model-package-v1') and the annotation chunk projection. The existing
// walkDocs regression surface stays in walk.test.ts and must be untouched by this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  walkDocs,
  walkPackages,
  annotationChunk,
  ormEntityChunk,
  ormPackageChunks,
  modelArtifactChunk,
  modelPackageChunks,
  mcAggregateByEntity,
  MODEL_PACKAGE_PIPELINE,
} from '../src/walk.ts';

function makeCorpus() {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-walkpkgs-'));
  const manifest = (pipeline: string) =>
    JSON.stringify({ pipeline, tool: { name: 'ingest-annotations', version: '1.0.0' } });
  // valid package (2 segments)
  const pkg = path.join(root, 'erp-annotations');
  mkdirSync(pkg, { recursive: true });
  writeFileSync(path.join(pkg, 'manifest.json'), manifest('model-package-v1'));
  writeFileSync(path.join(pkg, 'annotations.json'), JSON.stringify({ records: [] }));
  // wrong pipeline -> excluded
  const wrong = path.join(root, 'wrong-pkg');
  mkdirSync(wrong, { recursive: true });
  writeFileSync(path.join(wrong, 'manifest.json'), manifest('some-other-pipeline'));
  // half-built (manifest.json exists but is invalid JSON) -> skipped, sibling found
  const half = path.join(root, 'nested', 'half');
  mkdirSync(half, { recursive: true });
  writeFileSync(path.join(half, 'manifest.json'), '{ oops');
  const deep = path.join(root, 'nested', 'deeper', 'pkg-inner');
  mkdirSync(deep, { recursive: true });
  writeFileSync(path.join(deep, 'manifest.json'), manifest('model-package-v1'));
  // no descent into a package root
  mkdirSync(path.join(pkg, 'inner'), { recursive: true });
  writeFileSync(path.join(pkg, 'inner', 'manifest.json'), manifest('model-package-v1'));
  // a plain doc dir with state.yaml — walkDocs must be untouched
  const doc = path.join(root, 'org', 'doc-a');
  mkdirSync(doc, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'target: x\npipeline: analyzed-pipeline-v1\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  return root;
}

void test('walkPackages: gates on manifest.json + model-package-v1, no descent into package roots', async () => {
  const root = makeCorpus();
  try {
    const found = [];
    for await (const { dir, manifest } of walkPackages(root)) {
      found.push([path.relative(root, dir), manifest.pipeline]);
    }
    assert.deepEqual(
      [...found].sort((a, b) => (a[0] < b[0] ? -1 : 1)),
      [
        ['erp-annotations', 'model-package-v1'],
        [path.join('nested', 'deeper', 'pkg-inner'), 'model-package-v1'],
      ],
    );
    assert.equal(MODEL_PACKAGE_PIPELINE, 'model-package-v1');
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('walkPackages: nonexistent root yields nothing; root itself with manifest yields directly', async () => {
  assert.equal((await collect(walkPackages('/nonexistent/pkg/root'))).length, 0);
  const root = makeCorpus();
  try {
    const pkg = path.join(root, 'erp-annotations');
    const found = await collect(walkPackages(pkg));
    assert.deepEqual(
      found.map((f) => f.dir),
      [pkg],
    );
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('walkDocs regression: unchanged by the package walker addition (doc corpus unaffected)', async () => {
  const root = makeCorpus();
  try {
    const docs = [];
    for await (const { dir } of walkDocs(root)) docs.push(path.relative(root, dir));
    assert.deepEqual(docs, [path.join('org', 'doc-a')]);
    // a package dir carries no state.yaml, so walkDocs does not index it
    const pkgs = await collect(walkPackages(root));
    for (const { dir } of pkgs) {
      let hits = 0;
      for await (const _hit of walkDocs(dir)) {
        hits += 1;
      }
      assert.equal(hits, 0);
    }
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

void test('annotationChunk: content + anchors + provenance in text, anchors filterable in keywords', () => {
  const c: any = annotationChunk(
    {
      id: 'ANN-FIN-001',
      kind: 'rationale',
      content: 'DRAFT -> POSTED one-way',
      anchors: {
        featureId: 'FIN-VOUCHER-001',
        entity: 'app.erp.fin.dao.entity.ErpFinVoucher',
        stateId: 'DRAFT',
      },
      source: { file: 'docs/design/finance/state-machine.md', anchor: '凭证过账' },
      provenance: { aiModel: 'm', session: 's', date: '2026-12-20' },
      review: { status: 'pending' },
    },
    2,
  );
  assert.equal(c.chapterFile, 'ANN-FIN-001');
  assert.equal(c.kind, 'annotation');
  assert.equal(c.ord, 2);
  assert.ok(c.keywords.includes('review:pending'));
  assert.ok(c.keywords.includes('featureId=FIN-VOUCHER-001'));
  assert.ok(c.keywords.includes('entity=app.erp.fin.dao.entity.ErpFinVoucher'));
  assert.ok(c.keywords.includes('stateId=DRAFT'));
  assert.deepEqual(c.breadcrumb, ['erp-annotations', 'docs/design/finance/state-machine.md']);
  assert.ok(c.text.includes('DRAFT -> POSTED one-way'));
  assert.ok(c.text.includes('featureId: FIN-VOUCHER-001'));
  assert.ok(c.text.includes('provenance: m s 2026-12-20'));
  assert.ok(c.text.includes(':: 凭证过账'));
});

// mk5b: orm/model package chunk projections + packageKind dispatch inputs.
void test('ormEntityChunk: one entity = one chunk, ids filterable in keywords, dict/relation summary in text', () => {
  const c: any = ormEntityChunk(
    {
      name: 'app.erp.fin.dao.entity.ErpFinVoucher',
      tableName: 'erp_fin_voucher',
      displayName: '凭证',
      primaryKey: 'id',
      fields: [
        { name: 'id', stdSqlType: 'BIGINT', mandatory: true, primary: true },
        { name: 'acctSchemaId', stdSqlType: 'BIGINT', dict: 'erp-md/acct-schema' },
      ],
      relations: [{ kind: 'to-one', name: 'acctSchema', ref: 'ErpMdAcctSchema', fk: true }],
      source: { file: 'module-finance/model/app-erp-finance.orm.xml' },
    },
    'finance',
    3,
  );
  assert.equal(c.kind, 'orm-entity');
  assert.equal(c.ord, 3);
  assert.equal(c.chapterFile, 'app.erp.fin.dao.entity.ErpFinVoucher');
  assert.ok(c.keywords.includes('app.erp.fin.dao.entity.ErpFinVoucher'));
  assert.ok(c.keywords.includes('ErpFinVoucher'));
  assert.ok(c.keywords.includes('finance'));
  assert.deepEqual(c.breadcrumb, ['erp-orm', 'finance.json']);
  assert.ok(c.text.includes('dict:erp-md/acct-schema'));
  assert.ok(c.text.includes('to-one acctSchema -> ErpMdAcctSchema (fk)'));
  assert.ok(c.text.includes('module-finance/model/app-erp-finance.orm.xml'));
});

void test('modelArtifactChunk: one entityArtifact = one chunk, MC aggregate appended to text', () => {
  const c: any = modelArtifactChunk(
    {
      entity: 'app.erp.fin.dao.entity.ErpFinVoucher',
      bizObj: 'ErpFinVoucher',
      meta: {
        entityName: 'app.erp.fin.dao.entity.ErpFinVoucher',
        primaryKey: 'id',
        fields: [{ name: 'id', type: 'java.lang.Long' }],
      },
      view: { grids: [{ id: 'list', cols: [{ id: 'code', label: '编码' }] }], forms: [] },
      biz: { actions: [{ kind: 'mutation', name: 'post', args: [{ name: 'id' }] }] },
    },
    'finance',
    0,
    { total: 12, codes: { 'label-mismatch': 11, 'unknown-view-field': 1 } },
  );
  assert.equal(c.kind, 'model-artifact');
  assert.ok(c.keywords.includes('ErpFinVoucher'));
  assert.deepEqual(c.breadcrumb, ['erp-model', 'finance.json']);
  assert.ok(c.text.includes('mutation post(id)'));
  assert.ok(
    c.text.includes(
      'model-consistency: 12 finding(s), top codes: label-mismatch=11, unknown-view-field=1',
    ),
  );
  const noMc: any = modelArtifactChunk({ entity: 'X', bizObj: 'X' }, 'm', 1);
  assert.ok(noMc.text.includes('model-consistency: 0 findings'));
});

void test('mcAggregateByEntity: findings grouped per check id aggregate per backlink entity', () => {
  const mc = mcAggregateByEntity({
    findings: {
      'MC-01': [
        { code: 'label-mismatch', backlinks: [{ entity: 'E1' }] },
        { code: 'unknown-view-field', backlinks: [{ file: 'f' }] },
      ],
      'MC-02': [{ code: 'x', backlinks: [{ entity: 'E1' }, { entity: 'E2' }] }],
    },
  });
  assert.deepEqual(mc.get('E1'), { total: 2, codes: { 'label-mismatch': 1, x: 1 } });
  assert.deepEqual(mc.get('E2'), { total: 1, codes: { x: 1 } });
});

void test('ormPackageChunks/modelPackageChunks: dispatch projections; missing per-module JSON throws', async () => {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-pkgchunks-'));
  try {
    const orm = path.join(root, 'erp-orm');
    mkdirSync(orm, { recursive: true });
    writeFileSync(
      path.join(orm, 'manifest.json'),
      JSON.stringify({
        pipeline: 'model-package-v1',
        packageKind: 'orm',
        files: [{ file: 'module-f/model/x.orm.xml', module: 'finance' }],
      }),
    );
    writeFileSync(
      path.join(orm, 'finance.json'),
      JSON.stringify({
        module: 'finance',
        entities: [{ name: 'app.erp.fin.dao.entity.ErpFinVoucher', fields: [], relations: [] }],
      }),
    );
    const ormChunks = await ormPackageChunks(
      orm,
      JSON.parse(await readFile2(path.join(orm, 'manifest.json'))),
    );
    assert.equal(ormChunks.length, 1);
    assert.equal(ormChunks[0].kind, 'orm-entity');
    // missing per-module JSON -> throws (index.ts counts the package as failed)
    await assert.rejects(
      ormPackageChunks(
        path.join(orm, '..'),
        JSON.parse(await readFile2(path.join(orm, 'manifest.json'))),
      ),
      /no entities|ENOENT|no per-module JSON/,
    );

    const model = path.join(root, 'erp-model');
    mkdirSync(model, { recursive: true });
    writeFileSync(
      path.join(model, 'manifest.json'),
      JSON.stringify({
        pipeline: 'model-package-v1',
        packageKind: 'model',
        files: { 'module-finance/erp-f-meta/src/_vfs/a.xmeta': 'base' },
      }),
    );
    writeFileSync(
      path.join(model, 'finance.json'),
      JSON.stringify({
        module: 'finance',
        meta: { ErpFinVoucher: { entityName: 'E1', primaryKey: 'id', fields: [] } },
        view: {},
        biz: {},
      }),
    );
    writeFileSync(
      path.join(model, 'indexes.json'),
      JSON.stringify({
        entityToModule: { E1: 'finance' },
        bizObjToEntity: { ErpFinVoucher: 'E1' },
        entityArtifacts: {
          E1: { meta: 'module-finance/', view: 'module-finance/', biz: 'module-finance/' },
        },
      }),
    );
    writeFileSync(
      path.join(model, 'consistency-report.json'),
      JSON.stringify({ findings: { 'MC-01': [{ code: 'c', backlinks: [{ entity: 'E1' }] }] } }),
    );
    const modelChunks = await modelPackageChunks(
      model,
      JSON.parse(await readFile2(path.join(model, 'manifest.json'))),
    );
    assert.equal(modelChunks.length, 1);
    assert.equal(modelChunks[0].kind, 'model-artifact');
    assert.ok(modelChunks[0].text.includes('model-consistency: 1 finding(s)'));
    // missing consistency-report degrades to an empty aggregate, not a failure
    rmSync(path.join(model, 'consistency-report.json'));
    const modelChunks2 = await modelPackageChunks(
      model,
      JSON.parse(await readFile2(path.join(model, 'manifest.json'))),
    );
    assert.ok(modelChunks2[0].text.includes('model-consistency: 0 findings'));
  } finally {
    rmSync(root, { recursive: true, force: true });
  }
});

// local readFile shim (text): keeps the fixture terse
async function readFile2(p: string): Promise<string> {
  const { readFile } = await import('node:fs/promises');
  return readFile(p, 'utf8');
}

async function collect(gen: AsyncGenerator<{ dir: string; manifest: any }>) {
  const out: Array<{ dir: string; manifest: any }> = [];
  for await (const hit of gen) out.push(hit);
  return out;
}
