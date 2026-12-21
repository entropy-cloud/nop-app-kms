// p5-cross-project.test.mjs — P5 多目标口径的跨项目回归（G2-WI5）。
//
// 真实语料：nop-entropy _tmp 的 creditcard 试点（另一个项目的手写状态机）。
// 规则（graph-proofs）：同 (state,event) 组至少一条带守卫 → FAIL（守卫可能重叠）；
// 全部无守卫 → NOT-APPLICABLE(multi-target-no-guards)（多目标动作，不是守卫遮蔽）。
//
// 实测事实：creditcard-lifecycle 的 underReview::approve 两条迁移都带 <when>，
// 且两个守卫在语义上互补（>=650 && <0.7 vs <650 || >=0.7）——P5 仍保守 FAIL，
// 因为工具无法证明守卫不相交。这条限制记录在案，不当成模型缺陷。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseXmlLoose } from '../xml-loose.mjs';
import { exhaustiveGraphChecks } from '../graph-proofs.mjs';

const PILOT_DIR = '/Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine';

/** fsm XML -> exhaustiveGraphChecks 输入（when 可能是属性，也可能是子元素文本）。 */
function readFsm(file) {
  const root = parseXmlLoose(readFileSync(file, 'utf8'));
  const attrs = (node) => Object.fromEntries(node.attrs ?? []);
  const states = new Set();
  const edges = [];
  const rootAttrs = attrs(root);
  for (const st of root.children.filter((c) => c.tag === 'state')) {
    const sa = attrs(st);
    states.add(sa.id);
    for (const t of st.children.filter((c) => c.tag === 'transition')) {
      const ta = attrs(t);
      const whenChild = t.children.find((c) => c.tag === 'when');
      const when = ta.when ?? whenChild?.children?.map((c) => c.text ?? '').join('') ?? whenChild?.text;
      edges.push({ from: sa.id, event: ta.event ?? ta.id, target: ta.target, when });
    }
  }
  return { states, initial: rootAttrs.initial, finals: new Set(), edges };
}

const p5 = (input) => exhaustiveGraphChecks({ ...input, hasGuard: (e) => e.when !== undefined })
  .find((c) => c.id.startsWith('P5'));

test('跨项目：approval-axis 无同事件多边组 → NOT-APPLICABLE(no-shadow-candidates)', () => {
  const r = p5(readFsm(`${PILOT_DIR}/approval-axis.fsm.xml`));
  assert.equal(r.verdict, 'NOT-APPLICABLE');
  assert.equal(r.reason, 'no-shadow-candidates');
});

test('跨项目：creditcard-lifecycle 的带守卫多目标组 → FAIL，且记录保守性', () => {
  const input = readFsm(`${PILOT_DIR}/creditcard-lifecycle.validated.fsm.xml`);
  const group = input.edges.filter((e) => e.from === 'underReview' && e.event === 'approve');
  assert.equal(group.length, 2);
  assert.ok(group.every((e) => e.when !== undefined), '两条都带 <when> 守卫');
  const r = p5(input);
  assert.equal(r.verdict, 'FAIL');
  assert.match(r.message, /underReview::approve/);
});

test('全无守卫的多目标组 → NOT-APPLICABLE(multi-target-no-guards)（不是遮蔽）', () => {
  const r = p5({
    states: new Set(['A', 'B', 'C']),
    initial: 'A',
    finals: new Set(['B', 'C']),
    edges: [
      { from: 'A', event: 'go', target: 'B' },
      { from: 'A', event: 'go', target: 'C' },
    ],
  });
  assert.equal(r.verdict, 'NOT-APPLICABLE');
  assert.equal(r.reason, 'multi-target-no-guards');
});
