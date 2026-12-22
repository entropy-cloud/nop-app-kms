// Offline tests for the validation-corpus fetch/verify CLI.
//
// Every source is served by a local node:http server over in-memory bytes; no
// test reaches the external network. The CLI's test-only allowInsecureLoopback
// option is what permits plain HTTP against 127.0.0.1 here.
import assert from 'node:assert/strict';
import http from 'node:http';
import { access, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import test from 'node:test';

import { dump } from 'js-yaml';

import { runCorpus } from './fetch.mjs';

const REVISION = 'test-rev';
const BODY = Buffer.from('in-memory corpus bytes');

async function makeRoot(t) {
  const root = await mkdtemp(join(tmpdir(), 'corpus-office-test-'));
  t.after(() => rm(root, { recursive: true, force: true }));
  return root;
}

/** routes: { '/path': (req, res) => void } */
async function startServer(t, routes) {
  const hits = new Map();
  const server = http.createServer((req, res) => {
    const path = new URL(req.url, 'http://127.0.0.1').pathname;
    hits.set(path, (hits.get(path) ?? 0) + 1);
    const route = routes[path];
    if (!route) {
      res.writeHead(404);
      res.end('not found');
      return;
    }
    route(req, res);
  });
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  const base = `http://127.0.0.1:${server.address().port}`;
  t.after(async () => {
    server.closeAllConnections?.();
    await new Promise((resolve) => server.close(resolve));
  });
  return { base, hits };
}

function entry(overrides = {}) {
  return {
    id: 'a',
    format: 'docx',
    family: 'ooxml',
    revision: REVISION,
    license: 'Apache-2.0',
    sourcePath: 'a.docx',
    maxBytes: 262144,
    fixture: false,
    ...overrides,
  };
}

async function writeCorpus(root, { corpusMaxBytes = 1024 * 1024, sources }) {
  await writeFile(join(root, 'corpus.yaml'), dump({ corpusMaxBytes, sources }));
}

async function writeLock(root, lock = {}) {
  await writeFile(join(root, 'corpus.lock.json'), JSON.stringify({ lockVersion: 1, sources: {}, fixtures: {}, ...lock }, null, 2));
}

async function run(root, command, extra = {}) {
  const lines = [];
  const result = await runCorpus({
    root,
    command,
    retryDelayMs: 1,
    allowInsecureLoopback: true,
    log: (line) => lines.push(line),
    ...extra,
  });
  return { ...result, lines, text: lines.join('\n') };
}

const serve = (body) => (req, res) => {
  res.writeHead(200, { 'content-type': 'application/octet-stream' });
  res.end(body);
};

const codes = (result) => result.failures.map((item) => item.code);

async function exists(path) {
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

test('first fetch downloads the entry and writes it under downloads/<format>/', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 0);
  assert.deepEqual(await readFile(join(root, 'downloads', 'docx', 'a.docx')), BODY);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 1);
});

test('cached fetch skips a file that already verifies', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const second = await run(root, 'fetch');

  assert.equal(second.code, 0);
  assert.match(second.text, /skip docx\/a/);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 1);
});

test('--check reports a tampered download as hash-mismatch', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });
  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  await writeFile(join(root, 'downloads', 'docx', 'a.docx'), 'tampered');

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('hash-mismatch'));
});

test('an oversize entry fails with too-large and leaves no partial file', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(Buffer.alloc(32, 1)) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx`, maxBytes: 8 })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['too-large']);
  assert.equal(await exists(join(root, 'downloads', 'docx', 'a.docx')), false);
});

test('the corpus cap fails with corpus-too-large while the first entry stays intact', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, {
    [`/${REVISION}/a.docx`]: serve(Buffer.alloc(8, 1)),
    [`/${REVISION}/b.docx`]: serve(Buffer.alloc(8, 2)),
  });
  await writeCorpus(root, {
    corpusMaxBytes: 10,
    sources: [
      entry({ id: 'a', url: `${server.base}/${REVISION}/a.docx`, maxBytes: 100 }),
      entry({ id: 'b', url: `${server.base}/${REVISION}/b.docx`, maxBytes: 100 }),
    ],
  });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('corpus-too-large'));
  assert.equal(await exists(join(root, 'downloads', 'docx', 'a.docx')), true);
  assert.equal(await exists(join(root, 'downloads', 'docx', 'b.docx')), false);
});

test('404 fails with http-status and is not retried', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, {});
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/missing.docx` })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['http-status']);
  assert.equal(server.hits.get(`/${REVISION}/missing.docx`), 1);
});

test('a transient 500 is retried and then succeeds', async (t) => {
  const root = await makeRoot(t);
  let calls = 0;
  const server = await startServer(t, {
    [`/${REVISION}/a.docx`]: (req, res) => {
      calls += 1;
      if (calls === 1) {
        res.writeHead(500);
        res.end('boom');
        return;
      }
      res.writeHead(200);
      res.end(BODY);
    },
  });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 0);
  assert.equal(calls, 2);
  assert.deepEqual(await readFile(join(root, 'downloads', 'docx', 'a.docx')), BODY);
});

test('retry exhaustion reports http-status after retries + 1 attempts', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, {
    [`/${REVISION}/a.docx`]: (req, res) => {
      res.writeHead(503);
      res.end('unavailable');
    },
  });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });

  const result = await run(root, 'fetch', { retries: 3 });

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['http-status']);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 4);
});

test('an invalid manifest is rejected with manifest-invalid', async (t) => {
  const root = await makeRoot(t);
  await writeFile(join(root, 'corpus.yaml'), dump({ corpusMaxBytes: 100, sources: [entry({ url: `https://example.com/${REVISION}/a.docx` })], unexpected: true }));

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
});

test('an invalid lock is treated as missing-lock', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: [entry({ url: `https://example.com/${REVISION}/a.docx` })] });
  await writeFile(join(root, 'corpus.lock.json'), '{not json');

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-lock']);
});

test('a source without a license fails with missing-license', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  const source = entry({ url: `${server.base}/${REVISION}/a.docx` });
  delete source.license;
  await writeCorpus(root, { sources: [source] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-license']);
});

test('a fixture without a NOTICE entry fails check; adding it passes', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx`, fixture: true })] });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  const withoutNotice = await run(root, 'check');

  assert.equal(withoutNotice.code, 1);
  assert.ok(codes(withoutNotice).includes('missing-notice'));

  await writeFile(join(root, 'NOTICE.md'), `- a: ${server.base}/${REVISION}/a.docx @ ${REVISION} (Apache-2.0)\n`);
  const withNotice = await run(root, 'check');

  assert.equal(withNotice.code, 0);
  assert.deepEqual(await readFile(join(root, 'fixtures', 'docx', 'a.docx')), BODY);
});

test('a traversal id is refused with manifest-invalid', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: [entry({ id: '../x', url: `https://example.com/${REVISION}/a.docx` })] });

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
});

test('a non-HTTPS URL is rejected even with the loopback option', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: [entry({ url: `http://example.com/${REVISION}/a.docx` })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
  assert.equal(result.failures[0].detail, 'insecure-url');
});

test('an HTTPS-to-HTTP redirect is rejected', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, {
    [`/${REVISION}/a.docx`]: (req, res) => {
      res.writeHead(302, { location: `http://example.com/${REVISION}/a.docx` });
      res.end();
    },
  });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
  assert.equal(result.failures[0].detail, 'insecure-redirect');
});

test('check fails closed when a download is missing', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: [entry({ url: `https://example.com/${REVISION}/a.docx` })] });
  await writeLock(root, { sources: { 'docx/a': { bytes: BODY.length, sha256: '0'.repeat(64) } } });

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('missing-source'));
});

test('record-hash never re-pins a tampered file over the reviewed lock', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY) });
  await writeCorpus(root, { sources: [entry({ url: `${server.base}/${REVISION}/a.docx` })] });
  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const reviewed = await readFile(join(root, 'corpus.lock.json'), 'utf8');
  await writeFile(join(root, 'downloads', 'docx', 'a.docx'), 'tampered');

  const result = await run(root, 'record-hash');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('hash-mismatch'));
  assert.equal(await readFile(join(root, 'corpus.lock.json'), 'utf8'), reviewed);
});

test('report exits 1 for a short format and 0 for a complete corpus', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, {
    [`/${REVISION}/a.docx`]: serve(BODY),
    [`/${REVISION}/b.docx`]: serve(Buffer.from('second entry')),
  });
  await writeCorpus(root, {
    sources: [
      entry({ id: 'a', url: `${server.base}/${REVISION}/a.docx`, fixture: true }),
      entry({ id: 'b', url: `${server.base}/${REVISION}/b.docx` }),
    ],
  });
  await run(root, 'fetch');
  await run(root, 'record-hash');
  await run(root, 'fetch-fixtures');
  await writeFile(join(root, 'NOTICE.md'), '- a: fixture notice\n');

  const complete = await run(root, 'report');
  assert.equal(complete.code, 0);
  assert.match(complete.text, /docx 2 1 /);

  await rm(join(root, 'downloads', 'docx', 'b.docx'));
  const short = await run(root, 'report');
  assert.equal(short.code, 1);
  assert.match(short.text, /SHORT/);
});
