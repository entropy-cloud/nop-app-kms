import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  AXES,
  AXIS_VALUES,
  CERTIFICATE_TOP_KEYS,
  EVIDENCE_FIELDS,
  GATE_CONDITIONS,
  INPUT_SCHEMA,
  canonicalDigest,
  canonicalJson,
  certificateDigest,
  validateAxes,
  validateEvidence,
  validateInput,
} from '../field-observability/certificate.mjs';
import {
  CHANNEL_UNIVERSE,
  coreGateConditions,
  deriveVerdict,
  evaluateConditions,
  makeNegationGate,
  verifyCertificate,
} from '../field-observability/gates.mjs';
import { COMMANDS, certifyInput, inspectText, verifyBundle } from '../field-observability/cli.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const CLI = path.join(REPO, 'tools', 'field-observability', 'cli.mjs');
const VALID_FIXTURE = path.join(HERE, 'fixtures', 'field-observability', 'valid.json');
const REJECT_FIXTURE = path.join(HERE, 'fixtures', 'field-observability', 'negation-reject.json');

const valid = JSON.parse(fs.readFileSync(VALID_FIXTURE, 'utf8'));
const reject = JSON.parse(fs.readFileSync(REJECT_FIXTURE, 'utf8'));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function runCli(args) {
  return spawnSync(process.execPath, [CLI, ...args], { encoding: 'utf8', maxBuffer: 16 * 1024 * 1024 });
}

function tmpFile(name, value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-test-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

function positiveNegationInput() {
  const entry = clone(valid.certificates[0]);
  return { schema: INPUT_SCHEMA, certificates: [entry] };
}

const FULL_EVIDENCE = () => clone(valid.certificates[0].evidence);
const BASE_AXES = () => clone(valid.certificates[0].axes);

test('six closed axes with closed values; single-axis change never mutates the other five', () => {
  assert.deepEqual(AXES, [
    'observation', 'mappingResolution', 'coverage',
    'runtimeActivation', 'proposedBy', 'signoff',
  ]);
  const base = BASE_AXES();
  validateAxes(base);
  for (const axis of AXES) {
    for (const value of AXIS_VALUES[axis]) {
      const variant = { ...base, [axis]: value };
      validateAxes(variant);
      const cert = certifyInput({
        schema: INPUT_SCHEMA,
        certificates: [{
          proposition: 'orthogonal probe for field-x',
          axes: variant,
          evidence: FULL_EVIDENCE(),
          epistemic: 'measured',
        }],
      }).certificates[0];
      for (const other of AXES) {
        if (other !== axis) assert.equal(cert.axes[other], base[other], `${axis}=${value} mutated ${other}`);
      }
      assert.equal(cert.axes[axis], value);
    }
  }
  // No defaults: missing axis, extra axis or illegal value fails loud.
  for (const axis of AXES) {
    const missing = { ...base };
    delete missing[axis];
    assert.throws(() => validateAxes(missing), /closed-key violation/);
  }
  assert.throws(() => validateAxes({ ...base, derivedStatus: 'absent' }), /closed-key violation/);
  assert.throws(() => validateAxes({ ...base, observation: 'absent' }), /illegal value/);
});

test('minimum 14-field evidence: all fields required, no null/empty/type relaxation', () => {
  assert.equal(EVIDENCE_FIELDS.length, 14);
  const base = FULL_EVIDENCE();
  validateEvidence(base);
  for (const field of EVIDENCE_FIELDS) {
    const missing = clone(base);
    delete missing[field];
    const expected = new RegExp(`closed-key violation \\(missing\\): ${field}`);
    assert.throws(() => validateEvidence(missing), expected, `missing ${field} must fail loud`);
    assert.throws(() => validateInput({
      schema: INPUT_SCHEMA,
      certificates: [{ proposition: 'evidence check', axes: BASE_AXES(), evidence: missing, epistemic: 'measured' }],
    }), expected);
    const nulled = clone(base);
    nulled[field] = null;
    assert.throws(() => validateEvidence(nulled), new RegExp(`${field}:`));
  }
  const emptyString = clone(base);
  emptyString.pattern = '';
  assert.throws(() => validateEvidence(emptyString), /pattern: expected non-empty string/);
  const negativeHit = clone(base);
  negativeHit.hitCount = -1;
  assert.throws(() => validateEvidence(negativeHit), /hitCount: expected non-negative/);
  // Explicit empty channelSet/sweepEvidence is syntactically legal but fails the negation gate.
  const emptyArrays = clone(base);
  emptyArrays.channelSet = [];
  emptyArrays.sweepEvidence = [];
  assert.doesNotThrow(() => validateEvidence(emptyArrays));
  assert.equal(evaluateConditions({
    proposition: 'p', axes: BASE_AXES(), evidence: emptyArrays,
    digest: certificateDigest({ proposition: 'p', axes: BASE_AXES(), evidence: emptyArrays }),
  }).channelSetComplete, false);
});

test('five-condition strict negation gate: positive and each condition missing individually', () => {
  const input = positiveNegationInput();
  const cert = certifyInput(input).certificates[0];
  assert.equal(cert.verdict, 'refuted');
  assert.equal(cert.axes.coverage, 'not-covered');
  assert.equal(cert.negationGate.passed, true);
  assert.deepEqual(Object.keys(cert.negationGate.conditions), [...GATE_CONDITIONS]);
  assert.equal(cert.digest, certificateDigest({ proposition: cert.proposition, axes: cert.axes, evidence: cert.evidence }));
  assert.deepEqual(verifyCertificate(cert, cert.runId), []);

  const mutations = {
    channelSetComplete: (e) => { e.channelSet = e.channelSet.slice(0, CHANNEL_UNIVERSE.length - 1); e.sweepEvidence = e.sweepEvidence.slice(0, -1); },
    patternDeclared: (e) => { e.pattern = 'unknown'; },
    scopeDeclared: (e) => { e.scope = 'data-plane: analyzed/erp-model'; },
    zeroHitsConsistent: (e) => { e.hitCount = 1; },
  };
  for (const [condition, mutate] of Object.entries(mutations)) {
    const broken = clone(input);
    delete broken.certificates[0].expectedVerdict;
    mutate(broken.certificates[0].evidence);
    const evaluated = evaluateConditions({
      proposition: broken.certificates[0].proposition,
      axes: broken.certificates[0].axes,
      evidence: broken.certificates[0].evidence,
      digest: certificateDigest({
        proposition: broken.certificates[0].proposition,
        axes: broken.certificates[0].axes,
        evidence: broken.certificates[0].evidence,
      }),
    });
    assert.equal(evaluated[condition], false, `condition ${condition} should fail`);
    // zeroHitsConsistent legitimately depends on channelSet coverage; exclude that pair.
    for (const other of GATE_CONDITIONS) {
      if (other === condition) continue;
      if (condition === 'channelSetComplete' && other === 'zeroHitsConsistent') continue;
      assert.equal(evaluated[other], true, `${condition} mutation leaked into ${other}`);
    }
    const downgraded = certifyInput(broken).certificates[0];
    assert.equal(downgraded.negationGate.passed, false, `${condition} must fail gate`);
    assert.equal(downgraded.negationGate.conditions[condition], false);
    assert.equal(downgraded.axes.coverage, 'unknown', `${condition} must downgrade coverage`);
    assert.equal(downgraded.verdict, 'unknown', `${condition} must downgrade verdict`);
  }
  // Digest condition fails on a tampered digest while core conditions 1-4 remain true.
  const core = coreGateConditions(FULL_EVIDENCE());
  assert.equal(Object.values(core).every(Boolean), true);
  const tampered = evaluateConditions({
    proposition: cert.proposition, axes: cert.axes, evidence: cert.evidence, digest: '0'.repeat(64),
  });
  assert.equal(tampered.evidenceAndDigestValid, false);
  assert.equal(makeNegationGate(tampered).passed, false);
  for (const c of GATE_CONDITIONS.filter((c) => c !== 'evidenceAndDigestValid')) {
    assert.equal(tampered[c], true);
  }
});

test('no-hit -> absent/unused transposition is refused; negation-reject fixture downgrades', () => {
  // A bare no-hit with insufficient sweep evidence must never become absent/unused/not-covered.
  const noHit = clone(reject);
  noHit.certificates[0].evidence.hitCount = 0;
  noHit.certificates[0].axes.observation = 'not-observed';
  noHit.certificates[0].proposition = 'field X is absent and unused';
  const cert = certifyInput(noHit).certificates[0];
  assert.equal(cert.axes.coverage, 'unknown');
  assert.equal(cert.verdict, 'unknown');
  assert.equal(cert.negationGate.passed, false);
  assert.equal(CERTIFICATE_TOP_KEYS.every((k) => Object.prototype.hasOwnProperty.call(cert, k)), true);
  assert.ok(!['not-covered', 'absent', 'unused'].includes(cert.axes.coverage));
  assert.ok(!['refuted', 'absent', 'unused'].includes(cert.verdict));
  // Explicitly asserting expectedVerdict: refuted on the no-hit→absent claim fails loud.
  const asserting = clone(noHit);
  asserting.certificates[0].expectedVerdict = 'refuted';
  assert.throws(() => certifyInput(asserting), /contradicts a failing negation gate/);

  const rejected = certifyInput(reject).certificates[0];
  assert.equal(rejected.axes.coverage, 'unknown');
  assert.equal(rejected.verdict, 'unknown');
  assert.equal(rejected.negationGate.passed, false);
  // inspect renders the downgrade honestly without absent/unused verdicts.
  const text = inspectText(certifyInput(reject));
  assert.match(text, /coverage=unknown/);
  assert.match(text, /verdict=unknown/);
  assert.match(text, /gate=fail/);
});

test('digest tamper detection and verify fail-loud exit 1 on insufficient evidence', () => {
  const bundle = certifyInput(valid);
  assert.deepEqual(verifyBundle(bundle), []);
  const tampered = clone(bundle);
  tampered.certificates[0].digest = 'f'.repeat(64);
  const problems = verifyBundle(tampered);
  assert.ok(problems.some((p) => p.includes('digest tamper detected')));
  const tamperFile = tmpFile('tampered.json', tampered);
  const tamperRun = runCli(['verify', '--input', tamperFile]);
  assert.equal(tamperRun.status, 1);
  assert.match(tamperRun.stderr, /digest tamper detected/);

  const insufficient = clone(bundle);
  delete insufficient.certificates[0].evidence.pattern;
  const insuffFile = tmpFile('insufficient.json', insufficient);
  const insuffRun = runCli(['verify', '--input', insuffFile]);
  assert.equal(insuffRun.status, 1);
  assert.match(insuffRun.stderr, /incomplete 14-field evidence/);
  assert.equal(verifyBundle(insufficient).length > 0, true);
});

test('deterministic serialization, runId = input hash, no timestamps, input-key order invariance', () => {
  const a = certifyInput(valid);
  const b = certifyInput(clone(valid));
  const textA = `${JSON.stringify(a, null, 2)}\n`;
  const textB = `${JSON.stringify(b, null, 2)}\n`;
  assert.equal(textA, textB);
  assert.equal(a.runId, `fc-${canonicalDigest(valid).slice(0, 16)}`);
  assert.equal(a.schema, 'field-certificate-bundle-v1');
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(textA), 'no timestamps in report');
  for (const cert of a.certificates) {
    assert.deepEqual(Object.keys(cert), [...CERTIFICATE_TOP_KEYS]);
    assert.deepEqual(Object.keys(cert.evidence), [...EVIDENCE_FIELDS]);
  }
  // Reordering keys of the input document does not change runId or certificate bytes.
  const reorder = (v) => Array.isArray(v) ? v.map(reorder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, reorder(v[k])])) : v;
  const reordered = reorder(clone(valid));
  const c = certifyInput(reordered);
  assert.equal(c.runId, a.runId);
  assert.equal(`${JSON.stringify(c, null, 2)}\n`, textA);
  // canonicalJson is whitespace-free UTF-8 key-sorted.
  assert.equal(canonicalJson({ b: 1, a: [2, 1] }), '{"a":[2,1],"b":1}');
});

test('analyzed/ write refusal and CLI exit semantics for certify|inspect|verify', () => {
  const outAnalyzed = runCli(['certify', '--input', VALID_FIXTURE, '--out', 'analyzed/wi6-should-not-exist.json']);
  assert.equal(outAnalyzed.status, 2);
  assert.match(outAnalyzed.stderr, /refuses protected data plane analyzed/);
  const outAnalyzedInspect = runCli(['inspect', '--input', VALID_FIXTURE, '--out', path.join(REPO, 'analyzed', 'x.json')]);
  assert.equal(outAnalyzedInspect.status, 2);

  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-cli-'));
  const certFile = path.join(dir, 'cert.json');
  const certify = runCli(['certify', '--input', VALID_FIXTURE, '--out', certFile]);
  assert.equal(certify.status, 0);
  assert.match(certify.stdout, /field-certificate-bundle-v1 fc-[0-9a-f]{16} certificates=3/);
  // Byte-identical rerun to a second file.
  const certFile2 = path.join(dir, 'cert2.json');
  assert.equal(runCli(['certify', '--input', VALID_FIXTURE, '--out', certFile2]).status, 0);
  assert.equal(fs.readFileSync(certFile, 'utf8'), fs.readFileSync(certFile2, 'utf8'));
  assert.equal(runCli(['verify', '--input', certFile]).status, 0);
  assert.equal(runCli(['inspect', '--input', certFile]).status, 0);
  assert.equal(runCli(['inspect', '--input', VALID_FIXTURE]).status, 0);

  // Strict mode: downgrade present -> exit 1.
  const rejectFile = path.join(dir, 'reject.json');
  assert.equal(runCli(['certify', '--input', REJECT_FIXTURE, '--out', rejectFile, '--strict']).status, 1);
  assert.equal(runCli(['certify', '--input', REJECT_FIXTURE, '--out', rejectFile]).status, 0);
  assert.equal(runCli(['inspect', '--input', rejectFile, '--strict']).status, 1);
  assert.equal(runCli(['verify', '--input', rejectFile]).status, 0);

  // Usage / IO errors -> exit 2.
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['unknown', '--input', VALID_FIXTURE]).status, 2);
  assert.equal(runCli(['certify', '--input', path.join(dir, 'missing.json')]).status, 2);
  assert.equal(runCli(['verify', '--input', VALID_FIXTURE]).status, 1); // input-v1 is not a bundle
});

test('CLI command set coexists with WI7 sweep|synthetic-check|replay while WI6 invariants hold', () => {
  assert.deepEqual([...COMMANDS], ['certify', 'inspect', 'verify', 'sweep', 'synthetic-check', 'replay']);
  const fixtures = path.join(HERE, 'fixtures', 'field-observability');
  const sweepValid = path.join(fixtures, 'sweep-valid.json');
  const syntheticValid = path.join(fixtures, 'synthetic-valid.json');
  const replayDir = path.join(fixtures, 'replay');
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'fo-cli-wi7-'));

  // WI6 invariants unchanged under expanded command set.
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['unknown', '--input', VALID_FIXTURE]).status, 2);
  assert.equal(runCli(['certify', '--input', path.join(dir, 'missing.json')]).status, 2);
  const tampered = clone(certifyInput(valid));
  tampered.certificates[0].digest = 'f'.repeat(64);
  assert.equal(runCli(['verify', '--input', tmpFile('tampered.json', tampered)]).status, 1);
  assert.equal(runCli(['sweep', '--input', VALID_FIXTURE, '--out', 'analyzed/wi7-should-not-exist.json']).status, 2);
  assert.equal(runCli(['replay', '--fixtures', replayDir, '--out', path.join(REPO, 'analyzed', 'x.json')]).status, 2);

  // New commands share dispatch, --out protection and exit semantics.
  assert.equal(runCli(['sweep']).status, 2);
  assert.equal(runCli(['synthetic-check']).status, 2);
  assert.equal(runCli(['replay']).status, 2);
  const sweepOut = path.join(dir, 'sweep.json');
  const sweepRun = runCli(['sweep', '--input', sweepValid, '--out', sweepOut]);
  assert.equal(sweepRun.status, 0);
  assert.match(sweepRun.stdout, /gate=pass coverage=not-covered verdict=refuted calibration=not-rated/);
  assert.equal(runCli(['verify', '--input', sweepOut]).status, 1); // sweep-v1 is not a WI6 bundle
  const syntheticOut = path.join(dir, 'synthetic.json');
  assert.equal(runCli(['synthetic-check', '--input', syntheticValid, '--out', syntheticOut]).status, 0);
  assert.equal(runCli(['sweep', '--input', path.join(fixtures, 'sweep-reject.json'), '--strict']).status, 1);
  const replayOut = path.join(dir, 'replay.json');
  assert.equal(runCli(['replay', '--fixtures', replayDir, '--out', replayOut]).status, 0);
});
