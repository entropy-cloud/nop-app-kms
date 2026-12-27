#!/usr/bin/env node
// code-impact.mjs — 只读反向/多跳代码影响工具（audit 2350 E-3）。
//
// 数据面：analyzed/erp-codegraph/（nop-code 导出摄入，只读消费）。全部结论是
// calls + inheritances + annotationUsages 三个集合上的图代数：NDJSON 流式读 + 内存
// 邻接表，只保留涉链路子图；不读源码、不解析 Java/XPL 语义。
//
// 口径：
//   - 默认 scope = src/main/java 的 JAVA 符号与调用边（与 check-arch-patterns 一致）；
//     --scope all 时 main 与 test 分开输出，不合并计数。
//   - 边带 approx：exact = 调用/继承边解析到具体类型；upper = 声明类型口径（被调方
//     声明在接口或 Abstract* 类上，运行时落点由虚分派/IoC 决定，调用方清单是上界）。
//   - 接口上的 @BizMutation 抽象声明参与虚分派声明类型统计，但不作为「可达动作」。
//   - 遍历缓存防环；--depth 缺省为不限深度的完整闭包，给定 n 时按最小跳数截断并在
//     输出标明 truncated。
//   - 输入解析不到时报 inputs-absent，不静默省略。
//
// 用法:
//   node tools/code-impact.mjs --data analyzed/erp-codegraph (--symbol <qualifiedName[#method]> | --hook <Class.method>)
//     [--depth <n>] [--scope main|all] [--json] [--report <file>]
// 退出码: 0=完成；1=输入解析不到（inputs-absent）或目标歧义；2=用法/IO。

import { createReadStream, existsSync, mkdirSync, writeFileSync } from 'node:fs';
import { createInterface } from 'node:readline';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildKnowledgeReport, makeFact } from './knowledge-report.mjs';

const PROGRAM = 'code-impact.mjs';

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { data: 'analyzed/erp-codegraph', scope: 'main', depth: 0 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
    else if (a === '--symbol') opts.symbol = argv[++i];
    else if (a === '--hook') opts.hook = argv[++i];
    else if (a === '--depth') {
      opts.depth = Number(argv[++i]);
      if (!Number.isInteger(opts.depth) || opts.depth < 0) fail('--depth 需要非负整数（0=不限深度）', 2);
    } else if (a === '--scope') {
      opts.scope = argv[++i];
      if (!['main', 'all'].includes(opts.scope)) fail('--scope 只接受 main|all', 2);
    } else if (a === '--json') opts.json = true;
    else if (a === '--report') opts.report = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.symbol && !opts.hook) fail('必须提供 --symbol <qualifiedName[#method]> 或 --hook <Class.method> 之一', 2);
  if (opts.symbol && opts.hook) fail('--symbol 与 --hook 只能提供一个', 2);
  if (!existsSync(opts.data)) fail(`数据面不存在: ${opts.data}`, 2);
  return opts;
}

const isMainPath = (p) => typeof p === 'string' && p.includes('/src/main/java/');
const isTestPath = (p) => typeof p === 'string' && p.includes('/src/test/');
const scopeOf = (sym) => (isMainPath(sym.filePath) ? 'main' : isTestPath(sym.filePath) ? 'test' : null);
const moduleOf = (p) => /(?:^|\/)module-([a-z][a-z0-9-]*)\//.exec(p || '')?.[1] || null;
// 声明类型口径：接口或 Abstract* 类上的方法 = 虚分派声明，调用方清单是上界
const isDeclaredTypeVirtual = (declType) => !!declType && (declType.kind === 'INTERFACE' || /^(Abstract|Base)/.test(declType.name || ''));

async function* ndjsonRows(file) {
  if (!existsSync(file)) fail(`集合文件缺失: ${file}（先运行 tools/ingest-code-export.mjs）`, 2);
  const rl = createInterface({ input: createReadStream(file, 'utf8'), crlfDelay: Infinity });
  for await (const line of rl) {
    if (line.trim()) yield JSON.parse(line);
  }
}

/**
 * 两遍流式装载：
 *  pass 1 (symbols)：按 scope 保留 id→meta（name/qualifiedName/kind/filePath/declaringSymbolId）、
 *    class→methods 索引、目标候选；
 *  pass 2 (calls/inheritances/annotationUsages)：只保留涉 scope 的边。
 * scope: 'main' | 'all'（all 时 main 与 test 各建一套邻接表，不合并）。
 */
export async function loadGraph(dir, scope) {
  const scopesWanted = scope === 'all' ? ['main', 'test'] : ['main'];
  const g = {};
  for (const s of scopesWanted) {
    g[s] = {
      meta: new Map(), // id -> {name, qualifiedName, kind, filePath, declaringSymbolId}
      methodsByClass: new Map(), // classId -> [{id, name}]
      reverse: new Map(), // calleeId -> [{callerId, callerScopeIrrelevant}]
      inheritances: [], // {subTypeId, superTypeId, superTypeQualifiedName, approx}
      mutations: new Set(), // BizMutation 类实现方法 id
      mutationsOnInterfaceDecl: new Set(),
      usagesCallRows: new Map(), // 方法 id -> usages.ndjson CALL 行数（caller-keyed）
    };
  }

  // pass 1: symbols。--scope all 时 test 图额外保留 main 符号作被调面（meta），
  // 使 test 侧调用 main 方法的跨 scope 边可以单独列出（不并入 main 计数）。
  for await (const s of ndjsonRows(path.join(dir, 'symbols.ndjson'))) {
    if (s.language !== 'JAVA') continue;
    const sc = scopeOf(s);
    if (!sc) continue;
    const stores = [g[sc]].filter(Boolean);
    if (scope === 'all' && sc === 'main' && g.test) stores.push(g.test);
    const meta = {
      id: s.id,
      name: s.name,
      qualifiedName: s.qualifiedName,
      kind: s.kind,
      filePath: s.filePath,
      declaringSymbolId: s.declaringSymbolId ?? null,
    };
    for (const store of stores) {
      store.meta.set(s.id, meta);
      if (s.kind === 'METHOD' && meta.declaringSymbolId) {
        if (!store.methodsByClass.has(meta.declaringSymbolId)) store.methodsByClass.set(meta.declaringSymbolId, []);
        store.methodsByClass.get(meta.declaringSymbolId).push({ id: s.id, name: s.name });
      }
    }
  }

  // pass 2: calls。main 图：两端都 main；test 图：caller 必须是 test 侧（跨 scope
  // 边只进 test 图，test 调用方清单单独列出，不并入 main 计数）。
  for await (const c of ndjsonRows(path.join(dir, 'calls.ndjson'))) {
    for (const sc of scopesWanted) {
      const caller = g[sc].meta.get(c.callerId);
      if (!caller || !g[sc].meta.has(c.calleeId)) continue;
      if (sc === 'test' && scopeOf(caller) !== 'test') continue;
      if (!g[sc].reverse.has(c.calleeId)) g[sc].reverse.set(c.calleeId, []);
      g[sc].reverse.get(c.calleeId).push(c.callerId);
    }
  }
  // pass 2: inheritances（子类型在 scope 内才收；超类型可以是裸类名上界）
  for await (const i of ndjsonRows(path.join(dir, 'inheritances.ndjson'))) {
    for (const sc of scopesWanted) {
      if (g[sc].meta.has(i.subTypeId)) {
        const resolved = g[sc].meta.has(i.superTypeId);
        g[sc].inheritances.push({
          subTypeId: i.subTypeId,
          superTypeId: i.superTypeId,
          superTypeQualifiedName: i.superTypeQualifiedName ?? null,
          approx: resolved ? 'exact' : 'upper',
        });
      }
    }
  }
  // pass 2: annotationUsages（BizMutation；接口抽象声明单独记录，不进可达动作集合）
  for await (const a of ndjsonRows(path.join(dir, 'annotationUsages.ndjson'))) {
    if (a.annotationTypeId !== 'BizMutation') continue;
    for (const sc of scopesWanted) {
      const m = g[sc].meta.get(a.annotatedSymbolId);
      if (!m || m.kind !== 'METHOD') continue;
      if (sc === 'test' && scopeOf(m) !== 'test') continue; // test 图只记 test 侧 mutation
      const declType = g[sc].meta.get(m.declaringSymbolId);
      if (declType && declType.kind === 'INTERFACE') g[sc].mutationsOnInterfaceDecl.add(a.annotatedSymbolId);
      else g[sc].mutations.add(a.annotatedSymbolId);
    }
  }
  // pass 2: usages（WI11 闭包事实源：CALL 行 caller-keyed，symbolId==enclosingSymbolId，
  // 只断言“该方法含调用表达式”，不含被调目标）。reverse 边仍以 calls.ndjson 解析边为准。
  for await (const u of ndjsonRows(path.join(dir, 'usages.ndjson'))) {
    if (u.kind !== 'CALL' || !u.enclosingSymbolId) continue;
    for (const sc of scopesWanted) {
      if (!g[sc].meta.has(u.enclosingSymbolId)) continue;
      g[sc].usagesCallRows.set(u.enclosingSymbolId, (g[sc].usagesCallRows.get(u.enclosingSymbolId) || 0) + 1);
    }
  }
  return { g, scopes: scopesWanted };
}

/**
 * 解析目标方法。返回 {scope, id, meta, declType}；解析不到抛 {inputsAbsent:true}，
 * 多个候选抛 {ambiguous:true, candidates}。
 */
export function resolveTarget(g, scopes, { symbol, hook, testOnly = false }) {
  const candidates = [];
  // 归一化输入形态：
  //   --symbol <qn>#<method> → {classQn, methodName}
  //   --symbol <qualifiedName> → {qualifiedName}（解析不到时退回 <ClassSimpleName>.<method> 形态）
  //   --hook <ClassSimpleName.method> → {classSimpleName, methodName}
  let spec;
  if (symbol) {
    const hash = symbol.indexOf('#');
    if (hash >= 0) spec = { classQn: symbol.slice(0, hash), methodName: symbol.slice(hash + 1) };
    else spec = { qualifiedName: symbol };
  } else {
    const dot = hook.lastIndexOf('.');
    if (dot <= 0) fail(`--hook 形如 <Class.method>: ${hook}`, 2);
    spec = { classSimpleName: hook.slice(0, dot), methodName: hook.slice(dot + 1) };
  }
  for (const sc of scopes) {
    for (const [id, m] of g[sc].meta) {
      if (m.kind !== 'METHOD') continue;
      const declType = m.declaringSymbolId ? g[sc].meta.get(m.declaringSymbolId) : null;
      if (testOnly && (!declType || scopeOf(declType.filePath) !== 'test')) continue;
      let hit = false;
      if (spec.qualifiedName !== undefined) {
        hit = m.qualifiedName === spec.qualifiedName;
        if (!hit) {
          const dot = spec.qualifiedName.lastIndexOf('.');
          if (dot > 0) {
            hit = !!declType && declType.name === spec.qualifiedName.slice(0, dot) && m.name === spec.qualifiedName.slice(dot + 1);
          }
        }
      } else if (spec.classQn !== undefined) {
        hit = !!declType && declType.qualifiedName === spec.classQn && m.name === spec.methodName;
      } else {
        hit = !!declType && declType.kind !== 'METHOD' && declType.name === spec.classSimpleName && m.name === spec.methodName;
      }
      if (hit) {
        candidates.push({ scope: sc, id, meta: m });
      }
    }
  }
  if (candidates.length === 0) {
    const e = new Error(`inputs-absent: 输入在代码图 main${scopes.includes('test') ? '+test' : ''} 作用域内解析不到任何方法`);
    e.inputsAbsent = true;
    throw e;
  }
  if (candidates.length > 1) {
    // main 优先；同 scope 内多个同名目标 → 歧义
    const scoped = candidates.filter((c) => c.scope === scopes[0]);
    const pool = scoped.length > 0 ? scoped : candidates;
    const uniqQn = [...new Set(pool.map((c) => c.meta.qualifiedName))];
    if (uniqQn.length === 1) return finishTarget(g, pool[0]);
    const e = new Error(`ambiguous: ${pool.length} 个候选（${uniqQn.slice(0, 8).join(', ')}${uniqQn.length > 8 ? ' …' : ''}）——用 qualifiedName#method 消歧`);
    e.ambiguous = true;
    e.candidates = uniqQn;
    throw e;
  }
  return finishTarget(g, candidates[0]);
}

function finishTarget(g, c) {
  const gg = g[c.scope];
  return { scope: c.scope, id: c.id, meta: gg.meta.get(c.id), declType: gg.meta.get(gg.meta.get(c.id).declaringSymbolId) ?? null };
}

/** 反向闭包（缓存防环）：从 start 出发沿 reverse 调用边走，返回 Map<方法id, 最小跳数>。 */
export function reverseClosure(reverse, startId, depthLimit) {
  const dist = new Map([[startId, 0]]);
  let frontier = [startId];
  let hop = 0;
  while (frontier.length > 0 && (depthLimit === 0 || hop < depthLimit)) {
    hop++;
    const next = [];
    for (const id of frontier) {
      for (const callerId of reverse.get(id) || []) {
        if (!dist.has(callerId)) {
          dist.set(callerId, hop);
          next.push(callerId);
        }
      }
    }
    frontier = next;
  }
  dist.delete(startId); // start 自身不计入闭包清单（环回到自身另行暴露）
  return { dist, truncated: frontier.length > 0 };
}

/** 子类传递闭包：从声明类型出发沿继承边向下（缓存防环）。边带 approx：
 *  superTypeId 解析到符号 = exact；仅裸类名匹配 = upper（声明类型口径的上界）。 */
export function subclassClosure(inheritances, declTypeId, declTypeMeta, meta, depthLimit) {
  const directOf = new Map(); // key -> [{subTypeId, approx}]
  const keyOf = (i) => (meta.has(i.superTypeId) ? i.superTypeId : i.superTypeQualifiedName ? i.superTypeQualifiedName : `bare:${i.superTypeId}`);
  for (const i of inheritances) {
    const key = keyOf(i);
    if (!directOf.has(key)) directOf.set(key, []);
    directOf.get(key).push({ subTypeId: i.subTypeId, approx: meta.has(i.superTypeId) ? 'exact' : 'upper' });
  }
  const directKeys = [declTypeId, declTypeMeta?.qualifiedName, `bare:${declTypeMeta?.name}`].filter(Boolean);
  const direct = directKeys.flatMap((k) => directOf.get(k) || []);
  const dist = new Map();
  for (const d of direct) {
    const prev = dist.get(d.subTypeId);
    if (!prev || prev.hop > 1) dist.set(d.subTypeId, { hop: 1, approx: d.approx });
  }
  let frontier = direct.map((d) => ({ id: d.subTypeId }));
  let truncated = false;
  let hop = 1;
  while (frontier.length > 0 && (depthLimit === 0 || hop < depthLimit)) {
    hop++;
    const next = [];
    for (const f of frontier) {
      for (const c of directOf.get(f.id) || []) {
        if (!dist.has(c.subTypeId)) {
          dist.set(c.subTypeId, { hop, approx: c.approx });
          next.push({ id: c.subTypeId });
        }
      }
    }
    frontier = next;
  }
  if (frontier.length > 0) truncated = true;
  return { direct, all: dist, truncated };
}

function classAgg(gg, methodIds) {
  const byClass = new Map();
  const byModule = new Map();
  for (const id of methodIds) {
    const m = gg.meta.get(id);
    if (!m) continue;
    const declType = gg.meta.get(m.declaringSymbolId);
    const cls = declType?.qualifiedName ?? '(unknown)';
    byClass.set(cls, (byClass.get(cls) || 0) + 1);
    const mod = moduleOf(m.filePath) ?? '(none)';
    byModule.set(mod, (byModule.get(mod) || 0) + 1);
  }
  const objOf = (map) => Object.fromEntries([...map.entries()].sort((a, b) => (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0)));
  return { byClass: objOf(byClass), byModule: objOf(byModule) };
}

/** 计算一份影响报告（单个 scope 内）。 */
export function computeImpact(gg, target, { depth = 0 } = {}) {
  const virtualDecl = isDeclaredTypeVirtual(target.declType);
  const edgeApprox = virtualDecl ? 'upper' : 'exact';

  // 1. 直接调用方
  const directCallerIds = gg.reverse.get(target.id) || [];
  const directCallers = directCallerIds
    .map((id) => ({ qualifiedName: gg.meta.get(id)?.qualifiedName ?? id, approx: edgeApprox }))
    .sort((a, b) => (a.qualifiedName < b.qualifiedName ? -1 : a.qualifiedName > b.qualifiedName ? 1 : 0));

  // 2. 反向闭包
  const { dist, truncated } = reverseClosure(gg.reverse, target.id, depth);
  const closureAgg = classAgg(gg, dist.keys());

  // 3. 可达 BizModel 动作（接口抽象声明不算动作）
  const actions = [...dist.keys()].filter((id) => gg.mutations.has(id)).map((id) => gg.meta.get(id).qualifiedName).sort();
  const exhaustedFrontier = truncated === false;
  const entryNotInJavaGraph = actions.length === 0 && exhaustedFrontier;

  // WI11 闭包：主题方法的 CALL 表达式出口（usages.ndjson caller-keyed 行数）。
  const usagesCallRows = gg.usagesCallRows.get(target.id) || 0;

  // 4. 虚分派扇出与覆写普查（声明类型的子类与同名覆写）
  let fanout = null;
  if (target.declType) {
    const { direct, all, truncated: tCut } = subclassClosure(gg.inheritances, target.declType.id, target.declType, gg.meta, depth);
    const overriding = [];
    const notOverriding = [];
    for (const [clsId, info] of all) {
      const methods = gg.methodsByClass.get(clsId) || [];
      const hasOverride = methods.some((m) => m.name === target.meta.name);
      const qn = gg.meta.get(clsId)?.qualifiedName ?? clsId;
      (hasOverride ? overriding : notOverriding).push({ qualifiedName: qn, hop: info.hop, approx: info.approx });
    }
    overriding.sort((a, b) => (a.qualifiedName < b.qualifiedName ? -1 : a.qualifiedName > b.qualifiedName ? 1 : 0));
    notOverriding.sort((a, b) => (a.qualifiedName < b.qualifiedName ? -1 : a.qualifiedName > b.qualifiedName ? 1 : 0));
    fanout = {
      declaredType: { qualifiedName: target.declType.qualifiedName, kind: target.declType.kind },
      directSubclasses: direct.length,
      transitiveSubclasses: all.size,
      overridingCount: overriding.length,
      notOverridingCount: notOverriding.length,
      overriding: overriding.map((o) => o.qualifiedName),
      notOverriding: notOverriding.map((o) => o.qualifiedName),
      truncated: truncated || tCut,
    };
  }

  return {
    subject: target.meta.qualifiedName,
    scopeKind: target.scope,
    judgmentDepth: depth === 0 ? 'unlimited' : depth,
    edgeApprox,
    declaredTypeApprox: virtualDecl ? 'upper' : 'exact',
    directCallers,
    reverseClosure: {
      reached: dist.size,
      truncated,
      ...closureAgg,
    },
    reachableActions: {
      count: actions.length,
      actions,
      mutationsOnInterfaceDeclExcluded: gg.mutationsOnInterfaceDecl.size,
      entryNotInJavaGraph,
    },
    callExpressions: { usagesCallRows, leafNoCallExpressions: usagesCallRows === 0 },
    virtualDispatchFanout: fanout,
  };
}

function factOf(kind, subject, value, provenance, { scope, reason } = {}) {
  return makeFact({
    kind,
    subject,
    value,
    epistemic: 'measured',
    provenance,
    derivedFrom: [provenance],
    ...(scope ? { scope } : {}),
    ...(reason ? { reason } : {}),
  });
}

export function buildImpactReport(impacts, provenance) {
  const facts = [];
  for (const imp of impacts) {
    const scopeArg = imp.scopeKind;
    if (imp.inputsAbsent) {
      facts.push(makeFact({
        kind: 'inputs-absent',
        subject: imp.subject,
        value: null,
        state: 'absent',
        epistemic: 'measured',
        provenance,
        derivedFrom: [provenance],
        scope: scopeArg,
        reason: '该 scope 内解析不到输入（inputs-absent）',
      }));
      continue;
    }
    if (imp.crossScopeCallers) {
      facts.push(factOf('test-side-callers', imp.subject, { count: imp.crossScopeCallers.length, callers: imp.crossScopeCallers }, provenance, { scope: scopeArg }));
    }
    facts.push(factOf('direct-callers', imp.subject, { count: imp.directCallers.length, callers: imp.directCallers, approx: imp.edgeApprox }, provenance, { scope: scopeArg }));
    facts.push(factOf('reverse-closure', imp.subject, { judgmentDepth: imp.judgmentDepth, reached: imp.reverseClosure.reached, truncated: imp.reverseClosure.truncated, byClass: imp.reverseClosure.byClass, byModule: imp.reverseClosure.byModule }, provenance, { scope: scopeArg }));
    facts.push(factOf('reachable-actions', imp.subject, { count: imp.reachableActions.count, actions: imp.reachableActions.actions, entryNotInJavaGraph: imp.reachableActions.entryNotInJavaGraph, mutationsOnInterfaceDeclExcluded: imp.reachableActions.mutationsOnInterfaceDeclExcluded }, provenance, { scope: scopeArg }));
    facts.push(factOf('call-expression-presence', imp.subject, { usagesCallRows: imp.callExpressions.usagesCallRows, leafNoCallExpressions: imp.callExpressions.leafNoCallExpressions }, provenance, { scope: scopeArg, reason: imp.callExpressions.leafNoCallExpressions ? 'no call expressions in nop-code usages export (leaf)' : 'call expressions exported in usages.ndjson (caller-keyed)' }));
    if (imp.virtualDispatchFanout) {
      facts.push(factOf('virtual-dispatch-fanout', imp.subject, { declaredType: imp.virtualDispatchFanout.declaredType, directSubclasses: imp.virtualDispatchFanout.directSubclasses, transitiveSubclasses: imp.virtualDispatchFanout.transitiveSubclasses, approx: 'upper' }, provenance, { scope: scopeArg }));
      facts.push(factOf('override-census', imp.subject, { hook: imp.virtualDispatchFanout.declaredType.qualifiedName, overriding: imp.virtualDispatchFanout.overridingCount, notOverriding: imp.virtualDispatchFanout.notOverridingCount, overridingMethods: imp.virtualDispatchFanout.overriding }, provenance, { scope: scopeArg }));
    }
  }
  return buildKnowledgeReport({ domain: 'code-impact', facts });
}

function renderImpact(imp) {
  const L = [];
  L.push(`== scope=${imp.scopeKind} subject=${imp.subject}`);
  if (imp.inputsAbsent) {
    L.push('inputs-absent=true（该 scope 内解析不到输入，不静默省略）');
    for (const c of imp.crossScopeCallers || []) L.push(`  test-side-caller=${c}`);
    return L;
  }
  L.push(`judgment-depth=${imp.judgmentDepth} edge-approx=${imp.edgeApprox}`);
  L.push(`direct-callers=${imp.directCallers.length}`);
  for (const c of imp.directCallers.slice(0, 20)) L.push(`  caller=${c.qualifiedName} approx=${c.approx}`);
  if (imp.directCallers.length > 20) L.push(`  …(+${imp.directCallers.length - 20} more)`);
  L.push(`reverse-closure=${imp.reverseClosure.reached} truncated=${imp.reverseClosure.truncated}`);
  L.push(`closure-modules=${JSON.stringify(imp.reverseClosure.byModule)}`);
  L.push(`reachable-actions=${imp.reachableActions.count} entry-not-in-java-graph=${imp.reachableActions.entryNotInJavaGraph}`);
  L.push(`call-expressions(usages.ndjson)=${imp.callExpressions.usagesCallRows} leaf-no-call-expressions=${imp.callExpressions.leafNoCallExpressions}`);
  for (const a of imp.reachableActions.actions.slice(0, 10)) L.push(`  action=${a}`);
  if (imp.virtualDispatchFanout) {
    const f = imp.virtualDispatchFanout;
    L.push(`declared-type=${f.declaredType.qualifiedName} kind=${f.declaredType.kind}`);
    L.push(`direct-subclasses=${f.directSubclasses} transitive-subclasses=${f.transitiveSubclasses} approx=upper`);
    L.push(`overriding=${f.overridingCount} not-overriding=${f.notOverridingCount}`);
  }
  return L;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const provenance = opts.data.replace(/\/+$/, '');
  const { g, scopes } = await loadGraph(opts.data, opts.scope);
  const subjectLabel = opts.symbol ?? opts.hook;
  const impacts = [];
  if (scopes.length === 1) {
    const target = resolveTarget(g, scopes, { symbol: opts.symbol, hook: opts.hook });
    impacts.push(computeImpact(g[scopes[0]], target, { depth: opts.depth }));
  } else {
    // --scope all：main 与 test 分开解析、分开输出；test 图解析不到 test 侧方法时
    // 给 absent 占位并单独列出 test 侧对 main 目标的调用（不并入 main 计数）。
    const mainTarget = resolveTarget(g, ['main'], { symbol: opts.symbol, hook: opts.hook });
    impacts.push(computeImpact(g.main, mainTarget, { depth: opts.depth }));
    let testTarget = null;
    try {
      testTarget = resolveTarget(g, ['test'], { symbol: opts.symbol, hook: opts.hook, testOnly: true });
    } catch (e) {
      if (!e?.inputsAbsent) throw e;
    }
    if (testTarget) {
      impacts.push(computeImpact(g.test, testTarget, { depth: opts.depth }));
    } else {
      const cross = (g.test.reverse.get(mainTarget.id) || [])
        .map((id) => g.test.meta.get(id)?.qualifiedName ?? id)
        .sort();
      impacts.push({ scopeKind: 'test', subject: subjectLabel, inputsAbsent: true, crossScopeCallers: cross });
    }
  }
  const report = buildImpactReport(impacts, provenance);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    for (const imp of impacts) console.log(renderImpact(imp).join('\n'));
  }
  // exitCode 而非 process.exit：避免 pipe stdout 大 JSON 在 flush 前被截断
  process.exitCode = 0;
}

function invokedDirectly() {
  try {
    return !!process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  main().catch((e) => {
    if (e?.inputsAbsent || e?.ambiguous) fail(e.message, 1);
    fail(e?.message ?? String(e), 2);
  });
}
