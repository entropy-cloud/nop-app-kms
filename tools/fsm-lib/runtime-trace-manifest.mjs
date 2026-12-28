/**
 * runtime-trace-manifest.mjs — shared reader/validator for the WI26 real
 * runtime harness trace manifest (`wi23-trace-manifest-v1`).
 *
 * Contract authority: docs/design/fsm-proof-toolchain.md §5「差分 ①③ harness 契约」.
 * Both the truth rejudge ledger and the runtime real gate consume this module;
 * manifest parsing/validation has exactly one implementation here.
 *
 * Closed keys: TRACE_MANIFEST_KEYS. Validation covers closed keys, per-key
 * types, absolute xdef/corpusDir, basename/relative output names, stepTraces
 * set equality with the traces directory, output/input byte sha256 recompute,
 * empty loadFailures, entropy pin, git commit shapes and non-empty mvnCommand.
 *
 * Pure read-only: never writes files. Failure throws TraceManifestError
 * (`code = E_MANIFEST`, or `E_MANIFEST_MISSING` when manifest.json is absent)
 * so callers decide whether that means invalid (gate) or fail-loud (rejudge).
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { enumerateCorpus } from './runtime-differential.mjs';

export const TRACE_MANIFEST_SCHEMA = 'wi23-trace-manifest-v1';
export const TRACE_MANIFEST_KEYS = Object.freeze([
  'schema', 'xdef', 'corpusDir', 'loadSnapshot', 'stepTraces',
  'entropyHead', 'entropyBase', 'erpCommit', 'mvnCommand', 'sha256', 'inputs', 'loadFailures',
]);
export const ENTROPY_BASE_PIN = '5b0e96ca2489a6df411fd9bd87d782e1d67149e2';
export const TRACE_MANIFEST_FILE = 'manifest.json';

const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;
const TRACE_SUFFIX = '.trace.json';

export class TraceManifestError extends Error {
  constructor(message, code = 'E_MANIFEST') {
    super(message);
    this.name = 'TraceManifestError';
    this.code = code;
  }
}

function fail(message, code = 'E_MANIFEST') {
  throw new TraceManifestError(message, code);
}

function isPlainObject(value) {
  return value !== null && typeof value === 'object' && !Array.isArray(value);
}

function assertClosedObject(obj, keys, label) {
  if (!isPlainObject(obj)) fail(`${label} must be an object`);
  const extra = Object.keys(obj).filter((k) => !keys.includes(k)).sort(compareUtf8);
  if (extra.length) fail(`${label} closed-key violation: ${extra.join(', ')}`);
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(obj, k)).sort(compareUtf8);
  if (missing.length) fail(`${label} missing closed keys: ${missing.join(', ')}`);
  return obj;
}

function assertString(value, label, { allowEmpty = false } = {}) {
  if (typeof value !== 'string' || (!allowEmpty && value.length === 0)) {
    fail(`${label} must be a non-empty string`);
  }
  return value;
}

function assertHex(value, pattern, label) {
  if (typeof value !== 'string' || !pattern.test(value)) fail(`${label} must match ${pattern}`);
  return value;
}

function assertBasename(value, label) {
  if (typeof value !== 'string' || value.length === 0 || path.basename(value) !== value
    || value.includes('/') || value.includes('\\')) {
    fail(`${label} must be a non-empty basename relative to the traces directory`);
  }
  return value;
}

async function readText(file, label) {
  try {
    return await readFile(file, 'utf8');
  } catch (e) {
    fail(`${label} unreadable (${file}): ${e.message}`);
  }
}

function sameArray(a, b) {
  return a.length === b.length && a.every((v, i) => v === b[i]);
}

/**
 * Read and fully validate `<tracesDir>/manifest.json`.
 * @param {string} tracesDir directory holding manifest.json, the load snapshot and trace json files
 * @returns {Promise<object>} the parsed manifest (after validation)
 */
export async function readTraceManifest(tracesDir) {
  const dir = path.resolve(tracesDir);
  const manifestPath = path.join(dir, TRACE_MANIFEST_FILE);
  let text;
  try {
    text = await readFile(manifestPath, 'utf8');
  } catch (e) {
    if (e.code === 'ENOENT') fail(`trace manifest not found: ${manifestPath}`, 'E_MANIFEST_MISSING');
    fail(`trace manifest unreadable: ${e.message}`);
  }
  let manifest;
  try {
    manifest = JSON.parse(text);
  } catch (e) {
    fail(`trace manifest is not valid JSON: ${e.message}`);
  }

  assertClosedObject(manifest, TRACE_MANIFEST_KEYS, 'trace manifest');
  if (manifest.schema !== TRACE_MANIFEST_SCHEMA) {
    fail(`trace manifest.schema "${String(manifest.schema)}" must be ${TRACE_MANIFEST_SCHEMA}`);
  }

  assertString(manifest.xdef, 'trace manifest.xdef');
  if (!path.isAbsolute(manifest.xdef)) fail('trace manifest.xdef must be an absolute path');
  assertString(manifest.corpusDir, 'trace manifest.corpusDir');
  if (!path.isAbsolute(manifest.corpusDir)) fail('trace manifest.corpusDir must be an absolute path');

  assertBasename(manifest.loadSnapshot, 'trace manifest.loadSnapshot');
  if (manifest.loadSnapshot === TRACE_MANIFEST_FILE) {
    fail('trace manifest.loadSnapshot must not be manifest.json');
  }

  if (!Array.isArray(manifest.stepTraces) || manifest.stepTraces.length === 0) {
    fail('trace manifest.stepTraces must be a non-empty array');
  }
  for (const [i, name] of manifest.stepTraces.entries()) {
    assertBasename(name, `trace manifest.stepTraces[${i}]`);
    if (!name.endsWith(TRACE_SUFFIX) || name.length <= TRACE_SUFFIX.length) {
      fail(`trace manifest.stepTraces[${i}] "${String(name)}" must end with ${TRACE_SUFFIX}`);
    }
  }
  if (new Set(manifest.stepTraces).size !== manifest.stepTraces.length) {
    fail('trace manifest.stepTraces must be unique');
  }
  for (let i = 1; i < manifest.stepTraces.length; i++) {
    if (compareUtf8(manifest.stepTraces[i - 1], manifest.stepTraces[i]) >= 0) {
      fail('trace manifest.stepTraces must be sorted in UTF-8 byte order');
    }
  }

  assertHex(manifest.entropyHead, HEX40, 'trace manifest.entropyHead');
  assertHex(manifest.erpCommit, HEX40, 'trace manifest.erpCommit');
  if (manifest.entropyBase !== ENTROPY_BASE_PIN) {
    fail(`trace manifest.entropyBase must equal pinned ${ENTROPY_BASE_PIN}`);
  }
  assertString(manifest.mvnCommand, 'trace manifest.mvnCommand');

  if (!Array.isArray(manifest.loadFailures)) fail('trace manifest.loadFailures must be an array');
  if (manifest.loadFailures.length !== 0) {
    fail(`trace manifest.loadFailures must be empty (got ${manifest.loadFailures.length}) — non-empty load failures cannot claim a full load`);
  }

  // stepTraces must equal the trace files actually present in the traces directory.
  let entries;
  try {
    entries = await readdir(dir, { withFileTypes: true });
  } catch (e) {
    fail(`trace manifest traces directory unreadable (${dir}): ${e.message}`);
  }
  const traceFiles = entries
    .filter((e) => e.isFile() && e.name.endsWith(TRACE_SUFFIX))
    .map((e) => e.name)
    .sort(compareUtf8);
  if (!sameArray(manifest.stepTraces, traceFiles)) {
    fail(`trace manifest.stepTraces set must equal the ${dir} *.trace.json files`);
  }

  // sha256: key set === {loadSnapshot} ∪ stepTraces; values are 64-hex and match actual bytes.
  if (!isPlainObject(manifest.sha256)) fail('trace manifest.sha256 must be an object');
  const expectedShaKeys = ['loadSnapshot', ...manifest.stepTraces].sort(compareUtf8);
  const actualShaKeys = Object.keys(manifest.sha256).sort(compareUtf8);
  if (!sameArray(actualShaKeys, expectedShaKeys)) {
    fail('trace manifest.sha256 key set must equal {loadSnapshot} ∪ stepTraces');
  }
  for (const key of expectedShaKeys) {
    assertHex(manifest.sha256[key], HEX64, `trace manifest.sha256[${key}]`);
  }
  const outputFiles = [['loadSnapshot', manifest.loadSnapshot], ...manifest.stepTraces.map((name) => [name, name])];
  for (const [key, file] of outputFiles) {
    const content = await readText(path.join(dir, file), `trace manifest output ${file}`);
    if (sha256(content) !== manifest.sha256[key]) {
      fail(`trace manifest.sha256[${key}] does not match actual bytes of ${file}`);
    }
  }

  // inputs: {xdefSha256, models}; both recompute against real bytes and the real corpus set.
  if (!isPlainObject(manifest.inputs)) fail('trace manifest.inputs must be an object');
  assertClosedObject(manifest.inputs, ['xdefSha256', 'models'], 'trace manifest.inputs');
  assertHex(manifest.inputs.xdefSha256, HEX64, 'trace manifest.inputs.xdefSha256');
  const xdefText = await readText(manifest.xdef, 'trace manifest.xdef');
  if (sha256(xdefText) !== manifest.inputs.xdefSha256) {
    fail('trace manifest.inputs.xdefSha256 does not match actual xdef bytes');
  }
  if (!isPlainObject(manifest.inputs.models)) fail('trace manifest.inputs.models must be an object');
  const inputRels = Object.keys(manifest.inputs.models).sort(compareUtf8);
  for (const rel of inputRels) {
    if (path.isAbsolute(rel) || rel.split('/').includes('..') || !rel.endsWith('.fsm.xml')) {
      fail(`trace manifest.inputs.models key must be a corpus-relative .fsm.xml path: ${rel}`);
    }
    assertHex(manifest.inputs.models[rel], HEX64, `trace manifest.inputs.models[${rel}]`);
  }
  let corpusFiles;
  try {
    corpusFiles = await enumerateCorpus(manifest.corpusDir);
  } catch (e) {
    fail(`trace manifest.corpusDir unreadable (${manifest.corpusDir}): ${e.message}`);
  }
  const corpusRels = corpusFiles
    .map((full) => path.relative(manifest.corpusDir, full).split(path.sep).join('/'))
    .sort(compareUtf8);
  if (!sameArray(inputRels, corpusRels)) {
    fail(`trace manifest.inputs.models key set must equal the ${manifest.corpusDir} recursive .fsm.xml corpus set (${corpusRels.length} models)`);
  }
  for (const rel of corpusRels) {
    const content = await readText(path.join(manifest.corpusDir, rel), `trace manifest corpus model ${rel}`);
    if (sha256(content) !== manifest.inputs.models[rel]) {
      fail(`trace manifest.inputs.models[${rel}] does not match actual corpus bytes`);
    }
  }

  return manifest;
}
