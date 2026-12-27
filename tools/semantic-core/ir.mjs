import { canonicalJson, sha256, compareUtf8 } from './lexer.mjs';

export const IR_SCHEMA = 'semantic-constraint-ir-v1';

export function buildConstraintIR({ id, kind, subject, structural, expression }) {
  const irObject = {
    ir: IR_SCHEMA,
    id,
    kind,
    subject,
    structural,
    expr: expression,
  };
  const canonicalIR = canonicalJson(irObject);
  return {
    canonicalIR,
    exprHash: sha256(canonicalIR),
    exprType: expression.ty,
  };
}

export function sortConstraints(rows) {
  return [...rows].sort((a, b) =>
    compareUtf8(a.id, b.id) ||
    compareUtf8(a.kind, b.kind) ||
    compareUtf8(a.subject, b.subject) ||
    compareUtf8(a.exprHash, b.exprHash));
}

export function sortErrors(errors) {
  return [...errors].sort((a, b) =>
    compareUtf8(a.path, b.path) ||
    compareUtf8(a.code, b.code) ||
    compareUtf8(a.message, b.message));
}

export function serializeReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}
