import { IDENT_RE, RESERVED, isValidCalendarDate, fail } from './lexer.mjs';

export const PRIMITIVES = Object.freeze(['string', 'int', 'decimal', 'boolean', 'date', 'enum']);
export const SCALAR_TYPES = Object.freeze(new Set(['string', 'int', 'decimal', 'boolean', 'date']));
export const NUMERIC_TYPES = Object.freeze(new Set(['int', 'decimal']));
export const ORDERABLE_TYPES = Object.freeze(new Set(['string', 'int', 'decimal', 'date']));
export const COLLECTION_RE = /^(list|set)\(([A-Za-z_][A-Za-z0-9_]*)\)$/;

export function assertClosedKeys(obj, keys, path, code = 'E_STRUCTURE') {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) fail(code, path, 'expected object');
  const allowed = new Set(keys);
  const extra = Object.keys(obj).filter((k) => !allowed.has(k));
  if (extra.length) fail(code, path, `closed-key violation: ${extra.sort().join(', ')}`);
  return obj;
}

export function assertNonEmptyString(value, path, code = 'E_STRUCTURE') {
  if (typeof value !== 'string' || !value) fail(code, path, 'expected non-empty string');
  return value;
}

export function parseTypeExpr(text, enumNames, path = 'types') {
  if (typeof text !== 'string') fail('E_STRUCTURE', path, 'type expression must be a string');
  if (PRIMITIVES.includes(text)) {
    if (text === 'enum') fail('E_STRUCTURE', path, 'bare "enum" is not a field type; declare a named enum');
    return text;
  }
  if (enumNames.has(text)) return text;
  const m = COLLECTION_RE.exec(text);
  if (m) {
    const inner = m[2];
    if (!PRIMITIVES.includes(inner) && !enumNames.has(inner)) {
      fail('E_STRUCTURE', path, `unknown element type "${inner}" in "${text}"`);
    }
    if (inner === 'enum') fail('E_STRUCTURE', path, `bare "enum" is not a collection element type in "${text}"`);
    return text;
  }
  fail('E_STRUCTURE', path, `unknown type expression "${text}"`);
}

export function isEnumType(type, enums) {
  return Object.prototype.hasOwnProperty.call(enums, type);
}

export function isScalarType(type, enums) {
  return SCALAR_TYPES.has(type) || isEnumType(type, enums);
}

export function loadDeclarations(input) {
  const enums = {};
  const enumNames = new Set();
  if (!input.enums || typeof input.enums !== 'object' || Array.isArray(input.enums)) {
    fail('E_SCHEMA', 'enums', 'enums must be an object');
  }
  for (const name of Object.keys(input.enums)) {
    if (!IDENT_RE.test(name) || RESERVED.has(name)) {
      fail('E_STRUCTURE', `enums.${name}`, `illegal enum name "${name}"`);
    }
    const values = input.enums[name];
    if (!Array.isArray(values) || values.length === 0) {
      fail('E_STRUCTURE', `enums.${name}`, 'enum values must be a non-empty array');
    }
    const seen = new Set();
    for (let i = 0; i < values.length; i++) {
      const v = values[i];
      if (typeof v !== 'string' || !IDENT_RE.test(v) || RESERVED.has(v)) {
        fail('E_STRUCTURE', `enums.${name}[${i}]`, `illegal enum member "${String(v)}"`);
      }
      if (seen.has(v)) fail('E_DUPLICATE_DEFINITION', `enums.${name}[${i}]`, `duplicate enum member "${v}"`);
      seen.add(v);
    }
    enums[name] = [...values];
    enumNames.add(name);
  }

  const fields = {};
  if (!input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) {
    fail('E_SCHEMA', 'fields', 'fields must be an object');
  }
  for (const name of Object.keys(input.fields)) {
    if (!IDENT_RE.test(name) || RESERVED.has(name)) {
      fail('E_STRUCTURE', `fields.${name}`, `illegal field name "${name}"`);
    }
    if (enumNames.has(name)) fail('E_DUPLICATE_DEFINITION', `fields.${name}`, `field collides with enum name "${name}"`);
    fields[name] = parseTypeExpr(input.fields[name], enumNames, `fields.${name}`);
  }
  return { enums, fields, enumNames };
}

export function assertLiteral(value, type, path, enums) {
  if (isEnumType(type, enums)) {
    if (typeof value !== 'string') fail('E_IMPLICIT_CONVERSION', path, `expected enum literal "<EnumName>.<member>" for type ${type}`);
    const parts = value.split('.');
    if (parts.length !== 2 || parts[0] !== type || !enums[type].includes(parts[1])) {
      fail('E_STRUCTURE', path, `"${value}" is not a declared member of enum ${type}`);
    }
    return value;
  }
  switch (type) {
    case 'int':
      if (typeof value !== 'number' || !Number.isSafeInteger(value)) {
        fail('E_IMPLICIT_CONVERSION', path, `expected safe integer literal for int`);
      }
      return String(value);
    case 'decimal':
      if (typeof value !== 'string' || !/^-?[0-9]+\.[0-9]+$/.test(value)) {
        fail('E_IMPLICIT_CONVERSION', path, 'decimal literal must be a string matching -?[0-9]+.[0-9]+');
      }
      return value;
    case 'boolean':
      if (typeof value !== 'boolean') fail('E_IMPLICIT_CONVERSION', path, 'expected boolean literal');
      return value;
    case 'string':
      if (typeof value !== 'string') fail('E_IMPLICIT_CONVERSION', path, 'expected string literal');
      return value;
    case 'date':
      if (typeof value !== 'string' || !isValidCalendarDate(value)) {
        fail('E_IMPLICIT_CONVERSION', path, 'date literal must be a calendar-valid YYYY-MM-DD string');
      }
      return value;
    default:
      fail('E_STRUCTURE', path, `literals of type "${type}" are not supported in structural fields`);
  }
}

export function sameType(a, b) {
  return a === b;
}

function assertSame(leftTy, rightTy, path, op, enums) {
  if (!sameType(leftTy, rightTy)) {
    if (isScalarType(leftTy, enums) && isScalarType(rightTy, enums)) {
      fail('E_IMPLICIT_CONVERSION', path, `operator "${op}" forbids implicit conversion between ${leftTy} and ${rightTy}`);
    }
    fail('E_TYPE_MISMATCH', path, `operator "${op}" requires identical operand types, got ${leftTy} and ${rightTy}`);
  }
}

export function inferType(ast, decl, path = 'expr') {
  const { fields, enums } = decl;
  const seen = new Set();
  function walk(node, p) {
    if (seen.has(node)) fail('E_PARSE', p, 'cyclic AST');
    seen.add(node);
    if (node.kind === 'lit') {
      if (node.token === 'INT') return { ty: 'int', node: { t: 'lit', ty: 'int', v: node.value } };
      if (node.token === 'DECIMAL') return { ty: 'decimal', node: { t: 'lit', ty: 'decimal', v: node.value } };
      if (node.token === 'BOOL') return { ty: 'boolean', node: { t: 'lit', ty: 'boolean', v: node.value } };
      if (node.token === 'STRING') return { ty: 'string', node: { t: 'lit', ty: 'string', v: node.value } };
      if (node.token === 'DATE') return { ty: 'date', node: { t: 'lit', ty: 'date', v: node.value } };
      fail('E_LEX', p, `unknown literal token ${node.token}`);
    }
    if (node.kind === 'enumLit') {
      if (!Object.prototype.hasOwnProperty.call(enums, node.enumName)) {
        fail('E_UNKNOWN_ENUM', p, `unknown enum "${node.enumName}"`);
      }
      if (!enums[node.enumName].includes(node.value)) {
        fail('E_UNKNOWN_ENUM', p, `unknown enum member "${node.enumName}.${node.value}"`);
      }
      return { ty: node.enumName, node: { t: 'lit', ty: node.enumName, v: `${node.enumName}.${node.value}` } };
    }
    if (node.kind === 'ref') {
      if (!Object.prototype.hasOwnProperty.call(fields, node.name)) {
        fail('E_UNKNOWN_SYMBOL', p, `unknown field "${node.name}"`);
      }
      return { ty: fields[node.name], node: { t: 'ref', ty: fields[node.name], name: node.name } };
    }
    if (node.kind === 'un') {
      const arg = walk(node.arg, `${p}.arg`);
      if (node.op === '!') {
        if (arg.ty !== 'boolean') fail('E_TYPE_MISMATCH', p, `unary "!" requires boolean, got ${arg.ty}`);
        return { ty: 'boolean', node: { t: 'un', op: '!', arg: arg.node, ty: 'boolean' } };
      }
      if (node.op === '-') {
        if (!NUMERIC_TYPES.has(arg.ty)) fail('E_TYPE_MISMATCH', p, `unary "-" requires int or decimal, got ${arg.ty}`);
        return { ty: arg.ty, node: { t: 'un', op: '-', arg: arg.node, ty: arg.ty } };
      }
      fail('E_PARSE', p, `unknown unary operator "${node.op}"`);
    }
    if (node.kind === 'bin') {
      const left = walk(node.left, `${p}.left`);
      const right = walk(node.right, `${p}.right`);
      const op = node.op;
      if (op === '&&' || op === '||') {
        if (left.ty !== 'boolean' || right.ty !== 'boolean') {
          fail('E_TYPE_MISMATCH', p, `operator "${op}" requires boolean operands, got ${left.ty} and ${right.ty}`);
        }
        return { ty: 'boolean', node: { t: 'bin', op, left: left.node, right: right.node, ty: 'boolean' } };
      }
      if (op === '+' || op === '-' || op === '*') {
        assertSame(left.ty, right.ty, p, op, enums);
        if (!NUMERIC_TYPES.has(left.ty)) {
          fail('E_TYPE_MISMATCH', p, `operator "${op}" requires int or decimal operands, got ${left.ty}`);
        }
        return { ty: left.ty, node: { t: 'bin', op, left: left.node, right: right.node, ty: left.ty } };
      }
      if (op === '/' || op === '%') {
        assertSame(left.ty, right.ty, p, op, enums);
        if (left.ty !== 'int') fail('E_TYPE_MISMATCH', p, `operator "${op}" requires int operands, got ${left.ty}`);
        if (right.node.t !== 'lit' || !/^-?[0-9]+$/.test(right.node.v) || Number(right.node.v) === 0) {
          fail('E_STRUCTURE', `${p}.right`, `operator "${op}" requires a non-zero integer literal divisor`);
        }
        return { ty: 'int', node: { t: 'bin', op, left: left.node, right: right.node, ty: 'int' } };
      }
      if (op === '==' || op === '!=') {
        assertSame(left.ty, right.ty, p, op, enums);
        if (!isScalarType(left.ty, enums)) {
          fail('E_TYPE_MISMATCH', p, `operator "${op}" does not support collection type ${left.ty}`);
        }
        return { ty: 'boolean', node: { t: 'bin', op, left: left.node, right: right.node, ty: 'boolean' } };
      }
      if (op === '<' || op === '<=' || op === '>' || op === '>=') {
        assertSame(left.ty, right.ty, p, op, enums);
        if (!ORDERABLE_TYPES.has(left.ty)) {
          fail('E_TYPE_MISMATCH', p, `operator "${op}" requires string, int, decimal or date operands, got ${left.ty}`);
        }
        return { ty: 'boolean', node: { t: 'bin', op, left: left.node, right: right.node, ty: 'boolean' } };
      }
      fail('E_PARSE', p, `unknown binary operator "${op}"`);
    }
    fail('E_PARSE', p, 'unknown AST node');
  }
  return walk(ast, path);
}
