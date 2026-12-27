/**
 * e3-consumption-engine.test.mjs — M3-WI6 pipeline tests（plan `cons-tests` 验证键）。
 *
 * 覆盖：
 *  - 七通道扫描器夹具（注入式 erp source + codegraph + runtime pages）：每通道至少一正一负 sweep、
 *    hitCount 引擎实测（无调用方自报）、java-accessor `approx:upper` 标注在场；
 *    非法 sweep（closed universe 外通道 / 负 hitCount / 非法 state）被 channels.mjs 校验器拒绝。
 *  - C2 分型纪律：门过 → crud-only（crud 基底）/ dead-candidate（无 crud 基底）；不可扫通道
 *    （mapper 输入面缺席）→ unknown + unprovable(input-face-empty)；正信号 → business-consumed；
 *    runtime 实体自有 CRUD 页命中归 CRUD 基底、跨页命中计业务信号。
 *  - C3 Java authority 参数差分：@BizAction 站点解析、P1.Param × P5.Use 集合差分
 *    violated 正例（声明参数未消费）+ proved 正例 + §6 witness 纪律（unprovable 禁带 witness）。
 *  - field-sweep-input-v1 经 channels.mjs validateSweepInput 全量合法；registry（channel-registry-v1）
 *    complete+valid；certificate-input-ready 证据面经 certificate.mjs validateEvidence/validateAxes 合法。
 *  - CLI：`--out` 入 `analyzed` 拒绝（exit 2，零写入）。
 *  - 真实语料集成（ERP committed c889aab2f + analyzed/erp-codegraph/erp-runtime）：验收锚
 *    ErpCsTicket.progress → unknown（否定门 core 过但 mapper 通道输入面缺席，不冒充 crud-only）、
 *    lastEscalationAt/escalationCount/lastEscalationLevel → business-consumed（消费面
 *    ErpCsTicketScanOverdueTicketsProcessor.java）；@BizAction 24 站点；erpHeadObserved divergence 登记。
 *
 * 零依赖，Node >= 25。
 */

import assert from 'node:assert/strict';
import fs from 'node:fs';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import test from 'node:test';
import {
  buildE3Consumption,
  buildFieldSweepInput,
  loadCodegraph,
  loadRuntimePages,
  parseBizActionSites,
  runParamDifferential,
  scanConfigKeys,
  scanJavaAccessors,
  scanMapperXml,
  scanPropertyCopy,
  scanRuntimeActivation,
  scanViewBinding,
  scanXbizXpl,
  TYPINGS,
} from '../e3-consumption-engine.mjs';
import { validateSweepInput } from '../field-observability/channels.mjs';
import { validateAxes, validateEvidence } from '../field-observability/certificate.mjs';
import { CHANNEL_UNIVERSE } from '../field-observability/gates.mjs';
import { GitErpSource } from '../e1-declaration-engine.mjs';

const TOOLS = path.dirname(path.dirname(fileURLToPath(import.meta.url)));
const CLI = path.join(TOOLS, 'e3-consumption-engine.mjs');
const ERP_ROOT = '/Volumes/data2/app/nop-app-erp';
const SCHEMA_ROOT = '/Users/abc/app/nop-entropy-wt/nop-entropy-master/nop-kernel/nop-xdefs/src/main/resources/_vfs/nop/schema';

// -------- 夹具基础设施 --------

/** 合成 ERP source：以路径→内容 map 代替 git show（committed-only 读取抽象注入）。 */
class FixtureErpSource {
  constructor(files, head) {
    this.files = Object.keys(files).sort();
    this.map = files;
    this.head = head ?? 'feedface9';
    this.erpRoot = '/nonexistent-fixture-root';
  }
  listFiles() { return this.files; }
  has(p) { return this.files.includes(p); }
  read(p) {
    if (!(p in this.map)) throw new Error(`fixture file missing: ${p}`);
    return this.map[p];
  }
  readAtHead(p) { return p in this.map ? this.map[p] : null; }
  headShort() { return this.head; }
}

const FQCN = 'app.t.dao.entity.Todo';

function fixtureFactModel({ useFacts = [], paramDeclarations = [], duplicates = 0 } = {}) {
  const fields = ['alpha', 'beta', 'gamma', 'delta', 'epsilon', 'zeta'];
  const declarations = fields.flatMap((f) => {
    const row = {
      declaredIn: `vfs:erp/t/model/Todo/_Todo.xmeta`,
      file: 'erp/t/model/Todo/_Todo.xmeta',
      kind: 'field', layer: 'meta', line: 10, origin: 'handwritten', propId: null,
      subject: `entity:${FQCN}.field:${f}`, typeRef: 'String', xmeta: true,
    };
    return duplicates && f === 'alpha' ? [row, { ...row, layer: 'orm', line: 99 }] : [row];
  });
  return {
    runId: 'fixture-fact-model',
    workItem: 'M1-WI3',
    erpCommit: 'c889aab2f',
    p1: { fieldDeclarations: declarations, paramDeclarations },
    p5: { useFacts, channels: ['view-binding'], javaAbsenceDeclaration: { status: 'absent', reason: 'WI6' } },
    p3: { edges: [] },
  };
}

/** 合成 codegraph：accessor 符号 + caller 符号 + calls（caller filePath 驱动业务面谓词）。 */
function fixtureCodegraph() {
  const genPath = 'module-t/erp-t-dao/src/main/java/app/t/dao/entity/_gen/_Todo.java';
  const procPath = 'module-t/erp-t-service/src/main/java/app/t/service/processor/TodoScanProcessor.java';
  const symbols = [
    { id: 's-getAlpha', kind: 'METHOD', name: 'getAlpha', qualifiedName: `${FQCN.replace(/\.Todo$/, '._gen._Todo')}.getAlpha`, filePath: genPath, line: 10 },
    { id: 's-getBeta', kind: 'METHOD', name: 'getBeta', qualifiedName: `${FQCN.replace(/\.Todo$/, '._gen._Todo')}.getBeta`, filePath: genPath, line: 20 },
    { id: 's-getDelta', kind: 'METHOD', name: 'getDelta', qualifiedName: `${FQCN.replace(/\.Todo$/, '._gen._Todo')}.getDelta`, filePath: genPath, line: 25 },
    { id: 'c-proc', kind: 'METHOD', name: 'scan', qualifiedName: 'app.t.service.processor.TodoScanProcessor.scan', filePath: procPath, line: 30 },
    { id: 'c-gen', kind: 'METHOD', name: 'genUse', qualifiedName: 'app.t.dao.entity._gen._Todo.genUse', filePath: genPath, line: 40 },
  ];
  const calls = [
    { callerId: 'c-proc', calleeId: 's-getAlpha', line: 31 }, // 业务 accessor 消费
    { callerId: 'c-gen', calleeId: 's-getBeta', line: 41 }, // _gen CRUD 基底
    { callerId: 'c-gen', calleeId: 's-getDelta', line: 42 }, // delta：自有 CRUD 页 runtime + _gen 基底 → crud-only
  ];
  const files = [
    { id: 'f-gen', filePath: genPath },
    { id: 'f-proc', filePath: procPath },
  ];
  return { symbols, calls, files };
}

function fixtureErp({ withMapper = true } = {}) {
  const files = {
    'module-t/erp-t-dao/src/main/java/app/t/dao/entity/Todo.java': 'public class Todo {}',
    'module-t/erp-t-dao/src/main/java/app/t/dao/entity/_gen/_Todo.java': 'public class _Todo {}',
    'module-t/erp-t-service/src/main/java/app/t/service/processor/TodoScanProcessor.java': 'class TodoScanProcessor {}',
    'erp/t/model/Todo/Todo.xbiz': '<entity><source>entity.alpha + entity.alpha</source></entity>',
    'module-t/erp-t-api/src/main/java/app/t/api/beans/TodoActionInputBean.java': 'class TodoActionInputBean { String zeta; }',
    'module-t/erp-t-dao/src/main/java/app/t/biz/ITodoBiz.java': [
      'public interface ITodoBiz {',
      '    @BizAction',
      '    Todo actOne(@Name("pIn") String pIn, IServiceContext context);',
      '',
      '    @BizAction',
      '    Todo actTwo(@Name("pBoth") String pBoth, IServiceContext context);',
      '}',
    ].join('\n'),
    'module-t/erp-t-service/src/main/java/app/t/service/entity/TodoBizModel.java': [
      'public class TodoBizModel {',
      '    public Todo actOne(String pIn, IServiceContext context) {',
      '        return dao().query(pIn);',
      '    }',
      '',
      '    public Todo actTwo(String pBoth, IServiceContext context) {',
      '        return null;',
      '    }',
      '}',
    ].join('\n'),
  };
  if (withMapper) {
    files['module-t/erp-t-dao/src/main/resources/mapper/TodoMapper.xml'] = '<mapper>select gamma from Todo</mapper>';
  }
  return new FixtureErpSource(files);
}

const FIXTURE_RUNTIME_PAGES = [
  { path: '/cap/pages/Todo/main.page.json', text: '@mutation:Todo__save {"name":"delta"}' }, // 实体自有 CRUD 页
  { path: '/cap/pages/Other/main.page.json', text: '@mutation:Todo__save {"name":"zeta"}' }, // 跨页（业务）
];

const FIXTURE_COPIER = [
  { path: 'module-t/erp-t-service/src/main/java/app/t/service/copy/TodoCopier.java', text: 'OrmEntityCopier.copy(Todo source); source.getZeta();' },
];

const FIXTURE_CONFIG_SITES = [
  { path: 'module-t/erp-t-service/src/main/java/app/t/service/TodoConfigs.java', line: 12, key: 'erp.t.alpha.enabled' },
];

function fixtureOverrides() {
  return { copierFiles: FIXTURE_COPIER, configKeySites: FIXTURE_CONFIG_SITES };
}

const FIXTURE_VIEW_FACTS = [
  { channel: 'view-binding', channelKind: 'invoke', subject: 'vfs:erp/t/model/Todo/Todo.xbiz', consumer: 'vfs:erp/t/model/Todo/Todo.xbiz', candidateTarget: 'zeta', surface: 'feat:zeta', kind: 'use', resolutionTier: 'heuristic', approx: true, targetKind: 'feature' },
];

function fixtureBuild({ withMapper = true, factModel } = {}) {
  return buildE3Consumption({
    erp: fixtureErp({ withMapper }),
    erpCommit: 'c889aab2f',
    erpHeadObserved: 'feedface9',
    factModel: factModel ?? fixtureFactModel({ useFacts: FIXTURE_VIEW_FACTS, duplicates: 1 }),
    codegraph: fixtureCodegraph(),
    runtimePages: FIXTURE_RUNTIME_PAGES,
    schemaRootLabel: SCHEMA_ROOT,
    overrides: fixtureOverrides(),
  });
}

const subjectOf = (report, field) => report.fieldSignals.find((f) => f.subject === `entity:${FQCN}.field:${field}`);

// -------- 七通道扫描器：每通道一正一负 + 校验器纪律 --------

test('C1-a java-accessor: business accessor call positive, _gen-only field negative, approx:upper present', () => {
  const report = fixtureBuild();
  assert.equal(subjectOf(report, 'alpha').signals['java-accessor'], 1);
  assert.equal(subjectOf(report, 'alpha').businessSignals['java-accessor'], 1);
  assert.equal(subjectOf(report, 'beta').signals['java-accessor'], 0); // caller 在 _gen：业务通道不记命中
  assert.equal(subjectOf(report, 'beta').businessSignals['java-accessor'], 0);
  assert.equal(subjectOf(report, 'beta').crudBaseline, true); // _gen CRUD 基底由 crudBaseline 留痕
  assert.equal(subjectOf(report, 'epsilon').signals['java-accessor'], 0); // 负例：零命中不推 absent
  const ja = report.channelReports.find((c) => c.channel === 'java-accessor');
  assert.equal(ja.approx, 'upper');
  assert.ok(ja.scope.includes('approx:upper'));
});

test('C1-b..g: each remaining channel has one positive and one negative fixture sweep', () => {
  const report = fixtureBuild();
  const sig = (field, ch) => subjectOf(report, field).signals[ch];
  // property-copy：自定义 action bean 正例（zeta）/ 无复制面字段负例（alpha）
  assert.ok(sig('zeta', 'property-copy') >= 1);
  assert.equal(sig('alpha', 'property-copy'), 0);
  // mybatis-mapper-xml：mapper 字段引用正例（gamma）/ 无引用负例（alpha）
  assert.ok(sig('gamma', 'mybatis-mapper-xml') >= 1);
  assert.equal(sig('alpha', 'mybatis-mapper-xml'), 0);
  // xbiz-xpl：<source> 字面正例（alpha）/ 无 source 字段负例（beta）
  assert.ok(sig('alpha', 'xbiz-xpl') >= 2); // entity.alpha 出现两次，引擎实测
  assert.equal(sig('beta', 'xbiz-xpl'), 0);
  // view-binding：WI3 useFacts 复用正例（zeta）/ 无 fact 负例（alpha）
  assert.ok(sig('zeta', 'view-binding') >= 1);
  assert.equal(sig('alpha', 'view-binding'), 0);
  // config-key-consumer：key 段精确匹配正例（alpha）/ 无匹配负例（beta）
  assert.ok(sig('alpha', 'config-key-consumer') >= 1);
  assert.equal(sig('beta', 'config-key-consumer'), 0);
  // runtime-activation：实体自有 CRUD 页归 CRUD 基底（delta），跨页命中计业务（zeta）
  assert.ok(subjectOf(report, 'delta').signals['runtime-activation'] >= 1);
  assert.equal(subjectOf(report, 'delta').businessSignals['runtime-activation'], 0); // 自有页 → 非业务
  assert.ok(subjectOf(report, 'zeta').businessSignals['runtime-activation'] >= 1); // 跨页 → 业务
  assert.equal(sig('epsilon', 'runtime-activation'), 0);
});

test('scanner units: zero-hit channel maps stay empty; mapper input-face absence reported', () => {
  const erp = fixtureErp({ withMapper: false });
  const mapperFiles = erp.listFiles().filter((p) => /Mapper\.xml$/.test(p.split('/').pop()))
    .map((p) => ({ path: p, text: erp.read(p) }));
  const fields = [{ fqcn: FQCN, short: 'Todo', field: 'gamma', subject: `entity:${FQCN}.field:gamma` }];
  const r = scanMapperXml({ mapperFiles, entityFields: fields });
  assert.equal(r.inputFaceCount, 0);
  assert.equal(r.hits.size, 0); // 输入面缺席：无命中事实，不由扫描器宣称
  const cg = fixtureCodegraph();
  const acc = scanJavaAccessors({ codegraph: cg, entityFields: fields });
  assert.equal(acc.get(`entity:${FQCN}.field:gamma`), undefined);
  const rt = scanRuntimeActivation({ pages: [], entityFields: fields });
  assert.equal(rt.inputFaceCount, 0);
  const vb = scanViewBinding({ useFacts: [], entityFields: fields });
  assert.equal(vb.size, 0);
  const ck = scanConfigKeys({ configKeySites: [], entityFields: fields });
  assert.equal(ck.size, 0);
  const pc = scanPropertyCopy({ copierFiles: [], beanFiles: [], entityFields: fields });
  assert.equal(pc.size, 0);
  const xb = scanXbizXpl({ xbizFiles: [], entityFields: fields });
  assert.equal(xb.size, 0);
});

// -------- field-sweep-input-v1 校验纪律 --------

test('field-sweep-input-v1: anchor-style sweep validates; illegal sweeps rejected by channels.mjs', () => {
  const perChannel = new Map(CHANNEL_UNIVERSE.map((ch) => [ch, {
    hitCount: ch === 'java-accessor' ? 2 : 0,
    evidence: ch === 'java-accessor' ? [{ path: 'x/Processor.java', lines: '31', scope: 'java-accessor-call' }] : [],
  }]));
  const input = buildFieldSweepInput({ subject: `entity:${FQCN}.field:alpha`, perChannel, commit: 'c889aab2f' });
  assert.doesNotThrow(() => validateSweepInput(input));
  assert.equal(input.state, 'present');
  assert.equal(input.channels.length, CHANNEL_UNIVERSE.length);
  assert.equal(input.channels.find((c) => c.channel === 'java-accessor').hitCount, 2);
  // 非法：closed universe 外通道
  assert.throws(() => validateSweepInput({
    schema: 'field-sweep-input-v1', subject: 's', state: 'present',
    channels: [{ channel: 'nonexistent-channel', pattern: 'p', scope: 'data-plane:x; range:y', hitCount: 0, sweepEvidence: [{ path: 'p', lines: '0', scope: 's' }] }],
  }), /unknown channel/);
  // 非法：负 hitCount
  assert.throws(() => validateSweepInput({
    schema: 'field-sweep-input-v1', subject: 's', state: 'present',
    channels: [{ channel: 'java-accessor', pattern: 'p', scope: 'data-plane:x; range:y', hitCount: -1, sweepEvidence: [{ path: 'p', lines: '0', scope: 's' }] }],
  }), /hitCount/);
  // 非法：state 越界
  assert.throws(() => validateSweepInput({
    schema: 'field-sweep-input-v1', subject: 's', state: 'unused',
    channels: [],
  }), /state/);
});

// -------- C2 分型纪律 --------

test('C2 typing: gate credited -> crud-only / dead-candidate; positive signal -> business-consumed', () => {
  const report = fixtureBuild({ withMapper: true });
  assert.deepEqual([...TYPINGS].sort(), ['business-consumed', 'crud-only', 'dead-candidate', 'unknown'].sort());
  // alpha：java 正信号 → business-consumed（proved 正向）
  assert.equal(subjectOf(report, 'alpha').typing, 'business-consumed');
  // beta：仅 _gen CRUD 基底 + 门过（mapper 在场，全通道可扫）→ crud-only
  const beta = subjectOf(report, 'beta');
  assert.equal(beta.typing, 'crud-only');
  assert.equal(beta.crudBaseline, true);
  assert.equal(beta.gate.credited, true);
  assert.equal(beta.gate.gatePassed, true);
  // delta：仅实体自有 CRUD 页 runtime 命中（归基底）→ 门过 → crud-only
  assert.equal(subjectOf(report, 'delta').typing, 'crud-only');
  // epsilon：全零且无 CRUD 基底 → 门过 → dead-candidate（候选，非 absent 断言）
  const epsilon = subjectOf(report, 'epsilon');
  assert.equal(epsilon.typing, 'dead-candidate');
  assert.equal(epsilon.crudBaseline, false);
  // gamma/zeta：mapper / property-copy / view-binding 正信号 → business-consumed
  assert.equal(subjectOf(report, 'gamma').typing, 'business-consumed');
  assert.equal(subjectOf(report, 'zeta').typing, 'business-consumed');
  // P1 重复声明（alpha 双层声明）只产生一个唯一 subject 记录
  assert.equal(report.fieldSignals.filter((f) => f.field === 'alpha').length, 1);
  // 所有 fieldSignals 的 gate 未 credited 时 typing 必须 unknown（门纪律）
  for (const f of report.fieldSignals) {
    if (f.typing === 'crud-only' || f.typing === 'dead-candidate') {
      assert.equal(f.gate.credited, true, f.subject);
    }
  }
});

test('C2 typing: unscannable channel forces unknown + unprovable(input-face-empty)', () => {
  const report = fixtureBuild({ withMapper: false });
  assert.ok(report.localDenominator.channelsUnscannable.includes('mybatis-mapper-xml'));
  const reasons = report.unprovableLedger.map((u) => u.reason);
  assert.ok(reasons.includes('unprovable(input-face-empty)'));
  const beta = subjectOf(report, 'beta');
  assert.equal(beta.typing, 'unknown'); // 门 core 过但不可扫通道 → 强制 unknown（不冒充 crud-only）
  assert.equal(beta.gate.gatePassed, true);
  assert.equal(beta.gate.credited, false);
  for (const u of report.unprovableLedger.flat()) {
    assert.equal(Object.keys(u).includes('witness'), false);
    assert.equal(Object.keys(u).includes('subjectId'), false);
  }
});

// -------- C3 Java authority 参数差分 --------

test('C3 @BizAction sites + P1.Param × P5.Use differential: violated positive, proved positive, witness discipline', () => {
  const erp = fixtureErp();
  const sites = parseBizActionSites(erp);
  assert.equal(sites.length, 2);
  assert.deepEqual(sites.map((s) => s.methodName), ['actOne', 'actTwo']);
  assert.deepEqual(sites[0].params, ['pIn', 'context']);
  const paramDeclarations = [
    { subject: `param:${FQCN}.actOne.pIn`, file: 'erp/t/model/Todo/Todo.xbiz', line: 3, kind: 'param', declaredIn: `entity:${FQCN}.action:actOne`, origin: 'handwritten', layer: 'base', mandatory: true, typeRef: 'String', argId: null },
    { subject: `param:${FQCN}.actTwo.pBoth`, file: 'erp/t/model/Todo/Todo.xbiz', line: 6, kind: 'param', declaredIn: `entity:${FQCN}.action:actTwo`, origin: 'handwritten', layer: 'base', mandatory: true, typeRef: 'String', argId: null },
  ];
  const entries = runParamDifferential({ erp, sites, paramDeclarations });
  const one = entries.find((e) => e.methodName === 'actOne');
  const two = entries.find((e) => e.methodName === 'actTwo');
  assert.equal(one.verdict, 'proved');
  assert.deepEqual(one.consumed, ['pIn']);
  assert.equal(two.verdict, 'violated');
  assert.equal(two.violated.length, 1);
  const w = two.violated[0];
  for (const k of ['subjectId', 'file', 'line', 'model', 'trace']) assert.ok(w[k] !== undefined && w[k] !== null);
  assert.equal(w.subjectId, `param:${FQCN}.actTwo.pBoth`);
  assert.ok(w.trace.impl.endsWith('TodoBizModel.java'));
  assert.equal(Number.isInteger(w.line) && w.line > 0, true);
  // §6：本差分无 unprovable 时不得伪造
  assert.equal(two.unprovable.length, 0);
  assert.equal(one.unprovable.length, 0);
});

test('C3 differential: P1 absence registers unprovable with closed reason and no witness, site face fallback still computed', () => {
  const erp = fixtureErp();
  const sites = parseBizActionSites(erp);
  const entries = runParamDifferential({ erp, sites, paramDeclarations: [] });
  assert.equal(entries.length, 2);
  for (const e of entries) {
    assert.equal(e.declarationFace, 'java-authority-site-params');
    assert.ok(e.unprovable.some((u) => u.reason === 'unprovable(p1-param-declarations-absent)'));
    for (const u of e.unprovable) {
      assert.equal(Object.keys(u).includes('witness'), false);
      assert.equal(Object.keys(u).includes('subjectId'), false);
    }
  }
});

// -------- 输出信封：registry / certificate-input-ready / 确定性信封形状 --------

test('envelope: channel-registry-v1 complete+valid; anchor sweep payloads certificate-input-ready; no clock timestamps', () => {
  const report = fixtureBuild();
  assert.equal(report.channelRegistry.schema, 'channel-registry-v1');
  assert.equal(report.channelRegistry.valid, true);
  assert.equal(report.channelRegistry.channels.length, CHANNEL_UNIVERSE.length);
  for (const s of report.sweeps) {
    assert.doesNotThrow(() => validateSweepInput(s.sweepInput));
    assert.doesNotThrow(() => validateAxes(s.axes));
    assert.doesNotThrow(() => validateEvidence(s.evidence));
    assert.equal(s.certificateLinkage.interface, 'field-coverage-certificate-v1');
  }
  const text = JSON.stringify(report);
  assert.equal(/\d{4}-\d{2}-\d{2}T/.test(text), false); // 无时钟戳
  assert.equal(report.verdictContract.typingClosedSet.length, 4);
});

// -------- CLI：--out 入 analyzed 拒绝（exit 2，零写入） --------

test('CLI: --out under analyzed/ refused with exit 2 and zero write', () => {
  const outPath = path.join(TOOLS, '_tmp/e3-refusal/analyzed/e3-consumption.json');
  fs.rmSync(path.join(TOOLS, '_tmp/e3-refusal'), { recursive: true, force: true });
  const r = spawnSync('node', [CLI,
    '--erp-root', ERP_ROOT,
    '--schema-root', SCHEMA_ROOT,
    '--out', outPath,
  ], { encoding: 'utf8' });
  assert.equal(r.status, 2, `stderr: ${r.stderr}`);
  assert.equal(fs.existsSync(outPath), false);
  fs.rmSync(path.join(TOOLS, '_tmp/e3-refusal'), { recursive: true, force: true });
});

// -------- 真实语料集成（ERP committed c889aab2f） --------

test('real corpus: acceptance anchors land honestly; @BizAction=24; head-divergence registered', { timeout: 600000 }, () => {
  const erp = new GitErpSource({ erpRoot: ERP_ROOT, commit: 'c889aab2f' });
  const report = buildE3Consumption({
    erp,
    erpCommit: 'c889aab2f',
    erpHeadObserved: erp.headShort(),
    factModel: JSON.parse(fs.readFileSync(path.join(TOOLS, 'data/dsl-semantic-view/dsl-fact-model.json'), 'utf8')),
    codegraph: loadCodegraph(path.join(TOOLS, '..', 'analyzed/erp-codegraph')),
    runtimePages: loadRuntimePages(path.join(TOOLS, '..', 'analyzed/erp-runtime/pages')),
    schemaRootLabel: SCHEMA_ROOT,
  });
  const anchor = (field) => report.fieldSignals.find((f) => f.subject === `entity:app.erp.cs.dao.entity.ErpCsTicket.field:${field}`);
  // progress：业务零信号，否定门 core 过但 mapper 通道输入面缺席 → unknown（不冒充 crud-only）
  const progress = anchor('progress');
  assert.equal(progress.typing, 'unknown');
  assert.equal(progress.gate.gatePassed, true);
  assert.equal(progress.gate.corePassed, true);
  assert.equal(progress.gate.credited, false);
  assert.deepEqual(progress.gate.unscannableChannels, ['mybatis-mapper-xml']);
  // escalation 三字段：业务消费（processor）→ business-consumed
  for (const field of ['lastEscalationAt', 'escalationCount', 'lastEscalationLevel']) {
    const f = anchor(field);
    assert.equal(f.typing, 'business-consumed', field);
    assert.ok(f.signals['java-accessor'] > 0, field);
  }
  const chain = report.impactChains.find((c) => c.subject.endsWith('ErpCsTicket.field:lastEscalationAt'));
  const ja = chain.channels.find((c) => c.channel === 'java-accessor');
  assert.ok(ja.consumers.some((p) => p.includes('ErpCsTicketScanOverdueTicketsProcessor.java')));
  // @BizAction 站点实测 24；head divergence 登记
  assert.equal(report.javaAuthorityParams.sites, 24);
  assert.equal(report.headDivergence.disposition, 'unprovable(head-divergence)');
  assert.ok(report.unprovableLedger.some((u) => u.reason === 'unprovable(head-divergence)'));
  // 四验收锚 sweep 全量 field-sweep-input-v1 合法 + certificate-input-ready
  assert.equal(report.sweeps.length, 4);
  for (const s of report.sweeps) {
    assert.doesNotThrow(() => validateSweepInput(s.sweepInput));
    assert.doesNotThrow(() => validateEvidence(s.evidence));
  }
  // registry complete+valid；epistemic 封闭
  assert.equal(report.channelRegistry.valid, true);
  for (const c of report.channelReports) {
    assert.ok(['measured', 'heuristic', 'judged', 'proved'].includes(c.epistemic));
    assert.ok(CHANNEL_UNIVERSE.includes(c.channel));
    assert.equal(c.hitCount >= 0, true);
  }
});
