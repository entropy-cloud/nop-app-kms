#!/usr/bin/env node
// wf-check.mjs — nop-wf 人工工作流定义（wf.xdef）完备性校验。
//
// 检查（对有限步骤图，穷举判定；与 fsm-check / graph-proofs 同一证明框架）：
//   W1 步骤名唯一
//   W2 startStepName 指向已声明步骤
//   W3 transition to-step 引用已声明步骤
//   P1 可达性：从 startStepName 可达所有步骤（孤立步骤即 FAIL）
//   P2 无死锁：无出边且非信号等待的步骤
//   P4 end 可达：业务流程可终结
//   W4 人工步骤应声明 assignment（无自动迁移、无信号等待的步骤）
//
// 用法：
//   node tools/wf-check.mjs <file.xwf> [...]
//   node tools/wf-check.mjs --self-test
// 退出码：0 全过；1 有 FAIL；2 用法/IO 错误。

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseXmlLoose } from './xml-loose.mjs';

export function checkWorkflow(xml, fileName) {
  const findings = [];
  const add = (check, detail = '') => findings.push({ check, detail, model: fileName });
  const root = parseXmlLoose(xml);

  const startEl = root.elements().find((e) => e.tag === 'start');
  const startStep = startEl?.attr('startStepName');
  const stepsEl = root.elements().find((e) => e.tag === 'steps');
  const steps = new Map(); // name -> {toSteps:Set, toEnd:boolean, hasAssignment:boolean, waitSignals:boolean}
  if (stepsEl) {
    for (const st of stepsEl.elements()) {
      if (st.tag !== 'step') continue;
      const name = st.attr('name');
      const toSteps = new Set();
      let toEnd = false;
      let hasAssignment = false;
      let waitSignals = false;
      for (const c of st.elements()) {
        if (c.tag === 'assignment') hasAssignment = true;
        if (c.attr('waitSignals')) waitSignals = true;
        if (c.tag === 'transition') {
          for (const t of c.elements()) {
            if (t.tag === 'to-step' && t.attr('stepName')) toSteps.add(t.attr('stepName'));
            if (t.tag === 'to-end') toEnd = true;
          }
        }
      }
      steps.set(name, { toSteps, toEnd, hasAssignment, waitSignals });
    }
  }

  // W1
  const names = [...steps.keys()];
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  if (dup.length) add('W1 步骤名唯一', `重复步骤: [${dup.join(',')}]`);

  // W2
  if (!startStep) add('W2 startStepName 未声明');
  else if (!steps.has(startStep)) add('W2 startStepName 引用', `startStepName="${startStep}" 未指向已声明步骤`);

  // W3 悬空引用
  const dangling = [];
  for (const [name, s] of steps) {
    for (const t of s.toSteps) if (!steps.has(t)) dangling.push(`${name} -> ${t}`);
  }
  if (dangling.length) add('W3 transition 引用', `悬空 to-step: ${dangling.join(', ')}`);

  // P1/P2/P4（有起始步骤才判定）
  if (startStep && steps.has(startStep)) {
    const reach = new Set([startStep]);
    const q = [startStep];
    while (q.length) {
      const cur = q.shift();
      for (const t of steps.get(cur)?.toSteps ?? []) {
        if (steps.has(t) && !reach.has(t)) { reach.add(t); q.push(t); }
      }
    }
    const orphans = names.filter((n) => !reach.has(n));
    if (orphans.length) add('P1 可达性', `孤立步骤: [${orphans.join(',')}]`);

    const dead = names.filter((n) => {
      const s = steps.get(n);
      return s.toSteps.size === 0 && !s.toEnd && !s.waitSignals;
    });
    if (dead.length) add('P2 无死锁', `无出边步骤: [${dead.join(',')}]`);

    const canEnd = new Set(names.filter((n) => steps.get(n).toEnd));
    let changed = true;
    while (changed) {
      changed = false;
      for (const [n, s] of steps) {
        let hitEnd = false;
        for (const t of s.toSteps) if (canEnd.has(t)) hitEnd = true;
        if (hitEnd && !canEnd.has(n)) { canEnd.add(n); changed = true; }
      }
    }
    const trapped = names.filter((n) => !canEnd.has(n));
    if (trapped.length) add('P4 end 可达（可终结）', `无法到达 end: [${trapped.join(',')}]`);
  }

  // W4 人工步骤 assignment 提示
  const noAssign = names.filter((n) => {
    const s = steps.get(n);
    return !s.hasAssignment && s.toSteps.size === 0 && !s.toEnd && !s.waitSignals;
  });
  if (noAssign.length) add('W4 人工步骤应声明 assignment', `缺少 assignment: [${noAssign.join(',')}]`);

  return { findings, stats: { steps: steps.size, startStep } };
}

// ---------------- self-test ----------------
const GREEN = `<workflow>
  <start startStepName="wf-start"/>
  <end/>
  <steps>
    <step name="wf-start">
      <assignment><actors><actor actorId="1" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition><to-step stepName="step1"/></transition>
    </step>
    <step name="step1">
      <assignment><actors><actor actorId="2" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition><to-end/></transition>
    </step>
  </steps>
</workflow>`;

const BROKEN = `<workflow>
  <start startStepName="wf-start"/>
  <end/>
  <steps>
    <step name="wf-start">
      <transition><to-step stepName="ghost"/></transition>
    </step>
    <step name="orphan">
      <transition><to-end/></transition>
    </step>
    <step name="loop">
      <transition><to-step stepName="loop"/></transition>
    </step>
  </steps>
</workflow>`;

function selfTest() {
  let failed = 0;
  const g = checkWorkflow(GREEN, 'selftest-green');
  if (g.findings.length) { console.error('FAIL 绿模型应全过:', JSON.stringify(g.findings)); failed++; }
  else console.log('PASS selftest-green');
  const b = checkWorkflow(BROKEN, 'selftest-broken');
  const all = JSON.stringify(b.findings);
  for (const expect of ['ghost', 'orphan', 'P4']) {
    if (!all.includes(expect)) { console.error(`FAIL 注入缺陷 "${expect}" 应被抓:`, all); failed++; }
  }
  if (!failed) console.log('PASS selftest-broken（悬空引用/孤立步骤/不可终结全部抓出）');
  if (failed) process.exit(1);
}

// ---------------- CLI ----------------
const __is_main = (() => {
  if (!process.argv[1]) return false;
  try {
    return import.meta.url === pathToFileURL(realpathSync(process.argv[1])).href;
  } catch {
    return false;
  }
})();
if (__is_main) {
  const args = process.argv.slice(2);
  if (args.includes('--self-test')) { selfTest(); }
  else {
    const files = args.filter((a) => !a.startsWith('--'));
    if (!files.length) { console.error('用法: node wf-check.mjs <file.xwf> [...] | --self-test'); process.exit(2); }
    let failed = 0;
    for (const f of files) {
      const r = checkWorkflow(readFileSync(f, 'utf8'), f);
      console.log(`\n== ${f} — steps=${r.stats.steps} start=${r.stats.startStep}`);
      if (!r.findings.length) console.log('  ALL PASS');
      for (const fd of r.findings) console.log(`FAIL  [${fd.check}] ${fd.model}: ${fd.detail}`);
      failed += r.findings.length;
    }
    console.log(`\n[wf-check] files=${files.length} findings=${failed}`);
    process.exit(failed ? 1 : 0);
  }
}
