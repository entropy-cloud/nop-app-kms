import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  REGISTRY, TOOL, runChecks, buildContexts, buildReport, TYPE_MAPPING, selfTest, listChecks, unionOrmEntities,
  loadContexts, resolvePaths, selectChecks, requiredContexts,
  AUDIT_SYSTEM_FIELDS, STATUS_WORKFLOW_FIELDS, isAuditSystemField,
} from '../check-model-consistency.mjs';

const CHECKER = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../check-model-consistency.mjs');

/** Synthetic isomorphic model + orm packages (no filesystem). */
function makeCtx(overrides = {}) {
  const field = (name, extra = {}) => ({
    name, propId: '1', type: 'java.lang.String', displayName: name.toUpperCase(),
    mandatory: true, insertable: true, updatable: true,
    source: { file: `module-t/.../${name}`, entity: 't.dao.entity.T', field: name, layer: 'base' },
    ...extra,
  });
  const ctx = {
    bizObj: 'T', entityName: 't.dao.entity.T', module: 't',
    meta: { entityName: 't.dao.entity.T', fields: [field('id', { updatable: false }), field('code'), field('total', { type: 'java.math.BigDecimal' }), field('remark', { dict: 't-app/kind', mandatory: false })] },
    view: {
      bizObjName: 'T', objMeta: '/erp/t/model/T/T.xmeta',
      grids: [{ id: 'list', cols: [{ id: 'code', label: 'CODE', mandatory: true, source: { file: 'v.xml', field: 'code' } }] }],
      forms: [{ id: 'add', fields: [{ name: 'code', label: 'CODE', readonlyMarker: false, source: { file: 'v.xml', field: 'code' } }] }],
    },
    biz: { actions: [{ name: 'doIt', kind: 'mutation', args: [{ name: 'id', type: 'String' }, { name: 'svcCtx', kind: 'ServiceContext' }], source: { file: 'b.xbiz', field: 'doIt' } }] },
    ormModule: 't',
    ormEntity: { name: 't.dao.entity.T', fields: [
      { name: 'id', stdDataType: 'string', stdSqlType: 'BIGINT' },
      { name: 'code', stdDataType: 'string', stdSqlType: 'VARCHAR' },
      { name: 'total', stdDataType: 'decimal', precision: 20, scale: 4 },
      { name: 'remark', stdDataType: 'string' },
    ] },
    ...overrides,
  };
  return ctx;
}

const ormStub = { indexes: { entityToModule: { 't.dao.entity.T': 't' }, dictToFields: { 't-app/kind': ['t:T.total'] } }, modules: {} };

const codes = (res, id) => res[id].findings.map((f) => `${f.severity}:${f.code}`);

test('clean synthetic pair produces zero findings across MC-01..MC-05', () => {
  const res = runChecks({ model: [makeCtx()], orm: ormStub });
  for (const id of ['MC-01', 'MC-02', 'MC-03', 'MC-04', 'MC-05']) {
    assert.deepEqual(res[id].findings, [], `${id} expected clean, got ${JSON.stringify(res[id].findings)}`);
  }
});

test('MC-01: unknown view field = error; label mismatch = info; mandatory mismatch = warn', () => {
  const ctx = makeCtx();
  ctx.view.grids[0].cols.push({ id: 'ghost', label: 'G', source: { file: 'v.xml', field: 'ghost' } });
  ctx.view.grids[0].cols.push({ id: 'total', label: ' wrong label ', source: { file: 'v.xml', field: 'total' } });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-01']);
  assert.ok(codes(res, 'MC-01').includes('error:unknown-view-field'));
  assert.ok(codes(res, 'MC-01').includes('info:label-mismatch'));
  // mandatory mismatch: grid mandatory=true but meta mandatory=false
  ctx.view.grids[0].cols.push({ id: 'remark', label: 'REMARK', mandatory: true, source: { file: 'v.xml', field: 'remark' } });
  const res2 = runChecks({ model: [ctx], orm: ormStub }, ['MC-01']);
  assert.ok(codes(res2, 'MC-01').includes('warn:mandatory-mismatch'));
});

test('MC-01: layout group markers are structural, never field membership', () => {
  const ctx = makeCtx();
  ctx.view.forms.push({ id: 'edit', fields: [{ name: 'total', label: 'T', group: 'amt', source: { file: 'v.xml', field: 'total' } }], groups: [{ id: 'amt', label: '金额', kind: 'open', source: {} }] });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-01']);
  assert.ok(!res['MC-01'].findings.some((f) => f.backlinks[0]?.field === 'amt'), 'group id must not be treated as a field');
});

test('MC-02: missing-field error, unmapped-type warn, precision/scale equality, relation props exempt', () => {
  const ctx = makeCtx();
  ctx.meta.fields.push({ name: 'noCol', type: 'java.lang.String', source: { file: 'm.xmeta', field: 'noCol' } });
  ctx.meta.fields.push({ name: 'org', type: 'java.lang.String', 'ext:kind': 'to-one', source: { file: 'm.xmeta', field: 'org' } });
  ctx.meta.fields.push({ name: 'flag', type: 'java.time.LocalDateTime', source: { file: 'm.xmeta', field: 'flag' } });
  ctx.ormEntity.fields.push({ name: 'flag', stdDataType: 'string' });
  ctx.ormEntity.fields.push({ name: 'totalBad', stdDataType: 'decimal', precision: 18, scale: 2 });
  ctx.meta.fields.push({ name: 'totalBad', type: 'java.math.BigDecimal', precision: '20', scale: '4', source: { file: 'm.xmeta', field: 'totalBad' } });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  const f = res['MC-02'].findings;
  assert.ok(f.some((x) => x.code === 'missing-field' && x.backlinks[0].field === 'noCol'), 'plain prop without ORM column = error');
  assert.ok(!f.some((x) => x.backlinks[0]?.field === 'org'), 'to-one relation prop exempt from missing-field');
  assert.ok(f.some((x) => x.code === 'unmapped-type' && x.backlinks[0].field === 'flag'), 'java type vs stdDataType mismatch = warn unmapped-type');
  assert.ok(f.some((x) => x.code === 'precision-mismatch' && x.backlinks[0].field === 'totalBad'));
  assert.equal(res['MC-02'].coverage.relationProps, 1);
});

test('MC-02: entityName unresolvable in orm index = missing-entity error', () => {
  const ctx = makeCtx({ ormModule: undefined, ormEntity: undefined });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.ok(codes(res, 'MC-02').includes('error:missing-entity'));
});

test('MC-03: non-exempt undeclared arg = api-contract-drift error; ServiceContext always exempt', () => {
  const ctx = makeCtx();
  ctx.biz.actions[0].args.push({ name: 'mystery', type: 'String', source: { file: 'b.xbiz', field: 'mystery' } });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-03']);
  assert.ok(codes(res, 'MC-03').includes('error:api-contract-drift'));
  assert.equal(res['MC-03'].coverage.argsExempt, 1);
});

test('MC-04: dangling dict ref = warn with backlink', () => {
  const ctx = makeCtx();
  const res = runChecks({ model: [ctx], orm: { indexes: { dictToFields: {} } } }, ['MC-04']);
  assert.ok(codes(res, 'MC-04').includes('warn:unknown-dict'));
});

test('MC-05: list grids are not write surfaces; add-form insertable=false = error; readonly marker vs mandatory = warn', () => {
  const ctx = makeCtx();
  ctx.meta.fields.push({ name: 'lock', insertable: false, updatable: false, source: { file: 'm.xmeta', field: 'lock' } });
  // list grid col: NOT a write surface → no finding even though updatable=false
  ctx.view.grids[0].cols.push({ id: 'lock', mandatory: true, source: { file: 'v.xml', field: 'lock' } });
  const res0 = runChecks({ model: [ctx], orm: ormStub }, ['MC-05']);
  assert.deepEqual(res0['MC-05'].findings, []);
  // add form showing insertable=false field → error
  ctx.view.forms[0].fields.push({ name: 'lock', label: 'L', readonlyMarker: false, source: { file: 'v.xml', field: 'lock' } });
  const res1 = runChecks({ model: [ctx], orm: ormStub }, ['MC-05']);
  assert.ok(codes(res1, 'MC-05').includes('error:crud-insert-contradiction'));
  // readonly marker on mandatory field → warn
  const ctx2 = makeCtx();
  ctx2.view.forms[0].fields[0].readonlyMarker = true;
  const res2 = runChecks({ model: [ctx2], orm: ormStub }, ['MC-05']);
  assert.ok(codes(res2, 'MC-05').includes('warn:readonly-mandatory-conflict'));
});

test('registry is pluggable: nine shipped entries, --checks selection filters', () => {
  assert.deepEqual(REGISTRY.map((r) => r.id), ['MC-01', 'MC-02', 'MC-03', 'MC-04', 'MC-05', 'MC-06', 'MC-07', 'MC-08', 'MC-09']);
  assert.ok(REGISTRY.every((r) => Array.isArray(r.sourcePair) && Array.isArray(r.contexts) && r.contexts.length > 0 && typeof r.mappingRule === 'string' && typeof r.run === 'function'));
  const res = runChecks({ model: [makeCtx()], orm: ormStub }, ['MC-04']);
  assert.deepEqual(Object.keys(res), ['MC-04']);
  assert.ok(listChecks().includes('MC-01'));
  assert.ok(listChecks().includes('contexts: fsm,config,orm'), '--list-checks shows each entry contexts');
  assert.equal(TOOL.version, '1.3.0', 'tool version is the 1.3.0 contract');
});

test('1.3.0: an unknown --checks id is a tooling error (exit 1, stderr names it)', () => {
  const r = spawnSync(process.execPath, [CHECKER, '--checks', 'MC-99', '--no-default-report'], { encoding: 'utf8' });
  assert.equal(r.status, 1, `expected exit 1, got ${r.status}: ${r.stderr}`);
  assert.match(r.stderr, /unknown check id\(s\): MC-99/);
});

test('buildReport aggregates per-check counts and coverage', () => {
  const ctx = makeCtx();
  ctx.view.grids[0].cols.push({ id: 'ghost', label: 'G', source: { file: 'v.xml', field: 'ghost' } });
  const res = runChecks({ model: [ctx], orm: ormStub });
  const report = buildReport(res, { bizObjEntities: 1 }, { generatedAt: 't', modelDir: 'm', ormDir: 'o', checks: 'all' });
  assert.equal(report.checkCounts['MC-01'].total, 1);
  assert.equal(report.checkCounts['MC-01'].codes['unknown-view-field'], 1);
  assert.equal(report.findings['MC-01'].length, 1);
  assert.equal(report.coverage.bizObjEntities, 1);
});

test('TYPE_MAPPING covers the live java-type surface', () => {
  for (const jt of ['java.lang.String', 'java.lang.Integer', 'java.math.BigDecimal', 'java.time.LocalDate', 'java.time.LocalDateTime', 'java.lang.Boolean', 'java.lang.Long']) {
    assert.ok(Array.isArray(TYPE_MAPPING[jt]) && TYPE_MAPPING[jt].length > 0, jt);
  }
});

test('--self-test fault-injection suite passes end-to-end', () => {
  const passed = selfTest();
  assert.ok(passed.length >= 34, `expected >=34 assertions, got ${passed.length}`);
});

// ---- mk5c policy-adjust rules ----

test('mk5c: severityPolicy is the single severity source — every registry code registered exactly once, info scale present', () => {
  const seen = new Set();
  for (const r of REGISTRY) {
    for (const [code, sev] of Object.entries(r.severityPolicy)) {
      const key = `${r.id}:${code}`;
      assert.ok(!seen.has(key), `duplicate code ${key}`);
      seen.add(key);
      assert.ok(['error', 'warn', 'info'].includes(sev), `${key} severity ${sev} outside error|warn|info`);
    }
  }
  assert.ok(REGISTRY.find((r) => r.id === 'MC-01').severityPolicy['custom-view-field'] === 'info');
  assert.ok(REGISTRY.find((r) => r.id === 'MC-05').severityPolicy['add-edit-layout-divergence'] === 'warn');
  // rule functions never carry severity
  const ctx = makeCtx();
  ctx.view.grids[0].cols.push({ id: 'ghost', label: 'G', source: { file: 'v.xml', field: 'ghost' } });
  const raw = REGISTRY.find((r) => r.id === 'MC-01').run({ model: [ctx], orm: ormStub });
  assert.ok(raw.findings.every((f) => f.severity === undefined), 'rule functions must not push severity');
});

test('mk5c MC-01: custom col info / substring info / cross-language count-only via synthetic contexts', () => {
  const ctx = makeCtx();
  ctx.view.grids[0].cols.push({ id: 'rel', custom: 'true', source: { file: 'v.xml', field: 'rel' } });
  ctx.meta.fields[2].displayName = '合计额'; // substring of view label? no — view label CODE; exercise substring pair below
  const ctx2 = makeCtx();
  ctx2.view.grids[0].cols[0].label = '编码子串';
  ctx2.meta.fields[1].displayName = '编码';
  const res = runChecks({ model: [ctx, ctx2], orm: ormStub }, ['MC-01']);
  const codes = res['MC-01'].findings.map((f) => `${f.severity}:${f.code}`);
  assert.ok(codes.includes('info:custom-view-field'), 'custom col → info custom-view-field');
  assert.ok(codes.includes('info:label-substring-mismatch'), '编码子串 vs 编码 substring → info');
  const gridParaphrase = res['MC-01'].findings.filter((f) => f.code === 'label-mismatch' && f.backlinks[0]?.surface === 'grid');
  assert.deepEqual(gridParaphrase, [], `no grid-surface paraphrase left: ${JSON.stringify(gridParaphrase.map((f) => f.message))}`);
  // the remaining warn comes from the add form's CODE label (displayName now 编码)
  console.log('PARA', res['MC-01'].coverage.labelParaphraseWarns, JSON.stringify(res['MC-01'].coverage.labelParaphraseWarnsByEntity), JSON.stringify(res['MC-01'].findings.map((f) => [f.code, f.message, f.backlinks.map((b) => b.surface)])));
  const ctx3 = makeCtx();
  ctx3.meta.fields[1].displayName = undefined;
  ctx3.meta.fields[1]['i18n-en:displayName'] = 'Code';
  const res3 = runChecks({ model: [ctx3], orm: ormStub }, ['MC-01']);
  assert.deepEqual(res3['MC-01'].findings, []);
  // 2 = grid col + add form field, both zh-only vs en-only displayName — count-only, zero findings
  assert.equal(res3['MC-01'].coverage.labelCrossLanguageIncomparable, 2, 'zh-only view label vs en-only displayName → count-only');
  assert.deepEqual(res3['MC-01'].findings, []);
});

test('mk5c MC-05: audit allowlist demotes double-false only; status workflow demotes updatable=false', () => {
  assert.ok(isAuditSystemField('createTime') && isAuditSystemField('approvedByX') && isAuditSystemField('postedFlag') && isAuditSystemField('id'));
  assert.ok(!isAuditSystemField('code') && !isAuditSystemField('approvalBiz'), 'prefix families are anchored (approved…/posted…)');
  const ctx = makeCtx();
  ctx.meta.fields.push({ name: 'createTime', insertable: false, updatable: false, source: { file: 'm.xmeta', field: 'createTime' } });
  ctx.meta.fields.push({ name: 'docStatus', mandatory: true, updatable: false, source: { file: 'm.xmeta', field: 'docStatus' } });
  ctx.view.forms.push({ id: 'edit', fields: [
    { name: 'createTime', source: { file: 'v.xml', field: 'createTime' } },
    { name: 'docStatus', readonlyMarker: true, source: { file: 'v.xml', field: 'docStatus' } },
  ], groups: [] });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-05']);
  const codes = res['MC-05'].findings.map((f) => `${f.severity}:${f.code}`);
  assert.ok(codes.includes('info:audit-update-info'), 'edit form double-false audit field → audit-update-info');
  assert.ok(codes.includes('info:status-workflow-readonly-info'), 'docStatus readonly+updatable=false → status-workflow-readonly-info');
  assert.equal(res['MC-05'].coverage.auditAllowlistDemoted, 1);
  assert.equal(res['MC-05'].coverage.statusWorkflowDemoted, 1);
  // partial false is NOT exempt
  const ctx2 = makeCtx();
  ctx2.meta.fields.push({ name: 'createTime', insertable: false, updatable: true, source: { file: 'm.xmeta', field: 'createTime' } });
  ctx2.view.forms[0].fields.push({ name: 'createTime', source: { file: 'v.xml', field: 'createTime' } });
  const res2 = runChecks({ model: [ctx2], orm: ormStub }, ['MC-05']);
  assert.ok(res2['MC-05'].findings.some((f) => f.severity === 'error' && f.code === 'crud-insert-contradiction'), 'partial-false audit field keeps original severity');
});

test('mk5c MC-05: all-custom grid exempt; add-edit-layout-divergence fires on declared-prototype mismatch', () => {
  const ctx = makeCtx();
  ctx.view.grids.push({ id: 'archive', cols: [
    { id: 'createTime', custom: 'true', mandatory: true, source: { file: 'v.xml', field: 'createTime' } },
    { id: 'rel', custom: 'true', mandatory: true, source: { file: 'v.xml', field: 'rel' } },
  ] });
  ctx.view.grids.push({ id: 'mixed', cols: [
    { id: 'createTime', mandatory: true, source: { file: 'v.xml', field: 'createTime' } },
    { id: 'rel', custom: 'true', mandatory: true, source: { file: 'v.xml', field: 'rel' } },
  ] });
  ctx.meta.fields.push({ name: 'createTime', insertable: false, updatable: false, source: { file: 'm.xmeta', field: 'createTime' } });
  ctx.view.forms.push({ id: 'add', declaredPrototype: 'edit', fields: [{ name: 'code', source: { file: 'v.xml', field: 'code' } }], groups: [] });
  ctx.view.forms.push({ id: 'edit', fields: [{ name: 'code', source: { file: 'v.xml', field: 'code' } }, { name: 'remark', source: { file: 'v.xml', field: 'remark' } }], groups: [] });
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-05']);
  const surfaces = res['MC-05'].findings.map((f) => f.backlinks[0]?.surface);
  assert.ok(!surfaces.some((s) => s === 'grid:archive'), 'all-custom grid exempt');
  assert.ok(surfaces.some((s) => s === 'grid:mixed'), 'mixed grid still checked');
  assert.equal(res['MC-05'].coverage.gridCustomExempt, 1);
  assert.ok(res['MC-05'].findings.some((f) => f.code === 'add-edit-layout-divergence' && f.severity === 'warn'), 'declared prototype with diverging own layout → warn');
});

test('MC-02 regression: multi-declared entities resolve to the UNION across all orm module records', () => {
  // Nop partial re-declaration: home record (14 fields incl. accountType=string)
  // + foreign partial records (accountType=int) must not produce false missing-field
  // or unmapped-type findings via a last-writer-wins entityToModule mapping.
  const entity = (name, fields) => ({ name, fields });
  const home = entity('t.dao.entity.T', [
    { name: 'id', stdDataType: 'string' },
    { name: 'code', stdDataType: 'string' },
    { name: 'total', stdDataType: 'decimal', precision: 20, scale: 4 },
    { name: 'remark', stdDataType: 'string' },
    { name: 'accountType', stdDataType: 'string' },
  ]);
  const partial1 = entity('t.dao.entity.T', [
    { name: 'id', stdDataType: 'string' },
    { name: 'accountType', stdDataType: 'int' }, // conflicting partial declaration
    { name: 'ghostColumnHomeMissing' === 'x' ? 'x' : 'partialOnly', stdDataType: 'string' },
  ]);
  const orm = {
    indexes: { entityToModule: { 't.dao.entity.T': 'partial-mod' }, dictToFields: { 't-app/kind': ['t:T.total'] } },
    modules: {
      'home-mod': { module: 'home-mod', entities: [home] },
      'partial-mod': { module: 'partial-mod', entities: [partial1] },
    },
  };
  const union = unionOrmEntities(orm);
  assert.equal(union['t.dao.entity.T'].fields.length, 6, 'union carries fields from ALL records');
  assert.equal(union['t.dao.entity.T']._declaredIn.length, 2, 'per-record provenance kept');
  assert.equal(union['t.dao.entity.T'].fields.find((f) => f.name === 'accountType').stdDataType, 'string', 'fullest (home) record wins field-level conflicts');

  const model = {
    indexes: { bizObjToEntity: { T: 't.dao.entity.T' }, entityToModule: { 't.dao.entity.T': 'home-mod' } },
    modules: { 'home-mod': { module: 'home-mod', meta: {}, view: {}, biz: {} } },
  };
  // minimal meta/view/biz for the entity (all xmeta props exist in the union)
  const fld = (name, extra = {}) => ({ name, type: 'java.lang.String', source: { file: 'm.xmeta', entity: 't.dao.entity.T', field: name }, ...extra });
  model.modules['home-mod'].meta.T = { entityName: 't.dao.entity.T', fields: [fld('id'), fld('code'), fld('accountType'), fld('total', { type: 'java.math.BigDecimal' }), fld('remark', { dict: 't-app/kind', mandatory: false })] };
  const ctxs = buildContexts(model, orm);
  const res = runChecks({ model: ctxs, orm }, ['MC-02']);
  assert.deepEqual(res['MC-02'].findings.map((f) => f.message), [], `union resolution must yield zero MC-02 findings, got ${JSON.stringify(res['MC-02'].findings)}`);

  // and a genuinely missing column still errors under union resolution
  model.modules['home-mod'].meta.T.fields.push(fld('trulyMissing'));
  const res2 = runChecks({ model: buildContexts(model, orm), orm }, ['MC-02']);
  assert.ok(res2['MC-02'].findings.some((f) => f.code === 'missing-field' && f.backlinks[0].field === 'trulyMissing'));
});

// ---- 1.2.0 multi-context framework ----

function writeMinimalOrm(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 't.json'), JSON.stringify({ module: 't', entities: {} }));
  fs.writeFileSync(path.join(dir, 'indexes.json'), JSON.stringify({ entityToModule: { 'app.erp.sal.dao.entity.SalOrder': 'sales' }, dictToFields: {} }));
}

function writeMinimalConfig(dir) {
  fs.mkdirSync(dir, { recursive: true });
  fs.writeFileSync(path.join(dir, 'dictionaries.json'), JSON.stringify({ dictionaries: [] }));
  fs.writeFileSync(path.join(dir, 'config-keys.json'), JSON.stringify({ keys: [] }));
}

test('1.2.0: a missing env/default context skips the checks that need it and counts them', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ctx-'));
  try {
    const ormDir = path.join(tmp, 'orm');
    const cfgDir = path.join(tmp, 'cfg');
    writeMinimalOrm(ormDir);
    writeMinimalConfig(cfgDir);
    const paths = resolvePaths({ '--orm': ormDir, '--config': cfgDir }, { ERP_DIR: path.join(tmp, 'no-erp') });
    assert.equal(paths.fsm.source, 'env', 'fsm default derives from ERP_DIR and records source=env');
    const { contexts, skipped } = loadContexts({ selected: selectChecks(['MC-06']), paths });
    assert.deepEqual(skipped, [{ check: 'MC-06', context: 'fsm', source: 'env' }]);
    assert.equal(contexts.fsm, undefined);
    const res = runChecks(contexts, ['MC-06']);
    assert.equal(res['MC-06'].skipped, true, 'check is marked skipped, not errored');
    assert.deepEqual(res['MC-06'].findings, []);
    const report = buildReport(res, { skipped }, { generatedAt: 't', modelDir: 'm', ormDir: 'o', checks: 'MC-06' });
    assert.equal(report.checkCounts['MC-06'].total, 0);
    assert.equal(report.checkCounts['MC-06'].skipped, true, 'checkCounts carries the skip flag');
    assert.deepEqual(report.coverage.skipped, [{ check: 'MC-06', context: 'fsm', source: 'env' }]);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('1.2.0: an explicitly flagged missing context path is a tooling error', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ctx-flag-'));
  try {
    const ormDir = path.join(tmp, 'orm');
    const cfgDir = path.join(tmp, 'cfg');
    writeMinimalOrm(ormDir);
    writeMinimalConfig(cfgDir);
    const paths = resolvePaths({ '--fsm': path.join(tmp, 'no-fsm'), '--orm': ormDir, '--config': cfgDir });
    assert.equal(paths.fsm.source, 'flag');
    assert.throws(() => loadContexts({ selected: selectChecks(['MC-06']), paths }), /--fsm directory not found/);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('1.2.0: only the contexts of the selected checks are loaded', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-ctx-lazy-'));
  try {
    const erpRoot = path.join(tmp, 'erp');
    fs.mkdirSync(erpRoot, { recursive: true });
    assert.deepEqual([...requiredContexts(selectChecks(['MC-01']))], ['model', 'orm']);
    const paths = resolvePaths({
      '--erp': erpRoot,
      '--fsm': path.join(tmp, 'no-fsm'),
      '--config': path.join(tmp, 'no-cfg'),
      '--model': path.join(tmp, 'no-model'),
      '--orm': path.join(tmp, 'no-orm'),
    });
    // MC-08 declares only the erp context: the explicitly invalid fsm/config/model/orm paths are never resolved
    const { contexts } = loadContexts({ selected: selectChecks(['MC-08']), paths });
    assert.deepEqual(Object.keys(contexts), ['erp']);
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

test('1.2.0: --no-default-report leaves the canonical consistency report untouched', () => {
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc-report-owner-'));
  try {
    const modelDir = path.join(tmp, 'model');
    const ormDir = path.join(tmp, 'orm');
    fs.mkdirSync(modelDir, { recursive: true });
    fs.writeFileSync(path.join(modelDir, 'manifest.json'), JSON.stringify({ pipeline: 'model-package-v1' }));
    fs.writeFileSync(path.join(modelDir, 'indexes.json'), JSON.stringify({ bizObjToEntity: {}, entityToModule: {} }));
    writeMinimalOrm(ormDir);
    const canonical = path.join(modelDir, 'consistency-report.json');
    const scoped = path.join(tmp, 'scoped.json');
    const r1 = spawnSync(process.execPath, [CHECKER, '--model', modelDir, '--orm', ormDir, '--checks', 'MC-01', '--no-default-report', '--report', scoped], { encoding: 'utf8' });
    assert.equal(r1.status, 0, r1.stderr);
    assert.equal(fs.existsSync(canonical), false, 'scoped run must not write the canonical report');
    assert.equal(fs.existsSync(scoped), true, '--report target is still written');
    const r2 = spawnSync(process.execPath, [CHECKER, '--model', modelDir, '--orm', ormDir, '--checks', 'MC-01'], { encoding: 'utf8' });
    assert.equal(r2.status, 0, r2.stderr);
    assert.equal(fs.existsSync(canonical), true, 'default run still owns the canonical report');
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
});

/* ---- WI11: Timestamp mapping, stdSqlType fallback, platform dict fallback ---- */

test('WI11 MC-02: java.sql.Timestamp declared; real missing-field errors are never swallowed', () => {
  assert.deepEqual(TYPE_MAPPING['java.sql.Timestamp'], ['timestamp']);
  const ctx = makeCtx();
  ctx.meta.fields.push({ name: 'postedAt', type: 'java.sql.Timestamp', source: { file: 'm.xmeta', field: 'postedAt' } });
  ctx.ormEntity.fields.push({ name: 'postedAt', stdDataType: 'timestamp', stdSqlType: 'TIMESTAMP' });
  const ok = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.ok(!ok['MC-02'].findings.some((f) => f.backlinks[0]?.field === 'postedAt'), 'Timestamp↔timestamp maps clean');
  ctx.ormEntity.fields.find((f) => f.name === 'postedAt').stdDataType = 'date';
  const bad = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.ok(bad['MC-02'].findings.some((f) => f.code === 'unmapped-type' && f.backlinks[0].field === 'postedAt'), 'Timestamp vs date mismatches');
  // real missing-field error is NOT swallowed by the fallback table
  ctx.meta.fields.push({ name: 'noCol', type: 'java.sql.Timestamp', source: { file: 'm.xmeta', field: 'noCol' } });
  const miss = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.ok(miss['MC-02'].findings.some((f) => f.code === 'missing-field' && f.backlinks[0].field === 'noCol'), 'missing ORM column stays error');
});

test('WI11 MC-02: stdSqlType→stdDataType fallback recovers comparability; both absent stays inconclusive', () => {
  const ctx = makeCtx();
  ctx.meta.fields.push({ name: 'updAt', type: 'java.time.LocalDateTime', source: { file: 'm.xmeta', field: 'updAt' } });
  ctx.ormEntity.fields.push({ name: 'updAt', stdSqlType: 'TIMESTAMP' }); // no stdDataType
  const res = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.ok(!res['MC-02'].findings.some((f) => f.backlinks[0]?.field === 'updAt'), 'fallback TIMESTAMP→timestamp matches LocalDateTime');
  assert.equal(res['MC-02'].coverage.typeFallbackUsed, 1);
  // both keys absent ⇒ inconclusive (no finding, counted as inconclusive), never a pass
  ctx.ormEntity.fields.find((f) => f.name === 'updAt').stdSqlType = undefined;
  const inc = runChecks({ model: [ctx], orm: ormStub }, ['MC-02']);
  assert.equal(inc['MC-02'].coverage.typeInconclusive, 1);
});

test('WI11 MC-06: platform dict fallback from erp checkout dump closes the value domain', async () => {
  const { loadPlatformDicts, loadFsmContext, loadConfigContext } = await import('../check-model-consistency.mjs');
  const erp = fs.mkdtempSync(path.join(os.tmpdir(), 'mc06-platform-'));
  const dictDir = path.join(erp, 'app-erp-all', '_dump', 'nop-app', 'dict');
  fs.mkdirSync(dictDir, { recursive: true });
  fs.mkdirSync(path.join(dictDir, 'wf'), { recursive: true });
  const fsmDir = path.join(erp, 'state-machines');
  fs.mkdirSync(fsmDir, { recursive: true });
  fs.writeFileSync(path.join(dictDir, 'wf', 'approve-status.dict.yaml'), `<?xml version="1.0" encoding="UTF-8" ?>
<dict label="审批状态" valueType="string">
    <option label="未提交" value="UNSUBMITTED"/>
    <option label="待审批" value="SUBMITTED"/>
    <option label="已通过" value="APPROVED"/>
    <option label="已驳回" value="REJECTED"/>
</dict>
`);
  fs.writeFileSync(path.join(fsmDir, 'sal.fsm.xml'), `<?xml version="1.0" encoding="UTF-8" ?>
<state-machine initial="UNSUBMITTED" stateProp="approveStatus" stateValueType="string">
  <var name="entity" type="SalOrder" mandatory="true"/>
  <state id="UNSUBMITTED"/>
  <state id="SUBMITTED"/>
  <state id="APPROVED"/>
  <state id="REJECTED"/>
</state-machine>
`);
  const cfgDir = path.join(erp, 'cfg');
  fs.mkdirSync(cfgDir, { recursive: true });
  fs.writeFileSync(path.join(cfgDir, 'dictionaries.json'), JSON.stringify({ dictionaries: [{ name: 'erp/doc-status', options: [{ value: 'DRAFT' }] }] }));
  fs.writeFileSync(path.join(cfgDir, 'config-keys.json'), JSON.stringify({ keys: [] }));
  const ormDir = path.join(erp, 'orm');
  fs.mkdirSync(ormDir, { recursive: true });
  fs.writeFileSync(path.join(ormDir, 'manifest.json'), JSON.stringify({ tool: 'ingest-model', schemaVersion: 1 }));
  // build a minimal orm package by hand: loadOrmPackage needs manifest/indexes + module files
  fs.writeFileSync(path.join(ormDir, 'indexes.json'), JSON.stringify({ entityToModule: { 'app.erp.sal.dao.entity.SalOrder': 'sales' }, dictToFields: {} }));
  fs.writeFileSync(path.join(ormDir, 'sales.json'), JSON.stringify({ module: 'sales', source: [], props: {}, dicts: {}, entities: {
    'app.erp.sal.dao.entity.SalOrder': { name: 'app.erp.sal.dao.entity.SalOrder', tableName: 'sal_order', fields: [
      { name: 'approveStatus', dict: 'wf/approve-status', stdDataType: 'string', stdSqlType: 'VARCHAR' },
    ] },
  } }));
  const mc = await import('../check-model-consistency.mjs');
  const res = mc.runChecks({
    fsm: mc.loadFsmContext(fsmDir), config: mc.loadConfigContext(cfgDir),
    orm: mc.loadOrmPackage(ormDir), erp: mc.loadErpContext(erp),
  }, ['MC-06'])['MC-06'];
  assert.deepEqual(res.findings, [], 'platform dict wf/approve-status resolves; all four states in domain');
  const dicts = loadPlatformDicts(erp);
  assert.ok(dicts.get('wf/approve-status').options.some((o) => o.value === 'APPROVED'), 'APPROVED option read from dump dict');
  // remove APPROVED from the dump → state-value finding with full option list (not dict-missing)
  // (loadPlatformDicts caches per erp root, so the negative round uses a renamed root)
  fs.writeFileSync(path.join(dictDir, 'wf', 'approve-status.dict.yaml'), `<dict><option label="未提交" value="UNSUBMITTED"/></dict>
`);
  const erp2 = `${erp}-neg`;
  fs.renameSync(erp, erp2);
  const fsmDir2 = path.join(erp2, 'state-machines');
  const cfgDir2 = path.join(erp2, 'cfg');
  const ormDir2 = path.join(erp2, 'orm');
  const res2 = mc.runChecks({
    fsm: mc.loadFsmContext(fsmDir2), config: mc.loadConfigContext(cfgDir2),
    orm: mc.loadOrmPackage(ormDir2), erp: mc.loadErpContext(erp2),
  }, ['MC-06'])['MC-06'];
  assert.ok(res2.findings.some((f) => f.code === 'fsm-state-value-not-in-dict' && f.message.includes('"APPROVED"')), 'dict domain comparison is real, not a rubber stamp');
  assert.ok(!res2.findings.some((f) => f.code === 'fsm-dict-missing'));
  fs.rmSync(erp2, { recursive: true, force: true });
});
