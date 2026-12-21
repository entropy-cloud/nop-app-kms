#!/usr/bin/env node
// full-chain-drill.test.mjs — M5-WI14 全链路演练单测（node --test）。
//
// 权威：docs/design/knowledge-surface-epistemics.md §4/§5；计划
// docs/plans/knowledge-surface/2026-12-21-2215-wi14-full-chain-drill-plan.md。
//
// 覆盖：
//   1. 四段真实执行：四通道均非空、计数正确、查询到的 ko id 都在 store 中、steps 全部 landed
//   2. 确定性：相同输入 + 相同 observedAt 双跑到 run1/run2，混合报告与摘要字节一致
//   3. verifyGate：恰好一条 proved exact FAIL 的前置断言；四种情形与空 checks 逐项断言
//   4. CLI：spawnSync 产物存在且混合报告通过校验；缺 --out → exit 2
//
// 用法: node --test tools/tests/full-chain-drill.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  DEFAULT_OBSERVED_AT,
  DRILL_MODEL_DATA,
  DRILL_MODEL_NAME,
  buildDrillFsmReport,
  runDrill,
  verifyGate,
} from '../full-chain-drill.mjs';
import { toKnowledgeReport, verifyModel } from '../fsm-check.mjs';
import { buildKnowledgeReport, validateKnowledgeReport } from '../knowledge-report.mjs';
import { openKnowledgeStore } from '../knowledge-query/src/knowledge-store.ts';

const HERE = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(HERE, '..', '..');
const CLI = path.join(REPO_ROOT, 'tools', 'full-chain-drill.mjs');
const FIXTURE = path.join(
  REPO_ROOT,
  'tools',
  'knowledge-query',
  'tests',
  'fixtures',
  'derived-knowledge-report.json',
);

function fixtureReport() {
  return JSON.parse(readFileSync(FIXTURE, 'utf8'));
}

function tempDir() {
  return mkdtempSync(path.join(tmpdir(), 'wi14-drill-'));
}

function channelLengths(report) {
  return {
    checks: report.checks.length,
    facts: report.facts.length,
    signals: report.signals.length,
    judgments: report.judgments.length,
  };
}

test('四段真实执行：四通道齐全、计数正确、查询对象在 store、steps landed', () => {
  const dir = tempDir();
  try {
    const outDir = path.join(dir, 'run1');
    const fsm = buildDrillFsmReport();
    const fixture = fixtureReport();
    const { mixedReport, summary } = runDrill({
      outDir,
      repoRoot: REPO_ROOT,
      fsmReport: fsm,
      fixture,
      observedAt: DEFAULT_OBSERVED_AT,
    });

    // 混合报告四类齐全且合法。
    validateKnowledgeReport(mixedReport);
    const lengths = channelLengths(mixedReport);
    assert.deepEqual(lengths, {
      checks: fsm.checks.length,
      facts: fsm.facts.length,
      signals: fixture.signals.length,
      judgments: 1,
    });
    for (const channel of ['checks', 'facts', 'signals', 'judgments']) {
      assert.ok(lengths[channel] > 0, `${channel} 必须非空`);
    }
    assert.deepEqual(summary.channels, lengths);

    // judgment 由第 4 步裁决派生，不是 fixture 的现成 judgment。
    const judgment = mixedReport.judgments[0];
    assert.equal(judgment.actor, 'ai:full-chain-drill');
    assert.equal(judgment.observedAt, DEFAULT_OBSERVED_AT);
    assert.ok(judgment.inputs.length > 0, 'judgment.inputs 必须是裁决消费的 ko id');
    assert.ok(judgment.inputs.every((id) => id.startsWith('ko_')));

    // 四段都真实落地。
    for (const step of ['fsm', 'ingest', 'query', 'decision']) {
      assert.equal(summary.steps[step].landed, true, `${step} 必须 landed`);
    }
    assert.ok(summary.steps.ingest.minted > 0, '首次运行必须真实 minted');
    assert.equal(summary.steps.ingest.accepted, fsm.checks.length + fsm.facts.length);
    assert.ok(summary.steps.query.total > 0);
    assert.ok(summary.steps.decision.decisionId.startsWith('ko_'));
    assert.equal(summary.decisionId, summary.steps.decision.decisionId);

    // 查询得到的每个 ko id 都能在 store 里取到（不是编造）。
    const store = openKnowledgeStore(
      path.join(outDir, 'knowledge-objects.sqlite'),
      path.join(outDir, 'blobs'),
    );
    try {
      const allIds = Object.values(summary.objectIds).flat();
      assert.ok(allIds.length > 0);
      for (const id of allIds) assert.equal(store.has(id), true, `${id} 必须存在于 store`);
    } finally {
      store.close();
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('确定性：相同输入与 observedAt 双跑，mixed-report 与 drill-summary 字节一致', () => {
  const dir = tempDir();
  try {
    const fsm = buildDrillFsmReport();
    const fixture = fixtureReport();
    const run1 = path.join(dir, 'run1');
    const run2 = path.join(dir, 'run2');
    runDrill({ outDir: run1, repoRoot: REPO_ROOT, fsmReport: fsm, fixture });
    runDrill({ outDir: run2, repoRoot: REPO_ROOT, fsmReport: fsm, fixture });
    for (const file of ['mixed-report.json', 'drill-summary.json']) {
      const a = readFileSync(path.join(run1, file));
      const b = readFileSync(path.join(run2, file));
      assert.ok(a.equals(b), `${file} 必须字节一致`);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('verifyGate：唯一 proved exact FAIL 的四种情形与空 checks 逐项断言', () => {
  const dir = tempDir();
  try {
    const { mixedReport } = runDrill({
      outDir: path.join(dir, 'run'),
      repoRoot: REPO_ROOT,
      fsmReport: buildDrillFsmReport(),
      fixture: fixtureReport(),
    });
    const gate = verifyGate(mixedReport);

    // provedFail：blocked 且 blocking 只含该条。
    assert.equal(gate.provedFail.gate.accepted, false);
    assert.equal(gate.provedFail.blockingIds.length, 1);
    const failId = gate.provedFail.blockingIds[0];
    assert.match(gate.provedFail.gate.reasons.join(','), /blocking-fail:/);

    // nonExactFail：approx=over 后 accepted，条目仍在 advisory。
    assert.equal(gate.nonExactFail.gate.accepted, true);
    assert.deepEqual(gate.nonExactFail.gate.blocking, []);
    assert.deepEqual(gate.nonExactFail.advisoryIds, [failId]);

    // measuredOnly：accepted，只落在 facts 面。
    assert.equal(gate.measuredOnly.gate.accepted, true);
    assert.deepEqual(gate.measuredOnly.gate.blocking, []);
    assert.deepEqual(gate.measuredOnly.gate.advisory, []);
    assert.equal(gate.measuredOnly.measuredFact.epistemic, 'measured');
    assert.match(gate.measuredOnly.measuredFact.id, /^fact-/);

    // clean：删除该 FAIL 后 accepted。
    assert.equal(gate.clean.gate.accepted, true);
    assert.deepEqual(gate.clean.gate.blocking, []);

    // 空 checks：零输出不是通过。
    assert.equal(gate.results.emptyChecks.gate.accepted, false);
    assert.ok(gate.results.emptyChecks.gate.reasons.includes('zero-checks'));

    // 前置断言：没有 proved exact FAIL 的报告必须被拒绝演练。
    const noFail = buildKnowledgeReport({
      domain: mixedReport.domain,
      checks: mixedReport.checks.filter((c) => c.verdict !== 'FAIL'),
      facts: mixedReport.facts,
      signals: mixedReport.signals,
      judgments: mixedReport.judgments,
    });
    assert.throws(() => verifyGate(noFail), /恰好一条 proved exact FAIL/);

    // DRILL_MODEL_DATA 的契约：恰好一条 proved exact FAIL（P1）。
    const raw = verifyModel(DRILL_MODEL_DATA, DRILL_MODEL_NAME);
    const exactFails = raw.checks.filter(
      (c) => c.verdict === 'FAIL' && c.approx === 'exact' && c.id.startsWith('P1'),
    );
    assert.equal(exactFails.length, 1);
    assert.ok(
      toKnowledgeReport({
        domain: 'fsm-check',
        models: [{ model: DRILL_MODEL_NAME, checks: raw.checks, warns: raw.warns, stats: raw.stats }],
      }).checks.some((c) => c.id === exactFails[0].id),
    );
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI：spawnSync 产物存在且混合报告通过校验；缺 --out → exit 2', () => {
  const dir = tempDir();
  try {
    const outDir = path.join(dir, 'cli-out');
    const run = spawnSync(process.execPath, [CLI, '--out', outDir], {
      cwd: REPO_ROOT,
      encoding: 'utf8',
    });
    assert.equal(run.status, 0, run.stderr);
    assert.equal(run.signal, null);
    const summary = JSON.parse(run.stdout);
    for (const step of ['fsm', 'ingest', 'query', 'decision']) {
      assert.equal(summary.steps[step].landed, true);
    }
    const mixed = JSON.parse(readFileSync(path.join(outDir, 'mixed-report.json'), 'utf8'));
    validateKnowledgeReport(mixed);
    assert.ok(readFileSync(path.join(outDir, 'drill-summary.json'), 'utf8').length > 0);

    const missingOut = spawnSync(process.execPath, [CLI], { cwd: REPO_ROOT, encoding: 'utf8' });
    assert.equal(missingOut.status, 2);
    assert.match(missingOut.stderr, /--out 必填/);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
