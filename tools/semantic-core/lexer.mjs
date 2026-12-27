import { createHash } from 'node:crypto';

export const SCHEMA = 'semantic-input-v1';

export const ERROR_CODES = Object.freeze([
  'E_SCHEMA',
  'E_LEX',
  'E_FORBIDDEN_TOKEN',
  'E_PARSE',
  'E_UNKNOWN_SYMBOL',
  'E_UNKNOWN_ENUM',
  'E_TYPE_MISMATCH',
  'E_IMPLICIT_CONVERSION',
  'E_ILLEGAL_KIND',
  'E_DUPLICATE_DEFINITION',
  'E_STRUCTURE',
  'E_OUT_PROTECTED',
]);

export const RESERVED = Object.freeze(new Set(['true', 'false', 'eval', 'Function', 'new']));
export const IDENT_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;

export class SemanticError extends Error {
  constructor(code, path, message, exit = 2) {
    super(message);
    this.name = 'SemanticError';
    this.code = code;
    this.path = path;
    this.exit = exit;
  }
}

export function fail(code, path, message, exit = 2) {
  if (!ERROR_CODES.includes(code)) throw new Error(`unknown error code ${code}`);
  throw new SemanticError(code, path, message, exit);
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

export function isValidCalendarDate(text) {
  const m = /^([0-9]{4})-([0-9]{2})-([0-9]{2})$/.exec(text);
  if (!m) return false;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  if (mo < 1 || mo > 12 || d < 1 || d > 31) return false;
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d;
}

const OP_CHARS = new Set(['|', '&', '=', '!', '<', '>', '+', '-', '*', '/', '%']);
const TWO_CHAR_OPS = new Set(['||', '&&', '==', '!=', '<=', '>=']);
const ONE_CHAR_OPS = new Set(['<', '>', '+', '-', '*', '/', '%', '!']);

export function tokenize(text, path = 'expr') {
  if (typeof text !== 'string') fail('E_PARSE', path, 'expression must be a string');
  const tokens = [];
  let i = 0;
  const line = 1;
  while (i < text.length) {
    const c = text[i];
    if (c === ' ' || c === '\t' || c === '\n' || c === '\r') { i++; continue; }
    if (c === '`' || c === ';' || c === '[' || c === ']' || c === '{' || c === '}' || c === '.') {
      fail('E_FORBIDDEN_TOKEN', path, `forbidden character "${c}" at offset ${i}`);
    }
    if (c === '@') {
      const m = /^@[0-9]{4}-[0-9]{2}-[0-9]{2}/.exec(text.slice(i));
      if (!m) fail('E_LEX', path, `invalid date literal near "${text.slice(i, i + 12)}" at offset ${i}`);
      const v = m[0].slice(1);
      if (!isValidCalendarDate(v)) fail('E_LEX', path, `invalid calendar date "${v}" at offset ${i}`);
      tokens.push({ kind: 'DATE', value: v, offset: i, line });
      i += m[0].length;
      continue;
    }
    if (c === '"' || c === "'") {
      const q = c;
      const start = i;
      i++;
      let out = '';
      let closed = false;
      while (i < text.length) {
        const ch = text[i];
        if (ch === q) { i++; closed = true; break; }
        if (ch === '\n' || ch === '\r') fail('E_LEX', path, `unterminated string at offset ${start}`);
        if (ch.charCodeAt(0) < 0x20) fail('E_LEX', path, `control char in string at offset ${i}`);
        if (ch === '\\') {
          const n = text[i + 1];
          if (n === undefined) fail('E_LEX', path, `unterminated escape at offset ${i}`);
          const map = { '"': '"', "'": "'", '\\': '\\', '/': '/', b: '\b', f: '\f', n: '\n', r: '\r', t: '\t' };
          if (n === 'u') {
            const hex = text.slice(i + 2, i + 6);
            if (!/^[0-9a-fA-F]{4}$/.test(hex)) fail('E_LEX', path, `invalid unicode escape at offset ${i}`);
            out += String.fromCharCode(parseInt(hex, 16));
            i += 6;
            continue;
          }
          if (!(n in map)) fail('E_LEX', path, `invalid escape "\\${n}" at offset ${i}`);
          out += map[n];
          i += 2;
          continue;
        }
        out += ch;
        i++;
      }
      if (!closed) fail('E_LEX', path, `unterminated string at offset ${start}`);
      tokens.push({ kind: 'STRING', value: out, offset: start, line });
      continue;
    }
    if (/[0-9]/.test(c)) {
      const m = /^[0-9]+(\.[0-9]+)?/.exec(text.slice(i));
      const lexeme = m[0];
      const isDecimal = lexeme.includes('.');
      if (!isDecimal && !Number.isSafeInteger(Number(lexeme))) {
        fail('E_LEX', path, `integer literal out of safe range "${lexeme}" at offset ${i}`);
      }
      if (isDecimal && !Number.isFinite(Number(lexeme))) {
        fail('E_LEX', path, `decimal literal out of range "${lexeme}" at offset ${i}`);
      }
      tokens.push({ kind: isDecimal ? 'DECIMAL' : 'INT', value: lexeme, offset: i, line });
      i += lexeme.length;
      continue;
    }
    if (/[A-Za-z_]/.test(c)) {
      const m = /^[A-Za-z_][A-Za-z0-9_.]*/.exec(text.slice(i));
      const lexeme = m[0];
      if (lexeme.includes('.')) {
        const parts = lexeme.split('.');
        if (parts.length !== 2 || !IDENT_RE.test(parts[0]) || !IDENT_RE.test(parts[1])) {
          fail('E_FORBIDDEN_TOKEN', path, `illegal member access or dotted token "${lexeme}" at offset ${i}`);
        }
        if (RESERVED.has(parts[0]) || RESERVED.has(parts[1])) {
          fail('E_FORBIDDEN_TOKEN', path, `reserved identifier in enum literal "${lexeme}" at offset ${i}`);
        }
        tokens.push({ kind: 'ENUM_LIT', value: lexeme, offset: i, line });
      } else {
        if (RESERVED.has(lexeme)) {
          if (lexeme === 'true' || lexeme === 'false') {
            tokens.push({ kind: 'BOOL', value: lexeme === 'true', offset: i, line });
          } else {
            fail('E_FORBIDDEN_TOKEN', path, `forbidden identifier "${lexeme}" at offset ${i}`);
          }
        } else {
          tokens.push({ kind: 'IDENT', value: lexeme, offset: i, line });
        }
      }
      i += lexeme.length;
      continue;
    }
    if (OP_CHARS.has(c)) {
      const two = text.slice(i, i + 2);
      if (TWO_CHAR_OPS.has(two)) {
        tokens.push({ kind: 'OP', value: two, offset: i, line });
        i += 2;
        continue;
      }
      if (ONE_CHAR_OPS.has(c)) {
        tokens.push({ kind: 'OP', value: c, offset: i, line });
        i++;
        continue;
      }
      fail('E_LEX', path, `invalid operator "${two}" at offset ${i}`);
    }
    if (c === '(' || c === ')') {
      tokens.push({ kind: 'PUNC', value: c, offset: i, line });
      i++;
      continue;
    }
    if (c === ',') {
      tokens.push({ kind: 'PUNC', value: ',', offset: i, line });
      i++;
      continue;
    }
    fail('E_FORBIDDEN_TOKEN', path, `forbidden character "${c}" at offset ${i}`);
  }
  tokens.push({ kind: 'EOF', value: null, offset: text.length, line });
  return tokens;
}
