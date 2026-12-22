// tests/library.test.ts — WI1/WI2 library registry and library-scoped canonical RPC:
// __libraries DTO + @selection, unknown-library mapping, missing-index mapping,
// per-library index/workdir isolation, and hydration from the selected store.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';
import {
  DEFAULT_LIBRARY_ID,
  LibraryError,
  corpusPathFor,
  defaultRegistry,
  findLibrary,
  indexPathFor,
  loadRegistry,
  resolveLibraryArg,
} from '../src/library.ts';

const SHARED_CHAPTER =
  'JSON-CODE is a special register.\n\n<a id="pdf-page-47"></a>\n\n01 JSON-CODE PICTURE S9(9) USAGE BINARY VALUE 0.\n';

function writeDoc(corpus: string, target: string, body: string, summary: string): void {
  const doc = path.join(corpus, ...target.split('/'));
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    `pipeline: analyzed-pipeline-v1\ntarget: ${target}\nstages:\n  S5-fidelity-review:\n    status: done\n`,
  );
  writeFileSync(path.join(ch, '001-fee.md'), body);
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    `seq: 1\nfile: 001-fee.md\ntitle: Fee\npages: [47, 47]\nsummary: ${summary}\nkeywords: [fee]\nsource: { pages: [47, 47] }\n`,
  );
}

function writeConfig(file: string, corpus: string, indexRoot: string, libraries?: string): void {
  const lines = [
    `corpus: ${corpus}`,
    'index:',
    `  root: ${indexRoot}`,
    'embedding:',
    '  adapter: none',
  ];
  if (libraries) lines.unshift(`libraries: ${libraries}`);
  writeFileSync(file, `${lines.join('\n')}\n`);
}

async function rpc(base: string, op: string, payload: any) {
  const r = await fetch(`${base}/r/${op}`, {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify(payload),
  });
  return { status: r.status, body: await r.json() };
}

/** Single built-in library (no config.libraries key). */
async function defaultFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-lib-default-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  writeDoc(path.join(root, 'corpus'), 'shared/doc', SHARED_CHAPTER, 'DEFAULT SUMMARY');
  const cfgPath = path.join(root, 'config.yaml');
  writeConfig(cfgPath, path.join(root, 'corpus'), path.join(root, 'index-data'));
  assert.equal(await indexMain(['--root', root, '--config', cfgPath, '--json']), 0);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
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
  return { base: `http://127.0.0.1:${address.port}` };
}

/** Two isolated libraries plus one registered library with no index file. */
async function registryFixture(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-lib-registry-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const corpusA = path.join(root, 'corpus-a');
  const corpusB = path.join(root, 'corpus-b');
  writeDoc(corpusA, 'shared/doc', SHARED_CHAPTER, 'LIB-A SUMMARY');
  writeDoc(corpusA, 'only-a/doc', 'ALPHAUNIQUE is only in library A.\n', 'A only');
  writeDoc(corpusB, 'shared/doc', SHARED_CHAPTER, 'LIB-B SUMMARY');
  writeDoc(corpusB, 'only-b/doc', 'BETAUNIQUE is only in library B.\n', 'B only');
  const indexA = path.join(root, 'index-data', 'lib-a');
  const indexB = path.join(root, 'index-data', 'lib-b');
  const cfgA = path.join(root, 'config-a.yaml');
  const cfgB = path.join(root, 'config-b.yaml');
  writeConfig(cfgA, corpusA, indexA);
  writeConfig(cfgB, corpusB, indexB);
  assert.equal(await indexMain(['--root', root, '--config', cfgA, '--json']), 0);
  assert.equal(await indexMain(['--root', root, '--config', cfgB, '--json']), 0);
  // Markers are appended AFTER indexing: the chunk text_hash stays identical across
  // the two stores, while chapterText comes from each library's own workdir.
  for (const [corpus, marker] of [
    [corpusA, 'CORPUS-A-MARKER'],
    [corpusB, 'CORPUS-B-MARKER'],
  ]) {
    const file = path.join(corpus, 'shared', 'doc', 'split', 'chapters', '001-fee.md');
    writeFileSync(file, `${readFileSync(file, 'utf8')}\n${marker}\n`);
  }
  const registryPath = path.join(root, 'libraries.yaml');
  writeFileSync(
    registryPath,
    [
      'version: 1',
      'defaultLibrary: lib-a',
      'libraries:',
      '  - id: lib-a',
      '    name: Library A',
      `    storage: { provider: filesystem, location: ${corpusA} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: true }',
      `    index: { path: ${path.join(indexA, 'kb.sqlite')} }`,
      '  - id: lib-b',
      '    name: Library B',
      `    storage: { provider: filesystem, location: ${corpusB} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: false }',
      `    index: { path: ${path.join(indexB, 'kb.sqlite')} }`,
      '  - id: lib-missing',
      '    name: Library Missing',
      `    storage: { provider: filesystem, location: ${corpusB} }`,
      '    layout: analyzed-pipeline-v1',
      '    profile: default',
      '    access: { default: false }',
      `    index: { path: ${path.join(root, 'index-data', 'lib-missing', 'kb.sqlite')} }`,
      '',
    ].join('\n'),
  );
  const cfgSvc = path.join(root, 'service.yaml');
  writeConfig(cfgSvc, corpusA, indexA, registryPath);
  const config = await loadConfig({ userConfig: cfgSvc });
  config.server.port = 0;
  const state = await ServiceState.open({ config, root, indexRoot: indexA, log: () => {} });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => server.close());
  t.after(() => {
    state.close();
  });
  const address = server.address() as any;
  return { base: `http://127.0.0.1:${address.port}` };
}

void test('registry module binds default paths, resolves args, and validates ids', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-lib-unit-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const config = { corpus: 'analyzed', index: { root: 'index-data' } };
  const reg = defaultRegistry(config, '/repo', '/pkg');
  assert.equal(reg.version, 1);
  assert.equal(reg.defaultLibrary, DEFAULT_LIBRARY_ID);
  assert.equal(reg.libraries.length, 1);
  assert.equal(corpusPathFor(reg.libraries[0], '/repo'), '/repo/analyzed');
  // Default path exception: the frozen index path, not index-data/default/kb.sqlite.
  assert.equal(indexPathFor(reg.libraries[0], '/pkg'), '/pkg/index-data/kb.sqlite');
  assert.equal(findLibrary(reg, 'nope'), null);
  for (const arg of [undefined, null, '']) assert.equal(resolveLibraryArg(reg, arg).id, 'default');
  assert.throws(() => resolveLibraryArg(reg, 'nope'), LibraryError);
  try {
    resolveLibraryArg(reg, 'nope');
  } catch (e) {
    assert.equal((e as LibraryError).code, 'nop.err.kq.search.invalid-parameter');
    assert.equal((e as LibraryError).param, 'library');
  }

  const file = path.join(dir, 'libraries.yaml');
  const registryYaml = (ids: string[], defaultLibrary = 'default') =>
    [
      'version: 1',
      `defaultLibrary: ${defaultLibrary}`,
      'libraries:',
      ...ids.map(
        (id) =>
          `  - id: ${id}\n    storage: { provider: filesystem, location: analyzed }\n    index: { path: index-data/${id}/kb.sqlite }`,
      ),
      '',
    ].join('\n');
  const load = () => loadRegistry({ libraries: file }, '/repo', '/pkg');
  for (const id of ['a/b', '..', '.', "''"]) {
    writeFileSync(file, registryYaml([id]));
    assert.throws(load, /invalid library id/, id);
  }
  writeFileSync(file, registryYaml(['default', 'default']));
  assert.throws(load, /duplicate library id/);
  writeFileSync(file, registryYaml(['default'], 'missing'));
  assert.throws(load, /defaultLibrary/);
  writeFileSync(file, registryYaml(['default']));
  const loaded = load();
  assert.equal(loaded.libraries[0].id, 'default');
  assert.equal(indexPathFor(loaded.libraries[0], '/pkg'), '/pkg/index-data/default/kb.sqlite');
  // no config.libraries -> built-in single-library registry (config.test.ts covers validation)
  assert.equal(loadRegistry({}, '/repo', '/pkg').libraries.length, 1);
});

void test('default __libraries returns exactly one ready default library', async (t) => {
  const { base } = await defaultFixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__libraries', {});
  assert.equal(res.status, 200);
  assert.equal(res.body.status, 0);
  assert.equal(res.body.data.default, 'default');
  assert.equal(res.body.data.libraries.length, 1);
  assert.deepEqual(res.body.data.libraries[0], {
    id: 'default',
    name: 'Default',
    description: 'Built-in single library (frozen default index contract)',
    profile: 'default',
    access: { default: true },
    indexReady: true,
  });
});

void test('__libraries supports @selection projection and rejects unknown fields', async (t) => {
  const { base } = await defaultFixture(t);
  const ok = await rpc(base, 'KnowledgeQueryApi__libraries', {
    '@selection': 'default,libraries{id,name}',
  });
  assert.equal(ok.status, 200);
  assert.deepEqual(Object.keys(ok.body.data).sort(), ['default', 'libraries']);
  assert.deepEqual(Object.keys(ok.body.data.libraries[0]).sort(), ['id', 'name']);
  const bad = await rpc(base, 'KnowledgeQueryApi__libraries', {
    '@selection': 'default,libraries{bogus}',
  });
  assert.equal(bad.status, 400);
  assert.equal(bad.body.code, 'nop.err.kq.search.invalid-selection');
  assert.match(bad.body.msg, /bogus/);
});

void test('__libraries reports index readiness for each registered library', async (t) => {
  const { base } = await registryFixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__libraries', {
    '@selection': 'default,libraries{id,indexReady}',
  });
  assert.equal(res.status, 200);
  assert.equal(res.body.data.default, 'lib-a');
  assert.deepEqual(res.body.data.libraries, [
    { id: 'lib-a', indexReady: true },
    { id: 'lib-b', indexReady: true },
    { id: 'lib-missing', indexReady: false },
  ]);
});

void test('unknown library id maps to nop invalid-parameter with param=library', async (t) => {
  const { base } = await registryFixture(t);
  const res = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    library: 'does-not-exist',
  });
  assert.equal(res.status, 400);
  assert.equal(res.body.status, -1);
  assert.equal(res.body.code, 'nop.err.kq.search.invalid-parameter');
  assert.equal(res.body.errors.param, 'library');
  assert.match(res.body.msg, /library/);
});

void test('registered library with missing index maps to 503 index-not-ready', async (t) => {
  const { base } = await registryFixture(t);
  for (const op of ['KnowledgeQueryApi__search', 'KnowledgeQueryApi__stats']) {
    const res = await rpc(base, op, { q: 'JSON-CODE', library: 'lib-missing' });
    assert.equal(res.status, 503, op);
    assert.equal(res.body.status, -1, op);
    assert.equal(res.body.code, 'nop.err.kq.index.not-ready', op);
  }
});

void test('library argument cannot widen into another library index', async (t) => {
  const { base } = await registryFixture(t);
  const selection = 'results{doc,summary,chapterText,source},total';
  const a = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    library: 'lib-a',
    '@selection': selection,
  });
  const b = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    library: 'lib-b',
    '@selection': selection,
  });
  const d = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'JSON-CODE',
    '@selection': selection,
  });
  for (const res of [a, b, d]) assert.equal(res.status, 200);
  assert.equal(a.body.data.results.length, 1);
  assert.equal(b.body.data.results.length, 1);
  assert.equal(d.body.data.results.length, 1);
  assert.equal(d.body.data.results[0].summary, 'LIB-A SUMMARY', 'omitted library is the default');

  // identical doc target, identical chunk text_hash — different store/workdir
  const ha = a.body.data.results[0];
  const hb = b.body.data.results[0];
  assert.equal(ha.doc, 'shared/doc');
  assert.equal(hb.doc, 'shared/doc');
  assert.equal(ha.source.text_hash, hb.source.text_hash);
  assert.equal(ha.summary, 'LIB-A SUMMARY');
  assert.equal(hb.summary, 'LIB-B SUMMARY', 'hydration read the selected store');
  assert.match(ha.chapterText, /CORPUS-A-MARKER/);
  assert.match(hb.chapterText, /CORPUS-B-MARKER/);

  // a query unique to one library never crosses into the other
  const uniqueInB = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'ALPHAUNIQUE',
    library: 'lib-b',
    '@selection': 'total,results{doc}',
  });
  assert.equal(uniqueInB.status, 200);
  assert.equal(uniqueInB.body.data.total, 0);
  const uniqueInA = await rpc(base, 'KnowledgeQueryApi__search', {
    q: 'BETAUNIQUE',
    library: 'lib-a',
    '@selection': 'total,results{doc}',
  });
  assert.equal(uniqueInA.status, 200);
  assert.equal(uniqueInA.body.data.total, 0);
});

void test('readChapter scopes the authoritative workdir to the selected library', async (t) => {
  const { base } = await registryFixture(t);
  const get = async (library: string) => {
    const r = await fetch(
      `${base}/r/KnowledgeQueryApi__readChapter?doc=shared%2Fdoc&file=001-fee.md&library=${library}&@selection=doc,chapterFile,text`,
    );
    return await r.json();
  };
  const a = await get('lib-a');
  const b = await get('lib-b');
  assert.equal(a.status, 0);
  assert.equal(b.status, 0);
  assert.match(a.data.text, /CORPUS-A-MARKER/);
  assert.match(b.data.text, /CORPUS-B-MARKER/);
});
