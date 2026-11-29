// tests/llm-provider.test.mjs — WI1 opt-in narrator: prompt/config contract,
// strict JSON protocol handling, mock-fetch provider behavior, renderer refusal
// handoff, and CLI `--provider` gating. No live endpoint is contacted anywhere.

import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { cp, mkdtemp, readFile, readdir, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_CONFIG_PATH,
  DEFAULT_PROMPTS_DIR,
  USER_DATA_SENTINEL,
  LlmProviderError,
  buildUserData,
  createLlmProvider,
  interpolateEnv,
  loadConfig,
  loadNarratorConfig,
  loadPrompts,
  parseNarrative,
  buildRetryCostRow,
  MAX_LLM_ATTEMPTS,
  RETRYABLE_LLM_CODES,
} from '../lib/llm-provider.mjs';
import { WIKI_COST_FIELDS } from '../lib/telemetry.mjs';

const cli = fileURLToPath(new URL('../cli.mjs', import.meta.url));
const fixture = fileURLToPath(new URL('./fixtures/generate/corpus', import.meta.url));
const URI_A = 'analyzed://target-a/pdf-page-1#chars=0-98';
const EVIDENCE_TEXT = 'The gateway accepts two source shapes: PDF corpus and repository. Generation writes drafts only.';

function chatResponse(content) {
  return {
    choices: [{ message: { role: 'assistant', content }, finish_reason: 'stop' }],
    usage: { prompt_tokens: 11, completion_tokens: 22 },
  };
}

function mockFetch(payload, { status = 200, observe = null } = {}) {
  return async (url, init) => {
    observe?.({ url, init });
    return {
      ok: status >= 200 && status < 300,
      status,
      async text() { return typeof payload === 'string' ? payload : JSON.stringify(payload); },
    };
  };
}

function modelConfig(overrides = {}) {
  return {
    adapter: 'openai-compat',
    endpoint: 'http://127.0.0.1:8091',
    model: 'unit-model',
    params: { temperature: 0, max_tokens: 512 },
    chat_template_kwargs: { enable_thinking: false },
    'timeout-ms': 7000,
    ...overrides,
  };
}

function story(overrides = {}) {
  return {
    lead: 'Lead text.',
    sections: [{ title: 'Overview', statements: [{ uri: URI_A, quote: 'The gateway accepts two source shapes' }] }],
    diagrams: [],
    ...overrides,
  };
}

async function tempCorpus(t) {
  const base = await mkdtemp(path.join(tmpdir(), 'wg-llm-'));
  t.after(() => rm(base, { recursive: true, force: true }));
  const corpus = path.join(base, 'corpus');
  await cp(fixture, corpus, { recursive: true });
  return { base, corpus, wiki: path.join(corpus, 'wiki', 'target-a') };
}

async function snapshot(dir) {
  const out = {};
  async function walk(current) {
    for (const entry of await readdir(current, { withFileTypes: true })) {
      const full = path.join(current, entry.name);
      if (entry.isDirectory()) await walk(full);
      else out[path.relative(dir, full)] = createHash('sha256').update(await readFile(full)).digest('hex');
    }
  }
  await walk(dir);
  return out;
}

function run(args) {
  return spawnSync(process.execPath, [cli, ...args], { encoding: 'utf8' });
}

// ---- Phase 1: prompts + config ---------------------------------------------

test('phase 1: system prompt pins the strict JSON contract and provenance refusal', async () => {
  const system = await readFile(path.join(DEFAULT_PROMPTS_DIR, 'page-system.md'), 'utf8');
  for (const token of [
    '{lead, sections:[{title, statements:[{uri, quote}]}], diagrams:[...]}',
    '"lead"', '"sections"', '"statements"', '"uri"', '"quote"', '"diagrams"',
    'Verbatim quotes only', 'No invented URIs', 'No summary evidence',
    'Bounded statements', 'Symbol-level diagrams', 'Narrative only', 'Strict JSON',
  ]) {
    assert.ok(system.includes(token), `system prompt missing contract token: ${token}`);
  }
  const user = await readFile(path.join(DEFAULT_PROMPTS_DIR, 'page-user.md'), 'utf8');
  assert.ok(user.includes(USER_DATA_SENTINEL), 'user prompt must expose the dynamic-data seam');
});

test('phase 1: user prefix is stable and dynamic evidence is supplied per call', async () => {
  const prompts = await loadPrompts();
  assert.equal(prompts.userPrefix, (await loadPrompts()).userPrefix);
  assert.ok(prompts.system.includes('Verbatim quotes only'));
  assert.ok(!prompts.userPrefix.includes(USER_DATA_SENTINEL));

  const first = buildUserData({ page: { path: 'pages/alpha.md' }, evidence: [{ uri: 'u1', text: 'x' }] });
  const second = buildUserData({ page: { path: 'pages/alpha.md' }, evidence: [{ uri: 'u2', text: 'y' }] });
  assert.notEqual(first, second);
  assert.deepEqual(JSON.parse(first), {
    page: { path: 'pages/alpha.md', title: '' },
    evidence: [{ uri: 'u1', text: 'x' }],
  });
  const summary = buildUserData({
    page: {},
    evidence: [{ uri: 'summary:1', summary: true, text: 'paraphrase' }, { uri: 'u2', text: 'verbatim' }],
  });
  assert.deepEqual(JSON.parse(summary).evidence, [{ uri: 'u2', text: 'verbatim' }]);
});

test('phase 1: narrator config interpolates defaults, overrides and explicit vars', async (t) => {
  const narrator = await loadNarratorConfig(DEFAULT_CONFIG_PATH, { env: {} });
  assert.equal(narrator.adapter, 'openai-compat');
  assert.equal(narrator.endpoint, 'http://127.0.0.1:8091');
  assert.equal(narrator.params.temperature, 0);
  assert.equal(narrator.chat_template_kwargs.enable_thinking, false);
  assert.equal(narrator['timeout-ms'], 600000);
  assert.equal(JSON.stringify(narrator).includes('api-key'), false, 'no embedded credential');

  const overridden = await loadNarratorConfig(DEFAULT_CONFIG_PATH, { env: { OMLX_URL: 'http://example.test:9999/' } });
  assert.equal(overridden.endpoint, 'http://example.test:9999/');

  assert.equal(interpolateEnv('${MISSING}', { MISSING: 'ok' }), 'ok');
  assert.throws(
    () => interpolateEnv('${ALSO_MISSING}', {}),
    (error) => error instanceof LlmProviderError && error.code === 'LLM_CONFIG_UNRESOLVED',
  );

  const dir = await mkdtemp(path.join(tmpdir(), 'wg-llm-config-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const custom = path.join(dir, 'config.yaml');
  await writeFile(custom, [
    'models:',
    '  narrator:',
    '    adapter: openai-compat',
    '    endpoint: ${CUSTOM_URL:-http://127.0.0.1:9}',
    '    model: custom-model',
    '',
  ].join('\n'), 'utf8');
  assert.equal((await loadNarratorConfig(custom, { env: {} })).endpoint, 'http://127.0.0.1:9');
  assert.equal((await loadNarratorConfig(custom, { env: { CUSTOM_URL: 'http://custom.test' } })).endpoint, 'http://custom.test');
  assert.equal((await loadConfig(custom, { env: {} })).models.narrator.model, 'custom-model');
});

// ---- Phase 2: protocol + mock fetch ----------------------------------------

test('phase 2: parseNarrative accepts strict JSON and an optional fence, rejects drift', () => {
  const expected = story();
  assert.deepEqual(parseNarrative(JSON.stringify(expected)), expected);
  assert.deepEqual(parseNarrative(`\`\`\`json\n${JSON.stringify(expected)}\n\`\`\`\n`), expected);
  assert.throws(() => parseNarrative('{not json'), (error) => error.code === 'LLM_BAD_JSON');
  assert.throws(
    () => parseNarrative(JSON.stringify({ lead: 'x', sections: [] })),
    (error) => error.code === 'LLM_INVALID_NARRATIVE',
  );
});

test('phase 2: happy path assembles system + prefix + data, headers and chat kwargs', async () => {
  const prompts = await loadPrompts();
  const expected = story();
  const seen = {};
  const provider = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse(JSON.stringify(expected)), { observe: (hit) => Object.assign(seen, hit) }),
    prompts,
    env: { NOP_LLM_TOKEN: 'unit-token' },
  });
  const page = { path: 'pages/alpha.md' };
  const evidence = [{ uri: URI_A, text: EVIDENCE_TEXT }];
  assert.deepEqual(await provider.provide({ page, evidence }), expected);

  assert.equal(seen.url, 'http://127.0.0.1:8091/v1/chat/completions');
  assert.equal(seen.init.method, 'POST');
  assert.equal(seen.init.headers.Authorization, 'Bearer unit-token');
  assert.ok(seen.init.signal instanceof AbortSignal);
  const body = JSON.parse(seen.init.body);
  assert.equal(body.model, 'unit-model');
  assert.equal(body.stream, false);
  assert.equal(body.temperature, 0);
  assert.equal(body.max_tokens, 512);
  assert.deepEqual(body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(body.messages[0].role, 'system');
  assert.equal(body.messages[0].content, prompts.system);
  assert.equal(body.messages[1].role, 'user');
  assert.equal(body.messages[1].content, `${prompts.userPrefix}\n\n${buildUserData({ page, evidence })}`);
});

test('phase 2: malformed JSON and missing message content carry stable codes', async () => {
  const prompts = await loadPrompts();
  const bad = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse('{malformed')),
    prompts,
  });
  await assert.rejects(() => bad.provide({}), (error) => error.code === 'LLM_BAD_JSON');

  const missing = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse(undefined)),
    prompts,
  });
  await assert.rejects(() => missing.provide({}), (error) => error.code === 'LLM_MISSING_CONTENT');

  const envelope = createLlmProvider(modelConfig(), { fetchImpl: mockFetch('not json'), prompts });
  await assert.rejects(() => envelope.provide({}), (error) => error.code === 'LLM_PROTOCOL');
});

test('phase 2: bearer token is env-injected and absent when no token is set', async () => {
  const prompts = await loadPrompts();
  const seen = {};
  const provider = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse(JSON.stringify(story())), { observe: (hit) => Object.assign(seen, hit) }),
    prompts,
    env: {},
  });
  await provider.provide({});
  assert.equal('Authorization' in seen.init.headers, false);
});

test('phase 2: transport errors map to timeout / http / connection codes', async () => {
  const prompts = await loadPrompts();
  const timeoutError = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  const timeout = createLlmProvider(modelConfig({ 'timeout-ms': 7 }), {
    fetchImpl: async () => { throw timeoutError; },
    prompts,
  });
  await assert.rejects(() => timeout.provide({}), (error) => (
    error instanceof LlmProviderError && error.code === 'LLM_TIMEOUT' && /7ms/.test(error.message)
  ));

  const http = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch('upstream error', { status: 500 }),
    prompts,
  });
  await assert.rejects(() => http.provide({}), (error) => error.code === 'LLM_HTTP' && error.message.includes('500'));

  const unreachable = createLlmProvider(modelConfig(), {
    fetchImpl: async () => { throw new Error('ECONNREFUSED'); },
    prompts,
  });
  await assert.rejects(() => unreachable.provide({}), (error) => error.code === 'LLM_CONN');
});

test('phase 2: construction and provide never reach the network without a fetchImpl', async () => {
  const prompts = await loadPrompts();
  const provider = createLlmProvider(modelConfig(), { prompts });
  await assert.rejects(() => provider.provide({}), (error) => error.code === 'LLM_NO_FETCH');
});

test('phase 2: located quotes pass renderPage, unlocated quotes are refused', async () => {
  const { renderPage } = await import('../lib/render.mjs');
  const prompts = await loadPrompts();
  const withLocated = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse(JSON.stringify(story()))),
    prompts,
  });
  const located = await renderPage({
    planPage: { path: 'pages/alpha.md' },
    provider: withLocated,
    evidence: [{ uri: URI_A, text: EVIDENCE_TEXT }],
    corpusRoot: fixture,
  });
  assert.deepEqual(located.claims, [{
    uri: URI_A, quote: 'The gateway accepts two source shapes', page: 'pages/alpha.md',
  }]);
  assert.deepEqual(located.refusals, []);

  const ghost = 'a claim that does not appear anywhere in the source';
  const withGhost = createLlmProvider(modelConfig(), {
    fetchImpl: mockFetch(chatResponse(JSON.stringify(story({ sections: [{ title: 'Overview', statements: [{ uri: URI_A, quote: ghost }] }] })))),
    prompts,
  });
  const refused = await renderPage({
    planPage: { path: 'pages/alpha.md' },
    provider: withGhost,
    evidence: [{ uri: URI_A, text: EVIDENCE_TEXT }],
    corpusRoot: fixture,
  });
  assert.equal(refused.claims.length, 0);
  assert.equal(refused.refusals.length, 1);
  assert.match(refused.refusals[0].reason, /quote cannot be located/);
  assert.ok(!refused.markdown.includes(ghost));
});

// ---- Phase 3: CLI explicit selection ---------------------------------------

test('phase 3: default and --provider deterministic stay byte-identical', async (t) => {
  const first = await tempCorpus(t);
  const plain = run([
    'generate', '--wiki', first.wiki, '--corpus-root', first.corpus, '--run-id', 'run-llm-wi1',
  ]);
  assert.equal(plain.status, 0, plain.stderr);

  const second = await tempCorpus(t);
  const explicit = run([
    'generate', '--wiki', second.wiki, '--corpus-root', second.corpus,
    '--run-id', 'run-llm-wi1', '--provider', 'deterministic',
  ]);
  assert.equal(explicit.status, 0, explicit.stderr);
  assert.deepEqual(await snapshot(second.wiki), await snapshot(first.wiki));
});

test('phase 3: llm selection refuses missing config or prompt files with exit 2', async (t) => {
  const { corpus, wiki } = await tempCorpus(t);
  const missingConfig = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--provider', 'llm', '--config', path.join(corpus, 'absent.yaml'),
  ]);
  assert.equal(missingConfig.status, 2);
  assert.match(missingConfig.stderr, /--provider llm requires config file/);

  const dir = await mkdtemp(path.join(tmpdir(), 'wg-llm-refuse-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const configPath = path.join(dir, 'config.yaml');
  await writeFile(configPath, [
    'models:',
    '  narrator:',
    '    adapter: openai-compat',
    '    endpoint: ${OMLX_URL:-http://127.0.0.1:8091}',
    '    model: test-model',
    'prompts:',
    '  dir: prompts',
    '',
  ].join('\n'), 'utf8');
  const missingPrompts = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus,
    '--provider', 'llm', '--config', configPath,
  ]);
  assert.equal(missingPrompts.status, 2);
  assert.match(missingPrompts.stderr, /prompt file missing/);

  const unsupported = run([
    'generate', '--wiki', wiki, '--corpus-root', corpus, '--provider', 'bogus',
  ]);
  assert.equal(unsupported.status, 2);
  assert.match(unsupported.stderr, /unsupported provider bogus/);
});

// ---- Phase 4: bounded transient retry (WI4) ---------------------------------

test('phase 4: retry scope is exactly the two transient transport codes', () => {
  assert.equal(MAX_LLM_ATTEMPTS, 2);
  assert.deepEqual([...RETRYABLE_LLM_CODES].sort(), ['LLM_CONN', 'LLM_TIMEOUT']);
  const row = buildRetryCostRow({ model: 'unit-model' }, { library: 'lib', runId: 'run-1' }, 1, 5);
  assert.deepEqual(Object.keys(row), WIKI_COST_FIELDS, 'retry row keeps the cost-ledger contract');
  assert.equal(row.outcome, 'error');
  assert.equal(row.library, 'lib');
  assert.equal(row.stage, 'llm-retry');
});

test('phase 4: fail-once transient error retries and succeeds with one telemetry row', async () => {
  const prompts = await loadPrompts();
  let calls = 0;
  const rows = [];
  const timeoutError = Object.assign(new Error('aborted'), { name: 'TimeoutError' });
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw timeoutError;
    return mockFetch(chatResponse(JSON.stringify(story())))();
  };
  const provider = createLlmProvider(modelConfig(), {
    fetchImpl,
    prompts,
    onRetry: (row) => rows.push(row),
    retryTelemetry: { library: 'retry-lib', runId: 'retry-run' },
  });
  assert.deepEqual(await provider.provide({}), story());
  assert.equal(calls, 2);
  assert.equal(rows.length, 1);
  assert.deepEqual(Object.keys(rows[0]), WIKI_COST_FIELDS);
});

test('phase 4: fail-twice keeps the final transient code and stops at two attempts', async () => {
  const prompts = await loadPrompts();
  let calls = 0;
  const rows = [];
  const fetchImpl = async () => {
    calls += 1;
    if (calls === 1) throw Object.assign(new Error('aborted'), { name: 'TimeoutError' });
    throw new Error('ECONNREFUSED');
  };
  const provider = createLlmProvider(modelConfig(), { fetchImpl, prompts, onRetry: (row) => rows.push(row) });
  await assert.rejects(
    () => provider.provide({}),
    (error) => error instanceof LlmProviderError && error.code === 'LLM_CONN',
  );
  assert.equal(calls, 2);
  assert.equal(rows.length, 1);

  let timeoutCalls = 0;
  const alwaysTimeout = createLlmProvider(modelConfig(), {
    fetchImpl: async () => {
      timeoutCalls += 1;
      throw Object.assign(new Error('aborted'), { name: 'AbortError' });
    },
    prompts,
  });
  await assert.rejects(() => alwaysTimeout.provide({}), (error) => error.code === 'LLM_TIMEOUT');
  assert.equal(timeoutCalls, 2);
});

test('phase 4: protocol, JSON, narrative and HTTP errors are never retried', async () => {
  const prompts = await loadPrompts();
  const cases = [
    [mockFetch(chatResponse('{malformed')), 'LLM_BAD_JSON'],
    [mockFetch('not json'), 'LLM_PROTOCOL'],
    [mockFetch(chatResponse(JSON.stringify({ lead: 'x', sections: [] }))), 'LLM_INVALID_NARRATIVE'],
    [mockFetch('upstream error', { status: 500 }), 'LLM_HTTP'],
  ];
  for (const [fetchImpl, code] of cases) {
    let calls = 0;
    const rows = [];
    const wrapped = async (...args) => { calls += 1; return fetchImpl(...args); };
    const provider = createLlmProvider(modelConfig(), { fetchImpl: wrapped, prompts, onRetry: (row) => rows.push(row) });
    await assert.rejects(() => provider.provide({}), (error) => error.code === code, code);
    assert.equal(calls, 1, `${code} must not be retried`);
    assert.equal(rows.length, 0, `${code} must not emit a retry row`);
  }
});
