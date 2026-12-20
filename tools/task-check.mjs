#!/usr/bin/env node
// task-check.mjs — nop-task 编排定义（task.xdef）完备性校验（WI14 语义级升级）。
//
// 检查（FAIL 通道 = control 图性质与装载/AST 面判定，对给定模型精确；权威：fsm-proof-toolchain.md §6/§5 WI14 表 ⑧⑨）：
//   T1/T3 步骤名唯一（xdef:key-attr=name；嵌套树中同名即冲突）
//   T2 graphMode（真实 <graph> 元素形态，WI14 重写）：
//      - graph 属性 enterSteps/exitSteps/firstStep 引用已声明步骤（FAIL = 引用解析，图精确）
//      - 显式边 next / nextOnError / waitSteps 引用已声明步骤（FAIL）
//      - 显式边上的 DAG 无环判定（FAIL = 图性质精确判定，非新不变式）
//   T4 表达式解析：flags.match / input.value+source / output.source / step source 全部 AST 解析通过
//   T5 标识符解析：表达式引用 ∈ input 声明 ∪ 内建（INPUT/RESULT/vars/flags/taskScope）
//      —— STEP_RESULTS 跨步骤作用域依赖运行时语义（§6 机械判据）→ 该类 findings 降 WARN
//   T7 saveState/persist 一致性（root defaultSaveState 面保留）：声明 saveState 时 mandatory input 必须 persist
//   load-failure：0 字节/解析失败 → 每模型 FAIL 项（§8），存在即 exit 1
// WARN 封顶通道（新不变式，WI8 differential-green 前不进 summary.fail 与退出码）：
//   N1 choose/if 完全性（缺 otherwise/else → WARN；case match 恒同遮蔽 → WARN）
//   N2 allowFailure/compensation 对账（现语料 0 处 → NOT-APPLICABLE(not-in-corpus)）
//   N3 persistVars/saveState 恢复一致性（step 级 saveState 声明 → WARN）
//   T6 retry 合法性：maxRetryCount 负数/非数值 → WARN
//
// 用法：
//   node tools/task-check.mjs <file.task.xml> [more...]   # 校验
//   node tools/task-check.mjs --self-test                  # 故障注入自检
// 退出码：0 全过；1 有 FAIL（含 load-failure；WARN 不计）；2 用法/IO 错误。

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFileSync } from 'node:fs';
import { parseProgram } from './xlang-expr-parser.mjs';
import { parseXmlLoose } from './xml-loose.mjs';
import { makeCheck, buildReport, renderReport, exitCode as reportExitCode } from './fsm-lib/report.mjs';

const STEP_VARIANTS = new Set(['xpl', 'simple', 'script', 'step', 'if', 'choose', 'decision', 'suspend']);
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

/** 图步骤显式边：next / nextOnError（出边）与 waitSteps（入边来源）→ [{ from, to }] */
function graphEdges(graphEl) {
  const edges = [];
  for (const s of descendants(graphEl)) {
    if (!STEP_VARIANTS.has(s.tag) || !s.attr('name')) continue;
    const name = s.attr('name');
    for (const attr of ['next', 'nextOnError']) {
      const t = s.attr(attr);
      if (t) edges.push({ from: name, to: t, attr });
    }
    const ws = s.attr('waitSteps');
    if (ws) {
      for (const t of ws.split(/[,\s]+/).filter(Boolean)) edges.push({ from: t, to: name, attr: 'waitSteps' });
    }
  }
  return edges;
}

function descendants(node, out = []) {
  for (const c of node.elements?.() ?? []) { out.push(c); descendants(c, out); }
  return out;
}

/** DAG 无环：显式边上的 DFS 找环，返回一个环的节点序列或 null */
export function findCycle(edges) {
  const adj = new Map();
  for (const e of edges) {
    if (!adj.has(e.from)) adj.set(e.from, []);
    adj.get(e.from).push(e.to);
  }
  const WHITE = 0, GRAY = 1, BLACK = 2;
  const color = new Map();
  const stack = [];
  let cycle = null;
  const dfs = (u) => {
    color.set(u, GRAY);
    stack.push(u);
    for (const v of adj.get(u) ?? []) {
      if ((color.get(v) ?? WHITE) === GRAY) {
        cycle = [...stack.slice(stack.indexOf(v)), v];
        return true;
      }
      if ((color.get(v) ?? WHITE) === WHITE && dfs(v)) return true;
    }
    color.set(u, BLACK);
    stack.pop();
    return false;
  };
  for (const u of adj.keys()) if ((color.get(u) ?? WHITE) === WHITE && dfs(u)) break;
  return cycle;
}

export function checkTask(xml, fileName) {
  const findings = [];
  const warns = [];
  const warn = (id, detail) => warns.push(`[${id}] ${detail}`);
  const add = (check, detail = '') => findings.push({ check, detail, model: fileName });
  const root = parseXmlLoose(xml);
  const checks = [];

  // T1/T3
  const steps = collectSteps(root);
  for (const [name, info] of steps) {
    if (info.dup > 0) add('T1/T3 步骤名唯一', `步骤 "${name}" 重复 ${info.dup} 次（嵌套树中同名即冲突）`);
  }
  const stepNames = new Set(steps.keys());

  // ---- T2（WI14 重写：真实 <graph> 元素形态）----
  const graphs = descendants(root).filter((c) => c.tag === 'graph');
  for (const g of graphs) {
    const gName = g.attr('name') ?? '?';
    const gStepNames = new Set(descendants(g).filter((s) => STEP_VARIANTS.has(s.tag) && s.attr('name')).map((s) => s.attr('name')));
    const gFindings = [];
    for (const attr of ['enterSteps', 'exitSteps', 'firstStep']) {
      const v = g.attr(attr);
      if (!v) continue;
      for (const s of String(v).split(',')) {
        const name = s.trim();
        if (name && !gStepNames.has(name)) gFindings.push(`graph "${gName}" ${attr} 含未声明步骤 "${name}"`);
      }
    }
    const edges = graphEdges(g);
    for (const e of edges) {
      if (!gStepNames.has(e.to)) gFindings.push(`graph "${gName}" ${e.attr}: ${e.from} -> ${e.to} 未指向已声明步骤`);
    }
    checks.push(makeCheck('T2 graphMode 引用', gFindings.length ? 'FAIL' : 'PASS', {
      polarity: 'safety',
      approx: 'exact',
      assumptions: ['判定对象 = <graph> 元素属性（enterSteps/exitSteps/firstStep）与显式边（next/nextOnError/waitSteps）', '引用解析对象 = 该 graph 内已声明步骤名全集'],
      message: gFindings.join('; '),
    }));
    if (edges.length) {
      const cycle = findCycle(edges);
      checks.push(makeCheck('T2 graphMode DAG 无环', cycle ? 'FAIL' : 'PASS', {
        polarity: 'safety',
        approx: 'exact',
        assumptions: ['边集 = graph 内显式声明边（next/nextOnError/waitSteps）；隐式数据依赖（STEP_RESULTS 引用）属运行时语义不入图（§6 机械判据）'],
        message: cycle ? `存在环: ${cycle.join(' -> ')}` : '',
      }));
    }
    // 隐式依赖判定依赖运行时语义 → 恒 NOT-APPLICABLE（不冒充可判定）
    if (!edges.length) {
      checks.push(makeCheck('T2 graphMode DAG 无环', 'NOT-APPLICABLE', {
        reason: 'no-explicit-edges',
        message: 'graph 无显式声明边，环判定对象为空',
      }));
    }
  }
  // ---- T4/T5 表达式 ----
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
            if (root_name === 'STEP_RESULTS') {
              // 跨步骤作用域属未差分运行时语义（§6 机械判据）→ WARN 封顶
              warn('T5 STEP_RESULTS 作用域', `${where}: 跨步骤引用 "${n.name}"（作用域语义未差分，WARN）`);
            } else {
              add('T5 标识符解析', `${where}: 未声明输入 "${n.name}"（已声明 input: [${[...inputs].join(',')}]）`);
            }
          }
        }
      });
    } catch (e) {
      add('T4 表达式解析', `${where}: ${e.message}`);
    }
  }

  // ---- T6 retry 合法性（WI14：真实属性 maxRetryCount；负数/非数值 → WARN 封顶）----
  for (const c of descendants(root)) {
    const v = c.attr('maxRetryCount');
    if (v === null || v === undefined) continue;
    const n = Number(v);
    if (Number.isNaN(n) || n < 0) warn('T6 maxRetryCount', `${c.tag}:${c.attr('name') ?? '?'} maxRetryCount=${v} 非法（负数/非数值；retry 语义未差分，WARN）`);
  }

  // ---- T7 saveState/persist 一致性（root defaultSaveState 面保留，FAIL 通道）----
  const saveState = (root.attr('defaultSaveState') ?? 'false') === 'true';
  const t7 = [];
  if (saveState) {
    for (const child of root.elements()) {
      if (child.tag === 'input' && (child.attr('persist') ?? 'true') === 'false' && child.attr('mandatory') === 'true') {
        t7.push(`input "${child.attr('name')}" mandatory=true 但 persist=false，中断恢复后不可用`);
      }
    }
  }
  checks.push(makeCheck('T7 saveState/persist 一致性', t7.length ? 'FAIL' : 'PASS', {
    polarity: 'safety',
    approx: 'exact',
    assumptions: ['判定对象 = root defaultSaveState 属性与顶层 input persist/mandatory 声明（声明面）'],
    message: t7.join('; '),
  }));

  // ---- N1 choose/if 完全性（WARN 封顶，§5 ⑧）----
  for (const c of descendants(root)) {
    if (c.tag === 'choose') {
      const cases = c.elements().filter((x) => x.tag === 'case');
      const hasOtherwise = c.elements().some((x) => x.tag === 'otherwise');
      if (cases.length && !hasOtherwise) warn('N1 choose/if 完全性', `choose "${c.attr('name') ?? '?'}" 无 otherwise（匹配不全时行为未差分，WARN）`);
      const seen = new Map();
      for (const cs of cases) {
        const m = cs.attr('match') ?? '';
        if (seen.has(m)) warn('N1 choose/if 完全性', `choose "${c.attr('name') ?? '?'}" case match "${m}" 与先前 case 相同（首匹配遮蔽，§6 先例，WARN）`);
        else seen.set(m, true);
      }
    }
    if (c.tag === 'if' && !c.elements().some((x) => x.tag === 'else')) {
      warn('N1 choose/if 完全性', `if "${c.attr('name') ?? '?'}" 无 else（条件不满足时行为未差分，WARN）`);
    }
  }

  // ---- N2 allowFailure/compensation 对账（§5 ⑨）：现语料 0 处 → NOT-APPLICABLE ----
  const hasAllowFailure = descendants(root).some((c) => c.attr('allowFailure') !== undefined || c.tag === 'allowFailure');
  const hasCompensation = descendants(root).some((c) => c.tag === 'compensation' || c.attr('compensate') !== undefined);
  checks.push(makeCheck('N2 allowFailure/compensation 对账', 'NOT-APPLICABLE', {
    reason: hasAllowFailure || hasCompensation ? 'declared-but-undiffed' : 'not-in-corpus',
    message: '语料内 allowFailure/compensation 声明面 0 处（WI14 全量实测），对账不可执行',
  }));

  // ---- N3 persistVars/saveState 恢复一致性（§5 ⑨）：step 级 saveState（WARN 封顶）----
  const hasPersistVars = descendants(root).some((c) => c.tag === 'persistVars' || c.attr('persistVars') !== undefined);
  if (!hasPersistVars) {
    checks.push(makeCheck('N3 persistVars/saveState 恢复一致性', 'NOT-APPLICABLE', {
      reason: 'not-in-corpus',
      message: '语料内 persistVars 声明面 0 处（WI14 全量实测），恢复一致性对账不可执行',
    }));
  }
  for (const c of descendants(root)) {
    if (c.attr('saveState') !== undefined && c.attr('saveState') !== null) {
      warn('N3 persistVars/saveState 恢复一致性', `${c.tag}:${c.attr('name') ?? '?'} saveState="${c.attr('saveState')}"（step 级持久化恢复语义未差分，WARN）`);
    }
  }

  // findings → checks（T 组 FAIL 封闭化）
  const byCheck = new Map();
  for (const f of findings) {
    if (!byCheck.has(f.check)) byCheck.set(f.check, []);
    byCheck.get(f.check).push(f.detail);
  }
  for (const [id, details] of byCheck) {
    checks.push(makeCheck(id, 'FAIL', {
      polarity: 'safety',
      approx: 'exact',
      assumptions: ['AST 解析（xlang-expr-parser 受限子集）与嵌套名唯一性为装载/静态面判定，不依赖运行时差分'],
      message: details.slice(0, 6).join('; ') + (details.length > 6 ? ` …（共 ${details.length} 条）` : ''),
    }));
  }

  return { checks, warns, stats: { steps: stepNames.size, exprs: exprs.length, graphs: graphs.length, saveState } };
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

const GRAPH_DANGLING = `<task>
  <steps>
    <graph name="g" enterSteps="ghost" exitSteps="exit">
      <steps>
        <xpl name="exit"><source>return 1</source></xpl>
      </steps>
    </graph>
  </steps>
</task>`;

const GRAPH_CYCLE = `<task>
  <steps>
    <graph name="g" enterSteps="a" exitSteps="b">
      <steps>
        <xpl name="a" next="b"><source>return 1</source></xpl>
        <xpl name="b" next="a"><source>return 2</source></xpl>
      </steps>
    </graph>
  </steps>
</task>`;

const CHOOSE_INCOMPLETE = `<task>
  <input name="x" type="Integer"/>
  <steps>
    <choose name="c">
      <case match="x == 1"><steps><xpl name="r1"><source>return 1</source></xpl></steps></case>
      <case match="x == 1"><steps><xpl name="r2"><source>return 2</source></xpl></steps></case>
    </choose>
  </steps>
</task>`;

const STEP_RESULTS_SCOPE = `<task>
  <input name="x" type="Integer"/>
  <steps>
    <xpl name="s"><source>return STEP_RESULTS.other.outputs.RESULT</source></xpl>
  </steps>
</task>`;

function verdictOf(result, id) { return result.checks.find((c) => c.id === id)?.verdict; }

function selfTest() {
  let failed = 0;
  const g = checkTask(GREEN, 'selftest-green');
  if (g.checks.some((c) => c.verdict === 'FAIL')) { console.error('FAIL 绿模型应全过:', JSON.stringify(g.checks)); failed++; }
  else console.log('PASS selftest-green');

  const b = checkTask(BROKEN, 'selftest-broken');
  if (verdictOf(b, 'T1/T3 步骤名唯一') !== 'FAIL' || verdictOf(b, 'T4 表达式解析') !== 'FAIL' || verdictOf(b, 'T5 标识符解析') !== 'FAIL') {
    console.error('FAIL 注入缺陷应被抓（重复步骤/表达式错误/未声明标识符）:', JSON.stringify(b.checks)); failed++;
  } else console.log('PASS selftest-broken（重复步骤/表达式错误/未声明标识符全部 FAIL）');

  const d = checkTask(GRAPH_DANGLING, 'selftest-graph-dangling');
  if (verdictOf(d, 'T2 graphMode 引用') !== 'FAIL') { console.error('FAIL graph 悬空 enterSteps 应 FAIL:', JSON.stringify(d.checks)); failed++; }
  else console.log('PASS selftest-graph-dangling（graph enterSteps 悬空引用 FAIL）');

  const cy = checkTask(GRAPH_CYCLE, 'selftest-graph-cycle');
  if (verdictOf(cy, 'T2 graphMode DAG 无环') !== 'FAIL' || !JSON.stringify(cy.checks).includes('b -> a')) {
    console.error('FAIL graph 显式边成环应 FAIL:', JSON.stringify(cy.checks)); failed++;
  } else console.log('PASS selftest-graph-cycle（graph 显式边 DAG 环 FAIL）');

  const ch = checkTask(CHOOSE_INCOMPLETE, 'selftest-choose');
  if (!ch.warns.some((x) => x.startsWith('[N1') && x.includes('遮蔽'))) { console.error('FAIL choose case 遮蔽应 WARN:', JSON.stringify(ch.warns)); failed++; }
  if (ch.checks.some((c) => c.verdict === 'FAIL' && c.id.startsWith('N'))) { console.error('FAIL 新不变式不得进 FAIL 通道'); failed++; }
  if (!failed) console.log('PASS selftest-choose（choose case 遮蔽/缺 otherwise WARN，不进 FAIL）');

  const sr = checkTask(STEP_RESULTS_SCOPE, 'selftest-step-results');
  if (verdictOf(sr, 'T5 标识符解析') !== undefined || !sr.warns.some((x) => x.includes('STEP_RESULTS'))) {
    console.error('FAIL STEP_RESULTS 引用应降 WARN 而非 FAIL:', JSON.stringify({ checks: sr.checks, warns: sr.warns })); failed++;
  } else console.log('PASS selftest-step-results（STEP_RESULTS 跨步骤作用域 WARN 封顶）');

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
    const models = [];
    let loadFailures = 0;
    for (const f of files) {
      let result;
      try {
        const xml = readFileSync(f, 'utf8');
        result = checkTask(xml, f);
      } catch (e) {
        // load-failure finding（§8）：0 字节/解析失败不静默跳过（WI14 修复原 L204 裸崩）
        result = {
          checks: [makeCheck('load-failure', 'FAIL', {
            polarity: 'safety', approx: 'exact',
            assumptions: ['文件读取与 xml-loose 解析为装载面判定，不依赖运行时差分'],
            message: `装载失败: ${e.message}`,
          })],
          warns: [], stats: { steps: 0, exprs: 0, graphs: 0, saveState: false },
        };
        loadFailures++;
      }
      models.push({ model: f, checks: result.checks, warns: result.warns, stats: result.stats });
    }
    const report = buildReport({ domain: 'task-check', models: models.map(({ model, checks }) => ({ model, checks })) });
    for (const m of models) {
      const rep = buildReport({ domain: 'task-check', models: [{ model: m.model, checks: m.checks }] });
      console.log(renderReport(rep, {
        totalLine: false,
        extraLines: () => {
          const lines = m.warns.map((x) => `WARN  ${x}`);
          if (m.warns.length) lines.push(`warns=${m.warns.length}`);
          return lines;
        },
      }));
      console.log(`  [stats] steps=${m.stats.steps} exprs=${m.stats.exprs} graphs=${m.stats.graphs} saveState=${m.stats.saveState}`);
    }
    const zeroModels = report.models.length === 0;
    if (zeroModels) console.error('\n[task-check] 被检模型数为 0 —— 判定对象为空，按失败退出');
    const code = zeroModels || reportExitCode(report) !== 0 ? 1 : 0;
    console.log(`\n[task-check] files=${report.models.length} models findings=${report.summary.fail} warns=${models.reduce((a, m) => a + m.warns.length, 0)} loadFailures=${loadFailures}`);
    process.exit(code);
  }
}
