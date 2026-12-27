/**
 * wf-task-differential.mjs — 差分 ④–⑨ 与 Bean 守卫穷举对账 harness。
 *
 * 契约权威：docs/design/fsm-proof-toolchain.md「差分 ④–⑨ 与 Bean 守卫穷举对账契约」
 * （照录自计划 Current Baseline，封闭键与判定语义不得私改）。
 *
 * 输入 `wf-task-differential-input-v1`：{schema, items, guardTable?}
 *   items[]: {id, modelPath, expected, approx?, polarity?}
 *     id ∈ WFD-04..WFD-07 | TFD-08 | TFD-09；approx ∈ exact|over|under；polarity ∈ safety|reach
 *   guardTable?: bean-guard-table-v1 = {schema:'bean-guard-table-v1', beans, records}
 *     records[]: {bean, method, state, outcome ∈ allowed|denied, errorCode?}
 *
 * 报告 `wf-task-differential-v1`：
 *   {schema, runId, mode, denominator, verdict, reason, approx, polarity, alias, witness, summary}
 *   runId = wtd- + sha256(canonicalJson(input))[0:16]（无时间戳）
 *   verdict ∈ proved|violated|unprovable|skipped
 *   reason ∈ non-projectable|empty-denominator|no-signal-emitters|guard-table-absent
 *           |model-mismatch|expected-mismatch|guard-mismatch|bound-exceeded
 *   alias  ∈ none|warn-cap-removed|assignment-heuristic|signal-emitters-empty|guard-polarity-inverted
 *   witness（仅 violated）: {itemId, state?, event?, expected, actual}，独立重放 fail-loud
 *   summary: {total, proved, violated, unprovable, skipped, aliasCount, witnessCount}
 *
 * 取消 WARN 封顶：四态 verdict + approx/polarity 门禁；gateDecision 仅阻塞
 *   verdict === 'violated' ∧ approx === 'exact'，其余如实呈现不阻塞。
 *
 * 状态轴普查双口径 `census-dual-scope-v1`（基于 nop-census-v1）：
 *   {schema, runId, total, withExemptions, withoutExemptions, delta}
 *   runId = cds- + sha256(canonicalJson(input))[0:16]，两口径差值逐项可解释。
 */

import { readFile } from 'node:fs/promises';
import path from 'node:path';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { validateCensus } from './census.mjs';

export const INPUT_SCHEMA = 'wf-task-differential-input-v1';
export const REPORT_SCHEMA = 'wf-task-differential-v1';
export const GUARD_TABLE_SCHEMA = 'bean-guard-table-v1';
export const MODEL_SCHEMA = 'wf-task-differential-model-v1';
export const CENSUS_SCHEMA = 'nop-census-v1';
export const CENSUS_DUAL_SCHEMA = 'census-dual-scope-v1';

export const INPUT_KEYS = Object.freeze(['schema', 'items', 'guardTable']);
export const ITEM_KEYS = Object.freeze(['id', 'modelPath', 'expected', 'approx', 'polarity']);
export const GUARD_TABLE_KEYS = Object.freeze(['schema', 'beans', 'records']);
export const GUARD_RECORD_KEYS = Object.freeze(['bean', 'method', 'state', 'outcome', 'errorCode']);
export const REPORT_KEYS = Object.freeze([
  'schema', 'runId', 'mode', 'denominator', 'verdict', 'reason',
  'approx', 'polarity', 'alias', 'witness', 'summary',
]);
export const SUMMARY_KEYS = Object.freeze([
  'total', 'proved', 'violated', 'unprovable', 'skipped', 'aliasCount', 'witnessCount',
]);
export const WITNESS_KEYS = Object.freeze(['itemId', 'state', 'event', 'expected', 'actual']);
export const CENSUS_DUAL_KEYS = Object.freeze([
  'schema', 'runId', 'total', 'withExemptions', 'withoutExemptions', 'delta',
]);
export const CENSUS_DELTA_KEYS = Object.freeze([
  'kind', 'repo', 'withExemptions', 'withoutExemptions', 'delta', 'reason',
]);

export const ITEM_IDS = Object.freeze([
  'WFD-04', 'WFD-05', 'WFD-06', 'WFD-07', 'TFD-08', 'TFD-09',
]);
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const REASONS = Object.freeze([
  'non-projectable', 'empty-denominator', 'no-signal-emitters', 'guard-table-absent',
  'model-mismatch', 'expected-mismatch', 'guard-mismatch', 'bound-exceeded',
]);
export const ALIASES = Object.freeze([
  'none', 'warn-cap-removed', 'assignment-heuristic', 'signal-emitters-empty', 'guard-polarity-inverted',
]);
export const APPROX = Object.freeze(['exact', 'over', 'under']);
export const POLARITY = Object.freeze(['safety', 'reach']);
export const GUARD_OUTCOMES = Object.freeze(['allowed', 'denied']);

export const MAX_ITEMS = 10000;
export const MAX_GUARD_RECORDS = 100000;

export class DifferentialError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DifferentialError';
    this.code = code;
  }
}

function assertObject(obj, label) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new DifferentialError('E_SCHEMA', `${label} must be an object`);
  }
  return obj;
}

function assertClosed(obj, keys, label, { allowMissing = false } = {}) {
  assertObject(obj, label);
  const extra = Object.keys(obj).filter((k) => !keys.includes(k));
  if (extra.length) {
    throw new DifferentialError('E_SCHEMA', `${label} closed-key violation: ${extra.sort(compareUtf8).join(', ')}`);
  }
  if (!allowMissing) {
    const missing = keys.filter((k) => !Object.prototype.hasOwnProperty.call(obj, k));
    if (missing.length) {
      throw new DifferentialError('E_SCHEMA', `${label} missing closed keys: ${missing.sort(compareUtf8).join(', ')}`);
    }
  }
  return obj;
}

function assertEnum(value, set, label) {
  if (!set.includes(value)) {
    throw new DifferentialError('E_SCHEMA', `${label} "${String(value)}" is outside the closed set`);
  }
  return value;
}

function assertString(value, label) {
  if (typeof value !== 'string' || !value) {
    throw new DifferentialError('E_SCHEMA', `${label} must be a non-empty string`);
  }
  return value;
}

function assertStringArray(value, label) {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new DifferentialError('E_SCHEMA', `${label} must be a string array`);
  }
  return value;
}

export function runIdFromInput(input, prefix = 'wtd-') {
  return `${prefix}${sha256(canonicalJson(input)).slice(0, 16)}`;
}

function makeSummary(counts, aliasCount, witnessCount) {
  const s = {
    total: counts.proved + counts.violated + counts.unprovable + counts.skipped,
    proved: counts.proved,
    violated: counts.violated,
    unprovable: counts.unprovable,
    skipped: counts.skipped,
    aliasCount,
    witnessCount,
  };
  assertClosed(s, SUMMARY_KEYS, 'summary');
  return s;
}

function makeReport({ runId, mode, denominator, verdict, reason, approx, polarity, alias, witness, summary }) {
  const report = {
    schema: REPORT_SCHEMA,
    runId,
    mode,
    denominator,
    verdict: assertEnum(verdict, VERDICTS, 'verdict'),
    reason: reason === null ? null : assertEnum(reason, REASONS, 'reason'),
    approx: assertEnum(approx, APPROX, 'approx'),
    polarity: assertEnum(polarity, POLARITY, 'polarity'),
    alias: assertEnum(alias, ALIASES, 'alias'),
    witness: witness === null ? null : witness,
    summary,
  };
  assertClosed(report, REPORT_KEYS, 'report');
  if (report.verdict === 'violated') {
    assertClosed(report.witness, WITNESS_KEYS, 'witness', { allowMissing: true });
    if (report.summary.witnessCount !== 1) {
      throw new DifferentialError('E_WITNESS', 'violated report must carry exactly one witness');
    }
  } else if (report.witness !== null) {
    throw new DifferentialError('E_WITNESS', `${report.verdict} must not carry witness`);
  }
  return report;
}

/** WARN 封顶取消后的门禁：仅 violated ∧ approx:exact 阻塞。 */
export function gateDecision(report) {
  assertClosed(report, REPORT_KEYS, 'report');
  return report.verdict === 'violated' && report.approx === 'exact' ? 'blocked' : 'advisory';
}

export function validateInput(input) {
  assertClosed(input, INPUT_KEYS, 'wf-task-differential-input-v1', { allowMissing: true });
  if (Object.prototype.hasOwnProperty.call(input, 'guardTable') && input.guardTable !== null) {
    validateGuardTable(input.guardTable);
  }
  if (input.schema !== INPUT_SCHEMA) {
    throw new DifferentialError('E_SCHEMA', `input.schema "${String(input.schema)}" must be ${INPUT_SCHEMA}`);
  }
  if (!Array.isArray(input.items)) {
    throw new DifferentialError('E_SCHEMA', 'input.items must be an array');
  }
  const seen = new Set();
  for (const [i, item] of input.items.entries()) {
    assertClosed(item, ITEM_KEYS, `input.items[${i}]`, { allowMissing: true });
    assertEnum(item.id, ITEM_IDS, `input.items[${i}].id`);
    if (seen.has(item.id)) throw new DifferentialError('E_SCHEMA', `duplicate item id "${item.id}"`);
    seen.add(item.id);
    assertString(item.modelPath, `input.items[${i}].modelPath`);
    assertObject(item.expected, `input.items[${i}].expected`);
    if (item.approx !== undefined) assertEnum(item.approx, APPROX, `input.items[${i}].approx`);
    if (item.polarity !== undefined) assertEnum(item.polarity, POLARITY, `input.items[${i}].polarity`);
  }
  return input;
}

export function validateGuardTable(gt) {
  assertClosed(gt, GUARD_TABLE_KEYS, 'bean-guard-table-v1');
  if (gt.schema !== GUARD_TABLE_SCHEMA) {
    throw new DifferentialError('E_SCHEMA', `guardTable.schema "${String(gt.schema)}" must be ${GUARD_TABLE_SCHEMA}`);
  }
  if (!Array.isArray(gt.beans) || !gt.beans.every((b) => typeof b === 'string' && b)) {
    throw new DifferentialError('E_SCHEMA', 'guardTable.beans must be a non-empty string array');
  }
  if (!Array.isArray(gt.records)) {
    throw new DifferentialError('E_SCHEMA', 'guardTable.records must be an array');
  }
  for (const [i, r] of gt.records.entries()) {
    assertClosed(r, GUARD_RECORD_KEYS, `guardTable.records[${i}]`, { allowMissing: true });
    assertString(r.bean, `guardTable.records[${i}].bean`);
    assertString(r.method, `guardTable.records[${i}].method`);
    if (r.state !== null && typeof r.state !== 'string') {
      throw new DifferentialError('E_SCHEMA', `guardTable.records[${i}].state must be string or null`);
    }
    assertEnum(r.outcome, GUARD_OUTCOMES, `guardTable.records[${i}].outcome`);
    if (r.errorCode !== undefined) assertString(r.errorCode, `guardTable.records[${i}].errorCode`);
  }
  return gt;
}

function validateModel(model, itemId) {
  assertClosed(model, ['schema', 'kind', 'facts'], `model(${itemId})`, { allowMissing: true });
  if (model.schema !== undefined && model.schema !== MODEL_SCHEMA) {
    throw new DifferentialError('E_SCHEMA', `model(${itemId}).schema "${String(model.schema)}" must be ${MODEL_SCHEMA}`);
  }
  assertObject(model.facts, `model(${itemId}).facts`);
  return model.facts;
}

const sortedUnique = (arr) => [...new Set(arr)].sort(compareUtf8);

/** 计算单个 item 的实际差分结果与 witness 重放上下文。 */
function computeItem(item, facts) {
  const id = item.id;
  const expected = item.expected;
  const base = { itemId: id, approx: item.approx ?? 'exact', polarity: item.polarity ?? 'safety', alias: 'none', skippedReason: null };

  if (id === 'WFD-04') {
    // join waitStepNames 缺省图依赖推导：推导 = 直接图前驱，显式与调度对照。
    assertObject(facts, `${id}.facts`);
    const nodes = assertStringArray(facts.nodes ?? [], `${id}.facts.nodes`);
    const edges = Array.isArray(facts.edges) ? facts.edges : [];
    const joins = Array.isArray(facts.joins) ? facts.joins : [];
    const scheduled = facts.scheduled && typeof facts.scheduled === 'object' ? facts.scheduled : {};
    const preds = new Map(nodes.map((n) => [n, []]));
    for (const e of edges) {
      if (!Array.isArray(e) || e.length !== 2) throw new DifferentialError('E_SCHEMA', `${id}.facts.edges must be [from,to] pairs`);
      if (preds.has(e[1])) preds.get(e[1]).push(e[0]);
    }
    const actualJoins = [];
    let modelMismatch = null;
    for (const [i, j] of joins.entries()) {
      assertClosed(j, ['name', 'waitStepNames'], `${id}.facts.joins[${i}]`, { allowMissing: true });
      assertString(j.name, `${id}.facts.joins[${i}].name`);
      if (j.waitStepNames !== undefined && j.waitStepNames !== null) assertStringArray(j.waitStepNames, `${id}.facts.joins[${i}].waitStepNames`);
      const derived = sortedUnique(preds.get(j.name) ?? []);
      const effective = j.waitStepNames == null ? derived : sortedUnique(j.waitStepNames);
      const sched = scheduled[j.name] === undefined ? null : sortedUnique(assertStringArray(scheduled[j.name], `${id}.facts.scheduled["${j.name}"]`));
      if (j.waitStepNames != null && canonicalJson(effective) !== canonicalJson(derived)) {
        modelMismatch = { state: j.name, expected: { derived }, actual: { explicit: effective } };
      }
      if (sched !== null && canonicalJson(sched) !== canonicalJson(effective)) {
        modelMismatch = modelMismatch ?? { state: j.name, event: 'schedule', expected: { effective }, actual: { scheduled: sched } };
      }
      actualJoins.push({ name: j.name, derived, waitStepNames: effective, scheduled: sched });
    }
    if (modelMismatch) {
      return { ...base, verdict: 'violated', reason: 'model-mismatch', alias: 'warn-cap-removed', witness: { ...modelMismatch, itemId: id } };
    }
    const wantJoins = expected.joins;
    if (wantJoins === undefined) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', witness: { itemId: id, expected, actual: { joins: actualJoins } } };
    }
    if (!Array.isArray(wantJoins)) throw new DifferentialError('E_SCHEMA', `${id}.expected.joins must be an array`);
    const simplified = actualJoins.map((j) => ({ name: j.name, waitStepNames: j.waitStepNames }));
    if (canonicalJson(simplified) !== canonicalJson(wantJoins)) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', witness: { itemId: id, expected: { joins: wantJoins }, actual: { joins: simplified } } };
    }
    return { ...base, verdict: 'proved', reason: null, alias: 'none', witness: null };
  }

  if (id === 'WFD-05') {
    // splitType and/or 与多出边组合：and 全评；or 首匹配遮蔽。
    const splits = Array.isArray(facts.splits) ? facts.splits : [];
    const actualSplits = [];
    let modelMismatch = null;
    let hasOrMulti = false;
    for (const [i, s] of splits.entries()) {
      assertClosed(s, ['name', 'splitType', 'targets'], `${id}.facts.splits[${i}]`);
      assertString(s.name, `${id}.facts.splits[${i}].name`);
      assertEnum(s.splitType, ['and', 'or'], `${id}.facts.splits[${i}].splitType`);
      const targets = assertStringArray(s.targets, `${id}.facts.splits[${i}].targets`);
      if (s.splitType === 'or' && targets.length > 1) hasOrMulti = true;
      if (!targets.length) modelMismatch = modelMismatch ?? { state: s.name, expected: { nonEmptyTargets: true }, actual: { targets } };
      const effectiveTargets = s.splitType === 'or' ? targets.slice(0, 1) : [...targets];
      const shadowed = s.splitType === 'or' ? targets.slice(1) : [];
      actualSplits.push({ name: s.name, splitType: s.splitType, effectiveTargets, shadowed });
    }
    if (modelMismatch) return { ...base, verdict: 'violated', reason: 'model-mismatch', witness: { ...modelMismatch, itemId: id } };
    const wantSplits = expected.splits;
    if (!Array.isArray(wantSplits)) throw new DifferentialError('E_SCHEMA', `${id}.expected.splits must be an array`);
    if (canonicalJson(actualSplits) !== canonicalJson(wantSplits)) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', alias: hasOrMulti ? 'warn-cap-removed' : 'none', approx: hasOrMulti ? 'over' : base.approx, witness: { itemId: id, expected: { splits: wantSplits }, actual: { splits: actualSplits } } };
    }
    return { ...base, verdict: 'proved', reason: null, alias: hasOrMulti ? 'warn-cap-removed' : 'none', approx: hasOrMulti ? 'over' : base.approx, witness: null };
  }

  if (id === 'WFD-06') {
    // on-signal↔waitSignals 对账：现语料发出面 0 → skipped(no-signal-emitters)。
    const emitters = sortedUnique(assertStringArray(facts.signalEmitters ?? [], `${id}.facts.signalEmitters`));
    const waited = sortedUnique(assertStringArray(facts.waitSignals ?? [], `${id}.facts.waitSignals`));
    if (emitters.length === 0) {
      return { ...base, verdict: 'skipped', reason: 'no-signal-emitters', alias: 'signal-emitters-empty', approx: 'under', witness: null };
    }
    const unmatchedEmitters = emitters.filter((s) => !waited.includes(s));
    const unmatchedWaits = waited.filter((s) => !emitters.includes(s));
    const actual = { signalEmitters: emitters, waitSignals: waited, unmatchedEmitters, unmatchedWaits };
    if (expected.signalEmitters !== undefined || expected.unmatchedEmitters !== undefined || expected.unmatchedWaits !== undefined) {
      const want = {
        signalEmitters: expected.signalEmitters ?? emitters,
        waitSignals: expected.waitSignals ?? waited,
        unmatchedEmitters: expected.unmatchedEmitters ?? unmatchedEmitters,
        unmatchedWaits: expected.unmatchedWaits ?? unmatchedWaits,
      };
      if (canonicalJson(want) !== canonicalJson(actual)) {
        return { ...base, verdict: 'violated', reason: 'expected-mismatch', witness: { itemId: id, expected: want, actual } };
      }
    }
    return { ...base, verdict: 'proved', reason: null, witness: null };
  }

  if (id === 'WFD-07') {
    // assignment/actors 引用与人工步骤完备（heuristic，approx=over）。
    const declaredActors = sortedUnique(assertStringArray(facts.declaredActors ?? [], `${id}.facts.declaredActors`));
    const steps = Array.isArray(facts.steps) ? facts.steps : [];
    const danglingActorRefs = new Set();
    const missingAssignment = [];
    const refs = assertStringArray(facts.actorRefs ?? [], `${id}.facts.actorRefs`);
    for (const r of refs) if (!declaredActors.includes(r)) danglingActorRefs.add(r);
    for (const [i, st] of steps.entries()) {
      assertClosed(st, ['name', 'human', 'assignment'], `${id}.facts.steps[${i}]`, { allowMissing: true });
      assertString(st.name, `${id}.facts.steps[${i}].name`);
      for (const r of assertStringArray(st.assignment ?? [], `${id}.facts.steps[${i}].assignment`)) {
        if (!declaredActors.includes(r)) danglingActorRefs.add(`${st.name}:${r}`);
      }
      if (st.human === true && (!st.assignment || st.assignment.length === 0)) missingAssignment.push(st.name);
    }
    const actual = { danglingActorRefs: [...danglingActorRefs].sort(compareUtf8), missingAssignment: missingAssignment.sort(compareUtf8) };
    const want = {
      danglingActorRefs: expected.danglingActorRefs ?? [],
      missingAssignment: expected.missingAssignment ?? [],
    };
    if (canonicalJson(want) !== canonicalJson(actual)) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', alias: 'assignment-heuristic', approx: 'over', witness: { itemId: id, expected: want, actual } };
    }
    return { ...base, verdict: 'proved', reason: null, alias: 'assignment-heuristic', approx: 'over', witness: null };
  }

  if (id === 'TFD-08') {
    // task choose 有 otherwise、if 有 else、case match 无恒遮蔽。
    const chooses = Array.isArray(facts.chooses) ? facts.chooses : [];
    const ifs = Array.isArray(facts.ifs) ? facts.ifs : [];
    const missingOtherwise = [];
    const missingElse = [];
    const shadowedMatches = [];
    for (const [i, c] of chooses.entries()) {
      assertClosed(c, ['name', 'cases', 'hasOtherwise'], `${id}.facts.chooses[${i}]`, { allowMissing: true });
      assertString(c.name, `${id}.facts.chooses[${i}].name`);
      if (!c.hasOtherwise) missingOtherwise.push(c.name);
      const seen = new Set();
      for (const m of assertStringArray(c.cases ?? [], `${id}.facts.chooses[${i}].cases`)) {
        if (seen.has(m)) shadowedMatches.push(`${c.name}:${m}`);
        seen.add(m);
      }
    }
    for (const [i, c] of ifs.entries()) {
      assertClosed(c, ['name', 'hasElse'], `${id}.facts.ifs[${i}]`, { allowMissing: true });
      assertString(c.name, `${id}.facts.ifs[${i}].name`);
      if (!c.hasElse) missingElse.push(c.name);
    }
    const actual = {
      missingOtherwise: missingOtherwise.sort(compareUtf8),
      missingElse: missingElse.sort(compareUtf8),
      shadowedMatches: shadowedMatches.sort(compareUtf8),
    };
    const want = {
      missingOtherwise: expected.missingOtherwise ?? [],
      missingElse: expected.missingElse ?? [],
      shadowedMatches: expected.shadowedMatches ?? [],
    };
    if (canonicalJson(want) !== canonicalJson(actual)) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', witness: { itemId: id, expected: want, actual } };
    }
    return { ...base, verdict: 'proved', reason: null, witness: null };
  }

  if (id === 'TFD-09') {
    // maxRetryCount 非负、persistVars/saveState 恢复语义与运行时一致。
    const rawRetry = facts.maxRetryCount;
    let retryValid = true;
    if (rawRetry !== undefined && rawRetry !== null) {
      if (typeof rawRetry !== 'number' || !Number.isInteger(rawRetry) || rawRetry < 0) retryValid = false;
    }
    const declaredInputs = sortedUnique(assertStringArray(facts.declaredInputs ?? [], `${id}.facts.declaredInputs`));
    const persistVars = assertStringArray(facts.persistVars ?? [], `${id}.facts.persistVars`);
    const saveState = facts.saveState === true;
    const mandatoryInputs = assertStringArray(facts.mandatoryInputs ?? [], `${id}.facts.mandatoryInputs`);
    const persistedInputs = assertStringArray(facts.persistedInputs ?? [], `${id}.facts.persistedInputs`);
    const recoveryIssues = [];
    for (const v of persistVars) if (!declaredInputs.includes(v)) recoveryIssues.push(`persistVars:${v}`);
    if (saveState) {
      for (const inp of mandatoryInputs) if (!persistedInputs.includes(inp)) recoveryIssues.push(`mandatory-unpersisted:${inp}`);
    }
    const actual = { retryValid, recoveryConsistent: recoveryIssues.length === 0, recoveryIssues: recoveryIssues.sort(compareUtf8) };
    if (!retryValid) {
      return { ...base, verdict: 'violated', reason: 'model-mismatch', witness: { itemId: id, state: 'maxRetryCount', expected: { retryValid: true }, actual: { retryValid: false, maxRetryCount: rawRetry } } };
    }
    if (recoveryIssues.length && expected.recoveryConsistent !== false) {
      return { ...base, verdict: 'violated', reason: 'model-mismatch', witness: { itemId: id, event: 'recovery', expected: { recoveryConsistent: true }, actual } };
    }
    const want = {
      retryValid: expected.retryValid ?? true,
      recoveryConsistent: expected.recoveryConsistent ?? true,
      recoveryIssues: expected.recoveryIssues ?? [],
    };
    if (canonicalJson(want) !== canonicalJson(actual)) {
      return { ...base, verdict: 'violated', reason: 'expected-mismatch', witness: { itemId: id, expected: want, actual } };
    }
    return { ...base, verdict: 'proved', reason: null, witness: null };
  }

  throw new DifferentialError('E_SCHEMA', `unsupported item id "${id}"`);
}

/**
 * 独立守卫表索引：key = `${bean}:${method}@${state}`（state 为 null 时写 "null"）。
 * 覆盖全部 assertCan* × (状态域 ∪ {null})；records 中非 assertCan* 方法不进入穷举域。
 */
export function indexGuardTable(gt) {
  validateGuardTable(gt);
  const index = new Map();
  const beans = new Set(gt.beans);
  const methods = new Set();
  const states = new Set();
  const duplicates = [];
  const invalid = [];
  for (const r of gt.records) {
    if (!r.method.startsWith('assertCan')) continue;
    const key = `${r.bean}:${r.method}@${r.state === null ? 'null' : r.state}`;
    if (index.has(key)) duplicates.push(key);
    else index.set(key, r);
    beans.add(r.bean);
    methods.add(`${r.bean}:${r.method}`);
    if (r.state !== null) states.add(r.state);
    if (r.outcome === 'denied' && !r.errorCode) invalid.push({ key, issue: 'denied-missing-errorCode' });
    if (r.outcome === 'allowed' && r.errorCode !== undefined) invalid.push({ key, issue: 'allowed-with-errorCode' });
  }
  const stateDomain = [...states].sort(compareUtf8);
  const missing = [];
  for (const m of [...methods].sort(compareUtf8)) {
    for (const s of [...stateDomain, null]) {
      const key = `${m}@${s === null ? 'null' : s}`;
      if (!index.has(key)) missing.push(key);
    }
  }
  return {
    index,
    beans: [...beans].sort(compareUtf8),
    methods: [...methods].sort(compareUtf8),
    stateDomain,
    missing: missing.sort(compareUtf8),
    duplicates: duplicates.sort(compareUtf8),
    invalid: invalid.sort((a, b) => compareUtf8(a.key, b.key)),
    totalExpected: methods.size * (stateDomain.length + 1),
  };
}

/** 独立重放 witness：重新从输入与模型计算该 item 的实际差分，确认确实违例；任何篡改即 fail-loud。 */
export async function replayWitness(witness, { input, modelsByPath = null, expectedReason = null } = {}) {
  assertClosed(witness, WITNESS_KEYS, 'witness', { allowMissing: true });
  const item = input?.items?.find((x) => x.id === witness.itemId);
  if (!item) throw new DifferentialError('E_WITNESS_REPLAY', `witness itemId "${witness.itemId}" is not in input`);
  let facts;
  if (modelsByPath && Object.prototype.hasOwnProperty.call(modelsByPath, item.modelPath)) {
    facts = validateModel(modelsByPath[item.modelPath], item.id);
  } else {
    facts = validateModel(JSON.parse(await readFile(item.modelPath, 'utf8')), item.id);
  }
  const row = computeItem(item, facts);
  if (row.verdict !== 'violated' || (expectedReason !== null && row.reason !== expectedReason)
      || canonicalJson(row.witness.expected) !== canonicalJson(witness.expected)
      || canonicalJson(row.witness.actual) !== canonicalJson(witness.actual)) {
    throw new DifferentialError('E_WITNESS_REPLAY', `witness for ${witness.itemId} does not replay to the recorded violation`);
  }
  return true;
}

/** 守卫表维度 witness 独立重放：重新穷举核对缺失/重复/非法记录与 expected 对照。 */
export function replayGuardWitness(witness, input) {
  assertClosed(witness, WITNESS_KEYS, 'witness', { allowMissing: true });
  const gi = indexGuardTable(input.guardTable);
  const candidates = [reconcileGuardTable(gi).witness];
  for (const item of input.items) {
    if (item.expected.guardOutcomes) {
      const g = checkGuardOutcomeExpectation(item.expected.guardOutcomes, gi);
      if (g) candidates.push(g.witness);
    }
  }
  if (!candidates.some((c) => c && canonicalJson(c) === canonicalJson(witness))) {
    throw new DifferentialError('E_WITNESS_REPLAY', `guard witness does not replay to the recorded violation`);
  }
  return true;
}

const ALIAS_PRIORITY = [
  'warn-cap-removed', 'assignment-heuristic', 'signal-emitters-empty', 'guard-polarity-inverted',
];

function pickAlias(rowAliases) {
  for (const a of ALIAS_PRIORITY) if (rowAliases.includes(a)) return a;
  return 'none';
}

/**
 * diff(input, { modelsByPath?, witnessReplay? })
 * - modelsByPath 可选注入模型事实（测试/离线复用）；缺省按 item.modelPath 读 JSON。
 */
export async function diff(input, { modelsByPath = null, witnessReplay = true } = {}) {
  validateInput(input);
  const runId = runIdFromInput(input);
  const base = { runId, mode: 'diff' };

  const rows = [];
  const guardIndex = input.guardTable ? indexGuardTable(input.guardTable) : null;

  for (const item of input.items) {
    let facts;
    if (modelsByPath && Object.prototype.hasOwnProperty.call(modelsByPath, item.modelPath)) {
      facts = modelsByPath[item.modelPath];
    } else {
      try {
        facts = JSON.parse(await readFile(item.modelPath, 'utf8'));
      } catch (e) {
        if (e.code === 'ENOENT' || e.code === 'EISDIR') {
          rows.push({ ...baseRow(item), verdict: 'skipped', reason: 'non-projectable', approx: 'under', witness: null });
          continue;
        }
        throw new DifferentialError('E_LOAD', `cannot load model ${item.modelPath}: ${e.message}`);
      }
    }
    try {
      facts = validateModel(facts, item.id);
    } catch (e) {
      if (e instanceof DifferentialError && e.code === 'E_SCHEMA') throw e;
      throw new DifferentialError('E_LOAD', `invalid model ${item.modelPath}: ${e.message}`);
    }
    const row = computeItem(item, facts);
    // 若 item.expected 挂了 guardOutcomes，则一并对账守卫表（缺表忠实 skipped）。
    if (item.expected.guardOutcomes) {
      if (!guardIndex) {
        rows.push({ itemId: 'guardTable', verdict: 'skipped', reason: 'guard-table-absent', approx: 'under', polarity: 'safety', alias: 'none', witness: null });
      } else {
        const g = checkGuardOutcomeExpectation(item.expected.guardOutcomes, guardIndex);
        if (g) rows.push({ itemId: 'guardTable', ...g, polarity: 'safety', approx: 'exact' });
      }
    }
    rows.push(row);
  }

  // 守卫表穷举维度（独立分母行）：缺表忠实 skipped(guard-table-absent)。
  if (!guardIndex) {
    rows.push({ itemId: 'guardTable', verdict: 'skipped', reason: 'guard-table-absent', approx: 'under', polarity: 'safety', alias: 'none', witness: null });
  } else {
    rows.push(reconcileGuardTable(guardIndex));
  }

  if (rows.length > MAX_ITEMS) {
    return makeReport({
      ...base, denominator: rows.length, verdict: 'unprovable', reason: 'bound-exceeded',
      approx: 'under', polarity: 'safety', alias: 'none', witness: null,
      summary: makeSummary({ proved: 0, violated: 0, unprovable: 1, skipped: 0 }, 0, 0),
    });
  }

  const counts = { proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  for (const r of rows) counts[r.verdict]++;
  const aliased = rows.filter((r) => r.alias && r.alias !== 'none');
  const alias = pickAlias(aliased.map((r) => r.alias));
  const violated = rows.find((r) => r.verdict === 'violated');
  const skipped = rows.find((r) => r.verdict === 'skipped');
  const unprovable = rows.find((r) => r.verdict === 'unprovable');

  let verdict;
  let reason;
  if (violated) { verdict = 'violated'; reason = violated.reason; }
  else if (unprovable) { verdict = 'unprovable'; reason = unprovable.reason ?? 'bound-exceeded'; }
  else if (counts.proved > 0) { verdict = 'proved'; reason = null; }
  else { verdict = 'skipped'; reason = skipped?.reason ?? 'empty-denominator'; }

  // approx 由决定 verdict 的活跃行确定：skipped/unprovable 行不稀释 exact 阻塞门禁。
  const approx = verdict === 'violated'
    ? (rows.filter((r) => r.verdict === 'violated').some((r) => r.approx === 'over') ? 'over' : 'exact')
    : verdict === 'proved'
      ? (rows.some((r) => r.approx === 'over') ? 'over' : 'exact')
      : 'under';
  const polarity = rows.some((r) => r.verdict === 'violated' && r.polarity === 'reach') ? 'reach' : 'safety';

  let witness = null;
  if (verdict === 'violated') {
    assertClosed(violated.witness, WITNESS_KEYS, 'witness', { allowMissing: true });
    witness = { ...violated.witness };
    if (witnessReplay) {
      if (violated.itemId === 'guardTable') replayGuardWitness(witness, input);
      else await replayWitness(witness, { input, modelsByPath, expectedReason: violated.reason });
    }
  }

  return makeReport({
    ...base, denominator: rows.length, verdict, reason, approx, polarity, alias, witness,
    summary: makeSummary(counts, aliased.length, witness ? 1 : 0),
  });
}

function baseRow(item) {
  return {
    itemId: item.id, approx: item.approx ?? 'exact', polarity: item.polarity ?? 'safety', alias: 'none', witness: null,
  };
}

function checkGuardOutcomeExpectation(wantMap, guardIndex) {
  assertObject(wantMap, 'expected.guardOutcomes');
  for (const key of Object.keys(wantMap).sort(compareUtf8)) {
    const want = wantMap[key];
    assertEnum(want, GUARD_OUTCOMES, `expected.guardOutcomes["${key}"]`);
    const actual = guardIndex.index.get(key);
    if (!actual || actual.outcome !== want) {
      return {
        verdict: 'violated', reason: 'guard-mismatch', approx: 'exact',
        alias: actual ? 'guard-polarity-inverted' : 'none',
        witness: {
          itemId: 'guardTable', state: key.split('@')[1] ?? null,
          expected: { key, outcome: want },
          actual: { key, outcome: actual?.outcome ?? null },
        },
      };
    }
  }
  return null;
}

/** 守卫表穷举对账行：全部 assertCan* × (状态域 ∪ {null}) 精确全覆盖。 */
function reconcileGuardTable(gi) {
  const firstDefect = gi.missing[0] ?? gi.duplicates[0] ?? gi.invalid[0]?.key;
  if (firstDefect) {
    const detail = gi.missing.length ? { missingPairs: gi.missing }
      : gi.duplicates.length ? { duplicatePairs: gi.duplicates }
        : { invalidRecords: gi.invalid };
    return {
      itemId: 'guardTable', verdict: 'violated', reason: 'guard-mismatch',
      approx: 'exact', polarity: 'safety', alias: 'none',
      witness: {
        itemId: 'guardTable', state: firstDefect.includes('@') ? firstDefect.split('@').slice(1).join('@') : null,
        expected: { exhaustiveCoverage: true, totalExpected: gi.totalExpected },
        actual: detail,
      },
    };
  }
  return { itemId: 'guardTable', verdict: 'proved', reason: null, approx: 'exact', polarity: 'safety', alias: 'none', witness: null };
}

// ---------------- 状态轴普查双口径 ----------------

/** 由 nop-census-v1 计算 census-dual-scope-v1：含/不含豁免双口径 + 逐项可解释 delta。 */
export function censusDualScope(census) {
  validateCensus(census);
  const runId = runIdFromInput(census, 'cds-');
  const delta = [];
  let withExemptions = 0;
  let withoutExemptions = 0;
  for (const a of census.artifacts) {
    const w = a.dualCount.withExclusions;
    const wo = a.dualCount.withoutExclusions;
    withExemptions += w;
    withoutExemptions += wo;
    if (w !== wo) {
      let reason = 'exemption-scope-difference';
      if (String(a.provenance).includes('_dump')) reason = '_dump-copy-exemption';
      else if (String(a.provenance).includes('_tmp')) reason = '_tmp-pilot-exemption';
      else if (String(a.provenance).includes('target/')) reason = 'target-build-output-exemption';
      delta.push({
        kind: a.kind, repo: a.repo,
        withExemptions: w, withoutExemptions: wo,
        delta: w - wo, reason,
      });
    }
  }
  delta.sort((a, b) => compareUtf8(a.kind, b.kind) || compareUtf8(a.repo, b.repo));
  const out = {
    schema: CENSUS_DUAL_SCHEMA,
    runId,
    total: withExemptions,
    withExemptions,
    withoutExemptions,
    delta,
  };
  assertClosed(out, CENSUS_DUAL_KEYS, 'census-dual-scope-v1');
  for (const d of delta) assertClosed(d, CENSUS_DELTA_KEYS, 'census-dual-scope-v1.delta[]');
  if (delta.reduce((s, d) => s + d.delta, 0) !== withExemptions - withoutExemptions) {
    throw new DifferentialError('E_DELTA', 'census dual-scope delta does not explain withExemptions - withoutExemptions');
  }
  return out;
}

export function isProtectedOut(outPath) {
  if (typeof outPath !== 'string' || !outPath) return false;
  return path.resolve(outPath).split(path.sep).includes('analyzed');
}
