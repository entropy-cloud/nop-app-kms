// sweep.mjs — seven-channel sweep negation gate and deterministic downgrade.
//
// Authority: docs/design/field-observability-epistemics.md §7.2.
// Gate pass (all WI6 five conditions): coverage=not-covered + verdict=refuted.
// Gate fail: negationGate.passed=false, coverage=unknown + verdict=unknown
// (never not-covered / absent / unused / refuted). No clock timestamps.

import { assertClosedKeys, certificateDigest } from './certificate.mjs';
import {
  evaluateConditions,
  makeNegationGate,
  patternDeclared,
  scopeDeclared,
  channelSetComplete,
  zeroHitsConsistent,
} from './gates.mjs';
import {
  CALIBRATION_NOT_RATED,
  SWEEP_REPORT_SCHEMA,
  SWEEP_REPORT_TOP_KEYS,
  buildRegistry,
  deriveWi6Evidence,
  sortChannels,
  sweepAxes,
  validateSweepInput,
} from './channels.mjs';

/**
 * Evaluate the five-condition negation gate on a validated field-sweep-input-v1.
 * Returns { registry, gate, conditions, axes, verdict, calibration, derivedEvidence }.
 */
export function evaluateSweep(input, { requireSynthetic = false } = {}) {
  validateSweepInput(input, { requireSynthetic });
  const channels = sortChannels(input.channels);
  const registry = buildRegistry(input, channels);
  const derivedEvidence = deriveWi6Evidence(input, channels);

  const perChannelShape = channels.length === 7
    && channelSetComplete(channels.map((c) => c.channel))
    && channels.every((c) => typeof c.hitCount === 'number'
      && Number.isSafeInteger(c.hitCount)
      && c.hitCount >= 0
      && Array.isArray(c.sweepEvidence)
      && c.sweepEvidence.length > 0);
  const perChannelPattern = channels.length === 7
    && channels.every((c) => patternDeclared(c.pattern));
  const perChannelScope = channels.length === 7
    && channels.every((c) => scopeDeclared(c.scope)
      && c.sweepEvidence.every((e) => typeof e.path === 'string' && e.path.trim().length > 0
        && typeof e.lines === 'string' && e.lines.trim().length > 0
        && typeof e.scope === 'string' && e.scope.trim().length > 0));
  const perChannelZeroHits = channels.length === 7
    && channels.every((c) => c.hitCount === 0);

  const digest = certificateDigest({
    proposition: input.subject, axes: sweepAxes('unknown'), evidence: derivedEvidence,
  });
  const evaluated = evaluateConditions({
    proposition: input.subject,
    axes: sweepAxes('unknown'),
    evidence: derivedEvidence,
    digest,
  });
  const conditions = {
    channelSetComplete: evaluated.channelSetComplete && perChannelShape,
    patternDeclared: evaluated.patternDeclared && perChannelPattern,
    scopeDeclared: evaluated.scopeDeclared && perChannelScope,
    zeroHitsConsistent: evaluated.zeroHitsConsistent && perChannelZeroHits,
    evidenceAndDigestValid: evaluated.evidenceAndDigestValid,
  };
  const gate = makeNegationGate(conditions);

  let coverage;
  let verdict;
  if (input.state === 'absent' || input.state === 'NOT-APPLICABLE') {
    if (gate.passed) {
      coverage = 'not-covered';
      verdict = 'refuted';
    } else {
      // Mandatory downgrade: refuse self-declared absent / NOT-APPLICABLE.
      coverage = 'unknown';
      verdict = 'unknown';
    }
  } else {
    // state: present — never a negation proposition; never refuted.
    const evidencePresent = conditions.channelSetComplete
      && conditions.patternDeclared
      && conditions.scopeDeclared
      && conditions.evidenceAndDigestValid
      && derivedEvidence.hitCount > 0;
    coverage = evidencePresent ? 'covered' : 'unknown';
    verdict = evidencePresent ? 'proved' : 'unknown';
  }

  return {
    registry,
    gate,
    conditions,
    axes: sweepAxes(coverage),
    verdict,
    calibration: CALIBRATION_NOT_RATED,
    derivedEvidence,
  };
}

/** Build the deterministic field-channel-report-v1 document. */
export function buildSweepReport(input, { requireSynthetic = false } = {}) {
  const result = evaluateSweep(input, { requireSynthetic });
  return {
    schema: SWEEP_REPORT_SCHEMA,
    runId: result.registry.runId,
    subject: input.subject,
    declaredState: input.state,
    registry: result.registry,
    negationGate: result.gate,
    axes: result.axes,
    verdict: result.verdict,
    calibration: result.calibration,
  };
}

/** Verify a sweep report's closed keys, runId, gate and downgrade consistency. */
export function verifySweepReport(report, input) {
  const problems = [];
  try {
    assertClosedKeys(report, SWEEP_REPORT_TOP_KEYS, SWEEP_REPORT_SCHEMA, 1);
  } catch (e) {
    return [e.message];
  }
  const expected = buildSweepReport(input);
  if (report.schema !== SWEEP_REPORT_SCHEMA) problems.push('illegal sweep report schema');
  if (report.runId !== expected.runId) problems.push('runId mismatch');
  if (report.subject !== expected.subject) problems.push('subject mismatch');
  if (report.declaredState !== expected.declaredState) problems.push('declaredState mismatch');
  if (JSON.stringify(report.registry) !== JSON.stringify(expected.registry)) problems.push('registry mismatch');
  if (JSON.stringify(report.negationGate) !== JSON.stringify(expected.negationGate)) problems.push('negationGate mismatch');
  if (JSON.stringify(report.axes) !== JSON.stringify(expected.axes)) problems.push('axes mismatch');
  if (report.verdict !== expected.verdict) problems.push('verdict mismatch');
  if (report.calibration !== CALIBRATION_NOT_RATED) problems.push('calibration must be not-rated');
  return problems.sort();
}
