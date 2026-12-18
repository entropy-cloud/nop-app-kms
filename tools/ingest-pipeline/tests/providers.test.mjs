// tests/providers.test.mjs — adapter contract tests with injected fake fetch (offline).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { makeProvider, makeProviders, registerProvider, ProviderError, isRetryable } from '../src/core/providers.mjs';
import { startluxProvider } from '../src/providers/startlux.mjs';
import { systemoneProvider } from '../src/providers/systemone.mjs';
import { openaiCompatProvider } from '../src/providers/openai-compat.mjs';

function fakeFetch(handler) {
  return async (url, init) => handler(url, JSON.parse(init.body), init);
}

test('startlux adapter: posts request object to /v1/systemone and returns parsed answers', async () => {
  const seen = {};
  const fetchImpl = fakeFetch(async (url, body) => {
    seen.url = url;
    seen.body = body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ answers: { q_class: { choice: 'A', confidence: 0.9 } } }) };
  });
  const p = startluxProvider({ endpoint: 'http://127.0.0.1:8090', 'timeout-ms': 1000 }, {
    fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson,
  });
  const res = await p.decide({ state: 'x', questions: {} });
  assert.equal(seen.url, 'http://127.0.0.1:8090/v1/systemone');
  assert.equal(seen.body.state, 'x');
  assert.equal(res.answers.q_class.choice, 'A');
});

test('startlux adapter: does NOT inject a model field into the request body', async () => {
  const seen = {};
  const fetchImpl = fakeFetch(async (url, body) => {
    seen.body = body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ answers: {} }) };
  });
  const p = startluxProvider({ endpoint: 'http://127.0.0.1:8090', model: 'StartLux-Decision-v1.1' }, {
    fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson,
  });
  await p.decide({ state: 'x', questions: { q: {} } });
  assert.equal(seen.body.model, undefined, 'startlux sends the body verbatim, no model');
});

test('systemone adapter: posts to /v1/systemone with injected model, forwards body, no mutation, token header, parsed answers', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-sysone-'));
  const saved = {};
  for (const name of ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'STARTLUX_API_KEY', 'NOP_LLM_TOKEN_FILE']) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  try {
    const file = path.join(dir, 'token');
    writeFileSync(file, 'decision-token\nignored\n');
    process.env.NOP_LLM_TOKEN_FILE = file;

    const seen = {};
    const fetchImpl = fakeFetch(async (url, body, init) => {
      seen.url = url;
      seen.body = body;
      seen.headers = init.headers;
      return {
        ok: true, status: 200,
        text: async () => JSON.stringify({ answers: { team: { choice: 'billing', confidence: 0.87 }, urgent: { noul: 0.2 } } }),
      };
    });
    const cfg = { endpoint: 'http://127.0.0.1:8091', model: 'vllm-sr--d3-flash', 'timeout-ms': 1000 };
    const p = systemoneProvider(cfg, { fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson });
    const request = { state: '重复扣款了两次', questions: { team: { type: 'choice' } } };
    const res = await p.decide(request);

    assert.equal(p.adapter, 'systemone');
    assert.equal(seen.url, 'http://127.0.0.1:8091/v1/systemone');
    assert.equal(seen.body.model, 'vllm-sr--d3-flash', 'config model is injected on the wire');
    assert.equal(seen.body.state, request.state, 'state forwarded');
    assert.deepEqual(seen.body.questions, request.questions, 'questions forwarded');
    assert.equal(request.model, undefined, 'caller request object is not mutated');
    assert.equal(seen.headers.Authorization, 'Bearer decision-token', 'token from token file');
    assert.equal(res.answers.team.choice, 'billing');
    assert.equal(res.answers.urgent.noul, 0.2);

    // an explicit model in the request wins (config injection does not override it)
    await p.decide({ state: 'x', questions: {}, model: 'explicit-model' });
    assert.equal(seen.body.model, 'explicit-model');
  } finally {
    for (const [name, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[name];
      else process.env[name] = v;
    }
    rmSync(dir, { recursive: true, force: true });
  }
});

test('systemone adapter: maps conn/timeout/http/protocol errors like startlux', async () => {
  const http = await import('../src/core/http.mjs');
  const mk = (handler) => systemoneProvider({ endpoint: 'http://x', model: 'm', 'timeout-ms': 50 }, {
    fetchImpl: handler, requestJson: http.requestJson,
  });

  const refused = mk(async () => { throw new TypeError('fetch failed: ECONNREFUSED'); });
  await assert.rejects(refused.decide({}), (e) => e instanceof ProviderError && e.kind === 'conn');

  const timeout = mk(async () => {
    const e = new Error('The operation was aborted');
    e.name = 'TimeoutError';
    throw e;
  });
  await assert.rejects(timeout.decide({}), (e) => e instanceof ProviderError && e.kind === 'timeout');

  const e500 = mk(async () => ({ ok: false, status: 500, text: async () => 'boom' }));
  await assert.rejects(e500.decide({}), (e) => e instanceof ProviderError && e.kind === 'http' && e.status === 500);

  const badJson = mk(async () => ({ ok: true, status: 200, text: async () => '<html>' }));
  await assert.rejects(badJson.decide({}), (e) => e instanceof ProviderError && e.kind === 'protocol');

  const noAnswers = mk(async () => ({ ok: true, status: 200, text: async () => '{"foo":1}' }));
  await assert.rejects(noAnswers.decide({}), (e) => e instanceof ProviderError && e.kind === 'protocol');
});

test('openai-compat adapter: three segments assemble as system + userPrefix(tail userData)', async () => {
  const seen = {};
  const fetchImpl = fakeFetch(async (url, body) => {
    seen.url = url;
    seen.body = body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }], usage: { total_tokens: 3 } }) };
  });
  const p = openaiCompatProvider({ endpoint: 'http://127.0.0.1:8083', model: 'M1', params: { temperature: 0.2 } }, {
    fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson,
  });
  const res = await p.complete({ system: 'SYS', userPrefix: 'PREFIX', userData: 'DATA' });
  assert.equal(seen.url, 'http://127.0.0.1:8083/v1/chat/completions');
  assert.equal(seen.body.model, 'M1');
  assert.deepEqual(seen.body.messages.map((m) => m.role), ['system', 'user']);
  assert.equal(seen.body.messages[0].content, 'SYS');
  const user = seen.body.messages[1].content;
  assert.ok(user.startsWith('PREFIX\n\nDATA'), 'user message = prefix head + data tail');
  assert.equal(seen.body.temperature, 0.2);
  assert.equal(res.text, 'ok');
  assert.deepEqual(res.usage, { total_tokens: 3 });
});

test('openai-compat adapter: images extend user message into multimodal parts', async () => {
  const seen = {};
  const fetchImpl = fakeFetch(async (url, body) => {
    seen.body = body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'red' }, finish_reason: 'stop' }] }) };
  });
  const p = openaiCompatProvider({ endpoint: 'http://x', model: 'M1' }, {
    fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson,
  });
  await p.complete({
    system: 'S', userPrefix: 'P', userData: 'D',
    images: [{ dataBase64: 'QUJD', mimeType: 'image/png' }],
  });
  const parts = seen.body.messages[1].content;
  assert.equal(parts[0].type, 'text');
  assert.equal(parts[1].type, 'image_url');
  assert.equal(parts[1].image_url.url, 'data:image/png;base64,QUJD');
});

test('openai-compat adapter: chat_template_kwargs are forwarded (Qwen3 thinking suppression)', async () => {
  const seen = {};
  const fetchImpl = fakeFetch(async (url, body) => {
    seen.body = body;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' }, finish_reason: 'stop' }] }) };
  });
  const p = openaiCompatProvider({
    endpoint: 'http://x', model: 'M1',
    params: { temperature: 0.2 },
    chat_template_kwargs: { enable_thinking: false },
  }, { fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson });
  await p.complete({ system: 'S', userPrefix: 'P', userData: 'D' });
  assert.deepEqual(seen.body.chat_template_kwargs, { enable_thinking: false });
  assert.equal(seen.body.temperature, 0.2);
  // absent config -> key absent
  const p2 = openaiCompatProvider({ endpoint: 'http://x', model: 'M1' }, { fetchImpl, requestJson: (await import('../src/core/http.mjs')).requestJson });
  await p2.complete({ system: 'S', userPrefix: 'P', userData: 'D' });
  assert.equal(seen.body.chat_template_kwargs, undefined);
});

test('error semantics: conn-refused / timeout / http-500 / bad-json map to ProviderError kinds', async () => {
  const http = await import('../src/core/http.mjs');
  const mk = (handler) => startluxProvider({ endpoint: 'http://x', 'timeout-ms': 50 }, { fetchImpl: handler, requestJson: http.requestJson });

  const refused = mk(async () => { throw new TypeError('fetch failed: ECONNREFUSED'); });
  await assert.rejects(refused.decide({}), (e) => e instanceof ProviderError && e.kind === 'conn');

  const timeout = mk(async () => {
    const e = new Error('The operation was aborted');
    e.name = 'TimeoutError';
    throw e;
  });
  await assert.rejects(timeout.decide({}), (e) => e instanceof ProviderError && e.kind === 'timeout');

  const e500 = mk(async () => ({ ok: false, status: 500, text: async () => 'boom' }));
  await assert.rejects(e500.decide({}), (e) => e instanceof ProviderError && e.kind === 'http' && e.status === 500);

  const badJson = mk(async () => ({ ok: true, status: 200, text: async () => '<html>' }));
  await assert.rejects(badJson.decide({}), (e) => e instanceof ProviderError && e.kind === 'protocol');
});

test('registry: unknown adapter fails with registered names; custom adapters can register', async () => {
  assert.throws(() => makeProvider({ adapter: 'nope', endpoint: 'x', model: 'm' }), /unknown provider adapter/);
  registerProvider('fake-test', (cfg) => ({ adapter: 'fake-test', async decide() { return { answers: {} }; } }));
  const p = makeProvider({ adapter: 'fake-test', endpoint: 'x', model: 'm' });
  assert.deepEqual(await p.decide({}), { answers: {} });
});

test('makeProviders builds one provider per configured role', async () => {
  const http = await import('../src/core/http.mjs');
  const roles = makeProviders({
    models: {
      classifier: { adapter: 'startlux', endpoint: 'http://a', model: 'C' },
      summarizer: { adapter: 'openai-compat', endpoint: 'http://b', model: 'S' },
    },
  }, { fetchImpl: async () => ({ ok: true, status: 200, text: async () => '{}' }) });
  assert.equal(roles.classifier.adapter, 'startlux');
  assert.equal(roles.summarizer.adapter, 'openai-compat');
  void http;
});

test('isRetryable: conn/timeout/http are retryable, protocol is not', () => {
  assert.ok(isRetryable(new ProviderError('conn', 'x')));
  assert.ok(isRetryable(new ProviderError('timeout', 'x')));
  assert.ok(isRetryable(new ProviderError('http', 'x')));
  assert.equal(isRetryable(new ProviderError('protocol', 'x')), false);
});

test('lan token: Authorization comes from config api-key, then env, then token file', async (t) => {
  const http = await import('../src/core/http.mjs');
  const dir = mkdtempSync(path.join(tmpdir(), 'ap-token-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  // pin the environment: no ambient token must leak into these assertions
  const saved = {};
  for (const name of ['NOP_LLM_TOKEN', 'OMLX_API_KEY', 'STARTLUX_API_KEY', 'NOP_LLM_TOKEN_FILE']) {
    saved[name] = process.env[name];
    delete process.env[name];
  }
  t.after(() => {
    for (const [name, v] of Object.entries(saved)) {
      if (v === undefined) delete process.env[name];
      else process.env[name] = v;
    }
  });

  const file = path.join(dir, 'token');
  writeFileSync(file, 'file-token\nsecond-line-ignored\n');
  process.env.NOP_LLM_TOKEN_FILE = file;

  const seen = {};
  const fetchImpl = fakeFetch(async (url, body, init) => {
    seen.headers = init.headers;
    return { ok: true, status: 200, text: async () => JSON.stringify({ choices: [{ message: { content: 'ok' } }] }) };
  });
  const make = (cfg) => openaiCompatProvider({ endpoint: 'http://127.0.0.1:8091', model: 'M1', ...cfg }, {
    fetchImpl, requestJson: http.requestJson,
  });
  const call = (cfg) => make(cfg).complete({ system: 'S', userPrefix: 'P', userData: 'D' });

  await call({});
  assert.equal(seen.headers.Authorization, 'Bearer file-token', 'token file is the fallback');
  assert.equal(seen.headers['Content-Type'], 'application/json');

  await call({ 'api-key': 'cfg-token' });
  assert.equal(seen.headers.Authorization, 'Bearer cfg-token', 'config api-key wins');

  process.env.NOP_LLM_TOKEN = 'env-token';
  await call({});
  assert.equal(seen.headers.Authorization, 'Bearer env-token', 'env beats the token file');
  delete process.env.NOP_LLM_TOKEN;

  process.env.NOP_LLM_TOKEN_FILE = path.join(dir, 'missing');
  await call({});
  assert.equal(seen.headers.Authorization, undefined, 'no token file -> no auth header');

  // the implicit file token is machine-local only: never attach it to a remote endpoint
  process.env.NOP_LLM_TOKEN_FILE = file;
  await make({ endpoint: 'https://api.openai.com/v1' }).complete({ system: 'S', userPrefix: 'P', userData: 'D' });
  assert.equal(seen.headers.Authorization, undefined, 'file token never rides to a remote endpoint');

  // startlux adapter resolves the same way (it takes --api-keys-file on the server side)
  const decSeen = {};
  const decFetch = fakeFetch(async (url, body, init) => {
    decSeen.headers = init.headers;
    return { ok: true, status: 200, text: async () => JSON.stringify({ answers: {} }) };
  });
  process.env.NOP_LLM_TOKEN_FILE = file;
  await startluxProvider({ endpoint: 'http://127.0.0.1:8090' }, { fetchImpl: decFetch, requestJson: http.requestJson })
    .decide({ state: 'x', questions: {} });
  assert.equal(decSeen.headers.Authorization, 'Bearer file-token');
});
