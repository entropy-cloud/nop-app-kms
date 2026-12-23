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
import { ProviderError } from '../src/core/providers.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

// Valid answers for the fake expression synthesizers.
const VALID_FLOW = 'flowchart TD\n  A[Start] --> B[End]';
const INVALID_FLOW = 'flowchart TD\n  A --> B\n  B --> ';
const VALID_MINDMAP = 'mindmap\n  root((root))\n    A';
const VALID_ASCII = '┌────────┐\n│ READY  │\n└────────┘';
const INVALID_ASCII = '┌──┐'; // one line: rejected by the ASCII validator
const VALID_TABLE = '<table><tbody><tr><td>cell</td></tr></tbody></table>';

const isMermaidRepair = (call) => call.system.includes('repair Mermaid');
const isMermaidSynthesize = (call) => call.system.includes('Mermaid diagram author');
const isAscii = (call) => call.system.includes('monospace text');
const isHtmlTable = (call) => call.system.includes('inline HTML');
const isClassify = (call) => call.system.includes('image classifier');

// fake vision role: classify replies keyed by the locator in the rendered context;
// convert classes walk the expression tree Mermaid > ASCII > HTML.
function makeVision(log) {
  return {
    adapter: 'fake',
    async complete(call) {
      if (isMermaidRepair(call)) {
        log.push('mermaid-repair');
        return { text: VALID_FLOW, usage: null };
      }
      if (isMermaidSynthesize(call)) {
        log.push('mermaid-synthesize');
        return { text: VALID_FLOW, usage: null };
      }
      if (isAscii(call)) {
        log.push('ascii');
        return { text: INVALID_ASCII, usage: null };
      }
      if (isHtmlTable(call)) {
        log.push('html-table');
        return { text: VALID_TABLE, usage: null };
      }
      assert.ok(isClassify(call), `unexpected vision call: ${call.system}`);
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

/**
 * A scriptable vision role: each call kind is decided per call. ASCII defaults to
 * an invalid answer and HTML to a valid table, so a table reaches its last
 * fallback unless a test scripts otherwise.
 */
function scriptedVision(log, { classify, synthesize, repair, ascii, htmlTable } = {}) {
  return {
    adapter: 'fake',
    async complete(call) {
      if (isMermaidRepair(call)) {
        log.push('mermaid-repair');
        return { text: repair ? repair(call) : VALID_FLOW, usage: null };
      }
      if (isMermaidSynthesize(call)) {
        log.push('mermaid-synthesize');
        return { text: synthesize ? synthesize(call) : VALID_FLOW, usage: null };
      }
      if (isAscii(call)) {
        log.push('ascii');
        return { text: ascii ? ascii(call) : INVALID_ASCII, usage: null };
      }
      if (isHtmlTable(call)) {
        log.push('html-table');
        return { text: htmlTable ? htmlTable(call) : VALID_TABLE, usage: null };
      }
      assert.ok(isClassify(call), `unexpected vision call: ${call.system}`);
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
  assert.match(rec.replacement, /flowchart TD/);

  // fix the crashed artifact path, and provide the split/ dir S3 normally creates before S4
  await rm(blocker, { recursive: true, force: true });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const before = log.length;
  await s4(ctx);

  assert.deepEqual(log.slice(before), ['classify', 'mermaid-synthesize'], 'image 1 replayed from journal; image 2 is classified and synthesized');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowchart TD/);
  assert.match(full, /\[source image\]\(images\/assets\/img-002\.png\)/);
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
    replacement: VALID_FLOW,
    refPath: 'images/assets/img-001.png',
    converted: { kind: 'mermaid', target: `images/converted/${assetIdFromLocator('doc:x/page:0/a.png')}.mmd` },
    // A legacy journal line carried one `review`; the reader treats it as `[review]`.
    review: {
      assetId: assetIdFromLocator('doc:x/page:0/a.png'),
      file: 'images/assets/img-001.png',
      guess: 'flow',
      confidence: 0.9,
      reason: 'low-confidence',
      kind: 'triage',
    },
  };
  await writeFile(journalPath, `${JSON.stringify(good)}\n{"seq":2,"class`);

  await s4(ctx);

  assert.deepEqual(log, ['classify', 'mermaid-synthesize'], 'seq 1 replayed, seq 2 classified and synthesized live');
  const full = await readFile(fullMdPath, 'utf8');
  assert.match(full, /flowchart TD/);
  await assert.rejects(readFile(journalPath), /ENOENT/);
  const reg = await readYamlFile(registryPath);
  assert.equal(reg.stats.disposition.converted, 2);
  assert.equal(reg.stats.disposition.kept, 0);
  const workitem = await readWorkitem(ctx);
  assert.deepEqual(workitem.entries.map((entry) => entry.reason), ['low-confidence'], 'the legacy review is replayed');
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

test('S4: an all-failed expression downgrades to kept with one pipeline item and no dangling converted', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      // A long rationale must never truncate the attempt summary away.
      ? `classification: table\nconfidence: 0.9\nrationale: ${'table '.repeat(50)}`
      : 'classification: photo\nconfidence: 0.9\nrationale: photo'),
    htmlTable: () => { throw new ProviderError('conn', 'vision endpoint down'); },
  });
  const { ctx, registryPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.action, 'kept');
  assert.equal(a.converted, null, 'never left with a dangling converted');
  assert.equal(a.verification.status, 'kept');
  assert.ok(
    a.verification.notes.endsWith('expression: image; attempts: mermaid-failed,ascii-failed,html-failed,image-kept'),
    `the attempt summary survives a long rationale: ${a.verification.notes}`,
  );
  assert.ok(a.verification.notes.length <= 200);
  assert.equal(existsSync(path.join(ctx.outDir, 'images', 'converted', `${a.assetId}.html`)), false);
  const workitem = await readWorkitem(ctx);
  const item = workitem.entries.find((entry) => entry.reason === 'expression-failed');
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

// --- Mermaid synthesis integration ---------------------------------------

test('S4: a flow is synthesized to validated Mermaid; the .mmd is the parsed payload', async () => {
  const log = [];
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  for (const image of reg.images) {
    assert.equal(image.action, 'converted');
    assert.deepEqual(image.converted, { kind: 'mermaid', target: `images/converted/${image.assetId}.mmd` });
    const artifact = await readFile(path.join(ctx.outDir, image.converted.target), 'utf8');
    assert.equal(artifact, VALID_FLOW, 'the artifact is the exact validated payload');
    assert.ok(artifact.startsWith('flowchart TD'), 'the artifact starts with the type keyword');
  }
  assert.match(await readFile(fullMdPath, 'utf8'), /flowchart TD/);
  assert.equal(existsSync(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml')), false, 'no review item for a valid diagram');
});

test('S4: an invalid first answer is repaired once and the repaired code is written', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: flow\nconfidence: 0.9'
      : 'classification: photo\nconfidence: 0.9'),
    synthesize: () => INVALID_FLOW,
    repair: () => VALID_FLOW,
  });
  const { ctx, registryPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  assert.equal(log.filter((line) => line === 'mermaid-synthesize').length, 1);
  assert.equal(log.filter((line) => line === 'mermaid-repair').length, 1);
  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.converted.kind, 'mermaid');
  assert.equal(await readFile(path.join(ctx.outDir, a.converted.target), 'utf8'), VALID_FLOW);
});

test('S4: a still-invalid flow is kept with a pipeline item; resume replays it without vision', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: () => 'classification: flow\nconfidence: 0.9',
    synthesize: (call) => {
      // Image a finishes (and journals a failure); image b crashes the run after that.
      if (call.userData.includes('b.png')) throw new Error('synthesis exploded');
      return INVALID_FLOW;
    },
    repair: () => INVALID_FLOW,
    htmlTable: () => '<table><tr><td style="x">x</td></tr></table>',
  });
  const { ctx, registryPath, fullMdPath, journalPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await assert.rejects(s4(ctx), /synthesis exploded/);
  const rec = JSON.parse((await readFile(journalPath, 'utf8')).trim().split('\n')[0]);
  assert.equal(rec.action, 'kept');
  assert.equal(rec.converted, undefined, 'a failure never journals a converted artifact');
  assert.deepEqual(rec.reviews.map((review) => review.reason), ['expression-failed']);

  const resumeVision = scriptedVision(log, {
    classify: () => 'classification: photo\nconfidence: 0.9',
    synthesize: () => { throw new Error('no synthesis on replay'); },
  });
  ctx.providers.vision = resumeVision;
  const before = log.length;
  await s4(ctx);

  assert.deepEqual(log.slice(before), ['classify'], 'image a replays from the journal; only image b is classified');
  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.action, 'kept');
  assert.equal(a.converted, null);
  assert.equal(a.verification.status, 'kept');
  assert.match(a.verification.notes, /^expression: image; attempts: mermaid-failed,ascii-failed,html-failed,image-kept/);
  assert.ok(a.verification.notes.length <= 200);
  assert.match(await readFile(fullMdPath, 'utf8'), /!\[\]\(images\/assets\/img-001\.png\)/, 'the source ref is retained');
  const workitem = await readWorkitem(ctx);
  assert.deepEqual(workitem.entries.map((entry) => [entry.reason, entry.kind]), [['expression-failed', 'pipeline']]);
  for (const ext of ['mmd', 'txt', 'html']) {
    assert.equal(existsSync(path.join(ctx.outDir, 'images', 'converted', `${a.assetId}.${ext}`)), false, `no ${ext} artifact`);
  }

  const calls = log.length;
  await s4(ctx);
  assert.equal(log.length, calls, 'a settled failure makes zero vision calls on the next run');
});

test('S4: a Mermaid provider error falls back to ASCII and emits no review item', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: () => 'classification: flow\nconfidence: 0.9',
    synthesize: () => { throw new ProviderError('conn', 'vision endpoint down'); },
    ascii: () => VALID_ASCII,
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  assert.equal(log.includes('html-table'), false, 'the tree stops at the first valid expression');
  const reg = await readYamlFile(registryPath);
  for (const image of reg.images) {
    assert.equal(image.action, 'converted');
    assert.equal(image.converted.kind, 'ascii');
    assert.match(image.verification.notes, /expression: ascii; attempts: mermaid-failed,ascii-ok$/);
  }
  const md = await readFile(fullMdPath, 'utf8');
  assert.match(md, /```text/);
  assert.match(md, /\[source image\]\(images\/assets\/img-001\.png\)/);
  assert.equal(existsSync(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml')), false, 'no review item when a later expression succeeds');
});

test('S4: a diagram asset now converts to Mermaid', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: () => 'classification: diagram\nconfidence: 0.9',
    synthesize: () => VALID_MINDMAP,
  });
  const { ctx, registryPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  for (const image of reg.images) {
    assert.equal(image.action, 'converted');
    assert.equal(image.converted.kind, 'mermaid');
    assert.equal(await readFile(path.join(ctx.outDir, image.converted.target), 'utf8'), VALID_MINDMAP);
  }
});

test('S4: a settled legacy text diagram is re-launched on resume with its classification preserved', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => {
      assert.ok(call.userData.includes('b.png'), 'the legacy entry is never re-triaged');
      return 'classification: photo\nconfidence: 0.9';
    },
    synthesize: () => VALID_MINDMAP,
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  // Real legacy state: the run already replaced the doc: locator with the text
  // body plus a details source link, and persisted the settled conversion.
  const reg0 = await readYamlFile(registryPath);
  const a0 = reg0.images.find((image) => image.file.endsWith('/a.png'));
  a0['asset-ref'] = 'images/assets/img-001.png';
  a0.classification = 'diagram';
  a0.action = 'converted';
  a0.converted = { kind: 'text', target: `images/converted/${a0.assetId}.md` };
  a0.verification = { status: 'textified', confidence: 0.9, notes: 'legacy alt text' };
  await writeYamlFile(registryPath, reg0);
  await mkdir(path.join(ctx.outDir, 'images', 'converted'), { recursive: true });
  await writeFile(path.join(ctx.outDir, a0.converted.target), 'legacy alt text');
  const legacyBlock = 'legacy alt text\n\n<details><summary>source image</summary>\n\n![](images/assets/img-001.png)\n\n</details>';
  const md0 = await readFile(fullMdPath, 'utf8');
  assert.ok(md0.includes('![a](doc:x/page:0/a.png)'));
  await writeFile(fullMdPath, md0.replace('![a](doc:x/page:0/a.png)', () => legacyBlock));

  await s4(ctx);

  assert.equal(log.filter((line) => line === 'classify').length, 1, 'only image b is triaged');
  assert.equal(log.filter((line) => line === 'mermaid-synthesize').length, 1, 'the legacy entry is synthesized');
  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.classification, 'diagram', 'the classification is preserved');
  assert.equal(a.verification.confidence, 0.9);
  assert.equal(a.action, 'converted');
  assert.deepEqual(a.converted, { kind: 'mermaid', target: `images/converted/${a.assetId}.mmd` });
  assert.equal(existsSync(path.join(ctx.outDir, a0.converted.target)), false, 'the legacy .md artifact is reconciled away');
  assert.equal(await readFile(path.join(ctx.outDir, a.converted.target), 'utf8'), VALID_MINDMAP);
  const md = await readFile(fullMdPath, 'utf8');
  assert.equal(md.includes('legacy alt text'), false, 'the legacy body is replaced, not duplicated');
  assert.match(md, /mindmap/);
});

test('S4: a photo stays a kept image and a table still textifies as HTML', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: photo\nconfidence: 0.9'
      : 'classification: table\nconfidence: 0.9'),
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  const b = reg.images.find((image) => image.file.endsWith('/b.png'));
  assert.equal(a.action, 'kept');
  assert.equal(a.converted, null);
  assert.equal(existsSync(path.join(ctx.outDir, 'images', 'converted', `${a.assetId}.mmd`)), false);
  assert.match(await readFile(fullMdPath, 'utf8'), /!\[\]\(images\/assets\/img-001\.png\)/);
  assert.equal(b.action, 'converted');
  assert.equal(b.converted.kind, 'html-table');
  assert.ok(existsSync(path.join(ctx.outDir, b.converted.target)));
});

// --- Expression tree integration -----------------------------------------

test('S4: a terminal screenshot falls back from Mermaid to ASCII and writes a .txt artifact', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: () => 'classification: flow\nconfidence: 0.9',
    synthesize: () => INVALID_FLOW,
    repair: () => INVALID_FLOW,
    ascii: () => VALID_ASCII,
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.action, 'converted');
  assert.deepEqual(a.converted, { kind: 'ascii', target: `images/converted/${a.assetId}.txt` });
  assert.equal(await readFile(path.join(ctx.outDir, a.converted.target), 'utf8'), VALID_ASCII);
  const md = await readFile(fullMdPath, 'utf8');
  assert.match(md, /```text\n┌────────┐/);
  assert.match(md, /\[source image\]\(images\/assets\/img-001\.png\)/);
  assert.equal(log.filter((line) => line === 'mermaid-repair').length, 2, 'Mermaid keeps its one repair per asset');
});

test('S4: an inline HTML table is the last fallback and the source link follows it', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: () => 'classification: table\nconfidence: 0.9',
    synthesize: () => 'sequenceDiagram\n  A->>B: wrong shape',
  });
  const { ctx, registryPath, fullMdPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const reg = await readYamlFile(registryPath);
  const a = reg.images.find((image) => image.file.endsWith('/a.png'));
  assert.equal(a.converted.kind, 'html-table');
  assert.equal(await readFile(path.join(ctx.outDir, a.converted.target), 'utf8'), VALID_TABLE);
  const md = await readFile(fullMdPath, 'utf8');
  assert.match(md, /<table><tbody><tr><td>cell<\/td><\/tr><\/tbody><\/table>\n\n\[source image\]\(images\/assets\/img-001\.png\)/);
});

test('S4: a second run is byte-stable and makes zero vision calls for settled entries', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: flow\nconfidence: 0.9'
      : 'classification: table\nconfidence: 0.9'),
    synthesize: () => INVALID_FLOW,
    repair: () => INVALID_FLOW,
    ascii: (call) => (call.userData.includes('Image kind: flow') ? VALID_ASCII : INVALID_ASCII),
    htmlTable: () => '<table><tr><td style="x">x</td></tr></table>',
  });
  const { ctx, registryPath } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);
  const first = await readYamlFile(registryPath);
  const a = first.images.find((image) => image.file.endsWith('/a.png'));
  const b = first.images.find((image) => image.file.endsWith('/b.png'));
  assert.equal(a.converted?.kind, 'ascii', 'non-vacuity: one expressed entry');
  assert.equal(b.action, 'kept', 'non-vacuity: one settled failure');
  const firstText = await readFile(registryPath, 'utf8');
  const calls = log.length;

  await s4(ctx);

  assert.equal(await readFile(registryPath, 'utf8'), firstText, 'the second run is byte-stable');
  assert.equal(log.length, calls, 'zero vision calls for settled entries');
});

// --- Quality gate integration --------------------------------------------

const qualityPath = (ctx) => path.join(ctx.outDir, 'images', 'quality-report.yaml');
const queuePath = (ctx) => path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml');

test('S4 quality: a clean run writes an ok report and no queue', async () => {
  const log = [];
  const vision = scriptedVision(log, {
    classify: (call) => (call.userData.includes('/a.png')
      ? 'classification: flow\nconfidence: 0.9'
      : 'classification: photo\nconfidence: 0.9'),
  });
  const { ctx } = await makeS4Env(log, { vision });
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });

  await s4(ctx);

  const report = await readYamlFile(qualityPath(ctx));
  assert.equal(report.ok, true);
  assert.equal(report.refs.total, 1, 'the kept photo link is the only surviving image ref');
  assert.equal(report.refs.dangling, 0);
  assert.equal(report.refs.mismatch, null);
  assert.equal(report.assets.total, 2);
  assert.equal(report.assets.undispositioned, 0);
  assert.equal(report.problemCount, 0);
  const registry = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.deepEqual(report.metrics, registry.stats.disposition);
  assert.equal(existsSync(queuePath(ctx)), false, 'a clean run writes no queue');
});

test('S4 quality: a dangling ref fails the stage after writing the report and the queue', async () => {
  const log = [];
  const { ctx, fullMdPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  await writeFile(fullMdPath, `${await readFile(fullMdPath, 'utf8')}\n![gone](doc:x/page:0/gone.png)\n`);

  await assert.rejects(
    s4(ctx),
    (error) => error.name === 'AssetRegistryError'
      && error.code === 'dangling-reference'
      && error.message === 'dangling image reference in conversion/full.md',
  );

  const report = await readYamlFile(qualityPath(ctx));
  assert.equal(report.ok, false);
  assert.equal(report.refs.dangling, 1);
  const queue = await readWorkitem(ctx);
  const item = queue.entries.find((entry) => entry.reason === 'dangling-ref');
  assert.deepEqual(item, {
    kind: 'pipeline',
    assetId: null,
    file: 'doc:x/page:0/gone.png',
    reason: 'dangling-ref',
    detail: null,
  });
  // The registry was written before the gate failed.
  const registry = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.equal(registry.stats.dangling, 1);
});

test('S4 quality: an undispositioned asset is queued and the stage succeeds', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const registry = await readYamlFile(registryPath);
  registry.images.push({
    seq: 99,
    file: 'mineru-locator::doc:x/page:0/orphan.png',
    page: 1,
    verification: { status: 'extracted', confidence: null, notes: '' },
  });
  await writeYamlFile(registryPath, registry);

  await s4(ctx);

  const report = await readYamlFile(qualityPath(ctx));
  assert.equal(report.ok, true, 'an undispositioned asset does not fail the stage');
  assert.equal(report.assets.undispositioned, 1);
  const queue = await readWorkitem(ctx);
  const item = queue.entries.find((entry) => entry.reason === 'undispositioned');
  assert.equal(item.assetId, assetIdFromLocator('doc:x/page:0/orphan.png'));
  assert.equal(item.file, 'mineru-locator::doc:x/page:0/orphan.png');
});

test('S4 quality: a registry problem keeps its problem id in the queue and the stage succeeds', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const registry = await readYamlFile(registryPath);
  registry.images.push({
    seq: 98,
    file: 'mineru-locator::doc:x/page:0/orphan2.png',
    'asset-ref': 'images/assets/img-999.png',
    verification: { status: 'extracted', confidence: null, notes: '' },
  });
  await writeYamlFile(registryPath, registry);

  await s4(ctx);

  const report = await readYamlFile(qualityPath(ctx));
  assert.equal(report.ok, true, 'a registry problem is queued only');
  assert.ok(report.problems.some((problem) => problem.id === 'asset-ref-missing'), JSON.stringify(report.problems));
  const queue = await readWorkitem(ctx);
  const item = queue.entries.find((entry) => entry.reason === 'registry-problem');
  assert.deepEqual(item, {
    kind: 'pipeline',
    assetId: null,
    file: 'images/assets/img-999.png',
    reason: 'registry-problem',
    detail: 'asset-ref-missing',
  });
});

test('S4 quality: the queue merge keeps a pre-existing triage entry guess and confidence', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const registry = await readYamlFile(registryPath);
  registry.images.push({
    seq: 97,
    file: 'mineru-locator::doc:x/page:0/orphan3.png',
    verification: { status: 'extracted', confidence: null, notes: '' },
  });
  await writeYamlFile(registryPath, registry);
  const triage = {
    assetId: assetIdFromLocator('doc:x/page:0/a.png'),
    file: 'images/assets/img-001.png',
    guess: 'table',
    confidence: 0.37,
    reason: 'low-confidence',
    kind: 'triage',
  };
  await mkdir(path.join(ctx.outDir, 'workitems'), { recursive: true });
  await writeYamlFile(queuePath(ctx), { generatedBy: 'S4-image-triage', entries: [triage] });

  await s4(ctx);

  const queue = await readWorkitem(ctx);
  const kept = queue.entries.find((entry) => entry.reason === 'low-confidence');
  assert.deepEqual(kept, triage, 'the full existing entry is kept, not rebuilt from the key');
  assert.equal(kept.guess, 'table');
  assert.equal(kept.confidence, 0.37);
  assert.ok(queue.entries.some((entry) => entry.reason === 'undispositioned'), 'the new finding merged in');
});

test('S4 quality: a second run is byte-stable for the report and the queue', async () => {
  const log = [];
  const { ctx, registryPath } = await makeS4Env(log);
  await mkdir(path.join(ctx.outDir, 'split'), { recursive: true });
  const registry = await readYamlFile(registryPath);
  registry.images.push({
    seq: 96,
    file: 'mineru-locator::doc:x/page:0/orphan4.png',
    verification: { status: 'extracted', confidence: null, notes: '' },
  });
  await writeYamlFile(registryPath, registry);

  await s4(ctx);
  const firstReport = await readFile(qualityPath(ctx), 'utf8');
  const firstQueue = await readFile(queuePath(ctx), 'utf8');
  assert.match(firstReport, /ok: true/);
  assert.match(firstQueue, /undispositioned/);

  await s4(ctx);

  assert.equal(await readFile(qualityPath(ctx), 'utf8'), firstReport, 'the report is byte-stable');
  assert.equal(await readFile(queuePath(ctx), 'utf8'), firstQueue, 'the queue is byte-stable');
});
