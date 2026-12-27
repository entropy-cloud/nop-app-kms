// gates.mjs — five-condition strict negation gate for field-coverage-certificate-v1.
//
// Authority: docs/design/field-observability-epistemics.md §4.
// All five conditions must hold before a negation proposition may emit
// coverage: not-covered and verdict: refuted; otherwise the proposition is
// downgraded to coverage: unknown and verdict: unknown (never absent/unused).

import {
  CHANNEL_UNIVERSE,
  EVIDENCE_FIELDS,
  GATE_CONDITIONS,
  NEGATION_GATE_KEYS,
  NEGATION_GATE_OPTIONAL_KEYS,
  assertClosedKeys,
  certificateDigest,
  compareUtf8,
  isNegationProposition,
  isNonEmptyString,
  validateUnprovableChannels,
  validateAxes,
  validateEvidence,
} from './certificate.mjs';

/** Closed channel universe; defined in certificate.mjs (contract layer), re-exported here. */
export { CHANNEL_UNIVERSE };

const PLACEHOLDER_PATTERNS = new Set(['none', 'n/a', 'na', 'unknown', 'unspecified', 'todo', '?', '-']);

/** Condition 1: channelSet equals the closed channel universe and is non-empty. */
export function channelSetComplete(channelSet) {
  if (!Array.isArray(channelSet) || channelSet.length === 0) return false;
  const set = new Set(channelSet);
  if (set.size !== channelSet.length || set.size !== CHANNEL_UNIVERSE.length) return false;
  return CHANNEL_UNIVERSE.every((c) => set.has(c));
}

/** Condition 2: pattern explicitly declared and reviewable (not a placeholder). */
export function patternDeclared(pattern) {
  return isNonEmptyString(pattern) && !PLACEHOLDER_PATTERNS.has(pattern.trim().toLowerCase());
}

/** Condition 3: scope explicitly delimits data plane and range. */
export function scopeDeclared(scope) {
  if (!isNonEmptyString(scope)) return false;
  const dataPlane = /(?:^|[;\s])data-plane:\s*\S+/.test(scope);
  const range = /(?:^|[;\s])range:\s*\S+/.test(scope);
  return dataPlane && range;
}

/** Condition 4: hitCount == 0 and item-by-item consistency with sweepEvidence. */
export function zeroHitsConsistent(evidence) {
  if (evidence.hitCount !== 0) return false;
  const sweeps = evidence.sweepEvidence;
  if (!Array.isArray(sweeps) || sweeps.length === 0) return false;
  const channels = new Set(evidence.channelSet);
  const seen = new Set();
  for (const e of sweeps) {
    if (!e || !channels.has(e.channel)) return false;
    if (seen.has(e.channel)) return false;
    if (e.hits !== evidence.hitCount) return false;
    if (!isNonEmptyString(e.source)) return false;
    seen.add(e.channel);
  }
  return seen.size === channels.size && channels.size === CHANNEL_UNIVERSE.length;
}

/** Condition 5: all 14 evidence fields present and digest matches canonical JSON. */
export function evidenceAndDigestValid({ proposition, axes, evidence, digest }) {
  try {
    validateEvidence(evidence);
    validateAxes(axes);
    if (!isNonEmptyString(proposition)) return false;
    if (typeof digest !== 'string' || !/^[0-9a-f]{64}$/.test(digest)) return false;
    return digest === certificateDigest({ proposition, axes, evidence });
  } catch {
    return false;
  }
}

/** Evaluate the five conditions on a certificate-shaped payload (without requiring pass). */
export function evaluateConditions({ proposition, axes, evidence, digest }) {
  return {
    channelSetComplete: channelSetComplete(evidence?.channelSet),
    patternDeclared: patternDeclared(evidence?.pattern),
    scopeDeclared: scopeDeclared(evidence?.scope),
    zeroHitsConsistent: zeroHitsConsistent(evidence ?? {}),
    evidenceAndDigestValid: evidenceAndDigestValid({ proposition, axes, evidence, digest }),
  };
}

export function makeNegationGate(conditions, unprovableChannels = []) {
  assertClosedKeys(conditions, GATE_CONDITIONS, 'negationGate.conditions');
  const passed = GATE_CONDITIONS.every((c) => conditions[c] === true);
  const credited = validateUnprovableChannels(unprovableChannels, 'negationGate.unprovableChannels', 2);
  const gate = { passed, conditions: Object.fromEntries(GATE_CONDITIONS.map((c) => [c, conditions[c]])) };
  // Write the credited key only when non-empty: keyless gates stay byte-stable legacy.
  if (credited.length) gate.unprovableChannels = credited;
  return gate;
}

export function negateGate(gate) {
  assertClosedKeys(gate, NEGATION_GATE_KEYS, 'negationGate', 2, NEGATION_GATE_OPTIONAL_KEYS);
  return gate.passed === true;
}

/** Conditions 1–4, which decide the mandatory downgrade independently of digest. */
export function coreGateConditions(evidence) {
  return {
    channelSetComplete: channelSetComplete(evidence?.channelSet),
    patternDeclared: patternDeclared(evidence?.pattern),
    scopeDeclared: scopeDeclared(evidence?.scope),
    zeroHitsConsistent: zeroHitsConsistent(evidence ?? {}),
  };
}

export function deriveVerdict({ proposition, axes, evidence, epistemic, expectedVerdict, unprovableChannels }) {
  validateAxes(axes);
  validateEvidence(evidence);
  const unprovable = validateUnprovableChannels(unprovableChannels, 'unprovableChannels', 2);
  const core = coreGateConditions(evidence);
  const corePassed = Object.values(core).every((ok) => ok === true);
  const negation = isNegationProposition(proposition, axes, expectedVerdict);

  let finalAxes = { ...axes };
  let verdict;
  if (negation) {
    // Credited discipline: gate passed AND unprovable channels present means the
    // zero-hit field stays conservative unknown (no-hit ≠ absent); gate passed with
    // an empty unprovable set keeps the legacy not-covered/refuted conclusion.
    if (corePassed && unprovable.length === 0) {
      finalAxes.coverage = 'not-covered';
      verdict = 'refuted';
    } else {
      // Mandatory downgrade: never not-covered / absent / unused / refuted.
      finalAxes.coverage = 'unknown';
      verdict = 'unknown';
    }
    if (expectedVerdict === 'unknown' && corePassed && unprovable.length === 0) {
      throw Object.assign(new Error('expectedVerdict "unknown" contradicts a passing negation gate'), { exit: 1 });
    }
    if (expectedVerdict === 'refuted' && (unprovable.length > 0 || !corePassed)) {
      throw Object.assign(
        new Error(unprovable.length > 0
          ? 'expectedVerdict "refuted" contradicts unprovable-channel credit veto'
          : 'expectedVerdict "refuted" contradicts a failing negation gate'),
        { exit: 1 });
    }
  } else {
    verdict = expectedVerdict ?? (finalAxes.coverage === 'covered' ? 'proved' : 'unknown');
    if (expectedVerdict === 'proved' && finalAxes.coverage !== 'covered') {
      throw Object.assign(new Error('expectedVerdict "proved" requires axes.coverage "covered"'), { exit: 1 });
    }
    if (expectedVerdict === 'unknown' && finalAxes.coverage === 'covered') {
      throw Object.assign(new Error('expectedVerdict "unknown" contradicts axes.coverage "covered"'), { exit: 1 });
    }
  }

  return { axes: finalAxes, corePassed, verdict, epistemic, unprovableChannels: unprovable };
}

/**
 * Verify a certificate's self-consistency: closed keys, 14-field evidence, six axes,
 * digest recomputation, five-condition gate and verdict consistency.
 * Returns a sorted list of problem strings (empty means valid).
 */
export function verifyCertificate(cert, runId) {
  const problems = [];
  try {
    assertClosedKeys(cert, [
      'schema', 'runId', 'proposition', 'axes', 'digest', 'evidence', 'negationGate', 'epistemic', 'verdict',
    ], 'certificate', 1);
  } catch (e) {
    return [e.message];
  }
  if (cert.schema !== 'field-coverage-certificate-v1') problems.push('illegal certificate schema');
  if (runId !== undefined && cert.runId !== runId) problems.push('certificate runId mismatch');
  if (!/^fc-[0-9a-f]{16}$/.test(String(cert.runId ?? ''))) problems.push('illegal runId format');
  try {
    validateAxes(cert.axes, 'certificate.axes', 1);
  } catch (e) {
    problems.push(e.message);
  }
  try {
    validateEvidence(cert.evidence, 'certificate.evidence', 1);
  } catch (e) {
    problems.push(e.message);
  }
  if (!EVIDENCE_FIELDS.every((f) => Object.prototype.hasOwnProperty.call(cert.evidence ?? {}, f))) {
    problems.push(`incomplete 14-field evidence (expected ${EVIDENCE_FIELDS.length} fields)`);
  }
  const recomputed = certificateDigest({
    proposition: cert.proposition, axes: cert.axes, evidence: cert.evidence,
  });
  if (cert.digest !== recomputed) problems.push('digest tamper detected');
  if (!['proved', 'measured', 'heuristic', 'judged'].includes(cert.epistemic)) problems.push('illegal epistemic');
  if (!['proved', 'refuted', 'unknown'].includes(cert.verdict)) problems.push('illegal verdict');

  let gate;
  let unprovable = [];
  let unprovableValid = true;
  try {
    const conditions = evaluateConditions({
      proposition: cert.proposition, axes: cert.axes, evidence: cert.evidence, digest: cert.digest,
    });
    gate = makeNegationGate(conditions);
    assertClosedKeys(cert.negationGate, NEGATION_GATE_KEYS, 'certificate.negationGate', 1, NEGATION_GATE_OPTIONAL_KEYS);
    assertClosedKeys(cert.negationGate.conditions, GATE_CONDITIONS, 'certificate.negationGate.conditions', 1);
    // Cert-side credited key carries the identical closed rules as the input side.
    try {
      unprovable = validateUnprovableChannels(cert.negationGate.unprovableChannels, 'certificate.negationGate.unprovableChannels', 1);
    } catch (e) {
      unprovableValid = false;
      throw e;
    }
    for (const c of GATE_CONDITIONS) {
      if (cert.negationGate.conditions[c] !== conditions[c]) problems.push(`negationGate.conditions.${c} mismatch`);
    }
    if (cert.negationGate.passed !== gate.passed) problems.push('negationGate.passed mismatch');
  } catch (e) {
    problems.push(e.message);
  }

  const negation = isNegationProposition(cert.proposition, cert.axes);
  if (negation && gate && unprovableValid) {
    if (gate.passed) {
      if (unprovable.length > 0) {
        // Credited: gate passed ∧ unprovable channel present ⇒ conservative unknown is
        // the legal and mandatory representation (never not-covered/absent/refuted).
        if (cert.axes.coverage !== 'unknown' || cert.verdict !== 'unknown') {
          problems.push('passing negation gate with unprovable channels must stay coverage=unknown and verdict=unknown');
        }
      } else if (cert.axes.coverage !== 'not-covered' || cert.verdict !== 'refuted') {
        problems.push('passing negation gate must yield coverage=not-covered and verdict=refuted');
      }
    } else if (cert.axes.coverage !== 'unknown' || cert.verdict !== 'unknown') {
      problems.push('failing negation gate must downgrade to coverage=unknown and verdict=unknown');
    }
  } else if (cert.verdict === 'refuted') {
    problems.push('refuted verdict requires a negation proposition with a passing gate');
  }
  return problems.sort(compareUtf8);
}
