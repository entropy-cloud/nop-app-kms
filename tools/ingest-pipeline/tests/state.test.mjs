// tests/state.test.mjs — stage legality, reset semantics, persistence round-trip.

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import {
  STAGES, checkOrder, initialState, readState, writeState,
  markRunning, markDone, markFailed, markSkipped, resetDownstream, nextPendingStage, shortStage, StateError,
} from '../src/core/state.mjs';

test('checkOrder: done stage after pending/running/failed is illegal', () => {
  const stages = Object.fromEntries(STAGES.map((s) => [s, { status: 'pending' }]));
  assert.deepEqual(checkOrder(stages), []);
  stages['S1-classify'].status = 'done';
  assert.deepEqual(checkOrder(stages).length, 1, 'S1 done while S0 pending');
  stages['S0-structure-source'].status = 'done';
  stages['S3-split'].status = 'done';
  assert.ok(checkOrder(stages).length >= 1, 'S3 done while S2 pending');
});

test('resetDownstream marks downstream pending with audit note; upstream untouched', () => {
  const st = initialState({ target: 't', source: 's' });
  markDone(st, 'S0-structure-source');
  markDone(st, 'S1-classify');
  markDone(st, 'S2-convert');
  resetDownstream(st, 'S1-classify');
  assert.equal(st.stages['S0-structure-source'].status, 'done');
  assert.equal(st.stages['S1-classify'].status, 'done');
  assert.equal(st.stages['S2-convert'].status, 'pending');
  assert.equal(st.stages['S2-convert']['reset-from'], 'S1-classify->done');
});

test('markRunning resets downstream (rerun semantics)', () => {
  const st = initialState({ target: 't', source: 's' });
  for (const s of STAGES.slice(0, 4)) markDone(st, s);
  markRunning(st, 'S2-convert');
  assert.equal(st.stages['S2-convert'].status, 'running');
  assert.equal(st.stages['S3-split'].status, 'pending');
});

test('write/read round-trip; illegal order refused; bad status refused', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ap-state-'));
  const st = initialState({ target: 't', source: 's' });
  await writeState(dir, st);
  const loaded = await readState(dir);
  assert.equal(loaded.target, 't');
  assert.equal(Object.keys(loaded.stages).length, STAGES.length);

  loaded.stages['S3-split'].status = 'done';
  await assert.rejects(() => writeState(dir, loaded), /illegal stage order/);

  const bad = initialState({ target: 't', source: 's' });
  bad.stages['S0-structure-source'].status = 'bogus';
  await writeState(dir, bad);
  await assert.rejects(() => readState(dir), /bad status/);
});

test('markFailed records first line of error; nextPendingStage walks in order', () => {
  const st = initialState({ target: 't', source: 's' });
  markFailed(st, 'S2-convert', 'line1\nline2');
  assert.equal(st.stages['S2-convert'].error, 'line1');
  assert.equal(nextPendingStage(st), 'S0-structure-source');
  markDone(st, 'S0-structure-source');
  markDone(st, 'S1-classify');
  assert.equal(nextPendingStage(st), 'S2-convert');
});

test('shortStage maps S3/S5 forms to enum names', () => {
  assert.equal(shortStage('S3'), 'S3-split');
  assert.equal(shortStage('S5'), 'S5-fidelity-review');
  assert.equal(shortStage('S3-split'), 'S3-split');
  assert.equal(shortStage('S9'), null);
});

test('source-format and the non-PDF stage plan survive the persistence round-trip', async () => {
  const dir = await mkdtemp(path.join(tmpdir(), 'ap-state-'));
  const st = initialState({ target: 't', source: 's' });
  markDone(st, 'S0-structure-source');
  markSkipped(st, 'S1-classify', 'non-PDF source: structure comes from converted headings');
  markDone(st, 'S2-convert');
  st['source-format'] = 'docx';
  await writeState(dir, st);

  const loaded = await readState(dir);
  assert.equal(loaded['source-format'], 'docx', 'source-format is an ordinary top-level field');
  assert.equal(loaded.stages['S0-structure-source'].status, 'done');
  assert.equal(loaded.stages['S1-classify'].status, 'skipped');
  assert.equal(loaded.stages['S1-classify'].reason, 'non-PDF source: structure comes from converted headings');
  assert.equal(loaded.stages['S2-convert'].status, 'done');
  assert.equal(loaded.stages['S3-split'].status, 'pending');
  assert.deepEqual(checkOrder(loaded.stages), []);
});
