// tests/producers.test.ts — WI2 proof: the four producer adapters mint objects with
// correct type/title/provenance through the WI1 write path, re-capture over identical
// fixtures yields zero minted with deduped observable via put() created=false, missing
// external roots produce honest skipped envelopes, and malformed frontmatter is a
// rejected capture (not a silent fallback).

import { test } from 'node:test';
import assert from 'node:assert/strict';
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { sha256Hex } from '../src/blobs.ts';
import { KnowledgeObjectStore } from '../src/knowledge-objects.ts';
import {
  captureBatch,
  parseFrontmatter,
  resolveSourceRoot,
  resolveTitle,
  type CaptureEnvelope,
} from '../src/producers.ts';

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
  dbPath: string;
}

function fixtureRepo(t: any): FixtureRepo {
  const root = tmpDir(t, 'kqs-prod-');
  const dbPath = path.join(root, '_state', 'ko.sqlite');
  const store = new KnowledgeObjectStore(dbPath, path.join(root, '_state', 'blobs'));
  t.after(() => {
    store.close();
  });
  return { root, store, dbPath };
}

const PLAN_MD = `---
status: active
mission: demo
work-item: M1-WI2
verify: [test]
---

# 2026-01-01-demo-plan Demo Plan

- [ ] (Add) something
`;

const ROADMAP_MD = `---
audit-rounds: 0
---

# Demo Roadmap

## Work Item Status

### M1 — First Milestone

- [x] WI1 Already done (deps: none)
- [ ] WI2 Not yet done (deps: WI1)

### M2 — Second Milestone

- [ ] WI3 Later (deps: WI2)
`;

function writeFixtureTree(root: string): void {
  const planDir = path.join(root, 'docs', 'plans', 'demo');
  mkdirSync(planDir, { recursive: true });
  writeFileSync(path.join(planDir, '2026-01-01-demo-plan.md'), PLAN_MD);
  const roadmapsDir = path.join(root, 'docs', 'roadmaps');
  mkdirSync(roadmapsDir, { recursive: true });
  writeFileSync(path.join(roadmapsDir, 'demo-roadmap.md'), ROADMAP_MD);
  const trDir = path.join(root, 'test-results');
  mkdirSync(trDir, { recursive: true });
  writeFileSync(path.join(trDir, 'scenarios-latest.json'), '{"ok": true}\n');
  const decDir = path.join(root, 'docs', 'decisions');
  mkdirSync(decDir, { recursive: true });
  writeFileSync(path.join(decDir, 'adr-001-use-blobs.md'), '# ADR 001: use blob store\n');
  const reqDir = path.join(root, 'external', 'requirements');
  mkdirSync(reqDir, { recursive: true });
  writeFileSync(path.join(reqDir, 'r-1.md'), '---\ntitle: 需求 R-1：示例\n---\n\n正文\n');
}

const CAPTURED_AT = '2026-12-18T00:00:00.000Z';

function capture(root: string, store: KnowledgeObjectStore, source: any): CaptureEnvelope {
  return captureBatch(source, {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'external', 'requirements'),
    capturedAt: CAPTURED_AT,
  });
}

void test('capture mints all four families with correct types, titles, provenance', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  const env = capture(root, store, 'all');
  assert.equal(env.capturedAt, CAPTURED_AT);
  assert.equal(env.skipped.length, 0);
  const types = Object.groupBy(env.objects, (o) => o.type);
  // 1 plan, 3 workitems, 1 governance-state, 1 test-result, 1 decision, 1 requirement
  assert.equal(types.plan!.length, 1);
  assert.equal(types.workitem!.length, 3);
  assert.equal(types['governance-state']!.length, 1);
  assert.equal(types['test-result']!.length, 1);
  assert.equal(types.decision!.length, 1);
  assert.equal(types.requirement!.length, 1);
  assert.equal(env.minted, 8);
  assert.equal(env.deduped, 0);

  // titles
  const plan = store.list({ type: 'plan' })[0];
  assert.equal(plan.title, '2026-01-01-demo-plan Demo Plan');
  const wi = store.list({ type: 'workitem' }).map((o) => o.title);
  assert.ok(wi.includes('WI2 Not yet done'));
  const gov = store.list({ type: 'governance-state' })[0];
  assert.equal(gov.title, 'governance-state: docs/roadmaps/demo-roadmap.md');

  // provenance: real path, sha256 of file bytes, shared capturedAt, producer prefix
  const roadmapFile = path.join(root, 'docs', 'roadmaps', 'demo-roadmap.md');
  const wi2Obj = store.list({ type: 'workitem' }).find((o) => o.title.startsWith('WI2'))!;
  assert.equal(wi2Obj.provenance.sourcePath, 'docs/roadmaps/demo-roadmap.md');
  assert.equal(wi2Obj.provenance.contentHash, sha256Hex('- [ ] WI2 Not yet done (deps: WI1)'));
  assert.equal(wi2Obj.provenance.capturedAt, CAPTURED_AT);
  assert.match(wi2Obj.provenance.producer, /^wi2-adapter\//);
  const planBytes = PLAN_MD;
  assert.equal(plan.provenance.contentHash, sha256Hex(planBytes));
  assert.equal(plan.provenance.producer, 'wi2-adapter/plans');
  assert.match(plan.provenance.sourcePath, /^docs\/plans\/demo\/2026-01-01-demo-plan\.md$/);
  const govBody = gov.body;
  assert.ok(govBody.includes('- [x] WI1 Already done (deps: none)'));
  assert.ok(govBody.includes('- [ ] WI3 Later (deps: WI2)'));
  assert.ok(!govBody.includes(CAPTURED_AT), 'derived bodies carry state only, no timestamps');
});

void test('re-capture over identical fixtures mints zero and deduped comes from put created=false', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  const first = capture(root, store, 'all');
  assert.equal(first.minted, 8);
  const second = capture(root, store, 'all');
  assert.equal(second.minted, 0);
  assert.equal(second.deduped, first.minted);
  assert.ok(second.objects.every((o) => !o.created));
  // ids identical across runs
  assert.deepEqual(second.objects.map((o) => o.id).sort(), first.objects.map((o) => o.id).sort());
  // observable at the write path: putting the same artifact again returns created=false
  const again = store.put({
    type: 'decision',
    title: 'ADR 001: use blob store',
    status: 'draft',
    provenance: {
      sourcePath: 'docs/decisions/adr-001-use-blobs.md',
      contentHash: sha256Hex('# ADR 001: use blob store\n'),
      capturedAt: CAPTURED_AT,
      producer: 'wi2-adapter/decisions',
    },
    body: '# ADR 001: use blob store\n',
  });
  assert.equal(again.created, false);
});

void test('missing external roots produce the honest skipped envelope', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  rmSync(path.join(root, 'external'), { recursive: true, force: true });
  const env = capture(root, store, 'all');
  const reqSkip = env.skipped.find((s) => s.source === 'requirement');
  assert.ok(reqSkip);
  assert.equal(reqSkip.reason, 'source-root-absent');
  // nothing was faked: no requirement objects minted
  assert.equal(store.list({ type: 'requirement' }).length, 0);
  // single missing family → everything skipped
  const only = captureBatch('decisions', {
    store,
    repoRoot: root,
    decisionsRoot: path.join(root, 'no-such-dir'),
    capturedAt: CAPTURED_AT,
  });
  assert.equal(only.minted, 0);
  assert.equal(only.deduped, 0);
  assert.equal(only.skipped.length, 1);
  assert.equal(only.skipped[0].reason, 'source-root-absent');
});

void test('requirement adapter mints from an existing external root', (t) => {
  const { root, store } = fixtureRepo(t);
  const reqRoot = path.join(root, 'external', 'requirements');
  mkdirSync(reqRoot, { recursive: true });
  writeFileSync(
    path.join(reqRoot, 'r-1.md'),
    '---\ntitle: 需求 R-1：示例\n---\n\n# 需求 R-1：示例\n\n正文\n',
  );
  const env = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: reqRoot,
    capturedAt: CAPTURED_AT,
  });
  assert.equal(env.minted, 1);
  assert.equal(env.skipped.length, 0);
  const obj = store.list({ type: 'requirement' })[0];
  assert.equal(obj.title, '需求 R-1：示例');
  assert.equal(obj.provenance.producer, 'wi2-adapter/requirement');
  assert.equal(obj.provenance.sourcePath, 'external/requirements/r-1.md'); // inside repoRoot → relative
  assert.equal(obj.body, '---\ntitle: 需求 R-1：示例\n---\n\n# 需求 R-1：示例\n\n正文\n');
});

void test('malformed frontmatter is a rejected capture, not a silent fallback', (t) => {
  const { root, store } = fixtureRepo(t);
  const planDir = path.join(root, 'docs', 'plans', 'bad');
  mkdirSync(planDir, { recursive: true });
  writeFileSync(
    path.join(planDir, '2026-01-01-bad-plan.md'),
    '---\nstatus: active\nno closing fence\n',
  );
  assert.throws(
    () => captureBatch('plans', { store, repoRoot: root, capturedAt: CAPTURED_AT }),
    /malformed frontmatter/,
  );
  writeFileSync(path.join(planDir, '2026-01-01-bad-plan.md'), '---\nnot-a-key-value\n---\n\n# x\n');
  assert.throws(
    () => captureBatch('plans', { store, repoRoot: root, capturedAt: CAPTURED_AT }),
    /malformed frontmatter/,
  );
});

void test('unknown source family is rejected', (t) => {
  const { root, store } = fixtureRepo(t);
  assert.throws(
    () => captureBatch('no-such-family' as any, { store, repoRoot: root }),
    /unknown source/,
  );
});

void test('parseFrontmatter and resolveSourceRoot basics', (t) => {
  const fm = parseFrontmatter('---\nstatus: active\nverify: [test]\n---\n\nbody', 'p.md');
  assert.deepEqual(fm!.data, { status: 'active', verify: '[test]' });
  assert.equal(fm!.body, 'body');
  assert.equal(parseFrontmatter('no fence here', 'p.md'), null);
  const { root, store } = fixtureRepo(t);
  const opts = { store, repoRoot: root, decisionsRoot: '/tmp/dec' };
  assert.equal(resolveSourceRoot('decisions', opts), '/tmp/dec');
  assert.equal(resolveSourceRoot('test-results', opts), path.join(root, 'test-results'));
  assert.equal(resolveSourceRoot('plans', opts), root);
});

// ---- WI7 producer enrichment (plan/workitem vfs: resource-path anchors) --------

void test('WI7 enrichment: minted plan/workitem objects carry exactly one vfs: resource-path anchor', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  const env = capture(root, store, 'all');
  assert.equal(env.minted, 8);
  const plan = store.list({ type: 'plan' })[0];
  assert.deepEqual(plan.anchors, [
    {
      kind: 'resource-path',
      ref: 'vfs:docs/plans/demo/2026-01-01-demo-plan.md',
      confidence: 'heuristic',
    },
  ]);
  for (const wi of store.list({ type: 'workitem' })) {
    assert.deepEqual(wi.anchors, [
      { kind: 'resource-path', ref: 'vfs:docs/roadmaps/demo-roadmap.md', confidence: 'heuristic' },
    ]);
  }
  // requirement capture keeps anchors empty when the source provides none
  assert.deepEqual(store.list({ type: 'requirement' })[0].anchors, []);
  // governance-state is not part of the enrichment scope
  assert.deepEqual(store.list({ type: 'governance-state' })[0].anchors, []);
});

void test('WI7 enrichment regression gate: re-capture preserves dedup identity, anchors land via the additive path', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  const first = capture(root, store, 'all');
  const planBefore = store.list({ type: 'plan' })[0];
  const second = capture(root, store, 'all');
  // identity untouched: canonicalIdentity excludes anchors — same ids, zero minted
  assert.equal(second.minted, 0);
  assert.equal(second.deduped, first.minted);
  assert.deepEqual(second.objects.map((o) => o.id).sort(), first.objects.map((o) => o.id).sort());
  const planAfter = store.list({ type: 'plan' })[0];
  assert.equal(planAfter.id, planBefore.id);
  assert.equal(planAfter.anchors.length, 1); // exactly one, not duplicated
});

void test('WI7 enrichment: pre-enrichment stored rows gain anchors via addAnchor without minting new ids', (t) => {
  const { root, store } = fixtureRepo(t);
  writeFixtureTree(root);
  const planFile = path.join(root, 'docs', 'plans', 'demo', '2026-01-01-demo-plan.md');
  const bytes = readFileSync(planFile);
  const text = bytes.toString('utf8');
  // simulate a row stored BEFORE enrichment existed: same canonical identity, no anchors
  const seeded = store.put({
    type: 'plan',
    title: resolveTitle(text, parseFrontmatter(text, planFile), planFile),
    status: 'draft',
    provenance: {
      sourcePath: 'docs/plans/demo/2026-01-01-demo-plan.md',
      contentHash: sha256Hex(bytes),
      capturedAt: CAPTURED_AT,
      producer: 'wi2-adapter/plans',
    },
    body: text,
  });
  assert.deepEqual(seeded.object.anchors, []);
  const env = capture(root, store, 'plans');
  // the plan dedupes to the SAME id (roadmap family still mints its own 4 objects)
  assert.equal(env.minted, 4);
  assert.equal(env.objects.find((o) => o.type === 'plan')!.created, false);
  const enriched = store.list({ type: 'plan' })[0];
  assert.equal(enriched.id, seeded.object.id);
  assert.deepEqual(enriched.anchors, [
    {
      kind: 'resource-path',
      ref: 'vfs:docs/plans/demo/2026-01-01-demo-plan.md',
      confidence: 'heuristic',
    },
  ]);
});
