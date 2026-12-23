// tests/office-manifest.test.mjs — the shared manifest, ref scan, media rules and publish.
//
// Pure and filesystem-local: temporary directories only, no engine, no network.

import assert from 'node:assert/strict';
import { mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { load as parseYaml } from 'js-yaml';

import {
  ASSET_ROLES,
  CONVERT_TARGETS,
  FORMATS,
  MANIFEST_VERSION,
  MEDIA_EXTENSIONS,
  OFFICE_MEDIA_PREFIXES,
  ROLE_SOURCES,
  OfficeConvertError,
  assertManifestRepresentable,
  defaultRole,
  isAllowedMediaName,
  publishAtomically,
  scanImageRefs,
  writeManifest,
} from '../src/core/office-manifest.mjs';
import { SOURCE_FORMATS } from '../src/core/source-adapter.mjs';

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-manifest-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

const manifestError = (detail) => (error) => {
  assert.ok(error instanceof OfficeConvertError, `expected OfficeConvertError, got ${error?.name}`);
  assert.equal(error.code, 'manifest-invalid');
  if (detail !== undefined) assert.equal(error.detail, detail);
  return true;
};

const asset = (name, refs = 0) => ({
  name,
  path: `media/${name}`,
  origin: `word/media/${name}`,
  bytes: 3,
  sha256: 'a'.repeat(64),
  refs,
  status: refs > 0 ? 'referenced' : 'unreferenced',
});

function validManifest(overrides = {}) {
  const assets = overrides.assets ?? [asset('a.png', 1)];
  return {
    version: MANIFEST_VERSION,
    format: 'docx',
    target: 'md',
    converter: { engine: 'nop-cli', version: '2.0', argvTemplate: ['convert', '-o', 'out.md', 'input.docx'] },
    source: { name: 'input.docx', sha256: 'b'.repeat(64) },
    assets,
    summary: {
      sourceMedia: assets.length,
      engineMedia: 0,
      extracted: assets.length,
      referenced: assets.filter((item) => item.refs > 0).length,
      unreferenced: assets.filter((item) => item.refs === 0).length,
      totalRefs: assets.reduce((total, item) => total + item.refs, 0),
    },
    ...overrides,
  };
}

test('the manifest schema constants are the closed sets the adapters rely on', () => {
  assert.equal(MANIFEST_VERSION, 1);
  // The manifest represents every markdown-native source format: the pdf path
  // never writes this manifest and html is refused before conversion.
  assert.deepEqual([...FORMATS].sort(), SOURCE_FORMATS.filter((format) => format !== 'pdf' && format !== 'html').sort());
  assert.deepEqual(CONVERT_TARGETS, { ooxml: ['md'], legacy: ['md'] });
  assert.deepEqual(OFFICE_MEDIA_PREFIXES, {
    docx: 'word/media/',
    pptx: 'ppt/media/',
    xlsx: 'xl/media/',
    odt: 'Pictures/',
    ods: 'Pictures/',
    odp: 'Pictures/',
  });
  assert.ok(MEDIA_EXTENSIONS.includes('.png'));
  assert.ok(!MEDIA_EXTENSIONS.includes('.svm'), 'ODF vector shapes are not representable media');
  for (const format of ['doc', 'xls', 'ppt', 'rtf']) assert.equal(OFFICE_MEDIA_PREFIXES[format], undefined);
});

test('isAllowedMediaName accepts single-segment allowed media and refuses everything else', () => {
  for (const name of ['a.png', 'photo.JPEG', 'x.svg', 'y.emf']) assert.equal(isAllowedMediaName(name), true, name);
  for (const name of ['a.svm', 'a.bin', 'no-extension', '../a.png', 'dir/a.png', 'a\\b.png', '', '.', '..', null, 42]) {
    assert.equal(isAllowedMediaName(name), false, String(name));
  }
});

test('scanImageRefs counts resolvable refs, strips angle brackets and ignores code', () => {
  const text = '![a](media/a.png)\n![b](<media/b.png>)\n![a](media/a.png)\n`![x](media/x.png)`\n';
  const { refs, unsupported } = scanImageRefs(text);
  assert.deepEqual([...refs.entries()], [['a.png', 2], ['b.png', 1]]);
  assert.deepEqual(unsupported, []);
});

test('scanImageRefs returns the raw unsupported forms instead of dropping them', () => {
  const text = '![a][id]\n\n<img src="media/a.png">\n\n[id]: media/a.png\n';
  const { refs, unsupported } = scanImageRefs(text);
  assert.deepEqual([...refs.keys()], []);
  assert.deepEqual(unsupported, ['![a][id]', '<img src="media/a.png">', '[id]: media/a.png']);
});

test('scanImageRefs keeps the documented heuristic: indented code is scanned', () => {
  const { refs } = scanImageRefs('    ![indented](media/indented.png)\n');
  assert.deepEqual([...refs.keys()], ['indented.png']);
});

test('a valid OOXML manifest is representable', () => {
  assert.doesNotThrow(() => assertManifestRepresentable(validManifest()));
});

test('an ODF manifest with Pictures/ assets is representable', () => {
  const manifest = validManifest({ format: 'odt', assets: [asset('a.png', 0)] });
  manifest.summary.sourceMedia = 1;
  assert.doesNotThrow(() => assertManifestRepresentable(manifest));
});

test('a missing media prefix means no assets expected, never an invalid format', () => {
  assert.doesNotThrow(() => assertManifestRepresentable(validManifest({ format: 'doc', assets: [] })));
  assert.doesNotThrow(() => assertManifestRepresentable(validManifest({ format: 'rtf', assets: [] })));
  assert.throws(() => assertManifestRepresentable(validManifest({ format: 'doc', assets: [asset('a.png')] })), manifestError('asset-set'));
});

test('assertManifestRepresentable refuses an unknown format and a wrong target', () => {
  assert.throws(() => assertManifestRepresentable(validManifest({ format: 'pdf' })), manifestError('asset-set'));
  assert.throws(() => assertManifestRepresentable(validManifest({ target: 'shtml' })), manifestError('asset-set'));
  assert.throws(() => assertManifestRepresentable(validManifest({ format: 'odt', target: 'shtml', assets: [] })), manifestError('asset-set'));
});

test('assertManifestRepresentable refuses unsafe, duplicate and unsorted assets', () => {
  assert.throws(() => assertManifestRepresentable(validManifest({ assets: [asset('a.svm')] })), manifestError('asset-set'));
  assert.throws(() => assertManifestRepresentable(validManifest({ assets: [asset('b.png'), asset('a.png')] })), manifestError('asset-set'));
  assert.throws(
    () => assertManifestRepresentable(validManifest({ assets: [asset('a.png'), { ...asset('A.PNG'), path: 'media/A.PNG' }] })),
    manifestError('asset-set'),
  );
});

test('assertManifestRepresentable refuses a summary that disagrees with the assets', () => {
  const manifest = validManifest();
  manifest.summary.totalRefs = 2;
  assert.throws(() => assertManifestRepresentable(manifest), manifestError('asset-set'));
});

// --- optional canonical role fields --------------------------------------

test('defaultRole maps representable media to image and everything else to unknown', () => {
  assert.deepEqual(ASSET_ROLES, ['image', 'unknown']);
  assert.deepEqual(ROLE_SOURCES, ['extension']);
  for (const extension of MEDIA_EXTENSIONS) assert.equal(defaultRole(extension), 'image', extension);
  assert.equal(defaultRole('.PNG'), 'image', 'the extension is compared case-insensitively');
  for (const extension of ['.svm', '.bin', '', null, undefined, 'png']) assert.equal(defaultRole(extension), 'unknown', String(extension));
});

test('the optional role and role-source pair is validated together', () => {
  const withRole = (role, roleSource) => validManifest({
    assets: [{
      ...asset('a.png', 1),
      ...(role === undefined ? {} : { role }),
      ...(roleSource === undefined ? {} : { 'role-source': roleSource }),
    }],
  });

  assert.doesNotThrow(() => assertManifestRepresentable(validManifest()), 'the WI4/WI5 shape carries neither field');
  assert.doesNotThrow(() => assertManifestRepresentable(withRole('image', 'extension')));
  assert.doesNotThrow(() => assertManifestRepresentable(withRole('unknown', 'extension')));

  for (const [role, roleSource] of [
    ['image', undefined],
    [undefined, 'extension'],
    ['video', 'extension'],
    ['image', 'vision'],
    [null, 'extension'],
    ['image', null],
  ]) {
    assert.throws(() => assertManifestRepresentable(withRole(role, roleSource)), manifestError('asset-set'), `${role}/${roleSource}`);
  }
});

test('writeManifest keeps the role fields only when the caller supplies them', async (t) => {
  const root = await makeWorkdir(t);
  const fields = {
    format: 'odt',
    target: 'md',
    converter: { engine: 'officeparser', version: '8.4.1', argvTemplate: [] },
    source: { name: 'input.odt', sha256: 'c'.repeat(64) },
    summary: { sourceMedia: 1, engineMedia: 0, extracted: 1, referenced: 0, unreferenced: 1, totalRefs: 0 },
  };
  const plain = await writeManifest({ outDir: path.join(root, 'plain'), ...fields, assets: [asset('a.png', 0)] });
  assert.deepEqual(Object.keys(parseYaml(await readFile(plain, 'utf8')).assets[0]), [
    'name', 'path', 'origin', 'bytes', 'sha256', 'status', 'refs',
  ]);

  const withRole = await writeManifest({
    outDir: path.join(root, 'role'),
    ...fields,
    assets: [{ ...asset('a.png', 0), role: 'image', 'role-source': 'extension' }],
  });
  const parsed = parseYaml(await readFile(withRole, 'utf8'));
  assert.deepEqual(
    [parsed.assets[0].role, parsed.assets[0]['role-source']],
    ['image', 'extension'],
  );
});

test('writeManifest is deterministic, path-free and parses back to the schema', async (t) => {
  const root = await makeWorkdir(t);
  const fields = {
    format: 'odt',
    target: 'md',
    converter: { engine: 'officeparser', version: '8.4.1', argvTemplate: [] },
    source: { name: 'input.odt', sha256: 'c'.repeat(64) },
    assets: [asset('a.png', 0)],
    summary: { sourceMedia: 1, engineMedia: 0, extracted: 1, referenced: 0, unreferenced: 1, totalRefs: 0 },
  };
  const first = await writeManifest({ outDir: path.join(root, 'one'), ...fields });
  const second = await writeManifest({ outDir: path.join(root, 'two'), ...fields });
  const firstText = await readFile(first, 'utf8');
  assert.equal(firstText, await readFile(second, 'utf8'));
  assert.ok(!firstText.includes(root), 'no absolute path in the manifest');
  assert.doesNotMatch(firstText, /timestamp|generatedAt|time:/);
  assert.ok(first.endsWith(path.join('assets', 'manifest.yaml')));
  const parsed = parseYaml(firstText);
  assert.equal(parsed.version, MANIFEST_VERSION);
  assert.equal(parsed.format, 'odt');
  assert.deepEqual(parsed.assets.map((item) => [item.name, item.path, item.status]), [['a.png', 'media/a.png', 'unreferenced']]);
});

test('writeManifest refuses an unrepresentable manifest with manifest-invalid', async (t) => {
  const root = await makeWorkdir(t);
  await assert.rejects(
    writeManifest({
      outDir: root,
      format: 'doc',
      target: 'md',
      converter: { engine: 'word-extractor', version: '1.0.4', argvTemplate: [] },
      source: { name: 'input.doc', sha256: 'd'.repeat(64) },
      assets: [asset('a.png')],
      summary: { sourceMedia: 1, engineMedia: 0, extracted: 1, referenced: 0, unreferenced: 1, totalRefs: 0 },
    }),
    manifestError('asset-set'),
  );
});

test('publishAtomically moves every entry and returns the final paths', async (t) => {
  const root = await makeWorkdir(t);
  const staging = path.join(root, 'staging');
  const outDir = path.join(root, 'out');
  await mkdir(path.join(staging, 'media'), { recursive: true });
  await mkdir(path.join(staging, 'assets'), { recursive: true });
  await writeFile(path.join(staging, 'media', 'a.png'), 'png');
  await writeFile(path.join(staging, 'assets', 'manifest.yaml'), 'version: 1\n');
  await writeFile(path.join(staging, 'out.md'), '# hi\n');
  await mkdir(outDir);

  const published = await publishAtomically({
    stagingDir: staging,
    outDir,
    entries: [
      { stagingName: 'media', finalName: 'media', kind: 'dir' },
      { stagingName: 'assets', finalName: 'assets', kind: 'dir' },
      { stagingName: 'out.md', finalName: 'out.md', kind: 'file' },
    ],
  });

  assert.deepEqual(published, [path.join(outDir, 'media'), path.join(outDir, 'assets'), path.join(outDir, 'out.md')]);
  assert.deepEqual((await readdir(outDir)).sort(), ['assets', 'media', 'out.md']);
  assert.equal(await readFile(path.join(outDir, 'media', 'a.png'), 'utf8'), 'png');
});

test('publishAtomically never overwrites an existing destination', async (t) => {
  const root = await makeWorkdir(t);
  const staging = path.join(root, 'staging');
  const outDir = path.join(root, 'out');
  await mkdir(staging);
  await mkdir(outDir);
  await writeFile(path.join(staging, 'out.md'), 'new');
  await writeFile(path.join(outDir, 'out.md'), 'keep');

  await assert.rejects(
    publishAtomically({ stagingDir: staging, outDir, entries: [{ stagingName: 'out.md', finalName: 'out.md', kind: 'file' }] }),
    (error) => error instanceof OfficeConvertError && error.code === 'output-invalid' && error.detail === 'publish-destination',
  );
  assert.equal(await readFile(path.join(outDir, 'out.md'), 'utf8'), 'keep');
});

test('publishAtomically refuses path traversal in an entry name', async (t) => {
  const root = await makeWorkdir(t);
  await assert.rejects(
    publishAtomically({
      stagingDir: root,
      outDir: path.join(root, 'out'),
      entries: [{ stagingName: '../escape', finalName: 'escape', kind: 'file' }],
    }),
    (error) => error instanceof OfficeConvertError && error.code === 'output-invalid' && error.detail === 'publish-entry',
  );
});
