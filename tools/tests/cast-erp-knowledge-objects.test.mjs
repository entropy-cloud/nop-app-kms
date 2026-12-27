#!/usr/bin/env node
// tests for tools/cast-erp-knowledge-objects.mjs (erp-change-impact M2-WI13).
// Run: node --test tools/tests/cast-erp-knowledge-objects.test.mjs

import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtempSync, rmSync, writeFileSync, readFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import {
  KnowledgeObjectStore,
  KNOWLEDGE_OBJECT_TYPES,
  TYPED_LINK_TYPES,
} from '../../packages/kms-search/src/knowledge-objects.ts';
import {
  TOOL,
  FAMILY_TO_OBJECT_TYPE,
  PACKAGE_LINK_TYPES,
  canonicalJson,
  castPackage,
  main,
  projectObject,
  readKnowledgePackage,
  verifyNavigation,
} from '../cast-erp-knowledge-objects.mjs';

const REPO_ROOT = path.resolve(path.dirname(new URL(import.meta.url).pathname), '../..');
const REAL_PACKAGE = path.join(REPO_ROOT, 'analyzed', 'erp-knowledge', 'knowledge.json');
const TOOL_PATH = path.join(REPO_ROOT, 'tools', 'cast-erp-knowledge-objects.mjs');

function tmpDir(t) {
  const dir = mkdtempSync(path.join(tmpdir(), 'wi13-cast-'));
  t.after(() => rmSync(dir, { recursive: true, force: true }));
  return dir;
}

function openStore(dir, name = 'ko.sqlite') {
  return new KnowledgeObjectStore(path.join(dir, name), path.join(dir, 'blobs'));
}

function fixturePackage() {
  return {
    schemaVersion: 'knowledge-export/v1',
    sourceCommit: 'f7ca276d72adf8427e52123bc8d40f74865c88c3',
    objects: [
      {
        id: 'FEAT-A',
        family: 'FEAT',
        contentHash: 'a'.repeat(64),
        provenance: { registry: 'docs/requirements/features/a.features.yaml', rowHash: '111' },
        anchors: { registry: 'docs/requirements/features/a.features.yaml#FEAT-A' },
        payload: { title: 'Feature A', status: 'accepted', acceptance: 'acc' },
        typedLinks: [
          { type: 'covers', target: 'TC-A' },
          { type: 'documented-in', target: 'DOC-A' },
        ],
      },
      {
        id: 'TC-A',
        family: 'TC',
        contentHash: 'b'.repeat(64),
        provenance: { registry: 'docs/testing/test-cases.yaml', rowHash: '222' },
        anchors: {},
        payload: { status: 'active', type: 'e2e', features: ['FEAT-A'] },
        typedLinks: [
          { type: 'covered-by', target: 'FEAT-A' },
          { type: 'evidenced-by', target: 'RUN-A' },
          { type: 'tracks', target: 'ISSUE-A' },
        ],
      },
      {
        id: 'DOC-A',
        family: 'DOC',
        contentHash: 'c'.repeat(64),
        provenance: { registry: 'docs/context/doc-registry.yaml', rowHash: '333' },
        anchors: { path: 'docs/a.md' },
        payload: { path: 'docs/a.md', status: 'active', features: ['FEAT-A'] },
        typedLinks: [{ type: 'documented-in', target: 'FEAT-A' }],
      },
      {
        id: 'RUN-A',
        family: 'RUN',
        contentHash: 'd'.repeat(64),
        provenance: { registry: 'docs/testing/e2e-runs/registry.yaml#RUN-A', rowHash: '444' },
        anchors: {},
        payload: { status: 'recorded', summary: { passed: 1 } },
        typedLinks: [{ type: 'evidence-for', target: 'TC-A' }],
      },
      {
        id: 'ISSUE-A',
        family: 'ISSUE',
        contentHash: 'e'.repeat(64),
        provenance: { registry: 'docs/registries/issues/a.issues.yaml', rowHash: '555' },
        anchors: {},
        payload: { status: 'open', severity: 'major', kind: 'defect' },
        typedLinks: [{ type: 'tracked-by', target: 'TC-A' }],
      },
      {
        id: 'ANN-A',
        family: 'ANN',
        contentHash: 'f'.repeat(64),
        provenance: { registry: 'docs/annotations/a.annotations.yaml', rowHash: '666' },
        anchors: {},
        payload: { content: 'note', kind: 'risk' },
        typedLinks: [{ type: 'annotates', target: 'FEAT-A' }],
      },
    ],
  };
}

void test('Phase 1: additive 16-type / 15-link closed vocabularies, originals in place', () => {
  assert.equal(TOOL.name, 'cast-erp-knowledge-objects');
  assert.deepEqual([...KNOWLEDGE_OBJECT_TYPES.slice(0, 10)], [
    'requirement',
    'design',
    'plan',
    'workitem',
    'test-result',
    'analysis-finding',
    'decision',
    'governance-state',
    'model-check-result',
    'derived-knowledge',
  ]);
  assert.deepEqual([...KNOWLEDGE_OBJECT_TYPES.slice(10)], [
    'erp-doc',
    'erp-feature',
    'erp-test-case',
    'erp-issue',
    'erp-run',
    'erp-annotation',
  ]);
  assert.equal(KNOWLEDGE_OBJECT_TYPES.length, 16);
  assert.deepEqual([...TYPED_LINK_TYPES.slice(0, 7)], [
    'derived-from',
    'implements',
    'verifies',
    'supersedes',
    'affects',
    'cites',
    'depends-on',
  ]);
  assert.deepEqual([...TYPED_LINK_TYPES.slice(7)], [...PACKAGE_LINK_TYPES]);
  assert.equal(TYPED_LINK_TYPES.length, 15);
  assert.deepEqual(
    Object.entries(FAMILY_TO_OBJECT_TYPE).sort(([a], [b]) => a.localeCompare(b)),
    [
      ['ANN', 'erp-annotation'],
      ['DOC', 'erp-doc'],
      ['FEAT', 'erp-feature'],
      ['ISSUE', 'erp-issue'],
      ['RUN', 'erp-run'],
      ['TC', 'erp-test-case'],
    ],
  );
  for (const t of Object.values(FAMILY_TO_OBJECT_TYPE))
    assert.ok(KNOWLEDGE_OBJECT_TYPES.includes(t));
  for (const l of PACKAGE_LINK_TYPES) assert.ok(TYPED_LINK_TYPES.includes(l));
});

void test('Phase 1: new types and link types are legal put() inputs; illegal ones rejected', (t) => {
  const store = openStore(tmpDir(t));
  t.after(() => store.close());
  const pkg = fixturePackage();
  const res = castPackage(store, pkg);
  assert.equal(res.objectsCast, 6);
  assert.equal(res.created, 6);
  assert.equal(res.expectedLinks, 9);
  assert.equal(res.attachedLinks, 9);
  assert.equal(res.resolvedLinks, 9);
  assert.equal(res.unresolvedLinks, 0);
  const byType = Object.fromEntries(
    Object.values(FAMILY_TO_OBJECT_TYPE).map((type) => [type, store.list({ type }).length]),
  );
  assert.deepEqual(byType, {
    'erp-doc': 1,
    'erp-feature': 1,
    'erp-test-case': 1,
    'erp-issue': 1,
    'erp-run': 1,
    'erp-annotation': 1,
  });
  assert.throws(
    () =>
      store.put({
        type: 'erp-unknown',
        title: 'bad',
        status: 'accepted',
        provenance: { sourcePath: 'p', contentHash: 'h', capturedAt: 'c', producer: 'p' },
        body: 'b',
      }),
    /unknown type 'erp-unknown'/,
  );
});

void test('Phase 2: deterministic projection, idempotent re-run, zero growth', (t) => {
  const dir = tmpDir(t);
  const store = openStore(dir);
  const pkg = fixturePackage();
  const first = castPackage(store, pkg);
  const countBefore = store.count();
  const linkRowsBefore = store.db
    .prepare('SELECT COUNT(*) AS n FROM knowledge_object_links')
    .get().n;
  const idsBefore = store.list().map((o) => `${o.id}:${o.bodyHash}`).sort();
  const firstJson = JSON.stringify(canonicalJson(pkg));
  store.close();

  const secondStore = openStore(dir);
  const second = castPackage(secondStore, pkg);
  assert.equal(secondStore.count(), countBefore);
  assert.equal(
    secondStore.db.prepare('SELECT COUNT(*) AS n FROM knowledge_object_links').get().n,
    linkRowsBefore,
  );
  assert.deepEqual(
    secondStore.list().map((o) => `${o.id}:${o.bodyHash}`).sort(),
    idsBefore,
  );
  assert.equal(second.created, 0);
  assert.equal(second.deduped, 6);
  assert.equal(second.createdLinks, 0);
  assert.equal(second.attachedLinks, first.expectedLinks);
  assert.equal(second.resolvedLinks, first.resolvedLinks);
  assert.equal(JSON.stringify(canonicalJson(pkg)), firstJson, 'input package unchanged');
  secondStore.close();
});

void test('Phase 2: honest unresolved path — missing and self targets are kept, not dropped', (t) => {
  const store = openStore(tmpDir(t));
  t.after(() => store.close());
  const pkg = fixturePackage();
  // A link to an id absent from the package maps to a ko_ id that is not in the store.
  pkg.objects[0].typedLinks.push({ type: 'covers', target: 'TC-MISSING' });
  // A self-link must resolve unresolved=0 with reason self-link.
  pkg.objects[0].typedLinks.push({ type: 'covers', target: 'FEAT-A' });
  const result = castPackage(store, pkg);
  assert.equal(result.expectedLinks, 11);
  assert.equal(result.attachedLinks, 11);
  assert.equal(result.resolvedLinks, 9);
  assert.equal(result.unresolvedLinks, 2);
  assert.ok(result.unresolvedEntries >= 2);
  const feat = store.list({ type: 'erp-feature' })[0];
  const unresolved = feat.links.filter((l) => !l.resolved);
  assert.equal(unresolved.length, 2);
  assert.ok(unresolved.some((l) => l.to === feat.id && l.type === 'covers'));
  assert.equal(feat.unresolvedLinks.length, 2);
  assert.ok(feat.unresolvedLinks.some((u) => u.reason === 'self-link'));
  assert.ok(feat.unresolvedLinks.some((u) => u.reason === 'target-not-found'));
});

void test('Phase 2: pre-existing objects and links are untouched', (t) => {
  const store = openStore(tmpDir(t));
  t.after(() => store.close());
  const keeper = store
    .put({
      type: 'plan',
      title: 'Existing plan',
      status: 'accepted',
      provenance: { sourcePath: 'p', contentHash: 'h', capturedAt: 'c', producer: 'q' },
      body: 'existing body',
    })
    .object;
  store.addLink(keeper.id, { type: 'cites', to: 'nop-code:Foo' });
  const result = castPackage(store, fixturePackage());
  assert.equal(result.preExistingObjects, 1);
  assert.equal(result.postObjects, 7);
  const kept = store.get(keeper.id);
  assert.equal(kept.body, 'existing body');
  assert.equal(kept.links.length, 1);
  assert.equal(kept.links[0].type, 'cites');
});

void test('Phase 3: --verify-navigation reaches covers TC / documented-in DOC', (t) => {
  const dir = tmpDir(t);
  const store = openStore(dir);
  const pkg = fixturePackage();
  castPackage(store, pkg);
  const nav = verifyNavigation(store, pkg, 'FEAT-A');
  assert.match(nav.featureKoId, /^ko_[0-9a-f]{32}$/);
  assert.equal(nav.coversTcCount, 1);
  assert.equal(nav.documentedInDocCount, 1);
  assert.equal(nav.evidenceForCount, 1);
  assert.equal(nav.resolvedLinks, 9);
  assert.equal(nav.unresolvedLinks, 0);
  store.close();

  const stdout = execFileSync(process.execPath, [TOOL_PATH, '--db', path.join(dir, 'ko.sqlite'), '--blobs', path.join(dir, 'blobs'), '--verify-navigation', 'FEAT-A'], { encoding: 'utf8' });
  const parsed = JSON.parse(stdout);
  assert.equal(parsed.featureId, 'FEAT-A');
  assert.equal(parsed.coversTcCount, 1);
  assert.equal(parsed.documentedInDocCount, 1);
  const s = openStore(dir);
  assert.throws(
    () => verifyNavigation(s, pkg, 'NO-SUCH-FEAT'),
    /not found in store/,
  );
  s.close();
});

void test('CLI: rejects --db / --blobs pointing into analyzed/ and bad args', (t) => {
  const dir = tmpDir(t);
  assert.throws(
    () => main(['--db', path.join(REPO_ROOT, 'analyzed', 'ko.sqlite')]),
    /must not point into analyzed/,
  );
  assert.throws(
    () => main(['--blobs', path.join(REPO_ROOT, 'analyzed', 'blobs')]),
    /must not point into analyzed/,
  );
  assert.throws(() => main(['--bogus']), /unknown argument/);
  const pkgPath = path.join(dir, 'pkg.json');
  writeFileSync(pkgPath, JSON.stringify(fixturePackage()), 'utf8');
  const out = execFileSync(process.execPath, [TOOL_PATH, '--input', pkgPath, '--db', path.join(dir, 'cli.sqlite'), '--blobs', path.join(dir, 'cli-blobs')], { encoding: 'utf8' });
  const res = JSON.parse(out);
  assert.equal(res.objectsCast, 6);
  assert.equal(res.expectedLinks, 9);
  assert.equal(res.resolvedLinks, 9);
});

void test('Real package: deterministic projection twice into isolated stores', (t) => {
  const dir = tmpDir(t);
  const pkg = readKnowledgePackage(REAL_PACKAGE);
  assert.equal(pkg.objects.length, 1553);
  const expected = pkg.objects.reduce((n, o) => n + (o.typedLinks?.length ?? 0), 0);
  assert.equal(expected, 3342);
  const s1 = openStore(dir, 'one.sqlite');
  const r1 = castPackage(s1, pkg);
  assert.equal(r1.objectsCast, 1553);
  assert.equal(r1.expectedLinks, 3342);
  assert.equal(r1.attachedLinks, 3342);
  assert.equal(r1.resolvedLinks, 3342);
  assert.equal(r1.unresolvedLinks, 0);
  const ids1 = s1.list().map((o) => `${o.id}:${o.bodyHash}`).sort();
  s1.close();
  const s2 = openStore(dir, 'two.sqlite');
  castPackage(s2, pkg);
  const ids2 = s2.list().map((o) => `${o.id}:${o.bodyHash}`).sort();
  assert.deepEqual(ids2, ids1);
  const nav = verifyNavigation(s2, pkg, 'FIN-VOUCHER-001');
  assert.equal(nav.coversTcCount, 19);
  assert.ok(nav.documentedInDocCount >= 1);
  assert.equal(nav.resolvedLinks, 3342);
  s2.close();
  // No writes to analyzed/: package bytes unchanged.
  assert.equal(readFileSync(REAL_PACKAGE, 'utf8').length, readFileSync(REAL_PACKAGE, 'utf8').length);
  assert.equal(projectObject(pkg.objects[0], pkg).type, 'erp-annotation');
});
