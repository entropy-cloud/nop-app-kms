import { tokenize, fail } from './lexer.mjs';

const BINARY_PRECEDENCE = [
  ['||'],
  ['&&'],
  ['==', '!='],
  ['<', '<=', '>', '>='],
  ['+', '-'],
  ['*', '/', '%'],
];

export function parseExpression(text, path = 'expr') {
  const tokens = tokenize(text, path);
  let pos = 0;
  const peek = () => tokens[pos];
  const err = (msg) => fail('E_PARSE', path, `parse error at offset ${peek().offset}: ${msg}`);
  const take = (kind, value) => {
    const t = peek();
    if (t.kind !== kind || (value !== undefined && t.value !== value)) return null;
    pos++;
    return t;
  };

  function parsePrimary() {
    const t = peek();
    if (take('PUNC', '(')) {
      const inner = parseExpr();
      if (!take('PUNC', ')')) err('expected ")"');
      return inner;
    }
    if (t.kind === 'STRING' || t.kind === 'INT' || t.kind === 'DECIMAL' || t.kind === 'DATE' || t.kind === 'BOOL') {
      pos++;
      return { kind: 'lit', token: t.kind, value: t.value };
    }
    if (t.kind === 'ENUM_LIT') {
      pos++;
      const [enumName, value] = t.value.split('.');
      return { kind: 'enumLit', enumName, value, offset: t.offset };
    }
    if (t.kind === 'IDENT') {
      pos++;
      if (peek().kind === 'PUNC' && peek().value === '(') {
        fail('E_FORBIDDEN_TOKEN', path, `function call is forbidden at offset ${peek().offset}`);
      }
      return { kind: 'ref', name: t.value, offset: t.offset };
    }
    err(`unexpected token "${t.kind === 'EOF' ? '<end>' : t.value}"`);
  }

  function parseUnary() {
    const t = peek();
    if (t.kind === 'OP' && (t.value === '!' || t.value === '-')) {
      pos++;
      return { kind: 'un', op: t.value, arg: parseUnary() };
    }
    return parsePrimary();
  }

  function parseLevel(level) {
    if (level >= BINARY_PRECEDENCE.length) return parseUnary();
    let left = parseLevel(level + 1);
    for (;;) {
      const t = peek();
      if (t.kind === 'OP' && BINARY_PRECEDENCE[level].includes(t.value)) {
        pos++;
        const right = parseLevel(level + 1);
        left = { kind: 'bin', op: t.value, left, right };
      } else break;
    }
    return left;
  }

  function parseExpr() {
    return parseLevel(0);
  }

  const ast = parseExpr();
  if (peek().kind !== 'EOF') {
    fail('E_PARSE', path, `unexpected trailing token "${peek().value}" at offset ${peek().offset}`);
  }
  return ast;
}
