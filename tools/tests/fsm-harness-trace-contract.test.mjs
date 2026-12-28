/**
 * fsm-harness-trace-contract.test.mjs — M8-WI26 真实 entropy harness 产出的契约测试。
 *
 * 消费 `_tmp/wi23/traces/`（`_tmp` 是 scratch，不入库）：
 *   manifest.json 封闭键/类型、输出 sha256 全量复算、inputs（xdef + 语料）全量复算、
 *   stepTraces ↔ 语料相对路径一一对应（`/`→`__` 文件名规则、UTF-8 排序）、绝对/相对路径约定、
 *   load-snapshot 形状 + KMS loadDiff 对真实语料可消费、107 条 trace 逐条 validateTrace / stepDiff 冒烟、
 *   每 trace snapshots/steps 非空、六类 expectedKind 实数分布封闭且合计 = steps 总数。
 *
 * 缺 manifest：`WI23_TRACE_REQUIRED=1` 时必须 fail-loud（并打印重采集命令）；
 * 未设 env 才允许明确 skip（不计为实断言）。
 */

import test from 'node:test';
import assert from 'node:assert/strict';
import { readFile, readdir } from 'node:fs/promises';
import { existsSync } from 'node:fs';
import path from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { compareUtf8, sha256 } from '../semantic-core/lexer.mjs';
import {
  validateTrace, loadDiff, stepDiff, STEP_KINDS, TRACE_KEYS, VERDICTS,
} from '../fsm-lib/runtime-differential.mjs';

const execFileP = promisify(execFile);

const TRACES_DIR = '_tmp/wi23/traces';
const MANIFEST = `${TRACES_DIR}/manifest.json`;
const CORPUS = '/Volumes/data2/app/nop-app-erp/state-machines';
const XDEF = '/Volumes/data2/app/nop-app-erp/_dump/nop-app/nop/schema/biz/state-machine.xdef';
const WORKTREE = '/Users/abc/app/nop-entropy-wt/nop-entropy-wi23-fsm-harness';
const NO_SUCH_STATE = '__WI26_NO_SUCH_STATE__';
const NO_MATCH_EVENT = '__wi26_no_match__';
const REQUIRED = process.env.WI23_TRACE_REQUIRED === '1';

const REBUILD = [
  'cd ' + WORKTREE,
  'mvn -q -pl nop-utils/nop-fsm test -Dtest=FsmRuntimeTraceCollector \\',
  `  -Derp.fsm.corpus=${CORPUS} \\`,
  `  -Derp.fsm.xdef=${XDEF} \\`,
  '  -Dwi23.trace.out=/Volumes/data2/app/nop-app-kms/_tmp/wi23/traces',
].join('\n');

const MANIFEST_KEYS = [
  'schema', 'xdef', 'corpusDir', 'loadSnapshot', 'stepTraces',
  'entropyHead', 'entropyBase', 'erpCommit', 'mvnCommand', 'sha256', 'inputs', 'loadFailures',
];
const VIEW_KEYS = [
  'stateValue', 'stateValueType', 'ignoreUnknownTransition',
  'states', 'edges', 'findings', 'unsupported', 'stats',
];
const HEX40 = /^[0-9a-f]{40}$/;
const HEX64 = /^[0-9a-f]{64}$/;

/** 实跑时观测到的 107/424/2364 与六类分布（WI26 manifest 的实数；变化即契约变红）。 */
const EXPECTED = {
  models: 107,
  snapshots: 424,
  steps: 2364,
  kindCounts: {
    transition: 519,
    ignored: 0,
    'guard-error': 3,
    'error:no-transition-for-event': 1735,
    'error:undefined-state': 0,
    'error:unknown-state-value': 107,
  },
  omittedCells: 1,
};

function relFromTraceName(name) {
  return name.slice(0, -'.trace.json'.length).split('__').join('/');
}

function traceNameFromRel(rel) {
  return rel.split('/').join('__') + '.trace.json';
}

async function walk(dir) {
  const out = [];
  const entries = await readdir(dir, { withFileTypes: true });
  for (const e of entries) {
    const full = path.join(dir, e.name);
    if (e.isDirectory()) {
      out.push(...await walk(full));
    } else if (e.isFile() && e.name.endsWith('.fsm.xml')) {
      out.push(full);
    }
  }
  return out;
}

async function corpusRelPaths() {
  return (await walk(CORPUS)).map((f) => path.relative(CORPUS, f).split(path.sep).join('/')).sort(compareUtf8);
}

async function gitHead(dir) {
  const { stdout } = await execFileP('git', ['-C', dir, 'rev-parse', 'HEAD']);
  return stdout.trim();
}

if (!existsSync(MANIFEST)) {
  if (REQUIRED) {
    test('WI23 real harness trace contract: manifest present (WI23_TRACE_REQUIRED=1)', () => {
      assert.fail(`missing ${MANIFEST} while WI23_TRACE_REQUIRED=1 — rerun the real harness:\n${REBUILD}`);
    });
  } else {
    test('WI23 real harness trace contract (skipped: manifest missing)', {
      skip: `missing ${MANIFEST}; rerun the real harness:\n${REBUILD}`,
    }, () => {});
  }
} else {
  const manifest = JSON.parse(await readFile(MANIFEST, 'utf8'));

  test('manifest: 封闭键/类型、绝对与相对路径约定、stepTraces UTF-8 排序', () => {
    assert.deepEqual(Object.keys(manifest).sort(compareUtf8), MANIFEST_KEYS.slice().sort(compareUtf8));
    assert.equal(manifest.schema, 'wi23-trace-manifest-v1');
    assert.equal(manifest.xdef, XDEF);
    assert.equal(manifest.corpusDir, CORPUS);
    assert.ok(path.isAbsolute(manifest.xdef), 'manifest.xdef must be absolute');
    assert.ok(path.isAbsolute(manifest.corpusDir), 'manifest.corpusDir must be absolute');
    assert.equal(manifest.loadSnapshot, 'load-snapshot.json');
    assert.ok(!path.isAbsolute(manifest.loadSnapshot), 'loadSnapshot is relative to traces dir');

    assert.ok(Array.isArray(manifest.stepTraces));
    assert.equal(manifest.stepTraces.length, EXPECTED.models);
    assert.equal(new Set(manifest.stepTraces).size, manifest.stepTraces.length);
    assert.deepEqual(manifest.stepTraces, manifest.stepTraces.slice().sort(compareUtf8),
      'stepTraces must be UTF-8 sorted file names');
    for (const name of manifest.stepTraces) {
      assert.ok(!name.includes('/') && !name.includes('\\'), `stepTraces entry must be a basename: ${name}`);
      assert.ok(name.endsWith('.trace.json'));
    }

    assert.match(manifest.entropyHead, HEX40);
    assert.equal(manifest.entropyBase, '5b0e96ca2489a6df411fd9bd87d782e1d67149e2');
    assert.match(manifest.erpCommit, HEX40);
    assert.equal(typeof manifest.mvnCommand, 'string');
    assert.ok(manifest.mvnCommand.includes('FsmRuntimeTraceCollector'));
    assert.ok(manifest.mvnCommand.includes(`-Derp.fsm.corpus=${CORPUS}`));
    assert.ok(manifest.mvnCommand.includes(`-Derp.fsm.xdef=${XDEF}`));

    assert.deepEqual(manifest.loadFailures, [], 'loadFailures must be empty');

    const shaKeys = Object.keys(manifest.sha256).sort(compareUtf8);
    assert.deepEqual(shaKeys, ['loadSnapshot', ...manifest.stepTraces].sort(compareUtf8));
    for (const [k, v] of Object.entries(manifest.sha256)) {
      assert.match(v, HEX64, `manifest.sha256[${k}] must be 64-hex`);
    }

    assert.deepEqual(Object.keys(manifest.inputs).sort(compareUtf8), ['models', 'xdefSha256']);
    assert.match(manifest.inputs.xdefSha256, HEX64);
    assert.equal(manifest.inputs.models && typeof manifest.inputs.models === 'object', true);
    assert.equal(Object.keys(manifest.inputs.models).length, EXPECTED.models);
    for (const [rel, digest] of Object.entries(manifest.inputs.models)) {
      assert.match(rel, /\.fsm\.xml$/);
      assert.match(digest, HEX64);
    }
  });

  test('sha256 全量复算：load-snapshot.json + 107 条 trace 的实字节一致', async () => {
    const snapText = await readFile(path.join(TRACES_DIR, manifest.loadSnapshot), 'utf8');
    assert.equal(sha256(snapText), manifest.sha256.loadSnapshot);
    for (const name of manifest.stepTraces) {
      const text = await readFile(path.join(TRACES_DIR, name), 'utf8');
      assert.equal(sha256(text), manifest.sha256[name], `sha256 mismatch for ${name}`);
    }
  });

  test('inputs 全量复算：xdef + 107 个真实语料字节；entropyHead 与 worktree HEAD 一致、erpCommit git 溯源', async () => {
    const xdefText = await readFile(XDEF, 'utf8');
    assert.equal(sha256(xdefText), manifest.inputs.xdefSha256);

    const rels = await corpusRelPaths();
    assert.equal(rels.length, EXPECTED.models);
    assert.deepEqual(Object.keys(manifest.inputs.models).sort(compareUtf8), rels);
    for (const rel of rels) {
      const bytes = await readFile(path.join(CORPUS, rel), 'utf8');
      assert.equal(sha256(bytes), manifest.inputs.models[rel], `inputs drift for ${rel}`);
    }

    // entropyHead == harness worktree HEAD（本 WI 的提交后 HEAD）。
    if (existsSync(WORKTREE)) {
      assert.equal(manifest.entropyHead, await gitHead(WORKTREE));
    }
    // erpCommit 是采集时实测 HEAD。erp 是并行活跃仓，之后可能被外部会话推进：只要求该提交仍是
    // 当前 HEAD 的祖先（可复核 provenance）；语料字节漂移由 inputs.models 复算另以 fail-loud 拦截。
    const erpHead = await gitHead(CORPUS);
    if (manifest.erpCommit !== erpHead) {
      await execFileP('git', ['-C', CORPUS, 'merge-base', '--is-ancestor', manifest.erpCommit, erpHead]);
    }
  });

  test('stepTraces 与语料相对路径一一对应（__ 文件名规则）', async () => {
    const rels = await corpusRelPaths();
    assert.deepEqual(manifest.stepTraces.map(relFromTraceName).sort(compareUtf8), rels);
    for (const rel of rels) {
      assert.equal(traceNameFromRel(rel), rel.replaceAll('/', '__') + '.trace.json');
      assert.ok(manifest.stepTraces.includes(traceNameFromRel(rel)));
    }
  });

  test('load-snapshot 形状 + KMS loadDiff 对真实语料可消费', async () => {
    const snapText = await readFile(path.join(TRACES_DIR, manifest.loadSnapshot), 'utf8');
    const snapshot = JSON.parse(snapText);
    assert.deepEqual(Object.keys(snapshot).sort(compareUtf8), ['corpus', 'models', 'schema', 'xdefPath']);
    assert.equal(snapshot.schema, 'runtime-load-snapshot-v1');
    assert.equal(snapshot.corpus, CORPUS);
    assert.equal(snapshot.xdefPath, XDEF);

    const rels = await corpusRelPaths();
    assert.deepEqual(Object.keys(snapshot.models).sort(compareUtf8), rels);
    for (const rel of rels) {
      const entry = snapshot.models[rel];
      assert.deepEqual(Object.keys(entry).sort(compareUtf8), ['expectedNormalized']);
      const view = entry.expectedNormalized;
      assert.deepEqual(Object.keys(view).sort(compareUtf8), VIEW_KEYS.slice().sort(compareUtf8));
      assert.equal(view.stateValue, null);
      assert.equal(view.stateValueType, 'STRING');
      assert.ok(view.states.length > 0, `empty states for ${rel}`);
      assert.ok(Array.isArray(view.edges));
      assert.ok(view.stats && view.stats.edges === view.edges.length);
      assert.equal(view.stats.topStates + view.stats.compositeStates > 0, true);
    }

    const report = await loadDiff({ corpus: CORPUS, xdef: XDEF, snapshot });
    assert.equal(report.schema, 'runtime-load-diff-v1');
    assert.ok(VERDICTS.includes(report.verdict), `illegal loadDiff verdict ${report.verdict}`);
    assert.equal(report.denominator, EXPECTED.models);
    assert.equal(report.summary.total, EXPECTED.models);
    assert.equal(
      report.summary.proved + report.summary.violated + report.summary.unprovable + report.summary.skipped,
      report.summary.total,
    );
  });

  test('107 条 trace：validateTrace 逐条通过 + 绝对路径 + 非空 snapshots/steps + stepDiff 冒烟', async () => {
    let snapshotTotal = 0;
    let stepTotal = 0;
    for (const name of manifest.stepTraces) {
      const tracePath = path.join(TRACES_DIR, name);
      const trace = JSON.parse(await readFile(tracePath, 'utf8'));
      assert.deepEqual(Object.keys(trace).sort(compareUtf8), TRACE_KEYS.slice().sort(compareUtf8));
      assert.equal(trace.schema, 'runtime-trace-v1');
      assert.ok(path.isAbsolute(trace.xdefPath), 'trace.xdefPath must be absolute');
      assert.equal(trace.xdefPath, XDEF);
      assert.ok(path.isAbsolute(trace.modelPath), 'trace.modelPath must be absolute');
      assert.equal(relFromTraceName(name),
        path.relative(CORPUS, trace.modelPath).split(path.sep).join('/'));
      assert.equal(existsSync(trace.modelPath), true);
      assert.ok(trace.snapshots.length > 0, `empty snapshots for ${name}`);
      assert.ok(trace.steps.length > 0, `empty steps for ${name}`);
      validateTrace(trace);

      const states = trace.snapshots[0].expectedNormalized.states;
      assert.equal(trace.snapshots.length, states.length, 'one snapshot per declared state');
      assert.deepEqual(trace.snapshots.map((s) => s.stateValue), states.map((s) => s.stateValue));

      // 消费侧冒烟：trace 可被 stepDiff 读取并产出合法报告（真值裁决属 WI27，不在此断言）。
      const report = await stepDiff({ trace, tracePath });
      assert.equal(report.schema, 'runtime-step-diff-v1');
      assert.ok(VERDICTS.includes(report.verdict), `illegal stepDiff verdict for ${name}`);
      assert.equal(report.denominator, trace.steps.length);
      assert.equal(report.summary.total, trace.steps.length);

      snapshotTotal += trace.snapshots.length;
      stepTotal += trace.steps.length;
    }
    assert.equal(snapshotTotal, EXPECTED.snapshots);
    assert.equal(stepTotal, EXPECTED.steps);
  });

  test('六类 expectedKind 封闭分布 + 合计 = steps 总数；唯一省略格（空绑定动作异常）显式对账', async () => {
    const counts = Object.fromEntries(STEP_KINDS.map((k) => [k, 0]));
    let totalSteps = 0;
    let totalCells = 0;
    let totalProbes = 0;
    const missingCells = [];

    for (const name of manifest.stepTraces) {
      const trace = JSON.parse(await readFile(path.join(TRACES_DIR, name), 'utf8'));
      totalSteps += trace.steps.length;

      for (const st of trace.steps) {
        assert.ok(STEP_KINDS.includes(st.expectedKind), `expectedKind outside closed set: ${st.expectedKind}`);
        counts[st.expectedKind]++;
      }
      if (trace.steps.some((st) => 'guardEvalResult' in st)) {
        assert.fail('WI26 real corpus capture must not inject guardEvalResult');
      }

      const view = trace.snapshots[0].expectedNormalized;
      const states = view.states;
      const fullIds = new Set(states.map((s) => s.fullStateId));
      const leaves = states.filter((s) => ![...fullIds].some((id) => id.startsWith(`${s.fullStateId}/`)));
      // 语料事件矩阵 = 声明事件等价类代表（无通配 → 字面值）+ 全不匹配探针。无 claim/守卫表达式参与。
      const events = [...new Set(view.edges.map((e) => e.event).filter((e) => typeof e === 'string'))]
        .sort(compareUtf8).concat([NO_MATCH_EVENT]);
      const expectedCells = leaves.length * events.length;
      const probes = trace.steps.filter((st) => st.state === NO_SUCH_STATE);
      assert.equal(probes.length, 1, `${name}: exactly one unknown-state probe`);
      assert.equal(probes[0].expectedKind, 'error:unknown-state-value');
      assert.equal(probes[0].event, events[0]);
      totalProbes += probes.length;

      const cells = trace.steps.length - probes.length;
      totalCells += expectedCells;
      if (cells !== expectedCells) {
        // 差值必须由显式的缺失格精确解释（不得静默少步）。
        const present = new Set(trace.steps.filter((st) => st.state !== NO_SUCH_STATE)
          .map((st) => `${st.state}\u0000${st.event}`));
        const missing = [];
        for (const leaf of leaves) {
          for (const event of events) {
            if (!present.has(`${leaf.stateValue}\u0000${event}`)) missing.push(`${leaf.stateValue}/${event}`);
          }
        }
        assert.equal(expectedCells - cells, missing.length,
          `${name}: unexplained coverage gap (${expectedCells} cells vs ${cells} steps)`);
        missingCells.push({ name, missing });
      }
    }

    assert.equal(totalSteps, EXPECTED.steps);
    assert.equal(totalSteps, totalCells - EXPECTED.omittedCells + totalProbes);
    assert.equal(totalProbes, EXPECTED.models);
    assert.equal(totalCells - totalSteps, EXPECTED.omittedCells - totalProbes);

    assert.deepEqual(counts, EXPECTED.kindCounts);
    assert.equal(Object.values(counts).reduce((a, b) => a + b, 0), totalSteps);

    // 唯一省略格：sal-approval UNSUBMITTED × submit 的 <invoke> 动作在空绑定上下文抛
    // xlang call-func-fail —— 六类封闭集外，不伪造 expectedKind，不进入 trace.steps。
    assert.equal(missingCells.length, 1);
    assert.equal(missingCells[0].name, 'sal-approval.fsm.xml.trace.json');
    assert.deepEqual(missingCells[0].missing, ['UNSUBMITTED/submit']);
    const sal = JSON.parse(await readFile(path.join(TRACES_DIR, 'sal-approval.fsm.xml.trace.json'), 'utf8'));
    assert.equal(sal.steps.some((st) => st.state === 'UNSUBMITTED' && st.event === 'submit'), false);
  });
}
