#!/usr/bin/env node
/**
 * check-coverage.mjs — coverage-check-v1 gate over analysis-denominator-v1.
 *
 * Consumes an analysis-denominator-v1 report (--denominator <file>) or recomputes
 * it read-only from --root/--erp via tools/analysis-denominator.mjs. Strict mode
 * exits 1 when any of the four violation classes holds:
 *   unknown>0 | unmodeled>0 | violated>0 | empty denominator without whole-surface scopeDisposition
 *
 * --gate-status records the gate's truthful violation status and exits 0 only as a
 * status-recording command (never claiming coverage is green); --verify-convergence
 * additionally runs tools/convergence.mjs on a fresh MC consistency report with the
 * attribution registry and exits 0 iff the convergence assertion (unexplained=0 and
 * convergence exitCode=0) holds, while still recording strictGate=fail and the real
 * violations. The strict gate (default mode) always exits 1 on violations; no mode
 * ever fakes a green coverage state.
 *
 * No clock timestamps, deterministic ordering, runId = sha256 of canonical input.
 * Writes only via --out (and a private temp file for recomputed MC reports); refuses
 * any output path under analyzed/.
 *
 * Exit codes: 0 honest status / auxiliary assertion passed, 1 strict gate violation
 * or auxiliary assertion failure, 2 usage / IO / schema violation.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { spawnSync } from 'node:child_process';
import { fileURLToPath, pathToFileURL } from 'node:url';
import {
  SCHEMA as DENOMINATOR_SCHEMA,
  REPORT_TOP_KEYS as DENOMINATOR_TOP_KEYS,
  DENOMINATOR_KEYS,
  DISPOSITIONS,
  assertClosedKeys,
  assertConservation,
  assertOutPath,
  canonicalJson,
  sha256,
} from './analysis-denominator.mjs';

export const SCHEMA = 'coverage-check-v1';
export const REPORT_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'mode', 'strictGate', 'denominatorRunId', 'denominatorSummary',
  'violations', 'gateStatus', 'assertion', 'exitCode',
]);
export const ATTRIBUTION_CATEGORIES = Object.freeze([
  'tool-false-positive', 'strategy', 'declared-policy', 'erp-defect-awaiting-fix',
]);
export const EPISTEMIC_CATEGORIES = Object.freeze(['proved', 'measured', 'heuristic', 'judged']);
export const ATTRIBUTION_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'attributionHash', 'counts', 'keys', 'findings',
]);

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..');
const DENOMINATOR_CLI = path.join(HERE, 'analysis-denominator.mjs');
const MC_CLI = path.join(HERE, 'check-model-consistency.mjs');
const CONVERGENCE_CLI = path.join(HERE, 'convergence.mjs');
const DEFAULT_ATTRIBUTION = path.join(HERE, 'data', 'convergence-attribution.json');
const DEFAULT_ERP = process.env.ERP_DIR ?? '/Volumes/data2/app/nop-app-erp';

export class CoverageError extends Error {
  constructor(message, exit = 2) {
    super(message);
    this.name = 'CoverageError';
    this.exit = exit;
  }
}

export function failLoud(message, exit = 2) {
  throw new CoverageError(message, exit);
}

export function readJson(file, label) {
  if (!fs.existsSync(file)) failLoud(`missing required input (${label}): ${file}`);
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch (e) {
    failLoud(`invalid JSON (${label}) ${file}: ${e.message}`);
  }
}

export function runNode(script, args, label) {
  const res = spawnSync(process.execPath, [script, ...args], {
    encoding: 'utf8', maxBuffer: 128 * 1024 * 1024,
  });
  if (res.error) failLoud(`${label}: failed to spawn: ${res.error.message}`);
  return res;
}

/** Validate analysis-denominator-v1 schema, conservation, and summary consistency. */
export function validateDenominator(report) {
  assertClosedKeys(report, DENOMINATOR_TOP_KEYS, 'analysis-denominator-v1');
  if (report.schema !== DENOMINATOR_SCHEMA) {
    failLoud(`expected schema ${DENOMINATOR_SCHEMA}, got ${report.schema}`);
  }
  if (typeof report.runId !== 'string' || !report.runId) failLoud('denominator missing runId');
  if (!Array.isArray(report.denominator) || !Array.isArray(report.dispositions)) {
    failLoud('denominator missing denominator[]/dispositions[]');
  }
  const rows = report.denominator;
  for (const row of rows) {
    assertClosedKeys(row, DENOMINATOR_KEYS, `denominator/${row.surface}/${row.checkId}`);
    assertConservation(row);
  }
  const summary = report.summary;
  if (!summary || typeof summary !== 'object') failLoud('denominator missing summary');
  for (const d of DISPOSITIONS) {
    const fromRows = rows.reduce((n, row) => n + row[d], 0);
    const fromDispositions = report.dispositions.filter((x) => x.disposition === d).length;
    if (summary[d] !== fromRows || summary[d] !== fromDispositions) {
      failLoud(`denominator summary mismatch for ${d}: summary=${summary[d]} rows=${fromRows} dispositions=${fromDispositions}`);
    }
  }
  if (summary.denominatorRows !== rows.length || summary.dispositions !== report.dispositions.length) {
    failLoud('denominator summary row/disposition count mismatch');
  }
  return report;
}

/**
 * Four strict gate violation classes. `violated` carries explicit per-row reasons
 * (e.g. row conservation/scope violations surfaced by validateDenominator, or a
 * caller-provided violated list), kept separate from unknown/unmodeled.
 */
export function evaluateGate(denominator, violated = []) {
  const violations = [];
  if (denominator.summary.unknown > 0) {
    violations.push({ class: 'unknown', count: denominator.summary.unknown, detail: 'unknown dispositions remain unmodeled' });
  }
  if (denominator.summary.unmodeled > 0) {
    violations.push({ class: 'unmodeled', count: denominator.summary.unmodeled, detail: 'unmodeled dispositions remain' });
  }
  if (violated.length > 0) {
    violations.push({ class: 'violated', count: violated.length, detail: violated });
  }
  const emptyNoScope = denominator.denominator
    .filter((row) => row.total === 0 && !row.scopeDisposition)
    .map((row) => `${row.surface}/${row.checkId}`);
  if (emptyNoScope.length) {
    violations.push({ class: 'empty-denominator-without-scopeDisposition', count: emptyNoScope.length, detail: emptyNoScope });
  }
  return violations;
}

/** Validate convergence-attribution-v1 closed shape, inventory completeness and honesty. */
export function validateAttribution(record, problems = null) {
  assertClosedKeys(record, ATTRIBUTION_TOP_KEYS, 'convergence-attribution-v1');
  if (record.schema !== 'convergence-attribution-v1') {
    failLoud(`expected schema convergence-attribution-v1, got ${record.schema}`);
  }
  if (!Array.isArray(record.keys) || !Array.isArray(record.findings)) {
    failLoud('attribution missing keys[]/findings[]');
  }
  const keySet = new Set();
  for (const key of record.keys) {
    assertClosedKeys(key, ['check', 'code', 'severity', 'count', 'category', 'epistemic', 'evidence', 'rationale'], 'attribution/key');
    if (!ATTRIBUTION_CATEGORIES.includes(key.category)) failLoud(`illegal attribution category: ${key.category}`);
    if (!EPISTEMIC_CATEGORIES.includes(key.epistemic)) failLoud(`illegal epistemic category: ${key.epistemic}`);
    if (typeof key.rationale !== 'string' || !key.rationale.trim()) failLoud(`attribution key ${key.check}/${key.code} missing rationale`);
    if (!Array.isArray(key.evidence) || key.evidence.length === 0) failLoud(`attribution key ${key.check}/${key.code} missing evidence[]`);
    for (const e of key.evidence) {
      if (typeof e !== 'string' || !e.trim()) failLoud(`attribution key ${key.check}/${key.code} has empty evidence entry`);
    }
    const k = `${key.check}/${key.code}`;
    if (keySet.has(k)) failLoud(`duplicate attribution key ${k}`);
    keySet.add(k);
  }
  const seen = new Set();
  for (const f of record.findings) {
    assertClosedKeys(f, ['check', 'code', 'severity', 'instance', 'category', 'epistemic', 'evidence', 'rationale'], 'attribution/finding');
    if (!ATTRIBUTION_CATEGORIES.includes(f.category)) failLoud(`illegal finding category: ${f.category}`);
    if (!EPISTEMIC_CATEGORIES.includes(f.epistemic)) failLoud(`illegal finding epistemic: ${f.epistemic}`);
    if (!f.instance || typeof f.instance !== 'object') failLoud('attribution finding missing instance');
    if (!Array.isArray(f.evidence) || f.evidence.length === 0) failLoud('attribution finding missing evidence[]');
    if (typeof f.rationale !== 'string' || !f.rationale.trim()) failLoud('attribution finding missing rationale');
    const k = `${f.check}/${f.code}`;
    if (!keySet.has(k)) failLoud(`finding ${k} has no key-level attribution`);
    const id = `${k}/${canonicalJson(f.instance)}`;
    if (seen.has(id)) failLoud(`duplicate attribution finding ${id}`);
    seen.add(id);
  }
  if (problems) {
    const expected = new Set(problems.map((p) => `${p.check}/${p.code}/${canonicalJson(fingerprint(p))}`));
    for (const id of expected) {
      if (!seen.has(id)) failLoud(`attribution record missing problem ${id.slice(0, 240)}`);
    }
    if (seen.size !== expected.size) failLoud(`attribution record has ${seen.size} findings for ${expected.size} problems`);
  }
  return record;
}

/** Stable identity of a finding, used to pair every real error/warn with its attribution. */
export function fingerprint(finding) {
  const bl = Array.isArray(finding.backlinks) ? finding.backlinks : [];
  const fsm = bl.find((b) => b.surface === 'fsm');
  const orm = bl.find((b) => b.surface === 'orm-field');
  const dict = bl.find((b) => b.surface === 'dict');
  const vch = bl.find((b) => b.surface === 'voucher-template' || b.surface === 'voucher-template-line');
  const instance = {};
  if (fsm?.file) instance.file = fsm.file;
  else if (vch?.id !== undefined) instance.template = String(vch.id);
  if (orm?.entity) instance.entity = orm.entity;
  if (orm?.field) instance.field = orm.field;
  if (dict?.name) instance.dict = dict.name;
  // fsm-state-value-not-in-dict emits one finding per state with identical backlinks:
  // the state/value pair is required to identify each finding instance uniquely.
  if (finding.code === 'fsm-state-value-not-in-dict') {
    const m = /state "([^"]+)" value "([^"]+)"/.exec(finding.message ?? '');
    if (m) {
      instance.state = m[1];
      instance.value = m[2];
    }
  }
  return instance;
}

export function attributionKeys(record) {
  return record.keys.map((k) => `${k.check}/${k.code}`).sort();
}

export function computeAttributionHash(record) {
  return sha256(canonicalJson({ keys: record.keys, findings: record.findings }));
}

export function buildReport({ denominator, mode, converge = null }) {
  assertClosedKeys(denominator, DENOMINATOR_TOP_KEYS, 'analysis-denominator-v1');
  const violations = evaluateGate(denominator, converge?.violated ?? []);
  const strictPass = violations.length === 0;
  const gateStatus = strictPass ? 'clean' : 'violations-recorded';
  const convergencePass = Boolean(converge?.convergence && converge.convergence.unexplained === 0 && converge.convergence.exitCode === 0);
  let exitCode;
  let assertion;
  if (mode === 'strict') {
    exitCode = strictPass ? 0 : 1;
    assertion = 'strict-coverage-gate';
  } else if (mode === 'gate-status') {
    exitCode = 0;
    assertion = 'truthful-violation-recording-only';
  } else if (mode === 'verify-convergence') {
    exitCode = convergencePass ? 0 : 1;
    assertion = 'convergence-unexplained-zero-with-truthful-coverage-violations';
  } else failLoud(`unknown mode ${mode}`);

  const report = {
    schema: SCHEMA,
    runId: '',
    mode,
    strictGate: strictPass ? 'pass' : 'fail',
    denominatorRunId: denominator.runId,
    denominatorSummary: {
      denominatorRows: denominator.summary.denominatorRows,
      dispositions: denominator.summary.dispositions,
      modeled: denominator.summary.modeled,
      exemptOutOutOfScope: denominator.summary['exempt-out-of-scope'],
      exemptLegacy: denominator.summary['exempt-legacy'],
      exemptTechnical: denominator.summary['exempt-technical'],
      future: denominator.summary.future,
      unknown: denominator.summary.unknown,
      unmodeled: denominator.summary.unmodeled,
    },
    violations,
    gateStatus,
    assertion,
    exitCode,
  };
  if (converge) {
    report.convergence = converge.convergence;
    report.attribution = converge.attribution;
  }
  report.runId = `cc-${sha256(canonicalJson({ ...report, runId: undefined })).slice(0, 16)}`;
  assertClosedKeys(report, [...REPORT_TOP_KEYS, 'convergence', 'attribution'], 'coverage-check-v1');
  return report;
}

function freshConsistency(erp, tmpDir, offline = false) {
  const reportFile = path.join(tmpDir, 'consistency.json');
  const args = [
    '--model', path.join(REPO_ROOT, 'analyzed', 'erp-model'),
    '--orm', path.join(REPO_ROOT, 'analyzed', 'erp-orm'),
    '--config', path.join(REPO_ROOT, 'analyzed', 'erp-config'),
    '--no-default-report', '--report', reportFile,
  ];
  if (!offline) args.push('--fsm', path.join(erp, 'state-machines'), '--erp', erp);
  const mc = runNode(MC_CLI, args, 'check-model-consistency');
  if (!fs.existsSync(reportFile)) {
    failLoud(`check-model-consistency produced no report (exit=${mc.status}): ${(mc.stderr || mc.stdout || '').trim().slice(0, 400)}`);
  }
  return readJson(reportFile, 'fresh consistency report');
}

export function verifyConvergence({ consistency, attributionFile = DEFAULT_ATTRIBUTION, violated = [], requireInventoryMatch = true }) {
  const attribution = validateAttribution(readJson(attributionFile, 'convergence attribution'));
  const all = Array.isArray(consistency.findings) ? consistency.findings : Object.values(consistency.findings ?? {}).flat();
  const problems = all.filter((f) => f.severity === 'error' || f.severity === 'warn');
  if (requireInventoryMatch) validateAttribution(attribution, problems);
  const keys = attributionKeys(attribution);
  const conv = runNode(CONVERGENCE_CLI, [
    '--consistency', writeTempJson(consistency),
    '--attributed', writeTempJson(keys),
    '--json',
  ], 'convergence');
  if (conv.status === 2) failLoud(`convergence tooling error: ${(conv.stderr || conv.stdout).trim().slice(0, 400)}`);
  const result = JSON.parse(conv.stdout);
  return {
    convergence: {
      error: result.error,
      warn: result.warn,
      info: result.info,
      problems: result.problems,
      attributed: result.attributed,
      unexplained: result.unexplained,
      deepQuestionsFailed: result.deepQuestionsFailed,
      exitCode: result.exitCode,
      unexplainedKeys: result.unexplainedKeys,
    },
    attribution: {
      schema: attribution.schema,
      attributionHash: computeAttributionHash(attribution),
      keys: keys.length,
      findings: attribution.findings.length,
      byCategory: Object.fromEntries(
        ATTRIBUTION_CATEGORIES.map((c) => [c, attribution.findings.filter((f) => f.category === c).length]),
      ),
      erpDefectsAwaitingFix: attribution.findings.filter((f) => f.category === 'erp-defect-awaiting-fix').length,
    },
    violated,
  };
}

function writeTempJson(value) {
  const f = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-check-')), 'input.json');
  fs.writeFileSync(f, JSON.stringify(value), 'utf8');
  return f;
}

export function parseArgs(argv) {
  const opts = {
    denominator: null, root: null, erp: DEFAULT_ERP, out: null,
    mode: 'strict', attribution: DEFAULT_ATTRIBUTION, consistency: null, offline: false,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--gate-status' || a === '--status') opts.mode = 'gate-status';
    else if (a === '--verify-convergence') opts.mode = 'verify-convergence';
    else if (a === '--strict') opts.mode = 'strict';
    else if (a === '--denominator') opts.denominator = argv[++i];
    else if (a === '--root') opts.root = argv[++i];
    else if (a === '--erp') opts.erp = argv[++i];
    else if (a === '--out') opts.out = argv[++i];
    else if (a === '--attribution') opts.attribution = argv[++i];
    else if (a === '--consistency') opts.consistency = argv[++i];
    else if (a === '--offline') opts.offline = true;
    else failLoud(`unknown argument: ${a}`);
  }
  assertOutPath(opts.out);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'coverage-check-'));
  try {
    let denominator;
    if (opts.denominator) {
      denominator = validateDenominator(readJson(opts.denominator, 'denominator'));
    } else {
      const dArgs = ['--out', path.join(tmpDir, 'denominator.json')];
      if (opts.root) dArgs.push('--root', opts.root, '--erp', opts.erp);
      const dr = runNode(DENOMINATOR_CLI, dArgs, 'analysis-denominator');
      if (dr.status !== 0) {
        failLoud(`analysis-denominator failed (exit=${dr.status}): ${(dr.stderr || dr.stdout).trim().slice(0, 400)}`);
      }
      denominator = validateDenominator(readJson(path.join(tmpDir, 'denominator.json'), 'recomputed denominator'));
    }
    const converge = opts.mode === 'verify-convergence'
      ? verifyConvergence({
        consistency: opts.consistency
          ? readJson(opts.consistency, 'consistency report')
          : freshConsistency(opts.erp, tmpDir, opts.offline),
        attributionFile: opts.attribution,
        requireInventoryMatch: !opts.offline,
      })
      : null;
    const report = buildReport({ denominator, mode: opts.mode, converge });
    const text = `${JSON.stringify(report, null, 2)}\n`;
    if (opts.out) {
      assertOutPath(opts.out);
      fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
      fs.writeFileSync(opts.out, text, 'utf8');
    }
    process.stdout.write(text);
    return report.exitCode;
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof CoverageError) {
      process.stderr.write(`check-coverage: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`check-coverage: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
