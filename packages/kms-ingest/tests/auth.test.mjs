// tests/auth.test.mjs — the token model: header parsing edges, constant-time
// gate resolution from environment references, and the no-leak rule.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { createAuthGate, parseCredential } from '../src/auth.mjs';
import { AUTH_SCOPES } from '../src/contract.mjs';
import { ConfigError, loadConfig } from '../src/config.mjs';
import { createLogger } from '../src/log.mjs';

const TOKEN = 'sekret-token-value';
const OTHER = 'other-token-value';

function baseConfig(auth = {}) {
  const { config } = loadConfig({ env: {} });
  return { ...config, auth: { ...config.auth, ...auth } };
}

function oneTokenConfig(overrides = {}) {
  return baseConfig({
    required: true,
    tokens: [
      { id: 'operator', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: [...AUTH_SCOPES] },
    ],
    ...overrides,
  });
}

function isHttpError(code, status) {
  return (error) => {
    assert.equal(error.name, 'HttpError');
    assert.equal(error.code, code);
    assert.equal(error.status, status);
    return true;
  };
}

test('no credential is a 401 with the bearer challenge', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.throws(
    () => gate.authenticate({ headers: {} }),
    (error) => {
      assert.equal(error.code, 'unauthorized');
      assert.equal(error.status, 401);
      assert.deepEqual(error.headers, { 'WWW-Authenticate': 'Bearer realm="pdf-pipeline"' });
      return true;
    },
  );
});

test('bearer scheme is case-insensitive and surrounding whitespace is trimmed', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  for (const authorization of [
    `Bearer ${TOKEN}`,
    `bearer ${TOKEN}`,
    `BeArEr ${TOKEN}`,
    `  Bearer    ${TOKEN}   `,
  ]) {
    assert.deepEqual(gate.authenticate({ headers: { authorization } }), {
      id: 'operator',
      scopes: [...AUTH_SCOPES],
    });
  }
});

test('malformed and empty bearer credentials are 401', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  for (const authorization of ['Bearer', 'Bearer   ', 'Basic abc', '']) {
    assert.throws(() => gate.authenticate({ headers: { authorization } }), isHttpError('unauthorized', 401));
  }
});

test('a wrong token is 401 and never appears in the error', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.throws(
    () => gate.authenticate({ headers: { authorization: `Bearer ${OTHER}` } }),
    (error) => {
      assert.equal(error.code, 'unauthorized');
      assert.equal(JSON.stringify({ message: error.message, details: error.details }).includes(OTHER), false);
      return true;
    },
  );
});

test('X-Api-Key is accepted alone', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.equal(gate.authenticate({ headers: { 'x-api-key': TOKEN } }).id, 'operator');
  assert.equal(gate.authenticate({ headers: { 'X-Api-Key': ` ${TOKEN} ` } }).id, 'operator');
});

test('conflicting Authorization and X-Api-Key values are a 400', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.throws(
    () =>
      gate.authenticate({
        headers: { authorization: `Bearer ${TOKEN}`, 'x-api-key': OTHER },
      }),
    (error) => {
      assert.equal(error.code, 'bad-request');
      assert.equal(error.status, 400);
      assert.deepEqual(error.details, { reason: 'conflicting-credentials' });
      return true;
    },
  );
});

test('identical Authorization and X-Api-Key values are one credential', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.equal(
    gate.authenticate({ headers: { authorization: `Bearer ${TOKEN}`, 'x-api-key': TOKEN } }).id,
    'operator',
  );
});

test('array headers are accepted only when all values are identical', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.equal(
    gate.authenticate({ headers: { authorization: [`Bearer ${TOKEN}`, `Bearer ${TOKEN}`] } }).id,
    'operator',
  );
  for (const headers of [
    { authorization: [`Bearer ${TOKEN}`, `Bearer ${OTHER}`] },
    { 'x-api-key': [TOKEN, OTHER] },
  ]) {
    assert.throws(
      () => gate.authenticate({ headers }),
      (error) => {
        assert.equal(error.code, 'bad-request');
        assert.deepEqual(error.details, { reason: 'duplicate-credentials' });
        return true;
      },
    );
  }
});

test('the gate returns exactly the scopes a token carries', { timeout: 20000 }, () => {
  const config = oneTokenConfig({
    tokens: [
      { id: 'reader', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'] },
      { id: 'admin', tokenEnv: 'PDF_PIPELINE_TOKEN_PREVIOUS', scopes: ['queue:admin', 'jobs:write'] },
    ],
  });
  const gate = createAuthGate({
    config,
    env: { PDF_PIPELINE_TOKEN: TOKEN, PDF_PIPELINE_TOKEN_PREVIOUS: OTHER },
  });
  assert.equal(gate.tokenCount, 2);
  assert.deepEqual(gate.authenticate({ headers: { authorization: `Bearer ${TOKEN}` } }), {
    id: 'reader',
    scopes: ['jobs:read'],
  });
  assert.deepEqual(gate.authenticate({ headers: { authorization: `Bearer ${OTHER}` } }), {
    id: 'admin',
    scopes: ['queue:admin', 'jobs:write'],
  });
  assert.equal(gate.required, true);
  assert.deepEqual(gate.scopes, [...AUTH_SCOPES]);
});

test('required:false ignores any presented credential', { timeout: 20000 }, () => {
  const gate = createAuthGate({
    config: oneTokenConfig({ required: false }),
    env: { PDF_PIPELINE_TOKEN: TOKEN },
  });
  for (const headers of [
    {},
    { authorization: 'Bearer garbage' },
    { authorization: 'Basic abc' },
    { authorization: [`Bearer ${TOKEN}`, 'Bearer other'] },
  ]) {
    assert.deepEqual(gate.authenticate({ headers }), {
      id: 'anonymous',
      scopes: [...AUTH_SCOPES],
    });
  }
});

test('duplicate resolved digests are a ConfigError', { timeout: 20000 }, () => {
  const config = oneTokenConfig({
    tokens: [
      { id: 'operator', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'] },
      { id: 'previous', tokenEnv: 'PDF_PIPELINE_TOKEN_PREVIOUS', scopes: ['jobs:read'] },
    ],
  });
  assert.throws(
    () =>
      createAuthGate({
        config,
        env: { PDF_PIPELINE_TOKEN: TOKEN, PDF_PIPELINE_TOKEN_PREVIOUS: TOKEN },
      }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.field, 'auth.tokens');
      return true;
    },
  );
});

test('duplicate ids, duplicate tokenEnv and unknown entry keys are ConfigErrors', { timeout: 20000 }, () => {
  const cases = [
    {
      tokens: [
        { id: 'same', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'] },
        { id: 'same', tokenEnv: 'PDF_PIPELINE_TOKEN_PREVIOUS', scopes: ['jobs:read'] },
      ],
      field: 'auth.tokens[1].id',
    },
    {
      tokens: [
        { id: 'a', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'] },
        { id: 'b', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'] },
      ],
      field: 'auth.tokens[1].tokenEnv',
    },
    {
      tokens: [{ id: 'a', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read'], extra: true }],
      field: 'auth.tokens[0].extra',
    },
    {
      tokens: [{ id: 'a', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['jobs:read', 'jobs:read'] }],
      field: 'auth.tokens[0].scopes',
    },
    {
      tokens: [{ id: 'a', tokenEnv: 'ACME_SECRET', scopes: ['jobs:read'] }],
      field: 'auth.tokens[0].tokenEnv',
    },
    {
      tokens: [{ id: 'a', tokenEnv: 'PDF_PIPELINE_TOKEN', scopes: ['nope'] }],
      field: 'auth.tokens[0].scopes',
    },
  ];
  for (const { tokens, field } of cases) {
    assert.throws(
      () => createAuthGate({ config: oneTokenConfig({ tokens }), env: {} }),
      (error) => {
        assert.ok(error instanceof ConfigError, field);
        assert.equal(error.field, field);
        return true;
      },
    );
  }
});

test('an absent or empty token env is skipped, never hashed as an empty secret', { timeout: 20000 }, () => {
  for (const env of [{}, { PDF_PIPELINE_TOKEN: '' }, { PDF_PIPELINE_TOKEN: '   ' }]) {
    const gate = createAuthGate({ config: oneTokenConfig({ required: false }), env });
    assert.equal(gate.tokenCount, 0);
    assert.deepEqual(gate.secrets, []);
    assert.deepEqual(gate.authenticate({ headers: { authorization: 'Bearer ' } }), {
      id: 'anonymous',
      scopes: [...AUTH_SCOPES],
    });
  }
  // An empty presented credential never authenticates even if the gate is required.
  const required = createAuthGate({
    config: oneTokenConfig(),
    env: { PDF_PIPELINE_TOKEN: 'real-token' },
  });
  assert.throws(
    () => required.authenticate({ headers: { authorization: 'Bearer ' } }),
    isHttpError('unauthorized', 401),
  );
});

test('required with zero resolved tokens is a ConfigError', { timeout: 20000 }, () => {
  assert.throws(
    () => createAuthGate({ config: oneTokenConfig(), env: {} }),
    (error) => {
      assert.ok(error instanceof ConfigError);
      assert.equal(error.field, 'auth.tokens');
      assert.match(error.message, /auth\.required needs at least one resolved token/);
      return true;
    },
  );
});

test('a token value never reaches an error message or a captured log line', { timeout: 20000 }, () => {
  const gate = createAuthGate({ config: oneTokenConfig(), env: { PDF_PIPELINE_TOKEN: TOKEN } });
  assert.deepEqual(gate.secrets, [TOKEN]);

  const captured = [];
  const stderr = {
    write(text) {
      captured.push(String(text));
      return true;
    },
  };
  const log = createLogger({ secrets: gate.secrets, stderr, now: () => 1700000000000 });

  let error = null;
  try {
    gate.authenticate({ headers: { authorization: `Bearer ${OTHER}` } });
  } catch (thrown) {
    error = thrown;
    log.error({ event: 'auth.failed', message: 'invalid credential', requestId: 'req_1234' });
  }
  // Even a line that accidentally carries a configured secret is redacted.
  log.error({ event: 'auth.debug', message: `configured ${TOKEN}` });
  assert.ok(error);
  assert.equal(`${error.message} ${JSON.stringify(error.details ?? {})}`.includes(OTHER), false);
  assert.equal(captured.join('').includes(TOKEN), false);
  assert.ok(captured.join('').includes('[redacted]'));
});

test('parseCredential is the single header reader', { timeout: 20000 }, () => {
  assert.equal(parseCredential({ authorization: 'Bearer abc' }), 'abc');
  assert.equal(parseCredential({ 'x-api-key': 'abc' }), 'abc');
  assert.throws(() => parseCredential({}), isHttpError('unauthorized', 401));
});
