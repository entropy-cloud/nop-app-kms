// engines/interval.mjs — 保守区间外近似；永不输出 proved。
// 权威：docs/design/business-semantic-core.md §8.3。

import {
  candidateDomain,
  parseCanonicalIR,
  evalCanonicalBoolean,
  evalCanonicalExpr,
  literalValue,
  rat,
  ratFromLiteral,
  ratCmp,
  ratAdd,
  ratSub,
  ratMul,
  ratDiv,
  canonLit,
  makeVerdict,
  makeWitness,
  rowForConstraint,
  buildVerdictReport,
  collectStructuralLiterals,
} from '../verdict.mjs';

export const ENGINE = 'interval';

function collectNumericLiterals(input, constraints) {
  const nums = new Set();
  for (const row of constraints) {
    const ir = parseCanonicalIR(row);
    const walk = (n) => {
      if (!n || typeof n !== 'object') return;
      if (n.t === 'lit' && (n.ty === 'int' || n.ty === 'decimal')) nums.add(String(n.v));
      if (n.arg) walk(n.arg);
      if (n.left) walk(n.left);
      if (n.right) walk(n.right);
    };
    walk(ir.expr);
    for (const v of collectStructuralLiterals(ir.structural)) {
      if (typeof v === 'number' || /^-?[0-9]+(\.[0-9]+)?$/.test(String(v))) nums.add(String(v));
    }
  }
  return nums;
}

/** 保守外近似区间：数值端点为 BigInt 有理数，其余类型用有限字面集或 unsupported。 */
export function intervalBounds(input, constraints = [], options = {}) {
  const widthLimit = options.maxIntervalWidth ?? 10000n;
  const numericLiterals = collectNumericLiterals(input, constraints);
  let maxAbs = 10n;
  for (const s of numericLiterals) {
    const q = ratFromLiteral(s.includes('.') ? 'decimal' : 'int', s);
    const a = q.n < 0n ? -q.n : q.n;
    const scaled = q.d === 1n ? a : (a + q.d - 1n) / q.d;
    if (scaled > maxAbs) maxAbs = scaled;
  }
  const boundNum = rat(maxAbs + 1n);
  const bounds = {};
  for (const [field, ty] of Object.entries(input.fields)) {
    if (Object.prototype.hasOwnProperty.call(input.enums, ty)) {
      bounds[field] = { kind: 'finite', values: input.enums[ty].map((v) => canonLit(`${ty}.${v}`)) };
    } else if (ty === 'boolean') {
      bounds[field] = { kind: 'finite', values: ['false', 'true'] };
    } else if (ty === 'int' || ty === 'decimal') {
      const lo = ty === 'int' ? rat(-maxAbs - 1n) : rat(-(maxAbs + 1n) * 10n, 10n);
      const hi = boundNum;
      if (ratCmp(ratSub(hi, lo), rat(widthLimit)) > 0) {
        bounds[field] = { kind: 'too-wide', lo, hi };
      } else {
        bounds[field] = { kind: 'num', lo, hi };
      }
    } else if (ty === 'string' || ty === 'date') {
      const set = new Set();
      for (const row of constraints) {
        const ir = parseCanonicalIR(row);
        const walk = (n) => {
          if (!n || typeof n !== 'object') return;
          if (n.t === 'lit' && n.ty === ty) set.add(canonLit(n.v));
          if (n.arg) walk(n.arg);
          if (n.left) walk(n.left);
          if (n.right) walk(n.right);
        };
        walk(ir.expr);
        for (const v of collectStructuralLiterals(ir.structural)) addTypedLiteral(set, ty, v);
      }
      bounds[field] = { kind: 'finite', values: [...set].sort() };
    } else {
      bounds[field] = { kind: 'unsupported' };
    }
  }
  return bounds;
}

function addTypedLiteral(set, ty, v) {
  if (ty === 'string' && typeof v === 'string') set.add(canonLit(v));
  if (ty === 'date' && typeof v === 'string' && /^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(v)) set.add(canonLit(v));
}

function parseRat(s) {
  const m = /^(-?[0-9]+)\/([0-9]+)$/.exec(String(s));
  if (!m) throw new Error(`invalid rational ${s}`);
  return rat(BigInt(m[1]), BigInt(m[2]));
}

function minRat(a, b) { return ratCmp(a, b) <= 0 ? a : b; }
function maxRat(a, b) { return ratCmp(a, b) >= 0 ? a : b; }

/** 保守三值区间求值：num → {kind:'num',lo,hi}；boolean → {truth:'true'|'false'|'unknown'}。 */
export function evalInterval(node, bounds) {
  if (node.t === 'lit') {
    if (node.ty === 'int' || node.ty === 'decimal') {
      return { kind: 'num', lo: parseRat(literalValue(node.ty, node.v)), hi: parseRat(literalValue(node.ty, node.v)) };
    }
    if (node.ty === 'boolean') return { truth: node.v ? 'true' : 'false' };
    return { kind: 'finite', values: [canonLit(node.v)] };
  }
  if (node.t === 'ref') {
    const b = bounds[node.name];
    if (!b || b.kind === 'unsupported') return { kind: 'unknown' };
    if (b.kind === 'num' || b.kind === 'too-wide') return { kind: 'num', lo: b.lo, hi: b.hi };
    return { kind: 'finite', values: b.values };
  }
  if (node.t === 'un') {
    const a = evalInterval(node.arg, bounds);
    if (node.op === '!') {
      if (a.truth === 'true') return { truth: 'false' };
      if (a.truth === 'false') return { truth: 'true' };
      return { truth: 'unknown' };
    }
    if (node.op === '-') {
      if (a.kind !== 'num') return { kind: 'unknown' };
      return { kind: 'num', lo: rat(-a.hi.n, a.hi.d), hi: rat(-a.lo.n, a.lo.d) };
    }
    return { kind: 'unknown' };
  }
  if (node.t === 'bin') {
    const op = node.op;
    if (op === '&&' || op === '||') {
      const l = evalInterval(node.left, bounds).truth ?? 'unknown';
      const r = evalInterval(node.right, bounds).truth ?? 'unknown';
      if (op === '&&') {
        if (l === 'false' || r === 'false') return { truth: 'false' };
        if (l === 'true' && r === 'true') return { truth: 'true' };
        return { truth: 'unknown' };
      }
      if (l === 'true' || r === 'true') return { truth: 'true' };
      if (l === 'false' && r === 'false') return { truth: 'false' };
      return { truth: 'unknown' };
    }
    const l = evalInterval(node.left, bounds);
    const r = evalInterval(node.right, bounds);
    if (['+', '-', '*', '/', '%'].includes(op)) {
      if (l.kind !== 'num' || r.kind !== 'num') return { kind: 'unknown' };
      if (op === '+') return { kind: 'num', lo: ratAdd(l.lo, r.lo), hi: ratAdd(l.hi, r.hi) };
      if (op === '-') return { kind: 'num', lo: ratSub(l.lo, r.hi), hi: ratSub(l.hi, r.lo) };
      if (op === '*') {
        const ps = [ratMul(l.lo, r.lo), ratMul(l.lo, r.hi), ratMul(l.hi, r.lo), ratMul(l.hi, r.hi)];
        return { kind: 'num', lo: ps.reduce(minRat), hi: ps.reduce(maxRat) };
      }
      if (op === '/') {
        if (ratCmp(r.lo, 0n) > 0 || ratCmp(r.hi, 0n) < 0) {
          const qs = [ratDiv(l.lo, r.lo), ratDiv(l.lo, r.hi), ratDiv(l.hi, r.lo), ratDiv(l.hi, r.hi)];
          return { kind: 'num', lo: qs.reduce(minRat), hi: qs.reduce(maxRat) };
        }
        // 分母区间含 0：保守拓宽至显式大界。
        const m = rat(1000000n);
        return { kind: 'num', lo: rat(-m.n), hi: m };
      }
      if (op === '%') {
        const m = maxRat(absRat(l.lo), absRat(l.hi));
        return { kind: 'num', lo: rat(-m.n, m.d), hi: m };
      }
    }
    if (['==', '!=', '<', '<=', '>', '>='].includes(op)) {
      if (l.kind === 'finite' && r.kind === 'finite') {
        const results = new Set();
        for (const a of l.values) for (const b of r.values) {
          const av = literalFromCanon(a);
          const bv = literalFromCanon(b);
          results.add(compareScalarPair(op, av, bv));
        }
        if (results.size === 1) return { truth: [...results][0] ? 'true' : 'false' };
        return { truth: 'unknown' };
      }
      if (l.kind === 'num' && r.kind === 'num') {
        return { truth: compareIntervals(op, l, r) };
      }
      return { truth: 'unknown' };
    }
  }
  return { kind: 'unknown' };
}

function absRat(q) { return q.n < 0n ? rat(-q.n, q.d) : q; }
function literalFromCanon(s) { return JSON.parse(s); }
function compareScalarPair(op, a, b) {
  const cmp = a === b ? 0 : (String(a) < String(b) ? -1 : 1);
  return op === '==' ? cmp === 0 : op === '!=' ? cmp !== 0
    : op === '<' ? cmp < 0 : op === '<=' ? cmp <= 0 : op === '>' ? cmp > 0 : cmp >= 0;
}

function compareIntervals(op, l, r) {
  if (op === '<') {
    if (ratCmp(l.hi, r.lo) < 0) return 'true';
    if (ratCmp(l.lo, r.hi) >= 0) return 'false';
    return 'unknown';
  }
  if (op === '<=') {
    if (ratCmp(l.hi, r.lo) <= 0) return 'true';
    if (ratCmp(l.lo, r.hi) > 0) return 'false';
    return 'unknown';
  }
  if (op === '>') {
    if (ratCmp(l.lo, r.hi) > 0) return 'true';
    if (ratCmp(l.hi, r.lo) <= 0) return 'false';
    return 'unknown';
  }
  if (op === '>=') {
    if (ratCmp(l.lo, r.hi) >= 0) return 'true';
    if (ratCmp(l.hi, r.lo) < 0) return 'false';
    return 'unknown';
  }
  if (op === '==') {
    if (ratCmp(l.hi, r.lo) < 0 || ratCmp(r.hi, l.lo) < 0) return 'false';
    if (ratCmp(l.lo, l.hi) === 0 && ratCmp(r.lo, r.hi) === 0 && ratCmp(l.lo, r.lo) === 0) return 'true';
    return 'unknown';
  }
  if (op === '!=') {
    if (ratCmp(l.hi, r.lo) < 0 || ratCmp(r.hi, l.lo) < 0) return 'true';
    if (ratCmp(l.lo, l.hi) === 0 && ratCmp(r.lo, r.hi) === 0 && ratCmp(l.lo, r.lo) === 0) return 'false';
    return 'unknown';
  }
  return 'unknown';
}

function intervalCandidatePoints(input, constraints, bounds, options) {
  const base = candidateDomain(input, constraints, options);
  const grid = {};
  for (const [f, ty] of Object.entries(input.fields)) {
    const b = bounds[f];
    if (!b) { grid[f] = []; continue; }
    if (b.kind === 'num' || b.kind === 'too-wide') {
      const set = new Set(base[f] ?? []);
      set.add(canonLit(ratToNumericLiteral(ty, b.lo)));
      set.add(canonLit(ratToNumericLiteral(ty, b.hi)));
      grid[f] = [...set].sort();
    } else if (b.kind === 'finite') {
      grid[f] = b.values;
    } else {
      grid[f] = [];
    }
  }
  return grid;
}

function ratToNumericLiteral(ty, q) {
  if (ty === 'int') {
    return String(q.d === 1n ? q.n : (q.n / q.d));
  }
  return `${q.n}/${q.d}`; // decimal 的精确有理内部表示
}

function witnessPointFor(grid, referenced, input, ir, row, maxModels) {
  const fields = [...new Set(referenced)].sort();
  let count = 0;
  const env = {};
  const rec = (i) => {
    if (count > maxModels) return null;
    if (i === fields.length) {
      count++;
      try {
        const violated = ir.expr.ty === 'boolean'
          ? !evalCanonicalBoolean(ir.expr, env)
          : row.kind === 'arithmetic-identity' && ir.structural.target
            && evalCanonicalExpr(ir.expr, env).value !== literalValue(input.fields[ir.structural.target], JSON.parse(env[ir.structural.target]));
        return violated ? { ...env } : null;
      } catch { return null; }
    }
    for (const v of grid[fields[i]] ?? []) { env[fields[i]] = v; const hit = rec(i + 1); if (hit) return hit; }
    return null;
  };
  return rec(0);
}

export function solveInterval({ input, constraints = [], options = {} }) {
  const bounds = intervalBounds(input, constraints, options);
  const grid = intervalCandidatePoints(input, constraints, bounds, options);
  const context = { input, constraints, options };
  const tooWide = Object.values(bounds).some((b) => b.kind === 'too-wide' || b.kind === 'unsupported');
  const rows = constraints.map((row) => {
    const ir = parseCanonicalIR(row);
    if (tooWide) return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'bound-exceeded' }));
    const value = evalInterval(ir.expr, bounds);
    if (value.truth === 'false') {
      const env = witnessPointFor(grid, Object.keys(grid), input, ir, row, options.maxModels ?? 256);
      if (env) {
        const witness = makeWitness({ engine: ENGINE, constraintId: row.id, exprHash: row.exprHash, model: env });
        return rowForConstraint(row, makeVerdict(ENGINE, 'violated', { witness, replayContext: context }));
      }
    }
    // 保守外近似永不晋升为 proved。
    return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'approx-only' }));
  });
  const report = buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
  if (report.summary.proved !== 0) throw new Error('interval engine must never emit proved');
  return report;
}

export default solveInterval;
