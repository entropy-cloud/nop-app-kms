#!/usr/bin/env node
// check-arch-patterns.mjs — 在 nop-code 代码图导出上执行 erp 架构约定判定，输出 check-report-v1。
//
// 权威：docs/architecture/knowledge-query.md（数据面）、
//       erp:docs/architecture/processor-extension-pattern.md + processor-per-mutation-exemption-registry.md（规则正文）。
// 数据面：tools/ingest-code-export.mjs 产出的 analyzed/erp-codegraph/（symbols/calls/annotationUsages）。
//
// 判定对象与边界（诚实口径，2350 audit §2.5(c)/§4.6 实测口径）：
//   - 范围 = src/main/java 的 Java 符号与调用边；判定对象 = @BizMutation 中声明类型为
//     CLASS 的方法实现（bizMutationOnClass）。声明类型为 INTERFACE 的抽象方法（472 个）
//     无方法体、不参与判定，只计数报告（bizMutationOnInterfaceDecl），不计入分母。
//   - "出边为 0"的类实现按实测归因记 NOT-APPLICABLE(calls-empty)：该 mutation 无 main
//     调用出边；工具不对缺失原因下结论（不声称 MethodCallFilter 丢弃——过滤器默认关闭）。
//   - 判定深度 --depth <n>（默认 1，保持一跳行为）：PROC-02 / PROC-03 在深度 > 1 时
//     按调用图传递闭包（缓存防环）计算命中，PASS/FAIL 均在 assumptions 附 judgmentDepth。
//   - callType 等字段不参与判定；不解析表达式语义（循环内写入、金额计算不在本工具范围）。
//   - 豁免登记（processor-per-mutation-exemption-registry.md）为人工面，本工具不读它；
//     命中豁免的条目会以 FAIL 输出，由人按登记裁定后归因（convergence attributed 名单）。
//
// 用法:
//   node tools/check-arch-patterns.mjs --data analyzed/erp-codegraph [--depth <n>] [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或模型为 0（零输出即失败）；2=用法/IO 错误。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';

const PROGRAM = 'check-arch-patterns.mjs';
const HERE = path.dirname(fileURLToPath(import.meta.url));

// 豁免判定规则 3 的组件后缀（processor-per-mutation-exemption-registry.md 判定规则 3）
const ENGINE_CLASS_SUFFIX = /(Calculator|Dispatcher|Poster|Generator|Engine|Registry|Provider|Settler|Gateway)$/;
// 跨域业务接口：其他域的 I*Biz / *Biz
const BIZ_CLASS_SUFFIX = /(I[A-Z][A-Za-z]+Biz|[A-Z][A-Za-z]+Biz)$/;

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { data: 'analyzed/erp-codegraph', depth: 1 };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
    else if (a === '--depth') {
      opts.depth = Number(argv[++i]);
      if (!Number.isInteger(opts.depth) || opts.depth < 1 || opts.depth > 20) fail('--depth 需要 1..20 的整数', 2);
    }
    else if (a === '--json') opts.json = true;
    else if (a === '--facts') opts.facts = true;
    else if (a === '--report') opts.report = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  return opts;
}

function readNdjson(file) {
  if (!existsSync(file)) fail(`集合文件缺失: ${file}（先运行 tools/ingest-code-export.mjs）`, 2);
  return readFileSync(file, 'utf8').split('\n').filter((l) => l.trim()).map((l) => JSON.parse(l));
}

const isJavaMainPath = (p) => typeof p === 'string' && p.includes('/src/main/java/');
// module-sales/... → sales；非 module- 前缀 → null
function moduleOf(filePath) {
  const m = /(?:^|\/)module-([a-z][a-z0-9-]*)\//.exec(filePath || '');
  return m ? m[1] : null;
}

export function loadDataPlane(dir) {
  const symbols = readNdjson(path.join(dir, 'symbols.ndjson'));
  const calls = readNdjson(path.join(dir, 'calls.ndjson'));
  const annotations = readNdjson(path.join(dir, 'annotationUsages.ndjson'));
  const byId = new Map(symbols.map((s) => [s.id, s]));
  const javaMain = (s) => s && s.language === 'JAVA' && isJavaMainPath(s.filePath);
  const symbolById = new Map([...byId].filter(([id, s]) => javaMain(s)));

  const outCalls = new Map(); // callerId -> [{callee, call}]
  for (const c of calls) {
    const caller = symbolById.get(c.callerId);
    const callee = symbolById.get(c.calleeId);
    if (!caller || !callee) continue; // 范围外（test/非 java）不参与判定
    if (!outCalls.has(caller.id)) outCalls.set(caller.id, []);
    outCalls.get(caller.id).push(callee);
  }
  const mutations = [];
  const mutationsOnInterfaceDecl = [];
  for (const a of annotations) {
    if (a.annotationTypeId !== 'BizMutation') continue;
    const sym = symbolById.get(a.annotatedSymbolId);
    if (!sym || sym.kind !== 'METHOD') continue;
    const declType = symbolById.get(sym.declaringSymbolId);
    if (declType && declType.kind === 'INTERFACE') mutationsOnInterfaceDecl.push(sym);
    else mutations.push(sym);
  }
  return { symbols, symbolById, outCalls, mutations, mutationsOnInterfaceDecl, javaMain };
}

const ASSUMPTIONS = [
  '代码图覆盖 src/main/java 的 Java 符号与解析出的调用边；判定对象为 @BizMutation 的类实现（接口抽象声明已剔除）',
  '零出边切片按实测归因（calls-empty：该 mutation 无 main 出边），不对缺失原因下结论',
  '规则正文以 erp:docs/architecture/processor-extension-pattern.md 与豁免登记为权威；豁免条目命中时输出 FAIL 待人工归因',
];

// 传递闭包（防环）：从 start 方法出发沿 main 调用出边走 1..depth 跳，
// 返回 Map<方法id, 最小跳数>（start 自身在环上回到自身时也计入）。
export function transitiveClosure(outCalls, startId, depth) {
  const dist = new Map();
  let frontier = [startId];
  for (let hop = 1; hop <= depth; hop++) {
    const next = [];
    for (const id of frontier) {
      for (const callee of outCalls.get(id) || []) {
        if (callee.id === startId) dist.set(startId, Math.min(dist.get(startId) ?? Infinity, hop));
        else if (!dist.has(callee.id)) {
          dist.set(callee.id, hop);
          next.push(callee.id);
        }
      }
    }
    frontier = next;
    if (frontier.length === 0) break;
  }
  return dist;
}

export function runPatterns(data, { depth = 1 } = {}) {
  const models = [];
  let total = 0;

  // PROC-01 processor-per-mutation：每个 main 作用域 @BizMutation 委托且仅委托 Processor 方法
  // 判定对象逐条出 check（分母 = 类实现数；接口抽象声明已在装载层剔除），使
  // 模型 summary 恒等式 applicable + notApplicable = 判定对象数（2350 audit §2.5(c) 验收口径）。
  {
    const checks = [];
    for (const m of data.mutations) {
      const outs = data.outCalls.get(m.id) || [];
      if (outs.length === 0) {
        checks.push(makeCheck(`PROC-01 ${m.qualifiedName}`, 'NOT-APPLICABLE', {
          reason: 'calls-empty: 该 mutation 无 main 出边（按实测归因，不对缺失原因下结论）',
        }));
        continue;
      }
      const nonProcessor = outs.filter((c) => {
        const decl = data.symbolById.get(c.declaringSymbolId);
        return !decl || !/Processor$/.test(decl.name || '');
      });
      if (nonProcessor.length === 0) {
        checks.push(makeCheck(`PROC-01 ${m.qualifiedName}`, 'PASS', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          message: '仅委托 Processor 方法',
        }));
      } else {
        checks.push(makeCheck(`PROC-01 ${m.qualifiedName}`, 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: `${m.qualifiedName} → ${nonProcessor.map((c) => c.qualifiedName).join(', ')}`,
        }));
      }
    }
    total += checks.length;
    models.push({ model: 'PROC-01 processor-per-mutation', checks });
  }

  // PROC-02 / PROC-03：mutation 的一跳被调方法上的豁免规则 2 与规则 3
  const procFails2 = [];
  const procFails3 = [];
  let procHops = 0;
  const depthAssumptions = [...ASSUMPTIONS, `judgmentDepth=${depth}（1=一跳；>1 按调用图传递闭包，缓存防环）`];
  for (const m of data.mutations) {
    const reach = depth === 1 ? null : transitiveClosure(data.outCalls, m.id, depth);
    const targets = depth === 1
      ? (data.outCalls.get(m.id) || [])
      : [...reach.keys()].map((id) => data.symbolById.get(id)).filter(Boolean);
    for (const callee of targets) {
      const decl = data.symbolById.get(callee.declaringSymbolId);
      if (!decl) continue;
      procHops++;
      const myModule = moduleOf(m.filePath);
      // 规则 2：跨域编排 —— 被调类是 Biz 接口/实现且模块归属不同
      if (BIZ_CLASS_SUFFIX.test(decl.name || '')) {
        const calleeModule = moduleOf(callee.filePath);
        if (calleeModule && myModule && calleeModule !== myModule) {
          procFails2.push(`${m.qualifiedName}（${myModule}）→ ${callee.qualifiedName}（${calleeModule}）`);
        }
      }
      // 规则 3：引擎/派发/计算组件
      if (ENGINE_CLASS_SUFFIX.test(decl.name || '')) {
        procFails3.push(`${m.qualifiedName} → ${decl.name}.${callee.name}`);
      }
    }
  }
  models.push({
    model: 'PROC-02 exemption-no-cross-domain-biz',
    checks: [procFails2.length === 0
      ? makeCheck('PROC-02 exemption-no-cross-domain-biz', 'PASS', {
          approx: 'exact',
          assumptions: depthAssumptions,
          message: `判定深度=${depth}: 跨模块 Biz 命中对象 0 处（被调面 ${procHops} 个方法；声明深度上无对象，不冒充全图结论）`,
        })
      : makeCheck('PROC-02 exemption-no-cross-domain-biz', 'FAIL', {
          approx: 'exact',
          assumptions: depthAssumptions,
          message: `判定深度=${depth}: 跨模块 Biz 命中对象 ${procFails2.length} 处`,
          reason: procFails2.slice(0, 20).join(' | '),
        })],
  });
  models.push({
    model: 'PROC-03 exemption-no-engine-components',
    checks: [procFails3.length === 0
      ? makeCheck('PROC-03 exemption-no-engine-components', 'PASS', {
          approx: 'exact',
          assumptions: depthAssumptions,
          message: `判定深度=${depth}: 引擎组件命中对象 0 处（被调面 ${procHops} 个方法；声明深度上无对象，不冒充全图结论）`,
        })
      : makeCheck('PROC-03 exemption-no-engine-components', 'FAIL', {
          approx: 'exact',
          assumptions: depthAssumptions,
          message: `判定深度=${depth}: 引擎组件命中对象 ${procFails3.length} 处`,
          reason: procFails3.slice(0, 20).join(' | '),
        })],
  });

  return { report: buildReport({ domain: 'arch-patterns', models }), total };
}

function printFacts(data) {
  const kinds = {};
  for (const s of data.symbols) {
    if (s.language === 'JAVA' && isJavaMainPath(s.filePath)) kinds[s.kind] = (kinds[s.kind] || 0) + 1;
  }
  console.log(`facts: symbols(java-main)=${Object.values(kinds).reduce((a, b) => a + b, 0)} kinds=${JSON.stringify(kinds)}`);
  console.log(`facts: BizMutation(main)=${data.mutations.length + data.mutationsOnInterfaceDecl.length} bizMutationOnClass=${data.mutations.length} bizMutationOnInterfaceDecl=${data.mutationsOnInterfaceDecl.length} callEdges(java-main)=${[...data.outCalls.values()].reduce((a, b) => a + b.length, 0)}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.data)) fail(`数据面不存在: ${opts.data}（先运行 tools/ingest-code-export.mjs）`, 2);
  const data = loadDataPlane(opts.data);
  if (opts.facts) printFacts(data);
  if (data.mutations.length === 0) {
    fail('零个判定对象（无 main 作用域 @BizMutation）——零输出即失败', 1);
  }
  const { report } = runPatterns(data, { depth: opts.depth });
  const code = reportExitCode(report);
  // 判定对象拆分（仅在工具输出内报告；不写入 analyzed/）
  const splitLine = `bizMutationOnClass=${data.mutations.length} bizMutationOnInterfaceDecl=${data.mutationsOnInterfaceDecl.length} judgmentDepth=${opts.depth}`;
  console.log(splitLine);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderReport(report));
  }
  // 用 exitCode 而非 process.exit：pipe stdout 是异步写，process.exit 会截断
  // 尚未 flush 的大 JSON 输出（exitCode 让进程自然退出并完成 flush）。
  process.exitCode = code;
}

function invokedDirectly() {
  try {
    return process.argv[1] && fileURLToPath(import.meta.url) === realpathSync(process.argv[1]);
  } catch {
    return false;
  }
}

if (invokedDirectly()) {
  try {
    main();
  } catch (e) {
    fail(e?.message ?? String(e), 2);
  }
}
