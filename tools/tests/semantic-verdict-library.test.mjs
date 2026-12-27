#!/usr/bin/env node
// semantic-verdict-library.test.mjs — M7-WI21 verdict library regression (node --test).
//
// Covers the plan's test obligations:
//   Phase 1: iot profile load positive + out-of-bounds-root / missing-key negatives (exit 2);
//            three project instances validate valid=true; semantic-contract-v1 closed keys and
//            allowCrossings allow/deny; --out under analyzed/ rejected exit 2 zero-write;
//            --project missing/unknown exit 2.
//   Phase 2: arithmetic-identity projection positive (template seed → expr) + vacuous
//            template unrepresentable registration; coverage-disposition vs frozen snapshot
//            field-by-field equality; change-input dual-instance id uniqueness; signoff
//            placeholder structure + machine rejection of any `approved` signoff shape.
//   Phase 3: routing table closure (all 10 kinds, engines inside the closed set); witness
//            replay positive + unprovable-with-witness rejection negative; coverage
//            reconciliation identity against the snapshot; six-state precedence fixtures;
//            six-engine report-or-zero-registration assertion.
//
// Run: node --test tools/tests/semantic-verdict-library.test.mjs
// The assertions run against the deterministic verdict-library output tree produced by
// `node tools/semantic-verdict-library.mjs --all ...` (verify key derive-successor-run).

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(REPO, 'tools', 'semantic-verdict-library.mjs');
const LIB = path.join(REPO, 'tools', 'data', 'dsl-semantic-view', 'verdict-library');
const SNAPSHOT = path.join(REPO, 'tools', 'data', 'analysis-denominator-v1.json');
const load = (p) => JSON.parse(fs.readFileSync(p, 'utf8'));

function runTool(args, cwd = REPO) {
  return spawnSync(process.execPath, [TOOL, ...args], { encoding: 'utf8', cwd, maxBuffer: 1 << 28 });
}

test('three project instances exist and validate valid=true with accepted=emitted', () => {
  for (const project of ['erp', 'kms', 'iot']) {
    const instance = load(path.join(LIB, project, 'semantic-input-v1.json'));
    assert.equal(instance.schema, 'semantic-input-v1');
    const res = spawnSync(process.execPath,
      [path.join(REPO, 'tools', 'semantic-core', 'cli.mjs'), 'validate', '--input', path.join(LIB, project, 'semantic-input-v1.json'), '--strict'],
      { encoding: 'utf8', cwd: REPO, maxBuffer: 1 << 28 });
    assert.equal(res.status, 0, `${project} validate --strict exit (${res.stderr.slice(0, 200)})`);
    const report = JSON.parse(res.stdout);
    assert.equal(report.valid, true, `${project} valid`);
    assert.equal(report.summary.accepted, instance.constraints.length, `${project} accepted=emitted`);
    assert.equal(report.summary.rejected, 0);
  }
});

test('iot profile loads (exit 0); out-of-bounds root and missing key profiles refuse with exit 2', async () => {
  const { resolveProfile } = await import(path.join(REPO, 'tools', 'project-profile.mjs'));
  const ok = spawnSync(process.execPath, [path.join(REPO, 'tools', 'project-profile.mjs'), 'check', '--project', 'iot', '--strict'],
    { encoding: 'utf8', cwd: REPO });
  assert.equal(ok.status, 0);
  const tmp = fs.mkdtempSync(path.join(REPO, '_tmp', 'wi21-test-'));
  try {
    const profilePath = path.join(tmp, 'iot.profile.yaml');
    fs.writeFileSync(profilePath, 'schema: project-profile-v1\nproject: iot\ndisplayName: bad\n'
      + 'allowedRoots: ["/Volumes/data2/app/elsewhere"]\ndataPlanes: ["app-iot-all"]\n'
      + 'anchors: ["AGENTS.md"]\nsemanticContracts: []\nreadonly: true\n');
    assert.throws(() => resolveProfile('iot', { profilesDir: tmp }), /out of bounds|does not exist/, 'out-of-bounds root must refuse');
    const missing = profilePath;
    fs.writeFileSync(missing, 'schema: project-profile-v1\nproject: iot\ndisplayName: bad\n'
      + 'dataPlanes: ["app-iot-all"]\nanchors: ["AGENTS.md"]\nsemanticContracts: []\nreadonly: true\n');
    assert.throws(() => resolveProfile('iot', { profilesDir: tmp }), /missing|anchors|allowedRoots|schema/, 'incomplete profile must refuse');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('semantic-contract-v1: closed keys; allowCrossings allow (exit 0) and deny (exit 1) cases', () => {
  const contractPath = path.join(REPO, 'profiles', 'erp', 'semantic-contracts', 'kms-to-erp-voucher-seed.json');
  const contract = load(contractPath);
  assert.deepEqual(Object.keys(contract).sort(),
    ['allowedCrossings', 'epistemic', 'from', 'reason', 'schema', 'to']);
  const ok = spawnSync(process.execPath, [path.join(REPO, 'tools', 'project-profile.mjs'), 'check',
    '--project', 'kms', '--anchor', contract.allowedCrossings.anchor, '--contract', contractPath, '--target-project', 'erp', '--strict'],
    { encoding: 'utf8', cwd: REPO });
  assert.equal(ok.status, 0, 'contracted crossing must be allowed');
  const deny = spawnSync(process.execPath, [path.join(REPO, 'tools', 'project-profile.mjs'), 'check',
    '--project', 'kms', '--anchor', 'erp:pom.xml', '--contract', contractPath, '--target-project', 'erp', '--strict'],
    { encoding: 'utf8', cwd: REPO });
  assert.equal(deny.status, 1, 'unlisted crossing anchor must be refused');
});

test('--project missing or unknown exits 2; unknown rejects before any write', () => {
  const missing = runTool(['--out', '_tmp/wi21-test-out']);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--project/);
  const unknown = runTool(['--project', 'mall', '--out', '_tmp/wi21-test-out', '--denominator', 'tools/data/analysis-denominator-v1.json']);
  assert.equal(unknown.status, 2);
  assert.match(unknown.stderr, /unknown project/);
  assert.ok(!fs.existsSync(path.join(REPO, '_tmp', 'wi21-test-out')), 'zero-write on usage refusal');
});

test('--out under analyzed/ is rejected exit 2 with zero writes', () => {
  const target = path.join(REPO, 'analyzed', 'wi21-should-not-exist.json');
  if (fs.existsSync(target)) fs.rmSync(target);
  const res = runTool(['--project', 'kms', '--out', target, '--denominator', 'tools/data/analysis-denominator-v1.json']);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /analyzed/);
  assert.ok(!fs.existsSync(target), 'zero-write');
});

test('arithmetic-identity projection: seeded identity anchored to pinned erp seed rows; vacuous template registered unrepresentable', () => {
  const instance = load(path.join(LIB, 'erp', 'semantic-input-v1.json'));
  const ledger = load(path.join(LIB, 'erp', 'semantic-input-evidence.json'));
  const arith = instance.constraints.filter((c) => c.kind === 'arithmetic-identity');
  assert.equal(arith.length, 1);
  const c = arith[0];
  assert.match(c.subject, /^voucher-template:/);
  assert.equal(instance.fields[c.target], 'decimal');
  const creditFields = c.expr.split(' + ');
  assert.deepEqual(c.inputs, creditFields);
  for (const f of creditFields) assert.equal(instance.fields[f], 'decimal');
  const rule = ledger.rules.find((r) => r.ruleId === 'R8-ARITH-ID' && r.ref === c.id);
  assert.ok(rule, 'identity carries an R8 ledger rule');
  assert.equal(rule.file, 'app-erp-all/src/main/resources/_vfs/_init-data/erp_fin_voucher_template.csv');
  assert.ok(Number.isInteger(rule.line) && rule.line >= 2);
  assert.match(rule.note, /c889aab2f/);
  const denom = ledger.verdictLibrary.arithmeticIdentity;
  assert.equal(denom.voucherTemplates, 2);
  assert.equal(denom.identitiesEmitted + denom.unrepresentableTemplates, denom.voucherTemplates, 'no template washed to zero');
  const unrep = ledger.verdictLibrary.arithmeticIdentityUnrepresentable;
  assert.ok(unrep.length >= 1 && unrep.some((u) => /vacuous/.test(u.reason)), 'vacuous template honestly registered');
});

test('coverage-disposition rows match the frozen denominator snapshot field-by-field', async () => {
  const snapshot = load(SNAPSHOT);
  const instance = load(path.join(LIB, 'erp', 'semantic-input-v1.json'));
  const rows = instance.constraints.filter((c) => c.kind === 'coverage-disposition');
  assert.equal(rows.length, snapshot.denominator.length);
  const bySubject = new Map(rows.map((r) => [r.subject, r]));
  for (const row of snapshot.denominator) {
    const c = bySubject.get(`denominator:${row.surface}/${row.checkId}`);
    assert.ok(c, `row ${row.surface}/${row.checkId} registered`);
    assert.equal(c.disposition, row.scopeDisposition);
    assert.equal(c.denominator, row.total);
  }
  const ledger = load(path.join(LIB, 'erp', 'semantic-input-evidence.json'));
  const { createHash } = await import('node:crypto');
  const sha = createHash('sha256').update(fs.readFileSync(SNAPSHOT, 'utf8')).digest('hex');
  assert.equal(ledger.verdictLibrary.coverageDisposition.denominatorSnapshotSha256, sha);
  assert.equal(ledger.verdictLibrary.coverageDisposition.denominatorRunId, snapshot.runId);
});

test('change-input: both instances valid; constraint ids unique within each instance', () => {
  const input = load(path.join(LIB, 'erp', 'change-input.json'));
  assert.equal(input.schema, 'semantic-assembly-input-v1');
  assert.ok(input.change?.before && input.change?.after);
  for (const side of ['before', 'after']) {
    const doc = input.change[side];
    const ids = new Set();
    for (const c of doc.constraints) {
      assert.ok(!ids.has(c.id), `duplicate id ${c.id} in change.${side}`);
      ids.add(c.id);
    }
  }
  const ledger = load(path.join(LIB, 'erp', 'semantic-input-evidence.json'));
  assert.equal(ledger.verdictLibrary.changePair.before.commit, 'c889aab2f');
  assert.equal(ledger.verdictLibrary.changePair.after.commit, '0a922ee97');
});

test('routing table is closed over all 10 constraint kinds with engines inside the closed engine set', async () => {
  const { ROUTING } = await import(TOOL);
  const { CONSTRAINT_KINDS } = await import(path.join(REPO, 'tools', 'semantic-core', 'validate.mjs'));
  const { ENGINES } = await import(path.join(REPO, 'tools', 'semantic-core', 'verdict.mjs'));
  assert.equal(CONSTRAINT_KINDS.length, 10);
  for (const kind of CONSTRAINT_KINDS) {
    assert.ok(ROUTING[kind], `kind ${kind} missing from routing table`);
    assert.ok(ENGINES.includes(ROUTING[kind]), `engine ${ROUTING[kind]} out of closed set`);
  }
  assert.deepEqual(Object.keys(ROUTING).sort(), [...CONSTRAINT_KINDS].sort(), 'routing table has no out-of-set kinds');
});

test('all six engines ship a real report or an explicit zero-with-denominator registration, per project', async () => {
  const { ROUTED_ENGINES } = await import(TOOL);
  const ENGINES = ['enum', 'sat', 'datalog', 'arith', 'interval', 'fsm'];
  for (const project of ['erp', 'kms', 'iot']) {
    for (const engine of ENGINES) {
      const doc = load(path.join(LIB, project, `prove-${engine}.json`));
      if (doc.schema === 'semantic-verdict-v1') {
        assert.ok(ROUTED_ENGINES.includes(engine));
        assert.ok(doc.summary && typeof doc.summary.total === 'number');
        for (const row of doc.constraints) {
          if (row.verdict === 'violated') assert.ok(row.witness, 'violated row must carry witness');
          if (row.verdict === 'unprovable' || row.verdict === 'skipped') {
            assert.equal(row.witness, undefined, `${row.verdict} row must not carry witness`);
          }
        }
      } else {
        assert.equal(doc.schema, 'semantic-verdict-zero-v1');
        assert.equal(doc.reason, 'no-routed-kind');
        assert.ok(doc.denominator?.denominatorSnapshotSha256);
        assert.ok(Array.isArray(doc.routedKinds) && doc.routedKinds.length === 0);
      }
    }
  }
  const erpArith = load(path.join(LIB, 'erp', 'prove-arith.json'));
  assert.equal(erpArith.summary.total, 1);
  assert.equal(erpArith.summary.unprovable, 1, 'arith never proves; empty-grid identity is honestly unprovable');
});

test('witness discipline both directions: replay positive, unprovable-with-witness rejected', async () => {
  const { auditVerdictReport } = await import(TOOL);
  const { solve, replayWitness } = await import(path.join(REPO, 'tools', 'semantic-core', 'verdict.mjs'));
  const doc = {
    schema: 'semantic-input-v1',
    enums: { St: ['A', 'B'] },
    fields: { f__state: 'St', flag: 'boolean' },
    constraints: [{
      id: 'DOM-1', kind: 'domain', subject: 's', target: 'f__state', allowed: ['St.A'],
      expr: 'f__state == St.A && flag',
    }],
  };
  const { validateInput } = await import(path.join(REPO, 'tools', 'semantic-core', 'validate.mjs'));
  const validation = validateInput(doc);
  const report = solve('enum', { input: doc, constraints: validation.constraints });
  const text = JSON.stringify(report);
  assert.equal(report.verdict, 'violated');
  const witness = report.constraints.find((r) => r.verdict === 'violated').witness;
  assert.ok(replayWitness(witness, { input: doc, constraints: validation.constraints }), 'witness replays');
  assert.doesNotThrow(() => auditVerdictReport(text, 'positive'));
  const bad = JSON.stringify({
    schema: 'semantic-verdict-v1', runId: 'svr-x', engine: 'enum', verdict: 'unprovable',
    constraints: [{ id: 'X', kind: 'domain', subject: 's', exprHash: '0'.repeat(64), verdict: 'unprovable', reason: 'empty-domain', witness }],
    summary: { total: 1, proved: 0, violated: 0, unprovable: 1, skipped: 0, witnessCount: 0, boundExceeded: 1 },
  });
  assert.throws(() => auditVerdictReport(bad, 'negative'), /carries a witness/, 'unprovable rows must never carry a witness');
});

test('coverage summary reconciles with the frozen snapshot identity', () => {
  const snapshot = load(SNAPSHOT);
  const GAP = new Set(['unknown', 'unmodeled', 'future']);
  let modeled = 0;
  let gap = 0;
  for (const d of snapshot.dispositions) {
    if (GAP.has(d.disposition)) gap += 1;
    else if (d.disposition === 'modeled') modeled += 1;
  }
  for (const r of snapshot.denominator) {
    if (r.total === 0 && GAP.has(r.scopeDisposition)) gap += 1;
  }
  for (const project of ['erp', 'kms', 'iot']) {
    const cov = load(path.join(LIB, project, 'coverage.json'));
    assert.equal(cov.summary.denominatorTotal, snapshot.dispositions.length);
    assert.equal(cov.summary.denominatorModeled, modeled);
    assert.equal(cov.summary.denominatorGap, gap);
  }
  assert.equal(modeled + 2605 + 1 + 24554, snapshot.dispositions.length, 'snapshot conservation holds');
});

test('analyze-change six-state precedence: model-gap > covered > incompatible fixtures', async () => {
  const { determineStatus, diffConstraints, SIX_STATES } = await import(path.join(REPO, 'tools', 'semantic-core', 'change.mjs'));
  assert.deepEqual(SIX_STATES, ['model-gap', 'contradiction', 'covered', 'compatible-with-switch', 'narrowing', 'incompatible']);
  const base = {
    schema: 'semantic-input-v1', enums: {}, fields: { a: 'int' },
    constraints: [{ id: 'R1', kind: 'required', subject: 's', target: 'a', expr: 'true' }],
  };
  const rows = (verdict) => [{ id: 'x', verdict, referencedFields: [], disposition: undefined }];
  // model-gap: gap disposition row wins first
  const gapStatus = determineStatus({ diff: { removed: [], added: [], changed: [] }, targetDoc: base, targetRows: [{ id: 'x', verdict: 'unprovable', reason: 'empty-domain', referencedFields: [] }], afterVerdict: 'proved', denominator: null, mus: null, evidence: [] });
  assert.equal(gapStatus.status, 'model-gap');
  // covered: empty diff + proved
  const covered = determineStatus({ diff: { removed: [], added: [], changed: [] }, targetDoc: base, targetRows: rows('proved'), afterVerdict: 'proved', denominator: null, mus: null, evidence: [] });
  assert.equal(covered.status, 'covered');
  // incompatible: removed/changed diff falls through to the last state
  const incompat = determineStatus({ diff: diffConstraints(base.constraints, [{ id: 'R2', kind: 'required', subject: 's2', target: 'a', expr: 'true' }]), targetDoc: base, targetRows: rows('proved'), afterVerdict: 'proved', denominator: null, mus: null, evidence: [] });
  assert.equal(incompat.status, 'incompatible');
  const real = load(path.join(LIB, 'erp', 'analyze-change.json'));
  assert.ok(SIX_STATES.includes(real.status), 'real change report carries a closed six-state status');
  assert.equal(real.status, 'incompatible');
  assert.equal(real.summary.added, 178);
  assert.equal(real.summary.removed, 7);
});

test('signoff placeholder everywhere awaiting-human/writer-null; any approved state is machine-rejected', async () => {
  const { assertNoApproved } = await import(TOOL);
  const scan = (dir) => {
    for (const entry of fs.readdirSync(dir, { withFileTypes: true })) {
      const p = path.join(dir, entry.name);
      if (entry.isDirectory()) scan(p);
      else if (entry.name.endsWith('.json')) {
        const doc = load(p);
        const find = (v, where) => {
          if (v && typeof v === 'object' && !Array.isArray(v)) {
            if ('signoff' in v) {
              assert.equal(v.signoff.state, 'awaiting-human', `${where}: signoff placeholder`);
              assert.equal(v.signoff.writer, null);
            }
            for (const [k, x] of Object.entries(v)) find(x, `${where}.${k}`);
          } else if (Array.isArray(v)) v.forEach((x, i) => find(x, `${where}[${i}]`));
        };
        find(doc, path.relative(REPO, p));
        const text = fs.readFileSync(p, 'utf8');
        assert.ok(!text.includes('"state": "approved"'), `${p} must never carry an approved signoff state`);
      }
    }
  };
  scan(LIB);
  assert.doesNotThrow(() => assertNoApproved({ signoff: { state: 'awaiting-human', writer: null } }, 'ok'));
  assert.throws(() => assertNoApproved({ signoff: { state: 'approved', writer: 'ai' } }, 'bad'), /never/);
});

test('verdict report runIds use the closed svr- prefix over canonical input content', () => {
  for (const engine of ['enum', 'sat', 'arith', 'fsm']) {
    const doc = load(path.join(LIB, 'erp', `prove-${engine}.json`));
    assert.match(doc.runId, /^svr-[0-9a-f]{16}$/);
  }
});

test('determinism scoping: index records pinned revisions and the denominator snapshot sha256', async () => {
  const index = load(path.join(LIB, 'index.json'));
  assert.equal(index.schema, 'semantic-verdict-library-index-v1');
  assert.equal(index.pinnedRevisions.erp.before, 'c889aab2f');
  assert.equal(index.pinnedRevisions.erp.after, '0a922ee97');
  assert.equal(index.pinnedRevisions.kms.commit, '9020481');
  assert.equal(index.pinnedRevisions.iot.commit, '3cdbcb21');
  assert.match(index.denominatorSnapshot.sha256, /^[0-9a-f]{64}$/);
  const { createHash } = await import('node:crypto');
  assert.equal(index.denominatorSnapshot.sha256,
    createHash('sha256').update(fs.readFileSync(SNAPSHOT, 'utf8')).digest('hex'));
});
