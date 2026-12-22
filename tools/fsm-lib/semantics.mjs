/**
 * semantics.mjs — nop-fsm 运行时语义模型（§4 九条事实的 JS 归一化与判定面）。
 *
 * 权威：docs/design/fsm-proof-toolchain.md §3（接口登记）/ §4（九条事实，源码行号依据）/
 *       §9.2（变异类验收纪律）。本模块是库，不是判定器——不产出 verdict 四态，
 *       只产出封闭结果集与 findings；判定（PASS/FAIL）归消费方（fsm-check 接线属后续 WI）。
 *
 * 输入形态：xdsl-loader.loadXdsl 返回的 data（state/transition 按 xdef:unique-attr=id
 * 的递归唯一键索引；插入序 = 声明序）。也接受裸 data 对象（normalizeModel）。
 *
 * step 六类封闭结果集（§3 登记，不得私改）：
 *   { kind: 'transition' | 'ignored' | 'guard-error'
 *          | 'error:no-transition-for-event' | 'error:undefined-state'
 *          | 'error:unknown-state-value', from, to?, transitionId? }
 *
 * 边模型统一（§3）：{ id, from, container, event, when?, target, kind }，
 *   kind ∈ 'sibling' | 'onDone' | 'onError' | 'dead'。
 *
 * mergeDelta（§1 代码事实：DeltaResourceStore L124-153 文件级 first-hit 替换；
 *   DeltaMerger / XDslExtender：仅在 x:extends 时节点级合并，x:override 封闭操作符）。
 *
 * 零依赖，Node >= 18。
 */

import { parseXmlLoose, XNode } from '../xml-loose.mjs';

// ---------------- 事件等价类（StringHelper.matchSimplePattern 代码事实，§4 事实 2 纠正口径） ----------------
// 依据：nop-commons StringHelper L2150-2168（2.0.0-SNAPSHOT）：
//   str/pattern 为 null → false；pattern '*' 或 '**' → 全匹配；'*x*' → str.contains(x)；
//   '*x' → str 以 x 结尾；'x*' → str 以 x 开头；其余字面 equals。
//   空字符串事件**不**匹配一切：仅命中 '*'/'**' 模式与同字面迁移；迁移无 event 属性才是通配。
export function matchSimplePattern(str, pattern) {
  if (str == null || pattern == null) return false;
  if (pattern.startsWith('*')) {
    if (pattern.length === 1 || pattern === '**') return true;
    if (pattern.endsWith('*')) return str.includes(pattern.slice(1, pattern.length - 1));
    return str.endsWith(pattern.slice(1));
  } else if (pattern.endsWith('*')) {
    return str.startsWith(pattern.slice(0, pattern.length - 1));
  }
  return str === pattern;
}

// ---------------- stateValueType 转换（StateMachineModel.normalizeStateValue 代码事实） ----------------
// 依据：StateMachineModel L77-84：stateValueType 缺省 StdDataType.STRING。
const STATE_VALUE_TYPES = ['STRING', 'INT', 'BOOLEAN'];

export function convertStateValue(value, dataType) {
  const t = dataType == null ? 'STRING' : String(dataType).toUpperCase();
  switch (t) {
    case 'STRING': return String(value);
    case 'INT': {
      const n = Number(value);
      if (!Number.isInteger(n)) return { __error: `state-value-not-int: ${String(value)}` };
      return n;
    }
    case 'BOOLEAN': {
      if (value === true || value === 'true') return true;
      if (value === false || value === 'false') return false;
      return { __error: `state-value-not-boolean: ${String(value)}` };
    }
    default:
      return { __error: `unknown-stateValueType: ${dataType}` };
  }
}

// ---------------- normalizeModel ----------------

const EDGE_KINDS = ['sibling', 'onDone', 'onError', 'dead'];

/** 裸 state 索引 → 声明序条目数组（JS 对象键插入序 = 声明序）。 */
function stateEntries(states) {
  if (states == null) return [];
  if (Array.isArray(states)) return states.map((s) => [s?.id, s]);
  return Object.entries(states);
}

function transitionEntries(transitions) {
  if (transitions == null) return [];
  if (Array.isArray(transitions)) return transitions.map((t) => [t?.id, t]);
  return Object.entries(transitions);
}

/**
 * normalizeModel(input) — input: loadXdsl 结果（{data}）或裸 data。
 * 返回封闭键模型：
 *   { stateValueType, ignoreUnknownTransition, meta, states[], byId, stateValueIndex, edges[],
 *     findings[], unsupported[], stats }
 * meta: { root: <根级 meta 值或 null>, byState: {<fullStateId>: <状态级 meta 值>} } —— 只搬运
 *       xdsl-loader 已解析的 xjson-map，不解释内容；byState 只含带 meta 的状态。
 *       消费方用 rootMeta() / stateMeta() 空安全访问。
 * findings 封闭码：duplicate-state-value | state-value-convert-error | unknown-stateValueType
 *                | composite-transition-invisible
 * unsupported 封闭码：always-semantics-unconfirmed（§4 事实 9：不参与判定、不 PASS）
 */
export function normalizeModel(input) {
  const data = input && input.data ? input.data : input;
  if (!data || typeof data !== 'object') throw new Error('normalizeModel: 需要 loadXdsl data 对象');

  const findings = [];
  const unsupported = [];
  const states = [];
  const byId = new Map();          // fullStateId → state
  const stateValueIndex = new Map();
  const byStateMeta = {};

  const stateValueType = data.stateValueType;
  if (stateValueType != null && !STATE_VALUE_TYPES.includes(String(stateValueType).toUpperCase())) {
    findings.push({ code: 'unknown-stateValueType', where: '/', message: String(stateValueType) });
  }

  function addStateValue(state) {
    const raw = state.raw.stateValue != null ? state.raw.stateValue : state.fullStateId;
    const converted = convertStateValue(raw, stateValueType);
    if (converted && typeof converted === 'object' && converted.__error) {
      findings.push({ code: 'state-value-convert-error', where: state.fullStateId, message: converted.__error });
      return undefined;
    }
    state.stateValue = converted;
    const old = stateValueIndex.get(converted);
    if (old != null) {
      // §4 事实 9 / StateMachineModel L52-58：查重发生在转换之后
      findings.push({
        code: 'duplicate-state-value',
        where: state.fullStateId,
        message: `stateValue=${String(converted)} 与 ${old.fullStateId} 冲突`,
      });
      return undefined;
    }
    stateValueIndex.set(converted, state);
    return converted;
  }

  function walk(entries, parentId, containerKey) {
    for (const [id, raw] of entries) {
      if (!raw || id == null) continue;
      const fullStateId = parentId == null ? String(id) : `${parentId}/${id}`;
      const childEntries = stateEntries(raw.state);
      const state = {
        id: String(id),
        fullStateId,
        parentFullStateId: parentId,
        containerKey, // target 解析容器：父状态 fullStateId，顶层为 null
        isComposite: childEntries.length > 0,
        isLeaf: childEntries.length === 0,
        final: raw.final === true,
        initial: raw.initial != null ? String(raw.initial) : null,
        onDone: raw.onDone != null ? String(raw.onDone) : null,
        onError: raw.onError != null ? String(raw.onError) : null,
        raw,
      };
      states.push(state);
      byId.set(fullStateId, state);
      if (raw.meta !== undefined) {
        // defineProperty keeps keys like "__proto__" as ordinary own entries
        Object.defineProperty(byStateMeta, fullStateId, { value: raw.meta, enumerable: true, configurable: true, writable: true });
      }
      addStateValue(state);
      if (state.isComposite) {
        walk(childEntries, fullStateId, fullStateId);
      }
    }
  }
  walk(stateEntries(data.state), null, null);

  // 子容器索引：containerKey → id → state（target 解析用）
  function containerIndex(containerKey) {
    const index = new Map();
    for (const s of states) {
      if (s.parentFullStateId === containerKey) index.set(s.id, s);
    }
    return index;
  }

  const edges = [];
  for (const state of states) {
    for (const [tid, t] of transitionEntries(state.raw.transition)) {
      if (!t) continue;
      const event = t.event != null ? String(t.event) : null;
      let kind = 'sibling';
      // §4 事实 3：复合状态上的迁移对子状态内事件不可见——target 落自身子容器即死迁移
      if (state.isComposite) {
        const own = containerIndex(state.fullStateId);
        if (t.target != null && own.has(String(t.target))) {
          kind = 'dead';
          findings.push({
            code: 'composite-transition-invisible',
            where: `${state.fullStateId}#${t.id ?? tid}`,
            message: `target=${t.target} 落在发起复合状态的自身子容器`,
          });
        }
      }
      const edge = {
        id: t.id != null ? String(t.id) : String(tid),
        from: state.fullStateId,
        container: state.containerKey,
        event,
        target: t.target != null ? String(t.target) : null,
        kind,
      };
      if (t.when !== undefined) edge.when = t.when;
      if (!EDGE_KINDS.includes(kind)) throw new Error(`normalizeModel: 边 kind 越界 "${kind}"`);
      edges.push(edge);
      if (event === 'always') {
        // §4 事实 9：always 是普通事件串、无自动触发实现——登记 unsupported，不 PASS
        unsupported.push({ code: 'always-semantics-unconfirmed', where: `${state.fullStateId}#${edge.id}` });
      }
    }
    // §4 事实 7：onDone 从终态叶子读取；复合状态上的 onDone 被忽略
    if (state.isLeaf && state.final && state.onDone != null && state.onDone !== state.id) {
      edges.push({
        id: `${state.id}::onDone`,
        from: state.fullStateId,
        container: state.containerKey,
        event: null,
        target: state.onDone,
        kind: 'onDone',
      });
    }
    if (state.onError != null) {
      // 归一化登记（边模型统一面）；step 不调度该路径（计划 Deferred：action 失败回退不建模）
      edges.push({
        id: `${state.id}::onError`,
        from: state.fullStateId,
        container: state.containerKey,
        event: null,
        target: state.onError,
        kind: 'onError',
      });
    }
  }

  return {
    stateValueType: stateValueType == null ? null : String(stateValueType).toUpperCase(),
    ignoreUnknownTransition: data.ignoreUnknownTransition === true,
    meta: { root: data.meta !== undefined ? data.meta : null, byState: byStateMeta },
    states,
    byId,
    stateValueIndex,
    edges,
    findings,
    unsupported,
    stats: {
      topStates: states.filter((s) => s.parentFullStateId == null).length,
      compositeStates: states.filter((s) => s.isComposite).length,
      leafStates: states.filter((s) => s.isLeaf).length,
      finalLeafStates: states.filter((s) => s.isLeaf && s.final).length,
      edges: edges.length,
    },
  };
}

/** Root-level meta value (null when the model declares none or carries no meta carrier). */
export function rootMeta(model) {
  const value = model?.meta?.root;
  return value === undefined ? null : value;
}

/** State-level meta value by fullStateId (null when absent; never reads `state.meta`). */
export function stateMeta(model, fullStateId) {
  const byState = model?.meta?.byState;
  if (!byState || typeof byState !== 'object') return null;
  const key = String(fullStateId);
  if (!Object.prototype.hasOwnProperty.call(byState, key)) return null;
  const value = byState[key];
  return value === undefined ? null : value;
}

// ---------------- step ----------------

/**
 * step(model, stateValue, event, opts) — 六类封闭结果集。
 * opts: { guardEval?, ignoreUnknownTransition? }
 * - guardEval(when, ctx)：守卫求值注入（求值器归 WI9）；异常 → 'guard-error'（§4 事实 6，
 *   不被 doTransit try/catch 捕获——与吞没/异常不同路径）。真值判定按 §5(2) JS 式真值。
 * - ignoreUnknownTransition 缺省取模型声明（§4 事实 8 / StateMachine L123-129）。
 */
export function step(model, stateValue, event, opts = {}) {
  if (!model || !model.stateValueIndex) throw new Error('step: 需要 normalizeModel 产物');
  const ignoreUnknown = opts.ignoreUnknownTransition != null
    ? opts.ignoreUnknownTransition === true
    : model.ignoreUnknownTransition === true;

  const key = convertStateValue(stateValue, model.stateValueType);
  const errKey = key && typeof key === 'object' && key.__error;
  const fromState = errKey ? undefined : model.stateValueIndex.get(key);
  if (errKey || !fromState) {
    return { kind: 'error:unknown-state-value', from: errKey ? String(stateValue) : key };
  }
  const from = fromState.stateValue;

  // §4 事实 1：首匹配 = 声明序第一条事件匹配且守卫为真；§4 事实 3：只遍历当前叶子的迁移
  const candidates = transitionEntries(fromState.raw.transition).map(([, t]) => t).filter(Boolean);
  let selected = null;
  for (const t of candidates) {
    // §4 事实 2：迁移无 event 属性 = 通配；有 event 按等价类匹配
    if (t.event != null && !matchSimplePattern(event, String(t.event))) continue;
    if (t.when !== undefined) {
      if (typeof opts.guardEval !== 'function') {
        throw new Error(`step: 迁移 ${t.id ?? '(unnamed)'} 声明 when，但 opts.guardEval 未注入`);
      }
      let pass;
      try {
        pass = opts.guardEval(t.when, { from: fromState, event, transition: t });
      } catch (e) {
        // §4 事实 6：守卫异常独立结果类
        return { kind: 'guard-error', from, transitionId: t.id != null ? String(t.id) : null };
      }
      if (!pass) continue;
    }
    selected = t;
    break;
  }

  if (!selected) {
    // §4 事实 8：ignoreUnknownTransition 吞没 vs no-transition-for-event
    return ignoreUnknown
      ? { kind: 'ignored', from }
      : { kind: 'error:no-transition-for-event', from };
  }

  const transitionId = selected.id != null ? String(selected.id) : null;
  if (selected.target == null) {
    // target 缺省：运行时执行 invoke/actions 后不移动状态
    return { kind: 'transition', from, transitionId };
  }

  // §4 事实 4：target 在发起方父容器内解析，找不到 → undefined-state
  const resolved = resolveInContainer(model, fromState.containerKey, selected.target);
  if (!resolved) return { kind: 'error:undefined-state', from };

  // enterState：复合状态沿 initial 下降（StateMachine L208-231）
  const entered = descendInitial(model, resolved);
  if (!entered) return { kind: 'error:undefined-state', from };

  // §4 事实 7：终态叶子 onDone 在叶子父容器内解析；onDone 指向自身 → 忽略
  const finalState = followOnDone(model, entered);
  if (!finalState) return { kind: 'error:undefined-state', from };

  return { kind: 'transition', from, to: finalState.stateValue, transitionId };
}

function resolveInContainer(model, containerKey, targetId) {
  const id = String(targetId);
  for (const s of model.states) {
    if (s.parentFullStateId === containerKey && s.id === id) return s;
  }
  return null;
}

function descendInitial(model, state, depth = 0) {
  if (depth > 64) return null; // initial 环：超出运行时可观测行为，按解析失败处理
  if (!state.isComposite || state.initial == null) return state;
  const sub = resolveInContainer(model, state.fullStateId, state.initial);
  if (!sub) return null;
  return descendInitial(model, sub, depth + 1);
}

function followOnDone(model, state, depth = 0) {
  if (depth > 64) return null; // onDone 环
  if (!(state.isLeaf && state.final && state.onDone != null && state.onDone !== state.id)) return state;
  const next = resolveInContainer(model, state.containerKey, state.onDone);
  if (!next) return null;
  const entered = descendInitial(model, next);
  if (!entered) return null;
  return followOnDone(model, entered, depth + 1);
}

// ---------------- mergeDelta ----------------

// §1 代码事实：DeltaResourceStore L124-153 文件级 first-hit（tenant → _delta/{layer} 声明序 → base），
// 非文件叠加；节点级合并仅在 x:extends 时走 XDslExtender/DeltaMerger。
// x:override 封闭操作符子集（DeltaMerger L78-111；MERGE_SUPER/BOUNDED_MERGE 不在实现子集内）：
const OVERRIDE_OPS = ['MERGE', 'REPLACE', 'REMOVE', 'APPEND', 'PREPEND', 'MERGE_REPLACE'];
const DEFAULT_OVERRIDE = 'MERGE'; // DeltaMerger L49：无显式 x:override 缺省 MERGE

/**
 * mergeDelta({ tenant, layers, base }) — tenant/layers/base 均为 XML 文本或 null/undefined。
 * 返回封闭键结果：
 *   { root: XNode, source: 'tenant' | `layer:${i}` | 'base', usedXextends: bool,
 *     findings: [{code:'xdef-final-override', where, message?}], operators: string[] }
 * - 选层：候选序列中第一个非空文件即有效文件（文件级替换，不叠加）。
 * - 有效文件根带 x:extends 时与 base 文档做单层节点合并（unique-attr=id 对齐）。
 * - 节点无 x:override → 缺省 MERGE；未知操作符（含 MERGE_SUPER/BOUNDED_MERGE）→
 *   抛 unimplemented-override，不静默。
 * - 无 defNode（delta 节点在 base 无对应）→ 缺省规则钉死：追加保留（XDslExtender 行为面）。
 * - base 节点带 xdef:final 而被 delta 覆盖 → finding 'xdef-final-override'。
 */
export function mergeDelta({ tenant, layers, base }) {
  const candidates = [];
  if (tenant != null && tenant !== '') candidates.push({ source: 'tenant', text: tenant });
  for (const [i, text] of (layers ?? []).entries()) {
    if (text != null && text !== '') candidates.push({ source: `layer:${i}`, text });
  }
  if (base != null && base !== '') candidates.push({ source: 'base', text: base });
  if (!candidates.length) throw new Error('mergeDelta: tenant/layers/base 全为空');

  const selected = candidates[0];
  const root = parseXmlLoose(selected.text);
  const findings = [];
  const operators = [];

  if (!root.attr('x:extends')) {
    return { root, source: selected.source, usedXextends: false, findings, operators };
  }

  // x:extends：与 base 文档单层节点合并（XDslExtender/DeltaMerger 行为面）
  if (base == null || base === '') throw new Error('mergeDelta: x:extends 需要 base 文档');
  const baseRoot = parseXmlLoose(base);
  mergeAttrs(baseRoot, root); // 根属性：delta 覆盖 base
  mergeChildren(root, baseRoot, root.attr('x:override') ?? DEFAULT_OVERRIDE, findings, operators, '/');
  return { root: baseRoot, source: selected.source, usedXextends: true, findings, operators };
}

/** 唯一键：id 属性优先，退 name，再退 null（无键按位置对齐）。 */
function uniqueKey(node) {
  return node.attr('id') ?? node.attr('name') ?? null;
}

function baseChildMap(baseNode) {
  const map = new Map(); // key → { node, index }
  baseNode.elements().forEach((c, index) => {
    const key = uniqueKey(c);
    if (key != null && !map.has(key)) map.set(key, { node: c, index });
  });
  return map;
}

function mergeChildren(deltaNode, baseNode, defaultOp, findings, operators, path) {
  const baseMap = baseChildMap(baseNode);
  const deltaChildren = deltaNode.elements();
  const deltasByKey = new Map();
  for (const d of deltaChildren) {
    const key = uniqueKey(d);
    if (key != null && !deltasByKey.has(key)) deltasByKey.set(key, d);
  }

  // 对 base 侧每个子节点施加合并
  for (const [key, { node: b, index }] of baseMap) {
    const d = deltasByKey.get(key);
    if (!d) continue; // 无 delta 对应：base 原样保留
    const op = String(d.attr('x:override') ?? defaultOp).toUpperCase();
    operators.push(`${path}<${b.tag} id=${key}> ${op}`);
    if (!OVERRIDE_OPS.includes(op)) {
      throw new Error(`unimplemented-override: x:override="${op}"（封闭子集: ${OVERRIDE_OPS.join('/')}）at ${path}<${b.tag} id=${key}>`);
    }
    if (b.attr('xdef:final') != null && op !== 'REMOVE') {
      // xdef:final 禁覆盖（XDslExtender/DeltaMerger final 面）
      findings.push({ code: 'xdef-final-override', where: `${path}<${b.tag} id=${key}>`, message: `op=${op}` });
      continue;
    }
    applyOverride(baseNode, b, d, op, defaultOp, findings, operators, path);
  }

  // 无 defNode（delta 独有节点）→ 缺省规则：追加保留
  for (const d of deltaChildren) {
    const key = uniqueKey(d);
    if (key != null && baseMap.has(key)) continue;
    baseNode.children.push(d);
    d.parent = baseNode;
    operators.push(`${path}<${d.tag} id=${key ?? '(no-key)'}> APPEND(no-defNode)`);
  }
}

function applyOverride(baseNode, b, d, op, defaultOp, findings, operators, path) {
  const childPath = `${path}<${b.tag} id=${uniqueKey(b) ?? '?'}>`;
  switch (op) {
    case 'REMOVE': {
      baseNode.children = baseNode.children.filter((c) => c !== b);
      break;
    }
    case 'REPLACE': {
      const i = baseNode.children.indexOf(b);
      if (i >= 0) baseNode.children[i] = d;
      d.parent = baseNode;
      break;
    }
    case 'APPEND': {
      b.children.push(...d.elements());
      break;
    }
    case 'PREPEND': {
      b.children.unshift(...d.elements());
      break;
    }
    case 'MERGE':
    case 'MERGE_REPLACE': {
      // 本仓抽象层：属性级 delta 覆盖 + 子节点递归合并（MERGE 与 MERGE_REPLACE 的
      // 子节点缺省操作符差异在本层不区分——两操作符均在封闭子集内、合并结果一致）
      mergeAttrs(b, d);
      mergeChildren(d, b, defaultOp, findings, operators, childPath);
      break;
    }
    default:
      throw new Error(`unimplemented-override: x:override="${op}"`);
  }
}

function mergeAttrs(baseNode, deltaNode) {
  for (const [n, v] of deltaNode.attrs) {
    const i = baseNode.attrs.findIndex(([name]) => name === n);
    if (i >= 0) baseNode.attrs[i] = [n, v];
    else baseNode.attrs.push([n, v]);
  }
}

export { XNode };
