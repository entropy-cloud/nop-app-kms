#!/usr/bin/env node
// field-coverage-certs.mjs — M7-WI22: mint field-coverage-certificate-v1 bundles from the
// certificate-input-ready payloads of the real seven-channel sweep snapshot
// tools/data/dsl-semantic-view/e3-consumption.json (WI6 surface, consumed as a pinned FILE,
// never re-run; zero modification to any parallel-session file).
//
// Authority: docs/plans/analysis-capability-supremacy/2026-12-27-2255-m7-wi22-seven-channel-plan.md
//            docs/design/field-observability-epistemics.md §1–§7
// Imports tools/field-observability/{certificate,gates,channels,cli}.mjs — import only, never forked.
//
// Honest consumption contract (all named conditions fail loud with exit 2):
//   input-missing    input file does not exist
//   input-drift      measured input sha256 differs from the pinned --input-sha256
//   input-schema     required top-level snapshot keys missing or ill-typed
//   sweep-invalid    a sweep is not a valid field-sweep-input-v1 / linkage / payload
//   commit-mismatch  erpCommit (file or --erp-commit) is not the pinned c889aab2f
//   synthetic-input  a synthetic:true sweep cannot enter the real-corpus certificate set
//   out-guard        --out under the protected analyzed/ data plane (via assertOutPath)
//
// Epistemic derivation (plan rev-wi22 B1, mechanical, never hand-written):
//   per-channel: 'measured' iff the channel is not in the snapshot's unprovable
//     input-face-empty set and declares pattern + scope + non-empty sweepEvidence;
//     'heuristic' if pattern/scope declared but the input face is absent/empty;
//     'judged' otherwise. A synthetic sweep is never measured/proved.
//   per-certificate: 'measured' iff all seven channels measured and sweepEvidence
//     non-empty; else the lower honest category (heuristic/judged). expectedVerdict
//     is omitted; verdicts derive from gate results (below).
//
// Negation discipline (plan rev-wi22 B2/B3): a negation proposition may stand as
// coverage:not-covered / verdict:refuted only when the five-condition gate passes AND the
// certificate epistemic is 'measured' AND no sweep channel is unscannable
// (unprovable(input-face-empty)) — the certificate-kernel analogue of WI6's
// `credited = gate.passed && unscannableChannels.length === 0`. Otherwise the mandatory
// downgrade is coverage:unknown / verdict:unknown (never absent / not-covered / refuted),
// with the failing conditions recorded. On the real corpus the mybatis-mapper-xml channel
// input face is absent repo-wide, so the gate-passed zero-hit field stays conservative
// unknown — inherited as-is, never upgraded (B3).

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  CERTIFICATE_SCHEMA,
  INPUT_SCHEMA,
  FieldCertificateError,
  assertOutPath,
  canonicalDigest,
  certificateDigest,
  compareUtf8,
  failLoud,
  isNonEmptyString,
  orderCertificate,
  serializeJson,
  sortCertificates,
  validateAxes,
  validateEvidence,
} from './field-observability/certificate.mjs';
import {
  CHANNEL_UNIVERSE,
  coreGateConditions,
  evaluateConditions,
  makeNegationGate,
  patternDeclared,
  scopeDeclared,
} from './field-observability/gates.mjs';
import { isNegationProposition } from './field-observability/certificate.mjs';
import {
  REGISTRY_SCHEMA,
  SWEEP_INPUT_SCHEMA,
  buildRegistry,
  sortChannels,
  validateRegistryChannel,
  validateSweepInput,
} from './field-observability/channels.mjs';
import { certifyInput, verifyBundle } from './field-observability/cli.mjs';

export const EXPECTED_ERP_COMMIT = 'c889aab2f';
export const PROVENANCE_SCHEMA = 'field-certificate-provenance-v1';
export const PROVENANCE_TOP_KEYS = Object.freeze([
  'schema', 'sourceHead', 'erpCommit', 'headDivergence', 'inputs', 'certificates',
]);
export const INPUT_FACE_EMPTY_REASON = 'unprovable(input-face-empty)';

export function sha256File(file) {
  return createHash('sha256').update(fs.readFileSync(file)).digest('hex');
}

export function parseArgs(argv) {
  const opts = { input: null, out: null, erpCommit: null, inputSha256: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--input' || a === '--out' || a === '--erp-commit' || a === '--input-sha256') {
      const v = argv[++i];
      if (v === undefined) failLoud(`missing value for ${a}`, 2);
      opts[{ '--input': 'input', '--out': 'out', '--erp-commit': 'erpCommit', '--input-sha256': 'inputSha256' }[a]] = v;
    } else failLoud(`unknown argument: ${a} (expected --input|--out|--erp-commit|--input-sha256)`, 2);
  }
  if (!opts.input) failLoud('missing required --input <e3-consumption.json>', 2);
  if (!opts.out) failLoud('missing required --out <directory>', 2);
  if (!opts.erpCommit) failLoud('missing required --erp-commit <sha>', 2);
  assertOutPath(opts.out);
  return opts;
}

/** Unscannable channels, mechanically derived from the snapshot's unprovable ledger. */
export function deriveUnscannableChannels(snapshot) {
  if (!Array.isArray(snapshot.unprovableLedger)) {
    failLoud('input-schema: unprovableLedger: expected array', 2);
  }
  const set = new Set();
  for (const entry of snapshot.unprovableLedger) {
    if (entry && entry.reason === INPUT_FACE_EMPTY_REASON && isNonEmptyString(entry.channel)) {
      set.add(entry.channel);
    }
  }
  return [...set].sort(compareUtf8);
}

/** Per-channel honest epistemic category (B1 derivation rule). */
export function deriveChannelEpistemic(channel, unscannable, { synthetic = false } = {}) {
  if (synthetic) return 'heuristic';
  const declared = patternDeclared(channel.pattern) && scopeDeclared(channel.scope);
  if (unscannable.includes(channel.channel)) {
    return declared ? 'heuristic' : 'judged';
  }
  if (!declared) return 'judged';
  return Array.isArray(channel.sweepEvidence) && channel.sweepEvidence.length > 0
    ? 'measured' : 'heuristic';
}

/** Per-certificate honest epistemic category (B1 derivation rule, mechanical). */
export function deriveCertificateEpistemic(sweepInput, unscannable) {
  const synthetic = sweepInput?.synthetic?.synthetic === true;
  const channels = Array.isArray(sweepInput?.channels) ? sweepInput.channels : [];
  const perChannel = channels.map((c) => deriveChannelEpistemic(c, unscannable, { synthetic }));
  const evidenceNonEmpty = Array.isArray(sweepInput?.channels)
    && sweepInput.channels.every((c) => Array.isArray(c.sweepEvidence) && c.sweepEvidence.length > 0);
  if (synthetic) return 'heuristic';
  if (perChannel.length === CHANNEL_UNIVERSE.length
    && perChannel.every((e) => e === 'measured') && evidenceNonEmpty) return 'measured';
  if (perChannel.length === CHANNEL_UNIVERSE.length
    && perChannel.every((e) => e === 'measured' || e === 'heuristic') && evidenceNonEmpty) return 'heuristic';
  return 'judged';
}

/** Guard + load the pinned snapshot. Returns { snapshot, sha256, unscannableChannels }. */
export function loadSnapshot({ input, erpCommit, inputSha256 }) {
  if (!fs.existsSync(input) || !fs.statSync(input).isFile()) {
    failLoud(`input-missing: input file not found: ${input}`, 2);
  }
  const measured = sha256File(input);
  if (inputSha256 !== null && measured !== inputSha256) {
    failLoud(`input-drift: input sha256 ${measured} differs from pinned ${inputSha256}; re-pin is an explicit recorded decision, never a silent re-baseline`, 2);
  }
  let snapshot;
  try {
    snapshot = JSON.parse(fs.readFileSync(input, 'utf8'));
  } catch (e) {
    failLoud(`input-schema: invalid JSON in ${input}: ${e.message}`, 2);
  }
  if (!snapshot || typeof snapshot !== 'object' || Array.isArray(snapshot)) {
    failLoud('input-schema: expected JSON object', 2);
  }
  for (const key of ['erpCommit', 'erpHeadObserved', 'headDivergence', 'unprovableLedger', 'sweeps']) {
    if (!Object.prototype.hasOwnProperty.call(snapshot, key)) {
      failLoud(`input-schema: required top-level key missing: ${key}`, 2);
    }
  }
  if (snapshot.erpCommit !== EXPECTED_ERP_COMMIT) {
    failLoud(`commit-mismatch: snapshot erpCommit ${JSON.stringify(snapshot.erpCommit)} is not the pinned ${EXPECTED_ERP_COMMIT}`, 2);
  }
  if (erpCommit !== snapshot.erpCommit) {
    failLoud(`commit-mismatch: --erp-commit ${JSON.stringify(erpCommit)} does not match snapshot erpCommit ${JSON.stringify(snapshot.erpCommit)}`, 2);
  }
  if (!Array.isArray(snapshot.sweeps)) {
    failLoud('input-schema: sweeps: expected array', 2);
  }
  const unscannableChannels = deriveUnscannableChannels(snapshot);
  for (let i = 0; i < snapshot.sweeps.length; i++) {
    const sweep = snapshot.sweeps[i];
    if (!sweep || typeof sweep !== 'object' || Array.isArray(sweep)) {
      failLoud(`sweep-invalid: sweeps[${i}]: expected object`, 2);
    }
    for (const key of ['proposition', 'axes', 'evidence', 'sweepInput', 'certificateLinkage']) {
      if (!Object.prototype.hasOwnProperty.call(sweep, key)) {
        failLoud(`sweep-invalid: sweeps[${i}]: required key missing: ${key}`, 2);
      }
    }
    if (sweep.certificateLinkage?.interface !== 'field-coverage-certificate-v1') {
      failLoud(`sweep-invalid: sweeps[${i}].certificateLinkage.interface: expected field-coverage-certificate-v1, got ${JSON.stringify(sweep.certificateLinkage?.interface)}`, 2);
    }
    const sweepInput = sweep.sweepInput;
    try {
      validateSweepInput(sweepInput);
    } catch (e) {
      failLoud(`sweep-invalid: sweeps[${i}].sweepInput: ${e.message}`, 2);
    }
    if (sweepInput.schema !== SWEEP_INPUT_SCHEMA) {
      failLoud(`sweep-invalid: sweeps[${i}].sweepInput.schema: expected ${SWEEP_INPUT_SCHEMA}`, 2);
    }
    const names = sortChannels(sweepInput.channels).map((c) => c.channel);
    if (!(names.length === CHANNEL_UNIVERSE.length
      && new Set(names).size === CHANNEL_UNIVERSE.length
      && CHANNEL_UNIVERSE.every((c) => names.includes(c)))) {
      failLoud(`sweep-invalid: sweeps[${i}].sweepInput.channels: must cover the closed seven-channel universe exactly, got ${names.join(',')}`, 2);
    }
    const channelSum = sweepInput.channels.reduce((sum, c) => sum + c.hitCount, 0);
    if (sweep.evidence.hitCount !== channelSum) {
      failLoud(`sweep-invalid: sweeps[${i}].evidence.hitCount ${sweep.evidence.hitCount} does not equal the sum of channel hitCounts ${channelSum}`, 2);
    }
    if (sweepInput.synthetic?.synthetic === true) {
      failLoud(`synthetic-input: sweeps[${i}] (${sweepInput.subject}): synthetic sweeps cannot enter the real-corpus certificate set`, 2);
    }
    try {
      validateAxes(sweep.axes, `sweeps[${i}].axes`, 2);
      validateEvidence(sweep.evidence, `sweeps[${i}].evidence`, 2);
    } catch (e) {
      failLoud(`sweep-invalid: sweeps[${i}]: ${e.message}`, 2);
    }
  }
  return { snapshot, sha256: measured, unscannableChannels };
}

/** Mint one certificate payload from a sweep (B1 epistemic + B2/B3 negation credit rule). */
export function mintCertificate({ sweep, runId, unscannableChannels }) {
  const proposition = sweep.proposition;
  const axes = { ...sweep.axes };
  const evidence = JSON.parse(JSON.stringify(sweep.evidence));
  const epistemic = deriveCertificateEpistemic(sweep.sweepInput, unscannableChannels);
  const digest = certificateDigest({ proposition, axes, evidence });
  const conditions = evaluateConditions({ proposition, axes, evidence, digest });
  const gate = makeNegationGate(conditions);
  const negation = isNegationProposition(proposition, axes);
  const sweepChannels = sortChannels(sweep.sweepInput.channels).map((c) => c.channel);
  const unscannableInSweep = sweepChannels.filter((c) => unscannableChannels.includes(c));
  // Credited fact into the certificate contract: the sweep's unprovable channels are
  // mirrored into negationGate.unprovableChannels (key written only when non-empty).
  const creditPassed = gate.passed && epistemic === 'measured' && unscannableInSweep.length === 0;

  let coverage = axes.coverage;
  let verdict;
  let creditVetoReason = 'none';
  if (negation) {
    if (creditPassed) {
      coverage = 'not-covered';
      verdict = 'refuted';
    } else {
      // Mandatory downgrade: never not-covered / absent / refuted on a vetoed negation.
      coverage = 'unknown';
      verdict = 'unknown';
      creditVetoReason = !gate.passed
        ? `five-condition gate failed: ${Object.entries(gate.conditions).filter(([, ok]) => !ok).map(([k]) => k).sort(compareUtf8).join(',')}`
        : epistemic !== 'measured'
          ? `epistemic ${epistemic} is not measured (unscannable channels: ${unscannableInSweep.join(',') || 'none'}); no-hit is never absent`
          : `unscannable channels in sweep: ${unscannableInSweep.join(',')}`;
    }
  } else {
    verdict = axes.coverage === 'covered' ? 'proved' : 'unknown';
  }
  const finalAxes = { ...axes, coverage };
  const finalDigest = certificateDigest({ proposition, axes: finalAxes, evidence });
  const finalConditions = evaluateConditions({ proposition, axes: finalAxes, evidence, digest: finalDigest });
  const finalGate = makeNegationGate(finalConditions, unscannableInSweep);
  return {
    certificate: orderCertificate({
      schema: CERTIFICATE_SCHEMA,
      runId,
      proposition,
      axes: finalAxes,
      digest: finalDigest,
      evidence,
      negationGate: finalGate,
      epistemic,
      verdict,
    }),
    creditVetoReason,
    gate: finalGate,
    epistemic,
  };
}

/** Build the field-certificate-input-v1 aggregation document (before certification). */
export function buildCertificateInputDocument(sweeps, unscannableChannels = []) {
  return {
    schema: INPUT_SCHEMA,
    certificates: sweeps.map((sweep) => ({
      ...buildInputEntry(sweep, unscannableChannels, 'measured' /* provisional; the minted bundle carries the derived category */),
    })),
  };
}

/** One input entry: closed keys + the credited `unprovableChannels` fact (key only when non-empty). */
function buildInputEntry(sweep, unscannableChannels, epistemic) {
  const sweepChannels = sortChannels(sweep.sweepInput.channels).map((c) => c.channel);
  const unprovableChannels = sweepChannels.filter((c) => unscannableChannels.includes(c));
  const entry = {
    proposition: sweep.proposition,
    axes: { ...sweep.axes },
    evidence: JSON.parse(JSON.stringify(sweep.evidence)),
    epistemic,
  };
  if (unprovableChannels.length) entry.unprovableChannels = unprovableChannels;
  return entry;
}

/** Aggregate the channel-registry-v1 from the real sweeps (summed hitCounts, shared pattern/scope). */
export function buildRegistryFromSweeps(sweeps, unscannableChannels) {
  const perChannel = new Map();
  for (const sweep of sweeps) {
    for (const channel of sweep.sweepInput.channels) {
      if (!perChannel.has(channel.channel)) perChannel.set(channel.channel, []);
      perChannel.get(channel.channel).push(channel);
    }
  }
  const entries = CHANNEL_UNIVERSE.map((name) => {
    const occurrences = perChannel.get(name);
    if (!occurrences || occurrences.length !== sweeps.length) {
      failLoud(`sweep-invalid: channel ${name} is not present in every sweep; registry aggregation refused`, 2);
    }
    const patterns = new Set(occurrences.map((c) => c.pattern));
    const scopes = new Set(occurrences.map((c) => c.scope));
    if (patterns.size !== 1 || scopes.size !== 1) {
      failLoud(`sweep-invalid: channel ${name} has divergent pattern/scope across sweeps; registry aggregation refused`, 2);
    }
    const sweepEvidence = occurrences
      .flatMap((c) => c.sweepEvidence.map((e) => ({ ...e })))
      .sort((a, b) => compareUtf8(canonicalDigest(a), canonicalDigest(b)));
    const synthetic = occurrences.some((c) => c.synthetic?.synthetic === true);
    return {
      channel: name,
      pattern: occurrences[0].pattern,
      scope: occurrences[0].scope,
      hitCount: occurrences.reduce((sum, c) => sum + c.hitCount, 0),
      sweepEvidence,
      epistemic: deriveChannelEpistemic(occurrences[0], unscannableChannels, { synthetic }),
    };
  });
  entries.sort((a, b) => compareUtf8(a.channel, b.channel));
  entries.forEach((e, i) => {
    try {
      validateRegistryChannel(e, `channels[${i}]`);
    } catch (err) {
      failLoud(`sweep-invalid: registry channel rejected: ${err.message}`, 2);
    }
  });
  const registryInput = { schema: SWEEP_INPUT_SCHEMA, channels: entries };
  const built = buildRegistry(registryInput, entries);
  const valid = entries.length === CHANNEL_UNIVERSE.length
    && entries.every((e) => patternDeclared(e.pattern)
      && scopeDeclared(e.scope)
      && Array.isArray(e.sweepEvidence)
      && e.sweepEvidence.length > 0);
  return { schema: REGISTRY_SCHEMA, runId: built.runId, channels: entries, valid };
}

/** Mint the whole deterministic output set from a guarded snapshot. */
export function mintAll({ snapshot, sha256, unscannableChannels, inputArg, erpCommitArg, pinnedSha256 }) {
  const sweeps = snapshot.sweeps;
  const inputDocument = buildCertificateInputDocument(sweeps, unscannableChannels);
  const runId = `fc-${canonicalDigest(inputDocument).slice(0, 16)}`;

  const mints = sweeps.map((sweep) => mintCertificate({ sweep, runId, unscannableChannels }));
  const certificates = sortCertificates(mints.map((m) => m.certificate));
  const bundle = { schema: 'field-certificate-bundle-v1', runId, certificates };

  // Reconciliation: certificate evidence must literally equal the input sweep evidence.
  const byProposition = new Map(sweeps.map((s) => [s.proposition, s]));
  for (const cert of certificates) {
    const sweep = byProposition.get(cert.proposition);
    if (!sweep) failLoud(`reconciliation: minted proposition not found in input sweeps: ${cert.proposition}`, 2);
    const literal = ['hitCount', 'pattern', 'scope', 'sweepEvidence'];
    for (const field of literal) {
      if (canonicalDigest(cert.evidence[field]) !== canonicalDigest(sweep.evidence[field])) {
        failLoud(`reconciliation: certificate evidence.${field} differs from input sweep for ${sweep.sweepInput.subject}`, 2);
      }
    }
    if (canonicalDigest(cert.evidence) !== canonicalDigest(sweep.evidence)) {
      failLoud(`reconciliation: certificate evidence differs from input sweep for ${sweep.sweepInput.subject}`, 2);
    }
  }

  // Bundle integrity via the authoritative verifier (downgrade-consistent certificates pass;
  // a gate-passed-but-credit-vetoed conservative unknown is surfaced by verifyBundle and
  // recorded verbatim in the provenance sidecar, never silently).
  const bundleProblems = verifyBundle(bundle);

  const registry = buildRegistryFromSweeps(sweeps, unscannableChannels);

  const certificateLedger = mints.map((m) => {
    const cert = m.certificate;
    return {
      targetField: cert.evidence.targetField,
      subject: byProposition.get(cert.proposition).sweepInput.subject,
      state: byProposition.get(cert.proposition).sweepInput.state,
      proposition: cert.proposition,
      digest: cert.digest,
      coverage: cert.axes.coverage,
      verdict: cert.verdict,
      epistemic: cert.epistemic,
      hitCount: cert.evidence.hitCount,
      negationGatePassed: cert.negationGate.passed,
      failedConditions: Object.entries(cert.negationGate.conditions).filter(([, ok]) => !ok).map(([k]) => k).sort(compareUtf8),
      degraded: !cert.negationGate.passed,
      creditVetoReason: m.creditVetoReason,
    };
  }).sort((a, b) => compareUtf8(canonicalDigest(a), canonicalDigest(b)));

  const provenance = {
    schema: PROVENANCE_SCHEMA,
    sourceHead: snapshot.erpHeadObserved,
    erpCommit: snapshot.erpCommit,
    headDivergence: JSON.parse(JSON.stringify(snapshot.headDivergence)),
    inputs: {
      path: inputArg,
      sha256,
      pinnedSha256: pinnedSha256 ?? null,
      erpCommitArg: erpCommitArg,
    },
    certificates: certificateLedger,
  };
  assertClosedProvenance(provenance);

  return { bundle, registry, provenance, bundleProblems, runId, mints };
}

function assertClosedProvenance(provenance) {
  const extra = Object.keys(provenance).filter((k) => !PROVENANCE_TOP_KEYS.includes(k));
  const missing = PROVENANCE_TOP_KEYS.filter((k) => !Object.prototype.hasOwnProperty.call(provenance, k));
  if (extra.length || missing.length) {
    failLoud(`provenance closed-key violation (extra: ${extra.join(',')}; missing: ${missing.join(',')})`, 2);
  }
}

export function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const guarded = loadSnapshot(opts);
  const minted = mintAll({
    snapshot: guarded.snapshot,
    sha256: guarded.sha256,
    unscannableChannels: guarded.unscannableChannels,
    inputArg: opts.input,
    erpCommitArg: opts.erpCommit,
    pinnedSha256: opts.inputSha256,
  });

  fs.mkdirSync(opts.out, { recursive: true });
  const write = (name, value) => fs.writeFileSync(path.join(opts.out, name), serializeJson(value), 'utf8');
  write('certificate-input-v1.json', {
    schema: INPUT_SCHEMA,
    certificates: guarded.snapshot.sweeps.map((sweep, i) =>
      buildInputEntry(sweep, guarded.unscannableChannels, minted.mints[i].epistemic)),
  });
  write('certificate-bundle-v1.json', minted.bundle);
  write('channel-registry-v1.json', minted.registry);
  write('provenance.json', minted.provenance);

  const degraded = minted.bundle.certificates.filter((c) => !c.negationGate.passed);
  const gatePassedUnknown = minted.bundle.certificates
    .filter((c) => c.negationGate.passed && c.verdict === 'unknown');
  process.stdout.write([
    'field-certificates minted=' + minted.bundle.certificates.length,
    'degraded=' + degraded.length,
    'gatePassedUnknown=' + gatePassedUnknown.length,
    'negationAbsentInstances=' + minted.bundle.certificates.filter((c) => c.axes.coverage === 'not-covered').length,
    'registryValid=' + minted.registry.valid,
    'inputSha256=' + guarded.sha256,
    'runId=' + minted.runId,
    'bundleProblems=' + minted.bundleProblems.length,
    `out=${opts.out}`,
  ].join(' ') + '\n');
  if (minted.bundleProblems.length) {
    for (const problem of minted.bundleProblems) {
      process.stderr.write(`field-coverage-certs: authoritative verifyBundle problem (recorded, not silenced): ${problem}\n`);
    }
  }
  return 0;
}

// certifyInput is imported and exercised on the certificate-input document in tests to pin
// the kernel semantics; the minted bundle applies the plan's B2/B3 credit rule on top of the
// same gates.mjs primitives (evaluateConditions/makeNegationGate/coreGateConditions).
export { certifyInput, verifyBundle, coreGateConditions };

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = main();
  } catch (e) {
    if (e instanceof FieldCertificateError || Number.isInteger(e?.exit)) {
      process.stderr.write(`field-coverage-certs: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`field-coverage-certs: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
