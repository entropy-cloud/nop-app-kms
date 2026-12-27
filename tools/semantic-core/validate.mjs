import {
  SCHEMA,
  ERROR_CODES,
  IDENT_RE,
  RESERVED,
  SemanticError,
  canonicalJson,
  sha256,
  fail,
} from './lexer.mjs';
import { parseExpression } from './parser.mjs';
import {
  loadDeclarations,
  assertClosedKeys,
  assertNonEmptyString,
  assertLiteral,
  isEnumType,
  inferType,
  NUMERIC_TYPES,
} from './types.mjs';
import { buildConstraintIR, sortConstraints, sortErrors, serializeReport } from './ir.mjs';

export const REPORT_SCHEMA = 'semantic-validation-v1';
export const REPORT_KEYS = Object.freeze(['schema', 'runId', 'valid', 'constraints', 'errors', 'summary']);
export const CONSTRAINT_KEYS = Object.freeze(['id', 'kind', 'subject', 'exprHash', 'canonicalIR', 'exprType']);
export const ERROR_KEYS = Object.freeze(['path', 'code', 'message']);
export const SUMMARY_KEYS = Object.freeze(['total', 'accepted', 'rejected', 'errorCount', 'byKind']);
export const CONSTRAINT_KINDS = Object.freeze([
  'domain',
  'required',
  'conditional-requirement',
  'uniqueness',
  'inclusion-dependency',
  'invariant',
  'arithmetic-identity',
  'merge-policy',
  'lifecycle-claim',
  'coverage-disposition',
]);
export const MERGE_STRATEGIES = Object.freeze(['override', 'reject', 'union', 'intersect', 'last-write-wins']);
export const DISPOSITIONS = Object.freeze([
  'modeled',
  'exempt-out-of-scope',
  'exempt-legacy',
  'exempt-technical',
  'future',
  'unknown',
  'unmodeled',
]);

const STRUCTURAL_KEYS = Object.freeze({
  domain: ['target', 'allowed'],
  required: ['target'],
  'conditional-requirement': ['target', 'antecedent'],
  uniqueness: ['target', 'scope'],
  'inclusion-dependency': ['source', 'target', 'mapping'],
  invariant: ['scope'],
  'arithmetic-identity': ['target', 'inputs'],
  'merge-policy': ['target', 'strategy', 'actor'],
  'lifecycle-claim': ['entity', 'stateField', 'from', 'to', 'claim'],
  'coverage-disposition': ['surface', 'checkId', 'disposition', 'denominator'],
});

function fieldType(fields, name, path) {
  if (typeof name !== 'string' || !Object.prototype.hasOwnProperty.call(fields, name)) {
    fail('E_UNKNOWN_SYMBOL', path, `unknown field "${String(name)}"`);
  }
  return fields[name];
}

function requireDeclaredField(fields, name, path) {
  return fieldType(fields, name, path);
}

function validateStructural(kind, c, decl, p) {
  const { fields, enums } = decl;
  const keys = STRUCTURAL_KEYS[kind];
  assertClosedKeys(c, ['id', 'kind', 'subject', 'expr', ...keys], p, 'E_STRUCTURE');
  const s = {};
  switch (kind) {
    case 'domain': {
      const ty = requireDeclaredField(fields, c.target, `${p}.target`);
      if (!Array.isArray(c.allowed) || c.allowed.length === 0) {
        fail('E_STRUCTURE', `${p}.allowed`, 'allowed must be a non-empty array');
      }
      const seen = new Set();
      const allowed = c.allowed.map((v, i) => {
        const lit = assertLiteral(v, ty, `${p}.allowed[${i}]`, enums);
        const key = canonicalJson(lit);
        if (seen.has(key)) fail('E_DUPLICATE_DEFINITION', `${p}.allowed[${i}]`, `duplicate domain value ${key}`);
        seen.add(key);
        return lit;
      });
      s.target = c.target;
      s.allowed = allowed;
      break;
    }
    case 'required': {
      requireDeclaredField(fields, c.target, `${p}.target`);
      s.target = c.target;
      break;
    }
    case 'conditional-requirement': {
      requireDeclaredField(fields, c.target, `${p}.target`);
      const antTy = requireDeclaredField(fields, c.antecedent, `${p}.antecedent`);
      if (antTy !== 'boolean') {
        fail('E_TYPE_MISMATCH', `${p}.antecedent`, `antecedent must be boolean, got ${antTy}`);
      }
      if (c.antecedent === c.target) {
        fail('E_STRUCTURE', `${p}.antecedent`, 'antecedent must differ from target');
      }
      s.target = c.target;
      s.antecedent = c.antecedent;
      break;
    }
    case 'uniqueness': {
      const ty = requireDeclaredField(fields, c.target, `${p}.target`);
      if (!Array.isArray(c.scope)) fail('E_STRUCTURE', `${p}.scope`, 'scope must be an array');
      const seen = new Set();
      for (let i = 0; i < c.scope.length; i++) {
        const f = c.scope[i];
        requireDeclaredField(fields, f, `${p}.scope[${i}]`);
        if (f === c.target) fail('E_STRUCTURE', `${p}.scope[${i}]`, 'scope must not contain target');
        if (seen.has(f)) fail('E_DUPLICATE_DEFINITION', `${p}.scope[${i}]`, `duplicate scope field "${f}"`);
        seen.add(f);
      }
      s.target = c.target;
      s.scope = [...c.scope];
      break;
    }
    case 'inclusion-dependency': {
      const srcTy = requireDeclaredField(fields, c.source, `${p}.source`);
      const tgtTy = requireDeclaredField(fields, c.target, `${p}.target`);
      if (!Array.isArray(c.mapping) || c.mapping.length === 0) {
        fail('E_STRUCTURE', `${p}.mapping`, 'mapping must be a non-empty array');
      }
      const seenFrom = new Set();
      const mapping = c.mapping.map((row, i) => {
        const rp = `${p}.mapping[${i}]`;
        assertClosedKeys(row, ['from', 'to'], rp, 'E_STRUCTURE');
        const from = assertLiteral(row.from, srcTy, `${rp}.from`, enums);
        const fromKey = canonicalJson(from);
        if (seenFrom.has(fromKey)) {
          fail('E_DUPLICATE_DEFINITION', `${rp}.from`, `duplicate mapping source ${fromKey}`);
        }
        seenFrom.add(fromKey);
        if (!Array.isArray(row.to) || row.to.length === 0) {
          fail('E_STRUCTURE', `${rp}.to`, 'to must be a non-empty array');
        }
        const seenTo = new Set();
        const to = row.to.map((v, j) => {
          const lit = assertLiteral(v, tgtTy, `${rp}.to[${j}]`, enums);
          const key = canonicalJson(lit);
          if (seenTo.has(key)) {
            fail('E_DUPLICATE_DEFINITION', `${rp}.to[${j}]`, `duplicate mapping target ${key}`);
          }
          seenTo.add(key);
          return lit;
        });
        return { from, to };
      });
      s.source = c.source;
      s.target = c.target;
      s.mapping = mapping;
      break;
    }
    case 'invariant': {
      if (!Array.isArray(c.scope) || c.scope.length === 0) {
        fail('E_STRUCTURE', `${p}.scope`, 'scope must be a non-empty array');
      }
      const seen = new Set();
      for (let i = 0; i < c.scope.length; i++) {
        const f = c.scope[i];
        requireDeclaredField(fields, f, `${p}.scope[${i}]`);
        if (seen.has(f)) fail('E_DUPLICATE_DEFINITION', `${p}.scope[${i}]`, `duplicate scope field "${f}"`);
        seen.add(f);
      }
      s.scope = [...c.scope];
      break;
    }
    case 'arithmetic-identity': {
      const targetTy = requireDeclaredField(fields, c.target, `${p}.target`);
      if (!NUMERIC_TYPES.has(targetTy)) {
        fail('E_TYPE_MISMATCH', `${p}.target`, `target must be int or decimal, got ${targetTy}`);
      }
      if (!Array.isArray(c.inputs) || c.inputs.length === 0) {
        fail('E_STRUCTURE', `${p}.inputs`, 'inputs must be a non-empty array');
      }
      const seen = new Set([c.target]);
      for (let i = 0; i < c.inputs.length; i++) {
        const f = c.inputs[i];
        const ty = requireDeclaredField(fields, f, `${p}.inputs[${i}]`);
        if (!NUMERIC_TYPES.has(ty)) {
          fail('E_TYPE_MISMATCH', `${p}.inputs[${i}]`, `input must be int or decimal, got ${ty}`);
        }
        if (seen.has(f)) {
          fail('E_DUPLICATE_DEFINITION', `${p}.inputs[${i}]`, `duplicate or target field "${f}"`);
        }
        seen.add(f);
      }
      s.target = c.target;
      s.inputs = [...c.inputs];
      break;
    }
    case 'merge-policy': {
      requireDeclaredField(fields, c.target, `${p}.target`);
      if (!MERGE_STRATEGIES.includes(c.strategy)) {
        fail('E_STRUCTURE', `${p}.strategy`, `illegal merge strategy "${String(c.strategy)}"`);
      }
      assertNonEmptyString(c.actor, `${p}.actor`);
      s.target = c.target;
      s.strategy = c.strategy;
      s.actor = c.actor;
      break;
    }
    case 'lifecycle-claim': {
      assertNonEmptyString(c.entity, `${p}.entity`);
      assertNonEmptyString(c.claim, `${p}.claim`);
      const ty = requireDeclaredField(fields, c.stateField, `${p}.stateField`);
      if (!isEnumType(ty, enums)) {
        fail('E_TYPE_MISMATCH', `${p}.stateField`, `stateField must be a named enum, got ${ty}`);
      }
      const from = assertLiteral(c.from, ty, `${p}.from`, enums);
      const to = assertLiteral(c.to, ty, `${p}.to`, enums);
      if (from === to) fail('E_STRUCTURE', `${p}.to`, 'from and to must differ');
      s.entity = c.entity;
      s.stateField = c.stateField;
      s.from = from;
      s.to = to;
      s.claim = c.claim;
      break;
    }
    case 'coverage-disposition': {
      assertNonEmptyString(c.surface, `${p}.surface`);
      assertNonEmptyString(c.checkId, `${p}.checkId`);
      if (!DISPOSITIONS.includes(c.disposition)) {
        fail('E_STRUCTURE', `${p}.disposition`, `illegal disposition "${String(c.disposition)}"`);
      }
      if (!Number.isSafeInteger(c.denominator) || c.denominator < 0) {
        fail('E_STRUCTURE', `${p}.denominator`, 'denominator must be a non-negative safe integer');
      }
      s.surface = c.surface;
      s.checkId = c.checkId;
      s.disposition = c.disposition;
      s.denominator = c.denominator;
      break;
    }
    default:
      fail('E_ILLEGAL_KIND', `${p}.kind`, `illegal constraint kind "${String(kind)}"`);
  }
  return s;
}

export function validateInput(input) {
  assertClosedKeys(input, ['schema', 'enums', 'fields', 'constraints'], '$');
  if (input.schema !== SCHEMA) {
    fail('E_SCHEMA', '$.schema', `schema must be "${SCHEMA}"`);
  }
  const decl = loadDeclarations(input);
  if (!Array.isArray(input.constraints)) {
    fail('E_SCHEMA', '$.constraints', 'constraints must be an array');
  }

  const errors = [];
  const constraints = [];
  const ids = new Set();
  const byKind = Object.fromEntries(CONSTRAINT_KINDS.map((k) => [k, 0]));
  const rejectedIds = new Set();

  for (let i = 0; i < input.constraints.length; i++) {
    const c = input.constraints[i];
    const p = `constraints[${i}]`;
    let constraintId = typeof c === 'object' && c !== null && typeof c.id === 'string' ? c.id : p;
    const duplicateId = typeof c === 'object' && c !== null && typeof c.id === 'string' && ids.has(c.id);
    if (typeof c === 'object' && c !== null && typeof c.id === 'string') ids.add(c.id);
    try {
      if (!c || typeof c !== 'object' || Array.isArray(c)) {
        fail('E_STRUCTURE', p, 'constraint must be an object');
      }
      assertNonEmptyString(c.id, `${p}.id`);
      assertNonEmptyString(c.subject, `${p}.subject`);
      if (duplicateId) {
        fail('E_DUPLICATE_DEFINITION', `${p}.id`, `duplicate constraint id "${c.id}"`);
      }
      if (!CONSTRAINT_KINDS.includes(c.kind)) {
        fail('E_ILLEGAL_KIND', `${p}.kind`, `illegal constraint kind "${String(c.kind)}"`);
      }
      const structural = validateStructural(c.kind, c, decl, p);
      const ast = parseExpression(c.expr, `${p}.expr`);
      const { node: expression, ty } = inferType(ast, decl, `${p}.expr`);
      const expectedTy = c.kind === 'arithmetic-identity' ? decl.fields[c.target] : 'boolean';
      if (ty !== expectedTy) {
        if (NUMERIC_TYPES.has(ty) && NUMERIC_TYPES.has(expectedTy)) {
          fail('E_IMPLICIT_CONVERSION', `${p}.expr`, `expression type ${ty} cannot implicitly convert to ${expectedTy}`);
        }
        fail('E_TYPE_MISMATCH', `${p}.expr`, `expression type ${ty} does not match required ${expectedTy}`);
      }
      const ir = buildConstraintIR({
        id: c.id,
        kind: c.kind,
        subject: c.subject,
        structural,
        expression,
      });
      constraints.push({
        id: c.id,
        kind: c.kind,
        subject: c.subject,
        exprHash: ir.exprHash,
        canonicalIR: ir.canonicalIR,
        exprType: ir.exprType,
      });
      byKind[c.kind]++;
    } catch (e) {
      const err = e instanceof SemanticError ? e : new SemanticError('E_STRUCTURE', p, e.message);
      if (!ERROR_CODES.includes(err.code)) {
        errors.push({ path: p, code: 'E_STRUCTURE', message: String(err.message ?? err) });
      } else {
        errors.push({ path: err.path, code: err.code, message: err.message });
      }
      rejectedIds.add(constraintId);
    }
  }

  const sortedConstraints = sortConstraints(constraints);
  const sortedErrors = sortErrors(errors);
  const report = {
    schema: REPORT_SCHEMA,
    runId: `sv-${sha256(canonicalJson(input)).slice(0, 16)}`,
    valid: sortedErrors.length === 0,
    constraints: sortedConstraints,
    errors: sortedErrors,
    summary: {
      total: input.constraints.length,
      accepted: sortedConstraints.length,
      rejected: rejectedIds.size,
      errorCount: sortedErrors.length,
      byKind,
    },
  };
  assertClosedKeys(report, REPORT_KEYS, 'report');
  for (const row of sortedConstraints) assertClosedKeys(row, CONSTRAINT_KEYS, `constraints/${row.id}`);
  for (const err of sortedErrors) assertClosedKeys(err, ERROR_KEYS, 'error');
  assertClosedKeys(report.summary, SUMMARY_KEYS, 'summary');
  return report;
}

export { serializeReport };
