// tests/stages-nonpdf.test.mjs — the non-PDF stage contract:
// S2 no-op, node-runner {skipped}, S4 asset-manifest branch (registry, dispositions,
// native re-split) and S5 markdown first pages. All offline: fake providers and a
// MinerU sentinel prove the PDF tooling is never reached.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, readFile, readdir, writeFile } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { makeCtx, fakeProviders } from './helpers/ctx.mjs';
import { initialState, markDone, readState, writeState } from '../src/core/state.mjs';
import { writeYamlFile, readYamlFile } from '../src/config.mjs';
import { outlineFromMarkdown } from '../src/core/conversion-workdir.mjs';
import { executeStage } from '../src/orchestrator/node-runner.mjs';
import { run as s2 } from '../src/core/stages/s2-convert.mjs';
import { run as s4, mimeTypeOf } from '../src/core/stages/s4-images.mjs';
import { prepareSource } from '../src/core/source-adapter.mjs';
import {
  run as s5,
  extractiveOverview,
  extractiveSummary,
  INTELLIGENCE_MODES,
  MECHANICAL_REASON,
} from '../src/core/stages/s5-summaries.mjs';
import { REGISTRY_TOOL_VERSION } from '../src/core/asset-registry.mjs';

const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);
const sha256 = (data) => createHash('sha256').update(data).digest('hex');

/** A MinerU CLI stand-in: records the call and fails, so a marker means "was called". */
async function mineruSentinel(dir) {
  const marker = path.join(dir, 'mineru-was-called');
  const cli = path.join(dir, 'sentinel-mineru.sh');
  await writeFile(cli, `#!/bin/sh\necho called > "${marker}"\nexit 1\n`);
  await chmod(cli, 0o755);
  return { cli, marker };
}

/**
 * Fake vision role: classifies by a context token. The expression steps answer
 * deterministically: Mermaid (and its repair) and ASCII fail, the inline HTML
 * table is valid, so a table asset is expressed by the last fallback.
 */
function makeVision(log, { failOn = [] } = {}) {
  const byContext = { 'TABLE-CONTEXT': 'table', 'PHOTO-CONTEXT': 'photo', 'LOGO-CONTEXT': 'logo' };
  return {
    adapter: 'fake',
    async complete(call) {
      if (call.system.includes('Mermaid diagram author')) {
        log.push('mermaid');
        return { text: 'not a mermaid diagram', usage: null };
      }
      if (call.system.includes('repair Mermaid')) {
        log.push('mermaid-repair');
        return { text: 'still not a mermaid diagram', usage: null };
      }
      if (call.system.includes('monospace text')) {
        log.push('ascii');
        return { text: 'plain prose, not a drawing', usage: null };
      }
      if (call.system.includes('inline HTML')) {
        log.push('html-table');
        return { text: '<table><tbody><tr><td>cell</td></tr></tbody></table>', usage: null };
      }
      log.push('classify');
      const token = Object.keys(byContext).find((k) => call.userData.includes(k));
      const cls = byContext[token] || 'photo';
      if (failOn.includes(cls)) throw new Error(`vision down for ${cls}`);
      return { text: `classification: ${cls}\nconfidence: 0.9\nrationale: ${cls} because test`, usage: null };
    },
  };
}

/**
 * One native workdir at S3-done with canonical artifacts, a manifest and media.
 * `assets` are `{name, origin}`; every media file gets PNG bytes.
 */
async function makeNativeEnv({ markdown, assets = [], vision = makeVision([]), input = 'sample.docx', format = 'docx' } = {}) {
  const ctx = await makeCtx({
    providers: { ...fakeProviders(), vision },
    config: {
      models: { classifier: {}, arbiter: {} },
      images: {},
      pipeline: { split: { 'max-level': 5 }, naming: { enabled: false } },
    },
    input,
  });
  ctx.sourceFormat = format;
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'assets'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'media'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), markdown, 'utf8');
  await writeFile(
    path.join(ctx.outDir, 'conversion', 'meta.yaml'),
    `format: ${format}\ntarget: md\nconverter: {engine: fake, version: "1", argvTemplate: []}\nsource: {name: ${input}, sha256: ${'a'.repeat(64)}}\nsummary: {sourceMedia: 0, engineMedia: 0, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0}\nhtml: false\n`,
    'utf8',
  );
  const records = [];
  for (const asset of assets) {
    // Distinct bytes per name: identical content would dedupe into one entry.
    const bytes = Buffer.concat([PNG, Buffer.from(asset.name)]);
    await writeFile(path.join(ctx.outDir, 'media', asset.name), bytes);
    records.push({ name: asset.name, path: `media/${asset.name}`, origin: asset.origin || `archive/${asset.name}`, bytes: bytes.length, sha256: sha256(bytes), status: 'referenced', refs: 1 });
  }
  await writeYamlFile(path.join(ctx.outDir, 'assets', 'manifest.yaml'), {
    version: 1,
    format,
    target: 'md',
    converter: { engine: 'fake', version: '1', argvTemplate: [] },
    source: { name: input, sha256: 'a'.repeat(64) },
    assets: records,
    summary: { sourceMedia: records.length, engineMedia: 0, extracted: records.length, referenced: records.length, unreferenced: 0, totalRefs: records.length },
  });
  const state = initialState({ target: 'doc', source: input });
  state['source-format'] = format;
  for (const stage of ['S0-structure-source', 'S1-classify', 'S2-convert', 'S3-split']) markDone(state, stage);
  await writeState(ctx.outDir, state);
  return ctx;
}

// --- S2 no-op --------------------------------------------------------------

test('S2: a non-PDF source returns immediately with the recorded line and no MinerU spawn', async () => {
  const dir = await makeCtx({});
  const sentinel = await mineruSentinel(dir.outDir);
  const ctx = await makeCtx({
    config: { models: { classifier: {}, arbiter: {} }, images: {}, pipeline: {}, engines: { converter: { endpoint: sentinel.cli } } },
    input: 'source.md',
  });
  ctx.sourceFormat = 'md';

  const res = await s2(ctx);

  assert.deepEqual(res, {});
  assert.ok(ctx.logs.includes('non-PDF source: already converted by the source adapter; MinerU not called'));
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');
});

// --- node-runner {skipped} -------------------------------------------------

test('node-runner: {skipped} records the reason and a later stage still runs', async () => {
  const ctx = await makeCtx({});
  await writeState(ctx.outDir, initialState({ target: 'doc', source: 'doc.md' }));

  await executeStage({ name: 'S0-structure-source', run: async () => ({ skipped: 'nothing to do' }) }, ctx);
  let state = await readState(ctx.outDir);
  assert.equal(state.stages['S0-structure-source'].status, 'skipped');
  assert.equal(state.stages['S0-structure-source'].reason, 'nothing to do');

  // checkOrder treats skipped like done for the preceding stage, so S1 may run.
  const res = await executeStage({ name: 'S1-classify', run: async () => ({}) }, ctx);
  assert.deepEqual(res, {});
  state = await readState(ctx.outDir);
  assert.equal(state.stages['S1-classify'].status, 'done');
});

// --- S4 non-PDF ------------------------------------------------------------

test('S4 non-PDF: manifest assets are classified, textified/kept/removed and re-split natively', async () => {
  const log = [];
  const filler = 'filler '.repeat(60); // keeps each 300-char context window local to its ref
  const markdown = [
    '# Doc', '', 'Intro.', '',
    'TABLE-CONTEXT', '![t](media/a.png)', '', filler, '',
    'PHOTO-CONTEXT', '![p](media/b.png)', '', filler, '',
    'LOGO-CONTEXT', '![l](media/c.png)', '',
    'End.', '',
  ].join('\n');
  const ctx = await makeNativeEnv({
    markdown,
    assets: [{ name: 'a.png' }, { name: 'b.png' }, { name: 'c.png' }],
    vision: makeVision(log),
  });
  const sentinel = await mineruSentinel(ctx.outDir);
  ctx.config.engines = { converter: { endpoint: sentinel.cli } };

  const res = await s4(ctx);

  assert.deepEqual(res, {});
  assert.equal(existsSync(sentinel.marker), false, 'MinerU was never spawned');

  const full = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');
  assert.match(full, /<table><tbody><tr><td>cell<\/td><\/tr><\/tbody><\/table>/, 'the table is expressed as raw inline HTML');
  assert.match(full, /\[source image\]\(media\/a\.png\)/, 'the source link follows the artifact');
  assert.match(full, /!\[\]\(media\/b\.png\)/, 'photo kept as an image link');
  assert.equal(full.includes('media/c.png'), false, 'logo ref removed');

  const reg = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.equal(reg.doc, path.basename(ctx.outDir));
  assert.equal(reg.source, 'sample.docx');
  assert.equal(reg['source-sha256'], 'a'.repeat(12));
  assert.equal(reg['source-sha256-full'], 'a'.repeat(64));
  assert.equal(reg['tool-version'], REGISTRY_TOOL_VERSION);
  assert.deepEqual(reg.images.slice().sort((a, b) => a.seq - b.seq).map((i) => [i.seq, i.file, i.origin, i.format, i.page]), [
    [1, 'media/a.png', 'archive/a.png', 'png', null],
    [2, 'media/b.png', 'archive/b.png', 'png', null],
    [3, 'media/c.png', 'archive/c.png', 'png', null],
  ]);
  const byFile = new Map(reg.images.map((i) => [i.file, i]));
  assert.deepEqual(['media/a.png', 'media/b.png', 'media/c.png'].map((file) => byFile.get(file).verification.status), ['textified', 'kept', 'removed']);
  assert.deepEqual(['media/a.png', 'media/b.png', 'media/c.png'].map((file) => byFile.get(file).action), ['converted', 'kept', 'removed']);
  // Triage classifies every launched asset first (assetId order), then the
  // converted one walks the expression tree: Mermaid + its one repair, ASCII,
  // then the valid inline HTML table.
  assert.deepEqual(log, ['classify', 'classify', 'classify', 'mermaid', 'mermaid-repair', 'ascii', 'html-table']);
  assert.deepEqual(reg.discarded.map((d) => d.file), ['media/c.png']);
  assert.deepEqual(reg.stats.disposition, { converted: 1, textified: 1, kept: 1, removed: 1, review: 0, unclassified: 0, unsupported: 0, byClass: { logo: 1, photo: 1, table: 1 }, discarded: 1 });
  assert.equal(reg.stats.total, 3);
  assert.deepEqual(reg.stats['by-format'], { png: 3 });
  assert.equal(reg.stats.dangling, 0);
  assert.equal(reg.stats.missing, 0);

  // The quality gate ran after the final writes: the report is ok, every asset is
  // dispositioned and a clean run leaves no queue.
  const quality = await readYamlFile(path.join(ctx.outDir, 'images', 'quality-report.yaml'));
  assert.equal(quality.ok, true);
  assert.equal(quality['source-format'], 'docx');
  assert.equal(quality.refs.total, 1, 'the kept photo is the only surviving image ref');
  assert.equal(quality.refs.dangling, 0);
  assert.equal(quality.assets.total, 3);
  assert.equal(quality.assets.undispositioned, 0);
  assert.equal(quality.problemCount, 0);
  assert.equal(existsSync(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml')), false, 'no queue for a clean run');

  // outline regenerated from the final markdown (the adapter's resume check compares them)
  const outline = await readYamlFile(path.join(ctx.outDir, 'outline.yaml'));
  assert.deepEqual(outline, outlineFromMarkdown(full, { target: 'md', source: 'sample.docx' }));

  // native re-split consumed the rewritten markdown and wrote page-less sidecars
  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  const chapters = (await readdir(chaptersDir)).filter((f) => f.endsWith('.md'));
  assert.ok(chapters.length >= 1, 'the native split produced chapters');
  assert.equal(existsSync(path.join(ctx.outDir, 'split', 'full-stripped.md')), false);
  for (const file of chapters) {
    const sidecar = await readYamlFile(path.join(chaptersDir, file.replace(/\.md$/, '.yaml')));
    assert.equal(sidecar.source.pages, null);
  }
});

test('S4 non-PDF: zero assets writes the empty registry and skips with the explicit reason', async () => {
  const ctx = await makeNativeEnv({ markdown: '# Doc\n\nbody\n', assets: [] });
  const fullBefore = await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8');

  const res = await s4(ctx);

  assert.deepEqual(res, { skipped: 'no image assets' });
  const reg = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.deepEqual(reg.images, []);
  assert.deepEqual(reg.discarded, []);
  assert.equal(reg.stats.total, 0);
  assert.deepEqual(reg.stats['by-format'], {});
  assert.deepEqual(reg.stats.disposition, { converted: 0, textified: 0, kept: 0, removed: 0, review: 0, unclassified: 0, unsupported: 0, byClass: {}, discarded: 0 });
  assert.equal(await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8'), fullBefore);
  assert.equal(existsSync(path.join(ctx.outDir, 'split')), false, 'nothing changed, so no re-split');
  const quality = await readYamlFile(path.join(ctx.outDir, 'images', 'quality-report.yaml'));
  assert.equal(quality.ok, true);
  assert.deepEqual(quality.refs.entries, []);
  assert.deepEqual(quality.assets.entries, []);
  assert.deepEqual(quality.metrics, reg.stats.disposition);
  assert.equal(existsSync(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml')), false);
});

test('S4 non-PDF: an md identity workdir manifest is accepted and skips with zero assets', async () => {
  const ctx = await makeCtx({ input: 'sample.md' });
  const inputPath = path.join(ctx.outDir, 'sample.md');
  await writeFile(inputPath, '# Doc\n\nplain text, no images\n', 'utf8');
  ctx.input = inputPath;
  await writeState(ctx.outDir, initialState({ target: 'doc', source: 'sample.md' }));
  const prepared = await prepareSource(ctx, { until: 'S0' });
  assert.equal(prepared.format, 'md');
  ctx.sourceFormat = 'md';

  const res = await s4(ctx);

  assert.deepEqual(res, { skipped: 'no image assets' });
  const reg = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.deepEqual(reg.images, []);
  assert.equal(reg['source-format'], 'md');
  assert.equal(reg.stats.total, 0);
});

test('S4 non-PDF: the no-image-assets early return still fails on a dangling ref', async () => {
  const ctx = await makeNativeEnv({ markdown: '# Doc\n\n![gone](media/gone.png)\n', assets: [] });

  await assert.rejects(
    s4(ctx),
    (error) => error.name === 'AssetRegistryError'
      && error.code === 'dangling-reference'
      && error.message === 'dangling image reference in conversion/full.md',
  );

  const quality = await readYamlFile(path.join(ctx.outDir, 'images', 'quality-report.yaml'));
  assert.equal(quality.ok, false);
  assert.equal(quality.refs.dangling, 1);
  const queue = await readYamlFile(path.join(ctx.outDir, 'workitems', 'S4-image-review.yaml'));
  assert.deepEqual(queue.entries.map((entry) => [entry.reason, entry.file]), [['dangling-ref', 'media/gone.png']]);
});

test('S4 non-PDF: an unsupported mime is kept, counted and never sent to vision', async () => {
  const log = [];
  const ctx = await makeNativeEnv({
    markdown: '# Doc\n\n![e](media/e.emf)\n',
    assets: [{ name: 'e.emf' }],
    vision: makeVision(log),
  });

  await s4(ctx);

  assert.deepEqual(log, [], 'no vision call for emf');
  const reg = await readYamlFile(path.join(ctx.outDir, 'images', 'image-registry.yaml'));
  assert.equal(reg.images[0].format, 'emf');
  assert.equal(reg.images[0].verification.status, 'unsupported');
  assert.equal(reg.stats.disposition.unsupported, 1);
  assert.equal(reg.stats.disposition.textified, 0);
  assert.equal(reg.stats.disposition.kept, 1);
  assert.match(await readFile(path.join(ctx.outDir, 'conversion', 'full.md'), 'utf8'), /!\[\]\(media\/e\.emf\)/);
});

test('S4 non-PDF: a second run preserves the prior classification and seq without new vision calls', async () => {
  const log = [];
  const markdown = [
    '# Doc', '',
    'TABLE-CONTEXT', '![t](media/a.png)', '',
    'PHOTO-CONTEXT', '![p](media/b.png)', '',
  ].join('\n');
  const ctx = await makeNativeEnv({
    markdown,
    assets: [{ name: 'a.png' }, { name: 'b.png' }],
    vision: makeVision(log),
  });
  const registryPath = path.join(ctx.outDir, 'images', 'image-registry.yaml');

  await s4(ctx);
  const first = await readYamlFile(registryPath);
  assert.ok(first.images.length > 0, 'the fixture really produced images');
  const prior = new Map(first.images.map((image) => [image.file, { seq: image.seq, classification: image.classification }]));
  const calls = log.length;

  await s4(ctx);

  const second = await readYamlFile(registryPath);
  for (const image of second.images) {
    assert.equal(image.seq, prior.get(image.file).seq, `${image.file}: seq unchanged`);
    assert.equal(image.classification, prior.get(image.file).classification, `${image.file}: classification preserved`);
  }
  assert.deepEqual(second.images, first.images, 'the full entry (including converted) is preserved');
  for (const image of first.images.filter((i) => i.converted)) {
    assert.ok(existsSync(path.join(ctx.outDir, image.converted.target)), `${image.file}: converted artifact exists`);
  }
  assert.equal(log.length, calls, 'no second vision pass for already dispositioned assets');
  assert.deepEqual(second.stats.disposition, first.stats.disposition);
});

test('S4 non-PDF: the fixed extension -> mime map', () => {
  assert.equal(mimeTypeOf('x.png'), 'image/png');
  assert.equal(mimeTypeOf('x.JPG'), 'image/jpeg');
  assert.equal(mimeTypeOf('x.jpeg'), 'image/jpeg');
  assert.equal(mimeTypeOf('x.gif'), 'image/gif');
  assert.equal(mimeTypeOf('x.svg'), 'image/svg+xml');
  assert.equal(mimeTypeOf('x.webp'), 'image/webp');
  assert.equal(mimeTypeOf('x.bmp'), 'image/bmp');
  assert.equal(mimeTypeOf('x.tif'), 'image/tiff');
  assert.equal(mimeTypeOf('x.tiff'), 'image/tiff');
  assert.equal(mimeTypeOf('x.emf'), 'image/emf');
  assert.equal(mimeTypeOf('x.wmf'), 'image/wmf');
  assert.equal(mimeTypeOf('x.bin'), 'application/octet-stream');
  assert.equal(mimeTypeOf('noextension'), 'application/octet-stream');
});

// --- S5 non-PDF ------------------------------------------------------------

test('S5 non-PDF: the document summary reads markdown sections, never a PDF, capped at first-pages*3000', async () => {
  const docInputs = [];
  const ctx = await makeCtx({
    providers: fakeProviders({
      replies: {
        complete: (call) => {
          if (call.userData.includes('Chapter title:')) {
            return 'title: T\nsummary: A quiet English summary.\nkeywords: []';
          }
          docInputs.push(call.userData);
          return '# Document Summary - Demo\n\n## Overview\nEnglish overview.';
        },
      },
    }),
    config: {
      models: { classifier: {}, arbiter: {} },
      images: {},
      pipeline: { summaries: { 'first-pages': 1, 'chapter-max-chars': 5000, 'trivial-max-chars': 0 } },
    },
    // Not a PDF: loadPdf on this path would throw, so a pass proves it is never called.
    input: 'source.md',
  });
  ctx.sourceFormat = 'md';
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  const markdown = [
    '# Alpha', 'alpha body',
    '## Beta', 'beta body',
    'x'.repeat(3500), 'BEYOND-CAP',
    '# Gamma', 'gamma body', '',
  ].join('\n');
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), markdown, 'utf8');

  const chDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chDir, { recursive: true });
  await writeFile(path.join(chDir, '001-a.md'), '---\ntitle: "A"\npages: 1-2\nsha256: x\n---\nChapter body A.');
  await writeYamlFile(path.join(chDir, '001-a.yaml'), { seq: 1, file: '001-a.md', title: 'A', 'ai-status': 'split' });

  await s5(ctx);

  assert.equal(docInputs.length, 1);
  const input = docInputs[0];
  assert.match(input, /--- section 1 ---/);
  assert.match(input, /# Alpha/);
  assert.match(input, /--- section 2 ---/);
  assert.match(input, /## Beta/);
  assert.doesNotMatch(input, /--- page 1 ---/);
  assert.equal(input.includes('BEYOND-CAP'), false, 'the excerpt is capped at first-pages * 3000 chars');
  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(document['chapter-count'], 1);
});

/**
 * One S5 workdir: chapter markdown + sidecar, conversion/full.md and the canonical
 * meta.yaml / manifest.yaml. `meta` / `manifest` may be false (missing) or a raw
 * string (malformed). Returns the ctx, the summarizer calls and the chapter dir.
 */
async function makeS5Env({
  chapters = [{ name: '001-a.md', title: 'A', body: 'Chapter body A.' }],
  meta = true,
  manifest = true,
  input = 'sample.docx',
  format = 'docx',
  intelligence = null,
} = {}) {
  const calls = [];
  const ctx = await makeCtx({
    providers: fakeProviders({
      onCall: (kind, call) => {
        if (kind === 'summarizer.complete') calls.push(call);
      },
      replies: {
        complete: (call) => (call.userData.includes('Chapter title:')
          ? 'title: T\nsummary: A quiet English summary.\nkeywords: []'
          : '# Document Summary - Demo\n\n## Overview\nEnglish overview.'),
      },
    }),
    config: {
      models: { classifier: {}, arbiter: {} },
      images: {},
      pipeline: { summaries: { 'first-pages': 1, 'chapter-max-chars': 5000, 'trivial-max-chars': 0 } },
      ...(intelligence ? { run: { intelligence } } : {}),
    },
    input,
  });
  ctx.sourceFormat = format;
  await mkdir(path.join(ctx.outDir, 'conversion'), { recursive: true });
  await mkdir(path.join(ctx.outDir, 'assets'), { recursive: true });
  await writeFile(path.join(ctx.outDir, 'conversion', 'full.md'), '# Doc\n\nopening text\n', 'utf8');
  if (meta !== false) {
    await writeFile(path.join(ctx.outDir, 'conversion', 'meta.yaml'), typeof meta === 'string' ? meta : [
      'format: docx',
      'target: md',
      'converter: {engine: fake, version: "1", argvTemplate: []}',
      `source: {name: sample.docx, sha256: ${'a'.repeat(64)}}`,
      'summary: {sourceMedia: 2, engineMedia: 0, extracted: 2, referenced: 2, unreferenced: 0, totalRefs: 2}',
      'html: false',
      '',
    ].join('\n'), 'utf8');
  }
  if (manifest !== false) {
    if (typeof manifest === 'string') {
      await writeFile(path.join(ctx.outDir, 'assets', 'manifest.yaml'), manifest, 'utf8');
    } else {
      const assets = ['a.png', 'b.png'].map((name, i) => ({
        name, path: `media/${name}`, origin: `archive/${name}`, bytes: 1, sha256: String(i + 1).repeat(64),
        status: 'referenced', refs: 1,
      }));
      await writeYamlFile(path.join(ctx.outDir, 'assets', 'manifest.yaml'), {
        version: 1,
        format: 'docx',
        target: 'md',
        converter: { engine: 'fake', version: '1', argvTemplate: [] },
        source: { name: 'sample.docx', sha256: 'a'.repeat(64) },
        assets,
        summary: { sourceMedia: 2, engineMedia: 0, extracted: 2, referenced: 2, unreferenced: 0, totalRefs: 2 },
      });
    }
  }
  const chaptersDir = path.join(ctx.outDir, 'split', 'chapters');
  await mkdir(chaptersDir, { recursive: true });
  for (const [i, chapter] of chapters.entries()) {
    await writeFile(
      path.join(chaptersDir, chapter.name),
      `---\ntitle: "${chapter.title}"\npages: 1-2\nsha256: x\n---\n${chapter.body}`,
      'utf8',
    );
    await writeYamlFile(path.join(chaptersDir, chapter.name.replace(/\.md$/, '.yaml')), {
      seq: i + 1,
      file: chapter.name,
      title: chapter.title,
      source: { pages: [1, 2], sha256: 'x' },
      'ai-status': 'split',
    });
  }
  return { ctx, calls, chaptersDir };
}

test('S5 non-PDF: full mode records Office metadata in the sidecar, document.yaml, summary.md and the prompt', async () => {
  const { ctx, calls, chaptersDir } = await makeS5Env();

  await s5(ctx);

  const sidecar = await readYamlFile(path.join(chaptersDir, '001-a.yaml'));
  assert.equal(sidecar['ai-status'], 'summarized');
  assert.equal(sidecar.reason, null);
  assert.deepEqual(sidecar.source, {
    pages: [1, 2],
    sha256: 'x',
    format: 'docx',
    converter: { engine: 'fake', version: '1' },
    assets: 2,
  }, 'the Office metadata merges into the existing source block');

  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(document['source-format'], 'docx');
  assert.deepEqual(document.converter, { engine: 'fake', version: '1' });
  assert.deepEqual(document.assets, { count: 2 });
  assert.equal(document['ai-status'], 'summarized');
  assert.equal(document.reason, null);

  const summary = await readFile(path.join(ctx.outDir, 'summary.md'), 'utf8');
  assert.match(summary, /^# Document Summary/m);
  assert.match(summary, /^## Overview$/m);
  assert.match(summary, /^## Source Document$/m);
  assert.match(summary, /^- Format: docx$/m);
  assert.match(summary, /^- Converter: fake 1$/m);
  assert.match(summary, /^- Assets: 2$/m);
  assert.ok(summary.indexOf('## Source Document') < summary.indexOf('## Chapter Summaries'), 'the source block precedes the chapter table');

  const docCall = calls.find((call) => call.userData.includes('Per-chapter summaries'));
  assert.ok(docCall, 'the document summary was called');
  assert.match(docCall.userData, /Source format: docx/);
  assert.match(docCall.userData, /Converter engine: fake/);
  assert.match(docCall.userData, /Converter version: 1/);
  assert.match(docCall.userData, /Asset count: 2/);
});

test('S5 non-PDF: mechanical profile writes extractive summaries with zero provider calls', async () => {
  const body = [
    '# Glossary heading',
    'First sentence. Second sentence is here! Third one? Fourth must be dropped.',
    'Another paragraph follows.',
  ].join('\n');
  const { ctx, calls, chaptersDir } = await makeS5Env({
    chapters: [{ name: '001-a.md', title: 'A', body }],
    intelligence: 'mechanical',
  });

  await s5(ctx);

  assert.equal(calls.length, 0, 'the mechanical profile makes no model call');
  const sidecar = await readYamlFile(path.join(chaptersDir, '001-a.yaml'));
  assert.equal(sidecar['ai-status'], 'mechanical');
  assert.equal(sidecar.reason, MECHANICAL_REASON);
  assert.deepEqual(sidecar.keywords, []);
  assert.equal(sidecar.truncated, false);
  assert.equal(sidecar.summary, 'First sentence. Second sentence is here! Third one?', 'first three non-heading sentences');
  assert.equal(sidecar.summary.includes('Glossary heading'), false, 'headings are not extracted');
  assert.equal(sidecar.source.format, 'docx');

  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(document['ai-status'], 'mechanical');
  assert.equal(document.reason, MECHANICAL_REASON);
  assert.equal(document['source-format'], 'docx');
  assert.equal(document['chapter-count'], 1);

  const summary = await readFile(path.join(ctx.outDir, 'summary.md'), 'utf8');
  assert.match(summary, /^# Document Summary - doc$/m);
  assert.match(summary, /^## Overview$/m);
  assert.match(summary, /^## Source Document$/m);
  assert.match(summary, /^## Chapter Summaries$/m);
  assert.ok(summary.indexOf('## Overview') < summary.indexOf('## Source Document'), 'overview first');
  assert.ok(summary.indexOf('## Source Document') < summary.indexOf('## Chapter Summaries'), 'source block before the table');
  const overview = summary.match(/^## Overview\n(.+)$/m)?.[1] ?? '';
  assert.match(overview, /First sentence\./, 'the overview extracts the joined chapter summaries');
});

test('S5 non-PDF: missing or malformed conversion metadata records nulls plus a note and never fails', async () => {
  const { ctx, chaptersDir } = await makeS5Env({ meta: false, manifest: '::: not yaml :::\n' });

  await s5(ctx);

  const sidecar = await readYamlFile(path.join(chaptersDir, '001-a.yaml'));
  assert.equal(sidecar['ai-status'], 'summarized');
  assert.equal(sidecar.source.format, 'docx', 'the format comes from ctx.sourceFormat, not meta.yaml');
  assert.equal(sidecar.source.converter, null);
  assert.equal(sidecar.source.assets, null);
  assert.equal(sidecar.reason, null);

  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal(document['source-format'], 'docx');
  assert.equal(document.converter, null);
  assert.deepEqual(document.assets, { count: null });
  assert.equal(document['ai-status'], 'summarized');
  assert.ok(ctx.logs.some((line) => /conversion\/meta\.yaml: missing/.test(line)), 'the missing meta is noted');
  assert.ok(ctx.logs.some((line) => /assets\/manifest\.yaml: unreadable or invalid yaml/.test(line)), 'the malformed manifest is noted');
  const summary = await readFile(path.join(ctx.outDir, 'summary.md'), 'utf8');
  assert.match(summary, /^- Converter: unknown$/m);
  assert.match(summary, /^- Assets: unknown$/m);
});

test('S5: the upgrade is one-way - full overwrites mechanical, mechanical never overwrites summarized', async () => {
  const { ctx, calls, chaptersDir } = await makeS5Env({ intelligence: 'mechanical' });
  const sidecarPath = path.join(chaptersDir, '001-a.yaml');

  await s5(ctx);
  assert.equal(calls.length, 0);
  assert.equal((await readYamlFile(sidecarPath))['ai-status'], 'mechanical');

  ctx.config.run.intelligence = 'full';
  await s5(ctx);
  assert.equal(calls.length, 2, 'one chapter call + one document call');
  const upgraded = await readYamlFile(sidecarPath);
  assert.equal(upgraded['ai-status'], 'summarized');
  assert.equal(upgraded.reason, null);
  assert.equal(upgraded.summary, 'A quiet English summary.');

  ctx.config.run.intelligence = 'mechanical';
  await s5(ctx);
  assert.equal(calls.length, 2, 'the summarized chapter is never overwritten');
  assert.equal((await readYamlFile(sidecarPath))['ai-status'], 'summarized');
});

test('S5: a resumed run restores a missing reason on a settled sidecar', async () => {
  const { ctx, calls, chaptersDir } = await makeS5Env();
  const sidecarPath = path.join(chaptersDir, '001-a.yaml');

  await s5(ctx);
  const first = await readYamlFile(sidecarPath);
  const callsAfterFirst = calls.length;
  assert.equal(first.reason, null);
  delete first.reason;
  await writeYamlFile(sidecarPath, first);

  await s5(ctx);
  const filled = await readYamlFile(sidecarPath);
  assert.equal(filled.reason, null, 'the absent reason is backfilled as an explicit null');
  assert.equal(filled.summary, first.summary, 'the summary is untouched');
  assert.equal(calls.length, callsAfterFirst + 1, 'only the document call runs again');
});

test('S5: a resumed mechanical sidecar keeps its mechanical reason', async () => {
  const { ctx, chaptersDir } = await makeS5Env({ intelligence: 'mechanical' });
  const sidecarPath = path.join(chaptersDir, '001-a.yaml');

  await s5(ctx);
  const first = await readYamlFile(sidecarPath);
  assert.equal(first.reason, 'intelligence-profile-mechanical');
  delete first.reason;
  await writeYamlFile(sidecarPath, first);

  await s5(ctx);
  assert.equal((await readYamlFile(sidecarPath)).reason, 'intelligence-profile-mechanical');
});

test('S5 PDF: the mechanical profile falls back extractively without reading the PDF or recording null metadata', async () => {
  const { ctx, calls, chaptersDir } = await makeS5Env({
    format: null,
    input: '/nonexistent/input.pdf',
    intelligence: 'mechanical',
  });

  await s5(ctx);

  assert.equal(calls.length, 0);
  const sidecar = await readYamlFile(path.join(chaptersDir, '001-a.yaml'));
  assert.equal(sidecar['ai-status'], 'mechanical');
  assert.equal(sidecar.reason, MECHANICAL_REASON);
  assert.deepEqual(sidecar.source, { pages: [1, 2], sha256: 'x' }, 'a PDF sidecar gains no null-note metadata');
  const document = await readYamlFile(path.join(ctx.outDir, 'document.yaml'));
  assert.equal('source-format' in document, false);
  assert.equal('converter' in document, false);
  assert.equal('assets' in document, false);
  assert.equal(document['ai-status'], 'mechanical');
  assert.equal(document.reason, MECHANICAL_REASON);
});

test('S5: the intelligence profile contract is closed', async () => {
  assert.deepEqual(INTELLIGENCE_MODES, ['full', 'mechanical']);
  assert.equal(MECHANICAL_REASON, 'intelligence-profile-mechanical');

  const { ctx } = await makeS5Env({ intelligence: 'turbo' });
  await assert.rejects(() => s5(ctx), /invalid run\.intelligence: turbo/);
});

test('S5: the mechanical overview strips chapter list numbers', () => {
  const block = [1, 2, 3, 4, 5, 6].map((n) => `${n}. Chapter${n}: unique${n} sentence.`).join('\n');
  const overview = extractiveOverview(block);
  assert.doesNotMatch(overview, /^\s*1\./);
  assert.match(overview, /unique1/);
  assert.match(overview, /unique3/, 'it must not stop at the second chapter');
});

test('S5: extractive bounds - sentence cap, char cap and total cap', () => {
  assert.equal(extractiveSummary('One. Two. Three. Four.'), 'One. Two. Three.');
  const long = extractiveSummary(`${'x'.repeat(400)}. Tail.`, { maxSentences: 1, maxSentenceChars: 300, maxTotalChars: 1200 });
  assert.equal(long.length, 300);
  assert.ok(long.endsWith('…'));
  const capped = extractiveSummary(`${'a'.repeat(600)}. ${'b'.repeat(600)}.`, { maxSentences: 3, maxSentenceChars: 300, maxTotalChars: 400 });
  assert.ok(capped.length <= 400, `total cap honored, got ${capped.length}`);
});

test('S5 non-PDF: loadPdf throws on the non-PDF input (no module mock)', async () => {
  const ctx = await makeCtx({ input: 'source.md' });
  const inputPath = path.join(ctx.outDir, 'source.md');
  await writeFile(inputPath, '# markdown, not a pdf\n\nbody\n', 'utf8');
  ctx.input = inputPath;
  const { loadPdf } = await import('../src/core/pdfio.mjs');
  await assert.rejects(() => loadPdf(ctx.input), 'a converted source is never a PDF');
});
