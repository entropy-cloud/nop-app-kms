// src/core/doctor.mjs — the dependency probe shared by `cli.mjs --doctor` and
// the pdf-pipeline service (which spawns the CLI and projects its JSON record).
//
// Every source is injectable (run, env, pins, readFile, sha256, resolveModule,
// timeoutMs, kill) so a test never edits the real pins, spawns the real
// toolchain or touches the filesystem. The record is path-free and secret-free:
// it carries dependency names, required flags, the closed status vocabulary and
// parsed versions only.

import { spawn } from 'node:child_process';
import { createHash } from 'node:crypto';
import { readFile as readFileImpl } from 'node:fs/promises';
import { createRequire } from 'node:module';
import path from 'node:path';

import { PACKAGE_ROOT } from '../config.mjs';
import { compareVersions, parseVersion } from './office-engine.mjs';

const require = createRequire(import.meta.url);

/** The one status vocabulary of a dependency entry, best to worst. */
export const DEPENDENCY_STATUSES = Object.freeze([
  'ok',
  'missing',
  'version-mismatch',
  'checksum-mismatch',
]);

// Aggregate severity: the worst required dependency wins, in the documented
// order. An optional dependency (MinerU when no PDF is accepted) is reported but
// never degrades the aggregate.
const STATUS_SEVERITY = Object.freeze({
  ok: 0,
  missing: 1,
  'version-mismatch': 2,
  'checksum-mismatch': 3,
});

/** Every runtime JS dependency of this package: one probe entry each. */
export const JS_DEPENDENCIES = Object.freeze([
  '@langchain/langgraph',
  'js-yaml',
  'mermaid',
  'officeparser',
  'pdfjs-dist',
  'ppt-to-text',
  'word-extractor',
  'xlsx',
]);

export const DEFAULT_PROBE_TIMEOUT_MS = 10000;

const MAX_CAPTURE_BYTES = 65536;

/**
 * The jar manifest version normalized to `major.minor`
 * (`2.0.0-BETA.1 -> 2.0`, `2.0 -> 2.0`). Scope: the jar manifest only; Java's
 * parsed runtime version is never normalized this way.
 */
export function normalizeJarVersion(version) {
  const match = /^\s*v?(\d+)(?:\.(\d+))?/.exec(String(version ?? ''));
  if (!match) return null;
  return `${match[1]}.${match[2] ?? '0'}`;
}

const COMPARATOR_RE = /^(>=|<=|>|<|=)?\s*v?(\d+(?:\.\d+)*)$/;

/**
 * Minimal `>=`-style range check (space-separated comparators are ANDed). An
 * unsupported comparator fails closed instead of passing silently.
 */
export function satisfiesRange(version, range) {
  if (version === null || version === undefined) return false;
  const text = String(range ?? '').trim();
  if (text === '' || text === '*') return true;
  for (const token of text.split(/\s+/)) {
    const match = COMPARATOR_RE.exec(token);
    if (!match) return false;
    const order = compareVersions(String(version), match[2]);
    switch (match[1] ?? '=') {
      case '>=':
        if (order < 0) return false;
        break;
      case '>':
        if (order <= 0) return false;
        break;
      case '<=':
        if (order > 0) return false;
        break;
      case '<':
        if (order >= 0) return false;
        break;
      default:
        if (order !== 0) return false;
    }
  }
  return true;
}

/** Node's `v25.3.0` (the version token, without the leading v). */
export function parseNodeVersion(text) {
  const match = /v?(\d+(?:\.\d+)*)/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** Java's `openjdk version "26.0.1"` (first token after `version`, no build number). */
export function parseJavaVersion(text) {
  const match = /version "?(\d+(?:\.\d+)*)/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** MinerU's `MinerU version: 4.3.0` (never the Python version on the next line). */
export function parseMineruVersion(text) {
  const match = /MinerU version:\s*(\d+(?:\.\d+)*)/.exec(String(text ?? ''));
  return match ? match[1] : null;
}

/** The pins file lives with the deployment assets of the service. */
export function defaultPinsPath() {
  return path.resolve(PACKAGE_ROOT, '..', 'pdf-pipeline', 'deploy', 'pins.json');
}

function captureLimit(text, chunk) {
  if (text.length >= MAX_CAPTURE_BYTES) return text;
  return text + chunk;
}

/**
 * The default runner: spawn one command, capture bounded stdout/stderr and
 * SIGKILL it through `kill` when `timeoutMs` expires. No shell is involved.
 */
export function createDefaultRun({ spawnImpl = spawn } = {}) {
  return function run(command, args, { env, timeoutMs, kill } = {}) {
    return new Promise((resolve) => {
      let child;
      try {
        child = spawnImpl(command, args, {
          env,
          stdio: ['ignore', 'pipe', 'pipe'],
          shell: false,
          windowsHide: true,
        });
      } catch (error) {
        resolve({ code: null, stdout: '', stderr: String(error?.message ?? error), error: error?.code ?? 'spawn-failed' });
        return;
      }
      let stdout = '';
      let stderr = '';
      let settled = false;
      const timer = setTimeout(() => {
        try {
          kill(child);
        } catch {
          // A kill that throws must not keep the probe pending.
        }
      }, timeoutMs);
      const finish = (result) => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        resolve(result);
      };
      child.stdout?.on('data', (chunk) => {
        stdout = captureLimit(stdout, String(chunk));
      });
      child.stderr?.on('data', (chunk) => {
        stderr = captureLimit(stderr, String(chunk));
      });
      child.once('error', (error) => {
        finish({ code: null, stdout, stderr, error: error?.code ?? 'spawn-failed' });
      });
      child.once('close', (code, signal) => {
        finish({ code, signal: signal ?? null, stdout, stderr });
      });
    });
  };
}

export const defaultRun = createDefaultRun();

/** Default kill: SIGKILL the spawned child. */
export function defaultKill(child) {
  if (child && typeof child.kill === 'function') child.kill('SIGKILL');
}

/**
 * Race one run against the probe-owned deadline. The deadline always settles
 * (marking the result timed out) even when the injected runner never resolves;
 * on expiry it calls `kill` so a real runner's child is terminated.
 */
async function runBounded(run, command, args, { env, timeoutMs, kill }) {
  let timer = null;
  const deadline = new Promise((resolve) => {
    timer = setTimeout(() => {
      try {
        kill();
      } catch {
        // The injected kill must never throw the probe.
      }
      resolve({ code: null, stdout: '', stderr: '', timedOut: true });
    }, timeoutMs);
  });
  let result;
  try {
    result = await Promise.race([
      Promise.resolve(run(command, args, { env, timeoutMs, kill })),
      deadline,
    ]);
  } catch (error) {
    result = { code: null, stdout: '', stderr: '', error: error?.code ?? 'run-failed' };
  } finally {
    if (timer !== null) clearTimeout(timer);
  }
  return result ?? {};
}

function dependencyEntry({ name, required, status = 'ok', version = null, timedOut = false }) {
  const entry = { name, required: Boolean(required), status, version };
  if (timedOut) entry.timedOut = true;
  return entry;
}

async function probeVersionCommand({
  name,
  required,
  command,
  args,
  env,
  run,
  timeoutMs,
  kill,
  parse,
  expectedRange = null,
  expectedExact = null,
}) {
  const result = await runBounded(run, command, args, { env, timeoutMs, kill });
  const text = `${result.stdout ?? ''}\n${result.stderr ?? ''}`;
  const version = parse(text);
  if (result.timedOut) {
    return dependencyEntry({ name, required, status: 'missing', version: null, timedOut: true });
  }
  if (!version) return dependencyEntry({ name, required, status: 'missing' });
  if (expectedRange !== null && !satisfiesRange(version, expectedRange)) {
    return dependencyEntry({ name, required, status: 'version-mismatch', version });
  }
  if (expectedExact !== null && version !== expectedExact) {
    return dependencyEntry({ name, required, status: 'version-mismatch', version });
  }
  return dependencyEntry({ name, required, status: 'ok', version });
}

// The launcher is an absolute path by contract; the jar hash is computed from
// $NOP_CLI_JAR and the version comes from `nop-cli --version` (the installer
// owns the jar manifest check). Checksum outranks version, missing outranks both.
async function probeNopCli({ env, pins, run, readFile, sha256, timeoutMs, kill }) {
  const name = 'nop-cli';
  const required = true;
  const launcher = env.NOP_CLI;
  if (typeof launcher !== 'string' || !path.isAbsolute(launcher)) {
    return dependencyEntry({ name, required, status: 'missing' });
  }
  const jarPath = typeof env.NOP_CLI_JAR === 'string' ? env.NOP_CLI_JAR : '';
  let jarHash = null;
  if (jarPath !== '') {
    try {
      jarHash = sha256(await readFile(jarPath));
    } catch {
      jarHash = null;
    }
  }
  const result = await runBounded(run, launcher, ['--version'], { env, timeoutMs, kill });
  const version = parseVersion(`${result.stdout ?? ''}\n${result.stderr ?? ''}`);
  if (result.timedOut) {
    return dependencyEntry({ name, required, status: 'missing', version: null, timedOut: true });
  }
  if (!version) return dependencyEntry({ name, required, status: 'missing' });
  if (jarHash === null) return dependencyEntry({ name, required, status: 'missing', version });
  if (jarHash !== pins.nopCli?.jarSha256) {
    return dependencyEntry({ name, required, status: 'checksum-mismatch', version });
  }
  if (version !== pins.nopCli?.version) {
    return dependencyEntry({ name, required, status: 'version-mismatch', version });
  }
  return dependencyEntry({ name, required, status: 'ok', version });
}

function probeJsDependency({ resolveModule, name }) {
  let resolved = null;
  try {
    resolved = resolveModule(name);
  } catch {
    resolved = null;
  }
  return dependencyEntry({ name, required: true, status: resolved ? 'ok' : 'missing' });
}

/** `${MINERU_CLI:-vendor/mineru-venv/bin/mineru}` resolved from the package root. */
export function mineruCommand(env = process.env) {
  const configured =
    typeof env.MINERU_CLI === 'string' && env.MINERU_CLI !== ''
      ? env.MINERU_CLI
      : path.join('vendor', 'mineru-venv', 'bin', 'mineru');
  return path.isAbsolute(configured) ? configured : path.resolve(PACKAGE_ROOT, configured);
}

/** The accepted-format policy input (`pdf` by default), never a second registry. */
export function pipelineFormats(env = process.env) {
  return String(env.DOC_PIPELINE_FORMATS ?? 'pdf')
    .split(',')
    .map((value) => value.trim())
    .filter(Boolean);
}

/**
 * Probe every runtime dependency and return the pinned record:
 * `{pinsNopCliVersion, status, dependencies: [{name, required, status, version, timedOut?}]}`.
 */
export async function probeDependencies({
  run = defaultRun,
  env = process.env,
  pins,
  readFile = readFileImpl,
  sha256 = (bytes) => createHash('sha256').update(bytes).digest('hex'),
  resolveModule = (name) => require.resolve(name),
  timeoutMs = DEFAULT_PROBE_TIMEOUT_MS,
  kill = defaultKill,
} = {}) {
  if (!pins || typeof pins !== 'object' || !pins.nopCli) {
    throw new TypeError('pins with nopCli.version and nopCli.jarSha256 are required');
  }
  const formats = pipelineFormats(env);
  const javaCommand =
    typeof env.JAVA_HOME === 'string' && env.JAVA_HOME !== ''
      ? path.join(env.JAVA_HOME, 'bin', 'java')
      : 'java';

  const tasks = [
    probeVersionCommand({
      name: 'node',
      required: true,
      command: process.execPath,
      args: ['--version'],
      env,
      run,
      timeoutMs,
      kill,
      parse: parseNodeVersion,
      expectedRange: pins.node,
    }),
    probeVersionCommand({
      name: 'java',
      required: true,
      command: javaCommand,
      args: ['-version'],
      env,
      run,
      timeoutMs,
      kill,
      parse: parseJavaVersion,
      expectedRange: pins.java,
    }),
    probeNopCli({ env, pins, run, readFile, sha256, timeoutMs, kill }),
    probeVersionCommand({
      name: 'mineru',
      required: formats.includes('pdf'),
      command: mineruCommand(env),
      args: ['--version'],
      env,
      run,
      timeoutMs,
      kill,
      parse: parseMineruVersion,
    }),
    ...JS_DEPENDENCIES.map((name) =>
      Promise.resolve(probeJsDependency({ resolveModule, name })),
    ),
  ];

  const dependencies = await Promise.all(tasks);
  let status = 'ok';
  for (const entry of dependencies) {
    if (!entry.required) continue;
    if (STATUS_SEVERITY[entry.status] > STATUS_SEVERITY[status]) status = entry.status;
  }
  return { pinsNopCliVersion: pins.nopCli.version, status, dependencies };
}
