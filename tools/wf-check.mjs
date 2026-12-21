#!/usr/bin/env node
// wf-check.mjs — nop-wf 人工工作流定义（wf.xdef）完备性校验（WI14 语义级升级）。
//
// 检查（对有限步骤图，穷举判定；与 fsm-check / graph-proofs 同一证明框架）：
//   FAIL 通道（control 层图性质，对给定图精确，权威：fsm-proof-toolchain.md §6/§5 WI14 表）：
//     W1 步骤名唯一（step 与 join 均为图节点）
//     W2 startStepName 指向已声明步骤
//     W3 transition to-step / join waitStepNames 引用已声明步骤
//     P1 可达性：从 startStepName 可达所有步骤
//     P2 无死锁：无出边且非信号等待的步骤
//     P4 end 可达：业务流程可终结
//   WARN 封顶通道（新不变式，WI8 differential-green 前不进 summary.fail 与退出码，§5 WI14 表 ④–⑦）：
//     N1 join waitStepNames 缺省图依赖推导（显式值 vs 直接前驱推导，不一致 WARN）
//     N2 splitType 配平（or 多目标首匹配遮蔽 WARN 提示）
//     N3 on-signal↔waitSignals 对账（现语料 0 发出面 → NOT-APPLICABLE(no-signal-emitters)）
//     N4 assignment 完整性（人工步骤应声明 assignment，WARN）
//   load-failure：0 字节/解析失败 → 每模型 FAIL 项（§8），存在即 exit 1。
//
// 图构造口径（WI14）：出边 = step/join 直接 <transition> 子元素 ∪ <ref-actions>/<ref-action>
// 间接指向根级 <actions> 的迁移；join 是多入边汇聚点（注册为图节点）；to-assigned/to-empty
// 运行时退出边计为活出口（口径限制，§5 WI14 表登记）。
//
// 用法：
//   node tools/wf-check.mjs <file.xwf> [...]
//   node tools/wf-check.mjs --self-test
// 退出码：0 全过；1 有 FAIL（含 load-failure；WARN 不计）；2 用法/IO 错误。

import { realpathSync } from 'node:fs';
import { pathToFileURL } from 'node:url';
import { readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { parseXmlLoose } from './xml-loose.mjs';
import { makeCheck, buildReport, renderReport, exitCode as reportExitCode } from './fsm-lib/report.mjs';
import { mergeDelta } from './fsm-lib/semantics.mjs';

// ---- 图模型 ----

/** 单个 <transition> 元素 → 边列表 [{ to?, toEnd?, runtimeExit?, guard? }] */
function transitionEdges(tr) {
  const edges = [];
  // splitType="or" 首匹配选择属未差分运行时语义 → 其边按条件边处理（P1 may-reachable 方向一致）
  const hasGuard = tr.elements().some((t) => t.tag === 'when') || !!tr.attr('when') || tr.attr('splitType') === 'or';
  for (const t of tr.elements()) {
    if (t.tag === 'when') continue;
    if (t.tag === 'to-step' && t.attr('stepName')) edges.push({ to: t.attr('stepName'), guard: hasGuard });
    else if (t.tag === 'to-end') edges.push({ toEnd: true, guard: hasGuard });
    else if (t.tag === 'to-assigned' || t.tag === 'to-empty') edges.push({ runtimeExit: true, guard: hasGuard });
  }
  return edges;
}

/** action 节点的全部 <transition> → 边列表 */
function actionEdges(el) {
  return el.elements().filter((tr) => tr.tag === 'transition').flatMap(transitionEdges);
}

/**
 * buildGraph(root) — 声明面全量建图。
 * 返回 { steps: Map name->info, actions: Map name->edges, startStep }
 * info: { tag, toSteps:Set, toEnd, runtimeExit, hasAssignment, waitSignals,
 *         joinWaitExplicit?:string[], splits:{or:number}, abstract, independent }
 */
export function buildGraph(root) {
  const startEl = root.elements().find((e) => e.tag === 'start');
  const startStep = startEl?.attr('startStepName');
  const stepsEl = root.elements().find((e) => e.tag === 'steps');
  const actions = new Map(); // action name -> edges（根级 <actions>）
  const orSplitSources = [];
  for (const a of root.elements().find((e) => e.tag === 'actions')?.elements() ?? []) {
    if (a.tag === 'action') {
      for (const tr of a.elements()) {
        if (tr.tag !== 'transition') continue;
        const targets = transitionEdges(tr);
        if (tr.attr('splitType') === 'or' && targets.filter((t) => t.to).length >= 2) orSplitSources.push(`action:${a.attr('name')}`);
      }
      actions.set(a.attr('name'), actionEdges(a));
    }
  }
  const steps = new Map();
  let guardEdges = 0;
  if (stepsEl) {
    for (const st of stepsEl.elements()) {
      // join（多入边汇聚点）与 flow（子流程节点，带自身 transition）均为图节点（WI14 修正）
      if (st.tag !== 'step' && st.tag !== 'join' && st.tag !== 'flow') continue;
      const name = st.attr('name');
      const abstract = st.attr('x:abstract') === 'true';
      const independent = st.attr('independent') === 'true';
      const toSteps = new Set();
      let toEnd = false;
      let runtimeExit = false;
      let hasAssignment = false;
      let waitSignals = false;
      let joinWaitExplicit = null;
      const splits = { or: 0 };
      for (const c of st.elements()) {
        if (c.tag === 'assignment') hasAssignment = true;
        if (c.attr('waitSignals')) waitSignals = true;
        // waitStepNames 是 join 元素自身属性（语料实测：join(name/joinType/waitStepNames)）
        const ws = st.tag === 'join' ? st.attr('waitStepNames') : null;
        if (ws) joinWaitExplicit = ws.split(/[,\s]+/).filter(Boolean);
        if (c.tag === 'transition') {
          const splitType = c.attr('splitType');
          const targets = transitionEdges(c);
          if (splitType === 'or' && targets.filter((t) => t.to).length >= 2) splits.or++;
          for (const e of targets) {
            if (e.to) toSteps.add(e.to);
            if (e.toEnd) toEnd = true;
            if (e.runtimeExit) runtimeExit = true;
            if (e.guard) guardEdges++;
          }
        }
        if (c.tag === 'ref-actions') {
          for (const ra of c.elements()) {
            if (ra.tag !== 'ref-action') continue;
            for (const e of actions.get(ra.attr('name')) ?? []) {
              if (e.to) toSteps.add(e.to);
              if (e.toEnd) toEnd = true;
              if (e.runtimeExit) runtimeExit = true;
              if (e.guard) guardEdges++;
            }
          }
        }
      }
      steps.set(name, { tag: st.tag, toSteps, toEnd, runtimeExit, hasAssignment, waitSignals, joinWaitExplicit, splits, abstract, independent });
    }
  }
  return { steps, actions, startStep, guardEdges, orSplitSources };
}

/**
 * loadWorkflow(xml, opts) — 装载为合并后有效模型（§1 Delta 层口径）。
 * 根带 x:extends 时经 mergeDelta 与 base 文档单层合并；base 文本由 opts.resolveBase(virtualPath)
 * 提供，缺失或不可解析时抛错（CLI 降级为 NOT-APPLICABLE(xdsl-extends-unresolved)）。
 */
export function loadWorkflow(xml, opts = {}) {
  const root = parseXmlLoose(xml);
  const virtualBase = root.attr('x:extends');
  if (!virtualBase) return { root, merged: false };
  if (!opts.resolveBase) throw new Error(`x:extends="${virtualBase}" 但未提供 resolveBase`);
  const baseText = opts.resolveBase(virtualBase);
  if (!baseText) throw new Error(`x:extends base 不可解析: ${virtualBase}`);
  const r = mergeDelta({ base: baseText, layers: [], tenant: null });
  return { root: r.root, merged: true, mergeFindings: r.findings };
}

const GRAPH_ASSUMPTIONS = [
  '出边为声明面全量：step/join 直接 transition ∪ ref-action 间接指向根级 actions',
  'join 为多入边汇聚点（图节点），不按线性链处理',
  'to-assigned/to-empty 运行时退出边计为活出口（口径限制：运行时语义未差分，§5 WI14 表登记）',
];

/**
 * checkWorkflow(xml, fileName) — 四态判定面。
 * 返回 { checks, warns, stats }；checks 为 §8 封闭键 check（buildReport 可直接消费）。
 */
export function checkWorkflow(xml, fileName, opts = {}) {
  const warns = [];
  const warn = (id, detail) => warns.push(`[${id}] ${detail}`);
  const root = loadWorkflow(xml, { resolveBase: opts.resolveBase ?? null }).root;
  const { steps, startStep, guardEdges, orSplitSources } = buildGraph(root);
  const checks = [];
  const names = [...steps.keys()];

  if (!steps.size) {
    checks.push(makeCheck('P1 可达性', 'NOT-APPLICABLE', { reason: 'no-steps', message: '模型无步骤节点' }));
    return { checks, warns, stats: { steps: 0, startStep } };
  }

  // W1
  const dup = names.filter((n, i) => names.indexOf(n) !== i);
  checks.push(makeCheck('W1 步骤名唯一', dup.length ? 'FAIL' : 'PASS', {
    polarity: 'safety',
    assumptions: ['步骤节点全集 = <steps> 下 step/join/flow 元素（join/flow 均为图节点）'],
    message: dup.length ? `重复步骤: [${dup.join(',')}]` : '',
  }));

  // W2
  let w2Verdict = 'PASS';
  let w2Msg = '';
  if (!startStep) { w2Verdict = 'FAIL'; w2Msg = 'startStepName 未声明'; }
  else if (!steps.has(startStep)) { w2Verdict = 'FAIL'; w2Msg = `startStepName="${startStep}" 未指向已声明步骤`; }
  checks.push(makeCheck('W2 startStepName 引用', w2Verdict, {
    polarity: 'safety',
    assumptions: ['引用解析对象 = <start startStepName> 属性'],
    message: w2Msg,
  }));

  // W3（含 join waitStepNames 悬空引用）
  const dangling = [];
  for (const [name, s] of steps) {
    for (const t of s.toSteps) if (!steps.has(t)) dangling.push(`${name} -> ${t}`);
    for (const t of s.joinWaitExplicit ?? []) if (!steps.has(t)) dangling.push(`join ${name} waitStepNames -> ${t}`);
  }
  checks.push(makeCheck('W3 transition 引用', dangling.length ? 'FAIL' : 'PASS', {
    polarity: 'safety',
    assumptions: ['to-step stepName 与 join waitStepNames 均按 <steps> 下已声明节点名解析'],
    message: dangling.length ? `悬空引用: ${dangling.join(', ')}` : '',
  }));

  // ---- N1 join waitStepNames 缺省图依赖推导（WARN 封顶，§5 ④）----
  // 直接前驱推导先于图性质判定（推导本身不产生 FAIL）
  const preds = new Map(names.map((n) => [n, []]));
  for (const [name, s] of steps) for (const t of s.toSteps) if (preds.has(t)) preds.get(t).push(name);
  for (const [name, s] of steps) {
    if (s.tag !== 'join') continue;
    const derived = [...new Set(preds.get(name) ?? [])].sort();
    if (s.joinWaitExplicit) {
      const explicit = [...new Set(s.joinWaitExplicit)].sort();
      const same = explicit.length === derived.length && explicit.every((x, i) => x === derived[i]);
      if (!same) warn('N1 join waitStepNames 推导', `join "${name}" 显式 [${explicit.join(',')}] ≠ 图前驱推导 [${derived.join(',')}]（未差分，WARN）`);
    } else {
      warn('N1 join waitStepNames 推导', `join "${name}" 缺省等待集按图前驱推导 = [${derived.join(',')}]（未差分，WARN）`);
    }
  }

  // ---- N2 splitType 配平（WARN 封顶，§5 ⑤）----
  for (const [name, s] of steps) {
    if (s.splits.or) warn('N2 splitType 配平', `步骤 "${name}" 存在 splitType="or" 多目标迁移（首匹配可能遮蔽后续目标，未差分，WARN）`);
  }
  for (const src of orSplitSources) {
    warn('N2 splitType 配平', `${src} 存在 splitType="or" 多目标迁移（首匹配可能遮蔽后续目标，未差分，WARN）`);
  }

  // ---- P1/P2/P4（control 图性质，对给定图精确 → FAIL 通道）----
  // x:abstract 模板步骤不承担图性质义务；independent 分支终结语义未差分 → 豁免 + N5 WARN
  const obligated = names.filter((n) => !steps.get(n).abstract);
  for (const [n, s] of steps) {
    if (s.independent) warn('N5 independent 分支语义', `步骤 "${n}" independent="true"（分支终结/退出语义未差分，图性质义务豁免，WARN）`);
  }
  if (startStep && steps.has(startStep)) {
    const reach = new Set([startStep]);
    const q = [startStep];
    while (q.length) {
      const cur = q.shift();
      for (const t of steps.get(cur)?.toSteps ?? []) {
        if (steps.has(t) && !reach.has(t)) { reach.add(t); q.push(t); }
      }
    }
    const orphans = obligated.filter((n) => !reach.has(n));
    const p1Approx = guardEdges > 0 ? 'over' : 'exact';
    checks.push(makeCheck('P1 可达性', orphans.length ? 'FAIL' : 'PASS', {
      polarity: 'reach',
      approx: p1Approx,
      ...(p1Approx === 'exact' ? { assumptions: GRAPH_ASSUMPTIONS } : {}),
      witness: orphans.length ? `孤立步骤: [${orphans.join(',')}]` : undefined,
      message: p1Approx === 'over' ? 'may-reachable：存在守卫边，判定为过近似（FAIL witness 仅 candidate-counterexample）' : '',
    }));

    const dead = obligated.filter((n) => {
      const s = steps.get(n);
      return s.toSteps.size === 0 && !s.toEnd && !s.runtimeExit && !s.waitSignals && !s.independent;
    });
    checks.push(makeCheck('P2 无死锁', dead.length ? 'FAIL' : 'PASS', {
      polarity: 'safety',
      approx: 'exact',
      assumptions: GRAPH_ASSUMPTIONS,
      message: dead.length ? `无出边步骤: [${dead.join(',')}]` : '',
    }));

    // P4：toEnd / 运行时退出边均计为活出口
    const canEnd = new Set(obligated.filter((n) => steps.get(n).toEnd || steps.get(n).runtimeExit));
    const exempted = (n) => { const s = steps.get(n); return !!s && (s.abstract || s.independent); };
    let changed = true;
    while (changed) {
      changed = false;
      for (const [n, s] of steps) {
        let hitEnd = s.toEnd || s.runtimeExit;
        for (const t of s.toSteps) if (canEnd.has(t) || exempted(t)) hitEnd = true;
        if (hitEnd && !canEnd.has(n)) { canEnd.add(n); changed = true; }
      }
    }
    const trapped = obligated.filter((n) => !canEnd.has(n) && !steps.get(n).independent);
    checks.push(makeCheck('P4 end 可达（可终结）', trapped.length ? 'FAIL' : 'PASS', {
      polarity: 'reach',
      approx: 'exact',
      assumptions: GRAPH_ASSUMPTIONS,
      message: trapped.length ? `无法到达 end: [${trapped.join(',')}]` : '',
    }));
  } else {
    const reason = obligated.length === 0 ? 'abstract-base-model' : 'no-valid-start';
    checks.push(makeCheck('P1 可达性', 'NOT-APPLICABLE', { reason, message: '图性质不判定' }));
    checks.push(makeCheck('P2 无死锁', 'NOT-APPLICABLE', { reason, message: '' }));
    checks.push(makeCheck('P4 end 可达（可终结）', 'NOT-APPLICABLE', { reason, message: '' }));
  }

  // ---- N3 on-signal↔waitSignals 对账（§5 ⑥）：现语料信号发出面 0 处 ----
  const hasWait = names.some((n) => steps.get(n).waitSignals);
  checks.push(makeCheck('N3 on-signal↔waitSignals 对账', 'NOT-APPLICABLE', {
    reason: hasWait ? 'no-signal-emitters' : 'no-wait-signals',
    message: '语料内 on-signal 发出面 0 处（WI14 全量实测），对账不可执行',
  }));

  // ---- N4 assignment 完整性（WARN 封顶，§5 ⑦）----
  const noAssign = names.filter((n) => {
    const s = steps.get(n);
    return !s.hasAssignment && s.toSteps.size === 0 && !s.toEnd && !s.runtimeExit && !s.waitSignals;
  });
  if (noAssign.length) warn('N4 assignment 完整性', `缺少 assignment: [${noAssign.join(',')}]（heuristic，WARN）`);

  return { checks, warns, stats: { steps: steps.size, startStep } };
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

// join 汇聚：两分支经 ref-action 汇入 join，join ref-action 到 end —— 修正后应全绿
const JOIN_GREEN = `<workflow>
  <start startStepName="wf-start"/>
  <end/>
  <steps>
    <step name="wf-start">
      <assignment><actors><actor actorId="1" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition splitType="and">
        <to-step stepName="l"/>
        <to-step stepName="r"/>
      </transition>
    </step>
    <step name="l">
      <assignment><actors><actor actorId="1" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition><to-step stepName="m"/></transition>
    </step>
    <step name="r">
      <assignment><actors><actor actorId="1" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition><to-step stepName="m"/></transition>
    </step>
    <join name="m" joinType="and">
      <assignment><actors><actor actorId="1" actorType="user" actorModelId="a1"/></actors></assignment>
      <transition><to-end/></transition>
    </join>
  </steps>
</workflow>`;

function verdictOf(result, id) { return result.checks.find((c) => c.id === id)?.verdict; }

function selfTest() {
  let failed = 0;
  const g = checkWorkflow(GREEN, 'selftest-green');
  if (g.checks.some((c) => c.verdict === 'FAIL')) { console.error('FAIL 绿模型应全过:', JSON.stringify(g.checks)); failed++; }
  else console.log('PASS selftest-green');

  const b = checkWorkflow(BROKEN, 'selftest-broken');
  const bAll = JSON.stringify(b.checks);
  for (const [id, key] of [['W3 transition 引用', 'ghost'], ['P1 可达性', 'orphan'], ['P4 end 可达（可终结）', 'loop']]) {
    const c = b.checks.find((x) => x.id === id);
    if (c?.verdict !== 'FAIL' || !bAll.includes(key)) { console.error(`FAIL 注入缺陷 "${key}" 应在 ${id} 抓为 FAIL:`, bAll); failed++; }
  }
  if (!failed) console.log('PASS selftest-broken（悬空引用/孤立步骤/不可终结全部 FAIL）');

  const j = checkWorkflow(JOIN_GREEN, 'selftest-join');
  const jAll = JSON.stringify(j.checks);
  if (verdictOf(j, 'P1 可达性') !== 'PASS' || verdictOf(j, 'P2 无死锁') !== 'PASS' || verdictOf(j, 'P4 end 可达（可终结）') !== 'PASS') {
    console.error('FAIL join 汇聚模型（join 多入边 + ref-action 出边）图性质应全 PASS:', jAll); failed++;
  }
  if (!j.warns.some((w) => w.startsWith('[N1'))) { console.error('FAIL join 缺省等待集应产生 N1 WARN:', JSON.stringify(j.warns)); failed++; }
  if (!failed) console.log('PASS selftest-join（join 多入边汇聚 + ref-action 出边建模，图性质 PASS、缺省等待集 WARN）');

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
    const models = [];
    let loadFailures = 0;

    // x:extends base 解析（§1 判定对象 = 合并后有效模型）：候选 _vfs 根 = 模型文件的
    // _vfs 祖先目录 ∪ 所属仓 nop-wf/nop-wf-core/src/main/resources/_vfs ∪ 环境变量 WF_VFS_ROOTS。
    // 口径限制：classpath 顺序未差分，首个命中即用（登记于计划/日志）。
    const vfsRoots = (modelPath) => {
      const roots = [];
      let dir = path.dirname(path.resolve(modelPath));
      while (true) {
        if (path.basename(dir) === '_vfs') roots.push(dir);
        const parent = path.dirname(dir);
        if (parent === dir) break;
        dir = parent;
      }
      const repo = modelPath.match(/^(.*\/(?:nop-entropy|nop-app-erp)\/)/);
      if (repo) {
        // 跨仓 classpath 近似：x:extends base（如 /nop/wf/base/oa.xwf）发布在 entropy 仓，
        // erp 模型同样引用——两个已知 wf-core _vfs 根都作为候选（口径限制，登记于计划）
        roots.push(path.join(repo[1], 'nop-wf', 'nop-wf-core', 'src', 'main', 'resources', '_vfs'));
        const otherRepo = repo[1].includes('nop-app-erp')
          ? repo[1].replace('nop-app-erp', 'nop-entropy')
          : repo[1].replace('nop-entropy', 'nop-app-erp');
        roots.push(path.join(otherRepo, 'nop-wf', 'nop-wf-core', 'src', 'main', 'resources', '_vfs'));
      }
      for (const extra of (process.env.WF_VFS_ROOTS ?? '').split(':').filter(Boolean)) roots.push(extra);
      return roots;
    };
    const resolveBase = (modelPath) => (virtualPath) => {
      const rel = virtualPath.replace(/^\//, '');
      for (const root of vfsRoots(modelPath)) {
        const p = path.join(root, rel);
        try {
          if (statSync(p).isFile()) return readFileSync(p, 'utf8');
        } catch { /* 候选根不命中，继续 */ }
      }
      return null;
    };

    for (const f of files) {
      let result;
      try {
        const xml = readFileSync(f, 'utf8');
        result = checkWorkflow(xml, f, { resolveBase: resolveBase(f) });
      } catch (e) {
        // load-failure finding（§8）：0 字节/解析失败不静默跳过
        result = {
          checks: [makeCheck('load-failure', 'FAIL', {
            polarity: 'safety', approx: 'exact',
            assumptions: ['文件读取与 xml-loose 解析为装载面判定，不依赖运行时差分'],
            message: `装载失败: ${e.message}`,
          })],
          warns: [], stats: { steps: 0, startStep: null },
        };
        loadFailures++;
      }
      models.push({ model: f, checks: result.checks, warns: result.warns, stats: result.stats });
    }
    const report = buildReport({ domain: 'wf-check', models: models.map(({ model, checks }) => ({ model, checks })) });
    for (const m of models) {
      const rep = buildReport({ domain: 'wf-check', models: [{ model: m.model, checks: m.checks }] });
      console.log(renderReport(rep, {
        totalLine: false,
        extraLines: () => {
          const lines = m.warns.map((w) => `WARN  ${w}`);
          if (m.warns.length) lines.push(`warns=${m.warns.length}`);
          return lines;
        },
      }));
      console.log(`  [stats] steps=${m.stats.steps} start=${m.stats.startStep}`);
    }
    const zeroModels = report.models.length === 0;
    if (zeroModels) console.error('\n[wf-check] 被检模型数为 0 —— 判定对象为空，按失败退出');
    const code = zeroModels || reportExitCode(report) !== 0 ? 1 : 0;
    console.log(`\n[wf-check] files=${report.models.length} models findings=${report.summary.fail} warns=${models.reduce((a, m) => a + m.warns.length, 0)} loadFailures=${loadFailures}`);
    process.exit(code);
  }
}
