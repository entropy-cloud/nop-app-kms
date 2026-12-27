// engines/datalog.mjs — 从 WI3 规范 IR 确定性投影事实/Horn 规则并做分层闭包。
// 权威：docs/design/business-semantic-core.md §8.4（确定性投影与 skipped 边界）。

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
  replayWitness,
  VerdictError,
} from '../verdict.mjs';

export const ENGINE = 'datalog';
const PROJECTABLE_KINDS = ['domain', 'required', 'inclusion-dependency'];

/** 确定性投影：canonicalIR → {facts, rules, strata, skipped}；键按 UTF-8 字节序排序。 */
export function projectToDatalog(input, constraints) {
  const facts = new Set();
  const positiveRules = new Set(['allowed_target(X,Y) :- mapping(X,Y)']);
  const negativeRules = new Set();
  const skipped = new Map();

  for (const row of constraints) {
    const ir = parseCanonicalIR(row);
    const s = ir.structural;
    if (!PROJECTABLE_KINDS.includes(row.kind)) {
      skipped.set(row.id, 'non-projectable');
      continue;
    }
    if (Object.values(input.fields).some((ty) => ty.startsWith('list(') || ty.startsWith('set('))
      && referencedFields(ir.expr).some((f) => /^(list|set)\(/.test(input.fields[f]))) {
      skipped.set(row.id, 'unsupported-expression');
      continue;
    }
    if (row.kind === 'domain') {
      facts.add(`domain_field(${s.target})`);
      for (const v of s.allowed) facts.add(`domain(${s.target},${JSON.stringify(v)})`);
      negativeRules.add(`domain_violation(${row.id},${s.target},V) :- domain_field(${s.target}), field_value(${s.target},V), not domain(${s.target},V)`);
    } else if (row.kind === 'required') {
      facts.add(`required(${s.target})`);
      negativeRules.add(`required_missing(${row.id},${s.target}) :- required(${s.target}), not present(${s.target})`);
    } else if (row.kind === 'inclusion-dependency') {
      const fromLits = s.mapping.map((m) => JSON.stringify(m.from));
      for (const m of s.mapping) {
        for (const t of m.to) facts.add(`mapping(${JSON.stringify(m.from)},${JSON.stringify(t)})`);
      }
      for (const fl of fromLits) facts.add(`mapping_source(${s.source},${fl})`);
      negativeRules.add(`inclusion_violation(${row.id},${s.source},${s.target}) :- mapping_source(${s.source},SVal), field_value(${s.source},SVal), field_value(${s.target},TVal), not allowed_target(SVal,TVal)`);
    }
    negativeRules.add(`expr_violation(${row.id}) :- not expr_holds(${row.id})`);
  }

  return {
    facts: [...facts].sort(),
    rules: [...positiveRules].sort(),
    strata: [
      [...positiveRules].sort(),
      [...negativeRules].sort(),
    ],
    skipped: [...skipped.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)),
  };
}

function projectAssignmentFacts(proj, env, input, constraints) {
  const facts = new Set(proj.facts);
  for (const [f, v] of Object.entries(env)) {
    facts.add(`field_value(${f},${v})`);
    facts.add(`present(${f})`);
  }
  for (const row of constraints) {
    if (proj.skipped.some(([id]) => id === row.id)) continue;
    const ir = parseCanonicalIR(row);
    let holds = false;
    try {
      if (ir.expr.ty === 'boolean') holds = evalCanonicalBoolean(ir.expr, env);
      else if (row.kind === 'arithmetic-identity' && ir.structural.target
        && Object.prototype.hasOwnProperty.call(env, ir.structural.target)) {
        holds = evalCanonicalExpr(ir.expr, env).value
          === literalValue(input.fields[ir.structural.target], JSON.parse(env[ir.structural.target]));
      }
    } catch (e) {
      if (e?.code !== 'E_WITNESS_REPLAY' && e?.code !== 'E_ARITH') throw e;
    }
    if (holds) facts.add(`expr_holds(${row.id})`);
  }
  return facts;
}

/** 显式迭代上界的分层单调不动点闭包。 */
export function stratifiedClosure(proj, env, input, constraints, options = {}) {
  const maxIterations = options.maxIterations ?? 64;
  const facts = projectAssignmentFacts(proj, env, input, constraints);
  let iterations = 0;

  for (const stratum of proj.strata) {
    let changed = true;
    while (changed) {
      if (++iterations > maxIterations) return { facts, converged: false, iterations };
      changed = false;
      for (const rule of stratum) {
        const arrow = rule.indexOf(' :- ');
        const head = rule.slice(0, arrow);
        const body = rule.slice(arrow + 4);
        const positive = [];
        const negative = [];
        for (const atom of body.split(', ')) {
          if (atom.startsWith('not ')) negative.push(atom.slice(4));
          else positive.push(atom);
        }
        const bindings = matchPositiveBody(positive, facts);
        const allNegative = negative.every((n) => !facts.has(n));
        if (allNegative) {
          for (const env of bindings) {
            const expanded = instantiateHead(head, facts, env);
            for (const f of expanded) if (!facts.has(f)) { facts.add(f); changed = true; }
          }
        }
      }
    }
  }
  return { facts, converged: true, iterations };
}

const IS_VAR = /^[A-Z][A-Za-z0-9_]*$/;
const ESCAPE_RE = /[.*+?^${}()|[\]\\]/g;
const esc = (s) => s.replace(ESCAPE_RE, '\\$&');

function atomPattern(atom) {
  const open = atom.indexOf('(');
  const pred = atom.slice(0, open);
  const args = atom.slice(open + 1, atom.lastIndexOf(')')).split(',');
  const parts = args.map((a) => (IS_VAR.test(a) ? '(.+?)' : esc(a)));
  const re = new RegExp(`^${esc(pred)}\\(${parts.join(',')}\\)$`);
  const vars = args.filter((a) => IS_VAR.test(a));
  return { re, vars };
}

function matchPositiveBody(positive, facts) {
  let envs = [{}];
  for (const atom of positive) {
    if (facts.has(atom)) continue;
    const { re, vars } = atomPattern(atom);
    const next = [];
    for (const fact of facts) {
      const m = re.exec(fact);
      if (!m) continue;
      for (const env of envs) {
        const copy = { ...env };
        let ok = true;
        for (let i = 0; i < vars.length; i++) {
          const val = m[i + 1];
          if (copy[vars[i]] !== undefined && copy[vars[i]] !== val) { ok = false; break; }
          copy[vars[i]] = val;
        }
        if (ok) next.push(copy);
      }
    }
    envs = next;
    if (envs.length === 0) break;
  }
  return envs;
}

function instantiateHead(head, _facts, env) {
  const open = head.indexOf('(');
  const pred = head.slice(0, open);
  const args = head.slice(open + 1, head.lastIndexOf(')')).split(',');
  return [`${pred}(${args.map((a) => (env[a] !== undefined ? env[a] : a)).join(',')})`];
}

/** 独立重放用：投影闭包是否推出至少一条 violation 事实。 */
export function datalogViolated(proj, env, input, constraints = [], options = {}) {
  const closure = stratifiedClosure(proj, env, input, constraints, options);
  if (!closure.converged) throw new VerdictError('E_DATALOG', 'iteration-bound-exceeded');
  return [...closure.facts].some((f) => f.includes('_violation('));
}

export function solveDatalog({ input, constraints = [], options = {} }) {
  const proj = projectToDatalog(input, constraints);
  const skippedSet = new Map(proj.skipped);
  const projectable = constraints.filter((c) => !skippedSet.has(c.id));
  const context = { input, constraints, options };
  const assumptions = ['projected finite facts and stratified Horn closure from WI3 canonical IR'];

  if (projectable.length === 0) {
    return buildVerdictReport({
      input,
      engine: ENGINE,
      rows: constraints.map((row) => rowForConstraint(row, makeVerdict(ENGINE, 'skipped', {
        reason: skippedSet.get(row.id) ?? 'no-projectable-input',
      }))),
      irRows: constraints,
      options,
    });
  }

  const domain = candidateDomain(input, constraints, options);
  const fields = [...new Set(projectable.flatMap((row) => referencedFields(parseCanonicalIR(row).expr)))].sort();
  const enumRes = enumerateAssignments(domain, fields, options);
  if (enumRes.emptyDomain) {
    return buildVerdictReport({
      input,
      engine: ENGINE,
      rows: constraints.map((row) => rowForConstraint(row, skippedSet.has(row.id)
        ? makeVerdict(ENGINE, 'skipped', { reason: skippedSet.get(row.id) })
        : makeVerdict(ENGINE, 'unprovable', { reason: 'empty-domain' }))),
      irRows: constraints,
      options,
    });
  }
  if (enumRes.exceeded) {
    return buildVerdictReport({
      input,
      engine: ENGINE,
      rows: constraints.map((row) => rowForConstraint(row, skippedSet.has(row.id)
        ? makeVerdict(ENGINE, 'skipped', { reason: skippedSet.get(row.id) })
        : makeVerdict(ENGINE, 'unprovable', { reason: 'bound-exceeded' }))),
      irRows: constraints,
      options,
    });
  }

  // 预先计算每个赋值下的闭包违例集合（确定性、共享）。
  const shots = [];
  for (const env of enumRes.assignments) {
    const closure = stratifiedClosure(proj, env, input, projectable, options);
    if (!closure.converged) {
      return buildVerdictReport({
        input,
        engine: ENGINE,
        rows: constraints.map((row) => rowForConstraint(row, skippedSet.has(row.id)
          ? makeVerdict(ENGINE, 'skipped', { reason: skippedSet.get(row.id) })
          : makeVerdict(ENGINE, 'unprovable', { reason: 'iteration-bound-exceeded' }))),
        options,
      });
    }
    const violations = new Set([...closure.facts].filter((f) => f.includes('_violation(')));
    shots.push({ env, violations });
  }

  const rows = constraints.map((row) => {
    if (skippedSet.has(row.id)) {
      return rowForConstraint(row, makeVerdict(ENGINE, 'skipped', { reason: skippedSet.get(row.id) }));
    }
    for (const { env, violations } of shots) {
      // 优先选择规范 AST 可直接重放的 expr_violation 赋值；结构违例回退时亦须可重放。
      const hit = [...violations].find((v) => v === `expr_violation(${row.id})`)
        || [...violations].find((v) => v.startsWith(`domain_violation(${row.id},`)
          || v.startsWith(`required_missing(${row.id},`)
          || v.startsWith(`inclusion_violation(${row.id},`));
      if (hit) {
        const witness = makeWitness({ engine: ENGINE, constraintId: row.id, exprHash: row.exprHash, model: env });
        // 仅选择独立重放器确认可复核的赋值；结构违例与 AST 违例不一致时不伪造 witness。
        try { replayWitness(witness, context); } catch { continue; }
        return rowForConstraint(row, makeVerdict(ENGINE, 'violated', {
          witness,
          approx: 'exact',
          assumptions,
          replayContext: context,
        }));
      }
    }
    return rowForConstraint(row, makeVerdict(ENGINE, 'proved', { approx: 'exact', assumptions }));
  });
  return buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
}

export default solveDatalog;
