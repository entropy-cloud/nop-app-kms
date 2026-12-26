// tests/config.test.mjs — JSON config precedence (defaults < file < env < CLI),
// exact `sources` tokens, deep/array merge semantics and fail-fast validation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  ConfigError,
  LIMIT_KEYS,
  REPO_ROOT,
  loadConfig,
  maxUploadBytesFor,
  mergeDeep,
  resolveCallbackSecret,
  resolveRepoPath,
  untilOptions,
  validateConfig,
} from '../src/config.mjs';
import { FORMATS } from '../src/formats.mjs';

function tempDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-config-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function writeConfig(dir, name, value) {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

function baseConfig() {
  return loadConfig({ env: {} }).config;
}

function assertConfigError(fn, field) {
  assert.throws(fn, (err) => {
    assert.ok(err instanceof ConfigError, `expected ConfigError, got ${err?.name}`);
    assert.equal(err.code, 'invalid-config');
    assert.equal(err.field, field);
    return true;
  });
}

test('defaults load alone with the single sources token', () => {
  const { config, sources } = loadConfig({ env: {} });
  assert.equal(config.server.host, '127.0.0.1');
  assert.equal(config.server.port, 8130);
  assert.equal(config.server.shutdownGraceMs, 10000);
  assert.equal(config.server.bodyLimitBytes, 1048576);
  assert.equal(config.storage.dataRoot, 'doc-data'); // 方案 B rename (M2-WI3)
  assert.equal(config.workers.concurrency, 1);
  assert.equal(config.workers.pollMs, 250);
  assert.equal(config.workers.idlePollMs, 1000);
  assert.equal(config.workers.killGraceMs, 5000);
  assert.equal(config.limits.retentionSweepMs, 3600000);
  assert.equal(config.log.level, 'info');
  assert.equal(config.log.dir, null);
  assert.equal(config.auth.required, false);
  assert.deepEqual(
    config.auth.tokens.map((entry) => ({ id: entry.id, tokenEnv: entry.tokenEnv })),
    [
      { id: 'operator', tokenEnv: 'PDF_PIPELINE_TOKEN' },
      { id: 'operator-previous', tokenEnv: 'PDF_PIPELINE_TOKEN_PREVIOUS' },
    ],
  );
  assert.equal(config.limits.uploadRatePerMinute, 30);
  assert.equal(config.limits.uploadBurst, 10);
  assert.equal(config.limits.maxAttempts, 3);
  assert.deepEqual(config.pipeline.profiles, {});
  assert.deepEqual(sources, ['defaults']);
});

test('file over defaults', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'user.json', { server: { port: 9999 } });
  const { config, sources } = loadConfig({ configPath: file, env: {} });
  assert.equal(config.server.port, 9999);
  assert.equal(config.server.host, '127.0.0.1');
  assert.deepEqual(sources, ['defaults', `file:${file}`]);
});

test('env over file and CLI over env, exact sources array', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'user.json', {
    server: { port: 9001 },
    log: { level: 'warn' },
  });
  const env = {
    PDF_PIPELINE_PORT: '9002',
    PDF_PIPELINE_LOG_LEVEL: 'error',
    PDF_PIPELINE_DATA_ROOT: '/tmp/pdf-pipeline-data',
  };
  const argv = { port: '9003', 'log-level': 'debug' };
  const { config, sources } = loadConfig({ configPath: file, env, argv });
  assert.equal(config.server.port, 9003);
  assert.equal(config.log.level, 'debug');
  assert.equal(config.storage.dataRoot, '/tmp/pdf-pipeline-data');
  assert.deepEqual(sources, [
    'defaults',
    `file:${file}`,
    'env:PDF_PIPELINE_PORT',
    'env:PDF_PIPELINE_DATA_ROOT',
    'env:PDF_PIPELINE_LOG_LEVEL',
    'cli:--port',
    'cli:--log-level',
  ]);
});

test('env alone contributes one token per applied key in fixed order', () => {
  const { sources } = loadConfig({
    env: { PDF_PIPELINE_LOG_DIR: '/tmp/logs', PDF_PIPELINE_HOST: '0.0.0.0' },
  });
  assert.deepEqual(sources, [
    'defaults',
    'env:PDF_PIPELINE_HOST',
    'env:PDF_PIPELINE_LOG_DIR',
  ]);
});

test('PDF_PIPELINE_CONFIG selects the config file and --config wins over it', (t) => {
  const dir = tempDir(t);
  const envFile = writeConfig(dir, 'env.json', { server: { port: 9101 } });
  const cliFile = writeConfig(dir, 'cli.json', { server: { port: 9102 } });

  const fromEnv = loadConfig({ env: { PDF_PIPELINE_CONFIG: envFile } });
  assert.equal(fromEnv.config.server.port, 9101);
  assert.deepEqual(fromEnv.sources, ['defaults', `file:${envFile}`]);

  const fromCli = loadConfig({ configPath: cliFile, env: { PDF_PIPELINE_CONFIG: envFile } });
  assert.equal(fromCli.config.server.port, 9102);
  assert.deepEqual(fromCli.sources, ['defaults', `file:${cliFile}`]);

  // an empty path is not applied, like every other empty env value
  assert.deepEqual(loadConfig({ env: { PDF_PIPELINE_CONFIG: '' } }).sources, ['defaults']);
});

test('PDF_PIPELINE_CONFIG fails fast on an unreadable or invalid file', (t) => {
  const dir = tempDir(t);
  const missing = path.join(dir, 'missing.json');
  assertConfigError(() => loadConfig({ env: { PDF_PIPELINE_CONFIG: missing } }), missing);

  const bad = path.join(dir, 'bad.json');
  writeFileSync(bad, '{');
  assertConfigError(() => loadConfig({ env: { PDF_PIPELINE_CONFIG: bad } }), bad);
});

test('PDF_PIPELINE_AUTH_REQUIRED is a strict boolean env override', () => {
  const { config: on, sources } = loadConfig({ env: { PDF_PIPELINE_AUTH_REQUIRED: 'true' } });
  assert.equal(on.auth.required, true);
  assert.deepEqual(sources, ['defaults', 'env:PDF_PIPELINE_AUTH_REQUIRED']);

  const { config: off } = loadConfig({ env: { PDF_PIPELINE_AUTH_REQUIRED: 'false' } });
  assert.equal(off.auth.required, false);

  // empty behaves like unset, consistent with every other env override
  const { config: empty } = loadConfig({ env: { PDF_PIPELINE_AUTH_REQUIRED: '' } });
  assert.equal(empty.auth.required, false);

  for (const value of ['yes', '1', 'TRUE', ' true ']) {
    assertConfigError(
      () => loadConfig({ env: { PDF_PIPELINE_AUTH_REQUIRED: value } }),
      'auth.required',
    );
  }
});

test('arrays replace instead of merging, scalars replace', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'user.json', {
    pipeline: { stages: ['S0-structure-source', 'S1-classify'], defaultUntil: 'S1' },
  });
  const { config } = loadConfig({ configPath: file, env: {} });
  assert.deepEqual(config.pipeline.stages, ['S0-structure-source', 'S1-classify']);
  assert.equal(config.pipeline.defaultUntil, 'S1');
});

test('mergeDeep merges plain objects recursively and replaces arrays', () => {
  const base = { a: { x: 1, y: [1, 2] }, b: 'keep', c: [1] };
  const overlay = { a: { y: [3], z: 4 }, c: [2, 3], d: { e: true } };
  assert.deepEqual(mergeDeep(base, overlay), {
    a: { x: 1, y: [3], z: 4 },
    b: 'keep',
    c: [2, 3],
    d: { e: true },
  });
  // inputs are not mutated
  assert.deepEqual(base, { a: { x: 1, y: [1, 2] }, b: 'keep', c: [1] });
});

test('untilOptions derives S0-S6 and excludes S7-extract', () => {
  const { config } = loadConfig({ env: {} });
  assert.deepEqual(untilOptions(config), ['S0', 'S1', 'S2', 'S3', 'S4', 'S5', 'S6']);
  assert.ok(!untilOptions(config).includes('S7'));
  assert.deepEqual(
    untilOptions({ pipeline: { stages: ['S0-structure-source', 'S2-convert'] } }),
    ['S0', 'S2'],
  );
});

test('invalid port is rejected with a dotted field', () => {
  const config = baseConfig();
  assertConfigError(
    () => validateConfig({ ...config, server: { ...config.server, port: 70000 } }),
    'server.port',
  );
  assertConfigError(
    () => validateConfig({ ...config, server: { ...config.server, port: 'abc' } }),
    'server.port',
  );
});

test('invalid log level is rejected', () => {
  const config = baseConfig();
  assertConfigError(
    () => validateConfig({ ...config, log: { ...config.log, level: 'verbose' } }),
    'log.level',
  );
});

test('worker concurrency outside 1..8 is rejected', () => {
  const config = baseConfig();
  for (const concurrency of [0, 9]) {
    assertConfigError(
      () => validateConfig({ ...config, workers: { concurrency } }),
      'workers.concurrency',
    );
  }
});

test('worker poll and kill-grace intervals must be positive integers', () => {
  const config = baseConfig();
  for (const key of ['pollMs', 'idlePollMs', 'killGraceMs']) {
    for (const value of [0, -1, 1.5, '250']) {
      assertConfigError(
        () => validateConfig({ ...config, workers: { ...config.workers, [key]: value } }),
        `workers.${key}`,
      );
    }
  }
});

test('retentionSweepMs is validated through LIMIT_KEYS', () => {
  const config = baseConfig();
  for (const value of [0, -1, 1.5, '3600000']) {
    assertConfigError(
      () => validateConfig({ ...config, limits: { ...config.limits, retentionSweepMs: value } }),
      'limits.retentionSweepMs',
    );
  }
});

test('non-positive limits are rejected per key', () => {
  const config = baseConfig();
  for (const key of Object.keys(config.limits)) {
    for (const value of [0, -1]) {
      assertConfigError(
        () => validateConfig({ ...config, limits: { ...config.limits, [key]: value } }),
        `limits.${key}`,
      );
    }
  }
});

test('non-boolean auth.required is rejected', () => {
  const config = baseConfig();
  assertConfigError(
    () => validateConfig({ ...config, auth: { required: 'yes' } }),
    'auth.required',
  );
});

test('the auth token schema is validated with a dotted field', () => {
  const config = baseConfig();
  const withTokens = (tokens) => ({ ...config, auth: { ...config.auth, tokens } });
  const operator = {
    id: 'operator',
    tokenEnv: 'PDF_PIPELINE_TOKEN',
    scopes: ['jobs:read', 'jobs:write', 'queue:admin'],
  };
  const previous = {
    id: 'operator-previous',
    tokenEnv: 'PDF_PIPELINE_TOKEN_PREVIOUS',
    scopes: ['jobs:read'],
  };

  assert.doesNotThrow(() => validateConfig(withTokens([operator, previous])));
  assert.doesNotThrow(() => validateConfig(withTokens([])));

  const cases = [
    ['not-an-array', 'auth.tokens'],
    [[1], 'auth.tokens[0]'],
    [[{ ...operator, id: '' }], 'auth.tokens[0].id'],
    [[operator, { ...previous, id: 'operator' }], 'auth.tokens[1].id'],
    [[operator, { ...previous, tokenEnv: 'PDF_PIPELINE_TOKEN' }], 'auth.tokens[1].tokenEnv'],
    [[{ ...operator, tokenEnv: 'ACME_SECRET' }], 'auth.tokens[0].tokenEnv'],
    [[{ ...operator, scopes: [] }], 'auth.tokens[0].scopes'],
    [[{ ...operator, scopes: 'jobs:read' }], 'auth.tokens[0].scopes'],
    [[{ ...operator, scopes: ['jobs:read', 'jobs:read'] }], 'auth.tokens[0].scopes'],
    [[{ ...operator, scopes: ['nope'] }], 'auth.tokens[0].scopes'],
    [[{ ...operator, extra: true }], 'auth.tokens[0].extra'],
  ];
  for (const [tokens, field] of cases) {
    assertConfigError(() => validateConfig(withTokens(tokens)), field);
  }
});

test('invalid stage list, defaultUntil and ingestCli are rejected', () => {
  const config = baseConfig();
  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, stages: [] } }),
    'pipeline.stages',
  );
  assertConfigError(
    () =>
      validateConfig({
        ...config,
        pipeline: { ...config.pipeline, stages: ['S9-unknown'] },
      }),
    'pipeline.stages',
  );
  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, defaultUntil: 'S7' } }),
    'pipeline.defaultUntil',
  );
  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, ingestCli: '' } }),
    'pipeline.ingestCli',
  );
});

test('loadConfig fails fast on an invalid file', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'bad.json', { server: { port: 70000 } });
  assertConfigError(() => loadConfig({ configPath: file, env: {} }), 'server.port');
});

test('unknown top-level keys are preserved for forward compatibility', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'future.json', {
    server: { port: 9000 },
    future: { flag: true, list: [1, 2] },
  });
  const { config } = loadConfig({ configPath: file, env: {} });
  assert.equal(config.server.port, 9000);
  assert.deepEqual(config.future, { flag: true, list: [1, 2] });
});

test('resolveRepoPath keeps absolute paths and anchors relative ones at the repo root', () => {
  const absolute = path.join(REPO_ROOT, 'pipeline-data');
  assert.equal(resolveRepoPath(absolute), absolute);
  assert.equal(resolveRepoPath('pipeline-data'), path.join(REPO_ROOT, 'pipeline-data'));
});

test('maxAttempts and pipeline profiles are validated', (t) => {
  const config = baseConfig();
  for (const value of [0, -1, 1.5, '3']) {
    assertConfigError(
      () => validateConfig({ ...config, limits: { ...config.limits, maxAttempts: value } }),
      'limits.maxAttempts',
    );
  }

  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, profiles: [] } }),
    'pipeline.profiles',
  );
  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, profiles: { fast: 1 } } }),
    'pipeline.profiles.fast',
  );
  assertConfigError(
    () => validateConfig({ ...config, pipeline: { ...config.pipeline, profiles: { fast: ' ' } } }),
    'pipeline.profiles.fast',
  );

  const dir = tempDir(t);
  const file = writeConfig(dir, 'profiles.json', {
    pipeline: { profiles: { fast: 'packages/kms-ingest/profiles/fast.json' } },
  });
  const { config: loaded } = loadConfig({ configPath: file, env: {} });
  assert.deepEqual(loaded.pipeline.profiles, { fast: 'packages/kms-ingest/profiles/fast.json' });
});


// M3-WI9: the events and callbacks config sections.

test('events and callbacks defaults are pinned', () => {
  const { config } = loadConfig({ env: {} });
  assert.deepEqual(config.events, {
    followPollMs: 500,
    heartbeatMs: 15000,
    maxFollowMs: 300000,
  });
  assert.deepEqual(config.callbacks, {
    enabled: false,
    secretEnv: 'PDF_PIPELINE_CALLBACK_SECRET',
    allowedHosts: [],
    maxDeliveries: 5,
    baseDelayMs: 1000,
    maxDelayMs: 300000,
    timeoutMs: 10000,
    pollMs: 1000,
  });
});

test('events config validates every range and the heartbeat/maxFollow relation', () => {
  const base = baseConfig();
  const withEvents = (patch) => validateConfig({ ...base, events: { ...base.events, ...patch } });

  assertConfigError(() => withEvents({ followPollMs: 49 }), 'events.followPollMs');
  assertConfigError(() => withEvents({ followPollMs: 10001 }), 'events.followPollMs');
  assertConfigError(() => withEvents({ maxFollowMs: 999 }), 'events.maxFollowMs');
  assertConfigError(() => withEvents({ maxFollowMs: 3600001 }), 'events.maxFollowMs');
  assertConfigError(() => withEvents({ heartbeatMs: 99 }), 'events.heartbeatMs');
  assertConfigError(() => withEvents({ heartbeatMs: 300000 }), 'events.heartbeatMs');
  assertConfigError(() => withEvents({ heartbeatMs: 1.5 }), 'events.heartbeatMs');
  withEvents({ followPollMs: 50, heartbeatMs: 100, maxFollowMs: 1000 });
});

test('callbacks config validates every range, the allow-list shape and the enabled rules', () => {
  const base = baseConfig();
  const withCallbacks = (patch) => validateConfig({ ...base, callbacks: { ...base.callbacks, ...patch } });

  assertConfigError(() => withCallbacks({ enabled: 'yes' }), 'callbacks.enabled');
  assertConfigError(() => withCallbacks({ secretEnv: 'OTHER_SECRET' }), 'callbacks.secretEnv');
  assertConfigError(() => withCallbacks({ maxDeliveries: 0 }), 'callbacks.maxDeliveries');
  assertConfigError(() => withCallbacks({ maxDeliveries: 11 }), 'callbacks.maxDeliveries');
  assertConfigError(() => withCallbacks({ baseDelayMs: 99 }), 'callbacks.baseDelayMs');
  assertConfigError(() => withCallbacks({ baseDelayMs: 600001 }), 'callbacks.baseDelayMs');
  assertConfigError(() => withCallbacks({ maxDelayMs: 999 }), 'callbacks.maxDelayMs');
  assertConfigError(() => withCallbacks({ timeoutMs: 999 }), 'callbacks.timeoutMs');
  assertConfigError(() => withCallbacks({ timeoutMs: 120001 }), 'callbacks.timeoutMs');
  assertConfigError(() => withCallbacks({ pollMs: 99 }), 'callbacks.pollMs');
  assertConfigError(() => withCallbacks({ pollMs: 60001 }), 'callbacks.pollMs');
  assertConfigError(() => withCallbacks({ allowedHosts: ['http://example.com'] }), 'callbacks.allowedHosts[0]');
  assertConfigError(() => withCallbacks({ allowedHosts: ['example.com/path'] }), 'callbacks.allowedHosts[0]');
  assertConfigError(() => withCallbacks({ allowedHosts: [42] }), 'callbacks.allowedHosts[0]');
  assertConfigError(() => withCallbacks({ enabled: true, allowedHosts: [] }), 'callbacks.allowedHosts');

  withCallbacks({
    enabled: true,
    allowedHosts: ['example.com', '127.0.0.1:8080', '[::1]', '[::1]:9000'],
  });
});

test('resolveCallbackSecret is null when disabled and fails closed when enabled', () => {
  const base = baseConfig();
  assert.equal(resolveCallbackSecret(base, {}), null);
  assert.equal(
    resolveCallbackSecret(base, { PDF_PIPELINE_CALLBACK_SECRET: 'ignored-when-disabled' }),
    null,
  );

  const enabled = {
    ...base,
    callbacks: { ...base.callbacks, enabled: true, allowedHosts: ['example.com'] },
  };
  assertConfigError(() => resolveCallbackSecret(enabled, {}), 'callbacks.secretEnv');
  assertConfigError(
    () => resolveCallbackSecret(enabled, { PDF_PIPELINE_CALLBACK_SECRET: '   ' }),
    'callbacks.secretEnv',
  );
  assert.equal(
    resolveCallbackSecret(enabled, { PDF_PIPELINE_CALLBACK_SECRET: ' s3cret ' }),
    's3cret',
  );
});

// --- M3-WI10: the publish config section ------------------------------------

test('publish defaults are pinned', () => {
  const { config } = loadConfig({ env: {} });
  assert.deepEqual(config.publish, {
    enabled: false,
    analyzedRoot: 'analyzed',
    onConflict: 'fail',
    index: {
      enabled: false,
      command: [],
      timeoutMs: 1800000,
      routeTimeoutMs: 20000,
    },
  });
});

test('PDF_PIPELINE_ANALYZED_ROOT overrides publish.analyzedRoot', () => {
  const { config, sources } = loadConfig({
    env: { PDF_PIPELINE_ANALYZED_ROOT: '/tmp/acceptance-analyzed' },
  });
  assert.equal(config.publish.analyzedRoot, '/tmp/acceptance-analyzed');
  assert.deepEqual(sources, ['defaults', 'env:PDF_PIPELINE_ANALYZED_ROOT']);
  // an empty value is not applied, like every other env override
  const { config: empty } = loadConfig({ env: { PDF_PIPELINE_ANALYZED_ROOT: '' } });
  assert.equal(empty.publish.analyzedRoot, 'analyzed');
});

test('publish config validates every field and the enabled-with-empty-command rule', () => {
  const base = baseConfig();
  const withPublish = (patch) =>
    validateConfig({
      ...base,
      publish: {
        ...base.publish,
        ...patch,
        index: { ...base.publish.index, ...(patch.index ?? {}) },
      },
    });

  assertConfigError(() => withPublish({ enabled: 'yes' }), 'publish.enabled');
  assertConfigError(() => withPublish({ analyzedRoot: '' }), 'publish.analyzedRoot');
  assertConfigError(() => withPublish({ analyzedRoot: 42 }), 'publish.analyzedRoot');
  assertConfigError(() => withPublish({ onConflict: 'overwrite' }), 'publish.onConflict');
  assertConfigError(() => withPublish({ index: { enabled: 'yes' } }), 'publish.index.enabled');
  assertConfigError(() => withPublish({ index: { command: 'node' } }), 'publish.index.command');
  assertConfigError(() => withPublish({ index: { command: [''] } }), 'publish.index.command');
  assertConfigError(() => withPublish({ index: { command: [42] } }), 'publish.index.command');
  assertConfigError(
    () => withPublish({ index: { enabled: true, command: [] } }),
    'publish.index.command',
  );
  assertConfigError(() => withPublish({ index: { timeoutMs: 0 } }), 'publish.index.timeoutMs');
  assertConfigError(() => withPublish({ index: { timeoutMs: 1.5 } }), 'publish.index.timeoutMs');
  assertConfigError(
    () => withPublish({ index: { routeTimeoutMs: -1 } }),
    'publish.index.routeTimeoutMs',
  );

  withPublish({
    enabled: true,
    onConflict: 'suffix',
    index: { enabled: true, command: ['node', 'packages/kms-search/index.ts'] },
  });
});

// --- M1-WI10: per-format upload limits ---------------------------------------

test('maxUploadBytesByFormat is a concrete map for every registered format', () => {
  const { config } = loadConfig({ env: {} });
  assert.equal(Array.isArray(config.limits.maxUploadBytesByFormat), false);
  assert.deepEqual(
    Object.keys(config.limits.maxUploadBytesByFormat).sort(),
    FORMATS.map((entry) => entry.format).sort(),
  );
  for (const entry of FORMATS) {
    assert.equal(
      config.limits.maxUploadBytesByFormat[entry.format],
      config.limits.maxUploadBytes,
      entry.format,
    );
    assert.equal(maxUploadBytesFor(config, entry.format), config.limits.maxUploadBytes);
  }
  // It is deliberately not a LIMIT_KEYS entry: that list requires an integer.
  assert.equal(LIMIT_KEYS.includes('maxUploadBytesByFormat'), false);
});

test('a partial user map merges over the defaults', (t) => {
  const dir = tempDir(t);
  const file = writeConfig(dir, 'limits.json', {
    limits: { maxUploadBytesByFormat: { docx: 1024 } },
  });
  const { config } = loadConfig({ configPath: file, env: {} });
  assert.equal(config.limits.maxUploadBytesByFormat.docx, 1024);
  assert.equal(
    config.limits.maxUploadBytesByFormat.pdf,
    loadConfig({ env: {} }).config.limits.maxUploadBytesByFormat.pdf,
  );
});

test('every registered format must keep a positive integer limit after the merge', () => {
  const base = baseConfig();
  for (const entry of FORMATS) {
    for (const value of [0, -1, 1.5, '1024', undefined]) {
      assertConfigError(
        () =>
          validateConfig({
            ...base,
            limits: {
              ...base.limits,
              maxUploadBytesByFormat: {
                ...base.limits.maxUploadBytesByFormat,
                [entry.format]: value,
              },
            },
          }),
        `limits.maxUploadBytesByFormat.${entry.format}`,
      );
    }
  }
  assertConfigError(
    () => validateConfig({ ...base, limits: { ...base.limits, maxUploadBytesByFormat: [] } }),
    'limits.maxUploadBytesByFormat',
  );
});

test('maxUploadBytesFor falls back to the flat limit when the map has no entry', () => {
  assert.equal(maxUploadBytesFor({ limits: { maxUploadBytes: 7 } }, 'pdf'), 7);
  assert.equal(
    maxUploadBytesFor({ limits: { maxUploadBytes: 7, maxUploadBytesByFormat: { pdf: 3 } } }, 'pdf'),
    3,
  );
});
