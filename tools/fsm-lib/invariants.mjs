/**
 * invariants.mjs — `meta.invariants` 声明模型与检查（不变量声明的合法性面）。
 *
 * 权威：docs/design/fsm-proof-toolchain.md §3（接口登记）/ §6（判定分层）；
 *       erp `app-erp-all/_dump/nop-app/nop/schema/biz/state-machine.xdef` 的 meta 注释
 *       （保留键 "invariants" 为不变量声明容器，xjson-map 内数组字段，逐条含 id/description
 *       与断言表达式；schema 不新增 invariant 子元素，fsm 运行时不消费）。
 *
 * 声明模型（钉死）：
 *   meta.invariants 必须是数组；每条是对象，封闭键 {id, description, assert}：
 *   - id 非空字符串，且在同一 scope 内唯一（root 与每个 fullStateId 各是一个 scope）；
 *   - description 可选字符串；
 *   - assert 非空字符串，字段名钉死为 `assert`（别名 `expression` 不接受 → unknown-field）。
 *
 * 封闭 code 集（恰好 4 个）：
 *   invariant-shape         meta 非对象 / invariants 非数组 / 条目非对象 /
 *                           id 缺失或重复 / description 非字符串 / assert 缺失、非字符串或为空
 *   invariant-unknown-field 条目含 {id, description, assert} 之外的键（含别名 expression）
 *   invariant-parse         parseExpression(assert) 抛错
 *   invariant-unknown-ident AST identifier ∉ 声明变量 ∪ 内建作用域（与 fsm-check S2 同口径；
 *                           状态 id 不是标识符）
 *
 * 本模块只做声明合法性 + AST 解析 + 作用域检查，不做模型级语义求值（不证明断言成立）。
 * 零依赖，Node >= 18。
 */

import { walk } from '../xlang-expr-parser.mjs';
import { rootMeta, stateMeta } from './semantics.mjs';

/** Closed finding code set (exactly these four). */
export const INVARIANT_CODES = ['invariant-shape', 'invariant-unknown-field', 'invariant-parse', 'invariant-unknown-ident'];

/** Closed declaration key set; `expression` is deliberately NOT an alias. */
export const DECLARATION_KEYS = ['id', 'description', 'assert'];

const isPlainObject = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const cmp = (a, b) => (a < b ? -1 : a > b ? 1 : 0);

function baseWhere(scope) {
  return scope === 'root' ? '/meta' : `/state/${scope.slice('state:'.length)}/meta`;
}

function whereFor(scope, index) {
  return `${baseWhere(scope)}/invariants[${index}]`;
}

/**
 * Every declared scope in model order: root first, then states carrying meta
 * (fullStateId scope, so nested states never collide across parents).
 */
function scopesOf(model) {
  const scopes = [{ scope: 'root', meta: rootMeta(model) }];
  for (const state of model?.states ?? []) {
    const meta = stateMeta(model, state.fullStateId);
    if (meta !== null) scopes.push({ scope: `state:${state.fullStateId}`, meta });
  }
  return scopes;
}

/** Raw entries of every well-typed invariants array: { scope, index, raw, where }. */
function* declarationEntries(model) {
  for (const { scope, meta } of scopesOf(model)) {
    if (!isPlainObject(meta) || !Array.isArray(meta.invariants)) continue;
    for (let i = 0; i < meta.invariants.length; i++) {
      yield { scope, index: i, raw: meta.invariants[i], where: whereFor(scope, i) };
    }
  }
}

/**
 * collectInvariants(model) -> [{ scope, id, description, assert, where }] sorted by (scope, id).
 * Pure projection of well-typed entries (non-object entries are skipped; shape errors are
 * checkInvariants' job). A scope is `root` or `state:<fullStateId>`.
 */
export function collectInvariants(model) {
  const out = [];
  for (const { scope, raw, where } of declarationEntries(model)) {
    if (!isPlainObject(raw)) continue;
    out.push({ scope, id: raw.id, description: raw.description, assert: raw.assert, where });
  }
  return out.sort((a, b) => cmp(String(a.scope), String(b.scope)) || cmp(String(a.id ?? ''), String(b.id ?? '')));
}

/** Declared variable names from the xdsl loader shape (object map or array). */
function normalizeVarNames(rawVars) {
  const names = new Set();
  if (Array.isArray(rawVars)) {
    for (const v of rawVars) if (v?.name) names.add(String(v.name));
  } else if (rawVars && typeof rawVars === 'object') {
    for (const [name, v] of Object.entries(rawVars)) names.add(String(v?.name ?? name));
  }
  return names;
}

function compareFindings(a, b) {
  return cmp(a.scope, b.scope) || cmp(a.id ?? '', b.id ?? '') || cmp(a.code, b.code) || cmp(a.message, b.message);
}

/**
 * checkInvariants(model, { parseExpression, builtinScope, varNames }) ->
 *   { declared, perScope: { root: n, 'state:<fullStateId>': n }, findings: [{ code, scope, id, where, message }] }
 *
 * `declared` counts entries in every invariants array (invalid entries included: they were
 * declared), `perScope` counts the same per scope and always carries `root`. `varNames`
 * comes from the call site's `data.var`; `builtinScope` is the caller's built-in identifier
 * set. Findings are sorted deterministically.
 */
export function checkInvariants(model, { parseExpression, builtinScope, varNames } = {}) {
  if (typeof parseExpression !== 'function') throw new Error('checkInvariants: parseExpression 必填');
  const builtin = new Set(builtinScope ?? []);
  const declaredVars = normalizeVarNames(varNames);
  const findings = [];
  const perScope = { root: 0 };
  let declared = 0;
  for (const { scope, meta } of scopesOf(model)) {
    if (!Object.prototype.hasOwnProperty.call(perScope, scope)) perScope[scope] = 0;
    if (meta === null || meta === undefined) continue;
    if (!isPlainObject(meta)) {
      findings.push({ code: 'invariant-shape', scope, id: null, where: baseWhere(scope), message: 'meta is not an object' });
      continue;
    }
    if (meta.invariants === undefined) continue;
    if (!Array.isArray(meta.invariants)) {
      findings.push({ code: 'invariant-shape', scope, id: null, where: `${baseWhere(scope)}/invariants`, message: 'meta.invariants is not an array' });
      continue;
    }
    const seenIds = new Set();
    meta.invariants.forEach((raw, i) => {
      const where = whereFor(scope, i);
      declared++;
      perScope[scope]++;
      if (!isPlainObject(raw)) {
        findings.push({ code: 'invariant-shape', scope, id: null, where, message: 'invariant entry is not an object' });
        return;
      }
      const id = typeof raw.id === 'string' && raw.id ? raw.id : null;
      if (id === null) {
        findings.push({ code: 'invariant-shape', scope, id: null, where, message: 'id is missing, not a string or empty' });
      } else if (seenIds.has(id)) {
        findings.push({ code: 'invariant-shape', scope, id, where, message: `duplicate id "${id}" in the same scope` });
      } else {
        seenIds.add(id);
      }
      if (raw.description !== undefined && typeof raw.description !== 'string') {
        findings.push({ code: 'invariant-shape', scope, id, where, message: 'description is not a string' });
      }
      for (const key of Object.keys(raw)) {
        if (!DECLARATION_KEYS.includes(key)) {
          findings.push({
            code: 'invariant-unknown-field', scope, id, where,
            message: `unknown field "${key}" (declaration keys: ${DECLARATION_KEYS.join(', ')})`,
          });
        }
      }
      if (typeof raw.assert !== 'string' || raw.assert.trim() === '') {
        findings.push({ code: 'invariant-shape', scope, id, where, message: 'assert is missing, not a string or empty' });
        return;
      }
      let ast;
      try {
        ast = parseExpression(raw.assert);
      } catch (e) {
        findings.push({ code: 'invariant-parse', scope, id, where, message: `assert parse failed: ${e.message}` });
        return;
      }
      const unknown = new Set();
      walk(ast, (n) => {
        if (n.type === 'ident' && !builtin.has(n.name) && !declaredVars.has(n.name)) unknown.add(n.name);
      });
      if (unknown.size) {
        findings.push({
          code: 'invariant-unknown-ident', scope, id, where,
          message: `unknown identifier(s): ${[...unknown].sort().join(', ')}`,
        });
      }
    });
  }
  findings.sort(compareFindings);
  return { declared, perScope, findings };
}
