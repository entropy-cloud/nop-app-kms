#!/usr/bin/env node
// check-arch-patterns.mjs — 在 nop-code 代码图导出上执行 erp 架构约定判定，输出 check-report-v1。
//
// 权威：docs/architecture/knowledge-query.md（数据面）、
//       erp:docs/architecture/processor-extension-pattern.md + processor-per-mutation-exemption-registry.md（规则正文）。
// 数据面：tools/ingest-code-export.mjs 产出的 analyzed/erp-codegraph/（symbols/calls/annotationUsages）。
//
// 判定对象与边界（诚实口径）：
//   - 范围 = src/main/java 的 Java 符号与调用边；MethodCallFilter 会丢弃常见 getter/size 等调用，
//     因此"出边为 0"记 NOT-APPLICABLE(calls-empty-or-filtered)，不冒充 PASS 也不冒充 FAIL。
//   - callType 等字段不参与判定；不解析表达式语义（循环内写入、金额计算不在本工具范围）。
//   - 豁免登记（processor-per-mutation-exemption-registry.md）为人工面，本工具不读它；
//     命中豁免的条目会以 FAIL 输出，由人按登记裁定后归因（convergence attributed 名单）。
//
// 用法:
//   node tools/check-arch-patterns.mjs --data analyzed/erp-codegraph [--json] [--report <file>] [--facts]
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
  const opts = { data: 'analyzed/erp-codegraph' };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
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
  for (const a of annotations) {
    if (a.annotationTypeId !== 'BizMutation') continue;
    const sym = symbolById.get(a.annotatedSymbolId);
    if (sym && sym.kind === 'METHOD') mutations.push(sym);
  }
  return { symbols, symbolById, outCalls, mutations, javaMain };
}

const ASSUMPTIONS = [
  '代码图覆盖 src/main/java 的 Java 符号与解析出的调用边（MethodCallFilter 丢弃常见 getter/size/equals 类调用）',
  '规则正文以 erp:docs/architecture/processor-extension-pattern.md 与豁免登记为权威；豁免条目命中时输出 FAIL 待人工归因',
];

export function runPatterns(data) {
  const models = [];
  let total = 0;

  // PROC-01 processor-per-mutation：每个 main 作用域 @BizMutation 委托且仅委托 Processor 方法
  {
    const fails = [];
    const na = [];
    let pass = 0;
    for (const m of data.mutations) {
      const outs = data.outCalls.get(m.id) || [];
      if (outs.length === 0) {
        na.push(m.qualifiedName);
        continue;
      }
      const nonProcessor = outs.filter((c) => {
        const decl = data.symbolById.get(c.declaringSymbolId);
        return !decl || !/Processor$/.test(decl.name || '');
      });
      if (nonProcessor.length === 0) {
        pass++;
      } else {
        fails.push(`${m.qualifiedName} → ${nonProcessor.map((c) => c.qualifiedName).join(', ')}`);
      }
    }
    const checks = [];
    if (pass > 0) {
      checks.push(makeCheck('PROC-01 processor-per-mutation', 'PASS', {
        approx: 'exact',
        assumptions: ASSUMPTIONS,
        message: `${pass}/${data.mutations.length} 个 mutation 仅委托 Processor 方法`,
      }));
    }
    for (const f of fails.slice(0, 40)) {
      checks.push(makeCheck(`PROC-01 ${f.split(' → ')[0]}`, 'FAIL', {
        approx: 'exact',
        assumptions: ASSUMPTIONS,
        reason: f,
      }));
    }
    if (na.length > 0 && pass + fails.length === 0) {
      checks.push(makeCheck('PROC-01 processor-per-mutation', 'NOT-APPLICABLE', {
        reason: `calls-empty-or-filtered: 全部 ${na.length} 个 mutation 无可见出边`,
      }));
    } else if (na.length > 0) {
      checks.push(makeCheck('PROC-01 calls-empty-slice', 'NOT-APPLICABLE', {
        reason: `calls-empty-or-filtered: ${na.length} 个 mutation 无可见出边（逐条不裁定）`,
      }));
    }
    total += pass + fails.length + na.length;
    models.push({ model: 'PROC-01 processor-per-mutation', checks });
  }

  // PROC-02 / PROC-03：mutation 的一跳被调方法上的豁免规则 2 与规则 3
  const procFails2 = [];
  const procFails3 = [];
  let procHops = 0;
  for (const m of data.mutations) {
    const outs = data.outCalls.get(m.id) || [];
    for (const callee of outs) {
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
          assumptions: ASSUMPTIONS,
          message: `mutation 一跳 ${procHops} 条被调边无跨模块 Biz 依赖`,
        })
      : makeCheck('PROC-02 exemption-no-cross-domain-biz', 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: procFails2.slice(0, 20).join(' | '),
        })],
  });
  models.push({
    model: 'PROC-03 exemption-no-engine-components',
    checks: [procFails3.length === 0
      ? makeCheck('PROC-03 exemption-no-engine-components', 'PASS', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          message: `mutation 一跳 ${procHops} 条被调边无引擎/派发/计算组件`,
        })
      : makeCheck('PROC-03 exemption-no-engine-components', 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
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
  console.log(`facts: BizMutation(main)=${data.mutations.length} callEdges(java-main)=${[...data.outCalls.values()].reduce((a, b) => a + b.length, 0)}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.data)) fail(`数据面不存在: ${opts.data}（先运行 tools/ingest-code-export.mjs）`, 2);
  const data = loadDataPlane(opts.data);
  if (opts.facts) printFacts(data);
  if (data.mutations.length === 0) {
    fail('零个判定对象（无 main 作用域 @BizMutation）——零输出即失败', 1);
  }
  const { report } = runPatterns(data);
  const code = reportExitCode(report);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderReport(report));
  }
  process.exit(code);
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
