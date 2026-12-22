// Offline tests for the format support matrix driver.
//
// The engine is a scripted fake nop-cli script and the source inventory is a
// fake object, so no test invokes java, nop-cli or the network.
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { dump } from 'js-yaml';

import { classifyRow, engineSummary, outputStats, projectRow, runMatrix, successorFor, verifyMatrix } from './matrix.mjs';

const REVISION = 'test-rev';
const BODY = Buffer.from('source bytes');
const OK_TEXT = [
  '# Title',
  '',
  'Intro paragraph with enough words to be meaningful.',
  '',
  '| a | b |',
  '| --- | --- |',
  '| 1 | 2 |',
  '',
  '## Slide 1',
  '',
  'hello world hello world hello world hello world',
  '',
].join('\n');
const EXCEPTION_TEXT = 'java.lang.RuntimeException: cannot convert\n\tat io.nop.converter.Foo.bar(Foo.java:42)\n';

async function makeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'matrix-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

function entry(overrides = {}) {
  return {
    id: 'a',
    format: 'docx',
    family: 'ooxml',
    revision: REVISION,
    license: 'Apache-2.0',
    sourcePath: 'sample.docx',
    maxBytes: 262144,
    fixture: false,
    ...overrides,
  };
}

/** A manifest-valid corpus pair (one download + one fixture) plus verified downloads. */
async function makeCorpus(t, { format = 'docx', sourcePath = 'sample.docx' } = {}) {
  const root = await makeRoot(t);
  const ext = sourcePath.split('.').pop();
  const sources = [
    entry({ id: 'a', format, sourcePath, url: `https://example.com/${REVISION}/a.${ext}` }),
    entry({ id: 'b', format, sourcePath, fixture: true, url: `https://example.com/${REVISION}/b.${ext}` }),
  ];
  await writeFile(join(root, 'corpus.yaml'), dump({ corpusMaxBytes: 1024 * 1024, sources }));
  await mkdir(join(root, 'downloads', format), { recursive: true });
  const record = (bytes) => ({ bytes: bytes.length, sha256: createHash('sha256').update(bytes).digest('hex') });
  for (const id of ['a', 'b']) await writeFile(join(root, 'downloads', format, `${id}.${ext}`), BODY);
  await writeFile(
    join(root, 'corpus.lock.json'),
    `${JSON.stringify({ lockVersion: 1, sources: { [`${format}/a`]: record(BODY), [`${format}/b`]: record(BODY) }, fixtures: {} }, null, 2)}\n`,
  );
  return root;
}

/** Write an executable fake nop-cli; the absolute path also proves argv normalization. */
async function makeFakeEngine(t, mode, { delayMs = 0 } = {}) {
  const dir = await mkdtemp(join(tmpdir(), 'fake-engine-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const script = join(dir, 'fake-nop-cli.mjs');
  const lines = [
    '#!/usr/bin/env node',
    "import { mkdirSync, writeFileSync } from 'node:fs';",
    "import { dirname } from 'node:path';",
    'const args = process.argv.slice(2);',
    "if (args[0] === '--version') { console.log('fake-nop-cli 9.9'); process.exit(0); }",
    `const mode = ${JSON.stringify(mode)};`,
    `const delay = ${delayMs};`,
    "const outIndex = args.indexOf('-o');",
    'const out = outIndex >= 0 ? args[outIndex + 1] : null;',
    "const mediaIndex = args.indexOf('-a');",
    'if (mediaIndex >= 0) mkdirSync(args[mediaIndex + 1], { recursive: true });',
    'function write() {',
    '  if (!out) return;',
    '  mkdirSync(dirname(out), { recursive: true });',
    "  let text = '';",
    `  if (mode === 'ok') text = ${JSON.stringify(OK_TEXT)};`,
    `  else if (mode === 'exception') text = ${JSON.stringify(EXCEPTION_TEXT)};`,
    '  writeFileSync(out, text);',
    '}',
    "if (mode === 'timeout') { setTimeout(() => {}, 60000); }",
    "else if (mode === 'exit1') { process.exit(1); }",
    'else if (delay > 0) { setTimeout(write, delay); }',
    'else { write(); }',
    '',
  ];
  await writeFile(script, lines.join('\n'));
  await chmod(script, 0o755);
  return script;
}

function fakeInventory(overrides = {}) {
  return {
    mediaCount: 0,
    mediaNames: [],
    slides: 0,
    sheets: 0,
    sheetNames: [],
    nonEmptySheets: 0,
    headingStyles: 2,
    tables: 1,
    paragraphs: 3,
    mergedCells: 0,
    ...overrides,
  };
}

const inventoryFor = (overrides) => () => fakeInventory(overrides);

async function readMatrix(root) {
  return JSON.parse(await readFile(join(root, 'matrix.json'), 'utf8'));
}

// ---------------------------------------------------------------------------
// Verdict table
// ---------------------------------------------------------------------------

const DOCX_SOURCE = fakeInventory({ headingStyles: 4, tables: 1, mediaCount: 1, paragraphs: 20 });
const DOCX_STATS = { headings: 4, slideHeadings: 0, sheetHeadings: 0, tables: 1, tableRows: 5, imageRefs: 0, assets: 1, chars: 500 };

function classify(overrides = {}) {
  return classifyRow({
    format: 'docx',
    target: 'md',
    exit: 0,
    output: '# Title\n',
    stats: DOCX_STATS,
    source: DOCX_SOURCE,
    ...overrides,
  });
}

test('a clean conversion converts with no successor', () => {
  assert.deepEqual(classify(), { verdict: 'converts', lossNote: null });
  assert.equal(successorFor('docx', 'converts'), null);
});

test('docx loses when headings, tables, assets or chars fall short', () => {
  assert.deepEqual(classify({ stats: { ...DOCX_STATS, headings: 1 } }), { verdict: 'loses', lossNote: 'headings 1/4' });
  assert.deepEqual(classify({ stats: { ...DOCX_STATS, tables: 0 } }), { verdict: 'loses', lossNote: 'tables 0' });
  assert.deepEqual(classify({ stats: { ...DOCX_STATS, assets: 0 } }), { verdict: 'loses', lossNote: 'assets 0' });
  assert.deepEqual(classify({ stats: { ...DOCX_STATS, chars: 50 } }), { verdict: 'loses', lossNote: 'chars 50' });
  assert.equal(successorFor('docx', 'loses'), 'WI4 OOXML conversion');
});

test('pptx and xlsx losses use their own markers', () => {
  const pptx = classifyRow({
    format: 'pptx',
    target: 'md',
    exit: 0,
    output: '# Slide 1\n',
    stats: { ...DOCX_STATS, headings: 1, slideHeadings: 1, tables: 1, assets: 1 },
    source: fakeInventory({ slides: 3 }),
  });
  assert.equal(pptx.verdict, 'loses');
  assert.match(pptx.lossNote, /slideHeadings 1\/3/);

  const xlsxMd = classifyRow({
    format: 'xlsx',
    target: 'md',
    exit: 0,
    output: '# Data\n',
    stats: { ...DOCX_STATS, headings: 1, sheetHeadings: 1, tableRows: 0 },
    source: fakeInventory({ sheets: 2, nonEmptySheets: 2 }),
  });
  assert.equal(xlsxMd.verdict, 'loses');
  assert.match(xlsxMd.lossNote, /sheetHeadings 1\/2/);
  assert.match(xlsxMd.lossNote, /tableRows 0/);

  const xlsxShtml = classifyRow({
    format: 'xlsx',
    target: 'shtml',
    exit: 0,
    output: '<table><tr><td>x</td></tr></table>',
    stats: { sheetHeadings: 2, tableElements: 1, tableRows: 1, chars: 1, assets: 0 },
    source: fakeInventory({ sheets: 2 }),
  });
  assert.deepEqual(xlsxShtml, { verdict: 'converts', lossNote: null });
});

test('zero exit with empty, exception or shapeless output fails', () => {
  assert.deepEqual(classify({ output: '   \n' }), { verdict: 'fails', lossNote: 'empty-output' });
  assert.deepEqual(classify({ output: EXCEPTION_TEXT }), { verdict: 'fails', lossNote: 'engine-error-text' });
  assert.deepEqual(classify({ output: 'plain text only', stats: { ...DOCX_STATS, headings: 0, tables: 0 } }), {
    verdict: 'fails',
    lossNote: 'shapeless-output',
  });
  assert.deepEqual(classify({ exit: 1, output: '' }), { verdict: 'fails', lossNote: 'exit 1' });
  assert.deepEqual(classify({ timedOut: true, exit: null }), { verdict: 'fails', lossNote: 'timeout' });
});

test('the successor table maps every unsupported family', () => {
  assert.equal(successorFor('doc', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('xls', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('ppt', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('odt', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('ods', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('odp', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('rtf', 'unsupported'), 'WI5 legacy and ODF conversion');
  assert.equal(successorFor('html', 'unsupported'), 'WI7 source adapter');
  assert.equal(successorFor('md', 'unsupported'), 'WI7 source adapter');
  assert.equal(successorFor('pptx', 'fails'), 'WI4 OOXML conversion');
});

// ---------------------------------------------------------------------------
// Output statistics
// ---------------------------------------------------------------------------

test('markdown output statistics count the fixed markers', () => {
  const text = ['# Title', '', '| a | b |', '| --- | --- |', '| 1 | 2 |', '', '## Slide 2', '', '![img](media/x.png) [link](http://x)', ''].join('\n');

  const stats = outputStats('md', text, { sheetNames: ['Title'], assets: 2 });

  assert.equal(stats.headings, 2);
  assert.equal(stats.slideHeadings, 1);
  assert.equal(stats.sheetHeadings, 1);
  assert.equal(stats.tables, 1);
  assert.equal(stats.tableRows, 3);
  assert.equal(stats.imageRefs, 1);
  assert.equal(stats.assets, 2);
  // Heading marks, the table separator row and the URLs are gone; table pipes,
  // alt text and link text stay.
  assert.equal(stats.chars, 'Title'.length + '|a|b|'.length + '|1|2|'.length + 'Slide2'.length + 'img'.length + 'link'.length);
});

test('shtml output statistics count sheet markers and strip tags', () => {
  const stats = outputStats('shtml', '<div data-sheet-name="Data"><table><tr><td>x</td></tr></table></div>');

  assert.equal(stats.sheetHeadings, 1);
  assert.equal(stats.tableElements, 1);
  assert.equal(stats.tableRows, 1);
  assert.equal(stats.assets, 0);
  // The sheet name lives in an attribute, so stripping tags leaves only "x".
  assert.equal(stats.chars, 'x'.length);
});

test('the projection drops the logged duration', () => {
  const row = { format: 'docx', id: 'a', target: 'md', verdict: 'converts' };
  assert.deepEqual(projectRow({ ...row, durationMs: 1234 }), row);
  assert.equal('durationMs' in projectRow({ ...row, durationMs: 1234 }), false);
});

// ---------------------------------------------------------------------------
// End-to-end with a fake engine
// ---------------------------------------------------------------------------

test('--run writes a deterministic matrix with relative argv and --verify accepts it', async (t) => {
  const root = await makeCorpus(t);
  const engine = await makeFakeEngine(t, 'ok');

  const result = await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() });

  assert.equal(result.code, 0);
  const matrix = await readMatrix(root);
  assert.equal(matrix.schemaVersion, 1);
  assert.equal(matrix.rows.length, 2);
  for (const row of matrix.rows) {
    assert.equal(row.engine, 'fake-nop-cli.mjs');
    assert.equal(row.engineVersion, 'fake-nop-cli 9.9');
    assert.equal(row.argv[0], 'fake-nop-cli.mjs');
    assert.ok(row.argv.includes(`downloads/docx/${row.id}.docx`));
    assert.ok(row.argv.some((arg) => arg.startsWith(`matrix-out/docx/${row.id}/md/`)));
    assert.ok(!JSON.stringify(row).includes(root));
    assert.equal(row.verdict, 'converts');
    assert.equal(row.successor, null);
  }
  const markdown = await readFile(join(root, 'matrix.md'), 'utf8');
  assert.match(markdown, /## Summary/);
  assert.match(markdown, /## Gaps/);

  const verified = await verifyMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() });
  assert.equal(verified.code, 0);
});

test('--verify exits 1 when one projected field changes', async (t) => {
  const root = await makeCorpus(t);
  const engine = await makeFakeEngine(t, 'ok');
  assert.equal((await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() })).code, 0);

  const matrix = await readMatrix(root);
  matrix.rows[0].output.chars += 1;
  await writeFile(join(root, 'matrix.json'), `${JSON.stringify(matrix, null, 2)}\n`);

  const verified = await verifyMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() });
  assert.equal(verified.code, 1);
  assert.equal(verified.reason, 'drift');
});

test('--verify ignores the duration and accepts a slower engine run', async (t) => {
  const root = await makeCorpus(t);
  const fast = await makeFakeEngine(t, 'ok');
  const slow = await makeFakeEngine(t, 'ok', { delayMs: 80 });
  assert.equal((await runMatrix({ root, engine: fast, timeoutMs: 5000, inventoryFor: inventoryFor() })).code, 0);

  const verified = await verifyMatrix({ root, engine: slow, timeoutMs: 5000, inventoryFor: inventoryFor() });

  assert.equal(verified.code, 0);
});

test('--verify exits 2 with engine-missing when the engine cannot be spawned', async (t) => {
  const root = await makeCorpus(t);
  const engine = await makeFakeEngine(t, 'ok');
  assert.equal((await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() })).code, 0);

  const verified = await verifyMatrix({ root, engine: join(root, 'no-such-engine'), timeoutMs: 5000, inventoryFor: inventoryFor() });

  assert.equal(verified.code, 2);
  assert.equal(verified.reason, 'engine-missing');
});

test('a timed-out conversion is killed and classified fails/timeout', async (t) => {
  const root = await makeCorpus(t);
  const engine = await makeFakeEngine(t, 'timeout');

  const result = await runMatrix({ root, engine, timeoutMs: 300, inventoryFor: inventoryFor() });

  assert.equal(result.code, 0);
  for (const row of await readMatrix(root).then((matrix) => matrix.rows)) {
    assert.equal(row.verdict, 'fails');
    assert.equal(row.lossNote, 'timeout');
  }
});

test('an empty output, a Java exception text and a non-zero exit all fail', async (t) => {
  for (const [mode, note] of [
    ['empty', 'empty-output'],
    ['exception', 'engine-error-text'],
    ['exit1', 'exit 1'],
  ]) {
    const root = await makeCorpus(t);
    const engine = await makeFakeEngine(t, mode);

    await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor() });

    const rows = (await readMatrix(root)).rows;
    assert.equal(rows.length, 2);
    for (const row of rows) {
      assert.equal(row.verdict, 'fails', `${mode}: ${row.id}`);
      assert.equal(row.lossNote, note, `${mode}: ${row.id}`);
    }
  }
});

// ---------------------------------------------------------------------------
// Legacy dispatch (no Java)
// ---------------------------------------------------------------------------

/** A fake legacy converter that writes deterministic markdown and records calls. */
function fakeLegacy(seen, { error } = {}) {
  return async ({ inputPath, format, target, outDir }) => {
    seen.push({ inputPath, format, target, outDir });
    if (error) throw error;
    const outputPath = join(outDir, 'out.md');
    await writeFile(outputPath, '# Legacy title\n\nSome legacy text.\n');
    return {
      outputPath,
      mediaDir: join(outDir, 'media'),
      manifestPath: join(outDir, 'assets', 'manifest.yaml'),
      assets: [],
      summary: { sourceMedia: 0, engineMedia: 0, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0 },
      provenance: { engine: 'fake-legacy', engineVersion: '1.2.3', format, target, argvTemplate: [] },
    };
  };
}

test('legacy formats dispatch through convertLegacy and record the library as engine', async (t) => {
  const root = await makeCorpus(t, { format: 'doc', sourcePath: 'sample.doc' });
  const engine = await makeFakeEngine(t, 'ok');
  const seen = [];
  const legacyConvertFor = fakeLegacy(seen);

  assert.equal((await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor(), legacyConvertFor })).code, 0);

  const rows = (await readMatrix(root)).rows;
  assert.equal(rows.length, 2);
  for (const row of rows) {
    assert.equal(row.format, 'doc');
    assert.equal(row.target, 'md');
    assert.equal(row.engine, 'fake-legacy');
    assert.equal(row.engineVersion, '1.2.3');
    assert.equal(row.argv, null);
    assert.equal(row.exit, 0);
    assert.equal(row.verdict, 'converts');
    assert.equal(row.lossNote, null);
    assert.equal(row.successor, null);
    assert.equal(row.output.headings, 1);
  }
  assert.equal(seen.length, 2);
  assert.ok(seen.every((call) => call.inputPath.startsWith(root) && call.outDir.startsWith(root)));

  const markdown = await readFile(join(root, 'matrix.md'), 'utf8');
  assert.match(markdown, /`fake-legacy` 1\.2\.3 \(doc\)/);
  assert.match(markdown, /\| Engine \|/);

  const verified = await verifyMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor(), legacyConvertFor });
  assert.equal(verified.code, 0);
});

test('a legacy refusal records the closed error code as its loss note', async (t) => {
  const root = await makeCorpus(t, { format: 'doc', sourcePath: 'sample.doc' });
  const engine = await makeFakeEngine(t, 'ok');
  const error = new Error('cannot parse');
  error.code = 'parse-failed';

  await runMatrix({ root, engine, timeoutMs: 5000, inventoryFor: inventoryFor(), legacyConvertFor: fakeLegacy([], { error }) });

  for (const row of (await readMatrix(root)).rows) {
    assert.equal(row.engine, 'word-extractor', 'the refusal still names the library');
    assert.equal(row.verdict, 'fails');
    assert.equal(row.lossNote, 'parse-failed');
    assert.equal(row.exit, null);
  }
});

test('engineSummary lists each engine with its version and formats', () => {
  const summary = engineSummary([
    { format: 'docx', engine: 'nop-cli', engineVersion: '2.0' },
    { format: 'doc', engine: 'word-extractor', engineVersion: '1.0.4' },
    { format: 'odt', engine: 'officeparser', engineVersion: '8.4.1' },
    { format: 'xls', engine: 'nop-cli', engineVersion: '2.0' },
  ]);
  assert.equal(summary, '`nop-cli` 2.0 (docx, xls); `officeparser` 8.4.1 (odt); `word-extractor` 1.0.4 (doc)');
  // The header never repeats the engine name inside its version.
  assert.equal(engineSummary([{ format: 'docx', engine: 'nop-cli', engineVersion: 'nop-cli 2.0' }]), '`nop-cli` 2.0 (docx)');
});
