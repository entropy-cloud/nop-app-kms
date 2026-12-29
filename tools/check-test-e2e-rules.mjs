#!/usr/bin/env node
// check-test-e2e-rules.mjs — 在 erp 仓库测试面上执行测试纪律/E2E 纪律判定（台账工具 4，7 簇），输出 check-report-v1。
//
// 权威来源：
//   - kms:docs/analysis/2026-12-29-erp-rule-checker-gap-ledger.md「工具 4」节（7 簇规则清单与 priority）；
//   - erp:docs/testing/e2e-runbook.md「E2E 编写规范（强制）」节（选择器纪律、/r/ REST 断言、页面数据访问约定）。
//
// 数据面（erp 仓库实测确认的路径）：
//   - <repo>/**/src/test/**/*.java（排除 _gen/、target/、node_modules/）——Java 测试纪律 4 簇；
//   - <repo>/tests/e2e/**/*spec.ts（含 *.flux-spec.ts，/spec\.ts$/ 匹配）——E2E 纪律 3 簇。
//
// 重叠裁定（台账 §待复核 第 7 项）：E2E-SELECTOR-IN-SPEC vs erp tools/check-e2e-page-structure.mjs。
//   实测该工具只读 module-*/erp-*-web 的 .flux.yaml 页面源（/r/ 直链、@mutation、messages 等结构断言），
//   完全不读取 tests/e2e/**/*.spec.ts——spec 选择器纪律未被覆盖，裁定：保留本工具内实现（不移出）。
//
// 判定口径与诚实边界：
//   - TEST-GRAPHQL-ENGINE：判定对象 = 代码面（剥注释后）引用 *BizModel 类型的 src/test Java 文件
//     （getBeanByType(...BizModel.class) / new XxxBizModel( / BizModel 类型声明）；同文件出现
//     IGraphQLEngine/executeRpc/GraphQLEngine → PASS，否则 FAIL。approx=over：注释剥离后的正则仍可能
//     误纳非调用性引用（如泛型/类型参数），命中须人工复核。
//   - TEST-AUTOTEST-CONFIG：判定对象 = extends JunitAutoTestCase 的 Java 文件；带 @NopTestConfig →
//     PASS，否则 FAIL。approx=exact（extends 与注解均在单行/块声明面，封闭世界假设见 ASSUMPTIONS）。
//   - TEST-REQUEST-MAPCLASS：判定对象 = 出现 executeRpc( 的 Java 文件；含 ApiRequest.class → FAIL，
//     否则 PASS。approx=exact（字面类型 token 检索）。
//   - TEST-VAR-PASSTHROUGH：判定对象 = src/test Java 文件中「手动提取」命中
//     ((Map<...>) x.getData()).get(...) 形态 ≥2 处者 → FAIL（多步链应走 _cases 录制 + @var: 传递）；
//     ≤1 处为合法单步断言面，记 PASS（WI2：该边界写入 reason 降噪，登记 §17）。approx=over。
//   - E2E-SELECTOR-IN-SPEC（WI2 依登记 §18）：判定对象 = spec.ts 文件；命中 data-slot / .cxd- /
//     data-testid / page.locator( 之一 → FAIL（runbook：框架选择器只允许存在于 adapter/PageObject
//     层）；diag*/dbg*/_exploration/visual 快照面（调试/探索/视觉回归 spec）在用户裁定容忍度前
//     降 warn（不进 FAIL/棘轮），业务面维持 FAIL。approx=over。
//   - E2E-GRAPHQL-ASSERT（WI2 依登记 §19）：判定对象 = spec.ts 文件；同文件出现 graphql URL
//     字面量且出现拦截/断言 API → FAIL；tests/e2e/examples/ 模板示范路径白名单 PASS；diag*
//     调试 spec 待用户裁定维持 FAIL（不落地白名单）。approx=over。
//   - E2E-CLEANUP-ARTIFACTS（WI2 依登记 §20，建议 B）：判定对象 = 含自建产物形态的 spec.ts；
//     同文件清理形态或 import 的 cleanup*/runP2pChain 类共享 helper 符号 → PASS（清理经共享
//     helper teardown），否则 FAIL。approx=under：helper 导入识别后残余 under 面收窄，命中须复核。
//
// 用法:
//   node tools/check-test-e2e-rules.mjs --repo /path/to/nop-app-erp [--json] [--report <file>] [--facts]
// 退出码: 0=无 FAIL；1=存在 FAIL 或判定对象为 0（零输出即失败）；2=用法/IO 错误。
// WI18 棘轮（模式 b）：[--emit-baseline <file>] 写快照（exit 0）；[--baseline <file>] 计数版子集对账（绿 0 / 红 1）；
//   两旗标缺省时行为不变（FAIL 即 exit 1）。语义权威 tools/lib/ratchet-baseline.mjs。

import { existsSync, mkdirSync, readdirSync, readFileSync, realpathSync, statSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

import { buildReport, exitCode as reportExitCode, makeCheck, renderReport } from './fsm-lib/report.mjs';
import { applyBaselineMode } from './lib/ratchet-baseline.mjs';

const PROGRAM = 'check-test-e2e-rules.mjs';

const EXCLUDE_DIRS = new Set(['_gen', 'target', 'node_modules', '.git']);

const ASSUMPTIONS = [
  '数据面 = repo 内 **/src/test/**/*.java（排除 _gen/target/node_modules）+ tests/e2e/**/*spec.ts，均为纯文本正则扫描，不做编译/语法解析',
  'Java 判定前剥除 // 与 /* */ 注解外注释；字符串字面量内的命中不区分（over-approx 已在口径声明）',
  '规则正文以台账工具 4 节与 erp e2e-runbook「E2E 编写规范（强制）」为权威；近似方向逐簇声明，FAIL 命中须人工复核后才可整改',
];

function fail(msg, code) {
  console.error(`${PROGRAM}: ${msg}`);
  process.exit(code);
}

function parseArgs(argv) {
  const opts = { repo: null, json: false, report: null, facts: false };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a === '--repo') opts.repo = argv[++i];
    else if (a === '--json') opts.json = true;
    else if (a === '--facts') opts.facts = true;
    else if (a === '--report') opts.report = argv[++i];
    else if (a === '--emit-baseline') opts.emitBaseline = argv[i + 1] && !argv[i + 1].startsWith('--') ? argv[++i] : true;
    else if (a === '--baseline') opts.baseline = argv[++i];
    else fail(`未知参数 ${a}`, 2);
  }
  if (!opts.repo) fail('缺少 --repo <erp 仓库路径>', 2);
  if (!existsSync(opts.repo)) fail(`--repo 路径不存在: ${opts.repo}`, 2);
  return opts;
}

function walk(dir, out) {
  let entries;
  try {
    entries = readdirSync(dir, { withFileTypes: true });
  } catch {
    return out;
  }
  for (const e of entries) {
    if (e.name.startsWith('.') && e.name !== '.' && EXCLUDE_DIRS.has(e.name)) continue;
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      if (EXCLUDE_DIRS.has(e.name)) continue;
      walk(full, out);
    } else if (e.isFile()) {
      out.push(full);
    }
  }
  return out;
}

function rel(repo, file) {
  return path.relative(repo, file).split(path.sep).join('/');
}

function read(repo, file) {
  try {
    return readFileSync(file, 'utf8');
  } catch (e) {
    fail(`读取失败 ${rel(repo, file)}: ${e.message}`, 2);
  }
}

// 剥除 Java 块注释与行注释（保留字符串字面量不做特殊处理——已在诚实边界声明为 over）。
export function stripJavaComments(text) {
  return text.replace(/\/\*[\s\S]*?\*\//g, ' ').replace(/(^|[^:])\/\/[^\n]*/g, '$1');
}

export function collectDataPlane(repo) {
  const all = walk(repo, []);
  const javaTests = all.filter((f) => {
    const r = rel(repo, f);
    return r.includes('/src/test/') && r.endsWith('.java');
  });
  const specs = all.filter((f) => {
    const r = rel(repo, f);
    return r.startsWith('tests/e2e/') && /spec\.ts$/.test(r);
  });
  return { javaTests, specs };
}

const ENGINE_RE = /IGraphQLEngine|executeRpc\s*\(|GraphQLEngine/;
const BIZMODEL_EXEC_RE = /getBeanByType\s*\(\s*[\w.]+BizModel\b|new\s+\w+BizModel\s*\(|\b[A-Z]\w*BizModel\s+\w+\s*[=;]/;
const JUNIT_AUTO_RE = /extends\s+JunitAutoTestCase/;
const NOP_TEST_CONFIG_RE = /@NopTestConfig/;
const EXECUTE_RPC_RE = /executeRpc\s*\(/;
const API_REQUEST_RE = /ApiRequest\s*\.\s*class/;
// 「手动提取」形态：...getData()).get(...)（弱语法面，over-approx 已声明）
const MANUAL_EXTRACT_RE = /getData\s*\(\s*\)\s*\)\s*\.\s*get\s*\(/;

const SELECTOR_RES = [
  [/data-slot/, 'data-slot'],
  [/\.cxd-/, '.cxd-*'],
  [/data-testid/, 'data-testid'],
  [/page\.locator\s*\(/, 'page.locator('],
];
const GRAPHQL_URL_RE = /['"`]\/graphql['"`]|\/graphql\b/;
const GRAPHQL_INTERCEPT_RE = /waitForRequest\s*\(|waitForResponse\s*\(|page\.route\s*\(|page\.on\s*\(\s*['"](?:request|response)['"]/;
const SPEC_CREATE_RE = /createViaSave\s*\(|__create\b|__save\b|\.create\s*\(/;
const SPEC_CLEAN_RE = /__delete\b|deleteById\s*\(|__remove\b|\.delete\s*\(/;
// 共享清理 helper 识别（登记 §20 建议 B）：import 的 cleanup*/runP2pChain/deleteBy* helper 符号、
// 文件内定义的 cleanup* helper 函数、或 callMutation(..., 'delete') 显式删除动作
const CLEANUP_HELPER_IMPORT_RE = /import\s*\{[\s\S]{0,600}?\b(?:cleanup\w*|runP2pChain|deleteBy\w+)\b[\s\S]{0,600}?\}\s*from\s*['"`]|(?:^|\n)\s*(?:export\s+)?(?:async\s+)?function\s+cleanup\w*\s*\(|callMutation(?:Ok)?\s*\([^;]{0,200}?['"](?:__)?delete['"]/;
// 调试/探索/视觉回归灰区路径（登记 §18：降 warn 面）
const DIAG_SPEC_RE = /(?:^|\/)(?:diag-[^/]*|dbg-[^/]*)\.spec\.ts$|\/_exploration\/|\.visual\.spec\.ts$/;
// examples 模板示范路径白名单（登记 §19）
const EXAMPLES_PATH_RE = /\/examples\//;

export function classifyJava(file, relPath, text) {
  const code = stripJavaComments(text);
  return {
    file: relPath,
    hasEngine: ENGINE_RE.test(code),
    hasBizModelExec: BIZMODEL_EXEC_RE.test(code),
    isJunitAuto: JUNIT_AUTO_RE.test(code),
    isAbstractClass: /abstract\s+(?:final\s+)?class/.test(code),
    hasNopTestConfig: NOP_TEST_CONFIG_RE.test(code),
    hasExecuteRpc: EXECUTE_RPC_RE.test(code),
    hasApiRequestClass: API_REQUEST_RE.test(code),
    manualExtractHits: (code.match(new RegExp(MANUAL_EXTRACT_RE.source, 'g')) || []).length,
  };
}

export function classifySpec(file, relPath, text) {
  const selectorHits = SELECTOR_RES.filter(([re]) => re.test(text)).map(([, label]) => label);
  return {
    file: relPath,
    selectorHits,
    hasGraphqlAssert: GRAPHQL_URL_RE.test(text) && GRAPHQL_INTERCEPT_RE.test(text),
    isExamplesSpec: EXAMPLES_PATH_RE.test(relPath),
    isDiagSpec: DIAG_SPEC_RE.test(relPath),
    createsArtifacts: SPEC_CREATE_RE.test(text),
    cleansArtifacts: SPEC_CLEAN_RE.test(text),
    hasCleanupHelperImport: CLEANUP_HELPER_IMPORT_RE.test(text),
  };
}

// 7 簇判定。空簇（判定对象为 0）记 VACUOUS-BY-CONSTRUCTION——零输出即失败在 CLI 层按
// 「7 簇判定对象合计为 0」前置拦截。
export function runChecks(data) {
  const models = [];

  // TEST-GRAPHQL-ENGINE：BizModel 直调面
  {
    const objects = data.java.filter((f) => f.hasBizModelExec);
    const checks = objects.map((f) => (f.hasEngine
      ? makeCheck(`TEST-GRAPHQL-ENGINE ${f.file}`, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: 'BizModel 引用经引擎路径' })
      : makeCheck(`TEST-GRAPHQL-ENGINE ${f.file}`, 'FAIL', {
          approx: 'over',
          assumptions: ASSUMPTIONS,
          reason: '测试代码面引用 BizModel 类型但无 IGraphQLEngine/executeRpc——BizModel 方法测试须经引擎通道（命中须复核是否误纳）',
        })));
    models.push({ model: 'TEST-GRAPHQL-ENGINE test-graphql-engine', checks });
  }

  // TEST-AUTOTEST-CONFIG：JunitAutoTestCase 子类须 @NopTestConfig
  //   （WI2 登记 §16：abstract 修饰的共享测试基类排除——子类承载 @NopTestConfig，基类分层非缺配）
  {
    const objects = data.java.filter((f) => f.isJunitAuto && !f.isAbstractClass);
    const checks = objects.length === 0
      ? [makeCheck('TEST-AUTOTEST-CONFIG summary', 'NOT-APPLICABLE', {
          reason: '判定对象为空或全部为 abstract 测试基类（登记 §16 排除：基类不承载 @NopTestConfig 属测试基建分层）',
        })]
      : objects.map((f) => (f.hasNopTestConfig
      ? makeCheck(`TEST-AUTOTEST-CONFIG ${f.file}`, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS, message: 'JunitAutoTestCase 带 @NopTestConfig' })
      : makeCheck(`TEST-AUTOTEST-CONFIG ${f.file}`, 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: 'extends JunitAutoTestCase 但缺 @NopTestConfig',
        })));
    models.push({ model: 'TEST-AUTOTEST-CONFIG test-nop-test-config', checks });
  }

  // TEST-REQUEST-MAPCLASS：executeRpc bodyType 禁 ApiRequest.class
  {
    const objects = data.java.filter((f) => f.hasExecuteRpc);
    const checks = objects.map((f) => (f.hasApiRequestClass
      ? makeCheck(`TEST-REQUEST-MAPCLASS ${f.file}`, 'FAIL', {
          approx: 'exact',
          assumptions: ASSUMPTIONS,
          reason: 'executeRpc 请求使用 ApiRequest.class——应传具体 Map 入参结构',
        })
      : makeCheck(`TEST-REQUEST-MAPCLASS ${f.file}`, 'PASS', { approx: 'exact', assumptions: ASSUMPTIONS, message: 'executeRpc 未用 ApiRequest.class' })));
    models.push({ model: 'TEST-REQUEST-MAPCLASS test-request-mapclass', checks });
  }

  // TEST-VAR-PASSTHROUGH：多步测试用 @var: 而非手动提取
  {
    const objects = data.java;
    const checks = objects.map((f) => (f.manualExtractHits >= 2
      ? makeCheck(`TEST-VAR-PASSTHROUGH ${f.file}`, 'FAIL', {
          approx: 'over',
          assumptions: ASSUMPTIONS,
          reason: `手动提取 ${f.manualExtractHits} 处（...getData()).get(...)）——多步链应走 _cases 录制 + @var: 传递（边界：≤1 处为合法单步断言面记 PASS；命中须复核是否为跨步骤取值）`,
        })
      : makeCheck(`TEST-VAR-PASSTHROUGH ${f.file}`, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: `手动提取 ${f.manualExtractHits} 处（≤1，单步断言面）` })));
    models.push({ model: 'TEST-VAR-PASSTHROUGH test-var-passthrough', checks });
  }

  // E2E-SELECTOR-IN-SPEC：spec 禁框架选择器；diag/dbg/_exploration/visual 灰区降 warn（登记 §18）
  {
    const checks = data.specs.map((f) => (f.selectorHits.length > 0 && f.isDiagSpec
      ? makeCheck(`E2E-SELECTOR-IN-SPEC ${f.file}`, 'NOT-APPLICABLE', {
          approx: 'over',
          assumptions: ASSUMPTIONS,
          reason: `warn-plane: 调试/探索/视觉回归 spec（diag*/dbg*/_exploration/visual）出现框架选择器（${f.selectorHits.join(', ')}）——用户裁定容忍度前降 warn，不进 FAIL/棘轮（登记 §18）`,
        })
      : f.selectorHits.length > 0
      ? makeCheck(`E2E-SELECTOR-IN-SPEC ${f.file}`, 'FAIL', {
          approx: 'over',
          assumptions: ASSUMPTIONS,
          reason: `spec 内出现框架选择器（${f.selectorHits.join(', ')}）——只允许存在于 adapter/PageObject 层`,
        })
      : makeCheck(`E2E-SELECTOR-IN-SPEC ${f.file}`, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: '无框架选择器' })));
    models.push({ model: 'E2E-SELECTOR-IN-SPEC e2e-selector-discipline', checks });
  }

  // E2E-GRAPHQL-ASSERT：flux E2E 禁断言 GraphQL 请求；examples/ 模板白名单；diag* 待裁定维持 FAIL（登记 §19）
  {
    const checks = data.specs.map((f) => (f.hasGraphqlAssert
      ? f.isExamplesSpec
        ? makeCheck(`E2E-GRAPHQL-ASSERT ${f.file}`, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: 'examples/ 模板示范路径白名单（登记 §19 豁免 1）' })
        : makeCheck(`E2E-GRAPHQL-ASSERT ${f.file}`, 'FAIL', {
            approx: 'over',
            assumptions: ASSUMPTIONS,
            reason: 'spec 内出现 graphql URL + 请求拦截/等待断言（waitFor*/route/on）——flux 页面只断言 /r/（diag* 调试 spec 待用户裁定维持 FAIL，登记 §19）',
          })
      : makeCheck(`E2E-GRAPHQL-ASSERT ${f.file}`, 'PASS', { approx: 'over', assumptions: ASSUMPTIONS, message: '无 GraphQL 请求断言形态' })));
    models.push({ model: 'E2E-GRAPHQL-ASSERT e2e-no-graphql-assert', checks });
  }

  // E2E-CLEANUP-ARTIFACTS：spec 须清理自建产物（同文件清理形态或共享 helper 导入；登记 §20 建议 B）
  {
    const objects = data.specs.filter((f) => f.createsArtifacts);
    const checks = objects.map((f) => (f.cleansArtifacts || f.hasCleanupHelperImport
      ? makeCheck(`E2E-CLEANUP-ARTIFACTS ${f.file}`, 'PASS', { approx: 'under', assumptions: ASSUMPTIONS, message: f.cleansArtifacts ? '自建产物有同文件清理形态' : '清理经共享 helper 导入（cleanup*/runP2pChain 类符号识别）' })
      : makeCheck(`E2E-CLEANUP-ARTIFACTS ${f.file}`, 'FAIL', {
          approx: 'under',
          assumptions: ASSUMPTIONS,
          reason: 'spec 自建产物但同文件无清理形态（__delete/deleteById/__remove/.delete()）——可能由共享 teardown 承载，命中须复核',
        })));
    models.push({ model: 'E2E-CLEANUP-ARTIFACTS e2e-cleanup-artifacts', checks });
  }

  return buildReport({ domain: 'test-e2e-rules', models });
}

function printFacts(data) {
  const bizModelFiles = data.java.filter((f) => f.hasBizModelExec).length;
  const junitAuto = data.java.filter((f) => f.isJunitAuto).length;
  const execRpc = data.java.filter((f) => f.hasExecuteRpc).length;
  const varHits = data.java.filter((f) => f.manualExtractHits >= 2).length;
  const selHits = data.specs.filter((f) => f.selectorHits.length > 0).length;
  const gqlHits = data.specs.filter((f) => f.hasGraphqlAssert).length;
  const cleanupObjects = data.specs.filter((f) => f.createsArtifacts).length;
  console.log(`facts: javaTest=${data.java.length} bizModelRef=${bizModelFiles} junitAuto=${junitAuto} executeRpc=${execRpc} varViolation=${varHits} spec=${data.specs.length} selectorViolation=${selHits} graphqlAssert=${gqlHits} cleanupObject=${cleanupObjects}`);
}

function main() {
  const opts = parseArgs(process.argv.slice(2));
  const { javaTests, specs } = collectDataPlane(opts.repo);
  const java = javaTests.map((f) => classifyJava(f, rel(opts.repo, f), read(opts.repo, f)));
  const specCls = specs.map((f) => classifySpec(f, rel(opts.repo, f), read(opts.repo, f)));
  const data = { java, specs: specCls };
  if (opts.facts) printFacts(data);

  const objectCount
    = java.filter((f) => f.hasBizModelExec || f.isJunitAuto || f.hasExecuteRpc || f.manualExtractHits >= 2).length
    + specCls.filter((f) => f.selectorHits.length > 0 || f.hasGraphqlAssert || f.createsArtifacts).length;
  if (objectCount === 0) {
    fail(`零个判定对象（${rel(opts.repo, '') || 'repo'} 数据面 javaTest=${java.length} spec=${specCls.length} 均无违规/命中面）——零输出即失败`, 1);
  }

  const report = runChecks(data);
  const code = reportExitCode(report);
  console.log(`javaTest=${java.length} spec=${specCls.length} fail=${report.summary.fail} pass=${report.summary.pass}`);
  if (opts.report) {
    mkdirSync(path.dirname(opts.report), { recursive: true });
    writeFileSync(opts.report, JSON.stringify(report, null, 2) + '\n');
  }
  if (opts.json) {
    console.log(JSON.stringify(report, null, 2));
  } else {
    console.log(renderReport(report));
  }
  if (opts.emitBaseline || opts.baseline) {
    process.exit(applyBaselineMode({ tool: PROGRAM, report, emitBaseline: opts.emitBaseline, baselinePath: opts.baseline }));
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
