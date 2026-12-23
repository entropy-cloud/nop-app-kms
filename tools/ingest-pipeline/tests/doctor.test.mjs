// tests/doctor.test.mjs — the dependency probe: pinned record shape, per
// dependency parsers, the >= range check, required/optional aggregation and the
// probe-owned timeout. Every source is injected; nothing is spawned.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  DEPENDENCY_STATUSES,
  DEFAULT_PROBE_TIMEOUT_MS,
  JS_DEPENDENCIES,
  normalizeJarVersion,
  parseJavaVersion,
  parseMineruVersion,
  parseNodeVersion,
  probeDependencies,
  satisfiesRange,
} from '../src/core/doctor.mjs';

const JAVA_STDERR = [
  'openjdk version "26.0.1" 2026-04-21',
  'OpenJDK Runtime Environment Zulu26.30+11-CRaC-CA (build 26.0.1+8)',
  'OpenJDK 64-Bit Server VM Zulu26.30+11-CRaC-CA (build 26.0.1+8, mixed mode, sharing)',
  '',
].join('\n');

const MINERU_STDOUT = 'MinerU version: 4.3.0\nPython version: 3.14.3\n';

const JAR_SHA = 'a'.repeat(64);

function pins(overrides = {}) {
  return {
    node: '>=25',
    java: '>=22',
    nopCli: { version: '2.0', jarSha256: JAR_SHA },
    launcherSha256: 'b'.repeat(64),
    ingestLockSha256: 'c'.repeat(64),
    ...overrides,
  };
}

function env(overrides = {}) {
  return {
    DOC_PIPELINE_FORMATS: 'pdf',
    JAVA_HOME: '/opt/jdk',
    MINERU_CLI: '/opt/mineru/bin/mineru',
    NOP_CLI: '/opt/nop/bin/nop-cli',
    NOP_CLI_JAR: '/opt/nop/nop-cli.jar',
    ...overrides,
  };
}

// The fake runner answers by command family; a handler may be a result or a
// function returning one (the timeout test returns a promise that never settles).
function fakeRun(handlers = {}) {
  const calls = [];
  const value = (handler, fallback) => {
    const chosen = handler ?? fallback;
    return typeof chosen === 'function' ? chosen() : chosen;
  };
  const run = async (command, args, options) => {
    calls.push({ command, args, options });
    if (command === process.execPath) {
      return value(handlers.node, { code: 0, stdout: 'v25.3.0', stderr: '' });
    }
    if (command.includes('java')) {
      return value(handlers.java, { code: 0, stdout: '', stderr: JAVA_STDERR });
    }
    if (command.includes('nop-cli')) {
      return value(handlers['nop-cli'], { code: 0, stdout: 'nop-cli 2.0', stderr: '' });
    }
    if (command.includes('mineru')) {
      return value(handlers.mineru, { code: 0, stdout: MINERU_STDOUT, stderr: '' });
    }
    return value(handlers.default, { code: 0, stdout: '', stderr: '' });
  };
  return { run, calls };
}

function probe(options = {}) {
  const { run, calls } = fakeRun(options.handlers);
  const kills = [];
  const promise = probeDependencies({
    run,
    env: env(options.env),
    pins: options.pins ?? pins(),
    readFile: async () => Buffer.from('jar bytes'),
    sha256: options.sha256 ?? (() => JAR_SHA),
    resolveModule: options.resolveModule ?? (() => '/fake/module.js'),
    timeoutMs: options.timeoutMs ?? DEFAULT_PROBE_TIMEOUT_MS,
    kill: (child) => {
      kills.push(child);
      options.onKill?.(child);
    },
  });
  return { promise, calls, kills };
}

const byName = (record, name) => record.dependencies.find((entry) => entry.name === name);

// --- parsers and pin helpers ------------------------------------------------

test('normalizeJarVersion keeps major.minor only, scoped to the jar', () => {
  assert.equal(normalizeJarVersion('2.0.0-BETA.1'), '2.0');
  assert.equal(normalizeJarVersion('2.0'), '2.0');
  assert.equal(normalizeJarVersion('10.20.30-SNAPSHOT'), '10.20');
  assert.equal(normalizeJarVersion('v3'), '3.0');
  assert.equal(normalizeJarVersion('not-a-version'), null);
  assert.equal(normalizeJarVersion(null), null);
});

test('satisfiesRange handles >= comparators and fails closed on garbage', () => {
  assert.equal(satisfiesRange('25.3.0', '>=25'), true);
  assert.equal(satisfiesRange('24.9.0', '>=25'), false);
  assert.equal(satisfiesRange('26.0.1', '>=22'), true);
  assert.equal(satisfiesRange('21.0.1', '>=22'), false);
  assert.equal(satisfiesRange('22.0.0', '>=22 <23'), true);
  assert.equal(satisfiesRange('23.0.0', '>=22 <23'), false);
  assert.equal(satisfiesRange('2.0', '2.0'), true);
  assert.equal(satisfiesRange('2.1', '2.0'), false);
  assert.equal(satisfiesRange('25.0.0', '^25'), false, 'an unsupported comparator fails closed');
  assert.equal(satisfiesRange(null, '>=25'), false);
});

test('each dependency reads both streams with its own parser', () => {
  assert.equal(parseNodeVersion('v25.3.0\n'), '25.3.0');
  assert.equal(parseNodeVersion('node: no version here'), null);

  // stderr-only output: the first `version "..."` token, never the build number.
  assert.equal(parseJavaVersion(JAVA_STDERR), '26.0.1');

  // The Python version on the next line must never win.
  assert.equal(parseMineruVersion(MINERU_STDOUT), '4.3.0');
  assert.notEqual(parseMineruVersion(MINERU_STDOUT), '3.14.3');
  assert.equal(parseMineruVersion('Python version: 3.14.3\n'), null);
});

// --- record ---------------------------------------------------------------

test('an all-ok probe returns exactly the pinned record shape', async () => {
  const { promise } = probe();
  const record = await promise;
  assert.deepEqual(Object.keys(record), ['pinsNopCliVersion', 'status', 'dependencies']);
  assert.equal(record.pinsNopCliVersion, '2.0');
  assert.equal(record.status, 'ok');

  const names = record.dependencies.map((entry) => entry.name);
  assert.deepEqual(names.slice(0, 4), ['node', 'java', 'nop-cli', 'mineru']);
  assert.deepEqual(names.slice(4), [...JS_DEPENDENCIES]);

  for (const entry of record.dependencies) {
    assert.deepEqual(Object.keys(entry), ['name', 'required', 'status', 'version']);
    assert.equal(entry.required, true);
    assert.equal(entry.status, 'ok');
    assert.ok(DEPENDENCY_STATUSES.includes(entry.status));
  }
  assert.equal(byName(record, 'node').version, '25.3.0');
  assert.equal(byName(record, 'java').version, '26.0.1');
  assert.equal(byName(record, 'nop-cli').version, '2.0');
  assert.equal(byName(record, 'mineru').version, '4.3.0');
  for (const name of JS_DEPENDENCIES) assert.equal(byName(record, name).version, null);
});

test('a missing Java is parsed from stderr and refuses the aggregate', async () => {
  const { promise } = probe({
    handlers: { java: { code: 0, stdout: '', stderr: JAVA_STDERR } },
  });
  const record = await promise;
  assert.equal(byName(record, 'java').status, 'ok');
  assert.equal(byName(record, 'java').version, '26.0.1');
  assert.equal(record.status, 'ok');

  const missing = probe({
    handlers: { java: { code: 127, stdout: '', stderr: 'java: command not found' } },
  });
  const missingRecord = await missing.promise;
  assert.equal(byName(missingRecord, 'java').status, 'missing');
  assert.equal(byName(missingRecord, 'java').version, null);
  assert.equal(missingRecord.status, 'missing');
});

test('a nop-cli jar checksum mismatch outranks its version', async () => {
  const { promise } = probe({ sha256: () => 'd'.repeat(64) });
  const record = await promise;
  const nopCli = byName(record, 'nop-cli');
  assert.equal(nopCli.status, 'checksum-mismatch');
  assert.equal(nopCli.version, '2.0');
  assert.equal(record.status, 'checksum-mismatch');
});

test('a nop-cli version that differs from the pin is version-mismatch', async () => {
  const { promise } = probe({
    handlers: { 'nop-cli': { code: 0, stdout: 'nop-cli 3.1', stderr: '' } },
  });
  const record = await promise;
  assert.equal(byName(record, 'nop-cli').status, 'version-mismatch');
  assert.equal(record.status, 'version-mismatch');
});

test('a wrong Node version is version-mismatch', async () => {
  const { promise } = probe({
    handlers: { node: { code: 0, stdout: 'v24.0.0', stderr: '' } },
  });
  const record = await promise;
  assert.equal(byName(record, 'node').status, 'version-mismatch');
  assert.equal(byName(record, 'node').version, '24.0.0');
  assert.equal(record.status, 'version-mismatch');
});

test('a missing JS package is a required failure', async () => {
  const { promise } = probe({
    resolveModule: (name) => {
      if (name === 'js-yaml') throw new Error('not installed');
      return '/fake/module.js';
    },
  });
  const record = await promise;
  assert.equal(byName(record, 'js-yaml').status, 'missing');
  assert.equal(byName(record, 'js-yaml').required, true);
  assert.equal(record.status, 'missing');
});

// --- MinerU policy input ---------------------------------------------------

test('MinerU is required when DOC_PIPELINE_FORMATS includes pdf, optional otherwise', async () => {
  const gone = { code: 127, stdout: '', stderr: 'mineru: command not found' };

  const withPdf = probe({ handlers: { mineru: gone }, env: { DOC_PIPELINE_FORMATS: 'pdf,docx' } });
  const pdfRecord = await withPdf.promise;
  assert.equal(byName(pdfRecord, 'mineru').required, true);
  assert.equal(byName(pdfRecord, 'mineru').status, 'missing');
  assert.equal(pdfRecord.status, 'missing');

  const withoutPdf = probe({ handlers: { mineru: gone }, env: { DOC_PIPELINE_FORMATS: 'docx,md' } });
  const officeRecord = await withoutPdf.promise;
  assert.equal(byName(officeRecord, 'mineru').required, false);
  assert.equal(byName(officeRecord, 'mineru').status, 'missing');
  assert.equal(officeRecord.status, 'ok', 'an optional missing dependency never degrades the aggregate');
});

// --- timeout --------------------------------------------------------------

test('a hanging command times out: missing, timedOut, kill called, probe settles', async () => {
  const { promise, kills } = probe({
    handlers: { java: () => new Promise(() => {}) },
    timeoutMs: 25,
  });
  const record = await promise;
  const java = byName(record, 'java');
  assert.deepEqual(Object.keys(java), ['name', 'required', 'status', 'version', 'timedOut']);
  assert.equal(java.status, 'missing');
  assert.equal(java.version, null);
  assert.equal(java.timedOut, true);
  assert.equal(kills.length, 1, 'the injected kill was called exactly once');
});

test('the probe owns the deadline and passes timeoutMs down to the runner', async () => {
  const { promise, calls } = probe({ timeoutMs: 1234 });
  await promise;
  assert.ok(calls.length > 0);
  for (const call of calls) {
    assert.equal(call.options.timeoutMs, 1234);
    assert.equal(typeof call.options.kill, 'function');
  }
});

test('pins are mandatory', async () => {
  await assert.rejects(() => probeDependencies({ pins: undefined }), TypeError);
});
