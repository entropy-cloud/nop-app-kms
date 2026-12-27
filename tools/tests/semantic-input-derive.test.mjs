import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '../..');
const DERIVE = path.join(REPO, 'tools/semantic-input-derive.mjs');
const SEMANTIC_CORE_CLI = path.join(REPO, 'tools/semantic-core/cli.mjs');
const REAL_INSTANCE = path.join(REPO, 'tools/data/dsl-semantic-view/semantic-input-v1.json');
const REAL_LEDGER = path.join(REPO, 'tools/data/dsl-semantic-view/semantic-input-evidence.json');
const REAL_FACT_MODEL = path.join(REPO, 'tools/data/dsl-semantic-view/dsl-fact-model.json');
const REAL_PROFILE = path.join(REPO, 'profiles/erp.profile.yaml');
const TMP = path.join(REPO, '_tmp/wi20-tests');

function runNode(script, args, cwd = REPO) {
  return spawnSync(process.execPath, [script, ...args], { encoding: 'utf8', cwd });
}

/** Build a minimal synthetic dsl-fact-model-v1 fixture exercising every closed rule. */
function writeFixture() {
  fs.mkdirSync(TMP, { recursive: true });
  const factModel = {
    catalogKind: 'dsl-fact-model-v1',
    domain: 'dsl-semantic-analysis',
    erpCommit: 'fixture0commit',
    erpHeadObserved: 'fixture0head',
    erpReadPolicy: 'git-show-committed-content-only',
    inputs: { xdefCatalogKind: 'xdef-metamodel-catalog-v1', xdefCatalogRunId: 'x', xtendMergedViewKind: 'xtend-merged-view-v1', xtendMergedViewRunId: 'y' },
    p1: {
      actionDeclarations: [],
      entityDeclarations: [
        { declaredIn: 'vfs:orm/_app.orm.xml', entity: 'app.demo.dao.entity.DemoOrder', file: 'orm/_app.orm.xml', kind: 'entity', layer: 'base', line: 10, origin: 'handwritten', subject: 'vfs:orm/_app.orm.xml', typeRef: null },
        { declaredIn: 'vfs:orm/_app.orm.xml', entity: 'app.demo.dao.entity.DemoItem', file: 'orm/_app.orm.xml', kind: 'entity', layer: 'base', line: 40, origin: 'handwritten', subject: 'vfs:orm/_app.orm.xml', typeRef: null },
      ],
      fieldDeclarations: [
        { declaredIn: 'vfs:model/DemoOrder.xmeta', file: 'model/DemoOrder.xmeta', kind: 'field', layer: 'meta', line: 12, origin: 'handwritten', propId: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:status', typeRef: null, xmeta: true },
        { declaredIn: 'vfs:model/DemoOrder.xmeta', file: 'model/DemoOrder.xmeta', kind: 'field', layer: 'meta', line: 22, origin: 'handwritten', propId: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:count', typeRef: null, xmeta: true },
        { declaredIn: 'vfs:model/DemoOrder.xmeta', file: 'model/DemoOrder.xmeta', kind: 'field', layer: 'meta', line: 32, origin: 'handwritten', propId: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:code', typeRef: null, xmeta: true },
        { declaredIn: 'vfs:model/DemoItem.xmeta', file: 'model/DemoItem.xmeta', kind: 'field', layer: 'meta', line: 5, origin: 'generated', propId: null, subject: 'entity:app.demo.dao.entity.DemoItem.field:code', typeRef: null, xmeta: true },
        { declaredIn: 'vfs:model/DemoItem.xmeta', file: 'model/DemoItem.xmeta', kind: 'field', layer: 'meta', line: 9, origin: 'handwritten', propId: null, subject: 'entity:app.demo.dao.entity.DemoItem.field:atime', typeRef: null, xmeta: true },
      ],
      i18nKeyDeclarations: [], paramDeclarations: [],
      relationDeclarations: [
        { declaredIn: 'vfs:orm/_app.orm.xml', file: 'orm/_app.orm.xml', kind: 'relation', layer: 'base', line: 60, origin: 'handwritten', refEntityName: 'app.demo.dao.entity.DemoItem', subject: 'entity:app.demo.dao.entity.DemoOrder.relation:items', typeRef: 'to-one' },
      ],
      resourceDeclarations: [], returnDeclarations: [],
    },
    p2: {
      dictDomains: [
        { allowedLit: ['RED', 'GREEN'], declaredIn: 'vfs:dict/demo-color.dict.yaml', defaultLit: null, domain: 'string', kind: 'dict-domain', mandatory: null, optionCount: 2, precision: null, propId: null, scale: null, seedLiteralSource: 'dict-yaml-option', subject: 'dict:demo-color', type: 'string', unit: null },
      ],
      fieldDomains: [
        { allowedLit: null, defaultLit: null, dict: 'demo-color', domain: null, kind: 'field-domain', mandatory: true, precision: null, primary: false, propId: '1', scale: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:status', type: 'string', unit: null },
        { allowedLit: null, defaultLit: null, dict: null, domain: null, kind: 'field-domain', mandatory: true, precision: null, primary: false, propId: '2', scale: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:count', type: 'long', unit: null },
        { allowedLit: ['RED', 'GREEN'], defaultLit: null, dict: null, domain: null, kind: 'field-domain', mandatory: false, precision: null, primary: true, propId: '3', scale: null, subject: 'entity:app.demo.dao.entity.DemoOrder.field:code', type: 'string', unit: null },
        { allowedLit: ['RED', 'GREEN'], defaultLit: null, dict: null, domain: null, kind: 'field-domain', mandatory: false, precision: null, primary: true, propId: '1', scale: null, subject: 'entity:app.demo.dao.entity.DemoItem.field:code', type: 'string', unit: null },
        { allowedLit: null, defaultLit: null, dict: null, domain: null, kind: 'field-domain', mandatory: false, precision: null, primary: false, propId: '2', scale: null, subject: 'entity:app.demo.dao.entity.DemoItem.field:atime', type: 'timestamp', unit: null },
      ],
      stateValueDomains: [
        { allowedLit: null, defaultLit: null, domain: 'string', entityFqcn: 'DemoOrder', entityFqcnDerivation: 'fsm-var-entity', generated: false, ignoreUnknownTransition: null, kind: 'state-value-domain', mandatory: null, precision: null, propId: null, scale: null, stateValueType: 'string', subject: 'state-machine:demo-order-flow', type: 'string', unit: null },
      ],
    },
    p3: { edges: [], featEdges: [], resolutionTierPolicy: {} },
    p4: { derives: [], overrides: [], propagates: [], revisionRef: [], shadows: [] },
    p5: { channels: [], javaAbsenceDeclaration: {}, useFacts: [] },
    p6: {
      events: [],
      states: [
        { declaredIn: 'state-machine:demo-order-flow', displayName: '草稿', final: false, kind: 'state', subject: 'entity:app.demo.dao.entity.DemoOrder.state:DRAFT', typeRef: 'string' },
        { declaredIn: 'state-machine:demo-order-flow', displayName: '已批', final: false, kind: 'state', subject: 'entity:app.demo.dao.entity.DemoOrder.state:APPROVED', typeRef: 'string' },
      ],
      stateValueTypeMarker: 'STRING',
      transitions: [
        { event: 'approve', eventSubject: null, from: 'DRAFT', kind: 'transition', predicate: null, subject: 'entity:app.demo.dao.entity.DemoOrder.state:DRAFT', to: 'APPROVED', transitionId: 'approve_APPROVED' },
      ],
    },
    p7: { enforcementEvidence: [], exposures: [], grants: [], restricts: [] },
    p8: { absences: [], denominators: { p1: { relationDeclarations: 1 }, p2: { dictDomains: 1, fieldDomains: 5, stateValueDomains: 1, total: 7 }, p3: { total: 0 }, p4: { total: 0 }, p5: { total: 0 }, p6: { events: 0, states: 2, total: 3, transitions: 1 }, p7: { total: 0 }, p8: { unmodeledInventory: 0, zeroInputDsls: 0 } }, dispositions: [], dispositionSet: [], hardChecks: [], i18nEn: [], notApplicable: [], propId: null, reconciliation: {}, unmodeled: [] },
    runId: 'fixture-fact-model-runid',
    subjectIdContract: { closedForms: [] },
    workItem: 'fixture',
  };
  const fmPath = path.join(TMP, 'fact-model.json');
  fs.writeFileSync(fmPath, JSON.stringify(factModel, null, 2));
  const profilePath = path.join(TMP, 'demo.profile.yaml');
  fs.writeFileSync(profilePath, [
    'schema: project-profile-v1',
    'project: demo',
    'displayName: demo',
    'allowedRoots: ["/tmp/nop-app-demo"]',
    'readonly: true',
    '',
  ].join('\n'));
  return { factModel, fmPath, profilePath, out: path.join(TMP, 'semantic-input-v1.json'), evidenceOut: path.join(TMP, 'semantic-input-evidence.json') };
}

function deriveFixture(extra = []) {
  const fx = writeFixture();
  const res = runNode(DERIVE, [
    '--project', 'demo',
    '--fact-model', fx.fmPath,
    '--profile', fx.profilePath,
    '--out', fx.out,
    '--evidence-out', fx.evidenceOut,
    ...extra,
  ]);
  return { res, fx };
}

test('mapping rules: dict option → enums+domain, mandatory → required, fsm transition → lifecycle-claim, relation → inclusion-dependency', () => {
  const { res, fx } = deriveFixture();
  assert.equal(res.status, 0, res.stderr);
  const inst = JSON.parse(fs.readFileSync(fx.out, 'utf8'));
  assert.deepEqual(Object.keys(inst).sort(), ['constraints', 'enums', 'fields', 'schema']);
  assert.equal(inst.schema, 'semantic-input-v1');
  // dict option domain → named enum + enum-typed field
  assert.deepEqual(inst.enums['demo_color'], ['GREEN', 'RED']);
  assert.equal(inst.fields['DemoOrder__status'], 'demo_color');
  // closed type map: long → int; timestamp field NOT emitted (unrepresentable)
  assert.equal(inst.fields['DemoOrder__count'], 'int');
  assert.equal(inst.fields['DemoItem__atime'], undefined);
  // fsm states → enum + state field
  assert.deepEqual(inst.enums['demo_order_flow'], ['APPROVED', 'DRAFT']);
  assert.equal(inst.fields['DemoOrder__state'], 'demo_order_flow');
  const byKind = Object.groupBy(inst.constraints, (c) => c.kind);
  // mandatory → required
  const req = byKind.required.find((c) => c.target === 'DemoOrder__status');
  assert.ok(req, 'required constraint for mandatory field');
  assert.equal(req.expr, 'true');
  // dict option literals → domain constraint with Enum.member literals
  const dom = byKind.domain.find((c) => c.target === 'DemoOrder__status');
  assert.ok(dom, 'domain constraint from dict allowedLit');
  assert.deepEqual(dom.allowed, ['demo_color.GREEN', 'demo_color.RED']);
  // fsm transition → lifecycle-claim
  const life = byKind['lifecycle-claim'][0];
  assert.equal(life.from, 'demo_order_flow.DRAFT');
  assert.equal(life.to, 'demo_order_flow.APPROVED');
  assert.equal(life.stateField, 'DemoOrder__state');
  assert.equal(life.entity, 'DemoOrder');
  // relation with identical endpoint literal domains → inclusion-dependency (heuristic, never promoted)
  const incl = byKind['inclusion-dependency'][0];
  assert.equal(incl.source, 'DemoOrder__code');
  assert.equal(incl.target, 'DemoItem__code');
  assert.deepEqual(incl.mapping, [{ from: 'GREEN', to: ['GREEN'] }, { from: 'RED', to: ['RED'] }]);
});

test('file:line evidence inherited verbatim from P1 declarations into the ledger', () => {
  const { res, fx } = deriveFixture();
  assert.equal(res.status, 0, res.stderr);
  const ledger = JSON.parse(fs.readFileSync(fx.evidenceOut, 'utf8'));
  assert.deepEqual(Object.keys(ledger).sort(), ['denominators', 'factModelRunId', 'profile', 'project', 'rules', 'runId', 'schema', 'unrepresentable']);
  assert.equal(ledger.schema, 'semantic-input-evidence-v1');
  assert.equal(ledger.project, 'demo');
  assert.equal(ledger.factModelRunId, 'fixture-fact-model-runid');
  assert.match(ledger.runId, /^[0-9a-f]{64}$/);
  const fieldRule = ledger.rules.find((r) => r.ref === 'DemoOrder__status' && r.ruleId === 'R5-DOMAIN-ENUM-FIELD');
  assert.ok(fieldRule);
  assert.equal(fieldRule.file, 'model/DemoOrder.xmeta');
  assert.equal(fieldRule.line, 12);
  assert.equal(fieldRule.origin, 'handwritten');
  assert.equal(fieldRule.layer, 'meta');
  const itemField = ledger.rules.find((r) => r.ref === 'DemoItem__code');
  assert.equal(itemField.file, 'model/DemoItem.xmeta');
  assert.equal(itemField.line, 5);
  assert.equal(itemField.origin, 'generated');
  // every rule entry carries project attribution
  for (const r of ledger.rules) assert.equal(r.project, 'demo');
});

test('runId is reproducible from input content', () => {
  const a = deriveFixture();
  const b = deriveFixture();
  assert.equal(a.res.status, 0);
  assert.equal(b.res.status, 0);
  const la = JSON.parse(fs.readFileSync(a.fx.evidenceOut, 'utf8'));
  const lb = JSON.parse(fs.readFileSync(b.fx.evidenceOut, 'utf8'));
  assert.equal(la.runId, lb.runId);
  assert.match(la.runId, /^[0-9a-f]{64}$/);
});

test('derived output is deterministic (byte-identical rerun) and timestamp-free', () => {
  const a = deriveFixture();
  const b = deriveFixture();
  assert.equal(a.res.status, 0);
  assert.equal(b.res.status, 0);
  assert.equal(fs.readFileSync(a.fx.out, 'utf8'), fs.readFileSync(b.fx.out, 'utf8'));
  assert.equal(fs.readFileSync(a.fx.evidenceOut, 'utf8'), fs.readFileSync(b.fx.evidenceOut, 'utf8'));
  assert.doesNotMatch(fs.readFileSync(a.fx.out, 'utf8'), /20\d\d-\d\d-\d\dT/);
});

test('--project missing or mismatched is fail-loud exit 2', () => {
  const fx = writeFixture();
  const missing = runNode(DERIVE, [
    '--fact-model', fx.fmPath, '--profile', fx.profilePath,
    '--out', fx.out, '--evidence-out', fx.evidenceOut,
  ]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /--project is required/);
  const wrong = runNode(DERIVE, [
    '--project', 'other',
    '--fact-model', fx.fmPath, '--profile', fx.profilePath,
    '--out', fx.out, '--evidence-out', fx.evidenceOut,
  ]);
  assert.equal(wrong.status, 2);
  assert.match(wrong.stderr, /does not match/);
});

test('--out / --evidence-out under analyzed/ rejected exit 2 with zero writes', () => {
  const fx = writeFixture();
  const analyzedOut = path.join(TMP, 'analyzed', 'semantic-input-v1.json');
  const res = runNode(DERIVE, [
    '--project', 'demo',
    '--fact-model', fx.fmPath, '--profile', fx.profilePath,
    '--out', analyzedOut, '--evidence-out', fx.evidenceOut,
  ]);
  assert.equal(res.status, 2);
  assert.ok(!fs.existsSync(path.join(TMP, 'analyzed')), 'no analyzed/ directory created');
  const res2 = runNode(DERIVE, [
    '--project', 'demo',
    '--fact-model', fx.fmPath, '--profile', fx.profilePath,
    '--out', fx.out, '--evidence-out', path.join(TMP, 'analyzed', 'evidence.json'),
  ]);
  assert.equal(res2.status, 2);
  assert.ok(!fs.existsSync(path.join(TMP, 'analyzed')), 'no analyzed/ directory created');
});

test('unrepresentable groups are registered with denominators, never washed', () => {
  const { res, fx } = deriveFixture();
  assert.equal(res.status, 0, res.stderr);
  const ledger = JSON.parse(fs.readFileSync(fx.evidenceOut, 'utf8'));
  const timestamp = ledger.unrepresentable.find((u) => u.groupId === 'p2-field-type-outside-closed-map');
  assert.ok(timestamp);
  assert.equal(timestamp.denominator, 1);
  assert.equal(timestamp.emitted, 0);
  for (const u of ledger.unrepresentable) {
    assert.ok(Number.isInteger(u.denominator) && u.denominator >= 0);
    assert.ok(u.reason && u.reason.length > 0);
  }
});

test('real derived instance is consumed by semantic-core validate (valid: true)', () => {
  assert.ok(fs.existsSync(REAL_INSTANCE), 'real instance must exist');
  const reportPath = path.join(TMP, 'real-validate-report.json');
  const res = runNode(SEMANTIC_CORE_CLI, ['validate', '--input', REAL_INSTANCE, '--out', reportPath]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(reportPath, 'utf8'));
  assert.equal(report.valid, true);
  assert.equal(report.summary.rejected, 0);
});

test('negative: a deliberately corrupted derived instance is rejected by semantic-core validate with exit 2', () => {
  const corruptedPath = path.join(TMP, 'corrupted-instance.json');
  fs.mkdirSync(TMP, { recursive: true });
  // structural corruption: truncate the real instance into invalid JSON
  const raw = fs.readFileSync(REAL_INSTANCE, 'utf8');
  fs.writeFileSync(corruptedPath, raw.slice(0, Math.floor(raw.length / 2)));
  const res = runNode(SEMANTIC_CORE_CLI, ['validate', '--input', corruptedPath]);
  assert.equal(res.status, 2, `expected exit 2, got ${res.status}`);
});

test('real evidence ledger stays consistent with the real instance and fact model', () => {
  const ledger = JSON.parse(fs.readFileSync(REAL_LEDGER, 'utf8'));
  const fm = JSON.parse(fs.readFileSync(REAL_FACT_MODEL, 'utf8'));
  assert.equal(ledger.factModelRunId, fm.runId);
  assert.equal(ledger.project, 'erp');
  assert.equal(ledger.profile.project, 'erp');
  assert.ok(ledger.rules.length > 0);
  assert.ok(ledger.rules.every((r) => r.project === 'erp'));
  // P3/P5/P7 denominators carried explicitly, not washed
  const groups = Object.fromEntries(ledger.unrepresentable.map((u) => [u.groupId, u]));
  assert.equal(groups['p3-cross-file-resolution'].denominator, fm.p8.denominators.p3.total);
  assert.equal(groups['p5-java-seven-channel'].denominator, fm.p8.denominators.p5.total);
  assert.equal(groups['p7-auth-enforcement'].denominator, fm.p8.denominators.p7.total);
});
