/**
 * evaluator.mjs — XLang 受限子集求值器 + extended 层判定（WI9，收窄版）。
 *
 * 权威：docs/design/fsm-proof-toolchain.md §3（模块职责）/ §5(2)（XLANG 语义表，逐行通过）/
 *       §6（分层与 domain-resolver 契约、白名单方法 nondomain 方向、EQ-05 open 登记）/
 *       §8（unprovable → NOT-APPLICABLE 分型映射）。
 *
 * 求值面（表达式子集，AST 形态 = xlang-expr-parser 封闭节点集）：
 *   xlangEq(a, b)         — ==/=== 共用的相等语义（EQ-01/02/03/07）
 *   evalExpr(ast, env)    — 表达式求值；&& / || 短路并返回操作数值（EQ-06）；
 *                           除法为 JS Number 精确除（EQ-04）；整数溢出按 JS Number
 *                           语义（§6 EQ-05 open 登记：无固定位宽回绕，wrap 模拟待差分）
 *   evalBool(source, env) — 守卫真值（JS 式真值；source 为表达式文本或 AST）
 *   NondomainError        — 守卫位置方法调用 / 未解析标识符 / 成员与下标不可解析时抛出
 *                           （§6 钉死方向 (a)：不可判定即 nondomain，不冒充 PASS）
 *
 * extended 判定面（fsm-check --extended 接线消费）：
 *   resolveDomains(data)  — domain-resolver：识别 var 显式 boolean 声明域与 WI16 显式值集域
 *                           （§6 契约），其余 var → nondomain:<var>
 *   extendedChecks(model, data, opts) — 判定对象数组 + warns（封闭键，同 graph-proofs 形态）：
 *     E1 守卫完全（析取恒真 PASS / 显式吞没 NOT-APPLICABLE + WARN）
 *     E2 死迁移（∀env 无真守卫且无通配迁移；吞没配置下降级 WARN）
 *     E3 首匹配遮蔽（witness = 环境）
 *     E4 may-reachable（approx=over，守卫域枚举下的可达性）
 *     E5 终态吸收（含开边：终态叶子零事件驱动出边，通配即开边）
 *   unprovable(nondomain:<var>) / unprovable(domain-too-large) → NOT-APPLICABLE(reason)。
 *
 * 零依赖（同仓模块），Node >= 18。
 */

import { parseExpression, walk } from '../xlang-expr-parser.mjs';
import { matchSimplePattern } from './semantics.mjs';

// ---------------- NondomainError ----------------

/**
 * 守卫位置不可判定错误（§6 方向 (a)）。subject 进入分型 `nondomain:<subject>`。
 * 触发面：守卫中的方法调用（白名单与否均 nondomain——返回值不可静态判定）、
 * 未声明 / 未入域的标识符、不可解析的成员与下标访问。
 */
export class NondomainError extends Error {
  constructor(subject, message) {
    super(message ?? `nondomain: ${subject}`);
    this.name = 'NondomainError';
    this.subject = subject;
  }
}

// ---------------- xlangEq（§5(2) EQ-01/02/03/07） ----------------

/**
 * xlangEq(a, b) — == 与 === 共用（EQ-07：两运算符无语义分叉）。
 * - boolean 参与数值比较时按 0/1 强制（EQ-03：0 == false → true）。
 * - 数值跨 int/long/double/BigDecimal 表示统一为 Number 后相等（EQ-02）。
 * - 字符串与数字不跨型强制（EQ-01："1" == 1 → false）；其余跨型为 false。
 * - null 与 null 相等；null 与任何非 null 为 false。
 */
export function xlangEq(a, b) {
  if (a === null && b === null) return true;
  if (a === null || b === null) return false;
  const norm = (v) => (typeof v === 'boolean' ? (v ? 1 : 0) : v);
  const x = norm(a);
  const y = norm(b);
  if (typeof x === 'number' && typeof y === 'number') return x === y;
  if (typeof x === 'string' && typeof y === 'string') return x === y;
  if (typeof x === 'boolean' && typeof y === 'boolean') return x === y;
  return false; // 跨型（含 string vs number）不强制
}

// ---------------- evalExpr（AST 解释执行，封闭节点集） ----------------

function evalBinary(op, l, r) {
  switch (op) {
    case '==': case '===': return xlangEq(l, r);
    case '!=': case '!==': return !xlangEq(l, r);
    case '<': return l < r;
    case '>': return l > r;
    case '<=': return l <= r;
    case '>=': return l >= r;
    case '+': return l + r;
    case '-': return l - r;
    case '*': return l * r;
    case '/': return l / r; // EQ-04：JS Number 精确除，1/2 → 0.5（不截断整数商）
    case '%': return l % r;
    default:
      throw new Error(`evaluator: 未知二元运算符 "${op}"`);
  }
}

/**
 * evalExpr(node, env) — AST 解释执行。
 * - && / || 按 JS 式真值短路并**返回操作数值**（EQ-06，不布尔化）。
 * - 方法调用一律抛 NondomainError（§6：守卫位置方法返回值未知）。
 * - env 之外的标识符抛 NondomainError(name)。
 * - assign/program 不在守卫子集，抛错（动作求值不在本模块职责内）。
 */
export function evalExpr(node, env = {}) {
  switch (node.type) {
    case 'num': case 'str': case 'bool': return node.value;
    case 'null': return null;
    case 'ident': {
      if (Object.prototype.hasOwnProperty.call(env, node.name)) return env[node.name];
      throw new NondomainError(node.name);
    }
    case 'member': {
      const obj = evalExpr(node.object, env);
      if (obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, node.prop)) {
        return obj[node.prop];
      }
      throw new NondomainError(node.prop, `nondomain: member ".${node.prop}" 不可解析`);
    }
    case 'index': {
      const obj = evalExpr(node.object, env);
      const idx = evalExpr(node.index, env);
      if (obj != null && typeof obj === 'object' && Object.prototype.hasOwnProperty.call(obj, String(idx))) {
        return obj[String(idx)];
      }
      throw new NondomainError(String(idx), `nondomain: index "[${String(idx)}]" 不可解析`);
    }
    case 'call': {
      const name = node.method
        ?? (node.callee?.type === 'ident' ? node.callee.name : null);
      throw new NondomainError(name ?? '(anonymous-call)', `nondomain: 守卫位置方法调用 ${name ?? ''}() 返回值未知（§6 方向 (a)）`);
    }
    case 'unary': {
      if (node.op === '!') return !evalExpr(node.operand, env);
      const v = evalExpr(node.operand, env);
      return node.op === '-' ? -v : +v;
    }
    case 'binary': {
      if (node.op === '&&') {
        const l = evalExpr(node.left, env);
        return l ? evalExpr(node.right, env) : l; // EQ-06：返回决定真值的操作数值
      }
      if (node.op === '||') {
        const l = evalExpr(node.left, env);
        return l ? l : evalExpr(node.right, env);
      }
      return evalBinary(node.op, evalExpr(node.left, env), evalExpr(node.right, env));
    }
    default:
      throw new Error(`evaluator: AST 节点越界 "${node?.type}"（守卫子集为封闭表达式集）`);
  }
}

/**
 * evalBool(source, env) — 守卫真值（JS 式真值）。
 * source 为表达式文本（先 parseExpression）或已解析 AST。
 */
export function evalBool(source, env = {}) {
  const ast = typeof source === 'string' ? parseExpression(source) : source;
  return !!evalExpr(ast, env);
}

// ---------------- domain-resolver（§6 契约） ----------------

/** 显式 boolean 声明域的封闭识别集。 */
const BOOLEAN_TYPES = new Set(['boolean', 'java.lang.boolean']);

/**
 * resolveDomains(data) — 从 xdef data 的 var 声明解析变量域。
 * 返回 Map<name, { domain: [false, true] } | { nondomain: true, type }>：
 * 入域两类（§6 契约，WI16 起）：① 显式 boolean 声明；② WI16 xdef `<var valueSet="...">`
 * 显式有限值集声明（装载形态：Java Set<String> / 本仓 xdsl-loader string[]，字面集；
 * 权威注释见 entropy state-machine.xdef var 值集声明约定）。守卫字面量反推域不权威（禁用，§6）。
 */
export function resolveDomains(data) {
  const domains = new Map();
  const raw = data?.var ?? data?.vars ?? {};
  const entries = Array.isArray(raw) ? raw.map((v) => [v?.name, v]) : Object.entries(raw);
  for (const [key, v] of entries) {
    if (!v) continue;
    const name = v.name ?? key;
    const type = String(v.type ?? v.dataType ?? '').toLowerCase();
    if (BOOLEAN_TYPES.has(type)) {
      domains.set(name, { domain: [false, true] });
    } else {
      const vs = v.valueSet;
      const values = Array.isArray(vs) ? vs.map(String)
        : typeof vs === 'string' && vs.trim() !== '' ? vs.split(',').map((s) => s.trim())
        : null;
      if (values && values.length) domains.set(name, { domain: [...new Set(values)] });
      else domains.set(name, { nondomain: true, type: v.type ?? v.dataType ?? null });
    }
  }
  return domains;
}

// ---------------- extended 判定（§6 extended 层，收窄版） ----------------

/** 域积上限：枚举环境数超过即 domain-too-large（§6；不截断枚举）。 */
export const DOMAIN_PRODUCT_LIMIT = 1024;

const EXT_ASSUMPTIONS = [
  'domain-resolver 契约（§6）：枚举域 = xdef var 显式 boolean 声明或 WI16 显式值集声明（valueSet），守卫字面量反推禁用',
  '首匹配 = 声明序第一条事件匹配且守卫为真（§4 事实 1）',
  'guard 求值经 evaluator 子集（方法调用 → nondomain，§6 方向 (a)）',
];

function judgment(checks, id, verdict, extra = {}) {
  const approx = 'approx' in extra ? extra.approx : 'exact';
  checks.push({
    id,
    verdict,
    approx,
    polarity: extra.polarity ?? 'safety',
    ...(extra.reason !== undefined ? { reason: extra.reason } : {}),
    ...(extra.witness !== undefined ? { witness: extra.witness } : {}),
    ...(extra.message !== undefined ? { message: extra.message } : {}),
    assumptions: extra.assumptions ?? EXT_ASSUMPTIONS,
  });
}

function transitionList(raw) {
  const t = raw?.transition;
  if (t == null) return [];
  return Array.isArray(t) ? t.map((x, i) => [String(i), x]) : Object.entries(t);
}

/** 事件等价类探针：模式去星取核心；空核心（星号通配类）用任意探针。 */
function probeEvent(pattern) {
  if (pattern == null) return 'x';
  const core = String(pattern).replaceAll('*', '');
  return core || 'x';
}

function envProduct(names, domains, limit) {
  let size = 1;
  for (const n of names) size *= domains.get(n).domain.length;
  if (size > limit) return { tooLarge: true, envs: [] };
  let envs = [{}];
  for (const n of names) {
    const next = [];
    for (const env of envs) {
      for (const v of domains.get(n).domain) next.push({ ...env, [n]: v });
    }
    envs = next;
  }
  return { tooLarge: false, envs };
}

function descendInitialLocal(model, state, depth = 0) {
  if (depth > 64 || !state.isComposite || state.initial == null) return state;
  const sub = model.states.find(
    (s) => s.parentFullStateId === state.fullStateId && s.id === String(state.initial),
  );
  return sub ? descendInitialLocal(model, sub, depth + 1) : state;
}

/**
 * extendedChecks(model, data, opts) — extended 层判定（收窄版：显式 boolean 域 only）。
 * model = normalizeModel 产物；data = loadXdsl data（var 声明面）。
 * 返回 { checks, warns }：checks 为封闭键判定对象（§8；unprovable → NOT-APPLICABLE）。
 * 判定单位 = (叶子状态, 事件等价类) 域积枚举；复合状态迁移运行时对子事件不可见
 * （§4 事实 3），收窄版只对叶子状态判定。
 */
export function extendedChecks(model, data, opts = {}) {
  const limit = opts.domainProductLimit ?? DOMAIN_PRODUCT_LIMIT;
  const checks = [];
  const warns = [];
  const domains = resolveDomains(data);
  const swallow = model.ignoreUnknownTransition === true;

  // ---- 守卫收集与域分类（叶子状态的声明序迁移） ----
  const records = []; // { stateFullId, tid, event, when?, ast? }（未守卫迁移也在列：通配反例与恒真面）
  const nondomain = new Map(); // subject → 说明
  for (const st of model.states) {
    if (!st.isLeaf) continue;
    for (const [tid, t] of transitionList(st.raw)) {
      if (!t) continue;
      let when = null;
      let ast = null;
      if (t.when !== undefined) {
        when = String(t.when);
        try {
          ast = parseExpression(when);
        } catch (e) {
          nondomain.set(`parse-error:${st.fullStateId}#${t.id ?? tid}`, e.message);
          ast = undefined; // undefined = 解析失败（不参与枚举真值）
        }
      }
      walk(ast, (n) => {
        if (n.type !== 'ident') return;
        const d = domains.get(n.name);
        if (d && d.domain) return; // 显式 boolean 域 → 枚举
        nondomain.set(n.name, d?.type != null ? `declared ${d.type}` : 'undeclared/builtin-scope');
      });
      records.push({
        stateFullId: st.fullStateId,
        tid: t.id != null ? String(t.id) : String(tid),
        event: t.event != null ? String(t.event) : null,
        when,
        ast,
      });
    }
  }

  // ---- unprovable 分型：nondomain / domain-too-large → NOT-APPLICABLE（§8 映射） ----
  const unprovable = (id) => {
    if (nondomain.size) {
      const [subject, note] = [...nondomain.entries()][0];
      judgment(checks, id, 'NOT-APPLICABLE', {
        approx: undefined,
        reason: `nondomain:${subject}`,
        message: `unprovable(nondomain:${subject}) — ${note}；全部分型见 warns`,
      });
      for (const [s, n] of nondomain.entries()) warns.push(`WARN  ${id}: unprovable(nondomain:${s}) — ${n}`);
      return true;
    }
    return false;
  };

  const EXT_IDS = {
    e1: 'E1 守卫完全（extended，析取恒真或显式吞没）',
    e2: 'E2 死迁移（extended，∀env 无真守卫且无通配）',
    e3: 'E3 首匹配遮蔽（extended）',
    e4: 'E4 may-reachable（extended，approx=over）',
    e5: 'E5 终态吸收（extended，含开边）',
  };

  if (unprovable(EXT_IDS.e1)) {
    for (const id of [EXT_IDS.e2, EXT_IDS.e3, EXT_IDS.e4, EXT_IDS.e5]) unprovable(id);
    return { checks, warns };
  }

  const boolVars = [...new Set(
    records.flatMap((r) => {
      const names = [];
      walk(r.ast, (n) => {
        if (n.type === 'ident' && domains.get(n.name)?.domain) names.push(n.name);
      });
      return names;
    }),
  )].sort();
  const { tooLarge, envs } = envProduct(boolVars, domains, limit);
  if (tooLarge) {
    for (const id of Object.values(EXT_IDS)) {
      judgment(checks, id, 'NOT-APPLICABLE', {
        approx: undefined,
        reason: 'domain-too-large',
        message: `unprovable(domain-too-large) — 域积 ${2 ** boolVars.length} > 上限 ${limit}`,
      });
    }
    return { checks, warns };
  }

  // ---- 逐 (叶子状态, 事件等价类) 枚举 ----
  // singletons: stateFullId → [{tid, event, when, ast}]（该状态全部声明迁移，声明序）
  const byState = new Map();
  for (const r of records) {
    if (!byState.has(r.stateFullId)) byState.set(r.stateFullId, []);
    byState.get(r.stateFullId).push(r);
  }

  const deadClasses = [];    // ∀env 无真守卫且无通配迁移
  const openClasses = [];    // ∃env 无迁移被选中（守卫完全违例）
  const shadowed = [];       // { state, tid, by, env }（永非首匹配）
  let guardError = null;

  outer:
  for (const [stateFullId, list] of byState) {
    const patterns = [...new Set(list.map((r) => r.event))];
    for (const pat of patterns) {
      const probe = probeEvent(pat);
      const matching = list.filter(
        (r) => r.event == null || matchSimplePattern(probe, r.event),
      );
      let taut = true;
      let dead = true;
      for (const env of envs) {
        const trueIdx = [];
        for (let i = 0; i < matching.length; i++) {
          const r = matching[i];
          if (r.ast === null) { trueIdx.push(i); continue; } // 无 when = 无条件真（含通配迁移）
          if (r.ast === undefined) continue; // 解析失败：该迁移在此枚举面不贡献真值
          let v;
          try {
            v = evalExpr(r.ast, env);
          } catch (e) {
            if (e instanceof NondomainError) {
              nondomain.set(e.subject, '枚举期不可解析（成员/下标/调用）');
              guardError = EXT_IDS.e1;
              break outer;
            }
            throw e;
          }
          if (v) trueIdx.push(i);
        }
        if (!trueIdx.length) { taut = false; continue; }
        dead = false;
        const sel = trueIdx[0];
        for (const j of trueIdx.slice(1)) {
          const witness = shadowed.find((s) => s.state === stateFullId && s.tid === matching[j].tid);
          if (!witness) {
            shadowed.push({
              state: stateFullId,
              tid: matching[j].tid,
              by: matching[sel].tid,
              env: { ...env },
              event: pat,
            });
          }
        }
      }
      if (dead) deadClasses.push({ state: stateFullId, event: pat ?? '(通配)' });
      if (!taut) openClasses.push({ state: stateFullId, event: pat ?? '(通配)' });
    }
  }

  if (guardError) {
    for (const id of Object.values(EXT_IDS)) unprovable(id);
    return { checks, warns };
  }

  const fmtClass = (c) => `${c.state} :: ${c.event}`;

  // ---- E1 守卫完全：析取恒真 PASS；显式吞没 → NOT-APPLICABLE + WARN（不冒充完全） ----
  if (!records.length) {
    judgment(checks, EXT_IDS.e1, 'NOT-APPLICABLE', { approx: undefined, reason: 'no-transitions', message: '' });
  } else if (!openClasses.length) {
    judgment(checks, EXT_IDS.e1, 'PASS', { message: `守卫析取在 ${envs.length} 个枚举环境下恒真` });
  } else if (swallow) {
    judgment(checks, EXT_IDS.e1, 'NOT-APPLICABLE', {
      approx: undefined,
      reason: 'guard-completeness-swallowed',
      message: `ignoreUnknownTransition=true 显式吞没未覆盖环境（${openClasses.length} 类）——不冒充完全`,
    });
    for (const c of openClasses) warns.push(`WARN  ${EXT_IDS.e1}: 守卫不完全（吞没配置） ${fmtClass(c)}`);
  } else {
    judgment(checks, EXT_IDS.e1, 'FAIL', {
      message: `守卫析取非恒真：${openClasses.slice(0, 6).map(fmtClass).join('; ')}`,
    });
  }

  // ---- E2 死迁移：∀env 无真守卫且无通配迁移；吞没配置下降级 WARN ----
  if (!records.length) {
    judgment(checks, EXT_IDS.e2, 'NOT-APPLICABLE', { approx: undefined, reason: 'no-transitions', message: '' });
  } else if (!deadClasses.length) {
    judgment(checks, EXT_IDS.e2, 'PASS', { message: '无死迁移（每类事件存在使某守卫为真的环境或通配迁移）' });
  } else if (swallow) {
    judgment(checks, EXT_IDS.e2, 'PASS', {
      message: `死迁移 ${deadClasses.length} 类被 ignoreUnknownTransition=true 显式吞没——降级 WARN，不计 FAIL`,
    });
    for (const c of deadClasses) warns.push(`WARN  ${EXT_IDS.e2}: dead-transition（吞没配置） ${fmtClass(c)}`);
  } else {
    judgment(checks, EXT_IDS.e2, 'FAIL', {
      message: `dead-transition: ${deadClasses.slice(0, 6).map(fmtClass).join('; ')}`,
    });
  }

  // ---- E3 首匹配遮蔽：t₂ ∃env 真但永非首匹配，witness = env ----
  if (!records.length) {
    judgment(checks, EXT_IDS.e3, 'NOT-APPLICABLE', { approx: undefined, reason: 'no-transitions', message: '' });
  } else if (!shadowed.length) {
    judgment(checks, EXT_IDS.e3, 'PASS', { message: '无首匹配遮蔽' });
  } else {
    judgment(checks, EXT_IDS.e3, 'FAIL', {
      message: shadowed.slice(0, 6).map(
        (s) => `${s.state}#${s.tid} 被 ${s.by} 遮蔽（witness env=${JSON.stringify(s.env)}）`,
      ).join('; '),
    });
  }

  // ---- E4 may-reachable（approx=over）：守卫域枚举下的可达性 ----
  const resting = (s) => !(s.isComposite && s.initial != null); // 带 initial 的复合状态运行时不驻留
  const resolveIn = (containerKey, id) => model.states.find(
    (s) => s.parentFullStateId === containerKey && s.id === String(id),
  ) ?? null;
  const driveEdges = model.edges.filter(
    (e) => e.kind === 'sibling' && model.byId.get(e.from) && resting(model.byId.get(e.from)),
  );
  if (!driveEdges.length) {
    judgment(checks, EXT_IDS.e4, 'VACUOUS-BY-CONSTRUCTION', { reason: 'no-transitions', approx: 'under' });
  } else {
    const guardTrueForSomeEnv = (when) => {
      const ast = parseExpression(String(when));
      for (const env of envs) {
        if (evalExpr(ast, env)) return true;
      }
      return false;
    };
    const traversable = driveEdges.filter(
      (e) => e.when === undefined || guardTrueForSomeEnv(e.when),
    );
    const states = new Set(model.states.filter(resting).map((s) => s.fullStateId));
    const rootEntry = resolveIn(null, data.initial);
    const initial = rootEntry ? descendInitialLocal(model, rootEntry).fullStateId : String(data.initial ?? '');
    const reach = new Set([initial]);
    const queue = [initial];
    while (queue.length) {
      const cur = queue.shift();
      for (const e of traversable) {
        if (e.from !== cur || e.target == null) continue;
        const t0 = resolveIn(e.container, e.target);
        const to = t0 ? descendInitialLocal(model, t0).fullStateId : String(e.target);
        if (states.has(to) && !reach.has(to)) { reach.add(to); queue.push(to); }
      }
    }
    const unreachable = [...states].filter((s) => !reach.has(s));
    if (unreachable.length) {
      judgment(checks, EXT_IDS.e4, 'FAIL', {
        polarity: 'reach',
        approx: 'over',
        witness: `unreachable(may-reachable): [${unreachable.join(',')}]`,
        message: 'candidate-counterexample：may-reachable 过近似（域内存在使迁移可走的环境值）下伪报可能',
      });
    } else {
      judgment(checks, EXT_IDS.e4, 'PASS', { polarity: 'reach', approx: 'over', message: 'may-reachable：全部状态在守卫域枚举下可达' });
    }
  }

  // ---- E5 终态吸收（含开边）：终态叶子零事件驱动出边（无 event 属性即通配开边） ----
  const finals = model.states.filter((s) => s.isLeaf && s.final);
  if (!finals.length) {
    judgment(checks, EXT_IDS.e5, 'NOT-APPLICABLE', { approx: undefined, reason: 'no-final-state', message: '' });
  } else {
    const leaking = finals.filter((s) =>
      model.edges.some((e) => e.kind === 'sibling' && e.from === s.fullStateId));
    if (leaking.length) {
      judgment(checks, EXT_IDS.e5, 'FAIL', {
        message: `终态含出边（含通配开边）: [${leaking.map((s) => s.fullStateId).join(',')}]`,
      });
    } else {
      judgment(checks, EXT_IDS.e5, 'PASS', { message: '终态吸收：全部终态叶子无事件驱动出边（含开边）' });
    }
  }

  return { checks, warns };
}
