// tests/stages-s4.test.mjs — S4 per-image disposition journal + crash resume (offline fakes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { run as s4 } from '../src/core/stages/s4-images.mjs';
import { writeYamlFile, readYamlFile } from '../src/config.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// fake vision role: classify replies keyed by the locator in the rendered context;
// the convert call is recognized by its transcription-specialist system prompt.
function makeVision(log) {
  return {
    adapter: 'fake',
    async complete(call) {
      if (call.system.includes('transcription')) {
        log.push('convert');
        return { text: 'flowChart: converted-body', usage: null };
      }
      log.push('classify');
      const reply = call.userData.includes('/a.png')
        ? 'classification: flow\nconfidence: 0.9\nrationale: flows'
        : 'classification: photo\nconfidence: 0.8\nrationale: photo';
      return { text: reply, usage: null };
    },
  };
}

async function makeS4Env(log) {
  const ctx = await makeCtx({
    providers: { ...fakeProviders(), vision: makeVision(log) },
    config: { models: { classifier: { confidence_floor: 0.6 }, arbiter: {} }, images: {}, pipeline: {} },
  });
  const convDir = path.join(ctx.outDir, 'conversion');
  await mkdir(convDir, { recursive: true });
  await writeFile(path.join(convDir, 'full.md'), '# Doc\n\n![a](doc:x/page:0/a.png)\n\n![b](doc:x/page:0/b.png)\n');
  const assetsDir = path.join(ctx.outDir, 'images', 'assets');
  await mkdir(assetsDir, { recursive: true });
  await writeFile(path.join(assetsDir, 'img-001.png'), PNG);
  // directory masquerading as the crop: pass-1 access() succeeds, pass-2 readFile throws —
  // the crash vehicle that kills the run after image 1 is fully dispositioned
  await mkdir(path.join(assetsDir, 'img-002.png'));
  // Producer and consumer share one committed fixture: S4 consumes the S2 sample.
  const sample = await readYamlFile(path.join(import.meta.dirname, 'fixtures', 's2-image-registry.yaml'));
  const images = sample.images.filter((image) => /\/(?:a|b)\.png$/.test(image.file));
  assert.equal(images.length, 2, 'the S2 sample carries the two locators this test drives');
  await writeYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'), { ...sample, images });
  return {
    ctx,
    assetsDir,
    journalPath: path.join(ctx.outDir, 'images', '.s4-journal.jsonl'),
    fullMdPath: path.join(convDir, 'full.md'),
    registryPath: path.join(ctx.outDir, 'images', 'image-registry.yaml'),
  };
}

test('S4: mid-run crash journals finished images; resume replays without re-burning vision calls', async () => {
  const log = [];
  const { ctx, assetsDir, journalPath, fullMdPath, registryPath } = await makeS4Env(log);

  await assert.rejects(s4(ctx), /EISDIR/);
  const lines = (await readFile(journalPath, 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1, 'only the finished image is journaled at crash time');
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.seq, 1);
  assert.equal(rec.action, 'converted');
  assert.match(rec.replacement, /flowChart: converted-body/);

  // fix the crashed asset, and provide the split/ dir S3 normally creates before S4
  await rm(path.join(assetsDir, 'img-002.png'), { recursive: true });
  await writeFile(path.join(assetsDir, 'img-002.png'), PNG);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const before = log.length;
  await s4(ctx);

  assert.deepEqual(log.slice(before), ['classify'], 'image 1 replayed from journal; image 2 photo needs no convert');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowChart: converted-body/);
  assert.match(full, /!\[\]\(images\/assets\/img-002\.png\)/);
  await assert.rejects(readFile(journalPath), /ENOENT/, 'journal removed once S4 completes');
  const reg = await readYamlFile(registryPath);
  assert.equal(reg.stats.disposition.converted, 1);
  assert.equal(reg.stats.disposition.kept, 1);
  assert.equal(reg.stats.disposition.unclassified, 0);
  assert.equal(reg.images[0].converted.kind, 'mermaid');
});

test('S4: trailing partial journal line is discarded; earlier lines replay', async () => {  const log = [];
  const { ctx, assetsDir, journalPath, fullMdPath, registryPath } = await makeS4Env(log);

  // complete environment: replace the crash-vehicle directory, provide split/
  await rm(path.join(assetsDir, 'img-002.png'), { recursive: true });
  await writeFile(path.join(assetsDir, 'img-002.png'), PNG);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  const good = {
    seq: 1,
    classification: 'flow',
    confidence: 0.9,
    rationale: 'r',
    action: 'converted',
    replacement: 'flowChart: replayed',
    refPath: 'images/assets/img-001.png',
    converted: { kind: 'mermaid', target: 'images/assets/img-001.png' },
  };
  await writeFile(journalPath, `${JSON.stringify(good)}\n{"seq":2,"class`);

  await s4(ctx);

  assert.deepEqual(log, ['classify'], 'seq 1 replayed, seq 2 classified live (photo, no convert)');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowChart: replayed/);
  await assert.rejects(readFile(journalPath), /ENOENT/);
  const reg = await readYamlFile(registryPath);
  assert.equal(reg.stats.disposition.converted, 1);
  assert.equal(reg.stats.disposition.kept, 1);
});

test('S4: re-split re-applies the naming table so English chapter filenames survive S4', async () => {
  const log = [];
  const { ctx, assetsDir } = await makeS4Env(log);

  // complete environment: replace the crash-vehicle directory, provide split/
  await rm(path.join(assetsDir, 'img-002.png'), { recursive: true });
  await writeFile(path.join(assetsDir, 'img-002.png'), PNG);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  await writeYamlFile(path.join(ctx.outDir, 'chapter-names.yaml'), {
    version: 1,
    status: 'complete',
    entries: [{ seq: 1, title: '(preamble)', 'name-en': 'Document', slug: 'document' }],
  });

  await s4(ctx);

  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  const files = (await readdir(chaptersDir)).filter((f) => f.endsWith('.md')).sort();
  assert.deepEqual(files, ['001-document.md'], 'pass-3 re-split consumes the naming table');
  const side = await readYamlFile(path.join(chaptersDir, '001-document.yaml'));
  assert.equal(side['name-en'], 'Document');
  assert.equal(side.slug, 'document');
});
