#!/usr/bin/env node
// model-surface-report.test.mjs — M2-WI10 派生家族、影子实体、布局覆盖只读工具自测（node:test）。
// Plan: docs/plans/erp-change-impact/2026-12-27-1220-wi10-derived-shadow-layout-plan.md

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(ROOT, 'tools', 'model-surface-report.mjs');
const ERP = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';
const REPORTS = {
  family: path.join(ROOT, 'tools', 'data', 'derived-family-report.json'),
  shadows: path.join(ROOT, 'tools', 'data', 'shadow-entities-report.json'),
  layouts: path.join(ROOT, 'tools', 'data', 'layout-override-report.json'),
};

function run(mode, extraEnv = {}) {
  return spawnSync(process.execPath, [TOOL, ...(mode ? [mode] : [])], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
    env: { ...process.env, ...extraEnv },
  });
}

const sortDeep = (v) => Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
    : v;
const load = (f) => JSON.parse(readFileSync(f, 'utf8'));
const deterministic = (f) => {
  const raw = readFileSync(f, 'utf8');
  assert.equal(raw, JSON.stringify(sortDeep(load(f)), null, 2) + '\n', `${f} must be key-sorted deterministic JSON`);
  assert.ok(!/"(?:generatedAt|timestamp|ingestedAt)"/.test(raw), `${f} must not carry clock timestamps`);
};

test('Phase 1: --family checks 368 entities x 9 codegen artifacts honestly', () => {
  const r = run('--family');
  assert.equal(r.status, 0, r.stderr);
  const j = load(REPORTS.family);
  deterministic(REPORTS.family);
  assert.equal(j.erpHead, 'c889aab2f');
  assert.equal(j.codegenArtifactCount, 9);
  assert.deepEqual(j.handSyncedSqlExcluded, ['hand-synced-sql']);
  assert.equal(j.summary.entities, 368);
  assert.equal(j.summary.checkedArtifacts, 368 * 9);
  assert.equal(j.summary.complete, 353);
  assert.equal(j.summary.incomplete, 15);
  assert.equal(j.summary.presentArtifacts + j.summary.missingArtifacts, j.summary.checkedArtifacts);
  assert.equal(j.summary.missingArtifacts, 30);
  assert.equal(j.entities.length, 368);
  assert.ok(j.missing.every((m) => m.ruleId === 'derived-input-bean' || m.ruleId === 'derived-output-bean'));
  assert.ok(/entities=368 complete=353 incomplete=15/.test(r.stdout));
});

test('Phase 2: --shadows maps 113 notGenCode shadows onto 23 targets with fail-loud guarantee', () => {
  const r = run('--shadows');
  assert.equal(r.status, 0, r.stderr);
  const j = load(REPORTS.shadows);
  deterministic(REPORTS.shadows);
  assert.equal(j.summary.notGenCodeDeclarations, 113);
  assert.equal(j.summary.shadowEdges, 113);
  assert.equal(j.summary.targets, 23);
  assert.equal(j.summary.unresolved, 0);
  assert.equal(j.targets.length, 23);
  assert.equal(j.edges.length, 113);
  assert.ok(j.edges.every((e) => e.edge === 'shadow-of'
    && e.provenance === 'structural' && e.epistemic === 'measured'
    && j.targets.includes(e.target.entity)
    && e.target.fieldCount >= e.shadow.fieldCount
    && e.missingCount === e.missingFromShadow.length
    && e.missingFromShadow.every((f) => e.target.entity && !e.shadow.fields.includes(f))));
  const partner = j.edges.find((e) => e.shadow.file === 'module-aps/model/app-erp-aps.orm.xml' && e.shadow.line === 367);
  assert.ok(partner);
  assert.equal(partner.target.entity, 'app.erp.md.dao.entity.ErpMdOrganization');
  assert.ok(partner.missingFromShadow.includes('status'));
  assert.equal(r.status, 0);
  // fail-loud: an unclassifiable shadow (unknown tableName) must exit 1, never pass as unresolved
  const tmp = mkdtempSync(path.join(tmpdir(), 'wi10-shadow-'));
  try {
    const g = (args) => spawnSync('git', ['-C', tmp, ...args], { encoding: 'utf8' });
    assert.equal(g(['init', '-q']).status, 0);
    assert.equal(g(['config', 'user.email', 'test@example.invalid']).status, 0);
    assert.equal(g(['config', 'user.name', 'test']).status, 0);
    mkdirSync(path.join(tmp, 'aps', 'model'), { recursive: true });
    writeFileSync(path.join(tmp, 'aps', 'model', 'app-erp-aps.orm.xml'),
      '<entity name="app.erp.md.dao.entity.ErpUnknown" notGenCode="true" tableName="erp_unknown_table">\n');
    assert.equal(g(['add', 'aps/model/app-erp-aps.orm.xml']).status, 0);
    assert.equal(g(['commit', '-qm', 'fixture']).status, 0);
    const bad = run('--shadows', { ERP_DIR: tmp });
    assert.equal(bad.status, 1, `expected fail-loud exit 1, got ${bad.status}: ${bad.stderr}`);
    assert.ok(/fail-loud/.test(bad.stderr));
  } finally {
    rmSync(tmp, { recursive: true, force: true });
  }
});

test('Phase 3: --layouts regenerates all 241 replace-layout findings and attributes the 241/242 delta', () => {
  const r = run('--layouts');
  assert.equal(r.status, 0, r.stderr);
  const j = load(REPORTS.layouts);
  deterministic(REPORTS.layouts);
  assert.equal(j.summary.layoutReplaceFiles, 241);
  assert.equal(j.summary.anyReplaceFiles, 242);
  assert.equal(j.summary.delta241Vs242, 1);
  assert.equal(j.summary.withMissingProps, 241);
  assert.equal(j.findings.length, 241);
  assert.equal(j.summary.deltaAttribution.length, 1);
  const delta = j.summary.deltaAttribution[0];
  assert.equal(delta.file, 'module-master-data/erp-md-web/src/main/resources/_vfs/erp/md/pages/ErpMdMaterialCategory/ErpMdMaterialCategory.view.xml');
  assert.deepEqual(delta.replaceLines, [71, 87]);
  assert.deepEqual(delta.elements, ['table', 'table']);
  assert.ok(j.findings.every((f) => f.provenance === 'structural' && f.epistemic === 'measured'
    && f.missingCount > 0 && f.missingCount === f.missingProps.length && f.genView));
  const partner = j.findings.find((f) => f.file.includes('/ErpMdPartner/ErpMdPartner.view.xml'));
  assert.ok(partner);
  assert.ok(partner.missingProps.includes('delVersion'));
  assert.ok(!partner.handFields.includes('audit'));
  assert.ok(/replace=241 anyReplace=242/.test(r.stdout));
});

test('Phase 4: --acceptance is deterministic, regenerates all three reports, and usage errors exit 2', () => {
  const before = Object.fromEntries(Object.entries(REPORTS).map(([k, f]) => [k, readFileSync(f, 'utf8')]));
  const r = run('--acceptance');
  assert.equal(r.status, 0, r.stderr);
  for (const [k, f] of Object.entries(REPORTS)) {
    assert.equal(readFileSync(f, 'utf8'), before[k], `${k} report must be byte-identical on re-run`);
  }
  assert.ok(r.stdout.includes('"schema": "derived-surface-acceptance-v1"'));
  assert.ok(r.stdout.includes('"erpHead": "c889aab2f"'));
  assert.equal(run([]).status, 2);
  assert.equal(run(['--unknown']).status, 2);
  assert.equal(run(['--family', '--shadows']).status, 2);
});
