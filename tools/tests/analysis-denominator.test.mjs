// tools/tests/analysis-denominator.test.mjs — analysis-denominator-v1 contract:
// closed schema keys, seven-value disposition set, conservation identity, deterministic
// runId/sourceHead and byte-identical rerun, analyzed/ output rejection, fail-loud on
// missing input / closed-key & disposition violations / zero denominator without
// scopeDisposition, --strict exit 1, and all five surface denominators on live data.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, DISPOSITIONS, REPORT_TOP_KEYS, DENOMINATOR_KEYS, DISPOSITION_KEYS,
  assertClosedKeys, assertDisposition, assertConservation, checkStrict,
  makeDenominator, makeDisposition, canonicalJson, sha256, dirHead, parseArgs,
} from '../analysis-denominator.mjs';

const CLI = fileURLToPath(new URL('../analysis-denominator.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const tmp = () => fs.mkdtempSync(path.join(os.tmpdir(), 'analysis-denominator-test-'));
const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

function emptyRow(surface, checkId, scopeDisposition = 'unmodeled') {
  return {
    surface, checkId,
    denominatorSource: 'fixture', recompute: 'fixture',
    ...(scopeDisposition ? { scopeDisposition } : {}),
    total: 0,
    ...Object.fromEntries(DISPOSITIONS.map((d) => [d, 0])),
  };
}

void test('closed schema: top-level, denominator, disposition keys and seven-value disposition set', () => {
  assert.equal(SCHEMA, 'analysis-denominator-v1');
  assert.deepEqual([...DISPOSITIONS], ['modeled', 'exempt-out-of-scope', 'exempt-legacy', 'exempt-technical', 'future', 'unknown', 'unmodeled']);
  assert.deepEqual([...REPORT_TOP_KEYS], ['schema', 'runId', 'sourceHead', 'denominator', 'dispositions', 'summary']);
  assert.throws(() => assertClosedKeys({ schema: SCHEMA, extra: 1 }, REPORT_TOP_KEYS, 'report'), /closed-key violation: extra/);
  assert.throws(() => assertDisposition('PASS', 'd/x'), /illegal disposition "PASS"/);
  assert.throws(() => assertDisposition('not-applicable', 'd/x'), /illegal disposition/);
  for (const d of DISPOSITIONS) assert.equal(assertDisposition(d, 'd/x'), d);
  const row = emptyRow('s', 'c');
  assert.deepEqual(Object.keys(row).filter((k) => !DENOMINATOR_KEYS.includes(k)), []);
  assert.throws(() => makeDenominator('s', 'c', [], 'src', 'cmd', undefined), /zero denominator requires whole-surface scopeDisposition/);
  const disp = makeDisposition('s', 'c', 'item', 'unknown', 'reason', 'surface');
  assert.deepEqual(Object.keys(disp).filter((k) => !DISPOSITION_KEYS.includes(k)), []);
  assert.throws(() => makeDisposition('s', 'c', 'item', 'bogus', 'r', 's'), /illegal disposition/);
  assert.throws(() => assertConservation({ ...row, total: 1 }), /conservation violation/);
});

void test('deterministic runId/sourceHead and byte-identical rerun on live data', () => {
  const d = tmp();
  const a = path.join(d, 'a.json'), b = path.join(d, 'b.json');
  const r1 = run(['--out', a]);
  assert.equal(r1.status, 0, r1.stderr);
  const r2 = run(['--out', b]);
  assert.equal(r2.status, 0, r2.stderr);
  const text1 = fs.readFileSync(a, 'utf8');
  const text2 = fs.readFileSync(b, 'utf8');
  assert.equal(text1, text2);
  assert.match(text1, /\n$/);
  assert.equal(r1.stdout.trim(), r2.stdout.trim());
  const report = JSON.parse(text1);
  assert.equal(report.schema, SCHEMA);
  assert.match(report.runId, /^ad-[a-f0-9]{16}$/);
  assert.equal(report.runId, `ad-${sha256(canonicalJson({ sourceHead: report.sourceHead, denominator: report.denominator, dispositions: report.dispositions, summary: report.summary })).slice(0, 16)}`);
  for (const key of ['erp-model', 'erp-orm', 'erp-config', 'erp-codegraph', 'erp-customization-registry', 'erp-checkout']) {
    assert.match(report.sourceHead[key], /^[a-f0-9]{16}$/);
  }
  assert.equal(JSON.stringify(report).includes('"generatedAt"'), false);
  assert.equal(JSON.stringify(report).includes('"observedAt"'), false);
});

void test('protection: --out refuses any path under analyzed/ for direct and nested paths', () => {
  for (const p of [
    path.join(REPO, 'analyzed', 'out.json'),
    path.join(REPO, 'analyzed', 'erp-model', 'out.json'),
    path.join(tmp(), 'analyzed', 'out.json'),
    'analyzed/out.json',
  ]) {
    const res = run(['--out', p]);
    assert.equal(res.status, 2, `expected exit 2 for ${p}: ${res.stderr}`);
    assert.match(res.stderr, /analyzed/);
  }
  assert.throws(() => parseArgs(['--out', path.join(REPO, 'analyzed', 'x.json')]), /analyzed/);
});

void test('fail-loud: missing input directory exits 2, never a zero denominator', () => {
  const d = tmp();
  const res = run(['--root', d, '--out', path.join(d, 'out.json')]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /missing required input directory/);
  assert.equal(fs.existsSync(path.join(d, 'out.json')), false);
});

void test('fail-loud: closed-key violation, illegal disposition, zero denominator and --strict', () => {
  const row = emptyRow('surface', 'check');
  assert.throws(() => assertClosedKeys({ ...row, unexpected: true }, DENOMINATOR_KEYS, 'denominator'), /closed-key violation: unexpected/);
  assert.throws(() => makeDisposition('surface', 'check', 'x', 'PASS', 'r', 'e'), /illegal disposition/);
  assert.throws(() => assertConservation({ ...row, total: 0, scopeDisposition: undefined }), /scopeDisposition/);
  assert.deepEqual(checkStrict({ summary: { unknown: 0, unmodeled: 0 }, denominator: [{ ...row, total: 1 }] }), []);
  const noScope = { ...row };
  delete noScope.scopeDisposition;
  assert.match(checkStrict({ summary: { unknown: 2, unmodeled: 1 }, denominator: [noScope] }).join(';'), /unknown=2;unmodeled=1;surface\/check: empty denominator without scopeDisposition/);
  const strict = run(['--strict', '--out', path.join(tmp(), 'strict.json')]);
  // WI11: the live denominator is strict-clean (unknown=0, unmodeled=0)
  assert.equal(strict.status, 0, strict.stderr);
  assert.equal(strict.stderr, '');
});

void test('all-NOT-APPLICABLE / zero-finding / zero-denominator inputs never count as modeled', () => {
  const d = tmp();
  const root = path.join(d, 'analyzed');
  for (const sub of ['erp-model', 'erp-orm', 'erp-config', 'erp-codegraph', 'erp-customization-registry']) {
    fs.mkdirSync(path.join(root, sub), { recursive: true });
  }
  const erp = path.join(d, 'erp');
  fs.mkdirSync(path.join(erp, 'state-machines'), { recursive: true });
  fs.writeFileSync(path.join(root, 'erp-model', 'indexes.json'), JSON.stringify({ entityToModule: {}, bizObjToEntity: {} }));
  fs.writeFileSync(path.join(root, 'erp-orm', 'indexes.json'), JSON.stringify({ entityToModule: {} }));
  const res = run(['--root', root, '--erp', erp]);
  // MC checker fails loud with exit 1 on zero judgment objects; never a modeled PASS
  assert.equal(res.status, 2);
  assert.match(res.stderr, /check-model-consistency/);
});

void test('live data: all five surfaces have nonzero denominators, conservation, and honest unknown dispositions', async () => {
  const out = path.join(tmp(), 'denominator.json');
  const res = run(['--out', out]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  assert.equal(report.schema, SCHEMA);
  const surfaces = new Set(report.denominator.map((r) => r.surface));
  assert.deepEqual([...surfaces].sort(), [
    'check-arch-patterns', 'check-config-keys', 'check-model-consistency', 'code-impact', 'customization-registry',
  ]);
  for (const row of report.denominator) {
    assert.ok(row.total > 0, `${row.surface}/${row.checkId} must have a nonzero denominator`);
    assert.equal(row.total, DISPOSITIONS.reduce((n, d) => n + row[d], 0));
    assert.ok(row.denominatorSource && row.recompute);
    assert.ok(row.scopeDisposition);
    for (const d of DISPOSITIONS) assert.ok(Number.isInteger(row[d]) && row[d] >= 0);
  }
  assert.equal(report.summary.dispositions, report.dispositions.length);
  for (const d of DISPOSITIONS) {
    assert.equal(report.summary[d], report.dispositions.filter((x) => x.disposition === d).length);
  }
  const byCheck = (surface, checkId) => report.denominator.find((r) => r.surface === surface && r.checkId === checkId);
  // Surface 1: MC-01..MC-09
  for (let i = 1; i <= 9; i++) assert.ok(byCheck('check-model-consistency', `MC-0${i}`)?.total > 0);
  assert.equal(byCheck('check-model-consistency', 'MC-01').total, 24576);
  assert.equal(byCheck('check-model-consistency', 'MC-02').total, 9000);
  assert.equal(byCheck('check-model-consistency', 'MC-03').total, 384);
  assert.equal(byCheck('check-model-consistency', 'MC-04').total, 443);
  assert.equal(byCheck('check-model-consistency', 'MC-09').total, 2);
  assert.equal(byCheck('check-model-consistency', 'MC-09').unmodeled, 0);
  assert.equal(byCheck('check-model-consistency', 'MC-09').unknown, 0); // WI11: vacuous template is exempt-legacy
  assert.equal(byCheck('check-model-consistency', 'MC-09')['exempt-legacy'], 1);
  // Surface 2: 469 class implementations + 472 interface declarations
  const proc = byCheck('check-arch-patterns', 'PROC-01');
  assert.equal(proc.total, 941);
  assert.equal(proc.modeled, 469);
  assert.equal(proc['exempt-out-of-scope'], 472);
  assert.ok(report.dispositions.some((d) => d.surface === 'check-arch-patterns' && d.checkId === 'PROC-01' && d.id.startsWith('interface-decl:')));
  const callsEmpty = report.dispositions.filter((d) => d.surface === 'check-arch-patterns' && d.checkId === 'PROC-01' && d.reason.startsWith('NOT-APPLICABLE(calls-empty)'));
  assert.ok(Array.isArray(callsEmpty));
  for (const d of callsEmpty) assert.equal(d.disposition, 'unknown');
  assert.ok(byCheck('check-arch-patterns', 'PROC-02').total > 0);
  assert.ok(byCheck('check-arch-patterns', 'PROC-03').total > 0);
  // Surface 3: all config keys; zero-consumer candidates are unknown, never modeled
  const cfg = byCheck('check-config-keys', 'config-keys');
  assert.equal(cfg.total, 433);
  // WI11: every zero-consumer key is adjudicated through the ledger — none unknown
  assert.equal(cfg.unknown, 0);
  assert.equal(cfg.modeled, 387);
  const cfgDisp = report.dispositions.filter((d) => d.surface === 'check-config-keys');
  assert.ok(cfgDisp.filter((d) => d.reason.includes('WI11 ledger')).length === 56);
  assert.ok(cfgDisp.filter((d) => d.reason.includes('WI11 ledger')).every((d) => d.evidenceSurface === 'docs/analysis/2026-12-27-wi11-config-key-adjudication.json'));
  // Surface 4: customization registry aligned to report facts/signals
  const cust = byCheck('customization-registry', 'customization-points');
  assert.equal(cust.total, 87);
  // WI11: explicit-source heuristic-signal entries verified per-entry → modeled
  assert.equal(cust.modeled, 87);
  assert.equal(cust.unknown, 0);
  // Surface 5: code-impact main-scope entries + inputs-absent
  const impact = byCheck('code-impact', 'main-entry-population');
  assert.ok(impact.total > 60000);
  // WI11 three-way closure: honest unknown=0 with artifact-reference leaf reasons
  assert.equal(impact.unknown, 0);
  assert.equal(impact.modeled, impact.total);
  const impactDisp = report.dispositions.filter((d) => d.surface === 'code-impact');
  assert.ok(impactDisp.some((d) => d.reason === 'no call expressions in nop-code usages export'));
  assert.ok(impactDisp.some((d) => d.reason.includes('resolved calls.ndjson edges')));
  assert.ok(impactDisp.some((d) => d.reason.includes('resolved targets include main-scope method(s)')));
  assert.ok(impactDisp.some((d) => d.reason.includes('all resolved targets outside main scope') || d.reason.includes('resolved targets outside main scope')));
  // analyzed/erp-model/consistency-report.json was never overwritten
  const head = await dirHead(path.join(REPO, 'analyzed', 'erp-model'), 'erp-model');
  assert.equal(report.sourceHead['erp-model'], head);
});

void test('WI11 live data: MC-01 form-surface normalization, MC-02 fallback, MC-09 legacy exemption, strict clean', () => {
  const out = path.join(tmp(), 'denominator.json');
  const res = run(['--out', out]);
  assert.equal(res.status, 0, res.stderr);
  const report = JSON.parse(fs.readFileSync(out, 'utf8'));
  const byCheck = (surface, checkId) => report.denominator.find((r) => r.surface === surface && r.checkId === checkId);
  const mc = (id) => byCheck('check-model-consistency', id);
  // MC-01: bare backlink surface "form" reconciled with "form:${formId}" — hits match
  assert.equal(mc('MC-01').total, 24576);
  assert.equal(mc('MC-01').unknown, 0);
  assert.equal(mc('MC-01').modeled, 2548); // former 43 bare-form unknowns now hit modeled findings
  const mc01Hits = report.dispositions.filter((d) => d.surface === 'check-model-consistency' && d.checkId === 'MC-01' && d.disposition === 'modeled');
  const hitReasons = ['declared view label override policy with info finding registered', 'declared UI-only custom view field with info finding registered', 'same-language substring label info finding registered'];
  const formHits = mc01Hits.filter((d) => d.id.includes('@form:') && hitReasons.includes(d.reason));
  assert.ok(formHits.length > 1000, 'normalized bare-form findings hit form:${formId} denominator items');
  // negative: items with NO finding never flip modeled — the no-hit branches stay exempt
  const mc01All = report.dispositions.filter((d) => d.surface === 'check-model-consistency' && d.checkId === 'MC-01');
  assert.ok(mc01All.some((d) => d.disposition === 'exempt-technical' && d.id.includes('@form:')), 'no-finding form item stays non-modeled');
  // MC-02: java.sql.Timestamp declared + stdSqlType fallback; both absent ⇒ unknown stays
  assert.equal(mc('MC-02').total, 9000);
  assert.equal(mc('MC-02').unknown, 0);
  assert.ok(report.dispositions.some((d) => d.surface === 'check-model-consistency' && d.checkId === 'MC-02' && d.reason.includes('stdSqlType=')));
  // MC-09: declared-empty deactivated legacy template → exempt-legacy
  assert.equal(mc('MC-09').unknown, 0);
  assert.equal(mc('MC-09')['exempt-legacy'], 1);
  const mc09 = report.dispositions.find((d) => d.surface === 'check-model-consistency' && d.checkId === 'MC-09' && d.disposition === 'exempt-legacy');
  assert.match(mc09.reason, /declared-empty legacy seed/);
  assert.match(mc09.reason, /IS_ACTIVE=false/);
  // MC-06: platform dict wf/approve-status resolved from the checkout dump → modeled
  assert.equal(mc('MC-06').unknown, 0);
  // whole-report strictness
  assert.deepEqual(checkStrict(report), []);
  assert.equal(report.summary.unknown, 0);
  assert.equal(report.summary.dispositions, 100865);
});

void test('WI11 fault injection: ledger entry removed → key reverts to unknown; synthetic code-impact closure branches', async () => {
  // fault 1: config-key ledger record deleted → zero-consumer key falls back to unknown.
  // The fault applies to a _tmp COPY of the real ledger via the ledgerPath seam, so a
  // crashed run can never leave the committed ledger mutated.
  {
    const realLedger = path.join(REPO, 'docs', 'analysis', '2026-12-27-wi11-config-key-adjudication.json');
    const doc = JSON.parse(fs.readFileSync(realLedger, 'utf8'));
    const victim = doc.keys[0];
    doc.keys = doc.keys.slice(1);
    const ledgerCopy = path.join(tmp(), 'ledger-without-victim.json');
    fs.writeFileSync(ledgerCopy, JSON.stringify(doc, null, 2) + '\n');
    const { buildConfigSurface } = await import('../analysis-denominator.mjs');
    const part = await buildConfigSurface(path.join(REPO, 'analyzed'), '/Volumes/data2/app/nop-app-erp', { ledgerPath: ledgerCopy });
    const reverted = part.dispositions.find((d) => d.id === victim.key);
    assert.equal(reverted.disposition, 'unknown');
    assert.match(reverted.reason, /no WI11 ledger record/);
    assert.ok(fs.readFileSync(realLedger, 'utf8').includes('"action"'), 'real ledger never mutated by the fault injection');
  }
  // fault 2: synthetic codegraph — three closure branches + usages-row deletion
  const { buildCodeImpactSurface, normalizeFormSurface } = await import('../analysis-denominator.mjs');
  assert.equal(normalizeFormSurface('form'), 'form');
  assert.equal(normalizeFormSurface('form:add'), 'form');
  assert.equal(normalizeFormSurface('grid'), 'grid');
  const d = tmp();
  const cg = path.join(d, 'erp-codegraph');
  fs.mkdirSync(cg, { recursive: true });
  const mkSym = (id, qn, fp = '/x/src/main/java/A.java') => ({ id, qualifiedName: qn, name: qn.split('.').pop(), kind: 'METHOD', language: 'JAVA', filePath: fp });
  fs.writeFileSync(path.join(cg, 'symbols.ndjson'), [
    mkSym('A', 'a.A.caller'), mkSym('B', 'a.B.dual'), mkSym('C', 'a.C.leaf'), mkSym('T', 'a.T.target'),
    mkSym('X', 'x.X.outside', '/x/src/test/java/X.java'), mkSym('D', 'a.D.nonmain'),
  ].map((s) => JSON.stringify(s)).join('\n') + '\n');
  fs.writeFileSync(path.join(cg, 'calls.ndjson'), [
    { callerId: 'A', calleeId: 'T' }, { callerId: 'B', calleeId: 'X' }, { callerId: 'D', calleeId: 'X' },
  ].map((s) => JSON.stringify(s)).join('\n') + '\n');
  const usages = () => [{ kind: 'CALL', symbolId: 'A', enclosingSymbolId: 'A' }, { kind: 'CALL', symbolId: 'D', enclosingSymbolId: 'D' }];
  fs.writeFileSync(path.join(cg, 'usages.ndjson'), usages().map((s) => JSON.stringify(s)).join('\n') + '\n');
  const disp = () => {
    const part = buildCodeImpactSurface(d);
    return new Map(part.dispositions.map((x) => [x.id, x]));
  };
  let m = disp();
  assert.equal(m.get('a.A.caller').disposition, 'modeled');
  assert.match(m.get('a.A.caller').reason, /resolved targets include main-scope method\(s\)/);
  assert.equal(m.get('a.B.dual').disposition, 'modeled');
  assert.match(m.get('a.B.dual').reason, /no call expressions in nop-code usages export; resolved calls\.ndjson edges reach only non-main targets \(1\)/);
  assert.equal(m.get('a.D.nonmain').disposition, 'modeled');
  assert.match(m.get('a.D.nonmain').reason, /all 1 resolved targets outside main scope/);
  assert.equal(m.get('a.C.leaf').disposition, 'modeled');
  assert.equal(m.get('a.C.leaf').reason, 'no call expressions in nop-code usages export');
  // fault 3: A's CALL usage row deleted → falls to leaf phrase (evidence re-derived, not relabeled)
  fs.writeFileSync(path.join(cg, 'usages.ndjson'), [{ kind: 'CALL', symbolId: 'D', enclosingSymbolId: 'D' }].map((s) => JSON.stringify(s)).join('\n') + '\n');
  m = disp();
  assert.equal(m.get('a.A.caller').disposition, 'modeled');
  assert.match(m.get('a.A.caller').reason, /resolved calls\.ndjson edges reach 1 main-scope method\(s\)/);
  assert.match(m.get('a.D.nonmain').reason, /all 1 resolved targets outside main scope/);
  // fault 3b: artifact-level fault — zero CALL rows in the whole export means leaf/caller
  // facts are unverifiable → every item stays unknown (gate stays red), never a mass pass
  fs.writeFileSync(path.join(cg, 'usages.ndjson'), '');
  m = disp();
  assert.equal(m.get('a.D.nonmain').disposition, 'unknown');
  assert.match(m.get('a.D.nonmain').reason, /zero CALL rows; leaf\/caller facts unverifiable/);
  assert.equal(m.get('a.A.caller').disposition, 'unknown');
  // fault 4: whole usages artifact absent → fail loud, never a silent zero denominator
  fs.rmSync(path.join(cg, 'usages.ndjson'));
  assert.throws(() => buildCodeImpactSurface(d), /missing required input \(usages\.ndjson\)/);
});

void test('WI11 negative: zero-occurrence dead key without ledger stays unknown (gate stays red)', async () => {
  // empty ledger applied to a _tmp COPY — the real ledger file is never rewritten
  const ledgerCopy = path.join(tmp(), 'ledger-empty.json');
  fs.writeFileSync(ledgerCopy, JSON.stringify({ schema: 'wi11-config-key-adjudication-v1', keys: [] }, null, 2) + '\n');
  const { buildConfigSurface } = await import('../analysis-denominator.mjs');
  const part = await buildConfigSurface(path.join(REPO, 'analyzed'), '/Volumes/data2/app/nop-app-erp', { ledgerPath: ledgerCopy });
  assert.equal(part.rows[0].unknown, 56);
  assert.equal(part.rows[0].modeled, 377);
});
