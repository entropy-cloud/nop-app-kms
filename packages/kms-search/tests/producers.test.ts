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

// ---- T1 logical-key sidecar (requirements-traceability design §2.2(3)) ----

const reqMd = (name: string): string => `---\ntitle: 需求 T1：${name}\n---\n\n正文\n`;

function writeReq(root: string, name: string, body?: string): string {
  const reqDir = path.join(root, 'req-root');
  mkdirSync(reqDir, { recursive: true });
  const file = path.join(reqDir, name);
  writeFileSync(file, body ?? reqMd(name));
  return file;
}

function captureReq(root: string, store: KnowledgeObjectStore): CaptureEnvelope {
  return captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: CAPTURED_AT,
  });
}

void test('requirement sidecar three states: absent → null key, valid → key set, always draft', (t) => {
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'a-no-sidecar.md');
  writeReq(root, 'b-with-sidecar.md');
  writeFileSync(path.join(root, 'req-root', 'b-with-sidecar.requirement.json'), '{"logicalKey":"acme:r-b"}');
  const env = captureReq(root, store);
  assert.equal(env.skipped.length, 0);
  const noKey = env.objects.find((o) => o.title.includes('a-no-sidecar'))!;
  const keyed = env.objects.find((o) => o.title.includes('b-with-sidecar'))!;
  assert.equal(store.get(noKey.id)!.logicalKey, undefined);
  assert.equal(store.get(keyed.id)!.logicalKey, 'acme:r-b');
  // adapter writes honest drafts; accepted comes only from human governance
  assert.equal(store.get(keyed.id)!.status, 'draft');
});

void test('invalid sidecars skip the document with the closed reasons; the batch continues', (t) => {
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'good.md');
  writeFileSync(path.join(root, 'req-root', 'good.requirement.json'), '{"logicalKey":"acme:good"}');
  writeReq(root, 'bad-json.md');
  writeFileSync(path.join(root, 'req-root', 'bad-json.requirement.json'), '{nope');
  writeReq(root, 'extra-keys.md');
  writeFileSync(
    path.join(root, 'req-root', 'extra-keys.requirement.json'),
    '{"logicalKey":"acme:x","note":"hi"}',
  );
  writeReq(root, 'bad-syntax.md');
  writeFileSync(path.join(root, 'req-root', 'bad-syntax.requirement.json'), '{"logicalKey":"ACME:x"}');
  const env = captureReq(root, store);
  const reasons = Object.fromEntries(env.skipped.map((s) => [path.basename(s.path!), s.reason]));
  assert.deepEqual(reasons, {
    'bad-json.md': 'invalid-logical-key-sidecar',
    'extra-keys.md': 'invalid-logical-key-sidecar',
    'bad-syntax.md': 'invalid-logical-key',
  });
  // the healthy document still landed
  assert.equal(env.objects.length, 1);
  assert.equal(env.objects[0].title.includes('good'), true);
});

void test('sidecar key conflicting with a stored immutable key skips with logical-key-immutable', (t) => {
  const { root, store } = fixtureRepo(t);
  const file = writeReq(root, 'same.md');
  writeFileSync(path.join(root, 'req-root', 'same.requirement.json'), '{"logicalKey":"acme:same"}');
  // first capture stores the sidecar key
  const first = captureReq(root, store);
  assert.equal(first.skipped.length, 0);
  assert.equal(first.objects[0].created, true);
  assert.equal(store.get(first.objects[0].id)!.logicalKey, 'acme:same');
  // content unchanged; the sidecar now declares a DIFFERENT key — same ko id, rejected
  writeFileSync(path.join(root, 'req-root', 'same.requirement.json'), '{"logicalKey":"acme:other"}');
  const second = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-18T01:00:00.000Z',
  });
  assert.equal(second.skipped.length, 1);
  assert.equal(second.skipped[0].reason, 'logical-key-immutable');
  assert.equal(second.skipped[0].path, file);
  assert.equal(store.get(first.objects[0].id)!.logicalKey, 'acme:same', 'stored key untouched');
});

void test('supersedes chain: written only onto a unique accepted head; idempotent re-ingest adds none', (t) => {
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'v1.md');
  writeFileSync(path.join(root, 'req-root', 'v1.requirement.json'), '{"logicalKey":"acme:chain"}');
  const v1 = captureReq(root, store).objects[0];
  // draft only → no accepted head → no link
  assert.equal(store.list({ linkTarget: v1.id }).length, 0);
  // human governance accepts v1 (the only accepted path)
  store.setStatus(v1.id, 'accepted');
  writeReq(root, 'v2.md', reqMd('v2').replace('正文', '正文 v2'));
  writeFileSync(path.join(root, 'req-root', 'v2.requirement.json'), '{"logicalKey":"acme:chain"}');
  const v2 = captureReq(root, store).objects.find((o) => o.id !== v1.id)!;
  const links = store.get(v2.id)!.links;
  assert.equal(links.length, 1);
  assert.equal(links[0].type, 'supersedes');
  assert.equal(links[0].to, v1.id);
  // two accepted heads for the key → no unique vertex → no further link
  writeReq(root, 'v3.md', reqMd('v3').replace('正文', '正文 v3'));
  writeFileSync(path.join(root, 'req-root', 'v3.requirement.json'), '{"logicalKey":"acme:chain"}');
  store.setStatus(v2.id, 'accepted');
  const v3 = captureReq(root, store).objects.find((o) => o.id !== v1.id && o.id !== v2.id)!;
  assert.deepEqual(store.get(v3.id)!.links, []);
  // idempotent re-ingest of v2: dedup hit, no additional links
  const again = captureReq(root, store);
  const v2Ref = again.objects.find((o) => o.id === v2.id)!;
  assert.equal(v2Ref.created, false);
  assert.equal(store.get(v2.id)!.links.length, 1);
});

// ---- T2 test-result-v1 normalization (requirements-traceability design §5.2) ----

import {
  TEST_RESULT_FORMAT,
  TEST_RESULT_OUTCOMES,
  canonicalJson,
  deriveTestResultOutcome,
  parseTestResultV1,
} from '../src/producers.ts';

const JSON_PASSED = JSON.stringify({
  stats: { tests: 3, passed: 3, failed: 0, skipped: 0 },
  acs: ['acme:ac-2', 'acme:ac-1', 'acme:ac-2'],
});
const JSON_FAILED = JSON.stringify({ stats: { tests: 2, passed: 1, failed: 1, skipped: 0 } });
const FREE_TEXT = 'PASS 3 tests\nmanually verified by reading the output\n';

function writeTestResult(root: string, name: string, content: string): string {
  const dir = path.join(root, 'test-results');
  mkdirSync(dir, { recursive: true });
  const file = path.join(dir, name);
  writeFileSync(file, content);
  return file;
}

function captureTests(root: string, store: KnowledgeObjectStore): CaptureEnvelope {
  return captureBatch('test-results', {
    store,
    repoRoot: root,
    capturedAt: CAPTURED_AT,
  });
}

void test('T2: outcome recognition accepts only machine-readable report shapes, everything else is unknown', (t) => {
  assert.deepEqual(deriveTestResultOutcome('r.json', Buffer.from(JSON_PASSED)), {
    outcome: 'passed',
    acs: ['acme:ac-1', 'acme:ac-2'], // deduped, UTF-8 sorted
  });
  assert.equal(deriveTestResultOutcome('r.json', Buffer.from(JSON_FAILED)).outcome, 'failed');
  assert.equal(
    deriveTestResultOutcome('r.tap', Buffer.from('TAP version 14\nok 1 a test\n')).outcome,
    'passed',
  );
  assert.equal(
    deriveTestResultOutcome('r.tap', Buffer.from('TAP version 14\nnot ok 1 a test\n')).outcome,
    'failed',
  );
  // free text / unparseable JSON / unknown shapes: explicitly unknown, never guessed
  assert.deepEqual(deriveTestResultOutcome('log.txt', Buffer.from(FREE_TEXT)), {
    outcome: 'unknown',
    acs: [],
  });
  assert.equal(deriveTestResultOutcome('r.json', Buffer.from('{nope')).outcome, 'unknown');
  assert.equal(
    deriveTestResultOutcome('r.json', Buffer.from('{"ok": true}\n')).outcome,
    'unknown',
  );
  // acs declared as anything but string[] stays [] — never guessed
  assert.deepEqual(deriveTestResultOutcome('r.json', Buffer.from('{"outcome":"failed","acs":"x"}')), {
    outcome: 'failed',
    acs: [],
  });
  // the closed set is the contract
  assert.deepEqual([...TEST_RESULT_OUTCOMES], ['passed', 'failed', 'skipped', 'unknown']);
});

void test('T2: captureTestResults mints normalized v1 objects — closed body, raw-byte evidence, accepted, deterministic identity', (t) => {
  const { root, store } = fixtureRepo(t);
  writeTestResult(root, 'unit.json', JSON_PASSED);
  writeTestResult(root, 'e2e.log', FREE_TEXT);
  const env = captureTests(root, store);
  assert.equal(env.objects.length, 2);

  const unit = store.list({ type: 'test-result' }).find((o) => o.title.includes('unit.json'))!;
  const parsed = parseTestResultV1(unit.body);
  assert.ok(parsed, 'body parses as test-result-v1');
  assert.equal(parsed.outcome, 'passed');
  assert.deepEqual(parsed.acs, ['acme:ac-1', 'acme:ac-2']);
  // raw bytes are retrievable from the blob store via rawEvidence
  const raw = store.blobs.get(parsed.rawEvidence);
  assert.ok(raw, 'rawEvidence blob exists');
  assert.equal(raw.toString('utf8'), JSON_PASSED);
  assert.equal(raw.toString('utf8'), readFileSync(path.join(root, 'test-results', 'unit.json'), 'utf8'));
  // deterministic body format: four `<key>: <JSON>` lines, no timestamps
  assert.equal(
    unit.body,
    [
      'test-result-format: "test-result-v1"',
      'outcome: "passed"',
      'acs: ["acme:ac-1","acme:ac-2"]',
      `rawEvidence: "${parsed.rawEvidence}"`,
    ].join('\n'),
  );
  assert.equal(unit.bodyHash, sha256Hex(unit.body));
  // status/title/provenance per contract
  assert.equal(unit.status, 'accepted');
  assert.equal(unit.title, 'test-result :: test-results/unit.json :: passed');
  assert.equal(unit.provenance.sourcePath, 'test-results/unit.json');
  assert.equal(
    unit.provenance.contentHash,
    sha256Hex(
      canonicalJson({
        sourcePath: 'test-results/unit.json',
        outcome: 'passed',
        acs: ['acme:ac-1', 'acme:ac-2'],
        rawEvidence: parsed.rawEvidence,
      }),
    ),
  );
  // the free-text file lands as unknown with empty acs and its own raw evidence
  const legacyLike = store.list({ type: 'test-result' }).find((o) => o.title.includes('e2e.log'))!;
  const legacyParsed = parseTestResultV1(legacyLike.body)!;
  assert.equal(legacyParsed.outcome, 'unknown');
  assert.deepEqual(legacyParsed.acs, []);
  assert.equal(
    store.blobs.get(legacyParsed.rawEvidence)!.toString('utf8'),
    FREE_TEXT,
  );
});

void test('T2: same digest re-ingests as dedupe; outcome/acs/raw-evidence change mints a new ko_; capturedAt is not identity', (t) => {
  const { root, store } = fixtureRepo(t);
  writeTestResult(root, 'unit.json', JSON_PASSED);
  const first = captureTests(root, store);
  assert.equal(first.minted, 1);
  const id1 = first.objects[0].id;
  // re-ingest with a DIFFERENT batch timestamp: same digest → dedupe, same id
  const again = captureBatch('test-results', {
    store,
    repoRoot: root,
    capturedAt: '2027-01-02T00:00:00.000Z',
  });
  assert.equal(again.minted, 0);
  assert.equal(again.deduped, 1);
  assert.equal(again.objects[0].id, id1);
  // outcome change (same file path) → new identity
  writeTestResult(root, 'unit.json', JSON_FAILED);
  const failed = captureTests(root, store);
  assert.equal(failed.minted, 1);
  const id2 = failed.objects[0].id;
  assert.notEqual(id2, id1);
  const failedObj = store.get(id2)!;
  assert.equal(failedObj.title.endsWith(':: failed'), true);
  assert.notEqual(failedObj.provenance.contentHash, store.get(id1)!.provenance.contentHash);
  // acs change (same outcome) → yet another identity
  writeTestResult(root, 'unit.json', JSON.stringify({ stats: { tests: 2, passed: 2, failed: 0 }, acs: ['acme:ac-9'] }));
  const acsChanged = captureTests(root, store);
  assert.equal(acsChanged.minted, 1);
  assert.notEqual(acsChanged.objects[0].id, id1);
  assert.notEqual(acsChanged.objects[0].id, id2);
});

void test('T2: body parses back through parseTestResultV1; legacy bodies return null', (t) => {
  const v1 = parseTestResultV1(
    'test-result-format: "test-result-v1"\noutcome: "skipped"\nacs: []\nrawEvidence: "' + 'a'.repeat(64) + '"\n',
  );
  assert.deepEqual(v1, {
    'test-result-format': 'test-result-v1',
    outcome: 'skipped',
    acs: [],
    rawEvidence: 'a'.repeat(64),
  });
  // legacy: verbatim raw text, no format line
  assert.equal(parseTestResultV1('some raw log text\n'), null);
  // non-conforming v1 shapes are legacy, never half-parsed
  assert.equal(parseTestResultV1('test-result-format: "test-result-v1"\noutcome: "bogus"\nacs: []\nrawEvidence: "x"\n'), null);
  assert.equal(TEST_RESULT_FORMAT, 'test-result-v1');
});

// ---- T6 acceptance sidecar (requirements-traceability design §2.3) --------------

import { ACCEPTANCE_VERIFICATIONS } from '../src/knowledge-objects.ts';

const VALID_SIDECAR = JSON.stringify({
  acceptanceRefs: [
    { ref: 'acme:ac-2', verification: 'manual' },
    { ref: 'acme:ac-1', verification: 'automated' },
  ],
});

void test('T6: sidecar three states — absent → no metadata, valid → normalized non-empty sorted refs', (t) => {
  assert.deepEqual([...ACCEPTANCE_VERIFICATIONS], ['automated', 'manual']);
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'a-no-sidecar.md');
  writeReq(root, 'b-with-sidecar.md');
  writeFileSync(path.join(root, 'req-root', 'b-with-sidecar.acceptance.json'), VALID_SIDECAR);
  const env = captureReq(root, store);
  assert.equal(env.skipped.length, 0);
  const noRefs = store.get(env.objects.find((o) => o.title.includes('a-no-sidecar'))!.id)!;
  const withRefs = store.get(env.objects.find((o) => o.title.includes('b-with-sidecar'))!.id)!;
  // absence stays absence: no denominator is faked
  assert.equal(noRefs.acceptanceRefs, undefined);
  // UTF-8 sorted regardless of declaration order
  assert.deepEqual(withRefs.acceptanceRefs, [
    { ref: 'acme:ac-1', verification: 'automated' },
    { ref: 'acme:ac-2', verification: 'manual' },
  ]);
});

void test('T6: acceptanceRefs do not enter ko identity — same content with a different denominator derives the same id', (t) => {
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'same.md');
  writeFileSync(path.join(root, 'req-root', 'same.acceptance.json'), VALID_SIDECAR);
  const withRefs = captureReq(root, store).objects[0];
  assert.equal(withRefs.created, true);
  // remove the sidecar: identical content → identical canonical identity → same ko id,
  // the metadata difference resolves through the attach rules, never a new version
  rmSync(path.join(root, 'req-root', 'same.acceptance.json'));
  const withoutRefs = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T00:00:00.000Z',
  });
  assert.equal(withoutRefs.skipped.length, 0);
  assert.equal(withoutRefs.objects[0].id, withRefs.id);
  assert.equal(withoutRefs.objects[0].created, false);
});

void test('T6: illegal sidecars skip the document with the closed reasons; the batch continues', (t) => {
  const { root, store } = fixtureRepo(t);
  writeReq(root, 'good.md');
  writeFileSync(path.join(root, 'req-root', 'good.acceptance.json'), VALID_SIDECAR);
  // structural failures → invalid-acceptance-sidecar
  writeReq(root, 'bad-json.md');
  writeFileSync(path.join(root, 'req-root', 'bad-json.acceptance.json'), '{nope');
  writeReq(root, 'extra-top-keys.md');
  writeFileSync(
    path.join(root, 'req-root', 'extra-top-keys.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"a","verification":"manual"}],"note":"x"}',
  );
  writeReq(root, 'array-root.md');
  writeFileSync(path.join(root, 'req-root', 'array-root.acceptance.json'), '[{"ref":"a","verification":"manual"}]');
  writeReq(root, 'malformed-item.md');
  writeFileSync(
    path.join(root, 'req-root', 'malformed-item.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"a","verification":"manual","extra":1}]}',
  );
  writeReq(root, 'missing-item-key.md');
  writeFileSync(path.join(root, 'req-root', 'missing-item-key.acceptance.json'), '{"acceptanceRefs":[{"ref":"a"}]}');
  // content failures → invalid-acceptance-refs
  writeReq(root, 'empty-array.md');
  writeFileSync(path.join(root, 'req-root', 'empty-array.acceptance.json'), '{"acceptanceRefs":[]}');
  writeReq(root, 'empty-ref.md');
  writeFileSync(
    path.join(root, 'req-root', 'empty-ref.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"  ","verification":"manual"}]}',
  );
  writeReq(root, 'dup-ref.md');
  writeFileSync(
    path.join(root, 'req-root', 'dup-ref.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"a","verification":"manual"},{"ref":"a","verification":"manual"}]}',
  );
  writeReq(root, 'conflicting-verification.md');
  writeFileSync(
    path.join(root, 'req-root', 'conflicting-verification.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"a","verification":"manual"},{"ref":"a","verification":"automated"}]}',
  );
  writeReq(root, 'bad-verification.md');
  writeFileSync(
    path.join(root, 'req-root', 'bad-verification.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"a","verification":"guessed"}]}',
  );
  const env = captureReq(root, store);
  const reasons = Object.fromEntries(env.skipped.map((s) => [path.basename(s.path!), s.reason]));
  assert.deepEqual(reasons, {
    'bad-json.md': 'invalid-acceptance-sidecar',
    'extra-top-keys.md': 'invalid-acceptance-sidecar',
    'array-root.md': 'invalid-acceptance-sidecar',
    'malformed-item.md': 'invalid-acceptance-sidecar',
    'missing-item-key.md': 'invalid-acceptance-sidecar',
    'empty-array.md': 'invalid-acceptance-refs',
    'empty-ref.md': 'invalid-acceptance-refs',
    'dup-ref.md': 'invalid-acceptance-refs',
    'conflicting-verification.md': 'invalid-acceptance-refs',
    'bad-verification.md': 'invalid-acceptance-refs',
  });
  // the healthy document still landed
  assert.equal(env.objects.length, 1);
  assert.equal(env.objects[0].title.includes('good'), true);
});

void test('T6: attach-once immutability — same set no-op, NULL+input attach, different set skips with acceptance-refs-immutable', (t) => {
  const { root, store } = fixtureRepo(t);
  const file = writeReq(root, 'same.md');
  writeFileSync(path.join(root, 'req-root', 'same.acceptance.json'), VALID_SIDECAR);
  // first capture: fresh object, refs land with the row
  const first = captureReq(root, store);
  assert.equal(first.skipped.length, 0);
  const id = first.objects[0].id;
  assert.equal(store.get(id)!.acceptanceRefs!.length, 2);
  // identical re-ingest: dedupe no-op, metadata untouched
  const second = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T00:00:00.000Z',
  });
  assert.equal(second.skipped.length, 0);
  assert.equal(second.objects[0].created, false);
  assert.deepEqual(store.get(id)!.acceptanceRefs, [
    { ref: 'acme:ac-1', verification: 'automated' },
    { ref: 'acme:ac-2', verification: 'manual' },
  ]);
  // sidecar removed → both absent: the stored set stays (both-absent no-op only applies
  // when the input is also absent AND nothing differs; a declared-but-now-gone set is a
  // different input vs the stored non-empty set → immutable rejection)
  rmSync(path.join(root, 'req-root', 'same.acceptance.json'));
  const removed = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T01:00:00.000Z',
  });
  assert.deepEqual(removed.skipped.map((s) => s.reason), []);
  // stored NULL + non-empty input = the ONE attach (seed a bare object first)
  const bareFile = writeReq(root, 'bare.md', reqMd('bare').replace('正文', '正文 bare'));
  const bare = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T02:00:00.000Z',
  });
  void bare;
  const bareObj = store.list({ type: 'requirement' }).find((o) => o.title.includes('bare'))!;
  assert.equal(bareObj.acceptanceRefs, undefined);
  writeFileSync(
    path.join(root, 'req-root', 'bare.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"acme:ac-9","verification":"automated"}]}',
  );
  const attach = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T03:00:00.000Z',
  });
  assert.equal(attach.skipped.length, 0);
  assert.deepEqual(store.get(bareObj.id)!.acceptanceRefs, [
    { ref: 'acme:ac-9', verification: 'automated' },
  ]);
  // different set on a refs-carrying object → rejected document, stored set untouched
  writeFileSync(
    path.join(root, 'req-root', 'bare.acceptance.json'),
    '{"acceptanceRefs":[{"ref":"acme:ac-8","verification":"manual"}]}',
  );
  const conflict = captureBatch('requirement', {
    store,
    repoRoot: root,
    requirementRoot: path.join(root, 'req-root'),
    capturedAt: '2026-12-19T04:00:00.000Z',
  });
  assert.equal(conflict.skipped.length, 1);
  assert.equal(conflict.skipped[0].reason, 'acceptance-refs-immutable');
  assert.equal(conflict.skipped[0].path, bareFile);
  assert.deepEqual(store.get(bareObj.id)!.acceptanceRefs, [
    { ref: 'acme:ac-9', verification: 'automated' },
  ]);
});
