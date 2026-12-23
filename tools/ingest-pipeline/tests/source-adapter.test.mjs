// tests/source-adapter.test.mjs — the format-neutral source adapter contract.
//
// Every converter is injected as a fake that publishes a real WI4/WI5-shaped
// staging result (out.md + media/ + assets/manifest.yaml), so this suite never
// invokes nop-cli, Java or the network.

import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { lstat, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import test from 'node:test';

import { dump as dumpYaml, load as parseYaml } from 'js-yaml';

import { initialState, readState, writeState } from '../src/core/state.mjs';
import { writeManifest } from '../src/core/office-manifest.mjs';
import { outlineFromMarkdown } from '../src/core/conversion-workdir.mjs';
import { writeDecision } from '../src/core/artifacts.mjs';
import {
  CANONICAL_SOURCE_FILES,
  DISPATCH,
  FORMAT_FAMILY,
  IDENTITY_CONVERTER,
  SOURCE_ADAPTER_ERROR_CODES,
  SOURCE_FORMATS,
  SOURCE_STAGE_PLAN,
  SOURCE_UNTIL_CAP,
  SourceAdapterError,
  ZERO_SUMMARY,
  prepareSource,
  resolveSourceFormat,
  sourceFormatOf,
  sourceStem,
} from '../src/core/source-adapter.mjs';

const sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex');
const LEGACY_FORMATS = ['doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf'];
const OOXML_FORMATS = ['docx', 'pptx', 'xlsx'];
const PKG_ROOT = path.resolve(import.meta.dirname, '..');
const AI_OUTLINE_YAML = 'entries:\n  - title: Introduction\n    depth: 1\n  - title: Usage\n    depth: 2\n';

async function exists(target) {
  try {
    await lstat(target);
    return true;
  } catch {
    return false;
  }
}

/**
 * One fresh workdir with an initialized state.yaml and the cli-shaped ctx
 * (complete/promptsDir/decision). Every generative call is recorded in `calls`;
 * `complete` supplies its answer (default: no visible structure).
 */
async function makeEnv(t, {
  inputName = 'sample.odt',
  input = Buffer.from('legacy-bytes\n'),
  complete = null,
  config = {},
} = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'source-adapter-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  const inputPath = path.join(root, inputName);
  await writeFile(inputPath, input);
  const outDir = path.join(root, 'work');
  await mkdir(outDir, { recursive: true });
  await writeState(outDir, initialState({ target: 'sample', source: inputPath }));
  const logs = [];
  const calls = [];
  const ctx = {
    input: inputPath,
    outDir,
    target: 'sample',
    config,
    promptsDir: path.join(PKG_ROOT, 'prompts'),
    log: (message) => logs.push(message),
    complete: async (role, rendered) => {
      calls.push({ role, rendered });
      const answer = typeof complete === 'function' ? await complete(role, rendered) : complete;
      return { text: answer ?? 'entries: []', usage: null };
    },
    decision: (id, obj) => writeDecision(outDir, id, obj),
  };
  return { root, inputPath, outDir, logs, calls, ctx };
}

/** WI4/WI5-shaped staging: out.md + media/ + assets/manifest.yaml plus the result record. */
async function fakeConversion({ inputPath, format, target, outDir }, { markdown = '# One\n\ntext\n\n## Two\n', assets = [] } = {}) {
  await mkdir(path.join(outDir, 'media'), { recursive: true });
  await writeFile(path.join(outDir, 'out.md'), markdown);
  const records = [];
  for (const asset of assets) {
    await writeFile(path.join(outDir, 'media', asset.name), asset.bytes);
    records.push({
      name: asset.name,
      origin: `origin/${asset.name}`,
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
  };
  const inputSha256 = sha256(await readFile(inputPath));
  const manifestPath = await writeManifest({
    outDir,
    format,
    target,
    converter: { engine: 'fake', version: '9.9', argvTemplate: ['fake', format] },
    source: { name: path.basename(inputPath), sha256: inputSha256 },
    assets: records,
    summary,
  });
  return {
    outputPath: path.join(outDir, 'out.md'),
    mediaDir: path.join(outDir, 'media'),
    manifestPath,
    assets: records,
    summary,
    provenance: {
      engine: 'fake',
      engineVersion: '9.9',
      format,
      target,
      argvTemplate: ['fake', format],
      sourceSha256: inputSha256,
      manifestSha256: sha256(await readFile(manifestPath)),
    },
  };
}

/** A converter fake recording every call; `fail` makes it throw instead. */
function fakeConverter({ fail = null, ...options } = {}) {
  const calls = [];
  const convert = async (request) => {
    calls.push(request);
    if (fail) throw fail;
    return fakeConversion(request, options);
  };
  return { convert, calls };
}

async function artifactHashes(outDir) {
  const hashes = {};
  for (const relative of CANONICAL_SOURCE_FILES) {
    hashes[relative] = sha256(await readFile(path.join(outDir, relative)));
  }
  return hashes;
}

const isAdapterError = (code, detail) => (error) => {
  assert.ok(error instanceof SourceAdapterError, `expected SourceAdapterError, got ${error?.name}: ${error?.message}`);
  assert.equal(error.code, code);
  if (detail !== undefined) assert.equal(error.detail, detail);
  return true;
};

// --- contract constants ----------------------------------------------------

test('the source contract constants are the pinned dispatch and stage plan', () => {
  assert.deepEqual(SOURCE_FORMATS, [
    'pdf', 'docx', 'pptx', 'xlsx', 'doc', 'xls', 'ppt', 'odt', 'ods', 'odp', 'rtf', 'md', 'html',
  ]);
  assert.equal(new Set(SOURCE_FORMATS).size, SOURCE_FORMATS.length, 'no duplicate format');
  assert.deepEqual(Object.keys(DISPATCH).sort(), [...SOURCE_FORMATS].sort(), 'every format has exactly one dispatch entry');
  assert.deepEqual(DISPATCH, {
    pdf: 'pdf',
    docx: 'office',
    pptx: 'office',
    xlsx: 'office',
    doc: 'legacy',
    xls: 'legacy',
    ppt: 'legacy',
    odt: 'legacy',
    ods: 'legacy',
    odp: 'legacy',
    rtf: 'legacy',
    md: 'identity',
    html: 'refuse',
  });
  assert.deepEqual(SOURCE_STAGE_PLAN, {
    'S0-structure-source': { status: 'done' },
  });
  assert.equal(SOURCE_UNTIL_CAP, 'S5-fidelity-review');
  assert.deepEqual(SOURCE_ADAPTER_ERROR_CODES, ['unsupported-format', 'output-invalid']);
  assert.deepEqual(IDENTITY_CONVERTER, { engine: 'identity', version: '1', argvTemplate: [] });
  assert.deepEqual(ZERO_SUMMARY, {
    sourceMedia: 0, engineMedia: 0, extracted: 0, referenced: 0, unreferenced: 0, totalRefs: 0,
  });
});

test('format family is the single split-policy owner for every markdown-native format', () => {
  assert.deepEqual(FORMAT_FAMILY, {
    xlsx: 'spreadsheet',
    xls: 'spreadsheet',
    ods: 'spreadsheet',
    pptx: 'presentation',
    odp: 'presentation',
    ppt: 'presentation',
    docx: 'prose',
    doc: 'prose',
    odt: 'prose',
    rtf: 'prose',
    md: 'prose',
  });
  const native = SOURCE_FORMATS.filter((format) => format !== 'pdf' && format !== 'html');
  assert.deepEqual(Object.keys(FORMAT_FAMILY).sort(), [...native].sort(), 'every native source has exactly one family');
  assert.equal(FORMAT_FAMILY.pdf, undefined, 'a PDF has no native family');
  assert.equal(FORMAT_FAMILY.html, undefined, 'the refused html has no family');
});

// --- format resolution -----------------------------------------------------

test('format resolution: extension wins, unknown/empty extension sniffs %PDF-', async (t) => {
  const { root } = await makeEnv(t);

  assert.equal(sourceFormatOf('a/b/Report.ODT'), 'odt');
  assert.equal(sourceFormatOf('no-extension'), '');

  const md = path.join(root, 'notes.MD');
  await writeFile(md, '# notes\n');
  assert.equal(await resolveSourceFormat(md), 'md', 'the extension is case-insensitive');

  const plain = path.join(root, 'plain.txt');
  await writeFile(plain, 'not a pdf\n');
  assert.equal(await resolveSourceFormat(plain), null, 'unknown extension without PDF magic is unsupported');

  const pdfMagicTxt = path.join(root, 'disguised.txt');
  await writeFile(pdfMagicTxt, '%PDF-1.7\nrest');
  assert.equal(await resolveSourceFormat(pdfMagicTxt), 'pdf', 'the magic wins over an unknown extension');

  const extensionless = path.join(root, 'report');
  await writeFile(extensionless, '%PDF-1.4\n');
  assert.equal(await resolveSourceFormat(extensionless), 'pdf', 'the existing --input report behavior');
});

test('stem strips only a recognized extension (case-insensitive), including a refused html', () => {
  assert.equal(sourceStem('a/b/Report.PDF'), 'Report');
  assert.equal(sourceStem('a/b/page.html'), 'page');
  assert.equal(sourceStem('a/b/data.ODS'), 'data');
  assert.equal(sourceStem('a/b/archive.tar.gz'), 'archive.tar.gz');
  assert.equal(sourceStem('a/b/report'), 'report');
});

// --- pdf no-op -------------------------------------------------------------

test('pdf is an explicit no-op: no converter call, no state or artifact write', async (t) => {
  const env = await makeEnv(t, { inputName: 'doc.pdf', input: Buffer.from('%PDF-1.4\n') });
  const office = fakeConverter();
  const legacy = fakeConverter();
  const stateBefore = await readFile(path.join(env.outDir, 'state.yaml'));
  const entriesBefore = await readdir(env.outDir);

  const result = await prepareSource(env.ctx, {
    converters: { convertOffice: office.convert, convertLegacy: legacy.convert },
  });

  assert.equal(result.pdf, true);
  assert.equal(result.format, 'pdf');
  assert.equal(office.calls.length + legacy.calls.length, 0);
  assert.deepEqual(await readFile(path.join(env.outDir, 'state.yaml')), stateBefore, 'state.yaml is untouched');
  assert.deepEqual(await readdir(env.outDir), entriesBefore, 'no artifact is written');
});

test('an extension-less input with PDF magic keeps the existing path', async (t) => {
  const env = await makeEnv(t, { inputName: 'report', input: Buffer.from('%PDF-1.7\n') });
  const result = await prepareSource(env.ctx);
  assert.equal(result.pdf, true);
  assert.equal(result.converted, false);
});

// --- dispatch --------------------------------------------------------------

test('docx/pptx/xlsx dispatch to convertOffice with the format, md target and workdir', async (t) => {
  for (const format of OOXML_FORMATS) {
    const env = await makeEnv(t, { inputName: `sample.${format}` });
    const office = fakeConverter();
    const legacy = fakeConverter();

    const result = await prepareSource(env.ctx, {
      converters: { convertOffice: office.convert, convertLegacy: legacy.convert },
    });

    assert.equal(result.format, format);
    assert.equal(office.calls.length, 1, format);
    assert.equal(office.calls[0].format, format);
    assert.equal(office.calls[0].target, 'md');
    assert.equal(office.calls[0].outDir, env.outDir);
    assert.equal(office.calls[0].inputPath, env.inputPath);
    assert.equal(legacy.calls.length, 0, `${format} never reaches the legacy converter`);
  }
});

test('every legacy format dispatches to convertLegacy', async (t) => {
  for (const format of LEGACY_FORMATS) {
    const env = await makeEnv(t, { inputName: `sample.${format}` });
    const office = fakeConverter();
    const legacy = fakeConverter();

    const result = await prepareSource(env.ctx, {
      converters: { convertOffice: office.convert, convertLegacy: legacy.convert },
    });

    assert.equal(result.format, format);
    assert.equal(legacy.calls.length, 1, format);
    assert.equal(legacy.calls[0].format, format);
    assert.equal(legacy.calls[0].target, 'md');
    assert.equal(office.calls.length, 0, `${format} never reaches the Office engine`);
  }
});

// --- md identity -----------------------------------------------------------

test('md identity writes the pinned canonical artifacts and no media dir', async (t) => {
  const text = '# One\n\nbody\n\n## Two\n';
  const env = await makeEnv(t, { inputName: 'notes.md', input: Buffer.from(text) });

  const result = await prepareSource(env.ctx);

  assert.equal(result.format, 'md');
  assert.equal(result.converted, true);
  assert.equal(await readFile(path.join(env.outDir, 'conversion', 'full.md'), 'utf8'), text, 'the input bytes are the primary text');
  assert.equal(await exists(path.join(env.outDir, 'media')), false, 'no media/ for the identity');

  const source = { name: 'notes.md', sha256: sha256(Buffer.from(text)) };
  const converter = { engine: 'identity', version: '1', argvTemplate: [] };
  assert.deepEqual(parseYaml(await readFile(path.join(env.outDir, 'conversion', 'meta.yaml'), 'utf8')), {
    format: 'md', target: 'md', converter, source, summary: ZERO_SUMMARY, html: false,
  });
  assert.deepEqual(parseYaml(await readFile(path.join(env.outDir, 'assets', 'manifest.yaml'), 'utf8')), {
    version: 1, format: 'md', target: 'md', converter, source, assets: [], summary: ZERO_SUMMARY,
  });
  assert.deepEqual(
    parseYaml(await readFile(path.join(env.outDir, 'outline.yaml'), 'utf8')),
    outlineFromMarkdown(text, { target: 'md', source: 'notes.md' }),
  );
});

test('md identity refuses every image form with asset-missing and writes nothing', async (t) => {
  for (const form of ['![a](media/a.png)', '![a](fig.png)', '<img src="a.png">', '[fig]: media/a.png']) {
    const env = await makeEnv(t, { inputName: 'notes.md', input: Buffer.from(`# One\n\n${form}\n`) });
    await assert.rejects(prepareSource(env.ctx), isAdapterError('asset-missing'), form);
    assert.deepEqual(await readdir(env.outDir), ['state.yaml'], `${form}: nothing is written`);
  }
});

// --- refusals --------------------------------------------------------------

test('html refuses unsupported-format before any stage is marked', async (t) => {
  const env = await makeEnv(t, { inputName: 'page.html', input: Buffer.from('<html><body>x</body></html>\n') });
  const stateBefore = await readFile(path.join(env.outDir, 'state.yaml'));

  await assert.rejects(prepareSource(env.ctx), isAdapterError('unsupported-format'));

  assert.deepEqual(await readFile(path.join(env.outDir, 'state.yaml')), stateBefore);
  assert.deepEqual(await readdir(env.outDir), ['state.yaml']);
});

test('an unknown extension without PDF magic is unsupported-format', async (t) => {
  const env = await makeEnv(t, { inputName: 'notes.txt', input: Buffer.from('plain text\n') });
  await assert.rejects(prepareSource(env.ctx), isAdapterError('unsupported-format'));
});

// --- stage plan ------------------------------------------------------------

test('a converted source pins source-format and only the S0 stage', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.docx' });
  const office = fakeConverter();

  await prepareSource(env.ctx, { converters: { convertOffice: office.convert } });

  const state = await readState(env.outDir);
  assert.equal(state['source-format'], 'docx');
  assert.equal(state.stages['S0-structure-source'].status, 'done');
  assert.equal(state.stages['S1-classify'].status, 'pending', 'S1 runs in the orchestrator');
  assert.equal(state.stages['S2-convert'].status, 'pending', 'S2 runs in the orchestrator (no-op)');
  assert.equal(state.stages['S3-split'].status, 'pending');
  assert.equal(await exists(path.join(env.outDir, 'classify.yaml')), false, 'no classify.yaml is fabricated');
  assert.ok(env.logs.some((line) => line.includes('docx') && line.includes('MinerU not called')));
});

test('a halt or an --until S0/S1 stop still validates on resume instead of refusing', async (t) => {
  const { markRunning } = await import('../src/core/state.mjs');
  for (const [name, stop] of [
    ['S1 halt', async (outDir) => {
      const state = await readState(outDir);
      markRunning(state, 'S1-classify');
      await writeState(outDir, state);
    }],
    ['--until S0', async () => { /* S1 stays pending after the orchestrator stopped at S0 */ }],
  ]) {
    const env = await makeEnv(t, { inputName: 'sample.odt' });
    const legacy = fakeConverter();
    await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } });
    await stop(env.outDir);

    const resumed = await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } });

    assert.equal(resumed.validated, true, `${name}: resume validates`);
    assert.equal(legacy.calls.length, 1, `${name}: no reconversion`);
  }
});

// --- resume / idempotency --------------------------------------------------

test('a second call validates instead of reconverting; artifacts stay byte-identical', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.odt' });
  const legacy = fakeConverter();

  await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } });
  const hashesBefore = await artifactHashes(env.outDir);
  const second = await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } });

  assert.equal(second.validated, true);
  assert.equal(legacy.calls.length, 1, 'the converter is not called again');
  assert.deepEqual(await artifactHashes(env.outDir), hashesBefore);
});

test('resume validation refuses every canonical mismatch with resume-mismatch and no reconversion', async (t) => {
  const tamperCases = [
    ['missing full.md', async (outDir) => rm(path.join(outDir, 'conversion', 'full.md'))],
    ['outline drift', async (outDir) => writeFile(path.join(outDir, 'outline.yaml'), 'entries: []\n')],
    ['asset bytes', async (outDir) => writeFile(path.join(outDir, 'media', 'a.png'), 'tampered')],
    ['source sha', async (outDir) => {
      const file = path.join(outDir, 'conversion', 'meta.yaml');
      const meta = parseYaml(await readFile(file, 'utf8'));
      meta.source.sha256 = 'd'.repeat(64);
      await writeFile(file, dumpYaml(meta, { lineWidth: -1, noRefs: true }));
    }],
    ['summary drift', async (outDir) => {
      const file = path.join(outDir, 'conversion', 'meta.yaml');
      const meta = parseYaml(await readFile(file, 'utf8'));
      meta.summary.totalRefs = 99;
      await writeFile(file, dumpYaml(meta, { lineWidth: -1, noRefs: true }));
    }],
  ];

  for (const [name, tamper] of tamperCases) {
    const env = await makeEnv(t, { inputName: 'sample.odt' });
    const legacy = fakeConverter({
      markdown: '# One\n\n![a](media/a.png)\n',
      assets: [{ name: 'a.png', bytes: Buffer.from('png-bytes\n'), refs: 1 }],
    });
    await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } });
    await tamper(env.outDir);

    await assert.rejects(
      prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } }),
      isAdapterError('output-invalid', 'resume-mismatch'),
      name,
    );
    assert.equal(legacy.calls.length, 1, `${name}: no reconversion`);
  }
});

test('a crash after materialization re-validates and continues instead of refusing existing-workdir', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.odt', config: { pipeline: { structure: { source: 'auto' } } } });
  const legacy = fakeConverter();
  await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert }, until: 'S0' });

  // The process died before the stage plan was written: canonical artifacts exist,
  // S0 is still pending and source-format is not pinned.
  await writeState(env.outDir, initialState({ target: 'sample', source: env.inputPath }));

  const resumed = await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert }, until: 'S3' });

  assert.equal(resumed.converted, false);
  assert.equal(legacy.calls.length, 1, 'the crash window never reconverts');
  assert.equal((await readState(env.outDir))['source-format'], 'odt', 'the stage plan is written after the recovery');
  assert.ok(env.logs.some((line) => line.includes('crash-window recovery')));
});

test('a partial canonical workdir is still refused existing-workdir', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.odt' });
  await writeFile(path.join(env.outDir, 'outline.yaml'), 'entries: []\n');

  await assert.rejects(prepareSource(env.ctx), isAdapterError('output-invalid', 'existing-workdir'));
});

test('crash-window recovery still refuses artifacts that do not belong to the input', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.odt' });
  const legacy = fakeConverter();
  await prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert }, until: 'S0' });
  await writeState(env.outDir, initialState({ target: 'sample', source: env.inputPath }));
  await writeFile(env.inputPath, Buffer.from('different bytes\n'));

  await assert.rejects(
    prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } }),
    isAdapterError('output-invalid', 'resume-mismatch'),
  );
});

// --- failure propagation ---------------------------------------------------

test('a converter failure propagates its own code and leaves the stages untouched', async (t) => {
  const env = await makeEnv(t, { inputName: 'broken.odt' });
  const failure = Object.assign(new Error('library could not parse'), { code: 'parse-failed', detail: 'library' });
  const legacy = fakeConverter({ fail: failure });

  await assert.rejects(
    prepareSource(env.ctx, { converters: { convertLegacy: legacy.convert } }),
    isAdapterError('parse-failed', 'library'),
  );

  const state = await readState(env.outDir);
  assert.equal(state.stages['S0-structure-source'].status, 'pending');
  assert.equal(state.stages['S2-convert'].status, 'pending');
  assert.equal(await exists(path.join(env.outDir, 'outline.yaml')), false);
});

test('a materialize failure keeps the converter staging and publishes no canonical file', async (t) => {
  const env = await makeEnv(t, { inputName: 'sample.odt' });
  const legacy = fakeConverter();
  const failure = Object.assign(new Error('publish failed'), { code: 'publish-failed', detail: 'meta' });

  await assert.rejects(
    prepareSource(env.ctx, {
      converters: {
        convertLegacy: legacy.convert,
        materializeConversion: async () => { throw failure; },
      },
    }),
    isAdapterError('output-invalid', 'publish-failed'),
  );

  assert.ok(await exists(path.join(env.outDir, 'out.md')), 'converter staging stays for a retry');
  assert.ok(await exists(path.join(env.outDir, 'media')));
  assert.ok(await exists(path.join(env.outDir, 'assets', 'manifest.yaml')));
  assert.equal(await exists(path.join(env.outDir, 'outline.yaml')), false);
  assert.equal(await exists(path.join(env.outDir, 'conversion', 'full.md')), false);
  const state = await readState(env.outDir);
  assert.equal(state.stages['S0-structure-source'].status, 'pending');
  assert.equal(state.stages['S2-convert'].status, 'pending');
});

// --- flat-source structure reconstruction ----------------------------------

test('a flat prose source reconstructs outline.ai.yaml before the stage plan', async (t) => {
  const text = '# Overview\n\nbody\n';
  const env = await makeEnv(t, {
    inputName: 'notes.md',
    input: Buffer.from(text),
    complete: AI_OUTLINE_YAML,
    config: { pipeline: { structure: { source: 'auto' } } },
  });

  const result = await prepareSource(env.ctx);

  assert.equal(result.converted, true);
  assert.equal(env.calls.length, 1, 'one summarizer reconstruction call');
  assert.equal(env.calls[0].role, 'summarizer');
  assert.match(env.calls[0].rendered.userData, /--- section 1 ---/, 'the markdown is sampled as labelled sections');
  assert.match(env.calls[0].rendered.userData, /Page hint: no page numbers; list sections in document order/);

  const ai = parseYaml(await readFile(path.join(env.outDir, 'outline.ai.yaml'), 'utf8'));
  assert.deepEqual(ai, {
    target: 'md',
    source: 'notes.md',
    'outline-source': 'ai-reconstruct-markdown',
    'total-pages': 0,
    'page-model': 'none',
    entries: [
      { title: 'Introduction', depth: 1, page: null },
      { title: 'Usage', depth: 2, page: null },
    ],
    stats: { entries: 2, 'max-depth': 2, 'unresolved-pages': 2 },
  });
  assert.deepEqual(
    parseYaml(await readFile(path.join(env.outDir, 'outline.yaml'), 'utf8')),
    outlineFromMarkdown(text, { target: 'md', source: 'notes.md' }),
    'outline.yaml stays heading-canonical',
  );
  const decision = parseYaml(await readFile(path.join(env.outDir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(decision.detail.action, 'reconstruct');
  assert.equal(decision.detail.reason, 'reconstructed');
  assert.equal(decision.detail.flat, true);
  assert.equal((await readState(env.outDir)).stages['S0-structure-source'].status, 'done');
});

test('--until S0 makes no reconstruction call; a later resume reconstructs it', async (t) => {
  const env = await makeEnv(t, {
    inputName: 'notes.md',
    input: Buffer.from('# Overview\n\nbody\n'),
    complete: AI_OUTLINE_YAML,
    config: { pipeline: { structure: { source: 'auto' } } },
  });

  await prepareSource(env.ctx, { until: 'S0' });

  assert.equal(env.calls.length, 0, 'no model call when the run stops at S0');
  assert.equal(await exists(path.join(env.outDir, 'outline.ai.yaml')), false);
  const decision = parseYaml(await readFile(path.join(env.outDir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(decision.detail.reason, 'until-before-s1');

  const resumed = await prepareSource(env.ctx, { until: 'S3' });

  assert.equal(resumed.validated, true);
  assert.equal(env.calls.length, 1, 'the resume cannot skip the reconstruction');
  assert.ok(await exists(path.join(env.outDir, 'outline.ai.yaml')));
});

test('a non-flat prose source and a spreadsheet source are never reconstructed', async (t) => {
  const prose = await makeEnv(t, {
    inputName: 'notes.md',
    input: Buffer.from('# One\n\n## Two\n\n### Three\n'),
    complete: AI_OUTLINE_YAML,
    config: { pipeline: { structure: { source: 'auto' } } },
  });
  await prepareSource(prose.ctx);
  assert.equal(prose.calls.length, 0);
  assert.equal(await exists(path.join(prose.outDir, 'outline.ai.yaml')), false);

  const sheet = await makeEnv(t, {
    inputName: 'sample.xls',
    complete: AI_OUTLINE_YAML,
    config: { pipeline: { structure: { source: 'auto' } } },
  });
  const legacy = fakeConverter({ markdown: '# Sheet One\n\nrow\n' });
  await prepareSource(sheet.ctx, { converters: { convertLegacy: legacy.convert } });
  assert.equal(sheet.calls.length, 0, 'a spreadsheet is never flat');
  assert.equal(await exists(path.join(sheet.outDir, 'outline.ai.yaml')), false);
});

test('an invalid outline.ai.yaml is quarantined before S1 and S1 keeps running', async (t) => {
  const corrupt = 'entries: not-a-list\nstats: nope\n';
  const env = await makeEnv(t, {
    inputName: 'notes.md',
    input: Buffer.from('# Overview\n\nbody\n'),
    complete: AI_OUTLINE_YAML,
    config: { pipeline: { structure: { source: 'auto' } } },
  });
  await writeFile(path.join(env.outDir, 'outline.ai.yaml'), corrupt);

  await prepareSource(env.ctx, { until: 'S0' });

  assert.equal(await exists(path.join(env.outDir, 'outline.ai.yaml')), false);
  assert.equal(await readFile(path.join(env.outDir, 'outline.ai.yaml.invalid'), 'utf8'), corrupt);
  assert.equal(env.calls.length, 0, 'the quarantine run does not reconstruct');
  const decision = parseYaml(await readFile(path.join(env.outDir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(decision.detail.reason, 'invalid-ai-outline-quarantined');
});

test('a provider failure during reconstruction degrades to the heading outline', async (t) => {
  const env = await makeEnv(t, {
    inputName: 'notes.md',
    input: Buffer.from('# Overview\n\nbody\n'),
    complete: async () => { throw new Error('endpoint down'); },
    config: { pipeline: { structure: { source: 'auto' } } },
  });

  const result = await prepareSource(env.ctx);

  assert.equal(result.converted, true, 'the source preparation proceeds on failure');
  assert.equal(await exists(path.join(env.outDir, 'outline.ai.yaml')), false);
  const decision = parseYaml(await readFile(path.join(env.outDir, 'decisions', 'structure-reconstruct.yaml'), 'utf8'));
  assert.equal(decision.detail.reason, 'provider-error');
  assert.equal((await readState(env.outDir)).stages['S0-structure-source'].status, 'done');
});
