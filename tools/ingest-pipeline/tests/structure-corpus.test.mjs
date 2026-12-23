// tests/structure-corpus.test.mjs — one pinned structure row per committed fixture.
//
// Every fixture goes through the real source adapter (fresh workdir -> canonical
// workdir, flat-source reconstruction included) and then the native S3 split, so a
// row records the whole flat decision chain:
//
//   flat          isFlatSource over the fixture's real heading outline and family
//   outlineSource which outline S1 consumes (outline.ai.yaml or the heading outline)
//   chapters      chapter files produced by the native split
//
// Naming is pinned (`pipeline.naming.mode: nonascii`, a deterministic fake namer), so
// a row cannot drift with a user config. The three OOXML rows need nop-cli and are
// skipped unless OFFICE_REAL_STACK=1; html is refused by the adapter (a recorded
// outcome, not a hidden error). The default run never invokes nop-cli, Java or the
// network.

import assert from 'node:assert/strict';
import { existsSync } from 'node:fs';
import { mkdtemp, readFile, readdir, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { initialState, writeState } from '../src/core/state.mjs';
import { prepareSource, SourceAdapterError } from '../src/core/source-adapter.mjs';
import { isFlatSource } from '../src/core/structure-reconstruct.mjs';
import { run as s3 } from '../src/core/stages/s3-split.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(HERE, 'corpus', 'office');
const FIXTURES = path.join(CORPUS, 'fixtures');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';

const AI_OUTLINE = 'entries:\n  - title: Introduction\n    depth: 1\n  - title: Details\n    depth: 2\n';

/** The pinned config: the structure defaults plus an explicit naming mode. */
const CONFIG = {
  models: { classifier: {}, arbiter: {} },
  images: {},
  pipeline: {
    structure: { source: 'auto', 'flat-min-entries': 3, 'reconstruct-first-pages': 4, 'reconstruct-page-chars': 500 },
    split: { 'max-level': 5 },
    naming: { enabled: true, mode: 'nonascii', glossary: false },
  },
};

/** Deterministic namer: one valid ASCII name per seq listed in the batch prompt. */
function fakeNamer(call) {
  const block = String(call.userData).split('Chapters to name now:')[1] ?? '';
  const seqs = [...block.matchAll(/^(\d+)\. /gm)].map((match) => Number(match[1]));
  return `names:\n${seqs.map((seq) => `  - seq: ${seq}\n    name-en: Chapter ${seq}\n`).join('')}`;
}

const rowKey = (row) => `${row.format}/${row.id}`;
const outcomeOf = (row) => {
  if (row.kind === 'ooxml') return ENABLED ? 'asserted' : 'skipped(needs-nop-cli)';
  if (row.kind === 'refused') return 'refused(unsupported-format)';
  return 'asserted';
};

/**
 * The pinned table, one row per committed fixture.
 *
 * `flat` and `chapters` are facts of the fixture (heading count, family, naming
 * mode), not of the run: they are re-derived here from the adapter's own outline
 * and the native split, and every field must match exactly.
 */
const ROWS = Object.freeze([
  { format: 'docx', id: 'requirements', kind: 'ooxml', flat: false, outlineSource: 'markdown-headings', chapters: 8 },
  { format: 'pptx', id: 'crop-to-0', kind: 'ooxml', flat: false, outlineSource: 'markdown-headings', chapters: 4 },
  { format: 'xlsx', id: 'nop-file-orm', kind: 'ooxml', flat: false, outlineSource: 'markdown-headings', chapters: 5 },
  { format: 'doc', id: '47304', kind: 'converted', flat: true, outlineSource: 'ai-reconstruct-markdown', chapters: 1 },
  { format: 'xls', id: '48325', kind: 'converted', flat: false, outlineSource: 'markdown-headings', chapters: 1 },
  { format: 'ppt', id: 'text-shapes', kind: 'converted', flat: false, outlineSource: 'markdown-headings', chapters: 1 },
  { format: 'odt', id: 'character-styles', kind: 'converted', flat: false, outlineSource: 'markdown-headings', chapters: 2 },
  { format: 'ods', id: 'test-spreadsheet', kind: 'converted', flat: false, outlineSource: 'markdown-headings', chapters: 9 },
  { format: 'odp', id: 'test-presentation', kind: 'converted', flat: false, outlineSource: 'markdown-headings', chapters: 9 },
  { format: 'rtf', id: 'tracked-changes', kind: 'converted', flat: true, outlineSource: 'ai-reconstruct-markdown', chapters: 1 },
  { format: 'html', id: 'flex-layout', kind: 'refused', flat: null, outlineSource: null, chapters: null },
  { format: 'md', id: 'custom-dsl', kind: 'identity', flat: false, outlineSource: 'markdown-headings', chapters: 1 },
]);

async function fixtureIndex() {
  const manifest = await readManifest(CORPUS);
  const index = new Map();
  for (const entry of manifest.sources.filter((source) => source.fixture)) {
    const dot = entry.sourcePath.lastIndexOf('.');
    const extension = dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
    index.set(`${entry.format}/${entry.id}`, path.join(FIXTURES, entry.format, `${entry.id}.${extension}`));
  }
  return index;
}

async function makeRunDir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'structure-corpus-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** Derive one fixture's observed row through the adapter and the native split. */
async function observeRow(t, { format, id, kind }, inputPath) {
  const ctx = await makeCtx({
    providers: fakeProviders({ replies: { complete: AI_OUTLINE, namer: fakeNamer } }),
    config: CONFIG,
    input: inputPath,
  });
  await writeState(ctx.outDir, initialState({ target: 'doc', source: inputPath }));

  let refused = null;
  try {
    await prepareSource(ctx, { until: 'S3' });
  } catch (error) {
    if (!(error instanceof SourceAdapterError)) throw error;
    refused = error.code;
  }
  if (refused !== null) {
    assert.equal(kind, 'refused', `${rowKey({ format, id })}: only a refused row may be refused`);
    assert.equal(refused, 'unsupported-format');
    return { format, id, kind, flat: null, outlineSource: null, chapters: null };
  }

  const outline = parseYaml(await readFile(path.join(ctx.outDir, 'outline.yaml'), 'utf8'));
  const flat = isFlatSource({ format, entries: outline.entries, config: CONFIG });
  const aiOutlinePath = path.join(ctx.outDir, 'outline.ai.yaml');
  const outlineSource = existsSync(aiOutlinePath)
    ? parseYaml(await readFile(aiOutlinePath, 'utf8'))['outline-source']
    : outline['outline-source'];

  await s3(ctx);
  const chapters = (await readdir(path.join(ctx.outDir, 'split', 'chapters'))).filter((file) => file.endsWith('.md')).length;
  return { format, id, kind, flat, outlineSource, chapters };
}

test('the row set is exactly the 12 committed fixtures, one row each', async () => {
  const fixtures = await fixtureIndex();
  assert.equal(ROWS.length, 12);
  assert.equal(new Set(ROWS.map(rowKey)).size, 12, 'one row per fixture');
  assert.deepEqual([...fixtures.keys()].sort(), ROWS.map(rowKey).sort());
});

for (const row of ROWS) {
  test(`row ${rowKey(row)}: ${outcomeOf(row)}`, {
    skip: row.kind === 'ooxml' && !ENABLED ? 'needs-nop-cli (OFFICE_REAL_STACK=1)' : false,
  }, async (t) => {
    const inputPath = (await fixtureIndex()).get(rowKey(row));
    const observed = await observeRow(t, row, inputPath);
    t.diagnostic(`${rowKey(row)}: ${JSON.stringify(observed)}`);
    assert.deepEqual(observed, row);
  });
}
