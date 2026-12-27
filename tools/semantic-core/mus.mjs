// mus.mjs — 装配后 violated 约束的确定性删除式最小化冲突集与 WI4 witness 独立重放。
// 权威：docs/design/business-semantic-core.md §8.2、§11.3。

import { compareUtf8, fail } from './lexer.mjs';
import {
  solve,
  WITNESS_KEYS,
  replayWitness,
  VerdictError,
} from './verdict.mjs';

export const MUS_ENGINE = 'enum';

function assertWitnessShape(witness) {
  if (!witness || typeof witness !== 'object' || Array.isArray(witness)) {
    throw new VerdictError('E_WITNESS_REPLAY', 'MUS witness must be an object');
  }
  const keys = Object.keys(witness).sort(compareUtf8);
  const expected = WITNESS_KEYS.filter((k) => k !== 'trace' || witness.trace !== undefined).sort(compareUtf8);
  if (compareUtf8(keys.join(','), expected.join(',')) !== 0) {
    throw new VerdictError('E_WITNESS_REPLAY', `MUS witness closed-key violation: ${keys.join(', ')}`);
  }
}

function replayableViolation(engineReport, context) {
  if (engineReport.verdict !== 'violated') return null;
  for (const row of engineReport.constraints) {
    if (row.verdict !== 'violated') continue;
    assertWitnessShape(row.witness);
    replayWitness(row.witness, context);
    return row.witness;
  }
  throw new VerdictError('E_WITNESS_REPLAY', 'violated report carries no replayable witness');
}

/**
 * 确定性删除式 MUS：按约束 id 升序逐条试删，仅当删后仍 violated 且 witness 可独立重放才判为冗余。
 * 返回 { musIds, musRows, witness, replayable: true, steps }。
 */
export function computeMus({ input, constraints, options = {} }) {
  const sorted = [...constraints].sort((a, b) => compareUtf8(a.id, b.id));
  const context = { input, constraints: sorted, options };
  const initial = solve(MUS_ENGINE, { input, constraints: sorted, options });
  const initialWitness = replayableViolation(initial, context);
  if (!initialWitness) {
    return { musIds: [], musRows: [], witness: null, replayable: false, steps: 0 };
  }
  let current = initial.constraints.filter((r) => r.verdict === 'violated').map((r) => r.id).sort(compareUtf8);
  if (current.length === 0) {
    fail('E_WITNESS_REPLAY', 'MUS', 'violated aggregation without violated constraint rows');
  }
  let steps = 0;
  for (const id of [...current]) {
    steps++;
    const trialIds = current.filter((x) => x !== id);
    const trialRows = sorted.filter((c) => trialIds.includes(c.id));
    const trial = solve(MUS_ENGINE, { input, constraints: trialRows, options });
    if (replayableViolation(trial, { input, constraints: trialRows, options })) {
      current = trialIds;
    }
  }
  const musRows = sorted.filter((c) => current.includes(c.id));
  const finalReport = solve(MUS_ENGINE, { input, constraints: musRows, options });
  const witness = replayableViolation(finalReport, { input, constraints: musRows, options });
  if (!witness) {
    fail('E_WITNESS_REPLAY', 'MUS', 'MUS deletion sequence lost the violated verdict');
  }
  // 最小性复核：删除任一成员后均不再得到可重放的 violated。
  for (const id of current) {
    const minus = musRows.filter((c) => c.id !== id);
    const reduced = solve(MUS_ENGINE, { input, constraints: minus, options });
    if (reduced.verdict === 'violated') {
      fail('E_WITNESS_REPLAY', 'MUS', `deletion-minimality violated for ${id}`);
    }
  }
  return { musIds: current, musRows, witness, replayable: true, steps };
}

export default computeMus;
