#!/usr/bin/env node
/**
 * wi11-sample-audit.mjs — WI11 N=50 code-impact closure sample audit.
 *
 * Stratified deterministic sample over a live analysis-denominator-v1 report: 50
 * code-impact main-entry-population dispositions covering ALL three closure branches
 * (leaf / main-scope callee / external-only callee), each re-derived from the raw
 * artifacts (usages.ndjson CALL rows + calls.ndjson resolved edges + symbols.ndjson
 * main set) rather than trusting the disposition label. Any mismatch fails loud
 * (exit 1); the audit result persists as an artifact for the plan record.
 *
 * Usage: node tools/wi11-sample-audit.mjs --denominator _tmp/wi11/denom.json \
 *          --root analyzed --out _tmp/wi11/code-impact-sample-audit.json [--n 50]
 */
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');

function readNdjson(file) {
  return fs.readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

function branchOf(reason) {
  if (reason.startsWith('no call expressions in nop-code usages export')) return 'leaf';
  if (reason.includes('resolved targets include main-scope method(s)')) return 'main-scope-callee';
  if (reason.includes('resolved targets outside main scope') || reason.includes('only non-main targets')) return 'external-only-callee';
  if (reason.includes('no resolved callee edges')) return 'external-only-callee';
  return 'other';
}

export function stratifiedSample(dispositions, n = 50) {
  const impact = dispositions.filter((d) => d.surface === 'code-impact' && d.checkId === 'main-entry-population');
  const byBranch = new Map();
  for (const d of impact) {
    const b = branchOf(d.reason);
    if (!byBranch.has(b)) byBranch.set(b, []);
    byBranch.get(b).push(d);
  }
  const branches = ['leaf', 'main-scope-callee', 'external-only-callee'];
  for (const b of branches) {
    if (!byBranch.get(b)?.length) throw new Error(`sample audit: no dispositions in branch ${b} — audit cannot cover all three closure branches`);
  }
  const perBranch = Math.max(1, Math.floor(n / branches.length));
  const sample = [];
  for (const b of branches) {
    const pool = [...byBranch.get(b)].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
    const step = pool.length / perBranch;
    for (let i = 0; i < perBranch; i++) sample.push(pool[Math.floor(i * step)]);
  }
  let k = 0;
  const rest = [...impact].sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  while (sample.length < n && k < rest.length) {
    if (!sample.some((s) => s.id === rest[k].id)) sample.push(rest[k]);
    k++;
  }
  sample.sort((x, y) => (x.id < y.id ? -1 : x.id > y.id ? 1 : 0));
  return { sample, branchCounts: Object.fromEntries(branches.map((b) => [b, byBranch.get(b).length])) };
}

export function auditReport({ denominatorReport, root, n = 50 }) {
  const { sample, branchCounts } = stratifiedSample(denominatorReport.dispositions, n);
  const codegraph = path.join(root, 'erp-codegraph');
  const symbols = readNdjson(path.join(codegraph, 'symbols.ndjson'));
  const calls = readNdjson(path.join(codegraph, 'calls.ndjson'));
  const usages = readNdjson(path.join(codegraph, 'usages.ndjson'));
  const isMain = (s) => s.language === 'JAVA' && typeof s.filePath === 'string' && s.filePath.includes('/src/main/java/');
  const mainIds = new Set(symbols.filter((s) => isMain(s) && s.kind === 'METHOD').map((s) => s.id));
  const callRows = new Map();
  let callRowCount = 0;
  for (const u of usages) {
    if (u.kind !== 'CALL' || !u.enclosingSymbolId) continue;
    callRowCount++;
    callRows.set(u.enclosingSymbolId, (callRows.get(u.enclosingSymbolId) || 0) + 1);
  }
  const outEdges = new Map();
  for (const c of calls) {
    if (!outEdges.has(c.callerId)) outEdges.set(c.callerId, new Set());
    outEdges.get(c.callerId).add(c.calleeId);
  }
  const rows = [];
  let mismatches = 0;
  for (const d of sample) {
    const sym = symbols.find((s) => (s.qualifiedName ?? s.id) === d.id);
    if (!sym || !mainIds.has(sym.id)) throw new Error(`sample audit: disposition id ${d.id} is not a main-scope method in symbols.ndjson`);
    const rowsN = callRows.get(sym.id) || 0;
    const targets = outEdges.get(sym.id) ? [...outEdges.get(sym.id)] : [];
    const inMain = targets.filter((t) => mainIds.has(t));
    const expectedBranch = rowsN === 0 && targets.length === 0 ? 'leaf'
      : inMain.length > 0 ? 'main-scope-callee' : 'external-only-callee';
    const artifactPhrasingOk = d.reason.startsWith('no call expressions in nop-code usages export')
      ? !/calls nothing/.test(d.reason)
      : true;
    const ok = expectedBranch === branchOf(d.reason) && d.disposition === 'modeled' && artifactPhrasingOk
      && (expectedBranch !== 'leaf' || rowsN === 0);
    if (!ok) mismatches++;
    rows.push({ id: d.id, disposition: d.disposition, reason: d.reason, evidenceSurface: d.evidenceSurface,
      artifactFacts: { usagesCallRows: rowsN, resolvedTargets: targets.length, resolvedTargetsInMain: inMain.length },
      derivedBranch: expectedBranch, declaredBranch: branchOf(d.reason), artifactReferenceReasonOnly: artifactPhrasingOk, ok });
  }
  const result = {
    schema: 'wi11-code-impact-sample-audit-v1',
    sampleSize: rows.length,
    requiredBranches: ['leaf', 'main-scope-callee', 'external-only-callee'],
    branchesCovered: [...new Set(rows.map((r) => r.derivedBranch))].sort(),
    liveBranchTotals: branchCounts,
    usagesCallRowCount: callRowCount,
    mismatches,
    pass: mismatches === 0 && rows.length === Math.min(n, sample.length) && ['leaf', 'main-scope-callee', 'external-only-callee'].every((b) => rows.some((r) => r.derivedBranch === b)),
    rows,
  };
  if (!result.pass) throw new Error(`sample audit FAILED: mismatches=${mismatches} rows=${rows.length}`);
  return result;
}

function main(argv) {
  const opt = (name) => {
    const i = argv.indexOf(name);
    return i >= 0 && argv[i + 1] ? argv[i + 1] : null;
  };
  const denomFile = opt('--denominator') ?? path.join(REPO, '_tmp', 'wi11', 'denom.json');
  const root = opt('--root') ?? path.join(REPO, 'analyzed');
  const out = opt('--out') ?? path.join(REPO, '_tmp', 'wi11', 'code-impact-sample-audit.json');
  const n = Number(opt('--n') ?? 50);
  const report = JSON.parse(fs.readFileSync(denomFile, 'utf8'));
  const result = auditReport({ denominatorReport: report, root, n });
  fs.mkdirSync(path.dirname(out), { recursive: true });
  fs.writeFileSync(out, `${JSON.stringify(result, null, 2)}\n`);
  console.log(`sample-audit: n=${result.sampleSize} branches=[${result.branchesCovered.join(',')}] mismatches=${result.mismatches} pass=${result.pass} -> ${out}`);
  return 0;
}

if (process.argv[1] && process.argv[1].endsWith('wi11-sample-audit.mjs')) process.exit(main(process.argv.slice(2)));
