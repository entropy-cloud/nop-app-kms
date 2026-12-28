/**
 * fsm-runtime-real-truth.test.mjs — M7-WI23 真实真值通道真值测试。
 *
 * 覆盖（plan Goals 4 / Phase 4）：
 *   1. 守卫表转换正例（封闭键 + validateGuardTable + runId 确定性）；
 *   2. 分段 sha256 篡改反例 → exit 2；
 *   3. 执行中源字节变化 → exit 2；
 *   4. 真实派生确定性（双跑逐字节一致）与 observed-HEAD pin 不一致 fail-loud（E_HEAD_PIN）；
 *   5. 真实输入/守卫表封闭键校验 + B2 边界（④⑨ harness-pending、declarationFaceOnly、approx over 项）；
 *   6. 跨仓未批准 → 诚实 skipped(non-projectable)；marker 畸形 → fail-loud exit 2；
 *   7. 拒写 analyzed/ → exit 2；真实 diff 诚实 skip 断言（无 proved 冒充）。
 *
 * 真实语料证据文件（tools/data/fsm-runtime/*）须先由 verify 键 bean-guard-real / wftask-real-corpus 产出；
 * 缺失即红（不静默跳过）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, writeFile, mkdir, rm, mkdtemp, cp } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { canonicalJson, sha256 } from '../semantic-core/lexer.mjs';
import { convertGuardTable } from '../fsm-lib/bean-guard-adapter.mjs';
import {
  validateInput, validateGuardTable,
} from '../fsm-lib/wf-task-differential.mjs';

const execFileP = promisify(execFile);

const ERP = '/Volumes/data2/app/nop-app-erp';
const ENTROPY = '/Users/abc/app/nop-entropy-wt/nop-entropy-master';
const DATA_DIR = 'tools/data/fsm-runtime';
const WI23_TRACES = '_tmp/wi23/traces';
const WI23_MARKER = '_tmp/wi23/approval.marker';
const TRACE_REQUIRED = process.env.WI23_TRACE_REQUIRED === '1';

async function runCli(cmd, args, opts = {}) {
  try {
    const r = await execFileP('node', [cmd, ...args], { cwd: process.cwd(), ...opts });
    return { code: r.status ?? 0, stdout: r.stdout, stderr: r.stderr };
  } catch (e) {
    return { code: e.status ?? (typeof e.code === 'number' ? e.code : 1), stdout: e.stdout ?? '', stderr: e.stderr ?? String(e.message) };
  }
}

/** 合成最小 erp 守卫表源（D.json + 分段文件），sha 一致。 */
async function writeSyntheticSource(dir) {
  const segPath = path.join(dir, 'module-t/erp-t-service/target/guard-table/d-t.json');
  await mkdir(path.dirname(segPath), { recursive: true });
  const segDoc = {
    module: 't',
    beans: [{
      bean: 'app.t.TStateMachine', axis: 'st', statusDomainSource: 'T', statusDomainPrefix: 'ST_',
      statusDomain: ['DRAFT', 'OK', null],
      records: [
        { status: 'DRAFT', action: 'submit', outcome: 'allowed' },
        { status: 'OK', action: 'submit', outcome: 'denied', errorCode: 'erp.err.t', errorCodeParams: { a: 1 } },
        { status: null, action: 'submit', outcome: 'denied', errorCode: 'erp.err.t' },
      ],
      targets: [{ action: 'submit', target: 'OK' }],
    }],
  };
  const segBytes = Buffer.from(JSON.stringify(segDoc, null, 1), 'utf8');
  await writeFile(segPath, segBytes);
  const doc = {
    schema: 'erp-state-machine-guard-table/1',
    generatedBy: 'synthetic-test',
    segments: [{ module: 't', file: path.relative(dir, segPath), beans: 1, methods: 1, records: 3, sha256: sha256(segBytes) }],
    beans: segDoc.beans,
  };
  const sourcePath = path.join(dir, '_tmp', 'guard-table', 'D.json');
  await mkdir(path.dirname(sourcePath), { recursive: true });
  await writeFile(sourcePath, JSON.stringify(doc, null, 2));
  return sourcePath;
}

const SYNTH_ERP_HEAD = '0000000000000000000000000000000000000000';

async function initGitRepo(root) {
  await mkdir(root, { recursive: true });
  const git = (...a) => execFileP('git', a, { cwd: root });
  await git('init', '-q', '.');
  await git('config', 'user.email', 'wi23@test');
  await git('config', 'user.name', 'wi23-test');
  return git;
}

async function writeSyntheticRepos(base) {
  const erp = path.join(base, 'erp');
  const entropy = path.join(base, 'entropy');
  const erpGit = await initGitRepo(erp);
  const xwf = `<?xml version="1.0" ?>
<workflow x:schema="/nop/schema/wf/wf.xdef" xmlns:x="/nop/schema/xdsl.xdef">
  <start startStepName="a"/>
  <end/>
  <steps>
    <step name="a">
      <assignment><actors><actor actorModelId="u1" actorType="user"/></actors></assignment>
      <transition><to-step stepName="j"/></transition>
    </step>
    <join name="j" waitStepNames="a">
      <transition><to-end/></transition>
    </join>
  </steps>
</workflow>
`;
  const erpModel = path.join(erp, 'src/main/resources/_vfs/nop/wf/one/v1.xwf');
  await mkdir(path.dirname(erpModel), { recursive: true });
  await writeFile(erpModel, xwf);
  await erpGit('add', '.');
  await erpGit('commit', '-q', '-m', 'erp fixture');

  const entGit = await initGitRepo(entropy);
  const task = `<?xml version="1.0" ?>
<task x:schema="/nop/schema/task/task.xdef" xmlns:x="/nop/schema/xdsl.xdef">
  <input name="x"/>
  <steps>
    <xpl name="s">
      <choose name="c"><case match="1"/></choose>
      <if name="i"><else/></if>
    </xpl>
  </steps>
</task>
`;
  const entTask = path.join(entropy, 'src/test/resources/_vfs/nop/task/t/v1.task.xml');
  await mkdir(path.dirname(entTask), { recursive: true });
  await writeFile(entTask, task);
  // 同身份重复（main 资源），应被去重。
  const dupDir = path.join(entropy, 'src/main/resources/_vfs/nop/task/t');
  await mkdir(dupDir, { recursive: true });
  await writeFile(path.join(dupDir, 'v1.task.xml'), task);
  // 排除口径文件（target/），不应进入语料。
  const excl = path.join(entropy, 'nop-x/src/target/resources/_vfs/nop/task/t/x.task.xml');
  await mkdir(path.dirname(excl), { recursive: true });
  await writeFile(excl, task);
  await entGit('add', '.');
  await entGit('commit', '-q', '-m', 'entropy fixture');

  const erpHead = (await erpGit('rev-parse', 'HEAD')).stdout.trim();
  const entHead = (await entGit('rev-parse', 'HEAD')).stdout.trim();
  return { erp, entropy, erpHead, entHead };
}

async function writeSyntheticGuardTable(file) {
  const gt = { schema: 'bean-guard-table-v1', beans: ['B'], records: [] };
  await mkdir(path.dirname(file), { recursive: true });
  await writeFile(file, JSON.stringify(gt, null, 2));
  return gt;
}

test('守卫表转换正例：封闭键、机械转换规则与 runId 确定性', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wi23-conv-'));
  try {
    const source = await writeSyntheticSource(dir);
    const table = convertGuardTable(JSON.parse(await readFile(source, 'utf8')));
    validateGuardTable(table);
    assert.equal(table.schema, 'bean-guard-table-v1');
    assert.deepEqual(table.beans, ['app.t.TStateMachine']);
    assert.deepEqual(table.records, [
      { bean: 'app.t.TStateMachine', method: 'submit', state: null, outcome: 'denied', errorCode: 'erp.err.t' },
      { bean: 'app.t.TStateMachine', method: 'submit', state: 'DRAFT', outcome: 'allowed' },
      { bean: 'app.t.TStateMachine', method: 'submit', state: 'OK', outcome: 'denied', errorCode: 'erp.err.t' },
    ]);
    const runId = `bg-${sha256(canonicalJson(table)).slice(0, 16)}`;
    assert.ok(/^bg-[0-9a-f]{16}$/.test(runId));
    // errorCodeParams 不入封闭键；allowed 不得带 errorCode。
    assert.ok(!JSON.stringify(table).includes('errorCodeParams'));
    assert.equal(table.records[1].errorCode, undefined);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('分段 sha256 篡改 → exit 2', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wi23-tamper-'));
  try {
    const source = await writeSyntheticSource(dir);
    const doc = JSON.parse(await readFile(source, 'utf8'));
    doc.segments[0].sha256 = '0'.repeat(64);
    await writeFile(source, JSON.stringify(doc, null, 2));
    const out = path.join(dir, 'out', 'bean-guard-table-v1.json');
    const r = await runCli('tools/fsm-lib/bean-guard-adapter.mjs', ['--source', source, '--out', out, '--erp-root', dir]);
    assert.equal(r.code, 2, `expected exit 2, got ${r.code}: ${r.stderr}`);
    assert.match(r.stderr, /sha256 mismatch/);
    assert.equal(existsSync(out), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('执行中源字节变化 → exit 2（E_ADAPTER re-read fail-loud）', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wi23-race-'));
  try {
    // erpRoot 需为 git 仓（adapter 实测 sourceHead）。
    const git = (...a) => execFileP('git', a, { cwd: dir });
    await git('init', '-q', '.');
    await git('config', 'user.email', 'wi23@test');
    await git('config', 'user.name', 'wi23-test');
    await git('commit', '--allow-empty', '-q', '-m', 'root');
    const source = await writeSyntheticSource(dir);
    // 放大初始读与最终重读之间的工作窗口（多分段 sha256 校验），随后单次完整改写源。
    for (let i = 0; i < 60; i++) {
      const segPath = path.join(dir, `module-b${i}/erp-b-service/target/guard-table/d-b${i}.json`);
      await mkdir(path.dirname(segPath), { recursive: true });
      const big = Buffer.alloc(5 * 1024 * 1024, i);
      await writeFile(segPath, big);
      const doc = JSON.parse(await readFile(source, 'utf8'));
      doc.segments.push({ module: `b${i}`, file: path.relative(dir, segPath), beans: 0, methods: 0, records: 0, sha256: sha256(big) });
      await writeFile(source, JSON.stringify(doc, null, 2));
    }
    const out = path.join(dir, 'out', 'bean-guard-table-v1.json');
    const runP = runCli('tools/fsm-lib/bean-guard-adapter.mjs', ['--source', source, '--out', out, '--erp-root', dir]);
    await new Promise((res) => setTimeout(res, 150));
    const cur = JSON.parse(await readFile(source, 'utf8'));
    cur.generatedBy = 'mutated-once';
    await writeFile(source, JSON.stringify(cur, null, 2));
    const r = await runP;
    assert.equal(r.code, 2, `expected exit 2, got ${r.code}: ${r.stderr}`);
    assert.match(r.stderr, /changed during conversion/);
    assert.equal(existsSync(out), false);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('真实派生确定性：合成仓双跑逐字节一致 + 去重/排除口径', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'wi23-det-'));
  const outDir = path.join(base, 'out');
  try {
    const { erp, entropy, erpHead, entHead } = await writeSyntheticRepos(base);
    const gt = path.join(base, 'gt.json');
    await writeSyntheticGuardTable(gt);
    const args = ['--erp', erp, '--entropy', entropy, '--guard-table', gt,
      '--expect-erp-head', erpHead, '--expect-entropy-head', entHead];
    const outs = [1, 2].map((n) => path.join(outDir, String(n)));
    const hashes = [];
    for (const out of outs) {
      const evidence = out + '.evidence.json';
      const r = await runCli('tools/fsm-lib/wf-task-real-derive.mjs', ['--out', out, '--evidence-out', evidence, ...args]);
      assert.equal(r.code, 0, r.stderr);
      const inputText = await readFile(out, 'utf8');
      const evidenceText = await readFile(evidence, 'utf8');
      hashes.push(sha256(inputText) + ':' + sha256(evidenceText));
      const input = JSON.parse(inputText);
      validateInput(input);
      const evidenceJson = JSON.parse(evidenceText);
      // 去重口径：同身份 main/test 重复只计一次；target/ 不入语料。
      assert.equal(evidenceJson.counts.models, 2);
      const paths = evidenceJson.models.map((m) => m.path);
      assert.ok(paths.every((p) => p.includes('src/main/resources/') || p.includes('src/test/resources/')));
      assert.ok(paths.every((p) => !p.includes('target/')));
      const identities = evidenceJson.models.map((m) => m.identity);
      assert.equal(new Set(identities).size, identities.length);
    }
    assert.equal(hashes[0], hashes[1], 'double run must be byte-identical');
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('observed-HEAD pin 不一致 → exit 2（E_HEAD_PIN fail-loud）', async () => {
  const base = await mkdtemp(path.join(os.tmpdir(), 'wi23-pin-'));
  try {
    const { erp, entropy, entHead } = await writeSyntheticRepos(base);
    const gt = path.join(base, 'gt.json');
    await writeSyntheticGuardTable(gt);
    const r = await runCli('tools/fsm-lib/wf-task-real-derive.mjs', [
      '--erp', erp, '--entropy', entropy, '--guard-table', gt,
      '--expect-erp-head', 'deadbeefdeadbeefdeadbeefdeadbeefdeadbeef',
      '--expect-entropy-head', entHead,
      '--out', path.join(base, 'input.json'), '--evidence-out', path.join(base, 'evidence.json'),
    ]);
    assert.equal(r.code, 2, r.stderr);
    assert.match(r.stderr, /does not match pinned/);
  } finally {
    await rm(base, { recursive: true, force: true });
  }
});

test('真实输入封闭键校验与 B2 边界（④⑨ harness-pending、declarationFaceOnly、approx over）', async () => {
  assert.equal(existsSync(`${DATA_DIR}/wftask-real-input.json`), true, 'run verify key wftask-real-corpus first');
  const input = JSON.parse(await readFile(`${DATA_DIR}/wftask-real-input.json`, 'utf8'));
  validateInput(input);
  validateGuardTable(input.guardTable);
  assert.deepEqual(input.items.map((i) => i.id), ['WFD-04', 'WFD-05', 'WFD-06', 'WFD-07', 'TFD-08', 'TFD-09']);
  assert.equal(input.items.find((i) => i.id === 'WFD-04').approx, 'over');
  assert.equal(input.items.find((i) => i.id === 'TFD-09').approx, 'over');
  assert.equal(input.items.find((i) => i.id === 'WFD-07').approx, 'over');
  const evidence = JSON.parse(await readFile(`${DATA_DIR}/wftask-real-evidence.json`, 'utf8'));
  assert.equal(evidence.boundary.wfd04RuntimeClause, 'harness-pending');
  assert.equal(evidence.boundary.tfd09RuntimeClause, 'harness-pending');
  assert.equal(evidence.boundary.declarationFaceOnly, true);
  // 去重 scope：真实证据全量在 src 资源口径内，无 target/_dump。
  for (const m of evidence.models) {
    assert.match(m.path, /\/src\/(main|test)\/resources\//);
    assert.ok(!m.path.includes('/target/') && !m.path.includes('/_dump/'));
  }
  assert.equal(evidence.counts.erpXwf, 4);
  assert.equal(evidence.counts.entropyXwf, 84);
});

test('真实守卫表与转换溯源：整体 sha256 侧账与 erpHead 记录', async () => {
  assert.equal(existsSync(`${DATA_DIR}/bean-guard-table-v1.json`), true, 'run verify key bean-guard-real first');
  const table = validateGuardTable(JSON.parse(await readFile(`${DATA_DIR}/bean-guard-table-v1.json`, 'utf8')));
  assert.ok(table.beans.length >= 1 && table.records.length >= 1);
  const prov = JSON.parse(await readFile(`${DATA_DIR}/bean-guard-table-v1.provenance.json`, 'utf8'));
  assert.equal(prov.schema, 'bean-guard-provenance-v1');
  assert.equal(prov.records, table.records.length);
  assert.match(prov.erpHead, /^[0-9a-f]{40}$/);
  assert.match(prov.source.sha256, /^[0-9a-f]{64}$/);
  assert.equal(typeof prov.source.mtimeMs, 'number');
  // 侧账 sha256 与真实 D.json 当前字节一致（消费按原样、可复核）。
  const realBytes = await readFile(`${ERP}/_tmp/guard-table/D.json`);
  assert.equal(sha256(realBytes), prov.source.sha256, 'real D.json drifted since conversion; rerun bean-guard-real');
});

test('跨仓未批准 → 诚实 skipped(non-projectable)；marker 畸形 → fail-loud exit 2', async () => {
  const dir = await mkdtemp(path.join(os.tmpdir(), 'wi23-marker-'));
  try {
    // WI26 已批准并落 _tmp/wi23/approval.marker：本用例显式传临时不存在的 --marker，不再依赖默认 marker 缺席。
    const absentMarker = path.join(dir, 'no-such-approval.marker');
    const unapprovedOut = path.join(dir, 'gate-unapproved.json');
    const r = await runCli('tools/fsm-lib/runtime-real-gate.mjs', [
      '--proposal', '_tmp/wi23/entropy-harness-proposal/', '--out', unapprovedOut,
      '--marker', absentMarker,
    ]);
    assert.equal(r.code, 0, r.stderr);
    const report = JSON.parse(await readFile(unapprovedOut, 'utf8'));
    assert.equal(report.verdict, 'skipped');
    assert.equal(report.reason, 'non-projectable');
    assert.equal(report.boundary.load, 'harness-pending');
    assert.equal(report.boundary.step, 'harness-pending');
    assert.equal(report.marker, 'absent');

    const marker = path.join(dir, 'approval.marker');
    await writeFile(marker, '{not-json');
    const t = await runCli('tools/fsm-lib/runtime-real-gate.mjs', [
      '--proposal', '_tmp/wi23/entropy-harness-proposal/', '--out', path.join(dir, 'g.json'), '--marker', marker,
    ]);
    assert.equal(t.code, 2, t.stderr);
    assert.match(t.stderr, /malformed|closed-key/);
    // 封闭键超集同样 fail-loud（防篡改不可分叉）。
    await writeFile(marker, JSON.stringify({ schema: 'wi23-approval-marker-v1', approvedBy: 'x', approvedAt: 'x', plan: 'x', branch: 'x', worktree: 'x', extra: 1 }));
    const t2 = await runCli('tools/fsm-lib/runtime-real-gate.mjs', [
      '--proposal', '_tmp/wi23/entropy-harness-proposal/', '--out', path.join(dir, 'g2.json'), '--marker', marker,
    ]);
    assert.equal(t2.code, 2, t2.stderr);
    assert.match(t2.stderr, /closed-key violation/);
  } finally {
    await rm(dir, { recursive: true, force: true });
  }
});

test('拒写 analyzed/ → exit 2（adapter 与 diff CLI 同契约）', async () => {
  const r = await runCli('tools/fsm-lib/bean-guard-adapter.mjs', [
    '--source', `${ERP}/_tmp/guard-table/D.json`, '--out', 'analyzed/wi23-must-not-write.json',
  ]);
  assert.equal(r.code, 2, r.stderr);
  assert.match(r.stderr, /analyzed/);
  const r2 = await runCli('tools/fsm-lib/wf-task-differential-cli.mjs', [
    'diff', '--input', `${DATA_DIR}/wftask-real-input.json`, '--out', 'analyzed/wi23-must-not-write.json',
  ]);
  assert.equal(r2.code, 2, r2.stderr);
  assert.equal(existsSync('analyzed/wi23-must-not-write.json'), false);
});

test('真实 ④–⑨ diff 诚实 skip：无 proved 冒充、④⑨ 运行时子句未声称关闭', async () => {
  assert.equal(existsSync(`${DATA_DIR}/wftask-real-diff.json`), true, 'run verify key wftask-real-corpus first');
  const report = JSON.parse(await readFile(`${DATA_DIR}/wftask-real-diff.json`, 'utf8'));
  assert.equal(report.schema, 'wf-task-differential-v1');
  assert.ok(report.summary.skipped >= 1, 'real corpus must carry honest skipped rows');
  assert.ok(report.summary.proved >= 1, 'real guard reconciliation row expected proved');
  // skipped 存在时顶层 verdict 不得是 proved（不冒充全绿）。
  if (report.summary.skipped > 0) assert.notEqual(report.verdict, 'proved');
  // ④ 真实声明面发现（inclusive-branch 显式等待集 vs 图推导）如为 violated，witness 必须可定位到该 join。
  if (report.verdict === 'violated') {
    assert.ok(report.witness && report.witness.itemId, 'violated report must carry replayable witness');
  }
});

const WI23_TRUTH_AVAILABLE = existsSync(`${WI23_TRACES}/manifest.json`) && existsSync(WI23_MARKER);

if (!WI23_TRUTH_AVAILABLE) {
  if (TRACE_REQUIRED) {
    test('WI23 真实 truth/manifest 可用于 gate approved 通路（WI23_TRACE_REQUIRED=1）', () => {
      assert.fail(`missing ${WI23_TRACES}/manifest.json or ${WI23_MARKER}; rerun the WI26 entropy harness collection (mvn -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector)`);
    });
  } else {
    test('approved 真值通路（跳过：缺 WI26 真值/manifest）', { skip: 'missing _tmp/wi23/traces or approval.marker; rerun WI26 harness collection' }, () => {});
  }
} else {
  test('approved 真值通路（默认 marker+真值）：proved / differential-green / 107 全 proved', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'wi27-gate-approved-'));
    try {
      const out = path.join(dir, 'gate-approved.json');
      const r = await runCli('tools/fsm-lib/runtime-real-gate.mjs', [
        '--proposal', '_tmp/wi23/entropy-harness-proposal/', '--out', out,
      ]);
      assert.equal(r.code, 0, r.stderr);
      const report = JSON.parse(await readFile(out, 'utf8'));
      assert.equal(report.schema, 'runtime-real-gate-v1');
      assert.match(report.runId, /^rrg-[0-9a-f]{16}$/);
      assert.equal(report.gate, 'approved');
      assert.equal(report.marker, 'present');
      assert.equal(report.traces, 'present');
      assert.equal(report.verdict, 'proved');
      assert.equal(report.reason, null);
      assert.deepEqual(report.boundary, { load: 'differential-green', step: 'differential-green' });
      assert.equal(report.diffs.load.verdict, 'proved');
      assert.equal(report.diffs.load.denominator, 107);
      assert.equal(report.diffs.load.summary.proved, 107);
      assert.equal(report.diffs.step.length, 107);
      assert.equal(report.diffs.step.filter((row) => row.verdict === 'proved').length, 107);
      assert.equal(report.diffs.step.reduce((acc, row) => acc + row.summary.total, 0), 2364);
      assert.equal(JSON.stringify(report).includes('generatedAt'), false);
      assert.equal(JSON.stringify(report).includes('timestamp'), false);
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });

  test('manifest 反例（临时副本）：缺键/旧 5 键/类型/集合/排序/sha/inputs/loadFailures/pin/绝对路径 → invalid skipped，绝不 proved', async () => {
    const dir = await mkdtemp(path.join(os.tmpdir(), 'wi27-gate-manifest-'));
    try {
      const tracesDir = path.join(dir, 'traces');
      await cp(WI23_TRACES, tracesDir, { recursive: true });
      const manifestPath = path.join(tracesDir, 'manifest.json');
      const base = JSON.parse(await readFile(manifestPath, 'utf8'));
      const markerPath = path.join(dir, 'approval.marker');
      await writeFile(markerPath, JSON.stringify({
        schema: 'wi23-approval-marker-v1',
        approvedBy: 'user',
        approvedAt: '2026-12-28',
        plan: 'tools/tests/temp-fixture-only',
        branch: 'wi27-test',
        worktree: dir,
      }));
      const last = base.stepTraces[base.stepTraces.length - 1];
      const firstModel = Object.keys(base.inputs.models)[0];
      const mutations = [
        ['malformed JSON', null],
        ['closed-key extra field', (m) => { m.generatedAt = '2026-12-28'; return m; }],
        ['old 5-key manifest', (m) => ({
          schema: m.schema, xdef: m.xdef, corpusDir: m.corpusDir,
          loadSnapshot: m.loadSnapshot, stepTraces: m.stepTraces,
        })],
        ['missing closed key', (m) => { delete m.erpCommit; return m; }],
        ['stepTraces non-array', (m) => { m.stepTraces = 'not-an-array'; return m; }],
        ['non-string field', (m) => { m.mvnCommand = 123; return m; }],
        ['sha256 actual mismatch', (m) => { m.sha256[base.stepTraces[0]] = '0'.repeat(64); return m; }],
        ['inputs.xdefSha256 drift', (m) => { m.inputs.xdefSha256 = '0'.repeat(64); return m; }],
        ['inputs.models drift', (m) => { m.inputs.models[firstModel] = '0'.repeat(64); return m; }],
        ['loadFailures non-empty', (m) => { m.loadFailures = [{ model: 'x.fsm.xml', reason: 'synthetic' }]; return m; }],
        ['loadFailures wrong type', (m) => { m.loadFailures = 'none'; return m; }],
        ['entropyBase not pinned', (m) => { m.entropyBase = '0'.repeat(40); return m; }],
        ['xdef not absolute', (m) => { m.xdef = 'relative/state-machine.xdef'; return m; }],
        ['corpusDir not absolute', (m) => { m.corpusDir = 'relative/corpus'; return m; }],
        ['stepTraces extra ghost', (m) => { m.stepTraces.push('ghost.fsm.xml.trace.json'); m.stepTraces.sort(); return m; }],
        ['stepTraces missing last', (m) => { m.stepTraces.pop(); delete m.sha256[last]; return m; }],
        ['stepTraces unsorted', (m) => { [m.stepTraces[0], m.stepTraces[1]] = [m.stepTraces[1], m.stepTraces[0]]; return m; }],
        ['stepTraces non-.trace.json', (m) => {
          const k = m.stepTraces.length - 1;
          const old = m.stepTraces[k];
          const renamed = old.replace(/\.trace\.json$/, '.json');
          m.stepTraces[k] = renamed;
          m.sha256[renamed] = m.sha256[old];
          delete m.sha256[old];
          return m;
        }],
      ];
      for (const [index, [label, mutate]] of mutations.entries()) {
        const text = mutate === null ? '{not-json' : JSON.stringify(mutate(structuredClone(base)), null, 2);
        await writeFile(manifestPath, text);
        const out = path.join(dir, `gate-invalid-${index}.json`);
        const r = await runCli('tools/fsm-lib/runtime-real-gate.mjs', [
          '--proposal', '_tmp/wi23/entropy-harness-proposal/', '--out', out,
          '--marker', markerPath, '--traces', tracesDir,
        ]);
        assert.equal(r.code, 0, `${label}: exit ${r.code}: ${r.stderr}`);
        const report = JSON.parse(await readFile(out, 'utf8'));
        assert.equal(report.verdict, 'skipped', `${label}: verdict must stay skipped`);
        assert.equal(report.reason, 'non-projectable', `${label}: reason`);
        assert.deepEqual(report.boundary, { load: 'harness-pending', step: 'harness-pending' }, `${label}: boundary`);
        assert.equal(report.diffs.load, null, `${label}: load diff must not run`);
        assert.equal(report.diffs.step, null, `${label}: step diff must not run`);
        assert.match(report.traces, /^invalid: /, `${label}: traces state`);
        assert.notEqual(report.gate, 'approved', `${label}: gate`);
        assert.notEqual(report.verdict, 'proved', `${label}: never proved`);
      }
    } finally {
      await rm(dir, { recursive: true, force: true });
    }
  });
}
