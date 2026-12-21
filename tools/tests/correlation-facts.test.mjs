#!/usr/bin/env node
// correlation-facts.test.mjs — 跨产物关联事实单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §2.2（measured 输出契约）与 §4（信封）。
// 覆盖（M2-WI7 计划 Phase 1/2 Proof）：
//   1. normalizeEntity 两向（module:FQ → FQ；FQ 原样）与首个 ':' 语义
//   2. simpleNameIndex 零 / 单 / 多匹配（多匹配 sorted）
//   3. loadArtifacts 六种输入：合法 JSON 通过；合法 JSON 缺键 / 嵌套形状错误 / 非法 JSON /
//      不存在路径统一抛 CorrelationError
//   4. correlate({}) → 六条 join-skipped（state: absent、value: null、固定 reason、稳定排序）
//   5. factsReport 派生 summary 且为合法 v1 报告
//   6. runtime-model / runtime-orm：匹配、未匹配、moduleMismatch 作用域、unmapped 组、确实消费 model/orm
//   7. unprovable-impact：多 model 去重、example 首个、空 detail → unrecorded、summary 同口径
//   8. field-surface：meta∪view、歧义、零匹配、缺失列、normalize+去重、summary
//   9. gap-backlinks：出现数 vs distinct、有无 entity、dict resolved/missing、status 缺省
//  10. annotations-corpus：空语料 absent；非空按 kind 计数
//  11. 任意子集：未提供输入的 join 一律 join-skipped；同 fixture 两次同字节
//  12. join 内漏网 TypeError 被包装为 CorrelationError
//
// 用法: node --test tools/tests/correlation-facts.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { compareUtf8, validateKnowledgeReport } from '../knowledge-report.mjs';
import {
  CorrelationError, JOINT_IDS, JOINS, correlate, factsReport, loadArtifacts, normalizeEntity, simpleNameIndex,
} from '../correlation-facts.mjs';

// ---------------- 夹具 ----------------

const modelFixture = {
  entityToModule: {
    'app.demo.dao.entity.DemoOrder': 'order',
    'app.demo.dao.entity.DemoLine': 'order',
    'app.demo.dao.entity.DemoUser': 'user',
    'app.legacy.dao.entity.DemoUser': 'legacy',
  },
  metaFieldNames: {
    orderNo: ['app.demo.dao.entity.DemoOrder'],
    userName: ['app.demo.dao.entity.DemoUser'],
    ghostOnly: ['app.ghost.dao.entity.Ghost'],
  },
  viewFieldNames: {
    lineNo: ['DemoLine'],
    userName: ['DemoUser'],
    mystery: ['NoSuchEntity'],
  },
};

const ormFixture = {
  entityToModule: {
    'app.demo.dao.entity.DemoOrder': 'order',
    'app.demo.dao.entity.DemoLine': 'order',
    'app.demo.dao.entity.DemoUser': 'user',
  },
  fieldNames: {
    orderNo: ['order:app.demo.dao.entity.DemoOrder'],
    lineNo: ['order:app.demo.dao.entity.DemoLine', 'order:app.demo.dao.entity.DemoLine'],
    userName: ['user:app.demo.dao.entity.DemoUser'],
    extraColumn: ['order:app.demo.dao.entity.DemoOrder'],
  },
  dictToFields: { 'demo/status': ['orderStatus'], 'demo/type': ['orderType'] },
};

const runtimeFixture = {
  pages: [
    {
      url: '/a', pageName: 'A', entity: 'app.demo.dao.entity.DemoOrder',
      entityModule: 'order', ormTable: 'demo_order', moduleMismatch: false,
    },
    {
      url: '/b', pageName: 'B', entity: 'app.demo.dao.entity.DemoUser',
      entityModule: 'wrong-module', ormTable: 'demo_user', moduleMismatch: true,
    },
    {
      url: '/c', pageName: 'C', entity: 'app.unknown.dao.entity.Ghost',
      entityModule: 'ghost-module', ormTable: null,
    },
    { url: '/d', pageName: 'D' },
  ],
  model: { unmappedGroups: { UnmappedGroupA: 2, UnmappedGroupB: 1 } },
  orm: { mappedPages: 2, unmappedPages: 1 },
};

const checkReportFixture = {
  models: [
    {
      file: 'm/a.fsm.xml',
      checks: [
        { id: 'S', status: 'NOT-APPLICABLE', detail: 'no-transitions' },
        { id: 'S', status: 'NOT-APPLICABLE', detail: 'no-transitions' },
        { id: 'C0', status: 'PASS', detail: '' },
      ],
    },
    {
      file: 'm/b.fsm.xml',
      checks: [
        { id: 'S', status: 'NOT-APPLICABLE', detail: 'no-transitions' },
        { id: 'P3', status: 'VACUOUS-BY-CONSTRUCTION', detail: 'domain-too-large' },
        { id: 'S', status: 'NOT-APPLICABLE', detail: '' },
      ],
    },
    {
      file: 'm/c.fsm.xml',
      checks: [{ id: 'S', status: 'NOT-APPLICABLE', detail: '' }],
    },
  ],
};

const gapRegistryFixture = {
  gaps: [
    {
      id: 'GAP-one',
      dimension: 'business-axis',
      knownAxis: true,
      status: 'resolved',
      ormBacklinks: [
        { file: 'x.orm.xml', entity: 'app.demo.dao.entity.DemoOrder', field: 'orderNo' },
        { file: 'x.orm.xml', entity: 'app.demo.dao.entity.DemoOrder', field: 'orderNo' },
        { file: 'x.orm.xml', entity: 'app.demo.dao.entity.DemoOrder', field: 'noSuchField' },
        { file: 'x.orm.xml', dict: 'demo/status' },
        { file: 'x.orm.xml', dict: 'demo/missing' },
        { file: 'x.orm.xml' },
      ],
    },
    { id: 'GAP-two', dimension: 'tenant-audit', knownAxis: false, ormBacklinks: [] },
  ],
};

const annotationsFixture = { records: [] };
const annotationsRichFixture = {
  records: [{ kind: 'note' }, { kind: 'note' }, { kind: 'decision' }, {}],
};

const fullArtifacts = {
  model: modelFixture,
  orm: ormFixture,
  runtime: runtimeFixture,
  annotations: annotationsFixture,
  checkReport: checkReportFixture,
  gapRegistry: gapRegistryFixture,
};

function factsOfJoin(joinId, artifacts = fullArtifacts) {
  return correlate(artifacts).filter((fact) => fact.provenance === `correlation-facts:${joinId}`);
}

function factOfKind(facts, kind) {
  const found = facts.filter((fact) => fact.kind === kind);
  assert.equal(found.length, 1, `${kind} 恰好一条（得到 ${found.length}）`);
  return found[0];
}

function assertSorted(facts) {
  const keys = facts.map((fact) => [fact.subject, fact.kind, fact.id]);
  const sorted = [...keys].sort((a, b) => compareUtf8(a[0], b[0])
    || compareUtf8(a[1], b[1]) || compareUtf8(a[2], b[2]));
  assert.deepEqual(keys, sorted, 'facts 按 (subject, kind, id) 排序');
}

function writeJson(dir, name, value) {
  const file = path.join(dir, name);
  writeFileSync(file, JSON.stringify(value));
  return file;
}

// ---------------- 1. normalizeEntity ----------------

test('normalizeEntity：module:FQ → FQ，FQ 原样，按首个冒号切分', () => {
  assert.equal(normalizeEntity('order:app.demo.dao.entity.DemoOrder'), 'app.demo.dao.entity.DemoOrder');
  assert.equal(normalizeEntity('app.demo.dao.entity.DemoOrder'), 'app.demo.dao.entity.DemoOrder');
  assert.equal(normalizeEntity('a:b:c'), 'b:c');
  assert.throws(() => normalizeEntity(''), CorrelationError);
  assert.throws(() => normalizeEntity(undefined), CorrelationError);
});

// ---------------- 2. simpleNameIndex ----------------

test('simpleNameIndex：零 / 单 / 多匹配，多匹配桶 sorted', () => {
  const index = simpleNameIndex(modelFixture.entityToModule);
  assert.deepEqual(index.get('DemoOrder'), ['app.demo.dao.entity.DemoOrder']);
  assert.deepEqual(index.get('DemoUser'), [
    'app.demo.dao.entity.DemoUser',
    'app.legacy.dao.entity.DemoUser',
  ]);
  assert.deepEqual(index.get('NoSuchSimpleName') ?? [], [], '零匹配的空数组口径');
  assert.deepEqual(index.get('DemoLine'), ['app.demo.dao.entity.DemoLine']);
});

// ---------------- 3. loadArtifacts ----------------

test('loadArtifacts：六种输入合法 JSON 全部通过', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'correlation-load-'));
  try {
    const paths = {
      model: writeJson(dir, 'model.json', modelFixture),
      orm: writeJson(dir, 'orm.json', ormFixture),
      runtime: writeJson(dir, 'runtime.json', runtimeFixture),
      annotations: writeJson(dir, 'annotations.json', annotationsFixture),
      checkReport: writeJson(dir, 'check-report.json', checkReportFixture),
      gapRegistry: writeJson(dir, 'gap-registry.json', gapRegistryFixture),
    };
    const artifacts = await loadArtifacts(paths);
    assert.deepEqual(Object.keys(artifacts).sort(), Object.keys(paths).sort());
    assert.deepEqual(artifacts.model, modelFixture);
    assert.deepEqual(artifacts.checkReport, checkReportFixture);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadArtifacts：合法 JSON 但缺键 / 嵌套形状错误 → CorrelationError', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'correlation-shape-'));
  try {
    const broken = {
      model: { ...modelFixture, metaFieldNames: undefined },
      orm: { ...ormFixture, dictToFields: undefined },
      runtime: { ...runtimeFixture, model: undefined },
      annotations: { records: 'not-an-array' },
      checkReport: { models: [{ file: 'x.fsm.xml', checks: 'not-an-array' }] },
      gapRegistry: {
        gaps: [{ id: 'g', dimension: 'd', knownAxis: false, ormBacklinks: 'not-an-array' }],
      },
    };
    for (const [name, artifact] of Object.entries(broken)) {
      const file = writeJson(dir, `${name}.json`, artifact);
      await assert.rejects(
        loadArtifacts({ [name]: file }),
        (error) => error instanceof CorrelationError
          && error.message.startsWith(`${name}: 形状非法 `),
        `${name} 的形状错误必须映射为 CorrelationError`,
      );
    }
    // 深层元素形状：runtime page 非对象、check detail 非字符串、gap knownAxis 缺失
    const deepCases = [
      ['runtime', { ...runtimeFixture, pages: [null] }],
      ['checkReport', { models: [{ file: 'x', checks: [{ id: 'S', status: 'PASS', detail: null }] }] }],
      ['gapRegistry', { gaps: [{ id: 'g', dimension: 'd', ormBacklinks: [] }] }],
    ];
    for (const [name, artifact] of deepCases) {
      const file = writeJson(dir, `deep-${name}.json`, artifact);
      await assert.rejects(loadArtifacts({ [name]: file }), CorrelationError);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('loadArtifacts：非法 JSON 与不存在路径 → CorrelationError', async () => {
  const dir = mkdtempSync(path.join(tmpdir(), 'correlation-bad-'));
  try {
    const badJson = path.join(dir, 'bad.json');
    writeFileSync(badJson, '{ not json');
    await assert.rejects(
      loadArtifacts({ model: badJson }),
      (error) => error instanceof CorrelationError && /^model: JSON 非法 /.test(error.message),
    );
    await assert.rejects(
      loadArtifacts({ model: path.join(dir, 'does-not-exist.json') }),
      (error) => error instanceof CorrelationError && /^model: 不可读 /.test(error.message),
    );
    await assert.rejects(loadArtifacts({ mystery: badJson }), /未知输入/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

// ---------------- 4. join-skipped ----------------

test('correlate({})：六条 join-skipped，state absent / value null / 固定 reason，排序稳定', () => {
  const facts = correlate({});
  assert.equal(facts.length, JOINT_IDS.length);
  assert.deepEqual(
    facts.map((fact) => fact.subject),
    [...JOINT_IDS].sort(compareUtf8),
    '按 subject 排序，而不是按登记顺序',
  );
  for (const fact of facts) {
    assert.equal(fact.kind, 'join-skipped');
    assert.equal(fact.state, 'absent');
    assert.equal(fact.value, null);
    assert.equal(fact.reason, 'input-not-provided');
    assert.equal(fact.provenance, `correlation-facts:${fact.subject}`);
    assert.deepEqual(fact.derivedFrom, []);
  }
  assertSorted(facts);
  assert.deepEqual(correlate({}).map((fact) => fact.id), facts.map((fact) => fact.id));
});

// ---------------- 5. factsReport ----------------

test('factsReport：用 buildKnowledgeReport 派生合法 v1 报告', () => {
  const facts = correlate({});
  const report = factsReport(facts);
  assert.equal(report.domain, 'correlation-facts');
  assert.deepEqual(report.checks, []);
  assert.deepEqual(report.signals, []);
  assert.deepEqual(report.judgments, []);
  assert.equal(report.summary.facts, facts.length);
  assert.equal(report.summary.checks.applicable, 0);
  assert.doesNotThrow(() => validateKnowledgeReport(report));
  assert.throws(() => factsReport('nope'), CorrelationError);
});

// ---------------- 6. runtime-model / runtime-orm ----------------

test('runtime-model：匹配 / 未匹配 / moduleMismatch 只量已匹配页 / unmapped 组', () => {
  const facts = factsOfJoin('runtime-model');
  const summary = factOfKind(facts, 'runtime-model-summary');
  assert.equal(summary.subject, 'runtime');
  assert.deepEqual(summary.value, {
    pages: 4, withEntity: 3, matchedModel: 2, unmatchedModel: 1, moduleMismatch: 1,
  });
  assert.equal(summary.provenance, 'correlation-facts:runtime-model');
  assert.deepEqual(summary.derivedFrom, ['artifact:model', 'artifact:runtime']);
  assert.equal(summary.state, 'present');

  // 未匹配 entity：Ghost（1 页）；它的 entityModule 与 model 无关，不得计入 moduleMismatch。
  const unmatched = facts.filter((fact) => fact.kind === 'runtime-entity-unmatched');
  assert.deepEqual(unmatched.map((fact) => fact.subject), ['app.unknown.dao.entity.Ghost']);
  assert.deepEqual(unmatched[0].value, { pages: 1 });

  const groups = facts.filter((fact) => fact.kind === 'runtime-unmapped-group');
  assert.deepEqual(groups.map((fact) => [fact.subject, fact.value]).sort(), [
    ['UnmappedGroupA', { pages: 2 }],
    ['UnmappedGroupB', { pages: 1 }],
  ]);

  // 确实消费 model：删掉一个实体的模块登记 → matched 降 1、unmatched 升 1。
  const modelWithout = {
    ...modelFixture,
    entityToModule: { ...modelFixture.entityToModule },
  };
  delete modelWithout.entityToModule['app.demo.dao.entity.DemoOrder'];
  const changed = factOfKind(
    factsOfJoin('runtime-model', { ...fullArtifacts, model: modelWithout }),
    'runtime-model-summary',
  );
  // DemoUser 页仍匹配（模块仍不一致），只有 DemoOrder 页转为未匹配。
  assert.deepEqual(changed.value, {
    pages: 4, withEntity: 3, matchedModel: 1, unmatchedModel: 2, moduleMismatch: 1,
  });
});

test('runtime-orm：ORM 表覆盖、匹配/未匹配、既有 summary 透传，确实消费 orm', () => {
  const facts = factsOfJoin('runtime-orm');
  const summary = factOfKind(facts, 'runtime-orm-summary');
  assert.deepEqual(summary.value, {
    pages: 4,
    withOrmTable: 2,
    matchedOrm: 2,
    unmatchedOrm: 1,
    reportedMappedPages: 2,
    reportedUnmappedPages: 1,
  });
  assert.deepEqual(summary.derivedFrom, ['artifact:orm', 'artifact:runtime']);
  const unmatched = factOfKind(facts, 'runtime-entity-unmatched-orm');
  assert.equal(unmatched.subject, 'app.unknown.dao.entity.Ghost');
  assert.deepEqual(unmatched.value, { pages: 1 });

  const ormWithout = {
    ...ormFixture,
    entityToModule: { ...ormFixture.entityToModule },
  };
  delete ormWithout.entityToModule['app.demo.dao.entity.DemoOrder'];
  const changed = factOfKind(
    factsOfJoin('runtime-orm', { ...fullArtifacts, orm: ormWithout }),
    'runtime-orm-summary',
  );
  assert.equal(changed.value.matchedOrm, 1);
  assert.equal(changed.value.unmatchedOrm, 2);
});

// ---------------- 7. unprovable-impact ----------------

test('unprovable-impact：reason 聚合多 model 去重、example 首个、空 detail 不补造', () => {
  const facts = factsOfJoin('unprovable-impact');
  const byReason = facts.filter((fact) => fact.kind === 'unprovable-impact');
  const noTransitions = byReason.find((fact) => fact.subject === 'no-transitions');
  assert.deepEqual(noTransitions.value, { models: 2, checks: 3, example: 'm/a.fsm.xml' });
  const domainTooLarge = byReason.find((fact) => fact.subject === 'domain-too-large');
  assert.deepEqual(domainTooLarge.value, { models: 1, checks: 1, example: 'm/b.fsm.xml' });

  const unrecorded = factOfKind(facts, 'unprovable-reason-unrecorded');
  assert.equal(unrecorded.subject, 'check-report');
  assert.deepEqual(unrecorded.value, { checks: 2, models: 2 });

  const count = factOfKind(facts, 'unprovable-reason-count');
  assert.deepEqual(count.value, { reasons: 2, unrecordedChecks: 2, modelsBlocked: 3 });
  for (const fact of facts) {
    assert.deepEqual(fact.derivedFrom, ['artifact:checkReport']);
  }
});

// ---------------- 8. field-surface ----------------

test('field-surface：meta∪view、歧义/零匹配显式、缺失列与 summary 可重算', () => {
  const facts = factsOfJoin('field-surface');
  const byEntity = new Map(
    facts.filter((fact) => fact.kind === 'field-surface').map((fact) => [fact.subject, fact.value]),
  );
  assert.deepEqual(byEntity.get('app.demo.dao.entity.DemoOrder'), {
    displayed: ['orderNo'], withOrmColumn: ['orderNo'], missingOrmColumn: [],
  });
  assert.deepEqual(byEntity.get('app.demo.dao.entity.DemoLine'), {
    displayed: ['lineNo'], withOrmColumn: ['lineNo'], missingOrmColumn: [],
  });
  assert.deepEqual(byEntity.get('app.demo.dao.entity.DemoUser'), {
    displayed: ['userName'], withOrmColumn: ['userName'], missingOrmColumn: [],
  });
  // meta 的 FQ 不在 entityToModule 也照样是展示实体；缺 ORM 列显式登记。
  assert.deepEqual(byEntity.get('app.ghost.dao.entity.Ghost'), {
    displayed: ['ghostOnly'], withOrmColumn: [], missingOrmColumn: ['ghostOnly'],
  });

  const ambiguity = facts.filter((fact) => fact.kind === 'field-surface-ambiguity');
  assert.equal(ambiguity.length, 1);
  assert.equal(ambiguity[0].subject, 'field:userName');
  assert.deepEqual(ambiguity[0].value, {
    simpleName: 'DemoUser',
    candidates: ['app.demo.dao.entity.DemoUser', 'app.legacy.dao.entity.DemoUser'],
  });
  const unresolved = facts.filter((fact) => fact.kind === 'field-surface-unresolved');
  assert.equal(unresolved.length, 1);
  assert.equal(unresolved[0].subject, 'field:mystery');
  assert.deepEqual(unresolved[0].value, { simpleName: 'NoSuchEntity' });

  assert.deepEqual(factOfKind(facts, 'field-surface-summary').value, {
    entities: 4,
    entitiesWithMissing: 1,
    missingTotal: 1,
    ambiguousNames: 1,
    unresolvedNames: 1,
  });
  // 集合差可重算：每个实体 missing = displayed − withOrmColumn。
  for (const value of byEntity.values()) {
    assert.deepEqual(
      value.missingOrmColumn,
      value.displayed.filter((field) => !value.withOrmColumn.includes(field)),
    );
  }
});

// ---------------- 9. gap-backlinks ----------------

test('gap-backlinks：出现数 vs distinct、entity 对解析、dict 命中、status 缺省 open', () => {
  const facts = factsOfJoin('gap-backlinks');
  const one = facts.find((fact) => fact.subject === 'GAP-one');
  assert.deepEqual(one.value, {
    dimension: 'business-axis',
    knownAxis: true,
    status: 'resolved',
    backlinks: 6,
    entities: 1,
    fields: 2,
    ormResolved: 1,
    ormMissing: 1,
    dictBacklinks: 2,
    dictResolved: 1,
    dictMissing: 1,
  });
  const two = facts.find((fact) => fact.subject === 'GAP-two');
  assert.deepEqual(two.value, {
    dimension: 'tenant-audit',
    knownAxis: false,
    status: 'open',
    backlinks: 0,
    entities: 0,
    fields: 0,
    ormResolved: 0,
    ormMissing: 0,
    dictBacklinks: 0,
    dictResolved: 0,
    dictMissing: 0,
  });
  // 对计数不变量：带 entity 的 distinct 对 = resolved + missing。
  assert.equal(one.value.ormResolved + one.value.ormMissing, 2);
});

// ---------------- 10. annotations-corpus ----------------

test('annotations-corpus：空语料 → absent 数据；非空 → 按 kind 计数', () => {
  const empty = factsOfJoin('annotations-corpus');
  assert.equal(empty.length, 1);
  assert.equal(empty[0].kind, 'annotations-corpus');
  assert.equal(empty[0].subject, 'annotations');
  assert.equal(empty[0].value, null);
  assert.equal(empty[0].state, 'absent');
  assert.equal(empty[0].reason, 'empty-records');
  assert.deepEqual(empty[0].derivedFrom, ['artifact:annotations']);

  const rich = factsOfJoin('annotations-corpus', { annotations: annotationsRichFixture });
  assert.equal(rich.length, 1);
  assert.equal(rich[0].state, 'present');
  assert.equal(rich[0].reason, undefined);
  assert.deepEqual(rich[0].value, {
    records: 4,
    kinds: { decision: 1, note: 2, unknown: 1 },
  });
});

// ---------------- 11. 子集与确定性 ----------------

test('任意子集：未提供输入的 join 全部 join-skipped，已跑的 join 不受影响', () => {
  const facts = correlate({ checkReport: checkReportFixture });
  const skipped = facts.filter((fact) => fact.kind === 'join-skipped');
  assert.deepEqual(
    skipped.map((fact) => fact.subject).sort(compareUtf8),
    JOINT_IDS.filter((id) => id !== 'unprovable-impact').sort(compareUtf8),
  );
  assert.equal(facts.filter((fact) => fact.kind === 'unprovable-impact').length, 2);
  // unprovable-impact 4 条（2 reason + unrecorded + count）+ 6 条 join-skipped
  assert.equal(facts.length, 4 + 6);

  // 只给 runtime+model：runtime-model 跑，runtime-orm 仍需 orm → skipped。
  const partial = correlate({ runtime: runtimeFixture, model: modelFixture });
  assert.equal(partial.filter((fact) => fact.provenance === 'correlation-facts:runtime-model').length, 4);
  assert.ok(partial.some((fact) => fact.kind === 'join-skipped' && fact.subject === 'runtime-orm'));
});

test('确定性：同 fixture 两次调用同 id、同顺序、同字节；id 唯一', () => {
  const first = correlate(fullArtifacts);
  const second = correlate(fullArtifacts);
  assert.deepEqual(first.map((fact) => fact.id), second.map((fact) => fact.id));
  assert.equal(JSON.stringify(first), JSON.stringify(second));
  assert.equal(new Set(first.map((fact) => fact.id)).size, first.length);
  assertSorted(first);
  assert.equal(first.filter((fact) => fact.kind === 'join-skipped').length, 0, '全量输入不跳过任何 join');
  assert.equal(first.length, 21);
  assert.doesNotThrow(() => validateKnowledgeReport(factsReport(first)));
  assert.deepEqual(JOINS.map((join) => join.id), [...JOINT_IDS]);
});

test('module-coupling：entityModules 区分 strict 与 ambiguous 边', () => {
  const orm = {
    entityToModule: { 'x.A': 'm1', 'x.B': 'm2', 'x.C': 'm1' },
    entityModules: { 'x.A': ['m1'], 'x.B': ['m2', 'm3'], 'x.C': ['m1'] },
    relations: [
      { from: 'x.A', to: 'x.C', kind: 'to-one', fk: true },
      { from: 'x.A', to: 'x.B', kind: 'to-one', fk: true },
    ],
  };
  const summary = correlate({ orm }).find((fact) => fact.kind === 'module-coupling-summary');
  assert.ok(summary, 'module-coupling 应产出 summary fact');
  assert.equal(summary.value.edges, 2);
  assert.equal(summary.value.strict, 1);
  assert.equal(summary.value.ambiguous, 1, '多模块端点的边计入 ambiguous');
  assert.equal(summary.value.strictCrossModule, 0, 'strict 边两端同模块');
  assert.equal(summary.value.multiModuleEntities, 1);
  assert.equal(summary.value.ownershipSource, 'entityModules');
});

// ---------------- 12. 防御：join 异常包装 ----------------

test('correlate：join 内漏网 TypeError 被包装为 CorrelationError（带 join id）', () => {
  assert.throws(
    () => correlate({
      runtime: { pages: [null], model: { unmappedGroups: {} } },
      model: modelFixture,
    }),
    (error) => error instanceof CorrelationError && /^runtime-model: /.test(error.message),
  );
  assert.throws(() => correlate({ mystery: {} }), /未知输入/);
  assert.throws(() => correlate(null), CorrelationError);
});
