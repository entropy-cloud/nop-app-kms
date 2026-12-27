#!/usr/bin/env node
// change-plan.test.mjs — M2-WI6 变更模式库与 change-plan 工具自测（node:test，零外部依赖）。
// 覆盖：Phase 1 模式 schema 完备性/确定性/校准提交真实性（git cat-file -e）；
// Phase 2 P/D/F/V 四集合投影、epistemic、unresolved 如实上报；
// Phase 3 E-6 校准验收（7b064d98b，D 9/9，手改 5 文件逐条归因）。
// Plan: docs/plans/erp-change-impact/2026-12-27-1130-wi6-change-plan-plan.md

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const TOOL = path.join(ROOT, 'tools', 'change-plan.mjs');
const PATTERN_DIR = path.join(ROOT, 'tools', 'data', 'change-patterns');
const ERP = process.env.ERP_DIR || '/Volumes/data2/app/nop-app-erp';
const IDS = [
  'add-persisted-field',
  'add-state-transition-policy',
  'add-action-processor',
  'override-delta-bean',
  'add-config-key-switch',
];

function run(extra = []) {
  return spawnSync(process.execPath, [TOOL, ...extra], {
    cwd: ROOT, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
  });
}

function gitOk(args) {
  return spawnSync('git', args, { cwd: ERP, encoding: 'utf8' }).status === 0;
}

const sortDeep = (v) => Array.isArray(v) ? v.map(sortDeep)
  : v && typeof v === 'object'
    ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, sortDeep(v[k])]))
    : v;

test('Phase 1: exactly 5 deterministic key-sorted change-pattern-v1 files, all heuristic', () => {
  const files = readdirSync(PATTERN_DIR).filter((f) => f.endsWith('.json')).sort();
  assert.deepEqual(files, [...IDS.map((id) => `${id}.json`)].sort());
  for (const f of files) {
    const raw = readFileSync(path.join(PATTERN_DIR, f), 'utf8');
    const obj = JSON.parse(raw);
    assert.equal(raw, JSON.stringify(sortDeep(obj), null, 2) + '\n', `${f} must be key-sorted deterministic JSON`);
    assert.equal(obj.schemaVersion, 'change-pattern-v1');
    assert.equal(obj.id, f.replace(/\.json$/, ''));
    assert.equal(obj.epistemic, 'heuristic');
    for (const k of ['primary', 'P', 'D', 'F', 'V', 'source', 'calibration']) assert.ok(obj[k], `${f} missing ${k}`);
    for (const group of ['P', 'D', 'F', 'V']) {
      assert.ok(Array.isArray(obj[group]) && obj[group].length > 0, `${f}.${group} must be non-empty`);
    }
    for (const group of ['P', 'D', 'F', 'V']) {
      for (const item of obj[group]) {
        if (item.epistemic !== undefined) assert.equal(item.epistemic, 'heuristic');
      }
    }
    assert.ok(obj.calibration.commits.length >= 3, `${f} needs >=3 calibration commits`);
    assert.equal(obj.calibration.epistemic, 'heuristic');
    for (const c of obj.calibration.commits) {
      assert.ok(gitOk(['cat-file', '-e', `${c}^{commit}`]), `${f}: ${c} must exist in erp git`);
    }
    if (obj.V.some((v) => v.family === 'MC')) {
      const mc = obj.V.find((v) => v.family === 'MC');
      assert.ok(mc.ids.includes('MC-01') && mc.ids.includes('MC-05'));
    }
    assert.ok(obj.source.some((s) => s.startsWith('entropy:') || s.startsWith('erp:')));
  }
});

test('Phase 1: add-persisted-field D/F/V matches audit E-6 shape', () => {
  const p = JSON.parse(readFileSync(path.join(PATTERN_DIR, 'add-persisted-field.json'), 'utf8'));
  assert.equal(p.primary, 'orm-entity');
  assert.equal(p.P[0].locate, 'entity source file');
  assert.ok(p.D.some((d) => d.family.startsWith('codegen:orm+meta+crud-api+i18n+orm-web') && d.regenerate === 'always'));
  assert.ok(p.D.some((d) => d.artifact === 'deploy-sql' && d.regenerate === 'never'));
  assert.deepEqual(p.F.map((f) => f.via), ['view-col', 'layout-replace', 'shadow-copy', 'relations']);
  assert.ok(p.V[0].ids.includes('MC-01'));
  assert.deepEqual(p.calibration.commits, ['7b064d98b', '23b08d0ea', '2944f25ce']);
});

test('Phase 2: all 5 patterns project P/D/F/V with provenance/epistemic and knowledge-report-v1', () => {
  const cases = [
    ['add-persisted-field', '--entity', 'ErpMdPartner'],
    ['add-state-transition-policy', '--entity', 'ErpSalOrder'],
    ['add-action-processor', '--entity', 'ErpSalOrder', '--action', 'approve'],
    ['override-delta-bean', '--entity', 'ErpCsTicket'],
    ['add-config-key-switch', '--key', 'erp-aps.auto-dispatch-enabled'],
  ];
  for (const args of cases) {
    const r = run(['--pattern', ...args]);
    assert.equal(r.status, 0, `${args.join(' ')} failed: ${r.stderr}`);
    const o = JSON.parse(r.stdout);
    assert.equal(o.report.schema, 'knowledge-report-v1');
    assert.equal(o.report.domain, 'change-plan');
    assert.equal(o.epistemic, 'heuristic');
    for (const key of ['P', 'F', 'V']) assert.ok(Array.isArray(o[key]) && o[key].length > 0);
    assert.ok(o.D && Array.isArray(o.D.derived) && Array.isArray(o.D.absent));
    for (const item of [...o.P, ...o.D.derived, ...o.F, ...o.V]) {
      assert.ok(item.provenance, `${args[0]}: missing provenance`);
      assert.equal(item.epistemic, 'heuristic');
    }
    for (const item of o.F) {
      assert.ok(['present', 'unresolved'].includes(item.status));
      if (item.status === 'unresolved') assert.ok(item.reason, 'unresolved must carry reason');
    }
  }
});

test('Phase 2: unknown pattern / unresolved input / text format behave honestly', () => {
  assert.equal(run(['--pattern', 'no-such-pattern', '--entity', 'ErpMdPartner']).status, 2);
  const unknownKey = run(['--pattern', 'add-config-key-switch', '--key', 'erp-does.not-exist']);
  assert.equal(unknownKey.status, 0);
  const o = JSON.parse(unknownKey.stdout);
  assert.ok(o.P.every((p) => p.status === 'unresolved' && p.reason));
  assert.ok(o.F.every((f) => f.status === 'unresolved' && f.reason));
  const text = run(['--pattern', 'add-persisted-field', '--entity', 'ErpMdPartner', '--format', 'text']);
  assert.equal(text.status, 0);
  assert.match(text.stdout, /change-plan: add-persisted-field \/ ErpMdPartner/);
  assert.match(text.stdout, /knowledge-report-v1 summary:/);
});

test('Phase 2: F consumes WI4 string-bindings, WI5 artifact graph and WI1 code-impact', () => {
  const r = run(['--pattern', 'add-action-processor', '--entity', 'ErpSalOrder', '--action', 'approve']);
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  const viewAction = o.F.filter((x) => x.via === 'view-action');
  assert.ok(viewAction.some((x) => x.status === 'present' && x.resolutionTier), 'WI4 view-action edges consumed');
  const graphEdge = o.F.find((x) => x.status === 'present' && x.evidence?.includes('artifact-graph.sqlite'));
  assert.ok(graphEdge, 'WI5 artifact graph edges consumed');
  const viaStrings = o.F.map((x) => x.via);
  assert.ok(viaStrings.includes('grants') && viaStrings.includes('injects'));
  const r2 = run(['--pattern', 'add-state-transition-policy', '--entity', 'ErpSalOrder']);
  const o2 = JSON.parse(r2.stdout);
  assert.ok(o2.F.some((x) => x.via === 'calls' && x.evidence?.includes('code-impact.mjs')), 'WI1 code-impact consumed');
});

test('Phase 3: E-6 acceptance — 7b064d98b D recall 9/9, 5 hand edits attributed', () => {
  const r = run(['--pattern', 'add-persisted-field', '--entity', 'ErpMdPartner', '--calibration', '7b064d98b']);
  assert.equal(r.status, 0, r.stderr);
  const o = JSON.parse(r.stdout);
  const cal = o.calibration;
  assert.equal(cal.commit, '7b064d98b');
  assert.equal(cal.totalFiles, 18);
  assert.deepEqual(cal.dRecall, { recalled: 9, expected: 9, ratio: 1 });
  assert.equal(cal.recalledHandSyncedD.length, 3);
  assert.equal(cal.falsePositives.length, 5);
  assert.equal(cal.missedD.length, 0);
  for (const fp of cal.falsePositives) {
    assert.ok(fp.attribution && fp.reason, `false positive ${fp.file} needs attribution`);
    assert.match(fp.attribution, /independent-hand-edit/);
  }
  const fpFiles = cal.falsePositives.map((f) => f.file);
  assert.ok(fpFiles.some((f) => f.endsWith('ResolvedPrice.java')));
  assert.ok(fpFiles.some((f) => f.endsWith('ErpMdConstants.java')));
  assert.ok(o.report.facts.some((f) => f.kind === 'change-pattern-d-recall'));
  assert.equal(o.report.signals.filter((s) => s.kind === 'false-positive-attribution').length, 5);
});

test('Phase 3: calibration commits validated; nonexistent commit fails honestly', () => {
  assert.ok(gitOk(['cat-file', '-e', '7b064d98b^{commit}']));
  const r = run(['--pattern', 'add-persisted-field', '--entity', 'ErpMdPartner', '--calibration', '0deadbeef0']);
  assert.equal(r.status, 1);
  assert.match(r.stderr, /校准提交在 ERP 仓不存在/);
});
