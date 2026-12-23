// tests/office-convert.test.mjs — conversion orchestration, merge policy and manifest.
//
// The engine is tests/fixtures/fake-nop-cli.sh and every source package is
// crafted in memory, so no test invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { createOfficeEngine, OfficeEngineError } from '../src/core/office-engine.mjs';
import {
  ASSET_MANIFEST_VERSION,
  OFFICE_CONVERT_OUTPUT,
  OfficeConvertError,
  convertOffice,
  scanMediaRefs,
  stripCode,
} from '../src/core/office-convert.mjs';
import { buildZip } from './helpers/build-zip.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const FAKE_ENGINE = path.join(HERE, 'fixtures', 'fake-nop-cli.sh');
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

const ENGINE_CONFIG = {
  command: FAKE_ENGINE,
  'min-version': '2.0',
  'timeout-ms': 5000,
  'kill-grace-ms': 150,
  'max-input-bytes': 1 << 20,
  'max-output-bytes': 1 << 20,
  'max-stdio-bytes': 65536,
};

const MEDIA_PREFIX = { docx: 'word/media/', pptx: 'ppt/media/', xlsx: 'xl/media/' };
const DOCUMENT_PART = { docx: 'word/document.xml', pptx: 'ppt/slides/slide1.xml', xlsx: 'xl/workbook.xml' };

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-convert-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

function makeEngine({ mode = 'refs', config = {}, env = {} } = {}) {
  return createOfficeEngine({
    config: { ...ENGINE_CONFIG, ...config },
    env: { FAKE_MODE: mode, ...env },
  });
}

/** Write one crafted OOXML package: a document part plus `<prefix>media/<name>` entries. */
async function writeSource(dir, format, media = [], name = `source.${format}`) {
  const entries = [{ name: DOCUMENT_PART[format], data: '<document/>' }];
  for (const [mediaName, data] of media) entries.push({ name: `${MEDIA_PREFIX[format]}${mediaName}`, data });
  const file = path.join(dir, name);
  await writeFile(file, buildZip(entries));
  return file;
}

async function readManifest(outDir) {
  return parseYaml(await readFile(path.join(outDir, OFFICE_CONVERT_OUTPUT.manifest), 'utf8'));
}

async function entries(outDir) {
  try {
    return await readdir(outDir);
  } catch (error) {
    if (error.code === 'ENOENT') return null;
    throw error;
  }
}

const convertError = (code, check = () => {}) => (error) => {
  assert.ok(error instanceof OfficeConvertError, `expected OfficeConvertError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  check(error);
  return true;
};

// --- pure ref scan --------------------------------------------------------

test('stripCode removes fenced blocks and inline code spans but keeps real text', () => {
  const text = [
    '# Title',
    '![real](media/real.png)',
    '```',
    '![fenced](media/fenced.png)',
    '```',
    'inline `![inline](media/inline.png)` code',
    '~~~md',
    '![tilde](media/tilde.png)',
    '~~~',
    'after',
  ].join('\n');
  const stripped = stripCode(text);
  assert.match(stripped, /!\[real\]\(media\/real\.png\)/);
  assert.doesNotMatch(stripped, /media\/(fenced|inline|tilde)\.png/);
  assert.doesNotMatch(stripped, /ignored/);
  assert.match(stripped, /after/);
});

test('stripCode does not treat escaped backticks as code delimiters', () => {
  const escaped = '\\` ![real](media/real.png) \\`';
  assert.match(stripCode(escaped), /!\[real\]\(media\/real\.png\)/);
  assert.deepEqual([...scanMediaRefs(escaped).counts.keys()], ['real.png']);

  // An even backslash run leaves the backtick unescaped, so it still opens code.
  const paired = '\\\\` ![hidden](media/hidden.png) `';
  assert.doesNotMatch(stripCode(paired), /hidden/);
});

test('stripCode documents its heuristic limit: indented code blocks are scanned', () => {
  const indented = '    ![indented](media/indented.png)\n';
  assert.match(stripCode(indented), /media\/indented\.png/);
  // Counted, never hidden: the ref still has to resolve, so no dangling image survives.
  assert.deepEqual([...scanMediaRefs(indented).counts.keys()], ['indented.png']);
});

test('stripCode does not treat a 4-space-indented fence as a fence', () => {
  // CommonMark: four spaces indent the fence as an indented code block, so the
  // body stays visible to the scanner (over-count, never hide an image).
  const text = '    ```\n![y](media/y.png)\n    ```\n';
  assert.match(stripCode(text), /media\/y\.png/);
});

test('scanMediaRefs counts refs, strips angle brackets and ignores code', () => {
  const text = '![a](media/a.png)\n![b](<media/b.png>)\n![a](media/a.png)\n`![x](media/x.png)`\n';
  const { counts, totalRefs } = scanMediaRefs(text);
  assert.deepEqual([...counts.entries()], [['a.png', 2], ['b.png', 1]]);
  assert.equal(totalRefs, 3);
});

test('scanMediaRefs rejects every image form outside the grammar', () => {
  for (const text of [
    '![a][id]\n\n[id]: media/a.png\n',
    '<img src="media/a.png">\n',
    '![a](http://example.com/media/a.png)\n',
    '[id]: media/a.png\n',
  ]) {
    assert.throws(() => scanMediaRefs(text), (error) => error.code === 'manifest-invalid' && error.detail === 'unsupported-ref-syntax', text);
  }
});

// --- success paths -------------------------------------------------------

test('docx: engine -a media reconciles with the archive set (equal hash keeps the archive origin)', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx', [
    ['b.png', 'engine-b\n'],
    ['a.png', 'engine-a\n'],
  ]);
  const outDir = path.join(dir, 'out');

  const result = await convertOffice({ engine: makeEngine({ mode: 'refs' }), inputPath: input, format: 'docx', outDir });

  assert.equal(result.outputPath, path.join(outDir, 'out.md'));
  assert.equal(result.mediaDir, path.join(outDir, 'media'));
  assert.equal(result.manifestPath, path.join(outDir, 'assets', 'manifest.yaml'));
  assert.deepEqual(result.summary, {
    sourceMedia: 2,
    engineMedia: 2,
    extracted: 2,
    referenced: 2,
    unreferenced: 0,
    totalRefs: 2,
  });

  const manifest = await readManifest(outDir);
  assert.equal(manifest.version, ASSET_MANIFEST_VERSION);
  assert.equal(manifest.format, 'docx');
  assert.equal(manifest.target, 'md');
  assert.deepEqual(manifest.converter, {
    engine: 'fake-nop-cli.sh',
    version: '2.0',
    argvTemplate: ['convert', '-a', 'media', '-o', 'out.md', 'input.docx'],
  });
  assert.deepEqual(manifest.source, { name: 'source.docx', sha256: sha256(await readFile(input)) });
  assert.deepEqual(manifest.assets.map((asset) => [asset.name, asset.origin, asset.status, asset.refs]), [
    ['a.png', 'word/media/a.png', 'referenced', 1],
    ['b.png', 'word/media/b.png', 'referenced', 1],
  ]);
  for (const asset of manifest.assets) {
    assert.equal(asset.path, `media/${asset.name}`);
    assert.equal(asset.sha256, sha256(`engine-${asset.name[0]}\n`));
  }
  assert.deepEqual(await readdir(result.mediaDir), ['a.png', 'b.png']);
  assert.deepEqual(Object.keys(result.assets[0]), ['name', 'origin', 'bytes', 'sha256', 'refs']);
  assert.ok(!JSON.stringify(result.assets).includes(dir), 'returned assets carry no staging path');
  const published = (await entries(outDir)).sort();
  assert.deepEqual(published, ['assets', 'media', 'out.md']);
  assert.deepEqual(published.filter((name) => name.startsWith('.office-convert-')), [], 'no staging directory survives');
});

test('all three formats extract their own media layout; unreferenced media is recorded', async (t) => {
  const dir = await makeWorkdir(t);
  for (const format of ['docx', 'pptx', 'xlsx']) {
    const input = await writeSource(dir, format, [['image1.png', `${format}-image`]]);
    const outDir = path.join(dir, `out-${format}`);

    const result = await convertOffice({ engine: makeEngine({ mode: 'no-refs' }), inputPath: input, format, outDir });

    assert.equal(result.summary.sourceMedia, 1, format);
    assert.equal(result.summary.engineMedia, 0, format);
    assert.equal(result.summary.extracted, 1, format);
    assert.equal(result.summary.referenced, 0, format);
    assert.equal(result.summary.unreferenced, 1, format);
    const manifest = await readManifest(outDir);
    assert.deepEqual(manifest.assets.map((asset) => [asset.name, asset.origin, asset.status, asset.refs]), [
      ['image1.png', `${MEDIA_PREFIX[format]}image1.png`, 'unreferenced', 0],
    ]);
  }
});

test('engine-only media is kept with an engine origin and resolves its ref', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  const outDir = path.join(dir, 'out');

  const result = await convertOffice({ engine: makeEngine({ mode: 'engine-extra' }), inputPath: input, format: 'docx', outDir });

  assert.equal(result.summary.sourceMedia, 0);
  assert.equal(result.summary.engineMedia, 1);
  assert.deepEqual(result.summary, {
    sourceMedia: 0, engineMedia: 1, extracted: 1, referenced: 1, unreferenced: 0, totalRefs: 1,
  });
  const manifest = await readManifest(outDir);
  assert.deepEqual(manifest.assets.map((asset) => [asset.name, asset.origin, asset.status]), [
    ['c.png', 'engine:c.png', 'referenced'],
  ]);
});

test('no refs and no media still publishes an empty media dir and a manifest', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'xlsx');
  const outDir = path.join(dir, 'out');

  const result = await convertOffice({ engine: makeEngine({ mode: 'no-refs' }), inputPath: input, format: 'xlsx', outDir });

  assert.deepEqual(result.assets, []);
  assert.deepEqual(result.summary, {
    sourceMedia: 0, engineMedia: 0, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0,
  });
  assert.deepEqual(await readdir(result.mediaDir), []);
  assert.deepEqual((await readManifest(outDir)).assets, []);
});

test('the manifest is deterministic and carries no absolute path or timestamp', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'pptx', [['image1.png', 'source-image']]);

  const first = await convertOffice({ engine: makeEngine({ mode: 'no-refs' }), inputPath: input, format: 'pptx', outDir: path.join(dir, 'out-1') });
  const second = await convertOffice({ engine: makeEngine({ mode: 'no-refs' }), inputPath: input, format: 'pptx', outDir: path.join(dir, 'out-2') });

  const firstText = await readFile(first.manifestPath, 'utf8');
  const secondText = await readFile(second.manifestPath, 'utf8');
  assert.equal(firstText, secondText);
  assert.deepEqual(first.provenance, second.provenance);
  assert.ok(!firstText.includes(dir), 'the manifest must not contain the outDir');
  assert.ok(!firstText.includes(HERE), 'the manifest must not contain the repo path');
  assert.doesNotMatch(firstText, /timestamp|generatedAt|time:/);
  assert.deepEqual(Object.keys(first.provenance), [
    'engine', 'engineVersion', 'format', 'target', 'argvTemplate', 'sourceSha256', 'manifestSha256',
  ]);
  assert.equal(first.provenance.manifestSha256, sha256(Buffer.from(firstText)));
});

// --- failure paths -------------------------------------------------------

test('a dangling ref fails with the missing names and publishes nothing', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  const outDir = path.join(dir, 'out');

  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'dangling' }), inputPath: input, format: 'docx', outDir }),
    convertError('asset-missing', (error) => assert.deepEqual(error.detail, { missing: ['missing.png'] })),
  );
  assert.equal(await entries(outDir), null, 'a failed conversion leaves outDir as found');
});

test('a same-name different-hash asset is a conflict', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx', [['a.png', 'source-a\n']]);
  const outDir = path.join(dir, 'out');

  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'refs' }), inputPath: input, format: 'docx', outDir }),
    convertError('asset-conflict', (error) => assert.deepEqual(error.detail, { conflict: ['a.png'] })),
  );
  assert.equal(await entries(outDir), null);
});

test('reference-style and <img> forms are rejected, not silently ignored', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  for (const [mode, label] of [['ref-style', 'reference style'], ['html-img', 'html img']]) {
    const outDir = path.join(dir, `out-${mode}`);
    await assert.rejects(
      convertOffice({ engine: makeEngine({ mode }), inputPath: input, format: 'docx', outDir }),
      convertError('manifest-invalid', (error) => assert.equal(error.detail, 'unsupported-ref-syntax')),
      label,
    );
    assert.equal(await entries(outDir), null, label);
  }
});

test('engine media without an allowed extension is manifest-invalid', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'engine-bad-extension' }), inputPath: input, format: 'docx', outDir: path.join(dir, 'out') }),
    convertError('manifest-invalid', (error) => assert.equal(error.detail, 'engine-media-extension')),
  );
});

test('a case-insensitive collision across source and engine media is manifest-invalid', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx', [['C.PNG', 'source-upper']]);

  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'engine-extra' }), inputPath: input, format: 'docx', outDir: path.join(dir, 'out') }),
    convertError('manifest-invalid', (error) => assert.equal(error.detail, 'asset-set')),
  );
});

test('an engine failure propagates as the unchanged OfficeEngineError', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'fail' }), inputPath: input, format: 'docx', outDir: path.join(dir, 'out') }),
    (error) => {
      assert.ok(error instanceof OfficeEngineError);
      assert.equal(error instanceof OfficeConvertError, false);
      assert.equal(error.code, 'engine-failed');
      assert.equal(error.exitCode, 1);
      return true;
    },
  );
});

test('a pre-existing destination is output-invalid and never overwritten', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  const outDir = path.join(dir, 'out');
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'out.md'), 'keep me\n');

  await assert.rejects(
    convertOffice({ engine: makeEngine({ mode: 'no-refs' }), inputPath: input, format: 'docx', outDir }),
    convertError('output-invalid', (error) => assert.equal(error.detail, 'output-destination')),
  );
  assert.equal(await readFile(path.join(outDir, 'out.md'), 'utf8'), 'keep me\n');
});

test('the input is checked against maxInputBytes before the container is read', async (t) => {
  const dir = await makeWorkdir(t);
  const notAZip = path.join(dir, 'input.docx');
  await writeFile(notAZip, 'x'.repeat(100));

  await assert.rejects(
    convertOffice({ engine: makeEngine(), inputPath: notAZip, format: 'docx', outDir: path.join(dir, 'out'), maxInputBytes: 10 }),
    (error) => {
      assert.ok(error instanceof OfficeEngineError);
      assert.equal(error.code, 'input-invalid');
      assert.equal(error.detail, 'too-large');
      return true;
    },
  );
  assert.equal(await entries(path.join(dir, 'out')), null);
});

test('an unreadable input is input-invalid, never a raw fs error', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'docx');
  await chmod(input, 0o000);
  await assert.rejects(
    convertOffice({ engine: makeEngine(), inputPath: input, format: 'docx', outDir: path.join(dir, 'out') }),
    (error) => {
      assert.ok(error instanceof OfficeEngineError);
      assert.equal(error.code, 'input-invalid');
      assert.equal(error.detail, 'unreadable');
      return true;
    },
  );
});

test('an shtml target is refused by the markdown-only entry', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeSource(dir, 'xlsx');
  await assert.rejects(
    convertOffice({ engine: makeEngine(), inputPath: input, format: 'xlsx', target: 'shtml', outDir: path.join(dir, 'out') }),
    convertError('output-invalid', (error) => assert.equal(error.detail, 'target')),
  );
});
