// certificate.mjs — field-coverage-certificate-v1 kernel (closed keys, six orthogonal axes,
// 14-field evidence, canonical JSON + SHA-256, deterministic ordering).
//
// Authority: docs/design/field-observability-epistemics.md.
// Zero new dependencies; uses node:crypto SHA-256 only. No clock timestamps.

import { createHash } from 'node:crypto';
import path from 'node:path';

export const INPUT_SCHEMA = 'field-certificate-input-v1';
export const CERTIFICATE_SCHEMA = 'field-coverage-certificate-v1';
export const BUNDLE_SCHEMA = 'field-certificate-bundle-v1';

/** Closed channel universe; WI7 registers per-channel sweep specifications on this set.
 *  Defined here (contract layer) so input/certificate validation of unprovableChannels
 *  stays cycle-free; gates.mjs re-exports it unchanged. */
export const CHANNEL_UNIVERSE = Object.freeze([
  'java-accessor',
  'property-copy',
  'mybatis-mapper-xml',
  'xbiz-xpl',
  'view-binding',
  'config-key-consumer',
  'runtime-activation',
]);

export const INPUT_TOP_KEYS = Object.freeze(['schema', 'certificates']);
export const INPUT_ENTRY_KEYS = Object.freeze(['proposition', 'axes', 'evidence', 'epistemic', 'expectedVerdict', 'unprovableChannels']);
export const CERTIFICATE_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'proposition', 'axes', 'digest', 'evidence', 'negationGate', 'epistemic', 'verdict',
]);
export const BUNDLE_TOP_KEYS = Object.freeze(['schema', 'runId', 'certificates']);

export const AXIS_VALUES = Object.freeze({
  observation: Object.freeze(['observed', 'not-observed', 'indeterminate']),
  mappingResolution: Object.freeze(['resolved', 'unresolved', 'not-applicable']),
  coverage: Object.freeze(['covered', 'not-covered', 'unknown']),
  runtimeActivation: Object.freeze(['active', 'inactive', 'indeterminate']),
  proposedBy: Object.freeze(['ai', 'human', 'tool']),
  signoff: Object.freeze(['approved', 'rejected', 'pending']),
});
export const AXES = Object.freeze(Object.keys(AXIS_VALUES));

export const EPISTEMIC_CATEGORIES = Object.freeze(['proved', 'measured', 'heuristic', 'judged']);
export const VERDICTS = Object.freeze(['proved', 'refuted', 'unknown']);

export const EVIDENCE_FIELDS = Object.freeze([
  'surface', 'scope', 'pattern', 'channelSet', 'hitCount', 'sweepEvidence', 'targetId',
  'targetField', 'sourcePath', 'sourceLine', 'mappingRule', 'runtimeEvidence',
  'proposer', 'signoffActor',
]);
export const EVIDENCE_STRING_FIELDS = Object.freeze([
  'surface', 'scope', 'pattern', 'targetId', 'targetField', 'sourcePath',
  'mappingRule', 'runtimeEvidence', 'proposer', 'signoffActor',
]);
export const EVIDENCE_INTEGER_FIELDS = Object.freeze(['hitCount', 'sourceLine']);
export const EVIDENCE_ARRAY_FIELDS = Object.freeze(['channelSet', 'sweepEvidence']);
export const SWEEP_ENTRY_KEYS = Object.freeze(['channel', 'hits', 'source']);

export const GATE_CONDITIONS = Object.freeze([
  'channelSetComplete', 'patternDeclared', 'scopeDeclared', 'zeroHitsConsistent', 'evidenceAndDigestValid',
]);
export const NEGATION_GATE_KEYS = Object.freeze(['passed', 'conditions', 'unprovableChannels']);
export const NEGATION_GATE_OPTIONAL_KEYS = Object.freeze(['unprovableChannels']);
export const INPUT_ENTRY_OPTIONAL_KEYS = Object.freeze(['expectedVerdict', 'unprovableChannels']);

export class FieldCertificateError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'FieldCertificateError';
    this.exit = exit;
  }
}

export function failLoud(message, exit = 2) {
  throw new FieldCertificateError(message, exit);
}

/** canonicalJson: UTF-8 byte-ordered keys, no whitespace, shortest-roundtrip JSON numbers. */
export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') {
    const s = JSON.stringify(value);
    if (s === undefined) failLoud(`non-JSON value: ${String(value)}`);
    return s;
  }
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  return `{${Object.keys(value)
    .slice()
    .sort(compareUtf8)
    .map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`)
    .join(',')}}`;
}

export function compareUtf8(a, b) {
  return a < b ? -1 : a > b ? 1 : 0;
}

/** SHA-256 over UTF-8 bytes of canonicalJson(value). */
export function canonicalDigest(value) {
  return createHash('sha256').update(canonicalJson(value), 'utf8').digest('hex');
}

export function certificateDigest({ proposition, axes, evidence }) {
  return canonicalDigest({ proposition, axes, evidence });
}

export function assertClosedKeys(value, keys, label, exit = 2, optionalKeys = []) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failLoud(`${label}: expected object`, exit);
  }
  const allowed = new Set(keys);
  const optional = new Set(optionalKeys);
  const extra = Object.keys(value).filter((k) => !allowed.has(k));
  const missing = keys.filter((k) => !optional.has(k) && !Object.prototype.hasOwnProperty.call(value, k));
  if (extra.length) failLoud(`${label}: closed-key violation (extra): ${extra.join(', ')}`, exit);
  if (missing.length) failLoud(`${label}: closed-key violation (missing): ${missing.join(', ')}`, exit);
  return value;
}

export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

export function isNonNegativeInteger(value) {
  return typeof value === 'number' && Number.isSafeInteger(value) && value >= 0;
}

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  return abs.split(path.sep).filter(Boolean).includes('analyzed');
}

export function assertOutPath(out) {
  if (out && isUnderAnalyzed(out)) {
    failLoud(`--out refuses protected data plane analyzed/: ${out}`, 2);
  }
}

/**
 * Credited-discipline closed rules for the optional `unprovableChannels` key
 * (input entry and negationGate alike): absent = [], empty array legal (= absent),
 * otherwise a non-empty string array over CHANNEL_UNIVERSE with no duplicates.
 * Returns the normalized array; illegal values fail loud with a named problem.
 */
export function validateUnprovableChannels(value, label = 'unprovableChannels', exit = 2) {
  if (value === undefined || value === null) return [];
  if (!Array.isArray(value)) {
    failLoud(`${label}: expected array (absent or [] equals legacy behavior)`, exit);
  }
  for (const ch of value) {
    if (!isNonEmptyString(ch)) failLoud(`${label}: expected non-empty string channel entries`, exit);
    if (!CHANNEL_UNIVERSE.includes(ch)) {
      failLoud(`${label}: unknown channel ${JSON.stringify(ch)} (closed universe: ${CHANNEL_UNIVERSE.join('|')})`, exit);
    }
  }
  if (new Set(value).size !== value.length) {
    failLoud(`${label}: duplicate channel entry`, exit);
  }
  return [...value];
}

/**
 * Six-axis orthogonal validation: closed keys, closed values, no defaults,
 * no derivation annotation. Every axis is an independent explicit assignment.
 */
export function validateAxes(axes, label = 'axes', exit = 2) {
  assertClosedKeys(axes, AXES, label, exit);
  for (const axis of AXES) {
    const value = axes[axis];
    if (typeof value !== 'string' || !AXIS_VALUES[axis].includes(value)) {
      failLoud(`${label}.${axis}: illegal value ${JSON.stringify(value)} (closed set: ${AXIS_VALUES[axis].join('|')})`, exit);
    }
  }
  return axes;
}

/** Deterministic projection of the six axes; preserves independent values verbatim. */
export function axesProjection(axes) {
  validateAxes(axes);
  return Object.fromEntries(AXES.map((a) => [a, axes[a]]));
}

export function validateEvidence(evidence, label = 'evidence', exit = 2) {
  assertClosedKeys(evidence, EVIDENCE_FIELDS, label, exit);
  for (const field of EVIDENCE_FIELDS) {
    if (evidence[field] === null || evidence[field] === undefined) {
      failLoud(`${label}.${field}: required 14-field evidence missing or null`, exit);
    }
  }
  for (const field of EVIDENCE_STRING_FIELDS) {
    if (!isNonEmptyString(evidence[field])) {
      failLoud(`${label}.${field}: expected non-empty string`, exit);
    }
  }
  for (const field of EVIDENCE_INTEGER_FIELDS) {
    if (!isNonNegativeInteger(evidence[field])) {
      failLoud(`${label}.${field}: expected non-negative safe integer`, exit);
    }
  }
  if (!Array.isArray(evidence.channelSet)) {
    failLoud(`${label}.channelSet: expected array`, exit);
  }
  for (const ch of evidence.channelSet) {
    if (!isNonEmptyString(ch)) failLoud(`${label}.channelSet: empty channel entry`, exit);
  }
  if (new Set(evidence.channelSet).size !== evidence.channelSet.length) {
    failLoud(`${label}.channelSet: duplicate channel entry`, exit);
  }
  if (!Array.isArray(evidence.sweepEvidence)) {
    failLoud(`${label}.sweepEvidence: expected array`, exit);
  }
  for (let i = 0; i < evidence.sweepEvidence.length; i++) {
    const entry = evidence.sweepEvidence[i];
    assertClosedKeys(entry, SWEEP_ENTRY_KEYS, `${label}.sweepEvidence[${i}]`, exit);
    if (!isNonEmptyString(entry.channel)) failLoud(`${label}.sweepEvidence[${i}].channel: expected non-empty string`, exit);
    if (!isNonNegativeInteger(entry.hits)) failLoud(`${label}.sweepEvidence[${i}].hits: expected non-negative safe integer`, exit);
    if (!isNonEmptyString(entry.source)) failLoud(`${label}.sweepEvidence[${i}].source: expected non-empty string`, exit);
  }
  return evidence;
}

const NEGATION_TOKENS = [
  'not-covered', 'not covered', 'absent', 'unused',
  'no-hit', 'no hit', 'never used', 'never present',
];

/** A proposition is a negation proposition iff it asserts non-coverage or absence/non-use. */
export function isNegationProposition(proposition, axes, expectedVerdict) {
  if (axes.coverage === 'not-covered') return true;
  if (expectedVerdict === 'refuted') return true;
  const text = String(proposition).toLowerCase();
  return NEGATION_TOKENS.some((t) => text.includes(t));
}

export function validateInput(input) {
  assertClosedKeys(input, INPUT_TOP_KEYS, 'field-certificate-input-v1');
  if (input.schema !== INPUT_SCHEMA) failLoud(`expected schema ${INPUT_SCHEMA}, got ${input.schema}`);
  if (!Array.isArray(input.certificates)) failLoud('certificates: expected array');
  const seen = new Set();
  for (let i = 0; i < input.certificates.length; i++) {
    const entry = input.certificates[i];
    assertClosedKeys(entry, INPUT_ENTRY_KEYS, `certificates[${i}]`, 2, INPUT_ENTRY_OPTIONAL_KEYS);
    if (!isNonEmptyString(entry.proposition)) failLoud(`certificates[${i}].proposition: expected non-empty string`);
    if (seen.has(entry.proposition)) failLoud(`certificates[${i}].proposition: duplicate proposition ${JSON.stringify(entry.proposition)}`);
    seen.add(entry.proposition);
    validateAxes(entry.axes, `certificates[${i}].axes`);
    validateEvidence(entry.evidence, `certificates[${i}].evidence`);
    if (!EPISTEMIC_CATEGORIES.includes(entry.epistemic)) {
      failLoud(`certificates[${i}].epistemic: illegal category ${JSON.stringify(entry.epistemic)}`);
    }
    if (entry.expectedVerdict !== undefined && !VERDICTS.includes(entry.expectedVerdict)) {
      failLoud(`certificates[${i}].expectedVerdict: illegal verdict ${JSON.stringify(entry.expectedVerdict)}`);
    }
    validateUnprovableChannels(entry.unprovableChannels, `certificates[${i}].unprovableChannels`, 2);
    const negation = isNegationProposition(entry.proposition, entry.axes, entry.expectedVerdict);
    if (negation && entry.expectedVerdict === 'proved') {
      failLoud(`certificates[${i}].expectedVerdict: negation proposition cannot expect "proved"`);
    }
    if (!negation && entry.expectedVerdict === 'refuted') {
      failLoud(`certificates[${i}].expectedVerdict: non-negation proposition cannot expect "refuted"`);
    }
  }
  return input;
}

export function serializeJson(value) {
  return `${JSON.stringify(value, null, 2)}\n`;
}

export function serializeBundle(bundle) {
  assertClosedKeys(bundle, BUNDLE_TOP_KEYS, BUNDLE_SCHEMA, 1);
  if (bundle.schema !== BUNDLE_SCHEMA) failLoud(`expected schema ${BUNDLE_SCHEMA}`, 1);
  return serializeJson(bundle);
}

/** Canonical deterministic key ordering for certificate report objects. */
export function orderCertificate(cert) {
  const axes = Object.fromEntries(AXES.map((a) => [a, cert.axes[a]]));
  const evidence = Object.fromEntries(EVIDENCE_FIELDS.map((f) => [f, cert.evidence[f]]));
  const conditions = Object.fromEntries(GATE_CONDITIONS.map((c) => [c, cert.negationGate.conditions[c]]));
  const unprovableChannels = validateUnprovableChannels(
    cert.negationGate.unprovableChannels, 'negationGate.unprovableChannels', 1,
  );
  const gate = unprovableChannels.length
    ? { passed: cert.negationGate.passed, conditions, unprovableChannels }
    : { passed: cert.negationGate.passed, conditions };
  return {
    schema: cert.schema,
    runId: cert.runId,
    proposition: cert.proposition,
    axes,
    digest: cert.digest,
    evidence,
    negationGate: gate,
    epistemic: cert.epistemic,
    verdict: cert.verdict,
  };
}

export function sortCertificates(certs) {
  return [...certs].sort((a, b) =>
    compareUtf8(a.proposition, b.proposition) ||
    compareUtf8(canonicalJson(a.axes), canonicalJson(b.axes)) ||
    compareUtf8(a.digest, b.digest));
}
