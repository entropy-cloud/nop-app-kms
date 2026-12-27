import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createHash } from 'node:crypto';
import {
  patchCompactManifest,
  readNdjson,
  sha256,
  validateExportManifest,
  verifyPackage,
} from '../ingest-resource-deps.mjs';

const TOOL = path.resolve('tools/ingest-resource-deps.mjs');
const COLLECTION = 'resourceDependencies';
const NAMES = ['files', 'symbols', 'calls', 'inheritances', 'annotationUsages', 'usages',
  'dependencies', 'semanticEdges', 'routes', 'flows', 'dataFlows', 'unresolvedRefs', COLLECTION];

function fixtureTree(root, { rows = 2, exportRows = rows, emptyExport = false } = {}) {
  const artifactDir = path.join(root, 'artifacts');
  const outDir = path.join(root, 'out');
  mkdirSync(artifactDir, { recursive: true });
  mkdirSync(outDir, { recursive: true });

  const exportManifest = {
    format: 'nop-code-export',
    formatVersion: 1,
    indexId: 'nop-app-erp',
    collections: { [COLLECTION]: { file: `${COLLECTION}.ndjson`, rows: emptyExport ? 0 : exportRows } },
  };
  writeFileSync(path.join(artifactDir, 'manifest.json'), JSON.stringify(exportManifest));
  const exportLines = Array.from({ length: emptyExport ? 0 : exportRows }, (_, i) =>
    JSON.stringify({ edgeType: i === 0 ? 'LOADER_REF' : 'DELTA_OVERRIDE', fromPath: `x/${i}`, toPath: `y/${i}` }));
  writeFileSync(path.join(artifactDir, `${COLLECTION}.ndjson`), exportLines.join('\n') + (exportLines.length ? '\n' : ''));

  const colManifest = {};
  const idxCols = {};
  for (const name of NAMES) {
    const file = `${name}.ndjson`;
    let buf;
    if (name === COLLECTION) {
      buf = Buffer.from(Array.from({ length: rows }, (_, i) =>
        JSON.stringify({ edgeType: 'LOADER_REF', fromPath: `old/${i}`, toPath: `base/${i}` })).join('\n') + (rows ? '\n' : ''));
    } else {
      buf = Buffer.from(`${JSON.stringify({ collection: name, fixture: true })}\n`);
    }
    writeFileSync(path.join(outDir, file), buf);
    colManifest[name] = { file, rows: name === COLLECTION ? rows : 1 };
    idxCols[name] = { file, rows: name === COLLECTION ? rows : 1, manifestRows: name === COLLECTION ? rows : 1, sha256: sha256(buf) };
  }
  const manifestText = JSON.stringify({ format: 'nop-code-export', formatVersion: 1, indexId: 'nop-app-erp', collections: colManifest });
  writeFileSync(path.join(outDir, 'manifest.json'), manifestText);
  writeFileSync(path.join(outDir, 'indexes.json'), JSON.stringify({
    schema: 'nop-codegraph-indexes-v1', indexId: 'nop-app-erp', sourceArtifact: 'fixture',
    collections: idxCols, facts: {},
  }, null, 2) + '\n');
  return { artifactDir, outDir, otherHashes: Object.fromEntries(NAMES.filter((n) => n !== COLLECTION).map((n) => [n, sha256(readFileSync(path.join(outDir, `${n}.ndjson`)))])) };
}

function run(args) {
  return execFileSync(process.execPath, [TOOL, ...args], { encoding: 'utf8' });
}

test('validateExportManifest enforces format/version/target collection', () => {
  assert.equal(validateExportManifest(null), 'manifest.json 缺失或非对象');
  assert.equal(validateExportManifest({ format: 'x', formatVersion: 1, collections: {} }), 'format=x ≠ nop-code-export');
  assert.equal(validateExportManifest({ format: 'nop-code-export', formatVersion: 2, collections: {} }), 'formatVersion=2 ≠ 1');
  assert.match(validateExportManifest({ format: 'nop-code-export', formatVersion: 1, collections: {} }), /resourceDependencies/);
  assert.equal(validateExportManifest({
    format: 'nop-code-export', formatVersion: 1,
    collections: { resourceDependencies: { file: 'resourceDependencies.ndjson', rows: 3 } },
  }), null);
});

test('patchCompactManifest changes only target rows', () => {
  const text = '{"collections":{"calls":{"file":"calls.ndjson","rows":10},"resourceDependencies":{"file":"resourceDependencies.ndjson","rows":0}}}';
  assert.equal(patchCompactManifest(text, 42),
    '{"collections":{"calls":{"file":"calls.ndjson","rows":10},"resourceDependencies":{"file":"resourceDependencies.ndjson","rows":42}}}');
});

test('single-collection ingest preserves other 12 files and entries byte-for-byte', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wi7-ingest-'));
  const { artifactDir, outDir, otherHashes } = fixtureTree(root, { rows: 1, exportRows: 3 });
  const out = run(['--artifact-dir', artifactDir, '--out', outDir]);
  assert.match(out, /resourceDependencies\.ndjson: 3 行/);
  assert.equal(readNdjson(readFileSync(path.join(outDir, `${COLLECTION}.ndjson`)), COLLECTION).length, 3);
  const manifest = JSON.parse(readFileSync(path.join(outDir, 'manifest.json'), 'utf8'));
  const indexes = JSON.parse(readFileSync(path.join(outDir, 'indexes.json'), 'utf8'));
  assert.equal(manifest.collections[COLLECTION].rows, 3);
  assert.equal(indexes.collections[COLLECTION].rows, 3);
  assert.equal(indexes.collections[COLLECTION].manifestRows, 3);
  assert.equal(indexes.collections[COLLECTION].sha256, sha256(readFileSync(path.join(outDir, `${COLLECTION}.ndjson`))));
  for (const [name, hash] of Object.entries(otherHashes)) {
    assert.equal(sha256(readFileSync(path.join(outDir, `${name}.ndjson`))), hash, name);
    assert.equal(indexes.collections[name].sha256, hash, name);
    assert.equal(manifest.collections[name].rows, 1, name);
  }
  assert.equal(indexes.facts.mutationsBizMain, undefined);
  assert.equal(indexes.facts.callsTotal, undefined); // facts untouched
  assert.match(run(['--verify', '--out', outDir]), /VERIFY OK \(13 集合/);
});

test('empty export is rejected and does not modify output', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wi7-empty-'));
  const { artifactDir, outDir } = fixtureTree(root, { rows: 2, emptyExport: true });
  const before = readFileSync(path.join(outDir, `${COLLECTION}.ndjson`));
  assert.throws(() => run(['--artifact-dir', artifactDir, '--out', outDir]), /行数为 0/);
  assert.deepEqual(readFileSync(path.join(outDir, `${COLLECTION}.ndjson`)), before);
});

test('row-count mismatch with export manifest fails loud', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wi7-mismatch-'));
  const { artifactDir, outDir } = fixtureTree(root, { rows: 1, exportRows: 3 });
  writeFileSync(path.join(artifactDir, 'manifest.json'), JSON.stringify({
    format: 'nop-code-export', formatVersion: 1, indexId: 'nop-app-erp',
    collections: { resourceDependencies: { file: 'resourceDependencies.ndjson', rows: 99 } },
  }));
  assert.throws(() => run(['--artifact-dir', artifactDir, '--out', outDir]), /≠ 导出 manifest\.rows 99/);
});

test('verifyPackage detects tampering in an untouched collection', () => {
  const root = mkdtempSync(path.join(tmpdir(), 'wi7-verify-'));
  const { outDir } = fixtureTree(root);
  assert.equal(verifyPackage(outDir).collections, 13);
  writeFileSync(path.join(outDir, 'calls.ndjson'), 'tampered\n');
  assert.throws(() => verifyPackage(outDir), /calls\.ndjson sha256/);
});
