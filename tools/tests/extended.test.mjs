// extended.test.mjs — WI9 extended 层判定单测（node --test）。
//
// 权威：docs/design/fsm-proof-toolchain.md §6（extended 层收窄版 + domain-resolver 契约）、
// §8（unprovable → NOT-APPLICABLE 分型映射）、§9.2（判定完备性由变异类背书）。
//
// 六组变异类（§9.2 判据 = 输出可区分：每组给出正例 + 变异体，二者判定可区分）：
//   M1 恒假守卫漏检 → dead-transition finding（control P5 带守卫组恒 PASS 的补位）
//   M2 先声明永真遮蔽 → shadowed-transition（witness = 环境）
//   M3 nondomain 冒充 PASS → 拒绝（NOT-APPLICABLE(nondomain:<var>)）
//   M4 boolean 域析取恒真 PASS 边界对（恒真 PASS ↔ 缺一侧 FAIL）
//   M5 通配迁移反例（无 event 属性迁移使恒假守卫组不再死迁移）
//   M6 域积超限分型（NOT-APPLICABLE(domain-too-large)）
//
// 用法: node --test tools/tests/extended.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { normalizeModel } from '../fsm-lib/semantics.mjs';
import {
  extendedChecks, resolveDomains, DOMAIN_PRODUCT_LIMIT, NondomainError,
} from '../fsm-lib/evaluator.mjs';
import { buildReport } from '../fsm-lib/report.mjs';

const BOOL_VAR = { var: { flag: { name: 'flag', type: 'boolean' } } };

function verdicts(model, data = model) { // 缺省以模型自身为 var 声明面
  const { checks } = extendedChecks(normalizeModel(model), data);
  return new Map(checks.map((c) => [c.id, c]));
}

// ---- M1 恒假守卫漏检 → dead-transition ----

const M1 = () => ({
  stateValueType: 'STRING',
  initial: 'A',
  state: {
    A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: '1 == 2' } } },
    B: { final: true },
  },
});

test('M1 恒假守卫：E2 dead-transition FAIL（control P5 漏检的补位）', () => {
  const v = verdicts(M1(), {});
  assert.equal(v.get('E2 死迁移（extended，∀env 无真守卫且无通配）').verdict, 'FAIL');
  assert.match(v.get('E2 死迁移（extended，∀env 无真守卫且无通配）').message, /dead-transition/);
  // E1 同一枚举面：守卫析取非恒真 → FAIL（吞没未配置）
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').verdict, 'FAIL');
});

test('M1 变异体（守卫改恒真）：判定可区分——E1/E2 转 PASS', () => {
  const mutant = M1();
  mutant.state.A.transition.t1.when = '1 == 1';
  const v = verdicts(mutant, {});
  assert.equal(v.get('E2 死迁移（extended，∀env 无真守卫且无通配）').verdict, 'PASS');
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').verdict, 'PASS');
});

test('M1 补充：恒假守卫 + ignoreUnknownTransition=true → dead 降级 WARN，E1 不冒充完全', () => {
  const model = M1();
  model.ignoreUnknownTransition = true;
  const { checks, warns } = extendedChecks(normalizeModel(model), {});
  const v = new Map(checks.map((c) => [c.id, c]));
  assert.equal(v.get('E2 死迁移（extended，∀env 无真守卫且无通配）').verdict, 'PASS');
  assert.ok(warns.some((w) => w.includes('dead-transition')), warns.join('\n'));
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').verdict, 'NOT-APPLICABLE');
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').reason, 'guard-completeness-swallowed');
});

// ---- M2 先声明永真遮蔽 → shadowed-transition ----

const M2 = (t1When, t2When) => ({
  stateValueType: 'STRING',
  ...BOOL_VAR,
  state: {
    A: {
      transition: {
        t1: { id: 't1', event: 'go', target: 'B1', when: t1When },
        t2: { id: 't2', event: 'go', target: 'B2', when: t2When },
      },
    },
    B1: { final: true },
    B2: { final: true },
  },
});

test('M2 遮蔽：E3 shadowed-transition FAIL，witness=env', () => {
  const model = M2('flag == true', 'flag == true'); // 先声明恒真遮蔽后声明
  const v = verdicts(model, model);
  const e3 = v.get('E3 首匹配遮蔽（extended）');
  assert.equal(e3.verdict, 'FAIL');
  assert.match(e3.message, /t2.*t1.*env/s);
  assert.match(e3.message, /"flag":true/);
});

test('M2 变异体（互斥守卫）：判定可区分——E3 PASS', () => {
  const model = M2('flag == false', 'flag == true');
  const v = verdicts(model, model);
  assert.equal(v.get('E3 首匹配遮蔽（extended）').verdict, 'PASS');
});

// ---- M3 nondomain 冒充 PASS → 拒绝 ----

test('M3 非显式 boolean 域：E 组全 NOT-APPLICABLE(nondomain:<var>)，不计 pass', () => {
  const model = {
    stateValueType: 'STRING',
    var: { status: { name: 'status', type: 'java.lang.String' } },
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: "status == 'a'" } } },
      B: { final: true },
    },
  };
  const { checks } = extendedChecks(normalizeModel(model), model.var ? model : {});
  assert.equal(checks.length, 5);
  for (const c of checks) {
    assert.equal(c.verdict, 'NOT-APPLICABLE');
    assert.equal(c.reason, 'nondomain:status');
  }
  // §8 映射：NOT-APPLICABLE 不计入 applicable（pass+fail）
  const report = buildReport({ domain: 'extended-test', models: [{ model: 'm3', checks }] });
  assert.equal(report.models[0].summary.notApplicable, 5);
  assert.equal(report.models[0].summary.applicable, 0);
});

// ---- WI16 显式值集域：可判定切换 ----

test('WI16 显式 valueSet 域：同一模型由全量 NOT-APPLICABLE(nondomain) 切换为可判定', () => {
  const model = {
    stateValueType: 'STRING',
    var: { status: { name: 'status', type: 'java.lang.String', valueSet: ['a', 'b'] } },
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: "status == 'a'" },
                         t2: { id: 't2', event: 'go', target: 'B', when: "status == 'b'" } } },
      B: { final: true },
    },
  };
  // 反事实基线（无 valueSet 声明）→ M3 形态：全量 NOT-APPLICABLE(nondomain:status)
  const noVs = { ...model, var: { status: { name: 'status', type: 'java.lang.String' } } };
  const base = extendedChecks(normalizeModel(noVs), noVs);
  for (const c of base.checks) {
    assert.equal(c.verdict, 'NOT-APPLICABLE');
    assert.equal(c.reason, 'nondomain:status');
  }
  // 显式值集声明后 → E1 析取恒真 PASS（域内枚举 {a,b} 下两守卫并集覆盖全环境）
  const { checks } = extendedChecks(normalizeModel(model), model);
  const e1 = checks.find((c) => c.id.startsWith('E1'));
  assert.equal(e1.verdict, 'PASS');
});

test('WI16 显式 valueSet 域：守卫不完全在值集枚举下显形（PASS→FAIL）', () => {
  const model = {
    stateValueType: 'STRING',
    var: { status: { name: 'status', type: 'java.lang.String', valueSet: ['a', 'b', 'c'] } },
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: "status == 'a'" } } },
      B: { final: true },
    },
  };
  const { checks } = extendedChecks(normalizeModel(model), model);
  const e1 = checks.find((c) => c.id.startsWith('E1'));
  assert.equal(e1.verdict, 'FAIL'); // 'b'/'c' 环境无真守卫
});

test('M3 内建作用域标识符（ctx）同样 nondomain，不冒充 PASS', () => {
  const model = {
    stateValueType: 'STRING',
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: 'ctx.ok == true' } } },
      B: { final: true },
    },
  };
  const { checks } = extendedChecks(normalizeModel(model), {});
  assert.equal(checks[0].verdict, 'NOT-APPLICABLE');
  assert.equal(checks[0].reason, 'nondomain:ctx');
});

// ---- M4 boolean 域析取恒真 PASS 边界对 ----

test('M4 边界正例：boolean 域互补守卫析取恒真 → E1 PASS（approx=exact 带假设）', () => {
  const v = verdicts(M2('flag == false', 'flag == true'), BOOL_VAR);
  const e1 = v.get('E1 守卫完全（extended，析取恒真或显式吞没）');
  assert.equal(e1.verdict, 'PASS');
  assert.equal(e1.approx, 'exact');
  assert.ok(Array.isArray(e1.assumptions) && e1.assumptions.length > 0);
});

test('M4 边界变异（缺一侧）：判定可区分——E1 FAIL', () => {
  const model = M2('flag == false', 'flag == true');
  delete model.state.A.transition.t2;
  const v = verdicts(model, BOOL_VAR);
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').verdict, 'FAIL');
});

// ---- M5 通配迁移反例 ----

test('M5 通配迁移（无 event 属性）使恒假守卫组不再死迁移', () => {
  const model = {
    stateValueType: 'STRING',
    state: {
      A: {
        transition: {
          t1: { id: 't1', event: 'go', target: 'B', when: '1 == 2' },
          tw: { id: 'tw', target: 'B' }, // 无 event 属性 = 通配
        },
      },
      B: { final: true },
    },
  };
  const v = verdicts(model, {});
  assert.equal(v.get('E2 死迁移（extended，∀env 无真守卫且无通配）').verdict, 'PASS');
  assert.equal(v.get('E1 守卫完全（extended，析取恒真或显式吞没）').verdict, 'PASS');
});

// ---- M6 域积超限分型 ----

test('M6 域积超限：11 个 boolean 变量 → E 组全 NOT-APPLICABLE(domain-too-large)', () => {
  const vars = {};
  const conds = [];
  for (let i = 0; i < 11; i++) {
    vars[`b${i}`] = { name: `b${i}`, type: 'boolean' };
    conds.push(`b${i} == true`);
  }
  const model = {
    stateValueType: 'STRING',
    var: vars,
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B', when: conds.join(' && ') } } },
      B: { final: true },
    },
  };
  assert.equal(2 ** 11 > DOMAIN_PRODUCT_LIMIT, true);
  const { checks } = extendedChecks(normalizeModel(model), model);
  assert.equal(checks.length, 5);
  for (const c of checks) {
    assert.equal(c.verdict, 'NOT-APPLICABLE');
    assert.equal(c.reason, 'domain-too-large');
  }
});

// ---- E4 may-reachable（approx=over）与 E5 终态吸收（含开边） ----

test('E4 may-reachable：守卫域枚举下不可达 → FAIL approx=over + witness；可达 → PASS over', () => {
  // 不可达：B 只能经恒假守卫迁移进入
  const unreachable = verdicts(M1());
  const e4 = unreachable.get('E4 may-reachable（extended，approx=over）');
  assert.equal(e4.verdict, 'FAIL');
  assert.equal(e4.approx, 'over');
  assert.match(e4.witness, /unreachable\(may-reachable\): \[B\]/);
  // 可达：守卫恒真
  const model = M1();
  model.state.A.transition.t1.when = '1 == 1';
  const ok = verdicts(model);
  assert.equal(ok.get('E4 may-reachable（extended，approx=over）').verdict, 'PASS');
  assert.equal(ok.get('E4 may-reachable（extended，approx=over）').approx, 'over');
});

test('E4 may-reachable：嵌套复合状态经 initial 下降进入可达集', () => {
  const model = {
    stateValueType: 'STRING',
    initial: 'A',
    state: {
      A: { transition: { open: { id: 'open', event: 'open', target: 'B' } } },
      B: {
        initial: 'B1',
        state: {
          B1: { transition: { go: { id: 'go', event: 'go', target: 'B2' } } },
          B2: { final: true },
        },
      },
    },
  };
  const v = verdicts(model);
  const e4 = v.get('E4 may-reachable（extended，approx=over）');
  assert.equal(e4.verdict, 'PASS');
});

test('E5 终态吸收：终态含出边（含通配开边）→ FAIL；净终态 → PASS', () => {
  const leaking = {
    stateValueType: 'STRING',
    state: {
      A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } },
      B: { final: true, transition: { out: { id: 'out', event: 'escape', target: 'A' } } },
    },
  };
  const v = verdicts(leaking, {});
  const e5 = v.get('E5 终态吸收（extended，含开边）');
  assert.equal(e5.verdict, 'FAIL');
  assert.match(e5.message, /含出边/);
  // 变异体：去掉出边 → PASS（判定可区分）
  delete leaking.state.B.transition;
  assert.equal(verdicts(leaking, {}).get('E5 终态吸收（extended，含开边）').verdict, 'PASS');
});

test('E5：无终态 → NOT-APPLICABLE(no-final-state)（§8 非空性）', () => {
  const model = {
    stateValueType: 'STRING',
    state: { A: { transition: { t1: { id: 't1', event: 'go', target: 'B' } } }, B: {} },
  };
  const v = verdicts(model, {});
  assert.equal(v.get('E5 终态吸收（extended，含开边）').verdict, 'NOT-APPLICABLE');
  assert.equal(v.get('E5 终态吸收（extended，含开边）').reason, 'no-final-state');
});

// ---- domain-resolver 单元 ----

test('domain-resolver：仅显式 boolean 入域；其余（含 java 类类型）nondomain；字面量反推不存在', () => {
  const d = resolveDomains({
    var: {
      flag: { name: 'flag', type: 'boolean' },
      flag2: { name: 'flag2', type: 'java.lang.Boolean' },
      status: { name: 'status', type: 'java.lang.String' },
    },
  });
  assert.deepEqual(d.get('flag').domain, [false, true]);
  assert.deepEqual(d.get('flag2').domain, [false, true]);
  assert.equal(d.get('status').nondomain, true);
  // 守卫中出现的未声明字面量域（'a' 之类）不产生域——无反推通道
  assert.equal(d.has('a'), false);
});

test('域积边界：恰好 10 个 boolean 变量（1024 环境）不触上限，判定正常产出', () => {
  const vars = {};
  const conds = [];
  for (let i = 0; i < 10; i++) {
    vars[`b${i}`] = { name: `b${i}`, type: 'boolean' };
    conds.push(`b${i} == true`);
  }
  const model = {
    stateValueType: 'STRING',
    var: vars,
    state: {
      A: {
        transition: {
          t1: { id: 't1', event: 'go', target: 'B', when: conds.join(' && ') },
          tw: { id: 'tw', target: 'B' }, // 通配兜底：析取面恒真（每环境均有迁移被选中）
        },
      },
      B: { final: true },
    },
  };
  const { checks } = extendedChecks(normalizeModel(model), model);
  const e1 = checks.find((c) => c.id.startsWith('E1'));
  assert.equal(e1.verdict, 'PASS'); // 全真守卫恒真
});

test('NondomainError 面再确认（extended 消费契约）：subject 进 reason 分型', () => {
  const err = new NondomainError('account');
  assert.equal(err.subject, 'account');
  assert.match(err.message, /nondomain: account/);
});
