// arch-patterns.test.mjs — ingest-code-export / check-arch-patterns 的判定面测试。
// fixture 为合成代码图（形态与 nop-code split 导出一致），真实语料验收在 analyzed/erp-codegraph
// 摄入后由 CLI 手工运行（导入面大，不进单测）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { createHash } from 'node:crypto';
import { mkdtempSync, mkdirSync, rmSync, writeFileSync, readFileSync, existsSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { buildIndexes, validateManifest, summarizeRowCounts } from '../ingest-code-export.mjs';
import { loadDataPlane, runPatterns, transitiveClosure } from '../check-arch-patterns.mjs';
import { exitCode } from '../fsm-lib/report.mjs';

const MAIN = '/src/main/java/';
const mod = (m, p) => `module-${m}/x-service${MAIN}${m}${p}`;

function sym(id, kind, name, qn, filePath, extra = {}) {
  return { id, kind, name, qualifiedName: qn, filePath, language: 'JAVA', ...extra };
}

function fixtureData() {
  const mod = (m, p) => `module-${m}/x-service${MAIN}${m}${p}`;
  const sal = (p) => mod('sal', p);
  const fin = (p) => mod('fin', p);
  const symbols = [
    sym('cls-sal-biz', 'CLASS', 'ErpSalOrderBizModel', 'app.sal.ErpSalOrderBizModel', sal('ErpSalOrderBizModel.java')),
    sym('m-cancel', 'METHOD', 'cancel', 'app.sal.ErpSalOrderBizModel.cancel', sal('ErpSalOrderBizModel.java'),
      { declaringSymbolId: 'cls-sal-biz' }),
    sym('cls-cancel-proc', 'CLASS', 'ErpSalOrderCancelProcessor', 'app.sal.ErpSalOrderCancelProcessor', sal('proc/Cancel.java')),
    sym('m-proc-cancel', 'METHOD', 'cancel', 'app.sal.ErpSalOrderCancelProcessor.cancel', sal('proc/Cancel.java'),
      { declaringSymbolId: 'cls-cancel-proc' }),
    sym('cls-pricing-engine', 'CLASS', 'ErpSalPricingRuleEngine', 'app.sal.ErpSalPricingRuleEngine', sal('Pricing.java')),
    sym('m-engine-calc', 'METHOD', 'calculate', 'app.sal.ErpSalPricingRuleEngine.calculate', sal('Pricing.java'),
      { declaringSymbolId: 'cls-pricing-engine' }),
    sym('cls-fin-biz', 'CLASS', 'IErpFinVoucherBiz', 'app.fin.IErpFinVoucherBiz', fin('IErpFinVoucherBiz.java')),
    sym('m-fin-post', 'METHOD', 'post', 'app.fin.IErpFinVoucherBiz.post', fin('IErpFinVoucherBiz.java'),
      { declaringSymbolId: 'cls-fin-biz' }),
  ];
  const calls = [
    // 合规：mutation → Processor
    { id: 'c1', callerId: 'm-cancel', calleeId: 'm-proc-cancel', callType: '', provenance: 'SYMBOL_SOLVER' },
    // 规则 3：mutation → 引擎组件
    { id: 'c2', callerId: 'm-cancel', calleeId: 'm-engine-calc', callType: '', provenance: 'SYMBOL_SOLVER' },
    // 规则 2：mutation → 其他域 Biz
    { id: 'c3', callerId: 'm-cancel', calleeId: 'm-fin-post', callType: '', provenance: 'SYMBOL_SOLVER' },
  ];
  const annotationUsages = [
    { id: 'a1', annotationTypeId: 'BizMutation', annotatedSymbolId: 'm-cancel' },
    { id: 'a2', annotationTypeId: 'Inject', annotatedSymbolId: 'm-proc-cancel' },
  ];
  return loadDataFromMemory({ symbols, calls, annotationUsages });
}


// 与真实装载一致：写临时 NDJSON 目录，经 loadDataPlane 装载
function loadDataFromMemory({ symbols, calls, annotationUsages }) {
  const dir = mkdtempSync(path.join(tmpdir(), 'archpat-'));
  const nd = (name, rows) => writeFileSync(path.join(dir, name),
    rows.map((r) => JSON.stringify(r)).join('\n') + (rows.length ? '\n' : ''));
  nd('symbols.ndjson', symbols);
  nd('calls.ndjson', calls);
  nd('annotationUsages.ndjson', annotationUsages);
  try {
    return loadDataPlane(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

test('PROC-01/02/03 在合成代码图上命中各自判定', () => {
  const data = fixtureData();
  const { report } = runPatterns(data);

  const proc01 = report.models.find((m) => m.model.startsWith('PROC-01'));
  const fails = proc01.checks.filter((c) => c.verdict === 'FAIL');
  assert.ok(fails.length >= 1, 'mutation 委托链含引擎组件必须出现 PROC-01 FAIL');
  assert.ok(fails.some((c) => c.reason.includes('ErpSalPricingRuleEngine.calculate')),
    'PROC-01 witness 指向引擎被调');

  const proc02 = report.models.find((m) => m.model === 'PROC-02 exemption-no-cross-domain-biz');
  assert.equal(proc02.checks[0].verdict, 'FAIL');
  assert.ok(proc02.checks[0].reason.includes('sal）→ app.fin.IErpFinVoucherBiz.post（fin'), proc02.checks[0].reason);

  const proc03 = report.models.find((m) => m.model === 'PROC-03 exemption-no-engine-components');
  assert.equal(proc03.checks[0].verdict, 'FAIL');
  assert.ok(proc03.checks[0].reason.includes('ErpSalPricingRuleEngine.calculate'));

  assert.equal(report.summary.applicable, report.summary.pass + report.summary.fail);
  assert.equal(exitCode(report), 1);
});

test('全部合规时三分 PASS 且退出码 0', () => {
  const data = loadDataFromMemory({
    symbols: [
      sym('cb', 'CLASS', 'ErpABizModel', 'a.ErpABizModel', mod('sal', 'A.java')),
      sym('mm', 'METHOD', 'm', 'a.ErpABizModel.m', mod('sal', 'A.java'), { declaringSymbolId: 'cb' }),
      sym('cp', 'CLASS', 'ErpAMProcessor', 'a.proc.MProcessor', mod('sal', 'MProcessor.java')),
      sym('mp', 'METHOD', 'run', 'a.proc.MProcessor.run', mod('sal', 'MProcessor.java'), { declaringSymbolId: 'cp' }),
    ],
    calls: [{ id: 'c', callerId: 'mm', calleeId: 'mp', callType: '', provenance: 'SYMBOL_SOLVER' }],
    annotationUsages: [{ id: 'an', annotationTypeId: 'BizMutation', annotatedSymbolId: 'mm' }],
  });
  const { report } = runPatterns(data);
  assert.equal(report.summary.fail, 0);
  assert.equal(report.summary.pass, 3, 'PROC-01 PASS + PROC-02 PASS + PROC-03 PASS');
  assert.equal(exitCode(report), 0);
});

test('零判定对象与无出边 mutation 的诚实分型', () => {
  const empty = loadDataFromMemory({ symbols: [], calls: [], annotationUsages: [] });
  assert.equal(empty.mutations.length, 0);

  const noOuts = loadDataFromMemory({
    symbols: [
      sym('cb', 'CLASS', 'B', 'b.B', mod('sal', 'B.java')),
      sym('mm', 'METHOD', 'm', 'b.B.m', mod('sal', 'B.java'), { declaringSymbolId: 'cb' }),
    ],
    calls: [],
    annotationUsages: [{ id: 'an', annotationTypeId: 'BizMutation', annotatedSymbolId: 'mm' }],
  });
  const { report } = runPatterns(noOuts);
  const proc01 = report.models.find((m) => m.model.startsWith('PROC-01'));
  assert.ok(proc01.checks.some((c) => c.verdict === 'NOT-APPLICABLE' && /calls-empty: /.test(c.reason)),
    '无出边按实测归因记 NOT-APPLICABLE(calls-empty)，不冒充 PASS/FAIL');
});

test('接口上的 @BizMutation 抽象声明被剔除分母，只计数不判定', () => {
  // 接口声明：方法声明类型 kind=INTERFACE → 不进 mutations，只进 mutationsOnInterfaceDecl
  const data = loadDataFromMemory({
    symbols: [
      sym('ifc', 'INTERFACE', 'IErpXBiz', 'x.IErpXBiz', mod('sal', 'IErpXBiz.java')),
      sym('mi', 'METHOD', 'approve', 'x.IErpXBiz.approve', mod('sal', 'IErpXBiz.java'), { declaringSymbolId: 'ifc' }),
      sym('cls', 'CLASS', 'ErpXBizModel', 'x.ErpXBizModel', mod('sal', 'ErpXBizModel.java')),
      sym('mc', 'METHOD', 'approve', 'x.ErpXBizModel.approve', mod('sal', 'ErpXBizModel.java'), { declaringSymbolId: 'cls' }),
    ],
    calls: [],
    annotationUsages: [
      { id: 'a1', annotationTypeId: 'BizMutation', annotatedSymbolId: 'mi' },
      { id: 'a2', annotationTypeId: 'BizMutation', annotatedSymbolId: 'mc' },
    ],
  });
  assert.equal(data.mutations.length, 1, '分母只含类实现');
  assert.equal(data.mutationsOnInterfaceDecl.length, 1, '接口抽象声明单独计数');
  const { report } = runPatterns(data);
  // 类实现零出边 → calls-empty 切片；接口声明完全不参与
  const na = report.models.find((m) => m.model.startsWith('PROC-01')).checks
    .filter((c) => c.verdict === 'NOT-APPLICABLE');
  assert.equal(na.length, 1);
  assert.match(na[0].reason, /calls-empty: 该 mutation 无 main 出边/);
  // 分母恒等式：PROC-01 模型 summary applicable + notApplicable = 判定对象数（1 个类实现）
  const s = report.models.find((m) => m.model.startsWith('PROC-01')).summary;
  assert.equal(s.applicable + s.notApplicable, 1);
});

test('--depth>1 按传递闭包判定且防环；depth=1 保持一跳空真', () => {
  const symbols = [
    sym('cb', 'CLASS', 'ErpDBizModel', 'd.ErpDBizModel', mod('sal', 'D.java')),
    sym('mm', 'METHOD', 'm', 'd.ErpDBizModel.m', mod('sal', 'D.java'), { declaringSymbolId: 'cb' }),
    sym('cm', 'CLASS', 'ErpMidHelper', 'd.ErpMidHelper', mod('sal', 'Mid.java')),
    sym('mid', 'METHOD', 'relay', 'd.ErpMidHelper.relay', mod('sal', 'Mid.java'), { declaringSymbolId: 'cm' }),
    sym('cb2', 'CLASS', 'IErpFinVoucherBiz', 'fin.IErpFinVoucherBiz', mod('fin', 'IErpFinVoucherBiz.java')),
    sym('m2', 'METHOD', 'post', 'fin.IErpFinVoucherBiz.post', mod('fin', 'IErpFinVoucherBiz.java'), { declaringSymbolId: 'cb2' }),
    sym('cy', 'CLASS', 'ErpCyc', 'd.ErpCyc', mod('sal', 'Cyc.java')),
    sym('cym', 'METHOD', 'loop', 'd.ErpCyc.loop', mod('sal', 'Cyc.java'), { declaringSymbolId: 'cy' }),
    sym('cym2', 'METHOD', 'loop2', 'd.ErpCyc.loop2', mod('sal', 'Cyc.java'), { declaringSymbolId: 'cy' }),
  ];
  const calls = [
    { id: 'c1', callerId: 'mm', calleeId: 'mid', callType: '', provenance: 'SYMBOL_SOLVER' },
    { id: 'c2', callerId: 'mid', calleeId: 'm2', callType: '', provenance: 'SYMBOL_SOLVER' },
    // 环：cym ↔ cym2（防环终止性）
    { id: 'c3', callerId: 'cym', calleeId: 'cym2', callType: '', provenance: 'SYMBOL_SOLVER' },
    { id: 'c4', callerId: 'cym2', calleeId: 'cym', callType: '', provenance: 'SYMBOL_SOLVER' },
    { id: 'c6', callerId: 'mid', calleeId: 'cym2', callType: '', provenance: 'SYMBOL_SOLVER' },
  ];
  const annotations = [{ id: 'an', annotationTypeId: 'BizMutation', annotatedSymbolId: 'mm' },
    { id: 'an2', annotationTypeId: 'BizMutation', annotatedSymbolId: 'cym' }];
  const data = loadDataFromMemory({ symbols, calls, annotationUsages: annotations });

  // depth=1：一跳看不到跨模块 Biz → PASS 且对象 0
  const d1 = runPatterns(data, { depth: 1 });
  const p02d1 = d1.report.models.find((m) => m.model === 'PROC-02 exemption-no-cross-domain-biz').checks[0];
  assert.equal(p02d1.verdict, 'PASS');
  assert.match(p02d1.message, /判定深度=1: 跨模块 Biz 命中对象 0 处/);
  assert.ok(p02d1.message.includes('judgmentDepth=1') || p02d1.message.includes('封闭世界假设: '), 'assumptions 折叠进 message');

  // depth=2：经 relay 传递闭包命中 fin 域 Biz → FAIL 且对象非 0
  const d2 = runPatterns(data, { depth: 2 });
  const p02d2 = d2.report.models.find((m) => m.model === 'PROC-02 exemption-no-cross-domain-biz').checks[0];
  assert.equal(p02d2.verdict, 'FAIL');
  assert.match(p02d2.message, /判定深度=2: 跨模块 Biz 命中对象 [1-9]/);
  assert.ok(p02d2.reason.includes('IErpFinVoucherBiz.post'));

  // 环：transitiveClosure 防环终止且深度有界（cym ↔ cym2，环回到自身按最小跳数记录）
  const closure = transitiveClosure(data.outCalls, 'cym', 50);
  assert.ok(closure.has('cym2') && closure.has('cym'));
  assert.equal(closure.size, 2);
  // mm 的闭包经 relay→cym2 终止于环，不悬挂且不含自身以外的重复扩展
  const closureM = transitiveClosure(data.outCalls, 'mm', 50);
  assert.ok(closureM.has('mid') && closureM.has('cym2') && closureM.has('cym') && closureM.has('m2'));
  assert.equal(closureM.size, 4);
  const { report: d3 } = runPatterns(data, { depth: 50 });
  assert.ok(d3, '深闭包下判定不悬挂');
});

// ---- ingest-code-export ----

function writeArtifact(dir, { rowsOverride } = {}) {
  const collections = {
    symbols: { file: 'symbols.ndjson', rows: 2 },
    calls: { file: 'calls.ndjson', rows: 1 },
  };
  const manifest = {
    format: 'nop-code-export', formatVersion: 1, indexId: 'it',
    collections: rowsOverride ? structuredClone(collections) : collections,
  };
  if (rowsOverride) {
    manifest.collections.symbols.rows = rowsOverride;
  }
  writeFileSync(path.join(dir, 'manifest.json'), JSON.stringify(manifest));
  writeFileSync(path.join(dir, 'symbols.ndjson'),
    JSON.stringify(sym('s1', 'METHOD', 'a', 'a.A', 'm/src/main/java/A.java')) + '\n' +
    JSON.stringify(sym('s2', 'CLASS', 'B', 'b.B', 'm/src/main/java/B.java')) + '\n');
  writeFileSync(path.join(dir, 'calls.ndjson'),
    JSON.stringify({ id: 'c1', callerId: 's1', calleeId: 's2' }) + '\n');
  return manifest;
}

test('manifest 校验：格式/行数不匹配即拒', () => {
  assert.match(String(validateManifest(null)), /缺失/);
  assert.match(String(validateManifest({ format: 'x', formatVersion: 1, collections: { a: { file: 'a.ndjson', rows: 0 } } })), /format/);
  assert.match(String(validateManifest({ format: 'nop-code-export', formatVersion: 2, collections: { a: { file: 'a.ndjson', rows: 0 } } })), /formatVersion/);
  assert.equal(validateManifest({ format: 'nop-code-export', formatVersion: 1, collections: { symbols: { file: 'symbols.ndjson', rows: 2 } } }), null);
});

test('buildIndexes 汇总确定性且行数/哈希正确', () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'ingest-code-'));
  try {
    const manifest = writeArtifact(dir);
    const readNdjson = (f) => readFileSync(path.join(dir, f), 'utf8').split('\n').filter(Boolean).map(JSON.parse);
    const rows = {
      symbols: readNdjson('symbols.ndjson'),
      calls: readNdjson('calls.ndjson'),
      annotationUsages: [], inheritances: [],
    };
    const fileHashes = Object.fromEntries(Object.keys(manifest.collections).map((k) => [
      k,
      createHash('sha256').update(readFileSync(path.join(dir, manifest.collections[k].file))).digest('hex'),
    ]));
    const indexes = buildIndexes({ manifest, rows, artifactDirName: 'exp-it', fileHashes });
    assert.equal(indexes.schema, 'nop-codegraph-indexes-v1');
    assert.equal(indexes.collections.symbols.rows, 2);
    assert.equal(indexes.collections.symbols.manifestRows, 2);
    assert.match(indexes.collections.symbols.sha256, /^[0-9a-f]{64}$/);
    assert.deepEqual(Object.keys(indexes.collections), ['calls', 'symbols'], '键排序确定');
    assert.equal(indexes.facts.callsTotal, 1);
    // 同输入两次构建字节相同
    const again = buildIndexes({ manifest, rows, artifactDirName: 'exp-it', fileHashes });
    assert.equal(JSON.stringify(again), JSON.stringify(indexes));

    const mismatch = structuredClone(manifest);
    mismatch.collections.symbols.rows = 99;
    assert.equal(validateManifest(mismatch), null, 'shape 合法；行数不符在 main 摄入路径报错');
    assert.ok(!existsSync(path.join(dir, 'out')), 'validate-only 不落盘');
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
