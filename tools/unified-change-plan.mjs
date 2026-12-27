#!/usr/bin/env node
// unified-change-plan.mjs — M5-WI13 read-only unified change plan projection.
//
// Consumes five change-pattern-v1 modes, tools/derived-family.mjs output (or the
// three WI10 reports), tools/change-plan.mjs P/D/F/V + artifact-graph.sqlite,
// string-bindings and code-impact, and deterministically emits unified-change-plan-v1:
//   {schema, runId, pattern, change, sets, evidence, epistemic, unverified}
//
//   node tools/unified-change-plan.mjs --pattern <id> --entity <Entity>
//     [--action <name>] [--key <key>] [--field <field>]
//     [--derived <derived-family-report.json>] [--out <path>]
//     [--strict] [--out-protected-check]
//
// Exit codes: 0 normal; 1 --strict with an empty P/D/F/V set or V lacking a real
// verification command; 2 usage / unknown pattern / missing entity / closed-key
// violation / --out under analyzed/.
// No clock timestamps; never writes analyzed/ or the sibling ERP checkout.

import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { spawnSync } from 'node:child_process';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { DatabaseSync } from 'node:sqlite';

import { computeDerivedFamilyModel, canonicalJson, sha256 } from './derived-family.mjs';

export { canonicalJson, sha256 };

const PROGRAM = 'unified-change-plan.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..');
const PATTERN_DIR = path.join(HERE, 'data', 'change-patterns');
const DATA_DIR = path.join(HERE, 'data');
const DEFAULT_DERIVED = path.join(DATA_DIR, 'derived-family-report.json');
const SHADOWS = path.join(DATA_DIR, 'shadow-entities-report.json');
const LAYOUTS = path.join(DATA_DIR, 'layout-override-report.json');
const GRAPH = path.join(REPO, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');
const CALIBRATION = path.join(DATA_DIR, 'change-recall-calibration.json');
const BENCHMARK = path.join(REPO, 'docs', 'analysis', '2026-12-27-1145-change-set-recall-benchmark.json');
const STRING_BINDINGS = path.join(REPO, 'analyzed', 'erp-string-bindings', 'edges.json');
const CODEGRAPH = path.join(REPO, 'analyzed', 'erp-codegraph');
const ERP_DEFAULT = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';

export const SCHEMA = 'unified-change-plan-v1';
export const TOP_KEYS = ['schema', 'runId', 'pattern', 'change', 'sets', 'evidence', 'epistemic', 'unverified'];
export const SETS_KEYS = ['P', 'D', 'F', 'V'];
export const SET_ITEM_KEYS = ['id', 'kind', 'source', 'evidenceRef', 'epistemic', 'reason'];
export const CHANGE_KEYS = ['entity', 'action', 'key', 'field'];
export const EVIDENCE_KEYS = ['surface', 'path', 'lines'];
export const UNVERIFIED_KEYS = ['id', 'reason', 'evidenceRef'];
export const SOURCES = ['pattern', 'derived-family', 'artifact-graph', 'string-bindings', 'code-impact', 'converter'];
export const EPISTEMICS = ['measured', 'heuristic', 'judged'];

export const PATTERN_TO_CHANGE_KIND = Object.freeze({
  'add-persisted-field': 'add-column',
  'add-state-transition-policy': 'add-state-transition',
  'add-action-processor': 'add-action',
  'override-delta-bean': 'override-delta-bean',
  'add-config-key-switch': 'add-config-key',
});
const PATTERN_KEYS = ['id', 'schemaVersion', 'primary', 'P', 'D', 'F', 'V', 'source', 'calibration', 'epistemic'];
const OPTIONAL_PATTERN_KEYS = new Set(['attribution']);

export class UnifiedPlanError extends Error {
  constructor(message, code = 'E_INPUT', exit = 2) {
    super(message);
    this.name = 'UnifiedPlanError';
    this.code = code;
    this.exit = exit;
  }
}

const utf8 = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
const uniqSorted = (xs) => [...new Set(xs)].sort(utf8);
const readJson = (file, label) => {
  if (!existsSync(file)) throw new UnifiedPlanError(`missing ${label}: ${file}`, 'E_IO');
  try {
    return JSON.parse(readFileSync(file, 'utf8'));
  } catch (e) {
    throw new UnifiedPlanError(`invalid JSON ${label} ${file}: ${e.message}`, 'E_IO');
  }
};
const safeReadJson = (file) => (existsSync(file) ? readJson(file, path.basename(file)) : null);

export function assertClosedKeys(obj, expected, label, optional = []) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new UnifiedPlanError(`${label}: expected object`, 'E_CLOSED_KEYS');
  }
  const want = [...expected].sort(utf8);
  const optionalSet = new Set(optional);
  for (const k of Object.keys(obj).sort(utf8)) {
    if (!want.includes(k) && !optionalSet.has(k)) {
      throw new UnifiedPlanError(`${label}: unknown key ${k}`, 'E_CLOSED_KEYS');
    }
  }
  for (const k of want) {
    if (!optionalSet.has(k) && !Object.hasOwn(obj, k)) {
      throw new UnifiedPlanError(`${label}: missing key ${k}`, 'E_CLOSED_KEYS');
    }
  }
}

export function assertOutPath(out, protectedCheck = false) {
  if (!out) return;
  const rel = path.relative(REPO, path.resolve(out)).split(path.sep).join('/');
  if (rel.startsWith('..') || path.isAbsolute(rel)) {
    throw new UnifiedPlanError(`--out must stay inside repo: ${out}`, 'E_OUT');
  }
  if (rel.split('/').includes('analyzed')) {
    const tag = protectedCheck ? 'protected-output-check: ' : '';
    throw new UnifiedPlanError(`${tag}refuse to write protected analyzed/: ${out}`, 'E_OUT');
  }
}

export function parseArgs(argv) {
  const opts = {
    pattern: null, entity: null, action: null, key: null, field: null,
    derived: DEFAULT_DERIVED, out: null, strict: false, outProtectedCheck: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--pattern') opts.pattern = argv[++i];
    else if (a === '--entity') opts.entity = argv[++i];
    else if (a === '--action') opts.action = argv[++i];
    else if (a === '--key') opts.key = argv[++i];
    else if (a === '--field') opts.field = argv[++i];
    else if (a === '--derived') opts.derived = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--strict') opts.strict = true;
    else if (a === '--out-protected-check') opts.outProtectedCheck = true;
    else throw new UnifiedPlanError(`usage: unknown argument ${a}`, 'E_USAGE');
  }
  if (!opts.pattern || !opts.entity) {
    throw new UnifiedPlanError('usage: --pattern <id> --entity <Entity> are required', 'E_USAGE');
  }
  assertOutPath(opts.out, opts.outProtectedCheck);
  return opts;
}

export function loadPattern(id) {
  const file = path.join(PATTERN_DIR, `${id}.json`);
  if (!Object.hasOwn(PATTERN_TO_CHANGE_KIND, id) || !existsSync(file)) {
    throw new UnifiedPlanError(`unknown pattern ${id}`, 'E_USAGE');
  }
  const pat = readJson(file, id);
  assertClosedKeys(pat, PATTERN_KEYS, `pattern ${id}`, [...OPTIONAL_PATTERN_KEYS]);
  if (pat.schemaVersion !== 'change-pattern-v1' || pat.id !== id) {
    throw new UnifiedPlanError(`pattern ${id}: schemaVersion/id mismatch`, 'E_CLOSED_KEYS');
  }
  if (pat.epistemic !== 'heuristic') {
    throw new UnifiedPlanError(`pattern ${id}: epistemic must be heuristic`, 'E_CLOSED_KEYS');
  }
  for (const k of ['P', 'D', 'F', 'V', 'source']) {
    if (!Array.isArray(pat[k]) || pat[k].length === 0) {
      throw new UnifiedPlanError(`pattern ${id}: ${k} must be a non-empty array`, 'E_CLOSED_KEYS');
    }
  }
  return pat;
}

const rel = (p) => path.relative(REPO, path.resolve(p)).split(path.sep).join('/');
const ruleRef = (pattern, bucket, index) =>
  `tools/data/change-patterns/${pattern}.json#${bucket}[${index}]`;
const item = (id, kind, source, evidenceRef, epistemic, reason) => {
  if (!SOURCES.includes(source)) throw new UnifiedPlanError(`bad source ${source}`, 'E_MODEL');
  if (!EPISTEMICS.includes(epistemic)) throw new UnifiedPlanError(`bad epistemic ${epistemic}`, 'E_MODEL');
  assertClosedKeys({ id, kind, source, evidenceRef, epistemic, reason }, SET_ITEM_KEYS, 'set item');
  return { id, kind, source, evidenceRef, epistemic, reason };
};

// Pattern obligations are static predictions; epistemic never becomes `proved`.
const VERIFICATION_COMMANDS = Object.freeze({
  'MC-01': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --checks MC-01',
  'MC-02': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --checks MC-02',
  'MC-03': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --checks MC-03',
  'MC-04': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --checks MC-04',
  'MC-05': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --checks MC-05',
  'MC-06': 'node tools/check-model-consistency.mjs --model analyzed/erp-model --orm analyzed/erp-orm --fsm ' +
    path.join(ERP_DEFAULT, 'state-machines') + ' --checks MC-06',
  'fsm-check': 'node tools/fsm-check.mjs --report _tmp/wi13/fsm.json ' +
    path.join(ERP_DEFAULT, '_dump/nop-app/nop/schema/biz/state-machine.xdef') +
    ' ' + path.join(ERP_DEFAULT, 'state-machines/generated/{entity}StateMachine.fsm.xml'),
  'matrix-test': 'npm run check:proofs',
  'entity-_cases': 'npm run check:proofs',
  'feat-attr': 'node tools/ingest-feature-registry.mjs --recipe action-features --id {entity}',
  'test-cases': 'npm run check:proofs',
  'delta-override-test': 'npm run check:proofs',
  'config-key-no-consumer': 'node tools/check-config-keys.mjs --data analyzed/erp-config --json',
  'test-yaml-override': 'node tools/check-config-keys.mjs --data analyzed/erp-config --json',
  'layout-missing-props': 'npm run check:proofs',
  'missing-derived-slots': 'npm run check:proofs',
});

export function verificationCommandFor(obligation, entity) {
  const cmd = VERIFICATION_COMMANDS[obligation];
  return cmd ? cmd.replaceAll('{entity}', entity) : null;
}

export function hasVerificationCommand(setItem) {
  return /\b(?:node|npm run|pnpm|bin\/kms)\s+\S+/.test(setItem.reason);
}

// `input` for runId = ucp- + sha256(canonicalJson(input))[0:16] is the full
// deterministic report body excluding schema and runId; no clock timestamps.
export function computeRunId(reportBody) {
  return 'ucp-' + sha256(canonicalJson(reportBody)).slice(0, 16);
}

export function strictViolations(plan) {
  const violations = [];
  for (const k of SETS_KEYS) {
    if (!Array.isArray(plan.sets[k]) || plan.sets[k].length === 0) {
      violations.push(`empty set ${k}`);
    }
  }
  const missing = (plan.sets.V || []).filter((x) => !hasVerificationCommand(x));
  if (missing.length) violations.push(`V lacking verification command: ${missing.length}`);
  return violations;
}

function derivedEpistemic(reason) {
  if (/measured \(epistemic=measured\)/.test(reason)) return 'measured';
  if (/^judged:/.test(reason)) return 'judged';
  return 'heuristic';
}

function derivedKind(bucket, id) {
  if (bucket === 'P') return 'must-hand-edit';
  if (bucket === 'D') {
    if (id.includes('every-regen')) return 'regenerate-every-regen';
    if (id.includes(':once:')) return 'regenerate-once';
    return 'regenerate-once';
  }
  if (bucket === 'F') return 'dependency-impact';
  return 'verification-obligation';
}

function obligationOf(id) {
  const m = /^V:([^:]+):/.exec(id) || /^([A-Za-z0-9_-]+)$/.exec(id);
  return m ? m[1] : null;
}

// Consume tools/derived-family.mjs output (derived-family-model-v1) or compute it
// read-only from the three WI10 reports. The temporary change input lives in the OS
// temp dir, never inside analyzed/ or the repo.
function consumeDerivedFamily({ derived, entity, field, graph }) {
  const doc = readJson(derived, 'derived input');
  if (doc.schema === 'derived-family-model-v1') {
    assertClosedKeys(doc, ['schema', 'runId', 'sourceHeads', 'nodes', 'edges', 'sets'], 'derived-family-model-v1');
    assertClosedKeys(doc.sets, SETS_KEYS, 'derived-family-model-v1.sets');
    return { model: doc, sets: doc.sets, fromModel: true };
  }
  const changeFile = path.join(mkdtempSync(path.join(tmpdir(), 'ucp-change-')), 'change.json');
  try {
    writeFileSync(changeFile, JSON.stringify({
      schema: 'derived-change-input-v1',
      familyModelPath: 'tools/data/derived-family-report.json',
      change: { kind: 'add-column', entity, ...(field ? { field } : {}) },
    }));
    const { report, sets } = computeDerivedFamilyModel({
      model: derived, shadows: SHADOWS, layouts: LAYOUTS, change: changeFile, graph,
    });
    return { model: report, sets, fromModel: false };
  } finally {
    rmSync(path.dirname(changeFile), { recursive: true, force: true });
  }
}

// Read-only consumption of the pinned change-plan.mjs projection (exit 1 on
// D recall < 1 is absorbed; no --calibration is ever passed).
function consumeChangePlan(pattern, entity, action, key) {
  const args = ['--pattern', pattern];
  if (key) args.push('--key', key);
  else args.push('--entity', entity);
  if (action) args.push('--action', action);
  const r = spawnSync(process.execPath, [path.join(HERE, 'change-plan.mjs'), ...args], {
    cwd: REPO, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
  if (r.status !== 0 && r.status !== 1) {
    throw new UnifiedPlanError(`change-plan.mjs failed (${r.status}): ${r.stderr.trim()}`, 'E_IO');
  }
  try {
    return JSON.parse(r.stdout);
  } catch (e) {
    throw new UnifiedPlanError(`change-plan.mjs output not JSON: ${e.message}`, 'E_IO');
  }
}

function graphFItems(entity) {
  if (!existsSync(GRAPH) || !entity) return { items: [], unresolved: [] };
  const db = new DatabaseSync(GRAPH, { readOnly: true });
  try {
    const kinds = ['injects', 'binds-by-name', 'grants', 'calls', 'overrides', 'derives-from', 'displays'];
    const out = [];
    for (const kind of kinds) {
      const rows = db.prepare(`select from_id, to_id, via, provenance, epistemic, unresolved
        from artifact_edges where edge_kind=? and (from_id like ? or to_id like ?)
        order by from_id, to_id limit 5`).all(kind, `%${entity}%`, `%${entity}%`);
      for (const r of rows) {
        if (r.unresolved) continue;
        const epi = EPISTEMICS.includes(r.epistemic) ? r.epistemic : 'heuristic';
        out.push(item(`ag:F:${kind}:${r.from_id}:${r.to_id}`, 'dependency-impact', 'artifact-graph',
          'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges', epi,
          `${epi} graph edge edge_kind=${kind} via=${r.via} provenance=${r.provenance}: ${r.from_id} -> ${r.to_id}`));
      }
    }
    return { items: out, unresolved: [] };
  } finally {
    db.close();
  }
}

function stringBindingFItems(entity) {
  const data = safeReadJson(STRING_BINDINGS);
  if (!data || !Array.isArray(data.edges) || !entity) return [];
  const byType = new Map();
  for (const e of data.edges) {
    if (!e.to?.includes(entity) && !e.from?.includes(entity) && !e.file?.includes(`/${entity}/`)) continue;
    if (!byType.has(e.type)) byType.set(e.type, e);
  }
  const out = [];
  for (const [type, e] of [...byType.entries()].sort((a, b) => utf8(a[0], b[0]))) {
    const epi = EPISTEMICS.includes(e.epistemic) ? e.epistemic : 'measured';
    out.push(item(`sb:F:${type}:${e.from}:${e.to}`, 'dependency-impact', 'string-bindings',
      `${e.file}:${e.line}`, epi,
      `${epi} string-binding edge type=${type} via=${e.via || 'n/a'} resolutionTier=${e.resolutionTier || 'n/a'}: ${e.from} -> ${e.to}`));
  }
  return out;
}

function codeImpactFItems(entity) {
  if (!entity || !existsSync(path.join(CODEGRAPH, 'calls.ndjson'))) return null;
  const orm = safeReadJson(path.join(REPO, 'analyzed', 'erp-orm', 'indexes.json'));
  const fqcn = Object.keys(orm?.entityToModule || {}).find((k) => k.endsWith(`.${entity}`));
  const domain = fqcn ? (fqcn.match(/^app\.erp\.([^.]+)\.dao\.entity\./) || [])[1] : null;
  if (!domain) return null;
  const symbol = `app.erp.${domain}.service.entity.${entity}BizModel#defaultPrepareSave`;
  const r = spawnSync(process.execPath, [path.join(HERE, 'code-impact.mjs'), '--data', CODEGRAPH,
    '--symbol', symbol, '--depth', '1', '--json'], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });
  if (r.status !== 0) return null;
  const rep = JSON.parse(r.stdout);
  const fact = (rep.facts || []).find((f) => f.kind === 'direct-callers');
  if (!fact) return null;
  const approx = fact.value?.approx || 'upper';
  const epi = approx === 'exact' ? 'measured' : 'heuristic';
  return item(`ci:F:${symbol}`, 'dependency-impact', 'code-impact',
    'analyzed/erp-codegraph/calls.ndjson via tools/code-impact.mjs', epi,
    `${epi} graph-algebra reverse call closure symbol=${symbol} approx=${approx} directCallers=${fact.value?.count || 0}`);
}

function evidenceEntries(sets, pattern) {
  const out = new Map();
  const add = (surface, p, lines) => {
    if (!p || typeof p !== 'string') return;
    const clean = p.split('#')[0].split(' via ')[0].split(';')[0].trim();
    if (!clean || clean.includes('{')) return;
    const lineMatch = /:(\d+)$/.exec(clean);
    const pathValue = lineMatch ? clean.slice(0, lineMatch.index) : clean;
    const line = lines ?? (lineMatch ? Number(lineMatch[1]) : undefined);
    if (!pathValue.includes('/') && !/\.(json|ndjson|sqlite|xml|yaml|mjs|md)$/.test(pathValue)) return;
    const key = `${surface}|${pathValue}|${line ?? ''}`;
    const rec = { surface, path: pathValue };
    if (line !== undefined) rec.lines = line;
    out.set(key, rec);
  };
  add('pattern', ruleRef(pattern, 'P', 0));
  add('derived-family', 'tools/data/derived-family-report.json');
  add('derived-family', 'tools/data/shadow-entities-report.json');
  add('derived-family', 'tools/data/layout-override-report.json');
  add('artifact-graph', 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges');
  add('string-bindings', 'analyzed/erp-string-bindings/edges.json');
  add('code-impact', 'analyzed/erp-codegraph/calls.ndjson');
  add('converter', 'docs/context/project-context.md#Verification Commands');
  add('calibration', 'tools/data/change-recall-calibration.json');
  add('calibration', rel(BENCHMARK));
  for (const k of SETS_KEYS) {
    for (const it of sets[k]) add(it.source, it.evidenceRef);
  }
  return [...out.values()].sort((a, b) =>
    utf8(a.surface, b.surface) || utf8(a.path, b.path) || utf8(String(a.lines ?? ''), String(b.lines ?? '')));
}

function unverifiedEntries(pattern, changePlan, unresolvedInputs) {
  const out = [];
  out.push({
    id: `unverified:pattern-heuristic:${pattern}`,
    reason: 'change-pattern-v1 epistemic=heuristic; E-8 calibration did not upgrade this mode to measured; static prediction is never proved',
    evidenceRef: ruleRef(pattern, 'epistemic', 0).replace('#epistemic[0]', '#epistemic'),
  });
  out.push({
    id: 'unverified:recall-residual-553',
    reason: 'E-8 15-commit truth matrix: D 21/34=62%, handEdit 6/559=1%, residual=553 unmatched hand edits; uncalibrated predictions stay heuristic and are not promoted to measured',
    evidenceRef: `tools/data/change-recall-calibration.json; ${rel(BENCHMARK)}`,
  });
  const absent = [
    ...(changePlan.P || []).filter((x) => x.status !== 'present').map((x) => `P:${x.reason || x.evidence || 'unresolved'}`),
    ...((changePlan.D?.absent) || []).map((x) => `D:${x.reason || 'unresolved'}`),
    ...(changePlan.F || []).filter((x) => x.status !== 'present').map((x) => `F:${x.via}:${x.reason || 'inputs-absent'}`),
    ...unresolvedInputs,
  ];
  absent.slice(0, 24).forEach((msg, idx) => out.push({
    id: `unverified:inputs-absent:${String(idx + 1).padStart(2, '0')}`,
    reason: `inputs-absent / unresolved projection (${absent.length} total): ${msg}`,
    evidenceRef: 'packages/kms-search/index-data/artifact-graph.sqlite#artifact_edges; tools/change-plan.mjs#P/D/F',
  }));
  return out;
}

export function computeUnifiedChangePlan(opts) {
  const pattern = loadPattern(opts.pattern);
  const change = { entity: opts.entity };
  if (opts.action) change.action = opts.action;
  if (opts.key) change.key = opts.key;
  if (opts.field) change.field = opts.field;

  const derivedPath = opts.derived ? path.resolve(opts.derived) : DEFAULT_DERIVED;
  const derived = consumeDerivedFamily({
    derived: derivedPath, entity: opts.entity, field: opts.field, graph: GRAPH,
  });
  // An explicit derived-family-model-v1 (tools/derived-family.mjs output) is
  // consumed as the authoritative P/D/F/V projection; the default three-report
  // path additionally joins pattern rules, change-plan.mjs and the graph faces.
  if (derived.fromModel) {
    const sets = { P: [], D: [], F: [], V: [] };
    for (const k of SETS_KEYS) {
      for (const [idx, e] of (derived.sets[k] || []).entries()) {
        const epi = derivedEpistemic(e.reason);
        if (k === 'V') {
          const obligation = obligationOf(e.id);
          const cmd = obligation ? verificationCommandFor(obligation, opts.entity) : null;
          sets.V.push(item(`ucp:V:${derived.model.runId}:${e.id}`, 'verification-obligation', 'converter',
            e.evidence || `derived-family-model-v1#sets.V[${idx}]`, 'heuristic',
            cmd ? `verification obligation ${obligation}: ${cmd} (${e.reason})`
              : `verification obligation ${obligation || e.id} without a mapped real command (${e.reason})`));
          continue;
        }
        sets[k].push(item(`ucp:${k}:${derived.model.runId}:${e.id}`, derivedKind(k, e.id),
          'derived-family', e.evidence || `derived-family-model-v1#sets.${k}[${idx}]`, epi, e.reason));
      }
      sets[k].sort((a, b) => utf8(a.id, b.id));
    }
    const evidence = evidenceEntries(sets, pattern.id);
    const unverified = unverifiedEntries(pattern.id, { P: [], D: { absent: [] }, F: [] }, []);
    const body = { pattern: pattern.id, change, sets, evidence, epistemic: 'heuristic', unverified };
    assertClosedKeys(body, TOP_KEYS, 'unified-change-plan-v1 body', ['schema', 'runId']);
    return { schema: SCHEMA, runId: computeRunId(body), ...body };
  }
  const changePlan = consumeChangePlan(pattern.id, opts.entity, opts.action, opts.key);
  const sets = { P: [], D: [], F: [], V: [] };
  const seen = { P: new Set(), D: new Set(), F: new Set(), V: new Set() };
  const unresolvedInputs = [];
  const push = (bucket, it) => {
    if (seen[bucket].has(it.id)) return;
    seen[bucket].add(it.id);
    sets[bucket].push(it);
  };

  // 1. Derived-family model items (WI12 / three WI10 reports).
  const modelId = derived.model.runId || 'derived-family';
  for (const k of SETS_KEYS) {
    for (const [idx, e] of (derived.sets[k] || []).entries()) {
      const epi = derivedEpistemic(e.reason);
      if (k === 'V') {
        const obligation = obligationOf(e.id);
        const cmd = obligation ? verificationCommandFor(obligation, opts.entity) : null;
        push('V', item(`ucp:V:${modelId}:${e.id}`, 'verification-obligation', 'converter',
          e.evidence || `tools/data/derived-family-report.json#sets.${k}[${idx}]`, 'heuristic',
          cmd
            ? `verification obligation ${obligation}: ${cmd} (${e.reason})`
            : `verification obligation ${obligation || e.id} without a mapped real command (${e.reason})`));
        continue;
      }
      if (/absent-slot|missing\[/.test(e.evidence || '')) {
        unresolvedInputs.push(`derived-family ${k}:${e.id} ${e.evidence}`);
      }
      push(k, item(`ucp:${k}:${modelId}:${e.id}`, derivedKind(k, e.id), 'derived-family',
        e.evidence || `tools/data/derived-family-report.json#sets.${k}[${idx}]`, epi, e.reason));
    }
  }

  // 2. change-plan.mjs P/D/F/V items (pattern rules joined with real data faces).
  for (const [idx, e] of (changePlan.P || []).entries()) {
    if (e.status !== 'present' || !e.evidence) {
      unresolvedInputs.push(`change-plan P[${idx}]: ${e.reason || 'unresolved'}`);
      continue;
    }
    push('P', item(`ucp:P:pattern:${pattern.id}:${idx}`, 'must-hand-edit', 'pattern',
      e.evidence, 'heuristic',
      `hand-edit obligation ${e.artifact || 'orm-model'} located=${e.locate || 'entity source file'} provenance=${e.provenance || 'name-match'} (heuristic)`));
  }
  for (const [idx, e] of ((changePlan.D?.derived) || []).entries()) {
    if (e.status !== 'present' || !e.evidence) {
      unresolvedInputs.push(`change-plan D[${idx}]: ${e.reason || 'unresolved'}`);
      continue;
    }
    const regen = e.regenerate === 'always' ? 'every-regen' : 'once';
    push('D', item(`ucp:D:pattern:${pattern.id}:${idx}`,
      regen === 'every-regen' ? 'regenerate-every-regen' : 'regenerate-once',
      'pattern', e.evidence, 'heuristic',
      `regenerate=${regen} family=${e.family || 'n/a'} artifact=${e.artifact || e.ruleId || 'derived'} (heuristic pattern rule)`));
  }
  for (const [idx, e] of (changePlan.F || []).entries()) {
    if (e.status !== 'present') {
      unresolvedInputs.push(`change-plan F:${e.via}: ${e.reason || 'inputs-absent'}`);
      continue;
    }
    const source = e.via === 'view-action' ? 'string-bindings'
      : e.via === 'calls' && String(e.evidence).includes('code-impact') ? 'code-impact'
        : 'pattern';
    // Pattern projection stays heuristic until E-8; the underlying edge's own
    // epistemic is recorded in the reason, never promoted as this item's claim.
    const epi = source === 'pattern' ? 'heuristic'
      : (EPISTEMICS.includes(e.edgeEpistemic) ? e.edgeEpistemic : 'heuristic');
    push('F', item(`ucp:F:pattern:${pattern.id}:${idx}`, 'dependency-impact', source,
      e.evidence || ruleRef(pattern.id, 'F', idx), epi,
      `${epi} dependency impact via=${e.via} direction=${e.direction || 'n/a'} mechanism=${e.mechanism || 'n/a'} provenance=${e.provenance || 'platform-rule'} edgeEpistemic=${e.edgeEpistemic || 'n/a'}`));
  }
  for (const [idx, v] of (pattern.V || []).entries()) {
    for (const obligation of v.ids || []) {
      const cmd = verificationCommandFor(obligation, opts.entity);
      push('V', item(`ucp:V:pattern:${pattern.id}:${obligation}`, 'verification-obligation', 'converter',
        ruleRef(pattern.id, 'V', idx), 'heuristic',
        cmd
          ? `verification obligation ${obligation} (family=${v.family}): ${cmd}`
          : `verification obligation ${obligation} without a mapped real command`));
    }
  }

  // 3. Real graph / string-bindings / code-impact evidence channels for F.
  for (const it of graphFItems(opts.entity).items) push('F', it);
  for (const it of stringBindingFItems(opts.entity)) push('F', it);
  const ci = codeImpactFItems(opts.entity);
  if (ci) push('F', ci);
  else if (opts.entity) unresolvedInputs.push('code-impact defaultPrepareSave symbol absent (inputs-absent)');

  for (const k of SETS_KEYS) sets[k].sort((a, b) => utf8(a.id, b.id));
  const evidence = evidenceEntries(sets, pattern.id);
  const unverified = unverifiedEntries(pattern.id, changePlan, unresolvedInputs);
  const body = { pattern: pattern.id, change, sets, evidence, epistemic: 'heuristic', unverified };
  assertClosedKeys(body, TOP_KEYS, 'unified-change-plan-v1 body', ['schema', 'runId']);
  const runId = computeRunId(body);
  return { schema: SCHEMA, runId, ...body };
}

export function main(argv = process.argv.slice(2)) {
  try {
    const opts = parseArgs(argv);
    const plan = computeUnifiedChangePlan(opts);
    const violations = opts.strict ? strictViolations(plan) : [];
    if (violations.length) {
      throw new UnifiedPlanError(`strict: ${violations.join('; ')}`, 'E_STRICT', 1);
    }
    const text = JSON.stringify(plan, null, 2) + '\n';
    if (opts.out) {
      mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      writeFileSync(opts.out, text, 'utf8');
      const counts = SETS_KEYS.map((k) => `${k}=${plan.sets[k].length}`).join(' ');
      process.stdout.write(`unified-change-plan: ${plan.runId} pattern=${plan.pattern} ${counts} unverified=${plan.unverified.length} out=${opts.out}\n`);
    } else {
      process.stdout.write(text);
    }
    return 0;
  } catch (e) {
    process.stderr.write(`${PROGRAM}: ${e instanceof UnifiedPlanError ? e.message : (e?.message || e)}\n`);
    return e instanceof UnifiedPlanError ? e.exit : 2;
  }
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  process.exitCode = main();
}
