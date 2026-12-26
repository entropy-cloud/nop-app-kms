#!/usr/bin/env node
// tests/acceptance/multi-format-drill.mjs - the final end-to-end acceptance drill
// of the multi-format document pipeline (roadmap M4-WI24).
//
// One recorded drill over the 11 non-PDF registered formats plus the html intake
// refusal: upload one committed corpus fixture per format through the real REST
// service with a pinned ingest profile, wait, download the ZIP, unzip it and
// inspect the canonical artifacts against the committed WI21 goldens
// (tools/ingest-pipeline/tests/corpus/office/golden/). The PDF row is
// `skipped(accepted-by-2026-12-22-report)`: the PDF path is already accepted by
// docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md.
//
// The drill uses a local dual-route fake model server (fake-model-server.mjs) and
// real conversions through the real ingest CLI: the scope caveat the acceptance
// report records. Nothing here starts MinerU (non-PDF sources never do), and no
// real analyzed corpus or query index is touched - every root is a temp dir.
//
// Usage:
//   MULTI_FORMAT_ACCEPTANCE=1 node packages/kms-ingest/tests/acceptance/multi-format-drill.mjs \
//     --report /tmp/wi24-report.json
//   node packages/kms-ingest/tests/acceptance/multi-format-drill.mjs --rows md,doc,html
//
// Options:
//   --rows <globs>   path-segment globs over `<format>/<id>` (comma separated)
//   --report <path>  write the machine-readable drill report there
//   --work-root <d>  reuse a directory instead of a fresh temp one
//   --keep           keep the work root even without --report
//   --help
//
// Exit codes: 0 every selected row matched its expected outcome, 1 a row failed or
// the drill could not run, 2 usage error.
//
// Cross-package imports are test-only and intended: the WI21 normalization
// functions keep "the same normalization" literally, the Mermaid validator is the
// pipeline's real parser, and the retrieval row imports the query helpers exactly
// as packages/kms-search/tests/office-workdir.test.ts does. The pdf-pipeline
// package keeps zero runtime dependencies.

import { spawn, spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import { cp, mkdir, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { homedir, tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { parseArgs } from 'node:util';

import { load as parseYaml } from '../../../../tools/vendor/js-yaml.mjs';
import { openZip } from '../../../../tools/ingest-pipeline/src/core/zip-reader.mjs';
import { validateMermaid } from '../../../../tools/ingest-pipeline/src/core/mermaid.mjs';
import {
  canonicalJson,
  normalizeText,
} from '../../../../tools/ingest-pipeline/tests/corpus/office/corpus-golden.mjs';
// The real query stack (TypeScript, Node >= 25 type stripping) for the retrieval row.
import { loadConfig as loadQueryConfig } from '../../../../packages/kms-search/src/config.ts';
import { search } from '../../../../packages/kms-search/src/search.ts';
import { openStore } from '../../../../packages/kms-search/src/store.ts';
import { PACKAGE_ROOT, REPO_ROOT } from '../../src/config.mjs';
import { contentTypesFor } from '../../src/formats.mjs';
import { startFakeModelServer } from './fake-model-server.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CORPUS_ROOT = path.join(REPO_ROOT, 'tools', 'ingest-pipeline', 'tests', 'corpus', 'office');
const GOLDEN_ROOT = path.join(CORPUS_ROOT, 'golden');
const PROFILE_TEMPLATE = path.join(HERE, 'wi24-profile.template.yaml');
const INGEST_CLI = path.join(REPO_ROOT, 'tools', 'ingest-pipeline', 'cli.mjs');
const QUERY_ROOT = path.join(REPO_ROOT, 'packages', 'kms-search');
const PROFILE_NAME = 'wi24-acceptance';
const RETRIEVAL_TARGET = 'office-sample';
const WAIT_TIMEOUT_SEC = 30;
const JOB_DEADLINE_MS = 10 * 60 * 1000;
const SERVICE_START_TIMEOUT_MS = 30000;
const SERVICE_STOP_GRACE_MS = 20000;

export const TERMINAL_JOB_STATES = Object.freeze(['succeeded', 'failed', 'cancelled', 'expired']);

// One row per non-PDF registered format plus the html refusal. `until` is the
// upload query stage: S5 is the last stage that succeeds without an
// acceptance.yaml (S6 halts by design when the file is absent). `target` is set
// only for the docx row so the drilled workdir is self-consistently indexable
// under the retrieval row's fixed `--target office-sample` command.
export const DRILL_ROWS = Object.freeze([
  { key: 'docx/requirements', format: 'docx', id: 'requirements', file: 'fixtures/docx/requirements.docx', outcome: 'converted', until: 'S5', target: RETRIEVAL_TARGET },
  { key: 'pptx/crop-to-0', format: 'pptx', id: 'crop-to-0', file: 'fixtures/pptx/crop-to-0.pptx', outcome: 'converted', until: 'S5', extraUntil: ['S2'] },
  { key: 'xlsx/nop-file-orm', format: 'xlsx', id: 'nop-file-orm', file: 'fixtures/xlsx/nop-file-orm.xlsx', outcome: 'converted', until: 'S5' },
  { key: 'doc/47304', format: 'doc', id: '47304', file: 'fixtures/doc/47304.doc', outcome: 'converted', until: 'S5' },
  { key: 'xls/48325', format: 'xls', id: '48325', file: 'fixtures/xls/48325.xls', outcome: 'converted', until: 'S5' },
  { key: 'ppt/text-shapes', format: 'ppt', id: 'text-shapes', file: 'fixtures/ppt/text-shapes.ppt', outcome: 'converted', until: 'S5' },
  { key: 'odt/character-styles', format: 'odt', id: 'character-styles', file: 'fixtures/odt/character-styles.odt', outcome: 'converted', until: 'S5' },
  { key: 'ods/test-spreadsheet', format: 'ods', id: 'test-spreadsheet', file: 'fixtures/ods/test-spreadsheet.ods', outcome: 'converted', until: 'S5' },
  { key: 'odp/test-presentation', format: 'odp', id: 'test-presentation', file: 'fixtures/odp/test-presentation.odp', outcome: 'converted', until: 'S5' },
  { key: 'rtf/tracked-changes', format: 'rtf', id: 'tracked-changes', file: 'fixtures/rtf/tracked-changes.rtf', outcome: 'converted', until: 'S5' },
  { key: 'md/custom-dsl', format: 'md', id: 'custom-dsl', file: 'fixtures/md/custom-dsl.md', outcome: 'converted', until: 'S5' },
  { key: 'html/flex-layout', format: 'html', id: 'flex-layout', file: 'fixtures/html/flex-layout.html', outcome: 'refused', httpStatus: 415, code: 'nop.err.kms.ingest.invalid-content-type', contentType: 'text/html' },
]);

// The PDF row is not a drill row: it is recorded as skipped with its citation.
export const PDF_ROW = Object.freeze({
  format: 'pdf',
  outcome: 'skipped',
  reason: 'accepted-by-2026-12-22-report',
  report: 'docs/reports/pdf-pipeline-service/2026-12-22-acceptance.md',
});

/** The row shape the WI24 contract pins, in the plan's order. */
export const ROW_KEYS = Object.freeze([
  'format',
  'id',
  'input',
  'outcome',
  'httpStatus',
  'code',
  'artifacts',
  'mermaid',
  'evidencePath',
]);
export const ARTIFACT_KEYS = Object.freeze([
  'fullMdSha256',
  'outlineSha256',
  'manifestSha256',
  'outlineEntries',
  'assets',
  'summaryChars',
  'documentFields',
]);
export const MERMAID_KEYS = Object.freeze(['present', 'parseable', 'embeddedMatches', 'sourceLinked']);

/** One drill failure with the artifacts it left behind. */
export class DrillError extends Error {
  constructor(code, message, { artifactsPath = null, details = null } = {}) {
    super(message);
    this.name = 'DrillError';
    this.code = code;
    this.artifactsPath = artifactsPath;
    this.details = details;
  }
}

function assert(condition, message, options) {
  if (!condition) throw new DrillError('assertion', message, options);
  return true;
}

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
const sha256 = (value) => createHash('sha256').update(value).digest('hex');
const isSha256 = (value) => typeof value === 'string' && /^[0-9a-f]{64}$/.test(value);

function log(message) {
  process.stderr.write(`[wi24-drill] ${message}\n`);
}

// --- row selection ----------------------------------------------------------

export function rowKey(row) {
  return `${row.format}/${row.id}`;
}

// Path-segment glob, the WI21 selector rule: `*` never crosses `/`.
export function matchGlob(pattern, key) {
  const want = String(pattern).split('/');
  const have = String(key).split('/');
  if (want.length !== have.length) return false;
  return want.every((segment, index) => {
    const target = have[index];
    if (!segment.includes('*')) return segment === target;
    const escaped = segment
      .split('*')
      .map((part) => part.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'))
      .join('.*');
    return new RegExp(`^${escaped}$`).test(target);
  });
}

/** Select rows by comma-separated `<format>` or `<format>/<id>` globs (empty = every row). */
export function selectRows(selector, rows = DRILL_ROWS) {
  const patterns = String(selector ?? '')
    .split(',')
    .map((pattern) => pattern.trim())
    .filter((pattern) => pattern !== '');
  if (patterns.length === 0) return [...rows];
  const selected = rows.filter((row) =>
    patterns.some(
      (pattern) =>
        matchGlob(pattern, rowKey(row)) ||
        // A bare format name selects every row of that format: `--rows md,doc,html`.
        (!pattern.includes('/') && matchGlob(pattern, row.format)),
    ),
  );
  if (selected.length === 0) {
    throw new DrillError('selector', `row selector matched no rows: ${selector}`);
  }
  return selected;
}

// --- row shape and pass predicate -------------------------------------------

function assertKeys(value, keys, label) {
  assert(value !== null && typeof value === 'object', `${label} is an object`);
  const actual = Object.keys(value).sort();
  const expected = [...keys].sort();
  assert(
    JSON.stringify(actual) === JSON.stringify(expected),
    `${label} keys are exactly [${keys.join(', ')}] (got [${actual.join(', ')}])`,
  );
}

/** The recorded row's shape: the exact key set per outcome. */
export function assertRowShape(row) {
  assertKeys(row, ROW_KEYS, 'row');
  assert(typeof row.format === 'string' && row.format !== '', 'row.format is non-empty');
  assert(typeof row.id === 'string' && row.id !== '', 'row.id is non-empty');
  assert(typeof row.input === 'string' && row.input !== '', 'row.input is non-empty');
  assert(typeof row.evidencePath === 'string' && row.evidencePath !== '', 'row.evidencePath is non-empty');
  if (row.outcome === 'refused') {
    assert(row.httpStatus === 415, `refused row httpStatus 415 (got ${row.httpStatus})`);
    assert(row.code === 'nop.err.kms.ingest.invalid-content-type', `refused row code invalid-content-type (got ${row.code})`);
    assert(row.artifacts === null, 'refused row has no artifacts');
    assert(row.mermaid === null, 'refused row has no mermaid column');
    return true;
  }
  assert(row.outcome === 'converted', `row outcome is converted or refused (got ${row.outcome})`);
  assertKeys(row.artifacts, ARTIFACT_KEYS, 'row.artifacts');
  assertKeys(row.mermaid, MERMAID_KEYS, 'row.mermaid');
  return true;
}

/** The recorded row's pass predicate: a converted row proves every artifact. */
export function assertRowPredicate(row) {
  assertRowShape(row);
  if (row.outcome === 'refused') return true;
  assert(row.httpStatus === 200, `converted row upload accepted (got ${row.httpStatus})`);
  assert(row.code === null, `converted row has no error code (got ${row.code})`);
  const { artifacts, mermaid } = row;
  for (const key of ['fullMdSha256', 'outlineSha256', 'manifestSha256']) {
    assert(isSha256(artifacts[key]), `artifacts.${key} is a sha256 (got ${artifacts[key]})`);
  }
  assert(Number.isInteger(artifacts.outlineEntries) && artifacts.outlineEntries >= 0, 'outline entries are an integer count');
  assert(Number.isInteger(artifacts.assets.count) && artifacts.assets.count >= 0, 'asset count is an integer');
  assert(Array.isArray(artifacts.assets.names), 'asset names are an array');
  assert(artifacts.assets.names.length === artifacts.assets.count, 'asset names match the count');
  assert(Number.isInteger(artifacts.summaryChars) && artifacts.summaryChars > 0, 'summaryChars > 0');
  const fields = artifacts.documentFields;
  assert(fields !== null && typeof fields === 'object', 'documentFields is present');
  for (const key of ['target', 'sourceFormat', 'converter', 'assetCount', 'summaryLength']) {
    assert(fields[key] !== null && fields[key] !== undefined, `documentFields.${key} is non-null`);
  }
  assert(Number.isInteger(fields.summaryLength) && fields.summaryLength > 0, 'documentFields.summaryLength > 0');
  if (mermaid.present) {
    assert(mermaid.parseable === true, 'a present Mermaid artifact parses');
    assert(mermaid.embeddedMatches === true, 'the embedded Mermaid fence matches the .mmd payload');
    assert(mermaid.sourceLinked === true, 'the source image link is present');
  }
  return true;
}

// --- environment ------------------------------------------------------------

function parseEnvFile(text) {
  const values = {};
  for (const line of String(text).split('\n')) {
    const match = /^\s*([A-Za-z_][A-Za-z0-9_]*)=(.*)$/.exec(line);
    if (match) values[match[1]] = match[2].trim();
  }
  return values;
}

/**
 * The operator environment for the drill: the deploy env template supplies
 * NOP_CLI/JAVA_HOME only when the environment does not (the environment wins).
 */
export function deployEnv(env = process.env, { deployFile = path.join(PACKAGE_ROOT, 'deploy', 'env.example') } = {}) {
  const out = { ...env };
  let template = {};
  try {
    template = parseEnvFile(readFileSync(deployFile, 'utf8'));
  } catch {
    template = {};
  }
  for (const key of ['NOP_CLI', 'JAVA_HOME']) {
    if (out[key]) continue;
    const value = String(template[key] ?? '').replace(/\$\{HOME\}|\$HOME/g, homedir());
    if (value) out[key] = value;
  }
  if (out.NOP_CLI && !existsSync(out.NOP_CLI)) {
    log(`warn: sourced NOP_CLI ${out.NOP_CLI} does not exist; falling back to nop-cli on PATH`);
    delete out.NOP_CLI;
  }
  return out;
}

function firstLine(text) {
  return String(text ?? '').trim().split('\n')[0] ?? '';
}

/** Record the toolchain versions the OOXML rows actually used (null when unneeded). */
function captureToolchain(env, needed) {
  if (!needed) return { nopCli: null, java: null };
  const nop = spawnSync(env.NOP_CLI ?? 'nop-cli', ['--version'], { encoding: 'utf8', env });
  const java = spawnSync('java', ['-version'], { encoding: 'utf8', env });
  return {
    nopCli: {
      command: env.NOP_CLI ?? 'nop-cli',
      version: firstLine(`${nop.stdout ?? ''}${nop.stderr ?? ''}`) || null,
    },
    java: {
      home: env.JAVA_HOME ?? null,
      version: firstLine(java.stderr || java.stdout) || null,
    },
  };
}

// --- the service lifecycle helper -------------------------------------------
//
// The same spawn-and-wait-on-server.started pattern as
// packages/kms-ingest/tests/lifecycle.test.mjs, on an ephemeral loopback port with
// a temp data root and no auth (loopback needs no token).

function spawnService({ root, configPath, env }) {
  const child = spawn(
    process.execPath,
    [
      path.join(PACKAGE_ROOT, 'server.mjs'),
      'serve',
      '--port',
      '0',
      '--data-root',
      path.join(root, 'data'),
      '--config',
      configPath,
    ],
    { cwd: REPO_ROOT, stdio: ['ignore', 'pipe', 'pipe'], env },
  );

  const lines = [];
  let buffer = '';
  let resolveStarted;
  let rejectStarted;
  const started = new Promise((resolve, reject) => {
    resolveStarted = resolve;
    rejectStarted = reject;
  });
  started.catch(() => {});

  const timer = setTimeout(() => {
    rejectStarted(new Error(`service did not log server.started in ${SERVICE_START_TIMEOUT_MS}ms; stderr:\n${lines.join('\n')}`));
  }, SERVICE_START_TIMEOUT_MS);
  timer.unref?.();

  const onData = (chunk) => {
    buffer += chunk.toString();
    let index;
    while ((index = buffer.indexOf('\n')) >= 0) {
      const line = buffer.slice(0, index);
      buffer = buffer.slice(index + 1);
      lines.push(line);
      try {
        const parsed = JSON.parse(line);
        if (parsed?.event === 'server.started') {
          clearTimeout(timer);
          resolveStarted(parsed);
        }
      } catch {
        // not a JSON log line
      }
    }
  };
  child.stderr.on('data', onData);
  child.stdout.on('data', onData);
  const exited = new Promise((resolve) => child.once('exit', (code, signal) => resolve({ code, signal })));
  exited.then(({ code }) => {
    rejectStarted(new Error(`service exited ${code} before server.started; stderr:\n${lines.join('\n')}`));
  });
  return { child, lines, started, exited };
}

async function stopService(handle) {
  if (!handle || handle.child.exitCode !== null || handle.child.signalCode !== null) return;
  handle.child.kill('SIGTERM');
  const outcome = await Promise.race([handle.exited, sleep(SERVICE_STOP_GRACE_MS).then(() => 'timeout')]);
  if (outcome === 'timeout') {
    handle.child.kill('SIGKILL');
    await handle.exited;
  }
}

// --- HTTP helpers -----------------------------------------------------------

async function requestJson(url, init) {
  const response = await fetch(url, init);
  const text = await response.text();
  let body = null;
  try {
    body = text === '' ? null : JSON.parse(text);
  } catch {
    body = null;
  }
  return { response, body, text };
}

async function uploadRow(base, row) {
  const file = path.join(CORPUS_ROOT, row.file);
  const bytes = await readFile(file);
  const contentType = row.contentType ?? contentTypesFor(row.format)[0];
  assert(contentType, `${row.key}: a registered content type exists`);
  const query = new URLSearchParams({ profile: PROFILE_NAME });
  if (row.outcome === 'converted') query.set('until', row.until ?? 'S5');
  if (row.target) query.set('target', row.target);
  const { response, body, text } = await requestJson(`${base}/f/upload?${query.toString()}`, {
    method: 'POST',
    headers: { 'content-type': contentType, 'x-filename': path.basename(file) },
    body: bytes,
  });
  return { file, bytes, contentType, query: query.toString(), status: response.status, body, text };
}

async function waitForJob(base, id, { deadlineMs = JOB_DEADLINE_MS } = {}) {
  const deadline = Date.now() + deadlineMs;
  let job = null;
  while (Date.now() < deadline) {
    const { response, body } = await requestJson(
      `${base}/r/NopKmsIngestApi__waitJob?jobId=${encodeURIComponent(id)}&timeout=${WAIT_TIMEOUT_SEC}`,
    );
    assert(response.status === 200, `wait route 200 for ${id} (got ${response.status})`);
    job = body?.data?.job ?? null;
    if (job && TERMINAL_JOB_STATES.includes(job.status)) return job;
  }
  throw new DrillError('timeout', `job ${id} was not terminal within ${deadlineMs}ms: ${JSON.stringify(job)}`);
}

async function downloadResult(base, job, zipPath) {
  const manifest = (await (await fetch(`${base}/r/NopKmsIngestApi__jobFiles?jobId=${encodeURIComponent(job.id)}`)).json()).data;
  const response = await fetch(`${base}${manifest.result.value}`);
  assert(response.status === 200, `result download 200 for ${job.id} (got ${response.status})`);
  const buffer = Buffer.from(await response.arrayBuffer());
  await writeFile(zipPath, buffer);
  const digest = sha256(buffer);
  const header = response.headers.get('x-content-sha256');
  assert(header === digest, `X-Content-Sha256 ${header} equals the downloaded bytes ${digest}`);
  return { path: zipPath, bytes: buffer.length, sha256: digest, header, buffer };
}

// Materialize an archive through the repo's single bounded ZIP reader; the
// system `unzip` mangles UTF-8 entry names, so it is never the archive oracle.
async function unpackArchive(archive, destination) {
  for (const name of archive.names()) {
    assert(!name.startsWith('/') && !name.split('/').includes('..'), `archive entry is workdir-relative: ${name}`);
    const file = path.join(destination, name);
    await mkdir(path.dirname(file), { recursive: true });
    await writeFile(file, archive.read(name));
  }
}

// --- the golden predicates --------------------------------------------------

function goldenRow(row) {
  const dir = path.join(GOLDEN_ROOT, row.format, row.id);
  assert(existsSync(dir), `${row.key}: WI21 golden row exists (${dir})`);
  return dir;
}

async function readGoldenText(row, name) {
  return readFile(path.join(goldenRow(row), name), 'utf8');
}

// Mirrors S4's replaceAssetRef: every `![alt](ref)` of one line is replaced,
// lines without the ref are untouched.
function replaceAssetRef(text, ref, replacement) {
  const escaped = ref.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const refRe = new RegExp(`!\\[[^\\]]*\\]\\(${escaped}(?:\\s+"[^"]*")?\\)`, 'g');
  return text
    .split('\n')
    .map((line) => (refRe.test(line) ? ((refRe.lastIndex = 0), line.replace(refRe, replacement)) : line))
    .join('\n');
}

function mermaidFences(text) {
  return [...String(text).matchAll(/```mermaid\n([\s\S]*?)\n```/g)].map((match) => match[1]);
}

// --- one converted row ------------------------------------------------------

async function runConvertedRow({ row, base, root, evidenceDir, fake }) {
  const artifactsDir = path.join(root, 'runs', row.key);
  await mkdir(artifactsDir, { recursive: true });
  const requestsFrom = fake.requests.length;

  const uploaded = await uploadRow(base, row);
  assert(
    uploaded.status === 200,
    `${row.key}: upload accepted (got ${uploaded.status}: ${uploaded.text})`,
    { artifactsPath: artifactsDir },
  );
  const job = uploaded.body?.data?.job;
  assert(job?.id, `${row.key}: upload returned a job`, { artifactsPath: artifactsDir });

  const waited = await waitForJob(base, job.id);
  if (waited.status !== 'succeeded') {
    const logPath = path.join(root, 'data', 'jobs', job.id, 'worker.log');
    const workerLog = existsSync(logPath) ? await readFile(logPath, 'utf8') : '';
    await writeFile(path.join(artifactsDir, 'worker.log'), workerLog);
    // The work root is temp and may be removed: the durable record of the
    // failure (job record + worker log) is written next to the report first.
    const failureEvidence = await writeEvidence(evidenceDir, row, {
      format: row.format,
      id: row.id,
      input: row.file,
      outcome: 'failed',
      jobId: job.id,
      until: row.until ?? 'S5',
      job: { status: waited.status, exitCode: waited.exitCode, error: waited.error },
      workerLog,
      artifactsPath: artifactsDir,
    }, { suffix: '.failure' });
    throw new DrillError(
      'job-failed',
      `${row.key}: job ${job.id} ${waited.status} (${waited.error?.reason ?? 'no reason'}); artifacts: ${artifactsDir}; evidence: ${failureEvidence}`,
      { artifactsPath: artifactsDir, details: { job: waited } },
    );
  }

  const zipPath = path.join(artifactsDir, 'result.zip');
  const download = await downloadResult(base, waited, zipPath);
  const archive = openZip(download.buffer);
  const entries = archive.names();
  const workdir = waited.result?.workdir;
  assert(typeof workdir === 'string' && workdir !== '', `${row.key}: result carries a workdir name`);
  const unpacked = path.join(artifactsDir, 'workdir');
  await unpackArchive(archive, unpacked);

  const readArtifact = (relative) => {
    assert(entries.includes(relative), `${row.key}: ZIP carries ${relative}`, { artifactsPath: artifactsDir });
    return archive.read(relative);
  };

  // conversion/full.md, normalized the WI21 way. The golden equality is asserted
  // below: directly for rows whose S4 made no replacement, and through the
  // expression predicate for a row whose image was expressed.
  const fullMdRaw = await readArtifact('conversion/full.md');
  const fullMd = normalizeText(fullMdRaw.toString('utf8'));
  const goldenFullMd = normalizeText(await readGoldenText(row, 'full.md'));

  // outline.yaml and assets/manifest.yaml equal their goldens (canonical JSON).
  const outlineRaw = await readArtifact('outline.yaml');
  const outline = parseYaml(outlineRaw.toString('utf8'));
  assert(
    canonicalJson(outline) === (await readGoldenText(row, 'outline.json')),
    `${row.key}: outline.yaml equals the WI21 golden`,
    { artifactsPath: artifactsDir },
  );
  const manifestRaw = await readArtifact('assets/manifest.yaml');
  const manifest = parseYaml(manifestRaw.toString('utf8'));
  assert(
    canonicalJson(manifest) === (await readGoldenText(row, 'manifest.json')),
    `${row.key}: assets/manifest.yaml equals the WI21 golden`,
    { artifactsPath: artifactsDir },
  );

  // Every manifest asset exists in the ZIP with its recorded sha256 and bytes.
  const assets = Array.isArray(manifest?.assets) ? manifest.assets : [];
  for (const asset of assets) {
    const entry = asset.path ?? `media/${asset.name}`;
    assert(entries.includes(entry), `${row.key}: ZIP carries manifest asset ${entry}`, { artifactsPath: artifactsDir });
    const bytes = await readArtifact(entry);
    assert(bytes.length === asset.bytes, `${row.key}: ${entry} is ${asset.bytes} bytes (got ${bytes.length})`);
    assert(sha256(bytes) === asset.sha256, `${row.key}: ${entry} matches its manifest sha256`);
  }

  // Outline entries, summary and the document.yaml projection.
  //
  // The plan's predicate says "outline entries are non-empty". The WI21 golden
  // of doc/47304 is an empty outline (the legacy converter emits body text with
  // no headings and the document is one line), so exact golden equality is the
  // governing proof: an empty golden is asserted empty, every other row is
  // asserted non-empty. The deviation is recorded in the acceptance report.
  const outlineEntries = Array.isArray(outline?.entries) ? outline.entries.length : 0;
  const goldenOutline = JSON.parse(await readGoldenText(row, 'outline.json'));
  const goldenOutlineEntries = Array.isArray(goldenOutline?.entries) ? goldenOutline.entries.length : 0;
  assert(outlineEntries === goldenOutlineEntries, `${row.key}: outline entry count equals the golden`);
  assert(
    goldenOutlineEntries === 0 || outlineEntries > 0,
    `${row.key}: outline entries are non-empty`,
    { artifactsPath: artifactsDir },
  );
  const summaryRaw = await readArtifact('summary.md');
  const summaryChars = summaryRaw.toString('utf8').length;
  assert(summaryChars > 0, `${row.key}: summary.md is non-empty`, { artifactsPath: artifactsDir });
  const documentRaw = await readArtifact('document.yaml');
  const document = parseYaml(documentRaw.toString('utf8'));
  const documentFields = {
    target: document?.doc ?? null,
    sourceFormat: document?.['source-format'] ?? null,
    converter: document?.converter ?? null,
    assetCount: document?.assets?.count ?? null,
    summaryLength: String(document?.['summary-md'] ?? '').length,
  };
  assert(documentFields.target === waited.options?.target, `${row.key}: document.yaml target matches the job target`);
  assert(documentFields.sourceFormat === row.format, `${row.key}: document.yaml source-format is ${row.format}`);
  assert(documentFields.assetCount === assets.length, `${row.key}: document.yaml asset count matches the manifest`);

  // The Mermaid column. A converted row with no launched asset has no artifact;
  // the pptx row expresses its one image as Mermaid.
  const mmdEntries = entries.filter((entry) => /^images\/converted\/.*\.mmd$/.test(entry));
  let mermaid = { present: false, parseable: null, embeddedMatches: null, sourceLinked: null };
  let s2Check = null;
  if (mmdEntries.length > 0) {
    assert(mmdEntries.length === 1, `${row.key}: exactly one .mmd artifact (got ${mmdEntries.length})`, { artifactsPath: artifactsDir });
    const mmd = (await readArtifact(mmdEntries[0])).toString('utf8');
    const validation = await validateMermaid(mmd);
    assert(validation.ok === true, `${row.key}: mermaid.parse accepts the .mmd payload (${JSON.stringify(validation.errors)})`, { artifactsPath: artifactsDir });
    const fences = mermaidFences(fullMd);
    assert(fences.length > 0, `${row.key}: full.md embeds a mermaid fence`, { artifactsPath: artifactsDir });
    const embeddedMatches = fences.every((fence) => fence === mmd);
    assert(embeddedMatches, `${row.key}: every embedded mermaid fence equals the .mmd payload`, { artifactsPath: artifactsDir });
    const refs = assets.map((asset) => asset.path ?? `media/${asset.name}`);
    const sourceLinked = refs.length > 0 && refs.every((ref) => fullMd.includes(`[source image](${ref})`));
    assert(sourceLinked, `${row.key}: the source image link is present`, { artifactsPath: artifactsDir });
    mermaid = { present: true, parseable: true, embeddedMatches, sourceLinked };

    // The S5 full.md is the golden with the one image reference replaced by the
    // expression block plus the source link.
    const ref = refs[0];
    const expected = normalizeText(
      replaceAssetRef(goldenFullMd, ref, `\`\`\`mermaid\n${mmd}\n\`\`\`\n\n[source image](${ref})`),
    );
    assert(
      fullMd === expected,
      `${row.key}: S5 full.md equals the golden with exactly the one image reference expressed`,
      { artifactsPath: artifactsDir },
    );
  } else {
    assert(
      fullMd === goldenFullMd,
      `${row.key}: conversion/full.md equals the WI21 golden`,
      { artifactsPath: artifactsDir },
    );
    assert(
      (manifest?.assets ?? []).length === 0,
      `${row.key}: no Mermaid artifact only when no asset was launched`,
      { artifactsPath: artifactsDir },
    );
  }

  // The pptx row additionally proves the pre-S4 text: a separate --until S2 job.
  for (const until of row.extraUntil ?? []) {
    s2Check = await runUntilJob({ row, until, base, root, artifactsDir, goldenFullMd, evidenceDir });
  }

  const rowRecord = {
    format: row.format,
    id: row.id,
    input: row.file,
    outcome: 'converted',
    httpStatus: uploaded.status,
    code: null,
    artifacts: {
      fullMdSha256: sha256(fullMdRaw),
      outlineSha256: sha256(outlineRaw),
      manifestSha256: sha256(manifestRaw),
      outlineEntries,
      assets: { count: assets.length, names: assets.map((asset) => asset.name).sort() },
      summaryChars,
      documentFields,
    },
    mermaid,
    evidencePath: '',
  };
  const evidence = {
    ...rowRecord,
    jobId: job.id,
    until: row.until ?? 'S5',
    target: waited.options?.target ?? null,
    upload: { status: uploaded.status, query: uploaded.query, contentType: uploaded.contentType, inputSha256: sha256(uploaded.bytes) },
    result: { zip: download, entries: entries.length, workdir },
    worker: { exitCode: waited.exitCode, attempts: waited.attempts },
    // Every fake-model request this row made (the slice starts before its upload).
    modelRequests: fake.requests.slice(requestsFrom).map((request) => request.kind),
    s2Check,
  };
  rowRecord.evidencePath = await writeEvidence(evidenceDir, row, evidence);
  return rowRecord;
}

// One extra `--until <stage>` job for the same fixture (the pptx S2 text proof).
async function runUntilJob({ row, until, base, root, artifactsDir, goldenFullMd }) {
  const uploaded = await uploadRow(base, { ...row, until });
  assert(uploaded.status === 200, `${row.key}: --until ${until} upload accepted (got ${uploaded.status}: ${uploaded.text})`, { artifactsPath: artifactsDir });
  const job = uploaded.body.data.job;
  const waited = await waitForJob(base, job.id);
  assert(
    waited.status === 'succeeded',
    `${row.key}: --until ${until} job succeeded (got ${waited.status}: ${JSON.stringify(waited.error)})`,
    { artifactsPath: artifactsDir },
  );
  const zipPath = path.join(artifactsDir, `until-${until}.zip`);
  const download = await downloadResult(base, waited, zipPath);
  const archive = openZip(download.buffer);
  const fullMd = normalizeText(archive.read('conversion/full.md').toString('utf8'));
  assert(
    fullMd === goldenFullMd,
    `${row.key}: --until ${until} conversion/full.md equals the WI21 golden`,
    { artifactsPath: artifactsDir },
  );
  return { jobId: job.id, until, fullMdSha256: sha256(fullMd), equalsGolden: true };
}

// --- the refused row --------------------------------------------------------

async function runRefusedRow({ row, base, evidenceDir }) {
  const uploaded = await uploadRow(base, row);
  assert(
    uploaded.status === row.httpStatus,
    `${row.key}: upload refused ${row.httpStatus} (got ${uploaded.status}: ${uploaded.text})`,
  );
  const code = uploaded.body?.code ?? null;
  assert(code === row.code, `${row.key}: refusal code ${row.code} (got ${code})`);
  const record = {
    format: row.format,
    id: row.id,
    input: row.file,
    outcome: 'refused',
    httpStatus: uploaded.status,
    code,
    artifacts: null,
    mermaid: null,
    evidencePath: '',
  };
  record.evidencePath = await writeEvidence(evidenceDir, row, {
    ...record,
    contentType: uploaded.contentType,
    query: uploaded.query,
    response: uploaded.body,
  });
  return record;
}

// --- the retrieval row ------------------------------------------------------

/**
 * Index the drilled docx workdir into a temp corpus/index with the real query
 * stack and assert an Office evidence hit through search() - the same shape as
 * packages/kms-search/tests/office-workdir.test.ts.
 */
async function runRetrievalRow({ root, docxWorkdir }) {
  const dir = path.join(root, 'retrieval');
  const corpus = path.join(dir, 'corpus');
  const docDir = path.join(corpus, RETRIEVAL_TARGET);
  await mkdir(corpus, { recursive: true });
  await cp(docxWorkdir, docDir, { recursive: true });

  const state = parseYaml(await readFile(path.join(docDir, 'state.yaml'), 'utf8'));
  assert(
    state.target === RETRIEVAL_TARGET,
    `retrieval: the drilled docx workdir carries target ${RETRIEVAL_TARGET} (got ${state.target})`,
  );

  const configPath = path.join(dir, 'config.yaml');
  await writeFile(
    configPath,
    [
      `corpus: ${corpus}`,
      'index:',
      `  root: ${path.join(dir, 'index-data')}`,
      '  fts-tokenizer: trigram',
      'embedding:',
      '  adapter: none',
      '',
    ].join('\n'),
  );

  const indexed = spawnSync(
    process.execPath,
    [
      path.join(QUERY_ROOT, 'index.ts'),
      '--target',
      RETRIEVAL_TARGET,
      '--corpus',
      corpus,
      '--root',
      dir,
      '--config',
      configPath,
      '--json',
    ],
    { cwd: REPO_ROOT, encoding: 'utf8', timeout: 300000 },
  );
  assert(
    indexed.status === 0,
    `retrieval: index exit 0 (got ${indexed.status}): ${indexed.stderr || indexed.stdout}`,
  );
  let indexJson = null;
  try {
    indexJson = JSON.parse(indexed.stdout);
  } catch {
    indexJson = null;
  }
  assert(indexJson?.docsIndexed === 1, `retrieval: docsIndexed 1 (got ${indexJson?.docsIndexed})`);
  assert(indexJson?.freshnessScope === 'target', 'retrieval: a --target run scopes freshness to it');

  const chapterDir = path.join(docDir, 'split', 'chapters');
  const chapters = (await readdir(chapterDir)).filter((name) => name.endsWith('.md')).sort();
  assert(chapters.length > 0, 'retrieval: the drilled workdir has chapters');
  const firstChapter = chapters[0];
  const sidecar = parseYaml(await readFile(path.join(chapterDir, firstChapter.replace(/\.md$/, '.yaml')), 'utf8'));
  const q = String(sidecar?.title ?? '').trim();
  assert(q !== '', 'retrieval: the first chapter has a title');
  const body = await readFile(path.join(chapterDir, firstChapter), 'utf8');
  // hitSentence() collapses whitespace before slicing, so the plan's "first 40
  // characters of the chapter body" is compared in that same normalized form.
  const expectedSubstring = body.replace(/\s+/g, ' ').trim().slice(0, 40);
  assert(expectedSubstring.length > 0, 'retrieval: the first chapter has a body');

  const config = await loadQueryConfig({ userConfig: configPath });
  const store = openStore(path.join(dir, 'index-data', 'kb.sqlite'), { tokenizer: 'trigram' });
  try {
    const result = await search(store, null, config, { q });
    const results = result.results ?? [];
    const hit = results.find(
      (entry) =>
        entry.doc === RETRIEVAL_TARGET &&
        (entry.source?.chapter_file ?? entry.chapter_file) === firstChapter,
    );
    assert(hit, `retrieval: a hit for ${RETRIEVAL_TARGET} ${firstChapter} (got ${results.length} result(s))`);
    assert(
      hit.text_snippet.includes(expectedSubstring),
      `retrieval: text_snippet contains "${expectedSubstring}" (got "${hit.text_snippet}")`,
    );
    const chapterFile = hit.source?.chapter_file ?? hit.chapter_file;
    // The temp chapter path is probe-time evidence: it is asserted to exist now,
    // and the report keeps the durable hit fields instead of this path.
    const chapterPath = path.join(chapterDir, chapterFile);
    assert(existsSync(chapterPath), `retrieval: source.chapter_file exists on disk (${chapterPath})`);
    return {
      doc: hit.doc,
      chapter_file: chapterFile,
      text_snippet: hit.text_snippet,
      q,
      expectedSubstring,
      results: results.length,
      index: { docsIndexed: indexJson.docsIndexed, freshnessScope: indexJson.freshnessScope, indexComplete: indexJson.indexComplete ?? null },
      chapterPath,
    };
  } finally {
    store.close();
  }
}

// --- evidence and report ----------------------------------------------------

async function writeEvidence(evidenceDir, row, payload, { suffix = '' } = {}) {
  await mkdir(evidenceDir, { recursive: true });
  const file = path.join(evidenceDir, `${row.format}-${row.id}${suffix}.json`);
  await writeFile(file, `${JSON.stringify(payload, null, 2)}\n`);
  return file;
}

// --- the drill --------------------------------------------------------------

/**
 * Run the drill over `rows` and return (and optionally write) the report.
 * Throws the first row failure after writing the report, so a failed run still
 * leaves its evidence.
 */
export async function runDrill({
  rows = DRILL_ROWS,
  reportPath = null,
  workRoot = null,
  keep = false,
  log: logFn = log,
} = {}) {
  const startedAt = Date.now();
  const root = workRoot ?? (await mkdtemp(path.join(tmpdir(), 'wi24-acceptance-')));
  await mkdir(root, { recursive: true });
  const evidenceDir = reportPath
    ? path.join(path.dirname(reportPath), 'wi24-evidence')
    : path.join(root, 'evidence');

  const env = deployEnv();
  const fake = await startFakeModelServer();
  env.WI24_FAKE_MODEL_URL = fake.url;

  const serviceConfig = {
    limits: {
      minFreeBytes: 1,
      maxJobDurationMs: JOB_DEADLINE_MS,
      // The drill uploads every row back to back; the shipped token bucket
      // (30/min, burst 10) would throttle a fast machine for no acceptance value.
      uploadRatePerMinute: 1000,
      uploadBurst: 100,
    },
    pipeline: { profiles: { [PROFILE_NAME]: PROFILE_TEMPLATE } },
    workers: { concurrency: 1 },
  };
  const configPath = path.join(root, 'service.json');
  await writeFile(configPath, `${JSON.stringify(serviceConfig, null, 2)}\n`);

  const needsToolchain = rows.some((row) => ['docx', 'pptx', 'xlsx'].includes(row.format));
  const toolchain = captureToolchain(env, needsToolchain);

  logFn(`work root: ${root}`);
  logFn(`fake model server: ${fake.url}`);

  const service = spawnService({ root, configPath, env });
  const rowsOut = [];
  let retrieval = null;
  const failures = [];
  let base = null;
  const docxWorkdirs = new Map();

  try {
    const info = await service.started;
    base = `http://127.0.0.1:${info.port}`;
    logFn(`service: ${base}`);

    for (const row of rows) {
      try {
        const record =
          row.outcome === 'refused'
            ? await runRefusedRow({ row, base, evidenceDir })
            : await runConvertedRow({ row, base, root, evidenceDir, fake });
        rowsOut.push(record);
        if (row.format === 'docx') {
          const unpacked = path.join(root, 'runs', row.key, 'workdir');
          docxWorkdirs.set(rowKey(row), unpacked);
        }
        logFn(`ok ${row.key} ${row.outcome}${record.mermaid?.present ? ' mermaid=present' : ''} evidence=${record.evidencePath}`);
      } catch (error) {
        failures.push(error);
        rowsOut.push({
          key: rowKey(row),
          failure: {
            code: error?.code ?? 'error',
            message: error?.message ?? String(error),
            artifactsPath: error?.artifactsPath ?? null,
          },
        });
        logFn(`FAIL ${rowKey(row)}: ${error?.message ?? error}`);
        // A failed row must not hide the other rows: the plan records each
        // failure and holds. Only a dead service ends the loop.
        if (service.child.exitCode !== null || service.child.signalCode !== null) break;
      }
    }

    if (docxWorkdirs.has('docx/requirements')) {
      try {
        retrieval = await runRetrievalRow({ root, docxWorkdir: docxWorkdirs.get('docx/requirements') });
        await mkdir(evidenceDir, { recursive: true });
        await writeFile(path.join(evidenceDir, 'retrieval.json'), `${JSON.stringify(retrieval, null, 2)}\n`);
        logFn(
          `ok retrieval doc=${retrieval.doc} chapter_file=${retrieval.chapter_file} q=${JSON.stringify(retrieval.q)}`,
        );
        logFn(`retrieval text_snippet: ${retrieval.text_snippet}`);
      } catch (error) {
        failures.push(error);
        logFn(`FAIL retrieval: ${error?.message ?? error}`);
      }
    }
  } finally {
    await stopService(service);
    await fake.close();
  }

  const report = {
    schema: 'wi24-acceptance/1',
    ok: failures.length === 0,
    startedAt: new Date(startedAt).toISOString(),
    finishedAt: new Date().toISOString(),
    durationMs: Date.now() - startedAt,
    environment: {
      node: process.version,
      platform: process.platform,
      arch: process.arch,
      cwd: REPO_ROOT,
      ingestCli: INGEST_CLI,
      profileTemplate: PROFILE_TEMPLATE,
      profileName: PROFILE_NAME,
      fakeModelUrl: fake.url,
      toolchain,
      serviceConfig,
    },
    pdfRow: PDF_ROW,
    rows: rowsOut,
    retrieval,
    failures: failures.map((failure) => ({
      code: failure.code ?? 'error',
      message: failure.message,
      artifactsPath: failure.artifactsPath ?? null,
    })),
  };

  if (reportPath) {
    await mkdir(path.dirname(reportPath), { recursive: true });
    await writeFile(reportPath, `${JSON.stringify(report, null, 2)}\n`);
    logFn(`report: ${reportPath}`);
  }
  if (workRoot || keep) {
    logFn(`work root kept: ${root}`);
  } else {
    await rm(root, { recursive: true, force: true });
  }
  if (failures.length > 0) {
    const first = failures[0];
    throw new DrillError(
      'drill',
      `${failures.length} drill check(s) failed; first: ${first.message}`,
      { artifactsPath: first.artifactsPath ?? null, details: { failures: failures.length } },
    );
  }
  return report;
}

// --- entry ------------------------------------------------------------------

function usage() {
  process.stderr.write(
    'usage: node multi-format-drill.mjs [--rows <globs>] [--report <path>] [--work-root <dir>] [--keep]\n',
  );
}

async function main(argv = process.argv.slice(2)) {
  let values;
  try {
    ({ values } = parseArgs({
      args: argv,
      allowPositionals: false,
      options: {
        rows: { type: 'string' },
        report: { type: 'string' },
        'work-root': { type: 'string' },
        keep: { type: 'boolean', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    }));
  } catch (error) {
    usage();
    return 2;
  }
  if (values.help) {
    usage();
    return 0;
  }
  // The full drill is env-gated: it spawns the real ingest CLI and nop-cli. A
  // selected subset (the fast test) may run without the gate.
  if (process.env.MULTI_FORMAT_ACCEPTANCE !== '1' && values.rows === undefined) {
    log('skipped: set MULTI_FORMAT_ACCEPTANCE=1 to run the full drill, or select a subset with --rows');
    return 0;
  }
  const rows = selectRows(values.rows ?? '');
  const report = await runDrill({
    rows,
    reportPath: values.report ?? null,
    workRoot: values['work-root'] ? path.resolve(values['work-root']) : null,
    keep: values.keep === true,
  });
  const converted = report.rows.filter((row) => row.outcome === 'converted').length;
  const refused = report.rows.filter((row) => row.outcome === 'refused').length;
  process.stdout.write(
    `drill: ${report.rows.length} row(s) - ${converted} converted, ${refused} refused${report.retrieval ? ', retrieval hit' : ''}\n`,
  );
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (error) {
    process.stderr.write(`[wi24-drill] FAILED: ${error?.stack ?? error}\n`);
    process.exitCode = 1;
  }
}
