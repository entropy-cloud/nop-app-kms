/**
 * runtime-differential.mjs — 差分 ①③ harness（契约权威：docs/design/fsm-proof-toolchain.md「差分 ①③ harness 契约」）。
 *
 * ① load-diff：真实 .fsm.xml 语料经 parseXmlLoose + xdsl-loader.loadXdsl(xdefText, xmlText)
 *    + normalizeModel 规范化后，与受控装载快照逐文件对账。
 * ③ step-diff：runtime-trace-v1 逐边与 semantics.step() 六类封闭结果对账，
 *    产出封闭四值 verdict、封闭 reason/alias/approx、可独立重放的 witness。
 *
 * 封闭集（与 owner doc 逐字一致，不得私改）：
 *   STEP_KINDS = transition | ignored | guard-error | error:no-transition-for-event
 *                | error:undefined-state | error:unknown-state-value
 *   REPORT_KEYS = schema, runId, mode, corpusOrTrace, denominator, verdict,
 *                 reason, approx, alias, witness, summary
 *   VERDICTS = proved | violated | unprovable | skipped
 *   REASONS = non-projectable | no-snapshot | empty-denominator | load-mismatch
 *             | step-kind-mismatch | transition-id-mismatch | guard-error-mismatch
 *             | bound-exceeded
 *   ALIASES = none | kind-alias | swallow-vs-ignored
 *             | unknown-state-vs-undefined-state | guard-exception-vs-guard-error
 *   APPROX = exact | over | under
 *   SUMMARY_KEYS = total, proved, violated, unprovable, skipped, aliasCount, witnessCount
 *   WITNESS_KEYS = state, event, expectedKind, actualKind, transitionId?
 *
 * 无时间戳、确定性排序、runId = rd- + sha256(canonicalJson(input))[0:16]；
 * proved 时 reason = null（键存在，封闭集约束作用于非空 reason）。
 */

import { readFile, readdir } from 'node:fs/promises';
import path from 'node:path';
import { parseXmlLoose } from '../xml-loose.mjs';
import { loadXdsl } from '../xdsl-loader.mjs';
import { canonicalJson, sha256, compareUtf8 } from '../semantic-core/lexer.mjs';
import { normalizeModel, step } from './semantics.mjs';
import { evalBool } from './evaluator.mjs';

export const TRACE_SCHEMA = 'runtime-trace-v1';
export const LOAD_DIFF_SCHEMA = 'runtime-load-diff-v1';
export const STEP_DIFF_SCHEMA = 'runtime-step-diff-v1';
export const SNAPSHOT_SCHEMA = 'runtime-load-snapshot-v1';

export const TRACE_KEYS = Object.freeze(['schema', 'xdefPath', 'modelPath', 'snapshots', 'steps']);
export const SNAPSHOT_ENTRY_KEYS = Object.freeze(['stateValue', 'expectedNormalized']);
export const STEP_ENTRY_KEYS = Object.freeze(['state', 'event', 'expectedKind', 'transitionId', 'guardEvalResult']);
export const WITNESS_KEYS = Object.freeze(['state', 'event', 'expectedKind', 'actualKind', 'transitionId']);

export const STEP_KINDS = Object.freeze([
  'transition', 'ignored', 'guard-error',
  'error:no-transition-for-event', 'error:undefined-state', 'error:unknown-state-value',
]);
export const REPORT_KEYS = Object.freeze([
  'schema', 'runId', 'mode', 'corpusOrTrace', 'denominator',
  'verdict', 'reason', 'approx', 'alias', 'witness', 'summary',
]);
export const VERDICTS = Object.freeze(['proved', 'violated', 'unprovable', 'skipped']);
export const REASONS = Object.freeze([
  'non-projectable', 'no-snapshot', 'empty-denominator', 'load-mismatch',
  'step-kind-mismatch', 'transition-id-mismatch', 'guard-error-mismatch', 'bound-exceeded',
]);
export const ALIASES = Object.freeze([
  'none', 'kind-alias', 'swallow-vs-ignored',
  'unknown-state-vs-undefined-state', 'guard-exception-vs-guard-error',
]);
export const APPROX = Object.freeze(['exact', 'over', 'under']);
export const SUMMARY_KEYS = Object.freeze([
  'total', 'proved', 'violated', 'unprovable', 'skipped', 'aliasCount', 'witnessCount',
]);

export const MAX_ITEMS = 10000;

export class DifferentialError extends Error {
  constructor(code, message) {
    super(message);
    this.name = 'DifferentialError';
    this.code = code;
  }
}

function assertClosed(obj, keys, label, { allowMissing = false } = {}) {
  if (!obj || typeof obj !== 'object' || Array.isArray(obj)) {
    throw new DifferentialError('E_SCHEMA', `${label} must be an object`);
  }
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

export function runIdFromInput(input) {
  return `rd-${sha256(canonicalJson(input)).slice(0, 16)}`;
}

/** 归一化视图：xml-loose + xdsl-loader + normalizeModel 的确定性投影。 */
export function normalizedView(model, stateValue = null) {
  return {
    stateValue: stateValue === null ? null : String(stateValue),
    stateValueType: model.stateValueType,
    ignoreUnknownTransition: model.ignoreUnknownTransition,
    states: model.states.map((s) => ({
      fullStateId: s.fullStateId,
      stateValue: s.stateValue === undefined ? null : s.stateValue,
      final: s.final,
      initial: s.initial,
      onDone: s.onDone,
      onError: s.onError,
    })),
    edges: model.edges.map((e) => {
      const out = { id: e.id, from: e.from, container: e.container, event: e.event, target: e.target, kind: e.kind };
      if (e.when !== undefined) out.when = e.when;
      return out;
    }),
    findings: model.findings.map((f) => ({ code: f.code, where: f.where })),
    unsupported: model.unsupported.map((u) => ({ code: u.code, where: u.where })),
    stats: model.stats,
  };
}

/** 装载一致性对账载荷的规范哈希。 */
export function normalizedHash(view) {
  return sha256(canonicalJson(view));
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

function makeReport({ schema, mode, runId, corpusOrTrace, denominator, verdict, reason, approx, alias, witness, summary }) {
  const report = {
    schema, runId, mode, corpusOrTrace, denominator,
    verdict: assertEnum(verdict, VERDICTS, 'verdict'),
    reason: reason === null ? null : assertEnum(reason, REASONS, 'reason'),
    approx: assertEnum(approx, APPROX, 'approx'),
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

function skippedReport({ schema, mode, runId, corpusOrTrace, denominator, reason }) {
  return makeReport({
    schema, mode, runId, corpusOrTrace, denominator,
    verdict: 'skipped', reason: assertEnum(reason, REASONS, 'reason'),
    approx: 'under', alias: 'none', witness: null,
    summary: makeSummary({ proved: 0, violated: 0, unprovable: 0, skipped: 0 }, 0, 0),
  });
}

function unprovableBoundReport({ schema, mode, runId, corpusOrTrace, denominator }) {
  return makeReport({
    schema, mode, runId, corpusOrTrace, denominator,
    verdict: 'unprovable', reason: 'bound-exceeded', approx: 'under', alias: 'none', witness: null,
    summary: makeSummary({ proved: 0, violated: 0, unprovable: 1, skipped: 0 }, 0, 0),
  });
}

// ---------------- 语料枚举与装载 ----------------

export async function enumerateCorpus(corpusDir) {
  const out = [];
  async function walk(dir) {
    const entries = await readdir(dir, { withFileTypes: true });
    for (const e of entries) {
      const full = path.join(dir, e.name);
      if (e.isDirectory()) await walk(full);
      else if (e.isFile() && e.name.endsWith('.fsm.xml')) out.push(full);
    }
  }
  await walk(corpusDir);
  out.sort(compareUtf8);
  return out;
}

function loadModelFromXml(xdefText, xmlText) {
  const parsed = parseXmlLoose(xmlText, { loose: true, onDuplicate: () => {} });
  if (!parsed) throw new DifferentialError('E_LOAD', 'parseXmlLoose returned no root');
  const { data, report } = loadXdsl(xdefText, xmlText);
  const model = normalizeModel({ data });
  return { model, loadErrors: report.errors, loadWarnings: report.warnings };
}

/** 比对受控快照条目与实际归一化视图；一致返回 null，不一致返回首个封闭 reason。 */
function compareSnapshotEntry(entry, view) {
  if (entry && typeof entry === 'object' && Object.prototype.hasOwnProperty.call(entry, 'expectedNormalized')) {
    return canonicalJson(entry.expectedNormalized) === canonicalJson(view) ? null : 'load-mismatch';
  }
  if (entry && typeof entry === 'object' && typeof entry.normalizedHash === 'string') {
    if (entry.normalizedHash !== normalizedHash(view)) return 'load-mismatch';
    if (entry.stateCount !== undefined && entry.stateCount !== view.states.length) return 'load-mismatch';
    if (entry.states !== undefined && entry.states !== view.states.length) return 'load-mismatch';
    if (entry.edges !== undefined && entry.edges !== view.edges.length) return 'load-mismatch';
    if (entry.initial !== undefined && entry.initial !== null) {
      const top = view.states.find((s) => s.stateValue === entry.initial || s.fullStateId === entry.initial);
      if (!top) return 'load-mismatch';
    }
    if (entry.ignoreUnknownTransition !== undefined && entry.ignoreUnknownTransition !== view.ignoreUnknownTransition) {
      return 'load-mismatch';
    }
    return null;
  }
  throw new DifferentialError('E_SCHEMA', 'snapshot entry lacks normalizedHash or expectedNormalized');
}

// ---------------- ① load-diff ----------------

/**
 * loadDiff({ corpus, xdef, snapshot, corpusLabel, xdefText?, xmlByRel? })
 * - snapshot 为 null/undefined → skipped(non-projectable)
 * - snapshot.models 为空 → skipped(no-snapshot)
 * - 语料无 .fsm.xml 或快照与语料无交集 → skipped(empty-denominator)
 */
export async function loadDiff({ corpus, xdef, snapshot, corpusLabel = corpus, xdefText = null, xmlByRel = null }) {
  const input = {
    mode: 'load-diff', corpus: corpusLabel, xdef,
    snapshot: snapshot === null || snapshot === undefined ? null : snapshot,
  };
  const runId = runIdFromInput(input);
  const base = { schema: LOAD_DIFF_SCHEMA, mode: 'load-diff', runId, corpusOrTrace: corpusLabel };

  if (snapshot === null || snapshot === undefined) {
    return skippedReport({ ...base, denominator: 0, reason: 'non-projectable' });
  }
  assertClosed(snapshot, ['schema', 'corpus', 'xdefPath', 'models', 'note'], 'load snapshot', { allowMissing: true });
  if (snapshot.schema !== undefined && snapshot.schema !== SNAPSHOT_SCHEMA) {
    throw new DifferentialError('E_SCHEMA', `snapshot schema "${snapshot.schema}" is outside closed contract`);
  }
  const models = snapshot.models;
  if (!models || typeof models !== 'object' || Array.isArray(models)) {
    throw new DifferentialError('E_SCHEMA', 'snapshot.models must be an object');
  }
  const snapKeys = Object.keys(models).sort(compareUtf8);
  if (snapKeys.length === 0) {
    return skippedReport({ ...base, denominator: 0, reason: 'no-snapshot' });
  }

  const xdefSrc = xdefText !== null ? xdefText : await readFile(xdef, 'utf8');
  const files = xmlByRel
    ? snapKeys.filter((rel) => Object.prototype.hasOwnProperty.call(xmlByRel, rel)).sort(compareUtf8)
    : (await enumerateCorpus(corpus)).sort(compareUtf8);
  if (files.length === 0 || files.length > MAX_ITEMS) {
    return files.length === 0
      ? skippedReport({ ...base, denominator: 0, reason: 'empty-denominator' })
      : unprovableBoundReport({ ...base, denominator: files.length });
  }
  if (snapKeys.length > MAX_ITEMS) {
    return unprovableBoundReport({ ...base, denominator: snapKeys.length });
  }

  const counts = { proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  let denominator = 0;
  let firstReason = null;
  let firstWitness = null;
  for (const full of files) {
    const rel = xmlByRel ? full : path.relative(corpus, full).split(path.sep).join('/');
    const entry = models[rel];
    if (!entry) continue; // 语料中未被受控快照覆盖的文件不计入分母
    denominator++;
    const xmlText = xmlByRel ? xmlByRel[rel] : await readFile(full, 'utf8');
    let actualView;
    try {
      const { model, loadErrors } = loadModelFromXml(xdefSrc, xmlText);
      if (loadErrors.length) {
        firstReason = firstReason ?? 'load-mismatch';
        counts.violated++;
        if (!firstWitness) firstWitness = { state: '(load)', event: rel, expectedKind: 'transition', actualKind: 'load-mismatch' };
        continue;
      }
      actualView = normalizedView(model);
    } catch (e) {
      firstReason = firstReason ?? 'load-mismatch';
      counts.violated++;
      if (!firstWitness) firstWitness = { state: '(load)', event: rel, expectedKind: 'transition', actualKind: 'load-mismatch' };
      continue;
    }
    const mismatch = compareSnapshotEntry(entry, actualView);
    if (mismatch) {
      firstReason = firstReason ?? mismatch;
      counts.violated++;
      if (!firstWitness) firstWitness = { state: '(load)', event: rel, expectedKind: 'transition', actualKind: 'load-mismatch' };
    } else {
      counts.proved++;
    }
  }

  if (denominator === 0) {
    return skippedReport({ ...base, denominator: 0, reason: 'empty-denominator' });
  }
  const verdict = counts.violated > 0 ? 'violated' : 'proved';
  const witness = verdict === 'violated' ? firstWitness : null;
  if (witness) await replayLoadWitness(witness, { snapshot: models, xdefText: xdefSrc, xmlByRel, corpus, rel: witness.event });
  return makeReport({
    ...base, denominator, verdict,
    reason: verdict === 'violated' ? firstReason : null,
    approx: 'exact', alias: 'none', witness,
    summary: makeSummary(counts, 0, witness ? 1 : 0),
  });
}

/** 独立重放装载 witness：重新从 XML 归一化并核对快照一致性，不一致即 fail-loud。 */
export async function replayLoadWitness(witness, context) {
  assertClosed(witness, WITNESS_KEYS, 'load witness', { allowMissing: true });
  const { snapshot, xdefText, xmlByRel, corpus, rel } = context ?? {};
  const targetRel = rel ?? witness.event;
  if (!snapshot || !Object.prototype.hasOwnProperty.call(snapshot, targetRel)) {
    throw new DifferentialError('E_WITNESS_REPLAY', `load witness refers to unknown model ${targetRel}`);
  }
  let xmlText = xmlByRel ? xmlByRel[targetRel] : null;
  if (xmlText === null || xmlText === undefined) {
    if (!corpus) throw new DifferentialError('E_WITNESS_REPLAY', `load witness replay requires corpus or xml for ${targetRel}`);
    xmlText = await readFile(path.join(corpus, targetRel), 'utf8');
  }
  const { model, loadErrors } = loadModelFromXml(xdefText, xmlText);
  if (loadErrors.length || compareSnapshotEntry(snapshot[targetRel], normalizedView(model)) === null) {
    throw new DifferentialError('E_WITNESS_REPLAY', `load witness ${targetRel} replays without mismatch`);
  }
  return true;
}

// ---------------- ③ step-diff ----------------

export function validateTrace(trace) {
  assertClosed(trace, TRACE_KEYS, 'runtime-trace-v1');
  if (trace.schema !== TRACE_SCHEMA) {
    throw new DifferentialError('E_SCHEMA', `trace schema "${String(trace.schema)}" must be ${TRACE_SCHEMA}`);
  }
  if (typeof trace.xdefPath !== 'string' || !trace.xdefPath) {
    throw new DifferentialError('E_SCHEMA', 'trace.xdefPath must be a non-empty string');
  }
  if (typeof trace.modelPath !== 'string' || !trace.modelPath) {
    throw new DifferentialError('E_SCHEMA', 'trace.modelPath must be a non-empty string');
  }
  if (!Array.isArray(trace.snapshots) || !Array.isArray(trace.steps)) {
    throw new DifferentialError('E_SCHEMA', 'trace.snapshots and trace.steps must be arrays');
  }
  for (const s of trace.snapshots) {
    assertClosed(s, SNAPSHOT_ENTRY_KEYS, 'trace snapshot');
    if (s.expectedNormalized === null || typeof s.expectedNormalized !== 'object') {
      throw new DifferentialError('E_SCHEMA', 'trace snapshot.expectedNormalized must be an object');
    }
  }
  for (const [i, st] of trace.steps.entries()) {
    assertClosed(st, STEP_ENTRY_KEYS, `trace.steps[${i}]`, { allowMissing: true });
    if (typeof st.state !== 'string' && typeof st.state !== 'number' && typeof st.state !== 'boolean') {
      throw new DifferentialError('E_SCHEMA', `trace.steps[${i}].state missing`);
    }
    if (typeof st.event !== 'string') {
      throw new DifferentialError('E_SCHEMA', `trace.steps[${i}].event must be a string`);
    }
    assertEnum(st.expectedKind, STEP_KINDS, `trace.steps[${i}].expectedKind`);
    if (st.transitionId !== undefined && (typeof st.transitionId !== 'string' || !st.transitionId)) {
      throw new DifferentialError('E_SCHEMA', `trace.steps[${i}].transitionId must be a non-empty string`);
    }
    if (st.guardEvalResult !== undefined && typeof st.guardEvalResult !== 'boolean') {
      throw new DifferentialError('E_SCHEMA', `trace.steps[${i}].guardEvalResult must be boolean`);
    }
  }
  return trace;
}

/** 封闭差分别名判定：仅当 expectedKind ≠ actualKind 且落入已钉死等价类时返回别名，否则 'none'。 */
export function resolveAlias(st, actual, model) {
  const e = st.expectedKind;
  const a = actual.kind;
  if (e === a) return 'none';
  const pair = [e, a].sort(compareUtf8).join('|');
  const hasGuard = (() => {
    const fromState = model?.stateValueIndex?.get(
      model?.stateValueType === 'INT' ? Number(st.state) : String(st.state),
    );
    return !!fromState && Object.values(fromState.raw.transition ?? {}).some(
      (t) => t && t.when !== undefined,
    );
  })();
  if (pair === ['ignored', 'error:no-transition-for-event'].sort(compareUtf8).join('|')) {
    return 'swallow-vs-ignored';
  }
  if (pair === ['error:undefined-state', 'error:unknown-state-value'].sort(compareUtf8).join('|')) {
    return 'unknown-state-vs-undefined-state';
  }
  if (pair === ['guard-error', 'error:no-transition-for-event'].sort(compareUtf8).join('|')
    || pair === ['guard-error', 'ignored'].sort(compareUtf8).join('|')) {
    return hasGuard ? 'guard-exception-vs-guard-error' : 'none';
  }
  if (e === 'ignored' && a === 'transition' && actual.to === undefined) {
    return 'kind-alias';
  }
  if (e === 'transition' && a === 'ignored') {
    // target 缺省的 transition 与吞没无状态移动在外部轨迹中均记为无状态变化
    const fromState = model?.stateValueIndex?.get(
      model?.stateValueType === 'INT' ? Number(st.state) : String(st.state),
    );
    const targetless = fromState && Object.values(fromState.raw.transition ?? {}).some(
      (t) => t && t.event == null && t.target == null,
    );
    return targetless ? 'kind-alias' : 'none';
  }
  return 'none';
}

/** 按 runtime-trace-v1 步骤构造 step() 的守卫注入函数。 */
function guardEvalForStep(st) {
  if (st.guardEvalResult !== undefined) return () => st.guardEvalResult;
  // 未提供布尔守卫结果时使用 KMS 求值器（空作用域）：不可解析标识符/方法调用 → NondomainError → guard-error
  return (when) => evalBool(when, {});
}

function computeStepResult(model, st) {
  return step(model, st.state, st.event, { guardEval: guardEvalForStep(st) });
}

/**
 * 独立重放 step witness：不复用产出时的判定，重新按 witness.state/event 计算 step() 六类结果，
 * 核对 expectedKind / actualKind / transitionId 并确认确实是差异。任何篡改即 fail-loud。
 */
export async function replayWitness(witness, { trace = null, xdefText = null, xmlText = null, model = null } = {}) {
  assertClosed(witness, WITNESS_KEYS, 'witness', { allowMissing: true });
  assertEnum(witness.expectedKind, STEP_KINDS, 'witness.expectedKind');
  assertEnum(witness.actualKind, STEP_KINDS, 'witness.actualKind');
  let targetModel = model;
  if (!targetModel) {
    const srcXdef = xdefText ?? (trace ? await readFile(trace.xdefPath, 'utf8') : null);
    const srcXml = xmlText ?? (trace ? await readFile(trace.modelPath, 'utf8') : null);
    if (!srcXdef || !srcXml) {
      throw new DifferentialError('E_WITNESS_REPLAY', 'witness replay requires model, or xdefText + xmlText');
    }
    targetModel = loadModelFromXml(srcXdef, srcXml).model;
  }
  const matching = trace ? trace.steps.find((s) => s.state === witness.state && s.event === witness.event
    && s.expectedKind === witness.expectedKind
    && (witness.transitionId === undefined ? s.transitionId === undefined : s.transitionId === witness.transitionId)) : null;
  if (trace && !matching) {
    throw new DifferentialError('E_WITNESS_REPLAY', 'witness does not match any trace step');
  }
  const actual = computeStepResult(targetModel, {
    state: witness.state, event: witness.event,
    guardEvalResult: matching?.guardEvalResult,
  });
  if (actual.kind !== witness.actualKind) {
    throw new DifferentialError('E_WITNESS_REPLAY', `witness actualKind "${witness.actualKind}" does not replay (got "${actual.kind}")`);
  }
  if (witness.transitionId !== undefined && actual.transitionId === witness.transitionId) {
    throw new DifferentialError('E_WITNESS_REPLAY', 'witness transitionId replays without mismatch');
  }
  if (witness.expectedKind === witness.actualKind && witness.transitionId === undefined) {
    throw new DifferentialError('E_WITNESS_REPLAY', 'witness replays without mismatch');
  }
  return true;
}

/**
 * stepDiff({ trace, tracePath, xdefText?, xmlText? })
 * xdefText/xmlText 可选注入（测试/离线复用）；缺省按 trace.xdefPath / trace.modelPath 读实文件。
 */
export async function stepDiff({ trace, tracePath = '', xdefText = null, xmlText = null }) {
  validateTrace(trace);
  const input = { mode: 'step-diff', tracePath, trace };
  const runId = runIdFromInput(input);
  const base = { schema: STEP_DIFF_SCHEMA, mode: 'step-diff', runId, corpusOrTrace: tracePath };

  if (trace.steps.length === 0 || trace.snapshots.length === 0) {
    return skippedReport({ ...base, denominator: 0, reason: 'no-snapshot' });
  }
  if (trace.steps.length > MAX_ITEMS || trace.snapshots.length > MAX_ITEMS) {
    return unprovableBoundReport({ ...base, denominator: trace.steps.length });
  }

  const xdefSrc = xdefText !== null ? xdefText : await readFile(trace.xdefPath, 'utf8');
  const xmlSrc = xmlText !== null ? xmlText : await readFile(trace.modelPath, 'utf8');
  let model;
  try {
    model = loadModelFromXml(xdefSrc, xmlSrc).model;
  } catch (e) {
    throw new DifferentialError('E_LOAD', `cannot load trace model ${trace.modelPath}: ${e.message}`);
  }

  const counts = { proved: 0, violated: 0, unprovable: 0, skipped: 0 };
  let firstReason = null;
  let firstWitness = null;
  let aliasCount = 0;
  let firstAlias = 'none';
  let approxUsed = 'exact';

  // 轨迹自带装载快照逐项对账
  for (const snap of trace.snapshots) {
    const view = normalizedView(model, snap.stateValue);
    if (canonicalJson(view) !== canonicalJson(snap.expectedNormalized)) {
      firstReason = firstReason ?? 'load-mismatch';
      counts.violated++;
      if (!firstWitness) {
        firstWitness = {
          state: String(snap.stateValue), event: '(snapshot)',
          expectedKind: 'transition', actualKind: 'load-mismatch',
        };
      }
    }
  }

  for (const st of trace.steps) {
    const actual = computeStepResult(model, st);
    const alias = resolveAlias(st, actual, model);
    if (alias !== 'none') {
      aliasCount++;
      if (firstAlias === 'none') firstAlias = alias;
      approxUsed = 'over';
    }
    if (st.guardEvalResult !== undefined) approxUsed = 'over';
    else if (actual.kind === 'guard-error') approxUsed = 'over';

    let mismatch = null;
    if (actual.kind !== st.expectedKind && alias === 'none') {
      mismatch = (st.expectedKind === 'guard-error' || actual.kind === 'guard-error')
        ? 'guard-error-mismatch' : 'step-kind-mismatch';
    } else if (actual.kind === 'transition' && st.transitionId !== undefined && actual.transitionId !== st.transitionId) {
      mismatch = 'transition-id-mismatch';
    }
    if (mismatch) {
      firstReason = firstReason ?? mismatch;
      counts.violated++;
      if (!firstWitness) {
        firstWitness = {
          state: st.state, event: st.event,
          expectedKind: st.expectedKind, actualKind: actual.kind,
          ...(st.transitionId !== undefined ? { transitionId: st.transitionId } : {}),
        };
      }
    } else {
      counts.proved++;
    }
  }

  const verdict = counts.violated > 0 ? 'violated' : 'proved';
  const witness = verdict === 'violated' ? firstWitness : null;
  // 装载快照差异的 witness 由快照重放独立复核；step witness 由 step 重放复核
  if (witness && witness.event !== '(snapshot)') {
    await replayWitness(witness, { trace, model });
  } else if (witness) {
    const snap = trace.snapshots.find((s) => String(s.stateValue) === witness.state);
    if (!snap || canonicalJson(snap.expectedNormalized) === canonicalJson(normalizedView(model, snap.stateValue))) {
      throw new DifferentialError('E_WITNESS_REPLAY', 'snapshot witness replays without mismatch');
    }
  }
  return makeReport({
    ...base, denominator: trace.steps.length, verdict,
    reason: verdict === 'violated' ? firstReason : null,
    approx: verdict === 'violated' ? approxUsed : (aliasCount > 0 || approxUsed === 'over' ? 'over' : 'exact'),
    alias: firstAlias, witness,
    summary: makeSummary(counts, aliasCount, witness ? 1 : 0),
  });
}

// ---------------- CLI 辅助：受控 --out 保护 ----------------

export function isProtectedOut(outPath) {
  if (typeof outPath !== 'string' || !outPath) return false;
  const parts = path.resolve(outPath).split(path.sep);
  return parts.includes('analyzed');
}
