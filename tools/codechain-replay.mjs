#!/usr/bin/env node
// codechain-replay.mjs — codechain-question-benchmark 的确定性回放助手（只读）。
//
// 每个子命令 = 一道基准题的机械事实：J 面（analyzed/erp-codegraph，nop-code 导出摄入）
// 为主证据，S/M/O 面做声明/归属 join。输出行 `key=value` 即 benchmark expect token。
// 所有结论的边界：调用边解析到声明类型（多态落地由 IoC 装配决定）；调用过滤器会丢
// 常见 getter/size/equals，出边为 0 不裁定。
//
// 用法:
//   node tools/codechain-replay.mjs cc1 --j <codegraph-dir> --s <actions.json>
//   node tools/codechain-replay.mjs cc2 --j <codegraph-dir> --m <model-indexes.json>
//   node tools/codechain-replay.mjs cc3 --j <codegraph-dir> --m <model-indexes.json>
//   node tools/codechain-replay.mjs cc4 --j <codegraph-dir> --s <actions.json>
//   node tools/codechain-replay.mjs cc5 --j <codegraph-dir> --o <orm-indexes.json>
// 退出码: 0=完成；2=用法/IO。

import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const PROGRAM = 'codechain-replay.mjs';

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { cmd: argv[0] };
  for (let i = 1; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--j') opts.j = argv[++i];
    else if (a === '--s') opts.s = argv[++i];
    else if (a === '--m') opts.m = argv[++i];
    else if (a === '--o') opts.o = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.cmd || !/^cc[1-5]$/.test(opts.cmd)) fail('子命令必须是 cc1..cc5', 2);
  for (const [k, need] of [['j', true], ['s', opts.cmd === 'cc1' || opts.cmd === 'cc4'],
    ['m', opts.cmd === 'cc2' || opts.cmd === 'cc3'], ['o', opts.cmd === 'cc5']]) {
    if (need && !opts[k]) fail(`缺少 --${k} <path>`, 2);
    if (need && opts[k] && !existsSync(opts[k])) fail(`路径不存在: ${opts[k]}`, 2);
  }
  return opts;
}

function loadGraph(dir) {
  const rd = f => readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
  const syms = rd('symbols.ndjson');
  const isMain = s => s.language === 'JAVA' && String(s.filePath).includes('/src/main/java/');
  const symById = new Map(syms.filter(isMain).map(s => [s.id, s]));
  const out = new Map();
  for (const c of rd('calls.ndjson')) {
    const a = symById.get(c.callerId), b = symById.get(c.calleeId);
    if (!a || !b) continue;
    if (!out.has(a.id)) out.set(a.id, []);
    out.get(a.id).push(b);
  }
  const mutations = rd('annotationUsages.ndjson')
    .filter(x => x.annotationTypeId === 'BizMutation')
    .map(x => symById.get(x.annotatedSymbolId))
    .filter(s => s && s.kind === 'METHOD');
  return { symById, out, mutations };
}

const ENGINE_CLASS = /(Calculator|Dispatcher|Poster|Generator|Engine|Registry|Provider|Settler|Gateway)$/;
const moduleOf = p => /(?:^|\/)module-([a-z][a-z0-9-]*)\//.exec(p || '')?.[1] || null;

export function cc1({ j, s }) {
  const g = loadGraph(j);
  const declared = JSON.parse(readFileSync(s, 'utf8')).actions.filter(x => x.name === 'cancel');
  const rows = [];
  let resolved = 0, allProcessor = 0;
  for (const x of declared) {
    const m = g.mutations.find(v => v.name === 'cancel'
      && v.qualifiedName.includes(`.${x.entity}BizModel.`));
    if (!m) { rows.push(`${x.entity}=no-biz-model-method`); continue; }
    const outs = g.out.get(m.id) || [];
    if (outs.length === 0) { rows.push(`${x.entity}=no-visible-out-edge`); continue; }
    resolved++;
    const decls = outs.map(o => g.symById.get(o.declaringSymbolId)?.name || '');
    const ok = decls.every(n => /Processor$/.test(n));
    if (ok) allProcessor++;
    rows.push(`${x.entity}=${outs.map(o => o.qualifiedName).join('|')}${ok ? '' : ' [non-processor-callee]'}`);
  }
  console.log(`declared=${declared.length} resolved=${resolved} all-processor=${allProcessor}`);
  for (const r of rows.sort()) console.log(r);
}

export function cc2({ j, m }) {
  const M = JSON.parse(readFileSync(m, 'utf8'));
  const entity = 'app.erp.fin.dao.entity.ErpFinEmployeeAdvance';
  const inModel = Object.keys(M.entityArtifacts).some(k => k === entity);
  console.log(`in-model=${inModel}`);
  const g = loadGraph(j);
  const m2 = g.mutations.find(v => v.qualifiedName === 'app.erp.fin.service.entity.ErpFinEmployeeAdvanceBizModel.cashRepay');
  if (!m2) fail('cashRepay BizModel 方法不在代码图主范围', 1);
  const delegate = (g.out.get(m2.id) || []).map(o => o.qualifiedName)
    .filter(n => /Dispatcher|Processor$/.test(n)).sort();
  console.log(`delegate=${delegate[0] ?? 'none'}`);
}

export function cc3({ j, m }) {
  const M = JSON.parse(readFileSync(m, 'utf8'));
  const g = loadGraph(j);
  const classes = new Map();
  const entities = new Set();
  for (const mut of g.mutations) {
    for (const o of (g.out.get(mut.id) || [])) {
      const d = g.symById.get(o.declaringSymbolId);
      if (!d || !ENGINE_CLASS.test(d.name)) continue;
      classes.set(d.name, (classes.get(d.name) || 0) + 1);
      const ent = mut.qualifiedName.match(/entity\.(\w+)BizModel\./)?.[1];
      if (ent && Object.keys(M.entityArtifacts).some(k => k.endsWith('.' + ent))) entities.add(ent);
    }
  }
  console.log(`engine-classes=${classes.size} engine-hits=${[...classes.values()].reduce((a, b) => a + b, 0)}`);
  console.log(`entities-in-model=${entities.size}`);
  for (const [k, v] of [...classes.entries()].sort()) console.log(`engine=${k} hits=${v}`);
}

export function cc4({ j, s }) {
  const g = loadGraph(j);
  const declared = JSON.parse(readFileSync(s, 'utf8')).actions.filter(x => x.name === 'approve');
  const entities = [...new Set(declared.map(x => x.entity))];
  let resolved = 0;
  for (const e of entities) {
    if (g.mutations.some(v => v.name === 'approve' && v.qualifiedName.includes(`.${e}BizModel.`))) resolved++;
  }
  console.log(`declared=${declared.length} resolved=${resolved} platform-handled=${entities.length - resolved}`);
}

export function cc5({ j, o }) {
  const O = JSON.parse(readFileSync(o, 'utf8'));
  const g = loadGraph(j);
  const mod = moduleOf;
  let cross = 0;
  const modules = new Set();
  for (const mut of g.mutations) {
    modules.add(mod(mut.filePath));
    for (const callee of (g.out.get(mut.id) || [])) {
      const d = g.symById.get(callee.declaringSymbolId);
      const my = mod(mut.filePath), other = mod(callee.filePath);
      if (my && other && my !== other && /Biz$/.test(d?.name || '')) cross++;
    }
  }
  const advFin = O.relations.filter(r => r.from.endsWith('.ErpFinEmployeeAdvance') && r.to.includes('.ErpFin')).length;
  console.log(`mutations-checked=${g.mutations.length} cross-module-biz=${cross}`);
  console.log(`adv-fin-relations=${advFin}`);
}

const opts = parseArgs(process.argv.slice(2));
({ cc1, cc2, cc3, cc4, cc5 })[opts.cmd](opts);
