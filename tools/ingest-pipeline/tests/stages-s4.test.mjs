// tests/stages-s4.test.mjs — S4 per-image disposition journal + crash resume (offline fakes).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdir, writeFile, readFile, readdir, rm } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { run as s4 } from '../src/core/stages/s4-images.mjs';
import { writeYamlFile, readYamlFile } from '../src/config.mjs';
import { assetIdFromLocator } from '../src/core/asset-registry.mjs';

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
      return { text: 'classification: flow\nconfidence: 0.9\nrationale: flows', usage: null };
    },
  };
}

async function makeS4Env(log, { vision = makeVision(log) } = {}) {
  const ctx = await makeCtx({
    providers: { ...fakeProviders(), vision },
    config: { models: { classifier: { confidence_floor: 0.6 }, arbiter: {} }, images: {}, pipeline: {} },
  });
  const convDir = path.join(ctx.outDir, 'conversion');
  await mkdir(convDir, { recursive: true });
  // Filler keeps each 300-char vision context local to its own reference.
  const filler = 'filler '.repeat(60);
  await writeFile(path.join(convDir, 'full.md'), `# Doc\n\n![a](doc:x/page:0/a.png)\n\n${filler}\n\n![b](doc:x/page:0/b.png)\n`);
  const assetsDir = path.join(ctx.outDir, 'images', 'assets');
  await mkdir(assetsDir, { recursive: true });
  await writeFile(path.join(assetsDir, 'img-001.png'), PNG);
  await writeFile(path.join(assetsDir, 'img-002.png'), PNG);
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

/** A scriptable vision role: classify/convert replies decided per call. */
function scriptedVision(log, { classify, convert } = {}) {
  return {
    adapter: 'fake',
    async complete(call) {
      if (call.system.includes('transcription')) {
        log.push('convert');
        if (convert) return convert(call);
        return { text: 'flowChart: converted-body', usage: null };
      }
      log.push('classify');
      return { text: (classify ? classify(call) : 'classification: flow\nconfidence: 0.9'), usage: null };
    },
  };
}

async function readWorkitem(ctx) {
  return readYamlFile(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml'));
}

test('S4: mid-run crash journals finished images; resume replays without re-burning vision calls', async () => {
  const log = [];
  const { ctx, assetsDir, journalPath, fullMdPath, registryPath } = await makeS4Env(log);

  // A directory at image 2's converted artifact path: classification succeeds, the
  // artifact write throws EISDIR, so the run dies after image 1 is journaled.
  const blocker = path.join(ctx.outDir, 'images', 'converted', `${assetIdFromLocator('doc:x/page:0/b.png')}.mmd`);
  await mkdir(blocker, { recursive: true });
  await assert.rejects(s4(ctx), /EISDIR/);
  const lines = (await readFile(journalPath, 'utf8')).trim().split('\n');
  assert.equal(lines.length, 1, 'only the finished image is journaled at crash time');
  const rec = JSON.parse(lines[0]);
  assert.equal(rec.seq, 1);
  assert.equal(rec.action, 'converted');
  assert.match(rec.replacement, /flowChart: converted-body/);

  // fix the crashed artifact path, and provide the split/ dir S3 normally creates before S4
  await rm(blocker, { recursive: true, force: true });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const before = log.length;
  await s4(ctx);

  assert.deepEqual(log.slice(before), ['classify', 'convert'], 'image 1 replayed from journal; image 2 is classified and converted');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowChart: converted-body/);
  assert.match(full, /!\[\]\(images\/assets\/img-002\.png\)/);
  await assert.rejects(readFile(journalPath), /ENOENT/, 'journal removed once S4 completes');
  const reg = await readYamlFile(registryPath);
  assert.equal(reg.stats.disposition.converted, 2);
  assert.equal(reg.stats.disposition.kept, 0);
  assert.equal(reg.stats.disposition.unclassified, 0);
  assert.equal(reg.images[0].converted.kind, 'mermaid');
  assert.ok(existsSync(path.join(ctx.outDir, reg.images[0].converted.target)), 'the converted artifact exists');
});

test('S4: trailing partial journal line is discarded; earlier lines replay', async () => {  const log = [];
  const { ctx, assetsDir, journalPath, fullMdPath, registryPath } = await makeS4Env(log);

  // complete environment: the split/ dir S3 normally creates before S4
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

  assert.deepEqual(log, ['classify', 'convert'], 'seq 1 replayed, seq 2 classified and converted live');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowChart: replayed/);
  await assert.rejects(readFile(journalPath), /ENOENT/);
  const reg = await readYamlFile(registryPath);
  assert.equal(reg.stats.disposition.converted, 2);
  assert.equal(reg.stats.disposition.kept, 0);
});

test('S4: re-split re-applies the naming table so English chapter filenames survive S4', async () => {
  const log = [];
  const { ctx, assetsDir } = await makeS4Env(log);

  // complete environment: the split/ dir S3 normally creates before S4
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

test('S4: a low-confidence answer is reviewed, not applied', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: flow\nconfidence: 0.2\nrationale: unsure'
      : 'classification: photo\nconfidence: 0.8\nrationale: photo'),
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.classification, 'flow', 'the guess is recorded');
  assert.equal(a.action, 'review');
  assert.equal(a.verification.status, 'unclassified');
  assert.equal(reg.stats.disposition.review, 1);
  assert.equal(reg.stats.disposition.converted, 0);
  assert.equal(reg.stats.disposition.kept, 1);
  assert.match(await readFile(fullMdPath, 'utf8'), /!\[\]\(images\/assets\/img-001\.png\)/, 'the source ref is kept');
  const workitem = await readWorkitem(ctx);
  assert.deepEqual(workitem.entries.map((entry) => entry.reason), ['low-confidence']);
  assert.equal(workitem.entries[0].kind, 'triage');
});

test('S4: an export failure is a pipeline review item and leaves the entry untouched', async () => {
  const log = [];
  const { ctx, assetsDir, registryPath } = await makeS4Env(log);
  await rm(path.join(assetsDir, 'img-001.png'));
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.action, null, 'the export-failure path never dispositions the entry');
  assert.equal(a.verification.status, 'extracted');
  const workitem = await readWorkitem(ctx);
  const item = workitem.entries.find((entry) => entry.reason === 'export-failed');
  assert.deepEqual(item, {
    assetId: assetIdFromLocator('doc:x/page:0/a.png'),
    file: 'doc:x/page:0/a.png',
    guess: null,
    confidence: null,
    reason: 'export-failed',
    kind: 'pipeline',
  });
});

test('S4: a failed textification downgrades to kept with a pipeline item and no dangling converted', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: flow\nconfidence: 0.9\nrationale: flow'
      : 'classification: photo\nconfidence: 0.9\nrationale: photo'),
    convert: () => { throw new Error('convert exploded'); },
  });
  const { ctx, registryPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.action, 'kept');
  assert.equal(a.converted, null, 'never left with a dangling converted');
  assert.equal(a.verification.status, 'kept');
  assert.match(a.verification.notes, /textify failed/);
  assert.equal(existsSync(path.join(ctx.outDir, 'images', 'converted', `${a.assetId}.mmd`)), false);
  const workitem = await readWorkitem(ctx);
  const item = workitem.entries.find((entry) => entry.reason === 'textify-failed');
  assert.equal(item.kind, 'pipeline');
  assert.equal(item.guess, null);
  assert.equal(item.confidence, null);
});

test('S4: stale converted artifacts are reconciled against the current classifications', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  const aId = assetIdFromLocator('doc:x/page:0/a.png');
  await mkdir(path.join(ctx.outDir, 'images', 'converted'), { recursive: true });
  const stale = path.join(ctx.outDir, 'images', 'converted', `${aId}.png`);
  await writeFile(stale, 'stale wrong-extension artifact');
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  assert.equal(existsSync(stale), false, 'the wrong-extension file is removed');
  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.converted.target, `images/converted/${aId}.mmd`);
  assert.ok(existsSync(path.join(ctx.outDir, a.converted.target)), 'the expected artifact exists');
});

test('S4: a second run preserves the full entry including converted and is byte-stable', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);
  const firstText = await readFile(registryPath, 'utf8');
  const first = await readYamlFile(registryPath);
  assert.equal(first.images.length, 2);
  assert.ok(first.images.every((image) => image.converted?.target), 'non-vacuity: converted entries exist');
  const calls = log.length;

  await s4(ctx);

  const secondText = await readFile(registryPath, 'utf8');
  const second = await readYamlFile(registryPath);
  assert.equal(secondText, firstText, 'the second run is byte-stable');
  assert.deepEqual(second.images, first.images, 'the full entry (including converted) is preserved');
  assert.equal(log.length, calls, 'no second vision pass for settled entries');
  assert.deepEqual(second.stats.disposition, first.stats.disposition);
});
