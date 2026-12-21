// knowledge-report.mjs — knowledge-report-v1 信封内核（封闭键、内容身份、规范序列化）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §4（§4.1 顶层与通道、§4.2 条目契约、
// §4.3 身份/排序/序列化、§4.4 校验与兼容立场）。本模块与具体工具无关、零依赖（仅内置模块），
// 供任意检查器 import；不归一化 legacy check-report-v1（§4.4 兼容立场）。
//
// 通道即类别（§4）：checks→proved、facts→measured、signals→heuristic、judgments→judged。
// 内容身份（§4.3）：fact/signal/judgment 的 id = <prefix>-<hex16>，
// hex16 = sha256(UTF-8(canonicalJson(identityFields)))[0:16]；check 保留工具语义 id，
// 唯一性是 (subject, id)。
// 序列化（§4.3）：UTF-8、LF 结尾、2 空格缩进、条目键按 §4.2 声明顺序、无尾随空白；
// 同一输入重跑字节一致。

import { createHash } from 'node:crypto';

/** 报告 schema 常量（§4.1）。 */
export const SCHEMA = 'knowledge-report-v1';

/** 封闭四类（§2）：不存在第五类；unprovable 是 measured 条目的 state 限定。 */
export const CLASSES = ['proved', 'measured', 'heuristic', 'judged'];

/** 通道→类别绑定（§4：通道即类别）。 */
export const CHANNELS = {
  checks: 'proved',
  facts: 'measured',
  signals: 'heuristic',
  judgments: 'judged',
};

/** check verdict 封闭四态（§4.2）。 */
export const VERDICTS = ['PASS', 'FAIL', 'NOT-APPLICABLE', 'VACUOUS-BY-CONSTRUCTION'];
/** approx 封闭三值，无默认值（§4.2）。 */
export const APPROX_VALUES = ['exact', 'over', 'under'];
/** polarity 封闭二值（§4.2）。 */
export const POLARITY_VALUES = ['safety', 'reach'];
/** fact state 封闭三值，缺省 present（§4.2）。 */
export const STATES = ['present', 'absent', 'unprovable'];

/** 顶层声明键序（§4.1）。 */
export const TOP_LEVEL_KEYS = ['schema', 'domain', 'checks', 'facts', 'signals', 'judgments', 'summary'];
/** summary.checks 封闭键集（§4.1）。 */
export const SUMMARY_CHECK_KEYS = ['applicable', 'pass', 'fail', 'notApplicable', 'vacuous'];
/** 每通道条目声明键序（§4.2）。 */
export const ENTRY_KEYS = {
  checks: ['id', 'subject', 'verdict', 'message', 'epistemic', 'reason', 'approx', 'polarity', 'witness', 'scope', 'assumptions'],
  facts: ['id', 'kind', 'subject', 'epistemic', 'value', 'provenance', 'derivedFrom', 'state', 'unit', 'scope', 'reason'],
  signals: ['id', 'kind', 'subject', 'epistemic', 'score', 'confidence', 'reason', 'provenance', 'suggests'],
  judgments: ['id', 'question', 'verdict', 'epistemic', 'actor', 'rationale', 'inputs', 'observedAt'],
};

const REQUIRED_KEYS = {
  checks: ['id', 'subject', 'verdict', 'message', 'epistemic'],
  facts: ['id', 'kind', 'subject', 'epistemic', 'value', 'provenance', 'derivedFrom'],
  signals: ['id', 'kind', 'subject', 'epistemic', 'score', 'confidence', 'reason', 'provenance', 'suggests'],
  judgments: ['id', 'question', 'verdict', 'epistemic', 'actor', 'rationale', 'inputs', 'observedAt'],
};

/** 集合型数组字段（§4.3）：身份计算前去重升序；其余数组保持声明顺序。 */
const SET_FIELDS = new Set(['derivedFrom', 'inputs', 'suggests']);

/** 每通道的身份字段集（§4.3）。 */
export const IDENTITY_FIELDS = {
  fact: ['kind', 'subject', 'value', 'unit', 'scope', 'state', 'derivedFrom'],
  signal: ['kind', 'subject', 'score', 'confidence', 'suggests'],
  judgment: ['question', 'verdict', 'actor', 'inputs'],
};

const PREFIXES = ['fact', 'signal', 'judgment'];

const encoder = new TextEncoder();

/**
 * UTF-8 字节序字符串比较（§4.3：字符串比较一律为 UTF-8 字节序）。
 * JS 默认 sort 是 UTF-16 码元序，对非 BMP 字符会给出相反顺序，不能替代。
 */
export function compareUtf8(a, b) {
  const ab = encoder.encode(String(a));
  const bb = encoder.encode(String(b));
  const n = Math.min(ab.length, bb.length);
  for (let i = 0; i < n; i++) if (ab[i] !== bb[i]) return ab[i] - bb[i];
  return ab.length - bb.length;
}

function utf8SortedKeys(obj) {
  return Object.keys(obj).sort(compareUtf8);
}

/**
 * 通用规范 JSON（§4.3）：对象键按 UTF-8 字节序；无空白分隔符；字符串按 JSON 转义；
 * 数字用最短往返表示（禁 NaN/Infinity）；数组保持声明顺序（集合规范化只在 contentId）。
 * undefined/函数/symbol/bigint 与循环引用不是 JSON 值，抛错。
 */
export function canonicalJson(value) {
  return canonicalJsonValue(value, new Set());
}

function canonicalJsonValue(value, stack) {
  if (value === null) return 'null';
  const t = typeof value;
  if (t === 'string') return JSON.stringify(value);
  if (t === 'boolean') return value ? 'true' : 'false';
  if (t === 'number') {
    if (!Number.isFinite(value)) throw new Error(`canonicalJson: 非有限数字不可序列化（${value}）`);
    return JSON.stringify(value);
  }
  if (t === 'undefined' || t === 'function' || t === 'symbol' || t === 'bigint') {
    throw new Error(`canonicalJson: ${t} 不是 JSON 值`);
  }
  if (stack.has(value)) throw new Error('canonicalJson: 循环引用');
  stack.add(value);
  let out;
  if (Array.isArray(value)) {
    out = `[${value.map((v) => canonicalJsonValue(v, stack)).join(',')}]`;
  } else {
    out = `{${utf8SortedKeys(value)
      .map((k) => `${JSON.stringify(k)}:${canonicalJsonValue(value[k], stack)}`)
      .join(',')}}`;
  }
  stack.delete(value);
  return out;
}

function assertStringArray(value, where) {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`${where}: 必须是字符串数组`);
  }
}

/** 集合型字段去重升序（UTF-8 字节序）；不修改入参。 */
function normalizeSetField(value, where) {
  assertStringArray(value, where);
  return [...new Set(value)].sort(compareUtf8);
}

/**
 * 按通道身份字段集构造身份对象（§4.3）：只含条目实际出现的字段；unit/scope 等缺省不补 null；
 * state 缺省值 present 参与身份（与显式 present 等价）；集合型字段去重升序。
 */
export function identityFieldsFor(prefix, entry = {}) {
  if (!PREFIXES.includes(prefix)) {
    throw new Error(`identityFieldsFor: prefix "${prefix}" 越界（${PREFIXES.join(' | ')}）`);
  }
  const out = {};
  for (const field of IDENTITY_FIELDS[prefix]) {
    let v = entry[field];
    if (field === 'state') v = v ?? 'present';
    if (v === undefined) continue;
    if (SET_FIELDS.has(field)) v = normalizeSetField(v, `identityFieldsFor(${prefix}).${field}`);
    out[field] = v;
  }
  return out;
}

/** 内容身份（§4.3）：<prefix>-sha256(canonicalJson(identityFields))[0:16]。 */
export function contentId(prefix, identityFields) {
  const identity = identityFieldsFor(prefix, identityFields);
  const hex16 = createHash('sha256')
    .update(canonicalJson(identity), 'utf8')
    .digest('hex')
    .slice(0, 16);
  return `${prefix}-${hex16}`;
}

// ---------------- 构造器（封闭键拒绝越界写入） ----------------

function assertPlainObject(value, where) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    throw new Error(`${where}: 必须是对象`);
  }
}

function assertNonEmptyString(value, where) {
  if (typeof value !== 'string' || !value) throw new Error(`${where}: 必须是非空字符串`);
}

function assertClosedKeys(obj, allowed, where) {
  for (const k of Object.keys(obj)) {
    if (!allowed.includes(k)) throw new Error(`${where}: 封闭键越界 "${k}"`);
  }
}

function assertOptionalString(value, where) {
  if (value !== undefined) assertNonEmptyString(value, where);
}

function entryFields(channel, fields) {
  const out = {};
  for (const k of ENTRY_KEYS[channel]) if (fields[k] !== undefined) out[k] = fields[k];
  return out;
}

function resolveEpistemic(channel, provided, where) {
  const expected = CHANNELS[channel];
  if (provided !== undefined && provided !== expected) {
    throw new Error(`${where}: epistemic "${provided}" 与通道类别 "${expected}" 不符`);
  }
  return expected;
}

/**
 * 构造封闭键 check（§4.2）。id 是工具登记的语义 id（不派生）；subject 是其命名空间。
 * approx 无默认值；approx=exact 必须给出 assumptions；witness 仅 FAIL ∧ polarity=reach。
 */
export function makeCheck(fields = {}) {
  const where = 'makeCheck';
  assertPlainObject(fields, where);
  assertClosedKeys(fields, ENTRY_KEYS.checks, where);
  assertNonEmptyString(fields.id, `${where}.id`);
  assertNonEmptyString(fields.subject, `${where}.subject`);
  if (!VERDICTS.includes(fields.verdict)) {
    throw new Error(`${where}(${fields.id}): verdict "${fields.verdict}" 越界（封闭四态: ${VERDICTS.join(' | ')}）`);
  }
  assertNonEmptyString(fields.message, `${where}(${fields.id}).message`);
  const epistemic = resolveEpistemic('checks', fields.epistemic, where);
  const vacuousLike = fields.verdict === 'NOT-APPLICABLE' || fields.verdict === 'VACUOUS-BY-CONSTRUCTION';
  if (vacuousLike && (typeof fields.reason !== 'string' || !fields.reason)) {
    throw new Error(`${where}(${fields.id}): ${fields.verdict} 必须携带 reason`);
  }
  assertOptionalString(fields.reason, `${where}(${fields.id}).reason`);
  if (fields.approx !== undefined && !APPROX_VALUES.includes(fields.approx)) {
    throw new Error(`${where}(${fields.id}): approx "${fields.approx}" 越界（封闭三值: ${APPROX_VALUES.join(' | ')}）`);
  }
  if (fields.polarity !== undefined && !POLARITY_VALUES.includes(fields.polarity)) {
    throw new Error(`${where}(${fields.id}): polarity "${fields.polarity}" 越界（封闭二值: ${POLARITY_VALUES.join(' | ')}）`);
  }
  if (fields.assumptions !== undefined) {
    assertStringArray(fields.assumptions, `${where}(${fields.id}).assumptions`);
  }
  if (fields.approx === 'exact' && fields.assumptions === undefined) {
    throw new Error(`${where}(${fields.id}): approx=exact 缺 assumptions（显式 [] 表示已枚举且为空）`);
  }
  if (fields.witness !== undefined && !(fields.verdict === 'FAIL' && fields.polarity === 'reach')) {
    throw new Error(`${where}(${fields.id}): witness 仅允许 FAIL 且 polarity=reach（candidate-counterexample）`);
  }
  assertOptionalString(fields.scope, `${where}(${fields.id}).scope`);
  return entryFields('checks', { ...fields, epistemic });
}

/**
 * 构造封闭键 fact（§4.2）。id 由内容身份派生（显式给出时必须与派生值一致）。
 * 集合型 derivedFrom 去重升序；value:null ⇔ state:absent；state:unprovable ⇒ reason。
 */
export function makeFact(fields = {}) {
  const where = 'makeFact';
  assertPlainObject(fields, where);
  assertClosedKeys(fields, ENTRY_KEYS.facts, where);
  assertNonEmptyString(fields.kind, `${where}.kind`);
  assertNonEmptyString(fields.subject, `${where}.subject`);
  assertNonEmptyString(fields.provenance, `${where}.provenance`);
  if (!Object.prototype.hasOwnProperty.call(fields, 'value') || fields.value === undefined) {
    throw new Error(`${where}: 缺必填键 "value"（undefined 不是 JSON 值）`);
  }
  const epistemic = resolveEpistemic('facts', fields.epistemic, where);
  const state = fields.state;
  if (state !== undefined && !STATES.includes(state)) {
    throw new Error(`${where}: state "${state}" 越界（封闭三值: ${STATES.join(' | ')}）`);
  }
  if (fields.value === null && state !== 'absent') {
    throw new Error(`${where}: value:null 仅允许 state:absent`);
  }
  if (state === 'absent' && fields.value !== null) {
    throw new Error(`${where}: state:absent 时 value 必须为 null`);
  }
  if (state === 'unprovable' && (typeof fields.reason !== 'string' || !fields.reason)) {
    throw new Error(`${where}: state:unprovable 必须携带 reason`);
  }
  assertOptionalString(fields.reason, `${where}.reason`);
  assertOptionalString(fields.unit, `${where}.unit`);
  assertOptionalString(fields.scope, `${where}.scope`);
  const derivedFrom = normalizeSetField(fields.derivedFrom, `${where}.derivedFrom`);
  const base = { ...fields, epistemic, derivedFrom };
  const derivedId = contentId('fact', base);
  if (fields.id !== undefined && fields.id !== derivedId) {
    throw new Error(`${where}: 显式 id "${fields.id}" 与内容身份 "${derivedId}" 不符`);
  }
  return entryFields('facts', { ...base, id: derivedId });
}

/**
 * 构造封闭键 signal（§4.2）。id 由内容身份派生；suggests 去重升序；
 * reason 不得使用判定词 PASS/FAIL；confidence ∈ [0,1]。
 */
export function makeSignal(fields = {}) {
  const where = 'makeSignal';
  assertPlainObject(fields, where);
  assertClosedKeys(fields, ENTRY_KEYS.signals, where);
  assertNonEmptyString(fields.kind, `${where}.kind`);
  assertNonEmptyString(fields.subject, `${where}.subject`);
  assertNonEmptyString(fields.provenance, `${where}.provenance`);
  assertNonEmptyString(fields.reason, `${where}.reason`);
  if (/\b(PASS|FAIL)\b/.test(fields.reason)) {
    throw new Error(`${where}: reason 不得使用判定词 PASS/FAIL（heuristic 不是判定）`);
  }
  if (typeof fields.score !== 'number' || !Number.isFinite(fields.score)) {
    throw new Error(`${where}: score 必须是有限数字`);
  }
  if (typeof fields.confidence !== 'number' || !Number.isFinite(fields.confidence)
      || fields.confidence < 0 || fields.confidence > 1) {
    throw new Error(`${where}: confidence 必须是 [0,1] 内的有限数字`);
  }
  const epistemic = resolveEpistemic('signals', fields.epistemic, where);
  const suggests = normalizeSetField(fields.suggests, `${where}.suggests`);
  const base = { ...fields, epistemic, suggests };
  const derivedId = contentId('signal', base);
  if (fields.id !== undefined && fields.id !== derivedId) {
    throw new Error(`${where}: 显式 id "${fields.id}" 与内容身份 "${derivedId}" 不符`);
  }
  return entryFields('signals', { ...base, id: derivedId });
}

const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

/**
 * 构造封闭键 judgment（§4.2）。id 由内容身份派生；inputs 去重升序；
 * observedAt 必须是 ISO 8601 字符串（来自输入记录，不来自时钟）。
 */
export function makeJudgment(fields = {}) {
  const where = 'makeJudgment';
  assertPlainObject(fields, where);
  assertClosedKeys(fields, ENTRY_KEYS.judgments, where);
  for (const k of ['question', 'verdict', 'actor', 'rationale']) {
    assertNonEmptyString(fields[k], `${where}.${k}`);
  }
  if (typeof fields.observedAt !== 'string' || !ISO_8601.test(fields.observedAt)) {
    throw new Error(`${where}: observedAt 必须是 ISO 8601 时间字符串`);
  }
  const epistemic = resolveEpistemic('judgments', fields.epistemic, where);
  const inputs = normalizeSetField(fields.inputs, `${where}.inputs`);
  const base = { ...fields, epistemic, inputs };
  const derivedId = contentId('judgment', base);
  if (fields.id !== undefined && fields.id !== derivedId) {
    throw new Error(`${where}: 显式 id "${fields.id}" 与内容身份 "${derivedId}" 不符`);
  }
  return entryFields('judgments', { ...base, id: derivedId });
}

// ---------------- 装配、校验、序列化 ----------------

function summarizeChecks(checks) {
  const s = { applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 };
  for (const c of checks) {
    if (c.verdict === 'PASS') s.pass++;
    else if (c.verdict === 'FAIL') s.fail++;
    else if (c.verdict === 'NOT-APPLICABLE') s.notApplicable++;
    else if (c.verdict === 'VACUOUS-BY-CONSTRUCTION') s.vacuous++;
    // 越界 verdict 由 validateKnowledgeReport 报错，这里不吞
  }
  s.applicable = s.pass + s.fail;
  return s;
}

function compareBy(keys) {
  return (a, b) => {
    for (const k of keys) {
      const c = compareUtf8(a[k] ?? '', b[k] ?? '');
      if (c) return c;
    }
    return 0;
  };
}

/**
 * 装配 knowledge-report-v1：四通道必存在（可空），按 §4.3 稳定排序，
 * 派生 summary（checks 固定键集 + 其余通道长度），并做结构校验。
 * options 透传给 validateKnowledgeReport（如 { scopeRequired }）。
 */
export function buildKnowledgeReport(input = {}, options = {}) {
  assertPlainObject(input, 'buildKnowledgeReport');
  const { domain, checks = [], facts = [], signals = [], judgments = [] } = input;
  for (const [ch, list] of Object.entries({ checks, facts, signals, judgments })) {
    if (!Array.isArray(list)) throw new Error(`buildKnowledgeReport: ${ch} 必须是数组`);
  }
  const report = {
    schema: SCHEMA,
    domain,
    checks: [...checks],
    facts: [...facts],
    signals: [...signals],
    judgments: [...judgments],
  };
  report.checks.sort(compareBy(['subject', 'id']));
  report.facts.sort(compareBy(['subject', 'kind', 'id']));
  report.signals.sort(compareBy(['subject', 'kind', 'id']));
  report.judgments.sort(compareBy(['question', 'verdict', 'id']));
  report.summary = {
    checks: summarizeChecks(report.checks),
    facts: report.facts.length,
    signals: report.signals.length,
    judgments: report.judgments.length,
  };
  validateKnowledgeReport(report, options);
  return report;
}

function validateIso8601(value, where) {
  if (typeof value !== 'string' || !ISO_8601.test(value)) {
    throw new Error(`${where}: observedAt 必须是 ISO 8601 时间字符串`);
  }
}

function validateEntry(channel, entry, index, scopeRequired) {
  const where = `${channel}[${index}]`;
  assertPlainObject(entry, where);
  assertClosedKeys(entry, ENTRY_KEYS[channel], where);
  for (const k of REQUIRED_KEYS[channel]) {
    if (entry[k] === undefined) throw new Error(`${where}: 缺必填键 "${k}"`);
  }
  const cls = CHANNELS[channel];
  if (!CLASSES.includes(entry.epistemic) || entry.epistemic !== cls) {
    throw new Error(`${where}: epistemic "${entry.epistemic}" 与通道类别 "${cls}" 不符`);
  }
  assertNonEmptyString(entry.id, `${where}.id`);
  if (entry.scope !== undefined) assertNonEmptyString(entry.scope, `${where}.scope`);
  if (scopeRequired(entry, channel) && entry.scope === undefined) {
    throw new Error(`${where}: 类别随 scope 变化（已登记）但缺 scope`);
  }

  if (channel === 'checks') {
    assertNonEmptyString(entry.subject, `${where}.subject`);
    assertNonEmptyString(entry.message, `${where}.message`);
    if (!VERDICTS.includes(entry.verdict)) {
      throw new Error(`${where}: verdict "${entry.verdict}" 越界（封闭四态）`);
    }
    const vacuousLike = entry.verdict === 'NOT-APPLICABLE' || entry.verdict === 'VACUOUS-BY-CONSTRUCTION';
    if (vacuousLike && (typeof entry.reason !== 'string' || !entry.reason)) {
      throw new Error(`${where}: ${entry.verdict} 缺 reason`);
    }
    if (entry.reason !== undefined) assertNonEmptyString(entry.reason, `${where}.reason`);
    if (entry.approx !== undefined && !APPROX_VALUES.includes(entry.approx)) {
      throw new Error(`${where}: approx "${entry.approx}" 越界（封闭三值）`);
    }
    if (entry.polarity !== undefined && !POLARITY_VALUES.includes(entry.polarity)) {
      throw new Error(`${where}: polarity "${entry.polarity}" 越界（封闭二值）`);
    }
    if (entry.assumptions !== undefined) assertStringArray(entry.assumptions, `${where}.assumptions`);
    if (entry.approx === 'exact' && entry.assumptions === undefined) {
      throw new Error(`${where}: approx=exact 缺 assumptions（显式 [] 表示已枚举且为空）`);
    }
    if (entry.witness !== undefined && !(entry.verdict === 'FAIL' && entry.polarity === 'reach')) {
      throw new Error(`${where}: witness 仅允许 FAIL 且 polarity=reach`);
    }
  } else if (channel === 'facts') {
    assertNonEmptyString(entry.kind, `${where}.kind`);
    assertNonEmptyString(entry.subject, `${where}.subject`);
    assertNonEmptyString(entry.provenance, `${where}.provenance`);
    assertStringArray(entry.derivedFrom, `${where}.derivedFrom`);
    const state = entry.state ?? 'present';
    if (!STATES.includes(state)) throw new Error(`${where}: state "${state}" 越界（封闭三值）`);
    if (entry.value === null && state !== 'absent') {
      throw new Error(`${where}: value:null 但 state 不是 absent`);
    }
    if (state === 'absent' && entry.value !== null) {
      throw new Error(`${where}: state:absent 但 value 非 null`);
    }
    if (state === 'unprovable' && (typeof entry.reason !== 'string' || !entry.reason)) {
      throw new Error(`${where}: state:unprovable 缺 reason`);
    }
    if (entry.reason !== undefined) assertNonEmptyString(entry.reason, `${where}.reason`);
    if (entry.unit !== undefined) assertNonEmptyString(entry.unit, `${where}.unit`);
    if (entry.id !== contentId('fact', entry)) {
      throw new Error(`${where}: id "${entry.id}" 与身份字段重算不符（期望 "${contentId('fact', entry)}"）`);
    }
  } else if (channel === 'signals') {
    assertNonEmptyString(entry.kind, `${where}.kind`);
    assertNonEmptyString(entry.subject, `${where}.subject`);
    assertNonEmptyString(entry.provenance, `${where}.provenance`);
    assertNonEmptyString(entry.reason, `${where}.reason`);
    if (/\b(PASS|FAIL)\b/.test(entry.reason)) {
      throw new Error(`${where}: reason 使用判定词 PASS/FAIL（heuristic 不是判定）`);
    }
    if (typeof entry.score !== 'number' || !Number.isFinite(entry.score)) {
      throw new Error(`${where}: score 必须是有限数字`);
    }
    if (typeof entry.confidence !== 'number' || !Number.isFinite(entry.confidence)
        || entry.confidence < 0 || entry.confidence > 1) {
      throw new Error(`${where}: confidence 必须是 [0,1] 内的有限数字`);
    }
    assertStringArray(entry.suggests, `${where}.suggests`);
    if (entry.id !== contentId('signal', entry)) {
      throw new Error(`${where}: id "${entry.id}" 与身份字段重算不符（期望 "${contentId('signal', entry)}"）`);
    }
  } else {
    for (const k of ['question', 'verdict', 'actor', 'rationale']) {
      assertNonEmptyString(entry[k], `${where}.${k}`);
    }
    assertStringArray(entry.inputs, `${where}.inputs`);
    validateIso8601(entry.observedAt, where);
    if (entry.id !== contentId('judgment', entry)) {
      throw new Error(`${where}: id "${entry.id}" 与身份字段重算不符（期望 "${contentId('judgment', entry)}"）`);
    }
  }
}

function validateSummary(report) {
  const s = report.summary;
  assertPlainObject(s, 'summary');
  assertClosedKeys(s, ['checks', 'facts', 'signals', 'judgments'], 'summary');
  assertPlainObject(s.checks, 'summary.checks');
  assertClosedKeys(s.checks, SUMMARY_CHECK_KEYS, 'summary.checks');
  for (const k of SUMMARY_CHECK_KEYS) {
    if (!Number.isInteger(s.checks[k]) || s.checks[k] < 0) {
      throw new Error(`summary.checks.${k}: 必须是非负整数`);
    }
  }
  const expected = summarizeChecks(report.checks);
  for (const k of SUMMARY_CHECK_KEYS) {
    if (s.checks[k] !== expected[k]) {
      throw new Error(`summary.checks.${k}: ${s.checks[k]} 与重算 ${expected[k]} 不一致`);
    }
  }
  if (s.checks.applicable !== s.checks.pass + s.checks.fail) {
    throw new Error('summary.checks: 恒等式破坏 applicable = pass + fail');
  }
  for (const ch of ['facts', 'signals', 'judgments']) {
    if (s[ch] !== report[ch].length) {
      throw new Error(`summary.${ch}: ${s[ch]} 与通道长度 ${report[ch].length} 不一致`);
    }
  }
}

/**
 * 校验 knowledge-report-v1（§4.4 的 15 条非法条件 + §4.2 条目契约）。
 * scopeRequired(entry, channel) 是调用方登记"该条目类别随 scope 变化"的谓词：
 * 返回 true 时条目必须带 scope。默认不登记任何条目（无登记则无从违反）。
 * 非法即抛错；合法返回 true。
 */
export function validateKnowledgeReport(report, { scopeRequired = () => false } = {}) {
  assertPlainObject(report, 'report');
  assertClosedKeys(report, TOP_LEVEL_KEYS, 'report');
  if (report.schema !== SCHEMA) {
    throw new Error(`report.schema: 必须是 "${SCHEMA}"（得到 "${report.schema}"）`);
  }
  if (typeof report.domain !== 'string' || !report.domain) {
    throw new Error('report.domain: 必须是非空字符串');
  }
  for (const channel of Object.keys(CHANNELS)) {
    if (!Array.isArray(report[channel])) throw new Error(`report.${channel}: 四通道在 v1 报告中必须全部存在（可为空数组）`);
    report[channel].forEach((entry, i) => validateEntry(channel, entry, i, scopeRequired));
  }

  const seen = new Set();
  for (const c of report.checks) {
    const key = `${c.subject}\u0000${c.id}`;
    if (seen.has(key)) throw new Error(`checks: 重复的 (subject, id) = ("${c.subject}", "${c.id}")`);
    seen.add(key);
  }
  for (const channel of ['facts', 'signals', 'judgments']) {
    const ids = new Set();
    for (const e of report[channel]) {
      if (ids.has(e.id)) throw new Error(`${channel}: 重复 id "${e.id}"（身份碰撞不得静默去重）`);
      ids.add(e.id);
    }
  }

  validateSummary(report);
  return true;
}

// ---------------- 消费规则：精确门（§5） ----------------

function compareCheckEntry(a, b) {
  return compareUtf8(a.subject, b.subject) || compareUtf8(a.id, b.id);
}

/**
 * 门禁判定（§5 消费规则）：唯一阻塞面是「非空 `checks` 中 `verdict: FAIL` 且
 * `approx: exact`」的 proved 条目。其余非 PASS 条目进 advisory（可见、不阻塞）；
 * 零 checks 不算通过（`zero-checks`）；approx 缺省的 PASS/FAIL 同时产出
 * `missing-approx` 事实（§4.2），由调用方经 mergeDerivedFacts 并入报告。
 *
 * `facts`/`signals`/`judgments` 永不进入 blocking（通道即类别，§4）。
 * 返回 { accepted, blocking[], advisory[], reasons[], missingApprox[] }。
 */
export function gateDecision(report, { scopeRequired } = {}) {
  validateKnowledgeReport(report, { scopeRequired });
  const blocking = [];
  const advisory = [];
  const missingApprox = [];
  const seenApprox = new Set();
  for (const check of report.checks) {
    if (check.verdict === 'FAIL' && check.approx === 'exact') {
      if (check.epistemic !== 'proved') {
        throw new Error(
          `gateDecision(${check.subject}#${check.id}): checks 通道条目 epistemic 必须是 proved（得到 "${check.epistemic}"）`,
        );
      }
      blocking.push(check);
    } else if (check.verdict !== 'PASS') {
      advisory.push(check);
    }
    if ((check.verdict === 'PASS' || check.verdict === 'FAIL') && check.approx === undefined) {
      const derived = makeFact({
        kind: 'missing-approx',
        subject: check.subject,
        value: { checkId: check.id, verdict: check.verdict },
        provenance: 'gate:gateDecision',
        derivedFrom: [],
        state: 'present',
      });
      if (!seenApprox.has(derived.id)) {
        seenApprox.add(derived.id);
        missingApprox.push(derived);
      }
    }
  }
  blocking.sort(compareCheckEntry);
  advisory.sort(compareCheckEntry);
  const reasons = blocking.map((c) => `blocking-fail:${c.subject}#${c.id}`);
  if (report.checks.length === 0) reasons.unshift('zero-checks');
  const accepted = report.checks.length > 0 && blocking.length === 0;
  return { accepted, blocking, advisory, reasons, missingApprox };
}

/**
 * 把派生事实并入报告：按 id 去重（已存在者保留原条目）、按 §4.3 排序、
 * 重算 summary，返回新报告且不修改入参。幂等：同一批事实合并两次不重复。
 */
export function mergeDerivedFacts(report, facts = []) {
  assertPlainObject(report, 'mergeDerivedFacts(report)');
  if (!Array.isArray(facts)) throw new Error('mergeDerivedFacts: facts 必须是数组');
  const seen = new Set(report.facts.map((f) => f.id));
  const mergedFacts = [...report.facts];
  for (const fact of facts) {
    if (!fact || typeof fact.id !== 'string' || !fact.id) {
      throw new Error('mergeDerivedFacts: 派生事实必须带非空 id');
    }
    if (seen.has(fact.id)) continue;
    seen.add(fact.id);
    mergedFacts.push(fact);
  }
  mergedFacts.sort(compareBy(['subject', 'kind', 'id']));
  return {
    ...report,
    facts: mergedFacts,
    summary: {
      checks: summarizeChecks(report.checks),
      facts: mergedFacts.length,
      signals: report.signals.length,
      judgments: report.judgments.length,
    },
  };
}

function canonicalValue(value) {
  if (Array.isArray(value)) return value.map(canonicalValue);
  if (value && typeof value === 'object') {
    const out = {};
    for (const k of utf8SortedKeys(value)) out[k] = canonicalValue(value[k]);
    return out;
  }
  return value;
}

function orderedEntry(channel, entry) {
  const out = {};
  for (const k of ENTRY_KEYS[channel]) {
    if (entry[k] === undefined) continue;
    out[k] = k === 'value' ? canonicalValue(entry[k]) : entry[k];
  }
  return out;
}

/**
 * 规范序列化（§4.3）：UTF-8、LF 结尾、2 空格缩进、条目键按声明键序、无尾随空白。
 * 先做结构校验（默认 scope 谓词）；同一输入重跑字节一致。
 */
export function serializeReport(report) {
  validateKnowledgeReport(report);
  const ordered = {
    schema: report.schema,
    domain: report.domain,
    checks: report.checks.map((e) => orderedEntry('checks', e)),
    facts: report.facts.map((e) => orderedEntry('facts', e)),
    signals: report.signals.map((e) => orderedEntry('signals', e)),
    judgments: report.judgments.map((e) => orderedEntry('judgments', e)),
    summary: {
      checks: {
        applicable: report.summary.checks.applicable,
        pass: report.summary.checks.pass,
        fail: report.summary.checks.fail,
        notApplicable: report.summary.checks.notApplicable,
        vacuous: report.summary.checks.vacuous,
      },
      facts: report.summary.facts,
      signals: report.summary.signals,
      judgments: report.summary.judgments,
    },
  };
  return `${JSON.stringify(ordered, null, 2)}\n`;
}
