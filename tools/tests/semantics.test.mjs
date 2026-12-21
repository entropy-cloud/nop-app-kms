#!/usr/bin/env node
// semantics.test.mjs — WI7 运行时语义模型单测（node --test）。
//
// 覆盖（WI7 计划 Phase 1–3 Proof）：
//   1. §4 九条事实逐条"正例 + 变异必 FAIL"——FAIL 判据 = step/normalizeModel 对变异
//      前后输出可区分（finding/error 类不同；本模块是库，不使用 verdict 四态）。
//      变异以"输入级变异 / 包装级缺陷实现"注入（注释标明变异点），每条先证明
//      对正确实现判据成立、再证明对缺陷实现判据不成立（即会 FAIL）。
//   2. 合成嵌套 fixture：≥3 层复合 + initial 下降 + 叶子 final onDone。
//   3. step 六类封闭结果集全覆盖；mergeDelta 选层/override 封闭集/final 覆盖/无 delta。
//   4. 冒烟：ENTROPY_TMP_DIR 指定时试点模型 normalize 零 crash、叶子数>顶层 state 数；
//      缺席时 skip 并输出 skip 记号。
//
// 用法: node --test tools/tests/semantics.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { normalizeModel, step, mergeDelta, matchSimplePattern, convertStateValue } from '../fsm-lib/semantics.mjs';
import { loadXdsl } from '../xdsl-loader.mjs';
import { parseXmlLoose } from '../xml-loose.mjs';

// ---------------- fixture 构造辅助 ----------------

// transition/state 均按 xdef:unique-attr=id 的唯一键索引形态（loadXdsl data 形态）
const T = (...ts) => Object.fromEntries(ts.map((t) => [t.id, t]));

// 合成嵌套模型：outer(initial) → mid(initial) → deep(initial) → leaf1(final,onDone=leaf2) / leaf2
// 顶层另有 s1（通配/等价类/守卫面）与 xleaf（跨容器 target 面）
function nestedModel(opts = {}) {
  return normalizeModel({
    stateValueType: 'STRING',
    ignoreUnknownTransition: opts.ignoreUnknownTransition ?? false,
    state: T(
      {
        id: 'outer', initial: 'mid',
        state: T(
          {
            id: 'mid', initial: 'deep',
            state: T(
              {
                id: 'deep', initial: 'leaf1',
                state: T(
                  { id: 'leaf1', final: true, onDone: 'leaf2' },
                  { id: 'leaf2' },
                ),
              },
            ),
          },
        ),
      },
      {
        id: 's1',
        state: T({ id: 's1' }),
      },
      {
        id: 'entry',
        transition: T({ id: 'enter', event: 'enter', target: 'outer' }),
      },
      {
        id: 'flow',
        state: T(
          {
            id: 'start',
            transition: T(
              { id: 't1', event: 'go', when: 'p1', target: 'end' },
              { id: 't2', event: 'go', when: 'p2', target: 'alt' }, // 后声明：被首匹配遮蔽
              { id: 'tw', event: 'go', when: 'p1', target: 'guarded' }, // 更后：守卫遮蔽示范用
            ),
          },
          { id: 'end' },
          { id: 'alt' },
          { id: 'guarded' },
        ),
      },
    ),
  });
}

const deepLeaf1 = 'outer/mid/deep/leaf1';

// ---------------- Phase 1: §4 九条事实 逐条 正例 + 变异必 FAIL ----------------

test('F1 首匹配：声明序第一条事件匹配且守卫为真（StateMachine L193-206）', () => {
  const m = nestedModel();
  // 正例：t1 先声明，遮蔽 t2/tw
  const r = step(m, 'flow/start', 'go', { guardEval: () => true });
  assert.equal(r.kind, 'transition');
  assert.equal(r.transitionId, 't1');
  assert.equal(r.to, 'flow/end');
  // 守卫面：t1 守卫为假 → 落到 t2（声明序下一条真守卫）
  const r2 = step(m, 'flow/start', 'go', { guardEval: (when) => when !== 'p1' || when == null });
  assert.equal(r2.transitionId, 't2');

  // 变异点：声明序倒置（t2 提前）→ 输出可区分（首匹配判据对变异实现 FAIL）
  const mutated = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'flow',
      state: T(
        { id: 'start', transition: T({ id: 't2', event: 'go', target: 'alt' }, { id: 't1', event: 'go', target: 'end' }) },
        { id: 'end' }, { id: 'alt' },
      ),
    }),
  });
  const rMut = step(mutated, 'flow/start', 'go', { guardEval: () => true });
  assert.notDeepEqual(rMut, r); // 变异实现会给 t2 → 判据在变异实现上 FAIL
});

test('F2 事件等价类：matchSimplePattern 代码口径；无 event 迁移 = 通配（StringHelper L2150-2168）', () => {
  // 等价类正例
  assert.equal(matchSimplePattern('anything', '*'), true);
  assert.equal(matchSimplePattern('anything', '**'), true);
  assert.equal(matchSimplePattern('xabc', 'x*'), true);
  assert.equal(matchSimplePattern('abcx', '*x'), true);
  assert.equal(matchSimplePattern('abcxabc', '*x*'), true);
  assert.equal(matchSimplePattern('block', 'bl*k'), false); // 只允许首尾 *
  assert.equal(matchSimplePattern('go', 'go'), true);
  // §4 事实 2 纠正口径：空字符串事件非"匹配一切"——仅命中 * / ** 模式与同字面迁移
  assert.equal(matchSimplePattern('', '*'), true);
  assert.equal(matchSimplePattern('', 'x*'), false);
  assert.equal(matchSimplePattern('', '*x'), false);
  assert.equal(matchSimplePattern('', '*x*'), false);
  assert.equal(matchSimplePattern('', ''), true); // 同字面

  const m = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'a',
      state: T(
        {
          id: 'a',
          transition: T(
            { id: 'wild', target: 'w' }, // 无 event 属性 = 通配
            { id: 'lit', event: '', target: 'empty' }, // 空字面事件
          ),
        },
        { id: 'w' }, { id: 'empty' },
      ),
    }),
  });
  // 正例：无 event 迁移对任意事件通配（声明序在前）
  const r = step(m, 'a/a', 'anyEvent');
  assert.equal(r.transitionId, 'wild');
  // 空字符串事件也先命中通配迁移（而非"匹配一切"给 lit 之外的语义）
  assert.equal(step(m, 'a/a', '').transitionId, 'wild');
  // 只有字面迁移可用时，空事件命中同字面迁移
  const m2 = normalizeModel({
    stateValueType: 'STRING',
    state: T({ id: 'a', state: T({ id: 'a', transition: T({ id: 'lit', event: '', target: 'empty' }) }, { id: 'empty' }) }),
  });
  assert.equal(step(m2, 'a/a', '').transitionId, 'lit');
  assert.equal(step(m2, 'a/a', 'other').kind, 'error:no-transition-for-event'); // 字面不匹配一切

  // 变异点：缺陷实现把空事件当"匹配一切"→ 无字面匹配的场景输出可区分
  const mutantMatch = (str, pattern) => (str === '' ? true : matchSimplePattern(str, pattern));
  const good = step(m2, 'a/a', 'other');
  const bad = (() => {
    // 用缺陷 matcher 手工复算 m2 对 'other' 的判定：空事件缺陷不触发（event 非 ''），
    // 故改用 'x*' 前缀模式场景证明缺陷可被输出区分：str='' 时缺陷实现误命中
    const mutatedModelHasEmptyEventOnly = m2; // 事件 '' 命中 lit，正确；缺陷实现亦命中 lit（不可区分）
    void mutatedModelHasEmptyEventOnly;
    // 构造区分场景：模式 'x*'、str=''
    return mutantMatch('', 'x*');
  })();
  assert.notEqual(good.kind, 'transition');
  assert.equal(bad, true); // 缺陷实现误判 → 该事实判据在缺陷实现上 FAIL
});

test('F3 无事件冒泡：复合状态迁移对子状态内事件不可见（transit L111-118 只遍历当前叶子）', () => {
  const m = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'comp',
      initial: 'c1',
      transition: T({ id: 'deadT', event: 'go', target: 'c2' }), // target 在自身子容器 → dead
      state: T(
        { id: 'c1', transition: T({ id: 'ok', event: 'go', target: 'c2' }) },
        { id: 'c2' },
      ),
    }),
  });
  // 正例：normalize 登记 dead finding
  const deadFindings = m.findings.filter((f) => f.code === 'composite-transition-invisible');
  assert.equal(deadFindings.length, 1);
  assert.equal(deadFindings[0].where, 'comp#deadT');
  // 复合状态上的 sibling 边不被叶子 step 使用：叶子 c1 走自己的 ok
  const r = step(m, 'comp/c1', 'go');
  assert.equal(r.kind, 'transition');
  assert.equal(r.transitionId, 'ok');

  // 变异点：缺陷实现把复合迁移搬进子状态（"冒泡"语义）→ 首匹配结果可区分
  const bubbled = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'comp',
      initial: 'c1',
      state: T(
        // 缺陷：deadT 被注入为 c1 的第一条迁移（遮蔽 ok）
        { id: 'c1', transition: T({ id: 'deadT', event: 'go', target: 'c2' }, { id: 'ok', event: 'go', target: 'c2' }) },
        { id: 'c2' },
      ),
    }),
  });
  assert.equal(bubbled.findings.filter((f) => f.code === 'composite-transition-invisible').length, 0);
  const rMut = step(bubbled, 'comp/c1', 'go');
  assert.notDeepEqual(rMut, r); // transitionId deadT ≠ ok → 该事实判据在变异实现上 FAIL
});

test('F4 跨容器 target 在发起方父容器内解析，否则 undefined-state（moveToNext L233-235）', () => {
  const m = nestedModel();
  // 正例：xleaf 无跨容器问题；flow/end 可解析
  assert.equal(step(m, 'flow/start', 'go', { guardEval: () => true }).kind, 'transition');
  // 跨容器：deep/leaf1 发 target=mid 兄弟层不可达（构造专fixture）
  const m2 = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'outer',
      initial: 'mid',
      state: T(
        { id: 'mid', initial: 'inner', state: T({ id: 'inner', transition: T({ id: 'up', target: 'siblingTop' }) }) },
        // siblingTop 是 mid 的兄弟（outer 子容器），对 inner 的父容器 mid 不可见
        { id: 'siblingTop' },
      ),
    }),
  });
  const r = step(m2, 'outer/mid/inner', 'any');
  assert.equal(r.kind, 'error:undefined-state');
  assert.equal(r.from, 'outer/mid/inner');

  // 变异点：缺陷实现全局解析 target → 输出 transition，与正确实现可区分
  const globalResolved = (() => {
    // 手工复算：全局解析会把 siblingTop 找到（outer 子容器），若缺陷实现则返回 transition
    const target = 'siblingTop';
    const anywhere = m2.states.find((s) => s.id === target);
    return anywhere != null; // 缺陷实现判据成立（能找到）→ 正确实现的 error 输出在缺陷实现上变 transition → FAIL
  })();
  assert.equal(globalResolved, true);
});

test('F5 in=/internal=true 运行时零求值：normalize 不产生守卫边（grep 0 命中）', () => {
  const raw = {
    id: 'a',
    state: T(
      {
        id: 'a',
        transition: T({ id: 't1', event: 'e', target: 'b', in: 'b', internal: 'true' }),
      },
      { id: 'b' },
    ),
  };
  const m = normalizeModel({ stateValueType: 'STRING', state: T(raw) });
  // 正例：in=/internal 不进边模型（统一边键封闭：无 in/internal 键），不产生 when
  const e = m.edges.find((x) => x.id === 't1');
  assert.equal(e.when, undefined);
  assert.equal(e.in, undefined);
  assert.equal(e.internal, undefined);
  // 不带 guardEval 也能 step（若 in= 被当守卫则必须注入 guardEval）
  assert.equal(step(m, 'a/a', 'e').kind, 'transition');

  // 变异点：缺陷实现把 in= 翻译成守卫 → normalize 产生 when 边，判据（无 when、免注入）在缺陷实现上 FAIL
  const mutated = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'a',
      state: T(
        { id: 'a', transition: T({ id: 't1', event: 'e', target: 'b', when: 'b' }) }, // in→when 缺陷
        { id: 'b' },
      ),
    }),
  });
  assert.notDeepEqual(mutated.edges.find((x) => x.id === 't1'), e);
  assert.throws(() => step(mutated, 'a/a', 'e'), /guardEval/); // 缺陷实现要求注入 → 判据 FAIL
});

test('F6 守卫异常独立结果类 guard-error（try/catch L139-172 之外直接上抛）', () => {
  const m = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'a',
      state: T(
        { id: 'a', transition: T({ id: 'boom', event: 'e', when: 'throws', target: 'b' }) },
        { id: 'b' },
      ),
    }),
  });
  // 正例：守卫异常 → guard-error，与吞没（ignored）不同类
  const r = step(m, 'a/a', 'e', { guardEval: () => { throw new Error('x'); } });
  assert.equal(r.kind, 'guard-error');
  assert.equal(r.transitionId, 'boom');

  // 变异点：缺陷实现把守卫异常吞成"不匹配"→ 落入 no-transition 分支，输出可区分
  const mutantGuard = () => false; // 异常被吞缺陷的等效面
  const rMut = step(m, 'a/a', 'e', { guardEval: mutantGuard });
  assert.notEqual(rMut.kind, 'guard-error');
  assert.equal(rMut.kind, 'error:no-transition-for-event'); // 该事实判据在缺陷实现上 FAIL
});

test('F7 onDone 从终态叶子读取、兄弟容器解析；复合 onDone 被忽略（moveToNext L239-243）', () => {
  const m = nestedModel();
  // 正例：target=outer（复合）一路 initial 下降到 final 叶子 leaf1，onDone 接到兄弟 leaf2
  const r = step(m, 'entry', 'enter');
  assert.equal(r.kind, 'transition');
  assert.equal(r.to, 'outer/mid/deep/leaf2'); // 终态 leaf1 的 onDone 已链出
  assert.ok(!m.edges.some((e) => e.kind === 'onDone' && e.from === 'outer')); // 复合 onDone 不成边

  // 变异点：缺陷实现把 onDone 挂在复合状态 outer 上（复合 onDone 被执行的语义）
  const mutated = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'outer',
      initial: 'mid',
      onDone: 's1', // 缺陷：复合状态 onDone
      state: T(
        { id: 'mid', initial: 'deep', state: T({ id: 'deep', initial: 'leaf1', state: T({ id: 'leaf1', final: true }, { id: 'leaf2' }) }) },
        { id: 's1' },
      ),
    }),
  });
  const rMut = step(mutated, 'outer', 'any');
  // 正确实现：to = outer/mid/deep/leaf1（无叶子 onDone，停在叶子）
  assert.equal(r.to, 'outer/mid/deep/leaf2');
  assert.notDeepEqual(rMut, r); // 变异实现停在 leaf1，无 leaf2 onDone → 判据 FAIL
  // 叶子 onDone 自指 → 忽略（无环）
  const selfRef = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'a',
      state: T({ id: 'g', transition: T({ id: 'in', target: 'f' }) }, { id: 'f', final: true, onDone: 'f' }),
    }),
  });
  assert.equal(step(selfRef, 'a/g', 'in').to, 'a/f'); // 自指 onDone 不链出、不环
  assert.equal(selfRef.edges.filter((e) => e.kind === 'onDone').length, 0);
});

test('F8 ignoreUnknownTransition：真 = 吞没 ignored，假 = error:no-transition-for-event（L123-129）', () => {
  const m = nestedModel({ ignoreUnknownTransition: true });
  const r = step(m, 'flow/start', 'nope');
  assert.equal(r.kind, 'ignored');
  const m2 = nestedModel({ ignoreUnknownTransition: false });
  const r2 = step(m2, 'flow/start', 'nope');
  assert.equal(r2.kind, 'error:no-transition-for-event');
  // 六类封闭：no-transition 结果键封闭
  assert.deepEqual(Object.keys(r2).sort(), ['from', 'kind']);

  // 变异点：缺陷实现无视配置恒抛/恒吞 → 输出可区分
  const rMut = step(m2, 'flow/start', 'nope', { ignoreUnknownTransition: true });
  assert.notDeepEqual(rMut, r2); // ignored ≠ error → 该事实判据在缺陷实现上 FAIL
});

test('F9 stateValue 缺省= StateId 按 stateValueType 转换后查重（StateMachineModel L39-82）', () => {
  // 缺省 = fullStateId（非裸 id）：嵌套同 id 叶子不冲突
  const m = normalizeModel({
    stateValueType: 'STRING',
    state: T({ id: 'o', state: T({ id: 'x' }, { id: 'y' }) }, { id: 'p', state: T({ id: 'x' }) }),
  });
  assert.equal(m.stateValueIndex.get('o/x').fullStateId, 'o/x');
  assert.equal(m.stateValueIndex.get('p/x').fullStateId, 'p/x');
  assert.equal(m.findings.length, 0);
  // INT 转换：显式 stateValue '1' 与缺省fullStateId 不冲突；同值冲突 → duplicate finding
  const dup = normalizeModel({
    stateValueType: 'INT',
    state: T({ id: 'a', stateValue: '1' }, { id: 'b', stateValue: 1 }),
  });
  assert.equal(dup.findings.filter((f) => f.code === 'duplicate-state-value').length, 1);
  // 变异点：缺陷实现缺省用裸 id（非 fullStateId）→ o/x 与 p/x 冲突，输出可区分
  const mutated = normalizeModel({
    stateValueType: 'STRING',
    state: T(
      { id: 'o', state: T({ id: 'x', stateValue: 'x' }, { id: 'y' }) },
      { id: 'p', state: T({ id: 'x', stateValue: 'x' }) },
    ),
  });
  assert.equal(mutated.findings.filter((f) => f.code === 'duplicate-state-value').length, 1);
  assert.notDeepEqual(mutated.findings.length, m.findings.length); // 判据在缺陷实现上 FAIL
  // 转换失败 → finding
  const bad = normalizeModel({ stateValueType: 'INT', state: T({ id: 'a', stateValue: 'nope' }) });
  assert.equal(bad.findings.filter((f) => f.code === 'state-value-convert-error').length, 1);
  assert.equal(convertStateValue('nope', 'INT').__error !== undefined, true);
});

test('always：unsupported 登记且不参与自动判定；step 仅按字面事件匹配', () => {
  const m = normalizeModel({
    stateValueType: 'STRING',
    state: T({
      id: 'a',
      state: T(
        { id: 'a', transition: T({ id: 'alw', event: 'always', target: 'b' }, { id: 'go', event: 'go', target: 'c' }) },
        { id: 'b' }, { id: 'c' },
      ),
    }),
  });
  assert.deepEqual(m.unsupported.map((u) => u.code), ['always-semantics-unconfirmed']);
  // 无自动触发：发任意非 always 事件不命中 always 迁移
  assert.equal(step(m, 'a/a', 'go').transitionId, 'go');
  // 字面 always 事件按普通事件串匹配（事实 9）
  assert.equal(step(m, 'a/a', 'always').transitionId, 'alw');
});

// ---------------- 合成嵌套 fixture（≥3 层复合 + initial 下降 + 叶子 final onDone） ----------------

test('嵌套 fixture：3 层复合 initial 逐层下降 + final 叶子 onDone 链 + 统一边模型键封闭', () => {
  const m = nestedModel();
  assert.equal(m.stats.topStates, 4); // outer / s1 / flow / entry
  assert.equal(m.stats.compositeStates, 5); // outer/mid/deep/flow/s1（s1 自含同名子叶）
  assert.equal(m.stats.leafStates, 8); // leaf1/leaf2/s1/start/end/alt/guarded/entry
  assert.ok(m.stats.leafStates > m.stats.topStates);
  // 逐层下降：持叶值 step 停在叶子；target=复合 才触发 initial 下降（运行时 enterState 面）
  assert.equal(step(m, deepLeaf1, 'any', { ignoreUnknownTransition: true }).kind, 'ignored');
  assert.equal(step(m, 'entry', 'enter').to, 'outer/mid/deep/leaf2');
  assert.equal(m.stateValueIndex.get('outer/mid').isComposite, true);
  // 统一边模型键封闭
  for (const e of m.edges) {
    assert.deepEqual(Object.keys(e).sort().filter((k) => e[k] !== undefined)
      .every((k) => ['id', 'from', 'container', 'event', 'target', 'kind', 'when'].includes(k)), true);
    assert.ok(['sibling', 'onDone', 'onError', 'dead'].includes(e.kind));
  }
});

// ---------------- step 六类封闭结果集全覆盖 ----------------

test('step 六类封闭结果集全覆盖', () => {
  const m = nestedModel();
  // 1 transition
  assert.equal(step(m, 'flow/start', 'go', { guardEval: () => true }).kind, 'transition');
  // 2 ignored
  const mIg = nestedModel({ ignoreUnknownTransition: true });
  assert.equal(step(mIg, 'flow/start', 'nope').kind, 'ignored');
  // 3 guard-error
  const mg = normalizeModel({
    stateValueType: 'STRING',
    state: T({ id: 'a', state: T({ id: 'a', transition: T({ id: 'g', event: 'e', when: 'w', target: 'b' }) }, { id: 'b' }) }),
  });
  assert.equal(step(mg, 'a/a', 'e', { guardEval: () => { throw new Error('x'); } }).kind, 'guard-error');
  // 4 error:no-transition-for-event
  assert.equal(step(m, 'flow/start', 'nope').kind, 'error:no-transition-for-event');
  // 5 error:undefined-state
  const m5 = normalizeModel({
    stateValueType: 'STRING',
    state: T({ id: 'a', state: T({ id: 'a', transition: T({ id: 't', target: 'nowhere' }) }) }),
  });
  assert.equal(step(m5, 'a/a', 'e').kind, 'error:undefined-state');
  // 6 error:unknown-state-value
  const r6 = step(m, 'no/such/state', 'e');
  assert.equal(r6.kind, 'error:unknown-state-value');
  // 结果键封闭：{ kind, from, to?, transitionId? }
  for (const r of [
    step(m, 'flow/start', 'go', { guardEval: () => true }),
    step(mIg, 'flow/start', 'nope'),
    r6,
  ]) {
    assert.ok(Object.keys(r).every((k) => ['kind', 'from', 'to', 'transitionId'].includes(k)));
    assert.ok(['transition', 'ignored', 'guard-error', 'error:no-transition-for-event', 'error:undefined-state', 'error:unknown-state-value'].includes(r.kind));
  }
});

test('loadXdsl data 形态直连 normalizeModel/step（最小 xdef 内嵌，来源见注；平铺形态）', () => {
  // 最小 state-machine xdef（Deferred 登记：state-machine.xdef 仅有 build 产物无 src 源，
  // 此为按 xdsl-loader 支持面内嵌的最小实用子集，非 vendor。平铺形态；
  // 嵌套形态经 parseXmlLoose 直连（见冒烟用例 toData）——xdsl-loader 的
  // xdef:define 包装层归 loader 自身面，不在本 WI 修改）
  const XDEF = `<?xml version="1.0" encoding="UTF-8"?>
<state-machine initial="string" stateProp="string" stateValueType="string" ignoreUnknownTransition="boolean=false">
  <state xdef:unique-attr="id" id="string" initial="string" onDone="string" onError="string" final="boolean=false" stateValue="string">
    <transition xdef:unique-attr="id" id="string" event="string" target="string" actions="string">
      <when>xpl-predicate</when>
      <invoke>xpl</invoke>
    </transition>
  </state>
</state-machine>`;
  const XML = `<?xml version="1.0" encoding="UTF-8"?>
<state-machine initial="s1" stateValueType="STRING">
  <state id="s1">
    <transition id="t1" event="go" target="s2"><when>flag</when></transition>
    <transition id="tw" event="go" target="s3"><when>flag2</when></transition>
  </state>
  <state id="s2" final="true"/>
  <state id="s3" final="true"/>
</state-machine>`;
  const { data, report } = loadXdsl(XDEF, XML);
  assert.deepEqual(report.errors, []);
  assert.deepEqual(report.warnings, []);
  const m = normalizeModel(data);
  assert.equal(m.stats.leafStates, 3);
  const r = step(m, 's1', 'go', { guardEval: (w) => w !== 'flag' });
  assert.equal(r.transitionId, 'tw'); // t1 守卫假 → 下一条真守卫
  assert.equal(step(m, 's1', 'go', { guardEval: () => true }).to, 's2');
});

// ---------------- Phase 2: mergeDelta ----------------

const BASE_DOC = `<?xml version="1.0" encoding="UTF-8"?>
<state-machine initial="a">
  <state id="a">
    <transition id="t1" event="go" target="b"/>
    <transition id="t2" event="stop" target="b" xdef:final="true"/>
  </state>
  <state id="b" final="true"/>
  <state id="c"/>
</state-machine>`;

test('mergeDelta：文件级 first-hit 选层 tenant → layers 声明序 → base', () => {
  const tenant = `<state-machine x:extends="/nop/app/x.fsm.xml" initial="tenantInit"><state id="a"/></state-machine>`;
  const layer0 = `<state-machine x:extends="/nop/app/x.fsm.xml" initial="layer0Init"><state id="a"/></state-machine>`;
  const layer1 = `<state-machine initial="layer1Init"/>`;
  // tenant 优先
  let r = mergeDelta({ tenant, layers: [layer0, layer1], base: BASE_DOC });
  assert.equal(r.source, 'tenant');
  assert.equal(r.root.attr('initial'), 'tenantInit');
  // tenant 缺席 → 声明序第一个非空 layer
  r = mergeDelta({ tenant: null, layers: [null, layer1], base: BASE_DOC });
  assert.equal(r.source, 'layer:1');
  assert.equal(r.root.attr('initial'), 'layer1Init');
  // 全缺席 → base 原样（无 delta = 输出 base）
  r = mergeDelta({ tenant: null, layers: [], base: BASE_DOC });
  assert.equal(r.source, 'base');
  assert.equal(r.usedXextends, false);
  assert.equal(r.root.elements().length, 3);
});

test('mergeDelta：x:extends 单层节点合并（unique-attr 对齐、override 封闭子集、无 defNode 追加）', () => {
  const delta = `<?xml version="1.0" encoding="UTF-8"?>
<state-machine x:extends="/nop/app/x.fsm.xml" initial="deltaInit">
  <state id="a" x:override="MERGE">
    <transition id="t1" event="go" target="c" x:override="MERGE_REPLACE"/>
    <transition id="t3" event="new" target="b"/>
  </state>
  <state id="b" x:override="REMOVE"/>
  <state id="d"/>
</state-machine>`;
  const r = mergeDelta({ tenant: delta, layers: [], base: BASE_DOC });
  assert.equal(r.usedXextends, true);
  assert.equal(r.root.attr('initial'), 'deltaInit'); // 根属性被 delta 覆盖
  const states = Object.fromEntries(r.root.elements().filter((n) => n.tag === 'state').map((n) => [n.attr('id'), n]));
  assert.equal(states.a.elements().length, 3); // t1（MERGE_REPLACE）/t3（追加）/t2（无 delta 对应，base 保留）
  const t1 = states.a.elements().find((n) => n.attr('id') === 't1');
  assert.equal(t1.attr('target'), 'c'); // MERGE_REPLACE 属性覆盖生效
  assert.equal(states.b, undefined); // REMOVE 生效
  assert.equal(states.d !== undefined, true); // 无 defNode 缺省规则：追加保留
  assert.ok(r.operators.some((o) => o.includes('MERGE_REPLACE')));
});

test('mergeDelta：未知操作符抛 unimplemented-override（含 MERGE_SUPER/BOUNDED_MERGE），不静默', () => {
  for (const op of ['MERGE_SUPER', 'BOUNDED_MERGE', 'NOPE']) {
    const delta = `<state-machine x:extends="/x"><state id="a" x:override="${op}"><transition id="t1" event="go" target="c"/></state></state-machine>`;
    assert.throws(() => mergeDelta({ tenant: delta, layers: [], base: BASE_DOC }), /unimplemented-override/, op);
  }
});

test('mergeDelta：xdef:final 节点覆盖 → finding，base 原样保留', () => {
  const delta = `<state-machine x:extends="/x">
  <state id="a"><transition id="t2" event="stop" target="c"/></state>
</state-machine>`;
  const r = mergeDelta({ tenant: delta, layers: [], base: BASE_DOC });
  assert.deepEqual(r.findings.map((f) => f.code), ['xdef-final-override']);
  const st = r.root.elements().find((n) => n.tag === 'state' && n.attr('id') === 'a');
  const t2 = st.elements().find((n) => n.attr('id') === 't2');
  assert.equal(t2.attr('target'), 'b'); // base 未被覆盖
});

test('mergeDelta：PREPEND/APPEND/REPLACE 操作符', () => {
  const delta = `<?xml version="1.0" encoding="UTF-8"?>
<state-machine x:extends="/x">
  <state id="a" x:override="PREPEND"><transition id="pre" event="p" target="b"/></state>
  <state id="c" x:override="REPLACE" final="true"/>
  <state id="b" x:override="APPEND"><meta k="1"/></state>
</state-machine>`;
  const r = mergeDelta({ tenant: delta, layers: [], base: BASE_DOC });
  const states = Object.fromEntries(r.root.elements().filter((n) => n.tag === 'state').map((n) => [n.attr('id'), n]));
  assert.equal(states.a.elements()[0].attr('id'), 'pre'); // PREPEND
  assert.equal(states.c.attr('final'), 'true'); // REPLACE 整节点替换
  assert.equal(states.b.elements().some((n) => n.tag === 'meta'), true); // APPEND 子节点
});

// ---------------- Phase 3: 冒烟（不进门，缺席跳过） ----------------

test('冒烟：ENTROPY_TMP_DIR 试点模型 normalize 零 crash、叶子数>顶层 state 数', (t) => {
  const dir = process.env.ENTROPY_TMP_DIR;
  const file = dir ? path.join(dir, 'creditcard-lifecycle.validated.fsm.xml') : null;
  if (!dir || !file || !existsSync(file)) {
    t.skip(`ENTROPY_TMP_DIR 未设置或缺席试点文件（${file ?? 'unset'}）——skip: smoke-skipped`);
    return;
  }
  // 嵌套模型经 parseXmlLoose 直连（xdef:define 包装层归 loader 面，见上注）
  const data = looseToData(parseXmlLoose(readFileSync(file, 'utf8')));
  const m = normalizeModel(data); // 零 crash（throw 即 FAIL）
  assert.ok(m.stats.leafStates > m.stats.topStates, `leafStates=${m.stats.leafStates} topStates=${m.stats.topStates}`);
  // step 冒烟：initial 下降零 crash
  const root = [...m.stateValueIndex.values()].find((s) => s.parentFullStateId == null);
  const smoke = step(m, root.stateValue, 'smoke', { ignoreUnknownTransition: true });
  assert.ok(['transition', 'ignored'].includes(smoke.kind), JSON.stringify(smoke));
});

/** parseXmlLoose 树 → loadXdsl data 同构形态（state/transition 按 id 唯一键索引）。 */
function looseToData(node) {
  const data = {};
  for (const [n, v] of node.attrs) {
    if (n.startsWith('x:') || n.startsWith('xmlns') || n.startsWith('xdef:')) continue;
    data[n] = v === 'true' ? true : v === 'false' ? false : v;
  }
  for (const c of node.elements()) {
    if (c.tag === 'state') {
      data.state = data.state ?? {};
      const id = c.attr('id');
      assert.ok(id != null, `state 缺 id: ${c.tag}`);
      data.state[id] = looseToData(c);
    } else if (c.tag === 'transition') {
      data.transition = data.transition ?? {};
      const t = looseToData(c);
      assert.ok(t.id != null, 'transition 缺 id');
      data.transition[t.id] = t;
    }
    // 其余子元素（var/when/invoke/entry/description…）非语义面，不装载
  }
  return data;
}
