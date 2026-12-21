// derived-facts.mjs — 派生事实提取器：把可机械计算的知识聚合为 knowledge-report-v1 的 facts[]。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2（measured：永远计算、永远输出、
// 永不阻塞；缺失是 state:absent 的数据）与 §4（信封、条目契约、身份/排序）。
// 领域口径只来自 owner 工具，不在此复制：
//   - 报告派生：knowledge-report-v1 的 checks / facts（本模块只聚合，不改类）。
//   - 普查派生：tools/fsm-lib/census.mjs 的 nop-census-v1 产物对象（CLI 侧经 validateCensus）。
//   - 引用闭包：tools/check-doc-references.mjs 的 checkReferences() 返回值（不重扫）。
//
// 本模块零依赖（仅内置模块 + 共享信封内核），不接门禁：facts 永不阻塞。

import { buildKnowledgeReport, canonicalJson, compareUtf8, makeFact } from './knowledge-report.mjs';

/**
 * 本计划登记的全部 fact kind（derived-facts 的封闭输出面）。
 * 新增 kind 必须先有 owner doc 登记与计划靶点。
 */
export const FACT_KINDS = Object.freeze([
  'census-business',
  'census-count',
  'census-hypothesis',
  'coverage',
  'reference-closure',
  'reference-failure',
  'unprovable-reasons',
  'witness-summary',
]);

const CENSUS_PROVENANCE = 'derived-facts:census';
const REFERENCES_PROVENANCE = 'derived-facts:references';

/** §4.3 fact 排序：(subject, kind, id)，字符串一律 UTF-8 字节序。 */
function sortFacts(facts) {
  return facts.sort((a, b) => compareUtf8(a.subject, b.subject)
    || compareUtf8(a.kind, b.kind)
    || compareUtf8(a.id, b.id));
}

/** 对象键按 UTF-8 字节序重建（直方图的确定性形态；canonicalJson 已排序，此处便于阅读与断言）。 */
function sortedObject(entries) {
  const out = {};
  for (const key of Object.keys(entries).sort(compareUtf8)) out[key] = entries[key];
  return out;
}

/** check 没有内容 id：用 (subject, id) 命名空间化的语义键。 */
function checkKey(check) {
  return `check:${check.subject}#${check.id}`;
}

/** unprovable 条目的 reason 是 owner doc §2.2 的必填字段：缺失不得补造。 */
function unprovableReason(entry, where) {
  if (typeof entry.reason !== 'string' || !entry.reason) {
    throw new Error(`${where}: state:unprovable 条目缺 reason（不补造）`);
  }
  return entry.reason;
}

/**
 * 从 knowledge-report-v1 报告提取 three 类聚合事实（每 subject 三条）：
 * - coverage：checks 计数（checks/applicable/pass/fail/notApplicable/vacuous；
 *   applicable = pass + fail，与报告 summary.checks 同口径）。
 * - unprovable-reasons：§2 的两种 unprovable 形态合并直方图
 *   （facts 的 state:unprovable.reason + checks 的 NOT-APPLICABLE/VACUOUS reason），
 *   分源计数，无则 total:0 / 空对象。
 * - witness-summary：带 witness 的 checks 汇总（total + byCheck）。
 *
 * subject 集 = 报告 checks 与 facts 中出现过的全部 subject 的并集；只有 facts 的 subject
 * 也输出 coverage（计数为 0）。每条 fact 的 provenance 为 `derived-facts:<源报告 domain>`，
 * derivedFrom 为被聚合条目的 id（fact/signal/judgment）或 check 语义键，集合型去重升序
 * 由 makeFact 完成。零与缺失都显式输出，不省略条目。
 */
export function extractFromKnowledgeReport(report) {
  const domain = report?.domain;
  if (typeof domain !== 'string' || !domain) {
    throw new Error('extractFromKnowledgeReport: report.domain 必填');
  }
  const provenance = `derived-facts:${domain}`;
  const checks = Array.isArray(report.checks) ? report.checks : [];
  const facts = Array.isArray(report.facts) ? report.facts : [];
  const subjects = [...new Set([...checks.map((c) => c.subject), ...facts.map((f) => f.subject)])]
    .sort(compareUtf8);
  const out = [];
  for (const subject of subjects) {
    const subjectChecks = checks.filter((c) => c.subject === subject);
    const subjectFacts = facts.filter((f) => f.subject === subject);

    // coverage：只数 checks，恒输出（含全零）。
    const counts = { checks: subjectChecks.length, applicable: 0, pass: 0, fail: 0, notApplicable: 0, vacuous: 0 };
    for (const check of subjectChecks) {
      if (check.verdict === 'PASS') counts.pass++;
      else if (check.verdict === 'FAIL') counts.fail++;
      else if (check.verdict === 'NOT-APPLICABLE') counts.notApplicable++;
      else if (check.verdict === 'VACUOUS-BY-CONSTRUCTION') counts.vacuous++;
    }
    counts.applicable = counts.pass + counts.fail;
    out.push(makeFact({
      kind: 'coverage',
      subject,
      value: counts,
      provenance,
      derivedFrom: subjectChecks.map(checkKey),
      state: 'present',
    }));

    // unprovable-reasons：两种形态按 reason 合并，分源计数。
    const byReason = {};
    let fromFacts = 0;
    let fromChecks = 0;
    const unprovableDerivedFrom = [];
    for (const fact of subjectFacts) {
      if (fact.state !== 'unprovable') continue;
      const reason = unprovableReason(fact, `extractFromKnowledgeReport(${subject}#${fact.id})`);
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      fromFacts++;
      unprovableDerivedFrom.push(fact.id);
    }
    for (const check of subjectChecks) {
      if (check.verdict !== 'NOT-APPLICABLE' && check.verdict !== 'VACUOUS-BY-CONSTRUCTION') continue;
      const reason = unprovableReason(check, `extractFromKnowledgeReport(${subject}#${check.id})`);
      byReason[reason] = (byReason[reason] ?? 0) + 1;
      fromChecks++;
      unprovableDerivedFrom.push(checkKey(check));
    }
    out.push(makeFact({
      kind: 'unprovable-reasons',
      subject,
      value: {
        total: fromFacts + fromChecks,
        bySource: { facts: fromFacts, checks: fromChecks },
        byReason: sortedObject(byReason),
      },
      provenance,
      derivedFrom: unprovableDerivedFrom,
      state: 'present',
    }));

    // witness-summary：只数带 witness 的 checks（§2.1：仅 FAIL ∧ reach）。
    const byCheck = {};
    const witnessDerivedFrom = [];
    for (const check of subjectChecks) {
      if (check.witness === undefined) continue;
      byCheck[check.id] = (byCheck[check.id] ?? 0) + 1;
      witnessDerivedFrom.push(checkKey(check));
    }
    out.push(makeFact({
      kind: 'witness-summary',
      subject,
      value: {
        total: witnessDerivedFrom.length,
        byCheck: sortedObject(byCheck),
      },
      provenance,
      derivedFrom: witnessDerivedFrom,
      state: 'present',
    }));
  }
  return sortFacts(out);
}

/**
 * 从 nop-census-v1 产物对象提取普查事实（只消费产物，不复制扫描口径）：
 * - census-count：每个 artifacts[] 条目，subject `<repo>:<kind>`，
 *   value 为产物中实际出现的 {kind, repo, count, deltaLayers, dualCount}（缺字段不补造）。
 * - census-hypothesis：每个 hypotheses[] 条目，subject `<id>`，
 *   value {verified, statement, evidence}；verified:false → state:unprovable +
 *   reason 'hypothesis-unverified'（owner doc §6 的 H6 登记），仍输出、永不阻塞。
 * - census-business：subject 'business-census'，value 为 businessCensus 常量原文；
 *   产物缺该键时 value:null + state:absent（缺失也是数据，不省略条目）。
 *
 * census 产物没有条目身份，全部 derivedFrom: []，provenance 'derived-facts:census'。
 */
export function extractFromCensus(census) {
  if (!census || typeof census !== 'object' || Array.isArray(census)) {
    throw new Error('extractFromCensus: census 必须是 nop-census-v1 产物对象');
  }
  const out = [];
  const artifacts = Array.isArray(census.artifacts) ? census.artifacts : [];
  for (const artifact of artifacts) {
    if (!artifact || typeof artifact !== 'object') throw new Error('extractFromCensus: artifact 必须是对象');
    if (typeof artifact.repo !== 'string' || !artifact.repo || typeof artifact.kind !== 'string' || !artifact.kind) {
      throw new Error('extractFromCensus: artifact 缺 repo/kind（subject 无法命名）');
    }
    const value = {};
    for (const key of ['kind', 'repo', 'count', 'deltaLayers', 'dualCount']) {
      if (artifact[key] !== undefined) value[key] = artifact[key];
    }
    out.push(makeFact({
      kind: 'census-count',
      subject: `${artifact.repo}:${artifact.kind}`,
      value,
      provenance: CENSUS_PROVENANCE,
      derivedFrom: [],
      state: 'present',
    }));
  }
  const hypotheses = Array.isArray(census.hypotheses) ? census.hypotheses : [];
  for (const hypothesis of hypotheses) {
    if (!hypothesis || typeof hypothesis.id !== 'string' || !hypothesis.id) {
      throw new Error('extractFromCensus: hypothesis 缺 id');
    }
    const value = {};
    for (const key of ['verified', 'statement', 'evidence']) {
      if (hypothesis[key] !== undefined) value[key] = hypothesis[key];
    }
    const fields = {
      kind: 'census-hypothesis',
      subject: hypothesis.id,
      value,
      provenance: CENSUS_PROVENANCE,
      derivedFrom: [],
      state: hypothesis.verified ? 'present' : 'unprovable',
    };
    if (!hypothesis.verified) fields.reason = 'hypothesis-unverified';
    out.push(makeFact(fields));
  }
  if (census.businessCensus === undefined) {
    out.push(makeFact({
      kind: 'census-business',
      subject: 'business-census',
      value: null,
      provenance: CENSUS_PROVENANCE,
      derivedFrom: [],
      state: 'absent',
    }));
  } else {
    out.push(makeFact({
      kind: 'census-business',
      subject: 'business-census',
      value: census.businessCensus,
      provenance: CENSUS_PROVENANCE,
      derivedFrom: [],
      state: 'present',
    }));
  }
  return sortFacts(out);
}

/**
 * 从 checkReferences() 的返回值提取引用闭包事实（不重扫文档树）：
 * - reference-closure：subject 'docs'，value {activeDocs, classified, unresolved}。
 * - reference-failure：每条 failure 一条，subject 取 failure 文本中 ':' 前的文件路径
 *   （无则 'unknown'），value 为 failure 原文（保留原文，不改写）。
 *
 * 全部 derivedFrom: []，provenance 'derived-facts:references'。
 */
export function extractFromReferences(result) {
  if (!result || typeof result !== 'object' || Array.isArray(result)) {
    throw new Error('extractFromReferences: result 必须是 checkReferences() 的返回值');
  }
  const failures = Array.isArray(result.failures) ? result.failures : [];
  const out = [makeFact({
    kind: 'reference-closure',
    subject: 'docs',
    value: {
      activeDocs: result.files,
      classified: result.classified,
      unresolved: failures.length,
    },
    provenance: REFERENCES_PROVENANCE,
    derivedFrom: [],
    state: 'present',
  })];
  for (const failure of failures) {
    const text = String(failure);
    const separator = text.indexOf(':');
    const subject = separator > 0 ? text.slice(0, separator) : 'unknown';
    out.push(makeFact({
      kind: 'reference-failure',
      subject,
      value: text,
      provenance: REFERENCES_PROVENANCE,
      derivedFrom: [],
      state: 'present',
    }));
  }
  return sortFacts(out);
}

/**
 * 按 id 合并多批事实：同 id 且 canonicalJson 相同即去重；同 id 不同内容抛身份碰撞
 * （§4.3：身份碰撞不得静默去重）。返回按 §4.3 排序的新数组，不修改入参。
 */
export function mergeFacts(...lists) {
  const byId = new Map();
  for (const list of lists) {
    if (!Array.isArray(list)) throw new Error('mergeFacts: 每批必须是数组');
    for (const fact of list) {
      if (!fact || typeof fact.id !== 'string' || !fact.id) {
        throw new Error('mergeFacts: 事实必须带非空 id');
      }
      const previous = byId.get(fact.id);
      if (previous === undefined) {
        byId.set(fact.id, fact);
        continue;
      }
      if (canonicalJson(previous) !== canonicalJson(fact)) {
        throw new Error(`mergeFacts: 身份碰撞 ${fact.id}（同一 id 的条目内容不同，不得静默去重）`);
      }
    }
  }
  return sortFacts([...byId.values()]);
}

/**
 * 合并任意组合的来源 {report?, census?, references?}（不接受未知 source 键），
 * 去重并排序后返回 facts 数组。
 */
export function extractFacts(sources = {}) {
  if (!sources || typeof sources !== 'object' || Array.isArray(sources)) {
    throw new Error('extractFacts: sources 必须是对象');
  }
  const allowed = ['report', 'census', 'references'];
  for (const key of Object.keys(sources)) {
    if (!allowed.includes(key)) {
      throw new Error(`extractFacts: 未知 source 键 "${key}"（允许: ${allowed.join(', ')}）`);
    }
  }
  const batches = [];
  if (sources.report !== undefined) batches.push(extractFromKnowledgeReport(sources.report));
  if (sources.census !== undefined) batches.push(extractFromCensus(sources.census));
  if (sources.references !== undefined) batches.push(extractFromReferences(sources.references));
  return mergeFacts(...batches);
}

/**
 * 用共享信封内核装配只含 facts 的合法 v1 报告（checks/signals/judgments 为空数组）。
 * facts 按 §4.3 排序，summary 派生。
 */
export function factsReport(facts, { domain = 'derived-facts' } = {}) {
  if (!Array.isArray(facts)) throw new Error('factsReport: facts 必须是数组');
  return buildKnowledgeReport({ domain, checks: [], facts, signals: [], judgments: [] });
}
