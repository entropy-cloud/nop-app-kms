// tests/conversion-workdir.test.mjs — the canonical workdir contract and materializer.
//
// Every conversion result is crafted in a temporary directory; nothing here
// invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { chmod, lstat, mkdir, mkdtemp, readFile, readdir, rm, symlink, truncate, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import { OFFICE_ENGINE_DEFAULTS } from '../src/config.mjs';
import { MEDIA_EXTENSIONS, writeManifest } from '../src/core/office-manifest.mjs';
import {
  AI_MARKDOWN_OUTLINE_SOURCE,
  CONVERSION_META_FIELDS,
  CONVERSION_PUBLISH_ORDER,
  CONVERSION_STAGING_PREFIX,
  CONVERSION_SUMMARY_FIELDS,
  CONVERSION_WORKDIR_ERROR_CODES,
  CONVERSION_WORKDIR_LAYOUT,
  ConversionWorkdirError,
  HTML_EXTENSIONS,
  MARKDOWN_OUTLINE_SOURCE,
  OUTLINE_AI_SOURCES,
  OUTLINE_SOURCES,
  PAGE_MODEL_NONE,
  materializeConversion,
  outlineFromMarkdown,
} from '../src/core/conversion-workdir.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const SOURCE_SHA = 'c'.repeat(64);

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'conversion-workdir-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function exists(target) {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
}

const workdirError = (code, detail) => (error) => {
  assert.ok(error instanceof ConversionWorkdirError, `expected ConversionWorkdirError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  if (detail !== undefined) assert.equal(error.detail, detail);
  return true;
};

/**
 * Craft one WI4/WI5-style conversion result in `<root>/<outName>`.
 *
 * `manifestOverride` rewrites the written manifest (used to build states the
 * schema itself refuses); `provenanceExtra` overrides provenance fields.
 */
async function craftConversion(root, {
  outName = 'work',
  format = 'odt',
  target = 'md',
  engine = 'officeparser',
  engineVersion = '8.4.1',
  sourceName = 'input.odt',
  markdown = '# One\n\ntext\n\n## Two\n\ntext\n',
  assets = [],
  summaryExtra = {},
  manifestOverride = null,
  provenanceExtra = {},
} = {}) {
  const outDir = path.join(root, outName);
  await mkdir(path.join(outDir, 'media'), { recursive: true });
  await writeFile(path.join(outDir, 'out.md'), markdown);
  const records = [];
  for (const asset of assets) {
    await writeFile(path.join(outDir, 'media', asset.name), asset.bytes);
    records.push({
      name: asset.name,
      origin: asset.origin ?? `Pictures/${asset.name}`,
      bytes: asset.bytes.length,
      sha256: sha256(asset.bytes),
      refs: asset.refs ?? 0,
    });
  }
  const summary = {
    sourceMedia: records.length,
    engineMedia: 0,
    extracted: records.length,
    referenced: records.filter((record) => record.refs > 0).length,
    unreferenced: records.filter((record) => record.refs === 0).length,
    totalRefs: records.reduce((total, record) => total + record.refs, 0),
    ...summaryExtra,
  };
  const manifestPath = await writeManifest({
    outDir,
    format,
    target,
    converter: { engine, version: engineVersion, argvTemplate: [] },
    source: { name: sourceName, sha256: SOURCE_SHA },
    assets: records,
    summary,
  });
  if (manifestOverride) {
    const manifest = parseYaml(await readFile(manifestPath, 'utf8'));
    await writeFile(manifestPath, dumpYaml(manifestOverride(manifest), { lineWidth: -1, noRefs: true }));
  }
  return {
    outDir,
    outputPath: path.join(outDir, 'out.md'),
    mediaDir: path.join(outDir, 'media'),
    manifestPath,
    assets: records,
    summary,
    provenance: {
      engine,
      engineVersion,
      format,
      target,
      argvTemplate: [],
      sourceSha256: SOURCE_SHA,
      manifestSha256: sha256(await readFile(manifestPath)),
      ...provenanceExtra,
    },
  };
}

async function writeHtml(root, name = 'artifact.html', text = '<p>hi</p>\n') {
  const file = path.join(root, name);
  await writeFile(file, text);
  return file;
}

async function stagingDirs(outDir) {
  return (await readdir(outDir)).filter((name) => name.startsWith(CONVERSION_STAGING_PREFIX));
}

// --- contract constants ---------------------------------------------------

test('the canonical contract constants are the pinned layout and vocabularies', () => {
  assert.deepEqual(CONVERSION_WORKDIR_LAYOUT, {
    conversionDir: 'conversion',
    fullMd: 'conversion/full.md',
    fullHtml: 'conversion/full.html',
    meta: 'conversion/meta.yaml',
    mediaDir: 'media',
    manifest: 'assets/manifest.yaml',
    outline: 'outline.yaml',
    outlineAi: 'outline.ai.yaml',
    outlineAiInvalid: 'outline.ai.yaml.invalid',
  });
  assert.deepEqual(OUTLINE_SOURCES, ['pdf-outline', 'ai-reconstruct', 'markdown-headings']);
  // The AI outline has its own provenance enum: outline.yaml stays canonical.
  assert.deepEqual(OUTLINE_AI_SOURCES, ['ai-reconstruct-markdown']);
  assert.equal(AI_MARKDOWN_OUTLINE_SOURCE, 'ai-reconstruct-markdown');
  assert.equal(OUTLINE_SOURCES.includes(AI_MARKDOWN_OUTLINE_SOURCE), false, 'the AI outline source never enters outline.yaml');
  assert.equal(MARKDOWN_OUTLINE_SOURCE, 'markdown-headings');
  assert.equal(PAGE_MODEL_NONE, 'none');
  assert.deepEqual(CONVERSION_META_FIELDS, ['format', 'target', 'converter', 'source', 'summary', 'html']);
  assert.deepEqual(CONVERSION_SUMMARY_FIELDS, ['sourceMedia', 'engineMedia', 'extracted', 'referenced', 'unreferenced', 'totalRefs']);
  assert.deepEqual(HTML_EXTENSIONS, ['.html', '.htm', '.shtml']);
  assert.equal(CONVERSION_STAGING_PREFIX, '.canonical-tmp-');
  assert.deepEqual(CONVERSION_PUBLISH_ORDER, ['outline', 'meta', 'full.html', 'manifest', 'full.md']);
  assert.deepEqual(CONVERSION_WORKDIR_ERROR_CODES, [
    'destination',
    'source-mismatch',
    'html-invalid',
    'manifest-invalid',
    'rollback',
    'publish-failed',
  ]);
});

// --- outlineFromMarkdown --------------------------------------------------

test('outlineFromMarkdown maps ATX headings to S0 entries and ignores fenced code', () => {
  const text = [
    '# One',
    'body',
    '```md',
    '# not a heading',
    '```',
    '## Two',
    '~~~',
    '### also not a heading',
    '~~~',
    '####   ',
    '# One',
    '### Three',
    '  ## Indented heading',
  ].join('\n');

  assert.deepEqual(outlineFromMarkdown(text, { target: 'md', source: 'input.odt' }), {
    target: 'md',
    source: 'input.odt',
    'outline-source': 'markdown-headings',
    'total-pages': 0,
    'page-model': 'none',
    entries: [
      { title: 'One', depth: 1, page: null },
      { title: 'Two', depth: 2, page: null },
      { title: 'Three', depth: 3, page: null },
      { title: 'Indented heading', depth: 2, page: null },
    ],
    stats: { entries: 4, 'max-depth': 3, 'unresolved-pages': 4 },
  });
});

test('outlineFromMarkdown keeps an empty outline at max-depth 0', () => {
  const outline = outlineFromMarkdown('no headings here\n', { target: 'md', source: 'x.txt' });
  assert.deepEqual(outline.entries, []);
  assert.deepEqual(outline.stats, { entries: 0, 'max-depth': 0, 'unresolved-pages': 0 });
  assert.equal(outline['total-pages'], 0);
  assert.equal(outline['page-model'], 'none');
});

test('outlineFromMarkdown strips a closing hash sequence and keeps the first duplicate', () => {
  const outline = outlineFromMarkdown('# Title ###\n# title\n## TITLE\n', { target: 'md', source: 'x.md' });
  assert.deepEqual(outline.entries, [{ title: 'Title', depth: 1, page: null }]);
});

// --- materializeConversion success paths ----------------------------------

test('materializeConversion publishes the canonical layout in place (md only)', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const result = await materializeConversion({ conversion, outDir: conversion.outDir });

  assert.deepEqual(result, {
    fullMdPath: path.join(conversion.outDir, 'conversion', 'full.md'),
    fullHtmlPath: null,
    metaPath: path.join(conversion.outDir, 'conversion', 'meta.yaml'),
    outlinePath: path.join(conversion.outDir, 'outline.yaml'),
    manifestPath: path.join(conversion.outDir, 'assets', 'manifest.yaml'),
  });
  assert.deepEqual((await readdir(conversion.outDir)).sort(), ['assets', 'conversion', 'media', 'outline.yaml']);
  assert.deepEqual((await readdir(path.join(conversion.outDir, 'conversion'))).sort(), ['full.md', 'meta.yaml']);
  assert.deepEqual(await stagingDirs(conversion.outDir), []);
  assert.equal(await readFile(result.fullMdPath, 'utf8'), '# One\n\ntext\n\n## Two\n\ntext\n');

  const meta = parseYaml(await readFile(result.metaPath, 'utf8'));
  assert.deepEqual(Object.keys(meta), CONVERSION_META_FIELDS);
  assert.deepEqual(meta, {
    format: 'odt',
    target: 'md',
    converter: { engine: 'officeparser', version: '8.4.1', argvTemplate: [] },
    source: { name: 'input.odt', sha256: SOURCE_SHA },
    summary: conversion.summary,
    html: false,
  });

  const outline = parseYaml(await readFile(result.outlinePath, 'utf8'));
  assert.equal(outline.target, 'md');
  assert.equal(outline.source, 'input.odt');
  assert.equal(outline['outline-source'], MARKDOWN_OUTLINE_SOURCE);
  assert.deepEqual(outline.entries.map((entry) => [entry.title, entry.depth, entry.page]), [
    ['One', 1, null],
    ['Two', 2, null],
  ]);

  for (const file of [result.metaPath, result.outlinePath, result.manifestPath]) {
    const text = await readFile(file, 'utf8');
    assert.ok(!text.includes(conversion.outDir), `${file} carries no absolute path`);
    assert.ok(!text.includes(root), `${file} carries no absolute path`);
    assert.doesNotMatch(text, /timestamp|generatedAt|time:/);
  }
});

test('materializeConversion copies an external html artifact and never moves it', async (t) => {
  const root = await makeWorkdir(t);
  for (const extension of HTML_EXTENSIONS) {
    const conversion = await craftConversion(root, { outName: `work-${extension.slice(1)}` });
    const htmlText = `<html><body>${extension}</body></html>\n`;
    const htmlPath = await writeHtml(root, `artifact${extension}`, htmlText);

    const result = await materializeConversion({ conversion, outDir: conversion.outDir, htmlPath });

    assert.equal(result.fullHtmlPath, path.join(conversion.outDir, 'conversion', 'full.html'));
    assert.equal(await readFile(result.fullHtmlPath, 'utf8'), htmlText);
    assert.equal(await readFile(htmlPath, 'utf8'), htmlText, 'the source artifact is copied, never moved');
    assert.equal(parseYaml(await readFile(result.metaPath, 'utf8')).html, true);
  }
});

test('every representable media extension gets role image from the extension', async (t) => {
  const root = await makeWorkdir(t);
  const assets = MEDIA_EXTENSIONS.map((extension, index) => ({
    name: `image-${index}${extension}`,
    bytes: Buffer.from(`media-${extension}\n`),
    refs: 0,
  })).sort((left, right) => (left.name < right.name ? -1 : 1));
  const conversion = await craftConversion(root, { assets });
  assert.equal(parseYaml(await readFile(conversion.manifestPath, 'utf8')).assets.some((asset) => asset.role !== undefined), false);

  const result = await materializeConversion({ conversion, outDir: conversion.outDir });
  const manifest = parseYaml(await readFile(result.manifestPath, 'utf8'));

  assert.equal(manifest.assets.length, MEDIA_EXTENSIONS.length);
  for (const asset of manifest.assets) {
    assert.equal(asset.role, 'image', asset.name);
    assert.equal(asset['role-source'], 'extension', asset.name);
    assert.equal(asset.path, `media/${asset.name}`);
    assert.equal(asset.sha256, sha256(await readFile(path.join(conversion.outDir, 'media', asset.name))));
  }
  assert.deepEqual(await readdir(path.join(conversion.outDir, 'media')), [...MEDIA_EXTENSIONS.map((extension, index) => `image-${index}${extension}`)].sort());
});

test('image references stay workdir-root-relative, never relative to conversion/', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root, {
    markdown: '# Picture\n\n![a](media/a.png)\n',
    assets: [{ name: 'a.png', bytes: Buffer.from('png-bytes\n'), refs: 1 }],
  });
  const result = await materializeConversion({ conversion, outDir: conversion.outDir });

  await readFile(path.join(conversion.outDir, 'media', 'a.png'));
  assert.equal(await exists(path.join(conversion.outDir, 'conversion', 'media', 'a.png')), false);
  assert.match(await readFile(result.fullMdPath, 'utf8'), /!\[a\]\(media\/a\.png\)/);
});

test('meta.yaml keeps exactly the v1 summary and strips legacy skippedAssets', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root, { summaryExtra: { skippedAssets: 2 } });
  const result = await materializeConversion({ conversion, outDir: conversion.outDir });
  const meta = parseYaml(await readFile(result.metaPath, 'utf8'));
  assert.deepEqual(Object.keys(meta.summary), CONVERSION_SUMMARY_FIELDS);
  assert.equal(meta.summary.skippedAssets, undefined);
});

test('two independent materializations are byte-identical', async (t) => {
  const root = await makeWorkdir(t);
  const first = await craftConversion(root, { outName: 'first', assets: [{ name: 'a.png', bytes: Buffer.from('a\n'), refs: 1 }] });
  const second = await craftConversion(root, { outName: 'second', assets: [{ name: 'a.png', bytes: Buffer.from('a\n'), refs: 1 }] });
  const a = await materializeConversion({ conversion: first, outDir: first.outDir });
  const b = await materializeConversion({ conversion: second, outDir: second.outDir });

  for (const key of ['fullMdPath', 'outlinePath', 'metaPath', 'manifestPath']) {
    assert.deepEqual(await readFile(a[key]), await readFile(b[key]), `${key} is deterministic`);
  }
});

// --- materializeConversion refusals --------------------------------------

test('a conversion result outside outDir is source-mismatch', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const other = path.join(root, 'other');
  await mkdir(other);

  for (const [detail, override] of [
    ['output', { outputPath: path.join(other, 'out.md') }],
    ['media', { mediaDir: path.join(other, 'media') }],
    ['manifest', { manifestPath: path.join(other, 'assets', 'manifest.yaml') }],
  ]) {
    await assert.rejects(
      materializeConversion({ conversion: { ...conversion, ...override }, outDir: conversion.outDir }),
      workdirError('source-mismatch', detail),
      detail,
    );
  }
  assert.equal(await exists(path.join(conversion.outDir, 'outline.yaml')), false);
});

test('htmlPath is validated before anything is published', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const inside = path.join(conversion.outDir, 'artifact.html');
  await writeFile(inside, '<p>inside</p>\n');
  const real = await writeHtml(root, 'real.html');
  const link = path.join(root, 'link.html');
  await symlink(real, link);
  const wrongExtension = await writeHtml(root, 'artifact.txt');
  const directory = path.join(root, 'directory.html');
  await mkdir(directory);
  const oversized = path.join(root, 'oversized.html');
  await writeFile(oversized, '');
  await truncate(oversized, OFFICE_ENGINE_DEFAULTS['max-input-bytes'] + 1);

  for (const [detail, htmlPath] of [
    ['path', ''],
    ['inside-out-dir', inside],
    ['missing', path.join(root, 'missing.html')],
    ['symlink', link],
    ['extension', wrongExtension],
    ['not-a-file', directory],
    ['too-large', oversized],
  ]) {
    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir, htmlPath }),
      workdirError('html-invalid', detail),
      detail,
    );
    assert.deepEqual(await stagingDirs(conversion.outDir), []);
    assert.equal(await exists(path.join(conversion.outDir, 'outline.yaml')), false);
  }
});

test('a manifest that disagrees with the provenance is manifest-invalid', async (t) => {
  const root = await makeWorkdir(t);
  const cases = [
    ['format', { provenanceExtra: { format: 'rtf' } }],
    ['target', { provenanceExtra: { target: 'shtml' } }],
    ['source-sha256', { provenanceExtra: { sourceSha256: 'd'.repeat(64) } }],
    ['provenance', { provenanceExtra: null }],
  ];
  for (const [detail, options] of cases) {
    const conversion = await craftConversion(root, { outName: `work-${detail}`, ...options });
    if (options.provenanceExtra === null) conversion.provenance = undefined;
    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir }),
      workdirError('manifest-invalid', detail),
      detail,
    );
    assert.equal(await exists(path.join(conversion.outDir, 'outline.yaml')), false);
  }
});

test('an unreadable or unparsable manifest is manifest-invalid', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  await writeFile(conversion.manifestPath, 'assets: [not: valid\n');
  await assert.rejects(materializeConversion({ conversion, outDir: conversion.outDir }), workdirError('manifest-invalid', 'manifest-yaml'));
  await rm(conversion.manifestPath);
  await assert.rejects(materializeConversion({ conversion, outDir: conversion.outDir }), workdirError('manifest-invalid', 'manifest-read'));
});

test('an asset with an unknown extension is not representable', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root, {
    manifestOverride: (manifest) => ({
      ...manifest,
      assets: [...manifest.assets, {
        name: 'x.svm', path: 'media/x.svm', origin: 'Pictures/x.svm', bytes: 1, sha256: 'a'.repeat(64), status: 'unreferenced', refs: 0,
      }],
    }),
  });
  await assert.rejects(materializeConversion({ conversion, outDir: conversion.outDir }), workdirError('manifest-invalid'));
  assert.ok(await exists(path.join(conversion.outDir, 'out.md')));
});

test('every canonical destination is refused when it already exists', async (t) => {
  const root = await makeWorkdir(t);
  for (const relative of [CONVERSION_WORKDIR_LAYOUT.fullMd, CONVERSION_WORKDIR_LAYOUT.fullHtml, CONVERSION_WORKDIR_LAYOUT.meta, CONVERSION_WORKDIR_LAYOUT.outline]) {
    const conversion = await craftConversion(root, { outName: `work-${relative.replace(/[^a-z.]/g, '-')}` });
    const destination = path.join(conversion.outDir, relative);
    await mkdir(path.dirname(destination), { recursive: true });
    await writeFile(destination, 'keep me\n');
    const manifestBefore = await readFile(conversion.manifestPath);

    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir }),
      workdirError('destination', relative),
      relative,
    );
    assert.equal(await readFile(destination, 'utf8'), 'keep me\n');
    assert.deepEqual(await readFile(conversion.manifestPath), manifestBefore);
    assert.ok(await exists(conversion.outputPath), `${relative}: out.md stays in place`);
  }
});

// --- rollback -------------------------------------------------------------

test('a rename failure rolls back every published file', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const conversionDir = path.join(conversion.outDir, 'conversion');
  const manifestBefore = await readFile(conversion.manifestPath);
  await mkdir(conversionDir);
  await chmod(conversionDir, 0o555);
  try {
    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir }),
      workdirError('publish-failed', 'meta'),
    );
  } finally {
    await chmod(conversionDir, 0o755);
  }

  assert.equal(await exists(path.join(conversion.outDir, 'outline.yaml')), false, 'the published outline is removed');
  assert.deepEqual(await readdir(conversionDir), [], 'no canonical file survives');
  assert.ok(await exists(conversion.outputPath), 'out.md is untouched');
  assert.deepEqual(await readFile(conversion.manifestPath), manifestBefore, 'the manifest is untouched');
  assert.deepEqual(await stagingDirs(conversion.outDir), [], 'the staging directory is removed');
});

test('a manifest rename failure rolls back the files published before it', async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const assetsDir = path.join(conversion.outDir, 'assets');
  const htmlPath = await writeHtml(root, 'artifact.html');
  const manifestBefore = await readFile(conversion.manifestPath);
  await chmod(assetsDir, 0o555);
  try {
    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir, htmlPath }),
      workdirError('publish-failed', 'manifest'),
    );
  } finally {
    await chmod(assetsDir, 0o755);
  }

  for (const relative of ['outline.yaml', 'conversion/meta.yaml', 'conversion/full.html']) {
    assert.equal(await exists(path.join(conversion.outDir, relative)), false, relative);
  }
  assert.ok(await exists(conversion.outputPath));
  assert.deepEqual(await readFile(conversion.manifestPath), manifestBefore);
  assert.deepEqual(await stagingDirs(conversion.outDir), []);
});

test('a commit-point rename failure restores the original manifest', {
  skip: process.platform === 'darwin' ? false : 'chflags is macOS-only',
}, async (t) => {
  const root = await makeWorkdir(t);
  const conversion = await craftConversion(root);
  const htmlPath = await writeHtml(root, 'artifact.html');
  const manifestBefore = await readFile(conversion.manifestPath);
  const flags = (args) => {
    const result = spawnSync('chflags', args, { encoding: 'utf8' });
    assert.equal(result.status, 0, result.stderr);
  };
  flags(['uchg', conversion.outputPath]);
  try {
    await assert.rejects(
      materializeConversion({ conversion, outDir: conversion.outDir, htmlPath }),
      workdirError('publish-failed', 'full.md'),
    );
  } finally {
    flags(['nouchg', conversion.outputPath]);
  }

  assert.deepEqual(await readFile(conversion.manifestPath), manifestBefore, 'the manifest is restored byte-for-byte');
  for (const relative of ['outline.yaml', 'conversion/meta.yaml', 'conversion/full.html', 'conversion/full.md']) {
    assert.equal(await exists(path.join(conversion.outDir, relative)), false, relative);
  }
  assert.ok(await exists(conversion.outputPath), 'the immutable out.md was never moved');
  assert.deepEqual(await stagingDirs(conversion.outDir), []);
});
