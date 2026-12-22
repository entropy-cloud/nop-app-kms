// Offline tests for the validation-corpus fetch/verify CLI.
//
// Every source is served by a local node:http server over in-memory bytes; no
// test reaches the external network. The CLI's test-only allowInsecureLoopback
// option is what permits plain HTTP against 127.0.0.1 here. Manifests follow the
// corpus contract (two entries per format, exactly one fixture) unless a test
// deliberately breaks it.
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

/**
 * A manifest-valid pair for one format: `a` is a plain download, `b` is the
 * fixture. Per-entry overrides go in `a` / `b`.
 */
function pair({ format = 'docx', sourcePath = 'a.docx', a = {}, b = {} } = {}) {
  const ext = sourcePath.split('.').pop();
  return [
    entry({ id: 'a', format, sourcePath, url: `https://example.com/${REVISION}/a.${ext}`, ...a }),
    entry({ id: 'b', format, sourcePath, fixture: true, url: `https://example.com/${REVISION}/b.${ext}`, ...b }),
  ];
}

async function writeCorpus(root, { corpusMaxBytes = 1024 * 1024, sources }) {
  await writeFile(join(root, 'corpus.yaml'), dump({ corpusMaxBytes, sources }));
}

async function writeLock(root, lock = {}) {
  await writeFile(join(root, 'corpus.lock.json'), JSON.stringify({ lockVersion: 1, sources: {}, fixtures: {}, ...lock }, null, 2));
}

async function writeNotice(root, lines) {
  await writeFile(join(root, 'NOTICE.md'), `${lines.join('\n')}\n`);
}

/** The NOTICE line for one entry; `url`/`license` switch the provenance off. */
function noticeLine(entry, { url = true, license = true } = {}) {
  const origin = url ? entry.url : '(no url)';
  const terms = license ? entry.license : '(no license)';
  return `- \`${entry.id}\` (${entry.format}): ${origin} @ ${REVISION} · ${terms}`;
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

async function readLockFile(root) {
  return JSON.parse(await readFile(join(root, 'corpus.lock.json'), 'utf8'));
}

test('first fetch downloads the entry and writes it under downloads/<format>/', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 0);
  assert.deepEqual(await readFile(join(root, 'downloads', 'docx', 'a.docx')), BODY);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 1);
});

test('cached fetch skips a file that already verifies', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const second = await run(root, 'fetch');

  assert.equal(second.code, 0);
  assert.match(second.text, /skip docx\/a/);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 1);
});

test('--check reports a tampered download as hash-mismatch', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });
  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  await writeNotice(root, [noticeLine(sources[1])]);
  assert.equal((await run(root, 'record-hash')).code, 0);
  await writeFile(join(root, 'downloads', 'docx', 'a.docx'), 'tampered');

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('hash-mismatch'));
});

test('an oversize entry fails with too-large and leaves no partial file', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(Buffer.alloc(32, 1)), [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx`, maxBytes: 8 }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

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
    sources: pair({
      a: { url: `${server.base}/${REVISION}/a.docx`, maxBytes: 100 },
      b: { url: `${server.base}/${REVISION}/b.docx` },
    }),
  });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('corpus-too-large'));
  assert.equal(await exists(join(root, 'downloads', 'docx', 'a.docx')), true);
  assert.equal(await exists(join(root, 'downloads', 'docx', 'b.docx')), false);
});

test('404 fails with http-status and is not retried', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/missing.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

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
    [`/${REVISION}/b.docx`]: serve(BODY),
  });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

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
    [`/${REVISION}/b.docx`]: serve(BODY),
  });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

  const result = await run(root, 'fetch', { retries: 3 });

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['http-status']);
  assert.equal(server.hits.get(`/${REVISION}/a.docx`), 4);
});

test('an invalid manifest is rejected with manifest-invalid', async (t) => {
  const root = await makeRoot(t);
  await writeFile(
    join(root, 'corpus.yaml'),
    dump({ corpusMaxBytes: 100, sources: pair({ a: { url: `https://example.com/${REVISION}/a.docx` } }), unexpected: true }),
  );

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
});

test('a format with three entries is rejected as format-invariant', async (t) => {
  const root = await makeRoot(t);
  const sources = [...pair({ a: { url: `https://example.com/${REVISION}/a.docx` } }), entry({ id: 'c', url: `https://example.com/${REVISION}/c.docx` })];
  await writeCorpus(root, { sources });

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
  assert.equal(result.failures[0].detail, 'format-invariant');
});

test('a format with two fixtures is rejected as format-invariant', async (t) => {
  const root = await makeRoot(t);
  const sources = pair({ a: { fixture: true, url: `https://example.com/${REVISION}/a.docx` } });
  await writeCorpus(root, { sources });

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
  assert.equal(result.failures[0].detail, 'format-invariant');
});

test('an invalid lock is treated as missing-lock', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: pair({ a: { url: `https://example.com/${REVISION}/a.docx` } }) });
  await writeFile(join(root, 'corpus.lock.json'), '{not json');

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-lock']);
});

test('a source without a license fails with missing-license', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  delete sources[1].license;
  await writeCorpus(root, { sources });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-license']);
});

test('a fixture without a NOTICE entry fails check; adding it passes', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  const withoutNotice = await run(root, 'check');

  assert.equal(withoutNotice.code, 1);
  assert.ok(codes(withoutNotice).includes('missing-notice'));

  await writeNotice(root, [noticeLine(sources[1])]);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const withNotice = await run(root, 'check');

  assert.equal(withNotice.code, 0);
  assert.deepEqual(await readFile(join(root, 'fixtures', 'docx', 'b.docx')), BODY);
});

test('a NOTICE line missing the pinned URL fails as notice-url', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });
  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  await writeNotice(root, [noticeLine(sources[1], { url: false })]);

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-notice']);
  assert.equal(result.failures[0].detail, 'notice-url');
});

test('a NOTICE line missing the license fails as notice-license', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });
  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  await writeNotice(root, [noticeLine(sources[1], { license: false })]);

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['missing-notice']);
  assert.equal(result.failures[0].detail, 'notice-license');
});

test('record-hash leaves the fixtures section untouched when no fixture exists', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const sourcesOnly = await readLockFile(root);
  assert.deepEqual(Object.keys(sourcesOnly.sources).sort(), ['docx/a', 'docx/b']);
  assert.deepEqual(sourcesOnly.fixtures, {});

  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  const pinned = (await readLockFile(root)).fixtures['docx/b'];
  assert.ok(pinned);

  await rm(join(root, 'fixtures', 'docx', 'b.docx'));
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.deepEqual((await readLockFile(root)).fixtures['docx/b'], pinned);
});

test('the fresh-format flow is fetch, record sources, fetch fixtures, record fixtures', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });

  assert.equal((await run(root, 'fetch')).code, 0);
  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.deepEqual((await readLockFile(root)).fixtures, {});

  assert.equal((await run(root, 'fetch-fixtures')).code, 0);
  assert.deepEqual(await readFile(join(root, 'fixtures', 'docx', 'b.docx')), BODY);
  assert.deepEqual((await readLockFile(root)).fixtures, {});

  assert.equal((await run(root, 'record-hash')).code, 0);
  assert.ok((await readLockFile(root)).fixtures['docx/b']);
  await writeNotice(root, [noticeLine(sources[1])]);
  assert.equal((await run(root, 'check')).code, 0);
});

test('a traversal id is refused with manifest-invalid', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: pair({ a: { id: '../x', url: `https://example.com/${REVISION}/a.docx` } }) });

  const result = await run(root, 'list');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
});

test('a non-HTTPS URL is rejected even with the loopback option', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `http://example.com/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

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
    [`/${REVISION}/b.docx`]: serve(BODY),
  });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });

  const result = await run(root, 'fetch');

  assert.equal(result.code, 1);
  assert.deepEqual(codes(result), ['manifest-invalid']);
  assert.equal(result.failures[0].detail, 'insecure-redirect');
});

test('check fails closed when a download is missing', async (t) => {
  const root = await makeRoot(t);
  await writeCorpus(root, { sources: pair({ a: { url: `https://example.com/${REVISION}/a.docx` } }) });
  await writeLock(root, {
    sources: {
      'docx/a': { bytes: BODY.length, sha256: '0'.repeat(64) },
      'docx/b': { bytes: BODY.length, sha256: '0'.repeat(64) },
    },
  });

  const result = await run(root, 'check');

  assert.equal(result.code, 1);
  assert.ok(codes(result).includes('missing-source'));
});

test('record-hash never re-pins a tampered file over the reviewed lock', async (t) => {
  const root = await makeRoot(t);
  const server = await startServer(t, { [`/${REVISION}/a.docx`]: serve(BODY), [`/${REVISION}/b.docx`]: serve(BODY) });
  await writeCorpus(root, {
    sources: pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } }),
  });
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
  const sources = pair({ a: { url: `${server.base}/${REVISION}/a.docx` }, b: { url: `${server.base}/${REVISION}/b.docx` } });
  await writeCorpus(root, { sources });
  await run(root, 'fetch');
  await run(root, 'record-hash');
  await run(root, 'fetch-fixtures');
  await writeNotice(root, [noticeLine(sources[1])]);
  await run(root, 'record-hash');

  const complete = await run(root, 'report');
  assert.equal(complete.code, 0);
  assert.match(complete.text, /docx 2 1 /);

  await rm(join(root, 'downloads', 'docx', 'b.docx'));
  const short = await run(root, 'report');
  assert.equal(short.code, 1);
  assert.match(short.text, /SHORT/);
});
