// coverage.mjs — 消费 analysis-denominator-v1 事实，登记 covered / model-gap，不伪造 modeled。
// 权威：docs/design/business-semantic-core.md §11.4、§11.6。

import { compareUtf8 } from './lexer.mjs';
import { GAP_DISPOSITIONS, makeEvidence } from './assemble.mjs';

export function denominatorStats(denominator) {
  if (!denominator) {
    return { total: 0, modeled: 0, gap: 0, gapEvidence: [], coveredEvidence: [] };
  }
  const dispositions = [...denominator.dispositions].sort((a, b) =>
    compareUtf8(a.surface, b.surface) ||
    compareUtf8(a.checkId, b.checkId) ||
    compareUtf8(a.id, b.id));
  const zeroGapRows = (denominator.denominator ?? []).filter((r) =>
    r.total === 0 && GAP_DISPOSITIONS.includes(r.scopeDisposition));
  const gapEvidence = [];
  const coveredEvidence = [];
  let modeled = 0;
  let gap = 0;
  for (const row of dispositions) {
    if (GAP_DISPOSITIONS.includes(row.disposition)) {
      gap++;
      gapEvidence.push(makeEvidence(row.surface, `${row.checkId}/${row.id}:${row.disposition}`, 'measured'));
    } else if (row.disposition === 'modeled') {
      modeled++;
    }
  }
  for (const row of zeroGapRows) {
    gap++;
    gapEvidence.push(makeEvidence(row.surface, `${row.checkId}/scope:${row.scopeDisposition}`, 'measured'));
  }
  if (modeled > 0) {
    coveredEvidence.push(makeEvidence('analysis-denominator-v1', `modeled=${modeled}`, 'measured'));
  }
  for (const row of dispositions) {
    if (row.disposition === 'modeled' || row.disposition === 'exempt-out-of-scope'
      || row.disposition === 'exempt-legacy' || row.disposition === 'exempt-technical') {
      coveredEvidence.push(makeEvidence(row.surface, `${row.checkId}/${row.id}:${row.disposition}`, 'measured'));
    }
  }
  return {
    total: dispositions.length,
    modeled,
    gap,
    gapEvidence,
    coveredEvidence,
  };
}

/** 收集分母缺口证据与覆盖证据；所有 modeled 计数只来自真实 dispositions 行。 */
export function coverageEvidence(denominator) {
  const stats = denominatorStats(denominator);
  return {
    gapCount: stats.gap,
    gapEvidence: stats.gapEvidence,
    coveredEvidence: stats.coveredEvidence,
    evidence: [...stats.gapEvidence, ...stats.coveredEvidence],
    summary: {
      denominatorTotal: stats.total,
      denominatorModeled: stats.modeled,
      denominatorGap: stats.gap,
    },
  };
}

/** 目标态约束集中 coverage-disposition 的处置缺口证据。 */
export function dispositionGapEvidence(constraintRows) {
  const evidence = [];
  for (const row of constraintRows) {
    if (row.disposition !== undefined && GAP_DISPOSITIONS.includes(row.disposition)) {
      evidence.push(makeEvidence('semantic-assembly', `${row.id}:${row.disposition}`, 'measured'));
    }
  }
  return evidence;
}

export default coverageEvidence;
