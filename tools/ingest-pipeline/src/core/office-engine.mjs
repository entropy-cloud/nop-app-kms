// src/core/office-engine.mjs — Office (docx/pptx/xlsx) conversion engine adapter.
//
// One process boundary for every Office conversion: a config-driven executable with
// a pinned version floor, per-call temp-dir confinement, process-group timeout and
// cancellation, ordered output validation (a zero exit code is not proof) and
// deterministic provenance. Later work items call `convert()` instead of spawning
// the engine themselves; extending the supported formats means extending the pair
// table, not this adapter.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { constants as fsConstants } from 'node:fs';
import {
  access, copyFile, lstat, mkdir, mkdtemp, readFile, readdir, rename, rm, stat,
} from 'node:fs/promises';
import path from 'node:path';
import { PACKAGE_ROOT, officeEngineConfig } from '../config.mjs';
import {
  SecurityError,
  assertNoEntityParts,
  inspectArchiveCached,
  macroRecord,
  readFileBounded,
} from './office-security.mjs';

// format -> targets the engine can produce. WI4/WI5 extend this table.
export const OFFICE_SUPPORTED_PAIRS = Object.freeze({
  docx: Object.freeze(['md']),
  pptx: Object.freeze(['md']),
  xlsx: Object.freeze(['md', 'shtml']),
});

export const OFFICE_ERROR_CODES = Object.freeze([
  'engine-missing',
  'spawn-failed',
  'engine-version',
  'input-invalid',
  'unsupported-pair',
  'timeout',
  'cancelled',
  'engine-failed',
  'empty-output',
  'output-too-large',
  'output-invalid',
]);

const STDERR_TAIL_BYTES = 4096;
const VERSION_PROBE_TIMEOUT_MS = 10000;
const PATH_SEPARATOR_RE = /[\\/]/;

// One closed error type: code is always one of OFFICE_ERROR_CODES, message never
// carries the temp path, and stderrTail is bounded.
export class OfficeEngineError extends Error {
  constructor(code, message, extra = {}) {
    super(message);
    this.name = 'OfficeEngineError';
    this.code = code;
    if (extra.detail !== undefined) this.detail = extra.detail;
    if (extra.exitCode !== undefined) this.exitCode = extra.exitCode;
    if (extra.signal !== undefined) this.signal = extra.signal;
    if (extra.stderrTail !== undefined) this.stderrTail = extra.stderrTail;
  }
}

export function isSupportedPair(format, target) {
  const targets = OFFICE_SUPPORTED_PAIRS[format];
  return Array.isArray(targets) && targets.includes(target);
}

function assertPair(format, target) {
  if (!isSupportedPair(format, target)) {
    throw new OfficeEngineError('unsupported-pair', `unsupported conversion pair ${String(format)} -> ${String(target)}`, {
      detail: `${String(format)}->${String(target)}`,
    });
  }
}

// Pure: the argv is fixed by the pair. `-a media` is passed only for docx, and no
// caller filename or shell string is ever interpolated.
export function buildArgv({ format, target } = {}) {
  assertPair(format, target);
  const argv = ['convert'];
  if (format === 'docx') argv.push('-a', 'media');
  argv.push('-o', `out.${target}`, `input.${format}`);
  return argv;
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex');
}

function stderrTail(text) {
  return (text || '').slice(-STDERR_TAIL_BYTES);
}

// The pre-scan's internal codes become the engine's one boundary code: the
// detail names the guard that refused (zip | zip-invalid | xml-entity |
// archive-nested), never a temp path or an internal class name.
function mapSecurityError(error) {
  if (!(error instanceof SecurityError)) return error;
  const detail = {
    'zip-too-large': 'zip',
    'zip-invalid': 'zip-invalid',
    'xml-entity-unsupported': 'xml-entity',
    'archive-nested': 'archive-nested',
  }[error.code] ?? 'zip-invalid';
  return new OfficeEngineError('input-invalid', error.message, { detail });
}

/**
 * The JVM options for one conversion: append the heap cap to whatever
 * NOP_CLI_OPTS already carries instead of replacing it.
 */
export function heapOptions(existing, heapMb) {
  const base = typeof existing === 'string' ? existing.trim() : '';
  return `${base ? `${base} ` : ''}-Xmx${heapMb}m`;
}

// Exported for the dependency probe (doctor.mjs): `nop-cli --version` keeps
// this parser, and the jar/pin comparisons use the same dotted comparison.
export function parseVersion(text) {
  const tokens = String(text ?? '').match(/\d+(?:\.\d+)*/g);
  return tokens && tokens.length ? tokens[tokens.length - 1] : null;
}

export function compareVersions(a, b) {
  const left = a.split('.').map(Number);
  const right = b.split('.').map(Number);
  const length = Math.max(left.length, right.length);
  for (let i = 0; i < length; i++) {
    const x = left[i] ?? 0;
    const y = right[i] ?? 0;
    if (x !== y) return x < y ? -1 : 1;
  }
  return 0;
}

function toSpawnError(error) {
  if (error?.code === 'ENOENT') {
    return new OfficeEngineError('engine-missing', 'engine command was not found', { detail: 'spawn-enoent' });
  }
  return new OfficeEngineError('spawn-failed', 'engine command could not be spawned', { detail: error?.code ?? 'spawn' });
}

async function isExecutableFile(file) {
  try {
    const info = await stat(file);
    if (!info.isFile()) return false;
    await access(file, fsConstants.X_OK);
    return true;
  } catch {
    return false;
  }
}

// A command with a separator is a path: package root first, then repo root. A bare
// name is looked up on the merged env's PATH; if nothing matches it is returned
// unchanged so spawn reports ENOENT -> engine-missing.
async function resolveCommand(command, env) {
  if (PATH_SEPARATOR_RE.test(command)) {
    if (path.isAbsolute(command)) return command;
    const inPackage = path.resolve(PACKAGE_ROOT, command);
    if (await isExecutableFile(inPackage)) return inPackage;
    return path.resolve(PACKAGE_ROOT, '..', '..', command);
  }
  const pathValue = env.PATH ?? env.Path ?? '';
  for (const entry of pathValue.split(path.delimiter)) {
    const candidate = path.resolve(entry === '' ? '.' : entry, command);
    if (await isExecutableFile(candidate)) return candidate;
  }
  return command;
}

function runVersionProbe(command, env) {
  return new Promise((resolve, reject) => {
    let child;
    try {
      child = spawn(command, ['--version'], {
        env, stdio: ['ignore', 'pipe', 'pipe'], shell: false, windowsHide: true,
      });
    } catch (error) {
      reject(toSpawnError(error));
      return;
    }
    let stdout = '';
    let stderr = '';
    let settled = false;
    const timer = setTimeout(() => { try { child.kill('SIGKILL'); } catch { /* already gone */ } }, VERSION_PROBE_TIMEOUT_MS);
    timer.unref?.();
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      fn();
    };
    child.stdout.on('data', (chunk) => { stdout += chunk; });
    child.stderr.on('data', (chunk) => { stderr += chunk; });
    child.once('error', (error) => finish(() => reject(toSpawnError(error))));
    child.once('close', (code, signal) => finish(() => {
      if (signal) {
        reject(new OfficeEngineError('engine-version', 'engine version probe did not finish', { signal }));
      } else {
        resolve({ code, stdout, stderr });
      }
    }));
  });
}

async function probeEngineVersion(command, env, minVersion) {
  const { stdout, stderr } = await runVersionProbe(command, env);
  const version = parseVersion(`${stdout}\n${stderr}`);
  if (!version) {
    throw new OfficeEngineError('engine-version', 'engine version could not be parsed', { detail: 'unparsable' });
  }
  if (compareVersions(version, minVersion) < 0) {
    throw new OfficeEngineError('engine-version', `engine version ${version} is below the required ${minVersion}`, { detail: 'too-low' });
  }
  return version;
}

async function validateInput(inputPath, format, config) {
  if (typeof inputPath !== 'string' || inputPath === '') {
    throw new OfficeEngineError('input-invalid', 'input path is required', { detail: 'missing' });
  }
  let info;
  try {
    info = await lstat(inputPath);
  } catch {
    throw new OfficeEngineError('input-invalid', 'input file does not exist', { detail: 'missing' });
  }
  if (info.isSymbolicLink()) {
    throw new OfficeEngineError('input-invalid', 'input must not be a symlink', { detail: 'symlink' });
  }
  if (!info.isFile()) {
    throw new OfficeEngineError('input-invalid', 'input must be a regular file', { detail: 'not-a-file' });
  }
  const extension = path.extname(inputPath).slice(1).toLowerCase();
  if (extension !== format) {
    throw new OfficeEngineError('input-invalid', `input extension .${extension} does not match format ${format}`, { detail: 'extension' });
  }
  if (info.size < 1) {
    throw new OfficeEngineError('input-invalid', 'input file is empty', { detail: 'empty' });
  }
  if (info.size > config['max-input-bytes']) {
    throw new OfficeEngineError('input-invalid', `input exceeds ${config['max-input-bytes']} bytes`, { detail: 'too-large' });
  }
}

// Bounded per-stream capture: keeps draining the pipe (so the child never blocks)
// but retains at most `limit` bytes and marks that it truncated.
function makeCollector(limit) {
  const chunks = [];
  let size = 0;
  let truncated = false;
  return {
    push(chunk) {
      if (!chunk?.length) return;
      if (size >= limit) { truncated = true; return; }
      const room = limit - size;
      if (chunk.length > room) {
        chunks.push(chunk.subarray(0, room));
        size = limit;
        truncated = true;
      } else {
        chunks.push(chunk);
        size += chunk.length;
      }
    },
    text() {
      const text = Buffer.concat(chunks).toString('utf8');
      return truncated ? `${text}\n[truncated at ${limit} bytes]` : text;
    },
  };
}

function runEngine({ command, argv, cwd, env, signal, config }) {
  const timeoutMs = config['timeout-ms'];
  const killGraceMs = config['kill-grace-ms'];
  const maxStdio = config['max-stdio-bytes'];
  const useProcessGroup = process.platform !== 'win32';
  const engineEnv = { ...env, NOP_CLI_OPTS: heapOptions(env.NOP_CLI_OPTS, config['jvm-max-heap-mb']) };

  let child;
  try {
    child = spawn(command, argv, {
      cwd,
      env: engineEnv,
      stdio: ['ignore', 'pipe', 'pipe'],
      detached: useProcessGroup,
      shell: false,
      windowsHide: true,
    });
  } catch (error) {
    throw toSpawnError(error);
  }

  const stdout = makeCollector(maxStdio);
  const stderr = makeCollector(maxStdio);
  child.stdout.on('data', (chunk) => stdout.push(chunk));
  child.stderr.on('data', (chunk) => stderr.push(chunk));

  let killedFor = null;
  let killedAt = 0;
  let graceTimer = null;

  // Signal the whole process group so a grandchild started by the engine cannot
  // survive; fall back to the direct child (Windows, or a vanished group).
  const sendSignal = (sig) => {
    if (!child.pid) return;
    if (useProcessGroup) {
      try {
        process.kill(-child.pid, sig);
        return;
      } catch (error) {
        if (error?.code === 'ESRCH') return;
      }
    }
    try { child.kill(sig); } catch { /* already exited */ }
  };

  // True while anything still holds the group (the engine or a grandchild);
  // EPERM means it exists but is not ours to signal.
  const groupAlive = () => {
    if (!useProcessGroup || !child.pid) return false;
    try {
      process.kill(-child.pid, 0);
      return true;
    } catch (error) {
      return error?.code === 'EPERM';
    }
  };

  const killTree = (reason) => {
    if (killedFor) return;
    killedFor = reason;
    killedAt = Date.now();
    sendSignal('SIGTERM');
    graceTimer = setTimeout(() => {
      graceTimer = null;
      sendSignal('SIGKILL');
    }, killGraceMs);
    // deliberately not unref'd: settlement may wait on the escalation
  };

  const timeoutTimer = setTimeout(() => killTree('timeout'), timeoutMs);
  timeoutTimer.unref?.();

  const abortable = Boolean(signal) && typeof signal.addEventListener === 'function';
  const onAbort = () => killTree('cancelled');
  if (abortable) {
    if (signal.aborted) killTree('cancelled');
    else signal.addEventListener('abort', onAbort, { once: true });
  }

  return new Promise((resolve, reject) => {
    let settled = false;
    const finish = (fn) => {
      if (settled) return;
      settled = true;
      clearTimeout(timeoutTimer);
      if (graceTimer) clearTimeout(graceTimer);
      if (abortable) signal.removeEventListener('abort', onAbort);
      fn();
    };
    // The direct child is gone, but the group may still hold a grandchild that
    // ignored SIGTERM. In that case the grace timer must NOT be cleared: let the
    // scheduled SIGKILL reach the group before settling.
    const settleAfterKill = (info) => {
      if (!groupAlive()) {
        finish(() => resolve(info));
        return;
      }
      const remaining = Math.max(0, killGraceMs - (Date.now() - killedAt));
      if (graceTimer) clearTimeout(graceTimer);
      graceTimer = setTimeout(() => {
        graceTimer = null;
        sendSignal('SIGKILL');
        finish(() => resolve(info));
      }, remaining);
    };
    child.once('error', (error) => finish(() => reject(toSpawnError(error))));
    child.once('close', (code, sig) => {
      const info = {
        code,
        signal: sig,
        killedFor,
        stdout: stdout.text(),
        stderr: stderr.text(),
      };
      if (killedFor) settleAfterKill(info);
      else finish(() => resolve(info));
    });
  });
}

async function assertDestinationAbsent(destination, detail) {
  try {
    await lstat(destination);
  } catch (error) {
    if (error?.code === 'ENOENT') return;
    throw new OfficeEngineError('output-invalid', 'cannot inspect the output destination', { detail });
  }
  throw new OfficeEngineError('output-invalid', `destination already exists: ${path.basename(destination)}`, { detail });
}

// Ordered file checks: missing -> empty -> symlink -> too large. The caller then
// checks the destination and runs the optional validator, in that order.
// A zero exit code alone never counts as success.
async function checkOutputFile({ file, maxBytes }) {
  let info;
  try {
    info = await lstat(file);
  } catch {
    throw new OfficeEngineError('empty-output', 'engine produced no output file', { detail: 'missing' });
  }
  let buffer;
  try {
    buffer = await readFile(file);
  } catch {
    throw new OfficeEngineError('output-invalid', 'engine output is not a readable file', { detail: 'not-a-file' });
  }
  const text = buffer.toString('utf8');
  if (text.trim() === '') {
    throw new OfficeEngineError('empty-output', 'engine produced an empty output file', { detail: 'empty' });
  }
  if (info.isSymbolicLink()) {
    throw new OfficeEngineError('output-invalid', 'engine output is a symlink', { detail: 'symlink' });
  }
  if (!info.isFile()) {
    throw new OfficeEngineError('output-invalid', 'engine output is not a regular file', { detail: 'not-a-file' });
  }
  if (buffer.length > maxBytes) {
    throw new OfficeEngineError('output-too-large', `engine output exceeds ${maxBytes} bytes`, { detail: 'max-output-bytes' });
  }
  return buffer;
}

async function runValidator(validateOutput, text) {
  if (typeof validateOutput !== 'function') return;
  let verdict;
  try {
    verdict = await validateOutput(text);
  } catch (error) {
    if (error instanceof OfficeEngineError) throw error;
    throw new OfficeEngineError('output-invalid', 'output validator rejected the result', { detail: error?.message ?? String(error) });
  }
  if (verdict && verdict.ok === false) {
    throw new OfficeEngineError('output-invalid', 'output validator rejected the result', { detail: verdict.reason ?? 'rejected' });
  }
}

function isSingleSegment(name) {
  return typeof name === 'string'
    && name !== ''
    && name !== '.'
    && name !== '..'
    && !name.includes('/')
    && !name.includes('\\')
    && path.basename(name) === name;
}

// Assets come only from the engine's media dir; every one must be a regular,
// single-segment, path-confined file. Nothing is moved when any check fails.
async function collectAssets(mediaDir, outDir) {
  let entries;
  try {
    entries = await readdir(mediaDir);
  } catch (error) {
    if (error?.code === 'ENOENT') return { records: [], destination: null };
    throw new OfficeEngineError('output-invalid', 'cannot read the engine media directory', { detail: 'media' });
  }
  if (entries.length === 0) return { records: [], destination: null };

  const destination = path.join(outDir, 'media');
  await assertDestinationAbsent(destination, 'asset-destination');

  const resolvedMediaDir = path.resolve(mediaDir);
  const seen = new Set();
  const records = [];
  for (const name of entries) {
    if (!isSingleSegment(name) || seen.has(name)) {
      throw new OfficeEngineError('output-invalid', 'engine asset name is not a unique single path segment', { detail: 'asset-destination' });
    }
    seen.add(name);
    const source = path.join(mediaDir, name);
    if (path.dirname(path.resolve(source)) !== resolvedMediaDir) {
      throw new OfficeEngineError('output-invalid', 'engine asset escapes the media directory', { detail: 'asset-destination' });
    }
    let info;
    try {
      info = await lstat(source);
    } catch {
      throw new OfficeEngineError('output-invalid', 'engine asset disappeared', { detail: 'asset-destination' });
    }
    if (info.isSymbolicLink() || !info.isFile()) {
      throw new OfficeEngineError('output-invalid', 'engine asset is not a regular file', { detail: 'asset-destination' });
    }
    let bytes;
    try {
      bytes = await readFile(source);
    } catch {
      throw new OfficeEngineError('output-invalid', 'engine asset could not be read', { detail: 'asset-read' });
    }
    records.push({ name, bytes: bytes.length, sha256: sha256(bytes), source });
  }
  records.sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0));
  return { records, destination };
}

async function convertInTempDir({
  tmpDir, outDir, inputPath, format, target, command, engineVersion, config, env, signal, validateOutput,
}) {
  const argv = buildArgv({ format, target });
  try {
    await copyFile(inputPath, path.join(tmpDir, `input.${format}`));
  } catch (error) {
    const detail = error?.code === 'EACCES' || error?.code === 'EPERM' ? 'unreadable' : 'copy-failed';
    throw new OfficeEngineError('input-invalid', 'input file could not be copied into the conversion sandbox', { detail });
  }

  const run = await runEngine({ command, argv, cwd: tmpDir, env, signal, config });

  if (run.killedFor === 'timeout') {
    throw new OfficeEngineError('timeout', `engine did not finish within ${config['timeout-ms']}ms`, {
      signal: run.signal,
      stderrTail: stderrTail(run.stderr),
    });
  }
  if (run.killedFor === 'cancelled') {
    throw new OfficeEngineError('cancelled', 'conversion was cancelled', {
      signal: run.signal,
      stderrTail: stderrTail(run.stderr),
    });
  }
  if (run.signal) {
    throw new OfficeEngineError('engine-failed', 'engine was terminated by a signal', {
      signal: run.signal,
      stderrTail: stderrTail(run.stderr),
    });
  }
  if (run.code !== 0) {
    throw new OfficeEngineError('engine-failed', `engine exited with code ${run.code}`, {
      exitCode: run.code,
      stderrTail: stderrTail(run.stderr),
    });
  }

  const outputFile = path.join(tmpDir, `out.${target}`);
  const destination = path.join(outDir, `out.${target}`);
  const output = await checkOutputFile({ file: outputFile, maxBytes: config['max-output-bytes'] });
  await assertDestinationAbsent(destination, 'output-destination');
  await runValidator(validateOutput, output.toString('utf8'));

  const assets = await collectAssets(path.join(tmpDir, 'media'), outDir);
  if (assets.records.length) {
    try {
      await mkdir(assets.destination);
    } catch {
      throw new OfficeEngineError('output-invalid', 'asset destination already exists', { detail: 'asset-destination' });
    }
    for (const record of assets.records) {
      try {
        await rename(record.source, path.join(assets.destination, record.name));
      } catch {
        throw new OfficeEngineError('output-invalid', 'engine asset could not be moved', { detail: 'asset-move' });
      }
    }
  }
  try {
    await rename(outputFile, destination);
  } catch {
    throw new OfficeEngineError('output-invalid', 'engine output could not be moved', { detail: 'output-move' });
  }

  const outputSha256 = sha256(output);
  return {
    outputPath: destination,
    assetsDir: assets.records.length ? assets.destination : null,
    outputBytes: output.length,
    outputSha256,
    assets: assets.records.map(({ name, bytes, sha256: hash }) => ({ name, bytes, sha256: hash })),
    provenance: {
      engine: path.basename(command),
      engineVersion,
      format,
      target,
      argvTemplate: argv.slice(),
      outputBytes: output.length,
      outputSha256,
    },
  };
}

export function createOfficeEngine({ config = {}, log = () => {}, env = process.env } = {}) {
  const engineConfig = officeEngineConfig(config);
  const mergedEnv = { ...process.env, ...(env || {}) };
  const minVersion = engineConfig['min-version'];
  const versionCache = new Map();

  const engineVersionFor = (command) => {
    if (!versionCache.has(command)) {
      versionCache.set(command, probeEngineVersion(command, mergedEnv, minVersion));
    }
    return versionCache.get(command);
  };

  async function convert({ inputPath, format, target, outDir, signal, validateOutput } = {}) {
    assertPair(format, target);
    if (signal?.aborted) throw new OfficeEngineError('cancelled', 'conversion was cancelled');
    if (typeof outDir !== 'string' || outDir === '') {
      throw new OfficeEngineError('output-invalid', 'outDir is required', { detail: 'out-dir' });
    }
    // outputPath and assetsDir are part of the contract as absolute paths.
    outDir = path.resolve(outDir);

    await validateInput(inputPath, format, engineConfig);

    // Guard order: validateInput -> bounded read -> inspectArchive -> resolve/
    // probe -> spawn. A hostile input is refused before the engine is even
    // resolved, so the version probe and the conversion never run for it.
    let inputBytes;
    try {
      inputBytes = await readFileBounded(inputPath, engineConfig['max-input-bytes']);
    } catch (error) {
      if (error instanceof SecurityError) throw mapSecurityError(error);
      const detail = error?.code === 'EACCES' || error?.code === 'EPERM' ? 'unreadable' : 'read-failed';
      throw new OfficeEngineError('input-invalid', 'input file could not be read', { detail });
    }
    let inspection;
    try {
      inspection = inspectArchiveCached(inputBytes);
      assertNoEntityParts(inspection);
    } catch (error) {
      throw mapSecurityError(error);
    }
    const macros = macroRecord(inspection.macros);
    if (macros !== false) {
      // A macro-enabled file is a warning, never a refusal: the parts stay in
      // the archive as inert data and are never extracted to media/.
      log(`office-engine: warning: macros: ${macros} (macro parts are never extracted)`);
    }

    const command = await resolveCommand(String(engineConfig.command), mergedEnv);
    const engineVersion = await engineVersionFor(command);
    log(`office-engine: ${path.basename(command)} ${engineVersion} ${format}->${target}`);

    try {
      await mkdir(outDir, { recursive: true });
    } catch {
      throw new OfficeEngineError('output-invalid', 'cannot create the output directory', { detail: 'out-dir' });
    }

    let tmpDir;
    try {
      tmpDir = await mkdtemp(path.join(outDir, '.office-engine-'));
    } catch {
      throw new OfficeEngineError('output-invalid', 'cannot create the per-call temp directory', { detail: 'out-dir' });
    }

    let completed = false;
    try {
      const result = await convertInTempDir({
        tmpDir,
        outDir,
        inputPath,
        format,
        target,
        command,
        engineVersion,
        config: engineConfig,
        env: mergedEnv,
        signal,
        validateOutput,
      });
      completed = true;
      return result;
    } finally {
      try {
        await rm(tmpDir, { recursive: true, force: true });
      } catch {
        // A cleanup failure must not mask the conversion's own error.
        if (completed) {
          throw new OfficeEngineError('output-invalid', 'per-call temp directory could not be removed', { detail: 'cleanup' });
        }
        log('office-engine: per-call temp directory cleanup failed');
      }
    }
  }

  return { convert };
}
