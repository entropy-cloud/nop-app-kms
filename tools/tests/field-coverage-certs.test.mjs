// tools/tests/field-coverage-certs.test.mjs — M7-WI22 contract for field-coverage-certs.mjs:
// honest consumption guards (input-missing / input-drift / input-schema / sweep-invalid /
// commit-mismatch / synthetic-input / out-guard, all named exit 2), B1 mechanical epistemic
// derivation, B2/B3 negation credit discipline (single-channel / unscannable-channel zero-hit
// downgrades; seven-channel-complete zero-hit gate-pass; absent-missing-channel rejected),
// literal evidence reconciliation, synthetic isolation, registry aggregation and byte-identical
// determinism. Real-corpus assertions live in the cert-run verify key, not here (the WI6
// snapshot is a parallel-session file that may be re-run).
import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import {
  PROVENANCE_TOP_KEYS,
  EXPECTED_ERP_COMMIT,
  deriveCertificateEpistemic,
  deriveChannelEpistemic,
  deriveUnscannableChannels,
  loadSnapshot,
  mintAll,
  mintCertificate,
  parseArgs,
  sha256File,
} from '../field-coverage-certs.mjs';
import { certifyInput, verifyBundle } from '../field-observability/cli.mjs';
import { CHANNEL_UNIVERSE } from '../field-observability/gates.mjs';
import { deriveWi6Evidence, sweepAxes, validateSynthetic } from '../field-observability/channels.mjs';

const CLI = fileURLToPath(new URL('../field-coverage-certs.mjs', import.meta.url));
const REPO = fileURLToPath(new URL('../../', import.meta.url));
const TMP_ROOT = path.join(REPO, '_tmp', 'wi22-fixtures');

const run = (args) => spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 64 * 1024 * 1024 });

const CHANNEL_PATTERNS = Object.freeze({
  'java-accessor': 'fixture codegraph accessor-call ^(?:get|set|is)[A-Z]',
  'property-copy': 'fixture OrmEntityCopier copy-site literal field token',
  'mybatis-mapper-xml': 'fixture mapper XML word-boundary field token',
  'xbiz-xpl': 'fixture xbiz <source> CDATA literal field token',
  'view-binding': 'fixture useFacts channel=view-binding field token',
  'config-key-consumer': 'fixture erp.* config key literal consumed in Java',
  'runtime-activation': 'fixture runtime capture page JSON field literal',
});

function channelScope(ch) {
  return `data-plane:fixture-${ch}; range:fixture ${ch} range for wi22 tests`;
}

function makeChannel(ch, hits) {
  const sweepEvidence = Array.from({ length: Math.max(hits, 1) }, (_, i) => ({
    path: hits > 0 ? `fixture/${ch}/site-${i}.java` : `fixture:no-hit:${ch}`,
    lines: String(hits > 0 ? 10 + i : 0),
    scope: channelScope(ch),
  }));
  return { channel: ch, pattern: CHANNEL_PATTERNS[ch], scope: channelScope(ch), hitCount: hits, sweepEvidence };
}

const NEGATION_PROPOSITION = (subject) => `field ${subject} never used outside generated CRUD base (seven-channel sweep)`;

function makeSweep({ subject, hits, state }) {
  const channels = CHANNEL_UNIVERSE.map((ch) => makeChannel(ch, hits(ch) ?? 0));
  const sweepInput = {
    schema: 'field-sweep-input-v1',
    subject,
    state,
    channels,
  };
  const evidence = deriveWi6Evidence(sweepInput, channels);
  const proposition = NEGATION_PROPOSITION(subject);
  return {
    proposition,
    axes: sweepAxes('unknown'),
    evidence,
    sweepInput,
    certificateLinkage: {
      interface: 'field-coverage-certificate-v1',
      note: 'fixture payload minted from channels.mjs deriveWi6Evidence (imported, not forked)',
    },
    corePassed: false,
    credited: false,
  };
}

function makeSnapshot({ sweeps, unprovable = [] }) {
  return {
    erpCommit: EXPECTED_ERP_COMMIT,
    erpHeadObserved: '0a922ee97',
    headDivergence: { disposition: 'unprovable(head-divergence)', erpHeadObserved: '0a922ee97', revisionRef: EXPECTED_ERP_COMMIT },
    unprovableLedger: unprovable.map((ch) => ({ channel: ch, reason: 'unprovable(input-face-empty)', note: 'wi22 fixture' })),
    sweeps,
  };
}

function writeFixture(name, doc) {
  fs.mkdirSync(TMP_ROOT, { recursive: true });
  const file = path.join(TMP_ROOT, name);
  fs.writeFileSync(file, JSON.stringify(doc, null, 2) + '\n', 'utf8');
  return file;
}

function tmpOut(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `wi22-${prefix}-`));
}

void test('parseArgs: requires --input/--out/--erp-commit, refuses analyzed/ and unknown args', () => {
  assert.throws(() => parseArgs([]), /missing required --input/);
  assert.throws(() => parseArgs(['--input', 'x']), /missing required --out/);
  assert.throws(() => parseArgs(['--input', 'x', '--out', 'y']), /missing required --erp-commit/);
  assert.throws(() => parseArgs(['--input', 'x', '--out', 'y', '--erp-commit', 'c', '--wat']), /unknown argument/);
  assert.throws(() => parseArgs(['--input', 'x', '--out', 'analyzed/erp-no', '--erp-commit', 'c']), /analyzed/);
  const parsed = parseArgs(['--input', 'i', '--out', 'o', '--erp-commit', 'c', '--input-sha256', 'ab']);
  assert.deepEqual(parsed, { input: 'i', out: 'o', erpCommit: 'c', inputSha256: 'ab' });
});

void test('B1 epistemic derivation: measured only when all seven channels measured and sweepEvidence non-empty', () => {
  const full = makeSweep({ subject: 'f.measured', hits: () => 1, state: 'present' });
  assert.equal(deriveCertificateEpistemic(full.sweepInput, []), 'measured');
  const zeroButMeasured = makeSweep({ subject: 'f.zero', hits: () => 0, state: 'absent' });
  assert.equal(deriveCertificateEpistemic(zeroButMeasured.sweepInput, []), 'measured');
  const unscannable = deriveUnscannableChannels(makeSnapshot({ sweeps: [], unprovable: ['mybatis-mapper-xml'] }));
  assert.deepEqual(unscannable, ['mybatis-mapper-xml']);
  assert.equal(deriveCertificateEpistemic(zeroButMeasured.sweepInput, unscannable), 'heuristic');
  const judged = {
    ...zeroButMeasured.sweepInput,
    channels: zeroButMeasured.sweepInput.channels.map((c) => ({ ...c, pattern: c.channel === 'xbiz-xpl' ? '-' : c.pattern })),
  };
  assert.equal(deriveCertificateEpistemic(judged, unscannable), 'judged');
  const synthetic = { ...full.sweepInput, synthetic: { synthetic: true, calibration: 'not-rated' } };
  assert.equal(deriveCertificateEpistemic(synthetic, []), 'heuristic');
  assert.equal(deriveChannelEpistemic(makeChannel('java-accessor', 0), [], { synthetic: true }), 'heuristic');
});

void test('B2/B3 credit rule: gate-passed negation with unscannable channel is credit-vetoed to unknown, reason named', () => {
  const snapshot = makeSnapshot({
    sweeps: [makeSweep({ subject: 'f.vetoed', hits: () => 0, state: 'absent' })],
    unprovable: ['mybatis-mapper-xml'],
  });
  const mint = mintCertificate({ sweep: snapshot.sweeps[0], runId: 'fc-0123456789abcdef', unscannableChannels: ['mybatis-mapper-xml'] });
  assert.equal(mint.certificate.negationGate.passed, true);
  // Credited fact is carried in the certificate contract (kernel-verified shape).
  assert.deepEqual(mint.certificate.negationGate.unprovableChannels, ['mybatis-mapper-xml']);
  assert.equal(mint.certificate.axes.coverage, 'unknown');
  assert.equal(mint.certificate.verdict, 'unknown');
  assert.equal(mint.epistemic, 'heuristic');
  assert.match(mint.creditVetoReason, /not measured \(unscannable channels: mybatis-mapper-xml\)/);
  const clean = verifyBundle({ schema: 'field-certificate-bundle-v1', runId: 'fc-0123456789abcdef', certificates: [mint.certificate] });
  assert.deepEqual(clean, []);
});

void test('B2/B3 credit rule: seven-channel-complete zero-hit with all channels measured stands as not-covered/refuted', () => {
  const snapshot = makeSnapshot({ sweeps: [makeSweep({ subject: 'f.gate-passed', hits: () => 0, state: 'absent' })] });
  const mint = mintCertificate({ sweep: snapshot.sweeps[0], runId: 'fc-0123456789abcdef', unscannableChannels: [] });
  assert.equal(mint.certificate.negationGate.passed, true);
  assert.equal(mint.certificate.axes.coverage, 'not-covered');
  assert.equal(mint.certificate.verdict, 'refuted');
  assert.equal(mint.creditVetoReason, 'none');
  // No unscannable channel ⇒ the key stays absent (keyless gate = legacy bytes).
  assert.equal(mint.certificate.negationGate.unprovableChannels, undefined);
});

void test('B2/B3 credit rule: single-channel zero-hit with other-channel hits fails the gate and downgrades', () => {
  const snapshot = makeSnapshot({
    sweeps: [makeSweep({ subject: 'f.partial', hits: (ch) => (ch === 'java-accessor' ? 0 : 2), state: 'present' })],
  });
  const mint = mintCertificate({ sweep: snapshot.sweeps[0], runId: 'fc-0123456789abcdef', unscannableChannels: [] });
  assert.equal(mint.certificate.negationGate.passed, false);
  assert.deepEqual(mint.certificate.negationGate.conditions.zeroHitsConsistent, false);
  assert.equal(mint.certificate.axes.coverage, 'unknown');
  assert.equal(mint.certificate.verdict, 'unknown');
  assert.match(mint.creditVetoReason, /five-condition gate failed: zeroHitsConsistent/);
});

void test('kernel semantics pinned: certifyInput flips a gate-passed negation to not-covered (why the credit rule exists)', () => {
  const snapshot = makeSnapshot({ sweeps: [makeSweep({ subject: 'f.kernel', hits: () => 0, state: 'absent' })] });
  const input = {
    schema: 'field-certificate-input-v1',
    certificates: [{ proposition: snapshot.sweeps[0].proposition, axes: snapshot.sweeps[0].axes, evidence: snapshot.sweeps[0].evidence, epistemic: 'measured' }],
  };
  const bundle = certifyInput(input);
  assert.equal(bundle.certificates[0].axes.coverage, 'not-covered');
  assert.equal(bundle.certificates[0].verdict, 'refuted');
});

void test('CLI positive mint (_tmp gate-passed zero-hit fixture): exit 0, not-covered/refuted, registry valid, provenance closed', () => {
  const snapshot = makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.gate-passed', hits: () => 0, state: 'absent' })] });
  const input = writeFixture('gate-passed-zero-hit.json', snapshot);
  const out = path.join(TMP_ROOT, 'out-gate-passed');
  fs.rmSync(out, { recursive: true, force: true });
  const res = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /minted=1 degraded=0 gatePassedUnknown=0 negationAbsentInstances=1 registryValid=true/);
  const bundle = JSON.parse(fs.readFileSync(path.join(out, 'certificate-bundle-v1.json'), 'utf8'));
  assert.equal(bundle.certificates[0].axes.coverage, 'not-covered');
  assert.equal(bundle.certificates[0].verdict, 'refuted');
  assert.equal(bundle.certificates[0].epistemic, 'measured');
  const provenance = JSON.parse(fs.readFileSync(path.join(out, 'provenance.json'), 'utf8'));
  assert.deepEqual(Object.keys(provenance).sort(), [...PROVENANCE_TOP_KEYS].sort());
  assert.equal(provenance.sourceHead, '0a922ee97');
  assert.equal(provenance.inputs.sha256, sha256File(input));
  const registry = JSON.parse(fs.readFileSync(path.join(out, 'channel-registry-v1.json'), 'utf8'));
  assert.equal(registry.valid, true);
  assert.deepEqual(registry.channels.map((c) => c.channel), [...CHANNEL_UNIVERSE].sort());
  const inputDoc = JSON.parse(fs.readFileSync(path.join(out, 'certificate-input-v1.json'), 'utf8'));
  assert.equal(inputDoc.schema, 'field-certificate-input-v1');
  assert.equal(inputDoc.certificates[0].expectedVerdict, undefined);
  assert.equal(inputDoc.certificates[0].unprovableChannels, undefined);
});

void test('credited input wiring: unscannable channel lands in input entries and negationGate; keyless zero-hit stays not-covered/refuted', () => {
  // Unscannable channel present ⇒ input entry carries unprovableChannels and the minted
  // certificate keeps conservative unknown/unknown with the key mirrored into negationGate.
  const snapshot = makeSnapshot({
    sweeps: [makeSweep({ subject: 'cli.credited', hits: () => 0, state: 'absent' })],
    unprovable: ['mybatis-mapper-xml', 'xbiz-xpl'],
  });
  const input = writeFixture('credited-unscannable.json', snapshot);
  const out = path.join(TMP_ROOT, 'out-credited');
  fs.rmSync(out, { recursive: true, force: true });
  const res = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /minted=1 degraded=0 gatePassedUnknown=1 negationAbsentInstances=0 registryValid=true/);
  const inputDoc = JSON.parse(fs.readFileSync(path.join(out, 'certificate-input-v1.json'), 'utf8'));
  assert.deepEqual(inputDoc.certificates[0].unprovableChannels, ['mybatis-mapper-xml', 'xbiz-xpl']);
  const bundle = JSON.parse(fs.readFileSync(path.join(out, 'certificate-bundle-v1.json'), 'utf8'));
  assert.deepEqual(bundle.certificates[0].negationGate.unprovableChannels, ['mybatis-mapper-xml', 'xbiz-xpl']);
  assert.equal(bundle.certificates[0].axes.coverage, 'unknown');
  assert.equal(bundle.certificates[0].verdict, 'unknown');
  assert.deepEqual(verifyBundle(bundle), []);
  // The honest input document re-certifies to the same credited shape via the kernel.
  const recertified = certifyInput(inputDoc);
  assert.deepEqual(verifyBundle(recertified), []);
  assert.equal(recertified.certificates[0].axes.coverage, 'unknown');
});

void test('CLI single-channel zero-hit degraded mint: gate failed, unknown/unknown', () => {
  const snapshot = makeSnapshot({
    sweeps: [makeSweep({ subject: 'cli.partial', hits: (ch) => (ch === 'java-accessor' ? 0 : 3), state: 'present' })],
  });
  const input = writeFixture('single-channel-zero-hit.json', snapshot);
  const out = tmpOut('partial');
  const res = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res.status, 0, res.stderr);
  assert.match(res.stdout, /degraded=1 gatePassedUnknown=0/);
  const bundle = JSON.parse(fs.readFileSync(path.join(out, 'certificate-bundle-v1.json'), 'utf8'));
  assert.equal(bundle.certificates[0].negationGate.passed, false);
  assert.equal(bundle.certificates[0].axes.coverage, 'unknown');
  assert.equal(bundle.certificates[0].verdict, 'unknown');
});

void test('CLI input guards: missing file, input-drift, commit-mismatch, input-schema each named exit 2', () => {
  const base = () => makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.guard', hits: () => 1, state: 'present' })] });
  const input = writeFixture('guard-ok.json', base());
  const out = tmpOut('guard');

  const missing = run(['--input', path.join(TMP_ROOT, 'does-not-exist.json'), '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(missing.status, 2);
  assert.match(missing.stderr, /input-missing/);

  const drift = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out, '--input-sha256', '0'.repeat(64)]);
  assert.equal(drift.status, 2);
  assert.match(drift.stderr, /input-drift/);

  const wrongCommit = run(['--input', input, '--erp-commit', 'deadbeef1', '--out', out]);
  assert.equal(wrongCommit.status, 2);
  assert.match(wrongCommit.stderr, /commit-mismatch/);

  const noSweeps = writeFixture('guard-no-sweeps.json', { ...base(), sweeps: undefined });
  const schema = run(['--input', noSweeps, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(schema.status, 2);
  assert.match(schema.stderr, /input-schema/);

  const wrongFileCommit = writeFixture('guard-bad-commit.json', { ...base(), erpCommit: 'aaaabbbb1' });
  const commit = run(['--input', wrongFileCommit, '--erp-commit', 'aaaabbbb1', '--out', out]);
  assert.equal(commit.status, 2);
  assert.match(commit.stderr, /commit-mismatch/);
});

void test('CLI sweep guards: absent-missing-channel rejected, linkage mismatch rejected, synthetic rejected', () => {
  const out = tmpOut('sweepguard');

  const missingChannel = makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.missing-ch', hits: () => 1, state: 'absent' })] });
  missingChannel.sweeps[0].sweepInput.channels = missingChannel.sweeps[0].sweepInput.channels.filter((c) => c.channel !== 'view-binding');
  const missingInput = writeFixture('sweep-missing-channel.json', missingChannel);
  const res1 = run(['--input', missingInput, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res1.status, 2);
  assert.match(res1.stderr, /sweep-invalid.*seven-channel universe/);

  const badLinkage = makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.linkage', hits: () => 1, state: 'present' })] });
  badLinkage.sweeps[0].certificateLinkage.interface = 'some-other-interface';
  const linkageInput = writeFixture('sweep-bad-linkage.json', badLinkage);
  const res2 = run(['--input', linkageInput, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res2.status, 2);
  assert.match(res2.stderr, /sweep-invalid.*field-coverage-certificate-v1/);

  const synthetic = makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.synthetic', hits: () => 1, state: 'present' })] });
  synthetic.sweeps[0].sweepInput.synthetic = { synthetic: true, calibration: 'not-rated' };
  const syntheticInput = writeFixture('sweep-synthetic.json', synthetic);
  const res3 = run(['--input', syntheticInput, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', out]);
  assert.equal(res3.status, 2);
  assert.match(res3.stderr, /synthetic-input/);
  assert.throws(() => validateSynthetic({ synthetic: false, calibration: 'not-rated' }), /mandatory synthetic:true/);
});

void test('CLI out-guard: --out under analyzed/ refuses exit 2', () => {
  const input = writeFixture('outguard.json', makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.outguard', hits: () => 1, state: 'present' })] }));
  const res = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', path.join(REPO, 'analyzed', 'wi22-should-fail')]);
  assert.equal(res.status, 2);
  assert.match(res.stderr, /analyzed/);
});

void test('CLI evidence reconciliation: a transcribed hitCount drift is refused exit 2', () => {
  const snapshot = makeSnapshot({ sweeps: [makeSweep({ subject: 'cli.tamper', hits: () => 2, state: 'present' })] });
  snapshot.sweeps[0].evidence.hitCount = 99; // simulate transcription drift in the payload evidence
  const input = writeFixture('reconciliation-tamper.json', snapshot);
  const res = run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', tmpOut('tamper')]);
  // the payload evidence itself is validated first (14 fields ok), the drift is caught at mint time
  assert.equal(res.status, 2);
  assert.match(res.stderr, /sweep-invalid|reconciliation/);
});

void test('determinism: byte-identical rerun over the _tmp gate-passed fixture', () => {
  const input = path.join(TMP_ROOT, 'gate-passed-zero-hit.json');
  const outA = tmpOut('det-a');
  const outB = tmpOut('det-b');
  assert.equal(run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', outA]).status, 0);
  assert.equal(run(['--input', input, '--erp-commit', EXPECTED_ERP_COMMIT, '--out', outB]).status, 0);
  for (const name of ['certificate-input-v1.json', 'certificate-bundle-v1.json', 'channel-registry-v1.json', 'provenance.json']) {
    assert.equal(
      fs.readFileSync(path.join(outA, name), 'utf8'),
      fs.readFileSync(path.join(outB, name), 'utf8'),
      `${name} must be byte-identical across reruns`,
    );
  }
});

void test('mintAll: registry aggregation sums real hitCounts, provenance carries the degraded set and veto reasons', () => {
  const snapshot = makeSnapshot({
    sweeps: [
      makeSweep({ subject: 'cli.agg-a', hits: (ch) => (ch === 'java-accessor' ? 3 : 0), state: 'present' }),
      makeSweep({ subject: 'cli.agg-b', hits: (ch) => (ch === 'java-accessor' ? 4 : ch === 'xbiz-xpl' ? 1 : 0), state: 'present' }),
    ],
    unprovable: ['mybatis-mapper-xml'],
  });
  const guarded = loadSnapshot({ input: writeFixture('agg.json', snapshot), erpCommit: EXPECTED_ERP_COMMIT, inputSha256: null });
  const minted = mintAll({
    snapshot: guarded.snapshot,
    sha256: guarded.sha256,
    unscannableChannels: guarded.unscannableChannels,
    inputArg: 'fixture.json',
    erpCommitArg: EXPECTED_ERP_COMMIT,
    pinnedSha256: null,
  });
  const byChannel = Object.fromEntries(minted.registry.channels.map((c) => [c.channel, c]));
  assert.equal(byChannel['java-accessor'].hitCount, 7);
  assert.equal(byChannel['xbiz-xpl'].hitCount, 1);
  assert.equal(byChannel['config-key-consumer'].hitCount, 0);
  assert.equal(byChannel['mybatis-mapper-xml'].epistemic, 'heuristic');
  assert.equal(byChannel['java-accessor'].epistemic, 'measured');
  assert.equal(minted.registry.valid, true);
  const ledger = minted.provenance.certificates;
  assert.equal(ledger.length, 2);
  const vetoed = ledger.find((c) => c.subject === 'cli.agg-b');
  assert.equal(vetoed.hitCount, 5);
  assert.equal(vetoed.degraded, true);
  assert.equal(vetoed.negationGatePassed, false);
  const provenance = minted.provenance;
  assert.equal(provenance.erpCommit, EXPECTED_ERP_COMMIT);
  assert.equal(provenance.inputs.path, 'fixture.json');
});
