// engines/sat.mjs — 纯 JS DPLL（无 eval、无外部求解器），一热有限域 + Tseitin CNF。
// 权威：docs/design/business-semantic-core.md §8.1–§8.3。

import {
  candidateDomain,
  referencedFields,
  parseCanonicalIR,
  evalCanonicalBoolean,
  makeVerdict,
  makeWitness,
  rowForConstraint,
  buildVerdictReport,
  VerdictError,
} from '../verdict.mjs';

export const ENGINE = 'sat';

function buildCnf(input, constraints, options) {
  const domain = candidateDomain(input, constraints, options);
  const varNames = [null];
  const varIds = new Map();
  const alloc = (name) => {
    if (varIds.has(name)) return varIds.get(name);
    const id = varNames.length;
    varNames.push(name);
    varIds.set(name, id);
    return id;
  };
  const clauses = [];
  const add = (lits) => clauses.push(lits);

  // 一热编码：每个可投影字段恰好取一个候选规范字面量；空域字段不参与编码。
  for (const [field, vals] of Object.entries(domain)) {
    if (!vals.length) continue;
    const one = vals.map((v) => alloc(`onehot:${field}|${v}`));
    add(one);
    for (let i = 0; i < one.length; i++) {
      for (let j = i + 1; j < one.length; j++) add([-one[i], -one[j]]);
    }
  }

  const maxClauses = options.maxClauses ?? 4096;
  const nodeVars = new Map();

  function encodeNode(node, cid, path) {
    const key = `${cid}:${path}`;
    if (nodeVars.has(key)) return nodeVars.get(key);
    const v = alloc(`node:${key}`);
    nodeVars.set(key, v);
    if (node.t === 'lit') {
      add([node.v === true ? v : -v]);
      return v;
    }
    if (node.t === 'ref') {
      // 布尔字段：值为 "true" 的一热变量与之等价。
      const one = alloc(`onehot:${node.name}|"true"`);
      add([-v, one]);
      add([v, -one]);
      return v;
    }
    if (node.t === 'un' && node.op === '!') {
      const a = encodeNode(node.arg, cid, `${path}.arg`);
      add([-v, -a]); add([v, a]);
      return v;
    }
    if (node.t === 'bin' && (node.op === '&&' || node.op === '||')) {
      const a = encodeNode(node.left, cid, `${path}.left`);
      const b = encodeNode(node.right, cid, `${path}.right`);
      if (node.op === '&&') {
        add([-v, a]); add([-v, b]); add([v, -a, -b]);
      } else {
        add([v, -a]); add([v, -b]); add([-v, a, b]);
      }
      return v;
    }
    if (node.t === 'bin') {
      // 原子比较节点：在所有相关字段一热组合上钉死真值。
      const atomFields = referencedFields(node);
      let combos = [{}];
      for (const f of atomFields) {
        const vals = domain[f] ?? [];
        const next = [];
        for (const c of combos) for (const val of vals) next.push({ ...c, [f]: val });
        combos = next;
      }
      for (const env of combos) {
        const guard = [];
        for (const [f, val] of Object.entries(env)) guard.push(-alloc(`onehot:${f}|${val}`));
        const truth = evalCanonicalBoolean(node, env);
        add([...guard, truth ? v : -v]);
        if (clauses.length > maxClauses) throw new VerdictError('E_SAT_BOUND', 'clause-bound-exceeded');
      }
      return v;
    }
    throw new VerdictError('E_SAT', `unsupported AST node "${String(node.t)}"`);
  }

  for (const row of constraints) {
    const ir = parseCanonicalIR(row);
    if (ir.expr.ty !== 'boolean') continue;
    encodeNode(ir.expr, row.id, '$');
    if (clauses.length > maxClauses) throw new VerdictError('E_SAT_BOUND', 'clause-bound-exceeded');
  }
  return { domain, varNames, varIds, clauses, nodeVars, maxClauses };
}

/** 纯 JS DPLL：单元传播 + 纯字面量 + 确定性分支；超 maxDecisions 抛出 E_SAT_BOUND。 */
export function dpll(clauses, varCount, options = {}) {
  return solveWith(clauses, new Map(), options.maxDecisions ?? 4096, () => {});
}

function solveWith(clauses, initial, maxDecisions, tick) {
  const assign = new Map(initial);
  let localDecisions = 0;
  function simplify(cs) {
    const out = [];
    for (const clause of cs) {
      let sat = false;
      const rest = [];
      for (const lit of clause) {
        const val = assign.get(Math.abs(lit));
        if (val === undefined) rest.push(lit);
        else if ((lit > 0 && val) || (lit < 0 && !val)) { sat = true; break; }
      }
      if (sat) continue;
      if (rest.length === 0) return null;
      out.push(rest);
    }
    return out;
  }
  function search(cs) {
    let cur = simplify(cs);
    if (cur === null) return null;
    for (;;) {
      const units = cur.filter((c) => c.length === 1).map((c) => c[0]);
      if (!units.length) break;
      for (const lit of units) assign.set(Math.abs(lit), lit > 0);
      cur = simplify(cur);
      if (cur === null) return null;
    }
    if (cur.length === 0) return assign;
    const polarity = new Map();
    for (const c of cur) for (const lit of c) polarity.set(Math.abs(lit), (polarity.get(Math.abs(lit)) ?? 0) | (lit > 0 ? 1 : 2));
    for (const [v, mask] of polarity) {
      if (mask === 1 || mask === 2) { assign.set(v, mask === 1); return search(cur); }
    }
    const first = Math.min(...cur.flat().map(Math.abs));
    for (const choice of [false, true]) {
      tick();
      if (++localDecisions > maxDecisions || maxDecisions === 0) throw new VerdictError('E_SAT_BOUND', 'bound-exceeded');
      const res = search([...cur, [choice ? first : -first]]);
      if (res) return res;
    }
    return null;
  }
  return search(clauses);
}

function extractEnv(assign, cnf) {
  const env = {};
  for (const [name, id] of cnf.varIds) {
    if (!name.startsWith('onehot:')) continue;
    if (assign.get(id) !== true) continue;
    const rest = name.slice('onehot:'.length);
    const idx = rest.indexOf('|');
    const field = rest.slice(0, idx);
    const lit = rest.slice(idx + 1);
    env[field] = lit;
  }
  return env;
}

export function solveSat({ input, constraints = [], options = {} }) {
  let cnf;
  try {
    cnf = buildCnf(input, constraints, options);
  } catch (e) {
    if (e?.code === 'E_SAT_BOUND') {
      return buildVerdictReport({
        input,
        engine: ENGINE,
        rows: constraints.map((row) => rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'clause-bound-exceeded' }))),
        options,
      });
    }
    if (e?.code === 'E_SAT') {
      return buildVerdictReport({
        input,
        engine: ENGINE,
        rows: constraints.map((row) => rowForConstraint(row, makeVerdict(ENGINE, 'skipped', { reason: 'unsupported-expression' }))),
        options,
      });
    }
    throw e;
  }
  const context = { input, constraints, options };
  const assumptions = ['one-hot finite candidate domain from declared enums/constraint literals', 'Tseitin CNF equivalence'];
  const rows = constraints.map((row) => {
    const root = cnf.nodeVars.get(`${row.id}:$`);
    if (root === undefined) {
      return rowForConstraint(row, makeVerdict(ENGINE, 'skipped', { reason: 'unsupported-expression' }));
    }
    try {
      // 反例查询：域约束 ∧ ¬expr 是否可满足。
      const model = dpll([...cnf.clauses, [-root]], cnf.varNames.length, options);
      if (!model) {
        return rowForConstraint(row, makeVerdict(ENGINE, 'proved', { approx: 'exact', assumptions }));
      }
      const env = extractEnv(model, cnf);
      const witness = makeWitness({ engine: ENGINE, constraintId: row.id, exprHash: row.exprHash, model: env });
      return rowForConstraint(row, makeVerdict(ENGINE, 'violated', {
        witness,
        approx: 'exact',
        assumptions,
        replayContext: context,
      }));
    } catch (e) {
      if (e?.code === 'E_SAT_BOUND') {
        return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason: 'bound-exceeded' }));
      }
      throw e;
    }
  });
  return buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
}

export default solveSat;
