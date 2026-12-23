// tests/corpus-golden.test.mjs — the golden-regression contract.
//
// Drives the harness from tests/corpus/office/corpus-golden.mjs against a TEMP
// golden root only: the committed golden tree is written exclusively by the
// pinned creation commands. The md row (identity) and the html row (refusal) are
// the fast subjects; the OOXML rows are only asserted to be skipped without
// OFFICE_REAL_STACK=1, so this suite never invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { outlineFromMarkdown } from '../src/core/conversion-workdir.mjs';
import { SourceAdapterError, prepareSource } from '../src/core/source-adapter.mjs';
import {
  CONVERTED_ARTIFACTS,
  GOLDEN_ROOT,
  GOLDEN_ROWS,
  GoldenError,
  REBASE_FILE,
  ROW_CAP_BYTES,
  artifactNames,
  assertWithinRowCap,
  canonicalJson,
  expectedOutlineCount,
  fixtureIndex,
  matchGlob,
  normalizeText,
  rowKey,
  runGolden,
  runRows,
  selectRows,
  sourceMediaCount,
} from './corpus/office/corpus-golden.mjs';

const rowFor = (key) => GOLDEN_ROWS.find((row) => rowKey(row) === key);
const MD = rowFor('md/custom-dsl');
const HTML = rowFor('html/flex-layout');
const DOCX = rowFor('docx/requirements');
const XLSX = rowFor('xlsx/nop-file-orm');

async function tempRoot(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'corpus-golden-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const rowDir = (root, row) => path.join(root, row.format, row.id);

async function createGolden(root, row, overrides = {}) {
  return runRows({
    rows: [row],
    goldenRoot: root,
    rebaseline: true,
    allowNewRow: true,
    allowVerdictChange: true,
    reason: 'unit test',
    env: { CORPUS_GOLDEN_REBASELINE: '1' },
    ...overrides,
  });
}

const filesOf = async (root, row) => (await readdir(rowDir(root, row))).sort();
const readArtifact = (root, row, name) => readFile(path.join(rowDir(root, row), name), 'utf8');
const writeArtifact = (root, row, name, text) => writeFile(path.join(rowDir(root, row), name), text);

// --- contract constants ----------------------------------------------------

test('the row table is exactly the 12 committed fixtures with pinned targets and media', async () => {
  assert.equal(GOLDEN_ROWS.length, 12);
  assert.equal(new Set(GOLDEN_ROWS.map(rowKey)).size, 12, 'one row per fixture');
  const fixtures = await fixtureIndex();
  assert.deepEqual([...fixtures.keys()].sort(), GOLDEN_ROWS.map(rowKey).sort());

  for (const row of GOLDEN_ROWS) {
    assert.equal(row.target, 'md', `${rowKey(row)}: the canonical target is md`);
    assert.ok(['converted', 'refused'].includes(row.outcome), `${rowKey(row)}: outcome is pinned`);
    // MEDIA_EXTENSIONS-filtered source media: 1 for pptx/crop-to-0, 0 for every other fixture.
    assert.equal(await sourceMediaCount(fixtures.get(rowKey(row)), row.format), row.media, rowKey(row));
  }

  assert.equal(XLSX.html, true, 'the xlsx row carries the shtml-derived HTML artifact');
  assert.deepEqual(artifactNames(XLSX), ['full.md', 'full.html', 'outline.json', 'manifest.json', 'meta.json']);
  assert.deepEqual(artifactNames(MD), [...CONVERTED_ARTIFACTS]);
  assert.equal(HTML.outcome, 'refused');
  assert.equal(HTML.code, 'unsupported-format');
  assert.deepEqual(artifactNames(HTML, 'refused'), ['outcome.json']);
  assert.equal(ROW_CAP_BYTES, 64 * 1024);
  assert.ok(GOLDEN_ROOT.endsWith(path.join('tests', 'corpus', 'office', 'golden')), 'the committed root is the corpus golden dir');
});

test('expectedOutlineCount follows the documented outline policy independently', () => {
  const headings = [];
  for (let index = 0; index < 5; index += 1) headings.push('# Dup title');
  for (let index = 0; index < 18; index += 1) headings.push(`## Unique ${index}`);
  headings.push('# C# #');
  assert.equal(headings.length, 24);
  const text = ['```md', '# Fenced heading', '```', ...headings, '# dup TITLE'].join('\n');

  assert.equal(expectedOutlineCount(text), 20, '24 headings, one title 5 times -> 20 entries');
  const production = outlineFromMarkdown(text, { target: 'md', source: 'x.md' });
  assert.equal(production.entries.length, 20);
  assert.ok(production.entries.some((entry) => entry.title === 'C#'), 'the closing sequence is stripped');
});

test('normalization: LF and exactly one trailing newline; canonical JSON sorts keys', () => {
  assert.equal(normalizeText('a\r\nb\r\n\r\n'), 'a\nb\n');
  assert.equal(normalizeText('a'), 'a\n');
  assert.equal(normalizeText('a\rb'), 'a\nb\n');
  assert.equal(
    canonicalJson({ b: 1, a: [{ z: 2, y: 3 }] }),
    `${JSON.stringify({ a: [{ y: 3, z: 2 }], b: 1 }, null, 2)}\n`,
  );
});

test('the row cap fails instead of truncating', () => {
  const over = { 'full.md': 'a'.repeat(ROW_CAP_BYTES + 1) };
  assert.throws(() => assertWithinRowCap('x/y', over), (error) => error instanceof GoldenError && error.code === 'too-large');
  const exact = { 'full.md': 'a'.repeat(ROW_CAP_BYTES) };
  assert.equal(assertWithinRowCap('x/y', exact), ROW_CAP_BYTES);
  assert.equal(exact['full.md'].length, ROW_CAP_BYTES, 'the artifact is untouched');
});

// --- check and re-baseline -------------------------------------------------

test('an unchanged row compares clean and writes nothing', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  const rebaseBefore = await readFile(path.join(root, REBASE_FILE), 'utf8');

  const result = await runGolden({ row: MD, goldenRoot: root });

  assert.deepEqual(result.written, []);
  assert.equal(await readFile(path.join(root, REBASE_FILE), 'utf8'), rebaseBefore);
});

test('a changed full.md fails with a diff and leaves the golden bytes unchanged', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  const goldenPath = path.join(rowDir(root, MD), 'full.md');
  const original = await readFile(goldenPath, 'utf8');
  await writeFile(goldenPath, `${original}\nMUTATED LINE\n`);
  const mutated = await readFile(goldenPath, 'utf8');

  await assert.rejects(runGolden({ row: MD, goldenRoot: root }), (error) => {
    assert.ok(error instanceof GoldenError);
    assert.equal(error.code, 'changed');
    assert.match(error.message, /full\.md \(changed\)/);
    assert.match(error.message, /at line \d+:/);
    assert.match(error.message, /^ {4}- /m);
    assert.match(error.message, /^ {4}\+ /m);
    return true;
  });
  assert.equal(await readFile(goldenPath, 'utf8'), mutated, 'check mode never writes');
});

test('a changed converter version in meta.json is a golden mismatch', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  const meta = JSON.parse(await readArtifact(root, MD, 'meta.json'));
  meta.converter.version = '0.0.0-changed';
  await writeArtifact(root, MD, 'meta.json', `${JSON.stringify(meta, null, 2)}\n`);

  await assert.rejects(runGolden({ row: MD, goldenRoot: root }), (error) => error.code === 'changed' && /meta\.json \(changed\)/.test(error.message));
});

test('a verdict change needs the allow flag when re-baselining', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  await rm(rowDir(root, MD), { recursive: true });
  await mkdir(rowDir(root, MD), { recursive: true });
  await writeArtifact(root, MD, 'outcome.json', '{\n  "outcome": "refused",\n  "code": "unsupported-format"\n}\n');

  await assert.rejects(
    runGolden({ row: MD, goldenRoot: root, rebaseline: true, reason: 'unit test' }),
    (error) => error.code === 'verdict-change' && /refused:unsupported-format -> converted/.test(error.message),
  );
  // check mode reports the verdict change too, never a silent baseline update
  await assert.rejects(runGolden({ row: MD, goldenRoot: root }), (error) => error.code === 'verdict-change');
});

test('a re-baseline without a reason is refused', async (t) => {
  const root = await tempRoot(t);
  await assert.rejects(
    runGolden({ row: MD, goldenRoot: root, rebaseline: true, allowNewRow: true, allowVerdictChange: true }),
    (error) => error.code === 'rebaseline-reason',
  );
});

test('a re-baseline with the gates writes the row and records REBASE.md once per run', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  const goldenPath = path.join(rowDir(root, MD), 'full.md');
  await writeFile(goldenPath, `${await readFile(goldenPath, 'utf8')}\nREVIEWED DRIFT\n`);

  const run = await runRows({
    rows: [MD],
    goldenRoot: root,
    rebaseline: true,
    reason: 'reviewed drift',
    env: { CORPUS_GOLDEN_REBASELINE: '1', CORPUS_GOLDEN_ROWS: 'md/*' },
  });

  assert.deepEqual(run.failures, []);
  assert.equal(run.records.length, 1);
  const rebase = await readFile(path.join(root, REBASE_FILE), 'utf8');
  assert.match(rebase, /reason=reviewed drift env=CORPUS_GOLDEN_REBASELINE=1,CORPUS_GOLDEN_ROWS=md\/\* rows=1/);
  assert.match(rebase, /- md\/custom-dsl: converted -> converted/);
  // the refreshed golden now checks clean
  await runGolden({ row: MD, goldenRoot: root });
});

test('a positive verdict change with both gates replaces the row and records it', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  await rm(rowDir(root, MD), { recursive: true });
  await mkdir(rowDir(root, MD), { recursive: true });
  await writeArtifact(root, MD, 'outcome.json', '{\n  "outcome": "refused",\n  "code": "unsupported-format"\n}\n');

  const run = await runRows({
    rows: [MD],
    goldenRoot: root,
    rebaseline: true,
    allowVerdictChange: true,
    reason: 'verdict reviewed',
  });

  assert.deepEqual(run.failures, []);
  assert.deepEqual(await filesOf(root, MD), ['full.md', 'manifest.json', 'meta.json', 'outline.json']);
  assert.match(await readFile(path.join(root, REBASE_FILE), 'utf8'), /- md\/custom-dsl: refused:unsupported-format -> converted/);
});

test('a missing row needs both gates', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  await rm(rowDir(root, MD), { recursive: true });

  await assert.rejects(
    runGolden({ row: MD, goldenRoot: root, rebaseline: true, allowNewRow: true, reason: 'unit test' }),
    (error) => error.code === 'verdict-change' && /CORPUS_GOLDEN_ALLOW_VERDICT_CHANGE/.test(error.message),
  );
  await assert.rejects(
    runGolden({ row: MD, goldenRoot: root, rebaseline: true, allowVerdictChange: true, reason: 'unit test' }),
    (error) => error.code === 'new-row' && /CORPUS_GOLDEN_ALLOW_NEW_ROW/.test(error.message),
  );
  const result = await runGolden({ row: MD, goldenRoot: root, rebaseline: true, allowNewRow: true, allowVerdictChange: true, reason: 'unit test' });
  assert.equal(result.previous, '(none)');
});

test('an extra file under a golden row is a failure', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  await writeArtifact(root, MD, 'extra.txt', 'stray\n');

  await assert.rejects(runGolden({ row: MD, goldenRoot: root }), (error) => error.code === 'changed' && /extra\.txt \(unexpected file\)/.test(error.message));
});

test('a golden row directory outside the row table is an orphan failure', async (t) => {
  const root = await tempRoot(t);
  await mkdir(path.join(root, 'zzz', 'orphan'), { recursive: true });

  await assert.rejects(runRows({ rows: [MD], goldenRoot: root }), (error) => error.code === 'orphan-row' && /zzz\/orphan/.test(error.message));
});

test('an artifact-set change needs the verdict flag', async (t) => {
  const root = await tempRoot(t);
  await createGolden(root, MD);
  await writeArtifact(root, MD, 'full.html', '<html></html>\n');

  await assert.rejects(
    runGolden({ row: MD, goldenRoot: root, rebaseline: true, reason: 'unit test' }),
    (error) => error.code === 'verdict-change' && /artifact set/.test(error.message),
  );
  await runGolden({ row: MD, goldenRoot: root, rebaseline: true, allowVerdictChange: true, reason: 'unit test' });
  assert.deepEqual(await filesOf(root, MD), ['full.md', 'manifest.json', 'meta.json', 'outline.json']);
});

// --- selector and stack gate ----------------------------------------------

test('the row selector is authoritative and segment-scoped', () => {
  assert.equal(selectRows(GOLDEN_ROWS, undefined).length, 12);
  assert.equal(selectRows(GOLDEN_ROWS, '').length, 12);
  assert.deepEqual(selectRows(GOLDEN_ROWS, 'doc/*').map(rowKey), ['doc/47304']);
  assert.equal(matchGlob('doc/*', 'docx/requirements'), false, '* never crosses / and doc != docx');
  assert.equal(matchGlob('doc/*', 'doc/47304'), true);
  assert.deepEqual(selectRows(GOLDEN_ROWS, 'md/*,html/*').map(rowKey), ['md/custom-dsl', 'html/flex-layout']);
  assert.throws(() => selectRows(GOLDEN_ROWS, 'nope/*'), (error) => error.code === 'selector');
});

test('the OOXML rows are skipped without OFFICE_REAL_STACK, before the missing-golden gate', async (t) => {
  const root = await tempRoot(t);
  const saved = process.env.OFFICE_REAL_STACK;
  delete process.env.OFFICE_REAL_STACK;
  try {
    const result = await runGolden({ row: DOCX, goldenRoot: root });
    assert.match(result.skipped, /OFFICE_REAL_STACK=1/);
    assert.deepEqual(await readdir(root), [], 'nothing was read or written');
  } finally {
    if (saved !== undefined) process.env.OFFICE_REAL_STACK = saved;
  }
});

test('a refused row writes one outcome.json and nothing else', async (t) => {
  const root = await tempRoot(t);
  const run = await createGolden(root, HTML);

  assert.deepEqual(run.failures, []);
  assert.deepEqual(await filesOf(root, HTML), ['outcome.json']);
  assert.equal(await readArtifact(root, HTML, 'outcome.json'), '{\n  "outcome": "refused",\n  "code": "unsupported-format"\n}\n');
  await runGolden({ row: HTML, goldenRoot: root });
});

test('html refuses before any state read', async (t) => {
  const root = await tempRoot(t);
  const workdir = path.join(root, 'workdir');
  await mkdir(workdir, { recursive: true });
  const input = (await fixtureIndex()).get('html/flex-layout');

  await assert.rejects(
    prepareSource({ input, outDir: workdir, config: { pipeline: {} }, log: () => {} }, { until: 'S0' }),
    (error) => error instanceof SourceAdapterError && error.code === 'unsupported-format',
  );
  // There is no state.yaml: a state read would have surfaced as output-invalid state-missing.
  assert.deepEqual(await readdir(workdir), []);
});
