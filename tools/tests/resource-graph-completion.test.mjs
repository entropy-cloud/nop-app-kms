#!/usr/bin/env node
// tests for tools/resource-graph-completion.mjs (AGE M5-WI15).
// Run: node --test tools/tests/resource-graph-completion.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { DatabaseSync } from 'node:sqlite';
import {
  canonicalJson,
  buildReport,
  classifyAnchors,
  readResourceDeps,
  readObjectGraph,
  parseArgs,
  assertWritableTarget,
  checkStrict,
  main,
} from '../resource-graph-completion.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const TOOL_PATH = path.join(REPO_ROOT, 'tools', 'resource-graph-completion.mjs');
const FIXTURE_DIR = path.join(REPO_ROOT, 'tools', 'tests', 'fixtures', 'resource-graph-completion');
const REAL_DEPS = path.join(REPO_ROOT, 'analyzed', 'erp-codegraph', 'resourceDependencies.ndjson');
const REAL_DB = path.join(REPO_ROOT, 'packages', 'kms-search', 'index-data', 'knowledge-objects.sqlite');
const REPORT_KEYS = ['schema', 'runId', 'resourceDeps', 'objectGraph', 'anchors', 'gaps', 'summary'];
const SUMMARY_KEYS = [
  'zeroLinksResolved',
  'resourceDepsProjected',
  'degradedAnchorRemediated',
  'residualGaps',
  'honestBoundary',
];
const EDGE_VOCAB = ['BIZ_REF', 'DELTA_OVERRIDE', 'EXPR_REF', 'FLOW', 'INCLUDE', 'LOADER_REF', 'ORM_REF'];

const TEMP_DIRS = [];
test.after(() => {
  for (const dir of TEMP_DIRS) rmSync(dir, { recursive: true, force: true });
});

function tmpDir() {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi15-rgc-'));
  TEMP_DIRS.push(dir);
  return dir;
}

function fixture(name) {
  return JSON.parse(readFileSync(path.join(FIXTURE_DIR, `${name}.json`), 'utf8'));
}

/** Build synthetic ndjson + SQLite store from a fixture so every code path is exercised
 *  without writing analyzed/ or mutating the real knowledge-objects.sqlite. */
function synthInputs(dir, fx) {
  const depsPath = path.join(dir, 'resourceDependencies.ndjson');
  const dbPath = path.join(dir, 'knowledge-objects.sqlite');
  let serial = 0;
  const lines = [];
  for (const edgeType of EDGE_VOCAB) {
    const total = fx.deps.byEdgeType[edgeType];
    const resolved = fx.deps.resolvedByEdgeType[edgeType];
    for (let i = 0; i < total; i += 1) {
      serial += 1;
      lines.push(
        canonicalJson({
          id: `fixture-${serial.toString(16).padStart(32, '0')}`,
          fromPath: 'file:/fixture/erp/_vfs/a.xbiz',
          toPath: edgeType === 'ORM_REF' ? 'THIS_OBJ' : 'file:/fixture/erp/_vfs/b.xmeta',
          edgeType,
          deltaLayer: 'base',
          layerPriority: 2,
          moduleId: 'fixture',
          resolved: i < resolved,
          heuristic: false,
          extractorId: edgeType === 'ORM_REF' ? 'orm-ref-unresolved' : 'fixture-extractor',
        }),
      );
    }
  }
  writeFileSync(depsPath, `${lines.join('\n')}\n`);
  writeFileSync(
    path.join(dir, 'indexes.json'),
    JSON.stringify({
      schema: 'nop-codegraph-indexes-v1',
      sourceArtifact: fx.deps.sourceArtifact,
      collections: {
        resourceDependencies: {
          file: 'resourceDependencies.ndjson',
          rows: lines.length,
          manifestRows: lines.length,
          sha256: null, // filled below
        },
      },
    }),
  );
  const indexes = JSON.parse(readFileSync(path.join(dir, 'indexes.json'), 'utf8'));
  indexes.collections.resourceDependencies.sha256 = createHash('sha256')
    .update(readFileSync(depsPath))
    .digest('hex');
  writeFileSync(path.join(dir, 'indexes.json'), JSON.stringify(indexes));

  const db = new DatabaseSync(dbPath);
  db.exec(`
    CREATE TABLE knowledge_objects (id TEXT PRIMARY KEY, type TEXT, title TEXT, status TEXT,
      provenance TEXT, body_hash TEXT, logical_key TEXT, acceptance_refs TEXT,
      anchors TEXT, links TEXT, unresolved_links TEXT, created_at INTEGER);
    CREATE TABLE knowledge_object_links (from_id TEXT, link_type TEXT, to_ref TEXT,
      resolved INTEGER, evidence_hash TEXT);
    CREATE TABLE knowledge_object_anchors (object_id TEXT, kind TEXT, ref TEXT,
      graph_fingerprint TEXT, confidence TEXT);
    CREATE TABLE knowledge_object_unresolved_refs (object_id TEXT, field TEXT, token TEXT,
      reason TEXT, candidates TEXT, PRIMARY KEY (object_id, field, token));
  `);
  for (let i = 0; i < fx.objectGraph.objects; i += 1) {
    db.prepare('INSERT INTO knowledge_objects(id) VALUES (?)').run(`ko_synth_${i.toString().padStart(8, '0')}`);
  }
  const insertLink = db.prepare(
    'INSERT INTO knowledge_object_links(from_id, link_type, to_ref, resolved) VALUES (?,?,?,?)',
  );
  const linkTypes = Object.entries(fx.objectGraph.linkTypes).sort(([a], [b]) => (a < b ? -1 : 1));
  let inserted = 0;
  for (const [linkType, count] of linkTypes) {
    for (let i = 0; i < count; i += 1) {
      inserted += 1;
      insertLink.run(
        `ko_synth_${(inserted % Math.max(1, fx.objectGraph.objects)).toString().padStart(8, '0')}`,
        linkType,
        `ko_synth_${((inserted + 1) % Math.max(1, fx.objectGraph.objects)).toString().padStart(8, '0')}`,
        inserted <= fx.objectGraph.resolvedLinks ? 1 : 0,
      );
    }
  }
  const insertAnchor = db.prepare(
    'INSERT INTO knowledge_object_anchors(object_id, kind, ref, graph_fingerprint, confidence) VALUES (?,?,?,?,?)',
  );
  for (const a of fx.anchorRows) {
    insertAnchor.run(a.object_id, a.kind, a.ref, a.graph_fingerprint, a.confidence);
  }
  db.close();
  return { depsPath, dbPath, expectedLineCount: lines.length };
}

function cli(args) {
  return spawnSync(process.execPath, [TOOL_PATH, ...args], { encoding: 'utf8' });
}

test('closed keys and runId contract', () => {
  const report = JSON.parse(
    execFileSync(process.execPath, [TOOL_PATH], { encoding: 'utf8' }),
  );
  assert.deepEqual(Object.keys(report).sort(), [...REPORT_KEYS].sort());
  assert.deepEqual(Object.keys(report.summary).sort(), [...SUMMARY_KEYS].sort());
  assert.deepEqual(Object.keys(report.resourceDeps).sort(), ['byEdgeType', 'lineCount', 'path', 'sourceHead']);
  assert.deepEqual(
    Object.keys(report.objectGraph).sort(),
    ['linkTypes', 'links', 'objects', 'resolvedLinks', 'unresolvedRefs'],
  );
  assert.deepEqual(Object.keys(report.anchors).sort(), ['degraded', 'matched', 'stale', 'total', 'unresolved']);
  assert.deepEqual(
    Object.keys(report.gaps).sort(),
    ['degradedAnchor', 'sample', 'unimplemented', 'unresolvedLink', 'untested'],
  );
  assert.match(report.runId, /^rgc-[0-9a-f]{16}$/);
  assert.doesNotMatch(JSON.stringify(report), /\d{4}-\d{2}-\d{2}T/);
  for (const item of report.gaps.sample) {
    assert.deepEqual(Object.keys(item).sort(), ['evidence', 'kind', 'reason', 'ref']);
  }
});

test('real data plane: 29,673 lines and exact 7-type edge distribution', () => {
  const fx = fixture('valid');
  const deps = readResourceDeps(REAL_DEPS);
  assert.equal(deps.lineCount, 29673);
  assert.deepEqual(deps.byEdgeType, fx.deps.byEdgeType);
  assert.equal(deps.sourceHead, fx.deps.sourceHead);
  assert.equal(deps.sourceArtifact, fx.deps.sourceArtifact);
  const graph = readObjectGraph(REAL_DB);
  assert.deepEqual(graph.objectGraph, fx.objectGraph);
  assert.equal(graph.anchorRows.length, 9887);
  const report = buildReport({ depsPath: REAL_DEPS, dbPath: REAL_DB, deps, graph });
  assert.equal(report.summary.resourceDepsProjected.total, 29673);
  assert.equal(report.summary.resourceDepsProjected.duplicatedRows, 0);
  assert.equal(report.summary.resourceDepsProjected.forgedResolvedLinks, 0);
});

test('zeroLinksResolved true only when links>0 and unresolvedRefs===0', () => {
  const fxValid = fixture('valid');
  const fxEmpty = fixture('empty');
  for (const [name, fx] of [['valid', fxValid], ['empty', fxEmpty]]) {
    const dir = tmpDir();
    const inputs = synthInputs(dir, fx);
    const deps = readResourceDeps(inputs.depsPath);
    const graph = readObjectGraph(inputs.dbPath);
    const report = buildReport({ depsPath: inputs.depsPath, dbPath: inputs.dbPath, deps, graph });
    assert.equal(
      report.summary.zeroLinksResolved,
      fx.objectGraph.links > 0 && fx.objectGraph.unresolvedRefs === 0,
      name,
    );
    assert.equal(report.summary.zeroLinksResolved, fx.expect.zeroLinksResolved, name);
  }
  // links > 0 but unresolvedRefs > 0 ⇒ false
  const dir = tmpDir({ after: () => {} });
  const inputs = synthInputs(dir, fxValid);
  const db = new DatabaseSync(inputs.dbPath);
  db.prepare(
    'INSERT INTO knowledge_object_unresolved_refs(object_id, field, token, reason) VALUES (?,?,?,?)',
  ).run('ko_synth_00000001', 'derivedFrom', 'missing', 'not-found');
  db.close();
  const report = buildReport({
    depsPath: inputs.depsPath,
    dbPath: inputs.dbPath,
    deps: readResourceDeps(inputs.depsPath),
    graph: readObjectGraph(inputs.dbPath),
  });
  assert.equal(report.objectGraph.unresolvedRefs, 1);
  assert.equal(report.summary.zeroLinksResolved, false);
});

test('anchors and gap residual honesty: degraded-anchor never laundered to 0', () => {
  const fx = fixture('valid');
  const inputs = synthInputs(tmpDir(), fx);
  const report = buildReport({
    depsPath: inputs.depsPath,
    dbPath: inputs.dbPath,
    deps: readResourceDeps(inputs.depsPath),
    graph: readObjectGraph(inputs.dbPath),
  });
  assert.deepEqual(report.anchors, fx.anchors);
  assert.equal(report.gaps.degradedAnchor, fx.expect.degradedAnchor);
  assert.equal(report.summary.degradedAnchorRemediated.remediated, false);
  assert.equal(report.summary.degradedAnchorRemediated.historicalAuditResidual, 210);
  const reasons = report.summary.degradedAnchorRemediated.reasons.join(' | ');
  assert.match(reasons, /nop-code:/);
  assert.match(reasons, /DELTA_OVERRIDE/);
  assert.ok(report.summary.residualGaps.some((g) => g.kind === 'degraded-anchor' && g.count === 210));
  assert.ok(report.summary.residualGaps.some((g) => g.kind === 'unresolved-link' && g.count === 4));
  assert.match(report.summary.honestBoundary, /degraded-anchor/);
});

test('anchor classification handles matched/stale/unresolved honestly', () => {
  const { anchors } = classifyAnchors([
    { object_id: 'ko_a', kind: 'code-symbol', ref: 'nop-code:x', graph_fingerprint: 'current', confidence: 'exact' },
    { object_id: 'ko_b', kind: 'code-symbol', ref: 'nop-code:y', graph_fingerprint: 'old', confidence: 'exact' },
    { object_id: 'ko_c', kind: 'code-symbol', ref: 'nop-code:z', graph_fingerprint: null, confidence: 'heuristic' },
    { object_id: 'ko_d', kind: 'resource-path', ref: 'vfs:a', graph_fingerprint: null, confidence: 'exact' },
    { object_id: 'ko_e', kind: 'code-symbol', ref: 'bad:scheme', graph_fingerprint: null, confidence: 'exact' },
  ]);
  assert.deepEqual(anchors, { total: 5, matched: 1, degraded: 2, stale: 1, unresolved: 1 });
});

test('strict zero-denominator fail-loud', () => {
  const fx = fixture('empty');
  const inputs = synthInputs(tmpDir(), fx);
  const report = buildReport({
    depsPath: inputs.depsPath,
    dbPath: inputs.dbPath,
    deps: readResourceDeps(inputs.depsPath),
    graph: readObjectGraph(inputs.dbPath),
  });
  assert.equal(report.resourceDeps.lineCount, 0);
  assert.equal(report.objectGraph.links, 0);
  assert.equal(report.anchors.total, 0);
  assert.throws(() => checkStrict(report), /zero denominator/);
  const r = cli(['--deps', inputs.depsPath, '--db', inputs.dbPath, '--strict']);
  assert.equal(r.status, fx.expect.strictExit);
  assert.match(r.stderr, /zero denominator/);
  const nonStrict = cli(['--deps', inputs.depsPath, '--db', inputs.dbPath]);
  assert.equal(nonStrict.status, 0);
});

test('strict fails loud on each individual zero denominator', () => {
  const fx = fixture('valid');
  // links=0 only
  const d1 = tmpDir();
  const i1 = synthInputs(d1, { ...fx, objectGraph: { ...fx.objectGraph, links: 0, resolvedLinks: 0, linkTypes: {} } });
  assert.equal(cli(['--deps', i1.depsPath, '--db', i1.dbPath, '--strict']).status, 1);
  // resourceDeps.lineCount=0 only
  const d2 = tmpDir();
  const i2 = synthInputs(d2, {
    ...fx,
    deps: {
      ...fx.deps,
      byEdgeType: Object.fromEntries(EDGE_VOCAB.map((k) => [k, 0])),
      resolvedByEdgeType: Object.fromEntries(EDGE_VOCAB.map((k) => [k, 0])),
    },
  });
  assert.equal(cli(['--deps', i2.depsPath, '--db', i2.dbPath, '--strict']).status, 1);
  // anchors.total=0 only
  const d3 = tmpDir();
  const i3 = synthInputs(d3, { ...fx, anchorRows: [] });
  assert.equal(cli(['--deps', i3.depsPath, '--db', i3.dbPath, '--strict']).status, 1);
});

test('determinism: identical bytes on repeated runs, runId content-derived', () => {
  const a = execFileSync(process.execPath, [TOOL_PATH], { encoding: 'utf8' });
  const b = execFileSync(process.execPath, [TOOL_PATH], { encoding: 'utf8' });
  assert.equal(a, b);
  const dir = tmpDir({ after: () => {} });
  const out = path.join(dir, 'nested', 'completion.json');
  const r = cli(['--out', out]);
  assert.equal(r.status, 0);
  assert.equal(readFileSync(out, 'utf8'), a);
  assert.equal(r.stdout, a);
});

test('analyzed/ write refusal (exit 2) and strict exit table', () => {
  assert.throws(() => assertWritableTarget('analyzed/erp-codegraph/resourceDependencies.ndjson'), /must not point into analyzed/);
  assert.throws(() => parseArgs(['--out', path.join(REPO_ROOT, 'analyzed', 'x.json')]), /must not point into analyzed/);
  const r1 = cli(['--out', 'analyzed/erp-codegraph/completion.json']);
  assert.equal(r1.status, 2);
  assert.match(r1.stderr, /analyzed\//);
  assert.equal(existsSync(path.join(REPO_ROOT, 'analyzed', 'erp-codegraph', 'completion.json')), false);
  const r2 = cli(['--out-protected-check']);
  assert.equal(r2.status, 0);
  assert.equal(cli(['--unknown-flag']).status, 2);
  assert.equal(cli(['--deps']).status, 2);
  assert.equal(cli(['--deps', '/no/such/file.ndjson']).status, 2);
  assert.equal(cli(['--out', 'analyzed']).status, 2);
  assert.equal(cli(['--strict', '--out', '_tmp/wi15/test-completion.json']).status, 0);
});

test('main() return codes and closed-key rejection', () => {
  const dir = tmpDir({ after: () => {} });
  const out = path.join(dir, 'out.json');
  assert.equal(main(['--out', out, '--strict'], { quiet: true }), 0);
  const parsed = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(parsed.schema, 'resource-graph-completion-v1');
  assert.equal(main(['--out', 'analyzed/forbidden.json'], { quiet: true }), 2);
  const fx = fixture('valid');
  const inputs = synthInputs(dir, fx);
  assert.equal(main(['--deps', inputs.depsPath, '--db', inputs.dbPath, '--strict'], { quiet: true }), 0);
});
