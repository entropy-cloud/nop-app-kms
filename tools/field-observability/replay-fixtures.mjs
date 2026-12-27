#!/usr/bin/env node
// replay-fixtures.mjs — deterministic read-only fixture replay -> field-replay-v1.
//
// Authority: docs/design/field-observability-epistemics.md §7.4.
// Usage: node tools/field-observability/replay-fixtures.mjs --fixtures <dir|file> [--out <file>]
// No --input required. Byte-identical assertion; tamper or mismatch -> verdict=violated, exit 1.
// Usage/IO/schema errors -> exit 2; --out under analyzed/ -> exit 2.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import {
  FieldCertificateError,
  assertClosedKeys,
  assertOutPath,
  canonicalDigest,
  canonicalJson,
  compareUtf8,
  failLoud,
  isNonEmptyString,
  serializeJson,
} from './certificate.mjs';
import { SWEEP_INPUT_SCHEMA } from './channels.mjs';
import { buildSweepReport } from './sweep.mjs';
import { certifyInput } from './cli.mjs';

export const REPLAY_FIXTURE_SCHEMA = 'field-replay-fixture-v1';
export const REPLAY_FIXTURE_KEYS = Object.freeze([
  'schema', 'fixture', 'input', 'expectedDigest', 'expectedBytes',
]);
export const REPLAY_SCHEMA = 'field-replay-v1';
export const REPLAY_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'fixture', 'expectedDigest', 'actualDigest', 'byteIdentical', 'verdict',
]);

const DIGEST_RE = /^[0-9a-f]{64}$/;

export function parseReplayArgs(argv) {
  const opts = { fixtures: null, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--fixtures' || a === '--out') {
      const v = argv[++i];
      if (v === undefined) failLoud(`missing value for ${a}`, 2);
      opts[a.slice(2)] = v;
    } else failLoud(`unknown argument: ${a}`, 2);
  }
  if (!opts.fixtures) failLoud('missing required --fixtures <dir|file>', 2);
  assertOutPath(opts.out);
  return opts;
}

export function readJsonFile(file, label) {
  if (!fs.existsSync(file) || !fs.statSync(file).isFile()) {
    failLoud(`missing required input (${label}): ${file}`, 2);
  }
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    failLoud(`invalid JSON (${label}) ${file}: ${e.message}`, 2);
  }
}

export function validateReplayFixture(fixture) {
  assertClosedKeys(fixture, REPLAY_FIXTURE_KEYS, REPLAY_FIXTURE_SCHEMA);
  if (fixture.schema !== REPLAY_FIXTURE_SCHEMA) {
    failLoud(`expected schema ${REPLAY_FIXTURE_SCHEMA}, got ${fixture.schema}`, 2);
  }
  for (const key of ['fixture', 'input']) {
    if (!isNonEmptyString(fixture[key])) {
      failLoud(`${REPLAY_FIXTURE_SCHEMA}.${key}: expected non-empty string`, 2);
    }
  }
  for (const key of ['expectedDigest', 'expectedBytes']) {
    if (typeof fixture[key] !== 'string' || !DIGEST_RE.test(fixture[key])) {
      failLoud(`${REPLAY_FIXTURE_SCHEMA}.${key}: expected 64-char lowercase hex sha256`, 2);
    }
  }
  return fixture;
}

/** Deterministically recompute the canonical report from a replay input document. */
export function recomputeReport(input) {
  if (input.schema === SWEEP_INPUT_SCHEMA) return buildSweepReport(input);
  if (input.schema === 'field-certificate-input-v1') return certifyInput(input);
  failLoud(`unsupported replay input schema: ${input.schema}`, 2);
}

/** Replay one fixture read-only and return a field-replay-v1 report. */
export function replayFixture(fixture, fixtureDir) {
  validateReplayFixture(fixture);
  const inputPath = path.resolve(fixtureDir, fixture.input);
  if (inputPath.split(path.sep).filter(Boolean).includes('analyzed')) {
    failLoud(`replay refuses protected data plane analyzed/: ${inputPath}`, 2);
  }
  const input = readJsonFile(inputPath, 'replay input');
  const report = recomputeReport(input);
  const serialized = serializeJson(report);
  const actualDigest = canonicalDigest(report);
  const actualBytes = createHash('sha256').update(serialized, 'utf8').digest('hex');
  const byteIdentical = actualBytes === fixture.expectedBytes
    && actualDigest === fixture.expectedDigest;
  return {
    schema: REPLAY_SCHEMA,
    runId: `fr-${canonicalDigest(fixture).slice(0, 16)}`,
    fixture: fixture.fixture,
    expectedDigest: fixture.expectedDigest,
    actualDigest,
    byteIdentical,
    verdict: byteIdentical ? 'proved' : 'violated',
  };
}

/** Replay all fixtures under a directory, or a single fixture file. */
export function replayFixtures(target) {
  if (!fs.existsSync(target)) failLoud(`missing required --fixtures target: ${target}`, 2);
  const stat = fs.statSync(target);
  if (stat.isFile()) {
    return replayFixture(readJsonFile(target, 'fixture'), path.dirname(path.resolve(target)));
  }
  if (!stat.isDirectory()) failLoud(`--fixtures target must be a directory or file: ${target}`, 2);
  const files = fs.readdirSync(target)
    .filter((f) => f.endsWith('.json'))
    .sort(compareUtf8);
  if (files.length === 0) failLoud(`no fixture files in ${target}`, 2);
  return files.map((file) => replayFixture(
    readJsonFile(path.join(target, file), 'fixture'),
    path.resolve(target),
  ));
}

export function writeOut(out, text) {
  assertOutPath(out);
  fs.mkdirSync(path.dirname(path.resolve(out)), { recursive: true });
  fs.writeFileSync(out, text, 'utf8');
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseReplayArgs(argv);
  const target = path.resolve(opts.fixtures);
  const stat = fs.existsSync(target) ? fs.statSync(target) : null;
  const isSingleFile = Boolean(stat && stat.isFile());
  const replayed = replayFixtures(target);
  const results = Array.isArray(replayed) ? replayed : [replayed];
  const text = serializeJson(isSingleFile ? results[0] : results);
  if (opts.out) {
    writeOut(opts.out, text);
    process.stdout.write(`${REPLAY_SCHEMA} fixtures=${results.length} byteIdentical=${results.filter((r) => r.byteIdentical).length}\n`);
  } else process.stdout.write(text);
  return results.every((r) => r.byteIdentical) ? 0 : 1;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof FieldCertificateError || Number.isInteger(e?.exit)) {
      process.stderr.write(`field-replay: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`field-replay: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
