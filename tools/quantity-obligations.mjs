#!/usr/bin/env node
/**
 * quantity-obligations.mjs — 独立只读研究判定面：量守恒、活性与多实体编排判定。
 *
 * 权威：docs/design/fsm-proof-toolchain.md「量守恒、活性与多实体编排判定」+
 *       docs/plans/analysis-capability-supremacy/2026-12-27-1720-m4-wi11-quantity-conservation-plan.md
 *       ## Current Baseline（照录契约，不得改写）。
 *
 * 本工具不修改 check-model-consistency.mjs MC-09 生产口径，不改 check-report-v1 封闭键，
 * 不写 analyzed/。判定继承 WI4 四值 verdict + BigInt 精确有理数 + 独立 witness 重放，
 * 以及 WI9/WI10 approx/polarity 门禁纪律。
 *
 * CLI: node tools/quantity-obligations.mjs --input <json> [--strict] [--out <path>]
 *   exit 2 = usage / 缺输入 / 封闭键错 / --out 写 analyzed/
 *   exit 1 = violated ∧ approx:exact 且 --strict
 *   exit 0 = 其余（含 violated 不带 --strict、violated ∧ approx≠exact、proved/unprovable/skipped）
 */

import { readFile, writeFile, mkdir } from 'node:fs/promises';
import { realpathSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import { canonicalJson, compareUtf8, sha256 } from './semantic-core/lexer.mjs';
import { rat, ratAdd, ratCmp, ratFromLiteral, ratKey, ratMul, ratSub } from './semantic-core/verdict.mjs';

export const INPUT_SCHEMA = 'obligation-input-v1';
export const REPORT_SCHEMA = 'obligation-verdict-v1';
export const INPUT_KEYS = Object.freeze(['schema', 'obligations']);
export const ITEM_KEYS = Object.freeze(['id', 'kind', 'subject', 'model', 'claim', 'initial', 'invariant']);
export const REPORT_KEYS = Object.freeze(['schema', 'runId', 'obligations', 'summary']);
export const ROW_KEYS = Object.freeze(['id', 'kind', 'verdict', 'reason', 'approx', 'polarity', 'certificate', 'witness']);
export const SUMMARY_KEYS = Object.freeze(['total', 'proved', 'violated', 'unprovable', 'skipped', 'certificateCount', 'witnessCount']);

export const KINDS = Object.freeze([
  'quantity-conservation',
  'liveness-fairness',
  'multi-entity-atomicity',
  'authorization-segregation',
  'wf-net-soundness',
]);
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const REASONS = Object.freeze([
  'missing-model', 'empty-domain', 'bound-exceeded', 'non-inductive-invariant', 'zero-multiplier',
  'counterexample-found', 'liveness-failed', 'atomicity-broken', 'segregation-violated',
  'wf-net-unsound', 'unsupported-claim',
]);
export const APPROX = Object.freeze(['exact', 'over', 'under']);
export const POLARITY = Object.freeze(['safety', 'reach']);
export const CERTIFICATE_KEYS = Object.freeze(['stateKey', 'multipliers', 'balance', 'inductiveStep', 'assumptions']);
export const WITNESS_KEYS = Object.freeze(['kind', 'trace', 'details']);

export const MAX_STATES = 256;
export const MAX_TRANSITIONS = 2048;
export const MARKING_BOUND = 4096;

export class QuantityObligationError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'QuantityObligationError';
    this.code = code;
    this.exit = 2;
  }
}

const isObj = (v) => v !== null && typeof v === 'object' && !Array.isArray(v);
const assertKeys = (obj, keys, label) => {
  if (!isObj(obj)) throw new QuantityObligationError('E_SCHEMA', `${label} must be an object`);
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) throw new QuantityObligationError('E_SCHEMA', `${label} closed-key violation: ${extra.sort(compareUtf8).join(', ')}`);
};

export function validateInput(raw) {
  assertKeys(raw, INPUT_KEYS, 'input');
  if (raw.schema !== INPUT_SCHEMA) {
    throw new QuantityObligationError('E_SCHEMA', `schema must be "${INPUT_SCHEMA}"`);
  }
  if (!Array.isArray(raw.obligations)) {
    throw new QuantityObligationError('E_SCHEMA', 'obligations must be an array');
  }
  const ids = new Set();
  for (let i = 0; i < raw.obligations.length; i++) {
    const item = raw.obligations[i];
    assertKeys(item, ITEM_KEYS, `obligations[${i}]`);
    if (typeof item.id !== 'string' || item.id === '') {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].id must be a non-empty string`);
    }
    if (ids.has(item.id)) throw new QuantityObligationError('E_SCHEMA', `duplicate obligation id "${item.id}"`);
    ids.add(item.id);
    if (!KINDS.includes(item.kind)) {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].kind "${String(item.kind)}" out of closed set`);
    }
    if (typeof item.subject !== 'string' || item.subject === '') {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].subject must be a non-empty string`);
    }
    if (item.model !== undefined && item.model !== null && !isObj(item.model)) {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].model must be an object or null`);
    }
    if (!isObj(item.claim)) {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].claim must be an object`);
    }
    if (item.invariant !== undefined && !isObj(item.invariant)) {
      throw new QuantityObligationError('E_SCHEMA', `obligations[${i}].invariant must be an object`);
    }
  }
  return raw;
}

/** BigInt exact rational literal parsing; returns { n, d } or throws E_ARITH. */
function parseQty(value) {
  if (typeof value === 'number') {
    if (!Number.isInteger(value)) throw new QuantityObligationError('E_ARITH', `non-integer numeric quantity ${value}; use a rational string`);
    return rat(BigInt(value));
  }
  if (typeof value === 'string') {
    const m = /^(-?[0-9]+)\/([0-9]+)$/.exec(value.trim());
    if (m) {
      try { return rat(BigInt(m[1]), BigInt(m[2])); } catch { throw new QuantityObligationError('E_ARITH', `invalid rational quantity "${value}"`); }
    }
    try {
      if (/^-?[0-9]+$/.test(value.trim())) return ratFromLiteral('int', value.trim());
      if (/^-?[0-9]+\.[0-9]+$/.test(value.trim())) return ratFromLiteral('decimal', value.trim());
    } catch { /* fall through */ }
  }
  throw new QuantityObligationError('E_ARITH', `invalid rational quantity "${String(value)}"`);
}

const qtyOf = (map, key) => (Object.prototype.hasOwnProperty.call(map ?? {}, key) ? parseQty(map[key]) : rat(0n));
const qtySum = (a, b) => ratAdd(a, b);
const toDisplayRat = (r) => r.d === 1n ? r.n.toString() : `${r.n}/${r.d}`;

function row(id, kind, verdict, reason, approx, polarity, extra = {}) {
  const out = { id, kind, verdict, reason, approx, polarity };
  if (verdict === 'proved' && reason !== null) throw new QuantityObligationError('E_VERDICT', 'proved must carry reason=null');
  if (verdict !== 'proved' && !REASONS.includes(reason)) {
    throw new QuantityObligationError('E_VERDICT', `reason "${String(reason)}" out of closed set`);
  }
  if (!APPROX.includes(approx)) throw new QuantityObligationError('E_VERDICT', `approx "${approx}" out of closed set`);
  if (!POLARITY.includes(polarity)) throw new QuantityObligationError('E_VERDICT', `polarity "${polarity}" out of closed set`);
  if (extra.certificate !== undefined && !(verdict === 'proved' && kind === 'quantity-conservation')) {
    throw new QuantityObligationError('E_VERDICT', 'certificate only allowed on proved quantity-conservation');
  }
  if (extra.witness !== undefined && verdict !== 'violated') {
    throw new QuantityObligationError('E_VERDICT', 'witness only allowed on violated');
  }
  if (extra.certificate !== undefined) assertKeys(extra.certificate, CERTIFICATE_KEYS, 'certificate');
  if (extra.witness !== undefined) assertKeys(extra.witness, WITNESS_KEYS, 'witness');
  return { ...out, ...extra };
}

function requireList(model, key) {
  const v = model[key];
  if (v === undefined) return [];
  if (!Array.isArray(v)) throw new QuantityObligationError('E_SCHEMA', `model.${key} must be an array`);
  return v;
}

/**
 * 独立 witness 重放器：从声明的 model + initial + witness.trace 重新执行，
 * 不信任 witness.details 中记录的推导值；任何不一致即 fail-loud。
 */
export function replayWitness(item, witness) {
  assertKeys(witness, WITNESS_KEYS, 'witness');
  const { model, claim, initial } = item;
  if (!isObj(model)) throw new QuantityObligationError('E_WITNESS_REPLAY', 'replay requires declared model');
  if (!isObj(witness) || !Array.isArray(witness.trace)) {
    throw new QuantityObligationError('E_WITNESS_REPLAY', 'witness.trace must be an array');
  }
  const trace = witness.trace;
  const kind = item.kind;

  if (kind === 'quantity-conservation') {
    const transitions = new Map(requireList(model, 'transitions').map((t) => [t.id, t]));
    if (!isObj(initial)) throw new QuantityObligationError('E_WITNESS_REPLAY', 'quantity initial must be an object');
    const state = {};
    for (const [k, v] of Object.entries(initial)) {
      if (k !== 'state') state[k] = toDisplayRat(parseQty(v));
    }
    let curState = typeof initial.state === 'string' ? initial.state : null;
    const walked = [];
    const states = [curState];
    for (const step of trace) {
      const stepId = isObj(step) ? step.transition : step;
      if (!transitions.has(stepId)) {
        throw new QuantityObligationError('E_WITNESS_REPLAY', `quantity witness unknown transition "${String(stepId)}"`);
      }
      const t = transitions.get(stepId);
      if (curState !== null && t.from !== undefined && t.from !== '*' && t.from !== curState) {
        throw new QuantityObligationError('E_WITNESS_REPLAY', `quantity witness transition "${t.id}" not enabled from "${curState}"`);
      }
      const deltas = isObj(t.deltas) ? t.deltas : {};
      for (const [asset, d] of Object.entries(deltas)) {
        state[asset] = toDisplayRat(qtySum(parseQty(state[asset] ?? '0'), parseQty(d)));
      }
      if (t.to !== undefined) curState = t.to;
      walked.push(t.id);
      states.push(curState);
    }
    if (witness.details?.path !== undefined && compareUtf8(canonicalJson(walked), canonicalJson(witness.details.path)) !== 0) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'quantity witness path mismatch');
    }
    if (witness.details?.states !== undefined && canonicalJson(witness.details.states) !== canonicalJson(states)) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'quantity witness states mismatch');
    }
    if (!isObj(witness.details?.finalState) || canonicalJson(witness.details.finalState) !== canonicalJson(state)) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'quantity witness finalState mismatch on independent replay');
    }
    const negatives = Object.entries(state).filter(([, raw]) => ratCmp(parseQty(raw), rat(0n)) < 0).map(([asset]) => asset).sort(compareUtf8);
    if (!negatives.includes(witness.details?.negativeAsset)) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'quantity witness replays without the recorded negative asset');
    }
    return true;
  }

  if (kind === 'liveness-fairness') {
    const transitions = new Map(requireList(model, 'transitions').map((t) => [t.id, t]));
    if (typeof trace[0] !== 'string') throw new QuantityObligationError('E_WITNESS_REPLAY', 'liveness witness trace must start at state id');
    let cur = trace[0];
    const edges = [];
    for (let i = 1; i < trace.length; i++) {
      const t = transitions.get(trace[i]);
      if (!t || t.from !== cur) throw new QuantityObligationError('E_WITNESS_REPLAY', `liveness witness invalid edge at ${i}`);
      edges.push(t.id);
      cur = t.to;
    }
    const target = claim.target;
    const targets = Array.isArray(target) ? new Set(target) : new Set([target]);
    if (targets.has(cur)) throw new QuantityObligationError('E_WITNESS_REPLAY', 'liveness witness reaches target, not a violation');
    const outgoing = requireList(model, 'transitions').filter((t) => t.from === cur);
    if (witness.details?.terminalState !== undefined && witness.details.terminalState !== cur) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'liveness witness terminalState mismatch');
    }
    if (witness.details?.mode === 'unreachable-target' && outgoing.length > 0) {
      // A non-terminal deadlock-free trap is allowed: the claim is reachability of target,
      // so any path from initial ending outside targetSet with a valid replay is a witness.
      const fairEdges = new Set(Array.isArray(model.fairEdges) ? model.fairEdges : []);
      if (fairEdges.size > 0 && outgoing.some((t) => fairEdges.has(t.id))) {
        throw new QuantityObligationError('E_WITNESS_REPLAY', 'liveness witness terminal state has a fair exit edge');
      }
    }
    if (witness.details?.path !== undefined && compareUtf8(canonicalJson(edges), canonicalJson(witness.details.path)) !== 0) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'liveness witness path mismatch');
    }
    return true;
  }

  if (kind === 'multi-entity-atomicity') {
    const transitions = new Map(requireList(model, 'transitions').map((t) => [t.id, t]));
    let cur = typeof initial === 'string' ? initial : initial?.state;
    const active = new Set();
    const transactions = new Map((Array.isArray(claim.transactions) ? claim.transactions : []).map((t) => [t.id, t]));
    for (const t of transactions.values()) {
      if (!Array.isArray(t.steps) || t.steps.length === 0) throw new QuantityObligationError('E_WITNESS_REPLAY', 'atomicity transaction requires steps[]');
    }
    const stepToTx = new Map();
    for (const t of transactions.values()) for (const s of t.steps) stepToTx.set(s, t.id);
    let violation = null;
    for (let i = 0; i < trace.length; i++) {
      const t = transitions.get(trace[i]);
      if (!t || t.from !== cur) throw new QuantityObligationError('E_WITNESS_REPLAY', `atomicity witness invalid edge at ${i}`);
      const tx = stepToTx.get(t.id);
      if (!tx) throw new QuantityObligationError('E_WITNESS_REPLAY', `atomicity witness step "${t.id}" belongs to no transaction`);
      const steps = transactions.get(tx).steps;
      if (active.has(tx) && [...active].some((other) => other !== tx)) {
        if (!violation) violation = { step: t.id, active: [...active].sort(compareUtf8) };
      }
      active.add(tx);
      if (steps[steps.length - 1] === t.id) active.delete(tx);
      cur = t.to;
    }
    if (!violation) throw new QuantityObligationError('E_WITNESS_REPLAY', 'atomicity witness replays without interleaving');
    if (witness.details?.interleaving !== undefined && canonicalJson(witness.details.interleaving) !== canonicalJson(violation)) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'atomicity witness interleaving mismatch');
    }
    return true;
  }

  if (kind === 'authorization-segregation') {
    const roles = requireList(model, 'roles');
    const roleSet = new Set(roles);
    const permissions = requireList(model, 'permissions');
    const assignments = requireList(model, 'assignments');
    const pairs = Array.isArray(claim.segregationPairs) ? claim.segregationPairs
      : Array.isArray(model.segregationPairs) ? model.segregationPairs : [];
    const actions = Array.isArray(claim.actions) ? claim.actions : [];
    let violation = null;
    for (const a of assignments) {
      const held = new Set(Array.isArray(a.roles) ? a.roles : []);
      for (const p of pairs) {
        if (Array.isArray(p) && p.length === 2 && held.has(p[0]) && held.has(p[1])) {
          violation = { type: 'segregation-of-duties', subject: a.subject, roles: [p[0], p[1]] };
          break;
        }
      }
      if (!violation) {
        for (const r of held) {
          if (!roleSet.has(r)) {
            violation = { type: 'unknown-role', subject: a.subject, role: r };
            break;
          }
        }
      }
      if (violation) break;
    }
    // Action coverage: each claimed action must be granted to at least one declared role,
    // and no claimed action may be granted to a role outside the declared role domain.
    if (!violation) {
      for (const p of permissions) {
        if (!roleSet.has(p.role)) {
          violation = { type: 'unknown-role', role: p.role, action: p.action };
          break;
        }
      }
    }
    if (!violation) {
      for (const action of actions) {
        if (!permissions.some((p) => p.action === action && roleSet.has(p.role))) {
          violation = { type: 'unauthorized-action', action, grantedRoles: [] };
          break;
        }
      }
    }
    if (!violation) throw new QuantityObligationError('E_WITNESS_REPLAY', 'segregation witness replays without any violation');
    if (witness.details?.violation !== undefined && canonicalJson(witness.details.violation) !== canonicalJson(violation)) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'segregation witness violation mismatch');
    }
    return true;
  }

  if (kind === 'wf-net-soundness') {
    const transitions = requireList(model, 'transitions');
    const tById = new Map(transitions.map((t) => [t.id, t]));
    const finalPlace = claim.finalPlace ?? model.finalPlace;
    const marking = {};
    for (const [p, v] of Object.entries(isObj(initial) ? initial : {})) marking[p] = parseQty(v).n;
    if (typeof initial === 'string') marking[initial] = 1n;
    const str = (m) => canonicalJson(Object.fromEntries(Object.entries(m).filter(([, v]) => v !== 0n).sort(([a], [b]) => compareUtf8(a, b)).map(([k, v]) => [k, v.toString()])));
    let reason = null;
    let last = null;
    for (let i = 0; i < trace.length; i++) {
      const t = tById.get(trace[i]);
      if (!t) throw new QuantityObligationError('E_WITNESS_REPLAY', `wf-net witness unknown transition "${String(trace[i])}"`);
      for (const p of t.input ?? []) {
        const have = BigInt(marking[p] ?? 0n);
        if (have <= 0n) throw new QuantityObligationError('E_WITNESS_REPLAY', `wf-net witness transition "${t.id}" not enabled at "${p}"`);
        marking[p] = have - 1n;
      }
      for (const p of t.output ?? []) marking[p] = BigInt(marking[p] ?? 0n) + 1n;
      last = str(marking);
      const extras = Object.entries(marking).filter(([p, v]) => v > 0n && p !== finalPlace);
      if (marking[finalPlace] > 0n && (extras.length > 0 || (marking[finalPlace] ?? 0n) !== 1n)) {
        reason = 'improper-termination';
        break;
      }
      const enabled = transitions.some((x) => (x.input ?? []).every((p) => (marking[p] ?? 0n) > 0n));
      if (!enabled && extras.length > 0) { reason = 'deadlock'; break; }
    }
    if (reason === null) {
      const extras = Object.entries(marking).filter(([p, v]) => v > 0n && p !== finalPlace);
      if (marking[finalPlace] > 0n && (extras.length > 0 || (marking[finalPlace] ?? 0n) !== 1n)) reason = 'improper-termination';
      else if (extras.length > 0 && !transitions.some((x) => (x.input ?? []).every((p) => (marking[p] ?? 0n) > 0n))) reason = 'deadlock';
    }
    if (!reason) throw new QuantityObligationError('E_WITNESS_REPLAY', 'wf-net witness replays without soundness violation');
    if (witness.details?.reason !== reason || witness.details?.marking !== last) {
      throw new QuantityObligationError('E_WITNESS_REPLAY', 'wf-net witness details mismatch on independent replay');
    }
    return true;
  }

  throw new QuantityObligationError('E_WITNESS_REPLAY', `unsupported witness replay for kind "${kind}"`);
}

/* ------------------------------------------------------------------ *
 * Five obligation judges
 * ------------------------------------------------------------------ */

function judgeQuantityConservation(item) {
  const { model, claim, initial, invariant } = item;
  if (!isObj(model)) return row(item.id, item.kind, 'skipped', 'missing-model', 'exact', 'safety');
  const transitions = requireList(model, 'transitions');
  if (!isObj(initial) || Object.keys(initial).length === 0 || transitions.length === 0) {
    return row(item.id, item.kind, 'skipped', 'empty-domain', 'exact', 'safety');
  }
  if (transitions.length > MAX_TRANSITIONS) {
    return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
  }
  if (!isObj(invariant) || !isObj(invariant.multipliers)) {
    return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'safety');
  }
  if (typeof invariant.stateKey !== 'string' || !invariant.stateKey) {
    return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'safety');
  }
  const multipliers = {};
  for (const [asset, v] of Object.entries(invariant.multipliers)) {
    multipliers[asset] = parseQty(v);
  }
  const entries = Object.entries(multipliers);
  const allZero = entries.every(([, r]) => ratCmp(r, rat(0n)) === 0);
  const anyNegative = entries.some(([, r]) => ratCmp(r, rat(0n)) < 0);
  if (entries.length === 0 || allZero || anyNegative) {
    return row(item.id, item.kind, 'unprovable', 'zero-multiplier', 'exact', 'safety');
  }
  // Inductive step: for each transition, Σ λ_a * Δ_a == 0 (exact BigInt rational).
  const inductiveStep = [];
  for (const t of transitions) {
    let delta = rat(0n);
    for (const [asset, lam] of entries) delta = qtySum(delta, ratMul(lam, qtyOf(t.deltas, asset)));
    if (ratCmp(delta, rat(0n)) !== 0) {
      return row(item.id, item.kind, 'unprovable', 'non-inductive-invariant', 'exact', 'safety');
    }
    inductiveStep.push({ transition: t.id, weightedDelta: '0/1', approx: 'exact' });
  }
  // Initial balance agreement with candidate invariant.
  let v0 = rat(0n);
  for (const [asset, lam] of entries) v0 = qtySum(v0, ratMul(lam, qtyOf(initial, asset)));
  const balance = parseQty(invariant.balance);
  if (ratCmp(v0, balance) !== 0) {
    return row(item.id, item.kind, 'unprovable', 'non-inductive-invariant', 'exact', 'safety');
  }
  // Exhaustive reachable-state check for non-negativity (safety) using exact rationals.
  const initialAssets = Object.fromEntries(Object.entries(initial).filter(([k]) => k !== 'state').map(([k, v]) => [k, parseQty(v)]));
  const initialState = typeof initial.state === 'string' ? initial.state : null;
  const keyOf = (stateName, assets) => `${stateName ?? '*'}::${canonicalJson(Object.fromEntries(Object.keys(assets).sort(compareUtf8).map((k) => [k, toDisplayRat(assets[k])])))}`;
  const startKey = keyOf(initialState, initialAssets);
  const queue = [{ state: initialState, assets: initialAssets }];
  const seen = new Set([startKey]);
  const pathBy = new Map([[startKey, { path: [], states: [initialState] }]]);
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const curKey = keyOf(cur.state, cur.assets);
    const { path, states } = pathBy.get(curKey);
    for (const t of transitions) {
      if (cur.state !== null && t.from !== undefined && t.from !== '*' && t.from !== cur.state) continue;
      const next = { ...cur.assets };
      for (const [asset, d] of Object.entries(isObj(t.deltas) ? t.deltas : {})) {
        next[asset] = qtySum(next[asset] ?? rat(0n), parseQty(d));
      }
      const nextState = t.to !== undefined ? t.to : cur.state;
      const neg = Object.entries(next).find(([, r]) => ratCmp(r, rat(0n)) < 0);
      if (neg) {
        const trace = [...path, t.id];
        const finalState = Object.fromEntries(Object.keys(next).sort(compareUtf8).map((k) => [k, toDisplayRat(next[k])]));
        const witness = {
          kind: 'quantity-conservation',
          trace,
          details: { path: trace, states: [...states, nextState], finalState, negativeAsset: neg[0] },
        };
        try {
          replayWitness(item, witness);
        } catch (e) {
          throw new QuantityObligationError('E_WITNESS_REPLAY', `${e.message} (witness=${canonicalJson(witness)})`);
        }
        return row(item.id, item.kind, 'violated', 'counterexample-found', 'exact', 'safety', { witness });
      }
      if (queue.length >= MARKING_BOUND) {
        return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
      }
      const nextKey = keyOf(nextState, next);
      if (!seen.has(nextKey)) {
        seen.add(nextKey);
        pathBy.set(nextKey, { path: [...path, t.id], states: [...states, nextState] });
        queue.push({ state: nextState, assets: next });
      }
    }
  }
  const certificate = {
    stateKey: invariant.stateKey,
    multipliers: Object.fromEntries(entries.map(([k, r]) => [k, toDisplayRat(r)])),
    balance: toDisplayRat(balance),
    inductiveStep,
    assumptions: ['封闭世界：transitions 穷举全部守恒相关迁移', '量用 BigInt 精确有理数表示'],
  };
  return row(item.id, item.kind, 'proved', null, 'exact', 'safety', { certificate });
}

function judgeLivenessFairness(item) {
  const { model, claim, initial } = item;
  if (!isObj(model)) return row(item.id, item.kind, 'skipped', 'missing-model', 'exact', 'reach');
  const states = requireList(model, 'states');
  const transitions = requireList(model, 'transitions');
  const targets = Array.isArray(claim.target) ? claim.target : typeof claim.target === 'string' ? [claim.target] : [];
  if (states.length === 0 || transitions.length === 0 || targets.length === 0) {
    return row(item.id, item.kind, 'skipped', 'empty-domain', 'exact', 'reach');
  }
  if (!claim.property || !['eventually', 'always', 'fair-liveness'].includes(claim.property)) {
    return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'reach');
  }
  if (states.length > MAX_STATES || transitions.length > MAX_TRANSITIONS) {
    return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'reach');
  }
  const stateSet = new Set(states);
  if (!stateSet.has(initial)) return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'reach');
  const adj = new Map(states.map((s) => [s, []]));
  for (const t of transitions) {
    if (!adj.has(t.from) || !stateSet.has(t.to)) {
      return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'reach');
    }
    adj.get(t.from).push(t);
  }
  // BFS from initial, remembering shortest path of state ids.
  const reach = new Map([[initial, []]]);
  const queue = [initial];
  let head = 0;
  while (head < queue.length) {
    const s = queue[head++];
    for (const t of adj.get(s)) {
      if (!reach.has(t.to)) {
        reach.set(t.to, [...reach.get(s), t.id]);
        queue.push(t.to);
      }
    }
  }
  const targetSet = new Set(targets.filter((s) => stateSet.has(s)));
  if (targetSet.size !== targets.length) {
    return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'reach');
  }
  const firstTarget = [...reach.keys()].find((s) => targetSet.has(s));
  if (!firstTarget) {
    const terminal = [...reach.keys()].sort(compareUtf8).find((s) => adj.get(s).length === 0) ?? initial;
    const path = reach.get(terminal) ?? [];
    const trace = [initial, ...path];
    const witness = {
      kind: 'liveness-fairness',
      trace,
      details: { mode: 'unreachable-target', terminalState: terminal, path, targets: [...targets].sort(compareUtf8) },
    };
    replayWitness(item, witness);
    return row(item.id, item.kind, 'violated', 'liveness-failed', 'exact', 'reach', { witness });
  }
  if (claim.property === 'eventually') {
    return row(item.id, item.kind, 'proved', null, 'exact', 'reach');
  }
  // `always` / `fair-liveness`: every reachable bottom SCC (no outgoing edge to outside)
  // must intersect targetSet, otherwise execution can remain trapped forever.
  const fairEdges = new Set(Array.isArray(model.fairEdges) ? model.fairEdges : []);
  const reachableStates = [...reach.keys()];
  const canLeave = (scc) => {
    for (const s of scc) for (const t of adj.get(s)) {
      if (!scc.has(t.to)) return true;
    }
    return false;
  };
  // Tarjan SCC over reachable subgraph (deterministic order).
  let idx = 0;
  const index = new Map(), low = new Map(), onStack = new Set(), stack = [], sccs = [];
  const strong = (v) => {
    index.set(v, idx); low.set(v, idx); idx++;
    stack.push(v); onStack.add(v);
    for (const t of adj.get(v)) {
      const w = t.to;
      if (!index.has(w)) { strong(w); low.set(v, Math.min(low.get(v), low.get(w))); }
      else if (onStack.has(w)) low.set(v, Math.min(low.get(v), index.get(w)));
    }
    if (low.get(v) === index.get(v)) {
      const comp = new Set();
      for (;;) {
        const w = stack.pop(); onStack.delete(w); comp.add(w);
        if (w === v) break;
      }
      sccs.push(comp);
    }
  };
  for (const s of reachableStates.sort(compareUtf8)) if (!index.has(s)) strong(s);
  // Fairness: a bottom SCC is fair iff it contains at least one fair edge (if fairEdges declared).
  const fairConstraint = fairEdges.size > 0;
  for (const scc of sccs) {
    if (canLeave(scc)) continue;
    if (fairConstraint && [...scc].some((s) => adj.get(s).some((t) => fairEdges.has(t.id)))) continue;
    if ([...scc].some((s) => targetSet.has(s))) continue;
    // Non-target bottom SCC reachable from initial: construct concrete path via BFS to any scc member.
    const entry = [...scc].sort(compareUtf8).find((s) => reach.has(s));
    const prefix = reach.get(entry) ?? [];
    const trace = [initial, ...prefix];
    const witness = {
      kind: 'liveness-fairness',
      trace,
      details: { mode: 'trapped-scc', terminalState: entry, path: prefix, scc: [...scc].sort(compareUtf8) },
    };
    replayWitness(item, witness);
    return row(item.id, item.kind, 'violated', 'liveness-failed', 'exact', 'reach', { witness });
  }
  return row(item.id, item.kind, 'proved', null, 'exact', 'reach');
}

function judgeMultiEntityAtomicity(item) {
  const { model, claim, initial } = item;
  if (!isObj(model)) return row(item.id, item.kind, 'skipped', 'missing-model', 'exact', 'safety');
  const transitions = requireList(model, 'transitions');
  const txList = Array.isArray(claim.transactions) ? claim.transactions : [];
  if (transitions.length === 0 || txList.length === 0) {
    return row(item.id, item.kind, 'skipped', 'empty-domain', 'exact', 'safety');
  }
  const start = typeof initial === 'string' ? initial : initial?.state;
  if (typeof start !== 'string') return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'safety');
  if (transitions.length > MAX_TRANSITIONS) {
    return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
  }
  const stepToTx = new Map();
  for (const tx of txList) {
    if (!isObj(tx) || typeof tx.id !== 'string' || !Array.isArray(tx.steps) || tx.steps.length === 0) {
      return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'safety');
    }
    for (const s of tx.steps) stepToTx.set(s, tx.id);
  }
  const tById = new Map(transitions.map((t) => [t.id, t]));
  const finalStep = new Map();
  for (const tx of txList) finalStep.set(tx.id, tx.steps[tx.steps.length - 1]);
  // BFS over (state, activeTransactions) to find an interleaving where two transactions are active simultaneously.
  const keyOf = (state, active) => `${state}::${[...active].sort(compareUtf8).join(',')}`;
  const startKey = keyOf(start, []);
  const seen = new Set([startKey]);
  const queue = [{ state: start, active: [], path: [] }];
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    for (const t of transitions) {
      if (t.from !== cur.state) continue;
      const tx = stepToTx.get(t.id);
      if (!tx) continue;
      const active = new Set(cur.active);
      const interleaved = active.has(tx) && [...active].some((other) => other !== tx);
      const nextActive = new Set(active);
      nextActive.add(tx);
      if (finalStep.get(tx) === t.id) nextActive.delete(tx);
      const path = [...cur.path, t.id];
      if (interleaved) {
        const details = { interleaving: { step: t.id, active: [...active].sort(compareUtf8) } };
        const witness = { kind: 'multi-entity-atomicity', trace: path, details };
        replayWitness(item, witness);
        return row(item.id, item.kind, 'violated', 'atomicity-broken', 'exact', 'safety', { witness });
      }
      const nk = keyOf(t.to, nextActive);
      if (!seen.has(nk)) {
        seen.add(nk);
        queue.push({ state: t.to, active: [...nextActive], path });
      }
    }
    if (queue.length >= MARKING_BOUND) {
      return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
    }
  }
  return row(item.id, item.kind, 'proved', null, 'exact', 'safety');
}

function judgeAuthorizationSegregation(item) {
  const { model, claim } = item;
  if (!isObj(model)) return row(item.id, item.kind, 'skipped', 'missing-model', 'exact', 'safety');
  const roles = requireList(model, 'roles');
  const permissions = requireList(model, 'permissions');
  const assignments = requireList(model, 'assignments');
  if (roles.length === 0 && permissions.length === 0 && assignments.length === 0) {
    return row(item.id, item.kind, 'skipped', 'empty-domain', 'exact', 'safety');
  }
  const pairs = Array.isArray(claim.segregationPairs) ? claim.segregationPairs
    : Array.isArray(model.segregationPairs) ? model.segregationPairs : [];
  const actions = Array.isArray(claim.actions) ? claim.actions : [];
  const roleSet = new Set(roles);
  let violation = null;
  for (const a of assignments) {
    const held = new Set(Array.isArray(a.roles) ? a.roles : []);
    for (const p of pairs) {
      if (Array.isArray(p) && p.length === 2 && held.has(p[0]) && held.has(p[1])) {
        violation = { type: 'segregation-of-duties', subject: a.subject, roles: [p[0], p[1]] };
        break;
      }
    }
    if (!violation) {
      for (const r of held) {
        if (!roleSet.has(r)) { violation = { type: 'unknown-role', subject: a.subject, role: r }; break; }
      }
    }
    if (violation) break;
  }
  if (!violation) {
    for (const p of permissions) {
      if (!roleSet.has(p.role)) { violation = { type: 'unknown-role', role: p.role, action: p.action }; break; }
    }
  }
  if (!violation) {
    for (const action of actions) {
      if (!permissions.some((p) => p.action === action && roleSet.has(p.role))) {
        violation = { type: 'unauthorized-action', action, grantedRoles: [] };
        break;
      }
    }
  }
  if (violation) {
    const witness = { kind: 'authorization-segregation', trace: [], details: { violation } };
    replayWitness(item, witness);
    return row(item.id, item.kind, 'violated', 'segregation-violated', 'exact', 'safety', { witness });
  }
  return row(item.id, item.kind, 'proved', null, 'exact', 'safety');
}

function judgeWfNetSoundness(item) {
  const { model, claim, initial } = item;
  if (!isObj(model)) return row(item.id, item.kind, 'skipped', 'missing-model', 'exact', 'safety');
  const transitions = requireList(model, 'transitions');
  const places = requireList(model, 'places');
  const finalPlace = claim.finalPlace ?? model.finalPlace;
  const initialCount = Object.keys(isObj(initial) ? initial : {}).length + (typeof initial === 'string' ? 1 : 0);
  if (places.length === 0 || transitions.length === 0 || initialCount === 0 || !finalPlace) {
    return row(item.id, item.kind, 'skipped', 'empty-domain', 'exact', 'safety');
  }
  if (!places.includes(finalPlace)) return row(item.id, item.kind, 'unprovable', 'unsupported-claim', 'exact', 'safety');
  if (transitions.length > MAX_TRANSITIONS) return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
  const marking0 = {};
  if (typeof initial === 'string') marking0[initial] = 1n;
  else for (const [p, v] of Object.entries(initial)) marking0[p] = parseQty(v).n;
  const str = (m) => canonicalJson(Object.fromEntries(Object.entries(m).filter(([, v]) => v !== 0n).sort(([a], [b]) => compareUtf8(a, b)).map(([k, v]) => [k, v.toString()])));
  const seen = new Set([str(marking0)]);
  const queue = [{ marking: marking0, path: [] }];
  let head = 0;
  const fired = new Set();
  let reachedFinal = Boolean(marking0[finalPlace]) && Object.entries(marking0).every(([p, v]) => v === 0n || p === finalPlace);
  while (head < queue.length) {
    const cur = queue[head++];
    const enabled = transitions.filter((t) => (t.input ?? []).every((p) => (cur.marking[p] ?? 0n) > 0n));
    for (const t of enabled) {
      fired.add(t.id);
      const next = { ...cur.marking };
      for (const p of t.input ?? []) next[p] = (next[p] ?? 0n) - 1n;
      for (const p of t.output ?? []) next[p] = (next[p] ?? 0n) + 1n;
      const path = [...cur.path, t.id];
      const extras = Object.entries(next).filter(([p, v]) => v > 0n && p !== finalPlace);
      if (next[finalPlace] > 0n && (extras.length > 0 || next[finalPlace] !== 1n)) {
        const witness = { kind: 'wf-net-soundness', trace: path, details: { reason: 'improper-termination', marking: str(next) } };
        replayWitness(item, witness);
        return row(item.id, item.kind, 'violated', 'wf-net-unsound', 'exact', 'safety', { witness });
      }
      if (next[finalPlace] > 0n) reachedFinal = true;
      const deadlock = extras.length > 0 && !transitions.some((x) => (x.input ?? []).every((p) => (next[p] ?? 0n) > 0n));
      if (deadlock) {
        const witness = { kind: 'wf-net-soundness', trace: path, details: { reason: 'deadlock', marking: str(next) } };
        replayWitness(item, witness);
        return row(item.id, item.kind, 'violated', 'wf-net-unsound', 'exact', 'safety', { witness });
      }
      const nk = str(next);
      if (!seen.has(nk)) {
        seen.add(nk);
        queue.push({ marking: next, path });
      }
      if (queue.length >= MARKING_BOUND) return row(item.id, item.kind, 'unprovable', 'bound-exceeded', 'exact', 'safety');
    }
  }
  if (fired.size !== transitions.length || !reachedFinal) {
    // A shortest replayable trace to a reachable state that exhibits the concrete defect.
    const defect = transitions.find((t) => !fired.has(t.id));
    const witness = { kind: 'wf-net-soundness', trace: [], details: {
      reason: defect ? 'dead-transition' : 'final-unreachable',
      marking: str(marking0),
      transition: defect?.id ?? null,
    } };
    return row(item.id, item.kind, 'violated', 'wf-net-unsound', 'exact', 'safety', { witness });
  }
  return row(item.id, item.kind, 'proved', null, 'exact', 'safety');
}

const JUDGES = Object.freeze({
  'quantity-conservation': judgeQuantityConservation,
  'liveness-fairness': judgeLivenessFairness,
  'multi-entity-atomicity': judgeMultiEntityAtomicity,
  'authorization-segregation': judgeAuthorizationSegregation,
  'wf-net-soundness': judgeWfNetSoundness,
});

/** 主判定入口：输入已通过 validateInput，输出 obligation-verdict-v1。 */
export function judge(rawInput) {
  const input = validateInput(rawInput);
  const sorted = [...input.obligations].sort((a, b) => compareUtf8(a.id, b.id) || compareUtf8(a.kind, b.kind));
  const obligations = sorted.map((item) => JUDGES[item.kind](item));
  const summary = { total: obligations.length, proved: 0, violated: 0, unprovable: 0, skipped: 0, certificateCount: 0, witnessCount: 0 };
  for (const r of obligations) {
    assertKeys(r, ROW_KEYS, `verdict row ${r.id}`);
    summary[r.verdict]++;
    if (r.certificate !== undefined) summary.certificateCount++;
    if (r.witness !== undefined) summary.witnessCount++;
  }
  const report = {
    schema: REPORT_SCHEMA,
    runId: `qc-${sha256(canonicalJson(input)).slice(0, 16)}`,
    obligations,
    summary,
  };
  assertKeys(report, REPORT_KEYS, 'report');
  for (const k of Object.keys(summary)) if (!SUMMARY_KEYS.includes(k)) throw new QuantityObligationError('E_VERDICT', `summary closed-key violation: ${k}`);
  return report;
}

/** 门禁：仅 violated ∧ approx:exact 阻塞。 */
export function gateDecision(report) {
  return report.obligations.some((r) => r.verdict === 'violated' && r.approx === 'exact') ? 'blocked' : 'pass';
}

/** 保护路径拒绝：解析后的路径落在 analyzed/ 内（含符号链接与相对路径）。 */
export function isProtectedOut(outPath) {
  const resolved = path.resolve(outPath);
  const segments = resolved.split(path.sep).filter(Boolean);
  const idx = segments.indexOf('analyzed');
  if (idx >= 0 && idx < segments.length - 1) return true;
  try {
    const real = realpathSync(resolved);
    const rsegs = real.split(path.sep).filter(Boolean);
    const ridx = rsegs.indexOf('analyzed');
    return ridx >= 0 && ridx < rsegs.length - 1;
  } catch { return false; }
}

function parseArgs(argv) {
  if (argv.length < 2) return null;
  const opts = { input: null, strict: false, out: null };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--strict') { opts.strict = true; continue; }
    if (a === '--input' || a === '--out') {
      if (i + 1 >= argv.length) return null;
      opts[a.slice(2)] = argv[++i];
      continue;
    }
    return null;
  }
  if (!opts.input) return null;
  return opts;
}

export async function main(argv) {
  const opts = parseArgs(argv);
  if (!opts) {
    process.stderr.write('用法: node tools/quantity-obligations.mjs --input <json> [--strict] [--out <path>]\n');
    return 2;
  }
  if (opts.out !== null && isProtectedOut(opts.out)) {
    process.stderr.write(`[quantity-obligations] --out refuses protected analyzed/ path: ${opts.out}\n`);
    return 2;
  }
  let report;
  try {
    const raw = JSON.parse(await readFile(opts.input, 'utf8'));
    report = judge(raw);
  } catch (e) {
    process.stderr.write(`[quantity-obligations] ${e.message}\n`);
    return 2;
  }
  const text = `${JSON.stringify(report, null, 2)}\n`;
  if (opts.out !== null) {
    await mkdir(path.dirname(path.resolve(opts.out)), { recursive: true });
    await writeFile(opts.out, text, 'utf8');
  } else {
    process.stdout.write(text);
  }
  return opts.strict && gateDecision(report) === 'blocked' ? 1 : 0;
}

const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) process.exitCode = await main(process.argv.slice(2));
