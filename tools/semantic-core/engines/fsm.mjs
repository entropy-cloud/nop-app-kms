// engines/fsm.mjs — 受控委托适配器：lifecycle-claim → 最小 XDSL data → fsm-lib/semantics step()。
// 权威：docs/design/business-semantic-core.md §8.5；语义权威 docs/design/fsm-proof-toolchain.md §3–§4。

import { normalizeModel, step } from '../../fsm-lib/semantics.mjs';
import { parseCanonicalIR, assertEngine, makeVerdict, makeWitness, rowForConstraint, buildVerdictReport } from '../verdict.mjs';

export const ENGINE = 'fsm';

/** 确定性投影：由单条 lifecycle-claim 规范 IR 构造最小受控 XDSL data。 */
export function projectLifecycleToXdsl(ir) {
  const s = ir.structural;
  const enumName = s.stateField;
  const fromMember = s.from.startsWith(`${enumName}.`) ? s.from.slice(enumName.length + 1) : s.from;
  const toMember = s.to.startsWith(`${enumName}.`) ? s.to.slice(enumName.length + 1) : s.to;
  const state = {};
  state[fromMember] = { stateValue: s.from, initial: true, transition: [{ id: ir.id, event: s.claim, target: toMember }] };
  state[toMember] = { stateValue: s.to, final: true };
  return {
    stateValueType: 'STRING',
    ignoreUnknownTransition: false,
    state,
  };
}

function mapStepResult(result, { fromVal, toVal, claim, row, ir, context }) {
  const assumptions = ['minimal projected single-claim XDSL model without guards or composite states'];
  if (result.kind === 'transition' && result.to === toVal) {
    return rowForConstraint(row, makeVerdict(ENGINE, 'proved', { approx: 'exact', assumptions }));
  }
  if (result.kind === 'transition' || result.kind === 'ignored' || result.kind === 'error:no-transition-for-event') {
    const xdslData = projectLifecycleToXdsl(ir);
    const witness = makeWitness({
      engine: ENGINE,
      constraintId: row.id,
      exprHash: row.exprHash,
      model: { stateValue: fromVal, event: claim, expectedTo: toVal, xdslData },
      trace: [result],
    });
    return rowForConstraint(row, makeVerdict(ENGINE, 'violated', {
      witness,
      approx: 'exact',
      assumptions,
      replayContext: context,
    }));
  }
  const reason = result.kind === 'error:undefined-state' ? 'undefined-state'
    : result.kind === 'error:unknown-state-value' ? 'unknown-state-value'
      : result.kind === 'guard-error' ? 'guard-error' : 'non-projectable';
  return rowForConstraint(row, makeVerdict(ENGINE, 'unprovable', { reason }));
}

export function solveFsm({ input, constraints = [], options = {} }) {
  assertEngine(ENGINE);
  const context = { input, constraints, options };
  const rows = constraints.map((row) => {
    const ir = parseCanonicalIR(row);
    if (row.kind !== 'lifecycle-claim') {
      return rowForConstraint(row, makeVerdict(ENGINE, 'skipped', { reason: 'non-projectable' }));
    }
    const s = ir.structural;
    const xdslData = projectLifecycleToXdsl(ir);
    const model = normalizeModel(xdslData);
    const result = step(model, s.from, s.claim, {});
    return mapStepResult(result, { fromVal: s.from, toVal: s.to, claim: s.claim, row, ir, context });
  });
  return buildVerdictReport({ input, engine: ENGINE, rows, irRows: constraints, options });
}

export default solveFsm;
