// tests/golden.test.ts — WI-O4 contract freeze: legacy-route responses are pinned against
// committed golden fixtures (fixed index + fixed queries + volatile-field normalization).
// The goldens ARE the "旧路由字节兼容" invariant in executable form; /v1 stays additive.
// Regenerate consciously after a reviewed contract change:
//   KQS_GOLDEN_UPDATE=1 node --test tests/golden.test.ts

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, mkdirSync, writeFileSync, rmSync, existsSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { main as indexMain } from '../index.ts';
import { ServiceState, startHttpServer } from '../src/http.ts';
import { loadConfig } from '../src/config.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const GOLDEN = path.join(HERE, 'fixtures', 'golden-legacy.json');
const UPDATE = process.env.KQS_GOLDEN_UPDATE === '1';

async function startService(t: any) {
  const root = mkdtempSync(path.join(tmpdir(), 'kqs-golden-'));
  t.after(() => {
    rmSync(root, { recursive: true, force: true });
  });
  const doc = path.join(root, 'mc', 'fee-doc');
  const ch = path.join(doc, 'split', 'chapters');
  mkdirSync(ch, { recursive: true });
  writeFileSync(
    path.join(doc, 'state.yaml'),
    'pipeline: analyzed-pipeline-v1\ntarget: mc/fee-doc\nstages:\n  S5-fidelity-review:\n    status: done\n',
  );
  writeFileSync(path.join(doc, 'classify.yaml'), 'doc-class: B\n');
  writeFileSync(
    path.join(ch, '001-fee.md'),
    'The interchange fee table lists rates per program tier for consumer credit.',
  );
  writeFileSync(
    path.join(ch, '001-fee.yaml'),
    'seq: 1\nfile: 001-fee.md\ntitle: Interchange Fee Table\nsummary: fee rates per program\nkeywords: [interchange, fee]\nsource: { pages: [4, 5] }\n',
  );
  const cfgPath = path.join(root, 'config.yaml');
  writeFileSync(
    cfgPath,
    `corpus: ${root}\nindex:\n  root: ${path.join(root, 'index-data')}\nembedding:\n  adapter: none\nserver:\n  port: 8235\n  mcp: false\n`,
  );
  await indexMain(['--root', root, '--config', cfgPath, '--json']);
  const config = await loadConfig({ userConfig: cfgPath });
  config.server.port = 0;
  const state = await ServiceState.open({
    config,
    root,
    indexRoot: path.join(root, 'index-data'),
    log: () => {},
  });
  const server = await startHttpServer(state, { port: 0 });
  t.after(() => {
    server.close();
    state.close();
  });
  return { base: `http://127.0.0.1:${(server.address() as { port: number }).port}`, root };
}

// volatile fields: timings/uptime/indexed_at/dates move run to run; scores are stable on
// the FTS-only fixture but normalized to 4 decimals to survive rerank-composite drift.
// Absolute fixture paths (tmpdir) are masked so the golden pins SHAPE, not machine layout.
function makeNormalizer(tmpRoot: string) {
  const maskPaths = (s: string) => s.split(tmpRoot).join('<tmp>');
  const walk = (value: unknown): unknown => {
    if (typeof value === 'string') return maskPaths(value);
    if (typeof value === 'number')
      return Number.isInteger(value) ? value : Number(value.toFixed(4));
    if (Array.isArray(value)) return value.map(walk);
    if (value && typeof value === 'object') {
      const out: Record<string, unknown> = {};
      for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
        if (
          [
            'timings',
            'uptime_s',
            'started_at',
            'indexed_at',
            'last_index_at',
            'last_embed_at',
            'last_build_ms',
            'path',
            'generated_at',
            // live in-process counters: their SHAPE is pinned by
            // tests/observability.test.ts, their values move every run
            'service',
            'latency',
            'endpoints',
            'scenarios',
            'rss_mb',
          ].includes(k)
        )
          continue;
        out[k] = walk(v);
      }
      return out;
    }
    return value;
  };
  return walk;
}

async function capture(base: string, tmpRoot: string) {
  const normalize = makeNormalizer(tmpRoot);
  const shots: Record<string, { status: number; body: unknown }> = {};
  const record = async (name: string, pathName: string, init?: Record<string, unknown>) => {
    const res = await fetch(`${base}${pathName}`, init);
    let body: unknown = null;
    const text = await res.text();
    try {
      body = JSON.parse(text);
    } catch {
      body = text;
    }
    shots[name] = { status: res.status, body: normalize(body) };
  };
  await record('search-get', '/search?q=interchange%20fee&limit=3');
  await record('search-post', '/search', {
    method: 'POST',
    headers: { 'content-type': 'application/json' },
    body: JSON.stringify({ q: 'interchange fee', limit: 3 }),
  });
  await record('health', '/health');
  await record('stats', '/stats');
  await record('docs', '/docs');
  await record('doc-structure', '/doc-structure?doc=mc/fee-doc');
  await record('chapter', '/chapter?doc=mc/fee-doc&file=001-fee.md');
  await record('api', '/api');
  await record('search-bad-request', '/search?q=');
  await record('not-found', '/nope');
  await record('search-missing-index-params', '/search?q=interchange&limit=0');
  return shots;
}

void test('legacy routes match the frozen golden contract', async (t) => {
  const { base, root } = await startService(t);
  const shots = await capture(base, root);
  if (UPDATE) {
    writeFileSync(GOLDEN, `${JSON.stringify(shots, null, 1)}\n`);
    console.log('# golden-legacy.json regenerated');
    return;
  }
  assert.ok(existsSync(GOLDEN), 'golden fixture committed (run KQS_GOLDEN_UPDATE=1 to regenerate)');
  const golden = JSON.parse(readFileSync(GOLDEN, 'utf8'));
  for (const [name, expected] of Object.entries(golden)) {
    assert.ok(shots[name], `golden case ${name} still captured`);
    assert.deepEqual(
      shots[name],
      expected,
      `legacy contract drift on ${name} — if intentional, update docs/guides/api-changelog.md and regenerate with KQS_GOLDEN_UPDATE=1`,
    );
  }
  // and nothing disappeared: the captured set covers exactly the frozen surface
  assert.equal(Object.keys(shots).length, Object.keys(golden).length);
});

void test('legacy responses never gain /v1-only fields (guidance, error envelope)', async (t) => {
  const { base } = await startService(t);
  const search = await (await fetch(`${base}/search?q=interchange&limit=1`)).json();
  assert.equal('guidance' in search, false);
  const bad = await (await fetch(`${base}/search?q=`)).json();
  assert.equal(typeof bad.error, 'string', 'legacy 400 keeps the bare-string error');
});
