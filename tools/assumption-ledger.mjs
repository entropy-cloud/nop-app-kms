// assumption-ledger.mjs — 假定账本与降级演练（M4-WI11）。
//
// 权威：docs/design/knowledge-surface-epistemics.md
//   §2.1  proved 永远是「在假定 A 下已证」；假定必须被枚举且机器可读；假定被推翻时
//         条目降级而非删除（proved → measured 并携带原因），重新升级需要新推导。
//   §3    升级/降级只能由 owner doc 的显式修订完成，修订必须留下假定账本记录。
//   §4.2  条目契约（check 的 assumptions[]、fact/judgment 的封闭键）。
//
// 本模块只做机械枚举与候选生成：
//   - collectAssumptions / validateLedger：把 v1 报告中 checks 的假定汇总成可枚举账本，
//     并机械验证「每个带 assumptions 字段的 check 都被账本枚举」。
//   - drillReport：假定被推翻时，把受影响的 check 以 measured 的 downgraded-check 事实保留
//     （不删除），并追加 pending-review 的 judgment 记录证据与 owner-doc 指针。
//     它不改变任何已登记的类别；真正的类别修订仍是 owner doc 的显式动作（§3）。
//
// 零依赖（仅内置模块 + knowledge-report.mjs）。

import { createHash } from 'node:crypto';
import { existsSync, readFileSync } from 'node:fs';
import {
  APPROX_VALUES,
  VERDICTS,
  buildKnowledgeReport,
  compareUtf8,
  makeFact,
  makeJudgment,
  serializeReport,
} from './knowledge-report.mjs';

/** refutation 对象的封闭键（全部必填）。 */
export const REFUTATION_KEYS = ['assumptionId', 'evidence', 'ownerDocRevision', 'actor', 'rationale', 'observedAt'];

const LEDGER_KEYS = ['assumptions', 'emptyAssumptions', 'total', 'entries'];
const ASSUMPTION_KEYS = ['id', 'text', 'entries', 'count'];
const LEDGER_ENTRY_KEYS = ['subject', 'checkId', 'verdict', 'approx'];
const EMPTY_KEYS = ['subject', 'checkId'];
const OWNER_DOC_KEYS = ['path', 'section'];

const ISO_8601 = /^\d{4}-\d{2}-\d{2}(?:T\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?(?:Z|[+-]\d{2}:\d{2})?)?$/;

// ---------------- 基础断言 ----------------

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

function assertStringArray(value, where) {
  if (!Array.isArray(value) || !value.every((v) => typeof v === 'string')) {
    throw new Error(`${where}: 必须是字符串数组`);
  }
}

function checkKey(subject, checkId) {
  return `${subject}\u0000${checkId}`;
}

function compareEntry(a, b) {
  return compareUtf8(a.subject, b.subject) || compareUtf8(a.checkId, b.checkId);
}

function escapeRegExp(text) {
  return text.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/** 节号归一化：去前缀 `§` 与首尾空白（标题匹配前）。 */
function normalizeSection(section) {
  return String(section).trim().replace(/^§\s*/, '').trim();
}

// ---------------- 假定身份与账本 ----------------

/**
 * 假定身份 = 假定原文全文的 sha256 前缀：assumption-<sha256(UTF-8(text))[0:16]>。
 * 不做空白归一或同义合并：措辞变化就是新假定（旧账本条目保留）。
 */
export function assumptionId(text) {
  assertNonEmptyString(text, 'assumptionId(text)');
  const hex16 = createHash('sha256').update(text, 'utf8').digest('hex').slice(0, 16);
  return `assumption-${hex16}`;
}

/**
 * 枚举 v1 报告中 checks 的假定。
 *
 * 返回 {assumptions: [{id, text, entries: [{subject, checkId, verdict, approx?}], count}],
 *       emptyAssumptions: [{subject, checkId}], total, entries}：
 * - assumptions 按 id 升序；每个条目的 entries 按 (subject, checkId) 升序；
 * - `assumptions` 字段存在但为 `[]` 的 check 记入 emptyAssumptions（已枚举且为空）；
 * - 没有 assumptions 字段的条目（facts 与无该字段的 check）不入账本；
 * - entries 是 (假定 × check) 关联总数，等于 total = sum(count)。
 * 同一 check 内重复的假定文本只计一次（关联是集合语义）。
 */
export function collectAssumptions(report) {
  assertPlainObject(report, 'collectAssumptions(report)');
  if (!Array.isArray(report.checks)) throw new Error('collectAssumptions: report.checks 必须是数组');

  const byId = new Map();
  const emptyAssumptions = [];
  for (const [i, check] of report.checks.entries()) {
    const where = `collectAssumptions: checks[${i}]`;
    assertPlainObject(check, where);
    assertNonEmptyString(check.subject, `${where}.subject`);
    assertNonEmptyString(check.id, `${where}.id`);
    if (!VERDICTS.includes(check.verdict)) {
      throw new Error(`${where}: verdict "${check.verdict}" 越界（封闭四态）`);
    }
    if (check.approx !== undefined && !APPROX_VALUES.includes(check.approx)) {
      throw new Error(`${where}: approx "${check.approx}" 越界（封闭三值）`);
    }
    if (check.assumptions === undefined) continue;
    assertStringArray(check.assumptions, `${where}.assumptions`);
    const texts = [...new Set(check.assumptions)];
    if (!texts.length) {
      emptyAssumptions.push({ subject: check.subject, checkId: check.id });
      continue;
    }
    for (const text of texts) {
      const id = assumptionId(text);
      let entry = byId.get(id);
      if (!entry) {
        entry = { id, text, entries: [] };
        byId.set(id, entry);
      }
      entry.entries.push({
        subject: check.subject,
        checkId: check.id,
        verdict: check.verdict,
        // 条件展开：绝不写 undefined（JSON 无该键即「条目没有此字段」）。
        ...(check.approx !== undefined ? { approx: check.approx } : {}),
      });
    }
  }

  const assumptions = [...byId.values()].sort((a, b) => compareUtf8(a.id, b.id));
  for (const entry of assumptions) {
    entry.entries.sort(compareEntry);
    entry.count = entry.entries.length;
  }
  emptyAssumptions.sort(compareEntry);
  const total = assumptions.reduce((n, a) => n + a.count, 0);
  return { assumptions, emptyAssumptions, total, entries: total };
}

/**
 * 校验账本：封闭键/类型、内容身份与计数不变式，以及与报告的分区一致性。
 *
 * 除了 total === sum(count)、每个 id === assumptionId(text)、count === entries.length、
 * 顶层 entries === total 之外，还验证可枚举性：
 * - emptyAssumptions 恰为报告中 `assumptions: []` 的 check 集，且这些 check 不出现在任何条目里；
 * - 报告中每个带 assumptions 字段的 check，要么其每个假定文本都在对应条目里且该 check 在该条目的
 *   entries 中，要么它在 emptyAssumptions 中（字段缺失才是未枚举）；
 * - 反之账本不得含报告中不存在的条目。
 * 不可验证时抛错；合法返回 true。
 */
export function validateLedger(ledger, report) {
  const where = 'validateLedger(ledger)';
  assertPlainObject(ledger, where);
  assertClosedKeys(ledger, LEDGER_KEYS, where);
  if (!Array.isArray(ledger.assumptions)) throw new Error(`${where}.assumptions: 必须是数组`);
  if (!Array.isArray(ledger.emptyAssumptions)) throw new Error(`${where}.emptyAssumptions: 必须是数组`);
  if (!Number.isInteger(ledger.total) || ledger.total < 0) throw new Error(`${where}.total: 必须是非负整数`);
  if (!Number.isInteger(ledger.entries) || ledger.entries < 0) throw new Error(`${where}.entries: 必须是非负整数`);

  const ids = new Set();
  let sum = 0;
  let prevId = null;
  for (const [i, assumption] of ledger.assumptions.entries()) {
    const at = `${where}.assumptions[${i}]`;
    assertPlainObject(assumption, at);
    assertClosedKeys(assumption, ASSUMPTION_KEYS, at);
    assertNonEmptyString(assumption.id, `${at}.id`);
    assertNonEmptyString(assumption.text, `${at}.text`);
    const expectedId = assumptionId(assumption.text);
    if (assumption.id !== expectedId) {
      throw new Error(`${at}: id "${assumption.id}" 与 assumptionId(text) "${expectedId}" 不符`);
    }
    if (ids.has(assumption.id)) throw new Error(`${at}: 重复 id "${assumption.id}"`);
    ids.add(assumption.id);
    if (prevId !== null && compareUtf8(prevId, assumption.id) >= 0) {
      throw new Error(`${at}: assumptions 必须按 id 严格升序`);
    }
    prevId = assumption.id;
    if (!Array.isArray(assumption.entries) || assumption.entries.length === 0) {
      throw new Error(`${at}.entries: 必须是非空数组`);
    }
    if (!Number.isInteger(assumption.count) || assumption.count !== assumption.entries.length) {
      throw new Error(`${at}.count: 必须等于 entries.length（${assumption.entries.length}）`);
    }
    let prevEntry = null;
    for (const [j, entry] of assumption.entries.entries()) {
      const et = `${at}.entries[${j}]`;
      assertPlainObject(entry, et);
      assertClosedKeys(entry, LEDGER_ENTRY_KEYS, et);
      assertNonEmptyString(entry.subject, `${et}.subject`);
      assertNonEmptyString(entry.checkId, `${et}.checkId`);
      if (!VERDICTS.includes(entry.verdict)) throw new Error(`${et}.verdict: 越界（封闭四态）`);
      if (entry.approx !== undefined && !APPROX_VALUES.includes(entry.approx)) {
        throw new Error(`${et}.approx: 越界（封闭三值）`);
      }
      if (prevEntry !== null && compareEntry(prevEntry, entry) >= 0) {
        throw new Error(`${et}: entries 必须按 (subject, checkId) 严格升序`);
      }
      prevEntry = entry;
    }
    sum += assumption.count;
  }
  if (ledger.total !== sum) throw new Error(`${where}.total: ${ledger.total} 与 sum(count) ${sum} 不一致`);
  if (ledger.entries !== sum) throw new Error(`${where}.entries: ${ledger.entries} 与 sum(count) ${sum} 不一致`);

  const emptyKeys = new Set();
  let prevEmpty = null;
  for (const [i, item] of ledger.emptyAssumptions.entries()) {
    const at = `${where}.emptyAssumptions[${i}]`;
    assertPlainObject(item, at);
    assertClosedKeys(item, EMPTY_KEYS, at);
    assertNonEmptyString(item.subject, `${at}.subject`);
    assertNonEmptyString(item.checkId, `${at}.checkId`);
    const key = checkKey(item.subject, item.checkId);
    if (emptyKeys.has(key)) throw new Error(`${at}: 重复的 (subject, checkId)`);
    if (prevEmpty !== null && compareEntry(prevEmpty, item) >= 0) {
      throw new Error(`${at}: emptyAssumptions 必须按 (subject, checkId) 严格升序`);
    }
    emptyKeys.add(key);
    prevEmpty = item;
  }

  // ---- 与报告的分区一致性（可枚举性） ----
  if (report === undefined) throw new Error(`${where}: 需要 report 以验证可枚举性（validateLedger(ledger, report)）`);
  assertPlainObject(report, 'validateLedger(report)');
  if (!Array.isArray(report.checks)) throw new Error('validateLedger(report).checks: 必须是数组');
  const checkMap = new Map();
  const expectedEmpty = new Set();
  for (const [i, check] of report.checks.entries()) {
    const at = `validateLedger(report).checks[${i}]`;
    assertPlainObject(check, at);
    assertNonEmptyString(check.subject, `${at}.subject`);
    assertNonEmptyString(check.id, `${at}.id`);
    const key = checkKey(check.subject, check.id);
    if (checkMap.has(key)) throw new Error(`${at}: 重复的 (subject, id)`);
    checkMap.set(key, check);
    if (check.assumptions === undefined) continue;
    assertStringArray(check.assumptions, `${at}.assumptions`);
    if (check.assumptions.length === 0) expectedEmpty.add(key);
  }
  if (expectedEmpty.size !== emptyKeys.size || [...expectedEmpty].some((k) => !emptyKeys.has(k))) {
    throw new Error(`${where}.emptyAssumptions: 必须恰为报告中 assumptions: [] 的 check 集`);
  }

  for (const assumption of ledger.assumptions) {
    for (const entry of assumption.entries) {
      const key = checkKey(entry.subject, entry.checkId);
      const check = checkMap.get(key);
      if (!check) throw new Error(`${where}: 账本含报告中不存在的 check (${entry.subject}, ${entry.checkId})`);
      if (emptyKeys.has(key)) throw new Error(`${where}: assumptions: [] 的 check 不得出现在条目的 entries 中`);
      if (!Array.isArray(check.assumptions) || !check.assumptions.includes(assumption.text)) {
        throw new Error(`${where}: 账本条目 "${assumption.id}" 的假定文本不在 check (${entry.subject}, ${entry.checkId}) 的 assumptions 中`);
      }
      if (check.verdict !== entry.verdict) {
        throw new Error(`${where}: 条目 verdict "${entry.verdict}" 与 check verdict "${check.verdict}" 不符`);
      }
      if (check.approx !== entry.approx) {
        throw new Error(`${where}: 条目 approx 与 check approx 不符`);
      }
    }
  }

  for (const check of report.checks) {
    if (check.assumptions === undefined) continue;
    const key = checkKey(check.subject, check.id);
    const texts = [...new Set(check.assumptions)];
    if (!texts.length) {
      if (!emptyKeys.has(key)) throw new Error(`${where}: check (${check.subject}, ${check.id}) 的显式空假定未记入 emptyAssumptions`);
      continue;
    }
    if (emptyKeys.has(key)) throw new Error(`${where}: check (${check.subject}, ${check.id}) 有非空假定却在 emptyAssumptions 中`);
    for (const text of texts) {
      const assumption = ledger.assumptions.find((a) => a.text === text);
      if (!assumption) throw new Error(`${where}: check (${check.subject}, ${check.id}) 的假定未入账本: ${JSON.stringify(text)}`);
      if (!assumption.entries.some((e) => e.subject === check.subject && e.checkId === check.id)) {
        throw new Error(`${where}: check (${check.subject}, ${check.id}) 未出现在假定 "${assumption.id}" 的 entries 中`);
      }
    }
  }
  return true;
}

// ---------------- refutation 校验 ----------------

/**
 * 已知假定 id = 账本中的 id ∪ 报告中既有 downgraded-check fact 的 value.assumptions。
 * 后者是幂等的关键：对已演练报告重跑同一 refutation 时，check 已移除、账本不再含该假定，
 * 但事实里仍有记录，不得因此拒绝。
 */
export function knownAssumptionIds(report, ledger) {
  const ids = new Set();
  if (ledger !== undefined && ledger !== null) {
    assertPlainObject(ledger, 'knownAssumptionIds(ledger)');
    if (!Array.isArray(ledger.assumptions)) throw new Error('knownAssumptionIds(ledger).assumptions: 必须是数组');
    for (const assumption of ledger.assumptions) {
      if (assumption && typeof assumption.id === 'string') ids.add(assumption.id);
    }
  }
  if (report !== undefined && report !== null) {
    assertPlainObject(report, 'knownAssumptionIds(report)');
    if (report.facts !== undefined && !Array.isArray(report.facts)) {
      throw new Error('knownAssumptionIds(report).facts: 必须是数组');
    }
    for (const fact of report.facts ?? []) {
      if (!fact || fact.kind !== 'downgraded-check') continue;
      const assumptions = fact.value?.assumptions;
      if (!Array.isArray(assumptions)) continue;
      for (const id of assumptions) if (typeof id === 'string') ids.add(id);
    }
  }
  return [...ids].sort(compareUtf8);
}

/**
 * 校验 refutation：封闭键全部必填、ownerDocRevision = {path, section}、
 * observedAt ISO 8601、assumptionId 属于 knownAssumptionIds(report, ledger)。
 *
 * owner-doc 指针必须可解析：path 存在，且文件中有一行标题文本匹配
 * `^<section>(?:[.、]|\s|$)`（section 先去 `§` 前缀与空白并转义正则元字符）；
 * 例如 `2.1` 命中 `### 2.1 proved`，`3` 命中 `## 3. 归类判据`。
 * 合法返回 true，否则抛错。
 */
export function validateRefutation(ref, report, ledger) {
  const where = 'validateRefutation';
  assertPlainObject(ref, where);
  assertClosedKeys(ref, REFUTATION_KEYS, where);
  for (const key of REFUTATION_KEYS) {
    if (key === 'ownerDocRevision') continue;
    assertNonEmptyString(ref[key], `${where}.${key}`);
  }
  const pointer = ref.ownerDocRevision;
  assertPlainObject(pointer, `${where}.ownerDocRevision`);
  assertClosedKeys(pointer, OWNER_DOC_KEYS, `${where}.ownerDocRevision`);
  assertNonEmptyString(pointer.path, `${where}.ownerDocRevision.path`);
  assertNonEmptyString(pointer.section, `${where}.ownerDocRevision.section`);
  if (!ISO_8601.test(ref.observedAt)) {
    throw new Error(`${where}.observedAt: 必须是 ISO 8601 时间字符串`);
  }
  const known = knownAssumptionIds(report, ledger);
  if (!known.includes(ref.assumptionId)) {
    throw new Error(`${where}.assumptionId: "${ref.assumptionId}" 不在已知假定集合中（账本 ∪ 既有 downgraded-check facts）`);
  }
  const section = normalizeSection(pointer.section);
  if (!section) throw new Error(`${where}.ownerDocRevision.section: 归一化后为空`);
  if (!existsSync(pointer.path)) {
    throw new Error(`${where}.ownerDocRevision.path: 文件不存在 ${pointer.path}`);
  }
  let text;
  try {
    text = readFileSync(pointer.path, 'utf8');
  } catch (e) {
    throw new Error(`${where}.ownerDocRevision.path: 无法读取 ${pointer.path}（${e.message}）`);
  }
  const pattern = new RegExp(`^${escapeRegExp(section)}(?:[.、]|\\s|$)`);
  const found = text.split(/\r?\n/).some((line) => {
    const heading = line.match(/^#{1,6}\s+(.*)$/);
    return heading !== null && pattern.test(heading[1].trim());
  });
  if (!found) {
    throw new Error(`${where}.ownerDocRevision: 在 ${pointer.path} 中找不到节号 "${section}" 的标题`);
  }
  return true;
}

// ---------------- 降级演练 ----------------

/**
 * drillReport(report, refutations, options?) — 假定被推翻的降级演练。
 *
 * 对每个 refuted assumption，收集 assumptions 含它的 check；同一 check 被多条假定命中只降级一次。
 * 这些 check 被移除，并追加一条 measured fact：
 *   kind: 'downgraded-check'、subject、state: 'unprovable'、
 *   reason: 'assumption-refuted:<id1>,<id2>'、provenance: 'assumption-drill'、
 *   derivedFrom: [<假定 id，升序>]、
 *   value: {checkId, verdict, assumptions: [<全部命中假定 id，升序>],
 *           evidence: [{assumptionId, evidence}]（按 assumptionId 升序）, priorEpistemic: 'proved'}
 *          外加原 check 存在时才有的 approx/polarity/witness/scope/reason/message（条件展开）。
 * 每条 refutation 追加一条 judgment（仅当它本次至少产生一条 downgraded fact，且不存在同
 * question + verdict 的既有 judgment）：question = `Should assumption "<text>" be refuted?`、
 * verdict: 'pending-review'（AI 只提候选，假定复核归人）、actor、rationale（以
 * `drill (non-normative):` 开头，含 evidence、owner-doc 指针与人工复核入口）、
 * inputs = 本轮该 refutation 产生的 fact ids、observedAt。
 *
 * options.artifactPath 是演练产物路径（CLI 的 --out），写进 judgment 的复核入口。
 * 其余条目逐字节保留；结果经 buildKnowledgeReport 重新排序与派生 summary。
 *
 * 守恒（按本次演练计数）：before.checks.length === after.checks.length + downgraded.length。
 * 返回 {report, downgraded: [fact id...], retainedChecks, judgmentsAdded, idempotent}；
 * idempotent = 本次无新 fact、无新 judgment，且规范序列化与输入报告相等。
 */
export function drillReport(report, refutations, options = {}) {
  assertPlainObject(report, 'drillReport(report)');
  if (!Array.isArray(report.checks)) throw new Error('drillReport: report.checks 必须是数组');
  if (!Array.isArray(report.facts)) throw new Error('drillReport: report.facts 必须是数组');
  if (!Array.isArray(report.signals)) throw new Error('drillReport: report.signals 必须是数组');
  if (!Array.isArray(report.judgments)) throw new Error('drillReport: report.judgments 必须是数组');
  const list = Array.isArray(refutations) ? refutations : [refutations];
  const ledger = collectAssumptions(report);
  for (const ref of list) validateRefutation(ref, report, ledger);

  const artifactPath = typeof options.artifactPath === 'string' && options.artifactPath
    ? options.artifactPath
    : '<drill output>';
  const textById = new Map(ledger.assumptions.map((a) => [a.id, a.text]));
  const refById = new Map();
  for (const ref of list) if (!refById.has(ref.assumptionId)) refById.set(ref.assumptionId, ref);
  const refIds = new Set(refById.keys());

  const remaining = [];
  const hitChecks = [];
  for (const check of report.checks) {
    const texts = Array.isArray(check.assumptions) ? [...new Set(check.assumptions)] : [];
    const hits = texts.map(assumptionId).filter((id) => refIds.has(id)).sort(compareUtf8);
    if (hits.length) hitChecks.push({ check, hits });
    else remaining.push(check);
  }

  const newFacts = [];
  const factIdsByAssumption = new Map([...refIds].map((id) => [id, []]));
  for (const { check, hits } of hitChecks) {
    const value = {
      checkId: check.id,
      verdict: check.verdict,
      assumptions: hits,
      evidence: hits.map((id) => ({ assumptionId: id, evidence: refById.get(id).evidence })),
      priorEpistemic: 'proved',
      ...(check.approx !== undefined ? { approx: check.approx } : {}),
      ...(check.polarity !== undefined ? { polarity: check.polarity } : {}),
      ...(check.witness !== undefined ? { witness: check.witness } : {}),
      ...(check.scope !== undefined ? { scope: check.scope } : {}),
      ...(check.reason !== undefined ? { reason: check.reason } : {}),
      ...(check.message !== undefined ? { message: check.message } : {}),
    };
    const fact = makeFact({
      kind: 'downgraded-check',
      subject: check.subject,
      value,
      provenance: 'assumption-drill',
      derivedFrom: hits,
      state: 'unprovable',
      reason: `assumption-refuted:${hits.join(',')}`,
    });
    newFacts.push(fact);
    for (const id of hits) factIdsByAssumption.get(id).push(fact.id);
  }

  const newJudgments = [];
  const questionVerdicts = new Set(report.judgments.map((j) => `${j.question}\u0000${j.verdict}`));
  for (const ref of list) {
    const inputs = [...new Set(factIdsByAssumption.get(ref.assumptionId) ?? [])].sort(compareUtf8);
    if (!inputs.length) continue;
    const text = textById.get(ref.assumptionId);
    const question = text !== undefined
      ? `Should assumption "${text}" be refuted?`
      : `Should assumption ${ref.assumptionId} be refuted?`;
    const key = `${question}\u0000pending-review`;
    if (questionVerdicts.has(key)) continue;
    questionVerdicts.add(key);
    const rationale = `drill (non-normative): assumption ${JSON.stringify(text ?? ref.assumptionId)} `
      + `(${ref.assumptionId}) refuted-candidate; evidence: ${ref.evidence}; `
      + `owner doc pointer: ${ref.ownerDocRevision.path}#${normalizeSection(ref.ownerDocRevision.section)}; `
      + `human review: ${ref.ownerDocRevision.path} §2.1 assumption review + drill artifact ${artifactPath}; `
      + 'no category change is claimed (owner doc §3 owns revisions).';
    newJudgments.push(makeJudgment({
      question,
      verdict: 'pending-review',
      actor: ref.actor,
      rationale,
      inputs,
      observedAt: ref.observedAt,
    }));
  }

  const after = buildKnowledgeReport({
    domain: report.domain,
    checks: remaining,
    facts: [...report.facts, ...newFacts],
    signals: report.signals,
    judgments: [...report.judgments, ...newJudgments],
  });
  if (report.checks.length !== after.checks.length + newFacts.length) {
    throw new Error(
      `drillReport: 守恒不变式破坏：演练前 checks ${report.checks.length} != 演练后 ${after.checks.length} + 新增 downgraded facts ${newFacts.length}`,
    );
  }
  const idempotent = newFacts.length === 0
    && newJudgments.length === 0
    && serializeReport(after) === serializeReport(report);
  return {
    report: after,
    downgraded: newFacts.map((f) => f.id).sort(compareUtf8),
    retainedChecks: after.checks.length,
    judgmentsAdded: newJudgments.length,
    idempotent,
  };
}
