// tests/health.test.mjs — the startup dependency probe and its projection:
// path-free summaries, additive /health fields, capabilities discovery, the
// spawned CLI probe (never an import), timeout and degraded handling.

import { EventEmitter } from 'node:events';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { PassThrough } from 'node:stream';

import assert from 'node:assert/strict';
import { test } from 'node:test';

import { buildCapabilities } from '../src/capabilities.mjs';
import { loadConfig } from '../src/config.mjs';
import { FORMATS } from '../src/formats.mjs';
import { createDependencyProbe, probeHealth, projectDependencies } from '../src/health.mjs';
import { buildRoutes } from '../src/routes.mjs';
import { VERSION } from '../src/version.mjs';

const fixedNow = () => 1700000000000;
const startedAt = 1699999999000;

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-health-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function makeConfig(t, { probe = true, timeoutMs = 1000 } = {}) {
  const dir = tempDir(t);
  const ingest = path.join(dir, 'ingest-stub.mjs');
  writeFileSync(ingest, '// stub ingest CLI\n');
  const { config } = loadConfig({ env: {} });
  config.storage.dataRoot = path.join(dir, 'data');
  config.pipeline.ingestCli = ingest;
  config.limits.minFreeBytes = 0;
  config.dependencies = { probe, timeoutMs };
  return { dir, ingest, config };
}

const jobsStub = {
  createJob() {},
  listJobs() {},
  getJob() {},
  cancelJob() {},
};

const RECORD = {
  pinsNopCliVersion: '2.0',
  status: 'version-mismatch',
  dependencies: [
    { name: 'node', required: true, status: 'ok', version: '25.3.0' },
    { name: 'java', required: true, status: 'version-mismatch', version: '21.0.1' },
    { name: 'mineru', required: false, status: 'missing', version: null },
    {
      name: 'rogue',
      required: true,
      status: 'not-a-status',
      version: '1.0',
      detail: '/secret/path/to/tool',
    },
  ],
};

// --- projection ------------------------------------------------------------

test('projectDependencies keeps names, flags and the closed vocabulary only', () => {
  const projected = projectDependencies(RECORD);
  assert.equal(projected.status, 'degraded');
  assert.deepEqual(projected.counts, {
    ok: 1,
    missing: 2,
    'version-mismatch': 1,
    'checksum-mismatch': 0,
  });
  assert.equal(projected.items.length, 4);
  for (const item of projected.items) {
    assert.deepEqual(Object.keys(item), ['name', 'required', 'status']);
  }
  assert.deepEqual(projected.items[1], { name: 'java', required: true, status: 'version-mismatch' });
  assert.deepEqual(projected.items[3], { name: 'rogue', required: true, status: 'missing' });

  const serialized = JSON.stringify(projected);
  assert.equal(serialized.includes('/secret/path'), false, 'no detail leaks');
  assert.equal(serialized.includes('21.0.1'), false, 'no command output leaks');
});

test('projectDependencies reads an absent record as an empty ok summary', () => {
  for (const record of [null, undefined]) {
    const projected = projectDependencies(record);
    assert.deepEqual(projected, {
      status: 'ok',
      counts: { ok: 0, missing: 0, 'version-mismatch': 0, 'checksum-mismatch': 0 },
      items: [],
    });
  }
});

// --- /health ---------------------------------------------------------------

test('/health adds dependencies without changing readiness', (t) => {
  const { config } = makeConfig(t);
  const health = probeHealth({
    config,
    startedAt,
    now: fixedNow,
    statfs: () => ({ bavail: 1024, bsize: 4096 }),
    dependencies: () => RECORD,
  });
  assert.equal(health.ok, true, 'a degraded probe never changes readiness');
  assert.deepEqual(health.reasons, []);
  assert.equal(health.dependencies.status, 'degraded');
  assert.deepEqual(health.dependencies.counts, {
    ok: 1,
    missing: 2,
    'version-mismatch': 1,
    'checksum-mismatch': 0,
  });
  assert.equal(health.dependencies.items.length, 4);

  // The existing readiness reasons are unchanged by the probe.
  const missingCli = {
    ...config,
    pipeline: { ...config.pipeline, ingestCli: path.join(config.storage.dataRoot, 'absent.mjs') },
  };
  const unhealthy = probeHealth({
    config: missingCli,
    startedAt,
    now: fixedNow,
    statfs: () => ({ bavail: 1024, bsize: 4096 }),
    dependencies: () => RECORD,
  });
  assert.equal(unhealthy.ok, false);
  assert.deepEqual(unhealthy.reasons, ['pipeline-unavailable']);
  assert.equal(unhealthy.dependencies.status, 'degraded');
});

test('/health without a probe still carries the pinned dependency shape', (t) => {
  const { config } = makeConfig(t, { probe: false });
  const health = probeHealth({ config, startedAt, now: fixedNow, statfs: () => ({ bavail: 1024, bsize: 4096 }) });
  assert.deepEqual(health.dependencies, {
    status: 'ok',
    counts: { ok: 0, missing: 0, 'version-mismatch': 0, 'checksum-mismatch': 0 },
    items: [],
  });
});

// --- /v1/capabilities ------------------------------------------------------

test('capabilities carries the probe flag, status and counts', (t) => {
  const { config } = makeConfig(t);
  const registry = buildRoutes({
    config,
    health: () => probeHealth({ config, startedAt, now: fixedNow }),
    jobs: jobsStub,
    now: fixedNow,
    dependencies: () => RECORD,
  });
  const capabilities = buildCapabilities({ registry, config, version: VERSION, dependencies: RECORD });
  assert.deepEqual(capabilities.dependencies, {
    probe: true,
    status: 'degraded',
    counts: { ok: 1, missing: 2, 'version-mismatch': 1, 'checksum-mismatch': 0 },
  });

  // The route handler projects the same summary.
  const route = registry.find((entry) => entry.path === '/r/NopKmsIngestApi__capabilities');
  const state = { status: null, body: '' };
  const res = {
    setHeader() {},
    writeHead(status) {
      state.status = status;
    },
    end(chunk) {
      if (chunk !== undefined) state.body += String(chunk);
    },
  };
  route.handler({ res, requestId: 'req_test', url: new URL('http://localhost/r/NopKmsIngestApi__capabilities') });
  assert.equal(state.status, 200);
  assert.deepEqual(JSON.parse(state.body).data.dependencies, capabilities.dependencies);

  const disabled = { ...config, dependencies: { probe: false, timeoutMs: 1000 } };
  assert.deepEqual(buildCapabilities({ registry, config: disabled, version: VERSION }).dependencies, {
    probe: false,
    status: 'ok',
    counts: { ok: 0, missing: 0, 'version-mismatch': 0, 'checksum-mismatch': 0 },
  });
});

// --- the spawned probe -----------------------------------------------------

function fakeSpawn() {
  const calls = [];
  const child = new EventEmitter();
  child.stdout = new PassThrough();
  child.stderr = new PassThrough();
  child.killed = null;
  child.kill = (signal) => {
    child.killed = signal;
    return true;
  };
  const spawnImpl = (command, args, options) => {
    calls.push({ command, args, options });
    return child;
  };
  return { spawnImpl, calls, child };
}

test('the probe spawns the ingest CLI as a child with the registry formats in env', async (t) => {
  const { config, ingest } = makeConfig(t);
  const { spawnImpl, calls, child } = fakeSpawn();
  const probe = createDependencyProbe({
    config,
    spawnImpl,
    env: { DOC_PIPELINE_FORMATS: FORMATS.map((entry) => entry.format).join(',') },
    timeoutMs: 1000,
  });
  const pending = probe();
  assert.equal(calls.length, 1);
  assert.equal(calls[0].command, process.execPath);
  assert.deepEqual(calls[0].args, [ingest, '--doctor', '--json']);
  assert.equal(
    calls[0].options.env.DOC_PIPELINE_FORMATS,
    'pdf,docx,pptx,xlsx,doc,xls,ppt,odt,ods,odp,rtf,md',
  );

  child.stdout.write(JSON.stringify({ pinsNopCliVersion: '2.0', status: 'ok', dependencies: [] }));
  child.emit('close', 0, null);
  assert.deepEqual(await pending, { pinsNopCliVersion: '2.0', status: 'ok', dependencies: [] });
});

test('a disabled probe spawns nothing', async (t) => {
  const { config } = makeConfig(t, { probe: false });
  const { spawnImpl, calls } = fakeSpawn();
  assert.equal(await createDependencyProbe({ config, spawnImpl })(), null);
  assert.equal(calls.length, 0);
});

test('a missing ingest CLI spawns nothing', async (t) => {
  const { config } = makeConfig(t);
  const { spawnImpl, calls } = fakeSpawn();
  const probe = createDependencyProbe({
    config: { ...config, pipeline: { ...config.pipeline, ingestCli: path.join(config.storage.dataRoot, 'absent.mjs') } },
    spawnImpl,
  });
  assert.equal(await probe(), null);
  assert.equal(calls.length, 0);
});

test('a probe timeout SIGKILLs the child and records a degraded empty summary', async (t) => {
  const { config } = makeConfig(t, { timeoutMs: 20 });
  const { spawnImpl, child } = fakeSpawn();
  const record = await createDependencyProbe({ config, spawnImpl, timeoutMs: 20 })();
  assert.equal(child.killed, 'SIGKILL');
  assert.deepEqual(record, { status: 'missing', dependencies: [] });
  assert.equal(projectDependencies(record).status, 'degraded');
});

test('unparseable probe output is degraded, never fatal', async (t) => {
  const { config } = makeConfig(t);
  const { spawnImpl, child } = fakeSpawn();
  const pending = createDependencyProbe({ config, spawnImpl })();
  child.stdout.write('not the pinned record');
  child.emit('close', 0, null);
  assert.deepEqual(await pending, { status: 'missing', dependencies: [] });
});

// --- config ---------------------------------------------------------------

test('the probe settings map from env and are validated', () => {
  const { config } = loadConfig({
    env: {
      PDF_PIPELINE_DEPENDENCIES_PROBE: 'false',
      PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS: '2500',
    },
  });
  assert.deepEqual(config.dependencies, { probe: false, timeoutMs: 2500 });

  const defaults = loadConfig({ env: {} }).config;
  assert.deepEqual(defaults.dependencies, { probe: false, timeoutMs: 10000 });

  assert.throws(
    () => loadConfig({ env: { PDF_PIPELINE_DEPENDENCIES_PROBE: 'yes' } }),
    /PDF_PIPELINE_DEPENDENCIES_PROBE must be true or false/,
  );
  assert.throws(
    () => loadConfig({ env: { PDF_PIPELINE_DEPENDENCIES_TIMEOUT_MS: '0' } }),
    /dependencies\.timeoutMs/,
  );
});
