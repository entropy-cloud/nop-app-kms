// test-e2e-rules.test.mjs — check-test-e2e-rules 的判定面测试。
// fixture 为合成 Java 测试文件与 spec.ts（每簇 ≥1 违规 + 合规样本 + 排除面样本），写入 tmp 仓库骨架
// （src/test/**/*.java + tests/e2e/**/*spec.ts），经 collectDataPlane + runChecks 全链判定。
// 真实 erp 语料验收由 CLI 对真实仓库只读首跑（不进单测）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { classifyJava, classifySpec, collectDataPlane, runChecks, stripJavaComments } from '../check-test-e2e-rules.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

function writeRepo() {
  const root = mkdtempSync(tmpdir() + '/e2e-rules-');
  const wf = (rel, content) => {
    const full = path.join(root, rel);
    mkdirSync(path.dirname(full), { recursive: true });
    writeFileSync(full, content);
  };

  // ── Java 测试 ──────────────────────────────────────────────────────────────
  // TEST-GRAPHQL-ENGINE 违规：BizModel 直调、无引擎通道
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestBizDirect.java', [
    'public class TestBizDirect {',
    '  void t() { ErpInvBarcodeBizModel biz = BeanContainer.getBeanByType(ErpInvBarcodeBizModel.class); }',
    '}',
  ].join('\n'));
  // TEST-GRAPHQL-ENGINE 合规：BizModel 引用 + 引擎通道；另含注释中的 BizModel 提及（剥除面）
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestEngineOk.java', [
    '// ErpInvLandedCostBizModel 在注释中被提及不算直调',
    'public class TestEngineOk {',
    '  void t() { ErpFinVoucherBizModel biz = BeanContainer.getBeanByType(ErpFinVoucherBizModel.class);',
    '    Object r = executeRpc(GraphQLOperationType.query, "ErpFinVoucher__get", null); }',
    '}',
  ].join('\n'));
  // TEST-AUTOTEST-CONFIG 违规：JunitAutoTestCase 无 @NopTestConfig
  wf('module-sales/erp-sal-service/src/test/java/test/TestNoConfig.java',
    'public class TestNoConfig extends JunitAutoTestCase { }');
  // TEST-AUTOTEST-CONFIG 合规
  wf('module-sales/erp-sal-service/src/test/java/test/TestWithConfig.java',
    '@NopTestConfig\nclass TestWithConfig extends JunitAutoTestCase { }');
  // TEST-AUTOTEST-CONFIG WI2 排除面：abstract 测试基类不承载 @NopTestConfig（登记 §16）
  wf('module-finance/erp-fin-service/src/test/java/test/PeriodCloseTestSupport.java',
    'public abstract class PeriodCloseTestSupport extends JunitAutoTestCase { }');
  // TEST-REQUEST-MAPCLASS 违规：executeRpc + ApiRequest.class
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestApiRequest.java',
    'class TestApiRequest { void t() { executeRpc(GraphQLOperationType.query, "X__get", ApiRequest.class); } }');
  // TEST-REQUEST-MAPCLASS 合规：executeRpc 无 ApiRequest.class
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestRpcOk.java',
    'class TestRpcOk { void t() { executeRpc(GraphQLOperationType.query, "ErpInv__get", Map.of("id", id)); } }');
  // TEST-VAR-PASSTHROUGH 违规：两处手动提取
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestManualExtract.java', [
    'class TestManualExtract {',
    '  void t() {',
    '    String code = String.valueOf(((Map<?, ?>) saveResp.getData()).get("code"));',
    '    BigDecimal amt = new BigDecimal(String.valueOf(((Map<?, ?>) getResp.getData()).get("freightAmount")));',
    '  }',
    '}',
  ].join('\n'));
  // TEST-VAR-PASSTHROUGH 合规：仅 1 处（单步断言面）
  wf('app-erp-all/src/test/java/io/nop/app/all/it/TestSingleExtract.java',
    'class TestSingleExtract { void t() { assertEquals("C1", String.valueOf(((Map<?, ?>) r.getData()).get("code"))); } }');
  // 排除面：src/main 不在数据面；_gen 排除
  wf('module-sales/erp-sal-service/src/main/java/test/NotTest.java',
    'class NotTest extends JunitAutoTestCase { void t(){ executeRpc(null, null, ApiRequest.class); } }');
  wf('module-sales/erp-sal-dao/target/_gen/java/test/GenTest.java',
    'class GenTest extends JunitAutoTestCase { }');

  // ── E2E spec ──────────────────────────────────────────────────────────────
  // E2E-SELECTOR-IN-SPEC 违规：.cxd- + page.locator
  wf('tests/e2e/business-actions/bad-selector.action.spec.ts',
    "const crud = page.locator('.cxd-Crud');\nawait page.waitForSelector('[data-slot=\"page-body\"]');");
  // E2E-SELECTOR-IN-SPEC 合规：经业务语义定位
  wf('tests/e2e/business-actions/good-selector.action.spec.ts',
    "const rows = po.rows();\nawait expect(rows.first()).toBeVisible();");
  // E2E-GRAPHQL-ASSERT 违规：graphql URL + 拦截断言
  wf('tests/e2e/flux/bad-graphql.flux-spec.ts',
    "page.waitForRequest((r) => r.url().includes('/graphql'));");
  // E2E-GRAPHQL-ASSERT 合规：page.request.post('/graphql') 数据取值范式（无拦截/等待 API）
  wf('tests/e2e/flux/good-value.value.spec.ts',
    "const res = await page.request.post('/graphql', { query, variables });");
  // E2E-GRAPHQL-ASSERT WI2 白名单：examples/ 模板示范路径（登记 §19）
  wf('tests/e2e/examples/crud-smoke.example.spec.ts',
    "page.waitForRequest((r) => r.url().includes('/graphql'));");
  // E2E-CLEANUP-ARTIFACTS 违规：自建产物无清理
  wf('tests/e2e/business-actions/no-cleanup.value.spec.ts',
    "const id = await createViaSave('ErpMdPartner', data);\nexpect(id).toBeTruthy();");
  // E2E-CLEANUP-ARTIFACTS 合规：finally 清理
  wf('tests/e2e/business-actions/with-cleanup.value.spec.ts', [
    'const id = await createViaSave("ErpMdPartner", data);',
    'try { expect(id).toBeTruthy(); } finally { await rpc("ErpMdPartner__delete", { id }); }',
  ].join('\n'));
  // E2E-CLEANUP-ARTIFACTS WI2 合规：清理经共享 helper 导入（登记 §20 建议 B）
  wf('tests/e2e/flux/orchestration/helper-cleanup.flux-spec.ts', [
    "import { cleanupO2c } from './_helper';",
    "const id = await createViaSave('ErpSalOrder', data);",
  ].join('\n'));
  // E2E-SELECTOR WI2 灰区：diag* 调试 spec 降 warn（登记 §18）
  wf('tests/e2e/diag-all-errors.spec.ts',
    "const crud = page.locator('.cxd-Crud');");
  // 排除面：tests/e2e 下的非 spec 文件不判定
  wf('tests/e2e/fixtures.ts',
    "export const loc = (p) => p.locator('.cxd-Crud'); // adapter 层合法");

  return root;
}

function relOf(root, file) {
  return path.relative(root, file).split(path.sep).join('/');
}

function verdictOf(report, prefix) {
  const out = {};
  for (const m of report.models) {
    for (const c of m.checks) {
      if (c.id.startsWith(prefix)) out[path.basename(c.id.slice(prefix.length).trim())] = c.verdict;
    }
  }
  return out;
}

test('stripJavaComments 剥除块/行注释但保留字符串中的双斜杠 URL', () => {
  const code = stripJavaComments([
    '// ErpXxxBizModel 注释提及',
    '/* ErpYyyBizModel 块注释 */',
    'String u = "http://x/y"; // ErpZzzBizModel',
  ].join('\n'));
  assert.equal(/BizModel/.test(code), false);
  assert.equal(code.includes('http://x/y'), true);
});

test('collectDataPlane 数据面：src/test java + tests/e2e spec；排除 src/main/_gen/target/非spec', async () => {
  const root = writeRepo();
  const { javaTests, specs } = collectDataPlane(root);
  const jn = javaTests.map((f) => path.basename(f)).sort();
  const sn = specs.map((f) => path.basename(f)).sort();
  assert.deepEqual(jn, [
    'PeriodCloseTestSupport.java', 'TestApiRequest.java', 'TestBizDirect.java', 'TestEngineOk.java',
    'TestManualExtract.java', 'TestNoConfig.java', 'TestRpcOk.java', 'TestSingleExtract.java',
    'TestWithConfig.java',
  ]);
  assert.deepEqual(sn, [
    'bad-graphql.flux-spec.ts', 'bad-selector.action.spec.ts', 'crud-smoke.example.spec.ts',
    'diag-all-errors.spec.ts', 'good-selector.action.spec.ts', 'good-value.value.spec.ts',
    'helper-cleanup.flux-spec.ts', 'no-cleanup.value.spec.ts', 'with-cleanup.value.spec.ts',
  ]);
});

test('classifyJava/classifySpec 单点判定', () => {
  const j = classifyJava('f', 'f', [
    '// comment BizModel',
    'class A extends JunitAutoTestCase {',
    '  void t() { ErpBizModel b = BeanContainer.getBeanByType(ErpBizModel.class);',
    '    executeRpc(null, "X__get", ApiRequest.class); }',
    '  void s() { ((Map<?, ?>) r.getData()).get("a"); ((Map<?, ?>) q.getData()).get("b"); }',
    '}',
  ].join('\n'));
  assert.equal(j.hasBizModelExec, true);
  assert.equal(j.hasEngine, true);
  assert.equal(j.isJunitAuto, true);
  assert.equal(j.isAbstractClass, /abstract class A/.test(''), false);
  assert.equal(j.hasNopTestConfig, false);
  assert.equal(j.hasExecuteRpc, true);
  assert.equal(j.hasApiRequestClass, true);
  assert.equal(j.manualExtractHits, 2);

  const s = classifySpec('f', 'f', "page.locator('.cxd-Crud'); page.waitForRequest(r => r.url().includes('/graphql'));");
  assert.ok(s.selectorHits.includes('page.locator(') && s.selectorHits.includes('.cxd-*'));
  assert.equal(s.hasGraphqlAssert, true);
  assert.equal(s.createsArtifacts, false);
});

test('runChecks：每簇违规/合规/排除面判定与 exitCode', async () => {
  const root = writeRepo();
  const { javaTests, specs } = collectDataPlane(root);
  const data = {
    java: javaTests.map((f) => classifyJava(f, relOf(root, f), readFileSync(f, 'utf8'))),
    specs: specs.map((f) => classifySpec(f, relOf(root, f), readFileSync(f, 'utf8'))),
  };
  const report = runChecks(data);

  const gql = verdictOf(report, 'TEST-GRAPHQL-ENGINE');
  assert.equal(gql['TestBizDirect.java'], 'FAIL'); // TestBizDirect 直调无引擎
  assert.equal(gql['TestEngineOk.java'], 'PASS'); // TestEngineOk 引擎通道
  assert.equal(Object.keys(gql).length, 2); // 其余文件非本簇判定对象

  const cfg = verdictOf(report, 'TEST-AUTOTEST-CONFIG');
  assert.equal(cfg['TestNoConfig.java'], 'FAIL'); // TestNoConfig
  assert.equal(cfg['TestWithConfig.java'], 'PASS'); // TestWithConfig
  assert.ok(!('PeriodCloseTestSupport.java' in cfg)); // abstract 基类排除（登记 §16）

  const map = verdictOf(report, 'TEST-REQUEST-MAPCLASS');
  assert.equal(map['TestApiRequest.java'], 'FAIL'); // TestApiRequest
  assert.equal(map['TestRpcOk.java'], 'PASS'); // TestRpcOk

  const varr = verdictOf(report, 'TEST-VAR-PASSTHROUGH');
  assert.equal(varr['TestManualExtract.java'], 'FAIL'); // TestManualExtract 2 处
  assert.equal(varr['TestSingleExtract.java'], 'PASS'); // TestSingleExtract 1 处

  const sel = verdictOf(report, 'E2E-SELECTOR-IN-SPEC');
  assert.equal(sel['bad-selector.action.spec.ts'], 'FAIL'); // bad-selector
  assert.equal(sel['good-selector.action.spec.ts'], 'PASS'); // good-selector
  assert.equal(sel['with-cleanup.value.spec.ts'], 'PASS'); // with-cleanup 无选择器
  assert.ok(!('fixtures.ts' in sel)); // fixtures.ts 非 spec，不在判定面

  const gqlA = verdictOf(report, 'E2E-GRAPHQL-ASSERT');
  assert.equal(gqlA['bad-graphql.flux-spec.ts'], 'FAIL'); // bad-graphql 拦截断言
  assert.equal(gqlA['good-value.value.spec.ts'], 'PASS'); // good-value 数据取值范式
  assert.equal(gqlA['crud-smoke.example.spec.ts'], 'PASS'); // examples/ 模板白名单（登记 §19）

  const cln = verdictOf(report, 'E2E-CLEANUP-ARTIFACTS');
  assert.equal(cln['no-cleanup.value.spec.ts'], 'FAIL'); // no-cleanup
  assert.equal(cln['with-cleanup.value.spec.ts'], 'PASS'); // with-cleanup
  assert.equal(cln['helper-cleanup.flux-spec.ts'], 'PASS'); // 共享 helper 导入识别（登记 §20 建议 B）
  // E2E-SELECTOR WI2 灰区：diag* spec 降 warn（NOT-APPLICABLE，不进 FAIL/棘轮；登记 §18）
  const diagCheck = report.models.find((m) => m.model.startsWith('E2E-SELECTOR')).checks.find((c) => c.id.includes('diag-all-errors'));
  assert.equal(diagCheck.verdict, 'NOT-APPLICABLE');
  assert.match(diagCheck.reason, /warn-plane/);
  const varFail = report.models.find((m) => m.model.startsWith('TEST-VAR')).checks.find((c) => c.verdict === 'FAIL');
  assert.match(varFail.reason, /≤1 处为合法单步断言面/); // WI2 reason 降噪边界（登记 §17）
  assert.ok(!('bad-selector.action.spec.ts' in cln)); // 不自建产物者非本簇判定对象

  assert.equal(report.summary.fail, 7);
  assert.equal(report.models.length, 7);
  assert.equal(exitCode(report), 1);

  // 封闭键 sanity：schema 固定、判定对象含 over/under approx 声明
  assert.equal(report.schema, 'check-report-v1');
  const approxes = new Set(report.models.flatMap((m) => m.checks.map((c) => c.approx)));
  assert.ok(approxes.has('over') && approxes.has('exact') && approxes.has('under'));
});
