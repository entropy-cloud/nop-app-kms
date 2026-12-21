// tests/log.test.mjs — JSON lines on stderr, level filtering, key/value
// redaction and daily file append.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, readFileSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';

import { createLogger } from '../src/log.mjs';

const FIXED = Date.parse('2026-12-21T10:00:00.000Z');

function capture() {
  const chunks = [];
  return {
    chunks,
    write(text) {
      chunks.push(String(text));
    },
    text() {
      return chunks.join('');
    },
    lines() {
      return this.text()
        .split('\n')
        .filter(Boolean)
        .map((line) => JSON.parse(line));
    },
  };
}

test('one JSON object per line with the required keys', () => {
  const stderr = capture();
  const logger = createLogger({ level: 'debug', stderr, now: () => FIXED });
  logger.info({ event: 'unit.test', detail: 'x' });

  assert.equal(stderr.text().endsWith('\n'), true);
  assert.equal(stderr.text().split('\n').filter(Boolean).length, 1);
  const [line] = stderr.lines();
  for (const key of ['ts', 'level', 'service', 'version', 'event']) {
    assert.ok(Object.hasOwn(line, key), `missing ${key}`);
  }
  assert.equal(line.ts, '2026-12-21T10:00:00.000Z');
  assert.equal(line.level, 'info');
  assert.equal(line.service, 'pdf-pipeline');
  assert.equal(line.event, 'unit.test');
  assert.equal(line.detail, 'x');
});

test('the event helper writes an event-named info line', () => {
  const stderr = capture();
  const logger = createLogger({ stderr, now: () => FIXED });
  logger.event('server.started', { port: 1234 });
  const [line] = stderr.lines();
  assert.equal(line.event, 'server.started');
  assert.equal(line.level, 'info');
  assert.equal(line.port, 1234);
});

test('level filtering follows debug < info < warn < error', () => {
  const stderr = capture();
  const logger = createLogger({ level: 'warn', stderr, now: () => FIXED });
  logger.debug({ event: 'a' });
  logger.info({ event: 'b' });
  logger.warn({ event: 'c' });
  logger.error({ event: 'd' });
  assert.deepEqual(
    stderr.lines().map((line) => line.event),
    ['c', 'd'],
  );
});

test('secret values are redacted everywhere', () => {
  const stderr = capture();
  const logger = createLogger({
    level: 'debug',
    stderr,
    now: () => FIXED,
    secrets: ['tok_abc'],
  });
  logger.info({
    event: 'secret.value',
    note: 'prefix tok_abc suffix',
    list: ['tok_abc', 'keep'],
    nested: { deep: 'tok_abc' },
  });
  const [line] = stderr.lines();
  assert.equal(line.note, 'prefix [redacted] suffix');
  assert.deepEqual(line.list, ['[redacted]', 'keep']);
  assert.equal(line.nested.deep, '[redacted]');
});

test('secret keys are redacted at any depth', () => {
  const stderr = capture();
  const logger = createLogger({ level: 'debug', stderr, now: () => FIXED });
  logger.info({
    event: 'secret.key',
    authorization: 'Bearer abc',
    apiToken: 'xyz',
    password: 'p',
    safe: 'ok',
    nested: { clientSecret: 's', keep: 1 },
  });
  const [line] = stderr.lines();
  assert.equal(line.authorization, '[redacted]');
  assert.equal(line.apiToken, '[redacted]');
  assert.equal(line.password, '[redacted]');
  assert.equal(line.safe, 'ok');
  assert.equal(line.nested.clientSecret, '[redacted]');
  assert.equal(line.nested.keep, 1);
});

test('daily file is appended across logger instances', (t) => {
  const dir = mkdtempSync(path.join(tmpdir(), 'pdf-pipeline-log-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));

  const first = createLogger({ dir, stderr: capture(), now: () => FIXED });
  first.info({ event: 'a' });
  first.warn({ event: 'b' });

  const second = createLogger({ dir, stderr: capture(), now: () => FIXED + 1000 });
  second.error({ event: 'c' });

  const file = path.join(dir, 'pdf-pipeline.log-2026-12-21');
  const lines = readFileSync(file, 'utf8')
    .split('\n')
    .filter(Boolean)
    .map((line) => JSON.parse(line));
  assert.deepEqual(
    lines.map((line) => line.event),
    ['a', 'b', 'c'],
  );
  assert.deepEqual(
    lines.map((line) => line.level),
    ['info', 'warn', 'error'],
  );
});
