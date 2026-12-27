// change.mjs — semantic-assembly-input-v1 变更差与六态优先序判定。
// 权威：docs/design/business-semantic-core.md §11.1、§11.5。

import { canonicalJson, compareUtf8, fail } from './lexer.mjs';
import { parseCanonicalIR } from './verdict.mjs';
import { makeEvidence } from './assemble.mjs';
import { coverageEvidence, dispositionGapEvidence } from './coverage.mjs';

export const SIX_STATES = Object.freeze([
  'model-gap', 'contradiction', 'covered', 'compatible-with-switch', 'narrowing', 'incompatible',
]);

function identity(row) {
  if (row.canonicalIR) {
    const ir = parseCanonicalIR(row);
    return canonicalJson({
      exprHash: row.exprHash,
      kind: row.kind,
      subject: row.subject,
      structural: ir.structural,
    });
  }
  // 原始输入约束：按声明结构与表达式比较（无规范 IR 时）。
  const { id: _id, ...rest } = row;
  return canonicalJson(rest);
}

/** 按 exprHash 与 structural 计算 removed/added/changed 约束集合，各组按 id 升序。 */
export function diffConstraints(beforeConstraints, afterConstraints) {
  const before = new Map(beforeConstraints.map((c) => [c.id, c]));
  const after = new Map(afterConstraints.map((c) => [c.id, c]));
  const removed = [];
  const added = [];
  const changed = [];
  for (const id of [...before.keys()].sort(compareUtf8)) {
    if (!after.has(id)) {
      const c = before.get(id);
      removed.push({ id, kind: c.kind, subject: c.subject, exprHash: c.exprHash });
    } else if (identity(before.get(id)) !== identity(after.get(id))) {
      const c = before.get(id);
      const a = after.get(id);
      changed.push({
        id, kind: a.kind, subject: a.subject,
        beforeExprHash: c.exprHash, afterExprHash: a.exprHash,
      });
    }
  }
  for (const id of [...after.keys()].sort(compareUtf8)) {
    if (!before.has(id)) {
      const c = after.get(id);
      added.push({ id, kind: c.kind, subject: c.subject, exprHash: c.exprHash });
    }
  }
  return { removed, added, changed };
}

export function isSwitchField(fieldName, doc) {
  const ty = doc.fields[fieldName];
  if (ty === 'boolean') return true;
  return Object.prototype.hasOwnProperty.call(doc.enums, ty);
}

/**
 * 按固定优先序 model-gap → contradiction → covered → compatible-with-switch → narrowing → incompatible
 * 取首个命中态；每项附 evidence 与封闭 reason。
 */
export function determineStatus({ diff, targetDoc, targetRows, afterVerdict, denominator, mus, evidence }) {
  const cov = coverageEvidence(denominator);
  const gapDispositions = dispositionGapEvidence(targetRows);
  const incompleteRows = targetRows.filter((r) => r.verdict === 'unprovable' || r.verdict === 'skipped');
  const gapReasons = [...new Set(incompleteRows.map((r) => r.reason).filter(Boolean))].sort(compareUtf8);

  // 1. model-gap
  if (cov.gapCount > 0 || gapDispositions.length > 0 || incompleteRows.length > 0) {
    return {
      status: 'model-gap',
      reasons: gapReasons.length ? gapReasons : (cov.gapCount > 0 || gapDispositions.length > 0 ? ['approx-only'] : []),
      evidence: [
        ...cov.gapEvidence,
        ...gapDispositions,
        ...incompleteRows.map((r) => makeEvidence('semantic-assembly', `${r.id}:${r.verdict}`, 'measured')),
      ],
    };
  }

  // 2. contradiction
  if (afterVerdict === 'violated') {
    if (!mus?.replayable || !mus.witness) {
      fail('E_WITNESS_REPLAY', 'status/contradiction', 'contradiction requires a replayable MUS witness');
    }
    return {
      status: 'contradiction',
      reasons: [],
      evidence: [
        makeEvidence('semantic-mus', `${mus.musIds.join(',')}:${mus.witness.exprHash}`, 'proved'),
        ...cov.coveredEvidence,
      ],
    };
  }

  // 3. covered
  if (diff.removed.length === 0 && diff.added.length === 0 && diff.changed.length === 0
    && afterVerdict === 'proved') {
    return {
      status: 'covered',
      reasons: [],
      evidence: [
        ...cov.coveredEvidence,
        makeEvidence('semantic-assembly', 'diff=empty', 'measured'),
        makeEvidence('semantic-assembly', `assembled=${targetRows.length}:proved`, 'proved'),
      ],
    };
  }

  const onlyAdditive = diff.removed.length === 0 && diff.changed.length === 0 && diff.added.length > 0;
  const allSwitchGuarded = onlyAdditive && diff.added.every((a) => {
    const row = targetRows.find((r) => r.id === a.id);
    return row && row.switchFields && row.switchFields.length > 0;
  });

  // 4. compatible-with-switch
  if (allSwitchGuarded && afterVerdict === 'proved') {
    const switches = [...new Set(diff.added.flatMap((a) => {
      const row = targetRows.find((r) => r.id === a.id);
      return row?.switchFields ?? [];
    }))].sort(compareUtf8);
    return {
      status: 'compatible-with-switch',
      reasons: [],
      evidence: [
        ...cov.coveredEvidence,
        ...switches.map((f) => makeEvidence('semantic-change', `switch:${f}`, 'proved')),
        ...diff.added.map((a) => makeEvidence('semantic-change', `added:${a.id}`, 'proved')),
      ],
    };
  }

  // 5. narrowing
  if (onlyAdditive && afterVerdict === 'proved') {
    return {
      status: 'narrowing',
      reasons: [],
      evidence: [
        ...cov.coveredEvidence,
        makeEvidence('semantic-change', 'monotone-strengthening', 'proved'),
        ...diff.added.map((a) => makeEvidence('semantic-change', `added:${a.id}`, 'proved')),
      ],
    };
  }

  // 6. incompatible
  return {
    status: 'incompatible',
    reasons: [],
    evidence: [
      ...cov.coveredEvidence,
      ...diff.removed.map((r) => makeEvidence('semantic-change', `removed:${r.id}`, 'measured')),
      ...diff.changed.map((c) => makeEvidence('semantic-change', `changed:${c.id}:${c.beforeExprHash}->${c.afterExprHash}`, 'measured')),
      makeEvidence('semantic-assembly', `assembled=${targetRows.length}:${afterVerdict}`, 'proved'),
    ],
  };
}

export function annotateSwitchFields(rows, doc) {
  return rows.map((r) => {
    const out = { ...r };
    if (doc) {
      // 仅标注待判定行为的行；switchFields 仅用于判定，不进入报告行键集。
      out.switchFields = (r.referencedFields ?? []).filter((f) => isSwitchField(f, doc)).sort(compareUtf8);
    }
    return out;
  });
}

export default determineStatus;
