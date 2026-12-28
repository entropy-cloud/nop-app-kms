#!/usr/bin/env node
// check-biz-param-contract.mjs — 在 nop-code 代码图导出上执行 erp BizModel 参数契约判定，输出 check-report-v1。
//
// 权威：erp:docs-for-ai/03-runbooks/write-bizmodel-method.md（规则正文）：
//   - 「多参数场景：默认使用 @RequestBean + @DataBean DTO，不要用复杂 Map<String, Object> 充当正式接口契约」；
//   - 「save(Map) vs saveEntity(entity)」：save/update 的 Map 入参是平台标准前端数据路径，属白名单豁免。
// 数据面：tools/ingest-code-export.mjs 产出的 analyzed/erp-codegraph/（symbols/annotationUsages）。
//
// 判定对象与边界（诚实口径）：
//   - 范围 = src/main/java 的 Java 方法符号；判定对象 = @BizMutation / @BizQuery 中声明类型为
//     CLASS 的方法实现。声明类型为 INTERFACE 的抽象方法无方法体、不参与判定，只计数报告。
//   - 代码图 signature 保留参数类型（泛型已擦除为简单名），据此识别 raw Map 入参；
//     方法名 ∈ {save, update} 且带 Map 入参记为豁免（平台标准 CRUD 前端路径）。
//   - PARAM-02（raw Map 返回值）默认 warn 面：报表/看板聚合返回 Map 是现行普遍写法，
//     不计入 fail；--strict 时升级为逐条 FAIL。returnType 保留泛型（如 Map<String,Object>）。
//   - 工具只做签名面判定，不解析方法体表达式语义；注解（@Name/@RequestBean）不在 signature
//     中，不影响 Map 识别。
//
// 用法:
//   node tools/check-biz-param-contract.mjs [--data analyzed/erp-codegraph] [--strict] [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或模型为 0（零输出即失败）；2=用法/IO 错误。

import { existsSync, mkdirSync, readFileSync, realpathSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';

const PROGRAM = 'check-biz-param-contract.mjs';

// 平台标准前端 Map 数据路径（write-bizmodel-method.md「save(Map) vs saveEntity(entity)」节）
const STANDARD_MAP_INPUT_NAMES = new Set(['save', 'update']);

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { data: 'analyzed/erp-codegraph', strict: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--data') opts.data = argv[++i];
    else if (a === '--strict') opts.strict = true;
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
// signature 内层参数串按顶层逗号切分（跟踪 <> 深度，兼容未擦除的泛型内逗号）
export function splitParams(inner) {
  const s = inner.trim();
  if (!s) return [];
  const parts = [];
  let depth = 0;
  let cur = '';
  for (const ch of s) {
    if (ch === '<') depth++;
    else if (ch === '>') depth = Math.max(0, depth - 1);
    if (ch === ',' && depth === 0) {
      parts.push(cur.trim());
      cur = '';
      continue;
    }
    cur += ch;
  }
  if (cur.trim()) parts.push(cur.trim());
  return parts.filter(Boolean);
}
// 参数 token → 类型名（去参数名/注解残迹，取首 token）：`java.util.Map<String, Object> data` → `java.util.Map<...`
export function typeOfParam(token) {
  const parts = token.trim().split(/\s+/).filter(Boolean);
  if (parts.length > 1) parts.pop(); // 尾部为参数名
  return parts.join('').replace(/\s+/g, '');
}
export const isMapType = (t) => /^(java\.util\.)?Map(\s*<.*)?$/.test(t);

export function loadDataPlane(dir) {
  const symbols = readNdjson(path.join(dir, 'symbols.ndjson'));
  const annotations = readNdjson(path.join(dir, 'annotationUsages.ndjson'));
  const javaMain = (s) => s && s.language === 'JAVA' && isJavaMainPath(s.filePath);
  const symbolById = new Map(symbols.filter(javaMain).map((s) => [s.id, s]));

  const methods = [];
  const methodsOnInterfaceDecl = [];
  for (const a of annotations) {
    if (a.annotationTypeId !== 'BizMutation' && a.annotationTypeId !== 'BizQuery') continue;
    const sym = symbolById.get(a.annotatedSymbolId);
    if (!sym || sym.kind !== 'METHOD') continue;
    const declType = symbolById.get(sym.declaringSymbolId);
    if (declType && declType.kind === 'INTERFACE') methodsOnInterfaceDecl.push(sym);
    else methods.push(sym);
  }
  return { symbols, symbolById, methods, methodsOnInterfaceDecl };
}

const ASSUMPTIONS = [
  '代码图覆盖 src/main/java 的 Java 方法符号与注解使用；判定对象为 @BizMutation/@BizQuery 的类实现（接口抽象声明已剔除）',
  'signature 参数类型为编译面简单名（泛型擦除、注解不在 signature 中）；Map 识别仅作用于入参类型 token 与 returnType',
  '规则正文以 erp:docs-for-ai/03-runbooks/write-bizmodel-method.md 为权威；save/update 的 Map 入参为平台标准前端数据路径豁免',
];

// 签名面判定：raw Map 入参（豁免名单外）→ FAIL；其余 PASS。
export function runParamChecks(data, { strict = false } = {}) {
  const models = [];
  let mapInputs = 0;

  // PARAM-01 biz-param-no-raw-map：逐条出 check（分母 = 类实现数）
  {
    const checks = [];
    for (const m of data.methods) {
      const sig = m.signature || '';
      const inner = /\((.*)\)/s.exec(sig)?.[1] ?? '';
      const mapParams = splitParams(inner).map(typeOfParam).filter(isMapType);
      if (mapParams.length === 0) {
        checks.push(makeCheck(`PARAM-01 ${m.qualifiedName}`, 'PASS', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          message: '入参无 raw Map',
        }));
        continue;
      }
      mapInputs++;
      if (STANDARD_MAP_INPUT_NAMES.has(m.name)) {
        checks.push(makeCheck(`PARAM-01 ${m.qualifiedName}`, 'NOT-APPLICABLE', {
          reason: `standard-crud-map-input: ${m.name}(Map) 为平台标准前端数据路径（豁免名单）`,
        }));
      } else {
        checks.push(makeCheck(`PARAM-01 ${m.qualifiedName}`, 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: `自定义方法入参为 raw Map（${mapParams.join(', ')}）——应改为 @Name 标量或 @RequestBean/@DataBean DTO`,
        }));
      }
    }
    models.push({ model: 'PARAM-01 biz-param-no-raw-map', checks });
  }

  // PARAM-02 biz-return-no-raw-map：默认 warn 面（聚合返回 Map 为现行普遍写法），--strict 升级 FAIL
  const mapReturns = data.methods.filter((m) => isMapType((m.returnType || '').trim()));
  {
    const checks = mapReturns.map((m) => makeCheck(`PARAM-02 ${m.qualifiedName}`, strict ? 'FAIL' : 'NOT-APPLICABLE', strict
      ? {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: `返回 raw Map（${m.returnType}）——正式接口契约应返回 @DataBean DTO`,
        }
      : { reason: 'warn-plane: 需 --strict 才计入 FAIL（报表/看板聚合返回 Map 为现行普遍写法）' }));
    if (!strict && mapReturns.length > 0) {
      checks.push(makeCheck('PARAM-02 strict-mode-summary', 'PASS', {
        approx: 'exact',
        assumptions: ASSUMPTIONS,
        message: `非严格模式：raw Map 返回 ${mapReturns.length} 处仅入 warn 面，不计 fail`,
      }));
    }
    models.push({
      model: 'PARAM-02 biz-return-no-raw-map',
      checks,
      warns: mapReturns.map((m) => `WARN  ${m.qualifiedName} → ${m.returnType}`),
    });
  }

  return { report: buildReport({ domain: 'biz-param-contract', models }), mapInputs, mapReturns };
}

function printFacts(data) {
  console.log(`facts: bizMethod(main)=${data.methods.length + data.methodsOnInterfaceDecl.length} bizMethodOnClass=${data.methods.length} bizMethodOnInterfaceDecl=${data.methodsOnInterfaceDecl.length}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  if (!existsSync(opts.data)) fail(`数据面不存在: ${opts.data}（先运行 tools/ingest-code-export.mjs）`, 2);
  const data = loadDataPlane(opts.data);
  if (opts.facts) printFacts(data);
  if (data.methods.length === 0) {
    fail('零个判定对象（无 main 作用域 @BizMutation/@BizQuery 类实现）——零输出即失败', 1);
  }
  const { report, mapInputs, mapReturns } = runParamChecks(data, { strict: opts.strict });
  const code = reportExitCode(report);
  console.log(`bizMethodOnClass=${data.methods.length} bizMethodOnInterfaceDecl=${data.methodsOnInterfaceDecl.length} mapInput=${mapInputs} mapReturn=${mapReturns.length} strict=${opts.strict}`);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderReport(report, {
      extraLines: (m) => (m.model === 'PARAM-02 biz-return-no-raw-map' ? m.warns ?? [] : []),
    }));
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
