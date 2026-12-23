// tests/asset-registry.test.mjs — the unified asset-registry contract.
//
// Phase 2 covers manifest normalization + validation, Phase 3 MinerU
// normalization, Phase 4 merge semantics. Everything is offline: committed
// corpus fixtures, crafted archives and in-memory manifests; no nop-cli, Java,
// model endpoint or network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdir, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import {
  ASSET_REGISTRY_ERROR_CODES,
  DISPOSITION_FIELDS,
  IMAGE_FIELD_ORDER,
  PROBLEM_CODES,
  REGISTRY_FIELD_ORDER,
  VERIFICATION_STATUSES,
  assetIdFromLocator,
  assetIdFromSha256,
  dispositionOf,
  emptyDisposition,
  emptyRegistry,
  mergeRegistry,
  normalizeRef,
  normalizeRegistry,
  registryFromManifest,
  registryFromMineru,
  refreshRefs,
  resolveRef,
  scanAssetRefs,
  shortIdOf,
  validateRegistry,
} from '../src/core/asset-registry.mjs';
import { assertManifestRepresentable, writeManifest } from '../src/core/office-manifest.mjs';
import { prepareSource } from '../src/core/source-adapter.mjs';
import { initialState, writeState } from '../src/core/state.mjs';
import { extractOfficeAssets } from '../src/core/office-assets.mjs';
import { convertLegacy } from '../src/core/legacy-convert.mjs';
import { materializeConversion } from '../src/core/conversion-workdir.mjs';
import { readYamlFile, writeYamlFile } from '../src/config.mjs';
import { openZip } from '../src/core/zip-reader.mjs';
import { buildZip } from './helpers/build-zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FIXTURES = path.join(HERE, 'corpus', 'office', 'fixtures');
const S2_SAMPLE = path.join(HERE, 'fixtures', 's2-image-registry.yaml');
const sha256 = (data) => createHash('sha256').update(data).digest('hex');
const PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
);

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'asset-registry-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeFullMd(root, text) {
  await mkdir(path.join(root, 'conversion'), { recursive: true });
  await writeFile(path.join(root, 'conversion', 'full.md'), text, 'utf8');
}

async function writeMedia(root, name, bytes = PNG) {
  await mkdir(path.join(root, 'media'), { recursive: true });
  await writeFile(path.join(root, 'media', name), bytes);
  return { name, bytes: bytes.length, sha256: sha256(bytes) };
}

function summaryOf(assets, sourceMedia = assets.length) {
  const referenced = assets.filter((asset) => asset.refs > 0).length;
  return {
    sourceMedia,
    engineMedia: 0,
    extracted: assets.length,
    referenced,
    unreferenced: assets.length - referenced,
    totalRefs: assets.reduce((total, asset) => total + asset.refs, 0),
  };
}

async function writeAssetManifest(root, { format = 'docx', assets = [], summary = null } = {}) {
  return writeManifest({
    outDir: root,
    format,
    target: 'md',
    converter: { engine: 'fake', version: '1', argvTemplate: [] },
    source: { name: `source.${format}`, sha256: 'a'.repeat(64) },
    assets,
    summary: summary ?? summaryOf(assets),
  });
}

// --- Phase 1: contract constants -------------------------------------------

test('the contract constants pin every field with a type, a default, a producer and a consumer', () => {
  assert.deepEqual(REGISTRY_FIELD_ORDER, [
    'doc', 'source', 'source-format', 'source-sha256', 'source-sha256-full', 'tool-version', 'images', 'discarded', 'stats',
  ]);
  assert.deepEqual(IMAGE_FIELD_ORDER, [
    'assetId', 'shortId', 'file', 'aliases', 'origin', 'bytes', 'sha256', 'format', 'role', 'page',
    'refs', 'seq', 'asset-ref', 'classification', 'action', 'converted', 'verification',
  ]);
  assert.deepEqual(DISPOSITION_FIELDS, [
    'converted', 'textified', 'kept', 'removed', 'review', 'unclassified', 'unsupported', 'byClass', 'discarded',
  ]);
  assert.deepEqual(ASSET_REGISTRY_ERROR_CODES, [
    'registry-invalid', 'asset-missing', 'dangling-reference', 'hash-mismatch', 'manifest-invalid',
  ]);
  assert.deepEqual(Object.values(PROBLEM_CODES).filter((code, index, all) => all.indexOf(code) === index).sort(), [
    'asset-missing', 'dangling-reference', 'hash-mismatch', 'manifest-invalid', 'registry-invalid',
  ]);
  assert.ok(VERIFICATION_STATUSES.includes('textified'));
  assert.deepEqual(Object.keys(emptyDisposition()), [...DISPOSITION_FIELDS]);
});

test('asset identity: full hash for content, normalized locator for MinerU, display shortId only', () => {
  const content = assetIdFromSha256('b'.repeat(64));
  assert.equal(content, `asset-${'b'.repeat(64)}`);
  assert.equal(shortIdOf(content), 'b'.repeat(12));
  const locator = assetIdFromLocator('mineru-locator::doc:imgs/page:1/fig.png');
  assert.equal(locator, assetIdFromLocator('doc:imgs/page:1/fig.png'), 'transport prefix is not identity');
  assert.match(locator, /^asset-loc-[0-9a-f]{64}$/);
  assert.equal(shortIdOf(locator).length, 12);
  assert.equal(shortIdOf('not-an-asset'), null);
});

// --- Phase 2: manifest normalization and validation ------------------------

test('OOXML fixture: extracted pptx media normalizes to one content-addressed entry', async (t) => {
  const work = await makeWorkdir(t);
  const extracted = await extractOfficeAssets({
    sourcePath: path.join(FIXTURES, 'pptx', 'crop-to-0.pptx'),
    format: 'pptx',
    stagingDir: path.join(work, 'media'),
  });
  assert.equal(extracted.assets.length, 1, 'the committed pptx fixture has exactly one media entry');
  await writeFullMd(work, '# Pptx\n\n![pic](media/image1.png)\n');
  await writeAssetManifest(work, {
    format: 'pptx',
    assets: extracted.assets.map((asset) => ({ ...asset, refs: 1 })),
  });

  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });

  assert.equal(registry.images.length, 1);
  const [image] = registry.images;
  assert.equal(image.assetId, assetIdFromSha256(extracted.assets[0].sha256));
  assert.equal(image.file, 'media/image1.png');
  assert.deepEqual(image.aliases, []);
  assert.equal(image.origin, 'ppt/media/image1.png');
  assert.equal(image.format, 'png');
  assert.equal(image.role, 'image');
  assert.equal(image.refs, 1);
  assert.equal(image.seq, 1);
  assert.equal(image.verification.status, 'verified');
  assert.equal(registry['source-format'], 'pptx');
  assert.equal(registry.source, 'source.pptx');
  assert.equal(registry.stats.total, 1);
  assert.deepEqual(registry.stats['by-format'], { png: 1 });
  assert.equal(registry.stats.dangling, 0);
  assert.equal(registry.stats.missing, 0);

  const { stats, problems } = await validateRegistry(registry, {
    workdir: work,
    fullMd: await readFile(path.join(work, 'conversion', 'full.md'), 'utf8'),
  });
  assert.deepEqual(problems, []);
  assert.equal(stats.total, 1);
});

test('ODF fixture: a crafted Pictures entry converts, materializes and normalizes', async (t) => {
  const work = await makeWorkdir(t);
  const source = await readFile(path.join(FIXTURES, 'odt', 'character-styles.odt'));
  const zip = openZip(source);
  const entries = [...zip.entries.keys()].map((name) => ({ name, data: zip.read(name) }));
  entries.push({ name: 'Pictures/a.png', data: PNG });
  const input = path.join(work, 'with-media.odt');
  await writeFile(input, buildZip(entries));

  const outDir = path.join(work, 'out');
  const conversion = await convertLegacy({ inputPath: input, format: 'odt', outDir });
  assert.equal(conversion.summary.extracted, 1, 'the crafted ODF Pictures entry is real media');
  await materializeConversion({ conversion, outDir });

  const registry = await registryFromManifest({
    workdir: outDir,
    manifest: await readYamlFile(path.join(outDir, 'assets', 'manifest.yaml')),
  });
  assert.equal(registry.images.length, 1, 'non-vacuity: the manifest asset is an entry');
  assert.equal(registry.images[0].file, 'media/a.png');
  assert.equal(registry.images[0].format, 'png');
  assert.equal(registry['source-format'], 'odt');
  const { problems } = await validateRegistry(registry, {
    workdir: outDir,
    fullMd: await readFile(path.join(outDir, 'conversion', 'full.md'), 'utf8'),
  });
  assert.deepEqual(problems, []);
});

test('duplicate content under two names is one entry with sorted aliases; the alias ref resolves', async (t) => {
  const work = await makeWorkdir(t);
  const first = await writeMedia(work, 'a.png', PNG);
  const second = await writeMedia(work, 'b.png', PNG);
  await writeFullMd(work, '# Doc\n\n![alias](media/b.png)\n');
  await writeAssetManifest(work, {
    assets: [
      { ...first, origin: 'word/media/a.png', refs: 0 },
      { ...second, origin: 'word/media/b.png', refs: 1 },
    ],
  });

  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  assert.equal(registry.images.length, 1, 'one entry for one content hash');
  assert.equal(registry.images[0].file, 'media/a.png', 'the first sorted name stays file');
  assert.deepEqual(registry.images[0].aliases, ['media/b.png']);
  assert.equal(resolveRef('media/b.png', registry)?.assetId, registry.images[0].assetId);
  assert.equal(registry.stats.deduped, 1, 'one source asset was merged away');
  assert.equal(registry.images[0].refs, 1, 'the alias reference counts for the entry');

  const { problems } = await validateRegistry(registry, {
    workdir: work,
    fullMd: '# Doc\n\n![alias](media/b.png)\n',
  });
  assert.deepEqual(problems, []);
});

test('a missing file is asset-missing', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n');
  await writeAssetManifest(work, {
    assets: [{ name: 'gone.png', origin: 'word/media/gone.png', bytes: 3, sha256: sha256('abc'), refs: 0 }],
  });
  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  assert.equal(registry.images[0].verification.status, 'missing');
  const { stats, problems } = await validateRegistry(registry, { workdir: work, fullMd: '# Doc\n' });
  assert.equal(stats.missing, 1);
  assert.ok(problems.some((item) => item.code === 'asset-missing'), JSON.stringify(problems));
});

test('a hash mismatch is detected through the {workdir, fullMd} signature', async (t) => {
  const work = await makeWorkdir(t);
  await writeMedia(work, 'a.png', PNG);
  await writeFullMd(work, '# Doc\n\n![a](media/a.png)\n');
  await writeAssetManifest(work, {
    assets: [{ name: 'a.png', origin: 'word/media/a.png', bytes: PNG.length, sha256: 'f'.repeat(64), refs: 1 }],
  });
  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  assert.equal(registry.images[0].verification.status, 'mismatch');
  const { problems } = await validateRegistry(registry, {
    workdir: work,
    fullMd: await readFile(path.join(work, 'conversion', 'full.md'), 'utf8'),
  });
  assert.ok(problems.some((item) => item.code === 'hash-mismatch'), JSON.stringify(problems));
});

test('a dangling markdown ref is dangling-reference and never throws on the count', async (t) => {
  const work = await makeWorkdir(t);
  await writeMedia(work, 'a.png', PNG);
  const fullMd = '# Doc\n\n![a](media/a.png)\n\n![gone](media/gone.png)\n';
  await writeFullMd(work, fullMd);
  await writeAssetManifest(work, {
    assets: [{ name: 'a.png', origin: 'word/media/a.png', bytes: PNG.length, sha256: sha256(PNG), refs: 1 }],
  });
  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  const { stats, problems } = await validateRegistry(registry, { workdir: work, fullMd });
  assert.equal(stats.dangling, 1);
  assert.equal(stats.total, 1);
  assert.ok(
    problems.some((item) => item.code === 'dangling-reference' && item.id === 'ref-dangling' && item.detail === 'media/gone.png'),
    JSON.stringify(problems),
  );
});

test('every registry problem carries an id from PROBLEM_CODES with its mapped code', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\n![gone](media/gone.png)\n');
  await writeAssetManifest(work, {
    assets: [{ name: 'missing.png', origin: 'word/media/missing.png', bytes: 3, sha256: sha256('abc'), refs: 1 }],
  });
  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  const { problems } = await validateRegistry(registry, { workdir: work, fullMd: await readFile(path.join(work, 'conversion', 'full.md'), 'utf8') });

  assert.ok(problems.some((item) => item.id === 'asset-file-missing'), JSON.stringify(problems));
  assert.ok(problems.some((item) => item.id === 'ref-dangling'), JSON.stringify(problems));
  for (const item of problems) {
    assert.ok(Object.keys(PROBLEM_CODES).includes(item.id), `id is a PROBLEM_CODES key: ${item.id}`);
    assert.equal(item.code, PROBLEM_CODES[item.id]);
    assert.equal(typeof item.message, 'string');
  }
});

test('an empty asset set normalizes to no entries and zero stats', async (t) => {
  const work = await makeWorkdir(t);
  await writeFullMd(work, '# Doc\n\nno images\n');
  await writeAssetManifest(work, { assets: [] });
  const registry = await registryFromManifest({
    workdir: work,
    manifest: await readYamlFile(path.join(work, 'assets', 'manifest.yaml')),
  });
  assert.deepEqual(registry.images, []);
  assert.equal(registry.stats.total, 0);
  assert.deepEqual(registry.stats['by-format'], {});
  assert.deepEqual(registry.stats.disposition, emptyDisposition());
  const { problems } = await validateRegistry(registry, { workdir: work, fullMd: '# Doc\n\nno images\n' });
  assert.deepEqual(problems, []);
});

test('an md identity workdir manifest is representable and normalizes to no entries', async (t) => {
  const work = await makeWorkdir(t);
  const input = path.join(work, 'sample.md');
  await writeFile(input, '# Doc\n\nplain text, no images\n', 'utf8');
  const outDir = path.join(work, 'out');
  await mkdir(outDir, { recursive: true });
  await writeState(outDir, initialState({ target: 'doc', source: 'sample.md' }));

  const prepared = await prepareSource({ input, outDir, log: () => {} }, { until: 'S0' });
  assert.equal(prepared.format, 'md');

  const manifest = await readYamlFile(path.join(outDir, 'assets', 'manifest.yaml'));
  assert.equal(manifest.format, 'md', 'the identity writes its own format into the manifest');
  assert.deepEqual(manifest.assets, []);
  assert.doesNotThrow(() => assertManifestRepresentable(manifest));

  const registry = await registryFromManifest({ workdir: outDir, manifest });
  assert.deepEqual(registry.images, []);
  assert.equal(registry['source-format'], 'md');
  assert.equal(registry.stats.total, 0);
});

test('the ref grammar recognizes all four forms and keeps the code-fence policy', () => {
  const forms = [
    ['media', '![a](media/a.png)'],
    ['doc', '![b](doc:imgs/page:1/b.png)'],
    ['mineru-locator', '![c](mineru-locator::doc:imgs/page:1/c.png)'],
    ['images/assets', '![d](images/assets/img-004.png)'],
  ];
  for (const [label, ref] of forms) {
    const single = scanAssetRefs(ref);
    assert.equal(single.refs.size, 1, `${label}: recognized`);
    assert.deepEqual(single.unsupported, [], label);
  }
  const text = [
    ...forms.map(([, ref]) => ref),
    '```',
    '![fenced](media/fenced.png)',
    '```',
    'inline `![code](doc:code.png)` span',
  ].join('\n');
  const { refs, unsupported } = scanAssetRefs(text);
  assert.deepEqual([...refs.keys()], ['media/a.png', 'doc:imgs/page:1/b.png', 'mineru-locator::doc:imgs/page:1/c.png', 'images/assets/img-004.png']);
  assert.deepEqual(unsupported, []);
});

// --- Phase 3: MinerU normalization ----------------------------------------

test('MinerU normalization: locator entries become locator-derived entries with preserved fields', async () => {
  const sample = await readYamlFile(S2_SAMPLE);
  const registry = registryFromMineru({
    workdir: '/tmp/sample-workdir',
    registry: sample,
    source: { name: 'sample.pdf', sha256Full: sample['source-sha256-full'] },
    sourceFormat: 'pdf',
  });
  assert.equal(registry.source, 'sample.pdf');
  assert.equal(registry['source-format'], 'pdf');
  assert.equal(registry['source-sha256'], sample['source-sha256-full'].slice(0, 12));
  assert.equal(registry['source-sha256-full'], sample['source-sha256-full']);
  assert.equal(registry['tool-version'], sample['tool-version']);
  for (const image of registry.images) {
    assert.match(image.assetId, /^asset-loc-[0-9a-f]{64}$/);
    assert.equal(image.assetId, assetIdFromLocator(image.file));
    assert.equal(image.shortId, shortIdOf(image.assetId));
    assert.match(image.file, /^mineru-locator::doc:/);
    assert.equal(image.origin, image.file.replace(/^mineru-locator::/, ''));
    assert.equal(image.format, 'png');
    assert.equal(image.refs, 0);
  }
  assert.deepEqual(registry.images.map((image) => image.seq).sort((left, right) => left - right), [1, 2, 3]);
});

test('a MinerU ref resolves through resolveRef in both spellings', async () => {
  const sample = await readYamlFile(S2_SAMPLE);
  const registry = registryFromMineru({
    workdir: '/tmp/sample-workdir',
    registry: sample,
    source: { name: 'sample.pdf', sha256Full: sample['source-sha256-full'] },
    sourceFormat: 'pdf',
  });
  const entry = resolveRef('doc:imgs/page:1/fig.png', registry);
  assert.ok(entry, 'doc: form resolves');
  assert.equal(entry.file, 'mineru-locator::doc:imgs/page:1/fig.png');
  assert.equal(resolveRef('mineru-locator::doc:imgs/page:1/fig.png', registry)?.assetId, entry.assetId);
  assert.equal(resolveRef('doc:imgs/page:1/absent.png', registry), null);
});

test('repeated locators dedupe to one entry with the minimum seq and the union of refs', () => {
  const registry = registryFromMineru({
    workdir: '/tmp/sample-workdir',
    registry: {
      doc: 'doc',
      images: [
        { seq: 4, file: 'mineru-locator::doc:x/page:0/a.png', page: 1, refs: 2 },
        { seq: 2, file: 'doc:x/page:0/a.png', page: 1, refs: 3 },
      ],
    },
    source: { name: 'sample.pdf', sha256Full: 'c'.repeat(64) },
    sourceFormat: 'pdf',
  });
  assert.equal(registry.images.length, 1);
  assert.equal(registry.images[0].seq, 2);
  assert.equal(registry.images[0].refs, 5);
  assert.equal(registry.images[0].assetId, assetIdFromLocator('doc:x/page:0/a.png'));
});

test('sourceFormat and a full source hash are required', () => {
  assert.throws(
    () => registryFromMineru({ workdir: '/tmp/w', registry: { images: [] }, source: { name: 'x.pdf', sha256Full: 'a'.repeat(64) } }),
    (error) => error.code === 'registry-invalid',
  );
  assert.throws(
    () => registryFromMineru({ workdir: '/tmp/w', registry: { images: [] }, source: { name: 'x.pdf', sha256Full: 'abc' }, sourceFormat: 'pdf' }),
    (error) => error.code === 'registry-invalid',
  );
});

// --- Phase 4: merge -------------------------------------------------------

function locatorRegistry({ assetRef = null, classification = null, verification = null, seq = 1 } = {}) {
  return {
    doc: 'doc',
    source: 'sample.pdf',
    'source-format': 'pdf',
    'source-sha256': 'a'.repeat(12),
    'source-sha256-full': 'a'.repeat(64),
    'tool-version': 'analyzed-pipeline s2 v1 (mineru standard)',
    images: [{
      seq,
      file: 'mineru-locator::doc:x/page:0/a.png',
      page: 1,
      'asset-ref': assetRef,
      classification,
      action: classification ? 'kept' : null,
      verification: verification ?? { status: 'extracted', confidence: 0.5, notes: '' },
    }],
    discarded: [],
  };
}

test('merge preserves a prior vision verdict across a producer re-export', () => {
  const existing = locatorRegistry({
    assetRef: 'images/assets/img-001.png',
    classification: 'photo',
    verification: { status: 'classified', confidence: 0.8, notes: 'photo' },
  });
  const incoming = locatorRegistry();

  const merged = mergeRegistry(existing, incoming);

  assert.equal(merged.images.length, 1);
  const [image] = merged.images;
  assert.equal(image.assetId, assetIdFromLocator('doc:x/page:0/a.png'));
  assert.equal(image.seq, 1);
  assert.equal(image['asset-ref'], 'images/assets/img-001.png', 'asset-ref is always preserved');
  assert.equal(image.classification, 'photo');
  assert.equal(image.action, 'kept');
  assert.equal(image.verification.status, 'classified');
  assert.equal(dispositionOf(merged).kept, 1, 'the S4 disposition derives from the preserved verdict');
});

test('merge preserves converted when the incoming entry carries no new classification', () => {
  const existing = locatorRegistry({
    assetRef: 'images/assets/img-001.png',
    classification: 'flow',
    verification: { status: 'textified', confidence: 0.9, notes: 'flow' },
  });
  existing.images[0].action = 'converted';
  existing.images[0].converted = { kind: 'mermaid', target: 'images/converted/img-001.mmd' };
  // registryFromManifest writes converted: null for every incoming entry.
  const incoming = locatorRegistry();
  incoming.images[0].converted = null;
  assert.equal(incoming.images[0].converted, null);

  const merged = mergeRegistry(existing, incoming);

  assert.deepEqual(merged.images[0].converted, { kind: 'mermaid', target: 'images/converted/img-001.mmd' });
  assert.equal(merged.images[0].classification, 'flow');
  assert.equal(merged.images[0].action, 'converted');
});

test('merging twice equals merging once (byte-identical)', () => {
  const existing = locatorRegistry({
    assetRef: 'images/assets/img-001.png',
    classification: 'photo',
    verification: { status: 'classified', confidence: 0.8, notes: 'photo' },
  });
  existing.discarded = [{ assetId: assetIdFromLocator('doc:x/page:0/gone.png'), seq: 2, file: 'mineru-locator::doc:x/page:0/gone.png', classification: 'logo' }];
  const incoming = locatorRegistry();
  incoming.images.push({
    seq: 3,
    file: 'mineru-locator::doc:x/page:0/b.png',
    page: 2,
  });

  const once = mergeRegistry(existing, incoming);
  const twice = mergeRegistry(once, incoming);

  assert.equal(dumpYaml(twice, { lineWidth: -1, noRefs: true }), dumpYaml(once, { lineWidth: -1, noRefs: true }));
  assert.deepEqual(once.images.map((image) => image.assetId), [...once.images.map((image) => image.assetId)].sort());
});

test('merge renumbers a new entry whose seq collides with a preserved one', () => {
  const base = { doc: 'doc', 'source-format': 'pptx', images: [{ file: 'mineru-locator::doc:x/page:0/a.png', seq: 1 }], discarded: [], stats: {} };
  const incoming = { doc: 'doc', 'source-format': 'pptx', images: [{ file: 'mineru-locator::doc:x/page:0/b.png', seq: 1 }], discarded: [], stats: {} };

  const merged = mergeRegistry(base, incoming);

  assert.equal(merged.images.length, 2);
  const seqs = merged.images.map((image) => image.seq);
  assert.equal(new Set(seqs).size, 2, 'seq values stay unique');
  const preserved = merged.images.find((image) => image.file === 'mineru-locator::doc:x/page:0/a.png');
  assert.equal(preserved.seq, 1, 'the base entry keeps its seq');
  const added = merged.images.find((image) => image.file === 'mineru-locator::doc:x/page:0/b.png');
  assert.equal(added.seq, 2, 'the colliding new entry is renumbered to max+1');
});

test('a legacy file-backed entry without a hash derives its id from the file bytes', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'asset-legacy-'));
  try {
    await mkdir(path.join(dir, 'media'), { recursive: true });
    const bytes = Buffer.from('png-bytes');
    await writeFile(path.join(dir, 'media', 'a.png'), bytes);

    const normalized = await normalizeRegistry({ doc: 'doc', images: [{ file: 'media/a.png', seq: 1 }] }, { workdir: dir });

    const [image] = normalized.images;
    const digest = createHash('sha256').update(bytes).digest('hex');
    assert.equal(image.sha256, digest);
    assert.equal(image.bytes, bytes.length);
    assert.equal(image.assetId, assetIdFromSha256(digest));
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('a legacy locator registry is normalized on read, keeping seq and asset-ref', async () => {
  const normalized = await normalizeRegistry({
    doc: 'doc',
    images: [{ seq: 7, file: 'mineru-locator::doc:x/page:0/a.png', page: 1, 'asset-ref': 'images/assets/img-007.png' }],
  });
  const [image] = normalized.images;
  assert.equal(image.assetId, assetIdFromLocator('doc:x/page:0/a.png'));
  assert.equal(image.seq, 7);
  assert.equal(image['asset-ref'], 'images/assets/img-007.png');
  assert.equal(image.shortId, shortIdOf(image.assetId));
});

test('an exported asset keeps its locator id, verification and exported path across merge', async () => {
  const existing = locatorRegistry({
    assetRef: 'images/assets/img-001.png',
    classification: 'table',
    verification: { status: 'textified', confidence: 0.9, notes: 'table' },
  });
  existing.images[0].sha256 = 'd'.repeat(64);
  existing.images[0].bytes = 42;

  const incoming = registryFromMineru({
    workdir: '/tmp/w',
    registry: { doc: 'doc', images: [{ seq: 9, file: 'doc:x/page:0/a.png', page: 1 }] },
    source: { name: 'sample.pdf', sha256Full: 'a'.repeat(64) },
    sourceFormat: 'pdf',
  });
  const merged = mergeRegistry(existing, incoming);
  assert.equal(merged.images[0].assetId, assetIdFromLocator('doc:x/page:0/a.png'));
  assert.equal(merged.images[0].sha256, 'd'.repeat(64), 'exported content hash is not erased by a null producer field');
  assert.equal(merged.images[0].bytes, 42);
  assert.equal(merged.images[0]['asset-ref'], 'images/assets/img-001.png');
  assert.equal(merged.images[0].verification.status, 'textified');
  assert.equal(merged.images[0].seq, 1, 'the preserved seq wins over the producer seq');
});

test('a new incoming classification replaces the prior verdict', () => {
  const existing = locatorRegistry({ classification: 'photo', verification: { status: 'classified', confidence: 0.5, notes: 'old' } });
  const incoming = locatorRegistry({ classification: 'table', verification: { status: 'classified', confidence: 0.9, notes: 'new' } });
  const merged = mergeRegistry(existing, incoming);
  assert.equal(merged.images[0].classification, 'table');
  assert.equal(merged.images[0].verification.notes, 'new');
  assert.equal(dispositionOf(merged).byClass.table, 1);
});

test('merge unions aliases and dedupes top-level discarded by assetId', () => {
  const id = assetIdFromSha256('e'.repeat(64));
  const existing = {
    images: [{ assetId: id, file: 'media/a.png', aliases: ['media/z.png'], sha256: 'e'.repeat(64) }],
    discarded: [{ assetId: id, seq: 2, file: 'media/a.png', classification: 'logo' }],
  };
  const incoming = {
    images: [{ assetId: id, file: 'media/a.png', aliases: ['media/b.png'] }],
    discarded: [{ assetId: id, seq: 9, file: 'media/a.png', classification: 'logo' }],
  };
  const merged = mergeRegistry(existing, incoming);
  assert.deepEqual(merged.images[0].aliases, ['media/b.png', 'media/z.png']);
  assert.equal(merged.discarded.length, 1);
  assert.equal(merged.discarded[0].seq, 2);
});

test('disposition keeps every S4 key and counts discarded entries', () => {
  const registry = finalizeForDisposition();
  const disposition = dispositionOf(registry);
  assert.deepEqual(Object.keys(disposition), [...DISPOSITION_FIELDS]);
  assert.equal(disposition.converted, 1);
  assert.equal(disposition.textified, 1);
  assert.equal(disposition.removed, 1);
  assert.equal(disposition.kept, 1);
  assert.equal(disposition.discarded, 1);
  assert.deepEqual(disposition.byClass, { logo: 1, photo: 1, table: 1 });

  function finalizeForDisposition() {
    return {
      images: [
        { assetId: assetIdFromSha256('1'.repeat(64)), action: 'converted', classification: 'table', verification: { status: 'textified' } },
        { assetId: assetIdFromSha256('2'.repeat(64)), action: 'removed', classification: 'logo', verification: { status: 'removed' } },
        { assetId: assetIdFromSha256('3'.repeat(64)), action: 'kept', classification: 'photo', verification: { status: 'kept' } },
      ],
      discarded: [{ assetId: assetIdFromSha256('2'.repeat(64)), seq: 2, file: 'media/b.png', classification: 'logo' }],
    };
  }
});

test('refreshRefs re-counts refs by resolved asset after a markdown rewrite', () => {
  const registry = emptyRegistry({
    images: [
      { assetId: assetIdFromSha256('1'.repeat(64)), file: 'media/a.png' },
      { assetId: assetIdFromSha256('2'.repeat(64)), file: 'media/b.png' },
    ],
  });
  refreshRefs(registry, '# Doc\n\n![a](media/a.png)\n\n![a2](media/a.png)\n');
  assert.deepEqual(registry.images.map((image) => [image.file, image.refs]), [['media/a.png', 2], ['media/b.png', 0]]);
});

test('normalizeRef unifies doc spellings and never touches other refs', () => {
  assert.equal(normalizeRef('doc:x/page:0/a.png'), 'doc:x/page:0/a.png');
  assert.equal(normalizeRef('mineru-locator::doc:x/page:0/a.png'), 'doc:x/page:0/a.png');
  assert.equal(normalizeRef('./media/a.png'), 'media/a.png');
  assert.equal(normalizeRef('media\\a.png'), 'media/a.png');
});
