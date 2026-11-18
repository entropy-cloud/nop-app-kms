#!/usr/bin/env node
// scripts/ablation-bench.mjs — WI-V1 ablation bench (improvement design §9).
//
// Spawns a local server per matrix cell over the SAME index snapshot (different config
// flags), runs a fixed scenario subset through tests/scenarios/run.mjs, and reports
// pass-rate/latency per axis. Judge: all-on >= baseline on every axis = absorbed.
//
// Matrix (4 corners + all-on; the missing 4 cells have zero information: coverage only
// touches deepsearch, rerank only touches search):
//   baseline     graph=off rerank=none coverage=off
//   graph-only   graph=on  rerank=none coverage=off
//   rerank-only  graph=off rerank=llm  coverage=off
//   coverage-only graph=off rerank=none coverage=on
//   all-on       graph=on  rerank=llm  coverage=on
//
// Usage: node scripts/ablation-bench.mjs [--dry-run] [--skip-deepsearch]
// Output: test-results/ablation-<date>.json + .md

import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, writeFileSync, mkdirSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const PKG = path.resolve(HERE, '..');
const REPO = path.resolve(PKG, '..', '..');
const DRY = process.argv.includes('--dry-run');
const SKIP_DS = process.argv.includes('--skip-deepsearch');

// ---- fixed subsets (explicit ids; the script refuses to run on a missing one) ----
const SEARCH_SUBSET = [
  // G2 multi-hop/guidance wave (15)
  'fields-fspos-field18-graph-dig',
  'fields-fspos-field11-sta-graph',
  'messages-fspos-0480-advice-fields-graph',
  'messages-fspos-9620-fraud-advice-graph',
  'messages-fspos-0490-response-chain',
  'flows-fspos-auth-flow-0100-0110-graph',
  'flows-session-preauth-flow-0220-graph',
  'flows-session-dispute-status-flow',
  'flows-session-file-update-flow',
  'codes-specs-field63-mrc-octs-graph',
  'codes-specs-field37-file-maintenance',
  'codes-specs-de53-security-control',
  'messages-specs-de39-response-code',
  'messages-specs-0800-net-mgmt',
  'cross-org-overview-gap',
  // T1 tables (3)
  'codes-bin-high-performing-table',
  'codes-org-b-account-range-table',
  'compliance-form-b-contacts-table',
  // honest probes (3)
  'crossorg-nova-roadmap-honest',
  'crossorg-helix-roadmap-honest',
  'crossorg-quantum-roadmap-honest',
  // established authority anchors (29, first-sorted seed/v1 waves)
  'session-b-base-data-codes',
  'session-b-release4-messages',
  'codes-response-code-05',
  'codes-currency-156-cny',
  'codes-category-5411-meaning',
  'fields-de002-pan-format',
  'fields-cvv2-cvc2-difference',
  'fields-field63-subelements',
  'fees-eu-sync-window-rates',
  'fees-assessment-fee',
  'flows-authorization-end-to-end',
  'flows-reversal-0400-0410',
  'flows-stand-in-processing',
  'integration-token-provision-api',
  'integration-tec-support',
  'msg-0200-financial-request',
  'msg-0100-bitmap',
  'msg-0420-reversal-advice',
  'risk-fraud-notification-9620',
  'risk-escalation-reduction-codes',
  'tokenization-token-requestor',
  'tokenization-par-definition',
  'tokenization-apple-pay-dpan',
  'crossorg-a-b-message',
  'crossorg-tokenization-comparison',
  'compliance-cardinfo-protection',
  'fees-ird-eu',
  'codes-mrc-fee-type',
];
const DS_SUBSET = [
  // inventory has 8 deepsearch scenarios; the 3 fastest carry the coverage axis
  // (design's 10-scenario ds subset is honestly shorted — time-box, preset deep)
  'codes-category-5411-ds',
  'crossorg-gcms-architecture-honest-ds',
  'fields-de002-pan-ds',
];

const CELLS = [
  { name: 'baseline', graph: false, rerank: false, coverage: false, ds: !SKIP_DS },
  { name: 'graph-only', graph: true, rerank: false, coverage: false, ds: false },
  { name: 'rerank-only', graph: false, rerank: true, coverage: false, ds: false },
  { name: 'coverage-only', graph: false, rerank: false, coverage: true, ds: !SKIP_DS },
  { name: 'all-on', graph: true, rerank: true, coverage: true, ds: !SKIP_DS },
];

const log = (...m) => console.log('[ablation]', ...m);

// subset sanity: every id must exist in the scenario dir, else refuse (anti-drift)
function verifySubsets() {
  const dir = path.join(PKG, 'tests', 'scenarios');
  const known = new Set();
  for (const f of spawnSync('ls', [dir], { encoding: 'utf8' }).stdout.split('\n')) {
    if (f.endsWith('.yaml')) known.add(f.replace(/\.yaml$/, ''));
  }
  const missing = [...SEARCH_SUBSET, ...DS_SUBSET].filter((id) => !known.has(id));
  if (missing.length) {
    console.error(`[ablation] subset ids missing from tests/scenarios: ${missing.join(', ')}`);
    process.exit(2);
  }
}

function writeCellConfig(dir, cell) {
  const cfg = path.join(dir, `config-${cell.name}.yaml`);
  const lines = [
    'corpus: analyzed',
    `index:\n  root: ${path.join(PKG, 'index-data')}`,
    'embedding:\n  adapter: none',
    'search:\n  rerank:\n' + `    adapter: ${cell.rerank ? 'llm' : 'none'}`,
    'domain:',
    '  tables:\n    enabled: true',
    '  conceptMap:',
    `    enabled: ${cell.graph}`,
    '    path: extracted/domain/concept-map.yaml',
    '    neighbors: 1',
    '    search-expansion: false',
    'deepsearch:',
    '  enabled: true\n  engine: langgraph',
    '  provider:',
    '    base-url: http://127.0.0.1:8091\n    model: Jundot--Qwen3.8-27B-oQ4e-mtp\n    api-key: local\n    allow-remote-endpoint: false\n    timeout-ms: 180000',
    `  coverage-ledger: ${cell.coverage}`,
    'server:',
    `  port: ${cell.port}`,
    '  rate-limit:\n    search-per-minute: 100000\n    deepsearch-per-minute: 100000',
  ];
  writeFileSync(cfg, lines.join('\n'));
  return cfg;
}

const RESULTS_DIR = path.join(REPO, 'test-results');

function listSnapshots() {
  try {
    return spawnSync('ls', [RESULTS_DIR], { encoding: 'utf8' })
      .stdout.split('\n')
      .filter((f) => f.startsWith('scenarios-all-') && f.endsWith('.json'))
      .sort();
  } catch {
    return [];
  }
}

function correctness(snap) {
  // WI-V1 judge metric: pass rate EXCLUDING pure latency-envelope failures — the shared
  // local LLM endpoint makes max_p95_ms noise that says nothing about an axis's value
  const rows = snap?.scenarios || [];
  let pass = 0;
  let total = 0;
  for (const r of rows) {
    total += 1;
    const fails = r.failures || [];
    const onlyLatency =
      r.pass === false && fails.length > 0 && fails.every((f) => f.check === 'max_p95_ms');
    if (r.pass === true || onlyLatency) pass += 1;
  }
  return { pass, total };
}

function runRunner(mode, ids, port, timeoutMs) {
  const before = new Set(listSnapshots());
  const r = spawnSync(
    'node',
    [
      'tests/scenarios/run.mjs',
      '--mode',
      mode,
      '--ids',
      ids.join(','),
      '--base',
      `http://127.0.0.1:${port}`,
      '--json',
    ],
    { encoding: 'utf8', cwd: PKG, timeout: timeoutMs, env: { ...process.env } },
  );
  const fresh = listSnapshots().filter((f) => !before.has(f));
  let snapshot = null;
  if (fresh.length) {
    try {
      snapshot = JSON.parse(
        spawnSync('cat', [path.join(RESULTS_DIR, fresh.at(-1))], { encoding: 'utf8' }).stdout,
      );
      snapshot.__file = fresh.at(-1);
    } catch {
      snapshot = null;
    }
  }
  return { status: r.status, snapshot, stderr: (r.stderr || '').slice(-400) };
}

async function main() {
  verifySubsets();
  if (DRY) {
    log(
      'dry-run: subsets verified,',
      SEARCH_SUBSET.length,
      'search +',
      DS_SUBSET.length,
      'ds ids,',
      CELLS.length,
      'cells',
    );
    return 0;
  }
  const tmp = mkdtempSync(path.join(tmpdir(), 'kqs-ablation-'));
  const report = {
    started_at: new Date().toISOString(),
    index_snapshot: 'tools/knowledge-query/index-data/kb.sqlite (frozen during run)',
    matrix_note:
      'coverage only touches deepsearch, rerank only touches search — the 4 missing cube cells carry no information',
    ds_subset_note:
      'design said 10 ds scenarios; inventory has 8 and the 3 fastest carry the coverage axis (time-box)',
    cells: [],
  };
  for (const cell of CELLS) {
    cell.port = 18310 + CELLS.indexOf(cell);
    const cfg = writeCellConfig(tmp, cell);
    const srv = spawn('node', ['server.ts', 'serve', '--config', cfg], {
      cwd: PKG,
      stdio: ['ignore', 'pipe', 'pipe'],
    });
    let up = false;
    for (let i = 0; i < 60 && !up; i++) {
      await new Promise((r) => setTimeout(r, 1000));
      try {
        const r2 = await fetch(`http://127.0.0.1:${cell.port}/health`);
        up = r2.ok;
      } catch {
        /* booting */
      }
    }
    if (!up) {
      report.cells.push({ name: cell.name, error: 'server failed to become healthy' });
      srv.kill('SIGKILL');
      continue;
    }
    const search = runRunner('search', SEARCH_SUBSET, cell.port, 600_000);
    const ds = cell.ds ? runRunner('deepsearch', DS_SUBSET, cell.port, 3_600_000) : null;
    const summarize = (snap) =>
      snap
        ? {
            file: path.basename(snap.__file || ''),
            total: snap.summary?.total,
            pass: snap.summary?.pass,
            fail: snap.summary?.fail,
            correctness: correctness(snap),
            p95_ms: p95(snap.scenarios || []),
            reds: (snap.scenarios || []).filter((s) => s.pass === false).map((s) => s.id),
          }
        : { error: 'no snapshot' };
    report.cells.push({
      name: cell.name,
      flags: { graph: cell.graph, rerank: cell.rerank, coverage: cell.coverage },
      search: summarize(search.snapshot),
      deepsearch: ds ? summarize(ds.snapshot) : 'skipped',
    });
    log(
      `cell ${cell.name}: search ${report.cells.at(-1).search.pass}/${report.cells.at(-1).search.total}`,
      ds ? `ds ${report.cells.at(-1).deepsearch.pass}/${report.cells.at(-1).deepsearch.total}` : '',
    );
    srv.kill('SIGKILL');
    await new Promise((r) => setTimeout(r, 1500));
  }
  rmSync(tmp, { recursive: true, force: true });

  // ---- axis judgements ----
  const byName = Object.fromEntries(report.cells.map((c) => [c.name, c]));
  const judge = [];
  const cp = (x) => x?.correctness?.pass ?? -1;
  const cmp = (a, b) => cp(a) - cp(b);
  if (byName.graph_only && byName.baseline) {
    judge.push({
      axis: 'graph',
      verdict:
        cmp(byName.graph_only.search, byName.baseline.search) >= 0 ? 'absorbed' : 'REGRESSED',
      detail: `graph-only correctness ${cp(byName.graph_only.search)}/${byName.graph_only.search?.correctness?.total ?? '?'} vs baseline ${cp(byName.baseline.search)}/${byName.baseline.search?.correctness?.total ?? '?'}`,
    });
  }
  if (byName['rerank-only'] && byName.baseline) {
    judge.push({
      axis: 'rerank',
      verdict:
        cmp(byName['rerank-only'].search, byName.baseline.search) >= 0 &&
        cp(byName['rerank-only'].search) > 0
          ? 'absorbed'
          : 'REGRESSED',
      detail: `rerank-only correctness ${cp(byName['rerank-only'].search)}/${byName['rerank-only'].search?.correctness?.total ?? '?'} vs baseline ${cp(byName.baseline.search)}/${byName.baseline.search?.correctness?.total ?? '?'}`,
    });
  }
  if (byName['coverage-only'] && byName.baseline && byName.all_on) {
    judge.push({
      axis: 'coverage',
      verdict:
        cmp(byName['coverage-only'].deepsearch, byName.baseline.deepsearch) >= 0 &&
        cmp(byName.all_on.deepsearch, byName.baseline.deepsearch) >= 0
          ? 'absorbed'
          : 'REGRESSED',
      detail: `coverage-only ds correctness ${cp(byName['coverage-only'].deepsearch)}/${byName['coverage-only'].deepsearch.correctness?.total ?? 0}, all-on ds ${cp(byName.all_on.deepsearch)}/${byName.all_on.deepsearch.correctness?.total ?? 0} vs baseline ${cp(byName.baseline.deepsearch)}/${byName.baseline.deepsearch.correctness?.total ?? 0}`,
    });
  }
  report.judgements = judge;

  // ---- write report ----
  const stamp = new Date().toISOString().replace(/[-:T]/g, '').slice(0, 15);
  const outDir = path.join(REPO, 'test-results');
  mkdirSync(outDir, { recursive: true });
  const jsonPath = path.join(outDir, `ablation-${stamp}.json`);
  writeFileSync(jsonPath, JSON.stringify(report, null, 1));
  const md = [
    `# ablation ${stamp}`,
    '',
    '| cell | search | deepsearch |',
    '|---|---|---|',
    ...report.cells.map(
      (c) =>
        `| ${c.name} | ${c.search?.correctness?.pass ?? '?'}/${c.search?.correctness?.total ?? '?'} correct (raw ${c.search?.pass ?? '?'}, p95 ${c.search?.p95_ms ?? '?'}ms) | ${
          c.deepsearch?.pass != null ? `${c.deepsearch.pass}/${c.deepsearch.total}` : 'skipped'
        } |`,
    ),
    '',
    ...judge.map((j) => `- **${j.axis}**: ${j.verdict} — ${j.detail}`),
  ].join('\n');
  writeFileSync(jsonPath.replace('.json', '.md'), md);
  log('report:', jsonPath);
  console.log(md);
  return judge.some((j) => j.verdict === 'REGRESSED') ? 1 : 0;
}

function p95(rows) {
  const xs = rows
    .map((r) => Number(r.ms))
    .filter((n) => Number.isFinite(n))
    .sort((a, b) => a - b);
  return xs.length ? xs[Math.min(xs.length - 1, Math.floor(xs.length * 0.95))] : null;
}

main()
  .then((code) => process.exit(code ?? 0))
  .catch((e) => {
    console.error('[ablation] failed:', e);
    process.exit(1);
  });
