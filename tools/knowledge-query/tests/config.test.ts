// tests/config.test.ts — deep merge, env interpolation, startup validation.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  deepMerge,
  interpolate,
  validateConfig,
  loadConfig,
  ConfigError,
  PACKAGE_ROOT,
  resolvePath,
  isLocalEndpoint,
  resolveUpstreamApiKey,
} from '../src/config.ts';

void test('deepMerge: dicts merge recursively, lists and scalars replace wholesale', () => {
  const base = { a: { b: 1, c: 2 }, list: [1, 2, 3], n: 1 };
  const over = { a: { b: 9 }, list: [7], n: 2 };
  assert.deepEqual(deepMerge(base, over), { a: { b: 9, c: 2 }, list: [7], n: 2 });
});

void test('interpolate: ${VAR} requires the var, ${VAR:-fallback} substitutes', () => {
  const env = { PRESENT: 'x' };
  assert.equal(interpolate('${PRESENT}/v1', env), 'x/v1');
  assert.equal(interpolate('${MISSING:-http://fallback}:80', env), 'http://fallback:80');
  assert.throws(() => interpolate('${MISSING}', env), ConfigError);
});

const VALID = {
  corpus: 'analyzed',
  index: {
    root: 'index-data',
    'fts-tokenizer': 'trigram',
    'max-chunk-chars': 6000,
    'chunk-overlap': 0.1,
    'embed-batch': 32,
  },
  embedding: { adapter: 'none', endpoint: 'http://x', model: 'm' },
  search: {
    'rrf-k': 60,
    weights: { text: 0.5, vector: 0.5 },
    'candidate-factor': 10,
    rerank: { adapter: 'none' },
    'mmr-lambda': 0.7,
    queryUnderstanding: { enabled: true, 'max-expansions': 3 },
  },
  server: { port: 8120, mcp: false },
  domain: {
    structure: { enabled: false, 'kinds-default': ['text', 'image-text', 'structure'] },
    glossary: {
      enabled: true,
      path: 'extracted/domain/glossary.yaml',
      'use-for': ['query-expansion', 'aspect-hints', 'rerank-feature'],
      debug: false,
    },
    bilingual: {
      enabled: true,
      path: 'extracted/domain/terms-bilingual.yaml',
      'expand-queries': true,
    },
    conceptMap: { enabled: false, path: 'extracted/domain/concept-map.yaml', neighbors: 1 },
  },
  deepsearch: {
    enabled: false,
    engine: 'langgraph',
    provider: {
      adapter: 'openai-compat',
      'base-url': 'http://127.0.0.1:8091',
      model: '',
      'api-key': '',
      'allow-remote-endpoint': false,
      params: { temperature: 0.2, max_tokens: 2048 },
      'timeout-ms': 60000,
    },
    graph: { 'recursion-limit': 40, 'max-concurrency': 4 },
    budget: {
      'max-rounds': 3,
      'max-llm-calls': 8,
      'max-input-chars': 120000,
      'max-output-chars': 24000,
      'wall-clock-ms': 120000,
      'max-evidence': 12,
    },
    concurrency: { 'max-jobs': 2, 'max-llm-calls': 4, 'on-overflow': 'reject', 'queue-depth': 8 },
    retrieval: {
      'seed-k': 8,
      'per-query-k': 6,
      'max-queries-per-round': 4,
      'min-evidence-score': 0.35,
      neighbors: 1,
      'full-chapter-when-cut': true,
      'inherit-filter': true,
    },
    jobs: { db: 'index-data/deepsearch-jobs.sqlite' },
    synthesis: {
      'require-citations': true,
      verify: 'exact-then-fuzzy',
      'rework-on-unsupported': 1,
    },
  },
};

void test('validateConfig: accepts the shipped defaults shape', () => {
  assert.doesNotThrow(() => validateConfig(structuredClone(VALID)));
});

void test('validateConfig: fail-fast on each required section and value domain', () => {
  for (const section of [
    'corpus',
    'index',
    'embedding',
    'search',
    'server',
    'domain',
    'deepsearch',
  ]) {
    const cfg: any = structuredClone(VALID);
    Reflect.deleteProperty(cfg, section);
    assert.throws(() => validateConfig(cfg), ConfigError, `section ${section} must be required`);
  }
  const bad = (fn: (c: any) => void) => {
    const cfg = structuredClone(VALID);
    fn(cfg);
    assert.throws(() => validateConfig(cfg), ConfigError);
  };
  bad((c) => {
    c.index['fts-tokenizer'] = 'bigram';
  });
  bad((c) => {
    c.index['max-chunk-chars'] = 0;
  });
  bad((c) => {
    c.index['chunk-overlap'] = 1;
  });
  bad((c) => {
    c.embedding.adapter = 'mystery';
  });
  bad((c) => {
    c.embedding.adapter = 'openai-compat';
    c.embedding.endpoint = 'not-a-url';
  });
  bad((c) => {
    c.embedding.adapter = 'openai-compat';
    c.embedding.model = '';
  });
  bad((c) => {
    c.search['rrf-k'] = -1;
  });
  bad((c) => {
    c.search.weights.text = 'high';
  });
  bad((c) => {
    c.search['candidate-factor'] = 0;
  });
  bad((c) => {
    c.search.rerank.adapter = 'cross-encoder';
  });
  bad((c) => {
    c.search['mmr-lambda'] = 1.5;
  });
  bad((c) => {
    c.server.port = 99999;
  });
  bad((c) => {
    c.server.mcp = 'no';
  });
});

// ---- deepsearch design §2: the new sections must be validated EXPLICITLY, because
// validateConfig does not reject unknown keys — a typo'd knob would otherwise no-op silently.

void test('validateConfig: domain + deepsearch knobs reject out-of-domain values', () => {
  const bad = (fn: (c: any) => void) => {
    const cfg: any = structuredClone(VALID);
    fn(cfg);
    assert.throws(() => validateConfig(cfg), ConfigError);
  };
  bad((c) => {
    c.deepsearch.engine = 'dagger';
  });
  bad((c) => {
    c.deepsearch.provider['base-url'] = 'ftp://x';
  });
  bad((c) => {
    c.deepsearch.provider.params.temperature = 5;
  });
  bad((c) => {
    c.deepsearch.graph['recursion-limit'] = 0;
  });
  bad((c) => {
    c.deepsearch.budget['max-rounds'] = 0;
  });
  bad((c) => {
    c.deepsearch.concurrency['on-overflow'] = 'explode';
  });
  bad((c) => {
    c.deepsearch.retrieval.neighbors = -1;
  });
  bad((c) => {
    c.deepsearch.synthesis.verify = 'trust-me';
  });
  bad((c) => {
    c.domain.structure['kinds-default'] = ['prose'];
  });
  bad((c) => {
    c.domain.glossary['use-for'] = ['vibes'];
  });
  bad((c) => {
    c.domain.conceptMap.neighbors = -2;
  });
  bad((c) => {
    c.search.queryUnderstanding['max-expansions'] = 0;
  });
});

void test('validateConfig: deepsearch disabled keeps empty model/api-key legal', () => {
  const cfg: any = structuredClone(VALID);
  assert.doesNotThrow(() => validateConfig(cfg));
  cfg.deepsearch.enabled = true;
  assert.doesNotThrow(
    () => validateConfig(cfg),
    'enabled=true with empty model is a boot-probe concern (llm-unavailable@boot), not a config-domain violation',
  );
});

void test('loadConfig: package defaults validate as shipped, new sections included', async () => {
  const cfg = await loadConfig({ env: {} });
  assert.equal(cfg.index['fts-tokenizer'], 'trigram');
  assert.equal(cfg.server.mcp, false);
  assert.equal(cfg.search['rrf-k'], 60);
  assert.equal(cfg.deepsearch.enabled, false);
  assert.equal(cfg.domain.structure.enabled, false);
  assert.equal(cfg.deepsearch.provider['base-url'], 'http://127.0.0.1:8091');
});

void test('loadConfig: deepsearch env interpolation uses single-pass fallbacks', async () => {
  const cfg = await loadConfig({
    userConfig: { deepsearch: { enabled: true } },
    env: { DS_LLM_MODEL: 'test-model', DS_LLM_BASE_URL: 'http://127.0.0.1:9999' },
  });
  assert.equal(cfg.deepsearch.enabled, true);
  assert.equal(cfg.deepsearch.provider.model, 'test-model');
  assert.equal(cfg.deepsearch.provider['base-url'], 'http://127.0.0.1:9999');
  const fallback = await loadConfig({
    userConfig: { deepsearch: { enabled: true } },
    env: {},
  });
  assert.equal(fallback.deepsearch.provider.model, '', 'empty fallback legal; boot probe decides');
});

void test('loadConfig: user config deep-merges over defaults (partial override)', async () => {
  const cfg = await loadConfig({
    userConfig: { index: { 'fts-tokenizer': 'unicode61' }, server: { port: 9999 } },
    env: {},
  });
  assert.equal(cfg.index['fts-tokenizer'], 'unicode61');
  assert.equal(cfg.server.port, 9999);
  assert.equal(cfg.index['max-chunk-chars'], 6000, 'untouched default preserved');
});

void test('nop-resources: shipped default is empty; config.erp.yaml interpolates ERP_DIR', async () => {
  const defaults = await loadConfig({ env: {} });
  assert.deepEqual(defaults['nop-resources']?.['vfs-root'], [], 'nop collector off by default');
  const erpConfig = path.join(PACKAGE_ROOT, 'config.erp.yaml');
  // default branch of ${ERP_DIR:-...}
  const fallback = await loadConfig({ userConfig: erpConfig, env: {} });
  assert.deepEqual(fallback['nop-resources']?.['vfs-root'], [
    '/Volumes/data2/app/nop-app-erp/**/_vfs',
  ]);
  // explicit env branch overrides the fallback
  const overridden = await loadConfig({ userConfig: erpConfig, env: { ERP_DIR: '/tmp/erp' } });
  assert.deepEqual(overridden['nop-resources']?.['vfs-root'], ['/tmp/erp/**/_vfs']);
});

void test('validateConfig: nop-resources is a mapping and vfs-root a string or string[]', () => {
  const withRoots = (value: unknown) => {
    const cfg: any = structuredClone(VALID);
    cfg['nop-resources'] = value;
    return cfg;
  };
  for (const bad of [
    'yes',
    { 'vfs-root': 5 },
    { 'vfs-root': ['ok', 1] },
    { 'vfs-root': { nested: true } },
    { 'vfs-root': null },
  ]) {
    assert.throws(() => validateConfig(withRoots(bad)), ConfigError, JSON.stringify(bad));
  }
  for (const ok of [{ 'vfs-root': 'one' }, { 'vfs-root': ['a', 'b'] }, { 'vfs-root': [] }, {}]) {
    assert.doesNotThrow(() => validateConfig(withRoots(ok)), JSON.stringify(ok));
  }
});

void test('resolvePath: relative paths resolve against base, absolute pass through', () => {
  assert.equal(resolvePath('index-data', '/repo'), '/repo/index-data');
  assert.equal(resolvePath('/abs/index-data', '/repo'), '/abs/index-data');
});

void test('isLocalEndpoint: loopback / private / mDNS yes, public or unparseable no', () => {
  const local = [
    'http://127.0.0.1:8091',
    'http://localhost:8091',
    'http://[::1]:8091',
    'http://192.168.31.216:8091',
    'http://10.1.2.3:9',
    'http://172.16.0.9:9',
    'http://mac.local:8091',
  ];
  for (const url of local) assert.equal(isLocalEndpoint(url), true, url);
  const remote = [
    'https://api.openai.com/v1',
    'http://mock:1',
    'http://8.8.8.8:9',
    'not-a-url',
    '',
    undefined,
    null,
  ];
  for (const url of remote) assert.equal(isLocalEndpoint(url), false, String(url));
});

void test('resolveUpstreamApiKey: config beats env, file fallback only for local endpoints', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'kqs-upstream-token-'));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  const file = path.join(dir, 'token');
  writeFileSync(file, 'file-token\nsecond-line-ignored\n');

  const saved: Record<string, string | undefined> = {};
  for (const name of ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'DS_LLM_API_KEY', 'NOP_LLM_TOKEN_FILE']) {
    saved[name] = process.env[name];
    Reflect.deleteProperty(process.env, name);
  }
  t.after(() => {
    for (const [name, v] of Object.entries(saved)) {
      if (v === undefined) Reflect.deleteProperty(process.env, name);
      else process.env[name] = v;
    }
  });

  const local = 'http://127.0.0.1:8091';

  // no token file at the pinned path -> nothing to resolve
  process.env.NOP_LLM_TOKEN_FILE = path.join(dir, 'missing');
  assert.equal(resolveUpstreamApiKey(undefined, local), null, 'nothing configured -> null');
  process.env.NOP_LLM_TOKEN_FILE = file;
  assert.equal(
    resolveUpstreamApiKey(undefined, local),
    'file-token',
    'local endpoint reads the file',
  );
  assert.equal(
    resolveUpstreamApiKey(undefined, 'https://api.openai.com/v1'),
    null,
    'file never leaks to a remote endpoint',
  );
  assert.equal(resolveUpstreamApiKey('', local), 'file-token', 'empty config value falls through');
  assert.equal(resolveUpstreamApiKey('cfg-key', local), 'cfg-key', 'config wins');

  process.env.NOP_LLM_TOKEN = 'env-key';
  assert.equal(resolveUpstreamApiKey(undefined, local), 'env-key', 'env beats the file');
  process.env.NOP_LLM_TOKEN = '';
  assert.equal(resolveUpstreamApiKey(undefined, local), 'file-token', 'empty env falls through');
  delete process.env.NOP_LLM_TOKEN;
  process.env.DS_LLM_API_KEY = 'ds-key';
  assert.equal(resolveUpstreamApiKey('', local), 'ds-key');
  delete process.env.DS_LLM_API_KEY;

  process.env.NOP_LLM_TOKEN_FILE = path.join(dir, 'missing');
  assert.equal(resolveUpstreamApiKey(undefined, local), null, 'missing file -> null');
});
