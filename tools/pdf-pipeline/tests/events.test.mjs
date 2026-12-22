// tests/events.test.mjs — the event-trail reader: snapshot vs follow, line
// validation, partial-line buffering, ENOENT tolerance, terminal end, and the
// exact SSE projection.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { appendFile, mkdtemp, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';

import {
  SSE_END_FRAME,
  SSE_HEARTBEAT_FRAME,
  SSE_TIMEOUT_FRAME,
  formatNdjson,
  formatSse,
  isTerminalEvent,
  parseEventLine,
  readEvents,
} from '../src/events.mjs';

const AT = Date.parse('2026-12-22T09:00:00.000Z');
const JOB = 'job_20261222090000_ab12cd34';
const OTHER = 'job_20261222090000_ffffffff';

const event = (seq, overrides = {}) => ({
  seq,
  ts: new Date(AT + seq).toISOString(),
  type: 'job.created',
  jobId: JOB,
  data: {},
  ...overrides,
});
const line = (value) => `${JSON.stringify(value)}\n`;

async function root(t) {
  const dir = await mkdtemp(path.join(tmpdir(), 'pdf-pipeline-events-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  return dir;
}

async function collect(iterator) {
  const seen = [];
  for await (const value of iterator) seen.push(value);
  return seen;
}

function warningLog() {
  const warnings = [];
  return { warnings, log: { warn: (entry) => warnings.push(entry) } };
}

test('snapshot: the default since=-1 includes seq 0; an explicit since is exclusive', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  await writeFile(eventPath, line(event(0)) + line(event(1)) + line(event(2)));

  assert.deepEqual(
    (await collect(readEvents(eventPath))).map((entry) => entry.seq),
    [0, 1, 2],
  );
  assert.deepEqual(
    (await collect(readEvents(eventPath, { since: 0 }))).map((entry) => entry.seq),
    [1, 2],
  );
  assert.deepEqual(
    (await collect(readEvents(eventPath, { since: 2 }))).map((entry) => entry.seq),
    [],
  );
  await assert.rejects(collect(readEvents(eventPath, { since: -2 })), TypeError);
});

test('snapshot: a file without events or a missing file yields nothing', async (t) => {
  const dir = await root(t);
  const missing = path.join(dir, 'missing.jsonl');
  assert.deepEqual(await collect(readEvents(missing)), []);
  const empty = path.join(dir, 'empty.jsonl');
  await writeFile(empty, '');
  assert.deepEqual(await collect(readEvents(empty)), []);
});

test('snapshot: a final line without a trailing newline is a complete event', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  await writeFile(eventPath, line(event(0)) + JSON.stringify(event(1)));
  assert.deepEqual(
    (await collect(readEvents(eventPath))).map((entry) => entry.seq),
    [0, 1],
  );
});

test('malformed, mismatched and out-of-shape lines are skipped with a warning', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  const lines = [
    line(event(0)),
    'not json\n',
    line(event(1, { ts: '2026-12-22 09:00:00' })),
    line(event(2, { seq: -1 })),
    line(event(3, { type: '' })),
    line(event(4, { jobId: '' })),
    line(event(5, { jobId: OTHER })),
    `${JSON.stringify([1, 2, 3])}\n`,
    line(event(6)),
  ];
  await writeFile(eventPath, lines.join(''));
  const { warnings, log } = warningLog();
  const seen = await collect(readEvents(eventPath, { jobId: JOB, log }));
  assert.deepEqual(seen.map((entry) => entry.seq), [0, 6]);
  assert.equal(warnings.length, 7);
  assert.ok(warnings.every((entry) => entry.event === 'events.line-skipped'));
  assert.ok(warnings.some((entry) => entry.reason === 'job-id-mismatch'));
});

test('parseEventLine projects exactly {seq,ts,type,jobId,data}', () => {
  const outcome = parseEventLine(
    JSON.stringify({ ...event(3), extra: 'dropped' }),
    { jobId: JOB },
  );
  assert.deepEqual(Object.keys(outcome.event).sort(), ['data', 'jobId', 'seq', 'ts', 'type']);
  assert.equal(outcome.event.extra, undefined);
  const missingData = parseEventLine(JSON.stringify({ seq: 0, ts: event(0).ts, type: 'x', jobId: JOB }));
  assert.equal(missingData.event.data, null);
});

test('follow: a partial trailing line is buffered until its newline arrives', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  const first = JSON.stringify(event(0));
  const second = JSON.stringify(event(1));
  await writeFile(eventPath, `${first}\n${second.slice(0, 12)}`);

  let tick = 0;
  const sleep = async () => {
    tick += 1;
    if (tick === 1) await appendFile(eventPath, `${second.slice(12)}\n`);
  };
  const seen = [];
  for await (const entry of readEvents(eventPath, { final: false, sleep })) {
    seen.push(entry.seq);
    if (seen.length === 2) break;
  }
  assert.deepEqual(seen, [0, 1]);
});

test('follow: ENOENT keeps polling and later observes an appended line', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  let tick = 0;
  const sleep = async () => {
    tick += 1;
    if (tick === 2) await writeFile(eventPath, line(event(0)));
  };
  const seen = [];
  for await (const entry of readEvents(eventPath, { final: false, sleep })) {
    seen.push(entry.seq);
    break;
  }
  assert.deepEqual(seen, [0]);
  assert.equal(tick, 2);
});

test('follow: a terminal event ends the generator', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  await writeFile(eventPath, line(event(0)) + line(event(1, { type: 'job.succeeded' })));
  const seen = await collect(readEvents(eventPath, { final: false, sleep: async () => {} }));
  assert.deepEqual(seen.map((entry) => entry.seq), [0, 1]);
});

test('follow: onPoll runs once per poll and "end" stops the generator', async (t) => {
  const dir = await root(t);
  const eventPath = path.join(dir, 'events.jsonl');
  await writeFile(eventPath, line(event(0)));
  let polls = 0;
  const seen = await collect(
    readEvents(eventPath, {
      final: false,
      sleep: async () => {},
      onPoll: () => {
        polls += 1;
        return polls >= 2 ? 'end' : null;
      },
    }),
  );
  assert.deepEqual(seen.map((entry) => entry.seq), [0]);
  assert.equal(polls, 2);
});

test('SSE: formatSse is the exact id/event/data frame; terminal types are closed', () => {
  const entry = event(7, { type: 'job.started', data: { attempt: 1 } });
  assert.equal(
    formatSse(entry),
    `id: 7\nevent: job.started\ndata: ${JSON.stringify(entry)}\n\n`,
  );
  assert.equal(formatNdjson(entry), `${JSON.stringify(entry)}\n`);
  for (const type of ['job.succeeded', 'job.failed', 'job.cancelled', 'job.expired']) {
    assert.equal(isTerminalEvent(type), true, type);
  }
  for (const type of ['job.created', 'job.started', 'job.retried', 'end']) {
    assert.equal(isTerminalEvent(type), false, type);
  }
  assert.equal(SSE_HEARTBEAT_FRAME, ': heartbeat\n\n');
  assert.equal(SSE_END_FRAME, 'event: end\ndata: {"reason":"terminal"}\n\n');
  assert.equal(SSE_TIMEOUT_FRAME, 'event: timeout\ndata: {"reason":"timeout"}\n\n');
});
