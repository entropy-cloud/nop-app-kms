// tests/governance-feed.test.ts — WI11 proof: the governance feed ingests
// `plan-status.mjs --roadmap <p> --json` payloads into governance-state knowledge
// objects with correct provenance, dedups unchanged payloads (no duplicate object),
// collapses captures inside the merge window (design §7 risk 2), takes the honest
// error path on nonzero exit / malformed JSON (never an empty success), and produces
// objects retrievable through the WI1 store surface (list/get → objectChunk text).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { chmodSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import {
  captureGovernanceState,
  FEED_PRODUCER,
  type FeedEnvelope,
} from '../src/governance-feed.ts';

const PAYLOAD = {
  mode: 'roadmap',
  roadmap: 'docs/roadmaps/sample-roadmap.md',
  done: 1,
  total: 3,
  percent: 33,
  allComplete: false,
  remaining: ['WI2 Second work item (deps: WI1)', 'WI3 Third work item (deps: WI2)'],
};

function tmpDir(t: any, prefix: string): string {
  const dir = mkdtempSync(path.join(tmpdir(), prefix));
  t.after(() => {
    rmSync(dir, { recursive: true, force: true });
  });
  return dir;
}

interface FixtureRepo {
  root: string;
  store: KnowledgeObjectStore;
}

/** tmp repo root with a stub tools/plan-status.mjs whose behavior is scripted per test. */
function fixtureRepo(t: any, stub: string): FixtureRepo {
  const root = tmpDir(t, 'kqs-feed-');
  const toolsDir = path.join(root, 'tools');
  mkdirSync(toolsDir, { recursive: true });
  const stubPath = path.join(toolsDir, 'plan-status.mjs');
  writeFileSync(stubPath, stub);
  chmodSync(stubPath, 0o755);
  mkdirSync(path.join(root, 'docs', 'roadmaps'), { recursive: true });
  writeFileSync(path.join(root, 'docs', 'roadmaps', 'sample-roadmap.md'), '# sample\n');
  const store = new KnowledgeObjectStore(
    path.join(root, '_state', 'ko.sqlite'),
    path.join(root, '_state', 'blobs'),
  );
  t.after(() => {
    store.close();
  });
  return { root, store };
}

const OK_STUB = `#!/usr/bin/env node
process.stdout.write(JSON.stringify(${JSON.stringify(PAYLOAD)}));
`;

const FAIL_STUB = `#!/usr/bin/env node
process.stderr.write('boom: cannot read roadmap');
process.exit(2);
`;

const GARBAGE_STUB = `#!/usr/bin/env node
process.stdout.write('this is not json at all');
`;

function feedObjects(store: KnowledgeObjectStore) {
  return store
    .list({ type: 'governance-state' })
    .filter((o) => o.provenance.producer === FEED_PRODUCER);
}

void test('fixture roadmap JSON ingests into a governance-state object with correct provenance', (t: any) => {
  const { root, store } = fixtureRepo(t, OK_STUB);
  const env = captureGovernanceState({
    store,
    roadmapPath: 'docs/roadmaps/sample-roadmap.md',
    repoRoot: root,
    capturedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(env.ok, true);
  assert.equal(env.minted, 1);
  assert.equal(env.deduped, 0);
  assert.equal(env.skipped, null);
  const objs = feedObjects(store);
  assert.equal(objs.length, 1);
  const obj = objs[0];
  assert.equal(env.objectId, obj.id);
  assert.equal(obj.title, 'governance-state: docs/roadmaps/sample-roadmap.md');
  assert.equal(obj.provenance.producer, FEED_PRODUCER);
  assert.equal(obj.provenance.sourcePath, 'docs/roadmaps/sample-roadmap.md');
  assert.equal(obj.provenance.capturedAt, '2026-12-18T00:00:00.000Z');
  assert.match(obj.provenance.contentHash, /^[0-9a-f]{64}$/);
  assert.deepEqual(JSON.parse(obj.body), PAYLOAD);
  assert.equal(obj.status, 'draft');
});

void test('re-run with unchanged content is deduped — no duplicate object', (t: any) => {
  const { root, store } = fixtureRepo(t, OK_STUB);
  const base = { store, roadmapPath: 'docs/roadmaps/sample-roadmap.md', repoRoot: root };
  const first = captureGovernanceState({ ...base, capturedAt: '2026-12-18T00:00:00.000Z' });
  const second = captureGovernanceState({
    ...base,
    capturedAt: '2026-12-18T00:10:00.000Z', // outside the 5-minute window
    force: true, // ...but prove dedup, not window skip
  });
  assert.equal(first.minted, 1);
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0);
  assert.equal(second.deduped, 1);
  assert.equal(second.objectId, first.objectId);
  assert.equal(feedObjects(store).length, 1);
});

void test('capture inside the merge window is skipped honestly (no spawn, no new object)', (t: any) => {
  const { root, store } = fixtureRepo(t, OK_STUB);
  const base = { store, roadmapPath: 'docs/roadmaps/sample-roadmap.md', repoRoot: root };
  const first = captureGovernanceState({ ...base, capturedAt: '2026-12-18T00:00:00.000Z' });
  const second = captureGovernanceState({ ...base, capturedAt: '2026-12-18T00:02:00.000Z' });
  assert.equal(second.skipped, 'merge-window');
  assert.equal(second.ok, true);
  assert.equal(second.minted, 0);
  assert.equal(second.objectId, undefined);
  assert.equal(feedObjects(store).length, 1);
  assert.notEqual(second.objectId, first.objectId);
});

void test('nonzero plan-status exit yields the honest error path, never empty success', (t: any) => {
  const { root, store } = fixtureRepo(t, FAIL_STUB);
  const env: FeedEnvelope = captureGovernanceState({
    store,
    roadmapPath: 'docs/roadmaps/sample-roadmap.md',
    repoRoot: root,
    capturedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(env.ok, false);
  assert.ok(env.error);
  assert.equal(env.error.kind, 'nonzero-exit');
  assert.equal(env.error.exitCode, 2);
  assert.match(env.error.message, /exited 2/);
  const objs = feedObjects(store);
  assert.equal(objs.length, 1); // error recorded as an object, queryable
  assert.match(objs[0].title, /capture-error/);
  assert.match(objs[0].body, /boom: cannot read roadmap/);
  // repeated identical failure dedups — no error storm
  const again = captureGovernanceState({
    store,
    roadmapPath: 'docs/roadmaps/sample-roadmap.md',
    repoRoot: root,
    capturedAt: '2026-12-18T00:10:00.000Z',
  });
  assert.equal(again.ok, false);
  assert.equal(again.minted, 0);
  assert.equal(again.deduped, 1);
  assert.equal(feedObjects(store).length, 1);
});

void test('malformed JSON yields the unparseable-json error path', (t: any) => {
  const { root, store } = fixtureRepo(t, GARBAGE_STUB);
  const env = captureGovernanceState({
    store,
    roadmapPath: 'docs/roadmaps/sample-roadmap.md',
    repoRoot: root,
    capturedAt: '2026-12-18T00:00:00.000Z',
  });
  assert.equal(env.ok, false);
  assert.equal(env.error?.kind, 'unparseable-json');
  assert.equal(feedObjects(store).length, 1);
  assert.equal(feedObjects(store)[0].title.includes('capture-error'), true);
});

void test('captured object is retrievable through the existing WI1 surface (get + chunk adapter)', async (t: any) => {
  const { root, store } = fixtureRepo(t, OK_STUB);
  const env = captureGovernanceState({
    store,
    roadmapPath: 'docs/roadmaps/sample-roadmap.md',
    repoRoot: root,
    capturedAt: '2026-12-18T00:00:00.000Z',
  });
  const fetched = store.get(env.objectId!);
  assert.ok(fetched);
  assert.equal(fetched.type, 'governance-state');
  const { objectChunk } = await import('../src/knowledge-objects.ts');
  const chunk = objectChunk(fetched);
  assert.match(chunk.text, /WI2 Second work item/);
});
