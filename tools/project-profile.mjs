#!/usr/bin/env node
/**
 * project-profile.mjs — machine authority for project attribution and semantic-contract-v1.
 *
 * Read-only over analyzed/; writes only via --out (which refuses analyzed/).
 * CLI:
 *   node tools/project-profile.mjs check --project <short>
 *        [--anchor <project>:<path>]
 *        [--target-project <short> --contract <contract.json>]
 *        [--strict] [--out <path>]
 * Exit codes: 0 pass (or non-strict allowed:false report), 1 strict gate refusal, 2 usage/schema/unknown/out-of-bounds/analyzed-write.
 */
import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { fileURLToPath, pathToFileURL } from 'node:url';

export const PROFILE_SCHEMA = 'project-profile-v1';
export const CHECK_SCHEMA = 'project-attribution-check-v1';
export const PROFILE_KEYS = Object.freeze([
  'schema', 'project', 'displayName', 'allowedRoots', 'dataPlanes', 'anchors', 'semanticContracts', 'readonly',
]);
export const SEMANTIC_CONTRACT_KEYS = Object.freeze([
  'schema', 'from', 'to', 'allowedCrossings', 'epistemic', 'reason',
]);
export const CROSSING_KEYS = Object.freeze(['anchor', 'fields', 'symbols']);
export const REPORT_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'project', 'anchor', 'targetProject', 'contract', 'allowed', 'reasons', 'summary',
]);
export const SUMMARY_KEYS = Object.freeze(['profileLoaded', 'anchorChecked', 'contractChecked']);
export const REASONS = Object.freeze([
  'E_MISSING_PROJECT',
  'E_UNKNOWN_PROJECT',
  'E_ANCHOR_ATTRIBUTION',
  'E_CROSS_PROJECT_UNCONTRACTED',
  'E_OUT_OF_BOUNDS_ROOT',
  'E_PROFILE_SCHEMA',
  'E_CONTRACT_SCHEMA',
  'E_OUT_PROTECTED',
]);
export const REASON_SET = new Set(REASONS);
export const EPISTEMIC = Object.freeze(['proved', 'measured', 'heuristic', 'judged']);
export const PROJECT_RE = /^[a-z][a-z0-9-]*$/;

const HERE = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(HERE, '..');
export const DEFAULT_PROFILES_DIR = path.join(REPO_ROOT, 'profiles');

export class AttributionError extends Error {
  constructor(message, exit = 2, reason = null) {
    super(message);
    this.name = 'AttributionError';
    this.exit = exit;
    this.reason = reason;
  }
}

export function failLoud(message, exit = 2, reason = null) {
  throw new AttributionError(message, exit, reason);
}

export function canonicalJson(value) {
  if (value === null || typeof value !== 'object') return JSON.stringify(value);
  if (Array.isArray(value)) return `[${value.map(canonicalJson).join(',')}]`;
  const keys = Object.keys(value).sort((a, b) =>
    Buffer.compare(Buffer.from(a, 'utf8'), Buffer.from(b, 'utf8')));
  return `{${keys.map((k) => `${JSON.stringify(k)}:${canonicalJson(value[k])}`).join(',')}}`;
}

export function compareUtf8(a, b) {
  return Buffer.compare(Buffer.from(String(a), 'utf8'), Buffer.from(String(b), 'utf8'));
}

export function sha256(text) {
  return createHash('sha256').update(text, 'utf8').digest('hex');
}

/** Minimal deterministic YAML subset: flat `key: scalar|flow-array` lines only. */
export function parseFlatYaml(text, label = 'yaml') {
  const result = {};
  const lines = String(text).split(/\r?\n/);
  for (let i = 0; i < lines.length; i++) {
    const raw = lines[i];
    if (!raw.trim() || raw.trimStart().startsWith('#')) continue;
    if (/^\s/.test(raw)) failLoud(`${label}:${i + 1}: nested YAML is outside the flat subset`);
    const m = /^([A-Za-z_][A-Za-z0-9_]*):(?:\s+(.*))?$/.exec(raw);
    if (!m) failLoud(`${label}:${i + 1}: invalid flat YAML line`);
    const key = m[1];
    if (Object.prototype.hasOwnProperty.call(result, key)) failLoud(`${label}:${i + 1}: duplicate key ${key}`);
    const value = (m[2] ?? '').trim();
    if (!value) failLoud(`${label}:${i + 1}: missing value for ${key}`);
    if (value.startsWith('[')) {
      if (!value.endsWith(']')) failLoud(`${label}:${i + 1}: unterminated flow array`);
      const inner = value.slice(1, -1).trim();
      if (!inner) { result[key] = []; continue; }
      const parts = [];
      let cur = '';
      let quote = null;
      for (let j = 0; j < inner.length; j++) {
        const c = inner[j];
        if (quote) {
          if (c === '\\' && j + 1 < inner.length) { cur += c + inner[++j]; continue; }
          if (c === quote) quote = null;
          cur += c;
        } else if (c === '"' || c === "'") {
          quote = c;
          cur += c;
        } else if (c === ',') {
          parts.push(cur.trim());
          cur = '';
        } else cur += c;
      }
      if (quote) failLoud(`${label}:${i + 1}: unterminated quoted scalar`);
      parts.push(cur.trim());
      result[key] = parts.map((p) => parseScalar(p, `${label}:${i + 1}`));
    } else {
      result[key] = parseScalar(value, `${label}:${i + 1}`);
    }
  }
  return result;
}

function parseScalar(raw, label) {
  if (raw === 'true') return true;
  if (raw === 'false') return false;
  if (raw === 'null') return null;
  if ((raw.startsWith('"') && raw.endsWith('"')) || (raw.startsWith("'") && raw.endsWith("'"))) {
    try {
      return raw.startsWith('"') ? JSON.parse(raw) : raw.slice(1, -1).replace(/''/g, "'");
    } catch {
      failLoud(`${label}: invalid quoted scalar ${raw}`);
    }
  }
  if (/^-?\d+$/.test(raw)) return Number(raw);
  return raw;
}

export function assertClosedKeys(value, keys, label, reason = 'E_PROFILE_SCHEMA') {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    failLoud(`${label}: expected object`, 2, reason);
  }
  const allowed = new Set(keys);
  const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(value, k));
  const extra = Object.keys(value).filter((k) => !allowed.has(k));
  if (missing.length || extra.length) {
    failLoud(`${label}: closed-key violation missing=[${missing.join(', ')}] extra=[${extra.join(', ')}]`,
      2, reason);
  }
  return value;
}

function isStringArray(v) {
  return Array.isArray(v) && v.every((x) => typeof x === 'string' && x.length > 0);
}

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  const segments = abs.split(path.sep).filter(Boolean);
  return segments.includes('analyzed');
}

export function assertOutPath(out) {
  if (out && isUnderAnalyzed(out)) {
    failLoud(`--out refuses protected data plane analyzed/: ${out}`, 2, 'E_OUT_PROTECTED');
  }
}

function within(root, target) {
  const rel = path.relative(path.resolve(root), path.resolve(target));
  return rel === '' || (!rel.startsWith('..') && !path.isAbsolute(rel));
}

/**
 * Machine-authoritative profile reload and closed-key validation.
 * `allowedRoots` optionally confines every declared profile root (for isolation tests).
 */
export function resolveProfile(project, { profilesDir = DEFAULT_PROFILES_DIR, allowedRoots = null } = {}) {
  if (typeof project !== 'string' || !PROJECT_RE.test(project)) {
    failLoud(`resolveProfile: invalid project short name ${JSON.stringify(project)}`, 2, 'E_UNKNOWN_PROJECT');
  }
  const file = path.join(profilesDir, `${project}.profile.yaml`);
  if (!fs.existsSync(file)) {
    failLoud(`resolveProfile: unknown project ${project} (missing ${file})`, 2, 'E_UNKNOWN_PROJECT');
  }
  let raw;
  try {
    raw = parseFlatYaml(fs.readFileSync(file, 'utf8'), file);
  } catch (e) {
    failLoud(`resolveProfile: ${e.message}`, 2, 'E_PROFILE_SCHEMA');
  }
  assertClosedKeys(raw, PROFILE_KEYS, `profile/${project}`);
  if (raw.schema !== PROFILE_SCHEMA) failLoud(`profile/${project}: schema must be ${PROFILE_SCHEMA}`, 2, 'E_PROFILE_SCHEMA');
  if (raw.project !== project) failLoud(`profile/${project}: project field mismatch ${raw.project}`, 2, 'E_PROFILE_SCHEMA');
  if (typeof raw.displayName !== 'string' || !raw.displayName.trim()) {
    failLoud(`profile/${project}: displayName must be non-empty string`, 2, 'E_PROFILE_SCHEMA');
  }
  if (typeof raw.readonly !== 'boolean') {
    failLoud(`profile/${project}: readonly must be boolean`, 2, 'E_PROFILE_SCHEMA');
  }
  if (project === 'erp' && raw.readonly !== true) {
    failLoud('profile/erp: readonly must be true', 2, 'E_PROFILE_SCHEMA');
  }
  if (!isStringArray(raw.allowedRoots) || !raw.allowedRoots.length) {
    failLoud(`profile/${project}: allowedRoots must be non-empty string array`, 2, 'E_PROFILE_SCHEMA');
  }
  if (!isStringArray(raw.dataPlanes) || !raw.dataPlanes.length) {
    failLoud(`profile/${project}: dataPlanes must be non-empty string array`, 2, 'E_PROFILE_SCHEMA');
  }
  if (!isStringArray(raw.anchors) || !raw.anchors.length) {
    failLoud(`profile/${project}: anchors must be non-empty string array`, 2, 'E_PROFILE_SCHEMA');
  }
  if (!Array.isArray(raw.semanticContracts) || !raw.semanticContracts.every((x) => typeof x === 'string' && x.length > 0)) {
    failLoud(`profile/${project}: semanticContracts must be string array`, 2, 'E_PROFILE_SCHEMA');
  }
  const roots = raw.allowedRoots.map((r) => {
    if (!path.isAbsolute(r)) failLoud(`profile/${project}: allowedRoots entry must be absolute: ${r}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    if (!fs.existsSync(r)) failLoud(`profile/${project}: allowedRoots entry does not exist: ${r}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    const norm = path.resolve(r);
    if (allowedRoots && !allowedRoots.some((ar) => within(ar, norm))) {
      failLoud(`profile/${project}: root out of bounds: ${norm}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    }
    return norm;
  });
  for (const dp of raw.dataPlanes) {
    if (path.isAbsolute(dp)) failLoud(`profile/${project}: dataPlanes must be relative: ${dp}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    const resolved = roots.map((r) => path.resolve(r, dp));
    if (!roots.some((r) => within(r, resolved[roots.indexOf(r)])) || !resolved.some((p) => fs.existsSync(p))) {
      failLoud(`profile/${project}: dataPlane out of bounds or missing: ${dp}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    }
  }
  for (const a of raw.anchors) {
    if (path.isAbsolute(a)) failLoud(`profile/${project}: anchors must be relative: ${a}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    if (!roots.some((r) => within(r, path.resolve(r, a)) && fs.existsSync(path.resolve(r, a)))) {
      failLoud(`profile/${project}: anchor out of bounds or missing: ${a}`, 2, 'E_OUT_OF_BOUNDS_ROOT');
    }
  }
  return {
    schema: raw.schema,
    project: raw.project,
    displayName: raw.displayName,
    allowedRoots: roots,
    dataPlanes: raw.dataPlanes,
    anchors: raw.anchors,
    semanticContracts: raw.semanticContracts,
    readonly: raw.readonly,
    source: file,
  };
}

export function parseAnchor(anchor) {
  if (typeof anchor !== 'string') return null;
  const idx = anchor.indexOf(':');
  if (idx <= 0) return null;
  const proj = anchor.slice(0, idx);
  const rel = anchor.slice(idx + 1);
  if (!PROJECT_RE.test(proj) || !rel || path.isAbsolute(rel) || rel.split('/').includes('..')) return null;
  return { project: proj, path: rel };
}

export function resolveAnchorFile(profile, rel) {
  for (const root of profile.allowedRoots) {
    const candidate = path.resolve(root, rel);
    if (within(root, candidate) && fs.existsSync(candidate)) return candidate;
  }
  return null;
}

/** Assert `<project>:<anchor>` attribution and in-root existence; returns parsed anchor or throws. */
export function assertAttribution(anchor, expectedProject, { profilesDir = DEFAULT_PROFILES_DIR, allowedRoots = null } = {}) {
  const parsed = parseAnchor(anchor);
  if (!parsed) {
    failLoud(`assertAttribution: anchor must use <project>:<path>: ${JSON.stringify(anchor)}`, 2, 'E_ANCHOR_ATTRIBUTION');
  }
  if (parsed.project !== expectedProject) {
    failLoud(`assertAttribution: cross-project anchor ${parsed.project}:${parsed.path} against ${expectedProject}`,
      1, 'E_CROSS_PROJECT_UNCONTRACTED');
  }
  const profile = resolveProfile(parsed.project, { profilesDir, allowedRoots });
  if (!resolveAnchorFile(profile, parsed.path)) {
    failLoud(`assertAttribution: anchor not found within profile roots: ${anchor}`, 2, 'E_ANCHOR_ATTRIBUTION');
  }
  return { ...parsed, profile };
}

/** Validate semantic-contract-v1 closed keys and semantics; throws exit 2 on schema violation. */
export function assertContractSchema(contract) {
  assertClosedKeys(contract, SEMANTIC_CONTRACT_KEYS, 'semantic-contract-v1', 'E_CONTRACT_SCHEMA');
  if (contract.schema !== 'semantic-contract-v1') {
    failLoud('semantic-contract-v1: schema constant mismatch', 2, 'E_CONTRACT_SCHEMA');
  }
  if (typeof contract.from !== 'string' || !PROJECT_RE.test(contract.from)
    || typeof contract.to !== 'string' || !PROJECT_RE.test(contract.to)
    || contract.from === contract.to) {
    failLoud('semantic-contract-v1: from/to must be distinct project short names', 2, 'E_CONTRACT_SCHEMA');
  }
  assertClosedKeys(contract.allowedCrossings, CROSSING_KEYS, 'semantic-contract-v1/allowedCrossings', 'E_CONTRACT_SCHEMA');
  if (typeof contract.allowedCrossings.anchor !== 'string' || !contract.allowedCrossings.anchor.length) {
    failLoud('semantic-contract-v1: allowedCrossings.anchor must be non-empty string', 2, 'E_CONTRACT_SCHEMA');
  }
  if (!Array.isArray(contract.allowedCrossings.fields)
    || !contract.allowedCrossings.fields.every((x) => typeof x === 'string')
    || !Array.isArray(contract.allowedCrossings.symbols)
    || !contract.allowedCrossings.symbols.every((x) => typeof x === 'string')) {
    failLoud('semantic-contract-v1: allowedCrossings.fields/symbols must be string arrays', 2, 'E_CONTRACT_SCHEMA');
  }
  if (!EPISTEMIC.includes(contract.epistemic)) {
    failLoud(`semantic-contract-v1: illegal epistemic ${JSON.stringify(contract.epistemic)}`, 2, 'E_CONTRACT_SCHEMA');
  }
  if (typeof contract.reason !== 'string' || !contract.reason.trim()) {
    failLoud('semantic-contract-v1: reason must be non-empty string', 2, 'E_CONTRACT_SCHEMA');
  }
  return contract;
}

/**
 * Only a valid semantic-contract-v1 between `from` and `to` covering `operation` (the anchor)
 * permits a cross-project reference; both profiles must exist.
 */
export function assertCrossProject(from, to, contract, operation, { profilesDir = DEFAULT_PROFILES_DIR, allowedRoots = null } = {}) {
  assertContractSchema(contract);
  if (contract.from !== from || contract.to !== to) {
    failLoud(`assertCrossProject: contract endpoints ${contract.from}->${contract.to} do not match ${from}->${to}`,
      1, 'E_CROSS_PROJECT_UNCONTRACTED');
  }
  if (operation !== contract.allowedCrossings.anchor) {
    failLoud(`assertCrossProject: operation ${operation} not in allowedCrossings`,
      1, 'E_CROSS_PROJECT_UNCONTRACTED');
  }
  resolveProfile(from, { profilesDir, allowedRoots });
  resolveProfile(to, { profilesDir, allowedRoots });
  return contract;
}

function makeReport({ project, anchor, targetProject, contract, reasons, summary }) {
  const input = { schema: CHECK_SCHEMA, project, anchor, targetProject, contract };
  const runId = `pa-${sha256(canonicalJson(input)).slice(0, 16)}`;
  const uniqueReasons = [...new Set(reasons)].sort(compareUtf8);
  for (const r of uniqueReasons) {
    if (!REASON_SET.has(r)) failLoud(`unknown reason code: ${r}`);
  }
  const report = {
    schema: CHECK_SCHEMA,
    runId,
    project,
    anchor,
    targetProject,
    contract,
    allowed: uniqueReasons.length === 0,
    reasons: uniqueReasons,
    summary,
  };
  assertClosedKeys(report, REPORT_TOP_KEYS, CHECK_SCHEMA);
  assertClosedKeys(report.summary, SUMMARY_KEYS, `${CHECK_SCHEMA}/summary`);
  return report;
}

function parseArgs(argv) {
  const opts = {
    project: null, anchor: null, targetProject: null, contract: null, strict: false, out: null,
  };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--project' || a === '--anchor' || a === '--target-project' || a === '--contract' || a === '--out') {
      const val = argv[++i];
      if (val === undefined || val.startsWith('--')) failLoud(`usage: missing value for ${a}`);
      const key = a.slice(2).replace(/-([a-z])/g, (_, c) => c.toUpperCase());
      opts[key] = val;
    } else failLoud(`usage: unknown argument ${a}`);
  }
  if (!opts.project) failLoud('usage: --project <short> is mandatory as the first step');
  assertOutPath(opts.out);
  return opts;
}

export function evaluateCheck(opts, { profilesDir = DEFAULT_PROFILES_DIR, allowedRoots = null } = {}) {
  assertOutPath(opts.out);
  const reasons = [];
  let profileLoaded = false;
  let anchorChecked = false;
  let contractChecked = false;
  let contractObj = null;
  const anchor = opts.anchor ?? null;
  const targetProject = opts.targetProject ?? null;

  // --project is mandatory first step; unknown project is a hard error (exit 2).
  const profile = resolveProfile(opts.project, { profilesDir, allowedRoots });
  profileLoaded = true;

  if (opts.contract) {
    if (!fs.existsSync(opts.contract)) failLoud(`missing contract file: ${opts.contract}`, 2, 'E_CONTRACT_SCHEMA');
    try {
      contractObj = JSON.parse(fs.readFileSync(opts.contract, 'utf8'));
    } catch (e) {
      failLoud(`invalid contract JSON: ${e.message}`, 2, 'E_CONTRACT_SCHEMA');
    }
    assertContractSchema(contractObj);
    contractChecked = true;
  }

  if (anchor !== null) {
    const parsed = parseAnchor(anchor);
    if (!parsed) {
      reasons.push('E_ANCHOR_ATTRIBUTION');
    } else if (parsed.project !== opts.project) {
      // Cross-project attribution requires both profiles and a matching semantic-contract-v1.
      try {
        resolveProfile(parsed.project, { profilesDir, allowedRoots });
      } catch (e) {
        reasons.push(e.reason && REASON_SET.has(e.reason) ? e.reason : 'E_UNKNOWN_PROJECT');
      }
      const allowedByContract = contractObj
        && contractObj.from === opts.project
        && contractObj.to === parsed.project
        && contractObj.allowedCrossings.anchor === anchor;
      if (!allowedByContract) reasons.push('E_CROSS_PROJECT_UNCONTRACTED');
      else if (resolveAnchorFile(resolveProfile(parsed.project, { profilesDir, allowedRoots }), parsed.path)) {
        anchorChecked = true;
      } else reasons.push('E_ANCHOR_ATTRIBUTION');
    } else {
      if (!resolveAnchorFile(profile, parsed.path)) {
        reasons.push('E_ANCHOR_ATTRIBUTION');
      } else anchorChecked = true;
    }
  }
  if (contractObj && targetProject) {
    if (contractObj.to !== targetProject || contractObj.from !== opts.project) {
      reasons.push('E_CROSS_PROJECT_UNCONTRACTED');
    }
  }
  return makeReport({
    project: opts.project, anchor, targetProject, contract: contractObj, reasons,
    summary: { profileLoaded, anchorChecked, contractChecked },
  });
}

export async function main(argv = process.argv.slice(2)) {
  const [verb, ...rest] = argv;
  if (verb !== 'check') failLoud('usage: node tools/project-profile.mjs check --project <short> [...]');
  const opts = parseArgs(rest);
  const report = evaluateCheck(opts);
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
  }
  if (!report.allowed && opts.strict) {
    process.stderr.write(`${CHECK_SCHEMA} ${report.runId}: strict gate refused (${report.reasons.join(', ')})\n`);
    return 1;
  }
  process.stdout.write(text);
  return 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    if (e instanceof AttributionError) {
      process.stderr.write(`project-profile: ${e.message}\n`);
      process.exitCode = e.exit;
    } else {
      process.stderr.write(`project-profile: ${e.stack ?? e.message}\n`);
      process.exitCode = 2;
    }
  }
}
