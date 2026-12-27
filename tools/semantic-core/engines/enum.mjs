// engines/enum.mjs — 有限域穷举引擎，显式上界；精确有理数 AST 解释，无 eval。
// 权威：docs/design/business-semantic-core.md §8.1–§8.3。

import {
  candidateDomain,
  enumerateAssignments,
  referencedFields,
  parseCanonicalIR,
  evalCanonicalBoolean,
  evalCanonicalExpr,
  literalValue,
  makeVerdict,
  makeWitness,
  rowForConstraint,
  buildVerdictReport,
} from '../verdict.mjs';

export const ENGINE = 'enum';
const DEFAULT_ASSUMPTIONS = (domain, fields) => [
  `closed-world finite candidate domain: ${fields.map((f) => `${f}=[${domain[f].join(',')}]`).join('; ')}`,
];

export function solveEnum({ input, constraints = [], options = {} }) {
  const domain = candidateDomain(input, constraints, options);
  const irs = constraints.map((c) => ({ row: c, ir: parseCanonicalIR(c) }));
  const fields = [...new Set(irs.flatMap(({ ir }) => referencedFields(ir.expr)))].sort();
  const enumRes = enumerateAssignments(domain, fields, options);
  const context = { input, constraints, options };

  const rows = irs.map(({ row, ir }) => {
    if (enumRes.emptyDomain) {
      return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'empty-domain' }));
    }
    if (enumRes.exceeded) {
      return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'bound-exceeded' }));
    }
    try {
      for (const env of enumRes.assignments) {
        const violated = ir.expr.ty === 'boolean'
          ? !evalCanonicalBoolean(ir.expr, env)
          : row.kind === 'arithmetic-identity' && ir.structural.target
            && Object.prototype.hasOwnProperty.call(env, ir.structural.target)
            && evalCanonicalExpr(ir.expr, env).value !== literalValue(input.fields[ir.structural.target], JSON.parse(env[ir.structural.target]));
        if (violated) {
          const witness = makeWitness({ engine: ENGINE, constraintId: row.id, exprHash: row.exprHash, model: env });
          return rowForConstraint(row, makeVerdict(ENGINE, 'violated', {
            witness,
            approx: 'exact',
            assumptions: DEFAULT_ASSUMPTIONS(domain, fields),
            replayContext: context,
          }));
        }
      }
      return rowForConstraint(row, makeVerdict(ENGINE, 'proved', {
        approx: 'exact',
        assumptions: DEFAULT_ASSUMPTIONS(domain, fields),
      }));
    } catch (e) {
      if (e?.code === 'E_WITNESS_REPLAY' || e?.code === 'E_ARITH') {
        return rowForConstraint(row, makeVerdict(ENGINE, 'skipped', { reason: 'unsupported-expression' }));
      }
      throw e;
    }
  });
  return buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
}

export default solveEnum;
