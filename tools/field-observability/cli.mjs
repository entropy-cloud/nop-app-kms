#!/usr/bin/env node
// cli.mjs — field-observability CLI: certify | inspect | verify | sweep | synthetic-check | replay.
//
// Authority: docs/design/field-observability-epistemics.md §6–§7.
// No clock timestamps, deterministic ordering, runId = input hash,
// refuses --out under analyzed/. Exit codes: 0 clean, 1 gate/digest/evidence
// violation (--strict or verify), 2 usage/IO/schema violation.

import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  BUNDLE_SCHEMA,
  BUNDLE_TOP_KEYS,
  CERTIFICATE_SCHEMA,
  CERTIFICATE_TOP_KEYS,
  FieldCertificateError,
  assertClosedKeys,
  assertOutPath,
  canonicalDigest,
  certificateDigest,
  compareUtf8,
  failLoud,
  orderCertificate,
  serializeBundle,
  serializeJson,
  sortCertificates,
  validateInput,
} from './certificate.mjs';
import { CHANNEL_UNIVERSE, deriveVerdict, evaluateConditions, makeNegationGate, verifyCertificate } from './gates.mjs';
import { buildSweepReport } from './sweep.mjs';
import { evaluateSynthetic } from './synthetic.mjs';
import { parseReplayArgs, replayFixtures } from './replay-fixtures.mjs';

export const COMMANDS = Object.freeze(['certify', 'inspect', 'verify', 'sweep', 'synthetic-check', 'replay']);

export function parseArgs(argv) {
  if (argv.length === 0) failLoud(`missing subcommand; expected ${COMMANDS.join('|')}`, 2);
  const cmd = argv[0];
  if (!COMMANDS.includes(cmd)) failLoud(`unknown subcommand "${cmd}"; expected ${COMMANDS.join('|')}`, 2);
  if (cmd === 'replay') {
    const replayOpts = parseReplayArgs(argv.slice(1));
    return { cmd, input: null, out: replayOpts.out, strict: false, fixtures: replayOpts.fixtures };
  }
  const opts = { cmd, input: null, out: null, strict: false, fixtures: null };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--input' || a === '--out') {
      const v = argv[++i];
      if (v === undefined) failLoud(`missing value for ${a}`, 2);
      opts[a.slice(2)] = v;
    } else failLoud(`unknown argument: ${a}`, 2);
  }
  if (!opts.input) failLoud('missing required --input <json>', 2);
  assertOutPath(opts.out);
  return opts;
}

export function readJson(file, label) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    failLoud(`missing required input (${label}): ${file}`, 2);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    failLoud(`invalid JSON (${label}) ${file}: ${e.message}`, 2);
  }
}

/** Build a deterministic certificate bundle from a validated field-certificate-input-v1. */
export function certifyInput(input) {
  validateInput(input);
  const runId = `fc-${canonicalDigest(input).slice(0, 16)}`;
  const certificates = sortCertificates(input.certificates.map((entry) => {
    const result = deriveVerdict({
      proposition: entry.proposition,
      axes: entry.axes,
      evidence: entry.evidence,
      epistemic: entry.epistemic,
      expectedVerdict: entry.expectedVerdict,
      unprovableChannels: entry.unprovableChannels,
    });
    const digest = certificateDigest({
      proposition: entry.proposition, axes: result.axes, evidence: entry.evidence,
    });
    const gate = makeNegationGate(evaluateConditions({
      proposition: entry.proposition, axes: result.axes, evidence: entry.evidence, digest,
    }), result.unprovableChannels ?? []);
    return orderCertificate({
      schema: CERTIFICATE_SCHEMA,
      runId,
      proposition: entry.proposition,
      axes: result.axes,
      digest,
      evidence: entry.evidence,
      negationGate: gate,
      epistemic: result.epistemic,
      verdict: result.verdict,
    });
  }));
  return { schema: BUNDLE_SCHEMA, runId, certificates };
}

export function inspectText(bundle) {
  assertClosedKeys(bundle, BUNDLE_TOP_KEYS, BUNDLE_SCHEMA);
  if (bundle.schema !== BUNDLE_SCHEMA) failLoud(`expected schema ${BUNDLE_SCHEMA}`);
  if (!/^fc-[0-9a-f]{16}$/.test(bundle.runId)) failLoud('illegal bundle runId');
  if (!Array.isArray(bundle.certificates)) failLoud('bundle.certificates: expected array');
  const lines = [];
  const sorted = sortCertificates(bundle.certificates);
  for (const c of sorted) {
    assertClosedKeys(c, CERTIFICATE_TOP_KEYS, 'certificate');
    const conditions = makeNegationGate(c.negationGate.conditions);
    const failed = Object.entries(conditions.conditions)
      .filter(([, ok]) => !ok)
      .map(([k]) => k)
      .sort(compareUtf8);
    lines.push([
      c.proposition,
      `runId=${bundle.runId}`,
      `observation=${c.axes.observation}`,
      `mappingResolution=${c.axes.mappingResolution}`,
      `coverage=${c.axes.coverage}`,
      `runtimeActivation=${c.axes.runtimeActivation}`,
      `proposedBy=${c.axes.proposedBy}`,
      `signoff=${c.axes.signoff}`,
      `gate=${c.negationGate.passed ? 'pass' : 'fail'}`,
      `failed=${failed.join(',') || 'none'}`,
      `epistemic=${c.epistemic}`,
      `verdict=${c.verdict}`,
      `digest=${c.digest}`,
    ].join(' '));
  }
  return `${lines.join('\n')}${lines.length ? '\n' : ''}`;
}

/**
 * Verify a bundle's integrity. Returns sorted failure reasons (empty = clean).
 * Digest tampering, insufficient evidence, gate violations produce exit 1.
 */
export function verifyBundle(bundle) {
  const problems = [];
  try {
    assertClosedKeys(bundle, BUNDLE_TOP_KEYS, BUNDLE_SCHEMA, 1);
  } catch (e) {
    return [e.message];
  }
  if (bundle.schema !== BUNDLE_SCHEMA) problems.push('illegal bundle schema');
  if (!/^fc-[0-9a-f]{16}$/.test(String(bundle.runId ?? ''))) problems.push('illegal bundle runId');
  if (!Array.isArray(bundle.certificates)) return [...problems, 'bundle.certificates: expected array'];
  const seen = new Set();
  for (let i = 0; i < bundle.certificates.length; i++) {
    const cert = bundle.certificates[i];
    const id = `${i}:${typeof cert?.proposition === 'string' ? cert.proposition : ''}`;
    if (seen.has(id)) problems.push(`duplicate certificate ${id}`);
    seen.add(id);
    problems.push(...verifyCertificate(cert, bundle.runId).map((p) => `certificates[${i}]: ${p}`));
  }
  // Deterministic ordering check (byte-identical canonical ordering).
  const expectedOrder = sortCertificates(bundle.certificates).map((c) => certificateDigest({
    proposition: c.proposition, axes: c.axes, evidence: c.evidence,
  }));
  const actualOrder = bundle.certificates.map((c) => certificateDigest({
    proposition: c.proposition, axes: c.axes, evidence: c.evidence,
  }));
  if (expectedOrder.join(',') !== actualOrder.join(',')) problems.push('certificates not deterministically ordered');
  return problems.sort(compareUtf8);
}

function writeOut(out, text) {
  assertOutPath(out);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, text, 'utf8');
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);

  if (opts.cmd === 'replay') {
    const stat = fs.existsSync(opts.fixtures) ? fs.statSync(opts.fixtures) : null;
    const isSingleFile = Boolean(stat && stat.isFile());
    const replayed = replayFixtures(path.resolve(opts.fixtures));
    const results = Array.isArray(replayed) ? replayed : [replayed];
    const text = serializeJson(isSingleFile ? results[0] : results);
    if (opts.out) {
      writeOut(opts.out, text);
      process.stdout.write(`field-replay-v1 fixtures=${results.length} byteIdentical=${results.filter((r) => r.byteIdentical).length}\n`);
    } else process.stdout.write(text);
    return results.every((r) => r.byteIdentical) ? 0 : 1;
  }

  const raw = readJson(opts.input, opts.cmd);

  if (opts.cmd === 'sweep' || opts.cmd === 'synthetic-check') {
    const report = opts.cmd === 'sweep' ? buildSweepReport(raw) : evaluateSynthetic(raw);
    const text = serializeJson(report);
    if (opts.out) {
      writeOut(opts.out, text);
      process.stdout.write(`${report.schema} ${report.runId} gate=${report.negationGate.passed ? 'pass' : 'fail'} coverage=${report.axes.coverage} verdict=${report.verdict} calibration=${report.calibration}\n`);
    } else process.stdout.write(text);
    const degraded = !report.negationGate.passed || report.axes.coverage === 'unknown' || report.verdict === 'unknown'
      || report.calibration !== 'not-rated';
    return opts.strict && degraded ? 1 : 0;
  }

  if (opts.cmd === 'certify') {
    const bundle = certifyInput(raw);
    const text = serializeBundle(bundle);
    if (opts.out) {
      writeOut(opts.out, text);
      process.stdout.write(`${BUNDLE_SCHEMA} ${bundle.runId} certificates=${bundle.certificates.length} channels=${CHANNEL_UNIVERSE.length}\n`);
    } else process.stdout.write(text);
    const downgraded = bundle.certificates.filter((c) => c.verdict === 'unknown' || !c.negationGate.passed).length;
    return opts.strict && downgraded > 0 ? 1 : 0;
  }

  if (opts.cmd === 'inspect') {
    const bundle = raw.schema === BUNDLE_SCHEMA ? raw : certifyInput(raw);
    const text = inspectText(bundle);
    if (opts.out) {
      writeOut(opts.out, text);
      process.stdout.write(`inspect ${bundle.runId} certificates=${bundle.certificates.length}\n`);
    } else process.stdout.write(text);
    const downgraded = bundle.certificates.filter((c) => c.verdict === 'unknown' || !c.negationGate.passed).length;
    return opts.strict && downgraded > 0 ? 1 : 0;
  }

  // verify: fail loud exit 1 on tampered digest or insufficient evidence / failed gate.
  const problems = verifyBundle(raw);
  if (problems.length) {
    process.stderr.write(`field-observability verify: ${problems.join('; ')}\n`);
    return 1;
  }
  process.stdout.write(`${BUNDLE_SCHEMA} ${raw.runId} verified=${raw.certificates.length}\n`);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof FieldCertificateError || Number.isInteger(e?.exit)) {
      process.stderr.write(`field-observability: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`field-observability: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
