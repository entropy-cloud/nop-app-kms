// engines/arith.mjs — BigInt 精确有理数 + 有界线性搜索；永不输出 proved。
// 权威：docs/design/business-semantic-core.md §8.3。

import {
  candidateDomain,
  enumerateAssignments,
  referencedFields,
  parseCanonicalIR,
  evalCanonicalBoolean,
  evalCanonicalExpr,
  literalValue,
  rat,
  ratFromLiteral,
  makeVerdict,
  makeWitness,
  rowForConstraint,
  buildVerdictReport,
  canonLit,
} from '../verdict.mjs';

export const ENGINE = 'arith';

/** 从字面量派生有界有理数搜索格（每字段封闭、确定性、不随环境变化）。 */
export function arithmeticGrid(input, constraints, options = {}) {
  const base = candidateDomain(input, constraints, options);
  const multipliers = options.multipliers ?? [-2n, -1n, 0n, 1n, 2n];
  const maxValues = options.maxValuesPerField ?? 2;
  const grid = {};
  for (const [field, ty] of Object.entries(input.fields)) {
    if (ty !== 'int' && ty !== 'decimal') { grid[field] = base[field]; continue; }
    const vals = new Set();
    for (const lit of base[field]) {
      const q = ratFromLiteral(ty, JSON.parse(lit));
      for (const k of multipliers) {
        const scaled = rat(q.n * k, q.d);
        // int 字段只保留整数格点；decimal 保留精确有理格点。
        if (ty === 'int' && scaled.d !== 1n) continue;
        vals.add(canonLit(ty === 'int' ? String(scaled.n) : decimalFromRat(scaled)));
      }
    }
    grid[field] = [...vals].sort().slice(0, maxValues);
  }
  return grid;
}

function decimalFromRat(q) {
  // 有界线性搜索格点来自十进制字面量的整数倍，分母为 10^k，精确可转回有限小数。
  let d = q.d;
  let k = 0;
  while (d % 10n === 0n) { d /= 10n; k++; }
  if (d !== 1n) return `${q.n}/${q.d}`; // 非有限十进制：以精确有理键参与内部比较
  const sign = q.n < 0n ? '-' : '';
  const abs = q.n < 0n ? -q.n : q.n;
  const scale = 10n ** BigInt(Math.max(k, 1));
  const whole = abs / scale;
  const frac = (abs % scale).toString().padStart(Math.max(k, 1), '0');
  return `${sign}${whole}.${frac}`;
}

function violates(ir, row, env, input) {
  if (ir.expr.ty === 'boolean') return !evalCanonicalBoolean(ir.expr, env);
  if (row.kind === 'arithmetic-identity' && ir.structural.target
    && Object.prototype.hasOwnProperty.call(env, ir.structural.target)) {
    const ty = input.fields[ir.structural.target];
    return evalCanonicalExpr(ir.expr, env).value !== literalValue(ty, JSON.parse(env[ir.structural.target]));
  }
  return false;
}

export function solveArith({ input, constraints = [], options = {} }) {
  const grid = arithmeticGrid(input, constraints, options);
  const irs = constraints.map((row) => ({ row, ir: parseCanonicalIR(row) }));
  const fields = [...new Set(irs.flatMap(({ ir }) => referencedFields(ir.expr)))].sort();
  const search = enumerateAssignments(grid, fields, options);
  const context = { input, constraints, options };

  const rows = irs.map(({ row, ir }) => {
    if (search.emptyDomain) return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'empty-domain' }));
    if (search.exceeded) return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'bound-exceeded' }));
    try {
      for (const env of search.assignments) {
        if (violates(ir, row, env, input)) {
          const witness = makeWitness({ engine: ENGINE, constraintId: row.id, exprHash: row.exprHash, model: env });
          return rowForConstraint(row, makeVerdict(ENGINE, 'violated', { witness, replayContext: context }));
        }
      }
      // 有界线性搜索找不到反例，也不得晋升为 proved。
      return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'search-bound-exceeded' }));
    } catch (e) {
      if (e?.code === 'E_WITNESS_REPLAY' || e?.code === 'E_ARITH') {
        return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'search-bound-exceeded' }));
      }
      throw e;
    }
  });
  const report = buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
  if (report.summary.proved !== 0) throw new Error('arith engine must never emit proved');
  return report;
}

export default solveArith;
