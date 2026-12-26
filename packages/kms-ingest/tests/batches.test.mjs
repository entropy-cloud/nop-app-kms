// tests/batches.test.mjs — the derived batch aggregate: the first-match status
// table for every state combination, counts, timestamps, ordered jobs and the
// completeness refusal for crash-partial groups.

import { test } from 'node:test';
import assert from 'node:assert/strict';

import {
  IncompleteBatchError,
  aggregateBatch,
  isBatchTerminal,
  summarizeBatchInputs,
} from '../src/batches.mjs';
import { createJobRecord, withStatus } from '../src/job.mjs';

const AT = Date.parse('2026-12-21T13:55:00.123Z');
const RETENTION = 604800000;
const BATCH = 'bat_20261221135500_ab12cd34';
const SHA = 'a'.repeat(64);
const RESULT = Object.freeze({
  workdir: 'manual',
  zip: { size: 10, sha256: 'b'.repeat(64), filename: 'manual-ab12cd34.zip' },
  files: { count: 2, bytes: 5 },
  published: null,
});

function stamp(ms) {
  return new Date(ms).toISOString().replace(/[-:]/g, '').replace('T', '').slice(0, 14);
}

function makeChild(index, status, { at = AT + index * 1000, batchId = BATCH, batchSize = 2, target = `t${index}`, errorReason = null } = {}) {
  const id = `job_${stamp(at)}_${index.toString(16).padStart(8, '0')}`;
  const record = createJobRecord({
    id,
    at,
    input: { filename: `f${index}.pdf`, size: 10, sha256: SHA },
    options: { until: 'S6', profile: 'default', target, priority: 0 },
    retentionMs: RETENTION,
    maxAttempts: 3,
    batchId,
    batchSize,
  });
  if (status === 'queued') return record;
  const running = withStatus(record, 'running', {}, { at: at + 100 });
  if (status === 'running') return running;
  if (status === 'succeeded') {
    return withStatus(running, 'succeeded', { exitCode: 0, result: structuredClone(RESULT) }, { at: at + 200 });
  }
  if (status === 'failed') {
    return withStatus(
      running,
      'failed',
      {
        exitCode: 3,
        error: { reason: errorReason ?? 'pipeline-failed', message: 'boom', exitCode: 3 },
      },
      { at: at + 200 },
    );
  }
  if (status === 'cancelled') {
    return withStatus(
      record,
      'cancelled',
      { error: { reason: 'cancelled', message: 'Job cancelled', exitCode: null, details: { actor: 'api' } } },
      { at: at + 200 },
    );
  }
  if (status === 'expired') {
    const succeeded = withStatus(running, 'succeeded', { exitCode: 0, result: structuredClone(RESULT) }, { at: at + 200 });
    return withStatus(succeeded, 'expired', {}, { at: at + 300 });
  }
  throw new Error(`unknown status ${status}`);
}

function group(statuses, options = {}) {
  return statuses.map((status, index) => makeChild(index, status, options));
}

test('the status table is exhaustive and first-match', () => {
  const cases = [
    { statuses: ['expired', 'expired'], expected: 'expired' },
    { statuses: ['queued', 'queued'], expected: 'queued' },
    { statuses: ['queued', 'running'], expected: 'running' },
    { statuses: ['queued', 'failed'], expected: 'running' },
    { statuses: ['running', 'expired'], expected: 'running' },
    { statuses: ['succeeded', 'succeeded'], expected: 'succeeded' },
    { statuses: ['cancelled', 'cancelled'], expected: 'cancelled' },
    { statuses: ['succeeded', 'failed'], expected: 'partial' },
    { statuses: ['succeeded', 'expired'], expected: 'partial' },
    { statuses: ['failed', 'expired'], expected: 'failed' },
    { statuses: ['failed', 'failed'], expected: 'failed' },
  ];
  for (const entry of cases) {
    assert.equal(aggregateBatch(group(entry.statuses)).status, entry.expected, entry.statuses.join('+'));
  }
});

test('counts carry all six states plus total', () => {
  const aggregate = aggregateBatch(
    group(['queued', 'running', 'succeeded', 'failed', 'cancelled', 'expired'], { batchSize: 6 }),
  );
  assert.deepEqual(aggregate.counts, {
    queued: 1,
    running: 1,
    succeeded: 1,
    failed: 1,
    cancelled: 1,
    expired: 1,
    total: 6,
  });
});

test('identity, ordering and timestamps derive from the children', () => {
  const children = [
    makeChild(2, 'failed', { at: AT + 3000, target: 'charlie', errorReason: 'timeout', batchSize: 3 }),
    makeChild(0, 'succeeded', { at: AT + 1000, target: 'alpha', batchSize: 3 }),
    makeChild(1, 'failed', { at: AT + 2000, target: 'bravo', errorReason: 'pipeline-halt', batchSize: 3 }),
  ];
  const aggregate = aggregateBatch(children);
  assert.equal(aggregate.id, BATCH);
  assert.deepEqual(
    aggregate.jobs.map((job) => [job.id, job.target, job.status, job.errorReason]),
    [
      [children[1].id, 'alpha', 'succeeded', null],
      [children[2].id, 'bravo', 'failed', 'pipeline-halt'],
      [children[0].id, 'charlie', 'failed', 'timeout'],
    ],
  );
  assert.equal(aggregate.errorReason, 'pipeline-halt');
  assert.equal(aggregate.createdAt, children[1].createdAt);
  assert.equal(aggregate.updatedAt, children[0].updatedAt);
  assert.equal(aggregate.expiresAt, children[0].expiresAt);
});

test('a group that is not exactly batchSize is refused, never presented complete', () => {
  assert.throws(
    () => aggregateBatch(group(['succeeded', 'succeeded']).slice(0, 1)),
    (error) => {
      assert.ok(error instanceof IncompleteBatchError);
      assert.equal(error.code, 'incomplete-batch');
      assert.deepEqual(error.details, { expected: 2, actual: 1 });
      return true;
    },
  );
  assert.throws(() => aggregateBatch([]), IncompleteBatchError);
  assert.throws(
    () => aggregateBatch([makeChild(0, 'queued'), makeChild(1, 'queued', { batchId: 'bat_20261221135500_ffffffff' })]),
    IncompleteBatchError,
  );
  assert.throws(
    () => aggregateBatch([makeChild(0, 'queued'), makeChild(1, 'queued', { batchSize: 3 })]),
    IncompleteBatchError,
  );
});

test('isBatchTerminal is true only for a non-empty all-terminal group', () => {
  assert.equal(isBatchTerminal([]), false);
  assert.equal(isBatchTerminal(group(['queued', 'succeeded'])), false);
  assert.equal(isBatchTerminal(group(['succeeded', 'expired'])), true);
});

test('manifest totals count only the inputs presented as succeeded', () => {
  const inputs = [
    { status: 'succeeded', files: [{ size: 10 }, { size: 5 }] },
    { status: 'failed', files: [] },
    // A vanished workdir is presented as expired, not succeeded.
    { status: 'expired', files: [] },
    { status: 'succeeded', files: [{ size: 7 }] },
  ];
  assert.deepEqual(summarizeBatchInputs(inputs), {
    jobs: 4,
    succeeded: 2,
    failed: 2,
    files: 3,
    bytes: 22,
  });
  assert.deepEqual(summarizeBatchInputs([]), {
    jobs: 0,
    succeeded: 0,
    failed: 0,
    files: 0,
    bytes: 0,
  });
});

test('a mixed-format group aggregates like any other batch', () => {
  const docx = createJobRecord({
    id: 'job_20261221135500_0badc0de',
    at: AT,
    input: {
      filename: 'a.docx',
      size: 10,
      sha256: SHA,
      format: 'docx',
      contentType: 'application/vnd.openxmlformats-officedocument.wordprocessingml.document',
      detectedBy: 'content-type+extension',
    },
    options: { until: 'S6', profile: 'default', target: 'a', priority: 0 },
    retentionMs: RETENTION,
    maxAttempts: 3,
    batchId: BATCH,
    batchSize: 2,
  });
  const pdf = createJobRecord({
    id: 'job_20261221135500_0badc0df',
    at: AT + 1000,
    input: { filename: 'b.pdf', size: 10, sha256: SHA },
    options: { until: 'S6', profile: 'default', target: 'b', priority: 0 },
    retentionMs: RETENTION,
    maxAttempts: 3,
    batchId: BATCH,
    batchSize: 2,
  });
  assert.notEqual(docx.input.format, pdf.input.format);

  const aggregate = aggregateBatch([docx, pdf]);
  assert.equal(aggregate.status, 'queued');
  assert.equal(aggregate.counts.total, 2);
  assert.deepEqual(
    aggregate.jobs.map((job) => job.target),
    ['a', 'b'],
  );
});
