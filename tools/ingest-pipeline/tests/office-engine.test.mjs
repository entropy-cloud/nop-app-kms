// tests/office-engine.test.mjs — Office engine adapter contract against a fake engine.
//
// Every case drives tools/ingest-pipeline/tests/fixtures/fake-nop-cli.sh; nothing
// here invokes nop-cli, Java or the network.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { chmod, copyFile, mkdir, mkdtemp, readFile, readdir, realpath, rm, symlink, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  buildArgv,
  createOfficeEngine,
  OfficeEngineError,
  OFFICE_ERROR_CODES,
  OFFICE_SUPPORTED_PAIRS,
} from '../src/core/office-engine.mjs';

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

async function makeWorkdir(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'office-engine-test-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function writeInput(dir, name = 'input.docx', content = 'input bytes') {
  const file = path.join(dir, name);
  await writeFile(file, content);
  return file;
}

function makeEngine({ config = {}, env = {} } = {}) {
  return createOfficeEngine({
    config: { ...ENGINE_CONFIG, ...config },
    env: { FAKE_MODE: 'ok-docx', ...env },
  });
}

async function assertNoTempDirs(outDir) {
  let entries = [];
  try {
    entries = await readdir(outDir);
  } catch (error) {
    // ENOENT: never created. ENOTDIR: outDir is a file, so nothing can live inside it.
    if (error.code !== 'ENOENT' && error.code !== 'ENOTDIR') throw error;
  }
  assert.deepEqual(entries.filter((name) => name.startsWith('.office-engine-')), [], 'per-call temp dir must not survive');
}

// One error assertion for the whole vocabulary: right class, right code, no temp
// path in the message, plus a case-specific check.
function officeError(code, check = () => {}) {
  return (error) => {
    assert.ok(error instanceof OfficeEngineError, `expected OfficeEngineError, got ${error?.name}: ${error?.message}`);
    assert.equal(error.code, code);
    assert.ok(OFFICE_ERROR_CODES.includes(error.code), `code ${error.code} is outside the vocabulary`);
    assert.ok(!error.message.includes('.office-engine-'), `message leaks the temp path: ${error.message}`);
    check(error);
    return true;
  };
}

function observe(promise) {
  return promise.then((value) => ({ value }), (error) => ({ error }));
}

async function waitForPid(file, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      const text = (await readFile(file, 'utf8')).trim();
      if (text) return Number(text);
    } catch { /* not written yet */ }
    await new Promise((resolve) => setTimeout(resolve, 25));
  }
  throw new Error(`grandchild pid file was not written: ${file}`);
}

async function waitForGone(pid, timeoutMs = 5000) {
  const deadline = Date.now() + timeoutMs;
  while (Date.now() < deadline) {
    try {
      process.kill(pid, 0);
    } catch (error) {
      if (error.code === 'ESRCH') return;
      throw error;
    }
    await new Promise((resolve) => setTimeout(resolve, 50));
  }
  throw new Error(`grandchild ${pid} survived the engine kill`);
}

// --- success paths -------------------------------------------------------

test('docx: real output, sorted asset hashes and deterministic provenance', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'input.docx');
  const engine = makeEngine();
  const first = await engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir: path.join(dir, 'out1') });
  const second = await engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir: path.join(dir, 'out2') });

  assert.equal(first.outputPath, path.join(dir, 'out1', 'out.md'));
  const text = await readFile(first.outputPath, 'utf8');
  assert.match(text, /docx body/);
  assert.equal(first.outputBytes, Buffer.byteLength(text));
  assert.equal(first.outputSha256, sha256(text));

  assert.equal(first.assetsDir, path.join(dir, 'out1', 'media'));
  assert.deepEqual(first.assets, [
    { name: 'a.txt', bytes: Buffer.byteLength('first asset\n'), sha256: sha256('first asset\n') },
    { name: 'b.txt', bytes: Buffer.byteLength('second asset\n'), sha256: sha256('second asset\n') },
  ]);
  assert.deepEqual(await readdir(first.assetsDir), ['a.txt', 'b.txt'], 'assets are moved into outDir/media');

  assert.deepEqual(first.provenance, second.provenance, 'provenance carries no time, temp path or duration');
  assert.deepEqual(first.provenance, {
    engine: 'fake-nop-cli.sh',
    engineVersion: '2.0',
    format: 'docx',
    target: 'md',
    argvTemplate: ['convert', '-a', 'media', '-o', 'out.md', 'input.docx'],
    outputBytes: Buffer.byteLength(text),
    outputSha256: sha256(text),
  });
  assert.ok(!JSON.stringify(first.provenance).includes(dir), 'provenance must not contain an absolute path');
  await assertNoTempDirs(path.join(dir, 'out1'));
  await assertNoTempDirs(path.join(dir, 'out2'));
});

test('pptx: converts to markdown without a media dir', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'deck.pptx');
  const outDir = path.join(dir, 'out');
  const result = await makeEngine({ env: { FAKE_MODE: 'ok-pptx' } }).convert({ inputPath: input, format: 'pptx', target: 'md', outDir });

  assert.match(await readFile(result.outputPath, 'utf8'), /pptx body/);
  assert.equal(result.assetsDir, null);
  assert.deepEqual(result.assets, []);
  assert.deepEqual(result.provenance.argvTemplate, ['convert', '-o', 'out.md', 'input.pptx']);
  await assertNoTempDirs(outDir);
});

test('xlsx: converts to markdown', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'book.xlsx');
  const outDir = path.join(dir, 'out');
  const result = await makeEngine({ env: { FAKE_MODE: 'ok-xlsx-md' } }).convert({ inputPath: input, format: 'xlsx', target: 'md', outDir });

  assert.match(await readFile(result.outputPath, 'utf8'), /xlsx body/);
  assert.equal(path.basename(result.outputPath), 'out.md');
  await assertNoTempDirs(outDir);
});

test('xlsx: converts to shtml', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'book.xlsx');
  const outDir = path.join(dir, 'out');
  const result = await makeEngine({ env: { FAKE_MODE: 'ok-xlsx-shtml' } }).convert({ inputPath: input, format: 'xlsx', target: 'shtml', outDir });

  assert.match(await readFile(result.outputPath, 'utf8'), /<table>/);
  assert.equal(path.basename(result.outputPath), 'out.shtml');
  assert.deepEqual(result.provenance.argvTemplate, ['convert', '-o', 'out.shtml', 'input.xlsx']);
  await assertNoTempDirs(outDir);
});

// --- engine discovery and version ---------------------------------------

test('engine-missing: an unresolvable command', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const emptyPath = path.join(dir, 'empty-path');
  await mkdir(emptyPath);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ config: { command: 'nop-cli-definitely-missing-xyz' }, env: { PATH: emptyPath } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('engine-missing'),
  );
  await assertNoTempDirs(outDir);
});

test('spawn-failed: a command that exists but is not executable', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const notExecutable = path.join(dir, 'not-executable.sh');
  await writeFile(notExecutable, '#!/bin/sh\nexit 0\n');
  await chmod(notExecutable, 0o644);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ config: { command: notExecutable } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('spawn-failed', (error) => assert.equal(error.detail, 'EACCES')),
  );
  await assertNoTempDirs(outDir);
});

test('engine-version: a version below min-version', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'bad-version' } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('engine-version', (error) => assert.equal(error.detail, 'too-low')),
  );
  await assertNoTempDirs(outDir);
});

test('engine-version: an unparsable version output', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'no-version' } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('engine-version', (error) => assert.equal(error.detail, 'unparsable')),
  );
  await assertNoTempDirs(outDir);
});

// --- engine execution failures -----------------------------------------

test('engine-failed: non-zero exit carries exitCode and a bounded stderr tail', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'fail' } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('engine-failed', (error) => {
      assert.equal(error.exitCode, 1);
      assert.match(error.stderrTail, /conversion failed/);
      assert.ok(error.stderrTail.length <= 4096);
    }),
  );
  await assertNoTempDirs(outDir);
});

test('engine-failed: a signal death carries signal', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'self-kill' } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('engine-failed', (error) => assert.equal(error.signal, 'SIGTERM')),
  );
  await assertNoTempDirs(outDir);
});

// --- output validation ---------------------------------------------------

test('empty-output: missing, zero-byte and whitespace-only outputs', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const cases = [
    ['no-output', 'missing'],
    ['empty', 'empty'],
    ['whitespace', 'empty'],
  ];
  for (const [mode, detail] of cases) {
    const outDir = path.join(dir, `out-${mode}`);
    await assert.rejects(
      makeEngine({ env: { FAKE_MODE: mode } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
      officeError('empty-output', (error) => assert.equal(error.detail, detail)),
      mode,
    );
    await assertNoTempDirs(outDir);
  }
});

test('output-too-large: a zero exit with oversized output is an error', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ config: { 'max-output-bytes': 1024 }, env: { FAKE_MODE: 'oversize' } }).convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('output-too-large'),
  );
  await assertNoTempDirs(outDir);
});

test('output-invalid: a sync validator verdict lands in detail', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'garbage' } }).convert({
      inputPath: input, format: 'docx', target: 'md', outDir, validateOutput: () => ({ ok: false, reason: 'not-markdown' }),
    }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'not-markdown')),
  );
  await assertNoTempDirs(outDir);
});

test('output-invalid: an async validator that throws maps into detail', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'garbage' } }).convert({
      inputPath: input, format: 'docx', target: 'md', outDir,
      validateOutput: async () => { throw new Error('no heading found'); },
    }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'no heading found')),
  );
  await assertNoTempDirs(outDir);
});

test('output-invalid: a thrown OfficeEngineError propagates unchanged', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const marker = new OfficeEngineError('engine-version', 'custom marker', { detail: 'kept' });
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'garbage' } }).convert({
      inputPath: input, format: 'docx', target: 'md', outDir, validateOutput: () => { throw marker; },
    }),
    (error) => {
      assert.equal(error, marker);
      assert.equal(error.code, 'engine-version');
      assert.equal(error.detail, 'kept');
      return true;
    },
  );
  await assertNoTempDirs(outDir);
});

test('output-invalid: a pre-existing output destination is never overwritten', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'out.md'), 'keep me\n');
  await assert.rejects(
    makeEngine().convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'output-destination')),
  );
  assert.equal(await readFile(path.join(outDir, 'out.md'), 'utf8'), 'keep me\n');
  await assertNoTempDirs(outDir);
});

test('output-invalid: an existing destination is reported before the validator runs', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await mkdir(outDir, { recursive: true });
  await writeFile(path.join(outDir, 'out.md'), 'keep me\n');
  let validatorCalls = 0;
  await assert.rejects(
    makeEngine({ env: { FAKE_MODE: 'garbage' } }).convert({
      inputPath: input, format: 'docx', target: 'md', outDir,
      validateOutput: () => { validatorCalls += 1; return { ok: false, reason: 'not-markdown' }; },
    }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'output-destination')),
  );
  assert.equal(validatorCalls, 0, 'the validator must not run when the destination already exists');
  assert.equal(await readFile(path.join(outDir, 'out.md'), 'utf8'), 'keep me\n');
  await assertNoTempDirs(outDir);
});

test('output-invalid: a pre-existing media destination is never overwritten', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  await mkdir(path.join(outDir, 'media'), { recursive: true });
  await writeFile(path.join(outDir, 'media', 'a.txt'), 'keep me\n');
  await assert.rejects(
    makeEngine().convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'asset-destination')),
  );
  assert.equal(await readFile(path.join(outDir, 'media', 'a.txt'), 'utf8'), 'keep me\n');
  await assertNoTempDirs(outDir);
});

// --- timeout and cancellation -------------------------------------------

test('timeout: a hung engine is killed (SIGTERM) and its grandchild dies', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const pidFile = path.join(dir, 'grandchild.pid');
  const engine = makeEngine({ config: { 'timeout-ms': 600, 'kill-grace-ms': 200 }, env: {
    FAKE_MODE: 'hang', FAKE_GRANDCHILD_PIDFILE: pidFile,
  } });
  const observed = observe(engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir }));
  const grandchild = await waitForPid(pidFile);
  const { error } = await observed;
  assert.equal(error?.code, 'timeout');
  await waitForGone(grandchild);
  await assertNoTempDirs(outDir);
});

test('timeout: an engine that ignores SIGTERM is escalated to SIGKILL after the grace period', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const pidFile = path.join(dir, 'grandchild.pid');
  // grace (400) deliberately outlasts the timeout (100): a skipped grace wait
  // would settle around 100 ms and fail the elapsed assertion below.
  const engine = makeEngine({ config: { 'timeout-ms': 100, 'kill-grace-ms': 400 }, env: {
    FAKE_MODE: 'hang-term', FAKE_GRANDCHILD_PIDFILE: pidFile,
  } });
  const started = Date.now();
  const observed = observe(engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir }));
  const grandchild = await waitForPid(pidFile);
  const { error } = await observed;
  assert.equal(error?.code, 'timeout');
  assert.ok(Date.now() - started >= 400, 'the grace period elapsed before SIGKILL');
  await waitForGone(grandchild);
  await assertNoTempDirs(outDir);
});

test('timeout: a TERM-ignoring grandchild with redirected stdio is still SIGKILLed after the direct child exits', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const pidFile = path.join(dir, 'grandchild.pid');
  // The engine shell dies on SIGTERM at ~100 ms; its grandchild ignores SIGTERM
  // and holds no stdio, so only the (not-cleared) grace timer can remove it.
  const engine = makeEngine({ config: { 'timeout-ms': 100, 'kill-grace-ms': 400 }, env: {
    FAKE_MODE: 'hang-survivor', FAKE_GRANDCHILD_PIDFILE: pidFile,
  } });
  const started = Date.now();
  const observed = observe(engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir }));
  const grandchild = await waitForPid(pidFile);
  assert.doesNotThrow(() => process.kill(grandchild, 0), 'the survivor is alive while the conversion runs');
  const { error } = await observed;
  assert.equal(error?.code, 'timeout');
  assert.ok(Date.now() - started >= 400, 'the direct child exited early, so the grace wait must protect the survivor');
  await waitForGone(grandchild);
  await assertNoTempDirs(outDir);
});

test('cancelled: an AbortSignal kills the engine and its grandchild', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const pidFile = path.join(dir, 'grandchild.pid');
  const controller = new AbortController();
  const engine = makeEngine({ config: { 'timeout-ms': 30000, 'kill-grace-ms': 150 }, env: {
    FAKE_MODE: 'hang', FAKE_GRANDCHILD_PIDFILE: pidFile,
  } });
  const observed = observe(engine.convert({ inputPath: input, format: 'docx', target: 'md', outDir, signal: controller.signal }));
  const grandchild = await waitForPid(pidFile);
  controller.abort();
  const { error } = await observed;
  assert.equal(error?.code, 'cancelled');
  await waitForGone(grandchild);
  await assertNoTempDirs(outDir);
});

test('cancelled: an already-aborted signal rejects without spawning', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const controller = new AbortController();
  controller.abort();
  await assert.rejects(
    makeEngine().convert({ inputPath: input, format: 'docx', target: 'md', outDir, signal: controller.signal }),
    officeError('cancelled'),
  );
  await assertNoTempDirs(outDir);
});

// --- input and pair validation ------------------------------------------

test('unsupported-pair: the pair table is the only authority', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  for (const pair of [{ format: 'docx', target: 'shtml' }, { format: 'pdf', target: 'md' }, { format: 'pptx', target: 'shtml' }]) {
    await assert.rejects(
      makeEngine().convert({ inputPath: input, ...pair, outDir }),
      officeError('unsupported-pair'),
    );
  }
  await assertNoTempDirs(outDir);
});

test('input-invalid: missing, directory, symlink, oversize and wrong extension', async (t) => {
  const dir = await makeWorkdir(t);
  const engine = makeEngine();
  const outDir = path.join(dir, 'out');
  const cases = [];

  cases.push(['missing', path.join(dir, 'nope.docx'), 'missing']);
  const asDirectory = path.join(dir, 'directory.docx');
  await mkdir(asDirectory);
  cases.push(['directory', asDirectory, 'not-a-file']);
  const real = await writeInput(dir, 'real.docx');
  const link = path.join(dir, 'link.docx');
  await symlink(real, link);
  cases.push(['symlink', link, 'symlink']);
  const pdf = await writeInput(dir, 'wrong.pdf');
  cases.push(['wrong extension', pdf, 'extension']);

  for (const [label, inputPath, detail] of cases) {
    await assert.rejects(
      engine.convert({ inputPath, format: 'docx', target: 'md', outDir }),
      officeError('input-invalid', (error) => assert.equal(error.detail, detail)),
      label,
    );
    await assertNoTempDirs(outDir);
  }

  const big = await writeInput(dir, 'big.docx', 'this is more than four bytes');
  await assert.rejects(
    makeEngine({ config: { 'max-input-bytes': 4 } }).convert({ inputPath: big, format: 'docx', target: 'md', outDir }),
    officeError('input-invalid', (error) => assert.equal(error.detail, 'too-large')),
  );
  await assertNoTempDirs(outDir);
});

test('input-invalid: an unreadable input is wrapped, never a raw fs error with the temp path', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir, 'locked.docx', 'secret bytes');
  await chmod(input, 0o000);
  const outDir = path.join(dir, 'out');
  await assert.rejects(
    makeEngine().convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('input-invalid', (error) => assert.equal(error.detail, 'unreadable')),
  );
  await assertNoTempDirs(outDir);
});

test('output-invalid: an outDir that cannot be created reports detail out-dir', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out-is-a-file');
  await writeFile(outDir, 'not a directory');
  await assert.rejects(
    makeEngine().convert({ inputPath: input, format: 'docx', target: 'md', outDir }),
    officeError('output-invalid', (error) => assert.equal(error.detail, 'out-dir')),
  );
  await assertNoTempDirs(outDir);
  assert.equal(await readFile(outDir, 'utf8'), 'not a directory', 'the blocking file is left untouched');
});

// --- pure argv and shell-free execution ---------------------------------

test('buildArgv: fixed arrays, media only for docx, no caller filename', () => {
  assert.deepEqual(buildArgv({ format: 'docx', target: 'md' }), ['convert', '-a', 'media', '-o', 'out.md', 'input.docx']);
  assert.deepEqual(buildArgv({ format: 'pptx', target: 'md' }), ['convert', '-o', 'out.md', 'input.pptx']);
  assert.deepEqual(buildArgv({ format: 'xlsx', target: 'md' }), ['convert', '-o', 'out.md', 'input.xlsx']);
  assert.deepEqual(buildArgv({ format: 'xlsx', target: 'shtml' }), ['convert', '-o', 'out.shtml', 'input.xlsx']);
  assert.throws(() => buildArgv({ format: 'docx', target: 'shtml' }), (error) => error.code === 'unsupported-pair');
  // No argv element can carry a shell metacharacter: the pair alone decides it.
  // (The shell-free execution proof therefore injects the metacharacter through
  // the engine command path, the only caller-controlled string that reaches spawn.)
  const metacharacter = /[;|&$<>(){}[\]*?!#~'"\\`]/;
  for (const [format, targets] of Object.entries(OFFICE_SUPPORTED_PAIRS)) {
    for (const target of targets) {
      for (const arg of buildArgv({ format, target })) {
        assert.ok(!metacharacter.test(arg), `${format}->${target} argv element ${JSON.stringify(arg)} is metacharacter-free`);
      }
    }
  }
});

test('argv-log: the child receives exactly buildArgv() in a confined cwd', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const outDir = path.join(dir, 'out');
  const argvFile = path.join(dir, 'argv.json');
  const result = await makeEngine({ env: { FAKE_MODE: 'argv-log', FAKE_ARGV_FILE: argvFile } })
    .convert({ inputPath: input, format: 'docx', target: 'md', outDir });

  const logged = JSON.parse(await readFile(argvFile, 'utf8'));
  assert.deepEqual(logged.argv, buildArgv({ format: 'docx', target: 'md' }));
  assert.ok(!logged.argv.includes(input), 'the caller filename is never interpolated');
  const resolvedOut = await realpath(outDir);
  assert.ok(logged.cwd.startsWith(`${resolvedOut}${path.sep}`), `cwd ${logged.cwd} is not confined to ${resolvedOut}`);
  assert.match(path.basename(logged.cwd), /^\.office-engine-/);
  assert.equal(result.assetsDir, null);
  await assertNoTempDirs(outDir);
});

test('shell-free: a command path with shell metacharacters runs literally (shell: false)', async (t) => {
  const dir = await makeWorkdir(t);
  const input = await writeInput(dir);
  const marker = path.join(dir, 'INJECTED');
  // The argv is fixed by the pair, so the only caller-controlled string that
  // reaches spawn is the command path. A shell would split it at the space and
  // run `touch <marker>`; spawn with shell:false must execute it verbatim.
  const weirdDir = path.join(dir, 'engine dir; touch "$FAKE_MARKER";');
  await mkdir(weirdDir);
  const weirdEngine = path.join(weirdDir, 'fake-nop-cli.sh');
  await copyFile(FAKE_ENGINE, weirdEngine);
  await chmod(weirdEngine, 0o755);
  const outDir = path.join(dir, 'out');
  const result = await makeEngine({ config: { command: weirdEngine }, env: { FAKE_MARKER: marker } })
    .convert({ inputPath: input, format: 'docx', target: 'md', outDir });

  assert.match(await readFile(result.outputPath, 'utf8'), /docx body/);
  await assert.rejects(readFile(marker), /ENOENT/, 'no shell-interpreted fragment ran');
  await assertNoTempDirs(outDir);
});
