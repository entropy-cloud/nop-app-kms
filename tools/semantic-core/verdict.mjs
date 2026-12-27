// verdict.mjs — 四值 verdict 契约、封闭 reason 集、精确有理数与独立 witness 重放自检。
// 权威：docs/design/business-semantic-core.md §8（求解引擎与四值 verdict 契约）。
// 纯数据解释规范 AST；无宿主求值构造、无时钟、无环境变量。

import { canonicalJson, sha256, compareUtf8 } from './lexer.mjs';
import { normalizeModel, step } from '../fsm-lib/semantics.mjs';
import { intervalBounds, solveInterval } from './engines/interval.mjs';
import { projectToDatalog, datalogViolated, solveDatalog } from './engines/datalog.mjs';
import { solveEnum } from './engines/enum.mjs';
import { solveSat } from './engines/sat.mjs';
import { solveArith } from './engines/arith.mjs';
import { solveFsm } from './engines/fsm.mjs';

export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const REASONS = Object.freeze([
  'bound-exceeded',
  'domain-too-large',
  'search-bound-exceeded',
  'iteration-bound-exceeded',
  'clause-bound-exceeded',
  'non-projectable',
  'unsupported-expression',
  'unsupported-kind',
  'no-projectable-input',
  'empty-domain',
  'approx-only',
  'undefined-state',
  'unknown-state-value',
  'guard-error',
  'invalid-witness',
]);
export const ENGINES = Object.freeze(['enum', 'sat', 'datalog', 'arith', 'interval', 'fsm']);
export const APPROX = Object.freeze(['exact', 'over', 'under']);
export const WITNESS_KEYS = Object.freeze(['engine', 'constraintId', 'exprHash', 'model', 'trace']);
export const VERDICT_REPORT_SCHEMA = 'semantic-verdict-v1';
export const VERDICT_REPORT_KEYS = Object.freeze(['schema', 'runId', 'engine', 'verdict', 'constraints', 'summary', 'reason', 'witness']);
export const VERDICT_ROW_KEYS = Object.freeze(['id', 'kind', 'subject', 'exprHash', 'verdict', 'reason', 'approx', 'assumptions', 'witness']);
export const VERDICT_SUMMARY_KEYS = Object.freeze(['total', 'proved', 'violated', 'unprovable', 'skipped', 'witnessCount', 'boundExceeded']);
export const BOUND_REASONS = Object.freeze([
  'bound-exceeded', 'domain-too-large', 'search-bound-exceeded', 'iteration-bound-exceeded', 'clause-bound-exceeded',
]);

export class VerdictError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'VerdictError';
    this.code = code;
  }
}

export function assertReason(reason) {
  if (!REASONS.includes(reason)) {
    throw new VerdictError('E_REASON', `reason "${String(reason)}" is outside the closed reason set`);
  }
  return reason;
}

export function assertEngine(engine) {
  if (!ENGINES.includes(engine)) {
    throw new VerdictError('E_ENGINE', `engine "${String(engine)}" is outside the closed engine set`);
  }
  return engine;
}

function assertClosed(obj, keys, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new VerdictError('E_VERDICT', `${label} must be an object`);
  }
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) throw new VerdictError('E_VERDICT', `${label} closed-key violation: ${extra.sort().join(', ')}`);
}

// ---------------- 精确有理数（BigInt 分子/正分母，gcd 约分） ----------------

export function gcdBig(a, b) {
  let x = a < 0n ? -a : a;
  let y = b < 0n ? -b : b;
  while (y !== 0n) { const t = x % y; x = y; y = t; }
  return x === 0n ? 1n : x;
}

export function rat(n, d = 1n) {
  let num = typeof n === 'bigint' ? n : BigInt(n);
  let den = typeof d === 'bigint' ? d : BigInt(d);
  if (den === 0n) throw new VerdictError('E_ARITH', 'zero denominator in exact rational');
  if (den < 0n) { num = -num; den = -den; }
  const g = gcdBig(num, den);
  return { n: num / g, d: den / g };
}

export function ratFromLiteral(ty, v) {
  if (ty === 'int') {
    if (!/^-?[0-9]+$/.test(String(v))) throw new VerdictError('E_ARITH', `invalid int literal "${v}"`);
    return rat(BigInt(String(v)));
  }
  if (ty === 'decimal') {
    const m = /^(-?)([0-9]+)\.([0-9]+)$/.exec(String(v));
    if (!m) {
      // 内部精确有理数表示 n/d 用于中间结果比较。
      const rm = /^(-?[0-9]+)\/([0-9]+)$/.exec(String(v));
      if (rm) return rat(BigInt(rm[1]), BigInt(rm[2]));
      throw new VerdictError('E_ARITH', `invalid decimal literal "${v}"`);
    }
    const sign = m[1] === '-' ? -1n : 1n;
    const scale = 10n ** BigInt(m[3].length);
    return rat(sign * (BigInt(m[2]) * scale + BigInt(m[3])), scale);
  }
  throw new VerdictError('E_ARITH', `type "${ty}" is not numeric`);
}

export function ratCmp(a, b) {
  const lhs = a.n * b.d;
  const rhs = b.n * a.d;
  return lhs < rhs ? -1 : lhs > rhs ? 1 : 0;
}

export function ratAdd(a, b) { return rat(a.n * b.d + b.n * a.d, a.d * b.d); }
export function ratSub(a, b) { return rat(a.n * b.d - b.n * a.d, a.d * b.d); }
export function ratMul(a, b) { return rat(a.n * b.n, a.d * b.d); }
export function ratDiv(a, b) {
  if (b.n === 0n) throw new VerdictError('E_ARITH', 'division by zero in exact rational');
  return rat(a.n * b.d, a.d * b.n);
}
export function ratMod(a, b) {
  if (b.n === 0n) throw new VerdictError('E_ARITH', 'modulo by zero in exact rational');
  const qNum = a.n * b.d;
  const qDen = a.d * b.n;
  let floor;
  if (qDen > 0n) {
    floor = qNum / qDen;
    if (qNum < 0n && qNum % qDen !== 0n) floor -= 1n;
  } else {
    floor = qNum / qDen;
    if (qNum > 0n && qNum % qDen !== 0n) floor -= 1n;
  }
  return ratSub(a, ratMul(b, rat(floor)));
}
export function ratKey(a) { return `${a.n}/${a.d}`; }
export function parseRatKey(s) {
  const m = /^(-?[0-9]+)\/([0-9]+)$/.exec(String(s));
  if (!m) throw new VerdictError('E_ARITH', `invalid rational key "${s}"`);
  return rat(BigInt(m[1]), BigInt(m[2]));
}

export function canonLit(v) { return canonicalJson(v); }

/**
 * 独立规范 AST 解释器（精确 BigInt 有理数，不做任何宿主求值）。
 * 返回值的内部表示：数值为 "n/d" 有理数键；boolean 为 "true"/"false"；其它标量为 canonicalJson。
 * env: { [fieldName]: canonical literal string }（字面量 JSON 编码）。
 */
export function evalCanonicalExpr(node, env = {}) {
  switch (node.t) {
    case 'lit':
      return { ty: node.ty, value: literalValue(node.ty, node.v) };
    case 'ref': {
      if (!Object.prototype.hasOwnProperty.call(env, node.name)) {
        throw new VerdictError('E_WITNESS_REPLAY', `unbound field "${node.name}" in witness model`);
      }
      const lit = JSON.parse(env[node.name]);
      return { ty: node.ty, value: literalValue(node.ty, lit) };
    }
    case 'un': {
      const arg = evalCanonicalExpr(node.arg, env);
      if (node.op === '!') {
        if (arg.ty !== 'boolean') throw new VerdictError('E_WITNESS_REPLAY', 'unary ! requires boolean');
        return { ty: 'boolean', value: arg.value === 'true' ? 'false' : 'true' };
      }
      if (node.op === '-') {
        const r = parseRatKey(arg.value);
        return { ty: arg.ty, value: ratKey(rat(-r.n, r.d)) };
      }
      throw new VerdictError('E_WITNESS_REPLAY', `unsupported unary op "${node.op}"`);
    }
    case 'bin': {
      const left = evalCanonicalExpr(node.left, env);
      const right = evalCanonicalExpr(node.right, env);
      const op = node.op;
      if (op === '&&' || op === '||') {
        const l = left.value === 'true';
        const r = right.value === 'true';
        return { ty: 'boolean', value: op === '&&' ? (l && r ? 'true' : 'false') : (l || r ? 'true' : 'false') };
      }
      if (op === '+' || op === '-' || op === '*' || op === '/' || op === '%') {
        const a = parseRatKey(left.value);
        const b = parseRatKey(right.value);
        const r = op === '+' ? ratAdd(a, b) : op === '-' ? ratSub(a, b)
          : op === '*' ? ratMul(a, b) : op === '/' ? ratDiv(a, b) : ratMod(a, b);
        return { ty: left.ty, value: ratKey(r) };
      }
      if (op === '==' || op === '!=') {
        const eq = left.value === right.value;
        return { ty: 'boolean', value: op === '==' ? (eq ? 'true' : 'false') : (eq ? 'false' : 'true') };
      }
      if (op === '<' || op === '<=' || op === '>' || op === '>=') {
        const c = compareValues(left, right);
        const out = op === '<' ? c < 0 : op === '<=' ? c <= 0 : op === '>' ? c > 0 : c >= 0;
        return { ty: 'boolean', value: out ? 'true' : 'false' };
      }
      throw new VerdictError('E_WITNESS_REPLAY', `unsupported binary op "${op}"`);
    }
    default:
      throw new VerdictError('E_WITNESS_REPLAY', `unsupported AST node "${String(node?.t)}"`);
  }
}

export function literalValue(ty, v) {
  if (ty === 'int' || ty === 'decimal') return ratKey(ratFromLiteral(ty, v));
  if (ty === 'boolean') return v ? 'true' : 'false';
  return canonLit(v);
}

function compareValues(left, right) {
  if (left.ty === 'int' || left.ty === 'decimal') return ratCmp(parseRatKey(left.value), parseRatKey(right.value));
  return compareUtf8(left.value, right.value);
}

export function evalCanonicalBoolean(expr, env) {
  const out = evalCanonicalExpr(expr, env);
  if (out.ty !== 'boolean') throw new VerdictError('E_WITNESS_REPLAY', 'expression is not boolean');
  return out.value === 'true';
}

/** 从 `canonicalIR` 反序列化规范 IR（校验 exprHash 与身份一致）。 */
export function parseCanonicalIR(row) {
  if (!row || typeof row.canonicalIR !== 'string' || typeof row.exprHash !== 'string') {
    throw new VerdictError('E_WITNESS_REPLAY', 'canonicalIR or exprHash missing');
  }
  if (sha256(row.canonicalIR) !== row.exprHash) {
    throw new VerdictError('E_WITNESS_REPLAY', `exprHash mismatch for ${row.id}`);
  }
  const ir = JSON.parse(row.canonicalIR);
  if (ir.id !== row.id || ir.kind !== row.kind || ir.subject !== row.subject) {
    throw new VerdictError('E_WITNESS_REPLAY', `IR identity mismatch for ${row.id}`);
  }
  return ir;
}

export function collectStructuralLiterals(structural) {
  const out = [];
  const visit = (x) => {
    if (Array.isArray(x)) { for (const v of x) visit(v); return; }
    if (x && typeof x === 'object') { for (const v of Object.values(x)) visit(v); return; }
    if (typeof x === 'string' || typeof x === 'number' || typeof x === 'boolean') out.push(x);
  };
  visit(structural);
  return out;
}

export function referencedFields(expr) {
  const out = new Set();
  const walk = (n) => {
    if (!n || typeof n !== 'object') return;
    if (n.t === 'ref') out.add(n.name);
    if (n.arg) walk(n.arg);
    if (n.left) walk(n.left);
    if (n.right) walk(n.right);
  };
  walk(expr);
  return [...out].sort(compareUtf8);
}

/** 确定性投影：从输入声明与规范 IR 抽取逐字段有限候选值（规范字面量 JSON 字符串）。 */
export function candidateDomain(input, constraints, options = {}) {
  const maxValuesPerField = options.maxValuesPerField ?? 2;
  const dom = {};
  for (const [name, ty] of Object.entries(input.fields)) {
    if (Object.prototype.hasOwnProperty.call(input.enums, ty)) {
      dom[name] = input.enums[ty].map((v) => canonLit(`${ty}.${v}`));
      continue;
    }
    if (ty === 'boolean') { dom[name] = ['false', 'true']; continue; }
    if (ty === 'int' || ty === 'decimal' || ty === 'string' || ty === 'date') {
      const set = new Set();
      const addLit = (litTy, v) => {
        if (litTy !== ty) return;
        const s = typeof v === 'number' ? String(v) : v;
        if (typeof s !== 'string') return;
        if (ty === 'int' && !/^-?[0-9]+$/.test(s)) return;
        if (ty === 'decimal' && !/^-?[0-9]+\.[0-9]+$/.test(s)) return;
        if (ty === 'date' && !/^[0-9]{4}-[0-9]{2}-[0-9]{2}$/.test(s)) return;
        set.add(canonLit(s));
      };
      if (ty === 'int' || ty === 'decimal') {
        addLit(ty, ty === 'int' ? 0 : '0.0');
        addLit(ty, ty === 'int' ? 1 : '1.0');
        addLit(ty, ty === 'int' ? -1 : '-1.0');
      }
      for (const row of constraints) {
        const ir = parseCanonicalIR(row);
        const walk = (node) => {
          if (!node || typeof node !== 'object') return;
          if (node.t === 'lit' && node.ty === ty) addLit(ty, node.v);
          for (const k of ['arg', 'left', 'right']) if (node[k]) walk(node[k]);
        };
        walk(ir.expr);
        for (const v of collectStructuralLiterals(ir.structural)) addLit(ty, v);
      }
      const vals = [...set].sort((a, b) => ty === 'int' || ty === 'decimal'
        ? ratCmp(ratFromLiteral(ty, JSON.parse(a)), ratFromLiteral(ty, JSON.parse(b)))
        : compareUtf8(a, b)).slice(0, maxValuesPerField);
      dom[name] = vals;
      continue;
    }
    dom[name] = []; // 集合类型无法投影为单值字面量赋值。
  }
  return dom;
}

export function enumerateAssignments(dom, referencedFieldList, options = {}) {
  const maxModels = options.maxModels ?? 256;
  const maxDomainProduct = options.maxDomainProduct ?? 256;
  const fields = [...new Set(referencedFieldList)]
    .filter((f) => Object.prototype.hasOwnProperty.call(dom, f)).sort(compareUtf8);
  let product = 1;
  for (const f of fields) {
    const n = dom[f]?.length ?? 0;
    if (n === 0) return { assignments: [], exceeded: false, emptyDomain: true, product: 0 };
    product *= n;
    if (product > maxDomainProduct) return { assignments: [], exceeded: true, emptyDomain: false, product };
  }
  if (product > maxModels) return { assignments: [], exceeded: true, emptyDomain: false, product };
  const assignments = [];
  const cur = {};
  const rec = (i) => {
    if (assignments.length > maxModels) return;
    if (i === fields.length) { assignments.push({ ...cur }); return; }
    for (const v of dom[fields[i]]) { cur[fields[i]] = v; rec(i + 1); }
  };
  rec(0);
  return { assignments, exceeded: assignments.length > maxModels || product > maxModels, emptyDomain: false, product };
}

// ---------------- 独立 witness 重放器 ----------------

function assertWitnessShape(w) {
  assertClosed(w, WITNESS_KEYS, 'witness');
  if (!ENGINES.includes(w.engine)) throw new VerdictError('E_WITNESS_REPLAY', `witness engine "${String(w.engine)}" out of closed set`);
  if (typeof w.constraintId !== 'string' || !w.constraintId) throw new VerdictError('E_WITNESS_REPLAY', 'witness constraintId missing');
  if (!/^[0-9a-f]{64}$/.test(String(w.exprHash))) throw new VerdictError('E_WITNESS_REPLAY', 'witness exprHash invalid');
  if (!w.model || typeof w.model !== 'object' || Array.isArray(w.model)) throw new VerdictError('E_WITNESS_REPLAY', 'witness model must be an object');
  if (w.trace !== undefined && !Array.isArray(w.trace)) throw new VerdictError('E_WITNESS_REPLAY', 'witness trace must be an array');
}

function assertAnyConstraintViolated(env, constraints, input) {
  for (const row of constraints) {
    const ir = parseCanonicalIR(row);
    const refs = referencedFields(ir.expr);
    if (row.kind === 'arithmetic-identity' && ir.structural.target) refs.push(ir.structural.target);
    if (refs.some((f) => !Object.prototype.hasOwnProperty.call(env, f))) continue;
    if (ir.expr.ty === 'boolean') {
      if (!evalCanonicalBoolean(ir.expr, env)) return true;
    } else if (row.kind === 'arithmetic-identity' && ir.structural.target
      && Object.prototype.hasOwnProperty.call(env, ir.structural.target)) {
      const ty = input.fields[ir.structural.target];
      const got = evalCanonicalExpr(ir.expr, env);
      const want = literalValue(ty, JSON.parse(env[ir.structural.target]));
      if (got.value !== want) return true;
    }
  }
  return false;
}

/**
 * 独立重放 witness：不复用产出引擎，依据规范 IR 与受控语义面复核反例。
 * 任何不一致即 fail-loud 抛 VerdictError(E_WITNESS_REPLAY)。
 */
export function replayWitness(witness, context) {
  assertWitnessShape(witness);
  const { input, constraints = [], options = {} } = context ?? {};
  if (!input || !input.fields || typeof input.fields !== 'object' || Array.isArray(input.fields)) {
    throw new VerdictError('E_WITNESS_REPLAY', 'replay requires input declarations');
  }
  const target = constraints.find((c) => c.id === witness.constraintId && c.exprHash === witness.exprHash);
  if (!target) throw new VerdictError('E_WITNESS_REPLAY', `witness refers to unknown constraint ${witness.constraintId}/${witness.exprHash}`);
  const ir = parseCanonicalIR(target);

  if (witness.engine === 'fsm') {
    const data = witness.model.xdslData;
    const fromVal = witness.model.stateValue;
    const toVal = witness.model.expectedTo;
    const event = witness.model.event;
    if (!data || typeof data !== 'object' || fromVal === undefined || toVal === undefined || event === undefined) {
      throw new VerdictError('E_WITNESS_REPLAY', 'fsm witness lacks xdslData / stateValue / expectedTo / event');
    }
    if (ir.structural.from !== fromVal || ir.structural.to !== toVal || ir.structural.claim !== event) {
      throw new VerdictError('E_WITNESS_REPLAY', 'fsm witness does not match lifecycle-claim structural');
    }
    const result = step(normalizeModel(data), fromVal, event, {});
    if (!Array.isArray(witness.trace) || witness.trace.length !== 1
      || canonicalJson(witness.trace[0]) !== canonicalJson(result)) {
      throw new VerdictError('E_WITNESS_REPLAY', 'fsm witness trace does not replay to the recorded step result');
    }
    if (!(result.kind === 'transition' || result.kind === 'ignored' || result.kind === 'error:no-transition-for-event')) {
      throw new VerdictError('E_WITNESS_REPLAY', 'fsm witness step result is not a replayable violation');
    }
    if (result.kind === 'transition' && result.to === toVal) {
      throw new VerdictError('E_WITNESS_REPLAY', 'fsm witness step satisfies the claim, not violates it');
    }
    return true;
  }

  const env = {};
  for (const [f, v] of Object.entries(witness.model)) {
    if (!Object.prototype.hasOwnProperty.call(input.fields, f)) {
      throw new VerdictError('E_WITNESS_REPLAY', `witness model has undeclared field "${f}"`);
    }
    if (typeof v !== 'string') throw new VerdictError('E_WITNESS_REPLAY', `witness model field "${f}" must be a canonical literal string`);
    env[f] = v;
  }
  if (witness.engine === 'interval') {
    const bounds = intervalBounds(input, constraints, options);
    for (const [f, v] of Object.entries(env)) {
      const b = bounds[f];
      if (b && b.kind === 'num') {
        const x = ratFromLiteral(input.fields[f], JSON.parse(v));
        if (ratCmp(x, b.lo) < 0 || ratCmp(x, b.hi) > 0) {
          throw new VerdictError('E_WITNESS_REPLAY', `interval witness point for "${f}" is outside conservative bounds`);
        }
      }
    }
  }
  if (witness.engine === 'datalog') {
    // 独立重算投影违例事实。
    const proj = projectToDatalog(input, constraints);
    if (!datalogViolated(proj, env, input)) {
      throw new VerdictError('E_WITNESS_REPLAY', `datalog witness ${witness.constraintId} does not derive any violation fact`);
    }
  }
  if (!assertAnyConstraintViolated(env, constraints, input)) {
    throw new VerdictError('E_WITNESS_REPLAY', `witness for ${witness.constraintId} replays without any violated constraint`);
  }
  return true;
}

// ---------------- 四值 verdict 构造器 ----------------

export function makeVerdict(engine, verdict, opts = {}) {
  assertEngine(engine);
  if (!VERDICTS.includes(verdict)) throw new VerdictError('E_VERDICT', `verdict "${String(verdict)}" outside closed four-value set`);
  const out = { verdict };
  if (verdict === 'proved') {
    if (opts.reason !== undefined || opts.witness !== undefined) {
      throw new VerdictError('E_VERDICT', 'proved must not carry reason or witness');
    }
    if (opts.approx !== 'exact' || !Array.isArray(opts.assumptions) || opts.assumptions.length === 0
      || !opts.assumptions.every((a) => typeof a === 'string' && a.length > 0)) {
      throw new VerdictError('E_VERDICT', 'proved requires approx=exact and non-empty assumptions[]');
    }
    out.approx = 'exact';
    out.assumptions = [...opts.assumptions];
    return out;
  }
  if (verdict === 'violated') {
    if (opts.reason !== undefined || !opts.witness) {
      throw new VerdictError('E_VERDICT', 'violated requires a witness and forbids reason');
    }
    if (opts.approx !== undefined) {
      if (!APPROX.includes(opts.approx)) throw new VerdictError('E_VERDICT', `approx "${opts.approx}" out of closed set`);
      out.approx = opts.approx;
      if (opts.approx === 'exact') {
        if (!Array.isArray(opts.assumptions) || opts.assumptions.length === 0) {
          throw new VerdictError('E_VERDICT', 'approx=exact requires non-empty assumptions[]');
        }
        out.assumptions = [...opts.assumptions];
      }
    }
    if (opts.replayContext !== undefined) replayWitness(opts.witness, opts.replayContext);
    out.witness = opts.witness;
    return out;
  }
  if (opts.witness !== undefined || opts.approx !== undefined || opts.assumptions !== undefined) {
    throw new VerdictError('E_VERDICT', `${verdict} must not carry witness, approx or assumptions`);
  }
  out.reason = assertReason(opts.reason);
  return out;
}

export function makeWitness({ engine, constraintId, exprHash, model, trace }) {
  const w = { engine: assertEngine(engine), constraintId, exprHash, model };
  if (trace !== undefined) w.trace = trace;
  assertWitnessShape(w);
  return w;
}

export function buildVerdictReport({ input, engine, rows, irRows = [], options = {} }) {
  assertEngine(engine);
  if (!input || typeof input !== 'object') throw new VerdictError('E_VERDICT', 'input document required');
  const sorted = [...rows].sort((a, b) => compareUtf8(a.id, b.id) || compareUtf8(a.exprHash, b.exprHash));
  const summary = { total: sorted.length, proved: 0, violated: 0, unprovable: 0, skipped: 0, witnessCount: 0, boundExceeded: 0 };
  for (const row of sorted) {
    if (!VERDICTS.includes(row.verdict)) throw new VerdictError('E_VERDICT', `row ${row.id} verdict out of closed set`);
    summary[row.verdict]++;
    assertClosed(row, VERDICT_ROW_KEYS, `constraint row ${row.id}`);
    if (row.verdict === 'violated') {
      summary.witnessCount++;
      if (!row.witness) throw new VerdictError('E_WITNESS_REPLAY', `row ${row.id} missing witness`);
    }
    if ((row.verdict === 'unprovable' || row.verdict === 'skipped') && !row.reason) {
      throw new VerdictError('E_VERDICT', `row ${row.id} missing reason`);
    }
    if (row.verdict === 'unprovable' && BOUND_REASONS.includes(row.reason)) summary.boundExceeded++;
  }
  const report = {
    schema: VERDICT_REPORT_SCHEMA,
    runId: `svr-${sha256(canonicalJson(input)).slice(0, 16)}`,
    engine,
    verdict: 'skipped',
    constraints: sorted,
    summary,
  };
  if (summary.violated > 0) {
    report.verdict = 'violated';
    report.witness = sorted.find((r) => r.verdict === 'violated').witness;
  } else if (summary.total > 0 && summary.proved === summary.total) {
    report.verdict = 'proved';
  } else if (summary.unprovable > 0) {
    report.verdict = 'unprovable';
    report.reason = sorted.find((r) => r.verdict === 'unprovable').reason;
  } else {
    report.reason = sorted.find((r) => r.verdict === 'skipped')?.reason ?? 'no-projectable-input';
  }
  for (const row of sorted) {
    if (row.witness) replayWitness(row.witness, { input, constraints: irRows, options });
  }
  assertClosed(report, VERDICT_REPORT_KEYS, 'verdict report');
  return report;
}

const SOLVERS = Object.freeze({
  enum: solveEnum,
  sat: solveSat,
  datalog: solveDatalog,
  arith: solveArith,
  interval: solveInterval,
  fsm: solveFsm,
});

/** 统一判定入口：solve(engine, { input, constraints, options })。 */
export function solve(engine, { input, constraints = [], options = {} }) {
  assertEngine(engine);
  if (!input || typeof input !== 'object') throw new VerdictError('E_VERDICT', 'input document required');
  return SOLVERS[engine]({ input, constraints, options });
}

export function rowForConstraint(constraint, verdict) {
  return {
    id: constraint.id,
    kind: constraint.kind,
    subject: constraint.subject,
    exprHash: constraint.exprHash,
    ...verdict,
  };
}

export function serializeVerdictReport(report) {
  return `${JSON.stringify(report, null, 2)}\n`;
}
