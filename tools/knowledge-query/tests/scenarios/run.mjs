#!/usr/bin/env node
// run.mjs — scenario runner for roadmap docs/roadmaps/knowledge-query-service-deployment.md
// (contract: docs/architecture/knowledge-query-deployment-design.md §3).
//
// Runs tests/scenarios/*.yaml against a DEPLOYED service (KQS_SCENARIO_BASE, default
// http://127.0.0.1:8120) — never against in-process state — evaluates the `expect` block
// per mode, writes a JSON snapshot to <repo>/test-results/, and exits non-zero when any
// scenario is red. Red scenarios go to docs/audits/scenario-ledger.md the same day
// (red-line protocol, roadmap invariant 5).
//
// Usage:
//   node tests/scenarios/run.mjs [--mode search|deepsearch|all] [--domain <d>] [--id <id>]
//        [--base <url>] [--concurrency <n>] [--timeout-ms <n>] [--json] [--out <file>]
//
// Evaluation semantics:
//   search     GET /search?q=<q>&limit=10     must_hit_docs (wildcard doc target),
//              honest_empty (empty results, or guidance.coverage=sparse once /v1 lands),
//              max_p95_ms (single-request latency envelope)
//   deepsearch POST /deepsearch {q}           must_mention (case-insensitive answer
//              substring), citation_gate (answer present, unsupported empty),
//              must_hit_docs against evidence[].doc, honest_empty (stopReason
//              unanswerable / null answer)
// `preset` is recorded but NOT sent until the server-side preset contract (WI-D1) ships.

import http from 'node:http';
import { readdirSync, readFileSync, mkdirSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const require = createRequire(import.meta.url);
const yaml = require('js-yaml');

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const PACKAGE_ROOT = path.resolve(HERE, '..', '..');
const REPO_ROOT = path.resolve(PACKAGE_ROOT, '..', '..');
const TEST_RESULTS_DIR = path.join(REPO_ROOT, 'test-results');

export const DOMAINS = [
  'fields',
  'messages',
  'codes',
  'fees',
  'clearing',
  'flows',
  'risk',
  'integration',
  'tokenization',
  'compliance',
  'cross-org',
];
const PERSONAS = ['core-developer', 'integration-engineer', 'risk-analyst', 'ops'];
export const MODES = ['search', 'deepsearch'];
const PRESETS = ['quick', 'standard', 'deep'];
const SEARCH_LIMIT = 10;

export class ScenarioError extends Error {}

function isPlainObject(v) {
  return v !== null && typeof v === 'object' && !Array.isArray(v);
}

// ---- loading + validation (fail fast on unknown keys: a typo'd expect field would
// otherwise silently never be evaluated) ----

export function loadScenario(doc, file) {
  const fail = (msg) => {
    throw new ScenarioError(`${path.relative(REPO_ROOT, file)}: ${msg}`);
  };
  if (!isPlainObject(doc)) fail('scenario must be a YAML mapping');
  const allowed = [
    'id',
    'domain',
    'persona',
    'q',
    'mode',
    'preset',
    'options',
    'filter',
    'expect',
    'notes',
  ];
  for (const key of Object.keys(doc))
    if (!allowed.includes(key)) fail(`unknown field '${key}' (allowed: ${allowed.join(', ')})`);
  const id = doc.id;
  if (typeof id !== 'string' || !/^[a-z0-9][a-z0-9-]{2,}$/.test(id)) fail('bad id');
  if (!DOMAINS.includes(doc.domain))
    fail(`domain '${doc.domain}' is not one of ${DOMAINS.join('|')}`);
  if (!PERSONAS.includes(doc.persona))
    fail(`persona '${doc.persona}' is not one of ${PERSONAS.join('|')}`);
  if (typeof doc.q !== 'string' || !doc.q.trim()) fail('q is required');
  if (doc.q.length > 2000) fail('q must be <= 2000 chars');
  if (!MODES.includes(doc.mode)) fail(`mode '${doc.mode}' is not one of ${MODES.join('|')}`);
  if (doc.preset !== undefined) {
    if (doc.mode !== 'deepsearch') fail('preset is deepsearch-only');
    if (!PRESETS.includes(doc.preset))
      fail(`preset '${doc.preset}' is not one of ${PRESETS.join('|')}`);
  }
  if (doc.filter !== undefined && doc.filter !== null && !isPlainObject(doc.filter))
    fail('filter must be null or an object');
  if (doc.options !== undefined) {
    if (doc.mode !== 'deepsearch') fail('options is deepsearch-only');
    if (!isPlainObject(doc.options)) fail('options must be an object');
    for (const key of Object.keys(doc.options)) {
      if (!['max_rounds', 'max_llm_calls', 'wall_clock_ms'].includes(key))
        fail(`options.${key} is not supported`);
    }
  }
  if (doc.notes !== undefined && typeof doc.notes !== 'string') fail('notes must be a string');
  const expect = doc.expect;
  if (!isPlainObject(expect)) fail('expect mapping is required');
  for (const key of Object.keys(expect))
    if (
      ![
        'must_hit_docs',
        'must_mention',
        'citation_gate',
        'honest_empty',
        'max_p95_ms',
        'guidance_related_must_include',
        'guidance_dig_docs',
      ].includes(key)
    )
      fail(`unknown expect field '${key}'`);
  const strList = (key) => {
    if (expect[key] === undefined) return undefined;
    if (
      !Array.isArray(expect[key]) ||
      !expect[key].length ||
      !expect[key].every((s) => typeof s === 'string' && s.trim())
    )
      fail(`expect.${key} must be a non-empty array of non-empty strings`);
    return expect[key];
  };
  const mustHit = strList('must_hit_docs');
  const guidanceRelated = strList('guidance_related_must_include');
  const guidanceDig = strList('guidance_dig_docs');
  // must_mention entries accept a string OR an array of alternative surfaces (any-of
  // within the entry): LLM answers paraphrase bilingual concepts (主账户/主账号/PAN), and
  // pinning ONE surface makes the check a coin flip
  let mustMention;
  if (expect.must_mention !== undefined) {
    if (
      !Array.isArray(expect.must_mention) ||
      !expect.must_mention.length ||
      !expect.must_mention.every((g) =>
        typeof g === 'string'
          ? Boolean(g.trim())
          : Array.isArray(g) &&
            g.length &&
            g.every((m) => typeof m === 'string' && Boolean(m.trim())),
      )
    )
      fail('expect.must_mention must be strings or arrays of alternative strings');
    mustMention = expect.must_mention;
  }
  if (mustMention !== undefined && doc.mode !== 'deepsearch')
    fail('expect.must_mention is deepsearch-only');
  if (expect.citation_gate !== undefined && typeof expect.citation_gate !== 'boolean')
    fail('expect.citation_gate must be a boolean');
  if (expect.citation_gate !== undefined && doc.mode !== 'deepsearch')
    fail('expect.citation_gate is deepsearch-only');
  if (expect.honest_empty !== undefined && typeof expect.honest_empty !== 'boolean')
    fail('expect.honest_empty must be a boolean');
  if (expect.max_p95_ms !== undefined) {
    if (doc.mode !== 'search') fail('expect.max_p95_ms is search-only');
    const n = Number(expect.max_p95_ms);
    if (!Number.isInteger(n) || n <= 0) fail('expect.max_p95_ms must be a positive integer');
  }
  const hasSignal =
    mustHit !== undefined ||
    mustMention !== undefined ||
    expect.citation_gate !== undefined ||
    expect.honest_empty !== undefined ||
    guidanceRelated !== undefined ||
    guidanceDig !== undefined;
  if (!hasSignal) fail('expect needs at least one checkable field');
  if (doc.mode === 'deepsearch' && expect.honest_empty === true && mustMention !== undefined)
    fail('honest_empty and must_mention are mutually exclusive');
  return {
    id,
    domain: doc.domain,
    persona: doc.persona,
    q: doc.q,
    mode: doc.mode,
    preset: doc.preset ?? null,
    options: doc.options ?? null,
    filter: doc.filter ?? null,
    notes: doc.notes ?? null,
    expect: {
      must_hit_docs: mustHit ?? null,
      must_mention: mustMention ?? null,
      citation_gate: expect.citation_gate ?? null,
      honest_empty: expect.honest_empty ?? null,
      max_p95_ms: expect.max_p95_ms ?? null,
      guidance_related_must_include: guidanceRelated ?? null,
      guidance_dig_docs: guidanceDig ?? null,
    },
  };
}

export function loadScenarios(dir = HERE) {
  const files = readdirSync(dir)
    .filter((f) => f.endsWith('.yaml'))
    .sort();
  if (!files.length) throw new ScenarioError(`no scenario yaml files in ${dir}`);
  const byId = new Map();
  const out = [];
  for (const file of files) {
    const full = path.join(dir, file);
    let doc;
    try {
      doc = yaml.load(readFileSync(full, 'utf8'));
    } catch (e) {
      throw new ScenarioError(`${file}: yaml parse error: ${e.message}`);
    }
    const scenario = loadScenario(doc, full);
    if (byId.has(scenario.id)) {
      throw new ScenarioError(
        `duplicate scenario id '${scenario.id}' (${file}, ${byId.get(scenario.id)})`,
      );
    }
    byId.set(scenario.id, file);
    out.push(scenario);
  }
  return out;
}

// ---- expectation evaluation (pure functions; unit-tested via tests/scenarios.test.ts
// which drives this file as a child process against a mock service) ----

export function docMatches(target, patterns) {
  return patterns.some((pattern) => {
    const re = new RegExp(
      `^${pattern
        .split('*')
        .map((s) => s.replace(/[|\\{}()[\]^$+?.]/g, '\\$&'))
        .join('.*')}$`,
    );
    return re.test(String(target));
  });
}

// any target matches one wildcard pattern (used for dig_deeper doc expectations)
function docMatchesAny(targets, pattern) {
  return targets.some((t) => docMatches(t, [pattern]));
}

function checkFailures(scenario, body, ms) {
  const failures = [];
  const expect = scenario.expect;
  if (scenario.mode === 'search') {
    const results = Array.isArray(body?.results) ? body.results : null;
    if (results === null) {
      failures.push({ check: 'shape', detail: 'response has no results array' });
      return failures;
    }
    if (expect.must_hit_docs) {
      const hit = results.some((r) => docMatches(r?.doc ?? '', expect.must_hit_docs));
      if (!hit)
        failures.push({
          check: 'must_hit_docs',
          detail: `no result doc matches ${expect.must_hit_docs.join(', ')}; got: ${results
            .slice(0, 5)
            .map((r) => r?.doc)
            .join(', ')}`,
        });
    }
    if (expect.honest_empty) {
      const honest =
        results.length === 0 ||
        body?.guidance?.coverage === 'sparse' ||
        body?.guidance?.corpus_external === true;
      if (!honest)
        failures.push({
          check: 'honest_empty',
          detail: `expected empty results, coverage=sparse, or corpus_external flag; got ${results.length} result(s), coverage=${body?.guidance?.coverage}`,
        });
    }
    if (expect.guidance_related_must_include) {
      const related = (body?.guidance?.related_terms ?? []).map((t) => String(t).toLowerCase());
      const missing = expect.guidance_related_must_include.filter(
        (want) => !related.some((t) => t.includes(want.toLowerCase())),
      );
      if (missing.length)
        failures.push({
          check: 'guidance_related_must_include',
          detail: `related_terms misses: ${missing.join('; ')}; got: ${related.slice(0, 8).join(' | ')}`,
        });
    }
    if (expect.guidance_dig_docs) {
      const digs = (body?.guidance?.dig_deeper ?? []).map((d) => d?.doc ?? '');
      const missing = expect.guidance_dig_docs.filter((want) => !docMatchesAny(digs, want));
      if (missing.length)
        failures.push({
          check: 'guidance_dig_docs',
          detail: `dig_deeper misses docs: ${missing.join('; ')}; got: ${digs.slice(0, 5).join(' | ')}`,
        });
    }
    if (!expect.honest_empty && results.length === 0 && expect.must_hit_docs) {
      failures.push({ check: 'must_hit_docs', detail: '0 results returned' });
    }
  } else {
    if (body === null || typeof body !== 'object' || body.answer === undefined)
      return [{ check: 'shape', detail: 'response is not a deepsearch projection' }];
    const answer = typeof body.answer === 'string' ? body.answer : null;
    const evidence = Array.isArray(body.evidence) ? body.evidence : [];
    const stopReason = body.stats?.stopReason ?? null;
    if (expect.honest_empty) {
      const honest = stopReason === 'unanswerable' || answer === null;
      if (!honest)
        failures.push({
          check: 'honest_empty',
          detail: `expected unanswerable/null answer, got stopReason=${stopReason}, answer=${answer ? `${answer.length} chars` : 'null'}`,
        });
    } else {
      if (!answer) {
        failures.push({ check: 'answer', detail: `no answer (stopReason=${stopReason})` });
      } else {
        if (expect.must_mention) {
          const hay = answer.toLowerCase();
          const groups = expect.must_mention.map((g) => (Array.isArray(g) ? g : [g]));
          const missing = groups
            .filter((grp) => !grp.some((m) => hay.includes(m.toLowerCase())))
            .map((grp) => grp.join('/'));
          if (missing.length)
            failures.push({
              check: 'must_mention',
              detail: `answer misses: ${missing.join('; ')}`,
            });
        }
        if (expect.citation_gate) {
          const unsupported = Array.isArray(body.unsupported) ? body.unsupported : [];
          if (unsupported.length)
            failures.push({
              check: 'citation_gate',
              detail: `${unsupported.length} unsupported claim(s): ${unsupported
                .slice(0, 3)
                .map((u) => u?.claim)
                .join(' | ')}`,
            });
          if (!evidence.length)
            failures.push({ check: 'citation_gate', detail: 'no evidence collected' });
        }
      }
    }
    if (expect.must_hit_docs) {
      const hit = evidence.some((e) => docMatches(e?.doc ?? '', expect.must_hit_docs));
      if (!hit)
        failures.push({
          check: 'must_hit_docs',
          detail: `no evidence doc matches ${expect.must_hit_docs.join(', ')}; got: ${evidence
            .slice(0, 5)
            .map((e) => e?.doc)
            .join(', ')}`,
        });
    }
  }
  if (expect.max_p95_ms !== null && ms > expect.max_p95_ms)
    failures.push({ check: 'max_p95_ms', detail: `${ms}ms > ${expect.max_p95_ms}ms envelope` });
  return failures;
}

// ---- execution against the deployed service ----

// fetch() is undici under the hood and its default headersTimeout (300s) fires BEFORE a
// synchronous deepsearch run can respond (the deep preset owns a 300s budget). A raw
// node:http request gives the runner explicit control of the whole-request timeout.
function httpRequest(url, { method = 'GET', headers = {}, body = null, timeoutMs = 420000 }) {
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

// Shared oMLX contention can spike a single request past its latency envelope without
// saying anything about scenario quality: latency-only failures are retried (best of N)
// before being called red. Content failures are never retried.
const LATENCY_RETRIES = 2;

function latencyOnly(failures, expect) {
  return (
    failures.length && failures.every((f) => f.check === 'max_p95_ms') && expect.max_p95_ms !== null
  );
}

export async function runScenario(scenario, base, { timeoutMs = 420000 } = {}) {
  const attempt = () => runScenarioOnce(scenario, base, { timeoutMs });
  let result = await attempt();
  for (let i = 0; i < LATENCY_RETRIES && latencyOnly(result.failures, scenario.expect); i++) {
    const next = await attempt();
    if (!next.pass || next.ms < result.ms) result = next;
  }
  return result;
}

async function runScenarioOnce(scenario, base, { timeoutMs = 420000 } = {}) {
  const headers = { 'x-kqs-scenario': scenario.id };
  let url;
  let init;
  if (scenario.mode === 'search') {
    const params = new URLSearchParams({ q: scenario.q, limit: String(SEARCH_LIMIT) });
    if (scenario.filter) params.set('filter', JSON.stringify(scenario.filter));
    // /v1 is the deployment contract AI clients consume (WI-A1): honest_empty evaluation
    // reads guidance.coverage, which only the versioned route carries (WI-S2)
    url = `${base}/v1/search?${params.toString()}`;
    init = { method: 'GET', headers };
  } else {
    // /v1 is the deployment contract: unified error taxonomy (503 llm-unavailable etc.)
    url = `${base}/v1/deepsearch`;
    init = {
      method: 'POST',
      headers,
      body: JSON.stringify({
        q: scenario.q,
        // preset/options ship since WI-D1; scenarios record them, the runner never invents one
        ...(scenario.preset ? { preset: scenario.preset } : {}),
        ...(scenario.options ? { options: scenario.options } : {}),
        ...(scenario.filter ? { filter: scenario.filter } : {}),
      }),
    };
  }
  const t0 = Date.now();
  try {
    const res = await httpRequest(url, { ...init, timeoutMs });
    const ms = Date.now() - t0;
    let body = null;
    try {
      body = JSON.parse(res.text);
    } catch {
      /* non-JSON body: shape check will fail with the status below */
    }
    const failures =
      res.status !== 200
        ? [{ check: 'http', detail: `HTTP ${res.status}: ${res.text.slice(0, 200)}` }]
        : checkFailures(scenario, body, ms);
    // quality metrics for the D2 gate: unsupported/claims ratio and must_mention rate are
    // computed from the same response the pass/fail verdict used
    const quality =
      scenario.mode === 'deepsearch' && body && typeof body === 'object'
        ? {
            unsupported: Array.isArray(body.unsupported) ? body.unsupported.length : null,
            claims: Array.isArray(body.citations) ? body.citations.length : null,
            must_mention_ok:
              scenario.expect.must_mention && typeof body.answer === 'string'
                ? scenario.expect.must_mention
                    .map((g) => (Array.isArray(g) ? g : [g]))
                    .every((grp) =>
                      grp.some((m) => body.answer.toLowerCase().includes(m.toLowerCase())),
                    )
                : null,
          }
        : null;
    return {
      id: scenario.id,
      mode: scenario.mode,
      status: res.status,
      ms,
      pass: !failures.length,
      failures,
      quality,
      body,
    };
  } catch (e) {
    return {
      id: scenario.id,
      mode: scenario.mode,
      status: 0,
      ms: Date.now() - t0,
      pass: false,
      failures: [{ check: 'transport', detail: String(e?.cause?.message || e.message || e) }],
      body: null,
    };
  }
}

async function runPool(items, worker, limit) {
  const results = new Map();
  let next = 0;
  await Promise.all(
    Array.from({ length: Math.max(1, Math.min(limit, items.length)) }, async () => {
      for (;;) {
        const i = next++;
        if (i >= items.length) return;
        results.set(items[i].id, await worker(items[i]));
      }
    }),
  );
  return results;
}

function snapshotPath(kind) {
  const ts = new Date().toISOString().replace(/[-:]/g, '').replace(/\..+/, '').replace('T', '-');
  return path.join(TEST_RESULTS_DIR, `scenarios-${kind}-${ts}.json`);
}

async function main(argv = process.argv.slice(2)) {
  const arg = (name, fallback) => {
    const i = argv.indexOf(`--${name}`);
    return i >= 0 && argv[i + 1] !== undefined ? argv[i + 1] : fallback;
  };
  const has = (name) => argv.includes(`--${name}`);
  const mode = arg('mode', 'all');
  if (!['search', 'deepsearch', 'all'].includes(mode)) {
    console.error(`--mode must be search|deepsearch|all, got ${mode}`);
    return 2;
  }
  const domain = arg('domain', null);
  if (domain && !DOMAINS.includes(domain)) {
    console.error(`--domain must be one of ${DOMAINS.join('|')}, got ${domain}`);
    return 2;
  }
  const id = arg('id', null);
  const ids = arg('ids', null); // comma list (deployment smoke: runbook §6)
  const dir = arg('dir', HERE); // scenario source dir (tests point this at fixtures)
  const base = arg('base', process.env.KQS_SCENARIO_BASE || 'http://127.0.0.1:8120').replace(
    /\/$/,
    '',
  );
  const concurrency = Math.max(1, Number(arg('concurrency', 4)));
  const timeoutMs = Math.max(1000, Number(arg('timeout-ms', 420000))); // deep preset + per-call tail

  let scenarios;
  try {
    scenarios = loadScenarios(dir).filter(
      (s) =>
        (mode === 'all' || s.mode === mode) &&
        (!domain || s.domain === domain) &&
        (!id || s.id === id),
    );
    // deployment smoke uses --limit 10 (runbook §6); 0/absent = no cap
    const limit = Math.max(0, Number(arg('limit', 0) || 0));
    if (ids) {
      const wanted = new Set(
        ids
          .split(',')
          .map((x) => x.trim())
          .filter(Boolean),
      );
      scenarios = scenarios.filter((x) => wanted.has(x.id));
    }
    if (limit) scenarios = scenarios.slice(0, limit);
  } catch (e) {
    console.error(`[scenarios] ${e.message}`);
    return 2;
  }
  if (!scenarios.length) {
    console.error('[scenarios] no scenario matches the filters');
    return 2;
  }

  const searchItems = scenarios.filter((s) => s.mode === 'search');
  const deepItems = scenarios.filter((s) => s.mode === 'deepsearch'); // serialized: the
  // service's deepsearch slots are a global budget (default max-jobs 2); a runner stampede
  // would manufacture 429 reds that say nothing about scenario quality
  const runOne = (s) => runScenario(s, base, { timeoutMs });
  const results = new Map([
    ...(await runPool(searchItems, runOne, concurrency)),
    ...(await runPool(deepItems, runOne, 1)),
  ]);

  let indexSnapshot = null;
  try {
    const stats = await (await fetch(`${base}/stats`)).json();
    indexSnapshot = stats?.build?.last_index_at ?? null;
  } catch {
    /* observability is best-effort; scenario verdicts never depend on it */
  }

  const ordered = scenarios.map((s) => {
    const r = results.get(s.id);
    return {
      id: s.id,
      domain: s.domain,
      mode: s.mode,
      pass: r.pass,
      http_status: r.status,
      ms: r.ms,
      quality: r.quality ?? null,
      failures: r.failures,
    };
  });
  const report = {
    generated_at: new Date().toISOString(),
    base,
    index_snapshot: indexSnapshot,
    filters: { mode, domain, id },
    honest_ids: scenarios.filter((x) => x.expect.honest_empty).map((x) => x.id),
    summary: {
      total: ordered.length,
      pass: ordered.filter((r) => r.pass).length,
      fail: ordered.filter((r) => !r.pass).length,
      by_domain: Object.fromEntries(
        DOMAINS.filter((d) => ordered.some((r) => r.domain === d)).map((d) => [
          d,
          {
            total: ordered.filter((r) => r.domain === d).length,
            fail: ordered.filter((r) => r.domain === d && !r.pass).length,
          },
        ]),
      ),
    },
    scenarios: ordered,
  };

  mkdirSync(TEST_RESULTS_DIR, { recursive: true });
  const outFile = arg('out', null) || snapshotPath('all');
  writeFileSync(outFile, `${JSON.stringify(report, null, 1)}\n`);
  writeFileSync(
    path.join(TEST_RESULTS_DIR, 'scenarios-latest.json'),
    `${JSON.stringify(report, null, 1)}\n`,
  );

  if (has('json')) {
    process.stdout.write(`${JSON.stringify(report, null, 1)}\n`);
  } else {
    const pad = (s, n) => String(s).padEnd(n);
    for (const r of ordered)
      console.log(
        `${r.pass ? 'PASS' : 'RED '} ${pad(r.domain, 13)} ${pad(r.mode, 10)} ${pad(r.ms, 7)}ms ${r.id}${
          r.pass
            ? ''
            : `  -> ${r.failures
                .map((f) => `${f.check}: ${f.detail}`)
                .join(' | ')
                .slice(0, 300)}`
        }`,
      );
    console.log(
      `\n[scenarios] ${report.summary.pass}/${report.summary.total} green (mode=${mode}${domain ? ` domain=${domain}` : ''}) — snapshot: ${path.relative(REPO_ROOT, outFile)}`,
    );
    const reds = ordered.filter((r) => !r.pass);
    if (reds.length)
      console.log(
        `[scenarios] ${reds.length} red -> same-day triage required: docs/audits/scenario-ledger.md (red-line protocol)`,
      );
  }
  return report.summary.fail ? 1 : 0;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main().then((code) => process.exit(code));
}
