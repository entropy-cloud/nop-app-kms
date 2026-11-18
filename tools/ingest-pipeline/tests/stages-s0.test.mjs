// tests/stages-s0.test.mjs — S0 outline extraction + TOC crosscheck on a generated fixture PDF.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { buildPdf } from './helpers/build-pdf.mjs';
import { makeCtx } from './helpers/ctx.mjs';
import { run as s0 } from '../src/core/stages/s0-structure-source.mjs';
import { readYamlFile } from '../src/config.mjs';

test('S0: entries match outline (title/depth/page/page-end), stats computed, no crosscheck workitem', async () => {
  const pdf = buildPdf({
    pages: [
      { text: 'Title Page' },
      { text: '1. Introduction ....... 3\n2. Usage ............ 4' },
      { text: '1. Introduction body text here' },
      { text: '2. Usage body text here' },
    ],
    outline: [
      { title: 'Doc Title', page: 1 },
      { title: 'Contents', page: 2 },
      { title: '1. Introduction', page: 3 },
      { title: '2. Usage', page: 4 },
    ],
  });
  const { writeFile } = await import('node:fs/promises');
  const pdfPath = path.join('/tmp', `ap-s0-${Date.now()}.pdf`);
  await writeFile(pdfPath, pdf);

  const ctx = await makeCtx({ input: pdfPath });
  const res = await s0(ctx);
  assert.deepEqual(res, {});

  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.equal(outline['total-pages'], 4);
  assert.equal(outline.entries.length, 4);
  assert.deepEqual(
    outline.entries.map((e) => [e.title, e.depth, e.page, e['page-end']]),
    [
      ['Doc Title', 1, 1, 2],
      ['Contents', 1, 2, 3],
      ['1. Introduction', 1, 3, 4],
      ['2. Usage', 1, 4, 4],
    ],
  );
  assert.equal(outline.stats.entries, 4);
  assert.equal(outline.stats['unresolved-pages'], 0);
  assert.deepEqual(await import('../src/core/artifacts.mjs').then((m) => m.readWorkitems(ctx.outDir)), []);

  // text extraction sanity: S1 samples must be non-empty
  const { loadPdf, pageText } = await import('../src/core/pdfio.mjs');
  const { doc } = await loadPdf(pdfPath);
  assert.match(await pageText(doc, 3), /Introduction body text/);
});

test('S0: TOC/outline ratio mismatch writes S0-crosscheck workitem', async () => {
  // no TOC-looking text anywhere -> tocLines 0 vs outline 4 -> ratio 0 < 0.5 -> mismatch
  const pdf = buildPdf({
    pages: [{ text: 'a' }, { text: 'b' }, { text: 'c' }, { text: 'd' }],
    outline: [
      { title: 'Alpha', page: 1 },
      { title: 'Beta', page: 2 },
      { title: 'Gamma', page: 3 },
      { title: 'Delta', page: 4 },
    ],
  });
  const { writeFile } = await import('node:fs/promises');
  const pdfPath = path.join('/tmp', `ap-s0b-${Date.now()}.pdf`);
  await writeFile(pdfPath, pdf);
  const ctx = await makeCtx({ input: pdfPath });
  await s0(ctx);
  const wis = await import('../src/core/artifacts.mjs').then((m) => m.readWorkitems(ctx.outDir));
  assert.ok(wis.includes('S0-crosscheck.yaml'), `workitems: ${wis.join(',')}`);
});
