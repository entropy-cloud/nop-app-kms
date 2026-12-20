#!/usr/bin/env node
// task-check.mjs — nop-task 编排定义（task.xdef）完备性校验。
//
// 检查（对有限步骤图，穷举判定；与 fsm-check / graph-proofs 同一证明框架）：
//   T1/T3 步骤名唯一（xdef:key-attr=name；嵌套树中同名即冲突）
//   T2 graphMode 下 enterSteps/exitSteps/firstStep 引用已声明步骤
//   T4 表达式解析：flags.match / input.value+source / output.source / step source 全部 AST 解析通过
//   T5 标识符解析：表达式引用 ∈ input 声明 ∪ 内建（INPUT/RESULT/vars/flags/taskScope）
//   T6 retry 合法性：maxRetry 非负
//   T7 saveState/persist 一致性：声明 saveState 时 mandatory input 必须 persist（中断恢复可用）
//
// 用法：
//   node tools/task-check.mjs <file.task.xml> [more...]   # 校验
//   node tools/task-check.mjs --self-test                  # 故障注入自检
// 退出码：0 全过；1 有 FAIL；2 用法/IO 错误。

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseProgram } from './xlang-expr-parser.mjs';
import { parseXmlLoose } from './xml-loose.mjs';

const STEP_VARIANTS = new Set(['xpl', 'simple', 'script', 'step', 'if', 'choose', 'decision']);
const BUILTIN_SCOPE = new Set(['INPUT', 'RESULT', 'vars', 'flags', 'taskScope']);

function collectSteps(node, out = new Map(), path = '') {
  for (const child of node.elements?.() ?? []) {
    if (STEP_VARIANTS.has(child.tag)) {
      const name = child.attr('name');
      const where = path ? `${path}/${child.tag}:${name ?? '?'}` : `${child.tag}:${name ?? '?'}`;
      if (name !== null && name !== undefined) {
        if (out.has(name)) out.get(name).dup += 1;
        else out.set(name, { node: child, where, dup: 0 });
      }
      collectSteps(child, out, where);
    } else {
      collectSteps(child, out, path);
    }
  }
  return out;
}

function collectExprs(node, out = [], where = '') {
  for (const child of node.elements?.() ?? []) {
    if (child.tag === 'source' || child.tag === 'value') {
      const text = child.texts().trim();
      if (text) out.push({ where: `${where}/${child.tag}`, expr: text });
    }
    const match = child.attr('match');
    if (match) out.push({ where: `${where}@match`, expr: match });
    collectExprs(child, out, w(where, child));
  }
  return out;
}
function w(where, child) { return `${where}/${child.tag}:${child.attr('name') ?? ''}`; }

export function checkTask(xml, fileName) {
  const findings = [];
  const add = (check, detail = '') => findings.push({ check, detail, model: fileName });
  const root = parseXmlLoose(xml);
  const graphMode = (root.attr('graphMode') ?? 'false') === 'true';
  const saveState = (root.attr('defaultSaveState') ?? 'false') === 'true';

  // T1/T3
  const steps = collectSteps(root);
  for (const [name, info] of steps) {
    if (info.dup > 0) add('T1/T3 步骤名唯一', `步骤 "${name}" 重复 ${info.dup} 次（嵌套树中同名即冲突）`);
  }
  const stepNames = new Set(steps.keys());

  // T2
  if (graphMode) {
    const firstStep = root.attr('firstStep');
    if (firstStep && !stepNames.has(firstStep)) add('T2 graphMode 引用', `firstStep="${firstStep}" 未指向已声明步骤`);
    for (const attr of ['enterSteps', 'exitSteps']) {
      const v = root.attr(attr);
      if (!v) continue;
      for (const s of v.split(',')) {
        const name = s.trim();
        if (name && !stepNames.has(name)) add('T2 graphMode 引用', `${attr} 含未声明步骤 "${name}"`);
      }
    }
  }

  // T4/T5 表达式
  const scopeVars = new Set([...BUILTIN_SCOPE]);
  const inputs = new Set();
  for (const child of root.elements()) {
    if (child.tag === 'input' && child.attr('name')) inputs.add(child.attr('name'));
  }
  const exprs = collectExprs(root);
  for (const { where, expr } of exprs) {
    try {
      const ast = parseProgram(expr);
      const walkIds = (node, cb) => {
        if (Array.isArray(node)) { node.forEach((n) => walkIds(n, cb)); return; }
        if (!node || typeof node !== 'object') return;
        if (cb(node) === false) return;
        for (const key of ['body', 'left', 'right', 'operand', 'object', 'index', 'value']) {
          if (node[key]) walkIds(node[key], cb);
        }
        if (node.args) node.args.forEach((a) => walkIds(a, cb));
      };
      walkIds(ast, (n) => {
        if (n.type === 'ident' && n.name !== 'RESULT') {
          const root_name = n.name.split('.')[0];
          if (!inputs.has(root_name) && !scopeVars.has(n.name) && !scopeVars.has(root_name)) {
            add('T5 标识符解析', `${where}: 未声明输入 "${n.name}"（已声明 input: [${[...inputs].join(',')}]）`);
          }
        }
      });
    } catch (e) {
      add('T4 表达式解析', `${where}: ${e.message}`);
    }
  }

  // T6 retry 合法性
  const scanRetry = (node) => {
    for (const child of node.elements?.() ?? []) {
      if (child.tag === 'retry') {
        const maxRetry = Number(child.attr('maxRetry') ?? child.attr('retryTimes') ?? 1);
        if (Number.isNaN(maxRetry) || maxRetry < 0) add('T6 retry 合法性', `maxRetry=${maxRetry} 非法`);
      }
      scanRetry(child);
    }
  };
  scanRetry(root);

  // T7 saveState/persist 一致性
  if (saveState) {
    for (const child of root.elements()) {
      if (child.tag === 'input' && (child.attr('persist') ?? 'true') === 'false' && child.attr('mandatory') === 'true') {
        add('T7 saveState/persist 一致性', `input "${child.attr('name')}" mandatory=true 但 persist=false，中断恢复后不可用`);
      }
    }
  }

  return { findings, stats: { steps: stepNames.size, exprs: exprs.length, graphMode, saveState } };
}

// ---------------- self-test ----------------
const GREEN = `<task>
  <input name="a" type="Integer"/>
  <input name="b" type="Integer"/>
  <steps>
    <xpl name="init">
      <source>return a + b</source>
    </xpl>
  </steps>
  <output name="sum" type="Integer"><source>RESULT</source></output>
</task>`;

const BROKEN = `<task>
  <input name="a" type="Integer"/>
  <steps>
    <xpl name="init">
      <source>return unknownVar + 1</source>
    </xpl>
    <xpl name="init">
      <source>return 2</source>
    </xpl>
  </steps>
  <output name="sum" type="Integer"><source>typo +</source></output>
</task>`;

const MODE_NO_STEP = `<task graphMode="true" enterSteps="ghost">
  <steps><xpl name="real"><source>return 1</source></xpl></steps>
</task>`;

function selfTest() {
  let failed = 0;
  const g = checkTask(GREEN, 'selftest-green');
  if (g.findings.length) { console.error('FAIL 绿模型应全过:', JSON.stringify(g.findings)); failed++; }
  else console.log('PASS selftest-green');
  const b = checkTask(BROKEN, 'selftest-broken');
  const bAll = JSON.stringify(b.findings);
  if (!/T1\/T3/.test(bAll) || !bAll.includes('unknownVar') || !/T4/.test(bAll)) {
    console.error('FAIL 注入缺陷应被抓（重复步骤/未声明标识符/表达式错误）:', bAll);
    failed++;
  } else console.log('PASS selftest-broken（重复步骤/未声明标识符/表达式错误全部抓出）');
  const n = checkTask(MODE_NO_STEP, 'selftest-nostep');
  if (!JSON.stringify(n.findings).includes('ghost')) { console.error('FAIL graphMode 悬空引用应被抓'); failed++; }
  else console.log('PASS selftest-nostep（graphMode 悬空引用抓出）');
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
    if (!files.length) { console.error('用法: node task-check.mjs <file.task.xml> [...] | --self-test'); process.exit(2); }
    let failed = 0;
    for (const f of files) {
      const r = checkTask(readFileSync(f, 'utf8'), f);
      console.log(`\n== ${f} — steps=${r.stats.steps} exprs=${r.stats.exprs} graphMode=${r.stats.graphMode}`);
      if (!r.findings.length) console.log('  ALL PASS');
      for (const fd of r.findings) console.log(`FAIL  [${fd.check}] ${fd.model}: ${fd.detail}`);
      failed += r.findings.length;
    }
    console.log(`\n[task-check] files=${files.length} findings=${failed}`);
    process.exit(failed ? 1 : 0);
  }
}
