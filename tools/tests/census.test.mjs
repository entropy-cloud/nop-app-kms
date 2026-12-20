#!/usr/bin/env node
// census.test.mjs — nop-census-v1 封闭键/扫描器/CLI 单测（node --test）。
//
// 覆盖（WI6 计划 Phase 1 Proof）：
//   1. 封闭键校验：未知顶层键 / 未知 artifact 键 / dualCount 恒等式 / hypothesis 封闭键越界拒绝
//   2. 扫描器 fixture 树：base + _delta、排除路径（target/_dump/_tmp）、kind 分类、dualCount
//   3. delta 枚举：_delta 含 .fsm.xml → deltaLayers=['base','_delta']；无 _delta → ['base'] + H3 verified
//   4. CLI 退出码三态：空语料 exit 1、参数错误 exit 2、正常 exit 0
//   5. 业务面常量登记（BUSINESS_CENSUS provenance 指向 entropy 日志）
//
// 用法: node --test tools/tests/census.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, mkdirSync, writeFileSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  SCHEMA, KINDS, validateCensus, buildCensus, scanRepo, enumerateDelta,
  walkFiles, buildHypotheses, BUSINESS_CENSUS, totalCount,
} from '../fsm-lib/census.mjs';

const REPO = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..', '..');
const CLI = path.join(REPO, 'tools', 'census.mjs');

let fixtureSeq = 0;
function makeFixture(files) {
  const root = mkdtempSync(path.join(tmpdir(), `census-fixture-${++fixtureSeq}-`));
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(root, rel);
    mkdirSync(path.dirname(abs), { recursive: true });
    writeFileSync(abs, content ?? '');
  }
  return root;
}

// 最小混合 fixture：base 4 kind + _delta 1 fsm + 排除路径各 1
const FIXTURE_FILES = {
  'state-machines/sal.fsm.xml': '<state-machine/>',
  'io/task-a.task.xml': '<task/>',
  'wf/main.xwf': '<workflow/>',
  'biz/ErpDemo.xbiz': '<xbiz/>',
  '_delta/nop-demo/x.fsm.xml': '<state-machine/>', // delta 枚举面
  'target/gen/skip.fsm.xml': '',                    // 无条件排除
  '_dump/old/skip.task.xml': '',                    // 无条件排除（计入 withExclusions）
  '_tmp/scratch/skip.xbiz': '',                     // 无条件排除
};

test('walkFiles: 排除 target/_dump/_tmp 任意层级', () => {
  const root = makeFixture(FIXTURE_FILES);
  try {
    const files = walkFiles(root);
    assert.deepEqual(files.sort(), [
      '_delta/nop-demo/x.fsm.xml', 'biz/ErpDemo.xbiz', 'io/task-a.task.xml',
      'state-machines/sal.fsm.xml', 'wf/main.xwf',
    ]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('scanRepo: kind 分类、count 与 dualCount（_dump 仅计入宽口径）', () => {
  const root = makeFixture(FIXTURE_FILES);
  try {
    const { artifacts } = scanRepo(root, 'nop-app-erp');
    const byKind = Object.fromEntries(artifacts.map((a) => [a.kind, a]));
    assert.equal(byKind['state-machine'].count, 1);
    assert.equal(byKind['state-machine'].dualCount.withExclusions, 1); // _dump 无 fsm 副本
    assert.equal(byKind.task.dualCount.withoutExclusions, 1);
    assert.equal(byKind.task.dualCount.withExclusions, 2);            // _dump/old/skip.task.xml
    assert.equal(byKind.wf.count, 1);
    assert.equal(byKind.xbiz.count, 1);
    assert.equal(byKind['state-machine'].deltaLayers.length, 2);      // _delta 有 fsm → ['base','_delta']
    for (const a of artifacts) {
      assert.ok(a.dualCount.withExclusions >= a.dualCount.withoutExclusions);
      assert.ok(a.provenance.includes('自写递归'));
    }
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('enumerateDelta: _delta .fsm.xml 计数；非 _delta 不计', () => {
  const root = makeFixture(FIXTURE_FILES);
  try {
    const d = enumerateDelta(root);
    assert.equal(d.count, 1);
    assert.deepEqual(d.layers, [{ layer: '_delta', count: 1 }]);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildCensus: 无 _delta → deltaLayers=[base] 且 H3 verified:true；notes 含形态偏差', () => {
  const base = {
    'state-machines/a.fsm.xml': '', 'b.fsm.xml': '',
    'x/c.task.xml': '', 'y/w.xwf': '', 'z/B.xbiz': '',
  };
  const root = makeFixture(base);
  try {
    const census = buildCensus({ erpDir: root, entropyDir: root, generatedAt: '2026-12-20T00:00:00Z' });
    assert.equal(validateCensus(census), census);
    for (const a of census.artifacts) assert.deepEqual(a.deltaLayers, ['base']);
    const h3 = census.hypotheses.find((h) => h.id === 'H3');
    assert.equal(h3.verified, true);
    assert.ok(h3.evidence.includes('0 个 .fsm.xml'));
    assert.equal(census.businessCensus.source.includes('ai-dev/logs/2026-12-20.md'), true);
    assert.equal(census.businessCensus.axisCount, 150);
    assert.equal(census.businessCensus.beanCount, 105);
    assert.deepEqual(census.businessCensus.axisDistribution, { docStatus: 101, approveStatus: 48, posted: 47 });
    // _tmp 试点 artifact（repo=_tmp）恒登记（fixture 无 _tmp → count 0）
    assert.ok(census.artifacts.some((a) => a.repo === '_tmp' && a.kind === 'state-machine'));
    assert.equal(census.hypotheses.find((h) => h.id === 'H6').verified, false);
    assert.equal(census.hypotheses.length, 7);
  } finally { rmSync(root, { recursive: true, force: true }); }
});

test('buildCensus: entropy _tmp 试点 .fsm.xml 独立登记 + 非 .fsm 后缀形态偏差入 notes', () => {
  const entropy = makeFixture({
    'nop-format/x/src/test/resources/test-server.fsm.xml': '',
    '_tmp/creditcard-statemachine/approval-axis.fsm.xml': '',
    '_tmp/creditcard-statemachine/creditcard-lifecycle.validated.fsm.xml': '',
    '_tmp/creditcard-statemachine/creditcard-lifecycle.xml': '', // 形态偏差
  });
  const erp = makeFixture({});
  try {
    const census = buildCensus({ erpDir: erp, entropyDir: entropy, generatedAt: 't' });
    const tmpArt = census.artifacts.find((a) => a.repo === '_tmp');
    assert.equal(tmpArt.count, 2);
    assert.deepEqual(tmpArt.dualCount, { withExclusions: 2, withoutExclusions: 2 });
    assert.ok(census.notes.some((n) => n.includes('非 .fsm 后缀') && n.includes('creditcard-lifecycle.xml')));
    const h5 = census.hypotheses.find((h) => h.id === 'H5');
    assert.equal(h5.verified, true);
    assert.ok(h5.evidence.includes('_tmp 试点 = 2'));
  } finally { rmSync(entropy, { recursive: true, force: true }); rmSync(erp, { recursive: true, force: true }); }
});

test('validateCensus: 封闭键越界拒绝（顶层键 / artifact 键 / dualCount 恒等式 / hypothesis 键）', () => {
  const good = buildCensus({
    erpDir: makeFixture({ 'a.fsm.xml': '' }),
    entropyDir: makeFixture({}),
    generatedAt: 't',
  });
  assert.throws(() => validateCensus({ ...good, unknownKey: 1 }), /未知顶层键/);
  assert.throws(() => validateCensus({ ...good, schema: 'other-v9' }), /schema.*越界/);
  assert.throws(() => validateCensus({ ...good, artifacts: [{ ...good.artifacts[0], extra: 1 }] }), /封闭键越界/);
  assert.throws(() => validateCensus({ ...good, artifacts: [{ ...good.artifacts[0], kind: 'bogus' }] }), /kind.*越界/);
  assert.throws(() => validateCensus({
    ...good,
    artifacts: [{ ...good.artifacts[0], dualCount: { withExclusions: 1, withoutExclusions: 2 } }],
  }), /withExclusions >= withoutExclusions/);
  assert.throws(() => validateCensus({ ...good, hypotheses: [{ ...good.hypotheses[0], verified: 'yes' }] }), /boolean/);
  assert.throws(() => validateCensus({ ...good, artifacts: [{ ...good.artifacts[0], deltaLayers: ['delta'] }] }), /deltaLayers\[0\]/);
});

test('buildHypotheses: delta 非空 → H3 verified:false（枚举背书机制可判假）', () => {
  const hs = buildHypotheses({ erpFsm: 107, entropyFsm: 2, tmpFsm: 2, task: 163, wf: 88, xbiz: 736, deltaCount: 3, scannedAt: 't' });
  assert.equal(hs.find((h) => h.id === 'H3').verified, false);
  assert.equal(hs.length, 7);
});

test('BUSINESS_CENSUS / KINDS: 常量登记面封闭', () => {
  assert.deepEqual(KINDS, ['state-machine', 'task', 'wf', 'xbiz', 'xmeta']);
  assert.deepEqual(BUSINESS_CENSUS.erp, { degenerateBean: 2, guardMethods: 370 });
  assert.equal(BUSINESS_CENSUS.domainCount, 18);
  assert.equal(BUSINESS_CENSUS.entityCount, 495);
});

// ---------------- CLI 退出码三态 ----------------

function runCli(args) {
  return spawnSync('node', [CLI, ...args], { encoding: 'utf8' });
}

test('CLI: 正常语料 exit 0 + 摘要行 + --out 落盘可回读', () => {
  const erp = makeFixture({ 'state-machines/a.fsm.xml': '', 'w.xwf': '', 'B.xbiz': '', 'c.task.xml': '' });
  const entropy = makeFixture({ 't/test-server.fsm.xml': '', '_tmp/pilot/approval-axis.fsm.xml': '' });
  const out = path.join(erp, 'out.json');
  try {
    const r = runCli(['--erp-dir', erp, '--entropy-dir', entropy, '--out', out]);
    assert.equal(r.status, 0, r.stderr + r.stdout);
    assert.ok(r.stdout.includes('schema=nop-census-v1'));
    assert.ok(r.stdout.includes('nop-app-erp\tstate-machine\tcount=1'));
    assert.ok(r.stdout.includes('nop-entropy\tstate-machine\tcount=1'));
    assert.ok(r.stdout.includes('_tmp\tstate-machine\tcount=1'));
    assert.ok(r.stdout.includes('hypotheses=7'));
    const reloaded = JSON.parse(readFileSync(out, 'utf8'));
    assert.equal(validateCensus(reloaded), reloaded);
    assert.equal(totalCount(reloaded) > 0, true);
  } finally { rmSync(erp, { recursive: true, force: true }); rmSync(entropy, { recursive: true, force: true }); }
});

test('CLI: 空语料 exit 1（零输出即失败）', () => {
  const erp = makeFixture({ 'readme.md': '' });
  const entropy = makeFixture({});
  try {
    const r = runCli(['--erp-dir', erp, '--entropy-dir', entropy]);
    assert.equal(r.status, 1);
    assert.ok(r.stderr.includes('语料为 0'));
  } finally { rmSync(erp, { recursive: true, force: true }); rmSync(entropy, { recursive: true, force: true }); }
});

test('CLI: 参数错误 exit 2（缺必填 / 未知参数 / 目录不存在）', () => {
  assert.equal(runCli([]).status, 2);
  assert.equal(runCli(['--erp-dir', tmpdir()]).status, 2);
  assert.equal(runCli(['--erp-dir', tmpdir(), '--entropy-dir', tmpdir(), '--bogus']).status, 2);
  assert.equal(runCli(['--erp-dir', '/nonexistent/xyz', '--entropy-dir', tmpdir()]).status, 2);
});
