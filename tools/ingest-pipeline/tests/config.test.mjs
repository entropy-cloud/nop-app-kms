// tests/config.test.mjs — deep merge, env interpolation, role inheritance, validation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { deepMerge, interpolate, loadConfig, validateConfig, resolveModelRole, ConfigError } from '../src/config.mjs';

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
