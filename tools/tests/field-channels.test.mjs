import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';

import {
  AXES,
  GATE_CONDITIONS,
  canonicalDigest,
  canonicalJson,
} from '../field-observability/certificate.mjs';
import { CHANNEL_UNIVERSE } from '../field-observability/gates.mjs';
import {
  CALIBRATION_NOT_RATED,
  REGISTRY_CHANNEL_KEYS,
  REGISTRY_TOP_KEYS,
  SWEEP_EVIDENCE_KEYS,
  SWEEP_INPUT_SCHEMA,
  SWEEP_INPUT_TOP_KEYS,
  SWEEP_REPORT_TOP_KEYS,
  SWEEP_STATES,
  buildRegistry,
  validateSweepInput,
} from '../field-observability/channels.mjs';
import { buildSweepReport, verifySweepReport } from '../field-observability/sweep.mjs';
import { evaluateSynthetic, verifySyntheticIsolation } from '../field-observability/synthetic.mjs';
import {
  REPLAY_FIXTURE_KEYS,
  REPLAY_SCHEMA,
  REPLAY_TOP_KEYS,
  replayFixtures,
} from '../field-observability/replay-fixtures.mjs';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO = path.resolve(HERE, '..', '..');
const FIXTURES = path.join(HERE, 'fixtures', 'field-observability');
const REPLAY_DIR = path.join(FIXTURES, 'replay');
const CLI = path.join(REPO, 'tools', 'field-observability', 'cli.mjs');
const REPLAY_CLI = path.join(REPO, 'tools', 'field-observability', 'replay-fixtures.mjs');

const SWEEP_VALID = path.join(FIXTURES, 'sweep-valid.json');
const SWEEP_REJECT = path.join(FIXTURES, 'sweep-reject.json');
const SYNTHETIC_VALID = path.join(FIXTURES, 'synthetic-valid.json');
const SYNTHETIC_REJECT = path.join(FIXTURES, 'synthetic-reject.json');

const sweepValid = JSON.parse(fs.readFileSync(SWEEP_VALID, 'utf8'));
const sweepReject = JSON.parse(fs.readFileSync(SWEEP_REJECT, 'utf8'));
const syntheticValid = JSON.parse(fs.readFileSync(SYNTHETIC_VALID, 'utf8'));
const syntheticReject = JSON.parse(fs.readFileSync(SYNTHETIC_REJECT, 'utf8'));

function clone(value) {
  return JSON.parse(JSON.stringify(value));
}

function runNode(script, args) {
  return spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', maxBuffer: 16 * 1024 * 1024,
  });
}

function runCli(args) {
  return runNode(CLI, args);
}

function tmpFile(name, value) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wi7-test-'));
  const file = path.join(dir, name);
  fs.writeFileSync(file, typeof value === 'string' ? value : `${JSON.stringify(value, null, 2)}\n`, 'utf8');
  return file;
}

function assertDowngraded(report) {
  assert.equal(report.negationGate.passed, false);
  assert.equal(report.axes.coverage, 'unknown');
  assert.equal(report.verdict, 'unknown');
  assert.ok(!['not-covered', 'absent', 'unused'].includes(report.axes.coverage));
  assert.ok(!['refuted', 'absent', 'unused'].includes(report.verdict));
}

test('closed universe registry: seven channels, closed keys, sorted, runId = input hash', () => {
  assert.equal(CHANNEL_UNIVERSE.length, 7);
  assert.deepEqual([...SWEEP_STATES], ['absent', 'NOT-APPLICABLE', 'present']);
  const registry = buildRegistry(sweepValid);
  assert.deepEqual(Object.keys(registry), [...REGISTRY_TOP_KEYS]);
  assert.equal(registry.schema, 'channel-registry-v1');
  assert.equal(registry.runId, `fcr-${canonicalDigest(sweepValid).slice(0, 16)}`);
  assert.equal(registry.valid, true);
  assert.deepEqual(registry.channels.map((c) => c.channel), [...CHANNEL_UNIVERSE].sort());
  for (const entry of registry.channels) {
    assert.deepEqual(Object.keys(entry), [...REGISTRY_CHANNEL_KEYS]);
    assert.ok(['proved', 'measured', 'heuristic', 'judged'].includes(entry.epistemic));
    for (const e of entry.sweepEvidence) {
      assert.deepEqual(Object.keys(e), [...SWEEP_EVIDENCE_KEYS]);
    }
  }
  // Missing channel -> invalid registry.
  const missing = clone(sweepValid);
  missing.channels.pop();
  const invalidRegistry = buildRegistry(missing);
  assert.equal(invalidRegistry.valid, false);
  assert.equal(invalidRegistry.channels.length, 6);
  // Duplicate channel -> invalid registry.
  const duplicate = clone(sweepValid);
  duplicate.channels.push(clone(duplicate.channels[0]));
  assert.equal(buildRegistry(duplicate).valid, false);
  // Unknown channel -> invalid registry.
  const unknown = clone(sweepValid);
  unknown.channels[0].channel = 'not-a-channel';
  assert.equal(buildRegistry(unknown).valid, false);
});

test('sweep input validation: closed keys, closed state, required fields fail loud exit 2', () => {
  assert.deepEqual(Object.keys(sweepValid), [...SWEEP_INPUT_TOP_KEYS].filter((k) => k !== 'synthetic'));
  assert.equal(sweepValid.schema, SWEEP_INPUT_SCHEMA);
  assert.doesNotThrow(() => validateSweepInput(sweepValid));
  const badTop = clone(sweepValid);
  badTop.extra = 'illegal';
  assert.throws(() => validateSweepInput(badTop), /closed-key violation/);
  const badState = clone(sweepValid);
  badState.state = 'unknown';
  assert.throws(() => validateSweepInput(badState), /illegal value/);
  const badChannelKey = clone(sweepValid);
  badChannelKey.channels[0].epistemic = 'proved';
  assert.throws(() => validateSweepInput(badChannelKey), /closed-key violation/);
  const badEvidenceKey = clone(sweepValid);
  badEvidenceKey.channels[0].sweepEvidence[0].source = 'x';
  assert.throws(() => validateSweepInput(badEvidenceKey), /closed-key violation/);
  for (const key of ['subject', 'state', 'channels', 'pattern', 'scope', 'hitCount', 'sweepEvidence']) {
    const broken = clone(sweepValid);
    if (['subject', 'state', 'channels'].includes(key)) delete broken[key];
    else delete broken.channels[0][key];
    assert.throws(() => validateSweepInput(broken), /closed-key violation|expected/, `missing ${key}`);
  }
});

test('seven-channel positive and negative: each channel missing individually downgrades to unknown', () => {
  const positive = buildSweepReport(sweepValid);
  assert.deepEqual(Object.keys(positive), [...SWEEP_REPORT_TOP_KEYS]);
  assert.deepEqual(Object.keys(positive.axes), [...AXES]);
  assert.deepEqual(Object.keys(positive.negationGate.conditions), [...GATE_CONDITIONS]);
  assert.equal(positive.negationGate.passed, true);
  assert.equal(positive.axes.coverage, 'not-covered');
  assert.equal(positive.verdict, 'refuted');
  assert.equal(positive.calibration, CALIBRATION_NOT_RATED);
  assert.equal(positive.runId, `fcr-${canonicalDigest(sweepValid).slice(0, 16)}`);
  assert.deepEqual(verifySweepReport(positive, sweepValid), []);
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(JSON.stringify(positive)));

  for (let i = 0; i < CHANNEL_UNIVERSE.length; i++) {
    const input = clone(sweepValid);
    const removed = input.channels.splice(i, 1)[0];
    const report = buildSweepReport(input);
    assertDowngraded(report);
    assert.equal(report.registry.valid, false, `missing ${removed.channel} must invalidate registry`);
    assert.equal(report.negationGate.conditions.channelSetComplete, false);
    assert.deepEqual(verifySweepReport(report, input), []);
  }
  // Each channel's pattern, scope, hitCount, sweepEvidence removed individually.
  const mutations = {
    pattern: (c) => { c.pattern = 'unknown'; },
    scope: (c) => { c.scope = 'data-plane: only'; },
    hitCount: (c) => { c.hitCount = 1; },
    sweepEvidence: (c) => { c.sweepEvidence = []; },
  };
  for (const [field, mutate] of Object.entries(mutations)) {
    const input = clone(sweepValid);
    mutate(input.channels[0]);
    assertDowngraded(buildSweepReport(input), `missing ${field}`);
  }
});

test('NOT-APPLICABLE evidence insufficiency refuses self-claimed absence', () => {
  assert.equal(sweepReject.state, 'NOT-APPLICABLE');
  const report = buildSweepReport(sweepReject);
  assertDowngraded(report);
  assert.equal(report.declaredState, 'NOT-APPLICABLE');
  assert.equal(report.registry.valid, false);
  assert.equal(report.runId, `fcr-${canonicalDigest(sweepReject).slice(0, 16)}`);
  assert.deepEqual(verifySweepReport(report, sweepReject), []);
  // Self-claimed state: absent with a single missing sweepEvidence also downgrades.
  const absentInsufficient = clone(sweepValid);
  absentInsufficient.state = 'absent';
  absentInsufficient.channels[3].sweepEvidence = [];
  assertDowngraded(buildSweepReport(absentInsufficient));
  // state: present never emits refuted.
  const present = clone(sweepValid);
  present.state = 'present';
  present.channels.forEach((c) => { c.hitCount = 1; });
  const presentReport = buildSweepReport(present);
  assert.notEqual(presentReport.verdict, 'refuted');
  assert.equal(presentReport.axes.coverage, 'covered');
});

test('synthetic isolation: synthetic:true mandatory, calibration always not-rated', () => {
  const report = evaluateSynthetic(syntheticValid);
  assert.equal(report.calibration, CALIBRATION_NOT_RATED);
  assert.equal(report.registry.valid, true);
  assert.equal(report.registry.channels[0].epistemic, 'heuristic');
  assert.deepEqual(verifySyntheticIsolation(report, syntheticValid), []);
  assert.equal(syntheticReject.synthetic.synthetic, false);
  assert.throws(() => evaluateSynthetic(syntheticReject), /mandatory synthetic:true/);
  assert.throws(() => validateSweepInput(syntheticReject), /mandatory synthetic:true/);
  // Missing synthetic object on a synthetic-check input fails loud.
  const noSynthetic = clone(syntheticValid);
  delete noSynthetic.synthetic;
  assert.throws(() => evaluateSynthetic(noSynthetic), /expected object with synthetic:true/);
  // sweep on an input carrying synthetic:false also fails loud.
  assert.throws(() => buildSweepReport(syntheticReject), /mandatory synthetic:true/);
  // Calibration with measured/proved numbers or non-not-rated string is refused.
  const calibrated = clone(syntheticValid);
  calibrated.synthetic.calibration = 'measured';
  assert.throws(() => evaluateSynthetic(calibrated), /must be "not-rated"/);
  const numeric = clone(syntheticValid);
  numeric.synthetic.calibration = 0.94;
  assert.throws(() => evaluateSynthetic(numeric), /must be "not-rated"/);
  assert.notEqual(report.calibration, 'measured');
  assert.notEqual(report.calibration, 'proved');
});

test('deterministic replay: byte-identical assertion and tamper detection', () => {
  const results = replayFixtures(REPLAY_DIR);
  assert.equal(results.length, 3);
  for (const result of results) {
    assert.deepEqual(Object.keys(result), [...REPLAY_TOP_KEYS]);
    assert.equal(result.schema, REPLAY_SCHEMA);
    assert.equal(result.byteIdentical, true);
    assert.equal(result.verdict, 'proved');
    assert.equal(result.expectedDigest, result.actualDigest);
    assert.match(result.runId, /^fr-[0-9a-f]{16}$/);
    assert.match(result.expectedDigest, /^[0-9a-f]{64}$/);
    assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(JSON.stringify(result)));
  }
  const fixtureFile = path.join(REPLAY_DIR, 'sweep-valid.json');
  const fixture = JSON.parse(fs.readFileSync(fixtureFile, 'utf8'));
  assert.deepEqual(Object.keys(fixture), [...REPLAY_FIXTURE_KEYS]);
  assert.match(fixture.expectedDigest, /^[0-9a-f]{64}$/);
  assert.match(fixture.expectedBytes, /^[0-9a-f]{64}$/);
  const single = replayFixtures(fixtureFile);
  assert.equal(single.byteIdentical, true);
  assert.equal(single.verdict, 'proved');
  assert.equal(single.runId, `fr-${canonicalDigest(fixture).slice(0, 16)}`);

  // Tamper the expected digest and expected bytes (read-only fixture copy).
  const tamperedDigest = clone(fixture);
  tamperedDigest.input = SWEEP_VALID;
  tamperedDigest.expectedDigest = '0'.repeat(64);
  const tamperedDigestFile = tmpFile('tampered-digest.json', tamperedDigest);
  const digestResult = replayFixtures(tamperedDigestFile);
  assert.equal(digestResult.byteIdentical, false);
  assert.equal(digestResult.verdict, 'violated');
  assert.notEqual(digestResult.actualDigest, digestResult.expectedDigest);

  const tamperedBytes = clone(fixture);
  tamperedBytes.input = SWEEP_VALID;
  tamperedBytes.expectedBytes = 'f'.repeat(64);
  const bytesResult = replayFixtures(tmpFile('tampered-bytes.json', tamperedBytes));
  assert.equal(bytesResult.byteIdentical, false);
  assert.equal(bytesResult.verdict, 'violated');
  assert.equal(bytesResult.actualDigest, fixture.expectedDigest);

  // Tamper the underlying sweep input so recomputed report bytes diverge.
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wi7-replay-'));
  const tamperedInput = clone(sweepValid);
  tamperedInput.subject = 'ErpSalOrder.tampered';
  fs.writeFileSync(path.join(dir, 'input.json'), `${JSON.stringify(tamperedInput, null, 2)}\n`, 'utf8');
  const movedFixture = clone(fixture);
  movedFixture.input = 'input.json';
  const movedFixtureFile = path.join(dir, 'fixture.json');
  fs.writeFileSync(movedFixtureFile, `${JSON.stringify(movedFixture, null, 2)}\n`, 'utf8');
  const inputResult = replayFixtures(movedFixtureFile);
  assert.equal(inputResult.byteIdentical, false);
  assert.equal(inputResult.verdict, 'violated');
  assert.equal(runNode(REPLAY_CLI, ['--fixtures', movedFixtureFile]).status, 1);
});

test('CLI exit semantics and analyzed/ write refusal across all six subcommands', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'wi7-cli-'));
  const out = (name) => path.join(dir, name);

  // Usage / IO / schema errors -> exit 2.
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['unknown-command']).status, 2);
  for (const cmd of ['certify', 'inspect', 'verify', 'sweep', 'synthetic-check']) {
    assert.equal(runCli([cmd]).status, 2, `${cmd} missing input must exit 2`);
  }
  assert.equal(runCli(['replay']).status, 2);
  assert.equal(runCli(['sweep', '--input', SWEEP_VALID, '--unknown']).status, 2);
  assert.equal(runCli(['sweep', '--input', path.join(dir, 'missing.json')]).status, 2);
  assert.equal(runCli(['synthetic-check', '--input', SYNTHETIC_REJECT]).status, 2);

  // analyzed/ write refusal -> exit 2 for every subcommand with --out.
  assert.equal(runCli(['sweep', '--input', SWEEP_VALID, '--out', 'analyzed/x.json']).status, 2);
  assert.equal(runCli(['sweep', '--input', SWEEP_VALID, '--out', path.join(REPO, 'analyzed', 'x.json')]).status, 2);
  assert.equal(runCli(['synthetic-check', '--input', SYNTHETIC_VALID, '--out', 'analyzed/x.json']).status, 2);
  assert.equal(runCli(['replay', '--fixtures', REPLAY_DIR, '--out', 'analyzed/x.json']).status, 2);
  assert.equal(runNode(REPLAY_CLI, ['--fixtures', REPLAY_DIR, '--out', 'analyzed/x.json']).status, 2);

  // Positive CLI runs + deterministic byte-identical rerun.
  const sweepOut = out('sweep.json');
  const sweepRun = runCli(['sweep', '--input', SWEEP_VALID, '--out', sweepOut]);
  assert.equal(sweepRun.status, 0);
  assert.match(sweepRun.stdout, /gate=pass coverage=not-covered verdict=refuted calibration=not-rated/);
  assert.equal(runCli(['sweep', '--input', SWEEP_VALID, '--out', out('sweep2.json')]).status, 0);
  assert.equal(fs.readFileSync(sweepOut, 'utf8'), fs.readFileSync(out('sweep2.json'), 'utf8'));
  const report = JSON.parse(fs.readFileSync(sweepOut, 'utf8'));
  assert.equal(report.runId, `fcr-${canonicalDigest(sweepValid).slice(0, 16)}`);
  assert.ok(!/\d{4}-\d{2}-\d{2}T/.test(fs.readFileSync(sweepOut, 'utf8')));

  // Gate fail without --strict -> downgraded report exit 0; with --strict -> exit 1.
  assert.equal(runCli(['sweep', '--input', SWEEP_REJECT, '--out', out('reject.json')]).status, 0);
  const downgraded = JSON.parse(fs.readFileSync(out('reject.json'), 'utf8'));
  assertDowngraded(downgraded);
  assert.equal(runCli(['sweep', '--input', SWEEP_REJECT, '--strict']).status, 1);
  assert.equal(runCli(['sweep', '--input', SWEEP_VALID, '--strict']).status, 0);

  // Synthetic isolation via CLI.
  const syntheticOut = out('synthetic.json');
  assert.equal(runCli(['synthetic-check', '--input', SYNTHETIC_VALID, '--out', syntheticOut]).status, 0);
  assert.equal(JSON.parse(fs.readFileSync(syntheticOut, 'utf8')).calibration, CALIBRATION_NOT_RATED);
  assert.equal(JSON.parse(runCli(['synthetic-check', '--input', SYNTHETIC_VALID]).stdout).calibration, CALIBRATION_NOT_RATED);

  // Replay via both shared dispatch and standalone CLI; no --input required.
  const replayOut = out('replay.json');
  const replayRun = runCli(['replay', '--fixtures', REPLAY_DIR, '--out', replayOut]);
  assert.equal(replayRun.status, 0);
  const replayResults = JSON.parse(fs.readFileSync(replayOut, 'utf8'));
  assert.equal(replayResults.length, 3);
  assert.ok(replayResults.every((r) => r.verdict === 'proved' && r.byteIdentical));
  assert.equal(runNode(REPLAY_CLI, ['--fixtures', REPLAY_DIR, '--out', out('replay2.json')]).status, 0);
  assert.equal(fs.readFileSync(replayOut, 'utf8'), fs.readFileSync(out('replay2.json'), 'utf8'));
  assert.equal(runNode(REPLAY_CLI, ['--fixtures', REPLAY_DIR]).status, 0);

  // Replay tamper -> exit 1 + verdict=violated.
  const brokenFixture = clone(JSON.parse(fs.readFileSync(path.join(REPLAY_DIR, 'sweep-valid.json'), 'utf8')));
  brokenFixture.input = SWEEP_VALID;
  brokenFixture.expectedDigest = '0'.repeat(64);
  const brokenFile = tmpFile('broken-replay.json', brokenFixture);
  const brokenRun = runNode(REPLAY_CLI, ['--fixtures', brokenFile, '--out', out('broken.json')]);
  assert.equal(brokenRun.status, 1);
  assert.equal(JSON.parse(fs.readFileSync(out('broken.json'), 'utf8')).verdict, 'violated');
  assert.equal(runCli(['replay', '--fixtures', brokenFile]).status, 1);

  // Input-key order invariance confirms canonical hash / no timestamp.
  const reorder = (v) => Array.isArray(v) ? v.map(reorder)
    : v && typeof v === 'object' ? Object.fromEntries(Object.keys(v).sort().map((k) => [k, reorder(v[k])])) : v;
  const reordered = reorder(clone(sweepValid));
  assert.equal(buildSweepReport(reordered).runId, report.runId);
  assert.equal(canonicalJson(reordered), canonicalJson(sweepValid));
});
