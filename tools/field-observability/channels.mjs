// channels.mjs — closed seven-channel universe registry + field-sweep-input-v1 validation.
//
// Authority: docs/design/field-observability-epistemics.md §7.1–§7.2.
// Zero new dependencies; no clock timestamps; runId = input-hash prefix.

import {
  AXES,
  EPISTEMIC_CATEGORIES,
  assertClosedKeys,
  canonicalDigest,
  canonicalJson,
  certificateDigest,
  compareUtf8,
  isNonEmptyString,
  isNonNegativeInteger,
} from './certificate.mjs';
import {
  CHANNEL_UNIVERSE,
  makeNegationGate,
  patternDeclared,
  scopeDeclared,
  zeroHitsConsistent,
} from './gates.mjs';

export const REGISTRY_SCHEMA = 'channel-registry-v1';
export const REGISTRY_TOP_KEYS = Object.freeze(['schema', 'runId', 'channels', 'valid']);
export const REGISTRY_CHANNEL_KEYS = Object.freeze([
  'channel', 'pattern', 'scope', 'hitCount', 'sweepEvidence', 'epistemic',
]);
export const SWEEP_EVIDENCE_KEYS = Object.freeze(['path', 'lines', 'scope']);

export const SWEEP_INPUT_SCHEMA = 'field-sweep-input-v1';
export const SWEEP_INPUT_TOP_KEYS = Object.freeze(['schema', 'subject', 'state', 'channels', 'synthetic']);
export const SWEEP_CHANNEL_KEYS = Object.freeze([
  'channel', 'pattern', 'scope', 'hitCount', 'sweepEvidence',
]);
export const SWEEP_STATES = Object.freeze(['absent', 'NOT-APPLICABLE', 'present']);
export const SYNTHETIC_KEYS = Object.freeze(['synthetic', 'calibration']);
export const CALIBRATION_NOT_RATED = 'not-rated';

export const SWEEP_REPORT_SCHEMA = 'field-channel-report-v1';
export const SWEEP_REPORT_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'subject', 'declaredState', 'registry',
  'negationGate', 'axes', 'verdict', 'calibration',
]);

/** Validate one {path, lines, scope} sweep-evidence entry (closed keys). */
export function validateSweepEvidenceEntry(entry, label = 'sweepEvidence[]') {
  assertClosedKeys(entry, SWEEP_EVIDENCE_KEYS, label);
  for (const key of SWEEP_EVIDENCE_KEYS) {
    if (!isNonEmptyString(entry[key])) {
      throw Object.assign(new Error(`${label}.${key}: expected non-empty string`), { exit: 2 });
    }
  }
  return entry;
}

/** Validate a registry channel entry (closed keys, closed channel/epistemic values). */
export function validateRegistryChannel(entry, label = 'channels[]') {
  assertClosedKeys(entry, REGISTRY_CHANNEL_KEYS, label);
  if (!CHANNEL_UNIVERSE.includes(entry.channel)) {
    throw Object.assign(new Error(`${label}.channel: unknown channel ${JSON.stringify(entry.channel)}`), { exit: 2 });
  }
  if (!isNonEmptyString(entry.pattern)) {
    throw Object.assign(new Error(`${label}.pattern: expected non-empty string`), { exit: 2 });
  }
  if (!isNonEmptyString(entry.scope)) {
    throw Object.assign(new Error(`${label}.scope: expected non-empty string`), { exit: 2 });
  }
  if (!isNonNegativeInteger(entry.hitCount)) {
    throw Object.assign(new Error(`${label}.hitCount: expected non-negative safe integer`), { exit: 2 });
  }
  if (!Array.isArray(entry.sweepEvidence)) {
    throw Object.assign(new Error(`${label}.sweepEvidence: expected array`), { exit: 2 });
  }
  entry.sweepEvidence.forEach((e, i) => validateSweepEvidenceEntry(e, `${label}.sweepEvidence[${i}]`));
  if (!EPISTEMIC_CATEGORIES.includes(entry.epistemic)) {
    throw Object.assign(new Error(`${label}.epistemic: illegal category ${JSON.stringify(entry.epistemic)}`), { exit: 2 });
  }
  return entry;
}

/** Validate a sweep-input channel entry (closed keys, omitting epistemic). */
export function validateSweepChannel(entry, label = 'channels[]') {
  assertClosedKeys(entry, SWEEP_CHANNEL_KEYS, label);
  if (!CHANNEL_UNIVERSE.includes(entry.channel)) {
    throw Object.assign(new Error(`${label}.channel: unknown channel ${JSON.stringify(entry.channel)}`), { exit: 2 });
  }
  if (!isNonEmptyString(entry.pattern)) {
    throw Object.assign(new Error(`${label}.pattern: expected non-empty string`), { exit: 2 });
  }
  if (!isNonEmptyString(entry.scope)) {
    throw Object.assign(new Error(`${label}.scope: expected non-empty string`), { exit: 2 });
  }
  if (!isNonNegativeInteger(entry.hitCount)) {
    throw Object.assign(new Error(`${label}.hitCount: expected non-negative safe integer`), { exit: 2 });
  }
  if (!Array.isArray(entry.sweepEvidence)) {
    throw Object.assign(new Error(`${label}.sweepEvidence: expected array`), { exit: 2 });
  }
  entry.sweepEvidence.forEach((e, i) => validateSweepEvidenceEntry(e, `${label}.sweepEvidence[${i}]`));
  return entry;
}

/** Validate synthetic isolation object: synthetic:true is mandatory and calibration is never rated. */
export function validateSynthetic(synthetic, label = 'synthetic') {
  assertClosedKeys(synthetic, SYNTHETIC_KEYS, label);
  if (synthetic.synthetic !== true) {
    throw Object.assign(new Error(`${label}.synthetic: mandatory synthetic:true is missing`), { exit: 2 });
  }
  if (!Object.prototype.hasOwnProperty.call(synthetic, 'calibration')) {
    throw Object.assign(new Error(`${label}.calibration: required field missing`), { exit: 2 });
  }
  if (synthetic.calibration !== CALIBRATION_NOT_RATED) {
    throw Object.assign(
      new Error(`${label}.calibration: synthetic calibration must be "${CALIBRATION_NOT_RATED}" (no measured/proved calibration numbers)`),
      { exit: 2 },
    );
  }
  return synthetic;
}

/** Validate field-sweep-input-v1 (closed top keys, closed state, closed channel entries). */
export function validateSweepInput(input, { requireSynthetic = false } = {}) {
  assertClosedKeys(input, SWEEP_INPUT_TOP_KEYS, SWEEP_INPUT_SCHEMA, 2, ['synthetic']);
  if (input.schema !== SWEEP_INPUT_SCHEMA) {
    throw Object.assign(new Error(`expected schema ${SWEEP_INPUT_SCHEMA}, got ${input.schema}`), { exit: 2 });
  }
  if (!isNonEmptyString(input.subject)) {
    throw Object.assign(new Error('subject: expected non-empty string'), { exit: 2 });
  }
  if (!SWEEP_STATES.includes(input.state)) {
    throw Object.assign(new Error(`state: illegal value ${JSON.stringify(input.state)} (closed set: ${SWEEP_STATES.join('|')})`), { exit: 2 });
  }
  if (!Array.isArray(input.channels)) {
    throw Object.assign(new Error('channels: expected array'), { exit: 2 });
  }
  input.channels.forEach((c, i) => validateSweepChannel(c, `channels[${i}]`));
  if (requireSynthetic || Object.prototype.hasOwnProperty.call(input, 'synthetic')) {
    if (!input.synthetic || typeof input.synthetic !== 'object' || Array.isArray(input.synthetic)) {
      throw Object.assign(new Error('synthetic: expected object with synthetic:true'), { exit: 2 });
    }
    validateSynthetic(input.synthetic);
  }
  return input;
}

/** Build channel-registry-v1 from a field-sweep-input-v1 document (or a channels-only document). */
export function buildRegistry(input, channels = input?.channels) {
  if (!Array.isArray(channels)) {
    throw Object.assign(new Error('channels: expected array'), { exit: 2 });
  }
  const isSynthetic = input?.synthetic?.synthetic === true;
  const epistemic = isSynthetic ? 'heuristic' : 'measured';
  const entries = channels.map((c, i) => ({
    channel: c.channel,
    pattern: c.pattern,
    scope: c.scope,
    hitCount: c.hitCount,
    sweepEvidence: c.sweepEvidence,
    epistemic,
  }));
  entries.sort((a, b) => compareUtf8(a.channel, b.channel));
  const names = entries.map((e) => e.channel);
  const unique = new Set(names);
  const complete = entries.length === CHANNEL_UNIVERSE.length
    && unique.size === CHANNEL_UNIVERSE.length
    && CHANNEL_UNIVERSE.every((ch) => unique.has(ch));
  const valid = complete
    && entries.every((e) => patternDeclared(e.pattern)
      && scopeDeclared(e.scope)
      && e.sweepEvidence.length > 0);
  return {
    schema: REGISTRY_SCHEMA,
    runId: `fcr-${canonicalDigest(input).slice(0, 16)}`,
    channels: entries,
    valid,
  };
}

/** Deterministic order of registry/report channel entries. */
export function sortChannels(channels) {
  return [...channels].sort((a, b) => compareUtf8(a.channel, b.channel));
}

/** Canonical six-axis projection with explicit coverage value (no implicit derivation). */
export function sweepAxes(coverage) {
  return {
    observation: coverage === 'covered' ? 'observed' : 'not-observed',
    mappingResolution: coverage === 'unknown' ? 'unresolved' : 'resolved',
    coverage,
    runtimeActivation: 'indeterminate',
    proposedBy: 'tool',
    signoff: 'pending',
  };
}

/** Project a sweep input onto WI6 14-field evidence so the five-condition gate is reused verbatim. */
export function deriveWi6Evidence(input, channels) {
  const byChannel = new Map(channels.map((c) => [c.channel, c]));
  const ordered = CHANNEL_UNIVERSE.map((ch) => byChannel.get(ch)).filter(Boolean);
  const hitCount = ordered.reduce((sum, c) => sum + c.hitCount, 0);
  const sources = ordered.map((c) => c.sweepEvidence.map((e) => `${e.path}:${e.lines}@${e.scope}`).join('|'));
  const runtimeChannel = byChannel.get('runtime-activation');
  return {
    surface: `field-sweep:${input.subject}`,
    scope: ordered.map((c) => `[${c.channel}] ${c.scope}`).join('; '),
    pattern: canonicalJson(Object.fromEntries(ordered.map((c) => [c.channel, c.pattern]))),
    channelSet: ordered.map((c) => c.channel),
    hitCount,
    sweepEvidence: ordered.map((c, i) => ({
      channel: c.channel,
      hits: c.hitCount,
      source: sources[i],
    })),
    targetId: `field-sweep:${input.subject}`,
    targetField: input.subject,
    sourcePath: ordered.flatMap((c) => c.sweepEvidence.map((e) => e.path)).sort(compareUtf8)[0] ?? 'field-sweep:no-path',
    sourceLine: 0,
    mappingRule: 'channel-registry-v1:seven-channel-sweep',
    runtimeEvidence: runtimeChannel
      ? runtimeChannel.sweepEvidence.map((e) => `${e.path}:${e.lines}`).join('|')
      : 'no-runtime-evidence-recorded',
    proposer: input.synthetic?.synthetic === true ? 'tool:synthetic' : 'tool:field-sweep',
    signoffActor: 'pending:human',
  };
}
