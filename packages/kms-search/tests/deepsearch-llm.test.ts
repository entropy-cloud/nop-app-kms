// tests/deepsearch-llm.test.ts — deepsearch LLM client (WI-DS1): OpenAI-compat chat,
// single provably-unaccepted retry, timeout/abort mapping, redirect block, boot probe.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { LlmError } from '../src/deepsearch/llm.ts';
import { createLlmClient, probeLlm } from '../src/deepsearch/llm.ts';

const baseConfig = (over: any = {}) => ({
  deepsearch: {
    provider: {
      adapter: 'openai-compat',
      'base-url': 'http://127.0.0.1:8091',
      model: 'mock-model',
      'api-key': '',
      'allow-remote-endpoint': false,
      params: { temperature: 0.2, max_tokens: 256 },
      'timeout-ms': 500,
      ...over,
    },
  },
});

const okEndpoint = () => (url: string, init: any) => {
  const body = JSON.parse(init.body);
  return new Response(
    JSON.stringify({ choices: [{ message: { content: `echo:${body.messages.at(-1).content}` } }] }),
    { status: 200 },
  );
};

void test('llm client: happy path reports text and char accounting, bearer key when set', async () => {
  let seen: any = null;
  const client = createLlmClient(baseConfig({ 'api-key': 'sekret' }), {
    fetchImpl: (url: string, init: any) => {
      seen = { url, headers: init.headers, body: JSON.parse(init.body) };
      return okEndpoint()(url, init);
    },
  });
  const out = await client.complete([{ role: 'user', content: 'hello' }]);
  assert.equal(out.text, 'echo:hello');
  assert.equal(out.promptChars, 5);
  assert.equal(out.outputChars, 'echo:hello'.length);
  assert.equal(seen.url, 'http://127.0.0.1:8091/v1/chat/completions');
  assert.equal(seen.headers.authorization, 'Bearer sekret');
  assert.equal(seen.body.model, 'mock-model');
});

void test('llm client: empty model is a config error before any fetch', async () => {
  const client = createLlmClient(baseConfig({ model: '' }), { fetchImpl: okEndpoint() });
  await assert.rejects(
    () => client.complete([{ role: 'user', content: 'x' }]),
    (e: LlmError) => {
      assert.equal(e.kind, 'config');
      return true;
    },
  );
});

void test('llm client: http 500 with body surfaces once, never retried', async () => {
  let calls = 0;
  const client = createLlmClient(baseConfig(), {
    fetchImpl: () => {
      calls += 1;
      return new Response(JSON.stringify({ error: 'nope' }), { status: 500 });
    },
  });
  await assert.rejects(
    () => client.complete([{ role: 'user', content: 'x' }]),
    (e: LlmError) => {
      assert.equal(e.kind, 'http');
      assert.equal(e.status, 500);
      return true;
    },
  );
  assert.equal(calls, 1, '5xx with a body is not provably-unaccepted -> no retry');
});

void test('llm client: transport failure retries exactly once, then throws', async () => {
  let calls = 0;
  const client = createLlmClient(baseConfig(), {
    fetchImpl: () => {
      calls += 1;
      throw new TypeError('fetch failed: ECONNREFUSED');
    },
  });
  await assert.rejects(
    () => client.complete([{ role: 'user', content: 'x' }]),
    (e: LlmError) => {
      assert.equal(e.kind, 'transport');
      return true;
    },
  );
  assert.equal(calls, 2, 'at most one transport-level retry (design guardrail 3)');
});

void test('llm client: timeout maps to kind=timeout and is NOT retried', async () => {
  // AbortSignal.timeout uses an unref'ed timer in Node 22, and the client clamps
  // the provider timeout to >=1000ms. Without a longer ref'ed handle the test runner
  // sees an empty event loop before abort fires and cancels all following tests.
  const keepAlive = setTimeout(() => {}, 5000);
  try {
    for (let i = 0; i < 3; i += 1) {
      let calls = 0;
      const client = createLlmClient(baseConfig({ 'timeout-ms': 40 }), {
        fetchImpl: (_url: string, init: any) =>
          new Promise((_resolve, reject) => {
            init.signal.addEventListener('abort', () => {
              calls += 1;
              const e = new Error('The operation was aborted due to timeout');
              (e as any).name = 'TimeoutError';
              reject(e);
            });
          }),
      });
      await assert.rejects(
        () => client.complete([{ role: 'user', content: 'x' }]),
        (e: LlmError) => {
          assert.equal(e.kind, 'timeout');
          return true;
        },
      );
      assert.equal(calls, 1, 'timeout is never blindly resent from the client');
    }
  } finally {
    clearTimeout(keepAlive);
  }
});

void test('llm client: caller abort maps to kind=aborted', async () => {
  const controller = new AbortController();
  const client = createLlmClient(baseConfig(), {
    fetchImpl: (_url: string, init: any) =>
      new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () => {
          const e = new Error('This operation was aborted');
          (e as any).name = 'AbortError';
          reject(e);
        });
      }),
  });
  const pending = client.complete([{ role: 'user', content: 'x' }], { signal: controller.signal });
  setTimeout(() => {
    controller.abort();
  }, 10);
  await assert.rejects(
    () => pending,
    (e: LlmError) => e.kind === 'aborted',
  );
});

void test('llm client: a redirect response is a failure, never followed', async () => {
  const client = createLlmClient(baseConfig(), {
    fetchImpl: () => new Response(null, { status: 302, headers: { location: 'http://evil/' } }),
  });
  await assert.rejects(
    () => client.complete([{ role: 'user', content: 'x' }]),
    (e: LlmError) => {
      assert.equal(e.kind, 'http');
      assert.match(e.message, /redirect/);
      return true;
    },
  );
});

void test('llm client: malformed success payload is a shape error', async () => {
  const client = createLlmClient(baseConfig(), {
    fetchImpl: () => new Response(JSON.stringify({ choices: [] }), { status: 200 }),
  });
  await assert.rejects(
    () => client.complete([{ role: 'user', content: 'x' }]),
    (e: LlmError) => e.kind === 'shape',
  );
});

void test('probeLlm: no model configured fails fast with a reason, no round trip', async () => {
  const result = await probeLlm(
    baseConfig({ model: '' }),
    createLlmClient(baseConfig({ model: '' }), { fetchImpl: okEndpoint() }),
  );
  assert.equal(result.ok, false);
  assert.match(result.reason!, /no model configured/);
  assert.equal(result.ms, 0);
});

void test('probeLlm: one real round trip through the client decides availability', async () => {
  const ok = await probeLlm(
    baseConfig(),
    createLlmClient(baseConfig(), { fetchImpl: okEndpoint() }),
  );
  assert.equal(ok.ok, true);
  assert.equal(ok.model, 'mock-model');
  const dead = await probeLlm(
    baseConfig(),
    createLlmClient(baseConfig(), { fetchImpl: () => new Response('x', { status: 404 }) }),
  );
  assert.equal(dead.ok, false);
  assert.match(dead.reason!, /404/);
});
