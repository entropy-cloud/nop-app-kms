// tests/stages-s0-auto.test.mjs — S0 structure-source routing (auto mode) with fake providers.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { run as s0 } from '../src/core/stages/s0-structure-source.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { buildPdf } from './helpers/build-pdf.mjs';
import { writeFile } from 'node:fs/promises';

async function fixturePdf() {
  // 12 pages: TOC candidates on page 2 — inside headingize's front-20% window (feasible)
  const pages = [
    { text: 'Title' },
    { text: 'Contents\n' + '1. Alpha.......3\n2. Beta........4\n3. Gamma.......4' },
    { text: '1. Alpha body' },
    { text: '2. Beta body' },
    ...Array.from({ length: 8 }, (_, i) => ({ text: `filler ${i + 5}` })),
  ];
  const pdf = buildPdf({ pages, outline: [] }); // no PDF outline
  const p = path.join('/tmp', `ap-s0auto-${Date.now()}.pdf`);
  await writeFile(p, pdf);
  return p;
}

function ctxWith({ decisions, replies, onCall }, source = 'auto') {
  return makeCtx({
    providers: fakeProviders({ decisions, replies, onCall }),
    config: {
      models: { classifier: {}, arbiter: {} },
      pipeline: { structure: { source, 'reconstruct-first-pages': 4, 'reconstruct-page-chars': 500 } },
      images: {},
    },
  });
}

const AI_OUTLINE_YAML = '```yaml\nentries:\n  - title: "1. Alpha"\n    depth: 1\n    page: 3\n  - title: "2. Beta"\n    depth: 1\n    page: 4\n```';

test('S0 auto: empty outline + ai-reconstruct route -> outline rebuilt from generative output', async () => {
  const pdfPath = await fixturePdf();
  const calls = [];
  const ctx = await ctxWith({
    decisions: [{ answers: { q_structure_source: { choice: 'ai-reconstruct', confidence: 0.8 } } }],
    replies: { complete: AI_OUTLINE_YAML },
    onCall: (name, call) => { if (name === 'summarizer.complete') calls.push(call); },
  });
  ctx.input = pdfPath;
  const res = await s0(ctx);
  assert.deepEqual(res, {});
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.equal(outline['outline-source'], 'ai-reconstruct');
  assert.equal(outline.entries.length, 2);
  assert.deepEqual(outline.entries[0], { title: '1. Alpha', depth: 1, page: 3, 'page-end': 4 });
  const dec = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S0-structure-source.yaml'));
  assert.equal(dec.detail.route, 'ai-reconstruct');
  assert.equal(dec.detail['reconstructed-entries'], 2);
  // The shared prompt is rendered with the PDF page hint; the page-mode validator keeps pages.
  assert.equal(calls.length, 1);
  assert.match(calls[0].userData, /Page hint: page numbers are authoritative; order by page/);
  assert.match(calls[0].userData, /--- page 1 ---/);
});

test('S0 auto: pdf page mode still clamps pages and drops page-less entries', async () => {
  const pdfPath = await fixturePdf();
  const ctx = await ctxWith({
    decisions: [{ answers: { q_structure_source: { choice: 'ai-reconstruct', confidence: 0.8 } } }],
    replies: {
      complete: '```yaml\nentries:\n  - title: "Clamped"\n    depth: 1\n    page: 999\n  - title: "No page"\n    depth: 2\n```',
    },
  });
  ctx.input = pdfPath;
  await s0(ctx);
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.deepEqual(outline.entries.map((e) => [e.title, e.page]), [['Clamped', 12]], 'clamped to numPages, page-less dropped');
});

test('S0 auto: toc-regex route keeps entries empty (no generative call), S3 fallback applies downstream', async () => {
  const pdfPath = await fixturePdf();
  let genCalls = 0;
  const ctx = await ctxWith({
    decisions: [{ answers: { q_structure_source: { choice: 'toc-regex', confidence: 0.7 } } }],
    replies: { complete: () => { genCalls++; return AI_OUTLINE_YAML; } },
  });
  ctx.input = pdfPath;
  await s0(ctx);
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.equal(outline['outline-source'], 'pdf-outline');
  assert.equal(outline.entries.length, 0);
  assert.equal(genCalls, 0, 'no reconstruction call on toc-regex route');
  const dec = await readYamlFile(path.join(ctx.outDir, 'decisions', 'S0-structure-source.yaml'));
  assert.equal(dec.detail.route, 'toc-regex');
});

test('S0 auto: chunk route and junk reconstruction both degrade to empty outline', async () => {
  const pdfPath = await fixturePdf();
  const ctx = await ctxWith({
    decisions: [{ answers: { q_structure_source: { choice: 'chunk', confidence: 0.6 } } }],
    replies: { complete: 'entries: []' },
  });
  ctx.input = pdfPath;
  await s0(ctx);
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.equal(outline.entries.length, 0);

  // junk reconstruction output -> degrades to zero entries (honest "no visible structure")
  const ctx2 = await ctxWith({
    decisions: [{ answers: { q_structure_source: { choice: 'ai-reconstruct', confidence: 0.8 } } }],
    replies: { complete: 'I cannot see any structure.' },
  });
  ctx2.input = pdfPath;
  await s0(ctx2);
  const o2 = await readYamlFile(path.join(ctx2.outDir, 'outline.yaml'));
  assert.equal(o2.entries.length, 0);
  const dec2 = await readYamlFile(path.join(ctx2.outDir, 'decisions', 'S0-structure-source.yaml'));
  assert.equal(dec2.detail['reconstructed-entries'], 0);
  // pinned toc-regex mode never calls the decision model
  const ctx3 = await ctxWith({ replies: { complete: AI_OUTLINE_YAML } }, 'toc-regex');
  ctx3.input = pdfPath;
  await s0(ctx3);
  const o3 = await readYamlFile(path.join(ctx3.outDir, 'outline.yaml'));
  assert.equal(o3.entries.length, 0);
});

test('S0: non-empty pdf outline short-circuits auto mode (no decision, no reconstruction)', async () => {
  const pdf = buildPdf({
    pages: [{ text: 'a' }, { text: 'b' }],
    outline: [{ title: 'Only Chapter', page: 1 }],
  });
  const p = path.join('/tmp', `ap-s0auto-b-${Date.now()}.pdf`);
  await writeFile(p, pdf);
  let decided = 0;
  const ctx = await ctxWith({
    decisions: () => { decided++; return { answers: { q_structure_source: { choice: 'chunk' } } }; },
    replies: { complete: AI_OUTLINE_YAML },
  });
  ctx.input = p;
  await s0(ctx);
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.equal(outline['outline-source'], 'pdf-outline');
  assert.equal(outline.entries.length, 1);
  assert.equal(decided, 0);
});
