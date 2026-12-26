// tests/fingerprint.test.ts — WI3/WI4: compile fingerprint recording, named-input drift
// verdicts through KnowledgeQueryApi__compileStatus, and chapter sidecar hash diff.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { openStore } from '../src/store.ts';
import { loadConfig, PACKAGE_ROOT } from '../src/config.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import {
  INPUT_NAMES,
  chapterHashDiff,
  compileStatus,
  computeCompileInputs,
  compileFingerprint,
} from '../src/fingerprint.ts';

const TARGET = 'org/fee-doc';
const HASH_A = 'abcdef123456';

function sidecar(hash: string): string {
  return [
    'seq: 1',
    'file: 001-fee.md',
    'title: Fee',
    'pages: [47, 47]',
    `source: { pages: [47, 47], sha256: '${hash}' }`,
    'summary: fee definition',
    'keywords: [fee]',
    '',
  ].join('\n');
}

async function fixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-fingerprint-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const corpus = path.join(root, 'corpus');
  const doc = path.join(corpus, ...TARGET.split('/'));
  const chapters = path.join(doc, 'split', 'chapters');
  mkdirSync(chapters, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: org/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(
    path.join(chapters, '001-fee.md'),
    'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n',
  );
  const sidecarPath = path.join(chapters, '001-fee.yaml');
  writeFileSync(sidecarPath, sidecar(HASH_A));
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    [
      `corpus: ${corpus}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      'embedding:',
      '  adapter: none',
      '',
    ].join('\n'),
  );
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const dbPath = path.join(root, 'index-data', 'kb.sqlite');
  const store = openStore(dbPath);
  t.after(() => {
    store.close();
  });
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => server.close());
  t.after(() => {
    state.close();
  });
  const address = server.address() as any;
  return {
    root,
    corpus,
    config,
    store,
    dbPath,
    chapters,
    sidecarPath,
    base: `http://127.0.0.1:${address.port}`,
  };
}

async function rpc(base: string, payload: any) {
  const r = await fetch(`${base}/r/KnowledgeQueryApi__compileStatus`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

void test('index records compile meta; __compileStatus reports baseline and named drift', async (t) => {
  const { store, config, corpus, base } = await fixture(t);

  for (const key of [
    'compile_fingerprint',
    'compile_inputs',
    'compile_build_id',
    'chapter_hashes',
  ]) {
    assert.ok(store.getMeta(key), `missing index_meta.${key}`);
  }
  assert.match(store.getMeta('compile_fingerprint')!, /^[0-9a-f]{64}$/);
  const inputs = JSON.parse(store.getMeta('compile_inputs')!);
  assert.deepEqual(Object.keys(inputs).sort(), [...INPUT_NAMES].sort());
  assert.deepEqual(JSON.parse(store.getMeta('chapter_hashes')!), {
    [`${TARGET}/001-fee.md`]: HASH_A,
  });

  const baseline = await rpc(base, {});
  assert.equal(baseline.status, 200);
  assert.equal(baseline.body.status, 0);
  assert.equal(baseline.body.data.library, 'default');
  assert.equal(baseline.body.data.verdict, 'unchanged');
  assert.deepEqual(baseline.body.data.drift, []);
  assert.equal(baseline.body.data.buildId, store.getMeta('compile_build_id'));
  assert.equal(baseline.body.data.fingerprint, store.getMeta('compile_fingerprint'));
  assert.deepEqual(baseline.body.data.inputs.current, JSON.parse(store.getMeta('compile_inputs')!));
  assert.deepEqual(baseline.body.data.inputs.stored, baseline.body.data.inputs.current);
  assert.equal(baseline.body.data.chapterDiff, undefined);

  for (const name of INPUT_NAMES) {
    const res = await rpc(base, { inputs: { [name]: `injected-${name}` } });
    assert.equal(res.status, 200, name);
    assert.equal(res.body.data.verdict, 'changed', name);
    assert.deepEqual(res.body.data.drift, [name], name);
    assert.equal(
      res.body.data.inputs.current[name],
      `injected-${name}`,
      `current ${name} is the injected value`,
    );
    assert.notEqual(
      res.body.data.inputs.current[name],
      res.body.data.inputs.stored[name],
      `stored ${name} is untouched`,
    );
  }
  const many = await rpc(base, {
    inputs: { sourceHash: 'other-source', promptHashes: 'other-prompts' },
  });
  assert.equal(many.body.data.verdict, 'drift');
  assert.deepEqual(many.body.data.drift, ['sourceHash', 'promptHashes']);

  const badInput = await rpc(base, { inputs: '{not json' });
  assert.equal(badInput.status, 400);
  assert.equal(badInput.body.code, 'nop.err.kq.search.invalid-parameter');
  const badLibrary = await rpc(base, { library: 'does-not-exist' });
  assert.equal(badLibrary.status, 400);
  assert.equal(badLibrary.body.code, 'nop.err.kq.search.invalid-parameter');

  const emptyDir = mkdtempSync(path.join(tmpdir(), 'kqs-fingerprint-empty-'));
  t.after(() => {
    rmSync(emptyDir, { recursive: true, force: true });
  });
  const emptyStore = openStore(path.join(emptyDir, 'kb.sqlite'));
  t.after(() => {
    emptyStore.close();
  });
  const current = await computeCompileInputs(config, corpus, PACKAGE_ROOT);
  const status = compileStatus(emptyStore, current, corpus);
  assert.equal(status.verdict, 'incomplete');
  assert.equal(status.buildId, null);
  assert.deepEqual(status.drift, []);
  assert.equal(status.fingerprint, compileFingerprint(current));

  const selected = await rpc(base, {
    '@selection': 'library,verdict,drift,inputs{stored,current},chapterDiff{changed,added,removed}',
  });
  assert.equal(selected.status, 200);
  assert.deepEqual(Object.keys(selected.body.data).sort(), [
    'chapterDiff',
    'drift',
    'inputs',
    'library',
    'verdict',
  ]);
  assert.deepEqual(Object.keys(selected.body.data.chapterDiff).sort(), [
    'added',
    'changed',
    'removed',
  ]);
  assert.deepEqual(Object.keys(selected.body.data.inputs).sort(), ['current', 'stored']);

  const included = await rpc(base, { include: 'chapterDiff' });
  assert.equal(included.status, 200);
  assert.ok('chapterDiff' in included.body.data);
  assert.deepEqual(included.body.data.chapterDiff, { changed: [], added: [], removed: [] });

  const unknown = await rpc(base, { '@selection': 'bogus' });
  assert.equal(unknown.status, 400);
  assert.equal(unknown.body.code, 'nop.err.kq.search.invalid-selection');
});

void test('chapter hash diff reports edited / added / removed sidecars deterministically', async (t) => {
  const { store, corpus, chapters, sidecarPath } = await fixture(t);
  assert.deepEqual(await chapterHashDiff(store, corpus), {
    changed: [],
    added: [],
    removed: [],
  });

  const edited = '009988776655';
  writeFileSync(sidecarPath, sidecar(edited));
  const afterEdit = await chapterHashDiff(store, corpus);
  assert.deepEqual(afterEdit.changed, [
    { doc: TARGET, chapter: '001-fee.md', old: HASH_A, new: edited },
  ]);
  assert.deepEqual(afterEdit.added, []);
  assert.deepEqual(afterEdit.removed, []);

  writeFileSync(sidecarPath, sidecar(HASH_A));
  assert.deepEqual(await chapterHashDiff(store, corpus), {
    changed: [],
    added: [],
    removed: [],
  });

  const addedPath = path.join(chapters, '002-new.yaml');
  writeFileSync(
    addedPath,
    `seq: 2\nfile: 002-new.md\ntitle: New\nsource: { sha256: '111122223333' }\n`,
  );
  const afterAdd = await chapterHashDiff(store, corpus);
  assert.deepEqual(afterAdd.added, [{ doc: TARGET, chapter: '002-new.md', new: '111122223333' }]);
  assert.deepEqual(afterAdd.changed, []);

  rmSync(addedPath);
  assert.deepEqual(await chapterHashDiff(store, corpus), {
    changed: [],
    added: [],
    removed: [],
  });

  rmSync(sidecarPath);
  const afterRemove = await chapterHashDiff(store, corpus);
  assert.deepEqual(afterRemove.removed, [{ doc: TARGET, chapter: '001-fee.md', old: HASH_A }]);
  assert.deepEqual(afterRemove.changed, []);
  assert.deepEqual(afterRemove.added, []);
});
