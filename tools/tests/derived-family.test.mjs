// tests/derived-family.test.mjs — M5-WI12 derived-family-model-v1 + P/D/F/V contract tests.
// Three-report consumption, 4 node kinds / 4 edge kinds / 3 generations, all five
// change kinds, every-regen vs once distinction, P/D/F/V conservation and evidence,
// determinism, analyzed/ refusal, CLI exit table, and byte-invariance of the three reports.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { createHash } from 'node:crypto';
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  computeDerivedFamilyModel,
  canonicalJson,
  sha256,
  parseArgs,
  assertOutPath,
  MODEL_TOP_KEYS,
  NODE_KEYS,
  EDGE_KEYS,
  SETS_KEYS,
  SET_ITEM_KEYS,
  CHANGE_INPUT_KEYS,
  CHANGE_KEYS,
  NODE_KINDS,
  GENERATIONS,
  EDGE_KINDS,
  EPISTEMICS,
  CHANGE_KINDS,
  DerivedFamilyError,
} from '../derived-family.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const TOOLS = path.resolve(HERE, '..');
const REPO = path.resolve(TOOLS, '..');
const FIX = path.join(HERE, 'fixtures', 'derived-family');
const CLI = path.join(TOOLS, 'derived-family.mjs');
const DATA = path.join(TOOLS, 'data');
const MODEL = path.join(DATA, 'derived-family-report.json');
const SHADOWS = path.join(DATA, 'shadow-entities-report.json');
const LAYOUTS = path.join(DATA, 'layout-override-report.json');
const GRAPH = path.join(REPO, 'packages', 'kms-search', 'index-data', 'artifact-graph.sqlite');

const runCli = (args) => spawnSync(process.execPath, [CLI, ...args], {
  encoding: 'utf8', cwd: REPO, maxBuffer: 64 * 1024 * 1024,
});
const baseArgs = (changeFile) => [
  '--model', MODEL, '--shadows', SHADOWS, '--layouts', LAYOUTS,
  '--change', changeFile, '--graph', GRAPH,
];
const reportBytes = () => ({
  family: readFileSync(MODEL),
  shadows: readFileSync(SHADOWS),
  layouts: readFileSync(LAYOUTS),
});
const assertClosedKeys = (obj, expected, label, optional = []) => {
  const keys = Object.keys(obj).sort();
  const allowed = [...expected].sort();
  for (const k of keys) {
    assert.ok(allowed.includes(k) || optional.includes(k), `${label}: unknown key ${k}`);
  }
  for (const k of allowed) {
    if (!optional.includes(k)) assert.ok(Object.hasOwn(obj, k), `${label}: missing key ${k}`);
  }
};
const tmp = () => mkdtempSync(path.join(tmpdir(), 'wi12-derived-family-'));

void test('derived-family-model-v1: closed keys, sourceHeads, runId, 4 node kinds, 4 edge kinds, 3 generations', () => {
  const changeFile = path.join(FIX, 'add-column.json');
  const { report } = computeDerivedFamilyModel({
    model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: changeFile, graph: GRAPH,
  });
  assertClosedKeys(report, MODEL_TOP_KEYS, 'top-level');
  assert.equal(report.schema, 'derived-family-model-v1');
  const changeInput = JSON.parse(readFileSync(changeFile, 'utf8'));
  assert.equal(
    report.runId,
    'df-' + sha256(canonicalJson({ changeInput, sourceHeads: report.sourceHeads })).slice(0, 16),
  );
  assert.match(report.runId, /^df-[0-9a-f]{16}$/);
  assertClosedKeys(report.sourceHeads, [
    'artifactGraphSqlite', 'derivedFamilyReport', 'layoutOverrideReport', 'shadowEntitiesReport',
  ], 'sourceHeads');
  assert.equal(report.sourceHeads.derivedFamilyReport, sha256(readFileSync(MODEL)));
  assert.equal(report.sourceHeads.shadowEntitiesReport, sha256(readFileSync(SHADOWS)));
  assert.equal(report.sourceHeads.layoutOverrideReport, sha256(readFileSync(LAYOUTS)));
  assert.equal(report.sourceHeads.artifactGraphSqlite, sha256(readFileSync(GRAPH)));

  assertClosedKeys(report.sets, SETS_KEYS, 'sets');
  const nodeKinds = new Set();
  const generations = new Set();
  const edgeKinds = new Set();
  const nodeIds = new Set();
  for (const n of report.nodes) {
    assertClosedKeys(n, NODE_KEYS, 'node');
    assert.ok(NODE_KINDS.includes(n.kind));
    assert.ok(GENERATIONS.includes(n.generation));
    assert.equal(typeof n.derivable, 'boolean');
    assert.ok(n.provenance);
    nodeKinds.add(n.kind);
    generations.add(n.generation);
    nodeIds.add(n.id);
  }
  assert.deepEqual([...nodeKinds].sort(), [...NODE_KINDS].sort(), 'all four node kinds present');
  assert.deepEqual([...generations].sort(), [...GENERATIONS].sort(), 'all three generations present');
  for (const e of report.edges) {
    assertClosedKeys(e, EDGE_KEYS, 'edge');
    assert.ok(EDGE_KINDS.includes(e.kind));
    assert.ok(EPISTEMICS.includes(e.epistemic));
    assert.ok(nodeIds.has(e.from) && nodeIds.has(e.to), 'edge endpoints are real nodes');
    edgeKinds.add(e.kind);
  }
  assert.deepEqual([...edgeKinds].sort(), [...EDGE_KINDS].sort(), 'all four edge kinds present');
  const counts = Object.fromEntries(NODE_KINDS.map((k) => [k, report.nodes.filter((n) => n.kind === k).length]));
  assert.deepEqual(counts, { codegen: 2216, 'hand-override': 609, shadow: 113, 'vfs-delta': 261 });
  const edgeCounts = Object.fromEntries(EDGE_KINDS.map((k) => [k, report.edges.filter((e) => e.kind === k).length]));
  assert.deepEqual(edgeCounts, {
    'derives-from': 3282, overrides: 241, shadows: 113, 'delta-overrides': 241,
  });
  assert.equal(report.nodes.filter((n) => n.generation === 'every-regen').length, 2216);
  assert.equal(report.nodes.filter((n) => n.generation === 'once').length, 261);
  assert.equal(report.nodes.filter((n) => n.generation === 'not-generated').length, 722);
});

void test('all five standard change kinds: P/D/F/V conservation, closed keys, evidence, epistemic', () => {
  for (const kind of CHANGE_KINDS) {
    const changeFile = path.join(FIX, `${kind}.json`);
    const input = JSON.parse(readFileSync(changeFile, 'utf8'));
    assertClosedKeys(input, CHANGE_INPUT_KEYS, `${kind} input`);
    assert.equal(input.schema, 'derived-change-input-v1');
    assertClosedKeys(input.change, ['kind', 'entity'], `${kind} change`, ['field']);
    assert.equal(input.change.kind, kind);
    const { report, sets } = computeDerivedFamilyModel({
      model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: changeFile, graph: GRAPH,
    });
    for (const key of SETS_KEYS) {
      assert.ok(Array.isArray(sets[key]));
      assert.ok(sets[key].length > 0, `${kind}.${key} non-empty`);
      const ids = sets[key].map((x) => x.id);
      assert.equal(new Set(ids).size, ids.length, `${kind}.${key} unique ids`);
      for (const x of sets[key]) {
        assertClosedKeys(x, SET_ITEM_KEYS, `${kind}.${key}[]`);
        assert.ok(x.id && x.reason && x.evidence, `${kind}.${key} item fields`);
        assert.match(x.reason, /^(measured \(epistemic=measured\)|platform-rule|heuristic):/,
          `${kind}.${key} reason carries epistemic`);
      }
    }
    assert.equal(report.sets.P.length, sets.P.length);
    assert.equal(report.sets.D.length, sets.D.length);
    assert.equal(report.sets.F.length, sets.F.length);
    assert.equal(report.sets.V.length, sets.V.length);
  }
});

void test('every-regen vs once distinction and measured shadow/layout evidence for add-column', () => {
  const { sets } = computeDerivedFamilyModel({
    model: MODEL, shadows: SHADOWS, layouts: LAYOUTS,
    change: path.join(FIX, 'add-column.json'), graph: GRAPH,
  });
  const everyRegen = sets.D.filter((x) => x.id.startsWith('regenerate:every-regen:'));
  const once = sets.D.filter((x) => x.id.startsWith('regenerate:once:'));
  assert.equal(everyRegen.length, 7, '7 every-regen codegen artifacts');
  assert.equal(once.length, 2, '2 once vfs-delta/layout refreshes');
  assert.equal(sets.D.length, everyRegen.length + once.length, 'D fully partitioned by generation');
  assert.ok(sets.P.some((x) => x.evidence.includes('app-erp-sales.orm.xml')));
  assert.ok(sets.P.some((x) => x.evidence.includes('<layout x:override="replace"') === false
    && x.reason.includes('x:override="replace"') && x.evidence.includes('missing=delVersion')));
  assert.ok(sets.F.some((x) => x.id.includes('layout-replace') && x.reason.includes('missingProps=')));
  const F = computeDerivedFamilyModel({
    model: MODEL, shadows: SHADOWS, layouts: LAYOUTS,
    change: path.join(FIX, 'add-column.json'), graph: GRAPH,
  });
  assert.equal(F.sets.F.find((x) => x.id.startsWith('F:derives-from:')).reason.includes('9 codegen/vfs-delta'), true);
  // A shadow-target entity must surface noPropagation shadow-copy evidence in P and F.
  const shadowTarget = JSON.parse(readFileSync(SHADOWS, 'utf8')).targets
    .find((t) => t.includes('.ErpMdOrganization'));
  const shadowDir = tmp();
  try {
    const shadowChange = path.join(shadowDir, 'shadow-column.json');
    writeFileSync(shadowChange, JSON.stringify({
      schema: 'derived-change-input-v1',
      familyModelPath: 'tools/data/derived-family-report.json',
      change: { kind: 'add-column', entity: shadowTarget, field: 'newField' },
    }));
    const s = computeDerivedFamilyModel({
      model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: shadowChange, graph: GRAPH,
    });
    assert.ok(s.sets.P.some((x) => x.id.startsWith('shadow:')),
      'shadow-copy hand-edit obligation in P');
    assert.ok(s.sets.F.some((x) => x.id.includes('shadow-copy') && x.reason.includes('noPropagation=true')));
  } finally {
    rmSync(shadowDir, { recursive: true, force: true });
  }
});

void test('determinism: identical inputs produce byte-identical canonical output and runId', () => {
  const changeFile = path.join(FIX, 'add-column.json');
  const a = computeDerivedFamilyModel({
    model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: changeFile, graph: GRAPH,
  }).report;
  const b = computeDerivedFamilyModel({
    model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: changeFile, graph: GRAPH,
  }).report;
  assert.equal(canonicalJson(a), canonicalJson(b));
  assert.equal(a.runId, b.runId);
  assert.ok(!canonicalJson(a).match(/\d{4}-\d{2}-\d{2}|\d{10,}/), 'no timestamps in report');
  const d = mkdtempSync(path.join(REPO, '_tmp', 'wi12-df-test-'));
  try {
    const out1 = path.join(d, 'a.json');
    const out2 = path.join(d, 'b.json');
    const r1 = runCli([...baseArgs(changeFile), '--out', out1]);
    const r2 = runCli([...baseArgs(changeFile), '--out', out2]);
    assert.equal(r1.status, 0);
    assert.equal(r2.status, 0);
    assert.equal(readFileSync(out1, 'utf8'), readFileSync(out2, 'utf8'));
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('analyzed/ refusal and closed-key / usage validation', () => {
  assert.throws(() => assertOutPath('analyzed/erp-orm/x.json'), DerivedFamilyError);
  assert.throws(() => assertOutPath(path.join(REPO, 'analyzed', 'out.json')), DerivedFamilyError);
  assert.throws(() => assertOutPath(path.join(REPO, '..', 'outside.json')), DerivedFamilyError);
  assert.doesNotThrow(() => assertOutPath('_tmp/wi12/family.json'));
  assert.throws(() => parseArgs(['--model', MODEL]), DerivedFamilyError);

  const d = tmp();
  try {
    const badChange = path.join(d, 'bad.json');
    writeFileSync(badChange, JSON.stringify({
      schema: 'derived-change-input-v1',
      familyModelPath: MODEL,
      change: { kind: 'unknown-kind', entity: 'ErpSalOrder' },
    }));
    assert.throws(() => computeDerivedFamilyModel({
      model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: badChange, graph: GRAPH,
    }), (e) => e instanceof DerivedFamilyError && e.code === 'E_CLOSED_KEYS');

    const extraKey = path.join(d, 'extra.json');
    writeFileSync(extraKey, JSON.stringify({
      schema: 'derived-change-input-v1',
      familyModelPath: MODEL,
      extra: 1,
      change: { kind: 'add-column', entity: 'ErpSalOrder' },
    }));
    assert.throws(() => computeDerivedFamilyModel({
      model: MODEL, shadows: SHADOWS, layouts: LAYOUTS, change: extraKey, graph: GRAPH,
    }), (e) => e instanceof DerivedFamilyError && e.code === 'E_CLOSED_KEYS');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('CLI exit table: 0 normal/strict, 1 strict zero denominator, 2 usage/IO/closed-key/analyzed', () => {
  const d = mkdtempSync(path.join(REPO, '_tmp', 'wi12-df-cli-'));
  try {
    const out = path.join(d, 'family.json');
    const ok = runCli([...baseArgs(path.join(FIX, 'add-column.json')), '--strict', '--out', out]);
    assert.equal(ok.status, 0);
    assert.equal(JSON.parse(readFileSync(out, 'utf8')).schema, 'derived-family-model-v1');

    // Zero denominator: a minimal report pair yields empty P/D on any change; --strict exits 1.
    const miniDir = path.join(d, 'mini');
    mkdirSync(miniDir);
    const miniFamily = path.join(miniDir, 'family.json');
    const miniShadows = path.join(miniDir, 'shadows.json');
    const miniLayouts = path.join(miniDir, 'layouts.json');
    writeFileSync(miniFamily, JSON.stringify({
      schema: 'derived-family-report-v1', provenance: 'platform-rule', epistemic: 'measured',
      entities: [], missing: [], summary: {},
    }));
    writeFileSync(miniShadows, JSON.stringify({
      schema: 'shadow-entities-report-v1', edges: [], targets: [], summary: {},
    }));
    writeFileSync(miniLayouts, JSON.stringify({
      schema: 'layout-override-report-v1', findings: [], summary: { deltaAttribution: [] },
    }));
    const miniArgs = [
      '--model', miniFamily, '--shadows', miniShadows, '--layouts', miniLayouts,
      '--change', path.join(FIX, 'add-column.json'), '--graph', GRAPH,
    ];
    const strictZero = runCli([...miniArgs, '--strict']);
    assert.equal(strictZero.status, 1, '--strict zero denominator exits 1');
    assert.match(strictZero.stderr, /zero denominator/);
    const normalZero = runCli(miniArgs);
    assert.equal(normalZero.status, 0, 'non-strict zero denominator exits 0');
    assert.ok(JSON.parse(normalZero.stdout).sets.P.length === 0);

    assert.equal(runCli([]).status, 2, 'usage exit 2');
    assert.equal(runCli([
      '--model', path.join(d, 'absent.json'), '--shadows', SHADOWS, '--layouts', LAYOUTS,
      '--change', path.join(FIX, 'add-column.json'),
    ]).status, 2, 'missing input exit 2');
    assert.equal(runCli([
      ...baseArgs(path.join(FIX, 'add-column.json')), '--out', path.join(REPO, 'analyzed', 'x.json'),
    ]).status, 2, '--out analyzed/ exit 2');
    assert.equal(runCli([
      ...baseArgs(path.join(d, 'absent.json')),
    ]).status, 2, 'missing change exit 2');
    assert.equal(runCli([
      ...baseArgs(path.join(FIX, 'add-column.json')), '--unknown-flag',
    ]).status, 2, 'unknown flag exit 2');
  } finally {
    rmSync(d, { recursive: true, force: true });
  }
});

void test('three existing reports and model-surface-report.mjs remain byte-identical to HEAD', () => {
  const paths = [
    'tools/data/derived-family-report.json',
    'tools/data/shadow-entities-report.json',
    'tools/data/layout-override-report.json',
    'tools/model-surface-report.mjs',
  ];
  const head = spawnSync('git', ['-C', REPO, 'diff', '--exit-code', 'HEAD', '--', ...paths], { encoding: 'utf8' });
  assert.equal(head.status, 0, `byte-identical to HEAD: ${head.stderr}`);
  const digests = reportBytes();
  assert.equal(createHash('sha256').update(digests.family).digest('hex'),
    sha256(readFileSync(MODEL)), 'family report unchanged during tests');
  assert.ok(existsSync(GRAPH));
});
