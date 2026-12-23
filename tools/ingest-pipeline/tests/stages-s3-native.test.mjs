// tests/stages-s3-native.test.mjs — page-less S3 split for markdown-native sources.
//
// Native mode is driven by state.yaml (`source-format`), never by the extension or
// the presence of page anchors. Every fixture here builds its state with
// initialState + writeState (readState validates every stage entry), and a
// deliberately malformed outline.yaml proves native mode never reads it.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { initialState, markDone, markSkipped, writeState } from '../src/core/state.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import {
  NATIVE_SPLIT_POLICY,
  SOURCE_SPLIT_ERROR_CODES,
  SourceSplitError,
  nativeSplitArgs,
  run as s3,
  splitArgsFor,
  writeChapterSidecars,
} from '../src/core/stages/s3-split.mjs';

const MALFORMED_OUTLINE = 'entries: [unclosed\n  - title: never parsed\n';

/**
 * One native workdir: canonical full.md, a valid state.yaml pinned to S0-S2, and
 * (by default) an outline.yaml that would throw if any code read it.
 */
async function nativeCtx(t, {
  format = 'docx',
  markdown = '# Alpha\n\nbody\n',
  split = {},
  naming = {},
  target = 'doc',
  outline = MALFORMED_OUTLINE,
  providers = fakeProviders(),
} = {}) {
  const ctx = await makeCtx({
    providers,
    config: { models: { classifier: {}, arbiter: {} }, images: {}, pipeline: { split, naming } },
    input: `source.${format}`,
  });
  ctx.target = target;
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), markdown, 'utf8');
  if (outline !== null) await writeFile(path.join(ctx.outDir, 'outline.yaml'), outline, 'utf8');
  const state = initialState({ target, source: ctx.input });
  state['source-format'] = format;
  markDone(state, 'S0-structure-source');
  markSkipped(state, 'S1-classify', 'non-PDF source: structure comes from converted headings');
  markDone(state, 'S2-convert');
  await writeState(ctx.outDir, state);
  return ctx;
}

async function chapterFiles(ctx) {
  return (await readdir(path.join(ctx.outDir, 'split', 'chapters'))).filter((f) => f.endsWith('.md')).sort();
}

test('native prose splits at max-level, ignoring the global level/levels', async (t) => {
  const markdown = [
    '# Alpha', 'alpha body',
    '## Beta', 'beta body',
    '### Gamma', 'gamma body',
    '# Delta', 'delta body', '',
  ].join('\n');
  // The global level (3) was tuned for the PDF headingize path; native prose must
  // cut at the shallowest heading <= max-level (1), not at level 3.
  const ctx = await nativeCtx(t, { markdown, split: { level: 3, 'max-level': 2 } });
  assert.deepEqual(await s3(ctx), {});
  assert.deepEqual(await chapterFiles(ctx), ['001-alpha.md', '002-delta.md']);
  assert.equal((await readYamlFile(path.join(ctx.outDir, 'split', 'chapters', '001-alpha.yaml'))).source.pages, null);
});

test('native prose honors an explicit target-override level', async (t) => {
  const markdown = ['# Alpha', 'a', '## Beta', 'b', '### Gamma', 'c', '# Delta', 'd', '## Epsilon', 'e', ''].join('\n');
  const base = await nativeCtx(t, { markdown, split: { level: 3, 'max-level': 5 } });
  await s3(base);
  assert.deepEqual(await chapterFiles(base), ['001-alpha.md', '002-delta.md'], 'without an override the shallowest heading wins');

  const overridden = await nativeCtx(t, {
    markdown,
    split: { level: 3, 'max-level': 5, 'target-overrides': { doc: { level: 2 } } },
  });
  await s3(overridden);
  // --level 2 cuts only at level-2 headings; content before the first one is the preamble.
  assert.deepEqual(await chapterFiles(overridden), ['001-preamble.md', '002-beta.md', '003-epsilon.md']);
});

test('native spreadsheets split at level 1 and presentations at level 2', async (t) => {
  const sheet = ['# Sheet One', 'row', '## Column Group', 'cell', '# Sheet Two', 'row 2', ''].join('\n');
  const xlsx = await nativeCtx(t, { format: 'xlsx', markdown: sheet });
  await s3(xlsx);
  assert.deepEqual(await chapterFiles(xlsx), ['001-sheet-one.md', '002-sheet-two.md'], 'sheets are level-1 chapters');

  const slides = ['# Deck Title', 'intro', '## Slide 1', 'body 1', '## Slide 2', 'body 2', ''].join('\n');
  const pptx = await nativeCtx(t, { format: 'pptx', markdown: slides });
  await s3(pptx);
  const files = await chapterFiles(pptx);
  assert.equal(files.length, 3, 'a preamble for the deck title plus one chapter per slide');
  assert.match(files[1], /slide-1/);
  assert.match(files[2], /slide-2/);
});

test('native mode is deterministic and never writes full-stripped.md', async (t) => {
  const ctx = await nativeCtx(t, {
    markdown: ['# One', 'a', '## Sub', 'b', '# Two', 'c', ''].join('\n'),
  });
  await s3(ctx);
  const first = new Map();
  for (const file of await chapterFiles(ctx)) {
    first.set(file, await readFile(path.join(ctx.outDir, 'split', 'chapters', file), 'utf8'));
  }
  await s3(ctx);
  const second = new Map();
  for (const file of await chapterFiles(ctx)) {
    second.set(file, await readFile(path.join(ctx.outDir, 'split', 'chapters', file), 'utf8'));
  }
  assert.deepEqual([...second.keys()], [...first.keys()], 'same chapter files');
  for (const [file, text] of first) assert.equal(second.get(file), text, `${file} is byte-identical`);
  assert.equal(await readFile(path.join(ctx.outDir, 'split', 'full-stripped.md'), 'utf8').catch(() => null), null);
});

test('an empty native document fails with empty-source before split-chapters', async (t) => {
  for (const markdown of ['', '   \n\n\t\n']) {
    const ctx = await nativeCtx(t, { markdown });
    await assert.rejects(s3(ctx), (error) => {
      assert.ok(error instanceof SourceSplitError, `expected SourceSplitError, got ${error?.name}`);
      assert.equal(error.code, 'empty-source');
      return true;
    });
    assert.equal(await readdir(ctx.outDir).then((names) => names.includes('split')), false, 'no split directory');
  }
});

test('an unknown source-format refuses source-format-invalid', async (t) => {
  const ctx = await nativeCtx(t, { format: 'html' });
  await assert.rejects(s3(ctx), (error) => {
    assert.ok(error instanceof SourceSplitError, `expected SourceSplitError, got ${error?.name}`);
    assert.equal(error.code, 'source-format-invalid');
    return true;
  });
});

test('a PDF state takes the existing path even when other rules would say native', async (t) => {
  const ctx = await nativeCtx(t, {
    format: 'pdf',
    markdown: '<a id="pdf-page-1"></a>\n# Title\n\nbody\n',
    outline: null,
  });
  await s3(ctx);
  const splitDir = path.join(ctx.outDir, 'split');
  assert.ok((await readdir(splitDir)).includes('full-stripped.md'), 'the PDF path writes full-stripped.md');
});

test('sidecar pages: native records null even with page anchors; the PDF path keeps the range', async (t) => {
  const ctx = await nativeCtx(t, {});
  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chaptersDir, { recursive: true });
  await writeFile(
    path.join(chaptersDir, '001-chapter.md'),
    '---\ntitle: "Chapter"\nsource: x.md\npages: 3-4\nsha256: "abc123"\n---\n<a id="pdf-page-3"></a>\nbody\n',
    'utf8',
  );

  await writeChapterSidecars(ctx, { pages: false });
  assert.equal((await readYamlFile(path.join(chaptersDir, '001-chapter.yaml'))).source.pages, null);

  await writeChapterSidecars(ctx);
  assert.deepEqual((await readYamlFile(path.join(chaptersDir, '001-chapter.yaml'))).source.pages, [3, 4]);
});

test('splitArgsFor: PDF keeps headingize/outline/full-stripped, native drops them', () => {
  const pdf = splitArgsFor({
    mode: 'pdf',
    outlineEntries: 2,
    names: true,
    split: { level: 3, 'max-level': 5, 'max-lines': 800 },
    input: 'split/full-stripped.md',
    outDir: 'split',
    outlinePath: 'outline.yaml',
    namesPath: 'chapter-names.yaml',
  });
  assert.deepEqual(pdf, [
    '--in', 'split/full-stripped.md', '--out', 'split', '--headingize',
    '--outline', 'outline.yaml', '--names', 'chapter-names.yaml',
    '--level', '3', '--max-level', '5', '--max-lines', '800',
  ]);
  assert.deepEqual(
    splitArgsFor({ mode: 'pdf', outlineEntries: 0, input: 'split/full-stripped.md', outDir: 'split' }),
    ['--in', 'split/full-stripped.md', '--out', 'split', '--headingize'],
  );

  const native = splitArgsFor({
    mode: 'native',
    format: 'docx',
    split: { level: 9, 'max-level': 4, 'max-lines': 100 },
    input: 'conversion/full.md',
    outDir: 'split',
  });
  assert.deepEqual(native, ['--in', 'conversion/full.md', '--out', 'split', '--max-level', '4', '--max-lines', '100']);
  assert.equal(native.includes('--headingize'), false);
  assert.equal(native.includes('--outline'), false);
});

test('nativeSplitArgs: one recorded policy per family', () => {
  assert.deepEqual(Object.keys(NATIVE_SPLIT_POLICY).sort(), ['presentation', 'prose', 'spreadsheet']);
  assert.deepEqual(SOURCE_SPLIT_ERROR_CODES, ['empty-source', 'source-format-invalid']);
  for (const format of ['xlsx', 'xls', 'ods']) assert.deepEqual(nativeSplitArgs({ format }), ['--level', '1'], format);
  for (const format of ['pptx', 'odp', 'ppt']) assert.deepEqual(nativeSplitArgs({ format }), ['--level', '2'], format);
  assert.deepEqual(nativeSplitArgs({ format: 'docx', split: { 'max-level': 5 } }), ['--max-level', '5']);
  assert.deepEqual(nativeSplitArgs({ format: 'md', split: { level: 3, 'max-level': 5 } }), ['--max-level', '5'], 'global level ignored');
  assert.deepEqual(nativeSplitArgs({ format: 'md', split: { level: 3 }, override: { level: 2 } }), ['--level', '2'], 'override wins');
  assert.deepEqual(
    nativeSplitArgs({ format: 'rtf', split: { 'max-lines': 800, 'max-bytes': 60000 } }),
    ['--max-lines', '800', '--max-bytes', '60000'],
    'max-lines/max-bytes apply to every family',
  );
  assert.throws(() => nativeSplitArgs({ format: 'pdf' }), (error) => error instanceof SourceSplitError && error.code === 'source-format-invalid');
});

// Regression guard for the existing native namer coverage (first added with the
// native split): naming keeps its two-pass contract for a flat source and the
// sidecars stay page-less while the naming table is consumed.
test('regression: a fake namer produces chapter-names.yaml and the second pass consumes it (flat source)', async (t) => {
  const ctx = await nativeCtx(t, {
    markdown: '# 第一章 概述\n\nbody\n',
    naming: { enabled: true, mode: 'nonascii', glossary: false },
    providers: fakeProviders({ replies: { namer: 'names:\n  - seq: 1\n    name-en: Overview\n' } }),
  });
  await s3(ctx);
  const names = await readYamlFile(path.join(ctx.outDir, 'chapter-names.yaml'));
  assert.equal(names.entries[0]['name-en'], 'Overview');
  assert.deepEqual(await chapterFiles(ctx), ['001-overview.md'], 'the second pass consumed the naming table');
  const sidecar = await readYamlFile(path.join(ctx.outDir, 'split', 'chapters', '001-overview.yaml'));
  assert.equal(sidecar['name-en'], 'Overview');
  assert.equal(sidecar.source.pages, null, 'a flat source records null pages');
});
