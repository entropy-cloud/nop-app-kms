// convergence.test.mjs — 收敛计数台账（G4-WI10）。

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { buildConvergence, flattenFindings } from '../convergence.mjs';

const realReport = () => JSON.parse(readFileSync(new URL('../../analyzed/erp-model/consistency-report.json', import.meta.url), 'utf8'));
const finding = (over = {}) => ({ check: 'MC-99', code: 'bad', severity: 'error', message: 'm', backlinks: [], ...over });

test('真实 erp 报告：error 0 / warn 0 / 未解释 0 → 收敛', () => {
  const r = buildConvergence({ consistency: realReport() });
  assert.equal(r.error, 0);
  assert.equal(r.warn, 0);
  assert.equal(r.unexplained, 0);
  assert.equal(r.exitCode, 0);
});

test('注入未归因的 error → unexplained 1 且 exit 1', () => {
  const data = realReport();
  const rows = flattenFindings(data);
  const key = Array.isArray(data.findings) ? 'findings' : null;
  const injected = { ...data, findings: [...rows, finding()] };
  const r = buildConvergence({ consistency: injected });
  assert.equal(r.error, 1);
  assert.equal(r.unexplained, 1);
  assert.deepEqual(r.unexplainedKeys, ['MC-99/bad']);
  assert.equal(r.exitCode, 1);
});

test('同一 finding 若在归因名单里 → unexplained 0', () => {
  const data = { findings: [finding()] };
  const r = buildConvergence({ consistency: data, attributed: ['MC-99/bad'] });
  assert.equal(r.attributed, 1);
  assert.equal(r.unexplained, 0);
  assert.equal(r.exitCode, 0);
});

test('info 不是问题；键控 findings 与扁平数组同口径', () => {
  const info = buildConvergence({ consistency: { findings: [finding({ severity: 'info' })] } });
  assert.equal(info.problems, 0);
  assert.equal(info.exitCode, 0);
  const keyed = buildConvergence({ consistency: { findings: { 'MC-01': [finding({ severity: 'warn' })] } } });
  assert.equal(keyed.warn, 1);
  assert.equal(keyed.unexplained, 1);
});

test('失败的深度问题 → deepQuestionsFailed 1 且 exit 1', () => {
  const benchmark = {
    schema: 'analysis-benchmark-v1',
    project: 'p',
    questions: [{ id: 'Q1', question: '这是一个足够长的测试问题吗？', evidence: ['A', 'B'], answerForm: 'line', replay: 'echo hi', expect: ['nope'] }],
  };
  const r = buildConvergence({ consistency: { findings: [] }, benchmark });
  assert.equal(r.deepQuestionsFailed, 1);
  assert.equal(r.exitCode, 1);
});

test('非法输入：findings 既非数组也非对象 → 抛错', () => {
  assert.throws(() => flattenFindings({ findings: 3 }), /findings/);
  assert.throws(() => flattenFindings(null), /报告必须是对象/);
});
