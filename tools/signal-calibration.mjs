// signal-calibration.mjs — heuristic signal 校准内核（M4-WI12）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.3（heuristic 契约：可解释、可校准、
// 永不阻塞、禁判定词）与 §5（消费规则：类别只能由 owner doc 登记，建议不得自动改类）。
//
// 本模块只做三件事：
//   1. 从 v1 报告抽取 signals（heuristic）与 judgments（judged）作为标签；
//   2. 用可解释的标识符 token 把 signal 的 suggests[] 与 label 的 targets 配对（两侧同一
//      normalizeTarget），未裁决的 label 不计正/负；
//   3. 按 distinct id 计数，算 per-kind precision 与整体 recall；标签不足时拒绝给分
//      （state: unprovable + reason），绝不读 signal 的 score/confidence 自评。
//
// 校准只产出建议：keep | downgrade | remove | insufficient-evidence。建议写为 judgment
// 报告，不改变任何 signal 或工具类别；类别修订是 owner doc 的显式修订（§3/§5）。

import { buildKnowledgeReport, compareUtf8, makeJudgment } from './knowledge-report.mjs';

// ---------------- 标识符 token 与目标归一化 ----------------

/**
 * 标识符样 token 的两条形态（并集）：
 *   1. 带分隔符的复合 token：`fact-d680…`、`review:C1`、`MC-01/x`；
 *   2. 字母前缀 + 数字：`C1`、`MC01`、`P1`。
 * 普通英文词（`the`、`failure`、`real`）不匹配任一形态。
 */
const ID_TOKEN_SOURCE = String.raw`\b[A-Za-z][A-Za-z0-9]*(?:[_.:-][A-Za-z0-9]+)+\b|\b[A-Za-z]+[0-9][A-Za-z0-9]*\b`;

/** 非全局形态（单 token 判定用）。全局提取用 idTokens()，避免 lastIndex 状态。 */
export const ID_TOKEN = new RegExp(ID_TOKEN_SOURCE);

/** 提取文本中的全部标识符样 token（按出现顺序，不去重）。 */
export function idTokens(text) {
  if (typeof text !== 'string') return [];
  return [...text.matchAll(new RegExp(ID_TOKEN_SOURCE, 'g'))].map((m) => m[0]);
}

/**
 * 目标归一化（两侧对称使用）：剥掉已登记的引用前缀 `review:`。
 * 无 `:`、未知前缀或空前缀后缀时原样返回；不猜其它前缀的语义。
 */
export function normalizeTarget(token) {
  if (typeof token !== 'string') throw new Error('normalizeTarget: token 必须是字符串');
  const t = token.trim();
  const i = t.indexOf(':');
  if (i > 0 && t.slice(0, i) === 'review' && t.slice(i + 1)) return t.slice(i + 1);
  return t;
}

// ---------------- 抽取 ----------------

function assertReportChannel(report, channel, where) {
  if (!report || typeof report !== 'object' || Array.isArray(report)) {
    throw new Error(`${where}: report 必须是对象`);
  }
  if (!Array.isArray(report[channel])) {
    throw new Error(`${where}: report.${channel} 必须是数组`);
  }
}

/**
 * 抽取 signals 为可校准条目：`[{id, kind, subject, score, confidence, suggests[], provenance}]`。
 * `epistemic` 必须是 `heuristic`（通道即类别，§4）；否则抛错，不猜类别。
 */
export function extractSignals(report) {
  assertReportChannel(report, 'signals', 'extractSignals');
  return report.signals.map((s, i) => {
    if (!s || typeof s !== 'object') throw new Error(`extractSignals: signals[${i}] 不是对象`);
    if (s.epistemic !== 'heuristic') {
      throw new Error(
        `extractSignals: signals[${i}] ("${s.id}") epistemic "${s.epistemic}" 不是 heuristic（不猜类别）`,
      );
    }
    if (typeof s.id !== 'string' || !s.id) throw new Error(`extractSignals: signals[${i}] 缺 id`);
    if (typeof s.kind !== 'string' || !s.kind) throw new Error(`extractSignals: ${s.id} 缺 kind`);
    if (!Array.isArray(s.suggests) || !s.suggests.every((v) => typeof v === 'string')) {
      throw new Error(`extractSignals: ${s.id} 的 suggests 必须是字符串数组`);
    }
    return {
      id: s.id,
      kind: s.kind,
      subject: s.subject,
      score: s.score,
      confidence: s.confidence,
      suggests: [...s.suggests],
      provenance: s.provenance,
    };
  });
}

/** verdict → 标签极性：只有已裁决的正/负值计分；pending-review 等未裁决值为 none。 */
export const POSITIVE_VERDICTS = ['accept', 'accepted', 'confirm'];
export const NEGATIVE_VERDICTS = ['reject', 'rejected', 'dismiss', 'retract'];

export function labelPolarity(verdict) {
  if (POSITIVE_VERDICTS.includes(verdict)) return 'positive';
  if (NEGATIVE_VERDICTS.includes(verdict)) return 'negative';
  return 'none';
}

/**
 * 抽取 judgments 为标签：`[{id, verdict, actor, question, inputs[], targets[], polarity}]`。
 * targets = 归一化 inputs ∪ 归一化 [judgment.id] ∪ 归一化 question 的标识符 token。
 * judgment 自身 id 必须进 targets：signal 直接 suggest 一个 judgment 是最强链接。
 */
export function extractLabels(report) {
  assertReportChannel(report, 'judgments', 'extractLabels');
  return report.judgments.map((j, i) => {
    if (!j || typeof j !== 'object') throw new Error(`extractLabels: judgments[${i}] 不是对象`);
    if (typeof j.id !== 'string' || !j.id) throw new Error(`extractLabels: judgments[${i}] 缺 id`);
    if (typeof j.verdict !== 'string' || !j.verdict) throw new Error(`extractLabels: ${j.id} 缺 verdict`);
    if (!Array.isArray(j.inputs) || !j.inputs.every((v) => typeof v === 'string')) {
      throw new Error(`extractLabels: ${j.id} 的 inputs 必须是字符串数组`);
    }
    const targets = new Set();
    for (const input of j.inputs) targets.add(normalizeTarget(input));
    targets.add(normalizeTarget(j.id));
    for (const token of idTokens(j.question)) targets.add(normalizeTarget(token));
    return {
      id: j.id,
      verdict: j.verdict,
      actor: j.actor,
      question: j.question,
      inputs: [...j.inputs],
      targets: [...targets].sort(compareUtf8),
      polarity: labelPolarity(j.verdict),
    };
  });
}

// ---------------- 配对 ----------------

function uniqSorted(values) {
  return [...new Set(values)].sort(compareUtf8);
}

/**
 * 配对 signals 与 labels：任一 `normalizeTarget(suggests)` ∈ label.targets 即命中；
 * 一个 signal 可命中多个 label。返回每个 signal 的
 * `{...signal, matchedLabels[], polarity, matchedPositiveLabels[], matchedNegativeLabels[]}`。
 * 正负并存时 polarity 取 positive（已裁决为真），并把两侧 label id 显式留在条目上供
 * calibrate 汇总 conflicts；`polarity: none` 的 label 只进 matchedLabels，不计分。
 */
export function matchSignals(signals, labels) {
  if (!Array.isArray(signals)) throw new Error('matchSignals: signals 必须是数组');
  if (!Array.isArray(labels)) throw new Error('matchSignals: labels 必须是数组');
  return signals.map((signal) => {
    const suggested = new Set((signal.suggests ?? []).map(normalizeTarget));
    const matched = labels.filter((label) => label.targets.some((t) => suggested.has(t)));
    const matchedPositiveLabels = uniqSorted(
      matched.filter((l) => l.polarity === 'positive').map((l) => l.id),
    );
    const matchedNegativeLabels = uniqSorted(
      matched.filter((l) => l.polarity === 'negative').map((l) => l.id),
    );
    let polarity = 'unlabeled';
    if (matchedPositiveLabels.length) polarity = 'positive';
    else if (matchedNegativeLabels.length) polarity = 'negative';
    return {
      ...signal,
      matchedLabels: uniqSorted(matched.map((l) => l.id)),
      polarity,
      matchedPositiveLabels,
      matchedNegativeLabels,
    };
  });
}

// ---------------- 校准数学（distinct id 计数域） ----------------

/**
 * 初始策略常量（不是校准得出的真值）：标签少于 minLabels 时拒绝给分；
 * precision 低于 removeBelow 建议移除、低于 downgradeBelow 建议降级，否则保留。
 * 阈值是策略，修订走 owner doc，不由数据反向“证明”。
 */
export const POLICY = { minLabels: 5, removeBelow: 0.5, downgradeBelow: 0.8 };

function assertMinLabels(minLabels) {
  if (!Number.isInteger(minLabels) || minLabels < 1) {
    throw new Error(`minLabels 必须是正整数（得到 ${minLabels}）`);
  }
}

function assertUnitInterval(value, where) {
  if (value === null) return;
  if (typeof value !== 'number' || !Number.isFinite(value) || value < 0 || value > 1) {
    throw new Error(`${where}: 必须在 [0,1]（得到 ${value}）`);
  }
}

function dedupeById(entries) {
  const byId = new Map();
  for (const entry of entries) if (!byId.has(entry.id)) byId.set(entry.id, entry);
  return [...byId.values()];
}

function formatMetric(value) {
  return value === null ? 'null' : String(value);
}

/**
 * 校准一组 v1 报告。一切计数按 distinct id（signal id、label id），不按配对出现次数：
 *
 * - 每 kind：positiveLabels / negativeLabels 是该 kind 的 signal 命中的 distinct label；
 *   labeledLabels 是两者并集；precision = positiveLabels / labeledLabels（分母 0 → null）。
 * - 整体 recall = matchedPositiveLabels / positiveLabelsTotal（被任意 signal 命中的 distinct
 *   positive label / 全部 distinct positive label）；分母 0 → null。
 * - minLabels 同时门控每 kind 的 precision 与整体 recall：标签数不足时 state 为
 *   `unprovable` 并给出 reason `insufficient-labels:<n>/<minLabels>`，绝不读 signal 的
 *   score/confidence 自评。
 */
export function calibrate(reports, { minLabels = POLICY.minLabels } = {}) {
  assertMinLabels(minLabels);
  if (!Array.isArray(reports)) throw new Error('calibrate: reports 必须是数组');
  const allSignals = [];
  const allLabels = [];
  for (const report of reports) {
    allSignals.push(...extractSignals(report));
    allLabels.push(...extractLabels(report));
  }
  const signalEntries = dedupeById(allSignals);
  const labels = dedupeById(allLabels);
  const matched = matchSignals(signalEntries, labels);

  const conflicts = matched
    .filter((m) => m.matchedPositiveLabels.length && m.matchedNegativeLabels.length)
    .map((m) => ({
      signalId: m.id,
      kind: m.kind,
      positiveLabels: m.matchedPositiveLabels,
      negativeLabels: m.matchedNegativeLabels,
    }))
    .sort((a, b) => compareUtf8(a.signalId, b.signalId));

  const kinds = [...new Set(matched.map((m) => m.kind))].sort(compareUtf8).map((kind) => {
    const own = matched.filter((m) => m.kind === kind);
    const positiveLabels = uniqSorted(own.flatMap((m) => m.matchedPositiveLabels));
    const negativeLabels = uniqSorted(own.flatMap((m) => m.matchedNegativeLabels));
    const labeledLabels = uniqSorted([...positiveLabels, ...negativeLabels]);
    const rawPrecision = labeledLabels.length ? positiveLabels.length / labeledLabels.length : null;
    assertUnitInterval(rawPrecision, `calibrate(${kind}).precision`);
    const state = labeledLabels.length >= minLabels ? 'present' : 'unprovable';
    // 标签不足时拒绝给分：state 不是 present 就不发布 precision（原始比值仍可由
    // positiveLabels/labeledLabels 手算复核）。
    const precision = state === 'present' ? rawPrecision : null;
    return {
      kind,
      signals: own.length,
      signalsLabeled: own.filter((m) => m.polarity !== 'unlabeled').length,
      positiveLabels: positiveLabels.length,
      negativeLabels: negativeLabels.length,
      labeledLabels: labeledLabels.length,
      precision,
      state,
      reason: state === 'present' ? null : `insufficient-labels:${labeledLabels.length}/${minLabels}`,
      signalIds: uniqSorted(own.map((m) => m.id)),
    };
  });

  const positiveLabelsTotal = uniqSorted(
    labels.filter((l) => l.polarity === 'positive').map((l) => l.id),
  ).length;
  const matchedPositiveLabels = uniqSorted(matched.flatMap((m) => m.matchedPositiveLabels)).length;
  let recall = null;
  let recallState = 'unprovable';
  let recallReason = `insufficient-labels:${positiveLabelsTotal}/${minLabels}`;
  if (positiveLabelsTotal >= minLabels) {
    recall = matchedPositiveLabels / positiveLabelsTotal;
    assertUnitInterval(recall, 'calibrate.recall');
    recallState = 'present';
    recallReason = null;
  }

  return {
    reports: reports.length,
    signals: signalEntries.length,
    labels: labels.length,
    minLabels,
    recall,
    recallState,
    recallReason,
    positiveLabelsTotal,
    matchedPositiveLabels,
    kinds,
    conflicts,
  };
}

/**
 * 把校准结果转成每 kind 的建议：`{kind, action, rationale, signalIds}`。
 * action ∈ keep | downgrade | remove | insufficient-evidence；只描述建议，不改任何类别。
 */
export function recommend(calibration) {
  if (!calibration || !Array.isArray(calibration.kinds)) {
    throw new Error('recommend: 需要 calibrate() 的结果（含 kinds 数组）');
  }
  const minLabels = calibration.minLabels ?? POLICY.minLabels;
  return calibration.kinds.map((k) => {
    let action;
    if (k.state !== 'present') action = 'insufficient-evidence';
    else if (k.precision < POLICY.removeBelow) action = 'remove';
    else if (k.precision < POLICY.downgradeBelow) action = 'downgrade';
    else action = 'keep';
    const rationale = [
      `kind "${k.kind}"`,
      `state=${k.state}${k.reason ? ` (${k.reason})` : ''}`,
      `precision=${formatMetric(k.precision)}`,
      `recall=${formatMetric(calibration.recall)}${calibration.recallReason ? ` (${calibration.recallReason})` : ''}`,
      `thresholds: remove<${POLICY.removeBelow}, downgrade<${POLICY.downgradeBelow}, minLabels=${minLabels}`,
    ].join('; ');
    return { kind: k.kind, action, rationale, signalIds: [...(k.signalIds ?? [])] };
  });
}

/**
 * 把建议写成合法的 knowledge-report-v1：每 kind 一条 judgment（judged 通道），
 * 其余通道为空。verdict 是建议动作，不是 check 四态，也不进入正负标签。
 * observedAt 必填且来自输入记录（不来自时钟，§4.2）。
 */
export function recommendationReport(calibration, { observedAt, domain = 'signal-calibration' } = {}) {
  if (!observedAt) {
    throw new Error('recommendationReport: observedAt 必填（来自输入记录，不来自时钟）');
  }
  const judgments = recommend(calibration).map((r) => makeJudgment({
    question: `Should signal kind "${r.kind}" be kept?`,
    verdict: r.action,
    actor: 'ai:signal-calibrator',
    rationale: r.rationale,
    inputs: r.signalIds,
    observedAt,
  }));
  return buildKnowledgeReport({ domain, judgments });
}
