// tests/walk-packages.test.ts — M-K5 model-package walker (manifest.json +
// pipeline 'model-package-v1') and the annotation chunk projection. The existing
// walkDocs regression surface stays in walk.test.ts and must be untouched by this.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { walkDocs, walkPackages, annotationChunk, MODEL_PACKAGE_PIPELINE } from '../src/walk.ts';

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
    assert.deepEqual(found.map((f) => f.dir), [pkg]);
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
      for await (const hit of walkDocs(dir)) {
        void hit;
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
      anchors: { featureId: 'FIN-VOUCHER-001', entity: 'app.erp.fin.dao.entity.ErpFinVoucher', stateId: 'DRAFT' },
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

async function collect(gen: AsyncGenerator<{ dir: string; manifest: any }>) {
  const out: Array<{ dir: string; manifest: any }> = [];
  for await (const hit of gen) out.push(hit);
  return out;
}
