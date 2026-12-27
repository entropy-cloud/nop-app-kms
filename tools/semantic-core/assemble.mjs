// assemble.mjs — semantic-assembly-input-v1 装载、presence condition 全称化与装配。
// 权威：docs/design/business-semantic-core.md §11.1–§11.2。
// 纯数据解释规范 AST；无宿主求值构造、无时钟、无环境变量。

import fs from 'node:fs';
import { SemanticError, canonicalJson, compareUtf8, sha256, fail } from './lexer.mjs';
import { parseExpression } from './parser.mjs';
import { inferType } from './types.mjs';
import { validateInput, serializeReport } from './validate.mjs';
import { sortConstraints } from './ir.mjs';
import {
  candidateDomain,
  enumerateAssignments,
  referencedFields,
  evalCanonicalBoolean,
  VERDICT_ROW_KEYS,
  REASONS,
  replayWitness,
} from './verdict.mjs';
import {
  SCHEMA as DENOMINATOR_SCHEMA,
  REPORT_TOP_KEYS as DENOMINATOR_TOP_KEYS,
  DENOMINATOR_KEYS,
  DISPOSITION_KEYS,
  DISPOSITIONS,
  assertClosedKeys as assertDenominatorClosedKeys,
  assertDisposition,
  assertConservation,
} from '../analysis-denominator.mjs';

export const ASSEMBLY_SCHEMA = 'semantic-assembly-input-v1';
export const ASSEMBLY_TOP_KEYS = Object.freeze(['schema', 'base', 'variants', 'change', 'denominator']);
export const VARIANT_KEYS = Object.freeze(['id', 'presenceCondition', 'constraints']);
export const CHANGE_KEYS = Object.freeze(['before', 'after']);
export const ANALYSIS_SCHEMA = 'semantic-analysis-v1';
export const ANALYSIS_TOP_KEYS = Object.freeze([
  'schema', 'runId', 'command', 'verdict', 'status', 'evidence', 'reasons', 'constraints', 'summary',
]);
export const EVIDENCE_KEYS = Object.freeze(['surface', 'ref', 'epistemic']);
export const EPISTEMIC_CLASSES = Object.freeze(['proved', 'measured', 'heuristic', 'judged']);
export const ANALYSIS_STATUS = Object.freeze([
  'n/a', 'model-gap', 'contradiction', 'covered', 'compatible-with-switch', 'narrowing', 'incompatible',
]);
export const ANALYSIS_COMMANDS = Object.freeze(['assemble', 'coverage', 'analyze-change']);
export const ANALYSIS_SUMMARY_KEYS = Object.freeze([
  'total', 'proved', 'violated', 'unprovable', 'skipped',
  'witnessCount', 'musSize', 'conditional',
  'removed', 'added', 'changed',
  'denominatorTotal', 'denominatorModeled', 'denominatorGap',
]);
export const GAP_DISPOSITIONS = Object.freeze(['unknown', 'unmodeled', 'future']);

export function assertClosed(value, keys, path) {
  if (!value || typeof value !== 'object' || Array.isArray(value)) {
    fail('E_SCHEMA', path, 'expected object');
  }
  const allowed = new Set(keys);
  const extra = Object.keys(value).filter((k) => !allowed.has(k)).sort(compareUtf8);
  if (extra.length) fail('E_SCHEMA', path, `closed-key violation: ${extra.join(', ')}`);
  return value;
}

export function assertNonEmpty(value, path) {
  if (typeof value !== 'string' || !value) fail('E_STRUCTURE', path, 'expected non-empty string');
  return value;
}

function assertSemanticInput(doc, path) {
  const validation = validateInput(doc);
  if (!validation.valid) {
    fail('E_SCHEMA', path, `invalid ${doc?.schema ?? 'semantic-input-v1'} (${validation.summary.errorCount} errors): ${validation.errors[0].message}`);
  }
  return validation;
}

/** 校验 analysis-denominator-v1 报告（内联或路径），不写任何文件。 */
export function loadDenominator(denominator) {
  let doc;
  if (typeof denominator === 'string') {
    if (!fs.existsSync(denominator) || !fs.statSync(denominator).isFile()) {
      fail('E_SCHEMA', 'denominator', `missing required denominator report: ${denominator}`);
    }
    try {
      doc = JSON.parse(fs.readFileSync(denominator, 'utf8'));
    } catch (e) {
      fail('E_SCHEMA', 'denominator', `invalid JSON denominator report: ${e.message}`);
    }
  } else {
    doc = denominator;
  }
  try {
    assertDenominatorClosedKeys(doc, DENOMINATOR_TOP_KEYS, 'denominator');
    if (doc.schema !== DENOMINATOR_SCHEMA) {
      fail('E_SCHEMA', 'denominator.schema', `schema must be "${DENOMINATOR_SCHEMA}"`);
    }
    if (!Array.isArray(doc.denominator) || !Array.isArray(doc.dispositions)) {
      fail('E_SCHEMA', 'denominator', 'denominator[] and dispositions[] are required');
    }
    for (const row of doc.denominator) {
      assertDenominatorClosedKeys(row, DENOMINATOR_KEYS, 'denominator.denominator[]');
      assertDisposition(row.scopeDisposition, 'denominator.denominator[].scopeDisposition');
      assertConservation(row);
    }
    for (const row of doc.dispositions) {
      assertDenominatorClosedKeys(row, DISPOSITION_KEYS, 'denominator.dispositions[]');
      assertDisposition(row.disposition, 'denominator.dispositions[].disposition');
    }
  } catch (e) {
    if (e instanceof SemanticError) throw e;
    fail('E_SCHEMA', 'denominator', e.message);
  }
  return doc;
}

/** 装载并全量校验 semantic-assembly-input-v1 文档。 */
export function loadAssemblyInput(input) {
  assertClosed(input, ASSEMBLY_TOP_KEYS, '$');
  if (input.schema !== ASSEMBLY_SCHEMA) {
    fail('E_SCHEMA', '$.schema', `schema must be "${ASSEMBLY_SCHEMA}"`);
  }
  const baseValidation = assertSemanticInput(input.base, 'base');
  const ids = new Set(baseValidation.constraints.map((c) => c.id));

  const variants = [];
  if (input.variants !== undefined) {
    if (!Array.isArray(input.variants)) fail('E_SCHEMA', 'variants', 'variants must be an array');
    const variantIds = new Set();
    for (let i = 0; i < input.variants.length; i++) {
      const p = `variants[${i}]`;
      const v = assertClosed(input.variants[i], VARIANT_KEYS, p);
      assertNonEmpty(v.id, `${p}.id`);
      if (variantIds.has(v.id)) fail('E_DUPLICATE_DEFINITION', `${p}.id`, `duplicate variant id "${v.id}"`);
      variantIds.add(v.id);
      if (typeof v.presenceCondition !== 'string') {
        fail('E_SCHEMA', `${p}.presenceCondition`, 'presenceCondition must be a string');
      }
      const ast = parseExpression(v.presenceCondition, `${p}.presenceCondition`);
      const { node: conditionAst, ty } = inferType(ast, {
        fields: input.base.fields,
        enums: input.base.enums,
      }, `${p}.presenceCondition`);
      if (ty !== 'boolean') {
        fail('E_TYPE_MISMATCH', `${p}.presenceCondition`, `presenceCondition must be boolean, got ${ty}`);
      }
      if (!Array.isArray(v.constraints)) fail('E_SCHEMA', `${p}.constraints`, 'constraints must be an array');
      const declDoc = {
        schema: 'semantic-input-v1',
        enums: input.base.enums,
        fields: input.base.fields,
        constraints: v.constraints,
      };
      const validation = assertSemanticInput(declDoc, `${p}.constraints`);
      for (const c of validation.constraints) {
        if (ids.has(c.id)) fail('E_DUPLICATE_DEFINITION', `${p}.constraints`, `duplicate constraint id "${c.id}"`);
        ids.add(c.id);
      }
      variants.push({ id: v.id, path: p, conditionAst, validation });
    }
    variants.sort((a, b) => compareUtf8(a.id, b.id));
  }

  let change = null;
  if (input.change !== undefined) {
    assertClosed(input.change, CHANGE_KEYS, 'change');
    const beforeValidation = assertSemanticInput(input.change.before, 'change.before');
    const afterValidation = assertSemanticInput(input.change.after, 'change.after');
    change = { before: input.change.before, after: input.change.after, beforeValidation, afterValidation };
  }

  const denominator = input.denominator !== undefined ? loadDenominator(input.denominator) : null;
  return { input, runId: `sa-${sha256(canonicalJson(input)).slice(0, 16)}`, baseValidation, variants, change, denominator };
}

/**
 * 全称量化 presence condition：在封闭有限候选域上枚举所有赋值。
 * 仅全部赋值为 true 才返回 universal=true；空域或超上界一律保守返回 false，绝不升格。
 */
export function quantifyPresenceCondition(conditionAst, doc, constraints, options = {}) {
  const maxValuesPerField = options.maxValuesPerField ?? 4;
  const maxModels = options.maxModels ?? 1024;
  const maxDomainProduct = options.maxDomainProduct ?? 1024;
  const domain = candidateDomain(doc, constraints, { maxValuesPerField });
  const refs = referencedFields(conditionAst);
  for (const f of refs) {
    if (!Object.prototype.hasOwnProperty.call(domain, f) || domain[f].length === 0) {
      return { universal: false, reason: 'empty-domain', assignments: 0, counterModel: null };
    }
  }
  const res = enumerateAssignments(domain, refs, { maxModels, maxDomainProduct });
  if (res.emptyDomain) return { universal: false, reason: 'empty-domain', assignments: 0, counterModel: null };
  if (res.exceeded) return { universal: false, reason: 'bound-exceeded', assignments: 0, counterModel: null };
  for (const env of res.assignments) {
    if (!evalCanonicalBoolean(conditionAst, env)) {
      return { universal: false, reason: 'not-universal', assignments: res.assignments.length, counterModel: env };
    }
  }
  return { universal: true, reason: null, assignments: res.assignments.length, counterModel: null };
}

/**
 * 装配 base + 变体：仅全称 presence condition 的变体约束进入无条件装配集。
 * 条件约束保留在 conditionalRows 中以 skipped(non-projectable) 呈现，不升格为 proved。
 */
export function assembleConstraints(doc, validation, variants, options = {}) {
  const universalVariants = [];
  const conditionalVariants = [];
  const unconditionalRows = [...validation.constraints];
  const conditionalRows = [];
  const allConstraintRows = [...validation.constraints];

  for (const variant of variants) {
    allConstraintRows.push(...variant.validation.constraints);
  }
  // 候选字面量域取声明域 + 全部约束字面量，保证量化覆盖所有出现的字面量。
  const literalSource = sortConstraints(allConstraintRows);
  for (const variant of variants) {
    const quantified = quantifyPresenceCondition(variant.conditionAst, doc, literalSource, options);
    const record = { id: variant.id, quantified, constraintIds: variant.validation.constraints.map((c) => c.id) };
    if (quantified.universal) {
      universalVariants.push(record);
      unconditionalRows.push(...variant.validation.constraints);
    } else {
      conditionalVariants.push(record);
      for (const row of variant.validation.constraints) {
        conditionalRows.push({
          id: row.id,
          kind: row.kind,
          subject: row.subject,
          exprHash: row.exprHash,
          verdict: 'skipped',
          reason: 'non-projectable',
        });
      }
    }
  }
  return {
    rows: sortConstraints(conditionalRows.concat(unconditionalRows.map((r) => ({ ...r })))),
    unconditionalRows: sortConstraints(unconditionalRows),
    conditionalRows: sortConstraints(conditionalRows),
    universalVariants,
    conditionalVariants,
  };
}

export function summarizeRows(rows) {
  const s = {
    total: rows.length, proved: 0, violated: 0, unprovable: 0, skipped: 0, witnessCount: 0,
  };
  for (const r of rows) {
    if (!Object.prototype.hasOwnProperty.call(s, r.verdict)) {
      fail('E_SCHEMA', 'constraints', `illegal verdict "${String(r.verdict)}"`);
    }
    s[r.verdict]++;
    if (r.witness !== undefined) s.witnessCount++;
  }
  return s;
}

export function sortEvidence(items) {
  return [...items].sort((a, b) =>
    compareUtf8(a.surface, b.surface) ||
    compareUtf8(a.ref, b.ref) ||
    compareUtf8(a.epistemic, b.epistemic));
}

export function evidenceKey(e) {
  return canonicalJson([e.surface, e.ref, e.epistemic]);
}

export function makeEvidence(surface, ref, epistemic) {
  if (!EPISTEMIC_CLASSES.includes(epistemic)) {
    fail('E_SCHEMA', 'evidence', `illegal epistemic class "${String(epistemic)}"`);
  }
  return { surface, ref, epistemic };
}

/** 按 §8.1 聚合优先序从行集导出 verdict 与 reasons。 */
export function aggregateVerdict(rows, fallbackReason = 'no-projectable-input') {
  const counts = summarizeRows(rows);
  let verdict = 'skipped';
  let reason;
  if (counts.violated > 0) {
    verdict = 'violated';
  } else if (rows.length > 0 && counts.proved === rows.length) {
    verdict = 'proved';
  } else if (counts.unprovable > 0) {
    verdict = 'unprovable';
    reason = rows.find((r) => r.verdict === 'unprovable')?.reason;
  } else {
    verdict = 'skipped';
    reason = rows.find((r) => r.verdict === 'skipped')?.reason ?? fallbackReason;
  }
  const reasons = [...new Set([
    ...rows.map((r) => r.reason).filter((r) => r !== undefined),
    ...(reason ? [reason] : []),
  ])].sort(compareUtf8);
  return { verdict, reasons };
}

/** 构造 semantic-analysis-v1 报告并做封闭键、排序与 witness 独立重放自检。 */
export function buildAnalysisReport({ runId, command, status, rows, evidence, summary, replayInput, replayConstraints }) {
  if (!ANALYSIS_COMMANDS.includes(command)) fail('E_SCHEMA', 'command', `illegal command "${String(command)}"`);
  if (!ANALYSIS_STATUS.includes(status)) fail('E_SCHEMA', 'status', `illegal status "${String(status)}"`);
  const sortedRows = [...rows].map((r) => {
    const { referencedFields: _refs, switchFields: _switch, ...pub } = r;
    const extra = Object.keys(pub).filter((k) => !VERDICT_ROW_KEYS.includes(k)).sort(compareUtf8);
    if (extra.length) fail('E_SCHEMA', `constraints/${r.id}`, `closed-key violation: ${extra.join(', ')}`);
    return pub;
  }).sort((a, b) => compareUtf8(a.id, b.id) || compareUtf8(a.exprHash, b.exprHash));
  const { verdict, reasons } = aggregateVerdict(sortedRows);
  for (const reason of reasons) {
    if (!REASONS.includes(reason)) fail('E_SCHEMA', 'reasons', `illegal reason "${String(reason)}"`);
  }
  for (const item of evidence) assertClosed(item, EVIDENCE_KEYS, 'evidence[]');
  const seenEvidence = new Set();
  const sortedEvidence = sortEvidence(evidence).filter((e) => {
    const key = canonicalJson(e);
    if (seenEvidence.has(key)) return false;
    seenEvidence.add(key);
    return true;
  });
  const mergedSummary = { ...summary, ...summarizeRows(sortedRows) };
  const orderedSummary = Object.fromEntries(ANALYSIS_SUMMARY_KEYS.map((k) => [k, mergedSummary[k] ?? 0]));
  const report = {
    schema: ANALYSIS_SCHEMA,
    runId,
    command,
    verdict,
    status,
    evidence: sortedEvidence,
    reasons,
    constraints: sortedRows,
    summary: orderedSummary,
  };
  assertClosed(report, ANALYSIS_TOP_KEYS, 'report');
  if (replayInput) {
    for (const row of sortedRows) {
      if (row.witness) replayWitness(row.witness, { input: replayInput, constraints: replayConstraints });
    }
  }
  return report;
}

export function serializeAnalysisReport(report) {
  return serializeReport(report);
}

export function analysisSummaryLine(report) {
  return `${report.schema} ${report.runId} command=${report.command} verdict=${report.verdict} status=${report.status} violated=${report.summary.violated} musSize=${report.summary.musSize}`;
}
