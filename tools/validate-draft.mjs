#!/usr/bin/env node
// tools/validate-draft.mjs — deterministic mechanical gate for AI-drafted semantic claims.
//
// Authority: docs/skills/semantic-model/ai-draft-failure-modes.md
// WI3 dependency: tools/semantic-core/validate.mjs (E_ILLEGAL_CONSTRAINT).
// No timestamps, no model calls, no host evaluation, no writes under analyzed/.

import fs from 'node:fs';
import path from 'node:path';
import { createHash } from 'node:crypto';
import { pathToFileURL } from 'node:url';
import { validateInput as validateSemanticInput } from './semantic-core/validate.mjs';

export const INPUT_SCHEMA = 'draft-validation-input-v1';
export const REPORT_SCHEMA = 'draft-gate-v1';
export const INPUT_TOP_KEYS = Object.freeze(['schema', 'draft', 'declarations', 'evidence']);
export const DRAFT_KEYS = Object.freeze([
  'claim', 'quantifier', 'money', 'configKey', 'proposedBy', 'signoff', 'trustStamp', 'constraints',
]);
export const DECLARATIONS_KEYS = Object.freeze(['fields', 'quantifiers', 'configKeys', 'budgetSignals']);
export const EVIDENCE_KEYS = Object.freeze(['surface', 'ref', 'epistemic', 'minimal']);
export const REPORT_KEYS = Object.freeze(['schema', 'runId', 'accepted', 'errors', 'trustStamp', 'summary']);
export const ERROR_KEYS = Object.freeze(['path', 'code', 'message']);
export const SUMMARY_KEYS = Object.freeze(['totalErrors', 'byCode']);

export const EPISTEMIC_CLASSES = Object.freeze(['proved', 'measured', 'heuristic', 'judged']);
export const QUANTIFIER_KEYS = Object.freeze(['forAll', 'exists', 'count']);
export const ROUNDING_MODES = Object.freeze(['half-up', 'floor', 'ceil']);
export const PROPOSED_BY = Object.freeze(['ai', 'human', 'tool']);

/** Closed eight-code universe, 1:1 with the eight detection predicates. */
export const ERROR_CODES = Object.freeze([
  'E_HALLUCINATED_FIELD',
  'E_WRONG_QUANTIFIER',
  'E_BUDGET_AS_PROOF',
  'E_MISSING_EVIDENCE',
  'E_MONEY_ROUNDING',
  'E_CONFIG_AS_BEHAVIOR',
  'E_ILLEGAL_CONSTRAINT',
  'E_AI_SELF_APPROVAL',
]);

export class DraftGateUsageError extends Error {
  constructor(message, code = 'E_USAGE') {
    super(message);
    this.name = 'DraftGateUsageError';
    this.code = code;
    this.exit = 2;
  }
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

export function runIdFor(input) {
  return `dg-${sha256(canonicalJson(input)).slice(0, 16)}`;
}

function assertClosedKeys(obj, keys, where, required = keys) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new DraftGateUsageError(`${where} must be an object`);
  }
  for (const k of Object.keys(obj)) {
    if (!keys.includes(k)) throw new DraftGateUsageError(`unknown key ${where}.${k}`);
  }
  for (const k of required) {
    if (!Object.prototype.hasOwnProperty.call(obj, k)) {
      throw new DraftGateUsageError(`missing key ${where}.${k}`);
    }
  }
}

export function assertInputContract(input) {
  assertClosedKeys(input, INPUT_TOP_KEYS, '$');
  if (input.schema !== INPUT_SCHEMA) {
    throw new DraftGateUsageError(`$.schema must be "${INPUT_SCHEMA}"`);
  }
  assertClosedKeys(input.draft, DRAFT_KEYS, 'draft', ['claim', 'proposedBy']);
  assertClosedKeys(input.declarations, DECLARATIONS_KEYS, 'declarations');
  if (!Array.isArray(input.evidence)) throw new DraftGateUsageError('evidence must be an array');
  if (typeof input.draft.claim !== 'string') throw new DraftGateUsageError('draft.claim must be a string');
  if (!PROPOSED_BY.includes(input.draft.proposedBy)) {
    throw new DraftGateUsageError('draft.proposedBy must be one of ai|human|tool');
  }
  const { fields, quantifiers, configKeys, budgetSignals } = input.declarations;
  if (!Array.isArray(fields) || !fields.every((f) => typeof f === 'string' && /^[A-Za-z_][A-Za-z0-9_]*$/.test(f))) {
    throw new DraftGateUsageError('declarations.fields must be an array of identifier strings');
  }
  if (!quantifiers || typeof quantifiers !== 'object' || Array.isArray(quantifiers)) {
    throw new DraftGateUsageError('declarations.quantifiers must be an object');
  }
  for (const q of Object.keys(quantifiers)) {
    if (!QUANTIFIER_KEYS.includes(q) || !Array.isArray(quantifiers[q])) {
      throw new DraftGateUsageError(`declarations.quantifiers.${q} is not an allowed quantifier domain`);
    }
  }
  if (!Array.isArray(configKeys) || !configKeys.every((k) => typeof k === 'string')) {
    throw new DraftGateUsageError('declarations.configKeys must be an array of strings');
  }
  if (!Array.isArray(budgetSignals) || !budgetSignals.every((s) => typeof s === 'string')) {
    throw new DraftGateUsageError('declarations.budgetSignals must be an array of strings');
  }
  for (let i = 0; i < input.evidence.length; i++) {
    const e = input.evidence[i];
    assertClosedKeys(e, EVIDENCE_KEYS, `evidence[${i}]`);
    if (typeof e.surface !== 'string') throw new DraftGateUsageError(`evidence[${i}].surface must be a string`);
    if (!EPISTEMIC_CLASSES.includes(e.epistemic)) {
      throw new DraftGateUsageError(`evidence[${i}].epistemic is outside the closed four-class set`);
    }
    if (typeof e.minimal !== 'boolean') throw new DraftGateUsageError(`evidence[${i}].minimal must be a boolean`);
  }
  if (input.draft.constraints !== undefined && !Array.isArray(input.draft.constraints)) {
    throw new DraftGateUsageError('draft.constraints must be an array when present');
  }
  return input;
}

/** AI-written signoff/trustStamp are erased before any draft inspection or output. */
export function eraseAiSelfApproval(draft) {
  const out = {};
  for (const [k, v] of Object.entries(draft)) {
    if (k === 'signoff' || k === 'trustStamp') continue;
    out[k] = v;
  }
  return out;
}

function isPathRef(ref) {
  if (typeof ref !== 'string') return false;
  const t = ref.trim();
  if (t.length === 0 || t !== ref) return false;
  if (/[\0\r\n\t]/.test(t)) return false;
  return t.includes('/') || t.includes('.');
}

const CLAIM_NON_FIELD_TOKENS = new Set([
  'true', 'false', 'and', 'or', 'not', 'all', 'any', 'none', 'no', 'if', 'then',
  'must', 'shall', 'every', 'some', 'exists', 'forAll', 'count', 'null', 'NaN',
]);

/** Extract ASCII identifier tokens from a claim, excluding dotted enum literals and connectives. */
export function claimIdentifiers(claim) {
  const ids = new Set();
  const re = /[A-Za-z_][A-Za-z0-9_]*/g;
  let m;
  while ((m = re.exec(claim)) !== null) {
    const before = m.index > 0 ? claim[m.index - 1] : '';
    const after = m.index + m[0].length < claim.length ? claim[m.index + m[0].length] : '';
    if (before === '.' || after === '.') continue;
    if (CLAIM_NON_FIELD_TOKENS.has(m[0])) continue;
    ids.add(m[0]);
  }
  return [...ids].sort(compareUtf8);
}

/** Structural keys whose values denote field names in WI3 constraint objects. */
const WI3_FIELD_ROLES = Object.freeze(['target', 'antecedent', 'source', 'stateField']);
const WI3_FIELD_ARRAY_ROLES = Object.freeze(['scope', 'inputs']);

function constraintFieldNames(c) {
  const names = [];
  if (!c || typeof c !== 'object' || Array.isArray(c)) return names;
  for (const role of WI3_FIELD_ROLES) {
    if (typeof c[role] === 'string') names.push(c[role]);
  }
  for (const role of WI3_FIELD_ARRAY_ROLES) {
    if (Array.isArray(c[role])) {
      for (const v of c[role]) if (typeof v === 'string') names.push(v);
    }
  }
  if (typeof c.expr === 'string') names.push(...claimIdentifiers(c.expr));
  return names;
}

/** Project declared fields into a neutral WI3 domain without guessing per-field types. */
function wi3Projection(declaredFields) {
  return {
    schema: 'semantic-input-v1',
    enums: {},
    fields: Object.fromEntries(declaredFields.map((f) => [f, 'boolean'])),
    constraints: [],
  };
}

/** Call WI3 tools/semantic-core/validate.mjs on draft.constraints; returns WI3 errors. */
export function callWi3Validate(constraints, declaredFields) {
  const doc = wi3Projection(declaredFields);
  doc.constraints = constraints;
  try {
    return validateSemanticInput(doc).errors;
  } catch (e) {
    return [{ path: 'draft.constraints', code: 'E_STRUCTURE', message: String(e.message ?? e) }];
  }
}

function addError(errors, path, code, message) {
  if (!ERROR_CODES.includes(code)) throw new Error(`unknown draft gate error code ${code}`);
  errors.push({ path, code, message });
}

/** Evaluate the eight detection predicates on a validated draft-validation-input-v1 document. */
export function validateDraft(input) {
  assertInputContract(input);
  const runId = runIdFor(input);
  const draft = eraseAiSelfApproval(input.draft);
  const { fields, quantifiers, configKeys, budgetSignals } = input.declarations;
  const evidence = input.evidence;
  const errors = [];
  const fieldSet = new Set(fields);
  const configSet = new Set(configKeys);

  // 1. E_HALLUCINATED_FIELD — claim and constraints reference undeclared fields.
  for (const id of claimIdentifiers(draft.claim)) {
    if (!fieldSet.has(id) && !configSet.has(id)
      && !Object.prototype.hasOwnProperty.call(quantifiers, id)) {
      addError(errors, `draft.claim:${id}`, 'E_HALLUCINATED_FIELD',
        `claim references undeclared field "${id}"`);
    }
  }
  const constraints = draft.constraints ?? [];
  for (let i = 0; i < constraints.length; i++) {
    for (const name of constraintFieldNames(constraints[i])) {
      if (name !== 'true' && name !== 'false' && !fieldSet.has(name)) {
        addError(errors, `draft.constraints[${i}]:${name}`, 'E_HALLUCINATED_FIELD',
          `constraint references undeclared field "${name}"`);
      }
    }
  }

  // 2. E_WRONG_QUANTIFIER — quantifier key or value outside declared domain.
  if (draft.quantifier !== undefined && draft.quantifier !== null) {
    const entries = typeof draft.quantifier === 'string'
      ? [[draft.quantifier, undefined]]
      : (draft.quantifier && typeof draft.quantifier === 'object' && !Array.isArray(draft.quantifier)
        ? Object.entries(draft.quantifier)
        : [['<invalid>', undefined]]);
    for (const [q, value] of entries) {
      if (!Object.prototype.hasOwnProperty.call(quantifiers, q)) {
        addError(errors, `draft.quantifier.${q}`, 'E_WRONG_QUANTIFIER',
          `quantifier "${q}" is not in declarations.quantifiers`);
        continue;
      }
      if (value !== undefined && !quantifiers[q].some((allowed) => canonicalJson(allowed) === canonicalJson(value))) {
        addError(errors, `draft.quantifier.${q}`, 'E_WRONG_QUANTIFIER',
          `quantifier value ${canonicalJson(value)} is outside declarations.quantifiers.${q}`);
      }
    }
  }

  // 3. E_BUDGET_AS_PROOF — budget signal requires a proved evidence item.
  const hitSignal = budgetSignals.find((s) => s.length > 0 && draft.claim.toLowerCase().includes(s.toLowerCase()));
  if (hitSignal !== undefined) {
    const hasProof = evidence.some((e) => e.epistemic === 'proved' && e.minimal === true && isPathRef(e.ref));
    if (!hasProof) {
      addError(errors, 'draft.claim', 'E_BUDGET_AS_PROOF',
        `budget signal "${hitSignal}" requires minimal proved evidence`);
    }
  }

  // 4. E_MISSING_EVIDENCE — empty, no minimal item, or bad ref.
  if (evidence.length === 0) {
    addError(errors, 'evidence', 'E_MISSING_EVIDENCE', 'evidence must contain a minimal item with a path ref');
  } else {
    for (let i = 0; i < evidence.length; i++) {
      if (!isPathRef(evidence[i].ref)) {
        addError(errors, `evidence[${i}].ref`, 'E_MISSING_EVIDENCE',
          'evidence.ref must be a non-empty path string');
      }
    }
    if (!evidence.some((e) => e.minimal === true)) {
      addError(errors, 'evidence', 'E_MISSING_EVIDENCE', 'evidence requires at least one minimal: true item');
    }
  }

  // 5. E_MONEY_ROUNDING — >2 decimals or rounding outside half-up|floor|ceil.
  if (draft.money !== undefined && draft.money !== null) {
    const money = draft.money;
    const amount = money && typeof money === 'object' ? money.amount : money;
    const rounding = money && typeof money === 'object' ? money.rounding : undefined;
    const amountText = typeof amount === 'number' && Number.isFinite(amount) ? String(amount)
      : (typeof amount === 'string' ? amount : null);
    if (amountText === null || !/^-?(?:0|[1-9][0-9]*)(?:\.[0-9]+)?$/.test(amountText)) {
      addError(errors, 'draft.money.amount', 'E_MONEY_ROUNDING', 'money amount must be a decimal literal');
    } else {
      const frac = amountText.split('.')[1] ?? '';
      if (frac.length > 2) {
        addError(errors, 'draft.money.amount', 'E_MONEY_ROUNDING',
          `money amount has ${frac.length} decimal places (maximum 2)`);
      }
    }
    if (!ROUNDING_MODES.includes(rounding)) {
      addError(errors, 'draft.money.rounding', 'E_MONEY_ROUNDING',
        `rounding mode must be one of ${ROUNDING_MODES.join('|')}`);
    }
  }

  // 6. E_CONFIG_AS_BEHAVIOR — undeclared configKey or existence-as-behavior assertion.
  if (draft.configKey !== undefined && draft.configKey !== null && draft.configKey !== '') {
    if (!configSet.has(draft.configKey)) {
      addError(errors, 'draft.configKey', 'E_CONFIG_AS_BEHAVIOR',
        `configKey "${String(draft.configKey)}" is not in declarations.configKeys`);
    }
  }
  const BEHAVIOR_CLAIM = /(?:存在|启用|开启|生效|自动|保证|因此|运行时|enable[sd]?|activat\w*|guarantee\w*|therefore|assert\w*|implies|runtime)/i;
  for (const key of configKeys) {
    if (key.length > 0 && draft.claim.includes(key) && BEHAVIOR_CLAIM.test(draft.claim)) {
      addError(errors, 'draft.claim', 'E_CONFIG_AS_BEHAVIOR',
        `claim asserts runtime behavior from existence of configKey "${key}"`);
      break;
    }
  }

  // 7. E_ILLEGAL_CONSTRAINT — WI3 tools/semantic-core/validate.mjs closed-kind/same-type check.
  if (constraints.length > 0) {
    const wi3Errors = callWi3Validate(constraints, fields);
    for (const e of wi3Errors) {
      const mappedPath = e.path === '$' || e.path === '$.constraints'
        ? 'draft.constraints'
        : `draft.${e.path}`;
      addError(errors, mappedPath, 'E_ILLEGAL_CONSTRAINT',
        `WI3 validation rejected constraint: ${e.code} at ${e.path}: ${e.message}`);
    }
  }

  // 8. E_AI_SELF_APPROVAL — checked on the raw draft before erasure.
  if (input.draft.signoff === 'approved') {
    addError(errors, 'draft.signoff', 'E_AI_SELF_APPROVAL', 'AI never writes signoff "approved"');
  }
  if (input.draft.trustStamp !== undefined && input.draft.trustStamp !== null) {
    addError(errors, 'draft.trustStamp', 'E_AI_SELF_APPROVAL', 'AI never writes trustStamp');
  }

  // Deterministic ordering: (path, code, message) UTF-8 byte order.
  errors.sort((a, b) => compareUtf8(a.path, b.path)
    || compareUtf8(a.code, b.code)
    || compareUtf8(a.message, b.message));
  const byCode = {};
  for (const code of [...new Set(errors.map((e) => e.code))].sort(compareUtf8)) {
    byCode[code] = errors.filter((e) => e.code === code).length;
  }
  const accepted = errors.length === 0;
  return {
    schema: REPORT_SCHEMA,
    runId,
    accepted,
    errors,
    trustStamp: accepted ? `validate-draft.mjs:${runId}` : null,
    summary: { totalErrors: errors.length, byCode },
  };
}

export function serializeGateReport(report) {
  const byCode = {};
  for (const k of Object.keys(report.summary.byCode).sort(compareUtf8)) byCode[k] = report.summary.byCode[k];
  const ordered = {
    schema: report.schema,
    runId: report.runId,
    accepted: report.accepted,
    errors: report.errors.map((e) => ({ path: e.path, code: e.code, message: e.message })),
    trustStamp: report.trustStamp,
    summary: { totalErrors: report.summary.totalErrors, byCode },
  };
  assertClosedKeys(ordered, REPORT_KEYS, 'report');
  for (const e of ordered.errors) assertClosedKeys(e, ERROR_KEYS, 'error');
  assertClosedKeys(ordered.summary, SUMMARY_KEYS, 'summary');
  return `${JSON.stringify(ordered, null, 2)}\n`;
}

export function isUnderAnalyzed(target) {
  const abs = path.resolve(target);
  return abs.split(path.sep).filter(Boolean).includes('analyzed');
}

export function assertOutPath(out) {
  if (out && isUnderAnalyzed(out)) {
    throw new DraftGateUsageError(`--out refuses protected data plane analyzed/: ${out}`, 'E_OUT_PROTECTED');
  }
}

export function parseArgs(argv) {
  const opts = { input: null, strict: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') opts.strict = true;
    else if (a === '--input' || a === '--out') {
      const v = argv[++i];
      if (v === undefined) throw new DraftGateUsageError(`missing value for ${a}`);
      opts[a.slice(2)] = v;
    } else throw new DraftGateUsageError(`unknown argument: ${a}`);
  }
  if (!opts.input) throw new DraftGateUsageError('missing required --input <json>');
  assertOutPath(opts.out);
  return opts;
}

export async function main(argv = process.argv.slice(2)) {
  const opts = parseArgs(argv);
  if (!fs.existsSync(opts.input) || !fs.statSync(opts.input).isFile()) {
    throw new DraftGateUsageError(`missing required input file: ${opts.input}`);
  }
  let raw;
  try {
    raw = JSON.parse(fs.readFileSync(opts.input, 'utf8'));
  } catch (e) {
    throw new DraftGateUsageError(`invalid JSON input: ${e.message}`);
  }
  const report = validateDraft(raw);
  const text = serializeGateReport(report);
  const summaryLine = `${report.schema} ${report.runId} accepted=${report.accepted} errors=${report.summary.totalErrors} trustStamp=${report.trustStamp}`;
  if (opts.out) {
    assertOutPath(opts.out);
    fs.mkdirSync(path.dirname(path.resolve(opts.out)), { recursive: true });
    fs.writeFileSync(opts.out, text, 'utf8');
    process.stdout.write(`${summaryLine}\n`);
  } else process.stdout.write(text);
  return opts.strict && !report.accepted ? 1 : 0;
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  try {
    process.exitCode = await main();
  } catch (e) {
    process.stderr.write(`validate-draft: ${canonicalJson({ code: e.code ?? 'E_USAGE', message: e.message })}\n`);
    process.exitCode = e instanceof DraftGateUsageError ? 2 : 2;
  }
}
