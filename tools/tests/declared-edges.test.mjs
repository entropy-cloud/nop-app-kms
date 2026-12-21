// declared-edges.test.mjs — 可移植的声明边/可达性规则（G2-WI3）。
//
// 真实语料：
//   - erp 生成的 ErpApsOperationOrderStateMachine（D 驱动模型；transitions() 另声明 DRAFT->PLANNED）。
//   - nop-entropy _tmp 的 creditcard 试点（跨项目语料；没有 transitions() 元数据，只跑可达性）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { parseXmlLoose } from '../xml-loose.mjs';
import {
  declaredOnlyStates,
  mergeDeclaredEdges,
  reachableFrom,
  unreachableStates,
} from '../declared-edges.mjs';

const ERP = '/Volumes/data2/app/nop-app-erp';
const ENTROPY_PILOT = '/Volumes/data2/app/nop-entropy/_tmp/creditcard-statemachine/approval-axis.fsm.xml';

/** 从 fsm XML 取 { states, initial, edges }。 */
function readFsm(file) {
  const root = parseXmlLoose(readFileSync(file, 'utf8'));
  const attrsOf = (node) => Object.fromEntries(node.attrs ?? []);
  const states = new Set();
  const edges = [];
  const initial = attrsOf(root).initial;
  for (const st of root.children.filter((c) => c.tag === 'state')) {
    const sa = attrsOf(st);
    states.add(sa.id);
    for (const t of st.children.filter((c) => c.tag === 'transition')) {
      const ta = attrsOf(t);
      edges.push({ event: ta.event ?? ta.id, from: sa.id, to: ta.target });
    }
  }
  return { states, initial, edges };
}

test('mergeDeclaredEdges：去重合并并单独计数新增', () => {
  const edges = [{ event: 'a', from: 'S', to: 'T' }];
  const declared = [
    { event: 'a', from: 'S', to: 'T' }, // duplicate
    { event: 'plan', from: 'S', to: 'P' },
  ];
  const { edges: merged, added } = mergeDeclaredEdges(edges, declared);
  assert.equal(merged.length, 2);
  assert.deepEqual(added, [{ event: 'plan', from: 'S', to: 'P' }]);
  assert.equal(edges.length, 1, '入参不被修改');
});

test('reachableFrom / unreachableStates：从 initial 出发的基本图', () => {
  const edges = [{ from: 'A', to: 'B' }, { from: 'B', to: 'C' }];
  assert.deepEqual([...reachableFrom('A', edges)].sort(), ['A', 'B', 'C']);
  assert.deepEqual(unreachableStates(['A', 'B', 'C', 'D'], 'A', edges), ['D']);
  assert.deepEqual(unreachableStates(['A'], 'A', []), []);
});

test('declaredOnlyStates：不可达且不被声明边引用', () => {
  const edges = [{ from: 'A', to: 'B' }];
  const declared = [{ from: 'X', to: 'Y' }];
  assert.deepEqual(declaredOnlyStates(['A', 'B', 'X', 'Y', 'Z'], 'A', edges, declared), ['Z']);
});

test('真实 erp 模型：并集后的模型可达性稳定，重复声明不新增边', () => {
  const { states, initial, edges } = readFsm(`${ERP}/state-machines/generated/ErpApsOperationOrderStateMachine.fsm.xml`);
  const once = unreachableStates(states, initial, edges);
  const twice = unreachableStates(states, initial, edges);
  assert.deepEqual(once, twice);
  // 已经把声明边并进来的模型再并一次：去重，不新增。
  const { added } = mergeDeclaredEdges(edges, edges);
  assert.equal(added.length, 0);
});

test('跨项目语料（nop-entropy creditcard 试点）：可达性规则可运行且确定', () => {
  const { states, initial, edges } = readFsm(ENTROPY_PILOT);
  assert.ok(states.size > 0 && initial);
  const once = unreachableStates(states, initial, edges);
  const twice = unreachableStates(states, initial, edges);
  assert.deepEqual(once, twice);
  // 该语料没有 transitions() 元数据，union 无东西可并（记录这一限制）
  const { added } = mergeDeclaredEdges(edges, []);
  assert.equal(added.length, 0);
});
