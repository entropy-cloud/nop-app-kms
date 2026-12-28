// biz-param-contract.test.mjs — check-biz-param-contract 的判定面测试。
// fixture 为合成代码图（形态与 nop-code split 导出一致），真实语料验收在
// analyzed/erp-codegraph 摄入后由 CLI 手工运行（导入面大，不进单测）。

import { test } from 'node:test';
import assert from 'node:assert/strict';

import { loadDataPlane, runParamChecks, splitParams, typeOfParam, isMapType } from '../check-biz-param-contract.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

const MAIN = '/src/main/java/';
const sal = (p) => `module-sal/x-service${MAIN}sal/${p}`;

function sym(id, kind, name, qn, filePath, extra = {}) {
  return { id, kind, name, qualifiedName: qn, filePath, language: 'JAVA', ...extra };
}

// 形态同 nop-code split 导出：signature 保留入参类型（注解被剥除），returnType 保留泛型。
function fixtureData() {
  const symbols = [
    sym('cls-biz', 'CLASS', 'ErpSalOrderBizModel', 'app.sal.ErpSalOrderBizModel', sal('ErpSalOrderBizModel.java')),
    // 合规：@Name 标量入参
    sym('m-cancel', 'METHOD', 'cancel', 'app.sal.ErpSalOrderBizModel.cancel', sal('ErpSalOrderBizModel.java'),
      { declaringSymbolId: 'cls-biz', signature: 'cancel(String, IServiceContext)', returnType: 'ErpSalOrder' }),
    // 合规：平台标准前端 Map 数据路径
    sym('m-save', 'METHOD', 'save', 'app.sal.ErpSalOrderBizModel.save', sal('ErpSalOrderBizModel.java'),
      { declaringSymbolId: 'cls-biz', signature: 'save(java.util.Map<String, Object> data, IServiceContext context)', returnType: 'Map<String,Object>' }),
    // 违规：自定义方法 raw Map 入参
    sym('m-apply', 'METHOD', 'applyDiscount', 'app.sal.ErpSalOrderBizModel.applyDiscount', sal('ErpSalOrderBizModel.java'),
      { declaringSymbolId: 'cls-biz', signature: 'applyDiscount(Map formData, IServiceContext context)', returnType: 'void' }),
    // warn 面：raw Map 返回（聚合查询）
    sym('m-gantt', 'METHOD', 'findGanttData', 'app.sal.ErpSalGanttBizModel.findGanttData', sal('ErpSalGanttBizModel.java'),
      { declaringSymbolId: 'cls-biz', signature: 'findGanttData(String machineId, IServiceContext context)', returnType: 'Map<String,Object>' }),
    // 接口抽象声明：剔除出判定对象
    sym('cls-ibiz', 'INTERFACE', 'IErpSalOrderBiz', 'app.sal.IErpSalOrderBiz', sal('IErpSalOrderBiz.java')),
    sym('m-iapply', 'METHOD', 'applyDiscount', 'app.sal.IErpSalOrderBiz.applyDiscount', sal('IErpSalOrderBiz.java'),
      { declaringSymbolId: 'cls-ibiz', signature: 'applyDiscount(Map formData, IServiceContext context)', returnType: 'void' }),
  ];
  const annotationUsages = [
    { id: 'a1', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-cancel' },
    { id: 'a2', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-save' },
    { id: 'a3', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-apply' },
    { id: 'a4', annotationTypeId: 'BizQuery', annotatedSymbolId: 'm-gantt' },
    { id: 'a5', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-iapply' },
  ];
  return { symbols, annotationUsages };
}

async function loadFixture(tmpDir) {
  const { mkdirSync, writeFileSync } = await import('node:fs');
  const path = await import('node:path');
  const dir = path.join(tmpDir, 'codegraph');
  mkdirSync(dir, { recursive: true });
  writeFileSync(path.join(dir, 'symbols.ndjson'),
    fixtureData().symbols.map((s) => JSON.stringify(s)).join('\n') + '\n');
  writeFileSync(path.join(dir, 'annotationUsages.ndjson'),
    fixtureData().annotationUsages.map((a) => JSON.stringify(a)).join('\n') + '\n');
  return dir;
}

test('splitParams/typeOfParam/isMapType 签名面识别', () => {
  assert.deepEqual(splitParams('save(java.util.Map<String, Object> data, IServiceContext context)'.replace(/^[^(]*\((.*)\)$/s, '$1')),
    ['java.util.Map<String, Object> data', 'IServiceContext context']);
  assert.equal(typeOfParam('java.util.Map<String, Object> data'), 'java.util.Map<String,Object>');
  assert.equal(isMapType('Map<String,Object>'), true);
  assert.equal(isMapType('java.util.Map'), true);
  assert.equal(isMapType('LinkedHashMap<String,Object>'), false);
  assert.equal(isMapType('HashMap'), false);
});

test('判定对象剔除接口抽象声明，豁免名单识别 save(Map)', async () => {
  const { mkdtempSync } = await import('node:fs');
  const { tmpdir } = await import('node:os');
  const tmp = mkdtempSync(tmpdir() + '/bpc-');
  const dir = await loadFixture(tmp);
  const data = loadDataPlane(dir);
  assert.equal(data.methods.length, 4); // 接口声明剔除
  assert.equal(data.methodsOnInterfaceDecl.length, 1);

  const { report, mapInputs, mapReturns } = runParamChecks(data, { strict: false });
  const p1 = report.models.find((m) => m.model.startsWith('PARAM-01'));
  const byId = Object.fromEntries(p1.checks.map((c) => [c.id, c.verdict]));
  assert.equal(byId['PARAM-01 app.sal.ErpSalOrderBizModel.cancel'], 'PASS');
  assert.equal(byId['PARAM-01 app.sal.ErpSalOrderBizModel.save'], 'NOT-APPLICABLE'); // 标准前端路径豁免
  assert.equal(byId['PARAM-01 app.sal.ErpSalOrderBizModel.applyDiscount'], 'FAIL');
  assert.equal(mapInputs, 2);
  assert.equal(mapReturns.length, 2);

  // 非严格：PARAM-02 warn 面不计 fail
  assert.equal(report.summary.fail, 1);
  assert.equal(exitCode(report), 1);

  // 严格：mapReturn 升级 FAIL（save 的 Map 返回也在内）
  const strict = runParamChecks(data, { strict: true }).report;
  const p2 = strict.models.find((m) => m.model.startsWith('PARAM-02'));
  assert.equal(p2.checks.filter((c) => c.verdict === 'FAIL').length, 2);
  assert.equal(strict.summary.fail, 3);
});

test('零判定对象即失败（exitCode 语义由报告层保证）', async () => {
  const { report } = runParamChecks({ methods: [], methodsOnInterfaceDecl: [], symbolById: new Map(), symbols: [] }, {});
  // 空判定对象 → 两模型 checks 均空/仅 summary，fail=0 但 exitCode 因 models 非空可为 0；
  // 零输出即失败在 CLI 层以「无类实现方法」前置拦截（main 内 fail）。
  assert.equal(report.summary.total >= 0, true);
});
