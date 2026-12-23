// tests/config.test.mjs — deep merge, env interpolation, role inheritance, validation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { deepMerge, interpolate, loadConfig, validateConfig, resolveModelRole, ConfigError, OFFICE_ENGINE_DEFAULTS } from '../src/config.mjs';

test('deepMerge: dicts recurse, lists and scalars replace', () => {
  const base = {
    a: { b: 1, c: { d: 2, e: 3 } },
    list: [1, 2, 3],
    s: 'keep',
  };
  const over = {
    a: { c: { d: 42 }, f: 7 },
    list: [9],
    s: 'replaced',
  };
  const merged = deepMerge(base, over);
  assert.deepEqual(merged.a, { b: 1, c: { d: 42, e: 3 }, f: 7 });
  assert.deepEqual(merged.list, [9]);
  assert.equal(merged.s, 'replaced');
  // base untouched
  assert.equal(base.a.c.d, 2);
});

test('interpolate: ${VAR} resolves, ${VAR:-fb} falls back, missing hard-errors', () => {
  const env = { PRESENT: 'hello' };
  assert.equal(interpolate('${PRESENT}/x', env), 'hello/x');
  assert.equal(interpolate('${MISSING:-http://fb}:80', env), 'http://fb:80');
  assert.throws(() => interpolate('${MISSING}', env), ConfigError);
  assert.deepEqual(interpolate({ a: ['${PRESENT}', 1] }, env), { a: ['hello', 1] });
});

test('resolveModelRole: inherit: chain copies donor config and applies overrides', () => {
  const models = {
    classifier: { adapter: 'startlux', endpoint: 'http://c', model: 'C1' },
    summarizer: { adapter: 'openai-compat', endpoint: 'http://s', model: 'S1', params: { temperature: 0.2 } },
    vision: { adapter: 'inherit:summarizer', params: { temperature: 0 } },
  };
  const vision = resolveModelRole(models, 'vision');
  assert.equal(vision.adapter, 'openai-compat');
  assert.equal(vision.endpoint, 'http://s');
  assert.deepEqual(vision.params, { temperature: 0 });
  assert.throws(() => resolveModelRole({ a: { adapter: 'inherit:b' }, b: { adapter: 'inherit:a' } }), ConfigError, 'circular');
});

test('validateConfig: classifier and summarizer are required', () => {
  assert.throws(() => validateConfig({ models: { classifier: { adapter: 'x', endpoint: 'e', model: 'm' } } }), /summarizer/);
  const ok = validateConfig({
    models: {
      classifier: { adapter: 'startlux', endpoint: 'e', model: 'm' },
      summarizer: { adapter: 'openai-compat', endpoint: 'e', model: 'm' },
    },
    pipeline: { split: {} },
  });
  assert.ok(ok);
});

test('loadConfig: shipped default config validates without any env vars set', async () => {
  const cfg = await loadConfig({ env: {} });
  assert.equal(cfg.models.classifier.adapter, 'systemone');
  assert.equal(cfg.models.classifier.endpoint, 'http://127.0.0.1:8091');
  assert.equal(cfg.models.classifier.model, 'vllm-sr--d3-flash');
  assert.equal(cfg.models.vision.adapter, 'inherit:summarizer');
  assert.equal(cfg.run.until, 'S6');
  const vision = resolveModelRole(cfg.models, 'vision');
  assert.equal(vision.model, 'Jundot--Qwen3.8-27B-oQ4e-mtp');
});

test('loadConfig: user config deep-merges over defaults; env wins over fallback', async () => {
  const cfg = await loadConfig({
    userConfig: { models: { classifier: { endpoint: 'http://override' } }, run: { until: 'S3' } },
    env: { OMLX_URL: 'http://env-url' },
  });
  assert.equal(cfg.models.classifier.endpoint, 'http://override'); // explicit user value untouched
  assert.equal(cfg.models.arbiter.endpoint, 'http://env-url');     // env beats ${VAR:-fallback}
  assert.equal(cfg.run.until, 'S3');
  assert.equal(cfg.pipeline.split.level, 3); // default preserved
});

test('retrieval handoff: shipped command resolves to an existing file from project root', async () => {
  // Regression pin (B-2): the handoff config once pointed at ../knowledge-query/index.mjs,
  // which does not exist — the spawn degraded silently to on-failure: warn every run.
  const { readFileSync, existsSync } = await import('node:fs');
  const { load: parseYaml } = await import('js-yaml');
  const pkgRoot = path.resolve(path.dirname(new URL(import.meta.url).pathname), '..');
  const projectRoot = path.resolve(pkgRoot, '..', '..');
  const raw = parseYaml(readFileSync(path.join(pkgRoot, 'config.default.yaml'), 'utf8'));
  const command = String(raw.retrieval.command)
    .replace(/\{project-root\}/g, projectRoot)
    .replace(/\{repo-root\}/g, projectRoot)
    .replace(/\{target\}/g, 'some/org/some/doc');
  const [bin, script] = command.split(/\s+/);
  assert.equal(bin, 'node');
  assert.ok(existsSync(script), `handoff script does not exist: ${script}`);
});

// --- engines.office -------------------------------------------------------

const validPipeline = () => ({
  models: {
    classifier: { adapter: 'startlux', endpoint: 'e', model: 'm' },
    summarizer: { adapter: 'openai-compat', endpoint: 'e', model: 'm' },
  },
  pipeline: { split: {} },
});

const withOffice = (office) => ({ ...validPipeline(), engines: { office } });

test('engines.office: shipped defaults are the pinned adapter defaults', async () => {
  const cfg = await loadConfig({ env: {} });
  assert.deepEqual(cfg.engines.office, {
    command: 'nop-cli',
    'min-version': '2.0',
    'timeout-ms': 120000,
    'kill-grace-ms': 2000,
    'max-input-bytes': 134217728,
    'max-output-bytes': 67108864,
    'max-stdio-bytes': 65536,
    'jvm-max-heap-mb': 512,
  });
  assert.deepEqual(cfg.engines.office, { ...OFFICE_ENGINE_DEFAULTS });
});

test('engines.office: NOP_CLI overrides the command through interpolation', async () => {
  const cfg = await loadConfig({ env: { NOP_CLI: '/opt/nop/bin/nop-cli' } });
  assert.equal(cfg.engines.office.command, '/opt/nop/bin/nop-cli');
});

test('engines.office: the section is optional in a caller-supplied partial config', () => {
  assert.ok(validateConfig(validPipeline()));
  // partial objects are merged over the defaults and validated field by field
  assert.ok(validateConfig(withOffice({ command: '/opt/nop-cli' })));
  assert.ok(validateConfig(withOffice({ 'min-version': '3.1.4' })));
});

test('engines.office: command must be one non-blank executable string', () => {
  for (const command of [123, null, '', '   ', 'nop cli', 'nop\tcli', 'nop\ncli']) {
    assert.throws(() => validateConfig(withOffice({ command })), /engines\.office\.command/, JSON.stringify(command));
  }
});

test('engines.office: a command with any shell metacharacter is rejected with a dotted field', () => {
  const metacharacters = [';', '|', '&', '$', '<', '>', '(', ')', '{', '}', '[', ']', '*', '?', '!', '#', '~', "'", '"', '\\', '`'];
  for (const ch of metacharacters) {
    assert.throws(
      () => validateConfig(withOffice({ command: `nop-cli${ch}extra` })),
      /engines\.office\.command/,
      `character ${JSON.stringify(ch)} must be rejected`,
    );
  }
});

test('engines.office: min-version must be a string of numeric dot segments', () => {
  for (const minVersion of [2.0, 2, null, true, '', 'v2.0', '2.0-beta', '2..0', '.2', '2.', 'latest']) {
    assert.throws(
      () => validateConfig(withOffice({ 'min-version': minVersion })),
      /engines\.office\.min-version/,
      JSON.stringify(minVersion),
    );
  }
  for (const minVersion of ['2', '2.0', '10.20.30']) {
    assert.ok(validateConfig(withOffice({ 'min-version': minVersion })), minVersion);
  }
});

test('engines.office: every limit must be a finite positive integer', () => {
  const keys = ['timeout-ms', 'kill-grace-ms', 'max-input-bytes', 'max-output-bytes', 'max-stdio-bytes', 'jvm-max-heap-mb'];
  const badValues = [0, -1, 1.5, NaN, Infinity, '1000', null, true];
  for (const key of keys) {
    for (const value of badValues) {
      assert.throws(
        () => validateConfig(withOffice({ [key]: value })),
        new RegExp(`engines\\.office\\.${key}`),
        `${key} = ${String(value)} must be rejected`,
      );
    }
    assert.ok(validateConfig(withOffice({ [key]: 1 })), `${key} = 1 is valid`);
  }
});

test('engines.office: a non-mapping section is rejected', () => {
  for (const office of ['nop-cli', 42, ['nop-cli'], null]) {
    assert.throws(() => validateConfig(withOffice(office)), /engines\.office/, JSON.stringify(office));
  }
});

test('engines.office: jvm-max-heap-mb defaults to 512 and must be a positive integer', () => {
  assert.equal(OFFICE_ENGINE_DEFAULTS['jvm-max-heap-mb'], 512);
  assert.ok(validateConfig(withOffice({ 'jvm-max-heap-mb': 1024 })));
  for (const value of [0, -1, 1.5, NaN, Infinity, '512', null, true]) {
    assert.throws(
      () => validateConfig(withOffice({ 'jvm-max-heap-mb': value })),
      /engines\.office\.jvm-max-heap-mb/,
      JSON.stringify(value),
    );
  }
});

// --- images ---------------------------------------------------------------

test('images: a class in both convert_classes and remove_classes is a ConfigError', () => {
  const withImages = (images) => ({ ...validPipeline(), images });
  assert.ok(validateConfig(withImages({})), 'defaults are not an overlap');
  assert.throws(
    () => validateConfig(withImages({ convert_classes: ['logo'], remove_classes: ['logo', 'decorative'] })),
    (error) => error instanceof ConfigError
      && error.message === 'images.convert_classes and remove_classes overlap: logo',
  );
  assert.throws(
    () => validateConfig(withImages({ convert_classes: ['table'], remove_classes: ['table'] })),
    /images\.convert_classes and remove_classes overlap: table/,
  );
});
