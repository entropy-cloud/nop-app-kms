// tests/conversion-corpus.test.mjs — the pinned row contract over the committed corpus.
//
// One row per committed fixture (12 rows). Every converted row is converted
// twice and each conversion is materialized into its own canonical workdir, so
// the two outputs can be compared byte-for-byte; every canonical workdir is
// then checked by content assertions (layout, root-relative refs, outline vs
// headings, manifest asset bytes/sha256/origin against the source media, meta
// provenance) instead of byte equality alone.
//
// The three OOXML rows need nop-cli and are therefore skipped unless
// OFFICE_REAL_STACK=1; the default run never invokes nop-cli, Java or the
// network. html/md are refused by the source adapter, which is a recorded
// outcome, not a hidden error.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { cp, lstat, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import { createOfficeEngine } from '../src/core/office-engine.mjs';
import { convertOffice } from '../src/core/office-convert.mjs';
import { LegacyConvertError, convertLegacy } from '../src/core/legacy-convert.mjs';
import { assertManifestRepresentable, scanImageRefs, writeManifest } from '../src/core/office-manifest.mjs';
import { CONVERSION_WORKDIR_LAYOUT, materializeConversion } from '../src/core/conversion-workdir.mjs';
import { openZip } from '../src/core/zip-reader.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS = path.join(HERE, 'corpus', 'office');
const FIXTURES = path.join(CORPUS, 'fixtures');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';
const LAYOUT = CONVERSION_WORKDIR_LAYOUT;
const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');

/**
 * The pinned 12-row contract, one row per committed fixture.
 *
 * `kind`: `ooxml` (engine-backed, env-gated), `converted` (legacy/ODF/RTF through
 * convertLegacy) or `refused` (the source adapter has no converter).
 * `sourceMedia` is the OOXML source media count the canonical manifest must
 * carry when the stack is enabled. The seven legacy and two text rows are the
 * WI5 matrix rows in matrix.md; the three OOXML rows cite the WI4 real-smoke
 * record because matrix.md lists nop-cli verdicts (for example pptx/crop-to-0
 * `loses`), not convertOffice outcomes.
 */
const ROWS = Object.freeze([
  { format: 'docx', id: 'requirements', kind: 'ooxml', sourceMedia: 0 },
  { format: 'pptx', id: 'crop-to-0', kind: 'ooxml', sourceMedia: 1 },
  { format: 'xlsx', id: 'nop-file-orm', kind: 'ooxml', sourceMedia: 0 },
  { format: 'doc', id: '47304', kind: 'converted' },
  { format: 'xls', id: '48325', kind: 'converted' },
  { format: 'ppt', id: 'text-shapes', kind: 'converted' },
  { format: 'odt', id: 'character-styles', kind: 'converted' },
  { format: 'ods', id: 'test-spreadsheet', kind: 'converted' },
  { format: 'odp', id: 'test-presentation', kind: 'converted' },
  { format: 'rtf', id: 'tracked-changes', kind: 'converted' },
  { format: 'html', id: 'flex-layout', kind: 'refused' },
  { format: 'md', id: 'custom-dsl', kind: 'refused' },
]);

const rowKey = (row) => `${row.format}/${row.id}`;
const outcomeOf = (row) => {
  if (row.kind === 'ooxml') return ENABLED ? 'converted' : 'skipped(needs-nop-cli)';
  if (row.kind === 'refused') return 'refused(unsupported-format)';
  return 'converted';
};

async function exists(target) {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
}

/** Map `<format>/<id>` to the committed fixture path from corpus.yaml. */
async function fixtureIndex() {
  const manifest = await readManifest(CORPUS);
  const index = new Map();
  for (const entry of manifest.sources.filter((source) => source.fixture)) {
    const dot = entry.sourcePath.lastIndexOf('.');
    const extension = dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
    index.set(`${entry.format}/${entry.id}`, path.join(FIXTURES, entry.format, `${entry.id}.${extension}`));
  }
  return index;
}

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'conversion-corpus-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

/** The source container of a ZIP-based document, or null for the binary/RTF ones. */
async function sourceZip(inputPath) {
  try {
    return openZip(await readFile(inputPath));
  } catch {
    return null;
  }
}

/**
 * Independent heading extraction: the same documented rules (ATX, fenced code
 * ignored, empty titles dropped, first duplicate kept) but not the production
 * function, so an outline bug cannot hide behind it.
 */
function headingsOf(text) {
  const headings = [];
  const seen = new Set();
  let fence = null;
  for (const line of text.split(/\r?\n/)) {
    const marker = /^\s*(`{3,}|~{3,})/.exec(line);
    if (fence) {
      if (marker && marker[1][0] === fence[0] && marker[1].length >= fence.length) fence = null;
      continue;
    }
    if (marker) {
      fence = marker[1];
      continue;
    }
    const match = /^ {0,3}(#{1,6})(?:[ \t]+(.*?))?[ \t]*$/.exec(line);
    if (!match) continue;
    const title = (match[2] ?? '').replace(/\s+#+\s*$/, '').trim();
    if (title === '') continue;
    const key = title.toLowerCase();
    if (seen.has(key)) continue;
    seen.add(key);
    headings.push({ title, depth: match[1].length, page: null });
  }
  return headings;
}

/**
 * Every content assertion for one materialized canonical workdir.
 * Returns the failing check ids; an empty array is a clean workdir.
 */
async function canonicalFindings(outDir, { inputPath, conversion }) {
  const findings = [];
  const check = (id, ok, detail = '') => {
    if (!ok) findings.push(detail ? `${id}: ${detail}` : id);
  };
  const at = (...segments) => path.join(outDir, ...segments);

  // Complete layout, and nothing left over from the conversion or the staging.
  for (const relative of [LAYOUT.fullMd, LAYOUT.meta, LAYOUT.outline, LAYOUT.manifest, LAYOUT.mediaDir]) {
    check(`layout:${relative}`, await exists(at(relative)));
  }
  check('layout:no-out.md', !(await exists(at('out.md'))));
  check('layout:no-full.html', !(await exists(at(LAYOUT.fullHtml))), 'htmlPath was not supplied');
  check('layout:no-staging', (await readdir(outDir)).every((name) => !name.startsWith('.canonical-tmp-')));

  const fullMd = await readFile(at(LAYOUT.fullMd), 'utf8');
  const outlineText = await readFile(at(LAYOUT.outline), 'utf8');
  const metaText = await readFile(at(LAYOUT.meta), 'utf8');
  const manifestText = await readFile(at(LAYOUT.manifest), 'utf8');
  const outline = parseYaml(outlineText);
  const meta = parseYaml(metaText);
  const manifest = parseYaml(manifestText);

  // Image refs resolve from the workdir root, never from conversion/.
  const { refs, unsupported } = scanImageRefs(fullMd);
  check('refs:grammar', unsupported.length === 0, unsupported.join(' | '));
  for (const name of refs.keys()) {
    check(`refs:root:${name}`, await exists(at(LAYOUT.mediaDir, name)));
    check(`refs:not-conversion-relative:${name}`, !(await exists(at(LAYOUT.conversionDir, LAYOUT.mediaDir, name))));
  }

  // Outline entries equal the headings of full.md.
  const headings = headingsOf(fullMd);
  check('outline:entries', JSON.stringify(outline.entries) === JSON.stringify(headings), `${outline.entries?.length} entries vs ${headings.length} headings`);
  check(
    'outline:provenance',
    outline['outline-source'] === 'markdown-headings' && outline['total-pages'] === 0 && outline['page-model'] === 'none',
  );
  check('outline:source', outline.source === path.basename(inputPath), String(outline.source));
  check(
    'outline:stats',
    outline.stats?.entries === headings.length
      && outline.stats?.['max-depth'] === headings.reduce((max, heading) => Math.max(max, heading.depth), 0)
      && outline.stats?.['unresolved-pages'] === headings.length,
    JSON.stringify(outline.stats),
  );

  // Manifest assets: bytes, sha256 and origin against the source media.
  try {
    assertManifestRepresentable(manifest);
  } catch (error) {
    check('manifest:schema', false, error.message);
  }
  const inputBytes = await readFile(inputPath);
  check('manifest:source-name', manifest.source?.name === path.basename(inputPath));
  check('manifest:source-sha256', manifest.source?.sha256 === sha256(inputBytes));
  const zip = await sourceZip(inputPath);
  for (const asset of manifest.assets ?? []) {
    check(`manifest:path:${asset.name}`, asset.path === `${LAYOUT.mediaDir}/${asset.name}`, String(asset.path));
    let mediaBytes = null;
    try {
      mediaBytes = await readFile(at(LAYOUT.mediaDir, asset.name));
    } catch {
      mediaBytes = null;
    }
    check(`manifest:bytes:${asset.name}`, mediaBytes !== null && mediaBytes.length === asset.bytes);
    check(`manifest:sha256:${asset.name}`, mediaBytes !== null && sha256(mediaBytes) === asset.sha256);
    check(`manifest:role:${asset.name}`, asset.role === 'image' && asset['role-source'] === 'extension');
    if (asset.origin?.startsWith('engine:')) {
      check(`manifest:origin:${asset.name}`, asset.origin === `engine:${asset.name}`, String(asset.origin));
    } else if (zip) {
      const sourceMedia = zip.entries.has(asset.origin) ? zip.read(asset.origin) : null;
      check(
        `manifest:origin:${asset.name}`,
        sourceMedia !== null && sourceMedia.length === asset.bytes && sha256(sourceMedia) === asset.sha256,
        String(asset.origin),
      );
    } else {
      check(`manifest:origin:${asset.name}`, false, `no source container for ${asset.origin}`);
    }
  }
  const archiveAssets = (manifest.assets ?? []).filter((asset) => !asset.origin?.startsWith('engine:'));
  check('manifest:source-media', archiveAssets.length === manifest.summary?.sourceMedia, `${archiveAssets.length} vs ${manifest.summary?.sourceMedia}`);

  // Meta: provenance only, no timestamp or absolute path.
  check('meta:fields', JSON.stringify(Object.keys(meta)) === JSON.stringify(['format', 'target', 'converter', 'source', 'summary', 'html']), JSON.stringify(Object.keys(meta)));
  check('meta:format', meta.format === conversion.provenance.format);
  check('meta:target', meta.target === conversion.provenance.target);
  check(
    'meta:converter',
    meta.converter?.engine === conversion.provenance.engine
      && meta.converter?.version === conversion.provenance.engineVersion
      && JSON.stringify(meta.converter?.argvTemplate) === JSON.stringify(conversion.provenance.argvTemplate),
  );
  check('meta:source', meta.source?.name === path.basename(inputPath) && meta.source?.sha256 === sha256(inputBytes));
  check('meta:summary', JSON.stringify(meta.summary) === JSON.stringify(manifest.summary));
  check('meta:html', meta.html === false);

  for (const [id, text] of [['outline', outlineText], ['meta', metaText], ['manifest', manifestText]]) {
    check(`${id}:no-absolute-path`, !text.includes(outDir) && !text.includes(path.dirname(inputPath)));
    check(`${id}:no-timestamp`, !/timestamp|generatedAt|time:/.test(text));
  }
  return findings;
}

test('the row set is exactly the 12 committed fixtures, one row each', async () => {
  const fixtures = await fixtureIndex();
  assert.equal(ROWS.length, 12);
  assert.equal(new Set(ROWS.map(rowKey)).size, 12, 'one row per fixture');
  assert.deepEqual([...fixtures.keys()].sort(), ROWS.map(rowKey).sort());
});

for (const row of ROWS) {
  test(`row ${rowKey(row)}: ${outcomeOf(row)}`, {
    skip: row.kind === 'ooxml' && !ENABLED ? 'needs-nop-cli (OFFICE_REAL_STACK=1)' : false,
  }, async (t) => {
    const inputPath = (await fixtureIndex()).get(rowKey(row));
    const work = await makeWorkdir(t);

    if (row.kind === 'refused') {
      await assert.rejects(
        convertLegacy({ inputPath, format: row.format, outDir: path.join(work, 'out') }),
        (error) => {
          assert.ok(error instanceof LegacyConvertError, `expected LegacyConvertError, got ${error?.name}`);
          assert.equal(error.code, 'unsupported-format');
          return true;
        },
      );
      assert.equal(await readdir(path.join(work, 'out')).catch(() => null), null, 'a refusal publishes nothing');
      t.diagnostic(`${rowKey(row)}: refused(unsupported-format)`);
      return;
    }

    const engine = row.kind === 'ooxml' ? createOfficeEngine({ config: { command: process.env.NOP_CLI || 'nop-cli' } }) : null;
    const runs = [];
    for (const run of ['first', 'second']) {
      const outDir = path.join(work, run);
      const conversion = row.kind === 'ooxml'
        ? await convertOffice({ engine, inputPath, format: row.format, outDir })
        : await convertLegacy({ inputPath, format: row.format, outDir });
      runs.push({ conversion, outDir });
    }

    if (row.kind === 'ooxml') {
      for (const { conversion } of runs) {
        assert.equal(conversion.summary.extracted, row.sourceMedia, `${rowKey(row)}: manifest asset count equals the source media`);
      }
    }

    const materialized = [];
    for (const { conversion, outDir } of runs) {
      const result = await materializeConversion({ conversion, outDir });
      materialized.push({ conversion, outDir, result });
    }

    for (const { conversion, outDir, result } of materialized) {
      const findings = await canonicalFindings(outDir, { inputPath, conversion });
      assert.deepEqual(findings, [], `${rowKey(row)}: ${findings.join('; ')}`);
      if (row.kind === 'ooxml') {
        const outline = parseYaml(await readFile(result.outlinePath, 'utf8'));
        assert.ok(outline.entries.length > 0, `${rowKey(row)}: the outline is non-empty`);
      }
    }

    for (const key of ['fullMdPath', 'outlinePath', 'metaPath', 'manifestPath']) {
      assert.deepEqual(
        await readFile(materialized[0].result[key]),
        await readFile(materialized[1].result[key]),
        `${rowKey(row)}: ${key} is byte-identical across two independent conversions`,
      );
    }
    t.diagnostic(`${rowKey(row)}: converted twice; canonical artifacts byte-identical; content assertions passed`);
  });
}

test('a corrupted artifact fails a content assertion, not only a byte comparison', async (t) => {
  const inputPath = (await fixtureIndex()).get('odt/character-styles');
  const work = await makeWorkdir(t);
  const outDir = path.join(work, 'good');
  const conversion = await convertLegacy({ inputPath, format: 'odt', outDir });

  // Inject one engine-origin asset so the asset assertions are not vacuous.
  const injected = Buffer.from('injected-media\n');
  await writeFile(path.join(outDir, 'media', 'injected.png'), injected);
  await writeFile(conversion.outputPath, `${await readFile(conversion.outputPath, 'utf8')}\n![injected](media/injected.png)\n`);
  const manifest = parseYaml(await readFile(conversion.manifestPath, 'utf8'));
  const assets = [...manifest.assets, { name: 'injected.png', origin: 'engine:injected.png', bytes: injected.length, sha256: sha256(injected), refs: 1 }];
  await writeManifest({
    outDir,
    format: 'odt',
    target: 'md',
    converter: manifest.converter,
    source: manifest.source,
    assets,
    summary: { ...manifest.summary, engineMedia: 1, extracted: assets.length, referenced: 1, totalRefs: 1 },
  });
  await materializeConversion({ conversion, outDir });
  assert.deepEqual(await canonicalFindings(outDir, { inputPath, conversion }), [], 'the uncorrupted workdir is clean');

  const corruptions = [
    ['wrong heading', 'outline:entries', async (dir) => {
      const file = path.join(dir, LAYOUT.fullMd);
      await writeFile(file, `${await readFile(file, 'utf8')}\n# Not in the outline\n`);
    }],
    ['dangling ref', 'refs:root:missing.png', async (dir) => {
      const file = path.join(dir, LAYOUT.fullMd);
      await writeFile(file, `${await readFile(file, 'utf8')}\n![missing](media/missing.png)\n`);
    }],
    ['wrong hash', 'manifest:sha256:injected.png', async (dir) => {
      const file = path.join(dir, LAYOUT.manifest);
      const parsed = parseYaml(await readFile(file, 'utf8'));
      parsed.assets.find((asset) => asset.name === 'injected.png').sha256 = 'f'.repeat(64);
      await writeFile(file, dumpYaml(parsed, { lineWidth: -1, noRefs: true }));
    }],
  ];
  for (const [label, expected, mutate] of corruptions) {
    const copy = path.join(work, `corrupt-${label.replace(/\s+/g, '-')}`);
    await cp(outDir, copy, { recursive: true });
    await mutate(copy);
    const findings = await canonicalFindings(copy, { inputPath, conversion });
    assert.ok(findings.some((finding) => finding.startsWith(expected)), `${label}: expected ${expected}, got ${findings.join('; ') || 'none'}`);
  }
});
