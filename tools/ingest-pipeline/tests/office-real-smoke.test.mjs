// tests/office-real-smoke.test.mjs — real nop-cli smoke over the OOXML corpus.
//
// Skipped unless OFFICE_REAL_STACK=1. With the flag set it first runs
// `fetch.mjs --check` (and skips when the corpus is absent), then converts the
// six OOXML corpus documents through convertOffice and re-runs the committed
// matrix with `matrix.mjs --verify`. This is the only suite that may invoke
// nop-cli / Java; the default suite stays on the fake engine.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtemp, readdir, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

import { load as parseYaml } from 'js-yaml';

import { createOfficeEngine, OfficeEngineError } from '../src/core/office-engine.mjs';
import { OFFICE_CONVERT_OUTPUT, convertOffice } from '../src/core/office-convert.mjs';
import { LEGACY_FORMATS, LegacyConvertError, convertLegacy } from '../src/core/legacy-convert.mjs';
import { readManifest } from './corpus/office/fetch.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_DIR = path.join(HERE, 'corpus', 'office');
const FETCH = path.join(CORPUS_DIR, 'fetch.mjs');
const MATRIX = path.join(CORPUS_DIR, 'matrix.mjs');
const ENABLED = process.env.OFFICE_REAL_STACK === '1';

// One expected outcome per OOXML corpus document. Empty-output rows stay
// failures: nop-cli exits 0 there, and convertOffice refuses to call that a
// success (see the plan's Deferred But Adjudicated section).
const EXPECTED = Object.freeze({
  'docx/requirements': { ok: true, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0 },
  'docx/bug60341': { ok: false, error: 'empty-output' },
  'xlsx/nop-file-orm': { ok: true, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0 },
  'xlsx/59021': { ok: false, error: 'empty-output' },
  'pptx/crop-to-0': { ok: true, extracted: 1, referenced: 1, unreferenced: 0, totalRefs: 3 },
  'pptx/xlang-intro': { ok: true, extracted: 14, referenced: 13, unreferenced: 1, totalRefs: 13 },
});

// One expected outcome per legacy/ODF/RTF corpus document. A refusal is a
// recorded support decision, not an error hidden from the matrix.
const EXPECTED_LEGACY = Object.freeze({
  'doc/bug60942b': { error: 'parse-failed' }, // Word 6/95 (0xA5DC): no evaluated JS library reads it
  'doc/47304': { ok: true },
  'xls/48325': { ok: true },
  'xls/12561-1': { ok: true },
  'ppt/text-shapes': { ok: true },
  'ppt/incorrect-slide-order': { error: 'empty-output' },
  'odt/odf-text-document': { error: 'empty-output' },
  'odt/character-styles': { ok: true },
  'ods/odf-spreadsheet-document': { error: 'empty-output' },
  'ods/test-spreadsheet': { ok: true },
  'odp/odf-presentation-document': { error: 'empty-output' },
  'odp/test-presentation': { ok: true },
  'rtf/tracked-changes': { ok: true },
  'rtf/embedded': { ok: true },
});

function downloadPath(root, entry) {
  const dot = entry.sourcePath.lastIndexOf('.');
  const extension = dot >= 0 ? entry.sourcePath.slice(dot + 1) : entry.format;
  return path.join(root, 'downloads', entry.format, `${entry.id}.${extension}`);
}

test('real nop-cli smoke over the six OOXML corpus documents', { skip: ENABLED ? false : 'OFFICE_REAL_STACK=1 is not set' }, async (t) => {
  const check = spawnSync(process.execPath, [FETCH, '--check'], { encoding: 'utf8' });
  if (check.status !== 0) {
    t.skip(`corpus absent: fetch.mjs --check exited ${check.status}`);
    return;
  }

  const manifest = await readManifest(CORPUS_DIR);
  const sources = manifest.sources.filter((entry) => ['docx', 'pptx', 'xlsx'].includes(entry.format));
  assert.equal(sources.length, 6, 'the corpus carries exactly six OOXML documents');

  const work = await mkdtemp(path.join(tmpdir(), 'office-real-smoke-'));
  t.after(() => rm(work, { recursive: true, force: true }));
  const engine = createOfficeEngine({ config: { command: process.env.NOP_CLI || 'nop-cli' } });

  for (const entry of sources) {
    const key = `${entry.format}/${entry.id}`;
    const expected = EXPECTED[key];
    assert.ok(expected, `no expected outcome for ${key}`);
    const inputPath = downloadPath(CORPUS_DIR, entry);
    const outDir = path.join(work, `${entry.format}-${entry.id}`);

    if (!expected.ok) {
      await assert.rejects(
        convertOffice({ engine, inputPath, format: entry.format, outDir }),
        (error) => {
          assert.ok(error instanceof OfficeEngineError, `${key}: expected OfficeEngineError, got ${error?.name}`);
          assert.equal(error.code, expected.error, key);
          return true;
        },
      );
      assert.deepEqual(await readdir(outDir).catch(() => null), null, `${key}: a refusal publishes nothing`);
      t.diagnostic(`${key}: refused ${expected.error} (nop-cli exit 0 with empty output is not a success)`);
      continue;
    }

    const result = await convertOffice({ engine, inputPath, format: entry.format, outDir });
    assert.equal(result.summary.extracted, expected.extracted, `${key}: extracted`);
    assert.equal(result.summary.referenced, expected.referenced, `${key}: referenced`);
    assert.equal(result.summary.unreferenced, expected.unreferenced, `${key}: unreferenced`);
    assert.equal(result.summary.totalRefs, expected.totalRefs, `${key}: totalRefs`);

    const written = parseYaml(await readFile(path.join(outDir, OFFICE_CONVERT_OUTPUT.manifest), 'utf8'));
    assert.deepEqual(written.summary, result.summary, `${key}: manifest summary matches the result`);
    assert.deepEqual(written.assets.map((asset) => asset.name), [...written.assets.map((asset) => asset.name)].sort(), `${key}: assets sorted`);
    for (const asset of written.assets) {
      assert.equal(asset.path, `media/${asset.name}`, key);
      assert.equal(asset.status, asset.refs > 0 ? 'referenced' : 'unreferenced', key);
      await readFile(path.join(outDir, asset.path)); // every manifest asset exists on disk
    }
    await readFile(result.outputPath);
    t.diagnostic(`${key}: converted, ${result.summary.extracted} media, ${result.summary.referenced} referenced, ${result.summary.unreferenced} unreferenced, ${result.summary.totalRefs} refs`);
  }

  t.diagnostic('matrix.mjs --verify: the inventory refactor did not move the committed matrix');
  const verify = spawnSync(process.execPath, [MATRIX, '--verify'], { encoding: 'utf8' });
  assert.equal(verify.status, 0, `matrix --verify failed:\n${verify.stdout}\n${verify.stderr}`);
});

test('real legacy smoke over the fourteen legacy corpus documents', { skip: ENABLED ? false : 'OFFICE_REAL_STACK=1 is not set' }, async (t) => {
  const check = spawnSync(process.execPath, [FETCH, '--check'], { encoding: 'utf8' });
  if (check.status !== 0) {
    t.skip(`corpus absent: fetch.mjs --check exited ${check.status}`);
    return;
  }

  const manifest = await readManifest(CORPUS_DIR);
  const sources = manifest.sources.filter((entry) => LEGACY_FORMATS.includes(entry.format));
  assert.equal(sources.length, 14, 'the corpus carries exactly fourteen legacy documents');

  const work = await mkdtemp(path.join(tmpdir(), 'legacy-real-smoke-'));
  t.after(() => rm(work, { recursive: true, force: true }));

  for (const entry of sources) {
    const key = `${entry.format}/${entry.id}`;
    const expected = EXPECTED_LEGACY[key];
    assert.ok(expected, `no expected outcome for ${key}`);
    const inputPath = downloadPath(CORPUS_DIR, entry);
    const outDir = path.join(work, `${entry.format}-${entry.id}`);

    if (expected.error) {
      await assert.rejects(convertLegacy({ inputPath, format: entry.format, outDir }), (error) => {
        assert.ok(error instanceof LegacyConvertError, `${key}: expected LegacyConvertError, got ${error?.name}`);
        assert.equal(error.code, expected.error, key);
        return true;
      });
      t.diagnostic(`${key}: refused ${expected.error}`);
      continue;
    }

    const result = await convertLegacy({ inputPath, format: entry.format, outDir });
    await readFile(result.outputPath);
    assert.equal(result.provenance.format, entry.format, key);
    t.diagnostic(`${key}: converted via ${result.provenance.engine} ${result.provenance.engineVersion}, ${result.summary.extracted} media`);
  }
});
