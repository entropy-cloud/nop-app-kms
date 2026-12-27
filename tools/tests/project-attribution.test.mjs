import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import * as pa from '../project-profile.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const CLI = path.resolve(HERE, '..', 'project-profile.mjs');
const FIXTURES = path.join(HERE, 'fixtures', 'project-attribution');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const KMS_ANCHOR = 'kms:docs/architecture/project-attribution.md';
const ERP_ANCHOR = 'erp:docs/architecture/entity-state-machine-bean.md';
const CONTRACT_FILE = path.join(FIXTURES, 'contract.json');

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 4 * 1024 * 1024 });
}

function tmpProfiles(overrides = {}) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'pa-profiles-'));
  const base = {
    schema: 'project-profile-v1',
    project: 'kms',
    displayName: 'nop-app-kms',
    allowedRoots: [pa.REPO_ROOT],
    dataPlanes: ['analyzed', 'tools'],
    anchors: ['docs/architecture/project-attribution.md'],
    semanticContracts: [],
    readonly: false,
  };
  const write = (name, obj) => {
    const lines = Object.entries(obj).map(([k, v]) =>
      `${k}: ${Array.isArray(v) ? `[${v.map((x) => JSON.stringify(x)).join(', ')}]` : typeof v === 'string' ? JSON.stringify(v) : v}`);
    fs.writeFileSync(path.join(dir, `${name}.profile.yaml`), `${lines.join('\n')}\n`, 'utf8');
  };
  write('kms', { ...base, ...(overrides.kms ?? {}) });
  if (overrides.erp !== false) {
    write('erp', {
      schema: 'project-profile-v1', project: 'erp', displayName: 'nop-app-erp',
      allowedRoots: [ERP_ROOT], dataPlanes: ['docs/architecture', 'state-machines'],
      anchors: ['docs/architecture/entity-state-machine-bean.md'],
      semanticContracts: [], readonly: true, ...(overrides.erp ?? {}),
    });
  }
  return dir;
}

test('profile loading: real kms and erp profiles with exact closed keys and readonly semantics', () => {
  const kms = pa.resolveProfile('kms');
  const erp = pa.resolveProfile('erp');
  for (const p of [kms, erp]) {
    assert.deepEqual(Object.keys(p).filter((k) => k !== 'source').sort(), [...pa.PROFILE_KEYS].sort());
    assert.equal(p.schema, 'project-profile-v1');
    assert.equal(p.allowedRoots.length > 0, true);
    assert.equal(p.allowedRoots.every((r) => path.isAbsolute(r) && fs.existsSync(r)), true);
    assert.equal(p.dataPlanes.length > 0, true);
  }
  assert.equal(kms.project, 'kms');
  assert.equal(kms.allowedRoots[0], pa.REPO_ROOT);
  assert.equal(erp.project, 'erp');
  assert.equal(erp.allowedRoots[0], ERP_ROOT);
  assert.equal(erp.readonly, true);
});

test('closed keys: unknown, missing, duplicate keys and bad schema fail loud exit 2', () => {
  const dir = tmpProfiles({ kms: { extra: 'nope' } });
  assert.throws(() => pa.resolveProfile('kms', { profilesDir: dir }), (e) => e.exit === 2 && e.reason === 'E_PROFILE_SCHEMA');
  const missing = tmpProfiles();
  fs.writeFileSync(path.join(missing, 'kms.profile.yaml'), 'schema: project-profile-v1\nproject: kms\n', 'utf8');
  assert.throws(() => pa.resolveProfile('kms', { profilesDir: missing }), (e) => e.exit === 2 && e.reason === 'E_PROFILE_SCHEMA');
  const dup = tmpProfiles();
  fs.appendFileSync(path.join(dup, 'kms.profile.yaml'), 'schema: project-profile-v1\n', 'utf8');
  assert.throws(() => pa.resolveProfile('kms', { profilesDir: dup }), (e) => e.exit === 2 && e.reason === 'E_PROFILE_SCHEMA');
  const badErp = tmpProfiles({ erp: { readonly: false } });
  assert.throws(() => pa.resolveProfile('erp', { profilesDir: badErp }), (e) => e.exit === 2 && e.reason === 'E_PROFILE_SCHEMA');
  assert.throws(() => pa.resolveProfile('unknown'), (e) => e.exit === 2 && e.reason === 'E_UNKNOWN_PROJECT');
  for (const d of [dir, missing, dup, badErp]) fs.rmSync(d, { recursive: true, force: true });
});

test('out-of-bounds root and non-existent root fail loud exit 2', () => {
  const dir = tmpProfiles({ kms: { allowedRoots: [os.tmpdir()] } });
  assert.throws(() => pa.resolveProfile('kms', { profilesDir: dir }), (e) => e.exit === 2 && e.reason === 'E_OUT_OF_BOUNDS_ROOT');
  const confined = tmpProfiles();
  assert.throws(() => pa.resolveProfile('erp', { profilesDir: confined, allowedRoots: [pa.REPO_ROOT] }),
    (e) => e.exit === 2 && e.reason === 'E_OUT_OF_BOUNDS_ROOT');
  assert.throws(() => pa.assertOutPath(path.join(pa.REPO_ROOT, 'analyzed', 'out.json')),
    (e) => e.exit === 2 && e.reason === 'E_OUT_PROTECTED');
  assert.doesNotThrow(() => pa.assertOutPath('_tmp/wi17/out.json'));
  for (const d of [dir, confined]) fs.rmSync(d, { recursive: true, force: true });
});

test('anchor attribution: required <project>:<path> prefix and in-root existence', () => {
  assert.equal(pa.assertAttribution(KMS_ANCHOR, 'kms').path, 'docs/architecture/project-attribution.md');
  assert.equal(pa.assertAttribution(ERP_ANCHOR, 'erp').path, 'docs/architecture/entity-state-machine-bean.md');
  assert.throws(() => pa.assertAttribution('docs/architecture/project-attribution.md', 'kms'),
    (e) => e.exit === 2 && e.reason === 'E_ANCHOR_ATTRIBUTION');
  assert.throws(() => pa.assertAttribution('kms:docs/architecture/does-not-exist.md', 'kms'),
    (e) => e.exit === 2 && e.reason === 'E_ANCHOR_ATTRIBUTION');
  assert.throws(() => pa.assertAttribution('kms:../../etc/passwd', 'kms'),
    (e) => e.exit === 2 && e.reason === 'E_ANCHOR_ATTRIBUTION');
});

test('semantic-contract-v1 closed keys, epistemic enum and allowedCrossings', () => {
  const contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf8'));
  assert.deepEqual(contract, pa.assertContractSchema(contract));
  assert.equal(pa.assertCrossProject('kms', 'erp', contract, ERP_ANCHOR), contract);
  assert.throws(() => pa.assertCrossProject('erp', 'kms', contract, ERP_ANCHOR),
    (e) => e.exit === 1 && e.reason === 'E_CROSS_PROJECT_UNCONTRACTED');
  assert.throws(() => pa.assertCrossProject('kms', 'erp', contract, 'erp:other/file.md'),
    (e) => e.exit === 1 && e.reason === 'E_CROSS_PROJECT_UNCONTRACTED');
  for (const mutation of [
    { ...contract, unknown: 1 },
    { ...contract, epistemic: 'unproven' },
    { ...contract, from: 'kms', to: 'kms' },
    { ...contract, allowedCrossings: { ...contract.allowedCrossings, extra: [] } },
  ]) {
    assert.throws(() => pa.assertContractSchema(mutation), (e) => e.exit === 2 && e.reason === 'E_CONTRACT_SCHEMA');
  }
});

test('CLI report closed keys, runId digest, deterministic sorting and no timestamps', () => {
  const out = path.join(os.tmpdir(), `pa-det-${process.pid}.json`);
  const args = ['check', '--project', 'kms', '--anchor', KMS_ANCHOR, '--out', out];
  const r1 = runCli(args);
  assert.equal(r1.status, 0, r1.stderr);
  const text1 = fs.readFileSync(out, 'utf8');
  const report = JSON.parse(text1);
  assert.equal(report.schema, 'project-attribution-check-v1');
  assert.deepEqual(Object.keys(report).sort(), [...pa.REPORT_TOP_KEYS].sort());
  assert.deepEqual(Object.keys(report.summary).sort(), [...pa.SUMMARY_KEYS].sort());
  const input = { schema: 'project-attribution-check-v1', project: 'kms', anchor: KMS_ANCHOR, targetProject: null, contract: null };
  assert.equal(report.runId, `pa-${pa.sha256(pa.canonicalJson(input)).slice(0, 16)}`);
  assert.equal(report.allowed, true);
  assert.deepEqual(report.reasons, []);
  assert.equal(report.summary.profileLoaded, true);
  assert.equal(report.summary.anchorChecked, true);
  assert.equal(runCli(args).status, 0);
  assert.equal(fs.readFileSync(out, 'utf8'), text1);
  assert.equal(/\d{4}-\d{2}-\d{2}|timestamp|generatedAt/i.test(text1), false);
  fs.rmSync(out, { force: true });
});

test('CLI exit table: usage/schema/unknown/out-of-bounds/analyzed-write=2, strict=1, non-strict=0', () => {
  assert.equal(runCli(['check']).status, 2);
  assert.equal(runCli(['check', '--project', 'unknown']).status, 2);
  assert.equal(runCli(['check', '--project', 'kms', '--out', 'analyzed/evil.json']).status, 2);
  assert.equal(runCli(['check', '--project', 'kms', '--out', path.join(pa.REPO_ROOT, 'analyzed', 'erp-model', 'evil.json')]).status, 2);
  assert.equal(runCli(['check', '--project', 'kms', '--contract', path.join(os.tmpdir(), 'missing-contract.json')]).status, 2);
  const badContract = path.join(os.tmpdir(), `pa-bad-${process.pid}.json`);
  fs.writeFileSync(badContract, '{"schema":"semantic-contract-v1","extra":1}\n', 'utf8');
  assert.equal(runCli(['check', '--project', 'kms', '--contract', badContract]).status, 2);
  fs.rmSync(badContract, { force: true });
  assert.equal(runCli(['check', '--project', 'kms', '--anchor', 'docs/architecture/project-attribution.md', '--strict']).status, 1);
  const nonStrict = runCli(['check', '--project', 'kms', '--anchor', ERP_ANCHOR]);
  assert.equal(nonStrict.status, 0);
  assert.equal(JSON.parse(nonStrict.stdout).allowed, false);
});

test('fixtures match two-project positive and cross-project refusal contract', () => {
  const kmsPass = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'kms-pass.json'), 'utf8'));
  const erpPass = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'erp-pass.json'), 'utf8'));
  const crossReject = JSON.parse(fs.readFileSync(path.join(FIXTURES, 'cross-reject.json'), 'utf8'));
  const contract = JSON.parse(fs.readFileSync(CONTRACT_FILE, 'utf8'));
  for (const [fixture, args] of [
    [kmsPass, ['check', '--project', 'kms', '--anchor', KMS_ANCHOR]],
    [erpPass, ['check', '--project', 'erp', '--anchor', ERP_ANCHOR]],
    [crossReject, ['check', '--project', 'kms', '--anchor', ERP_ANCHOR]],
  ]) {
    const res = runCli(args);
    assert.equal(res.status, 0, res.stderr);
    const report = JSON.parse(res.stdout);
    assert.equal(report.allowed, fixture.allowed);
    assert.deepEqual(report.reasons, fixture.reasons);
    assert.deepEqual(report.summary, fixture.summary);
  }
  assert.equal(contract.from, 'kms');
  assert.equal(contract.to, 'erp');
  assert.equal(contract.allowedCrossings.anchor, ERP_ANCHOR);
});

test('second-project end-to-end isolation regression: kms/erp positive, uncontracted crossing refused, contracted allowed', () => {
  const kms = runCli(['check', '--project', 'kms', '--anchor', KMS_ANCHOR]);
  assert.equal(kms.status, 0, kms.stderr);
  assert.equal(JSON.parse(kms.stdout).allowed, true);
  const erp = runCli(['check', '--project', 'erp', '--anchor', ERP_ANCHOR]);
  assert.equal(erp.status, 0, erp.stderr);
  assert.equal(JSON.parse(erp.stdout).allowed, true);
  assert.equal(fs.existsSync(ERP_ANCHOR.replace(/^erp:/, `${ERP_ROOT}/`)), true);
  const reject = runCli(['check', '--project', 'kms', '--anchor', ERP_ANCHOR, '--strict']);
  assert.equal(reject.status, 1);
  assert.deepEqual(JSON.parse(runCli(['check', '--project', 'kms', '--anchor', ERP_ANCHOR]).stdout).reasons,
    ['E_CROSS_PROJECT_UNCONTRACTED']);
  const allowed = runCli(['check', '--project', 'kms', '--anchor', ERP_ANCHOR,
    '--target-project', 'erp', '--contract', CONTRACT_FILE, '--strict']);
  assert.equal(allowed.status, 0, allowed.stderr);
  assert.equal(JSON.parse(allowed.stdout).allowed, true);
});
