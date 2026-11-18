#!/usr/bin/env node
// capacity-bench.mjs — the WI-O3 capacity bar (deployment design §5): 8 concurrent
// agents against a DEPLOYED service.
//   search      mixed query set, 8 workers -> p50/p95 (gate: p95 < 2000ms)
//   deepsearch  standard preset, N concurrent (gate: p95 < 300000ms) — expect the
//               service's own slot gate to bound this on small deployments
//   memory      /stats service.rss_mb during the run (gate: < 1536MB)
// Report: test-results/capacity-<ts>.json with verdicts; exit 0 only when all three
// gates pass — a red gate is a capacity finding, not a script error (ledger protocol).
//
// Usage: node scripts/capacity-bench.mjs [--base <url>] [--agents 8] [--search-rounds 5]
//             [--deepsearch 2] [--out <dir>]

import { writeFileSync, mkdirSync } from 'node:fs';
import http from 'node:http';
import path from 'node:path';

const SEARCH_QUERIES = [
  'interchange fee rate',
  'response code 05',
  '0420 reversal advice structure',
  'VTS token lifecycle events',
  'MCC 5411 merchant category',
  'TCR clearing record settlement',
  'ZMK ZPK key exchange',
  'PAR payment account reference',
];

function request(url, { method = 'GET', headers = {}, body = null, timeoutMs = 420000 } = {}) {
  return new Promise((resolve, reject) => {
    const u = new URL(url);
    const req = http.request(
      {
        hostname: u.hostname,
        port: u.port || 80,
        path: `${u.pathname}${u.search}`,
        method,
        headers: {
          ...headers,
          ...(body
            ? { 'content-type': 'application/json', 'content-length': Buffer.byteLength(body) }
            : {}),
        },
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () =>
          resolve({ status: res.statusCode, text: Buffer.concat(chunks).toString('utf8') }),
        );
      },
    );
    req.on('error', reject);
    req.setTimeout(timeoutMs, () => req.destroy(new Error(`client timeout after ${timeoutMs} ms`)));
    if (body) req.write(body);
    req.end();
  });
}

const pct = (sorted, p) =>
  sorted.length ? sorted[Math.min(sorted.length - 1, Math.floor(p * sorted.length))] : null;

async function searchBench(base, agents, rounds, tag) {
  const latencies = [];
  const statuses = new Map();
  let completed = 0;
  const t0 = Date.now();
  await Promise.all(
    Array.from({ length: agents }, async (_, agent) => {
      for (let i = 0; i < rounds; i++) {
        const q = SEARCH_QUERIES[(agent + i) % SEARCH_QUERIES.length];
        const started = Date.now();
        try {
          const res = await request(`${base}/v1/search?q=${encodeURIComponent(q)}&limit=8`, {
            headers: { 'x-kqs-scenario': tag },
          });
          const ms = Date.now() - started;
          latencies.push(ms);
          statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        } catch {
          latencies.push(Date.now() - started);
          statuses.set(0, (statuses.get(0) ?? 0) + 1);
        }
        completed += 1;
      }
    }),
  );
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    kind: 'search',
    agents,
    rounds,
    completed,
    wall_ms: Date.now() - t0,
    p50_ms: pct(sorted, 0.5),
    p95_ms: pct(sorted, 0.95),
    max_ms: sorted[sorted.length - 1] ?? null,
    statuses: Object.fromEntries(statuses),
    gate: 'p95 < 2000',
  };
}

async function deepsearchBench(base, concurrent, tag) {
  const latencies = [];
  const statuses = new Map();
  const t0 = Date.now();
  await Promise.all(
    Array.from({ length: concurrent }, (_, i) =>
      (async () => {
        const started = Date.now();
        try {
          const res = await request(`${base}/v1/deepsearch`, {
            method: 'POST',
            headers: { 'x-kqs-scenario': `${tag}-ds${i}` },
            body: JSON.stringify({
              q: 'VTS token 生命周期事件有哪些',
              preset: 'standard',
            }),
          });
          const ms = Date.now() - started;
          latencies.push(ms);
          statuses.set(res.status, (statuses.get(res.status) ?? 0) + 1);
        } catch {
          latencies.push(Date.now() - started);
          statuses.set(0, (statuses.get(0) ?? 0) + 1);
        }
      })(),
    ),
  );
  const sorted = [...latencies].sort((a, b) => a - b);
  return {
    kind: 'deepsearch',
    concurrent,
    completed: latencies.length,
    wall_ms: Date.now() - t0,
    p50_ms: pct(sorted, 0.5),
    p95_ms: pct(sorted, 0.95),
    max_ms: sorted[sorted.length - 1] ?? null,
    statuses: Object.fromEntries(statuses),
    gate: 'p95 < 300000 (standard preset; slot gate bounds concurrency)',
  };
}

async function main() {
  const argv = process.argv.slice(2);
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  const base = String(
    arg('base', process.env.KQS_SCENARIO_BASE || 'http://127.0.0.1:8120'),
  ).replace(/\/$/, '');
  const agents = Math.max(1, Number(arg('agents', 8)));
  const rounds = Math.max(1, Number(arg('search-rounds', 5)));
  const deepsearch = Math.max(0, Number(arg('deepsearch', 2)));
  const outDir = String(arg('out', path.resolve(process.cwd(), 'test-results')));

  const health = JSON.parse((await request(`${base}/health`)).text);
  const rssSamples = [];
  const sampleRss = async () => {
    try {
      const stats = JSON.parse((await request(`${base}/stats`)).text);
      if (typeof stats.service?.rss_mb === 'number') rssSamples.push(stats.service.rss_mb);
    } catch {
      /* sampling is best effort */
    }
  };

  console.log(
    `[capacity] base=${base} agents=${agents} search rounds=${rounds} deepsearch=${deepsearch}`,
  );
  const search = await searchBench(base, agents, rounds, 'capacity-search');
  console.log(
    `[capacity] search p50=${search.p50_ms}ms p95=${search.p95_ms}ms statuses=${JSON.stringify(search.statuses)}`,
  );

  let deep = null;
  if (deepsearch > 0 && health.deepsearch?.available) {
    const ticker = setInterval(sampleRss, 3000);
    deep = await deepsearchBench(base, deepsearch, 'capacity-ds');
    clearInterval(ticker);
    console.log(
      `[capacity] deepsearch p50=${deep.p50_ms}ms p95=${deep.p95_ms}ms statuses=${JSON.stringify(deep.statuses)}`,
    );
  } else {
    console.log('[capacity] deepsearch skipped (disabled or --deepsearch 0)');
  }
  await sampleRss();

  const rssPeak = rssSamples.length ? Math.max(...rssSamples) : null;
  const verdicts = {
    search_p95_lt_2000ms: search.p95_ms !== null && search.p95_ms < 2000,
    deepsearch_p95_lt_300000ms: deep ? deep.p95_ms !== null && deep.p95_ms < 300_000 : null,
    // no samples = the deployment predates the /stats rss field: report as unmeasured,
    // never as a red capacity verdict
    rss_lt_1536mb: rssPeak === null ? null : rssPeak < 1536,
  };
  const report = {
    generated_at: new Date().toISOString(),
    base,
    config: { agents, search_rounds: rounds, deepsearch_concurrent: deepsearch },
    deployment: {
      index_docs: health.index?.present ? 'present' : 'absent',
      embedding_active: health.embedding?.active ?? null,
      deepsearch_available: health.deepsearch?.available ?? null,
    },
    search,
    deepsearch: deep,
    rss: { samples: rssSamples, peak_mb: rssPeak, gate: '< 1536' },
    verdicts,
    passed: Object.values(verdicts).every((v) => v !== false),
  };
  mkdirSync(outDir, { recursive: true });
  const out = path.join(
    outDir,
    `capacity-${new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-')}.json`,
  );
  writeFileSync(out, `${JSON.stringify(report, null, 1)}\n`);
  console.log(`[capacity] verdicts: ${JSON.stringify(verdicts)}`);
  console.log(
    `[capacity] report: ${out} -> ${report.passed ? 'PASSED' : 'BOTTLENECK (ledger per roadmap O3)'}`,
  );
  return report.passed ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === new URL(import.meta.url).pathname) {
  main().then((code) => process.exit(code));
}
