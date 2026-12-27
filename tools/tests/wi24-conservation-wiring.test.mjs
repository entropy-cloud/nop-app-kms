// wi24-conservation-wiring.test.mjs — M7-WI24 量守恒生产接线 + 架构归因门禁测试。
// 覆盖：派生输入封闭键、pin 漂移 fail-loud、witness/certificate 双向纪律、对账矛盾 fail-loud、
// verdict 不入 findings 分母（no-double-count）、归因台账封闭 category、unexplained 门禁正反例、
// 双跑 byte-identical、三冻结夹具/MCP 位次守卫。
import { test, mock } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, writeFileSync, mkdirSync, existsSync, mkdtempSync } from 'node:fs';
import { execFileSync, spawnSync } from 'node:child_process';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const ROOT = path.join(HERE, '..', '..');
const ERP = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';
const PIN = 'c889aab2f';
const INPUT_PATH = path.join(ROOT, 'tools/data/mc09/mc09-obligation-input.json');
const EVIDENCE_PATH = path.join(ROOT, 'tools/data/mc09/mc09-derive-evidence.json');
const LEDGER_PATH = path.join(ROOT, 'docs/analysis/2026-12-28-wi24-arch-attribution.json');
const ARCH_REPORT = path.join(ROOT, '_tmp/arch-patterns/report.json');

const qo = await import(path.join(ROOT, 'tools/quantity-obligations.mjs'));
const derive = await import(path.join(ROOT, 'tools/mc09-obligation-derive.mjs'));
const arch = await import(path.join(ROOT, 'tools/arch-attribution.mjs'));

const hasErp = existsSync(ERP) && existsSync(INPUT_PATH) && existsSync(EVIDENCE_PATH);
const hasArch = existsSync(ARCH_REPORT) && existsSync(LEDGER_PATH);

const tmp = () => mkdtempSync(path.join(os.tmpdir(), 'wi24-test-'));

test('derive bundle: closed keys, judge runs, drift ledger shape', { skip: !hasErp }, () => {
  const bundle = derive.loadMc09Bundle();
  assert.equal(bundle.input.schema, 'obligation-input-v1');
  for (const o of bundle.input.obligations) {
    for (const k of Object.keys(o)) assert.ok(qo.ITEM_KEYS.includes(k), `closed key ${k}`);
    assert.ok(qo.VERDICTS.includes('proved'));
    assert.equal(o.kind, 'quantity-conservation');
  }
  const report = qo.judge(bundle.input);
  assert.equal(report.obligations.length, bundle.input.obligations.length);
  assert.equal(bundle.evidence.schema, derive.DERIVE_SCHEMA);
  assert.equal(bundle.evidence.erpCommit, PIN);
  assert.ok(bundle.evidence.seedFiles.template.includes('_init-data/'));
  for (const t of bundle.evidence.templates) {
    assert.ok(t.evidence.file && t.evidence.line >= 2);
    for (const l of t.lines) assert.ok(l.evidence.file && l.evidence.line >= 2);
  }
  const inactive = bundle.evidence.skipCandidates;
  assert.ok(inactive.every((s) => s.evidence.field === 'IS_ACTIVE' && s.evidence.value === 'false'));
});

test('pin drift: stale live hash in ledger fails loud', { skip: !hasErp }, () => {
  const bundle = derive.loadMc09Bundle();
  const tampered = JSON.parse(JSON.stringify(bundle));
  tampered.evidence.liveFiles.line = 'deadbeef'.repeat(8);
  assert.throws(() => derive.buildMc09VerdictRegion({ bundle: tampered, erpRoot: ERP, mc09Coverage: { perTemplate: [] } }), /stale/);
});

test('verdict region: closed keys, drift skip named, no certificate on skipped', { skip: !hasErp }, () => {
  const bundle = derive.loadMc09Bundle();
  const coverage = {
    balanced: 1, unproven: 0, vacuous: 1, invalid: 0, unknownSide: 0,
    perTemplate: [
      { id: '1', isActive: true, state: 'balanced' },
      { id: '2', isActive: false, state: 'vacuous' },
    ],
  };
  const { region, conflicts } = derive.buildMc09VerdictRegion({ bundle, erpRoot: ERP, mc09Coverage: coverage });
  assert.deepEqual(Object.keys(region).sort(), [...derive.VERDICT_REGION_KEYS].sort());
  assert.deepEqual(conflicts, []);
  const drift = region.verdicts.filter((v) => v.reason === derive.DRIFT_REASON);
  assert.equal(region.summary.skippedPinnedSourceDrift, drift.length);
  assert.deepEqual(region.reconciliation.driftTemplates, drift.map(() => '1'));
  for (const v of region.verdicts) {
    assert.ok(qo.VERDICTS.includes(v.verdict) || v.reason === derive.DRIFT_REASON);
    if (v.verdict !== 'proved') assert.equal(v.certificate, undefined);
    if (v.verdict !== 'violated') assert.equal(v.witness, undefined);
  }
});

test('reconciliation conflict fails loud (static state vs verdict mismatch)', { skip: !hasErp }, () => {
  const bundle = derive.loadMc09Bundle();
  const coverage = {
    balanced: 1, unproven: 0, vacuous: 0, invalid: 1, unknownSide: 0,
    perTemplate: [
      { id: '1', isActive: true, state: 'balanced' },
      { id: '2', isActive: false, state: 'balanced' }, // tampered: vacuous template claimed balanced
    ],
  };
  const { conflicts } = derive.buildMc09VerdictRegion({ bundle, erpRoot: ERP, mc09Coverage: coverage });
  assert.equal(conflicts.length, 1);
  assert.equal(conflicts[0].templateId, '2');
});

test('witness discipline both directions: violated carries replayable witness, unprovable never carries certificate', () => {
  const violated = qo.judge({
    schema: 'obligation-input-v1',
    obligations: [{
      id: 't-violated', kind: 'quantity-conservation', subject: 's',
      model: { transitions: [{ id: 'swap', from: 'open', to: 'open', deltas: { X: '-1', Y: '1' } }] },
      claim: {}, initial: { state: 'open', X: '0', Y: '1' },
      invariant: { stateKey: 'posting', multipliers: { X: '1', Y: '1' }, balance: '1' },
    }],
  });
  const row = violated.obligations[0];
  assert.equal(row.verdict, 'violated');
  assert.ok(row.witness);
  assert.equal(violated.summary.witnessCount, 1);
  const item = { id: 't-violated', kind: 'quantity-conservation', subject: 's', model: { transitions: [{ id: 'swap', from: 'open', to: 'open', deltas: { X: '-1', Y: '1' } }] }, claim: {}, initial: { state: 'open', X: '0', Y: '1' }, invariant: { stateKey: 'posting', multipliers: { X: '1', Y: '1' }, balance: '1' } };
  qo.replayWitness(item, row.witness); // must not throw

  const unprovable = qo.judge({
    schema: 'obligation-input-v1',
    obligations: [{
      id: 't-unprovable', kind: 'quantity-conservation', subject: 's',
      model: { transitions: [{ id: 't1', from: 'open', to: 'open', deltas: { X: '1' } }] },
      claim: {}, initial: { state: 'open', X: '0' },
      invariant: { stateKey: 'posting', multipliers: { X: '-1' }, balance: '0' },
    }],
  });
  assert.equal(unprovable.obligations[0].verdict, 'unprovable');
  assert.equal(unprovable.obligations[0].reason, 'zero-multiplier');
  assert.equal(unprovable.obligations[0].certificate, undefined);

  const proved = qo.judge({
    schema: 'obligation-input-v1',
    obligations: [{
      id: 't-proved', kind: 'quantity-conservation', subject: 's',
      model: { transitions: [
        { id: 'd1', from: 'open', to: 'open', deltas: { X: '0' } },
        { id: 'd2', from: 'open', to: 'open', deltas: { Y: '0' } },
      ] },
      claim: {}, initial: { state: 'open', X: '0', Y: '0' },
      invariant: { stateKey: 'posting', multipliers: { X: '1', Y: '1' }, balance: '0' },
    }],
  });
  const provedRow = proved.obligations[0];
  assert.equal(provedRow.verdict, 'proved');
  assert.ok(provedRow.certificate);
  assert.deepEqual(provedRow.certificate.multipliers, { X: '1', Y: '1' });
  assert.equal(provedRow.witness, undefined);
  assert.equal(proved.summary.certificateCount, 1);
});

test('MC-09 CLI: verdict region additive, findings denominator unchanged (no double count)', { skip: !hasErp }, () => {
  const out = path.join(tmp(), 'consistency.json');
  const r = spawnSync('node', [
    path.join(ROOT, 'tools/check-model-consistency.mjs'),
    '--checks', 'MC-09', '--erp', ERP, '--erp-commit', PIN,
    '--no-default-report', '--report', out,
  ], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  const report = JSON.parse(readFileSync(out, 'utf8'));
  assert.equal(report.findings['MC-09'].length, report.checkCounts['MC-09'].total, 'verdict region must not enter findings denominator');
  assert.ok(report.mc09VerdictRegion);
  assert.equal(report.mc09VerdictRegion.verdicts.length, report.mc09VerdictRegion.obligations.length);
  assert.equal(report.checkCounts['MC-09'].codes['voucher-template-vacuous'], 1, 'static findings unchanged');
  assert.deepEqual(Object.keys(report.mc09VerdictRegion).sort(), [...derive.VERDICT_REGION_KEYS].sort());
});

test('derive determinism: double run byte-identical', { skip: !hasErp }, () => {
  const d = tmp();
  const a = path.join(d, 'a.json');
  const b = path.join(d, 'b.json');
  for (const p of [a, b]) {
    execFileSync('node', [path.join(ROOT, 'tools/mc09-obligation-derive.mjs'), '--erp', ERP, '--erp-commit', PIN, '--out', p]);
  }
  assert.equal(readFileSync(a, 'utf8'), readFileSync(b, 'utf8'));
  assert.equal(readFileSync(path.join(d, 'mc09-derive-evidence.json'), 'utf8'), readFileSync(path.join(ROOT, 'tools/data/mc09/mc09-derive-evidence.json'), 'utf8'));
});

test('arch ledger: closed schema/categories, full coverage, defect entries point at WI10', { skip: !hasArch }, () => {
  const ledger = JSON.parse(readFileSync(LEDGER_PATH, 'utf8'));
  assert.equal(ledger.schema, arch.ATTRIBUTION_SCHEMA);
  assert.ok(ledger.runId.startsWith('aa-'));
  assert.ok(!('generatedAt' in ledger) && !('timestamp' in ledger));
  for (const e of ledger.entries) {
    assert.deepEqual(Object.keys(e).sort(), [...arch.ENTRY_KEYS].sort());
    assert.ok(arch.CATEGORIES.includes(e.category), e.category);
    assert.equal(e.epistemic, 'measured');
    for (const ev of e.evidence) {
      assert.ok(ev.file && ev.line >= 1, `evidence file:line for ${ev.symbol}`);
    }
    if (e.category === 'erp-defect-awaiting-fix') assert.ok(e.ownerPointer.includes('erp-analysis-convergence-roadmap.md#wi10'));
    if (e.category === 'declared-exemption' || e.category === 'exemption-registry-candidate') assert.ok(e.ownerPointer.includes('processor-per-mutation-exemption-registry.md'));
  }
  assert.equal(ledger.total, 136);
  assert.equal(ledger.attributed, 136);
  assert.equal(ledger.unexplained, 0);
  assert.equal(Object.values(ledger.byCategory).reduce((a, b) => a + b, 0), ledger.entries.length);
  const proc03 = ledger.entries.filter((e) => e.check === 'PROC-03');
  assert.ok(proc03.length >= 11, `PROC-03 expanded per symbol: ${proc03.length}`);
});

test('arch gate positive and negative (unexplained>0 → exit 1)', { skip: !hasArch }, () => {
  const d = tmp();
  const ok = path.join(d, 'ok.json');
  let r = spawnSync('node', [path.join(ROOT, 'tools/arch-attribution.mjs'), '--report', ARCH_REPORT, '--data', path.join(ROOT, 'analyzed/erp-codegraph'), '--out', ok, '--gate'], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stderr);
  assert.match(r.stdout, /"unexplained":0/);

  const report = JSON.parse(readFileSync(ARCH_REPORT, 'utf8'));
  const m = report.models.find((x) => x.model.startsWith('PROC-01'));
  m.checks.push({ id: 'PROC-01 app.erp.test.service.entity.TBizModel.extraMutation', verdict: 'FAIL', message: 'test-injected', reason: 'app.erp.test.service.entity.TBizModel.extraMutation → app.erp.test.dao.entity._gen._T.setStatus', approx: 'exact', polarity: 'safety' });
  const injected = path.join(d, 'injected-report.json');
  writeFileSync(injected, JSON.stringify(report));
  const bad = path.join(d, 'bad.json');
  r = spawnSync('node', [path.join(ROOT, 'tools/arch-attribution.mjs'), '--report', injected, '--data', path.join(ROOT, 'analyzed/erp-codegraph'), '--out', bad, '--gate'], { encoding: 'utf8' });
  assert.equal(r.status, 1, `unexplained>0 must exit 1, got ${r.status}`);
  assert.match(r.stdout, /"unexplained":1/);
});

test('attribution determinism: double run byte-identical', { skip: !hasArch }, () => {
  const d = tmp();
  const a = path.join(d, 'a.json');
  const b = path.join(d, 'b.json');
  for (const p of [a, b]) {
    execFileSync('node', [path.join(ROOT, 'tools/arch-attribution.mjs'), '--report', ARCH_REPORT, '--data', path.join(ROOT, 'analyzed/erp-codegraph'), '--out', p]);
  }
  assert.equal(readFileSync(a, 'utf8'), readFileSync(b, 'utf8'));
});

test('--out rejects analyzed/ and usage errors exit 2', () => {
  let r = spawnSync('node', [path.join(ROOT, 'tools/arch-attribution.mjs'), '--report', ARCH_REPORT, '--data', 'analyzed/erp-codegraph', '--out', 'analyzed/x.json'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
  r = spawnSync('node', [path.join(ROOT, 'tools/mc09-obligation-derive.mjs'), '--out', 'analyzed/x.json'], { encoding: 'utf8' });
  assert.equal(r.status, 2);
});

test('frozen fixtures guard: capability projection rows=12 mcpTools=29 fixtures sha unchanged', () => {
  const r = spawnSync('node', [path.join(ROOT, 'tools/capability-projection.mjs'), '--check', '--catalog', path.join(ROOT, 'packages/kms-search/src/api-catalog.ts')], { encoding: 'utf8' });
  assert.equal(r.status, 0, r.stdout + r.stderr);
  assert.match(r.stdout, /rows=12/);
  assert.match(r.stdout, /mcpTools=29/);
});
