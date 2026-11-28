// tests/state.test.mjs — state writer/reader round-trip and compile-key derivation.

import assert from 'node:assert/strict';
import { mkdtemp, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import {
  createPageRecord,
  emptyWikiState,
  expectedCompileKey,
  readWikiState,
  writeWikiState,
} from '../lib/state.mjs';

test('expectedCompileKey is deterministic and sensitive to the source kernel', () => {
  const kernel = '1'.repeat(64);
  assert.equal(expectedCompileKey(kernel), expectedCompileKey(kernel));
  assert.match(expectedCompileKey(kernel), /^[0-9a-f]{64}$/);
  assert.notEqual(expectedCompileKey(kernel), expectedCompileKey('2'.repeat(64)));
});

test('writeWikiState -> readWikiState round-trips without drift', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wg-state-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = emptyWikiState('1'.repeat(64));
  state.pages.push(createPageRecord({
    path: 'pages/a.md',
    inputs: ['pdf-page-1'],
    fingerprints: { 'pdf-page-1': 'a'.repeat(64) },
    pageVersion: 3,
    completedBy: 'operator',
    completedRunId: 'run-9',
    trust: 'published',
  }));
  await writeWikiState(dir, state);
  assert.deepEqual(await readWikiState(dir), state);
  const raw = await readFile(path.join(dir, 'wiki-state.yaml'), 'utf8');
  assert.match(raw, /^version: 1\n/);
  assert.ok(raw.includes('trust: published'));
});

test('writeWikiState rejects a schema-invalid state before writing', async (t) => {
  const dir = await mkdtemp(path.join(tmpdir(), 'wg-state-invalid-'));
  t.after(() => rm(dir, { recursive: true, force: true }));
  const state = emptyWikiState('1'.repeat(64));
  state.pages.push(createPageRecord({ path: 'pages/a.md', trust: 'maybe' }));
  await assert.rejects(() => writeWikiState(dir, state), /trust/);
  await assert.rejects(() => readWikiState(dir), /ENOENT/);
});
