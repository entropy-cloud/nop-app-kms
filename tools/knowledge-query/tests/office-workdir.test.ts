// tests/office-workdir.test.ts — WI19: an S5-done Office workdir is indexed by the
// existing walker, queries return Office evidence, and deleting + rebuilding the index
// reproduces the stable chunk-row projection (the analyzed workdir is the sole authority).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { existsSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';
import { chunkDoc, loadChapters } from '../src/chunk.ts';
import { loadConfig } from '../src/config.ts';
import { search } from '../src/search.ts';
import { openStore } from '../src/store.ts';
import { walkDocs } from '../src/walk.ts';
import {
  OFFICE_ASSET_COUNT,
  OFFICE_CHAPTERS,
  OFFICE_NEGATIVE_QUERY,
  OFFICE_QUERIES,
  OFFICE_SOURCE_FORMAT,
  OFFICE_TARGET,
  writeOfficeWorkdir,
} from './helpers/office-workdir.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..', '..');

function makeRoot(t: any): string {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-office-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  return root;
}

// The exact config both index runs share: trigram tokenizer (what e2e opens the store
// with) and no embedding adapter (offline, no model endpoint).
function writeConfig(root: string): string {
  const file = path.join(root, 'config.yaml');
  writeFileSync(
    file,
    [
      `corpus: ${root}`,
      'index:',
      `  root: ${path.join(root, 'index-data')}`,
      '  fts-tokenizer: trigram',
      'embedding:',
      '  adapter: none',
    ].join('\n'),
  );
  return file;
}

function indexArgs(root: string, cfgPath: string): string[] {
  return ['--root', root, '--config', cfgPath, '--json'];
}

function indexDb(root: string): string {
  return path.join(root, 'index-data', 'kb.sqlite');
}

// The stable projection: no SQLite rowid, no timestamps, no embedding state. `keywords`
// stays the raw JSON string because the token order is fixed by the chunker.
function chunkProjection(store: any) {
  return store.db
    .prepare(
      `SELECT doc, chapter_file, kind, ord, pages, keywords, text FROM chunks
       ORDER BY doc, chapter_file, kind, ord, text`,
    )
    .all()
    .map((row: any) => ({
      doc: row.doc,
      chapterFile: row.chapter_file,
      kind: row.kind,
      ord: row.ord,
      pages: JSON.parse(row.pages || '[]'),
      keywords: row.keywords,
      text: row.text,
    }));
}

async function assertOfficeQueries(store: any, config: any, docDir: string) {
  for (const expected of OFFICE_QUERIES) {
    const r = await search(store, null, config, { q: expected.q });
    assert.ok(r.results.length >= 1, `${expected.q}: at least one hit`);
    const hit = r.results.find(
      (h: any) => h.doc === expected.doc && h.chapter_file === expected.chapterFile,
    );
    assert.ok(hit, `${expected.q}: hits ${expected.doc} ${expected.chapterFile}`);
    assert.ok(
      hit.text_snippet.includes(expected.substring),
      `${expected.q}: text_snippet "${hit.text_snippet}" contains "${expected.substring}"`,
    );
    const evidence = path.join(docDir, 'split', 'chapters', hit.source.chapter_file);
    assert.ok(existsSync(evidence), `${expected.q}: evidence file exists (${evidence})`);
  }
  const negative = await search(store, null, config, { q: OFFICE_NEGATIVE_QUERY });
  assert.equal(negative.results.length, 0, 'the negative query returns no results');
  assert.equal(negative.total, 0);
}

void test('Office workdir walks at S5 and chapter chunks carry Office keyword metadata', async (t) => {
  const root = makeRoot(t);
  const docDir = writeOfficeWorkdir(root);
  const cfgPath = writeConfig(root);

  const walked = [];
  for await (const hit of walkDocs(root)) walked.push(hit);
  assert.equal(walked.length, 1, 'the S5-done Office workdir is the only walked document');
  assert.equal(walked[0].dir, docDir);
  assert.equal(walked[0].state['source-format'], OFFICE_SOURCE_FORMAT);
  assert.equal(walked[0].state.stages['S5-fidelity-review'].status, 'done');

  const chapters = await loadChapters(docDir);
  assert.equal(chapters.length, OFFICE_CHAPTERS.length);
  for (const chapter of chapters) assert.equal(chapter.pages, null, 'page-less sidecar');

  assert.equal(await indexMain(indexArgs(root, cfgPath)), 0);

  const store = openStore(indexDb(root), { tokenizer: 'trigram' });
  try {
    const rows = store.db
      .prepare('SELECT doc, chapter_file, kind, pages, keywords FROM chunks ORDER BY chapter_file')
      .all() as any[];
    assert.equal(rows.length, OFFICE_CHAPTERS.length, 'one text chunk per short chapter');
    assert.deepEqual([...new Set(rows.map((r) => r.kind))], ['text']);
    assert.deepEqual(
      [...new Set(rows.map((r) => r.chapter_file))].sort(),
      OFFICE_CHAPTERS.map((c) => c.file).sort(),
    );
    for (const row of rows) {
      assert.equal(row.doc, OFFICE_TARGET);
      assert.deepEqual(JSON.parse(row.pages), [], 'null pages stay no page anchors');
      assert.equal(
        row.keywords,
        JSON.stringify([`source-format=${OFFICE_SOURCE_FORMAT}`, `assets=${OFFICE_ASSET_COUNT}`]),
      );
    }
  } finally {
    store.close();
  }

  // the option defaults to `pdf`: the same Office chapters get no Office tokens when the
  // caller does not pass a source format, which is the PDF shape this plan keeps unchanged.
  const pdfDefault = await chunkDoc(docDir, { target: OFFICE_TARGET, docClass: null });
  for (const chunk of pdfDefault.chunks) {
    assert.equal(
      (chunk.keywords ?? []).some((k: string) => /^(source-format|assets)=/.test(k)),
      false,
    );
  }
});

void test('Office queries return their chapter text as evidence', async (t) => {
  const root = makeRoot(t);
  const docDir = writeOfficeWorkdir(root);
  const cfgPath = writeConfig(root);
  assert.equal(await indexMain(indexArgs(root, cfgPath)), 0);

  const config = await loadConfig({ userConfig: cfgPath });
  const store = openStore(indexDb(root), { tokenizer: 'trigram' });
  try {
    await assertOfficeQueries(store, config, docDir);
  } finally {
    store.close();
  }
});

void test('a deleted index rebuilds to an identical projection; the handoff is target-scoped', async (t) => {
  const root = makeRoot(t);
  const docDir = writeOfficeWorkdir(root);
  const cfgPath = writeConfig(root);
  const indexDir = path.join(root, 'index-data');
  assert.equal(await indexMain(indexArgs(root, cfgPath)), 0);

  const config = await loadConfig({ userConfig: cfgPath });
  let store = openStore(indexDb(root), { tokenizer: 'trigram' });
  let baseline: ReturnType<typeof chunkProjection>;
  try {
    await assertOfficeQueries(store, config, docDir);
    baseline = chunkProjection(store);
  } finally {
    store.close();
  }
  assert.ok(baseline.length > 0, 'the baseline projection is non-empty');

  // the disposable index: delete it and let the single-target handoff rebuild it
  rmSync(indexDir, { recursive: true, force: true });
  const stdout = execFileSync(
    process.execPath,
    [
      path.join(REPO_ROOT, 'tools', 'knowledge-query', 'index.ts'),
      '--target',
      OFFICE_TARGET,
      '--corpus',
      root,
      '--root',
      root,
      '--config',
      cfgPath,
      '--json',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8' },
  );
  const handoff = JSON.parse(stdout);
  assert.equal(handoff.docsIndexed, 1, 'the target document was indexed');
  assert.equal(handoff.freshnessScope, 'target', 'a --target run scopes freshness to it');
  assert.equal(handoff.indexComplete, true);

  // and one more delete + ordinary index run: the rebuild must equal the pre-handoff baseline
  rmSync(indexDir, { recursive: true, force: true });
  assert.equal(await indexMain(indexArgs(root, cfgPath)), 0);

  store = openStore(indexDb(root), { tokenizer: 'trigram' });
  try {
    const rebuilt = chunkProjection(store);
    assert.ok(rebuilt.length > 0, 'the rebuilt projection is non-empty');
    assert.deepEqual(rebuilt, baseline, 'rebuild reproduces the projection field by field');
    const negative = await search(store, null, config, { q: OFFICE_NEGATIVE_QUERY });
    assert.equal(negative.results.length, 0, 'the negative query on the final index');
    assert.equal(negative.total, 0);
  } finally {
    store.close();
  }
});
