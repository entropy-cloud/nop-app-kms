// tools/tests/feature-registry.test.mjs — M1-WI11 ingest-feature-registry 单元测试：
// 解析/计数、gap finding、recipe join（action → featId → TC 非零）、确定性输出（两次逐字节一致）、
// schema 违规 exit 1、--verify 校验面。夹具 = 内嵌迷你 erp 根（features.yaml / test-cases.yaml / xbiz）。
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync, spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { dump as yamlDump } from '../vendor/js-yaml.mjs';
import {
  ingestFeatureRegistry, buildIndexes, queryActionFeatures, renderPackage, verifyPackage, stableStringify,
} from '../ingest-feature-registry.mjs';

const TOOL_PATH = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', 'ingest-feature-registry.mjs');

async function makeFixtureRoot({ badSchema = false } = {}) {
  const root = await mkdtemp(path.join(tmpdir(), 'wi11-fixture-'));
  const schemaLine = badSchema ? 'schema: feature-registry/v0' : 'schema: feature-registry/v1';
  await mkdir(path.join(root, 'docs', 'requirements', 'features'), { recursive: true });
  await mkdir(path.join(root, 'docs', 'testing'), { recursive: true });
  await mkdir(path.join(root, 'module-m', 'erp-m-service', 'src', 'main', 'resources', '_vfs', 'erp', 'm', 'model', 'ErpMThing'), { recursive: true });
  await mkdir(path.join(root, 'module-m', 'erp-m-service', 'target', 'classes', '_vfs', 'erp', 'm', 'model', 'ErpMOther'), { recursive: true });
  await writeFile(path.join(root, 'docs', 'requirements', 'features', 'm.features.yaml'),
    [schemaLine, 'module: m', 'features:', '  - id: M-THING-001', '    title: 事物管理', '    status: accepted',
      '    owner-doc: docs/design/m/things.md', '    acceptance: a', '  - id: M-ORPHAN-002',
      '    title: 无用例特性', '    status: accepted', '    owner-doc: docs/design/m/o.md', '    acceptance: b'].join('\n'));
  await writeFile(path.join(root, 'docs', 'testing', 'test-cases.yaml'), yamlDump({
    schema: 'test-case-registry/v1',
    testCases: [
      { id: 'TC-M-0001', features: ['M-THING-001'], type: 'e2e', automation: 'automated', owner: 'm', issue: [], status: 'active' },
      { id: 'TC-M-0002', features: ['M-THING-001', 'M-DANGLING-009'], type: 'integration', automation: 'manual', owner: 'm', issue: [], status: 'active' },
      { id: 'TC-M-0003', features: [], type: 'unit', automation: 'automated', owner: 'm', issue: [], status: 'active' },
    ],
  }));
  // 源树 xbiz：根级绑定 + 两个 mutation 绑定（其一含悬空 featId）
  await writeFile(path.join(root, 'module-m', 'erp-m-service', 'src', 'main', 'resources', '_vfs', 'erp', 'm', 'model', 'ErpMThing', 'ErpMThing.xbiz'),
    ['<biz x:schema="/nop/schema/biz/xbiz.xdef" xmlns:feat="feat" feat:featId="M-THING-001">',
     '  <mutations>',
     '    <mutation name="approve" feat:featId="M-THING-001,M-STATE-003"/>',
     '    <mutation name="reject" feat:featId="M-THING-001"/>',
     '  </mutations>',
     '</biz>'].join('\n'));
  // 派生树（target/）同名文件带额外绑定：源树口径必须不扫到它
  await writeFile(path.join(root, 'module-m', 'erp-m-service', 'target', 'classes', '_vfs', 'erp', 'm', 'model', 'ErpMOther', 'ErpMOther.xbiz'),
    '<biz feat:featId="M-THING-001"/>');
  return root;
}

async function ingestFixture(opts) {
  const root = await makeFixtureRoot(opts);
  try {
    return { root, data: await ingestFeatureRegistry({ inputRoot: root }) };
  } finally {
    await rm(root, { recursive: true, force: true });
  }
}

void test('parse: counts, field preservation, derived-tree exclusion', async () => {
  const { data } = await ingestFixture({});
  assert.equal(data.violations.length, 0);
  assert.equal(data.features.length, 2);
  assert.equal(data.testCases.length, 3);
  assert.equal(data.bindings.length, 3); // 1 root + 2 mutations；target/ 树不计
  const b0 = data.bindings[0];
  assert.equal(b0.entity, 'ErpMThing');
  assert.equal(b0.action, null);
  assert.deepEqual(b0.featureIds, ['M-THING-001']);
  assert.ok(data.bindings.some((b) => b.action === 'approve' && b.featureIds.includes('M-STATE-003')));
  const feat = data.features.find((f) => f.id === 'M-THING-001');
  assert.equal(feat.ownerDoc, 'docs/design/m/things.md'); // erp 字段名 owner-doc 保真转 ownerDoc
  assert.equal(data.files.xbiz.length, 1);
});

void test('gaps: dangling featId, feature-without-testcase, tc-dangling-feature, testcase-without-feature', async () => {
  const { data } = await ingestFixture({});
  const kinds = Object.fromEntries(data.gaps.map((g) => [g.kind, g]));
  assert.equal(data.gaps.length, 4);
  assert.equal(kinds['dangling-featId'].id, 'M-STATE-003');
  assert.equal(kinds['feature-without-testcase'].id, 'M-ORPHAN-002');
  assert.equal(kinds['tc-dangling-feature'].id, 'TC-M-0002|M-DANGLING-009');
  assert.equal(kinds['testcase-without-feature'].id, 'TC-M-0003');
});

void test('recipe join: action-features maps action → featId → TC count (non-zero) and is reproducible', async () => {
  const { data } = await ingestFixture({});
  const indexes = buildIndexes(data);
  const r1 = queryActionFeatures(data, indexes, 'ErpMThing');
  const r2 = queryActionFeatures(data, buildIndexes({ ...data }), 'ErpMThing');
  assert.equal(stableStringify(r1), stableStringify(r2));
  const approve = r1.actions.find((a) => a.action === 'approve');
  assert.deepEqual(approve.featureIds, ['M-STATE-003', 'M-THING-001']);
  const thing = approve.features.find((f) => f.id === 'M-THING-001');
  assert.deepEqual(thing.testCases, ['TC-M-0001', 'TC-M-0002']);
  assert.equal(thing.testcaseCount, 2);
  // M-THING-001 同时挂在 action 上，实体级残差为空（root 绑定已并入 action 面如实呈现）
  assert.deepEqual(r1.entityLevelFeatureIds, []);
  assert.equal(queryActionFeatures(data, indexes, 'ErpNope'), null);
  assert.equal(indexes.featureIdToTestcaseCount['M-THING-001'], 2);
});

void test('determinism: renderPackage twice is byte-identical (no clock stamps)', async () => {
  const { data } = await ingestFixture({});
  const a = renderPackage({ ...data, inputRoot: '/x' });
  const b = renderPackage({ ...data, inputRoot: '/x' });
  for (const k of Object.keys(a)) assert.equal(stableStringify(a[k]), stableStringify(b[k]), k);
  // 键排序：manifest 以 counts 开头（tool 的 t 排在后），无任何时间戳字段
  const keys = JSON.stringify(Object.keys(JSON.parse(stableStringify(a['manifest.json']))));
  assert.ok(keys.includes('counts'));
  assert.ok(!stableStringify(a).includes('generatedAt') && !stableStringify(a).includes('ingestedAt'));
});

void test('write + verify: manifest hashes validate; tampering detected', async () => {
  const root = await makeFixtureRoot({});
  const out = path.join(root, 'pkg');
  try {
    const run = (args) => execFileSync(process.execPath, [TOOL_PATH, ...args], { encoding: 'utf8' });
    run(['--input', root, '--output', out]);
    assert.equal(JSON.parse(run(['--verify', '--output', out])).verify, 'ok');
    await writeFile(path.join(out, 'bindings.json'),
      (await readFile(path.join(out, 'bindings.json'), 'utf8')).replace('"bindings": 3', '"bindings": 4'));
    const r = await verifyPackage(out);
    assert.ok(r.violations.some((v) => v.includes('bindings.json')));
  } finally {
    await rm(root, { recursive: true, force: true });
  }
});

void test('cli: schema violation exits 1 with package still written; clean fixture exits 0', async () => {
  const badRoot = await makeFixtureRoot({ badSchema: true });
  const goodRoot = await makeFixtureRoot({});
  try {
    const outBad = path.join(badRoot, 'pkg');
    const codeBad = await new Promise((resolve) => {
      const p = spawn(process.execPath, [TOOL_PATH, '--input', badRoot, '--output', outBad]);
      p.on('exit', resolve);
    });
    assert.equal(codeBad, 1);
    const manifest = JSON.parse(await readFile(path.join(outBad, 'manifest.json'), 'utf8'));
    assert.equal(manifest.status, 'violations');
    assert.ok(manifest.violations.join('\n').includes('schema must be feature-registry/v1'));

    const codeGood = await new Promise((resolve) => {
      const p = spawn(process.execPath, [TOOL_PATH, '--input', goodRoot, '--output', path.join(goodRoot, 'pkg2')]);
      p.on('exit', resolve);
    });
    assert.equal(codeGood, 0);
  } finally {
    await rm(badRoot, { recursive: true, force: true });
    await rm(goodRoot, { recursive: true, force: true });
  }
});

void test('cli: recipe exit codes — hit 0, unknown entity 2', () => {
  // 真实 erp checkout（只读）：验收配方 ErpSalOrder
  const recipe = execFileSync(process.execPath, [TOOL_PATH, '--recipe', 'action-features', '--id', 'ErpSalOrder'], { encoding: 'utf8' });
  const r = JSON.parse(recipe);
  const approve = r.actions.find((a) => a.action === 'approve');
  assert.ok(approve, 'approve action present');
  const ids = approve.features.map((f) => f.id);
  assert.ok(ids.includes('SAL-ORDER-002'), 'SAL-ORDER-002 reachable');
  assert.ok(ids.includes('SAL-STATE-006'), 'SAL-STATE-006 reachable');
  assert.ok(approve.features.every((f) => f.testcaseCount > 0), 'TC counts non-zero');
  assert.throws(() => execFileSync(process.execPath, [TOOL_PATH, '--recipe', 'action-features', '--id', 'ErpNope'], { encoding: 'utf8' }), /entity has no feat bindings/);
});
